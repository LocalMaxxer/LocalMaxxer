use crate::quant;
use crate::simd::*;
use std::sync::OnceLock;

pub struct Q8Act {
    pub q: Vec<i8>,
    pub d: Vec<f32>,
    pub sum: Vec<i32>,
}

pub fn quantize(x: &[f32]) -> Q8Act {
    let nb = x.len() / 32;
    let mut q = vec![0i8; nb * 32];
    let mut d = vec![0f32; nb];
    let mut sum = vec![0i32; nb];
    for b in 0..nb {
        let blk = &x[b * 32..b * 32 + 32];
        let amax = blk.iter().fold(0f32, |m, v| m.max(v.abs()));
        let scale = amax / 127.0;
        let inv = if scale > 0.0 { 1.0 / scale } else { 0.0 };
        let mut s = 0i32;
        for i in 0..32 {
            let v = (blk[i] * inv).round().clamp(-127.0, 127.0) as i8;
            q[b * 32 + i] = v;
            s += v as i32;
        }
        d[b] = scale;
        sum[b] = s;
    }
    Q8Act { q, d, sum }
}

pub struct Q8K {
    pub q: Vec<i8>,
    pub d: Vec<f32>,
    pub bsum: Vec<i16>,
}

pub fn quantize_k(x: &[f32]) -> Q8K {
    if has_avx2() {
        return unsafe { quantize_k_avx2(x) };
    }
    let nsb = x.len() / 256;
    let mut q = vec![0i8; nsb * 256];
    let mut d = vec![0f32; nsb];
    let mut bsum = vec![0i16; nsb * 8];
    for sb in 0..nsb {
        let blk = &x[sb * 256..sb * 256 + 256];
        let amax = blk.iter().fold(0f32, |m, v| m.max(v.abs()));
        let scale = amax / 127.0;
        let inv = if scale > 0.0 { 1.0 / scale } else { 0.0 };
        for j in 0..8 {
            let mut s = 0i32;
            for i in 0..32 {
                let v = (blk[j * 32 + i] * inv).round().clamp(-127.0, 127.0) as i8;
                q[sb * 256 + j * 32 + i] = v;
                s += v as i32;
            }
            bsum[sb * 8 + j] = s as i16;
        }
        d[sb] = scale;
    }
    Q8K { q, d, bsum }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn quantize_k_avx2(x: &[f32]) -> Q8K {
    let nsb = x.len() / 256;
    let mut q = vec![0i8; nsb * 256];
    let mut d = vec![0f32; nsb];
    let mut bsum = vec![0i16; nsb * 8];
    let abs = _mm256_set1_ps(-0.0);
    let perm = _mm256_setr_epi32(0, 4, 1, 5, 2, 6, 3, 7);
    for sb in 0..nsb {
        let p = x.as_ptr().add(sb * 256);
        let mut mx = _mm256_setzero_ps();
        for i in 0..32 {
            mx = _mm256_max_ps(mx, _mm256_andnot_ps(abs, _mm256_loadu_ps(p.add(i * 8))));
        }
        let m = _mm_max_ps(_mm256_castps256_ps128(mx), _mm256_extractf128_ps(mx, 1));
        let m = _mm_max_ps(m, _mm_movehl_ps(m, m));
        let m = _mm_max_ss(m, _mm_shuffle_ps(m, m, 1));
        let scale = _mm_cvtss_f32(m) / 127.0;
        let inv = _mm256_set1_ps(if scale > 0.0 { 1.0 / scale } else { 0.0 });
        for j in 0..8 {
            let b = p.add(j * 32);
            let a0 = _mm256_cvtps_epi32(_mm256_mul_ps(_mm256_loadu_ps(b), inv));
            let a1 = _mm256_cvtps_epi32(_mm256_mul_ps(_mm256_loadu_ps(b.add(8)), inv));
            let a2 = _mm256_cvtps_epi32(_mm256_mul_ps(_mm256_loadu_ps(b.add(16)), inv));
            let a3 = _mm256_cvtps_epi32(_mm256_mul_ps(_mm256_loadu_ps(b.add(24)), inv));
            let s = _mm256_add_epi32(_mm256_add_epi32(a0, a1), _mm256_add_epi32(a2, a3));
            let s = _mm_add_epi32(_mm256_castsi256_si128(s), _mm256_extracti128_si256(s, 1));
            let s = _mm_add_epi32(s, _mm_shuffle_epi32(s, 0x4E));
            let s = _mm_add_epi32(s, _mm_shuffle_epi32(s, 0xB1));
            bsum[sb * 8 + j] = _mm_cvtsi128_si32(s) as i16;
            let v = _mm256_packs_epi16(_mm256_packs_epi32(a0, a1), _mm256_packs_epi32(a2, a3));
            _mm256_storeu_si256(q.as_mut_ptr().add(sb * 256 + j * 32) as *mut __m256i, _mm256_permutevar8x32_epi32(v, perm));
        }
        d[sb] = scale;
    }
    Q8K { q, d, bsum }
}

pub fn k_path(ty: u32, cols: usize) -> bool {
    matches!(ty, 10 | 11 | 12 | 13 | 14 | 16 | 17 | 18 | 19 | 21 | 22 | 23 | 41 | 42 | 142 | 143) && cols % 256 == 0 && has_avx2() && !exact()
}

fn exact() -> bool {
    static EXACT: OnceLock<bool> = OnceLock::new();
    *EXACT.get_or_init(|| std::env::var("LMX_EXACT").is_ok())
}

macro_rules! dispatch_k {
    ($ty:expr, $n:literal, $row:expr, $qx:expr) => {
        match $ty {
            10 => dot_q2k_n::<$n>($row, $qx),
            11 => dot_q3k_n::<$n>($row, $qx),
            12 => dot_q4k_q8k_n::<$n>($row, $qx),
            13 => dot_q5k_q8k_n::<$n>($row, $qx),
            14 => dot_q6k_q8k_n::<$n>($row, $qx),
            16 => dot_iq2xxs_n::<$n>($row, $qx),
            17 => dot_iq2xs_n::<$n>($row, $qx),
            22 => dot_iq2s_n::<$n>($row, $qx),
            19 => dot_iq1s_n::<$n>($row, $qx),
            18 => dot_iq3xxs_n::<$n>($row, $qx),
            21 => dot_iq3s_n::<$n>($row, $qx),
            41 => dot_low_n::<$n, 41>($row, $qx),
            42 => dot_low_n::<$n, 42>($row, $qx),
            142 => dot_low_n::<$n, 142>($row, $qx),
            143 => dot_tern_n::<$n>($row, $qx),
            _ => dot_iq4xs_n::<$n>($row, $qx),
        }
    };
}

pub fn dot_k(ty: u32, row: &[u8], qx: &Q8K) -> f32 {
    unsafe { dispatch_k!(ty, 1, row, [qx])[0] }
}

pub fn dot_k_multi(ty: u32, row: &[u8], qxs: &[&Q8K], out: &mut [f32]) {
    let n = qxs.len();
    let mut i = 0;
    unsafe {
        while i + 8 <= n && matches!(ty, 17..=23) {
            out[i..i + 8].copy_from_slice(&dispatch_k!(ty, 8, row, std::array::from_fn(|k| qxs[i + k])));
            i += 8;
        }
        while i + 4 <= n {
            out[i..i + 4].copy_from_slice(&dispatch_k!(ty, 4, row, [qxs[i], qxs[i + 1], qxs[i + 2], qxs[i + 3]]));
            i += 4;
        }
        match n - i {
            3 => out[i..i + 3].copy_from_slice(&dispatch_k!(ty, 3, row, [qxs[i], qxs[i + 1], qxs[i + 2]])),
            2 => out[i..i + 2].copy_from_slice(&dispatch_k!(ty, 2, row, [qxs[i], qxs[i + 1]])),
            1 => out[i] = dispatch_k!(ty, 1, row, [qxs[i]])[0],
            _ => {}
        }
    }
}

pub fn dot_deep(ty: u32, row: &[u8], qxs: &[&Q8K], out: &mut [f32]) {
    if ty != 16 {
        return dot_k_multi(ty, row, qxs, out);
    }
    for (x, o) in qxs.chunks(4).zip(out.chunks_mut(4)) {
        unsafe {
            match *x {
                [a] => o[..1].copy_from_slice(&dot_iq2xxs_masked(row, [a])),
                [a, b] => o[..2].copy_from_slice(&dot_iq2xxs_masked(row, [a, b])),
                [a, b, c] => o[..3].copy_from_slice(&dot_iq2xxs_masked(row, [a, b, c])),
                [a, b, c, d] => o[..4].copy_from_slice(&dot_iq2xxs_masked(row, [a, b, c, d])),
                _ => {}
            }
        }
    }
}

const PLACE: [usize; 8] = [0, 1, 4, 5, 2, 3, 6, 7];

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn dot_iq2xxs_masked<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let g = crate::iqgrid::IQ2XXS_GRID.as_ptr();
    let xq: [*const i8; N] = std::array::from_fn(|t| qx[t].q.as_ptr());
    let xd: [*const f32; N] = std::array::from_fn(|t| qx[t].d.as_ptr());
    let mut acc = [_mm256_setzero_ps(); N];
    let odd = _mm256_broadcastsi128_si256(_mm_setr_epi8(0, -128, -128, 0, -128, 0, 0, -128, -128, 0, 0, -128, 0, -128, -128, 0));
    let nib = _mm256_set1_epi8(15);
    let spread = _mm256_setr_epi8(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3);
    let bits = _mm256_set1_epi64x(0x8040_2010_0804_0201u64 as i64);
    let one = _mm256_set1_epi8(1);
    let mut m = [0i32; 8];
    for sb in 0..row.len() / 66 {
        let b = row.as_ptr().add(sb * 66);
        _mm_prefetch(b.add(512) as *const i8, _MM_HINT_T0);
        let d = 0.125 * _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(rd16p(b) as i32)));
        let s = _mm256_castps_si256(_mm256_shuffle_ps(_mm256_loadu_ps(b.add(2) as *const f32), _mm256_loadu_ps(b.add(34) as *const f32), 0xDD));
        let a = _mm256_or_si256(_mm256_and_si256(s, _mm256_set1_epi32(0x7F)), _mm256_and_si256(_mm256_slli_epi32(s, 1), _mm256_set1_epi32(0x7F00)));
        let c = _mm256_or_si256(_mm256_and_si256(_mm256_slli_epi32(s, 2), _mm256_set1_epi32(0x7F0000)), _mm256_and_si256(_mm256_slli_epi32(s, 3), _mm256_set1_epi32(0x7F000000)));
        let x = _mm256_or_si256(a, c);
        let p = _mm256_xor_si256(_mm256_shuffle_epi8(odd, _mm256_and_si256(x, nib)), _mm256_shuffle_epi8(odd, _mm256_and_si256(_mm256_srli_epi16(x, 4), nib)));
        _mm256_storeu_si256(m.as_mut_ptr() as *mut __m256i, _mm256_or_si256(x, p));
        let mut sumi = [_mm256_setzero_si256(); N];
        for ib in 0..8usize {
            let q = b.add(2 + 8 * ib);
            let lo = _mm_loadh_pd(_mm_load_sd(g.add(*q as usize) as *const f64), g.add(*q.add(1) as usize) as *const f64);
            let hi = _mm_loadh_pd(_mm_load_sd(g.add(*q.add(2) as usize) as *const f64), g.add(*q.add(3) as usize) as *const f64);
            let w = _mm256_castpd_si256(_mm256_insertf128_pd(_mm256_castpd128_pd256(lo), hi, 1));
            let kv = _mm256_set1_epi16(2 * (*q.add(7) >> 4) as i16 + 1);
            let s = _mm256_shuffle_epi8(_mm256_set1_epi32(*m.get_unchecked(PLACE[ib])), spread);
            let s = _mm256_or_si256(_mm256_cmpeq_epi8(_mm256_and_si256(s, bits), bits), one);
            for t in 0..N {
                let x = _mm256_loadu_si256(xq[t].add(sb * 256 + 32 * ib) as *const __m256i);
                sumi[t] = _mm256_add_epi32(sumi[t], dot_scaled!(w, _mm256_sign_epi8(x, s), kv));
            }
        }
        for t in 0..N {
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * *xd[t].add(sb)), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
        }
    }
    std::array::from_fn(|t| hsum(acc[t]))
}

const fn sign_mask(s: u32) -> u64 {
    let mut v = 0u64;
    let mut j = 0;
    while j < 8 {
        let b: u64 = if (s >> j) & 1 == 1 { 0xFF } else { 0x01 };
        v |= b << (8 * j);
        j += 1;
    }
    v
}

static SIGN_K: [u64; 128] = {
    let mut t = [0u64; 128];
    let mut i = 0;
    while i < 128 {
        t[i] = sign_mask(i as u32 | (((i as u32).count_ones() & 1) << 7));
        i += 1;
    }
    t
};

static SIGN_R: [u64; 256] = {
    let mut t = [0u64; 256];
    let mut i = 0;
    while i < 256 {
        t[i] = sign_mask(i as u32);
        i += 1;
    }
    t
};

#[inline(always)]
unsafe fn signs_k(ss: u32) -> __m256i {
    _mm256_set_epi64x(SIGN_K[((ss >> 21) & 127) as usize] as i64, SIGN_K[((ss >> 14) & 127) as usize] as i64, SIGN_K[((ss >> 7) & 127) as usize] as i64, SIGN_K[(ss & 127) as usize] as i64)
}

#[inline(always)]
unsafe fn signs_r(s: u32) -> __m256i {
    _mm256_set_epi64x(SIGN_R[(s >> 24) as usize] as i64, SIGN_R[((s >> 16) & 255) as usize] as i64, SIGN_R[((s >> 8) & 255) as usize] as i64, SIGN_R[(s & 255) as usize] as i64)
}

#[inline(always)]
unsafe fn rd32(p: *const u8) -> u32 {
    std::ptr::read_unaligned(p as *const u32)
}

#[inline(always)]
unsafe fn rd16p(p: *const u8) -> u16 {
    std::ptr::read_unaligned(p as *const u16)
}

#[inline(always)]
unsafe fn two_scales(lo: i16, hi: i16) -> __m256i {
    _mm256_set_m128i(_mm_set1_epi16(hi), _mm_set1_epi16(lo))
}

macro_rules! iq_dot {
    ($name:ident, $bsz:expr, $dmul:expr, |$b:ident, $ib:ident| $decode:block) => {
        iq_dot!($name, $bsz, $dmul, 0, |$b, $ib| $decode);
    };
    ($name:ident, $bsz:expr, $dmul:expr, $dat:expr, |$b:ident, $ib:ident| $decode:block) => {
        #[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
        unsafe fn $name<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
            let nsb = row.len() / $bsz;
            let mut acc = [_mm256_setzero_ps(); N];
            let p = row.as_ptr();
            for sb in 0..nsb {
                let $b = p.add(sb * $bsz);
                let d = quant::f16_to_f32(rd16p($b.add($dat))) * $dmul;
                let mut sumi = [_mm256_setzero_si256(); N];
                for $ib in 0..8usize {
                    let (w, sg, sc): (__m256i, __m256i, __m256i) = $decode;
                    for t in 0..N {
                        let x = _mm256_loadu_si256(qx[t].q.as_ptr().add(sb * 256 + 32 * $ib) as *const __m256i);
                        let pr = dot_scaled!(w, _mm256_sign_epi8(x, sg), sc);
                        sumi[t] = _mm256_add_epi32(sumi[t], pr);
                    }
                }
                for t in 0..N {
                    acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * *qx[t].d.get_unchecked(sb)), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
                }
            }
            let mut out = [0f32; N];
            for t in 0..N {
                out[t] = hsum(acc[t]);
            }
            out
        }
    };
}

pub static IQ1_CODES: [u64; 2048] = {
    let mut t = [0u64; 2048];
    let mut i = 0;
    while i < 2048 {
        let mut v = 0u64;
        let mut j = 0;
        while j < 8 {
            let b: u64 = match (crate::iq1grid::IQ1_PACKED[i] >> (2 * j)) & 3 {
                0 => 0,
                1 => 1,
                _ => 2,
            };
            v |= b << (8 * j);
            j += 1;
        }
        t[i] = v;
        i += 1;
    }
    t
};

macro_rules! iq1_dot {
    ($name:ident, $feat:literal, |$b:ident, $pair:ident| $index:block) => {
        #[cfg_attr(target_arch = "x86_64", target_feature(enable = $feat))]
        unsafe fn $name<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
            let g = IQ1_CODES.as_ptr();
            let xq: [*const i8; N] = std::array::from_fn(|t| qx[t].q.as_ptr());
            let xd: [*const f32; N] = std::array::from_fn(|t| qx[t].d.as_ptr());
            let xb: [*const i16; N] = std::array::from_fn(|t| qx[t].bsum.as_ptr());
            let mut acc = [_mm256_setzero_ps(); N];
            let mut accd = [_mm_setzero_ps(); N];
            let seven = _mm_set1_epi16(7);
            let one = _mm_set1_epi16(1);
            for sb in 0..row.len() / 50 {
                let $b = row.as_ptr().add(sb * 50);
                _mm_prefetch($b.add(512) as *const i8, _MM_HINT_T0);
                let d = _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(rd16p($b) as i32)));
                let qh = _mm_loadu_si128($b.add(34) as *const __m128i);
                let s = _mm_and_si128(_mm_srli_epi16(qh, 12), seven);
                let s = _mm_add_epi16(_mm_add_epi16(s, s), one);
                let sd = _mm_sub_epi16(_mm_sign_epi16(s, _mm_or_si128(qh, one)), _mm_slli_epi16(s, 3));
                let sw = _mm256_broadcastsi128_si256(s);
                let mut sumi = [_mm256_setzero_si256(); N];
                for $pair in 0..4usize {
                    let ix: [u64; 2] = $index;
                    for (j, v) in ix.into_iter().enumerate() {
                        let a = _mm_loadh_pd(_mm_load_sd(g.add((v & 0xFFFF) as usize) as *const f64), g.add((v >> 16 & 0xFFFF) as usize) as *const f64);
                        let c = _mm_loadh_pd(_mm_load_sd(g.add((v >> 32 & 0xFFFF) as usize) as *const f64), g.add((v >> 48) as usize) as *const f64);
                        let w = _mm256_castpd_si256(_mm256_insertf128_pd(_mm256_castpd128_pd256(a), c, 1));
                        let k = 2 * $pair + j;
                        let sc = _mm256_shuffle_epi8(sw, _mm256_set1_epi16(((2 * k + 1) << 8 | 2 * k) as i16));
                        for t in 0..N {
                            let x = _mm256_loadu_si256(xq[t].add(sb * 256 + 32 * k) as *const __m256i);
                            sumi[t] = _mm256_add_epi32(sumi[t], dot_scaled!(w, x, sc));
                        }
                    }
                }
                for t in 0..N {
                    let dx = d * *xd[t].add(sb);
                    acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(dx), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
                    let bs = _mm_loadu_si128(xb[t].add(sb * 8) as *const __m128i);
                    accd[t] = _mm_fmadd_ps(_mm_set1_ps(0.125 * dx), _mm_cvtepi32_ps(_mm_madd_epi16(sd, bs)), accd[t]);
                }
            }
            let mut out = [0f32; N];
            for t in 0..N {
                let m = accd[t];
                let m = _mm_add_ps(m, _mm_movehl_ps(m, m));
                let m = _mm_add_ss(m, _mm_shuffle_ps(m, m, 1));
                out[t] = hsum(acc[t]) + _mm_cvtss_f32(m);
            }
            out
        }
    };
}

#[cfg(target_arch = "x86_64")]
const LOWS: u64 = 0x00FF_00FF_00FF_00FF;
#[cfg(target_arch = "x86_64")]
const HIGHS: u64 = 0x0700_0700_0700_0700;

#[cfg(target_arch = "x86_64")]
iq1_dot!(dot_iq1s_deposit, "avx2,fma,f16c,bmi2", |b, k| {
    let q = std::ptr::read_unaligned(b.add(2 + 8 * k) as *const u64);
    let h = rd32(b.add(34 + 4 * k)) as u64;
    [_pdep_u64(h & 0xFFF, HIGHS) | _pdep_u64(q & 0xFFFF_FFFF, LOWS), _pdep_u64(h >> 16 & 0xFFF, HIGHS) | _pdep_u64(q >> 32, LOWS)]
});

iq1_dot!(dot_iq1s_shuffle, "avx2,fma,f16c", |b, k| {
    let q = _mm_cvtepu8_epi16(_mm_loadl_epi64(b.add(2 + 8 * k) as *const __m128i));
    let hh = _mm_shuffle_epi8(_mm_cvtsi32_si128(rd32(b.add(34 + 4 * k)) as i32), _mm_setr_epi8(0, 1, 0, 1, 0, 1, 0, 1, 2, 3, 2, 3, 2, 3, 2, 3));
    let up = _mm_mullo_epi16(hh, _mm_set1_epi64x(0x0002_0004_0020_0100));
    let h = _mm_and_si128(_mm_blend_epi16(up, _mm_srli_epi16(hh, 1), 0x88), _mm_set1_epi16(0x700));
    let v = _mm_or_si128(q, h);
    [_mm_cvtsi128_si64(v) as u64, _mm_extract_epi64(v, 1) as u64]
});

#[cfg(target_arch = "x86_64")]
pub fn deposits() -> bool {
    static BEST: OnceLock<bool> = OnceLock::new();
    *BEST.get_or_init(|| {
        if !is_x86_feature_detected!("bmi2") {
            return false;
        }
        let row: Vec<u8> = (0..1000u32).map(|i| (i.wrapping_mul(2654435761) >> 24) as u8).collect();
        let x: Vec<f32> = (0..5120).map(|i| (i % 97) as f32 - 48.0).collect();
        let q = quantize_k(&x);
        let mut best = [f64::MAX; 2];
        for _ in 0..12 {
            for (way, b) in best.iter_mut().enumerate() {
                let t = std::time::Instant::now();
                for _ in 0..40 {
                    std::hint::black_box(unsafe { if way == 0 { dot_iq1s_shuffle::<1>(&row, [&q]) } else { dot_iq1s_deposit::<1>(&row, [&q]) } });
                }
                *b = b.min(t.elapsed().as_secs_f64());
            }
        }
        best[1] < best[0]
    })
}

unsafe fn dot_iq1s_n<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    #[cfg(target_arch = "x86_64")]
    if deposits() {
        return dot_iq1s_deposit::<N>(row, qx);
    }
    dot_iq1s_shuffle::<N>(row, qx)
}

pub fn dot_ff(a: &[f32], b: &[f32]) -> f32 {
    unsafe { dot_ff_avx(a, b) }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_ff_avx(a: &[f32], b: &[f32]) -> f32 {
    let n = a.len().min(b.len());
    let (p, q) = (a.as_ptr(), b.as_ptr());
    let mut s = [_mm256_setzero_ps(); 4];
    let mut i = 0;
    while i + 32 <= n {
        for k in 0..4 {
            s[k] = _mm256_fmadd_ps(_mm256_loadu_ps(p.add(i + 8 * k)), _mm256_loadu_ps(q.add(i + 8 * k)), s[k]);
        }
        i += 32;
    }
    let mut r = hsum(_mm256_add_ps(_mm256_add_ps(s[0], s[1]), _mm256_add_ps(s[2], s[3])));
    while i < n {
        r += *p.add(i) * *q.add(i);
        i += 1;
    }
    r
}

pub fn axpy(a: f32, x: &[f32], y: &mut [f32]) {
    unsafe { axpy_avx(a, x, y) }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn axpy_avx(a: f32, x: &[f32], y: &mut [f32]) {
    let n = x.len().min(y.len());
    let v = _mm256_set1_ps(a);
    let mut i = 0;
    while i + 8 <= n {
        let o = y.as_mut_ptr().add(i);
        _mm256_storeu_ps(o, _mm256_fmadd_ps(v, _mm256_loadu_ps(x.as_ptr().add(i)), _mm256_loadu_ps(o)));
        i += 8;
    }
    while i < n {
        y[i] += a * x[i];
        i += 1;
    }
}

iq_dot!(dot_q3k_n, 110, 1.0, 108, |b, ib| {
    let q = _mm256_loadu_si256(b.add(32 + 32 * (ib / 4)) as *const __m256i);
    let low = _mm256_and_si256(_mm256_srl_epi16(q, _mm_cvtsi32_si128((2 * (ib % 4)) as i32)), _mm256_set1_epi8(3));
    let bit = _mm256_set1_epi8((1u8 << ib) as i8);
    let set = _mm256_cmpeq_epi8(_mm256_and_si256(_mm256_loadu_si256(b as *const __m256i), bit), bit);
    let four = _mm256_set1_epi8(4);
    let v = _mm256_sub_epi8(low, _mm256_xor_si256(four, _mm256_and_si256(set, four)));
    let sc = |j: usize| {
        let raw = *b.add(96 + j % 8) as i16;
        let lo = if j < 8 { raw & 15 } else { raw >> 4 };
        (lo | ((*b.add(104 + j % 4) as i16 >> (2 * (j / 4))) & 3) << 4) - 32
    };
    (_mm256_sign_epi8(v, v), v, two_scales(sc(2 * ib), sc(2 * ib + 1)))
});

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_tern_n<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let zero = _mm256_setzero_si256();
    let (flip, two, first, second) = (_mm256_set1_epi8(-128), _mm256_set1_epi8(2), _mm256_set1_epi8(-42), _mm256_set1_epi8(43));
    let one = _mm256_set1_epi16(1);
    let mut acc = [_mm256_setzero_ps(); N];
    let mut off = [0f32; N];
    let pair = |a: *const u8, b: *const u8| _mm256_set_m128i(_mm_loadu_si128(b as *const __m128i), _mm_loadu_si128(a as *const __m128i));
    for sb in 0..row.len() / 56 {
        let b = row.as_ptr().add(sb * 56);
        let (d0, d1) = (quant::f16_to_f32(rd16p(b.add(26))), quant::f16_to_f32(rd16p(b.add(54))));
        let mut s = [zero; N];
        let mut x = pair(b, b.add(28));
        for n in 0..5 {
            let y = _mm256_xor_si256(x, flip);
            let w = _mm256_add_epi8(two, _mm256_add_epi8(_mm256_cmpgt_epi8(first, y), _mm256_cmpgt_epi8(second, y)));
            x = _mm256_add_epi8(x, _mm256_add_epi8(x, x));
            for t in 0..N {
                let q = qx[t].q.as_ptr().add(sb * 256 + n * 16) as *const u8;
                s[t] = _mm256_add_epi16(s[t], _mm256_maddubs_epi16(w, pair(q, q.add(128))));
            }
        }
        let order = _mm256_broadcastsi128_si256(_mm_setr_epi8(4, 5, 6, 7, 8, 9, 10, 11, -1, -1, -1, -1, 12, 13, -1, -1));
        let mut x = pair(b.add(12), b.add(40));
        for n in 0..5 {
            let y = _mm256_xor_si256(x, flip);
            let w = _mm256_add_epi8(two, _mm256_add_epi8(_mm256_cmpgt_epi8(first, y), _mm256_cmpgt_epi8(second, y)));
            let w = _mm256_shuffle_epi8(w, order);
            x = _mm256_add_epi8(x, _mm256_add_epi8(x, x));
            for t in 0..N {
                let q = qx[t].q.as_ptr().add(sb * 256) as *const u8;
                let side = |q: *const u8| {
                    let tail = if n < 4 { rd16p(q.add(120 + 2 * n)) as i64 } else { 0 };
                    _mm_set_epi64x(tail << 32, std::ptr::read_unaligned(q.add(80 + 8 * n) as *const i64))
                };
                let q = _mm256_set_m128i(side(q.add(128)), side(q));
                s[t] = _mm256_add_epi16(s[t], _mm256_maddubs_epi16(w, q));
            }
        }
        for t in 0..N {
            let dx = *qx[t].d.get_unchecked(sb);
            let sums = &qx[t].bsum[sb * 8..sb * 8 + 8];
            let low = |r: std::ops::Range<usize>| sums[r].iter().map(|v| *v as i32).sum::<i32>() as f32;
            off[t] += dx * (d0 * low(0..4) + d1 * low(4..8));
            let ds = _mm256_set_m128(_mm_set1_ps(d1 * dx), _mm_set1_ps(d0 * dx));
            acc[t] = _mm256_fmadd_ps(ds, _mm256_cvtepi32_ps(_mm256_madd_epi16(s[t], one)), acc[t]);
        }
    }
    std::array::from_fn(|t| hsum(acc[t]) - off[t])
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn unpack_low<const T: u32>(b: *const u8, size: usize, to: *mut u8) {
    if T == 41 {
        for i in 0..16 {
            let v = (*b.add(2 + i) as u64).wrapping_mul(0x0101_0101_0101_0101) & 0x8040_2010_0804_0201;
            let v = (v + 0x7f7f_7f7f_7f7f_7f7f) >> 7 & 0x0101_0101_0101_0101;
            std::ptr::write_unaligned(to.add(8 * i) as *mut u64, v.to_le());
        }
    } else {
        for i in 0..size / 4 {
            let v = *b.add(2 + i) as u32;
            let v = (v | v << 6 | v << 12 | v << 18) & 0x0303_0303;
            std::ptr::write_unaligned(to.add(4 * i) as *mut u32, v.to_le());
        }
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_low_n<const N: usize, const T: u32>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let (size, bytes) = match T {
        41 => (128, 18),
        42 => (64, 18),
        _ => (128, 34),
    };
    let (blocks, per) = (row.len() / bytes, 1024 / size);
    let twice = if T == 41 { 2.0 } else { 1.0 };
    let one = _mm256_set1_epi16(1);
    let mut acc = [_mm256_setzero_ps(); N];
    let mut off = [0f32; N];
    let mut w = [0u8; 1024];
    for b0 in (0..blocks).step_by(per) {
        let many = per.min(blocks - b0);
        for i in 0..many {
            unpack_low::<T>(row.as_ptr().add((b0 + i) * bytes), size, w.as_mut_ptr().add(i * size));
        }
        for i in 0..many {
            let d = quant::f16_to_f32(rd16p(row.as_ptr().add((b0 + i) * bytes)));
            let at = (b0 + i) * size;
            for t in 0..N {
                let mut s = _mm256_setzero_si256();
                let mut low = 0i32;
                for j in 0..size / 32 {
                    let v = _mm256_loadu_si256(w.as_ptr().add(i * size + j * 32) as *const __m256i);
                    let x = _mm256_loadu_si256(qx[t].q.as_ptr().add(at + j * 32) as *const __m256i);
                    s = _mm256_add_epi32(s, dot_scaled!(v, x, one));
                    low += *qx[t].bsum.get_unchecked(at / 32 + j) as i32;
                }
                let dx = d * *qx[t].d.get_unchecked(at / 256);
                acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(dx * twice), _mm256_cvtepi32_ps(s), acc[t]);
                off[t] += dx * low as f32;
            }
        }
    }
    std::array::from_fn(|t| hsum(acc[t]) - off[t])
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_q2k_n<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let mut acc = [_mm256_setzero_ps(); N];
    let three = _mm256_set1_epi8(3);
    let one = _mm256_set1_epi8(1);
    for sb in 0..row.len() / 84 {
        let b = row.as_ptr().add(sb * 84);
        let (d, dmin) = (quant::f16_to_f32(rd16p(b.add(80))), quant::f16_to_f32(rd16p(b.add(82))));
        let mut sumi = [_mm256_setzero_si256(); N];
        let mut summ = [_mm256_setzero_si256(); N];
        for ib in 0..8usize {
            let q = _mm256_loadu_si256(b.add(16 + 32 * (ib / 4)) as *const __m256i);
            let w = _mm256_and_si256(_mm256_srl_epi16(q, _mm_cvtsi32_si128((2 * (ib % 4)) as i32)), three);
            let (s0, s1) = (*b.add(2 * ib) as i16, *b.add(2 * ib + 1) as i16);
            let sc = two_scales(s0 & 15, s1 & 15);
            let mn = two_scales(s0 >> 4, s1 >> 4);
            for t in 0..N {
                let x = _mm256_loadu_si256(qx[t].q.as_ptr().add(sb * 256 + 32 * ib) as *const __m256i);
                sumi[t] = _mm256_add_epi32(sumi[t], dot_scaled!(w, x, sc));
                summ[t] = _mm256_add_epi32(summ[t], dot_scaled!(one, x, mn));
            }
        }
        for t in 0..N {
            let dx = *qx[t].d.get_unchecked(sb);
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * dx), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(-dmin * dx), _mm256_cvtepi32_ps(summ[t]), acc[t]);
        }
    }
    std::array::from_fn(|t| hsum(acc[t]))
}

iq_dot!(dot_iq2xxs_n, 66, 0.125, |b, ib| {
    let q = b.add(2 + 8 * ib);
    let (idx, ss) = (rd32(q), rd32(q.add(4)));
    let g = &crate::iqgrid::IQ2XXS_GRID;
    let w = _mm256_set_epi64x(g[(idx >> 24) as usize] as i64, g[((idx >> 16) & 255) as usize] as i64, g[((idx >> 8) & 255) as usize] as i64, g[(idx & 255) as usize] as i64);
    (w, signs_k(ss), _mm256_set1_epi16((2 * (ss >> 28) + 1) as i16))
});

iq_dot!(dot_iq2xs_n, 74, 0.125, |b, ib| {
    let q = b.add(2 + 8 * ib);
    let (q0, q1, q2, q3) = (rd16p(q), rd16p(q.add(2)), rd16p(q.add(4)), rd16p(q.add(6)));
    let g = &crate::iqgrid::IQ2XS_GRID;
    let w = _mm256_set_epi64x(g[(q3 & 511) as usize] as i64, g[(q2 & 511) as usize] as i64, g[(q1 & 511) as usize] as i64, g[(q0 & 511) as usize] as i64);
    let sg = _mm256_set_epi64x(SIGN_K[(q3 >> 9) as usize] as i64, SIGN_K[(q2 >> 9) as usize] as i64, SIGN_K[(q1 >> 9) as usize] as i64, SIGN_K[(q0 >> 9) as usize] as i64);
    let sc = *b.add(66 + ib);
    (w, sg, two_scales(2 * (sc & 15) as i16 + 1, 2 * (sc >> 4) as i16 + 1))
});

iq_dot!(dot_iq2s_n, 82, 0.125, |b, ib| {
    let qs = b.add(2 + 4 * ib);
    let h = *b.add(66 + ib) as usize;
    let g = &crate::iqgrid::IQ2S_GRID;
    let gi = |l: usize| *qs.add(l) as usize | ((h << (8 - 2 * l)) & 0x300);
    let w = _mm256_set_epi64x(g[gi(3)] as i64, g[gi(2)] as i64, g[gi(1)] as i64, g[gi(0)] as i64);
    let sc = *b.add(74 + ib);
    (w, signs_r(rd32(b.add(34 + 4 * ib))), two_scales(2 * (sc & 15) as i16 + 1, 2 * (sc >> 4) as i16 + 1))
});

iq_dot!(dot_iq3xxs_n, 98, 0.25, |b, ib| {
    let qs = b.add(2 + 8 * ib);
    let aux = rd32(b.add(66 + 4 * ib));
    let g = &crate::iqgrid::IQ3XXS_GRID;
    let gv = |k: usize| g[*qs.add(k) as usize] as i32;
    let w = _mm256_set_epi32(gv(7), gv(6), gv(5), gv(4), gv(3), gv(2), gv(1), gv(0));
    (w, signs_k(aux), _mm256_set1_epi16((2 * (aux >> 28) + 1) as i16))
});

iq_dot!(dot_iq3s_n, 110, 1.0, |b, ib| {
    let qs = b.add(2 + 8 * ib);
    let h = *b.add(66 + ib) as usize;
    let g = &crate::iqgrid::IQ3S_GRID;
    let gv = |k: usize| g[*qs.add(k) as usize | ((h << (8 - k)) & 256)] as i32;
    let w = _mm256_set_epi32(gv(7), gv(6), gv(5), gv(4), gv(3), gv(2), gv(1), gv(0));
    let sc = *b.add(106 + ib / 2);
    let nib = if ib % 2 == 0 { sc & 15 } else { sc >> 4 };
    (w, signs_r(rd32(b.add(74 + 4 * ib))), _mm256_set1_epi16(2 * nib as i16 + 1))
});

iq_dot!(dot_iq4xs_n, 136, 1.0, |b, ib| {
    let sh = rd16p(b.add(2)) as u32;
    let sl = *b.add(4 + ib / 2) as u32;
    let ls = ((sl >> (4 * (ib % 2))) & 15) | (((sh >> (2 * ib)) & 3) << 4);
    let q = _mm_loadu_si128(b.add(8 + 16 * ib) as *const __m128i);
    let m4 = _mm_set1_epi8(15);
    let idx = _mm256_set_m128i(_mm_and_si128(_mm_srli_epi16(q, 4), m4), _mm_and_si128(q, m4));
    let tbl = _mm256_broadcastsi128_si256(_mm_loadu_si128(quant::KVALUES_IQ4NL.as_ptr() as *const __m128i));
    let v = _mm256_shuffle_epi8(tbl, idx);
    (_mm256_sign_epi8(v, v), v, _mm256_set1_epi16(ls as i16 - 32))
});

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn dot_q5k_q8k_n<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let nsb = row.len() / 176;
    let mask = _mm256_set1_epi8(0x0F);
    let one = _mm256_set1_epi8(1);
    let mut acc = [_mm256_setzero_ps(); N];
    let mut accm = [_mm_setzero_ps(); N];
    let p = row.as_ptr();
    let mut sarr = [0i16; 8];
    for sb in 0..nsb {
        let b = p.add(sb * 176);
        let dd = _mm_cvtph_ps(_mm_cvtsi32_si128(rd32(b) as i32));
        let d = _mm_cvtss_f32(dd);
        let dmin = _mm_cvtss_f32(_mm_shuffle_ps(dd, dd, 1));
        let (u0, u1, u2) = (rd32(b.add(4)), rd32(b.add(8)), rd32(b.add(12)));
        let sc_lo = u0 & 0x3f3f3f3f;
        let sc_hi = (u2 & 0x0f0f0f0f) | (((u0 >> 6) & 0x03030303) << 4);
        let mn_lo = u1 & 0x3f3f3f3f;
        let mn_hi = ((u2 >> 4) & 0x0f0f0f0f) | (((u1 >> 6) & 0x03030303) << 4);
        _mm_storeu_si128(sarr.as_mut_ptr() as *mut __m128i, _mm_cvtepu8_epi16(_mm_set_epi32(0, 0, sc_hi as i32, sc_lo as i32)));
        let mins = _mm_cvtepu8_epi16(_mm_set_epi32(0, 0, mn_hi as i32, mn_lo as i32));
        let qh = _mm256_loadu_si256(b.add(16) as *const __m256i);
        let qs = b.add(48);
        let mut sumi = [_mm256_setzero_si256(); N];
        for j in 0..4 {
            let q = _mm256_loadu_si256(qs.add(32 * j) as *const __m256i);
            let h0 = _mm256_slli_epi16(_mm256_and_si256(_mm256_srl_epi16(qh, _mm_cvtsi32_si128((2 * j) as i32)), one), 4);
            let h1 = _mm256_slli_epi16(_mm256_and_si256(_mm256_srl_epi16(qh, _mm_cvtsi32_si128((2 * j + 1) as i32)), one), 4);
            let lo = _mm256_or_si256(_mm256_and_si256(q, mask), h0);
            let hi = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(q, 4), mask), h1);
            let s0 = _mm256_set1_epi16(sarr[2 * j]);
            let s1 = _mm256_set1_epi16(sarr[2 * j + 1]);
            for t in 0..N {
                let xq = qx[t].q.as_ptr().add(sb * 256 + 64 * j);
                let x0 = _mm256_loadu_si256(xq as *const __m256i);
                let x1 = _mm256_loadu_si256(xq.add(32) as *const __m256i);
                let p0 = dot_scaled!(lo, x0, s0);
                let p1 = dot_scaled!(hi, x1, s1);
                sumi[t] = _mm256_add_epi32(sumi[t], _mm256_add_epi32(p0, p1));
            }
        }
        for t in 0..N {
            let dx = *qx[t].d.get_unchecked(sb);
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * dx), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
            let bs = _mm_loadu_si128(qx[t].bsum.as_ptr().add(sb * 8) as *const __m128i);
            accm[t] = _mm_fmadd_ps(_mm_set1_ps(dmin * dx), _mm_cvtepi32_ps(_mm_madd_epi16(mins, bs)), accm[t]);
        }
    }
    let mut out = [0f32; N];
    for t in 0..N {
        let m = accm[t];
        let m = _mm_add_ps(m, _mm_movehl_ps(m, m));
        let m = _mm_add_ss(m, _mm_shuffle_ps(m, m, 1));
        out[t] = hsum(acc[t]) - _mm_cvtss_f32(m);
    }
    out
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn dot_q6k_q8k_n<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let nsb = row.len() / 210;
    let mask = _mm256_set1_epi8(0x0F);
    let three = _mm256_set1_epi8(3);
    let c32 = _mm256_set1_epi8(32);
    let mut acc = [_mm256_setzero_ps(); N];
    let p = row.as_ptr();
    for sb in 0..nsb {
        let b = p.add(sb * 210);
        let d = quant::f16_to_f32(u16::from_le_bytes([*b.add(208), *b.add(209)]));
        let sc = b.add(192) as *const i8;
        let mut sumi = [_mm256_setzero_si256(); N];
        for hs in 0..2 {
            let ql0 = _mm256_loadu_si256(b.add(64 * hs) as *const __m256i);
            let ql1 = _mm256_loadu_si256(b.add(64 * hs + 32) as *const __m256i);
            let qhv = _mm256_loadu_si256(b.add(128 + 32 * hs) as *const __m256i);
            let qs = [
                _mm256_or_si256(_mm256_and_si256(ql0, mask), _mm256_slli_epi16(_mm256_and_si256(qhv, three), 4)),
                _mm256_or_si256(_mm256_and_si256(ql1, mask), _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(qhv, 2), three), 4)),
                _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(ql0, 4), mask), _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(qhv, 4), three), 4)),
                _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(ql1, 4), mask), _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(qhv, 6), three), 4)),
            ];
            for (k, q) in qs.iter().enumerate() {
                let s_lo = *sc.add(8 * hs + 2 * k) as i16;
                let s_hi = *sc.add(8 * hs + 2 * k + 1) as i16;
                let scv = _mm256_set_m128i(_mm_set1_epi16(s_hi), _mm_set1_epi16(s_lo));
                for t in 0..N {
                    let x = _mm256_loadu_si256(qx[t].q.as_ptr().add(sb * 256 + 128 * hs + 32 * k) as *const __m256i);
                    let diff = _mm256_sub_epi16(_mm256_maddubs_epi16(*q, x), _mm256_maddubs_epi16(c32, x));
                    sumi[t] = _mm256_add_epi32(sumi[t], _mm256_madd_epi16(diff, scv));
                }
            }
        }
        for t in 0..N {
            let dx = *qx[t].d.get_unchecked(sb);
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * dx), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
        }
    }
    let mut out = [0f32; N];
    for t in 0..N {
        out[t] = hsum(acc[t]);
    }
    out
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn dot_q4k_q8k_n<const N: usize>(row: &[u8], qx: [&Q8K; N]) -> [f32; N] {
    let nsb = row.len() / 144;
    let mask = _mm256_set1_epi8(0x0F);
    let mut acc = [_mm256_setzero_ps(); N];
    let mut accm = [_mm_setzero_ps(); N];
    let p = row.as_ptr();
    let mut sarr = [0i16; 8];
    for sb in 0..nsb {
        let b = p.add(sb * 144);
        let dd = _mm_cvtph_ps(_mm_cvtsi32_si128(rd32(b) as i32));
        let d = _mm_cvtss_f32(dd);
        let dmin = _mm_cvtss_f32(_mm_shuffle_ps(dd, dd, 1));
        let (u0, u1, u2) = (rd32(b.add(4)), rd32(b.add(8)), rd32(b.add(12)));
        let sc_lo = u0 & 0x3f3f3f3f;
        let sc_hi = (u2 & 0x0f0f0f0f) | (((u0 >> 6) & 0x03030303) << 4);
        let mn_lo = u1 & 0x3f3f3f3f;
        let mn_hi = ((u2 >> 4) & 0x0f0f0f0f) | (((u1 >> 6) & 0x03030303) << 4);
        _mm_storeu_si128(sarr.as_mut_ptr() as *mut __m128i, _mm_cvtepu8_epi16(_mm_set_epi32(0, 0, sc_hi as i32, sc_lo as i32)));
        let mins = _mm_cvtepu8_epi16(_mm_set_epi32(0, 0, mn_hi as i32, mn_lo as i32));
        let qs = b.add(16);
        let mut sumi = [_mm256_setzero_si256(); N];
        for j in 0..4 {
            let q = _mm256_loadu_si256(qs.add(32 * j) as *const __m256i);
            let lo = _mm256_and_si256(q, mask);
            let hi = _mm256_and_si256(_mm256_srli_epi16(q, 4), mask);
            let s0 = _mm256_set1_epi16(sarr[2 * j]);
            let s1 = _mm256_set1_epi16(sarr[2 * j + 1]);
            for t in 0..N {
                let xq = qx[t].q.as_ptr().add(sb * 256 + 64 * j);
                let x0 = _mm256_loadu_si256(xq as *const __m256i);
                let x1 = _mm256_loadu_si256(xq.add(32) as *const __m256i);
                let p0 = dot_scaled!(lo, x0, s0);
                let p1 = dot_scaled!(hi, x1, s1);
                sumi[t] = _mm256_add_epi32(sumi[t], _mm256_add_epi32(p0, p1));
            }
        }
        for t in 0..N {
            let dx = *qx[t].d.get_unchecked(sb);
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * dx), _mm256_cvtepi32_ps(sumi[t]), acc[t]);
            let bs = _mm_loadu_si128(qx[t].bsum.as_ptr().add(sb * 8) as *const __m128i);
            accm[t] = _mm_fmadd_ps(_mm_set1_ps(dmin * dx), _mm_cvtepi32_ps(_mm_madd_epi16(mins, bs)), accm[t]);
        }
    }
    let mut out = [0f32; N];
    for t in 0..N {
        let m = accm[t];
        let m = _mm_add_ps(m, _mm_movehl_ps(m, m));
        let m = _mm_add_ss(m, _mm_shuffle_ps(m, m, 1));
        out[t] = hsum(acc[t]) - _mm_cvtss_f32(m);
    }
    out
}
pub fn needs_q8(ty: u32) -> bool {
    static EXACT: OnceLock<bool> = OnceLock::new();
    has_avx2() && matches!(ty, 2 | 3 | 6 | 7 | 8 | 12 | 39) && !*EXACT.get_or_init(|| std::env::var("LMX_EXACT").is_ok())
}

pub fn ready() -> bool {
    has_avx2()
}

fn has_avx2() -> bool {
    static F: OnceLock<bool> = OnceLock::new();
    *F.get_or_init(|| crate::simd::ready() && std::env::var("LMX_PLAINCPU").is_err())
}

pub fn dot_row(ty: u32, row: &[u8], x: &[f32], qx: Option<&Q8Act>, scratch: &mut Vec<f32>) -> f32 {
    if has_avx2() {
        unsafe {
            match (ty, qx) {
                (12, Some(q)) => return dot_q4k_avx2(row, q),
                (8, Some(q)) => return dot_q80_avx2(row, q),
                (39, Some(q)) => return dot_mxfp4_avx2(row, q),
                (2, Some(q)) => return dot_q40_avx2(row, q),
                (30, _) => return dot_bf16_avx2(row, x),
                (0, _) => return dot_f32_avx2(row, x),
                _ => {}
            }
        }
    }
    scratch.resize(x.len(), 0.0);
    quant::dequantize(ty, row, x.len(), scratch).expect("dequantize");
    let mut s = 0f32;
    for i in 0..x.len() {
        s += scratch[i] * x[i];
    }
    s
}

#[inline]
#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn hsum(v: __m256) -> f32 {
    let lo = _mm256_castps256_ps128(v);
    let hi = _mm256_extractf128_ps(v, 1);
    let s = _mm_add_ps(lo, hi);
    let s = _mm_add_ps(s, _mm_movehl_ps(s, s));
    let s = _mm_add_ss(s, _mm_shuffle_ps(s, s, 1));
    _mm_cvtss_f32(s)
}

#[inline]
fn scale_min(j: usize, q: &[u8]) -> (u8, u8) {
    if j < 4 {
        (q[j] & 63, q[j + 4] & 63)
    } else {
        ((q[j + 4] & 0xF) | ((q[j - 4] >> 6) << 4), (q[j + 4] >> 4) | ((q[j] >> 6) << 4))
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_q4k_avx2(row: &[u8], qx: &Q8Act) -> f32 {
    let nsb = row.len() / 144;
    let mask = _mm256_set1_epi8(0x0F);
    let ones = _mm256_set1_epi16(1);
    let mut acc = _mm256_setzero_ps();
    let mut minacc = 0f32;
    for sb in 0..nsb {
        let b = &row[sb * 144..sb * 144 + 144];
        let d = quant::f16_to_f32(u16::from_le_bytes([b[0], b[1]]));
        let dmin = quant::f16_to_f32(u16::from_le_bytes([b[2], b[3]]));
        let sc = &b[4..16];
        let qs = b.as_ptr().add(16);
        for j in 0..4 {
            let (s0, m0) = scale_min(2 * j, sc);
            let (s1, m1) = scale_min(2 * j + 1, sc);
            let b0 = sb * 8 + 2 * j;
            let b1 = b0 + 1;
            let q = _mm256_loadu_si256(qs.add(32 * j) as *const __m256i);
            let lo = _mm256_and_si256(q, mask);
            let hi = _mm256_and_si256(_mm256_srli_epi16(q, 4), mask);
            let x0 = _mm256_loadu_si256(qx.q.as_ptr().add(32 * b0) as *const __m256i);
            let x1 = _mm256_loadu_si256(qx.q.as_ptr().add(32 * b1) as *const __m256i);
            let p0 = _mm256_madd_epi16(_mm256_maddubs_epi16(lo, x0), ones);
            let p1 = _mm256_madd_epi16(_mm256_maddubs_epi16(hi, x1), ones);
            let (dx0, dx1) = (*qx.d.get_unchecked(b0), *qx.d.get_unchecked(b1));
            acc = _mm256_fmadd_ps(_mm256_set1_ps(d * s0 as f32 * dx0), _mm256_cvtepi32_ps(p0), acc);
            acc = _mm256_fmadd_ps(_mm256_set1_ps(d * s1 as f32 * dx1), _mm256_cvtepi32_ps(p1), acc);
            minacc += dmin * (m0 as f32 * dx0 * *qx.sum.get_unchecked(b0) as f32 + m1 as f32 * dx1 * *qx.sum.get_unchecked(b1) as f32);
        }
    }
    hsum(acc) - minacc
}

pub fn dot_rows_multi(ty: u32, row: &[u8], xs: &[&[f32]], qxs: &[Option<&Q8Act>], out: &mut [f32], scratch: &mut Vec<f32>) {
    let n = xs.len();
    if ty == 12 && has_avx2() && qxs.iter().all(|q| q.is_some()) {
        let mut i = 0;
        unsafe {
            while i + 4 <= n {
                let r = dot_q4k_avx2_n::<4>(row, [qxs[i].unwrap(), qxs[i + 1].unwrap(), qxs[i + 2].unwrap(), qxs[i + 3].unwrap()]);
                out[i..i + 4].copy_from_slice(&r);
                i += 4;
            }
            match n - i {
                3 => out[i..i + 3].copy_from_slice(&dot_q4k_avx2_n::<3>(row, [qxs[i].unwrap(), qxs[i + 1].unwrap(), qxs[i + 2].unwrap()])),
                2 => out[i..i + 2].copy_from_slice(&dot_q4k_avx2_n::<2>(row, [qxs[i].unwrap(), qxs[i + 1].unwrap()])),
                1 => out[i] = dot_q4k_avx2(row, qxs[i].unwrap()),
                _ => {}
            }
        }
        return;
    }
    if matches!(ty, 2 | 3 | 6 | 7 | 8 | 39) && has_avx2() && qxs.iter().all(|q| q.is_some()) {
        let mut i = 0;
        while i < n {
            let m = [8, 4, 2, 1].into_iter().find(|m| i + m <= n).unwrap();
            let q = |k: usize| qxs[i + k].unwrap();
            unsafe {
                match m {
                    8 => out[i..i + 8].copy_from_slice(&dot_block(ty, row, std::array::from_fn::<_, 8, _>(q))),
                    4 => out[i..i + 4].copy_from_slice(&dot_block(ty, row, std::array::from_fn::<_, 4, _>(q))),
                    2 => out[i..i + 2].copy_from_slice(&dot_block(ty, row, std::array::from_fn::<_, 2, _>(q))),
                    _ => out[i] = dot_block(ty, row, [q(0)])[0],
                }
            }
            i += m;
        }
        return;
    }
    for k in 0..n {
        out[k] = dot_row(ty, row, xs[k], qxs[k], scratch);
    }
}

unsafe fn dot_block<const N: usize>(ty: u32, row: &[u8], qx: [&Q8Act; N]) -> [f32; N] {
    match ty {
        2 => dot_block_n::<N, 2>(row, qx),
        3 => dot_block_n::<N, 3>(row, qx),
        6 => dot_block_n::<N, 6>(row, qx),
        7 => dot_block_n::<N, 7>(row, qx),
        8 => dot_block_n::<N, 8>(row, qx),
        _ => dot_block_n::<N, 39>(row, qx),
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn dot_block_n<const N: usize, const T: u32>(row: &[u8], qx: [&Q8Act; N]) -> [f32; N] {
    let size = match T {
        2 => 18,
        3 => 20,
        6 => 22,
        7 => 24,
        8 => 34,
        _ => 17,
    };
    let half = |p: *const u8| _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(rd16p(p) as i32)));
    let one = _mm256_set1_epi16(1);
    let nib = _mm_set1_epi8(15);
    let spread = _mm256_setr_epi8(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3);
    let bits = _mm256_set1_epi64x(0x8040_2010_0804_0201u64 as i64);
    let lut = _mm_loadu_si128(quant::KVALUES_MXFP4.as_ptr() as *const __m128i);
    let mut acc = [_mm256_setzero_ps(); N];
    let mut low = [0f32; N];
    for b in 0..row.len() / size {
        let p = row.as_ptr().add(b * size);
        let two = |at: usize| {
            let q = _mm_loadu_si128(p.add(at) as *const __m128i);
            (_mm_and_si128(q, nib), _mm_and_si128(_mm_srli_epi16(q, 4), nib))
        };
        let fifth = |at: usize| {
            let s = _mm256_shuffle_epi8(_mm256_set1_epi32(rd32(p.add(at)) as i32), spread);
            _mm256_and_si256(_mm256_cmpeq_epi8(_mm256_and_si256(s, bits), bits), _mm256_set1_epi8(16))
        };
        let (w, d, m) = match T {
            2 | 3 => {
                let (lo, hi) = two(if T == 2 { 2 } else { 4 });
                let d = half(p);
                (_mm256_set_m128i(hi, lo), d, if T == 2 { -8.0 * d } else { half(p.add(2)) })
            }
            6 | 7 => {
                let (lo, hi) = two(if T == 6 { 6 } else { 8 });
                let d = half(p);
                (_mm256_or_si256(_mm256_set_m128i(hi, lo), fifth(if T == 6 { 2 } else { 4 })), d, if T == 6 { -16.0 * d } else { half(p.add(2)) })
            }
            8 => (_mm256_loadu_si256(p.add(2) as *const __m256i), half(p), 0.0),
            _ => {
                let (lo, hi) = two(1);
                (_mm256_set_m128i(_mm_shuffle_epi8(lut, hi), _mm_shuffle_epi8(lut, lo)), quant::e8m0_half(*p), 0.0)
            }
        };
        let signed = T == 8 || T == 39;
        let aw = if signed { _mm256_sign_epi8(w, w) } else { w };
        for t in 0..N {
            let x = _mm256_loadu_si256(qx[t].q.as_ptr().add(32 * b) as *const __m256i);
            let x = if signed { _mm256_sign_epi8(x, w) } else { x };
            let dx = *qx[t].d.get_unchecked(b);
            acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(d * dx), _mm256_cvtepi32_ps(dot_scaled!(aw, x, one)), acc[t]);
            if !signed {
                low[t] += m * dx * *qx[t].sum.get_unchecked(b) as f32;
            }
        }
    }
    std::array::from_fn(|t| hsum(acc[t]) + low[t])
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_q4k_avx2_n<const N: usize>(row: &[u8], qx: [&Q8Act; N]) -> [f32; N] {
    let nsb = row.len() / 144;
    let mask = _mm256_set1_epi8(0x0F);
    let ones = _mm256_set1_epi16(1);
    let mut acc = [_mm256_setzero_ps(); N];
    let mut minacc = [0f32; N];
    for sb in 0..nsb {
        let b = &row[sb * 144..sb * 144 + 144];
        let d = quant::f16_to_f32(u16::from_le_bytes([b[0], b[1]]));
        let dmin = quant::f16_to_f32(u16::from_le_bytes([b[2], b[3]]));
        let sc = &b[4..16];
        let qs = b.as_ptr().add(16);
        for j in 0..4 {
            let (s0, m0) = scale_min(2 * j, sc);
            let (s1, m1) = scale_min(2 * j + 1, sc);
            let (ds0, ds1) = (d * s0 as f32, d * s1 as f32);
            let (dm0, dm1) = (dmin * m0 as f32, dmin * m1 as f32);
            let b0 = sb * 8 + 2 * j;
            let b1 = b0 + 1;
            let q = _mm256_loadu_si256(qs.add(32 * j) as *const __m256i);
            let lo = _mm256_and_si256(q, mask);
            let hi = _mm256_and_si256(_mm256_srli_epi16(q, 4), mask);
            for t in 0..N {
                let x = qx[t];
                let x0 = _mm256_loadu_si256(x.q.as_ptr().add(32 * b0) as *const __m256i);
                let x1 = _mm256_loadu_si256(x.q.as_ptr().add(32 * b1) as *const __m256i);
                let p0 = _mm256_madd_epi16(_mm256_maddubs_epi16(lo, x0), ones);
                let p1 = _mm256_madd_epi16(_mm256_maddubs_epi16(hi, x1), ones);
                let (dx0, dx1) = (*x.d.get_unchecked(b0), *x.d.get_unchecked(b1));
                acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(ds0 * dx0), _mm256_cvtepi32_ps(p0), acc[t]);
                acc[t] = _mm256_fmadd_ps(_mm256_set1_ps(ds1 * dx1), _mm256_cvtepi32_ps(p1), acc[t]);
                minacc[t] += dm0 * dx0 * *x.sum.get_unchecked(b0) as f32 + dm1 * dx1 * *x.sum.get_unchecked(b1) as f32;
            }
        }
    }
    let mut out = [0f32; N];
    for t in 0..N {
        out[t] = hsum(acc[t]) - minacc[t];
    }
    out
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_q80_avx2(row: &[u8], qx: &Q8Act) -> f32 {
    let nb = row.len() / 34;
    let ones = _mm256_set1_epi16(1);
    let mut acc = _mm256_setzero_ps();
    for b in 0..nb {
        let p = row.as_ptr().add(b * 34);
        let dw = quant::f16_to_f32(u16::from_le_bytes([*p, *p.add(1)]));
        let w = _mm256_loadu_si256(p.add(2) as *const __m256i);
        let x = _mm256_loadu_si256(qx.q.as_ptr().add(32 * b) as *const __m256i);
        let aw = _mm256_sign_epi8(w, w);
        let sx = _mm256_sign_epi8(x, w);
        let s = _mm256_madd_epi16(_mm256_maddubs_epi16(aw, sx), ones);
        acc = _mm256_fmadd_ps(_mm256_set1_ps(dw * *qx.d.get_unchecked(b)), _mm256_cvtepi32_ps(s), acc);
    }
    hsum(acc)
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_q40_avx2(row: &[u8], qx: &Q8Act) -> f32 {
    let nb = row.len() / 18;
    let ones = _mm256_set1_epi16(1);
    let mask = _mm_set1_epi8(0x0F);
    let eight = _mm256_set1_epi8(8);
    let mut acc = _mm256_setzero_ps();
    for b in 0..nb {
        let p = row.as_ptr().add(b * 18);
        let dw = quant::f16_to_f32(u16::from_le_bytes([*p, *p.add(1)]));
        let qs = _mm_loadu_si128(p.add(2) as *const __m128i);
        let lo = _mm_and_si128(qs, mask);
        let hi = _mm_and_si128(_mm_srli_epi16(qs, 4), mask);
        let w = _mm256_sub_epi8(_mm256_set_m128i(hi, lo), eight);
        let x = _mm256_loadu_si256(qx.q.as_ptr().add(32 * b) as *const __m256i);
        let aw = _mm256_sign_epi8(w, w);
        let sx = _mm256_sign_epi8(x, w);
        let s = _mm256_madd_epi16(_mm256_maddubs_epi16(aw, sx), ones);
        acc = _mm256_fmadd_ps(_mm256_set1_ps(dw * *qx.d.get_unchecked(b)), _mm256_cvtepi32_ps(s), acc);
    }
    hsum(acc)
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_mxfp4_avx2(row: &[u8], qx: &Q8Act) -> f32 {
    let nb = row.len() / 17;
    let ones = _mm256_set1_epi16(1);
    let lut = _mm_loadu_si128(quant::KVALUES_MXFP4.as_ptr() as *const __m128i);
    let mask = _mm_set1_epi8(0x0F);
    let mut acc = _mm256_setzero_ps();
    for b in 0..nb {
        let p = row.as_ptr().add(b * 17);
        let dw = quant::e8m0_half(*p);
        let qs = _mm_loadu_si128(p.add(1) as *const __m128i);
        let lo = _mm_shuffle_epi8(lut, _mm_and_si128(qs, mask));
        let hi = _mm_shuffle_epi8(lut, _mm_and_si128(_mm_srli_epi16(qs, 4), mask));
        let w = _mm256_set_m128i(hi, lo);
        let x = _mm256_loadu_si256(qx.q.as_ptr().add(32 * b) as *const __m256i);
        let aw = _mm256_sign_epi8(w, w);
        let sx = _mm256_sign_epi8(x, w);
        let s = _mm256_madd_epi16(_mm256_maddubs_epi16(aw, sx), ones);
        acc = _mm256_fmadd_ps(_mm256_set1_ps(dw * *qx.d.get_unchecked(b)), _mm256_cvtepi32_ps(s), acc);
    }
    hsum(acc)
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_bf16_avx2(row: &[u8], x: &[f32]) -> f32 {
    let n = x.len();
    let mut acc = _mm256_setzero_ps();
    let mut i = 0;
    while i + 8 <= n {
        let h = _mm_loadu_si128(row.as_ptr().add(2 * i) as *const __m128i);
        let w = _mm256_castsi256_ps(_mm256_slli_epi32(_mm256_cvtepu16_epi32(h), 16));
        acc = _mm256_fmadd_ps(w, _mm256_loadu_ps(x.as_ptr().add(i)), acc);
        i += 8;
    }
    let mut s = hsum(acc);
    while i < n {
        s += quant::bf16_to_f32(u16::from_le_bytes([row[2 * i], row[2 * i + 1]])) * x[i];
        i += 1;
    }
    s
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_f32_avx2(row: &[u8], x: &[f32]) -> f32 {
    let n = x.len();
    let w = row.as_ptr() as *const f32;
    let mut acc = _mm256_setzero_ps();
    let mut i = 0;
    while i + 8 <= n {
        acc = _mm256_fmadd_ps(_mm256_loadu_ps(w.add(i)), _mm256_loadu_ps(x.as_ptr().add(i)), acc);
        i += 8;
    }
    let mut s = hsum(acc);
    while i < n {
        s += std::ptr::read_unaligned(w.add(i)) * x[i];
        i += 1;
    }
    s
}
