use super::flow::*;
use super::spec::{self, Files, Mix, Norm, Rope, Spec, W};
use crate::kernels::{self, Q8Act, Q8K};
use crate::many;
use crate::pool;
use crate::quant;
use std::collections::HashMap;
use std::sync::Arc;

pub struct Raw(pub *mut f32);
unsafe impl Send for Raw {}
unsafe impl Sync for Raw {}

impl Raw {
    pub fn put(&self, i: usize, v: f32) {
        unsafe { *self.0.add(i) = v }
    }

    pub fn part(&self, at: usize, n: usize) -> &mut [f32] {
        unsafe { std::slice::from_raw_parts_mut(self.0.add(at), n) }
    }
}

pub enum Packed {
    K(Vec<Q8K>),
    Q(Vec<Q8Act>),
    F,
}

pub fn pack(ty: u32, cols: usize, x: &[f32], step: usize, n: usize) -> Packed {
    let row = |t: usize| &x[t * step..t * step + cols];
    if kernels::k_path(ty, cols) {
        Packed::K((0..n).map(|t| kernels::quantize_k(row(t))).collect())
    } else if kernels::needs_q8(ty) {
        Packed::Q((0..n).map(|t| kernels::quantize(row(t))).collect())
    } else {
        Packed::F
    }
}

pub fn dot_row(w: &W, r: usize, p: &Packed, x: &[f32], step: usize, from: usize, out: &mut [f32], tmp: &mut Vec<f32>) {
    let row = w.row(r);
    let n = out.len();
    match p {
        Packed::K(q) => {
            let mut i = 0;
            while i < n {
                let m = (n - i).min(8);
                let refs: [&Q8K; 8] = std::array::from_fn(|k| &q[from + i + k.min(m - 1)]);
                kernels::dot_deep(w.ty, row, &refs[..m], &mut out[i..i + m]);
                i += m;
            }
        }
        Packed::Q(q) => {
            let mut i = 0;
            while i < n {
                let m = (n - i).min(8);
                let refs: [Option<&Q8Act>; 8] = std::array::from_fn(|k| Some(&q[from + i + k.min(m - 1)]));
                let xs: [&[f32]; 8] = std::array::from_fn(|k| &x[(from + i + k.min(m - 1)) * step..(from + i + k.min(m - 1)) * step + w.cols]);
                kernels::dot_rows_multi(w.ty, row, &xs[..m], &refs[..m], &mut out[i..i + m], tmp);
                i += m;
            }
        }
        Packed::F => {
            if n == 1 && matches!(w.ty, 0 | 30) {
                out[0] = kernels::dot_row(w.ty, row, &x[from * step..from * step + w.cols], None, tmp);
                return;
            }
            tmp.resize(w.cols, 0.0);
            quant::dequantize(w.ty, row, w.cols, tmp).expect("dequantize");
            for (k, o) in out.iter_mut().enumerate() {
                let at = (from + k) * step;
                *o = kernels::dot_ff(tmp, &x[at..at + w.cols]);
            }
        }
    }
}

pub fn mul(w: &W, x: &[f32], step: usize, n: usize, y: &mut [f32], ystep: usize) {
    let p = pack(w.ty, w.cols, x, step, n);
    let out = Raw(y.as_mut_ptr());
    let least = if w.fold == 0 { many::least(w.ty) } else { usize::MAX };
    if let (Packed::K(q), true) = (&p, n >= least) {
        let sums: Vec<Vec<i16>> = q.iter().map(many::halves).collect();
        let (qs, hs): (Vec<&Q8K>, Vec<&[i16]>) = q.iter().zip(&sums).map(|(q, h)| (q, &h[..])).unzip();
        let per = (w.rows / (pool::get().size() * 8)).clamp(4, 128).next_multiple_of(many::LINES);
        pool::get().run(w.rows.div_ceil(per), |k| {
            let mut o = [0f32; many::LINES * many::WORDS];
            let mut tmp = Vec::new();
            for r0 in (k * per..((k + 1) * per).min(w.rows)).step_by(many::LINES) {
                let rows = many::LINES.min(((k + 1) * per).min(w.rows) - r0);
                let part = w.part(r0, rows);
                for t0 in (0..n).step_by(many::WORDS) {
                    let m = (n - t0).min(many::WORDS);
                    if m >= least {
                        many::lines(w.ty, part.bytes(), w.row_bytes, rows, w.cols, &qs[t0..t0 + m], &hs[t0..t0 + m], &mut o);
                    } else {
                        for r in 0..rows {
                            dot_row(w, r0 + r, &p, x, step, t0, &mut o[r * m..(r + 1) * m], &mut tmp);
                        }
                    }
                    for r in 0..rows {
                        for t in 0..m {
                            out.put((t0 + t) * ystep + r0 + r, o[r * m + t]);
                        }
                    }
                }
            }
        });
        return;
    }
    let per = (w.rows / (pool::get().size() * 8)).clamp(4, 128);
    pool::get().run(w.rows.div_ceil(per), |k| {
        let mut tmp = Vec::new();
        let mut o = [0f32; 16];
        let rows = k * per..((k + 1) * per).min(w.rows);
        for t0 in (0..n).step_by(16) {
            let m = (n - t0).min(16);
            for r in rows.clone() {
                dot_row(w, r, &p, x, step, t0, &mut o[..m], &mut tmp);
                for (t, v) in o[..m].iter().enumerate() {
                    out.put((t0 + t) * ystep + r, *v);
                }
            }
        }
    });
}

fn erf(x: f32) -> f32 {
    let t = 1.0 / (1.0 + 0.327_591_1 * x.abs());
    let r = 1.0 - ((((1.061_405_4 * t - 1.453_152) * t + 1.421_413_7) * t - 0.284_496_74) * t + 0.254_829_6) * t * (-x * x).exp();
    if x < 0.0 { -r } else { r }
}

pub fn act(kind: u32, cap: f32, x: f32) -> f32 {
    match kind {
        1 => x / (1.0 + (-x).exp()),
        2 => 0.5 * x * (1.0 + (0.797_884_6 * (x + 0.044_715 * x * x * x)).tanh()),
        3 => 0.5 * x * (1.0 + erf(x * std::f32::consts::FRAC_1_SQRT_2)),
        4 => x.max(0.0),
        5 => x.max(0.0) * x.max(0.0),
        6 => {
            let r = cap * (x.max(0.0) / cap).tanh();
            r * r
        }
        7 => 1.0 / (1.0 + (-x).exp()),
        8 => x / (1.0 + (-1.702 * x).exp()),
        9 => cap * (x / cap).tanh(),
        10 => x.tanh(),
        11 => x.exp(),
        spec::LIMITED => {
            let x = x.min(cap);
            x / (1.0 + (-1.702 * x).exp())
        }
        _ => x,
    }
}

fn beside(kind: u32, cap: f32, x: f32) -> f32 {
    if kind == spec::LIMITED { x.clamp(-cap, cap) + 1.0 } else { x }
}

pub fn norm_into(x: &[f32], y: &mut [f32], w: Option<&[f32]>, b: Option<&[f32]>, center: bool, eps: f32) {
    let n = x.len() as f32;
    let mean = if center { x.iter().sum::<f32>() / n } else { 0.0 };
    let ss = if center { x.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() } else { kernels::dot_ff(x, x) };
    let r = 1.0 / (ss / n + eps).sqrt();
    for i in 0..x.len() {
        let mut v = (x[i] - mean) * r;
        if let Some(w) = w {
            v *= w[i];
        }
        if let Some(b) = b {
            v += b[i];
        }
        y[i] = v;
    }
}

pub fn turn(x: &mut [f32], rope: &Rope, pos: usize, pair: bool) {
    let half = rope.dims / 2;
    let place = rope.place(pos);
    for i in 0..half {
        let (sn, cs) = rope.angle(&place, i).sin_cos();
        let (sn, cs) = (sn as f32 * rope.scale, cs as f32 * rope.scale);
        let (a, b) = if pair { (2 * i, 2 * i + 1) } else { (i, i + half) };
        let (x1, x2) = (x[a], x[b]);
        x[a] = x1 * cs - x2 * sn;
        x[b] = x2 * cs + x1 * sn;
    }
}

#[derive(Default, Clone)]
pub struct Kv {
    pub k: Vec<u8>,
    pub v: Vec<u8>,
}

pub fn half(v: f32) -> u16 {
    let b = v.to_bits();
    let (s, e, m) = ((b >> 16) & 0x8000, ((b >> 23) & 255) as i32 - 112, b & 0x7F_FFFF);
    if e >= 31 {
        return (s | 0x7BFF) as u16;
    }
    if e <= 0 {
        if e < -10 {
            return s as u16;
        }
        let m = m | 0x80_0000;
        let sh = (14 - e) as u32;
        return (s | ((m + (1 << (sh - 1))) >> sh)) as u16;
    }
    let r = ((e as u32) << 10 | m >> 13) + ((m >> 12) & 1);
    (s | r) as u16
}

fn row_out(x: &[f32], to: &mut Vec<u8>) {
    let hd = x.len();
    if hd % 64 != 0 {
        to.extend(x.iter().flat_map(|v| half(*v).to_le_bytes()));
        return;
    }
    let mut sc = [0u16; 16];
    for (b, blk) in x.chunks(32).enumerate() {
        let m = blk.iter().fold(0f32, |m, v| m.max(v.abs())) / 127.0;
        let inv = if m > 0.0 { 1.0 / m } else { 0.0 };
        sc[b] = half(m);
        to.extend(blk.iter().map(|v| (v * inv).round() as i8 as u8));
    }
    to.extend(sc[..hd / 32].iter().flat_map(|v| v.to_le_bytes()));
}

fn sides(row: &[u8], hd: usize) -> (&[i8], &[u8]) {
    let (q, s) = row.split_at(hd);
    (unsafe { std::slice::from_raw_parts(q.as_ptr() as *const i8, hd) }, s)
}

fn row_dot(q: &[f32], row: &[u8]) -> f32 {
    if kernels::ready() && q.len() % 64 == 0 { unsafe { row_dot_wide(q, row) } } else { row_dot_plain(q, row) }
}

fn row_add(p: f32, row: &[u8], o: &mut [f32]) {
    if kernels::ready() && o.len() % 64 == 0 { unsafe { row_add_wide(p, row, o) } } else { row_add_plain(p, row, o) }
}

#[cfg(not(target_arch = "x86_64"))]
unsafe fn row_dot_wide(q: &[f32], row: &[u8]) -> f32 {
    row_dot_plain(q, row)
}

#[cfg(not(target_arch = "x86_64"))]
unsafe fn row_add_wide(p: f32, row: &[u8], o: &mut [f32]) {
    row_add_plain(p, row, o)
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,fma,f16c")]
unsafe fn row_dot_wide(q: &[f32], row: &[u8]) -> f32 {
    use std::arch::x86_64::*;
    let hd = q.len();
    assert!(row.len() >= hd + hd / 16);
    let (qp, kp, sp) = (q.as_ptr(), row.as_ptr(), row.as_ptr().add(hd));
    let mut all = _mm256_setzero_ps();
    for b in 0..hd / 32 {
        let s = _mm256_broadcastss_ps(_mm_cvtph_ps(_mm_cvtsi32_si128(std::ptr::read_unaligned(sp.add(2 * b) as *const u16) as i32)));
        let part = |i: usize| _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(kp.add(32 * b + 8 * i) as *const __m128i)));
        let two = _mm256_fmadd_ps(_mm256_loadu_ps(qp.add(32 * b + 8)), part(1), _mm256_mul_ps(_mm256_loadu_ps(qp.add(32 * b)), part(0)));
        let four = _mm256_fmadd_ps(_mm256_loadu_ps(qp.add(32 * b + 24)), part(3), _mm256_mul_ps(_mm256_loadu_ps(qp.add(32 * b + 16)), part(2)));
        all = _mm256_fmadd_ps(s, _mm256_add_ps(two, four), all);
    }
    let x = _mm_add_ps(_mm256_castps256_ps128(all), _mm256_extractf128_ps(all, 1));
    let x = _mm_add_ps(x, _mm_movehl_ps(x, x));
    _mm_cvtss_f32(_mm_add_ss(x, _mm_shuffle_ps(x, x, 1)))
}

#[cfg(target_arch = "x86_64")]
#[target_feature(enable = "avx2,fma,f16c")]
unsafe fn row_add_wide(p: f32, row: &[u8], o: &mut [f32]) {
    use std::arch::x86_64::*;
    let hd = o.len();
    assert!(row.len() >= hd + hd / 16);
    let (op, vp, sp) = (o.as_mut_ptr(), row.as_ptr(), row.as_ptr().add(hd));
    let p = _mm256_set1_ps(p);
    for b in 0..hd / 32 {
        let s = _mm256_mul_ps(p, _mm256_broadcastss_ps(_mm_cvtph_ps(_mm_cvtsi32_si128(std::ptr::read_unaligned(sp.add(2 * b) as *const u16) as i32))));
        for i in 0..4 {
            let v = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(vp.add(32 * b + 8 * i) as *const __m128i)));
            let at = op.add(32 * b + 8 * i);
            _mm256_storeu_ps(at, _mm256_fmadd_ps(s, v, _mm256_loadu_ps(at)));
        }
    }
}

#[inline(always)]
fn row_dot_plain(q: &[f32], row: &[u8]) -> f32 {
    let hd = q.len();
    if hd % 64 != 0 {
        return q.iter().zip(row.chunks_exact(2)).map(|(a, b)| a * quant::f16_to_f32(u16::from_le_bytes([b[0], b[1]]))).sum();
    }
    let (k, s) = sides(row, hd);
    let mut t = 0.0;
    for b in 0..hd / 32 {
        t += quant::f16_to_f32(u16::from_le_bytes([s[2 * b], s[2 * b + 1]])) * dot_small(&q[b * 32..b * 32 + 32], &k[b * 32..b * 32 + 32]);
    }
    t
}

#[inline(always)]
fn row_add_plain(p: f32, row: &[u8], o: &mut [f32]) {
    let hd = o.len();
    if hd % 64 != 0 {
        o.iter_mut().zip(row.chunks_exact(2)).for_each(|(a, b)| *a += p * quant::f16_to_f32(u16::from_le_bytes([b[0], b[1]])));
        return;
    }
    let (v, s) = sides(row, hd);
    for b in 0..hd / 32 {
        add_small(p * quant::f16_to_f32(u16::from_le_bytes([s[2 * b], s[2 * b + 1]])), &v[b * 32..b * 32 + 32], &mut o[b * 32..b * 32 + 32]);
    }
}

fn halves(x: &mut [f32], rd: usize) {
    let src: [f32; 512] = std::array::from_fn(|i| if i < rd { x[i] } else { 0.0 });
    for i in 0..rd / 2 {
        x[i] = src[2 * i];
        x[i + rd / 2] = src[2 * i + 1];
    }
}

#[inline(always)]
fn dot_small(q: &[f32], k: &[i8]) -> f32 {
    let mut acc = [0f32; 16];
    let n = q.len() / 16;
    for i in 0..n {
        let (a, b) = (&q[i * 16..i * 16 + 16], &k[i * 16..i * 16 + 16]);
        for j in 0..16 {
            acc[j] += a[j] * b[j] as f32;
        }
    }
    let mut s: f32 = acc.iter().sum();
    for i in n * 16..q.len() {
        s += q[i] * k[i] as f32;
    }
    s
}

#[inline(always)]
fn add_small(p: f32, v: &[i8], o: &mut [f32]) {
    for (o, v) in o.iter_mut().zip(v) {
        *o += p * *v as f32;
    }
}

pub struct Cpu {
    pub files: Arc<Files>,
    pub s: Vec<Vec<f32>>,
    pub kv: Vec<Kv>,
    pub conv: Vec<Vec<f32>>,
    pub state: Vec<Vec<f32>>,
    small: std::collections::HashMap<String, Arc<Vec<f32>>>,
    pub from_disk: bool,
    pub side: Vec<f32>,
    spin: Option<Arc<spec::Spin>>,
    saved: Vec<(Vec<Vec<f32>>, Vec<Vec<f32>>)>,
    was: Vec<Was>,
    pub undoes: bool,
    pub ears: Vec<usize>,
    pub heard: Vec<(usize, Vec<f32>)>,
}

#[derive(Clone, Default)]
struct Was {
    conv: Vec<f32>,
    state: Vec<f32>,
    given: Vec<f32>,
    mix: Vec<f32>,
    ba: Vec<f32>,
}

fn refill(to: &mut Vec<f32>, from: &[f32]) {
    to.clear();
    to.extend_from_slice(from);
}

struct Beat {
    beta: f32,
    decay: f32,
}

fn beat(b: &[f32], h: usize, vh: usize, an: f32, dt: f32) -> Beat {
    let x = b[vh + h] + dt;
    let soft = if x > 20.0 { x } else { (1.0 + x.exp()).ln() };
    Beat { beta: 1.0 / (1.0 + (-b[h]).exp()), decay: (an * soft).exp() }
}

fn turn_state(sm: &mut [f32], k: &[f32], v: &[f32], b: &Beat) -> Vec<f32> {
    let d = k.len();
    let mut kv = vec![0f32; d];
    for i in 0..d {
        let row = &mut sm[i * d..(i + 1) * d];
        row.iter_mut().for_each(|v| *v *= b.decay);
        kernels::axpy(k[i], row, &mut kv);
    }
    for (a, v) in kv.iter_mut().zip(v) {
        *a = b.beta * (v - *a);
    }
    kv
}

impl Cpu {
    pub fn new(files: Arc<Files>, sp: &Spec, batch: usize) -> Cpu {
        let s = sizes(sp, &files).iter().map(|v| vec![0f32; v * batch]).collect();
        let n = sp.layers.len() + sp.next.is_some() as usize;
        Cpu { files, s, kv: (0..n).map(|_| Kv::default()).collect(), conv: vec![Vec::new(); n], state: vec![Vec::new(); n], small: Default::default(), from_disk: false, side: Vec::new(), spin: sp.spin.clone(), saved: Vec::new(), was: vec![Was::default(); n], undoes: false, ears: Vec::new(), heard: Vec::new() }
    }

    pub fn reset(&mut self) {
        self.kv.iter_mut().for_each(|k| *k = Kv::default());
        self.conv.iter_mut().for_each(|c| c.clear());
        self.state.iter_mut().for_each(|c| c.clear());
    }

    pub fn back_to(&mut self, sp: &Spec, pos: usize) {
        for (kv, y) in self.kv.iter_mut().zip(sp.layers.iter().chain(&sp.next)) {
            let n = pos * y.nkv * Spec::row_bytes(y.hd);
            kv.k.truncate(n);
            kv.v.truncate(n);
        }
    }

    fn vec(&mut self, name: &str) -> Arc<Vec<f32>> {
        if let Some(v) = self.small.get(name) {
            return Arc::clone(v);
        }
        let v = Arc::new(self.files.get(name).map(|w| w.to_vec()).unwrap_or_default());
        self.small.insert(name.to_string(), Arc::clone(&v));
        v
    }
}

impl Ops for Cpu {
    fn has(&self, name: &str) -> bool {
        self.files.t.contains_key(name)
    }

    fn mm(&mut self, w: &str, x: usize, y: usize, n: usize, _wait: bool) {
        let turn = self.spin.clone().filter(|s| s.names.contains(w));
        let name = w;
        let w = self.files.t[w];
        if let Some(s) = turn {
            let mut src = self.s[x][..n * w.cols].to_vec();
            src.chunks_mut(w.cols).for_each(|r| s.turn(r, name));
            let mut out = std::mem::take(&mut self.s[y]);
            mul(&w, &src, w.cols, n, &mut out, w.rows);
            self.s[y] = out;
            return;
        }
        let mut out = std::mem::take(&mut self.s[y]);
        if x == y {
            let src = out.clone();
            mul(&w, &src, w.cols, n, &mut out, w.rows);
        } else {
            mul(&w, &self.s[x], w.cols, n, &mut out, w.rows);
        }
        self.s[y] = out;
    }

    fn ew(&mut self, e: Ew, n: usize) {
        let w = if e.how == BIAS || e.how == EACH { self.vec(e.w) } else { Arc::default() };
        let a_step = e.len;
        let out = Raw(self.s[e.y].as_mut_ptr());
        let (a, b) = (Raw(self.s[e.a].as_mut_ptr()), Raw(self.s[e.b].as_mut_ptr()));
        pool::get().run(n, |t| {
            let (o, a) = (out.part(t * e.len, e.len), a.part(t * a_step, e.len));
            let one = if e.how == 5 { b.part(t, 1)[0] } else { 1.0 };
            let b = b.part(if e.how == 5 { 0 } else { t * e.len }, if matches!(e.how, TIMES | PLUS) { e.len } else { 0 });
            for i in 0..e.len {
                let mut v = act(e.act, e.cap, a[i]);
                match e.how {
                    TIMES => v *= beside(e.act, e.cap, b[i]),
                    PLUS => v += b[i],
                    BIAS => v += w[i],
                    EACH => v *= w[i],
                    5 => v *= one,
                    _ => {}
                }
                v *= e.scale;
                o[i] = if e.add { o[i] + v } else { v };
            }
        });
    }

    fn norm(&mut self, nm: &Norm, x: usize, y: usize, len: usize, eps: f32, n: usize) {
        let w = if nm.w.is_empty() { Arc::new(vec![1.0; len]) } else { self.vec(&nm.w) };
        let b = nm.b.as_ref().map(|b| self.vec(b));
        let center = nm.center;
        let (x, y) = (Raw(self.s[x].as_mut_ptr()), Raw(self.s[y].as_mut_ptr()));
        pool::get().run(n, |t| {
            let src = x.part(t * len, len).to_vec();
            norm_into(&src, y.part(t * len, len), Some(&w), b.as_ref().map(|b| &b[..]), center, eps);
        });
    }

    fn attend(&mut self, sp: &Spec, l: usize, pos: usize, n: usize) {
        let y = &sp.layers[l];
        let (nh, nkv, hd) = (y.nh, y.nkv, y.hd);
        let (qn, kn) = (format!("blk.{l}.attn_q_norm.weight"), format!("blk.{l}.attn_k_norm.weight"));
        let (qn, kn) = (self.has(&qn).then(|| self.vec(&qn)), self.has(&kn).then(|| self.vec(&kn)));
        let sinks = format!("blk.{l}.attn_sinks.weight");
        let sinks = self.has(&sinks).then(|| self.vec(&sinks));
        let doubled = self.files.t[&format!("blk.{l}.attn_q.weight")].rows == 2 * nh * hd;
        let gate = format!("blk.{l}.attn_gate.weight");
        let gated = self.has(&gate);
        if gated {
            self.mm(&gate, M, GATE, n, true);
        }
        let qstep = if doubled { 2 * hd } else { hd };
        let (q, k, v, r, g, o) = (Raw(self.s[Q].as_mut_ptr()), Raw(self.s[K].as_mut_ptr()), Raw(self.s[VAL].as_mut_ptr()), Raw(self.s[TURN].as_mut_ptr()), Raw(self.s[GATE].as_mut_ptr()), Raw(self.s[O].as_mut_ptr()));
        let rope = y.rope.map(|i| &sp.ropes[i]);
        let fix = |x: &mut [f32], w: &Option<Arc<Vec<f32>>>| {
            if let Some(w) = w {
                if w.len() == x.len() {
                    let src = x.to_vec();
                    norm_into(&src, x, Some(w), None, false, sp.eps);
                }
            }
        };
        pool::get().run(n, |t| {
            if let Some(w) = qn.as_ref().filter(|w| w.len() == nh * hd && nh > 1) {
                let x = q.part(t * nh * hd, nh * hd);
                let src = x.to_vec();
                norm_into(&src, x, Some(w), None, false, sp.eps);
            }
            if let Some(w) = kn.as_ref().filter(|w| w.len() == nkv * hd && nkv > 1) {
                let x = k.part(t * nkv * hd, nkv * hd);
                let src = x.to_vec();
                norm_into(&src, x, Some(w), None, false, sp.eps);
            }
            for h in 0..nh {
                let to = r.part((t * nh + h) * hd, hd);
                let src = q.part(t * nh * qstep + h * qstep, qstep);
                to.copy_from_slice(&src[..hd]);
                fix(to, &qn);
                if let Some(p) = rope {
                    if sp.pair {
                        halves(to, p.dims);
                    }
                    turn(to, p, pos + t, false);
                }
                if sp.qk_scale != 1.0 {
                    to.iter_mut().for_each(|v| *v *= sp.qk_scale);
                }
                if doubled {
                    g.part((t * nh + h) * hd, hd).copy_from_slice(&src[hd..]);
                }
            }
            for h in 0..if y.from.is_some() { 0 } else { nkv } {
                let x = k.part((t * nkv + h) * hd, hd);
                fix(x, &kn);
                if sp.arch == "gemma4" {
                    let x = v.part((t * nkv + h) * hd, hd);
                    let r = 1.0 / (kernels::dot_ff(x, x) / hd as f32 + sp.eps).sqrt();
                    x.iter_mut().for_each(|v| *v *= r);
                }
                if let Some(p) = rope {
                    if sp.pair {
                        halves(x, p.dims);
                    }
                    turn(x, p, pos + t, false);
                }
            }
        });
        let kv = &mut self.kv[l];
        for i in 0..if y.from.is_some() { 0 } else { n * nkv } {
            row_out(k.part(i * hd, hd), &mut kv.k);
            row_out(v.part(i * hd, hd), &mut kv.v);
        }
        let kv = &self.kv[y.from.unwrap_or(l)];
        let rb = Spec::row_bytes(hd);
        let scale = sp.attn_scale.unwrap_or(1.0 / (hd as f32).sqrt());
        let group = nh / nkv;
        pool::get().run(n * nh, |i| {
            let (t, h) = (i / nh, i % nh);
            let last = pos + t;
            let from = if y.window > 0 { (last + 1).saturating_sub(y.window) } else { 0 };
            let qh = r.part(i * hd, hd);
            let kh = h / group;
            let mut sc: Vec<f32> = (from..=last)
                .map(|p| {
                    let at = p * nkv + kh;
                    let s = row_dot(qh, &kv.k[at * rb..(at + 1) * rb]) * scale;
                    if sp.attn_cap > 0.0 { sp.attn_cap * (s / sp.attn_cap).tanh() } else { s }
                })
                .collect();
            let sink = sinks.as_ref().map(|s| s[h]);
            let top = sc.iter().fold(sink.unwrap_or(f32::NEG_INFINITY), |a, b| a.max(*b));
            let mut sum = sink.map(|s| (s - top).exp()).unwrap_or(0.0);
            for s in sc.iter_mut() {
                *s = (*s - top).exp();
                sum += *s;
            }
            let out = o.part(i * hd, hd);
            out.fill(0.0);
            for (j, p) in sc.iter().enumerate() {
                let p = p / sum;
                if p > 1e-9 {
                    let at = (from + j) * nkv + kh;
                    row_add(p, &kv.v[at * rb..(at + 1) * rb], out);
                }
            }
            if gated || doubled {
                for (o, g) in out.iter_mut().zip(g.part(i * hd, hd).iter()) {
                    *o *= 1.0 / (1.0 + (-g).exp());
                }
            }
        });
    }

    fn conv(&mut self, sp: &Spec, l: usize, n: usize) {
        let h = sp.hidden;
        self.mm(&format!("blk.{l}.shortconv.in_proj.weight"), M, MIX, n, true);
        let cw = self.vec(&format!("blk.{l}.shortconv.conv.weight"));
        let taps = cw.len() / h;
        let mut st = std::mem::take(&mut self.conv[l]);
        st.resize((taps - 1) * h, 0.0);
        let keep = self.undoes && n <= super::vk::FEW;
        if keep {
            refill(&mut self.was[l].conv, &st);
            self.was[l].given.clear();
            for b in self.s[MIX][..n * 3 * h].chunks(3 * h) {
                self.was[l].given.extend((0..h).map(|c| b[c] * b[2 * h + c]));
            }
        }
        let (mix, o) = (Raw(self.s[MIX].as_mut_ptr()), Raw(self.s[O].as_mut_ptr()));
        for t in 0..n {
            let b = mix.part(t * 3 * h, 3 * h);
            let out = o.part(t * h, h);
            for c in 0..h {
                let x = b[c] * b[2 * h + c];
                let mut acc = cw[c * taps + taps - 1] * x;
                for j in 0..taps - 1 {
                    acc += cw[c * taps + j] * st[j * h + c];
                }
                for j in 0..taps.saturating_sub(2) {
                    st[j * h + c] = st[(j + 1) * h + c];
                }
                if taps > 1 {
                    st[(taps - 2) * h + c] = x;
                }
                out[c] = b[h + c] * acc;
            }
        }
        self.conv[l] = st;
        self.mm(&format!("blk.{l}.shortconv.out_proj.weight"), O, Y, n, true);
    }

    fn delta(&mut self, sp: &Spec, l: usize, n: usize) {
        if sp.layers[l].mix == Mix::Triple {
            super::triple::on_cpu(self, sp, l, n);
            return;
        }
        let c = &sp.delta;
        let (d, qk) = (c.d, c.kh * c.d);
        let ch = 2 * qk + c.vh * d;
        self.mm(&format!("blk.{l}.attn_qkv.weight"), M, Q, n, true);
        self.mm(&format!("blk.{l}.attn_gate.weight"), M, GATE, n, true);
        self.mm(&format!("blk.{l}.ssm_beta_alpha.weight"), M, BA, n, true);
        let keep = self.undoes && n <= super::vk::FEW;
        if keep {
            self.conv[l].resize((c.conv - 1) * ch, 0.0);
            self.state[l].resize(c.vh * d * d, 0.0);
            let was = &mut self.was[l];
            refill(&mut was.conv, &self.conv[l]);
            refill(&mut was.state, &self.state[l]);
            refill(&mut was.given, &self.s[Q][..n * ch]);
            refill(&mut was.ba, &self.s[BA][..n * 2 * c.vh]);
        }
        self.wash(l, ch, n, Q);
        let an = self.vec(&format!("blk.{l}.ssm_a"));
        let dt = self.vec(&format!("blk.{l}.ssm_dt.bias"));
        let nw = self.vec(&format!("blk.{l}.ssm_norm.weight"));
        let mut st = std::mem::take(&mut self.state[l]);
        st.resize(c.vh * d * d, 0.0);
        let state = Raw(st.as_mut_ptr());
        let (mix, ba, z, o) = (Raw(self.s[MIX].as_mut_ptr()), Raw(self.s[BA].as_mut_ptr()), Raw(self.s[GATE].as_mut_ptr()), Raw(self.s[O].as_mut_ptr()));
        pool::get().run(n * 2 * c.kh, |i| {
            let (t, h) = (i / (2 * c.kh), i % (2 * c.kh));
            let x = mix.part(t * ch + h * d, d);
            let r = 1.0 / (kernels::dot_ff(x, x) + 1e-6).sqrt() * if h < c.kh { 1.0 / (d as f32).sqrt() } else { 1.0 };
            x.iter_mut().for_each(|v| *v *= r);
        });
        if keep {
            refill(&mut self.was[l].mix, &self.s[MIX][..n * ch]);
        }
        pool::get().run(c.vh, |h| {
            let kh = h % c.kh;
            let sm = state.part(h * d * d, d * d);
            for t in 0..n {
                let m = mix.part(t * ch, ch);
                let (q, k, v) = (&m[kh * d..(kh + 1) * d], &m[qk + kh * d..qk + (kh + 1) * d], &m[2 * qk + h * d..2 * qk + (h + 1) * d]);
                let kv = turn_state(sm, k, v, &beat(ba.part(t * 2 * c.vh, 2 * c.vh), h, c.vh, an[h], dt[h]));
                let out = o.part((t * c.vh + h) * d, d);
                out.fill(0.0);
                for i in 0..d {
                    let row = &mut sm[i * d..(i + 1) * d];
                    kernels::axpy(k[i], &kv, row);
                    kernels::axpy(q[i], row, out);
                }
                let r = 1.0 / (kernels::dot_ff(out, out) / d as f32 + sp.eps).sqrt();
                let z = z.part((t * c.vh + h) * d, d);
                for j in 0..d {
                    out[j] *= nw[j % nw.len()] * r * act(spec::SILU, 0.0, z[j]);
                }
            }
        });
        self.state[l] = st;
        self.mm(&format!("blk.{l}.ssm_out.weight"), O, Y, n, true);
    }

    fn side(&mut self, sp: &Spec, l: usize, n: usize) {
        let (d, all) = (sp.side, sp.side * sp.layers.len());
        for t in 0..n {
            for i in 0..d {
                self.s[G][t * d + i] = act(sp.act, sp.cap, self.s[G][t * d + i]) * self.side[t * all + l * d + i];
            }
        }
    }

    fn moe(&mut self, sp: &Spec, l: usize, n: usize, told: bool) -> Result<(), String> {
        let gate = format!("blk.{l}.ffn_gate_inp.weight");
        if !told {
            line(self, &format!("blk.{l}.ffn_gate_inp"), M, R, sp.moe.n, n, true);
        }
        let bias = self.vec(&format!("blk.{l}.exp_probs_b.bias"));
        let rows = self.files.t[&gate].rows;
        let mut picks: Vec<(Vec<usize>, Vec<f32>)> = (0..n).map(|t| route(sp, &self.s[R][t * rows..(t + 1) * rows], &bias)).collect();
        weigh(&self.files, l, &mut picks);
        let h = sp.hidden;
        let out = experts(&self.files, sp, l, &self.s[M], h, n, &group(&picks), self.from_disk, None);
        self.s[Y][..n * h].copy_from_slice(&out);
        Ok(())
    }
}

impl Cpu {
    pub fn wash(&mut self, l: usize, ch: usize, n: usize, from: usize) {
        let cw = self.vec(&format!("blk.{l}.ssm_conv1d.weight"));
        let taps = cw.len() / ch;
        let mut st = std::mem::take(&mut self.conv[l]);
        st.resize((taps - 1) * ch, 0.0);
        let (inp, mix) = (Raw(self.s[from].as_mut_ptr()), Raw(self.s[MIX].as_mut_ptr()));
        let hist = Raw(st.as_mut_ptr());
        let per = 512;
        pool::get().run(ch.div_ceil(per), |k| {
            for c in k * per..((k + 1) * per).min(ch) {
                for t in 0..n {
                    let x = inp.part(t * ch + c, 1)[0];
                    let mut acc = cw[c * taps + taps - 1] * x;
                    for j in 0..taps - 1 {
                        acc += cw[c * taps + j] * hist.part(j * ch + c, 1)[0];
                    }
                    for j in 0..taps.saturating_sub(2) {
                        hist.put(j * ch + c, hist.part((j + 1) * ch + c, 1)[0]);
                    }
                    hist.put((taps - 2) * ch + c, x);
                    mix.put(t * ch + c, acc / (1.0 + (-acc).exp()));
                }
            }
        });
        self.conv[l] = st;
    }

    pub fn before(&mut self, l: usize, ch: usize, n: usize, kh: usize, steps: usize) {
        if !self.undoes || n > super::vk::FEW {
            return;
        }
        let was = &mut self.was[l];
        refill(&mut was.conv, &self.conv[l]);
        refill(&mut was.state, &self.state[l]);
        refill(&mut was.given, &self.s[U][..n * ch]);
        refill(&mut was.ba, &self.s[R][..n * kh]);
        was.ba.extend_from_slice(&self.s[BA][..n * kh * steps]);
    }

    pub fn after(&mut self, l: usize, ch: usize, n: usize) {
        if self.undoes && n <= super::vk::FEW {
            refill(&mut self.was[l].mix, &self.s[MIX][..n * ch]);
        }
    }

    pub fn undo(&mut self, sp: &Spec, l: usize, good: usize) {
        let was = std::mem::take(&mut self.was[l]);
        let c = &sp.delta;
        let delta = sp.layers[l].mix == Mix::Delta;
        let (d, qk) = (c.d, c.kh * c.d);
        let triple = sp.layers[l].mix == Mix::Triple;
        let ch = if delta { 2 * qk + c.vh * d } else if triple { c.kh * (d + c.steps * (d + c.vd)) } else { sp.hidden };
        let rows = was.conv.len();
        let all: Vec<f32> = was.conv.iter().chain(&was.given).copied().skip(good * ch).take(rows).collect();
        self.conv[l] = all;
        if triple {
            let (an, dt) = (self.need(&format!("blk.{l}.ssm_a.weight")), self.need(&format!("blk.{l}.ssm_dt.bias")));
            refill(&mut self.state[l], &was.state);
            let n = was.ba.len() / (c.kh * (1 + c.steps));
            let (al, be) = was.ba.split_at(n * c.kh);
            super::triple::go_on(c, &mut self.state[l], &was.mix, al, be, &an, &dt, good, None);
        }
        if delta {
            let an = self.vec(&format!("blk.{l}.ssm_a"));
            let dt = self.vec(&format!("blk.{l}.ssm_dt.bias"));
            let st = &mut self.state[l];
            refill(st, &was.state);
            let state = Raw(st.as_mut_ptr());
            pool::get().run(c.vh, |h| {
                let kh = h % c.kh;
                let sm = state.part(h * d * d, d * d);
                for t in 0..good {
                    let m = &was.mix[t * ch..(t + 1) * ch];
                    let (k, v) = (&m[qk + kh * d..qk + (kh + 1) * d], &m[2 * qk + h * d..2 * qk + (h + 1) * d]);
                    let kv = turn_state(sm, k, v, &beat(&was.ba[t * 2 * c.vh..(t + 1) * 2 * c.vh], h, c.vh, an[h], dt[h]));
                    for i in 0..d {
                        kernels::axpy(k[i], &kv, &mut sm[i * d..(i + 1) * d]);
                    }
                }
            });
        }
        self.was[l] = was;
    }

    pub fn save(&mut self, slot: usize) {
        let s = (self.conv.clone(), self.state.clone());
        if slot < self.saved.len() {
            self.saved[slot] = s;
        } else {
            self.saved.push(s);
        }
    }

    pub fn load(&mut self, sp: &Spec, slot: usize, pos: usize) {
        if let Some((c, s)) = self.saved.get(slot).cloned() {
            self.conv = c;
            self.state = s;
        }
        self.back_to(sp, pos);
    }

    pub fn need(&mut self, name: &str) -> Arc<Vec<f32>> {
        self.vec(name)
    }
}

pub fn route(sp: &Spec, logits: &[f32], bias: &[f32]) -> (Vec<usize>, Vec<f32>) {
    let m = &sp.moe;
    let p: Vec<f32> = if m.sigmoid {
        logits.iter().map(|v| 1.0 / (1.0 + (-v).exp())).collect()
    } else {
        let top = logits.iter().fold(f32::MIN, |a, b| a.max(*b));
        let e: Vec<f32> = logits.iter().map(|v| (v - top).exp()).collect();
        let s: f32 = e.iter().sum();
        e.iter().map(|v| v / s).collect()
    };
    let score = |i: usize| p[i] + bias.get(i).copied().unwrap_or(0.0);
    let mut idx: Vec<usize> = (0..p.len()).collect();
    let k = m.used.min(p.len()).max(1);
    if k < idx.len() {
        idx.select_nth_unstable_by(k - 1, |a, b| score(*b).total_cmp(&score(*a)));
        idx.truncate(k);
    }
    let mut w: Vec<f32> = idx.iter().map(|i| p[*i]).collect();
    if m.norm && (m.sigmoid || k > 1) {
        let s: f32 = w.iter().sum::<f32>().max(1e-9);
        w.iter_mut().for_each(|v| *v /= s);
    }
    w.iter_mut().for_each(|v| *v *= m.scale);
    (idx, w)
}

pub fn weigh(files: &Files, l: usize, picks: &mut [(Vec<usize>, Vec<f32>)]) {
    let Some(s) = files.get(&format!("blk.{l}.ffn_down_exps.scale")).map(|w| w.to_vec()) else { return };
    for (e, w) in picks.iter_mut() {
        w.iter_mut().zip(e.iter()).for_each(|(w, e)| *w *= s[*e]);
    }
}

pub type Groups = Vec<(usize, Vec<(usize, f32)>)>;

pub fn group(picks: &[(Vec<usize>, Vec<f32>)]) -> Groups {
    let mut m: std::collections::BTreeMap<usize, Vec<(usize, f32)>> = Default::default();
    for (t, (idx, w)) in picks.iter().enumerate() {
        for (e, w) in idx.iter().zip(w) {
            m.entry(*e).or_default().push((t, *w));
        }
    }
    m.into_iter().collect()
}

const SWIFT: usize = 8;

fn quick(w: &W, r: usize, p: &Packed, t: usize, out: &mut [f32]) -> bool {
    #[cfg(target_arch = "x86_64")]
    if let (Packed::K(q), true) = (p, super::mat::takes(w.ty)) {
        let part = w.part(r, out.len());
        super::mat::mul(w.ty, part.bytes(), w.row_bytes, &q[t], out);
        return true;
    }
    let _ = (w, r, p, t, out);
    false
}

pub fn experts(files: &Files, sp: &Spec, l: usize, x: &[f32], step: usize, n: usize, groups: &Groups, from_disk: bool, homes: Option<&HashMap<usize, super::porter::Room>>) -> Vec<f32> {
    let b = |s: &str| files.get(&format!("blk.{l}.{s}_exps.weight"));
    let (gate, up, down) = (b("ffn_gate"), b("ffn_up").expect("experts"), b("ffn_down").expect("experts"));
    let bias = |s: &str| files.get(&format!("blk.{l}.{s}_exps.bias")).map(|w| w.to_vec());
    let (gb, ub, db) = (bias("ffn_gate"), bias("ffn_up"), bias("ffn_down"));
    let ff = up.rows / sp.moe.n;
    let wide = down.rows / sp.moe.n;
    if from_disk {
        let mut list: Vec<&[u8]> = Vec::new();
        for (e, _) in groups {
            for w in [gate, Some(up), Some(down)].into_iter().flatten() {
                let r = w.rows / sp.moe.n;
                list.push(w.part(e * r, r).bytes());
            }
        }
        crate::os::prefetch(&list);
    }
    let views: Vec<(Option<W>, W, W)> = groups
        .iter()
        .map(|(e, _)| {
            let mut off = 0;
            let mut view = |w: &W| {
                let r = w.rows / sp.moe.n;
                let v = match homes.and_then(|h| h.get(e)) {
                    Some(b) => W { ptr: unsafe { b.as_ptr().add(off) }, rows: r, fold: 0, ..*w },
                    None => w.part(e * r, r),
                };
                off += (r * w.row_bytes + 31) & !15;
                v
            };
            (gate.as_ref().map(&mut view), view(&up), view(&down))
        })
        .collect();
    let cols = up.cols;
    let packed = pack(up.ty, cols, x, step, n);
    let packed_gate = gate.filter(|g| g.ty != up.ty).map(|g| pack(g.ty, cols, x, step, n));
    let mut at = Vec::with_capacity(groups.len());
    let mut total = 0;
    for (_, ts) in groups {
        at.push(total);
        total += ts.len();
    }
    let mut mid = vec![0f32; total * ff];
    let per = (ff / 8).next_multiple_of(8).max(64).min(ff);
    let tasks: Vec<(usize, usize)> = (0..groups.len()).flat_map(|g| (0..ff.div_ceil(per)).map(move |k| (g, k * per))).collect();
    let out = Raw(mid.as_mut_ptr());
    pool::get().run(tasks.len(), |i| {
        let (g, r0) = tasks[i];
        let (e, ts) = &groups[g];
        let mut tmp = Vec::new();
        if ts.len() <= SWIFT {
            let m = per.min(ff - r0);
            let mut side = vec![0f32; if views[g].0.is_some() { m } else { 0 }];
            let done = ts.iter().enumerate().take_while(|(j, (t, _))| {
                let o = out.part((at[g] + j) * ff + r0, m);
                if !quick(&views[g].1, r0, &packed, *t, o) {
                    return false;
                }
                if let Some(b) = &ub {
                    o.iter_mut().zip(&b[e * ff + r0..]).for_each(|(o, b)| *o += b);
                }
                let Some(gw) = &views[g].0 else {
                    o.iter_mut().for_each(|v| *v = act(sp.act, sp.cap, *v));
                    return true;
                };
                if !quick(gw, r0, packed_gate.as_ref().unwrap_or(&packed), *t, &mut side) {
                    return false;
                }
                for (r, v) in o.iter_mut().enumerate() {
                    *v = beside(sp.act, sp.cap, *v) * act(sp.act, sp.cap, side[r] + gb.as_ref().map(|b| b[e * ff + r0 + r]).unwrap_or(0.0));
                }
                true
            });
            if done.count() == ts.len() {
                return;
            }
        }
        for r in r0..(r0 + per).min(ff) {
            for (j, (t, _)) in ts.iter().enumerate() {
                let mut u = [0f32];
                dot_row(&views[g].1, r, &packed, x, step, *t, &mut u, &mut tmp);
                let mut v = u[0] + ub.as_ref().map(|b| b[e * ff + r]).unwrap_or(0.0);
                if let Some(gw) = &views[g].0 {
                    let mut g = [0f32];
                    dot_row(gw, r, packed_gate.as_ref().unwrap_or(&packed), x, step, *t, &mut g, &mut tmp);
                    v = beside(sp.act, sp.cap, v) * act(sp.act, sp.cap, g[0] + gb.as_ref().map(|b| b[e * ff + r]).unwrap_or(0.0));
                } else {
                    v = act(sp.act, sp.cap, v);
                }
                out.put((at[g] + j) * ff + r, v);
            }
        }
    });
    let mids: Vec<Packed> = (0..groups.len()).map(|g| pack(down.ty, ff, &mid[at[g] * ff..], ff, groups[g].1.len())).collect();
    let mut each = vec![0f32; total * wide];
    let out = Raw(each.as_mut_ptr());
    let per = (wide / 8).next_multiple_of(8).max(64).min(wide);
    let tasks: Vec<(usize, usize)> = (0..groups.len()).flat_map(|g| (0..wide.div_ceil(per)).map(move |k| (g, k * per))).collect();
    pool::get().run(tasks.len(), |i| {
        let (g, r0) = tasks[i];
        let (e, ts) = &groups[g];
        let mut tmp = Vec::new();
        if ts.len() <= SWIFT {
            let done = (0..ts.len()).take_while(|j| {
                let o = out.part((at[g] + j) * wide + r0, per.min(wide - r0));
                let ok = quick(&views[g].2, r0, &mids[g], *j, o);
                if let Some(b) = db.as_ref().filter(|_| ok) {
                    o.iter_mut().zip(&b[e * wide + r0..]).for_each(|(o, b)| *o += b);
                }
                ok
            });
            if done.count() == ts.len() {
                return;
            }
        }
        let mut o = [0f32; 16];
        for r in r0..(r0 + per).min(wide) {
            for t0 in (0..ts.len()).step_by(16) {
                let m = (ts.len() - t0).min(16);
                dot_row(&views[g].2, r, &mids[g], &mid[at[g] * ff..], ff, t0, &mut o[..m], &mut tmp);
                for (j, v) in o[..m].iter().enumerate() {
                    out.put((at[g] + t0 + j) * wide + r, v + db.as_ref().map(|b| b[e * wide + r]).unwrap_or(0.0));
                }
            }
        }
    });
    let mut per_token: Vec<Vec<(usize, f32)>> = vec![Vec::new(); n];
    for (g, (_, ts)) in groups.iter().enumerate() {
        for (j, (t, w)) in ts.iter().enumerate() {
            per_token[*t].push((at[g] + j, *w));
        }
    }
    let mut y = vec![0f32; n * wide];
    let out = Raw(y.as_mut_ptr());
    pool::get().run(n, |t| {
        let o = out.part(t * wide, wide);
        for (i, w) in &per_token[t] {
            kernels::axpy(*w, &each[i * wide..(i + 1) * wide], o);
        }
    });
    y
}

pub fn wide_of(files: &Files, l: usize, name: &str) -> usize {
    files.get(&format!("blk.{l}.{name}.weight")).map(|w| w.cols).unwrap_or(0)
}

pub fn layer_parts(files: &Files, l: usize) -> Vec<&'static [u8]> {
    let head = format!("blk.{l}.");
    files.t.iter().filter(|(k, w)| k.starts_with(&head) && files.mapped(w)).map(|(_, w)| w.bytes()).collect()
}

pub fn is_expert(name: &str) -> bool {
    name.contains("_exps.")
}

