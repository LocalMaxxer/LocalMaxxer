use std::collections::HashMap;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

const N_FFT: usize = 400;
const HOP: usize = 160;
const RATE: usize = 16_000;

pub const LANGS: [&str; 100] = [
    "en", "zh", "de", "es", "ru", "ko", "fr", "ja", "pt", "tr", "pl", "ca", "nl", "ar", "sv", "it", "id", "hi", "fi", "vi", "he", "uk", "el", "ms", "cs", "ro", "da", "hu", "ta", "no", "th", "ur", "hr", "bg", "lt", "la", "mi", "ml", "cy", "sk", "te", "fa", "lv", "bn", "sr", "az", "sl", "kn", "et", "mk", "br", "eu", "is", "hy", "ne", "mn", "bs", "kk", "sq", "sw", "gl", "mr", "pa", "si", "km", "sn", "yo", "so", "af", "oc", "ka", "be", "tg", "sd", "gu", "am", "yi", "lo", "uz", "fo", "ht", "ps", "tk", "nn", "mt", "sa", "lb", "my", "bo", "tl", "mg", "as", "tt", "haw", "ln", "ha", "ba", "jw", "su", "yue",
];

struct Lin {
    w: Vec<u16>,
    b: Option<Vec<f32>>,
    n: usize,
    k: usize,
}

struct Ln {
    g: Vec<f32>,
    b: Vec<f32>,
}

struct Attn {
    q: Lin,
    k: Lin,
    v: Lin,
    o: Lin,
}

struct EncLayer {
    ln1: Ln,
    attn: Attn,
    ln2: Ln,
    fc1: Lin,
    fc2: Lin,
}

struct DecLayer {
    ln1: Ln,
    attn: Attn,
    lnx: Ln,
    xattn: Attn,
    ln2: Ln,
    fc1: Lin,
    fc2: Lin,
}

pub struct Whisper {
    n_mels: usize,
    d_audio: usize,
    h_audio: usize,
    n_audio_ctx: usize,
    d_text: usize,
    h_text: usize,
    n_text_ctx: usize,
    n_vocab: usize,
    filters: Vec<f32>,
    n_bins: usize,
    conv1: Lin,
    conv2: Lin,
    pos_enc: Vec<f32>,
    enc: Vec<EncLayer>,
    ln_post: Ln,
    tok: Lin,
    pos_dec: Vec<f32>,
    dec: Vec<DecLayer>,
    ln_dec: Ln,
    vocab: Vec<Vec<u8>>,
}

fn f16_to_f32(h: u16) -> f32 {
    let s = ((h >> 15) & 1) as u32;
    let e = ((h >> 10) & 0x1f) as u32;
    let m = (h & 0x3ff) as u32;
    let bits = if e == 0 {
        if m == 0 {
            s << 31
        } else {
            let mut e2: u32 = 127 - 15 + 1;
            let mut m2 = m;
            while m2 & 0x400 == 0 {
                m2 <<= 1;
                e2 -= 1;
            }
            (s << 31) | (e2 << 23) | ((m2 & 0x3ff) << 13)
        }
    } else if e == 31 {
        (s << 31) | 0x7f80_0000 | (m << 13)
    } else {
        (s << 31) | ((e + 127 - 15) << 23) | (m << 13)
    };
    f32::from_bits(bits)
}

fn f32_to_f16(v: f32) -> u16 {
    let x = v.to_bits();
    let sign = ((x >> 16) & 0x8000) as u16;
    let raw_e = ((x >> 23) & 0xff) as i32;
    let mut m = x & 0x7f_ffff;
    if raw_e == 0xff {
        return sign | 0x7c00 | if m != 0 { 0x200 } else { 0 };
    }
    let mut e = raw_e - 127 + 15;
    if e <= 0 {
        if e < -10 {
            return sign;
        }
        m |= 0x80_0000;
        let shift = (14 - e) as u32;
        let mut hm = m >> shift;
        let rem = m & ((1u32 << shift) - 1);
        let half = 1u32 << (shift - 1);
        if rem > half || (rem == half && hm & 1 == 1) {
            hm += 1;
        }
        return sign | hm as u16;
    }
    let mut hm = m >> 13;
    let rem = m & 0x1fff;
    if rem > 0x1000 || (rem == 0x1000 && hm & 1 == 1) {
        hm += 1;
        if hm == 0x400 {
            hm = 0;
            e += 1;
        }
    }
    if e >= 31 {
        return sign | 0x7c00;
    }
    sign | ((e as u16) << 10) | hm as u16
}

fn fast() -> bool {
    static F: OnceLock<bool> = OnceLock::new();
    *F.get_or_init(|| crate::simd::ready())
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn cvt_avx(w: &[u16], out: &mut [f32]) {
    use crate::simd::*;
    let k = w.len();
    let mut i = 0;
    while i + 8 <= k {
        let h = _mm_loadu_si128(w.as_ptr().add(i) as *const __m128i);
        _mm256_storeu_ps(out.as_mut_ptr().add(i), _mm256_cvtph_ps(h));
        i += 8;
    }
    while i < k {
        out[i] = f16_to_f32(w[i]);
        i += 1;
    }
}

fn cvt(w: &[u16], out: &mut [f32]) {
    if fast() {
        unsafe { cvt_avx(w, out) }
    } else {
        for (o, &h) in out.iter_mut().zip(w) {
            *o = f16_to_f32(h);
        }
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_avx(a: &[f32], b: &[f32]) -> f32 {
    use crate::simd::*;
    let k = a.len().min(b.len());
    let (mut s0, mut s1) = (_mm256_setzero_ps(), _mm256_setzero_ps());
    let mut i = 0;
    while i + 16 <= k {
        s0 = _mm256_fmadd_ps(_mm256_loadu_ps(a.as_ptr().add(i)), _mm256_loadu_ps(b.as_ptr().add(i)), s0);
        s1 = _mm256_fmadd_ps(_mm256_loadu_ps(a.as_ptr().add(i + 8)), _mm256_loadu_ps(b.as_ptr().add(i + 8)), s1);
        i += 16;
    }
    let s = _mm256_add_ps(s0, s1);
    let mut t = [0f32; 8];
    _mm256_storeu_ps(t.as_mut_ptr(), s);
    let mut r = t.iter().sum::<f32>();
    while i < k {
        r += a[i] * b[i];
        i += 1;
    }
    r
}

fn dot(a: &[f32], b: &[f32]) -> f32 {
    if fast() {
        unsafe { dot_avx(a, b) }
    } else {
        a.iter().zip(b).map(|(x, y)| x * y).sum()
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot4x2_avx(w0: &[f32], w1: &[f32], x: &[f32], k: usize) -> [[f32; 4]; 2] {
    use crate::simd::*;
    let (p, a, b) = (x.as_ptr(), w0.as_ptr(), w1.as_ptr());
    let mut acc = [_mm256_setzero_ps(); 8];
    let mut i = 0;
    while i + 8 <= k {
        let (wa, wb) = (_mm256_loadu_ps(a.add(i)), _mm256_loadu_ps(b.add(i)));
        let x0 = _mm256_loadu_ps(p.add(i));
        let x1 = _mm256_loadu_ps(p.add(k + i));
        let x2 = _mm256_loadu_ps(p.add(2 * k + i));
        let x3 = _mm256_loadu_ps(p.add(3 * k + i));
        acc[0] = _mm256_fmadd_ps(wa, x0, acc[0]);
        acc[1] = _mm256_fmadd_ps(wa, x1, acc[1]);
        acc[2] = _mm256_fmadd_ps(wa, x2, acc[2]);
        acc[3] = _mm256_fmadd_ps(wa, x3, acc[3]);
        acc[4] = _mm256_fmadd_ps(wb, x0, acc[4]);
        acc[5] = _mm256_fmadd_ps(wb, x1, acc[5]);
        acc[6] = _mm256_fmadd_ps(wb, x2, acc[6]);
        acc[7] = _mm256_fmadd_ps(wb, x3, acc[7]);
        i += 8;
    }
    let mut out = [[0f32; 4]; 2];
    for (g, w) in [w0, w1].into_iter().enumerate() {
        for j in 0..4 {
            let mut t = [0f32; 8];
            _mm256_storeu_ps(t.as_mut_ptr(), acc[g * 4 + j]);
            out[g][j] = t.iter().sum::<f32>();
            for ii in i..k {
                out[g][j] += w[ii] * x[j * k + ii];
            }
        }
    }
    out
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn dot_half_avx(w: &[u16], x: &[f32]) -> f32 {
    use crate::simd::*;
    let k = w.len().min(x.len());
    let (p, q) = (w.as_ptr(), x.as_ptr());
    let mut acc = [_mm256_setzero_ps(); 4];
    let mut i = 0;
    while i + 32 <= k {
        for (j, a) in acc.iter_mut().enumerate() {
            let v = _mm256_cvtph_ps(_mm_loadu_si128(p.add(i + 8 * j) as *const __m128i));
            *a = _mm256_fmadd_ps(v, _mm256_loadu_ps(q.add(i + 8 * j)), *a);
        }
        i += 32;
    }
    let s = _mm256_add_ps(_mm256_add_ps(acc[0], acc[1]), _mm256_add_ps(acc[2], acc[3]));
    let mut t = [0f32; 8];
    _mm256_storeu_ps(t.as_mut_ptr(), s);
    let mut r = t.iter().sum::<f32>();
    while i < k {
        r += f16_to_f32(w[i]) * x[i];
        i += 1;
    }
    r
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn add_scaled_avx(o: &mut [f32], v: &[f32], w: f32) {
    use crate::simd::*;
    let k = o.len().min(v.len());
    let s = _mm256_set1_ps(w);
    let mut i = 0;
    while i + 8 <= k {
        let at = o.as_mut_ptr().add(i);
        _mm256_storeu_ps(at, _mm256_fmadd_ps(s, _mm256_loadu_ps(v.as_ptr().add(i)), _mm256_loadu_ps(at)));
        i += 8;
    }
    while i < k {
        o[i] += w * v[i];
        i += 1;
    }
}

fn add_scaled(o: &mut [f32], v: &[f32], w: f32) {
    if fast() {
        unsafe { add_scaled_avx(o, v, w) }
    } else {
        for (a, b) in o.iter_mut().zip(v) {
            *a += w * b;
        }
    }
}

#[derive(Clone, Copy)]
struct Shared(*mut f32);
unsafe impl Send for Shared {}
unsafe impl Sync for Shared {}

impl Shared {
    unsafe fn put(self, at: usize, v: f32) {
        *self.0.add(at) = v;
    }
    unsafe fn part<'a>(self, at: usize, n: usize) -> &'a mut [f32] {
        std::slice::from_raw_parts_mut(self.0.add(at), n)
    }
}

fn spread(tasks: usize, work: usize, f: impl Fn(usize) + Sync) {
    if tasks < 2 || work < 400_000 {
        (0..tasks).for_each(f);
    } else {
        crate::pool::get().run(tasks, f);
    }
}

fn linear(x: &[f32], t: usize, l: &Lin, _threads: usize) -> Vec<f32> {
    let (n, k) = (l.n, l.k);
    let mut out = vec![0f32; t * n];
    if t == 0 || n == 0 {
        return out;
    }
    let to = Shared(out.as_mut_ptr());
    let step = n.div_ceil(if t < 4 { 8 } else { 24 }).next_multiple_of(2);
    let bias = |o: usize| l.b.as_ref().map(|b| b[o]).unwrap_or(0.0);
    spread(n.div_ceil(step), t * n * k, |part| {
        let (r0, r1) = (part * step, ((part + 1) * step).min(n));
        if t < 4 && fast() {
            for o in r0..r1 {
                for tt in 0..t {
                    unsafe { to.put(tt * n + o, dot_half_avx(&l.w[o * k..(o + 1) * k], &x[tt * k..(tt + 1) * k]) + bias(o)) };
                }
            }
            return;
        }
        let (mut wa, mut wb) = (vec![0f32; k], vec![0f32; k]);
        let mut tb = 0;
        while tb < t {
            let te = (tb + 64).min(t);
            let mut o = r0;
            while o < r1 {
                let pair = o + 1 < r1;
                cvt(&l.w[o * k..(o + 1) * k], &mut wa);
                if pair {
                    cvt(&l.w[(o + 1) * k..(o + 2) * k], &mut wb);
                }
                let mut tt = tb;
                if fast() && pair {
                    while tt + 4 <= te {
                        let d = unsafe { dot4x2_avx(&wa, &wb, &x[tt * k..(tt + 4) * k], k) };
                        for j in 0..4 {
                            unsafe {
                                to.put((tt + j) * n + o, d[0][j] + bias(o));
                                to.put((tt + j) * n + o + 1, d[1][j] + bias(o + 1));
                            }
                        }
                        tt += 4;
                    }
                }
                while tt < te {
                    let row = &x[tt * k..(tt + 1) * k];
                    unsafe { to.put(tt * n + o, dot(&wa, row) + bias(o)) };
                    if pair {
                        unsafe { to.put(tt * n + o + 1, dot(&wb, row) + bias(o + 1)) };
                    }
                    tt += 1;
                }
                o += if pair { 2 } else { 1 };
            }
            tb = te;
        }
    });
    out
}
fn layer_norm(x: &mut [f32], d: usize, ln: &Ln) {
    for row in x.chunks_mut(d) {
        let mean = row.iter().sum::<f32>() / d as f32;
        let var = row.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / d as f32;
        let inv = 1.0 / (var + 1e-5).sqrt();
        for (i, v) in row.iter_mut().enumerate() {
            *v = (*v - mean) * inv * ln.g[i] + ln.b[i];
        }
    }
}

pub(crate) fn erf(x: f32) -> f32 {
    let s = x.signum();
    let a = x.abs() as f64;
    let t = 1.0 / (1.0 + 0.327_591_1 * a);
    let y = 1.0 - (((((1.061_405_429 * t - 1.453_152_027) * t) + 1.421_413_741) * t - 0.284_496_736) * t + 0.254_829_592) * t * (-a * a).exp();
    s * y as f32
}

const GELU_N: usize = 4096;
const GELU_R: f32 = 6.0;

fn gelu(x: &mut [f32]) {
    static T: OnceLock<Vec<f32>> = OnceLock::new();
    let t = T.get_or_init(|| {
        (0..GELU_N + 2)
            .map(|i| {
                let v = i as f32 / GELU_N as f32 * 2.0 * GELU_R - GELU_R;
                0.5 * v * (1.0 + erf(v * std::f32::consts::FRAC_1_SQRT_2))
            })
            .collect()
    });
    let scale = GELU_N as f32 / (2.0 * GELU_R);
    let work = x.len() * 8;
    let step = 32_768;
    let (n, to) = (x.len(), Shared(x.as_mut_ptr()));
    spread(n.div_ceil(step), work, |p| {
        for v in unsafe { to.part(p * step, step.min(n - p * step)) } {
            if *v >= GELU_R {
                continue;
            }
            if *v <= -GELU_R || v.is_nan() {
                *v = 0.0;
                continue;
            }
            let f = (*v + GELU_R) * scale;
            let i = f as usize;
            *v = t[i] + (t[i + 1] - t[i]) * (f - i as f32);
        }
    });
}

fn attention(q: &[f32], tq: usize, k: &[f32], v: &[f32], tk: usize, d: usize, heads: usize, causal_from: Option<usize>, _threads: usize) -> Vec<f32> {
    let dh = d / heads;
    let scale = 1.0 / (dh as f32).sqrt();
    let mut out = vec![0f32; tq * d];
    let to = Shared(out.as_mut_ptr());
    let many = tq > 4;
    spread(heads, tq * tk * d * 2, |hh| {
        let at = |j: usize| j * d + hh * dh;
        let mut kh = Vec::new();
        let mut vh = Vec::new();
        if many {
            for j in 0..tk {
                kh.extend_from_slice(&k[at(j)..at(j) + dh]);
                vh.extend_from_slice(&v[at(j)..at(j) + dh]);
            }
        }
        let key = |j: usize| if many { &kh[j * dh..(j + 1) * dh] } else { &k[at(j)..at(j) + dh] };
        let val = |j: usize| if many { &vh[j * dh..(j + 1) * dh] } else { &v[at(j)..at(j) + dh] };
        let mut s = vec![0f32; tk];
        for i in 0..tq {
            let qi = &q[at(i)..at(i) + dh];
            let lim = causal_from.map(|c| (c + i + 1).min(tk)).unwrap_or(tk);
            let mut mx = f32::NEG_INFINITY;
            for j in 0..lim {
                s[j] = dot(qi, key(j)) * scale;
                mx = mx.max(s[j]);
            }
            let mut z = 0.0;
            for w in s[..lim].iter_mut() {
                *w = if *w - mx < -20.0 { 0.0 } else { (*w - mx).exp() };
                z += *w;
            }
            let o = unsafe { to.part(at(i), dh) };
            for j in 0..lim {
                if s[j] > 0.0 {
                    add_scaled(o, val(j), s[j] / z);
                }
            }
        }
    });
    out
}
enum Raw {
    F32(Vec<f32>),
    F16(Vec<u16>),
}

fn rd_i32(r: &mut impl Read) -> Result<i32, String> {
    let mut b = [0u8; 4];
    r.read_exact(&mut b).map_err(|e| e.to_string())?;
    Ok(i32::from_le_bytes(b))
}

fn dequant(ty: i32, data: &[u8], n: usize) -> Result<Vec<u16>, String> {
    let mut out = Vec::with_capacity(n);
    let h = |b: &[u8]| f16_to_f32(u16::from_le_bytes([b[0], b[1]]));
    match ty {
        2 => {
            for blk in data.chunks_exact(18) {
                let d = h(blk);
                let qs = &blk[2..];
                let mut y = [0f32; 32];
                for j in 0..16 {
                    y[j] = ((qs[j] & 0x0f) as i32 - 8) as f32 * d;
                    y[j + 16] = ((qs[j] >> 4) as i32 - 8) as f32 * d;
                }
                out.extend(y.iter().map(|&v| f32_to_f16(v)));
            }
        }
        3 => {
            for blk in data.chunks_exact(20) {
                let (d, m) = (h(blk), h(&blk[2..]));
                let qs = &blk[4..];
                let mut y = [0f32; 32];
                for j in 0..16 {
                    y[j] = (qs[j] & 0x0f) as f32 * d + m;
                    y[j + 16] = (qs[j] >> 4) as f32 * d + m;
                }
                out.extend(y.iter().map(|&v| f32_to_f16(v)));
            }
        }
        6 => {
            for blk in data.chunks_exact(22) {
                let d = h(blk);
                let qh = u32::from_le_bytes([blk[2], blk[3], blk[4], blk[5]]);
                let qs = &blk[6..];
                let mut y = [0f32; 32];
                for j in 0..16 {
                    let x0 = ((qs[j] & 0x0f) as u32 | (((qh >> j) & 1) << 4)) as i32 - 16;
                    let x1 = ((qs[j] >> 4) as u32 | (((qh >> (j + 16)) & 1) << 4)) as i32 - 16;
                    y[j] = x0 as f32 * d;
                    y[j + 16] = x1 as f32 * d;
                }
                out.extend(y.iter().map(|&v| f32_to_f16(v)));
            }
        }
        7 => {
            for blk in data.chunks_exact(24) {
                let (d, m) = (h(blk), h(&blk[2..]));
                let qh = u32::from_le_bytes([blk[4], blk[5], blk[6], blk[7]]);
                let qs = &blk[8..];
                let mut y = [0f32; 32];
                for j in 0..16 {
                    let x0 = (qs[j] & 0x0f) as u32 | (((qh >> j) & 1) << 4);
                    let x1 = (qs[j] >> 4) as u32 | (((qh >> (j + 16)) & 1) << 4);
                    y[j] = x0 as f32 * d + m;
                    y[j + 16] = x1 as f32 * d + m;
                }
                out.extend(y.iter().map(|&v| f32_to_f16(v)));
            }
        }
        8 => {
            for blk in data.chunks_exact(34) {
                let d = h(blk);
                out.extend(blk[2..].iter().map(|&q| f32_to_f16(q as i8 as f32 * d)));
            }
        }
        _ => return Err(format!("unsupported tensor type {ty}")),
    }
    out.truncate(n);
    Ok(out)
}

fn block_bytes(ty: i32, n: usize) -> Option<usize> {
    Some(match ty {
        0 => n * 4,
        1 => n * 2,
        2 => n / 32 * 18,
        3 => n / 32 * 20,
        6 => n / 32 * 22,
        7 => n / 32 * 24,
        8 => n / 32 * 34,
        _ => return None,
    })
}

impl Whisper {
    pub fn load(path: &Path) -> Result<Whisper, String> {
        let f = std::fs::File::open(path).map_err(|e| format!("{}: {e}", path.display()))?;
        let mut r = std::io::BufReader::with_capacity(8 << 20, f);
        if rd_i32(&mut r)? as u32 != 0x6767_6d6c {
            return Err("not a whisper model file (bad magic)".into());
        }
        let hp: Vec<usize> = (0..11).map(|_| rd_i32(&mut r).map(|v| v as usize)).collect::<Result<_, _>>()?;
        let (n_vocab, n_audio_ctx, d_audio, h_audio, l_audio, n_text_ctx, d_text, h_text, l_text, n_mels) = (hp[0], hp[1], hp[2], hp[3], hp[4], hp[5], hp[6], hp[7], hp[8], hp[9]);
        let fm = rd_i32(&mut r)? as usize;
        let fb = rd_i32(&mut r)? as usize;
        let mut fbuf = vec![0u8; fm * fb * 4];
        r.read_exact(&mut fbuf).map_err(|e| e.to_string())?;
        let filters: Vec<f32> = fbuf.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect();
        let nv = rd_i32(&mut r)? as usize;
        let mut vocab = Vec::with_capacity(nv);
        for _ in 0..nv {
            let len = rd_i32(&mut r)? as usize;
            let mut b = vec![0u8; len];
            r.read_exact(&mut b).map_err(|e| e.to_string())?;
            vocab.push(b);
        }
        let mut t: HashMap<String, Raw> = HashMap::new();
        loop {
            let nd = match rd_i32(&mut r) {
                Ok(v) => v as usize,
                Err(_) => break,
            };
            let nl = rd_i32(&mut r)? as usize;
            let ty = rd_i32(&mut r)?;
            let mut n = 1usize;
            for _ in 0..nd {
                n *= rd_i32(&mut r)? as usize;
            }
            let mut nb = vec![0u8; nl];
            r.read_exact(&mut nb).map_err(|e| e.to_string())?;
            let name = String::from_utf8_lossy(&nb).to_string();
            let bytes = block_bytes(ty, n).ok_or(format!("{name}: unsupported tensor type {ty}"))?;
            let mut data = vec![0u8; bytes];
            r.read_exact(&mut data).map_err(|e| format!("{name}: {e}"))?;
            let raw = match ty {
                0 => Raw::F32(data.chunks_exact(4).map(|c| f32::from_le_bytes([c[0], c[1], c[2], c[3]])).collect()),
                1 => Raw::F16(data.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect()),
                _ => Raw::F16(dequant(ty, &data, n)?),
            };
            t.insert(name, raw);
        }
        let mut take = |name: &str| t.remove(name).ok_or(format!("missing tensor {name}"));
        let vecf = |raw: Raw| match raw {
            Raw::F32(v) => v,
            Raw::F16(v) => v.iter().map(|&h| f16_to_f32(h)).collect(),
        };
        let mat = |raw: Raw| match raw {
            Raw::F16(v) => v,
            Raw::F32(v) => v.iter().map(|&x| f32_to_f16(x)).collect(),
        };
        let mut lin = |pre: &str, n: usize, k: usize, bias: bool| -> Result<Lin, String> {
            let w = mat(take(&format!("{pre}.weight"))?);
            if w.len() != n * k {
                return Err(format!("{pre}: expected {n}x{k}, got {}", w.len()));
            }
            let b = if bias { Some(vecf(take(&format!("{pre}.bias"))?)) } else { None };
            Ok(Lin { w, b, n, k })
        };
        let conv1 = lin("encoder.conv1", d_audio, n_mels * 3, true)?;
        let conv2 = lin("encoder.conv2", d_audio, d_audio * 3, true)?;
        let mut enc = Vec::with_capacity(l_audio);
        for i in 0..l_audio {
            let p = format!("encoder.blocks.{i}");
            enc.push(EncLayer {
                ln1: Ln { g: vec![], b: vec![] },
                attn: Attn { q: lin(&format!("{p}.attn.query"), d_audio, d_audio, true)?, k: lin(&format!("{p}.attn.key"), d_audio, d_audio, false)?, v: lin(&format!("{p}.attn.value"), d_audio, d_audio, true)?, o: lin(&format!("{p}.attn.out"), d_audio, d_audio, true)? },
                ln2: Ln { g: vec![], b: vec![] },
                fc1: lin(&format!("{p}.mlp.0"), 4 * d_audio, d_audio, true)?,
                fc2: lin(&format!("{p}.mlp.2"), d_audio, 4 * d_audio, true)?,
            });
        }
        let tok = lin("decoder.token_embedding", n_vocab, d_text, false)?;
        let mut dec = Vec::with_capacity(l_text);
        for i in 0..l_text {
            let p = format!("decoder.blocks.{i}");
            dec.push(DecLayer {
                ln1: Ln { g: vec![], b: vec![] },
                attn: Attn { q: lin(&format!("{p}.attn.query"), d_text, d_text, true)?, k: lin(&format!("{p}.attn.key"), d_text, d_text, false)?, v: lin(&format!("{p}.attn.value"), d_text, d_text, true)?, o: lin(&format!("{p}.attn.out"), d_text, d_text, true)? },
                lnx: Ln { g: vec![], b: vec![] },
                xattn: Attn { q: lin(&format!("{p}.cross_attn.query"), d_text, d_text, true)?, k: lin(&format!("{p}.cross_attn.key"), d_text, d_audio, false)?, v: lin(&format!("{p}.cross_attn.value"), d_text, d_audio, true)?, o: lin(&format!("{p}.cross_attn.out"), d_text, d_text, true)? },
                ln2: Ln { g: vec![], b: vec![] },
                fc1: lin(&format!("{p}.mlp.0"), 4 * d_text, d_text, true)?,
                fc2: lin(&format!("{p}.mlp.2"), d_text, 4 * d_text, true)?,
            });
        }
        drop(lin);
        let mut ln = |pre: &str| -> Result<Ln, String> { Ok(Ln { g: vecf(take(&format!("{pre}.weight"))?), b: vecf(take(&format!("{pre}.bias"))?) }) };
        for (i, l) in enc.iter_mut().enumerate() {
            l.ln1 = ln(&format!("encoder.blocks.{i}.attn_ln"))?;
            l.ln2 = ln(&format!("encoder.blocks.{i}.mlp_ln"))?;
        }
        for (i, l) in dec.iter_mut().enumerate() {
            l.ln1 = ln(&format!("decoder.blocks.{i}.attn_ln"))?;
            l.lnx = ln(&format!("decoder.blocks.{i}.cross_attn_ln"))?;
            l.ln2 = ln(&format!("decoder.blocks.{i}.mlp_ln"))?;
        }
        let ln_post = ln("encoder.ln_post")?;
        let ln_dec = ln("decoder.ln")?;
        drop(ln);
        let pos_enc = vecf(take("encoder.positional_embedding")?);
        let pos_dec = vecf(take("decoder.positional_embedding")?);
        Ok(Whisper { n_mels, d_audio, h_audio, n_audio_ctx, d_text, h_text, n_text_ctx, n_vocab, filters, n_bins: fb, conv1, conv2, pos_enc, enc, ln_post, tok, pos_dec, dec, ln_dec, vocab })
    }

    fn mel(&self, pcm: &[f32], frames: usize, threads: usize) -> Vec<f32> {
        let need = frames * HOP;
        let mut a = vec![0f32; need + N_FFT];
        let pad = N_FFT / 2;
        for i in 0..need {
            a[pad + i] = if i < pcm.len() { pcm[i] } else { 0.0 };
        }
        for i in 0..pad {
            a[pad - 1 - i] = a[pad + 1 + i];
            a[pad + need + i] = if need >= 2 + i { a[pad + need - 2 - i] } else { 0.0 };
        }
        let win: Vec<f32> = (0..N_FFT).map(|n| 0.5 - 0.5 * (2.0 * std::f32::consts::PI * n as f32 / N_FFT as f32).cos()).collect();
        let bins = self.n_bins.min(N_FFT / 2 + 1);
        let cosv: Vec<f32> = (0..bins * N_FFT).map(|i| (2.0 * std::f64::consts::PI * ((i / N_FFT) * (i % N_FFT)) as f64 / N_FFT as f64).cos() as f32).collect();
        let sinv: Vec<f32> = (0..bins * N_FFT).map(|i| (2.0 * std::f64::consts::PI * ((i / N_FFT) * (i % N_FFT)) as f64 / N_FFT as f64).sin() as f32).collect();
        let nm = self.n_mels;
        let nt = threads.clamp(1, 16);
        let chunk = frames.div_ceil(nt).max(1);
        let parts: Vec<Vec<f32>> = std::thread::scope(|sc| {
            let hs: Vec<_> = (0..nt)
                .map(|ti| {
                    let (a, win, cosv, sinv) = (&a, &win, &cosv, &sinv);
                    sc.spawn(move || {
                        let f0 = (ti * chunk).min(frames);
                        let f1 = ((ti + 1) * chunk).min(frames);
                        let mut out = vec![0f32; (f1 - f0) * nm];
                        let mut x = vec![0f32; N_FFT];
                        let mut pw = vec![0f32; bins];
                        for f in f0..f1 {
                            for n in 0..N_FFT {
                                x[n] = a[f * HOP + n] * win[n];
                            }
                            for b in 0..bins {
                                let re = dot(&x, &cosv[b * N_FFT..(b + 1) * N_FFT]);
                                let im = dot(&x, &sinv[b * N_FFT..(b + 1) * N_FFT]);
                                pw[b] = re * re + im * im;
                            }
                            for m in 0..nm {
                                let s = dot(&self.filters[m * self.n_bins..m * self.n_bins + bins], &pw);
                                out[(f - f0) * nm + m] = (s.max(1e-10) as f64).log10() as f32;
                            }
                        }
                        out
                    })
                })
                .collect();
            hs.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });
        let flat: Vec<f32> = parts.concat();
        let mx = flat.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
        let mut mel = vec![0f32; nm * frames];
        for f in 0..frames {
            for m in 0..nm {
                let v = flat[f * nm + m].max(mx - 8.0);
                mel[m * frames + f] = (v + 4.0) / 4.0;
            }
        }
        mel
    }

    fn encode(&self, mel: &[f32], frames: usize, threads: usize) -> (Vec<f32>, usize) {
        let (d, nm) = (self.d_audio, self.n_mels);
        let mut col = vec![0f32; frames * nm * 3];
        for t in 0..frames {
            for c in 0..nm {
                for kk in 0..3 {
                    let src = t as isize + kk as isize - 1;
                    if src >= 0 && (src as usize) < frames {
                        col[t * nm * 3 + c * 3 + kk] = mel[c * frames + src as usize];
                    }
                }
            }
        }
        let mut x1 = linear(&col, frames, &self.conv1, threads);
        gelu(&mut x1);
        let t2 = frames / 2;
        let mut col2 = vec![0f32; t2 * d * 3];
        for t in 0..t2 {
            for c in 0..d {
                for kk in 0..3 {
                    let src = (2 * t) as isize + kk as isize - 1;
                    if src >= 0 && (src as usize) < frames {
                        col2[t * d * 3 + c * 3 + kk] = x1[src as usize * d + c];
                    }
                }
            }
        }
        drop(col);
        drop(x1);
        let mut x = linear(&col2, t2, &self.conv2, threads);
        gelu(&mut x);
        for t in 0..t2 {
            for c in 0..d {
                x[t * d + c] += self.pos_enc[t * d + c];
            }
        }
        for l in &self.enc {
            let mut hdn = x.clone();
            layer_norm(&mut hdn, d, &l.ln1);
            let q = linear(&hdn, t2, &l.attn.q, threads);
            let k = linear(&hdn, t2, &l.attn.k, threads);
            let v = linear(&hdn, t2, &l.attn.v, threads);
            let a = attention(&q, t2, &k, &v, t2, d, self.h_audio, None, threads);
            let o = linear(&a, t2, &l.attn.o, threads);
            for (xv, ov) in x.iter_mut().zip(&o) {
                *xv += ov;
            }
            let mut hdn = x.clone();
            layer_norm(&mut hdn, d, &l.ln2);
            let mut f = linear(&hdn, t2, &l.fc1, threads);
            gelu(&mut f);
            let o = linear(&f, t2, &l.fc2, threads);
            for (xv, ov) in x.iter_mut().zip(&o) {
                *xv += ov;
            }
        }
        layer_norm(&mut x, d, &self.ln_post);
        (x, t2)
    }

    fn special(&self) -> (u32, u32, u32, u32, u32) {
        let v3 = self.n_vocab >= 51866;
        let off = if v3 { 1 } else { 0 };
        let eot = 50257;
        let sot = 50258;
        let transcribe = 50359 + off;
        let notimestamps = 50363 + off;
        let langs = if v3 { 100 } else { 99 };
        (eot, sot, transcribe, notimestamps, langs)
    }

    fn decode_run(&self, cache: &mut DecCache, toks: &[u32], threads: usize) -> Vec<f32> {
        let d = self.d_text;
        let n = toks.len();
        let p0 = cache.len;
        let mut x = vec![0f32; n * d];
        let mut row = vec![0f32; d];
        for (i, &tk) in toks.iter().enumerate() {
            let id = (tk as usize).min(self.n_vocab - 1);
            cvt(&self.tok.w[id * d..(id + 1) * d], &mut row);
            for c in 0..d {
                x[i * d + c] = row[c] + self.pos_dec[(p0 + i).min(self.n_text_ctx - 1) * d + c];
            }
        }
        for (li, l) in self.dec.iter().enumerate() {
            let mut hdn = x.clone();
            layer_norm(&mut hdn, d, &l.ln1);
            let q = linear(&hdn, n, &l.attn.q, threads);
            let k = linear(&hdn, n, &l.attn.k, threads);
            let v = linear(&hdn, n, &l.attn.v, threads);
            cache.k[li].extend_from_slice(&k);
            cache.v[li].extend_from_slice(&v);
            let tk = p0 + n;
            let a = attention(&q, n, &cache.k[li], &cache.v[li], tk, d, self.h_text, Some(p0), threads);
            let o = linear(&a, n, &l.attn.o, threads);
            for (xv, ov) in x.iter_mut().zip(&o) {
                *xv += ov;
            }
            let mut hdn = x.clone();
            layer_norm(&mut hdn, d, &l.lnx);
            let q = linear(&hdn, n, &l.xattn.q, threads);
            let a = attention(&q, n, &cache.xk[li], &cache.xv[li], cache.enc_t, d, self.h_text, None, threads);
            let o = linear(&a, n, &l.xattn.o, threads);
            for (xv, ov) in x.iter_mut().zip(&o) {
                *xv += ov;
            }
            let mut hdn = x.clone();
            layer_norm(&mut hdn, d, &l.ln2);
            let mut f = linear(&hdn, n, &l.fc1, threads);
            gelu(&mut f);
            let o = linear(&f, n, &l.fc2, threads);
            for (xv, ov) in x.iter_mut().zip(&o) {
                *xv += ov;
            }
        }
        cache.len += n;
        let mut last = x[(n - 1) * d..n * d].to_vec();
        layer_norm(&mut last, d, &self.ln_dec);
        linear(&last, 1, &self.tok, threads)
    }

    fn window(&self, pcm: &[f32], lang: Option<usize>, threads: usize) -> (String, usize) {
        let frames_audio = pcm.len().div_ceil(HOP);
        let enc_t = (frames_audio / 2 + 150).min(self.n_audio_ctx).max(64).min(self.n_audio_ctx);
        let frames = enc_t * 2;
        let mel = self.mel(pcm, frames, threads);
        let (enc, t2) = self.encode(&mel, frames, threads);
        let mut cache = DecCache { k: vec![Vec::new(); self.dec.len()], v: vec![Vec::new(); self.dec.len()], xk: Vec::new(), xv: Vec::new(), enc_t: t2, len: 0 };
        for l in &self.dec {
            cache.xk.push(linear(&enc, t2, &l.xattn.k, threads));
            cache.xv.push(linear(&enc, t2, &l.xattn.v, threads));
        }
        let (eot, sot, transcribe, notimestamps, nlang) = self.special();
        let li = match lang {
            Some(i) if i < nlang as usize => i,
            _ => {
                let mut probe = DecCache { k: vec![Vec::new(); self.dec.len()], v: vec![Vec::new(); self.dec.len()], xk: cache.xk.clone(), xv: cache.xv.clone(), enc_t: t2, len: 0 };
                let lg = self.decode_run(&mut probe, &[sot], threads);
                let mut best = 0usize;
                for i in 0..nlang as usize {
                    if lg[sot as usize + 1 + i] > lg[sot as usize + 1 + best] {
                        best = i;
                    }
                }
                best
            }
        };
        let prompt = [sot, sot + 1 + li as u32, transcribe, notimestamps];
        let mut logits = self.decode_run(&mut cache, &prompt, threads);
        let mut out: Vec<u32> = Vec::new();
        let max_new = (self.n_text_ctx / 2).min(224);
        for step in 0..max_new {
            for (i, v) in logits.iter_mut().enumerate() {
                if i > eot as usize {
                    *v = f32::NEG_INFINITY;
                }
            }
            if step == 0 {
                logits[eot as usize] = f32::NEG_INFINITY;
                if logits.len() > 220 {
                    logits[220] = f32::NEG_INFINITY;
                }
            }
            let mut best = 0usize;
            for i in 1..logits.len() {
                if logits[i] > logits[best] {
                    best = i;
                }
            }
            let tk = best as u32;
            if tk == eot {
                break;
            }
            out.push(tk);
            let n = out.len();
            if n >= 8 && out[n - 8..].iter().all(|&x| x == tk) {
                break;
            }
            if n >= 12 && out[n - 3..] == out[n - 6..n - 3] && out[n - 6..n - 3] == out[n - 9..n - 6] && out[n - 9..n - 6] == out[n - 12..n - 9] {
                out.truncate(n - 9);
                break;
            }
            if cache.len + 1 >= self.n_text_ctx {
                break;
            }
            logits = self.decode_run(&mut cache, &[tk], threads);
        }
        let mut bytes = Vec::new();
        for t in out {
            if let Some(b) = self.vocab.get(t as usize) {
                bytes.extend_from_slice(b);
            }
        }
        (once(String::from_utf8_lossy(&bytes).trim()), li)
    }

    pub fn transcribe(&self, pcm: &[f32], lang: Option<&str>, threads: usize) -> (String, String) {
        let li = lang.and_then(|l| LANGS.iter().position(|x| *x == l));
        let win = 30 * RATE;
        let mut texts = Vec::new();
        let mut used = li;
        let mut start = 0;
        while start < pcm.len() {
            let end = (start + win).min(pcm.len());
            if end - start >= RATE / 4 {
                let (t, l) = self.window(&pcm[start..end], used, threads);
                used = Some(l);
                if !t.is_empty() {
                    texts.push(t);
                }
            }
            start = end;
        }
        (texts.join(" "), used.map(|i| LANGS[i].to_string()).unwrap_or_default())
    }
}

fn once(t: &str) -> String {
    let words: Vec<&str> = t.split_whitespace().collect();
    let half = words.len() / 2;
    if half >= 3 && words.len() % 2 == 0 && words[..half] == words[half..] {
        return words[..half].join(" ");
    }
    t.to_string()
}

#[derive(Default)]
struct DecCache {
    k: Vec<Vec<f32>>,
    v: Vec<Vec<f32>>,
    xk: Vec<Vec<f32>>,
    xv: Vec<Vec<f32>>,
    enc_t: usize,
    len: usize,
}

static CACHE: Mutex<Option<(PathBuf, Arc<Whisper>, Instant)>> = Mutex::new(None);

pub fn model_file(variant: &str) -> Option<PathBuf> {
    if variant.is_empty() || variant.contains(['/', '\\', ':']) || variant.contains("..") {
        return None;
    }
    let dir = crate::runtime::models_dir().join("whisper").join(variant);
    let rd = std::fs::read_dir(&dir).ok()?;
    rd.flatten().map(|e| e.path()).find(|p| p.extension().and_then(|e| e.to_str()) == Some("bin"))
}

fn get(path: &Path) -> Result<Arc<Whisper>, String> {
    {
        let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((p, w, at)) = c.as_mut() {
            if p == path {
                *at = Instant::now();
                return Ok(Arc::clone(w));
            }
        }
    }
    let w = Arc::new(Whisper::load(path)?);
    *CACHE.lock().unwrap_or_else(|e| e.into_inner()) = Some((path.to_path_buf(), Arc::clone(&w), Instant::now()));
    std::thread::spawn(|| loop {
        std::thread::sleep(Duration::from_secs(30));
        let mut c = CACHE.lock().unwrap_or_else(|e| e.into_inner());
        match c.as_ref() {
            Some((_, _, at)) if at.elapsed() > Duration::from_secs(180) => {
                *c = None;
                break;
            }
            None => break,
            _ => {}
        }
    });
    Ok(w)
}

pub fn b64(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => continue,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    out
}

pub fn run(variant: &str, pcm16: &[u8], lang: Option<&str>, threads: usize) -> Result<(String, String, f64), String> {
    let path = model_file(variant).ok_or("The voice model is not downloaded yet. Pick one in Settings → Voice.")?;
    let w = get(&path)?;
    let pcm: Vec<f32> = pcm16.chunks_exact(2).map(|c| i16::from_le_bytes([c[0], c[1]]) as f32 / 32768.0).collect();
    let t0 = Instant::now();
    let (text, l) = w.transcribe(&pcm, lang.filter(|l| *l != "auto"), threads);
    crate::ipc::log("info", format!("voice: {:.1}s of speech read in {:.2}s with {variant}", pcm.len() as f64 / RATE as f64, t0.elapsed().as_secs_f64()));
    Ok((text, l, t0.elapsed().as_secs_f64() * 1000.0))
}
