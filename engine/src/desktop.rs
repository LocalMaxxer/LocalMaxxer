use crate::tokenizer::ToolCall;
use crate::tools::ToolOut;
#[cfg(windows)]
use std::sync::atomic::AtomicU32;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

pub static STOP: AtomicBool = AtomicBool::new(false);
static HOOKED: AtomicBool = AtomicBool::new(false);
#[cfg(windows)]
static HOOK_TID: AtomicU32 = AtomicU32::new(0);
pub static SESSION: AtomicU64 = AtomicU64::new(0);
static LAST: Mutex<Screen> = Mutex::new(Screen { items: Vec::new(), hidden: Vec::new(), next: 1, windows: Vec::new() });
static LAST_TITLE: Mutex<String> = Mutex::new(String::new());

pub const MARK: &str = "Controls (number role name):";
pub const SAME: &str = "Nothing changed.";
const SHOWN: usize = 48;
const SHOWN_LATER: usize = 30;
const SHOWN_MORE: usize = 40;
const SHOWN_NEXT: usize = 18;

struct Screen {
    items: Vec<(u32, Item)>,
    hidden: Vec<Item>,
    next: u32,
    windows: Vec<String>,
}

#[derive(Clone)]
pub struct Item {
    pub role: &'static str,
    pub name: String,
    pub rect: [i32; 4],
    pub focused: bool,
    pub password: bool,
    #[cfg_attr(windows, allow(dead_code))]
    pub key: String,
}

pub struct View {
    pub title: String,
    pub items: Vec<Item>,
    pub windows: Vec<String>,
    pub screen: (i32, i32),
    pub origin: (i32, i32),
    pub window: [i32; 4],
    pub note: String,
}

const RISKY: [&str; 26] = [
    "delete", "remove", "erase", "format", "uninstall", "send", "submit", "post", "publish", "purchase", "buy", "pay", "checkout", "order", "transfer", "sign out", "log out", "reset", "wipe", "empty recycle", "permanently", "shut down", "restart", "allow", "grant", "accept",
];

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;

    #[repr(C)]
    pub struct Guid(pub u32, pub u16, pub u16, pub [u8; 8]);
    #[repr(C)]
    #[derive(Default, Clone, Copy)]
    pub struct Rect {
        pub l: i32,
        pub t: i32,
        pub r: i32,
        pub b: i32,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct MouseInput {
        pub dx: i32,
        pub dy: i32,
        pub data: u32,
        pub flags: u32,
        pub time: u32,
        pub extra: usize,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct KeyInput {
        pub vk: u16,
        pub scan: u16,
        pub flags: u32,
        pub time: u32,
        pub extra: usize,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub union InputU {
        pub mi: MouseInput,
        pub ki: KeyInput,
    }
    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Input {
        pub kind: u32,
        pub u: InputU,
    }
    #[repr(C)]
    pub struct Msg {
        pub hwnd: isize,
        pub message: u32,
        pub wparam: usize,
        pub lparam: isize,
        pub time: u32,
        pub pt: [i32; 2],
        pub private: u32,
    }
    #[repr(C)]
    pub struct KbdLL {
        pub vk: u32,
        pub scan: u32,
        pub flags: u32,
        pub time: u32,
        pub extra: usize,
    }

    #[repr(C)]
    #[derive(Clone, Copy)]
    pub struct Variant {
        pub vt: u16,
        pub r: [u16; 3],
        pub val: i64,
        pub pad: i64,
    }

    #[link(name = "ole32")]
    extern "system" {
        pub fn CoInitializeEx(p: *mut c_void, f: u32) -> i32;
        pub fn CoCreateInstance(c: *const Guid, o: *mut c_void, ctx: u32, i: *const Guid, out: *mut *mut c_void) -> i32;
    }
    #[link(name = "oleaut32")]
    extern "system" {
        pub fn SysStringLen(b: *const u16) -> u32;
        pub fn SysFreeString(b: *const u16);
    }
    #[link(name = "user32")]
    extern "system" {
        pub fn GetForegroundWindow() -> isize;
        pub fn GetWindow(h: isize, cmd: u32) -> isize;
        pub fn GetWindowTextW(h: isize, s: *mut u16, n: i32) -> i32;
        pub fn EnumWindows(cb: extern "system" fn(isize, isize) -> i32, lp: isize) -> i32;
        pub fn IsWindowVisible(h: isize) -> i32;
        pub fn IsIconic(h: isize) -> i32;
        pub fn GetWindowLongW(h: isize, i: i32) -> i32;
        pub fn GetWindowRect(h: isize, r: *mut Rect) -> i32;
        pub fn SetForegroundWindow(h: isize) -> i32;
        pub fn ShowWindow(h: isize, c: i32) -> i32;
        pub fn BringWindowToTop(h: isize) -> i32;
        pub fn SetCursorPos(x: i32, y: i32) -> i32;
        pub fn SendInput(n: u32, i: *const Input, size: i32) -> u32;
        pub fn GetSystemMetrics(i: i32) -> i32;
        pub fn SetProcessDpiAwarenessContext(v: isize) -> i32;
        pub fn SetWindowsHookExW(id: i32, f: extern "system" fn(i32, usize, isize) -> isize, hmod: isize, tid: u32) -> isize;
        pub fn CallNextHookEx(h: isize, c: i32, w: usize, l: isize) -> isize;
        pub fn GetMessageW(m: *mut Msg, h: isize, a: u32, b: u32) -> i32;
        pub fn PeekMessageW(m: *mut Msg, h: isize, a: u32, b: u32, r: u32) -> i32;
        pub fn PostThreadMessageW(tid: u32, msg: u32, w: usize, l: isize) -> i32;
        pub fn UnhookWindowsHookEx(h: isize) -> i32;
        pub fn MapVirtualKeyW(code: u32, t: u32) -> u32;
        pub fn VkKeyScanW(c: u16) -> i16;
        pub fn GetKeyState(vk: i32) -> i16;
        pub fn GetWindowThreadProcessId(h: isize, pid: *mut u32) -> u32;
        pub fn GetClassNameW(h: isize, s: *mut u16, n: i32) -> i32;
        pub fn PostMessageW(h: isize, msg: u32, w: usize, l: isize) -> i32;
        pub fn IsWindow(h: isize) -> i32;
    }
    #[repr(C)]
    pub struct BmpHeader {
        pub size: u32,
        pub width: i32,
        pub height: i32,
        pub planes: u16,
        pub bits: u16,
        pub compression: u32,
        pub size_image: u32,
        pub xppm: i32,
        pub yppm: i32,
        pub used: u32,
        pub important: u32,
    }
    #[repr(C)]
    pub struct BmpInfo {
        pub header: BmpHeader,
        pub colors: [u32; 1],
    }
    #[repr(C)]
    pub struct IconInfo {
        pub icon: i32,
        pub hot_x: u32,
        pub hot_y: u32,
        pub mask: isize,
        pub color: isize,
    }
    #[link(name = "gdi32")]
    extern "system" {
        pub fn CreateDIBSection(hdc: isize, info: *const BmpInfo, usage: u32, bits: *mut *mut c_void, section: isize, offset: u32) -> isize;
        pub fn CreateBitmap(w: i32, h: i32, planes: u32, bits: u32, data: *const c_void) -> isize;
        pub fn DeleteObject(h: isize) -> i32;
    }
    #[link(name = "user32")]
    extern "system" {
        pub fn CreateIconIndirect(info: *const IconInfo) -> isize;
        pub fn SetSystemCursor(cursor: isize, id: u32) -> i32;
        pub fn CopyImage(h: isize, kind: u32, cx: i32, cy: i32, flags: u32) -> isize;
        pub fn DestroyIcon(h: isize) -> i32;
        pub fn SystemParametersInfoW(action: u32, param: u32, pv: *mut c_void, ini: u32) -> i32;
    }
    #[link(name = "shell32")]
    extern "system" {
        pub fn ShellExecuteW(h: isize, op: *const u16, file: *const u16, params: *const u16, dir: *const u16, show: i32) -> isize;
    }
    #[link(name = "kernel32")]
    extern "system" {
        pub fn GetModuleHandleW(n: *const u16) -> isize;
        pub fn GetCurrentThreadId() -> u32;
        pub fn QueryFullProcessImageNameW(h: *mut c_void, flags: u32, buf: *mut u16, len: *mut u32) -> i32;
    }

    pub const CLSID_CUIAUTOMATION: Guid = Guid(0xff48dba4, 0x60ef, 0x4201, [0xaa, 0x87, 0x54, 0x10, 0x3e, 0xef, 0x59, 0x4e]);
    pub const IID_IUIAUTOMATION: Guid = Guid(0x30cbe57d, 0xd9d0, 0x452a, [0xab, 0x13, 0x7a, 0xc5, 0xac, 0x48, 0x25, 0xee]);
    pub const CLSID_CUIAUTOMATION8: Guid = Guid(0xe22ad333, 0xb25f, 0x460c, [0x83, 0xd0, 0x05, 0x81, 0x10, 0x73, 0x95, 0xc9]);
    pub const IID_IUIAUTOMATION2: Guid = Guid(0x34723aff, 0x0c9d, 0x49d0, [0x98, 0x96, 0x7a, 0xb5, 0x2d, 0xf8, 0xcd, 0x8a]);

    pub unsafe fn slot(p: *mut c_void, i: usize) -> *const c_void {
        *(*(p as *const *const *const c_void)).add(i)
    }
    pub unsafe fn release(p: *mut c_void) {
        if !p.is_null() {
            let f: extern "system" fn(*mut c_void) -> u32 = std::mem::transmute(slot(p, 2));
            f(p);
        }
    }
    pub fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }
    pub unsafe fn bstr(b: *const u16) -> String {
        if b.is_null() {
            return String::new();
        }
        let n = SysStringLen(b) as usize;
        let s = String::from_utf16_lossy(std::slice::from_raw_parts(b, n));
        SysFreeString(b);
        s
    }
}

#[cfg(windows)]
mod imp {
    use super::sys::*;
    use super::{Item, View, STOP};
    use std::cell::Cell;

    pub type Key = u16;

    pub fn press(_: &Item) -> bool {
        false
    }

    pub fn insert(_: &Item, _: &str) -> bool {
        false
    }

    const IID_TEXT_PATTERN: Guid = Guid(0x32eba289, 0x3583, 0x42c9, [0x9c, 0x59, 0x3b, 0x6d, 0x9a, 0x1e, 0x9b, 0x6a]);

    pub fn holding() -> usize {
        let Ok(u) = uia() else { return 0 };
        unsafe {
            let mut el: *mut c_void = std::ptr::null_mut();
            let focused: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 8));
            if focused(u, &mut el) < 0 || el.is_null() {
                return 0;
            }
            let mut kind = 0i32;
            let kind_of: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(el, 21));
            kind_of(el, &mut kind);
            let mut n = 0;
            if kind == 50030 {
                let mut text: *mut c_void = std::ptr::null_mut();
                let pattern: extern "system" fn(*mut c_void, i32, *const Guid, *mut *mut c_void) -> i32 = std::mem::transmute(slot(el, 14));
                if pattern(el, 10014, &IID_TEXT_PATTERN, &mut text) >= 0 && !text.is_null() {
                    let mut all: *mut c_void = std::ptr::null_mut();
                    let whole: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(text, 7));
                    if whole(text, &mut all) >= 0 && !all.is_null() {
                        let mut s: *const u16 = std::ptr::null();
                        let get: extern "system" fn(*mut c_void, i32, *mut *const u16) -> i32 = std::mem::transmute(slot(all, 12));
                        if get(all, 100_000, &mut s) >= 0 {
                            n = bstr(s).trim().chars().count();
                        }
                        release(all);
                    }
                    release(text);
                }
            }
            release(el);
            n
        }
    }

    pub fn adapt_keys(spec: &str) -> String {
        spec.to_string()
    }
    use std::ffi::c_void;
    use std::sync::atomic::Ordering;

    thread_local! {
        static UIA: Cell<*mut c_void> = const { Cell::new(std::ptr::null_mut()) };
    }

    fn uia() -> Result<*mut c_void, String> {
        UIA.with(|c| {
            if !c.get().is_null() {
                return Ok(c.get());
            }
            unsafe {
                SetProcessDpiAwarenessContext(-4);
                CoInitializeEx(std::ptr::null_mut(), 0);
                let mut p: *mut c_void = std::ptr::null_mut();
                if CoCreateInstance(&CLSID_CUIAUTOMATION8, std::ptr::null_mut(), 1, &IID_IUIAUTOMATION2, &mut p) >= 0 && !p.is_null() {
                    let connect: extern "system" fn(*mut c_void, u32) -> i32 = std::mem::transmute(slot(p, 61));
                    let finish: extern "system" fn(*mut c_void, u32) -> i32 = std::mem::transmute(slot(p, 63));
                    connect(p, 1500);
                    finish(p, 4000);
                    c.set(p);
                    return Ok(p);
                }
                p = std::ptr::null_mut();
                let hr = CoCreateInstance(&CLSID_CUIAUTOMATION, std::ptr::null_mut(), 1, &IID_IUIAUTOMATION, &mut p);
                if hr < 0 || p.is_null() {
                    return Err(format!("UI Automation is not available (0x{:08x})", hr as u32));
                }
                c.set(p);
                Ok(p)
            }
        })
    }

    fn role_of(ct: i32) -> Option<&'static str> {
        Some(match ct {
            50000 => "button",
            50002 => "checkbox",
            50003 => "combobox",
            50004 => "field",
            50005 => "link",
            50006 => "image",
            50007 => "item",
            50011 => "menuitem",
            50013 => "radio",
            50015 => "slider",
            50016 => "spinner",
            50019 => "tab",
            50020 => "text",
            50024 => "treeitem",
            50025 => "custom",
            50026 => "group",
            50029 => "cell",
            50030 => "document",
            50031 => "splitbutton",
            50035 => "header",
            50033 => "pane",
            _ => return None,
        })
    }

    pub fn window_text(h: isize) -> String {
        let mut buf = [0u16; 512];
        let n = unsafe { GetWindowTextW(h, buf.as_mut_ptr(), 512) };
        String::from_utf16_lossy(&buf[..n.max(0) as usize])
    }

    extern "system" fn collect(h: isize, lp: isize) -> i32 {
        unsafe {
            let out = &mut *(lp as *mut Vec<(isize, String)>);
            if IsWindowVisible(h) == 0 || GetWindowLongW(h, -20) & (0x80 | 0x0800_0000) != 0 {
                return 1;
            }
            let t = window_text(h);
            if t.trim().is_empty() || t == "Program Manager" {
                return 1;
            }
            let mut r = Rect::default();
            GetWindowRect(h, &mut r);
            if r.r - r.l < 40 || r.b - r.t < 30 {
                return 1;
            }
            out.push((h, t));
        }
        1
    }

    pub fn windows() -> Vec<(isize, String)> {
        let mut v: Vec<(isize, String)> = Vec::new();
        unsafe {
            EnumWindows(collect, &mut v as *mut _ as isize);
        }
        v
    }

    pub fn shown_by(pids: &[u32]) -> Vec<(String, String)> {
        windows()
            .into_iter()
            .filter(|w| {
                let mut pid = 0u32;
                unsafe { GetWindowThreadProcessId(w.0, &mut pid) };
                pids.contains(&pid)
            })
            .map(|(h, title)| {
                let mut buf = [0u16; 128];
                let n = unsafe { GetClassNameW(h, buf.as_mut_ptr(), 128) };
                let web = String::from_utf16_lossy(&buf[..n.max(0) as usize]).starts_with("Chrome_WidgetWin");
                let text = if web { String::new() } else { words_in(h) };
                (title, text)
            })
            .collect()
    }

    fn words_in(h: isize) -> String {
        let Ok(u) = uia() else { return String::new() };
        let mut out: Vec<String> = Vec::new();
        unsafe {
            let from_handle: extern "system" fn(*mut c_void, isize, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 6));
            let control_cond: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 18));
            let make_cache: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 20));
            let (mut el, mut cache, mut cond): (*mut c_void, *mut c_void, *mut c_void) = (std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
            make_cache(u, &mut cache);
            control_cond(u, &mut cond);
            if !cache.is_null() && !cond.is_null() && from_handle(u, h, &mut el) >= 0 && !el.is_null() {
                let add: extern "system" fn(*mut c_void, i32) -> i32 = std::mem::transmute(slot(cache, 3));
                add(cache, 30003);
                add(cache, 30005);
                let find_all: extern "system" fn(*mut c_void, i32, *mut c_void, *mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(el, 8));
                let mut arr: *mut c_void = std::ptr::null_mut();
                if find_all(el, 4, cond, cache, &mut arr) >= 0 && !arr.is_null() {
                    let len_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(arr, 3));
                    let get_f: extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> i32 = std::mem::transmute(slot(arr, 4));
                    let mut n = 0i32;
                    len_f(arr, &mut n);
                    for i in 0..n.min(400) {
                        let mut e: *mut c_void = std::ptr::null_mut();
                        if get_f(arr, i, &mut e) < 0 || e.is_null() {
                            continue;
                        }
                        let ct_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(e, 53));
                        let name_f: extern "system" fn(*mut c_void, *mut *const u16) -> i32 = std::mem::transmute(slot(e, 55));
                        let mut ct = 0i32;
                        ct_f(e, &mut ct);
                        if matches!(ct, 50000 | 50002 | 50004 | 50020 | 50030) {
                            let mut b: *const u16 = std::ptr::null();
                            name_f(e, &mut b);
                            let t = bstr(b).trim().to_string();
                            if !t.is_empty() && !out.contains(&t) && !matches!(t.as_str(), "Minimize" | "Maximize" | "Restore" | "Close") {
                                out.push(t);
                            }
                        }
                        release(e);
                    }
                    release(arr);
                }
            }
            release(cond);
            release(el);
            release(cache);
        }
        out.join("\n").chars().take(1200).collect()
    }

    pub fn real_foreground() -> isize {
        unsafe {
            let fg = GetForegroundWindow();
            if fg == 0 || GetWindowLongW(fg, -20) & (0x80 | 0x0800_0000) == 0 {
                return fg;
            }
            let mut h = GetWindow(fg, 2);
            let mut n = 0;
            while h != 0 && n < 400 {
                n += 1;
                if IsWindowVisible(h) != 0 && IsIconic(h) == 0 && GetWindowLongW(h, -20) & (0x80 | 0x0800_0000) == 0 && !window_text(h).trim().is_empty() {
                    chord(&[0xE8]);
                    SetForegroundWindow(h);
                    std::thread::sleep(std::time::Duration::from_millis(150));
                    return h;
                }
                h = GetWindow(h, 2);
            }
            fg
        }
    }

    pub fn observe() -> Result<View, String> {
        let u = uia()?;
        unsafe {
            let fg = real_foreground();
            let title = window_text(fg);
            let mut wr = Rect::default();
            GetWindowRect(fg, &mut wr);
            let sw = GetSystemMetrics(78);
            let sh = GetSystemMetrics(79);
            let sx = GetSystemMetrics(76);
            let sy = GetSystemMetrics(77);
            let wins: Vec<String> = windows().into_iter().filter(|w| w.0 != fg && w.1 != "LocalMaxxer").map(|w| w.1).take(12).collect();
            let mut items: Vec<Item> = Vec::new();
            if fg != 0 {
                let from_handle: extern "system" fn(*mut c_void, isize, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 6));
                let control_cond: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 18));
                let make_cache: extern "system" fn(*mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 20));
                let prop_cond: extern "system" fn(*mut c_void, i32, Variant, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 23));
                let and_cond: extern "system" fn(*mut c_void, *mut c_void, *mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(u, 25));
                let mut el: *mut c_void = std::ptr::null_mut();
                let mut cache: *mut c_void = std::ptr::null_mut();
                make_cache(u, &mut cache);
                if !cache.is_null() && from_handle(u, fg, &mut el) >= 0 && !el.is_null() {
                    let add: extern "system" fn(*mut c_void, i32) -> i32 = std::mem::transmute(slot(cache, 3));
                    for p in [30001, 30003, 30005, 30008, 30019, 30022] {
                        add(cache, p);
                    }
                    let (mut ctl, mut on, mut cond): (*mut c_void, *mut c_void, *mut c_void) = (std::ptr::null_mut(), std::ptr::null_mut(), std::ptr::null_mut());
                    control_cond(u, &mut ctl);
                    prop_cond(u, 30022, Variant { vt: 11, r: [0; 3], val: 0, pad: 0 }, &mut on);
                    if !ctl.is_null() && !on.is_null() {
                        and_cond(u, ctl, on, &mut cond);
                    }
                    release(on);
                    release(ctl);
                    let find_all: extern "system" fn(*mut c_void, i32, *mut c_void, *mut c_void, *mut *mut c_void) -> i32 = std::mem::transmute(slot(el, 8));
                    let mut arr: *mut c_void = std::ptr::null_mut();
                    if !cond.is_null() && find_all(el, 4, cond, cache, &mut arr) >= 0 && !arr.is_null() {
                        let len_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(arr, 3));
                        let get_f: extern "system" fn(*mut c_void, i32, *mut *mut c_void) -> i32 = std::mem::transmute(slot(arr, 4));
                        let mut n = 0i32;
                        len_f(arr, &mut n);
                        for i in 0..n.min(2500) {
                            if STOP.load(Ordering::Relaxed) {
                                break;
                            }
                            let mut e: *mut c_void = std::ptr::null_mut();
                            if get_f(arr, i, &mut e) < 0 || e.is_null() {
                                continue;
                            }
                            let ct_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(e, 53));
                            let mut ct = 0i32;
                            ct_f(e, &mut ct);
                            if let Some(role) = role_of(ct) {
                                let off_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(e, 70));
                                let rect_f: extern "system" fn(*mut c_void, *mut Rect) -> i32 = std::mem::transmute(slot(e, 75));
                                let mut off = 0i32;
                                off_f(e, &mut off);
                                let mut r = Rect::default();
                                rect_f(e, &mut r);
                                let (w, h) = (r.r - r.l, r.b - r.t);
                                if off == 0 && w > 2 && h > 2 {
                                    let name_f: extern "system" fn(*mut c_void, *mut *const u16) -> i32 = std::mem::transmute(slot(e, 55));
                                    let mut b: *const u16 = std::ptr::null();
                                    name_f(e, &mut b);
                                    let name = bstr(b).replace(['\n', '\r'], " ").trim().to_string();
                                    let win_area = ((wr.r - wr.l) * (wr.b - wr.t)).max(1);
                                    let big = w * h * 10 >= win_area && [r.l, r.t, r.r, r.b] != [wr.l, wr.t, wr.r, wr.b];
                                    let mut keep = match role {
                                        "text" => !name.is_empty() && name.chars().count() <= 80,
                                        "image" | "custom" | "pane" => (!name.is_empty() && name.chars().count() <= 80 && (role != "pane" || w * h > 40_000)) || big,
                                        "group" => big,
                                        _ => true,
                                    };
                                    let center = ((r.l + r.r) / 2, (r.t + r.b) / 2);
                                    if keep && items.iter().any(|o| o.rect == [r.l, r.t, r.r, r.b] && matches!(role, "pane" | "group" | "custom" | "image")) {
                                        keep = false;
                                    }
                                    if keep {
                                        let back = items.len().saturating_sub(3);
                                        if let Some(j) = (back..items.len()).find(|&j| items[j].name == name && ((items[j].rect[0] + items[j].rect[2]) / 2 - center.0).abs() <= 3 && ((items[j].rect[1] + items[j].rect[3]) / 2 - center.1).abs() <= 3) {
                                            if items[j].role == "item" || items[j].role == "text" || items[j].role == "pane" || items[j].role == "group" || items[j].role == "custom" {
                                                items.remove(j);
                                            } else {
                                                keep = false;
                                            }
                                        }
                                    }
                                    if keep {
                                        let foc_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(e, 58));
                                        let pw_f: extern "system" fn(*mut c_void, *mut i32) -> i32 = std::mem::transmute(slot(e, 67));
                                        let (mut f, mut pw) = (0i32, 0i32);
                                        foc_f(e, &mut f);
                                        pw_f(e, &mut pw);
                                        items.push(Item { role, name, rect: [r.l, r.t, r.r, r.b], focused: f != 0, password: pw != 0, key: String::new() });
                                    }
                                }
                            }
                            release(e);
                        }
                        release(arr);
                    }
                    release(cond);
                }
                release(el);
                release(cache);
            }
            Ok(View { title, items, windows: wins, screen: (sw, sh), origin: (sx, sy), window: [wr.l, wr.t, wr.r, wr.b], note: String::new() })
        }
    }

    fn send(inputs: &[Input]) {
        unsafe {
            SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<Input>() as i32);
        }
    }

    fn mouse(flags: u32, data: i32) -> Input {
        Input { kind: 0, u: InputU { mi: MouseInput { dx: 0, dy: 0, data: data as u32, flags, time: 0, extra: 0x4c4d584d } } }
    }

    fn key_input(vk: u16, up: bool) -> Input {
        let ext = matches!(vk, 0x21..=0x28 | 0x2D | 0x2E | 0x5B | 0x5C | 0x6F | 0x90 | 0xA3 | 0xA5);
        let scan = unsafe { MapVirtualKeyW(vk as u32, 0) } as u16;
        Input { kind: 1, u: InputU { ki: KeyInput { vk, scan, flags: if up { 2 } else { 0 } | if ext { 1 } else { 0 }, time: 0, extra: 0x4c4d584d } } }
    }

    pub fn move_to(x: i32, y: i32) {
        unsafe {
            let (vx, vy, vw, vh) = (GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78).max(2), GetSystemMetrics(79).max(2));
            let nx = (((x - vx) as i64 * 65535) / (vw - 1) as i64) as i32;
            let ny = (((y - vy) as i64 * 65535) / (vh - 1) as i64) as i32;
            let mut m = mouse(0x0001 | 0x8000 | 0x4000, 0);
            m.u.mi.dx = nx;
            m.u.mi.dy = ny;
            send(&[m]);
            SetCursorPos(x, y);
        }
    }

    fn glide(a: (i32, i32), b: (i32, i32), steps: i32, ms: u64) {
        for s in 1..=steps {
            let k = s as f32 / steps as f32;
            move_to(a.0 + ((b.0 - a.0) as f32 * k) as i32, a.1 + ((b.1 - a.1) as f32 * k) as i32);
            std::thread::sleep(std::time::Duration::from_millis(ms));
        }
    }

    pub fn click(x: i32, y: i32, button: &str, count: u32) {
        move_to(x - 4, y - 3);
        std::thread::sleep(std::time::Duration::from_millis(25));
        glide((x - 4, y - 3), (x, y), 2, 15);
        std::thread::sleep(std::time::Duration::from_millis(50));
        let (d, u) = if button == "right" { (0x0008, 0x0010) } else if button == "middle" { (0x0020, 0x0040) } else { (0x0002, 0x0004) };
        for i in 0..count.max(1) {
            send(&[mouse(d, 0), mouse(u, 0)]);
            if i + 1 < count {
                std::thread::sleep(std::time::Duration::from_millis(60));
            }
        }
    }

    pub fn drag(a: (i32, i32), b: (i32, i32)) {
        move_to(a.0 - 6, a.1 - 6);
        std::thread::sleep(std::time::Duration::from_millis(30));
        glide((a.0 - 6, a.1 - 6), a, 3, 15);
        std::thread::sleep(std::time::Duration::from_millis(60));
        send(&[mouse(0x0002, 0)]);
        std::thread::sleep(std::time::Duration::from_millis(60));
        let dist = (((b.0 - a.0).pow(2) + (b.1 - a.1).pow(2)) as f32).sqrt();
        glide(a, b, ((dist / 12.0) as i32).clamp(10, 80), 10);
        std::thread::sleep(std::time::Duration::from_millis(60));
        send(&[mouse(0x0004, 0)]);
    }

    pub fn wheel(x: i32, y: i32, amount: i32) {
        move_to(x, y);
        std::thread::sleep(std::time::Duration::from_millis(30));
        send(&[mouse(0x0800, -amount * 120)]);
    }

    pub fn type_text(s: &str) {
        let pause = |ms: u64| std::thread::sleep(std::time::Duration::from_millis(ms));
        let tap = |seq: &[Input], gap: u64| {
            for i in seq {
                send(std::slice::from_ref(i));
                pause(gap);
            }
        };
        for ch in s.chars() {
            if STOP.load(Ordering::Relaxed) {
                return;
            }
            if ch == '\r' {
                continue;
            }
            if ch == '\n' || ch == '\t' {
                let vk = if ch == '\n' { 0x0D } else { 0x09 };
                tap(&[key_input(vk, false), key_input(vk, true)], 6);
                pause(8);
                continue;
            }
            let mapped = if (' '..='~').contains(&ch) { unsafe { VkKeyScanW(ch as u16) } } else { -1 };
            let mods = if mapped == -1 { 0xff } else { (mapped >> 8) & 0xff };
            if mods & !1 == 0 {
                let vk = (mapped & 0xff) as u16;
                let caps = unsafe { GetKeyState(0x14) } & 1 != 0 && ch.is_alphabetic();
                let shift = (mods & 1 != 0) != caps;
                let mut seq = Vec::with_capacity(4);
                if shift {
                    seq.push(key_input(0x10, false));
                }
                seq.push(key_input(vk, false));
                seq.push(key_input(vk, true));
                if shift {
                    seq.push(key_input(0x10, true));
                }
                tap(&seq, 6);
                pause(8);
            } else {
                let mut u = [0u16; 2];
                let mut seq = Vec::new();
                for unit in ch.encode_utf16(&mut u).iter() {
                    seq.push(Input { kind: 1, u: InputU { ki: KeyInput { vk: 0, scan: *unit, flags: 4, time: 0, extra: 0x4c4d584d } } });
                    seq.push(Input { kind: 1, u: InputU { ki: KeyInput { vk: 0, scan: *unit, flags: 4 | 2, time: 0, extra: 0x4c4d584d } } });
                }
                tap(&seq, 10);
                pause(30);
            }
        }
    }
    pub fn vk_of(name: &str) -> Option<u16> {
        let n = name.trim().to_ascii_lowercase();
        Some(match n.as_str() {
            "ctrl" | "control" => 0x11,
            "alt" => 0x12,
            "shift" => 0x10,
            "win" | "windows" | "super" | "meta" | "cmd" => 0x5B,
            "enter" | "return" => 0x0D,
            "esc" | "escape" => 0x1B,
            "tab" => 0x09,
            "space" => 0x20,
            "backspace" => 0x08,
            "delete" | "del" => 0x2E,
            "insert" => 0x2D,
            "home" => 0x24,
            "end" => 0x23,
            "pageup" | "pgup" => 0x21,
            "pagedown" | "pgdn" => 0x22,
            "up" => 0x26,
            "down" => 0x28,
            "left" => 0x25,
            "right" => 0x27,
            "plus" => 0xBB,
            "minus" => 0xBD,
            _ => {
                if let Some(f) = n.strip_prefix('f').and_then(|d| d.parse::<u16>().ok()) {
                    if (1..=24).contains(&f) {
                        return Some(0x6F + f);
                    }
                }
                let mut cs = n.chars();
                let c = cs.next()?;
                if cs.next().is_some() {
                    return None;
                }
                if c.is_ascii_alphanumeric() {
                    c.to_ascii_uppercase() as u16
                } else {
                    let r = unsafe { VkKeyScanW(c as u16) };
                    if r == -1 {
                        return None;
                    }
                    (r & 0xff) as u16
                }
            }
        })
    }

    pub fn chord(keys: &[u16]) {
        let mut v: Vec<Input> = keys.iter().map(|k| key_input(*k, false)).collect();
        v.extend(keys.iter().rev().map(|k| key_input(*k, true)));
        send(&v);
    }

    pub fn open(target: &str) -> Result<(), String> {
        let op = wide("open");
        let file = wide(target);
        let r = unsafe { ShellExecuteW(0, op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), 1) };
        if r <= 32 {
            return Err(format!("Windows could not open {target}"));
        }
        Ok(())
    }

    pub fn front() -> (isize, String) {
        let h = unsafe { GetForegroundWindow() };
        (h, window_text(h))
    }

    pub fn front_center() -> Option<(i32, i32)> {
        let h = unsafe { GetForegroundWindow() };
        let mut r = Rect::default();
        if h == 0 || unsafe { GetWindowRect(h, &mut r) } == 0 || r.r - r.l < 40 {
            return None;
        }
        Some(((r.l + r.r) / 2, (r.t + r.b) / 2))
    }

    pub fn raise(h: isize) {
        unsafe {
            if IsIconic(h) != 0 {
                ShowWindow(h, 9);
            }
            chord(&[0xE8]);
            SetForegroundWindow(h);
            BringWindowToTop(h);
        }
    }
    pub fn focus(title: &str) -> Result<String, String> {
        let w = find_window(title)?;
        raise(w.0);
        Ok(w.1)
    }

    pub fn program(h: isize) -> String {
        unsafe {
            let mut pid = 0u32;
            GetWindowThreadProcessId(h, &mut pid);
            let p = crate::os::OpenProcess(0x1000, 0, pid);
            if p.is_null() {
                return String::new();
            }
            let mut buf = [0u16; 1024];
            let mut n = 1024u32;
            let ok = QueryFullProcessImageNameW(p, 0, buf.as_mut_ptr(), &mut n);
            crate::os::CloseHandle(p);
            let path = if ok == 0 { String::new() } else { String::from_utf16_lossy(&buf[..n as usize]) };
            path.rsplit('\\').next().unwrap_or("").to_lowercase().trim_end_matches(".exe").to_string()
        }
    }

    fn find_window(title: &str) -> Result<(isize, String), String> {
        let want = title.trim().trim_matches('"').to_lowercase();
        let all: Vec<(isize, String)> = windows().into_iter().filter(|w| w.1 != "LocalMaxxer").collect();
        let tight = |t: &str| t.chars().filter(|c| c.is_alphanumeric()).collect::<String>().to_lowercase();
        let short = tight(&want);
        if short.is_empty() {
            return Err("say which window, by part of its title".into());
        }
        let hit = all.iter().find(|w| w.1.to_lowercase() == want).or_else(|| all.iter().find(|w| w.1.to_lowercase().contains(&want))).or_else(|| all.iter().find(|w| tight(&w.1).contains(&short))).or_else(|| all.iter().find(|w| { let p = tight(&program(w.0)); p.len() > 2 && (p.contains(&short) || short.contains(&p)) }));
        hit.cloned().ok_or_else(|| format!("no open window matches \"{title}\""))
    }

    pub fn close(title: &str) -> Result<(String, bool), String> {
        let (h, name) = if title.is_empty() { front() } else { find_window(title)? };
        if h == 0 || name.trim().is_empty() || name == "LocalMaxxer" {
            return Err("say which window to close, by part of its title".into());
        }
        raise(h);
        unsafe { PostMessageW(h, 0x10, 0, 0) };
        for _ in 0..50 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            if unsafe { IsWindow(h) == 0 || IsWindowVisible(h) == 0 } || !windows().iter().any(|w| w.0 == h) {
                return Ok((name, true));
            }
            if STOP.load(Ordering::Relaxed) {
                break;
            }
        }
        Ok((name, false))
    }

    extern "system" fn hook(code: i32, w: usize, l: isize) -> isize {
        unsafe {
            if code >= 0 && (w == 0x100 || w == 0x104) {
                let k = &*(l as *const KbdLL);
                if k.vk == 0x1B && k.flags & 0x10 == 0 {
                    STOP.store(true, Ordering::SeqCst);
                }
            }
            CallNextHookEx(0, code, w, l)
        }
    }

    fn arrow_pixels(n: usize) -> (Vec<u32>, u32, u32) {
        let pts = [(5.74f32, 5.74f32), (11.05, 18.26), (12.48, 12.48), (18.26, 13.9)];
        let nf = n as f32;
        let k = nf * 0.74 / 12.6;
        let (tx, ty) = (2.0f32, 2.0f32);
        let p: Vec<(f32, f32)> = pts.iter().map(|&(x, y)| ((x - 5.74) * k + tx, (y - 5.74) * k + ty)).collect();
        let edge = (nf / 32.0).max(1.0) * 1.35;
        let inside = |x: f32, y: f32| {
            let mut c = false;
            let mut j = p.len() - 1;
            for i in 0..p.len() {
                let (xi, yi) = p[i];
                let (xj, yj) = p[j];
                if (yi > y) != (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi {
                    c = !c;
                }
                j = i;
            }
            c
        };
        let dist = |x: f32, y: f32| {
            let mut best = f32::MAX;
            for i in 0..p.len() {
                let (ax, ay) = p[i];
                let (bx, by) = p[(i + 1) % p.len()];
                let (dx, dy) = (bx - ax, by - ay);
                let t = (((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
                let (cx, cy) = (ax + t * dx - x, ay + t * dy - y);
                best = best.min((cx * cx + cy * cy).sqrt());
            }
            best
        };
        let mut out = vec![0u32; n * n];
        for py in 0..n {
            for px in 0..n {
                let (mut black, mut white) = (0u32, 0u32);
                for sy in 0..4 {
                    for sx in 0..4 {
                        let x = px as f32 + (sx as f32 + 0.5) / 4.0;
                        let y = py as f32 + (sy as f32 + 0.5) / 4.0;
                        if inside(x, y) {
                            black += 1;
                        } else if dist(x, y) <= edge {
                            white += 1;
                        }
                    }
                }
                let cov = black + white;
                if cov > 0 {
                    let a = cov * 255 / 16;
                    let v = white * 235 / cov;
                    out[py * n + px] = (a << 24) | (v << 16) | (v << 8) | v;
                }
            }
        }
        (out, tx.round() as u32, ty.round() as u32)
    }

    pub fn ai_cursor(on: bool) {
        unsafe {
            if !on {
                SystemParametersInfoW(0x57, 0, std::ptr::null_mut(), 0);
                return;
            }
            let n = GetSystemMetrics(13).clamp(32, 128) as usize;
            let (px, hx, hy) = arrow_pixels(n);
            let info = BmpInfo { header: BmpHeader { size: std::mem::size_of::<BmpHeader>() as u32, width: n as i32, height: -(n as i32), planes: 1, bits: 32, compression: 0, size_image: 0, xppm: 0, yppm: 0, used: 0, important: 0 }, colors: [0] };
            let mut bits: *mut c_void = std::ptr::null_mut();
            let color = CreateDIBSection(0, &info, 0, &mut bits, 0, 0);
            if color == 0 || bits.is_null() {
                return;
            }
            std::ptr::copy_nonoverlapping(px.as_ptr(), bits as *mut u32, n * n);
            let zeros = vec![0u8; n * n / 8 + 8];
            let mask = CreateBitmap(n as i32, n as i32, 1, 1, zeros.as_ptr() as *const c_void);
            let base = CreateIconIndirect(&IconInfo { icon: 0, hot_x: hx.min(n as u32 - 1), hot_y: hy.min(n as u32 - 1), mask, color });
            DeleteObject(color);
            DeleteObject(mask);
            if base == 0 {
                return;
            }
            for id in [32512u32, 32513, 32514, 32515, 32516, 32642, 32643, 32644, 32645, 32646, 32648, 32649, 32650, 32651] {
                let c = CopyImage(base, 2, 0, 0, 0);
                if c != 0 && SetSystemCursor(c, id) == 0 {
                    DestroyIcon(c);
                }
            }
            DestroyIcon(base);
        }
    }

    pub fn start_hook() {
        std::thread::spawn(|| unsafe {
            let mut m = Msg { hwnd: 0, message: 0, wparam: 0, lparam: 0, time: 0, pt: [0, 0], private: 0 };
            PeekMessageW(&mut m, 0, 0, 0, 0);
            super::HOOK_TID.store(GetCurrentThreadId(), Ordering::SeqCst);
            let mut h: isize = 0;
            while GetMessageW(&mut m, 0, 0, 0) > 0 {
                if m.hwnd == 0 && m.message == 0x8001 && h == 0 {
                    h = SetWindowsHookExW(13, hook, GetModuleHandleW(std::ptr::null()), 0);
                } else if m.hwnd == 0 && m.message == 0x8002 && h != 0 {
                    UnhookWindowsHookEx(h);
                    h = 0;
                }
            }
        });
    }

    pub fn post_hook(on: bool) {
        let mut tid = super::HOOK_TID.load(Ordering::SeqCst);
        let t0 = std::time::Instant::now();
        while tid == 0 && t0.elapsed() < std::time::Duration::from_millis(800) {
            std::thread::sleep(std::time::Duration::from_millis(5));
            tid = super::HOOK_TID.load(Ordering::SeqCst);
        }
        if tid != 0 {
            unsafe {
                PostThreadMessageW(tid, if on { 0x8001 } else { 0x8002 }, 0, 0);
            }
        }
    }
}

#[cfg(target_os = "linux")]
#[path = "desktop_linux.rs"]
mod imp;

#[cfg(target_os = "macos")]
#[path = "desktop_mac.rs"]
mod imp;

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
mod imp {
    use super::{Item, View};
    pub type Key = u32;
    const NO: &str = "PC Maxxer works on Windows, Linux and macOS.";
    pub fn shown_by(_: &[u32]) -> Vec<(String, String)> {
        Vec::new()
    }
    pub fn observe() -> Result<View, String> {
        Err(NO.into())
    }
    pub fn press(_: &Item) -> bool {
        false
    }
    pub fn insert(_: &Item, _: &str) -> bool {
        false
    }
    pub fn holding() -> usize {
        0
    }
    pub fn adapt_keys(s: &str) -> String {
        s.to_string()
    }
    pub fn move_to(_: i32, _: i32) {}
    pub fn click(_: i32, _: i32, _: &str, _: u32) {}
    pub fn drag(_: (i32, i32), _: (i32, i32)) {}
    pub fn wheel(_: i32, _: i32, _: i32) {}
    pub fn type_text(_: &str) {}
    pub fn vk_of(_: &str) -> Option<Key> {
        None
    }
    pub fn chord(_: &[Key]) {}
    pub fn open(_: &str) -> Result<(), String> {
        Err(NO.into())
    }
    pub fn focus(_: &str) -> Result<String, String> {
        Err(NO.into())
    }
    pub fn close(_: &str) -> Result<(String, bool), String> {
        Err(NO.into())
    }
    pub fn start_hook() {}
    pub fn post_hook(_: bool) {}
    pub fn ai_cursor(_: bool) {}
    pub fn real_foreground() -> isize {
        0
    }
}
pub fn arm() -> u64 {
    let s = SESSION.fetch_add(1, Ordering::SeqCst) + 1;
    STOP.store(false, Ordering::SeqCst);
    if !HOOKED.swap(true, Ordering::SeqCst) {
        imp::start_hook();
    }
    imp::post_hook(true);
    s
}

pub fn cursor(s: u64, on: bool) {
    if current(s) {
        imp::ai_cursor(on);
    }
}

pub fn restore_cursor() {
    imp::ai_cursor(false);
}

pub fn current(s: u64) -> bool {
    SESSION.load(Ordering::SeqCst) == s
}

pub fn disarm(s: u64) {
    if current(s) {
        imp::post_hook(false);
    }
}

fn big(r: &[i32; 4]) -> bool {
    (r[2] - r[0]) as i64 * (r[3] - r[1]) as i64 > 60_000
}

fn rank(it: &Item) -> i32 {
    if it.focused {
        return 100;
    }
    let base = match it.role {
        "field" | "combobox" | "document" => 90,
        "tab" => 80,
        "button" | "menuitem" | "checkbox" | "radio" | "splitbutton" | "slider" | "spinner" => 70,
        "item" | "treeitem" | "cell" | "header" => 60,
        "link" => 50,
        "text" if it.rect[3] - it.rect[1] >= 34 && it.name.chars().count() <= 60 => 72,
        "text" => 34,
        _ if big(&it.rect) => 64,
        _ => 25,
    };
    if it.name.trim().is_empty() {
        base - 35
    } else {
        base
    }
}

fn pick(items: &[Item], most: usize) -> Vec<bool> {
    let mut order: Vec<usize> = (0..items.len()).collect();
    order.sort_by_key(|&i| -rank(&items[i]));
    let content = |i: usize| matches!(items[i].role, "item" | "cell" | "link" | "text" | "document" | "image" | "header") && !items[i].name.trim().is_empty();
    let mut on = vec![false; items.len()];
    let share = most * 2 / 5;
    let mut left = most;
    for i in order.iter().copied().filter(|&i| content(i)).take(share).chain(order.iter().copied()) {
        if left > 0 && !on[i] {
            on[i] = true;
            left -= 1;
        }
    }
    on
}

fn line(id: u32, it: &Item) -> String {
    let [l, t, r, b] = it.rect;
    let name: String = it.name.chars().take(60).collect();
    let name = name.trim();
    let mut s = format!("{id} {}", it.role);
    if !name.is_empty() {
        s.push(' ');
        s.push_str(name);
    }
    if big(&it.rect) && matches!(it.role, "document" | "pane" | "group" | "custom" | "image" | "field") {
        s.push_str(&format!(" [{l},{t} to {r},{b}]"));
    } else if name.is_empty() {
        s.push_str(&format!(" @{},{}", (l + r) / 2, (t + b) / 2));
    }
    if it.focused {
        s.push_str(" (focused)");
    }
    if it.password {
        s.push_str(" (password)");
    }
    s
}

fn spans(mut ids: Vec<u32>) -> String {
    ids.sort_unstable();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    while i < ids.len() {
        let mut j = i;
        while j + 1 < ids.len() && ids[j + 1] == ids[j] + 1 {
            j += 1;
        }
        out.push(if j > i { format!("{}-{}", ids[i], ids[j]) } else { ids[i].to_string() });
        i = j + 1;
    }
    out.join(", ")
}

fn others(w: &[String]) -> String {
    w.iter().map(|w| format!("\"{}\"", w.chars().take(60).collect::<String>())).collect::<Vec<_>>().join(", ")
}

fn remember_title(t: &str) {
    *LAST_TITLE.lock().unwrap_or_else(|e| e.into_inner()) = t.to_string();
}

fn full(v: View, s: &mut Screen, most: usize) -> String {
    let first = most == SHOWN;
    let on = pick(&v.items, most);
    let total = v.items.len();
    let mut text = if first { format!("Screen {}x{}{}. ", v.screen.0, v.screen.1, if v.origin != (0, 0) { format!(" starting at {},{}", v.origin.0, v.origin.1) } else { String::new() }) } else { String::new() };
    text.push_str(&format!("Active window: \"{}\"", v.title));
    if total < 12 {
        text.push_str(&format!(" [{},{} to {},{}]", v.window[0], v.window[1], v.window[2], v.window[3]));
    }
    text.push('\n');
    s.items.clear();
    s.hidden.clear();
    s.next = 1;
    if total == 0 {
        text.push_str("No controls were found in this window. Use keyboard shortcuts, open, or focus another window.\n");
    } else {
        text.push_str(MARK);
        text.push('\n');
        for (it, on) in v.items.into_iter().zip(&on) {
            if !on {
                s.hidden.push(it);
                continue;
            }
            text.push_str(&line(s.next, &it));
            text.push('\n');
            s.items.push((s.next, it));
            s.next += 1;
        }
        if total > s.items.len() {
            text.push_str(&format!("({} more not listed; they can be clicked by name)\n", total - s.items.len()));
        }
    }
    if !v.note.is_empty() {
        text.push_str(&format!("Note: {}\n", v.note));
    }
    if first && !v.windows.is_empty() {
        text.push_str(&format!("Other windows: {}\n", others(&v.windows)));
    }
    s.windows = v.windows;
    text
}

fn match_ids(old: &[(u32, Item)], new: &[Item]) -> (Vec<u32>, Vec<u32>) {
    let mut used = vec![false; old.len()];
    let mut ids = vec![0u32; new.len()];
    for exact in [true, false] {
        for (i, n) in new.iter().enumerate() {
            if ids[i] != 0 {
                continue;
            }
            let mut best: Option<(i64, usize)> = None;
            for (j, (_, o)) in old.iter().enumerate() {
                if used[j] || o.role != n.role || o.name != n.name {
                    continue;
                }
                if exact {
                    if o.rect == n.rect {
                        best = Some((0, j));
                        break;
                    }
                    continue;
                }
                let d = (0..4).map(|k| (o.rect[k] - n.rect[k]).abs() as i64).sum::<i64>();
                if best.map(|b| d < b.0).unwrap_or(true) {
                    best = Some((d, j));
                }
            }
            if let Some((_, j)) = best {
                used[j] = true;
                ids[i] = old[j].0;
            }
        }
    }
    let gone = old.iter().zip(&used).filter(|(_, u)| !**u).map(|(o, _)| o.0).collect();
    (ids, gone)
}

fn changes(v: View, s: &mut Screen, old_title: &str, most: usize) -> (String, bool, bool) {
    let (mut ids, gone) = match_ids(&s.items, &v.items);
    let on = pick(&v.items, SHOWN);
    let fresh: Vec<usize> = (0..v.items.len()).filter(|&i| ids[i] == 0 && on[i]).collect();
    if s.items.is_empty() || fresh.len() > 45 || (fresh.len() > 14 && gone.len() * 2 > s.items.len()) {
        return (full(v, s, most), true, false);
    }
    let was = s.items.iter().find(|(_, i)| i.focused).map(|(id, _)| *id);
    let mut text = if v.title == old_title { String::new() } else { format!("Active window: \"{}\"\n", v.title) };
    for &i in &fresh {
        ids[i] = s.next;
        s.next += 1;
        text.push_str(&format!("+ {}\n", line(ids[i], &v.items[i])));
    }
    if !gone.is_empty() {
        text.push_str(&format!("gone: {}\n", spans(gone.clone())));
    }
    let now = v.items.iter().zip(&ids).find(|(i, id)| i.focused && **id != 0).map(|(_, id)| *id);
    if let Some(f) = now.filter(|f| Some(*f) != was && !fresh.iter().any(|&i| ids[i] == *f)) {
        text.push_str(&format!("focused: {f}\n"));
    }
    let same = fresh.is_empty() && gone.is_empty() && now == was;
    if most == SHOWN_LATER && v.windows != s.windows {
        text.push_str(&format!("Other windows: {}\n", others(&v.windows)));
    }
    if !v.note.is_empty() {
        text.push_str(&format!("Note: {}\n", v.note));
    }
    s.items.clear();
    s.hidden.clear();
    for (i, id) in v.items.into_iter().zip(ids) {
        if id != 0 {
            s.items.push((id, i));
        } else {
            s.hidden.push(i);
        }
    }
    s.windows = v.windows;
    (text, false, same)
}

pub fn shown_by(pids: &[u32]) -> Vec<(String, String)> {
    imp::shown_by(pids)
}

pub fn look() -> Result<String, String> {
    let v = imp::observe()?;
    remember_title(&v.title);
    Ok(full(v, &mut LAST.lock().unwrap_or_else(|e| e.into_inner()), SHOWN))
}

fn look_changes(retry: bool) -> Result<String, String> {
    let before = LAST_TITLE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    for round in 0..2 {
        let v = imp::observe()?;
        let title = v.title.clone();
        let (text, _, same) = changes(v, &mut LAST.lock().unwrap_or_else(|e| e.into_inner()), &before, SHOWN_NEXT);
        if same && title == before {
            if retry && round == 0 && !STOP.load(Ordering::SeqCst) {
                std::thread::sleep(Duration::from_millis(320));
                continue;
            }
            return Ok(format!("{text}{SAME} All controls are still the ones listed before.\n"));
        }
        remember_title(&title);
        return Ok(text);
    }
    Ok(String::new())
}

fn look_more() -> Result<String, String> {
    if LAST.lock().unwrap_or_else(|e| e.into_inner()).items.is_empty() {
        return look();
    }
    let mut text = look_changes(false)?;
    let mut s = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if s.hidden.is_empty() {
        return Ok(text);
    }
    if text.starts_with(SAME) {
        text.clear();
    }
    let on = pick(&s.hidden, SHOWN_MORE);
    text.push_str("More controls:\n");
    let mut rest = Vec::new();
    for (it, on) in std::mem::take(&mut s.hidden).into_iter().zip(on) {
        if on {
            let id = s.next;
            s.next += 1;
            text.push_str(&format!("{}\n", line(id, &it)));
            s.items.push((id, it));
        } else {
            rest.push(it);
        }
    }
    if !rest.is_empty() {
        text.push_str(&format!("({} more; look again lists them)\n", rest.len()));
    }
    s.hidden = rest;
    Ok(text)
}

fn look_for(word: &str) -> Result<String, String> {
    let v = imp::observe()?;
    remember_title(&v.title);
    let want = word.trim().to_lowercase();
    let mut s = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let (ids, _) = match_ids(&s.items, &v.items);
    let mut out = String::new();
    let mut n = 0;
    for (it, id) in v.items.into_iter().zip(ids) {
        if n >= 40 || !it.name.to_lowercase().contains(&want) {
            continue;
        }
        n += 1;
        let id = if id == 0 {
            s.next += 1;
            let id = s.next - 1;
            s.items.push((id, it.clone()));
            id
        } else {
            id
        };
        out.push_str(&line(id, &it));
        out.push('\n');
    }
    Ok(if n == 0 { format!("Active window: \"{}\"\nNothing on screen contains \"{}\".", v.title, word.trim()) } else { format!("Active window: \"{}\"\nControls with \"{}\" in the name:\n{out}", v.title, word.trim()) })
}

pub fn since() -> Result<Option<String>, String> {
    let v = imp::observe()?;
    let title = v.title.clone();
    let before = LAST_TITLE.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let (text, _, same) = changes(v, &mut LAST.lock().unwrap_or_else(|e| e.into_inner()), &before, SHOWN_LATER);
    remember_title(&title);
    Ok(if same && title == before { None } else { Some(text) })
}

fn arg<'a>(c: &'a ToolCall, k: &str) -> Option<&'a str> {
    c.args.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}
fn num(c: &ToolCall, k: &str) -> Option<i32> {
    arg(c, k).and_then(|v| v.trim().trim_matches('"').parse::<f64>().ok()).map(|v| v.round() as i32)
}
fn yes(c: &ToolCall, k: &str) -> bool {
    arg(c, k).map(|v| v.trim().eq_ignore_ascii_case("true")).unwrap_or(false)
}

fn by_name(s: &Screen, name: &str) -> Option<Item> {
    let plain = |t: &str| t.chars().filter(|c| c.is_alphanumeric() || c.is_whitespace()).collect::<String>().split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let (raw, want) = (name.trim().to_lowercase(), plain(name));
    let all = || s.items.iter().map(|(_, i)| i).chain(s.hidden.iter());
    let grade = |i: &Item| {
        let n = i.name.trim().to_lowercase();
        let p = plain(&n);
        let fit = if n == raw {
            0
        } else if want.is_empty() {
            return None;
        } else if p == want || format!("{} {p}", i.role) == want || format!("{p} {}", i.role) == want {
            1
        } else if p.starts_with(&want) {
            2
        } else if want.chars().count() >= 3 && format!(" {p} ").contains(&format!(" {want} ")) {
            3
        } else {
            return None;
        };
        Some((fit, -rank(i)))
    };
    all().filter_map(|i| grade(i).map(|g| (g, i))).min_by_key(|(g, _)| *g).map(|(_, i)| i.clone())
}

fn target(c: &ToolCall, id_key: &str, x_key: &str, y_key: &str) -> Result<((i32, i32), Option<Item>), String> {
    if let Some(raw) = arg(c, id_key).map(|v| v.trim().trim_matches('"')).filter(|v| !v.is_empty()) {
        let last = LAST.lock().unwrap_or_else(|e| e.into_inner());
        let it = match raw.parse::<u32>() {
            Ok(id) if last.items.iter().any(|(n, _)| *n == id) => last.items.iter().find(|(n, _)| *n == id).map(|(_, i)| i.clone()),
            _ => by_name(&last, raw),
        };
        let it = it.ok_or_else(|| format!("there is no control \"{raw}\" on screen; use a number from the list or the exact name"))?;
        let [l, t, r, b] = it.rect;
        return Ok((((l + r) / 2, (t + b) / 2), Some(it)));
    }
    match (num(c, x_key), num(c, y_key)) {
        (Some(x), Some(y)) => Ok(((x, y), None)),
        _ => Err("give an id from the controls list, or x and y".into()),
    }
}

fn risky_name(s: &str) -> Option<&'static str> {
    let words: Vec<String> = s.to_lowercase().split(|ch: char| !ch.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_string).collect();
    let line = format!(" {} ", words.join(" "));
    let mac: &[&str] = if cfg!(target_os = "macos") { &["trash", "bin", "don t save", "discard", "quit", "log out", "shut down", "turn off"] } else { &[] };
    RISKY.iter().chain(mac).find(|w| line.contains(&format!(" {w} "))).copied()
}

#[cfg(target_os = "linux")]
pub fn focused_item() -> Option<Item> {
    focused()
}

#[cfg(target_os = "linux")]
pub fn text_target() -> Option<Item> {
    let last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let edits: Vec<&Item> = last.items.iter().map(|(_, i)| i).filter(|i| matches!(i.role, "field" | "document") && !i.password).collect();
    edits.iter().find(|i| i.focused).or(if edits.len() == 1 { edits.first() } else { None }).map(|i| (*i).clone())
}

fn focused() -> Option<Item> {
    LAST.lock().unwrap_or_else(|e| e.into_inner()).items.iter().find(|(_, i)| i.focused).map(|(_, i)| i.clone())
}

fn in_terminal() -> bool {
    #[cfg(windows)]
    let t = {
        let (h, title) = imp::front();
        if ["windowsterminal", "cmd", "powershell", "pwsh", "powershell_ise", "conhost", "openconsole", "wsl", "bash", "mintty"].contains(&imp::program(h).as_str()) {
            return true;
        }
        title.to_lowercase()
    };
    #[cfg(not(windows))]
    let t = LAST_TITLE.lock().unwrap_or_else(|e| e.into_inner()).to_lowercase();
    if cfg!(target_os = "macos") && [" - warp", " - ghostty", " - hyper"].iter().any(|w| t.ends_with(w)) {
        return true;
    }
    ["powershell", "command prompt", "cmd.exe", "terminal", "bash", "wsl", "git bash", "admin:", "konsole", "xterm", "zsh", "iterm", "alacritty", "kitty"].iter().any(|w| t.contains(w))
}

fn front() -> (isize, String) {
    #[cfg(windows)]
    return imp::front();
    #[cfg(target_os = "macos")]
    return (0, imp::front_title());
    #[cfg(not(any(windows, target_os = "macos")))]
    (0, imp::observe().map(|v| v.title).unwrap_or_default())
}

fn wait_change(before: &(isize, String), least: u64, most: u64) -> bool {
    let t0 = Instant::now();
    std::thread::sleep(Duration::from_millis(least));
    loop {
        let now = front();
        if now != *before && !now.1.trim().is_empty() {
            return true;
        }
        if t0.elapsed().as_millis() as u64 >= most || STOP.load(Ordering::SeqCst) {
            return false;
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}

fn wait_calm(most: u64) {
    let t0 = Instant::now();
    let mut last = front().1;
    let mut since = Instant::now();
    while (t0.elapsed().as_millis() as u64) < most && since.elapsed() < Duration::from_millis(350) && !STOP.load(Ordering::SeqCst) {
        std::thread::sleep(Duration::from_millis(60));
        let now = front().1;
        if now != last {
            last = now;
            since = Instant::now();
        }
    }
}

const FILE_ENDINGS: &[&str] = &[
    "txt", "md", "rtf", "log", "csv", "tsv", "json", "xml", "yml", "yaml", "ini", "cfg", "conf", "toml", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "odp", "png", "jpg", "jpeg", "gif", "bmp", "webp", "svg", "ico", "psd", "mp3", "wav", "flac", "ogg", "m4a", "mp4", "mkv", "avi", "webm", "mov", "zip", "rar", "7z", "tar", "gz", "iso", "exe", "msc", "cpl", "dll", "sys", "bat", "cmd", "ps1", "vbs", "js", "ts", "rs", "c", "cpp", "h", "html", "htm", "css", "py", "sh", "lnk", "app", "desktop",
];

fn site_of(what: &str) -> Option<String> {
    let t = what.trim().trim_matches(|c: char| matches!(c, '"' | '\'' | '<' | '>')).trim_end_matches(['.', ',', '!', '?', ';']);
    if t.is_empty() || t.chars().any(|c| c.is_whitespace() || c.is_control() || matches!(c, '"' | '\\' | '<' | '>' | '|' | '*')) {
        return None;
    }
    let l = t.to_lowercase();
    if l.starts_with("https://") || l.starts_with("http://") {
        return Some(t.to_string());
    }
    let host = l.split(['/', '?', '#']).next().unwrap_or("").split(':').next().unwrap_or("");
    let parts: Vec<&str> = host.split('.').collect();
    let end = parts[parts.len() - 1];
    let named = parts.len() > 1 && parts.iter().all(|p| !p.is_empty() && p.chars().all(|c| c.is_alphanumeric() || c == '-'));
    if !named || end.chars().count() < 2 || !end.chars().all(char::is_alphabetic) || FILE_ENDINGS.contains(&end) || std::path::Path::new(t).exists() {
        return None;
    }
    Some(format!("https://{t}"))
}

#[cfg(windows)]
fn all_windows() -> Vec<(isize, String)> {
    imp::windows()
}

#[cfg(windows)]
fn raise_new(before: &[(isize, String)]) -> bool {
    match imp::windows().into_iter().find(|w| w.1 != "LocalMaxxer" && !before.contains(w)) {
        Some(w) => {
            imp::raise(w.0);
            std::thread::sleep(Duration::from_millis(200));
            true
        }
        None => false,
    }
}

#[cfg(target_os = "linux")]
fn all_windows() -> Vec<(isize, String)> {
    imp::windows()
}

#[cfg(target_os = "linux")]
fn raise_new(before: &[(isize, String)]) -> bool {
    imp::adopt_new(before)
}

#[cfg(not(any(windows, target_os = "linux")))]
fn all_windows() -> Vec<(isize, String)> {
    Vec::new()
}

#[cfg(not(any(windows, target_os = "linux")))]
fn raise_new(_: &[(isize, String)]) -> bool {
    false
}

fn alias_app(l: &str) -> Option<&'static str> {
    Some(match l {
        "calculator" | "calc" | "windows calculator" => "calc",
        "paint" | "ms paint" | "microsoft paint" | "mspaint" => "mspaint",
        "notepad" | "windows notepad" => "notepad",
        "file explorer" | "explorer" | "files" | "this pc" | "windows explorer" => "explorer",
        "settings" | "windows settings" => "ms-settings:",
        "photos" | "microsoft photos" => "ms-photos:",
        "camera" => "microsoft.windows.camera:",
        "clock" | "alarms" | "alarms & clock" | "timer" => "ms-clock:",
        "microsoft store" | "store" => "ms-windows-store:",
        "edge" | "microsoft edge" => "msedge",
        "chrome" | "google chrome" => "chrome",
        "firefox" | "mozilla firefox" => "firefox",
        "word" | "microsoft word" => "winword",
        "excel" | "microsoft excel" => "excel",
        "powerpoint" | "microsoft powerpoint" => "powerpnt",
        "outlook" => "outlook",
        "task manager" => "taskmgr",
        "snipping tool" => "snippingtool",
        "character map" => "charmap",
        "weather" => "bingweather:",
        "maps" => "bingmaps:",
        _ => return None,
    })
}

fn start_menu_dirs() -> Vec<std::path::PathBuf> {
    let mut v = Vec::new();
    for var in ["ProgramData", "APPDATA"] {
        if let Ok(base) = std::env::var(var) {
            v.push(std::path::Path::new(&base).join("Microsoft").join("Windows").join("Start Menu").join("Programs"));
        }
    }
    v
}

fn find_shortcut(dir: &std::path::Path, want: &str, depth: u32, best: &mut Option<(u32, std::path::PathBuf)>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return };
    for e in rd.flatten() {
        let p = e.path();
        if p.is_dir() {
            if depth < 3 {
                find_shortcut(&p, want, depth + 1, best);
            }
            continue;
        }
        if !p.extension().map(|x| x.eq_ignore_ascii_case("lnk")).unwrap_or(false) {
            continue;
        }
        let stem = p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
        let rank = if stem == want { 0 } else if stem.starts_with(want) { 1 } else if stem.contains(want) { 2 } else { continue };
        if best.as_ref().map(|b| rank < b.0).unwrap_or(true) {
            *best = Some((rank, p));
        }
    }
}

fn resolve_app(what: &str) -> String {
    let t = what.trim().trim_matches('"');
    if t.contains(['\\', '/', ':', '.']) {
        return t.to_string();
    }
    let l = t.to_lowercase();
    if let Some(a) = alias_app(&l) {
        return a.to_string();
    }
    if !cfg!(windows) || l.chars().count() < 3 {
        return t.to_string();
    }
    let mut best: Option<(u32, std::path::PathBuf)> = None;
    for d in start_menu_dirs() {
        find_shortcut(&d, &l, 0, &mut best);
    }
    best.map(|b| b.1.display().to_string()).unwrap_or_else(|| t.to_string())
}

fn risky_shortcut(path: &str) -> bool {
    let stem = std::path::Path::new(path).file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
    ["command prompt", "powershell", "terminal", "registry", "uninstall", "setup", "install", "bash", "wsl", "recovery", "disk", "format", "services", "policy", "computer management", "task scheduler", "system configuration"].iter().any(|w| stem.contains(w))
}

fn risky_open(target: &str) -> bool {
    let l = target.trim().trim_matches('"').trim_end_matches(['.', ' ']).to_lowercase();
    let base = l.rsplit(['\\', '/']).next().unwrap_or(&l).to_string();
    let stem = base.trim_end_matches(".exe");
    if ["cmd", "powershell", "pwsh", "powershell_ise", "conhost", "windowsterminal", "wt", "regedit", "bash", "wsl", "diskpart", "format", "msiexec", "control", "gpedit.msc", "services.msc", "diskmgmt.msc", "sh", "zsh", "sudo", "terminal", "gnome-terminal", "konsole", "xterm", "iterm", "kitty", "alacritty", "rm", "dd", "mkfs", "gparted", "disk utility"].contains(&stem) {
        return true;
    }
    if cfg!(target_os = "macos") && ["script editor", "automator", "warp", "ghostty", "hyper", "migration assistant", "keychain access", "directory utility"].contains(&stem.trim_end_matches(".app")) {
        return true;
    }
    if [".bat", ".cmd", ".ps1", ".vbs", ".vbe", ".js", ".jse", ".wsf", ".msi", ".msix", ".appx", ".reg", ".scr", ".hta", ".lnk", ".com", ".sh", ".command", ".run", ".deb", ".rpm", ".pkg", ".dmg", ".appimage", ".bin", ".py"].iter().any(|e| base.ends_with(e)) {
        return true;
    }
    base.ends_with(".exe") && ["setup", "install", "uninst", "update"].iter().any(|w| base.contains(w))
}

static JUST_OPENED: AtomicBool = AtomicBool::new(false);

fn clean_page() -> Result<&'static str, String> {
    let n = imp::holding();
    if n == 0 {
        return Ok("");
    }
    let keys: Vec<imp::Key> = imp::adapt_keys("ctrl+n").split('+').filter_map(imp::vk_of).collect();
    imp::chord(&keys);
    for _ in 0..12 {
        std::thread::sleep(Duration::from_millis(150));
        if !cfg!(windows) {
            let _ = look_changes(true);
        }
        if imp::holding() == 0 {
            return Ok(" A text of the user was open there, so this went into a new one.");
        }
    }
    Err(format!("this window already holds a text of the user with {n} characters, so nothing was typed. Open a new document in it first, or ask the user"))
}

fn at_point(x: i32, y: i32) -> Option<Item> {
    let last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    let area = |r: &[i32; 4]| (r[2] - r[0]) as i64 * (r[3] - r[1]) as i64;
    last.items.iter().map(|(_, i)| i).chain(last.hidden.iter()).filter(|i| !matches!(i.role, "document" | "pane" | "group") && holds(&i.rect, x, y)).min_by_key(|i| area(&i.rect)).cloned()
}

fn holds(r: &[i32; 4], x: i32, y: i32) -> bool {
    x >= r[0] && x < r[2] && y >= r[1] && y < r[3]
}

// LAST can be older than the screen when several steps run in one go, so ask the screen itself.
fn focused_now() -> Option<Item> {
    imp::observe().map(|v| v.items.into_iter().find(|i| i.focused)).unwrap_or_else(|_| focused())
}

fn risky_item(i: &Item) -> Option<&'static str> {
    if matches!(i.role, "field" | "document") || cfg!(target_os = "macos") && i.role == "menuitem" && i.name.trim() == "Format" {
        return None;
    }
    risky_name(&i.name)
}

const CTRL: &[&str] = &["ctrl", "control", "cmd", "command"];

fn closes(keys: &str) -> bool {
    keys.split(',').any(|g| {
        let has = |w: &[&str]| g.split('+').any(|k| w.contains(&k));
        has(&["f4"]) && (has(&["alt"]) || has(CTRL)) || has(&["w", "q"]) && has(CTRL)
    })
}

/// Whether one key press puts text into the focused field.
fn writes(group: &str) -> bool {
    let has = |w: &[&str]| group.split('+').any(|k| w.contains(&k));
    let held = has(CTRL) || has(&["alt", "option", "opt", "win", "windows", "super", "meta"]);
    has(&["insert"]) || held && has(&["v"]) || !held && group.split('+').any(|k| k.chars().count() == 1 || matches!(k, "space" | "plus" | "minus"))
}

/// Whether text typed now would land in a password field. Tab and Enter can move on to one that is not focused yet.
fn into_password(text: &str) -> bool {
    imp::observe().map(|v| password_in(&v.items, text)).unwrap_or_else(|_| focused().is_some_and(|i| i.password))
}

fn password_in(items: &[Item], text: &str) -> bool {
    let moves = text.contains(['\t', '\n']);
    items.iter().any(|i| i.password && (i.focused || moves))
}

fn risky_keys(keys: &str) -> Option<String> {
    if closes(keys) {
        return Some("It closes a window or tab.".into());
    }
    let has = |w: &[&str]| keys.split(['+', ',']).any(|p| w.contains(&p));
    let deletes = has(&["delete", "del"]) || cfg!(target_os = "macos") && keys.contains("cmd+") && has(&["backspace"]);
    if deletes && keys.contains("shift+") {
        return Some("It can delete things for good.".into());
    }
    if !deletes && !has(&["enter", "return", "space"]) {
        return None;
    }
    let f = focused_now();
    if deletes {
        return (!f.map(|i| matches!(i.role, "field" | "document")).unwrap_or(false)).then(|| "Outside a text box this can delete files or items.".into());
    }
    let f = f?;
    risky_item(&f).map(|w| format!("The selected control \"{}\" looks like it could {w} something.", f.name))
}

/// What the user has to allow before this action may run, in words for them. None when it needs no approval.
/// Nothing the model says counts as approval; only `act` with this exact text goes ahead.
pub fn risk(c: &ToolCall) -> Option<String> {
    let action = arg(c, "action").unwrap_or("look").trim().to_lowercase();
    if !matches!(action.as_str(), "click" | "double_click" | "right_click" | "type" | "key" | "keys" | "hotkey" | "open" | "drag" | "close") {
        return None;
    }
    if action == "open" {
        let what = arg(c, "app").or(arg(c, "text")).unwrap_or("").trim().to_string();
        if what.is_empty() {
            return None;
        }
        if let Some(url) = site_of(&what) {
            return Some(format!("Open {url} in your browser"));
        }
        let shortcut = || cfg!(windows).then(|| resolve_app(&what)).filter(|t| *t != what && t.to_lowercase().ends_with(".lnk") && risky_shortcut(t));
        let why = if risky_open(&what) || shortcut().is_some() { "\nIt can run commands or change the system." } else { "" };
        return Some(format!("Open {what}{why}"));
    }
    imp::real_foreground();
    let window = front().1;
    if action == "close" {
        let named = arg(c, "window").or(arg(c, "app")).or(arg(c, "text")).unwrap_or("").trim();
        return Some(format!("Close \"{}\"", if named.is_empty() { &window } else { named }));
    }
    if action == "drag" {
        let end = |id, x, y| target(c, id, x, y).ok().map(|((x, y), it)| it.or_else(|| at_point(x, y)).filter(|i| !i.name.trim().is_empty()).map(|i| format!("\"{}\"", i.name)).unwrap_or_else(|| format!("{x},{y}")));
        return Some(format!("Drag {} to {} in \"{window}\"", end("id", "x", "y")?, end("to_id", "to_x", "to_y")?));
    }
    let terminal = in_terminal();
    let spot = || target(c, "id", "x", "y").ok().and_then(|((x, y), it)| it.or_else(|| at_point(x, y)));
    match action.as_str() {
        "type" => {
            let text = arg(c, "text").unwrap_or("");
            let enter = yes(c, "enter") || text.contains('\n');
            if terminal {
                return Some(format!("Type into the command window \"{window}\"{}:\n{text}", if enter { " and press Enter" } else { "" }));
            }
            let it = if arg(c, "id").is_some() { spot() } else { enter.then(focused_now).flatten() };
            let it = it?;
            risky_item(&it).map(|w| format!("Type \"{text}\" on \"{}\" in \"{window}\"\nThat control looks like it could {w} something.", it.name))
        }
        "key" | "keys" | "hotkey" => {
            let steps = key_steps(arg(c, "keys").or(arg(c, "text")).unwrap_or("")).ok()?;
            let keys = imp::adapt_keys(&steps.iter().map(|g| g.join("+")).collect::<Vec<_>>().join(",")).to_lowercase().replace(' ', "");
            if matches!(keys.as_str(), "esc" | "escape") {
                return None;
            }
            if terminal {
                return Some(format!("Press {keys} in the command window \"{window}\"\nKeys there can run commands."));
            }
            risky_keys(&keys).map(|why| format!("Press {keys} in \"{window}\"\n{why}"))
        }
        _ => {
            if terminal && (action == "right_click" || arg(c, "button") == Some("right")) {
                return Some(format!("Right-click in the command window \"{window}\"\nThat can paste and run commands."));
            }
            let it = spot()?;
            risky_item(&it).map(|w| format!("Click \"{}\" in \"{window}\"\nIt looks like it could {w} something.", it.name))
        }
    }
}

/// The window an approval is asked for.
pub fn hold() -> (isize, String) {
    imp::real_foreground();
    front()
}

/// Asking brings LocalMaxxer to the front, so put the old window back and check that the target is still there.
pub fn back(held: &(isize, String), c: &ToolCall) -> Result<(), String> {
    let action = arg(c, "action").unwrap_or("").trim().to_lowercase();
    if action == "open" {
        return Ok(());
    }
    let same = |now: &(isize, String)| if cfg!(windows) { now.0 == held.0 } else { now.1 == held.1 };
    let t0 = Instant::now();
    while !same(&front()) {
        if STOP.load(Ordering::SeqCst) {
            return Err("stopped: the user pressed Esc".into());
        }
        if t0.elapsed() > Duration::from_secs(3) {
            return Err(format!("the user allowed this, but \"{}\" did not come back to the front. Focus it and repeat the same action; it is already allowed once", held.1));
        }
        #[cfg(windows)]
        imp::raise(held.0);
        #[cfg(not(windows))]
        let _ = imp::focus(&held.1);
        std::thread::sleep(Duration::from_millis(200));
    }
    std::thread::sleep(Duration::from_millis(250));
    if matches!(action.as_str(), "key" | "keys" | "hotkey") {
        return Ok(());
    }
    let Ok(((x, y), it)) = target(c, "id", "x", "y") else { return Ok(()) };
    let Some(it) = it.or_else(|| at_point(x, y)) else { return Ok(()) };
    if imp::observe()?.items.iter().any(|i| i.role == it.role && i.name == it.name && holds(&i.rect, x, y)) {
        return Ok(());
    }
    Err(format!("the user allowed this, but \"{}\" is gone; menus close when another window opens. Bring it back and repeat the same action; it is already allowed once", it.name))
}

pub fn act(c: &ToolCall, approved: Option<&str>) -> Result<String, String> {
    if STOP.load(Ordering::SeqCst) {
        return Err("stopped: the user pressed Esc".into());
    }
    if let Some(r) = risk(c).filter(|r| approved != Some(r.as_str())) {
        return Err(if approved.is_some() { "the screen changed after the user allowed this, so it was not done. Look again, then repeat it".into() } else { format!("this needs the user's approval: {r}") });
    }
    let action = arg(c, "action").unwrap_or("look").trim().to_lowercase();
    let fresh = if matches!(action.as_str(), "look" | "observe" | "screen" | "wait") { false } else { JUST_OPENED.swap(false, Ordering::SeqCst) };
    imp::real_foreground();
    let brief = yes(c, "brief");
    let settle = |ms: u64| std::thread::sleep(Duration::from_millis(ms));
    let before = front();
    let done = match action.as_str() {
        "look" | "observe" | "screen" => {
            let word = arg(c, "text").unwrap_or("").trim();
            return if word.is_empty() { look_more() } else { look_for(word) };
        }
        "click" | "double_click" | "right_click" => {
            let ((x, y), it) = target(c, "id", "x", "y")?;
            let button = if action == "right_click" { "right" } else { arg(c, "button").unwrap_or("left") };
            let count = if action == "double_click" { 2 } else { num(c, "count").unwrap_or(1).clamp(1, 3) as u32 };
            let pressed = button == "left" && count == 1 && it.as_ref().map(imp::press).unwrap_or(false);
            if !pressed {
                #[cfg(target_os = "linux")]
                imp::input_ready("pointer")?;
                imp::click(x, y, button, count);
            }
            match it.filter(|i| !i.name.trim().is_empty()) {
                Some(i) => format!("Clicked {} \"{}\".", i.role, i.name.chars().take(60).collect::<String>()),
                None => format!("Clicked at {x},{y}."),
            }
        }
        "type" => {
            let text = arg(c, "text").unwrap_or("");
            let enter = yes(c, "enter");
            #[cfg(target_os = "macos")]
            if num(c, "id").is_none() && imp::secure() {
                return Err("that is a password field; the user types passwords themselves".into());
            }
            let apart = if fresh && approved.is_none() { clean_page()? } else { "" };
            let mut placed = false;
            if num(c, "id").is_some() {
                let ((x, y), it) = target(c, "id", "x", "y")?;
                if it.as_ref().map(|i| i.password).unwrap_or(false) {
                    return Err("that is a password field; the user types passwords themselves".into());
                }
                placed = it.as_ref().map(|i| imp::insert(i, text)).unwrap_or(false);
                if !placed {
                    imp::click(x, y, "left", 1);
                    settle(120);
                }
            }
            if !placed {
                if (num(c, "id").is_none() || text.contains(['\t', '\n'])) && into_password(text) {
                    return Err("that would type into a password field; the user types passwords themselves. Give the id of the field you mean, and fill one field at a time".into());
                }
                #[cfg(target_os = "linux")]
                imp::input_ready("text")?;
                imp::type_text(text);
            }
            if enter {
                #[cfg(target_os = "linux")]
                if let Err(e) = imp::input_ready("keys") {
                    return Ok(format!("Typed {} characters, but did not press Enter: {e}", text.chars().count()));
                }
                settle(60);
                if let Some(k) = imp::vk_of("enter") {
                    imp::chord(&[k]);
                }
                #[cfg(target_os = "linux")]
                if let Some(n) = imp::input_note() {
                    return Ok(format!("Typed {} characters, but Enter has not gone through yet. {n}", text.chars().count()));
                }
            }
            format!("Typed {} characters{}.{apart}", text.chars().count(), if enter { " and pressed Enter" } else { "" })
        }
        "key" | "keys" | "hotkey" => {
            let steps = key_steps(arg(c, "keys").or(arg(c, "text")).unwrap_or(""))?;
            let spec = imp::adapt_keys(&steps.iter().map(|g| g.join("+")).collect::<Vec<_>>().join(", "));
            let low = spec.to_lowercase().replace(' ', "");
            if low == "alt+f4" || low == "cmd+q" {
                return shut("");
            }
            if ["win", "win+r", "win+s", "win+q", "win+e", "ctrl+esc", "cmd+space"].contains(&low.as_str()) {
                return Err("shortcuts to find or start things are not needed: use action open with the name of the app, file, folder or website".into());
            }
            #[cfg(target_os = "linux")]
            imp::input_ready("keys")?;
            for (k, group) in spec.split(", ").enumerate() {
                let mut vks: Vec<imp::Key> = Vec::new();
                for part in group.split('+') {
                    vks.push(imp::vk_of(part).ok_or_else(|| format!("unknown key \"{part}\""))?);
                }
                if k > 0 {
                    settle(70);
                    if risky_keys(&group.to_lowercase()).is_some() {
                        return Err(format!("stopped before {group}: the keys before it moved to something it could delete, send or change. Send {group} on its own, so the user can allow it"));
                    }
                }
                if writes(&group.to_lowercase()) && into_password("") {
                    return Err("that is a password field; the user types passwords themselves".into());
                }
                imp::chord(&vks);
            }
            #[cfg(target_os = "linux")]
            if let Some(n) = imp::input_note() {
                return Ok(format!("{spec} has not gone through yet. {n}"));
            }
            format!("Pressed {spec}.")
        }
        "scroll" => {
            let (x, y) = match target(c, "id", "x", "y") {
                Ok((at, _)) => at,
                Err(_) => scroll_place(),
            };
            let amount = num(c, "amount").unwrap_or(3).clamp(-30, 30);
            #[cfg(target_os = "linux")]
            imp::input_ready("scroll")?;
            imp::wheel(x, y, amount);
            format!("Scrolled {amount} at {x},{y}.")
        }
        "drag" => {
            #[cfg(target_os = "linux")]
            imp::input_ready("pointer")?;
            let (a, _) = target(c, "id", "x", "y")?;
            let (b, _) = target(c, "to_id", "to_x", "to_y")?;
            imp::drag(a, b);
            format!("Dragged from {},{} to {},{}.", a.0, a.1, b.0, b.1)
        }
        "move" => {
            #[cfg(target_os = "linux")]
            imp::input_ready("pointer")?;
            let ((x, y), _) = target(c, "id", "x", "y")?;
            imp::move_to(x, y);
            format!("Moved the pointer to {x},{y}.")
        }
        "open" => {
            let what = arg(c, "app").or(arg(c, "text")).unwrap_or("").trim().to_string();
            if what.is_empty() {
                return Err("say which app, file or website to open".into());
            }
            let site = site_of(&what);
            let target = match &site {
                Some(url) => url.clone(),
                None if cfg!(windows) => resolve_app(&what),
                None => what.clone(),
            };
            let had = all_windows();
            imp::open(&target).map_err(|_| format!("could not open {what}. Use the app's name as it appears in the Start menu or app list, a full file path, or a website address like example.com"))?;
            #[cfg(target_os = "linux")]
            if imp::sandboxed(&what, site.is_some()) {
                settle(900);
                return Ok(format!("Opened {what}. It comes from the Snap Store, which keeps its controls hidden from PC Maxxer, so PC Maxxer cannot read or click inside it. Tell the user it is open and that they can take it from there."));
            }
            let came = wait_change(&before, 150, 650) || raise_new(&had) || wait_change(&before, 50, 1200) || raise_new(&had) || wait_change(&before, 50, 2500) || raise_new(&had);
            let file = what.contains(['\\', '/']) || what.rsplit_once('.').map(|(_, e)| (2..=5).contains(&e.len()) && e.chars().all(char::is_alphanumeric) && e != "exe").unwrap_or(false);
            JUST_OPENED.store(site.is_none() && !file, Ordering::SeqCst);
            if came {
                wait_calm(if brief { 1200 } else { 2500 });
                format!("Opened {what}.")
            } else {
                format!("Started {what}, but no new window came to the front yet.")
            }
        }
        "focus" | "switch" => {
            let w = arg(c, "window").or(arg(c, "text")).unwrap_or("").to_string();
            let t = imp::focus(&w)?;
            format!("Switched to \"{t}\".")
        }
        "close" => {
            let w = arg(c, "window").or(arg(c, "app")).or(arg(c, "text")).unwrap_or("").trim().to_string();
            return shut(&w);
        }
        "wait" => {
            let ms = num(c, "ms").unwrap_or(800).clamp(50, 8000) as u64;
            let until = Instant::now() + Duration::from_millis(ms);
            while Instant::now() < until && !STOP.load(Ordering::SeqCst) {
                settle(40);
            }
            format!("Waited {ms} ms.")
        }
        other => return Err(format!("unknown action \"{other}\". Use look, click, double_click, right_click, type, key, scroll, drag, move, open, focus, close or wait")),
    };
    let entered = yes(c, "enter") || (action.starts_with("key") || action == "hotkey") && arg(c, "keys").or(arg(c, "text")).unwrap_or("").to_lowercase().contains("enter");
    if entered && !brief {
        if wait_change(&before, 150, 900) {
            wait_calm(2500);
        }
    } else if action != "wait" && action != "open" {
        settle(if brief { 120 } else { 260 });
    }
    if STOP.load(Ordering::SeqCst) {
        return Err("stopped: the user pressed Esc".into());
    }
    if brief {
        return Ok(done);
    }
    Ok(format!("{done}\n\n{}", look_changes(!matches!(action.as_str(), "wait" | "move" | "scroll"))?))
}

fn shut(window: &str) -> Result<String, String> {
    let (title, gone) = imp::close(window)?;
    if STOP.load(Ordering::SeqCst) {
        return Err("stopped: the user pressed Esc".into());
    }
    std::thread::sleep(Duration::from_millis(200));
    if !gone {
        return Ok(format!("\"{title}\" is still open. It may be asking something first, like saving changes.\n\n{}", look_changes(false)?));
    }
    let now = front().1;
    LAST.lock().unwrap_or_else(|e| e.into_inner()).items.clear();
    remember_title(&now);
    Ok(format!("Closed \"{title}\".\n\nActive window: \"{now}\"\n"))
}

fn key_steps(raw: &str) -> Result<Vec<Vec<String>>, String> {
    let clean: String = raw.chars().filter(|c| !matches!(c, '[' | ']' | '"' | '\'')).collect();
    let clean = clean.trim().to_string();
    let known = |k: &str| !k.is_empty() && imp::vk_of(k).is_some();
    if clean == "+" || known(&clean) {
        return Ok(vec![vec![if clean == "+" { "plus".into() } else { clean }]]);
    }
    let mut steps: Vec<Vec<String>> = Vec::new();
    for group in clean.split(',').map(str::trim).filter(|g| !g.is_empty()) {
        let joined: String = group.split_whitespace().collect();
        let parts: Vec<String> = if group.contains('+') {
            group.split('+').map(|p| p.split_whitespace().collect::<String>()).filter(|p| !p.is_empty()).collect()
        } else if known(&joined) {
            vec![joined]
        } else {
            group.split(['-', ' ']).map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
        };
        if let Some(bad) = parts.iter().find(|p| !known(p)) {
            return Err(format!("unknown key \"{bad}\". Write keys like ctrl+s, enter or alt+tab"));
        }
        if !parts.is_empty() {
            steps.push(parts);
        }
    }
    let holds = |k: &str| matches!(k.to_lowercase().as_str(), "ctrl" | "control" | "alt" | "shift" | "win" | "windows" | "super" | "meta" | "cmd" | "command" | "option" | "opt");
    if steps.len() > 1 && steps[..steps.len() - 1].iter().all(|g| g.len() == 1 && holds(&g[0])) {
        steps = vec![steps.concat()];
    }
    if steps.is_empty() {
        return Err("give keys like ctrl+s".into());
    }
    steps.truncate(12);
    Ok(steps)
}

fn scroll_place() -> (i32, i32) {
    #[cfg(windows)]
    if let Some(at) = imp::front_center() {
        return at;
    }
    let last = LAST.lock().unwrap_or_else(|e| e.into_inner());
    last.items.iter().map(|(_, i)| i).find(|i| i.role == "document" || i.role == "pane").map(|i| ((i.rect[0] + i.rect[2]) / 2, (i.rect[1] + i.rect[3]) / 2)).unwrap_or((600, 400))
}

pub fn tool(c: &ToolCall, approved: Option<&str>) -> ToolOut {
    let action = arg(c, "action").unwrap_or("look").to_string();
    let title = match action.as_str() {
        "click" | "double_click" | "right_click" => "Clicked".to_string(),
        "type" => format!("Typed “{}”", arg(c, "text").unwrap_or("").chars().take(40).collect::<String>()),
        "key" | "keys" | "hotkey" => format!("Pressed {}", arg(c, "keys").or(arg(c, "text")).unwrap_or("")),
        "open" => format!("Opened {}", arg(c, "app").or(arg(c, "text")).unwrap_or("")),
        "focus" | "switch" => format!("Switched to {}", arg(c, "window").unwrap_or("")),
        "close" => format!("Closed {}", arg(c, "window").or(arg(c, "app")).unwrap_or("the window")),
        "scroll" => "Scrolled".to_string(),
        "drag" => "Dragged".to_string(),
        "wait" => "Waited".to_string(),
        _ => "Looked at the screen".to_string(),
    };
    match act(c, approved) {
        Ok(text) => {
            let first = text.lines().next().unwrap_or("").to_string();
            let title = if first.starts_with("Clicked ") { first.trim_end_matches('.').to_string() } else { title };
            #[cfg(target_os = "linux")]
            let title = if action == "close" && first.contains("is still open") { first.split(" is still open").next().map(|w| format!("Could not close {w}")).unwrap_or(title) } else { title };
            ToolOut { ok: true, model: text.clone(), title, detail: first, path: None, added: 0, removed: 0 }
        }
        Err(e) => ToolOut::err("Computer action not done", e),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn call(args: &[(&str, &str)]) -> ToolCall {
        ToolCall { name: "computer".into(), args: args.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect() }
    }

    #[test]
    fn risky_steps_need_the_users_ok() {
        let item = |name: &str, rect| Item { role: "button", name: name.into(), rect, focused: false, password: false, key: String::new() };
        LAST.lock().unwrap().items = vec![(1, item("Delete", [0, 0, 50, 20])), (2, item("Cancel", [60, 0, 110, 20]))];
        let delete = call(&[("action", "click"), ("id", "1"), ("confirmed", "true")]);
        assert!(risk(&delete).is_some());
        assert!(risk(&call(&[("action", "click"), ("x", "10"), ("y", "10")])).is_some(), "a click by position is checked too");
        assert!(risk(&call(&[("action", "click"), ("id", "2")])).is_none());
        assert!(risk(&call(&[("action", "open"), ("app", "no-such-file.bat")])).is_some());
        assert!(risk(&call(&[("action", "open"), ("app", "cmd.exe.")])).is_some());
        assert!(risk(&call(&[("action", "open"), ("app", "example.com")])).unwrap().contains("https://example.com"));
        assert_eq!(risk(&call(&[("action", "open"), ("app", "no-such-app")])).unwrap(), "Open no-such-app");
        assert!(risk(&call(&[("action", "close"), ("window", "Notes")])).unwrap().contains("Notes"));
        assert!(risk(&call(&[("action", "drag"), ("id", "1"), ("to_id", "2")])).unwrap().starts_with("Drag \"Delete\" to \"Cancel\""));
        assert!(risk(&call(&[("action", "scroll"), ("amount", "3")])).is_none());
        for keys in ["alt+f4", "ctrl+w", "tab,ctrl+shift+w"] {
            assert!(risky_keys(keys).unwrap().contains("closes"), "{keys}");
        }
        assert!(!closes("w,ctrl+s"));
        for keys in ["a", "shift+a", "space", "ctrl+v", "shift+insert"] {
            assert!(writes(keys), "{keys}");
        }
        assert!(!["tab", "enter", "ctrl+a", "shift+tab", "f4"].iter().any(|k| writes(k)));
        assert!(act(&delete, None).unwrap_err().contains("approval"), "the model cannot confirm for the user");
        assert!(act(&delete, Some("something else")).is_err(), "an approval only covers what the user saw");
    }

    #[test]
    fn text_does_not_land_in_a_password_field() {
        let field = |password, focused| Item { role: "field", name: String::new(), rect: [0, 0, 50, 20], focused, password, key: String::new() };
        assert!(password_in(&[field(true, true)], "hello"));
        assert!(password_in(&[field(false, true), field(true, false)], "name\tsecret"), "Tab moves on to the password field");
        assert!(!password_in(&[field(false, true), field(true, false)], "name"));
    }
}
