use super::maths::{Ptr, DIM, LAYERS, NEXP};
use crate::kernels;
use crate::pool;
use crate::simd::*;
use std::path::Path;
use std::sync::Mutex;

pub const RANK: usize = 4;
const HEAD: usize = 16;
const REC: usize = HEAD * 4 + (2 * RANK + 1) * DIM;

pub const BYTES: usize = LAYERS * NEXP * REC;

pub struct Standins {
    at: *const u8,
    own: Vec<u8>,
    ranks: usize,
}

unsafe impl Send for Standins {}
unsafe impl Sync for Standins {}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn dot_i8(a: &[i8], x: &[f32]) -> f32 {
    let mut s = [_mm256_setzero_ps(); 4];
    let n = a.len();
    let mut i = 0;
    while i < n {
        for k in 0..4 {
            let v = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(a.as_ptr().add(i + 8 * k) as *const __m128i)));
            s[k] = _mm256_fmadd_ps(v, _mm256_loadu_ps(x.as_ptr().add(i + 8 * k)), s[k]);
        }
        i += 32;
    }
    let t = _mm256_add_ps(_mm256_add_ps(s[0], s[1]), _mm256_add_ps(s[2], s[3]));
    let h = _mm_add_ps(_mm256_castps256_ps128(t), _mm256_extractf128_ps(t, 1));
    let h = _mm_add_ps(h, _mm_movehl_ps(h, h));
    _mm_cvtss_f32(_mm_add_ss(h, _mm_shuffle_ps(h, h, 1)))
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn axpy_i8(c: f32, a: &[i8], y: &mut [f32]) {
    let v = _mm256_set1_ps(c);
    let n = a.len();
    let mut i = 0;
    while i < n {
        let q = _mm256_cvtepi32_ps(_mm256_cvtepi8_epi32(_mm_loadl_epi64(a.as_ptr().add(i) as *const __m128i)));
        let o = y.as_mut_ptr().add(i);
        _mm256_storeu_ps(o, _mm256_fmadd_ps(v, q, _mm256_loadu_ps(o)));
        i += 8;
    }
}

impl Standins {
    pub fn load(file: &Path) -> Option<Standins> {
        if std::fs::metadata(file).ok()?.len() != BYTES as u64 {
            return None;
        }
        let own = std::fs::read(file).ok().filter(|b| b.len() == BYTES)?;
        Some(Standins { at: own.as_ptr(), own, ranks: RANK })
    }
    pub unsafe fn lay(mut self, to: *mut u8) -> Standins {
        std::ptr::copy_nonoverlapping(self.at, to, BYTES);
        self.at = to;
        self.own = Vec::new();
        self.ranks = 2;
        self
    }
    fn bytes(&self, from: usize, n: usize) -> &[u8] {
        assert!(from + n <= BYTES);
        unsafe { std::slice::from_raw_parts(self.at.add(from), n) }
    }
    fn head(&self, k: u32, i: usize) -> f32 {
        let a = k as usize * REC + i * 4;
        f32::from_le_bytes(self.bytes(a, 4).try_into().unwrap())
    }
    fn vec(&self, k: u32, i: usize) -> &[i8] {
        let a = k as usize * REC + HEAD * 4 + i * DIM;
        unsafe { std::slice::from_raw_parts(self.bytes(a, DIM).as_ptr() as *const i8, DIM) }
    }
    pub fn left(&self, k: u32) -> f32 {
        self.head(k, 13)
    }
    pub fn full(&self, k: u32) -> f32 {
        self.head(k, 14)
    }
    pub fn one(&self, k: u32, x: &[f32], w: f32, y: &mut [f32]) {
        unsafe {
            axpy_i8(w * self.head(k, 0), self.vec(k, 0), y);
            for r in 0..self.ranks {
                let s = self.head(k, 1 + r);
                if s == 0.0 {
                    continue;
                }
                let c = dot_i8(self.vec(k, 1 + r), x) * s + self.head(k, 1 + 2 * RANK + r);
                axpy_i8(w * c * self.head(k, 1 + RANK + r), self.vec(k, 1 + RANK + r), y);
            }
        }
    }
    pub fn add(&self, x: &[f32], list: &[(u32, Vec<(usize, f32)>)], y: &mut [f32]) {
        let n = x.len() / DIM;
        let mut by: Vec<Vec<(u32, f32)>> = vec![Vec::new(); n];
        for (k, v) in list {
            for (t, w) in v {
                by[*t].push((*k, *w));
            }
        }
        if n == 1 {
            let v = &by[0];
            let parts: Vec<Mutex<Vec<f32>>> = (0..v.len()).map(|_| Mutex::new(Vec::new())).collect();
            pool::get().run(v.len(), |i| {
                let mut o = vec![0f32; DIM];
                self.one(v[i].0, x, v[i].1, &mut o);
                *parts[i].lock().unwrap() = o;
            });
            for p in parts {
                kernels::axpy(1.0, &p.into_inner().unwrap(), y);
            }
            return;
        }
        let p = Ptr(y.as_mut_ptr());
        pool::get().run(n, |t| {
            let o = unsafe { p.at(t * DIM, DIM) };
            for (k, w) in &by[t] {
                self.one(*k, &x[t * DIM..(t + 1) * DIM], *w, o);
            }
        });
    }
}
