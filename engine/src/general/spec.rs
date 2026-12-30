use crate::gguf;
use crate::os::MappedFile;
use crate::quant;
use std::collections::HashMap;
use std::path::Path;

#[derive(Clone, Copy)]
pub struct W {
    pub ptr: *const u8,
    pub ty: u32,
    pub cols: usize,
    pub rows: usize,
    pub row_bytes: usize,
    pub fold: usize,
}

unsafe impl Send for W {}
unsafe impl Sync for W {}

impl W {
    pub fn bytes(&self) -> &'static [u8] {
        unsafe { std::slice::from_raw_parts(self.ptr, self.rows * self.row_bytes) }
    }

    fn at(&self, r: usize) -> usize {
        if self.fold > 0 { r + r / self.fold * self.fold } else { r }
    }

    pub fn row(&self, r: usize) -> &'static [u8] {
        assert!(r < self.rows);
        unsafe { std::slice::from_raw_parts(self.ptr.add(self.at(r) * self.row_bytes), self.row_bytes) }
    }

    pub fn part(&self, first: usize, rows: usize) -> W {
        assert!(first + rows <= self.rows && (self.fold == 0 || first % self.fold + rows <= self.fold));
        W { ptr: unsafe { self.ptr.add(self.at(first) * self.row_bytes) }, rows, fold: 0, ..*self }
    }

    pub fn row_into(&self, r: usize, out: &mut [f32]) {
        quant::dequantize(self.ty, self.row(r), self.cols, out).expect("dequantize");
    }

    pub fn to_vec(&self) -> Vec<f32> {
        let mut v = vec![0f32; self.rows * self.cols];
        for r in 0..self.rows {
            self.row_into(r, &mut v[r * self.cols..(r + 1) * self.cols]);
        }
        v
    }

    pub fn size(&self) -> u64 {
        (self.rows * self.row_bytes) as u64
    }
}

pub struct Files {
    _maps: Vec<MappedFile>,
    own: Vec<Vec<u8>>,
    pub t: HashMap<String, W>,
}

impl Files {
    pub fn open(gm: &gguf::Model) -> Result<Files, String> {
        let (mut maps, mut t) = (Vec::new(), HashMap::new());
        for s in &gm.shards {
            let map = MappedFile::open(&s.path)?;
            for ti in &s.tensors {
                if !quant::supported(ti.ggml_type) && !matches!(ti.ggml_type, 24..=28) {
                    return Err(format!("This file uses the {} format, which is not supported yet. Pick another version of the model.", ti.type_name()));
                }
                let (_, blk, bsz) = gguf::type_info(ti.ggml_type).ok_or("unknown format")?;
                let cols = ti.dims[0] as usize;
                let rows = (ti.n_elements / ti.dims[0].max(1)) as usize;
                let row_bytes = (ti.dims[0] / blk * bsz) as usize;
                let start = (s.data_offset + ti.offset) as usize;
                if start + rows * row_bytes > map.bytes().len() {
                    return Err("The model file is not complete. Download it again.".into());
                }
                t.insert(ti.name.clone(), W { ptr: unsafe { map.bytes().as_ptr().add(start) }, ty: ti.ggml_type, cols, rows, row_bytes, fold: 0 });
            }
            maps.push(map);
        }
        Ok(Files { _maps: maps, own: Vec::new(), t })
    }

    pub fn tensors(path: &Path, call: &dyn Fn(&str) -> Option<String>) -> Result<Files, String> {
        let map = MappedFile::open(path)?;
        let b = map.bytes();
        let long = b.get(..8).map(|x| u64::from_le_bytes(x.try_into().unwrap()) as usize).filter(|n| 8 + n <= b.len()).ok_or("this file is damaged")?;
        let head = crate::json::parse(std::str::from_utf8(&b[8..8 + long]).map_err(|_| "this file is damaged")?)?;
        let crate::json::Json::Obj(list) = &head else { return Err("this file is damaged".into()) };
        let mut t = HashMap::new();
        for (name, i) in list {
            let Some(to) = call(name) else { continue };
            let (ty, size) = match i.str_of("dtype") {
                Some("BF16") => (30, 2),
                Some("F16") => (1, 2),
                Some("F32") => (0, 4),
                _ => return Err(format!("{name} has an unknown number format")),
            };
            let nums = |k: &str| -> Vec<usize> { i.get(k).and_then(|v| v.as_arr()).map(|v| v.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default() };
            let (shape, at) = (nums("shape"), nums("data_offsets"));
            let cols = shape.last().copied().unwrap_or(1);
            let rows = shape.iter().product::<usize>() / cols.max(1);
            if at.len() != 2 || at[1] < at[0] || at[1] - at[0] != rows * cols * size || 8 + long + at[1] > b.len() {
                return Err("this file is damaged".into());
            }
            t.insert(to, W { ptr: unsafe { b.as_ptr().add(8 + long + at[0]) }, ty, cols, rows, row_bytes: cols * size, fold: 0 });
        }
        Ok(Files { _maps: vec![map], own: Vec::new(), t })
    }

    pub fn plain(&mut self, name: &str) {
        let w = self.t[name];
        self.keep(name, &w.to_vec(), w.cols);
    }

    pub fn shrink(&mut self, name: &str, ty: u32) {
        let w = self.t[name];
        if w.cols % 32 != 0 {
            return;
        }
        let (b, row_bytes) = super::small::pack(&w, ty);
        crate::os::release(&[w.bytes()]);
        self.t.insert(name.to_string(), W { ptr: b.as_ptr(), ty, row_bytes, ..w });
        self.own.push(b);
    }

    pub fn get(&self, name: &str) -> Option<W> {
        self.t.get(name).copied()
    }

    pub fn mapped(&self, w: &W) -> bool {
        let at = w.ptr as usize;
        !self.own.iter().any(|b| (b.as_ptr() as usize..b.as_ptr() as usize + b.len().max(1)).contains(&at))
    }

    fn keep(&mut self, name: &str, v: &[f32], cols: usize) {
        let b: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
        let w = W { ptr: b.as_ptr(), ty: 0, cols, rows: v.len() / cols, row_bytes: cols * 4, fold: 0 };
        self.own.push(b);
        self.t.insert(name.to_string(), w);
    }

    fn cut(&mut self, name: &str, parts: &[(String, usize)]) {
        for end in ["weight", "bias"] {
            let Some(w) = self.t.get(&format!("{name}.{end}")).copied() else { continue };
            let mut at = 0;
            for (to, rows) in parts {
                let v = if end == "bias" {
                    let each = w.row_bytes / w.cols;
                    W { ptr: unsafe { w.ptr.add(at * each) }, cols: *rows, row_bytes: rows * each, ..w }
                } else {
                    w.part(at, *rows)
                };
                self.t.insert(format!("{to}.{end}"), v);
                at += rows;
            }
        }
    }

    fn tidy(&mut self, l: usize, nh: usize, nkv: usize, hd: usize, d: &Delta, experts: usize) {
        let b = |n: &str| format!("blk.{l}.{n}");
        if let Some(w) = self.get(&b("ffn_gate_up_exps.weight")).filter(|w| experts > 0 && w.rows % (2 * experts) == 0) {
            let ff = w.rows / (2 * experts);
            self.t.insert(b("ffn_gate_exps.weight"), W { rows: ff * experts, fold: ff, ..w });
            self.t.insert(b("ffn_up_exps.weight"), W { ptr: unsafe { w.ptr.add(ff * w.row_bytes) }, rows: ff * experts, fold: ff, ..w });
        }
        let has = |s: &Files, n: &str| s.t.contains_key(&format!("blk.{l}.{n}.weight"));
        if has(self, "attn_qkv_gate") {
            self.cut(&b("attn_qkv_gate"), &[(b("attn_qkv"), 2 * d.kh * d.d + d.vh * d.d), (b("attn_gate"), d.vh * d.d)]);
        }
        if has(self, "ssm_beta") && has(self, "ssm_alpha") && has(self, "attn_qkv") {
            let (x, y) = (self.t[&b("ssm_beta.weight")], self.t[&b("ssm_alpha.weight")]);
            let mut v = x.to_vec();
            v.extend(y.to_vec());
            self.keep(&b("ssm_beta_alpha.weight"), &v, x.cols);
        }
        if has(self, "attn_qkv") && !has(self, "ssm_conv1d") && !has(self, "attn_q") {
            self.cut(&b("attn_qkv"), &[(b("attn_q"), nh * hd), (b("attn_k"), nkv * hd), (b("attn_v"), nkv * hd)]);
        }
        if let (Some(up), Some(down)) = (self.get(&b("ffn_up.weight")), self.get(&b("ffn_down.weight"))) {
            if up.rows == 2 * down.cols && !has(self, "ffn_gate") {
                self.cut(&b("ffn_up"), &[(b("ffn_gate"), down.cols), (b("half"), down.cols)]);
                if let Some(h) = self.t.remove(&b("half.weight")) {
                    self.t.insert(b("ffn_up.weight"), h);
                }
            }
        }
    }
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mix {
    None,
    Attn,
    Conv,
    Delta,
    Triple,
    Mamba,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Ffn {
    None,
    Gated,
    Plain,
    Moe,
}

pub const SILU: u32 = 1;
pub const GELU_TANH: u32 = 2;
pub const GELU: u32 = 3;
pub const RELU2: u32 = 5;
pub const RELU2_SOFT: u32 = 6;
pub const SIGMOID: u32 = 7;
pub const LIMITED: u32 = 12;

#[derive(Clone)]
pub struct Rope {
    pub dims: usize,
    pub freqs: Vec<f64>,
    pub scale: f32,
    pub axis: Vec<u8>,
}

impl Rope {
    pub fn place(&self, pos: usize) -> [f64; 3] {
        if self.axis.is_empty() { [pos as f64; 3] } else { crate::eyes::at(pos) }
    }

    pub fn angle(&self, place: &[f64; 3], i: usize) -> f64 {
        place[self.axis.get(i).copied().unwrap_or(0) as usize] * self.freqs[i]
    }
}

fn axes(arch: &str, parts: &[usize], half: usize) -> Vec<u8> {
    if parts.len() < 3 || parts[1] == 0 || parts.iter().take(3).sum::<usize>() != half {
        return Vec::new();
    }
    let blocks = ["qwen2", "glm", "paddle", "ernie"].iter().any(|k| arch.starts_with(k));
    let own = |i: usize| match (blocks, i % 3) {
        (true, _) => (i >= parts[0]) as u8 + (i >= parts[0] + parts[1]) as u8,
        (false, k) if k > 0 && i < 3 * parts[k] => k as u8,
        _ => 0,
    };
    (0..half).map(own).collect()
}

#[derive(Clone, Default)]
pub struct Norm {
    pub w: String,
    pub b: Option<String>,
    pub center: bool,
}

#[derive(Clone)]
pub struct Layer {
    pub mix: Mix,
    pub ffn: Ffn,
    pub nh: usize,
    pub nkv: usize,
    pub hd: usize,
    pub window: usize,
    pub rope: Option<usize>,
    pub from: Option<usize>,
    pub pre: Option<Norm>,
    pub post: Option<Norm>,
    pub ffn_pre: Option<Norm>,
    pub ffn_post: Option<Norm>,
    pub out_scale: f32,
}

#[derive(Clone, Default)]
pub struct Moe {
    pub n: usize,
    pub used: usize,
    pub ff: usize,
    pub sigmoid: bool,
    pub norm: bool,
    pub scale: f32,
}

#[derive(Clone, Default)]
pub struct Delta {
    pub kh: usize,
    pub vh: usize,
    pub d: usize,
    pub vd: usize,
    pub conv: usize,
    pub steps: usize,
}

#[derive(Clone)]
pub struct Spec {
    pub arch: String,
    pub hidden: usize,
    pub vocab: usize,
    pub ctx: usize,
    pub layers: Vec<Layer>,
    pub ropes: Vec<Rope>,
    pub pair: bool,
    pub center: bool,
    pub eps: f32,
    pub post_eps: f32,
    pub act: u32,
    pub cap: f32,
    pub parallel: bool,
    pub embed_scale: f32,
    pub res_scale: f32,
    pub logit_scale: f32,
    pub logit_cap: f32,
    pub attn_cap: f32,
    pub attn_scale: Option<f32>,
    pub qk_scale: f32,
    pub moe: Moe,
    pub delta: Delta,
    pub streams: usize,
    pub known: bool,
    pub next: Option<Layer>,
    pub embed_norm: bool,
    pub side: usize,
    pub twin: bool,
    pub spin: Option<std::sync::Arc<Spin>>,
}

pub struct Spin {
    pub block: usize,
    pub signs: Vec<(usize, Vec<f32>)>,
    pub names: std::collections::HashSet<String>,
    pub embed: bool,
    pub heads: (usize, usize, usize),
}

fn hadamard(x: &mut [f32], block: usize) {
    let r = 1.0 / (block as f32).sqrt();
    for b in x.chunks_mut(block) {
        let mut h = 1;
        while h < block {
            for pair in b.chunks_mut(2 * h) {
                let (p, q) = pair.split_at_mut(h);
                for (a, b) in p.iter_mut().zip(q) {
                    (*a, *b) = (*a + *b, *a - *b);
                }
            }
            h *= 2;
        }
        b.iter_mut().for_each(|v| *v *= r);
    }
}

impl Spin {
    fn read(meta: &gguf::Gguf, d: &Delta) -> Option<Spin> {
        let get = |k: &str| meta.get(&format!("prism.hadamard.{k}"));
        let block = get("block_size")?.as_u64()? as usize;
        let list = |k: &str| get(k).and_then(|v| v.as_arr());
        let names = |k: &str| list(k).map(|v| v.iter().filter_map(|x| x.as_str().map(str::to_string)).collect::<Vec<_>>()).unwrap_or_default();
        let values: Vec<f32> = list("sign_values")?.iter().map(|v| v.as_f64().unwrap_or(1.0) as f32).collect();
        let (mut signs, mut at) = (Vec::new(), 0);
        for w in list("sign_widths")? {
            let w = w.as_u64()? as usize;
            signs.push((w, values.get(at..at + w)?.to_vec()));
            at += w;
        }
        let mut all: std::collections::HashSet<String> = names("weight_names").into_iter().collect();
        if get("tied_output").and_then(|v| v.as_u64()).unwrap_or(0) != 0 {
            all.insert("output.weight".into());
        }
        Some(Spin { block, signs, names: all, embed: names("inverse_weight_names").iter().any(|n| n == "token_embd.weight"), heads: if get("gdn_v_grouped").and_then(|v| v.as_u64()).unwrap_or(0) != 0 && d.kh > 0 { (d.d, d.kh, d.vh / d.kh) } else { (1, 1, 1) } })
    }

    pub fn sign(&self, width: usize) -> &[f32] {
        &self.signs.iter().find(|s| s.0 == width).expect("signs").1
    }

    fn flip(&self, x: &mut [f32]) {
        let sign = self.sign(x.len());
        x.iter_mut().zip(sign).for_each(|(v, s)| *v *= s);
    }

    pub fn each(&self, name: &str) -> usize {
        if name.ends_with("ssm_out.weight") { self.heads.2 } else { 1 }
    }

    pub fn turn(&self, x: &mut [f32], name: &str) {
        let (d, kh, _) = self.heads;
        let each = self.each(name);
        if each > 1 {
            let old = x.to_vec();
            for (h, to) in x.chunks_mut(d).enumerate() {
                let from = (h / each + kh * (h % each)) * d;
                to.copy_from_slice(&old[from..from + d]);
            }
        }
        self.flip(x);
        hadamard(x, self.block);
    }

    pub fn back(&self, x: &mut [f32]) {
        hadamard(x, self.block);
        self.flip(x);
    }
}

const PAIRED: &[&str] = &[
    "llama", "llama4", "mistral", "mistral3", "mistral4", "ministral3", "deci", "baichuan", "starcoder", "internlm2", "minicpm", "xverse", "command-r", "cohere2", "olmo", "arctic", "deepseek", "deepseek2", "plm", "chatglm", "glm4", "granite", "granitemoe", "granitehybrid", "chameleon", "bailingmoe", "smollm3", "muse-glimmer", "arcee", "ernie4_5", "ernie4_5-moe", "yi", "solar", "k2-horizon", "minicpm5", "minicpm5_moe",
];

const HALVED: &[&str] = &[
    "qwen", "qwen2", "qwen2moe", "qwen3", "qwen3moe", "qwen3next", "qwen35", "qwen35moe", "gemma", "gemma2", "gemma3", "gemma4", "phi2", "phi3", "phimoe", "stablelm", "gptneox", "falcon", "falcon-h1", "starcoder2", "olmo2", "olmoe", "olmo3", "nemotron", "exaone", "exaone4", "bailingmoe2", "bailingmoe3", "dots1", "hunyuan-moe", "hunyuan-dense", "lfm2", "lfm2moe", "lfm3", "smallthinker", "glm4moe", "seed_oss", "gpt-oss", "minimax-m2", "afmoe", "mimo2", "nemochonk", "nemotron_h", "nemotron_h_moe", "dream", "openelm", "orion", "codeshell", "minicpm3", "plamo2", "spark2_5", "qwen2vl", "qwen3vl", "qwen3vlmoe",
];

pub fn known(arch: &str) -> bool {
    PAIRED.contains(&arch) || HALVED.contains(&arch)
}

pub fn yarn(freqs: &mut [f64], rd: usize, base: f64, factor: f64, orig: f64, fast: f64, slow: f64, whole: bool) {
    let corr = |rot: f64| (rd as f64 * (orig / (rot * 2.0 * std::f64::consts::PI)).ln()) / (2.0 * base.ln());
    let (low, high) = if whole { (corr(fast).floor(), corr(slow).ceil()) } else { (corr(fast), corr(slow)) };
    let (low, mut high) = (low.max(0.0), high.min(rd as f64 - 1.0));
    if (high - low).abs() < 1e-9 {
        high += 0.001;
    }
    for (i, f) in freqs.iter_mut().enumerate() {
        let far = ((i as f64 - low) / (high - low)).clamp(0.0, 1.0);
        *f = *f / factor * far + *f * (1.0 - far);
    }
}

impl Spec {
    pub fn read(gm: &gguf::Model, files: &mut Files, want_ctx: usize, pair: Option<bool>) -> Result<Spec, String> {
        let meta = gm.meta();
        let arch = meta.str("general.architecture").ok_or("This file does not say which kind of model it is.")?.to_string();
        let a = arch.as_str();
        let u = |k: &str| meta.u64(&format!("{a}.{k}")).map(|v| v as usize);
        let f = |k: &str| meta.get(&format!("{a}.{k}")).and_then(|v| v.as_f64());
        let list = |k: &str| -> Vec<usize> { meta.get(&format!("{a}.{k}")).and_then(|v| v.as_arr()).map(|v| v.iter().map(|x| x.as_u64().unwrap_or(0) as usize).collect()).unwrap_or_default() };
        let blocks = u("block_count").ok_or("The number of layers is missing in this file.")?;
        let n_layer = blocks.saturating_sub(u("nextn_predict_layers").unwrap_or(0));
        let embd = files.get("token_embd.weight").ok_or("This file holds no text model.")?;
        let hidden = u("embedding_length").unwrap_or(embd.cols);
        let heads = list("attention.head_count");
        let kvs = list("attention.head_count_kv");
        let nh0 = u("attention.head_count").unwrap_or(heads.iter().copied().max().unwrap_or(1)).max(1);
        let hd0 = u("attention.key_length").unwrap_or(hidden / nh0);
        let window = u("attention.sliding_window").unwrap_or(0);
        let wins = list("attention.sliding_window_pattern");
        let step = u("attention.sliding_window_pattern").unwrap_or(match a {
            "gemma2" | "gpt-oss" => 2,
            "gemma3" => 6,
            "cohere2" | "exaone4" | "olmo3" | "muse-glimmer" => 4,
            _ => 0,
        });
        let gpt = a == "gpt-oss";
        let muse = a == "muse-glimmer";
        let local = |l: usize| -> bool {
            if window == 0 {
                false
            } else if wins.len() >= n_layer {
                wins.get(l) == Some(&1)
            } else if step > 1 {
                if gpt { l % 2 == 0 } else { (l + 1) % step != 0 }
            } else {
                false
            }
        };
        let gemma = a.starts_with("gemma");
        let rms = f("attention.layer_norm_rms_epsilon");
        let center = rms.is_none() && f("attention.layer_norm_epsilon").is_some() || matches!(a, "phi2" | "gptneox" | "starcoder2" | "stablelm" | "falcon" | "command-r" | "cohere2" | "orion" | "nemotron");
        let base = f("rope.freq_base").unwrap_or(if gemma { 1e6 } else { 10000.0 });
        let rd = u("rope.dimension_count").unwrap_or(hd0).min(hd0);
        let plain = |base: f64, rd: usize| -> Vec<f64> { (0..rd / 2).map(|i| base.powf(-2.0 * i as f64 / rd as f64)).collect() };
        let mut freqs = plain(base, rd);
        let mut rscale = 1.0f32;
        let factor = f("rope.scaling.factor").or(f("rope.scale_linear")).unwrap_or(1.0);
        let orig = f("rope.scaling.original_context_length").unwrap_or(f("context_length").unwrap_or(4096.0));
        match meta.str(&format!("{a}.rope.scaling.type")) {
            Some("yarn") if factor > 1.0 => {
                yarn(&mut freqs, rd, base, factor, orig, f("rope.scaling.yarn_beta_fast").unwrap_or(32.0), f("rope.scaling.yarn_beta_slow").unwrap_or(1.0), true);
                rscale = match f("rope.scaling.attn_factor").or(f("rope.scaling.yarn_attn_factor")) {
                    Some(v) => v as f32,
                    None => (0.1 * factor.ln() + 1.0) as f32,
                };
                if f("rope.scaling.yarn_log_multiplier").map(|v| v != 0.0).unwrap_or(false) && a.starts_with("deepseek") {
                    rscale = 1.0;
                }
            }
            Some("linear") if factor > 1.0 => freqs.iter_mut().for_each(|v| *v /= factor),
            _ => {}
        }
        let long = want_ctx as f64 > orig;
        if let Some(w) = files.get(if long { "rope_factors_long.weight" } else { "rope_factors_short.weight" }) {
            freqs.iter_mut().zip(w.to_vec()).for_each(|(v, s)| *v /= s as f64);
            rscale = f("rope.scaling.attn_factor").unwrap_or(1.0) as f32;
        }
        if let Some(w) = files.get("rope_freqs.weight") {
            freqs.iter_mut().zip(w.to_vec()).filter(|(_, s)| *s != 0.0).for_each(|(v, s)| *v /= s as f64);
        }
        let mut ropes = vec![Rope { dims: rd, freqs, scale: rscale, axis: axes(a, &list("rope.dimension_sections"), rd / 2) }];
        let near = f("rope.freq_base_swa").or(if matches!(a, "gemma3" | "gemma4") { Some(10000.0) } else { None });
        if let Some(b) = near.filter(|_| window > 0) {
            let d = u("rope.dimension_count_swa").or(u("attention.key_length_swa")).unwrap_or(rd);
            ropes.push(Rope { dims: d, freqs: plain(b, d), scale: 1.0, axis: Vec::new() });
        }
        let delta = Delta {
            kh: u("ssm.group_count").unwrap_or(0),
            vh: u("ssm.time_step_rank").unwrap_or(0),
            d: u("ssm.state_size").unwrap_or(0),
            vd: if a == "nemochonk" { u("ssm.inner_size").unwrap_or(0) / u("ssm.group_count").unwrap_or(1).max(1) } else { u("ssm.state_size").unwrap_or(0) },
            conv: u("ssm.conv_kernel").unwrap_or(0),
            steps: if a == "nemochonk" { files.get("blk.0.ssm_beta.weight").map(|w| w.rows / u("ssm.group_count").unwrap_or(1).max(1)).unwrap_or(1) } else { 1 },
        };
        let more = (blocks > n_layer && files.get(&format!("blk.{n_layer}.nextn.eh_proj.weight")).is_some()) as usize;
        for l in 0..n_layer + more {
            let nh = heads.get(l).copied().filter(|_| heads.len() >= n_layer).unwrap_or(nh0).max(1);
            let nkv = kvs.get(l).copied().filter(|_| kvs.len() >= n_layer).or(u("attention.head_count_kv")).filter(|v| *v > 0).unwrap_or(nh);
            files.tidy(l, nh, nkv, hd0, &delta, u("expert_count").unwrap_or(0));
        }
        let files = &*files;
        let has = |n: &str| files.t.contains_key(n);
        let fused = |l: usize| has(&format!("blk.{l}.attn_qkv.weight"));
        let mut layers = Vec::with_capacity(n_layer + more);
        let own_kv = n_layer - u("attention.shared_kv_layers").unwrap_or(0).min(n_layer);
        for l in 0..n_layer + more {
            let t = |n: &str| format!("blk.{l}.{n}");
            let on = |n: &str| has(&t(n));
            let norm = |n: &str| on(&format!("{n}.weight")).then(|| Norm { w: t(&format!("{n}.weight")), b: on(&format!("{n}.bias")).then(|| t(&format!("{n}.bias"))), center });
            let mix = if on("shortconv.conv.weight") {
                Mix::Conv
            } else if on("ssm_alpha.weight") && on("attn_q.weight") {
                Mix::Triple
            } else if on("ssm_conv1d.weight") && (fused(l) || on("attn_qkv_gate.weight")) {
                Mix::Delta
            } else if on("ssm_in.weight") {
                Mix::Mamba
            } else if on("attn_q.weight") || fused(l) {
                Mix::Attn
            } else {
                Mix::None
            };
            let ffn = if on("ffn_gate_inp.weight") {
                Ffn::Moe
            } else if on("ffn_gate.weight") {
                Ffn::Gated
            } else if let Some(up) = files.get(&t("ffn_up.weight")) {
                let down = files.get(&t("ffn_down.weight")).ok_or("ffn_down is missing")?;
                if up.rows == 2 * down.cols { Ffn::Gated } else { Ffn::Plain }
            } else {
                Ffn::None
            };
            let nh = if heads.len() >= n_layer { heads[l.min(heads.len() - 1)] } else { nh0 }.max(1);
            let nkv = if kvs.len() >= n_layer { kvs[l.min(kvs.len() - 1)] } else { u("attention.head_count_kv").unwrap_or(nh) };
            let near = local(l);
            let hd = if a == "gemma4" {
                files.get(&t("attn_q_norm.weight")).map(|w| w.cols * w.rows).unwrap_or(hd0)
            } else if mix == Mix::Attn && !fused(l) {
                files.get(&t("attn_q.weight")).map(|w| w.rows / nh).filter(|h| *h == hd0 || *h != 2 * hd0).unwrap_or(hd0)
            } else {
                hd0
            };
            let bare = match a {
                "smollm3" => (l + 1) % 4 == 0,
                "cohere2" | "muse-glimmer" => !near,
                "nemochonk" => true,
                _ => false,
            };
            let (pa, pf, ff) = (norm("post_attention_norm"), norm("post_ffw_norm"), norm("ffn_norm"));
            let sandwich = pf.is_some() || ff.is_some();
            layers.push(Layer {
                mix,
                ffn,
                nh,
                nkv: if nkv == 0 { nh } else { nkv },
                hd,
                window: if near { window } else { 0 },
                rope: if bare { None } else { Some(if near && ropes.len() > 1 { 1 } else { 0 }) },
                from: if l < own_kv || l >= n_layer { None } else { (0..own_kv).rev().find(|k| local(*k) == near) },
                pre: norm("attn_norm"),
                post: pa.clone().filter(|_| sandwich),
                ffn_pre: ff.or(if sandwich { None } else { pa }),
                ffn_post: pf,
                out_scale: files.get(&t("layer_output_scale.weight")).map(|w| w.to_vec()[0]).unwrap_or(1.0),
            });
        }
        let next = if more > 0 { layers.pop().filter(|y: &Layer| y.mix == Mix::Attn && y.ffn == Ffn::Gated) } else { None };
        let first = layers.first().ok_or("This file holds no layers.")?;
        let parallel = meta.get(&format!("{a}.use_parallel_residual")).and_then(|v| v.as_u64()).map(|v| v != 0).unwrap_or(first.pre.is_some() && first.ffn_pre.is_none() && first.ffn_post.is_none() && first.ffn != Ffn::None);
        let act = match a {
            "gemma" | "gemma2" | "gemma3" | "gemma4" | "phi2" | "starcoder2" | "falcon" => GELU_TANH,
            "gptneox" => GELU,
            "nemotron" => RELU2,
            "nemotron_h" | "nemotron_h_moe" => RELU2,
            "nemochonk" => RELU2_SOFT,
            "gpt-oss" => LIMITED,
            "arcee" => RELU2,
            _ => SILU,
        };
        let big_gemma = matches!(a, "gemma2" | "gemma3") && matches!(n_layer, 46 | 62);
        let used = u("expert_used_count").unwrap_or(0);
        let effs = list("expert_feed_forward_length");
        let ff_moe = u("expert_feed_forward_length").unwrap_or(effs.iter().copied().max().unwrap_or(0));
        let n_exp = u("expert_count").unwrap_or(0);
        let sample = (0..n_layer).find_map(|l| files.get(&format!("blk.{l}.ffn_up_exps.weight")));
        let moe = Moe {
            n: n_exp,
            used,
            ff: sample.filter(|_| n_exp > 0).map(|w| w.rows / n_exp).unwrap_or(ff_moe),
            sigmoid: u("expert_gating_func").unwrap_or(1) == 2,
            norm: meta.get(&format!("{a}.expert_weights_norm")).and_then(|v| v.as_u64()).map(|v| v != 0).unwrap_or(!matches!(a, "qwen2moe")),
            scale: f("expert_weights_scale").map(|v| v as f32).filter(|v| *v != 0.0).unwrap_or(1.0),
        };
        let spin = Spin::read(meta, &delta).map(std::sync::Arc::new);
        let logit = f("logit_scale").unwrap_or(1.0) as f32;
        let vocab = files.get("output.weight").map(|w| w.rows).unwrap_or(embd.rows);
        Ok(Spec {
            hidden,
            vocab,
            ctx: u("context_length").unwrap_or(4096),
            layers,
            ropes,
            pair: pair.unwrap_or(PAIRED.contains(&a)),
            center,
            eps: rms.or(f("attention.layer_norm_epsilon")).unwrap_or(1e-5) as f32,
            post_eps: if muse { 1e-8 } else { rms.or(f("attention.layer_norm_epsilon")).unwrap_or(1e-5) as f32 },
            act,
            cap: if gpt { 7.0 } else { 16.0 },
            parallel,
            embed_scale: if gemma { (hidden as f32).sqrt() } else { f("embedding_scale").unwrap_or(1.0) as f32 },
            res_scale: f("residual_scale").unwrap_or(1.0) as f32,
            logit_scale: if a.starts_with("granite") || a.starts_with("minicpm") { 1.0 / logit } else { logit },
            logit_cap: f("final_logit_softcapping").unwrap_or(0.0) as f32,
            attn_cap: f("attn_logit_softcapping").unwrap_or(0.0) as f32,
            attn_scale: f("attention.scale").map(|v| v as f32).filter(|v| *v != 0.0).or(if big_gemma { Some(1.0 / (hidden as f32 / nh0 as f32).sqrt()) } else if a == "gemma4" { Some(1.0) } else { None }),
            qk_scale: if muse && files.get("blk.0.attn_q_norm.weight").map(|w| w.to_vec()[0] < 2.0).unwrap_or(true) { 3.87 } else { 1.0 },
            moe,
            delta,
            streams: u("hyper_connection.count").unwrap_or(1),
            known: known(a),
            next,
            embed_norm: muse,
            side: if has("per_layer_token_embd.weight") && has("per_layer_model_proj.weight") { u("embedding_length_per_layer_input").unwrap_or(0) } else { 0 },
            twin: a == "gemma4" && n_exp > 0,
            spin,
            arch: arch.clone(),
        })
    }

    pub fn experts(&self) -> bool {
        self.layers.iter().any(|l| l.ffn == Ffn::Moe)
    }

    pub fn recurrent(&self) -> bool {
        self.layers.iter().any(|l| !matches!(l.mix, Mix::Attn | Mix::None))
    }

    pub fn kv_words(hd: usize) -> usize {
        if hd % 64 == 0 { hd / 4 + hd / 64 } else { hd / 2 }
    }

    pub fn row_bytes(hd: usize) -> usize {
        Spec::kv_words(hd) * 4
    }

    pub fn room_of(&self, l: usize, ctx: usize) -> u64 {
        let one = self.state_bytes(l, ctx);
        if matches!(self.layers[l].mix, Mix::Attn | Mix::None) { one } else { 5 * one + (3 << 19) }
    }

    pub fn state_bytes(&self, l: usize, ctx: usize) -> u64 {
        let y = &self.layers[l];
        let d = &self.delta;
        (match y.mix {
            Mix::Attn if y.from.is_some() => 0,
            Mix::Attn => 2 * ctx * y.nkv * Spec::kv_words(y.hd) * 4,
            Mix::Conv => 4 * self.hidden * 4,
            Mix::Delta => (d.vh * d.d * d.d + d.conv * (2 * d.kh * d.d + d.vh * d.d)) * 4,
            Mix::Triple => (d.kh * d.d * d.vd + d.conv * d.kh * (d.d + d.steps * (d.d + d.vd))) * 4,
            _ => 0,
        }) as u64
    }
}

pub fn open(path: &Path) -> Result<gguf::Model, String> {
    let gm = gguf::Model::open(path)?;
    if !gm.missing.is_empty() || gm.shards.iter().any(|s| !s.complete) {
        return Err("The model is not fully downloaded yet.".into());
    }
    Ok(gm)
}
