#![allow(non_snake_case, non_camel_case_types, clippy::upper_case_acronyms)]

use std::ffi::c_void;

type BOOL = i32;
type HANDLE = *mut c_void;
type HMODULE = *mut c_void;

#[repr(C)]
struct MEMORYSTATUSEX {
    dwLength: u32,
    dwMemoryLoad: u32,
    ullTotalPhys: u64,
    ullAvailPhys: u64,
    ullTotalPageFile: u64,
    ullAvailPageFile: u64,
    ullTotalVirtual: u64,
    ullAvailVirtual: u64,
    ullAvailExtendedVirtual: u64,
}

#[repr(C)]
struct PROCESS_POWER_THROTTLING_STATE {
    Version: u32,
    ControlMask: u32,
    StateMask: u32,
}

#[repr(C)]
struct WIN32_MEMORY_RANGE_ENTRY {
    VirtualAddress: *mut c_void,
    NumberOfBytes: usize,
}

#[link(name = "kernel32")]
extern "system" {
    fn PrefetchVirtualMemory(hProcess: HANDLE, NumberOfEntries: usize, VirtualAddresses: *const WIN32_MEMORY_RANGE_ENTRY, Flags: u32) -> BOOL;
    fn VirtualUnlock(lpAddress: *mut c_void, dwSize: usize) -> BOOL;
    fn GetCurrentThread() -> HANDLE;
    fn SetThreadPriority(hThread: HANDLE, nPriority: i32) -> BOOL;
    fn SetPriorityClass(hProcess: HANDLE, dwPriorityClass: u32) -> BOOL;
    fn GlobalMemoryStatusEx(lpBuffer: *mut MEMORYSTATUSEX) -> BOOL;
    fn GetLogicalProcessorInformationEx(RelationshipType: i32, Buffer: *mut u8, ReturnedLength: *mut u32) -> BOOL;
    fn GetSystemFirmwareTable(Provider: u32, TableId: u32, Buffer: *mut u8, BufferSize: u32) -> u32;
    fn LoadLibraryW(lpLibFileName: *const u16) -> HMODULE;
    fn GetProcAddress(hModule: HMODULE, lpProcName: *const u8) -> *mut c_void;
    fn GetCurrentProcess() -> HANDLE;
    fn SetProcessInformation(hProcess: HANDLE, Class: i32, Info: *mut c_void, Size: u32) -> BOOL;
    pub fn OpenProcess(dwDesiredAccess: u32, bInheritHandle: BOOL, dwProcessId: u32) -> HANDLE;
    fn WaitForSingleObject(hHandle: HANDLE, dwMilliseconds: u32) -> u32;
    pub fn CloseHandle(hObject: HANDLE) -> BOOL;
    fn K32GetProcessMemoryInfo(Process: HANDLE, Counters: *mut PROCESS_MEMORY_COUNTERS_EX, cb: u32) -> BOOL;
    fn CreateFileW(name: *const u16, access: u32, share: u32, sec: *mut c_void, disposition: u32, flags: u32, template: HANDLE) -> HANDLE;
    fn CreateFileMappingW(file: HANDLE, sec: *mut c_void, protect: u32, size_high: u32, size_low: u32, name: *const u16) -> HANDLE;
    fn MapViewOfFile(map: HANDLE, access: u32, off_high: u32, off_low: u32, bytes: usize) -> *mut c_void;
    fn UnmapViewOfFile(base: *const c_void) -> BOOL;
    fn GetFileSizeEx(file: HANDLE, size: *mut i64) -> BOOL;
    fn ReadFile(file: HANDLE, buf: *mut u8, len: u32, got: *mut u32, at: *mut OVERLAPPED) -> BOOL;
    fn GetOverlappedResult(file: HANDLE, at: *mut OVERLAPPED, got: *mut u32, wait: BOOL) -> BOOL;
    fn CreateEventW(sec: *mut c_void, manual: BOOL, on: BOOL, name: *const u16) -> HANDLE;
    fn GetLastError() -> u32;
    fn DeviceIoControl(file: HANDLE, code: u32, give: *mut c_void, give_len: u32, take: *mut c_void, take_len: u32, got: *mut u32, at: *mut OVERLAPPED) -> BOOL;
}

#[repr(C)]
struct OVERLAPPED {
    Internal: usize,
    InternalHigh: usize,
    Offset: u32,
    OffsetHigh: u32,
    hEvent: HANDLE,
}

pub struct MappedFile {
    base: *const u8,
    len: usize,
    file: HANDLE,
    map: HANDLE,
}

unsafe impl Send for MappedFile {}
unsafe impl Sync for MappedFile {}

impl MappedFile {
    pub fn open(path: &std::path::Path) -> Result<MappedFile, String> {
        use std::os::windows::ffi::OsStrExt;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
        const GENERIC_READ: u32 = 0x8000_0000;
        const FILE_SHARE_READ: u32 = 1;
        const FILE_SHARE_WRITE: u32 = 2;
        const OPEN_EXISTING: u32 = 3;
        const FILE_ATTRIBUTE_NORMAL: u32 = 0x80;
        const PAGE_READONLY: u32 = 2;
        const FILE_MAP_READ: u32 = 4;
        let invalid = -1isize as HANDLE;
        unsafe {
            let file = CreateFileW(wide.as_ptr(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, std::ptr::null_mut(), OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, std::ptr::null_mut());
            if file == invalid || file.is_null() {
                return Err(format!("cannot open {}", path.display()));
            }
            let mut size = 0i64;
            if GetFileSizeEx(file, &mut size) == 0 || size <= 0 {
                CloseHandle(file);
                return Err(format!("cannot size {}", path.display()));
            }
            let map = CreateFileMappingW(file, std::ptr::null_mut(), PAGE_READONLY, 0, 0, std::ptr::null());
            if map.is_null() {
                CloseHandle(file);
                return Err(format!("cannot map {}", path.display()));
            }
            let base = MapViewOfFile(map, FILE_MAP_READ, 0, 0, 0);
            if base.is_null() {
                CloseHandle(map);
                CloseHandle(file);
                return Err(format!("cannot view {}", path.display()));
            }
            Ok(MappedFile { base: base as *const u8, len: size as usize, file, map })
        }
    }

    pub fn bytes(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.base, self.len) }
    }
}

impl Drop for MappedFile {
    fn drop(&mut self) {
        unsafe {
            UnmapViewOfFile(self.base as *const c_void);
            CloseHandle(self.map);
            CloseHandle(self.file);
        }
    }
}

#[repr(C)]
#[derive(Default)]
struct PROCESS_MEMORY_COUNTERS_EX {
    cb: u32,
    PageFaultCount: u32,
    PeakWorkingSetSize: usize,
    WorkingSetSize: usize,
    QuotaPeakPagedPoolUsage: usize,
    QuotaPagedPoolUsage: usize,
    QuotaPeakNonPagedPoolUsage: usize,
    QuotaNonPagedPoolUsage: usize,
    PagefileUsage: usize,
    PeakPagefileUsage: usize,
    PrivateUsage: usize,
}

pub fn wait_for_process_exit(pid: u32) -> bool {
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const INFINITE: u32 = 0xFFFF_FFFF;
    let h = unsafe { OpenProcess(SYNCHRONIZE, 0, pid) };
    if h.is_null() {
        return false;
    }
    unsafe {
        WaitForSingleObject(h, INFINITE);
        CloseHandle(h);
    }
    true
}

pub fn prefetch(parts: &[&[u8]]) {
    let entries: Vec<WIN32_MEMORY_RANGE_ENTRY> = parts.iter().filter(|p| !p.is_empty()).map(|p| WIN32_MEMORY_RANGE_ENTRY { VirtualAddress: p.as_ptr() as *mut c_void, NumberOfBytes: p.len() }).collect();
    if !entries.is_empty() {
        unsafe { PrefetchVirtualMemory(GetCurrentProcess(), entries.len(), entries.as_ptr(), 0) };
    }
}

pub fn release(parts: &[&[u8]]) {
    for p in parts.iter().filter(|p| !p.is_empty()) {
        unsafe { VirtualUnlock(p.as_ptr() as *mut c_void, p.len()) };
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

pub fn random_access(_parts: &[&[u8]]) {}

pub struct PerfHold;

pub fn perf_hold() -> PerfHold {
    PerfHold
}

pub fn below_normal_process() {
    unsafe { SetPriorityClass(GetCurrentProcess(), 0x4000) };
}

pub fn background_priority() {
    unsafe { SetThreadPriority(GetCurrentThread(), -2) };
}

pub fn page_faults() -> u64 {
    let mut c = PROCESS_MEMORY_COUNTERS_EX { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
    let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) };
    if ok != 0 { c.PageFaultCount as u64 } else { 0 }
}

pub fn process_memory() -> Option<(u64, u64)> {
    let mut c = PROCESS_MEMORY_COUNTERS_EX { cb: std::mem::size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32, ..Default::default() };
    let ok = unsafe { K32GetProcessMemoryInfo(GetCurrentProcess(), &mut c, c.cb) };
    (ok != 0).then_some((c.WorkingSetSize as u64, c.PrivateUsage as u64))
}

pub struct MemStatus {
    pub total: u64,
    pub avail: u64,
}

pub fn card_memory_taken(card: [u8; 8]) -> Option<u64> {
    type Open = unsafe extern "system" fn(*const u16, usize, *mut isize) -> u32;
    type Add = unsafe extern "system" fn(isize, *const u16, usize, *mut isize) -> u32;
    type Collect = unsafe extern "system" fn(isize) -> u32;
    type Values = unsafe extern "system" fn(isize, u32, *mut u32, *mut u32, *mut u8) -> u32;
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (low, high) = (rd_u32(&card, 0), rd_u32(&card, 4));
    let name = format!("luid_0x{high:08x}_0x{low:08x}_");
    unsafe {
        let lib = LoadLibraryW(wide("pdh.dll").as_ptr());
        if lib.is_null() {
            return None;
        }
        let find = |n: &[u8]| Some(GetProcAddress(lib, n.as_ptr())).filter(|p| !p.is_null());
        let open: Open = std::mem::transmute(find(b"PdhOpenQueryW\0")?);
        let add: Add = std::mem::transmute(find(b"PdhAddEnglishCounterW\0")?);
        let collect: Collect = std::mem::transmute(find(b"PdhCollectQueryData\0")?);
        let values: Values = std::mem::transmute(find(b"PdhGetFormattedCounterArrayW\0")?);
        let close: Collect = std::mem::transmute(find(b"PdhCloseQuery\0")?);
        let (mut query, mut counter) = (0isize, 0isize);
        if open(std::ptr::null(), 0, &mut query) != 0 {
            return None;
        }
        let mut read = || -> Option<u64> {
            let (mut size, mut many) = (0u32, 0u32);
            if add(query, wide("\\GPU Adapter Memory(*)\\Dedicated Usage").as_ptr(), 0, &mut counter) != 0 || collect(query) != 0 {
                return None;
            }
            values(counter, 0x400, &mut size, &mut many, std::ptr::null_mut());
            let mut room = vec![0u64; size as usize / 8 + 1];
            let at = room.as_mut_ptr() as *mut u8;
            if size == 0 || values(counter, 0x400, &mut size, &mut many, at) != 0 {
                return None;
            }
            let mut sum = None;
            for i in 0..many as usize {
                let item = at.add(i * 24) as *const u64;
                let text = *item as *const u16;
                let len = (0..200).take_while(|&k| *text.add(k) != 0).count();
                let text = String::from_utf16_lossy(std::slice::from_raw_parts(text, len)).to_lowercase();
                if text.starts_with(&name) && *item.add(1) as u32 <= 1 {
                    sum = Some(sum.unwrap_or(0) + *item.add(2));
                }
            }
            sum
        };
        let got = read();
        close(query);
        got
    }
}

pub fn installed_memory() -> Option<u64> {
    None
}

pub fn igpu_carveout_bytes(_vendor_id: u32, _device_id: u32) -> (u64, u64) {
    let installed: u64 = memory_modules().iter().map(|m| m.size_mb << 20).sum();
    let total = memory_status().map(|s| s.total).unwrap_or(0);
    let carve = installed.saturating_sub(total);
    if installed > 0 && carve >= (1u64 << 30) {
        (carve, carve)
    } else {
        (0, 0)
    }
}

pub fn memory_status() -> Option<MemStatus> {
    let mut m = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        dwMemoryLoad: 0,
        ullTotalPhys: 0,
        ullAvailPhys: 0,
        ullTotalPageFile: 0,
        ullAvailPageFile: 0,
        ullTotalVirtual: 0,
        ullAvailVirtual: 0,
        ullAvailExtendedVirtual: 0,
    };
    let ok = unsafe { GlobalMemoryStatusEx(&mut m) };
    (ok != 0).then_some(MemStatus { total: m.ullTotalPhys, avail: m.ullAvailPhys })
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

const RELATION_PROCESSOR_CORE: u32 = 0;
const RELATION_CACHE: u32 = 2;
const RELATION_ALL: i32 = 0xffff;

fn rd_u16(b: &[u8], o: usize) -> u16 {
    u16::from_le_bytes([b[o], b[o + 1]])
}
fn rd_u32(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]])
}
fn rd_u64(b: &[u8], o: usize) -> u64 {
    let mut a = [0u8; 8];
    a.copy_from_slice(&b[o..o + 8]);
    u64::from_le_bytes(a)
}

pub fn cpu_topology() -> Option<CpuTopology> {
    let mut len: u32 = 0;
    unsafe { GetLogicalProcessorInformationEx(RELATION_ALL, std::ptr::null_mut(), &mut len) };
    if len == 0 || len > 4 * 1024 * 1024 {
        return None;
    }
    let mut buf = vec![0u8; len as usize];
    if unsafe { GetLogicalProcessorInformationEx(RELATION_ALL, buf.as_mut_ptr(), &mut len) } == 0 {
        return None;
    }
    buf.truncate(len as usize);

    let mut t = CpuTopology::default();
    let mut classes: Vec<u8> = Vec::new();
    let mut off = 0usize;
    while off + 8 <= buf.len() {
        let rel = rd_u32(&buf, off);
        let size = rd_u32(&buf, off + 4) as usize;
        if size < 8 || off + size > buf.len() {
            break;
        }
        let rec = &buf[off..off + size];
        match rel {
            RELATION_PROCESSOR_CORE if rec.len() >= 48 => {
                let flags = rec[8];
                let eff = rec[9];
                let mask = rd_u64(rec, 32);
                t.physical_cores += 1;
                t.logical_processors += mask.count_ones().max(1);
                if flags & 1 != 0 {
                    t.smt = true;
                }
                classes.push(eff);
            }
            RELATION_CACHE if rec.len() >= 20 => {
                let level = rec[8];
                let size_b = rd_u32(rec, 12) as u64;
                let ctype = rd_u32(rec, 16);
                if ctype == 0 || ctype == 2 {
                    match level {
                        2 => t.l2_bytes_total += size_b,
                        3 => t.l3_bytes_total += size_b,
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        off += size;
    }
    let max_class = classes.iter().copied().max().unwrap_or(0);
    t.perf_cores = classes.iter().filter(|&&c| c == max_class).count() as u32;
    t.efficiency_cores = t.physical_cores - t.perf_cores;
    Some(t)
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

pub fn memory_modules() -> Vec<MemModule> {
    const RSMB: u32 = 0x5253_4D42;
    let n = unsafe { GetSystemFirmwareTable(RSMB, 0, std::ptr::null_mut(), 0) };
    if n < 8 || n > 1024 * 1024 {
        return Vec::new();
    }
    let mut buf = vec![0u8; n as usize];
    let got = unsafe { GetSystemFirmwareTable(RSMB, 0, buf.as_mut_ptr(), n) };
    if got < 8 || got > n {
        return Vec::new();
    }
    let table_len = rd_u32(&buf, 4) as usize;
    let table = &buf[8..(8 + table_len).min(got as usize)];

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
    const PROCESS_POWER_THROTTLING: i32 = 4;
    let mut st = PROCESS_POWER_THROTTLING_STATE { Version: 1, ControlMask: 1, StateMask: 0 };
    unsafe {
        SetProcessInformation(
            GetCurrentProcess(),
            PROCESS_POWER_THROTTLING,
            &mut st as *mut _ as *mut c_void,
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        ) != 0
    }
}

pub fn unicode_category(c: char) -> i8 {
    use std::sync::OnceLock;
    type UCharType = unsafe extern "C" fn(i32) -> i8;
    static ICU: OnceLock<Option<UCharType>> = OnceLock::new();
    static BMP: OnceLock<Vec<i8>> = OnceLock::new();
    let f = *ICU.get_or_init(|| {
        let name: Vec<u16> = "icu.dll".encode_utf16().chain(Some(0)).collect();
        let h = unsafe { LoadLibraryW(name.as_ptr()) };
        if h.is_null() {
            return None;
        }
        let p = unsafe { GetProcAddress(h, b"u_charType\0".as_ptr()) };
        (!p.is_null()).then(|| unsafe { std::mem::transmute::<*mut c_void, UCharType>(p) })
    });
    let Some(f) = f else {
        return if c.is_alphabetic() { 5 } else if c.is_numeric() { 9 } else { 0 };
    };
    let cp = c as u32;
    if cp < 0x10000 {
        let table = BMP.get_or_init(|| (0..0x10000i32).map(|i| unsafe { f(i) }).collect());
        table[cp as usize]
    } else {
        unsafe { f(cp as i32) }
    }
}

pub fn vulkan_get_instance_proc_addr() -> Option<*mut c_void> {
    let name: Vec<u16> = "vulkan-1.dll".encode_utf16().chain(Some(0)).collect();
    let h = unsafe { LoadLibraryW(name.as_ptr()) };
    if h.is_null() {
        return None;
    }
    let f = unsafe { GetProcAddress(h, b"vkGetInstanceProcAddr\0".as_ptr()) };
    (!f.is_null()).then_some(f)
}

const PAGE: usize = 4096;
const NO_BUFFERING: u32 = 0x2000_0000;
const OVERLAPPED_IO: u32 = 0x4000_0000;

fn open_flags(path: &std::path::Path, flags: u32) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().read(true).share_mode(7).custom_flags(flags).open(path)
}

pub fn open_raw(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    open_flags(path, NO_BUFFERING)
}

pub fn open_wide(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    open_flags(path, NO_BUFFERING | OVERLAPPED_IO)
}

pub fn read_at(f: &std::fs::File, off: u64, buf: &mut [u8]) -> std::io::Result<usize> {
    use std::os::windows::fs::FileExt;
    let mut got = 0;
    while got < buf.len() {
        let n = f.seek_read(&mut buf[got..], off + got as u64)?;
        if n == 0 {
            break;
        }
        got += n;
        if n % PAGE != 0 {
            break;
        }
    }
    Ok(got)
}

pub fn read_many(f: &std::fs::File, at: &[u64], bufs: &mut [u8]) -> Result<(), String> {
    if at.is_empty() {
        return Ok(());
    }
    let each = bufs.len() / at.len() / PAGE * PAGE;
    let list: Vec<(u64, usize, usize)> = at.iter().enumerate().map(|(i, o)| (*o, i * each, each)).collect();
    read_spans(f, &list, bufs)
}

pub fn read_spans(f: &std::fs::File, list: &[(u64, usize, usize)], buf: &mut [u8]) -> Result<(), String> {
    use std::os::windows::io::AsRawHandle;
    const PENDING: u32 = 997;
    const END_OF_FILE: u32 = 38;
    let h = f.as_raw_handle() as HANDLE;
    let mut bad = None;
    for part in list.chunks(64) {
        let mut os: Vec<OVERLAPPED> = part.iter().map(|s| OVERLAPPED { Internal: 0, InternalHigh: 0, Offset: s.0 as u32, OffsetHigh: (s.0 >> 32) as u32, hEvent: unsafe { CreateEventW(std::ptr::null_mut(), 1, 0, std::ptr::null()) } }).collect();
        let mut on = vec![true; os.len()];
        for (i, o) in os.iter_mut().enumerate() {
            let p = buf[part[i].1..part[i].1 + part[i].2].as_mut_ptr();
            let ok = unsafe { ReadFile(h, p, part[i].2 as u32, std::ptr::null_mut(), o) };
            let e = if ok == 0 { unsafe { GetLastError() } } else { 0 };
            if ok == 0 && e != PENDING {
                on[i] = false;
                if e != END_OF_FILE {
                    bad = Some(e);
                }
            }
        }
        for (i, o) in os.iter_mut().enumerate() {
            let mut n = 0;
            if on[i] && unsafe { GetOverlappedResult(h, o, &mut n, 1) } == 0 {
                let e = unsafe { GetLastError() };
                if e != END_OF_FILE {
                    bad = Some(e);
                }
            }
            unsafe { CloseHandle(o.hEvent) };
        }
    }
    bad.map_or(Ok(()), |e| Err(format!("read failed with code {e}")))
}

pub fn open_write_raw(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().write(true).share_mode(7).custom_flags(NO_BUFFERING).open(path)
}

pub fn write_at(f: &std::fs::File, off: u64, buf: &[u8]) -> std::io::Result<()> {
    use std::os::windows::fs::FileExt;
    let mut done = 0;
    while done < buf.len() {
        let n = f.seek_write(&buf[done..], off + done as u64)?;
        if n == 0 {
            return Err(std::io::ErrorKind::WriteZero.into());
        }
        done += n;
    }
    Ok(())
}

pub fn mark_sparse(f: &std::fs::File) {
    use std::os::windows::io::AsRawHandle;
    let mut got = 0;
    unsafe { DeviceIoControl(f.as_raw_handle() as HANDLE, 0x000900C4, std::ptr::null_mut(), 0, std::ptr::null_mut(), 0, &mut got, std::ptr::null_mut()) };
}

pub fn start_alone(args: &[&str]) -> bool {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn CreateProcessW(app: *const u16, line: *mut u16, pa: *const u8, ta: *const u8, inherit: i32, flags: u32, env: *const u8, dir: *const u16, si: *const [usize; 13], pi: *mut [usize; 3]) -> i32;
    }
    let Ok(exe) = std::env::current_exe() else { return false };
    let mut line: Vec<u16> = "\"".encode_utf16().chain(exe.as_os_str().encode_wide()).chain("\"".encode_utf16()).collect();
    for a in args {
        line.extend(format!(" \"{a}\"").encode_utf16());
    }
    line.push(0);
    let mut si = [0usize; 13];
    si[0] = std::mem::size_of_val(&si);
    let mut pi = [0usize; 3];
    let ok = unsafe { CreateProcessW(std::ptr::null(), line.as_mut_ptr(), std::ptr::null(), std::ptr::null(), 0, 0x0800_0200, std::ptr::null(), std::ptr::null(), &si, &mut pi) } != 0;
    if ok {
        unsafe {
            CloseHandle(pi[0] as _);
            CloseHandle(pi[1] as _);
        }
    }
    ok
}

pub fn lock_file(path: &std::path::Path) -> Option<std::fs::File> {
    use std::os::windows::fs::OpenOptionsExt;
    std::fs::OpenOptions::new().create(true).truncate(false).write(true).share_mode(0).open(path).ok()
}
