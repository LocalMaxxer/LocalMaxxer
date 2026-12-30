use crate::gguf::{self, Gguf, TensorInfo};
use crate::gpu::{self, Gpu, GpuWeight, Push};
use crate::json::{self, Json};
use crate::os::MappedFile;
use crate::quant;
use crate::tokenizer::Tokenizer;
use crate::video::{weight_bytes, Slot};
use ash::vk;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

pub static CANCEL: AtomicBool = AtomicBool::new(false);
pub static BUSY: AtomicBool = AtomicBool::new(false);
pub static ACTIVE: AtomicBool = AtomicBool::new(false);

const HID: usize = 4096;
const SIGMAS: [f32; 9] = [1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0.0];
const SYSTEM: &str = "Comprehend and analyze the provided prompt.";
const MAX_PROMPT_TOKENS: usize = 900;
const LAT_MEAN: [f32; 64] = [
    0.5126, 0.7721, -0.0631, 1.3506, -0.7855, -2.1025, -0.3458, 1.3722, 1.8873, -1.7177, -0.651, 0.2732, 0.7562, -0.6163, -1.0277, 3.8363, 2.021, 0.0472, 0.932, 2.0087, 2.4954, -0.1391, -1.4249, 1.8464, -0.5236, 1.2826, 3.7046, -1.3035, 2.7286, -1.4518, -1.9036, -1.9955, -0.0342, -1.0265, -0.7636, 3.0555, 0.0746, -3.0751, -0.1076, 1.7376, -1.0914, -1.9435, -0.2784, -1.368, 0.4809, -0.4433, 0.3764, 0.5729, -2.0595, 1.096, -1.326, -2.0211, -5.0179, 0.5275, 4.0162, 1.8505, 0.3026, 1.9373, 1.4937, 0.2632, 0.5547, -1.7121, -0.1562, 0.0304,
];
const LAT_STD: [f32; 64] = [
    3.2001, 3.2936, 3.4321, 3.0091, 3.1061, 4.0379, 4.0705, 3.791, 3.0785, 3.65, 3.9308, 3.0904, 2.8778, 3.7675, 3.732, 5.0756, 3.2864, 4.0397, 3.1317, 4.0443, 2.9249, 3.9454, 3.0988, 4.2489, 3.4896, 3.8513, 3.9323, 3.4719, 3.7498, 4.283, 3.5694, 4.2467, 3.9037, 3.2947, 5.077, 3.5075, 3.27, 3.4767, 2.8063, 5.1125, 3.5327, 4.7833, 3.1286, 4.1819, 3.8527, 3.8312, 3.5605, 4.3875, 3.9624, 4.0168, 3.5643, 4.055, 5.5614, 4.2963, 4.408, 3.4959, 3.8747, 3.7608, 3.5735, 3.149, 3.7662, 3.6746, 3.4563, 3.8161,
];

pub struct Files {
    pub dit: PathBuf,
    pub te: PathBuf,
    pub vae: PathBuf,
}

pub fn dir() -> PathBuf {
    crate::runtime::models_dir().join("qwen-image-2.1-turbo")
}

pub fn files_for(variant: Option<&str>) -> Option<Files> {
    let mut dit = None;
    let mut te = None;
    let mut vae = None;
    let mut paths = Vec::new();
    for e in std::fs::read_dir(dir()).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            paths.extend(std::fs::read_dir(&p).ok().into_iter().flatten().flatten().map(|e| e.path()));
        } else {
            paths.push(p);
        }
    }
    for p in paths {
        let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        let picked = variant.is_some_and(|v| p.parent().and_then(|d| d.file_name()).is_some_and(|d| d.to_string_lossy().eq_ignore_ascii_case(v)));
        if n.ends_with(".gguf") && (picked || n.starts_with("qwen-image-2.1-turbo")) {
            if picked || dit.is_none() || (variant.is_none() && p.parent().and_then(|d| d.file_name()).is_some_and(|d| d == "dit")) {
                dit = Some(p);
            }
        } else if n.starts_with("qwen3-vl-8b") && n.ends_with(".gguf") && !n.contains("mmproj") {
            te = Some(p);
        } else if n.contains("vae") && n.ends_with(".safetensors") {
            vae = Some(p);
        }
    }
    Some(Files { dit: dit?, te: te?, vae: vae? })
}

const FULL_STEPS: usize = 24;
const GUIDE: f32 = 4.0;

fn full_plan(n: usize) -> Vec<f32> {
    let mu = 0.5 + 0.4 * (n as f32 - 256.0) / (8192.0 - 256.0);
    let e = mu.exp();
    let mut s: Vec<f32> = (0..FULL_STEPS)
        .map(|i| {
            let t = 1.0 - i as f32 * (1.0 - 1.0 / FULL_STEPS as f32) / (FULL_STEPS - 1) as f32;
            e / (e + 1.0 / t - 1.0)
        })
        .collect();
    let k = (1.0 - s[FULL_STEPS - 1]) / 0.98;
    s.iter_mut().for_each(|v| *v = 1.0 - (1.0 - *v) / k);
    s.push(0.0);
    s
}

struct Side {
    kc: Buf,
    vc: Buf,
    ics: Buf,
    lt: usize,
}

pub struct Job {
    pub vram: u64,
    pub few: bool,
    pub prompt: String,
    pub width: usize,
    pub height: usize,
    pub seed: u64,
    pub out: PathBuf,
    pub variant: Option<String>,
    pub home: Option<PathBuf>,
    pub init: Option<PathBuf>,
    pub init_step: usize,
    pub latent_out: Option<PathBuf>,
}

pub(crate) fn read_latent(p: &Path, n: usize) -> Option<Vec<f32>> {
    let b = std::fs::read(p).ok()?;
    if b.len() != n * 4 {
        return None;
    }
    Some(b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect())
}

pub(crate) fn write_latent(p: &Path, lat: &[f32]) {
    if let Some(dir) = p.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let mut b = Vec::with_capacity(lat.len() * 4);
    for v in lat {
        b.extend_from_slice(&v.to_le_bytes());
    }
    let _ = std::fs::write(p, b);
}

pub struct Done {
    pub width: usize,
    pub height: usize,
    pub seed: u64,
    pub ms: f64,
}

pub(crate) fn cancelled() -> Result<(), String> {
    if CANCEL.load(Ordering::Relaxed) {
        Err("stopped".into())
    } else {
        Ok(())
    }
}

pub(crate) fn as_bytes(v: &[f32]) -> &[u8] {
    unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, v.len() * 4) }
}

pub(crate) struct GT {
    pub(crate) g: Gguf,
    pub(crate) map: MappedFile,
    pub(crate) by: HashMap<String, usize>,
}

impl GT {
    pub(crate) fn open(p: &Path) -> Result<GT, String> {
        let g = Gguf::open(p)?;
        if !g.complete {
            return Err(format!("{} is not fully downloaded", p.display()));
        }
        let map = MappedFile::open(p)?;
        let by = g.tensors.iter().enumerate().map(|(i, t)| (t.name.clone(), i)).collect();
        Ok(GT { g, map, by })
    }

    pub(crate) fn head(&self) -> &Gguf {
        &self.g
    }

    pub(crate) fn number(&self, key: &str) -> Option<usize> {
        self.g.u64(key).map(|v| v as usize)
    }

    pub(crate) fn info(&self, name: &str) -> Result<&TensorInfo, String> {
        let i = self.by.get(name).or_else(|| self.by.get(&format!("model.diffusion_model.{name}"))).ok_or(format!("missing tensor {name}"))?;
        Ok(&self.g.tensors[*i])
    }

    pub(crate) fn data(&self, t: &TensorInfo) -> &[u8] {
        let s = (self.g.data_offset + t.offset) as usize;
        &self.map.bytes()[s..s + t.n_bytes as usize]
    }

    pub(crate) fn shape(t: &TensorInfo) -> (usize, usize, usize) {
        let (_, blk, bsz) = gguf::type_info(t.ggml_type).unwrap_or(("?", 1, 4));
        let cols = t.dims[0] as usize;
        let rows = (t.n_elements / t.dims[0]) as usize;
        (rows, cols, (t.dims[0] / blk * bsz) as usize)
    }

    pub(crate) fn upload(&self, g: &mut Gpu, name: &str) -> Result<GpuWeight, String> {
        let t = self.info(name)?;
        let (rows, cols, rb) = GT::shape(t);
        gpu::upload_weight(g, t.ggml_type, rows, cols, rb, self.data(t))
    }

    fn pair(&self, a: &str, b: &str) -> Result<(u32, usize, usize, usize, Vec<u8>), String> {
        let (ta, tb) = (self.info(a)?, self.info(b)?);
        if ta.ggml_type != tb.ggml_type || ta.dims != tb.dims {
            return Err(format!("{a} and {b} do not match"));
        }
        let (rows, cols, rb) = GT::shape(ta);
        let mut data = Vec::with_capacity(ta.n_bytes as usize * 2);
        data.extend_from_slice(self.data(ta));
        data.extend_from_slice(self.data(tb));
        Ok((ta.ggml_type, rows * 2, cols, rb, data))
    }

    pub(crate) fn f32s(&self, name: &str) -> Result<Vec<f32>, String> {
        let t = self.info(name)?;
        let n = t.n_elements as usize;
        let mut out = vec![0f32; n];
        quant::dequantize(t.ggml_type, self.data(t), n, &mut out)?;
        Ok(out)
    }

    pub(crate) fn vec_buf(&self, g: &mut Gpu, name: &str) -> Result<Buf, String> {
        let v = self.f32s(name)?;
        let b = Buf::new(g, v.len())?;
        b.put(g, &v)?;
        Ok(b)
    }
}

pub(crate) struct OutPtr(pub(crate) *mut f32);
unsafe impl Send for OutPtr {}
unsafe impl Sync for OutPtr {}

impl OutPtr {
    pub(crate) fn set(&self, i: usize, v: f32) {
        unsafe { *self.0.add(i) = v };
    }
}

pub(crate) fn cpu_linear(t: &GT, name: &str, x: &[f32]) -> Result<Vec<f32>, String> {
    let ti = t.info(name)?;
    let (rows, cols, rb) = GT::shape(ti);
    if cols != x.len() {
        return Err(format!("{name}: expected {cols} inputs, got {}", x.len()));
    }
    let data = t.data(ti);
    let ty = ti.ggml_type;
    let mut out = vec![0f32; rows];
    let op = OutPtr(out.as_mut_ptr());
    let per = 256usize;
    let failed = AtomicBool::new(false);
    crate::pool::get().run(rows.div_ceil(per), |task| {
        let mut row = vec![0f32; cols];
        for r in task * per..((task + 1) * per).min(rows) {
            if quant::dequantize(ty, &data[r * rb..(r + 1) * rb], cols, &mut row).is_err() {
                failed.store(true, Ordering::Relaxed);
                return;
            }
            let s: f32 = row.iter().zip(x).map(|(a, b)| a * b).sum();
            op.set(r, s);
        }
    });
    if failed.load(Ordering::Relaxed) {
        return Err(format!("{name}: could not read weights"));
    }
    Ok(out)
}

#[derive(Clone, Copy)]
pub(crate) struct Buf {
    pub(crate) a: u64,
    pub(crate) b: vk::Buffer,
    pub(crate) n: usize,
}

impl Buf {
    pub(crate) fn new(g: &mut Gpu, floats: usize) -> Result<Buf, String> {
        let (a, b) = g.buffer((floats.max(64) * 4) as u64)?;
        Ok(Buf { a, b, n: floats })
    }
    pub(crate) fn put(&self, g: &mut Gpu, v: &[f32]) -> Result<(), String> {
        g.upload(self.b, 0, as_bytes(v))
    }
    pub(crate) fn at(&self, floats: usize) -> u64 {
        self.a + (floats * 4) as u64
    }
}

const PIPES: &[(&str, &[u8])] = &[
    ("ix_norm", gpu::IX_NORM),
    ("ix_rope", gpu::IX_ROPE),
    ("ix_attn", gpu::IX_ATTN),
    ("ix_ew", gpu::IX_EW),
    ("ix_conv", gpu::IX_CONV),
    ("ix_dup", gpu::IX_DUP),
    ("ix_tr", gpu::IX_TR),
    ("px_stat", gpu::PX_STAT),
    ("px_act", gpu::PX_ACT),
];

pub(crate) fn open_gpu(index: usize) -> Result<Gpu, String> {
    let mut g = Gpu::new(index)?;
    for (n, spv) in PIPES {
        g.add_pipeline(n, spv)?;
    }
    Ok(g)
}

pub(crate) fn grid(n: usize, per: usize) -> (u32, u32) {
    let total = n.div_ceil(per).max(1);
    let gx = total.min(65535);
    (gx as u32, total.div_ceil(gx) as u32)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn norm(g: &mut Gpu, x: u64, y: u64, w: Option<u64>, s: Option<u64>, rows: usize, dim: usize, xs: usize, ys: usize, mode: u32, act: bool, eps: f32) {
    let push = Push::new()
        .addr(x)
        .addr(y)
        .addr(w.unwrap_or(0))
        .addr(s.unwrap_or(0))
        .u32(rows as u32)
        .u32(dim as u32)
        .u32(xs as u32)
        .u32(ys as u32)
        .u32(mode)
        .u32(act as u32)
        .u32(w.is_some() as u32)
        .u32(s.is_some() as u32)
        .f32(eps);
    let (gx, gy) = grid(rows, 1);
    g.dispatch2("ix_norm", &push, gx, gy);
    g.barrier();
}

pub(crate) fn rope(g: &mut Gpu, x: u64, cs: u64, ntok: usize, heads: usize, stride: usize, interleaved: bool) {
    let push = Push::new().addr(x).addr(cs).u32(ntok as u32).u32(heads as u32).u32(stride as u32).u32(64).u32(if interleaved { 0 } else { 1 });
    let (gx, gy) = grid(ntok * heads * 64, 256);
    g.dispatch2("ix_rope", &push, gx, gy);
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn attn(g: &mut Gpu, q: u64, k: u64, v: u64, o: u64, nq: usize, nk: usize, qs: usize, kvs: usize, os: usize, heads: usize, kvdiv: usize, causal: bool) {
    let push = Push::new()
        .addr(q)
        .addr(k)
        .addr(v)
        .addr(o)
        .u32(nq as u32)
        .u32(nk as u32)
        .u32(qs as u32)
        .u32(kvs as u32)
        .u32(os as u32)
        .u32(kvdiv as u32)
        .u32(causal as u32)
        .u32(0)
        .f32(1.0 / (128f32).sqrt());
    g.dispatch2("ix_attn", &push, nq.div_ceil(64) as u32, heads as u32);
    g.barrier();
}

pub(crate) fn ew(g: &mut Gpu, op: u32, x: u64, y: u64, gv: u64, n: usize, dim: usize, alpha: f32) {
    let push = Push::new().addr(x).addr(y).addr(gv).u32(n as u32).u32(dim as u32).u32(op).f32(alpha);
    let (gx, gy) = grid(n, 256);
    g.dispatch2("ix_ew", &push, gx, gy);
    g.barrier();
}

pub(crate) fn mm(g: &mut Gpu, w: &GpuWeight, x: u64, y: u64, n: usize, xs: usize) {
    gpu::mm(g, w, x, y, n, xs);
}

pub(crate) fn debug_on() -> bool {
    static ON: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *ON.get_or_init(|| std::env::var("LMX_IMG_DEBUG").is_ok())
}

pub(crate) fn stats_of(label: &str, v: &[f32]) {
    let nan = v.iter().filter(|x| !x.is_finite()).count();
    let fin: Vec<f32> = v.iter().copied().filter(|x| x.is_finite()).collect();
    let (mn, mx) = fin.iter().fold((f32::MAX, f32::MIN), |(a, b), &x| (a.min(x), b.max(x)));
    let mean = fin.iter().sum::<f32>() / fin.len().max(1) as f32;
    let am = fin.iter().map(|x| x.abs()).sum::<f32>() / fin.len().max(1) as f32;
    eprintln!("[dbg] {label:<28} n={} nan={nan} min={mn:.4} max={mx:.4} mean={mean:.4} absmean={am:.4}", v.len());
}

pub(crate) fn dbg(g: &mut Gpu, b: &Buf, off: usize, n: usize, label: &str) {
    if !debug_on() {
        return;
    }
    if g.submit_wait().is_err() {
        return;
    }
    if let Ok(v) = g.download_f32(b.b, (off * 4) as u64, n.min(8 << 20)) {
        stats_of(label, &v);
    }
}

fn rope_table(pos: &[[f32; 3]], axes: [usize; 3], theta: f64) -> Vec<f32> {
    let mut out = Vec::with_capacity(pos.len() * 128);
    for p in pos {
        for (a, &d) in axes.iter().enumerate() {
            for i in 0..d / 2 {
                let f = theta.powf(-2.0 * i as f64 / d as f64);
                let ang = p[a] as f64 * f;
                out.push(ang.cos() as f32);
                out.push(ang.sin() as f32);
            }
        }
    }
    out
}

type Home<'a> = Option<&'a mut Slot>;

fn settle(t: &GT, g: &mut Gpu, home: &mut Home, name: &str) -> Result<GpuWeight, String> {
    match home {
        Some(s) => s.weight(g, t, name),
        None => t.upload(g, name),
    }
}

fn settle_small(t: &GT, g: &mut Gpu, home: &mut Home, name: &str) -> Result<Buf, String> {
    match home {
        Some(s) => s.small(g, t, name),
        None => t.vec_buf(g, name),
    }
}

pub(crate) fn room_for(vram: u64, fixed: u64, layers: &[u64]) -> usize {
    let all: u64 = layers.iter().sum();
    let most = layers.iter().max().copied().unwrap_or(0);
    let room = vram.saturating_sub(fixed);
    if all <= room {
        return layers.len();
    }
    let mut left = room.saturating_sub(most);
    layers.iter().take_while(|n| { let ok = **n <= left; left = left.saturating_sub(**n); ok }).count()
}

fn encode_text(f: &Files, gi: usize, vram: u64, prompt: &str) -> Result<(Vec<f32>, usize), String> {
    let t = GT::open(&f.te)?;
    let tok = Tokenizer::from_gguf(&t.g)?;
    let ims = tok.special("<|im_start|>").ok_or("text encoder has no <|im_start|>")?;
    let ime = tok.special("<|im_end|>").ok_or("text encoder has no <|im_end|>")?;
    let mut ids = vec![ims];
    ids.extend(tok.encode(&format!("system\n{SYSTEM}")));
    ids.push(ime);
    ids.extend(tok.encode("\n"));
    let drop = ids.len();
    let mut user = tok.encode(&format!("user\n{}", if prompt.trim().is_empty() { " " } else { prompt }));
    user.truncate(MAX_PROMPT_TOKENS);
    ids.push(ims);
    ids.extend(user);
    ids.push(ime);
    ids.extend(tok.encode("\n"));
    ids.push(ims);
    ids.extend(tok.encode("assistant\n"));
    let l = ids.len();
    let a = t.g.str("general.architecture").unwrap_or("qwen3vl").to_string();
    let geti = |k: &str, d: u64| t.g.get(&format!("{a}.{k}")).and_then(|v| v.as_u64()).unwrap_or(d) as usize;
    let nl = geti("block_count", 36);
    let nh = geti("attention.head_count", 32);
    let nkv = geti("attention.head_count_kv", 8);
    let ff = geti("feed_forward_length", 12288);
    let base = t.g.get(&format!("{a}.rope.freq_base")).and_then(|v| v.as_f64()).unwrap_or(5e6);
    let eps = t.g.get(&format!("{a}.attention.layer_norm_rms_epsilon")).and_then(|v| v.as_f64()).unwrap_or(1e-6) as f32;
    let kvd = nkv * 128;
    let emb = t.info("token_embd.weight")?;
    let (_, cols, rb) = GT::shape(emb);
    let ed = t.data(emb);
    let mut x0 = vec![0f32; l * HID];
    for (i, &id) in ids.iter().enumerate() {
        let r = id as usize;
        quant::dequantize(emb.ggml_type, &ed[r * rb..(r + 1) * rb], cols, &mut x0[i * HID..(i + 1) * HID])?;
    }
    let mut g = open_gpu(gi)?;
    struct L {
        an: Buf,
        q: GpuWeight,
        k: GpuWeight,
        v: GpuWeight,
        o: GpuWeight,
        qn: Buf,
        kn: Buf,
        fnm: Buf,
        gt: GpuWeight,
        up: GpuWeight,
        dn: GpuWeight,
    }
    let put = |g: &mut Gpu, mut home: Home, i: usize| -> Result<L, String> {
        let p = |s: &str| format!("blk.{i}.{s}.weight");
        Ok(L {
            an: settle_small(&t, g, &mut home, &p("attn_norm"))?,
            q: settle(&t, g, &mut home, &p("attn_q"))?,
            k: settle(&t, g, &mut home, &p("attn_k"))?,
            v: settle(&t, g, &mut home, &p("attn_v"))?,
            o: settle(&t, g, &mut home, &p("attn_output"))?,
            qn: settle_small(&t, g, &mut home, &p("attn_q_norm"))?,
            kn: settle_small(&t, g, &mut home, &p("attn_k_norm"))?,
            fnm: settle_small(&t, g, &mut home, &p("ffn_norm"))?,
            gt: settle(&t, g, &mut home, &p("ffn_gate"))?,
            up: settle(&t, g, &mut home, &p("ffn_up"))?,
            dn: settle(&t, g, &mut home, &p("ffn_down"))?,
        })
    };
    let sizes: Vec<u64> = (0..nl).map(|i| ["attn_q", "attn_k", "attn_v", "attn_output", "ffn_gate", "ffn_up", "ffn_down"].iter().map(|s| weight_bytes(&t, &format!("blk.{i}.{s}.weight"))).sum::<u64>() + 65536).collect();
    let stay = room_for(vram, (l * (5 * HID + 2 * kvd + 3 * ff) * 4) as u64 + (900 << 20), &sizes);
    let mut pass = if stay < nl { Some(Slot::new(&mut g, sizes.iter().max().copied().unwrap_or(0))?) } else { None };
    let mut layers = Vec::with_capacity(stay);
    for i in 0..stay {
        cancelled()?;
        layers.push(put(&mut g, None, i)?);
    }
    let x = Buf::new(&mut g, l * HID)?;
    x.put(&mut g, &x0)?;
    let hb = Buf::new(&mut g, l * HID)?;
    let q = Buf::new(&mut g, l * HID)?;
    let k = Buf::new(&mut g, l * kvd)?;
    let v = Buf::new(&mut g, l * kvd)?;
    let o = Buf::new(&mut g, l * HID)?;
    let tb = Buf::new(&mut g, l * HID)?;
    let gb = Buf::new(&mut g, l * ff)?;
    let ub = Buf::new(&mut g, l * ff)?;
    let ab = Buf::new(&mut g, l * ff)?;
    let mut cs = Vec::with_capacity(l * 128);
    for pos in 0..l {
        for i in 0..64 {
            let ang = pos as f64 * base.powf(-2.0 * i as f64 / 128.0);
            cs.push(ang.cos() as f32);
            cs.push(ang.sin() as f32);
        }
    }
    let csb = Buf::new(&mut g, cs.len())?;
    csb.put(&mut g, &cs)?;
    dbg(&mut g, &x, 0, l * HID, "te embed");
    for i in 0..nl {
        let guest;
        let ly = match layers.get(i) {
            Some(ly) => ly,
            None => {
                let s = pass.as_mut().ok_or("no place for this layer")?;
                g.submit_wait()?;
                cancelled()?;
                s.reset();
                guest = put(&mut g, Some(s), i)?;
                &guest
            }
        };
        norm(&mut g, x.a, hb.a, Some(ly.an.a), None, l, HID, HID, HID, 0, false, eps);
        mm(&mut g, &ly.q, hb.a, q.a, l, HID);
        mm(&mut g, &ly.k, hb.a, k.a, l, HID);
        mm(&mut g, &ly.v, hb.a, v.a, l, HID);
        g.barrier();
        norm(&mut g, q.a, q.a, Some(ly.qn.a), None, l * nh, 128, 128, 128, 0, false, eps);
        norm(&mut g, k.a, k.a, Some(ly.kn.a), None, l * nkv, 128, 128, 128, 0, false, eps);
        rope(&mut g, q.a, csb.a, l, nh, nh * 128, false);
        rope(&mut g, k.a, csb.a, l, nkv, kvd, false);
        g.barrier();
        attn(&mut g, q.a, k.a, v.a, o.a, l, l, nh * 128, kvd, nh * 128, nh, nh / nkv, true);
        mm(&mut g, &ly.o, o.a, tb.a, l, nh * 128);
        g.barrier();
        ew(&mut g, 2, x.a, tb.a, 0, l * HID, HID, 1.0);
        norm(&mut g, x.a, hb.a, Some(ly.fnm.a), None, l, HID, HID, HID, 0, false, eps);
        mm(&mut g, &ly.gt, hb.a, gb.a, l, HID);
        mm(&mut g, &ly.up, hb.a, ub.a, l, HID);
        g.barrier();
        ew(&mut g, 8, gb.a, ab.a, ub.a, l * ff, ff, 1.0);
        mm(&mut g, &ly.dn, ab.a, tb.a, l, ff);
        g.barrier();
        ew(&mut g, 2, x.a, tb.a, 0, l * HID, HID, 1.0);
        if i == 0 {
            dbg(&mut g, &o, 0, l * HID, "te attn l0");
            dbg(&mut g, &x, 0, l * HID, "te x l0");
        }
        if i % 6 == 5 {
            g.submit_wait()?;
            cancelled()?;
        }
    }
    g.submit_wait()?;
    let all = g.download_f32(x.b, 0, l * HID)?;
    if debug_on() {
        stats_of("te out", &all[drop * HID..]);
    }
    Ok((all[drop * HID..].to_vec(), l - drop))
}

struct Block {
    q: GpuWeight,
    k: GpuWeight,
    v: GpuWeight,
    o: GpuWeight,
    gu: GpuWeight,
    dn: GpuWeight,
    nq: Buf,
    nk: Buf,
}

pub(crate) struct Rng(pub(crate) u64);

impl Rng {
    pub(crate) fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    pub(crate) fn unit(&mut self) -> f64 {
        ((self.next() >> 11) as f64 + 0.5) / (1u64 << 53) as f64
    }
    pub(crate) fn normal(&mut self) -> f32 {
        let (u, v) = (self.unit(), self.unit());
        ((-2.0 * u.ln()).sqrt() * (std::f64::consts::TAU * v).cos()) as f32
    }
}

fn time_embed(t: &GT, sigma: f32) -> Result<(Vec<f32>, Vec<f32>), String> {
    let tt = 1000.0 * sigma as f64;
    let mut e = vec![0f32; 256];
    for k in 0..128 {
        let f = (-(10000f64).ln() * k as f64 / 128.0).exp();
        e[k] = (tt * f).cos() as f32;
        e[128 + k] = (tt * f).sin() as f32;
    }
    let silu = |v: &mut Vec<f32>| v.iter_mut().for_each(|a| *a /= 1.0 + (-*a).exp());
    let mut h = cpu_linear(t, "time_text_embed.timestep_embedder.linear_1.weight", &e)?;
    silu(&mut h);
    let mut temb = cpu_linear(t, "time_text_embed.timestep_embedder.linear_2.weight", &h)?;
    silu(&mut temb);
    let m = cpu_linear(t, "modulation.1.weight", &temb)?;
    let s = cpu_linear(t, "norm_out.linear.weight", &temb)?;
    Ok((m, s))
}

fn denoise(f: &Files, gi: usize, vram: u64, texts: &[(Vec<f32>, usize)], plan: &[f32], hl: usize, wl: usize, seed: u64, init: Option<&[f32]>, start: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<f32>, String> {
    let t = GT::open(&f.dit)?;
    let n = hl * wl;
    let mods: Vec<(Vec<f32>, Vec<f32>)> = std::iter::once(0.0f32).chain(plan[..plan.len() - 1].iter().copied()).map(|s| time_embed(&t, s)).collect::<Result<_, _>>()?;
    cancelled()?;
    let mut g = open_gpu(gi)?;
    let nlay = (0..64).take_while(|i| t.info(&format!("transformer_blocks.{i}.attn.to_q.weight")).is_ok()).count();
    if nlay == 0 {
        return Err("the image model file has no transformer blocks".into());
    }
    let put = |g: &mut Gpu, mut home: Home, i: usize| -> Result<Block, String> {
        let p = |s: &str| format!("transformer_blocks.{i}.{s}.weight");
        Ok(Block {
            q: settle(&t, g, &mut home, &p("attn.to_q"))?,
            k: settle(&t, g, &mut home, &p("attn.to_k"))?,
            v: settle(&t, g, &mut home, &p("attn.to_v"))?,
            o: settle(&t, g, &mut home, &p("attn.to_out.0"))?,
            gu: if t.info(&p("img_mlp.gate_up")).is_ok() {
                settle(&t, g, &mut home, &p("img_mlp.gate_up"))?
            } else {
                let (ty, rows, cols, rb, data) = t.pair(&p("img_mlp.gate_layer"), &p("img_mlp.proj"))?;
                match &mut home {
                    Some(s) => s.data(g, ty, rows, cols, rb, &data)?,
                    None => gpu::upload_weight(g, ty, rows, cols, rb, &data)?,
                }
            },
            dn: settle(&t, g, &mut home, &p("img_mlp.out"))?,
            nq: settle_small(&t, g, &mut home, &p("attn.norm_q"))?,
            nk: settle_small(&t, g, &mut home, &p("attn.norm_k"))?,
        })
    };
    let sizes: Vec<u64> = (0..nlay).map(|i| ["attn.to_q", "attn.to_k", "attn.to_v", "attn.to_out.0", "img_mlp.gate_up", "img_mlp.gate_layer", "img_mlp.proj", "img_mlp.out"].iter().map(|s| weight_bytes(&t, &format!("transformer_blocks.{i}.{s}.weight"))).sum::<u64>() + 65536).collect();
    let wide = t.info("transformer_blocks.0.img_mlp.out.weight").map(|w| GT::shape(w).1)?;
    let (most, words) = (n.max(texts.iter().map(|t| t.1).max().unwrap_or(1)), texts.iter().map(|t| t.1).sum::<usize>());
    let fixed = ((most * (4 * HID + 3 * wide) + 2 * (most + words) * HID + n * HID + 2 * nlay * words * HID) * 4) as u64 + (900 << 20);
    let stay = room_for(vram, fixed, &sizes);
    let mut pass = if stay < nlay { Some(Slot::new(&mut g, sizes.iter().max().copied().unwrap_or(0))?) } else { None };
    if stay < nlay {
        crate::ipc::log("info", format!("image model: {stay} of {nlay} layers stay on the graphics card, the others pass through"));
    }
    let mut blocks = Vec::with_capacity(stay);
    for i in 0..stay {
        cancelled()?;
        blocks.push(put(&mut g, None, i)?);
        progress("load", (i + 1) as f32 / stay as f32);
    }
    let img_in = t.upload(&mut g, "img_in.weight")?;
    let txt1 = t.upload(&mut g, "txt_in.in_layer.weight")?;
    let txt2 = t.upload(&mut g, "txt_in.out_layer.weight")?;
    let tnorm = t.vec_buf(&mut g, "txt_in.text_norm.weight")?;
    let proj = t.upload(&mut g, "proj_out.weight")?;
    let ff = wide;
    let eps = 1e-6f32;
    let long = texts.iter().map(|t| t.1).max().unwrap_or(1);
    let maxn = n.max(long);
    let hb = Buf::new(&mut g, maxn * HID)?;
    let q = Buf::new(&mut g, maxn * HID)?;
    let o = Buf::new(&mut g, maxn * HID)?;
    let tb = Buf::new(&mut g, maxn * HID)?;
    let gub = Buf::new(&mut g, maxn * 2 * ff)?;
    let ab = Buf::new(&mut g, maxn * ff)?;
    let ks = Buf::new(&mut g, (long + n) * HID)?;
    let vs = Buf::new(&mut g, (long + n) * HID)?;
    let modb = Buf::new(&mut g, 4 * HID)?;
    let outs = Buf::new(&mut g, HID)?;
    let mut sides = Vec::new();
    for (text, lt) in texts {
    let lt = *lt;
    let kc = Buf::new(&mut g, nlay * lt * HID)?;
    let vc = Buf::new(&mut g, nlay * lt * HID)?;
    let tpos: Vec<[f32; 3]> = (0..lt).map(|p| [p as f32; 3]).collect();
    let tcs = Buf::new(&mut g, lt * 128)?;
    tcs.put(&mut g, &rope_table(&tpos, [16, 56, 56], 10000.0))?;
    let mut ipos = Vec::with_capacity(n);
    let (h0, w0) = (-((hl - hl / 2) as i64), -((wl - wl / 2) as i64));
    for y in 0..hl {
        for x in 0..wl {
            ipos.push([lt as f32, (h0 + y as i64) as f32, (w0 + x as i64) as f32]);
        }
    }
    let ics = Buf::new(&mut g, n * 128)?;
    ics.put(&mut g, &rope_table(&ipos, [16, 56, 56], 10000.0))?;
    let c = Buf::new(&mut g, lt * HID)?;
    {
        let th = Buf::new(&mut g, lt * HID)?;
        th.put(&mut g, text)?;
        norm(&mut g, th.a, hb.a, Some(tnorm.a), None, lt, HID, HID, HID, 1, false, eps);
        mm(&mut g, &txt1, hb.a, tb.a, lt, HID);
        g.barrier();
        ew(&mut g, 3, tb.a, 0, 0, lt * HID, HID, 1.0);
        mm(&mut g, &txt2, tb.a, c.a, lt, HID);
        g.barrier();
        dbg(&mut g, &c, 0, lt * HID, "txt_in out");
        modb.put(&mut g, &mods[0].0)?;
        for i in 0..nlay {
            let guest;
            let b = match blocks.get(i) {
                Some(b) => b,
                None => {
                    let s = pass.as_mut().ok_or("no place for this layer")?;
                    g.submit_wait()?;
                    cancelled()?;
                    s.reset();
                    guest = put(&mut g, Some(s), i)?;
                    &guest
                }
            };
            let (kl, vl) = (kc.at(i * lt * HID), vc.at(i * lt * HID));
            norm(&mut g, c.a, hb.a, None, Some(modb.a), lt, HID, HID, HID, 2, false, eps);
            mm(&mut g, &b.q, hb.a, q.a, lt, HID);
            mm(&mut g, &b.k, hb.a, kl, lt, HID);
            mm(&mut g, &b.v, hb.a, vl, lt, HID);
            g.barrier();
            norm(&mut g, q.a, q.a, Some(b.nq.a), None, lt * 32, 128, 128, 128, 0, false, eps);
            norm(&mut g, kl, kl, Some(b.nk.a), None, lt * 32, 128, 128, 128, 0, false, eps);
            rope(&mut g, q.a, tcs.a, lt, 32, HID, true);
            rope(&mut g, kl, tcs.a, lt, 32, HID, true);
            g.barrier();
            attn(&mut g, q.a, kl, vl, o.a, lt, lt, HID, HID, HID, 32, 1, true);
            mm(&mut g, &b.o, o.a, tb.a, lt, HID);
            g.barrier();
            ew(&mut g, 1, c.a, tb.a, modb.at(HID), lt * HID, HID, 1.0);
            norm(&mut g, c.a, hb.a, None, Some(modb.at(2 * HID)), lt, HID, HID, HID, 2, false, eps);
            mm(&mut g, &b.gu, hb.a, gub.a, lt, HID);
            g.barrier();
            ew(&mut g, 0, gub.a, ab.a, 0, lt * ff, ff, 1.0);
            mm(&mut g, &b.dn, ab.a, tb.a, lt, ff);
            g.barrier();
            ew(&mut g, 1, c.a, tb.a, modb.at(3 * HID), lt * HID, HID, 1.0);
        }
        dbg(&mut g, &c, 0, lt * HID, "prefix c end");
        g.submit_wait()?;
    }
    sides.push(Side { kc, vc, ics, lt });
    }
    cancelled()?;
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut lat: Vec<f32> = (0..n * 64).map(|_| rng.normal()).collect();
    if let Some(x0) = init {
        let s = plan[start];
        let mut fresh = Rng((seed ^ 0x5EED_0F_ED17).wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
        for (a, b) in lat.iter_mut().zip(x0) {
            *a = (1.0 - s) * b + s * fresh.normal();
        }
    }
    let last = plan.len() - 1;
    let span = ((last - start) * sides.len()) as f32;
    let latb = Buf::new(&mut g, n * 64)?;
    let x = Buf::new(&mut g, n * HID)?;
    let vb = Buf::new(&mut g, n * 64)?;
    for step in start..last {
        cancelled()?;
        latb.put(&mut g, &lat)?;
        let mut seen: Vec<Vec<f32>> = Vec::new();
        for (turn, side) in sides.iter().enumerate() {
        let (kc, vc, ics, lt) = (&side.kc, &side.vc, &side.ics, side.lt);
        modb.put(&mut g, &mods[step + 1].0)?;
        outs.put(&mut g, &mods[step + 1].1)?;
        mm(&mut g, &img_in, latb.a, x.a, n, 64);
        g.barrier();
        if step == 0 {
            dbg(&mut g, &x, 0, n * HID, "img_in out");
        }
        for i in 0..nlay {
            let guest;
            let b = match blocks.get(i) {
                Some(b) => b,
                None => {
                    let s = pass.as_mut().ok_or("no place for this layer")?;
                    g.submit_wait()?;
                    s.reset();
                    guest = put(&mut g, Some(s), i)?;
                    &guest
                }
            };
            let (koff, voff) = ((i * lt * HID * 4) as u64, (i * lt * HID * 4) as u64);
            g.copy(kc.b, koff, ks.b, 0, (lt * HID * 4) as u64);
            g.copy(vc.b, voff, vs.b, 0, (lt * HID * 4) as u64);
            norm(&mut g, x.a, hb.a, None, Some(modb.a), n, HID, HID, HID, 2, false, eps);
            let (ki, vi) = (ks.at(lt * HID), vs.at(lt * HID));
            mm(&mut g, &b.q, hb.a, q.a, n, HID);
            mm(&mut g, &b.k, hb.a, ki, n, HID);
            mm(&mut g, &b.v, hb.a, vi, n, HID);
            g.barrier();
            norm(&mut g, q.a, q.a, Some(b.nq.a), None, n * 32, 128, 128, 128, 0, false, eps);
            norm(&mut g, ki, ki, Some(b.nk.a), None, n * 32, 128, 128, 128, 0, false, eps);
            rope(&mut g, q.a, ics.a, n, 32, HID, true);
            rope(&mut g, ki, ics.a, n, 32, HID, true);
            g.barrier();
            attn(&mut g, q.a, ks.a, vs.a, o.a, n, lt + n, HID, HID, HID, 32, 1, false);
            mm(&mut g, &b.o, o.a, tb.a, n, HID);
            g.barrier();
            ew(&mut g, 1, x.a, tb.a, modb.at(HID), n * HID, HID, 1.0);
            norm(&mut g, x.a, hb.a, None, Some(modb.at(2 * HID)), n, HID, HID, HID, 2, false, eps);
            mm(&mut g, &b.gu, hb.a, gub.a, n, HID);
            g.barrier();
            ew(&mut g, 0, gub.a, ab.a, 0, n * ff, ff, 1.0);
            mm(&mut g, &b.dn, ab.a, tb.a, n, ff);
            g.barrier();
            ew(&mut g, 1, x.a, tb.a, modb.at(3 * HID), n * HID, HID, 1.0);
            if step == 0 && (i == 0 || i + 1 == nlay) {
                dbg(&mut g, &o, 0, n * HID, "img attn");
                dbg(&mut g, &x, 0, n * HID, "img x");
            }
            g.submit_wait()?;
            if CANCEL.load(Ordering::Relaxed) {
                return Err("stopped".into());
            }
            progress("denoise", (((step - start) * sides.len() + turn) as f32 + (i + 1) as f32 / nlay as f32) / span);
        }
        norm(&mut g, x.a, hb.a, None, Some(outs.a), n, HID, HID, HID, 2, false, eps);
        mm(&mut g, &proj, hb.a, vb.a, n, HID);
        g.barrier();
        g.submit_wait()?;
        let v = g.download_f32(vb.b, 0, n * 64)?;
        if v.iter().any(|x| !x.is_finite()) {
            return Err("model-damaged:qwen-image-2.1-turbo".into());
        }
        if debug_on() {
            stats_of(&format!("v step {step}"), &v);
        }
        seen.push(v);
        }
        let mut v = seen.swap_remove(0);
        if let Some(plain) = seen.pop() {
            for (a, b) in v.chunks_mut(64).zip(plain.chunks(64)) {
                let was = a.iter().map(|x| x * x).sum::<f32>().sqrt();
                a.iter_mut().zip(b).for_each(|(a, b)| *a = b + GUIDE * (*a - b));
                let now = a.iter().map(|x| x * x).sum::<f32>().sqrt().max(1e-6);
                a.iter_mut().for_each(|x| *x *= was / now);
            }
        }
        let dt = plan[step + 1] - plan[step];
        for (a, b) in lat.iter_mut().zip(&v) {
            *a += dt * b;
        }
    }
    Ok(lat)
}

pub(crate) struct St {
    pub(crate) map: MappedFile,
    pub(crate) t: HashMap<String, (String, Vec<usize>, usize, usize)>,
}

impl St {
    pub(crate) fn open(p: &Path) -> Result<St, String> {
        let map = MappedFile::open(p)?;
        let b = map.bytes();
        if b.len() < 8 {
            return Err("the VAE file is too small".into());
        }
        let hl = u64::from_le_bytes(b[0..8].try_into().unwrap()) as usize;
        if 8 + hl > b.len() {
            return Err("the VAE file is not fully downloaded".into());
        }
        let head = json::parse(std::str::from_utf8(&b[8..8 + hl]).map_err(|e| e.to_string())?)?;
        let mut t = HashMap::new();
        if let Json::Obj(items) = &head {
            for (name, v) in items {
                if name == "__metadata__" {
                    continue;
                }
                let dtype = v.str_of("dtype").unwrap_or("").to_string();
                let shape: Vec<usize> = v.get("shape").and_then(|s| s.as_arr()).map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default();
                let off: Vec<usize> = v.get("data_offsets").and_then(|s| s.as_arr()).map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default();
                if off.len() == 2 {
                    t.insert(name.clone(), (dtype, shape, 8 + hl + off[0], 8 + hl + off[1]));
                }
            }
        }
        if let Some(end) = t.values().map(|v| v.3).max() {
            if end > b.len() {
                return Err("the VAE file is not fully downloaded".into());
            }
        }
        Ok(St { map, t })
    }

    pub(crate) fn raw(&self, name: &str) -> Result<(&[u8], &[usize], &str), String> {
        let (d, s, a, b) = self.t.get(name).ok_or(format!("VAE tensor {name} missing"))?;
        Ok((&self.map.bytes()[*a..*b], s, d))
    }

    pub(crate) fn f32s(&self, name: &str) -> Result<Vec<f32>, String> {
        let (b, _, d) = self.raw(name)?;
        match d {
            "BF16" => Ok(b.chunks_exact(2).map(|c| quant::bf16_to_f32(u16::from_le_bytes([c[0], c[1]]))).collect()),
            "F16" => Ok(b.chunks_exact(2).map(|c| quant::f16_to_f32(u16::from_le_bytes([c[0], c[1]]))).collect()),
            "F32" => Ok(b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()),
            other => Err(format!("VAE tensor {name} has unsupported type {other}")),
        }
    }

    pub(crate) fn bf16(&self, name: &str) -> Result<Vec<u16>, String> {
        let (b, _, d) = self.raw(name)?;
        if d == "BF16" {
            return Ok(b.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect());
        }
        Ok(self.f32s(name)?.into_iter().map(|v| (v.to_bits() >> 16) as u16).collect())
    }
}

pub(crate) struct Conv {
    pub(crate) w: u64,
    pub(crate) b: Buf,
    pub(crate) cin: usize,
    pub(crate) cout: usize,
}

pub(crate) struct Pool {
    pub(crate) free: Vec<Buf>,
}

impl Pool {
    pub(crate) fn get(&mut self, g: &mut Gpu, floats: usize) -> Result<Buf, String> {
        let best = self.free.iter().enumerate().filter(|(_, b)| b.n >= floats).min_by_key(|(_, b)| b.n).map(|(i, _)| i);
        if let Some(i) = best {
            let mut b = self.free.swap_remove(i);
            b.n = b.n.max(floats);
            return Ok(Buf { a: b.a, b: b.b, n: b.n });
        }
        Buf::new(g, floats)
    }
    pub(crate) fn put(&mut self, b: Buf) {
        self.free.push(b);
    }
}

pub(crate) struct Vae {
    pub(crate) st: St,
    pub(crate) convs: HashMap<String, Conv>,
    pub(crate) vecs: HashMap<String, Buf>,
    pub(crate) mats: HashMap<String, (GpuWeight, Buf)>,
}

impl Vae {
    pub(crate) fn load(g: &mut Gpu, p: &Path) -> Result<Vae, String> {
        let st = St::open(p)?;
        let mut v = Vae { st, convs: HashMap::new(), vecs: HashMap::new(), mats: HashMap::new() };
        let names: Vec<String> = v.st.t.keys().filter(|k| k.starts_with("decoder.") || k.starts_with("post_quant_conv.")).cloned().collect();
        for name in names {
            let Some(base) = name.strip_suffix(".weight") else {
                if name.ends_with(".gamma") || name.contains("norm") && name.ends_with(".bias") {
                    let f = v.st.f32s(&name)?;
                    let b = Buf::new(g, f.len())?;
                    b.put(g, &f)?;
                    v.vecs.insert(name.clone(), b);
                }
                continue;
            };
            let shape = v.st.raw(&name)?.1.to_vec();
            if shape.len() == 1 && name.contains("norm") {
                let f = v.st.f32s(&name)?;
                let b = Buf::new(g, f.len())?;
                b.put(g, &f)?;
                v.vecs.insert(name.clone(), b);
            }
            if shape.len() != 4 {
                continue;
            }
            let (cout, cin, kh) = (shape[0], shape[1], shape[2]);
            let bias = v.st.f32s(&format!("{base}.bias")).unwrap_or_else(|_| vec![0.0; cout]);
            let bb = Buf::new(g, cout)?;
            bb.put(g, &bias)?;
            let w = v.st.bf16(&name)?;
            if kh == 1 {
                let bytes: Vec<u8> = w.iter().flat_map(|x| x.to_le_bytes()).collect();
                let gw = gpu::upload_weight(g, 30, cout, cin, cin * 2, &bytes)?;
                v.mats.insert(base.to_string(), (gw, bb));
            } else {
                let mut r = vec![0u16; cout * 9 * cin];
                for o in 0..cout {
                    for i in 0..cin {
                        for tap in 0..9 {
                            r[(o * 9 + tap) * cin + i] = w[(o * cin + i) * 9 + tap];
                        }
                    }
                }
                let bytes: Vec<u8> = r.iter().flat_map(|x| x.to_le_bytes()).collect();
                let (a, b, off) = g.arena_alloc(bytes.len() as u64)?;
                g.upload(b, off, &bytes)?;
                v.convs.insert(base.to_string(), Conv { w: a, b: bb, cin, cout });
            }
        }
        Ok(v)
    }

    pub(crate) fn conv(&self, name: &str) -> Result<&Conv, String> {
        self.convs.get(name).ok_or(format!("VAE conv {name} missing"))
    }
    pub(crate) fn vec(&self, name: &str) -> Result<u64, String> {
        self.vecs.get(name).map(|b| b.a).ok_or(format!("VAE vector {name} missing"))
    }
    pub(crate) fn mat(&self, name: &str) -> Result<&(GpuWeight, Buf), String> {
        self.mats.get(name).ok_or(format!("VAE layer {name} missing"))
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn conv3(g: &mut Gpu, c: &Conv, x: u64, y: u64, h: usize, w: usize, up: bool, accum: bool, norm_in: Option<(u64, u64)>) {
    let (rinv, gam) = norm_in.unwrap_or((0, 0));
    let push = Push::new()
        .addr(c.w)
        .addr(c.b.a)
        .addr(x)
        .addr(y)
        .addr(rinv)
        .addr(gam)
        .u32(c.cin as u32)
        .u32(c.cout as u32)
        .u32(h as u32)
        .u32(w as u32)
        .u32(up as u32)
        .u32(accum as u32)
        .u32(norm_in.is_some() as u32)
        .u32(1);
    g.dispatch2("ix_conv", &push, c.cout.div_ceil(64) as u32, (h * w).div_ceil(64) as u32);
    g.barrier();
}

fn res_block(g: &mut Gpu, v: &Vae, pool: &mut Pool, x: Buf, h: usize, w: usize, pre: &str) -> Result<Buf, String> {
    let c1 = v.conv(&format!("{pre}.conv1"))?;
    let c2 = v.conv(&format!("{pre}.conv2"))?;
    let (cin, cout) = (c1.cin, c1.cout);
    let p = h * w;
    let out = pool.get(g, p * cout)?;
    if let Ok((sw, sb)) = v.mat(&format!("{pre}.conv_shortcut")) {
        mm(g, sw, x.a, out.a, p, cin);
        g.barrier();
        ew(g, 4, out.a, 0, sb.a, p * cout, cout, 1.0);
    } else {
        ew(g, 6, x.a, out.a, 0, p * cin, cin, 1.0);
    }
    let r = pool.get(g, p)?;
    norm(g, x.a, r.a, None, None, p, cin, cin, 1, 3, false, 0.0);
    let t = pool.get(g, p * cout)?;
    conv3(g, c1, x.a, t.a, h, w, false, false, Some((r.a, v.vec(&format!("{pre}.norm1.gamma"))?)));
    norm(g, t.a, r.a, None, None, p, cout, cout, 1, 3, false, 0.0);
    conv3(g, c2, t.a, out.a, h, w, false, true, Some((r.a, v.vec(&format!("{pre}.norm2.gamma"))?)));
    g.submit_wait()?;
    pool.put(t);
    pool.put(r);
    Ok(out)
}

pub(crate) fn vae_attn(g: &mut Gpu, v: &Vae, pool: &mut Pool, x: Buf, p: usize, pre: &str) -> Result<(), String> {
    let (qkv_w, qkv_b) = v.mat(&format!("{pre}.to_qkv"))?;
    let (pw, pb) = v.mat(&format!("{pre}.proj"))?;
    let c = pw.rows;
    let pp = p.div_ceil(32) * 32;
    let hn = pool.get(g, p * c)?;
    norm(g, x.a, hn.a, Some(v.vec(&format!("{pre}.norm.gamma"))?), None, p, c, c, c, 4, false, 0.0);
    let qkv = pool.get(g, p * 3 * c)?;
    mm(g, qkv_w, hn.a, qkv.a, p, c);
    g.barrier();
    ew(g, 4, qkv.a, 0, qkv_b.a, p * 3 * c, 3 * c, 1.0);
    let kk = pool.get(g, pp * c)?;
    let vt = pool.get(g, c * pp)?;
    g.fill_zero(kk.b, (pp * c * 4) as u64);
    g.fill_zero(vt.b, (c * pp * 4) as u64);
    g.barrier();
    let tr = |g: &mut Gpu, x: u64, y: u64, rows: usize, cols: usize, xs: usize, ys: usize, mode: u32| {
        let push = Push::new().addr(x).addr(y).u32(rows as u32).u32(cols as u32).u32(xs as u32).u32(ys as u32).u32(mode);
        let (gx, gy) = grid(rows * cols, 256);
        g.dispatch2("ix_tr", &push, gx, gy);
    };
    tr(g, qkv.at(c), kk.a, p, c, 3 * c, c, 1);
    tr(g, qkv.at(2 * c), vt.a, p, c, 3 * c, pp, 0);
    g.barrier();
    let s = pool.get(g, p * pp)?;
    let kw = GpuWeight { kind: "mv_f32", qs: kk.a, sc: 0, rows: pp, cols: c };
    mm(g, &kw, qkv.a, s.a, p, 3 * c);
    g.barrier();
    norm(g, s.a, s.a, None, None, p, p, pp, pp, 5, false, 1.0 / (c as f32).sqrt());
    let o = pool.get(g, p * c)?;
    let vw = GpuWeight { kind: "mv_f32", qs: vt.a, sc: 0, rows: c, cols: pp };
    mm(g, &vw, s.a, o.a, p, pp);
    g.barrier();
    mm(g, pw, o.a, hn.a, p, c);
    g.barrier();
    ew(g, 4, hn.a, 0, pb.a, p * c, c, 1.0);
    ew(g, 2, x.a, hn.a, 0, p * c, c, 1.0);
    g.submit_wait()?;
    for b in [hn, qkv, kk, vt, s, o] {
        pool.put(b);
    }
    Ok(())
}

fn decode(f: &Files, gi: usize, lat: &[f32], hl: usize, wl: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<u8>, String> {
    let mut g = open_gpu(gi)?;
    let v = Vae::load(&mut g, &f.vae)?;
    let mut pool = Pool { free: Vec::new() };
    let p0 = hl * wl;
    let mut z = vec![0f32; p0 * 64];
    for t in 0..p0 {
        for c in 0..64 {
            z[t * 64 + c] = lat[t * 64 + c] * LAT_STD[c] + LAT_MEAN[c];
        }
    }
    let zb = pool.get(&mut g, p0 * 64)?;
    zb.put(&mut g, &z)?;
    let a = pool.get(&mut g, p0 * 64)?;
    let (pqw, pqb) = v.mat("post_quant_conv")?;
    mm(&mut g, pqw, zb.a, a.a, p0, 64);
    g.barrier();
    ew(&mut g, 4, a.a, 0, pqb.a, p0 * 64, 64, 1.0);
    let ci = v.conv("decoder.conv_in")?;
    let mut x = pool.get(&mut g, p0 * ci.cout)?;
    conv3(&mut g, ci, a.a, x.a, hl, wl, false, false, None);
    g.submit_wait()?;
    if debug_on() {
        stats_of("vae z", &z);
    }
    dbg(&mut g, &x, 0, p0 * ci.cout, "vae conv_in");
    pool.put(zb);
    pool.put(a);
    let (mut h, mut w) = (hl, wl);
    let y = res_block(&mut g, &v, &mut pool, x, h, w, "decoder.mid_block.resnets.0")?;
    pool.put(x);
    x = y;
    vae_attn(&mut g, &v, &mut pool, x, h * w, "decoder.mid_block.attentions.0")?;
    let y = res_block(&mut g, &v, &mut pool, x, h, w, "decoder.mid_block.resnets.1")?;
    pool.put(x);
    x = y;
    progress("decode", 0.1);
    for i in 0..5 {
        cancelled()?;
        let pre = format!("decoder.up_blocks.{i}");
        let x0 = x;
        let cin = v.conv(&format!("{pre}.resnets.0.conv1"))?.cin;
        let mut y = res_block(&mut g, &v, &mut pool, x0, h, w, &format!("{pre}.resnets.0"))?;
        for r in 1..3 {
            let z = res_block(&mut g, &v, &mut pool, y, h, w, &format!("{pre}.resnets.{r}"))?;
            pool.put(y);
            y = z;
        }
        if let Ok(rc) = v.conv(&format!("{pre}.upsampler.resample.1")) {
            let cout = rc.cout;
            let u = pool.get(&mut g, 4 * h * w * cout)?;
            conv3(&mut g, rc, y.a, u.a, 2 * h, 2 * w, true, false, None);
            let ft = if v.mats.contains_key(&format!("{pre}.upsampler.time_conv")) { 2 } else { 1 };
            let rep = cout * ft * 4 / cin;
            let push = Push::new().addr(x0.a).addr(u.a).u32(cin as u32).u32(cout as u32).u32(h as u32).u32(w as u32).u32(ft as u32).u32(2).u32(rep as u32).u32(ft as u32 - 1);
            let (gx, gy) = grid(4 * h * w * cout, 256);
            g.dispatch2("ix_dup", &push, gx, gy);
            g.barrier();
            g.submit_wait()?;
            pool.put(y);
            pool.put(x0);
            x = u;
            h *= 2;
            w *= 2;
        } else {
            pool.put(x0);
            x = y;
        }
        progress("decode", 0.1 + 0.85 * (i + 1) as f32 / 5.0);
        dbg(&mut g, &x, 0, h * w * 144, &format!("vae up{i}"));
    }
    let co = v.conv("decoder.conv_out")?;
    let r = pool.get(&mut g, h * w)?;
    norm(&mut g, x.a, r.a, None, None, h * w, co.cin, co.cin, 1, 3, false, 0.0);
    let out = pool.get(&mut g, h * w * co.cout)?;
    conv3(&mut g, co, x.a, out.a, h, w, false, false, Some((r.a, v.vec("decoder.norm_out.gamma")?)));
    ew(&mut g, 9, out.a, 0, 0, h * w * co.cout, co.cout, 1.0);
    g.submit_wait()?;
    let px = g.download_f32(out.b, 0, h * w * co.cout)?;
    if debug_on() {
        stats_of("vae out", &px);
    }
    let mut rgba = vec![255u8; h * w * 4];
    for i in 0..h * w {
        for ch in 0..co.cout.min(4) {
            rgba[i * 4 + ch] = (((px[i * co.cout + ch] + 1.0) * 0.5).clamp(0.0, 1.0) * 255.0).round() as u8;
        }
    }
    Ok(rgba)
}

fn crc32(data: &[u8], mut c: u32) -> u32 {
    for &b in data {
        c ^= b as u32;
        for _ in 0..8 {
            c = if c & 1 != 0 { 0xEDB8_8320 ^ (c >> 1) } else { c >> 1 };
        }
    }
    c
}

pub(crate) fn png(w: usize, h: usize, rgba: &[u8]) -> Vec<u8> {
    let mut raw = Vec::with_capacity(h * (w * 4 + 1));
    for y in 0..h {
        raw.push(0);
        raw.extend_from_slice(&rgba[y * w * 4..(y + 1) * w * 4]);
    }
    let mut z = vec![0x78, 0x01];
    let (mut a, mut b) = (1u32, 0u32);
    for &x in &raw {
        a = (a + x as u32) % 65521;
        b = (b + a) % 65521;
    }
    let mut chunks = raw.chunks(65535).peekable();
    while let Some(ch) = chunks.next() {
        z.push(if chunks.peek().is_none() { 1 } else { 0 });
        let n = ch.len() as u16;
        z.extend_from_slice(&n.to_le_bytes());
        z.extend_from_slice(&(!n).to_le_bytes());
        z.extend_from_slice(ch);
    }
    z.extend_from_slice(&((b << 16) | a).to_be_bytes());
    let mut out = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    let mut chunk = |kind: &[u8], data: &[u8]| {
        out.extend_from_slice(&(data.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(data);
        let c = crc32(data, crc32(kind, 0xFFFF_FFFF)) ^ 0xFFFF_FFFF;
        out.extend_from_slice(&c.to_be_bytes());
    };
    let mut ihdr = Vec::new();
    ihdr.extend_from_slice(&(w as u32).to_be_bytes());
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    chunk(b"IHDR", &ihdr);
    chunk(b"IDAT", &z);
    chunk(b"IEND", &[]);
    out
}

pub fn generate(job: &Job, gpu_index: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Done, String> {
    if let Some(f) = job.home.as_deref().and_then(|d| crate::pics::files(d, job.variant.as_deref())) {
        return crate::pics::generate(job, &f, gpu_index, progress);
    }
    if job.home.is_some() {
        return Err("The image model is not downloaded yet.".into());
    }
    let t0 = Instant::now();
    let f = files_for(job.variant.as_deref()).ok_or("The image model is not downloaded yet.")?;
    let width = (job.width.clamp(256, 2048) / 32) * 32;
    let height = (job.height.clamp(256, 2048) / 32) * 32;
    if width * height > 1536 * 1536 {
        return Err("That size is too big for this PC. Pick a smaller image size.".into());
    }
    let (hl, wl) = (height / 16, width / 16);
    progress("text", 0.0);
    let plan = if job.few { SIGMAS.to_vec() } else { full_plan(hl * wl) };
    let mut texts = vec![encode_text(&f, gpu_index, job.vram, &job.prompt)?];
    cancelled()?;
    if !job.few {
        progress("text", 0.5);
        texts.push(encode_text(&f, gpu_index, job.vram, " ")?);
        cancelled()?;
    }
    progress("text", 1.0);
    let init = job.init.as_deref().and_then(|p| read_latent(p, hl * wl * 64));
    let start = if init.is_some() { (job.init_step.clamp(1, 7) * (plan.len() - 1) / 8).max(1) } else { 0 };
    let lat = denoise(&f, gpu_index, job.vram, &texts, &plan, hl, wl, job.seed, init.as_deref(), start, progress)?;
    cancelled()?;
    if let Some(p) = &job.latent_out {
        write_latent(p, &lat);
    }
    progress("decode", 0.0);
    let rgba = decode(&f, gpu_index, &lat, hl, wl, progress)?;
    if let Some(dir) = job.out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&job.out, png(width, height, &rgba)).map_err(|e| format!("could not save the image: {e}"))?;
    progress("decode", 1.0);
    Ok(Done { width, height, seed: job.seed, ms: t0.elapsed().as_secs_f64() * 1000.0 })
}
