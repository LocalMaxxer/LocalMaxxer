use crate::kernels::{self, Q8K};
use std::arch::x86_64::*;

#[inline(always)]
unsafe fn sum8(a: &[__m256; 8]) -> __m256 {
    let ab = _mm256_hadd_ps(a[0], a[1]);
    let cd = _mm256_hadd_ps(a[2], a[3]);
    let ef = _mm256_hadd_ps(a[4], a[5]);
    let gh = _mm256_hadd_ps(a[6], a[7]);
    let l = _mm256_hadd_ps(ab, cd);
    let h = _mm256_hadd_ps(ef, gh);
    _mm256_add_ps(_mm256_permute2f128_ps(l, h, 0x20), _mm256_permute2f128_ps(l, h, 0x31))
}

#[inline(always)]
unsafe fn half(p: *const u8) -> f32 {
    _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(std::ptr::read_unaligned(p as *const u16) as i32)))
}

macro_rules! rows {
    ($name:ident, $bsz:expr, |$b:ident, $x:ident| $block:block) => {
        rows!($name, "avx2,fma,f16c", $bsz, |$b, $x| $block);
    };
    ($name:ident, $feat:literal, $bsz:expr, |$b:ident, $x:ident| $block:block) => {
        #[target_feature(enable = $feat)]
        unsafe fn $name(data: *const u8, rb: usize, rows: usize, q: &Q8K, out: &mut [f32]) {
            let nb = rb / $bsz;
            let (xq, xd) = (q.q.as_ptr(), q.d.as_ptr());
            let mut r = 0;
            while r < rows {
                let m = (rows - r).min(8);
                let mut acc = [_mm256_setzero_ps(); 8];
                for i in 0..m {
                    let row = data.add((r + i) * rb);
                    let mut a = _mm256_setzero_ps();
                    for sb in 0..nb {
                        let $b = row.add(sb * $bsz);
                        _mm_prefetch($b.add(768) as *const i8, _MM_HINT_T0);
                        let $x = xq.add(sb * 256);
                        let (d, s): (f32, __m256i) = $block;
                        a = _mm256_fmadd_ps(_mm256_set1_ps(d * *xd.add(sb)), _mm256_cvtepi32_ps(s), a);
                    }
                    acc[i] = a;
                }
                let v = sum8(&acc);
                if m == 8 {
                    _mm256_storeu_ps(out.as_mut_ptr().add(r), v);
                } else {
                    let mut t = [0f32; 8];
                    _mm256_storeu_ps(t.as_mut_ptr(), v);
                    out[r..r + m].copy_from_slice(&t[..m]);
                }
                r += m;
            }
        }
    };
}

#[inline(always)]
unsafe fn four64(g: *const u64, v: u64) -> __m256i {
    let lo = _mm_loadh_pd(_mm_load_sd(g.add((v & 0xFFFF) as usize) as *const f64), g.add((v >> 16 & 0xFFFF) as usize) as *const f64);
    let hi = _mm_loadh_pd(_mm_load_sd(g.add((v >> 32 & 0xFFFF) as usize) as *const f64), g.add((v >> 48) as usize) as *const f64);
    _mm256_castpd_si256(_mm256_insertf128_pd(_mm256_castpd128_pd256(lo), hi, 1))
}

#[inline(always)]
unsafe fn four32(g: *const u64, q: u32) -> __m256i {
    let lo = _mm_loadh_pd(_mm_load_sd(g.add((q & 255) as usize) as *const f64), g.add((q >> 8 & 255) as usize) as *const f64);
    let hi = _mm_loadh_pd(_mm_load_sd(g.add((q >> 16 & 255) as usize) as *const f64), g.add((q >> 24) as usize) as *const f64);
    _mm256_castpd_si256(_mm256_insertf128_pd(_mm256_castpd128_pd256(lo), hi, 1))
}

#[inline(always)]
unsafe fn turned<const J: i8>(x: *const i8, signs: __m256i) -> __m256i {
    let (a, b, c, d) = (4 * J, 4 * J + 1, 4 * J + 2, 4 * J + 3);
    let bits = _mm256_set1_epi64x(0x8040_2010_0804_0201u64 as i64);
    let s = _mm256_shuffle_epi8(signs, _mm256_setr_epi8(a, a, a, a, a, a, a, a, b, b, b, b, b, b, b, b, c, c, c, c, c, c, c, c, d, d, d, d, d, d, d, d));
    let s = _mm256_cmpeq_epi8(_mm256_and_si256(s, bits), bits);
    _mm256_sub_epi8(_mm256_xor_si256(_mm256_loadu_si256(x as *const __m256i), s), s)
}

#[inline(always)]
unsafe fn split<const J: i8>(k: __m256i) -> __m256i {
    let (a, b, c, d) = (4 * J, 4 * J + 1, 4 * J + 2, 4 * J + 3);
    _mm256_shuffle_epi8(k, _mm256_setr_epi8(a, b, a, b, a, b, a, b, a, b, a, b, a, b, a, b, c, d, c, d, c, d, c, d, c, d, c, d, c, d, c, d))
}

#[inline(always)]
unsafe fn even_signs(x: __m256i) -> __m256i {
    let odd = _mm256_broadcastsi128_si256(_mm_setr_epi8(0, -128, -128, 0, -128, 0, 0, -128, -128, 0, 0, -128, 0, -128, -128, 0));
    let nib = _mm256_set1_epi8(15);
    _mm256_or_si256(x, _mm256_xor_si256(_mm256_shuffle_epi8(odd, _mm256_and_si256(x, nib)), _mm256_shuffle_epi8(odd, _mm256_and_si256(_mm256_srli_epi16(x, 4), nib))))
}

#[inline(always)]
unsafe fn both(v: __m256i) -> (__m256i, __m256i) {
    (_mm256_permute2x128_si256(v, v, 0x00), _mm256_permute2x128_si256(v, v, 0x11))
}

#[inline(always)]
unsafe fn scales16(p: *const u8) -> (__m256i, __m256i) {
    let s = _mm_loadl_epi64(p as *const __m128i);
    let n = _mm_set1_epi8(15);
    let v = _mm_unpacklo_epi8(_mm_and_si128(s, n), _mm_and_si128(_mm_srli_epi16(s, 4), n));
    both(_mm256_cvtepu8_epi16(_mm_or_si128(_mm_add_epi8(v, v), _mm_set1_epi8(1))))
}

rows!(two_a, 66, |b, x| {
    let g = crate::iqgrid::IQ2XXS_GRID.as_ptr();
    let s = _mm256_castps_si256(_mm256_shuffle_ps(_mm256_loadu_ps(b.add(2) as *const f32), _mm256_loadu_ps(b.add(34) as *const f32), 0xDD));
    let a = _mm256_or_si256(_mm256_and_si256(s, _mm256_set1_epi32(0x7F)), _mm256_and_si256(_mm256_slli_epi32(s, 1), _mm256_set1_epi32(0x7F00)));
    let c = _mm256_or_si256(_mm256_and_si256(_mm256_slli_epi32(s, 2), _mm256_set1_epi32(0x7F0000)), _mm256_and_si256(_mm256_slli_epi32(s, 3), _mm256_set1_epi32(0x7F000000)));
    let (m0, m1) = both(even_signs(_mm256_or_si256(a, c)));
    let k = _mm256_or_si256(_mm256_slli_epi32(_mm256_srli_epi32(s, 28), 1), _mm256_set1_epi32(1));
    let (k0, k1) = both(_mm256_or_si256(k, _mm256_slli_epi32(k, 16)));
    let mut sum = _mm256_setzero_si256();
    macro_rules! go {
        ($ib:expr, $j:expr, $im:expr, $m:expr, $k:expr) => {
            let w = four32(g, std::ptr::read_unaligned(b.add(2 + 8 * $ib) as *const u32));
            sum = _mm256_add_epi32(sum, _mm256_madd_epi16(_mm256_maddubs_epi16(w, turned::<$j>(x.add(32 * $ib), $m)), _mm256_shuffle_epi32($k, $im)));
        };
    }
    go!(0, 0, 0x00, m0, k0);
    go!(1, 1, 0x55, m0, k0);
    go!(2, 0, 0x00, m1, k1);
    go!(3, 1, 0x55, m1, k1);
    go!(4, 2, 0xAA, m0, k0);
    go!(5, 3, 0xFF, m0, k0);
    go!(6, 2, 0xAA, m1, k1);
    go!(7, 3, 0xFF, m1, k1);
    (0.125 * half(b), sum)
});

macro_rules! eight {
    ($go:ident) => {
        $go!(0, 0, 0);
        $go!(1, 1, 0);
        $go!(2, 2, 0);
        $go!(3, 3, 0);
        $go!(4, 0, 1);
        $go!(5, 1, 1);
        $go!(6, 2, 1);
        $go!(7, 3, 1);
    };
}

rows!(two_b, 74, |b, x| {
    let g = crate::iqgrid::IQ2XS_GRID.as_ptr();
    let (a, c) = (_mm256_loadu_si256(b.add(2) as *const __m256i), _mm256_loadu_si256(b.add(34) as *const __m256i));
    let s = _mm256_permute4x64_epi64(_mm256_packus_epi16(_mm256_srli_epi16(a, 9), _mm256_srli_epi16(c, 9)), 0xD8);
    let m = both(even_signs(s));
    let m = [m.0, m.1];
    let k = scales16(b.add(66));
    let k = [k.0, k.1];
    let mut sum = _mm256_setzero_si256();
    macro_rules! go {
        ($ib:expr, $j:expr, $h:expr) => {
            let w = four64(g, std::ptr::read_unaligned(b.add(2 + 8 * $ib) as *const u64) & 0x01FF_01FF_01FF_01FF);
            sum = _mm256_add_epi32(sum, _mm256_madd_epi16(_mm256_maddubs_epi16(w, turned::<$j>(x.add(32 * $ib), m[$h])), split::<$j>(k[$h])));
        };
    }
    eight!(go);
    (0.125 * half(b), sum)
});

rows!(two_c, 82, |b, x| {
    let g = crate::iqgrid::IQ2S_GRID.as_ptr();
    let m = both(_mm256_loadu_si256(b.add(34) as *const __m256i));
    let m = [m.0, m.1];
    let k = scales16(b.add(74));
    let k = [k.0, k.1];
    let h = std::ptr::read_unaligned(b.add(66) as *const u64);
    let mut sum = _mm256_setzero_si256();
    macro_rules! go {
        ($ib:expr, $j:expr, $h:expr) => {
            let q = std::ptr::read_unaligned(b.add(2 + 4 * $ib) as *const u32);
            let t = (h >> (8 * $ib)) as usize;
            let lo = _mm_loadh_pd(_mm_load_sd(g.add((q & 255) as usize | (t & 3) << 8) as *const f64), g.add((q >> 8 & 255) as usize | (t & 12) << 6) as *const f64);
            let hi = _mm_loadh_pd(_mm_load_sd(g.add((q >> 16 & 255) as usize | (t & 48) << 4) as *const f64), g.add((q >> 24) as usize | (t & 192) << 2) as *const f64);
            let w = _mm256_castpd_si256(_mm256_insertf128_pd(_mm256_castpd128_pd256(lo), hi, 1));
            sum = _mm256_add_epi32(sum, _mm256_madd_epi16(_mm256_maddubs_epi16(w, turned::<$j>(x.add(32 * $ib), m[$h])), split::<$j>(k[$h])));
        };
    }
    eight!(go);
    (0.125 * half(b), sum)
});

rows!(two_c_fast, "avx2,fma,f16c,bmi2", 82, |b, x| {
    let g = crate::iqgrid::IQ2S_GRID.as_ptr();
    let m = both(_mm256_loadu_si256(b.add(34) as *const __m256i));
    let m = [m.0, m.1];
    let k = scales16(b.add(74));
    let k = [k.0, k.1];
    let mut sum = _mm256_setzero_si256();
    macro_rules! go {
        ($ib:expr, $j:expr, $h:expr) => {
            let v = _pdep_u64(*b.add(66 + $ib) as u64, 0x0300_0300_0300_0300) | _pdep_u64(std::ptr::read_unaligned(b.add(2 + 4 * $ib) as *const u32) as u64, 0x00FF_00FF_00FF_00FF);
            sum = _mm256_add_epi32(sum, _mm256_madd_epi16(_mm256_maddubs_epi16(four64(g, v), turned::<$j>(x.add(32 * $ib), m[$h])), split::<$j>(k[$h])));
        };
    }
    eight!(go);
    (0.125 * half(b), sum)
});

#[target_feature(enable = "avx2,fma,f16c,bmi2")]
unsafe fn one(data: *const u8, rb: usize, rows: usize, q: &Q8K, out: &mut [f32]) {
    let g = crate::kernels::IQ1_CODES.as_ptr();
    let nb = rb / 50;
    let (xq, xd, xb) = (q.q.as_ptr(), q.d.as_ptr(), q.bsum.as_ptr());
    let (seven, one) = (_mm_set1_epi16(7), _mm_set1_epi16(1));
    for r in 0..rows {
        let row = data.add(r * rb);
        let (mut acc, mut accd) = (_mm256_setzero_ps(), _mm_setzero_ps());
        for sb in 0..nb {
            let b = row.add(sb * 50);
            _mm_prefetch(b.add(768) as *const i8, _MM_HINT_T0);
            let qh = _mm_loadu_si128(b.add(34) as *const __m128i);
            let s = _mm_and_si128(_mm_srli_epi16(qh, 12), seven);
            let s = _mm_add_epi16(_mm_add_epi16(s, s), one);
            let sd = _mm_sub_epi16(_mm_sign_epi16(s, _mm_or_si128(qh, one)), _mm_slli_epi16(s, 3));
            let w = _mm256_cvtepu16_epi32(s);
            let k = both(_mm256_or_si256(w, _mm256_slli_epi32(w, 16)));
            let k = [k.0, k.1];
            let x = xq.add(sb * 256);
            let mut sum = _mm256_setzero_si256();
            macro_rules! go {
                ($ib:expr, $j:expr, $h:expr) => {
                    let hh = std::ptr::read_unaligned(b.add(34 + 2 * $ib) as *const u16) as u64;
                    let v = _pdep_u64(hh & 0xFFF, 0x0700_0700_0700_0700) | _pdep_u64(std::ptr::read_unaligned(b.add(2 + 4 * $ib) as *const u32) as u64, 0x00FF_00FF_00FF_00FF);
                    let p = _mm256_maddubs_epi16(four64(g, v), _mm256_loadu_si256(x.add(32 * $ib) as *const __m256i));
                    sum = _mm256_add_epi32(sum, _mm256_madd_epi16(p, _mm256_shuffle_epi32(k[$h], 0x55 * $j)));
                };
            }
            eight!(go);
            let dx = half(b) * *xd.add(sb);
            acc = _mm256_fmadd_ps(_mm256_set1_ps(dx), _mm256_cvtepi32_ps(sum), acc);
            let bs = _mm_loadu_si128(xb.add(sb * 8) as *const __m128i);
            accd = _mm_fmadd_ps(_mm_set1_ps(0.125 * dx), _mm_cvtepi32_ps(_mm_madd_epi16(sd, bs)), accd);
        }
        let a = _mm_add_ps(_mm_add_ps(_mm256_castps256_ps128(acc), _mm256_extractf128_ps(acc, 1)), accd);
        let a = _mm_add_ps(a, _mm_movehl_ps(a, a));
        *out.get_unchecked_mut(r) = _mm_cvtss_f32(_mm_add_ss(a, _mm_shuffle_ps(a, a, 1)));
    }
}

pub fn takes(ty: u32) -> bool {
    match ty {
        16 | 17 | 22 => kernels::ready(),
        19 => kernels::ready() && kernels::deposits(),
        _ => false,
    }
}

pub fn mul(ty: u32, data: &[u8], row_bytes: usize, q: &Q8K, out: &mut [f32]) {
    let rows = out.len();
    assert!(takes(ty) && data.len() >= rows * row_bytes);
    let p = data.as_ptr();
    unsafe {
        match ty {
            16 => two_a(p, row_bytes, rows, q, out),
            17 => two_b(p, row_bytes, rows, q, out),
            19 => one(p, row_bytes, rows, q, out),
            _ if kernels::deposits() => two_c_fast(p, row_bytes, rows, q, out),
            _ => two_c(p, row_bytes, rows, q, out),
        }
    }
}
