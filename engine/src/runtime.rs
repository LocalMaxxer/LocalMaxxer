use crate::gguf;
use crate::gmodel::{GSession, GpuModel};
use crate::ipc;
use crate::json::Json;
use crate::model;
use crate::tokenizer::{self, ChatMessage, Effort, StreamDecoder};
use crate::tools;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

pub struct Engine {
    pub model: Arc<model::Model>,
    pub gpu: std::sync::Mutex<Option<GpuState>>,
    pub tok: tokenizer::Tokenizer,
    usage_path: PathBuf,
    pub turbo: bool,
}

fn read_usage(path: &Path, n_layer: usize, n_expert: usize) -> Option<Vec<f32>> {
    let b = std::fs::read(path).ok()?;
    if b.len() != 8 + n_layer * n_expert * 4 || u32::from_le_bytes(b[0..4].try_into().ok()?) as usize != n_layer || u32::from_le_bytes(b[4..8].try_into().ok()?) as usize != n_expert {
        return None;
    }
    let v: Vec<f32> = b[8..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    v.iter().all(|x| x.is_finite() && *x >= 0.0).then_some(v)
}

fn write_usage(path: &Path, n_layer: usize, n_expert: usize, v: &[f32]) {
    let mut b = Vec::with_capacity(8 + v.len() * 4);
    b.extend_from_slice(&(n_layer as u32).to_le_bytes());
    b.extend_from_slice(&(n_expert as u32).to_le_bytes());
    for x in v {
        b.extend_from_slice(&x.to_le_bytes());
    }
    let tmp = path.with_extension("tmp");
    if std::fs::write(&tmp, &b).is_ok() {
        let _ = std::fs::rename(&tmp, path);
    }
}

impl Engine {
    pub fn save_usage(&self) {
        let snapshot = self.gpu.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|st| st.model.usage());
        if let Some((nl, ne, v)) = snapshot {
            write_usage(&self.usage_path, nl, ne, &v);
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        let snapshot = self.gpu.get_mut().unwrap_or_else(|e| e.into_inner()).as_ref().map(|st| st.model.usage());
        if let Some((nl, ne, v)) = snapshot {
            write_usage(&self.usage_path, nl, ne, &v);
        }
    }
}

pub static WARMING: AtomicBool = AtomicBool::new(false);

struct Warming;

impl Drop for Warming {
    fn drop(&mut self) {
        WARMING.store(false, Ordering::Relaxed);
    }
}

pub fn start_ram_warm(e: &Engine) {
    let mut gpu = e.gpu.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(st) = gpu.as_mut() {
        st.model.start_warm_reported();
    }
}

pub fn warm(engine: std::sync::Weak<Engine>) {
    let _on = Warming;
    let t0 = std::time::Instant::now();
    let mut total = 0;
    loop {
        let Some(e) = engine.upgrade() else { return };
        let mut gpu = e.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let Some(st) = gpu.as_mut() else { return };
        let filled = st.model.warm_step(24).unwrap_or(0);
        total += filled;
        if filled == 0 {
            ipc::log("info", format!("gpu cache filled with {total} experts in {:.1}s", t0.elapsed().as_secs_f64()));
            return;
        }
        drop(gpu);
        drop(e);
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

pub struct GpuState {
    pub model: GpuModel,
    live: Option<(GSession, Vec<u32>)>,
    snap: Option<(GSession, Vec<u32>)>,
    base: Option<(GSession, Vec<u32>)>,
}

impl GpuState {
    fn prepare(&mut self, ids: &[u32]) -> Result<usize, String> {
        let usable = |c: &[u32]| c.len() < ids.len() && ids.starts_with(c);
        if let Some((_, c)) = &self.live {
            if usable(c) {
                let n = c.len();
                self.keep(n, ids);
                return Ok(n);
            }
        }
        if let Some((s, c)) = self.snap.clone() {
            if usable(&c) {
                self.live = None;
                self.model.restore()?;
                let n = c.len();
                self.live = Some((s, c));
                self.keep(n, ids);
                return Ok(n);
            }
        }
        if let Some((s, c)) = self.base.clone() {
            if usable(&c) {
                self.live = None;
                self.model.restore_base()?;
                let n = c.len();
                self.live = Some((s, c));
                self.keep(n, ids);
                return Ok(n);
            }
        }
        self.live = None;
        self.snap = None;
        self.base = None;
        let s = self.model.session()?;
        self.live = Some((s, Vec::new()));
        Ok(0)
    }

    fn keep(&mut self, from: usize, ids: &[u32]) {
        let ok = |t: &[u32]| t.len() <= from || ids.starts_with(t);
        if self.snap.as_ref().map(|(_, t)| !ok(t)).unwrap_or(false) {
            self.snap = None;
        }
        if self.base.as_ref().map(|(_, t)| !ok(t)).unwrap_or(false) {
            self.base = None;
        }
    }

    fn has_base(&self, prefix: &[u32]) -> bool {
        self.base.as_ref().map(|(_, c)| c.as_slice() == prefix).unwrap_or(false)
    }

    fn mark_base(&mut self) -> Result<(), String> {
        self.model.snapshot_base()?;
        self.base = self.live.clone();
        Ok(())
    }

    fn feed(&mut self, toks: &[u32], want: bool, swaps: usize) -> Result<Option<Vec<f32>>, String> {
        let (s, c) = self.live.as_mut().ok_or("no active session")?;
        match self.model.forward_batch(s, toks, want) {
            Ok(r) => {
                c.extend_from_slice(toks);
                self.model.maintain_n(toks.len(), swaps)?;
                Ok(r)
            }
            Err(e) => {
                self.live = None;
                Err(e)
            }
        }
    }

    fn spec(&mut self, anchor: u32, k: usize, params: &GenParams, rng: &mut u64) -> Result<(Vec<u32>, u32), String> {
        let (s, c) = self.live.as_mut().ok_or("no active session")?;
        let greedy = params.temp <= 0.0;
        let (cands, hp) = self.model.draft_cands(anchor, s.pos)?;
        let dr = self.model.drafter.as_ref().ok_or("no drafter")?;
        let (d, qs) = if greedy { (dr.walk(anchor, &cands, &hp, true), Vec::new()) } else { dr.walk_sample(anchor, &cands, &hp, params.temp, params.top_p, rng) };
        let k = k.min(d.len());
        let mut toks = Vec::with_capacity(k + 1);
        toks.push(anchor);
        toks.extend_from_slice(&d[..k]);
        let before = s.clone();
        let lg = match self.model.forward_verify(s, &toks, false) {
            Ok(v) => v,
            Err(e) => {
                self.live = None;
                return Err(e);
            }
        };
        let vocab = lg.len() / toks.len();
        let mut acc = 0;
        let next = loop {
            let row = &lg[acc * vocab..(acc + 1) * vocab];
            if acc == k {
                break model::sample(row, params.temp, params.top_k, params.top_p, rng);
            }
            if greedy {
                let t = model::argmax(row);
                if t == d[acc] {
                    acc += 1;
                    continue;
                }
                break t;
            }
            let p = model::sample_dist(row, params.temp, params.top_k, params.top_p);
            let pd = p.iter().find(|x| x.0 == d[acc]).map(|x| x.1).unwrap_or(0.0);
            let qd = qs[acc].iter().find(|x| x.0 == d[acc]).map(|x| x.1).unwrap_or(1.0).max(1e-9);
            if model::uniform(rng) < (pd / qd).min(1.0) {
                acc += 1;
                continue;
            }
            let res: Vec<(u32, f32)> = p.iter().map(|&(t, pt)| (t, (pt - qs[acc].iter().find(|x| x.0 == t).map(|x| x.1).unwrap_or(0.0)).max(0.0))).collect();
            let z: f32 = res.iter().map(|r| r.1).sum();
            break if z > 1e-9 { model::draw(&res.iter().map(|&(t, v)| (t, v / z)).collect::<Vec<_>>(), rng) } else { model::draw(&p, rng) };
        };
        if acc < k {
            self.model.rollback_to(s, &before, &toks, acc)?;
        }
        c.extend_from_slice(&toks[..=acc]);
        self.model.maintain_n(acc + 1, 3)?;
        Ok((d[..acc].to_vec(), next))
    }
    fn check(&mut self, anchor: u32, guess: &[u32], params: &GenParams, rng: &mut u64) -> Result<(Vec<u32>, u32), String> {
        let (s, c) = self.live.as_mut().ok_or("no active session")?;
        let mut toks = Vec::with_capacity(guess.len() + 1);
        toks.push(anchor);
        toks.extend_from_slice(guess);
        let before = s.clone();
        let lg = match self.model.forward_verify(s, &toks, false) {
            Ok(v) => v,
            Err(e) => {
                self.live = None;
                return Err(e);
            }
        };
        let vocab = lg.len() / toks.len();
        let mut acc = 0;
        let next = loop {
            let t = model::sample(&lg[acc * vocab..(acc + 1) * vocab], params.temp, params.top_k, params.top_p, rng);
            if acc == guess.len() || t != guess[acc] {
                break t;
            }
            acc += 1;
        };
        if acc < guess.len() {
            self.model.rollback_to(s, &before, &toks, acc)?;
        }
        c.extend_from_slice(&toks[..=acc]);
        self.model.maintain_n(acc + 1, 3)?;
        Ok((guess[..acc].to_vec(), next))
    }

    fn mark(&mut self) -> Result<(), String> {
        self.snap = None;
        self.model.snapshot()?;
        self.snap = self.live.clone();
        Ok(())
    }
}

pub fn models_dir() -> PathBuf {
    if let Ok(p) = std::env::var("LMX_MODELS") {
        return PathBuf::from(p);
    }
    let exe = std::env::current_exe().unwrap_or_default();
    let mut candidates = Vec::new();
    if let Some(dir) = exe.parent() {
        candidates.push(dir.join("models"));
        let mut up = dir.to_path_buf();
        for _ in 0..4 {
            if let Some(p) = up.parent() {
                up = p.to_path_buf();
                candidates.push(up.join("models"));
            }
        }
    }
    candidates.into_iter().find(|p| p.is_dir()).unwrap_or_else(|| PathBuf::from("models"))
}

fn is_weights(name: &str) -> bool {
    name.ends_with(".gguf") && !name.starts_with("mtp-") && !name.starts_with("mmproj")
}

pub fn find_model_file(id: &str) -> Option<PathBuf> {
    find_variant(id, None)
}

pub fn find_variant(id: &str, prefer: Option<&str>) -> Option<PathBuf> {
    let root = models_dir().join(id);
    let mut dirs = Vec::new();
    if let Some(p) = prefer.filter(|p| !p.is_empty() && !p.contains(['/', '\\', ':']) && p != &"..") {
        if root.join(p).is_dir() {
            dirs.push(root.join(p));
        }
    }
    if let Some(spec) = crate::catalog::MODELS.iter().find(|m| m.id == id) {
        let mut vs: Vec<&crate::catalog::Variant> = spec.variants.iter().collect();
        vs.sort_by_key(|v| (Some(v.id) != prefer, std::cmp::Reverse(v.quality)));
        dirs.extend(vs.iter().map(|v| root.join(v.dir)));
    }
    dirs.push(root.clone());
    if let Ok(rd) = std::fs::read_dir(&root) {
        dirs.extend(rd.flatten().map(|e| e.path()).filter(|p| p.is_dir()));
    }
    for d in dirs {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.file_name().and_then(|n| n.to_str()).map(is_weights).unwrap_or(false)).collect();
        files.sort();
        for f in files {
            let name = f.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if name.contains("-of-") && !name.contains("-00001-of-") {
                continue;
            }
            if let Ok(m) = gguf::Model::open(&f) {
                if m.missing.is_empty() && m.shards.iter().all(|s| s.complete) {
                    return Some(f);
                }
            }
        }
    }
    None
}

pub fn drafter_dir(id: &str) -> Option<PathBuf> {
    if std::env::var("LMX_NOTURBO").is_ok() {
        return None;
    }
    let rd = std::fs::read_dir(models_dir().join(id)).ok()?;
    rd.flatten().map(|e| e.path()).find(|p| p.is_dir() && p.file_name().and_then(|n| n.to_str()).map(|n| n == "turbo").unwrap_or(false) && p.join("model.safetensors").is_file() && p.join("config.json").is_file())
}

pub fn load(id: &str, threads: usize, context: usize, prefer: Option<&str>, turbo: bool) -> Result<(Engine, Option<String>), String> {
    let tdir = if turbo { drafter_dir(id) } else { None };
    let mut active = false;
    let path = find_variant(id, prefer).ok_or(format!("{id} is not downloaded yet"))?;
    let used = path.parent().and_then(|d| d.file_name()).and_then(|n| n.to_str()).and_then(|dir| crate::catalog::MODELS.iter().find(|m| m.id == id).and_then(|m| m.variants.iter().find(|v| v.dir == dir)).map(|v| v.id.to_string()));
    ipc::log("info", format!("loading {}", path.display()));
    let usage_path = path.parent().map(|p| p.join("expert-usage.bin")).unwrap_or_else(|| PathBuf::from("expert-usage.bin"));
    let tok = tokenizer::Tokenizer::from_gguf(&gguf::Gguf::open(&path)?)?;
    let model = Arc::new(model::Model::load(Path::new(&path), threads)?);
    let gpu = if std::env::var("LMX_CPU").is_ok() {
        None
    } else {
        let probe = crate::hw::probe();
        match probe.primary_gpu().filter(|g| g.discrete).map(|g| (g.index, g.usable_vram_bytes())) {
            Some((i, full)) => {
                let step: u64 = 384 << 20;
                let mut cut: u64 = 0;
                loop {
                    let budget = full.saturating_sub(cut);
                    let retry = cut < 3 * step;
                    match GpuModel::load(Arc::clone(&model), i, context, budget, tdir.is_some()) {
                        Ok(mut g) => {
                            ipc::log("info", format!("GPU: {:.2} GB in VRAM, {} expert cache slots, budget {:.2} GB, context {context}", g.g.vram_used as f64 / 1e9, g.cached_experts().1, budget as f64 / 1e9));
                            if let Some(dir) = &tdir {
                                match g.attach_drafter(dir) {
                                    Ok(()) => {
                                        active = true;
                                        ipc::log("info", format!("turbo drafter loaded from {}", dir.display()))
                                    }
                                    Err(e) if retry && e.contains("allocat") => {
                                        ipc::log("info", format!("turbo drafter did not fit ({e}), reloading with a smaller expert cache"));
                                        drop(g);
                                        cut += step;
                                        continue;
                                    }
                                    Err(e) => ipc::log("info", format!("turbo drafter unavailable: {e}")),
                                }
                            }
                            if let Some(v) = read_usage(&usage_path, model.cfg.n_layer, model.cfg.n_expert) {
                                g.set_usage(&v);
                            }
                            break Some(GpuState { model: g, live: None, snap: None, base: None });
                        }
                        Err(e) if retry && e.contains("allocat") => {
                            ipc::log("info", format!("GPU load did not fit ({e}), retrying with a smaller expert cache"));
                            cut += step;
                        }
                        Err(e) => {
                            ipc::log("info", format!("GPU path unavailable: {e}"));
                            break None;
                        }
                    }
                }
            }
            None => None,
        }
    };
    Ok((Engine { model, gpu: std::sync::Mutex::new(gpu), tok, usage_path, turbo: active }, used))
}

pub const PREFILL_SWAPS_PER_TOKEN: usize = 4;
const LFM_QUICK_THINK: usize = 160;

#[derive(Clone)]
pub struct GenParams {
    pub effort: Effort,
    pub temp: f32,
    pub top_k: usize,
    pub top_p: f32,
    pub max_tokens: usize,
    pub think_limit: usize,
    pub no_tools: bool,
    pub act_first: bool,
    pub copy_ahead: bool,
}

impl GenParams {
    pub fn for_effort(effort: Effort, max_tokens: usize) -> GenParams {
        if effort == Effort::Off {
            GenParams { effort, temp: 0.7, top_k: 20, top_p: 0.8, max_tokens, think_limit: 0, no_tools: false, act_first: false, copy_ahead: false }
        } else {
            GenParams { effort, temp: 1.0, top_k: 20, top_p: 0.95, max_tokens, think_limit: 0, no_tools: false, act_first: false, copy_ahead: false }
        }
    }
}

fn run(gpu: &mut Option<GpuState>, cpu: &model::Model, s: &mut model::Session, ts: &[u32], want: bool, swaps: usize) -> Option<Vec<f32>> {
    match gpu.as_mut() {
        Some(st) => st.feed(ts, want, swaps).unwrap_or_else(|e| {
            ipc::log("error", format!("GPU forward failed: {e}"));
            None
        }),
        None => {
            let mut r = None;
            for (i, &t) in ts.iter().enumerate() {
                r = cpu.forward(s, t, want && i + 1 == ts.len());
            }
            r
        }
    }
}

pub enum AgentMsg {
    Decision { call: String, allow: bool, always: bool },
    Output { call: String, ok: bool, text: String, title: Option<String>, model: Option<String>, path: Option<String>, added: usize, removed: usize },
    Answer { call: String, text: String },
}

impl AgentMsg {
    fn call(&self) -> &str {
        match self {
            AgentMsg::Decision { call, .. } | AgentMsg::Output { call, .. } | AgentMsg::Answer { call, .. } => call,
        }
    }
}

struct Turn {
    text: String,
    reasoning: String,
    calls: Vec<tokenizer::ToolCall>,
    n: usize,
    cancelled: bool,
    full: bool,
    prompt: usize,
    reused: usize,
    ttft_ms: f64,
    secs: f64,
}

fn seen_before(all: &[u32], most: usize) -> Vec<u32> {
    let n = all.len();
    for len in [4usize, 3, 2] {
        if n <= len {
            continue;
        }
        let tail = &all[n - len..];
        if let Some(j) = (0..n - len).rev().find(|&j| &all[j..j + len] == tail) {
            return all[j + len..(j + len + most).min(n)].to_vec();
        }
    }
    Vec::new()
}

fn run_turn(engine: &Engine, id: &str, ids: &[u32], params: &GenParams, cancel: &AtomicBool, base_len: usize) -> Result<Turn, String> {
    let tok = &engine.tok;
    let start = Instant::now();
    let mut gpu_guard = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
    let room = gpu_guard.as_ref().map(|st| st.model.max_t.saturating_sub(ids.len() + 8)).unwrap_or(usize::MAX);
    let max_tokens = params.max_tokens.min(room);
    let mut s = engine.model.session();
    if let Some(st) = gpu_guard.as_ref() {
        let limit = st.model.max_t;
        if ids.len() + 16 > limit {
            return Err(format!("This chat is {} tokens long, which is more than the context length of {} tokens. Compact the chat, raise the context length, or start a new chat.", ids.len(), limit));
        }
    }
    let reused = match gpu_guard.as_mut() {
        Some(st) => st.prepare(ids).unwrap_or_else(|e| {
            ipc::log("error", format!("GPU session failed: {e}"));
            0
        }),
        None => 0,
    };
    ipc::send(&Json::obj().set("type", "gen_start").set("id", id).set("prompt_tokens", ids.len()).set("prefilled_tokens", reused));
    let mut logits = None;
    let mut cancelled = false;
    let chunk = gpu_guard.as_ref().map(|st| st.model.prefill_chunk()).unwrap_or(1);
    let end = ids.len() - 1;
    let split = if base_len > reused && base_len <= end && gpu_guard.as_ref().map(|st| !st.has_base(&ids[..base_len])).unwrap_or(false) { base_len } else { reused };
    for (a, b) in [(reused, split), (split, end)] {
        for ch in ids[a..b].chunks(chunk) {
            if cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            run(&mut gpu_guard, &engine.model, &mut s, ch, false, PREFILL_SWAPS_PER_TOKEN * ch.len());
        }
        if a == reused && split > reused && !cancelled {
            if let Some(st) = gpu_guard.as_mut() {
                if let Err(e) = st.mark_base() {
                    ipc::log("error", format!("GPU base snapshot failed: {e}"));
                }
            }
        }
    }
    if !cancelled {
        if let Some(st) = gpu_guard.as_mut() {
            if let Err(e) = st.mark() {
                ipc::log("error", format!("GPU snapshot failed: {e}"));
            }
        }
        logits = run(&mut gpu_guard, &engine.model, &mut s, &ids[ids.len() - 1..], true, 3);
    }
    let ttft_ms = start.elapsed().as_secs_f64() * 1000.0;
    let stops: Vec<u32> = ["<|im_end|>", "<|endoftext|>", "<|return|>", "<|call|>", "<|user|>", "<|observation|>", "<turn|>"].iter().filter_map(|t| tok.special(t)).chain(Some(tok.eos)).collect();
    let mut rng = (start.elapsed().as_nanos() as u64) ^ 0x9E37_79B9_7F4A_7C15 ^ (std::process::id() as u64) << 32;
    let first = Instant::now();
    let gemma = tok.style == tokenizer::ChatStyle::Gemma;
    let think_end = if gemma { tok.special("<channel|>") } else { tok.special("</think>") };
    let mut out = Out {
        id,
        tok,
        dec: StreamDecoder::default(),
        pending: String::new(),
        pending_n: 0,
        n: 0,
        thinking: params.effort != Effort::Off && think_end.is_some() && !matches!(tok.style, tokenizer::ChatStyle::QwenPlain | tokenizer::ChatStyle::Harmony | tokenizer::ChatStyle::ThinkPlain | tokenizer::ChatStyle::Gemma),
        think_end,
        think_start: if gemma { tok.special("<|channel>") } else { tok.special("<think>") },
        skip_line: false,
        call_sent: 0,
        harmony: if tok.style == tokenizer::ChatStyle::Harmony { ["<|channel|>", "<|message|>", "<|end|>", "<|start|>"].iter().map(|s| tok.special(s)).collect::<Option<Vec<u32>>>().map(|v| [v[0], v[1], v[2], v[3]]) } else { None },
        hmode: 1,
        hchan: String::new(),
        last_flush: Instant::now(),
        raw: String::new(),
        reasoning: String::new(),
        think_n: 0,
        call: None,
        calls: Vec::new(),
        tc: if tok.lfm_tools { (tok.special("<|tool_call_start|>"), tok.special("<|tool_call_end|>")) } else { (tok.special("<tool_call>"), tok.special("</tool_call>")) },
        lfm: tok.lfm_tools,
    };
    let has_df = gpu_guard.as_ref().map(|st| st.model.drafter.is_some()).unwrap_or(false);
    let (mut ema, mut cool) = (3.0f32, if has_df { 3usize } else { 0 });
    let (mut rate_s, mut rate_p, mut tries) = (0f64, 0f64, 0usize);
    let mut bans: Vec<u32> = Vec::new();
    if params.effort == Effort::Off && tok.style == tokenizer::ChatStyle::ThinkPlain && !tok.lfm_tools {
        bans.extend(tok.special("<think>"));
    }
    if params.no_tools {
        bans.extend(tok.special("<tool_call>"));
        bans.extend(tok.special("<|tool_call_start|>"));
    }
    let pick = |lg: &[f32], rng: &mut u64| -> u32 {
        if bans.iter().all(|&b| b as usize >= lg.len()) {
            return model::sample(lg, params.temp, params.top_k, params.top_p, rng);
        }
        let mut v = lg.to_vec();
        for &b in &bans {
            if (b as usize) < v.len() {
                v[b as usize] = f32::NEG_INFINITY;
            }
        }
        model::sample(&v, params.temp, params.top_k, params.top_p, rng)
    };
    let has_df = has_df && !params.no_tools;
    let think_limit = if tok.lfm_tools && params.effort == Effort::Off { if params.think_limit == 0 { LFM_QUICK_THINK } else { params.think_limit.min(LFM_QUICK_THINK) } } else { params.think_limit };
    let think_cut = if out.harmony.is_none() && think_limit > 0 { out.think_end } else { None };
    let mut next = logits.as_ref().map(|lg| pick(lg, &mut rng));
    if let (true, true, Some(tc)) = (params.act_first, next.is_some(), out.tc.0) {
        let mut lead = vec![tc];
        if !out.lfm {
            lead.extend(tok.encode("\n<function=computer>\n<parameter=action>\n"));
        }
        let end = lead.pop();
        if !lead.is_empty() {
            for &t in &lead {
                out.push(t);
            }
            run(&mut gpu_guard, &engine.model, &mut s, &lead, false, 3);
        }
        next = end;
    }
    let mut written: Vec<u32> = if params.copy_ahead && has_df { ids.to_vec() } else { Vec::new() };
    if let (false, Some(tc)) = (written.is_empty(), out.call.as_ref().and(out.tc.0)) {
        written.push(tc);
        if !out.lfm {
            written.extend(tok.encode("\n<function=computer>\n<parameter=action>\n"));
            written.pop();
        }
    }
    'gen: while !cancelled && out.n < max_tokens {
        let Some(mut t) = next else { break };
        if let Some(te) = think_cut {
            if out.thinking && out.think_n >= think_limit {
                t = te;
            }
        }
        if stops.contains(&t) {
            break;
        }
        out.push(t);
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let left = max_tokens - out.n;
        if left == 0 {
            break;
        }
        if !written.is_empty() {
            written.push(t);
            let guess = if out.call.is_some() { seen_before(&written, left.min(7)) } else { Vec::new() };
            if guess.len() >= 2 {
                match gpu_guard.as_mut().unwrap().check(t, &guess, params, &mut rng) {
                    Ok((acc, nt)) => {
                        for &a in &acc {
                            if stops.contains(&a) {
                                break 'gen;
                            }
                            out.push(a);
                            written.push(a);
                        }
                        next = Some(nt);
                    }
                    Err(e) => {
                        ipc::log("error", format!("GPU forward failed: {e}"));
                        next = None;
                    }
                }
                continue;
            }
        }
        if has_df && cool == 0 {
            let k = (if ema > 4.0 { 7 } else if ema > 2.5 { 5 } else if ema > 1.2 { 3 } else { 2 }).min(left);
            let st = gpu_guard.as_mut().unwrap();
            let ts = Instant::now();
            match st.spec(t, k, params, &mut rng) {
                Ok((acc, nt)) => {
                    let dt = ts.elapsed().as_secs_f64();
                    ema = 0.7 * ema + 0.3 * acc.len() as f32;
                    let r = (acc.len() + 1) as f64 / dt.max(1e-6);
                    rate_s = if tries == 0 { r } else { 0.75 * rate_s + 0.25 * r };
                    tries += 1;
                    if tries >= 3 && rate_p > 0.0 && rate_s < rate_p {
                        cool = 24;
                        tries = 0;
                    }
                    for &a in &acc {
                        if stops.contains(&a) {
                            break 'gen;
                        }
                        out.push(a);
                        if !written.is_empty() {
                            written.push(a);
                        }
                    }
                    next = Some(nt);
                }
                Err(e) => {
                    ipc::log("error", format!("GPU forward failed: {e}"));
                    next = None;
                }
            }
            continue;
        }
        let ts = Instant::now();
        let lg = run(&mut gpu_guard, &engine.model, &mut s, &[t], true, 3);
        let dt = ts.elapsed().as_secs_f64();
        rate_p = if rate_p == 0.0 { 1.0 / dt.max(1e-6) } else { 0.8 * rate_p + 0.2 / dt.max(1e-6) };
        next = lg.as_ref().map(|lg| pick(lg, &mut rng));
        if cool > 0 {
            cool -= 1;
            if cool == 0 {
                ema = ema.max(1.5);
            }
        }
    }
    if let Some(st) = gpu_guard.as_mut() {
        if let Some(r) = st.model.g.prof_report() {
            ipc::log("info", r);
        }
    }
    drop(gpu_guard);
    engine.save_usage();
    out.flush();
    if let Some(buf) = out.call.take() {
        if out.lfm {
            out.calls.extend(parse_lfm_calls(&buf));
        } else if let Some(c) = parse_call(&buf) {
            out.calls.push(c);
        }
    }
    let n = out.n;
    Ok(Turn { text: out.raw, reasoning: out.reasoning, calls: out.calls, n, cancelled, full: !cancelled && n >= max_tokens && max_tokens < params.max_tokens, prompt: ids.len(), reused, ttft_ms, secs: first.elapsed().as_secs_f64() })
}

fn done_json(t: &Turn, total_n: usize, secs: f64, ttft: f64) -> Json {
    Json::obj()
        .set("tokens", total_n)
        .set("context_full", t.full)
        .set("context_used", t.prompt + t.n)
        .set("ttft_ms", ttft)
        .set("tok_s", if total_n > 1 { (total_n - 1) as f64 / secs.max(1e-9) } else { 0.0 })
        .set("prompt_tokens", t.prompt)
        .set("prefilled_tokens", t.reused)
}

pub static PRIME_STOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

pub fn prime(engine: &Engine, effort: Effort, video: bool) -> Result<bool, String> {
    let mut base = vec![ChatMessage::new("system", tools::STATIC_PROMPT)];
    if video {
        base.push(ChatMessage::new("system", tools::VIDEO_SKILL));
    }
    let ids = tokenizer::chat_prompt_full(&engine.tok, &base, effort, Some(&tools::schema()), false)?;
    PRIME_STOP.store(false, Ordering::Relaxed);
    let mut g = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
    let Some(st) = g.as_mut() else { return Ok(false) };
    if st.has_base(&ids) || PRIME_STOP.load(Ordering::Relaxed) {
        return Ok(false);
    }
    let mut probe = ids.clone();
    probe.push(0);
    let reused = st.prepare(&probe)?;
    let chunk = st.model.prefill_chunk().min(8).max(1);
    for ch in ids[reused.min(ids.len())..].chunks(chunk) {
        if PRIME_STOP.load(Ordering::Relaxed) {
            return Ok(false);
        }
        st.feed(ch, false, PREFILL_SWAPS_PER_TOKEN * ch.len())?;
    }
    st.mark_base()?;
    Ok(true)
}

pub fn generate(engine: Arc<Engine>, id: String, messages: Vec<ChatMessage>, params: GenParams, cancel: Arc<AtomicBool>) {
    let _perf = crate::os::perf_hold();
    let ids = match tokenizer::chat_prompt(&engine.tok, &messages, params.effort) {
        Ok(ids) => ids,
        Err(e) => {
            ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e));
            return;
        }
    };
    match run_turn(&engine, &id, &ids, &params, &cancel, 0) {
        Ok(t) => ipc::send(&Json::obj().set("type", "done").set("id", &id).set("cancelled", t.cancelled).set("stats", done_json(&t, t.n, t.secs, t.ttft_ms))),
        Err(e) => ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e)),
    }
}

fn wait_for(rx: &std::sync::mpsc::Receiver<AgentMsg>, call: &str, cancel: &AtomicBool) -> Option<AgentMsg> {
    wait_until(rx, call, cancel, None)
}

fn wait_until(rx: &std::sync::mpsc::Receiver<AgentMsg>, call: &str, cancel: &AtomicBool, deadline: Option<Instant>) -> Option<AgentMsg> {
    loop {
        match rx.recv_timeout(std::time::Duration::from_millis(200)) {
            Ok(m) if m.call() == call => return Some(m),
            Ok(_) => {}
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if cancel.load(Ordering::Relaxed) || deadline.map(|d| Instant::now() >= d).unwrap_or(false) {
                    return None;
                }
            }
            Err(_) => return None,
        }
    }
}

fn skip_tool(id: &str, cid: &str, call: &tokenizer::ToolCall, title: &str, model_text: &str) -> tools::ToolOut {
    ipc::send(&Json::obj().set("type", "tool_call").set("id", id).set("call", cid).set("name", call.name.as_str()).set("kind", tools::kind(&call.name)).set("label", tools::label(&call.name)).set("args", args_json(call)));
    ipc::send(&Json::obj().set("type", "tool_result").set("id", id).set("call", cid).set("ok", false).set("title", title).set("detail", "").set("model", model_text).set("ms", 0u64));
    tools::ToolOut::err(title, model_text)
}

fn args_json(c: &tokenizer::ToolCall) -> Json {
    let mut j = Json::obj();
    for (k, v) in c.args.iter().filter(|(k, _)| k != "brief") {
        j.push(k, v.as_str());
    }
    j
}

fn run_tool(id: &str, cid: &str, call: &tokenizer::ToolCall, cfg: &tools::AgentCfg, always: &mut std::collections::HashSet<String>, rx: &std::sync::mpsc::Receiver<AgentMsg>, cancel: &AtomicBool, focus: &str) -> tools::ToolOut {
    let base = || Json::obj().set("id", id).set("call", cid).set("name", call.name.as_str()).set("kind", tools::kind(&call.name)).set("label", cfg.label(&call.name)).set("args", args_json(call));
    ipc::send(&base().set("type", "tool_call"));
    if tools::needs_approval(call, cfg) && !always.contains(&call.name) {
        ipc::send(&base().set("type", "tool_ask").set("preview", tools::preview(call, cfg)));
        match wait_for(rx, cid, cancel) {
            Some(AgentMsg::Decision { allow: true, always: a, .. }) => {
                if a {
                    always.insert(call.name.clone());
                }
            }
            _ => {
                let o = tools::ToolOut::denied(&cfg.label(&call.name));
                ipc::send(&Json::obj().set("type", "tool_result").set("id", id).set("call", cid).set("ok", false).set("denied", true).set("title", o.title.as_str()).set("detail", "").set("model", o.model.as_str()));
                return o;
            }
        }
    }
    ipc::send(&Json::obj().set("type", "tool_start").set("id", id).set("call", cid));
    let t0 = Instant::now();
    let out = if call.name == "ask" || call.name == "ask_user" {
        ipc::send(&base().set("type", "tool_question").set("question", tools::arg(call, "question").unwrap_or("")));
        match wait_for(rx, cid, cancel) {
            Some(AgentMsg::Answer { text, .. }) => tools::ToolOut { ok: true, model: format!("The user answered: {text}"), title: "You answered".into(), detail: text, path: None, added: 0, removed: 0 },
            _ => tools::ToolOut::err("No answer", "The user did not answer."),
        }
    } else if tools::is_delegated(call, cfg) {
        let doc_path = if call.name == "browser" { None } else { tools::arg(call, "path").map(|p| tools::resolve(cfg, p).display().to_string()) };
        ipc::send(&base().set("type", "tool_exec").set("workspace", cfg.workspace.display().to_string()).set("resolved", doc_path.as_deref()).set("focus", focus));
        let slow = tools::arg(call, "action").map(|a| a.trim().eq_ignore_ascii_case("download")).unwrap_or(false);
        let limit = if call.name == "video" { 1500 } else if tools::is_mcp(&call.name) { 320 } else if slow { 200 } else { 75 };
        match wait_until(rx, cid, cancel, Some(Instant::now() + std::time::Duration::from_secs(limit))) {
            Some(AgentMsg::Output { ok, text, title, model, path, added, removed, .. }) => {
                let title = title.unwrap_or_else(|| match tools::arg(call, "action").unwrap_or(call.name.as_str()) {
                    "search" | "web_search" => format!("Searched the web for “{}”", tools::arg(call, "query").unwrap_or("")),
                    _ => format!("Opened {}", tools::arg(call, "url").unwrap_or("")),
                });
                let model_text = if text.chars().count() > 6_000 { format!("{}…", &text[..text.char_indices().nth(6_000).map(|x| x.0).unwrap_or(text.len())]) } else { text.clone() };
                let model_text = model.unwrap_or(model_text);
                tools::ToolOut { ok, model: if ok { model_text } else { format!("Error: {text}") }, title, detail: text, path, added, removed }
            }
            _ if cancel.load(Ordering::Relaxed) => tools::ToolOut::err("Stopped", "The action was stopped."),
            _ if tools::is_mcp(&call.name) => tools::ToolOut::err("No response in time", "The MCP server did not respond in time. Answer with what you have or try another way."),
            _ => tools::ToolOut::err("No response in time", "The browser did not respond in time. Try a different page or answer with what you have."),
        }
    } else {
        tools::run_local(call, cfg)
    };
    ipc::send(
        &Json::obj()
            .set("type", "tool_result")
            .set("id", id)
            .set("call", cid)
            .set("ok", out.ok)
            .set("title", out.title.as_str())
            .set("detail", out.detail.as_str())
            .set("model", out.model.as_str())
            .set("path", out.path.clone())
            .set("added", out.added)
            .set("removed", out.removed)
            .set("ms", t0.elapsed().as_millis() as u64),
    );
    out
}

struct PcGuard(Arc<AtomicBool>, u64);

impl PcGuard {
    fn start(cancel: &Arc<AtomicBool>) -> PcGuard {
        let s = crate::desktop::arm();
        crate::desktop::cursor(s, true);
        let done = Arc::new(AtomicBool::new(false));
        let (c, d) = (Arc::clone(cancel), Arc::clone(&done));
        std::thread::spawn(move || {
            while !d.load(Ordering::Relaxed) && crate::desktop::current(s) {
                if crate::desktop::STOP.load(Ordering::Relaxed) {
                    c.store(true, Ordering::Relaxed);
                }
                if c.load(Ordering::Relaxed) {
                    crate::desktop::STOP.store(true, Ordering::Relaxed);
                }
                std::thread::sleep(std::time::Duration::from_millis(40));
            }
            if !crate::desktop::current(s) {
                c.store(true, Ordering::Relaxed);
            }
        });
        PcGuard(done, s)
    }
}

impl Drop for PcGuard {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
        crate::desktop::cursor(self.1, false);
        crate::desktop::disarm(self.1);
    }
}

fn compact_views(messages: &mut [ChatMessage]) {
    let mark = crate::desktop::MARK;
    let idx: Vec<usize> = messages.iter().enumerate().filter(|(_, m)| m.content.contains(mark)).map(|(i, _)| i).collect();
    if idx.len() < 2 || messages.iter().map(|m| m.content.len()).sum::<usize>() < 40_000 {
        return;
    }
    for &i in &idx[..idx.len() - 1] {
        let c = &messages[i].content;
        let at = c.find(mark).unwrap_or(0);
        let task = c.rfind(PC_TASK).filter(|t| *t > at).map(|t| c[t..].to_string()).unwrap_or_default();
        messages[i].content = format!("{}(older screen, no longer listed)\n{task}", &c[..at]);
    }
}

const PC_TASK: &str = "[Task] ";

struct PcSession {
    key: String,
    messages: Vec<ChatMessage>,
    pending: String,
}

static PC_SESSION: std::sync::Mutex<Option<PcSession>> = std::sync::Mutex::new(None);
const PC_SESSION_CHARS: usize = 16_000;
const STUCK_HINT: usize = 4;
const STUCK_STOP: usize = 12;
const SAME_STOP: usize = 5;

impl PcSession {
    fn open(key: &str, notes: &[ChatMessage]) -> PcSession {
        let view = crate::desktop::look().unwrap_or_else(|e| format!("The screen could not be read: {e}"));
        let mut messages = vec![ChatMessage::new("system", format!("{}\n\n{}", tools::PC_PROMPT, tools::pc_context()))];
        messages.extend(notes.iter().filter(|m| m.role == "system").cloned());
        PcSession { key: key.to_string(), messages, pending: format!("[Screen now] {view}") }
    }

    fn current(key: &str, notes: &[ChatMessage], slot: &mut Option<PcSession>) -> PcSession {
        let size = |s: &PcSession| s.pending.len() + s.messages.iter().skip(1).map(|m| m.content.len()).sum::<usize>();
        match slot.take().filter(|s| !key.is_empty() && s.key == key && size(s) < PC_SESSION_CHARS) {
            Some(mut s) => {
                if let Ok(Some(t)) = crate::desktop::since() {
                    let gap = if s.pending.is_empty() { "" } else { "\n" };
                    s.pending.push_str(&format!("{gap}[Screen changed] {t}"));
                }
                s
            }
            None => PcSession::open(key, notes),
        }
    }

    fn with(&self, rest: &str) -> Vec<ChatMessage> {
        let mut m = self.messages.clone();
        let gap = if self.pending.is_empty() { "" } else { "\n" };
        m.push(ChatMessage::new("user", format!("{}{gap}{rest}", self.pending)));
        m
    }
}

static PRIME_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn pc_prime(engine: &Engine, key: &str, notes: Vec<ChatMessage>, effort: Effort) -> Result<(usize, usize), String> {
    let seq = PRIME_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    PRIME_STOP.store(false, Ordering::SeqCst);
    let t0 = Instant::now();
    while WARMING.load(Ordering::Relaxed) && t0.elapsed().as_secs() < 20 {
        std::thread::sleep(std::time::Duration::from_millis(40));
    }
    let tools_json = tools::pc_schema();
    let (a, b, base) = {
        let mut slot = PC_SESSION.lock().unwrap_or_else(|e| e.into_inner());
        let s = PcSession::current(key, &notes, &mut slot);
        let (one, two) = (s.with("[Task] a"), s.with("[Screen changed] b"));
        *slot = Some(s);
        let ids = |m: &[ChatMessage]| tokenizer::chat_prompt_with(&engine.tok, m, effort, Some(&tools_json));
        (ids(&one)?, ids(&two)?, tokenizer::chat_prompt_full(&engine.tok, &one[..1], effort, Some(&tools_json), false)?.len())
    };
    let n = a.iter().zip(&b).take_while(|(x, y)| x == y).count();
    let ids = &a[..n];    let stop = || PRIME_STOP.load(Ordering::SeqCst) || PRIME_SEQ.load(Ordering::SeqCst) != seq;
    let mut g = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
    let Some(st) = g.as_mut() else { return Ok((0, 0)) };
    if stop() {
        return Ok((0, n));
    }
    let mut probe = ids.to_vec();
    probe.push(0);
    let start = st.prepare(&probe)?;
    let chunk = st.model.prefill_chunk();
    let mut at = start;
    for (end, is_base) in [(base.min(n), true), (n, false)] {
        while at < end {
            if stop() {
                return Ok((at - start, n));
            }
            let to = (at + chunk).min(end);
            st.feed(&ids[at..to], false, PREFILL_SWAPS_PER_TOKEN * (to - at))?;
            at = to;
        }
        if is_base && start < end {
            st.mark_base()?;
        }
    }
    if start <= base {
        st.mark()?;
    }
    Ok((n - start, n))
}

fn claims_done(text: &str) -> bool {
    let t = text.trim().to_lowercase();
    !t.ends_with('?') && ["done", "opened", "typed", "clicked", "pressed", "created", "started", "launched", "closed", "saved", "added", "moved", "searched", "navigated", "switched", "went to", "i've ", "i have ", "is open", "is now", "are now", "now open", "completed", "finished"].iter().any(|w| t.contains(w))
}
pub fn generate_agent(engine: Arc<Engine>, id: String, mut messages: Vec<ChatMessage>, params: GenParams, cancel: Arc<AtomicBool>, cfg: tools::AgentCfg, rx: std::sync::mpsc::Receiver<AgentMsg>) {
    let _perf = crate::os::perf_hold();
    let tools_json = if cfg.pc { tools::pc_schema() } else { tools::schema_for(&cfg) };
    let video_skill = !cfg.pc && (cfg.video || tools::wants_video(&messages));
    let first_turn = !messages.iter().any(|m| m.role == "assistant");
    let seed = format!("{}{}", cfg.workspace.display(), messages.iter().find(|m| m.role == "user").map(|m| m.content.as_str()).unwrap_or(""));
    let _pc_guard = if cfg.pc { Some(PcGuard::start(&cancel)) } else { None };
    let base_n = if cfg.pc {
        if cfg.session.is_empty() {
            let s = PcSession::open("", &[]);
            let at = messages.iter().rposition(|m| m.role == "user").unwrap_or(0);
            if let Some(u) = messages.get_mut(at) {
                u.content = format!("{}\n{PC_TASK}{}", s.pending, u.content);
            }
            messages.insert(0, s.messages[0].clone());
        } else {
            let task = messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.clone()).unwrap_or_default();
            let s = PcSession::current(&cfg.session, &messages, &mut PC_SESSION.lock().unwrap_or_else(|e| e.into_inner()));
            messages = s.with(&format!("{PC_TASK}{task}"));
        }
        if first_turn {
            ipc::send(&Json::obj().set("type", "skill").set("id", &id).set("name", "pc").set("label", "PC Maxxer"));
        }
        1
    } else if video_skill {
        messages.insert(0, ChatMessage::new("system", tools::STATIC_PROMPT));
        messages.insert(1, ChatMessage::new("system", tools::VIDEO_SKILL));
        messages.insert(2, ChatMessage::new("system", &format!("{} {}", tools::system_prompt(&cfg), tools::video_look(&seed))));
        if first_turn {
            ipc::send(&Json::obj().set("type", "skill").set("id", &id).set("name", "video").set("label", "Video maker"));
        }
        2
    } else {
        messages.insert(0, ChatMessage::new("system", tools::STATIC_PROMPT));
        messages.insert(1, ChatMessage::new("system", tools::system_prompt(&cfg)));
        1
    };
    let base_len = tokenizer::chat_prompt_full(&engine.tok, &messages[..base_n], params.effort, Some(&tools_json), false).map(|v| v.len()).unwrap_or(0);
    let mut always: std::collections::HashSet<String> = cfg.allow.iter().cloned().collect();
    let (mut total_n, mut secs, mut ttft) = (0usize, 0f64, None::<f64>);
    let (mut files, mut added, mut removed, mut actions) = (std::collections::HashSet::new(), 0usize, 0usize, 0usize);
    let mut last: Option<Turn> = None;
    let started = Instant::now();
    let (mut web_used, mut force_answer) = (0usize, false);
    let question: String = messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.chars().take(400).collect()).unwrap_or_default();
    let (mut worked, mut trouble, mut nudged, mut nudged_now) = (false, String::new(), false, false);
    let mut repeat = (String::new(), 0usize);
    let mut seen: std::collections::HashMap<String, (String, usize)> = std::collections::HashMap::new();
    let mut stuck = 0usize;
    let mut agreed = false;
    let mut query = String::new();
    let research_over = |used: usize| used >= cfg.web_max || started.elapsed().as_secs() >= cfg.web_secs;
    let step_think = if params.think_limit == 0 { 0 } else { (params.think_limit * 3 / 8).max(params.think_limit.min(1000)) };
    for step in 0..(if cfg.pc { 80 } else { 40 }) {
        if cfg.pc {
            compact_views(&mut messages);
        }
        let mut params = params.clone();
        params.no_tools = force_answer;
        params.think_limit = step_think;
        if cfg.pc {
            params.temp = if step == 0 { 0.0 } else { 0.3 };
            params.copy_ahead = true;
            params.act_first = step == 0 || nudged_now;
            nudged_now = false;
        }
        let ids = match tokenizer::chat_prompt_with(&engine.tok, &messages, params.effort, Some(&tools_json)) {
            Ok(ids) => ids,
            Err(e) => {
                ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e));
                return;
            }
        };
        let turn = match run_turn(&engine, &id, &ids, &params, &cancel, base_len) {
            Ok(t) => t,
            Err(e) => {
                ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e));
                return;
            }
        };
        total_n += turn.n;
        secs += turn.secs;
        ttft.get_or_insert(turn.ttft_ms);
        let mut cm = ChatMessage::new("assistant", turn.text.trim());
        cm.reasoning = turn.reasoning.trim().to_string();
        cm.tool_calls = turn.calls.clone();
        messages.push(cm);
        let retry = cfg.pc && !nudged && turn.calls.is_empty() && !turn.cancelled && !turn.full && (!worked || !trouble.is_empty()) && claims_done(&turn.text);
        ipc::send(&Json::obj().set("type", "turn_end").set("id", &id).set("step", step).set("calls", turn.calls.len()).set("retry", retry));
        if retry && !cancel.load(Ordering::Relaxed) {
            nudged = true;
            nudged_now = true;
            let why = if trouble.is_empty() { "You have not used the computer tool for this task yet, so nothing happened on the computer.".to_string() } else { format!("The last action did not work: {trouble}") };
            messages.push(ChatMessage::new("user", format!("[Check] {why} Do it now with the computer tool. If it cannot be done, say that it did not work.")));
            last = Some(turn);
            continue;
        }
        let stop = turn.cancelled || turn.calls.is_empty() || turn.full || force_answer;
        if !stop {
            let (mut refused, mut ran) = (0usize, 0usize);
            let mut broke = false;
            for (k, call) in turn.calls.iter().enumerate() {
                let cid = format!("{id}.{step}.{k}");
                if broke {
                    messages.push(ChatMessage::new("tool", "Not done, because the step before it did not work."));
                    continue;
                }
                let more = cfg.pc && call.name == "computer" && turn.calls.get(k + 1).map(|c| c.name == "computer").unwrap_or(false);
                let unasked = cfg.pc && !agreed && tools::arg(call, "confirmed").is_some();
                let joined = if more || unasked {
                    let mut c = call.clone();
                    if unasked {
                        c.args.retain(|(k, _)| k != "confirmed");
                    }
                    if more {
                        c.args.push(("brief".into(), "true".into()));
                    }
                    Some(c)
                } else {
                    None
                };
                let call = joined.as_ref().unwrap_or(call);
                let asked = if cfg.pc && call.name == "computer" && tools::arg(call, "action").map(|a| a.trim().eq_ignore_ascii_case("ask")).unwrap_or(false) {
                    let q = tools::arg(call, "question").or(tools::arg(call, "text")).unwrap_or("Should I go on?").to_string();
                    Some(tokenizer::ToolCall { name: "ask".into(), args: vec![("question".into(), q)] })
                } else {
                    None
                };
                let call = asked.as_ref().unwrap_or(call);
                let web = tools::kind(&call.name) == "web";
                if web && research_over(web_used) {
                    refused += 1;
                    let o = skip_tool(&id, &cid, call, "Research limit reached", "The research limit is reached, so this was not run. Do not search or browse again. Answer the user now with what you found, and say briefly what you could not confirm.");
                    messages.push(ChatMessage::new("tool", o.model));
                    continue;
                }
                if web {
                    if let Some(q) = tools::arg(call, "query").filter(|q| !q.trim().is_empty()) {
                        query = q.trim().chars().take(200).collect();
                    }
                }
                let focus = format!("{query} {question}");
                let mut o = run_tool(&id, &cid, call, &cfg, &mut always, &rx, &cancel, focus.trim());
                ran += 1;
                if cfg.pc && call.name == "ask" {
                    agreed = o.ok;
                }
                if cfg.pc && call.name == "computer" {
                    if o.ok {
                        let looked = matches!(tools::arg(call, "action").unwrap_or("look").trim().to_lowercase().as_str(), "look" | "wait" | "move");
                        worked = worked || !looked;
                        if !looked {
                            trouble.clear();
                        }
                    } else {
                        trouble = o.model.chars().take(300).collect();
                        broke = true;
                    }
                    let this = format!("{:?}", call.args);
                    repeat = if this == repeat.0 && (!o.ok || o.model.contains(crate::desktop::SAME)) { (this, repeat.1 + 1) } else { (this, 0) };
                    if repeat.1 > 0 {
                        o.model.push_str("\n[You did exactly this before and it changed nothing. Do something different, or tell the user it did not work.]");
                    }
                }
                if web {
                    web_used += 1;
                    if research_over(web_used) {
                        o.model.push_str("\n\n[Research limit reached. Answer the user now with what you found. Do not search or browse again.]");
                    } else {
                        o.model.push_str(&format!("\n\n[Web lookups used: {web_used} of {}. Answer as soon as you have enough.]", cfg.web_max));
                    }
                }
                if !cfg.pc && !web && call.name != "ask" && call.name != "ask_user" {
                    let same = seen.entry(format!("{}{:?}", call.name, call.args)).or_insert_with(|| (String::new(), 0));
                    if same.0 == o.model {
                        same.1 += 1;
                    } else {
                        *same = (o.model.clone(), 1);
                    }
                    let times = same.1;
                    if o.ok && (o.added + o.removed > 0 || call.name == "video") {
                        stuck = 0;
                    } else if !o.ok {
                        stuck += 1;
                    }
                    if stuck >= STUCK_STOP || (!o.ok && times >= SAME_STOP) {
                        force_answer = true;
                        o.model.push_str("\n\n[Too many steps in a row did not work, so the tools are now off. Tell the user in two or three plain sentences what went wrong and what you would try next. Do not say it is done.]");
                    } else if stuck > 0 && stuck % STUCK_HINT == 0 && !o.ok {
                        o.model.push_str(&format!("\n\n[{stuck} steps in a row did not work. Stop repeating this. Read the first error again, look at the lines before the one it names, or write that whole part of the file again in a simpler way.]"));
                    } else if times > 1 && !o.ok {
                        o.model.push_str("\n\n[You already did exactly this and got the same result. Doing it again will not help: change something else first.]");
                    }
                }
                actions += 1;
                if let Some(p) = &o.path {
                    if o.added + o.removed > 0 {
                        files.insert(p.clone());
                    }
                }
                added += o.added;
                removed += o.removed;
                messages.push(ChatMessage::new("tool", o.model));
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
            }
            if refused > 0 && ran == 0 {
                force_answer = true;
            }
        }
        let cancelled = turn.cancelled || cancel.load(Ordering::Relaxed);
        last = Some(turn);
        if stop || cancelled {
            break;
        }
    }
    let Some(t) = last else { return };
    if cfg.pc && !cfg.session.is_empty() {
        let pending = if cancel.load(Ordering::Relaxed) { "[The user stopped the last task.]".to_string() } else { String::new() };
        *PC_SESSION.lock().unwrap_or_else(|e| e.into_inner()) = Some(PcSession { key: cfg.session.clone(), messages, pending });
    }
    let mut stats = done_json(&t, total_n, secs, ttft.unwrap_or(0.0));
    stats.push("actions", actions);
    stats.push("files_changed", files.len());
    stats.push("lines_added", added);
    stats.push("lines_removed", removed);
    ipc::send(&Json::obj().set("type", "done").set("id", &id).set("cancelled", t.cancelled || cancel.load(Ordering::Relaxed)).set("stats", stats));
}

struct Out<'a> {
    id: &'a str,
    tok: &'a tokenizer::Tokenizer,
    dec: StreamDecoder,
    pending: String,
    pending_n: usize,
    n: usize,
    thinking: bool,
    think_end: Option<u32>,
    think_start: Option<u32>,
    skip_line: bool,
    call_sent: usize,
    harmony: Option<[u32; 4]>,
    hmode: u8,
    hchan: String,
    last_flush: Instant,
    raw: String,
    reasoning: String,
    think_n: usize,
    call: Option<String>,
    calls: Vec<tokenizer::ToolCall>,
    tc: (Option<u32>, Option<u32>),
    lfm: bool,
}

impl Out<'_> {
    fn push(&mut self, t: u32) {
        self.n += 1;
        if self.tc.0.is_some() && Some(t) == self.tc.0 {
            self.flush();
            self.call = Some(String::new());
            self.call_sent = 0;
            self.last_flush = Instant::now();
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "start"));
            return;
        }
        if let Some(buf) = self.call.as_mut() {
            if Some(t) == self.tc.1 {
                let s = std::mem::take(buf);
                self.call = None;
                if self.lfm {
                    self.calls.extend(parse_lfm_calls(&s));
                } else if let Some(c) = parse_call(&s) {
                    self.calls.push(c);
                }
                ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "end"));
                return;
            }
            buf.push_str(&self.dec.push(self.tok, t));
            if self.last_flush.elapsed().as_millis() >= 50 {
                let name = if self.lfm {
                    let b = buf.trim_start().trim_start_matches('[').trim_start();
                    b.find('(').map(|e| b[..e].trim().to_string()).filter(|n| !n.is_empty())
                } else {
                    buf.find("<function=").and_then(|i| buf[i + 10..].find('>').map(|e| buf[i + 10..i + 10 + e].to_string()))
                };
                let mut from = self.call_sent.min(buf.len());
                while !buf.is_char_boundary(from) {
                    from -= 1;
                }
                let delta = buf[from..].to_string();
                self.call_sent = buf.len();
                self.last_flush = Instant::now();
                ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "progress").set("chars", buf.len()).set("name", name).set("delta", delta));
            }
            return;
        }
        if let Some([chan, msg, end, start]) = self.harmony {
            if t == chan {
                self.hmode = 2;
                self.hchan.clear();
                return;
            }
            if t == msg {
                self.hmode = 0;
                let analysis = self.hchan.trim().starts_with("analysis");
                if analysis != self.thinking {
                    self.flush();
                }
                self.thinking = analysis;
                return;
            }
            if t == end {
                if self.thinking {
                    ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n + 1).set("think", true).set("think_done", true));
                    self.pending_n = 0;
                    self.thinking = false;
                    self.last_flush = Instant::now();
                } else {
                    self.flush();
                }
                self.hmode = 1;
                return;
            }
            if t == start {
                self.hmode = 1;
                return;
            }
            if self.hmode == 2 {
                let piece = self.dec.push(self.tok, t);
                self.hchan.push_str(&piece);
                return;
            }
            if self.hmode == 1 {
                let _ = self.dec.push(self.tok, t);
                return;
            }
        }
        if !self.thinking && Some(t) == self.think_start && self.think_end.is_some() && self.raw.trim().is_empty() {
            self.thinking = true;
            self.skip_line = self.tok.style == tokenizer::ChatStyle::Gemma;
            return;
        }
        if self.skip_line {
            let piece = self.dec.push(self.tok, t);
            if piece.contains('\n') {
                self.skip_line = false;
            }
            return;
        }
        if self.thinking && Some(t) == self.think_end {
            ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n + 1).set("think", true).set("think_done", true));
            self.pending_n = 0;
            self.thinking = false;
            self.last_flush = Instant::now();
            return;
        }
        let piece = self.dec.push(self.tok, t);
        if self.thinking {
            self.reasoning.push_str(&piece);
            self.think_n += 1;
        } else {
            self.raw.push_str(&piece);
        }
        self.pending.push_str(&piece);
        self.pending_n += 1;
        if self.last_flush.elapsed().as_millis() >= 16 || self.n == 1 {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.pending_n > 0 {
            ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n).set("think", self.thinking));
            self.pending_n = 0;
            self.last_flush = Instant::now();
        }
    }
}
pub fn parse_messages(msg: &Json) -> Vec<ChatMessage> {
    if let Some(arr) = msg.get("messages").and_then(|m| m.as_arr()) {
        let out: Vec<ChatMessage> = arr
            .iter()
            .filter_map(|m| {
                let role = m.str_of("role")?;
                if !matches!(role, "user" | "assistant" | "system" | "tool") {
                    return None;
                }
                let mut cm = ChatMessage::new(role, m.str_of("content").unwrap_or(""));
                cm.reasoning = m.str_of("reasoning").unwrap_or("").to_string();
                if let Some(calls) = m.get("tool_calls").and_then(|c| c.as_arr()) {
                    for c in calls {
                        let Some(name) = c.str_of("name") else { continue };
                        let mut args = Vec::new();
                        if let Some(Json::Obj(kv)) = c.get("args") {
                            for (k, v) in kv {
                                let s = match v {
                                    Json::Str(s) => s.clone(),
                                    other => other.to_string(),
                                };
                                args.push((k.clone(), s));
                            }
                        }
                        cm.tool_calls.push(tokenizer::ToolCall { name: name.to_string(), args });
                    }
                }
                Some(cm)
            })
            .collect();
        if !out.is_empty() {
            return out;
        }
    }
    vec![ChatMessage::new("user", msg.str_of("prompt").unwrap_or(""))]
}

fn json_arg(v: &Json) -> Option<String> {
    match v {
        Json::Null => None,
        Json::Str(s) => Some(s.clone()),
        Json::Bool(b) => Some(b.to_string()),
        Json::Num(n) if n.fract() == 0.0 && n.abs() < 1e15 => Some(format!("{}", *n as i64)),
        other => Some(other.to_string()),
    }
}

fn json_calls(j: &Json, out: &mut Vec<tokenizer::ToolCall>) {
    match j {
        Json::Arr(items) => items.iter().for_each(|i| json_calls(i, out)),
        Json::Obj(_) => {
            let f = j.get("function").filter(|f| matches!(f, Json::Obj(_))).unwrap_or(j);
            let Some(name) = f.str_of("name") else { return };
            let mut args = Vec::new();
            let a = f.get("arguments").or_else(|| f.get("parameters")).or_else(|| f.get("args"));
            let parsed = match a {
                Some(Json::Str(s)) => crate::json::parse(s).ok(),
                Some(other) => Some(other.clone()),
                None => None,
            };
            if let Some(Json::Obj(kv)) = parsed {
                for (k, v) in kv {
                    if let Some(s) = json_arg(&v) {
                        args.push((k, s));
                    }
                }
            }
            out.push(tokenizer::ToolCall { name: name.to_string(), args });
        }
        _ => {}
    }
}

struct Py<'a> {
    b: &'a [u8],
    i: usize,
}

impl Py<'_> {
    fn peek(&self) -> Option<u8> {
        self.b.get(self.i).copied()
    }
    fn ws(&mut self) {
        while matches!(self.peek(), Some(b' ' | b'\t' | b'\r' | b'\n')) {
            self.i += 1;
        }
    }
    fn ident(&mut self) -> String {
        let s = self.i;
        while matches!(self.peek(), Some(c) if c.is_ascii_alphanumeric() || c == b'_' || c == b'.' || c == b'-') {
            self.i += 1;
        }
        String::from_utf8_lossy(&self.b[s..self.i]).into_owned()
    }
    fn string(&mut self) -> Option<String> {
        let q = self.peek()?;
        let triple = self.b.get(self.i..self.i + 3) == Some(&[q, q, q][..]);
        self.i += if triple { 3 } else { 1 };
        let mut out: Vec<u8> = Vec::new();
        loop {
            let c = self.peek()?;
            if c == q && (!triple || self.b.get(self.i..self.i + 3) == Some(&[q, q, q][..])) {
                self.i += if triple { 3 } else { 1 };
                return Some(String::from_utf8_lossy(&out).into_owned());
            }
            if c == b'\\' {
                self.i += 1;
                let e = self.peek()?;
                self.i += 1;
                match e {
                    b'n' => out.push(b'\n'),
                    b't' => out.push(b'\t'),
                    b'r' => out.push(b'\r'),
                    b'0' => out.push(0),
                    b'\\' | b'\'' | b'"' => out.push(e),
                    b'\n' => {}
                    b'u' | b'x' => {
                        let n = if e == b'u' { 4 } else { 2 };
                        let hex = self.b.get(self.i..self.i + n).and_then(|h| std::str::from_utf8(h).ok()).and_then(|h| u32::from_str_radix(h, 16).ok());
                        match hex.and_then(char::from_u32) {
                            Some(ch) => {
                                self.i += n;
                                let mut buf = [0u8; 4];
                                out.extend_from_slice(ch.encode_utf8(&mut buf).as_bytes());
                            }
                            None => out.extend_from_slice(&[b'\\', e]),
                        }
                    }
                    other => out.extend_from_slice(&[b'\\', other]),
                }
                continue;
            }
            out.push(c);
            self.i += 1;
        }
    }
    fn bracket(&mut self) -> Option<String> {
        let s = self.i;
        let mut depth = 0i32;
        while let Some(c) = self.peek() {
            match c {
                b'\'' | b'"' => {
                    self.string()?;
                    continue;
                }
                b'[' | b'{' | b'(' => depth += 1,
                b']' | b'}' | b')' => {
                    depth -= 1;
                    if depth == 0 {
                        self.i += 1;
                        break;
                    }
                }
                _ => {}
            }
            self.i += 1;
        }
        let raw = String::from_utf8_lossy(&self.b[s..self.i]).into_owned();
        let fixed = raw.replace('\'', "\"").replace("True", "true").replace("False", "false").replace("None", "null");
        Some(crate::json::parse(&fixed).map(|j| j.to_string()).unwrap_or(raw))
    }
    fn value(&mut self) -> Option<Option<String>> {
        let c = self.peek()?;
        if c == b'\'' || c == b'"' {
            return self.string().map(Some);
        }
        if matches!(c, b'r' | b'R' | b'f' | b'F' | b'b' | b'B') && matches!(self.b.get(self.i + 1), Some(b'\'' | b'"')) {
            self.i += 1;
            return self.string().map(Some);
        }
        if c == b'[' || c == b'{' {
            return self.bracket().map(Some);
        }
        let s = self.i;
        while matches!(self.peek(), Some(c) if !matches!(c, b',' | b')' | b']')) {
            self.i += 1;
        }
        let w = String::from_utf8_lossy(&self.b[s..self.i]).trim().to_string();
        Some(match w.as_str() {
            "None" | "null" => None,
            "True" | "true" => Some("true".into()),
            "False" | "false" => Some("false".into()),
            _ => Some(w),
        })
    }
}

pub fn parse_lfm_calls(s: &str) -> Vec<tokenizer::ToolCall> {
    let t = s.trim();
    let mut out = Vec::new();
    let body = t.trim_start_matches('[').trim_start();
    if body.starts_with('{') {
        if let Ok(j) = crate::json::parse(t) {
            json_calls(&j, &mut out);
            return out;
        }
    }
    let mut p = Py { b: t.as_bytes(), i: 0 };
    p.ws();
    if p.peek() == Some(b'[') {
        p.i += 1;
    }
    loop {
        p.ws();
        match p.peek() {
            None | Some(b']') => break,
            Some(b',') => {
                p.i += 1;
                continue;
            }
            _ => {}
        }
        let name = p.ident();
        p.ws();
        if name.is_empty() || p.peek() != Some(b'(') {
            break;
        }
        p.i += 1;
        let mut args: Vec<(String, String)> = Vec::new();
        let mut pos = 0usize;
        let mut closed = false;
        loop {
            p.ws();
            match p.peek() {
                None => break,
                Some(b')') => {
                    p.i += 1;
                    closed = true;
                    break;
                }
                Some(b',') => {
                    p.i += 1;
                    continue;
                }
                _ => {}
            }
            let save = p.i;
            let key = p.ident();
            p.ws();
            let key = if !key.is_empty() && p.peek() == Some(b'=') {
                p.i += 1;
                p.ws();
                key
            } else {
                p.i = save;
                let k = tools::positional(&name, pos).unwrap_or("value").to_string();
                pos += 1;
                k
            };
            let before = p.i;
            match p.value() {
                Some(Some(v)) => args.push((key, v)),
                Some(None) => {}
                None => break,
            }
            if p.i == before {
                p.i += 1;
            }
        }
        out.push(tokenizer::ToolCall { name, args });
        if !closed {
            break;
        }
    }
    out
}

pub fn parse_call(s: &str) -> Option<tokenizer::ToolCall> {
    let f = s.find("<function=")?;
    let rest = &s[f + 10..];
    let e = rest.find('>')?;
    let name = rest[..e].trim().to_string();
    let mut body = &rest[e + 1..];
    let mut args = Vec::new();
    while let Some(p) = body.find("<parameter=") {
        let r = &body[p + 11..];
        let Some(e) = r.find('>') else { break };
        let key = r[..e].trim().to_string();
        let r2 = &r[e + 1..];
        let end = r2.find("</parameter>").or_else(|| r2.find("<parameter=")).or_else(|| r2.find("</function>")).unwrap_or(r2.len());
        let mut v = &r2[..end];
        if let Some(x) = v.strip_prefix("\r\n").or_else(|| v.strip_prefix('\n')) {
            v = x;
        }
        if let Some(x) = v.strip_suffix("\r\n").or_else(|| v.strip_suffix('\n')) {
            v = x;
        }
        args.push((key, v.to_string()));
        body = &r2[end..];
    }
    (!name.is_empty()).then_some(tokenizer::ToolCall { name, args })
}
