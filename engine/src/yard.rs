#[cfg(windows)]
mod imp {
    use std::ffi::c_void;
    use std::os::windows::io::AsRawHandle;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateJobObjectW(a: *mut c_void, n: *const u16) -> *mut c_void;
        fn AssignProcessToJobObject(j: *mut c_void, p: *mut c_void) -> i32;
        fn QueryInformationJobObject(j: *mut c_void, class: i32, buf: *mut c_void, len: u32, got: *mut u32) -> i32;
        fn TerminateJobObject(j: *mut c_void, code: u32) -> i32;
        fn QueryFullProcessImageNameW(h: *mut c_void, flags: u32, buf: *mut u16, len: *mut u32) -> i32;
    }

    pub struct Yard(isize);

    impl Yard {
        pub fn of(child: &std::process::Child) -> Yard {
            unsafe {
                let j = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if !j.is_null() {
                    AssignProcessToJobObject(j, child.as_raw_handle() as *mut c_void);
                }
                Yard(j as isize)
            }
        }

        pub fn pids(&self) -> Vec<u32> {
            let mut buf = vec![0usize; 1026];
            let mut got = 0u32;
            unsafe { QueryInformationJobObject(self.0 as *mut c_void, 3, buf.as_mut_ptr() as *mut c_void, (buf.len() * 8) as u32, &mut got) };
            let n = (buf[0] >> 32).min(buf.len() - 1);
            buf[1..1 + n].iter().map(|p| *p as u32).filter(|p| !exe_of(*p).to_lowercase().ends_with("conhost.exe")).collect()
        }

        pub fn busy(&self) -> Option<u64> {
            let mut buf = [0u64; 6];
            let mut got = 0u32;
            let ok = unsafe { QueryInformationJobObject(self.0 as *mut c_void, 1, buf.as_mut_ptr() as *mut c_void, 48, &mut got) };
            (ok != 0).then(|| (buf[0] + buf[1]) / 10_000)
        }

        pub fn end(&self) {
            unsafe { TerminateJobObject(self.0 as *mut c_void, 1) };
        }
    }

    impl Drop for Yard {
        fn drop(&mut self) {
            unsafe { crate::os::CloseHandle(self.0 as *mut c_void) };
        }
    }

    pub fn exe_of(pid: u32) -> String {
        unsafe {
            let p = crate::os::OpenProcess(0x1000, 0, pid);
            if p.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut n = 1024u32;
            let ok = QueryFullProcessImageNameW(p, 0, buf.as_mut_ptr(), &mut n);
            crate::os::CloseHandle(p);
            if ok == 0 { String::new() } else { String::from_utf16_lossy(&buf[..n as usize]) }
        }
    }

    pub fn has_face(pid: u32) -> bool {
        use std::io::{Read, Seek, SeekFrom};
        let read = || -> Option<bool> {
            let mut f = std::fs::File::open(exe_of(pid)).ok()?;
            let mut b = [0u8; 4];
            f.seek(SeekFrom::Start(0x3c)).ok()?;
            f.read_exact(&mut b).ok()?;
            f.seek(SeekFrom::Start(u32::from_le_bytes(b) as u64 + 0x5c)).ok()?;
            f.read_exact(&mut b[..2]).ok()?;
            Some(b[0] == 2 && b[1] == 0)
        };
        read().unwrap_or(false)
    }
}

#[cfg(not(windows))]
mod imp {
    use std::process::{Command, Stdio};

    pub struct Yard(u32);

    impl Yard {
        pub fn of(child: &std::process::Child) -> Yard {
            Yard(child.id())
        }

        pub fn pids(&self) -> Vec<u32> {
            let Ok(o) = Command::new("ps").args(["-A", "-o", "pid=,pgid=,stat="]).stdin(Stdio::null()).stderr(Stdio::null()).output() else { return Vec::new() };
            String::from_utf8_lossy(&o.stdout)
                .lines()
                .filter_map(|l| {
                    let mut w = l.split_whitespace();
                    let (pid, group, state) = (w.next()?.parse().ok()?, w.next()?.parse::<u32>().ok()?, w.next()?);
                    (group == self.0 && !state.starts_with('Z')).then_some(pid)
                })
                .collect()
        }

        pub fn busy(&self) -> Option<u64> {
            None
        }

        pub fn end(&self) {
            let _ = Command::new("kill").args(["-TERM", &format!("-{}", self.0)]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
        }
    }

    pub fn exe_of(pid: u32) -> String {
        let o = Command::new("ps").args(["-p", &pid.to_string(), "-o", "comm="]).stdin(Stdio::null()).stderr(Stdio::null()).output();
        o.map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string()).unwrap_or_default()
    }

    pub fn has_face(_: u32) -> bool {
        cfg!(target_os = "macos") || std::env::var_os("DISPLAY").is_some() || std::env::var_os("WAYLAND_DISPLAY").is_some()
    }
}

pub use imp::{exe_of, has_face, Yard};

pub fn webby(pids: &[u32]) -> bool {
    pids.iter().any(|p| {
        let exe = if cfg!(target_os = "linux") { std::fs::read_link(format!("/proc/{p}/exe")).map(|e| e.to_string_lossy().into_owned()).unwrap_or_default() } else { exe_of(*p) };
        let exe = std::path::Path::new(&exe);
        let Some(dir) = exe.parent() else { return false };
        let kit = dir.parent().map(|c| c.join("Frameworks"));
        dir.join("icudtl.dat").is_file() || kit.is_some_and(|k| ["Electron Framework.framework", "Chromium Embedded Framework.framework"].iter().any(|n| k.join(n).exists()))
    })
}

pub fn names(pids: &[u32]) -> String {
    let mut v: Vec<String> = pids.iter().map(|p| exe_of(*p)).map(|p| p.rsplit(['\\', '/']).next().unwrap_or("").to_string()).filter(|n| !n.is_empty()).collect();
    v.sort();
    v.dedup();
    v.truncate(5);
    v.join(", ")
}

pub fn screen(pids: &[u32]) -> Vec<(String, String)> {
    if pids.is_empty() {
        return Vec::new();
    }
    crate::desktop::shown_by(pids).into_iter().take(4).collect()
}
