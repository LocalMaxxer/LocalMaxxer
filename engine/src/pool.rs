use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

type Job = &'static (dyn Fn(usize) + Sync);

const SPIN: Duration = Duration::from_micros(50);

struct Shared {
    gen: AtomicU64,
    cursor: AtomicU64,
    completed: AtomicUsize,
    slot: Mutex<Option<(u64, Job, usize)>>,
    wake: Condvar,
    spin: AtomicU64,
    quit: AtomicBool,
}

pub struct Pool {
    shared: Arc<Shared>,
    size: usize,
    workers: Vec<JoinHandle<()>>,
    gate: Mutex<()>,
}

fn claim(shared: &Shared, gen: u64, tasks: usize) -> Option<usize> {
    let mut v = shared.cursor.load(Ordering::Acquire);
    loop {
        if v >> 32 != gen & 0xFFFF_FFFF || (v & 0xFFFF_FFFF) as usize >= tasks {
            return None;
        }
        match shared.cursor.compare_exchange_weak(v, v + 1, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => return Some((v & 0xFFFF_FFFF) as usize),
            Err(now) => v = now,
        }
    }
}

fn work(shared: &Shared, gen: u64, job: Job, tasks: usize) {
    while let Some(i) = claim(shared, gen, tasks) {
        job(i);
        shared.completed.fetch_add(1, Ordering::AcqRel);
    }
}

impl Pool {
    fn new(size: usize) -> Pool {
        Pool::keen(size, SPIN)
    }

    pub fn keen(size: usize, spin: Duration) -> Pool {
        let shared = Arc::new(Shared { gen: AtomicU64::new(0), cursor: AtomicU64::new(0), completed: AtomicUsize::new(0), slot: Mutex::new(None), wake: Condvar::new(), spin: AtomicU64::new(spin.as_micros() as u64), quit: AtomicBool::new(false) });
        let workers = (1..size)
            .map(|_| {
                let shared = Arc::clone(&shared);
                std::thread::spawn(move || {
                    let mut seen = 0u64;
                    loop {
                        let start = Instant::now();
                        let mut spins = 0u32;
                        while shared.gen.load(Ordering::Acquire) == seen {
                            spins += 1;
                            if spins % 64 == 0 && start.elapsed().as_micros() as u64 > shared.spin.load(Ordering::Relaxed) {
                                let mut slot = shared.slot.lock().unwrap();
                                while shared.gen.load(Ordering::Acquire) == seen {
                                    slot = shared.wake.wait(slot).unwrap();
                                }
                                break;
                            }
                            std::hint::spin_loop();
                        }
                        if shared.quit.load(Ordering::Acquire) {
                            return;
                        }
                        let current = *shared.slot.lock().unwrap();
                        if let Some((gen, job, tasks)) = current {
                            seen = gen;
                            work(&shared, gen, job, tasks);
                        } else {
                            seen = shared.gen.load(Ordering::Acquire);
                        }
                    }
                })
            })
            .collect();
        Pool { shared, size, workers, gate: Mutex::new(()) }
    }

    pub fn size(&self) -> usize {
        self.size
    }

    pub fn awake(&'static self, spin: Duration) -> Awake {
        Awake(self, self.shared.spin.swap(spin.as_micros() as u64, Ordering::Relaxed))
    }

    pub fn run<F: Fn(usize) + Sync>(&self, tasks: usize, f: F) {
        if tasks == 0 {
            return;
        }
        if tasks == 1 || self.size <= 1 {
            for i in 0..tasks {
                f(i);
            }
            return;
        }
        let _g = self.gate.lock().unwrap();
        let job: &(dyn Fn(usize) + Sync) = &f;
        let job: Job = unsafe { std::mem::transmute::<&(dyn Fn(usize) + Sync), Job>(job) };
        let sh = &self.shared;
        let gen = sh.gen.load(Ordering::Acquire) + 1;
        sh.completed.store(0, Ordering::Release);
        sh.cursor.store((gen & 0xFFFF_FFFF) << 32, Ordering::Release);
        {
            let mut slot = sh.slot.lock().unwrap();
            *slot = Some((gen, job, tasks));
            sh.gen.store(gen, Ordering::Release);
        }
        sh.wake.notify_all();
        work(sh, gen, job, tasks);
        let mut spins = 0u32;
        while sh.completed.load(Ordering::Acquire) < tasks {
            spins += 1;
            if spins > 4096 {
                std::thread::yield_now();
            } else {
                std::hint::spin_loop();
            }
        }
        *sh.slot.lock().unwrap() = None;
    }
}

pub struct Awake(&'static Pool, u64);

impl Drop for Awake {
    fn drop(&mut self) {
        self.0.shared.spin.store(self.1, Ordering::Relaxed);
    }
}

impl Drop for Pool {
    fn drop(&mut self) {
        self.shared.quit.store(true, Ordering::Release);
        {
            let _slot = self.shared.slot.lock().unwrap_or_else(|e| e.into_inner());
            self.shared.gen.fetch_add(1, Ordering::AcqRel);
        }
        self.shared.wake.notify_all();
        for w in self.workers.drain(..) {
            let _ = w.join();
        }
    }
}

static POOL: OnceLock<Pool> = OnceLock::new();

pub fn init(size: usize) {
    let _ = POOL.set(Pool::new(size.max(1)));
}

pub fn get() -> &'static Pool {
    POOL.get_or_init(|| Pool::new(std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4)))
}
