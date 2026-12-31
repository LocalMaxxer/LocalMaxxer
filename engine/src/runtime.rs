use crate::deepseek::{self, Deep};
use crate::general::{self, General};
use crate::gguf;
use crate::gmodel::{GSession, GpuModel};
use crate::ipc;
use crate::json::Json;
use crate::model;
use crate::tokenizer::{self, ChatMessage, Effort, StreamDecoder};
use crate::tools;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

pub struct Engine {
    pub model: Option<Arc<model::Model>>,
    pub gpu: std::sync::Mutex<Option<GpuState>>,
    pub deep: Option<Mutex<Deep>>,
    pub any: Option<Mutex<General>>,
    pub tok: tokenizer::Tokenizer,
    usage_path: PathBuf,
    pub turbo: bool,
    pub slow: Option<String>,
    pub taste: Option<(Option<f32>, Option<usize>, Option<f32>)>,
}

fn newcomer() -> bool {
    std::env::var("LMX_NEW").is_ok()
}

fn read_usage(path: &Path, n_layer: usize, n_expert: usize) -> Option<Vec<f32>> {
    if newcomer() {
        return None;
    }
    let b = std::fs::read(path).ok()?;
    if b.len() != 8 + n_layer * n_expert * 4 || u32::from_le_bytes(b[0..4].try_into().ok()?) as usize != n_layer || u32::from_le_bytes(b[4..8].try_into().ok()?) as usize != n_expert {
        return None;
    }
    let v: Vec<f32> = b[8..].chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
    v.iter().all(|x| x.is_finite() && *x >= 0.0).then_some(v)
}

fn write_usage(path: &Path, n_layer: usize, n_expert: usize, v: &[f32]) {
    if newcomer() {
        return;
    }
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
        if let Some(g) = &self.any {
            let g = g.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(v) = g.use_counts() {
                write_usage(&self.usage_path, g.sp.layers.len(), g.sp.moe.n, &v);
            }
            return;
        }
        let snapshot = match &self.deep {
            Some(d) => Some(d.lock().unwrap_or_else(|e| e.into_inner()).usage()),
            None => self.gpu.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|st| st.model.usage()),
        };
        if let Some((nl, ne, v)) = snapshot {
            write_usage(&self.usage_path, nl, ne, &v);
        }
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        if self.any.is_some() {
            self.save_usage();
            return;
        }
        let snapshot = match self.deep.as_mut() {
            Some(d) => Some(d.get_mut().unwrap_or_else(|e| e.into_inner()).usage()),
            None => self.gpu.get_mut().unwrap_or_else(|e| e.into_inner()).as_ref().map(|st| st.model.usage()),
        };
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

pub fn await_fill(cancel: &AtomicBool) {
    let t = Instant::now();
    while WARMING.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed) && t.elapsed().as_secs() < 10 {
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
}

pub fn await_warm(cancel: &AtomicBool) {
    while cfg!(target_os = "macos") && WARMING.load(Ordering::Relaxed) && !cancel.load(Ordering::Relaxed) {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
}

pub fn start_ram_warm(e: &Engine) {
    let mut gpu = e.gpu.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(st) = gpu.as_mut() {
        st.model.start_warm_reported();
    }
}

struct WarmBar(usize);

impl WarmBar {
    fn new(total: usize) -> WarmBar {
        WarmBar(crate::gmodel::warm_report_begin(total))
    }
}

impl Drop for WarmBar {
    fn drop(&mut self) {
        crate::gmodel::warm_report_end(self.0);
    }
}

static FILLING: AtomicUsize = AtomicUsize::new(0);

struct Filling;

impl Filling {
    fn new() -> Filling {
        FILLING.fetch_add(1, Ordering::SeqCst);
        Filling
    }
}

impl Drop for Filling {
    fn drop(&mut self) {
        FILLING.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn let_go(old: std::sync::Weak<Engine>) {
    let t0 = Instant::now();
    while (old.strong_count() > 0 || FILLING.load(Ordering::SeqCst) > 0) && t0.elapsed().as_secs() < 60 {
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    ipc::log("info", format!("the last model let go of its memory after {:.1}s", t0.elapsed().as_secs_f64()));
}

fn warm_deep(engine: &std::sync::Weak<Engine>, on: Warming) {
    let _filling = Filling::new();
    let t0 = Instant::now();
    let (_bar, mut more) = {
        let Some(e) = engine.upgrade() else { return };
        let Some(d) = &e.deep else { return };
        let mut d = d.lock().unwrap_or_else(|p| p.into_inner());
        let bar = WarmBar::new(d.to_warm());
        let first: Vec<u32> = e.tok.bos.into_iter().chain(e.tok.special("<｜User｜>")).collect();
        if let Err(e) = d.open_with(&first) {
            ipc::log("error", format!("DeepSeek: {e}"));
        }
        (bar, d.fill_ram())
    };
    drop(on);
    while let Some(ram) = more() {
        if engine.strong_count() == 0 {
            return;
        }
        crate::gmodel::warm_report_at(ram);
        std::thread::sleep(std::time::Duration::from_millis(15));
    }
    ipc::log("info", format!("memory filled with experts in {:.1}s", t0.elapsed().as_secs_f64()));
}

fn warm_any(engine: &std::sync::Weak<Engine>) {
    const STEP: usize = 16 << 20;
    let t0 = Instant::now();
    let least = crate::os::memory_status().map(|m| (m.total / 16).max(1500 << 20)).unwrap_or(2500 << 20);
    let (list, near) = {
        let Some(e) = engine.upgrade() else { return };
        let Some(g) = &e.any else { return };
        let g = g.lock().unwrap_or_else(|p| p.into_inner());
        (g.to_ram(), g.near())
    };
    let size_of = |i: usize| list[i].1.iter().map(|p| p.len()).sum::<usize>();
    let whole: usize = (0..list.len()).map(size_of).sum();
    let room = crate::os::memory_status().map(|m| m.avail.saturating_sub(least) as usize).unwrap_or(whole);
    let bar = WarmBar::new(whole.min(room) >> 20);
    let (mut at, mut done) = (0, 0u64);
    while at < list.len() {
        let Some(_held) = engine.upgrade() else { return };
        if crate::os::memory_status().map(|m| m.avail < least).unwrap_or(false) {
            if let Some(n) = &near {
                n.full();
            }
            break;
        }
        let quiet = crate::general::hot::clock().saturating_sub(crate::general::hot::LAST_FAR.load(Ordering::Relaxed));
        if quiet < 40 {
            drop(_held);
            std::thread::sleep(std::time::Duration::from_millis(8));
            continue;
        }
        let step = if quiet < 1500 { STEP / 8 } else { STEP };
        let from = at;
        let mut size = 0;
        while at < list.len() && (size == 0 || size + size_of(at) <= step) {
            size += size_of(at);
            at += 1;
        }
        let parts: Vec<&'static [u8]> = list[from..at].iter().flat_map(|x| x.1.iter().copied()).collect();
        crate::os::warm(&parts);
        if let Some(n) = &near {
            for (k, own) in &list[from..at] {
                let Some((l, e)) = *k else { continue };
                n.keep(l, e);
                let size = own.iter().map(|p| (p.len() + 31) & !15).sum();
                let Some(mut room) = n.attic.lock().unwrap().take(size) else { continue };
                room.fill(own);
                n.inbox.lock().unwrap().push((l, e, room));
                crate::os::release(own);
            }
        }
        done += size as u64;
        crate::gmodel::warm_report_at((done >> 20) as usize);
    }
    if done > 0 {
        ipc::log("info", format!("{:.1} GB of the model put into RAM in {:.0} s", done as f64 / 1e9, t0.elapsed().as_secs_f64()));
    }
    let whole = at == list.len();
    drop((list, near));
    if whole {
        if let Some(Err(e)) = engine.upgrade().and_then(|e| e.any.as_ref().map(|g| g.lock().unwrap_or_else(|p| p.into_inner()).tune())) {
            ipc::log("info", format!("layers stay where they are: {e}"));
        }
    }
    drop(bar);
    loop {
        std::thread::sleep(std::time::Duration::from_secs(2));
        let Some(e) = engine.upgrade() else { return };
        if crate::os::memory_status().map(|m| m.avail > least / 2).unwrap_or(true) {
            continue;
        }
        let free = e.any.as_ref().and_then(|g| g.try_lock().ok());
        if let Some(mut g) = free {
            g.ease();
        }
    }
}

pub fn warm(engine: std::sync::Weak<Engine>) {
    let on = Warming;
    if engine.upgrade().map(|e| e.any.is_some()).unwrap_or(false) {
        drop(on);
        return warm_any(&engine);
    }
    if engine.upgrade().map(|e| e.deep.is_some()).unwrap_or(false) {
        return warm_deep(&engine, on);
    }
    let _on = on;
    let t0 = std::time::Instant::now();
    let mut total = 0;
    let mac = cfg!(target_os = "macos");
    let mut bar = None;
    loop {
        let Some(e) = engine.upgrade() else { return };
        let mut gpu = e.gpu.lock().unwrap_or_else(|p| p.into_inner());
        let Some(st) = gpu.as_mut() else {
            drop(WarmBar::new(0));
            return;
        };
        if mac && bar.is_none() {
            let (held, all) = st.model.cached_experts();
            bar = Some(WarmBar::new(all.saturating_sub(held)));
        }
        let filled = st.model.warm_step(if mac { 64 } else { 24 }).unwrap_or(0);
        total += filled;
        if mac {
            crate::gmodel::warm_report_at(total);
        }
        if filled == 0 {
            if mac {
                drop(bar);
                st.model.start_warm(false);
            }
            ipc::log("info", format!("gpu cache filled with {total} experts in {:.1}s", t0.elapsed().as_secs_f64()));
            return;
        }
        drop(gpu);
        drop(e);
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

pub(crate) struct Fit {
    seen: [f32; 12],
    right: [f32; 12],
    n: f32,
    t: f32,
    nn: f32,
    nt: f32,
    steps: f32,
    each: [f32; 17],
    loose: bool,
}

impl Fit {
    pub(crate) fn new() -> Fit {
        let mut right = [0f32; 12];
        for (i, r) in right.iter_mut().enumerate() {
            *r = 4.0 * ((i as f32 + 0.5) / 12.0).powf(0.6);
        }
        Fit { seen: [4.0; 12], right, n: 6.0, t: 0.08, nn: 0.0, nt: 0.0, steps: 0.0, each: [0.0; 17], loose: false }
    }

    pub(crate) fn loose() -> Fit {
        Fit { loose: true, ..Fit::new() }
    }

    fn chance(&self, p: f32) -> f32 {
        let b = ((p * 12.0) as usize).min(11);
        self.right[b] / self.seen[b]
    }

    pub(crate) fn learn(&mut self, sure: &[f32], tried: usize, acc: usize) {
        for (i, p) in sure.iter().enumerate().take(tried.min(acc + 1)) {
            let b = ((p * 12.0) as usize).min(11);
            self.seen[b] = self.seen[b] * 0.99 + 1.0;
            self.right[b] = self.right[b] * 0.99 + if i < acc { 1.0 } else { 0.0 };
        }
    }

    pub(crate) fn time(&mut self, n: usize, dt: f32) {
        if let Some(e) = self.each.get_mut(n) {
            *e = if *e == 0.0 { dt } else { *e * 0.9 + 0.1 * dt.min(3.0 * *e) };
        }
        self.steps += 1.0;
        let a = (1.0 / self.steps).max(0.05);
        let (dn, dd) = (n as f32 - self.n, dt - self.t);
        self.n += a * dn;
        self.t += a * dd;
        self.nn = (1.0 - a) * (self.nn + a * dn * dn);
        self.nt = (1.0 - a) * (self.nt + a * dn * dd);
    }

    fn cost(&self, n: usize) -> f32 {
        if self.loose {
            if let Some(t) = self.told(n) {
                return t;
            }
        }
        let b = ((self.nt + 0.08 * self.t) / (self.nn + 1.0)).clamp(0.02 * self.t, 0.15 * self.t);
        (self.t + b * (n as f32 - self.n)).max(0.2 * self.t)
    }

    pub(crate) fn told(&self, n: usize) -> Option<f32> {
        if n < 17 && self.each[n] > 0.0 {
            return Some(self.each[n]);
        }
        let low = (1..n.min(17)).rev().find(|i| self.each[*i] > 0.0)?;
        match (n..17).find(|i| self.each[*i] > 0.0) {
            Some(high) => Some(self.each[low] + (self.each[high] - self.each[low]) * (n - low) as f32 / (high - low) as f32),
            None => Some(self.each[low] * n as f32 / low as f32),
        }
    }

    pub(crate) fn enough(&self, sure: &[f32]) -> bool {
        let cum: f32 = sure.iter().map(|p| self.chance(*p)).product();
        cum < 0.45
    }

    pub(crate) fn worth(&self, sure: &[f32], most: usize, spent: f32) -> usize {
        let Some(one) = self.told(1) else { return most.min(3) };
        let (mut cum, mut words, mut best) = (1f32, 1f32, (1.02 / one, 0usize));
        for (i, p) in sure.iter().enumerate().take(most) {
            cum *= self.chance(*p);
            words += cum;
            let r = words / (spent + self.cost(i + 2));
            if r > best.0 {
                best = (r, i + 1);
            }
        }
        best.1
    }

    pub(crate) fn many(&self, sure: &[f32], most: usize, spent: f32) -> usize {
        let (mut cum, mut words, mut best) = (1f32, 1f32, (0f32, 1usize));
        for (i, p) in sure.iter().enumerate().take(most.max(1)) {
            cum *= self.chance(*p);
            words += cum;
            let r = words / (spent + self.cost(i + 2));
            if r > best.0 {
                best = (r, i + 1);
            }
        }
        best.1
    }
}

fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(0x9E37_79B9_7F4A_7C15).rotate_left(29)
}

fn sum_of(b: &[u8]) -> u64 {
    b.chunks(8).fold(b.len() as u64, |h, c| {
        let mut w = [0u8; 8];
        w[..c.len()].copy_from_slice(c);
        mix(h, u64::from_le_bytes(w))
    })
}

pub struct GpuState {
    fit: Fit,
    pub model: GpuModel,
    live: Option<(GSession, Vec<u32>)>,
    snap: Option<(GSession, Vec<u32>)>,
    base: Option<(GSession, Vec<u32>)>,
    trail: Option<(GSession, Vec<u32>)>,
    stop: Option<Arc<AtomicBool>>,
    kept: Vec<Kept>,
    chat: (String, u64),
    shelved: usize,
}

struct Kept {
    live: Vec<u32>,
    data: Vec<u8>,
    snap: Option<(GSession, Vec<u32>, Vec<u8>)>,
}

impl Kept {
    fn fits(&self, ids: &[u32]) -> usize {
        let fits = |c: &[u32]| if c.len() < ids.len() && ids.starts_with(c) { c.len() } else { 0 };
        fits(&self.live).max(self.snap.as_ref().map(|s| fits(&s.1)).unwrap_or(0))
    }

    fn size(&self) -> usize {
        self.data.len() + self.snap.as_ref().map(|s| s.2.len()).unwrap_or(0)
    }
}

const WORTH: usize = 256;
const TRAIL: usize = 32;
const STOPPED: &str = "stopped";

impl GpuState {
    fn tread(&mut self) {
        let Some((s, c)) = &self.live else { return };
        let from = self.trail.as_ref().or(self.snap.as_ref()).map(|t| t.1.len()).unwrap_or(0);
        if c.len() >= from + TRAIL && self.model.leave_trail() {
            self.trail = Some((s.clone(), c.clone()));
        }
    }

    fn stopped(&self) -> bool {
        self.stop.as_ref().map(|s| s.load(Ordering::Relaxed)).unwrap_or(false)
    }

    fn comes_back(&self) -> bool {
        let Some((_, c)) = &self.live else { return true };
        let room = crate::os::memory_status().map(|m| (m.total / 24) as usize).unwrap_or(256 << 20);
        self.model.weight_of(c.len()) <= room || self.shelf().is_some() && self.shelved + 4000 >= c.len()
    }

    fn keep_chat(&mut self) -> Result<(), String> {
        let Some((s, c)) = self.live.clone() else { return Ok(()) };
        let room = crate::os::memory_status().map(|m| (m.total / 24) as usize).unwrap_or(256 << 20);
        let size = self.model.weight_of(c.len());
        if size > room || self.kept.iter().any(|k| k.live == c) {
            return Ok(());
        }
        let t = Instant::now();
        let data = self.model.pack(&s)?;
        let snap = match self.snap.clone().filter(|(_, t)| c.starts_with(t)) {
            Some((s, t)) => Some((s, t, self.model.snap_state()?)),
            None => None,
        };
        self.kept.retain(|k| !c.starts_with(&k.live));
        while !self.kept.is_empty() && self.kept.iter().map(|k| k.size()).sum::<usize>() + size > room {
            self.kept.remove(0);
        }
        ipc::log("info", format!("kept a chat of {} tokens in RAM, {} MB in {:.0} ms", c.len(), size >> 20, t.elapsed().as_secs_f64() * 1000.0));
        self.kept.push(Kept { live: c, data, snap });
        Ok(())
    }

    fn swap_chat(&mut self, ids: &[u32]) -> Result<(), String> {
        let fits = |c: Option<&(GSession, Vec<u32>)>| c.map(|c| if c.1.len() < ids.len() && ids.starts_with(&c.1) { c.1.len() } else { 0 }).unwrap_or(0);
        let mine = fits(self.live.as_ref()).max(fits(self.snap.as_ref()));
        let now = mine.max(fits(self.base.as_ref()));
        if mine == 0 && self.live.as_ref().map(|l| l.1.len() >= now + WORTH).unwrap_or(false) {
            self.keep_chat()?;
        }
        let Some((i, n)) = self.kept.iter().enumerate().map(|(i, k)| (i, k.fits(ids))).max_by_key(|k| k.1).filter(|k| k.1 > now + 128) else { return Ok(()) };
        let t = Instant::now();
        let k = self.kept.remove(i);
        (self.live, self.snap) = (None, None);
        let s = match self.model.unpack(&k.data) {
            Ok(s) => s,
            Err(e) => {
                self.base = None;
                return Err(e);
            }
        };
        if let Some((s, c, state)) = &k.snap {
            self.model.put_snap(state)?;
            self.snap = Some((s.clone(), c.clone()));
        }
        if self.base.as_ref().map(|(_, b)| !k.live.starts_with(b)).unwrap_or(false) {
            self.base = None;
        }
        self.live = Some((s, k.live));
        ipc::log("info", format!("took a chat of {n} tokens back from RAM in {:.0} ms", t.elapsed().as_secs_f64() * 1000.0));
        Ok(())
    }

    fn shelf(&self) -> Option<PathBuf> {
        let name: String = self.chat.0.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
        let dir = std::env::var_os("LMX_CHATS").filter(|d| !d.is_empty())?;
        (!name.is_empty()).then(|| PathBuf::from(dir).join(format!("chat-{name}.bin")))
    }

    fn on_chat(&mut self, name: &str, home: &Path) {
        let key = sum_of(home.display().to_string().as_bytes());
        if self.chat.0 != name || self.chat.1 != key {
            self.chat = (name.to_string(), key);
            self.shelved = 0;
        }
    }

    fn shelve(&mut self, grown: usize) -> Result<(), String> {
        let (Some(file), Some((s, c))) = (self.shelf(), self.live.clone()) else { return Ok(()) };
        let before = self.snap.clone().filter(|(_, t)| t.len() >= 4000 && c.starts_with(t));
        let early = before.is_some();
        let (s, c) = before.unwrap_or((s, c));
        let size = self.model.weight_of(c.len());
        if c.len() < 4000 || c.len() < self.shelved + grown || size > 2 << 30 {
            return Ok(());
        }
        let longer = || -> Option<bool> {
            use std::io::Read;
            let mut f = std::fs::File::open(&file).ok()?;
            let mut head = [0u8; 24];
            f.read_exact(&mut head).ok()?;
            let n = u64::from_le_bytes(head[8..16].try_into().ok()?) as usize;
            let mut b = vec![0u8; 4 * c.len()];
            f.read_exact(&mut b).ok()?;
            Some(n > c.len() && b.chunks_exact(4).zip(&c).all(|(a, b)| a == b.to_le_bytes()))
        };
        if self.shelved == 0 && longer().unwrap_or(false) {
            return Ok(());
        }
        let t = Instant::now();
        let data = if early { self.model.pack_snap(&s)? } else { self.model.pack(&s)? };
        let key = self.model.shape(c.len()).into_iter().fold(self.chat.1, mix);
        let mut b = Vec::with_capacity(data.len() + 4 * c.len() + 24);
        [key, c.len() as u64, sum_of(&data)].iter().for_each(|v| b.extend_from_slice(&v.to_le_bytes()));
        c.iter().for_each(|v| b.extend_from_slice(&v.to_le_bytes()));
        b.extend_from_slice(&data);
        let dir = file.parent().ok_or("no folder")?.to_path_buf();
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let mut old: Vec<_> = std::fs::read_dir(&dir).into_iter().flatten().flatten().filter(|e| e.path() != file).filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
        old.sort();
        let keep = std::env::var("LMX_CHATS_KEEP").ok().and_then(|v| v.parse().ok()).unwrap_or(3usize);
        old.iter().rev().skip(keep).for_each(|(_, p)| {
            let _ = std::fs::remove_file(p);
        });
        let tmp = file.with_extension("tmp");
        std::fs::write(&tmp, &b).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, &file).map_err(|e| e.to_string())?;
        self.shelved = c.len();
        ipc::log("info", format!("saved a chat of {} tokens on the drive, {} MB in {:.0} ms", c.len(), b.len() >> 20, t.elapsed().as_secs_f64() * 1000.0));
        Ok(())
    }

    fn unshelve(&mut self, ids: &[u32]) -> Result<(), String> {
        use std::io::Read;
        let fits = |c: Option<&(GSession, Vec<u32>)>| c.map(|c| if c.1.len() < ids.len() && ids.starts_with(&c.1) { c.1.len() } else { 0 }).unwrap_or(0);
        let now = fits(self.live.as_ref()).max(fits(self.snap.as_ref())).max(fits(self.base.as_ref()));
        if ids.len() < now + 2000 {
            return Ok(());
        }
        let Some(mut f) = self.shelf().and_then(|p| std::fs::File::open(p).ok()) else { return Ok(()) };
        let t = Instant::now();
        let mut head = [0u8; 24];
        f.read_exact(&mut head).map_err(|e| e.to_string())?;
        let w = |i: usize| u64::from_le_bytes(head[8 * i..8 * i + 8].try_into().unwrap());
        let n = w(1) as usize;
        if n >= ids.len() || n < now + 2000 || w(0) != self.model.shape(n).into_iter().fold(self.chat.1, mix) {
            return Ok(());
        }
        let mut b = Vec::new();
        f.read_to_end(&mut b).map_err(|e| e.to_string())?;
        if b.len() < 4 * n || !b[..4 * n].chunks_exact(4).zip(ids).all(|(a, b)| a == b.to_le_bytes()) {
            return Ok(());
        }
        if sum_of(&b[4 * n..]) != w(2) {
            return Err("the saved chat is damaged".into());
        }
        (self.live, self.snap) = (None, None);
        let s = match self.model.unpack(&b[4 * n..]) {
            Ok(s) => s,
            Err(e) => {
                self.base = None;
                return Err(e);
            }
        };
        if self.base.as_ref().is_some_and(|(_, b)| !ids[..n].starts_with(b)) {
            self.base = None;
        }
        self.live = Some((s, ids[..n].to_vec()));
        self.shelved = n;
        ipc::log("info", format!("took a chat of {n} tokens back from the drive in {:.0} ms", t.elapsed().as_secs_f64() * 1000.0));
        Ok(())
    }

    fn prepare(&mut self, ids: &[u32]) -> Result<usize, String> {
        self.model.see(ids);
        let n = self.reuse(ids)?;
        if crate::eyes::fresh(&ids[n..]) {
            self.model.lend(PICTURE_ROOM);
        }
        crate::eyes::look(&ids[n..])?;
        Ok(n)
    }

    fn reuse(&mut self, ids: &[u32]) -> Result<usize, String> {
        if let Err(e) = self.swap_chat(ids) {
            ipc::log("info", format!("a chat could not be kept: {e}"));
        }
        if let Err(e) = self.unshelve(ids) {
            ipc::log("info", format!("a saved chat could not be used: {e}"));
        }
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

    fn start_file(&self, dir: &Path, ids: &[u32]) -> (PathBuf, u64) {
        let key = ids.iter().map(|&t| t as u64).chain(self.model.shape(ids.len())).fold(1, mix);
        (dir.with_file_name(format!("start-{key:016x}.bin")), key)
    }

    fn open_start(&mut self, file: &Path, key: u64, ids: &[u32]) -> Result<(), String> {
        let b = std::fs::read(file).map_err(|e| e.to_string())?;
        let w = |i: usize| b.get(8 * i..8 * i + 8).map(|x| u64::from_le_bytes(x.try_into().unwrap())).unwrap_or(0);
        if b.len() < 16 || w(0) != key || w(1) != sum_of(&b[16..]) {
            return Err("the saved start is damaged".into());
        }
        self.live = None;
        self.snap = None;
        self.base = None;
        let s = self.model.unpack(&b[16..])?;
        self.live = Some((s, ids.to_vec()));
        self.mark_base()
    }

    fn save_start(&mut self, file: &Path, key: u64) -> Result<(), String> {
        let s = self.base.as_ref().ok_or("nothing to save")?.0.clone();
        let data = self.model.pack(&s)?;
        let mut b = Vec::with_capacity(data.len() + 16);
        b.extend_from_slice(&key.to_le_bytes());
        b.extend_from_slice(&sum_of(&data).to_le_bytes());
        b.extend_from_slice(&data);
        let tmp = file.with_extension("tmp");
        std::fs::write(&tmp, &b).map_err(|e| e.to_string())?;
        std::fs::rename(&tmp, file).map_err(|e| e.to_string())
    }

    fn again(&mut self) -> Result<(), String> {
        let c = self.live.take().map(|l| l.1).ok_or("no active session")?;
        let from = match self.trail.clone().filter(|(_, t)| c.starts_with(t)) {
            Some((s, t)) => {
                self.model.follow_trail()?;
                let n = t.len();
                self.live = Some((s, t));
                n
            }
            None => {
                let mut probe = c.clone();
                probe.push(0);
                self.prepare(&probe)?
            }
        };
        let chunk = self.model.prefill_chunk();
        self.model.careful = true;
        let r = c[from..].chunks(chunk).try_for_each(|ch| if self.stopped() { Err(STOPPED.to_string()) } else { self.feed_once(ch, false, 0).map(|_| ()) });
        self.model.careful = false;
        r
    }

    fn feed(&mut self, toks: &[u32], want: bool, swaps: usize) -> Result<Option<Vec<f32>>, String> {
        match self.feed_once(toks, want, swaps) {
            Err(e) if e == crate::gmodel::LATE => {
                self.again()?;
                self.feed_once(toks, want, swaps)
            }
            r => r,
        }
    }

    fn spec(&mut self, anchor: u32, k: usize, params: &GenParams, rng: &mut u64) -> Result<(Vec<u32>, u32), String> {
        match self.spec_once(anchor, k, params, rng) {
            Err(e) if e == crate::gmodel::LATE => {
                self.again()?;
                self.spec_once(anchor, k, params, rng)
            }
            r => r,
        }
    }

    fn feed_once(&mut self, toks: &[u32], want: bool, swaps: usize) -> Result<Option<Vec<f32>>, String> {
        let (s, c) = self.live.as_mut().ok_or("no active session")?;
        match self.model.forward_batch(s, toks, want) {
            Ok(r) => {
                c.extend_from_slice(toks);
                self.model.maintain_n(toks.len(), swaps)?;
                Ok(r)
            }
            Err(e) => {
                if e != crate::gmodel::LATE {
                    self.live = None;
                }
                Err(e)
            }
        }
    }

    fn spec_once(&mut self, anchor: u32, k: usize, params: &GenParams, rng: &mut u64) -> Result<(Vec<u32>, u32), String> {
        let (s, c) = self.live.as_mut().ok_or("no active session")?;
        let greedy = params.temp <= 0.0;
        let td = Instant::now();
        let (cands, hp) = self.model.draft_cands(anchor, s.pos)?;
        let spent = td.elapsed().as_secs_f64();
        let dr = self.model.drafter.as_ref().ok_or("no drafter")?;
        let (d, qs) = if greedy { (dr.walk(anchor, &cands, &hp, true), Vec::new()) } else { dr.walk_sample(anchor, &cands, &hp, params.temp, params.top_p, rng) };
        let sure = dr.sure(anchor, &cands, &hp, &d);
        let k = self.fit.many(&sure, k.min(d.len()), spent as f32);
        let mut toks = Vec::with_capacity(k + 1);
        toks.push(anchor);
        toks.extend_from_slice(&d[..k]);
        let before = s.clone();
        let (plain, easy) = (self.model.prot, self.model.easy);
        if easy < plain {
            self.model.prots = (0..8).map(|t| (if t < k && self.fit.chance(sure[t]) >= 0.92 { easy } else { plain } as u32) << (4 * t)).sum();
        }
        let tv = Instant::now();
        let r = self.model.verify(s, &toks);
        self.model.prots = self.model.prots_all(plain);
        let lg = match r {
            Ok(v) => v,
            Err(e) => {
                if e != crate::gmodel::LATE {
                    self.live = None;
                }
                return Err(e);
            }
        };
        let mut acc = 0;
        let next = loop {
            let row = lg.row(acc);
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
        self.model.ease();
        self.fit.learn(&sure, k, acc);
        self.fit.time(k + 1, tv.elapsed().as_secs_f32());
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
        self.model.ease();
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
    let low = name.to_lowercase();
    low.ends_with(".gguf") && !["mtp-", "mmproj", "dflash", "imatrix"].iter().any(|p| low.starts_with(p)) && !low.contains("-dflash") && !low.contains("mmproj")
}

pub fn find_model_file(id: &str) -> Option<PathBuf> {
    find_variant(id, None)
}

pub fn find_variant(id: &str, prefer: Option<&str>) -> Option<PathBuf> {
    find_spot(id, prefer).map(|s| s.1)
}

fn placed(dir: &Path) -> Option<PathBuf> {
    let t = std::fs::read_to_string(dir.join("place.json")).ok()?;
    let p = PathBuf::from(crate::json::parse(&t).ok()?.str_of("file")?);
    p.is_absolute().then_some(p)
}

fn whole(f: &Path) -> bool {
    gguf::Model::open(f).map(|m| m.missing.is_empty() && m.shards.iter().all(|s| s.complete)).unwrap_or(false)
}

fn find_spot(id: &str, prefer: Option<&str>) -> Option<(PathBuf, PathBuf)> {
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
        if let Some(f) = placed(&d) {
            if whole(&f) {
                return Some((d, f));
            }
            continue;
        }
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        let mut files: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.file_name().and_then(|n| n.to_str()).map(is_weights).unwrap_or(false)).collect();
        files.sort();
        for f in files {
            let name = f.file_name().and_then(|n| n.to_str()).unwrap_or("");
            if name.contains("-of-") && !name.contains("-00001-of-") {
                continue;
            }
            if whole(&f) {
                return Some((d, f));
            }
        }
    }
    None
}

pub fn files_of(id: &str, variant: Option<&str>) -> Vec<String> {
    let Some(p) = find_variant(id, variant) else { return Vec::new() };
    gguf::Model::open(&p).map(|m| m.shards.iter().map(|s| s.path.to_string_lossy().into_owned()).collect()).unwrap_or_default()
}

pub fn drafter_dir(id: &str) -> Option<PathBuf> {
    if std::env::var("LMX_NOTURBO").is_ok() {
        return None;
    }
    let rd = std::fs::read_dir(models_dir().join(id)).ok()?;
    rd.flatten().map(|e| e.path()).find(|p| p.is_dir() && p.file_name().and_then(|n| n.to_str()).map(|n| n == "turbo").unwrap_or(false) && p.join("model.safetensors").is_file() && p.join("config.json").is_file())
}

pub fn has_drafter(id: &str) -> bool {
    drafter_dir(id).is_some() || draft_file(id).is_some()
}

fn draft_file(id: &str) -> Option<PathBuf> {
    if std::env::var("LMX_NOTURBO").is_ok() {
        return None;
    }
    let rd = std::fs::read_dir(models_dir().join(id).join("turbo")).ok()?;
    rd.flatten().map(|e| e.path()).find(|p| p.extension().map(|e| e == "gguf").unwrap_or(false))
}

fn variant_at(id: &str, home: &Path) -> Option<String> {
    let dir = home.file_name()?.to_str()?;
    match crate::catalog::MODELS.iter().find(|m| m.id == id) {
        Some(m) => m.variants.iter().find(|v| v.dir == dir).map(|v| v.id.to_string()).or(Some(dir.to_string()).filter(|d| d != id)),
        None => Some(dir.to_string()).filter(|d| d != id),
    }
}

pub fn variant_for(id: &str, prefer: &str) -> Option<String> {
    variant_at(id, &find_spot(id, Some(prefer))?.0)
}

const PROOF: &str = "The sun was setting behind the hills when Anna finally reached the small village. She had been walking since the early morning, and her feet were tired. An old man was sitting in front of his house, and he smiled at her. \"You look like you could use a cup of tea,\" he said. She thanked him and sat down on the wooden bench next to the door.";

pub fn tuned(head: &gguf::Gguf) -> bool {
    let Some(arch) = head.str("general.architecture") else { return false };
    let experts = head.u64(&format!("{arch}.expert_count")).unwrap_or(0) > 0;
    let known = model::SUPPORTED.contains(&arch) && experts;
    known && std::env::var("LMX_GENERAL").is_err() && tokenizer::Tokenizer::from_gguf(head).is_ok()
}

fn borrow_usage(id: &str, to: &Path) {
    if to.exists() || newcomer() {
        return;
    }
    let Ok(rd) = std::fs::read_dir(models_dir().join(id)) else { return };
    let best = rd.flatten().map(|e| e.path().join("expert-usage.bin")).filter_map(|p| Some((p.metadata().ok()?.modified().ok()?, p))).max();
    if let Some((_, from)) = best {
        if std::fs::copy(&from, to).is_ok() {
            ipc::log("info", "took over which experts are used most from another version of this model".to_string());
        }
    }
}

pub static HELD: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

fn free_vram(g: &crate::hw::gpu::GpuInfo) -> u64 {
    let cap = std::env::var("LMX_CARD_MB").ok().and_then(|v| v.parse::<u64>().ok()).map(|v| v << 20).unwrap_or(u64::MAX);
    let told = g.usable_vram_bytes();
    let free = crate::hw::gpu::really_free(g).filter(|_| g.discrete);
    if let Some(f) = free {
        ipc::log("info", format!("graphics memory: {:.2} GB may be used, {:.2} GB are free next to other programs", told as f64 / 1e9, f as f64 / 1e9));
    }
    told.min(free.map(|f| f.max(told / 2)).unwrap_or(u64::MAX)).min(cap).saturating_sub(HELD.load(Ordering::Relaxed))
}

fn built_in(probe: &crate::hw::HwReport, path: &Path, ids: &[u32]) -> Option<(usize, u64)> {
    let g = probe.shared_gpu()?;
    let room = free_vram(g).min(crate::os::memory_status()?.avail.saturating_sub(3 << 30));
    let size: u64 = gguf::Model::open(path).ok()?.shards.iter().map(|s| s.file_len).sum();
    if size + size / 8 + (700 << 20) > room {
        return None;
    }
    let card = (g.index, room);
    let who = format!("{} {}", g.name, g.driver).replace('\n', " ");
    let note = path.with_extension("place");
    if let Some(t) = std::fs::read_to_string(&note).ok().filter(|t| t.lines().next() == Some(&who)) {
        return (t.lines().nth(1) == Some("graphics")).then_some(card);
    }
    let _ = std::fs::write(&note, format!("{who}\nprocessor\n"));
    let race = |card: Option<(usize, u64)>| -> Result<(f64, f32), String> {
        std::panic::catch_unwind(|| {
            let mut m = General::load(path, card, 0, 2048, None, &mut |_| true)?;
            if card.is_some() && !m.on_card() {
                return Err("it does not fit".to_string());
            }
            let loss = m.proof(ids)?;
            Ok((m.turn_time()?, loss))
        })
        .unwrap_or_else(|_| Err("it stopped".into()))
    };
    let (own, near) = (race(None), race(Some(card)));
    ipc::log("info", format!("built-in graphics {}: seconds per answer and reading check on the processor {own:?}, on the graphics {near:?}", g.name));
    let take = match (own, near) {
        (Ok(a), Ok(b)) => b.1 < a.1 + 0.4 && b.0 < 0.95 * a.0,
        (Err(_), Ok(b)) => b.1 < 4.0,
        _ => false,
    };
    if take {
        let _ = std::fs::write(&note, format!("{who}\ngraphics\n"));
    }
    take.then_some(card)
}

pub fn load(id: &str, threads: usize, context: usize, prefer: Option<&str>, turbo: bool) -> Result<(Engine, Option<String>), String> {
    let tdir = if turbo { drafter_dir(id) } else { None };
    let mut active = false;
    let (home, path) = find_spot(id, prefer).ok_or(format!("{id} is not downloaded yet"))?;
    let used = variant_at(id, &home);
    ipc::log("info", format!("loading {}", path.display()));
    let usage_path = home.join("expert-usage.bin");
    borrow_usage(id, &usage_path);
    let head = gguf::Gguf::open(&path)?;
    let same = |k: &str, v: u64| head.u64(&format!("qwen4exp.{k}")) == Some(v);
    let tdir = tdir.or_else(|| if turbo && same("block_count", 41) && same("embedding_length", 2048) { drafter_dir("qwen4-35b-a3b") } else { None });
    if head.get("general.architecture").and_then(|v| v.as_str()) == Some(deepseek::ARCH) {
        let tok = tokenizer::Tokenizer::from_gguf(&head)?;
        let probe = crate::hw::probe();
        let (index, vram) = probe.compute_gpu().map(|g| (g.index, free_vram(g))).unwrap_or((0, 0));
        let deep = Deep::open(&path, index, vram, context, read_usage(&usage_path, deepseek::LAYERS, deepseek::NEXP), &tok, true)?;
        return Ok((Engine { model: None, gpu: std::sync::Mutex::new(None), deep: Some(Mutex::new(deep)), any: None, tok, usage_path, turbo, slow: None, taste: None }, used));
    }
    if !tuned(&head) {
        let probe = crate::hw::probe();
        let mut tok = tokenizer::Tokenizer::open_any(&head)?;
        if let Some(a) = tok.any.as_mut() {
            a.home = path.display().to_string();
        }
        let proof = tok.encode_all(PROOF);
        let card = if std::env::var("LMX_CPU").is_ok() { None } else { probe.compute_gpu().map(|g| (g.index, free_vram(g))).or_else(|| built_in(&probe, &path, &proof)) };
        let keep = crate::eyes::find(&path).map(|f| crate::sight::wants(&f)).unwrap_or(0);
        let keep = if card.is_some_and(|c| c.1 > 8 * keep) { keep } else { 0 };
        crate::eyes::reserve(card.map(|c| c.0), keep);
        let card = card.map(|(i, v)| (i, v - keep));
        let strange = card.is_some() && probe.compute_gpu().is_some_and(|g| crate::hw::gpu::strange(g.vendor_id));
        let draft = draft_file(id).or_else(|| drafter_dir(id)).filter(|_| turbo).and_then(|p| {
            let many = head.str("general.architecture").and_then(|a| head.u64(&format!("{a}.expert_count"))).unwrap_or(0) > 0;
            let need = crate::general::draft::cost(&p, general::batch_for(many, card.map(|c| c.1)));
            need.map_err(|e| ipc::log("info", format!("turbo drafter unavailable: {e}"))).ok().map(|c| (c, p))
        });
        let draft = draft.filter(|(c, _)| probe.compute_gpu().is_some() && card.map(|(_, v)| v > 3 * c).unwrap_or(false));
        let extra = draft.as_ref().map(|d| d.0).unwrap_or(0);
        let mut last = Instant::now();
        let mut say = |f: f32| {
            if last.elapsed().as_millis() > 200 {
                last = Instant::now();
                ipc::send(&Json::obj().set("type", "load_progress").set("model", id).set("progress", f as f64));
            }
            true
        };
        let memo = home.join(path.file_name().unwrap_or_default()).with_extension("pairs");
        let kept = std::fs::read_to_string(&memo).ok().and_then(|t| match t.trim() { "near" => Some(true), "half" => Some(false), _ => None });
        general::talk::enter(&path.display().to_string());
        let arch = head.str("general.architecture").unwrap_or("unknown").to_string();
        let mut open = |pair: Option<bool>, card: Option<(usize, u64)>| -> Result<(General, Option<f32>), String> {
            let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                let mut g = General::load(&path, card, extra, context, pair, &mut say)?;
                let ask = strange && card.is_some() || kept.is_none() && (!g.sp.known || !g.from_disk || g.sp.experts());
                let loss = if ask { Some(g.proof(&proof)?) } else { None };
                Ok((g, loss))
            }));
            made.unwrap_or_else(|_| Err(format!("The design of this model ({arch}) does not run here yet.")))
        };
        let (mut g, mut loss) = open(kept, card)?;
        if strange && loss.is_some_and(|l| l.is_nan() || l > 4.0) {
            let near = loss.unwrap_or(f32::NAN);
            drop(g);
            (g, loss) = open(kept, None)?;
            let own = match loss {
                Some(v) => v,
                None => g.proof(&proof)?,
            };
            if near.is_nan() || own + 0.4 < near {
                ipc::log("info", format!("the graphics card reads wrong ({near:.2}, the processor {own:.2}), so the processor does the work"));
                g.why_slow = Some("The graphics card gave wrong answers in the check, so this model runs on the processor. A newer driver may fix it.".into());
            } else {
                drop(g);
                (g, loss) = open(kept, card)?;
            }
        }
        if let Some(mut loss) = loss {
            if (loss.is_nan() || loss > 3.6) && !g.sp.known && !g.sp.ropes.is_empty() && g.sp.layers.iter().any(|y| y.rope.is_some()) {
                let was = g.sp.pair;
                drop(g);
                let (other, new) = open(Some(!was), card)?;
                let new = new.unwrap_or(f32::NAN);
                if new < loss {
                    (g, loss) = (other, new);
                } else {
                    drop(other);
                    g = open(Some(was), card)?.0;
                }
            }
            ipc::log("info", format!("reading check: {loss:.2}"));
            if loss.is_nan() || loss > if g.sp.known { 9.0 } else { 5.0 } {
                return Err(format!("The design of this model ({}) does not run correctly yet.", g.sp.arch));
            }
            let _ = std::fs::write(&memo, if g.sp.pair { "near" } else { "half" });
        }
        g.warm(read_usage(&usage_path, g.sp.layers.len(), g.sp.moe.n.max(1)), &mut |_| true)?;
        let mut quick = false;
        if let Some((_, p)) = draft.as_ref().filter(|_| g.room_for > 0) {
            match g.attach(p) {
                Ok(()) => {
                    quick = true;
                    ipc::log("info", format!("turbo drafter loaded from {}", p.display()));
                }
                Err(e) => ipc::log("info", format!("turbo drafter unavailable: {e}")),
            }
        }
        g.nest = Some(home.clone());
        crate::eyes::open(crate::eyes::find(&path), card.map(|c| c.0), ["[IMG]", "<|image_pad|>", "<|patch|>", "<|image|>"].iter().find_map(|t| tok.special(t)));
        let slow = g.why_slow.clone();
        let num = |k: &str| head.get(&format!("general.sampling.{k}")).and_then(|v| v.as_f64());
        let taste = Some((num("temp").map(|v| v as f32), num("top_k").map(|v| v as usize), num("top_p").map(|v| v as f32)));
        return Ok((Engine { model: None, gpu: std::sync::Mutex::new(None), deep: None, any: Some(Mutex::new(g)), tok, usage_path, turbo: quick, slow, taste }, used));
    }
    let tok = tokenizer::Tokenizer::from_gguf(&head)?;
    let model = Arc::new(model::Model::load(Path::new(&path), threads)?);
    let mut slow = None;
    let gpu = if std::env::var("LMX_CPU").is_ok() {
        None
    } else {
        let probe = crate::hw::probe();
        match probe.compute_gpu().map(|g| (g.index, free_vram(g))) {
            Some((i, full)) => {
                let step: u64 = 384 << 20;
                let mut cut: u64 = 0;
                loop {
                    let budget = full.saturating_sub(cut);
                    let retry = cut < 3 * step;
                    match GpuModel::load(Arc::clone(&model), i, context, budget, tdir.is_some()) {
                        Ok(mut g) => {
                            ipc::log("info", format!("GPU: {:.2} GB in VRAM, {} expert cache slots, budget {:.2} GB, context {context}", g.g.vram_used as f64 / 1e9, g.cached_experts().1, budget as f64 / 1e9));
                            if g.g.strange {
                                let read = g.proof(&tok.encode_all(PROOF));
                                ipc::log("info", format!("reading check on this graphics card: {read:?}"));
                                if !read.is_ok_and(|v| v < 4.0) {
                                    slow = Some("the graphics card gave wrong answers in the check, a newer driver may fix it".into());
                                    break None;
                                }
                            }
                            if let Some(dir) = tdir.as_ref().filter(|_| g.drafts) {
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
                            let (_, astray) = g.g.astray();
                            if astray > 0 && cut < full / 2 {
                                ipc::log("info", format!("{:.2} GB lie outside the graphics card, reloading with a smaller expert cache", astray as f64 / 1e9));
                                drop(g);
                                active = false;
                                cut += astray.max(step);
                                continue;
                            }
                            if let Some(v) = read_usage(&usage_path, model.cfg.n_layer, model.cfg.n_expert) {
                                g.set_usage(&v);
                            }
                            crate::eyes::open(crate::eyes::find(Path::new(&path)), Some(i), tok.special("<|image_pad|>"));
                            break Some(GpuState { fit: Fit::new(), model: g, live: None, snap: None, base: None, trail: None, stop: None, kept: Vec::new(), chat: (String::new(), 0), shelved: 0 });
                        }
                        Err(e) if retry && e.contains("allocat") => {
                            ipc::log("info", format!("GPU load did not fit ({e}), retrying with a smaller expert cache"));
                            cut += step;
                        }
                        Err(e) => {
                            ipc::log("info", format!("GPU path unavailable: {e}"));
                            slow = Some(e);
                            break None;
                        }
                    }
                }
            }
            None => {
                slow = Some("no dedicated graphics card with Vulkan was found".into());
                None
            }
        }
    };
    if gpu.is_none() {
        crate::eyes::open(crate::eyes::find(Path::new(&path)), None, tok.special("<|image_pad|>"));
    }
    Ok((Engine { model: Some(model), gpu: std::sync::Mutex::new(gpu), deep: None, any: None, tok, usage_path, turbo: active, slow, taste: None }, used))
}

pub const PREFILL_SWAPS_PER_TOKEN: usize = 4;
const PIECES: u64 = 2000;
const HOLES: usize = 16;
const TOO_FAR: usize = 1200;
const MENDS: usize = 40;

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
    pub must_call: bool,
    pub yields: bool,
    pub after: bool,
    pub twice: bool,
    pub early: bool,
    pub refused: Vec<String>,
    pub place: Option<std::path::PathBuf>,
    pub made: Option<Vec<std::path::PathBuf>>,
    pub copy_ahead: bool,
    pub summary: bool,
    pub fold: bool,
    pub plain: bool,
    pub tools: bool,
    pub name: bool,
    pub real: bool,
    pub form: Option<Arc<crate::form::Form>>,
}

impl GenParams {
    pub fn for_effort(effort: Effort, max_tokens: usize) -> GenParams {
        if effort == Effort::Off {
            GenParams { effort, temp: 0.7, top_k: 20, top_p: 0.8, max_tokens, think_limit: 0, no_tools: false, act_first: false, must_call: false, yields: false, after: false, twice: false, early: false, refused: Vec::new(), place: None, made: None, copy_ahead: false, summary: false, fold: false, plain: false, tools: false, name: false, real: false, form: None }
        } else {
            GenParams { effort, temp: 1.0, top_k: 20, top_p: 0.95, max_tokens, think_limit: 0, no_tools: false, act_first: false, must_call: false, yields: false, after: false, twice: false, early: false, refused: Vec::new(), place: None, made: None, copy_ahead: false, summary: false, fold: false, plain: false, tools: false, name: false, real: false, form: None }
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
    Output { call: String, ok: bool, text: String, title: Option<String>, model: Option<String>, path: Option<String>, added: usize, removed: usize, shots: String },
    Answer { call: String, text: String },
}

impl AgentMsg {
    fn call(&self) -> &str {
        match self {
            AgentMsg::Decision { call, .. } | AgentMsg::Output { call, .. } | AgentMsg::Answer { call, .. } => call,
        }
    }
}

pub struct Turn {
    pub text: String,
    pub reasoning: String,
    pub calls: Vec<tokenizer::ToolCall>,
    pub n: usize,
    pub cancelled: bool,
    pub full: bool,
    pub prompt: usize,
    pub reused: usize,
    pub ttft_ms: f64,
    pub secs: f64,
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

fn spare(limit: usize, params: &GenParams) -> usize {
    if params.fold { (limit / 6).min(1800) } else { 0 }
}

fn least(limit: usize, params: &GenParams) -> usize {
    if params.fold { (limit / 16).clamp(16, 500) } else { 16 }
}

pub fn filled(id: &str, n: usize) -> Turn {
    ipc::send(&Json::obj().set("type", "gen_start").set("id", id).set("prompt_tokens", n).set("prefilled_tokens", n));
    Turn { text: String::new(), reasoning: String::new(), calls: Vec::new(), n: 0, cancelled: false, full: true, prompt: n, reused: n, ttft_ms: 0.0, secs: 0.0 }
}

fn context_of(engine: &Engine) -> usize {
    if let Some(g) = &engine.any {
        return g.lock().unwrap_or_else(|e| e.into_inner()).max_t;
    }
    match &engine.deep {
        Some(d) => d.lock().unwrap_or_else(|e| e.into_inner()).context(),
        None => engine.gpu.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|st| st.model.max_t).unwrap_or(32768),
    }
}

fn shorter(text: String, most: usize) -> String {
    let n = text.chars().count();
    if n <= most {
        return text;
    }
    let head: String = text.chars().take(most * 7 / 10).collect();
    let tail: String = text.chars().skip(n - most / 5).collect();
    format!("{head}\n[{} characters left out here because the chat is small. Read a part of it with offset and limit if you need it.]\n{tail}", n - head.chars().count() - tail.chars().count())
}

pub fn too_long(n: usize, limit: usize) -> String {
    format!("This chat is {n} tokens long, which is more than the context length of {limit} tokens. Compact the chat, raise the context length, or start a new chat.")
}

pub fn seed(start: &Instant) -> u64 {
    (start.elapsed().as_nanos() as u64) ^ 0x9E37_79B9_7F4A_7C15 ^ (std::process::id() as u64) << 32
}

fn about_users(tok: &tokenizer::Tokenizer, ids: &[u32]) -> bool {
    let tail = tok.decode(&ids[ids.len().saturating_sub(1500)..]);
    let from = ["<｜User｜>", "<|im_start|>user\n", "<|user|>", "<|turn>user\n", "<|start|>user"].iter().filter_map(|m| tail.rfind(m).map(|i| i + m.len())).max().unwrap_or(0);
    let ask = tail[from..].rsplit("</tool_result>").next().unwrap_or("").to_lowercase();
    ask.split_whitespace().filter(|w| !w.contains(['/', '\\'])).any(|w| w.contains("user")) || ask.contains("用户")
}

const STUDY: usize = 400;

fn deep_turn(engine: &Engine, deep: &Mutex<Deep>, id: &str, ids: &[u32], params: &GenParams, cancel: &Arc<AtomicBool>, base_len: usize) -> Result<Turn, String> {
    let tok = &engine.tok;
    let start = Instant::now();
    let mut d = deep.lock().unwrap_or_else(|e| e.into_inner());
    d.lane(!params.real);
    let turbo = !d.live.plain();
    let limit = d.context();
    let keep = spare(limit, params);
    if ids.len() + least(limit, params) + keep > limit {
        return if params.fold { Ok(filled(id, ids.len())) } else { Err(too_long(ids.len(), limit)) };
    }
    let max_tokens = params.max_tokens.min(limit - ids.len() - 8 - keep);
    let flag = Arc::clone(cancel);
    d.live.stop = Box::new(move || flag.load(Ordering::Relaxed));
    d.live.tiers.calm(true);
    let latin = {
        let all = tok.decode(ids).to_lowercase();
        !crate::leash::foreign(&all) && !["chinese", "japanese", "korean", "mandarin", "cantonese", "kanji", "hiragana", "katakana", "hangul", "translate", "translation", "every language", "all languages", "different languages"].iter().any(|w| all.contains(w))
    };
    let mut recasts = 0usize;
    let mut stutters: Vec<usize> = Vec::new();
    let (request, answered, goal, english) = {
        let all = tok.decode(ids);
        let said = |part: &str| part.split("<｜Assistant｜>").next().unwrap_or("").rsplit("</tool_result>").next().unwrap_or("").trim().to_string();
        let parts: Vec<&str> = all.split("<｜User｜>").skip(1).collect();
        let last = parts.iter().rev().map(|p| said(p)).find(|p| !p.is_empty()).unwrap_or_default();
        ((last.len(), crate::leash::foreign(&last)), parts.last().map(|p| p.contains("</tool_result>")).unwrap_or(false), crate::leash::goal(&last), last.is_ascii() && last.to_lowercase().contains("word"))
    };
    let reused = d.prepare(ids)?;
    ipc::send(&Json::obj().set("type", "gen_start").set("id", id).set("prompt_tokens", ids.len()).set("prefilled_tokens", reused));
    let tell = |n: usize| ipc::send(&Json::obj().set("type", "gen_progress").set("id", id).set("read", n).set("total", ids.len()));
    if ids.len() - reused > 32 {
        tell(reused);
    }
    let split = if base_len > reused && base_len < ids.len() && !d.has_base(&ids[..base_len]) { base_len } else { reused };
    d.live.whole = !answered && ids.len() - split >= STUDY;
    let mut read = || -> Result<Vec<f32>, String> {
        if split > reused {
            d.read(&ids[reused..split], false, &mut |n| tell(reused + n))?;
            d.mark(true)?;
        }
        d.read(&ids[split..], true, &mut |n| tell(split + n))
    };
    let first_logits = read();
    d.live.whole = false;
    let ttft_ms = start.elapsed().as_secs_f64() * 1000.0;
    let first = Instant::now();
    let had = d.live.tiers.reads.load(Ordering::Relaxed);
    let fresh = || {
        let mut o = Out::new(id, tok, params, ids);
        o.said.extend(if o.thinking { o.think_start } else { o.think_end });
        o
    };
    let mut out = fresh();
    let mut cancelled = false;
    let mut looks = 0;
    let mut turns = 0;
    match first_logits {
        Err(e) if e == deepseek::STOPPED => cancelled = true,
        Err(e) => return Err(e),
        Ok(lg) => {
            let stops: Vec<u32> = ["<｜User｜>", "<｜Assistant｜>", "<｜System｜>", "<｜begin▁of▁sentence｜>"].iter().filter_map(|t| tok.special(t)).chain(Some(tok.eos)).collect();
            let marks: Vec<u32> = out.think_start.into_iter().chain(out.think_end).collect();
            let ban: Vec<u32> = if params.no_tools { out.dsml.into_iter().collect() } else { Vec::new() };
            let words = d.words.clone();
            let writer = |lg: Vec<f32>| {
                let mut w = deepseek::Writer::new(ids, lg, ban.clone(), deepseek::Dice::new(seed(&start)), turbo, stops.clone(), words.clone());
                w.slowly = request.0 >= 1500;
                w.latin = latin;
                w
            };
            let open = lg.clone();
            let mut lg = lg;
            if !out.thinking && turbo {
                if params.no_tools && params.form.is_some() {
                    ["<", "</", " <", "\n<"].iter().map(|t| tok.encode(t)).filter(|t| t.len() == 1).for_each(|t| lg[t[0] as usize] = -1e9);
                }
                tok.encode("I").first().filter(|k| share_of(&open, **k) < 0.5).into_iter().for_each(|k| lg[*k as usize] = -1e9);
            }
            let mut w = writer(lg);
            let aside = params.summary || about_users(tok, ids);
            let mut firm = false;
            let mut leads: Vec<u32> = Vec::new();
            let (mut cut, mut rounds) = (usize::MAX, 0usize);
            let (mut spun, mut spot, mut same) = (0usize, usize::MAX, 0usize);
            let mut tried: Vec<u32> = Vec::new();
            let mut backs = 0usize;
            let (most, late) = (5usize, 3usize);
            let mut inner = 0usize;
            let mut renamed: Vec<(usize, u32)> = Vec::new();
            let mut beside: Option<(String, String)> = None;
            let mut turned = 0usize;
            let mut holes: Vec<String> = Vec::new();
            let mut avoid: Vec<String> = Vec::new();
            let mut hidden = 0usize;
            let mut mended: Vec<usize> = Vec::new();
            let mut checked = 0usize;
            let mut cuts: Vec<(usize, usize)> = Vec::new();
            if !out.thinking {
                w.stop_at(&marks);
            }
            while out.n < max_tokens && !crate::plan::full() {
                if cancel.load(Ordering::Relaxed) {
                    cancelled = true;
                    break;
                }
                if let Some(end) = out.think_end.filter(|_| params.think_limit > 0 && out.thinking && out.think_n >= params.think_limit) {
                    w.force(end);
                }
                let body = out.call.as_ref().and_then(|c| crate::form::Form::body(c)).filter(|b| b.kind.is_some());
                w.call(out.call.is_some(), body.as_ref().and_then(|b| b.kind.map(|k| (k, b.text))));
                let twin = out.call.as_deref().and_then(crate::form::Form::twin);
                let naming = out.call.as_deref().map(|c| c.ends_with(" invoke name=\"")).unwrap_or(false);
                let bound = body.as_ref().and_then(|b| b.open()).map(|t| (t, 100.0));
                let copy = bound.or_else(|| twin.filter(|_| params.twice).map(|(rest, done)| (rest, if done == 0 { 6.0 } else { 2.0 })));
                w.vary(out.call.as_deref().map(crate::form::Form::newer).unwrap_or(false), !params.refused.is_empty() || params.twice, params.refused.iter().filter(|_| naming).flat_map(|n| (1..=n.len()).map(move |i| (&n[..i], 50.0))).chain(copy).filter_map(|(rest, much)| {
                    let near = rest.char_indices().nth(40).map(|x| x.0).unwrap_or(rest.len());
                    let mut first = Vec::new();
                    tokenizer::encode_marked(tok, &rest[..near], &mut first);
                    first.first().map(|k| (*k, much))
                }).collect());
                let told = body.as_ref().filter(|_| !w.filling()).and_then(|b| b.turns());
                if turbo && out.call.is_some() && !w.filling() && (rounds >= 8 || w.full() || told.is_some()) {
                    cuts.extend(told.map(|at| (out.calls.len(), at)));
                    rounds = 0;
                    w.pass(false);
                    let mut list = Vec::new();
                    tokenizer::encode_marked(tok, &crate::form::Form::end(out.call.as_deref().unwrap_or("")), &mut list);
                    w.fill(list);
                }
                let far = turbo && goal > 0 && !answered && !aside && !out.thinking && out.call.is_none() && !w.building() && out.raw.split_whitespace().count() * 100 < goal * 85;
                w.short = far;
                w.avoid.clone_from(&avoid);
                let got = w.next(&mut d.live, max_tokens - out.n)?;
                if w.over {
                    break;
                }
                for t in got {
                    out.push(t);
                }
                if let Some(next) = params.form.as_ref().filter(|_| !w.filling()).zip(out.call.as_ref()).and_then(|(f, c)| f.next(c)) {
                    let mut list = Vec::new();
                    tokenizer::encode_marked(tok, &next, &mut list);
                    w.fill(list);
                }
                if !turbo && !out.thinking {
                    w.stop_at(&marks);
                }
                let dodge = turbo && !firm && !aside && leads.is_empty() && out.dodges();
                if dodge {
                    firm = out.lead().map(|k| share_of(&open, k) >= 0.6).unwrap_or(true);
                }
                let plans = !aside && leads.len() < 6 && params.no_tools && params.form.is_some() && out.quiet && !out.thinking && out.call.is_none() && out.n <= 60 && crate::leash::plans(&out.raw);
                let notes = plans || !aside && leads.len() < 4 && out.notes();
                if notes || !aside && leads.len() < 2 && (out.strays(params.plain) || turbo && params.early && out.boasts() || dodge && !firm) {
                    leads.extend(out.lead());
                    out = fresh();
                    redo(id);
                    let from = d.prepare(ids)?;
                    let mut lg = match d.read(&ids[from..], true, &mut |_| {}) {
                        Err(e) if e == deepseek::STOPPED => {
                            cancelled = true;
                            break;
                        }
                        r => r?,
                    };
                    leads.iter().for_each(|t| lg[*t as usize] = -1e9);
                    w = writer(lg);
                }
                if !turbo {
                    let start = fresh().said.len();
                    let loud = Some(()).filter(|_| out.quiet && !out.thinking && !aside && out.call.is_none() && renamed.len() < 12).and_then(|_| {
                        let at = crate::leash::guesses(&out.raw, params.form.is_some() && !params.no_tools).or_else(|| crate::leash::meta(&out.raw))?;
                        out.spots.iter().rev().find(|s| s.1 <= at).map(|s| s.0)
                    });
                    let Some(keep) = loud.filter(|k| *k >= start && *k < out.said.len()) else { continue };
                    renamed.push((keep, out.said[keep]));
                    let kept = out.said[start..keep].to_vec();
                    let mut o = fresh();
                    o.mute = true;
                    kept.iter().for_each(|t| o.push(*t));
                    o.flush();
                    o.mute = false;
                    o.told = o.n;
                    o.again();
                    out = o;
                    ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", crate::leash::mended(&out.raw, false)).set("count", 0usize).set("think", false).set("redo", true));
                    let all = [ids, &kept].concat();
                    let from = d.prepare(&all)?;
                    let mut lg = match d.read(&all[from..], true, &mut |_| {}) {
                        Err(e) if e == deepseek::STOPPED => {
                            cancelled = true;
                            break;
                        }
                        r => r?,
                    };
                    renamed.iter().filter(|r| r.0 == keep).for_each(|r| lg[r.1 as usize] = -1e9);
                    w = writer(lg);
                    w.resume(&kept, 0, 0);
                    w.stop_at(&marks);
                    continue;
                }
                let body_open = out.call.as_ref().and_then(|c| crate::form::Form::body(c)).map(|b| b.kind.is_some()).unwrap_or(false);
                let given = fresh().said.len();
                if let Some((keep, len)) = w.rambles().filter(|_| !far).and_then(|at| out.spots.iter().find(|s| s.0 >= given + at).copied()).filter(|s| s.0 < out.said.len() && !out.thinking && out.call.is_none()).or_else(|| Some(()).filter(|_| spun < SPINS && !far && spun >= late && !w.building()).and_then(|_| out.retold(if spun > 0 { spot } else { 0 })).filter(|s| s.0 > given)).or_else(|| Some(()).filter(|_| spun < SPINS && !far && spun >= late && !w.building()).and_then(|_| out.closing()).filter(|s| s.0 > given)).filter(|_| !aside).or_else(|| out.copied()).map(|s| out.line_start(s, given)) {
                    let kept = out.said[given.min(keep)..keep].to_vec();
                    let text = crate::leash::mended(&out.raw[..len], false);
                    let mut o = fresh();
                    o.mute = true;
                    kept.iter().for_each(|t| o.push(*t));
                    o.flush();
                    o.mute = false;
                    out = o;
                    ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", text).set("count", 0usize).set("think", false).set("redo", true));
                    d.prepare(&[ids, &kept].concat())?;
                    break;
                }
                let ring = (!aside && !w.building()).then(|| out.rounds()).flatten().map(|s| out.line_start(s, given)).filter(|s| s.0 > given && spun < SPINS);
                let again = ring.map(|s| spot != usize::MAX && s.1 <= spot + 160).unwrap_or(false);
                if ring.is_some() {
                    same = if again { same + 1 } else { 0 };
                    if same == MEANT {
                        spun = SPINS;
                    }
                }
                if ring.filter(|s| !far && spun < SPINS && (backs >= most || out.raw.len() - s.1 > FAR)).is_some() {
                    break;
                }
                if let Some((keep, len)) = ring.filter(|_| spun < SPINS) {
                    backs += 1;
                    spun += 1;
                    spot = len;
                    let lead = out.said[keep];
                    let mut kept = out.said[given.min(keep)..keep].to_vec();
                    if out.raw[..len].ends_with('\n') {
                        tried.push(lead);
                    } else {
                        tried.clear();
                        kept.extend(tok.encode("\n\n"));
                    }
                    let mut o = fresh();
                    o.mute = true;
                    kept.iter().for_each(|t| o.push(*t));
                    o.flush();
                    o.mute = false;
                    out = o;
                    ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", crate::leash::mended(&out.raw, false)).set("count", 0usize).set("think", false).set("redo", true));
                    let all = [ids, &kept].concat();
                    let from = d.prepare(&all)?;
                    let near = from.max(all.len().saturating_sub(CLOSE));
                    let lg = if near > from { d.read(&all[from..near], false, &mut |_| {}) } else { Ok(Vec::new()) };
                    let lg = lg.and_then(|_| d.read(&all[near..], true, &mut |_| {}));
                    let mut lg = match lg {
                        Err(e) if e == deepseek::STOPPED => {
                            cancelled = true;
                            break;
                        }
                        r => r?,
                    };
                    tried.iter().for_each(|t| lg[*t as usize] = -1e9);
                    w = writer(lg);
                    w.resume(&kept, 0, 0);
                    w.careful(if again { REAL } else { REAL / 4 });
                    if !out.thinking {
                        w.stop_at(&marks);
                    }
                    continue;
                }
                let turning = w.circle().filter(|_| !out.thinking && (out.call.is_none() || body_open));
                if !aside && !out.thinking && out.call.is_none() && out.calls.is_empty() && out.raw.ends_with(['.', ':', '!', '?', '\n']) {
                    let fixed = crate::leash::mended(&out.raw, false);
                    if out.raw.len() - fixed.len().min(out.raw.len()) > hidden {
                        hidden = out.raw.len() - fixed.len();
                        out.flush();
                        ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", fixed).set("count", 0usize).set("think", false).set("redo", true));
                    }
                }
                let code = (!out.thinking && !aside && w.building()).then(|| {
                    let text = match out.call.as_deref() {
                        Some(c) => crate::form::Form::body(c).filter(|b| b.kind.is_some()).map(|b| b.text).unwrap_or(""),
                        None => out.raw.rfind("```").and_then(|i| out.raw[i..].split_once('\n')).map(|x| x.1).unwrap_or(""),
                    };
                    crate::leash::script(text)
                });
                let turning = turning.filter(|_| out.call.is_some() || code.map(|c| c.is_empty() || crate::leash::laps(c)).unwrap_or(true));
                let climbs = code.and_then(crate::leash::ladder);
                if climbs.is_some() && renamed.len() >= RENAMES + out.raw.len() / 1000 {
                    rounds = 8;
                }
                let climbs = climbs.filter(|_| renamed.len() < RENAMES + out.raw.len() / 1000).map(|n| given + w.above(n));
                let twice = code.and_then(|script| {
                    match out.call.as_deref().and_then(crate::form::Form::target).zip(params.place.as_ref()) {
                        Some(((path, old), place)) => {
                            if beside.as_ref().map(|b| b.0 != path).unwrap_or(true) {
                                let p = tools::resolve(&tools::AgentCfg::new(place.clone()), path);
                                beside = Some((path.to_string(), std::fs::read_to_string(p).map(|t| crate::leash::around(&t, old)).unwrap_or_default()));
                            }
                            let own = beside.as_ref().map(|b| b.1.as_str()).unwrap_or("");
                            crate::leash::declared(&format!("{own}{script}"))
                        }
                        None => crate::leash::declared(script),
                    }
                }).filter(|_| renamed.len() < RENAMES);
                let outline = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && out.quiet && holes.iter().filter(|h| h.as_str() == "outline").count() < 2).and_then(|_| {
                    let marks: Vec<usize> = out.raw.match_indices("```").map(|m| m.0).collect();
                    let even = marks.len() % 2 == 0;
                    let a = marks[marks.len().checked_sub(if even { 2 } else { 1 })?];
                    let b = if even { marks[marks.len() - 1] } else { out.raw.len() };
                    if b - a >= request.0 || out.raw.len() - b > 60 {
                        return None;
                    }
                    let page = &out.raw[a + 3..b];
                    let left_out = crate::leash::unfinished(page).map(|u| u.2 == "hollow").unwrap_or(false) || crate::leash::elided(page).is_some() || crate::leash::lifeless(page).is_some() || !even && crate::leash::chatter(page);
                    if !left_out && !(!request.1 && crate::leash::foreign(page)) && !(even && crate::leash::balks(&out.raw).is_some()) {
                        return None;
                    }
                    let (a, again) = match out.raw[..a].find(crate::leash::FULL.trim_end()) {
                        Some(i) => (i, crate::leash::WHOLE),
                        None => (a, crate::leash::FULL),
                    };
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= a).copied()?;
                    let gap = if a == 0 || out.raw[..a].ends_with("\n\n") { "" } else { "\n\n" };
                    let tongue = page.lines().next().unwrap_or("").trim();
                    (keep >= given).then(|| (keep, format!("{}{gap}{}```{tongue}\n", &out.raw[len..a], again), "outline".to_string()))
                });
                let reopen = Some(()).filter(|_| outline.is_none() && !out.thinking && !aside && out.call.is_none() && !w.building() && out.quiet && holes.iter().filter(|h| h.as_str() == "reopen").count() < 3).and_then(|_| {
                    let marks: Vec<usize> = out.raw.match_indices("```").map(|m| m.0).collect();
                    if marks.len() < 2 || marks.len() % 2 == 1 {
                        return None;
                    }
                    let (a, b) = (marks[marks.len() - 2], marks[marks.len() - 1]);
                    let block = &out.raw[a..b];
                    if block.len() >= request.0 || out.raw.len() - b > 40 || !block.contains("</html>") {
                        return None;
                    }
                    crate::leash::balks(&out.raw)?;
                    let (at, text) = match block.rfind("</script") {
                        Some(i) => (a + block[..i].trim_end().len(), "\n\n// ".to_string()),
                        None => (a + block.rfind("</body")?, "<script".to_string()),
                    };
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (keep > given).then(|| (keep, format!("{}{text}", &out.raw[len..at]), "reopen".to_string()))
                });
                let brood = Some(()).filter(|_| outline.is_none() && reopen.is_none() && !out.thinking && !aside && out.call.is_none() && !w.building() && out.quiet).and_then(|_| {
                    let marks: Vec<usize> = out.raw.match_indices("```").map(|m| m.0).collect();
                    if marks.len() < 2 || marks.len() % 2 == 1 || marks[marks.len() - 1] - marks[marks.len() - 2] < 300 {
                        return None;
                    }
                    let from = marks[marks.len() - 1] + 3;
                    let (at, _) = crate::leash::slip(&out.raw[from..], false, false)?;
                    let block = &out.raw[marks[marks.len() - 2]..marks[marks.len() - 1]];
                    if !block.contains("</html>") && !holes.iter().any(|h| h == "balk") {
                        return None;
                    }
                    Some(from + at)
                });
                let aloud = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && !w.building() && out.raw.split_whitespace().count() >= 25).and_then(|_| crate::leash::meta(&out.raw));
                let flat = !out.thinking && !aside && out.call.is_none() && !w.building() && !w.filling() && out.quiet;
                let just = flat && {
                    let mut low = out.raw.len().saturating_sub(14);
                    while !out.raw.is_char_boundary(low) {
                        low += 1;
                    }
                    out.raw[low..].contains(['.', ';', '!', '?', '\n', '\u{2014}', '|', '`'])
                };
                let told = Some(()).filter(|_| just).and_then(|_| crate::leash::retread(&out.raw));
                let row = Some(()).filter(|_| just && told.is_none()).and_then(|_| crate::leash::rowed(&out.raw));
                let block = Some(()).filter(|_| just).and_then(|_| crate::leash::redrawn(&out.raw));
                let often = |name: &str| holes.iter().filter(|h| h.as_str() == name).count();
                let (told, over) = if often("retread") == 0 { (told, None) } else { (None, told) };
                let (row, last) = if often("row") == 0 { (row, None) } else { (None, row) };
                let close = |at: usize, dot: bool, next: &str, name: &str| -> Option<(usize, String, String)> {
                    let end = out.raw[..at].trim_end().len();
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= end).copied()?;
                    let line = &out.raw[out.raw[..end].rfind('\n').map(|i| i + 1).unwrap_or(0)..end];
                    let bold = if line.matches("**").count() % 2 == 1 { "**" } else { "" };
                    (keep > given).then(|| (keep, format!("{}{bold}{}{next}", &out.raw[len..end], if dot { "." } else { "" }), name.to_string()))
                };
                let retread = told.and_then(|(at, dot)| close(at, dot, "\n\n", "retread")).or_else(|| row.and_then(|at| close(at, false, "\n\n", "row")));
                let chain = Some(()).filter(|_| flat && often("chain") < 8).and_then(|_| {
                    let at = crate::leash::chained(&out.raw)?;
                    let end = out.raw[..at].trim_end().len();
                    let line = &out.raw[out.raw[..end].rfind('\n').map(|i| i + 1).unwrap_or(0)..end];
                    let shut = if line.trim_start().starts_with('|') {
                        " |"
                    } else if line.matches('(').count() > line.matches(')').count() {
                        ")."
                    } else {
                        "."
                    };
                    close(at, false, shut, "chain")
                });
                let ended = over.map(|o| o.0).or(last).or(block);
                let extra = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && out.quiet && outline.is_none() && reopen.is_none()).and_then(|_| crate::leash::padded(&out.raw));
                let same = brood.or(aloud).or(extra).or(ended);
                let loud = Some(()).filter(|_| far && !w.filling()).and_then(|_| crate::leash::guesses(&out.raw, false));
                let tries = often("onward") + often("retread");
                let lead = if tries > 0 && english { format!("\n\n{}", crate::leash::LEADS[tries % crate::leash::LEADS.len()]) } else { "\n\n".to_string() };
                let onward = same.or(loud).filter(|_| far && often("onward") < 14).and_then(|at| close(at, over.map(|o| o.1).unwrap_or(false), &lead, "onward"));
                let same = same.filter(|_| onward.is_none());
                let mutter = Some(()).filter(|_| same.is_none() && !out.thinking && !aside && out.call.is_none() && !w.building() && renamed.len() < RENAMES).and_then(|_| crate::leash::mutters(&out.raw).or_else(|| crate::leash::guesses(&out.raw, params.form.is_some() && !params.no_tools).filter(|_| out.quiet))).and_then(|at| {
                    let (keep, _) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (keep > given).then_some((keep, 0.0))
                });
                let balk = Some(()).filter(|_| same.is_none() && !out.thinking && !aside && out.call.is_none() && !w.building() && !w.filling()).and_then(|_| crate::leash::balks(&out.raw)).and_then(|from| {
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= from).copied()?;
                    let fixes = holes.iter().filter(|h| h.as_str() == "balk").count();
                    let rich = out.raw[..len].split_whitespace().count() >= 14;
                    if keep <= given {
                        return None;
                    }
                    let gap = if out.raw[..len].ends_with("\n\n") { "" } else { "\n\n" };
                    let fence = out.raw[..len].match_indices("```").map(|m| m.0).collect::<Vec<_>>();
                    let tongue = match fence[..] {
                        [.., a, _] if fence.len() % 2 == 0 => format!("```{}\n", out.raw[a + 3..].split('\n').next().unwrap_or("").trim()),
                        _ => String::new(),
                    };
                    Some((keep, if rich && fixes == 0 { format!("{gap}{}{tongue}", crate::leash::AGAIN) } else { String::new() }))
                });
                if let Some(len) = same {
                    if let Some((keep, _)) = out.spots.iter().rev().find(|s| s.1 <= len).copied() {
                        let kept = out.said[given.min(keep)..keep].to_vec();
                        let text = crate::leash::mended(out.raw[..len].trim_end(), true) + if over.map(|o| o.1).unwrap_or(false) { "." } else { "" };
                        let mut o = fresh();
                        o.mute = true;
                        kept.iter().for_each(|t| o.push(*t));
                        o.flush();
                        o.mute = false;
                        out = o;
                        ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", text).set("count", 0usize).set("think", false).set("redo", true));
                        d.prepare(&[ids, &kept].concat())?;
                        break;
                    }
                }
                let piece = out.call.as_deref().and_then(crate::form::Form::rewrites).zip(params.made.as_ref()).zip(params.place.as_ref()).and_then(|((path, made), place)| {
                    let p = tools::resolve(&tools::AgentCfg::new(place.clone()), path);
                    let big = std::fs::metadata(&p).map(|m| m.is_file() && m.len() >= PIECES).unwrap_or(false);
                    let own = made.contains(&p);
                    if !big || turned >= if own { 3 } else { 1 } {
                        return None;
                    }
                    let mut text = String::new();
                    let mut at = None;
                    for (i, t) in out.said.iter().enumerate().skip(given) {
                        text.push_str(&tok.decode(&[*t]));
                        if text.ends_with(" invoke name=\"") {
                            at = Some(i + 1);
                        }
                    }
                    at.map(|i| (i, if own { 1e9 } else { 3.0 }))
                });
                let leaf: Option<(String, usize)> = Some(()).filter(|_| !out.thinking && !aside && w.building()).and_then(|_| match out.call.as_deref() {
                    Some(c) => {
                        let b = crate::form::Form::body(c).filter(|b| b.whole)?;
                        let kind = b.kind?;
                        Some((format!("{kind}\n{}", b.text), kind.len() + 1))
                    }
                    None => Some((out.raw[out.raw.rfind("```")? + 3..].to_string(), 0)),
                });
                let place = |at: usize| -> Option<(usize, String)> {
                    let (page, skip) = leaf.as_ref()?;
                    if out.call.is_none() {
                        let at = out.raw.len() - page.len() + at;
                        let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                        return (keep > given).then(|| (keep, out.raw[len..at].to_string()));
                    }
                    let want = page.len() - at.max(*skip);
                    let (mut i, mut s) = (out.said.len(), String::new());
                    while s.len() < want {
                        if i <= given {
                            return None;
                        }
                        i = i.saturating_sub(8).max(given);
                        s = tok.decode(&out.said[i..]);
                    }
                    while i + 1 < out.said.len() {
                        let less = tok.decode(&out.said[i + 1..]);
                        if less.len() < want {
                            break;
                        }
                        i += 1;
                        s = less;
                    }
                    s.get(..s.len() - want).filter(|_| i > given).map(|r| (i, r.to_string()))
                };
                let hole = Some(()).filter(|_| !out.thinking && !aside && holes.len() < HOLES).and_then(|_| {
                    let text = match out.call.as_deref() {
                        Some(c) => crate::form::Form::body(c)?.text,
                        None => out.raw.rfind("```").and_then(|i| out.raw[i..].split_once('\n')).map(|x| x.1)?,
                    };
                    let tail = text.trim_end();
                    if !tail.ends_with("</script>") && !tail.ends_with("</script") {
                        return None;
                    }
                    let body = &tail[..tail.rfind("</script")?];
                    let (head, code) = body[body.rfind("<script")?..].split_once('>')?;
                    if ["src=", "importmap", "json"].iter().any(|k| head.contains(k)) {
                        return None;
                    }
                    let hollow = crate::leash::hollow(code) && holes.iter().filter(|h| h.as_str() == "hollow").count() < 3;
                    let name = if hollow { "hollow".to_string() } else { crate::leash::missing(code).filter(|n| !holes.contains(n))? };
                    let before = &body[..body.rfind("<script")?];
                    if ["function ", "const ", "let ", "var ", "class "].iter().any(|k| before.contains(&format!("{k}{name}"))) {
                        return None;
                    }
                    let mut at = out.said.len();
                    let mut last = String::new();
                    while at > given && !last.contains("</") {
                        at -= 1;
                        last = tok.decode(&out.said[at..]);
                        if last.len() > 60 {
                            return None;
                        }
                    }
                    let before = last.split("</").next().unwrap_or("").to_string();
                    let text = if hollow { format!("{before}\n\n// ---------- 1. ") } else { format!("{before}\nfunction {name}(") };
                    Some((at, text, name))
                }).or_else(|| {
                    let page = &leaf.as_ref().filter(|_| holes.len() < HOLES)?.0;
                    let (at, tag, id) = crate::leash::absent(page)?;
                    if holes.contains(&id) {
                        return None;
                    }
                    let (keep, rest) = place(at)?;
                    Some((keep, format!("{rest}<{tag} id=\"{id}\""), id))
                }).or_else(|| {
                    if out.thinking || aside || out.call.is_some() || holes.len() >= HOLES || holes.iter().filter(|h| h.as_str() == "hollow").count() >= 3 {
                        return None;
                    }
                    let marks: Vec<usize> = out.raw.match_indices("```").map(|m| m.0).collect();
                    let base = marks[if marks.len() % 2 == 1 { marks.len().checked_sub(1)? } else { marks.len().checked_sub(2)? }] + 3;
                    let (at, text, name) = crate::leash::unfinished(&out.raw[base..])?;
                    if name != "hollow" && holes.contains(&name) {
                        return None;
                    }
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= base + at).copied()?;
                    (keep > given).then(|| (keep, format!("{}{text}", &out.raw[len..base + at]), name))
                }).or_else(|| {
                    if out.thinking || aside || out.call.is_some() || holes.len() >= HOLES || holes.iter().filter(|h| h.as_str() == "cutoff").count() >= 2 {
                        return None;
                    }
                    let (at, text) = crate::leash::cutoff(&out.raw)?;
                    let (at, text) = if holes.iter().any(|h| h == "cutoff") { crate::leash::closers(&out.raw).unwrap_or((at, text)) } else { (at, text) };
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (keep > given).then(|| (keep, format!("{}{text}", &out.raw[len..at]), "cutoff".to_string()))
                }).or_else(|| {
                    let page = &leaf.as_ref().filter(|_| out.call.is_some() && holes.len() < HOLES)?.0;
                    let (at, text, name) = crate::leash::unfinished(page).filter(|u| !holes.contains(&u.2))?;
                    let (keep, rest) = place(at)?;
                    Some((keep, format!("{rest}{text}"), name))
                }).or_else(|| {
                    let page = &leaf.as_ref().filter(|_| holes.iter().filter(|h| h.as_str() == "lifeless").count() < 2)?.0;
                    if let Some((at, text)) = crate::leash::endless(page) {
                        let (keep, rest) = place(at)?;
                        return Some((keep, format!("{rest}{text}"), format!("list {keep}")));
                    }
                    let (keep, rest) = place(crate::leash::lifeless(page)?)?;
                    Some((keep, format!("{rest}<script"), "lifeless".to_string()))
                }).or_else(|| {
                    let page = &leaf.as_ref().filter(|_| holes.len() < HOLES)?.0;
                    let set = |at: usize, text: String, name: String| -> Option<(usize, String, String)> {
                        let (keep, rest) = place(at).filter(|_| !holes.contains(&name))?;
                        Some((keep, format!("{rest}{text}"), name))
                    };
                    crate::leash::unclosed(page).and_then(|at| set(at, "]".to_string(), format!("bracket {}", given + at)))
                        .or_else(|| crate::leash::commaless(page).and_then(|at| set(at, ",".to_string(), format!("comma {}", given + at))))
                        .or_else(|| crate::leash::short(page).and_then(|(at, text)| set(at, text, format!("round {}", given + at))))
                        .or_else(|| crate::leash::wrong_closer(page, page.split('\n').next().unwrap_or("").trim()).and_then(|(at, text)| set(at, text, format!("closer {}", given + at))))
                        .or_else(|| crate::leash::one_liner(page, page.split('\n').next().unwrap_or("").trim()).and_then(|(at, text)| set(at, text, format!("line {}", given + at))))
                        .or_else(|| crate::leash::slashed(page, page.split('\n').next().unwrap_or("").trim()).and_then(|(at, text)| set(at, text, format!("dollar {}", given + at))))
                        .or_else(|| crate::leash::flat_body(page, page.split('\n').next().unwrap_or("").trim()).and_then(|(at, text)| set(at, text, format!("indent {}", given + at))))
                        .or_else(|| crate::leash::listed_again(page).and_then(|(at, text)| set(at, text, format!("entry {}", given + at))))
                        .or_else(|| crate::leash::unmade(page).and_then(|(at, name)| set(at, format!("const {name} = "), format!("made {name}"))))
                        .or_else(|| crate::leash::keyed(page).and_then(|(at, text)| set(at, text, format!("key {}", given + at))))
                        .or_else(|| crate::leash::misnamed(page).and_then(|(at, right, wrong)| set(at, right, format!("name {wrong} at {at}"))))
                        .or_else(|| crate::leash::slanted(page).and_then(|(at, brace)| set(at, brace, format!("brace {}", given + at))))
                        .or_else(|| crate::leash::stalls(page).and_then(|(at, text, f)| set(at, text, format!("loop {f}"))))
                });
                let ends = code.map(|c| c.len()).filter(|n| *n != checked && code.map(|c| c.ends_with('\n') || c.trim_end_matches([' ', '\t']).ends_with('\n')).unwrap_or(false));
                let loose = match out.call.as_deref() {
                    Some(c) => crate::form::Form::body(c).and_then(|b| b.kind).map(|k| ["js", "jsx", "html", "vue", "svg"].contains(&k)).unwrap_or(false),
                    None => out.raw.rfind("```").and_then(|i| out.raw[i + 3..].split_once('\n')).map(|x| ["js", "javascript", "jsx", "node", "html", "vue", "svelte", ""].contains(&x.0.trim().to_lowercase().as_str())).unwrap_or(false),
                };
                let fault = ends.and_then(|n| {
                    checked = n;
                    let c = code?;
                    if !loose {
                        return None;
                    }
                    crate::leash::stray(&c[..c.rfind('\n')? + 1])
                }).map(|(n, name)| (given + w.above(n), name)).filter(|f| mended.iter().filter(|m| **m == f.0).count() < 2 && mended.len() < MENDS);
                let fault = fault.or_else(|| {
                    let page = &leaf.as_ref().filter(|_| mended.len() < MENDS)?.0;
                    let (keep, _) = place(crate::leash::botched(page, loose)?)?;
                    (mended.iter().filter(|m| **m == keep).count() < 2).then(|| (keep, "what this line needs".to_string()))
                });
                let redo_from = fault.as_ref().map(|f| f.0);
                let relist = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && !w.building() && renamed.len() < RENAMES).and_then(|_| {
                    let at = crate::leash::relisted(&out.raw)?;
                    let (keep, _) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (keep > given).then_some((keep, 0.0))
                });
                let retelling = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && w.building() && renamed.len() < RENAMES).and_then(|_| {
                    let base = out.raw.rfind("```")? + 3;
                    let at = base + crate::leash::restated(&out.raw[base..])?;
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (at - len < 12 && keep > given).then_some((keep, 0.0))
                });
                let stutter = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && renamed.len() < RENAMES).and_then(|_| w.stutter()).map(|at| {
                    let line = out.raw.rfind('\n').map(|i| i + 1).unwrap_or(0);
                    let before = stutters.iter().filter(|s| **s >= line).count();
                    stutters.push(out.raw.len());
                    let back = if before == 0 || w.building() { None } else if before == 1 { Some(crate::leash::sentence(&out.raw[..out.raw.len().saturating_sub(2).max(line)])) } else { Some(line) };
                    let spot = back.and_then(|b| out.spots.iter().rev().find(|s| s.1 <= b).copied()).filter(|s| s.0 > given && mended.iter().filter(|m| **m == s.0).count() < 2);
                    spot.map(|s| (s.0, -2.0)).unwrap_or((given + at, 0.0))
                });
                let mut shut = None;
                let doubled = Some(()).filter(|_| (w.styled() || out.call.is_none() && w.building()) && !out.thinking && !aside && renamed.len() < RENAMES + out.raw.len() / 1000).and_then(|_| {
                    let text = match out.call.as_deref() {
                        Some(c) => crate::form::Form::body(c)?.text,
                        None => out.raw.rfind("```").and_then(|i| out.raw[i..].split_once('\n')).filter(|x| x.1.contains("<style") || ["css", "scss", "less"].contains(&x.0.trim_start_matches('`').trim())).map(|x| x.1)?,
                    };
                    if out.call.is_none() {
                        let at = out.raw.len() - text.len() + crate::leash::recast(text)?;
                        let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                        if keep > given {
                            recasts += 1;
                            if recasts % 3 == 0 && text.contains("<style") {
                                shut = Some((keep, format!("{}</style>\n", &out.raw[len..at]), "style".to_string()));
                            }
                        }
                        return (keep > given).then_some((keep, 0.0));
                    }
                    crate::leash::restyled(text).then(|| (given + w.worded(), 0.0))
                }).or_else(|| {
                    let page = &leaf.as_ref().filter(|p| renamed.len() < RENAMES + p.0.len() / 1000)?.0;
                    let at = crate::leash::astray(page).or_else(|| crate::leash::elided(page)).or_else(|| crate::leash::echoed(page)).or_else(|| crate::leash::mumbles(page)).or_else(|| crate::leash::reset(page)).or_else(|| crate::leash::anew(page)).or_else(|| crate::leash::stale(page)).or_else(|| crate::leash::retitled(page)).or_else(|| crate::leash::twin(page)).or_else(|| crate::leash::cloned(page)).or_else(|| crate::leash::remade(page)).or_else(|| crate::leash::relived(page)).or_else(|| crate::leash::kin(page)).or_else(|| crate::leash::idle(page)).or_else(|| crate::leash::lazy(page)).or_else(|| crate::leash::fetched(page)).or_else(|| crate::leash::knotted(page, page.split('\n').next().unwrap_or("").trim())).or_else(|| crate::leash::again_block(page)).or_else(|| crate::leash::asked_again(page)).or_else(|| crate::leash::worn_line(page)).or_else(|| crate::leash::listed_word(page, page.split('\n').next().unwrap_or("").trim())).or_else(|| crate::leash::piped(page, page.split('\n').next().unwrap_or("").trim()))?;
                    let (keep, _) = place(at)?;
                    let near = renamed.iter().filter(|r| r.0 + 3 >= keep && r.0 <= keep + 3).count();
                    if near >= if page[at..].trim_start().starts_with(['}', ')', ']']) { 1 } else { 4 } {
                        return None;
                    }
                    (keep > given).then_some((keep, 0.0))
                });
                let loose = Some(()).filter(|_| !out.thinking && !aside && out.call.is_none() && params.form.is_some() && !params.no_tools && often("call") < 4).and_then(|_| {
                    let at = crate::leash::loose(&out.raw)?;
                    let (keep, len) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (keep >= given).then(|| (keep, format!("{}<{}", &out.raw[len..at], tokenizer::DSML), "call".to_string()))
                });
                let hole = loose.or(outline).or(shut).or(reopen).or(hole).or(chain).or(onward).or(retread).or_else(|| balk.as_ref().filter(|b| !b.1.is_empty()).map(|b| (b.0, b.1.clone(), "balk".to_string())));
                let balk = balk.filter(|b| b.1.is_empty() && renamed.len() < RENAMES).map(|b| (b.0, 0.0));
                let shard = Some(()).filter(|_| params.form.is_some() && !out.thinking && !aside && out.call.is_none() && !w.building() && renamed.len() < RENAMES).and_then(|_| {
                    let at = crate::leash::tagged(&out.raw).or_else(|| Some(()).filter(|_| params.no_tools).and_then(|_| crate::leash::loose(&out.raw)))?;
                    let (keep, _) = out.spots.iter().rev().find(|s| s.1 <= at).copied()?;
                    (keep > given).then_some((keep, 0.0))
                });
                let jump = shard.or(hole.as_ref().map(|h| (h.0, -1.0))).or(balk).or(mutter).or(redo_from.map(|at| (at, -2.0))).or(piece).or(stutter).or(relist).or(retelling).or(doubled).or(climbs.map(|at| (at, 0.0))).or_else(|| twice.map(|word| {
                    let (line, name) = w.named(word);
                    let used = renamed.iter().filter(|r| r.0 == given + name).count();
                    (given + if used < 3 { name } else { line }, 0.0)
                }));
                let jump = jump.filter(|j| out.call.is_some() || !w.building() || out.said.len().saturating_sub(j.0) < TOO_FAR);
                if let Some((keep, cost)) = jump {
                    let anew = cost < 0.0 && hole.as_ref().map(|h| h.2 == "outline" || h.2 == "call").unwrap_or(false);
                    if (keep > given || anew && keep == given) && keep < out.said.len() {
                        let again = out.said.len() - keep;
                        if cost < -1.5 {
                            mended.push(keep);
                        } else if let Some(h) = hole.as_ref().filter(|_| cost < 0.0) {
                            holes.push(h.2.clone());
                            if far && (h.2 == "onward" || h.2 == "retread") {
                                avoid = crate::leash::openings(&out.raw);
                            }
                        } else if cost > 0.0 {
                            turned += 1;
                        } else {
                            renamed.push((keep, out.said[keep]));
                        }
                        let kept = out.said[given..keep].to_vec();
                        let mut o = fresh();
                        o.mute = true;
                        kept.iter().for_each(|t| o.push(*t));
                        o.flush();
                        o.mute = false;
                        o.call_sent = o.call.as_ref().map(|c| c.len()).unwrap_or(0);
                        o.told = o.n;
                        o.again();
                        out = o;
                        if out.call.is_none() {
                            ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", crate::leash::mended(&out.raw, false)).set("count", 0usize).set("think", false).set("redo", true));
                        }
                        let all = [ids, &kept].concat();
                        let from = d.prepare(&all)?;
                        let mut lg = match d.read(&all[from..], true, &mut |_| {}) {
                            Err(e) if e == deepseek::STOPPED => {
                                cancelled = true;
                                break;
                            }
                            r => r?,
                        };
                        renamed.iter().filter(|r| r.0 == keep).for_each(|r| lg[r.1 as usize] = -1e9);
                        if cost > 0.0 {
                            (1..="write".len()).map(|i| tok.encode(&"write"[..i])).filter(|t| t.len() == 1).for_each(|t| lg[t[0] as usize] -= cost);
                        }
                        w = writer(lg);
                        w.resume(&kept, 0, 0);
                        if stutter.is_some() && cost <= 0.0 && cost != -1.0 {
                            w.steady(32);
                        } else if cost < -1.5 {
                            w.steady(again + again / 3 + 24);
                        } else if let Some(h) = hole.filter(|_| cost < 0.0) {
                            if h.2 == "call" {
                                let mut list = Vec::new();
                                tokenizer::encode_marked(tok, &h.1, &mut list);
                                w.fill(list);
                            } else {
                                w.fill(tok.encode(&h.1));
                            }
                            w.steady(if h.2 == "balk" || h.2 == "call" { 32 } else { 200 });
                        }
                        if !out.thinking {
                            w.stop_at(&marks);
                        }
                        continue;
                    }
                }
                if let Some(keep) = turning.filter(|_| body_open && !w.styled() && inner < BACKS).map(|at| given + at).filter(|k| *k > given && out.said.len() > *k && out.said.len() - k <= NEARBY) {
                    inner += 1;
                    let kept = out.said[given..keep].to_vec();
                    let mut o = fresh();
                    o.mute = true;
                    kept.iter().for_each(|t| o.push(*t));
                    o.mute = false;
                    o.call_sent = o.call.as_ref().map(|c| c.len()).unwrap_or(0);
                    o.told = o.n;
                    o.again();
                    out = o;
                    let all = [ids, &kept].concat();
                    let from = d.prepare(&all)?;
                    let lg = match d.read(&all[from..], true, &mut |_| {}) {
                        Err(e) if e == deepseek::STOPPED => {
                            cancelled = true;
                            break;
                        }
                        r => r?,
                    };
                    w = writer(lg);
                    w.resume(&kept, 0, REAL);
                    if !out.thinking {
                        w.stop_at(&marks);
                    }
                    continue;
                }
                let steer = turning.is_some() && (out.call.is_some() || w.styled() || backs >= most);
                if steer {
                    rounds += 1;
                    w.pass(rounds > 2);
                }
                let round = turning.filter(|_| !steer).and_then(|at| out.spots.iter().find(|s| s.0 >= given + at).copied()).filter(|s| s.0 < out.said.len()).map(|s| out.line_start(s, given));
                let circling = round.is_some();
                if rounds >= 8 && out.call.is_none() {
                    break;
                }
                if let Some((keep, len, own)) = round.map(|s| (s.0, s.1, false)).or_else(|| Some(()).filter(|_| backs < most).and_then(|_| out.doubt())).filter(|s| out.raw.len() - s.1 <= FAR) {
                    backs += 1;
                    turns += 1;
                    rounds += circling as usize;
                    let kept = out.said[given.min(keep)..keep].to_vec();
                    let name: String = out.raw[len..].trim_start().chars().enumerate().take_while(|(i, c)| c.is_ascii_alphanumeric() || matches!(c, '-' | '_') || *i == 0 && matches!(c, '.' | '#')).map(|c| c.1).collect();
                    let lead = out.said[keep];
                    let text = crate::leash::mended(&out.raw[..len], false);
                    let mut o = fresh();
                    o.mute = true;
                    kept.iter().for_each(|t| o.push(*t));
                    o.flush();
                    o.mute = false;
                    out = o;
                    w = writer(vec![0.0]);
                    w.resume(&kept, 0, 0);
                    let shut = w.closer().filter(|_| circling && rounds > 2);
                    ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", text).set("count", 0usize).set("think", false).set("redo", true));
                    let all = [ids, &kept].concat();
                    let from = d.prepare(&all)?;
                    let mut lg = match d.read(&all[from..], true, &mut |_| {}) {
                        Err(e) if e == deepseek::STOPPED => {
                            cancelled = true;
                            break;
                        }
                        r => r?,
                    };
                    if shut.is_some() {
                        rounds = 0;
                    } else if std::mem::replace(&mut cut, len) == len || circling && !name.starts_with(['.', '#']) || own {
                        lg[lead as usize] = -1e9;
                    }
                    w = writer(lg);
                    w.resume(&kept, if circling { 0 } else { 40 }, if circling && shut.is_none() { if name.starts_with(['.', '#']) { 10 } else { 48 } } else { 0 });
                    if own {
                        w.careful(REAL / 4);
                    }
                    if let Some(end) = shut {
                        tok.encode(end).first().into_iter().for_each(|k| w.force(*k));
                    }
                    if circling && shut.is_none() && name.len() > 1 && name.starts_with(['.', '#']) {
                        w.shun(&name);
                    }
                }
                if !out.thinking {
                    w.stop_at(&marks);
                }
            }
            for (i, at) in cuts {
                for (_, v) in out.calls.get_mut(i).map(|c| c.args.iter_mut()).into_iter().flatten().filter(|a| a.0 == "content") {
                    if v.is_char_boundary(at) && at < v.len() {
                        v.truncate(at);
                        v.truncate(v.trim_end().len());
                        v.push('\n');
                    }
                }
            }
            looks = w.looks;
            turns += spun.min(SPINS - 1);
        }
    }
    d.live.stop = Box::new(|| false);
    d.live.tiers.calm(false);
    let st = std::mem::take(&mut d.live.stats);
    let report = d.live.g.prof_report();
    let had = d.live.tiers.reads.load(Ordering::Relaxed) - had;
    drop(d);
    engine.save_usage();
    out.finish();
    let secs = first.elapsed().as_secs_f64();
    if !out.thinking && out.call.is_none() {
        tok.remember(&out.reasoning, &out.raw, &out.calls, &out.said);
    }
    if let Some(buf) = out.call.take() {
        out.calls.extend(parse_dsml(&buf));
    }
    let n = out.n;
    if let Some(r) = report {
        eprintln!("CARD over {} steps\n{r}", st.trips);
    }
    let all = (st.gpu + st.ram + st.ssd + st.fake).max(1) as f64 / 100.0;
    ipc::log("info", format!("DeepSeek: read {} of {} tokens in {:.1}s, wrote {n} in {secs:.1}s, experts {:.0}% graphics card {:.0}% memory {:.0}% disk {:.0}% stand-in, {:.0}% of the weight real, {} steps, {looks} second looks, {turns} times back, {:.0} of {:.0} ms a step waiting for the drive, {} slow steps, {had} experts loaded", ids.len() - reused, ids.len(), ttft_ms / 1000.0, st.gpu as f64 / all, st.ram as f64 / all, st.ssd as f64 / all, st.fake as f64 / all, 100.0 * st.held / st.seen.max(1.0), st.trips, 1e3 * st.wait / st.trips.max(1) as f64, 1e3 * secs / st.trips.max(1) as f64, st.gave_up));
    let old = if turbo && !params.summary { tok.decode(ids) } else { String::new() };
    let closed = {
        let whole = out.raw.trim_end();
        let from = whole.rfind('\n').map(|i| i + 1).unwrap_or(0);
        let line = whole[from..].trim();
        let known = from > 0 && line.len() >= 30 && line.len() < 300 && !line.contains("```") && old.contains(line) && !old.rsplit("<｜User｜>").next().unwrap_or("").contains(line);
        if known { whole[..from].trim_end().to_string() } else { out.raw.clone() }
    };
    if closed.len() < out.raw.trim_end().len() && out.calls.is_empty() {
        ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", crate::leash::mended(&closed, true)).set("count", 0usize).set("think", false).set("redo", true));
    }
    let text = if out.calls.is_empty() { crate::leash::mended(&closed, true) } else { out.raw };
    let text = if turbo && params.form.is_some() {
        let clean = crate::leash::untagged(&text);
        if clean != text {
            ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", clean.as_str()).set("count", 0usize).set("think", false).set("redo", true));
        }
        clean
    } else {
        text
    };
    Ok(Turn { text, reasoning: out.reasoning, calls: out.calls, n, cancelled, full: !cancelled && n >= max_tokens && max_tokens < params.max_tokens, prompt: ids.len(), reused, ttft_ms, secs })
}

fn deep_prime(deep: &Mutex<Deep>, ids: &[u32], stop: Box<dyn Fn() -> bool + Send>) -> Result<usize, String> {
    let mut d = deep.lock().unwrap_or_else(|e| e.into_inner());
    if d.has_base(ids) || stop() {
        return Ok(0);
    }
    d.live.stop = stop;
    let r = d.learn(ids);
    d.live.stop = Box::new(|| false);
    match r {
        Ok(n) => Ok(n),
        Err(e) if e == deepseek::STOPPED => Ok(0),
        Err(e) => Err(e),
    }
}

fn tidy_name(s: &str) -> Option<String> {
    let edge = |c: char| c.is_whitespace() || "\"'“”„‘’`*#_-".contains(c);
    let mut line = s.lines().map(str::trim).find(|l| !l.is_empty())?.trim_matches(edge);
    for p in ["name:", "title:", "chat name:", "chat title:"] {
        if line.is_char_boundary(p.len()) && line[..p.len()].eq_ignore_ascii_case(p) {
            line = line[p.len()..].trim_matches(edge);
        }
    }
    let line = line.trim_end_matches(['.', ':', ',', ';', '!']).split_whitespace().collect::<Vec<_>>();
    let name = line.join(" ");
    let low = name.to_lowercase();
    let odd = name.contains(['<', '{', '`', '|']) || ["okay", "the user", "i ", "i'", "sure", "here "].iter().any(|p| low.starts_with(p));
    (!odd && !line.is_empty() && line.len() <= 9 && name.chars().count() <= 64).then_some(name)
}

fn think_of_name(engine: &Engine, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, base_len: usize, stop: Box<dyn Fn() -> bool + Send>) -> Result<Option<String>, String> {
    let far = |c: char| matches!(c as u32, 0x3040..=0x30ff | 0x3400..=0x9fff | 0xac00..=0xd7af);
    let theirs = messages.iter().any(|m| m.role == "user" && m.content.chars().any(far));
    Ok(name_of(engine, messages, effort, tools, base_len, stop)?.filter(|n| theirs || !n.chars().any(far)))
}

fn name_of(engine: &Engine, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, base_len: usize, stop: Box<dyn Fn() -> bool + Send>) -> Result<Option<String>, String> {
    Ok(aside(engine, messages, effort, tools, base_len, stop, tools::NAME_ASK, 16)?.and_then(|t| tidy_name(&t)))
}

fn open_eyes(engine: &Engine, messages: &[ChatMessage], stop: &AtomicBool) {
    if !messages.iter().any(|m| crate::eyes::marked(&m.content)) {
        return;
    }
    let ways = crate::eyes::unsure();
    let Some(g) = engine.any.as_ref().filter(|_| !ways.is_empty()) else { return };
    let (tok, number, t) = (&engine.tok, "4717", Instant::now());
    let (lead, whole) = (tok.encode("The number in the picture is"), tok.encode(&format!("The number in the picture is {number}")));
    let same = lead.iter().zip(&whole).take_while(|(a, b)| a == b).count();
    let file = std::env::temp_dir().join(format!("lmx-eyes-{}.rgb", std::process::id()));
    let all = std::env::var("LMX_SEE").is_ok();
    let mut best = (f32::MIN, 0usize);
    for (i, way) in ways.iter().enumerate() {
        if t.elapsed().as_secs() > if all { 600 } else { 25 } {
            break;
        }
        crate::eyes::wear(way, false, false);
        let (rgb, w, h) = crate::sight::number_picture(number, i as u8 + 1);
        let Some(mark) = std::fs::write(&file, rgb).ok().and_then(|_| crate::eyes::add(&file, w, h).ok()) else { break };
        let ask = [ChatMessage::new("user", &format!("{mark}\nWhich number is in the picture? Answer only with the number."))];
        let Ok(mut ids) = tokenizer::chat_prompt_full(tok, &ask, Effort::Off, None, true) else { break };
        tokenizer::close_think(tok, &mut ids);
        ids.extend(&whole[..same]);
        let sure = match general::talk::weigh(g, &ids, &whole[same..], &|| stop.load(Ordering::Relaxed)) {
            Ok(Some(s)) => s,
            Ok(None) => break,
            Err(e) => {
                ipc::log("info", format!("vision check: {e}"));
                break;
            }
        };
        ipc::log("info", format!("vision check {}: {} is {:.0}% sure of the number", i + 1, way.way(), sure.exp() * 100.0));
        if sure > best.0 + if best.1 == 0 && i > 0 { 0.7 } else { 0.0 } {
            best = (sure, i);
        }
        if sure > -0.7 && !all {
            break;
        }
    }
    let _ = std::fs::remove_file(&file);
    crate::eyes::wear(&ways[best.1], !stop.load(Ordering::Relaxed), best.0 > f32::MIN && !stop.load(Ordering::Relaxed));
}

fn aside(engine: &Engine, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, base_len: usize, stop: Box<dyn Fn() -> bool + Send>, ask: &str, most: usize) -> Result<Option<String>, String> {
    let tok = &engine.tok;
    let before = tokenizer::chat_prompt_full(tok, messages, effort, tools, false)?.len();
    let mut asked = messages.to_vec();
    asked.push(ChatMessage::new("user", ask));
    let mut ids = tokenizer::chat_prompt_full(tok, &asked, effort, tools, true)?;
    tokenizer::close_think(tok, &mut ids);
    if before >= ids.len() || ids.len() + 2 * most > context_of(engine) {
        return Ok(None);
    }
    let ends: Vec<u32> = ["<|im_end|>", "<|endoftext|>", "<|return|>", "<|user|>", "<turn|>", "<｜User｜>"].iter().filter_map(|t| tok.special(t)).chain(Some(tok.eos)).collect();
    if let Some(g) = &engine.any {
        return general::talk::short(tok, g, &ids, most, &*stop);
    }
    let mut said = Vec::new();
    if let Some(d) = &engine.deep {
        let mut d = d.lock().unwrap_or_else(|e| e.into_inner());
        if stop() {
            return Ok(None);
        }
        d.live.stop = stop;
        let slow = d.live.plain();
        d.live.real(false);
        let mut from = 0;
        let r = (|| -> Result<(), String> {
            from = d.prepare(&ids)?;
            let mut lg = d.read(&ids[from..], true, &mut |_| {})?;
            while said.len() < most && !(d.live.stop)() {
                let t = model::argmax(&lg);
                if ends.contains(&t) {
                    break;
                }
                said.push(t);
                lg = d.live.step(&[t], true)?;
            }
            Ok(())
        })();
        let stopped = (d.live.stop)();
        d.live.stop = Box::new(|| false);
        if slow {
            let _ = d.prepare(&ids[..(from + 1).min(ids.len())]);
            d.live.real(true);
        }
        r?;
        if stopped {
            return Ok(None);
        }
    } else {
        let mut g = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
        let Some(st) = g.as_mut() else { return Ok(None) };
        let mut from = st.prepare(&ids)?;
        let chunk = st.model.prefill_chunk();
        let base = if base_len > from && base_len < before && !st.has_base(&ids[..base_len]) { base_len } else { from };
        for (to, whole) in [(base, false), (before.max(base), true)] {
            for ch in ids[from..to].chunks(chunk) {
                if stop() {
                    return Ok(None);
                }
                st.feed(ch, false, PREFILL_SWAPS_PER_TOKEN * ch.len())?;
            }
            if whole {
                st.mark()?;
            } else if to > from {
                st.mark_base()?;
            }
            from = to;
        }
        let mut lg = None;
        for ch in ids[from..].chunks(chunk) {
            lg = st.feed(ch, true, 3)?;
        }
        while let Some(t) = lg.as_ref().map(|l| model::argmax(l)).filter(|t| said.len() < most && !ends.contains(t)) {
            said.push(t);
            lg = st.feed(&[t], true, 3)?;
        }
    }
    Ok(Some(tok.decode(&said)))
}

fn name_chat(engine: &Engine, id: &str, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, base_len: usize, stop: Box<dyn Fn() -> bool + Send>) {
    match think_of_name(engine, messages, effort, tools, base_len, stop) {
        Ok(Some(name)) => ipc::send(&Json::obj().set("type", "title").set("id", id).set("text", name)),
        Ok(None) => {}
        Err(e) if e == deepseek::STOPPED => {}
        Err(e) => ipc::log("info", format!("the chat got no name: {e}")),
    }
}

fn idle_stop() -> Box<dyn Fn() -> bool + Send> {
    PRIME_STOP.store(false, Ordering::SeqCst);
    Box::new(|| PRIME_STOP.load(Ordering::Relaxed))
}

fn stop_with(cancel: &Arc<AtomicBool>) -> Box<dyn Fn() -> bool + Send> {
    let c = Arc::clone(cancel);
    Box::new(move || c.load(Ordering::Relaxed))
}

fn weary(lg: &[f32], heard: &[bool]) -> Vec<f32> {
    lg.iter().enumerate().map(|(i, x)| if !heard.get(i).copied().unwrap_or(false) { *x } else if *x > 0.0 { x / 1.05 } else { x * 1.05 }).collect()
}

fn redo(id: &str) {
    ipc::send(&Json::obj().set("type", "tokens").set("id", id).set("text", "").set("count", 0usize).set("think", false).set("redo", true));
}

fn fitted(engine: &Engine, params: &GenParams) -> GenParams {
    let mut p = params.clone();
    if let Some((t, k, top)) = engine.taste {
        if p.temp >= 0.5 {
            p.temp = t.unwrap_or(p.temp).min(1.2);
            p.top_k = k.unwrap_or(p.top_k);
            p.top_p = top.unwrap_or(p.top_p).min(0.98);
        }
    }
    p
}

static USERS: AtomicUsize = AtomicUsize::new(0);
static LINE: AtomicUsize = AtomicUsize::new(0);
static TAKEN: AtomicUsize = AtomicUsize::new(0);

pub fn took_turn() {
    TAKEN.fetch_add(1, Ordering::Relaxed);
}

pub fn gives_way(params: &GenParams, since: &Instant) -> bool {
    params.yields && (USERS.load(Ordering::Relaxed) > 0 || LINE.load(Ordering::Relaxed) > 1 && since.elapsed().as_secs() >= 20)
}

pub fn step_aside(cancel: &AtomicBool) {
    let goal = TAKEN.load(Ordering::Relaxed) + LINE.load(Ordering::Relaxed).saturating_sub(1);
    let t = Instant::now();
    loop {
        std::thread::sleep(std::time::Duration::from_millis(5));
        let others = TAKEN.load(Ordering::Relaxed) < goal && LINE.load(Ordering::Relaxed) > 1 && t.elapsed().as_secs() < 60;
        if cancel.load(Ordering::Relaxed) || USERS.load(Ordering::Relaxed) == 0 && !others {
            return;
        }
    }
}

struct Here;

impl Here {
    fn new() -> Here {
        USERS.fetch_add(1, Ordering::Relaxed);
        Here
    }
}

impl Drop for Here {
    fn drop(&mut self) {
        USERS.fetch_sub(1, Ordering::Relaxed);
    }
}

struct First(bool);

impl First {
    fn turn(yields: bool, cancel: &AtomicBool) -> First {
        if yields {
            while USERS.load(Ordering::Relaxed) > 0 && !cancel.load(Ordering::Relaxed) {
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        } else {
            USERS.fetch_add(1, Ordering::Relaxed);
        }
        LINE.fetch_add(1, Ordering::Relaxed);
        First(!yields)
    }
}

impl Drop for First {
    fn drop(&mut self) {
        LINE.fetch_sub(1, Ordering::Relaxed);
        if self.0 {
            USERS.fetch_sub(1, Ordering::Relaxed);
        }
    }
}

fn run_turn(engine: &Engine, id: &str, ids: &[u32], params: &GenParams, cancel: &Arc<AtomicBool>, base_len: usize) -> Result<Turn, String> {
    let _first = First::turn(params.yields, cancel);
    if let Some(d) = &engine.deep {
        if ids.iter().any(|i| *i >= crate::eyes::FIRST) {
            return Err("This model cannot see pictures. Pick a model with the eye icon.".into());
        }
        return deep_turn(engine, d, id, ids, params, cancel, base_len);
    }
    if let Some(g) = &engine.any {
        let limit = context_of(engine);
        let names = if params.tools { general::talk::tool_names(&tools::schema(true)) } else { Vec::new() };
        let p = fitted(engine, params);
        return general::talk::turn(&engine.tok, g, id, ids, &p, cancel, base_len, (least(limit, params), spare(limit, params)), &names);
    }
    let mut leads = Vec::new();
    loop {
        match turn_once(engine, id, ids, params, cancel, base_len, &leads)? {
            Ok(t) => return Ok(t),
            Err(lead) => {
                redo(id);
                leads.push(lead);
            }
        }
    }
}

fn turn_once(engine: &Engine, id: &str, ids: &[u32], params: &GenParams, cancel: &Arc<AtomicBool>, base_len: usize, leads: &[u32]) -> Result<Result<Turn, u32>, String> {
    let own;
    let params = if engine.tok.lfm_tools {
        own = GenParams { temp: 0.2, top_k: 80, top_p: 1.0, ..params.clone() };
        &own
    } else {
        params
    };
    let tok = &engine.tok;
    let cpu = engine.model.as_deref().ok_or("no model is loaded")?;
    let start = Instant::now();
    let mut gpu_guard = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
    took_turn();
    let mut max_tokens = params.max_tokens;
    if let Some(limit) = gpu_guard.as_ref().map(|st| st.model.max_t) {
        let keep = spare(limit, params);
        if ids.len() + least(limit, params) + keep > limit {
            return if params.fold { Ok(Ok(filled(id, ids.len()))) } else { Err(too_long(ids.len(), limit)) };
        }
        max_tokens = max_tokens.min(limit - ids.len() - 8 - keep);
    }
    let mut s = cpu.session();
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
    let hold = tok.reply_at(ids).filter(|h| *h > split && ids.len() - h <= chunk).unwrap_or(end);
    let near = reused > 0 && hold - reused <= 300;
    let save = |g: &mut Option<GpuState>| {
        if let Some(Err(e)) = g.as_mut().map(|st| st.mark()) {
            ipc::log("error", format!("GPU snapshot failed: {e}"));
        }
    };
    if near {
        save(&mut gpu_guard);
    }
    if gpu_guard.is_none() {
        crate::eyes::lay(ids);
        crate::eyes::look(&ids[reused..])?;
    }
    let mut done = reused;
    let long = ids.len() - reused > 32;
    for (a, b) in [(reused, split), (split, hold)] {
        for ch in ids[a..b].chunks(chunk) {
            if long {
                ipc::send(&Json::obj().set("type", "gen_progress").set("id", id).set("read", done).set("total", ids.len()));
            }
            done += ch.len();
            if cancel.load(Ordering::Relaxed) {
                cancelled = true;
                break;
            }
            run(&mut gpu_guard, cpu, &mut s, ch, false, PREFILL_SWAPS_PER_TOKEN * ch.len());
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
        if !near {
            save(&mut gpu_guard);
        }
        logits = run(&mut gpu_guard, cpu, &mut s, &ids[hold..], true, 3);
    }
    let ttft_ms = start.elapsed().as_secs_f64() * 1000.0;
    let stops: Vec<u32> = ["<|im_end|>", "<|endoftext|>", "<|return|>", "<|call|>", "<|user|>", "<|observation|>", "<turn|>"].iter().filter_map(|t| tok.special(t)).chain(Some(tok.eos)).collect();
    let mut rng = seed(&start);
    let first = Instant::now();
    let mut out = Out::new(id, tok, params, ids);
    if !out.thinking {
        out.said.extend(out.think_end);
    }
    let has_df = gpu_guard.as_ref().map(|st| st.model.drafter.is_some()).unwrap_or(false);
    let (mut ema, mut cool) = (3.0f32, if has_df { 3usize } else { 0 });
    let mut rest = 8usize;
    let (mut rate_s, mut rate_p, mut tries) = (0f64, 0f64, 0usize);
    if let Some(st) = gpu_guard.as_mut() {
        st.model.writing = true;
        st.trail = None;
        st.stop = Some(Arc::clone(cancel));
    }
    let mut bans: Vec<u32> = Vec::new();
    if out.quiet {
        bans.extend(out.think_start);
    }
    if params.no_tools {
        bans.extend(tok.special("<tool_call>"));
        bans.extend(tok.special("<|tool_call_start|>"));
    }
    let early: Vec<u32> = bans.iter().chain(leads).copied().collect();
    let pick = |lg: &[f32], rng: &mut u64, first: bool| -> u32 {
        if first && !leads.is_empty() {
            return model::sample_but(lg, &early, params.temp, params.top_k, params.top_p, rng);
        }
        if bans.iter().all(|&b| b as usize >= lg.len()) {
            return model::sample(lg, params.temp, params.top_k, params.top_p, rng);
        }
        model::sample_but(lg, &bans, params.temp, params.top_k, params.top_p, rng)
    };
    let has_df = has_df && !params.no_tools;
    let think_limit = params.think_limit;
    let think_cut = if out.harmony.is_none() && think_limit > 0 { out.think_end } else { None };
    let mut heard: Vec<bool> = Vec::new();
    if tok.lfm_tools {
        heard.resize(tok.vocab_size(), false);
        ids.iter().for_each(|t| heard[*t as usize] = true);
        logits = logits.map(|l| weary(&l, &heard));
    }
    let mut next = logits.as_ref().map(|lg| pick(lg, &mut rng, true));
    let forced = params.must_call && !params.act_first && !out.thinking;
    let watch = leads.len() < 3 && !params.summary && !params.act_first && !forced && !about_users(tok, ids);
    let mut strayed = None;
    if let (true, true, Some(tc)) = (params.act_first || forced, next.is_some(), out.tc.0) {
        let mut lead = vec![tc];
        if !out.lfm {
            lead.extend(tok.encode(if forced { "\n<function=" } else { "\n<function=computer>\n<parameter=action>\n" }));
        }
        let end = lead.pop();
        if !lead.is_empty() {
            for &t in &lead {
                out.push(t);
            }
            run(&mut gpu_guard, cpu, &mut s, &lead, false, 3);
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
    let mut since = Instant::now();
    'gen: while !cancelled && out.n < max_tokens {
        if watch && out.strays(params.plain) {
            break;
        }
        if let (Some(t), true) = (next, gives_way(params, &since)) {
            if let Some(mut all) = gpu_guard.as_ref().and_then(|st| st.live.as_ref()).map(|l| l.1.clone()) {
                let rest = |g: &mut Option<GpuState>, on: bool| {
                    if let Some(st) = g.as_mut() {
                        st.model.writing = on;
                        st.trail = None;
                        st.stop = on.then(|| Arc::clone(cancel));
                    }
                };
                rest(&mut gpu_guard, false);
                drop(gpu_guard);
                step_aside(cancel);
                gpu_guard = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
                let had = all.len();
                all.push(t);
                let from = match gpu_guard.as_mut() {
                    Some(st) => st.prepare(&all)?,
                    None => return Err("The model was turned off.".into()),
                };
                for ch in all[from..had].chunks(chunk) {
                    run(&mut gpu_guard, cpu, &mut s, ch, false, PREFILL_SWAPS_PER_TOKEN * ch.len());
                }
                rest(&mut gpu_guard, true);
                since = Instant::now();
            }
        }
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
        if left == 0 || crate::plan::full() {
            break;
        }
        if let Some(st) = gpu_guard.as_mut() {
            st.tread();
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
            let st = gpu_guard.as_mut().unwrap();
            let k = left.min(7);
            let ts = Instant::now();
            match st.spec(t, k, params, &mut rng) {
                Ok((acc, nt)) => {
                    let dt = ts.elapsed().as_secs_f64();
                    ema = 0.7 * ema + 0.3 * acc.len() as f32;
                    let r = (acc.len() + 1) as f64 / dt.max(1e-6);
                    rate_s = if tries == 0 { 0.5 * r + 0.6 * rate_p } else { 0.8 * rate_s + 0.2 * r };
                    tries += 1;
                    if tries >= 3 && rate_p > 0.0 && rate_s < rate_p {
                        cool = rest;
                        rest = (rest * 2).min(96);
                        tries = 0;
                    } else if tries >= 6 {
                        rest = 8;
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
        let mut lg = run(&mut gpu_guard, cpu, &mut s, &[t], true, 3);
        if !heard.is_empty() {
            heard[t as usize] = true;
            lg = lg.map(|l| weary(&l, &heard));
        }
        let dt = ts.elapsed().as_secs_f64();
        rate_p = if rate_p == 0.0 { 1.0 / dt.max(1e-6) } else { 0.8 * rate_p + 0.2 / dt.max(1e-6) };
        next = lg.as_ref().map(|lg| pick(lg, &mut rng, out.raw.trim().is_empty()));
        if cool > 0 {
            cool -= 1;
            if cool == 0 {
                ema = ema.max(1.5);
            }
        }
    }
    cancelled |= cancel.load(Ordering::Relaxed);
    if watch && !cancelled && out.strays(params.plain) {
        strayed = out.lead();
    }
    if let Some(st) = gpu_guard.as_mut() {
        st.model.writing = false;
        st.trail = None;
        st.stop = None;
        if let Some(r) = st.model.g.prof_report() {
            ipc::log("info", r);
        }
    }
    drop(gpu_guard);
    if let Some(lead) = strayed {
        return Ok(Err(lead));
    }
    engine.save_usage();
    out.flush();
    out.calls.iter_mut().for_each(tools::own_names);
    if tok.style == tokenizer::ChatStyle::Qwen4 && !out.thinking && out.call.is_none() {
        tok.remember(&out.reasoning, &out.raw, &out.calls, &out.said);
    }
    if let Some(buf) = out.call.take() {
        if out.lfm {
            out.calls.extend(parse_lfm_calls(&buf));
        } else if let Some(c) = parse_call(&buf) {
            out.calls.push(c);
        }
        out.calls.iter_mut().for_each(tools::own_names);
    }
    let n = out.n;
    Ok(Ok(Turn { text: out.raw, reasoning: out.reasoning, calls: out.calls, n, cancelled, full: !cancelled && n >= max_tokens && max_tokens < params.max_tokens, prompt: ids.len(), reused, ttft_ms, secs: first.elapsed().as_secs_f64() }))
}

fn parts(tok: &tokenizer::Tokenizer, messages: &[ChatMessage], tools: Option<&str>, wrote: usize) -> Json {
    let size = |s: &str| if s.is_empty() { 0 } else { tok.encode(s).len() };
    let (mut system, mut calls, mut chat) = (0, 0, wrote);
    for m in messages {
        let n = size(&m.content) + size(&m.reasoning);
        match m.role.as_str() {
            "system" => system += n,
            "tool" => calls += n,
            _ => chat += n,
        }
        calls += m.tool_calls.iter().map(|c| size(&c.name) + c.args.iter().map(|a| size(&a.0) + size(&a.1)).sum::<usize>()).sum::<usize>();
    }
    Json::obj().set("system", system).set("tools", tools.map(size).unwrap_or(0)).set("calls", calls).set("chat", chat)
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

fn tool_base(engine: &Engine, effort: Effort, video: bool) -> Result<Vec<u32>, String> {
    let mut base = vec![ChatMessage::new("system", tools::STATIC_PROMPT)];
    if video {
        base.push(ChatMessage::new("system", tools::VIDEO_SKILL));
    }
    tokenizer::chat_prompt_full(&engine.tok, &base, effort, Some(&tools::schema(video)), false)
}

fn plain_note(engine: &Engine, effort: Effort, plain: bool) -> String {
    let more = if engine.any.is_some() && (plain || effort != Effort::Off) { tools::PAGE } else { "" };
    format!("{}{more}", bare_note(engine, effort, plain))
}

fn bare_note(engine: &Engine, effort: Effort, plain: bool) -> String {
    match (&engine.deep, effort) {
        (None, Effort::Off) if engine.tok.style != tokenizer::ChatStyle::Qwen4 => format!("{} {}", tools::DIRECT, if plain { tools::PLAIN } else { "" }).trim_end().to_string(),
        (None, _) => tools::PLAIN.to_string(),
        (Some(_), _) => String::new(),
    }
}

fn little(engine: &Engine) -> bool {
    engine.any.as_ref().is_some_and(|g| g.lock().unwrap_or_else(|e| e.into_inner()).tiny())
}

fn any_base(engine: &Engine, effort: Effort, video: bool, plain: bool) -> Vec<u32> {
    let mut fixed = Vec::new();
    if plain {
        fixed.push(ChatMessage::new("system", &plain_note(engine, effort, true)));
        if !little(engine) {
            fixed.push(ChatMessage::new("system", tools::STYLE));
        }
        return general::talk::start_of(&engine.tok, &fixed, effort, None);
    }
    fixed.push(ChatMessage::new("system", tools::STATIC_PROMPT));
    if video {
        fixed.push(ChatMessage::new("system", tools::VIDEO_SKILL));
    }
    general::talk::start_of(&engine.tok, &fixed, effort, Some(&tools::schema(video)))
}

fn plain_base(engine: &Engine, effort: Effort) -> Vec<u32> {
    tokenizer::chat_prompt_full(&engine.tok, &[ChatMessage::new("system", &plain_note(engine, effort, true))], effort, None, false).unwrap_or_default()
}

pub fn make_starts(engine: &Engine, out: &Path) -> Result<(), String> {
    let mut d = engine.deep.as_ref().ok_or("this is only for DeepSeek")?.lock().unwrap_or_else(|p| p.into_inner());
    while d.live.warm(64)? > 0 {}
    let mut list = Vec::new();
    for (effort, plain) in [(Effort::Off, false), (Effort::High, false), (Effort::Off, true), (Effort::High, true)] {
        let ids = if plain { plain_base(engine, effort) } else { tool_base(engine, effort, false)? };
        d.live.reset();
        d.live.careful = true;
        let r = d.read(&ids, false, &mut |n| eprintln!("{n} of {}", ids.len()));
        d.live.careful = false;
        r?;
        list.push(d.snap()?);
    }
    deepseek::write_starts(&list, out)
}

pub fn has_tool_base(engine: &Engine, effort: Effort, video: bool) -> bool {
    let Some(d) = &engine.deep else { return true };
    tool_base(engine, effort, video).map(|ids| d.lock().unwrap_or_else(|p| p.into_inner()).has_base(&ids)).unwrap_or(true)
}

pub fn prime(engine: &Engine, effort: Effort, video: bool, plain: bool) -> Result<bool, String> {
    let ids = match (&engine.any, plain) {
        (Some(_), _) => any_base(engine, effort, video, plain),
        (None, true) => return Ok(false),
        (None, false) => tool_base(engine, effort, video)?,
    };
    if ids.is_empty() {
        return Ok(false);
    }
    PRIME_STOP.store(false, Ordering::Relaxed);
    if let Some(g) = &engine.any {
        return general::talk::prime(g, &ids, &|| PRIME_STOP.load(Ordering::Relaxed));
    }
    if let Some(d) = &engine.deep {
        return deep_prime(d, &ids, Box::new(|| PRIME_STOP.load(Ordering::Relaxed))).map(|n| n > 0);
    }
    let mut g = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
    let Some(st) = g.as_mut() else { return Ok(false) };
    if st.has_base(&ids) || PRIME_STOP.load(Ordering::Relaxed) {
        return Ok(false);
    }
    let (file, key) = st.start_file(&engine.usage_path, &ids);
    if file.is_file() {
        match st.open_start(&file, key, &ids) {
            Ok(()) => return Ok(true),
            Err(e) => ipc::log("info", format!("saved start not used: {e}")),
        }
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
    if let Err(e) = st.save_start(&file, key) {
        ipc::log("info", format!("start not saved: {e}"));
    }
    Ok(true)
}

pub fn settle(engine: &Engine) {
    if engine.deep.is_some() || engine.any.is_some() {
        return;
    }
    while WARMING.load(Ordering::Relaxed) {
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    let t0 = Instant::now();
    let (mut total, mut begun) = (0, false);
    while !PRIME_STOP.load(Ordering::Relaxed) {
        let mut g = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
        let Some(st) = g.as_mut() else { return };
        if !begun && !st.model.settle_begin() {
            return;
        }
        begun = true;
        let n = st.model.settle_step(8).unwrap_or(0);
        total += n;
        drop(g);
        if n == 0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(4));
    }
    ipc::log("info", format!("moved {total} experts to match earlier answers in {:.1}s", t0.elapsed().as_secs_f64()));
}

pub fn generate(engine: Arc<Engine>, id: String, mut messages: Vec<ChatMessage>, mut params: GenParams, cancel: Arc<AtomicBool>) {
    let _perf = crate::os::perf_hold();
    let mut here = (!params.yields).then(Here::new);
    open_eyes(&engine, &messages, &cancel);
    let noted = engine.deep.is_none() && (params.plain || params.effort == Effort::Off && engine.tok.style != tokenizer::ChatStyle::Qwen4);
    if noted {
        messages.insert(0, ChatMessage::new("system", &plain_note(&engine, params.effort, params.plain)));
    }
    let styled = engine.deep.is_none() && !little(&engine);
    if styled {
        messages.insert(noted as usize, ChatMessage::new("system", tools::STYLE));
    }
    let mut ids = match tokenizer::chat_prompt(&engine.tok, &messages, params.effort) {
        Ok(ids) => ids,
        Err(e) => {
            ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e));
            return;
        }
    };
    if params.summary {
        tokenizer::close_think(&engine.tok, &mut ids);
        params.effort = Effort::Off;
    }
    let base = if engine.any.is_some() { general::talk::start_of(&engine.tok, &messages[..noted as usize + styled as usize], params.effort, None) } else if noted { plain_base(&engine, params.effort) } else { Vec::new() };
    let base_len = if ids.starts_with(&base) { base.len() } else { 0 };
    let late = engine.deep.is_some() || engine.any.is_some();
    if params.name && !late {
        name_chat(&engine, &id, &messages, params.effort, None, base_len, stop_with(&cancel));
    }
    match run_turn(&engine, &id, &ids, &params, &cancel, base_len) {
        Ok(t) => {
            ipc::send(&Json::obj().set("type", "done").set("id", &id).set("cancelled", t.cancelled).set("stats", done_json(&t, t.n, t.secs, t.ttft_ms).set("parts", parts(&engine.tok, &messages, None, t.n))));
            drop(here.take());
            if params.name && late && !t.cancelled {
                messages.push(ChatMessage::new("assistant", t.text.trim()));
                name_chat(&engine, &id, &messages, params.effort, None, 0, idle_stop());
            }
        }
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
    for (i, (k, v)) in c.args.iter().enumerate().filter(|(_, (k, _))| k != "brief") {
        // The first of two same-named arguments counts, as in tools::arg. The app would read the last one, which nobody approved.
        if c.args[..i].iter().all(|a| a.0 != *k) {
            j.push(k, v.as_str());
        }
    }
    j
}

fn run_tool(id: &str, cid: &str, room: usize, call: &tokenizer::ToolCall, cfg: &tools::AgentCfg, always: &mut std::collections::HashSet<String>, rx: &std::sync::mpsc::Receiver<AgentMsg>, cancel: &AtomicBool, focus: &str) -> tools::ToolOut {
    let base = || Json::obj().set("id", id).set("call", cid).set("name", call.name.as_str()).set("kind", tools::kind(&call.name)).set("label", tools::label(&call.name)).set("args", args_json(call));
    ipc::send(&base().set("type", "tool_call"));
    let risk = if call.name == "computer" { crate::desktop::risk(call) } else { None };
    let must = match &risk {
        // One approval covers one action. It is only kept when that action could not run yet, see below.
        Some(r) => !always.remove(r),
        None => tools::needs_approval(call, cfg) && (tools::uploads(call) || !always.contains(&call.name)),
    };
    let held = (must && risk.is_some()).then(crate::desktop::hold);
    if must {
        ipc::send(&base().set("type", "tool_ask").set("preview", risk.clone().unwrap_or_else(|| tools::preview(call, cfg))));
        match wait_for(rx, cid, cancel) {
            Some(AgentMsg::Decision { allow: true, always: a, .. }) => {
                if a && risk.is_none() {
                    always.insert(call.name.clone());
                }
            }
            _ => {
                let o = tools::ToolOut::denied(tools::label(&call.name));
                ipc::send(&Json::obj().set("type", "tool_result").set("id", id).set("call", cid).set("ok", false).set("denied", true).set("title", o.title.as_str()).set("detail", "").set("model", o.model.as_str()));
                return o;
            }
        }
    }
    ipc::send(&Json::obj().set("type", "tool_start").set("id", id).set("call", cid));
    let t0 = Instant::now();
    let mut seen = String::new();
    let out = if let Some(e) = held.and_then(|h| crate::desktop::back(&h, call).err()) {
        always.extend(risk);
        tools::ToolOut::err("Computer action not done", e)
    } else if call.name == "computer" {
        crate::desktop::tool(call, risk.as_deref())
    } else if call.name == "ask" || call.name == "ask_user" {
        ipc::send(&base().set("type", "tool_question").set("question", tools::arg(call, "question").unwrap_or("")));
        match wait_for(rx, cid, cancel) {
            Some(AgentMsg::Answer { text, .. }) => tools::ToolOut { ok: true, model: format!("The user answered: {text}"), title: "You answered".into(), detail: text, path: None, added: 0, removed: 0 },
            _ => tools::ToolOut::err("No answer", "The user did not answer."),
        }
    } else if tools::is_delegated(call) {
        let doc_path = if call.name == "browser" { None } else { tools::arg(call, "path").map(|p| tools::resolve(cfg, p).display().to_string()) };
        ipc::send(&base().set("type", "tool_exec").set("workspace", cfg.workspace.display().to_string()).set("resolved", doc_path.as_deref()).set("focus", focus).set("room", cfg.room.saturating_sub(400).max(2000)));
        let slow = tools::arg(call, "action").map(|a| a.trim().eq_ignore_ascii_case("download")).unwrap_or(false);
        let limit = if call.name == "video" { 1500 } else if slow { 200 } else { 75 };
        match wait_until(rx, cid, cancel, Some(Instant::now() + std::time::Duration::from_secs(limit))) {
            Some(AgentMsg::Output { ok, text, title, model, path, added, removed, shots, .. }) => {
                seen = shots;
                let title = title.unwrap_or_else(|| match tools::arg(call, "action").unwrap_or(call.name.as_str()) {
                    "search" | "web_search" => format!("Searched the web for “{}”", tools::arg(call, "query").unwrap_or("")),
                    _ => format!("Opened {}", tools::arg(call, "url").unwrap_or("")),
                });
                let model_text = if text.chars().count() > 6_000 { format!("{}…", &text[..text.char_indices().nth(6_000).map(|x| x.0).unwrap_or(text.len())]) } else { text.clone() };
                let model_text = model.unwrap_or(model_text);
                tools::ToolOut { ok, model: if ok { model_text } else { format!("Error: {text}") }, title, detail: text, path, added, removed }
            }
            _ if cancel.load(Ordering::Relaxed) => tools::ToolOut::err("Stopped", "The action was stopped."),
            _ => tools::ToolOut::err("No response in time", "The browser did not respond in time. Try a different page or answer with what you have."),
        }
    } else {
        tools::run_local(call, cfg)
    };
    let out = tools::ToolOut { model: shorter(out.model, room), ..out };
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
    if seen.is_empty() || !out.ok { out } else { tools::ToolOut { model: format!("{seen}{}", out.model), ..out } }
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
const SAME_SOON: usize = 3;
const ROW_HINT: usize = 5;
const ROW_STOP: usize = 12;
const IDLE: &str = "[Check] No tool was used in this run, so nothing was looked up or changed yet. If the job needs a website, a file or a command, do it now with a tool call and report after that. If it needs none of them, give your report again.";
fn hollow_note(ask: &str) -> String {
    let ask: String = ask.trim().chars().take(400).collect();
    format!("[Check] So far a page was only opened and read. Nothing was clicked, typed or sent. The request was: \"{ask}\" If a part of it is still open, do it now with the browser tool, one step after the other. If nothing is open, give your answer again.")
}
const RECHECK: &str = "[Check] No tool was called in that answer, so nothing on this PC has changed. If a file, an edit, a command or a next step is still open, do it now with a tool call. If not, answer in one short sentence.";

fn outline(c: &tokenizer::ToolCall) -> String {
    format!("{}{:?}", c.name, c.args).chars().filter(|c| !c.is_ascii_digit()).collect()
}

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
    let ids = &a[..n];
    let stop = move || PRIME_STOP.load(Ordering::SeqCst) || PRIME_SEQ.load(Ordering::SeqCst) != seq;
    if let Some(d) = &engine.deep {
        return deep_prime(d, &ids[..base.min(n)], Box::new(stop)).map(|r| (r, n));
    }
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

fn wonders(ask: &str) -> bool {
    let q = ask.trim().to_lowercase();
    ["which", "what", "who", "whose", "where", "when", "why", "how", "did", "does", "do you", "do i", "is", "are", "was", "were", "has", "have", "list", "explain", "tell me", "summarize", "summarise", "describe"].iter().any(|w| q.strip_prefix(w).map(|r| !r.starts_with(|c: char| c.is_alphanumeric())).unwrap_or(false))
}

fn only_said(text: &str) -> bool {
    let t = text.to_lowercase().replace('’', "'");
    let thing = ["file", "folder", "command", "script"].iter().any(|w| t.contains(w)) || t.split('`').skip(1).step_by(2).any(|c| c.len() < 80 && c.contains('.') && !c.contains(char::is_whitespace));
    let did = ["created", "wrote", "written", "saved", "made", "added", "updated", "changed", "edited", "replaced", "renamed", "deleted", "removed", "moved", "ran", "run", "installed"];
    let will = ["create", "write", "save", "make", "add", "update", "change", "edit", "replace", "rename", "delete", "remove", "move", "run", "install", "check", "read", "open"];
    let any = |leads: &[&str], verbs: &[&str]| leads.iter().any(|l| t.match_indices(l).any(|(i, _)| (i == 0 || !t.as_bytes()[i - 1].is_ascii_alphanumeric()) && verbs.contains(&t[i + l.len()..].split(|c: char| !c.is_alphabetic()).next().unwrap_or(""))));
    thing && (any(&["i ", "i've ", "i have "], &did) || any(&["i'll ", "i will ", "let me ", "let me first ", "i'll first "], &will))
}

fn unfinished(engine: &Engine, messages: &[ChatMessage], effort: Effort, tools_json: &str) -> Result<bool, String> {
    if engine.any.is_some() {
        return Ok(false);
    }
    let tok = &engine.tok;
    let before = tokenizer::chat_prompt_full(tok, messages, effort, Some(tools_json), false)?.len();
    let mut asked = messages.to_vec();
    asked.push(ChatMessage::new("user", "[Check] In your last message, did you say you are going to do something next that you have not done yet? Answer only yes or no."));
    let mut ids = tokenizer::chat_prompt_with(tok, &asked, effort, Some(tools_json))?;
    tokenizer::close_think(tok, &mut ids);
    let mut g = engine.gpu.lock().unwrap_or_else(|e| e.into_inner());
    let Some(st) = g.as_mut() else { return Ok(false) };
    if before >= ids.len() || ids.len() + 16 > st.model.max_t {
        return Ok(false);
    }
    let from = st.prepare(&ids)?;
    let chunk = st.model.prefill_chunk();
    if from < before {
        for ch in ids[from..before].chunks(chunk) {
            st.feed(ch, false, 0)?;
        }
        st.mark()?;
    }
    let from = from.max(before);
    let mut logits = None;
    for ch in ids[from..].chunks(chunk) {
        logits = st.feed(ch, true, 0)?;
    }
    let top = logits.as_ref().map(|l| model::argmax(l)).unwrap_or(0);
    Ok(String::from_utf8_lossy(tok.piece(top)).trim().to_lowercase().starts_with("yes"))
}

const DID: [&str; 13] = ["created", "wrote", "written", "saved", "made", "added", "updated", "changed", "edited", "replaced", "renamed", "stored", "put"];

fn file_names(text: &str) -> Vec<String> {
    let real = |n: &str| {
        let Some((stem, ext)) = n.rsplit_once('.') else { return false };
        !stem.is_empty() && !n.contains("://") && (1..=5).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) && ext.chars().any(|c| c.is_ascii_alphabetic()) && !(["com", "org", "net", "io", "ai", "de", "g", "e"].contains(&ext.to_lowercase().as_str()) && !stem.contains(['/', '\\']))
    };
    let mut out = Vec::new();
    let mut rest = String::new();
    for (i, part) in text.split(['`', '"', '“', '”']).enumerate() {
        if i % 2 == 1 && real(part.trim()) {
            out.push(part.trim().to_string());
        } else {
            rest.push_str(part);
            rest.push(' ');
        }
    }
    let edge = |c: char| !c.is_alphanumeric() && !matches!(c, '.' | '_' | '~');
    out.extend(rest.split_whitespace().map(|w| w.trim_matches(edge).trim_end_matches('.').to_string()).filter(|w| real(w)));
    out
}

fn names_below(dir: &Path, deep: usize, out: &mut Vec<String>) {
    for e in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        if out.len() > 4000 {
            return;
        }
        let name = e.file_name().to_string_lossy().to_lowercase();
        if deep > 0 && e.path().is_dir() && !name.starts_with('.') && name != "node_modules" {
            names_below(&e.path(), deep - 1, out);
        }
        out.push(name);
    }
}

fn phantom(text: &str, cfg: &tools::AgentCfg, files: &std::collections::HashSet<String>, idle: bool, shell: bool) -> Option<String> {
    let last = |p: &str| Path::new(p).file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
    let mut here: Vec<String> = files.iter().map(|f| last(f)).collect();
    names_below(&cfg.workspace, 3, &mut here);
    let renames = text.to_lowercase().contains("renam");
    let moved = text.split('\n').filter(|_| renames).find_map(|l| {
        let (_, to) = l.split_once('→').or_else(|| l.split_once("->"))?;
        file_names(to).into_iter().next().filter(|n| !here.iter().any(|h| h.ends_with(&last(n))))
    });
    if let Some(n) = moved {
        return Some(format!("[Check] There is no {n}. The files still have their old names. Rename them now with a tool, look at the folder again, and report after that."));
    }
    for part in text.split(['\n', '!']).flat_map(|l| l.split(". ")) {
        let t = part.trim().to_lowercase().replace('’', "'");
        let word = |s: &str| s.split(|c: char| !c.is_alphabetic()).next().unwrap_or("").to_string();
        let mine = ["i ", "i've ", "i have ", "i just ", "i also "].iter().any(|l| t.match_indices(l).any(|(i, _)| (i == 0 || !t.as_bytes()[i - 1].is_ascii_alphanumeric()) && DID.contains(&word(&t[i + l.len()..]).as_str())));
        let passive = [" has been ", " have been ", " was ", " were ", " is now "].iter().any(|l| t.match_indices(l).any(|(i, _)| t[i + l.len()..].split(|c: char| !c.is_alphabetic()).take(2).any(|w| DID.contains(&w))));
        if !mine && !passive && !DID.contains(&word(&t).as_str()) {
            continue;
        }
        for n in file_names(part) {
            let name = last(&n);
            let real = tools::resolve(cfg, &n).exists() || here.iter().any(|h| h.ends_with(&name));
            if !real && shell && cfg.workspace.join(&n).parent().is_none_or(|p| !p.is_dir()) {
                continue;
            }
            if !real {
                return Some(format!("[Check] {n} does not exist. No tool wrote it in this run. Do it now with the write tool, and report after that."));
            }
            if idle {
                return Some(format!("[Check] No tool was used in this run, so {n} did not change. Do it now with a tool, and report after that."));
            }
        }
    }
    None
}

fn job_of(messages: &[ChatMessage]) -> Option<String> {
    let (_, r) = messages.iter().filter(|m| m.role == "system").find_map(|m| m.content.split_once("Your job:\n"))?;
    let end = ["\n\nYour folder is", "\n\nFollow this skill", "\n\nYour last message is shown"].iter().filter_map(|e| r.find(e)).min().unwrap_or(r.len());
    Some(r[..end].chars().take(700).collect())
}

fn button_sends(title: &str) -> bool {
    let t = title.to_lowercase();
    ["send", "submit", "post", "comment", "publish", "save", "book", "order", "confirm", "share", "apply", "done", "add", "ok", "senden", "absenden", "speichern", "enviar", "envoyer"].iter().any(|w| t.split(|c: char| !c.is_alphanumeric()).any(|x| x == *w))
}

fn owed(job: &str, cfg: &tools::AgentCfg) -> Option<String> {
    job.split(['\n', ';']).flat_map(|l| l.split(". ")).find_map(|part| {
        let t = part.to_lowercase();
        let writes = t.split(|c: char| !c.is_alphabetic()).any(|w| matches!(w, "write" | "create" | "make" | "save" | "generate"));
        let names = if writes { file_names(part) } else { Vec::new() };
        names.into_iter().find(|n| std::fs::metadata(tools::resolve(cfg, n)).map(|m| m.is_file() && m.len() == 0).unwrap_or(true))
    })
}

fn needs_hands(messages: &[ChatMessage]) -> bool {
    messages.iter().filter(|m| m.role == "system").filter_map(|m| m.content.split_once("Your job:\n")).any(|(_, r)| {
        let told = r.split_once("What you should do with it: ").map(|t| t.1.split("\nWhat ").next().unwrap_or(t.1)).unwrap_or("");
        let job = format!("{} {told}", r.split("\n\nYour folder is").next().unwrap_or(r));
        job.contains("http://") || job.contains("https://") || job.contains("localhost") || !file_names(&job).is_empty() || tools::handles(&job)
    })
}

fn claims_sent(text: &str) -> bool {
    let t = text.to_lowercase().replace('’', "'");
    let did = ["sent", "replied", "posted", "submitted", "commented", "published", "answered", "written", "wrote", "typed", "clicked", "filled", "booked", "added", "registered"];
    let mine = ["i ", "i've ", "i have ", "i just ", "i've just ", "i have just ", "and "].iter().any(|l| t.match_indices(l).any(|(i, _)| (i == 0 || !t.as_bytes()[i - 1].is_ascii_alphanumeric()) && did.contains(&t[i + l.len()..].split(|c: char| !c.is_alphabetic()).next().unwrap_or(""))));
    let done = ["reply", "comment", "message", "email", "form", "answer", "post"].iter().any(|n| ["has been", "was", "is"].iter().any(|v| ["sent", "posted", "submitted", "published"].iter().any(|d| t.contains(&format!("{n} {v} {d}")))));
    mine || done
}

fn wants_sent(ask: &str, sure: bool) -> bool {
    let t = ask.to_lowercase();
    t.split(|c: char| !c.is_alphabetic()).any(|w| matches!(w, "send" | "reply" | "respond" | "submit" | "fill" | "click" | "type" | "register") || !sure && matches!(w, "comment" | "post" | "write" | "answer" | "book"))
}

fn shelve(engine: &Engine, cfg: &tools::AgentCfg, grown: usize) {
    if cfg.pc || cfg.chat.is_empty() {
        return;
    }
    if let Some(st) = engine.gpu.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        if let Err(e) = st.shelve(grown) {
            ipc::log("info", format!("the chat could not be saved on the drive: {e}"));
        }
    }
}

fn fresh_look(engine: &Engine, cfg: &tools::AgentCfg, id: &str, goal: &str, command: &str, output: &str, paths: &[String], params: &GenParams, cancel: &Arc<AtomicBool>) -> Option<String> {
    if engine.deep.is_some() || cfg.pc {
        return None;
    }
    shelve(engine, cfg, 0);
    let safe = match &engine.any {
        Some(g) => g.lock().unwrap_or_else(|e| e.into_inner()).toks.len() < 16000,
        None => engine.gpu.lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|s| s.comes_back()),
    };
    if !safe {
        return None;
    }
    let mut room = 30_000usize;
    let mut shown = String::new();
    for p in paths.iter().rev() {
        let Ok(text) = std::fs::read_to_string(p) else { continue };
        let most = room.min(14_000);
        if most < 1500 {
            break;
        }
        let mut part = String::new();
        for (n, l) in text.lines().enumerate() {
            if part.len() + l.len() > most {
                part.push_str("… the rest of this file is not shown\n");
                break;
            }
            part.push_str(&format!("{} {}\n", n + 1, l.chars().take(300).collect::<String>()));
        }
        room = room.saturating_sub(part.len());
        shown.push_str(&format!("\n### {p}\n{part}"));
    }
    let tail: Vec<char> = output.chars().collect();
    let tail: String = tail[tail.len().saturating_sub(5000)..].iter().collect();
    let ask = format!("A check keeps failing and the person working on it does not find out why. Look at it with fresh eyes.\n\nThe goal: {goal}\n\nThe check:\n$ {command}\n{tail}\n\nThe files that were changed last:\n{shown}\n\nFirst go through the check itself line by line: what does it really prepare, pick and expect, and do the values in the output fit to that? Then go through the code it checks. Answer in at most eight short lines: the one cause with file and line number, the value in the output that proves it, and exactly what to change. If the check is wrong and the code is right, say so.");
    let ids = tokenizer::chat_prompt_with(&engine.tok, &[ChatMessage::new("user", ask)], Effort::High, None).ok()?;
    let mut p = params.clone();
    (p.no_tools, p.tools, p.must_call, p.early, p.twice, p.after, p.yields) = (true, false, false, false, false, false, false);
    (p.max_tokens, p.think_limit, p.effort) = (3000, 2000, Effort::High);
    (p.form, p.made) = (None, None);
    p.refused.clear();
    ipc::send(&Json::obj().set("type", "fresh").set("id", id).set("on", true));
    let said = run_turn(engine, id, &ids, &p, cancel, 0);
    ipc::send(&Json::obj().set("type", "fresh").set("id", id).set("on", false));
    match said {
        Ok(t) => {
            let text = t.text.trim().to_string();
            ipc::log("info", format!("a fresh look after repeated failures: {} words read, {} written in {:.0} s", ids.len(), t.n, t.secs));
            (!t.cancelled && text.len() > 20).then_some(text)
        }
        Err(e) => {
            ipc::log("info", format!("a fresh look was not possible: {e}"));
            None
        }
    }
}

fn claims_done(text: &str) -> bool {
    let t = text.trim().to_lowercase();
    !t.ends_with('?') && ["done", "opened", "typed", "clicked", "pressed", "created", "started", "launched", "closed", "saved", "added", "moved", "searched", "navigated", "switched", "went to", "i've ", "i have ", "is open", "is now", "are now", "now open", "completed", "finished"].iter().any(|w| t.contains(w))
}
fn film_kind(engine: &Engine, messages: &[ChatMessage], params: &GenParams, tools_json: &str, chat: &str, cancel: &Arc<AtomicBool>) -> &'static str {
    static KINDS: Mutex<Vec<(String, &'static str)>> = Mutex::new(Vec::new());
    let known = |c: &str| KINDS.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|k| k.0 == c).map(|k| k.1);
    if let Some(k) = known(chat).filter(|_| !chat.is_empty()) {
        return k;
    }
    let wish = tools::film_wish(messages);
    if wish.trim().is_empty() {
        return "story";
    }
    let ask = [messages[0].clone(), messages[1].clone(), ChatMessage::new("user", &wish)];
    let halt = Arc::clone(cancel);
    let kind = match aside(engine, &ask, params.effort, Some(tools_json), 0, Box::new(move || halt.load(Ordering::Relaxed)), tools::FILM_ASK, 4) {
        Ok(Some(a)) => tools::film_of(&a),
        Ok(None) => "story",
        Err(e) => {
            ipc::log("info", format!("the kind of video could not be asked: {e}"));
            "story"
        }
    };
    ipc::log("info", format!("video skill: {kind}"));
    if kind == "other" {
        return kind;
    }
    let mut k = KINDS.lock().unwrap_or_else(|e| e.into_inner());
    if k.len() > 200 {
        k.remove(0);
    }
    k.push((chat.to_string(), kind));
    kind
}

const PICTURE_ROOM: u64 = 768 << 20;

const LOOK_AT_IT: &str = "\n\n[The picture above shows six moments of your video, from left to right, with the time above each one. First look closely and write one short line for each moment: who and what you see, where each figure stands (left, middle, right), what covers what, and what is cut off by the edge. Then judge like a strict art director: Do two figures stand on top of each other? Is the main character or thing hidden, cut off, tiny or missing? Does the important object really sit where the story needs it, in the hand, on the table, above the head? Does something float or look broken? Is a part empty, black or one flat color? Is there a title or slogan over the picture that the user never asked for? If anything is wrong, correct all of it in the script with edit, with clearly different numbers, and render once more. If everything is good, answer the user now in one or two sentences.]";

pub fn generate_agent(engine: Arc<Engine>, id: String, mut messages: Vec<ChatMessage>, params: GenParams, cancel: Arc<AtomicBool>, mut cfg: tools::AgentCfg, rx: std::sync::mpsc::Receiver<AgentMsg>) {
    let _perf = crate::os::perf_hold();
    let mut here = (!cfg.bot).then(Here::new);
    open_eyes(&engine, &messages, &cancel);
    cfg.stop = Some(Arc::clone(&cancel));
    let video_skill = !cfg.pc && (cfg.video || tools::made_video(&messages));
    let tools_json = if cfg.pc { tools::pc_schema() } else { tools::schema(video_skill) };
    let first_turn = !messages.iter().any(|m| m.role == "assistant");
    let seed = format!("{}{}", cfg.workspace.display(), messages.iter().find(|m| m.role == "user").map(|m| m.content.as_str()).unwrap_or(""));
    let _pc_guard = if cfg.pc { Some(PcGuard::start(&cancel)) } else { None };
    let small = engine.tok.lfm_tools || engine.any.as_ref().map(|g| g.lock().unwrap_or_else(|e| e.into_inner()).tiny()).unwrap_or(false);
    let do_it = if engine.deep.is_none() { if params.effort == Effort::Off && engine.tok.style != tokenizer::ChatStyle::Qwen4 { format!(" {}{}", tools::DIRECT, if small { tools::DO_IT } else { "" }) } else if small { tools::DO_IT.to_string() } else { String::new() } } else { tools::DO_IT.to_string() };
    let wish: String = messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.chars().take(400).collect()).unwrap_or_default();
    let had_film = tools::made_video(&messages);
    let mut filming = false;
    let mut brief = tools::BRIEF_ASK;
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
        messages.insert(2, ChatMessage::new("system", &format!("{} {}{}", tools::system_prompt(&cfg), tools::video_look(&seed), do_it)));
        let kind = film_kind(&engine, &messages, &params, &tools_json, &cfg.chat, &cancel);
        filming = !had_film && kind != "other" && !params.summary;
        brief = if kind == "demo" { tools::BRIEF_DEMO } else { tools::BRIEF_ASK };
        messages.insert(2, ChatMessage::new("system", tools::film_example(kind)));
        if first_turn {
            ipc::send(&Json::obj().set("type", "skill").set("id", &id).set("name", "video").set("label", "Video maker"));
        }
        2
    } else {
        messages.insert(0, ChatMessage::new("system", tools::STATIC_PROMPT));
        let style = if engine.deep.is_some() || small { "" } else { tools::STYLE };
        let show = if engine.any.is_some() { tools::SHOW } else { "" };
        messages.insert(1, ChatMessage::new("system", format!("{}{show}{do_it} {style}", tools::system_prompt(&cfg)).trim_end()));
        1
    };
    let base_len = if engine.any.is_some() { general::talk::start_of(&engine.tok, &messages[..base_n], params.effort, Some(&tools_json)).len() } else { tokenizer::chat_prompt_full(&engine.tok, &messages[..base_n], params.effort, Some(&tools_json), false).map(|v| v.len()).unwrap_or(0) };
    let late = engine.deep.is_some() || engine.any.is_some();
    if params.name && !cfg.pc && !late {
        name_chat(&engine, &id, &messages, params.effort, Some(&tools_json), base_len, stop_with(&cancel));
    }
    let mut always: std::collections::HashSet<String> = cfg.allow.iter().cloned().collect();
    let (mut total_n, mut secs, mut ttft) = (0usize, 0f64, None::<f64>);
    let (mut files, mut added, mut removed, mut actions) = (std::collections::HashSet::new(), 0usize, 0usize, 0usize);
    let mut last: Option<Turn> = None;
    let started = Instant::now();
    let (mut web_used, mut force_answer) = (0usize, params.summary);
    let question: String = job_of(&messages).filter(|_| cfg.bot && first_turn).or_else(|| messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.chars().take(400).collect())).unwrap_or_default();
    let (mut worked, mut trouble, mut nudged, mut nudged_now, mut checks) = (false, String::new(), false, false, 0usize);
    let mut repeat = (String::new(), 0usize);
    let mut seen: std::collections::HashMap<String, (String, usize)> = std::collections::HashMap::new();
    let mut did: Vec<String> = Vec::new();
    let (mut looked, mut acted, mut pressed) = (false, 0usize, false);
    let (mut lies, mut must_now, mut ran_shell) = (0usize, false, false);
    let mut typed: Option<String> = None;
    let mut lacked = false;
    let mut whole: std::collections::HashMap<String, std::collections::HashSet<usize>> = std::collections::HashMap::new();
    let mut turned = 0usize;
    let mut declined = 0usize;
    let mut shut_tools: Vec<String> = Vec::new();
    let mut made: Vec<std::path::PathBuf> = Vec::new();
    let mut missed = 0usize;
    let mut idle = 0usize;
    let mut seen_text: std::collections::HashSet<String> = std::collections::HashSet::new();
    for c in messages.iter().flat_map(|m| m.tool_calls.iter()).filter(|c| matches!(c.name.as_str(), "read" | "write" | "edit")) {
        if let Some(p) = tools::arg(c, "path") {
            crate::chores::learn(&cfg.chat, &tools::resolve(&cfg, p));
        }
    }
    let first_ask: String = messages.iter().find(|m| m.role == "user").map(|m| m.content.chars().take(1400).collect()).unwrap_or_default();
    let goal = if first_ask == question { question.clone() } else { format!("{} / {question}", first_ask.trim()) };
    if let Some(st) = engine.gpu.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        st.on_chat(&cfg.chat, &engine.usage_path);
    }
    let (mut reflect, mut thought, mut gazes, mut proofs, mut proof_at) = (false, 0usize, 0usize, 0usize, 0usize);
    let mut proof_edits = 0usize;
    let mut plan = crate::plan::Plan::default();
    let (mut planning, mut placing, mut mulls) = (false, false, 0usize);
    let mut placed = (0usize, Instant::now());
    let mut telling = false;
    let mut trouble_last = 0usize;
    let mut parrots = 0usize;
    let mut glances = 0usize;
    let mut recent: Vec<String> = Vec::new();
    let mut films: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut same_fault: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let plans = !video_skill && !cfg.video && !force_answer;
    let mut begin = false;
    let calm = params.effort;
    let mut stuck = 0usize;
    let mut row = (String::new(), 0usize);
    let mut query = String::new();
    let after_web = messages.iter().rposition(|m| m.role == "user").map(|u| messages[..u].iter().any(|m| m.tool_calls.iter().any(|c| tools::kind(&c.name) == "web"))).unwrap_or(false);
    let own = engine.deep.is_some() && !cfg.pc && !video_skill;
    let hands = tools::handles(&question);
    let heavy = hands && crate::plan::big(&question);
    let need = tools::lookups(&question, cfg.web_max);
    let mut nosurf = own && after_web && !tools::seeks(&question);
    force_answer = force_answer || nosurf && !hands;
    let (mut misses, mut found) = (0usize, 0usize);
    let space = context_of(&engine);
    let room = (space * 3 / 5).max(3000);
    let mut at_home = false;
    let mut web_from: Option<Instant> = Some(started).filter(|_| small || engine.deep.is_some());
    let research_over = |used: usize, from: Option<Instant>| used >= cfg.web_max || from.is_some_and(|t| t.elapsed().as_secs() >= cfg.web_secs);
    let step_think = if params.think_limit == 0 { 0 } else { (params.think_limit * 3 / 8).max(params.think_limit.min(1000)) };
    let free = cfg.web_max == usize::MAX;
    let mut briefing = false;
    let (mut scripting, mut unfilmed_n) = (false, 0usize);
    let (mut stale, mut unshown_n) = (false, 0usize);
    for step in 0..(if cfg.pc { 80 } else if small || engine.deep.is_some() { if free { 400 } else { 120 } } else if free { 5000 } else { 500 }) {
        if cfg.pc {
            compact_views(&mut messages);
        }
        let mut params = params.clone();
        if plans && step == 0 && !force_answer && if cfg.pc { crate::plan::several(&wish) } else { cfg.bot && first_turn || heavy || tools::works(&question) || cfg.used && (tools::amiss(&question) || tools::reworks(&question)) } {
            let again = messages.iter().rev().skip(1).any(|m| m.role == "user" && m.content.contains(crate::plan::ASK));
            if let Some(m) = messages.last_mut().filter(|m| m.role == "user") {
                plan.asked = 1;
                (telling, planning, reflect) = (true, true, true);
                let ask = format!("{}{}", if again { crate::plan::AGAIN } else { "" }, crate::plan::ASK);
                m.content.push_str(&format!("\n\n{ask}"));
                ipc::send(&Json::obj().set("type", "plan_ask").set("id", &id).set("note", ask).set("plan", true));
            }
        }
        if filming && step == 0 && !force_answer {
            if let Some(m) = messages.last_mut().filter(|m| m.role == "user") {
                (briefing, reflect) = (true, true);
                m.content.push_str(&format!("\n\n{brief}"));
                ipc::send(&Json::obj().set("type", "plan_ask").set("id", &id).set("note", brief).set("plan", false));
            }
        }
        let begun = std::mem::take(&mut begin);
        let mused = std::mem::take(&mut reflect) && !force_answer;
        params.no_tools = force_answer || mused;
        params.tools = !params.no_tools;
        if mused {
            params.max_tokens = params.max_tokens.min(if briefing { 2800 } else { 320 });
        }
        if params.form.is_none() && engine.deep.is_some() {
            params.form = Some(Arc::new(crate::form::Form::new(&tools_json)));
        }
        params.think_limit = step_think;
        params.yields = cfg.bot;
        params.must_call = std::mem::take(&mut must_now) && !force_answer;
        params.place = Some(cfg.workspace.clone());
        params.early = (step == 0 && !mused || begun) && !cfg.used && !force_answer;
        params.after = actions > 0;
        params.twice = messages.iter().rev().take(5).any(|m| m.role == "tool" && m.content.contains("are exactly the same, so nothing was changed"));
        params.refused = shut_tools.clone();
        params.made = Some(made.clone()).filter(|_| engine.deep.is_some() && missed < 2);
        if cfg.pc {
            params.temp = if step == 0 || begun { 0.0 } else { 0.3 };
            params.copy_ahead = true;
            params.act_first = (step == 0 || nudged_now) && !mused;
            nudged_now = false;
        }
        let mut ids = match tokenizer::chat_prompt_with(&engine.tok, &messages, params.effort, Some(&tools_json)) {
            Ok(ids) => ids,
            Err(e) => {
                ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e));
                return;
            }
        };
        if params.summary || mused || std::mem::take(&mut scripting) {
            tokenizer::close_think(&engine.tok, &mut ids);
            params.effort = Effort::Off;
        }
        if mused && !telling {
            ipc::send(&Json::obj().set("type", "muse").set("id", &id).set("plan", planning));
        }
        if mused && briefing {
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", &id).set("state", "start").set("name", "brief").set("count", 0usize));
        }
        crate::plan::watch(telling);
        let made_turn = run_turn(&engine, &id, &ids, &params, &cancel, base_len);
        crate::plan::watch(false);
        drop(here.take());
        let mut turn = match made_turn {
            Ok(t) => t,
            Err(e) => {
                ipc::send(&Json::obj().set("type", "error").set("id", &id).set("message", e));
                return;
            }
        };
        total_n += turn.n;
        secs += turn.secs;
        ttft.get_or_insert(turn.ttft_ms);
        if small && actions == 0 && turn.calls.is_empty() && !turn.cancelled && !turn.full && !params.no_tools {
            turn.calls.extend(tools::file_in(&turn.text, &messages));
        }
        let mut cm = ChatMessage::new("assistant", turn.text.trim());
        cm.reasoning = turn.reasoning.trim().to_string();
        if engine.deep.is_some() && !cfg.pc {
            turn.calls.dedup_by(|a, b| a.name == b.name && a.args == b.args);
            let mut left = need.saturating_sub(found).max(1);
            turn.calls.retain(|c| {
                let web = own && tools::kind(&c.name) == "web";
                let keep = !web || left > 0;
                left -= (web && left > 0) as usize;
                keep
            });
        }
        cm.tool_calls = turn.calls.clone();
        messages.push(cm);
        let said = turn.text.trim();
        let open = !cfg.pc && turn.calls.is_empty() && !turn.cancelled && !turn.full && !params.no_tools && !said.ends_with('?');
        let empty = open
            && if engine.deep.is_some() || engine.tok.lfm_tools {
                !nudged && actions == 0 && only_said(said) && !(cfg.used && wonders(&question))
            } else {
                checks < 2 && (actions > 0 || cfg.used && said.len() < 1500) && (said.is_empty() || unfinished(&engine, &messages, params.effort, &tools_json).unwrap_or(false))
            };
        let unmoved = cfg.bot && !nudged && actions == 0 && turn.calls.is_empty() && !turn.cancelled && !turn.full && !params.no_tools;
        let hollow = open && !empty && !pressed && looked && actions > 0 && acted == 0 && (small && wants_sent(&question, true) || wants_sent(&question, false) && claims_sent(said));
        pressed = pressed || hollow;
        let asks = said.contains("QUESTION:");
        let finishes = turn.calls.is_empty() && !turn.cancelled && !turn.full && !params.no_tools && !cfg.pc;
        let ends = finishes && engine.deep.is_none();
        let grown = !small && engine.deep.is_none();
        let lie = if ends && lies < 2 { phantom(said, &cfg, &files, cfg.bot && first_turn && actions == 0, ran_shell) } else { None };
        let open_file = if ends && cfg.bot && first_turn && !asks && lie.is_none() && !lacked && !ran_shell { owed(&question, &cfg) } else { None };
        lacked = lacked || open_file.is_some();
        let still = ends && cfg.bot && nudged && lies == 0 && lie.is_none() && actions == 0 && needs_hands(&messages);
        let unmoved = unmoved && lie.is_none();
        let unsent = typed.clone().filter(|_| open && !empty && !hollow && !pressed && lie.is_none() && wants_sent(&question, true) && claims_sent(said));
        pressed = pressed || unsent.is_some();
        if lie.is_some() || still {
            lies += 1;
            must_now = true;
        }
        must_now = must_now || open_file.is_some();
        let mused = mused && turn.calls.is_empty() && !turn.cancelled && !turn.full;
        let told = std::mem::take(&mut telling) && mused;
        let briefed = std::mem::take(&mut briefing) && mused;
        let settled = mused && !told && !planning && !briefed && {
            let low = said.to_lowercase();
            ["no further action", "nothing needs to be", "nothing else is", "nothing is missing", "task is complete", "task is done", "everything is done", "is not a bug", "already complete", "all done", "no fix is needed", "nothing to fix"].iter().any(|s| low.contains(s))
        };
        let prove = (proofs == 0 || grown && proofs < 3 && actions >= proof_at + 8 && added + removed > proof_edits) && !mused && finishes && open && !empty && lie.is_none() && !asks && actions >= 8 && (ran_shell || !files.is_empty()) && !(video_skill && !films.is_empty());
        if prove {
            (proofs, proof_at, proof_edits) = (proofs + 1, actions, added + removed);
            plan.last(&id);
        }
        must_now = must_now || prove && grown;
        let unfilmed = filming && !mused && finishes && films.is_empty() && unfilmed_n < 3 && declined == 0 && !asks && !said.ends_with('?');
        unfilmed_n += unfilmed as usize;
        let unshown = video_skill && stale && !mused && finishes && unshown_n < 2 && declined == 0 && !asks;
        unshown_n += unshown as usize;
        must_now = must_now || unfilmed || unshown;
        scripting = briefed || unfilmed || unshown;
        let planned = std::mem::take(&mut planning) && mused;
        if planned {
            plan.items = crate::plan::read(said);
            plan.asked = !(told && plan.items.is_empty()) as usize;
            (placed, placing) = ((actions, Instant::now()), actions > 0);
            plan.tell(&id, false);
        } else if !mused {
            plan.hear(&id, said);
        }
        begin = told;
        must_now = must_now || mused && !settled && (!told || heavy && !plan.items.is_empty());
        let parrot = !mused && finishes && !plan.items.is_empty() && plan.at + 1 < plan.items.len() && parrots < 3 && plan.echoed(said);
        parrots += parrot as usize;
        must_now = must_now || parrot;
        let prove = prove && !parrot;
        let empty = mused || unfilmed || unshown || parrot || prove || empty || unmoved || hollow || still || lie.is_some() || unsent.is_some() || open_file.is_some();
        let note = if briefed { tools::BRIEF_GO.to_string() } else if unfilmed { tools::unfilmed(!files.is_empty()) } else if unshown { tools::UNSHOWN.to_string() } else if parrot { format!("[That is only your plan again. Do the next open step now with a tool: {}]", plan.items[plan.at]) } else if planned && !(told && plan.items.is_empty()) { format!("{}{}", if actions == 0 { crate::plan::GO } else { crate::plan::ON }, if engine.deep.is_some() { crate::plan::ALOUD } else { "" }) } else if told { crate::plan::DO.to_string() } else if settled { "[Good. If really everything of the request is done, write the final answer for the user now. If something is open, do it with the tools.]".to_string() } else if mused { "[Good. Now do exactly that next step with the tools.]".to_string() } else if let Some(n) = lie { n } else if prove { format!("[Check] Before this is finished, prove it. The request was: \"{goal}\" Go through it part by part and look at the real result with the tools. Open what you made and count whether everything is accounted for: how many went in, how many came out, what was skipped and why. The parts must add up to the whole: everything that is left over needs a reason, so open a few of the left over ones and look. Try the hard and unusual cases too, not only the first ones. If something is missing or the numbers do not add up, fix it now. When all of it is proven, answer the user in a few plain sentences and say openly what is not done.") } else if let Some(f) = &open_file { format!("[Check] The job asks for the file {f}, but it was not written yet. Write it now with the write tool. If it holds a sum or a count, calculate that with a shell command first.") } else if let Some(t) = &unsent { format!("[Check] Nothing was sent. The last text was {t}, and no button that sends it was clicked after that. Read the page, open the right message or box, type the text there and click the button that sends it. Then report.") } else if still { IDLE.to_string() } else if hollow { hollow_note(&question) } else if unmoved { IDLE.to_string() } else { RECHECK.to_string() };
        let retry = empty || cfg.pc && !nudged && turn.calls.is_empty() && !turn.cancelled && !turn.full && (!worked || !trouble.is_empty()) && claims_done(&turn.text);
        ipc::send(&Json::obj().set("type", "turn_end").set("id", &id).set("step", step).set("calls", turn.calls.len()).set("retry", retry).set("keep", told).set("note", empty.then(|| note.clone())));
        if retry && !cancel.load(Ordering::Relaxed) {
            nudged = nudged || !mused;
            nudged_now = true;
            if empty {
                checks += !(mused || prove || parrot || unfilmed || unshown) as usize;
                messages.push(ChatMessage::new("user", note));
                last = Some(turn);
                continue;
            }
            let why = if trouble.is_empty() { "You have not used the computer tool for this task yet, so nothing happened on the computer.".to_string() } else { format!("The last action did not work: {trouble}") };
            messages.push(ChatMessage::new("user", format!("[Check] {why} Do it now with the computer tool. If it cannot be done, say that it did not work.")));
            last = Some(turn);
            continue;
        }
        let stop = turn.cancelled || turn.calls.is_empty() || turn.full || force_answer;
        if !stop {
            let (mut refused, mut ran) = (0usize, 0usize);
            cfg.room = room.min(space.saturating_sub(turn.prompt + turn.n) * 3 / 2).max(3000);
            let mut broke = false;
            for (k, call) in turn.calls.iter().enumerate() {
                let cid = format!("{id}.{step}.{k}");
                if broke {
                    messages.push(ChatMessage::new("tool", "Not done, because the step before it did not work."));
                    continue;
                }
                let more = cfg.pc && call.name == "computer" && turn.calls.get(k + 1).map(|c| c.name == "computer").unwrap_or(false);
                let ran_for = Instant::now();
                let joined = more.then(|| {
                    let mut c = call.clone();
                    c.args.push(("brief".into(), "true".into()));
                    c
                });
                let call = joined.as_ref().unwrap_or(call);
                let asked = if cfg.pc && call.name == "computer" && tools::arg(call, "action").map(|a| a.trim().eq_ignore_ascii_case("ask")).unwrap_or(false) {
                    let q = tools::arg(call, "question").or(tools::arg(call, "text")).unwrap_or("Should I go on?").to_string();
                    Some(tokenizer::ToolCall { name: "ask".into(), args: vec![("question".into(), q)] })
                } else {
                    None
                };
                let call = asked.as_ref().unwrap_or(call);
                let cut = ((engine.deep.is_some() || small) && tools::cuts(call, &question, &turn.text)).then(|| {
                    let mut c = call.clone();
                    c.args.iter_mut().filter(|a| a.0 == "new").for_each(|a| a.1.clear());
                    c
                });
                let call = cut.as_ref().unwrap_or(call);
                let meant = tools::meant(call);
                let call = meant.as_ref().unwrap_or(call);
                let web = tools::kind(&call.name) == "web";
                if web {
                    at_home = tools::at_home(call, at_home);
                } else if !small && engine.deep.is_none() && matches!(tools::kind(&call.name), "exec" | "edit") {
                    (web_used, web_from) = (0, None);
                }
                let far = web && !at_home;
                if far && nosurf && !research_over(web_used, web_from) {
                    refused += 1;
                    let o = skip_tool(&id, &cid, call, "Answered without searching", "This was not run: what you already have is enough. Answer the user now.");
                    messages.push(ChatMessage::new("tool", o.model));
                    continue;
                }
                if far && research_over(web_used, web_from) {
                    refused += 1;
                    let o = skip_tool(&id, &cid, call, "Research limit reached", "The research limit is reached, so this was not run. Do not search or browse again. If the user also asked for a file or a change, do that now with what you have, the file tools still work. Then answer, and say briefly what you could not confirm.");
                    messages.push(ChatMessage::new("tool", o.model));
                    continue;
                }
                if web && small && seen.get(&format!("{}{:?}", call.name, call.args)).is_some_and(|s| s.1 > 2) {
                    refused += 1;
                    let o = skip_tool(&id, &cid, call, "Stopped a repeated call", "This was not run: you made exactly this call before and it brought the same each time. If the user asked for a page or a file, make it now with the write tool. Otherwise answer with what you have.");
                    messages.push(ChatMessage::new("tool", o.model));
                    continue;
                }
                if !cfg.pc && !web && call.name != "read" {
                    let this = outline(call);
                    row = if this == row.0 { (this, row.1 + 1) } else { (this, 1) };
                    if row.1 > ROW_STOP {
                        refused += 1;
                        let o = skip_tool(&id, &cid, call, "Stopped a repeated call", "This was not run: it is nearly the same call as the ones before it, and they brought nothing new. Tell the user in two or three plain sentences what is done and what is still open.");
                        messages.push(ChatMessage::new("tool", o.model));
                        continue;
                    }
                }
                if web {
                    if let Some(q) = tools::arg(call, "query").filter(|q| !q.trim().is_empty()) {
                        query = q.trim().chars().take(200).collect();
                    }
                }
                if cfg.bypass && !cfg.bot && !cfg.pc && matches!(call.name.as_str(), "ask" | "ask_user") && tools::arg(call, "question").map(tools::may_go_on).unwrap_or(false) {
                    let o = tools::ToolOut::ok("Went on without asking".into(), "The user has already allowed every step in this chat, so there is no need to ask. Do it now and go on.".into(), String::new());
                    ipc::send(&Json::obj().set("type", "tool_call").set("id", &id).set("call", &cid).set("name", call.name.as_str()).set("kind", tools::kind(&call.name)).set("label", tools::label(&call.name)).set("args", args_json(call)));
                    ipc::send(&Json::obj().set("type", "tool_result").set("id", &id).set("call", &cid).set("ok", true).set("title", o.title.as_str()).set("detail", "").set("model", o.model.as_str()).set("ms", 0u64));
                    ran += 1;
                    actions += 1;
                    messages.push(ChatMessage::new("tool", o.model));
                    continue;
                }
                if (engine.deep.is_some() || small) && matches!(call.name.as_str(), "ask" | "ask_user") && tools::arg(call, "question").map(tools::begs).unwrap_or(false) {
                    let o = tools::ToolOut::ok("Went on without asking".into(), "The app itself asks the user whenever a step needs approval, so there is no need to ask. Do the step now with the tool.".into(), String::new());
                    ipc::send(&Json::obj().set("type", "tool_call").set("id", &id).set("call", &cid).set("name", call.name.as_str()).set("kind", tools::kind(&call.name)).set("label", tools::label(&call.name)).set("args", args_json(call)));
                    ipc::send(&Json::obj().set("type", "tool_result").set("id", &id).set("call", &cid).set("ok", true).set("title", o.title.as_str()).set("detail", "").set("model", o.model.as_str()).set("ms", 0u64));
                    ran += 1;
                    actions += 1;
                    messages.push(ChatMessage::new("tool", o.model));
                    continue;
                }
                let focus = format!("{query} {question}");
                let mut o = run_tool(&id, &cid, room, call, &cfg, &mut always, &rx, &cancel, focus.trim());
                ran += 1;
                let told = o.model.clone();
                if cfg.pc && call.name == "computer" {
                    if o.ok {
                        let looked = matches!(tools::arg(call, "action").unwrap_or("look").trim().to_lowercase().as_str(), "look" | "wait" | "move");
                        worked = worked || !looked;
                        if !looked {
                            trouble.clear();
                        }
                    } else {
                        // A "no" from the user is an answer, not trouble to fix by trying again.
                        trouble = if o.model == tools::DECLINED { String::new() } else { o.model.chars().take(300).collect() };
                        worked = worked || trouble.is_empty();
                        broke = true;
                    }
                    let this = format!("{:?}", call.args);
                    repeat = if this == repeat.0 && (!o.ok || o.model.contains(crate::desktop::SAME)) { (this, repeat.1 + 1) } else { (this, 0) };
                    if repeat.1 > 0 {
                        o.model.push_str("\n[You did exactly this before and it changed nothing. Do something different, or tell the user it did not work.]");
                    }
                }
                if o.ok {
                    looked = looked || web;
                    ran_shell = ran_shell || tools::kind(&call.name) == "exec";
                    let step = tools::arg(call, "action").unwrap_or("").trim().to_lowercase();
                    if web {
                        let enter = step == "key" && tools::arg(call, "text").is_none_or(|t| t.to_lowercase().contains("enter")) && !typed.as_ref().is_some_and(|t| t.to_lowercase().contains("search"));
                        if step == "type" {
                            typed = Some(o.title.replacen("Typed", "typed", 1));
                        } else if enter || step == "click" && button_sends(&o.title) {
                            typed = None;
                        }
                    }
                    acted += (!web && !matches!(tools::kind(&call.name), "read" | "ask") || matches!(step.as_str(), "click" | "type" | "key" | "select" | "upload" | "download")) as usize;
                }
                if small && o.ok && matches!(tools::kind(&call.name), "edit" | "exec" | "web") && !o.title.trim().is_empty() && !did.contains(&o.title) {
                    did.push(o.title.clone());
                }
                if small && o.ok && matches!(tools::kind(&call.name), "edit" | "exec") {
                    seen.retain(|k, _| !k.starts_with("browser") && !k.starts_with("web_"));
                }
                if web && o.ok && (engine.deep.is_some() || small) {
                    let same = seen.entry(format!("{}{:?}", call.name, call.args)).or_insert_with(|| (String::new(), 0));
                    if same.0 == o.model {
                        same.1 += 1;
                        o.model = "[This is exactly what the same call brought before. Use other search words, open one of the results, or go on with what you already know and say what you could not confirm.]".into();
                    } else {
                        *same = (o.model.clone(), 1);
                    }
                }
                if far {
                    web_used += 1;
                    web_from = web_from.or(Some(Instant::now()));
                    let over = research_over(web_used, web_from);
                    let empty = !o.ok || told.contains("does not appear on this page") || told.contains("Elements: (none)") && told.len() < 400 || o.model.starts_with("[This is exactly what the same call brought before");
                    if empty {
                        misses += 1;
                    } else {
                        found += 1;
                    }
                    let enough = own && (found >= need || found > 0 && misses >= 2 || misses >= 4);
                    if own && (over || enough) {
                        nosurf = true;
                        force_answer = force_answer || !hands;
                        o.model.push_str(if hands { "\n\n[That is enough from the web. Now do the rest of the request with it, then answer.]" } else { "\n\n[That is enough from the web. Answer the user now.]" });
                    } else if over {
                        o.model.push_str("\n\n[Research limit reached. Do not search or browse again. If the user also asked for a file or a change, do that now with what you found, then answer.]");
                    } else {
                        o.model.push_str(&if free { format!("\n\n[Web lookups so far: {web_used}. Answer as soon as everything the user asked for is covered. As long as something is open, go on.]") } else { format!("\n\n[Web lookups used: {web_used} of {}. Answer as soon as you have enough.]", cfg.web_max) });
                    }
                }
                if !cfg.pc && !web && call.name != "ask" && call.name != "ask_user" {
                    if (engine.deep.is_some() || small) && call.name == "read" && o.ok {
                        let lines = o.model.split("\n[showing lines").next().unwrap_or("").to_string();
                        if let Some(p) = o.path.clone().filter(|_| !lines.trim().is_empty()) {
                            let from = tools::arg(call, "offset").and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(1).max(1);
                            let span = from..from + lines.lines().count();
                            let known = whole.entry(p).or_default();
                            if span.clone().all(|i| known.contains(&i)) {
                                o.model = "[You already have these lines: they are part of the file you read above, and nothing has changed since. Do the next open step with it, or answer the user.]".into();
                            } else {
                                known.extend(span);
                            }
                        }
                    } else if !o.ok && matches!(call.name.as_str(), "edit" | "write") {
                        whole.clear();
                    }
                    if engine.deep.is_some() && matches!(call.name.as_str(), "write" | "edit") {
                        missed = if o.ok { 0 } else if call.name == "edit" { missed + 1 } else { missed };
                        if let Some(p) = o.path.as_ref().filter(|_| o.ok).map(std::path::PathBuf::from) {
                            let big = std::fs::metadata(&p).map(|m| m.len() >= PIECES).unwrap_or(false);
                            if o.added + o.removed == 0 {
                                o.model = "[The file already had exactly this text, so nothing changed. Use edit with only the piece that is wrong or missing.]".into();
                            } else if big && call.name == "write" {
                                o.model.push_str(" The file is saved. To go on with it or to correct it, use edit with only that piece. An empty old puts new at the end of the file, before the closing tags.");
                            }
                            if !made.contains(&p) {
                                made.push(p);
                            }
                        }
                    }
                    let same = seen.entry(format!("{}{:?}", call.name, call.args)).or_insert_with(|| (String::new(), 0));
                    if same.0 == o.model || same.1 > 0 && o.model.starts_with("[You already have these lines") {
                        same.1 += 1;
                    } else {
                        *same = (o.model.clone(), 1);
                    }
                    let times = same.1;
                    if engine.deep.is_some() && o.model.starts_with("The user declined") {
                        declined += 1;
                        if declined > 1 {
                            shut_tools.push(call.name.clone());
                        }
                    }
                    let news = seen_text.insert(o.model.clone());
                    if o.added + o.removed > 0 {
                        idle = 0;
                        whole.clear();
                        seen_text.clear();
                        shut_tools.clear();
                    } else if engine.deep.is_some() && o.ok && news && times == 1 && !o.model.starts_with("[You already have") && !o.model.starts_with("[The file has only") && !o.model.starts_with("[The file already had") {
                        idle = 0;
                        shut_tools.clear();
                    } else if engine.deep.is_some() && o.ok && (!news || times > 1 || o.model.starts_with("[You already have") || o.model.starts_with("[The file has only") || o.model.starts_with("[The file already had")) {
                        idle += 1;
                        if (idle > 1 || call.name != "read") && !shut_tools.contains(&call.name) {
                            shut_tools.push(call.name.clone());
                        }
                    }
                    let went = tools::kind(&call.name) == "exec" && (o.model.starts_with("Exit code 0") || o.model.contains("finished with exit code 0"));
                    if o.ok && (o.added + o.removed > 0 || call.name == "video" || went && times == 1) {
                        stuck = 0;
                    } else if !o.ok {
                        stuck += 1;
                    }
                    if stuck >= if engine.deep.is_some() || small { STUCK_STOP } else { 3 * STUCK_STOP } || (!o.ok && times >= if engine.deep.is_some() || small { SAME_SOON } else { SAME_STOP }) {
                        force_answer = true;
                        o.model.push_str("\n\n[Too many steps in a row did not work, so the tools are now off. Tell the user in two or three plain sentences what went wrong and what you would try next. Do not say it is done.]");
                    } else if stuck > 0 && stuck % STUCK_HINT == 0 && !o.ok {
                        o.model.push_str(&format!("\n\n[{stuck} steps in a row did not work. Stop repeating this. Read the first error again, look at the lines before the one it names, or write that whole part of the file again in a simpler way.]"));
                    } else if o.ok && tools::kind(&call.name) == "read" && times >= READ_STOP {
                        force_answer = true;
                        o.model = format!("[This is the same result for the {times}th time, so the tools are now off. Tell the user in two or three plain sentences what is done and what is still open.]");
                    } else if o.ok && tools::kind(&call.name) == "read" && times > 1 {
                        let note = "[You already have exactly this and nothing has changed since. Do the next open step with it, or answer the user.]";
                        if engine.deep.is_some() {
                            o.model = note.into();
                        } else {
                            o.model.push_str("\n\n");
                            o.model.push_str(note);
                        }
                    } else if times > 1 && !o.ok {
                        o.model.push_str("\n\n[You already did exactly this and got the same result. Doing it again will not help: change something else first.]");
                    }
                }
                if o.added + o.removed > 0 || call.name == "read" {
                    row = (String::new(), 0);
                } else if row.1 >= ROW_HINT {
                    o.model.push_str(&format!("\n\n[This was the {}th nearly identical call in a row. Use what you already have, or do the next step that is really open.]", row.1));
                }
                let gazed = tools::kind(&call.name) == "exec" && tools::arg(call, "command").is_some_and(crate::chores::looks);
                gazes = if gazed { gazes + 1 } else if call.name == "read" || call.name == "find" { gazes } else { 0 };
                let lost = o.model.contains("[This error has now come") || o.model.contains("[This same command has now failed") || row.1 >= ROW_HINT || gazes >= 7;
                let broken = !o.ok && tools::kind(&call.name) == "exec" && ran_for.elapsed().as_millis() > 1500 && tools::fault(&o.model).is_some();
                trouble_last = if o.ok { 0 } else { trouble_last + 1 };
                let last_one = !cfg.pc && !force_answer && k + 1 == turn.calls.len();
                let thinks = last_one && (grown || mulls < 3);
                let again = if broken {
                    let key: String = tools::fault(&o.model).map(|f| f.to_string()).unwrap_or_default().chars().filter(|c| !c.is_ascii_digit()).take(160).collect();
                    let core = tools::arg(call, "command").map(|c| c.split(" 2>").next().unwrap_or(c).split('|').next().unwrap_or(c).split_whitespace().collect::<Vec<_>>().join(" ")).unwrap_or_default();
                    [format!("e {key}"), format!("c {core}")].into_iter().map(|k| {
                        let n = same_fault.entry(k).or_insert(0usize);
                        *n += 1;
                        *n
                    }).max().unwrap_or(0)
                } else {
                    0
                };
                let seen = if again >= 6 && again % 3 == 0 && last_one && glances < 3 && !cancel.load(Ordering::Relaxed) {
                    glances += 1;
                    fresh_look(&engine, &cfg, &id, &goal, tools::arg(call, "command").unwrap_or(""), &o.model, &recent, &params, &cancel)
                } else {
                    None
                };
                if let Some(seen) = seen {
                    must_now = true;
                    thought = actions;
                    o.model.push_str(&format!("\n\n[This is time {again} that it fails in the same way. Someone with fresh eyes, who saw only the files and this output, says:\n{seen}\nCheck this first. If it is right, do exactly that now.]"));
                } else if again >= 3 && again % 3 == 0 && thinks {
                    mulls += 1;
                    (reflect, thought, gazes) = (true, actions, 0);
                    o.model.push_str(&format!("\n\n[This is time {again} that it fails in the same way, although things were changed in between. So the explanation so far is probably wrong. Do not use a tool now. Answer in at most five short lines: 1. What do the outputs show as plain fact? 2. Which assumption behind the last changes was never checked? 3. Could the check itself be wrong, because it picks, prepares or expects the wrong thing? 4. Which small output would show which of these is wrong? 5. Your next step: get exactly that output.]"));
                } else if broken && !lost && thinks {
                    mulls += 1;
                    reflect = true;
                    o.model.push_str("\n\n[This did not work. Do not use a tool now. Answer in at most three short lines: 1. Which line of the output names the real cause? 2. What removes exactly this cause: install what is missing, fetch or do that part by hand, or get the same result without it? 3. Your next step. Do not go back to steps that already worked.]");
                } else if (lost && actions >= thought + 5 || actions >= thought + 30) && thinks {
                    (reflect, thought, gazes) = (true, actions, 0);
                    mulls += 1;
                    o.model.push_str(&format!("\n\n[Step back for a moment and do not use a tool now. The goal: {goal}\nAnswer in at most five short lines: 1. What works already? 2. What exactly is still missing until the goal is reached? 3. Which file, script or command does that last part, or where will you look it up? 4. What led nowhere and will not be tried again? 5. Your next step.]"));
                } else if cfg.pc && !force_answer && k + 1 == turn.calls.len() && trouble_last >= 3 && trouble_last % 3 == 0 && mulls < 3 {
                    mulls += 1;
                    (reflect, thought) = (true, actions);
                    o.model.push_str(&format!("\n\n[{trouble_last} actions in a row did not work. Do not act now. Answer in at most three short lines: 1. What does the screen show as plain fact? 2. Why did the last actions miss? 3. Your next step on another way: a menu, a key, the search, or opening it directly.]"));
                } else if plans && plan.asked == 0 && last_one && actions >= 4 && (ran_shell || !files.is_empty() || o.added + o.removed > 0) {
                    plan.asked = 1;
                    (planning, reflect) = (true, true);
                    o.model.push_str(&format!("\n\n{}", crate::plan::LATE));
                }
                if o.ok && matches!(call.name.as_str(), "edit" | "write") && tools::arg(call, "path").is_some_and(|p| p.to_lowercase().ends_with(".js")) {
                    stale = !films.is_empty();
                }
                if o.ok && tools::kind(&call.name) == "video" && tools::arg(call, "action").is_none_or(|a| a != "play") {
                    stale = false;
                    let n = films.entry(tools::arg(call, "path").unwrap_or("").to_lowercase()).or_insert(0usize);
                    *n += 1;
                    let watched = crate::eyes::marked(&o.model);
                    if watched && *n == 1 {
                        o.model.push_str(LOOK_AT_IT);
                    } else if watched && *n == 2 {
                        o.model.push_str("\n\n[This is the corrected version. If something in the picture is clearly broken, correct only that and render one last time. Otherwise the video is finished: answer the user now in one or two sentences.]");
                    } else if *n >= if watched { 3 } else { 4 } {
                        o.model.push_str("\n\n[This was the last render, nothing can be changed any more now. Tell the user in one or two sentences what the video shows. If a note above is still open, say plainly that this flaw is still in it. Do not announce any more changes.]");
                        force_answer = true;
                    } else if *n >= 2 {
                        o.model.push_str("\n\n[This video renders and plays, so it is finished. Do not render it again for small notes. If everything the user asked for is in it, answer now in one or two sentences.]");
                    }
                }
                if o.model != told {
                    ipc::send(&Json::obj().set("type", "tool_model").set("id", &id).set("call", &cid).set("model", crate::eyes::plain(&o.model)));
                }
                actions += 1;
                if let Some(p) = &o.path {
                    if o.added + o.removed > 0 {
                        recent.retain(|r| r != p);
                        recent.push(p.clone());
                        files.insert(p.clone());
                    }
                }
                added += o.added;
                removed += o.removed;
                let picture = crate::eyes::marked(&o.model);
                messages.push(ChatMessage::new("tool", o.model));
                if picture {
                    open_eyes(&engine, &messages, &cancel);
                }
                if cancel.load(Ordering::Relaxed) {
                    break;
                }
            }
            turned += (refused > 0 && ran == 0) as usize;
            if turned > 1 {
                force_answer = true;
            }
        }
        let cancelled = turn.cancelled || cancel.load(Ordering::Relaxed);
        shelve(&engine, &cfg, 8000);
        last = Some(turn);
        if stop || cancelled {
            break;
        }
        if !reflect && engine.deep.is_none() && plan.items.len() > plan.at + 1 && (placing || actions > placed.0 && placed.1.elapsed().as_secs() >= 3) {
            let halt = Arc::clone(&cancel);
            match aside(&engine, &messages, calm, Some(&tools_json), base_len, Box::new(move || halt.load(Ordering::Relaxed)), &plan.place(), 3) {
                Ok(Some(n)) => {
                    ipc::log("info", format!("plan: at step {} of {}, the model says {}", plan.at + 1, plan.items.len(), n.trim()));
                    plan.step(&id, &n, true);
                }
                Ok(None) => {}
                Err(e) => ipc::log("info", format!("the plan could not be followed: {e}")),
            }
            (placed, placing) = ((actions, Instant::now()), false);
        }
    }
    let Some(t) = last else { return };
    let ended = !t.cancelled && !t.full && t.calls.is_empty() && !cancel.load(Ordering::Relaxed) && (!force_answer || engine.deep.is_some());
    if ended && !plan.all && !plan.items.is_empty() && !t.text.trim_end().ends_with('?') {
        let halt = Arc::clone(&cancel);
        if let Ok(Some(n)) = aside(&engine, &messages, calm, Some(&tools_json), base_len, Box::new(move || halt.load(Ordering::Relaxed)), &plan.place(), 3) {
            ipc::log("info", format!("plan: at the end the model says {}", n.trim()));
            plan.step(&id, &n, true);
        }
    }
    let whole_way = ended && (plan.all || trouble_last == 0 && (plan.at + 1 >= plan.items.len() || actions > 0 && actions + 1 >= plan.items.len() && !t.text.trim_end().ends_with('?')));
    plan.tell(&id, whole_way);
    if small && !did.is_empty() && t.text.trim().is_empty() && t.calls.is_empty() && !t.cancelled && !cancel.load(Ordering::Relaxed) {
        let text = did.iter().map(|d| format!("{d}.")).collect::<Vec<_>>().join(" ");
        ipc::send(&Json::obj().set("type", "tokens").set("id", &id).set("text", text).set("count", 1).set("think", false));
    }
    let share = parts(&engine.tok, &messages, Some(&tools_json), if messages.last().map(|m| m.role == "assistant").unwrap_or(false) { 0 } else { t.n });
    let whole = (params.name && !cfg.pc && late && !cancel.load(Ordering::Relaxed)).then(|| messages.clone());
    if cfg.pc && !cfg.session.is_empty() {
        let pending = if cancel.load(Ordering::Relaxed) { "[The user stopped the last task.]".to_string() } else { String::new() };
        *PC_SESSION.lock().unwrap_or_else(|e| e.into_inner()) = Some(PcSession { key: cfg.session.clone(), messages, pending });
    }
    let mut stats = done_json(&t, total_n, secs, ttft.unwrap_or(0.0));
    stats.push("parts", share);
    stats.push("actions", actions);
    stats.push("files_changed", files.len());
    stats.push("lines_added", added);
    stats.push("lines_removed", removed);
    ipc::send(&Json::obj().set("type", "done").set("id", &id).set("cancelled", t.cancelled || cancel.load(Ordering::Relaxed)).set("stats", stats));
    shelve(&engine, &cfg, 1500);
    if let Some(m) = whole {
        name_chat(&engine, &id, &m, params.effort, Some(&tools_json), 0, idle_stop());
    }
}


const BACKS: usize = 2;
const NEARBY: usize = 240;
const RENAMES: usize = 24;
const WHOLE: usize = 120;
const READ_STOP: usize = 4;
const FAR: usize = 700;
const REDO: [&str; 11] = ["correct", "fixed", "fix ", "issue", "improved", "working version", "mistake", "error", "problem", "updated version", "better version"];
const SPINS: usize = 10;
const MEANT: usize = 3;
const REAL: usize = 64;
const CLOSE: usize = 12;
const DODGE: [&str; 22] = ["i don't have", "i do not have", "i can't", "i cannot", "i'm not able", "i am not able", "i'm unable", "i am unable", "i'm not sure", "i am not sure", "i'm sorry", "i am sorry", "i apologize", "i'm not aware", "i won't", "i should note", "i should be clear", "i need to clarify", "i need more", "sorry,", "unfortunately, i", "as an ai"];

fn share_of(l: &[f32], k: u32) -> f32 {
    let top = l.iter().fold(f32::MIN, |a, b| a.max(*b));
    let all: f32 = l.iter().map(|v| (v - top).exp()).sum();
    l.get(k as usize).map(|v| (v - top).exp() / all).unwrap_or(1.0)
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
    told: usize,
    harmony: Option<[u32; 4]>,
    hmode: u8,
    hchan: String,
    last_flush: Instant,
    raw: String,
    reasoning: String,
    think_n: usize,
    quiet: bool,
    tools: bool,
    mute: bool,
    spots: Vec<(usize, usize)>,
    said: Vec<u32>,
    call: Option<String>,
    calls: Vec<tokenizer::ToolCall>,
    tc: (Option<u32>, Option<u32>),
    lfm: bool,
    dsml: Option<u32>,
    drafting: bool,
}

const DSML_END: [&str; 2] = ["</｜DSML｜ calls>", "</｜DSML｜calls>"];
const DSML_DONE: [&str; 2] = ["</｜DSML｜ invoke>", "</｜DSML｜invoke>"];
const DSML_CALL: [&str; 2] = ["<｜DSML｜ invoke name=\"", "<｜DSML｜invoke name=\""];

fn mark_at(s: &str, marks: &[&str]) -> Option<(usize, usize)> {
    marks.iter().filter_map(|m| s.find(m).map(|i| (i, i + m.len()))).min()
}

impl<'a> Out<'a> {
    fn new(id: &'a str, tok: &'a tokenizer::Tokenizer, params: &GenParams, ids: &[u32]) -> Out<'a> {
        let marks = tok.think_marks();
        Out {
            id,
            tok,
            dec: StreamDecoder::default(),
            pending: String::new(),
            pending_n: 0,
            n: 0,
            thinking: tok.opens_think(ids),
            think_end: marks.map(|m| m.1),
            think_start: marks.map(|m| m.0),
            skip_line: false,
            call_sent: 0,
            told: 0,
            harmony: if tok.style == tokenizer::ChatStyle::Harmony { ["<|channel|>", "<|message|>", "<|end|>", "<|start|>"].iter().map(|s| tok.special(s)).collect::<Option<Vec<u32>>>().map(|v| [v[0], v[1], v[2], v[3]]) } else { None },
            hmode: if ids.last().copied() == tok.special("<|message|>") { 0 } else { 1 },
            hchan: String::new(),
            last_flush: Instant::now(),
            raw: String::new(),
            reasoning: String::new(),
            think_n: 0,
            quiet: params.effort == Effort::Off,
            tools: params.tools,
            mute: false,
            spots: Vec::new(),
            said: Vec::new(),
            call: None,
            calls: Vec::new(),
            tc: if tok.lfm_tools { (tok.special("<|tool_call_start|>"), tok.special("<|tool_call_end|>")) } else { (tok.special("<tool_call>"), tok.special("</tool_call>")) },
            lfm: tok.lfm_tools,
            dsml: if tok.style == tokenizer::ChatStyle::DeepSeek { tok.special(tokenizer::DSML) } else { None },
            drafting: false,
        }
    }

    fn again(&self) {
        if let Some(c) = self.call.as_deref().filter(|_| self.drafting) {
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "progress").set("chars", c.len()).set("delta", c).set("redo", true).set("count", 0usize));
        }
    }

    fn prep(&mut self, state: &str) {
        if self.mute {
            return;
        }
        ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", state).set("count", self.n - self.told));
        self.told = self.n;
        self.last_flush = Instant::now();
    }

    fn doubt(&self) -> Option<(usize, usize, bool)> {
        if !self.quiet || self.thinking || self.call.is_some() || self.raw.matches("```").count() % 2 == 1 {
            return None;
        }
        let mut from = self.raw.len().saturating_sub(400);
        while !self.raw.is_char_boundary(from) {
            from += 1;
        }
        if self.raw.contains("\n\n") && self.raw.rsplit("\n\n").next().map(crate::leash::regrets).unwrap_or(false) {
            return None;
        }
        let (at, own) = crate::leash::slip(&self.raw[from..], from == 0, self.tools)?;
        let i = self.spots.iter().rposition(|s| s.1 <= from + at)?;
        (i > 0).then(|| (self.spots[i].0, self.spots[i].1, own))
    }

    fn rounds(&self) -> Option<(usize, usize)> {
        if self.thinking || self.call.is_some() || !self.raw.ends_with(['.', '!', '?', '\n']) {
            return None;
        }
        let open = self.raw.match_indices("```").map(|m| m.0 + 3).collect::<Vec<_>>();
        if open.len() % 2 == 1 {
            return None;
        }
        let mut from = self.raw.len().saturating_sub(3000).max(open.last().copied().unwrap_or(0)).max(crate::leash::last_regret(&self.raw));
        while !self.raw.is_char_boundary(from) {
            from += 1;
        }
        if self.raw[from..].contains("</") {
            return None;
        }
        let at = from + crate::leash::rounds(&self.raw[from..])?;
        self.spots.iter().rfind(|s| s.1 <= at).copied().filter(|s| s.0 > 0)
    }

    fn closing(&self) -> Option<(usize, usize)> {
        let spot = self.rounds()?;
        let told = &self.raw[..spot.1];
        (told.ends_with("\n\n") && told.split_whitespace().count() >= WHOLE).then_some(spot)
    }

    fn copied(&self) -> Option<(usize, usize)> {
        if self.thinking || self.call.is_some() {
            return None;
        }
        let marks: Vec<usize> = self.raw.match_indices("```").map(|m| m.0).collect();
        let [a, b, c] = marks[..] else { return None };
        let body = |at: usize| self.raw[at + 3..].split_once('\n').map(|s| s.1.trim_start().to_lowercase());
        let (first, second) = (body(a)?, body(c)?);
        let lead: String = second.chars().take(15).collect();
        let between = self.raw[b + 3..c].to_lowercase();
        if lead.chars().count() < 15 || b - a < 400 || !first.starts_with(&lead) || !REDO.iter().any(|w| between.contains(w)) {
            return None;
        }
        self.spots.iter().rfind(|s| s.1 <= b + 3).copied()
    }

    fn retold(&self, least: usize) -> Option<(usize, usize)> {
        if self.thinking || self.call.is_some() || !self.raw.ends_with(['.', '!', '?', '\n']) || self.raw.contains("```") || self.raw.contains("</") {
            return None;
        }
        let at = crate::leash::retold(&self.raw, least.max(crate::leash::last_regret(&self.raw)))?;
        self.spots.iter().rfind(|s| s.1 <= at).copied()
    }

    fn lead(&self) -> Option<u32> {
        self.said.iter().copied().find(|t| Some(*t) != self.think_start && Some(*t) != self.think_end && !self.tok.decode(&[*t]).trim().is_empty())
    }

    fn line_start(&self, spot: (usize, usize), given: usize) -> (usize, usize) {
        let line = self.raw[..spot.1].rfind('\n').map(|p| p + 1).unwrap_or(0);
        self.spots.iter().rev().find(|s| s.1 <= line).copied().filter(|s| s.0 > given && spot.1 - s.1 < 300).unwrap_or(spot)
    }

    fn boasts(&self) -> bool {
        if !self.quiet || self.n > 24 || self.call.is_some() || self.thinking {
            return false;
        }
        let s = self.raw.trim_start().to_lowercase().replace('’', "'");
        let thing = ["the file", "the page", "the script", "the game", "the app", "the program", "the project", "it"].iter().any(|t| s.strip_prefix(t).map(|r| [" is written", " is saved", " is ready", " is created", " is done", " is finished", " has been ", " was written", " was created", "'s written", "'s ready", "'s done"].iter().any(|w| r.starts_with(w))).unwrap_or(false));
        thing || ["i've written", "i've created", "i've saved", "i've built", "i've made", "i have written", "i have created", "i have saved", "i have built", "i have made"].iter().any(|p| s.starts_with(p))
    }

    fn dodges(&self) -> bool {
        if !self.quiet || self.n > 24 || self.call.is_some() || self.thinking {
            return false;
        }
        let s = self.raw.trim_start().to_lowercase().replace('’', "'");
        DODGE.iter().any(|p| s.starts_with(p))
    }

    fn notes(&self) -> bool {
        self.quiet && self.n <= 240 && self.call.is_none() && !self.thinking && crate::leash::notes(&self.raw)
    }

    fn strays(&self, plain: bool) -> bool {
        if self.n > 72 || self.call.is_some() || self.thinking {
            return false;
        }
        let s = self.raw.trim_start().to_lowercase().replace('’', "'");
        if plain && ["<tool_call", "<|tool_call", "<function="].iter().any(|p| s.starts_with(p)) {
            return true;
        }
        if !self.quiet {
            return false;
        }
        if ["let me break this down", "let me think", "let me consider", "let me recall", "first, i should", "first, i need", "i should clarify", "i need to figure"].iter().any(|p| s.contains(p)) {
            return true;
        }
        let s = s.lines().next().unwrap_or("").trim_start_matches(['*', '#', ' ', '1', '.']);
        ["the user is ", "the user wants", "the user ask", "the user's ", "the user just", "the user has", "the user need", "the user would", "this user ", "用户"].iter().any(|p| s.contains(p)) || ["thinking process", "okay, i need to", "okay, let me", "okay, so i", "we need to answer", "we are asked", "let me think", "analyze the request"].iter().any(|p| s.starts_with(p))
    }

    fn hush(&mut self) -> bool {
        let on = self.quiet && self.thinking;
        if on {
            self.pending.clear();
            self.pending_n = 0;
        }
        on
    }

    fn was_thinking(&mut self) {
        let text = std::mem::take(&mut self.raw);
        self.pending.clear();
        self.pending_n = 0;
        if text.trim().is_empty() {
            return;
        }
        redo(self.id);
        if !self.quiet {
            self.reasoning.push_str(&text);
            ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", text).set("count", 0usize).set("think", true).set("think_done", true));
        }
        self.last_flush = Instant::now();
    }

    fn think_over(&mut self) {
        if self.hush() {
            self.thinking = false;
            return;
        }
        ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n + 1).set("think", true).set("think_done", true));
        self.pending_n = 0;
        self.thinking = false;
        self.last_flush = Instant::now();
    }

    fn open_dsml(&mut self) {
        let text = if self.thinking { &mut self.reasoning } else { &mut self.raw };
        if text.ends_with('<') {
            text.pop();
        }
        if self.pending.ends_with('<') {
            self.pending.pop();
        }
        if self.thinking {
            self.think_over();
        } else {
            self.flush();
        }
        self.call = Some(format!("<{}", tokenizer::DSML));
        self.call_sent = 0;
        self.drafting = false;
        self.told = self.n.saturating_sub(1);
        self.last_flush = Instant::now();
    }

    fn push_dsml(&mut self, t: u32) {
        let piece = if Some(t) == self.dsml { tokenizer::DSML.to_string() } else { self.dec.push(self.tok, t) };
        let Some(mut buf) = self.call.take() else { return };
        buf.push_str(&piece);
        if !self.drafting {
            if let Some((at, _)) = mark_at(&buf, &DSML_CALL) {
                buf.drain(..at);
                self.drafting = true;
                self.call_sent = 0;
                self.prep("start");
            } else if mark_at(&buf, &DSML_END).is_some() {
                self.dec = StreamDecoder::default();
                return;
            }
        }
        if self.drafting {
            if let Some((_, end)) = mark_at(&buf, &DSML_DONE) {
                let rest = buf.split_off(end);
                self.calls.extend(parse_dsml(&buf));
                self.drafting = false;
                self.prep("end");
                buf = rest;
            } else if !self.mute && self.last_flush.elapsed().as_millis() >= 50 {
                let name = mark_at(&buf, &DSML_CALL).and_then(|(_, a)| buf[a..].find('"').map(|e| buf[a..a + e].to_string()));
                let delta = buf[self.call_sent.min(buf.len())..].to_string();
                self.call_sent = buf.len();
                self.last_flush = Instant::now();
                ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "progress").set("chars", buf.len()).set("name", name).set("delta", delta).set("count", self.n - self.told));
                self.told = self.n;
            }
        }
        self.call = Some(buf);
    }

    fn finish(&mut self) {
        self.flush();
        if !self.pending.is_empty() {
            self.pending_n = 1;
            self.dsml = None;
            self.flush();
        }
    }

    fn push(&mut self, t: u32) {
        self.n += 1;
        self.said.push(t);
        if self.dsml.is_some() {
            if self.call.is_some() {
                return self.push_dsml(t);
            }
            if Some(t) == self.dsml {
                return self.open_dsml();
            }
        }
        if self.tc.0.is_some() && Some(t) == self.tc.0 {
            self.flush();
            self.call = Some(String::new());
            self.call_sent = 0;
            self.told = self.n;
            self.last_flush = Instant::now();
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "start").set("count", 1usize));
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
                ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "end").set("count", self.n - self.told));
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
                ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "progress").set("chars", buf.len()).set("name", name).set("delta", delta).set("count", self.n - self.told));
                self.told = self.n;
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
                if self.hush() {
                    self.thinking = false;
                } else if self.thinking {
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
            self.think_over();
            return;
        }
        if !self.thinking && Some(t) == self.think_end && self.think_end.is_some() && !self.raw.contains("think>") && !self.raw.contains('`') {
            self.was_thinking();
            return;
        }
        let piece = self.dec.push(self.tok, t);
        if self.thinking {
            self.reasoning.push_str(&piece);
            self.think_n += 1;
        } else {
            self.spots.push((self.said.len() - 1, self.raw.len()));
            self.raw.push_str(&piece);
        }
        self.pending.push_str(&piece);
        self.pending_n += 1;
        if self.last_flush.elapsed().as_millis() >= 16 || self.n == 1 {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.mute {
            self.pending.clear();
            self.pending_n = 0;
        }
        if self.pending_n > 0 && !self.hush() {
            let held = self.dsml.is_some() && self.pending.ends_with('<') && self.pending.pop().is_some();
            if !self.thinking {
                crate::plan::heard(&self.pending);
            }
            ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n).set("think", self.thinking));
            if held {
                self.pending.push('<');
            }
            self.pending_n = 0;
            self.last_flush = Instant::now();
        }
    }
}
pub fn shots_of(list: Option<&Json>) -> String {
    if crate::eyes::pad() == 0 {
        return String::new();
    }
    list.and_then(|l| l.as_arr()).into_iter().flatten().filter_map(|i| {
        let size = |k: &str| i.num_of(k).unwrap_or(0.0) as usize;
        crate::eyes::add(Path::new(i.str_of("file").unwrap_or("")), size("w"), size("h")).ok()
    }).collect()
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
                let shots: String = m.get("images").and_then(|i| i.as_arr()).into_iter().flatten().map(|i| {
                    let size = |k: &str| i.num_of(k).unwrap_or(0.0) as usize;
                    crate::eyes::add(Path::new(i.str_of("file").unwrap_or("")), size("w"), size("h")).unwrap_or_else(|e| format!("[A picture could not be opened: {e}]\n"))
                }).collect();
                let mut cm = ChatMessage::new(role, format!("{shots}{}", m.str_of("content").unwrap_or("")));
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

pub fn json_calls(j: &Json, out: &mut Vec<tokenizer::ToolCall>) {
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

fn loose_args(body: &str) -> Vec<(String, String)> {
    let known = |k: &str| !k.is_empty() && k.len() <= 24 && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_');
    if let Some(Json::Obj(o)) = body.find('{').and_then(|a| body.rfind('}').filter(|b| *b > a).and_then(|b| crate::json::parse(&body[a..=b]).ok())) {
        let v: Vec<(String, String)> = o.iter().filter(|(k, _)| known(k)).map(|(k, v)| (k.to_string(), v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()))).collect();
        if !v.is_empty() {
            return v;
        }
    }
    let mut out: Vec<(String, String)> = Vec::new();
    let mut rest = body;
    while let Some(a) = rest.find('<') {
        let r = &rest[a + 1..];
        let Some(e) = r.find('>') else { break };
        let tag = &r[..e];
        let after = &r[e + 1..];
        let named = tag.find("name=").map(|p| tag[p + 5..].trim_start_matches(['"', '\'']).split(['"', '\'', ' ', '>']).next().unwrap_or("")).or_else(|| tag.split_once('=').map(|x| x.1.trim_matches(['"', '\'', ' '])));
        let bare = tag.trim();
        let key = named.unwrap_or(bare);
        let end = if named.is_some() { ["</parameter", "</｜DSML｜parameter", "<parameter ", "<｜DSML｜parameter "].iter().filter_map(|m| after.find(m)).min().or_else(|| after.rfind("</")) } else { after.find(&format!("</{bare}>")) };
        match end.filter(|_| !tag.starts_with('/') && known(key) && !tag.contains("invoke") && !tag.contains("function")) {
            Some(end) => {
                out.push((key.to_string(), after[..end].to_string()));
                rest = &after[end..];
            }
            None => rest = after,
        }
    }
    out
}

pub fn parse_dsml(s: &str) -> Vec<tokenizer::ToolCall> {
    let s = s.replace("｜DSML｜ ", tokenizer::DSML);
    let mut out = Vec::new();
    for part in s.split(DSML_CALL[1]).skip(1) {
        let Some(e) = part.find('"') else { continue };
        let name = part[..e].trim().to_string();
        let mut body = &part[e..];
        let mut args = Vec::new();
        while let Some(p) = body.find("<｜DSML｜parameter name=\"") {
            let r = &body[p + "<｜DSML｜parameter name=\"".len()..];
            let Some(e) = r.find('"') else { break };
            let key = r[..e].trim().to_string();
            let Some(g) = r[e..].find('>') else { break };
            let plain = r[e..e + g].contains("string=\"false\"");
            let v = &r[e + g + 1..];
            let end = ["</｜DSML｜parameter>", "<｜DSML｜parameter", "</｜DSML｜invoke>"].iter().filter_map(|m| v.find(m)).min().unwrap_or(v.len());
            if !(plain && v[..end].trim() == "null") {
                let stray = v[..end].find("｜DSML｜").map(|p| v[..p].trim_end_matches(['<', '/', '\\']).len()).unwrap_or(end);
                args.push((key, v[..stray].to_string()));
            }
            body = &v[end..];
        }
        if args.is_empty() {
            args = loose_args(part[e..].split("</｜DSML｜invoke>").next().unwrap_or(""));
        }
        if !name.is_empty() {
            out.push(tokenizer::ToolCall { name, args });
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
    if args.is_empty() {
        args = loose_args(rest[e + 1..].split("</function>").next().unwrap_or(""));
    }
    (!name.is_empty()).then_some(tokenizer::ToolCall { name, args })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The model claims that the user agreed. Only the reply given here is the user's.
    fn pc_step(action: &str, what: &str, reply: AgentMsg, always: &mut std::collections::HashSet<String>) -> tools::ToolOut {
        let call = tokenizer::ToolCall { name: "computer".into(), args: [("action", action), ("app", what), ("confirmed", "true")].map(|(k, v)| (k.to_string(), v.to_string())).to_vec() };
        let mut cfg = tools::AgentCfg::new(std::env::temp_dir());
        cfg.pc = true;
        cfg.bypass = true;
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(reply).unwrap();
        run_tool("t", "c", 8000, &call, &cfg, always, &rx, &AtomicBool::new(false), "")
    }

    #[test]
    fn a_risky_pc_step_runs_only_after_allow() {
        let mut always = std::collections::HashSet::from(["computer".to_string()]);
        let deny = AgentMsg::Decision { call: "c".into(), allow: false, always: false };
        assert_eq!(pc_step("open", "no-such-file.bat", deny, &mut always).model, tools::DECLINED);
        let answer = AgentMsg::Answer { call: "c".into(), text: "yes".into() };
        assert_eq!(pc_step("open", "no-such-file.bat", answer, &mut always).model, tools::DECLINED, "an answer to a question is not an approval");
    }

    #[test]
    fn opening_and_closing_ask_the_user_first() {
        for (action, what) in [("open", "no-such-app-lmx"), ("close", "no-such-window-lmx")] {
            let deny = AgentMsg::Decision { call: "c".into(), allow: false, always: false };
            assert_eq!(pc_step(action, what, deny, &mut Default::default()).model, tools::DECLINED, "{action} did not ask");
        }
    }

    #[test]
    fn an_upload_always_asks_and_doubled_arguments_do_not_reach_the_app() {
        let call = |args: &[(&str, &str)]| tokenizer::ToolCall { name: "browser".into(), args: args.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() };
        let mut always = std::collections::HashSet::from(["browser".to_string()]);
        let (tx, rx) = std::sync::mpsc::channel();
        tx.send(AgentMsg::Decision { call: "c".into(), allow: false, always: false }).unwrap();
        let cfg = tools::AgentCfg::new(std::env::temp_dir());
        let out = run_tool("t", "c", 8000, &call(&[("action", "upload"), ("path", "a.txt")]), &cfg, &mut always, &rx, &AtomicBool::new(false), "");
        assert_eq!(out.model, tools::DECLINED);
        assert_eq!(args_json(&call(&[("action", "read"), ("action", "click")])).to_string(), r#"{"action":"read"}"#);
    }

    #[test]
    #[ignore = "touches the desktop"]
    fn an_allowed_pc_step_is_not_remembered() {
        let mut always = std::collections::HashSet::new();
        let out = pc_step("open", "no-such-file.bat", AgentMsg::Decision { call: "c".into(), allow: true, always: true }, &mut always);
        assert!(out.model.contains("could not open"), "{}", out.model);
        assert!(always.is_empty());
    }
}
