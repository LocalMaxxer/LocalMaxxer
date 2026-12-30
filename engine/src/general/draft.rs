use super::flow::*;
use super::spec::{Files, Norm, Spec};
use super::vk::{Card, Gw, B};
use crate::gpu::Push;
use std::collections::HashMap;
use std::path::Path;
use std::sync::Arc;

const BLOCK: usize = 16;
const ROWS: usize = 4400;
const WINDOW: usize = 2048;
const BEST: usize = 16;
pub const LAST: usize = usize::MAX;

pub struct Draft {
    files: Arc<Files>,
    w: HashMap<String, Gw>,
    pub taps: Vec<usize>,
    pub reads: bool,
    causal: bool,
    pub feat: B,
    pub host: (u64, ash::vk::Buffer, *mut u8),
    blocks: usize,
    h: usize,
    nh: usize,
    nkv: usize,
    hd: usize,
    ff: usize,
    per: usize,
    wide: usize,
    rank: usize,
    eps: f32,
    freqs: Vec<f64>,
    loud: f32,
    lean: bool,
    mask: u32,
    window: usize,
    block: usize,
    conv: bool,
    scale: f32,
    cap: f32,
    kv: Vec<((B, B), (B, B))>,
    x: B,
    a: B,
    p: B,
    c: B,
    coef: B,
    q: B,
    k: B,
    v: B,
    r: B,
    gate: B,
    o: B,
    up: B,
    side: B,
    y: B,
    sel: B,
    rope: B,
    base: usize,
    from: usize,
    seen: usize,
    rare: f32,
}

unsafe impl Send for Draft {}

const USUAL: usize = 1 << 16;

fn own_words(n: &str) -> bool {
    matches!(n, "output.weight" | "token_embd.weight" | "d2t" | "t2d")
}

fn desk(v: [usize; 8], batch: usize) -> u64 {
    let [h, nh, nkv, hd, ff, blocks, taps, rank] = v;
    let m = batch.max(BLOCK);
    let floats = batch * taps * h + m * (h + 3 * nh * hd + 2 * nkv * hd + hd) + BLOCK * (6 * h + nh * hd + 2 * ff + rank);
    (floats * 4 + 2 * blocks * ROWS * nkv * Spec::row_bytes(hd)) as u64 + (24 << 20)
}

pub fn cost(path: &Path, batch: usize) -> Result<u64, String> {
    if path.is_dir() {
        let size = std::fs::metadata(path.join("model.safetensors")).map(|m| m.len()).unwrap_or(0) * 2 / 7;
        let j = std::fs::read_to_string(path.join("config.json")).ok().and_then(|t| crate::json::parse(&t).ok()).unwrap_or(crate::json::Json::Null);
        let u = |k: &str| j.get(k).and_then(|v| v.as_f64()).unwrap_or(0.0) as usize;
        let taps = j.get("dflash_config").and_then(|d| d.get("target_layer_ids")).and_then(|v| v.as_arr()).map(|v| v.len()).unwrap_or(8);
        return Ok(size + desk([u("hidden_size"), u("num_attention_heads"), u("num_key_value_heads"), u("head_dim"), u("intermediate_size"), u("num_hidden_layers"), taps, 256], batch));
    }
    let gm = super::spec::open(path)?;
    let meta = gm.meta();
    if meta.str("general.architecture") != Some("dflash") {
        return Err("not a drafter".into());
    }
    let mut size = 0;
    for (n, w) in Files::open(&gm)?.t.iter().filter(|(n, _)| !own_words(n) && !n.starts_with("selector_pre") && !n.starts_with("selector_suc")) {
        if !matches!(w.ty, 0 | 1 | 8 | 12 | 30) && super::vk::kind_of(w.ty).is_none() {
            return Err(format!("the number format of {n} does not run on the graphics card yet"));
        }
        size += w.size();
    }
    let u = |k: &str| meta.u64(&format!("dflash.{k}")).unwrap_or(0) as usize;
    let taps = meta.get("dflash.target_layers").and_then(|v| v.as_arr()).map(|v| v.len()).unwrap_or(8);
    let nh = u("attention.head_count");
    let nkv = if u("attention.head_count_kv") > 0 { u("attention.head_count_kv") } else { nh };
    Ok(size + desk([u("embedding_length"), nh, nkv, u("attention.key_length"), u("feed_forward_length"), u("block_count"), taps, 256], batch))
}

struct Shape {
    h: usize,
    taps: Vec<usize>,
    reads: bool,
    causal: bool,
    blocks: usize,
    nh: usize,
    nkv: usize,
    hd: usize,
    ff: usize,
    per: usize,
    freqs: Vec<f64>,
    loud: f32,
    eps: f32,
    mask: Option<u32>,
    window: usize,
    block: usize,
    scale: Option<f32>,
    cap: f32,
}

struct Stretch {
    factor: f64,
    first: f64,
    fast: f64,
    slow: f64,
    loud: Option<f64>,
    whole: bool,
}

fn turns(theta: f64, hd: usize, s: Option<Stretch>) -> (Vec<f64>, f32) {
    let mut freqs: Vec<f64> = (0..hd / 2).map(|i| 1.0 / theta.powf(2.0 * i as f64 / hd as f64)).collect();
    let Some(s) = s.filter(|s| s.factor > 1.0) else { return (freqs, 1.0) };
    super::spec::yarn(&mut freqs, hd, theta, s.factor, s.first, s.fast, s.slow, s.whole);
    (freqs, s.loud.unwrap_or(0.1 * s.factor.ln() + 1.0) as f32)
}

fn name_of(n: &str) -> Option<String> {
    let plain = match n {
        "fc.weight" => "fc.weight",
        "norm.weight" => "output_norm.weight",
        "hidden_norm.weight" => "enc.output_norm.weight",
        "candidate_selector.hidden_projection.weight" => "selector_hidden.weight",
        "candidate_selector.predecessor_codebook" => "selector_predecessor.weight",
        "candidate_selector.successor_codebook" => "selector_successor.weight",
        _ => "",
    };
    if !plain.is_empty() {
        return Some(plain.into());
    }
    let (b, rest) = n.strip_prefix("layers.")?.split_once('.')?;
    let to = match rest {
        "self_attn.q_proj.weight" => "attn_q.weight",
        "self_attn.k_proj.weight" => "attn_k.weight",
        "self_attn.v_proj.weight" => "attn_v.weight",
        "self_attn.o_proj.weight" => "attn_output.weight",
        "self_attn.q_proj.bias" => "attn_q.bias",
        "self_attn.k_proj.bias" => "attn_k.bias",
        "self_attn.v_proj.bias" => "attn_v.bias",
        "self_attn.o_proj.bias" => "attn_output.bias",
        "self_attn.q_norm.weight" => "attn_q_norm.weight",
        "self_attn.k_norm.weight" => "attn_k_norm.weight",
        "mlp.gate_proj.weight" => "ffn_gate.weight",
        "mlp.up_proj.weight" => "ffn_up.weight",
        "mlp.down_proj.weight" => "ffn_down.weight",
        "input_layernorm.weight" => "attn_norm.weight",
        "post_attention_layernorm.weight" => "ffn_norm.weight",
        "attention_conv.base_kernel" => "attn_conv_base",
        "attention_conv.kernel_projection.weight" => "attn_conv_proj.weight",
        "mlp_conv.base_kernel" => "ffn_conv_base",
        "mlp_conv.kernel_projection.weight" => "ffn_conv_proj.weight",
        _ => return None,
    };
    Some(format!("blk.{b}.{to}"))
}

fn from_dir(dir: &Path, sp: &Spec) -> Result<(Files, Shape), String> {
    let j = crate::json::parse(&std::fs::read_to_string(dir.join("config.json")).map_err(|e| e.to_string())?)?;
    let d = j.get("dflash_config").ok_or("the drafter does not say how it works")?;
    let num = |j: &crate::json::Json, k: &str| j.get(k).and_then(|v| v.as_f64());
    let need = |j: &crate::json::Json, k: &str| num(j, k).map(|v| v as usize).ok_or(format!("the drafter does not say its {k}"));
    let ids: Vec<usize> = d.get("target_layer_ids").and_then(|v| v.as_arr()).map(|v| v.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default();
    let reads = d.str_of("tap_mode") == Some("readout");
    let block = num(d, "block_size").or_else(|| num(&j, "block_size")).map(|v| v as usize).unwrap_or(BLOCK);
    if num(d, "conv_kernel_size").is_some_and(|k| k != 2.0) || !(2..=BLOCK).contains(&block) || d.str_of("tap_mode").is_some_and(|m| m != "readout") {
        return Err("this kind of drafter does not run yet".into());
    }
    let mut parts = Vec::new();
    for (l, y) in sp.layers.iter().enumerate() {
        parts.push(Some(l));
        if y.ffn != super::spec::Ffn::None {
            parts.push(None);
        }
    }
    let taps = if reads { ids.iter().map(|i| if *i == parts.len() { Some(LAST) } else { parts.get(*i).copied().flatten() }).collect::<Option<Vec<usize>>>() } else { Some(ids.clone()).filter(|t| t.iter().all(|i| *i < sp.layers.len())) };
    let taps = taps.filter(|t| !t.is_empty()).ok_or("the drafter belongs to another model")?;
    let mut f = Files::tensors(&dir.join("model.safetensors"), &name_of)?;
    let names: Vec<String> = f.t.keys().cloned().collect();
    for n in names {
        if n.ends_with(".bias") {
            f.plain(&n);
        } else if n.contains("conv_proj") || n == "fc.weight" || n == "selector_hidden.weight" {
            f.shrink(&n, 8);
        } else if n.contains(".ffn_") && !n.contains("norm") && !n.contains("base") || ["attn_q.", "attn_k.", "attn_v.", "attn_output."].iter().any(|k| n.contains(k)) {
            let whole = f.t[&n].cols % 256 == 0;
            f.shrink(&n, if whole { 12 } else { 2 });
        } else if !n.starts_with("selector") {
            f.plain(&n);
        }
    }
    let theta = num(&j, "rope_theta").or_else(|| j.get("rope_parameters").and_then(|r| num(r, "rope_theta"))).or_else(|| j.get("rope_scaling").and_then(|r| num(r, "rope_theta"))).unwrap_or(10000.0);
    let how = j.get("rope_scaling").or_else(|| j.get("rope_parameters")).filter(|r| r.str_of("rope_type").or(r.str_of("type")).is_some_and(|t| t != "default"));
    if how.is_some_and(|r| r.str_of("rope_type").or(r.str_of("type")) != Some("yarn")) {
        return Err("this kind of drafter does not run yet".into());
    }
    let how = how.map(|r| Stretch {
        factor: num(r, "factor").unwrap_or(1.0),
        first: num(r, "original_max_position_embeddings").or_else(|| num(&j, "max_position_embeddings")).unwrap_or(4096.0),
        fast: num(r, "beta_fast").unwrap_or(32.0),
        slow: num(r, "beta_slow").unwrap_or(1.0),
        loud: num(r, "attention_factor"),
        whole: r.get("truncate").and_then(|v| v.as_bool()).unwrap_or(true),
    });
    let (freqs, loud) = turns(theta, need(&j, "head_dim")?, how);
    let s = Shape {
        h: need(&j, "hidden_size")?,
        taps,
        reads,
        causal: j.get("is_causal").and_then(|v| v.as_bool()).unwrap_or(false),
        blocks: need(&j, "num_hidden_layers")?,
        nh: need(&j, "num_attention_heads")?,
        nkv: need(&j, "num_key_value_heads")?,
        hd: need(&j, "head_dim")?,
        ff: need(&j, "intermediate_size")?,
        per: num(d, "conv_group_size").map(|v| v as usize).unwrap_or(0),
        freqs,
        loud,
        eps: num(&j, "rms_norm_eps").unwrap_or(1e-6) as f32,
        mask: Some(need(d, "mask_token_id")? as u32),
        window: num(&j, "sliding_window").map(|v| v as usize).unwrap_or(WINDOW).min(WINDOW),
        block,
        scale: num(d, "embedding_scale").or_else(|| num(&j, "embedding_scale")).map(|v| v as f32),
        cap: num(d, "final_logit_softcapping").or_else(|| num(&j, "final_logit_softcapping")).unwrap_or(0.0) as f32,
    };
    Ok((f, s))
}

fn from_file(path: &Path) -> Result<(Files, Shape), String> {
    let gm = super::spec::open(path)?;
    let meta = gm.meta();
    if meta.str("general.architecture") != Some("dflash") {
        return Err("not a drafter".into());
    }
    let u = |k: &str| meta.u64(&format!("dflash.{k}")).map(|v| v as usize);
    let need = |k: &str| u(k).ok_or(format!("the drafter does not say its {k}"));
    let taps: Vec<usize> = meta.get("dflash.target_layers").and_then(|v| v.as_arr()).map(|v| v.iter().filter_map(|x| x.as_u64()).map(|x| x as usize - 1).collect()).ok_or("the drafter does not say its layers")?;
    let nh = need("attention.head_count")?;
    let f = |k: &str| meta.get(&format!("dflash.{k}")).and_then(|v| v.as_f64());
    let how = (meta.str("dflash.rope.scaling.type") == Some("yarn")).then(|| Stretch {
        factor: f("rope.scaling.factor").unwrap_or(1.0),
        first: f("rope.scaling.original_context_length").or_else(|| f("context_length")).unwrap_or(4096.0),
        fast: f("rope.scaling.yarn_beta_fast").unwrap_or(32.0),
        slow: f("rope.scaling.yarn_beta_slow").unwrap_or(1.0),
        loud: f("rope.scaling.attn_factor").or_else(|| f("rope.scaling.yarn_attn_factor")),
        whole: true,
    });
    let (freqs, loud) = turns(f("rope.freq_base").unwrap_or(10000.0), need("attention.key_length")?, how);
    let s = Shape {
        h: need("embedding_length")?,
        taps,
        reads: false,
        causal: false,
        blocks: need("block_count")?,
        nh,
        nkv: u("attention.head_count_kv").unwrap_or(nh),
        hd: need("attention.key_length")?,
        ff: need("feed_forward_length")?,
        per: u("conv_group_size").unwrap_or(0),
        freqs,
        loud,
        eps: meta.get("dflash.attention.layer_norm_rms_epsilon").and_then(|v| v.as_f64()).unwrap_or(1e-5) as f32,
        mask: meta.u64("tokenizer.ggml.mask_token_id").map(|v| v as u32),
        window: u("attention.sliding_window").unwrap_or(WINDOW).min(WINDOW),
        block: u("block_size").unwrap_or(BLOCK),
        scale: meta.get("dflash.embedding_scale").and_then(|v| v.as_f64()).map(|v| v as f32),
        cap: f("final_logit_softcapping").unwrap_or(0.0) as f32,
    };
    if s.block < 2 || s.block > BLOCK {
        return Err("this kind of drafter does not run yet".into());
    }
    let mut f = Files::open(&gm)?;
    f.t.retain(|n, _| !own_words(n));
    let names: Vec<String> = f.t.iter().filter(|(n, w)| w.ty == 30 && !n.starts_with("selector_pre") && !n.starts_with("selector_suc")).map(|(n, _)| n.clone()).collect();
    names.iter().for_each(|n| if n.ends_with(".bias") { f.plain(n) } else { f.shrink(n, 8) });
    let lean: Vec<String> = f.t.iter().filter(|(n, w)| n.ends_with(".bias") && w.ty != 0).map(|(n, _)| n.clone()).collect();
    lean.iter().for_each(|n| f.plain(n));
    Ok((f, s))
}

impl Draft {
    pub fn load(card: &mut Card, sp: &Spec, path: &Path) -> Result<Draft, String> {
        let (files, shape) = if path.is_dir() { from_dir(path, sp)? } else { from_file(path)? };
        let Shape { h, taps, reads, causal, blocks, nh, nkv, hd, ff, per, freqs, loud, eps, mask, window, block, scale, cap } = shape;
        let mask = mask.unwrap_or(if sp.arch == "gpt-oss" { 200000 } else { 201818 });
        if h != sp.hidden || mask as usize >= sp.vocab || taps.iter().any(|t| *t != LAST && *t >= sp.layers.len()) {
            return Err("the drafter belongs to another model".into());
        }
        let files = Arc::new(files);
        let batch = card.batch;
        let ask = |c: &mut Card, floats: usize| c.g.arena_alloc((floats * 4) as u64).map(|(a, b, o)| B { a, b, o });
        let mut w = HashMap::new();
        let mut names: Vec<String> = files.t.keys().filter(|n| !n.starts_with("selector_pre") && !n.starts_with("selector_suc")).cloned().collect();
        names.sort();
        for n in names {
            let t = files.t[&n];
            let key = format!("draft.{n}");
            if t.ty == 0 {
                card.put_vec(&key, &t.to_vec())?;
            } else {
                card.put(&key, &t, t.bytes())?;
            }
            if let Some(g) = card.w.remove(&key) {
                w.insert(n, g);
            }
        }
        let conv = per > 0;
        let wide = if conv { w.get("blk.0.attn_conv_proj.weight").map(|g| g.rows).ok_or("the drafter has no taps")? } else { 0 };
        let mut kv = Vec::new();
        for _ in 0..blocks {
            let bytes = ROWS * nkv * Spec::row_bytes(hd);
            kv.push((card.page(bytes)?, card.page(bytes)?));
        }
        let m = batch.max(BLOCK);
        let rank = files.t.get("selector_successor.weight").map(|w| w.cols).unwrap_or(0);
        let feat = ask(card, batch * taps.len() * h)?;
        let host = card.g.host_buffer((batch * taps.len() * h * 4) as u64)?;
        Ok(Draft {
            rank,
            x: ask(card, BLOCK * h)?,
            a: ask(card, BLOCK * h)?,
            p: ask(card, BLOCK * h)?,
            c: ask(card, m * h)?,
            coef: ask(card, BLOCK * wide.max(1))?,
            q: ask(card, m * nh * hd)?,
            k: ask(card, m * nkv * hd)?,
            v: ask(card, m * nkv * hd)?,
            r: ask(card, m * nh * hd)?,
            gate: ask(card, m * nh * hd)?,
            o: ask(card, BLOCK * nh * hd)?,
            up: ask(card, BLOCK * ff)?,
            side: ask(card, BLOCK * ff)?,
            y: ask(card, BLOCK * h)?,
            sel: ask(card, BLOCK * rank.max(1))?,
            rope: ask(card, m * hd)?,
            eps,
            reads,
            causal,
            freqs,
            loud,
            lean: files.t.keys().any(|n| n.ends_with(".bias")),
            mask,
            window,
            block,
            conv,
            scale: scale.unwrap_or(sp.embed_scale),
            cap,
            files,
            w,
            taps,
            feat,
            host,
            blocks,
            h,
            nh,
            nkv,
            hd,
            ff,
            per,
            wide,
            kv,
            base: 0,
            from: 0,
            seen: 0,
            rare: 0.0,
        })
    }

    pub fn tap_of(&self, l: usize) -> Option<usize> {
        self.taps.iter().position(|t| !self.reads && *t == l)
    }

    pub fn forget(&mut self) {
        (self.seen, self.from, self.base) = (LAST, LAST, LAST);
    }

    pub fn put(&self, tap: usize, n: usize, x: &[f32]) {
        let (h, k) = (self.h, self.taps.len());
        for t in 0..n {
            unsafe { std::ptr::copy_nonoverlapping(x[t * h..].as_ptr() as *const u8, self.host.2.add((t * k + tap) * h * 4), h * 4) };
        }
    }

    pub fn send(&self, card: &mut Card, tap: usize, n: usize) {
        let (h, k) = (self.h, self.taps.len());
        for t in 0..n {
            let at = ((t * k + tap) * h * 4) as u64;
            card.g.copy(self.host.1, at, self.feat.b, self.feat.o + at, (h * 4) as u64);
        }
    }

    pub fn take(&self, card: &mut Card, tap: usize, n: usize) {
        let (h, k, x) = (self.h, self.taps.len(), card.s[X]);
        for t in 0..n {
            card.g.copy(x.b, x.o + (t * h * 4) as u64, self.feat.b, self.feat.o + ((t * k + tap) * h * 4) as u64, (h * 4) as u64);
        }
        card.g.barrier();
    }

    pub fn back_to(&mut self, pos: usize) {
        if self.seen == LAST {
            return;
        }
        self.seen = self.seen.min(pos);
        self.from = self.from.min(self.seen);
    }

    pub fn known(&self) -> usize {
        self.seen
    }

    fn turn(&self, card: &mut Card, pos: usize, n: usize) {
        let half = self.hd / 2;
        let mut v = vec![0f32; n * self.hd];
        for t in 0..n {
            for (i, f) in self.freqs.iter().enumerate() {
                let (s, c) = ((pos + t) as f64 * f).sin_cos();
                v[t * self.hd + i] = c as f32 * self.loud;
                v[t * self.hd + half + i] = s as f32 * self.loud;
            }
        }
        let v: Vec<u32> = v.iter().map(|x| x.to_bits()).collect();
        card.g.barrier();
        card.g.update_u32(self.rope.b, self.rope.o, &v);
        card.g.barrier();
    }

    fn tilt(&self, card: &mut Card, b: usize, base: &str, y: u64, n: usize, len: usize) {
        if self.lean {
            let w = card.vector(&format!("draft.blk.{b}.{base}.bias"));
            card.ew_at(y, w, y, n, &Ew { len, how: BIAS, ..Default::default() }, [len; 3]);
        }
    }

    fn keys(&self, card: &mut Card, b: usize, x: u64, at: usize, n: usize, ask: bool) {
        let name = |s: &str| format!("blk.{b}.{s}.weight");
        let (nh, nkv, hd) = (self.nh, self.nkv, self.hd);
        if ask {
            card.mul_in(&self.w[&name("attn_q")], x, self.q.a, n, self.h, nh * hd);
        }
        card.mul_in(&self.w[&name("attn_k")], x, self.k.a, n, self.h, nkv * hd);
        card.mul_in(&self.w[&name("attn_v")], x, self.v.a, n, self.h, nkv * hd);
        card.g.barrier();
        if ask {
            self.tilt(card, b, "attn_q", self.q.a, n, nh * hd);
        }
        self.tilt(card, b, "attn_k", self.k.a, n, nkv * hd);
        self.tilt(card, b, "attn_v", self.v.a, n, nkv * hd);
        let ((kt, _), (vt, _)) = self.kv[b];
        let p = Push::new()
            .addr(self.q.a)
            .addr(self.k.a)
            .addr(self.v.a)
            .addr(self.r.a)
            .addr(self.gate.a)
            .addr(kt.a)
            .addr(vt.a)
            .addr(card.vector(&format!("draft.{}", name("attn_q_norm"))))
            .addr(card.vector(&format!("draft.{}", name("attn_k_norm"))))
            .addr(self.rope.a)
            .u32(at as u32)
            .u32(nh as u32)
            .u32(nkv as u32)
            .u32(hd as u32)
            .u32(hd as u32)
            .f32(self.eps)
            .u32(ROWS as u32)
            .u32((hd % 64 == 0) as u32)
            .u32(0)
            .u32(1)
            .u32(0)
            .u32(hd as u32);
        card.g.dispatch("qk_rope", &p, (n * (nh + nkv)) as u32);
    }

    fn make_room(&mut self, card: &mut Card, pos: usize, n: usize) {
        if pos < self.base || pos != self.seen {
            self.base = pos;
            self.from = pos;
            self.seen = pos;
            return;
        }
        if pos + n + BLOCK - self.base <= ROWS {
            return;
        }
        let keep = self.window.min(pos - self.from.max(self.base));
        let to = pos - keep;
        let row = (self.nkv * Spec::row_bytes(self.hd)) as u64;
        for ((_, k), (_, v)) in &self.kv {
            for b in [k, v] {
                card.g.copy(b.b, b.o + (to - self.base) as u64 * row, b.b, b.o, keep as u64 * row);
            }
        }
        card.g.barrier();
        self.base = to;
        self.from = self.from.max(to);
    }

    pub fn learn(&mut self, card: &mut Card, pos: usize, n: usize) {
        self.make_room(card, pos, n);
        let k = self.taps.len();
        card.mul_in(&self.w["fc.weight"], self.feat.a, self.c.a, n, k * self.h, self.h);
        card.g.barrier();
        let nm = |s: &str| Norm { w: format!("draft.{s}"), b: None, center: false };
        card.norm_at(&nm("enc.output_norm.weight"), self.c.a, self.c.a, self.h, self.eps, n);
        self.turn(card, pos, n);
        for b in 0..self.blocks {
            self.keys(card, b, self.c.a, pos - self.base, n, false);
            card.g.barrier();
        }
        self.seen = pos + n;
    }

    fn tap(&self, card: &mut Card, base: &str, x: u64, y: u64, side: u32, add: bool, rows: usize) {
        let p = Push::new()
            .addr(x)
            .addr(card.vector(&format!("draft.{base}")))
            .addr(self.coef.a)
            .addr(y)
            .u32(self.h as u32)
            .u32(rows as u32)
            .u32(self.per as u32)
            .u32(side)
            .u32(self.wide as u32)
            .u32(add as u32);
        card.g.dispatch("g_taps", &p, (rows * self.h).div_ceil(256) as u32);
        card.g.barrier();
    }

    fn join(&self, card: &mut Card, base: &str, rows: usize) {
        if self.conv {
            self.tap(card, base, self.y.a, self.x.a, 1, true, rows);
        } else {
            card.ew_at(self.y.a, self.y.a, self.x.a, rows, &Ew { len: self.h, add: true, ..Default::default() }, [self.h; 3]);
        }
    }

    pub fn guess(&mut self, card: &mut Card, big: &Files, last: u32, many: usize) -> Result<(Vec<u32>, Vec<f32>), String> {
        let h = self.h;
        let many = many.min(self.block - 1);
        let rows = if self.causal { many + 1 } else { self.block };
        let embd = big.t["token_embd.weight"];
        let mut x = vec![0f32; rows * h];
        embd.row_into(last as usize, &mut x[..h]);
        let mut m = vec![0f32; h];
        embd.row_into(self.mask as usize, &mut m);
        if self.scale != 1.0 {
            x[..h].iter_mut().chain(&mut m).for_each(|v| *v *= self.scale);
        }
        for t in 1..rows {
            x[t * h..(t + 1) * h].copy_from_slice(&m);
        }
        let at = self.seen - self.base;
        let nm = |s: String| Norm { w: format!("draft.{s}"), b: None, center: false };
        card.g.begin();
        unsafe { std::ptr::copy_nonoverlapping(x.as_ptr() as *const u8, self.host.2, x.len() * 4) };
        card.g.copy(self.host.1, 0, self.x.b, self.x.o, (x.len() * 4) as u64);
        card.g.barrier();
        self.turn(card, self.seen, rows);
        let back = (self.seen - self.from.max(self.base)).min(self.window) + self.block;
        for b in 0..self.blocks {
            let name = |s: &str| format!("blk.{b}.{s}.weight");
            card.norm_at(&nm(name("attn_norm")), self.x.a, self.a.a, h, self.eps, rows);
            let base = format!("blk.{b}.attn_conv_base");
            if self.conv {
                card.mul_in(&self.w[&name("attn_conv_proj")], self.a.a, self.coef.a, rows, h, self.wide);
                card.g.barrier();
                self.tap(card, &base, self.a.a, self.p.a, 0, false, rows);
            }
            let from = if self.conv { self.p.a } else { self.a.a };
            self.keys(card, b, from, at, rows, true);
            card.g.barrier();
            let ((kt, _), (vt, _)) = self.kv[b];
            let p = Push::new()
                .addr(self.r.a)
                .addr(self.gate.a)
                .addr(kt.a)
                .addr(vt.a)
                .addr(self.r.a)
                .addr(self.o.a)
                .u32((at + if self.causal { 1 } else { self.block }) as u32)
                .u32(self.nkv as u32)
                .u32(self.hd as u32)
                .u32((self.nh / self.nkv) as u32)
                .u32(u32::MAX / 8)
                .f32(1.0 / (self.hd as f32).sqrt())
                .u32(self.nh as u32)
                .u32(ROWS as u32)
                .u32((self.hd % 64 == 0) as u32)
                .u32(if self.causal { back + 1 - self.block } else { back } as u32)
                .addr(self.r.a)
                .u32(0)
                .f32(0.0)
                .u32(!self.causal as u32);
            card.g.dispatch("g_attn", &p, (rows * self.nkv * (self.nh / self.nkv).div_ceil(8)) as u32);
            card.g.barrier();
            card.mul_in(&self.w[&name("attn_output")], self.o.a, self.y.a, rows, self.nh * self.hd, h);
            card.g.barrier();
            self.tilt(card, b, "attn_output", self.y.a, rows, h);
            self.join(card, &base, rows);
            card.norm_at(&nm(name("ffn_norm")), self.x.a, self.a.a, h, self.eps, rows);
            let base = format!("blk.{b}.ffn_conv_base");
            if self.conv {
                card.mul_in(&self.w[&name("ffn_conv_proj")], self.a.a, self.coef.a, rows, h, self.wide);
                card.g.barrier();
                self.tap(card, &base, self.a.a, self.p.a, 0, false, rows);
            }
            card.mul_in(&self.w[&name("ffn_gate")], from, self.side.a, rows, h, self.ff);
            card.mul_in(&self.w[&name("ffn_up")], from, self.up.a, rows, h, self.ff);
            card.g.barrier();
            card.ew_at(self.side.a, self.up.a, self.up.a, rows, &Ew { len: self.ff, act: super::spec::SILU, how: TIMES, ..Default::default() }, [self.ff; 3]);
            card.mul_in(&self.w[&name("ffn_down")], self.up.a, self.y.a, rows, self.ff, h);
            card.g.barrier();
            self.join(card, &base, rows);
        }
        card.norm_at(&nm("output_norm.weight".into()), self.x.a, self.a.a, h, self.eps, rows);
        if self.rank > 0 {
            let hidden = self.w["selector_hidden.weight"];
            card.mul_in(&hidden, self.a.at(h), self.sel.a, many, h, self.rank);
        }
        self.rare += 0.05 * ((last as usize >= USUAL) as u32 as f32 - self.rare);
        let most = if self.rare < 0.12 { USUAL } else { usize::MAX };
        let (u, s) = card.words(self.a.at(h), h, many, self.sel, self.rank, most)?;
        let vocab = u.len() / many;
        let books = (self.rank > 0).then(|| (self.files.t["selector_predecessor.weight"], self.files.t["selector_successor.weight"]));
        let (mut out, mut sure) = (Vec::new(), Vec::new());
        let mut prev = last;
        let (mut a, mut b) = (vec![0f32; self.rank], vec![0f32; self.rank]);
        for t in 0..many {
            if let Some((pre, _)) = &books {
                pre.row_into(prev as usize, &mut a);
                a.iter_mut().zip(&s[t * self.rank..]).for_each(|(a, s)| *a *= s);
            }
            let mut top: Vec<(f32, u32)> = Vec::with_capacity(BEST + 1);
            let mut low = f32::MIN;
            for (i, v) in u[t * vocab..(t + 1) * vocab].iter().enumerate() {
                if *v > low {
                    let at = top.partition_point(|x| x.0 >= *v);
                    top.insert(at, (*v, i as u32));
                    top.truncate(BEST);
                    if top.len() == BEST {
                        low = top[BEST - 1].0;
                    }
                }
            }
            if self.cap > 0.0 {
                top.iter_mut().for_each(|x| x.0 = self.cap * (x.0 / self.cap).tanh());
            }
            if let Some((_, suc)) = &books {
                for x in top.iter_mut() {
                    suc.row_into(x.1 as usize, &mut b);
                    x.0 += crate::kernels::dot_ff(&a, &b);
                }
            }
            let best = top.iter().copied().max_by(|a, b| a.0.total_cmp(&b.0)).unwrap();
            let all: f32 = top.iter().map(|x| (x.0 - best.0).exp()).sum();
            out.push(best.1);
            sure.push(1.0 / all);
            prev = best.1;
        }
        Ok((out, sure))
    }
}
