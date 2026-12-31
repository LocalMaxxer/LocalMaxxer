#![allow(non_camel_case_types)]

use std::ffi::c_void;
use std::os::raw::{c_char, c_int, c_long};

extern "C" {
    fn mmap(addr: *mut c_void, len: usize, prot: c_int, flags: c_int, fd: c_int, off: i64) -> *mut c_void;
    fn munmap(addr: *mut c_void, len: usize) -> c_int;
    fn madvise(addr: *mut c_void, len: usize, advice: c_int) -> c_int;
    fn getrusage(who: c_int, usage: *mut [c_long; 18]) -> c_int;
    fn setpriority(which: c_int, who: u32, prio: c_int) -> c_int;
    fn kill(pid: c_int, sig: c_int) -> c_int;
    fn flock(fd: c_int, how: c_int) -> c_int;
    fn sysconf(name: c_int) -> c_long;
    fn dlopen(name: *const c_char, flags: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, name: *const c_char) -> *mut c_void;
}

#[cfg(target_os = "linux")]
extern "C" {
    fn syscall(num: c_long, ...) -> c_long;
}

#[cfg(target_os = "macos")]
extern "C" {
    fn sysctlbyname(name: *const c_char, old: *mut c_void, oldlen: *mut usize, new: *mut c_void, newlen: usize) -> c_int;
}

const PROT_READ: c_int = 1;
const MAP_PRIVATE: c_int = 2;
const MADV_RANDOM: c_int = 1;
const MADV_WILLNEED: c_int = 3;
const MADV_DONTNEED: c_int = 4;
const RTLD_NOW: c_int = 2;
#[cfg(target_os = "macos")]
const SC_PAGESIZE: c_int = 29;
#[cfg(not(target_os = "macos"))]
const SC_PAGESIZE: c_int = 30;

pub struct MappedFile {
    base: *const u8,
    len: usize,
    _file: std::fs::File,
}

unsafe impl Send for MappedFile {}
unsafe impl Sync for MappedFile {}

impl MappedFile {
    pub fn open(path: &std::path::Path) -> Result<MappedFile, String> {
        use std::os::unix::io::AsRawFd;
        let file = std::fs::File::open(path).map_err(|e| format!("cannot open {}: {e}", path.display()))?;
        let len = file.metadata().map_err(|e| format!("cannot size {}: {e}", path.display()))?.len() as usize;
        if len == 0 {
            return Err(format!("{} is empty", path.display()));
        }
        let base = unsafe { mmap(std::ptr::null_mut(), len, PROT_READ, MAP_PRIVATE, file.as_raw_fd(), 0) };
        if base.is_null() || base as isize == -1 {
            return Err(format!("cannot map {}", path.display()));
        }
        Ok(MappedFile { base: base as *const u8, len, _file: file })
    }

    pub fn bytes(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.base, self.len) }
    }
}

impl Drop for MappedFile {
    fn drop(&mut self) {
        unsafe { munmap(self.base as *mut c_void, self.len) };
    }
}

fn page() -> usize {
    let p = unsafe { sysconf(SC_PAGESIZE) };
    if p > 0 { p as usize } else { 4096 }
}

pub fn wait_for_process_exit(pid: u32) -> bool {
    if unsafe { kill(pid as c_int, 0) } != 0 {
        return false;
    }
    while unsafe { kill(pid as c_int, 0) } == 0 {
        std::thread::sleep(std::time::Duration::from_millis(400));
    }
    true
}

pub fn prefetch(parts: &[&[u8]]) {
    let pg = page();
    for p in parts.iter().filter(|p| !p.is_empty()) {
        let start = p.as_ptr() as usize & !(pg - 1);
        let end = p.as_ptr() as usize + p.len();
        unsafe { madvise(start as *mut c_void, end - start, MADV_WILLNEED) };
    }
}

pub fn release(parts: &[&[u8]]) {
    let pg = page();
    for p in parts.iter().filter(|p| !p.is_empty()) {
        let start = (p.as_ptr() as usize + pg - 1) & !(pg - 1);
        let end = (p.as_ptr() as usize + p.len()) & !(pg - 1);
        if end > start {
            unsafe { madvise(start as *mut c_void, end - start, MADV_DONTNEED) };
        }
    }
}

pub fn random_access(parts: &[&[u8]]) {
    let pg = page();
    for p in parts.iter().filter(|p| !p.is_empty()) {
        let start = p.as_ptr() as usize & !(pg - 1);
        let end = p.as_ptr() as usize + p.len();
        unsafe { madvise(start as *mut c_void, end - start, MADV_RANDOM) };
    }
}

pub fn warm(parts: &[&[u8]]) -> u64 {
    prefetch(parts);
    let mut sum = 0u64;
    for p in parts {
        let mut o = 0;
        while o < p.len() {
            sum = sum.wrapping_add(unsafe { std::ptr::read_volatile(p.as_ptr().add(o)) } as u64);
            o += 4096;
        }
    }
    sum
}

pub fn below_normal_process() {
    unsafe { setpriority(0, 0, 10) };
}

pub struct PerfHold(Option<std::process::Child>);

#[cfg(target_os = "linux")]
pub fn perf_hold() -> PerfHold {
    use std::process::{Command, Stdio};
    if std::env::var("LMX_NOPERF").is_ok() {
        return PerfHold(None);
    }
    let child = Command::new("powerprofilesctl")
        .args(["launch", "--profile", "performance", "--reason", "Generating a reply", "--appid", "LocalMaxxer", "cat"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .ok();
    PerfHold(child)
}

#[cfg(not(target_os = "linux"))]
pub fn perf_hold() -> PerfHold {
    PerfHold(None)
}

impl Drop for PerfHold {
    fn drop(&mut self) {
        if let Some(mut c) = self.0.take() {
            drop(c.stdin.take());
            std::thread::spawn(move || {
                let _ = c.wait();
            });
        }
    }
}

#[cfg(target_os = "linux")]
pub fn background_priority() {
    unsafe {
        setpriority(0, 0, 15);
        syscall(if cfg!(target_arch = "aarch64") { 30 } else { 251 }, 1 as c_int, 0 as c_int, ((2 << 13) | 7) as c_int);
    }
}

#[cfg(target_os = "macos")]
pub fn background_priority() {
    unsafe { setpriority(3, 0, 0x1000) };
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn background_priority() {}

fn rusage() -> Option<[c_long; 18]> {
    let mut r = [0 as c_long; 18];
    (unsafe { getrusage(0, &mut r) } == 0).then_some(r)
}

pub fn page_faults() -> u64 {
    rusage().map(|r| (r[8] + r[9]) as u64).unwrap_or(0)
}

#[cfg(target_os = "linux")]
fn proc_kb(file: &str, key: &str) -> Option<u64> {
    let s = std::fs::read_to_string(file).ok()?;
    let line = s.lines().find(|l| l.starts_with(key))?;
    line[key.len()..].trim().trim_end_matches("kB").trim().parse::<u64>().ok().map(|k| k * 1024)
}

#[cfg(target_os = "linux")]
pub fn process_memory() -> Option<(u64, u64)> {
    let rss = proc_kb("/proc/self/status", "VmRSS:")?;
    let anon = proc_kb("/proc/self/status", "RssAnon:").unwrap_or(rss);
    Some((rss, anon))
}

#[cfg(target_os = "macos")]
pub fn process_memory() -> Option<(u64, u64)> {
    extern "C" {
        fn proc_pid_rusage(pid: c_int, flavor: c_int, buffer: *mut c_void) -> c_int;
    }
    let mut r = [0u64; 64];
    let ok = unsafe { proc_pid_rusage(std::process::id() as c_int, 2, r.as_mut_ptr() as *mut c_void) } == 0;
    ok.then_some((r[8], r[9]))
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn process_memory() -> Option<(u64, u64)> {
    let r = rusage()?;
    let peak = r[4] as u64;
    Some((peak, peak))
}

pub struct MemStatus {
    pub total: u64,
    pub avail: u64,
}

#[cfg(target_os = "linux")]
pub fn memory_status() -> Option<MemStatus> {
    let total = proc_kb("/proc/meminfo", "MemTotal:")?;
    let avail = proc_kb("/proc/meminfo", "MemAvailable:").or_else(|| proc_kb("/proc/meminfo", "MemFree:"))?;
    let mapped = proc_kb("/proc/self/status", "RssFile:").unwrap_or(0);
    Some(MemStatus { total, avail: avail.saturating_sub(mapped) })
}

#[cfg(target_os = "linux")]
pub fn installed_memory() -> Option<u64> {
    let dir = std::path::Path::new("/sys/devices/system/memory");
    let block = u64::from_str_radix(std::fs::read_to_string(dir.join("block_size_bytes")).ok()?.trim(), 16).ok()?;
    let online = std::fs::read_dir(dir)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("memory"))
        .filter(|e| std::fs::read_to_string(e.path().join("online")).map(|s| s.trim() == "1").unwrap_or(false))
        .count() as u64;
    (online > 0).then_some(online * block)
}

#[cfg(not(target_os = "linux"))]
pub fn installed_memory() -> Option<u64> {
    None
}

#[cfg(target_os = "macos")]
fn sysctl_u64(name: &str) -> Option<u64> {
    let key = std::ffi::CString::new(name).ok()?;
    let mut buf = [0u8; 8];
    let mut len = buf.len();
    if unsafe { sysctlbyname(key.as_ptr(), buf.as_mut_ptr() as *mut c_void, &mut len, std::ptr::null_mut(), 0) } != 0 {
        return None;
    }
    Some(match len {
        4 => u32::from_le_bytes([buf[0], buf[1], buf[2], buf[3]]) as u64,
        8 => u64::from_le_bytes(buf),
        _ => return None,
    })
}

#[cfg(all(target_os = "macos", target_arch = "aarch64"))]
pub fn cpu_brand() -> Option<String> {
    let mut buf = [0u8; 128];
    let mut len = buf.len();
    if unsafe { sysctlbyname(c"machdep.cpu.brand_string".as_ptr(), buf.as_mut_ptr() as *mut c_void, &mut len, std::ptr::null_mut(), 0) } != 0 {
        return None;
    }
    let s = String::from_utf8_lossy(&buf[..len.min(buf.len())]).trim_matches(char::from(0)).trim().to_string();
    (!s.is_empty()).then_some(s)
}

#[cfg(all(not(target_os = "macos"), target_arch = "aarch64"))]
pub fn cpu_brand() -> Option<String> {
    None
}

#[cfg(target_os = "macos")]
pub fn memory_status() -> Option<MemStatus> {
    let total = sysctl_u64("hw.memsize")?;
    let level = sysctl_u64("kern.memorystatus_level").unwrap_or(50).min(100);
    Some(MemStatus { total, avail: total / 100 * level })
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn memory_status() -> Option<MemStatus> {
    None
}

#[derive(Default, Clone)]
pub struct CpuTopology {
    pub physical_cores: u32,
    pub logical_processors: u32,
    pub perf_cores: u32,
    pub efficiency_cores: u32,
    pub smt: bool,
    pub l2_bytes_total: u64,
    pub l3_bytes_total: u64,
}

#[cfg(target_os = "linux")]
fn cpu_list_len(s: &str) -> u32 {
    s.trim()
        .split(',')
        .filter(|p| !p.is_empty())
        .map(|p| match p.split_once('-') {
            Some((a, b)) => b.trim().parse::<u32>().unwrap_or(0).saturating_sub(a.trim().parse::<u32>().unwrap_or(0)) + 1,
            None => 1,
        })
        .sum()
}

#[cfg(target_os = "linux")]
fn cache_bytes(s: &str) -> u64 {
    let s = s.trim();
    let (n, mul) = if let Some(k) = s.strip_suffix('K') { (k, 1024) } else if let Some(m) = s.strip_suffix('M') { (m, 1 << 20) } else { (s, 1) };
    n.parse::<u64>().unwrap_or(0) * mul
}

#[cfg(target_os = "linux")]
pub fn cpu_topology() -> Option<CpuTopology> {
    use std::collections::HashSet;
    let rd = |p: String| std::fs::read_to_string(p).ok();
    let logical = std::thread::available_parallelism().map(|n| n.get() as u32).unwrap_or(1);
    let mut cores = HashSet::new();
    let mut l2 = HashSet::new();
    let mut l3 = HashSet::new();
    let mut t = CpuTopology { logical_processors: logical, ..Default::default() };
    for cpu in 0..logical.max(1) {
        let base = format!("/sys/devices/system/cpu/cpu{cpu}");
        let core = rd(format!("{base}/topology/core_id")).unwrap_or_default();
        let pkg = rd(format!("{base}/topology/physical_package_id")).unwrap_or_default();
        cores.insert(format!("{}:{}", pkg.trim(), core.trim()));
        for idx in 0..8 {
            let c = format!("{base}/cache/index{idx}");
            let Some(level) = rd(format!("{c}/level")) else { break };
            let kind = rd(format!("{c}/type")).unwrap_or_default();
            if kind.trim() == "Instruction" {
                continue;
            }
            let shared = rd(format!("{c}/shared_cpu_list")).unwrap_or_default().trim().to_string();
            let size = cache_bytes(&rd(format!("{c}/size")).unwrap_or_default());
            match level.trim() {
                "2" if l2.insert(shared.clone()) => t.l2_bytes_total += size,
                "3" if l3.insert(shared.clone()) => t.l3_bytes_total += size,
                _ => {}
            }
        }
    }
    t.physical_cores = (cores.len() as u32).max(1);
    t.smt = logical > t.physical_cores;
    let atoms = rd("/sys/devices/cpu_atom/cpus".into()).map(|s| cpu_list_len(&s)).unwrap_or(0);
    t.efficiency_cores = atoms.min(t.physical_cores);
    t.perf_cores = (t.physical_cores - t.efficiency_cores).max(1);
    Some(t)
}

#[cfg(target_os = "macos")]
pub fn cpu_topology() -> Option<CpuTopology> {
    let physical = sysctl_u64("hw.physicalcpu")? as u32;
    let logical = sysctl_u64("hw.logicalcpu").unwrap_or(physical as u64) as u32;
    let perf = sysctl_u64("hw.perflevel0.physicalcpu").map(|v| v as u32).unwrap_or(physical);
    Some(CpuTopology {
        physical_cores: physical,
        logical_processors: logical,
        perf_cores: perf.min(physical).max(1),
        efficiency_cores: physical.saturating_sub(perf),
        smt: logical > physical,
        l2_bytes_total: sysctl_u64("hw.perflevel0.l2cachesize").or_else(|| sysctl_u64("hw.l2cachesize")).unwrap_or(0),
        l3_bytes_total: sysctl_u64("hw.l3cachesize").unwrap_or(0),
    })
}

#[cfg(not(any(target_os = "linux", target_os = "macos")))]
pub fn cpu_topology() -> Option<CpuTopology> {
    let n = std::thread::available_parallelism().map(|n| n.get() as u32).ok()?;
    Some(CpuTopology { physical_cores: n, logical_processors: n, perf_cores: n, ..Default::default() })
}

#[derive(Clone, Debug)]
pub struct MemModule {
    pub size_mb: u64,
    pub kind: &'static str,
    pub speed_mts: u32,
    pub configured_mts: u32,
}

fn smbios_mem_kind(t: u8) -> &'static str {
    match t {
        0x18 => "DDR3",
        0x1A => "DDR4",
        0x1B => "LPDDR",
        0x1C => "LPDDR2",
        0x1D => "LPDDR3",
        0x1E => "LPDDR4",
        0x22 => "DDR5",
        0x23 => "LPDDR5",
        _ => "unknown",
    }
}

fn rd_u16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}

fn rd_u32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}

pub fn memory_modules() -> Vec<MemModule> {
    let Ok(table) = std::fs::read("/sys/firmware/dmi/tables/DMI") else { return Vec::new() };
    let mut out = Vec::new();
    let mut off = 0usize;
    while off + 4 <= table.len() {
        let typ = table[off];
        let flen = table[off + 1] as usize;
        if flen < 4 || off + flen > table.len() {
            break;
        }
        let s = &table[off..off + flen];
        if typ == 17 && flen >= 0x17 {
            let raw = rd_u16(s, 0x0C);
            let size_mb = match raw {
                0 | 0xFFFF => 0,
                0x7FFF if flen >= 0x20 => (rd_u32(s, 0x1C) & 0x7FFF_FFFF) as u64,
                r if r & 0x8000 != 0 => ((r & 0x7FFF) as u64) / 1024,
                r => r as u64,
            };
            if size_mb > 0 {
                let speed = rd_u16(s, 0x15) as u32;
                let conf = if flen >= 0x22 { rd_u16(s, 0x20) as u32 } else { 0 };
                out.push(MemModule { size_mb, kind: smbios_mem_kind(s[0x12]), speed_mts: speed, configured_mts: conf });
            }
        }
        if typ == 127 {
            break;
        }
        let mut p = off + flen;
        while p + 1 < table.len() && !(table[p] == 0 && table[p + 1] == 0) {
            p += 1;
        }
        off = p + 2;
    }
    out
}

pub fn disable_power_throttling() -> bool {
    false
}

fn is_mark(cp: u32) -> bool {
    matches!(cp,
        0x0300..=0x036F | 0x0483..=0x0489 | 0x0591..=0x05BD | 0x05BF | 0x05C1..=0x05C2 | 0x05C4..=0x05C5 | 0x05C7
        | 0x0610..=0x061A | 0x064B..=0x065F | 0x0670 | 0x06D6..=0x06DC | 0x06DF..=0x06E4 | 0x06E7..=0x06E8 | 0x06EA..=0x06ED
        | 0x0900..=0x0903 | 0x093A..=0x094F | 0x0951..=0x0957 | 0x0962..=0x0963 | 0x0981..=0x0983 | 0x09BC | 0x09BE..=0x09CD
        | 0x0A01..=0x0A03 | 0x0A3C..=0x0A51 | 0x0A81..=0x0A83 | 0x0ABC..=0x0ACD | 0x0B01..=0x0B03 | 0x0B3C..=0x0B57
        | 0x0B82 | 0x0BBE..=0x0BCD | 0x0C00..=0x0C04 | 0x0C3E..=0x0C56 | 0x0C81..=0x0C83 | 0x0CBC..=0x0CD6 | 0x0D00..=0x0D03
        | 0x0D3B..=0x0D4D | 0x0D57 | 0x0E31 | 0x0E34..=0x0E3A | 0x0E47..=0x0E4E | 0x0EB1 | 0x0EB4..=0x0EBC | 0x0EC8..=0x0ECD
        | 0x0F18..=0x0F19 | 0x0F35 | 0x0F37 | 0x0F39 | 0x0F71..=0x0F84 | 0x102B..=0x103E | 0x1AB0..=0x1AFF | 0x1DC0..=0x1DFF
        | 0x20D0..=0x20FF | 0x302A..=0x302F | 0x3099..=0x309A | 0xFE00..=0xFE0F | 0xFE20..=0xFE2F)
}

pub fn unicode_category(c: char) -> i8 {
    let cp = c as u32;
    if is_mark(cp) {
        6
    } else if c.is_alphabetic() {
        if c.is_uppercase() { 1 } else if c.is_lowercase() { 2 } else { 5 }
    } else if c.is_numeric() {
        if c.is_ascii_digit() || c.to_digit(10).is_some() { 9 } else { 11 }
    } else if c.is_whitespace() {
        12
    } else {
        0
    }
}

pub fn vulkan_get_instance_proc_addr() -> Option<*mut c_void> {
    use std::os::unix::ffi::OsStrExt;
    #[cfg(target_os = "macos")]
    {
        static ONCE: std::sync::Once = std::sync::Once::new();
        ONCE.call_once(|| {
            for (k, v) in [("MVK_CONFIG_USE_METAL_ARGUMENT_BUFFERS", "0"), ("MVK_CONFIG_LOG_LEVEL", "1")] {
                if std::env::var_os(k).is_none() {
                    std::env::set_var(k, v);
                }
            }
        });
    }
    let names: &[&str] = if cfg!(target_os = "macos") { &["libvulkan.1.dylib", "libvulkan.dylib", "libMoltenVK.dylib"] } else { &["libvulkan.so.1", "libvulkan.so"] };
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if cfg!(target_os = "macos") {
        if let Some(d) = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf())) {
            dirs.push(d);
        }
        dirs.push("/opt/homebrew/lib".into());
        dirs.push("/usr/local/lib".into());
    }
    let mut tries: Vec<Vec<u8>> = dirs.iter().flat_map(|d| names.iter().map(move |n| d.join(n).as_os_str().as_bytes().to_vec())).filter(|p| std::path::Path::new(std::ffi::OsStr::from_bytes(p)).exists()).collect();
    tries.extend(names.iter().map(|n| n.as_bytes().to_vec()));
    for mut n in tries {
        n.push(0);
        let h = unsafe { dlopen(n.as_ptr() as *const c_char, RTLD_NOW) };
        if h.is_null() {
            continue;
        }
        let f = unsafe { dlsym(h, b"vkGetInstanceProcAddr\0".as_ptr() as *const c_char) };
        if !f.is_null() {
            return Some(f);
        }
    }
    None
}

const DIRECT_PAGE: usize = 4096;
#[cfg(target_os = "linux")]
const DIRECT: i32 = if cfg!(any(target_arch = "aarch64", target_arch = "arm")) { 0x10000 } else { 0x4000 };

#[cfg(target_os = "linux")]
pub fn open_raw(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().read(true).custom_flags(DIRECT).open(path).or_else(|_| std::fs::File::open(path))
}

#[cfg(not(target_os = "linux"))]
pub fn open_raw(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    std::fs::File::open(path)
}

pub fn open_wide(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    open_raw(path)
}

pub fn read_at(f: &std::fs::File, off: u64, buf: &mut [u8]) -> std::io::Result<usize> {
    use std::os::unix::fs::FileExt;
    let mut got = 0;
    while got < buf.len() {
        let n = match f.read_at(&mut buf[got..], off + got as u64) {
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if n == 0 {
            break;
        }
        got += n;
        if n % DIRECT_PAGE != 0 {
            break;
        }
    }
    Ok(got)
}

pub fn read_many(f: &std::fs::File, at: &[u64], bufs: &mut [u8]) -> Result<(), String> {
    if at.is_empty() {
        return Ok(());
    }
    let each = bufs.len() / at.len() / DIRECT_PAGE * DIRECT_PAGE;
    let list: Vec<(u64, usize, usize)> = at.iter().enumerate().map(|(i, o)| (*o, i * each, each)).collect();
    read_spans(f, &list, bufs)
}

pub fn read_spans(f: &std::fs::File, list: &[(u64, usize, usize)], buf: &mut [u8]) -> Result<(), String> {
    let mut jobs: Vec<(u64, &mut [u8])> = Vec::with_capacity(list.len());
    let (mut rest, mut from) = (buf, 0);
    for (off, at, len) in list {
        let (_, r) = rest.split_at_mut(at - from);
        let (a, r) = r.split_at_mut(*len);
        jobs.push((*off, a));
        rest = r;
        from = at + len;
    }
    let per = jobs.len().div_ceil(8).max(1);
    let bad = std::sync::Mutex::new(None);
    std::thread::scope(|s| {
        for part in jobs.chunks_mut(per) {
            let bad = &bad;
            s.spawn(move || {
                for (off, buf) in part.iter_mut() {
                    if let Err(e) = read_at(f, *off, buf) {
                        *bad.lock().unwrap_or_else(|p| p.into_inner()) = Some(e.to_string());
                    }
                }
            });
        }
    });
    bad.into_inner().unwrap_or_else(|p| p.into_inner()).map_or(Ok(()), Err)
}

#[cfg(target_os = "linux")]
pub fn open_write_raw(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().write(true).custom_flags(DIRECT).open(path).or_else(|_| std::fs::OpenOptions::new().write(true).open(path))
}

#[cfg(not(target_os = "linux"))]
pub fn open_write_raw(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    std::fs::OpenOptions::new().write(true).open(path)
}

pub fn write_at(f: &std::fs::File, off: u64, buf: &[u8]) -> std::io::Result<()> {
    std::os::unix::fs::FileExt::write_all_at(f, buf, off)
}

pub fn mark_sparse(_f: &std::fs::File) {}

pub fn start_alone(_: &[&str]) -> bool {
    false
}

pub fn lock_file(path: &std::path::Path) -> Option<std::fs::File> {
    use std::os::fd::AsRawFd;
    let f = std::fs::OpenOptions::new().create(true).truncate(false).write(true).open(path).ok()?;
    (unsafe { flock(f.as_raw_fd(), 6) } == 0).then_some(f)
}

pub fn card_memory_taken(_card: [u8; 8]) -> Option<u64> {
    None
}

#[cfg(target_os = "linux")]
pub fn igpu_carveout_bytes(vendor_id: u32, device_id: u32) -> (u64, u64) {
    let Ok(entries) = std::fs::read_dir("/sys/class/drm") else {
        return (0, 0);
    };
    for e in entries.flatten() {
        let name = e.file_name();
        let name = name.to_string_lossy();
        if !name.starts_with("card") || name.contains('-') {
            continue;
        }
        let dev = e.path().join("device");
        let hex = |f: &str| {
            std::fs::read_to_string(dev.join(f))
                .ok()
                .and_then(|s| u32::from_str_radix(s.trim().trim_start_matches("0x"), 16).ok())
        };
        if hex("vendor") == Some(vendor_id) && hex("device") == Some(device_id) {
            let total = std::fs::read_to_string(dev.join("mem_info_vram_total"))
                .ok()
                .and_then(|s| s.trim().parse::<u64>().ok())
                .unwrap_or(0);
            if total > 0 {
                let used = std::fs::read_to_string(dev.join("mem_info_vram_used"))
                    .ok()
                    .and_then(|s| s.trim().parse::<u64>().ok())
                    .unwrap_or(0);
                return (total, total.saturating_sub(used));
            }
        }
    }
    (0, 0)
}

#[cfg(not(target_os = "linux"))]
pub fn igpu_carveout_bytes(_vendor_id: u32, _device_id: u32) -> (u64, u64) {
    (0, 0)
}
