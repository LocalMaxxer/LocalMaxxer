use crate::gpu::{self, Gpu, GpuWeight, Push};
use crate::image::{self, as_bytes, Buf, Rng, St, GT};
use crate::quant;
use crate::tokenizer::Tokenizer;
use ash::vk;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

pub static CANCEL: AtomicBool = AtomicBool::new(false);
pub static BUSY: AtomicBool = AtomicBool::new(false);
pub static ACTIVE: AtomicBool = AtomicBool::new(false);

const HID: usize = 5376;
const HEADS: usize = 56;
const QKV: usize = 7168;
const FF: usize = 14336;
const TXT: usize = 5120;
const ASHIFT: f64 = 3.0;
const FPT: [usize; 5] = [1, 4, 4, 4, 4];
const MAX_PROMPT_TOKENS: usize = 1024;
const LAT_MEAN: [f32; 24] = [
    0.858_090_3, -0.960_659_1, 1.066_164, -0.509_032_5, -0.272_758_2, -1.367_541_4, -0.255_325_5, -0.269_075_5, -0.537_684_1, -0.046_409_73, 0.665_737, 0.196_901_28, -0.546_060_8, -0.403_534_2, -0.236_830_25, 0.259_284_5, -0.301_339_45, 0.211_342, -1.120_684_9, 0.358_193_34, -0.042_251_438, 0.260_483, 0.228_640_93, 0.705_603_2,
];
const LAT_STD: [f32; 24] = [
    1.222_377_4, 1.276_726_4, 1.683_177_5, 1.754_945_5, 1.563_621_6, 2.194_143_5, 0.965_313_8, 1.056_988_6, 0.841_948_9, 0.772_995_3, 1.895_593_8, 0.946_841_8, 0.799_680_95, 0.449_889, 0.719_74, 0.693_629_3, 2.961_095, 2.769_42, 3.049_618_5, 2.108_805_4, 3.276_226_3, 3.162_735_7, 2.281_681_3, 2.612_784_4,
];
const PIX_MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const PIX_STD: [f32; 3] = [0.229, 0.224, 0.225];

pub struct Files {
    pub dit: PathBuf,
    pub te: PathBuf,
    pub tok: PathBuf,
    pub vae: PathBuf,
    pub audio: Option<PathBuf>,
}

pub fn dir() -> PathBuf {
    crate::runtime::models_dir().join("minimax-h3")
}

pub fn files() -> Option<Files> {
    files_for(None)
}

pub fn files_for(variant: Option<&str>) -> Option<Files> {
    let mut paths = Vec::new();
    for e in std::fs::read_dir(dir()).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            paths.extend(std::fs::read_dir(&p).ok().into_iter().flatten().flatten().map(|e| e.path()));
        } else {
            paths.push(p);
        }
    }
    let (mut dit, mut te, mut tok, mut vae, mut audio) = (None, None, None, None, None);
    for p in paths {
        let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        let folder = p.parent().and_then(|d| d.file_name()).map(|d| d.to_string_lossy().to_lowercase()).unwrap_or_default();
        if n.starts_with("minimax_h3") && n.ends_with(".gguf") {
            let picked = variant.is_some_and(|v| folder.eq_ignore_ascii_case(v));
            if picked || dit.is_none() || (variant.is_none() && folder == "dit") {
                dit = Some(p);
            }
        } else if n.starts_with("qwen3vl") && n.ends_with(".gguf") {
            te = Some(p);
        } else if n == "tokenizer.json" {
            tok = Some(p);
        } else if n.contains("video_vae") && n.ends_with(".safetensors") {
            vae = Some(p);
        } else if n.contains("audio_vae") && n.ends_with(".safetensors") {
            audio = Some(p);
        }
    }
    if te.is_none() && std::env::var("LMX_VID_FAKE_TEXT").is_ok() {
        te = tok.clone();
    }
    Some(Files { dit: dit?, te: te?, tok: tok?, vae: vae?, audio })
}

pub struct Job {
    pub prompt: String,
    pub width: usize,
    pub height: usize,
    pub frames: usize,
    pub seed: u64,
    pub out: PathBuf,
    pub variant: Option<String>,
    pub vram: u64,
}

pub struct Clip {
    pub width: usize,
    pub height: usize,
    pub frames: usize,
    pub fps: f64,
    pub rgb: Vec<u8>,
    pub audio: Option<Vec<f32>>,
    pub seed: u64,
    pub ms: f64,
}

fn stop_at(stage: &str) -> Result<(), String> {
    if std::env::var("LMX_VID_STOP").ok().as_deref() == Some(stage) {
        return Err(format!("stopped at {stage}"));
    }
    Ok(())
}

pub(crate) fn cancelled() -> Result<(), String> {
    if CANCEL.load(Ordering::Relaxed) {
        Err("stopped".into())
    } else {
        Ok(())
    }
}

fn vgpu(index: usize) -> Result<Gpu, String> {
    let mut g = image::open_gpu(index)?;
    g.add_pipeline("vx_rope", gpu::VX_ROPE)?;
    g.add_pipeline("vx_ew", gpu::VX_EW)?;
    g.add_pipeline("vx_attn64", gpu::VX_ATTN64)?;
    Ok(g)
}

#[allow(clippy::too_many_arguments)]
fn vrope(g: &mut Gpu, x: u64, cs: u64, ntok: usize, heads: usize, stride: usize, hstride: usize, pairs: usize) {
    let push = Push::new().addr(x).addr(cs).u32(ntok as u32).u32(heads as u32).u32(stride as u32).u32(hstride as u32).u32(pairs as u32).u32(0);
    let (gx, gy) = image::grid(ntok * heads * pairs, 256);
    g.dispatch2("vx_rope", &push, gx, gy);
}

#[allow(clippy::too_many_arguments)]
fn vew(g: &mut Gpu, op: u32, x: u64, y: u64, a: u64, b: u64, n: usize, dim: usize, alpha: f32) {
    if n == 0 {
        return;
    }
    let push = Push::new().addr(x).addr(y).addr(a).addr(b).u32(n as u32).u32(dim as u32).u32(op).f32(alpha);
    let (gx, gy) = image::grid(n, 256);
    g.dispatch2("vx_ew", &push, gx, gy);
    g.barrier();
}

#[allow(clippy::too_many_arguments)]
fn attn64(g: &mut Gpu, q: u64, k: u64, v: u64, o: u64, n: usize, stride: usize, heads: usize) {
    let push = Push::new().addr(q).addr(k).addr(v).addr(o).u32(n as u32).u32(n as u32).u32(stride as u32).u32(stride as u32).u32(stride as u32).u32(0).u32(0).u32(0).f32(0.125);
    g.dispatch2("vx_attn64", &push, n.div_ceil(64) as u32, heads as u32);
    g.barrier();
}

fn mmt(g: &mut Gpu, w: &GpuWeight, x: u64, y: u64, n: usize, xs: usize, ys: usize) {
    if n > 0 {
        gpu::mm_tiled(g, w, x, y, n, xs, ys, false);
    }
}

pub(crate) fn to_q8(t: u32, rows: usize, cols: usize, rb: usize, data: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    let nb = cols / 32;
    let mut qs = vec![0u8; rows * cols];
    let mut sc = vec![0u8; rows * nb * 4];
    let qp = RawBytes(qs.as_mut_ptr());
    let sp = RawBytes(sc.as_mut_ptr());
    let failed = AtomicBool::new(false);
    let per = 256usize;
    crate::pool::get().run(rows.div_ceil(per), |task| {
        let mut f = vec![0f32; cols];
        for r in task * per..((task + 1) * per).min(rows) {
            if quant::dequantize(t, &data[r * rb..(r + 1) * rb], cols, &mut f).is_err() {
                failed.store(true, Ordering::Relaxed);
                return;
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
    if failed.load(Ordering::Relaxed) {
        return Err("could not read model weights".into());
    }
    Ok((qs, sc))
}

struct RawBytes(*mut u8);
unsafe impl Send for RawBytes {}
unsafe impl Sync for RawBytes {}

impl RawBytes {
    fn put(&self, i: usize, v: u8) {
        unsafe { *self.0.add(i) = v };
    }
}

fn f16_bytes_to_q8(rows: usize, cols: usize, data: &[u8]) -> Result<(Vec<u8>, Vec<u8>), String> {
    to_q8(1, rows, cols, cols * 2, data)
}

pub(crate) struct Slot {
    a: u64,
    b: vk::Buffer,
    cap: u64,
    used: u64,
}

impl Slot {
    pub(crate) fn new(g: &mut Gpu, cap: u64) -> Result<Slot, String> {
        let (a, b) = g.buffer(cap)?;
        Ok(Slot { a, b, cap, used: 0 })
    }

    pub(crate) fn reset(&mut self) {
        self.used = 0;
    }

    fn bytes(&mut self, g: &mut Gpu, data: &[u8]) -> Result<u64, String> {
        let off = (self.used + 255) & !255;
        if off + data.len() as u64 > self.cap {
            return Err("a layer of this model does not fit its place on the graphics card".into());
        }
        g.upload(self.b, off, data)?;
        self.used = off + data.len() as u64;
        Ok(self.a + off)
    }

    pub(crate) fn weight(&mut self, g: &mut Gpu, t: &GT, name: &str) -> Result<GpuWeight, String> {
        let ti = t.info(name)?;
        let (rows, cols, rb) = GT::shape(ti);
        self.data(g, ti.ggml_type, rows, cols, rb, t.data(ti))
    }

    pub(crate) fn data(&mut self, g: &mut Gpu, ty: u32, rows: usize, cols: usize, rb: usize, data: &[u8]) -> Result<GpuWeight, String> {
        let kind = match ty {
            2 => "mv_q40",
            12 => "mv_q4k",
            30 => "mv_bf16",
            0 => "mv_f32",
            ty => {
                let (qs, sc) = to_q8(ty, rows, cols, rb, data)?;
                let qa = self.bytes(g, &qs)?;
                let sa = self.bytes(g, &sc)?;
                return Ok(GpuWeight { kind: "mv_q8", qs: qa, sc: sa, rows, cols });
            }
        };
        let qa = self.bytes(g, data)?;
        Ok(GpuWeight { kind, qs: qa, sc: 0, rows, cols })
    }

    pub(crate) fn q8(&mut self, g: &mut Gpu, rows: usize, cols: usize, qs: &[u8], sc: &[u8]) -> Result<GpuWeight, String> {
        let qa = self.bytes(g, qs)?;
        let sa = self.bytes(g, sc)?;
        Ok(GpuWeight { kind: "mv_q8", qs: qa, sc: sa, rows, cols })
    }

    pub(crate) fn floats(&mut self, g: &mut Gpu, v: &[f32]) -> Result<u64, String> {
        self.bytes(g, as_bytes(v))
    }

    pub(crate) fn small(&mut self, g: &mut Gpu, t: &GT, name: &str) -> Result<Buf, String> {
        let v = t.f32s(name)?;
        Ok(Buf { a: self.floats(g, &v)?, b: self.b, n: v.len() })
    }
}

pub(crate) fn weight_bytes(t: &GT, name: &str) -> u64 {
    t.info(name).map(|ti| {
        let (rows, cols, _) = GT::shape(ti);
        match ti.ggml_type {
            2 | 12 | 30 | 0 => ti.n_bytes,
            _ => (rows * cols + rows * (cols / 32) * 4 + 512) as u64,
        }
    }).unwrap_or(0) + 256
}

fn encode_text(f: &Files, gi: usize, prompt: &str, progress: &mut dyn FnMut(&str, f32)) -> Result<(Vec<f32>, usize), String> {
    let tok = Tokenizer::from_hf_json(&f.tok)?;
    let mut ids = tok.encode(if prompt.trim().is_empty() { " " } else { prompt });
    ids.truncate(MAX_PROMPT_TOKENS);
    let l = ids.len().max(1);
    let t = GT::open(&f.te)?;
    let nl = (0..80).take_while(|i| t.info(&format!("model.layers.{i}.self_attn.q_proj.weight")).is_ok()).count().min(50);
    if nl == 0 {
        return Err("the prompt reader file has no layers".into());
    }
    let nh = t.info("model.layers.0.self_attn.q_proj.weight").map(|ti| GT::shape(ti).0 / 128)?;
    let nkv = t.info("model.layers.0.self_attn.k_proj.weight").map(|ti| GT::shape(ti).0 / 128)?;
    let ff = t.info("model.layers.0.mlp.gate_proj.weight").map(|ti| GT::shape(ti).0)?;
    let qd = nh * 128;
    let kvd = nkv * 128;
    let eps = 1e-6f32;
    let emb = t.info("model.embed_tokens.weight")?;
    let (_, cols, rb) = GT::shape(emb);
    if cols != TXT {
        return Err("the prompt reader file does not match the video model".into());
    }
    let ed = t.data(emb);
    let mut x0 = vec![0f32; l * TXT];
    for (i, &id) in ids.iter().enumerate() {
        let r = id as usize;
        quant::dequantize(emb.ggml_type, &ed[r * rb..(r + 1) * rb], cols, &mut x0[i * TXT..(i + 1) * TXT])?;
    }
    let mut g = vgpu(gi)?;
    let names = ["self_attn.q_proj", "self_attn.k_proj", "self_attn.v_proj", "self_attn.o_proj", "mlp.gate_proj", "mlp.up_proj", "mlp.down_proj"];
    let cap = (0..nl).map(|i| names.iter().map(|n| weight_bytes(&t, &format!("model.layers.{i}.{n}.weight"))).sum::<u64>()).max().unwrap_or(0) + (8 << 20);
    let mut slot = Slot::new(&mut g, cap)?;
    let x = Buf::new(&mut g, l * TXT)?;
    x.put(&mut g, &x0)?;
    let hb = Buf::new(&mut g, l * TXT)?;
    let q = Buf::new(&mut g, l * qd)?;
    let k = Buf::new(&mut g, l * kvd)?;
    let v = Buf::new(&mut g, l * kvd)?;
    let o = Buf::new(&mut g, l * qd)?;
    let tb = Buf::new(&mut g, l * TXT)?;
    let gb = Buf::new(&mut g, l * 2 * ff)?;
    let ab = Buf::new(&mut g, l * ff)?;
    let mut cs = Vec::with_capacity(l * 128);
    for pos in 0..l {
        for i in 0..64 {
            let ang = pos as f64 * (5_000_000f64).powf(-2.0 * i as f64 / 128.0);
            cs.push(ang.cos() as f32);
            cs.push(ang.sin() as f32);
        }
    }
    let csb = Buf::new(&mut g, cs.len())?;
    csb.put(&mut g, &cs)?;
    for i in 0..nl {
        cancelled()?;
        slot.reset();
        let p = |s: &str| format!("model.layers.{i}.{s}.weight");
        let wq = slot.weight(&mut g, &t, &p("self_attn.q_proj"))?;
        let wk = slot.weight(&mut g, &t, &p("self_attn.k_proj"))?;
        let wv = slot.weight(&mut g, &t, &p("self_attn.v_proj"))?;
        let wo = slot.weight(&mut g, &t, &p("self_attn.o_proj"))?;
        let wg = slot.weight(&mut g, &t, &p("mlp.gate_proj"))?;
        let wu = slot.weight(&mut g, &t, &p("mlp.up_proj"))?;
        let wd = slot.weight(&mut g, &t, &p("mlp.down_proj"))?;
        let an = slot.floats(&mut g, &t.f32s(&p("input_layernorm"))?)?;
        let fnm = slot.floats(&mut g, &t.f32s(&p("post_attention_layernorm"))?)?;
        let qn = slot.floats(&mut g, &t.f32s(&p("self_attn.q_norm"))?)?;
        let kn = slot.floats(&mut g, &t.f32s(&p("self_attn.k_norm"))?)?;
        image::norm(&mut g, x.a, hb.a, Some(an), None, l, TXT, TXT, TXT, 0, false, eps);
        mmt(&mut g, &wq, hb.a, q.a, l, TXT, qd);
        mmt(&mut g, &wk, hb.a, k.a, l, TXT, kvd);
        mmt(&mut g, &wv, hb.a, v.a, l, TXT, kvd);
        g.barrier();
        image::norm(&mut g, q.a, q.a, Some(qn), None, l * nh, 128, 128, 128, 0, false, eps);
        image::norm(&mut g, k.a, k.a, Some(kn), None, l * nkv, 128, 128, 128, 0, false, eps);
        vrope(&mut g, q.a, csb.a, l, nh, qd, 128, 64);
        vrope(&mut g, k.a, csb.a, l, nkv, kvd, 128, 64);
        g.barrier();
        image::attn(&mut g, q.a, k.a, v.a, o.a, l, l, qd, kvd, qd, nh, nh / nkv, true);
        mmt(&mut g, &wo, o.a, tb.a, l, qd, TXT);
        g.barrier();
        image::ew(&mut g, 2, x.a, tb.a, 0, l * TXT, TXT, 1.0);
        image::norm(&mut g, x.a, hb.a, Some(fnm), None, l, TXT, TXT, TXT, 0, false, eps);
        mmt(&mut g, &wg, hb.a, gb.a, l, TXT, ff);
        mmt(&mut g, &wu, hb.a, ab.a, l, TXT, ff);
        g.barrier();
        image::ew(&mut g, 8, gb.a, gb.a, ab.a, l * ff, ff, 1.0);
        mmt(&mut g, &wd, gb.a, tb.a, l, ff, TXT);
        g.barrier();
        image::ew(&mut g, 2, x.a, tb.a, 0, l * TXT, TXT, 1.0);
        g.submit_wait()?;
        progress("text", (i + 1) as f32 / nl as f32);
    }
    let out = g.download_f32(x.b, 0, l * TXT)?;
    if image::debug_on() {
        image::stats_of("te out", &out);
    }
    Ok((out, l))
}

struct Mods {
    blocks: Vec<f32>,
    finals: Vec<f32>,
}

fn pace_of(file: &Path) -> (usize, f64, bool) {
    let n = file.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let told = n.find("step").and_then(|i| n[..i].trim_end_matches(['-', '_', ' ']).rsplit(|c: char| !c.is_ascii_digit()).next().and_then(|d| d.parse::<usize>().ok())).filter(|s| (1..=60).contains(s));
    if told.is_some() || ["turbo", "lightning", "distill", "dmd", "hyper", "lcm"].iter().any(|w| n.contains(w)) {
        (told.unwrap_or(4), 6.0, true)
    } else {
        (8, 12.0, false)
    }
}

fn sigmas(shift: f64, steps: usize) -> Vec<f32> {
    (0..=steps)
        .map(|i| {
            let q = (steps - i) as f64 / steps as f64;
            (shift * q / (1.0 + (shift - 1.0) * q)) as f32
        })
        .collect()
}

fn table_row(table: &[f32], t: f32) -> [f32; 8] {
    let pos = t.clamp(0.0, 1.0) as f64 * 1024.0;
    let i0 = (pos.floor() as usize).min(1023);
    let fr = (pos - i0 as f64) as f32;
    let mut r = [0f32; 8];
    for (c, v) in r.iter_mut().enumerate() {
        *v = table[i0 * 8 + c] * (1.0 - fr) + table[(i0 + 1) * 8 + c] * fr;
    }
    r
}

fn affine8(w: &[f32], b: &[f32], x: &[f32; 8], lo: usize, hi: usize, out: &mut Vec<f32>) {
    for r in lo..hi {
        let row = &w[r * 8..r * 8 + 8];
        out.push(b[r] + row.iter().zip(x).map(|(a, c)| a * c).sum::<f32>());
    }
}

fn build_mods(t: &GT, nblk: usize, vs: &[f32], asg: &[f32]) -> Result<Mods, String> {
    let table = t.f32s("adaln_t_table")?;
    if table.len() < 1025 * 8 {
        return Err("the video model file has an unexpected timestep table".into());
    }
    let seg = 6 * HID;
    let steps = vs.len() - 1;
    let mut blocks = Vec::with_capacity(steps * nblk * 3 * seg);
    let mut per_block = Vec::with_capacity(nblk);
    for b in 0..nblk {
        let w = t.f32s(&format!("blocks.{b}.adaln_proj.linear.weight"))?;
        let bias = t.f32s(&format!("blocks.{b}.adaln_proj.linear.bias"))?;
        if w.len() != 3 * seg * 8 || bias.len() != 3 * seg {
            return Err("the video model file has an unexpected block layout".into());
        }
        per_block.push((w, bias));
    }
    for s in 0..steps {
        let rv = table_row(&table, 1.0 - vs[s]);
        let ra = table_row(&table, 1.0 - asg[s]);
        for (w, bias) in &per_block {
            affine8(w, bias, &rv, 0, 2 * seg, &mut blocks);
            affine8(w, bias, &ra, 2 * seg, 3 * seg, &mut blocks);
        }
    }
    let fw = t.f32s("final_layer.adaln_proj.linear.weight")?;
    let fb = t.f32s("final_layer.adaln_proj.linear.bias")?;
    let mut finals = Vec::with_capacity(steps * 4 * HID);
    for s in 0..steps {
        affine8(&fw, &fb, &table_row(&table, 1.0 - vs[s]), 0, 2 * HID, &mut finals);
        affine8(&fw, &fb, &table_row(&table, 1.0 - asg[s]), 0, 2 * HID, &mut finals);
    }
    Ok(Mods { blocks, finals })
}

fn pidx(c: usize, ph: usize, pw: usize) -> usize {
    static MODE: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    match *MODE.get_or_init(|| std::env::var("LMX_VID_PATCH").ok().and_then(|v| v.parse().ok()).unwrap_or(0)) {
        1 => c * 4 + pw * 2 + ph,
        2 => (ph * 2 + pw) * 24 + c,
        3 => (pw * 2 + ph) * 24 + c,
        _ => c * 4 + ph * 2 + pw,
    }
}

fn uidx(c: usize, pt: usize, ph: usize, pw: usize) -> usize {
    static MODE: std::sync::OnceLock<u32> = std::sync::OnceLock::new();
    match *MODE.get_or_init(|| std::env::var("LMX_VID_UNPATCH").ok().and_then(|v| v.parse().ok()).unwrap_or(0)) {
        1 => ((c * 4 + pt) * 16 + pw) * 16 + ph,
        2 => ((pt * 16 + ph) * 16 + pw) * 3 + c,
        3 => ((pt * 3 + c) * 16 + ph) * 16 + pw,
        _ => ((c * 4 + pt) * 16 + ph) * 16 + pw,
    }
}

struct Shape {
    t: usize,
    hl: usize,
    wl: usize,
    ta: usize,
    frames: usize,
}

impl Shape {
    fn vid(&self) -> usize {
        self.t * (self.hl / 2) * (self.wl / 2)
    }
}

fn positions(n_txt: usize, s: &Shape) -> Vec<[f64; 3]> {
    let mut pos = Vec::with_capacity(n_txt + 2 * s.ta + s.vid());
    for i in 0..n_txt {
        pos.push([i as f64, 0.0, 0.0]);
    }
    let cursor = n_txt as f64;
    let sq = ((s.hl * s.wl) as f64).sqrt();
    let coord = |d: usize, i: usize| {
        let nn = (d / 2) as f64;
        let r = d as f64 / sq;
        32.0 * ((1.0 - r) / 2.0 + i as f64 * r / nn)
    };
    let (wlow, whigh) = (coord(s.wl, 0), coord(s.wl, s.wl / 2 - 1));
    for ch in 0..2 {
        for j in 0..s.ta {
            pos.push([cursor + j as f64, 0.0, if ch == 0 { wlow } else { whigh }]);
        }
    }
    let mut acc = 0usize;
    for k in 0..s.t {
        let tk = cursor + 5.0 / 3.0 * acc as f64;
        acc += FPT[k % 5];
        for y in 0..s.hl / 2 {
            for x in 0..s.wl / 2 {
                pos.push([tk, coord(s.hl, y), coord(s.wl, x)]);
            }
        }
    }
    pos
}

fn dit_rope(pos: &[[f64; 3]], inv: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(pos.len() * 96);
    for p in pos {
        for a in 0..3 {
            for &f in inv.iter().take(16) {
                let ang = p[a] * f as f64;
                out.push(ang.cos() as f32);
                out.push(ang.sin() as f32);
            }
        }
    }
    out
}

struct Blk {
    q: GpuWeight,
    k: GpuWeight,
    v: GpuWeight,
    o: GpuWeight,
    fc1: GpuWeight,
    fc2: GpuWeight,
}

type Made = (Vec<u8>, Vec<u8>, usize, usize);

struct Store {
    made: std::collections::HashMap<String, Made>,
    room: u64,
}

impl Store {
    fn new() -> Store {
        Store { made: Default::default(), room: crate::os::memory_status().map(|m| m.avail.saturating_sub(4 << 30)).unwrap_or(0) }
    }

    fn weight(&mut self, g: &mut Gpu, slot: &mut Slot, t: &GT, name: &str, keep: bool) -> Result<GpuWeight, String> {
        let ti = t.info(name)?;
        let (rows, cols, rb) = GT::shape(ti);
        if matches!(ti.ggml_type, 2 | 12 | 30 | 0) {
            return slot.weight(g, t, name);
        }
        if let Some(m) = self.made.get(name) {
            return slot.q8(g, m.2, m.3, &m.0, &m.1);
        }
        let data = t.data(ti);
        let (q, s) = to_q8(ti.ggml_type, rows, cols, rb, data)?;
        let m: Made = (q, s, rows, cols);
        crate::os::release(&[data]);
        let w = slot.q8(g, rows, cols, &m.0, &m.1)?;
        let size = (m.0.len() + m.1.len()) as u64;
        if keep && size < self.room {
            self.room -= size;
            self.made.insert(name.to_string(), m);
        }
        Ok(w)
    }
}

fn split_qkv(qkv: GpuWeight) -> (GpuWeight, GpuWeight, GpuWeight) {
    if qkv.kind == "mv_q8" {
        let part = |i: u64| GpuWeight { kind: qkv.kind, qs: qkv.qs + i * (QKV * qkv.cols) as u64, sc: qkv.sc + i * (QKV * (qkv.cols / 32) * 4) as u64, rows: QKV, cols: qkv.cols };
        return (part(0), part(1), part(2));
    }
    let (_, blk, bsz) = match qkv.kind {
        "mv_q40" => ("q40", 32usize, 18usize),
        "mv_q4k" => ("q4k", 256, 144),
        "mv_bf16" => ("bf16", 1, 2),
        _ => ("f32", 1, 4),
    };
    let rb = (qkv.cols / blk * bsz) as u64;
    let part = |i: u64| GpuWeight { kind: qkv.kind, qs: qkv.qs + i * QKV as u64 * rb, sc: 0, rows: QKV, cols: qkv.cols };
    (part(0), part(1), part(2))
}

fn load_block(g: &mut Gpu, slot: &mut Slot, t: &GT, store: &mut Store, pre: &str, keep: bool) -> Result<Blk, String> {
    let mut get = |n: &str| store.weight(g, slot, t, &format!("{pre}.{n}.weight"), keep);
    let (q, k, v) = split_qkv(get("attn.qkv_proj")?);
    Ok(Blk { q, k, v, o: get("attn.out_proj")?, fc1: get("mlp.fc1")?, fc2: get("mlp.fc2")? })
}

fn block_bytes(t: &GT, pre: &str) -> u64 {
    ["attn.qkv_proj", "attn.out_proj", "mlp.fc1", "mlp.fc2"].iter().map(|n| weight_bytes(t, &format!("{pre}.{n}.weight"))).sum::<u64>() + 4096
}

struct Act {
    x: Buf,
    h: Buf,
    q: Buf,
    k: Buf,
    v: Buf,
    o: Buf,
    tb: Buf,
    f1: Buf,
    f2: Buf,
    chunk: usize,
}

#[allow(clippy::too_many_arguments)]
fn run_block(g: &mut Gpu, a: &Act, b: &Blk, norms: (u64, u64, u64, u64), cs: Option<u64>, n: usize, ranges: &[(usize, usize, u64)], eps: f32) {
    let (n1, n2, qn, kn) = norms;
    image::norm(g, a.x.a, a.h.a, Some(n1), None, n, HID, HID, HID, 0, false, eps);
    for &(r0, cnt, m) in ranges {
        vew(g, 0, a.h.at(r0 * HID), 0, m + (HID * 4) as u64, m, cnt * HID, HID, 1.0);
    }
    mmt(g, &b.q, a.h.a, a.q.a, n, HID, QKV);
    mmt(g, &b.k, a.h.a, a.k.a, n, HID, QKV);
    mmt(g, &b.v, a.h.a, a.v.a, n, HID, QKV);
    g.barrier();
    image::norm(g, a.q.a, a.q.a, Some(qn), None, n * HEADS, 128, 128, 128, 0, false, eps);
    image::norm(g, a.k.a, a.k.a, Some(kn), None, n * HEADS, 128, 128, 128, 0, false, eps);
    if let Some(cs) = cs {
        vrope(g, a.q.a, cs, n, HEADS, QKV, 128, 48);
        vrope(g, a.k.a, cs, n, HEADS, QKV, 128, 48);
        g.barrier();
    }
    image::attn(g, a.q.a, a.k.a, a.v.a, a.o.a, n, n, QKV, QKV, QKV, HEADS, 1, false);
    mmt(g, &b.o, a.o.a, a.tb.a, n, QKV, HID);
    g.barrier();
    if ranges.is_empty() {
        image::ew(g, 2, a.x.a, a.tb.a, 0, n * HID, HID, 1.0);
    }
    for &(r0, cnt, m) in ranges {
        vew(g, 1, a.x.at(r0 * HID), a.tb.at(r0 * HID), m + (2 * HID * 4) as u64, 0, cnt * HID, HID, 1.0);
    }
    image::norm(g, a.x.a, a.h.a, Some(n2), None, n, HID, HID, HID, 0, false, eps);
    for &(r0, cnt, m) in ranges {
        vew(g, 0, a.h.at(r0 * HID), 0, m + (4 * HID * 4) as u64, m + (3 * HID * 4) as u64, cnt * HID, HID, 1.0);
    }
    let mut t0 = 0;
    while t0 < n {
        let c = (n - t0).min(a.chunk);
        mmt(g, &b.fc1, a.h.at(t0 * HID), a.f1.a, c, HID, 2 * FF);
        g.barrier();
        image::ew(g, 0, a.f1.a, a.f2.a, 0, c * FF, FF, 1.0);
        mmt(g, &b.fc2, a.f2.a, a.tb.at(t0 * HID), c, FF, HID);
        g.barrier();
        t0 += c;
    }
    if ranges.is_empty() {
        image::ew(g, 2, a.x.a, a.tb.a, 0, n * HID, HID, 1.0);
    }
    for &(r0, cnt, m) in ranges {
        vew(g, 1, a.x.at(r0 * HID), a.tb.at(r0 * HID), m + (5 * HID * 4) as u64, 0, cnt * HID, HID, 1.0);
    }
}

#[allow(clippy::too_many_arguments)]
fn denoise(f: &Files, gi: usize, vram: u64, text: &[f32], n_txt: usize, s: &Shape, seed: u64, progress: &mut dyn FnMut(&str, f32)) -> Result<(Vec<f32>, Vec<f32>), String> {
    let t = GT::open(&f.dit)?;
    let nblk = (0..80).take_while(|i| t.info(&format!("blocks.{i}.attn.qkv_proj.weight")).is_ok()).count();
    if nblk == 0 {
        return Err("the video model file has no transformer blocks".into());
    }
    let (steps, shift, few) = pace_of(&f.dit);
    let (vs, asg) = (sigmas(shift, steps), sigmas(ASHIFT, steps));
    crate::ipc::log("info", format!("video: {steps} steps, shift {shift}"));
    stop_at("open")?;
    let mods = build_mods(&t, nblk, &vs, &asg)?;
    stop_at("mods")?;
    let inv = t.f32s("rope.inv_freq")?;
    cancelled()?;
    let n_aud = 2 * s.ta;
    let n_vid = s.vid();
    let n = n_txt + n_aud + n_vid;
    let pos = positions(n_txt, s);
    let mut g = vgpu(gi)?;
    stop_at("gpu")?;
    let eps = 1e-5f32;
    let chunk = 2048usize.min(n);
    let act = Act {
        x: Buf::new(&mut g, n * HID)?,
        h: Buf::new(&mut g, n * HID)?,
        q: Buf::new(&mut g, n * QKV)?,
        k: Buf::new(&mut g, n * QKV)?,
        v: Buf::new(&mut g, n * QKV)?,
        o: Buf::new(&mut g, n * QKV)?,
        tb: Buf::new(&mut g, n * HID)?,
        f1: Buf::new(&mut g, chunk * 2 * FF)?,
        f2: Buf::new(&mut g, chunk * FF)?,
        chunk,
    };
    let modb = Buf::new(&mut g, mods.blocks.len())?;
    modb.put(&mut g, &mods.blocks)?;
    let finb = Buf::new(&mut g, mods.finals.len())?;
    finb.put(&mut g, &mods.finals)?;
    let cs = Buf::new(&mut g, n * 96)?;
    cs.put(&mut g, &dit_rope(&pos, &inv))?;
    stop_at("alloc")?;
    let mut small = Slot::new(&mut g, 160 << 20)?;
    let mut norms = Vec::with_capacity(nblk);
    for b in 0..nblk {
        let p = |x: &str| format!("blocks.{b}.{x}.weight");
        norms.push((small.floats(&mut g, &t.f32s(&p("norm1"))?)?, small.floats(&mut g, &t.f32s(&p("norm2"))?)?, small.floats(&mut g, &t.f32s(&p("attn.q_norm"))?)?, small.floats(&mut g, &t.f32s(&p("attn.k_norm"))?)?));
    }
    let hp = std::env::temp_dir().join("LocalMaxxer").join("h3-heads.gguf");
    if let Some(d) = hp.parent() {
      let _ = std::fs::create_dir_all(d);
    }
    let heads = std::fs::write(&hp, include_bytes!("../assets/h3-heads.gguf")).ok().and_then(|_| GT::open(&hp).ok());
    let hd = heads.as_ref().filter(|_| few).unwrap_or(&t);
    let cond = small.weight(&mut g, &t, "condition_proj.weight")?;
    let cond_b = small.floats(&mut g, &t.f32s("condition_proj.bias")?)?;
    let vin = small.weight(&mut g, hd, "video_patch_proj.weight")?;
    let vin_b = small.floats(&mut g, &t.f32s("video_patch_proj.bias")?)?;
    let ain = small.weight(&mut g, hd, "audio_patch_proj.weight")?;
    let ain_b = small.floats(&mut g, &t.f32s("audio_patch_proj.bias")?)?;
    let vout = small.weight(&mut g, hd, "final_layer.video_out.weight")?;
    let vout_b = small.floats(&mut g, &t.f32s("final_layer.video_out.bias")?)?;
    let aout = small.weight(&mut g, hd, "final_layer.audio_out.weight")?;
    let aout_b = small.floats(&mut g, &t.f32s("final_layer.audio_out.bias")?)?;
    let fnorm = small.floats(&mut g, &t.f32s("final_layer.norm.weight")?)?;
    let rnorm = small.floats(&mut g, &t.f32s("token_refiner.final_norm.weight")?)?;
    let txt_ref = Buf::new(&mut g, n_txt * HID)?;
    let mut store = Store::new();
    {
        let tin = Buf::new(&mut g, n_txt * TXT)?;
        tin.put(&mut g, text)?;
        mmt(&mut g, &cond, tin.a, act.x.a, n_txt, TXT, HID);
        g.barrier();
        vew(&mut g, 3, act.x.a, 0, cond_b, 0, n_txt * HID, HID, 1.0);
        let rcap = block_bytes(&t, "token_refiner.blocks.0") + (1 << 20);
        let mut rslot = Slot::new(&mut g, rcap)?;
        for r in 0..2 {
            cancelled()?;
            rslot.reset();
            let pre = format!("token_refiner.blocks.{r}");
            let rb = load_block(&mut g, &mut rslot, &t, &mut store, &pre, false)?;
            let rn = (
                small.floats(&mut g, &t.f32s(&format!("{pre}.norm1.weight"))?)?,
                small.floats(&mut g, &t.f32s(&format!("{pre}.norm2.weight"))?)?,
                small.floats(&mut g, &t.f32s(&format!("{pre}.attn.q_norm.weight"))?)?,
                small.floats(&mut g, &t.f32s(&format!("{pre}.attn.k_norm.weight"))?)?,
            );
            run_block(&mut g, &act, &rb, rn, None, n_txt, &[], eps);
            g.submit_wait()?;
        }
        image::norm(&mut g, act.x.a, txt_ref.a, Some(rnorm), None, n_txt, HID, HID, HID, 0, false, eps);
        g.submit_wait()?;
        image::dbg(&mut g, &txt_ref, 0, n_txt * HID, "refined text");
    }
    stop_at("refine")?;
    let vin_rows = Buf::new(&mut g, n_vid * 96)?;
    let ain_rows = Buf::new(&mut g, n_aud.max(1) * 32)?;
    let vres = Buf::new(&mut g, n_vid * 96)?;
    let ares = Buf::new(&mut g, n_aud.max(1) * 32)?;
    let bb = block_bytes(&t, "blocks.0");
    let act_bytes = ((n * HID * 3 + n * QKV * 4 + chunk * 3 * FF) * 4) as u64;
    let fixed = act_bytes + (mods.blocks.len() * 4) as u64 + (n * 96 * 4) as u64 + (1200 << 20);
    let free = vram.saturating_sub(fixed).saturating_sub(bb);
    let resident = if std::env::var("LMX_VID_STREAM_ALL").is_ok() { 0 } else { ((free / bb) as usize).min(nblk) };
    let mut stream = Slot::new(&mut g, bb)?;
    let mut slots: Vec<Option<(Slot, Blk)>> = Vec::with_capacity(nblk);
    for b in 0..nblk {
        if b < resident {
            cancelled()?;
            let loaded = Slot::new(&mut g, bb).and_then(|mut sl| load_block(&mut g, &mut sl, &t, &mut store, &format!("blocks.{b}"), false).map(|blk| (sl, blk)));
            match loaded {
                Ok(p) => slots.push(Some(p)),
                Err(_) => {
                    while slots.len() < nblk {
                        slots.push(None);
                    }
                    break;
                }
            }
            progress("load", (b + 1) as f32 / resident.max(1) as f32);
        } else {
            slots.push(None);
        }
    }
    slots.resize_with(nblk, || None);
    if image::debug_on() {
        eprintln!("[video] tokens {n} (text {n_txt}, audio {n_aud}, video {n_vid}), blocks {nblk}, resident {}", slots.iter().filter(|s| s.is_some()).count());
    }
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let (hp, wp) = (s.hl / 2, s.wl / 2);
    let mut vlat: Vec<f32> = (0..24 * s.t * s.hl * s.wl).map(|_| rng.normal()).collect();
    let mut alat: Vec<f32> = (0..32 * 2 * s.ta).map(|_| rng.normal()).collect();

    let plane = s.hl * s.wl;
    let seg = (6 * HID * 4) as u64;
    for step in 0..steps {
        cancelled()?;
        let mut vrows = vec![0f32; n_vid * 96];
        for tt in 0..s.t {
            for y in 0..hp {
                for x in 0..wp {
                    let r = (tt * hp + y) * wp + x;
                    for c in 0..24 {
                        for ph in 0..2 {
                            for pw in 0..2 {
                                vrows[r * 96 + pidx(c, ph, pw)] = vlat[c * s.t * plane + tt * plane + (2 * y + ph) * s.wl + 2 * x + pw];
                            }
                        }
                    }
                }
            }
        }
        let mut arows = vec![0f32; n_aud * 32];
        for ch in 0..2 {
            for j in 0..s.ta {
                for c in 0..32 {
                    arows[(ch * s.ta + j) * 32 + c] = alat[(c * 2 + ch) * s.ta + j];
                }
            }
        }
        vin_rows.put(&mut g, &vrows)?;
        if n_aud > 0 {
            ain_rows.put(&mut g, &arows)?;
        }
        g.copy(txt_ref.b, 0, act.x.b, 0, (n_txt * HID * 4) as u64);
        mmt(&mut g, &ain, ain_rows.a, act.x.at(n_txt * HID), n_aud, 32, HID);
        mmt(&mut g, &vin, vin_rows.a, act.x.at((n_txt + n_aud) * HID), n_vid, 96, HID);
        g.barrier();
        vew(&mut g, 3, act.x.at(n_txt * HID), 0, ain_b, 0, n_aud * HID, HID, 1.0);
        vew(&mut g, 3, act.x.at((n_txt + n_aud) * HID), 0, vin_b, 0, n_vid * HID, HID, 1.0);
        for b in 0..nblk {
            let base = modb.a + ((step * nblk + b) as u64) * 3 * seg;
            let ranges = [(0usize, n_txt, base + seg), (n_txt, n_aud, base + 2 * seg), (n_txt + n_aud, n_vid, base)];
            let blk_ref;
            let streamed;
            if let Some((_, blk)) = &slots[b] {
                blk_ref = blk;
            } else {
                stream.reset();
                streamed = load_block(&mut g, &mut stream, &t, &mut store, &format!("blocks.{b}"), true)?;
                blk_ref = &streamed;
            }
            run_block(&mut g, &act, blk_ref, norms[b], Some(cs.a), n, &ranges, eps);
            g.submit_wait()?;
            if step == 0 && (b == 0 || b + 1 == nblk) {
                image::dbg(&mut g, &act.x, 0, n * HID, &format!("x after block {b}"));
            }
            cancelled()?;
            progress("denoise", (step as f32 + (b + 1) as f32 / nblk as f32) / steps as f32);
        }
        image::norm(&mut g, act.x.a, act.h.a, Some(fnorm), None, n, HID, HID, HID, 0, false, eps);
        let fv = finb.a + ((step * 4 * HID) * 4) as u64;
        let fa = fv + (2 * HID * 4) as u64;
        vew(&mut g, 0, act.h.at(n_txt * HID), 0, fa + (HID * 4) as u64, fa, n_aud * HID, HID, 1.0);
        vew(&mut g, 0, act.h.at((n_txt + n_aud) * HID), 0, fv + (HID * 4) as u64, fv, n_vid * HID, HID, 1.0);
        mmt(&mut g, &vout, act.h.at((n_txt + n_aud) * HID), vres.a, n_vid, HID, 96);
        mmt(&mut g, &aout, act.h.at(n_txt * HID), ares.a, n_aud, HID, 32);
        g.barrier();
        vew(&mut g, 3, vres.a, 0, vout_b, 0, n_vid * 96, 96, 1.0);
        vew(&mut g, 3, ares.a, 0, aout_b, 0, n_aud * 32, 32, 1.0);
        g.submit_wait()?;
        let vr = g.download_f32(vres.b, 0, n_vid * 96)?;
        if vr.iter().any(|x| !x.is_finite()) {
            return Err("model-damaged:minimax-h3".into());
        }
        let ar = if n_aud > 0 { g.download_f32(ares.b, 0, n_aud * 32)? } else { Vec::new() };
        if image::debug_on() {
            image::stats_of(&format!("video v step {step}"), &vr);
            image::stats_of(&format!("audio v step {step}"), &ar);
        }
        let dv = vs[step] - vs[step + 1];
        let da = asg[step] - asg[step + 1];
        for tt in 0..s.t {
            for y in 0..hp {
                for x in 0..wp {
                    let r = (tt * hp + y) * wp + x;
                    for c in 0..24 {
                        for ph in 0..2 {
                            for pw in 0..2 {
                                vlat[c * s.t * plane + tt * plane + (2 * y + ph) * s.wl + 2 * x + pw] += dv * vr[r * 96 + pidx(c, ph, pw)];
                            }
                        }
                    }
                }
            }
        }
        for ch in 0..2 {
            for j in 0..s.ta {
                for c in 0..32 {
                    alat[(c * 2 + ch) * s.ta + j] += da * ar[(ch * s.ta + j) * 32 + c];
                }
            }
        }
    }
    if image::debug_on() {
        image::stats_of("video latent", &vlat);
        image::stats_of("audio latent", &alat);
    }
    Ok((vlat, alat))
}

struct VaeBlock {
    qkv: GpuWeight,
    qkv_b: u64,
    out: GpuWeight,
    out_b: u64,
    w1: GpuWeight,
    w1_b: u64,
    w2: GpuWeight,
    w2_b: u64,
    n1: u64,
    n2: u64,
    s1: u64,
    s2: u64,
}

fn st_f32(st: &St, name: &str) -> Result<Vec<f32>, String> {
    st.f32s(name)
}

fn st_linear(g: &mut Gpu, slot: &mut Slot, st: &St, name: &str) -> Result<(GpuWeight, u64), String> {
    let (raw, shape, dtype) = st.raw(&format!("{name}.weight"))?;
    if shape.len() < 2 {
        return Err(format!("decoder weight {name} has an unexpected shape"));
    }
    let rows = shape[0];
    let cols: usize = shape[1..].iter().product();
    let (qs, sc, cols) = if cols % 32 != 0 {
        let f = st.f32s(&format!("{name}.weight"))?;
        let pc = cols.div_ceil(32) * 32;
        let mut padded = vec![0f32; rows * pc];
        for r in 0..rows {
            padded[r * pc..r * pc + cols].copy_from_slice(&f[r * cols..(r + 1) * cols]);
        }
        let (qs, sc) = to_q8(0, rows, pc, pc * 4, as_bytes(&padded))?;
        (qs, sc, pc)
    } else {
        let (qs, sc) = match dtype {
            "F16" => f16_bytes_to_q8(rows, cols, raw)?,
            "BF16" => to_q8(30, rows, cols, cols * 2, raw)?,
            "F32" => to_q8(0, rows, cols, cols * 4, raw)?,
            other => return Err(format!("decoder weight {name} has unsupported type {other}")),
        };
        (qs, sc, cols)
    };
    let w = slot.q8(g, rows, cols, &qs, &sc)?;
    let b = match st.f32s(&format!("{name}.bias")) {
        Ok(v) => slot.floats(g, &v)?,
        Err(_) => slot.floats(g, &vec![0f32; rows])?,
    };
    Ok((w, b))
}

pub(crate) fn tiles(d: usize, size: usize, min_ov: usize) -> Vec<usize> {
    if d <= size {
        return vec![0];
    }
    let n = (d - size).div_ceil(size - min_ov) + 1;
    (0..n).map(|i| ((i * (d - size)) as f64 / (n - 1) as f64).round() as usize).collect()
}

pub(crate) fn ramp(starts: &[usize], i: usize, size: usize, d: usize) -> Vec<f32> {
    let s = starts[i];
    let len = size.min(d);
    let px = len * 16;
    let lp = if i > 0 { (starts[i - 1] + len).saturating_sub(s) * 16 } else { 0 };
    let rp = if i + 1 < starts.len() { (s + len).saturating_sub(starts[i + 1]) * 16 } else { 0 };
    (0..px)
        .map(|p| {
            let mut w = 1.0f32;
            if lp > 0 && p < lp {
                w = (p as f32 + 0.5) / lp as f32;
            }
            if rp > 0 && p >= px - rp {
                w = w.min(((px - p) as f32 - 0.5) / rp as f32);
            }
            w
        })
        .collect()
}

fn vae_rope(tl: usize, th: usize, tw: usize, extra: usize) -> Vec<f32> {
    let inv: Vec<f64> = (0..8).map(|k| 100f64.powf(-(k as f64) / 8.0)).collect();
    let tau = std::f64::consts::TAU;
    let mut out = Vec::with_capacity((tl * th * tw + extra) * 48);
    for t in 0..tl {
        for y in 0..th {
            for x in 0..tw {
                let c = [(t as f64 + 0.5) / tl as f64 * 2.0 - 1.0, (y as f64 + 0.5) / th as f64 * 2.0 - 1.0, (x as f64 + 0.5) / tw as f64 * 2.0 - 1.0];
                for a in 0..3 {
                    for f in &inv {
                        let ang = tau * c[a] * f;
                        out.push(ang.cos() as f32);
                        out.push(ang.sin() as f32);
                    }
                }
            }
        }
    }
    for _ in 0..extra * 24 {
        out.push(1.0);
        out.push(0.0);
    }
    out
}

fn decode(f: &Files, gi: usize, lat: &[f32], s: &Shape, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<u8>, String> {
    let st = St::open(&f.vae)?;
    let pre = st.t.keys().find_map(|k| k.strip_suffix("decoder.proj_out.weight").map(str::to_string)).ok_or("the video decoder file is missing its output layer")?;
    let nb = (0..80).take_while(|i| st.t.contains_key(&format!("{pre}decoder.transformer_blocks.{i}.attn.to_qkv.weight"))).count();
    if nb == 0 {
        return Err("the video decoder file has no blocks".into());
    }
    let mut g = vgpu(gi)?;
    let bsz: u64 = {
        let one = |n: &str| st.raw(&format!("{pre}decoder.transformer_blocks.0.{n}.weight")).map(|(_, sh, _)| sh.iter().product::<usize>()).unwrap_or(0);
        let p = one("attn.to_qkv") + one("attn.to_out") + one("ff.w1") + one("ff.w2");
        (p + p / 8 + 64 * 2048 * 4) as u64
    };
    let mut wslot = Slot::new(&mut g, bsz * nb as u64 + (64 << 20))?;
    let mut blocks = Vec::with_capacity(nb);
    for i in 0..nb {
        cancelled()?;
        let p = format!("{pre}decoder.transformer_blocks.{i}");
        let (qkv, qkv_b) = st_linear(&mut g, &mut wslot, &st, &format!("{p}.attn.to_qkv"))?;
        let (out, out_b) = st_linear(&mut g, &mut wslot, &st, &format!("{p}.attn.to_out"))?;
        let (w1, w1_b) = st_linear(&mut g, &mut wslot, &st, &format!("{p}.ff.w1"))?;
        let (w2, w2_b) = st_linear(&mut g, &mut wslot, &st, &format!("{p}.ff.w2"))?;
        let n1 = wslot.floats(&mut g, &st_f32(&st, &format!("{p}.norm1.weight"))?)?;
        let n2 = wslot.floats(&mut g, &st_f32(&st, &format!("{p}.norm2.weight"))?)?;
        let s1 = wslot.floats(&mut g, &st_f32(&st, &format!("{p}.scale1"))?)?;
        let s2 = wslot.floats(&mut g, &st_f32(&st, &format!("{p}.scale2"))?)?;
        blocks.push(VaeBlock { qkv, qkv_b, out, out_b, w1, w1_b, w2, w2_b, n1, n2, s1, s2 });
        progress("decode", 0.15 * (i + 1) as f32 / nb as f32);
    }
    let dim = blocks[0].out.rows;
    let heads = dim / 64;
    let ffd = blocks[0].w2.cols;
    let (emb, emb_b) = st_linear(&mut g, &mut wslot, &st, &format!("{pre}decoder.x_embedder"))?;
    let (proj, proj_b) = st_linear(&mut g, &mut wslot, &st, &format!("{pre}decoder.proj_out"))?;
    let lnw = wslot.floats(&mut g, &st_f32(&st, &format!("{pre}decoder.norm_out.weight"))?)?;
    let lnb = wslot.floats(&mut g, &st_f32(&st, &format!("{pre}decoder.norm_out.bias"))?)?;
    let regs = st_f32(&st, &format!("{pre}decoder.register_tokens"))?;
    let nreg = regs.len() / dim;
    let extra = nreg + 1;
    let pq_w = st_f32(&st, &format!("{pre}post_quant_conv.weight")).ok();
    let pq_b = st_f32(&st, &format!("{pre}post_quant_conv.bias")).ok();
    let plane = s.hl * s.wl;
    let mut z = vec![0f32; 24 * s.t * plane];
    for c in 0..24 {
        for i in 0..s.t * plane {
            z[c * s.t * plane + i] = lat[c * s.t * plane + i] * LAT_STD[c] + LAT_MEAN[c];
        }
    }
    if let (Some(w), Some(b)) = (pq_w.as_ref(), pq_b.as_ref()) {
        if w.len() == 24 * 24 {
            let mut o = vec![0f32; z.len()];
            for co in 0..24 {
                for i in 0..s.t * plane {
                    let mut a = b[co];
                    for ci in 0..24 {
                        a += w[co * 24 + ci] * z[ci * s.t * plane + i];
                    }
                    o[co * s.t * plane + i] = a;
                }
            }
            z = o;
        }
    }
    let th = 16.min(s.hl);
    let tw = 16.min(s.wl);
    let ys = tiles(s.hl, 16, 4);
    let xs = tiles(s.wl, 16, 4);
    let tl = 7usize;
    let ntok = tl * th * tw;
    let m = ntok + extra;
    let x = Buf::new(&mut g, m * dim)?;
    let hb = Buf::new(&mut g, m * dim)?;
    let qkvb = Buf::new(&mut g, m * 3 * dim)?;
    let q = Buf::new(&mut g, m * dim)?;
    let k = Buf::new(&mut g, m * dim)?;
    let v = Buf::new(&mut g, m * dim)?;
    let o = Buf::new(&mut g, m * dim)?;
    let tb = Buf::new(&mut g, m * dim)?;
    let fb = Buf::new(&mut g, m * 2 * ffd)?;
    let ab = Buf::new(&mut g, m * ffd)?;
    let ein = emb.cols;
    let inb = Buf::new(&mut g, ntok * ein)?;
    let outb = Buf::new(&mut g, ntok * 3072)?;
    let csb = Buf::new(&mut g, m * 48)?;
    csb.put(&mut g, &vae_rope(tl, th, tw, extra))?;
    let mut tail = regs.clone();
    tail.extend(std::iter::repeat_n(0f32, dim));
    let tailb = Buf::new(&mut g, tail.len())?;
    tailb.put(&mut g, &tail)?;
    let (hh, ww) = (s.hl * 16, s.wl * 16);
    let nchunks = (s.t + 3) / 5 - 1;
    let total_tiles = (nchunks * ys.len() * xs.len()).max(1);
    let mut done_tiles = 0usize;
    let mut out = Vec::with_capacity(s.frames * hh * ww * 3);
    let mut prev_tail: Option<Vec<f32>> = None;
    let fsz = hh * ww * 3;
    let eps = 1e-5f32;
    for ci in 0..nchunks {
        let l0 = 5 * ci;
        let mut acc = vec![0f32; 28 * fsz];
        let mut wsum = vec![0f32; hh * ww];
        for (iy, &y0) in ys.iter().enumerate() {
            let ry = ramp(&ys, iy, 16, s.hl);
            for (ix, &x0) in xs.iter().enumerate() {
                cancelled()?;
                let rx = ramp(&xs, ix, 16, s.wl);
                let mut rows = vec![0f32; ntok * ein];
                for t in 0..tl {
                    let lt = (l0 + t).min(s.t - 1);
                    for y in 0..th {
                        for xx in 0..tw {
                            let r = (t * th + y) * tw + xx;
                            for c in 0..24 {
                                rows[r * ein + c] = z[c * s.t * plane + lt * plane + (y0 + y) * s.wl + x0 + xx];
                            }
                        }
                    }
                }
                inb.put(&mut g, &rows)?;
                mmt(&mut g, &emb, inb.a, x.a, ntok, ein, dim);
                g.barrier();
                vew(&mut g, 3, x.a, 0, emb_b, 0, ntok * dim, dim, 1.0);
                g.copy(tailb.b, 0, x.b, (ntok * dim * 4) as u64, (extra * dim * 4) as u64);
                g.barrier();
                for b in &blocks {
                    image::norm(&mut g, x.a, hb.a, Some(b.n1), None, m, dim, dim, dim, 0, false, eps);
                    mmt(&mut g, &b.qkv, hb.a, qkvb.a, m, dim, 3 * dim);
                    g.barrier();
                    vew(&mut g, 3, qkvb.a, 0, b.qkv_b, 0, m * 3 * dim, 3 * dim, 1.0);
                    for (j, dst) in [&q, &k, &v].iter().enumerate() {
                        let push = Push::new().addr(qkvb.at(j * 64)).addr(dst.a).u32((m * heads) as u32).u32(64).u32(192).u32(64).u32(1);
                        let (gx, gy) = image::grid(m * heads * 64, 256);
                        g.dispatch2("ix_tr", &push, gx, gy);
                    }
                    g.barrier();
                    image::norm(&mut g, q.a, q.a, None, None, m * heads, 64, 64, 64, 0, false, eps);
                    image::norm(&mut g, k.a, k.a, None, None, m * heads, 64, 64, 64, 0, false, eps);
                    vrope(&mut g, q.a, csb.a, m, heads, dim, 64, 24);
                    vrope(&mut g, k.a, csb.a, m, heads, dim, 64, 24);
                    g.barrier();
                    attn64(&mut g, q.a, k.a, v.a, o.a, m, dim, heads);
                    mmt(&mut g, &b.out, o.a, tb.a, m, dim, dim);
                    g.barrier();
                    vew(&mut g, 3, tb.a, 0, b.out_b, 0, m * dim, dim, 1.0);
                    vew(&mut g, 1, x.a, tb.a, b.s1, 0, m * dim, dim, 1.0);
                    image::norm(&mut g, x.a, hb.a, Some(b.n2), None, m, dim, dim, dim, 0, false, eps);
                    mmt(&mut g, &b.w1, hb.a, fb.a, m, dim, 2 * ffd);
                    g.barrier();
                    vew(&mut g, 3, fb.a, 0, b.w1_b, 0, m * 2 * ffd, 2 * ffd, 1.0);
                    image::ew(&mut g, 0, fb.a, ab.a, 0, m * ffd, ffd, 1.0);
                    mmt(&mut g, &b.w2, ab.a, tb.a, m, ffd, dim);
                    g.barrier();
                    vew(&mut g, 3, tb.a, 0, b.w2_b, 0, m * dim, dim, 1.0);
                    vew(&mut g, 1, x.a, tb.a, b.s2, 0, m * dim, dim, 1.0);
                }
                image::norm(&mut g, x.a, hb.a, None, None, ntok, dim, dim, dim, 2, false, eps);
                vew(&mut g, 2, hb.a, 0, lnw, lnb, ntok * dim, dim, 1.0);
                mmt(&mut g, &proj, hb.a, outb.a, ntok, dim, 3072);
                g.barrier();
                vew(&mut g, 3, outb.a, 0, proj_b, 0, ntok * 3072, 3072, 1.0);
                g.submit_wait()?;
                let px = g.download_f32(outb.b, 0, ntok * 3072)?;
                if image::debug_on() && ci == 0 && iy == 0 && ix == 0 {
                    image::stats_of("decoder tile", &px);
                }
                for t in 0..tl {
                    for y in 0..th {
                        for xx in 0..tw {
                            let r = (t * th + y) * tw + xx;
                            for c in 0..3 {
                                for pt in 0..4 {
                                    let fr = t * 4 + pt;
                                    for ph in 0..16 {
                                        let py = y * 16 + ph;
                                        let gy = y0 * 16 + py;
                                        for pw in 0..16 {
                                            let pxx = xx * 16 + pw;
                                            let gx = x0 * 16 + pxx;
                                            let wgt = ry[py] * rx[pxx];
                                            let val = px[r * 3072 + uidx(c, pt, ph, pw)] * PIX_STD[c] + PIX_MEAN[c];
                                            acc[fr * fsz + (gy * ww + gx) * 3 + c] += wgt * val;
                                            if c == 0 && fr == 0 {
                                                wsum[gy * ww + gx] += wgt;
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                done_tiles += 1;
                progress("decode", 0.15 + 0.85 * done_tiles as f32 / total_tiles as f32);
            }
        }
        for fr in 0..28 {
            for p in 0..hh * ww {
                let wv = wsum[p].max(1e-6);
                for c in 0..3 {
                    acc[fr * fsz + p * 3 + c] /= wv;
                }
            }
        }
        let mut main: Vec<f32> = acc[3 * fsz..20 * fsz].to_vec();
        if let Some(pt) = prev_tail.take() {
            for p in 0..5 {
                let a = p as f32 / 5.0;
                for i in 0..fsz {
                    main[p * fsz + i] = pt[p * fsz + i] * (1.0 - a) + main[p * fsz + i] * a;
                }
            }
        }
        out.extend(main.iter().map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8));
        prev_tail = Some(acc[23 * fsz..28 * fsz].to_vec());
    }
    if let Some(pt) = prev_tail {
        out.extend(pt.iter().map(|v| (v.clamp(0.0, 1.0) * 255.0).round() as u8));
    }
    Ok(out)
}

struct Rows(*mut f32);
unsafe impl Send for Rows {}
unsafe impl Sync for Rows {}

impl Rows {
    #[allow(clippy::mut_from_ref)]
    fn row(&self, o: usize, len: usize) -> &mut [f32] {
        unsafe { std::slice::from_raw_parts_mut(self.0.add(o * len), len) }
    }
}

#[allow(clippy::too_many_arguments)]
fn conv1d(x: &[f32], cin: usize, len: usize, w: &[f32], b: Option<&[f32]>, cout: usize, k: usize, dil: usize, pad: usize) -> (Vec<f32>, usize) {
    let lout = len + 2 * pad - dil * (k - 1);
    let mut out = vec![0f32; cout * lout];
    let rows = Rows(out.as_mut_ptr());
    crate::pool::get().run(cout, |o| {
        let row = rows.row(o, lout);
        row.fill(b.map(|b| b[o]).unwrap_or(0.0));
        for i in 0..cin {
            let xi = &x[i * len..(i + 1) * len];
            for kk in 0..k {
                let wv = w[(o * cin + i) * k + kk];
                let off = (kk * dil) as isize - pad as isize;
                let t0 = if off < 0 { (-off) as usize } else { 0 };
                let t1 = (len as isize - off).min(lout as isize).max(0) as usize;
                if t0 >= t1 {
                    continue;
                }
                let src = &xi[(t0 as isize + off) as usize..(t1 as isize + off) as usize];
                for (d, s) in row[t0..t1].iter_mut().zip(src) {
                    *d += wv * s;
                }
            }
        }
    });
    (out, lout)
}

#[allow(clippy::too_many_arguments)]
fn conv_t1d(x: &[f32], cin: usize, len: usize, w: &[f32], b: &[f32], cout: usize, k: usize, up: usize, pad: usize) -> (Vec<f32>, usize) {
    let lout = (len - 1) * up + k - 2 * pad;
    let mut out = vec![0f32; cout * lout];
    let rows = Rows(out.as_mut_ptr());
    crate::pool::get().run(cout, |o| {
        let row = rows.row(o, lout);
        row.fill(b[o]);
        for i in 0..cin {
            let xi = &x[i * len..(i + 1) * len];
            for kk in 0..k {
                let wv = w[(i * cout + o) * k + kk];
                for (s, xv) in xi.iter().enumerate() {
                    let t = (s * up + kk) as isize - pad as isize;
                    if t >= 0 && (t as usize) < lout {
                        row[t as usize] += wv * xv;
                    }
                }
            }
        }
    });
    (out, lout)
}

fn aa_snake(x: &[f32], c: usize, l: usize, alpha: &[f32], beta: &[f32], upf: &[f32], dnf: &[f32]) -> Vec<f32> {
    let mut out = vec![0f32; c * l];
    let rows = Rows(out.as_mut_ptr());
    crate::pool::get().run(c, |ch| {
        let xi = &x[ch * l..(ch + 1) * l];
        let xp: Vec<f32> = (0..l + 10).map(|i| xi[i.saturating_sub(5).min(l - 1)]).collect();
        let full = (xp.len() - 1) * 2 + 12;
        let mut u = vec![0f32; full];
        for (s, v) in xp.iter().enumerate() {
            for (k, f) in upf.iter().enumerate() {
                u[2 * s + k] += 2.0 * v * f;
            }
        }
        let a = alpha[ch].exp();
        let inv = 1.0 / (beta[ch].exp() + 1e-9);
        let y: Vec<f32> = u[15..15 + 2 * l].iter().map(|v| v + inv * (a * v).sin().powi(2)).collect();
        let n = y.len();
        let yp = |i: isize| y[(i - 5).clamp(0, n as isize - 1) as usize];
        let row = rows.row(ch, l);
        for (j, o) in row.iter_mut().enumerate() {
            let mut acc = 0f32;
            for (k, f) in dnf.iter().enumerate() {
                acc += f * yp((2 * j + k) as isize);
            }
            *o = acc;
        }
    });
    out
}

fn decode_audio(path: &Path, alat: &[f32], ta: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<f32>, String> {
    let st = St::open(path)?;
    let mean = st.f32s("latents_mean")?;
    let std = st.f32s("latents_std")?;
    let w = |n: &str| st.f32s(n);
    let din_w = w("dec_in_proj.weight")?;
    let din_b = w("dec_in_proj.bias")?;
    let pre_w = w("decoder.conv_pre.weight")?;
    let pre_b = w("decoder.conv_pre.bias")?;
    let ups = [(9usize, 5usize), (9, 5), (4, 2), (4, 2), (4, 2), (4, 2), (4, 2)];
    let kernels = [3usize, 7, 11];
    let dils = [1usize, 3, 5];
    let mut chans: Vec<Vec<f32>> = Vec::with_capacity(2);
    for ch in 0..2 {
        cancelled()?;
        let mut z = vec![0f32; 32 * ta];
        for c in 0..32 {
            for j in 0..ta {
                z[c * ta + j] = alat[(c * 2 + ch) * ta + j] * std[c] + mean[c];
            }
        }
        let (h0, l0) = conv1d(&z, 32, ta, &din_w, Some(&din_b), 2048, 1, 1, 0);
        let (mut x, mut l) = conv1d(&h0, 2048, l0, &pre_w, Some(&pre_b), 1024, 7, 1, 3);
        let mut c = 1024usize;
        for (i, &(k, u)) in ups.iter().enumerate() {
            cancelled()?;
            let uw = w(&format!("decoder.ups.{i}.0.weight"))?;
            let ub = w(&format!("decoder.ups.{i}.0.bias"))?;
            let co = c / 2;
            let (y, ly) = conv_t1d(&x, c, l, &uw, &ub, co, k, u, (k - u) / 2);
            x = y;
            l = ly;
            c = co;
            let mut sum = vec![0f32; c * l];
            for (j, &kk) in kernels.iter().enumerate() {
                let r = i * 3 + j;
                let mut v = x.clone();
                for (p, &d) in dils.iter().enumerate() {
                    let act = |a: usize, src: &[f32]| -> Result<Vec<f32>, String> {
                        let pfx = format!("decoder.resblocks.{r}.activations.{a}");
                        Ok(aa_snake(src, c, l, &w(&format!("{pfx}.act.alpha"))?, &w(&format!("{pfx}.act.beta"))?, &w(&format!("{pfx}.upsample.filter"))?, &w(&format!("{pfx}.downsample.lowpass.filter"))?))
                    };
                    let t1 = act(2 * p, &v)?;
                    let (t2, _) = conv1d(&t1, c, l, &w(&format!("decoder.resblocks.{r}.convs1.{p}.weight"))?, Some(&w(&format!("decoder.resblocks.{r}.convs1.{p}.bias"))?), c, kk, d, d * (kk - 1) / 2);
                    let t3 = act(2 * p + 1, &t2)?;
                    let (t4, _) = conv1d(&t3, c, l, &w(&format!("decoder.resblocks.{r}.convs2.{p}.weight"))?, Some(&w(&format!("decoder.resblocks.{r}.convs2.{p}.bias"))?), c, kk, 1, (kk - 1) / 2);
                    for (a, b) in v.iter_mut().zip(&t4) {
                        *a += b;
                    }
                }
                for (a, b) in sum.iter_mut().zip(&v) {
                    *a += b / 3.0;
                }
            }
            x = sum;
            progress("decode", 0.97 + 0.03 * ((ch * ups.len() + i + 1) as f32 / (2 * ups.len()) as f32));
        }
        let pa = "decoder.activation_post";
        let y = aa_snake(&x, c, l, &w(&format!("{pa}.act.alpha"))?, &w(&format!("{pa}.act.beta"))?, &w(&format!("{pa}.upsample.filter"))?, &w(&format!("{pa}.downsample.lowpass.filter"))?);
        let (o, _) = conv1d(&y, c, l, &w("decoder.conv_post.weight")?, None, 1, 7, 1, 3);
        chans.push(o.into_iter().map(|v| v.clamp(-1.0, 1.0)).collect());
    }
    let n = chans[0].len().min(chans[1].len());
    let mut inter = Vec::with_capacity(n * 2);
    for i in 0..n {
        inter.push(chans[0][i]);
        inter.push(chans[1][i]);
    }
    Ok(inter)
}

pub fn wav_bytes(inter: &[f32], rate: u32) -> Vec<u8> {
    let data = (inter.len() * 2) as u32;
    let mut b = Vec::with_capacity(44 + data as usize);
    b.extend_from_slice(b"RIFF");
    b.extend_from_slice(&(36 + data).to_le_bytes());
    b.extend_from_slice(b"WAVEfmt ");
    b.extend_from_slice(&16u32.to_le_bytes());
    b.extend_from_slice(&1u16.to_le_bytes());
    b.extend_from_slice(&2u16.to_le_bytes());
    b.extend_from_slice(&rate.to_le_bytes());
    b.extend_from_slice(&(rate * 4).to_le_bytes());
    b.extend_from_slice(&4u16.to_le_bytes());
    b.extend_from_slice(&16u16.to_le_bytes());
    b.extend_from_slice(b"data");
    b.extend_from_slice(&data.to_le_bytes());
    for v in inter {
        b.extend_from_slice(&((v.clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes());
    }
    b
}

pub fn frames_for(seconds: f64) -> usize {
    let target = (seconds * 24.0).round().max(22.0) as usize;
    let k = ((target as f64 - 5.0) / 17.0).round().max(1.0) as usize;
    17 * k + 5
}

pub fn generate(job: &Job, gpu_index: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Clip, String> {
    let t0 = Instant::now();
    if job.variant.is_some() || files().is_none() {
        if let Some(f) = crate::wan::files(job.variant.as_deref()) {
            return crate::wan::generate(job, &f, gpu_index, progress);
        }
    }
    let f = files_for(job.variant.as_deref()).ok_or("The video model is not downloaded yet.")?;
    let width = (job.width.clamp(256, 1344) / 32) * 32;
    let height = (job.height.clamp(256, 1344) / 32) * 32;
    let k = ((job.frames.max(22) - 5) as f64 / 17.0).round().max(1.0) as usize;
    let frames = 17 * k + 5;
    let s = Shape { t: 5 * k + 2, hl: height / 16, wl: width / 16, ta: ((frames as f64) * 5.0 / 3.0).round() as usize, frames };
    let saved = std::env::var("LMX_VID_LAT").ok().map(PathBuf::from);
    let mut alat_kept: Option<Vec<f32>> = None;
    let vlat = match saved.as_ref().filter(|p| p.exists()) {
        Some(p) => std::fs::read(p).map_err(|e| e.to_string())?.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect(),
        None => {
            progress("text", 0.0);
            let (text, n_txt) = if std::env::var("LMX_VID_FAKE_TEXT").is_ok() { (vec![0.01f32; 4 * TXT], 4) } else { encode_text(&f, gpu_index, &job.prompt, progress)? };
            cancelled()?;
            let (vlat, alat) = denoise(&f, gpu_index, job.vram, &text, n_txt, &s, job.seed, progress)?;
            alat_kept = Some(alat);
            if let Some(p) = &saved {
                let _ = std::fs::write(p, as_bytes(&vlat));
            }
            vlat
        }
    };
    cancelled()?;
    progress("decode", 0.0);
    let rgb = decode(&f, gpu_index, &vlat, &s, progress)?;
    let audio = match (&f.audio, &alat_kept) {
        (Some(ap), Some(al)) if std::env::var("LMX_VID_NOAUDIO").is_err() => match decode_audio(ap, al, s.ta, progress) {
            Ok(a) => Some(a),
            Err(e) if e == "stopped" => return Err(e),
            Err(e) => {
                if image::debug_on() {
                    eprintln!("[video] audio failed: {e}");
                }
                None
            }
        },
        _ => None,
    };
    progress("decode", 1.0);
    let frames_out = rgb.len() / (width * height * 3);
    Ok(Clip { width, height, frames: frames_out, fps: 24.0, rgb, audio, seed: job.seed, ms: t0.elapsed().as_secs_f64() * 1000.0 })
}

pub fn save_frames(dir: &Path, c: &Clip, every: usize) -> Result<usize, String> {
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let fsz = c.width * c.height * 3;
    let mut n = 0;
    for i in (0..c.frames).step_by(every.max(1)) {
        let mut rgba = Vec::with_capacity(c.width * c.height * 4);
        for p in c.rgb[i * fsz..(i + 1) * fsz].chunks_exact(3) {
            rgba.extend_from_slice(&[p[0], p[1], p[2], 255]);
        }
        std::fs::write(dir.join(format!("frame_{i:04}.png")), image::png(c.width, c.height, &rgba)).map_err(|e| e.to_string())?;
        n += 1;
    }
    Ok(n)
}

pub fn save_raw(path: &Path, c: &Clip) -> Result<Option<PathBuf>, String> {
    if let Some(d) = path.parent() {
        std::fs::create_dir_all(d).map_err(|e| e.to_string())?;
    }
    std::fs::write(path, &c.rgb).map_err(|e| format!("could not save the video frames: {e}"))?;
    match &c.audio {
        Some(a) => {
            let wav = path.with_extension("wav");
            std::fs::write(&wav, wav_bytes(a, 32000)).map_err(|e| format!("could not save the sound: {e}"))?;
            Ok(Some(wav))
        }
        None => Ok(None),
    }
}
