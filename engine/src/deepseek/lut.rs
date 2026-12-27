use super::io::{Aligned, Expert, Part};
use crate::simd::*;

pub const WIDE: u32 = 120;
pub const TALL: u32 = 121;
const RAW: usize = 50;
const TOP: f32 = 31.0;
const MID: i32 = 62;

const fn order() -> [u8; 32] {
    let mut t = [0u8; 32];
    let mut i = 0;
    while i < 4 {
        t[i] = 2 * i as u8;
        t[4 + i] = 16 + 2 * i as u8;
        t[8 + i] = 8 + 2 * i as u8;
        t[12 + i] = 24 + 2 * i as u8;
        t[16 + i] = 1 + 2 * i as u8;
        t[20 + i] = 17 + 2 * i as u8;
        t[24 + i] = 9 + 2 * i as u8;
        t[28 + i] = 25 + 2 * i as u8;
        i += 1;
    }
    t
}

static ORDER: [u8; 32] = order();

pub fn wide_bytes(rows: usize, cols: usize) -> usize {
    rows / 64 * wide_chunk(cols)
}

fn wide_chunk(cols: usize) -> usize {
    cols / 256 * (8 * 16 * 32 + 8 * 32 + 128)
}

pub fn tall_bytes(rows: usize, cols: usize) -> usize {
    rows / 256 * tall_chunk(cols)
}

fn tall_chunk(cols: usize) -> usize {
    cols / 256 * (256 * 64 + 8 * 128 + 512)
}

unsafe fn words(src: *const u8, rb: usize, rows: usize, w: &mut [u16]) {
    let grid = crate::iq1grid::IQ1_PACKED.as_ptr();
    let o = w.as_mut_ptr();
    for r in 0..rows {
        let b = src.add(r * rb);
        _mm_prefetch(b.add(rb) as *const i8, _MM_HINT_T0);
        for ib in 0..8 {
            let q = std::ptr::read_unaligned(b.add(2 + 4 * ib) as *const u32) as usize;
            let h = std::ptr::read_unaligned(b.add(34 + 2 * ib) as *const u16) as usize;
            let p = o.add(ib * 4 * rows + r);
            *p = *grid.add(q & 255 | (h & 7) << 8);
            *p.add(rows) = *grid.add(q >> 8 & 255 | (h >> 3 & 7) << 8);
            *p.add(2 * rows) = *grid.add(q >> 16 & 255 | (h >> 6 & 7) << 8);
            *p.add(3 * rows) = *grid.add(q >> 24 | (h >> 9 & 7) << 8);
        }
    }
}

#[inline(always)]
fn scale_code(b: &[u8], ib: usize) -> u8 {
    b[35 + 2 * ib] >> 4
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2"))]
unsafe fn squash(a: __m256i, b: __m256i) -> __m256i {
    _mm256_permute4x64_epi64(_mm256_packus_epi16(a, b), 0xD8)
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2"))]
unsafe fn shr(a: __m256i, n: i32) -> __m256i {
    _mm256_srl_epi16(a, _mm_cvtsi32_si128(n))
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2"))]
pub unsafe fn pack_wide(src: &[u8], rb: usize, c: usize, out: &mut [u8]) {
    let nsb = rb / RAW;
    let one = wide_chunk(256);
    let mut all = [0u16; 64 * 32];
    let nib = _mm256_set1_epi16(15);
    for sb in 0..nsb {
        let o = &mut out[sb * one..(sb + 1) * one];
        words(src.as_ptr().add(c * 64 * rb + sb * RAW), rb, 64, &mut all);
        for ib in 0..8 {
            for l in 0..4 {
                let w = &all[(ib * 4 + l) * 64..(ib * 4 + l + 1) * 64];
                let v: [__m256i; 4] = std::array::from_fn(|i| _mm256_loadu_si256(w.as_ptr().add(16 * i) as *const __m256i));
                for p in 0..4 {
                    let q = |i: usize| _mm256_and_si256(shr(v[i], 4 * p as i32), nib);
                    let lo = squash(q(0), q(1));
                    let hi = squash(q(2), q(3));
                    _mm256_storeu_si256(o.as_mut_ptr().add((ib * 16 + l * 4 + p) * 32) as *mut __m256i, _mm256_or_si256(lo, _mm256_slli_epi16(hi, 4)));
                }
            }
            for b in 0..32 {
                let f = |r: usize| scale_code(&src[(c * 64 + r) * rb + sb * RAW..], ib);
                o[8 * 16 * 32 + ib * 32 + b] = f(b) | f(32 + b) << 4;
            }
        }
        for r in 0..64 {
            let from = (c * 64 + (r / 32) * 32 + ORDER[r % 32] as usize) * rb + sb * RAW;
            let at = 8 * 17 * 32 + 2 * r;
            o[at] = src[from];
            o[at + 1] = src[from + 1];
        }
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2"))]
pub unsafe fn pack_tall(src: &[u8], rb: usize, c: usize, out: &mut [u8]) {
    let nsb = rb / RAW;
    let one = tall_chunk(256);
    let mut all = [0u16; 256 * 32];
    let two = _mm256_set1_epi16(3);
    for sb in 0..nsb {
        let o = &mut out[sb * one..(sb + 1) * one];
        words(src.as_ptr().add(c * 256 * rb + sb * RAW), rb, 256, &mut all);
        for ib in 0..8 {
            for l in 0..4 {
                let w = &all[(ib * 4 + l) * 256..(ib * 4 + l + 1) * 256];
                for j in 0..8 {
                    for h in 0..2 {
                        let mut s = _mm256_setzero_si256();
                        for k in 0..4 {
                            let p = w.as_ptr().add(h * 128 + k * 32);
                            let q = |i: usize| _mm256_and_si256(shr(_mm256_loadu_si256(p.add(16 * i) as *const __m256i), 2 * j as i32), two);
                            s = _mm256_or_si256(s, _mm256_sll_epi16(squash(q(0), q(1)), _mm_cvtsi32_si128(2 * k as i32)));
                        }
                        _mm256_storeu_si256(o.as_mut_ptr().add((ib * 32 + l * 8 + j) * 64 + h * 32) as *mut __m256i, s);
                    }
                }
            }
            for h in 0..2 {
                for k in 0..2 {
                    for b in 0..32 {
                        let f = |r: usize| scale_code(&src[(c * 256 + h * 128 + r) * rb + sb * RAW..], ib);
                        o[256 * 64 + ib * 128 + h * 64 + k * 32 + b] = f(k * 32 + b) | f((k + 2) * 32 + b) << 4;
                    }
                }
            }
        }
        for r in 0..256 {
            let from = (c * 256 + (r / 32) * 32 + ORDER[r % 32] as usize) * rb + sb * RAW;
            let at = 256 * 64 + 8 * 128 + 2 * r;
            o[at] = src[from];
            o[at + 1] = src[from + 1];
        }
    }
}

pub fn fits(part: &[Part; 3]) -> bool {
    part[0].ty == 19 && part[1].ty == 19
}

fn layout(part: [Part; 3]) -> ([Part; 3], [usize; 3], usize) {
    let mut p = part;
    for k in 0..3 {
        let rows = part[k].len / part[k].row_bytes;
        let cols = part[k].row_bytes / RAW * 256;
        if k == 0 {
            p[k] = Part { ty: WIDE, len: wide_bytes(rows, cols), ..part[k] };
        } else if k == 2 && part[k].ty == 19 {
            p[k] = Part { ty: TALL, len: tall_bytes(rows, cols), ..part[k] };
        }
    }
    let mut at = [0; 3];
    let mut n = 0;
    for k in 0..3 {
        at[k] = n;
        n += p[k].len.div_ceil(64) * 64;
    }
    (p, at, n + 64)
}

pub fn pack(ex: &Expert, buf: Option<Aligned>) -> Expert {
    let (part, at, n) = layout(ex.part);
    let mut buf = buf.filter(|b| b.cap >= n).unwrap_or_else(|| Aligned::new(n));
    for k in 0..3 {
        let rb = ex.part[k].row_bytes;
        let rows = ex.part[k].len / rb;
        let o = &mut buf.slice_mut()[at[k]..at[k] + part[k].len];
        let s = ex.piece(k);
        match part[k].ty {
            WIDE => {
                let ch = part[k].len / (rows / 64);
                for c in 0..rows / 64 {
                    unsafe { pack_wide(s, rb, c, &mut o[c * ch..(c + 1) * ch]) };
                }
            }
            TALL => {
                let ch = part[k].len / (rows / 256);
                for c in 0..rows / 256 {
                    unsafe { pack_tall(s, rb, c, &mut o[c * ch..(c + 1) * ch]) };
                }
            }
            _ => o.copy_from_slice(s),
        }
    }
    Expert { buf, at, part }
}

#[repr(C, align(32))]
#[derive(Clone, Copy)]
struct Quad([u8; 32]);

pub struct Table {
    t: Vec<Quad>,
    xs: Vec<f32>,
    sum: Vec<i16>,
}

const PA: [i8; 16] = [-1, 0, 1, 1, -1, 0, 1, 1, -1, 0, 1, 1, -1, 0, 1, 1];
const PB: [i8; 16] = [-1, -1, -1, -1, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1];

#[inline(always)]
unsafe fn pair(a: i8, b: i8) -> __m128i {
    let p = _mm_sign_epi8(_mm_set1_epi8(a), _mm_loadu_si128(PA.as_ptr() as *const __m128i));
    let q = _mm_sign_epi8(_mm_set1_epi8(b), _mm_loadu_si128(PB.as_ptr() as *const __m128i));
    _mm_add_epi8(_mm_add_epi8(p, q), _mm_set1_epi8(MID as i8))
}

#[inline(always)]
unsafe fn codes(v: *const f32, inv: f32, q: &mut [i8; 32]) -> i32 {
    let k = _mm256_set1_ps(inv);
    let r = |i: usize| _mm256_cvtps_epi32(_mm256_mul_ps(_mm256_loadu_ps(v.add(8 * i)), k));
    let a = _mm256_packs_epi32(r(0), r(1));
    let b = _mm256_packs_epi32(r(2), r(3));
    let c = _mm256_permutevar8x32_epi32(_mm256_packs_epi16(a, b), _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7));
    _mm256_storeu_si256(q.as_mut_ptr() as *mut __m256i, c);
    let s = _mm256_madd_epi16(_mm256_maddubs_epi16(_mm256_set1_epi8(1), c), _mm256_set1_epi16(1));
    let h = _mm_add_epi32(_mm256_castsi256_si128(s), _mm256_extracti128_si256(s, 1));
    let h = _mm_add_epi32(h, _mm_shuffle_epi32(h, 0x4E));
    _mm_cvtsi128_si32(_mm_add_epi32(h, _mm_shuffle_epi32(h, 0xB1)))
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn peak(v: *const f32) -> f32 {
    let abs = _mm256_castsi256_ps(_mm256_set1_epi32(0x7fff_ffff));
    let r = |i: usize| _mm256_and_ps(_mm256_loadu_ps(v.add(8 * i)), abs);
    let m = _mm256_max_ps(_mm256_max_ps(r(0), r(1)), _mm256_max_ps(r(2), r(3)));
    let h = _mm_max_ps(_mm256_castps256_ps128(m), _mm256_extractf128_ps(m, 1));
    let h = _mm_max_ps(h, _mm_movehl_ps(h, h));
    _mm_cvtss_f32(_mm_max_ss(h, _mm_shuffle_ps(h, h, 1)))
}

pub fn table(x: &[f32]) -> Table {
    unsafe { table_of(x) }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn table_of(x: &[f32]) -> Table {
    let ng = x.len() / 32;
    let mut t = vec![Quad([0; 32]); ng * 8];
    let mut xs = vec![0f32; ng];
    let mut sum = vec![0i16; ng];
    for g in 0..ng {
        let v = &x[g * 32..(g + 1) * 32];
        let m = peak(v.as_ptr()).max(1e-30);
        xs[g] = m / TOP / 8.0;
        let mut q = [0i8; 32];
        sum[g] = codes(v.as_ptr(), TOP / m, &mut q) as i16;
        let o = t.as_mut_ptr().add(g * 8) as *mut __m128i;
        for p in 0..16 {
            _mm_store_si128(o.add(p), pair(q[2 * p], q[2 * p + 1]));
        }
    }
    Table { t, xs, sum }
}

const LS: [i8; 32] = [1, 3, 5, 7, 9, 11, 13, 15, 1, 3, 5, 7, 9, 11, 13, 15, 1, 3, 5, 7, 9, 11, 13, 15, 1, 3, 5, 7, 9, 11, 13, 15];
const SS: [i8; 32] = [1, 3, 5, 7, 9, 11, 13, 15, -1, -3, -5, -7, -9, -11, -13, -15, 1, 3, 5, 7, 9, 11, 13, 15, -1, -3, -5, -7, -9, -11, -13, -15];

#[inline(always)]
unsafe fn finish(e: __m256i, o: __m256i, codes: __m256i, bias: __m256i, sum: __m256i, xs: __m256, f: *mut f32) {
    let ls = _mm256_shuffle_epi8(_mm256_loadu_si256(LS.as_ptr() as *const __m256i), codes);
    let ss = _mm256_shuffle_epi8(_mm256_loadu_si256(SS.as_ptr() as *const __m256i), codes);
    let low = _mm256_set1_epi16(255);
    let k = _mm256_set1_epi32(0x0001_0008);
    let a = _mm256_mullo_epi16(_mm256_sub_epi16(e, bias), _mm256_and_si256(ls, low));
    let b = _mm256_mullo_epi16(sum, _mm256_srai_epi16(_mm256_slli_epi16(ss, 8), 8));
    let c = _mm256_mullo_epi16(_mm256_sub_epi16(o, bias), _mm256_srli_epi16(ls, 8));
    let d = _mm256_mullo_epi16(sum, _mm256_srai_epi16(ss, 8));
    let put = |i: usize, v: __m256i| {
        let p = f.add(8 * i);
        _mm256_storeu_ps(p, _mm256_fmadd_ps(_mm256_cvtepi32_ps(_mm256_madd_epi16(v, k)), xs, _mm256_loadu_ps(p)));
    };
    put(0, _mm256_unpacklo_epi16(a, b));
    put(1, _mm256_unpackhi_epi16(a, b));
    put(2, _mm256_unpacklo_epi16(c, d));
    put(3, _mm256_unpackhi_epi16(c, d));
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
pub unsafe fn wide(chunk: *const u8, x: &Table, out: &mut [f32]) {
    let nsb = x.xs.len() / 8;
    let one = wide_chunk(256);
    let nib = _mm256_set1_epi8(15);
    let low = _mm256_set1_epi16(255);
    let mut acc = [0f32; 64];
    for sb in 0..nsb {
        let b = chunk.add(sb * one);
        let mut part = [0f32; 64];
        for g in 0..8 {
            let gi = sb * 8 + g;
            let q = b.add(g * 512);
            _mm_prefetch(q.add(1536) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1600) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1664) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1728) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1792) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1856) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1920) as *const i8, _MM_HINT_T0);
            _mm_prefetch(q.add(1984) as *const i8, _MM_HINT_T0);
            let t = x.t.as_ptr().add(gi * 8) as *const __m256i;
            let mut s = [_mm256_setzero_si256(); 4];
            for p in 0..8 {
                let tt = _mm256_load_si256(t.add(p));
                let t0 = _mm256_permute2x128_si256(tt, tt, 0);
                let t1 = _mm256_permute2x128_si256(tt, tt, 0x11);
                let v0 = _mm256_loadu_si256(q.add(p * 64) as *const __m256i);
                let v1 = _mm256_loadu_si256(q.add(p * 64 + 32) as *const __m256i);
                let lo = _mm256_add_epi8(_mm256_shuffle_epi8(t0, _mm256_and_si256(v0, nib)), _mm256_shuffle_epi8(t1, _mm256_and_si256(v1, nib)));
                let hi = _mm256_add_epi8(_mm256_shuffle_epi8(t0, _mm256_and_si256(_mm256_srli_epi16(v0, 4), nib)), _mm256_shuffle_epi8(t1, _mm256_and_si256(_mm256_srli_epi16(v1, 4), nib)));
                s[0] = _mm256_add_epi16(s[0], _mm256_and_si256(lo, low));
                s[1] = _mm256_add_epi16(s[1], _mm256_srli_epi16(lo, 8));
                s[2] = _mm256_add_epi16(s[2], _mm256_and_si256(hi, low));
                s[3] = _mm256_add_epi16(s[3], _mm256_srli_epi16(hi, 8));
            }
            let c = _mm256_loadu_si256(b.add(8 * 16 * 32 + g * 32) as *const __m256i);
            let bias = _mm256_set1_epi16(16 * MID as i16);
            let sum = _mm256_set1_epi16(x.sum[gi]);
            let xs = _mm256_set1_ps(x.xs[gi]);
            finish(s[0], s[1], _mm256_and_si256(c, nib), bias, sum, xs, part.as_mut_ptr());
            finish(s[2], s[3], _mm256_and_si256(_mm256_srli_epi16(c, 4), nib), bias, sum, xs, part.as_mut_ptr().add(32));
        }
        let d = b.add(8 * 17 * 32) as *const __m128i;
        for i in 0..8 {
            let v = _mm256_cvtph_ps(_mm_loadu_si128(d.add(i)));
            let p = acc.as_mut_ptr().add(8 * i);
            _mm256_storeu_ps(p, _mm256_fmadd_ps(v, _mm256_loadu_ps(part.as_ptr().add(8 * i)), _mm256_loadu_ps(p)));
        }
    }
    for i in 0..32 {
        out[ORDER[i] as usize] = acc[i];
        out[32 + ORDER[i] as usize] = acc[32 + i];
    }
}

pub struct Few {
    t: Vec<Quad>,
    col: Vec<[u8; 2]>,
    from: Vec<u32>,
    xs: Vec<f32>,
    sum: Vec<i16>,
    pub kept: usize,
}

pub fn few(x: &[f32], cut: f32) -> Few {
    unsafe { few_of(x, cut) }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn few_of(x: &[f32], cut: f32) -> Few {
    let ng = x.len() / 32;
    let e = super::maths::dot(x, x) / x.len() as f32;
    let bar = (e.sqrt() * cut).max(1e-30);
    let mut f = Few { t: Vec::with_capacity(ng * 16), col: Vec::with_capacity(ng * 16), from: vec![0; ng + 1], xs: vec![0.0; ng], sum: vec![0; ng], kept: 0 };
    for g in 0..ng {
        let v = &x[g * 32..(g + 1) * 32];
        let m = peak(v.as_ptr());
        if m >= bar {
            let mut all = [0i8; 32];
            codes(v.as_ptr(), TOP / m, &mut all);
            f.xs[g] = m / TOP / 8.0;
            let mut held: Option<(u8, i8)> = None;
            let mut s = 0;
            let mut add = |a: (u8, i8), b: (u8, i8)| {
                let mut q = Quad([0; 32]);
                _mm256_store_si256(q.0.as_mut_ptr() as *mut __m256i, _mm256_broadcastsi128_si256(pair(a.1, b.1)));
                f.t.push(q);
                f.col.push([a.0, b.0]);
            };
            for i in 0..32 {
                if v[i].abs() < bar {
                    continue;
                }
                let q = all[i];
                s += q as i32;
                f.kept += 1;
                held = match held {
                    None => Some((i as u8, q)),
                    Some(a) => {
                        add(a, (i as u8, q));
                        None
                    }
                };
            }
            if let Some(a) = held {
                add(a, (a.0, 0));
            }
            f.sum[g] = s as i16;
        }
        f.from[g + 1] = f.col.len() as u32;
    }
    f
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
pub unsafe fn tall(chunk: *const u8, x: &Few, out: &mut [f32]) {
    let nsb = x.xs.len() / 8;
    let one = tall_chunk(256);
    let nib = _mm256_set1_epi8(15);
    let low = _mm256_set1_epi16(255);
    let m3 = _mm256_set1_epi8(0x33);
    let mc = _mm256_set1_epi8(0xCCu8 as i8);
    let mut acc = [0f32; 256];
    for sb in 0..nsb {
        let b = chunk.add(sb * one);
        let mut part = [0f32; 256];
        let mut any = false;
        for g in 0..8 {
            let gi = sb * 8 + g;
            let (i0, i1) = (x.from[gi] as usize, x.from[gi + 1] as usize);
            if i0 == i1 {
                continue;
            }
            any = true;
            let q = b.add(g * 32 * 64);
            let mut ahead = i1;
            let mut gn = gi + 1;
            while gn < x.xs.len() && ahead < i1 + 8 {
                let e = x.from[gn + 1] as usize;
                if e > ahead {
                    let nb = chunk.add(gn / 8 * one);
                    _mm_prefetch(nb.add(256 * 64 + gn % 8 * 128) as *const i8, _MM_HINT_T0);
                    _mm_prefetch(nb.add(256 * 64 + gn % 8 * 128 + 64) as *const i8, _MM_HINT_T0);
                    for c in &x.col[ahead..e] {
                        _mm_prefetch(nb.add((gn % 8 * 32 + c[0] as usize) * 64) as *const i8, _MM_HINT_T0);
                        _mm_prefetch(nb.add((gn % 8 * 32 + c[1] as usize) * 64) as *const i8, _MM_HINT_T0);
                    }
                    ahead = e;
                }
                gn += 1;
            }
            let bias = _mm256_set1_epi16(((i1 - i0) as i32 * MID) as i16);
            let sum = _mm256_set1_epi16(x.sum[gi]);
            let xs = _mm256_set1_ps(x.xs[gi]);
            for h in 0..2 {
                let mut s = [_mm256_setzero_si256(); 8];
                let mut i = i0;
                while i < i1 {
                    let mut a = [_mm256_setzero_si256(); 4];
                    for i in i..(i + 2).min(i1) {
                        let t = _mm256_load_si256(x.t.as_ptr().add(i) as *const __m256i);
                        let c = x.col.get_unchecked(i);
                        let u = _mm256_loadu_si256(q.add(c[0] as usize * 64 + h * 32) as *const __m256i);
                        let v = _mm256_loadu_si256(q.add(c[1] as usize * 64 + h * 32) as *const __m256i);
                        let e = _mm256_or_si256(_mm256_and_si256(u, m3), _mm256_slli_epi16(_mm256_and_si256(v, m3), 2));
                        let o = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(u, 2), m3), _mm256_and_si256(v, mc));
                        a[0] = _mm256_add_epi8(a[0], _mm256_shuffle_epi8(t, _mm256_and_si256(e, nib)));
                        a[1] = _mm256_add_epi8(a[1], _mm256_shuffle_epi8(t, _mm256_and_si256(o, nib)));
                        a[2] = _mm256_add_epi8(a[2], _mm256_shuffle_epi8(t, _mm256_and_si256(_mm256_srli_epi16(e, 4), nib)));
                        a[3] = _mm256_add_epi8(a[3], _mm256_shuffle_epi8(t, _mm256_and_si256(_mm256_srli_epi16(o, 4), nib)));
                    }
                    for k in 0..4 {
                        s[2 * k] = _mm256_add_epi16(s[2 * k], _mm256_and_si256(a[k], low));
                        s[2 * k + 1] = _mm256_add_epi16(s[2 * k + 1], _mm256_srli_epi16(a[k], 8));
                    }
                    i += 2;
                }
                let cs = b.add(256 * 64 + g * 128 + h * 64) as *const __m256i;
                for k in 0..2 {
                    let c = _mm256_loadu_si256(cs.add(k));
                    let f = part.as_mut_ptr().add(h * 128 + k * 32);
                    finish(s[2 * k], s[2 * k + 1], _mm256_and_si256(c, nib), bias, sum, xs, f);
                    finish(s[2 * k + 4], s[2 * k + 5], _mm256_and_si256(_mm256_srli_epi16(c, 4), nib), bias, sum, xs, f.add(64));
                }
            }
        }
        if !any {
            continue;
        }
        let d = b.add(256 * 64 + 8 * 128) as *const __m128i;
        for i in 0..32 {
            let v = _mm256_cvtph_ps(_mm_loadu_si128(d.add(i)));
            let p = acc.as_mut_ptr().add(8 * i);
            _mm256_storeu_ps(p, _mm256_fmadd_ps(v, _mm256_loadu_ps(part.as_ptr().add(8 * i)), _mm256_loadu_ps(p)));
        }
    }
    for c in 0..8 {
        for i in 0..32 {
            out[c * 32 + ORDER[i] as usize] += acc[c * 32 + i];
        }
    }
}

pub fn wide_at(ex: &Expert, k: usize, c: usize) -> *const u8 {
    let n = ex.part[k].len / (super::maths::FF / 64);
    unsafe { ex.piece(k).as_ptr().add(c * n) }
}

pub fn tall_at(ex: &Expert, c: usize) -> *const u8 {
    let n = ex.part[2].len / (super::maths::DIM / 256);
    unsafe { ex.piece(2).as_ptr().add(c * n) }
}
