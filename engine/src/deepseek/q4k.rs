use super::maths::Ptr;
use super::io::Mat;
use crate::pool;

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn sub(x: &[f32; 32]) -> (f32, f32) {
    let mut lo = 0f32;
    let mut hi = f32::MIN;
    let mut sq = 0f32;
    for i in 0..32 {
        lo = lo.min(x[i]);
        hi = hi.max(x[i]);
        sq += x[i] * x[i];
    }
    if hi <= lo {
        return (0.0, -lo);
    }
    let av = (sq / 32.0).sqrt();
    let mut w = [0f32; 32];
    for i in 0..32 {
        w[i] = av + x[i].abs();
    }
    let mut best = (f32::MAX, 0f32, 0f32);
    for k in 0..9 {
        let f = 1.04 - 0.04 * k as f32;
        let (a, b) = (lo * f, hi * f);
        let inv = 15.0 / (b - a);
        let mut q = [0f32; 32];
        for i in 0..32 {
            q[i] = ((x[i] - a) * inv).round_ties_even().clamp(0.0, 15.0);
        }
        let (mut sw, mut sq, mut sqq, mut sx, mut sqx) = (0f32, 0f32, 0f32, 0f32, 0f32);
        for i in 0..32 {
            sw += w[i];
            sq += w[i] * q[i];
            sqq += w[i] * q[i] * q[i];
            sx += w[i] * x[i];
            sqx += w[i] * q[i] * x[i];
        }
        let det = sw * sqq - sq * sq;
        if det <= 0.0 {
            continue;
        }
        let mut s = (sw * sqx - sq * sx) / det;
        let mut m = (sqq * sx - sq * sqx) / det;
        if m > 0.0 {
            m = 0.0;
            s = sqx / sqq.max(1e-30);
        }
        let mut e = 0f32;
        for i in 0..32 {
            let d = s * q[i] + m - x[i];
            e += w[i] * d * d;
        }
        if e < best.0 && s > 0.0 {
            best = (e, s, -m);
        }
    }
    (best.1, best.2)
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn codes(x: &[f32; 32], s: f32, m: f32, q: &mut [u8; 32]) {
    let inv = if s > 0.0 { 1.0 / s } else { 0.0 };
    for i in 0..32 {
        q[i] = ((x[i] + m) * inv).round_ties_even().clamp(0.0, 15.0) as u8;
    }
}

pub fn split(rows: usize, cols: usize) -> (usize, usize) {
    (rows * cols / 2, rows * (cols / 32 * 2 + 4))
}

pub fn row4(x: &[f32], q: &mut [u8], s: &mut [u8]) {
    let nb = x.len() / 32;
    let mut p = vec![(0f32, 0f32); nb];
    let mut top = 0f32;
    for (b, p) in x.chunks_exact(32).zip(p.iter_mut()) {
        *p = unsafe { sub(b.try_into().unwrap()) };
        top = top.max(p.0);
    }
    s[..4].copy_from_slice(&top.to_le_bytes());
    let mut c = [0u8; 32];
    for (i, b) in x.chunks_exact(32).enumerate() {
        let (sc, m) = p[i];
        let e = if sc > 0.0 { ((top / sc).log2() * 16.0).round().clamp(0.0, 255.0) } else { 255.0 };
        let sc = top * (-e / 16.0).exp2();
        let z = if sc > 0.0 { (m / sc * 16.0).round().clamp(0.0, 255.0) } else { 0.0 };
        unsafe { codes(b.try_into().unwrap(), sc, sc * z / 16.0, &mut c) };
        s[4 + 2 * i] = e as u8;
        s[5 + 2 * i] = z as u8;
        for k in 0..16 {
            q[i * 16 + k] = c[2 * k] | c[2 * k + 1] << 4;
        }
    }
}

pub fn pack4(m: &Mat) -> Vec<u8> {
    let (a, b) = split(m.rows, m.cols);
    let mut out = vec![0u8; a + b];
    let p = Ptr(out.as_mut_ptr());
    let (qr, sr) = (m.cols / 2, m.cols / 32 * 2 + 4);
    pool::get().run(m.rows.div_ceil(64), |k| {
        let mut f = vec![0f32; m.cols];
        for r in k * 64..((k + 1) * 64).min(m.rows) {
            crate::quant::dequantize(m.ty, m.row(r), m.cols, &mut f).unwrap();
            unsafe { row4(&f, p.at(r * qr, qr), p.at(a + r * sr, sr)) };
        }
    });
    out
}

pub fn bf16(m: &Mat) -> Vec<u8> {
    let mut f = vec![0f32; m.cols];
    let mut out = Vec::with_capacity(m.rows * m.cols * 2);
    for r in 0..m.rows {
        crate::quant::dequantize(m.ty, m.row(r), m.cols, &mut f).unwrap();
        for v in &f {
            let b = v.to_bits();
            let r = b.wrapping_add(0x7fff + ((b >> 16) & 1));
            out.extend_from_slice(&((r >> 16) as u16).to_le_bytes());
        }
    }
    out
}

pub fn lace(d: &[u8], rows: usize, cols: usize) -> Vec<u8> {
    let (a, b) = split(rows, cols);
    let mut out = vec![0u8; a + b];
    let (nb, qr, sr) = (cols / 32, cols / 2, cols / 32 * 2 + 4);
    let o = Ptr(out.as_mut_ptr());
    pool::get().run(rows / 64, |g| {
        let q = unsafe { o.at(g * 64 * qr, 64 * qr) };
        let s = unsafe { o.at(a + g * 64 * sr, 64 * sr) };
        for r in 0..64 {
            let from = &d[(g * 64 + r) * qr..(g * 64 + r + 1) * qr];
            for (k, c) in from.chunks_exact(4).enumerate() {
                let w = u32::from_le_bytes([c[0], c[1], c[2], c[3]]);
                let (lo, hi) = (w & 0x0F0F_0F0F, w >> 4 & 0x0F0F_0F0F);
                let v = lo & 15 | (hi & 15) << 8 | (lo >> 8 & 15) << 16 | (hi >> 8 & 15) << 24 | (lo >> 16 & 15) << 4 | (hi >> 16 & 15) << 12 | (lo >> 24) << 20 | (hi >> 24) << 28;
                let at = ((k / 4) * 64 + r) * 16 + k % 4 * 4;
                q[at..at + 4].copy_from_slice(&v.to_le_bytes());
            }
            let f = &d[a + (g * 64 + r) * sr..a + (g * 64 + r + 1) * sr];
            s[r * 4..r * 4 + 4].copy_from_slice(&f[..4]);
            for b in 0..nb {
                let at = 256 + b * 128 + r * 2;
                s[at..at + 2].copy_from_slice(&f[4 + 2 * b..6 + 2 * b]);
            }
        }
    });
    out
}

pub fn door(v: &[f32], cols: usize) -> (Vec<i8>, Vec<f32>) {
    let (nb, rows) = (cols / 32, v.len() / cols);
    let mut q = vec![0i8; rows * cols];
    let mut s = vec![0f32; rows * nb];
    for r in 0..rows {
        let (g, lane) = (r / 64, r % 64);
        for b in 0..nb {
            let f = &v[r * cols + b * 32..r * cols + b * 32 + 32];
            let k = f.iter().fold(0f32, |m, x| m.max(x.abs())) / 127.0;
            s[(g * nb + b) * 64 + lane] = k;
            for (i, x) in f.iter().enumerate() {
                q[(((g * nb + b) * 2 + i / 16) * 64 + lane) * 16 + i % 16] = if k > 0.0 { (x / k).round() as i8 } else { 0 };
            }
        }
    }
    (q, s)
}
