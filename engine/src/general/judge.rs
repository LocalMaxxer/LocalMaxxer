use super::spec;
use crate::gguf::{Gguf, TensorInfo};
use crate::json::Json;
use crate::quant;
use crate::tuner::{hit_rate, Budget};

const GIB: f64 = 1073741824.0;
const SPARE: f64 = 0.75;
const GPU_EFF: f64 = 0.72;
const AHEAD: f64 = 1.6;
const CPU_EFF: f64 = 0.62;
const SSD_GBS: f64 = 0.9;
const SYNC_S: f64 = 0.0003;
const SYSTEM_GIB: f64 = 5.0;
pub const STEPS: [usize; 9] = [4096, 8192, 16384, 32768, 65536, 131072, 262144, 524288, 1048576];

pub struct Shape {
    pub arch: String,
    pub name: String,
    pub layers: usize,
    pub experts: usize,
    pub used: usize,
    pub context: usize,
    pub params: f64,
    pub bytes: f64,
    body: Vec<f64>,
    expert_bytes: f64,
    head: f64,
    side: f64,
    kv_per_token: f64,
    widest: f64,
    odd: Option<String>,
    next: bool,
}

fn expert(name: &str) -> bool {
    name.contains("_exps.")
}

pub fn shape(files: &[Gguf]) -> Result<Shape, String> {
    let meta = files.first().ok_or("no file")?;
    let arch = meta.str("general.architecture").ok_or("This file does not say which kind of model it is.")?.to_string();
    let u = |k: &str| meta.u64(&format!("{arch}.{k}")).map(|v| v as usize);
    let list = |k: &str| -> Vec<usize> { meta.get(&format!("{arch}.{k}")).and_then(|v| v.as_arr()).map(|v| v.iter().map(|x| x.as_u64().unwrap_or(0) as usize).collect()).unwrap_or_default() };
    let all: Vec<&TensorInfo> = files.iter().flat_map(|f| f.tensors.iter()).collect();
    let layers = u("block_count").unwrap_or(0).saturating_sub(u("nextn_predict_layers").unwrap_or(0));
    let mut s = Shape {
        name: meta.str("general.name").unwrap_or("").to_string(),
        layers,
        experts: u("expert_count").unwrap_or(0),
        used: u("expert_used_count").unwrap_or(0),
        context: u("context_length").unwrap_or(4096),
        params: 0.0,
        bytes: 0.0,
        body: vec![0.0; layers],
        expert_bytes: 0.0,
        head: 0.0,
        side: 0.0,
        kv_per_token: 0.0,
        widest: 0.0,
        odd: None,
        next: false,
        arch: arch.clone(),
    };
    let hidden = u("embedding_length").unwrap_or(0);
    let heads = u("attention.head_count").unwrap_or(list("attention.head_count").into_iter().max().unwrap_or(1)).max(1);
    let hd = u("attention.key_length").unwrap_or(hidden / heads);
    let kvs = list("attention.head_count_kv");
    let kv = u("attention.head_count_kv").unwrap_or(heads);
    let mut attn = vec![false; layers];
    let mut tied = 0.0;
    let mut own_head = false;
    for t in &all {
        let b = t.n_bytes as f64;
        s.bytes += b;
        s.params += t.n_elements as f64;
        s.next |= t.name.ends_with(".nextn.eh_proj.weight");
        if !quant::supported(t.ggml_type) && !matches!(t.ggml_type, 24..=28) {
            s.odd = Some(format!("This version uses the {} number format, which does not run yet. Pick another version.", t.type_name()));
        }
        let l = t.name.strip_prefix("blk.").and_then(|r| r.split('.').next()).and_then(|v| v.parse::<usize>().ok());
        if t.name.starts_with("per_layer_token_embd") || t.name.contains("ngram") {
            s.side += b;
        } else if let Some(l) = l.filter(|l| *l < layers) {
            if expert(&t.name) {
                s.expert_bytes += b;
            } else {
                s.body[l] += b;
                s.widest = s.widest.max((t.n_elements / t.dims[0].max(1)) as f64);
            }
            if t.name.contains("attn_q.") || t.name.contains("attn_qkv.") || t.name.contains("attn_kv_a") {
                attn[l] = true;
            }
        } else if t.name.starts_with("output.weight") {
            s.head = b;
            own_head = true;
        } else if t.name.starts_with("token_embd.") {
            tied = b;
        }
    }
    if !own_head {
        s.head = tied;
    }
    for (l, on) in attn.iter().enumerate() {
        let n = kvs.get(l).copied().unwrap_or(kv);
        if *on && n > 0 {
            s.kv_per_token += 2.0 * n as f64 * hd as f64 * 1.0625;
        }
    }
    Ok(s)
}

impl Shape {
    pub fn moe(&self) -> bool {
        self.experts > 1 && self.expert_bytes > 0.0
    }

    pub fn tuned(&self) -> bool {
        self.moe() && ["qwen4exp", "deepseek41"].contains(&self.arch.as_str())
    }

    fn why_not(&self, files: &[Gguf]) -> Option<String> {
        if let Some(o) = &self.odd {
            return Some(o.clone());
        }
        let has = |n: &str| files.iter().any(|f| f.tensors.iter().any(|t| t.name.contains(n)));
        let kind = match self.arch.as_str() {
            "clip" => Some("This file only adds image input to another model. It cannot chat by itself."),
            "dflash" => Some("This is a helper that speeds up another model. It cannot chat by itself."),
            "strata-ple" => Some("This is a lookup table for another program, not a model."),
            "controlvector" | "adapter" => Some("This is an add-on for another model. It cannot chat by itself."),
            _ => None,
        };
        if let Some(k) = kind {
            return Some(k.into());
        }
        if self.tuned() {
            return None;
        }
        if self.layers == 0 || self.head == 0.0 {
            return Some("This file holds no complete text model.".into());
        }
        let model = files[0].str("tokenizer.ggml.model").unwrap_or("gpt2");
        if !matches!(model, "gpt2" | "llama" | "gemma4") {
            return Some("The word list of this model is not supported yet.".into());
        }
        if has(".ssm_in.") || has("attn_kv_a_mqa") || has("time_mix") || matches!(self.arch.as_str(), "inkling2_loop" | "nanbeige" | "bert" | "nomic-bert" | "t5" | "rwkv7" | "mamba") || self.arch != "nemochonk" && has("hc_") {
            return Some(format!("The design of this model ({}) is not supported yet.", self.arch));
        }
        None
    }

    fn scratch(&self, vocab_gib: f64) -> f64 {
        0.12 + self.widest * 6.0 * 128.0 * 4.0 / GIB + vocab_gib
    }

    fn fits_shared_gpu(&self, vram_gib: f64) -> bool {
        self.bytes * 1.125 + (700.0 * 1024.0 * 1024.0) <= vram_gib * GIB
    }

    pub fn forecast(&self, b: &Budget, ctx: usize, held_vram: f64, held_ram: f64) -> Forecast {
        let vram = (b.usable_vram_gib - held_vram).max(0.0);
        let kv = self.kv_per_token * ctx as f64;
        let body: f64 = self.body.iter().sum();
        let use_gpu = !b.cpu_only && (!b.shared_memory || self.tuned() || self.fits_shared_gpu(vram));
        let room = if !use_gpu { 0.0 } else { (vram - SPARE - self.scratch(0.01)).max(0.0) * GIB };
        let whole = self.head + body + kv;
        let on_gpu = if room <= self.head { 0.0 } else { ((room - self.head) / (body + kv).max(1.0)).min(1.0) };
        let gpu_body = if on_gpu > 0.0 { self.head + body * on_gpu } else { 0.0 };
        let hot = if on_gpu >= 1.0 { (room - whole).clamp(0.0, self.expert_bytes) } else { 0.0 };
        let cold = self.expert_bytes - hot;
        let gpu_used = (gpu_body + kv * on_gpu + hot) / GIB;
        let gpu_from_ram = (gpu_used - b.carveout_gib).max(0.0);
        let ram_free = if b.shared_memory {
            (b.ram_total_gib - SYSTEM_GIB - held_ram - gpu_from_ram).max(0.0) * GIB
        } else {
            (b.ram_total_gib - SYSTEM_GIB - held_ram).max(1.0) * GIB
        };
        let cpu_body = body + self.head - gpu_body;
        let in_ram = cpu_body + cold;
        let off = (in_ram - ram_free).max(0.0);
        let used = if self.experts > 0 { self.used as f64 / self.experts as f64 } else { 0.0 };
        let hits = if self.expert_bytes > 0.0 { hit_rate(hot / self.expert_bytes, true) } else { 0.0 };
        let routed = self.expert_bytes * used;
        let gpu_read = gpu_body + routed * hits;
        let cpu_read = cpu_body + routed * (1.0 - hits);
        let lost = if in_ram > 0.0 { off / in_ram } else { 0.0 };
        let disk_read = if self.moe() { routed * (1.0 - hits) * lost * 0.35 + cpu_body * lost } else { off };
        let mut t = 0.0015 + gpu_read / (b.gpu_bw_gbs * GPU_EFF * 1e9) + cpu_read / (b.ram_bw_gbs * CPU_EFF * 1e9) + disk_read / (SSD_GBS * 1e9);
        if self.moe() && on_gpu > 0.0 {
            t += self.layers as f64 * SYNC_S;
        }
        let place = if off > 0.0 { "disk" } else if on_gpu >= 1.0 && cold <= 0.0 { "gpu" } else if on_gpu > 0.0 { "both" } else { "ram" };
        let gain = if self.next && !self.moe() { AHEAD } else { 1.0 };
        Forecast { tok_s: gain / t, place, vram: (gpu_body + kv * on_gpu + hot) / GIB, ram: in_ram / GIB, off: off / GIB }
    }

    pub fn most_context(&self, b: &Budget, held: f64) -> usize {
        let most = self.context.max(2048);
        let use_gpu = !b.cpu_only && (!b.shared_memory || self.tuned() || self.fits_shared_gpu((b.usable_vram_gib - held).max(0.0)));
        let room = if !use_gpu { (b.ram_total_gib - SYSTEM_GIB).max(1.0) * 0.4 } else { (b.usable_vram_gib - held).max(1.0) * 0.45 } * GIB;
        let fits = STEPS.iter().copied().filter(|s| *s <= most && self.kv_per_token * *s as f64 <= room).max().unwrap_or(4096);
        fits.min(most)
    }
}

impl Shape {
    pub fn listed(m: &crate::catalog::ModelSpec, v: &crate::catalog::Variant) -> Shape {
        let expert_bytes = m.expert_params * v.expert_bpw / 8.0;
        let body = m.body_params * v.body_bpw / 8.0;
        let head = m.embed_params * v.body_bpw.max(6.0) / 8.0;
        let experts = if m.expert_count > 0 { 1000 } else { 0 };
        Shape {
            arch: m.arch.into(),
            name: m.name.into(),
            layers: m.layers as usize,
            experts,
            used: (1000.0 * m.routed_params_per_token / m.expert_params.max(1.0)).round() as usize,
            context: m.max_context as usize,
            params: m.expert_params + m.body_params + m.embed_params,
            bytes: v.download_gb * 1e9,
            body: vec![body / m.layers as f64; m.layers as usize],
            expert_bytes,
            head,
            side: 0.0,
            kv_per_token: m.kv_kb_per_token * 1024.0,
            widest: 0.0,
            odd: None,
            next: false,
        }
    }

    fn sized(&self, bytes: f64) -> Shape {
        let k = (bytes - self.side).max(1.0) / (self.bytes - self.side).max(1.0);
        Shape { arch: self.arch.clone(), name: self.name.clone(), body: self.body.iter().map(|v| v * k).collect(), expert_bytes: self.expert_bytes * k, head: self.head * k, bytes, odd: None, ..*self }
    }
}

pub struct Forecast {
    pub tok_s: f64,
    pub place: &'static str,
    pub vram: f64,
    pub ram: f64,
    pub off: f64,
}

pub fn judge(paths: &[String], b: &Budget, ctx: Option<usize>, held_vram: f64, held_ram: f64, sizes: &[f64]) -> Result<Json, String> {
    let files: Vec<Gguf> = paths.iter().map(Gguf::open).collect::<Result<_, _>>()?;
    let s = shape(&files)?;
    let why = s.why_not(&files);
    let max = s.most_context(b, held_vram);
    let ctx = ctx.unwrap_or(max.min(32768)).min(s.context.max(2048));
    let f = s.forecast(b, ctx, held_vram, held_ram);
    let tpl = files[0].str("tokenizer.chat_template").unwrap_or("");
    let each: Vec<Json> = sizes
        .iter()
        .map(|n| {
            let f = s.sized(*n).forecast(b, ctx, held_vram, held_ram);
            Json::obj().set("tok_s", f.tok_s).set("place", f.place).set("vram_gb", f.vram).set("ram_gb", f.ram).set("disk_gb", f.off)
        })
        .collect();
    Ok(Json::obj()
        .set("each", each)
        .set("arch", s.arch.as_str())
        .set("name", s.name.as_str())
        .set("complete", files.iter().all(|g| g.complete))
        .set("moe", s.moe())
        .set("params", s.params)
        .set("active", s.params * if s.moe() { (s.bytes - s.side - s.expert_bytes * (1.0 - s.used as f64 / s.experts.max(1) as f64)) / s.bytes.max(1.0) } else { 1.0 })
        .set("layers", s.layers)
        .set("experts", s.experts)
        .set("used", s.used)
        .set("context", s.context)
        .set("context_max", max)
        .set("bytes", s.bytes)
        .set("tok_s", f.tok_s)
        .set("place", f.place)
        .set("vram_gb", f.vram)
        .set("ram_gb", f.ram)
        .set("disk_gb", f.off)
        .set("tuned", s.tuned())
        .set("ahead", s.next && !s.moe())
        .set("known", s.tuned() || spec::known(&s.arch))
        .set("thinks", super::calls::THINK.iter().any(|(a, _)| tpl.contains(a.trim_end())) || tpl.contains("reasoning_effort"))
        .set("tools", super::calls::writes_tools(tpl))
        .set("runs", why.is_none())
        .set("why", why))
}
