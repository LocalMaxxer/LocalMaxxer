mod crew;
mod engram;
mod io;
mod grammar;
mod remark;
mod scene;
mod live;
mod lut;
mod maths;
mod q4k;
mod standin;
mod talk;
mod tiers;

use crate::ipc;
use crate::os;
use live::{Live, Setup, Snap, NB, NG};
use std::path::{Path, PathBuf};
use std::sync::Arc;
pub use io::Aligned;
pub use live::STOPPED;
pub use maths::{LAYERS, NEXP};
pub use talk::{Dice, Words, Writer};

pub const ARCH: &str = "deepseek41";
pub const STANDINS: &str = "standins.bin";
pub const DRAFTER: &str = "drafter.bin";
const PACK: &str = "dense";
const CORE: &[u8] = include_bytes!("lists/core.bin");
const HEAT: &[u8] = include_bytes!("lists/heat.bin");
const SENSE: &[u8] = include_bytes!("lists/sense.bin");
const KITS: [&[u8]; 7] = [include_bytes!("lists/page.bin"), include_bytes!("lists/script.bin"), include_bytes!("lists/py.bin"), include_bytes!("lists/js.bin"), include_bytes!("lists/c.bin"), include_bytes!("lists/sh.bin"), include_bytes!("lists/sql.bin")];
const AHEAD: usize = 24;
const OPENING: &str = "opening.bin";
const STARTS: &str = "starts.bin";
const BASES: usize = 3;
const TAIL: usize = 12;
const MARK_AFTER: usize = 200;
const UNDO: usize = 240;
const REPLAY: usize = 160;
const WINDOW: usize = 128;
const MAGIC: &[u8; 8] = b"LMXDS002";
const GIB: u64 = 1 << 30;
const SPARE: u64 = if cfg!(target_os = "linux") { 800 << 20 } else { 400 << 20 };
const LEAST_VRAM: u64 = 6 * GIB + GIB / 2;

pub fn fits(vram: u64) -> bool {
    vram >= LEAST_VRAM && can_run()
}

pub fn most_context(vram: u64) -> usize {
    const FIXED: u64 = 5_470_000_000;
    const EXPERTS: u64 = 600_000_000;
    let fit = vram.saturating_sub(FIXED + EXPERTS + SPARE) as usize / live::PER_TOKEN;
    let step = fit.max(1).ilog2();
    let (low, half) = (1usize << step, 3usize << step.saturating_sub(1));
    (if half <= fit { half } else { low }).clamp(16384, 1 << 20)
}

struct Mark {
    base: bool,
    skim: bool,
    snap: Arc<Snap>,
}

pub struct Deep {
    pub live: Live,
    marks: Vec<Mark>,
    opening: Vec<Arc<Snap>>,
    kept: Vec<Arc<Snap>>,
    away: Vec<Arc<Snap>>,
    partial: Option<Arc<Snap>>,
    core: Vec<u32>,
    pub words: Arc<Words>,
    dir: PathBuf,
}

fn can_run() -> bool {
    crate::simd::ready()
}

fn ram_for_experts(vram: u64) -> (usize, u64) {
    if cfg!(target_os = "macos") {
        // Unified memory: GPU VRAM and CPU RAM share one physical pool.
        // Reserve a bounded RAM/Loft tier for SSD streaming and pinned core experts,
        // and deduct it from the GPU VRAM budget so total allocations stay within vram.
        let headroom = vram.saturating_sub(LEAST_VRAM);
        let max_ram = vram.saturating_sub(5 * GIB + GIB / 2).max(3 * GIB / 2);
        let ram = (headroom / 4).clamp(3 * GIB / 2, 8 * GIB).min(max_ram);
        return (ram as usize, vram.saturating_sub(ram));
    }
    let Some(m) = os::memory_status() else { return (2 * GIB as usize, vram) };
    let keep = (3 * GIB).max(m.total / 10);
    (m.avail.saturating_sub(keep).clamp(3 * GIB / 2, 120 * GIB) as usize, vram)
}

fn floats(b: &[u8]) -> Vec<f32> {
    b.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()
}

fn layered(v: &[f32]) -> Vec<f32> {
    let mut o = v.to_vec();
    for l in o.chunks_mut(NEXP) {
        let s: f32 = l.iter().sum();
        l.iter_mut().for_each(|x| *x *= 6.0 / s.max(1e-30));
    }
    o
}

impl Deep {
    pub fn open(file: &Path, gpu: usize, vram: u64, context: usize, usage: Option<Vec<f32>>, tok: &crate::tokenizer::Tokenizer, turbo: bool) -> Result<Deep, String> {
        if !can_run() {
            return Err("DeepSeek needs a processor with AVX2, which almost every PC made since 2014 has.".into());
        }
        if vram < LEAST_VRAM {
            return Err("DeepSeek needs a graphics card with 8 GB of free memory. Close games and other apps that use the graphics card, then try again.".into());
        }
        let dir = file.parent().ok_or("no model folder")?.to_path_buf();
        let st = Arc::new(io::Store::open(&dir)?);
        let sins = turbo.then(|| standin::Standins::load(&dir.join(STANDINS))).flatten();
        if turbo && sins.is_none() {
            ipc::log("info", "DeepSeek: standins.bin is missing, so every expert has to be read and answers will be slow");
        }
        let (ram, gpu_vram) = ram_for_experts(vram);
        let o = Setup { gpu, cap: context.min(most_context(gpu_vram)).next_multiple_of(256), ram, vram: gpu_vram, spare: SPARE, readers: 4, drafter: turbo.then(|| dir.join(DRAFTER)) };
        let size = (0..LAYERS).flat_map(|l| st.parts(l, 0)).map(|p| p.len).sum::<usize>() / LAYERS;
        let mut live = Live::new(st, sins, &dir.join(PACK), &o)?;
        live.sense = floats(SENSE);
        live.equip(KITS.iter().map(|b| b.chunks_exact(4).map(|c| (u16::from_le_bytes([c[0], c[1]]) as u32, u16::from_le_bytes([c[2], c[3]]) as f32 / 65535.0)).collect()).collect());
        let core: Vec<u32> = CORE.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]]) as u32).take(ram / 4 / size).collect();
        let core: Vec<u32> = live.weigh().into_iter().chain(core).collect();
        live.tiers.root(&core);
        let prior = layered(&floats(HEAT));
        let seen = usage.filter(|u| u.len() == LAYERS * NEXP);
        live.heat = match &seen {
            Some(u) => {
                let n: f32 = u[..NEXP].iter().sum();
                let w = 0.5 * n / (n + 2000.0);
                prior.iter().zip(layered(u)).map(|(a, b)| a * (1.0 - w) + b * w).collect()
            }
            None => prior,
        };
        if let Some(u) = seen {
            live.used = u;
        }
        let mut d = Deep { live, marks: Vec::new(), opening: Vec::new(), kept: if turbo { read_starts(&dir.join(STARTS)) } else { Vec::new() }, away: Vec::new(), partial: None, core, words: Arc::new(Words::new(tok)), dir };
        d.recall_starts();
        while d.live.warm(16)? > 0 {}
        Ok(d)
    }

    pub fn lane(&mut self, turbo: bool) {
        if turbo != self.live.plain() {
            return;
        }
        self.live.real(!turbo);
        if turbo == self.live.plain() {
            return;
        }
        std::mem::swap(&mut self.kept, &mut self.away);
        if !turbo {
            self.marks.clear();
            self.partial = None;
            self.live.reset();
        }
        ipc::log("info", format!("DeepSeek Turbo is {}", if turbo { "on" } else { "off" }));
    }

    pub fn context(&self) -> usize {
        self.live.cap
    }

    pub fn usage(&self) -> (usize, usize, Vec<f32>) {
        let n: f32 = self.live.used[..NEXP].iter().sum();
        let f = if n > 20_000.0 { 20_000.0 / n } else { 1.0 };
        (LAYERS, NEXP, self.live.used.iter().map(|v| v * f).collect())
    }

    pub fn has_base(&self, ids: &[u32]) -> bool {
        self.marks.iter().any(|m| m.base && !m.skim && m.snap.toks == ids) || self.kept.iter().any(|s| s.toks == ids)
    }

    pub fn prepare(&mut self, ids: &[u32]) -> Result<usize, String> {
        let most = ids.len().saturating_sub(1);
        let v = &mut self.live;
        let same = v.toks.iter().zip(&ids[..most]).take_while(|(a, b)| a == b).count();
        let to = if same < v.pos { same & !1 } else { same };
        let near = v.pos == to || v.pos - to <= UNDO && (v.fresh == 0 || to >= v.fresh + WINDOW);
        let best = self.marks.iter().map(|m| &m.snap).chain(&self.opening).chain(&self.kept).filter(|s| s.toks.len() <= most && ids.starts_with(&s.toks)).max_by_key(|s| s.toks.len()).cloned();
        if near && to > 0 && best.as_ref().map(|b| to >= b.toks.len()).unwrap_or(true) {
            v.back(v.pos - to);
            return Ok(to);
        }
        if let Some(b) = best {
            match v.load(&b) {
                Ok(()) => return Ok(v.pos),
                Err(e) => ipc::log("error", format!("DeepSeek: {e}")),
            }
        }
        v.reset();
        Ok(0)
    }

    pub fn read(&mut self, ids: &[u32], want: bool, tell: &mut dyn FnMut(usize)) -> Result<Vec<f32>, String> {
        self.live.reading = true;
        self.live.listen();
        self.live.fore = self.live.pos + ids.len() + AHEAD;
        self.live.trust.clear();
        self.live.joined.clear();
        let r = self.read_on(ids, want, tell);
        self.live.reading = false;
        r
    }

    fn read_on(&mut self, ids: &[u32], want: bool, tell: &mut dyn FnMut(usize)) -> Result<Vec<f32>, String> {
        let tail = if want { TAIL.min(ids.len()) } else { 0 };
        let start = self.live.pos;
        let quick = !self.live.careful && !self.live.plain();
        let mut lg = Vec::new();
        let mut marked = false;
        while self.live.pos < start + ids.len() {
            let at = self.live.pos - start;
            let left = ids.len() - at;
            if quick && self.live.pos == 0 && left > REPLAY + 4 * NG {
                self.live.step(&ids[at..at + 2], false)?;
                tell(at + 2);
                if (self.live.stop)() {
                    return Err(STOPPED.into());
                }
                continue;
            }
            if quick && self.live.pos > 0 && self.live.pos % 2 == 0 && left > REPLAY + 2 * NG {
                let mut n = (left - REPLAY).min(NB) & !1;
                if self.live.whole {
                    let all = (left - REPLAY).min(live::WIDE * NB) & !1;
                    n = if all % NB <= NG { all - all % NB } else { all };
                    if n == 0 {
                        n = all;
                    }
                    self.live.study(&ids[at..at + n])?;
                } else {
                    self.live.skim(&ids[at..at + n])?;
                }
                tell(at + n);
                if (self.live.stop)() {
                    return Err(STOPPED.into());
                }
                continue;
            }
            let n = if left > tail + 2 * NG {
                if self.live.pos % 2 == 1 { 1 } else { (left - tail).min(NB) & !1 }
            } else {
                left.min(NG)
            };
            if want && !marked && left <= tail + 2 * NG && at > MARK_AFTER {
                marked = true;
                self.mark(false)?;
            }
            lg = self.live.step(&ids[at..at + n], want && at + n == ids.len())?;
            tell(at + n);
            if (self.live.stop)() && at + n < ids.len() {
                return Err(STOPPED.into());
            }
        }
        Ok(lg)
    }

    pub fn read_base(&mut self, ids: &[u32], tell: &mut dyn FnMut(usize)) -> Result<(), String> {
        self.live.careful = true;
        let r = self.read(ids, false, tell);
        self.live.careful = false;
        if let Err(e) = r {
            if e == STOPPED && self.live.pos > 0 {
                self.partial = Some(Arc::new(self.live.save()?));
            }
            return Err(e);
        }
        self.partial = None;
        self.put(true, false)
    }

    pub fn learn(&mut self, ids: &[u32]) -> Result<usize, String> {
        self.mark(false)?;
        let best = self.marks.iter().filter(|m| m.base && !m.skim).map(|m| &m.snap).chain(&self.opening).chain(&self.kept).chain(&self.partial).filter(|s| ids.starts_with(&s.toks)).max_by_key(|s| s.toks.len()).cloned();
        self.live.reset();
        if let Some(b) = best {
            self.live.load(&b)?;
        }
        let at = self.live.pos;
        self.read_base(&ids[at..], &mut |_| {})?;
        Ok(ids.len() - at)
    }

    pub fn snap(&mut self) -> Result<Arc<Snap>, String> {
        self.live.save().map(Arc::new)
    }

    pub fn open_with(&mut self, first: &[u32]) -> Result<(), String> {
        if !self.opening.is_empty() {
            return Ok(());
        }
        let p = self.dir.join(OPENING);
        let old = read_starts(&p);
        if old.len() == first.len() && old.iter().enumerate().all(|(i, s)| s.toks == first[..=i]) {
            self.opening = old;
            return Ok(());
        }
        if self.live.pos > 0 {
            return Ok(());
        }
        for k in first {
            self.live.step(&[*k], false)?;
            self.opening.push(Arc::new(self.live.save()?));
        }
        let list = self.opening.clone();
        std::thread::spawn(move || {
            let tmp = p.with_extension("new");
            if write_starts(&list, &tmp).is_ok() {
                let _ = std::fs::rename(&tmp, &p);
            }
        });
        Ok(())
    }

    pub fn mark(&mut self, base: bool) -> Result<(), String> {
        self.put(base, base)
    }

    fn put(&mut self, base: bool, skim: bool) -> Result<(), String> {
        let skim = skim || self.live.fresh > 0;
        if base && !skim {
            let toks = &self.live.toks;
            self.marks.retain(|m| !m.skim || m.snap.toks != *toks);
        }
        if self.live.pos == 0 || self.marks.iter().any(|m| m.snap.toks == self.live.toks && (m.base || !base)) {
            return Ok(());
        }
        let snap = Arc::new(self.live.save()?);
        let most = if base { BASES } else { 1 };
        while self.marks.iter().filter(|m| m.base == base).count() >= most {
            let Some(i) = self.marks.iter().position(|m| m.base == base) else { break };
            self.marks.remove(i);
        }
        if base && !skim {
            let (s, dir) = (snap.clone(), self.dir.clone());
            std::thread::spawn(move || keep_start(&s, &dir));
        }
        self.marks.push(Mark { base, skim, snap });
        Ok(())
    }

    fn recall_starts(&mut self) {
        for (_, p) in starts(&self.dir) {
            match read_start(&p) {
                Some(s) if s.toks.len() < self.live.cap => self.marks.push(Mark { base: true, skim: false, snap: Arc::new(s) }),
                _ => {
                    let _ = std::fs::remove_file(&p);
                }
            }
        }
    }

    pub fn to_warm(&self) -> usize {
        self.live.tiers.filled().1 >> 20
    }

    pub fn fill_ram(&self) -> impl FnMut() -> Option<usize> {
        let heat = self.live.by_heat();
        let mut core = vec![false; LAYERS * NEXP];
        self.core.iter().for_each(|k| core[*k as usize] = true);
        let (first, rest): (Vec<_>, Vec<_>) = heat.into_iter().partition(|p| core[p.0 as usize]);
        let list: Vec<(u32, f32)> = first.into_iter().chain(rest).collect();
        let tiers = self.live.tiers.clone();
        let mut at = 0;
        move || {
            let (used, goal) = tiers.filled();
            if tiers.stopped() || used > goal {
                return None;
            }
            if !tiers.idle() {
                return Some(used >> 20);
            }
            if at >= list.len() {
                return None;
            }
            let c = &list[at..(at + 64).min(list.len())];
            at += c.len();
            let soon: Vec<(u32, f32)> = c.iter().enumerate().map(|(i, p)| (p.0, 2e3 - i as f32)).collect();
            tiers.hint(&soon, c);
            Some(used >> 20)
        }
    }
}

fn starts(dir: &Path) -> Vec<(std::time::SystemTime, PathBuf)> {
    let mut v: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(dir)
        .map(|rd| rd.flatten().filter(|e| e.file_name().to_string_lossy().starts_with("start-") && e.file_name().to_string_lossy().ends_with(".bin")).filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect())
        .unwrap_or_default();
    v.sort();
    v
}

fn sum(d: &[u8]) -> u64 {
    d.chunks(8).fold(0xcbf2_9ce4_8422_2325u64, |h, c| {
        let mut b = [0u8; 8];
        b[..c.len()].copy_from_slice(c);
        (h ^ u64::from_le_bytes(b)).wrapping_mul(0x0000_0100_0000_01b3).rotate_left(23)
    })
}

fn packed_start(s: &Snap) -> Vec<u8> {
    let mut b = Vec::with_capacity(s.data.len() + s.toks.len() * 4 + LAYERS * maths::DIM * 4 + 64);
    b.extend_from_slice(MAGIC);
    b.extend_from_slice(&(s.toks.len() as u64).to_le_bytes());
    b.extend_from_slice(&(s.start.len() as u64).to_le_bytes());
    b.extend_from_slice(&(s.data.len() as u64).to_le_bytes());
    s.toks.iter().for_each(|t| b.extend_from_slice(&t.to_le_bytes()));
    s.start.iter().flatten().for_each(|v| b.extend_from_slice(&v.to_le_bytes()));
    b.extend_from_slice(&s.data);
    let h = sum(&b);
    b.extend_from_slice(&h.to_le_bytes());
    b
}

pub fn write_starts(list: &[Arc<Snap>], p: &Path) -> Result<(), String> {
    let mut b = Vec::new();
    for s in list {
        let one = packed_start(s);
        b.extend_from_slice(&(one.len() as u64).to_le_bytes());
        b.extend_from_slice(&one);
    }
    std::fs::write(p, &b).map_err(|e| format!("cannot write {}: {e}", p.display()))
}

fn read_starts(p: &Path) -> Vec<Arc<Snap>> {
    let b = std::fs::read(p).unwrap_or_default();
    let mut v = Vec::new();
    let mut r = &b[..];
    while r.len() > 8 {
        let n = u64::from_le_bytes(r[..8].try_into().unwrap_or_default()) as usize;
        let Some(one) = r[8..].get(..n) else { break };
        v.extend(parse_start(one).map(Arc::new));
        r = &r[8 + n..];
    }
    v
}

fn write_start(s: &Snap, p: &Path) -> bool {
    let b = packed_start(s);
    let tmp = p.with_extension("new");
    std::fs::write(&tmp, &b).is_ok() && std::fs::rename(&tmp, p).is_ok()
}

fn keep_start(s: &Snap, dir: &Path) {
    let name: Vec<u8> = s.toks.iter().flat_map(|t| t.to_le_bytes()).collect();
    if write_start(s, &dir.join(format!("start-{:016x}.bin", sum(&name)))) {
        let v = starts(dir);
        for (_, old) in v.iter().rev().skip(BASES) {
            let _ = std::fs::remove_file(old);
        }
    }
}

fn read_start(p: &Path) -> Option<Snap> {
    parse_start(&std::fs::read(p).ok()?)
}

fn parse_start(b: &[u8]) -> Option<Snap> {
    if b.len() < 40 || &b[..8] != MAGIC {
        return None;
    }
    let (body, tail) = b.split_at(b.len() - 8);
    if sum(body) != u64::from_le_bytes(tail.try_into().ok()?) {
        return None;
    }
    let n = |i: usize| u64::from_le_bytes(body[8 + i * 8..16 + i * 8].try_into().unwrap_or_default()) as usize;
    let (t, s, d) = (n(0) * 4, n(1) * maths::DIM * 4, n(2));
    if body.len() != 32 + t + s + d || n(1) != LAYERS {
        return None;
    }
    let word = |c: &[u8]| [c[0], c[1], c[2], c[3]];
    let toks = body[32..32 + t].chunks_exact(4).map(|c| u32::from_le_bytes(word(c))).collect();
    let start = body[32 + t..32 + t + s].chunks_exact(maths::DIM * 4).map(|l| l.chunks_exact(4).map(|c| f32::from_le_bytes(word(c))).collect()).collect();
    Some(Snap { toks, fresh: 0, start, data: body[32 + t + s..].to_vec() })
}

pub fn pack(dir: &Path, tell: &mut dyn FnMut(usize, usize)) -> Result<(), String> {
    let st = io::Store::open(dir)?;
    let to = dir.join(PACK);
    std::fs::create_dir_all(&to).map_err(|e| format!("cannot create {}: {e}", to.display()))?;
    let names = live::packed_names();
    for (i, n) in names.iter().enumerate() {
        tell(i, names.len());
        live::packed(&st, n, &to)?;
    }
    tell(names.len(), names.len());
    Ok(())
}
