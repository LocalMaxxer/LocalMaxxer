use super::io::{Aligned, Expert, Loft, Store, HUSH};
use super::lut;
use super::maths::{self, freqs, DIM, FF, HEADS, ITOP, LAYERS, NEXP, TOPK};
use super::standin::Standins;
use super::tiers::{key, Tiers};
use crate::gpu::{self, small, Gpu, GpuWeight, Out, Push, MANY};
use crate::kernels::{self, Q8K};
use crate::pool;
use ash::vk;
use std::collections::HashMap;
use std::sync::atomic::{fence, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

mod fly;
mod turbo;

use fly::Fly;
use turbo::Turbo;

pub const NB: usize = 256;
const AB: usize = 16;
const IB: usize = 32;
pub const PER_TOKEN: usize = 3200 + 4 * IB;
const RING: usize = 384;
const PAIRS: usize = 64;
const SPAN: usize = 736;
const RAW: u32 = 24;
const HX: usize = 4 * DIM;
const LBACK: usize = VOCAB * NG * 4;
const BACK_MIX: usize = NB * (DIM + NEXP);
pub const NG: usize = 8;
pub const VOCAB: usize = 129280;

#[derive(Clone, Copy)]
struct B {
    a: u64,
    b: vk::Buffer,
}

#[derive(Clone, Copy)]
struct Host {
    a: u64,
    b: vk::Buffer,
    p: *mut u8,
}

unsafe impl Send for Host {}
unsafe impl Sync for Host {}

impl Host {
    fn put<T: Copy>(&self, at: usize, v: &[T]) {
        unsafe { std::ptr::copy_nonoverlapping(v.as_ptr() as *const u8, self.p.add(at), std::mem::size_of_val(v)) };
    }
    fn take(&self, at: usize, n: usize) -> Vec<f32> {
        let mut o = vec![0f32; n];
        unsafe { std::ptr::copy_nonoverlapping(self.p.add(at) as *const f32, o.as_mut_ptr(), n) };
        o
    }
}

struct Comp {
    kv: GpuWeight,
    gate: Option<GpuWeight>,
    norm: u64,
    ik: GpuWeight,
    knorm: u64,
    ckv: B,
    key: B,
    last: B,
}

struct Layer {
    hc: [(GpuWeight, u64, u64); 2],
    an: u64,
    fnorm: u64,
    qa: GpuWeight,
    qan: u64,
    qb: GpuWeight,
    kv: GpuWeight,
    kvn: u64,
    oa: GpuWeight,
    ob: GpuWeight,
    sink: u64,
    gate: GpuWeight,
    door: (u64, u64),
    sg: GpuWeight,
    su: GpuWeight,
    sd: GpuWeight,
    win: B,
    comp: Option<Comp>,
    idx: Option<(GpuWeight, GpuWeight)>,
    gram: Option<(GpuWeight, u64)>,
    bias: Vec<f32>,
}

#[derive(Default, Clone)]
pub struct Stats {
    pub near: f64,
    pub gpu: u64,
    pub ram: u64,
    pub ssd: u64,
    pub fake: u64,
    pub held: f64,
    pub seen: f64,
    pub promoted: u64,
    pub trips: u64,
    pub gave_up: u64,
    pub wait: f64,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Mode {
    Exact,
    Fast,
}

const NEVER: f32 = 9.0;
const VITAL: f32 = 8.0;
const KEEP: f32 = 0.05;
const WAIT: f32 = 0.25;
const READ_WAIT: (f32, f32) = (0.4, 0.1);
const CUT: f32 = 0.6;
const GCUT: f32 = 0.7;
const PUFF: f32 = 0.4;
const SURE: f32 = 0.5;
const MOST_LATE: usize = 24;
const LAG: usize = 1;
const TAIL: usize = 3;
pub const HALF: usize = 20;
pub const WIDE: usize = 8;
const REFILL: usize = 48;
const FADE: f32 = 0.95;
const KIT: (usize, usize) = (55, 48);
const LEAN: (usize, f32) = (600, 0.18);
const COMMON: usize = 48 << 10;
const LOFT: f64 = 0.68;
const PIECE: usize = 8 << 20;

struct Rows {
    ask: Option<std::sync::mpsc::SyncSender<(Vec<u32>, usize, bool)>>,
    done: Arc<[AtomicU64; 2]>,
    sent: u64,
    fault: Arc<Mutex<Option<String>>>,
    hand: Option<std::thread::JoinHandle<()>>,
}

impl Rows {
    fn new(eg: super::engram::Engram, st: &Arc<Store>, to: Host) -> Rows {
        let done: Arc<[AtomicU64; 2]> = Arc::new(Default::default());
        let fault: Arc<Mutex<Option<String>>> = Default::default();
        let (ask, rx) = std::sync::mpsc::sync_channel::<(Vec<u32>, usize, bool)>(2);
        let (st, end, bad) = (st.clone(), done.clone(), fault.clone());
        let hand = std::thread::spawn(move || {
            let to = to;
            while let Ok((toks, from, soon)) = rx.recv() {
                let one = |w: usize| {
                    let to = &to;
                    match eg.rows_at(&st, &toks, from, w) {
                        Ok(r) if !soon => to.put(w * NB * 6144 * 4, &r),
                        Err(e) if !soon => *bad.lock().unwrap_or_else(|p| p.into_inner()) = Some(e),
                        _ => {}
                    }
                    if !soon {
                        end[w].fetch_add(1, Ordering::Release);
                    }
                };
                if toks.len() - from > NG {
                    std::thread::scope(|s| {
                        s.spawn(|| one(1));
                        one(0);
                    });
                } else {
                    one(0);
                    one(1);
                }
                HUSH.fetch_sub(1, Ordering::Relaxed);
            }
        });
        Rows { ask: Some(ask), done, sent: 0, fault, hand: Some(hand) }
    }
    fn send(&mut self, toks: &[u32], pos0: usize) {
        self.sent += self.tell(toks, pos0, false) as u64;
    }
    fn soon(&self, toks: &[u32], k: u32) {
        let mut t = toks[toks.len().saturating_sub(3)..].to_vec();
        t.push(k);
        self.tell(&t, t.len() - 1, true);
    }
    fn tell(&self, toks: &[u32], pos0: usize, soon: bool) -> bool {
        let a = pos0.saturating_sub(3);
        let Some(ask) = &self.ask else { return false };
        HUSH.fetch_add(1, Ordering::Relaxed);
        let ok = ask.send((toks[a..].to_vec(), pos0 - a, soon)).is_ok();
        if !ok {
            HUSH.fetch_sub(1, Ordering::Relaxed);
        }
        ok
    }
    fn ready(&self, w: usize) -> bool {
        self.done[w].load(Ordering::Acquire) >= self.sent
    }
    fn wait(&self) -> Result<(), String> {
        let mut k = 0u32;
        while !self.ready(0) || !self.ready(1) {
            k += 1;
            if k > 2000 {
                if self.hand.as_ref().map(|h| h.is_finished()).unwrap_or(true) {
                    return Err("The word table reader stopped.".into());
                }
                std::thread::sleep(std::time::Duration::from_micros(50));
            }
            std::hint::spin_loop();
        }
        match self.fault.lock().unwrap_or_else(|p| p.into_inner()).take() {
            Some(e) => Err(format!("The word table could not be read from the disk ({e}).")),
            None => Ok(()),
        }
    }
    fn close(&mut self) {
        self.ask = None;
        if let Some(h) = self.hand.take() {
            let _ = h.join();
        }
    }
}

struct Seen {
    x: Vec<f32>,
    pick: Vec<([u16; TOPK], [f32; TOPK])>,
    ma: Vec<Mix>,
    mf: Vec<Mix>,
}

pub struct Live {
    pub g: Gpu,
    st: Arc<Store>,
    pub tiers: Arc<Tiers>,
    sins: Option<Arc<Standins>>,
    layers: Vec<Layer>,
    onorm: u64,
    head: GpuWeight,
    s: HashMap<&'static str, B>,
    grid: u64,
    book: u64,
    spin: usize,
    rope: Host,
    routed: Host,
    rows: Host,
    embd: Host,
    tab: Host,
    back: Host,
    lback: Host,
    slots: Vec<(B, u64, Option<u32>, usize)>,
    slot_of: HashMap<u32, usize>,
    pub heat: Vec<f32>,
    pub gain: f32,
    pub pos: usize,
    pub fresh: usize,
    pub toks: Vec<u32>,
    eg: Rows,
    pub cap: usize,
    mode: Mode,
    pub stats: Stats,
    fr: [Vec<f64>; 2],
    start: Vec<Vec<f32>>,
    scrap: Vec<Aligned>,
    owed: Vec<Owed>,
    later: Host,
    names: HashMap<u32, Vec<f32>>,
    words: (Vec<u8>, usize),
    pub careful: bool,
    pub reading: bool,
    all: bool,
    fly: Option<Fly>,
    turbo: Option<Turbo>,
    aside: (Option<Arc<Standins>>, Option<Turbo>),
    quiet: bool,
    told: bool,
    stall: (Option<Instant>, f64),
    pub trust: Vec<f32>,
    pub joined: Vec<bool>,
    pub sense: Vec<f32>,
    omen: Vec<f32>,
    pub fore: usize,
    pub care: f32,
    pub firm: f32,
    pub pace: Pace,
    pub easy: bool,
    pub whole: bool,
    wide: Option<Host>,
    pub kits: Vec<Vec<(u32, f32)>>,
    signs: Vec<u8>,
    leans: ([f32; 2], f32),
    settle: usize,
    steps: usize,
    might: Vec<f32>,
    miss: Vec<Vec<(u32, f32)>>,
    debts: Vec<Vec<(u32, f32)>>,
    pub stop: Box<dyn Fn() -> bool + Send>,
    pub used: Vec<f32>,
}

unsafe impl Send for Live {}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Pace {
    Calm,
    Brisk,
    Swift,
}

pub const STOPPED: &str = "stopped";

struct Owed {
    from: usize,
    x: Arc<Vec<f32>>,
    q: Vec<[f32; 4]>,
    light: Vec<(u32, Arc<Expert>, Vec<(usize, f32)>, usize)>,
    due: Vec<(u32, Vec<(usize, f32)>)>,
    y: Vec<f32>,
    got: bool,
}

type Mix = ([f32; 4], [[f32; 4]; 4]);

fn mixes(v: &[f32]) -> Vec<Mix> {
    v.chunks_exact(24).map(|c| {
        let mut m = [[0f32; 4]; 4];
        for j in 0..4 {
            m[j].copy_from_slice(&c[8 + 4 * j..12 + 4 * j]);
        }
        (c[4..8].try_into().unwrap(), m)
    }).collect()
}

fn through(p: &mut [[f32; 4]], m: &[Mix]) {
    for (p, m) in p.iter_mut().zip(m) {
        let q = *p;
        for k in 0..4 {
            p[k] = (0..4).map(|j| m.1[j][k] * q[j]).sum();
        }
    }
}

fn groups(n: usize, k: usize) -> u32 {
    n.div_ceil(k) as u32
}

fn src(l: usize) -> (usize, usize) {
    match l {
        0 | 1 => (0, 0),
        2..=7 => (2, 2),
        8..=13 => (8, 2),
        14..=19 => (14, 2),
        _ => (20, 1),
    }
}

pub struct Setup {
    pub gpu: usize,
    pub cap: usize,
    pub ram: usize,
    pub vram: u64,
    pub spare: u64,
    pub readers: usize,
    pub drafter: Option<std::path::PathBuf>,
}

impl Live {
    pub fn new(st: Arc<Store>, sins: Option<Standins>, pack: &std::path::Path, o: &Setup) -> Result<Live, String> {
        let eg = super::engram::Engram::new(&st)?;
        let mut g = Gpu::open(o.gpu, true)?;
        std::fs::create_dir_all(pack).map_err(|e| format!("cannot create {}: {e}", pack.display()))?;
        let mut layers = Vec::new();
        for l in 0..LAYERS {
            layers.push(load_layer(&mut g, &st, l, o.cap, pack, false)?);
        }
        let head = q4(&mut g, &st, "output.weight", pack)?;
        let onorm = fl(&mut g, &st, "output_norm.weight")?;
        let mut s = HashMap::new();
        for (n, len) in [
            ("h", NB * HX), ("m", NB * 96), ("ma", NB * 24), ("mf", NB * 24), ("x", NB * DIM), ("qr", NB * 1280), ("q", NB * HEADS * 512), ("kvx", NB * 512),
            ("k", AB * 640 * 512), ("kt", AB * 640 * 512), ("sc", AB * 64 * 640), ("o", NB * HEADS * 512), ("r", NB * 8192), ("y", NB * DIM), ("sg", NB * FF), ("su", NB * FF), ("mid", NB * FF),
            ("lg", NB * NEXP), ("cc", NB * 512), ("cg", NB * 512), ("lat", NB * 512), ("ik", NB * 128), ("iq", NB * 4096), ("wt", NB * 32), ("isc", IB * o.cap), ("sel", NB * ITOP),
            ("ekv", NB * 5 * DIM), ("hh", NB * 6 * FF), ("po", NB * 6 * DIM), ("out", NB * DIM), ("logits", VOCAB * NG),
            ("qx", NG * small(DIM)), ("qz", NG * small(1280)), ("qo", NG * small(HEADS * 512)), ("qw", NG * small(8192)), ("qm", NG * small(FF)), ("qh", PAIRS * small(FF)), ("qf", NG * small(DIM)), ("qt", 4 * NG * small(8192)), ("pl", NG * DIM),
        ] {
            let (a, b) = g.buffer((len * 4) as u64)?;
            s.insert(n, B { a, b });
        }
        let host = |r: (u64, vk::Buffer, *mut u8)| Host { a: r.0, b: r.1, p: r.2 };
        let rope = host(g.host_buffer((NB * 64 * 4 * 4) as u64)?);
        let routed = host(g.host_buffer((NB * DIM * 4) as u64)?);
        let rows = host(g.host_buffer((2 * NB * 6144 * 4) as u64)?);
        let embd = host(g.host_buffer((NB * HX * 4) as u64)?);
        let tab = host(g.host_buffer(1 << 20)?);
        let back = host(g.readback_buffer(((NB * (DIM + NEXP) + 48 * NG) * 4) as u64)?);
        let later = host(g.host_buffer((NG * HX * 4) as u64)?);
        let lback = host(g.readback_buffer(LBACK as u64)?);
        let gw = grid_words();
        let (grid, gb) = g.buffer((gw.len() * 4) as u64)?;
        g.upload(gb, 0, unsafe { std::slice::from_raw_parts(gw.as_ptr() as *const u8, gw.len() * 4) })?;
        let book = book(&mut g)?;
        let room = if sins.is_some() { g.readback_buffer(super::standin::BYTES as u64).ok() } else { None };
        let loft = make_loft(&mut g, &st, (o.ram as f64 * LOFT) as usize);
        let tiers = Tiers::new(st.clone(), o.ram, o.readers, loft);
        let eg = Rows::new(eg, &st, rows);
        let mode = if sins.is_some() { Mode::Fast } else { Mode::Exact };
        let mut v = Live {
            g, st, tiers, sins: None, layers, onorm, head, s, grid, book, spin: 0, rope, routed, rows, embd, tab, back, lback,
            slots: Vec::new(), slot_of: HashMap::new(), heat: vec![0.0; LAYERS * NEXP], gain: 1.0, pos: 0, fresh: 0, toks: Vec::new(), eg, cap: o.cap,
            mode, stats: Stats::default(), fr: [freqs(10000.0, false), freqs(160000.0, true)], start: Vec::new(), scrap: Vec::new(),
            owed: Vec::new(), later, names: HashMap::new(), words: (Vec::new(), 0), careful: false, reading: false, all: false, fly: None, turbo: None, aside: (None, None), quiet: false, told: false, stall: (None, 0.0),
            trust: Vec::new(), joined: Vec::new(), sense: Vec::new(), omen: Vec::new(), fore: 0, care: 0.25, firm: 0.2, pace: Pace::Calm, easy: false, whole: false, wide: None, kits: Vec::new(), signs: Vec::new(), leans: ([0.0; 2], 0.0), settle: 0, steps: 0, might: Vec::new(), miss: Vec::new(), debts: Vec::new(), stop: Box::new(|| false), used: vec![0.0; LAYERS * NEXP],
        };
        if let Some(p) = o.drafter.as_ref().filter(|p| p.is_file()) {
            match Turbo::load(&mut v.g, p) {
                Ok(t) => v.turbo = Some(t),
                Err(e) => crate::ipc::log("info", format!("DeepSeek: the drafter was not used: {e}")),
            }
        }
        let (used, slack) = (v.g.vram_used, v.g.slack());
        let left = (v.g.size() + slack).saturating_sub(used + 1_100_000_000).min((o.vram + slack).saturating_sub(used + o.spare));
        v.g.chunk = 128 << 20;
        v.g.hold(96 << 20);
        v.make_slots(left);
        v.g.unhold();
        if let Some(s) = sins {
            v.make_fly(s, room.map(host))?;
        }
        crate::ipc::log("info", format!("DeepSeek: {:.2} GB in VRAM with room for {} experts, {:.1} GB of RAM for experts, context {}, drafter {}", v.g.vram_used as f64 / 1e9, v.slots.len(), o.ram as f64 / 1e9, o.cap, if v.turbo.is_some() { "on" } else { "off" }));
        Ok(v)
    }

    fn make_slots(&mut self, bytes: u64) {
        let nl = self.layers.len();
        let mut class: HashMap<usize, usize> = HashMap::new();
        for l in 0..nl {
            *class.entry(self.st.parts(l, 0).iter().map(|p| p.len).sum()).or_default() += 1;
        }
        let total: usize = class.iter().map(|(s, n)| s * n).sum();
        let mut c: Vec<_> = class.into_iter().collect();
        c.sort();
        for (size, n) in c {
            let room = size + 1024;
            let k = (bytes as f64 * (size * n) as f64 / total as f64 / room as f64) as usize;
            for _ in 0..k {
                let Ok((a, b, o)) = self.g.arena_alloc(room as u64) else { break };
                self.slots.push((B { a, b }, o, None, size));
            }
        }
    }

    fn b(&self, n: &str) -> B {
        self.s[n]
    }

    fn note_slot(&mut self, k: u32, s: u32) {
        if let Some(b) = self.fly.as_ref().map(|f| f.slot_of.b) {
            self.g.update_u32(b, k as u64 * 4, &[s]);
        }
    }

    fn mm(&mut self, w: GpuWeight, x: u64, y: u64, n: usize) {
        if n <= NG && w.kind == "mv_q4r" {
            self.spin += 1;
            let q = self.b("qt").a + (self.spin % 4 * NG * small(8192) * 4) as u64;
            gpu::q8(&mut self.g, x, q, w.cols, n);
            self.g.barrier();
            self.v4(w, q, y, n);
        } else if n <= NG {
            for t in 0..n {
                gpu::mv(&mut self.g, &w, x + (t * w.cols * 4) as u64, y + (t * w.rows * 4) as u64, 0, w.rows, false, 1.0);
            }
        } else {
            gpu::mm_tiled(&mut self.g, &w, x, y, n, w.cols, w.rows, false);
        }
    }

    fn v4(&mut self, w: GpuWeight, x: u64, y: u64, n: usize) {
        gpu::v4(&mut self.g, &w, x, small(w.cols), (0, 0), w.rows, n, Out { at: y, step: w.rows, pack: false, add: false });
    }

    fn rms(&mut self, x: u64, w: u64, n: usize, len: usize) {
        let p = Push::new().addr(x).addr(w).addr(x).u32(len as u32).u32(len as u32).f32(maths::EPS);
        self.g.dispatch("rmsnorm", &p, n as u32);
    }

    fn turn(&mut self, x: u64, tab: u64, rows: usize, len: usize, per: usize, inv: bool) {
        let p = Push::new().addr(x).addr(tab).u32(len as u32).u32(per as u32).f32(if inv { -1.0 } else { 1.0 });
        self.g.dispatch("ds_rope", &p, rows as u32);
    }

    fn keep_row(&mut self, x: u64, o: u64, rows: usize, len: usize, row0: usize, ring: usize, mode: u32, half: bool) {
        let p = Push::new().addr(x).addr(o).u32(len as u32).u32(row0 as u32).u32(ring as u32).u32(mode).u32(half as u32);
        self.g.dispatch("ds_keep", &p, rows as u32);
    }

    fn hcm(&mut self, w: u64, h: u64, m: u64, n: usize) {
        for t in (0..n).step_by(MANY) {
            let p = Push::new().addr(w).addr(h + (t * HX * 4) as u64).addr(m + (t * 96 * 4) as u64);
            self.g.form("ds_hcm", (n - t).min(MANY), 0, &p, 96, 1);
        }
    }

    fn mix(&mut self, hc: (GpuWeight, u64, u64), out: u64, n: usize) {
        let (h, m) = (self.b("h").a, self.b("m").a);
        self.hcm(hc.0.qs, h, m, n);
        self.g.barrier();
        self.stir(hc, out, n);
    }

    fn stir(&mut self, (_, base, scale): (GpuWeight, u64, u64), out: u64, n: usize) {
        let p = Push::new().addr(self.b("h").a).addr(self.b("m").a).addr(scale).addr(base).addr(out);
        self.g.dispatch("ds_mix", &p, n as u32);
    }

    fn sharp(&mut self, m: u64, w: u64, x: u64, q: u64, n: usize) {
        let p = Push::new().addr(self.b("h").a).addr(m).addr(w).addr(x).addr(q);
        self.g.dispatch("pre8", &p, n as u32);
    }

    fn pre(&mut self, m: u64, w: u64, o: u64, n: usize) {
        let p = Push::new().addr(self.b("h").a).addr(m).addr(w).addr(o);
        self.g.dispatch("ds_pre", &p, n as u32);
    }

    fn post(&mut self, m: u64, y: u64, n: usize) {
        let p = Push::new().addr(self.b("h").a).addr(m).addr(y).u32(n as u32);
        self.g.dispatch("ds_post", &p, groups(n * DIM / 4, 256));
    }

    fn attention(&mut self, l: usize, n: usize) {
        let pos0 = self.pos;
        let from = if l < HALF { 0 } else { self.fresh };
        let (sl, ratio) = src(l);
        let b = |k: &str| self.s[k].a;
        let (x, qr, q, kvx, k, kt, sc, o, r, y) = (b("x"), b("qr"), b("q"), b("kvx"), b("k"), b("kt"), b("sc"), b("o"), b("r"), b("y"));
        let (cc, cg, lat, ik, iq, wt, isc, sel) = (b("cc"), b("cg"), b("lat"), b("ik"), b("iq"), b("wt"), b("isc"), b("sel"));
        let rt = self.rope.a + if ratio == 0 { 0 } else { (NB * 64 * 4) as u64 };
        let rl = self.rope.a + (NB * 64 * 4 * if ratio == 2 { 2 } else { 1 }) as u64;
        let (wqa, wqb, wkv, woa, wob) = (self.layers[l].qa, self.layers[l].qb, self.layers[l].kv, self.layers[l].oa, self.layers[l].ob);
        let (qan, kvn, sink, win) = (self.layers[l].qan, self.layers[l].kvn, self.layers[l].sink, self.layers[l].win);
        self.mm(wqa, x, qr, n);
        self.mm(wkv, x, kvx, n);
        let comp = self.layers[l].comp.as_ref().map(|c| (c.kv, c.gate, c.norm, c.ik, c.knorm, c.ckv, c.key, c.last));
        if let Some(c) = &comp {
            self.mm(c.0, x, cc, n);
            if let Some(g) = c.1 {
                self.mm(g, x, cg, n);
            }
        }
        self.g.barrier();
        self.rms(qr, qan, n, 1280);
        self.rms(kvx, kvn, n, 512);
        let (j0, j1) = if ratio == 0 { (0, 0) } else { (pos0 / ratio, (pos0 + n) / ratio) };
        if let Some(c) = &comp {
            if j1 > j0 {
                let p = Push::new().addr(cc).addr(cg).addr(c.7.a).addr(c.2).addr(lat).u32(pos0 as u32).u32(ratio as u32);
                self.g.dispatch("ds_pair", &p, (j1 - j0) as u32);
            }
        }
        self.g.barrier();
        self.mm(wqb, qr, q, n);
        self.turn(kvx, rt, n, 512, 1, false);
        let sparse = ratio > 0 && (pos0 + n) / ratio > ITOP;
        if let Some(c) = &comp {
            if ratio == 2 {
                let (bc, bg) = (self.b("cc").b, self.b("cg").b);
                for t in n.saturating_sub(16)..n {
                    let at = ((pos0 + t) % 16 * 2048) as u64;
                    self.g.copy(bc, (t * 2048) as u64, c.7.b, at, 2048);
                    self.g.copy(bg, (t * 2048) as u64, c.7.b, 32768 + at, 2048);
                }
            }
            if j1 > j0 {
                self.mm(c.3, lat, ik, j1 - j0);
                self.g.barrier();
                self.rms(ik, c.4, j1 - j0, 128);
                self.turn(lat, rl, j1 - j0, 512, 1, false);
                self.g.barrier();
                self.turn(ik, rl, j1 - j0, 128, 1, false);
                self.keep_row(lat, c.5.a, j1 - j0, 512, j0, self.cap, 2, true);
                self.g.barrier();
                self.keep_row(ik, c.6.a, j1 - j0, 128, j0, self.cap, 1, true);
            }
        }
        if let (Some((qb, proj)), true) = (self.layers[l].idx, sparse) {
            self.mm(qb, qr, iq, n);
            self.mm(proj, x, wt, n);
            self.g.barrier();
            self.turn(iq, rt, n * 32, 128, 32, false);
            self.g.barrier();
            self.keep_row(iq, iq, n * 32, 128, 0, 1 << 30, 1, false);
            self.g.barrier();
            let kb = self.layers[sl].comp.as_ref().unwrap().key.a;
            for a in (0..n).step_by(IB) {
                let (m, at) = ((n - a).min(IB), pos0 + a);
                let p = Push::new().addr(iq + (a * 4096 * 4) as u64).addr(wt + (a * 32 * 4) as u64).addr(kb).addr(isc).u32(at as u32).u32(ratio as u32).u32(self.cap as u32);
                self.g.dispatch2("ds_iscore", &p, groups((at + m) / ratio, 256), m as u32);
                self.g.barrier();
                let p = Push::new().addr(isc).addr(sel + (a * ITOP * 4) as u64).u32(at as u32).u32(ITOP as u32).u32(self.cap as u32).u32(ratio as u32);
                self.g.dispatch("ds_itopk", &p, m as u32);
                self.g.barrier();
            }
        }
        self.g.barrier();
        self.turn(q, rt, n * HEADS, 512, HEADS, false);
        self.keep_row(kvx, win.a, n, 512, pos0, RING, 0, true);
        self.g.barrier();
        let ckv = if ratio > 0 { self.layers[sl].comp.as_ref().unwrap().ckv.a } else { win.a };
        for a in (0..n).step_by(AB) {
            let m = (n - a).min(AB);
            let p0 = pos0 + a;
            let nk = |t: usize| (((p0 + t + 1 - from).min(128) + if ratio > 0 { ((p0 + t + 1) / ratio).min(ITOP) } else { 0 }) + 31) & !31;
            let top = (0..m).map(nk).max().unwrap();
            let p = Push::new().addr(win.a).addr(ckv).addr(sel + (a * ITOP * 4) as u64).addr(k).addr(kt).u32(p0 as u32).u32(RING as u32).u32(ratio as u32).u32(ITOP as u32).u32(sparse as u32).u32(from as u32);
            self.g.dispatch2("ds_gather", &p, top as u32, m as u32);
            self.g.barrier();
            for t in 0..m {
                let kb = (t * 640 * 512 * 4) as u64;
                let p = Push::new().addr(k + kb).addr(q + ((a + t) * HEADS * 512 * 4) as u64).addr(sc + (t * 64 * 640 * 4) as u64).u32(nk(t) as u32).u32(512).u32(512).u32(512).u32(640).u32(64);
                self.g.dispatch2("ds_mf", &p, groups(nk(t), 32), 4);
            }
            self.g.barrier();
            let p = Push::new().addr(sc).addr(sink).u32(p0 as u32).u32(ratio as u32).u32(ITOP as u32).u32(from as u32);
            self.g.dispatch2("ds_soft", &p, 64, m as u32);
            self.g.barrier();
            for t in 0..m {
                let kb = (t * 640 * 512 * 4) as u64;
                let p = Push::new().addr(kt + kb).addr(sc + (t * 64 * 640 * 4) as u64).addr(o + ((a + t) * HEADS * 512 * 4) as u64).u32(512).u32(nk(t) as u32).u32(nk(t) as u32).u32(640).u32(512).u32(64);
                self.g.dispatch2("ds_mf", &p, 16, 4);
            }
            self.g.barrier();
        }
        self.turn(o, rt, n * HEADS, 512, HEADS, true);
        self.g.barrier();
        self.keep_row(o, o, n * HEADS, 512, 0, 1 << 30, 0, false);
        self.g.barrier();
        if n <= NG {
            let q = self.b("qo").a;
            gpu::q8(&mut self.g, o, q, 4096, 8 * n);
            self.g.barrier();
            gpu::v4(&mut self.g, &woa, q, 8 * small(4096), (1024, small(4096)), 8192, n, Out { at: r, step: 8192, pack: false, add: false });
        } else {
            for h in 0..8usize {
                let w = GpuWeight { qs: woa.qs + (h * 1024 * 2048) as u64, sc: woa.sc + (h * 1024 * 260) as u64, rows: 1024, ..woa };
                gpu::mm_tiled(&mut self.g, &w, o + (h * 4096 * 4) as u64, r + (h * 1024 * 4) as u64, n, HEADS * 512, 8192, false);
            }
        }
        self.g.barrier();
        self.mm(wob, r, y, n);
        self.g.barrier();
    }

    fn attend(&mut self, l: usize, n: usize) {
        let pos0 = self.pos;
        let (sl, ratio) = src(l);
        let b = |k: &str| self.s[k].a;
        let (x, qr, q, kvx, sc, o, y, qh) = (b("x"), b("qr"), b("q"), b("kvx"), b("sc"), b("o"), b("y"), b("r"));
        let (cc, cg, lat, ik, iq, wt, isc, sel) = (b("cc"), b("cg"), b("lat"), b("ik"), b("iq"), b("wt"), b("isc"), b("sel"));
        let (qx, qz, qo, qw) = (b("qx"), b("qz"), b("qo"), b("qw"));
        let rt = self.rope.a + if ratio == 0 { 0 } else { (NB * 64 * 4) as u64 };
        let rl = self.rope.a + (NB * 64 * 4 * if ratio == 2 { 2 } else { 1 }) as u64;
        let a = &self.layers[l];
        let (wqa, wqb, wkv, woa, wob, qan, kvn, sink, win) = (a.qa, a.qb, a.kv, a.oa, a.ob, a.qan, a.kvn, a.sink, a.win);
        let comp = a.comp.as_ref().map(|c| (c.kv, c.gate, c.norm, c.ik, c.knorm, c.ckv, c.key, c.last));
        let idx = a.idx;
        let sparse = ratio > 0 && (pos0 + n) / ratio > ITOP;
        self.v4(wqa, qx, qr, n);
        self.v4(wkv, qx, kvx, n);
        if let Some(c) = &comp {
            self.mm(c.0, x, cc, n);
            if let Some(g) = c.1 {
                self.mm(g, x, cg, n);
            }
        }
        self.g.barrier();
        let p = Push::new().addr(qr).addr(qan).addr(rt).addr(qz).u32(1280).u32(0).u32(1).u32(0);
        self.g.dispatch("at_in", &p, n as u32);
        let p = Push::new().addr(kvx).addr(kvn).addr(rt).addr(win.a).u32(512).u32(pos0 as u32).u32(RING as u32).u32(1);
        self.g.dispatch("at_in", &p, n as u32);
        let (j0, j1) = if ratio == 0 { (0, 0) } else { (pos0 / ratio, (pos0 + n) / ratio) };
        if let Some(c) = comp.as_ref().filter(|_| j1 > j0) {
            let p = Push::new().addr(cc).addr(cg).addr(c.7.a).addr(c.2).addr(lat).u32(pos0 as u32).u32(ratio as u32);
            self.g.dispatch("ds_pair", &p, (j1 - j0) as u32);
        }
        self.g.barrier();
        self.v4(wqb, qz, q, n);
        if let Some(c) = &comp {
            if ratio == 2 {
                let (bc, bg) = (self.b("cc").b, self.b("cg").b);
                for t in 0..n {
                    let at = ((pos0 + t) % 16 * 2048) as u64;
                    self.g.copy(bc, (t * 2048) as u64, c.7.b, at, 2048);
                    self.g.copy(bg, (t * 2048) as u64, c.7.b, 32768 + at, 2048);
                }
            }
            if j1 > j0 {
                self.mm(c.3, lat, ik, j1 - j0);
                self.g.barrier();
                self.rms(ik, c.4, j1 - j0, 128);
                self.turn(lat, rl, j1 - j0, 512, 1, false);
                self.g.barrier();
                self.turn(ik, rl, j1 - j0, 128, 1, false);
                self.keep_row(lat, c.5.a, j1 - j0, 512, j0, self.cap, 2, true);
                self.g.barrier();
                self.keep_row(ik, c.6.a, j1 - j0, 128, j0, self.cap, 1, true);
            }
        }
        if let (Some((qb, proj)), true) = (idx, sparse) {
            self.rms(qr, qan, 1, 1280);
            self.g.barrier();
            self.mm(qb, qr, iq, 1);
            self.mm(proj, x, wt, 1);
            self.g.barrier();
            self.turn(iq, rt, 32, 128, 32, false);
            self.g.barrier();
            self.keep_row(iq, iq, 32, 128, 0, 1 << 30, 1, false);
            self.g.barrier();
            let kb = self.layers[sl].comp.as_ref().unwrap().key.a;
            let p = Push::new().addr(iq).addr(wt).addr(kb).addr(isc).u32(pos0 as u32).u32(ratio as u32).u32(self.cap as u32);
            self.g.dispatch2("ds_iscore", &p, groups((pos0 + 1) / ratio, 256), 1);
            self.g.barrier();
            let p = Push::new().addr(isc).addr(sel).u32(pos0 as u32).u32(ITOP as u32).u32(self.cap as u32).u32(ratio as u32);
            self.g.dispatch("ds_itopk", &p, 1);
        }
        self.g.barrier();
        let ckv = if ratio > 0 { self.layers[sl].comp.as_ref().unwrap().ckv.a } else { win.a };
        let nw = (pos0 + n).min(127 + n);
        let nc = if ratio == 0 { 0 } else if sparse { ((pos0 + 1) / ratio).min(ITOP) } else { (pos0 + n) / ratio };
        let pick = sparse && (pos0 + 1) / ratio > ITOP;
        let p = Push::new().addr(q).addr(rt).addr(qh).u32(n as u32);
        self.g.dispatch("at_q", &p, (n * 16) as u32);
        self.g.barrier();
        self.look((win.a, ckv, sel, pick), (qh, sc, o), rt, sink, (nw, nw + nc), n, (ratio, if sparse { nc } else { usize::MAX >> 40 }), false);
        let p = Push::new().addr(o).addr(rt).addr(qo).u32(n as u32);
        self.g.dispatch("at_fold", &p, (n * 16) as u32);
        self.g.barrier();
        gpu::v4(&mut self.g, &woa, qo, 8 * small(4096), (1024, small(4096)), 8192, n, Out { at: qw, step: 8192, pack: true, add: false });
        self.g.barrier();
        self.v4(wob, qw, y, n);
        self.g.barrier();
    }

    #[allow(clippy::too_many_arguments)]
    fn look(&mut self, (win, ckv, sel, pick): (u64, u64, u64, bool), (q, sc, o): (u64, u64, u64), rt: u64, sink: u64, (nw, nk): (usize, usize), n: usize, (ratio, cap): (usize, usize), all: bool) {
        let top = (self.pos + n - 1) as u32;
        let (nq, gy) = ((n * HEADS) as u32, groups(n * HEADS, 32));
        let p = Push::new().addr(win).addr(ckv).addr(q).addr(rt).addr(sc).u32(top).u32(nw as u32).u32(nk as u32).u32(RING as u32).u32(SPAN as u32).u32(nq).u32(pick as u32).addr(sel);
        self.g.dispatch2("at_sc", &p, groups(nk, 32), gy);
        self.g.barrier();
        let p = Push::new().addr(sc).addr(sink).u32(top).u32(nw as u32).u32(nk as u32).u32(SPAN as u32).u32(self.pos as u32).u32(ratio as u32).u32(cap as u32).u32(all as u32);
        self.g.dispatch2("at_soft", &p, HEADS as u32, n as u32);
        self.g.barrier();
        let p = Push::new().addr(win).addr(ckv).addr(sc).addr(o).u32(top).u32(nw as u32).u32(nk as u32).u32(RING as u32).u32(SPAN as u32).u32(nq).u32(pick as u32).addr(sel);
        self.g.dispatch2("at_out", &p, 16, gy);
        self.g.barrier();
    }

    fn memory(&mut self, n: usize, pre: u64) {
        let pos0 = self.pos;
        let (x, cc, cg, lat, ik) = (self.b("x").a, self.b("cc").a, self.b("cg").a, self.b("lat").a, self.b("ik").a);
        let rl = self.rope.a + (NB * 64 * 4) as u64;
        let an = self.layers[HALF].an;
        let c = self.layers[HALF].comp.as_ref().unwrap();
        let (kv, norm, wik, knorm, ckv, key, last) = (c.kv, c.norm, c.ik, c.knorm, c.ckv.a, c.key.a, c.last.a);
        self.pre(pre, an, x, n);
        self.g.barrier();
        self.mm(kv, x, cc, n);
        self.g.barrier();
        let p = Push::new().addr(cc).addr(cg).addr(last).addr(norm).addr(lat).u32(pos0 as u32).u32(1);
        self.g.dispatch("ds_pair", &p, n as u32);
        self.g.barrier();
        self.mm(wik, lat, ik, n);
        self.g.barrier();
        self.rms(ik, knorm, n, 128);
        self.turn(lat, rl, n, 512, 1, false);
        self.g.barrier();
        self.turn(ik, rl, n, 128, 1, false);
        self.keep_row(lat, ckv, n, 512, pos0, self.cap, 2, true);
        self.g.barrier();
        self.keep_row(ik, key, n, 128, pos0, self.cap, 1, true);
        self.g.barrier();
    }

    fn first(&mut self, l: usize, n: usize, pre: u64) {
        let qx = self.b("qx").a;
        self.lead(l, n, pre, qx);
        self.g.barrier();
        let (x, y, lg, sg, su, mid) = (self.b("x").a, self.b("y").a, self.b("lg").a, self.b("sg").a, self.b("su").a, self.b("mid").a);
        let (gate, wg, wu, wd) = (self.layers[l].gate, self.layers[l].sg, self.layers[l].su, self.layers[l].sd);
        self.mm(gate, x, lg, n);
        self.mm(wg, x, sg, n);
        self.mm(wu, x, su, n);
        self.g.barrier();
        let (bx, bl) = (self.b("x").b, self.b("lg").b);
        self.g.copy(bx, 0, self.back.b, 0, (n * DIM * 4) as u64);
        self.g.copy(bl, 0, self.back.b, (NB * DIM * 4) as u64, (n * NEXP * 4) as u64);
        if n <= NG {
            let (bm, bf) = (self.b("ma").b, self.b("mf").b);
            let at = BACK_MIX;
            self.g.copy(bm, 0, self.back.b, (at * 4) as u64, (n * 96) as u64);
            self.g.copy(bf, 0, self.back.b, ((at + 24 * NG) * 4) as u64, (n * 96) as u64);
        }
        let p = Push::new().addr(sg).addr(su).addr(mid).u32((n * FF) as u32);
        self.g.dispatch("ds_act", &p, groups(n * FF, 256));
        self.g.barrier();
        self.mm(wd, mid, y, n);
        self.g.barrier();
    }

    fn lead(&mut self, l: usize, n: usize, pre: u64, fx: u64) {
        let (ma, mf, x, y) = (self.b("ma").a, self.b("mf").a, self.b("x").a, self.b("y").a);
        if let Some((w, gw)) = self.layers[l].gram {
            let e = self.b("ekv").a;
            let from = self.rows.a + if l == 1 { 0 } else { (NB * 6144 * 4) as u64 };
            self.mm(w, from, e, n);
            self.g.barrier();
            let p = Push::new().addr(self.b("h").a).addr(e).addr(gw);
            self.g.dispatch("ds_gram", &p, (n * 4) as u32);
            self.g.barrier();
        }
        let (an, fnorm, hc) = (self.layers[l].an, self.layers[l].fnorm, self.layers[l].hc);
        if n <= MANY && (l < HALF || self.settled()) {
            let (h, m, qx) = (self.b("h").a, self.b("m").a, self.b("qx").a);
            self.sharp(pre, an, x, qx, n);
            self.hcm(hc[0].0.qs, h, m, n);
            self.g.barrier();
            self.stir(hc[0], ma, n);
            self.attend(l, n);
            self.post(ma, y, n);
            self.g.barrier();
            self.sharp(ma, fnorm, x, fx, n);
            self.hcm(hc[1].0.qs, h, m, n);
            self.g.barrier();
            self.stir(hc[1], mf, n);
            return;
        }
        self.pre(pre, an, x, n);
        self.mix(hc[0], ma, n);
        self.g.barrier();
        self.attention(l, n);
        self.post(ma, y, n);
        self.g.barrier();
        self.pre(ma, fnorm, x, n);
        self.mix(hc[1], mf, n);
        self.g.barrier();
    }

    fn settled(&self) -> bool {
        self.fresh == 0 || self.pos >= self.fresh + 128
    }

    fn unback(&self, l: usize, n: usize) -> Seen {
        let x = self.back.take(0, n * DIM);
        let mut lg = self.back.take(NB * DIM * 4, n * NEXP);
        for v in lg.iter_mut() {
            *v = maths::softplus_sqrt(*v);
        }
        let pick = (0..n).map(|t| maths::route(&lg[t * NEXP..(t + 1) * NEXP], &self.layers[l].bias)).collect();
        let at = BACK_MIX;
        let some = if n <= NG { n } else { 0 };
        Seen { x, pick, ma: mixes(&self.back.take(at * 4, some * 24)), mf: mixes(&self.back.take((at + 24 * NG) * 4, some * 24)) }
    }

    fn finish(&mut self, n: usize) {
        let (o, mf) = (self.b("out").a, self.b("mf").a);
        let lo = self.b("logits");
        let w = self.head;
        let k = if self.all { n } else { 1 };
        if n <= NG {
            let q = self.b("qf").a;
            self.sharp(mf, self.onorm, o, q, n);
            self.g.barrier();
            self.v4(w, q + ((n - k) * small(DIM) * 4) as u64, lo.a, k);
        } else {
            self.pre(mf, self.onorm, o, n);
            self.g.barrier();
            self.mm(w, o + ((n - k) * DIM * 4) as u64, lo.a, k);
        }
        self.g.barrier();
        self.g.copy(lo.b, 0, self.lback.b, 0, (k * VOCAB * 4) as u64);
    }

    fn gpu_experts(&mut self, l: usize, hits: &[(usize, usize, f32)], n: usize) {
        let part = self.st.parts(l, 0);
        let kind = |t: u32| if t == 19 { 15u32 } else { 4 };
        let (kg, kd) = (kind(part[0].ty), kind(part[2].ty));
        let (x, hh, y, po) = (self.b("x").a, self.b("hh").a, self.b("y").a, self.b("po").a);
        let addr = |s: usize| {
            let a = self.slots[s].0.a;
            let (u, d) = (a + pad(part[0].len) as u64, a + (pad(part[0].len) + pad(part[1].len)) as u64);
            [a as u32, (a >> 32) as u32, u as u32, (u >> 32) as u32, d as u32, (d >> 32) as u32]
        };
        let mut tab: Vec<u32> = Vec::new();
        if n == 1 {
            for &(s, _, w) in hits {
                tab.extend_from_slice(&addr(s));
                tab.extend_from_slice(&[0, w.to_bits()]);
            }
            self.tab.put(0, &tab);
            let t = self.tab.a;
            let p = Push::new().addr(t).addr(x).addr(hh).addr(t).u32(DIM as u32).u32(FF as u32).u32(0).addr(self.grid).u32(kg).addr(t).u32(3).u32(0);
            self.g.dispatch2("ds_moe1_gux", &p, groups(FF, 8), hits.len() as u32);
            self.g.barrier();
            let p = Push::new().addr(t).addr(hh).addr(po).addr(t).u32(FF as u32).u32(DIM as u32).u32(hits.len() as u32).u32(0).addr(self.grid).u32(kd).addr(t).u32(3).u32(0);
            self.g.dispatch("ds_moe1_dnx", &p, groups(DIM, 16));
            self.g.barrier();
            let p = Push::new().addr(po).addr(y).u32(DIM as u32);
            self.g.dispatch("ds_add", &p, groups(DIM, 256));
            self.g.barrier();
            return;
        }
        if self.g.sg < 8 {
            let mut off = 0usize;
            for token in 0..n {
                let hs: Vec<(usize, f32)> = hits.iter().filter(|h| h.1 == token).map(|h| (h.0, h.2)).collect();
                if hs.is_empty() {
                    continue;
                }
                let mut one: Vec<u32> = Vec::with_capacity(hs.len() * 8);
                for &(s, w) in &hs {
                    one.extend_from_slice(&addr(s));
                    one.extend_from_slice(&[0, w.to_bits()]);
                }
                self.tab.put(off, &one);
                let ta = self.tab.a + off as u64;
                let xt = x + (token * DIM * 4) as u64;
                let yt = y + (token * DIM * 4) as u64;
                let p = Push::new().addr(ta).addr(xt).addr(hh).addr(ta).u32(DIM as u32).u32(FF as u32).u32(0).addr(self.grid).u32(kg).addr(ta).u32(3).u32(0);
                self.g.dispatch2("ds_moe1_gux", &p, groups(FF, 8), hs.len() as u32);
                self.g.barrier();
                let p = Push::new().addr(ta).addr(hh).addr(po).addr(ta).u32(FF as u32).u32(DIM as u32).u32(hs.len() as u32).u32(0).addr(self.grid).u32(kd).addr(ta).u32(3).u32(0);
                self.g.dispatch("ds_moe1_dnx", &p, groups(DIM, 16));
                self.g.barrier();
                let p = Push::new().addr(po).addr(yt).u32(DIM as u32);
                self.g.dispatch("ds_add", &p, groups(DIM, 256));
                self.g.barrier();
                off += one.len() * 4;
            }
            return;
        }
        let mut by: Vec<(usize, Vec<(usize, f32)>)> = Vec::new();
        for &(s, t, w) in hits {
            match by.iter_mut().find(|b| b.0 == s && b.1.len() < 8) {
                Some(b) => b.1.push((t, w)),
                None => by.push((s, vec![(t, w)])),
            }
        }
        let mut pairs: Vec<u32> = Vec::new();
        let mut pw: Vec<f32> = Vec::new();
        let mut of: Vec<Vec<u32>> = vec![Vec::new(); n];
        for (s, v) in &by {
            tab.extend_from_slice(&addr(*s));
            tab.extend_from_slice(&[pairs.len() as u32, v.len() as u32]);
            for (t, w) in v {
                pairs.push(*t as u32);
                pw.push(*w);
                of[*t].push(pairs.len() as u32);
            }
        }
        let mut per = vec![0u32; n * 6];
        for (t, v) in of.iter().enumerate() {
            per[t * 6..t * 6 + v.len()].copy_from_slice(v);
        }
        self.tab.put(0, &tab);
        self.tab.put(1 << 18, &pairs);
        self.tab.put(2 << 18, &pw);
        self.tab.put(3 << 18, &per);
        let t = self.tab.a;
        let p = Push::new().addr(t).addr(x).addr(t + (1 << 18)).addr(hh).u32(DIM as u32).u32(FF as u32).addr(self.grid).u32(kg).addr(t).u32(3).u32(0);
        self.g.dispatch2("ds_moen_gu", &p, FF as u32, by.len() as u32);
        self.g.barrier();
        let p = Push::new().addr(t).addr(hh).addr(po).addr(t + (2 << 18)).u32(FF as u32).u32(DIM as u32).addr(self.grid).u32(kd).addr(t).u32(3).u32(0);
        self.g.dispatch2("ds_moen_down", &p, groups(DIM, 4), by.len() as u32);
        self.g.barrier();
        let p = Push::new().addr(po).addr(t + (3 << 18)).addr(y).u32(n as u32);
        self.g.dispatch("ds_sum", &p, groups(n * DIM, 256));
        self.g.barrier();
    }

    pub fn place(&mut self, k: u32, ex: &Expert, slot: usize) -> Result<(), String> {
        if let Some(o) = self.slots[slot].2.take() {
            self.slot_of.remove(&o);
            self.note_slot(o, u32::MAX);
        }
        let (b, off) = (self.slots[slot].0.b, self.slots[slot].1);
        let z = [0u8; 16];
        let gap = |p: usize| &z[..pad(ex.part[p].len) - ex.part[p].len];
        self.g.stage(b, off, &[ex.piece(0), gap(0), ex.piece(1), gap(1), ex.piece(2)])?;
        self.note_slot(k, slot as u32);
        self.g.barrier();
        self.slots[slot].2 = Some(k);
        self.slot_of.insert(k, slot);
        Ok(())
    }

    fn size_of(&self, l: usize) -> usize {
        self.st.parts(l, 0).iter().map(|p| p.len).sum()
    }

    fn refill(&mut self, most: usize) -> Result<(), String> {
        let held = self.held();
        let mut low: HashMap<usize, Vec<(f32, usize)>> = HashMap::new();
        for (i, s) in self.slots.iter().enumerate().filter(|(i, _)| !held[*i]) {
            low.entry(s.3).or_default().push((s.2.map(|k| self.heat[k as usize]).unwrap_or(-1.0), i));
        }
        low.values_mut().for_each(|v| v.sort_by(|a, b| b.0.total_cmp(&a.0)));
        let size: Vec<usize> = (0..self.layers.len()).map(|l| self.size_of(l)).collect();
        let mut take: Vec<(u32, usize, Arc<Expert>)> = Vec::new();
        for (k, h) in self.by_heat() {
            if take.len() == most {
                break;
            }
            let Some(v) = low.get_mut(&size[k as usize / NEXP]) else { continue };
            let Some(&(c, slot)) = v.last() else { continue };
            if h <= c * 1.25 + 1e-12 {
                v.clear();
                continue;
            }
            if let Some(x) = self.tiers.get(&[k])[0].clone() {
                v.pop();
                take.push((k, slot, x));
            }
        }
        while !take.is_empty() {
            let more = take.split_off(take.len().min(8));
            for (k, slot, x) in take {
                self.place(k, &x, slot)?;
                drop(x);
                self.tiers.drop_ram(k);
                self.stats.promoted += 1;
            }
            self.g.flush_stage()?;
            take = more;
        }
        self.g.submit_wait()
    }

    fn promote(&mut self, n: usize) -> Result<(), String> {
        let room = n.min(NG);
        let held = self.held();
        let mut low: HashMap<usize, Vec<(f32, usize)>> = HashMap::new();
        for (i, s) in self.slots.iter().enumerate().filter(|(i, _)| !held[*i]) {
            low.entry(s.3).or_default().push((s.2.map(|k| self.heat[k as usize]).unwrap_or(-1.0), i));
        }
        low.values_mut().for_each(|v| v.sort_by(|a, b| a.0.total_cmp(&b.0)));
        let mut hot: HashMap<usize, Vec<(f32, u32)>> = HashMap::new();
        for l in 0..self.layers.len() {
            let size = self.size_of(l);
            let Some(h) = low.get(&size).map(|v| v[0].0) else { continue };
            for k in key(l, 0)..key(l, 0) + NEXP as u32 {
                let v = self.heat[k as usize];
                if v > h * 1.25 + 1e-12 && !self.slot_of.contains_key(&k) {
                    hot.entry(size).or_default().push((v, k));
                }
            }
        }
        let mut plan: Vec<(f32, u32, usize)> = Vec::new();
        for (size, mut v) in hot {
            v.sort_by(|a, b| b.0.total_cmp(&a.0));
            plan.extend(v.into_iter().zip(&low[&size]).take(room).filter(|((v, _), (h, _))| *v > h * 1.25 + 1e-12).map(|((v, k), (h, i))| (v - h, k, *i)));
        }
        plan.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut asked = false;
        for (_, k, slot) in plan.into_iter().take(room) {
            let Some(ex) = self.tiers.get(&[k])[0].clone() else {
                if !asked {
                    self.tiers.hint(&[(k, 1e4)], &[]);
                    asked = true;
                }
                continue;
            };
            self.place(k, &ex, slot)?;
            drop(ex);
            self.tiers.drop_ram(k);
            self.stats.promoted += 1;
        }
        Ok(())
    }

    fn cpu_experts(&mut self, x: &[f32], list: &[(Arc<Expert>, Vec<(usize, f32)>)], out: &mut [f32]) {
        let (many, few): (Vec<_>, Vec<_>) = list.iter().cloned().partition(|e| e.1.len() >= 4 && lut::fits(&e.0.part));
        for c in many.chunks(8) {
            let bufs: Vec<Mutex<Option<Aligned>>> = (0..c.len()).map(|_| Mutex::new(self.scrap.pop())).collect();
            let done: Vec<Mutex<Option<Expert>>> = (0..c.len()).map(|_| Mutex::new(None)).collect();
            pool::get().run(c.len(), |i| {
                let buf = bufs[i].lock().unwrap().take();
                *done[i].lock().unwrap() = Some(lut::pack(&c[i].0, buf));
            });
            let l: Vec<(Arc<Expert>, Vec<(usize, f32)>)> = done.into_iter().zip(c).map(|(d, e)| (Arc::new(d.into_inner().unwrap().unwrap()), e.1.clone())).collect();
            self.run_experts(x, &l, out);
            for (e, _) in l {
                if let Ok(e) = Arc::try_unwrap(e) {
                    self.scrap.push(e.buf);
                }
            }
        }
        let (c, d): (Vec<_>, Vec<_>) = few.into_iter().partition(|e| lut::fits(&e.0.part));
        for b in [c, d] {
            if !b.is_empty() {
                self.run_experts(x, &b, out);
            }
        }
    }

    fn run_experts(&self, x: &[f32], list: &[(Arc<Expert>, Vec<(usize, f32)>)], out: &mut [f32]) {
        const CH: usize = 12;
        const RC: usize = FF / CH;
        let n = x.len() / DIM;
        let exact = self.mode == Mode::Exact;
        let (cut, gcut) = if exact { (0.0, 0.0) } else { (CUT, GCUT) };
        let mut need = vec![(false, false); n];
        for (ex, v) in list {
            let w = ex.part[0].ty == lut::WIDE;
            v.iter().for_each(|p| {
                need[p.0].0 |= w;
                need[p.0].1 = true;
            });
        }
        let mut tabs: Vec<Option<lut::Table>> = Vec::new();
        tabs.resize_with(n, || None);
        let mut qx: Vec<Option<Q8K>> = Vec::new();
        qx.resize_with(n, || None);
        let (tp, qp) = (maths::Ptr(tabs.as_mut_ptr()), maths::Ptr(qx.as_mut_ptr()));
        pool::get().run(n, |t| {
            let v = &x[t * DIM..(t + 1) * DIM];
            unsafe {
                if need[t].0 {
                    tp.at(t, 1)[0] = Some(lut::table(v));
                }
                if need[t].1 {
                    qp.at(t, 1)[0] = Some(kernels::quantize_k(v));
                }
            }
        });
        let mut jobs: Vec<(usize, usize, usize)> = Vec::new();
        let mut total = 0;
        for (i, (_, v)) in list.iter().enumerate() {
            for a in (0..v.len()).step_by(8) {
                jobs.push((i, a, total));
                total += (v.len() - a).min(8);
            }
        }
        let group = |i: usize, a: usize| {
            let v = &list[i].1;
            &v[a..(a + 8).min(v.len())]
        };
        let mut mid = vec![0f32; total * FF];
        let mut sum = vec![0f32; total * CH];
        let (mp, sp) = (maths::Ptr(mid.as_mut_ptr()), maths::Ptr(sum.as_mut_ptr()));
        pool::get().run(jobs.len() * CH, |k| {
            let (i, a, at) = jobs[k / CH];
            let c = k % CH;
            let (ex, v) = (&list[i].0, group(i, a));
            unsafe {
                if ex.part[0].ty == lut::WIDE {
                    for (t, p) in v.iter().enumerate() {
                        let tab = tabs[p.0].as_ref().unwrap();
                        for w in 0..RC / 64 {
                            lut::wide(lut::wide_at(ex, 0, c * RC / 64 + w), tab, mp.at((at + t) * FF + c * RC + w * 64, 64));
                        }
                    }
                } else {
                    let xs: Vec<&Q8K> = v.iter().map(|p| qx[p.0].as_ref().unwrap()).collect();
                    let (d, rb) = (ex.piece(0), ex.part[0].row_bytes);
                    let mut g = [0f32; 8];
                    for r in c * RC..(c + 1) * RC {
                        kernels::dot_k_multi(ex.part[0].ty, &d[r * rb..(r + 1) * rb], &xs, &mut g[..v.len()]);
                        for t in 0..v.len() {
                            mp.at((at + t) * FF + r, 1)[0] = g[t];
                        }
                    }
                }
                for t in 0..v.len() {
                    let o = mp.at((at + t) * FF + c * RC, RC);
                    let mut e = 0f32;
                    for g in o.iter_mut() {
                        *g = maths::silu(g.min(maths::LIMIT));
                        e += *g * *g;
                    }
                    sp.at((at + t) * CH + c, 1)[0] = e;
                }
            }
        });
        let bar: Vec<f32> = (0..total).map(|t| gcut * (sum[t * CH..(t + 1) * CH].iter().sum::<f32>() / FF as f32).sqrt()).collect();
        pool::get().run(jobs.len() * CH, |k| {
            let (i, a, at) = jobs[k / CH];
            let c = k % CH;
            let (ex, v) = (&list[i].0, group(i, a));
            let xs: Vec<&Q8K> = v.iter().map(|p| qx[p.0].as_ref().unwrap()).collect();
            let (d, rb) = (ex.piece(1), ex.part[1].row_bytes);
            let mut some: Vec<&Q8K> = Vec::with_capacity(8);
            let mut who = [0usize; 8];
            let mut u = [0f32; 8];
            for r in c * RC..(c + 1) * RC {
                some.clear();
                for t in 0..v.len() {
                    let g = unsafe { &mut mp.at((at + t) * FF + r, 1)[0] };
                    if g.abs() >= bar[at + t] {
                        who[some.len()] = t;
                        some.push(xs[t]);
                    } else {
                        *g = 0.0;
                    }
                }
                if some.is_empty() {
                    continue;
                }
                kernels::dot_k_multi(ex.part[1].ty, &d[r * rb..(r + 1) * rb], &some, &mut u[..some.len()]);
                for (j, t) in who[..some.len()].iter().enumerate() {
                    unsafe { mp.at((at + t) * FF + r, 1)[0] *= v[*t].1 * u[j].clamp(-maths::LIMIT, maths::LIMIT) };
                }
            }
        });
        enum Mid {
            Few(lut::Few),
            All(Q8K),
        }
        let mut kind = vec![false; total];
        for &(i, a, at) in &jobs {
            for t in 0..group(i, a).len() {
                kind[at + t] = list[i].0.part[2].ty == lut::TALL;
            }
        }
        let mut qm: Vec<Option<Mid>> = Vec::new();
        qm.resize_with(total, || None);
        let p = maths::Ptr(qm.as_mut_ptr());
        pool::get().run(total, |t| {
            let m = &mid[t * FF..(t + 1) * FF];
            unsafe { p.at(t, 1)[0] = Some(if kind[t] { Mid::Few(lut::few(m, cut)) } else { Mid::All(kernels::quantize_k(m)) }) }
        });
        let op = maths::Ptr(out.as_mut_ptr());
        pool::get().run(DIM / 256, |c| {
            let mut da = [0f32; 8];
            for &(i, a, at) in &jobs {
                let (ex, v) = (&list[i].0, group(i, a));
                if kind[at] {
                    for t in 0..v.len() {
                        if let Some(Mid::Few(f)) = &qm[at + t] {
                            unsafe { lut::tall(lut::tall_at(ex, c), f, op.at(v[t].0 * DIM + c * 256, 256)) };
                        }
                    }
                    continue;
                }
                let xs: Vec<&Q8K> = (0..v.len()).filter_map(|t| if let Some(Mid::All(q)) = &qm[at + t] { Some(q) } else { None }).collect();
                let (dp, dr) = (ex.piece(2), ex.part[2].row_bytes);
                for r in c * 256..(c + 1) * 256 {
                    kernels::dot_k_multi(ex.part[2].ty, &dp[r * dr..(r + 1) * dr], &xs, &mut da[..v.len()]);
                    for t in 0..v.len() {
                        unsafe { op.at(v[t].0 * DIM + r, 1)[0] += da[t] };
                    }
                }
            }
        });
    }

    fn window(&mut self, l: usize) {
        let mut owed = std::mem::take(&mut self.owed);
        let last = l + 1 == self.layers.len();
        for o in owed.iter_mut() {
            if o.due.is_empty() {
                continue;
            }
            let keys: Vec<u32> = o.due.iter().map(|d| d.0).collect();
            let got = self.tiers.paid(&keys);
            let quit = if last || l >= o.from + MOST_LATE { self.tiers.forgo(&keys, last) } else { vec![false; keys.len()] };
            let mut rest = Vec::new();
            for ((g, (k, v)), quit) in got.into_iter().zip(o.due.drain(..)).zip(quit) {
                match g {
                    Some(x) => o.light.push((k, x, v, l + 1)),
                    None if quit => {}
                    None => rest.push((k, v)),
                }
            }
            o.due = rest;
        }
        loop {
            let mut best: Option<(usize, usize, usize)> = None;
            for (i, o) in owed.iter().enumerate() {
                for (j, e) in o.light.iter().enumerate() {
                    if best.map(|b| e.3 < b.0).unwrap_or(true) {
                        best = Some((e.3, i, j));
                    }
                }
            }
            let Some((by, i, j)) = best else { break };
            if !last && by > l && self.g.done() {
                break;
            }
            let (k, ex, v, _) = owed[i].light.swap_remove(j);
            let undo = vec![(k, v.iter().map(|p| (p.0, -p.1 * PUFF)).collect::<Vec<_>>())];
            let x = owed[i].x.clone();
            self.cpu_experts(&x, &[(ex, v)], &mut owed[i].y);
            if let Some(s) = &self.sins {
                s.add(&x, &undo, &mut owed[i].y);
            }
            owed[i].got = true;
        }
        self.owed = owed;
    }

    fn deliver(&mut self, n: usize, ma: &[Mix], mf: &[Mix]) -> bool {
        let mut d: Vec<f32> = Vec::new();
        for o in self.owed.iter_mut() {
            through(&mut o.q, ma);
            if o.got {
                d.resize(n * HX, 0.0);
                for t in 0..n {
                    for k in 0..4 {
                        kernels::axpy(o.q[t][k], &o.y[t * DIM..(t + 1) * DIM], &mut d[(t * 4 + k) * DIM..(t * 4 + k + 1) * DIM]);
                    }
                }
                o.y.fill(0.0);
                o.got = false;
            }
            through(&mut o.q, mf);
        }
        self.owed.retain(|o| !o.light.is_empty() || !o.due.is_empty());
        self.later.put(0, &d);
        !d.is_empty()
    }

    fn moe(&mut self, l: usize, n: usize, seen: Seen) -> Result<(bool, bool), String> {
        let Seen { x, pick, ma, mf } = seen;
        let carried = n <= NG && self.deliver(n, &ma, &mf);
        let nl = self.layers.len();
        let strict = self.mode == Mode::Exact;
        let slack = |d: usize| n <= NG && l + d < nl;
        let (light, sure) = if strict || self.reading || self.sins.is_none() { (0.0, 0.0) } else { (if slack(1) { NEVER } else { 0.0 }, if slack(3) { SURE } else { 0.0 }) };
        let mut side: Vec<(u32, Arc<Expert>, Vec<(usize, f32)>, usize)> = Vec::new();
        let mut due: Vec<(u32, Vec<(usize, f32)>)> = Vec::new();
        let mut use_of: HashMap<usize, Vec<(usize, f32)>> = HashMap::new();
        for (t, (ids, w)) in pick.iter().enumerate() {
            for k in 0..TOPK {
                use_of.entry(ids[k] as usize).or_default().push((t, w[k]));
            }
        }
        let mut part = vec![[0f32; TOPK]; n];
        for (t, (ids, w)) in pick.iter().enumerate() {
            let mut s = 0f32;
            for k in 0..TOPK {
                part[t][k] = w[k] * w[k] * self.sins.as_ref().map(|s| s.left(key(l, ids[k] as usize))).unwrap_or(1.0);
                s += part[t][k];
            }
            part[t].iter_mut().for_each(|v| *v /= s.max(1e-30));
            if self.reading && n <= NG && !self.signs.is_empty() {
                for k in 0..TOPK {
                    let s = self.signs[key(l, ids[k] as usize) as usize];
                    (0..2).filter(|i| s >> i & 1 == 1).for_each(|i| self.leans.0[i] += part[t][k]);
                }
                self.leans.1 += 1.0;
            }
        }
        if self.pos == 0 {
            if l == 0 {
                self.start.clear();
            }
            self.start.push(x[..DIM].to_vec());
            self.told = false;
        }
        let must: Vec<bool> = (0..n).map(|t| maths::anchor(l, self.pos + t, &x[t * DIM..(t + 1) * DIM], &self.start[l])).collect();
        let age: Vec<f32> = (0..n).map(|t| FADE.powi(-(t as i32))).collect();
        let most = |e: usize, v: &[(usize, f32)]| -> (f32, f32, f32) {
            let mut m = 0f32;
            let mut a = 0f32;
            let mut h = 0f32;
            for (t, _) in v {
                let k = pick[*t].0.iter().position(|x| *x as usize == e).unwrap();
                m = m.max(part[*t][k]);
                a += part[*t][k];
                h += part[*t][k] * age[*t];
            }
            (m, a, h)
        };
        self.stats.seen += n as f64;
        let mut hits = Vec::new();
        let mut rest: Vec<(u32, (f32, f32, f32), Vec<(usize, f32)>)> = Vec::new();
        let mut heat = Vec::new();
        for (e, v) in use_of {
            let k = key(l, e);
            let m = most(e, &v);
            self.heat[k as usize] += m.2 * self.gain;
            self.used[k as usize] += m.1;
            heat.push((k, self.heat[k as usize]));
            if let Some(&s) = self.slot_of.get(&k) {
                self.stats.gpu += v.len() as u64;
                self.stats.held += m.1 as f64;
                hits.extend(v.iter().map(|p| (s, p.0, p.1)));
            } else {
                rest.push((k, m, v));
            }
        }
        rest.sort_by(|a, b| b.1 .0.total_cmp(&a.1 .0));
        let keys: Vec<u32> = rest.iter().map(|r| r.0).collect();
        let mut real: Vec<(Arc<Expert>, Vec<(usize, f32)>)> = Vec::new();
        let mut fake: Vec<(u32, Vec<(usize, f32)>)> = Vec::new();
        let wait = if strict { 0.0 } else if self.whole && self.reading { 0.15 } else if n > NG && self.careful { WAIT } else if n > NG { 0.4 + 0.3 * ((n as f32 - 64.0) / 192.0).clamp(0.0, 1.0) } else if self.reading || self.pos == 0 { if self.pos + n + 1 >= self.fore.saturating_sub(23) { READ_WAIT.1 } else { READ_WAIT.0 } } else { NEVER };
        let keep = if strict { 0.0 } else { KEEP };
        let have = self.tiers.get(&keys);
        let mut late: Vec<(u32, Vec<(usize, f32)>)> = Vec::new();
        let mut wants = Vec::new();
        for (h, (k, (top, sum, _), v)) in have.into_iter().zip(rest) {
            let vital = self.vital(k);
            let real_only = vital || v.iter().any(|p| must[p.0]);
            let (mut v, mut sum) = (v, sum);
            let runs = match &h {
                Some(_) => top >= keep || real_only,
                None => top >= wait || real_only || self.sins.is_none(),
            };
            if runs && keep > 0.0 && n > 1 && self.sins.is_some() {
                let e = k as usize % NEXP;
                let part_of = |t: usize| part[t][pick[t].0.iter().position(|x| *x as usize == e).unwrap()];
                let (heavy, light): (Vec<_>, Vec<_>) = v.into_iter().partition(|p| vital || must[p.0] || part_of(p.0) >= keep);
                if !light.is_empty() {
                    sum = heavy.iter().map(|p| part_of(p.0)).sum();
                    self.stats.fake += light.len() as u64;
                    fake.push((k, light));
                }
                v = heavy;
            }
            let c = v.len() as u64;
            match h {
                Some(x) if top >= keep || real_only => {
                    self.stats.ram += c;
                    self.stats.held += sum as f64;
                    if top < light && !real_only {
                        fake.push((k, v.clone()));
                        side.push((k, x, v, l + LAG));
                        continue;
                    }
                    real.push((x, v));
                }
                Some(_) => {
                    self.stats.fake += c;
                    fake.push((k, v));
                }
                None if top >= wait || real_only || self.sins.is_none() => {
                    self.stats.held += sum as f64;
                    self.stats.ssd += c;
                    if top < sure && !real_only && slack(TAIL) {
                        fake.push((k, v.clone()));
                        due.push((k, v));
                        continue;
                    }
                    late.push((k, v));
                }
                None => {
                    wants.push((k, self.heat[k as usize] / self.gain));
                    self.stats.fake += c;
                    fake.push((k, v));
                }
            }
        }
        let late_keys: Vec<u32> = late.iter().map(|v| v.0).collect();
        if late.len() + due.len() > 0 {
        }
        if !late.is_empty() {
            self.tiers.rush(&late_keys);
        }
        if !due.is_empty() {
            let k: Vec<u32> = due.iter().map(|d| d.0).collect();
            self.tiers.owe(&k);
        }
        if !due.is_empty() || !side.is_empty() {
            self.owed.push(Owed { from: l, x: Arc::new(x.clone()), q: mf.iter().map(|m| m.0).collect(), light: side, due, y: vec![0.0; n * DIM], got: false });
        }
        self.tiers.hint(&wants, &heat);
        if !hits.is_empty() {
            self.gpu_experts(l, &hits, n);
            if !self.g.timing() {
                self.g.submit_flip()?;
            }
        }
        let host = !real.is_empty() || !fake.is_empty() || !late.is_empty();
        if host {
            let mut y = vec![0f32; n * DIM];
            if !real.is_empty() {
                self.cpu_experts(&x, &real, &mut y);
            }
            if let Some(s) = &self.sins {
                if n <= NG {
                    fake.iter_mut().flat_map(|f| f.1.iter_mut()).filter(|p| !must[p.0]).for_each(|p| p.1 *= PUFF);
                }
                s.add(&x, &fake, &mut y);
            }
            if !late.is_empty() {
                let mut rest = late;
                while !rest.is_empty() {
                    let more = rest.split_off(rest.len().min(8));
                    let keys: Vec<u32> = rest.iter().map(|r| r.0).collect();
                    let got = self.tiers.need(&keys)?;
                    let list: Vec<(Arc<Expert>, Vec<(usize, f32)>)> = got.into_iter().zip(rest).map(|(g, r)| (g, r.1)).collect();
                    self.cpu_experts(&x, &list, &mut y);
                    rest = more;
                }
            }
            if !hits.is_empty() && n > NG && !self.g.timing() {
                self.g.wait_all()?;
            }
            self.routed.put(0, &y);
        }
        Ok((host, carried))
    }

    pub fn step(&mut self, toks: &[u32], want: bool) -> Result<Vec<f32>, String> {
        let (pos, len) = (self.pos, self.toks.len());
        let r = self.go(toks, want, false);
        if r.is_err() {
            self.recover(pos, len);
            if pos % 2 == 1 || toks.len() <= NG {
                self.reset();
            }
        }
        r
    }

    fn recover(&mut self, pos: usize, len: usize) {
        self.owed.clear();
        self.land();
        self.hush(false);
        let _ = self.g.wait_all();
        let _ = self.g.flush_stage();
        let _ = self.eg.wait();
        self.pos = pos;
        self.toks.truncate(len);
    }

    fn hush(&mut self, on: bool) {
        if on && !self.quiet {
            HUSH.fetch_add(1, Ordering::Relaxed);
        } else if !on && self.quiet {
            HUSH.fetch_sub(1, Ordering::Relaxed);
        }
        self.quiet = on;
    }

    pub fn skim(&mut self, toks: &[u32]) -> Result<(), String> {
        let (pos, len) = (self.pos, self.toks.len());
        if pos == 0 || pos % 2 == 1 || toks.len() <= NG || toks.len() % 2 == 1 {
            return self.step(toks, false).map(|_| ());
        }
        let r = self.go(toks, false, true);
        match r {
            Ok(_) => {
                self.fresh = self.pos;
                self.forget();
                Ok(())
            }
            Err(e) => {
                self.recover(pos, len);
                Err(e)
            }
        }
    }

    fn angles(&self, pos0: usize, n: usize) -> Vec<f32> {
        let mut tb = vec![0f32; NB * 64 * 4];
        for t in 0..n {
            for (k, p) in [(0, pos0 + t), (1, pos0 + t), (2, (pos0 / 2 + t) * 2)] {
                let f = &self.fr[(k > 0) as usize];
                for i in 0..32 {
                    let (s, c) = (p as f64 * f[i]).sin_cos();
                    tb[(k * NB + t) * 64 + i] = c as f32;
                    tb[(k * NB + t) * 64 + 32 + i] = s as f32;
                }
            }
        }
        tb
    }

    pub fn study(&mut self, toks: &[u32]) -> Result<(), String> {
        let (pos, len) = (self.pos, self.toks.len());
        match self.study_on(toks) {
            Ok(_) => {
                self.fresh = self.pos;
                self.forget();
                Ok(())
            }
            Err(e) => {
                self.recover(pos, len);
                Err(e)
            }
        }
    }

    fn study_on(&mut self, toks: &[u32]) -> Result<(), String> {
        let pos0 = self.pos;
        if pos0 + toks.len() > self.cap {
            return Err("The chat is longer than the context length.".into());
        }
        let size = NB * (HX + 24) * 4;
        let parts: Vec<(usize, usize)> = (0..toks.len()).step_by(NB).map(|a| (a, NB.min(toks.len() - a))).collect();
        if parts.len() > WIDE || parts.iter().any(|p| p.1 <= NG || p.1 % 2 == 1) {
            return Err("The text could not be read in one piece.".into());
        }
        let desk = match self.wide {
            Some(d) => d,
            None => {
                let (a, b, p) = self.g.host_buffer((WIDE * size) as u64)?;
                *self.wide.insert(Host { a, b, p })
            }
        };
        self.toks.extend_from_slice(toks);
        let first: Vec<f32> = (0..NB * 24).map(|i| if i % 24 == 0 { 1.0 } else { 0.0 }).collect();
        let turns: Vec<Vec<f32>> = parts.iter().map(|p| self.angles(pos0 + p.0, p.1)).collect();
        for (i, &(a, n)) in parts.iter().enumerate() {
            for (j, &k) in toks[a..a + n].iter().enumerate() {
                let row = self.name(k)?;
                for c in 0..4 {
                    desk.put(i * size + (j * 4 + c) * DIM * 4, &row);
                }
            }
            desk.put(i * size + NB * HX * 4, &first);
        }
        self.hush(false);
        let (h, mf, y) = (self.b("h"), self.b("mf"), self.b("y").a);
        for l in 0..HALF {
            for (i, &(a, n)) in parts.iter().enumerate() {
                if (self.stop)() {
                    return Err(STOPPED.into());
                }
                self.pos = pos0 + a;
                self.rope.put(0, &turns[i]);
                if self.layers[l].gram.is_some() {
                    self.eg.send(&self.toks[..pos0 + a + n], pos0 + a);
                    self.eg.wait()?;
                }
                let (at, mix) = ((i * size) as u64, (i * size + NB * HX * 4) as u64);
                self.g.copy(desk.b, at, h.b, 0, (n * HX * 4) as u64);
                self.g.copy(desk.b, mix, mf.b, 0, (n * 24 * 4) as u64);
                self.g.barrier();
                self.first(l, n, mf.a);
                self.g.submit()?;
                self.g.wait()?;
                let seen = self.unback(l, n);
                let (host, _) = self.moe(l, n, seen)?;
                if host {
                    let p = Push::new().addr(self.routed.a).addr(y).u32((n * DIM) as u32);
                    self.g.dispatch("ds_add", &p, groups(n * DIM, 256));
                }
                self.g.barrier();
                self.post(mf.a, y, n);
                self.g.barrier();
                if l + 1 == HALF {
                    self.memory(n, mf.a);
                }
                self.g.copy(h.b, 0, desk.b, at, (n * HX * 4) as u64);
                self.g.copy(mf.b, 0, desk.b, mix, (n * 24 * 4) as u64);
                self.g.submit_wait()?;
            }
        }
        self.pos = pos0 + toks.len();
        self.debts.resize(self.pos, Vec::new());
        for &(_, n) in &parts {
            self.gain /= FADE.powi(n as i32);
            if self.gain > 1e9 {
                for h in self.heat.iter_mut() {
                    *h /= self.gain;
                }
                self.tiers.scale(1.0 / self.gain);
                self.gain = 1.0;
            }
        }
        self.refill(REFILL)
    }

    fn forget(&mut self) {
        if let Some(t) = &mut self.turbo {
            t.since = self.pos;
        }
    }

    fn go(&mut self, toks: &[u32], want: bool, half: bool) -> Result<Vec<f32>, String> {
        let n = toks.len();
        if n == 0 || n > NB || self.pos + n > self.cap {
            return Err("The chat is longer than the context length.".into());
        }
        self.toks.extend_from_slice(toks);
        let pos0 = self.pos;
        self.rope.put(0, &self.angles(pos0, n));
        for (i, &k) in toks.iter().enumerate() {
            let row = self.name(k)?;
            for c in 0..4 {
                self.embd.put((i * 4 + c) * DIM * 4, &row);
            }
        }
        self.eg.send(&self.toks, pos0);
        self.hush(false);
        let (h, mf) = (self.b("h"), self.b("mf"));
        let first: Vec<u32> = (0..n * 24).map(|i| if i % 24 == 0 { 1f32.to_bits() } else { 0 }).collect();
        let mut done = false;
        if n <= MANY && pos0 > 0 && !half && self.settled() && self.can_fly() {
            self.g.copy(self.embd.b, 0, h.b, 0, (n * HX * 4) as u64);
            self.g.update_u32(mf.b, 0, &first);
            self.g.barrier();
            done = self.glide(n, want)?;
        }
        if !done {
            self.eg.wait()?;
            self.g.copy(self.embd.b, 0, h.b, 0, (n * HX * 4) as u64);
            self.g.update_u32(mf.b, 0, &first);
            self.g.barrier();
        }
        for l in 0..if done { 0 } else if half { HALF } else { self.layers.len() } {
            if n > NG && (self.stop)() {
                return Err(STOPPED.into());
            }
            self.first(l, n, mf.a);
            self.g.submit()?;
            self.window(l);
            self.g.wait()?;
            let seen = self.unback(l, n);
            let (host, carried) = self.moe(l, n, seen)?;
            let y = self.b("y").a;
            if carried {
                let p = Push::new().addr(self.later.a).addr(h.a).u32((n * HX) as u32);
                self.g.dispatch("ds_add", &p, groups(n * HX, 256));
            }
            if host {
                let p = Push::new().addr(self.routed.a).addr(y).u32((n * DIM) as u32);
                self.g.dispatch("ds_add", &p, groups(n * DIM, 256));
            }
            self.g.barrier();
            self.post(mf.a, y, n);
            self.g.barrier();
            if !half {
                self.tap(l, n);
            }
        }
        if half {
            self.memory(n, mf.a);
        } else if !done {
            self.learn(n);
        }
        self.debts.resize(pos0, Vec::new());
        self.debts.extend((0..n).map(|t| if done { self.miss.get_mut(t).map(std::mem::take).unwrap_or_default() } else { Vec::new() }));
        self.pos += n;
        let mut out = Vec::new();
        if want {
            if !done {
                self.finish(n);
            }
            self.g.submit_wait()?;
            out = self.lback.take(0, if self.all { n } else { 1 } * VOCAB);
        } else {
            self.g.submit_wait()?;
        }
        self.gain /= FADE.powi(n as i32);
        if self.gain > 1e9 {
            for h in self.heat.iter_mut() {
                *h /= self.gain;
            }
            self.tiers.scale(1.0 / self.gain);
            self.gain = 1.0;
        }
        if n > NG {
            self.refill(REFILL)?;
        } else if self.plain() || !self.ships() {
            self.promote(n)?;
        } else {
            self.steps += 1;
            self.settle = self.settle.saturating_sub(1);
            if self.settle > 0 && self.settle % 6 == 0 {
                self.refill(12)?;
            } else if self.steps % 4 == 0 {
                self.promote(1)?;
            }
        }
        Ok(out)
    }

    fn name(&mut self, k: u32) -> Result<Vec<f32>, String> {
        if let Some(r) = self.names.get(&k) {
            return Ok(r.clone());
        }
        let e = self.st.find("token_embd.weight")?.clone();
        let mut row = vec![0f32; DIM];
        if self.words.0.is_empty() {
            let (a, len, skip) = super::io::span(e.off, COMMON * e.row_bytes);
            let mut b = Aligned::new(len);
            for (i, c) in b.slice_mut().chunks_mut(PIECE).enumerate() {
                self.st.lanes[e.file].read(0, a + (i * PIECE) as u64, c)?;
            }
            self.words = (b.slice().to_vec(), skip);
        }
        let from = self.words.1 + k as usize * e.row_bytes;
        if from + e.row_bytes <= self.words.0.len() {
            crate::quant::dequantize(e.ty, &self.words.0[from..from + e.row_bytes], DIM, &mut row)?;
            return Ok(row);
        }
        let (a, len, skip) = super::io::span(e.off + k as u64 * e.row_bytes as u64, e.row_bytes);
        let mut b = Aligned::new(len);
        self.st.lanes[e.file].read(0, a, b.slice_mut())?;
        crate::quant::dequantize(e.ty, &b.slice()[skip..skip + e.row_bytes], DIM, &mut row)?;
        if self.names.len() >= 4096 {
            self.names.clear();
        }
        self.names.insert(k, row.clone());
        Ok(row)
    }

    pub fn doubt(&self) -> f32 {
        let Some(d) = self.pos.checked_sub(1).and_then(|p| self.debts.get(p)) else { return 0.0 };
        d.iter().filter(|m| m.1 >= 0.1 && !self.slot_of.contains_key(&m.0)).map(|m| m.1).sum()
    }

    pub fn equip(&mut self, kits: Vec<Vec<(u32, f32)>>) {
        self.signs = vec![0; LAYERS * NEXP];
        for (i, kit) in kits.iter().take(2).enumerate() {
            kit.iter().take(LEAN.0).for_each(|(k, _)| self.signs[*k as usize] |= 1 << i);
        }
        self.kits = kits;
    }

    pub fn listen(&mut self) {
        self.leans = ([0.0; 2], 0.0);
    }

    pub fn leaning(&self) -> Option<usize> {
        let (l, all) = self.leans;
        let s = l.map(|v| v / all.max(1.0));
        (0..2).filter(|i| s[*i] >= LEAN.1).max_by(|a, b| s[*a].total_cmp(&s[*b]))
    }

    pub fn stock(&mut self, kind: usize) {
        let room = (self.tiers.filled().1 / self.size_of(0) + self.slots.len()) * KIT.0 / 100;
        let list: Vec<(u32, f32)> = self.kits.get(kind).map(|v| v.iter().take(room).cloned().collect()).unwrap_or_default();
        for (k, w) in &list {
            let h = &mut self.heat[*k as usize];
            *h = h.max(w * self.gain / (1.0 - FADE));
        }
        let want: Vec<(u32, f32)> = list.iter().filter(|(k, _)| !self.slot_of.contains_key(k)).map(|(k, _)| (*k, self.heat[*k as usize])).collect();
        self.tiers.stock(&want);
        self.crave(kind);
        self.settle = KIT.1;
    }

    pub fn fetch(&self, most: usize) {
        let Some(d) = self.pos.checked_sub(1).and_then(|p| self.debts.get(p)) else { return };
        let mut v: Vec<(u32, f32)> = d.iter().filter(|m| m.1 >= 0.1).map(|m| (m.0, m.1 * (0.3 + 0.7 * (m.0 as usize / NEXP) as f32 / LAYERS as f32))).collect();
        v.sort_by(|a, b| b.1.total_cmp(&a.1));
        v.truncate(most);
        self.tiers.fetch(&v);
    }

    pub fn weigh(&mut self) -> Vec<u32> {
        let Some(s) = self.sins.clone() else { return Vec::new() };
        self.might = (0..LAYERS)
            .flat_map(|l| {
                let v: Vec<f32> = (0..NEXP).map(|e| s.full(key(l, e))).collect();
                let mut o = v.clone();
                o.sort_by(f32::total_cmp);
                let mid = o[NEXP / 2].max(1e-20);
                v.into_iter().map(move |f| f / mid)
            })
            .collect();
        (0..(LAYERS * NEXP) as u32).filter(|k| self.vital(*k)).collect()
    }

    fn vital(&self, k: u32) -> bool {
        self.might.get(k as usize).map(|m| *m >= VITAL).unwrap_or(false)
    }

    pub fn back(&mut self, n: usize) {
        self.pos -= n;
        self.toks.truncate(self.pos);
        if let Some(t) = &mut self.turbo {
            t.since = t.since.min(self.pos);
        }
    }

    pub fn plain(&self) -> bool {
        self.mode == Mode::Exact
    }

    pub fn real(&mut self, on: bool) {
        if on == self.plain() || !on && self.aside.0.is_none() {
            return;
        }
        self.land();
        self.hush(false);
        if on {
            self.aside = (self.sins.take(), self.turbo.take());
            self.mode = Mode::Exact;
        } else {
            (self.sins, self.turbo) = std::mem::take(&mut self.aside);
            self.mode = Mode::Fast;
            self.forget();
        }
    }

    pub fn batch(&mut self, toks: &[u32]) -> Result<Vec<f32>, String> {
        self.all = true;
        let r = self.step(toks, true);
        self.all = false;
        r
    }

    pub fn reset(&mut self) {
        self.pos = 0;
        self.fresh = 0;
        self.toks.clear();
        self.told = false;
        self.forget();
    }

    pub fn warm(&mut self, most: usize) -> Result<usize, String> {
        let held = self.held();
        let mut empty: HashMap<usize, Vec<usize>> = HashMap::new();
        for (i, s) in self.slots.iter().enumerate().filter(|(i, s)| s.2.is_none() && !held[*i]) {
            empty.entry(s.3).or_default().push(i);
        }
        if empty.is_empty() {
            return Ok(0);
        }
        let mut o: Vec<u32> = (0..(LAYERS * NEXP) as u32).filter(|k| self.heat[*k as usize] > 0.0 && !self.slot_of.contains_key(k)).collect();
        o.sort_by(|a, b| self.heat[*b as usize].total_cmp(&self.heat[*a as usize]));
        let mut take = Vec::new();
        for k in o {
            let size = self.size_of(k as usize / NEXP);
            if let Some(s) = empty.get_mut(&size).and_then(|v| v.pop()) {
                take.push((k, s));
                if take.len() == most {
                    break;
                }
            }
        }
        for c in take.chunks(8) {
            let k: Vec<u32> = c.iter().map(|p| p.0).collect();
            let got = self.tiers.need(&k)?;
            for ((k, s), x) in c.iter().zip(&got) {
                self.place(*k, x, *s)?;
            }
            self.g.flush_stage()?;
            drop(got);
            for k in k {
                self.tiers.drop_ram(k);
            }
        }
        self.g.submit_wait()?;
        Ok(take.len())
    }

    pub fn by_heat(&self) -> Vec<(u32, f32)> {
        let mut o: Vec<(u32, f32)> = (0..(LAYERS * NEXP) as u32).filter(|k| self.heat[*k as usize] > 0.0 && !self.slot_of.contains_key(k)).map(|k| (k, self.heat[k as usize])).collect();
        o.sort_by(|a, b| b.1.total_cmp(&a.1));
        o
    }

    pub fn save(&mut self) -> Result<Snap, String> {
        let mut data = Vec::new();
        for (b, len) in self.state(self.pos) {
            let mut at = 0;
            while at < len {
                let n = (len - at).min(LBACK);
                self.g.copy(b, at as u64, self.lback.b, 0, n as u64);
                self.g.submit_wait()?;
                data.extend_from_slice(unsafe { std::slice::from_raw_parts(self.lback.p, n) });
                at += n;
            }
        }
        Ok(Snap { toks: self.toks.clone(), fresh: self.fresh, start: self.start.clone(), data })
    }

    pub fn load(&mut self, s: &Snap) -> Result<(), String> {
        let list = self.state(s.toks.len());
        if list.iter().map(|x| x.1).sum::<usize>() != s.data.len() || s.toks.len() > self.cap {
            return Err("the saved chat start does not fit".into());
        }
        let mut at = 0;
        for (b, len) in list {
            if len > 0 {
                self.g.upload(b, 0, &s.data[at..at + len])?;
            }
            at += len;
        }
        self.owed.clear();
        self.start = s.start.clone();
        self.toks = s.toks.clone();
        self.pos = s.toks.len();
        self.fresh = s.fresh;
        self.told = false;
        self.forget();
        Ok(())
    }

    fn state(&self, pos: usize) -> Vec<(vk::Buffer, usize)> {
        let mut v: Vec<(vk::Buffer, usize)> = self.layers.iter().map(|l| (l.win.b, RING * 1024)).collect();
        for (i, l) in self.layers.iter().enumerate() {
            if let Some(c) = &l.comp {
                let n = pos / src(i).1;
                v.extend([(c.last.b, 65536), (c.ckv.b, n * 1024), (c.key.b, n * 256)]);
            }
        }
        v
    }
}

#[derive(Clone)]
pub struct Snap {
    pub toks: Vec<u32>,
    pub fresh: usize,
    pub start: Vec<Vec<f32>>,
    pub data: Vec<u8>,
}

impl Drop for Live {
    fn drop(&mut self) {
        self.hush(false);
        let _ = self.g.wait_all();
        self.fly = None;
        self.turbo = None;
        self.aside = (None, None);
        self.eg.close();
        self.tiers.stop();
    }
}

fn pad(n: usize) -> usize {
    n.div_ceil(16) * 16
}

fn grid_words() -> Vec<u32> {
    use crate::iqgrid::*;
    let mut v: Vec<u32> = Vec::with_capacity(5380);
    for q in IQ2XXS_GRID.iter().chain(&IQ2XS_GRID).chain(&IQ2S_GRID) {
        v.push(*q as u32);
        v.push((*q >> 32) as u32);
    }
    v.extend_from_slice(&IQ3XXS_GRID);
    v.extend_from_slice(&IQ3S_GRID);
    v.extend_from_slice(&[0; 4]);
    assert_eq!(v.len(), 4356);
    for c in crate::iq1grid::IQ1_PACKED.chunks(2) {
        v.push(c[0] as u32 | (c[1] as u32) << 16);
    }
    v
}

fn put(g: &mut Gpu, d: &[u8]) -> Result<u64, String> {
    let (a, b, o) = g.arena_alloc(d.len() as u64)?;
    g.upload(b, o, d)?;
    Ok(a)
}

pub const PACKED: [&str; 8] = ["attn_q_a", "attn_q_b", "attn_kv", "attn_output_a", "attn_output_b", "ffn_gate_shexp", "ffn_up_shexp", "ffn_down_shexp"];

pub fn packed_names() -> Vec<String> {
    let mut v = vec!["output.weight".to_string()];
    for l in 0..LAYERS {
        v.extend(PACKED.iter().map(|k| format!("blk.{l}.{k}.weight")));
        if matches!(l, 1 | 14) {
            v.push(format!("blk.{l}.engram_kv.weight"));
        }
    }
    v
}

pub fn packed(st: &Store, name: &str, dir: &std::path::Path) -> Result<Vec<u8>, String> {
    let t = st.find(name)?;
    let f = dir.join(name);
    let (a, b) = super::q4k::split(t.rows, t.cols);
    if let Ok(d) = std::fs::read(&f) {
        if d.len() == a + b {
            return Ok(d);
        }
    }
    let d = super::q4k::pack4(&st.load(name)?);
    let tmp = dir.join(format!("{name}.{}", std::process::id()));
    std::fs::write(&tmp, &d).and_then(|_| std::fs::rename(&tmp, &f)).map_err(|e| format!("cannot write {}: {e}", f.display()))?;
    Ok(d)
}

fn q4(g: &mut Gpu, st: &Store, name: &str, dir: &std::path::Path) -> Result<GpuWeight, String> {
    let t = st.find(name)?.clone();
    let (rows, cols, d) = if t.ty == RAW { (t.rows, (t.cols - 4) * 16 / 9, st.load(name)?.bytes().to_vec()) } else { (t.rows, t.cols, packed(st, name, dir)?) };
    let (a, _) = super::q4k::split(rows, cols);
    let d = super::q4k::lace(&d, rows, cols);
    Ok(GpuWeight { kind: "mv_q4r", qs: put(g, &d[..a])?, sc: put(g, &d[a..])?, rows, cols })
}

fn bf(g: &mut Gpu, st: &Store, name: &str) -> Result<GpuWeight, String> {
    let m = st.load(name)?;
    let d = if m.ty == 30 { m.bytes().to_vec() } else { super::q4k::bf16(&m) };
    Ok(GpuWeight { kind: "mv_bf16", qs: put(g, &d)?, sc: 0, rows: m.rows, cols: m.cols })
}

fn door(g: &mut Gpu, v: &[f32]) -> Result<(u64, u64), String> {
    let (q, s) = super::q4k::door(v, DIM);
    let q = put(g, unsafe { std::slice::from_raw_parts(q.as_ptr() as *const u8, q.len()) })?;
    Ok((q, put(g, unsafe { std::slice::from_raw_parts(s.as_ptr() as *const u8, s.len() * 4) })?))
}

fn book(g: &mut Gpu) -> Result<u64, String> {
    let mut v: Vec<u32> = Vec::new();
    for c in crate::iq1grid::IQ1_PACKED {
        for h in 0..2 {
            v.push((0..4).fold(0, |s, e| s | (c as u32 >> (8 * h + 2 * e) & 3) << (8 * e)));
        }
    }
    for q in crate::iqgrid::IQ2XXS_GRID {
        v.extend_from_slice(&[q as u32, (q >> 32) as u32]);
    }
    for s in crate::quant::KSIGNS {
        for h in 0..2 {
            v.push((0..4).fold(0, |m, e| m | (s as u32 >> (4 * h + e) & 1) * (255 << (8 * e))));
        }
    }
    let (a, b) = g.buffer((v.len() * 4) as u64)?;
    g.upload(b, 0, unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, v.len() * 4) })?;
    Ok(a)
}

fn make_loft(g: &mut Gpu, st: &Store, room: usize) -> Option<Arc<Loft>> {
    const PER: usize = 8;
    let mut class: HashMap<usize, usize> = HashMap::new();
    for l in 0..LAYERS {
        *class.entry(st.parts(l, 0).iter().map(|p| (p.len.div_ceil(4096) + 1) * 4096).sum()).or_default() += 1;
    }
    let all: usize = class.iter().map(|(s, n)| s * n).sum();
    let mut free = Vec::new();
    for (size, n) in class {
        for _ in 0..(room as f64 * n as f64 / all as f64 / PER as f64) as usize {
            let Ok((a, _, p)) = g.readback_buffer((PER * size + 4096) as u64) else { break };
            let skip = (p as usize).next_multiple_of(4096) - p as usize;
            (0..PER).for_each(|i| free.push((size, p as usize + skip + i * size, a + (skip + i * size) as u64)));
        }
    }
    if free.is_empty() { None } else { Some(Loft::new(free)) }
}

fn fl(g: &mut Gpu, st: &Store, name: &str) -> Result<u64, String> {
    let v = st.floats(name)?;
    put(g, unsafe { std::slice::from_raw_parts(v.as_ptr() as *const u8, v.len() * 4) })
}

fn load_layer(g: &mut Gpu, st: &Store, l: usize, cap: usize, dir: &std::path::Path, bare: bool) -> Result<Layer, String> {
    let n = |s: &str| format!("blk.{l}.{s}");
    let buf = |g: &mut Gpu, len: usize| -> Result<B, String> {
        let (a, b) = g.buffer(len as u64)?;
        Ok(B { a, b })
    };
    let hc = |g: &mut Gpu, k: &str| -> Result<(GpuWeight, u64, u64), String> { Ok((bf(g, st, &n(&format!("hc_{k}_fn.weight")))?, fl(g, st, &n(&format!("hc_{k}_base.weight")))?, fl(g, st, &n(&format!("hc_{k}_scale.weight")))?)) };
    let hc = [hc(g, "attn")?, hc(g, "ffn")?];
    let ratio = src(l).1;
    let comp = if !bare && matches!(l, 2 | 8 | 14 | 20) {
        let c = cap / ratio;
        Some(Comp {
            kv: bf(g, st, &n("attn_compressor_kv.weight"))?,
            gate: if ratio == 2 { Some(bf(g, st, &n("attn_compressor_gate.weight"))?) } else { None },
            norm: fl(g, st, &n("attn_compressor_norm.weight"))?,
            ik: bf(g, st, &n("indexer.attn_k.weight"))?,
            knorm: fl(g, st, &n("indexer.k_norm.weight"))?,
            ckv: buf(g, c * 1024)?,
            key: buf(g, c * 256)?,
            last: buf(g, 65536)?,
        })
    } else {
        None
    };
    let idx = if !bare && matches!(l, 2 | 8 | 14 | 20 | 24 | 28 | 32 | 36) { Some((bf(g, st, &n("indexer.attn_q_b.weight"))?, bf(g, st, &n("indexer.proj.weight"))?)) } else { None };
    let gram = if !bare && matches!(l, 1 | 14) { Some((q4(g, st, &n("engram_kv.weight"), dir)?, fl(g, st, &n("engram_gate.weight"))?)) } else { None };
    Ok(Layer {
        hc,
        an: fl(g, st, &n("attn_norm.weight"))?,
        fnorm: fl(g, st, &n("ffn_norm.weight"))?,
        qa: q4(g, st, &n("attn_q_a.weight"), dir)?,
        qan: fl(g, st, &n("attn_q_a_norm.weight"))?,
        qb: q4(g, st, &n("attn_q_b.weight"), dir)?,
        kv: q4(g, st, &n("attn_kv.weight"), dir)?,
        kvn: fl(g, st, &n("attn_kv_a_norm.weight"))?,
        oa: q4(g, st, &n("attn_output_a.weight"), dir)?,
        ob: q4(g, st, &n("attn_output_b.weight"), dir)?,
        sink: fl(g, st, &n("attn_sinks.weight"))?,
        gate: bf(g, st, &n("ffn_gate_inp.weight"))?,
        door: door(g, &st.floats(&n("ffn_gate_inp.weight"))?)?,
        sg: q4(g, st, &n("ffn_gate_shexp.weight"), dir)?,
        su: q4(g, st, &n("ffn_up_shexp.weight"), dir)?,
        sd: q4(g, st, &n("ffn_down_shexp.weight"), dir)?,
        win: buf(g, RING * 1024)?,
        comp,
        idx,
        gram,
        bias: st.floats(&n("exp_probs_b.bias"))?,
    })
}
