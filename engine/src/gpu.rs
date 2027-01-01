use crate::hw::gpu::Vk;
use ash::vk;
use std::collections::HashMap;

include!(concat!(env!("OUT_DIR"), "/shaders.rs"));

pub struct Buf {
    pub buf: vk::Buffer,
    pub mem: vk::DeviceMemory,
    pub addr: u64,
    pub ptr: *mut u8,
}

#[derive(Clone, Copy, PartialEq)]
enum Mem {
    Device,
    Upload,
    Readback,
    Mailbox,
    Post,
    Reply,
}

const ARENA_CHUNK: u64 = 1 << 30;
const STAGING: u64 = 64 << 20;
const PARTS: u32 = 64;
const RELAYS: u32 = 256;
const SHIPS: u32 = 64;
pub const MANY: usize = 6;

pub struct Gpu {
    pub dev: ash::Device,
    queue: vk::Queue,
    pool: vk::CommandPool,
    cmd: vk::CommandBuffer,
    fence: vk::Fence,
    alt: (vk::CommandBuffer, vk::Fence, bool),
    slot: usize,
    mem: vk::PhysicalDeviceMemoryProperties,
    layout: vk::PipelineLayout,
    pipes: HashMap<&'static str, vk::Pipeline>,
    forms: HashMap<(&'static str, u32, u32), vk::Pipeline>,
    staging: Option<Buf>,
    owned: Vec<Buf>,
    arena: Vec<(u64, u64, u64)>,
    pub name: String,
    pub vram_used: u64,
    pub chunk: u64,
    held: Option<Buf>,
    recording: bool,
    pending: bool,
    stage_used: u64,
    pub t_submit: f64,
    pub t_fence: f64,
    sync_all: bool,
    pub coherent_amd: bool,
    firm: bool,
    pub dot8: bool,
    prof: Option<Prof>,
    clock: Option<(vk::QueryPool, f64)>,
    pub mm_part: u64,
    pub mvi_q: u64,
    pub mvi_d: u64,
    pub mvi_s: u64,
    pub mvi_next: u64,
    pub steps: u64,
    pub shared: u32,
    pub picks: HashMap<(&'static str, usize, usize), &'static str>,
    pub slow8: HashMap<(usize, usize), bool>,
    tag: Option<&'static str>,
    wave: u32,
    pin: u32,
    pub strange: bool,
    porter: Option<Porter>,
    relay: Option<Relay>,
    share: Vec<u32>,
    _vkc: Vk,
}

pub struct Form {
    pub name: &'static str,
    pub spv: &'static [u8],
    pub kind: u32,
    pub form: u32,
    pub with: Vec<(u32, u32)>,
}

struct Relay {
    told: vk::Semaphore,
    heard: vk::Semaphore,
    ring: Vec<vk::CommandBuffer>,
    turn: usize,
    count: u64,
    hold: u64,
}

struct Porter {
    queue: vk::Queue,
    pool: vk::CommandPool,
    ships: Vec<(vk::CommandBuffer, vk::Fence, bool)>,
    turn: usize,
}

struct Prof {
    pool: vk::QueryPool,
    cap: u32,
    period_ns: f64,
    names: Vec<&'static str>,
    totals: HashMap<&'static str, (f64, u64)>,
}

#[derive(Default)]
pub struct Push(Vec<u8>);

impl Push {
    pub fn new() -> Push {
        Push(Vec::with_capacity(64))
    }
    pub fn addr(mut self, a: u64) -> Push {
        while self.0.len() % 8 != 0 {
            self.0.push(0);
        }
        self.0.extend_from_slice(&a.to_le_bytes());
        self
    }
    pub fn u32(mut self, v: u32) -> Push {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    pub fn f32(mut self, v: f32) -> Push {
        self.0.extend_from_slice(&v.to_le_bytes());
        self
    }
    pub fn bytes(&self) -> &[u8] {
        &self.0
    }
}

const PLAIN: &[&str] = &["mv_q8", "mv_bf16", "mv_f32", "mv_q4k", "rmsnorm", "ew", "conv_silu", "l2norm_heads", "gdn_step", "gated_norm", "qk_rope", "attn_dec", "attn_comb", "mm", "mvn", "mvn4", "mvr_q8", "mvr_q8x", "mvr_q4k", "mvs_q8", "mvs_q4k", "mvb_q8", "mvb_bf", "mvb_f32", "mvb_q4k", "mred", "q8rows"];

fn make_pipe(dev: &ash::Device, layout: vk::PipelineLayout, (wave, pin): (u32, u32), name: &str, spv: &[u8], with: &[(u32, u32)], full: bool) -> Result<vk::Pipeline, String> {
    let at: Vec<vk::SpecializationMapEntry> = with.iter().enumerate().map(|(i, w)| vk::SpecializationMapEntry { constant_id: w.0, offset: i as u32 * 4, size: 4 }).collect();
    let data: Vec<u8> = with.iter().flat_map(|w| w.1.to_le_bytes()).collect();
    let info = vk::SpecializationInfo::default().map_entries(&at).data(&data);
    let words: Vec<u32> = spv.chunks_exact(4).map(|c| u32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    unsafe {
        let sm = dev.create_shader_module(&vk::ShaderModuleCreateInfo::default().code(&words), None).map_err(|e| e.to_string())?;
        let stage = vk::PipelineShaderStageCreateInfo::default().stage(vk::ShaderStageFlags::COMPUTE).module(sm).name(c"main");
        let stage = if with.is_empty() { stage } else { stage.specialization_info(&info) };
        let whole = full && wave > 0;
        let across = words.windows(4).find(|w| w[0] & 0xFFFF == 16 && w[0] >> 16 >= 6 && w[2] == 17).map(|w| w[3]).unwrap_or(0);
        let even = pin > 0 && across >= pin && across % pin == 0;
        let mut size = vk::PipelineShaderStageRequiredSubgroupSizeCreateInfo::default().required_subgroup_size(if whole { wave } else { pin.max(1) });
        let stage = if whole { stage.push_next(&mut size).flags(vk::PipelineShaderStageCreateFlags::REQUIRE_FULL_SUBGROUPS) } else if even { stage.push_next(&mut size).flags(vk::PipelineShaderStageCreateFlags::REQUIRE_FULL_SUBGROUPS) } else if pin > 0 { stage.push_next(&mut size) } else { stage };
        let ci = [vk::ComputePipelineCreateInfo::default().stage(stage).layout(layout)];
        let res = dev.create_compute_pipelines(vk::PipelineCache::null(), &ci, None);
        dev.destroy_shader_module(sm, None);
        Ok(res.map_err(|(_, e)| format!("pipeline {name}: {e}"))?[0])
    }
}

fn find_type(mem: &vk::PhysicalDeviceMemoryProperties, bits: u32, want: vk::MemoryPropertyFlags, avoid: vk::MemoryPropertyFlags) -> Option<u32> {
    let pick = |avoid: vk::MemoryPropertyFlags| {
        (0..mem.memory_type_count).find(|&i| {
            let f = mem.memory_types[i as usize].property_flags;
            bits & (1 << i) != 0 && f.contains(want) && !f.intersects(avoid)
        })
    };
    pick(avoid).or_else(|| pick(vk::MemoryPropertyFlags::empty()))
}

impl Gpu {
    pub fn new(index: usize) -> Result<Gpu, String> {
        Gpu::start(index, false, false, false)
    }

    pub fn open(index: usize, deep: bool) -> Result<Gpu, String> {
        Gpu::start(index, deep, false, false)
    }

    pub fn plain(index: usize, port: bool) -> Result<Gpu, String> {
        Gpu::start(index, false, port, true)
    }

    fn start(index: usize, deep: bool, port: bool, plain: bool) -> Result<Gpu, String> {
        let vkc = Vk::new()?;
        let pd = *vkc.devices().get(index).ok_or("no such GPU")?;
        let inst = &vkc.instance;
        let props = unsafe { inst.get_physical_device_properties(pd) };
        let name = props.device_name_as_c_str().map(|c| c.to_string_lossy().into_owned()).unwrap_or_default();
        let fams = unsafe { inst.get_physical_device_queue_family_properties(pd) };
        let qfam = fams
            .iter()
            .position(|f| f.queue_flags.contains(vk::QueueFlags::COMPUTE) && !f.queue_flags.contains(vk::QueueFlags::GRAPHICS))
            .or_else(|| fams.iter().position(|f| f.queue_flags.contains(vk::QueueFlags::COMPUTE)))
            .ok_or("no compute queue")? as u32;
        let prio = [1.0f32];
        let tfam = fams
            .iter()
            .position(|f| f.queue_flags.contains(vk::QueueFlags::TRANSFER) && !f.queue_flags.intersects(vk::QueueFlags::COMPUTE | vk::QueueFlags::GRAPHICS))
            .map(|i| i as u32)
            .filter(|_| deep || port);
        let qci: Vec<vk::DeviceQueueCreateInfo> = std::iter::once(qfam).chain(tfam).map(|f| vk::DeviceQueueCreateInfo::default().queue_family_index(f).queue_priorities(&prio)).collect();
        let mut f11 = vk::PhysicalDeviceVulkan11Features::default();
        let mut f12 = vk::PhysicalDeviceVulkan12Features::default().buffer_device_address(true);
        let core = vk::PhysicalDeviceFeatures::default();
        let exts = unsafe { inst.enumerate_device_extension_properties(pd) }.unwrap_or_default();
        let has_ext = |n: &std::ffi::CStr| exts.iter().any(|e| e.extension_name_as_c_str().map(|c| c == n).unwrap_or(false));
        let coherent_amd = has_ext(vk::AMD_DEVICE_COHERENT_MEMORY_NAME);
        let mut fcoh = vk::PhysicalDeviceCoherentMemoryFeaturesAMD::default().device_coherent_memory(true);
        let (firm, loan) = if std::env::var("LMX_LOAN").is_err() {
            (false, false)
        } else {
            let mut a = vk::PhysicalDeviceMemoryPriorityFeaturesEXT::default();
            let mut b = vk::PhysicalDevicePageableDeviceLocalMemoryFeaturesEXT::default();
            let (ha, hb) = (has_ext(vk::EXT_MEMORY_PRIORITY_NAME), has_ext(vk::EXT_PAGEABLE_DEVICE_LOCAL_MEMORY_NAME));
            let mut q = vk::PhysicalDeviceFeatures2::default();
            if ha {
                q = q.push_next(&mut a);
            }
            if hb {
                q = q.push_next(&mut b);
            }
            unsafe { inst.get_physical_device_features2(pd, &mut q) };
            let _ = q;
            (ha && a.memory_priority == vk::TRUE, ha && hb && a.memory_priority == vk::TRUE && b.pageable_device_local_memory == vk::TRUE)
        };
        let mut ffirm = vk::PhysicalDeviceMemoryPriorityFeaturesEXT::default().memory_priority(true);
        let mut floan = vk::PhysicalDevicePageableDeviceLocalMemoryFeaturesEXT::default().pageable_device_local_memory(true);
        let (dot8, sizes, loose, vmm, vmm_dev) = {
            let mut q12 = vk::PhysicalDeviceVulkan12Features::default();
            let mut q13 = vk::PhysicalDeviceVulkan13Features::default();
            let mut qf = vk::PhysicalDeviceFeatures2::default().push_next(&mut q12).push_next(&mut q13);
            unsafe { inst.get_physical_device_features2(pd, &mut qf) };
            let _ = qf;
            let new = props.api_version >= vk::make_api_version(0, 1, 3, 0);
            (
                new && q13.shader_integer_dot_product == vk::TRUE && (deep || !cfg!(target_os = "macos")) && std::env::var("LMX_NODOT8").is_err(),
                new && q13.subgroup_size_control == vk::TRUE && q13.compute_full_subgroups == vk::TRUE,
                q12.subgroup_broadcast_dynamic_id == vk::TRUE,
                q12.vulkan_memory_model == vk::TRUE,
                q12.vulkan_memory_model_device_scope == vk::TRUE,
            )
        };
        if deep && !dot8 {
            return Err("DeepSeek needs a newer graphics driver with Vulkan 1.3. Update the driver of your graphics card, then try again.".into());
        }
        let strange = crate::hw::gpu::strange(props.vendor_id);
        let (least, widest) = if sizes {
            let mut q = vk::PhysicalDeviceVulkan13Properties::default();
            let mut p2 = vk::PhysicalDeviceProperties2::default().push_next(&mut q);
            unsafe { inst.get_physical_device_properties2(pd, &mut p2) };
            let _ = p2;
            if q.required_subgroup_size_stages.contains(vk::ShaderStageFlags::COMPUTE) { (q.min_subgroup_size, q.max_subgroup_size) } else { (0, 0) }
        } else {
            (0, 0)
        };
        let wave = if deep && loose && least > 0 && least <= 64 && widest >= 32 { widest.min(64).max(least) } else { 0 };
        let pin = match std::env::var("LMX_PIN").ok().and_then(|v| v.parse::<u32>().ok()) {
            Some(v) => v,
            None if !cfg!(target_os = "macos") && least > 0 && least < 32 && widest >= 32 => 32,
            None => 0,
        };
        if strange && pin == 0 && !cfg!(target_os = "macos") && std::env::var("LMX_STRANGE").is_err() {
            return Err("The driver of this graphics card is too old for LocalMaxxer. Update it, then try again.".into());
        }
        f12 = f12
            .subgroup_broadcast_dynamic_id(wave > 0)
            .vulkan_memory_model(vmm)
            .vulkan_memory_model_device_scope(vmm && vmm_dev);
        let relays = cfg!(target_os = "macos") && !deep;
        if relays {
            f12 = f12.timeline_semaphore(true);
        }
        let mut f13 = vk::PhysicalDeviceVulkan13Features::default().shader_integer_dot_product(dot8).subgroup_size_control(wave > 0 || pin > 0).compute_full_subgroups(wave > 0 || pin > 0);
        let mut f2 = vk::PhysicalDeviceFeatures2::default().features(core).push_next(&mut f11).push_next(&mut f12);
        if dot8 || pin > 0 {
            f2 = f2.push_next(&mut f13);
        }
        if coherent_amd {
            f2 = f2.push_next(&mut fcoh);
        }
        let mut ext_names = Vec::new();
        if firm {
            f2 = f2.push_next(&mut ffirm);
            ext_names.push(vk::EXT_MEMORY_PRIORITY_NAME.as_ptr());
        }
        if loan {
            f2 = f2.push_next(&mut floan);
            ext_names.push(vk::EXT_PAGEABLE_DEVICE_LOCAL_MEMORY_NAME.as_ptr());
        }
        if coherent_amd {
            ext_names.push(vk::AMD_DEVICE_COHERENT_MEMORY_NAME.as_ptr());
        }
        if has_ext(c"VK_KHR_portability_subset") {
            ext_names.push(c"VK_KHR_portability_subset".as_ptr());
        }
        let mut dci = vk::DeviceCreateInfo::default().queue_create_infos(&qci).push_next(&mut f2);
        if !ext_names.is_empty() {
            dci = dci.enabled_extension_names(&ext_names);
        }
        let dev = unsafe { inst.create_device(pd, &dci, None) }.map_err(|e| format!("vkCreateDevice: {e}"))?;
        let queue = unsafe { dev.get_device_queue(qfam, 0) };
        let mem = unsafe { inst.get_physical_device_memory_properties(pd) };
        let pool = unsafe { dev.create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(qfam).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER), None) }.map_err(|e| e.to_string())?;
        let cbs = unsafe { dev.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(pool).level(vk::CommandBufferLevel::PRIMARY).command_buffer_count(2)) }.map_err(|e| e.to_string())?;
        let cmd = cbs[0];
        let fence = unsafe { dev.create_fence(&vk::FenceCreateInfo::default(), None) }.map_err(|e| e.to_string())?;
        let fence2 = unsafe { dev.create_fence(&vk::FenceCreateInfo::default(), None) }.map_err(|e| e.to_string())?;
        let alt = (cbs[1], fence2, false);
        let porter = match tfam {
            Some(f) => unsafe {
                let pool = dev.create_command_pool(&vk::CommandPoolCreateInfo::default().queue_family_index(f).flags(vk::CommandPoolCreateFlags::RESET_COMMAND_BUFFER), None).map_err(|e| e.to_string())?;
                let cmds = dev.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(pool).level(vk::CommandBufferLevel::PRIMARY).command_buffer_count(SHIPS)).map_err(|e| e.to_string())?;
                let mut ships = Vec::new();
                for c in cmds {
                    ships.push((c, dev.create_fence(&vk::FenceCreateInfo::default(), None).map_err(|e| e.to_string())?, false));
                }
                Some(Porter { queue: dev.get_device_queue(f, 0), pool, ships, turn: 0 })
            },
            None => None,
        };
        let relay = if relays {
            let line = || {
                let mut kind = vk::SemaphoreTypeCreateInfo::default().semaphore_type(vk::SemaphoreType::TIMELINE);
                unsafe { dev.create_semaphore(&vk::SemaphoreCreateInfo::default().push_next(&mut kind), None) }.map_err(|e| e.to_string())
            };
            let ring = unsafe { dev.allocate_command_buffers(&vk::CommandBufferAllocateInfo::default().command_pool(pool).level(vk::CommandBufferLevel::PRIMARY).command_buffer_count(RELAYS)) }.map_err(|e| e.to_string())?;
            Some(Relay { told: line()?, heard: line()?, ring, turn: 0, count: 0, hold: 0 })
        } else {
            None
        };
        let share = std::iter::once(qfam).chain(tfam).collect();
        let range = [vk::PushConstantRange { stage_flags: vk::ShaderStageFlags::COMPUTE, offset: 0, size: 128 }];
        let layout = unsafe { dev.create_pipeline_layout(&vk::PipelineLayoutCreateInfo::default().push_constant_ranges(&range), None) }.map_err(|e| e.to_string())?;
        let mut g = Gpu { dev, queue, pool, cmd, fence, alt, slot: 0, mem, layout, pipes: HashMap::new(), forms: HashMap::new(), staging: None, owned: Vec::new(), arena: Vec::new(), name, vram_used: 0, chunk: ARENA_CHUNK, held: None, recording: false, pending: false, stage_used: 0, t_submit: 0.0, t_fence: 0.0, sync_all: std::env::var("LMX_SYNC").is_ok(), coherent_amd, firm, dot8, prof: None, clock: None, mm_part: 0, mvi_q: 0, mvi_d: 0, mvi_s: 0, mvi_next: 0, steps: 0, picks: HashMap::new(), slow8: HashMap::new(), shared: props.limits.max_compute_shared_memory_size, tag: None, wave, pin, strange, porter, relay, share, _vkc: vkc };
        g.staging = Some(g.alloc_raw(STAGING, Mem::Upload)?);
        g.mm_part = g.buffer(MM_PART)?.0;
        if fams[qfam as usize].timestamp_valid_bits > 0 && !cfg!(target_os = "macos") {
            let pool = unsafe { g.dev.create_query_pool(&vk::QueryPoolCreateInfo::default().query_type(vk::QueryType::TIMESTAMP).query_count(PARTS + 1), None) }.map_err(|e| e.to_string())?;
            g.clock = Some((pool, props.limits.timestamp_period as f64));
        }
        if std::env::var("LMX_PROF").is_ok() && fams[qfam as usize].timestamp_valid_bits > 0 {
            let cap = 65536u32;
            let pool = unsafe { g.dev.create_query_pool(&vk::QueryPoolCreateInfo::default().query_type(vk::QueryType::TIMESTAMP).query_count(cap), None) }.map_err(|e| e.to_string())?;
            g.prof = Some(Prof { pool, cap, period_ns: props.limits.timestamp_period as f64, names: Vec::new(), totals: HashMap::new() });
        }
        let mut base: Vec<(&'static str, &'static [u8])> = vec![
            ("mv_q8", MV_Q8),
            ("mv_bf16", MV_BF16),
            ("mv_f32", MV_F32),
            ("rmsnorm", RMSNORM),
            ("ew", EW),
            ("hc_combine", HC_COMBINE),
            ("hc_write", HC_WRITE),
            ("conv_silu", CONV_SILU),
            ("l2norm_heads", L2NORM_HEADS),
            ("gdn_step", GDN_STEP),
            ("gated_norm", GATED_NORM),
            ("qk_rope", QK_ROPE),
            ("attn", ATTN),
            ("ple_gate", PLE_GATE),
            ("ple_conv", PLE_CONV),
            ("mv_q4k", MV_Q4K),
            ("mm", MM),
            ("moe_gu", MOE_GU),
            ("moe_down", MOE_DOWN),
            ("moe_combine", MOE_COMBINE),
            ("moe1_gu", MOE1_GU),
            ("moe1_down", MOE1_DOWN),
            ("moe1_gux", MOE1_GUX),
            ("moe1_gux2", MOE1_GUX2),
            ("moe1_gu2", MOE1_GU2),
            ("moen_gu2", MOEN_GU2),
            ("moe_gu2", MOE_GU2),
            ("moe1_dnx", MOE1_DNX),
            ("attn_dec", ATTN_DEC),
            ("attn_comb", ATTN_COMB),
            ("idx_prep", IDX_PREP),
            ("idx_pool", IDX_POOL),
            ("idx_blk", IDX_BLK),
            ("idx_score", IDX_SCORE),
            ("idx_topk", IDX_TOPK),
            ("route1", ROUTE1),
            ("headmv", HEADMV),
            ("mla_prep", MLA_PREP),
            ("attn_mla", ATTN_MLA),
            ("mvn", MVN),
            ("waitf", WAITF),
            ("mvr_q8", MVR_Q8),
            ("mvr_q8x", MVR_Q8X),
            ("mvr_q4k", MVR_Q4K),
            ("mvs_q8", MVS_Q8),
            ("mvs_q4k", MVS_Q4K),
            ("mvn4", MVN4),
            ("mvb_q8", MVB_Q8),
            ("t_gemm", T_GEMM),
            ("t_rms", T_RMS),
            ("t_colsum", T_COLSUM),
            ("t_attf", T_ATTF),
            ("t_attbq", T_ATTBQ),
            ("t_attbkv", T_ATTBKV),
            ("t_ew", T_EW),
            ("t_rope", T_ROPE),
            ("t_ce", T_CE),
            ("t_adam", T_ADAM),
            ("t_sumsq", T_SUMSQ),
            ("mvb_bf", MVB_BF),
            ("mvb_f32", MVB_F32),
            ("mvb_q4k", MVB_Q4K),
            ("mred", MRED),
            ("tap_cap", TAP_CAP),
            ("drope", DROPE),
            ("dattn", DATTN),
            ("dattn4", DATTN4),
            ("dconv", DCONV),
            ("dmax", DMAX),
            ("attn_gqa", ATTN_GQA),
            ("moen_gu", MOEN_GU),
            ("moen_down", MOEN_DOWN),
            ("wait1", WAIT1),
            ("wait2", WAIT2),
            ("share1", SHARE1),
            ("attn_part", ATTN_PART),
            ("dattn_part", DATTN_PART),
            ("attn_join", ATTN_JOIN),
            ("hc_late", HC_LATE),
            ("moe_fin", MOE_FIN),
            ("q8rows", Q8ROWS),
        ];
        base.retain(|x| !(cfg!(target_os = "macos") && matches!(x.0, "t_attf" | "t_attbq")) && !(plain && !PLAIN.contains(&x.0)));
        g.add_pipelines(&base)?;
        if g.dot8 && !plain && g.add_pipeline("moe_q8", MOE_Q8).is_err() {
            g.dot8 = false;
        }
        if g.dot8 && !plain && std::env::var("LMX_NOMVI").is_err() {
            g.add_pipelines(&[("mvi_l8", MVI_L8), ("mvi_l16", MVI_L16), ("mvi_l32", MVI_L32), ("mvi_l64", MVI_L64), ("mvi_l128", MVI_L128), ("mvi_l256", MVI_L256)])?;
            g.mvi_q = g.buffer(MVI_RING * MVI_SLOT)?.0;
            g.mvi_d = g.buffer(MVI_RING * 8 * 256 * 4)?.0;
            g.mvi_s = g.buffer(MVI_RING * 8 * 256 * 4)?.0;
        }
        if deep {
            g.add_deepseek()?;
        }
        Ok(g)
    }

    pub fn add_pipelines(&mut self, list: &[(&'static str, &'static [u8])]) -> Result<(), String> {
        let made = self.make_all(&list.iter().map(|x| (x.0, x.1, Vec::new())).collect::<Vec<_>>());
        for (x, p) in list.iter().zip(made) {
            self.pipes.insert(x.0, p?);
        }
        Ok(())
    }

    fn make_all(&self, list: &[(&'static str, &'static [u8], Vec<(u32, u32)>)]) -> Vec<Result<vk::Pipeline, String>> {
        let next = std::sync::atomic::AtomicUsize::new(0);
        let made: Vec<std::sync::Mutex<Option<Result<vk::Pipeline, String>>>> = list.iter().map(|_| std::sync::Mutex::new(None)).collect();
        let many = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4).min(list.len());
        let (dev, layout, wave) = (&self.dev, self.layout, (self.wave, self.pin));
        std::thread::scope(|s| {
            for _ in 0..many {
                s.spawn(|| loop {
                    let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some((name, spv, with)) = list.get(i) else { break };
                    *made[i].lock().unwrap() = Some(make_pipe(dev, layout, wave, name, spv, with, false));
                });
            }
        });
        made.into_iter().map(|m| m.into_inner().unwrap().unwrap_or(Err("a pipeline is missing".into()))).collect()
    }

    pub fn add_pipeline(&mut self, name: &'static str, spv: &[u8]) -> Result<(), String> {
        let p = self.pipeline(name, spv, &[], false)?;
        self.pipes.insert(name, p);
        Ok(())
    }

    pub fn add_forms(&mut self, list: &[Form]) -> Result<(), String> {
        let list: Vec<&Form> = list.iter().filter(|f| !self.forms.contains_key(&(f.name, f.kind, f.form))).collect();
        let made = self.make_all(&list.iter().map(|f| (f.name, f.spv, f.with.clone())).collect::<Vec<_>>());
        let keys: Vec<_> = list.iter().map(|f| (f.name, f.kind, f.form)).collect();
        for (k, p) in keys.into_iter().zip(made) {
            self.forms.insert(k, p?);
        }
        Ok(())
    }

    fn pipeline(&self, name: &str, spv: &[u8], with: &[(u32, u32)], full: bool) -> Result<vk::Pipeline, String> {
        make_pipe(&self.dev, self.layout, (self.wave, self.pin), name, spv, with, full)
    }

    fn alloc_raw(&mut self, size: u64, kind: Mem) -> Result<Buf, String> {
        let host = kind != Mem::Device;
        unsafe {
            let usage = vk::BufferUsageFlags::STORAGE_BUFFER | vk::BufferUsageFlags::TRANSFER_SRC | vk::BufferUsageFlags::TRANSFER_DST | vk::BufferUsageFlags::SHADER_DEVICE_ADDRESS;
            let info = vk::BufferCreateInfo::default().size(size).usage(usage);
            let info = if self.share.len() > 1 { info.sharing_mode(vk::SharingMode::CONCURRENT).queue_family_indices(&self.share) } else { info.sharing_mode(vk::SharingMode::EXCLUSIVE) };
            let buf = self.dev.create_buffer(&info, None).map_err(|e| e.to_string())?;
            let req = self.dev.get_buffer_memory_requirements(buf);
            let coherent = vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
            let ti = match kind {
                Mem::Device => find_type(&self.mem, req.memory_type_bits, vk::MemoryPropertyFlags::DEVICE_LOCAL, vk::MemoryPropertyFlags::HOST_VISIBLE),
                Mem::Upload => find_type(&self.mem, req.memory_type_bits, coherent, vk::MemoryPropertyFlags::DEVICE_LOCAL),
                Mem::Mailbox if std::env::var("LMX_MAIL").is_ok_and(|v| v == "slow") => find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::DEVICE_UNCACHED_AMD, vk::MemoryPropertyFlags::DEVICE_LOCAL | vk::MemoryPropertyFlags::HOST_CACHED),
                Mem::Mailbox | Mem::Post if !self.coherent_amd && self.has_type(req.memory_type_bits, coherent | vk::MemoryPropertyFlags::HOST_CACHED) => find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::HOST_CACHED, vk::MemoryPropertyFlags::DEVICE_LOCAL),
                Mem::Mailbox | Mem::Post => find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::DEVICE_UNCACHED_AMD | vk::MemoryPropertyFlags::HOST_CACHED, vk::MemoryPropertyFlags::DEVICE_LOCAL)
                    .filter(|&i| self.coherent_amd && self.mem.memory_types[i as usize].property_flags.contains(coherent | vk::MemoryPropertyFlags::DEVICE_UNCACHED_AMD | vk::MemoryPropertyFlags::HOST_CACHED))
                    .or_else(|| find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::DEVICE_UNCACHED_AMD, vk::MemoryPropertyFlags::DEVICE_LOCAL).filter(|&i| self.coherent_amd && self.mem.memory_types[i as usize].property_flags.contains(coherent | vk::MemoryPropertyFlags::DEVICE_UNCACHED_AMD)))
                    .or_else(|| find_type(&self.mem, req.memory_type_bits, coherent, vk::MemoryPropertyFlags::DEVICE_LOCAL)),
                Mem::Reply if std::env::var("LMX_NOBAR1").is_err() && self.has_type(req.memory_type_bits, coherent | vk::MemoryPropertyFlags::DEVICE_LOCAL) => find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::DEVICE_LOCAL, vk::MemoryPropertyFlags::HOST_CACHED),
                Mem::Reply => find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::HOST_CACHED, vk::MemoryPropertyFlags::DEVICE_LOCAL)
                    .or_else(|| find_type(&self.mem, req.memory_type_bits, coherent, vk::MemoryPropertyFlags::DEVICE_LOCAL)),
                Mem::Readback => find_type(&self.mem, req.memory_type_bits, coherent | vk::MemoryPropertyFlags::HOST_CACHED, vk::MemoryPropertyFlags::DEVICE_LOCAL)
                    .filter(|&i| self.mem.memory_types[i as usize].property_flags.contains(coherent | vk::MemoryPropertyFlags::HOST_CACHED))
                    .or_else(|| find_type(&self.mem, req.memory_type_bits, coherent, vk::MemoryPropertyFlags::DEVICE_LOCAL)),
            }
            .ok_or("no memory type")?;
            let mut flags = vk::MemoryAllocateFlagsInfo::default().flags(vk::MemoryAllocateFlags::DEVICE_ADDRESS);
            let mut rank = vk::MemoryPriorityAllocateInfoEXT::default().priority(1.0);
            let ai = vk::MemoryAllocateInfo::default().allocation_size(req.size).memory_type_index(ti).push_next(&mut flags);
            let ai = if self.firm && !host { ai.push_next(&mut rank) } else { ai };
            let mem = match self.dev.allocate_memory(&ai, None) {
                Ok(m) => m,
                Err(e) => {
                    self.dev.destroy_buffer(buf, None);
                    return Err(format!("allocate {} MB{}: {e}", size >> 20, if host { " in RAM" } else { " on the graphics card" }));
                }
            };
            self.dev.bind_buffer_memory(buf, mem, 0).map_err(|e| e.to_string())?;
            let addr = self.dev.get_buffer_device_address(&vk::BufferDeviceAddressInfo::default().buffer(buf));
            let ptr = if host { self.dev.map_memory(mem, 0, vk::WHOLE_SIZE, vk::MemoryMapFlags::empty()).map_err(|e| e.to_string())? as *mut u8 } else { std::ptr::null_mut() };
            if kind == Mem::Mailbox {
                let n = (size as usize / 4).min(16384);
                let p = ptr as *mut u32;
                (0..n).for_each(|i| p.add(i).write_volatile(0));
                let t = std::time::Instant::now();
                let sum = (0..n).fold(0u32, |s, i| s.wrapping_add(p.add(i).read_volatile()));
                let per = t.elapsed().as_secs_f64() * 1e9 / n as f64;
                crate::ipc::log("info", format!("exchange memory: type {ti}, flags {:#x}, the processor reads a value in {per:.1} ns{}", self.mem.memory_types[ti as usize].property_flags.as_raw(), if sum == 1 { "." } else { "" }));
            }
            if kind == Mem::Reply {
                crate::ipc::log("info", format!("reply memory: type {ti}, flags {:#x} ({:.1} MB)", self.mem.memory_types[ti as usize].property_flags.as_raw(), req.size as f64 / 1e6));
            }
            if !host || (kind == Mem::Reply && !cfg!(target_os = "macos") && self.mem.memory_types[ti as usize].property_flags.contains(vk::MemoryPropertyFlags::DEVICE_LOCAL)) {
                self.vram_used += req.size;
            }
            Ok(Buf { buf, mem, addr, ptr })
        }
    }

    fn has_type(&self, bits: u32, want: vk::MemoryPropertyFlags) -> bool {
        (0..self.mem.memory_type_count).any(|i| bits >> i & 1 == 1 && self.mem.memory_types[i as usize].property_flags.contains(want))
    }

    pub fn timing(&self) -> bool {
        self.prof.is_some()
    }

    pub fn buffer(&mut self, size: u64) -> Result<(u64, vk::Buffer), String> {
        let b = self.alloc_raw(size.max(256), Mem::Device)?;
        let out = (b.addr, b.buf);
        self.owned.push(b);
        Ok(out)
    }

    pub fn host_buffer(&mut self, size: u64) -> Result<(u64, vk::Buffer, *mut u8), String> {
        let b = self.alloc_raw(size.max(256), Mem::Upload)?;
        let out = (b.addr, b.buf, b.ptr);
        self.owned.push(b);
        Ok(out)
    }

    pub fn post_buffer(&mut self, size: u64) -> Result<(u64, vk::Buffer, *mut u8), String> {
        let b = self.alloc_raw(size.max(256), Mem::Post)?;
        let out = (b.addr, b.buf, b.ptr);
        self.owned.push(b);
        Ok(out)
    }

    pub fn reply_buffer(&mut self, size: u64) -> Result<(u64, vk::Buffer, *mut u8), String> {
        let b = self.alloc_raw(size.max(256), Mem::Reply).or_else(|_| self.alloc_raw(size.max(256), Mem::Mailbox))?;
        let out = (b.addr, b.buf, b.ptr);
        self.owned.push(b);
        Ok(out)
    }

    pub fn has_bar1(&self) -> bool {
        let want = vk::MemoryPropertyFlags::DEVICE_LOCAL | vk::MemoryPropertyFlags::HOST_VISIBLE | vk::MemoryPropertyFlags::HOST_COHERENT;
        (0..self.mem.memory_type_count).any(|i| {
            let f = self.mem.memory_types[i as usize].property_flags;
            f.contains(want) && !f.contains(vk::MemoryPropertyFlags::HOST_CACHED)
        })
    }

    fn add_deepseek(&mut self) -> Result<(), String> {
        for (n, spv) in DEEP.iter().copied() {
            let second: &[u32] = match n {
                "v4" => &[0, 1],
                "v4gu" | "v8" | "ds_hcm" => &[0],
                "e_gu" | "e_dn" => &[4, 15],
                _ => {
                    self.add_pipeline(n, spv)?;
                    continue;
                }
            };
            for a in 1..=MANY as u32 {
                for b in second {
                    let p = self.pipeline(n, spv, &[(0, a), (1, *b), (8, self.wave), (9, 1)], n != "ds_hcm")?;
                    self.forms.insert((n, a, *b), p);
                }
            }
        }
        Ok(())
    }

    pub fn shared_room(&self) -> u64 {
        self.mem.memory_heaps[..self.mem.memory_heap_count as usize].iter().filter(|h| !h.flags.contains(vk::MemoryHeapFlags::DEVICE_LOCAL)).map(|h| h.size).max().unwrap_or(self.size() / 2)
    }

    pub fn let_go(&mut self, buf: vk::Buffer) {
        if let Some(b) = self.owned.iter_mut().find(|b| b.buf == buf) {
            unsafe {
                self.dev.destroy_buffer(b.buf, None);
                self.dev.free_memory(b.mem, None);
            }
            (b.buf, b.mem) = (vk::Buffer::null(), vk::DeviceMemory::null());
        }
    }

    pub fn ports(&self) -> bool {
        self.porter.is_some()
    }

    pub fn whose(&self, addr: u64) -> Option<(vk::Buffer, u64)> {
        self.owned.iter().filter(|b| b.addr <= addr).max_by_key(|b| b.addr).map(|b| (b.buf, addr - b.addr))
    }

    pub fn ship(&mut self, first: &[(vk::Buffer, u64, vk::Buffer, u64, u64)], list: &[(vk::Buffer, u64, vk::Buffer, u64, u64)], flag: (vk::Buffer, u64, u32)) -> Result<bool, String> {
        let Some(p) = &mut self.porter else { return Ok(false) };
        let i = p.turn % p.ships.len();
        let (cmd, fence, busy) = p.ships[i];
        unsafe {
            if busy {
                if !self.dev.get_fence_status(fence).unwrap_or(false) {
                    return Ok(false);
                }
                self.dev.reset_fences(&[fence]).map_err(|e| e.to_string())?;
                p.ships[i].2 = false;
            }
            self.dev.begin_command_buffer(cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).map_err(|e| e.to_string())?;
            for (i, round) in [first, list].into_iter().enumerate() {
                if round.is_empty() {
                    continue;
                }
                for c in round {
                    self.dev.cmd_copy_buffer(cmd, c.0, c.2, &[vk::BufferCopy { src_offset: c.1, dst_offset: c.3, size: c.4 }]);
                }
                let b = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::TRANSFER_READ | vk::AccessFlags::TRANSFER_WRITE).dst_access_mask(if i == 0 { vk::AccessFlags::TRANSFER_WRITE | vk::AccessFlags::HOST_READ } else { vk::AccessFlags::TRANSFER_WRITE })];
                self.dev.cmd_pipeline_barrier(cmd, vk::PipelineStageFlags::TRANSFER, if i == 0 { vk::PipelineStageFlags::TRANSFER | vk::PipelineStageFlags::HOST } else { vk::PipelineStageFlags::TRANSFER }, vk::DependencyFlags::empty(), &b, &[], &[]);
            }
            self.dev.cmd_update_buffer(cmd, flag.0, flag.1, &flag.2.to_le_bytes());
            self.dev.end_command_buffer(cmd).map_err(|e| e.to_string())?;
            let cbs = [cmd];
            self.dev.queue_submit(p.queue, &[vk::SubmitInfo::default().command_buffers(&cbs)], fence).map_err(|e| e.to_string())?;
        }
        p.ships[i].2 = true;
        p.turn += 1;
        Ok(true)
    }

    pub fn hold(&mut self, size: u64) {
        let was = self.vram_used;
        self.held = self.alloc_raw(size, Mem::Device).ok();
        self.vram_used = was;
    }

    pub fn unhold(&mut self) {
        if let Some(b) = self.held.take() {
            unsafe {
                self.dev.destroy_buffer(b.buf, None);
                self.dev.free_memory(b.mem, None);
            }
        }
    }

    pub fn pace(&mut self) -> Vec<(vk::Buffer, u64, f64)> {
        let Some((pool, ns)) = self.clock else { return Vec::new() };
        let list: Vec<(vk::Buffer, u64)> = self.arena.iter().filter(|a| a.2 >= 4 * MM_PART).map(|a| (self.owned[a.0 as usize].buf, a.2)).filter(|b| b.0 != vk::Buffer::null()).take(PARTS as usize).collect();
        let Some((to, at)) = self.whose(self.mm_part) else { return Vec::new() };
        if list.is_empty() || self.recording || self.wait_all().is_err() {
            return Vec::new();
        }
        let mut ts = vec![0u64; list.len() + 1];
        for _ in 0..2 {
            self.begin();
            unsafe {
                self.dev.cmd_reset_query_pool(self.cmd, pool, 0, PARTS + 1);
                self.dev.cmd_write_timestamp(self.cmd, vk::PipelineStageFlags::BOTTOM_OF_PIPE, pool, 0);
            }
            for (i, (from, size)) in list.iter().enumerate() {
                unsafe { self.dev.cmd_copy_buffer(self.cmd, *from, to, &[vk::BufferCopy { src_offset: (size / 2) & !255, dst_offset: at, size: MM_PART }]) };
                self.barrier();
                unsafe { self.dev.cmd_write_timestamp(self.cmd, vk::PipelineStageFlags::BOTTOM_OF_PIPE, pool, i as u32 + 1) };
            }
            if self.submit_wait().is_err() || unsafe { self.dev.get_query_pool_results(pool, 0, &mut ts, vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT) }.is_err() {
                return Vec::new();
            }
        }
        list.iter().enumerate().map(|(i, b)| (b.0, b.1, MM_PART as f64 / (ts[i + 1].saturating_sub(ts[i]).max(1) as f64 * ns))).collect()
    }

    pub fn astray(&mut self) -> (Vec<vk::Buffer>, u64) {
        let p = self.pace();
        let best = p.iter().map(|x| x.2).fold(0.0, f64::max);
        let slow: Vec<&(vk::Buffer, u64, f64)> = p.iter().filter(|x| x.2 * 3.0 < best).collect();
        if !slow.is_empty() || std::env::var("LMX_PACE").is_ok() {
            crate::ipc::log("info", format!("graphics memory: {} of {} parts lie outside the card ({} GB/s)", slow.len(), p.len(), p.iter().map(|x| format!("{:.0}", x.2)).collect::<Vec<_>>().join(" ")));
        }
        (slow.iter().map(|x| x.0).collect(), slow.iter().map(|x| x.1).sum())
    }

    pub fn drop_part(&mut self, buf: vk::Buffer) {
        let size = self.arena.iter().find(|a| self.owned[a.0 as usize].buf == buf).map(|a| a.2).unwrap_or(0);
        self.arena.retain(|a| self.owned[a.0 as usize].buf != buf);
        self.let_go(buf);
        self.vram_used = self.vram_used.saturating_sub(size);
    }

    pub fn parts(&self) -> Vec<(vk::Buffer, u64)> {
        self.arena.iter().map(|a| (self.owned[a.0 as usize].buf, a.1)).collect()
    }

    pub fn slack(&self) -> u64 {
        self.arena.iter().map(|a| a.2 - a.1).sum()
    }

    pub fn mailbox_buffer(&mut self, size: u64) -> Result<(u64, vk::Buffer, *mut u8), String> {
        if std::env::var("LMX_MEMTYPES").is_ok() {
            for i in 0..self.mem.memory_type_count {
                eprintln!("memory type {i}: {:#x}", self.mem.memory_types[i as usize].property_flags.as_raw());
            }
        }
        let b = self.alloc_raw(size.max(256), Mem::Mailbox)?;
        let out = (b.addr, b.buf, b.ptr);
        self.owned.push(b);
        Ok(out)
    }

    pub fn readback_buffer(&mut self, size: u64) -> Result<(u64, vk::Buffer, *mut u8), String> {
        let b = self.alloc_raw(size.max(256), Mem::Readback)?;
        let out = (b.addr, b.buf, b.ptr);
        self.owned.push(b);
        Ok(out)
    }

    pub fn copy(&mut self, src: vk::Buffer, src_off: u64, dst: vk::Buffer, dst_off: u64, size: u64) {
        self.begin();
        self.steps += 1;
        unsafe {
            self.dev.cmd_copy_buffer(self.cmd, src, dst, &[vk::BufferCopy { src_offset: src_off, dst_offset: dst_off, size }]);
        }
        self.stamp("copy");
    }

    pub fn update_u32(&mut self, dst: vk::Buffer, off: u64, data: &[u32]) {
        self.begin();
        self.steps += 1;
        let bytes: &[u8] = unsafe { std::slice::from_raw_parts(data.as_ptr() as *const u8, data.len() * 4) };
        for (i, chunk) in bytes.chunks(65536).enumerate() {
            unsafe { self.dev.cmd_update_buffer(self.cmd, dst, off + (i * 65536) as u64, chunk) };
        }
    }

    pub fn fill_u32(&mut self, dst: vk::Buffer, size: u64, value: u32) {
        self.begin();
        unsafe {
            self.dev.cmd_fill_buffer(self.cmd, dst, 0, size, value);
        }
    }

    pub fn fill_zero(&mut self, dst: vk::Buffer, size: u64) {
        self.begin();
        unsafe {
            self.dev.cmd_fill_buffer(self.cmd, dst, 0, size, 0);
        }
    }

    pub fn arena_keep(&mut self, size: u64) -> Result<(), String> {
        self.held = Some(self.alloc_raw(size, Mem::Device)?);
        Ok(())
    }

    pub fn arena_give(&mut self, size: u64) {
        if let Some(b) = self.held.take() {
            self.owned.push(b);
            self.arena.insert(0, ((self.owned.len() - 1) as u64, 0, size));
        }
    }

    pub fn arena_alloc(&mut self, size: u64) -> Result<(u64, vk::Buffer, u64), String> {
        let size = (size + 255) & !255;
        for (idx, a) in self.arena.iter_mut().enumerate() {
            if a.1 + size <= a.2 {
                let off = a.1;
                a.1 += size;
                let b = &self.owned[a.0 as usize];
                let _ = idx;
                return Ok((b.addr + off, b.buf, off));
            }
        }
        let mut chunk = self.chunk.max(size);
        let b = loop {
            match self.alloc_raw(chunk, Mem::Device) {
                Ok(b) => break b,
                Err(e) => {
                    if chunk <= size || self.chunk < ARENA_CHUNK {
                        return Err(e);
                    }
                    chunk = (chunk / 2).max(size);
                }
            }
        };
        let addr = b.addr;
        let buf = b.buf;
        self.owned.push(b);
        self.arena.push(((self.owned.len() - 1) as u64, size, chunk));
        Ok((addr, buf, 0))
    }

    pub fn upload(&mut self, dst: vk::Buffer, dst_off: u64, data: &[u8]) -> Result<(), String> {
        self.flush_stage()?;
        let (sbuf, sptr) = {
            let s = self.staging.as_ref().unwrap();
            (s.buf, s.ptr)
        };
        let mut done = 0usize;
        while done < data.len() {
            let n = (data.len() - done).min(STAGING as usize);
            unsafe { std::ptr::copy_nonoverlapping(data.as_ptr().add(done), sptr, n) };
            self.begin();
            unsafe {
                self.dev.cmd_copy_buffer(self.cmd, sbuf, dst, &[vk::BufferCopy { src_offset: 0, dst_offset: dst_off + done as u64, size: n as u64 }]);
            }
            self.submit_wait()?;
            done += n;
        }
        Ok(())
    }

    pub fn download_f32(&mut self, src: vk::Buffer, src_off: u64, n: usize) -> Result<Vec<f32>, String> {
        self.flush_stage()?;
        let (sbuf, sptr) = {
            let s = self.staging.as_ref().unwrap();
            (s.buf, s.ptr)
        };
        let bytes = (n * 4) as u64;
        self.begin();
        unsafe {
            self.dev.cmd_copy_buffer(self.cmd, src, sbuf, &[vk::BufferCopy { src_offset: src_off, dst_offset: 0, size: bytes }]);
        }
        self.submit_wait()?;
        let mut out = vec![0f32; n];
        unsafe { std::ptr::copy_nonoverlapping(sptr as *const f32, out.as_mut_ptr(), n) };
        Ok(out)
    }

    pub fn clear(&self) -> bool {
        self.recording || !self.pending || unsafe { self.dev.get_fence_status(self.fence) }.unwrap_or(true)
    }

    pub fn pass_on(&mut self) -> Result<(), String> {
        if self.timing() {
            return self.submit_wait();
        }
        self.submit_flip().map(|_| ())
    }

    pub fn begin(&mut self) {
        if self.recording {
            return;
        }
        let _ = self.wait();
        unsafe {
            self.dev.reset_command_buffer(self.cmd, vk::CommandBufferResetFlags::empty()).ok();
            self.dev.begin_command_buffer(self.cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).ok();
            if let Some(p) = self.prof.as_mut() {
                p.names.clear();
                self.dev.cmd_reset_query_pool(self.cmd, p.pool, 0, p.cap);
                self.dev.cmd_write_timestamp(self.cmd, vk::PipelineStageFlags::TOP_OF_PIPE, p.pool, 0);
            }
        }
        self.recording = true;
    }

    fn stamp(&mut self, name: &'static str) {
        if let Some(p) = self.prof.as_mut() {
            let q = p.names.len() as u32 + 1;
            if q < p.cap {
                unsafe { self.dev.cmd_write_timestamp(self.cmd, vk::PipelineStageFlags::BOTTOM_OF_PIPE, p.pool, q) };
                p.names.push(name);
            }
        }
    }

    fn collect(&mut self) {
        if let Some(p) = self.prof.as_mut() {
            let n = p.names.len();
            if n == 0 {
                return;
            }
            let mut ts = vec![0u64; n + 1];
            let ok = unsafe { self.dev.get_query_pool_results(p.pool, 0, &mut ts, vk::QueryResultFlags::TYPE_64 | vk::QueryResultFlags::WAIT) }.is_ok();
            if ok {
                for i in 0..n {
                    let d = ts[i + 1].saturating_sub(ts[i]) as f64 * p.period_ns / 1e6;
                    let e = p.totals.entry(p.names[i]).or_insert((0.0, 0));
                    e.0 += d;
                    e.1 += 1;
                }
            }
            p.names.clear();
        }
    }

    pub fn prof_report(&mut self) -> Option<String> {
        let p = self.prof.as_mut()?;
        let mut v: Vec<(&'static str, (f64, u64))> = p.totals.drain().collect();
        v.sort_by(|a, b| b.1 .0.total_cmp(&a.1 .0));
        let total: f64 = v.iter().map(|x| x.1 .0).sum();
        let mut s = format!("GPU busy {total:.1} ms total\n");
        for (name, (ms, n)) in v {
            s.push_str(&format!("  {name:<14} {ms:>9.1} ms  {n:>7} calls  {:>7.1} us avg\n", ms * 1000.0 / n.max(1) as f64));
        }
        Some(s)
    }

    pub fn tag_shape(&mut self, pipe: &str, rows: usize, cols: usize) {
        static NAMES: std::sync::Mutex<Vec<(String, &'static str)>> = std::sync::Mutex::new(Vec::new());
        if self.prof.is_none() {
            return;
        }
        let key = format!("{pipe} {rows}x{cols}");
        let mut v = NAMES.lock().unwrap();
        let s = match v.iter().find(|e| e.0 == key) {
            Some(e) => e.1,
            None => {
                let s: &'static str = Box::leak(key.clone().into_boxed_str());
                v.push((key, s));
                s
            }
        };
        self.tag = Some(s);
    }

    pub fn dispatch(&mut self, pipe: &str, push: &Push, groups: u32) {
        self.dispatch2(pipe, push, groups, 1);
    }

    pub fn dispatch2(&mut self, pipe: &str, push: &Push, gx: u32, gy: u32) {
        if gx == 0 || gy == 0 {
            return;
        }
        self.begin();
        let (name, p) = self.pipes.get_key_value(pipe).map(|(k, p)| (*k, *p)).unwrap_or_else(|| panic!("no pipeline {pipe}"));
        self.run(name, p, push, gx, gy);
    }

    pub fn form(&mut self, pipe: &'static str, a: usize, b: u32, push: &Push, gx: u32, gy: u32) {
        if gx == 0 || gy == 0 {
            return;
        }
        self.begin();
        let p = *self.forms.get(&(pipe, a as u32, b)).unwrap_or_else(|| panic!("no pipeline {pipe} {a} {b}"));
        self.run(pipe, p, push, gx, gy);
    }

    fn run(&mut self, name: &'static str, p: vk::Pipeline, push: &Push, gx: u32, gy: u32) {
        self.steps += 1;
        unsafe {
            self.dev.cmd_bind_pipeline(self.cmd, vk::PipelineBindPoint::COMPUTE, p);
            self.dev.cmd_push_constants(self.cmd, self.layout, vk::ShaderStageFlags::COMPUTE, 0, push.bytes());
            self.dev.cmd_dispatch(self.cmd, gx, gy, 1);
        }
        if self.prof.is_some() {
            let name = self.tag.take().unwrap_or(name);
            self.stamp(name);
        }
        if self.sync_all {
            self.barrier();
        }
    }

    pub fn stage(&mut self, dst: vk::Buffer, dst_off: u64, parts: &[&[u8]]) -> Result<(), String> {
        let total: usize = parts.iter().map(|p| p.len()).sum();
        if total as u64 > STAGING {
            self.flush_stage()?;
            let mut off = dst_off;
            for p in parts {
                self.upload(dst, off, p)?;
                off += p.len() as u64;
            }
            return Ok(());
        }
        if self.stage_used + total as u64 > STAGING {
            self.flush_stage()?;
        }
        if self.stage_used == 0 {
            self.wait()?;
        }
        let (sbuf, sptr) = {
            let s = self.staging.as_ref().unwrap();
            (s.buf, s.ptr)
        };
        let mut at = self.stage_used as usize;
        for p in parts {
            unsafe { std::ptr::copy_nonoverlapping(p.as_ptr(), sptr.add(at), p.len()) };
            at += p.len();
        }
        self.begin();
        unsafe {
            self.dev.cmd_copy_buffer(self.cmd, sbuf, dst, &[vk::BufferCopy { src_offset: self.stage_used, dst_offset: dst_off, size: total as u64 }]);
        }
        self.stage_used = (at as u64 + 255) & !255;
        Ok(())
    }

    pub fn stage_done(&mut self) {
        if !self.recording && !self.pending {
            self.stage_used = 0;
        }
    }

    pub fn stage_all(&mut self, list: &[(vk::Buffer, u64, Vec<&[u8]>)]) -> Result<(), String> {
        const PIECE: usize = 256 << 10;
        let size = |p: &[&[u8]]| p.iter().map(|x| x.len()).sum::<usize>();
        let mut i = 0;
        while i < list.len() {
            if self.stage_used + size(&list[i].2) as u64 > STAGING {
                self.flush_stage()?;
            }
            if self.stage_used == 0 {
                self.wait()?;
            }
            let (sbuf, sptr) = {
                let s = self.staging.as_ref().unwrap();
                (s.buf, s.ptr as usize)
            };
            let mut at = self.stage_used as usize;
            let mut jobs: Vec<(usize, &[u8])> = Vec::new();
            let mut sends: Vec<(vk::Buffer, vk::BufferCopy)> = Vec::new();
            while i < list.len() {
                let (dst, off, parts) = &list[i];
                let total = size(parts);
                if total as u64 > STAGING {
                    return Err("an expert is larger than the upload buffer".into());
                }
                if (at + total) as u64 > STAGING {
                    break;
                }
                sends.push((*dst, vk::BufferCopy { src_offset: at as u64, dst_offset: *off, size: total as u64 }));
                let mut o = at;
                for p in parts {
                    for ch in p.chunks(PIECE) {
                        jobs.push((o, ch));
                        o += ch.len();
                    }
                }
                at = (at + total + 255) & !255;
                i += 1;
            }
            crate::pool::get().run(jobs.len(), |k| {
                let (o, ch) = jobs[k];
                unsafe { std::ptr::copy_nonoverlapping(ch.as_ptr(), (sptr + o) as *mut u8, ch.len()) };
            });
            self.begin();
            for (dst, c) in &sends {
                unsafe { self.dev.cmd_copy_buffer(self.cmd, sbuf, *dst, &[*c]) };
            }
            self.stamp("stage");
            self.stage_used = at as u64;
        }
        Ok(())
    }

    pub fn stage_half(&mut self, side: usize, list: &[(vk::Buffer, u64, Vec<&[u8]>)]) -> Result<(), String> {
        const PIECE: usize = 256 << 10;
        self.begin();
        let (sbuf, sptr) = {
            let s = self.staging.as_ref().unwrap();
            (s.buf, s.ptr as usize)
        };
        let room = STAGING as usize / 2;
        let mut at = side * room;
        let mut jobs: Vec<(usize, &[u8])> = Vec::new();
        let mut sends: Vec<(vk::Buffer, vk::BufferCopy)> = Vec::new();
        for (dst, off, parts) in list {
            let total: usize = parts.iter().map(|p| p.len()).sum();
            if at + total > (side + 1) * room {
                return Err("too many experts for one trip".into());
            }
            sends.push((*dst, vk::BufferCopy { src_offset: at as u64, dst_offset: *off, size: total as u64 }));
            let mut o = at;
            for p in parts {
                for ch in p.chunks(PIECE) {
                    jobs.push((o, ch));
                    o += ch.len();
                }
            }
            at = (at + total + 15) & !15;
        }
        crate::pool::get().run(jobs.len(), |k| {
            let (o, ch) = jobs[k];
            unsafe { std::ptr::copy_nonoverlapping(ch.as_ptr(), (sptr + o) as *mut u8, ch.len()) };
        });
        for (dst, c) in &sends {
            unsafe { self.dev.cmd_copy_buffer(self.cmd, sbuf, *dst, &[*c]) };
        }
        self.stamp("stage");
        Ok(())
    }

    pub fn half_stage() -> usize {
        STAGING as usize / 2
    }

    pub fn calm(&mut self) -> Result<(), String> {
        self.submit_flip()?;
        self.wait_slot(self.slot)?;
        self.wait_slot(self.slot ^ 1)
    }

    pub fn zero(&mut self, dst: vk::Buffer, off: u64, size: u64) {
        self.begin();
        unsafe { self.dev.cmd_fill_buffer(self.cmd, dst, off, size, 0) };
    }

    pub fn flush_stage(&mut self) -> Result<(), String> {
        if self.stage_used > 0 {
            self.submit_wait()?;
            self.stage_used = 0;
        }
        Ok(())
    }

    pub fn barrier(&mut self) {
        self.begin();
        if self.sync_all {
            let mb = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::SHADER_WRITE).dst_access_mask(vk::AccessFlags::SHADER_READ)];
            unsafe { self.dev.cmd_pipeline_barrier(self.cmd, vk::PipelineStageFlags::COMPUTE_SHADER, vk::PipelineStageFlags::COMPUTE_SHADER, vk::DependencyFlags::empty(), &mb, &[], &[]) };
            return;
        }
        let mb = [vk::MemoryBarrier::default()
            .src_access_mask(vk::AccessFlags::SHADER_WRITE | vk::AccessFlags::TRANSFER_WRITE)
            .dst_access_mask(vk::AccessFlags::SHADER_READ | vk::AccessFlags::SHADER_WRITE | vk::AccessFlags::TRANSFER_READ)];
        unsafe {
            self.dev.cmd_pipeline_barrier(
                self.cmd,
                vk::PipelineStageFlags::COMPUTE_SHADER | vk::PipelineStageFlags::TRANSFER,
                vk::PipelineStageFlags::COMPUTE_SHADER | vk::PipelineStageFlags::TRANSFER,
                vk::DependencyFlags::empty(),
                &mb,
                &[],
                &[],
            );
        }
    }

    pub fn tell(&mut self, buf: vk::Buffer, off: u64, v: u32) {
        self.begin();
        let all = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::SHADER_WRITE | vk::AccessFlags::TRANSFER_WRITE).dst_access_mask(vk::AccessFlags::HOST_READ | vk::AccessFlags::TRANSFER_WRITE)];
        let own = [vk::MemoryBarrier::default().src_access_mask(vk::AccessFlags::TRANSFER_WRITE).dst_access_mask(vk::AccessFlags::HOST_READ)];
        unsafe {
            self.dev.cmd_pipeline_barrier(self.cmd, vk::PipelineStageFlags::COMPUTE_SHADER | vk::PipelineStageFlags::TRANSFER, vk::PipelineStageFlags::TRANSFER | vk::PipelineStageFlags::HOST, vk::DependencyFlags::empty(), &all, &[], &[]);
            self.dev.cmd_update_buffer(self.cmd, buf, off, &v.to_le_bytes());
            self.dev.cmd_pipeline_barrier(self.cmd, vk::PipelineStageFlags::TRANSFER, vk::PipelineStageFlags::HOST, vk::DependencyFlags::empty(), &own, &[], &[]);
        }
    }

    pub fn submit(&mut self) -> Result<(), String> {
        if !self.recording {
            return Ok(());
        }
        let t0 = std::time::Instant::now();
        unsafe {
            self.dev.end_command_buffer(self.cmd).map_err(|e| e.to_string())?;
            let cbs = [self.cmd];
            match self.relay.as_mut().filter(|r| r.hold > 0) {
                Some(r) => {
                    let (on, at, stage) = ([r.heard], [r.hold], [vk::PipelineStageFlags::ALL_COMMANDS]);
                    let mut line = vk::TimelineSemaphoreSubmitInfo::default().wait_semaphore_values(&at);
                    let si = [vk::SubmitInfo::default().command_buffers(&cbs).wait_semaphores(&on).wait_dst_stage_mask(&stage).push_next(&mut line)];
                    r.hold = 0;
                    self.dev.queue_submit(self.queue, &si, self.fence).map_err(|e| e.to_string())?;
                }
                None => {
                    let si = [vk::SubmitInfo::default().command_buffers(&cbs)];
                    self.dev.queue_submit(self.queue, &si, self.fence).map_err(|e| e.to_string())?;
                }
            }
        }
        self.t_submit += t0.elapsed().as_secs_f64();
        self.recording = false;
        self.pending = true;
        Ok(())
    }

    pub fn relays(&self) -> bool {
        self.relay.is_some()
    }

    pub fn hand_over(&mut self) -> Result<u64, String> {
        self.begin();
        let t0 = std::time::Instant::now();
        let r = self.relay.as_mut().ok_or("no relay on this system")?;
        r.count += 1;
        unsafe {
            self.dev.end_command_buffer(self.cmd).map_err(|e| e.to_string())?;
            let (cbs, on, at, stage, to, next) = ([self.cmd], [r.heard], [r.hold], [vk::PipelineStageFlags::ALL_COMMANDS], [r.told], [r.count]);
            let held = r.hold > 0;
            let mut line = vk::TimelineSemaphoreSubmitInfo::default().signal_semaphore_values(&next);
            if held {
                line = line.wait_semaphore_values(&at);
            }
            let mut si = vk::SubmitInfo::default().command_buffers(&cbs).signal_semaphores(&to);
            if held {
                si = si.wait_semaphores(&on).wait_dst_stage_mask(&stage);
            }
            self.dev.queue_submit(self.queue, &[si.push_next(&mut line)], vk::Fence::null()).map_err(|e| e.to_string())?;
            let turn = r.turn;
            std::mem::swap(&mut self.cmd, &mut r.ring[turn]);
            r.turn = (turn + 1) % r.ring.len();
            r.hold = r.count;
            self.dev.reset_command_buffer(self.cmd, vk::CommandBufferResetFlags::empty()).map_err(|e| e.to_string())?;
            self.dev.begin_command_buffer(self.cmd, &vk::CommandBufferBeginInfo::default().flags(vk::CommandBufferUsageFlags::ONE_TIME_SUBMIT)).map_err(|e| e.to_string())?;
        }
        self.t_submit += t0.elapsed().as_secs_f64();
        Ok(r.count)
    }

    pub fn told(&self, mark: u64) -> bool {
        self.relay.as_ref().map(|r| unsafe { self.dev.get_semaphore_counter_value(r.told) }.map(|v| v >= mark).unwrap_or(true)).unwrap_or(true)
    }

    pub fn reply(&self, mark: u64) {
        if let Some(r) = &self.relay {
            unsafe {
                if self.dev.get_semaphore_counter_value(r.heard).map(|v| v < mark).unwrap_or(false) {
                    self.dev.signal_semaphore(&vk::SemaphoreSignalInfo::default().semaphore(r.heard).value(mark)).ok();
                }
            }
        }
    }

    pub fn reply_all(&self) {
        if let Some(r) = &self.relay {
            self.reply(r.count);
        }
    }

    pub fn wait(&mut self) -> Result<(), String> {
        if !self.pending {
            return Ok(());
        }
        let t0 = std::time::Instant::now();
        unsafe {
            self.dev.wait_for_fences(&[self.fence], true, 60_000_000_000).map_err(|e| e.to_string())?;
            self.dev.reset_fences(&[self.fence]).map_err(|e| e.to_string())?;
        }
        self.t_fence += t0.elapsed().as_secs_f64();
        self.pending = false;
        self.collect();
        Ok(())
    }

    pub fn size(&self) -> u64 {
        self.mem.memory_heaps[..self.mem.memory_heap_count as usize].iter().filter(|h| h.flags.contains(vk::MemoryHeapFlags::DEVICE_LOCAL)).map(|h| h.size).max().unwrap_or(0)
    }

    pub fn done(&self) -> bool {
        !self.pending || unsafe { self.dev.get_fence_status(self.fence) }.unwrap_or(true)
    }

    pub fn submit_flip(&mut self) -> Result<usize, String> {
        self.submit()?;
        let done = self.slot;
        let (c, f, p) = self.alt;
        self.alt = (self.cmd, self.fence, self.pending);
        self.cmd = c;
        self.fence = f;
        self.pending = p;
        self.slot ^= 1;
        Ok(done)
    }

    pub fn wait_slot(&mut self, s: usize) -> Result<(), String> {
        if s == self.slot {
            return self.wait();
        }
        if self.alt.2 {
            let t0 = std::time::Instant::now();
            unsafe {
                self.dev.wait_for_fences(&[self.alt.1], true, 60_000_000_000).map_err(|e| e.to_string())?;
                self.dev.reset_fences(&[self.alt.1]).map_err(|e| e.to_string())?;
            }
            self.t_fence += t0.elapsed().as_secs_f64();
            self.alt.2 = false;
        }
        Ok(())
    }

    pub fn wait_all(&mut self) -> Result<(), String> {
        self.wait()?;
        let other = self.slot ^ 1;
        self.wait_slot(other)
    }

    pub fn submit_wait(&mut self) -> Result<(), String> {
        self.submit()?;
        self.wait()
    }
}

impl Drop for Gpu {
    fn drop(&mut self) {
        self.unhold();
        self.reply_all();
        unsafe {
            self.dev.device_wait_idle().ok();
            if let Some(r) = self.relay.take() {
                self.dev.destroy_semaphore(r.told, None);
                self.dev.destroy_semaphore(r.heard, None);
            }
            for p in self.pipes.values().chain(self.forms.values()) {
                self.dev.destroy_pipeline(*p, None);
            }
            self.dev.destroy_pipeline_layout(self.layout, None);
            if let Some(p) = self.prof.take() {
                self.dev.destroy_query_pool(p.pool, None);
            }
            if let Some(c) = self.clock.take() {
                self.dev.destroy_query_pool(c.0, None);
            }
            for b in self.owned.drain(..).chain(self.staging.take()) {
                self.dev.destroy_buffer(b.buf, None);
                self.dev.free_memory(b.mem, None);
            }
            self.dev.destroy_fence(self.fence, None);
            self.dev.destroy_fence(self.alt.1, None);
            self.dev.destroy_command_pool(self.pool, None);
            if let Some(p) = self.porter.take() {
                p.ships.iter().for_each(|s| self.dev.destroy_fence(s.1, None));
                self.dev.destroy_command_pool(p.pool, None);
            }
            self.dev.destroy_device(None);
        }
    }
}

#[derive(Clone, Copy)]
pub struct GpuWeight {
    pub kind: &'static str,
    pub qs: u64,
    pub sc: u64,
    pub rows: usize,
    pub cols: usize,
}

pub fn upload_weight(g: &mut Gpu, ty: u32, rows: usize, cols: usize, row_bytes: usize, data: &[u8]) -> Result<GpuWeight, String> {
    match ty {
        8 => {
            let nb = cols / 32;
            let mut qs = vec![0u8; rows * cols];
            let mut sc = vec![0u8; rows * nb * 4];
            for r in 0..rows {
                let row = &data[r * row_bytes..(r + 1) * row_bytes];
                for b in 0..nb {
                    let blk = &row[b * 34..b * 34 + 34];
                    let d = crate::quant::f16_to_f32(u16::from_le_bytes([blk[0], blk[1]]));
                    sc[(r * nb + b) * 4..(r * nb + b) * 4 + 4].copy_from_slice(&d.to_le_bytes());
                    qs[r * cols + b * 32..r * cols + b * 32 + 32].copy_from_slice(&blk[2..34]);
                }
            }
            let (qa, qb, qo) = g.arena_alloc(qs.len() as u64)?;
            g.upload(qb, qo, &qs)?;
            let (sa, sb, so) = g.arena_alloc(sc.len() as u64)?;
            g.upload(sb, so, &sc)?;
            Ok(GpuWeight { kind: "mv_q8", qs: qa, sc: sa, rows, cols })
        }
        12 => {
            let (a, b, o) = g.arena_alloc(data.len() as u64)?;
            g.upload(b, o, data)?;
            Ok(GpuWeight { kind: "mv_q4k", qs: a, sc: 0, rows, cols })
        }
        30 | 0 => {
            let (a, b, o) = g.arena_alloc(data.len() as u64)?;
            g.upload(b, o, data)?;
            Ok(GpuWeight { kind: if ty == 30 { "mv_bf16" } else { "mv_f32" }, qs: a, sc: 0, rows, cols })
        }
        t if crate::quant::supported(t) && cols % 32 == 0 => upload_weight_q8(g, t, rows, cols, row_bytes, data),
        other => Err(format!("GPU upload of ggml type {other} not supported yet")),
    }
}

pub fn upload_weight_q4(g: &mut Gpu, t: u32, rows: usize, cols: usize, row_bytes: usize, data: &[u8]) -> Result<GpuWeight, String> {
    let row = cols / 256 * 144;
    let mut out = vec![0u8; rows * row];
    let to = RawOut(out.as_mut_ptr());
    let per = 512usize;
    crate::pool::get().run(rows.div_ceil(per), |task| {
        let mut f = vec![0f32; cols];
        let mut o = vec![0u8; row];
        for r in task * per..((task + 1) * per).min(rows) {
            if crate::quant::dequantize(t, &data[r * row_bytes..(r + 1) * row_bytes], cols, &mut f).is_err() {
                continue;
            }
            f.chunks_exact(256).zip(o.chunks_exact_mut(144)).for_each(|(x, o)| crate::general::small::mixed(x, o));
            o.iter().enumerate().for_each(|(i, b)| to.put(r * row + i, *b));
        }
    });
    let (a, b, off) = g.arena_alloc(out.len() as u64)?;
    g.upload(b, off, &out)?;
    Ok(GpuWeight { kind: "mv_q4k", qs: a, sc: 0, rows, cols })
}

pub fn upload_weight_q8(g: &mut Gpu, t: u32, rows: usize, cols: usize, row_bytes: usize, data: &[u8]) -> Result<GpuWeight, String> {
    {
        {
            let nb = cols / 32;
            let mut qs = vec![0u8; rows * cols];
            let mut sc = vec![0u8; rows * nb * 4];
            let (qp, sp) = (RawOut(qs.as_mut_ptr()), RawOut(sc.as_mut_ptr()));
            let per = 512usize;
            crate::pool::get().run(rows.div_ceil(per), |task| {
                let mut f = vec![0f32; cols];
                for r in task * per..((task + 1) * per).min(rows) {
                    if crate::quant::dequantize(t, &data[r * row_bytes..(r + 1) * row_bytes], cols, &mut f).is_err() {
                        continue;
                    }
                    for b in 0..nb {
                        let blk = &f[b * 32..b * 32 + 32];
                        let d = blk.iter().fold(0f32, |m, v| m.max(v.abs())) / 127.0;
                        let inv = if d > 0.0 { 1.0 / d } else { 0.0 };
                        for (i, v) in blk.iter().enumerate() {
                            qp.put(r * cols + b * 32 + i, (v * inv).round().clamp(-127.0, 127.0) as i8 as u8);
                        }
                        for (k, byte) in d.to_le_bytes().into_iter().enumerate() {
                            sp.put((r * nb + b) * 4 + k, byte);
                        }
                    }
                }
            });
            let (qa, qb, qo) = g.arena_alloc(qs.len() as u64)?;
            g.upload(qb, qo, &qs)?;
            let (sa, sb, so) = g.arena_alloc(sc.len() as u64)?;
            g.upload(sb, so, &sc)?;
            Ok(GpuWeight { kind: "mv_q8", qs: qa, sc: sa, rows, cols })
        }
    }
}

struct RawOut(*mut u8);
unsafe impl Send for RawOut {}
unsafe impl Sync for RawOut {}

impl RawOut {
    fn put(&self, i: usize, v: u8) {
        unsafe { *self.0.add(i) = v };
    }
}

pub static MVX: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

pub fn mv(g: &mut Gpu, w: &GpuWeight, x: u64, y: u64, first_row: usize, rows: usize, accumulate: bool, alpha: f32) {
    static OLD: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let q = matches!(w.kind, "mv_q8" | "mv_q4k");
    let push = Push::new().addr(w.qs).addr(w.sc).addr(x).addr(y).u32(w.cols as u32).u32(first_row as u32).u32(accumulate as u32).f32(alpha);
    if !q || *OLD.get_or_init(|| std::env::var("LMX_OLDMV").is_ok()) {
        g.dispatch(w.kind, &push, rows as u32);
    } else if let Some(pipe) = g.picks.get(&(w.kind, w.rows, w.cols)).copied() {
        let per = match pipe {
            "mv_q8" | "mv_q4k" => 1,
            "mvr_q8x" => 64,
            _ => 8,
        };
        g.dispatch(pipe, &push.u32(rows as u32), rows.div_ceil(per) as u32);
    } else if w.cols <= 512 {
        g.dispatch(if w.kind == "mv_q8" { "mvs_q8" } else { "mvs_q4k" }, &push.u32(rows as u32), rows.div_ceil(8) as u32);
    } else if rows >= 2048 && w.kind == "mv_q8" && w.cols <= 4096 && w.cols % 32 == 0 && w.qs % 16 == 0 && MVX.load(std::sync::atomic::Ordering::Relaxed) {
        g.dispatch("mvr_q8x", &push.u32(rows as u32), rows.div_ceil(64) as u32);
    } else if rows >= 2048 {
        g.dispatch(if w.kind == "mv_q8" { "mvr_q8" } else { "mvr_q4k" }, &push.u32(rows as u32), rows.div_ceil(8) as u32);
    } else {
        g.dispatch(w.kind, &push, rows as u32);
    }
}

fn usual(w: &GpuWeight) -> &'static str {
    let q8 = w.kind == "mv_q8";
    if w.cols <= 512 {
        if q8 { "mvs_q8" } else { "mvs_q4k" }
    } else if w.rows >= 2048 && q8 && w.cols <= 4096 && w.cols % 32 == 0 && w.qs % 16 == 0 && MVX.load(std::sync::atomic::Ordering::Relaxed) {
        "mvr_q8x"
    } else if w.rows >= 2048 {
        if q8 { "mvr_q8" } else { "mvr_q4k" }
    } else {
        w.kind
    }
}

pub fn learn(g: &mut Gpu, list: &[GpuWeight]) -> Result<String, String> {
    let mut sizes: Vec<GpuWeight> = Vec::new();
    for w in list {
        if matches!(w.kind, "mv_q8" | "mv_q4k") && w.cols % 32 == 0 && !sizes.iter().any(|s| (s.kind, s.rows, s.cols) == (w.kind, w.rows, w.cols)) {
            sizes.push(*w);
        }
    }
    let wide = sizes.iter().map(|s| s.rows.max(s.cols)).max().unwrap_or(0);
    if wide == 0 {
        return Ok(String::new());
    }
    let (x, xb) = g.buffer((8 * wide * 4) as u64)?;
    let (y, yb) = g.buffer((8 * wide * 4) as u64)?;
    g.fill_u32(xb, (8 * wide * 4) as u64, 0.03f32.to_bits());
    g.submit_wait()?;
    let mut told = Vec::new();
    let (mut bytes, mut secs) = (0f64, 0f64);
    for w in &sizes {
        let now = usual(w);
        let mut can: Vec<&'static str> = if w.kind == "mv_q8" { vec!["mv_q8", "mvs_q8", "mvr_q8"] } else { vec!["mv_q4k", "mvs_q4k", "mvr_q4k"] };
        if w.kind == "mv_q8" && w.cols <= 4096 && w.qs % 16 == 0 {
            can.push("mvr_q8x");
        }
        let size = (w.rows * w.cols) as f64 * if w.kind == "mv_q8" { 1.125 } else { 0.5625 };
        let reps = ((4e6 / size) as usize).clamp(2, 24);
        let mut best = vec![f64::MAX; can.len()];
        for trial in 0..3 {
            for (i, pipe) in can.iter().enumerate() {
                g.picks.insert((w.kind, w.rows, w.cols), pipe);
                let t = std::time::Instant::now();
                for _ in 0..reps {
                    mv(g, w, x, y, 0, w.rows, false, 1.0);
                    g.barrier();
                }
                g.submit_wait()?;
                if trial > 0 {
                    best[i] = best[i].min(t.elapsed().as_secs_f64() / reps as f64);
                }
            }
        }
        let was = can.iter().position(|c| *c == now).unwrap_or(0);
        let top = (0..can.len()).min_by(|a, b| best[*a].total_cmp(&best[*b])).unwrap_or(was);
        let pick = if best[top] < 0.93 * best[was] { top } else { was };
        g.picks.insert((w.kind, w.rows, w.cols), can[pick]);
        (bytes, secs) = (bytes + size, secs + best[pick]);
        if pick != was {
            told.push(format!("{}x{} {} instead of {} ({:.0} instead of {:.0} us)", w.rows, w.cols, can[pick], now, best[pick] * 1e6, best[was] * 1e6));
        }
        if w.kind == "mv_q8" && g.mvi_q != 0 && matches!(w.cols, 256 | 512 | 1024 | 2048 | 4096 | 8192) {
            let mut both = [f64::MAX; 2];
            for trial in 0..3 {
                for (i, slow) in [false, true].into_iter().enumerate() {
                    g.slow8.insert((w.rows, w.cols), slow);
                    let t = std::time::Instant::now();
                    for _ in 0..reps.min(8) {
                        mm(g, w, x, y, 6, w.cols);
                        g.barrier();
                    }
                    g.submit_wait()?;
                    if trial > 0 {
                        both[i] = both[i].min(t.elapsed().as_secs_f64() / reps.min(8) as f64);
                    }
                }
            }
            let slow = both[1] < 0.93 * both[0];
            g.slow8.insert((w.rows, w.cols), slow);
            if slow {
                told.push(format!("{}x{} for several words without whole numbers ({:.0} instead of {:.0} us)", w.rows, w.cols, both[1] * 1e6, both[0] * 1e6));
            }
        }
    }
    g.let_go(xb);
    g.let_go(yb);
    Ok(format!("shaders for this card: {} sizes tried, {:.0} GB/s{}{}", sizes.len(), bytes / secs.max(1e-9) / 1e9, if told.is_empty() { "" } else { ", changed " }, told.join(", ")))
}

pub fn small(cols: usize) -> usize {
    cols / 32 * 10
}

pub fn q8(g: &mut Gpu, x: u64, to: u64, cols: usize, n: usize) {
    let p = Push::new().addr(x).addr(to).u32(cols as u32).u32(n as u32);
    g.dispatch("q8", &p, (n * cols / 32).div_ceil(64) as u32);
}

pub struct Out {
    pub at: u64,
    pub step: usize,
    pub pack: bool,
    pub add: bool,
}

pub fn v4(g: &mut Gpu, w: &GpuWeight, x: u64, x_step: usize, split: (usize, usize), rows: usize, n: usize, o: Out) {
    for t in (0..n).step_by(MANY) {
        let k = (n - t).min(MANY);
        let to = o.at + (t * if o.pack { small(o.step) } else { o.step } * 4) as u64;
        let p = Push::new().addr(w.qs).addr(w.sc).addr(x + (t * x_step * 4) as u64).addr(to).u32(w.cols as u32).u32(0).u32(split.0 as u32).u32(split.1 as u32 / 4).u32(x_step as u32 / 4).u32(o.step as u32).u32(o.add as u32);
        g.tag_shape("v4", w.rows, w.cols);
        g.form("v4", k, o.pack as u32, &p, rows.div_ceil(64) as u32, 1);
    }
}

const MM_PART: u64 = 8 << 20;
const MVI_RING: u64 = 8;
const MVI_SLOT: u64 = 8 * 8192;
const MM_TARGET_WG: usize = 192;

fn kind_id(kind: &str) -> u32 {
    match kind {
        "mv_q8" => 0,
        "mv_bf16" => 1,
        "mv_f32" => 2,
        "mv_q40" => 4,
        "mv_q4r" => 16,
        _ => 3,
    }
}

pub fn mm_int8(g: &mut Gpu, w: &GpuWeight, x: u64, y: u64, n: usize, x_stride: usize) -> bool {
    let pipe = match w.cols {
        256 => "mvi_l8",
        512 => "mvi_l16",
        1024 => "mvi_l32",
        2048 => "mvi_l64",
        4096 => "mvi_l128",
        8192 => "mvi_l256",
        _ => return false,
    };
    if g.mvi_q == 0 || w.kind != "mv_q8" || n > 8 || x_stride != w.cols || g.slow8.get(&(w.rows, w.cols)).copied().unwrap_or(false) {
        return false;
    }
    let nb = w.cols / 32;
    let rps = 256 / nb;
    let k = g.mvi_next % MVI_RING;
    g.mvi_next += 1;
    let (q, d, s) = (g.mvi_q + k * MVI_SLOT, g.mvi_d + k * 8 * 256 * 4, g.mvi_s + k * 8 * 256 * 4);
    let p = Push::new().addr(x).addr(q).addr(d).addr(s).u32(w.cols as u32).u32((n * nb) as u32);
    g.dispatch("q8rows", &p, (n * nb).div_ceil(64) as u32);
    g.barrier();
    let p = Push::new().addr(w.qs).addr(w.sc).addr(q).addr(d).addr(y).u32(w.cols as u32).u32(w.rows as u32).u32(n as u32).u32(w.rows as u32);
    g.tag_shape(pipe, w.rows, w.cols);
    g.dispatch(pipe, &p, w.rows.div_ceil(rps).min(224) as u32);
    true
}

pub fn mm_tiled(g: &mut Gpu, w: &GpuWeight, x: u64, y: u64, n: usize, x_stride: usize, y_stride: usize, accumulate: bool) {
    let push = Push::new()
        .addr(w.qs)
        .addr(w.sc)
        .addr(x)
        .addr(y)
        .u32(w.cols as u32)
        .u32(w.rows as u32)
        .u32(n as u32)
        .u32(x_stride as u32)
        .u32(y_stride as u32)
        .u32(kind_id(w.kind))
        .u32(accumulate as u32)
        .f32(1.0);
    let (gx, gy) = (w.rows.div_ceil(64), n.div_ceil(64));
    let mut y0 = 0usize;
    while y0 < gy {
        let cnt = (gy - y0).min(65535);
        let p = Push::new()
            .addr(w.qs)
            .addr(w.sc)
            .addr(x + (y0 * 64 * x_stride * 4) as u64)
            .addr(y + (y0 * 64 * y_stride * 4) as u64)
            .u32(w.cols as u32)
            .u32(w.rows as u32)
            .u32((n - y0 * 64).min(cnt * 64) as u32)
            .u32(x_stride as u32)
            .u32(y_stride as u32)
            .u32(kind_id(w.kind))
            .u32(accumulate as u32)
            .f32(1.0);
        g.dispatch2(if w.kind == "mv_q4r" { "ds_mm" } else { "mm" }, if y0 == 0 && cnt == gy { &push } else { &p }, gx as u32, cnt as u32);
        y0 += cnt;
    }
}

pub fn mm(g: &mut Gpu, w: &GpuWeight, x: u64, y: u64, n: usize, x_stride: usize) {
    if w.kind == "mv_q40" {
        mm_tiled(g, w, x, y, n, x_stride, w.rows, false);
        return;
    }
    if n == 1 {
        mv(g, w, x, y, 0, w.rows, false, 1.0);
        return;
    }
    static OLDN: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    static OLDB: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    let kid = kind_id(w.kind);
    if kid == 0 && mm_int8(g, w, x, y, n, x_stride) {
        return;
    }
    if n <= 8 && w.cols % 256 == 0 && !*OLDB.get_or_init(|| std::env::var("LMX_OLDMVB").is_ok()) {
        let (pipe, rpw) = match kid { 0 => ("mvb_q8", 32), 1 => ("mvb_bf", 64), 2 => ("mvb_f32", 32), _ => ("mvb_q4k", 32) };
        let wg_rows = w.rows.div_ceil(rpw);
        let chunks = w.cols / 512;
        let mut splits = 1usize;
        if chunks > 1 {
            splits = (MM_TARGET_WG.div_ceil(wg_rows)).min(chunks).min((MM_PART as usize / 4) / (8 * w.rows)).max(1);
        }
        let split_cols = chunks.max(1).div_ceil(splits) * 512;
        let splits = w.cols.div_ceil(split_cols);
        let push = Push::new()
            .addr(w.qs)
            .addr(w.sc)
            .addr(x)
            .addr(if splits > 1 { g.mm_part } else { y })
            .u32(w.cols as u32)
            .u32(w.rows as u32)
            .u32(n as u32)
            .u32(x_stride as u32)
            .u32(w.rows as u32)
            .u32(kid)
            .u32(split_cols.max(512) as u32)
            .u32((8 * w.rows) as u32);
        g.tag_shape(pipe, w.rows, w.cols);
        g.dispatch2(pipe, &push, wg_rows as u32, splits as u32);
        if splits > 1 {
            g.barrier();
            let p = Push::new().addr(g.mm_part).addr(y).u32((n * w.rows) as u32).u32(splits as u32).u32((8 * w.rows) as u32);
            g.dispatch("mred", &p, (n * w.rows).div_ceil(256) as u32);
        }
        return;
    }
    if n <= 8 && w.rows >= 2048 && w.cols >= 1024 && !*OLDN.get_or_init(|| std::env::var("LMX_OLDMVN").is_ok()) {
        let mut k0 = 0;
        while k0 < n {
            let cnt = (n - k0).min(4);
            let push = Push::new()
                .addr(w.qs)
                .addr(w.sc)
                .addr(x + (k0 * x_stride * 4) as u64)
                .addr(y + (k0 * w.rows * 4) as u64)
                .u32(w.cols as u32)
                .u32(w.rows as u32)
                .u32(cnt as u32)
                .u32(x_stride as u32)
                .u32(w.rows as u32)
                .u32(kind_id(w.kind))
                .u32(0)
                .f32(1.0);
            g.dispatch("mvn4", &push, w.rows.div_ceil(16) as u32);
            k0 += cnt;
        }
        return;
    }
    if n <= 8 {
        let push = Push::new()
            .addr(w.qs)
            .addr(w.sc)
            .addr(x)
            .addr(y)
            .u32(w.cols as u32)
            .u32(w.rows as u32)
            .u32(n as u32)
            .u32(x_stride as u32)
            .u32(w.rows as u32)
            .u32(kind_id(w.kind))
            .u32(0)
            .f32(1.0);
        g.dispatch("mvn", &push, w.rows as u32);
        return;
    }
    let push = Push::new()
        .addr(w.qs)
        .addr(w.sc)
        .addr(x)
        .addr(y)
        .u32(w.cols as u32)
        .u32(w.rows as u32)
        .u32(n as u32)
        .u32(x_stride as u32)
        .u32(w.rows as u32)
        .u32(kind_id(w.kind))
        .u32(0)
        .f32(1.0);
    g.dispatch2("mm", &push, w.rows.div_ceil(64) as u32, n.div_ceil(64) as u32);
}
