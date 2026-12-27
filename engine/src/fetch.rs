use crate::deepseek::Aligned;
use crate::json::{self, Json};
use crate::os;
use std::collections::VecDeque;
use std::fs::{self, File, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const BLOCK: usize = 4 << 20;
const PAGE: usize = 4096;
const RUN: u64 = 32;
const STREAMS: u64 = 4;
const BEAT_MS: u64 = 400;
const REFUSED_MOST: u32 = 12;

const K: [u32; 64] = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa,
    0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3,
    0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];

#[derive(Clone)]
struct Sha([u32; 8]);

impl Sha {
    fn new() -> Sha {
        Sha([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19])
    }
    fn whole(&mut self, d: &[u8]) {
        let h = &mut self.0;
        for b in d.chunks_exact(64) {
            let mut w = [0u32; 64];
            for (i, c) in b.chunks_exact(4).enumerate() {
                w[i] = u32::from_be_bytes([c[0], c[1], c[2], c[3]]);
            }
            for i in 16..64 {
                let (a, c) = (w[i - 15], w[i - 2]);
                let s0 = a.rotate_right(7) ^ a.rotate_right(18) ^ (a >> 3);
                let s1 = c.rotate_right(17) ^ c.rotate_right(19) ^ (c >> 10);
                w[i] = w[i - 16].wrapping_add(s0).wrapping_add(w[i - 7]).wrapping_add(s1);
            }
            let mut v = *h;
            for i in 0..64 {
                let s1 = v[4].rotate_right(6) ^ v[4].rotate_right(11) ^ v[4].rotate_right(25);
                let ch = (v[4] & v[5]) ^ (!v[4] & v[6]);
                let t1 = v[7].wrapping_add(s1).wrapping_add(ch).wrapping_add(K[i]).wrapping_add(w[i]);
                let s0 = v[0].rotate_right(2) ^ v[0].rotate_right(13) ^ v[0].rotate_right(22);
                let t2 = s0.wrapping_add((v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]));
                v = [t1.wrapping_add(t2), v[0], v[1], v[2], v[3].wrapping_add(t1), v[4], v[5], v[6]];
            }
            for i in 0..8 {
                h[i] = h[i].wrapping_add(v[i]);
            }
        }
    }
    fn end(mut self, tail: &[u8], total: u64) -> String {
        let cut = tail.len() / 64 * 64;
        self.whole(&tail[..cut]);
        let mut t = tail[cut..].to_vec();
        t.push(0x80);
        while t.len() % 64 != 56 {
            t.push(0);
        }
        t.extend_from_slice(&(total * 8).to_be_bytes());
        self.whole(&t);
        self.0.iter().map(|x| format!("{x:08x}")).collect()
    }
}

fn mix(a: u64, b: u64) -> u64 {
    let p = (a as u128).wrapping_mul(b as u128);
    (p as u64) ^ ((p >> 64) as u64)
}

fn print(d: &[u8]) -> [u8; 16] {
    let word = |c: &[u8], i: usize| {
        let mut b = [0u8; 8];
        b.copy_from_slice(&c[i * 8..i * 8 + 8]);
        u64::from_le_bytes(b)
    };
    let mut s = [0x9e3779b97f4a7c15u64 ^ d.len() as u64, 0xd1b54a32d192ed03, 0x94d049bb133111eb, 0xbf58476d1ce4e5b9];
    let mut c = d.chunks_exact(64);
    for b in &mut c {
        for (l, s) in s.iter_mut().enumerate() {
            *s = mix(*s ^ word(b, l * 2), 0xa0761d6478bd642f ^ word(b, l * 2 + 1)).wrapping_add(s.rotate_left(23));
        }
    }
    let mut last = [0u8; 64];
    last[..c.remainder().len()].copy_from_slice(c.remainder());
    for (l, s) in s.iter_mut().enumerate() {
        *s = mix(*s ^ word(&last, l * 2), 0xe7037ed1a0b428db ^ word(&last, l * 2 + 1));
    }
    let a = mix(s[0] ^ s[2].rotate_left(17), s[1] ^ 0x8ebc6af09c88c6e3);
    let b = mix(s[3] ^ s[1].rotate_left(41), s[2] ^ 0x589965cc75374cc3) ^ a.rotate_left(29);
    let mut o = [0u8; 16];
    o[..8].copy_from_slice(&a.max(1).to_le_bytes());
    o[8..].copy_from_slice(&b.to_le_bytes());
    o
}

struct Part {
    url: String,
    name: String,
    bytes: u64,
    sha: String,
}

struct Job {
    file: PathBuf,
    dir: PathBuf,
    repo: String,
    revision: String,
    parts: Vec<Part>,
    after: String,
    app: Option<PathBuf>,
    recheck: bool,
}

struct Board {
    done: AtomicU64,
    net: AtomicU64,
    total: u64,
    stage: Mutex<&'static str>,
    note: Mutex<&'static str>,
}

fn hold<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

impl Board {
    fn stage(&self, s: &'static str) {
        *hold(&self.stage) = s;
    }
    fn note(&self, s: &'static str) {
        *hold(&self.note) = s;
    }
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn side(p: &Path, ext: &str) -> PathBuf {
    let mut s = p.as_os_str().to_os_string();
    s.push(ext);
    PathBuf::from(s)
}

fn swap_in(p: &Path, data: &[u8]) -> std::io::Result<()> {
    let tmp = side(p, ".new");
    fs::write(&tmp, data)?;
    fs::rename(&tmp, p)
}

fn read_json(p: &Path) -> Option<Json> {
    json::parse(fs::read_to_string(p).ok()?.trim_start_matches('\u{feff}')).ok()
}

fn plain(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', ':'])
}

fn read_job(file: &Path) -> Result<Job, String> {
    let j = read_json(file).ok_or("the download list cannot be read")?;
    let text = |j: &Json, k: &str| j.str_of(k).unwrap_or("").to_string();
    let mut parts = Vec::new();
    for f in j.get("files").and_then(|f| f.as_arr()).unwrap_or(&[]) {
        let p = Part { url: text(f, "url"), name: text(f, "name"), bytes: f.num_of("bytes").unwrap_or(0.0) as u64, sha: text(f, "sha256") };
        if !p.url.starts_with("https://") && !p.url.starts_with("http://127.0.0.1:") || !plain(&p.name) || p.bytes == 0 || p.sha.len() != 64 {
            return Err("the download list is not valid".into());
        }
        parts.push(p);
    }
    let dir = PathBuf::from(text(&j, "dir"));
    if parts.is_empty() || !dir.is_absolute() {
        return Err("the download list is not valid".into());
    }
    Ok(Job { file: file.to_path_buf(), dir, repo: text(&j, "repo"), revision: text(&j, "revision"), parts, after: text(&j, "after"), app: Some(PathBuf::from(text(&j, "app"))).filter(|p| p.is_absolute()), recheck: j.bool_of("recheck").unwrap_or(false) })
}

fn write_status(job: &Job, board: &Board, stage: &str, speed: f64, error: Option<&str>) -> bool {
    let note = *hold(&board.note);
    let j = Json::obj()
        .set("pid", std::process::id())
        .set("beat", now_ms() as f64)
        .set("status", stage)
        .set("done", board.done.load(Ordering::Relaxed).min(board.total) as f64)
        .set("total", board.total as f64)
        .set("speed", speed)
        .set("note", Some(note).filter(|n| !n.is_empty()))
        .set("error", error);
    swap_in(&side(&job.file, ".status"), j.to_string().as_bytes()).is_ok()
}

fn last_word(job: &Job, board: &Board, stage: &str, error: Option<&str>) {
    for _ in 0..20 {
        if write_status(job, board, stage, 0.0, error) {
            return;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn beat(job: &Job, board: &Board, quiet: &AtomicBool) {
    let stop = side(&job.file, ".stop");
    let mut seen: VecDeque<(Instant, u64)> = VecDeque::new();
    let mut lonely: Option<Instant> = None;
    let mut next_look = Instant::now();
    loop {
        if quiet.load(Ordering::Acquire) {
            return;
        }
        let now = Instant::now();
        seen.push_back((now, board.net.load(Ordering::Relaxed)));
        while seen.len() > 2 && now.duration_since(seen[0].0).as_secs_f64() > 6.0 {
            seen.pop_front();
        }
        let span = now.duration_since(seen[0].0).as_secs_f64();
        let speed = if span > 0.5 { (seen[seen.len() - 1].1 - seen[0].1) as f64 / span } else { 0.0 };
        if now >= next_look {
            next_look = now + Duration::from_secs(5);
            lonely = match &job.app {
                Some(a) if !a.exists() => lonely.or(Some(now)),
                _ => None,
            };
        }
        let gone = lonely.map(|t| now.duration_since(t).as_secs() > 600).unwrap_or(false);
        if stop.exists() || gone || !job.file.exists() {
            last_word(job, board, "paused", None);
            std::process::exit(0);
        }
        write_status(job, board, *hold(&board.stage), speed, None);
        std::thread::sleep(Duration::from_millis(BEAT_MS));
    }
}

fn take_turn(job: &Job) -> Option<File> {
    for _ in 0..30 {
        if let Some(f) = os::lock_file(&side(&job.file, ".lock")) {
            return Some(f);
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    None
}

fn quiet(mut c: Command) -> Command {
    c.stdout(Stdio::piped()).stderr(Stdio::null()).stdin(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    c
}

fn open_url(url: &str, range: Option<(u64, u64)>) -> Result<Child, String> {
    let mut c = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    c.args(["-L", "-s", "--fail", "-A", "LocalMaxxer", "--speed-limit", "2000", "--speed-time", "30", "--connect-timeout", "20"]);
    if let Some((a, b)) = range {
        c.args(["-r", &format!("{a}-{b}")]);
    }
    c.arg(url);
    if let Ok(c) = quiet(c).spawn() {
        return Ok(c);
    }
    let mut c = Command::new("wget");
    c.args(["-q", "-O", "-", "-U", "LocalMaxxer", "--tries=1", "--timeout=30"]);
    if let Some((a, b)) = range {
        c.arg(format!("--header=Range: bytes={a}-{b}"));
    }
    c.arg(url);
    quiet(c).spawn().map_err(|_| "Downloading needs curl or wget. Install curl, then try again.".to_string())
}

fn refused(c: &mut Child) -> bool {
    let _ = c.kill();
    c.wait().ok().and_then(|s| s.code()).map(|c| c == 22 || c == 8).unwrap_or(false)
}

struct Shared<'a> {
    part: &'a Part,
    path: PathBuf,
    sums_path: PathBuf,
    blocks: u64,
    sums: Mutex<Vec<u8>>,
    queue: Mutex<VecDeque<(u64, u64)>>,
    fault: Mutex<Option<String>>,
    dead: AtomicBool,
    count: bool,
    board: &'a Board,
}

fn disk_word(e: &std::io::Error) -> String {
    match e.raw_os_error() {
        Some(112) if cfg!(windows) => "The drive is full. Free some space, then press Try again.".into(),
        Some(39) if cfg!(windows) => "The drive is full. Free some space, then press Try again.".into(),
        Some(28) if !cfg!(windows) => "The drive is full. Free some space, then press Try again.".into(),
        _ => format!("The drive did not accept the file: {e}"),
    }
}

impl Shared<'_> {
    fn len(&self, i: u64) -> usize {
        (self.part.bytes - i * BLOCK as u64).min(BLOCK as u64) as usize
    }
    fn fail(&self, e: String) {
        hold(&self.fault).get_or_insert(e);
        self.dead.store(true, Ordering::Release);
    }
    fn sum(&self, i: u64) -> [u8; 16] {
        let mut o = [0u8; 16];
        o.copy_from_slice(&hold(&self.sums)[i as usize * 16..i as usize * 16 + 16]);
        o
    }
    fn child(&self, a: u64, b: u64) -> Result<Child, String> {
        let all = a == 0 && b == self.blocks;
        open_url(&self.part.url, (!all).then(|| (a * BLOCK as u64, (b * BLOCK as u64).min(self.part.bytes) - 1)))
    }
    fn write(&self, f: &File, i: u64, buf: &mut Aligned) -> Result<(), String> {
        let n = self.len(i);
        let whole = n.div_ceil(PAGE) * PAGE;
        buf.slice_mut()[n..whole].fill(0);
        os::write_at(f, i * BLOCK as u64, &buf.slice()[..whole]).map_err(|e| disk_word(&e))
    }

    fn stream(&self) {
        let work = || -> Result<(), String> {
            let f = os::open_write_raw(&self.path).map_err(|e| disk_word(&e))?;
            let marks = OpenOptions::new().write(true).open(&self.sums_path).map_err(|e| disk_word(&e))?;
            let mut buf = Aligned::new(BLOCK);
            let (mut turned, mut fails) = (0u32, 0u32);
            while !self.dead.load(Ordering::Acquire) {
                let Some((a, b)) = hold(&self.queue).pop_front() else { return Ok(()) };
                let mut c = self.child(a, b)?;
                let Some(mut out) = c.stdout.take() else { return Err("the download could not start".into()) };
                let mut i = a;
                while i < b && !self.dead.load(Ordering::Acquire) {
                    let n = self.len(i);
                    if out.read_exact(&mut buf.slice_mut()[..n]).is_err() {
                        break;
                    }
                    let p = print(&buf.slice()[..n]);
                    self.write(&f, i, &mut buf)?;
                    os::write_at(&marks, i * 16, &p).map_err(|e| disk_word(&e))?;
                    hold(&self.sums)[i as usize * 16..i as usize * 16 + 16].copy_from_slice(&p);
                    self.board.done.fetch_add(n as u64, Ordering::Relaxed);
                    self.board.net.fetch_add(n as u64, Ordering::Relaxed);
                    self.board.note("");
                    (turned, fails) = (0, 0);
                    i += 1;
                }
                drop(out);
                let no = refused(&mut c);
                if i < b {
                    hold(&self.queue).push_front((i, b));
                    turned += no as u32;
                    fails += 1;
                    if turned >= REFUSED_MOST {
                        return Err(format!("The download server refused {}. Press Try again in a few minutes.", self.part.name));
                    }
                    if fails > 1 {
                        self.board.note(if no { "Waiting for the download server" } else { "Waiting for the internet connection" });
                    }
                    let wait = Instant::now() + Duration::from_secs(if no { 5 * turned as u64 } else { 2 * fails.min(8) as u64 });
                    while Instant::now() < wait && !self.dead.load(Ordering::Acquire) {
                        std::thread::sleep(Duration::from_millis(200));
                    }
                }
            }
            Ok(())
        };
        if let Err(e) = work() {
            self.fail(e);
        }
    }

    fn mend(&self, i: u64, want: &[u8; 16], buf: &mut Aligned) -> Result<(), String> {
        let n = self.len(i);
        for t in 0..6u64 {
            let mut c = self.child(i, i + 1)?;
            let got = c.stdout.take().map(|mut o| o.read_exact(&mut buf.slice_mut()[..n]).is_ok()).unwrap_or(false);
            refused(&mut c);
            if got && print(&buf.slice()[..n]) == *want {
                let f = os::open_write_raw(&self.path).map_err(|e| disk_word(&e))?;
                self.write(&f, i, buf)?;
                f.sync_all().map_err(|e| disk_word(&e))?;
                return Ok(());
            }
            std::thread::sleep(Duration::from_secs(2 + 2 * t));
        }
        Err(format!("A piece of {} could not be repaired. Press Try again.", self.part.name))
    }

    fn check(&self) -> Result<String, String> {
        let at = side(&self.path, ".sha");
        let (mut from, mut sha) = (0u64, Sha::new());
        if let Ok(b) = fs::read(&at) {
            if b.len() == 40 {
                let word = |i: usize| u32::from_le_bytes([b[i], b[i + 1], b[i + 2], b[i + 3]]);
                from = word(0) as u64 | (word(4) as u64) << 32;
                (0..8).for_each(|k| sha.0[k] = word(8 + k * 4));
            }
        }
        if from >= self.blocks || (0..from).any(|i| self.sum(i) == [0; 16]) {
            (from, sha) = (0, Sha::new());
        }
        let f = os::open_raw(&self.path).map_err(|e| disk_word(&e))?;
        let mut buf = Aligned::new(BLOCK);
        for i in from..self.blocks {
            let want = loop {
                if self.dead.load(Ordering::Acquire) {
                    return Err(String::new());
                }
                let s = self.sum(i);
                if s != [0; 16] {
                    break s;
                }
                std::thread::sleep(Duration::from_millis(60));
            };
            let n = self.len(i);
            let good = |buf: &mut Aligned| os::read_at(&f, i * BLOCK as u64, buf.slice_mut()).map(|k| k >= n).unwrap_or(false) && print(&buf.slice()[..n]) == want;
            let mut ok = good(&mut buf) || good(&mut buf);
            for _ in 0..4 {
                if ok {
                    break;
                }
                self.mend(i, &want, &mut buf)?;
                ok = good(&mut buf);
            }
            if !ok {
                return Err("This drive keeps changing the data that is written to it, so it may be failing. Choose another drive in Settings, then try again.".into());
            }
            if self.count {
                self.board.done.fetch_add(n as u64, Ordering::Relaxed);
            }
            if i + 1 == self.blocks {
                return Ok(sha.end(&buf.slice()[..n], self.part.bytes));
            }
            sha.whole(&buf.slice()[..n]);
            if i % 32 == 31 && !self.count {
                let mut b = (i + 1).to_le_bytes().to_vec();
                sha.0.iter().for_each(|w| b.extend_from_slice(&w.to_le_bytes()));
                let _ = swap_in(&at, &b);
            }
        }
        Err("the file is empty".into())
    }
}

fn hash_file(p: &Path, bytes: u64, board: &Board) -> Option<String> {
    let f = os::open_raw(p).ok()?;
    let mut buf = Aligned::new(BLOCK);
    let mut sha = Sha::new();
    let blocks = bytes.div_ceil(BLOCK as u64);
    for i in 0..blocks {
        let n = (bytes - i * BLOCK as u64).min(BLOCK as u64) as usize;
        if os::read_at(&f, i * BLOCK as u64, buf.slice_mut()).ok()? < n {
            return None;
        }
        board.done.fetch_add(n as u64, Ordering::Relaxed);
        if i + 1 == blocks {
            return Some(sha.end(&buf.slice()[..n], bytes));
        }
        sha.whole(buf.slice());
    }
    None
}

fn size(p: &Path) -> u64 {
    fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

fn adopt(part: &Path, bytes: u64, sums: &mut [u8]) {
    let Ok(f) = File::open(part) else { return };
    let mut b = vec![0u8; BLOCK];
    for i in 0..(size(part).min(bytes) / BLOCK as u64) {
        if os::read_at(&f, i * BLOCK as u64, &mut b).map(|n| n < BLOCK).unwrap_or(true) {
            return;
        }
        sums[i as usize * 16..i as usize * 16 + 16].copy_from_slice(&print(&b));
    }
}

fn fetch(p: &Part, dir: &Path, board: &Board) -> Result<(), String> {
    let end = dir.join(&p.name);
    let before = board.done.load(Ordering::Relaxed);
    let path = side(&end, ".part");
    let sums_path = side(&path, ".sums");
    let kept = side(&end, ".sums");
    let blocks = p.bytes.div_ceil(BLOCK as u64);
    if size(&end) == p.bytes {
        board.stage("checking");
        let sums = fs::read(&kept).unwrap_or_default();
        let got = if sums.len() as u64 == blocks * 16 {
            Some(Shared { part: p, path: end.clone(), sums_path: kept.clone(), blocks, sums: Mutex::new(sums), queue: Mutex::default(), fault: Mutex::new(None), dead: AtomicBool::new(false), count: true, board }.check()?)
        } else {
            hash_file(&end, p.bytes, board)
        };
        if got.as_deref() == Some(p.sha.as_str()) {
            board.done.store(before + p.bytes, Ordering::Relaxed);
            return Ok(());
        }
        board.done.store(before, Ordering::Relaxed);
        fs::remove_file(&end).map_err(|_| format!("{} is damaged and in use. Turn the model off, then press Try again.", p.name))?;
        let _ = fs::remove_file(&kept);
    }
    for again in [false, true] {
        let mut sums = fs::read(&sums_path).unwrap_or_default();
        if sums.len() as u64 != blocks * 16 || !path.exists() {
            let _ = fs::remove_file(side(&path, ".sha"));
            sums = vec![0; blocks as usize * 16];
            if path.exists() && !again {
                board.stage("checking");
                adopt(&path, p.bytes, &mut sums);
            }
            fs::write(&sums_path, &sums).map_err(|e| disk_word(&e))?;
        }
        {
            let f = OpenOptions::new().create(true).write(true).truncate(false).open(&path).map_err(|e| disk_word(&e))?;
            os::mark_sparse(&f);
            f.set_len(p.bytes).map_err(|e| disk_word(&e))?;
        }
        let mut queue = VecDeque::new();
        let mut have = 0u64;
        let mut i = 0;
        while i < blocks {
            let there = |i: u64| sums[i as usize * 16..i as usize * 16 + 16] != [0; 16];
            if there(i) {
                have += (p.bytes - i * BLOCK as u64).min(BLOCK as u64);
                i += 1;
                continue;
            }
            let from = i;
            while i < blocks && i - from < RUN && !there(i) {
                i += 1;
            }
            queue.push_back((from, i));
        }
        board.done.store(before + have, Ordering::Relaxed);
        board.stage(if queue.is_empty() { "verifying" } else { "downloading" });
        let hands = (queue.len() as u64).min(STREAMS);
        let sh = Shared { part: p, path: path.clone(), sums_path: sums_path.clone(), blocks, sums: Mutex::new(sums), queue: Mutex::new(queue), fault: Mutex::new(None), dead: AtomicBool::new(false), count: false, board };
        let got = std::thread::scope(|s| {
            let v: Vec<_> = (0..hands).map(|_| s.spawn(|| sh.stream())).collect();
            let c = s.spawn(|| {
                let r = sh.check();
                if r.is_err() {
                    sh.dead.store(true, Ordering::Release);
                }
                r
            });
            for h in v {
                let _ = h.join();
            }
            if !sh.dead.load(Ordering::Acquire) {
                board.stage("verifying");
            }
            c.join().unwrap_or_else(|_| Err("the file check stopped".into()))
        });
        if let Some(e) = hold(&sh.fault).take() {
            return Err(e);
        }
        if got? == p.sha {
            let f = OpenOptions::new().write(true).open(&path).map_err(|e| disk_word(&e))?;
            f.set_len(p.bytes).and_then(|_| f.sync_all()).map_err(|e| disk_word(&e))?;
            drop(f);
            fs::rename(&path, &end).map_err(|e| format!("{} is in use: {e}", p.name))?;
            let _ = fs::rename(&sums_path, &kept);
            let _ = fs::remove_file(side(&path, ".sha"));
            return Ok(());
        }
        for f in [&path, &sums_path, &side(&path, ".sha")] {
            let _ = fs::remove_file(f);
        }
        board.done.store(before, Ordering::Relaxed);
    }
    Err(format!("{} did not match its fingerprint twice, so it was deleted. Press Try again.", p.name))
}

fn work(job: &Job, board: &Board) -> Result<(), String> {
    fs::create_dir_all(&job.dir).map_err(|e| format!("LocalMaxxer could not write to {}: {e}", job.dir.display()))?;
    let list = job.dir.join("manifest.json");
    let known: Vec<(String, u64, String)> = read_json(&list)
        .and_then(|j| Some(j.get("files")?.as_arr()?.iter().filter_map(|f| Some((f.str_of("file")?.to_string(), f.num_of("bytes")? as u64, f.str_of("sha256")?.to_string()))).collect()))
        .unwrap_or_default();
    let mut good: Vec<Json> = Vec::new();
    for p in &job.parts {
        let had = !job.recheck && known.iter().any(|k| k.0 == p.name && k.1 == p.bytes && k.2 == p.sha) && size(&job.dir.join(&p.name)) == p.bytes;
        if had {
            board.done.fetch_add(p.bytes, Ordering::Relaxed);
        } else {
            fetch(p, &job.dir, board)?;
        }
        good.push(Json::obj().set("file", p.name.as_str()).set("bytes", p.bytes as f64).set("sha256", p.sha.as_str()));
        if !had {
            let j = Json::obj().set("repo", job.repo.as_str()).set("revision", job.revision.as_str()).set("files", good.clone());
            swap_in(&list, j.to_string().as_bytes()).map_err(|e| disk_word(&e))?;
        }
    }
    if job.after == "deepseek" {
        board.stage("preparing");
        board.done.store(board.total, Ordering::Relaxed);
        crate::deepseek::pack(&job.dir, &mut |_, _| {})?;
    }
    Ok(())
}

pub fn run(file: &Path) -> i32 {
    let job = match read_job(file) {
        Ok(j) => Arc::new(j),
        Err(e) => {
            eprintln!("error: {e}");
            return 2;
        }
    };
    let Some(_turn) = take_turn(&job) else { return 0 };
    os::below_normal_process();
    let board = Arc::new(Board { done: AtomicU64::new(0), net: AtomicU64::new(0), total: job.parts.iter().map(|p| p.bytes).sum(), stage: Mutex::new("checking"), note: Mutex::new("") });
    let quiet = Arc::new(AtomicBool::new(false));
    let hand = {
        let (job, board, quiet) = (job.clone(), board.clone(), quiet.clone());
        std::thread::spawn(move || beat(&job, &board, &quiet))
    };
    let r = work(&job, &board);
    quiet.store(true, Ordering::Release);
    let _ = hand.join();
    match r {
        Ok(()) => {
            board.done.store(board.total, Ordering::Relaxed);
            last_word(&job, &board, "done", None);
            0
        }
        Err(e) => {
            last_word(&job, &board, "error", Some(&e));
            1
        }
    }
}
