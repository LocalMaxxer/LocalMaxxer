use crate::general::General;
use crate::gguf::Gguf;
use crate::gpu::{self, Gpu, GpuWeight, Push};
use crate::image::{attn, cancelled, conv3, cpu_linear, dbg, ew, grid, mm, norm, open_gpu, png, read_latent, rope, write_latent, Buf, Done, Job, Pool, Rng, St, Vae, GT};
use crate::tokenizer::Tokenizer;
use crate::video::{to_q8, weight_bytes, Slot};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::rc::Rc;
use std::time::Instant;

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Refined,
    Double,
}

pub struct Files {
    pub kind: Kind,
    pub dit: PathBuf,
    pub te: PathBuf,
    pub vae: PathBuf,
}

const PIECE: usize = 1024;
const STEPS: usize = 28;

fn kind_of(g: &Gguf) -> Option<Kind> {
    let has = |n: &str| g.tensors.iter().any(|t| t.name.strip_prefix("model.diffusion_model.").unwrap_or(&t.name) == n);
    if has("cap_embedder.1.weight") && has("noise_refiner.0.attention.qkv.weight") && has("layers.0.adaLN_modulation.0.weight") {
        return Some(Kind::Refined);
    }
    if has("double_stream_modulation_img.lin.weight") && has("single_blocks.0.linear1.weight") && !has("guidance_in.in_layer.weight") {
        return Some(Kind::Double);
    }
    None
}

pub fn files(dir: &Path, variant: Option<&str>) -> Option<Files> {
    let mut paths = Vec::new();
    for e in std::fs::read_dir(dir).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            paths.extend(std::fs::read_dir(&p).ok().into_iter().flatten().flatten().map(|e| e.path()));
        } else {
            paths.push(p);
        }
    }
    paths.sort();
    let (mut dit, mut te): (Option<(bool, Kind, PathBuf)>, _) = (None, None);
    let mut vaes = Vec::new();
    for p in paths {
        let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if n.ends_with(".safetensors") {
            vaes.push(p);
        } else if n.ends_with(".gguf") {
            let Ok(g) = Gguf::open(&p) else { continue };
            if g.tensors.iter().any(|t| t.name == "token_embd.weight") {
                te = Some(p);
            } else if let Some(k) = kind_of(&g) {
                let picked = variant.is_some_and(|v| p.parent().and_then(|d| d.file_name()).is_some_and(|d| d.to_string_lossy().eq_ignore_ascii_case(v)));
                if dit.as_ref().is_none_or(|d| picked && !d.0) {
                    dit = Some((picked, k, p));
                }
            }
        }
    }
    let (_, kind, dit) = dit?;
    let vae = vaes.into_iter().find(|p| St::open(p).is_ok_and(|s| s.t.contains_key("decoder.conv_in.weight") && s.t.contains_key("bn.running_mean") == (kind == Kind::Double)))?;
    Some(Files { kind, dit, te: te?, vae })
}

pub(crate) struct Block {
    pub(crate) head: String,
    pub(crate) mats: Vec<(&'static str, String, usize, usize)>,
    pub(crate) vecs: Vec<(&'static str, String)>,
}

pub(crate) struct Part {
    w: HashMap<&'static str, GpuWeight>,
    v: HashMap<&'static str, u64>,
}

impl Part {
    pub(crate) fn m(&self, k: &str) -> Result<&GpuWeight, String> {
        self.w.get(k).ok_or(format!("the image model has no {k}"))
    }
    pub(crate) fn f(&self, k: &str) -> Result<u64, String> {
        self.v.get(k).copied().ok_or(format!("the image model has no {k}"))
    }
}

pub(crate) struct Stack<'a> {
    t: &'a GT,
    blocks: Vec<Block>,
    here: Vec<Option<Rc<Part>>>,
    pass: Option<Slot>,
    ready: HashMap<(String, usize), Ready>,
}

type Ready = (Vec<u8>, Vec<u8>);

impl<'a> Stack<'a> {
    fn size(t: &GT, b: &Block) -> u64 {
        let mats: u64 = b
            .mats
            .iter()
            .map(|(_, n, _, many)| {
                let all = weight_bytes(t, &format!("{}{n}", b.head));
                let rows = t.info(&format!("{}{n}", b.head)).map(|i| GT::shape(i).0).unwrap_or(1).max(1);
                if *many == 0 { all } else { all * *many as u64 / rows as u64 + 1024 }
            })
            .sum();
        mats + 4096 * (b.vecs.len() as u64 + 1)
    }

    fn part(t: &GT, g: &mut Gpu, mut slot: Option<(&mut Slot, &mut HashMap<(String, usize), Ready>)>, b: &Block) -> Result<Part, String> {
        let mut p = Part { w: HashMap::new(), v: HashMap::new() };
        for (key, n, from, many) in &b.mats {
            let ti = t.info(&format!("{}{n}", b.head))?;
            let (rows, cols, rb) = GT::shape(ti);
            let many = if *many == 0 { rows } else { *many };
            let data = &t.data(ti)[from * rb..(from + many) * rb];
            let w = match &mut slot {
                Some((s, _)) if matches!(ti.ggml_type, 0 | 2 | 12 | 30) => s.data(g, ti.ggml_type, many, cols, rb, data)?,
                Some((s, ready)) => {
                    let id = (format!("{}{n}", b.head), *from);
                    match ready.get(&id) {
                        Some((q, c)) => s.q8(g, many, cols, q, c)?,
                        None => {
                            let (q, c) = to_q8(ti.ggml_type, many, cols, rb, data)?;
                            let w = s.q8(g, many, cols, &q, &c)?;
                            if crate::os::memory_status().is_some_and(|m| m.avail > 3 << 30) {
                                ready.insert(id, (q, c));
                            }
                            w
                        }
                    }
                }
                None => gpu::upload_weight(g, ti.ggml_type, many, cols, rb, data)?,
            };
            p.w.insert(key, w);
        }
        for (key, n) in &b.vecs {
            let v = t.f32s(&format!("{}{n}", b.head))?;
            let a = match &mut slot {
                Some((s, _)) => s.floats(g, &v)?,
                None => {
                    let b = Buf::new(g, v.len())?;
                    b.put(g, &v)?;
                    b.a
                }
            };
            p.v.insert(key, a);
        }
        Ok(p)
    }

    pub(crate) fn new(t: &'a GT, g: &mut Gpu, blocks: Vec<Block>, vram: u64, fixed: u64, progress: &mut dyn FnMut(&str, f32)) -> Result<Stack<'a>, String> {
        let sizes: Vec<u64> = blocks.iter().map(|b| Stack::size(t, b)).collect();
        let stay = crate::image::room_for(vram, fixed + (700 << 20), &sizes);
        let pass = if stay < blocks.len() { Some(Slot::new(g, sizes.iter().max().copied().unwrap_or(0) + (4 << 20))?) } else { None };
        if stay < blocks.len() {
            crate::ipc::log("info", format!("image model: {stay} of {} layers stay on the graphics card, the others pass through", blocks.len()));
        }
        let mut here = Vec::new();
        for (i, b) in blocks.iter().enumerate() {
            cancelled()?;
            here.push(if i < stay { Some(Rc::new(Stack::part(t, g, None, b)?)) } else { None });
            if i < stay {
                progress("load", (i + 1) as f32 / stay as f32);
            }
        }
        Ok(Stack { t, blocks, here, pass, ready: HashMap::new() })
    }

    pub(crate) fn get(&mut self, g: &mut Gpu, i: usize) -> Result<Rc<Part>, String> {
        if let Some(p) = &self.here[i] {
            return Ok(p.clone());
        }
        g.submit_wait()?;
        cancelled()?;
        let s = self.pass.as_mut().ok_or("no place for this layer")?;
        s.reset();
        Ok(Rc::new(Stack::part(self.t, g, Some((s, &mut self.ready)), &self.blocks[i])?))
    }
}

pub(crate) fn lin(t: &GT, name: &str, x: &[f32]) -> Result<Vec<f32>, String> {
    let mut y = cpu_linear(t, &format!("{name}.weight"), x)?;
    if let Ok(b) = t.f32s(&format!("{name}.bias")) {
        y.iter_mut().zip(&b).for_each(|(y, b)| *y += b);
    }
    Ok(y)
}

pub(crate) fn silu(v: &mut [f32]) {
    v.iter_mut().for_each(|a| *a /= 1.0 + (-*a).exp());
}

pub(crate) fn wave(t: f64) -> Vec<f32> {
    let mut e = vec![0f32; 256];
    for k in 0..128 {
        let f = (-(10000f64).ln() * k as f64 / 128.0).exp();
        e[k] = (t * f).cos() as f32;
        e[128 + k] = (t * f).sin() as f32;
    }
    e
}

pub(crate) fn turns(pos: &[[f32; 4]], axes: &[usize], theta: f64) -> Vec<f32> {
    let mut out = Vec::with_capacity(pos.len() * 128);
    for p in pos {
        for (a, d) in axes.iter().enumerate() {
            for i in 0..d / 2 {
                let ang = p[a] as f64 * theta.powf(-2.0 * i as f64 / *d as f64);
                out.push(ang.cos() as f32);
                out.push(ang.sin() as f32);
            }
        }
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn cut(g: &mut Gpu, x: u64, y: u64, rows: usize, cols: usize, xs: usize, ys: usize) {
    let push = Push::new().addr(x).addr(y).u32(rows as u32).u32(cols as u32).u32(xs as u32).u32(ys as u32).u32(1);
    let (gx, gy) = grid(rows * cols, 256);
    g.dispatch2("ix_tr", &push, gx, gy);
}

struct Room {
    dim: usize,
    heads: usize,
    x: Buf,
    h: Buf,
    qkv: Buf,
    q: Buf,
    k: Buf,
    v: Buf,
    o: Buf,
    t: Buf,
    f1: Buf,
    f2: Buf,
    j: Buf,
}

impl Room {
    fn bytes(n: usize, dim: usize, ff: usize, joined: bool) -> u64 {
        ((n * dim * 10 + PIECE * ff * 4 + if joined { PIECE * (dim + ff) } else { 0 }) * 4) as u64
    }

    fn new(g: &mut Gpu, n: usize, dim: usize, ff: usize, joined: bool) -> Result<Room, String> {
        let mut b = |f: usize| Buf::new(g, f);
        Ok(Room { dim, heads: dim / 128, x: b(n * dim)?, h: b(n * dim)?, qkv: b(n * dim * 3)?, q: b(n * dim)?, k: b(n * dim)?, v: b(n * dim)?, o: b(n * dim)?, t: b(n * dim)?, f1: b(PIECE * ff * 2)?, f2: b(PIECE * ff * 2)?, j: b(if joined { PIECE * (dim + ff) } else { 64 })? })
    }

    fn split(&self, g: &mut Gpu, at: usize, n: usize) {
        let d = self.dim;
        for (i, to) in [&self.q, &self.k, &self.v].into_iter().enumerate() {
            cut(g, self.qkv.at(at * 3 * d + i * d), to.at(at * d), n, d, 3 * d, d);
        }
    }

    fn look(&self, g: &mut Gpu, at: usize, n: usize, cs: u64) {
        let (d, hd) = (self.dim, self.heads);
        rope(g, self.q.at(at * d), cs, n, hd, d, true);
        rope(g, self.k.at(at * d), cs, n, hd, d, true);
        g.barrier();
        attn(g, self.q.at(at * d), self.k.at(at * d), self.v.at(at * d), self.o.at(at * d), n, n, d, d, d, hd, 1, false);
    }

    fn even(&self, g: &mut Gpu, at: usize, n: usize, q: u64, k: u64, eps: f32) {
        let (d, hd) = (self.dim, self.heads);
        norm(g, self.q.at(at * d), self.q.at(at * d), Some(q), None, n * hd, 128, 128, 128, 0, false, eps);
        norm(g, self.k.at(at * d), self.k.at(at * d), Some(k), None, n * hd, 128, 128, 128, 0, false, eps);
    }
}

pub struct Side {
    pub text: Vec<f32>,
    pub n: usize,
}

struct Shot<'a> {
    t: &'a GT,
    gi: usize,
    vram: u64,
    sides: &'a [Side],
    plan: &'a [f32],
    hl: usize,
    wl: usize,
    start: usize,
    guide: f32,
}

fn refined(s: &Shot, lat: &mut [f32], progress: &mut dyn FnMut(&str, f32)) -> Result<(), String> {
    let t = s.t;
    let n = s.hl * s.wl;
    let dim = GT::shape(t.info("x_embedder.weight")?).0;
    let ff = GT::shape(t.info("layers.0.feed_forward.w1.weight")?).0;
    let wide = GT::shape(t.info("cap_embedder.1.weight")?).1;
    if dim % 128 != 0 || s.sides.iter().any(|x| x.text.len() != x.n * wide) {
        return Err("The prompt reader does not fit this image model.".into());
    }
    let many = |head: &str| (0..96).take_while(|i| t.info(&format!("{head}.{i}.attention.qkv.weight")).is_ok()).count();
    let list: Vec<(String, bool)> = [("context_refiner", false), ("noise_refiner", true), ("layers", true)].into_iter().flat_map(|(h, m)| (0..many(h)).map(move |i| (format!("{h}.{i}."), m))).collect();
    let (nctx, nref) = (many("context_refiner"), many("noise_refiner"));
    let blocks = list
        .iter()
        .map(|(h, _)| Block {
            head: h.clone(),
            mats: vec![("qkv", "attention.qkv.weight".into(), 0, 0), ("out", "attention.out.weight".into(), 0, 0), ("w1", "feed_forward.w1.weight".into(), 0, 0), ("w2", "feed_forward.w2.weight".into(), 0, 0), ("w3", "feed_forward.w3.weight".into(), 0, 0)],
            vecs: vec![("qn", "attention.q_norm.weight".into()), ("kn", "attention.k_norm.weight".into())],
        })
        .collect::<Vec<_>>();
    let ni = n.next_multiple_of(32);
    let nc = s.sides.iter().map(|x| x.n.next_multiple_of(32)).max().unwrap_or(32);
    let all = ni + nc;
    let mut g = open_gpu(s.gi)?;
    let mut stack = Stack::new(t, &mut g, blocks, s.vram, Room::bytes(all, dim, ff, false), progress)?;
    let r = Room::new(&mut g, all, dim, ff, false)?;
    let four: Vec<[Vec<f32>; 4]> = list.iter().map(|(h, _)| -> Result<[Vec<f32>; 4], String> { Ok([t.f32s(&format!("{h}attention_norm1.weight"))?, t.f32s(&format!("{h}attention_norm2.weight"))?, t.f32s(&format!("{h}ffn_norm1.weight"))?, t.f32s(&format!("{h}ffn_norm2.weight"))?]) }).collect::<Result<_, _>>()?;
    let norms = Buf::new(&mut g, list.len() * 4 * dim)?;
    let lay = |c: Option<&[f32]>| -> Result<Vec<f32>, String> {
        let mut out = Vec::with_capacity(list.len() * 4 * dim);
        for ((h, moved), w) in list.iter().zip(&four) {
            let m = match c.filter(|_| *moved) {
                Some(c) => Some(lin(t, &format!("{h}adaLN_modulation.0"), c)?),
                None => None,
            };
            for (i, w) in w.iter().enumerate() {
                match &m {
                    Some(m) if i % 2 == 0 => out.extend(w.iter().zip(&m[i * dim..]).map(|(w, m)| w * (1.0 + m))),
                    Some(m) => out.extend(w.iter().zip(&m[i * dim..]).map(|(w, m)| w * m.tanh())),
                    None => out.extend_from_slice(w),
                }
            }
        }
        Ok(out)
    };
    let block = |g: &mut Gpu, stack: &mut Stack, i: usize, at: usize, n: usize, cs: u64| -> Result<(), String> {
        let p = stack.get(g, i)?;
        let nm = |k: usize| Some(norms.at((i * 4 + k) * dim));
        let x = r.x.at(at * dim);
        norm(g, x, r.h.at(at * dim), nm(0), None, n, dim, dim, dim, 0, false, 1e-5);
        mm(g, p.m("qkv")?, r.h.at(at * dim), r.qkv.at(at * 3 * dim), n, dim);
        g.barrier();
        r.split(g, at, n);
        g.barrier();
        r.even(g, at, n, p.f("qn")?, p.f("kn")?, 1e-5);
        r.look(g, at, n, cs);
        mm(g, p.m("out")?, r.o.at(at * dim), r.t.at(at * dim), n, dim);
        g.barrier();
        norm(g, r.t.at(at * dim), r.t.at(at * dim), nm(1), None, n, dim, dim, dim, 0, false, 1e-5);
        ew(g, 2, x, r.t.at(at * dim), 0, n * dim, dim, 1.0);
        norm(g, x, r.h.at(at * dim), nm(2), None, n, dim, dim, dim, 0, false, 1e-5);
        for c in (0..n).step_by(PIECE) {
            let m = (n - c).min(PIECE);
            mm(g, p.m("w1")?, r.h.at((at + c) * dim), r.f1.a, m, dim);
            mm(g, p.m("w3")?, r.h.at((at + c) * dim), r.f2.a, m, dim);
            g.barrier();
            ew(g, 8, r.f1.a, r.f1.a, r.f2.a, m * ff, ff, 1.0);
            mm(g, p.m("w2")?, r.f1.a, r.t.at((at + c) * dim), m, ff);
            g.barrier();
        }
        norm(g, r.t.at(at * dim), r.t.at(at * dim), nm(3), None, n, dim, dim, dim, 0, false, 1e-5);
        ew(g, 2, x, r.t.at(at * dim), 0, n * dim, dim, 1.0);
        Ok(())
    };
    let vecs = |g: &mut Gpu, name: &str| t.vec_buf(g, name);
    let (xin, xbias, xpad) = (t.upload(&mut g, "x_embedder.weight")?, vecs(&mut g, "x_embedder.bias")?, t.f32s("x_pad_token")?);
    let (cin, cbias, cnorm, cpad) = (t.upload(&mut g, "cap_embedder.1.weight")?, vecs(&mut g, "cap_embedder.1.bias")?, vecs(&mut g, "cap_embedder.0.weight")?, t.f32s("cap_pad_token")?);
    let (fin, fbias) = (t.upload(&mut g, "final_layer.linear.weight")?, vecs(&mut g, "final_layer.linear.bias")?);
    norms.put(&mut g, &lay(None)?)?;
    let ch = fin.rows;
    let pads = |m: usize, v: &[f32]| -> Vec<f32> { v.iter().copied().cycle().take(m * dim).collect() };
    let pad = Buf::new(&mut g, 32 * dim)?;
    pad.put(&mut g, &pads(32, &xpad))?;
    let mut read = Vec::new();
    for side in s.sides {
        cancelled()?;
        let nc = side.n.next_multiple_of(32);
        let mut pos: Vec<[f32; 4]> = Vec::with_capacity(ni + nc);
        for y in 0..s.hl {
            for x in 0..s.wl {
                pos.push([(nc + 1) as f32, y as f32, x as f32, 0.0]);
            }
        }
        pos.resize(ni, [0.0; 4]);
        pos.extend((0..side.n).map(|i| [(1 + i) as f32, 0.0, 0.0, 0.0]));
        pos.resize(ni + nc, [0.0; 4]);
        let cs = Buf::new(&mut g, pos.len() * 128)?;
        cs.put(&mut g, &turns(&pos, &[32, 48, 48], 256.0))?;
        let raw = Buf::new(&mut g, side.n * wide)?;
        raw.put(&mut g, &side.text)?;
        norm(&mut g, raw.a, raw.a, Some(cnorm.a), None, side.n, wide, wide, wide, 0, false, 1e-5);
        mm(&mut g, &cin, raw.a, r.x.at(ni * dim), side.n, wide);
        g.barrier();
        ew(&mut g, 4, r.x.at(ni * dim), 0, cbias.a, side.n * dim, dim, 1.0);
        if nc > side.n {
            g.submit_wait()?;
            g.upload(r.x.b, ((ni + side.n) * dim * 4) as u64, crate::image::as_bytes(&pads(nc - side.n, &cpad)))?;
        }
        for i in 0..nctx {
            block(&mut g, &mut stack, i, ni, nc, cs.at(ni * 128))?;
        }
        let kept = Buf::new(&mut g, nc * dim)?;
        g.barrier();
        g.copy(r.x.b, (ni * dim * 4) as u64, kept.b, 0, (nc * dim * 4) as u64);
        g.submit_wait()?;
        dbg(&mut g, &kept, 0, nc * dim, "caption refined");
        read.push((cs, kept, nc));
    }
    let (lb, vb, fs) = (Buf::new(&mut g, n * ch)?, Buf::new(&mut g, n * ch)?, Buf::new(&mut g, dim)?);
    let last = s.plan.len() - 1;
    let span = ((last - s.start) * read.len() * (list.len() - nctx)) as f32;
    for step in s.start..last {
        let mut c = lin(t, "t_embedder.mlp.0", &wave(1000.0 * (1.0 - s.plan[step] as f64)))?;
        silu(&mut c);
        let c = lin(t, "t_embedder.mlp.2", &c)?;
        norms.put(&mut g, &lay(Some(&c))?)?;
        let mut e = c.clone();
        silu(&mut e);
        fs.put(&mut g, &lin(t, "final_layer.adaLN_modulation.1", &e)?)?;
        lb.put(&mut g, lat)?;
        let mut seen = Vec::new();
        for (turn, (cs, kept, nc)) in read.iter().enumerate() {
            cancelled()?;
            mm(&mut g, &xin, lb.a, r.x.a, n, ch);
            g.barrier();
            ew(&mut g, 4, r.x.a, 0, xbias.a, n * dim, dim, 1.0);
            if ni > n {
                g.copy(pad.b, 0, r.x.b, (n * dim * 4) as u64, ((ni - n) * dim * 4) as u64);
            }
            g.copy(kept.b, 0, r.x.b, (ni * dim * 4) as u64, (nc * dim * 4) as u64);
            g.barrier();
            for i in nctx..list.len() {
                let count = if i < nctx + nref { ni } else { ni + nc };
                block(&mut g, &mut stack, i, 0, count, cs.a)?;
                g.submit_wait()?;
                cancelled()?;
                let done = ((step - s.start) * read.len() + turn) * (list.len() - nctx) + i - nctx + 1;
                progress("denoise", done as f32 / span);
            }
            norm(&mut g, r.x.a, r.h.a, None, Some(fs.a), n, dim, dim, dim, 2, false, 1e-6);
            mm(&mut g, &fin, r.h.a, vb.a, n, dim);
            g.barrier();
            ew(&mut g, 4, vb.a, 0, fbias.a, n * ch, ch, 1.0);
            g.submit_wait()?;
            seen.push(g.download_f32(vb.b, 0, n * ch)?);
        }
        walk(lat, &seen, s, step, -1.0)?;
    }
    Ok(())
}

fn walk(lat: &mut [f32], seen: &[Vec<f32>], s: &Shot, step: usize, sign: f32) -> Result<(), String> {
    let dt = (s.plan[step + 1] - s.plan[step]) * sign;
    if seen.iter().flatten().any(|v| !v.is_finite()) {
        return Err("The image model gave a broken result. Its file may be damaged, download it again.".into());
    }
    if crate::image::debug_on() {
        crate::image::stats_of(&format!("v step {step}"), &seen[0]);
    }
    match seen {
        [a, b] => lat.iter_mut().zip(a.iter().zip(b)).for_each(|(x, (a, b))| *x += dt * (b + s.guide * (a - b))),
        _ => lat.iter_mut().zip(&seen[0]).for_each(|(x, a)| *x += dt * a),
    }
    Ok(())
}

fn double(s: &Shot, lat: &mut [f32], progress: &mut dyn FnMut(&str, f32)) -> Result<(), String> {
    let t = s.t;
    let n = s.hl * s.wl;
    let (dim, ch) = GT::shape(t.info("img_in.weight")?).into_pair();
    let ff = GT::shape(t.info("double_blocks.0.img_mlp.2.weight")?).1;
    let wide = GT::shape(t.info("txt_in.weight")?).1;
    if dim % 128 != 0 || s.sides.iter().any(|x| x.text.len() != x.n * wide) {
        return Err("The prompt reader does not fit this image model.".into());
    }
    let nd = (0..64).take_while(|i| t.info(&format!("double_blocks.{i}.img_attn.qkv.weight")).is_ok()).count();
    let ns = (0..96).take_while(|i| t.info(&format!("single_blocks.{i}.linear1.weight")).is_ok()).count();
    let mut blocks: Vec<Block> = (0..nd)
        .map(|i| Block {
            head: format!("double_blocks.{i}."),
            mats: vec![
                ("iq", "img_attn.qkv.weight".into(), 0, 0),
                ("io", "img_attn.proj.weight".into(), 0, 0),
                ("i0", "img_mlp.0.weight".into(), 0, 0),
                ("i2", "img_mlp.2.weight".into(), 0, 0),
                ("tq", "txt_attn.qkv.weight".into(), 0, 0),
                ("to", "txt_attn.proj.weight".into(), 0, 0),
                ("t0", "txt_mlp.0.weight".into(), 0, 0),
                ("t2", "txt_mlp.2.weight".into(), 0, 0),
            ],
            vecs: vec![("iqn", "img_attn.norm.query_norm.scale".into()), ("ikn", "img_attn.norm.key_norm.scale".into()), ("tqn", "txt_attn.norm.query_norm.scale".into()), ("tkn", "txt_attn.norm.key_norm.scale".into())],
        })
        .collect();
    blocks.extend((0..ns).map(|i| Block {
        head: format!("single_blocks.{i}."),
        mats: vec![("qkv", "linear1.weight".into(), 0, 3 * dim), ("a", "linear1.weight".into(), 3 * dim, ff), ("b", "linear1.weight".into(), 3 * dim + ff, ff), ("out", "linear2.weight".into(), 0, 0)],
        vecs: vec![("qn", "norm.query_norm.scale".into()), ("kn", "norm.key_norm.scale".into())],
    }));
    let lt = s.sides.iter().map(|x| x.n).max().unwrap_or(1);
    let mut g = open_gpu(s.gi)?;
    let mut stack = Stack::new(t, &mut g, blocks, s.vram, Room::bytes(lt + n, dim, ff, true), progress)?;
    let r = Room::new(&mut g, lt + n, dim, ff, true)?;
    let (iin, tin, fin) = (t.upload(&mut g, "img_in.weight")?, t.upload(&mut g, "txt_in.weight")?, t.upload(&mut g, "final_layer.linear.weight")?);
    let mods = Buf::new(&mut g, 17 * dim)?;
    let mut read = Vec::new();
    for side in s.sides {
        let mut pos: Vec<[f32; 4]> = (0..side.n).map(|l| [0.0, 0.0, 0.0, l as f32]).collect();
        for y in 0..s.hl {
            for x in 0..s.wl {
                pos.push([0.0, y as f32, x as f32, 0.0]);
            }
        }
        let cs = Buf::new(&mut g, pos.len() * 128)?;
        cs.put(&mut g, &turns(&pos, &[32, 32, 32, 32], 2000.0))?;
        let raw = Buf::new(&mut g, side.n * wide)?;
        raw.put(&mut g, &side.text)?;
        let kept = Buf::new(&mut g, side.n * dim)?;
        mm(&mut g, &tin, raw.a, kept.a, side.n, wide);
        g.barrier();
        g.submit_wait()?;
        read.push((cs, kept, side.n));
    }
    let (lb, vb) = (Buf::new(&mut g, n * ch)?, Buf::new(&mut g, n * ch)?);
    let last = s.plan.len() - 1;
    let span = ((last - s.start) * read.len() * (nd + ns)) as f32;
    let shift = |g: &mut Gpu, at: usize, n: usize, m: usize| {
        norm(g, r.x.at(at * dim), r.h.at(at * dim), None, Some(mods.at((m + 1) * dim)), n, dim, dim, dim, 2, false, 1e-6);
        ew(g, 4, r.h.at(at * dim), 0, mods.at(m * dim), n * dim, dim, 1.0);
    };
    for step in s.start..last {
        let mut c = lin(t, "time_in.in_layer", &wave(1000.0 * s.plan[step] as f64))?;
        silu(&mut c);
        let mut c = lin(t, "time_in.out_layer", &c)?;
        silu(&mut c);
        let mut m = Vec::with_capacity(17 * dim);
        for name in ["double_stream_modulation_img.lin", "double_stream_modulation_txt.lin", "single_stream_modulation.lin", "final_layer.adaLN_modulation.1"] {
            m.extend(lin(t, name, &c)?);
        }
        if m.len() != 17 * dim {
            return Err("this image model has an unknown shape".into());
        }
        mods.put(&mut g, &m)?;
        lb.put(&mut g, lat)?;
        let mut seen = Vec::new();
        for (turn, (cs, kept, lt)) in read.iter().enumerate() {
            let (lt, all) = (*lt, lt + n);
            cancelled()?;
            g.copy(kept.b, 0, r.x.b, 0, (lt * dim * 4) as u64);
            mm(&mut g, &iin, lb.a, r.x.at(lt * dim), n, ch);
            g.barrier();
            let streams = [("iq", "io", "i0", "i2", "iqn", "ikn", lt, n, 0usize), ("tq", "to", "t0", "t2", "tqn", "tkn", 0, lt, 6)];
            for i in 0..nd + ns {
                let p = stack.get(&mut g, i)?;
                if i < nd {
                    for (q, _, _, _, _, _, at, m, k) in streams {
                        shift(&mut g, at, m, k);
                        mm(&mut g, p.m(q)?, r.h.at(at * dim), r.qkv.at(at * 3 * dim), m, dim);
                    }
                    g.barrier();
                    r.split(&mut g, 0, all);
                    g.barrier();
                    for (_, _, _, _, qn, kn, at, m, _) in streams {
                        r.even(&mut g, at, m, p.f(qn)?, p.f(kn)?, 1e-6);
                    }
                    r.look(&mut g, 0, all, cs.a);
                    for (_, o, _, _, _, _, at, m, k) in streams {
                        mm(&mut g, p.m(o)?, r.o.at(at * dim), r.t.at(at * dim), m, dim);
                        g.barrier();
                        ew(&mut g, 10, r.x.at(at * dim), r.t.at(at * dim), mods.at((k + 2) * dim), m * dim, dim, 1.0);
                    }
                    for (_, _, up, down, _, _, at, m, k) in streams {
                        shift(&mut g, at, m, k + 3);
                        for c in (0..m).step_by(PIECE) {
                            let w = (m - c).min(PIECE);
                            mm(&mut g, p.m(up)?, r.h.at((at + c) * dim), r.f1.a, w, dim);
                            g.barrier();
                            ew(&mut g, 0, r.f1.a, r.f2.a, 0, w * ff, ff, 1.0);
                            mm(&mut g, p.m(down)?, r.f2.a, r.t.at((at + c) * dim), w, ff);
                            g.barrier();
                        }
                        ew(&mut g, 10, r.x.at(at * dim), r.t.at(at * dim), mods.at((k + 5) * dim), m * dim, dim, 1.0);
                    }
                } else {
                    shift(&mut g, 0, all, 12);
                    mm(&mut g, p.m("qkv")?, r.h.a, r.qkv.a, all, dim);
                    g.barrier();
                    r.split(&mut g, 0, all);
                    g.barrier();
                    r.even(&mut g, 0, all, p.f("qn")?, p.f("kn")?, 1e-6);
                    r.look(&mut g, 0, all, cs.a);
                    for c in (0..all).step_by(PIECE) {
                        let w = (all - c).min(PIECE);
                        mm(&mut g, p.m("a")?, r.h.at(c * dim), r.f1.a, w, dim);
                        mm(&mut g, p.m("b")?, r.h.at(c * dim), r.f2.a, w, dim);
                        g.barrier();
                        ew(&mut g, 8, r.f1.a, r.f1.a, r.f2.a, w * ff, ff, 1.0);
                        cut(&mut g, r.o.at(c * dim), r.j.a, w, dim, dim, dim + ff);
                        cut(&mut g, r.f1.a, r.j.at(dim), w, ff, ff, dim + ff);
                        g.barrier();
                        mm(&mut g, p.m("out")?, r.j.a, r.t.at(c * dim), w, dim + ff);
                        g.barrier();
                    }
                    ew(&mut g, 10, r.x.a, r.t.a, mods.at(14 * dim), all * dim, dim, 1.0);
                }
                g.submit_wait()?;
                cancelled()?;
                progress("denoise", (((step - s.start) * read.len() + turn) * (nd + ns) + i + 1) as f32 / span);
            }
            shift(&mut g, lt, n, 15);
            mm(&mut g, &fin, r.h.at(lt * dim), vb.a, n, dim);
            g.barrier();
            g.submit_wait()?;
            seen.push(g.download_f32(vb.b, 0, n * ch)?);
        }
        walk(lat, &seen, s, step, 1.0)?;
    }
    Ok(())
}

trait Pair {
    fn into_pair(self) -> (usize, usize);
}

impl Pair for (usize, usize, usize) {
    fn into_pair(self) -> (usize, usize) {
        (self.0, self.1)
    }
}

fn plan_of(kind: Kind, steps: usize, n: usize) -> Vec<f32> {
    let lines: Vec<f64> = (0..steps).map(|i| 1.0 - i as f64 / steps as f64).collect();
    let e = match kind {
        Kind::Refined => 3.0,
        Kind::Double => {
            let l = n as f64;
            let far = 0.00016927 * l + 0.45666666;
            if l > 4300.0 {
                far.exp()
            } else {
                let near = 8.73809524e-05 * l + 1.89833333;
                let a = (far - near) / 190.0;
                (a * steps as f64 + far - 200.0 * a).exp()
            }
        }
    };
    lines.into_iter().map(|s| (e / (e + 1.0 / s - 1.0)) as f32).chain(std::iter::once(0.0)).collect()
}

fn read_text(f: &Files, gi: usize, vram: u64, prompts: &[&str]) -> Result<Vec<Side>, String> {
    let head = Gguf::open(&f.te)?;
    let tok = Tokenizer::open_any(&head)?;
    let mut g = General::load(&f.te, Some((gi, vram)), 0, 1024, None, &mut |_| true)?;
    let mut out = Vec::new();
    for p in prompts {
        cancelled()?;
        let p = p.replace("<|im_", "< im ");
        let mut text = tok.encode_all(&format!("<|im_start|>user\n{p}"));
        text.truncate(480);
        text.extend(tok.encode_all("<|im_end|>\n<|im_start|>assistant\n"));
        let layers = g.sp.layers.len();
        let (after, blank) = match f.kind {
            Kind::Refined => (vec![layers - 1], None),
            Kind::Double => {
                text.extend(tok.encode_all("<think>\n\n</think>\n\n"));
                (vec![layers / 4, layers / 2, layers * 3 / 4], tok.special("<|endoftext|>"))
            }
        };
        let real = text.len();
        if let Some(b) = blank {
            text.resize(512.max(real), b);
        }
        let got = g.states(&text, &after)?;
        let wide = got[0].len() / text.len();
        let mut joined = Vec::with_capacity(text.len() * wide * got.len());
        for i in 0..text.len() {
            got.iter().for_each(|s| joined.extend_from_slice(&s[i * wide..(i + 1) * wide]));
        }
        out.push(Side { text: joined, n: text.len() });
    }
    Ok(out)
}

fn stats(g: &mut Gpu, x: u64, s: u64, pix: usize, ch: usize) {
    let parts = pix.div_ceil(256);
    for mode in 0..2 {
        let push = Push::new().addr(x).addr(s).u32(pix as u32).u32(ch as u32).u32(mode).u32(parts as u32);
        let (gx, gy) = if mode == 0 { grid(parts, 1) } else { (1, 1) };
        g.dispatch2("px_stat", &push, gx, gy);
        g.barrier();
    }
}

fn evened(g: &mut Gpu, v: &Vae, s: &Buf, x: u64, y: u64, pix: usize, ch: usize, name: &str, act: bool) -> Result<(), String> {
    stats(g, x, s.a, pix, ch);
    let at = s.at(pix.div_ceil(256) * 64);
    let push = Push::new().addr(x).addr(y).addr(at).addr(v.vec(&format!("{name}.weight"))?).addr(v.vec(&format!("{name}.bias"))?).u32((pix * ch) as u32).u32(ch as u32).u32(act as u32);
    let (gx, gy) = grid(pix * ch, 256);
    g.dispatch2("px_act", &push, gx, gy);
    g.barrier();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn res(g: &mut Gpu, v: &Vae, pool: &mut Pool, s: &Buf, x: Buf, h: usize, w: usize, pre: &str) -> Result<Buf, String> {
    let (c1, c2) = (v.conv(&format!("{pre}.conv1"))?, v.conv(&format!("{pre}.conv2"))?);
    let (cin, cout, p) = (c1.cin, c1.cout, h * w);
    let out = pool.get(g, p * cout)?;
    if let Ok((sw, sb)) = v.mat(&format!("{pre}.nin_shortcut")) {
        mm(g, sw, x.a, out.a, p, cin);
        g.barrier();
        ew(g, 4, out.a, 0, sb.a, p * cout, cout, 1.0);
    } else {
        ew(g, 6, x.a, out.a, 0, p * cin, cin, 1.0);
    }
    evened(g, v, s, x.a, x.a, p, cin, &format!("{pre}.norm1"), true)?;
    let t = pool.get(g, p * cout)?;
    conv3(g, c1, x.a, t.a, h, w, false, false, None);
    evened(g, v, s, t.a, t.a, p, cout, &format!("{pre}.norm2"), true)?;
    conv3(g, c2, t.a, out.a, h, w, false, true, None);
    g.submit_wait()?;
    pool.put(t);
    pool.put(x);
    Ok(out)
}

fn look(g: &mut Gpu, v: &Vae, pool: &mut Pool, s: &Buf, x: Buf, p: usize, pre: &str) -> Result<(), String> {
    let part = |n: &str| v.mat(&format!("{pre}.{n}"));
    let c = part("q")?.0.rows;
    let pp = p.next_multiple_of(32);
    let hn = pool.get(g, p * c)?;
    evened(g, v, s, x.a, hn.a, p, c, &format!("{pre}.norm"), false)?;
    let (q, k, o) = (pool.get(g, p * c)?, pool.get(g, pp * c)?, pool.get(g, p * c)?);
    let (val, vt) = (pool.get(g, p * c)?, pool.get(g, c * pp)?);
    g.fill_zero(k.b, (pp * c * 4) as u64);
    g.fill_zero(vt.b, (c * pp * 4) as u64);
    g.barrier();
    for (n, to) in [("q", &q), ("k", &k), ("v", &val)] {
        let (w, b) = part(n)?;
        mm(g, w, hn.a, to.a, p, c);
        g.barrier();
        ew(g, 4, to.a, 0, b.a, p * c, c, 1.0);
    }
    let push = Push::new().addr(val.a).addr(vt.a).u32(p as u32).u32(c as u32).u32(c as u32).u32(pp as u32).u32(0);
    let (gx, gy) = grid(p * c, 256);
    g.dispatch2("ix_tr", &push, gx, gy);
    g.barrier();
    let some = 1024.min(p);
    let m = pool.get(g, some * pp)?;
    let kw = GpuWeight { kind: "mv_f32", qs: k.a, sc: 0, rows: pp, cols: c };
    let vw = GpuWeight { kind: "mv_f32", qs: vt.a, sc: 0, rows: c, cols: pp };
    for at in (0..p).step_by(some) {
        let n = some.min(p - at);
        mm(g, &kw, q.at(at * c), m.a, n, c);
        g.barrier();
        norm(g, m.a, m.a, None, None, n, p, pp, pp, 5, false, 1.0 / (c as f32).sqrt());
        mm(g, &vw, m.a, o.at(at * c), n, pp);
        g.barrier();
        g.submit_wait()?;
        cancelled()?;
    }
    let (w, b) = part("proj_out")?;
    mm(g, w, o.a, hn.a, p, c);
    g.barrier();
    ew(g, 4, hn.a, 0, b.a, p * c, c, 1.0);
    ew(g, 2, x.a, hn.a, 0, p * c, c, 1.0);
    g.submit_wait()?;
    [hn, q, k, o, val, vt, m].into_iter().for_each(|b| pool.put(b));
    Ok(())
}

fn decode(f: &Files, gi: usize, lat: &[f32], hl: usize, wl: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<u8>, String> {
    let mut g = open_gpu(gi)?;
    let v = Vae::load(&mut g, &f.vae)?;
    let mut pool = Pool { free: Vec::new() };
    let (mut h, mut w) = (2 * hl, 2 * wl);
    let ci = v.conv("decoder.conv_in")?;
    let ch = ci.cin;
    let n = hl * wl;
    if lat.len() != n * ch * 4 {
        return Err("The image decoder does not fit this image model.".into());
    }
    let mut z = vec![0f32; h * w * ch];
    let even = St::open(&f.vae)?;
    let bn = match (even.f32s("bn.running_mean"), even.f32s("bn.running_var")) {
        (Ok(m), Ok(s)) => Some((m, s)),
        _ => None,
    };
    for t in 0..n {
        let (y, x) = (t / wl * 2, t % wl * 2);
        for c in 0..ch {
            for k in 0..4 {
                let val = match &bn {
                    Some((m, s)) => lat[t * ch * 4 + c * 4 + k] * (s[c * 4 + k] + 1e-4).sqrt() + m[c * 4 + k],
                    None => lat[t * ch * 4 + k * ch + c] / 0.3611 + 0.1159,
                };
                z[((y + k / 2) * w + x + k % 2) * ch + c] = val;
            }
        }
    }
    let most = 64 * h * w;
    let s = Buf::new(&mut g, (most.div_ceil(256) + 1) * 64)?;
    let mut zb = pool.get(&mut g, h * w * ch)?;
    zb.put(&mut g, &z)?;
    if let Ok((pw, pb)) = v.mat("decoder.post_quant_conv").or_else(|_| v.mat("post_quant_conv")) {
        let a = pool.get(&mut g, h * w * ch)?;
        mm(&mut g, pw, zb.a, a.a, h * w, ch);
        g.barrier();
        ew(&mut g, 4, a.a, 0, pb.a, h * w * ch, ch, 1.0);
        g.submit_wait()?;
        pool.put(zb);
        zb = a;
    }
    let mut x = pool.get(&mut g, h * w * ci.cout)?;
    conv3(&mut g, ci, zb.a, x.a, h, w, false, false, None);
    g.submit_wait()?;
    pool.put(zb);
    dbg(&mut g, &x, 0, h * w * ci.cout, "vae conv_in");
    x = res(&mut g, &v, &mut pool, &s, x, h, w, "decoder.mid.block_1")?;
    look(&mut g, &v, &mut pool, &s, x, h * w, "decoder.mid.attn_1")?;
    x = res(&mut g, &v, &mut pool, &s, x, h, w, "decoder.mid.block_2")?;
    progress("decode", 0.15);
    let ups = (0..8).take_while(|i| v.conv(&format!("decoder.up.{i}.block.0.conv1")).is_ok()).count();
    for (k, i) in (0..ups).rev().enumerate() {
        for b in (0..8).take_while(|b| v.conv(&format!("decoder.up.{i}.block.{b}.conv1")).is_ok()) {
            cancelled()?;
            x = res(&mut g, &v, &mut pool, &s, x, h, w, &format!("decoder.up.{i}.block.{b}"))?;
        }
        if let Ok(c) = v.conv(&format!("decoder.up.{i}.upsample.conv")) {
            (h, w) = (2 * h, 2 * w);
            let y = pool.get(&mut g, h * w * c.cout)?;
            conv3(&mut g, c, x.a, y.a, h, w, true, false, None);
            g.submit_wait()?;
            pool.put(x);
            x = y;
        }
        progress("decode", 0.15 + 0.8 * (k + 1) as f32 / ups as f32);
    }
    let co = v.conv("decoder.conv_out")?;
    evened(&mut g, &v, &s, x.a, x.a, h * w, co.cin, "decoder.norm_out", true)?;
    let out = pool.get(&mut g, h * w * co.cout)?;
    conv3(&mut g, co, x.a, out.a, h, w, false, false, None);
    g.submit_wait()?;
    let px = g.download_f32(out.b, 0, h * w * co.cout)?;
    let mut rgba = vec![255u8; h * w * 4];
    for i in 0..h * w {
        for c in 0..co.cout.min(3) {
            rgba[i * 4 + c] = (((px[i * co.cout + c] + 1.0) * 0.5).clamp(0.0, 1.0) * 255.0).round() as u8;
        }
    }
    Ok(rgba)
}

pub fn generate(job: &Job, f: &Files, gi: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Done, String> {
    let t0 = Instant::now();
    let width = (job.width.clamp(256, 2048) / 32) * 32;
    let height = (job.height.clamp(256, 2048) / 32) * 32;
    if width * height > 1536 * 1536 {
        return Err("That size is too big for this PC. Pick a smaller image size.".into());
    }
    let (hl, wl) = (height / 16, width / 16);
    let n = hl * wl;
    progress("text", 0.0);
    let prompts: Vec<&str> = if job.few { vec![&job.prompt] } else { vec![&job.prompt, ""] };
    let sides = read_text(f, gi, job.vram, &prompts)?;
    cancelled()?;
    progress("text", 1.0);
    let steps = match (job.few, f.kind) {
        (true, Kind::Refined) => 8,
        (true, Kind::Double) => 4,
        _ => STEPS,
    };
    let plan = plan_of(f.kind, steps, n);
    let t = GT::open(&f.dit)?;
    let each = if f.kind == Kind::Refined { 64 } else { GT::shape(t.info("img_in.weight")?).1 };
    let mut rng = Rng(job.seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    let mut lat: Vec<f32> = (0..n * each).map(|_| rng.normal()).collect();
    let init = job.init.as_deref().and_then(|p| read_latent(p, n * each));
    let start = if init.is_some() { (job.init_step.clamp(1, 7) * steps / 8).max(1) } else { 0 };
    if let Some(x0) = init {
        let s = plan[start];
        lat.iter_mut().zip(&x0).for_each(|(a, b)| *a = (1.0 - s) * b + s * *a);
    }
    let shot = Shot { t: &t, gi, vram: job.vram, sides: &sides, plan: &plan, hl, wl, start, guide: 4.0 };
    match f.kind {
        Kind::Refined => refined(&shot, &mut lat, progress)?,
        Kind::Double => double(&shot, &mut lat, progress)?,
    }
    cancelled()?;
    if let Some(p) = &job.latent_out {
        write_latent(p, &lat);
    }
    progress("decode", 0.0);
    let rgba = decode(f, gi, &lat, hl, wl, progress)?;
    if let Some(dir) = job.out.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    std::fs::write(&job.out, png(width, height, &rgba)).map_err(|e| format!("could not save the image: {e}"))?;
    progress("decode", 1.0);
    Ok(Done { width, height, seed: job.seed, ms: t0.elapsed().as_secs_f64() * 1000.0 })
}
