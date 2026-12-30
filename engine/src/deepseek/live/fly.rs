use super::*;
use crate::deepseek::crew::{toll, Cells, Crew, Job, Slip, Stay, CELL, RING as CELLS};
use std::sync::atomic::AtomicUsize;
use std::time::Duration;

const ROW: usize = 128 + DIM;
const NEAR: usize = LAYERS * MANY * ROW;
const MAIL: usize = NEAR + LAYERS * NEXP / 32;
const LAND: usize = MAIL + 8;
const GO: usize = MAIL + 16;
const ATE: usize = LAND + 56;
const NOW: usize = MAIL + 112;
const DOOM: usize = MAIL + 160;
const AT: usize = MAIL + 192;
const SIZE: usize = MAIL + 240;
const SLIPS: usize = 128;
const TAB_ROW: usize = 8 + 10 * TOPK;
const MOST: usize = 48;
const MERGED: usize = MOST * 8 + 64 + 64 + MOST;
const EMPTY: u64 = 8192;

#[derive(Clone, Copy)]
struct Rules {
    prot: u32,
    lean: (f32, f32),
    loud: f32,
    slim: f32,
    keep: f32,
    patience: f64,
    strict: bool,
    soon: usize,
    late: usize,
    stay: f32,
    crit: f32,
    hold: (f32, f32),
    risk: f32,
}

const PROSE: Rules = Rules { prot: 3, lean: (0.06, 0.06), loud: 0.0, slim: 0.0, keep: 0.03, patience: 0.7, strict: true, soon: 1, late: 3, stay: 0.1, crit: 0.2, hold: (0.15, 0.15), risk: -1.5 };
const MIDDLE: Rules = Rules { prot: 3, lean: (0.06, 0.06), loud: 0.0, slim: 0.0, keep: 0.03, patience: 0.4, strict: true, soon: 1, late: 3, stay: 0.1, crit: 0.2, hold: (0.35, 0.22), risk: -1.27 };
const CODE: Rules = Rules { prot: 2, lean: (0.12, 0.4), loud: 1.0, slim: 0.05, keep: 0.05, patience: 0.25, strict: false, soon: 1, late: 3, stay: 0.1, crit: 0.2, hold: (0.35, 0.22), risk: -1.27 };
const CAP: f32 = 3.5;
const TIDE: (f32, f32) = (2.0, 0.3);
const FLEET: usize = 2;
const DEEP: u32 = 5;
const REACH: usize = 4;
const FARE: f32 = 1.2;

type Due = (u32, Vec<(usize, f32)>, Arc<Slip>, Option<Arc<Stay>>, f32);

pub(super) struct Fly {
    mail: Host,
    cells: Host,
    sins: u64,
    way: B,
    coef: B,
    pub(super) slot_of: B,
    slot_at: B,
    first: B,
    tab: B,
    bias: B,
    seq: u32,
    trip: u32,
    most: u32,
    total: u32,
    nap: u32,
    misses: u32,
    fine: u32,
    due: Vec<Due>,
    hand: Arc<Cells>,
    crew: Crew,
    lane: Option<Lane>,
}

struct Lane {
    slips: Host,
    xs: u64,
    tab: B,
    out: u64,
    mid: u64,
    next: u32,
    fare: f32,
    kinds: Vec<(u32, u32)>,
    steady: Vec<bool>,
    free: HashMap<usize, Vec<usize>>,
    want: HashMap<usize, usize>,
    moving: Vec<(u32, u32, usize, Arc<Expert>, Option<Arc<Stay>>)>,
    owed: usize,
}

impl Fly {
    fn word(&self, i: usize) -> u32 {
        unsafe { std::ptr::read_volatile((self.mail.p as *const u32).add(i)) }
    }
    fn set(&self, i: usize, v: u32) {
        unsafe { std::ptr::write_volatile((self.mail.p as *mut u32).add(i), v) }
    }
    fn at(&self, i: usize) -> u64 {
        self.mail.a + (i * 4) as u64
    }
    fn doomed(&self) -> bool {
        self.word(DOOM) == self.trip
    }
    fn here(&self, l: usize, n: usize, seq: u32) -> bool {
        l < LAYERS && (0..n).all(|t| self.word((l * MANY + t) * ROW) == seq + l as u32)
    }
}

impl Lane {
    fn near(&self, l: usize) -> [(u32, u32); 2] {
        [self.kinds[l.saturating_sub(1)], self.kinds[l.saturating_sub(2)]]
    }
}

fn kind(t: u32) -> u32 {
    if t == 19 { 15 } else { 4 }
}

fn sail(g: &mut Gpu, from: &Host, mail: &Host, slot: Option<&(B, u64, Option<u32>, usize)>) -> f32 {
    let Some((to, off, _, size)) = slot else { return FARE };
    let flag = unsafe { (mail.p as *mut u32).add(LAND) };
    let mut best = f64::MAX;
    for _ in 0..3 {
        let t0 = Instant::now();
        let sent = (0..4u32).take_while(|i| matches!(g.ship(&[], &[(from.b, (*i as usize * size) as u64, to.b, *off, *size as u64)], (mail.b, LAND as u64 * 4, i + 1)), Ok(true))).count() as u32;
        while sent > 0 && unsafe { std::ptr::read_volatile(flag) } != sent && t0.elapsed() < Duration::from_millis(250) {
            std::hint::spin_loop();
        }
        if sent == 4 {
            best = best.min(t0.elapsed().as_secs_f64() / 4.0);
        }
        unsafe { std::ptr::write_volatile(flag, 0) };
        fence(Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(3));
    }
    if best > 1.0 { FARE } else { (1e3 * best as f32).clamp(0.1, 5.0) }
}

fn spent(stall: &(Option<Instant>, f64)) -> f64 {
    stall.1 + stall.0.map(|t| t.elapsed().as_secs_f64()).unwrap_or(0.0)
}

impl Live {
    pub(super) fn make_fly(&mut self, sins: Standins, room: Option<Host>) -> Result<(), String> {
        let host = |r: (u64, vk::Buffer, *mut u8)| Host { a: r.0, b: r.1, p: r.2 };
        let Some(room) = room else {
            crate::ipc::log("info", "DeepSeek: not enough shared memory for the fast path");
            self.sins = Some(Arc::new(sins));
            return Ok(());
        };
        let sins = Arc::new(unsafe { sins.lay(room.p) });
        self.sins = Some(sins.clone());
        let g = &mut self.g;
        let mail = host(g.post_buffer((SIZE * 4) as u64)?);
        let cells = host(g.host_buffer((CELLS * CELL * 4) as u64)?);
        unsafe {
            std::ptr::write_bytes(mail.p, 0, SIZE * 4);
            std::ptr::write_bytes(cells.p, 0, CELLS * CELL * 4);
        }
        let mut buf = |len: usize| -> Result<B, String> {
            let (a, b) = g.buffer((len * 4) as u64)?;
            Ok(B { a, b })
        };
        let (slot_of, slot_at, first) = (buf(LAYERS * NEXP)?, buf(self.slots.len().max(1) * 2)?, buf(LAYERS * DIM)?);
        let (tab, bias) = (buf(NG * TAB_ROW + MERGED)?, buf(LAYERS * NEXP)?);
        let (way, coef) = (buf(4096)?, buf(NG * TOPK * 5)?);
        let lane = if g.ports() {
            let slips = host(g.host_buffer((SLIPS * 32 * 4) as u64)?);
            unsafe { std::ptr::write_bytes(slips.p, 0, SLIPS * 32 * 4) };
            let mut buf = |len: usize| -> Result<B, String> {
                let (a, b) = g.buffer((len * 4) as u64)?;
                Ok(B { a, b })
            };
            let (xs, tab, out, mid) = (buf(LAYERS * MANY * small(DIM))?.a, buf(256)?, buf(2 * MANY * DIM)?.a, buf(2 * MANY * small(FF))?.a);
            g.fill_zero(tab.b, 1024);
            let mut want: HashMap<usize, usize> = HashMap::new();
            for l in 0..LAYERS {
                *want.entry(self.st.parts(l, 0).iter().map(|p| p.len).sum()).or_default() += 1;
            }
            want.values_mut().for_each(|w| *w = (*w * 3).div_ceil(10).max(3));
            let kinds: Vec<(u32, u32)> = (0..LAYERS).map(|l| self.st.parts(l, 0)).map(|p| (kind(p[0].ty), kind(p[2].ty))).collect();
            let steady = (0..LAYERS).map(|l| l + REACH < LAYERS && (l + 1..=l + REACH + 1).all(|m| kinds[m - 1] == kinds[l] || kinds[m.saturating_sub(2)] == kinds[l])).collect();
            Some(Lane { slips, xs, tab, out, mid, next: 0, fare: sail(g, &room, &mail, self.slots.first()), kinds, steady, free: HashMap::new(), want, moving: Vec::new(), owed: 0 })
        } else {
            None
        };
        let b: Vec<u32> = self.layers.iter().flat_map(|l| l.bias.iter().map(|v| v.to_bits())).collect();
        g.update_u32(bias.b, 0, &b);
        let at: Vec<u32> = self.slots.iter().flat_map(|s| [s.0.a as u32, (s.0.a >> 32) as u32]).collect();
        if !at.is_empty() {
            g.update_u32(slot_at.b, 0, &at);
        }
        g.fill_u32(slot_of.b, (LAYERS * NEXP * 4) as u64, u32::MAX);
        g.fill_zero(way.b, 16384);
        g.submit_wait()?;
        let probe = mail.a + ((DOOM + 8) * 4) as u64;
        let polls = 20_000u32;
        let p = Push::new().addr(probe).addr(probe + 8).u32(u32::MAX).u32(1).u32(polls).u32(polls);
        let mut per = f64::MAX;
        for _ in 0..24 {
            (8..16).for_each(|i| unsafe { std::ptr::write_volatile((mail.p as *mut u32).add(DOOM + i), 0) });
            fence(Ordering::SeqCst);
            let t0 = Instant::now();
            g.dispatch("ds_wait", &p, 1);
            g.submit_wait()?;
            per = per.min(t0.elapsed().as_secs_f64() / polls as f64);
        }
        let per = per.max(1e-8);
        let (most, total) = ((0.9 / per).clamp(20_000.0, 4e6) as u32, (1.3 / per).clamp(50_000.0, 1e7) as u32);
        let hand = Arc::new(Cells { to: cells.p, count: unsafe { (mail.p as *mut u32).add(MAIL) }, next: Default::default() });
        let (perf, all) = crate::os::cpu_topology().map(|t| (t.perf_cores as usize, t.physical_cores as usize)).unwrap_or((4, 4));
        let hands = super::super::crew::hands(perf, all, pool::get().size());
        crate::ipc::log("info", format!("DeepSeek works with {hands} threads on {perf} fast and {} small cores", all.saturating_sub(perf)));
        let crew = Crew::new(hands, GCUT, PUFF, sins, hand.clone());
        self.fly = Some(Fly { mail, cells, sins: room.a, way, coef, slot_of, slot_at, first, tab, bias, seq: 0, trip: 0, most, total, nap: most / 2000, misses: 0, fine: 0, due: Vec::new(), hand, crew, lane });
        Ok(())
    }

    pub(super) fn can_fly(&self) -> bool {
        !cfg!(target_os = "macos") && self.mode == Mode::Fast && self.start.len() == LAYERS && self.fly.as_ref().map(|f| f.misses < 4 || f.misses * 4 <= f.fine).unwrap_or(false)
    }

    pub(super) fn ships(&self) -> bool {
        self.fly.as_ref().map(|f| f.lane.is_some()).unwrap_or(false)
    }

    pub(super) fn held(&self) -> Vec<bool> {
        let mut v = vec![false; self.slots.len()];
        if let Some(a) = self.fly.as_ref().and_then(|f| f.lane.as_ref()) {
            a.free.values().flatten().for_each(|s| v[*s] = true);
            a.moving.iter().for_each(|m| v[m.2] = true);
        }
        v
    }

    pub(super) fn land(&mut self) {
        let Some(f) = self.fly.as_mut() else { return };
        let due = std::mem::take(&mut f.due);
        due.iter().filter_map(|d| d.3.as_ref()).for_each(|s| s.done());
        f.crew.at(usize::MAX);
        self.tiers.forgo(&due.iter().map(|d| d.0).collect::<Vec<_>>(), true);
        self.rested();
    }

    fn rested(&mut self) {
        if let Some(t) = self.stall.0.take() {
            self.stall.1 += t.elapsed().as_secs_f64();
        }
    }

    fn dock(&mut self) {
        let Some(mut lane) = self.fly.as_mut().and_then(|f| f.lane.take()) else { return };
        let landed = self.fly.as_ref().unwrap().word(LAND);
        let mut low: HashMap<usize, Vec<(f32, usize)>> = HashMap::new();
        for (i, v) in self.slots.iter().enumerate() {
            if let Some(k) = v.2 {
                low.entry(v.3).or_default().push((self.heat[k as usize], i));
            }
        }
        low.values_mut().for_each(|v| v.sort_by(|a, b| b.0.total_cmp(&a.0)));
        let mut home = Vec::new();
        lane.moving.retain(|m| {
            let there = landed.wrapping_sub(m.0) as i32 > 0;
            if there {
                home.push((m.1, m.2));
            }
            !there
        });
        home.sort_by(|a, b| self.heat[b.0 as usize].total_cmp(&self.heat[a.0 as usize]));
        lane.owed = lane.moving.iter().filter(|m| m.4.is_some()).count();
        for (k, slot) in home {
            let size = self.slots[slot].3;
            let v = low.entry(size).or_default();
            let hot = v.last().map(|l| self.heat[k as usize] > l.0 * 1.1).unwrap_or(false) && !self.slot_of.contains_key(&k);
            let Some((_, old)) = v.pop().filter(|_| hot) else {
                lane.free.entry(size).or_default().push(slot);
                continue;
            };
            self.empty(old);
            lane.free.entry(size).or_default().push(old);
            self.slots[slot].2 = Some(k);
            self.slot_of.insert(k, slot);
            self.note_slot(k, slot as u32);
            self.tiers.drop_ram(k);
            self.stats.promoted += 1;
        }
        for (size, want) in &lane.want {
            let flying = lane.moving.iter().filter(|m| self.slots[m.2].3 == *size).count();
            let have = lane.free.entry(*size).or_default();
            let v = low.entry(*size).or_default();
            while have.len() + flying < (*want).min(v.len() / 2) {
                let Some((_, old)) = v.pop() else { break };
                self.empty(old);
                have.push(old);
            }
        }
        self.fly.as_mut().unwrap().lane = Some(lane);
    }

    fn empty(&mut self, slot: usize) {
        if let Some(o) = self.slots[slot].2.take() {
            self.slot_of.remove(&o);
            self.note_slot(o, u32::MAX);
        }
    }

    fn landfall(&mut self) {
        let Some(f) = self.fly.as_mut() else { return };
        let landed = f.word(LAND);
        let Some(lane) = f.lane.as_mut().filter(|a| a.owed > 0) else { return };
        for m in lane.moving.iter_mut().filter(|m| m.4.is_some() && landed.wrapping_sub(m.0) as i32 > 0) {
            if let Some(s) = m.4.take() {
                s.done();
                lane.owed -= 1;
            }
        }
    }

    fn afloat(&self) -> u32 {
        let f = self.fly.as_ref().unwrap();
        f.lane.as_ref().map(|a| a.next.wrapping_sub(f.word(LAND))).unwrap_or(0)
    }

    fn embark(&mut self, l: usize, now: usize, trip: u32, j: Job) -> Result<(), Job> {
        if j.ex.buf.gpu == 0 || j.slip.from != l {
            return Err(j);
        }
        let Some(mut lane) = self.fly.as_mut().and_then(|f| f.lane.take()) else { return Err(j) };
        let r = self.board(&mut lane, l, now, trip, j);
        self.fly.as_mut().unwrap().lane = Some(lane);
        r
    }

    fn board(&mut self, lane: &mut Lane, l: usize, now: usize, trip: u32, j: Job) -> Result<(), Job> {
        let f = self.fly.as_ref().unwrap();
        let size = self.size_of(l);
        let mut slot = lane.free.get_mut(&size).and_then(|v| v.pop());
        if slot.is_none() && now > 0 {
            let ate = f.word(ATE + now - 1);
            let cold = (0..lane.moving.len())
                .filter(|i| {
                    let m = &lane.moving[*i];
                    m.4.is_none() && self.slots[m.2].3 == size && ate.wrapping_sub(m.0) as i32 > 0
                })
                .min_by(|a, b| self.heat[lane.moving[*a].1 as usize].total_cmp(&self.heat[lane.moving[*b].1 as usize]));
            slot = cold.map(|i| lane.moving.swap_remove(i).2);
        }
        let Some(slot) = slot else { return Err(j) };
        let (to, off) = (self.slots[slot].0, self.slots[slot].1);
        let mut list = Vec::with_capacity(3);
        let mut at = 0u64;
        let mut e = [0u32; 32];
        for p in 0..3 {
            let Some((b, o)) = self.g.whose(j.ex.buf.gpu + j.ex.at[p] as u64) else {
                lane.free.entry(size).or_default().push(slot);
                return Err(j);
            };
            list.push((b, o, to.b, off + at, j.ex.part[p].len as u64));
            e[4 + 2 * p] = (to.a + at) as u32;
            e[5 + 2 * p] = ((to.a + at) >> 32) as u32;
            at += pad(j.ex.part[p].len) as u64;
        }
        let id = lane.next;
        e[0] = id;
        e[1] = trip;
        e[2] = l as u32;
        e[3] = lane.kinds[l].0 << 8 | lane.kinds[l].1;
        e[10] = j.uses.len() as u32;
        for (i, (t, w)) in j.uses.iter().enumerate() {
            e[11] |= 1 << t;
            e[12 + i] = *t as u32;
            e[20 + i] = w.to_bits();
        }
        lane.slips.put(id as usize % SLIPS * 128, &e);
        fence(Ordering::SeqCst);
        if !matches!(self.g.ship(&[], &list, (f.mail.b, LAND as u64 * 4, id.wrapping_add(1))), Ok(true)) {
            lane.free.entry(size).or_default().push(slot);
            return Err(j);
        }
        if let Some(s) = &self.sins {
            let mut y = vec![0f32; (j.uses.iter().map(|u| u.0).max().unwrap_or(0) + 1) * DIM];
            j.uses.iter().for_each(|(t, w)| s.one(j.k, j.slip.x(*t), -w * PUFF, &mut y[t * DIM..(t + 1) * DIM]));
            f.hand.post(trip, l, &j.uses, &y);
        }
        self.stats.held += j.own as f64;
        lane.next = id.wrapping_add(1);
        lane.owed += j.stay.is_some() as usize;
        lane.moving.push((id, j.k, slot, j.ex, j.stay));
        Ok(())
    }

    fn hark(&mut self, at: usize) {
        let f = self.fly.as_ref().unwrap();
        let p = Push::new().addr(f.at(at)).addr(f.at(DOOM)).u32(f.trip).u32(f.trip).u32(f.most).u32(f.total);
        self.g.dispatch("ds_wait", &p, 1);
    }

    fn call(&mut self, l: usize) {
        let f = self.fly.as_ref().unwrap();
        let Some(a) = &f.lane else { return };
        let k = a.near(l);
        let p = Push::new().addr(a.slips.a).addr(f.at(LAND)).addr(a.tab.a).u32(l as u32).u32(f.trip).u32(k[0].0 << 8 | k[0].1).u32(k[1].0 << 8 | k[1].1).u32(SLIPS as u32).u32(MANY as u32);
        self.g.dispatch("ds_lane", &p, 1);
    }

    fn haul_in(&mut self, l: usize, n: usize) {
        let Some(a) = &self.fly.as_ref().unwrap().lane else { return };
        let k = a.near(l);
        for (i, k) in k.iter().enumerate() {
            let at = a.tab.a + ((16 + 64 * i) * 4) as u64;
            let p = Push::new().addr(at).addr(at + 32).addr(a.xs).addr(a.mid + (i * MANY * small(FF) * 4) as u64).addr(self.book).u32(DIM as u32).u32(FF as u32).u32(small(DIM) as u32 / 4);
            self.g.form("e_gu", n, k.0, &p, groups(FF, 64), 1);
        }
    }

    fn haul_out(&mut self, l: usize, n: usize) {
        let Some(a) = &self.fly.as_ref().unwrap().lane else { return };
        let k = a.near(l);
        for (i, k) in k.iter().enumerate() {
            let at = a.tab.a + ((16 + 64 * i) * 4) as u64;
            let p = Push::new().addr(at).addr(at + 64).addr(at + 96).addr(a.mid + (i * MANY * small(FF) * 4) as u64).addr(a.out + (i * MANY * DIM * 4) as u64).addr(self.book).u32(FF as u32).u32(DIM as u32).u32(1);
            self.g.form("e_dn", n, k.1, &p, groups(DIM, 64), 1);
        }
    }

    fn peek(&mut self, l: usize, n: usize, last: bool) {
        let f = self.fly.as_ref().unwrap();
        let p = Push::new().addr(self.s["ma"].a).addr(self.s["mf"].a).addr(f.way.a).addr(f.at(MAIL)).addr(f.cells.a).u32(l as u32).u32(f.trip).u32(n as u32).u32(last as u32).u32(CELLS as u32).u32(CELL as u32);
        self.g.dispatch("ds_look", &p, 1);
    }

    fn down(&mut self, l: usize, n: usize, last: bool) {
        let b = |k: &str| self.s[k].a;
        let f = self.fly.as_ref().unwrap();
        let (tab, out) = f.lane.as_ref().map(|a| (a.tab.a, a.out)).unwrap_or((f.way.a + EMPTY, f.way.a + EMPTY));
        let p = Push::new().addr(f.cells.a).addr(b("po")).addr(b("pl")).addr(b("y")).addr(b("h")).addr(b("mf")).addr(f.way.a).addr(tab).addr(out).u32(last as u32).u32(l as u32);
        self.g.dispatch2("ds_down", &p, groups(DIM / 4, 256), n as u32);
    }

    fn flown(&mut self, l: usize, n: usize, pre: u64, seq: u32) {
        if self.layers[l].gram.is_some() {
            self.hark(MAIL + if l == 1 { 1 } else { 2 });
            self.g.barrier();
        }
        let b = |k: &str| self.s[k].a;
        let (ma, mf, x, y, lg, po, pl, qm, qh) = (b("ma"), b("mf"), b("x"), b("y"), b("lg"), b("po"), b("pl"), b("qm"), b("qh"));
        let qx = self.fly.as_ref().unwrap().lane.as_ref().map(|a| a.xs + (l * MANY * small(DIM) * 4) as u64).unwrap_or(b("qx"));
        self.lead(l, n, pre, qx);
        let (door, wg, wu, wd) = (self.layers[l].door, self.layers[l].sg, self.layers[l].su, self.layers[l].sd);
        let part = self.st.parts(l, 0);
        let (up, down) = (pad(part[0].len) as u32, (pad(part[0].len) + pad(part[1].len)) as u32);
        let (kg, kd) = (kind(part[0].ty), kind(part[2].ty));
        let step = small(DIM) as u32 / 4;
        let base = l * MANY * ROW;
        let f = self.fly.as_ref().unwrap();
        let (tab, sins, coef) = (f.tab.a, f.sins, f.coef.a);
        let rules = self.rules();
        let prot = if self.pos < maths::FIRST || !self.told { TOPK as u32 } else { rules.prot };
        let say = Push::new().addr(x).addr(f.at(base)).u32(ROW as u32 / 4);
        let route = Push::new().addr(lg).addr(x).addr(ma).addr(mf).addr(f.bias.a).addr(f.slot_of.a).addr(f.slot_at.a).addr(tab).addr(f.at(base)).addr(f.first.a).u32(l as u32).u32(up).u32(down).u32(seq).u32(TAB_ROW as u32).u32(ROW as u32).u32((NEAR + l * NEXP / 32 - base) as u32).u32(prot | ((rules.slim * 1e4) as u32) << 8).f32(rules.lean.0).f32(rules.lean.1).f32(NEVER).f32(rules.loud);
        let p = Push::new().addr(door.0).addr(door.1).addr(qx).addr(lg).u32(DIM as u32).u32(NEXP as u32).u32(step);
        self.g.form("v8", n, 0, &p, groups(NEXP, 64), 1);
        let p = Push::new().addr(wg.qs).addr(wg.sc).addr(wu.qs).addr(wu.sc).addr(qx).addr(qm).u32(DIM as u32).u32(FF as u32).u32(step);
        self.g.form("v4gu", n, 0, &p, groups(FF, 64), 1);
        self.g.dispatch2("ds_say", &say, groups(DIM / 4, 256), n as u32);
        self.g.barrier();
        self.g.dispatch("ds_route", &route, n as u32);
        self.v4(wd, qm, y, n);
        let (soon, late) = self.slack_of();
        if late * soon == 0 {
            self.g.barrier();
        }
        if l >= late {
            self.hark(GO + l - late);
        }
        if l >= soon {
            self.hark(NOW + l - soon);
        }
        self.g.barrier();
        let gt = tab + (NG * TAB_ROW * 4) as u64;
        let (pairs, pw) = (gt + (MOST * 8 * 4) as u64, gt + ((MOST * 8 + 64) * 4) as u64);
        let p = Push::new().addr(tab).addr(gt).u32(n as u32).u32(TAB_ROW as u32);
        self.g.dispatch("ds_merge", &p, 1);
        self.call(l);
        self.g.barrier();
        let p = Push::new().addr(tab).addr(sins).addr(x).addr(coef).u32(TAB_ROW as u32).f32(PUFF);
        self.g.dispatch2("ds_sin1", &p, TOPK as u32, n as u32);
        self.haul_in(l, n);
        let p = Push::new().addr(gt).addr(pairs).addr(qx).addr(qh).addr(self.book).u32(DIM as u32).u32(FF as u32).u32(step);
        self.g.form("e_gu", n, kg, &p, groups(FF, 64), (n * TOPK) as u32);
        self.g.barrier();
        self.hark(AT + l);
        let p = Push::new().addr(tab).addr(sins).addr(coef).addr(pl).u32(TAB_ROW as u32);
        self.g.dispatch2("ds_sin2", &p, 20, n as u32);
        self.haul_out(l, n);
        let p = Push::new().addr(gt).addr(pairs).addr(pw).addr(qh).addr(po).addr(self.book).u32(FF as u32).u32(DIM as u32).u32((n * TOPK) as u32);
        self.g.form("e_dn", n, kd, &p, groups(DIM, 64), 1);
        self.g.barrier();
        self.peek(l, n, false);
        self.g.barrier();
        self.down(l, n, false);
        self.g.barrier();
        if l + 1 < LAYERS {
            self.tap(l, n);
        }
    }

    fn slack_of(&self) -> (usize, usize) {
        let r = self.rules();
        (r.soon, r.late)
    }

    fn rules(&self) -> Rules {
        match self.pace {
            Pace::Calm => PROSE,
            Pace::Brisk => MIDDLE,
            Pace::Swift => CODE,
        }
    }

    fn ground(&mut self, n: usize) {
        let (soon, late) = self.slack_of();
        for from in LAYERS - late..LAYERS {
            self.hark(GO + from);
            self.g.barrier();
        }
        for from in LAYERS - soon..LAYERS {
            self.hark(NOW + from);
            self.g.barrier();
        }
        let f = self.fly.as_ref().unwrap();
        let p = Push::new().addr(f.at(MAIL + 3)).u32(f.trip).u32(f.nap);
        self.g.dispatch("ds_nap", &p, 1);
        self.g.barrier();
        self.call(LAYERS);
        self.g.barrier();
        self.haul_in(LAYERS, n);
        self.g.barrier();
        self.haul_out(LAYERS, n);
        self.peek(LAYERS - 1, n, true);
        self.g.barrier();
        self.down(LAYERS, n, true);
        self.g.barrier();
        self.tap(LAYERS - 1, n);
        self.learn(n);
    }

    pub(super) fn glide(&mut self, n: usize, want: bool) -> Result<bool, String> {
        let mf = self.b("mf").a;
        self.stall = (None, 0.0);
        self.miss = vec![Vec::new(); n];
        let base = self.sense.first().copied().unwrap_or(-1e9);
        self.omen = (0..n).map(|t| if self.pos + t < self.fore || self.joined.get(t).copied().unwrap_or(false) { 1e9 } else { base }).collect();
        let f = self.fly.as_mut().unwrap();
        if f.seq as usize > u32::MAX as usize - 2 * LAYERS {
            f.seq = 0;
        }
        f.trip = f.trip.wrapping_add(1).max(1);
        let (seq, trip, first) = (f.seq + 1, f.trip, f.first.b);
        f.seq += LAYERS as u32;
        if !self.told {
            let v: Vec<u32> = self.start.iter().flatten().map(|v| v.to_bits()).collect();
            self.g.update_u32(first, 0, &v);
            self.told = true;
        }
        self.dock();
        self.g.barrier();
        let near = self.tiers.near();
        let f = self.fly.as_ref().unwrap();
        near.iter().enumerate().for_each(|(i, w)| f.set(NEAR + i, *w));
        for l in 0..LAYERS {
            self.flown(l, n, mf, seq + l as u32);
        }
        self.ground(n);
        if want {
            self.finish(n);
        }
        self.g.submit()?;
        let ok = self.follow_along(n, seq, trip)?;
        let t0 = Instant::now();
        while ok && !self.fly.as_ref().unwrap().due.is_empty() && t0.elapsed().as_secs_f64() < 0.2 {
            self.settle(LAYERS, trip);
            self.landfall();
            std::hint::spin_loop();
        }
        self.let_go();
        while ok && self.fly.as_ref().unwrap().lane.as_ref().map(|a| a.owed > 0).unwrap_or(false) && t0.elapsed().as_secs_f64() < 0.05 {
            self.landfall();
            std::hint::spin_loop();
        }
        let f = self.fly.as_ref().unwrap();
        while ok && !f.crew.idle() && t0.elapsed().as_secs_f64() < 0.0015 {
            std::hint::spin_loop();
        }
        f.set(MAIL + 3, trip);
        while ok && f.crew.backlog() > 0 && t0.elapsed().as_secs_f64() < 0.3 {
            std::hint::spin_loop();
        }
        f.crew.at(usize::MAX);
        self.stats.held += f.crew.gave();
        self.stats.wait += spent(&self.stall);
        self.g.wait()?;
        self.eg.wait()?;
        let f = self.fly.as_mut().unwrap();
        if !ok || f.doomed() {
            f.misses += 1;
            self.stats.gave_up += 1;
            return Ok(false);
        }
        f.fine += 1;
        self.stats.trips += 1;
        Ok(true)
    }

    fn follow_along(&mut self, n: usize, seq: u32, trip: u32) -> Result<bool, String> {
        let mut fed = [false; 2];
        for l in 0..LAYERS {
            let t0 = Instant::now();
            loop {
                let f = self.fly.as_ref().unwrap();
                for w in 0..2 {
                    if !fed[w] && self.eg.ready(w) {
                        fence(Ordering::SeqCst);
                        f.set(MAIL + 1 + w, trip);
                        fed[w] = true;
                    }
                }
                if f.here(l, n, seq) {
                    break;
                }
                if f.doomed() {
                    return Ok(false);
                }
                let due = !f.due.is_empty();
                self.landfall();
                if l > 0 && due {
                    self.settle(l - 1, trip);
                    if spent(&self.stall) >= self.rules().patience {
                        self.let_go();
                    }
                }
                std::hint::spin_loop();
                if t0.elapsed() > Duration::from_secs(20) {
                    return Err("the GPU stopped responding".into());
                }
            }
            fence(Ordering::Acquire);
            let f = self.fly.as_ref().unwrap();
            let mut now = l;
            while f.here(now + 1, n, seq) {
                now += 1;
            }
            f.crew.at(now);
            self.hand_out(l, now, n, trip);
        }
        Ok(true)
    }

    fn hand_out(&mut self, l: usize, now: usize, n: usize, trip: u32) {
        let row = |t: usize| (l * MANY + t) * ROW;
        let left = |e: usize| self.sins.as_ref().map(|s| s.left(key(l, e))).unwrap_or(1.0);
        let trust: Vec<f32> = (0..n).map(|t| self.trust.get(t).copied().unwrap_or(1.0)).collect();
        let rules = self.rules();
        let f = self.fly.as_ref().unwrap();
        let mail = f.mail;
        let pick = |t: usize, at: usize| -> ([usize; TOPK], [f32; TOPK], [f32; TOPK]) {
            let ids: [usize; TOPK] = std::array::from_fn(|k| f.word(row(t) + at + k).min(NEXP as u32 - 1) as usize);
            let w: [f32; TOPK] = std::array::from_fn(|k| f32::from_bits(f.word(row(t) + at + 6 + k)));
            let p: [f32; TOPK] = std::array::from_fn(|k| w[k] * w[k] * left(ids[k]));
            let s = p.iter().sum::<f32>().max(1e-30);
            (ids, w, p.map(|v| v / s * trust[t]))
        };
        let picks: Vec<_> = (0..n).map(|t| (pick(t, 2), pick(t, 66))).collect();
        self.stats.seen += trust.iter().sum::<f32>() as f64;
        let mut uses: Vec<(usize, Vec<(usize, f32, f32)>)> = Vec::with_capacity(n * TOPK);
        let mut heat: Vec<(u32, f32)> = Vec::with_capacity(n * TOPK);
        let mut missed: Vec<u32> = Vec::new();
        for (t, ((ids, w, part), (real, _, share))) in picks.iter().enumerate() {
            for k in 0..TOPK {
                match uses.iter_mut().find(|u| u.0 == ids[k]) {
                    Some(u) => u.1.push((t, w[k], part[k])),
                    None => uses.push((ids[k], vec![(t, w[k], part[k])])),
                }
            }
            if 1 + (l + 1) * NEXP <= self.sense.len() {
                (0..TOPK).for_each(|k| self.omen[t] += self.sense[1 + l * NEXP + real[k]] * (share[k] / trust[t].max(1e-6)).sqrt());
            }
            let age = FADE.powi(-(t as i32));
            for k in 0..TOPK {
                let e = key(l, real[k]);
                self.heat[e as usize] += share[k] * age * self.gain;
                self.used[e as usize] += share[k];
                heat.push((e, self.heat[e as usize]));
                if !ids.contains(&real[k]) && !self.slot_of.contains_key(&e) && !missed.contains(&e) {
                    missed.push(e);
                }
            }
        }
        let known = 1 + l * NEXP >= self.sense.len() || self.care < NEVER;
        let own = |t: usize, e: usize| -> f32 { picks[t].1.0.iter().position(|x| *x == e).map(|k| picks[t].1.2[k]).unwrap_or(0.0) };
        let mut rest: Vec<(u32, Vec<(usize, f32, f32)>)> = Vec::new();
        for (e, v) in uses {
            let k = key(l, e);
            if !self.slot_of.contains_key(&k) {
                rest.push((k, v));
                continue;
            }
            let run = v.iter().filter(|u| u.2 >= rules.slim * trust[u.0]);
            let (c, sum) = run.fold((0, 0f64), |a, u| (a.0 + 1, a.1 + own(u.0, e) as f64));
            self.stats.gpu += c;
            self.stats.fake += v.len() as u64 - c;
            self.stats.held += sum;
        }
        let keys: Vec<u32> = rest.iter().map(|r| r.0).chain(missed).collect();
        let have = self.tiers.get(&keys);
        let mut near = 0f32;
        for (_, (real, _, share)) in &picks {
            for k in 0..TOPK {
                let e = key(l, real[k]);
                let there = self.slot_of.contains_key(&e) || keys.iter().position(|x| *x == e).map(|i| have[i].is_some()).unwrap_or(false);
                near += if there { share[k] } else { 0.0 };
            }
        }
        self.stats.near += near as f64;
        let mut slip: Option<Arc<Slip>> = None;
        let mut make = || {
            slip.get_or_insert_with(|| {
                let mut x: Vec<f32> = Vec::with_capacity(n * DIM);
                (0..n).for_each(|t| x.extend(mail.take((row(t) + 128) * 4, DIM)));
                Slip::new(l, x)
            })
            .clone()
        };
        let sink: Vec<bool> = if l >= 2 {
            let s = make();
            (0..n).map(|t| maths::anchor(l, self.pos + t, s.x(t), &self.start[l])).collect()
        } else {
            vec![false; n]
        };
        let mut hurry: Vec<bool> = Vec::new();
        let mut wants: Vec<(u32, f32)> = Vec::new();
        let mut jobs = Vec::new();
        let mut due: Vec<Due> = Vec::new();
        for (i, (k, h)) in keys.iter().zip(have).enumerate() {
            let cold = self.heat[*k as usize] / self.gain;
            let Some((_, v)) = rest.get(i) else {
                if h.is_none() {
                    wants.push((*k, cold));
                }
                continue;
            };
            let big: Vec<&(usize, f32, f32)> = v.iter().filter(|u| rules.strict && self.vital(*k) || u.2 >= rules.keep || sink[u.0]).collect();
            self.stats.fake += (v.len() - big.len()) as u64;
            let sum: f32 = big.iter().map(|u| u.2).sum();
            let run: Vec<(usize, f32)> = big.iter().map(|u| (u.0, u.1)).collect();
            let vital = rules.strict && self.vital(*k);
            let mine: f32 = big.iter().map(|u| own(u.0, *k as usize % NEXP)).sum();
            let top = vital || rules.strict && v.iter().any(|u| sink[u.0]);
            let (hold, risk, care) = (if l >= 30 { rules.hold.1 } else { rules.hold.0 }, rules.risk, self.care);
            match h {
                Some(ex) if !run.is_empty() => {
                    self.stats.ram += run.len() as u64;
                    let part = if v.iter().any(|u| sink[u.0]) { sum.max(rules.stay) } else { sum };
                    jobs.push(Job { stay: None, trip, slip: make(), k: *k, ex, worth: sum / (0.4 + 0.6 * run.len() as f32), part, own: mine, top: top || sum >= self.firm, uses: run, until: l + REACH.max(self.slack_of().1) });
                }
                Some(_) => {}
                None => {
                    big.iter().for_each(|u| self.miss[u.0].push((*k, u.2 / trust[u.0].max(0.05))));
                    if top || known && big.iter().any(|u| u.2 >= care || !self.easy && u.2 >= hold && self.omen[u.0] > risk) {
                        self.stats.ssd += run.len() as u64;
                        due.push((*k, run, make(), None, mine));
                        hurry.push(top);
                    } else {
                        self.stats.fake += run.len() as u64;
                        wants.push((*k, cold));
                    }
                }
            }
        }
        let gate = |at: usize, left: usize| {
            let flag = unsafe { (mail.p as *mut u32).add(at + l) };
            if left == 0 {
                unsafe { std::ptr::write_volatile(flag, trip) };
                return None;
            }
            Some(Arc::new(Stay { left: AtomicUsize::new(left), flag, trip }))
        };
        let steady = f.lane.as_ref().map(|a| a.steady[l]).unwrap_or(false);
        let cost = |j: &Job| toll(j.uses.len());
        jobs.sort_by(|a, b| (b.part / cost(b)).total_cmp(&(a.part / cost(a))));
        let mut toil = f.crew.debt();
        let mut sea = self.afloat();
        let pace = f.crew.pace();
        let fare = f.lane.as_ref().map(|a| a.fare).unwrap_or(FARE);
        let (mut went, mut first, mut must, mut once) = (0, 0, 0, 0);
        let mut plan: Vec<(Job, u8, bool)> = Vec::with_capacity(jobs.len());
        for j in jobs {
            let c = cost(&j);
            let crit = j.top || j.part >= rules.crit;
            let fits = steady && !j.top && j.ex.buf.gpu != 0;
            let ship = (sea + 1) as f32 * fare;
            let by_sea = fits && went < FLEET && sea < DEEP && ship <= pace * (toil + c) + if crit { TIDE.1 } else { TIDE.0 };
            let end = if by_sea { ship / pace } else { toil + c };
            if !crit && (j.part < rules.stay || end > CAP) {
                let idle = fits && sea == 0 && went == 0;
                sea += idle as u32;
                went += idle as usize;
                plan.push((j, 0, idle));
                continue;
            }
            once += j.top as usize;
            first += (crit && !j.top) as usize;
            must += !crit as usize;
            if by_sea {
                sea += 1;
                went += 1;
            } else {
                toil += c;
            }
            plan.push((j, 1 + crit as u8, by_sea));
        }
        let quick = hurry.iter().filter(|h| **h).count();
        let prompt = gate(AT, once + quick);
        let (soon, late) = self.slack_of();
        let hasty = gate(NOW, if now <= l + soon { first } else { 0 });
        let gate = gate(GO, if now <= l + late { must + due.len() - quick } else { 0 });
        if !due.is_empty() {
            due.iter_mut().zip(&hurry).for_each(|(d, h)| d.3 = if *h { prompt.clone() } else { gate.clone() });
            self.tiers.rush(&due.iter().map(|d| d.0).collect::<Vec<_>>());
            self.stall.0.get_or_insert_with(Instant::now);
        }
        self.fly.as_mut().unwrap().due.extend(due);
        let mut crew: Vec<Job> = Vec::new();
        for (mut j, kind, by_sea) in plan {
            if j.top {
                j.stay = prompt.clone();
                j.worth = 5000.0;
            } else if kind == 2 {
                j.stay = hasty.clone();
                j.worth = 3000.0;
            } else if kind == 1 {
                j.stay = gate.clone();
                j.worth = 1000.0 - l as f32;
            }
            if by_sea {
                match self.embark(l, now, trip, j) {
                    Ok(()) => continue,
                    Err(back) => j = back,
                }
            }
            crew.push(j);
        }
        if !crew.is_empty() {
            self.fly.as_ref().unwrap().crew.put(crew);
        }
        self.landfall();
        self.settle(now, trip);
        self.tiers.hint(&wants, &heat);
    }

    fn let_go(&mut self) {
        let due = std::mem::take(&mut self.fly.as_mut().unwrap().due);
        due.iter().filter_map(|d| d.3.as_ref()).for_each(|s| s.done());
        self.tiers.forgo(&due.iter().map(|d| d.0).collect::<Vec<_>>(), true);
        self.rested();
    }

    fn settle(&mut self, now: usize, trip: u32) {
        let f = self.fly.as_mut().unwrap();
        if f.due.is_empty() {
            return;
        }
        let keys: Vec<u32> = f.due.iter().map(|d| d.0).collect();
        let got = self.tiers.paid(&keys);
        let mut jobs = Vec::new();
        let mut old = Vec::new();
        for (g, d) in got.into_iter().zip(f.due.drain(..)) {
            if g.is_some() {
                d.1.iter().for_each(|u| self.miss[u.0].retain(|m| m.0 != d.0));
            }
            match g {
                Some(ex) => jobs.push(Job { stay: d.3, trip, slip: d.2, k: d.0, ex, worth: 4000.0, part: 0.5, own: d.4, top: false, uses: d.1, until: now + REACH }),
                None => old.push(d),
            }
        }
        f.due = old;
        if !jobs.is_empty() {
            f.crew.put(jobs);
        }
        if f.due.is_empty() {
            self.rested();
        }
    }
}
