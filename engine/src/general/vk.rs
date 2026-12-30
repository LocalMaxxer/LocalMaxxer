use super::cpu::{self, group, route};
use super::flow::*;
use super::spec::{Files, Mix, Norm, Spec, W};
use crate::gpu::{self, Form, Gpu, GpuWeight, Push};
use ash::vk;
use std::collections::HashMap;
use std::sync::Arc;

#[derive(Clone, Copy)]
pub struct B {
    pub a: u64,
    pub b: vk::Buffer,
    pub o: u64,
}

impl B {
    pub fn at(&self, floats: usize) -> u64 {
        self.a + (floats * 4) as u64
    }
}

#[derive(Clone, Copy)]
pub struct Gw {
    pub own: Option<GpuWeight>,
    pub kind: u32,
    pub qs: u64,
    pub rows: usize,
    pub cols: usize,
}

pub const FEW: usize = 16;
const CLASSES: [usize; 6] = [2, 4, 8, 16, 32, 64];
const SPLIT: usize = 64;

pub fn kind_of(ty: u32) -> Option<u32> {
    Some(match ty {
        1 => 19,
        2 => 14,
        3 => 25,
        6 => 23,
        7 => 24,
        10 => 17,
        11 => 18,
        13 => 11,
        14 => 10,
        16 => 4,
        17 => 5,
        18 => 7,
        19 => 15,
        20 => 22,
        21 => 8,
        22 => 6,
        23 => 9,
        39 => 13,
        41 => 26,
        42 => 27,
        142 => 28,
        143 => 29,
        _ => return None,
    })
}

pub struct Guest {
    conv: Option<(B, usize)>,
    state: Option<(B, usize)>,
    area: B,
    k: (B, B),
    v: (B, B),
    names: Vec<String>,
}

fn align(n: usize) -> usize {
    (n + 255) & !255
}

#[derive(Default)]
struct Relay {
    slots: Vec<B>,
    held: Vec<usize>,
    from: HashMap<usize, (vk::Buffer, usize, usize)>,
}

type Laid = (Vec<(usize, Vec<u8>)>, Vec<(usize, &'static [u8])>, usize);

pub fn guest_bytes(files: &Files, l: usize) -> usize {
    let head = format!("blk.{l}.");
    files.t.iter().filter(|(k, _)| k.starts_with(&head) && !cpu::is_expert(k)).map(|(k, w)| align(if small_one(w, k) { w.rows * w.cols * 4 } else { w.size() as usize })).sum()
}

fn small_one(w: &W, name: &str) -> bool {
    w.rows == 1 && !name.contains("ffn_gate_inp_shexp") || name.ends_with(".bias") || ["norm", "conv1d", "shortconv.conv", "hc_"].iter().any(|n| name.contains(n))
}

struct Saved {
    pos: usize,
    list: Vec<B>,
}

pub struct Card {
    pub g: Gpu,
    pub files: Arc<Files>,
    pub s: Vec<B>,
    pub w: HashMap<String, Gw>,
    pub v: HashMap<String, u64>,
    pub kv: Vec<Option<(B, B)>>,
    pub conv: Vec<Option<B>>,
    pub state: Vec<Option<B>>,
    other: Vec<Option<(B, Option<B>)>>,
    given: Vec<Option<(B, B)>>,
    pub grid: u64,
    rope: B,
    rope_at: Vec<usize>,
    part: B,
    part_room: usize,
    say: B,
    whole: Vec<Option<(B, B)>>,
    pub hin: (u64, vk::Buffer, *mut u8),
    pub hout: (u64, vk::Buffer, *mut u8),
    bell: (usize, u32),
    pub tails: Vec<(B, usize, usize)>,
    pub max_t: usize,
    pub batch: usize,
    size: [usize; SLOTS],
    saved: Vec<Saved>,
    pub from_disk: bool,
    pub hot: Option<super::hot::Hot>,
    pub pending: Option<super::hot::Rest>,
    pub hot_host: (u64, vk::Buffer, *mut u8),
    pub guest: Option<Guest>,
    relay: Relay,
    side: Option<(B, B, (u64, vk::Buffer, *mut u8))>,
    kinds: Vec<u32>,
    shape: HashMap<(u32, usize, usize, usize), u32>,
    most: usize,
    trying: u32,
    pack: Option<(B, B, usize)>,
    packed: Option<(u64, usize, usize, u64)>,
    slim: bool,
    spin: Option<(Arc<super::spec::Spin>, Vec<(usize, u64)>, B)>,
    tight: Option<[u64; 3]>,
    spun: Option<u64>,
    pub long: Option<super::long::Long>,
    pub ears: Option<Ears>,
}

pub struct Ears {
    pub layers: Vec<usize>,
    pub feat: B,
    pub h: usize,
    pub many: usize,
    pub far: Option<(vk::Buffer, usize)>,
    pub at: Option<(usize, usize)>,
}

unsafe impl Send for Card {}

fn halved(w: &W) -> Option<Vec<u8>> {
    if w.ty != 0 || w.bytes().chunks_exact(4).any(|b| b[0] != 0 || b[1] != 0) {
        return None;
    }
    Some(w.bytes().chunks_exact(4).flat_map(|b| [b[2], b[3]]).collect())
}

pub fn turned(w: &W, heads: usize, hd: usize, rd: usize) -> Vec<u8> {
    let data = w.bytes();
    let mut out = data.to_vec();
    let rb = w.row_bytes;
    for h in 0..heads {
        for i in 0..rd {
            let from = if i < rd / 2 { 2 * i } else { 2 * (i - rd / 2) + 1 };
            let (a, b) = ((h * hd + i) * rb, (h * hd + from) * rb);
            out[a..a + rb].copy_from_slice(&data[b..b + rb]);
        }
    }
    out
}

fn turned_vec(v: &[f32], hd: usize, rd: usize) -> Vec<f32> {
    let mut out = v.to_vec();
    for h in 0..v.len() / hd {
        for i in 0..rd {
            let from = if i < rd / 2 { 2 * i } else { 2 * (i - rd / 2) + 1 };
            out[h * hd + i] = v[h * hd + from];
        }
    }
    out
}

pub fn grid_table() -> Vec<u8> {
    let mut gt = vec![0u32; 5636];
    const MX: [i32; 16] = [0, 1, 2, 3, 4, 6, 8, 12, 0, -1, -2, -3, -4, -6, -8, -12];
    for i in 0..256 {
        let two = |f: &dyn Fn(usize) -> i32| (f(i & 15) as u8 as u32) | (f(i >> 4) as u8 as u32) << 8;
        gt[5380 + i / 2] |= two(&|n| crate::quant::KVALUES_IQ4NL[n] as i32) << (16 * (i & 1));
        gt[5508 + i / 2] |= two(&|n| MX[n]) << (16 * (i & 1));
    }
    for (i, v) in crate::iqgrid::IQ2XXS_GRID.iter().enumerate() {
        gt[2 * i] = *v as u32;
        gt[2 * i + 1] = (*v >> 32) as u32;
    }
    for (i, v) in crate::iqgrid::IQ2XS_GRID.iter().enumerate() {
        gt[512 + 2 * i] = *v as u32;
        gt[512 + 2 * i + 1] = (*v >> 32) as u32;
    }
    for (i, v) in crate::iqgrid::IQ2S_GRID.iter().enumerate() {
        gt[1536 + 2 * i] = *v as u32;
        gt[1536 + 2 * i + 1] = (*v >> 32) as u32;
    }
    gt[3584..3840].copy_from_slice(&crate::iqgrid::IQ3XXS_GRID);
    gt[3840..4352].copy_from_slice(&crate::iqgrid::IQ3S_GRID);
    for i in 0..4 {
        gt[4352 + i] = (0..4).fold(0u32, |a, e| a | ((crate::quant::KVALUES_IQ4NL[4 * i + e] as u8 as u32) << (8 * e)));
    }
    for (i, v) in crate::iq1grid::IQ1_PACKED.iter().enumerate() {
        gt[4356 + i / 2] |= (*v as u32) << (16 * (i & 1));
    }
    gt.iter().flat_map(|v| v.to_le_bytes()).collect()
}

fn lanes(nb: usize) -> usize {
    match nb {
        _ if nb % 64 == 0 => 64,
        _ if nb % 32 == 0 => 32,
        _ if nb % 16 == 0 || nb >= 128 => 16,
        _ => 8,
    }
}

fn groups(n: usize, per: usize) -> u32 {
    n.div_ceil(per) as u32
}

pub fn scratch_bytes(sp: &Spec, files: &Files, batch: usize) -> u64 {
    let s = sizes(sp, files);
    let widest = files.t.iter().filter(|(k, w)| w.rows > 1 && !cpu::is_expert(k)).map(|(_, w)| w.cols).max().unwrap_or(0);
    (s.iter().sum::<usize>() * batch * 4 + sp.vocab * FEW * 4 + widest * batch * 3 / 2) as u64 + (80 << 20)
}

impl Card {
    pub fn new(files: Arc<Files>, sp: &Spec, index: usize, max_t: usize, batch: usize) -> Result<Card, String> {
        let mut g = Gpu::plain(index, sp.experts())?;
        g.add_pipelines(&[("g_norm", gpu::G_NORM), ("g_ew", gpu::G_EW), ("g_attn", gpu::G_ATTN), ("g_comb", gpu::G_COMB), ("g_rms", gpu::G_RMS), ("g_gdn", gpu::G_GDN), ("g_conv", gpu::G_CONV), ("g_sum", gpu::G_SUM), ("g_pick", gpu::G_PICK), ("g_put", gpu::G_PUT), ("g_streams", gpu::G_STREAMS), ("g_triple", gpu::G_TRIPLE), ("g_taps", gpu::G_TAPS), ("g_spin", gpu::G_SPIN), ("g_tri", gpu::G_TRI)])?;
        let size = sizes(sp, &files);
        let slab = |g: &mut Gpu, floats: usize| g.arena_alloc((floats.max(1) * 4) as u64).map(|(a, b, o)| B { a, b, o });
        let mut s = Vec::new();
        for v in size {
            s.push(slab(&mut g, v * batch)?);
        }
        let (mut at, mut rope_at) = (0, Vec::new());
        for r in &sp.ropes {
            rope_at.push(at);
            at += r.dims * batch;
        }
        let rope = slab(&mut g, at.max(1))?;
        let widest = sp.layers.iter().map(|y| y.nh * (y.hd + 2)).max().unwrap_or(1);
        let one = widest * (max_t.div_ceil(SPLIT) + 1);
        let part_room = one.max((one * FEW).min(4 << 20));
        let part = slab(&mut g, part_room)?;
        let say = slab(&mut g, sp.vocab * FEW)?;
        let grid = grid_table();
        let (ga, gb, go) = g.arena_alloc(grid.len() as u64)?;
        g.upload(gb, go, &grid)?;
        let room = (size[X].max(size[M] + size[R]) * batch + at) * 4;
        let hin = g.host_buffer((room + 65536) as u64)?;
        let heard = (((size[M] + size[R]) * batch * 4).max(sp.vocab * FEW * 4) + 65535) & !255;
        let hout = g.readback_buffer(heard as u64 + 256)?;
        unsafe { std::ptr::write_bytes(hout.2.add(heard), 0, 256) };
        let n = sp.layers.len() + sp.next.is_some() as usize;
        let side = if sp.side > 0 {
            let floats = batch * n * sp.side;
            Some((slab(&mut g, floats)?, slab(&mut g, floats)?, g.host_buffer((floats * 4) as u64)?))
        } else {
            None
        };
        let spin = match &sp.spin {
            Some(s) => {
                let mut signs = Vec::new();
                for (w, v) in &s.signs {
                    let b = slab(&mut g, *w)?;
                    g.upload(b.b, b.o, &v.iter().flat_map(|x| x.to_le_bytes()).collect::<Vec<u8>>())?;
                    signs.push((*w, b.a));
                }
                let most = s.signs.iter().map(|s| s.0).max().unwrap_or(1);
                Some((s.clone(), signs, slab(&mut g, most * batch)?))
            }
            None => None,
        };
        let widest = files.t.iter().filter(|(k, w)| w.rows > 1 && w.cols % 32 == 0 && !cpu::is_expert(k)).map(|(_, w)| w.cols).max().unwrap_or(0);
        let mut pack = None;
        if g.dot8 && g.shared >= 32768 && widest > 0 && std::env::var("LMX_NOPACK").is_err() {
            g.add_pipeline("g_pack", gpu::G_PACK)?;
            let room = widest * batch;
            pack = Some((slab(&mut g, room / 4)?, slab(&mut g, room / 8)?, room));
        }
        let mut tight = None;
        if let Some(s) = sp.spin.as_ref().filter(|_| g.dot8) {
            let most = s.signs.iter().map(|s| s.0).max().unwrap_or(1);
            g.add_pipeline("g_tri8", gpu::G_TRI8)?;
            tight = Some([slab(&mut g, most / 4 * batch)?.a, slab(&mut g, most / 128 * batch)?.a, slab(&mut g, most / 128 * batch)?.a]);
        }
        let wide = if sp.layers.iter().any(|y| y.hd > 256) { 512 } else { 256 };
        g.add_forms(&[1, 2, 4].map(|h| Form { name: "g_dec", spv: gpu::G_DEC, kind: h, form: 0, with: vec![(0, h), (1, wide)] }))?;
        Ok(Card { spin, tight, spun: None, long: None, ears: None, side, g, files, s, w: HashMap::new(), v: HashMap::new(), kv: vec![None; n], whole: vec![None; n], conv: vec![None; n], state: vec![None; n], other: vec![None; n], given: vec![None; n], grid: ga, rope, rope_at, part, part_room, say, hin, hout, bell: (heard, 0), tails: Vec::new(), max_t, batch, size, saved: Vec::new(), from_disk: false, hot: None, pending: None, hot_host: hin, guest: None, relay: Relay::default(), kinds: Vec::new(), shape: HashMap::new(), most: sp.vocab * FEW, trying: 0, pack, packed: None, slim: std::env::var("LMX_OLDK").is_err() })
    }

    fn ready(&mut self, kind: u32) -> Result<(), String> {
        if !self.kinds.contains(&kind) {
            let mut list = Vec::new();
            let mut add = |name: &'static str, spv: &'static [u8], kind: u32, form: u32| list.push(Form { name, spv, kind, form, with: vec![(0, kind), (1, form)] });
            for rows in [1, 2, 4, 8] {
                match kind {
                    3 => add("g_q4k", gpu::G_Q4K, 0, rows),
                    11 => add("g_q5k", gpu::G_Q5K, 0, rows),
                    _ => add("g_vec", gpu::G_VEC, kind, rows),
                }
            }
            if self.pack.is_some() && Card::coded(kind) {
                list.extend(CLASSES.iter().flat_map(|c| Card::ways_of(*c)).map(|w| Card::form_of(kind, w)));
            } else {
                let mut add = |name: &'static str, spv: &'static [u8], form: u32| list.push(Form { name, spv, kind, form, with: vec![(0, kind), (1, form)] });
                [2, 4].iter().for_each(|n| add("g_few", gpu::G_FEW, *n));
                [1, 2, 4].iter().for_each(|n| add("g_mat", gpu::G_MAT, *n));
            }
            self.g.add_forms(&list)?;
            self.kinds.push(kind);
        }
        Ok(())
    }

    pub fn ready_for(&mut self, ty: u32) -> Result<u32, String> {
        let kind = match ty {
            12 => 3,
            8 => 12,
            30 => 1,
            0 => 2,
            t => kind_of(t).ok_or("This number format does not run on the graphics card yet.")?,
        };
        self.ready(kind)?;
        Ok(kind)
    }

    pub fn put(&mut self, name: &str, w: &W, data: &[u8]) -> Result<(), String> {
        let native = matches!(w.ty, 8 | 12 | 30 | 0) && w.cols % if w.ty == 12 { 256 } else { 32 } == 0;
        let g = if native {
            let own = gpu::upload_weight(&mut self.g, w.ty, w.rows, w.cols, w.row_bytes, data)?;
            let kind = match own.kind { "mv_q8" => 0, "mv_bf16" => 1, "mv_f32" => 2, _ => 3 };
            self.ready(kind)?;
            Gw { own: Some(own), kind, qs: own.qs, rows: w.rows, cols: w.cols }
        } else {
            let kind = self.ready_for(w.ty)?;
            let (a, b, o) = self.g.arena_alloc(data.len() as u64 + 16)?;
            self.g.upload(b, o, data)?;
            Gw { own: None, kind, qs: a, rows: w.rows, cols: w.cols }
        };
        self.w.insert(name.to_string(), g);
        Ok(())
    }

    pub fn put_vec(&mut self, name: &str, v: &[f32]) -> Result<(), String> {
        let bytes: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
        let (a, b, o) = self.g.arena_alloc(bytes.len() as u64)?;
        self.g.upload(b, o, &bytes)?;
        self.v.insert(name.to_string(), a);
        Ok(())
    }

    fn zeros(&mut self, bytes: usize) -> Result<B, String> {
        let (a, b, o) = self.g.arena_alloc(bytes as u64)?;
        let v = vec![0u8; bytes.min(16 << 20)];
        let mut at = 0;
        while at < bytes {
            let n = v.len().min(bytes - at);
            self.g.upload(b, o + at as u64, &v[..n])?;
            at += n;
        }
        Ok(B { a, b, o })
    }

    pub fn page(&mut self, bytes: usize) -> Result<(B, B), String> {
        let (a, b, o) = self.g.arena_alloc(bytes as u64)?;
        let t = self.g.arena_alloc(16)?;
        self.g.upload(t.1, t.2, &a.to_le_bytes())?;
        Ok((B { a: t.0, b: t.1, o: t.2 }, B { a, b, o }))
    }

    fn page_out(&mut self, bytes: usize) -> Result<(B, B), String> {
        let (a, b, _) = self.g.readback_buffer(bytes as u64)?;
        let t = self.g.arena_alloc(16)?;
        self.g.upload(t.1, t.2, &a.to_le_bytes())?;
        Ok((B { a: t.0, b: t.1, o: t.2 }, B { a, b, o: 0 }))
    }

    pub fn make_guest(&mut self, sp: &Spec, last: usize) -> Result<(), String> {
        let most = (0..last).map(|l| guest_bytes(&self.files, l)).max().unwrap_or(0);
        let kv = (0..last).map(|l| self.max_t * sp.layers[l].nkv * Spec::row_bytes(sp.layers[l].hd)).max().unwrap_or(0);
        let (a, b, o) = self.g.arena_alloc(most as u64)?;
        let (k, v) = (self.page(kv)?, self.page(kv)?);
        let d = &sp.delta;
        let some = (0..last).any(|l| sp.layers[l].mix == Mix::Delta);
        let (cn, sn) = ((d.conv.max(1) - 1) * (2 * d.kh * d.d + d.vh * d.d) * 4, d.vh * d.d * d.d * 4);
        let conv = if some { Some((self.zeros(cn)?, cn)) } else { None };
        let state = if some { Some((self.zeros(sn)?, sn)) } else { None };
        self.guest = Some(Guest { conv, state, area: B { a, b, o }, k, v, names: Vec::new() });
        Ok(())
    }

    fn names_of(&self, l: usize) -> Vec<String> {
        let head = format!("blk.{l}.");
        let mut names: Vec<String> = self.files.t.keys().filter(|k| k.starts_with(&head)).cloned().collect();
        names.sort();
        names
    }

    fn lay(&mut self, sp: &Spec, l: usize, base: u64, names: &[String]) -> Result<Laid, String> {
        let files = self.files.clone();
        let y = &sp.layers[l];
        let turn = if sp.pair { y.rope.map(|r| sp.ropes[r].dims) } else { None };
        let mut at = 0;
        let mut own: Vec<(usize, Vec<u8>)> = Vec::new();
        let mut list: Vec<(usize, &'static [u8])> = Vec::new();
        for name in names {
            let w = files.t[name];
            let q = name.contains(".attn_q.") || name.contains(".attn_k.");
            let qn = name.contains(".attn_q_norm.") || name.contains(".attn_k_norm.");
            let addr = base + at as u64;
            if small_one(&w, name) {
                let mut v = w.to_vec();
                if let Some(rd) = turn.filter(|_| q || qn) {
                    v = turned_vec(&v, y.hd, rd);
                }
                self.v.insert(name.clone(), addr);
                own.push((at, v.iter().flat_map(|x| x.to_le_bytes()).collect()));
                at = align(at + v.len() * 4);
                continue;
            }
            if let Some(rd) = turn.filter(|_| q) {
                own.push((at, turned(&w, w.rows / y.hd, y.hd, rd)));
            } else {
                list.push((at, w.bytes()));
            }
            let kind = self.ready_for(w.ty)?;
            let fast = w.ty == 12 && w.cols % 256 == 0;
            self.w.insert(name.clone(), Gw { own: fast.then_some(GpuWeight { kind: "mv_q4k", qs: addr, sc: 0, rows: w.rows, cols: w.cols }), kind, qs: addr, rows: w.rows, cols: w.cols });
            at = align(at + w.size() as usize);
        }
        Ok((own, list, at))
    }

    pub fn swift(&mut self) -> Result<f64, String> {
        let g = self.guest.as_ref().ok_or("no guest place")?.area;
        let n = (self.size[M] + self.size[R]) * self.batch * 4;
        let n = n.min(32 << 20) & !255;
        let from = self.g.host_buffer(n as u64)?;
        let mut best = f64::MAX;
        for _ in 0..3 {
            self.g.begin();
            for _ in 0..4 {
                self.g.copy(from.1, 0, g.b, g.o, n.min(1 << 20) as u64);
                self.g.barrier();
            }
            self.g.submit_wait()?;
            let times = ((64 << 20) / n).max(1);
            for _ in 0..times {
                self.g.copy(from.1, 0, g.b, g.o, n as u64);
                self.g.barrier();
            }
            let t = std::time::Instant::now();
            self.g.submit_wait()?;
            best = best.min(t.elapsed().as_secs_f64() / (times * n) as f64);
        }
        if let Some(h) = self.relay.held.first_mut() {
            *h = usize::MAX;
        }
        Ok(best)
    }

    pub fn open_slots(&mut self, many: usize, most: usize) -> Result<usize, String> {
        let first = self.guest.as_ref().ok_or("no guest place")?.area;
        self.relay.slots = vec![first];
        while self.relay.slots.len() < many {
            let Ok((a, b, o)) = self.g.arena_alloc(most as u64) else { break };
            self.relay.slots.push(B { a, b, o });
        }
        self.relay.held = vec![usize::MAX; self.relay.slots.len()];
        Ok(self.relay.slots.len())
    }

    pub fn enlist(&mut self, sp: &Spec, l: usize, slot: usize, host: &mut cpu::Cpu, out: bool) -> Result<(), String> {
        let word = sp.layers[l].nkv * Spec::row_bytes(sp.layers[l].hd);
        let delta = sp.layers[l].mix == Mix::Delta;
        let d = &sp.delta;
        let (cn, sn) = ((d.conv.max(1) - 1) * (2 * d.kh * d.d + d.vh * d.d) * 4, d.vh * d.d * d.d * 4);
        let bytes = self.max_t * word;
        let kv = if delta { None } else if out { Some((self.page_out(bytes)?, self.page_out(bytes)?)) } else { Some((self.page(bytes)?, self.page(bytes)?)) };
        let own = if delta { Some([self.zeros(cn)?, self.zeros(sn)?, self.zeros(cn)?, self.zeros(sn)?, self.zeros(FEW * cn / (d.conv - 1))?, self.zeros(FEW * 2 * d.vh * 4)?]) } else { None };
        let (_, buf, to) = self.g.host_buffer(guest_bytes(&self.files, l) as u64 + 256)?;
        let to = to as usize;
        if let Some((k, v)) = kv {
            let old = &mut host.kv[l];
            for (b, d) in [(k.1, &old.k), (v.1, &old.v)] {
                if !d.is_empty() {
                    self.g.upload(b.b, b.o, d)?;
                }
            }
            *old = cpu::Kv::default();
            self.kv[l] = Some((k.0, v.0));
            self.whole[l] = Some((k.1, v.1));
        }
        if let Some([c, s, c2, s2, g, b]) = own {
            for (to, from) in [(c, &mut host.conv[l]), (s, &mut host.state[l])] {
                if !from.is_empty() {
                    let bytes: Vec<u8> = from.iter().flat_map(|x| x.to_le_bytes()).collect();
                    self.g.upload(to.b, to.o, &bytes)?;
                    from.clear();
                }
            }
            (self.conv[l], self.state[l]) = (Some(c), Some(s));
            (self.other[l], self.given[l]) = (Some((c2, Some(s2))), Some((g, b)));
        }
        let names = self.names_of(l);
        let (own, list, bytes) = self.lay(sp, l, self.relay.slots[slot].a, &names)?;
        let mut jobs: Vec<(usize, &[u8])> = Vec::new();
        for (o, d) in list.iter().map(|(o, d)| (*o, *d)).chain(own.iter().map(|(o, d)| (*o, &d[..]))) {
            jobs.extend(d.chunks(1 << 20).enumerate().map(|(i, c)| (o + (i << 20), c)));
        }
        crate::pool::get().run(jobs.len(), |i| {
            let (o, d) = jobs[i];
            unsafe { std::ptr::copy_nonoverlapping(d.as_ptr(), (to + o) as *mut u8, d.len()) };
        });
        self.relay.from.insert(l, (buf, bytes, slot));
        if let Some(g) = self.guest.as_mut().filter(|g| g.names == names) {
            g.names.clear();
        }
        Ok(())
    }

    pub fn call(&mut self, layers: &[usize]) -> Result<(), String> {
        let mut any = false;
        for l in layers {
            let (from, bytes, slot) = self.relay.from[l];
            if self.relay.held[slot] == *l {
                continue;
            }
            let to = self.relay.slots[slot];
            if !any {
                self.g.barrier();
            }
            self.g.copy(from, 0, to.b, to.o, bytes as u64);
            self.relay.held[slot] = *l;
            any = true;
        }
        if any {
            self.g.barrier();
            self.g.pass_on()?;
        }
        Ok(())
    }

    pub fn invite(&mut self, sp: &Spec, l: usize, host: &cpu::Cpu) -> Result<(), String> {
        let old = &host.kv[l];
        const PIECE: usize = 8 << 20;
        let y = &sp.layers[l];
        let g = self.guest.take().ok_or("no guest place")?;
        if let Some(h) = self.relay.held.first_mut() {
            *h = usize::MAX;
        }
        for n in &g.names {
            self.w.remove(n);
            self.v.remove(n);
        }
        let names = self.names_of(l);
        let (own, list, _) = self.lay(sp, l, g.area.a, &names)?;
        let mut parts: Vec<(vk::Buffer, u64, Vec<&[u8]>)> = Vec::new();
        for (o, d) in list.iter().map(|(o, d)| (*o, *d)).chain(own.iter().map(|(o, d)| (*o, &d[..]))) {
            for (i, c) in d.chunks(PIECE).enumerate() {
                parts.push((g.area.b, g.area.o + (o + i * PIECE) as u64, vec![c]));
            }
        }
        for (i, (b, d)) in [(g.k.1, &old.k), (g.v.1, &old.v)].into_iter().enumerate() {
            let _ = i;
            for (i, c) in d.chunks(PIECE).enumerate() {
                parts.push((b.b, b.o + (i * PIECE) as u64, vec![c]));
            }
        }
        let floats = |v: &[f32], n: usize| {
            let mut b: Vec<u8> = v.iter().flat_map(|x| x.to_le_bytes()).collect();
            b.resize(n, 0);
            b
        };
        let (mut conv, mut state) = (Vec::new(), Vec::new());
        if y.mix == Mix::Delta {
            if let (Some((c, cn)), Some((s, sn))) = (g.conv, g.state) {
                conv = floats(&host.conv[l], cn);
                state = floats(&host.state[l], sn);
                parts.push((c.b, c.o, vec![&conv]));
                parts.push((s.b, s.o, vec![&state]));
                self.conv[l] = Some(c);
                self.state[l] = Some(s);
            }
        }
        self.send_all(&parts)?;
        drop((conv, state));
        self.kv[l] = Some((g.k.0, g.v.0));
        self.guest = Some(Guest { names, ..g });
        Ok(())
    }

    fn send_all(&mut self, parts: &[(vk::Buffer, u64, Vec<&[u8]>)]) -> Result<(), String> {
        self.g.flush_stage()?;
        self.g.calm()?;
        let size = |p: &(vk::Buffer, u64, Vec<&[u8]>)| p.2.iter().map(|x| x.len() + 16).sum::<usize>();
        let (mut at, mut side) = (0, 0);
        while at < parts.len() {
            let mut end = at;
            let mut sum = 0;
            while end < parts.len() && sum + size(&parts[end]) <= Gpu::half_stage() {
                sum += size(&parts[end]);
                end += 1;
            }
            if end == at {
                return Err("a piece is larger than the upload buffer".into());
            }
            self.g.stage_half(side, &parts[at..end])?;
            self.g.pass_on()?;
            side ^= 1;
            at = end;
        }
        self.g.begin();
        self.g.barrier();
        Ok(())
    }

    pub fn farewell(&mut self, sp: &Spec, l: usize, from: usize, bytes: usize, host: &mut cpu::Cpu) -> Result<(), String> {
        let room = ((self.size[M] + self.size[R]) * self.batch * 4).max(1 << 16) & !255;
        if sp.layers[l].mix == Mix::Delta {
            let g = self.guest.as_ref().ok_or("no guest place")?;
            for ((b, n), to) in [(g.conv, &mut host.conv[l]), (g.state, &mut host.state[l])].into_iter().filter_map(|(b, to)| Some((b?, to))) {
                to.clear();
                let mut at = 0;
                while at < n {
                    let m = room.min(n - at);
                    self.g.copy(b.b, b.o + at as u64, self.hout.1, 0, m as u64);
                    self.g.submit_wait()?;
                    to.extend_from_slice(unsafe { std::slice::from_raw_parts(self.hout.2 as *const f32, m / 4) });
                    at += m;
                }
            }
            self.conv[l] = None;
            self.state[l] = None;
            self.kv[l] = None;
            return Ok(());
        }
        let to = &mut host.kv[l];
        let (k, v) = {
            let g = self.guest.as_ref().ok_or("no guest place")?;
            (g.k.1, g.v.1)
        };
        for (b, d) in [(k, &mut to.k), (v, &mut to.v)] {
            let mut at = 0;
            while at < bytes {
                let n = room.min(bytes - at);
                self.g.copy(b.b, b.o + (from + at) as u64, self.hout.1, 0, n as u64);
                self.g.submit_wait()?;
                d.extend_from_slice(unsafe { std::slice::from_raw_parts(self.hout.2, n) });
                at += n;
            }
        }
        self.kv[l] = None;
        Ok(())
    }

    pub fn load_layer(&mut self, sp: &Spec, l: usize) -> Result<(), String> {
        let y = &sp.layers[l];
        let head = format!("blk.{l}.");
        let mut names: Vec<String> = self.files.t.keys().filter(|k| k.starts_with(&head) && !cpu::is_expert(k)).cloned().collect();
        names.sort();
        let turn = if sp.pair && y.mix == Mix::Attn { y.rope.map(|r| sp.ropes[r].dims) } else { None };
        for name in names {
            let w = self.files.t[&name];
            let q = name.contains(".attn_q.") || name.contains(".attn_k.");
            let qn = name.contains(".attn_q_norm.") || name.contains(".attn_k_norm.");
            if small_one(&w, &name) {
                let mut v = w.to_vec();
                if let Some(rd) = turn.filter(|_| q || qn) {
                    v = turned_vec(&v, y.hd, rd);
                }
                if y.mix == Mix::Triple && name.contains("ssm_a.") && v.iter().any(|x| *x >= 0.0) {
                    v.iter_mut().for_each(|x| *x = -x.exp());
                }
                self.put_vec(&name, &v)?;
            } else if let Some(rd) = turn.filter(|_| q) {
                let data = turned(&w, w.rows / y.hd, y.hd, rd);
                self.put(&name, &w, &data)?;
            } else if let Some(data) = halved(&w).filter(|_| name.contains(".ffn_gate_inp.")) {
                self.put(&name, &W { ty: 30, row_bytes: w.cols * 2, ..w }, &data)?;
            } else {
                self.put(&name, &w, w.bytes())?;
            }
            if self.files.mapped(&w) && w.size() > 1 << 20 {
                crate::os::release(&[w.bytes()]);
            }
        }
        let d = sp.delta.clone();
        match y.mix {
            Mix::Attn if y.from.is_some() => self.kv[l] = self.kv[y.from.unwrap()],
            Mix::Attn => {
                let word = y.nkv * Spec::kv_words(y.hd) * 4;
                let (k, v) = (self.page(self.max_t * word)?, self.page(self.max_t * word)?);
                self.kv[l] = Some((k.0, v.0));
                self.whole[l] = Some((k.1, v.1));
                self.tails.extend([(k.1, self.max_t * word, word), (v.1, self.max_t * word, word)]);
            }
            Mix::Conv => {
                let taps = self.files.t[&format!("blk.{l}.shortconv.conv.weight")].cols;
                self.conv[l] = Some(self.zeros((taps - 1).max(1) * sp.hidden * 4)?);
                self.other[l] = Some((self.zeros((taps - 1).max(1) * sp.hidden * 4)?, None));
                let given = self.zeros(FEW * sp.hidden * 4)?;
                self.given[l] = Some((given, given));
            }
            Mix::Delta => {
                let ch = 2 * d.kh * d.d + d.vh * d.d;
                self.conv[l] = Some(self.zeros((d.conv - 1) * ch * 4)?);
                self.state[l] = Some(self.zeros(d.vh * d.d * d.d * 4)?);
                self.other[l] = Some((self.zeros((d.conv - 1) * ch * 4)?, Some(self.zeros(d.vh * d.d * d.d * 4)?)));
                self.given[l] = Some((self.zeros(FEW * ch * 4)?, self.zeros(FEW * 2 * d.vh * 4)?));
            }
            Mix::Triple => {
                let ch = d.kh * (d.d + d.steps * (d.d + d.vd));
                self.conv[l] = Some(self.zeros((d.conv - 1) * ch * 4)?);
                self.state[l] = Some(self.zeros(d.kh * d.d * d.vd * 4)?);
                self.other[l] = Some((self.zeros((d.conv - 1) * ch * 4)?, Some(self.zeros(d.kh * d.d * d.vd * 4)?)));
                self.given[l] = Some((self.zeros(FEW * ch * 4)?, self.zeros(FEW * d.kh * (1 + d.steps) * 4)?));
            }
            _ => {}
        }
        Ok(())
    }

    pub fn load_head(&mut self, tied: bool) -> Result<(), String> {
        let out = if tied { "token_embd.weight" } else { "output.weight" };
        let w = self.files.t[out];
        self.put("output.weight", &w, w.bytes())?;
        for n in ["output_norm.weight", "output_norm.bias", "output.bias", "token_embd_norm.weight", "hc_head_read.weight", "per_layer_proj_norm.weight"] {
            if let Some(w) = self.files.get(n) {
                self.put_vec(n, &w.to_vec())?;
            }
        }
        if self.side.is_some() {
            let w = self.files.t["per_layer_model_proj.weight"];
            self.put("per_layer_model_proj.weight", &w, w.bytes())?;
        }
        crate::os::release(&[w.bytes()]);
        Ok(())
    }

    fn state_list(&self, sp: &Spec) -> Vec<(B, usize)> {
        let d = &sp.delta;
        let mut v = Vec::new();
        for (l, y) in sp.layers.iter().enumerate() {
            let (c, s) = match y.mix {
                Mix::Conv => ((self.files.get(&format!("blk.{l}.shortconv.conv.weight")).map(|w| w.cols).unwrap_or(1) - 1) * sp.hidden, 0),
                Mix::Delta => ((d.conv - 1) * (2 * d.kh * d.d + d.vh * d.d), d.vh * d.d * d.d),
                Mix::Triple => ((d.conv - 1) * d.kh * (d.d + d.steps * (d.d + d.vd)), d.kh * d.d * d.vd),
                _ => (0, 0),
            };
            v.extend(self.conv[l].map(|b| (b, c * 4)));
            v.extend(self.state[l].map(|b| (b, s * 4)));
        }
        v
    }

    pub fn listen(&mut self, tap: usize, n: usize) {
        let from = self.s[M];
        let Some(e) = self.ears.as_ref() else { return };
        let row = (e.h * 4) as u64;
        let place = |t: usize| ((t * e.many + tap) as u64) * row;
        let list: Vec<(vk::Buffer, u64, u64)> = match (e.at, e.far) {
            (Some((at, first)), Some((far, _))) => (0..n).filter(|t| at + t >= first).map(|t| (far, place(at + t - first), t as u64)).collect(),
            _ => (0..n).map(|t| (e.feat.b, e.feat.o + place(t), t as u64)).collect(),
        };
        self.g.barrier();
        for (to, at, t) in list {
            self.g.copy(from.b, from.o + t * row, to, at, row);
        }
        self.g.barrier();
    }

    pub fn few_of(&self, l: usize, n: usize) -> Option<(B, B)> {
        self.given[l].filter(|_| n <= FEW)
    }

    pub fn steps_on(&self, l: usize) -> bool {
        self.other[l].is_some()
    }

    pub fn can_undo(&self, sp: &Spec) -> bool {
        sp.layers.iter().enumerate().all(|(l, y)| match y.mix {
            Mix::Conv | Mix::Delta | Mix::Triple => self.conv[l].is_none() || self.other[l].is_some(),
            Mix::Attn | Mix::None => true,
            _ => false,
        })
    }

    pub fn step_on(&mut self, sp: &Spec, l: usize, n: usize, back: bool, room: usize) {
        let (Some((c, s)), Some((first, second))) = (self.other[l], self.given[l]) else { return };
        let (old, new) = if back { (c, self.conv[l].unwrap()) } else { (self.conv[l].unwrap(), c) };
        let conv = sp.layers[l].mix == Mix::Conv;
        let triple = sp.layers[l].mix == Mix::Triple;
        let d = &sp.delta;
        let (ch, cw) = if triple { (d.kh * (d.d + d.steps * (d.d + d.vd)), format!("blk.{l}.ssm_conv1d.weight")) } else if conv { (sp.hidden, format!("blk.{l}.shortconv.conv.weight")) } else { (2 * d.kh * d.d + d.vh * d.d, format!("blk.{l}.ssm_conv1d.weight")) };
        let taps = if conv { self.files.t[&cw].cols } else { d.conv };
        let few = n <= FEW;
        let x = if few { first.a } else { self.s[if conv { TURN } else if triple { U } else { Q }].a };
        let y = if conv { self.s[O].at(room * ch) } else { self.s[MIX].at(room * ch) };
        let p = Push::new().addr(self.addr(&cw)).addr(old.a).addr(x).addr(y).addr(new.a).u32(ch as u32).u32(taps as u32).u32(n as u32).u32(!conv as u32);
        self.g.dispatch("g_conv", &p, groups(n.max(taps - 1) * ch, 256));
        self.conv[l] = Some(new);
        let Some(s) = s else {
            self.other[l] = Some((old, None));
            return;
        };
        self.g.barrier();
        let (from, to) = if back { (s, self.state[l].unwrap()) } else { (self.state[l].unwrap(), s) };
        if triple {
            let heads = d.kh * (1 + d.steps);
            let p = Push::new().addr(y).u32(d.d as u32).u32(d.kh as u32).f32(1.0 / (d.d as f32).sqrt()).u32(heads as u32).u32(ch as u32);
            self.g.dispatch("l2norm_heads", &p, (n * heads) as u32);
            self.g.barrier();
            let (al, be) = if few { (second.a, second.at(FEW * d.kh)) } else { (self.s[R].a, self.s[BA].a) };
            let o = self.s[O].at(if back { room * d.kh * d.vd } else { 0 });
            let (an, dt) = (self.addr(&format!("blk.{l}.ssm_a.weight")), self.addr(&format!("blk.{l}.ssm_dt.bias")));
            let p = Push::new().addr(from.a).addr(y).addr(al).addr(be).addr(an).addr(dt).addr(o).u32(d.d as u32).u32(d.vd as u32).u32(d.kh as u32).u32(d.steps as u32).u32(n as u32).u32(ch as u32).addr(to.a);
            self.g.dispatch("g_triple", &p, (d.kh * d.vd / 32) as u32);
            self.state[l] = Some(to);
            self.other[l] = Some((old, Some(from)));
            return;
        }
        let p = Push::new().addr(y).u32(d.d as u32).u32(d.kh as u32).f32(1.0 / (d.d as f32).sqrt()).u32(2 * d.kh as u32).u32(ch as u32);
        self.g.dispatch("l2norm_heads", &p, (n * 2 * d.kh) as u32);
        self.g.barrier();
        let (an, dt) = (self.addr(&format!("blk.{l}.ssm_a")), self.addr(&format!("blk.{l}.ssm_dt.bias")));
        let ba = if few { second.a } else { self.s[BA].a };
        let o = self.s[O].at(if back { room * d.vh * d.d } else { 0 });
        let p = Push::new().addr(from.a).addr(y).addr(ba).addr(an).addr(dt).addr(o).u32(d.d as u32).u32(d.kh as u32).u32(d.vh as u32).u32(n as u32).u32(ch as u32).u32(2 * d.vh as u32).u32((d.vh * d.d) as u32).addr(to.a);
        self.g.dispatch("g_gdn", &p, (d.vh * d.d / 32) as u32);
        self.state[l] = Some(to);
        self.other[l] = Some((old, Some(from)));
    }

    pub fn undo(&mut self, sp: &Spec, good: usize) -> Result<(), String> {
        let list: Vec<usize> = (0..sp.layers.len()).filter(|l| self.conv[*l].is_some() && matches!(sp.layers[*l].mix, Mix::Conv | Mix::Delta | Mix::Triple)).collect();
        if good == 0 {
            for l in list {
                let Some((c, s)) = self.other[l] else { continue };
                self.other[l] = Some((self.conv[l].unwrap(), self.state[l]));
                self.conv[l] = Some(c);
                if s.is_some() {
                    self.state[l] = s;
                }
            }
            return Ok(());
        }
        self.packed = None;
        self.spun = None;
        self.g.begin();
        self.g.barrier();
        for some in list.chunks((self.batch / good).max(1)) {
            for (i, l) in some.iter().enumerate() {
                self.step_on(sp, *l, good, true, i * good);
            }
            self.g.barrier();
        }
        self.g.submit_wait()
    }

    pub fn line_of(&mut self, w: &Gw, x: u64, h: usize) -> Result<Vec<f32>, String> {
        let say = self.say;
        let from = self.turned("output.weight", x, h, 1);
        self.mul(w, from, say.a, 1, h, w.rows);
        self.g.barrier();
        self.g.copy(say.b, say.o, self.hout.1, 0, (w.rows * 4) as u64);
        self.ring()?;
        self.g.stage_done();
        Ok(unsafe { std::slice::from_raw_parts(self.hout.2 as *const f32, w.rows) }.to_vec())
    }

    pub fn kept(&self, sp: &Spec, pos: usize) -> Vec<(B, usize)> {
        let mut v = self.state_list(sp);
        for (l, y) in sp.layers.iter().chain(&sp.next).enumerate() {
            if let Some((k, w)) = self.whole[l] {
                let n = pos * y.nkv * Spec::row_bytes(y.hd);
                v.push((k, n));
                v.push((w, n));
            }
        }
        v
    }

    pub fn lift(&mut self, list: &[(B, usize)]) -> Result<Vec<Vec<u8>>, String> {
        let room = ((self.size[M] + self.size[R]) * self.batch * 4).max(1 << 16) & !255;
        let mut out: Vec<Vec<u8>> = list.iter().map(|x| Vec::with_capacity(x.1)).collect();
        let mut trip: Vec<(usize, usize, usize)> = Vec::new();
        let mut used = 0;
        for (i, (b, n)) in list.iter().enumerate() {
            let mut at = 0;
            while at < *n {
                if used == room {
                    self.land(&mut trip, &mut out)?;
                    used = 0;
                }
                let m = (n - at).min(room - used);
                self.g.copy(b.b, b.o + at as u64, self.hout.1, used as u64, m as u64);
                trip.push((i, used, m));
                used += m;
                at += m;
            }
        }
        self.land(&mut trip, &mut out)?;
        Ok(out)
    }

    fn land(&mut self, trip: &mut Vec<(usize, usize, usize)>, out: &mut [Vec<u8>]) -> Result<(), String> {
        if trip.is_empty() {
            return Ok(());
        }
        self.g.submit_wait()?;
        for (i, at, n) in trip.drain(..) {
            out[i].extend_from_slice(unsafe { std::slice::from_raw_parts(self.hout.2.add(at), n) });
        }
        Ok(())
    }

    pub fn lower(&mut self, list: &[(B, usize)], data: &[Vec<u8>]) -> Result<(), String> {
        for ((b, _), d) in list.iter().zip(data).filter(|(_, d)| !d.is_empty()) {
            self.g.upload(b.b, b.o, d)?;
        }
        Ok(())
    }

    pub fn clear(&mut self, sp: &Spec) -> Result<(), String> {
        for (b, n) in self.state_list(sp) {
            let v = vec![0u8; n];
            self.g.upload(b.b, b.o, &v)?;
        }
        Ok(())
    }

    pub fn new_saves(&mut self, sp: &Spec) -> Result<(), String> {
        self.saved.clear();
        self.make_saves(sp)
    }

    pub fn make_saves(&mut self, sp: &Spec) -> Result<(), String> {
        let list = self.state_list(sp);
        while !list.is_empty() && self.saved.len() < 3 {
            let mut mine = Vec::new();
            for (_, n) in &list {
                let (a, b, o) = self.g.arena_alloc(*n as u64)?;
                mine.push(B { a, b, o });
            }
            self.saved.push(Saved { pos: 0, list: mine });
        }
        Ok(())
    }

    pub fn save(&mut self, sp: &Spec, slot: usize, pos: usize) -> Result<(), String> {
        let list = self.state_list(sp);
        if self.saved.len() <= slot {
            let mut mine = Vec::new();
            for (_, n) in &list {
                let (a, b, o) = self.g.arena_alloc(*n as u64)?;
                mine.push(B { a, b, o });
            }
            self.saved.push(Saved { pos, list: mine });
        }
        let slot = slot.min(self.saved.len() - 1);
        for (i, (b, n)) in list.iter().enumerate() {
            let to = self.saved[slot].list[i];
            self.g.copy(b.b, b.o, to.b, to.o, *n as u64);
        }
        self.saved[slot].pos = pos;
        self.g.submit_wait()
    }

    pub fn load(&mut self, sp: &Spec, slot: usize) -> Result<usize, String> {
        let list = self.state_list(sp);
        let s = self.saved.get(slot).ok_or("nothing saved")?;
        let (pos, from) = (s.pos, s.list.clone());
        for ((b, n), f) in list.iter().zip(from) {
            self.g.copy(f.b, f.o, b.b, b.o, *n as u64);
        }
        self.g.submit_wait()?;
        Ok(pos)
    }

    pub fn turned(&mut self, name: &str, x: u64, cols: usize, n: usize) -> u64 {
        let Some((s, signs, to)) = &self.spin else { return x };
        if !s.names.contains(name) {
            return x;
        }
        let y = to.a;
        if self.spun == Some(x) {
            return y;
        }
        let sign = signs.iter().find(|s| s.0 == cols).expect("signs").1;
        let p = Push::new().addr(x).addr(sign).addr(y).u32(cols as u32).u32(s.block as u32).u32(s.heads.0 as u32).u32(s.heads.1 as u32).u32(s.each(name) as u32).u32((n == 1 && self.tight.is_some()) as u32);
        let [q, d, all] = self.tight.unwrap_or_default();
        let p = p.addr(q).addr(d).addr(all);
        let many = (n * cols / s.block) as u32;
        self.g.barrier();
        self.g.dispatch("g_spin", &p, many);
        self.g.barrier();
        self.spun = Some(x);
        y
    }

    pub fn sees(&mut self, hd: usize) -> bool {
        if !matches!(hd, 64 | 128 | 256 | 512) || self.pack.is_none() {
            return false;
        }
        self.g.add_forms(&[Form { name: "g_see", spv: gpu::G_SEE, kind: hd as u32, form: 0, with: vec![(0, hd as u32)] }]).is_ok()
    }

    fn at_once(&self, w: &Gw) -> u32 {
        if self.trying > 0 {
            return self.trying;
        }
        self.shape.get(&(w.kind, w.rows, w.cols, 1)).copied().unwrap_or(if w.own.is_some() && matches!(w.kind, 1 | 2) { 0 } else { 4 })
    }

    fn form_of(kind: u32, way: u32) -> Form {
        if way >= 2000 {
            let (rows, bands) = ((way - 2000) / 10, (way - 2000) % 10);
            return Form { name: "g_tile", spv: gpu::G_TILE, kind, form: way, with: vec![(0, kind), (1, bands), (2, rows), (3, 2 * rows)] };
        }
        let v = way - 1000;
        Form { name: "g_dot", spv: gpu::G_DOT, kind, form: way, with: vec![(0, kind), (1, v >> 4), (2, v & 15)] }
    }

    fn class(n: usize) -> usize {
        CLASSES.iter().copied().find(|c| *c >= n).unwrap_or(64)
    }

    fn ways_of(class: usize) -> Vec<u32> {
        match class {
            0..=2 => vec![1036],
            3..=4 => vec![1068, 1066],
            5..=8 => vec![1130],
            9..=16 => vec![2321, 2161],
            17..=32 => vec![2642],
            _ => vec![2644],
        }
    }

    fn coded(kind: u32) -> bool {
        matches!(kind, 0 | 3..=15 | 17 | 18 | 22..=29)
    }

    fn whole_numbers(&self, w: &Gw) -> bool {
        self.pack.is_some() && Card::coded(w.kind) && w.cols % 32 == 0
    }

    pub fn grow_pack(&mut self, room: usize) -> Result<(), String> {
        if self.pack.as_ref().is_some_and(|p| p.2 < room) {
            let mut slab = |floats: usize| self.g.arena_alloc((floats * 4) as u64).map(|(a, b, o)| B { a, b, o });
            self.pack = Some((slab(room / 4)?, slab(room / 8)?, room));
            self.packed = None;
        }
        Ok(())
    }

    fn time_it(&mut self, times: usize, alone: bool, one: &mut dyn FnMut(&mut Card, usize)) -> Result<f64, String> {
        let mut best = f64::MAX;
        for _ in 0..2 {
            self.g.begin();
            for i in 0..times {
                one(self, i);
                if alone {
                    self.g.barrier();
                }
            }
            let t = std::time::Instant::now();
            self.g.submit_wait()?;
            best = best.min(t.elapsed().as_secs_f64() / times as f64);
        }
        Ok(best)
    }

    pub fn measure(&mut self, all: &[Gw], x: B, y: B, room: (usize, usize), alone: bool) -> Result<(), String> {
        let w = all[0];
        let (kind, rows, cols) = (w.kind, w.rows, w.cols);
        let show = std::env::var("LMX_PROF").is_ok();
        let times = ((48 << 20) / (rows * cols / 2).max(1 << 19)).clamp(1, 32);
        let slim = matches!(kind, 3 | 11) && cols % 256 == 0 && self.slim;
        let mut told = Vec::new();
        let flat = w.own.is_some() && matches!(kind, 1 | 2);
        if (w.own.is_none() || slim || flat) && cols <= room.0 && rows <= room.1 {
            let mut best = (f64::MAX, 4);
            if flat {
                best = (self.time_it(times, alone, &mut |c, i| c.mul(&all[i % all.len()], x.a, y.a, 1, cols, rows))?, 0);
                told.push(format!("1/own {:.0}", best.0 * 1e6));
            }
            for r in [8, 4, 2, 1] {
                self.trying = r;
                let t = self.time_it(times, alone, &mut |c, i| c.mul(&all[i % all.len()], x.a, y.a, 1, cols, rows))?;
                told.push(format!("1/{r} {:.0}", t * 1e6));
                if t < best.0 * 0.98 {
                    best = (t, r);
                }
            }
            self.trying = 0;
            self.shape.insert((kind, rows, cols, 1), best.1);
        }
        let Some(pack) = self.pack.filter(|_| self.whole_numbers(&w)) else { return Ok(()) };
        for class in CLASSES {
            if class * cols > room.0.min(pack.2) || class * rows > room.1 {
                continue;
            }
            let mut best = (f64::MAX, 0);
            for way in Card::ways_of(class) {
                let t = self.time_it(times, alone, &mut |c, i| {
                    if alone || i == 0 {
                        c.packed = None;
                        c.pack_in(x.a, cols, class, cols);
                    }
                    c.go_way(&all[i % all.len()], way, 0, y.a, class, rows);
                })?;
                told.push(format!("{class}/{way} {:.0}", t * 1e6));
                if t < best.0 {
                    best = (t, way);
                }
            }
            self.shape.insert((kind, rows, cols, class), best.1);
        }
        self.packed = None;
        if show {
            crate::ipc::log("info", format!("in line kind {kind} {rows}x{cols}, us: {}", told.join(", ")));
        }
        Ok(())
    }

    fn pack_in(&mut self, x: u64, cols: usize, n: usize, x_step: usize) {
        let Some((q, s, _)) = self.pack else { return };
        if self.packed == Some((x, cols, n, self.g.steps)) {
            return;
        }
        self.g.barrier();
        let p = Push::new().addr(x).addr(q.a).addr(s.a).u32(cols as u32).u32(n as u32).u32(x_step as u32);
        self.g.dispatch("g_pack", &p, groups(n * cols / 32, 64));
        self.g.barrier();
        self.packed = Some((x, cols, n, self.g.steps));
    }

    fn go_way(&mut self, w: &Gw, way: u32, from: usize, y: u64, n: usize, y_step: usize) {
        let Some((q, s, _)) = self.pack else { return };
        let (qa, sa) = (q.a + (from * w.cols) as u64, s.a + (from * w.cols / 2) as u64);
        let p = Push::new().addr(w.qs).addr(w.own.map(|o| o.sc).unwrap_or(0)).addr(self.grid).addr(qa).addr(sa).addr(y).u32(w.cols as u32).u32(w.rows as u32).u32(n as u32).u32(y_step as u32);
        self.g.tag_shape(if way < 2000 { "dot" } else { "tile" }, w.rows, w.cols);
        if way < 2000 {
            let r = (way - 1000) & 15;
            self.g.form("g_dot", w.kind as usize, way, &p, groups(w.rows, r as usize * 64 / lanes(w.cols / 32)), 1);
        } else {
            self.g.form("g_tile", w.kind as usize, way, &p, groups(w.rows, (way as usize - 2000) / 10), groups(n, 16 * (way as usize % 10)));
        }
        if let Some(p) = self.packed.as_mut() {
            p.3 = self.g.steps;
        }
    }

    pub fn pack_all(&mut self, x: B, cols: usize, n: usize) -> bool {
        let fits = cols % 32 == 0 && self.pack.is_some_and(|p| n * cols <= p.2);
        if fits {
            self.pack_in(x.a, cols, n, cols);
        }
        fits
    }

    pub fn mul_part(&mut self, w: &Gw, x: B, first: usize, y: u64, n: usize, y_step: usize, packed: bool) {
        let mut at = 0;
        while at < n {
            let left = n - at;
            let take = if left >= 64 { left / 64 * 64 } else { left };
            let to = y + (at * y_step * 4) as u64;
            if take == 1 || !packed || !self.whole_numbers(w) {
                self.mul(w, x.at((first + at) * w.cols), to, take, w.cols, y_step);
            } else {
                let way = self.way_for(w, take);
                self.go_way(w, way, first + at, to, take, y_step);
            }
            at += take;
        }
    }

    fn way_for(&self, w: &Gw, n: usize) -> u32 {
        let class = Card::class(n);
        self.shape.get(&(w.kind, w.rows, w.cols, class)).copied().unwrap_or_else(|| *Card::ways_of(class).last().unwrap())
    }

    pub fn mul_in(&mut self, w: &Gw, x: u64, y: u64, n: usize, x_step: usize, y_step: usize) {
        if n < 2 || !self.whole_numbers(w) || self.pack.is_none_or(|p| n * w.cols > p.2) {
            return self.mul(w, x, y, n, x_step, y_step);
        }
        self.pack_in(x, w.cols, n, x_step);
        let mut at = 0;
        while at < n {
            let left = n - at;
            let take = if left >= 64 { left / 64 * 64 } else { left };
            let way = self.way_for(w, take);
            self.go_way(w, way, at, y + (at * y_step * 4) as u64, take, y_step);
            at += take;
        }
    }

    pub fn find_shapes(&mut self) -> Result<(), String> {
        let mut list: Vec<Vec<Gw>> = Vec::new();
        for w in self.w.values().filter(|w| w.rows >= 256 && w.cols >= 256) {
            match list.iter_mut().find(|x| (x[0].kind, x[0].rows, x[0].cols) == (w.kind, w.rows, w.cols)) {
                Some(x) => x.push(*w),
                None => list.push(vec![*w]),
            }
        }
        let t0 = std::time::Instant::now();
        for all in &list {
            let (rows, cols) = (all[0].rows, all[0].cols);
            let Some(from) = (0..SLOTS).filter(|i| self.size[*i] >= cols).min_by_key(|i| self.size[*i]) else { continue };
            let to = (0..SLOTS).filter(|i| self.size[*i] >= rows && *i != from).min_by_key(|i| self.size[*i]);
            let (y, most) = match to {
                Some(t) => (self.s[t], self.size[t] * self.batch),
                None => (self.say, self.most),
            };
            self.measure(all, self.s[from], y, (self.size[from] * self.batch, most), true)?;
        }
        crate::ipc::log("info", format!("in line: found the fastest way for {} matrix shapes in {:.0} ms", list.len(), t0.elapsed().as_secs_f64() * 1e3));
        Ok(())
    }

    pub fn mul(&mut self, w: &Gw, x: u64, y: u64, n: usize, x_step: usize, y_step: usize) {
        if n == 1 && matches!(w.kind, 3 | 11) && w.cols % 256 == 0 && self.slim {
            let p = Push::new().addr(w.qs).addr(x).addr(y).u32(w.cols as u32).u32(w.rows as u32);
            self.g.tag_shape(if w.kind == 3 { "q4" } else { "q5" }, w.rows, w.cols);
            let r = self.at_once(w);
            self.g.form(if w.kind == 3 { "g_q4k" } else { "g_q5k" }, 0, r, &p, groups(w.rows, r as usize), 1);
            return;
        }
        if n > 1 && self.whole_numbers(w) {
            for t in 0..n {
                self.mul(w, x + (t * x_step * 4) as u64, y + (t * y_step * 4) as u64, 1, x_step, y_step);
            }
            return;
        }
        let plain = n == 1 && matches!(w.kind, 1 | 2) && w.own.is_some() && self.at_once(w) > 0;
        if let Some(own) = w.own.filter(|_| y_step == w.rows && !plain) {
            gpu::mm(&mut self.g, &own, x, y, n, x_step);
            return;
        }
        let whole = match n {
            2 if matches!(w.kind, 3 | 11) && w.cols % 256 == 0 && self.slim => 1,
            5 | 6 => 4,
            _ => n / 64 * 64,
        };
        let rest = n - whole;
        if whole > 0 && rest > 0 {
            self.mul(w, x, y, whole, x_step, y_step);
            self.mul(w, x + (whole * x_step * 4) as u64, y + (whole * y_step * 4) as u64, rest, x_step, y_step);
            return;
        }
        let p = Push::new().addr(w.qs).addr(w.own.map(|o| o.sc).unwrap_or(0)).addr(self.grid).addr(x).addr(y).u32(w.cols as u32).u32(w.rows as u32);
        self.g.tag_shape(if n == 1 { "one" } else if n <= 4 { "few" } else { "many" }, w.rows, w.cols);
        if let (Some([q, d, all]), true) = (self.tight, n == 1 && w.kind == 29 && self.spin.as_ref().map(|s| s.2.a == x).unwrap_or(false)) {
            let p = Push::new().addr(w.qs).addr(q).addr(d).addr(all).addr(y).u32(w.cols as u32).u32(w.rows as u32);
            self.g.dispatch("g_tri8", &p, groups(w.rows, 64));
            return;
        }
        if n == 1 && w.kind == 29 {
            self.g.dispatch("g_tri", &p, groups(w.rows, 64));
            return;
        }
        if n == 1 {
            let nb = w.cols / 32;
            let wide = if nb >= 64 { 64 } else if nb >= 32 { 32 } else if nb >= 16 { 16 } else { 8 };
            let r = self.at_once(w);
            let _ = self.g.add_forms(&[Form { name: "g_vec", spv: gpu::G_VEC, kind: w.kind, form: r, with: vec![(0, w.kind), (1, r)] }]);
            self.g.form("g_vec", w.kind as usize, r, &p, groups(w.rows, r as usize * 64 / wide), 1);
            return;
        }
        let p = p.u32(n as u32).u32(x_step as u32).u32(y_step as u32);
        if n <= 4 {
            let many = (n as u32).next_power_of_two();
            let nb = w.cols / 32;
            let wide = if nb >= 64 { 64 } else if nb >= 32 { 32 } else if nb >= 16 { 16 } else { 8 };
            self.g.form("g_few", w.kind as usize, many, &p, groups(w.rows, 8 * 64 / wide), 1);
        } else {
            let bands = if n <= 16 { 1 } else if n <= 32 { 2 } else { 4 };
            self.g.form("g_mat", w.kind as usize, bands, &p, groups(w.rows, 64), groups(n, 16 * bands as usize));
        }
    }

    pub fn norm_at(&mut self, nm: &Norm, x: u64, y: u64, len: usize, eps: f32, n: usize) {
        self.spun = None;
        let w = self.v.get(&nm.w).copied();
        let b = nm.b.as_ref().and_then(|b| self.v.get(b)).copied();
        if let (Some(w), None, false, true) = (w, b, nm.center, len % 4 == 0 && len <= 4096) {
            let p = Push::new().addr(x).addr(w).addr(y).u32(len as u32).f32(eps);
            self.g.dispatch("g_rms", &p, n as u32);
        } else if let (Some(w), None, false) = (w, b, nm.center) {
            let p = Push::new().addr(x).addr(w).addr(y).u32(len as u32).u32(len as u32).f32(eps);
            self.g.dispatch("rmsnorm", &p, n as u32);
        } else {
            let p = Push::new().addr(x).addr(w.unwrap_or(x)).addr(b.unwrap_or(x)).addr(y).u32(len as u32).u32(len as u32).f32(eps).u32(nm.center as u32).u32(w.is_some() as u32).u32(b.is_some() as u32).u32(0).f32(1.0);
            self.g.dispatch("g_norm", &p, n as u32);
        }
        self.g.barrier();
    }

    pub fn ew_at(&mut self, a: u64, b: u64, y: u64, n: usize, e: &Ew, steps: [usize; 3]) {
        self.spun = None;
        let p = Push::new().addr(a).addr(b).addr(y).u32((n * e.len) as u32).u32(e.act).u32(e.how).u32(e.add as u32).f32(e.scale).f32(e.cap).u32(steps[0] as u32).u32(steps[1] as u32).u32(steps[2] as u32).u32(e.len as u32);
        self.g.dispatch("g_ew", &p, groups(n * e.len, 256));
        self.g.barrier();
    }

    pub fn feed(&mut self, floats: &[f32], at: usize) {
        unsafe { std::ptr::copy_nonoverlapping(floats.as_ptr() as *const u8, self.hin.2.add(at), floats.len() * 4) };
    }

    pub fn store(&mut self, to: B, at: usize, slot: usize, n: usize, len: usize) {
        let from = self.s[slot];
        self.g.barrier();
        self.g.copy(from.b, from.o, to.b, to.o + (at * len * 4) as u64, (n * len * 4) as u64);
        self.g.barrier();
    }

    pub fn fetch(&mut self, from: B, at: usize, slot: usize, n: usize, len: usize) {
        let to = self.s[slot];
        self.spun = None;
        self.g.barrier();
        self.g.copy(from.b, from.o + (at * len * 4) as u64, to.b, to.o, (n * len * 4) as u64);
        self.g.barrier();
    }

    pub fn turns(&self, sp: &Spec, to: *mut u8, pos: usize, n: usize) {
        let mut at = 0;
        let mut row = Vec::new();
        for r in &sp.ropes {
            let half = r.dims / 2;
            for t in 0..n {
                row.clear();
                row.resize(r.dims, 0f32);
                let place = r.place(pos + t);
                for i in 0..half {
                    let (s, c) = r.angle(&place, i).sin_cos();
                    row[i] = c as f32 * r.scale;
                    row[half + i] = s as f32 * r.scale;
                }
                unsafe { std::ptr::copy_nonoverlapping(row.as_ptr() as *const u8, to.add(at), r.dims * 4) };
                at += r.dims * 4;
            }
        }
    }

    pub fn turn_to(&mut self, sp: &Spec, from: vk::Buffer, all: usize, at: usize, n: usize) {
        self.g.begin();
        self.g.barrier();
        let mut before = 0;
        for (i, r) in sp.ropes.iter().enumerate() {
            self.g.copy(from, ((before + at * r.dims) * 4) as u64, self.rope.b, self.rope.o + (self.rope_at[i] * 4) as u64, (r.dims * n * 4) as u64);
            before += all * r.dims;
        }
        self.g.barrier();
    }

    pub fn begin(&mut self, sp: &Spec, x: &[f32], pos: usize, n: usize) {
        self.feed(x, 0);
        let mut at = x.len() * 4;
        let first = at;
        let mut row = Vec::new();
        for r in &sp.ropes {
            for t in 0..n {
                let half = r.dims / 2;
                row.clear();
                row.resize(r.dims, 0f32);
                let place = r.place(pos + t);
                for i in 0..half {
                    let (s, c) = r.angle(&place, i).sin_cos();
                    row[i] = c as f32 * r.scale;
                    row[half + i] = s as f32 * r.scale;
                }
                self.feed(&row, at);
                at += r.dims * 4;
            }
        }
        self.g.begin();
        let to = self.s[X];
        self.g.copy(self.hin.1, 0, to.b, to.o, (x.len() * 4) as u64);
        let mut from = first;
        for (i, r) in sp.ropes.iter().enumerate() {
            let len = r.dims * n * 4;
            self.g.copy(self.hin.1, from as u64, self.rope.b, self.rope.o + (self.rope_at[i] * 4) as u64, len as u64);
            from += len;
        }
        self.g.barrier();
    }

    pub fn lend(&mut self, sp: &Spec, own: &[f32], n: usize, ready: bool) {
        let Some((to, b, h)) = self.side else { return };
        unsafe { std::ptr::copy_nonoverlapping(own.as_ptr() as *const u8, h.2, own.len() * 4) };
        if ready {
            self.g.copy(h.1, 0, to.b, to.o, (own.len() * 4) as u64);
            self.g.barrier();
            return;
        }
        self.g.copy(h.1, 0, b.b, b.o, (own.len() * 4) as u64);
        let w = self.w["per_layer_model_proj.weight"];
        let x = self.s[X].a;
        self.mul_in(&w, x, to.a, n, w.cols, w.rows);
        self.g.barrier();
        let nm = Norm { w: "per_layer_proj_norm.weight".into(), b: None, center: false };
        self.norm_at(&nm, to.a, to.a, sp.side, sp.eps, n * sp.layers.len());
        self.ew_at(to.a, b.a, to.a, n, &Ew { len: w.rows, how: PLUS, scale: std::f32::consts::FRAC_1_SQRT_2, ..Default::default() }, [w.rows; 3]);
    }

    pub fn end_of(&mut self, sp: &Spec, n: usize, want: usize) {
        let h = sp.hidden;
        let x = self.s[X].at((n - want) * h * sp.streams.max(1));
        let m = self.s[M];
        let x = if sp.streams > 1 {
            super::triple::read_head(self, sp, x, want);
            m.a
        } else {
            x
        };
        let nm = Norm { w: if self.v.contains_key("output_norm.weight") { "output_norm.weight".into() } else { "token_embd_norm.weight".into() }, b: self.v.contains_key("output_norm.bias").then(|| "output_norm.bias".to_string()), center: sp.center };
        self.norm_at(&nm, x, m.a, h, sp.eps, want);
    }

    pub fn finish(&mut self, sp: &Spec, n: usize, want: usize) -> Result<Vec<f32>, String> {
        let (h, m) = (sp.hidden, self.s[M]);
        self.end_of(sp, n, want);
        let w = self.w["output.weight"];
        let say = self.say;
        let from = self.turned("output.weight", m.a, h, want);
        self.mul_in(&w, from, say.a, want, h, w.rows);
        self.g.barrier();
        if let Some(b) = self.v.get("output.bias").copied() {
            self.ew_at(say.a, b, say.a, want, &Ew { len: w.rows, how: BIAS, ..Default::default() }, [w.rows; 3]);
        }
        if sp.logit_scale != 1.0 {
            self.ew_at(say.a, say.a, say.a, want, &Ew { len: w.rows, scale: sp.logit_scale, ..Default::default() }, [w.rows; 3]);
        }
        if sp.logit_cap > 0.0 {
            self.ew_at(say.a, say.a, say.a, want, &Ew { len: w.rows, act: 9, cap: sp.logit_cap, ..Default::default() }, [w.rows; 3]);
        }
        let bytes = want * w.rows * 4;
        self.g.copy(say.b, say.o, self.hout.1, 0, bytes as u64);
        self.g.submit_wait()?;
        self.g.stage_done();
        if let Some(h) = self.hot.as_mut() {
            h.fresh();
        }
        let mut out = vec![0f32; want * w.rows];
        unsafe { std::ptr::copy_nonoverlapping(self.hout.2 as *const f32, out.as_mut_ptr(), out.len()) };
        Ok(out)
    }

    pub fn words(&mut self, x: u64, h: usize, n: usize, more: B, wide: usize, most: usize) -> Result<(Vec<f32>, Vec<f32>), String> {
        let mut w = self.w["output.weight"];
        w.rows = w.rows.min(most);
        let say = self.say;
        self.mul_in(&w, x, say.a, n, h, w.rows);
        self.g.barrier();
        let (a, b) = (n * w.rows, n * wide);
        self.g.copy(say.b, say.o, self.hout.1, 0, (a * 4) as u64);
        if b > 0 {
            self.g.copy(more.b, more.o, self.hout.1, (a * 4) as u64, (b * 4) as u64);
        }
        self.g.submit_wait()?;
        self.g.stage_done();
        let at = |from: usize, n: usize| unsafe { std::slice::from_raw_parts((self.hout.2 as *const f32).add(from), n) }.to_vec();
        Ok((at(0, a), at(a, b)))
    }

    fn ring(&mut self) -> Result<(), String> {
        if cfg!(target_os = "macos") || self.g.timing() {
            return self.g.submit_wait();
        }
        let (at, n) = (self.bell.0, self.bell.1.wrapping_add(1).max(1));
        self.bell.1 = n;
        self.g.tell(self.hout.1, at as u64, n);
        let slot = self.g.submit_flip()?;
        let t = std::time::Instant::now();
        let mut spins = 0u32;
        while unsafe { std::ptr::read_volatile(self.hout.2.add(at) as *const u32) } != n {
            std::hint::spin_loop();
            spins += 1;
            if spins % 1024 == 0 && t.elapsed().as_millis() > 20 {
                self.g.wait_slot(slot)?;
                break;
            }
        }
        std::sync::atomic::fence(std::sync::atomic::Ordering::Acquire);
        self.g.wait()
    }

    pub fn hear(&mut self, list: &[(B, usize)]) -> Result<Vec<Vec<f32>>, String> {
        let mut at = 0;
        for (b, n) in list {
            self.g.copy(b.b, b.o, self.hout.1, at as u64, (n * 4) as u64);
            at += n * 4;
        }
        let t = std::time::Instant::now();
        self.ring()?;
        if let Some(h) = self.hot.as_mut() {
            h.spent[1] += t.elapsed().as_secs_f64();
            h.since = Some(std::time::Instant::now());
        }
        self.g.stage_done();
        let mut out = Vec::new();
        let mut at = 0;
        for (_, n) in list {
            let mut v = vec![0f32; *n];
            unsafe { std::ptr::copy_nonoverlapping(self.hout.2.add(at) as *const f32, v.as_mut_ptr(), *n) };
            at += n * 4;
            out.push(v);
        }
        Ok(out)
    }

    fn addr(&self, name: &str) -> u64 {
        self.v.get(name).copied().unwrap_or_else(|| panic!("no vector {name}"))
    }
}

impl Drop for Card {
    fn drop(&mut self) {
        self.hot = None;
    }
}

impl Ops for Card {
    fn has(&self, name: &str) -> bool {
        self.w.contains_key(name) || self.v.contains_key(name)
    }

    fn mm(&mut self, w: &str, x: usize, y: usize, n: usize, wait: bool) {
        let name = w;
        let w = *self.w.get(w).unwrap_or_else(|| panic!("no weight {w}"));
        let (x, y) = (self.s[x], self.s[y]);
        let from = self.turned(name, x.a, w.cols, n);
        self.mul_in(&w, from, y.a, n, w.cols, w.rows);
        if wait {
            self.g.barrier();
        }
    }

    fn ew(&mut self, e: Ew, n: usize) {
        let (a, y) = (self.s[e.a].a, self.s[e.y].a);
        let b = if e.how == BIAS || e.how == EACH { self.addr(e.w) } else { self.s[e.b].a };
        let steps = [e.len, if e.how == 5 { 1 } else { e.len }, e.len];
        self.ew_at(a, b, y, n, &e, steps);
    }

    fn norm(&mut self, nm: &Norm, x: usize, y: usize, len: usize, eps: f32, n: usize) {
        let (x, y) = (self.s[x].a, self.s[y].a);
        self.norm_at(nm, x, y, len, eps, n);
    }

    fn attend(&mut self, sp: &Spec, l: usize, pos: usize, n: usize) {
        self.spun = None;
        let y = &sp.layers[l];
        let (nh, nkv, hd) = (y.nh, y.nkv, y.hd);
        let (q, k, v, r, gate, o) = (self.s[Q], self.s[K], self.s[VAL], self.s[TURN], self.s[GATE], self.s[O]);
        let (kc, vc) = self.kv[l].unwrap();
        let (qn, kn) = (format!("blk.{l}.attn_q_norm.weight"), format!("blk.{l}.attn_k_norm.weight"));
        let len = |s: &Self, n: &str| s.files.get(n).map(|w| w.rows * w.cols).unwrap_or(0);
        let (ql, kl) = (len(self, &qn), len(self, &kn));
        if ql > hd {
            self.norm_at(&Norm { w: qn.clone(), b: None, center: false }, q.a, q.a, nh * hd, sp.eps, n);
            if y.from.is_none() {
                self.norm_at(&Norm { w: kn.clone(), b: None, center: false }, k.a, k.a, nkv * hd, sp.eps, n);
            }
        }
        let each = ql == hd && kl == hd;
        let wide = self.files.t[&format!("blk.{l}.attn_q.weight")].rows == 2 * nh * hd;
        let rd = y.rope.map(|i| sp.ropes[i].dims).unwrap_or(0);
        let rope = self.rope.at(y.rope.map(|i| self.rope_at[i]).unwrap_or(0));
        let small = (hd % 64 == 0) as u32;
        let p = Push::new()
            .addr(q.a)
            .addr(k.a)
            .addr(v.a)
            .addr(r.a)
            .addr(gate.a)
            .addr(kc.a)
            .addr(vc.a)
            .addr(if each { self.addr(&qn) } else { q.a })
            .addr(if each { self.addr(&kn) } else { k.a })
            .addr(rope)
            .u32(pos as u32)
            .u32(nh as u32)
            .u32(if y.from.is_some() { 0 } else { nkv as u32 })
            .u32(hd as u32)
            .u32(rd as u32)
            .f32(sp.eps)
            .u32(self.max_t as u32)
            .u32(small)
            .u32(wide as u32)
            .u32(each as u32)
            .u32((sp.arch == "gemma4") as u32)
            .u32(rd as u32);
        self.g.dispatch("qk_rope", &p, (n * (nh + if y.from.is_some() { 0 } else { nkv })) as u32);
        self.g.barrier();
        let gw = format!("blk.{l}.attn_gate.weight");
        if self.w.contains_key(&gw) {
            self.mm(&gw, M, GATE, n, true);
        }
        let scale = sp.attn_scale.unwrap_or(1.0 / (hd as f32).sqrt()) * sp.qk_scale;
        let sinks = self.v.get(&format!("blk.{l}.attn_sinks.weight")).copied();
        let all = u32::MAX / 8;
        let span = if y.window > 0 { y.window.min(pos + n) } else { pos + n };
        let ns = span.div_ceil(SPLIT);
        let one = nh * (hd + 2) * ns;
        if sp.attn_cap == 0.0 && hd <= 512 && hd % 4 == 0 && n <= FEW && one <= self.part_room {
            let per = self.part_room / one;
            for at in (0..n).step_by(per) {
                let some = per.min(n - at);
                let skip = at * nh * hd;
                let p = Push::new().addr(r.at(skip)).addr(kc.a).addr(vc.a).addr(self.part.a).u32((pos + at) as u32).u32(nkv as u32).u32(hd as u32).u32((nh / nkv) as u32).f32(scale).u32(small).u32(y.window as u32).u32(nh as u32);
                let same = [4, 2, 1].into_iter().find(|h| (nh / nkv) % h == 0).unwrap_or(1);
                self.g.form("g_dec", same, 0, &p, (nh * some / same) as u32, ns as u32);
                self.g.barrier();
                let p = Push::new().addr(self.part.a).addr(gate.at(skip)).addr(o.at(skip)).addr(sinks.unwrap_or(self.part.a)).u32(hd as u32).u32(ns as u32).u32(sinks.is_some() as u32).u32(nh as u32);
                self.g.dispatch("g_comb", &p, (nh * some) as u32);
                self.g.barrier();
            }
        } else if sp.attn_cap == 0.0 && small == 1 && nh % nkv == 0 && self.sees(hd) {
            let p = Push::new().addr(r.a).addr(gate.a).addr(kc.a).addr(vc.a).addr(o.a).addr(sinks.unwrap_or(r.a)).u32(pos as u32).u32(n as u32).u32(nh as u32).u32(nkv as u32).f32(scale).u32(y.window as u32).u32(sinks.is_some() as u32).u32(0);
            self.g.form("g_see", hd, 0, &p, (nkv * (n * (nh / nkv)).div_ceil(16)) as u32, 1);
        } else {
            let p = Push::new()
                .addr(r.a)
                .addr(gate.a)
                .addr(kc.a)
                .addr(vc.a)
                .addr(r.a)
                .addr(o.a)
                .u32((pos + 1) as u32)
                .u32(nkv as u32)
                .u32(hd as u32)
                .u32((nh / nkv) as u32)
                .u32(all)
                .f32(scale)
                .u32(nh as u32)
                .u32(self.max_t as u32)
                .u32(small)
                .u32(y.window as u32)
                .addr(sinks.unwrap_or(r.a))
                .u32(sinks.is_some() as u32)
                .f32(sp.attn_cap)
                .u32(0);
            self.g.dispatch("g_attn", &p, (n * nkv * (nh / nkv).div_ceil(8)) as u32);
        }
        self.g.barrier();
    }

    fn conv(&mut self, sp: &Spec, l: usize, n: usize) {
        let h = sp.hidden;
        self.mm(&format!("blk.{l}.shortconv.in_proj.weight"), M, MIX, n, true);
        let (mix, u, o) = (self.s[MIX], if n <= FEW { self.given[l].map(|g| g.0) } else { None }.unwrap_or(self.s[TURN]), self.s[O]);
        let ew = |s: &mut Self, a: u64, b: u64, y: u64, op: u32| {
            let p = Push::new().addr(a).addr(b).addr(b).addr(y).u32((n * h) as u32).u32(op).u32(h as u32).f32(1.0);
            s.g.dispatch("ew", &p, groups(n * h, 256));
            s.g.barrier();
        };
        ew(self, mix.a, mix.a, u.a, 11);
        if self.other[l].is_some() {
            self.step_on(sp, l, n, false, 0);
            self.g.barrier();
            ew(self, mix.a, o.a, o.a, 12);
            self.mm(&format!("blk.{l}.shortconv.out_proj.weight"), O, Y, n, true);
            return;
        }
        let cw = self.addr(&format!("blk.{l}.shortconv.conv.weight"));
        let taps = self.files.t[&format!("blk.{l}.shortconv.conv.weight")].cols;
        let st = self.conv[l].unwrap();
        let p = Push::new().addr(cw).addr(st.a).addr(u.a).addr(o.a).u32(h as u32).u32(taps as u32).u32(n as u32).u32(h as u32).u32(h as u32).addr(st.a).u32(0).u32(0).u32(0).u32(0);
        self.g.dispatch("conv_silu", &p, groups(h, 256));
        self.g.barrier();
        ew(self, mix.a, o.a, o.a, 12);
        self.mm(&format!("blk.{l}.shortconv.out_proj.weight"), O, Y, n, true);
    }

    fn delta(&mut self, sp: &Spec, l: usize, n: usize) {
        if sp.layers[l].mix == Mix::Triple {
            super::triple::on_card(self, sp, l, n);
            return;
        }
        let d = &sp.delta;
        let ch = 2 * d.kh * d.d + d.vh * d.d;
        let given = self.given[l].filter(|_| n <= FEW);
        self.mm_to(&format!("blk.{l}.attn_qkv.weight"), M, given.map(|g| g.0).unwrap_or(self.s[Q]), n);
        self.mm(&format!("blk.{l}.attn_gate.weight"), M, GATE, n, false);
        self.mm_to(&format!("blk.{l}.ssm_beta_alpha.weight"), M, given.map(|g| g.1).unwrap_or(self.s[BA]), n);
        self.g.barrier();
        let (mix, ba, z, o) = (self.s[MIX], self.s[BA], self.s[GATE], self.s[O]);
        let nw = self.addr(&format!("blk.{l}.ssm_norm.weight"));
        let finish = Push::new().addr(o.a).addr(nw).addr(z.a).addr(o.a).u32(d.d as u32).f32(sp.eps).u32(d.vh as u32).u32((d.vh * d.d) as u32).u32((d.vh * d.d) as u32).u32(1);
        if self.other[l].is_some() {
            self.step_on(sp, l, n, false, 0);
            self.spun = None;
            self.g.barrier();
            self.g.dispatch("gated_norm", &finish, (n * d.vh) as u32);
            self.g.barrier();
            self.mm(&format!("blk.{l}.ssm_out.weight"), O, Y, n, true);
            return;
        }
        self.wash(l, ch, d.conv, n, Q);
        let p = Push::new().addr(mix.a).u32(d.d as u32).u32(d.kh as u32).f32(1.0 / (d.d as f32).sqrt()).u32(2 * d.kh as u32).u32(ch as u32);
        self.g.dispatch("l2norm_heads", &p, (n * 2 * d.kh) as u32);
        self.g.barrier();
        let st = self.state[l].unwrap();
        let (an, dt) = (self.addr(&format!("blk.{l}.ssm_a")), self.addr(&format!("blk.{l}.ssm_dt.bias")));
        let p = Push::new().addr(st.a).addr(mix.a).addr(ba.a).addr(an).addr(dt).addr(o.a).u32(d.d as u32).u32(d.kh as u32).u32(d.vh as u32).u32(n as u32).u32(ch as u32).u32(2 * d.vh as u32).u32((d.vh * d.d) as u32).addr(st.a).u32(0).u32(0).u32(0);
        self.spun = None;
        self.g.dispatch("gdn_step", &p, (d.vh * d.d / 32) as u32);
        self.g.barrier();
        self.g.dispatch("gated_norm", &finish, (n * d.vh) as u32);
        self.g.barrier();
        self.mm(&format!("blk.{l}.ssm_out.weight"), O, Y, n, true);
    }

    fn side(&mut self, sp: &Spec, l: usize, n: usize) {
        let Some((b, ..)) = self.side else { return };
        let (d, g) = (sp.side, self.s[G].a);
        self.ew_at(g, b.at(l * d), g, n, &Ew { len: d, act: sp.act, how: TIMES, cap: sp.cap, ..Default::default() }, [d, d * sp.layers.len(), d]);
    }

    fn moe(&mut self, sp: &Spec, l: usize, n: usize, told: bool) -> Result<(), String> {
        let h = sp.hidden;
        let gate = format!("blk.{l}.ffn_gate_inp.weight");
        if !told {
            line(self, &format!("blk.{l}.ffn_gate_inp"), M, R, sp.moe.n, n, true);
        }
        let rows = self.w[&gate].rows;
        let list = [(self.s[M], n * h), (self.s[R], n * rows)];
        let mut got = self.hear(&list)?;
        let logits = got.pop().unwrap();
        let m = got.pop().unwrap();
        let bias = self.files.get(&format!("blk.{l}.exp_probs_b.bias")).map(|w| w.to_vec()).unwrap_or_default();
        let mut picks: Vec<_> = (0..n).map(|t| route(sp, &logits[t * rows..(t + 1) * rows], &bias)).collect();
        cpu::weigh(&self.files, l, &mut picks);
        super::hot::run(self, sp, l, m, h, h, M, n, group(&picks), E, Y)
    }
}

impl Card {
    pub fn wash(&mut self, l: usize, ch: usize, taps: usize, n: usize, from: usize) {
        let cw = self.addr(&format!("blk.{l}.ssm_conv1d.weight"));
        let st = self.conv[l].unwrap();
        let (x, y) = (self.s[from], self.s[MIX]);
        let p = Push::new().addr(cw).addr(st.a).addr(x.a).addr(y.a).u32(ch as u32).u32(taps as u32).u32(n as u32).u32(ch as u32).u32(ch as u32).addr(st.a).u32(0).u32(0).u32(0).u32(1);
        self.g.dispatch("conv_silu", &p, groups(ch, 256));
        self.g.barrier();
    }

    pub fn mm_to(&mut self, name: &str, x: usize, y: B, n: usize) {
        let w = *self.w.get(name).unwrap_or_else(|| panic!("no weight {name}"));
        let from = self.turned(name, self.s[x].a, w.cols, n);
        self.mul_in(&w, from, y.a, n, w.cols, w.rows);
    }

    pub fn vector(&self, name: &str) -> u64 {
        self.addr(name)
    }
}
