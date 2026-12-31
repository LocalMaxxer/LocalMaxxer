use crate::catalog::{self, ModelSpec, Pack};
use crate::hw::{BenchReport, HwReport};
use crate::json::Json;

const GIB: f64 = 1073741824.0;

#[derive(Clone, Debug)]
pub struct Budget {
    pub cpu_only: bool,
    pub shared_memory: bool,
    pub carveout_gib: f64,
    pub usable_vram_gib: f64,
    pub ram_total_gib: f64,
    pub ram_budget_gib: f64,
    pub gpu_bw_gbs: f64,
    pub ram_bw_gbs: f64,
    pub pcie_gbs: f64,
    pub measured: bool,
}

const VRAM_RUNTIME_GIB: f64 = 0.75;
const RAM_RESERVED_GIB: f64 = 4.5 + 1.5 + 1.0 + 0.75;
const STEP_FIXED_S: f64 = 0.0015;
const LAYER_SYNC_S: f64 = 0.00012;
const GPU_DENSE_EFF: f64 = 0.85;
const GPU_EXPERT_EFF: f64 = 0.5;
const CPU_EXPERT_EFF: f64 = 0.45;
const CPU_ONLY_EFF: f64 = 0.32;
const SSD_GBS: f64 = 1.5;
const MAX_DISK_SHARE: f64 = 0.06;

pub fn ram_budget(total: f64) -> f64 {
    (total - RAM_RESERVED_GIB).max((total * 0.55).min(8.25)).max(2.0)
}

impl Budget {
    pub fn from(hw: &HwReport, bench: Option<&BenchReport>) -> Budget {
        let gpu = hw.compute_gpu();
        let usable_vram_gib = gpu.map(|g| g.usable_vram_bytes() as f64 / GIB).unwrap_or(0.0);
        let cpu_only = gpu.is_none() || usable_vram_gib < 2.5;
        let shared_memory = !cpu_only && gpu.is_some_and(|g| g.integrated) && !cfg!(target_os = "macos");
        let carveout_gib = if shared_memory {
            gpu.map(|g| g.carveout_bytes as f64 / GIB).unwrap_or(0.0)
        } else {
            0.0
        };
        let ram_total_gib = hw.ram.total_bytes as f64 / GIB;

        let est_ram_bw = {
            let mts = hw.ram.speed_mts() as f64;
            if mts > 0.0 { mts * 16.0 / 1000.0 * 0.75 } else { 30.0 }
        };
        let gb = bench.and_then(|b| b.gpu.as_ref());
        Budget {
            cpu_only,
            shared_memory,
            carveout_gib,
            usable_vram_gib,
            ram_total_gib,
            ram_budget_gib: ram_budget(ram_total_gib),
            gpu_bw_gbs: gb.map(|g| g.vram_bw_gbs).filter(|v| *v > 1.0).unwrap_or(250.0),
            ram_bw_gbs: bench.map(|b| b.ram_read_gbs).filter(|v| *v > 1.0).unwrap_or(est_ram_bw),
            pcie_gbs: gb.map(|g| g.h2d_gbs).filter(|v| *v > 0.1).unwrap_or(12.0),
            measured: bench.is_some(),
        }
    }

    pub fn to_json(&self) -> Json {
        Json::obj()
            .set("cpu_only", self.cpu_only)
            .set("usable_vram_gb", self.usable_vram_gib)
            .set("ram_total_gb", self.ram_total_gib)
            .set("ram_budget_gb", self.ram_budget_gib)
            .set("gpu_bw_gbs", self.gpu_bw_gbs)
            .set("ram_bw_gbs", self.ram_bw_gbs)
            .set("pcie_gbs", self.pcie_gbs)
            .set("measured", self.measured)
    }
}

#[derive(Clone, Debug)]
pub struct Plan {
    pub pack_id: &'static str,
    pub pack_label: &'static str,
    pub pack_note: &'static str,
    pub pack_rank: u8,
    pub mode: &'static str,
    pub vram_cache_gib: f64,
    pub experts_resident: u32,
    pub residency: f64,
    pub hit_rate: f64,
    pub ram_needed_gib: f64,
    pub vram_needed_gib: f64,
    pub download_gb: f64,
    pub tok_s_low: f64,
    pub tok_s_high: f64,
    pub tok_s_ceiling: f64,
    pub prefill_8k_s: f64,
}

pub fn hit_rate(residency: f64, dynamic: bool) -> f64 {
    let h = 1.0 - (1.0 - residency.clamp(0.0, 1.0)).powf(3.9);
    (h + if dynamic { 0.03 } else { 0.0 }).min(if residency >= 1.0 { 1.0 } else { 0.97 })
}

fn packs_for(m: &ModelSpec) -> Vec<Pack> {
    match m.native_expert_bpw {
        Some(_) => vec![catalog::NATIVE_PACK],
        None => catalog::PACKS.to_vec(),
    }
}

pub fn plan_model(m: &ModelSpec, pack: &Pack, b: &Budget) -> Option<Plan> {
    let expert_params_each = m.expert_params / m.expert_count as f64;
    let n = m.expert_count as f64;
    let download_gb = (n * expert_params_each * (pack.hot_bpw + if pack.hot_bpw != pack.cold_bpw { pack.cold_bpw } else { 0.0 }) / 8.0 + m.body_params * pack.body_bpw / 8.0 + m.embed_params * 4.5 / 8.0) / 1e9 + m.side_table_gb;
    estimate(m, pack.hot_bpw, pack.cold_bpw, pack.body_bpw, download_gb, (pack.id, pack.label, pack.note, pack.rank), b)
}

fn deep_plan(v: &catalog::Variant, b: &Budget) -> Option<Plan> {
    let vram = (b.usable_vram_gib * GIB) as u64;
    if b.cpu_only || !crate::deepseek::fits(vram) || b.ram_total_gib < 13.0 {
        return None;
    }
    let ram = if b.shared_memory {
        let vram_from_ram = (b.usable_vram_gib - b.carveout_gib).max(0.0);
        (b.ram_total_gib * 0.75 - 4.5 - vram_from_ram).clamp(0.0, 110.0)
    } else {
        (b.ram_total_gib * 0.75 - 4.5).clamp(1.5, 110.0)
    };
    let cache = (b.usable_vram_gib - 5.9).max(0.0);
    let share = ((ram + cache) / 107.0).min(1.0);
    let high = DEEP_TOK_S.iter().rev().find(|t| ram + cache >= t.0).map(|t| t.1).unwrap_or(DEEP_TOK_S[0].1);
    Some(Plan {
        pack_id: v.id,
        pack_label: v.label,
        pack_note: v.note,
        pack_rank: 3,
        mode: "disk-assisted",
        vram_cache_gib: cache,
        experts_resident: (cache * GIB / 7.6e6) as u32,
        residency: (cache / 107.0).min(1.0),
        hit_rate: share,
        ram_needed_gib: ram + 1.2,
        vram_needed_gib: b.usable_vram_gib,
        download_gb: v.download_gb,
        tok_s_low: high * 0.6,
        tok_s_high: high,
        tok_s_ceiling: high,
        prefill_8k_s: 8192.0 / DEEP_READ_TOK_S,
    })
}

const DEEP_TOK_S: [(f64, f64); 2] = [(0.0, 22.0), (12.0, 24.0)];
const DEEP_READ_TOK_S: f64 = 15.0;

pub fn general(m: &ModelSpec) -> bool {
    m.arch != crate::deepseek::ARCH && !crate::model::SUPPORTED.contains(&m.arch)
}

fn general_plan(m: &ModelSpec, v: &catalog::Variant, b: &Budget) -> Option<Plan> {
    let s = crate::general::judge::Shape::listed(m, v);
    let f = s.forecast(b, 32768, 0.0, 0.0);
    if f.off > 0.45 * v.download_gb / 1.073741824 || b.ram_total_gib < 13.0 {
        return None;
    }
    Some(Plan {
        pack_id: v.id,
        pack_label: v.label,
        pack_note: v.note,
        pack_rank: 3,
        mode: match f.place {
            "gpu" => "all-in-vram",
            "disk" => "disk-assisted",
            "ram" => "cpu-only",
            _ => "dynamic-cache",
        },
        vram_cache_gib: 0.0,
        experts_resident: 0,
        residency: 0.0,
        hit_rate: 0.0,
        ram_needed_gib: f.ram,
        vram_needed_gib: f.vram,
        download_gb: v.download_gb,
        tok_s_low: f.tok_s * 0.75,
        tok_s_high: f.tok_s,
        tok_s_ceiling: f.tok_s,
        prefill_8k_s: 8192.0 / 100.0,
    })
}

pub fn plan_variant(m: &ModelSpec, v: &catalog::Variant, b: &Budget) -> Option<Plan> {
    if m.arch == crate::deepseek::ARCH {
        return deep_plan(v, b);
    }
    if general(m) {
        return general_plan(m, v, b);
    }
    estimate(m, v.expert_bpw, v.expert_bpw, v.body_bpw, v.download_gb, (v.id, v.label, v.note, 3), b)
}

fn estimate(m: &ModelSpec, hot_bpw: f64, cold_bpw: f64, body_bpw: f64, download_gb: f64, id: (&'static str, &'static str, &'static str, u8), b: &Budget) -> Option<Plan> {
    let bytes = |params: f64, bpw: f64| params * bpw / 8.0;
    let expert_params_each = m.expert_params / m.expert_count as f64;
    let hot_each = bytes(expert_params_each, hot_bpw);
    let cold_each = bytes(expert_params_each, cold_bpw);
    let body = bytes(m.body_params, body_bpw);
    let embed = bytes(m.embed_params, 4.5);
    let n = m.expert_count as f64;
    let routed_hot = bytes(m.routed_params_per_token, hot_bpw);
    let routed_cold = bytes(m.routed_params_per_token, cold_bpw);
    let sync = m.layers as f64 * LAYER_SYNC_S;
    let (pack_id, pack_label, pack_note, pack_rank) = id;

    if b.cpu_only {
        let ram_needed = (n * cold_each + body + embed) / GIB;
        let ram_share = (b.ram_budget_gib * GIB - body - embed).max(0.0) / (n * cold_each);
        let disk_share = 1.0 - hit_rate(ram_share.min(1.0), false);
        if ram_share < 0.25 || disk_share > MAX_DISK_SHARE {
            return None;
        }
        let step = (routed_cold * (1.0 - disk_share) + body) / 1e9 / (b.ram_bw_gbs * CPU_ONLY_EFF) + disk_share * routed_cold / 1e9 / SSD_GBS + STEP_FIXED_S;
        let ceil = 1.0 / step;
        return Some(Plan {
            pack_id,
            pack_label,
            pack_note,
            pack_rank,
            mode: if disk_share > 0.001 { "cpu-disk" } else { "cpu-only" },
            vram_cache_gib: 0.0,
            experts_resident: 0,
            residency: 0.0,
            hit_rate: 0.0,
            ram_needed_gib: ram_needed.min(b.ram_budget_gib),
            vram_needed_gib: 0.0,
            download_gb,
            tok_s_low: ceil * 0.75,
            tok_s_high: ceil,
            tok_s_ceiling: ceil,
            prefill_8k_s: 8192.0 / 40.0,
        });
    }

    let runtime = if tight(b) { 0.45 } else { VRAM_RUNTIME_GIB };
    let body = if b.usable_vram_gib < 4.4 { (body - 0.27 * GIB).max(0.0) } else { body };
    let cache_gib = b.usable_vram_gib - runtime - m.kv_gb_32k - body / GIB;
    if cache_gib < 0.0 {
        return None;
    }
    let resident = ((cache_gib * GIB) / hot_each).floor().min(n);
    let residency = resident / n;
    let vram_needed = runtime + m.kv_gb_32k + body / GIB + resident * hot_each / GIB;
    let ram_budget_gib = if b.shared_memory {
        let vram_from_ram = (vram_needed - b.carveout_gib).max(0.0);
        (b.ram_budget_gib - vram_from_ram).max(0.0)
    } else {
        b.ram_budget_gib
    };
    let ram_slots = ((ram_budget_gib * GIB - embed).max(0.0) / cold_each).min(n);
    let dynamic = ram_slots >= n;
    let ram_reach = if dynamic { 1.0 } else { ((resident + ram_slots) / n).min(1.0) };
    let h_gpu = hit_rate(residency, dynamic);
    let h_mem = hit_rate(ram_reach, false).max(h_gpu);
    let disk_share = 1.0 - h_mem;
    if residency < 1.0 && disk_share > MAX_DISK_SHARE {
        return None;
    }
    let mode = if residency >= 1.0 {
        "all-in-vram"
    } else if dynamic {
        "dynamic-cache"
    } else if disk_share > 0.001 {
        "disk-assisted"
    } else {
        "per-chat-cache"
    };
    let ram_needed = if residency >= 1.0 { embed / GIB } else { ((ram_slots * cold_each) + embed) / GIB };

    let dense_s = body / 1e9 / (b.gpu_bw_gbs * GPU_DENSE_EFF);
    let hits_s = h_gpu * routed_hot / 1e9 / (b.gpu_bw_gbs * GPU_EXPERT_EFF);
    let cpu_s = (h_mem - h_gpu) * routed_cold / 1e9 / (b.ram_bw_gbs * CPU_EXPERT_EFF) + disk_share * routed_cold / 1e9 / SSD_GBS;
    let step = dense_s + hits_s.max(cpu_s) + sync + STEP_FIXED_S;
    let ceil = 1.0 / step;

    let stream_gb = (n - resident) * hot_each / 1e9;
    let prefill_8k_s = 4.0 * stream_gb / b.pcie_gbs.max(0.5) + 8192.0 * (m.routed_params_per_token + m.body_params) * 2.0 / 1e12 / 4.0;

    Some(Plan {
        pack_id,
        pack_label,
        pack_note,
        pack_rank,
        mode,
        vram_cache_gib: cache_gib,
        experts_resident: resident as u32,
        residency,
        hit_rate: h_gpu,
        ram_needed_gib: ram_needed,
        vram_needed_gib: vram_needed,
        download_gb,
        tok_s_low: ceil * 0.75,
        tok_s_high: ceil,
        tok_s_ceiling: ceil,
        prefill_8k_s,
    })
}

fn tight(b: &Budget) -> bool {
    b.usable_vram_gib < 5.6
}

pub fn context_max(m: &ModelSpec, p: Option<&Plan>, b: &Budget) -> u32 {
    if m.arch == crate::deepseek::ARCH {
        return crate::deepseek::most_context((b.usable_vram_gib * GIB) as u64) as u32;
    }
    let per_token = m.kv_kb_per_token * 1024.0;
    if general(m) {
        let on_cpu = b.cpu_only || p.is_some_and(|p| p.mode == "cpu-only" || p.vram_needed_gib <= 0.0);
        let room = if on_cpu { (b.ram_total_gib - 5.0).max(1.0) * 0.4 } else { b.usable_vram_gib.max(1.0) * 0.45 } * GIB;
        return crate::general::judge::STEPS.iter().copied().filter(|s| *s <= m.max_context as usize && *s as f64 * per_token <= room).max().unwrap_or(4096) as u32;
    }
    let room = match p {
        Some(p) if tight(b) && !b.cpu_only => (p.vram_cache_gib + m.kv_gb_32k) * 0.5 * GIB,
        Some(p) if !b.cpu_only => (b.usable_vram_gib - (p.vram_needed_gib - p.vram_cache_gib) - 1.0).max(0.0) * GIB,
        Some(_) => (b.ram_budget_gib - p.map(|p| p.ram_needed_gib).unwrap_or(0.0) - 1.0).max(0.0) * GIB,
        None => 0.0,
    };
    let fit = ((room / per_token) as u64).min(m.max_context as u64);
    const STEPS: [u64; 13] = [4096, 8192, 16384, 32768, 65536, 98304, 131072, 196608, 262144, 393216, 524288, 786432, 1048576];
    STEPS.iter().copied().filter(|s| *s <= fit).max().unwrap_or(4096) as u32
}

pub fn best_plan(m: &ModelSpec, b: &Budget) -> Option<Plan> {
    if !m.variants.is_empty() {
        let plans: Vec<(u8, Plan)> = m.variants.iter().filter_map(|v| plan_variant(m, v, b).map(|p| (v.quality, p))).collect();
        if general(m) {
            let quick = plans.iter().filter(|(_, p)| p.tok_s_high >= 8.0).max_by_key(|(q, _)| *q).map(|(_, p)| p.clone());
            return quick.or_else(|| plans.into_iter().map(|(_, p)| p).max_by(|x, y| x.tok_s_high.total_cmp(&y.tok_s_high)));
        }
        let roomy = plans.iter().filter(|(_, p)| p.mode != "disk-assisted").max_by_key(|(q, _)| *q).map(|(_, p)| p.clone());
        return roomy.or_else(|| plans.into_iter().map(|(_, p)| p).max_by(|x, y| x.tok_s_high.total_cmp(&y.tok_s_high)));
    }
    let mut packs = packs_for(m);
    packs.sort_by(|x, y| y.rank.cmp(&x.rank));
    for p in &packs {
        if let Some(plan) = plan_model(m, p, b) {
            if !b.cpu_only && plan.residency < 0.08 && p.rank > 1 {
                continue;
            }
            if p.id == "max" && (b.cpu_only || plan.residency < 0.5) {
                continue;
            }
            return Some(plan);
        }
    }
    None
}

pub struct Tier {
    pub gpu_class: &'static str,
    pub headline: String,
    pub primary_target: bool,
}

pub fn tier(hw: &HwReport, b: &Budget) -> Tier {
    let vram = hw.compute_gpu().map(|g| g.vram_bytes as f64 / GIB).unwrap_or(0.0);
    let gpu_class = if b.cpu_only {
        "cpu"
    } else if vram < 5.0 {
        "4gb"
    } else if vram < 7.0 {
        "6gb"
    } else if vram < 10.5 {
        "8gb"
    } else if vram < 14.0 {
        "12gb"
    } else {
        "16gb+"
    };
    let ram = (hw.ram.installed_bytes as f64 / GIB).round();
    let integrated = hw.compute_gpu().map(|g| g.integrated).unwrap_or(false);
    let headline = match gpu_class {
        _ if cfg!(target_os = "macos") => format!("{} · {ram:.0}GB unified memory", hw.cpu.brand),
        "cpu" => format!("CPU-only PC · {ram:.0}GB RAM"),
        c if integrated => format!("{} iGPU · {ram:.0}GB RAM", c.to_uppercase()),
        c => format!("{} GPU · {ram:.0}GB RAM", c.to_uppercase()),
    };
    Tier { gpu_class, headline, primary_target: gpu_class == "8gb" }
}

fn warnings(hw: &HwReport, b: &Budget) -> Vec<Json> {
    let mut w = Vec::new();
    let mut add = |level: &str, title: &str, text: String| {
        w.push(Json::obj().set("level", level).set("title", title).set("text", text));
    };
    let integrated = hw.compute_gpu().map(|g| g.integrated).unwrap_or(false);
    if b.measured && !b.cpu_only && !integrated && b.pcie_gbs < 9.0 {
        add(
            "info",
            "Narrow GPU link",
            format!(
                "Your GPU uploads at ~{:.1} GB/s (typical of PCIe 3.0 x8). Chat speed is mostly unaffected, but pasting long documents loads slower.",
                b.pcie_gbs
            ),
        );
    }
    if b.measured && b.ram_bw_gbs < 35.0 {
        add(
            "tip",
            "RAM is the speed limit",
            format!(
                "Measured RAM read speed is ~{:.0} GB/s. On 8GB GPUs, token speed scales almost directly with RAM speed — enabling XMP/DOCP in BIOS can help.",
                b.ram_bw_gbs
            ),
        );
    }
    if hw.ram.mismatched_sticks() {
        add(
            "tip",
            "Mismatched RAM sticks",
            "Your memory sticks are different sizes, so part of your RAM runs in single-channel mode at half speed.".to_string(),
        );
    }
    if b.ram_total_gib < 15.0 {
        add("warn", "Less than 16GB RAM", "Only the smallest packs fit. Close other apps before chatting.".to_string());
    }
    if let Some(g) = hw.primary_gpu() {
        if g.vram_budget_bytes.is_some() && g.discrete {
            let others = g.vram_bytes.saturating_sub(g.usable_vram_bytes()) as f64 / GIB;
            if others > 1.5 {
                add("info", "VRAM in use by other apps", format!("About {others:.1}GB of VRAM is taken by Windows and open apps. Closing games or GPU-heavy apps frees more room for experts."));
            }
        }
        if g.vendor_id == 0x1002 && g.coop_matrix_ext && !g.coop_matrix_usable() {
            add("info", "No matrix cores on this GPU", "Your Radeon has no matrix units, so LocalMaxxer uses its fast int8 dot-product path instead (and ignores the driver's emulated matrix mode).".to_string());
        }
        if g.vendor_id == 0x10DE {
            add("info", "NVIDIA GPU", "Running on Vulkan today; the CUDA fast path arrives in a later phase.".to_string());
        }
    }
    w
}

pub fn recommend(hw: &HwReport, bench: Option<&BenchReport>) -> Json {
    let b = Budget::from(hw, bench);
    let t = tier(hw, &b);
    let mut models: Vec<(ModelSpec, Option<Plan>)> = catalog::MODELS.iter().map(|m| (*m, best_plan(m, &b))).collect();

    let best = models
        .iter()
        .filter(|(_, p)| p.as_ref().map(|p| (p.tok_s_low + p.tok_s_high) / 2.0 >= 18.0).unwrap_or(false))
        .max_by_key(|(m, p)| (m.smarts, p.as_ref().map(|p| p.pack_rank).unwrap_or(0)))
        .map(|(m, _)| m.id);
    let best_speed = models.iter().find(|(m, _)| Some(m.id) == best).and_then(|(_, p)| p.as_ref()).map(|p| p.tok_s_high).unwrap_or(0.0);
    let fastest = models
        .iter()
        .filter_map(|(m, p)| p.as_ref().map(|p| (m.id, p.tok_s_high)))
        .max_by(|a, b| a.1.total_cmp(&b.1))
        .filter(|(id, s)| Some(*id) != best && *s >= best_speed * 1.1)
        .map(|(id, _)| id);

    models.sort_by(|(ma, pa), (mb, pb)| pb.is_some().cmp(&pa.is_some()).then(mb.smarts.cmp(&ma.smarts)));

    let list: Vec<Json> = models
        .iter()
        .map(|(m, p)| {
            let mut j = Json::obj()
                .set("id", m.id)
                .set("name", m.name)
                .set("short", m.short)
                .set("maker", m.maker)
                .set("released", m.released)
                .set("context", m.context)
                .set("blurb", m.blurb)
                .set("aa_index", m.aa_index)
                .set("available_in", m.phase)
                .set("mtp", m.has_mtp)
                .set("turbo", m.arch == crate::deepseek::ARCH || crate::runtime::has_drafter(m.id))
                .set("arch", m.arch)
                .set("runs", m.arch == crate::deepseek::ARCH || crate::model::SUPPORTED.contains(&m.arch) || general(m))
                .set("tools", general(m) || matches!(m.arch, "qwen4exp" | "deepseek41"))
                .set("moe", m.expert_count > 0)
                .set("vision", m.arch == "qwen4exp")
                .set("fits", p.is_some())
                .set("best", Some(m.id) == best)
                .set("fastest", Some(m.id) == fastest);
            j.push("context_max_model", m.max_context as u64);
            j.push("context_max", context_max(m, p.as_ref(), &b) as u64);
            j.push("kv_kb_per_token", m.kv_kb_per_token);
            let vs: Vec<Json> = m
                .variants
                .iter()
                .map(|v| {
                    let p = plan_variant(m, v, &b);
                    Json::obj()
                        .set("id", v.id)
                        .set("label", v.label)
                        .set("download_gb", v.download_gb)
                        .set("fits", p.as_ref().map(|p| p.mode != "disk-assisted" || m.arch == crate::deepseek::ARCH || general(m)).unwrap_or(false))
                        .set("tok_s", p.as_ref().map(|p| p.tok_s_high))
                })
                .collect();
            j.push("variants", vs);
            if let Some(p) = p {
                j.push(
                    "plan",
                    Json::obj()
                        .set("pack", p.pack_id)
                        .set("pack_label", p.pack_label)
                        .set("pack_note", p.pack_note)
                        .set("mode", p.mode)
                        .set("tok_s_low", p.tok_s_low)
                        .set("tok_s_high", p.tok_s_high)
                        .set("tok_s_ceiling", p.tok_s_ceiling)
                        .set("hit_rate", p.hit_rate)
                        .set("experts_resident", p.experts_resident)
                        .set("residency", p.residency)
                        .set("vram_cache_gb", p.vram_cache_gib)
                        .set("vram_needed_gb", p.vram_needed_gib)
                        .set("ram_needed_gb", p.ram_needed_gib)
                        .set("download_gb", p.download_gb)
                        .set("prefill_8k_s", p.prefill_8k_s),
                );
            }
            j
        })
        .collect();

    Json::obj()
        .set("tier", Json::obj().set("gpu_class", t.gpu_class).set("headline", t.headline).set("primary_target", t.primary_target))
        .set("budget", b.to_json())
        .set("warnings", warnings(hw, &b))
        .set("models", list)
        .set(
            "estimate_note",
            "Speeds come from LocalMaxxer's cost model, calibrated on real runs of the engine and scaled by your measured RAM, VRAM and PCIe speeds.",
        )
}

pub fn simulate(vram: f64, ram: f64, gpu_bw: f64, ram_bw: f64, pcie: f64) -> String {
    let b = Budget {
        cpu_only: vram < 2.5,
        shared_memory: false,
        carveout_gib: 0.0,
        usable_vram_gib: vram,
        ram_total_gib: ram,
        ram_budget_gib: ram_budget(ram),
        gpu_bw_gbs: gpu_bw,
        ram_bw_gbs: ram_bw,
        pcie_gbs: pcie,
        measured: true,
    };
    let mut out = format!(
        "Simulated PC: {vram:.1} GB usable VRAM ({gpu_bw:.0} GB/s), {ram:.0} GB RAM ({ram_bw:.0} GB/s, {:.1} GB for models), PCIe {pcie:.1} GB/s\n",
        b.ram_budget_gib
    );
    for m in catalog::MODELS {
        match best_plan(m, &b) {
            Some(p) => out.push_str(&format!(
                "  {:<18} {:<9} {:<15} {:>4.0}-{:<4.0} tok/s  experts on GPU {:>3.0}% (hits ~{:>2.0}%)  RAM {:>4.1} GB  8K paste ~{:.0}s\n",
                m.name, p.pack_label, p.mode, p.tok_s_low, p.tok_s_high, p.residency * 100.0, p.hit_rate * 100.0, p.ram_needed_gib, p.prefill_8k_s
            )),
            None => out.push_str(&format!("  {:<18} does not fit\n", m.name)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn apu_budget(usable_vram_gib: f64, ram_total_gib: f64, carveout_gib: f64, shared_memory: bool) -> Budget {
        Budget {
            cpu_only: false,
            shared_memory,
            carveout_gib,
            usable_vram_gib,
            ram_total_gib,
            ram_budget_gib: ram_budget(ram_total_gib),
            gpu_bw_gbs: 70.0,
            ram_bw_gbs: 55.0,
            pcie_gbs: 12.0,
            measured: true,
        }
    }

    #[test]
    fn shared_memory_does_not_double_count_vram_and_ram() {
        let qwen4 = catalog::MODELS.iter().find(|m| m.id == "qwen4-35b-a3b").unwrap();
        let q8 = qwen4.variants.iter().find(|v| v.id == "q8_0").unwrap();

        let b_apu = apu_budget(21.3, 58.0, 4.0, true);
        if let Some(p) = plan_variant(qwen4, q8, &b_apu) {
            let vram_from_ram = (p.vram_needed_gib - b_apu.carveout_gib).max(0.0);
            assert!(
                vram_from_ram + p.ram_needed_gib <= b_apu.ram_budget_gib + 0.05,
                "OS RAM usage {:.2} GiB exceeded budget {:.2} GiB",
                vram_from_ram + p.ram_needed_gib,
                b_apu.ram_budget_gib
            );
        }

        // On a 32 GB APU (16 GiB usable iGPU VRAM, 0.5 GiB carve-out), a 49 GB Q8_0 model
        // must not be chosen by best_plan() and any plan must stay within OS RAM budget.
        let b_32g_apu = apu_budget(16.0, 30.0, 0.5, true);
        if let Some(p) = plan_variant(qwen4, q8, &b_32g_apu) {
            assert_eq!(p.mode, "disk-assisted");
            let vram_from_ram = (p.vram_needed_gib - b_32g_apu.carveout_gib).max(0.0);
            assert!(vram_from_ram + p.ram_needed_gib <= b_32g_apu.ram_budget_gib + 0.05);
        }
        let best_32g = best_plan(qwen4, &b_32g_apu).expect("a smaller Qwen 4 variant should fit on 32 GB APU");
        assert_ne!(best_32g.pack_id, "q8_0");
        let best_vram_from_ram = (best_32g.vram_needed_gib - b_32g_apu.carveout_gib).max(0.0);
        assert!(best_vram_from_ram + best_32g.ram_needed_gib <= b_32g_apu.ram_budget_gib + 0.05);

        // On a 64 GB APU (21.3 GiB usable VRAM, 4 GiB carve-out), UD-Q4_K_XL fits within OS RAM.
        let q4xl = qwen4.variants.iter().find(|v| v.id == "ud_q4_k_xl_35").unwrap();
        let p_q4 = plan_variant(qwen4, q4xl, &b_apu).expect("UD-Q4_K_XL should fit on 64 GB APU");
        let q4_vram_from_ram = (p_q4.vram_needed_gib - b_apu.carveout_gib).max(0.0);
        assert!(q4_vram_from_ram + p_q4.ram_needed_gib <= b_apu.ram_budget_gib + 0.05);

        // On a 128 GB Strix Halo with 96 GiB carve-out (~32 GiB OS RAM, ~74 GiB usable VRAM),
        // Q8_0 fits all-in-vram inside the carved-out memory without penalizing OS RAM.
        let b_strix = apu_budget(74.0, 32.0, 96.0, true);
        let p_strix = plan_variant(qwen4, q8, &b_strix).expect("Q8_0 should fit on Strix Halo");
        assert_eq!(p_strix.mode, "all-in-vram");
    }

    #[test]
    fn shared_memory_general_forecast_matches_builtin_fit_check() {
        // Large general model (53.4 GB) does not fit in built_in() on a 21.3 GiB iGPU,
        // so forecast must fall back to CPU-only rather than planning partial GPU offload.
        let nemochonk = catalog::MODELS.iter().find(|m| m.id == "nemochonk-nano-95b").unwrap();
        let q4 = nemochonk.variants.iter().find(|v| v.id == "ud_q4_k_xl").unwrap();
        let shape = crate::general::judge::Shape::listed(nemochonk, q4);

        let b_860m = apu_budget(21.3, 58.0, 4.0, true);
        let f_large = shape.forecast(&b_860m, 32768, 0.0, 0.0);
        assert_eq!(f_large.vram, 0.0, "oversized general model on iGPU must not assume partial GPU offload");
        assert!(matches!(f_large.place, "ram" | "disk"));
        let best_nemo = best_plan(nemochonk, &b_860m).expect("Mistral 5 Nano should have a CPU-only plan");
        assert_eq!(best_nemo.pack_id, "ud_iq2_xxs");
        assert_eq!(best_nemo.mode, "cpu-only");

        // Smaller general model (15.7 GB) fits completely in built_in() on a 21.3 GiB iGPU.
        let glimmer = catalog::MODELS.iter().find(|m| m.id == "muse-glimmer-1.5-30b").unwrap();
        let gq4 = glimmer.variants.iter().find(|v| v.id == "ud_q4_k_xl").unwrap();
        let gshape = crate::general::judge::Shape::listed(glimmer, gq4);
        let f_small = gshape.forecast(&b_860m, 32768, 0.0, 0.0);
        assert_eq!(f_small.place, "gpu");
        assert!(f_small.vram > 0.0);

        // Tuned models (e.g. Qwen 4 UD-Q4_K_XL, 36.6 GB) bypass built_in() and split across iGPU + RAM.
        let qwen4 = catalog::MODELS.iter().find(|m| m.id == "qwen4-35b-a3b").unwrap();
        let q4xl = qwen4.variants.iter().find(|v| v.id == "ud_q4_k_xl_35").unwrap();
        let qshape = crate::general::judge::Shape::listed(qwen4, q4xl);
        let f_qwen4 = qshape.forecast(&b_860m, 32768, 0.0, 0.0);
        assert_eq!(f_qwen4.place, "both");
        assert!(f_qwen4.vram > 0.0);
    }
}
