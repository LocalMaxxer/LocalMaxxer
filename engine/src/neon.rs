#![allow(non_camel_case_types, clippy::missing_safety_doc, clippy::too_many_arguments)]
use std::arch::aarch64::*;
use std::arch::asm;
use std::mem::transmute;

pub type __m128i = int8x16_t;
pub type __m128 = float32x4_t;
pub type __m128d = float64x2_t;

#[derive(Clone, Copy)]
#[repr(C)]
pub struct __m256i(pub __m128i, pub __m128i);

#[derive(Clone, Copy)]
#[repr(C)]
pub struct __m256(pub __m128, pub __m128);

#[derive(Clone, Copy)]
#[repr(C)]
pub struct __m256d(pub __m128d, pub __m128d);

pub const _MM_HINT_T0: i32 = 3;

macro_rules! ops {
    ($($name:ident($($a:ident: $t:ty),*) -> $r:ty $body:block)*) => {
        $(#[inline(always)]
        pub unsafe fn $name($($a: $t),*) -> $r $body)*
    };
}

macro_rules! both {
    ($($name:ident = $half:ident($($a:ident),+): $t:ident;)*) => {
        $(#[inline(always)]
        pub unsafe fn $name($($a: $t),+) -> $t {
            $t($half($($a.0),+), $half($($a.1),+))
        })*
    };
}

macro_rules! shifts {
    ($($name:ident = $half:ident: $c:ty;)*) => {
        $(#[inline(always)]
        pub unsafe fn $name(v: __m256i, n: $c) -> __m256i {
            __m256i($half(v.0, n), $half(v.1, n))
        })*
    };
}

ops! {
    s16(v: __m128i) -> int16x8_t { vreinterpretq_s16_s8(v) }
    s32(v: __m128i) -> int32x4_t { vreinterpretq_s32_s8(v) }
    s64(v: __m128i) -> int64x2_t { vreinterpretq_s64_s8(v) }
    u8s(v: __m128i) -> uint8x16_t { vreinterpretq_u8_s8(v) }
    u16s(v: __m128i) -> uint16x8_t { vreinterpretq_u16_s8(v) }
    of8(v: uint8x16_t) -> __m128i { vreinterpretq_s8_u8(v) }
    of16(v: int16x8_t) -> __m128i { vreinterpretq_s8_s16(v) }
    ofu16(v: uint16x8_t) -> __m128i { vreinterpretq_s8_u16(v) }
    of32(v: int32x4_t) -> __m128i { vreinterpretq_s8_s32(v) }
    of64(v: int64x2_t) -> __m128i { vreinterpretq_s8_s64(v) }
    widen_half(h: int16x4_t) -> __m128 {
        let o: float32x4_t;
        asm!("fcvtl {0:v}.4s, {1:v}.4h", out(vreg) o, in(vreg) h, options(pure, nomem, nostack, preserves_flags));
        o
    }
    narrow_half(f: __m128) -> int16x4_t {
        let o: int16x4_t;
        asm!("fcvtn {0:v}.4h, {1:v}.4s", out(vreg) o, in(vreg) f, options(pure, nomem, nostack, preserves_flags));
        o
    }

    _mm_loadu_si128(p: *const __m128i) -> __m128i { vld1q_s8(p as *const i8) }
    _mm_set_epi64x(h: i64, l: i64) -> __m128i { of64(vcombine_s64(vcreate_s64(l as u64), vcreate_s64(h as u64))) }
    _mm256_set_m128(h: __m128, l: __m128) -> __m256 { __m256(l, h) }
    _mm256_cmpgt_epi8(a: __m256i, b: __m256i) -> __m256i { __m256i(of8(vcgtq_s8(a.0, b.0)), of8(vcgtq_s8(a.1, b.1))) }
    _mm_storeu_si128(p: *mut __m128i, v: __m128i) -> () { vst1q_s8(p as *mut i8, v) }
    _mm_store_si128(p: *mut __m128i, v: __m128i) -> () { vst1q_s8(p as *mut i8, v) }
    _mm_loadl_epi64(p: *const __m128i) -> __m128i { vcombine_s8(vld1_s8(p as *const i8), vdup_n_s8(0)) }
    _mm_setzero_ps() -> __m128 { vdupq_n_f32(0.0) }
    _mm_set1_ps(v: f32) -> __m128 { vdupq_n_f32(v) }
    _mm_set1_epi8(v: i8) -> __m128i { vdupq_n_s8(v) }
    _mm_set1_epi16(v: i16) -> __m128i { of16(vdupq_n_s16(v)) }
    _mm_set1_epi64x(v: i64) -> __m128i { of64(vdupq_n_s64(v)) }
    _mm_set_epi32(d: i32, c: i32, b: i32, a: i32) -> __m128i { transmute([a, b, c, d]) }
    _mm_setr_epi8(a: i8, b: i8, c: i8, d: i8, e: i8, f: i8, g: i8, h: i8, i: i8, j: i8, k: i8, l: i8, m: i8, n: i8, o: i8, p: i8) -> __m128i { transmute([a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p]) }
    _mm_cvtsi32_si128(v: i32) -> __m128i { of32(vsetq_lane_s32::<0>(v, vdupq_n_s32(0))) }
    _mm_cvtsi128_si32(v: __m128i) -> i32 { vgetq_lane_s32::<0>(s32(v)) }
    _mm_cvtsi128_si64(v: __m128i) -> i64 { vgetq_lane_s64::<0>(s64(v)) }
    _mm_extract_epi64(v: __m128i, i: i32) -> i64 { transmute::<__m128i, [i64; 2]>(v)[(i & 1) as usize] }
    _mm_cvtss_f32(v: __m128) -> f32 { vgetq_lane_f32::<0>(v) }
    _mm_and_si128(a: __m128i, b: __m128i) -> __m128i { vandq_s8(a, b) }
    _mm_or_si128(a: __m128i, b: __m128i) -> __m128i { vorrq_s8(a, b) }
    _mm_xor_si128(a: __m128i, b: __m128i) -> __m128i { veorq_s8(a, b) }
    _mm_add_epi8(a: __m128i, b: __m128i) -> __m128i { vaddq_s8(a, b) }
    _mm_sub_epi8(a: __m128i, b: __m128i) -> __m128i { vsubq_s8(a, b) }
    _mm_cmpeq_epi8(a: __m128i, b: __m128i) -> __m128i { of8(vceqq_s8(a, b)) }
    _mm_add_epi16(a: __m128i, b: __m128i) -> __m128i { of16(vaddq_s16(s16(a), s16(b))) }
    _mm_sub_epi16(a: __m128i, b: __m128i) -> __m128i { of16(vsubq_s16(s16(a), s16(b))) }
    _mm_mullo_epi16(a: __m128i, b: __m128i) -> __m128i { of16(vmulq_s16(s16(a), s16(b))) }
    _mm_add_epi32(a: __m128i, b: __m128i) -> __m128i { of32(vaddq_s32(s32(a), s32(b))) }
    _mm_add_epi64(a: __m128i, b: __m128i) -> __m128i { of64(vaddq_s64(s64(a), s64(b))) }
    _mm_slli_epi16(v: __m128i, n: i32) -> __m128i { of16(vshlq_s16(s16(v), vdupq_n_s16(n as i16))) }
    _mm_srli_epi16(v: __m128i, n: i32) -> __m128i { ofu16(vshlq_u16(u16s(v), vdupq_n_s16(-n as i16))) }
    _mm_srai_epi16(v: __m128i, n: i32) -> __m128i { of16(vshlq_s16(s16(v), vdupq_n_s16(-n as i16))) }
    _mm_slli_epi32(v: __m128i, n: i32) -> __m128i { of32(vshlq_s32(s32(v), vdupq_n_s32(n))) }
    _mm_sll_epi16(v: __m128i, n: __m128i) -> __m128i { _mm_slli_epi16(v, _mm_cvtsi128_si32(n)) }
    _mm_srl_epi16(v: __m128i, n: __m128i) -> __m128i { _mm_srli_epi16(v, _mm_cvtsi128_si32(n)) }
    _mm_shuffle_epi8(v: __m128i, m: __m128i) -> __m128i { vqtbl1q_s8(v, vandq_u8(u8s(m), vdupq_n_u8(0x8F))) }
    _mm_shuffle_epi32(v: __m128i, m: i32) -> __m128i {
        let x: [i32; 4] = transmute(v);
        let at = |k: i32| x[(m >> (2 * k) & 3) as usize];
        transmute([at(0), at(1), at(2), at(3)])
    }
    _mm_blend_epi16(a: __m128i, b: __m128i, m: i32) -> __m128i {
        let (x, y): ([i16; 8], [i16; 8]) = (transmute(a), transmute(b));
        let at = |k: usize| if m >> k & 1 == 1 { y[k] } else { x[k] };
        transmute([at(0), at(1), at(2), at(3), at(4), at(5), at(6), at(7)])
    }
    _mm_sign_epi8(a: __m128i, b: __m128i) -> __m128i {
        let r = vbslq_s8(vcltzq_s8(b), vnegq_s8(a), a);
        vbicq_s8(r, of8(vceqzq_s8(b)))
    }
    _mm_sign_epi16(a: __m128i, b: __m128i) -> __m128i {
        let (x, y) = (s16(a), s16(b));
        let r = vbslq_s16(vcltzq_s16(y), vnegq_s16(x), x);
        of16(vbicq_s16(r, vreinterpretq_s16_u16(vceqzq_s16(y))))
    }
    _mm_maddubs_epi16(a: __m128i, b: __m128i) -> __m128i {
        let x = u8s(a);
        let lo = vmulq_s16(vreinterpretq_s16_u16(vmovl_u8(vget_low_u8(x))), vmovl_s8(vget_low_s8(b)));
        let hi = vmulq_s16(vreinterpretq_s16_u16(vmovl_high_u8(x)), vmovl_high_s8(b));
        of16(vqaddq_s16(vuzp1q_s16(lo, hi), vuzp2q_s16(lo, hi)))
    }
    _mm_madd_epi16(a: __m128i, b: __m128i) -> __m128i {
        let (x, y) = (s16(a), s16(b));
        of32(vpaddq_s32(vmull_s16(vget_low_s16(x), vget_low_s16(y)), vmull_high_s16(x, y)))
    }
    _mm_packs_epi32(a: __m128i, b: __m128i) -> __m128i { of16(vcombine_s16(vqmovn_s32(s32(a)), vqmovn_s32(s32(b)))) }
    _mm_packs_epi16(a: __m128i, b: __m128i) -> __m128i { vcombine_s8(vqmovn_s16(s16(a)), vqmovn_s16(s16(b))) }
    _mm_packus_epi16(a: __m128i, b: __m128i) -> __m128i { of8(vcombine_u8(vqmovun_s16(s16(a)), vqmovun_s16(s16(b)))) }
    _mm_unpacklo_epi16(a: __m128i, b: __m128i) -> __m128i { of16(vzip1q_s16(s16(a), s16(b))) }
    _mm_unpackhi_epi16(a: __m128i, b: __m128i) -> __m128i { of16(vzip2q_s16(s16(a), s16(b))) }
    _mm_set1_epi32(v: i32) -> __m128i { of32(vdupq_n_s32(v)) }
    _mm_sub_epi32(a: __m128i, b: __m128i) -> __m128i { of32(vsubq_s32(s32(a), s32(b))) }
    _mm_srli_epi32(v: __m128i, n: i32) -> __m128i { vreinterpretq_s8_u32(vshlq_u32(vreinterpretq_u32_s8(v), vdupq_n_s32(-n))) }
    _mm_unpacklo_epi8(a: __m128i, b: __m128i) -> __m128i { vzip1q_s8(a, b) }
    _mm_unpacklo_epi64(a: __m128i, b: __m128i) -> __m128i { of64(vzip1q_s64(s64(a), s64(b))) }
    _mm256_cvtepu8_epi16(v: __m128i) -> __m256i { __m256i(ofu16(vmovl_u8(vget_low_u8(u8s(v)))), ofu16(vmovl_high_u8(u8s(v)))) }
    _mm256_cvtepi8_epi16(v: __m128i) -> __m256i { __m256i(of16(vmovl_s8(vget_low_s8(v))), of16(vmovl_high_s8(v))) }
    _mm256_cvtepu8_epi32(v: __m128i) -> __m256i {
        let h = vmovl_u8(vget_low_u8(u8s(v)));
        __m256i(vreinterpretq_s8_u32(vmovl_u16(vget_low_u16(h))), vreinterpretq_s8_u32(vmovl_high_u16(h)))
    }
    _mm256_setr_epi16(a: i16, b: i16, c: i16, d: i16, e: i16, f: i16, g: i16, h: i16, i: i16, j: i16, k: i16, l: i16, m: i16, n: i16, o: i16, p: i16) -> __m256i {
        __m256i(transmute([a, b, c, d, e, f, g, h]), transmute([i, j, k, l, m, n, o, p]))
    }
    _mm_cvtepu8_epi16(v: __m128i) -> __m128i { ofu16(vmovl_u8(vget_low_u8(u8s(v)))) }
    _mm_cvtepi32_ps(v: __m128i) -> __m128 { vcvtq_f32_s32(s32(v)) }
    _mm_cvtps_epi32(v: __m128) -> __m128i { of32(vcvtnq_s32_f32(v)) }
    _mm_cvtph_ps(v: __m128i) -> __m128 { widen_half(vget_low_s16(s16(v))) }
    _mm_add_ps(a: __m128, b: __m128) -> __m128 { vaddq_f32(a, b) }
    _mm_mul_ps(a: __m128, b: __m128) -> __m128 { vmulq_f32(a, b) }
    _mm_max_ps(a: __m128, b: __m128) -> __m128 { vbslq_f32(vcgtq_f32(a, b), a, b) }
    _mm_and_ps(a: __m128, b: __m128) -> __m128 { vreinterpretq_f32_u32(vandq_u32(vreinterpretq_u32_f32(a), vreinterpretq_u32_f32(b))) }
    _mm_andnot_ps(a: __m128, b: __m128) -> __m128 { vreinterpretq_f32_u32(vbicq_u32(vreinterpretq_u32_f32(b), vreinterpretq_u32_f32(a))) }
    _mm_fmadd_ps(a: __m128, b: __m128, c: __m128) -> __m128 { vfmaq_f32(c, a, b) }
    _mm_add_ss(a: __m128, b: __m128) -> __m128 { vsetq_lane_f32::<0>(vgetq_lane_f32::<0>(a) + vgetq_lane_f32::<0>(b), a) }
    _mm_max_ss(a: __m128, b: __m128) -> __m128 { vsetq_lane_f32::<0>(vgetq_lane_f32::<0>(_mm_max_ps(a, b)), a) }
    _mm_movehl_ps(a: __m128, b: __m128) -> __m128 { vcombine_f32(vget_high_f32(b), vget_high_f32(a)) }
    _mm_shuffle_ps(a: __m128, b: __m128, m: i32) -> __m128 {
        let (x, y): ([f32; 4], [f32; 4]) = (transmute(a), transmute(b));
        let at = |k: i32| (m >> (2 * k) & 3) as usize;
        transmute([x[at(0)], x[at(1)], y[at(2)], y[at(3)]])
    }
    _mm_load_sd(p: *const f64) -> __m128d { vsetq_lane_f64::<0>(p.read_unaligned(), vdupq_n_f64(0.0)) }
    _mm_loadh_pd(a: __m128d, p: *const f64) -> __m128d { vsetq_lane_f64::<1>(p.read_unaligned(), a) }
    _mm_sfence() -> () { std::sync::atomic::fence(std::sync::atomic::Ordering::SeqCst) }
    _mm_prefetch(p: *const i8, _way: i32) -> () { asm!("prfm pldl1keep, [{0}]", in(reg) p, options(readonly, nostack, preserves_flags)) }

    _mm256_loadu_si256(p: *const __m256i) -> __m256i { __m256i(vld1q_s8(p as *const i8), vld1q_s8((p as *const i8).add(16))) }
    _mm256_load_si256(p: *const __m256i) -> __m256i { _mm256_loadu_si256(p) }
    _mm256_storeu_si256(p: *mut __m256i, v: __m256i) -> () {
        vst1q_s8(p as *mut i8, v.0);
        vst1q_s8((p as *mut i8).add(16), v.1);
    }
    _mm256_store_si256(p: *mut __m256i, v: __m256i) -> () { _mm256_storeu_si256(p, v) }
    _mm256_loadu_ps(p: *const f32) -> __m256 { __m256(vld1q_f32(p), vld1q_f32(p.add(4))) }
    _mm256_storeu_ps(p: *mut f32, v: __m256) -> () {
        vst1q_f32(p, v.0);
        vst1q_f32(p.add(4), v.1);
    }
    _mm256_setzero_si256() -> __m256i { _mm256_set1_epi8(0) }
    _mm256_setzero_ps() -> __m256 { _mm256_set1_ps(0.0) }
    _mm256_set1_ps(v: f32) -> __m256 { __m256(vdupq_n_f32(v), vdupq_n_f32(v)) }
    _mm256_set1_epi8(v: i8) -> __m256i { _mm256_broadcastsi128_si256(vdupq_n_s8(v)) }
    _mm256_set1_epi16(v: i16) -> __m256i { _mm256_broadcastsi128_si256(_mm_set1_epi16(v)) }
    _mm256_set1_epi32(v: i32) -> __m256i { _mm256_broadcastsi128_si256(of32(vdupq_n_s32(v))) }
    _mm256_set1_epi64x(v: i64) -> __m256i { _mm256_broadcastsi128_si256(_mm_set1_epi64x(v)) }
    _mm256_set_epi64x(d: i64, c: i64, b: i64, a: i64) -> __m256i { transmute([a, b, c, d]) }
    _mm256_set_epi32(h: i32, g: i32, f: i32, e: i32, d: i32, c: i32, b: i32, a: i32) -> __m256i { transmute([a, b, c, d, e, f, g, h]) }
    _mm256_setr_epi32(a: i32, b: i32, c: i32, d: i32, e: i32, f: i32, g: i32, h: i32) -> __m256i { transmute([a, b, c, d, e, f, g, h]) }
    _mm256_set_m128i(hi: __m128i, lo: __m128i) -> __m256i { __m256i(lo, hi) }
    _mm256_broadcastsi128_si256(v: __m128i) -> __m256i { __m256i(v, v) }
    _mm256_castsi256_si128(v: __m256i) -> __m128i { v.0 }
    _mm256_castps256_ps128(v: __m256) -> __m128 { v.0 }
    _mm256_castsi256_ps(v: __m256i) -> __m256 { __m256(vreinterpretq_f32_s8(v.0), vreinterpretq_f32_s8(v.1)) }
    _mm256_castps_si256(v: __m256) -> __m256i { __m256i(vreinterpretq_s8_f32(v.0), vreinterpretq_s8_f32(v.1)) }
    _mm256_castpd_si256(v: __m256d) -> __m256i { __m256i(vreinterpretq_s8_f64(v.0), vreinterpretq_s8_f64(v.1)) }
    _mm256_castpd128_pd256(v: __m128d) -> __m256d { __m256d(v, v) }
    _mm256_insertf128_pd(a: __m256d, b: __m128d, i: i32) -> __m256d { if i & 1 == 0 { __m256d(b, a.1) } else { __m256d(a.0, b) } }
    _mm256_extractf128_ps(v: __m256, i: i32) -> __m128 { if i & 1 == 0 { v.0 } else { v.1 } }
    _mm256_extracti128_si256(v: __m256i, i: i32) -> __m128i { if i & 1 == 0 { v.0 } else { v.1 } }
    _mm256_permute2x128_si256(a: __m256i, b: __m256i, m: i32) -> __m256i {
        let x = [a.0, a.1, b.0, b.1];
        __m256i(x[(m & 3) as usize], x[(m >> 4 & 3) as usize])
    }
    _mm256_permute4x64_epi64(v: __m256i, m: i32) -> __m256i {
        let x: [i64; 4] = transmute(v);
        let at = |k: i32| x[(m >> (2 * k) & 3) as usize];
        transmute([at(0), at(1), at(2), at(3)])
    }
    _mm256_permutevar8x32_epi32(v: __m256i, m: __m256i) -> __m256i {
        let (x, k): ([i32; 8], [i32; 8]) = (transmute(v), transmute(m));
        let at = |i: usize| x[(k[i] & 7) as usize];
        transmute([at(0), at(1), at(2), at(3), at(4), at(5), at(6), at(7)])
    }
    _mm256_shuffle_ps(a: __m256, b: __m256, m: i32) -> __m256 { __m256(_mm_shuffle_ps(a.0, b.0, m), _mm_shuffle_ps(a.1, b.1, m)) }
    _mm256_cvtepi32_ps(v: __m256i) -> __m256 { __m256(_mm_cvtepi32_ps(v.0), _mm_cvtepi32_ps(v.1)) }
    _mm256_cvtps_epi32(v: __m256) -> __m256i { __m256i(_mm_cvtps_epi32(v.0), _mm_cvtps_epi32(v.1)) }
    _mm256_cvtepi8_epi32(v: __m128i) -> __m256i {
        let w = vmovl_s8(vget_low_s8(v));
        __m256i(of32(vmovl_s16(vget_low_s16(w))), of32(vmovl_high_s16(w)))
    }
    _mm256_cvtepu16_epi32(v: __m128i) -> __m256i {
        let w = u16s(v);
        __m256i(vreinterpretq_s8_u32(vmovl_u16(vget_low_u16(w))), vreinterpretq_s8_u32(vmovl_high_u16(w)))
    }
    _mm256_cvtph_ps(v: __m128i) -> __m256 {
        let w = s16(v);
        __m256(widen_half(vget_low_s16(w)), widen_half(vget_high_s16(w)))
    }
    _mm256_cvtps_ph(v: __m256, _round: i32) -> __m128i { of16(vcombine_s16(narrow_half(v.0), narrow_half(v.1))) }
    _mm256_fmadd_ps(a: __m256, b: __m256, c: __m256) -> __m256 { __m256(vfmaq_f32(c.0, a.0, b.0), vfmaq_f32(c.1, a.1, b.1)) }
}

both! {
    _mm256_and_si256 = _mm_and_si128(a, b): __m256i;
    _mm256_or_si256 = _mm_or_si128(a, b): __m256i;
    _mm256_xor_si256 = _mm_xor_si128(a, b): __m256i;
    _mm256_add_epi8 = _mm_add_epi8(a, b): __m256i;
    _mm256_sub_epi8 = _mm_sub_epi8(a, b): __m256i;
    _mm256_cmpeq_epi8 = _mm_cmpeq_epi8(a, b): __m256i;
    _mm256_add_epi16 = _mm_add_epi16(a, b): __m256i;
    _mm256_sub_epi16 = _mm_sub_epi16(a, b): __m256i;
    _mm256_mullo_epi16 = _mm_mullo_epi16(a, b): __m256i;
    _mm256_add_epi32 = _mm_add_epi32(a, b): __m256i;
    _mm256_sub_epi32 = _mm_sub_epi32(a, b): __m256i;
    _mm256_add_epi64 = _mm_add_epi64(a, b): __m256i;
    _mm256_shuffle_epi8 = _mm_shuffle_epi8(a, b): __m256i;
    _mm256_sign_epi8 = _mm_sign_epi8(a, b): __m256i;
    _mm256_maddubs_epi16 = _mm_maddubs_epi16(a, b): __m256i;
    _mm256_madd_epi16 = _mm_madd_epi16(a, b): __m256i;
    _mm256_packs_epi32 = _mm_packs_epi32(a, b): __m256i;
    _mm256_packs_epi16 = _mm_packs_epi16(a, b): __m256i;
    _mm256_packus_epi16 = _mm_packus_epi16(a, b): __m256i;
    _mm256_unpacklo_epi16 = _mm_unpacklo_epi16(a, b): __m256i;
    _mm256_unpackhi_epi16 = _mm_unpackhi_epi16(a, b): __m256i;
    _mm256_add_ps = _mm_add_ps(a, b): __m256;
    _mm256_mul_ps = _mm_mul_ps(a, b): __m256;
    _mm256_max_ps = _mm_max_ps(a, b): __m256;
    _mm256_and_ps = _mm_and_ps(a, b): __m256;
    _mm256_andnot_ps = _mm_andnot_ps(a, b): __m256;
}

shifts! {
    _mm256_slli_epi16 = _mm_slli_epi16: i32;
    _mm256_srli_epi16 = _mm_srli_epi16: i32;
    _mm256_srai_epi16 = _mm_srai_epi16: i32;
    _mm256_slli_epi32 = _mm_slli_epi32: i32;
    _mm256_srli_epi32 = _mm_srli_epi32: i32;
    _mm256_sll_epi16 = _mm_sll_epi16: __m128i;
    _mm256_srl_epi16 = _mm_srl_epi16: __m128i;
}

#[inline(always)]
pub unsafe fn _mm256_setr_epi8(
    a: i8, b: i8, c: i8, d: i8, e: i8, f: i8, g: i8, h: i8, i: i8, j: i8, k: i8, l: i8, m: i8, n: i8, o: i8, p: i8,
    q: i8, r: i8, s: i8, t: i8, u: i8, v: i8, w: i8, x: i8, y: i8, z: i8, aa: i8, ab: i8, ac: i8, ad: i8, ae: i8, af: i8,
) -> __m256i {
    __m256i(_mm_setr_epi8(a, b, c, d, e, f, g, h, i, j, k, l, m, n, o, p), _mm_setr_epi8(q, r, s, t, u, v, w, x, y, z, aa, ab, ac, ad, ae, af))
}

#[inline(always)]
pub unsafe fn dot_scaled(w: __m256i, x: __m256i, s: __m256i) -> __m256i {
    let half = |w: __m128i, x: __m128i, s: __m128i| {
        let mut o = vdupq_n_s32(0);
        asm!("sdot {0:v}.4s, {1:v}.16b, {2:v}.16b", inout(vreg) o, in(vreg) w, in(vreg) x, options(pure, nomem, nostack, preserves_flags));
        of32(vmulq_s32(o, vshrq_n_s32::<16>(s32(s))))
    };
    __m256i(half(w.0, x.0, s.0), half(w.1, x.1, s.1))
}
