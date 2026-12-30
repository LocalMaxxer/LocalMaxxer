use crate::gguf::Gguf;
use crate::gpu::{self, Gpu, GpuWeight, Push};
use crate::image::{attn, conv3, dbg, ew, grid, mm, norm, open_gpu, rope, vae_attn, Buf, Conv, OutPtr, Pool, Rng, St, Vae, GT};
use crate::pics::{lin, silu, turns, wave, Block, Stack};
use crate::video::{cancelled, ramp, tiles, Clip, Job};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Instant;

const CH: usize = 48;
const CELL: usize = 4 * CH;
const TEXT: usize = 512;
const PIECE: usize = 1024;
const SHIFT: f64 = 5.0;
const FEW: usize = 4;
const MANY: usize = 24;
const GUIDE: f32 = 5.0;
const AVOID: &str = "overexposed, static, blurry, subtitles, watermark, painting, low quality, jpeg artifacts, ugly, deformed, extra fingers, bad hands, bad face, still picture, messy background";
const MEAN: [f32; CH] = [
    -0.2289, -0.0052, -0.1323, -0.2339, -0.2799, 0.0174, 0.1838, 0.1557, -0.1382, 0.0542, 0.2813, 0.0891, 0.1570, -0.0098, 0.0375, -0.1825, -0.2246, -0.1207, -0.0698, 0.5109, 0.2665, -0.2108, -0.2158, 0.2502, -0.2055, -0.0322, 0.1109, 0.1567, -0.0729, 0.0899, -0.2799, -0.1230, -0.0313, -0.1649, 0.0117, 0.0723,
    -0.2839, -0.2083, -0.0520, 0.3748, 0.0152, 0.1957, 0.1433, -0.2944, 0.3573, -0.0548, -0.1681, -0.0667,
];
const STD: [f32; CH] = [
    0.4765, 1.0364, 0.4514, 1.1677, 0.5313, 0.4990, 0.4818, 0.5013, 0.8158, 1.0344, 0.5894, 1.0901, 0.6885, 0.6165, 0.8454, 0.4978, 0.5759, 0.3523, 0.7135, 0.6804, 0.5833, 1.4146, 0.8986, 0.5659, 0.7069, 0.5338, 0.4889, 0.4917, 0.4069, 0.4999, 0.6866, 0.4093, 0.5709, 0.6065, 0.6415, 0.4944, 0.5726, 1.2042,
    0.5458, 1.6887, 0.3971, 1.0600, 0.3943, 0.5537, 0.5444, 0.4089, 0.7468, 0.7744,
];

pub struct Files {
    pub dit: PathBuf,
    pub te: PathBuf,
    pub vae: PathBuf,
}

pub fn dir() -> PathBuf {
    crate::runtime::models_dir().join("movies")
}

fn shape_of<'a>(g: &'a Gguf, name: &str) -> Option<&'a [u64]> {
    g.tensors.iter().find(|t| t.name.strip_prefix("model.diffusion_model.").unwrap_or(&t.name) == name).map(|t| &t.dims[..])
}

pub fn files(variant: Option<&str>) -> Option<Files> {
    let mut paths = Vec::new();
    for e in std::fs::read_dir(dir()).ok()?.flatten() {
        let p = e.path();
        if p.is_dir() {
            paths.extend(std::fs::read_dir(&p).ok().into_iter().flatten().flatten().map(|e| e.path()));
        } else {
            paths.push(p);
        }
    }
    paths.sort();
    let (mut dit, mut te, mut vae): (Option<(bool, PathBuf)>, _, _) = (None, None, None);
    for p in paths {
        let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        if n.ends_with(".safetensors") {
            if St::open(&p).is_ok_and(|s| s.t.contains_key("decoder.upsamples.0.upsamples.0.residual.2.weight")) {
                vae = Some(p);
            }
        } else if n.ends_with(".gguf") {
            let Ok(g) = Gguf::open(&p) else { continue };
            if shape_of(&g, "enc.blk.0.attn_q.weight").is_some() {
                te = Some(p);
            } else if shape_of(&g, "patch_embedding.weight").is_some_and(|d| d.len() == 5 && d[3] == CH as u64) {
                let picked = variant.is_some_and(|v| p.parent().and_then(|d| d.file_name()).is_some_and(|d| d.to_string_lossy().eq_ignore_ascii_case(v)));
                if dit.as_ref().is_none_or(|d| picked && !d.0) {
                    dit = Some((picked, p));
                }
            }
        }
    }
    let (picked, dit) = dit?;
    if variant.is_some() && !picked {
        return None;
    }
    Some(Files { dit, te: te?, vae: vae? })
}

struct Words {
    ids: HashMap<String, u32>,
    scores: Vec<f32>,
    low: f32,
    long: usize,
}

impl Words {
    fn open(g: &Gguf) -> Result<Words, String> {
        let list = g.get("tokenizer.ggml.tokens").and_then(|v| v.as_arr()).ok_or("the prompt reader has no words")?;
        let scores: Vec<f32> = g.get("tokenizer.ggml.scores").and_then(|v| v.as_arr()).map(|a| a.iter().map(|v| v.as_f64().unwrap_or(0.0) as f32).collect()).unwrap_or_default();
        let mut ids = HashMap::with_capacity(list.len());
        let mut long = 1;
        for (i, t) in list.iter().enumerate().skip(4) {
            if let Some(s) = t.as_str() {
                long = long.max(s.chars().count());
                ids.insert(s.to_string(), i as u32);
            }
        }
        let low = scores.iter().fold(0f32, |a, b| a.min(*b)) - 10.0;
        Ok(Words { ids, scores, low, long: long.min(48) })
    }

    fn cut(&self, text: &str) -> Vec<u32> {
        let clean = text.split_whitespace().collect::<Vec<_>>().join("\u{2581}");
        if clean.is_empty() {
            return Vec::new();
        }
        let s = format!("\u{2581}{clean}");
        let at: Vec<usize> = s.char_indices().map(|c| c.0).chain(std::iter::once(s.len())).collect();
        let n = at.len() - 1;
        let mut best = vec![(f32::MIN, 0usize, 3u32); n + 1];
        best[0].0 = 0.0;
        for i in 0..n {
            if best[i].0 == f32::MIN {
                continue;
            }
            for j in i + 1..=(i + self.long).min(n) {
                let hit = self.ids.get(&s[at[i]..at[j]]).copied();
                let (id, score) = match hit {
                    Some(id) => (id, self.scores.get(id as usize).copied().unwrap_or(0.0)),
                    None if j == i + 1 => (3, self.low),
                    None => continue,
                };
                if best[i].0 + score > best[j].0 {
                    best[j] = (best[i].0 + score, i, id);
                }
            }
        }
        let (mut out, mut k) = (Vec::new(), n);
        while k > 0 {
            out.push(best[k].2);
            k = best[k].1;
        }
        out.reverse();
        out
    }
}

fn bucket(d: i64, all: usize) -> usize {
    let half = all / 2;
    let side = if d > 0 { half } else { 0 };
    let far = d.unsigned_abs() as usize;
    let near = half / 2;
    if far < near {
        return side + far;
    }
    let big = near + ((far as f64 / near as f64).ln() / (128.0 / near as f64).ln() * (half - near) as f64) as usize;
    side + big.min(half - 1)
}

fn listen(q: &[f32], k: &[f32], v: &[f32], n: usize, heads: usize, hd: usize, rel: &[f32]) -> Vec<f32> {
    let wide = heads * hd;
    let all = rel.len() / heads;
    let mut out = vec![0f32; n * wide];
    let to = OutPtr(out.as_mut_ptr());
    crate::pool::get().run(heads, |h| {
        let mut w = vec![0f32; n];
        let mut o = vec![0f32; hd];
        for i in 0..n {
            let a = &q[i * wide + h * hd..i * wide + (h + 1) * hd];
            for (j, w) in w.iter_mut().enumerate() {
                let b = &k[j * wide + h * hd..j * wide + (h + 1) * hd];
                *w = a.iter().zip(b).map(|(a, b)| a * b).sum::<f32>() + rel[bucket(j as i64 - i as i64, all) * heads + h];
            }
            let top = w.iter().fold(f32::MIN, |a, b| a.max(*b));
            w.iter_mut().for_each(|x| *x = (*x - top).exp());
            let sum: f32 = w.iter().sum();
            o.fill(0.0);
            for (j, w) in w.iter().enumerate() {
                let c = &v[j * wide + h * hd..j * wide + (h + 1) * hd];
                o.iter_mut().zip(c).for_each(|(o, c)| *o += w / sum * c);
            }
            o.iter().enumerate().for_each(|(d, x)| to.set(i * wide + h * hd + d, *x));
        }
    });
    out
}

fn read(f: &Files, gi: usize, vram: u64, prompts: &[&str], progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<Vec<f32>>, String> {
    let t = GT::open(&f.te)?;
    let words = Words::open(&t.g)?;
    let layers = (0..64).take_while(|i| t.info(&format!("enc.blk.{i}.attn_q.weight")).is_ok()).count();
    let wide = GT::shape(t.info("token_embd.weight")?).1;
    let ff = GT::shape(t.info("enc.blk.0.ffn_up.weight")?).0;
    let heads = t.g.u64("t5encoder.attention.head_count").unwrap_or(64) as usize;
    let hd = wide / heads;
    let blocks = (0..layers)
        .map(|i| Block {
            head: format!("enc.blk.{i}."),
            mats: ["q", "k", "v", "o"].into_iter().map(|n| (n, format!("attn_{n}.weight"), 0, 0)).chain([("gate", "ffn_gate.weight".to_string(), 0, 0), ("up", "ffn_up.weight".to_string(), 0, 0), ("down", "ffn_down.weight".to_string(), 0, 0)]).collect(),
            vecs: vec![("n1", "attn_norm.weight".into()), ("n2", "ffn_norm.weight".into())],
        })
        .collect();
    let mut g = open_gpu(gi)?;
    let mut stack = Stack::new(&t, &mut g, blocks, vram, (TEXT * (6 * wide + 2 * ff) * 4) as u64, &mut |_, _| {})?;
    let rel: Vec<Vec<f32>> = (0..layers).map(|i| t.f32s(&format!("enc.blk.{i}.attn_rel_b.weight"))).collect::<Result<_, _>>()?;
    let mut b = |floats: usize| Buf::new(&mut g, floats);
    let (x, h, q, k, v, o) = (b(TEXT * wide)?, b(TEXT * wide)?, b(TEXT * wide)?, b(TEXT * wide)?, b(TEXT * wide)?, b(TEXT * wide)?);
    let (up, gate) = (b(TEXT * ff)?, b(TEXT * ff)?);
    let last = t.vec_buf(&mut g, "enc.output_norm.weight")?;
    let ti = t.info("token_embd.weight")?;
    let (_, _, rb) = GT::shape(ti);
    let mut out = Vec::new();
    for (turn, p) in prompts.iter().enumerate() {
        let mut ids = words.cut(p);
        ids.truncate(TEXT - 1);
        ids.push(1);
        let n = ids.len();
        let mut e = vec![0f32; n * wide];
        for (i, id) in ids.iter().enumerate() {
            let at = *id as usize * rb;
            crate::quant::dequantize(ti.ggml_type, &t.data(ti)[at..at + rb], wide, &mut e[i * wide..(i + 1) * wide])?;
        }
        x.put(&mut g, &e)?;
        for i in 0..layers {
            cancelled()?;
            let p = stack.get(&mut g, i)?;
            norm(&mut g, x.a, h.a, Some(p.f("n1")?), None, n, wide, wide, wide, 0, false, 1e-6);
            for (w, to) in [("q", &q), ("k", &k), ("v", &v)] {
                mm(&mut g, p.m(w)?, h.a, to.a, n, wide);
            }
            g.barrier();
            g.submit_wait()?;
            let (qv, kv, vv) = (g.download_f32(q.b, 0, n * wide)?, g.download_f32(k.b, 0, n * wide)?, g.download_f32(v.b, 0, n * wide)?);
            o.put(&mut g, &listen(&qv, &kv, &vv, n, heads, hd, &rel[i]))?;
            mm(&mut g, p.m("o")?, o.a, h.a, n, wide);
            g.barrier();
            ew(&mut g, 2, x.a, h.a, 0, n * wide, wide, 1.0);
            norm(&mut g, x.a, h.a, Some(p.f("n2")?), None, n, wide, wide, wide, 0, false, 1e-6);
            mm(&mut g, p.m("gate")?, h.a, gate.a, n, wide);
            mm(&mut g, p.m("up")?, h.a, up.a, n, wide);
            g.barrier();
            ew(&mut g, 11, gate.a, up.a, 0, n * ff, ff, 1.0);
            mm(&mut g, p.m("down")?, up.a, h.a, n, ff);
            g.barrier();
            ew(&mut g, 2, x.a, h.a, 0, n * wide, wide, 1.0);
            g.submit_wait()?;
            progress("text", (turn * layers + i + 1) as f32 / (prompts.len() * layers) as f32);
        }
        norm(&mut g, x.a, h.a, Some(last.a), None, n, wide, wide, wide, 0, false, 1e-6);
        g.submit_wait()?;
        let mut all = g.download_f32(h.b, 0, n * wide)?;
        if crate::image::debug_on() {
            eprintln!("[dbg] words {ids:?}");
            crate::image::stats_of("text", &all);
        }
        all.resize(TEXT * wide, 0.0);
        out.push(all);
    }
    Ok(out)
}

struct Size {
    t: usize,
    h: usize,
    w: usize,
}

#[allow(clippy::too_many_arguments)]
fn attend(g: &mut Gpu, q: u64, k: u64, v: u64, o: u64, nq: usize, nk: usize, dim: usize) -> Result<(), String> {
    let heads = dim / 128;
    let per = (heads * 30_000_000 / (nq * nk).max(1)).clamp(1, heads);
    for h in (0..heads).step_by(per) {
        let off = (h * 128 * 4) as u64;
        attn(g, q + off, k + off, v + off, o + off, nq, nk, dim, dim, dim, per.min(heads - h), 1, false);
        if per < heads {
            g.submit_wait()?;
            cancelled()?;
        }
    }
    Ok(())
}

fn plan(steps: usize) -> Vec<f32> {
    (0..steps)
        .map(|i| {
            let s = 1.0 - i as f64 / steps as f64;
            (SHIFT * s / (1.0 + (SHIFT - 1.0) * s)) as f32
        })
        .chain(std::iter::once(0.0))
        .collect()
}

#[allow(clippy::too_many_arguments)]
fn denoise(f: &Files, gi: usize, vram: u64, texts: &[Vec<f32>], s: &Size, few: bool, seed: u64, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<f32>, String> {
    let t = GT::open(&f.dit)?;
    let pe = t.f32s("patch_embedding.weight")?;
    let dim = pe.len() / CELL;
    let ff = GT::shape(t.info("blocks.0.ffn.0.weight")?).0;
    let wide = GT::shape(t.info("text_embedding.0.weight")?).1;
    if dim % 128 != 0 || texts.iter().any(|x| x.len() != TEXT * wide) {
        return Err("The prompt reader does not fit this video model.".into());
    }
    let layers = (0..128).take_while(|i| t.info(&format!("blocks.{i}.self_attn.q.weight")).is_ok()).count();
    let n = s.t * (s.h / 2) * (s.w / 2);
    let blocks = (0..layers)
        .map(|i| Block {
            head: format!("blocks.{i}."),
            mats: [("q", "self_attn.q"), ("k", "self_attn.k"), ("v", "self_attn.v"), ("o", "self_attn.o"), ("cq", "cross_attn.q"), ("ck", "cross_attn.k"), ("cv", "cross_attn.v"), ("co", "cross_attn.o"), ("up", "ffn.0"), ("down", "ffn.2")].into_iter().map(|(k, m)| (k, format!("{m}.weight"), 0, 0)).collect(),
            vecs: [
                ("qb", "self_attn.q.bias"),
                ("kb", "self_attn.k.bias"),
                ("vb", "self_attn.v.bias"),
                ("ob", "self_attn.o.bias"),
                ("cqb", "cross_attn.q.bias"),
                ("ckb", "cross_attn.k.bias"),
                ("cvb", "cross_attn.v.bias"),
                ("cob", "cross_attn.o.bias"),
                ("upb", "ffn.0.bias"),
                ("downb", "ffn.2.bias"),
                ("qn", "self_attn.norm_q.weight"),
                ("kn", "self_attn.norm_k.weight"),
                ("cqn", "cross_attn.norm_q.weight"),
                ("ckn", "cross_attn.norm_k.weight"),
                ("n3b", "norm3.bias"),
            ]
            .into_iter()
            .map(|(k, m)| (k, m.to_string()))
            .collect(),
        })
        .collect();
    let mut g = open_gpu(gi)?;
    let fixed = ((n * dim * 7 + PIECE * ff + n * 128 + TEXT * dim * 4) * 4) as u64;
    let mut stack = Stack::new(&t, &mut g, blocks, vram, fixed, progress)?;
    let mut b = |floats: usize| Buf::new(&mut g, floats);
    let (x, h, q, k, v, o, r) = (b(n * dim)?, b(n * dim)?, b(n * dim)?, b(n.max(TEXT) * dim)?, b(n.max(TEXT) * dim)?, b(n * dim)?, b(n * dim)?);
    let (up, cs, lb, vb) = (b(PIECE * ff)?, b(n * 128)?, b(n * CELL)?, b(n * CELL)?);
    let (mods, n3, tail) = (b(layers * 6 * dim)?, b(layers * dim)?, b(2 * dim)?);
    let mut pos = Vec::with_capacity(n);
    for a in 0..s.t {
        for y in 0..s.h / 2 {
            for c in 0..s.w / 2 {
                pos.push([a as f32, y as f32, c as f32, 0.0]);
            }
        }
    }
    cs.put(&mut g, &turns(&pos, &[44, 42, 42], 10000.0))?;
    let mut scale = Vec::with_capacity(layers * dim);
    let mut own = Vec::with_capacity(layers);
    for i in 0..layers {
        scale.extend(t.f32s(&format!("blocks.{i}.norm3.weight"))?.into_iter().map(|w| w - 1.0));
        own.push(t.f32s(&format!("blocks.{i}.modulation"))?);
    }
    n3.put(&mut g, &scale)?;
    let bytes: Vec<u8> = pe.iter().flat_map(|v| v.to_le_bytes()).collect();
    let first = gpu::upload_weight(&mut g, 0, dim, CELL, CELL * 4, &bytes)?;
    let first_b = t.vec_buf(&mut g, "patch_embedding.bias")?;
    let (last, last_b, last_m) = (t.upload(&mut g, "head.head.weight")?, t.vec_buf(&mut g, "head.head.bias")?, t.f32s("head.modulation")?);
    let mut sides = Vec::new();
    {
        let (a, c) = (t.upload(&mut g, "text_embedding.0.weight")?, t.upload(&mut g, "text_embedding.2.weight")?);
        let (ab, cb) = (t.vec_buf(&mut g, "text_embedding.0.bias")?, t.vec_buf(&mut g, "text_embedding.2.bias")?);
        let (raw, mid) = (Buf::new(&mut g, TEXT * wide)?, Buf::new(&mut g, TEXT * dim)?);
        for text in texts {
            let done = Buf::new(&mut g, TEXT * dim)?;
            raw.put(&mut g, text)?;
            mm(&mut g, &a, raw.a, mid.a, TEXT, wide);
            g.barrier();
            ew(&mut g, 4, mid.a, 0, ab.a, TEXT * dim, dim, 1.0);
            ew(&mut g, 3, mid.a, 0, 0, TEXT * dim, dim, 1.0);
            mm(&mut g, &c, mid.a, done.a, TEXT, dim);
            g.barrier();
            ew(&mut g, 4, done.a, 0, cb.a, TEXT * dim, dim, 1.0);
            g.submit_wait()?;
            sides.push(done);
        }
    }
    let mut rng = Rng(seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1);
    (0..8).for_each(|_| {
        rng.next();
    });
    let mut lat: Vec<f32> = (0..n * CELL).map(|_| rng.normal()).collect();
    let steps = plan(if few { FEW } else { MANY });
    let total = ((steps.len() - 1) * sides.len() * layers) as f32;
    let with = |g: &mut Gpu, w: &GpuWeight, bias: u64, from: u64, to: u64, n: usize, cols: usize| {
        mm(g, w, from, to, n, cols);
        g.barrier();
        ew(g, 4, to, 0, bias, n * w.rows, w.rows, 1.0);
    };
    for step in 0..steps.len() - 1 {
        let (now, next) = (steps[step], steps[step + 1]);
        let mut e = lin(&t, "time_embedding.0", &wave(1000.0 * now as f64))?;
        silu(&mut e);
        let e = lin(&t, "time_embedding.2", &e)?;
        let mut p = e.clone();
        silu(&mut p);
        let p = lin(&t, "time_projection.1", &p)?;
        let all: Vec<f32> = own.iter().flat_map(|m| m.iter().zip(&p).map(|(a, b)| a + b)).collect();
        mods.put(&mut g, &all)?;
        let end: Vec<f32> = last_m.iter().enumerate().map(|(i, m)| m + e[i % dim]).collect();
        tail.put(&mut g, &end)?;
        lb.put(&mut g, &lat)?;
        let mut seen: Vec<Vec<f32>> = Vec::new();
        for (turn, side) in sides.iter().enumerate() {
            with(&mut g, &first, first_b.a, lb.a, x.a, n, CELL);
            for i in 0..layers {
                let w = stack.get(&mut g, i)?;
                let m = |j: usize| mods.at((i * 6 + j) * dim);
                norm(&mut g, x.a, h.a, None, Some(m(1)), n, dim, dim, dim, 2, false, 1e-6);
                ew(&mut g, 4, h.a, 0, m(0), n * dim, dim, 1.0);
                for (a, b, to) in [("q", "qb", &q), ("k", "kb", &k), ("v", "vb", &v)] {
                    with(&mut g, w.m(a)?, w.f(b)?, h.a, to.a, n, dim);
                }
                norm(&mut g, q.a, q.a, Some(w.f("qn")?), None, n, dim, dim, dim, 0, false, 1e-6);
                norm(&mut g, k.a, k.a, Some(w.f("kn")?), None, n, dim, dim, dim, 0, false, 1e-6);
                rope(&mut g, q.a, cs.a, n, dim / 128, dim, true);
                rope(&mut g, k.a, cs.a, n, dim / 128, dim, true);
                g.barrier();
                attend(&mut g, q.a, k.a, v.a, o.a, n, n, dim)?;
                with(&mut g, w.m("o")?, w.f("ob")?, o.a, r.a, n, dim);
                ew(&mut g, 10, x.a, r.a, m(2), n * dim, dim, 1.0);
                norm(&mut g, x.a, h.a, None, Some(n3.at(i * dim)), n, dim, dim, dim, 2, false, 1e-6);
                ew(&mut g, 4, h.a, 0, w.f("n3b")?, n * dim, dim, 1.0);
                with(&mut g, w.m("cq")?, w.f("cqb")?, h.a, q.a, n, dim);
                with(&mut g, w.m("ck")?, w.f("ckb")?, side.a, k.a, TEXT, dim);
                with(&mut g, w.m("cv")?, w.f("cvb")?, side.a, v.a, TEXT, dim);
                norm(&mut g, q.a, q.a, Some(w.f("cqn")?), None, n, dim, dim, dim, 0, false, 1e-6);
                norm(&mut g, k.a, k.a, Some(w.f("ckn")?), None, TEXT, dim, dim, dim, 0, false, 1e-6);
                attend(&mut g, q.a, k.a, v.a, o.a, n, TEXT, dim)?;
                with(&mut g, w.m("co")?, w.f("cob")?, o.a, r.a, n, dim);
                ew(&mut g, 2, x.a, r.a, 0, n * dim, dim, 1.0);
                norm(&mut g, x.a, h.a, None, Some(m(4)), n, dim, dim, dim, 2, false, 1e-6);
                ew(&mut g, 4, h.a, 0, m(3), n * dim, dim, 1.0);
                for c in (0..n).step_by(PIECE) {
                    let many = (n - c).min(PIECE);
                    with(&mut g, w.m("up")?, w.f("upb")?, h.at(c * dim), up.a, many, dim);
                    ew(&mut g, 3, up.a, 0, 0, many * ff, ff, 1.0);
                    with(&mut g, w.m("down")?, w.f("downb")?, up.a, r.at(c * dim), many, ff);
                }
                ew(&mut g, 10, x.a, r.a, m(5), n * dim, dim, 1.0);
                g.submit_wait()?;
                if step == 0 && turn == 0 && (i < 2 || i + 1 == layers) {
                    dbg(&mut g, &x, 0, n * dim, &format!("layer {i}"));
                }
                cancelled()?;
                progress("denoise", ((step * sides.len() + turn) * layers + i + 1) as f32 / total);
            }
            norm(&mut g, x.a, h.a, None, Some(tail.at(dim)), n, dim, dim, dim, 2, false, 1e-6);
            ew(&mut g, 4, h.a, 0, tail.a, n * dim, dim, 1.0);
            with(&mut g, &last, last_b.a, h.a, vb.a, n, dim);
            g.submit_wait()?;
            seen.push(g.download_f32(vb.b, 0, n * CELL)?);
        }
        let push: Vec<f32> = if seen.len() > 1 { seen[1].iter().zip(&seen[0]).map(|(no, yes)| no + GUIDE * (yes - no)).collect() } else { std::mem::take(&mut seen[0]) };
        for tok in 0..n {
            for c in 0..CH {
                for k in 0..4 {
                    let l = &mut lat[tok * CELL + c * 4 + k];
                    let go = push[tok * CELL + k * CH + c];
                    *l = if few { (1.0 - next) * (*l - now * go) + next * if next > 0.0 { rng.normal() } else { 0.0 } } else { *l + (next - now) * go };
                }
            }
        }
        if crate::image::debug_on() {
            crate::image::stats_of(&format!("latent after step {step}"), &lat);
        }
    }
    let (hh, ww) = (s.h / 2, s.w / 2);
    let mut z = vec![0f32; s.t * s.h * s.w * CH];
    for a in 0..s.t {
        for y in 0..s.h {
            for c in 0..s.w {
                let tok = (a * hh + y / 2) * ww + c / 2;
                for i in 0..CH {
                    z[((a * s.h + y) * s.w + c) * CH + i] = lat[tok * CELL + i * 4 + (y % 2) * 2 + c % 2] * STD[i] + MEAN[i];
                }
            }
        }
    }
    Ok(z)
}

fn open_vae(g: &mut Gpu, p: &Path) -> Result<Vae, String> {
    let st = St::open(p)?;
    let mut v = Vae { st, convs: HashMap::new(), vecs: HashMap::new(), mats: HashMap::new() };
    let mut names: Vec<String> = v.st.t.keys().filter(|k| k.starts_with("decoder.") || k.starts_with("conv2.")).cloned().collect();
    names.sort();
    let raw = |w: &[u16]| -> Vec<u8> { w.iter().flat_map(|x| x.to_le_bytes()).collect() };
    for name in names {
        if name.ends_with(".gamma") {
            let f = v.st.f32s(&name)?;
            let b = Buf::new(g, f.len())?;
            b.put(g, &f)?;
            v.vecs.insert(name, b);
            continue;
        }
        let Some(base) = name.strip_suffix(".weight") else { continue };
        let d = v.st.raw(&name)?.1.to_vec();
        let (cout, cin, kt, kh) = match d[..] {
            [a, b, t, h, _] => (a, b, t, h),
            [a, b, h, _] => (a, b, 1, h),
            _ => return Err(format!("the video decoder has an unknown layer {base}")),
        };
        let w = v.st.bf16(&name)?;
        let bias = v.st.f32s(&format!("{base}.bias"))?;
        let halves = if kt == 3 && kh == 1 { 2 } else { 1 };
        let rows = cout / halves;
        for k in 0..kt {
            for half in 0..halves {
                let own: Vec<f32> = if k + 1 == kt { bias[half * rows..(half + 1) * rows].to_vec() } else { vec![0.0; rows] };
                let bb = Buf::new(g, rows)?;
                bb.put(g, &own)?;
                let key = if kt == 1 { base.to_string() } else if halves == 1 { format!("{base}#{k}") } else { format!("{base}#{k}{half}") };
                let taps = kh * kh;
                let mut r = vec![0u16; rows * taps * cin];
                for o in 0..rows {
                    for i in 0..cin {
                        for tap in 0..taps {
                            r[(o * taps + tap) * cin + i] = w[(((half * rows + o) * cin + i) * kt + k) * taps + tap];
                        }
                    }
                }
                if kh == 1 {
                    let gw = gpu::upload_weight(g, 30, rows, cin, cin * 2, &raw(&r))?;
                    v.mats.insert(key, (gw, bb));
                } else {
                    let bytes = raw(&r);
                    let (a, b, off) = g.arena_alloc(bytes.len() as u64)?;
                    g.upload(b, off, &bytes)?;
                    v.convs.insert(key, Conv { w: a, b: bb, cin, cout });
                }
            }
        }
    }
    Ok(v)
}

type Past = HashMap<String, Vec<(Buf, Option<Buf>)>>;

struct Film<'a> {
    g: &'a mut Gpu,
    v: &'a Vae,
    pool: Pool,
    past: Past,
    out: Vec<Vec<f32>>,
}

impl Film<'_> {
    #[allow(clippy::too_many_arguments)]
    fn look_back(&mut self, x: Buf, y: Buf, h: usize, w: usize, base: &str, gamma: Option<&str>, add: bool) -> Result<(), String> {
        let first = self.v.conv(&format!("{base}#2"))?;
        let even = match gamma {
            Some(_) => {
                let r = self.pool.get(self.g, h * w)?;
                norm(self.g, x.a, r.a, None, None, h * w, first.cin, first.cin, 1, 3, false, 0.0);
                Some(r)
            }
            None => None,
        };
        let gam = gamma.map(|n| self.v.vec(n)).transpose()?;
        let past = self.past.entry(base.to_string()).or_default();
        past.push((x, even));
        for (back, (b, r)) in past.iter().rev().enumerate() {
            let c = self.v.conv(&format!("{base}#{}", 2 - back))?;
            conv3(self.g, c, b.a, y.a, h, w, false, add || back > 0, r.map(|r| (r.a, gam.unwrap_or(0))));
        }
        if past.len() > 2 {
            let (b, r) = past.remove(0);
            self.pool.put(b);
            r.into_iter().for_each(|r| self.pool.put(r));
        }
        Ok(())
    }

    fn res(&mut self, x: Buf, h: usize, w: usize, pre: &str) -> Result<Buf, String> {
        cancelled()?;
        let c = self.v.conv(&format!("{pre}.residual.2#0"))?;
        let (cin, cout, p) = (c.cin, c.cout, h * w);
        let out = self.pool.get(self.g, p * cout)?;
        if let Ok((sw, sb)) = self.v.mat(&format!("{pre}.shortcut")) {
            mm(self.g, sw, x.a, out.a, p, cin);
            self.g.barrier();
            ew(self.g, 4, out.a, 0, sb.a, p * cout, cout, 1.0);
        } else {
            ew(self.g, 6, x.a, out.a, 0, p * cin, cin, 1.0);
        }
        let t = self.pool.get(self.g, p * cout)?;
        self.look_back(x, t, h, w, &format!("{pre}.residual.2"), Some(&format!("{pre}.residual.0.gamma")), false)?;
        self.look_back(t, out, h, w, &format!("{pre}.residual.6"), Some(&format!("{pre}.residual.3.gamma")), true)?;
        self.g.submit_wait()?;
        Ok(out)
    }

    fn rise(&mut self, x: Buf, first: bool, stage: usize, h: usize, w: usize) -> Result<(), String> {
        let pre = format!("decoder.upsamples.{stage}.upsamples");
        if self.v.conv(&format!("{pre}.0.residual.2#0")).is_err() {
            let c = self.v.conv("decoder.head.2#0")?.cout;
            let y = self.pool.get(self.g, h * w * c)?;
            self.look_back(x, y, h, w, "decoder.head.2", Some("decoder.head.0.gamma"), false)?;
            self.g.submit_wait()?;
            let px = self.g.download_f32(y.b, 0, h * w * c)?;
            self.pool.put(y);
            self.out.push(px);
            return Ok(());
        }
        let cin = self.v.conv(&format!("{pre}.0.residual.2#0"))?.cin;
        let x0 = x;
        let mut y = self.res(x, h, w, &format!("{pre}.0"))?;
        for r in 1..3 {
            y = self.res(y, h, w, &format!("{pre}.{r}"))?;
        }
        let Ok(c) = self.v.conv(&format!("{pre}.3.resample.1")) else {
            return self.rise(y, first, stage + 1, h, w);
        };
        let (cout, p) = (c.cout, h * w);
        let time = format!("{pre}.3.time_conv");
        let ft = if self.v.mats.contains_key(&format!("{time}#00")) { 2 } else { 1 };
        let mut parts = Vec::new();
        if ft == 1 || first {
            parts.push((y, ft - 1));
        } else {
            let some = self.pool.get(self.g, p * cout)?;
            let halves = [self.pool.get(self.g, p * cout)?, self.pool.get(self.g, p * cout)?];
            let past = self.past.entry(time.clone()).or_default();
            past.push((y, None));
            for (half, to) in halves.into_iter().enumerate() {
                for (back, (b, _)) in past.iter().rev().enumerate() {
                    let (mw, mb) = self.v.mat(&format!("{time}#{}{half}", 2 - back))?;
                    let at = if back == 0 { to } else { some };
                    mm(self.g, mw, b.a, at.a, p, cout);
                    self.g.barrier();
                    if back == 0 {
                        ew(self.g, 4, to.a, 0, mb.a, p * cout, cout, 1.0);
                    } else {
                        ew(self.g, 2, to.a, some.a, 0, p * cout, cout, 1.0);
                    }
                }
                parts.push((to, half));
            }
            if past.len() > 2 {
                let (b, _) = past.remove(0);
                self.pool.put(b);
            }
            self.pool.put(some);
        }
        let rep = cout * ft * 4 / cin;
        let mut made = Vec::new();
        for (b, at) in parts {
            let u = self.pool.get(self.g, 4 * p * cout)?;
            conv3(self.g, c, b.a, u.a, 2 * h, 2 * w, true, false, None);
            let push = Push::new().addr(x0.a).addr(u.a).u32(cin as u32).u32(cout as u32).u32(h as u32).u32(w as u32).u32(ft as u32).u32(2).u32(rep as u32).u32(at as u32);
            let (gx, gy) = grid(4 * p * cout, 256);
            self.g.dispatch2("ix_dup", &push, gx, gy);
            self.g.barrier();
            self.g.submit_wait()?;
            self.pool.put(b);
            made.push(u);
        }
        for u in made {
            self.rise(u, first, stage + 1, 2 * h, 2 * w)?;
        }
        Ok(())
    }
}

fn decode(f: &Files, gi: usize, vram: u64, z: &[f32], s: &Size, progress: &mut dyn FnMut(&str, f32)) -> Result<Vec<u8>, String> {
    let mut g = open_gpu(gi)?;
    let v = open_vae(&mut g, &f.vae)?;
    let (width, height, frames) = (s.w * 16, s.h * 16, 4 * (s.t - 1) + 1);
    let most = ((vram as f64 * 0.92 - 1.4e9).max(0.9e9) / 10_500.0 / 256.0) as usize;
    let mut size = (s.h, s.w);
    while size.0 * size.1 > most && size.0.max(size.1) > 12 {
        if size.0 >= size.1 {
            size.0 = size.0.div_ceil(2) + 4;
        } else {
            size.1 = size.1.div_ceil(2) + 4;
        }
    }
    let (ys, xs) = (tiles(s.h, size.0, 4), tiles(s.w, size.1, 4));
    let many = ys.len() * xs.len();
    if many > 1 {
        crate::ipc::log("info", format!("the video is put together from {many} overlapping parts, because the graphics card is small for this size"));
    }
    let mut sum = vec![0f32; frames * width * height * 3];
    for (i, (a, b)) in (0..ys.len()).flat_map(|a| (0..xs.len()).map(move |b| (a, b))).enumerate() {
        let (th, tw) = (size.0.min(s.h), size.1.min(s.w));
        let (fy, fx) = (ramp(&ys, a, size.0, s.h), ramp(&xs, b, size.1, s.w));
        let mut film = Film { g: &mut g, v: &v, pool: Pool { free: Vec::new() }, past: HashMap::new(), out: Vec::new() };
        let mut at = 0;
        for t in 0..s.t {
            let mut part = Vec::with_capacity(th * tw * CH);
            for y in 0..th {
                let from = ((t * s.h + ys[a] + y) * s.w + xs[b]) * CH;
                part.extend_from_slice(&z[from..from + tw * CH]);
            }
            let raw = film.pool.get(film.g, th * tw * CH)?;
            raw.put(film.g, &part)?;
            let x = film.pool.get(film.g, th * tw * CH)?;
            let (mw, mb) = v.mat("conv2")?;
            mm(film.g, mw, raw.a, x.a, th * tw, CH);
            film.g.barrier();
            ew(film.g, 4, x.a, 0, mb.a, th * tw * CH, CH, 1.0);
            film.pool.put(raw);
            let c = v.conv("decoder.conv1#0")?.cout;
            let y = film.pool.get(film.g, th * tw * c)?;
            film.look_back(x, y, th, tw, "decoder.conv1", None, false)?;
            let y = film.res(y, th, tw, "decoder.middle.0")?;
            vae_attn(film.g, &v, &mut film.pool, y, th * tw, "decoder.middle.1")?;
            let y = film.res(y, th, tw, "decoder.middle.2")?;
            film.rise(y, t == 0, 0, th, tw)?;
            for px in std::mem::take(&mut film.out) {
                let hw = tw * 8;
                for y in 0..th * 16 {
                    for x in 0..tw * 16 {
                        let w = fy[y] * fx[x];
                        let from = ((y / 2) * hw + x / 2) * 12;
                        let to = ((at * height + ys[a] * 16 + y) * width + xs[b] * 16 + x) * 3;
                        for c in 0..3 {
                            sum[to + c] += w * px[from + c * 4 + (x % 2) * 2 + y % 2].clamp(-1.0, 1.0);
                        }
                    }
                }
                at += 1;
            }
            progress("decode", (i * s.t + t + 1) as f32 / (many * s.t) as f32);
        }
        let Film { past, mut pool, .. } = film;
        past.into_values().flatten().for_each(|(b, r)| {
            pool.put(b);
            r.into_iter().for_each(|r| pool.put(r));
        });
        pool.free.into_iter().for_each(|b| g.let_go(b.b));
    }
    if many > 1 {
        let (mut wy, mut wx) = (vec![0f32; height], vec![0f32; width]);
        (0..ys.len()).for_each(|a| ramp(&ys, a, size.0, s.h).iter().enumerate().for_each(|(i, w)| wy[ys[a] * 16 + i] += w));
        (0..xs.len()).for_each(|b| ramp(&xs, b, size.1, s.w).iter().enumerate().for_each(|(i, w)| wx[xs[b] * 16 + i] += w));
        sum.chunks_exact_mut(3).enumerate().for_each(|(i, p)| {
            let w = 1.0 / (wy[i / width % height] * wx[i % width]).max(1e-6);
            p.iter_mut().for_each(|v| *v *= w);
        });
    }
    Ok(sum.iter().map(|v| ((v + 1.0) * 127.5).round().clamp(0.0, 255.0) as u8).collect())
}

pub fn generate(job: &Job, f: &Files, gi: usize, progress: &mut dyn FnMut(&str, f32)) -> Result<Clip, String> {
    let t0 = Instant::now();
    let name = f.dit.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let few = ["turbo", "fast", "distill", "lightning", "4step", "4-step", "dmd"].iter().any(|w| name.contains(w));
    let (width, height) = ((job.width.clamp(256, 1344) / 32) * 32, (job.height.clamp(256, 1344) / 32) * 32);
    let s = Size { t: ((job.frames.max(5) - 1) as f64 / 4.0).round() as usize + 1, h: height / 16, w: width / 16 };
    let prompts: Vec<&str> = if few { vec![&job.prompt] } else { vec![&job.prompt, AVOID] };
    progress("text", 0.0);
    let kept = std::env::var("LMX_VID_LAT").ok().map(PathBuf::from);
    let z = match kept.as_ref().and_then(|p| crate::image::read_latent(p, s.t * s.h * s.w * CH)) {
        Some(z) => z,
        None => {
            let texts = read(f, gi, job.vram, &prompts, progress)?;
            cancelled()?;
            let z = denoise(f, gi, job.vram, &texts, &s, few, job.seed, progress)?;
            if let Some(p) = &kept {
                crate::image::write_latent(p, &z);
            }
            z
        }
    };
    crate::ipc::log("info", format!("video steps done after {:.0} s", t0.elapsed().as_secs_f64()));
    progress("decode", 0.0);
    let rgb = decode(f, gi, job.vram, &z, &s, progress)?;
    let frames = rgb.len() / (width * height * 3);
    Ok(Clip { width, height, frames, fps: 24.0, rgb, audio: None, seed: job.seed, ms: t0.elapsed().as_secs_f64() * 1000.0 })
}
