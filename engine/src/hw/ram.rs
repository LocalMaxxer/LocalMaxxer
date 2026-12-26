use crate::json::Json;
use crate::os;
use std::hint::black_box;
use std::sync::{Arc, Barrier};
use std::time::Instant;

#[derive(Clone)]
pub struct RamInfo {
    pub total_bytes: u64,
    pub installed_bytes: u64,
    pub avail_bytes: u64,
    pub modules: Vec<os::MemModule>,
}

impl RamInfo {
    pub fn kind(&self) -> &'static str {
        self.modules.first().map(|m| m.kind).unwrap_or("unknown")
    }

    pub fn speed_mts(&self) -> u32 {
        self.modules
            .iter()
            .map(|m| if m.configured_mts > 0 { m.configured_mts } else { m.speed_mts })
            .min()
            .unwrap_or(0)
    }

    pub fn mismatched_sticks(&self) -> bool {
        let mut sizes: Vec<u64> = self.modules.iter().map(|m| m.size_mb).collect();
        sizes.dedup();
        self.modules.len() >= 2 && sizes.len() > 1
    }

    pub fn to_json(&self) -> Json {
        let mods: Vec<Json> = self
            .modules
            .iter()
            .map(|m| {
                Json::obj()
                    .set("size_gb", m.size_mb as f64 / 1024.0)
                    .set("type", m.kind)
                    .set("rated_mts", m.speed_mts)
                    .set("configured_mts", m.configured_mts)
            })
            .collect();
        Json::obj()
            .set("total_gb", self.total_bytes as f64 / 1073741824.0)
            .set("installed_gb", self.installed_bytes as f64 / 1073741824.0)
            .set("available_gb", self.avail_bytes as f64 / 1073741824.0)
            .set("type", self.kind())
            .set("speed_mts", self.speed_mts())
            .set("sticks", self.modules.len())
            .set("mismatched_sticks", self.mismatched_sticks())
            .set("modules", mods)
    }
}

pub fn probe() -> RamInfo {
    let st = os::memory_status();
    let total = st.as_ref().map(|s| s.total).unwrap_or(0);
    RamInfo {
        total_bytes: total,
        installed_bytes: os::installed_memory().filter(|&i| i >= total && i <= total + total / 8).unwrap_or(total),
        avail_bytes: st.as_ref().map(|s| s.avail).unwrap_or(0),
        modules: os::memory_modules(),
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2"))]
unsafe fn sum_avx2(p: *const u8, len: usize) -> u64 {
    use crate::simd::*;
    let mut a0 = _mm256_setzero_si256();
    let mut a1 = _mm256_setzero_si256();
    let mut a2 = _mm256_setzero_si256();
    let mut a3 = _mm256_setzero_si256();
    let mut i = 0usize;
    while i + 128 <= len {
        a0 = _mm256_add_epi64(a0, _mm256_loadu_si256(p.add(i) as *const __m256i));
        a1 = _mm256_add_epi64(a1, _mm256_loadu_si256(p.add(i + 32) as *const __m256i));
        a2 = _mm256_add_epi64(a2, _mm256_loadu_si256(p.add(i + 64) as *const __m256i));
        a3 = _mm256_add_epi64(a3, _mm256_loadu_si256(p.add(i + 96) as *const __m256i));
        i += 128;
    }
    let s = _mm256_add_epi64(_mm256_add_epi64(a0, a1), _mm256_add_epi64(a2, a3));
    let mut lanes = [0u64; 4];
    _mm256_storeu_si256(lanes.as_mut_ptr() as *mut __m256i, s);
    lanes.iter().fold(0u64, |x, y| x.wrapping_add(*y))
}

fn sum_scalar(buf: &[u64]) -> u64 {
    let (mut a, mut b, mut c, mut d) = (0u64, 0u64, 0u64, 0u64);
    for ch in buf.chunks_exact(4) {
        a = a.wrapping_add(ch[0]);
        b = b.wrapping_add(ch[1]);
        c = c.wrapping_add(ch[2]);
        d = d.wrapping_add(ch[3]);
    }
    a ^ b ^ c ^ d
}

fn read_pass(chunk: &[u64]) -> u64 {
    if crate::simd::ready() {
        unsafe { sum_avx2(chunk.as_ptr() as *const u8, chunk.len() * 8) }
    } else {
        sum_scalar(chunk)
    }
}

pub fn measure_read_bandwidth(threads: usize, bytes: usize, passes: usize) -> f64 {
    let threads = threads.max(1);
    let words = bytes / 8 / threads * threads;
    let buf: Arc<Vec<u64>> = Arc::new((0..words as u64).map(|i| i.wrapping_mul(0x9E37_79B9_7F4A_7C15)).collect());
    let per = words / threads;
    let barrier = Arc::new(Barrier::new(threads + 1));
    let handles: Vec<_> = (0..threads)
        .map(|t| {
            let buf = Arc::clone(&buf);
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                let chunk = &buf[t * per..(t + 1) * per];
                black_box(read_pass(chunk));
                barrier.wait();
                let start = Instant::now();
                let mut acc = 0u64;
                for _ in 0..passes {
                    acc = acc.wrapping_add(read_pass(black_box(chunk)));
                }
                black_box(acc);
                start.elapsed().as_secs_f64()
            })
        })
        .collect();
    barrier.wait();
    let worst = handles.into_iter().map(|h| h.join().unwrap_or(f64::MAX)).fold(0.0f64, f64::max);
    let total = (per * threads * 8 * passes) as f64;
    if worst > 0.0 && worst < f64::MAX {
        total / worst / 1e9
    } else {
        0.0
    }
}

pub struct RamBench {
    pub single_thread_gbs: f64,
    pub multi_thread_gbs: f64,
    pub threads: usize,
}

pub fn bench(avail_bytes: u64, physical_cores: u32) -> RamBench {
    let bytes = if avail_bytes > 6 * (1 << 30) { 1usize << 30 } else { 256usize << 20 };
    let single = measure_read_bandwidth(1, bytes / 4, 3);
    let mut best = (0.0, 1usize);
    let cores = physical_cores.max(1) as usize;
    let mut candidates = vec![cores];
    if cores >= 4 {
        candidates.push(cores / 2);
    }
    for t in candidates {
        let bw = measure_read_bandwidth(t, bytes, 3);
        if bw > best.0 {
            best = (bw, t);
        }
    }
    RamBench { single_thread_gbs: single, multi_thread_gbs: best.0, threads: best.1 }
}
