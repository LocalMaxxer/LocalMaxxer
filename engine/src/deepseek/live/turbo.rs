use super::*;
use crate::deepseek::io::Mat;
use std::path::Path;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::{sync_channel, Receiver, SyncSender};

const BLOCK: usize = 5;
const HOLE: u32 = 128799;
const NE: usize = 128;
const PAST: usize = 128;
const KIND: u32 = 4;
const DEEP: f32 = 10.0;
const COMMON: usize = 49152;
const TINY: [(u64, usize); 3] = [(15 << 30, 192), (11 << 30, 96), (0, 48)];
const WISHES: [&[u8]; 2] = [include_bytes!("../lists/draft-page.bin"), include_bytes!("../lists/draft-script.bin")];
const TAB: usize = 32;
const EARLY: usize = 1;
const GATE: usize = FF * (DIM / 256 * 66);
const DOWN: usize = DIM * (FF / 256 * 66);
const SIZE: usize = 2 * GATE + DOWN;
const STEP: usize = 1 << 20;

pub(super) struct Turbo {
    pub(super) since: usize,
    pub(super) line: Vec<u32>,
    layers: Vec<Layer>,
    fc: [GpuWeight; 3],
    norm: u64,
    onorm: u64,
    taps: B,
    tq: B,
    main: B,
    kvs: B,
    at: B,
    bias: u64,
    tab: B,
    say: Host,
    sure: Vec<f32>,
    w: [Mat; 2],
    slots: Vec<(B, u64, usize)>,
    of: Vec<Option<usize>>,
    heat: Vec<f32>,
    here: Vec<bool>,
    wish: Vec<usize>,
    ask: Option<SyncSender<usize>>,
    got: Receiver<(usize, Vec<u8>)>,
    flying: bool,
    quit: Arc<AtomicBool>,
    hand: Option<std::thread::JoinHandle<()>>,
}

fn row(m: &Mat, k: usize, o: &mut [f32]) {
    for (o, b) in o.iter_mut().zip(m.row(k).chunks_exact(2)) {
        *o = f32::from_bits((b[0] as u32 | (b[1] as u32) << 8) << 16);
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn lift(b: &[u8], e: &[f32; 256]) -> f32 {
    use crate::simd::*;
    let mut s = [_mm256_setzero_ps(); 4];
    for i in 0..8 {
        for (j, s) in s.iter_mut().enumerate() {
            let k = i * 32 + j * 8;
            let v = _mm256_slli_epi32(_mm256_cvtepu16_epi32(_mm_loadu_si128(b.as_ptr().add(2 * k) as *const __m128i)), 16);
            *s = _mm256_fmadd_ps(_mm256_castsi256_ps(v), _mm256_loadu_ps(e.as_ptr().add(k)), *s);
        }
    }
    let a = _mm256_add_ps(_mm256_add_ps(s[0], s[1]), _mm256_add_ps(s[2], s[3]));
    let mut o = [0f32; 8];
    _mm256_storeu_ps(o.as_mut_ptr(), a);
    o.iter().sum()
}

fn sigmoid(x: f32) -> f32 {
    1.0 / (1.0 + (-x).exp())
}

fn name(k: usize) -> String {
    format!("blk.{}.expert.{}", k / NE, k % NE)
}

fn calmly(st: &Store, k: usize, quit: &AtomicBool) -> Vec<u8> {
    let Ok(t) = st.find(&name(k)) else { return Vec::new() };
    let (a, n, skip) = crate::deepseek::io::span(t.off, t.len as usize);
    let mut b = Aligned::new(n);
    for (i, c) in b.slice_mut()[..n].chunks_mut(STEP).enumerate() {
        while HUSH.load(Ordering::Relaxed) > 0 {
            if quit.load(Ordering::Relaxed) {
                return Vec::new();
            }
            std::thread::sleep(std::time::Duration::from_micros(100));
        }
        if st.lanes[t.file].read(0, a + (i * STEP) as u64, c).is_err() {
            return Vec::new();
        }
    }
    b.slice()[skip..skip + t.len as usize].to_vec()
}

fn wishes(kind: usize) -> Vec<usize> {
    WISHES[kind.min(1)].chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]]) as usize).collect()
}

impl Turbo {
    pub(super) fn load(g: &mut Gpu, file: &Path) -> Result<Turbo, String> {
        let st = Arc::new(Store::one(file)?);
        let mut layers = Vec::new();
        for l in 0..3 {
            layers.push(load_layer(g, &st, l, 0, file, true)?);
        }
        let mut fc = Vec::new();
        for k in 0..3 {
            fc.push(q4(g, &st, &format!("fc.{k}.weight"), file)?);
        }
        let norm = fl(g, &st, "enc.output_norm.weight")?;
        let onorm = fl(g, &st, "output_norm.weight")?;
        let mut buf = |n: usize| -> Result<B, String> {
            let (a, b) = g.buffer((n * 4) as u64)?;
            Ok(B { a, b })
        };
        let tq = buf(NG * 3 * small(DIM))?;
        let (taps, main, kvs, at, tab) = (buf(NB * 3 * DIM)?, buf(NB * DIM)?, buf(3 * NB * 512)?, buf(3 * NE * 2)?, buf(BLOCK * TAB)?);
        let bias: Vec<f32> = layers.iter().flat_map(|l| l.bias.iter().copied()).collect();
        let bias = put(g, unsafe { std::slice::from_raw_parts(bias.as_ptr() as *const u8, bias.len() * 4) })?;
        let r = g.readback_buffer(((BLOCK * DIM + 3 * 24) * 4) as u64)?;
        let say = Host { a: r.0, b: r.1, p: r.2 };
        let here: Vec<bool> = (0..3 * NE).map(|k| st.map.contains_key(&name(k))).collect();
        let order: Vec<Vec<u8>> = (0..3).map(|l| st.load(&format!("blk.{l}.order")).map(|m| m.bytes().to_vec())).collect::<Result<_, _>>()?;
        let mut slots = Vec::new();
        let mut of = vec![None; 3 * NE];
        let mut heat = vec![0f32; 3 * NE];
        let mut spots = vec![0u32; 3 * NE * 2];
        let tiny = TINY.iter().find(|t| g.size() >= t.0).map(|t| t.1).unwrap_or(48);
        let common = (0..3 * NE).filter_map(|i| order[i % 3].get(i / 3).map(|e| i % 3 * NE + *e as usize % NE));
        for (i, k) in wishes(0).into_iter().chain(common).enumerate() {
            if slots.len() == tiny {
                break;
            }
            if of[k].is_some() || !here[k] {
                continue;
            }
            let d = st.load(&name(k))?;
            if d.bytes().len() != SIZE {
                return Err("the drafter file does not match".into());
            }
            let Ok((a, b, o)) = g.arena_alloc(SIZE as u64) else { break };
            g.upload(b, o, d.bytes())?;
            spots[2 * k] = a as u32;
            spots[2 * k + 1] = (a >> 32) as u32;
            of[k] = Some(slots.len());
            heat[k] = 0.5 / (1 + i / 3) as f32;
            slots.push((B { a, b }, o, k));
        }
        g.upload(at.b, 0, unsafe { std::slice::from_raw_parts(spots.as_ptr() as *const u8, spots.len() * 4) })?;
        let sure = st.floats("conf_proj.weight")?;
        let w = [st.load("markov_w1.weight")?, st.load("markov_w2.weight")?];
        if sure.len() < DIM + 256 || w[0].rows < VOCAB || w[1].rows < COMMON {
            return Err("the drafter file does not match".into());
        }
        let (ask, rx) = sync_channel::<usize>(1);
        let (tx, got) = sync_channel(1);
        let quit = Arc::new(AtomicBool::new(false));
        let stop = quit.clone();
        let hand = std::thread::spawn(move || {
            crate::os::background_priority();
            while let Ok(k) = rx.recv() {
                if tx.send((k, calmly(&st, k, &stop))).is_err() {
                    return;
                }
            }
        });
        Ok(Turbo { since: 0, line: Vec::new(), layers, fc: [fc[0], fc[1], fc[2]], norm, onorm, taps, tq, main, kvs, at, bias, tab, say, sure, w, slots, of, heat, here, wish: Vec::new(), ask: Some(ask), got, flying: false, quit, hand: Some(hand) })
    }
}

impl Drop for Turbo {
    fn drop(&mut self) {
        self.quit.store(true, Ordering::Relaxed);
        self.ask = None;
        while self.got.recv_timeout(std::time::Duration::from_secs(2)).is_ok() {}
        if let Some(h) = self.hand.take() {
            let _ = h.join();
        }
    }
}

impl Live {
    pub fn drafts(&self) -> bool {
        self.turbo.is_some()
    }

    pub fn line(&self) -> &[u32] {
        self.turbo.as_ref().map(|t| &t.line[..]).unwrap_or(&[])
    }

    pub(super) fn tap(&mut self, l: usize, n: usize) {
        let Some(t) = &self.turbo else { return };
        let Some(k) = (l + 3 + EARLY).checked_sub(LAYERS).filter(|k| *k < 3) else { return };
        let h = self.b("h").a;
        let p = Push::new().addr(h).addr(h).addr(t.taps.a).u32(3 * DIM as u32).u32((k * DIM) as u32).u32(1);
        self.g.dispatch2("ds_blend", &p, groups(DIM, 256), n as u32);
    }

    pub(super) fn learn(&mut self, n: usize) {
        let Some(t) = &self.turbo else { return };
        let (fc, norm, taps, main, tq) = (t.fc, t.norm, t.taps.a, t.main.a, t.tq.a);
        let l: Vec<(GpuWeight, u64, u64, u64)> = t.layers.iter().enumerate().map(|(i, l)| (l.kv, l.kvn, l.win.a, t.kvs.a + (i * NB * 512 * 4) as u64)).collect();
        let (rt, pos) = (self.rope.a, self.pos);
        self.g.barrier();
        if n <= NG {
            gpu::q8(&mut self.g, taps, tq, DIM, 3 * n);
            self.g.barrier();
        }
        for k in 0..3 {
            if n <= NG {
                gpu::v4(&mut self.g, &fc[k], tq + (k * small(DIM) * 4) as u64, 3 * small(DIM), (0, 0), DIM, n, Out { at: main, step: DIM, pack: false, add: k > 0 });
            } else {
                gpu::mm_tiled(&mut self.g, &fc[k], taps + (k * DIM * 4) as u64, main, n, 3 * DIM, DIM, k > 0);
            }
            self.g.barrier();
        }
        self.rms(main, norm, n, DIM);
        self.g.barrier();
        if n <= NG {
            gpu::q8(&mut self.g, main, tq, DIM, n);
            self.g.barrier();
            l.iter().for_each(|l| self.v4(l.0, tq, l.3, n));
            self.g.barrier();
            for l in &l {
                let p = Push::new().addr(l.3).addr(l.1).addr(rt).addr(l.2).u32(512).u32(pos as u32).u32(RING as u32).u32(1);
                self.g.dispatch("at_in", &p, n as u32);
            }
            self.g.barrier();
            return;
        }
        l.iter().for_each(|l| self.mm(l.0, main, l.3, n));
        self.g.barrier();
        l.iter().for_each(|l| self.rms(l.3, l.1, n, 512));
        self.g.barrier();
        l.iter().for_each(|l| self.turn(l.3, rt, n, 512, 1, false));
        self.g.barrier();
        l.iter().for_each(|l| self.keep_row(l.3, l.2, n, 512, pos, RING, 0, true));
        self.g.barrier();
    }

    fn glimpse(&mut self, i: usize) {
        const N: usize = BLOCK;
        let t = self.turbo.as_ref().unwrap();
        let l = &t.layers[i];
        let (hc, an, fnorm, wqa, qan, wqb, wkv, kvn, woa, wob, sink) = (l.hc, l.an, l.fnorm, l.qa, l.qan, l.qb, l.kv, l.kvn, l.oa, l.ob, l.sink);
        let (door, wg, wu, wd, win) = (l.door, l.sg, l.su, l.sd, l.win.a);
        let (tab, at, bias, say) = (t.tab.a, t.at.a, t.bias, t.say.a + (N * DIM * 4) as u64);
        let nk = (self.pos - t.since).min(PAST) + N;
        let b = |k: &str| self.s[k].a;
        let (h, m, ma, mf, x, y, qr, q, kvx, sc, o, r) = (b("h"), b("m"), b("ma"), b("mf"), b("x"), b("y"), b("qr"), b("q"), b("kvx"), b("sc"), b("o"), b("r"));
        let (qx, qz, qo, qw, qm, qh, lg, po, sel) = (b("qx"), b("qz"), b("qo"), b("qw"), b("qm"), b("qh"), b("lg"), b("po"), b("sel"));
        let (rt, pos, step) = (self.rope.a, self.pos, small(DIM) as u32 / 4);
        self.sharp(mf, an, x, qx, N);
        self.hcm(hc[0].0.qs, h, m, N);
        self.g.barrier();
        self.stir(hc[0], ma, N);
        self.v4(wqa, qx, qr, N);
        self.v4(wkv, qx, kvx, N);
        self.g.barrier();
        let p = Push::new().addr(qr).addr(qan).addr(rt).addr(qz).u32(1280).u32(0).u32(1).u32(0);
        self.g.dispatch("at_in", &p, N as u32);
        let p = Push::new().addr(kvx).addr(kvn).addr(rt).addr(win).u32(512).u32(pos as u32).u32(RING as u32).u32(1);
        self.g.dispatch("at_in", &p, N as u32);
        self.g.barrier();
        self.v4(wqb, qz, q, N);
        self.g.barrier();
        let p = Push::new().addr(q).addr(rt).addr(r).u32(N as u32);
        self.g.dispatch("at_q", &p, (N * 16) as u32);
        self.g.barrier();
        self.look((win, win, sel, false), (r, sc, o), rt, sink, (nk, nk), N, (0, usize::MAX >> 40), true);
        let p = Push::new().addr(o).addr(rt).addr(qo).u32(N as u32);
        self.g.dispatch("at_fold", &p, (N * 16) as u32);
        self.g.barrier();
        gpu::v4(&mut self.g, &woa, qo, 8 * small(4096), (1024, small(4096)), 8192, N, Out { at: qw, step: 8192, pack: true, add: false });
        self.g.barrier();
        self.v4(wob, qw, y, N);
        self.g.barrier();
        self.post(ma, y, N);
        self.g.barrier();
        self.sharp(ma, fnorm, x, qx, N);
        self.hcm(hc[1].0.qs, h, m, N);
        self.g.barrier();
        self.stir(hc[1], mf, N);
        let p = Push::new().addr(door.0).addr(door.1).addr(qx).addr(lg).u32(DIM as u32).u32(NE as u32).u32(step);
        self.g.form("v8", N, 0, &p, groups(NE, 64), 1);
        let p = Push::new().addr(wg.qs).addr(wg.sc).addr(wu.qs).addr(wu.sc).addr(qx).addr(qm).u32(DIM as u32).u32(FF as u32).u32(step);
        self.g.form("v4gu", N, 0, &p, groups(FF, 64), 1);
        self.g.barrier();
        let p = Push::new().addr(lg).addr(bias).addr(at).addr(tab).addr(say).u32(i as u32).u32(GATE as u32).u32(2 * GATE as u32).u32(N as u32).u32(1);
        self.g.dispatch("ds_tiny", &p, 1);
        self.v4(wd, qm, y, N);
        self.g.barrier();
        let (pairs, pw) = (tab + 120 * 4, tab + 136 * 4);
        let p = Push::new().addr(tab).addr(pairs).addr(qx).addr(qh).addr(self.book).u32(DIM as u32).u32(FF as u32).u32(step);
        self.g.form("e_gu", N, KIND, &p, groups(FF, 64), N as u32);
        self.g.barrier();
        let p = Push::new().addr(tab).addr(pairs).addr(pw).addr(qh).addr(po).addr(self.book).u32(FF as u32).u32(DIM as u32).u32(N as u32);
        self.g.form("e_dn", N, KIND, &p, groups(DIM, 64), 1);
        self.g.barrier();
        let p = Push::new().addr(po).addr(y).u32((N * DIM) as u32);
        self.g.dispatch("ds_add", &p, groups(N * DIM, 256));
        self.g.barrier();
        self.post(mf, y, N);
        self.g.barrier();
    }

    fn refit(&mut self) -> Result<(), String> {
        let t = self.turbo.as_mut().unwrap();
        if !t.flying {
            return Ok(());
        }
        let Ok((k, d)) = t.got.try_recv() else { return Ok(()) };
        t.flying = false;
        if d.len() != SIZE || t.of[k].is_some() {
            t.heat[k] = 0.0;
            return Ok(());
        }
        let Some(s) = (0..t.slots.len()).min_by(|a, b| t.heat[t.slots[*a].2].total_cmp(&t.heat[t.slots[*b].2])) else { return Ok(()) };
        let (b, off, old) = t.slots[s];
        t.slots[s].2 = k;
        t.of[old] = None;
        t.of[k] = Some(s);
        let at = t.at.b;
        self.g.stage(b.b, off, &[&d])?;
        self.g.update_u32(at, old as u64 * 8, &[0, 0]);
        self.g.barrier();
        self.g.update_u32(at, k as u64 * 8, &[b.a as u32, (b.a >> 32) as u32]);
        self.g.barrier();
        Ok(())
    }

    pub fn crave(&mut self, kind: usize) {
        let Some(t) = &mut self.turbo else { return };
        t.wish = wishes(kind).into_iter().take(t.slots.len()).filter(|k| t.here[*k]).rev().collect();
        let top = t.heat.iter().fold(0f32, |a, b| a.max(*b));
        for (i, k) in t.wish.iter().rev().enumerate() {
            t.heat[*k] = t.heat[*k].max(top * (1.0 - 0.8 * i as f32 / t.slots.len().max(1) as f32));
        }
    }

    pub fn tune(&mut self) -> Result<(), String> {
        if self.turbo.as_ref().map(|t| t.flying || !t.wish.is_empty()).unwrap_or(false) {
            self.refit()?;
            self.beg();
        }
        Ok(())
    }

    fn beg(&mut self) {
        let Some(t) = &mut self.turbo else { return };
        while !t.flying {
            let Some(k) = t.wish.pop() else { return };
            if t.of[k].is_none() {
                t.flying = t.ask.as_ref().map(|a| a.try_send(k).is_ok()).unwrap_or(false);
                if !t.flying {
                    t.wish.push(k);
                    return;
                }
            }
        }
    }

    fn follow(&mut self) {
        self.beg();
        let t = self.turbo.as_mut().unwrap();
        t.heat.iter_mut().for_each(|h| *h *= 0.98);
        for i in 0..3 {
            for at in 0..BLOCK {
                let e = unsafe { std::ptr::read_volatile((t.say.p as *const u32).add(BLOCK * DIM + i * 24 + at * 3)) } as usize % NE;
                t.heat[i * NE + e] += 1.0 / (1 + at) as f32;
            }
        }
        if t.flying || t.slots.is_empty() {
            return;
        }
        let low = t.slots.iter().map(|s| t.heat[s.2]).fold(f32::MAX, f32::min);
        let hot = (0..3 * NE).filter(|k| t.of[*k].is_none() && t.here[*k]).max_by(|a, b| t.heat[*a].total_cmp(&t.heat[*b]));
        if let (Some(k), Some(ask)) = (hot.filter(|k| t.heat[*k] > low * 1.2 + 0.1), &t.ask) {
            t.flying = ask.try_send(k).is_ok();
        }
    }

    pub fn draft(&mut self, k: u32, bar: f32) -> Result<Vec<(u32, f32)>, String> {
        const N: usize = BLOCK;
        let Some(t) = self.turbo.as_mut() else { return Ok(Vec::new()) };
        t.line.clear();
        if self.pos < t.since + 2 || self.pos + N + 2 > self.cap {
            return Ok(Vec::new());
        }
        self.hush(true);
        self.eg.soon(&self.toks, k);
        self.refit()?;
        let mut tb = vec![0f32; N * 64];
        for t in 0..N {
            for i in 0..32 {
                let (s, c) = ((self.pos + t) as f64 * self.fr[0][i]).sin_cos();
                tb[t * 64 + i] = c as f32;
                tb[t * 64 + 32 + i] = s as f32;
            }
        }
        self.rope.put(0, &tb);
        let (a, hole) = (self.name(k)?, self.name(HOLE)?);
        for i in 0..4 * N {
            self.embd.put(i * DIM * 4, if i < 4 { &a } else { &hole });
        }
        let (h, mf, out, lo, qf) = (self.b("h"), self.b("mf"), self.b("out").a, self.b("logits"), self.b("qf").a);
        let first: Vec<u32> = (0..N * 24).map(|i| if i % 24 == 0 { 1f32.to_bits() } else { 0 }).collect();
        self.g.copy(self.embd.b, 0, h.b, 0, (N * HX * 4) as u64);
        self.g.update_u32(mf.b, 0, &first);
        self.g.barrier();
        for i in 0..3 {
            self.glimpse(i);
        }
        let (onorm, say) = self.turbo.as_ref().map(|t| (t.onorm, t.say.a)).unwrap();
        let p = Push::new().addr(h.a).addr(mf.a).addr(say).u32(DIM as u32).u32(0).u32(0);
        self.g.dispatch2("ds_blend", &p, groups(DIM, 256), N as u32);
        self.sharp(mf.a, onorm, out, qf, N);
        self.g.barrier();
        let w = self.head;
        gpu::v4(&mut self.g, &w, qf, small(DIM), (0, 0), COMMON, N, Out { at: lo.a, step: COMMON, pack: false, add: false });
        self.g.barrier();
        self.g.copy(lo.b, 0, self.lback.b, 0, (N * COMMON * 4) as u64);
        self.g.submit_wait()?;
        self.follow();
        let t = self.turbo.as_mut().unwrap();
        let lg = unsafe { std::slice::from_raw_parts(self.lback.p as *const f32, N * COMMON) };
        let raw = unsafe { std::slice::from_raw_parts(t.say.p as *const f32, N * DIM) };
        let mut e = [0f32; 256];
        let mut before = k as usize;
        let mut open = 1f32;
        let mut o = Vec::new();
        for i in 0..N {
            row(&t.w[0], before, &mut e);
            open *= sigmoid(maths::dot(&t.sure[..DIM], &raw[i * DIM..(i + 1) * DIM]) + maths::dot(&t.sure[DIM..DIM + 256], &e));
            before = best(&lg[i * COMMON..(i + 1) * COMMON], &t.w[1], &e);
            t.line.push(before as u32);
            if open < bar {
                break;
            }
            o.push((before as u32, open));
        }
        Ok(o)
    }
}

fn best(r: &[f32], w: &Mat, e: &[f32; 256]) -> usize {
    let mut peaks = [f32::MIN; COMMON / 64];
    for (m, c) in peaks.iter_mut().zip(r.chunks_exact(64)) {
        let mut a = [f32::MIN; 8];
        for v in c.chunks_exact(8) {
            (0..8).for_each(|i| a[i] = if v[i] > a[i] { v[i] } else { a[i] });
        }
        *m = a.iter().fold(f32::MIN, |a, b| a.max(*b));
    }
    let top = peaks.iter().fold(f32::MIN, |a, b| a.max(*b));
    let mut near: Vec<(usize, f32)> = (0..COMMON / 64).filter(|i| peaks[*i] > top - DEEP).flat_map(|i| (i * 64..i * 64 + 64).map(|j| (j, r[j]))).filter(|p| p.1 > top - DEEP).collect();
    if near.len() > 512 {
        near.select_nth_unstable_by(511, |a, b| b.1.total_cmp(&a.1));
        near.truncate(512);
    }
    let mut best = (f32::MIN, 0);
    for (j, v) in near {
        let s = v + unsafe { lift(w.row(j), e) };
        if s > best.0 {
            best = (s, j);
        }
    }
    best.1
}
