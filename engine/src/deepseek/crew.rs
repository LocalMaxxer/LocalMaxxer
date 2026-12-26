use super::io::Expert;
use super::maths::{self, Ptr, DIM, FF};
use super::standin::Standins;
use crate::gpu::MANY;
use crate::kernels::{self, Q8K};
use crate::pool::Pool;
use std::sync::atomic::{AtomicU32, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

const SPIN: Duration = Duration::from_micros(50);
const FEW: usize = 12;
const MOST: usize = 32;
const WORTH: f64 = 0.95;

pub fn hands(perf: usize, all: usize, most: usize) -> usize {
    let calm = perf.saturating_sub(2).min(most).clamp(2, FEW);
    if std::env::var("LMX_ALLCORES").is_err() {
        return calm;
    }
    let row = DIM / 256 * 50;
    let rows = (96 << 20) / row;
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut data = vec![0u8; rows * row];
    data.chunks_exact_mut(8).for_each(|c| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        c.copy_from_slice(&seed.to_le_bytes());
    });
    let x: Vec<f32> = (0..DIM).map(|i| (i % 97) as f32 - 48.0).collect();
    let q = kernels::quantize_k(&x);
    let mut list = vec![calm, perf.saturating_sub(1), perf, all.saturating_sub(2), all];
    list.iter_mut().for_each(|n| *n = (*n).clamp(2, MOST));
    list.sort_unstable();
    list.dedup();
    let (mut best, mut least) = (calm, f64::MAX);
    for n in list.into_iter().filter(|n| *n >= calm) {
        let pool = Pool::keen(n, SPIN);
        let part = rows / 384;
        let took = (0..3).map(|_| {
            let t = Instant::now();
            pool.run(384, |c| {
                let mut o = [0f32; 1];
                for r in c * part..(c + 1) * part {
                    kernels::dot_deep(19, &data[r * row..(r + 1) * row], &[&q], &mut o);
                    std::hint::black_box(&o);
                }
            });
            t.elapsed().as_secs_f64()
        }).fold(f64::MAX, f64::min);
        if took < least * WORTH {
            (best, least) = (n, took);
        }
    }
    best
}

pub struct Made(Vec<OnceLock<Q8K>>);

impl Made {
    pub fn new(n: usize) -> Made {
        Made((0..n).map(|_| OnceLock::new()).collect())
    }
}

pub fn labor(pool: &Pool, gcut: f32, x: &[f32], made: &Made, ex: &Expert, uses: &[(usize, f32)], out: &mut [f32]) {
    let ch = if pool.size() > FEW { 2 * FEW } else { FEW };
    let (rc, side) = (FF / ch, if pool.size() > FEW { 128 } else { 256 });
    let qx: Vec<&Q8K> = uses.iter().map(|p| made.0[p.0].get_or_init(|| kernels::quantize_k(&x[p.0 * DIM..(p.0 + 1) * DIM]))).collect();
    let n = uses.len();
    let mut mid = vec![0f32; n * FF];
    let mut sum = vec![0f32; n * ch];
    let (mp, sp) = (Ptr(mid.as_mut_ptr()), Ptr(sum.as_mut_ptr()));
    let groups: Vec<(usize, usize)> = (0..n).step_by(8).map(|a| (a, (a + 8).min(n))).collect();
    pool.run(groups.len() * ch, |k| {
        let ((a, b), c) = (groups[k / ch], k % ch);
        let (d, rb) = (ex.piece(0), ex.part[0].row_bytes);
        let mut g = [0f32; 8];
        for r in c * rc..(c + 1) * rc {
            kernels::dot_deep(ex.part[0].ty, &d[r * rb..(r + 1) * rb], &qx[a..b], &mut g[..b - a]);
            for t in a..b {
                unsafe { mp.at(t * FF + r, 1)[0] = g[t - a] };
            }
        }
        for t in a..b {
            let mut e = 0f32;
            for g in unsafe { mp.at(t * FF + c * rc, rc) }.iter_mut() {
                *g = maths::silu(g.min(maths::LIMIT));
                e += *g * *g;
            }
            unsafe { sp.at(t * ch + c, 1)[0] = e };
        }
    });
    let bar: Vec<f32> = (0..n).map(|t| gcut * (sum[t * ch..(t + 1) * ch].iter().sum::<f32>() / FF as f32).sqrt()).collect();
    pool.run(groups.len() * ch, |k| {
        let ((a, b), c) = (groups[k / ch], k % ch);
        let (d, rb) = (ex.piece(1), ex.part[1].row_bytes);
        let mut some: Vec<&Q8K> = Vec::with_capacity(8);
        let mut who = [0usize; 8];
        let mut u = [0f32; 8];
        for r in c * rc..(c + 1) * rc {
            some.clear();
            for t in a..b {
                let g = unsafe { &mut mp.at(t * FF + r, 1)[0] };
                if g.abs() >= bar[t] {
                    who[some.len()] = t;
                    some.push(qx[t]);
                } else {
                    *g = 0.0;
                }
            }
            if some.is_empty() {
                continue;
            }
            kernels::dot_deep(ex.part[1].ty, &d[r * rb..(r + 1) * rb], &some, &mut u[..some.len()]);
            for (j, t) in who[..some.len()].iter().enumerate() {
                unsafe { mp.at(t * FF + r, 1)[0] *= uses[*t].1 * u[j].clamp(-maths::LIMIT, maths::LIMIT) };
            }
        }
    });
    let qm: Vec<Q8K> = (0..n).map(|t| kernels::quantize_k(&mid[t * FF..(t + 1) * FF])).collect();
    let op = Ptr(out.as_mut_ptr());
    pool.run(DIM / side, |c| {
        let mut da = [0f32; 8];
        let (d, rb) = (ex.piece(2), ex.part[2].row_bytes);
        for &(a, b) in &groups {
            let xs: Vec<&Q8K> = qm[a..b].iter().collect();
            for r in c * side..(c + 1) * side {
                kernels::dot_deep(ex.part[2].ty, &d[r * rb..(r + 1) * rb], &xs, &mut da[..b - a]);
                for t in a..b {
                    unsafe { op.at(uses[t].0 * DIM + r, 1)[0] += da[t - a] };
                }
            }
        }
    });
}

pub fn toll(words: usize) -> f32 {
    0.65 + 0.28 * words as f32
}

pub struct Slip {
    pub from: usize,
    x: Vec<f32>,
    made: Made,
}

impl Slip {
    pub fn new(from: usize, x: Vec<f32>) -> Arc<Slip> {
        Arc::new(Slip { from, made: Made::new(x.len() / DIM), x })
    }
    pub fn x(&self, t: usize) -> &[f32] {
        &self.x[t * DIM..(t + 1) * DIM]
    }
}

pub struct Cells {
    pub to: *mut u8,
    pub count: *mut u32,
    pub next: Mutex<u32>,
}

unsafe impl Send for Cells {}
unsafe impl Sync for Cells {}

pub const RING: usize = 128;
pub const CELL: usize = 16 + MANY * DIM / 2;

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx,f16c"))]
unsafe fn halves(x: &[f32], to: *mut u8) {
    use crate::simd::*;
    for i in 0..x.len() / 8 {
        _mm_storeu_si128(to.add(i * 16) as *mut __m128i, _mm256_cvtps_ph(_mm256_loadu_ps(x.as_ptr().add(i * 8)), 0));
    }
}

impl Cells {
    pub fn post(&self, trip: u32, from: usize, uses: &[(usize, f32)], y: &[f32]) {
        let mut next = self.next.lock().unwrap();
        unsafe {
            let c = self.to.add(*next as usize % RING * CELL * 4);
            let mask = uses.iter().fold(0u32, |m, u| m | 1 << u.0);
            for t in (0..y.len() / DIM).filter(|t| mask >> t & 1 == 1) {
                halves(&y[t * DIM..(t + 1) * DIM], c.add(64 + t * DIM * 2));
            }
            let h = [trip, from as u32, mask, 0];
            std::ptr::copy_nonoverlapping(h.as_ptr() as *const u8, c, 16);
            crate::simd::_mm_sfence();
            *next = next.wrapping_add(1);
            std::ptr::write_volatile(self.count, *next);
        }
    }
}

pub struct Stay {
    pub left: AtomicUsize,
    pub flag: *mut u32,
    pub trip: u32,
}

unsafe impl Send for Stay {}
unsafe impl Sync for Stay {}

impl Stay {
    pub fn done(&self) {
        if self.left.fetch_sub(1, Ordering::AcqRel) == 1 {
            std::sync::atomic::fence(Ordering::SeqCst);
            unsafe { std::ptr::write_volatile(self.flag, self.trip) };
        }
    }
}

pub struct Job {
    pub stay: Option<Arc<Stay>>,
    pub trip: u32,
    pub slip: Arc<Slip>,
    pub k: u32,
    pub ex: Arc<Expert>,
    pub uses: Vec<(usize, f32)>,
    pub worth: f32,
    pub part: f32,
    pub own: f32,
    pub top: bool,
    pub until: usize,
}

impl Job {
    fn end(&self) {
        if let Some(s) = &self.stay {
            s.done();
        }
    }
}

#[derive(Default)]
struct Board {
    jobs: Vec<Job>,
    busy: usize,
    stop: bool,
}

#[derive(Default)]
struct Shared {
    board: Mutex<Board>,
    wake: Condvar,
    gave: AtomicU64,
    pace: AtomicU32,
}

pub struct Crew {
    shared: Arc<Shared>,
    hand: Option<std::thread::JoinHandle<()>>,
}

impl Crew {
    pub fn new(threads: usize, gcut: f32, puff: f32, sins: Arc<Standins>, cells: Arc<Cells>) -> Crew {
        let shared = Arc::new(Shared { pace: AtomicU32::new(1f32.to_bits()), ..Shared::default() });
        let sh = shared.clone();
        let hand = std::thread::spawn(move || {
            let pool = Pool::keen(threads, SPIN);
            let mut b = sh.board.lock().unwrap();
            let mut rest = Instant::now();
            loop {
                if b.stop {
                    return;
                }
                if b.jobs.is_empty() && rest.elapsed() < SPIN {
                    drop(b);
                    for _ in 0..64 {
                        std::hint::spin_loop();
                    }
                    b = sh.board.lock().unwrap();
                    continue;
                }
                let best = (0..b.jobs.len()).max_by(|i, j| b.jobs[*i].worth.total_cmp(&b.jobs[*j].worth));
                let Some(i) = best else {
                    b = sh.wake.wait(b).unwrap();
                    rest = Instant::now();
                    continue;
                };
                let j = b.jobs.swap_remove(i);
                b.busy += 1;
                drop(b);
                let began = Instant::now();
                let x = &j.slip.x;
                let mut y = vec![0f32; x.len()];
                labor(&pool, gcut, x, &j.slip.made, &j.ex, &j.uses, &mut y);
                for (t, w) in &j.uses {
                    sins.one(j.k, j.slip.x(*t), -w * puff, &mut y[t * DIM..(t + 1) * DIM]);
                }
                cells.post(j.trip, j.slip.from, &j.uses, &y);
                j.end();
                let took = 1e3 * began.elapsed().as_secs_f32() / toll(j.uses.len());
                let was = f32::from_bits(sh.pace.load(Ordering::Relaxed));
                sh.pace.store((was + 0.02 * (took.clamp(0.1, 6.0) - was)).to_bits(), Ordering::Relaxed);
                sh.gave.fetch_add((j.own * 1e4) as u64, Ordering::Relaxed);
                drop(j);
                b = sh.board.lock().unwrap();
                rest = Instant::now();
                b.busy -= 1;
            }
        });
        Crew { shared, hand: Some(hand) }
    }

    pub fn put(&self, jobs: Vec<Job>) {
        self.shared.board.lock().unwrap().jobs.extend(jobs);
        self.shared.wake.notify_all();
    }

    pub fn at(&self, l: usize) {
        let mut b = self.shared.board.lock().unwrap();
        b.jobs.retain(|j| {
            if j.until < l {
                j.end();
            }
            j.until >= l
        });
        for j in b.jobs.iter_mut().filter(|j| j.worth < 100.0) {
            j.worth *= 0.85;
        }
    }

    pub fn backlog(&self) -> usize {
        let b = self.shared.board.lock().unwrap();
        b.jobs.iter().filter(|j| j.worth >= 100.0).count() + b.busy
    }

    pub fn debt(&self) -> f32 {
        let b = self.shared.board.lock().unwrap();
        b.jobs.iter().filter(|j| j.worth >= 100.0).map(|j| toll(j.uses.len())).sum::<f32>() + 0.4 * b.busy as f32
    }

    pub fn pace(&self) -> f32 {
        f32::from_bits(self.shared.pace.load(Ordering::Relaxed))
    }

    pub fn idle(&self) -> bool {
        let b = self.shared.board.lock().unwrap();
        b.jobs.is_empty() && b.busy == 0
    }

    pub fn gave(&self) -> f64 {
        self.shared.gave.swap(0, Ordering::Relaxed) as f64 / 1e4
    }
}

impl Drop for Crew {
    fn drop(&mut self) {
        {
            let mut b = self.shared.board.lock().unwrap_or_else(|e| e.into_inner());
            b.stop = true;
            b.jobs.clear();
        }
        self.shared.wake.notify_all();
        if let Some(h) = self.hand.take() {
            let _ = h.join();
        }
    }
}
