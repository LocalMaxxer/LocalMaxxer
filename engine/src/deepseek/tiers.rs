use super::io::{span, Aligned, Expert, Loft, Store, HUSH};
use super::maths::{LAYERS, NEXP};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;

struct Inner {
    ram: HashMap<u32, Arc<Expert>>,
    used: usize,
    cap: usize,
    goal: usize,
    queue: HashMap<u32, f32>,
    flying: HashMap<u32, u8>,
    heat: Vec<f32>,
    pinned: Vec<bool>,
    core: Vec<bool>,
    spare: HashMap<usize, Vec<Aligned>>,
    stop: bool,
    broken: Option<String>,
    fails: usize,
}

pub struct Tiers {
    st: Arc<Store>,
    q: Mutex<Inner>,
    wake: Condvar,
    ready: Condvar,
    rush: AtomicU64,
    soon: AtomicU64,
    boost: Vec<AtomicU8>,
    hands: Mutex<Vec<std::thread::JoinHandle<()>>>,
    halt: AtomicBool,
    calm: AtomicBool,
    pub reads: AtomicU64,
    loft: Option<Arc<Loft>>,
}

fn class(p: f32) -> u8 {
    if p >= 5e8 { 3 } else if p >= 1e8 { 2 } else if p >= 1e5 { 1 } else { 0 }
}

pub const ALL: usize = LAYERS * NEXP;
const PIECE: usize = 1 << 20;
const CALM: usize = 2;
const BUSY: usize = 6;
const BIG: usize = 9_800_000;
const TIGHT: usize = 1 << 30;

pub fn key(l: usize, e: usize) -> u32 {
    (l * NEXP + e) as u32
}

impl Tiers {
    pub fn new(st: Arc<Store>, cap: usize, threads: usize, loft: Option<Arc<Loft>>) -> Arc<Tiers> {
        let t = Arc::new(Tiers {
            st,
            q: Mutex::new(Inner { ram: HashMap::new(), used: 0, cap, goal: cap, queue: HashMap::new(), flying: HashMap::new(), heat: vec![0.0; ALL], pinned: vec![false; ALL], core: vec![false; ALL], spare: HashMap::new(), stop: false, broken: None, fails: 0 }),
            wake: Condvar::new(),
            ready: Condvar::new(),
            rush: AtomicU64::new(0),
            soon: AtomicU64::new(0),
            boost: (0..ALL).map(|_| AtomicU8::new(0)).collect(),
            hands: Mutex::new(Vec::new()),
            halt: AtomicBool::new(false),
            calm: AtomicBool::new(false),
            reads: AtomicU64::new(0),
            loft,
        });
        let mut hands = Vec::new();
        if t.loft.is_some() {
            let t = t.clone();
            hands.push(std::thread::spawn(move || t.tidy()));
        }
        for i in 0..threads + 2 {
            let t = t.clone();
            hands.push(std::thread::spawn(move || t.work(i, i < 2)));
        }
        *t.hands.lock().unwrap() = hands;
        t
    }

    fn read(&self, k: u32, buf: Option<Aligned>, rank: u8, lane: usize) -> Result<(Expert, Option<Aligned>), String> {
        let id = k as usize;
        let (l, e) = (id / NEXP, id % NEXP);
        let part = self.st.parts(l, e);
        let sp = part.map(|p| span(p.off, p.len));
        let total: usize = sp.iter().map(|s| s.1).sum();
        let heap = || buf.filter(|b| b.cap >= total).unwrap_or_else(|| Aligned::new(total));
        let (mut buf, seat) = match self.loft.as_ref().and_then(|l| l.take(total)) {
            Some(b) if cfg!(windows) => (b, None),
            b => (heap(), b),
        };
        let mut at = [0; 3];
        let mut o = 0;
        let mut whole = false;
        for k in 0..3 {
            let (a, n, skip) = sp[k];
            if whole {
                at[k] = o + skip;
                o += n;
                continue;
            }
            let file = &self.st.lanes[part[k].file];
            let mut done = 0;
            while done < n {
                loop {
                    let b = self.boost[id].load(Ordering::Relaxed);
                    let hold = if self.rush.load(Ordering::Relaxed) > 0 { rank < 3 && b < 2 } else { rank == 0 && b == 0 && self.soon.load(Ordering::Relaxed) > 0 };
                    if !hold && (rank == 3 || HUSH.load(Ordering::Relaxed) == 0) {
                        break;
                    }
                    std::thread::sleep(Duration::from_micros(100));
                    if self.halt.load(Ordering::Relaxed) {
                        return Err("stopped".into());
                    }
                }
                if self.boost[id].load(Ordering::Relaxed) == 2 {
                    let mut list = Vec::with_capacity(20);
                    let mut from = o;
                    for j in (k..3).filter(|j| part[*j].file == part[k].file) {
                        let (a, n, _) = sp[j];
                        let first = if j == k { done } else { 0 };
                        list.extend((first..n).step_by(PIECE).map(|d| (a + d as u64, from + d, (n - d).min(PIECE))));
                        from += n;
                    }
                    whole = part[k..].iter().all(|p| p.file == part[k].file);
                    if !whole {
                        list.retain(|s| s.1 < o + n);
                    }
                    file.spans(&list, buf.slice_mut())?;
                    break;
                }
                let c = (n - done).min(PIECE);
                let got = file.read(lane, a + done as u64, &mut buf.slice_mut()[o + done..o + done + c])?;
                if got < c && done + got < skip + part[k].len {
                    return Err(format!("expert {l}/{e} is not on disk yet"));
                }
                done += c;
            }
            at[k] = o + skip;
            o += n;
        }
        Ok(match seat {
            Some(mut s) => {
                s.slice_mut()[..total].copy_from_slice(&buf.slice()[..total]);
                (Expert { buf: s, at, part }, Some(buf))
            }
            None => (Expert { buf, at, part }, None),
        })
    }

    fn need_of(&self, k: u32) -> usize {
        self.st.parts(k as usize / NEXP, k as usize % NEXP).iter().map(|p| span(p.off, p.len).1).sum()
    }

    fn work(&self, lane: usize, only: bool) {
        if !only {
            crate::os::background_priority();
        }
        let mut g = self.q.lock().unwrap();
        loop {
            if g.stop {
                return;
            }
            let best = g.queue.iter().filter(|(_, p)| !only || class(**p) == 3).max_by(|a, b| a.1.total_cmp(b.1)).map(|(k, p)| (*k, *p));
            let Some((k, p)) = best else {
                g = self.wake.wait(g).unwrap();
                continue;
            };
            let rank = class(p);
            if rank == 0 && (self.soon.load(Ordering::Relaxed) > 0 || g.flying.values().filter(|v| **v == 0).count() >= if self.calm.load(Ordering::Relaxed) { CALM } else { BUSY }) {
                g = self.wake.wait_timeout(g, Duration::from_millis(3)).unwrap().0;
                continue;
            }
            g.queue.remove(&k);
            if g.ram.contains_key(&k) || g.flying.contains_key(&k) {
                continue;
            }
            if !self.room(&mut g, k, rank > 1) {
                self.count(&g);
                continue;
            }
            g.flying.insert(k, rank);
            self.count(&g);
            let need = self.need_of(k);
            let spare = g.spare.get_mut(&need).and_then(|v| v.pop());
            drop(g);
            let r = self.read(k, spare, rank, lane);
            g = self.q.lock().unwrap();
            g.flying.remove(&k);
            self.count(&g);
            match r {
                Ok((x, back)) => {
                    self.reads.fetch_add(1, Ordering::Relaxed);
                    g.used += x.buf.cap;
                    g.ram.insert(k, Arc::new(x));
                    g.fails = 0;
                    if let Some(b) = back {
                        self.park(&mut g, b);
                    }
                }
                Err(e) => {
                    g.fails += 1;
                    if g.fails >= 12 {
                        g.broken = Some(e);
                    }
                }
            }
            self.ready.notify_all();
        }
    }

    fn count(&self, g: &Inner) {
        let n = g.queue.values().filter(|p| matches!(class(**p), 1 | 2)).count() + g.flying.values().filter(|v| matches!(**v, 1 | 2)).count();
        self.soon.store(n as u64, Ordering::Relaxed);
    }

    fn coldest(g: &Inner, fits: impl Fn(usize) -> bool) -> Option<(u32, f32)> {
        g.ram.iter().filter(|(k, v)| fits(v.buf.cap) && !g.pinned[**k as usize] && !g.core[**k as usize] && Arc::strong_count(v) == 1).map(|(k, _)| (*k, g.heat[*k as usize])).min_by(|a, b| a.1.total_cmp(&b.1))
    }

    fn room(&self, g: &mut Inner, k: u32, force: bool) -> bool {
        let coming = BIG * (g.flying.len() + 1);
        if let Some(loft) = self.loft.as_ref().filter(|l| l.total > g.cap / 4) {
            let need = self.need_of(k);
            loop {
                let heap: usize = g.ram.values().filter(|v| v.buf.gpu == 0).map(|v| v.buf.cap).sum();
                if loft.has(need) || heap + coming <= g.cap.saturating_sub(loft.total) {
                    return true;
                }
                let Some((v, h)) = Self::coldest(g, |c| c <= need + need / 32 && need <= c + c / 32) else { return force };
                if h >= g.heat[k as usize] && !force {
                    return false;
                }
                self.evict(g, v);
            }
        }
        let idle = self.loft.as_ref().map(|l| l.left()).unwrap_or(0);
        while g.used + idle.max(coming) > g.cap {
            let Some((v, h)) = Self::coldest(g, |_| true) else { return force };
            if !force && h >= g.heat[k as usize] {
                return false;
            }
            self.evict(g, v);
        }
        true
    }

    fn fit(&self, g: &mut Inner, loft: usize, free: usize) {
        if free < TIGHT {
            g.cap = g.cap.saturating_sub(TIGHT - free).max(loft + 32 * BIG);
            g.spare.clear();
        } else if free > 2 * TIGHT && g.cap < g.goal {
            g.cap = (g.cap + (free - 2 * TIGHT).min(16 * BIG)).min(g.goal);
        }
        let most = g.cap.saturating_sub(loft);
        let mut heap: usize = g.ram.values().filter(|v| v.buf.gpu == 0).map(|v| v.buf.cap).sum();
        while g.cap < g.goal && heap > most {
            let low = g.ram.iter().filter(|(k, v)| v.buf.gpu == 0 && !g.pinned[**k as usize] && Arc::strong_count(v) == 1).map(|(k, v)| (*k, v.buf.cap, g.heat[*k as usize])).min_by(|a, b| a.2.total_cmp(&b.2));
            let Some((k, size, _)) = low else { return };
            if let Some(x) = g.ram.remove(&k) {
                g.used -= x.buf.cap;
            }
            heap -= size;
        }
    }

    fn evict(&self, g: &mut Inner, k: u32) {
        if let Some(a) = g.ram.remove(&k) {
            g.used -= a.buf.cap;
            if let Ok(x) = Arc::try_unwrap(a) {
                self.park(g, x.buf);
            }
        }
    }

    fn park(&self, g: &mut Inner, b: Aligned) {
        if b.gpu != 0 {
            return;
        }
        let v = g.spare.entry(b.cap).or_default();
        if v.len() < 4 {
            v.push(b);
        }
    }

    fn tidy(&self) {
        crate::os::background_priority();
        let Some(loft) = self.loft.clone() else { return };
        let mut tick = 0u32;
        loop {
            std::thread::sleep(Duration::from_millis(5));
            tick = tick.wrapping_add(1);
            let free = if tick % 100 == 0 { crate::os::memory_status().map(|m| m.avail as usize) } else { None };
            let mut g = self.q.lock().unwrap();
            if g.stop {
                return;
            }
            if let Some(free) = free {
                self.fit(&mut g, loft.total, free);
            }
            let free = |k: &u32, v: &Arc<Expert>| !g.pinned[*k as usize] && Arc::strong_count(v) == 1;
            let top = g.ram.iter().filter(|(k, v)| v.buf.gpu == 0 && free(k, v)).map(|(k, _)| (*k, g.heat[*k as usize])).max_by(|a, b| a.1.total_cmp(&b.1));
            let Some((hot, h)) = top else { continue };
            let size = g.ram[&hot].buf.cap;
            let low = g.ram.iter().filter(|(k, v)| v.buf.gpu != 0 && v.buf.cap >= size && v.buf.cap <= size + size / 32 && free(k, v)).map(|(k, _)| (*k, g.heat[*k as usize])).min_by(|a, b| a.1.total_cmp(&b.1));
            let Some((cold, c)) = low else { continue };
            if h < 1.3 * c {
                drop(g);
                std::thread::sleep(Duration::from_millis(20));
                continue;
            }
            let (a, b) = (g.ram[&cold].clone(), g.ram[&hot].clone());
            let spare = g.spare.get_mut(&a.buf.cap).and_then(|v| v.pop());
            drop(g);
            let mut buf = spare.unwrap_or_else(|| Aligned::new(a.buf.cap));
            let n = a.buf.cap.min(buf.cap);
            buf.slice_mut()[..n].copy_from_slice(&a.buf.slice()[..n]);
            if !self.swap(cold, &a, buf) {
                continue;
            }
            drop(a);
            let Some(mut buf) = loft.take(b.buf.cap) else { continue };
            let n = b.buf.cap.min(buf.cap);
            buf.slice_mut()[..n].copy_from_slice(&b.buf.slice()[..n]);
            self.swap(hot, &b, buf);
        }
    }

    fn swap(&self, k: u32, old: &Arc<Expert>, buf: Aligned) -> bool {
        let mut g = self.q.lock().unwrap();
        if g.stop || !g.ram.get(&k).map(|x| Arc::ptr_eq(x, old)).unwrap_or(false) {
            self.park(&mut g, buf);
            return false;
        }
        g.used = g.used + buf.cap - old.buf.cap;
        g.ram.insert(k, Arc::new(Expert { buf, at: old.at, part: old.part }));
        true
    }

    pub fn calm(&self, on: bool) {
        self.calm.store(on, Ordering::Relaxed);
    }

    pub fn root(&self, keys: &[u32]) {
        let mut g = self.q.lock().unwrap();
        keys.iter().for_each(|k| g.core[*k as usize] = true);
    }

    pub fn drop_ram(&self, k: u32) {
        let mut g = self.q.lock().unwrap();
        self.evict(&mut g, k);
    }

    pub fn get(&self, keys: &[u32]) -> Vec<Option<Arc<Expert>>> {
        let g = self.q.lock().unwrap();
        keys.iter().map(|k| g.ram.get(k).cloned()).collect()
    }

    pub fn hint(&self, wants: &[(u32, f32)], heat: &[(u32, f32)]) {
        let mut g = self.q.lock().unwrap();
        for (k, h) in heat {
            g.heat[*k as usize] = *h;
        }
        for (k, p) in wants {
            if !g.ram.contains_key(k) && !g.flying.contains_key(k) {
                g.queue.insert(*k, *p);
            }
        }
        let (ahead, mut rest): (Vec<_>, Vec<_>) = g.queue.iter().map(|(k, p)| (*k, *p)).partition(|(_, p)| class(*p) > 0);
        if rest.len() > 256 {
            rest.sort_by(|a, b| b.1.total_cmp(&a.1));
            rest.truncate(128);
            g.queue = ahead.into_iter().chain(rest).collect();
        }
        self.wake.notify_all();
    }

    pub fn stock(&self, keys: &[(u32, f32)]) {
        let mut g = self.q.lock().unwrap();
        g.queue.retain(|_, p| class(*p) != 1);
        let n = keys.len().max(1) as f32;
        for (i, (k, h)) in keys.iter().enumerate() {
            g.heat[*k as usize] = *h;
            if !g.ram.contains_key(k) && !g.flying.contains_key(k) {
                g.queue.insert(*k, 1e5 * (2.0 + 8.0 * (1.0 - i as f32 / n)));
            }
        }
        self.count(&g);
        self.wake.notify_all();
    }

    pub fn scale(&self, f: f32) {
        self.q.lock().unwrap().heat.iter_mut().for_each(|h| *h *= f);
    }

    fn settle(&self, k: u32) {
        if self.boost[k as usize].swap(0, Ordering::Relaxed) == 2 {
            self.rush.store(self.rush.load(Ordering::Relaxed).saturating_sub(1), Ordering::Relaxed);
        }
    }

    pub fn forgo(&self, keys: &[u32], all: bool) -> Vec<bool> {
        let mut g = self.q.lock().unwrap();
        let r = keys.iter().map(|k| {
            if !all && (g.flying.contains_key(k) || g.ram.contains_key(k)) {
                return false;
            }
            self.settle(*k);
            g.pinned[*k as usize] = false;
            if g.queue.contains_key(k) {
                g.queue.insert(*k, 50.0);
            }
            true
        }).collect();
        self.count(&g);
        r
    }

    pub fn owe(&self, keys: &[u32]) {
        let mut g = self.q.lock().unwrap();
        for k in keys {
            if !g.ram.contains_key(k) {
                self.boost[*k as usize].fetch_max(1, Ordering::Relaxed);
                if !g.flying.contains_key(k) {
                    g.queue.insert(*k, 2e8);
                }
            }
            g.pinned[*k as usize] = true;
        }
        self.count(&g);
        self.wake.notify_all();
    }

    pub fn fetch(&self, keys: &[(u32, f32)]) {
        let mut g = self.q.lock().unwrap();
        g.queue.retain(|k, p| !(class(*p) == 2 && self.boost[*k as usize].load(Ordering::Relaxed) == 0));
        for (k, p) in keys {
            if !g.ram.contains_key(k) && !g.flying.contains_key(k) {
                g.queue.insert(*k, 1e8 * (1.0 + p.clamp(0.0, 1.0)));
            }
        }
        self.count(&g);
        self.wake.notify_all();
    }

    pub fn paid(&self, keys: &[u32]) -> Vec<Option<Arc<Expert>>> {
        let mut g = self.q.lock().unwrap();
        keys.iter().map(|k| {
            let x = g.ram.get(k).cloned();
            if x.is_some() {
                self.settle(*k);
                g.pinned[*k as usize] = false;
            }
            x
        }).collect()
    }

    pub fn rush(&self, keys: &[u32]) {
        let mut g = self.q.lock().unwrap();
        let mut miss = 0;
        for k in keys {
            if !g.ram.contains_key(k) {
                miss += (self.boost[*k as usize].swap(2, Ordering::Relaxed) != 2) as u64;
                if !g.flying.contains_key(k) {
                    g.queue.insert(*k, 1e9);
                }
            }
            g.pinned[*k as usize] = true;
        }
        self.rush.fetch_add(miss, Ordering::Relaxed);
        self.wake.notify_all();
    }

    pub fn need(&self, keys: &[u32]) -> Result<Vec<Arc<Expert>>, String> {
        let mut g = self.q.lock().unwrap();
        for k in keys {
            if !g.ram.contains_key(k) && !g.flying.contains_key(k) {
                g.queue.insert(*k, 1e9);
            }
            g.pinned[*k as usize] = true;
        }
        self.wake.notify_all();
        while !keys.iter().all(|k| g.ram.contains_key(k)) {
            if let Some(e) = g.broken.take() {
                g.fails = 0;
                self.rush.store(0, Ordering::Relaxed);
                keys.iter().for_each(|k| {
                    self.boost[*k as usize].store(0, Ordering::Relaxed);
                    g.pinned[*k as usize] = false;
                });
                return Err(format!("A part of the model could not be read from the disk ({e})."));
            }
            if g.stop {
                return Err("The model is being turned off.".into());
            }
            for k in keys {
                if !g.ram.contains_key(k) && !g.flying.contains_key(k) && !g.queue.contains_key(k) {
                    g.queue.insert(*k, 1e9);
                    self.wake.notify_all();
                }
            }
            g = self.ready.wait_timeout(g, Duration::from_secs(2)).unwrap().0;
        }
        Ok(keys.iter().map(|k| {
            self.settle(*k);
            g.pinned[*k as usize] = false;
            g.ram[k].clone()
        }).collect())
    }

    pub fn idle(&self) -> bool {
        let g = self.q.lock().unwrap();
        g.queue.is_empty() && g.flying.is_empty()
    }

    pub fn near(&self) -> Vec<u32> {
        let mut o = vec![0u32; ALL / 32];
        let g = self.q.lock().unwrap();
        g.ram.keys().for_each(|k| o[*k as usize / 32] |= 1 << (k % 32));
        o
    }

    pub fn filled(&self) -> (usize, usize) {
        let g = self.q.lock().unwrap();
        (g.used, g.cap.saturating_sub(64 * 9_200_000))
    }

    pub fn stopped(&self) -> bool {
        self.halt.load(Ordering::Relaxed)
    }

    pub fn stop(&self) {
        self.halt.store(true, Ordering::Relaxed);
        self.q.lock().unwrap().stop = true;
        self.wake.notify_all();
        self.ready.notify_all();
        let hands = std::mem::take(&mut *self.hands.lock().unwrap());
        for h in hands {
            let _ = h.join();
        }
        let mut g = self.q.lock().unwrap();
        g.ram.clear();
        g.spare.clear();
        g.used = 0;
    }
}
