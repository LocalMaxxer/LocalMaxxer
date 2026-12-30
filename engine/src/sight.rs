use crate::eyes::Sight;
use crate::gguf::{Gguf, Value};
use crate::gpu::{Gpu, GpuWeight, Push};
use crate::image::{as_bytes, ew, grid, mm, norm, Buf, GT};
use crate::video::Slot;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Act {
    Gelu,
    Tanh,
    Quick,
    Silu,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Turn {
    No,
    Halves,
    Blocks,
    Pairs,
    Mixed,
    Axes,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Order {
    Rows,
    Columns,
    Channels,
}

#[derive(Clone, Debug)]
pub struct Form {
    pub kind: String,
    patch: usize,
    dim: usize,
    heads: usize,
    layers: usize,
    merge: usize,
    eps: f32,
    mean: [f32; 3],
    std: [f32; 3],
    act: Act,
    between: Act,
    side: usize,
    class: bool,
    corners: bool,
    pub turn: Turn,
    base: f64,
    across: bool,
    from: usize,
    pub order: Order,
    window: usize,
    every: usize,
    square: bool,
    least: usize,
    most: usize,
    pool: bool,
    even: bool,
    clamp: f32,
}

const KNOWN: [&str; 4] = ["qwen3vl_merger", "pixtral", "gemma4v", "muse-glimmer-1.5"];
const BLOCK: [&str; 15] = ["ln1", "ln2", "attn_q", "attn_k", "attn_v", "attn_qkv", "attn_out", "attn_q_norm", "attn_k_norm", "attn_post_norm", "ffn_post_norm", "ffn_up", "ffn_down", "ffn_gate", "ls1"];
const PIECE: usize = 1024;

fn floats(g: &Gguf, key: &str) -> Option<Vec<f32>> {
    g.get(key).and_then(|v| v.as_arr()).map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as f32).collect())
}

fn root(n: usize) -> Option<usize> {
    let r = (n as f64).sqrt().round() as usize;
    (r * r == n).then_some(r)
}

pub fn wants(file: &std::path::Path) -> u64 {
    let Ok(g) = Gguf::open(file) else { return 0 };
    let inner = g.u64("clip.vision.feed_forward_length").unwrap_or(0) as usize;
    let kind = g.tensors.iter().find(|t| t.name == "v.blk.0.ffn_up.weight").map(|t| t.ggml_type).unwrap_or(0);
    Form::read(&g).map(|f| f.room(inner, kind)).unwrap_or(0)
}

pub fn known(kind: &str) -> bool {
    KNOWN.contains(&kind)
}

impl Form {
    pub fn read(g: &Gguf) -> Result<Form, String> {
        let kind = g.str("clip.vision.projector_type").or(g.str("clip.projector_type")).unwrap_or("").to_string();
        let new = || format!("LocalMaxxer cannot read the vision file of this model yet ({}).", if kind.is_empty() { "unknown design" } else { &kind });
        let info = |n: &str| g.tensors.iter().find(|t| t.name == n);
        let num = |k: &str| g.u64(&format!("clip.vision.{k}")).map(|v| v as usize);
        let flag = |k: &str| matches!(g.get(&format!("clip.{k}")).or(g.get(&format!("clip.vision.{k}"))), Some(Value::Bool(true)));
        let first = info("v.patch_embd.weight").ok_or_else(new)?;
        let layers = num("block_count").ok_or_else(new)?;
        let dim = num("embedding_length").ok_or_else(new)?;
        let bare = layers == 0 && info("v.patch_norm.1.weight").is_some();
        if layers == 0 && !bare || first.dims.last() != Some(&(dim as u64)) {
            return Err(new());
        }
        for t in &g.tensors {
            let Some(rest) = t.name.strip_prefix("v.") else { continue };
            let good = match rest.strip_prefix("blk.").and_then(|r| r.split_once('.')) {
                Some((_, part)) => part.split('.').next().is_some_and(|p| BLOCK.contains(&p) || p == "ls2"),
                None => ["patch_embd", "position_embd", "class_embd", "class_position_embd", "pre_ln", "post_ln", "image_newline", "token_embd", "std_bias", "std_scale", "patch_norm"].contains(&rest.split('.').next().unwrap_or("")),
            };
            if !good {
                return Err(new());
            }
        }
        if !bare && info("v.blk.0.attn_out.weight").is_none() {
            return Err(new());
        }
        let cols = |n: &str| info(n).map(|t| t.dims[0] as usize);
        let conv = info("mm.patch_merger.weight").or(info("mm.0.weight")).filter(|t| t.dims.len() == 4 && t.dims[0] == t.dims[1] && t.dims[2] as usize == dim).map(|t| t.dims[0] as usize);
        let entry = ["mm.patch_merger.weight", "mm.0.weight", "mm.1.weight", "mm.model.mlp.1.weight", "mm.model.fc.weight", "mm.up.weight", "mm.input_projection.weight"].iter().filter_map(|n| cols(n)).find(|c| *c >= dim && c % dim == 0);
        let pool = info("mm.input_projection.weight").is_some() && !bare;
        let merge = if bare { 1 } else if pool { 3 } else { conv.or(entry.and_then(|c| root(c / dim))).ok_or_else(new)? };
        let patch = if bare { root(first.dims[0] as usize / 3).ok_or_else(new)? } else { num("patch_size").unwrap_or(16) };
        let table = info("v.position_embd.weight").map(|t| (t.n_elements as usize / dim, t.dims.len()));
        let class = info("v.class_embd").is_some();
        let two = table.is_some_and(|t| t.1 == 3);
        let side = match table {
            Some((n, _)) if two => n / 2,
            Some((n, _)) => root(n).or(root(n - 1)).ok_or_else(new)?,
            None => 0,
        };
        let size = num("image_size").unwrap_or(0);
        let gemma = kind.starts_with("gemma4");
        let muse = kind == "muse-glimmer-1.5";
        let unit = patch * merge;
        let words = |k: &str| num(&format!("image_{k}_tokens")).or(num(&format!("image_{k}_pixels")).map(|p| p / (unit * unit)));
        let most = words("max").unwrap_or(if gemma { 1120 } else if side > 0 && !known(&kind) { (side * side * 4 / (merge * merge)).max(256) } else { 1024 });
        let three = |k: &str, or: [f32; 3]| floats(g, &format!("clip.vision.{k}")).and_then(|v| v.try_into().ok()).unwrap_or(or);
        let (mean, std) = (three("image_mean", [0.5; 3]), three("image_std", [0.5; 3]));
        let (mean, std) = if mean == [0.0; 3] && std == [1.0; 3] { ([0.5; 3], [0.5; 3]) } else { (mean, std) };
        let quick = kind == "mlp" && class;
        let qwen = kind.starts_with("qwen");
        Ok(Form {
            patch, dim, layers, merge, mean, std, side, class, pool,
            heads: num("attention.head_count").filter(|h| *h > 0 && dim % h == 0).ok_or_else(new)?,
            eps: g.get("clip.vision.attention.layer_norm_epsilon").and_then(|v| v.as_f64()).unwrap_or(1e-6) as f32,
            act: if quick { Act::Quick } else if flag("use_silu") { Act::Silu } else if kind == "qwen3vl_merger" || kind == "lfm2" || kind.starts_with("minicpm") || kind.starts_with("hy_") || gemma { Act::Tanh } else { Act::Gelu },
            between: if kind == "qwen3vl_merger" || kind == "pixtral" { Act::Tanh } else { Act::Gelu },
            corners: kind == "qwen3vl_merger",
            turn: if gemma { Turn::Axes } else if muse { Turn::Blocks } else if kind == "pixtral" { Turn::Pairs } else if qwen || table.is_none() { Turn::Halves } else { Turn::No },
            base: g.get("clip.vision.rope.freq_base").and_then(|v| v.as_f64()).unwrap_or(if gemma { 100.0 } else { 10000.0 }),
            across: gemma || muse,
            from: muse as usize,
            order: if conv.is_some() || kind == "pixtral" || muse { Order::Channels } else { Order::Rows },
            window: if muse { side } else if num("n_wa_pattern").is_some() { num("window_size").filter(|w| *w >= patch).map(|w| w / patch).unwrap_or(8) } else { 0 },
            every: if muse { 4 } else { num("n_wa_pattern").unwrap_or(0) },
            square: class || size > 0 && !known(&kind) && kind == "gemma3",
            least: words("min").unwrap_or(if gemma { 280 } else { 64 }).min(most),
            most: most.min(if gemma { 1120 } else { 2048 }),
            even: gemma,
            clamp: ["ffn_clamp", "swiglu_clamp"].iter().find_map(|k| g.get(&format!("clip.vision.{k}")).and_then(|v| v.as_f64())).unwrap_or(0.0) as f32,
            kind,
        })
    }

    pub fn room(&self, inner: usize, kind: u32) -> u64 {
        let (n, dim) = (4096u64, self.dim as u64);
        let (one, ff) = (4 * dim * dim + 3 * dim * inner as u64, inner as u64);
        if one * n * (self.layers as u64) < 2_500_000_000_000 {
            return 0;
        }
        n * dim * 28 + one * if kind == 8 { 9 } else if kind == 30 { 16 } else { 32 } / 8 + n * dim / self.heads as u64 * 4 + PIECE as u64 * ff * 8 + (64 << 20)
    }

    pub fn cells(&self, w: usize, h: usize) -> (usize, usize) {
        if self.square {
            let s = (self.side / self.merge).max(1);
            return (s, s);
        }
        let unit = (self.patch * self.merge) as f64;
        let words = (w * h) as f64 / (unit * unit);
        let f = (words.clamp(self.least as f64, self.most as f64) / words).sqrt() / unit;
        let (mut gw, mut gh) = (((w as f64 * f).round() as usize).max(1), ((h as f64 * f).round() as usize).max(1));
        while gw * gh > self.most {
            if gw >= gh { gw -= 1 } else { gh -= 1 }
        }
        (gw, gh)
    }

    pub fn others(&self) -> Vec<Form> {
        let mut out = vec![self.clone()];
        if known(&self.kind) && std::env::var("LMX_SEE").is_err() {
            return out;
        }
        let orders: &[Order] = if self.merge < 2 || self.pool || self.order == Order::Channels && self.from == 0 { &[self.order] } else { &[Order::Rows, Order::Columns, Order::Channels] };
        let turns: &[Turn] = if self.layers == 0 { &[Turn::No] } else if self.side > 0 { &[Turn::No, Turn::Halves, Turn::Blocks, Turn::Mixed, Turn::Pairs] } else { &[Turn::Halves, Turn::Mixed, Turn::Pairs, Turn::Blocks, Turn::Axes] };
        for order in std::iter::once(self.order).chain(orders.iter().copied().filter(|o| *o != self.order)) {
            for turn in std::iter::once(self.turn).chain(turns.iter().copied().filter(|t| *t != self.turn)) {
                for across in [self.across, !self.across] {
                    let f = Form { turn, order, across, ..self.clone() };
                    if !(across != self.across && turn == Turn::No) && f.way() != self.way() {
                        out.push(f);
                    }
                }
            }
        }
        out
    }

    pub fn way(&self) -> String {
        format!("{:?} {:?} {}", self.turn, self.order, if self.across { "xy" } else { "yx" })
    }
}

pub fn resize(rgb: &[u8], w: usize, h: usize, tw: usize, th: usize) -> Vec<f32> {
    let weights = |from: usize, to: usize| -> Vec<(usize, Vec<f32>)> {
        let scale = from as f32 / to as f32;
        let reach = scale.max(1.0);
        (0..to).map(|i| {
            let c = (i as f32 + 0.5) * scale;
            let (a, b) = ((c - reach).floor().max(0.0) as usize, ((c + reach).ceil() as usize).min(from));
            let mut v: Vec<f32> = (a..b).map(|k| (1.0 - ((k as f32 + 0.5 - c) / reach).abs()).max(0.0)).collect();
            let sum: f32 = v.iter().sum::<f32>().max(1e-9);
            v.iter_mut().for_each(|x| *x /= sum);
            (a, v)
        }).collect()
    };
    let (wx, wy) = (weights(w, tw), weights(h, th));
    let mut mid = vec![0f32; tw * h * 3];
    for y in 0..h {
        for (x, (a, v)) in wx.iter().enumerate() {
            for c in 0..3 {
                mid[(y * tw + x) * 3 + c] = v.iter().enumerate().map(|(k, s)| rgb[(y * w + a + k) * 3 + c] as f32 * s).sum();
            }
        }
    }
    let mut out = vec![0f32; tw * th * 3];
    for (y, (a, v)) in wy.iter().enumerate() {
        for (k, s) in v.iter().enumerate() {
            let from = &mid[(a + k) * tw * 3..(a + k + 1) * tw * 3];
            out[y * tw * 3..(y + 1) * tw * 3].iter_mut().zip(from).for_each(|(o, i)| *o += i * s);
        }
    }
    out
}

struct Lin {
    w: Vec<f32>,
    raw: Option<(String, usize)>,
    rows: usize,
    cols: usize,
    b: Option<Vec<f32>>,
    ends: Option<[f32; 4]>,
}

impl Lin {
    fn read(t: &GT, name: &str) -> Result<Lin, String> {
        Lin::take(t, name, false)
    }

    fn take(t: &GT, name: &str, packed: bool) -> Result<Lin, String> {
        let i = t.info(&format!("{name}.weight"))?;
        let (n, rows) = (i.n_elements as usize, i.dims.iter().rev().find(|d| **d > 1).copied().unwrap_or(1) as usize);
        let end = |k: &str| t.f32s(&format!("{name}.{k}")).ok().and_then(|v| v.first().copied());
        let ends = end("input_min").zip(end("input_max")).zip(end("output_min").zip(end("output_max"))).map(|((a, b), (c, d))| [a, b, c, d]);
        let packed = packed && i.dims.len() == 2 && matches!(i.ggml_type, 8 | 30) && (i.ggml_type == 30 || n / rows % 32 == 0);
        let w = if packed { Vec::new() } else { t.f32s(&format!("{name}.weight"))? };
        Ok(Lin { w, raw: packed.then(|| (format!("{name}.weight"), 0)), rows, cols: n / rows, b: t.f32s(&format!("{name}.bias")).ok(), ends })
    }

    fn split(self) -> [Lin; 3] {
        let (rows, cols) = (self.rows / 3, self.cols);
        [0, 1, 2].map(|k| Lin { w: if self.raw.is_some() { Vec::new() } else { self.w[k * rows * cols..(k + 1) * rows * cols].to_vec() }, raw: self.raw.as_ref().map(|r| (r.0.clone(), k * rows)), rows, cols, b: self.b.as_ref().map(|b| b[k * rows..(k + 1) * rows].to_vec()), ends: None })
    }

    fn scaled(&mut self, t: &GT, by: &[f32]) -> Result<(), String> {
        if let Some((name, _)) = self.raw.take() {
            self.w = t.f32s(&name)?;
        }
        for (row, s) in self.w.chunks_exact_mut(self.cols).zip(by) {
            row.iter_mut().for_each(|v| *v *= s);
        }
        if let Some(b) = &mut self.b {
            b.iter_mut().zip(by).for_each(|(v, s)| *v *= s);
        }
        Ok(())
    }

    fn bytes(&self, t: &GT) -> u64 {
        let n = (self.rows * self.cols) as u64;
        let kind = self.raw.as_ref().and_then(|r| t.info(&r.0).ok()).map(|i| i.ggml_type);
        (match kind {
            Some(8) => n * 9 / 8,
            Some(_) => n * 2,
            None => n * 4,
        }) + 8192
    }
}

struct Norm {
    w: Vec<f32>,
    b: Option<Vec<f32>>,
}

impl Norm {
    fn read(t: &GT, name: &str) -> Option<Norm> {
        Some(Norm { w: t.f32s(&format!("{name}.weight")).ok()?, b: t.f32s(&format!("{name}.bias")).ok() })
    }
}

struct Layer {
    ln1: Norm,
    ln2: Norm,
    q: Lin,
    k: Lin,
    v: Lin,
    out: Lin,
    up: Lin,
    down: Lin,
    gate: Option<Lin>,
    qn: Option<Norm>,
    kn: Option<Norm>,
    after: Option<Norm>,
    last: Option<Norm>,
}

impl Layer {
    fn read(t: &GT, i: usize, packed: bool) -> Result<Layer, String> {
        let name = |k: &str| format!("v.blk.{i}.{k}");
        let need = |k: &str| Norm::read(t, &name(k)).ok_or(format!("the vision file has no {k}"));
        let [q, k, v] = match Lin::take(t, &name("attn_qkv"), packed) {
            Ok(all) => all.split(),
            Err(_) => [Lin::take(t, &name("attn_q"), packed)?, Lin::take(t, &name("attn_k"), packed)?, Lin::take(t, &name("attn_v"), packed)?],
        };
        let (mut out, mut down) = (Lin::take(t, &name("attn_out"), packed)?, Lin::take(t, &name("ffn_down"), packed)?);
        for (l, k) in [(&mut out, "ls1"), (&mut down, "ls2")] {
            if let Ok(s) = t.f32s(&name(&format!("{k}.weight"))) {
                l.scaled(t, &s)?;
            }
        }
        Ok(Layer {
            ln1: need("ln1")?, ln2: need("ln2")?, q, k, v, out, down,
            up: Lin::take(t, &name("ffn_up"), packed)?,
            gate: Lin::take(t, &name("ffn_gate"), packed).ok(),
            qn: Norm::read(t, &name("attn_q_norm")),
            kn: Norm::read(t, &name("attn_k_norm")),
            after: Norm::read(t, &name("attn_post_norm")),
            last: Norm::read(t, &name("ffn_post_norm")),
        })
    }
}

#[derive(Clone, Copy)]
struct Out(*mut f32);
unsafe impl Send for Out {}
unsafe impl Sync for Out {}
impl Out {
    #[allow(clippy::mut_from_ref)]
    unsafe fn part(&self, from: usize, n: usize) -> &mut [f32] {
        std::slice::from_raw_parts_mut(self.0.add(from), n)
    }
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,fma")]
unsafe fn dots_avx(x: [*const f32; 4], w: [*const f32; 3], n: usize) -> [[f32; 3]; 4] {
    use std::arch::x86_64::*;
    let mut acc = [[_mm256_setzero_ps(); 3]; 4];
    let whole = n / 8 * 8;
    let mut i = 0;
    while i < whole {
        let ws = [_mm256_loadu_ps(w[0].add(i)), _mm256_loadu_ps(w[1].add(i)), _mm256_loadu_ps(w[2].add(i))];
        for r in 0..4 {
            let v = _mm256_loadu_ps(x[r].add(i));
            for c in 0..3 {
                acc[r][c] = _mm256_fmadd_ps(v, ws[c], acc[r][c]);
            }
        }
        i += 8;
    }
    let mut out = [[0f32; 3]; 4];
    for r in 0..4 {
        for c in 0..3 {
            let mut l = [0f32; 8];
            _mm256_storeu_ps(l.as_mut_ptr(), acc[r][c]);
            out[r][c] = l.iter().sum::<f32>() + (whole..n).map(|i| *x[r].add(i) * *w[c].add(i)).sum::<f32>();
        }
    }
    out
}

#[cfg(target_arch = "aarch64")]
unsafe fn dots_neon(x: [*const f32; 4], w: [*const f32; 3], n: usize) -> [[f32; 3]; 4] {
    use std::arch::aarch64::*;
    let mut acc = [[vdupq_n_f32(0.0); 3]; 4];
    let whole = n / 4 * 4;
    let mut i = 0;
    while i < whole {
        let ws = [vld1q_f32(w[0].add(i)), vld1q_f32(w[1].add(i)), vld1q_f32(w[2].add(i))];
        for r in 0..4 {
            let v = vld1q_f32(x[r].add(i));
            for c in 0..3 {
                acc[r][c] = vfmaq_f32(acc[r][c], v, ws[c]);
            }
        }
        i += 4;
    }
    let mut out = [[0f32; 3]; 4];
    for r in 0..4 {
        for c in 0..3 {
            out[r][c] = vaddvq_f32(acc[r][c]) + (whole..n).map(|i| *x[r].add(i) * *w[c].add(i)).sum::<f32>();
        }
    }
    out
}

unsafe fn dots_plain(x: [*const f32; 4], w: [*const f32; 3], n: usize) -> [[f32; 3]; 4] {
    let mut out = [[0f32; 3]; 4];
    for r in 0..4 {
        for c in 0..3 {
            let (a, b) = (std::slice::from_raw_parts(x[r], n), std::slice::from_raw_parts(w[c], n));
            let mut l = [0f32; 8];
            for (a, b) in a.chunks_exact(8).zip(b.chunks_exact(8)) {
                for k in 0..8 {
                    l[k] += a[k] * b[k];
                }
            }
            out[r][c] = l.iter().sum::<f32>() + (n / 8 * 8..n).map(|i| a[i] * b[i]).sum::<f32>();
        }
    }
    out
}

unsafe fn dots(x: [*const f32; 4], w: [*const f32; 3], n: usize) -> [[f32; 3]; 4] {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") && std::is_x86_feature_detected!("fma") {
        return dots_avx(x, w, n);
    }
    #[cfg(target_arch = "aarch64")]
    return dots_neon(x, w, n);
    #[allow(unreachable_code)]
    dots_plain(x, w, n)
}

fn block(x: &[f32], xs: usize, n: usize, w: &[f32], rows: usize, cols: usize, out: &mut [f32], os: usize) {
    for wb in (0..rows).step_by(48) {
        let we = (wb + 48).min(rows);
        for r in (0..n).step_by(4) {
            let at = |k: usize| (r + k).min(n - 1);
            let xp = [0, 1, 2, 3].map(|k| x[at(k) * xs..at(k) * xs + cols].as_ptr());
            for c in (wb..we).step_by(3) {
                let col = |k: usize| (c + k).min(rows - 1);
                let wp = [0, 1, 2].map(|k| w[col(k) * cols..(col(k) + 1) * cols].as_ptr());
                let d = unsafe { dots(xp, wp, cols) };
                for (k, d) in d.iter().enumerate().take(n - r) {
                    for (j, v) in d.iter().enumerate().take(rows - c) {
                        out[(r + k) * os + c + j] = *v;
                    }
                }
            }
        }
    }
}

fn lin(x: &[f32], n: usize, l: &Lin) -> Vec<f32> {
    let mut out = vec![0f32; n * l.rows];
    let to = Out(out.as_mut_ptr());
    let held;
    let x = match l.ends {
        Some([a, b, ..]) => {
            held = x[..n * l.cols].iter().map(|v| v.clamp(a, b)).collect::<Vec<f32>>();
            &held
        }
        None => x,
    };
    const STEP: usize = 16;
    crate::pool::get().run(n.div_ceil(STEP), |i| {
        let (from, many) = (i * STEP, STEP.min(n - i * STEP));
        let out = unsafe { to.part(from * l.rows, many * l.rows) };
        block(&x[from * l.cols..(from + many) * l.cols], l.cols, many, &l.w, l.rows, l.cols, out, l.rows);
        if let Some(b) = &l.b {
            out.chunks_exact_mut(l.rows).for_each(|r| r.iter_mut().zip(b).for_each(|(v, b)| *v += b));
        }
        if let Some([.., a, b]) = l.ends {
            out.iter_mut().for_each(|v| *v = v.clamp(a, b));
        }
    });
    out
}

fn rows(x: &mut [f32], cols: usize, f: impl Fn(usize, &mut [f32]) + Sync) {
    let n = x.len() / cols;
    let to = Out(x.as_mut_ptr());
    crate::pool::get().run(n.div_ceil(64), |i| {
        for r in i * 64..((i + 1) * 64).min(n) {
            f(r, unsafe { to.part(r * cols, cols) });
        }
    });
}

fn even(x: &mut [f32], cols: usize, own: Option<&Norm>, centred: bool, eps: f32) {
    rows(x, cols, |_, r| {
        let mean = if centred { r.iter().sum::<f32>() / cols as f32 } else { 0.0 };
        let var = r.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / cols as f32;
        let s = 1.0 / (var + eps).sqrt();
        r.iter_mut().for_each(|v| *v = (*v - mean) * s);
        if let Some(o) = own {
            r.iter_mut().zip(&o.w).for_each(|(v, w)| *v *= w);
            if let Some(b) = &o.b {
                r.iter_mut().zip(b).for_each(|(v, b)| *v += b);
            }
        }
    });
}

fn erf(v: f32) -> f32 {
    let t = 1.0 / (1.0 + 0.327_591_1 * v.abs());
    let r = 1.0 - ((((1.061_405_4 * t - 1.453_152) * t + 1.421_413_8) * t - 0.284_496_74) * t + 0.254_829_6) * t * (-v * v).exp();
    if v < 0.0 { -r } else { r }
}

fn bend(act: Act, a: f32) -> f32 {
    match act {
        Act::Gelu => 0.5 * a * (1.0 + erf(a * std::f32::consts::FRAC_1_SQRT_2)),
        Act::Tanh => 0.5 * a * (1.0 + (0.797_884_6 * (a + 0.044_715 * a * a * a)).tanh()),
        Act::Quick => a / (1.0 + (-1.702 * a).exp()),
        Act::Silu => a / (1.0 + (-a).exp()),
    }
}

fn swing(x: &mut [f32], stride: usize, heads: usize, hd: usize, turns: &[f32], turn: Turn) {
    let half = hd / 2;
    let q = half / 2;
    rows(x, stride, |t, r| {
        let cs = &turns[t * hd..(t + 1) * hd];
        for h in 0..heads {
            let r = &mut r[h * hd..(h + 1) * hd];
            for p in 0..half {
                let (ia, ib) = match turn {
                    Turn::Pairs | Turn::Blocks => (2 * p, 2 * p + 1),
                    Turn::Axes => (p / q * half + p % q, p / q * half + p % q + q),
                    _ => (p, p + half),
                };
                let (c, s, a, b) = (cs[2 * p], cs[2 * p + 1], r[ia], r[ib]);
                r[ia] = a * c - b * s;
                r[ib] = a * s + b * c;
            }
        }
    });
}

#[inline(always)]
fn soft(row: &mut [f32]) {
    let m = row.iter().copied().fold(f32::MIN, f32::max);
    let mut sum = 0f32;
    for v in row.iter_mut() {
        let x = (*v - m).max(-80.0) * std::f32::consts::LOG2_E;
        let f = x.floor();
        let r = (x - f) * std::f32::consts::LN_2;
        let p = 1.0 + r * (1.0 + r * (0.5 + r * (0.166_666_67 + r * (0.041_666_67 + r * 0.008_333_334))));
        *v = p * f32::from_bits(((f as i32 + 127) << 23) as u32);
        sum += *v;
    }
    let s = 1.0 / sum;
    row.iter_mut().for_each(|v| *v *= s);
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,fma")]
unsafe fn soft_avx(row: &mut [f32]) {
    soft(row)
}

fn soften(row: &mut [f32]) {
    #[cfg(target_arch = "x86_64")]
    if std::is_x86_feature_detected!("avx2") && std::is_x86_feature_detected!("fma") {
        return unsafe { soft_avx(row) };
    }
    soft(row)
}

fn attend(q: &[f32], k: &[f32], v: &[f32], dim: usize, heads: usize, scale: f32, windows: &[(usize, usize)], out: &mut [f32]) {
    let hd = dim / heads;
    let to = Out(out.as_mut_ptr());
    for (from, m) in windows.iter().copied() {
        let mut keys = vec![0f32; heads * m * hd];
        let mut vals = vec![0f32; heads * m * hd];
        let (kp, vp) = (Out(keys.as_mut_ptr()), Out(vals.as_mut_ptr()));
        crate::pool::get().run(heads, |h| {
            let (ks, vs) = unsafe { (kp.part(h * m * hd, m * hd), vp.part(h * m * hd, m * hd)) };
            for i in 0..m {
                let at = (from + i) * dim + h * hd;
                ks[i * hd..(i + 1) * hd].copy_from_slice(&k[at..at + hd]);
                for d in 0..hd {
                    vs[d * m + i] = v[at + d];
                }
            }
        });
        const STEP: usize = 32;
        let parts = m.div_ceil(STEP);
        crate::pool::get().run(heads * parts, |job| {
            let (h, i) = (job / parts, job % parts * STEP);
            let many = STEP.min(m - i);
            let mut s = vec![0f32; many * m];
            let mut o = vec![0f32; many * hd];
            block(&q[(from + i) * dim + h * hd..], dim, many, &keys[h * m * hd..(h + 1) * m * hd], m, hd, &mut s, m);
            for r in s.chunks_exact_mut(m) {
                r.iter_mut().for_each(|v| *v *= scale);
                soften(r);
            }
            block(&s, m, many, &vals[h * m * hd..(h + 1) * m * hd], hd, m, &mut o, hd);
            for (r, o) in o.chunks_exact(hd).enumerate() {
                unsafe { to.part((from + i + r) * dim + h * hd, hd) }.copy_from_slice(o);
            }
        });
    }
}

fn add(x: &mut [f32], y: &[f32], cols: usize) {
    rows(x, cols, |r, to| to.iter_mut().zip(&y[r * cols..]).for_each(|(a, b)| *a += b));
}

fn on_cpu(t: &GT, f: &Form, x: &mut [f32], n: usize, turns: &[f32], windows: &[(usize, usize)]) -> Result<(), String> {
    let (dim, hd) = (f.dim, f.dim / f.heads);
    let whole = [(0, n)];
    for i in 0..f.layers {
        let l = Layer::read(t, i, false)?;
        let mut y = x.to_vec();
        even(&mut y, dim, Some(&l.ln1), l.ln1.b.is_some(), f.eps);
        let (mut q, mut k, mut v) = (lin(&y, n, &l.q), lin(&y, n, &l.k), lin(&y, n, &l.v));
        if let Some(own) = &l.qn {
            even(&mut q, hd, Some(own), own.b.is_some(), f.eps);
        }
        if let Some(own) = &l.kn {
            even(&mut k, hd, Some(own), own.b.is_some(), f.eps);
        }
        if f.even {
            even(&mut v, hd, None, false, f.eps);
        }
        if f.turn != Turn::No {
            swing(&mut q, dim, f.heads, hd, turns, f.turn);
            swing(&mut k, dim, f.heads, hd, turns, f.turn);
        }
        let all = f.every == 0 || windows.len() < 2 || (i + 1) % f.every == 0 || f.from == 1 && i + 1 == f.layers;
        attend(&q, &k, &v, dim, f.heads, if f.even { 1.0 } else { 1.0 / (hd as f32).sqrt() }, if all { &whole } else { windows }, &mut y);
        let mut o = lin(&y, n, &l.out);
        if let Some(own) = &l.after {
            even(&mut o, dim, Some(own), own.b.is_some(), f.eps);
        }
        add(x, &o, dim);
        y.copy_from_slice(x);
        even(&mut y, dim, Some(&l.ln2), l.ln2.b.is_some(), f.eps);
        let mut up = lin(&y, n, &l.up);
        let gate = l.gate.as_ref().map(|g| lin(&y, n, g));
        rows(&mut up, l.up.rows, |r, to| match &gate {
            Some(g) => to.iter_mut().zip(&g[r * l.up.rows..]).for_each(|(a, g)| {
                *a *= bend(f.act, *g);
                if f.clamp > 0.0 {
                    *a = a.clamp(-f.clamp, f.clamp);
                }
            }),
            None => to.iter_mut().for_each(|a| *a = bend(f.act, *a)),
        });
        let mut o = lin(&up, n, &l.down);
        if let Some(own) = &l.last {
            even(&mut o, dim, Some(own), own.b.is_some(), f.eps);
        }
        add(x, &o, dim);
    }
    Ok(())
}

struct Held {
    w: GpuWeight,
    b: Option<u64>,
    ends: Option<(u64, u64)>,
}

fn hold(t: &GT, g: &mut Gpu, s: &mut Slot, l: &Lin) -> Result<Held, String> {
    let w = match &l.raw {
        Some((name, from)) => {
            let i = t.info(name)?;
            let rb = GT::shape(i).2;
            let data = &t.data(i)[from * rb..(from + l.rows) * rb];
            if i.ggml_type == 8 {
                let (q, c) = crate::eyes::split8(l.rows, l.cols, rb, data);
                s.q8(g, l.rows, l.cols, &q, &c)?
            } else {
                s.data(g, i.ggml_type, l.rows, l.cols, rb, data)?
            }
        }
        None => s.data(g, 0, l.rows, l.cols, l.cols * 4, as_bytes(&l.w))?,
    };
    Ok(Held {
        w,
        b: l.b.as_ref().map(|b| s.floats(g, b)).transpose()?,
        ends: match l.ends {
            Some([a, b, c, d]) => Some((s.floats(g, &[a, b])?, s.floats(g, &[c, d])?)),
            None => None,
        },
    })
}

fn pass(g: &mut Gpu, l: &Held, from: u64, to: u64, spare: u64, n: usize, cols: usize) {
    let from = match l.ends {
        Some((a, _)) => {
            ew(g, 12, from, spare, a, n * cols, cols, 1.0);
            g.barrier();
            spare
        }
        None => from,
    };
    mm(g, &l.w, from, to, n, cols);
    g.barrier();
    if let Some(b) = l.b {
        ew(g, 4, to, 0, b, n * l.w.rows, l.w.rows, 1.0);
    }
    if let Some((_, b)) = l.ends {
        ew(g, 12, to, to, b, n * l.w.rows, l.w.rows, 1.0);
    }
    g.barrier();
}

type Own = (Option<u64>, Option<u64>, Option<u64>);

fn own(g: &mut Gpu, s: &mut Slot, n: &Norm) -> Result<Own, String> {
    Ok(match &n.b {
        Some(b) => (None, Some(s.floats(g, &n.w.iter().map(|v| v - 1.0).collect::<Vec<f32>>())?), Some(s.floats(g, b)?)),
        None => (Some(s.floats(g, &n.w)?), None, None),
    })
}

fn level(g: &mut Gpu, from: u64, to: u64, o: Own, n: usize, cols: usize, eps: f32) {
    norm(g, from, to, o.0, o.1, n, cols, cols, cols, if o.2.is_some() { 2 } else { 0 }, false, eps);
    if let Some(b) = o.2 {
        ew(g, 4, to, 0, b, n * cols, cols, 1.0);
    }
}

fn on_card(t: &GT, f: &Form, gi: usize, x0: &mut [f32], n: usize, turns: &[f32], windows: &[(usize, usize)]) -> Result<(), String> {
    let (dim, heads, hd) = (f.dim, f.heads, f.dim / f.heads);
    let look = crate::eyes::look_of(hd)?;
    let first = Layer::read(t, 0, true)?;
    let ff = first.up.rows;
    if f.act == Act::Quick || first.gate.is_some() && !matches!(f.act, Act::Silu | Act::Tanh) {
        return Err("this activation runs on the processor".into());
    }
    let mut g = Gpu::plain(gi, false)?;
    g.add_pipelines(&[("mm", crate::gpu::MM), ("ix_norm", crate::gpu::IX_NORM), ("ix_rope", crate::gpu::IX_ROPE), ("ix_ew", crate::gpu::IX_EW), look])?;
    let g = &mut g;
    let (x, y, o, s) = (Buf::new(g, n * dim)?, Buf::new(g, n * dim)?, Buf::new(g, n * dim)?, Buf::new(g, (n * dim).max(PIECE * ff))?);
    let (q, k, v) = (Buf::new(g, n * dim)?, Buf::new(g, n * dim)?, Buf::new(g, n * dim)?);
    let (up, gate) = (Buf::new(g, PIECE * ff)?, Buf::new(g, PIECE * ff)?);
    let cs = Buf::new(g, n * hd)?;
    cs.put(g, turns)?;
    x.put(g, x0)?;
    let mut slot = Slot::new(g, [Some(&first.q), Some(&first.k), Some(&first.v), Some(&first.out), Some(&first.up), Some(&first.down), first.gate.as_ref()].iter().flatten().map(|l| l.bytes(t)).sum::<u64>() + (4 << 20))?;
    let mut next = Some(first);
    let whole = [(0, n)];
    for i in 0..f.layers {
        slot.reset();
        let l = match next.take() {
            Some(l) => l,
            None => Layer::read(t, i, true)?,
        };
        let s1 = &mut slot;
        let (lq, lk, lv, lo) = (hold(t, g, s1, &l.q)?, hold(t, g, s1, &l.k)?, hold(t, g, s1, &l.v)?, hold(t, g, s1, &l.out)?);
        let (lu, ld) = (hold(t, g, s1, &l.up)?, hold(t, g, s1, &l.down)?);
        let lg = l.gate.as_ref().map(|w| hold(t, g, s1, w)).transpose()?;
        let (n1, n2) = (own(g, s1, &l.ln1)?, own(g, s1, &l.ln2)?);
        let mut opt = |g: &mut Gpu, n: &Option<Norm>| n.as_ref().map(|n| own(g, s1, n)).transpose();
        let (qn, kn, after, last) = (opt(g, &l.qn)?, opt(g, &l.kn)?, opt(g, &l.after)?, opt(g, &l.last)?);
        let ends = if f.clamp > 0.0 { Some(slot.floats(g, &[-f.clamp, f.clamp])?) } else { None };
        level(g, x.a, y.a, n1, n, dim, f.eps);
        for (l, to) in [(&lq, &q), (&lk, &k), (&lv, &v)] {
            pass(g, l, y.a, to.a, s.a, n, dim);
        }
        for (own, part) in [(qn, &q), (kn, &k)] {
            if let Some(own) = own {
                level(g, part.a, part.a, own, n * heads, hd, f.eps);
            }
        }
        if f.even {
            norm(g, v.a, v.a, None, None, n * heads, hd, hd, hd, 0, false, f.eps);
        }
        if f.turn != Turn::No {
            let mode = match f.turn {
                Turn::Pairs | Turn::Blocks => 0,
                Turn::Axes => 2,
                _ => 1,
            };
            for part in [&q, &k] {
                let push = Push::new().addr(part.a).addr(cs.a).u32(n as u32).u32(heads as u32).u32(dim as u32).u32((hd / 2) as u32).u32(mode);
                let (gx, gy) = grid(n * heads * (hd / 2), 256);
                g.dispatch2("ix_rope", &push, gx, gy);
            }
        }
        g.barrier();
        g.submit_wait()?;
        let all = f.every == 0 || windows.len() < 2 || (i + 1) % f.every == 0 || f.from == 1 && i + 1 == f.layers;
        let scale = if f.even { 1.0 } else { 1.0 / (hd as f32).sqrt() };
        for (from, m) in if all { &whole[..] } else { windows } {
            let per = (heads * 60_000_000 / (m * m).max(1)).clamp(1, heads);
            for h in (0..heads).step_by(per) {
                let at = from * dim + h * hd;
                let push = Push::new().addr(q.at(at)).addr(k.at(at)).addr(v.at(at)).addr(o.at(at)).u32(*m as u32).u32((dim / 4) as u32).u32((dim / 4) as u32).u32(heads as u32).f32(scale);
                g.dispatch2(look.0, &push, m.div_ceil(64) as u32, per.min(heads - h) as u32);
                g.barrier();
                g.submit_wait()?;
            }
        }
        pass(g, &lo, o.a, y.a, s.a, n, dim);
        if let Some(own) = after {
            level(g, y.a, y.a, own, n, dim, f.eps);
        }
        ew(g, 2, x.a, y.a, 0, n * dim, dim, 1.0);
        level(g, x.a, y.a, n2, n, dim, f.eps);
        for c in (0..n).step_by(PIECE) {
            let many = (n - c).min(PIECE);
            pass(g, &lu, y.at(c * dim), up.a, s.a, many, dim);
            if let Some(lg) = &lg {
                pass(g, lg, y.at(c * dim), gate.a, s.a, many, dim);
                if f.act == Act::Silu {
                    ew(g, 8, gate.a, up.a, up.a, many * ff, ff, 1.0);
                } else {
                    ew(g, 11, gate.a, up.a, 0, many * ff, ff, 1.0);
                }
                if let Some(e) = ends {
                    ew(g, 12, up.a, up.a, e, many * ff, ff, 1.0);
                }
            } else {
                ew(g, match f.act { Act::Tanh => 3, Act::Silu => 7, _ => 13 }, up.a, 0, 0, many * ff, ff, 1.0);
            }
            pass(g, &ld, up.a, o.at(c * dim), s.a, many, ff);
        }
        if let Some(own) = last {
            level(g, o.a, o.a, own, n, dim, f.eps);
        }
        ew(g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
    }
    let back = g.download_f32(x.b, 0, n * dim)?;
    if back.iter().any(|v| !v.is_finite()) {
        return Err("the picture could not be read on this graphics card".into());
    }
    x0.copy_from_slice(&back);
    Ok(())
}

fn placed(t: &GT, f: &Form, spot: &[(usize, usize)], pw: usize, ph: usize, x: &mut [f32]) -> Result<(), String> {
    if f.side == 0 {
        return Ok(());
    }
    let table = t.f32s("v.position_embd.weight")?;
    let (side, dim) = (f.side, f.dim);
    if table.len() == 2 * side * dim {
        rows(x, dim, |k, r| {
            let (y, x) = spot[k];
            for (axis, p) in [(0, x), (1, y)] {
                let from = (axis * side + p.min(side - 1)) * dim;
                r.iter_mut().zip(&table[from..from + dim]).for_each(|(a, b)| *a += b);
            }
        });
        return Ok(());
    }
    let skip = (table.len() / dim - side * side) * dim;
    let table = &table[skip..];
    let along = |i: usize, all: usize| -> Vec<(usize, f32)> {
        if f.corners {
            let p = if all > 1 { i as f32 * (side - 1) as f32 / (all - 1) as f32 } else { 0.0 };
            let a = p.floor() as usize;
            return vec![(a, 1.0 - (p - a as f32)), ((a + 1).min(side - 1), p - a as f32)];
        }
        if all == side {
            return vec![(i, 1.0)];
        }
        let scale = side as f32 / all as f32;
        let (c, reach) = ((i as f32 + 0.5) * scale, if f.from == 1 { 1.0 } else { scale.max(1.0) });
        let mut v: Vec<(usize, f32)> = ((c - reach).floor().max(0.0) as usize..((c + reach).ceil() as usize).min(side)).map(|k| (k, (1.0 - ((k as f32 + 0.5 - c) / reach).abs()).max(0.0))).collect();
        if f.from == 0 {
            let sum: f32 = v.iter().map(|a| a.1).sum::<f32>().max(1e-9);
            v.iter_mut().for_each(|a| a.1 /= sum);
        }
        v
    };
    let (ys, xs): (Vec<_>, Vec<_>) = ((0..ph).map(|i| along(i, ph)).collect(), (0..pw).map(|i| along(i, pw)).collect());
    rows(x, dim, |k, r| {
        let (y, x) = spot[k];
        for (ty, fy) in &ys[y] {
            for (tx, fx) in &xs[x] {
                let from = (ty * side + tx) * dim;
                r.iter_mut().zip(&table[from..from + dim]).for_each(|(a, b)| *a += b * fy * fx);
            }
        }
    });
    Ok(())
}

fn finish(t: &GT, f: &Form, x: Vec<f32>, gw: usize, gh: usize) -> Result<Sight, String> {
    let (dim, m, words) = (f.dim, f.merge, gw * gh);
    let mut x = x;
    let mut early = Vec::new();
    let mut late = Vec::new();
    for name in ["v.post_ln", "mm.pre_norm", "mm.input_norm"] {
        if let Some(n) = Norm::read(t, name) {
            if n.w.len() == dim { early.push(n) } else { late.push(n) }
        }
    }
    for n in &early {
        even(&mut x, dim, Some(n), n.b.is_some(), f.eps);
    }
    let pw = gw * m;
    let four = dim * m * m;
    let mut cols;
    let mut y;
    if f.pool {
        let shift = t.f32s("v.std_bias").ok().zip(t.f32s("v.std_scale").ok());
        let loud = (dim as f32).sqrt() / (m * m) as f32;
        (cols, y) = (dim, vec![0f32; words * dim]);
        rows(&mut y, dim, |k, to| {
            for p in 0..m * m {
                let at = ((k / gw * m + p / m) * pw + k % gw * m + p % m) * dim;
                to.iter_mut().zip(&x[at..at + dim]).for_each(|(a, b)| *a += b * loud);
            }
            if let Some((bias, scale)) = &shift {
                to.iter_mut().zip(bias.iter().zip(scale)).for_each(|(a, (b, s))| *a = (*a - b) * s);
            }
        });
        even(&mut y, dim, None, false, f.eps);
    } else {
        (cols, y) = (four, vec![0f32; words * four]);
        rows(&mut y, four, |k, to| {
            for p in 0..m * m {
                let (r, c) = if f.order == Order::Columns { (p % m, p / m) } else { (p / m, p % m) };
                let from = &x[((k / gw * m + r) * pw + k % gw * m + c) * dim..][..dim];
                if f.order == Order::Channels {
                    from.iter().enumerate().for_each(|(d, v)| to[d * m * m + p] = *v);
                } else {
                    to[p * dim..(p + 1) * dim].copy_from_slice(from);
                }
            }
        });
    }
    for n in &late {
        even(&mut y, cols, Some(n), n.b.is_some(), f.eps);
    }
    let mut steps: Vec<(String, bool)> = Vec::new();
    for n in ["mm.patch_merger", "mm.model.fc"] {
        if t.info(&format!("{n}.weight")).is_ok() {
            steps.push((n.to_string(), false));
        }
    }
    let after = Norm::read(t, "mm.post_norm");
    for n in 0..8 {
        for name in [format!("mm.{n}"), format!("mm.model.mlp.{n}")] {
            if t.info(&format!("{name}.weight")).is_ok() {
                let bent = steps.iter().any(|s| s.0 != "mm.patch_merger" && !s.0.is_empty());
                steps.push((name, bent));
            }
        }
    }
    let gated = t.info("mm.gate.weight").is_ok();
    if t.info("mm.up.weight").is_ok() && !gated {
        steps.push(("mm.up".into(), false));
        steps.push(("mm.down".into(), true));
    }
    if t.info("mm.input_projection.weight").is_ok() {
        steps.push(("mm.input_projection".into(), false));
    }
    if steps.is_empty() {
        return Err("this vision file has no way into the model".into());
    }
    for (name, bent) in steps {
        let size = t.info(&format!("{name}.weight"))?;
        if size.dims.len() == 1 {
            let n = Norm::read(t, &name).ok_or("a part of the vision file is missing")?;
            even(&mut y, cols, Some(&n), n.b.is_some(), f.eps);
            continue;
        }
        if bent {
            rows(&mut y, cols, |_, r| r.iter_mut().for_each(|a| *a = bend(f.between, *a)));
        }
        let l = Lin::read(t, &name)?;
        if l.cols != cols {
            return Err(format!("the vision file does not fit together at {name}"));
        }
        y = lin(&y, words, &l);
        cols = l.rows;
    }
    if gated {
        if let Some(n) = &after {
            even(&mut y, cols, Some(n), n.b.is_some(), f.eps);
            rows(&mut y, cols, |_, r| r.iter_mut().for_each(|a| *a = bend(Act::Gelu, *a)));
        }
        let (up, gate, down) = (Lin::read(t, "mm.up")?, Lin::read(t, "mm.gate")?, Lin::read(t, "mm.down")?);
        let mut u = lin(&y, words, &up);
        let g = lin(&y, words, &gate);
        rows(&mut u, up.rows, |r, to| to.iter_mut().zip(&g[r * up.rows..]).for_each(|(a, g)| {
            *a *= bend(Act::Silu, *g);
            if f.clamp > 0.0 {
                *a = a.clamp(-f.clamp, f.clamp);
            }
        }));
        y = lin(&u, words, &down);
        cols = down.rows;
    }
    if f.from == 1 {
        even(&mut y, cols, None, false, 1e-5);
    }
    if y.iter().any(|v| !v.is_finite()) {
        return Err("the picture could not be read".into());
    }
    Ok(Sight { gw, gh, dim: cols, emb: y })
}

pub fn see(t: &GT, f: &Form, card: Option<usize>, rgb: &[u8], w: usize, h: usize, (gw, gh): (usize, usize)) -> Result<Sight, String> {
    let (patch, dim, cell) = (f.patch, f.dim, 3 * f.patch * f.patch);
    let (pw, ph) = (gw * f.merge, gh * f.merge);
    let seen = resize(rgb, w, h, pw * patch, ph * patch);
    let mut spot = Vec::with_capacity(pw * ph);
    let mut windows = Vec::new();
    let step = if f.window > 0 { f.window } else { pw.max(ph).max(1) };
    let lead = f.class as usize;
    for wy in (0..ph).step_by(step) {
        for wx in (0..pw).step_by(step) {
            let from = spot.len();
            for y in wy..(wy + step).min(ph) {
                spot.extend((wx..(wx + step).min(pw)).map(|x| (y, x)));
            }
            windows.push((lead + from, spot.len() - from));
        }
    }
    let n = spot.len();
    let mut px = vec![0f32; n * cell];
    rows(&mut px, cell, |k, to| {
        let (y, x) = spot[k];
        for r in 0..patch {
            for c in 0..patch {
                let at = ((y * patch + r) * pw * patch + x * patch + c) * 3;
                for ch in 0..3 {
                    to[ch * patch * patch + r * patch + c] = (seen[at + ch] / 255.0 - f.mean[ch]) / f.std[ch];
                }
            }
        }
    });
    let mut first = Lin::read(t, "v.patch_embd")?;
    if let Ok(more) = t.f32s("v.patch_embd.weight.1") {
        first.w.iter_mut().zip(&more).for_each(|(a, b)| *a += b);
    }
    if let Some(own) = Norm::read(t, "v.patch_norm.1") {
        even(&mut px, cell, Some(&own), own.b.is_some(), f.eps);
    }
    let mut x = lin(&px, n, &first);
    drop(px);
    if let Some(own) = Norm::read(t, "v.patch_norm.2") {
        even(&mut x, dim, Some(&own), own.b.is_some(), f.eps);
    }
    placed(t, f, &spot, pw, ph, &mut x)?;
    if let Some(own) = Norm::read(t, "v.patch_norm.3") {
        even(&mut x, dim, Some(&own), own.b.is_some(), f.eps);
    }
    if f.class {
        let mut all = t.f32s("v.class_embd")?;
        let own = t.f32s("v.class_position_embd.weight").or_else(|_| t.f32s("v.position_embd.weight").map(|v| if v.len() / dim > f.side * f.side { v[..dim].to_vec() } else { Vec::new() }));
        all.iter_mut().zip(own.unwrap_or_default()).for_each(|(a, b)| *a += b);
        all.extend(x);
        x = all;
    }
    if let Some(own) = Norm::read(t, "v.pre_ln") {
        even(&mut x, dim, Some(&own), own.b.is_some(), f.eps);
    }
    let hd = dim / f.heads;
    let mut turns = Vec::with_capacity((n + lead) * hd);
    for _ in 0..lead * hd / 2 {
        turns.extend([1.0f32, 0.0]);
    }
    for (y, x) in &spot {
        let axes = if f.across { [*x, *y] } else { [*y, *x] };
        for (axis, p) in axes.into_iter().enumerate() {
            for i in 0..hd / 4 {
                let rate = if matches!(f.turn, Turn::Pairs | Turn::Mixed) { (4.0 * i as f64 + 2.0 * axis as f64) / hd as f64 } else { 2.0 * i as f64 / (hd / 2) as f64 };
                let a = (p + f.from) as f64 * f.base.powf(-rate);
                turns.extend([a.cos() as f32, a.sin() as f32]);
            }
        }
    }
    if f.layers > 0 {
        let done = match card {
            Some(gi) => on_card(t, f, gi, &mut x, n + lead, &turns, &windows),
            None => Err(String::new()),
        };
        if let Err(e) = done {
            if !e.is_empty() {
                crate::ipc::log("info", format!("the picture is read on the processor: {e}"));
            }
            on_cpu(t, f, &mut x, n + lead, &turns, &windows)?;
        }
    }
    let mut flat = vec![0f32; n * dim];
    for (k, (y, c)) in spot.iter().enumerate() {
        flat[(y * pw + c) * dim..(y * pw + c + 1) * dim].copy_from_slice(&x[(lead + k) * dim..(lead + k + 1) * dim]);
    }
    drop(x);
    finish(t, f, flat, gw, gh)
}

type Stroke = ((f32, f32), (f32, f32));

pub fn number_picture(digits: &str, salt: u8) -> (Vec<u8>, usize, usize) {
    let strokes = |d: char| -> &'static [Stroke] {
        match d {
            '1' => &[((0.22, 0.32), (0.55, 0.0)), ((0.55, 0.0), (0.55, 1.4))],
            '4' => &[((0.72, 1.4), (0.72, 0.0)), ((0.72, 0.0), (0.02, 0.95)), ((0.02, 0.95), (0.98, 0.95))],
            _ => &[((0.05, 0.0), (0.92, 0.0)), ((0.92, 0.0), (0.35, 1.4))],
        }
    };
    let (w, h, s, step) = (512usize, 512usize, 84.0f32, 112.0f32);
    let (x0, y0) = ((w as f32 - step * digits.len() as f32 + step - s) / 2.0, (h as f32 - 1.4 * s) / 2.0);
    let mut rgb = vec![255u8; w * h * 3];
    for y in 0..h {
        for x in 0..w {
            let far = digits.chars().enumerate().flat_map(|(k, d)| strokes(d).iter().map(move |l| (k, l))).map(|(k, (a, b))| {
                let at = |p: &(f32, f32)| (x0 + k as f32 * step + p.0 * s, y0 + p.1 * s);
                let (a, b) = (at(a), at(b));
                let (dx, dy, px, py) = (b.0 - a.0, b.1 - a.1, x as f32 + 0.5 - a.0, y as f32 + 0.5 - a.1);
                let t = ((px * dx + py * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                (px - t * dx).hypot(py - t * dy)
            }).fold(f32::MAX, f32::min);
            let ink = (8.0 - far).clamp(0.0, 1.0);
            rgb[(y * w + x) * 3..(y * w + x) * 3 + 3].fill((255.0 - 235.0 * ink) as u8);
        }
    }
    rgb[0] -= salt;
    (rgb, w, h)
}
