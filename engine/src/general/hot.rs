use super::cpu::{self, Groups};
use super::flow::*;
use super::porter::{Attic, Chore, Home, Porter, Room, Trip, HALL};
use super::spec::{Ffn, Files, Spec, W};
use super::vk::{Card, Gw, B};
use crate::gpu::Push;
use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicUsize, Ordering::Relaxed};
use std::sync::Arc;

struct Place {
    kind: u32,
    off: usize,
    rows: usize,
    cols: usize,
}

struct Shelf {
    parts: Vec<Place>,
    base: Vec<B>,
    owner: Vec<Option<usize>>,
    at: HashMap<usize, usize>,
    due: Vec<bool>,
}

pub struct Near {
    ne: usize,
    bit: Vec<AtomicBool>,
    held: Vec<AtomicU32>,
    cap: Vec<AtomicU32>,
    pub inbox: std::sync::Mutex<Vec<(usize, usize, Room)>>,
    pub attic: std::sync::Mutex<Attic>,
}

impl Near {
    pub fn new(layers: usize, ne: usize) -> Near {
        Near { ne, bit: (0..layers * ne).map(|_| AtomicBool::new(false)).collect(), held: (0..layers).map(|_| AtomicU32::new(0)).collect(), cap: (0..layers).map(|_| AtomicU32::new(u32::MAX)).collect(), inbox: Default::default(), attic: Default::default() }
    }

    pub fn has(&self, l: usize, e: usize) -> bool {
        self.bit[l * self.ne + e].load(Relaxed)
    }

    pub fn keep(&self, l: usize, e: usize) {
        if !self.bit[l * self.ne + e].swap(true, Relaxed) {
            self.held[l].fetch_add(1, Relaxed);
        }
    }

    pub fn leave(&self, l: usize, e: usize) {
        if self.bit[l * self.ne + e].swap(false, Relaxed) {
            self.held[l].fetch_sub(1, Relaxed);
        }
    }

    pub fn full(&self) {
        for (c, h) in self.cap.iter().zip(&self.held) {
            c.store(h.load(Relaxed).max(8), Relaxed);
        }
    }

    pub fn squeeze(&self, by: f32) {
        for (c, h) in self.cap.iter().zip(&self.held) {
            let now = c.load(Relaxed).min(h.load(Relaxed));
            c.store((now as f32 * by).max(8.0) as u32, Relaxed);
        }
    }

    fn tight(&self, l: usize) -> bool {
        self.cap[l].load(Relaxed) != u32::MAX
    }

    fn over(&self, l: usize) -> bool {
        self.held[l].load(Relaxed) > self.cap[l].load(Relaxed)
    }

    pub fn many(&self) -> u32 {
        self.held.iter().map(|h| h.load(Relaxed)).sum()
    }
}

pub struct Hot {
    shelves: Vec<Option<Shelf>>,
    pub use_of: Vec<Vec<f32>>,
    quick: Vec<Vec<f32>>,
    pub total: Vec<Vec<f32>>,
    habit: Vec<Vec<f32>>,
    pub near: Arc<Near>,
    pub cold: u64,
    pub back: u64,
    pub trips: u64,
    porter: Option<Porter>,
    homes: Vec<HashMap<usize, Room>>,
    ws: Vec<Vec<W>>,
    idle: Vec<Room>,
    largest: usize,
    lent: Vec<(usize, usize, usize)>,
    reach: usize,
    ticks: u32,
    xs: B,
    mid: B,
    out: B,
    tab: B,
    tab_at: usize,
    y_at: usize,
    area: Option<B>,
    pairs: usize,
    moved: usize,
    pub hits: u64,
    pub asks: u64,
    pub spent: [f64; 4],
    pub since: Option<std::time::Instant>,
    ahead: Option<(usize, Vec<usize>)>,
    soft: Vec<f32>,
    pace: f32,
    rate: f32,
    own: f32,
    lift: f32,
    trip: f32,
    turn: usize,
}

pub struct Rest {
    groups: Groups,
    swaps: Vec<(usize, usize)>,
    x: Vec<f32>,
    mine: bool,
}

const QUICK: f32 = 0.97;
const DECAY: f32 = 0.997;
const LONG: f32 = 0.9998;
const HABIT: f32 = 60.0;
const ALONE_HERE: f32 = 1.4;
const GOES_BACK: f32 = 0.0;
const GAIN: f32 = 1.5;
const IDLE: usize = 32;
const SHORT: usize = 3072;

pub static LAST_FAR: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

pub fn clock() -> u64 {
    static T: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
    T.get_or_init(std::time::Instant::now).elapsed().as_millis() as u64 + 1000
}

const AREA: usize = 60 << 20;
pub const MANY: usize = 96;

fn parts_of(files: &Files, l: usize) -> Vec<W> {
    ["ffn_gate", "ffn_up", "ffn_down"].iter().filter_map(|n| files.get(&format!("blk.{l}.{n}_exps.weight"))).collect()
}

const SIDES: [&str; 3] = ["gate", "up", "down"];

fn side_name(l: usize, part: usize) -> String {
    format!("blk.{l}.ffn_{}_exps.bias", SIDES[part])
}

fn tilt(card: &mut Card, l: usize, part: usize, e: usize, y: u64, many: usize, len: usize) {
    let Some(b) = card.v.get(&side_name(l, part)).copied() else { return };
    let p = Push::new().addr(y).addr(b + (e * len * 4) as u64).addr(y).u32((many * len) as u32).u32(0).u32(BIAS).u32(0).f32(1.0).f32(0.0).u32(len as u32).u32(len as u32).u32(len as u32).u32(len as u32);
    card.g.dispatch("g_ew", &p, (many * len).div_ceil(256) as u32);
}

fn tilted(card: &Card, l: usize) -> bool {
    (0..3).any(|p| card.v.contains_key(&side_name(l, p)))
}

pub fn expert_bytes(files: &Files, sp: &Spec, l: usize) -> usize {
    parts_of(files, l).iter().map(|w| (w.rows / sp.moe.n * w.row_bytes + 31) & !15).sum()
}

pub fn build(card: &mut Card, sp: &Spec, budget: u64) -> Result<(), String> {
    let files = card.files.clone();
    let layers: Vec<usize> = (0..sp.layers.len()).filter(|l| sp.layers[*l].ffn == Ffn::Moe).collect();
    let first = parts_of(&files, layers[0]);
    let (cols, wide) = (first[0].cols, first.last().unwrap().rows / sp.moe.n);
    let pairs = 64 * sp.moe.used;
    let ask = |c: &mut Card, floats: usize| c.g.arena_alloc((floats * 4) as u64).map(|(a, b, o)| B { a, b, o });
    let xs = ask(card, pairs * cols)?;
    let mid = ask(card, pairs * sp.moe.ff * 2)?;
    let out = ask(card, pairs * wide)?;
    let tab = ask(card, 6 * pairs + card.batch + 64)?;
    let packs = pairs * cols.max(sp.moe.ff);
    card.grow_pack(packs)?;
    let largest = layers.iter().map(|l| expert_bytes(&files, sp, *l)).max().unwrap_or(0);
    let area = if card.batch >= MANY && largest * 2 < AREA { ask(card, AREA / 4).ok() } else { None };
    let one: u64 = layers.iter().map(|l| expert_bytes(&files, sp, *l) as u64).sum();
    let mut budget = budget;
    for l in layers.iter().copied() {
        for part in 0..3 {
            if let Some(w) = files.get(&side_name(l, part)) {
                let v = w.to_vec();
                card.put_vec(&side_name(l, part), &v)?;
                budget = budget.saturating_sub(4 * v.len() as u64);
            }
        }
    }
    let used = ((pairs * (cols + 2 * sp.moe.ff + wide)) * 4 + packs * 3 / 2) as u64 + if area.is_some() { AREA as u64 } else { 0 };
    let all = (budget.saturating_sub(used) / one.max(1)) as usize >= sp.moe.n;
    let used = used + if area.is_some() && !all { super::long::room(card, sp, budget) } else { 0 };
    let many = ((budget.saturating_sub(used) / one.max(1)) as usize).min(sp.moe.n);
    let host = card.g.host_buffer(((4 * pairs + card.batch + 64) * 4 + card.batch * wide * 4) as u64)?;
    card.hot_host = host;
    let y_at = (4 * pairs + card.batch + 64) * 4;
    let porter = if many < sp.moe.n { Porter::new(&mut card.g, largest).map_err(|e| crate::ipc::log("info", format!("experts move in line: {e}"))).ok() } else { None };
    let mut shelves: Vec<Option<Shelf>> = (0..sp.layers.len()).map(|_| None).collect();
    for l in layers.iter().copied() {
        let mut off = 0;
        let mut parts = Vec::new();
        for w in parts_of(&files, l) {
            let r = w.rows / sp.moe.n;
            parts.push(Place { kind: card.ready_for(w.ty)?, off, rows: r, cols: w.cols });
            off += (r * w.row_bytes + 31) & !15;
        }
        let mut base = Vec::new();
        for _ in 0..many {
            match card.g.arena_alloc(off as u64) {
                Ok((a, b, o)) => base.push(B { a, b, o }),
                Err(_) => break,
            }
        }
        shelves[l] = Some(Shelf { parts, owner: vec![None; base.len()], at: HashMap::new(), due: vec![false; base.len()], base });
    }
    let mut trip = f32::MAX;
    if let Some(a) = area {
        let some = vec![0u8; 1 << 20];
        for _ in 0..2 {
            card.g.flush_stage()?;
            card.g.begin();
            for i in 0..16u64 {
                card.g.stage(a.b, a.o + (i << 20), &[&some])?;
            }
            let t = std::time::Instant::now();
            card.g.submit_wait()?;
            card.g.stage_done();
            trip = trip.min(t.elapsed().as_secs_f32() * 1000.0 / 16.0 / (1 << 20) as f32 * largest as f32);
        }
        crate::ipc::log("info", format!("one expert takes {trip:.2} ms to the graphics card"));
    }
    let mut lent = Vec::new();
    let mut turn = 0;
    for (b, bytes, word) in if many < sp.moe.n { std::mem::take(&mut card.tails) } else { Vec::new() } {
        let mut end = bytes;
        loop {
            let l = layers[turn % layers.len()];
            let start = end.saturating_sub(expert_bytes(&files, sp, l)) & !255;
            if start / word < SHORT {
                break;
            }
            let s = shelves[l].as_mut().unwrap();
            if s.base.len() < sp.moe.n {
                lent.push((l, s.base.len(), start / word));
                s.base.push(B { a: b.a + start as u64, b: b.b, o: b.o + start as u64 });
                s.owner.push(None);
                s.due.push(false);
            }
            end = start;
            turn += 1;
        }
    }
    if !lent.is_empty() {
        crate::ipc::log("info", format!("{} more experts use the room of the long chat", lent.len()));
    }
    let mut shapes: Vec<Vec<Gw>> = Vec::new();
    for s in shelves.iter().flatten() {
        for p in &s.parts {
            let gw = s.base.iter().take(16).map(|b| Gw { own: None, kind: p.kind, qs: b.a + p.off as u64, rows: p.rows, cols: p.cols });
            match shapes.iter_mut().find(|v| (v[0].kind, v[0].rows, v[0].cols) == (p.kind, p.rows, p.cols)) {
                Some(v) => v.extend(gw),
                None => shapes.extend(Some(gw.collect::<Vec<_>>()).filter(|v| !v.is_empty())),
            }
        }
    }
    for all in &shapes {
        card.measure(all, xs, mid, (pairs * cols, pairs * sp.moe.ff * 2), false)?;
    }
    let blank = || (0..sp.layers.len()).map(|_| vec![0f32; sp.moe.n]).collect::<Vec<_>>();
    let near = Arc::new(Near::new(sp.layers.len(), sp.moe.n));
    card.hot = Some(Hot { shelves, use_of: blank(), quick: blank(), total: blank(), habit: blank(), near, cold: 0, back: 0, trips: 0, porter, homes: (0..sp.layers.len()).map(|_| HashMap::new()).collect(), ws: (0..sp.layers.len()).map(|l| parts_of(&files, l)).collect(), idle: Vec::new(), largest, lent, reach: 0, ticks: 0, xs, mid, out, tab, tab_at: 0, y_at, area, pairs, moved: 0, hits: 0, asks: 0, spent: [0.0; 4], since: None, ahead: None, soft: Vec::new(), pace: 0.25, rate: 0.25, own: 0.2, lift: 0.1, trip, turn: 0 });
    furnish(card, sp, &layers)
}

fn furnish(card: &mut Card, sp: &Spec, layers: &[usize]) -> Result<(), String> {
    let Some(h) = card.hot.as_ref().filter(|h| h.porter.is_some() && h.area.is_some()) else { return Ok(()) };
    let one = h.largest as u64;
    let want = (layers.len() * sp.moe.n).saturating_sub(h.slots()) as u64 * one;
    let free = crate::os::memory_status().map(|m| m.avail / 2).unwrap_or(0);
    let most = want.min(free).min(card.g.shared_room() / 10 * 7);
    let near = h.near.clone();
    let mut attic = near.attic.lock().unwrap();
    let mut halls = 0;
    for _ in 0..most / HALL {
        let Ok((_, b, at)) = card.g.readback_buffer(HALL) else { break };
        attic.add(b, at);
        halls += 1;
    }
    let Some(first) = attic.first() else { return Ok(()) };
    let area = card.hot.as_ref().unwrap().area.unwrap();
    let mut trip = f32::MAX;
    for _ in 0..2 {
        card.g.begin();
        card.g.copy(first.0, first.1, area.b, area.o, 32 << 20);
        let t = std::time::Instant::now();
        card.g.submit_wait()?;
        trip = trip.min(t.elapsed().as_secs_f32() * 1000.0 / (32 << 20) as f32 * one as f32);
    }
    card.hot.as_mut().unwrap().trip = trip;
    crate::ipc::log("info", format!("{:.1} GB of RAM get experts that the graphics card reads by itself, one takes {trip:.2} ms", (halls * HALL) as f64 / 1e9));
    Ok(())
}

fn data_of(homes: &HashMap<usize, Room>, ws: &[W], sp: &Spec, e: usize) -> Vec<(usize, &'static [u8])> {
    let mut off = 0;
    let home = homes.get(&e);
    ws.iter()
        .map(|w| {
            let r = w.rows / sp.moe.n;
            let at = off;
            off += (r * w.row_bytes + 31) & !15;
            (at, home.map(|b| unsafe { std::slice::from_raw_parts(b.as_ptr().add(at), r * w.row_bytes) }).unwrap_or_else(|| w.part(e * r, r).bytes()))
        })
        .collect()
}

impl Hot {
    fn put_down(&mut self, room: Room) {
        if room.b.is_some() {
            self.near.attic.lock().unwrap().give(room);
            return;
        }
        match &self.porter {
            Some(p) if self.idle.len() >= IDLE => p.chore(Chore::Free(room)),
            _ => self.idle.push(room),
        }
    }

    fn unpack(&mut self) {
        let new: Vec<_> = std::mem::take(&mut *self.near.inbox.lock().unwrap());
        for (l, e, room) in new {
            if !self.near.has(l, e) || self.homes[l].contains_key(&e) || self.shelves[l].as_ref().unwrap().owner.contains(&Some(e)) {
                self.put_down(room);
                continue;
            }
            self.homes[l].insert(e, room);
        }
    }

    fn out_of_ram(&mut self, files: &Files, sp: &Spec, l: usize, e: usize) {
        match self.homes[l].remove(&e) {
            Some(room) => self.put_down(room),
            None => match &self.porter {
                Some(p) => p.chore(Chore::Forget(self.ws[l].iter().filter(|w| files.mapped(w)).map(|w| w.part(e * w.rows / sp.moe.n, w.rows / sp.moe.n).bytes()).collect())),
                None => forget(files, sp, l, e),
            },
        }
        self.near.leave(l, e);
    }

    pub fn slots(&self) -> usize {
        self.shelves.iter().flatten().map(|s| s.base.len()).sum()
    }

    pub fn holds(&self, l: usize, e: usize) -> bool {
        self.shelves[l].as_ref().map(|s| s.at.contains_key(&e)).unwrap_or(false)
    }

    pub fn fresh(&mut self) {
        self.moved = 0;
        self.ticks += 1;
        if self.ticks % 32 == 0 && crate::os::memory_status().map(|m| m.avail < 800 << 20).unwrap_or(false) {
            self.near.squeeze(0.94);
        }
    }

    pub fn learn(&mut self, total: Vec<Vec<f32>>) {
        for (l, t) in total.into_iter().enumerate() {
            let s: f32 = t.iter().sum();
            if s > 0.0 {
                self.habit[l] = t.iter().map(|v| v * HABIT / s).collect();
            }
            self.total[l] = t;
        }
    }

    fn count(&mut self, l: usize, n: usize, groups: &Groups) {
        for (list, fade) in [(&mut self.quick[l], QUICK), (&mut self.use_of[l], DECAY), (&mut self.total[l], LONG)] {
            let f = fade.powi(n as i32);
            list.iter_mut().for_each(|v| *v *= f);
            for (e, ts) in groups {
                list[*e] += ts.len() as f32;
            }
        }
    }

    fn worth(&self, l: usize, e: usize) -> f32 {
        self.quick[l][e] + self.habit[l][e]
    }

    fn chance(&self, l: usize, e: usize) -> f32 {
        let all: f32 = self.use_of[l].iter().sum::<f32>() + self.habit[l].iter().sum::<f32>();
        if all > 0.0 { self.rank(l, e) / all } else { 1.0 }
    }

    pub fn rank(&self, l: usize, e: usize) -> f32 {
        self.use_of[l][e] + self.habit[l][e]
    }
}

fn place(card: &mut Card, sp: &Spec, l: usize, slot: usize, e: usize) -> Result<(), String> {
    let files = card.files.clone();
    let h = card.hot.as_mut().unwrap();
    let s = h.shelves[l].as_mut().unwrap();
    if let Some(old) = s.owner[slot].take() {
        s.at.remove(&old);
    }
    s.owner[slot] = Some(e);
    s.at.insert(e, slot);
    let b = s.base[slot];
    let list: Vec<(usize, &'static [u8])> = parts_of(&files, l).iter().zip(&s.parts).map(|(w, p)| (p.off, w.part(e * w.rows / sp.moe.n, w.rows / sp.moe.n).bytes())).collect();
    for (off, data) in list {
        card.g.stage(b.b, b.o + off as u64, &[data])?;
    }
    Ok(())
}

pub fn fill(card: &mut Card, sp: &Spec, share: &mut dyn FnMut(f32) -> bool) -> Result<(), String> {
    let many: usize = card.hot.as_ref().map(|h| h.slots()).unwrap_or(0);
    let mut done = 0;
    let plans: Vec<(usize, Vec<usize>)> = (0..sp.layers.len())
        .filter_map(|l| {
            let h = card.hot.as_ref()?;
            let n = h.shelves[l].as_ref()?.base.len();
            let mut order: Vec<usize> = (0..sp.moe.n).collect();
            order.sort_by(|a, b| h.worth(l, *b).total_cmp(&h.worth(l, *a)));
            order.truncate(n);
            order.sort_unstable();
            Some((l, order))
        })
        .collect();
    let ahead = |files: &Files, i: usize| {
        if let Some((l, order)) = plans.get(i) {
            let list: Vec<&'static [u8]> = parts_of(files, *l).iter().flat_map(|w| order.iter().map(|e| w.part(e * w.rows / sp.moe.n, w.rows / sp.moe.n).bytes()).collect::<Vec<_>>()).collect();
            crate::os::prefetch(&list);
        }
    };
    ahead(&card.files, 0);
    for (i, (l, order)) in plans.iter().enumerate() {
        let l = *l;
        ahead(&card.files, i + 1);
        for (slot, e) in order.iter().enumerate() {
            place(card, sp, l, slot, *e)?;
            done += 1;
        }
        card.g.submit_wait()?;
        card.g.stage_done();
        order.iter().for_each(|e| forget(&card.files, sp, l, *e));
        if !share(done as f32 / many.max(1) as f32) {
            return Ok(());
        }
    }
    Ok(())
}

fn trim(card: &mut Card, sp: &Spec, l: usize, far: &[usize]) {
    let files = card.files.clone();
    let Some(h) = card.hot.as_mut() else { return };
    while h.near.over(l) {
        let shelf = h.shelves[l].as_ref().unwrap();
        let mut on: Vec<f32> = shelf.at.keys().map(|e| h.worth(l, *e)).collect();
        on.sort_by(|a, b| a.total_cmp(b));
        let safe = on.get(on.len() / 2).copied().unwrap_or(f32::MAX);
        let twice = h.porter.is_none();
        let moving: Vec<usize> = shelf.due.iter().zip(&shelf.owner).filter(|(d, _)| **d).filter_map(|(_, o)| *o).collect();
        let price = |e: usize| if shelf.at.contains_key(&e) { if !twice ||  h.worth(l, e) >= safe { -1.0 / (1.0 + h.worth(l, e)) } else { 0.7 * h.rank(l, e) } } else { h.rank(l, e) };
        let own = |e: usize| h.homes[l].get(&e).is_some_and(|r| r.b.is_some());
        let Some(e) = (0..sp.moe.n).filter(|e| h.near.has(l, *e) && !far.contains(e) && !moving.contains(e)).min_by(|a, b| own(*a).cmp(&own(*b)).then(price(*a).total_cmp(&price(*b)))) else { break };
        h.out_of_ram(&files, sp, l, e);
    }
}

pub fn make_room(card: &mut Card, sp: &Spec, need: usize) -> Result<(), String> {
    let list = match &mut card.hot {
        Some(h) if h.reach != need && !h.lent.is_empty() => {
            let was = std::mem::replace(&mut h.reach, need);
            h.lent.iter().filter(|(_, _, t)| (need > *t) != (was > *t)).copied().collect::<Vec<_>>()
        }
        _ => return Ok(()),
    };
    for (l, slot, t) in list {
        if need <= t {
            card.hot.as_mut().unwrap().shelves[l].as_mut().unwrap().due[slot] = false;
            continue;
        }
        let start = std::time::Instant::now();
        while card.hot.as_ref().unwrap().shelves[l].as_ref().unwrap().due[slot] {
            welcome(card, sp)?;
            if start.elapsed().as_secs() > 5 {
                return Err("an expert did not arrive on the graphics card".into());
            }
            std::hint::spin_loop();
        }
        let s = card.hot.as_mut().unwrap().shelves[l].as_mut().unwrap();
        if let Some(e) = s.owner[slot].take() {
            s.at.remove(&e);
        }
        s.due[slot] = true;
    }
    Ok(())
}

pub fn ease(card: &mut Card, sp: &Spec) {
    if let Some(h) = card.hot.as_mut() {
        h.unpack();
        h.idle.clear();
        h.near.full();
        h.near.squeeze(0.9);
    }
    for l in (0..sp.layers.len()).filter(|l| sp.layers[*l].ffn == Ffn::Moe) {
        trim(card, sp, l, &[]);
    }
    if let Some(h) = card.hot.as_mut() {
        h.idle.clear();
    }
    let low = || crate::os::memory_status().map(|m| m.avail < (m.total / 24).max(1000 << 20)).unwrap_or(false);
    let mut shut = 0;
    while shut < 8 && low() && close(card, sp) {
        shut += 1;
    }
    if shut > 0 {
        crate::ipc::log("info", format!("gave {} MB of memory back to the other programs", shut * (HALL >> 20)));
    }
}

fn close(card: &mut Card, sp: &Spec) -> bool {
    let files = card.files.clone();
    let Some(h) = card.hot.as_mut() else { return false };
    let mut worth: HashMap<ash::vk::Buffer, f32> = HashMap::new();
    for l in 0..h.homes.len() {
        for (e, r) in &h.homes[l] {
            if let Some((b, _)) = r.b {
                *worth.entry(b).or_default() += h.worth(l, *e);
            }
        }
    }
    let spare = h.near.attic.lock().unwrap().unused();
    let busy = |b: ash::vk::Buffer| h.porter.as_ref().is_some_and(|p| p.uses(b));
    let Some(b) = spare.or_else(|| worth.iter().filter(|w| !busy(*w.0)).min_by(|a, b| a.1.total_cmp(b.1)).map(|w| *w.0)) else { return false };
    if card.g.wait_all().is_err() {
        return false;
    }
    h.near.attic.lock().unwrap().close(b);
    for l in 0..h.homes.len() {
        let list: Vec<usize> = h.homes[l].iter().filter(|(_, r)| r.b.is_some_and(|x| x.0 == b)).map(|(e, _)| *e).collect();
        list.into_iter().for_each(|e| h.out_of_ram(&files, sp, l, e));
    }
    h.near.full();
    card.g.let_go(b);
    true
}

fn welcome(card: &mut Card, sp: &Spec) -> Result<(), String> {
    let (files, disk) = (card.files.clone(), card.from_disk);
    let Some(h) = card.hot.as_mut() else { return Ok(()) };
    let Some(p) = h.porter.as_mut() else { return Ok(()) };
    let (here, homes) = p.arrivals(&mut card.g)?;
    for t in here {
        let s = h.shelves[t.layer].as_mut().unwrap();
        s.due[t.slot] = false;
        s.at.insert(t.expert, t.slot);
        if disk && h.near.tight(t.layer) && h.near.has(t.layer, t.expert) {
            h.out_of_ram(&files, sp, t.layer, t.expert);
        }
    }
    h.unpack();
    for Home { layer, expert, room } in homes {
        if h.near.has(layer, expert) || h.shelves[layer].as_ref().unwrap().owner.contains(&Some(expert)) {
            h.put_down(room);
            continue;
        }
        h.homes[layer].insert(expert, room);
        h.near.keep(layer, expert);
        h.back += 1;
    }
    Ok(())
}

fn forget(files: &Files, sp: &Spec, l: usize, e: usize) {
    let list: Vec<&'static [u8]> = parts_of(files, l).iter().filter(|w| files.mapped(w)).map(|w| w.part(e * w.rows / sp.moe.n, w.rows / sp.moe.n).bytes()).collect();
    crate::os::release(&list);
}

struct Job {
    e: usize,
    at: usize,
    many: usize,
    ws: Vec<Gw>,
}

#[derive(Default)]
struct Load {
    jobs: Vec<Job>,
    idx: Vec<u32>,
    rows: std::collections::BTreeMap<u32, Vec<(u32, f32)>>,
    sends: Vec<(ash::vk::Buffer, u64, Vec<&'static [u8]>)>,
    straight: Vec<(ash::vk::Buffer, u64, ash::vk::Buffer, u64, u64)>,
    used: usize,
    bytes: usize,
    wait: usize,
    busy: Vec<usize>,
}

const GULP: usize = 8;

fn reader(files: &Arc<Files>, now: Vec<Vec<&'static [u8]>>, later: Vec<Vec<&'static [u8]>>) -> Arc<AtomicUsize> {
    let ready = Arc::new(AtomicUsize::new(0));
    if now.is_empty() && later.is_empty() {
        return ready;
    }
    let (done, keep) = (ready.clone(), files.clone());
    let work = move || {
        for (i, part) in now.chunks(GULP).chain(later.chunks(GULP)).enumerate() {
            crate::os::prefetch(&part.concat());
            done.store((i + 1) * GULP, Relaxed);
        }
        drop(keep);
    };
    if std::thread::Builder::new().name("reader".into()).spawn(work).is_err() {
        ready.store(usize::MAX, Relaxed);
    }
    ready
}

const SMALL: usize = 8;

struct Hands<'a> {
    files: &'a Files,
    sp: &'a Spec,
    l: usize,
    x: &'a [f32],
    x_len: usize,
    wide: usize,
    y: Vec<f32>,
    homes: &'a HashMap<usize, Room>,
    left: VecDeque<(usize, Vec<(usize, f32)>)>,
    pairs: usize,
    moves: HashMap<usize, usize>,
    pace: f32,
    used: bool,
}

impl Hands<'_> {
    fn light(&self, g: Option<&(usize, Vec<(usize, f32)>)>) -> bool {
        g.is_some_and(|g| g.1.len() <= SMALL && !self.moves.contains_key(&g.0))
    }

    fn some(&mut self) -> bool {
        let t = std::time::Instant::now();
        let most = ((1.5 / self.pace) as usize).clamp(4, 64);
        let (mut part, mut pairs): (Groups, usize) = (Vec::new(), 0);
        while pairs < most && self.light(self.left.back()) {
            let g = self.left.pop_back().unwrap();
            pairs += g.1.len();
            part.push(g);
        }
        if part.is_empty() {
            return false;
        }
        self.pairs -= pairs;
        let mut rows: Vec<usize> = part.iter().flat_map(|g| g.1.iter().map(|p| p.0)).collect();
        rows.sort_unstable();
        rows.dedup();
        let (k, wide) = (self.x_len, self.wide);
        let mut x = Vec::with_capacity(rows.len() * k);
        rows.iter().for_each(|t| x.extend_from_slice(&self.x[t * k..(t + 1) * k]));
        part.iter_mut().for_each(|g| g.1.iter_mut().for_each(|p| p.0 = rows.binary_search(&p.0).unwrap()));
        let out = cpu::experts(self.files, self.sp, self.l, &x, k, rows.len(), &part, false, Some(self.homes));
        for (r, t) in rows.iter().enumerate() {
            crate::kernels::axpy(1.0, &out[r * wide..(r + 1) * wide], &mut self.y[t * wide..(t + 1) * wide]);
        }
        self.used = true;
        self.pace += 0.1 * (t.elapsed().as_secs_f32() * 1000.0 / pairs as f32 - self.pace);
        true
    }
}

#[allow(clippy::too_many_arguments)]
fn round(card: &mut Card, sp: &Spec, load: &Load, ready: &AtomicUsize, hands: &mut Hands, side: usize, x: B, x_len: usize, wide: usize, out: B) -> Result<(), String> {
    loop {
        let here = ready.load(Relaxed) >= load.wait;
        if here && card.g.clear() || !hands.some() && here {
            break;
        }
        if !here {
            std::thread::sleep(std::time::Duration::from_micros(100));
        }
    }
    card.g.begin();
    if !load.sends.is_empty() || !load.straight.is_empty() {
        card.g.barrier();
    }
    if !load.sends.is_empty() {
        card.g.stage_half(side, &load.sends)?;
    }
    for (from, a, to, b, n) in &load.straight {
        card.g.copy(*from, *a, *to, *b, *n);
    }
    let h = card.hot.as_ref().unwrap();
    let (xs, mid, each, tab) = (h.xs, h.mid, h.out, h.tab);
    let (ff, total, n) = (sp.moe.ff, load.idx.len(), load.rows.len());
    let mut all = load.idx.clone();
    let mut many = 0;
    all.push(0);
    for r in load.rows.values() {
        many += r.len() as u32;
        all.push(many);
    }
    all.extend(load.rows.keys());
    for (i, w) in load.rows.values().flatten() {
        all.extend_from_slice(&[*i, w.to_bits()]);
    }
    card.g.barrier();
    card.g.update_u32(tab.b, tab.o, &all);
    card.g.barrier();
    let p = Push::new().addr(x.a).addr(xs.a).addr(tab.a).u32(x_len as u32).u32(total as u32);
    card.g.dispatch("g_pick", &p, (total * x_len).div_ceil(256) as u32);
    card.g.barrier();
    let gated = load.jobs[0].ws.len() == 3;
    let side = total * ff;
    let several = load.jobs.iter().any(|j| j.many > 1);
    let packed = several && card.pack_all(xs, x_len, total);
    for j in &load.jobs {
        if gated {
            card.mul_part(&j.ws[0], xs, j.at, mid.at(side + j.at * ff), j.many, ff, packed);
        }
        card.mul_part(&j.ws[gated as usize], xs, j.at, mid.at(j.at * ff), j.many, ff, packed);
    }
    card.g.barrier();
    let tilts = tilted(card, hands.l);
    if tilts {
        for j in &load.jobs {
            if gated {
                tilt(card, hands.l, 0, j.e, mid.at(side + j.at * ff), j.many, ff);
            }
            tilt(card, hands.l, 1, j.e, mid.at(j.at * ff), j.many, ff);
        }
        card.g.barrier();
    }
    let e = Ew { len: ff, act: sp.act, how: if gated { TIMES } else { ALONE }, cap: sp.cap, ..Default::default() };
    if gated {
        card.ew_at(mid.at(side), mid.a, mid.a, total, &e, [ff; 3]);
    } else {
        card.ew_at(mid.a, mid.a, mid.a, total, &e, [ff; 3]);
    }
    let packed = several && card.pack_all(mid, ff, total);
    for j in &load.jobs {
        card.mul_part(j.ws.last().unwrap(), mid, j.at, each.at(j.at * wide), j.many, wide, packed);
    }
    card.g.barrier();
    if tilts {
        for j in &load.jobs {
            tilt(card, hands.l, 2, j.e, each.at(j.at * wide), j.many, wide);
        }
        card.g.barrier();
    }
    let p = Push::new().addr(each.a).addr(out.a).addr(tab.a + (total * 4) as u64).u32(wide as u32).u32(n as u32);
    card.g.dispatch("g_put", &p, (n * wide).div_ceil(256) as u32);
    card.g.barrier();
    card.g.pass_on()
}

pub struct Tray<'a> {
    pub x: &'a [f32],
    pub y: (u64, *mut u8),
}

#[allow(clippy::too_many_arguments)]
pub fn flood(card: &mut Card, sp: &Spec, l: usize, groups: Groups, x: B, x_len: usize, wide: usize, n: usize, out: B, tray: Tray) -> Result<(), String> {
    card.hot.as_mut().unwrap().unpack();
    let homes = std::mem::take(&mut card.hot.as_mut().unwrap().homes[l]);
    let r = pour(card, sp, l, groups, x, x_len, wide, n, out, tray, &homes);
    card.hot.as_mut().unwrap().homes[l] = homes;
    let away = r?;
    if card.from_disk {
        let h = card.hot.as_ref().unwrap();
        away.iter().for_each(|e| h.near.keep(l, *e));
        trim(card, sp, l, &[]);
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn pour(card: &mut Card, sp: &Spec, l: usize, groups: Groups, x: B, x_len: usize, wide: usize, n: usize, out: B, tray: Tray, homes: &HashMap<usize, Room>) -> Result<Vec<usize>, String> {
    let begun = std::time::Instant::now();
    let files = card.files.clone();
    let ne = sp.moe.n;
    let parts = parts_of(&files, l);
    let (area, pairs) = {
        let h = card.hot.as_mut().unwrap();
        h.count(l, n, &groups);
        (h.area.unwrap(), h.pairs)
    };
    let size = expert_bytes(&files, sp, l);
    let (mut mine, mut far): (Groups, Groups) = (Vec::new(), Vec::new());
    let mut moves: HashMap<usize, usize> = HashMap::new();
    {
        let h = card.hot.as_mut().unwrap();
        for g in groups {
            h.asks += g.1.len() as u64;
            if h.shelves[l].as_ref().unwrap().at.contains_key(&g.0) {
                h.hits += g.1.len() as u64;
                mine.push(g);
            } else {
                far.push(g);
            }
        }
        let u: Vec<f32> = (0..ne).map(|e| h.worth(l, e)).collect();
        let s = h.shelves[l].as_ref().unwrap();
        let alone = |i: usize| card.from_disk && h.porter.is_some() && s.owner[i].map(|e| !h.near.has(l, e)).unwrap_or(false);
        let mut slots: Vec<usize> = (0..s.base.len()).filter(|i| !s.due[*i] && !alone(*i)).collect();
        let worth = |i: usize| s.owner[i].map(|e| u[e]).unwrap_or(-1.0);
        slots.sort_by(|a, b| worth(*a).total_cmp(&worth(*b)));
        let mut want: Vec<usize> = far.iter().map(|g| g.0).filter(|e| !s.owner.contains(&Some(*e))).collect();
        want.sort_by(|a, b| u[*b].total_cmp(&u[*a]));
        for (e, i) in want.into_iter().zip(slots) {
            if u[e] <= worth(i) + 1.0 {
                break;
            }
            moves.insert(e, i);
        }
    }
    let bytes_of = |e: usize| -> Vec<&'static [u8]> { parts.iter().map(|w| w.part(e * w.rows / ne, w.rows / ne).bytes()).collect() };
    let (mut cold, mut near): (Groups, Groups) = far.into_iter().partition(|g| card.from_disk && !card.hot.as_ref().unwrap().near.has(l, g.0));
    if !cold.is_empty() {
        LAST_FAR.store(clock(), Relaxed);
    }
    cold.sort_by_key(|g| (!moves.contains_key(&g.0), g.0));
    near.sort_by_key(|g| (!moves.contains_key(&g.0), std::cmp::Reverse(g.1.len())));
    let away: Vec<usize> = near.iter().chain(&cold).map(|g| g.0).collect();
    let next = (l + 1..sp.layers.len()).find(|i| sp.layers[*i].ffn == Ffn::Moe).filter(|_| card.from_disk && n * sp.moe.used >= 4 * ne);
    let later: Vec<usize> = next.map(|i| { let h = card.hot.as_ref().unwrap(); (0..ne).filter(|e| !h.near.has(i, *e) && !h.holds(i, *e) && h.chance(i, *e) * (n * sp.moe.used) as f32 > 0.7).collect() }).unwrap_or_default();
    let early = card.hot.as_mut().unwrap().ahead.take();
    let ready = reader(&files, cold.iter().map(|g| bytes_of(g.0)).collect(), next.map(|i| { let ps = parts_of(&files, i); later.iter().map(|e| ps.iter().map(|w| w.part(e * w.rows / ne, w.rows / ne).bytes()).collect()).collect() }).unwrap_or_default());
    card.hot.as_mut().unwrap().ahead = next.map(|i| (i, later));
    let (mut soft, pace, rate) = {
        let h = card.hot.as_mut().unwrap();
        (std::mem::take(&mut h.soft), h.pace, h.rate)
    };
    soft.clear();
    soft.resize(n * wide, 0.0);
    let mut hands = Hands { files: &files, sp, l, x: tray.x, x_len, wide, y: soft, homes, pairs: near.iter().map(|g| g.1.len()).sum(), left: near.into(), moves, pace, used: false };
    let (half, trip) = (AREA / 2, crate::gpu::Gpu::half_stage());
    card.g.flush_stage()?;
    card.g.begin();
    card.g.barrier();
    card.g.zero(out.b, out.o, (n * wide * 4) as u64);
    card.g.barrier();
    let mut side = 0;
    let mut load = Load::default();
    let mut mine = mine.into_iter();
    let mut cold = cold.into_iter().enumerate();
    let mut sent = 0;
    loop {
        let (known, wait, (e, ts)) = if let Some(g) = mine.next() {
            (true, 0, g)
        } else if !(hands.left.is_empty() || hands.light(hands.left.front()) && hands.pairs as f32 * hands.pace < 1.5 * rate * load.jobs.len() as f32) {
            let g = hands.left.pop_front().unwrap();
            hands.pairs -= g.1.len();
            (false, 0, g)
        } else if let Some((i, g)) = cold.next() {
            (false, i + 1, g)
        } else {
            break;
        };
        let slot = hands.moves.get(&e).copied();
        let mut to: Option<B> = None;
        for piece in ts.chunks(pairs) {
            let over = |load: &Load, new: bool| load.idx.len() + piece.len() > pairs || new && ((load.used + 1) * size > half || load.bytes + size + 64 > trip);
            if !load.jobs.is_empty() && (over(&load, !known && to.is_none()) || to.is_none() && slot.is_some_and(|s| load.busy.contains(&s))) {
                round(card, sp, &load, &ready, &mut hands, side, x, x_len, wide, out)?;
                side ^= 1;
                load = Load::default();
                if !known && slot.is_none() {
                    to = None;
                }
            }
            let base = match to {
                Some(b) => b,
                None => {
                    let h = card.hot.as_mut().unwrap();
                    let s = h.shelves[l].as_mut().unwrap();
                    let b = if known {
                        load.busy.push(s.at[&e]);
                        s.base[s.at[&e]]
                    } else {
                        let b = match slot {
                            Some(slot) => {
                                if let Some(old) = s.owner[slot].take() {
                                    s.at.remove(&old);
                                }
                                s.owner[slot] = Some(e);
                                s.at.insert(e, slot);
                                s.base[slot]
                            }
                            None => {
                                let at = (side * half + load.used * size) as u64;
                                load.used += 1;
                                B { a: area.a + at, b: area.b, o: area.o + at }
                            }
                        };
                        load.wait = load.wait.max(wait);
                        sent += 1;
                        if let Some((from, off)) = homes.get(&e).and_then(|r| r.b) {
                            load.straight.push((from, off, b.b, b.o, size as u64));
                        } else {
                            load.bytes += size + 64;
                            for (p, d) in s.parts.iter().zip(data_of(homes, &parts, sp, e)) {
                                load.sends.push((b.b, b.o + p.off as u64, vec![d.1]));
                            }
                        }
                        b
                    };
                    to = Some(b);
                    b
                }
            };
            let ws = card.hot.as_ref().unwrap().shelves[l].as_ref().unwrap().parts.iter().map(|p| Gw { own: None, kind: p.kind, qs: base.a + p.off as u64, rows: p.rows, cols: p.cols }).collect();
            load.jobs.push(Job { e, at: load.idx.len(), many: piece.len(), ws });
            for (t, w) in piece {
                load.rows.entry(*t as u32).or_default().push((load.idx.len() as u32, *w));
                load.idx.push(*t as u32);
            }
        }
    }
    if !load.jobs.is_empty() {
        round(card, sp, &load, &ready, &mut hands, side, x, x_len, wide, out)?;
    }
    while hands.some() {}
    if hands.used {
        unsafe { std::ptr::copy_nonoverlapping(hands.y.as_ptr() as *const u8, tray.y.1, hands.y.len() * 4) };
        card.g.begin();
        card.g.barrier();
        card.ew_at(tray.y.0, tray.y.0, out.a, n, &Ew { len: wide, add: true, ..Default::default() }, [wide; 3]);
        card.g.barrier();
    }
    card.g.calm()?;
    let h = card.hot.as_mut().unwrap();
    (h.soft, h.pace) = (hands.y, hands.pace);
    if sent > 16 {
        h.rate += 0.1 * (begun.elapsed().as_secs_f32() * 1000.0 / sent as f32 - h.rate);
    }
    if let Some((i, list)) = early {
        list.into_iter().filter(|e| !h.near.has(i, *e) && !(i == l && away.contains(e))).for_each(|e| forget(&files, sp, i, e));
    }
    Ok(away)
}

const BASE: f32 = 0.25;

fn fly(card: &mut Card, sp: &Spec, l: usize, mine: &mut Groups, rest: &mut Groups) -> Result<HashMap<usize, B>, String> {
    let mut to = HashMap::new();
    let files = card.files.clone();
    let from_disk = card.from_disk;
    let Some(h) = card.hot.as_ref() else { return Ok(to) };
    let (Some(area), true) = (h.area, h.trip < 1000.0) else { return Ok(to) };
    let size = (expert_bytes(&files, sp, l) + 255) & !255;
    let most = AREA / 2 / size;
    let lifts = crate::gpu::Gpu::half_stage() / (size + 64);
    let mut left = h.pairs.saturating_sub(mine.iter().map(|g| g.1.len()).sum());
    let all: usize = rest.iter().map(|g| g.1.len()).sum();
    let mut list: Vec<(f32, usize, bool)> = rest
        .iter()
        .enumerate()
        .filter_map(|(i, (e, ts))| {
            let room = h.homes[l].get(e).is_some_and(|r| r.b.is_some());
            (room || !from_disk || h.near.has(l, *e)).then(|| (h.own * ts.len() as f32 - if room { 0.0 } else { h.lift }, i, room))
        })
        .filter(|c| c.0 > 0.0)
        .collect();
    list.sort_by(|a, b| b.0.total_cmp(&a.0));
    let (mut best, mut many, mut gone, mut work, mut lifted) = (h.own * all as f32, 0, 0, 0f32, 0);
    for (k, (_, i, room)) in list.iter().enumerate().take(most) {
        let n = rest[*i].1.len();
        lifted += !room as usize;
        if n > left || lifted > lifts {
            break;
        }
        left -= n;
        gone += n;
        work += if *room { 0.0 } else { h.lift };
        let t = (BASE + h.trip * (k + 1) as f32).max(work + h.own * (all - gone) as f32);
        if t < best {
            (best, many) = (t, k + 1);
        }
    }
    if many == 0 {
        return Ok(to);
    }
    let mut on = vec![false; rest.len()];
    list[..many].iter().for_each(|c| on[c.1] = true);
    let (go, stay): (Vec<_>, Vec<_>) = std::mem::take(rest).into_iter().zip(on).partition(|g| g.1);
    let go: Groups = go.into_iter().map(|g| g.0).collect();
    *rest = stay.into_iter().map(|g| g.0).collect();
    let side = h.turn;
    let (mut sends, mut straight, mut lifted) = (Vec::new(), Vec::new(), 0);
    for (k, (e, _)) in go.iter().enumerate() {
        let at = (side * (AREA / 2) + k * size) as u64;
        let b = B { a: area.a + at, b: area.b, o: area.o + at };
        match h.homes[l].get(e).and_then(|r| r.b) {
            Some((from, off)) => straight.push((from, off, b.b, b.o, expert_bytes(&files, sp, l) as u64)),
            None => {
                lifted += 1;
                for (p, d) in h.shelves[l].as_ref().unwrap().parts.iter().zip(data_of(&h.homes[l], &h.ws[l], sp, *e)) {
                    sends.push((b.b, b.o + p.off as u64, vec![d.1]));
                }
            }
        }
        to.insert(*e, b);
    }
    card.g.flush_stage()?;
    card.g.begin();
    let t = std::time::Instant::now();
    if lifted > 0 {
        card.g.stage_half(side, &sends)?;
        let h = card.hot.as_mut().unwrap();
        h.lift += 0.05 * (t.elapsed().as_secs_f32() * 1000.0 / lifted as f32 - h.lift);
    }
    for (from, a, buf, b, n) in straight {
        card.g.copy(from, a, buf, b, n);
    }
    card.g.barrier();
    let h = card.hot.as_mut().unwrap();
    h.turn ^= 1;
    mine.extend(go);
    Ok(to)
}

fn on_card(card: &mut Card, sp: &Spec, l: usize, mine: &Groups, guests: &HashMap<usize, B>, x: B, x_len: usize, wide: usize, n: usize, out: B) -> Result<(), String> {
    let total: usize = mine.iter().map(|(_, t)| t.len()).sum();
    let h = card.hot.as_ref().unwrap();
    let (xs, mid, each, tab, tab_at) = (h.xs, h.mid, h.out, h.tab, h.tab_at);
    let shelf = h.shelves[l].as_ref().unwrap();
    let ff = sp.moe.ff;
    let mut idx: Vec<u32> = Vec::new();
    let mut rows: Vec<Vec<(u32, f32)>> = vec![Vec::new(); n];
    let mut jobs: Vec<(usize, usize, Vec<Gw>)> = Vec::new();
    for (e, ts) in mine {
        let b = guests.get(e).copied().unwrap_or_else(|| shelf.base[shelf.at[e]]);
        let ws = shelf.parts.iter().map(|p| Gw { own: None, kind: p.kind, qs: b.a + p.off as u64, rows: p.rows, cols: p.cols }).collect();
        jobs.push((idx.len(), ts.len(), ws));
        for (t, w) in ts {
            rows[*t].push((idx.len() as u32, *w));
            idx.push(*t as u32);
        }
    }
    let mut start = vec![0u32];
    let mut list = Vec::new();
    for r in &rows {
        for (i, w) in r {
            list.extend_from_slice(&[*i, w.to_bits()]);
        }
        start.push(list.len() as u32 / 2);
    }
    start.extend(list);
    let picks = idx.len();
    let all: Vec<u32> = idx.into_iter().chain(start).collect();
    unsafe { std::ptr::copy_nonoverlapping(all.as_ptr() as *const u8, card.hot_host.2.add(tab_at), all.len() * 4) };
    card.g.begin();
    card.g.copy(card.hot_host.1, tab_at as u64, tab.b, tab.o, (all.len() * 4) as u64);
    card.g.barrier();
    let src = if n == 1 {
        x
    } else {
        let p = Push::new().addr(x.a).addr(xs.a).addr(tab.a).u32(x_len as u32).u32(total as u32);
        card.g.dispatch("g_pick", &p, (total * x_len).div_ceil(256) as u32);
        card.g.barrier();
        xs
    };
    let gated = jobs[0].2.len() == 3;
    let side = total * ff;
    let several = n > 1 && jobs.iter().any(|j| j.1 > 1);
    let packed = several && card.pack_all(xs, x_len, total);
    for (at, many, ws) in &jobs {
        for (i, w) in ws[..ws.len() - 1].iter().enumerate() {
            let to = mid.at(if gated && i == 0 { side } else { 0 } + at * ff);
            if n == 1 {
                card.mul(w, src.a, to, 1, x_len, ff);
            } else {
                card.mul_part(w, xs, *at, to, *many, ff, packed);
            }
        }
    }
    card.g.barrier();
    let tilts = tilted(card, l);
    if tilts {
        for ((at, many, _), (e, _)) in jobs.iter().zip(mine) {
            if gated {
                tilt(card, l, 0, *e, mid.at(side + at * ff), *many, ff);
            }
            tilt(card, l, 1, *e, mid.at(at * ff), *many, ff);
        }
        card.g.barrier();
    }
    let e = Ew { len: ff, act: sp.act, how: if gated { TIMES } else { ALONE }, cap: sp.cap, ..Default::default() };
    if gated {
        card.ew_at(mid.at(side), mid.a, mid.a, total, &e, [ff; 3]);
    } else {
        card.ew_at(mid.a, mid.a, mid.a, total, &e, [ff; 3]);
    }
    let packed = several && card.pack_all(mid, ff, total);
    for (at, many, ws) in &jobs {
        card.mul_part(ws.last().unwrap(), mid, *at, each.at(at * wide), *many, wide, packed);
    }
    card.g.barrier();
    if tilts {
        for ((at, many, _), (e, _)) in jobs.iter().zip(mine) {
            tilt(card, l, 2, *e, each.at(at * wide), *many, wide);
        }
        card.g.barrier();
    }
    let p = Push::new().addr(each.a).addr(out.a).addr(tab.a + (picks * 4) as u64).u32(wide as u32).u32(n as u32).u32(0);
    card.g.dispatch("g_sum", &p, (n * wide).div_ceil(256) as u32);
    card.g.barrier();
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub fn run(card: &mut Card, sp: &Spec, l: usize, x: Vec<f32>, x_len: usize, wide: usize, x_slot: usize, n: usize, groups: Groups, tmp: usize, out: usize) -> Result<(), String> {
    let rest = start(card, sp, l, x, x_len, wide, x_slot, n, groups, out)?;
    settle(card, sp, l, rest, x_len, wide, n, tmp, out)
}

#[allow(clippy::too_many_arguments)]
pub fn start(card: &mut Card, sp: &Spec, l: usize, x: Vec<f32>, x_len: usize, wide: usize, x_slot: usize, n: usize, groups: Groups, out: usize) -> Result<Rest, String> {
    let to = card.s[out];
    let from = card.s[x_slot];
    if n >= MANY && card.hot.as_ref().map(|h| h.area.is_some() && h.slots() > 0).unwrap_or(false) {
        let y = unsafe { (card.hot_host.0 + card.hot.as_ref().unwrap().y_at as u64, card.hot_host.2.add(card.hot.as_ref().unwrap().y_at)) };
        flood(card, sp, l, groups, from, x_len, wide, n, to, Tray { x: &x, y })?;
        return Ok(Rest { mine: true, groups: Vec::new(), swaps: Vec::new(), x: Vec::new() });
    }
    welcome(card, sp)?;
    let (mut mine, mut rest): (Groups, Groups) = (Vec::new(), Vec::new());
    let mut swaps: Vec<(usize, usize)> = Vec::new();
    if let Some(h) = card.hot.as_mut() {
        h.count(l, n, &groups);
        let mut pairs = 0;
        for (e, ts) in groups {
            h.asks += ts.len() as u64;
            let shelf = h.shelves[l].as_ref().unwrap();
            if shelf.at.contains_key(&e) && pairs + ts.len() <= h.pairs {
                pairs += ts.len();
                h.hits += ts.len() as u64;
                mine.push((e, ts));
            } else {
                rest.push((e, ts));
            }
        }
        let shelf = h.shelves[l].as_ref().unwrap();
        let room = h.porter.as_ref().map(|p| p.free());
        let most = if room.is_some() { usize::MAX } else if n == 1 { 14 } else { 64 };
        if !shelf.base.is_empty() && h.moved < most && room != Some(0) {
            let u: Vec<f32> = (0..sp.moe.n).map(|e| h.worth(l, e)).collect();
            let busy = |s: usize| shelf.owner[s].map(|e| mine.iter().any(|(m, _)| *m == e)).unwrap_or(false);
            let mut free: Vec<usize> = (0..shelf.base.len()).filter(|s| !shelf.due[*s] && !busy(*s)).collect();
            let far = card.from_disk;
            let alone = if h.porter.is_some() { GOES_BACK } else { ALONE_HERE };
            let worth = |s: usize| shelf.owner[s].map(|e| u[e] + if far && !h.near.has(l, e) { alone } else { 0.0 }).unwrap_or(-1.0);
            free.sort_by(|a, b| worth(*a).total_cmp(&worth(*b)));
            let mut want: Vec<usize> = rest.iter().map(|r| r.0).filter(|e| !shelf.at.contains_key(e) && !shelf.owner.contains(&Some(*e))).collect();
            want.sort_by(|a, b| u[*b].total_cmp(&u[*a]));
            let (take, gain) = if room.is_some() { (4.min(room.unwrap()), GAIN) } else { (2, 1.0) };
            for (e, s) in want.into_iter().zip(free).take(take) {
                if u[e] > worth(s) + gain {
                    swaps.push((s, e));
                    h.moved += 1;
                }
            }
        }
    } else {
        rest = groups;
    }
    let guests = if rest.is_empty() { HashMap::new() } else { fly(card, sp, l, &mut mine, &mut rest)? };
    if !mine.is_empty() {
        on_card(card, sp, l, &mine, &guests, from, x_len, wide, n, to)?;
    }
    Ok(Rest { mine: !mine.is_empty(), groups: rest, swaps, x })
}

#[allow(clippy::too_many_arguments)]
pub fn settle(card: &mut Card, sp: &Spec, l: usize, left: Rest, x_len: usize, wide: usize, n: usize, tmp: usize, out: usize) -> Result<(), String> {
    let to = card.s[out];
    let Rest { groups: mut rest, swaps, x, mine } = left;
    if !rest.is_empty() || !mine {
        card.g.submit_flip()?;
        if let Some(h) = card.hot.as_mut() {
            if let Some(t) = h.since.take() {
                h.spent[2] += t.elapsed().as_secs_f64();
            }
        }
        let files = card.files.clone();
        let t = std::time::Instant::now();
        let far: Vec<usize> = match &card.hot {
            Some(h) if card.from_disk => rest.iter().map(|g| g.0).filter(|e| !h.near.has(l, *e)).collect(),
            _ => Vec::new(),
        };
        if !far.is_empty() {
            let list: Vec<&'static [u8]> = parts_of(&files, l).iter().flat_map(|w| far.iter().map(|e| w.part(e * w.rows / sp.moe.n, w.rows / sp.moe.n).bytes()).collect::<Vec<_>>()).collect();
            crate::os::prefetch(&list);
            LAST_FAR.store(clock(), Relaxed);
            rest.sort_by_key(|g| far.contains(&g.0));
        }
        let y = if rest.is_empty() { vec![0f32; n * wide] } else { cpu::experts(&files, sp, l, &x, x_len, n, &rest, card.hot.is_none() && card.from_disk, card.hot.as_ref().map(|h| &h.homes[l])) };
        if let Some(h) = card.hot.as_mut() {
            let evals: usize = rest.iter().map(|g| g.1.len()).sum();
            if far.is_empty() && evals > 0 {
                h.own += 0.05 * ((t.elapsed().as_secs_f32() * 1000.0 / evals as f32).min(4.0 * h.own) - h.own);
            }
            h.spent[0] += t.elapsed().as_secs_f64();
            h.cold += far.len() as u64;
            for e in &far {
                h.near.keep(l, *e);
            }
        }
        trim(card, sp, l, &far);
        let (buf, at) = match &card.hot {
            Some(h) => (card.hot_host, h.y_at),
            None => (card.hin, 0),
        };
        let t = std::time::Instant::now();
        card.g.begin();
        if let Some(h) = card.hot.as_mut() {
            h.spent[3] += t.elapsed().as_secs_f64();
        }
        unsafe { std::ptr::copy_nonoverlapping(y.as_ptr() as *const u8, buf.2.add(at), y.len() * 4) };
        let mid = if mine { card.s[tmp] } else { to };
        card.g.copy(buf.1, at as u64, mid.b, mid.o, (y.len() * 4) as u64);
        card.g.barrier();
        if mine {
            card.ew_at(mid.a, mid.a, to.a, n, &Ew { len: wide, add: true, ..Default::default() }, [wide; 3]);
        }
    }
    let size = expert_bytes(&card.files, sp, l);
    for (s, e) in swaps {
        let h = card.hot.as_mut().unwrap();
        if let Some(p) = h.porter.as_mut() {
            let shelf = h.shelves[l].as_mut().unwrap();
            let list = data_of(&h.homes[l], &h.ws[l], sp, e);
            let back = shelf.owner[s].filter(|v| card.from_disk && !h.near.has(l, *v)).map(|v| Home { layer: l, expert: v, room: h.near.attic.lock().unwrap().take(size).or_else(|| h.idle.iter().position(|r| r.len() == size).map(|i| h.idle.swap_remove(i))).unwrap_or_else(|| Room::plain(size)) });
            let from = h.homes[l].get(&e).and_then(|r| r.b);
            if p.send(Trip { layer: l, slot: s, expert: e }, shelf.base[s], list, from, back) {
                if let Some(old) = shelf.owner[s].replace(e) {
                    shelf.at.remove(&old);
                }
                shelf.due[s] = true;
                h.trips += 1;
            }
            continue;
        }
        place(card, sp, l, s, e)?;
        if card.from_disk {
            card.hot.as_ref().unwrap().near.leave(l, e);
            forget(&card.files, sp, l, e);
        }
    }
    Ok(())
}
