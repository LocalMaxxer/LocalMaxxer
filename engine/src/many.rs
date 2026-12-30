use crate::iqgrid;
use crate::kernels::Q8K;
use crate::simd::*;
use std::sync::OnceLock;

pub const WORDS: usize = 16;
pub const LINES: usize = 16;
const WIDE: usize = 2;

struct Open {
    w: [__m256i; 8],
    k: [i16; 16],
    fix: [i16; 16],
    d: f32,
    m: f32,
}

static EVEN: [u8; 128] = {
    let mut t = [0u8; 128];
    let mut i = 0;
    while i < 128 {
        t[i] = i as u8 | (((i as u32).count_ones() & 1) << 7) as u8;
        i += 1;
    }
    t
};

pub fn least(ty: u32) -> usize {
    match ty {
        10 => 1,
        11 => 2,
        14 | 21 => 6,
        12 | 13 | 16 | 17 | 18 | 22 => 12,
        _ => usize::MAX,
    }
}

const fn size(ty: u32) -> usize {
    match ty {
        10 => 84,
        11 => 110,
        12 => 144,
        13 => 176,
        14 => 210,
        16 => 66,
        17 => 74,
        18 => 98,
        21 => 110,
        22 => 82,
        _ => 0,
    }
}

const fn alone(ty: u32) -> bool {
    matches!(ty, 12 | 13 | 16 | 18 | 21)
}

pub fn halves(q: &Q8K) -> Vec<i16> {
    q.q.chunks_exact(16).map(|c| c.iter().map(|v| *v as i16).sum()).collect()
}

#[inline(always)]
unsafe fn u16_at(p: *const u8) -> u16 {
    std::ptr::read_unaligned(p as *const u16)
}

#[inline(always)]
unsafe fn small(v: u16) -> f32 {
    _mm_cvtss_f32(_mm_cvtph_ps(_mm_cvtsi32_si128(v as i32)))
}

#[inline(always)]
unsafe fn u32_at(p: *const u8) -> u32 {
    std::ptr::read_unaligned(p as *const u32)
}

#[inline(always)]
unsafe fn load(p: *const u8) -> __m256i {
    _mm256_loadu_si256(p as *const __m256i)
}

#[inline(always)]
unsafe fn keep(p: *mut i16, v: __m256i) {
    _mm256_storeu_si256(p as *mut __m256i, v);
}

#[inline(always)]
unsafe fn eight(p: *const u8) -> __m128i {
    _mm_loadl_epi64(p as *const __m128i)
}

#[inline(always)]
unsafe fn signed(w: __m256i, bits: i32) -> __m256i {
    let spread = _mm256_setr_epi8(0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3);
    let one = _mm256_set1_epi64x(0x8040_2010_0804_0201u64 as i64);
    let s = _mm256_and_si256(_mm256_shuffle_epi8(_mm256_set1_epi32(bits), spread), one);
    let s = _mm256_or_si256(_mm256_cmpeq_epi8(s, one), _mm256_set1_epi8(1));
    _mm256_add_epi8(_mm256_sign_epi8(w, s), _mm256_set1_epi8(64))
}

#[inline(always)]
unsafe fn sevens(s: __m256i, bits: &mut [i32; 8]) {
    let nib = _mm256_set1_epi8(15);
    let odd = _mm256_broadcastsi128_si256(_mm_setr_epi8(0, -128, -128, 0, -128, 0, 0, -128, -128, 0, 0, -128, 0, -128, -128, 0));
    let a = _mm256_or_si256(_mm256_and_si256(s, _mm256_set1_epi32(0x7F)), _mm256_and_si256(_mm256_slli_epi32(s, 1), _mm256_set1_epi32(0x7F00)));
    let c = _mm256_or_si256(_mm256_and_si256(_mm256_slli_epi32(s, 2), _mm256_set1_epi32(0x7F0000)), _mm256_and_si256(_mm256_slli_epi32(s, 3), _mm256_set1_epi32(0x7F000000)));
    let x = _mm256_or_si256(a, c);
    let p = _mm256_xor_si256(_mm256_shuffle_epi8(odd, _mm256_and_si256(x, nib)), _mm256_shuffle_epi8(odd, _mm256_and_si256(_mm256_srli_epi16(x, 4), nib)));
    _mm256_storeu_si256(bits.as_mut_ptr() as *mut __m256i, _mm256_or_si256(x, p));
}

#[inline(always)]
unsafe fn pairs(c: __m128i, s: &mut Open) {
    let low = _mm_set1_epi8(15);
    let v = _mm_unpacklo_epi8(_mm_and_si128(c, low), _mm_and_si128(_mm_srli_epi16(c, 4), low));
    let v = _mm256_cvtepu8_epi16(v);
    let k = _mm256_add_epi16(_mm256_add_epi16(v, v), _mm256_set1_epi16(1));
    keep(s.k.as_mut_ptr(), k);
    keep(s.fix.as_mut_ptr(), _mm256_slli_epi16(k, 6));
}

#[inline(always)]
unsafe fn single(k: __m256i, s: &mut Open) {
    let both = _mm256_or_si256(k, _mm256_slli_epi32(k, 16));
    keep(s.k.as_mut_ptr(), both);
    keep(s.fix.as_mut_ptr(), _mm256_slli_epi16(both, 6));
}

#[inline(always)]
unsafe fn long_grid<const FAST: bool>(g: *const u64, i: [usize; 4]) -> __m256i {
    #[cfg(target_arch = "x86_64")]
    if FAST {
        return _mm256_i32gather_epi64::<8>(g as *const i64, _mm_setr_epi32(i[0] as i32, i[1] as i32, i[2] as i32, i[3] as i32));
    }
    let at = |k: usize| *g.add(i[k]) as i64;
    _mm256_set_epi64x(at(3), at(2), at(1), at(0))
}

#[inline(always)]
unsafe fn short_grid<const FAST: bool>(g: *const u32, q: *const u8, high: usize) -> __m256i {
    #[cfg(target_arch = "x86_64")]
    if FAST {
        let i = _mm256_cvtepu8_epi32(eight(q));
        let bit = _mm256_setr_epi32(1, 2, 4, 8, 16, 32, 64, 128);
        let h = _mm256_cmpeq_epi32(_mm256_and_si256(_mm256_set1_epi32(high as i32), bit), bit);
        return _mm256_i32gather_epi32::<4>(g as *const i32, _mm256_or_si256(i, _mm256_and_si256(h, _mm256_set1_epi32(256))));
    }
    let at = |k: usize| *g.add(*q.add(k) as usize | ((high << (8 - k)) & 256)) as i32;
    _mm256_set_epi32(at(7), at(6), at(5), at(4), at(3), at(2), at(1), at(0))
}

#[inline(always)]
unsafe fn open<const TY: u32, const FAST: bool>(b: *const u8, s: &mut Open) {
    let low = _mm256_set1_epi8(15);
    match TY {
        10 => {
            (s.d, s.m) = (small(u16_at(b.add(80))), small(u16_at(b.add(82))));
            let c = _mm256_cvtepu8_epi16(_mm_loadu_si128(b as *const __m128i));
            keep(s.k.as_mut_ptr(), _mm256_and_si256(c, _mm256_set1_epi16(15)));
            keep(s.fix.as_mut_ptr(), _mm256_srli_epi16(c, 4));
            let three = _mm256_set1_epi8(3);
            for h in 0..2 {
                let q = load(b.add(16 + 32 * h));
                s.w[4 * h] = _mm256_and_si256(q, three);
                s.w[4 * h + 1] = _mm256_and_si256(_mm256_srli_epi16(q, 2), three);
                s.w[4 * h + 2] = _mm256_and_si256(_mm256_srli_epi16(q, 4), three);
                s.w[4 * h + 3] = _mm256_and_si256(_mm256_srli_epi16(q, 6), three);
            }
        }
        11 => {
            s.d = small(u16_at(b.add(108)));
            s.m = s.d;
            let high = load(b);
            for i in 0..8 {
                let q = load(b.add(32 + 32 * (i / 4)));
                let v = _mm256_and_si256(_mm256_srl_epi16(q, _mm_cvtsi32_si128((2 * (i % 4)) as i32)), _mm256_set1_epi8(3));
                let bit = _mm256_set1_epi8((1u8 << i) as i8);
                let set = _mm256_cmpeq_epi8(_mm256_and_si256(high, bit), bit);
                s.w[i] = _mm256_or_si256(v, _mm256_and_si256(set, _mm256_set1_epi8(4)));
            }
            let c = eight(b.add(96));
            let four = _mm_set1_epi8(15);
            let lo = _mm256_cvtepu8_epi16(_mm_unpacklo_epi64(_mm_and_si128(c, four), _mm_and_si128(_mm_srli_epi16(c, 4), four)));
            let hi = _mm256_cvtepu8_epi16(_mm_set1_epi32(u32_at(b.add(104)) as i32));
            let hi = _mm256_and_si256(_mm256_mullo_epi16(hi, _mm256_setr_epi16(64, 64, 64, 64, 16, 16, 16, 16, 4, 4, 4, 4, 1, 1, 1, 1)), _mm256_set1_epi16(192));
            let k = _mm256_sub_epi16(_mm256_or_si256(lo, _mm256_srli_epi16(hi, 2)), _mm256_set1_epi16(32));
            keep(s.k.as_mut_ptr(), k);
            keep(s.fix.as_mut_ptr(), _mm256_slli_epi16(k, 2));
        }
        12 | 13 => {
            (s.d, s.m) = (small(u16_at(b)), small(u16_at(b.add(2))));
            let (u0, u1, u2) = (u32_at(b.add(4)), u32_at(b.add(8)), u32_at(b.add(12)));
            let sc = (u0 & 0x3f3f3f3f) as u64 | (((u2 & 0x0f0f0f0f) | (((u0 >> 6) & 0x03030303) << 4)) as u64) << 32;
            let mn = (u1 & 0x3f3f3f3f) as u64 | ((((u2 >> 4) & 0x0f0f0f0f) | (((u1 >> 6) & 0x03030303) << 4)) as u64) << 32;
            let twice = |v: u64| {
                let x = _mm256_cvtepu8_epi32(_mm_set1_epi64x(v as i64));
                _mm256_or_si256(x, _mm256_slli_epi32(x, 16))
            };
            keep(s.k.as_mut_ptr(), twice(sc));
            keep(s.fix.as_mut_ptr(), twice(mn));
            let at = if TY == 12 { 16 } else { 48 };
            for j in 0..4 {
                let q = load(b.add(at + 32 * j));
                s.w[2 * j] = _mm256_and_si256(q, low);
                s.w[2 * j + 1] = _mm256_and_si256(_mm256_srli_epi16(q, 4), low);
            }
            if TY == 13 {
                let high = load(b.add(16));
                for i in 0..8 {
                    let h = _mm256_and_si256(_mm256_srl_epi16(high, _mm_cvtsi32_si128(i as i32)), _mm256_set1_epi8(1));
                    s.w[i] = _mm256_or_si256(s.w[i], _mm256_slli_epi16(h, 4));
                }
            }
        }
        14 => {
            s.d = small(u16_at(b.add(208)));
            s.m = s.d;
            let three = _mm256_set1_epi8(3);
            for h in 0..2 {
                let (a, c, t) = (load(b.add(64 * h)), load(b.add(64 * h + 32)), load(b.add(128 + 32 * h)));
                s.w[4 * h] = _mm256_or_si256(_mm256_and_si256(a, low), _mm256_slli_epi16(_mm256_and_si256(t, three), 4));
                s.w[4 * h + 1] = _mm256_or_si256(_mm256_and_si256(c, low), _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(t, 2), three), 4));
                s.w[4 * h + 2] = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(a, 4), low), _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(t, 4), three), 4));
                s.w[4 * h + 3] = _mm256_or_si256(_mm256_and_si256(_mm256_srli_epi16(c, 4), low), _mm256_slli_epi16(_mm256_and_si256(_mm256_srli_epi16(t, 6), three), 4));
            }
            let k = _mm256_cvtepi8_epi16(_mm_loadu_si128(b.add(192) as *const __m128i));
            keep(s.k.as_mut_ptr(), k);
            keep(s.fix.as_mut_ptr(), _mm256_slli_epi16(k, 5));
        }
        _ => {
            s.d = small(u16_at(b)) * if TY == 18 { 0.25 } else if TY == 21 { 1.0 } else { 0.125 };
            s.m = s.d;
            let mut bits = [0i32; 8];
            let one = _mm256_set1_epi32(1);
            match TY {
                16 | 18 => {
                    let v = if TY == 18 {
                        load(b.add(66))
                    } else {
                        _mm256_permutevar8x32_epi32(_mm256_castps_si256(_mm256_shuffle_ps(_mm256_loadu_ps(b.add(2) as *const f32), _mm256_loadu_ps(b.add(34) as *const f32), 0xDD)), _mm256_setr_epi32(0, 1, 4, 5, 2, 3, 6, 7))
                    };
                    sevens(v, &mut bits);
                    let k = _mm256_srli_epi32(v, 28);
                    single(_mm256_or_si256(_mm256_add_epi32(k, k), one), s);
                }
                17 => pairs(eight(b.add(66)), s),
                22 => pairs(eight(b.add(74)), s),
                _ => {
                    let c = _mm_cvtsi32_si128(u32_at(b.add(106)) as i32);
                    let low = _mm_set1_epi8(15);
                    let k = _mm256_cvtepu8_epi32(_mm_unpacklo_epi8(_mm_and_si128(c, low), _mm_and_si128(_mm_srli_epi16(c, 4), low)));
                    single(_mm256_or_si256(_mm256_add_epi32(k, k), one), s);
                }
            }
            for i in 0..8 {
                let q = b.add(if TY == 22 { 2 + 4 * i } else { 2 + 8 * i });
                let (w, sg) = match TY {
                    16 => (long_grid::<FAST>(iqgrid::IQ2XXS_GRID.as_ptr() as *const u64, [*q as usize, *q.add(1) as usize, *q.add(2) as usize, *q.add(3) as usize]), bits[i]),
                    17 => {
                        let v = [u16_at(q) as usize, u16_at(q.add(2)) as usize, u16_at(q.add(4)) as usize, u16_at(q.add(6)) as usize];
                        let e = |k: usize| (EVEN[v[k] >> 9] as u32) << (8 * k);
                        (long_grid::<FAST>(iqgrid::IQ2XS_GRID.as_ptr() as *const u64, v.map(|v| v & 511)), (e(0) | e(1) | e(2) | e(3)) as i32)
                    }
                    22 => {
                        let h = *b.add(66 + i) as usize;
                        let at = |l: usize| *q.add(l) as usize | ((h << (8 - 2 * l)) & 0x300);
                        (long_grid::<FAST>(iqgrid::IQ2S_GRID.as_ptr() as *const u64, [at(0), at(1), at(2), at(3)]), u32_at(b.add(34 + 4 * i)) as i32)
                    }
                    18 => (short_grid::<FAST>(iqgrid::IQ3XXS_GRID.as_ptr() as *const u32, q, 0), bits[i]),
                    _ => (short_grid::<FAST>(iqgrid::IQ3S_GRID.as_ptr() as *const u32, q, *b.add(66 + i) as usize), u32_at(b.add(74 + 4 * i)) as i32),
                };
                s.w[i] = signed(w, sg);
            }
        }
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma,f16c"))]
unsafe fn run<const TY: u32, const FAST: bool>(base: *const u8, step: usize, lines: usize, blocks: usize, qx: &[&Q8K], half: &[&[i16]], out: &mut [f32]) {
    let one = size(TY);
    let n = qx.len();
    let zero = _mm256_setzero_si256();
    let split = _mm256_setr_epi8(0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3, 2, 3);
    let mut s = Open { w: [zero; 8], k: [0; 16], fix: [0; 16], d: 0.0, m: 0.0 };
    let mut acc = [_mm256_setzero_ps(); WORDS * LINES];
    let xs: [*const i8; WORDS] = std::array::from_fn(|t| qx[t.min(n - 1)].q.as_ptr());
    let ds: [*const f32; WORDS] = std::array::from_fn(|t| qx[t.min(n - 1)].d.as_ptr());
    let hs: [*const i16; WORDS] = std::array::from_fn(|t| half[t.min(n - 1)].as_ptr());
    let wide = if lines > 1 { WIDE } else { blocks };
    let mut from = 0;
    while from < blocks {
        let to = (from + wide).min(blocks);
        for r in 0..lines {
            for sb in from..to {
                let b = base.add(r * step + sb * one);
                _mm_prefetch(b.add(4 * one) as *const i8, _MM_HINT_T0);
                _mm_prefetch(b.add(4 * one + 64) as *const i8, _MM_HINT_T0);
                open::<TY, FAST>(b, &mut s);
                let mut k = [zero; 8];
                for (i, k) in k.iter_mut().enumerate() {
                    *k = if alone(TY) { _mm256_set1_epi16(s.k[2 * i]) } else { _mm256_shuffle_epi8(_mm256_set1_epi32(std::ptr::read_unaligned(s.k.as_ptr().add(2 * i) as *const i32)), split) };
                }
                let fix = load(s.fix.as_ptr() as *const u8);
                for t in 0..n {
                    let x = xs[t].add(sb * 256);
                    let at = |i: usize| load(x.add(32 * i) as *const u8);
                    let p0 = _mm256_add_epi32(dot_scaled!(s.w[0], at(0), k[0]), dot_scaled!(s.w[1], at(1), k[1]));
                    let p1 = _mm256_add_epi32(dot_scaled!(s.w[2], at(2), k[2]), dot_scaled!(s.w[3], at(3), k[3]));
                    let p2 = _mm256_add_epi32(dot_scaled!(s.w[4], at(4), k[4]), dot_scaled!(s.w[5], at(5), k[5]));
                    let p3 = _mm256_add_epi32(dot_scaled!(s.w[6], at(6), k[6]), dot_scaled!(s.w[7], at(7), k[7]));
                    let sum = _mm256_add_epi32(_mm256_add_epi32(p0, p1), _mm256_add_epi32(p2, p3));
                    let less = _mm256_madd_epi16(fix, load(hs[t].add(sb * 16) as *const u8));
                    let dx = *ds[t].add(sb);
                    let a = acc.as_mut_ptr().add(r * WORDS + t);
                    if matches!(TY, 10 | 12 | 13) {
                        let v = _mm256_fmadd_ps(_mm256_set1_ps(s.d * dx), _mm256_cvtepi32_ps(sum), *a);
                        *a = _mm256_fmadd_ps(_mm256_set1_ps(-s.m * dx), _mm256_cvtepi32_ps(less), v);
                    } else {
                        *a = _mm256_fmadd_ps(_mm256_set1_ps(s.d * dx), _mm256_cvtepi32_ps(_mm256_sub_epi32(sum, less)), *a);
                    }
                }
            }
        }
        from = to;
    }
    let mut v = [0f32; 8];
    for r in 0..lines {
        for t in 0..n {
            _mm256_storeu_ps(v.as_mut_ptr(), acc[r * WORDS + t]);
            out[r * n + t] = v.iter().sum();
        }
    }
}

fn gathers() -> bool {
    static BEST: OnceLock<bool> = OnceLock::new();
    *BEST.get_or_init(|| {
        if !cfg!(target_arch = "x86_64") {
            return false;
        }
        let data: Vec<u8> = (0..98 * 16 * 8).map(|i| ((i as u32).wrapping_mul(2654435761) >> 24) as u8).collect();
        let q = crate::kernels::quantize_k(&(0..4096).map(|i| (i % 97) as f32 - 48.0).collect::<Vec<_>>());
        let h = halves(&q);
        let mut best = [f64::MAX; 2];
        let mut out = [0f32; 8];
        for _ in 0..16 {
            for (way, best) in best.iter_mut().enumerate() {
                let t = std::time::Instant::now();
                unsafe {
                    if way == 1 { run::<18, true>(data.as_ptr(), 98 * 16, 8, 16, &[&q], &[&h], &mut out) } else { run::<18, false>(data.as_ptr(), 98 * 16, 8, 16, &[&q], &[&h], &mut out) }
                }
                std::hint::black_box(&out);
                *best = best.min(t.elapsed().as_secs_f64());
            }
        }
        best[1] < best[0]
    })
}

pub fn lines(ty: u32, data: &[u8], step: usize, many: usize, cols: usize, qx: &[&Q8K], half: &[&[i16]], out: &mut [f32]) {
    assert!(many <= LINES && !qx.is_empty() && qx.len() <= WORDS && half.len() >= qx.len() && out.len() >= many * qx.len());
    let blocks = cols / 256;
    assert!(many == 0 || data.len() >= (many - 1) * step + blocks * size(ty));
    let p = data.as_ptr();
    macro_rules! go {
        ($($t:literal),*) => {
            match ty {
                $($t => if gathers() { run::<$t, true>(p, step, many, blocks, qx, half, out) } else { run::<$t, false>(p, step, many, blocks, qx, half, out) },)*
                _ => run::<22, false>(p, step, many, blocks, qx, half, out),
            }
        };
    }
    unsafe { go!(10, 11, 12, 13, 14, 16, 17, 18, 21, 22) }
}
