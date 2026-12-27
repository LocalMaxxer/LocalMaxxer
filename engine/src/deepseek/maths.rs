use crate::kernels;

pub const DIM: usize = 5120;
pub const HEADS: usize = 64;
pub const RD: usize = 64;
pub const FF: usize = 2304;
pub const NEXP: usize = 384;
pub const TOPK: usize = 6;
pub const LAYERS: usize = 40;
pub const ITOP: usize = 512;
pub const LIMIT: f32 = 10.0;
pub const FIRST: usize = 2;
pub const EPS: f32 = 1e-20;

pub struct Ptr<T>(pub *mut T);
unsafe impl<T> Send for Ptr<T> {}
unsafe impl<T> Sync for Ptr<T> {}
impl<T> Ptr<T> {
    #[allow(clippy::mut_from_ref)]
    pub unsafe fn at(&self, i: usize, n: usize) -> &mut [T] {
        std::slice::from_raw_parts_mut(self.0.add(i), n)
    }
}

pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    kernels::dot_ff(a, b)
}

pub fn freqs(base: f64, yarn: bool) -> Vec<f64> {
    let d = RD as f64;
    let mut f: Vec<f64> = (0..RD / 2).map(|i| 1.0 / base.powf(2.0 * i as f64 / d)).collect();
    if yarn {
        let orig = 65536.0f64;
        let at = |rot: f64| d * (orig / (rot * 2.0 * std::f64::consts::PI)).ln() / (2.0 * base.ln());
        let low = at(32.0).floor().max(0.0);
        let high = at(1.0).ceil().min(d - 1.0);
        for (i, v) in f.iter_mut().enumerate() {
            let ramp = ((i as f64 - low) / (high - low).max(1e-3)).clamp(0.0, 1.0);
            *v = *v / 16.0 * ramp + *v * (1.0 - ramp);
        }
    }
    f
}

pub fn route(scores: &[f32], bias: &[f32]) -> ([u16; TOPK], [f32; TOPK]) {
    let mut best = [(f32::MIN, 0u16); TOPK];
    for e in 0..NEXP {
        let v = scores[e] + bias[e];
        if v > best[TOPK - 1].0 {
            let mut i = TOPK - 1;
            while i > 0 && best[i - 1].0 < v {
                best[i] = best[i - 1];
                i -= 1;
            }
            best[i] = (v, e as u16);
        }
    }
    let ids = best.map(|b| b.1);
    let mut w = ids.map(|e| scores[e as usize]);
    let s: f32 = w.iter().sum::<f32>() + 1e-20;
    for v in w.iter_mut() {
        *v = *v / s * 1.5;
    }
    (ids, w)
}

pub fn softplus_sqrt(x: f32) -> f32 {
    let p = if x > 20.0 { x } else { x.exp().ln_1p() };
    p.max(0.0).sqrt()
}

pub fn silu(x: f32) -> f32 {
    x / (1.0 + (-x).exp())
}

pub fn alike(x: &[f32], y: &[f32]) -> f32 {
    dot(x, y) / (dot(x, x) * dot(y, y)).sqrt().max(1e-30)
}

pub fn anchor(l: usize, pos: usize, x: &[f32], first: &[f32]) -> bool {
    pos < FIRST || (l >= 2 && alike(x, first) > 0.25)
}

pub fn top(a: &[f32]) -> f32 {
    let m = a.iter().fold(f32::MIN, |m, v| m.max(*v));
    1.0 / a.iter().filter(|v| **v > m - 14.0).map(|v| (v - m).exp()).sum::<f32>().max(1.0)
}
