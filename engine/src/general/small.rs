use super::cpu::half;
use super::spec::W;
use crate::pool;

const BLOCK: usize = 32;
const TASK: usize = 1024;

struct Out(*mut u8);
unsafe impl Sync for Out {}

impl Out {
    #[allow(clippy::mut_from_ref)]
    fn part(&self, at: usize, n: usize) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.0.add(at), n) }
    }
}

fn four(x: &[f32], to: &mut [u8]) {
    let top = x.iter().fold(0f32, |a, b| if b.abs() > a.abs() { *b } else { a });
    if top == 0.0 {
        to[..2].fill(0);
        to[2..].fill(0x88);
        return;
    }
    let (mut best, mut most) = ([8i32; BLOCK], f32::MIN);
    let mut scale = 0f32;
    for step in 0..9 {
        for sign in [-1.0f32, 1.0] {
            let d = sign * top / (8.6 - 0.35 * step as f32) * if step > 4 { 0.92 } else { 1.0 };
            let inv = 1.0 / d;
            let mut q = [0i32; BLOCK];
            let (mut xq, mut qq) = (0f32, 0f32);
            for (q, x) in q.iter_mut().zip(x) {
                let v = (x * inv + 8.5).floor().clamp(0.0, 15.0) - 8.0;
                *q = v as i32 + 8;
                xq += x * v;
                qq += v * v;
            }
            if qq > 0.0 && xq * xq / qq > most {
                most = xq * xq / qq;
                best = q;
                scale = xq / qq;
            }
        }
    }
    to[..2].copy_from_slice(&half(scale).to_le_bytes());
    for i in 0..BLOCK / 2 {
        to[2 + i] = best[i] as u8 | (best[i + BLOCK / 2] as u8) << 4;
    }
}

fn eight(x: &[f32], to: &mut [u8]) {
    let top = x.iter().fold(0f32, |a, b| a.max(b.abs()));
    let d = top / 127.0;
    let inv = if d > 0.0 { 1.0 / d } else { 0.0 };
    to[..2].copy_from_slice(&half(d).to_le_bytes());
    to[2..].iter_mut().zip(x).for_each(|(t, x)| *t = (x * inv).round().clamp(-127.0, 127.0) as i8 as u8);
}

fn near(v: f32, top: f32) -> f32 {
    (v + 0.5).clamp(0.0, top) as i32 as f32
}

fn fit(x: &[f32]) -> (f32, f32) {
    let (mut lo, mut hi) = (0f32, f32::MIN);
    x.iter().for_each(|v| (lo, hi) = (lo.min(*v), hi.max(*v)));
    if hi <= lo {
        return (0.0, -lo);
    }
    let (mut s, mut m) = ((hi - lo) / 15.0, lo);
    let mut best = (f32::MAX, s, m);
    for _ in 0..4 {
        let turn = 1.0 / s;
        let (mut n, mut sq, mut sqq, mut sx, mut sxq, mut err) = (0f32, 0f32, 0f32, 0f32, 0f32, 0f32);
        for v in x {
            let q = near((v - m) * turn, 15.0);
            let e = v - (s * q + m);
            err += e * e;
            n += 1.0;
            sq += q;
            sqq += q * q;
            sx += v;
            sxq += v * q;
        }
        let same = err > best.0 * 0.998;
        if err < best.0 {
            best = (err, s, m);
        }
        if same {
            break;
        }
        let det = n * sqq - sq * sq;
        if det <= 0.0 {
            break;
        }
        s = (n * sxq - sq * sx) / det;
        m = (sx - s * sq) / n;
        if m > 0.0 {
            m = 0.0;
            s = sxq / sqq;
        }
        if s <= 0.0 {
            break;
        }
    }
    (best.1, -best.2)
}

pub fn mixed(x: &[f32], to: &mut [u8]) {
    let parts: Vec<(f32, f32)> = x.chunks_exact(32).map(fit).collect();
    let (d, dm) = parts.iter().fold((0f32, 0f32), |a, p| (a.0.max(p.0), a.1.max(p.1)));
    let (d, dm) = (d / 63.0, dm / 63.0);
    let step = |v: f32, d: f32| if d > 0.0 { (v / d).round().clamp(0.0, 63.0) as u8 } else { 0 };
    to.fill(0);
    to[..2].copy_from_slice(&half(d).to_le_bytes());
    to[2..4].copy_from_slice(&half(dm).to_le_bytes());
    for (j, p) in parts.iter().enumerate() {
        let (s, m) = (step(p.0, d), step(p.1, dm));
        if j < 4 {
            to[4 + j] |= s;
            to[8 + j] |= m;
        } else {
            to[4 + j - 4] |= (s >> 4) << 6;
            to[8 + j - 4] |= (m >> 4) << 6;
            to[12 + j - 4] = (s & 15) | (m & 15) << 4;
        }
        let (s, m) = (d * s as f32, dm * m as f32);
        let turn = if s > 0.0 { 1.0 / s } else { 0.0 };
        for (i, v) in x[32 * j..32 * j + 32].iter().enumerate() {
            let q = near((v + m) * turn, 15.0) as u8;
            to[16 + 32 * (j / 2) + i] |= if j % 2 == 0 { q } else { q << 4 };
        }
    }
}

pub fn pack(w: &W, ty: u32) -> (Vec<u8>, usize) {
    let (block, size, make): (usize, usize, fn(&[f32], &mut [u8])) = match ty {
        8 => (BLOCK, 34, eight),
        12 => (256, 144, mixed),
        _ => (BLOCK, 18, four),
    };
    let row = w.cols / block * size;
    let mut out = vec![0u8; w.rows * row];
    let to = Out(out.as_mut_ptr());
    let many = (TASK * BLOCK / w.cols).max(1);
    pool::get().run(w.rows.div_ceil(many), |k| {
        let mut x = vec![0f32; w.cols];
        for r in k * many..((k + 1) * many).min(w.rows) {
            w.row_into(r, &mut x);
            let o = to.part(r * row, row);
            x.chunks_exact(block).zip(o.chunks_exact_mut(size)).for_each(|(x, o)| make(x, o));
        }
    });
    (out, row)
}
