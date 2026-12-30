use super::{Item, View, STOP};
use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

pub type Key = u32;

type Ref = *const c_void;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Point {
    x: f64,
    y: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Size {
    w: f64,
    h: f64,
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct Rect {
    o: Point,
    s: Size,
}

#[repr(C)]
struct Range {
    loc: isize,
    len: isize,
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFStringCreateWithBytes(alloc: Ref, bytes: *const u8, len: isize, enc: u32, ext: u8) -> Ref;
    fn CFStringGetLength(s: Ref) -> isize;
    fn CFStringGetCharacters(s: Ref, range: Range, buf: *mut u16);
    fn CFGetTypeID(t: Ref) -> usize;
    fn CFStringGetTypeID() -> usize;
    fn CFArrayGetTypeID() -> usize;
    fn CFBooleanGetTypeID() -> usize;
    fn CFArrayGetCount(a: Ref) -> isize;
    fn CFArrayGetValueAtIndex(a: Ref, i: isize) -> Ref;
    fn CFRelease(t: Ref);
    fn CFRetain(t: Ref) -> Ref;
    fn CFBooleanGetValue(b: Ref) -> u8;
    fn CFDictionaryGetValue(d: Ref, k: Ref) -> Ref;
    fn CFDictionaryCreate(alloc: Ref, keys: *const Ref, values: *const Ref, n: isize, kcb: *const c_void, vcb: *const c_void) -> Ref;
    fn CFNumberGetValue(n: Ref, kind: i32, out: *mut c_void) -> u8;
    fn CFRunLoopGetCurrent() -> Ref;
    fn CFRunLoopAddSource(rl: Ref, src: Ref, mode: Ref);
    fn CFRunLoopRun();
    fn CFMachPortCreateRunLoopSource(alloc: Ref, port: Ref, order: isize) -> Ref;
    static kCFBooleanTrue: Ref;
    static kCFRunLoopCommonModes: Ref;
    static kCFTypeDictionaryKeyCallBacks: u8;
    static kCFTypeDictionaryValueCallBacks: u8;
}

#[link(name = "ApplicationServices", kind = "framework")]
extern "C" {
    fn AXUIElementCreateSystemWide() -> Ref;
    fn AXUIElementCopyAttributeValue(el: Ref, attr: Ref, out: *mut Ref) -> i32;
    fn AXUIElementPerformAction(el: Ref, action: Ref) -> i32;
    fn AXUIElementSetAttributeValue(el: Ref, attr: Ref, value: Ref) -> i32;
    fn AXValueGetValue(v: Ref, kind: u32, out: *mut c_void) -> u8;
    fn AXIsProcessTrustedWithOptions(opts: Ref) -> u8;
    fn AXUIElementCreateApplication(pid: i32) -> Ref;
    fn AXUIElementGetPid(el: Ref, pid: *mut i32) -> i32;
    fn AXUIElementSetMessagingTimeout(el: Ref, secs: f32) -> i32;
    static kAXTrustedCheckOptionPrompt: Ref;
}

#[link(name = "Carbon", kind = "framework")]
extern "C" {
    fn IsSecureEventInputEnabled() -> u8;
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventCreateMouseEvent(src: Ref, kind: u32, pt: Point, button: u32) -> Ref;
    fn CGEventCreateKeyboardEvent(src: Ref, key: u16, down: bool) -> Ref;
    fn CGEventKeyboardSetUnicodeString(ev: Ref, len: usize, s: *const u16);
    fn CGEventSetFlags(ev: Ref, flags: u64);
    fn CGEventSetIntegerValueField(ev: Ref, field: u32, v: i64);
    fn CGEventGetIntegerValueField(ev: Ref, field: u32) -> i64;
    fn CGEventPost(tap: u32, ev: Ref);
    fn CGEventCreateScrollWheelEvent(src: Ref, units: u32, count: u32, wheel1: i32, ...) -> Ref;
    fn CGGetActiveDisplayList(max: u32, ids: *mut u32, count: *mut u32) -> i32;
    fn CGDisplayBounds(d: u32) -> Rect;
    fn CGWindowListCopyWindowInfo(opt: u32, rel: u32) -> Ref;
    fn CGEventTapCreate(tap: u32, place: u32, opts: u32, mask: u64, cb: extern "C" fn(Ref, u32, Ref, *mut c_void) -> Ref, info: *mut c_void) -> Ref;
    fn CGEventTapEnable(tap: Ref, enable: bool);
}

const MAGIC: i64 = 0x4c4d584d;
const USER_DATA: u32 = 42;
const BUSY: i32 = -25204;
static ARMED: AtomicBool = AtomicBool::new(false);
static ELEMS: Mutex<Vec<usize>> = Mutex::new(Vec::new());

struct Cf(Ref);

impl Drop for Cf {
    fn drop(&mut self) {
        if !self.0.is_null() {
            unsafe { CFRelease(self.0) };
        }
    }
}

fn cfstr(s: &str) -> Cf {
    Cf(unsafe { CFStringCreateWithBytes(std::ptr::null(), s.as_ptr(), s.len() as isize, 0x0800_0100, 0) })
}

fn string_of(v: Ref) -> Option<String> {
    unsafe {
        if v.is_null() || CFGetTypeID(v) != CFStringGetTypeID() {
            return None;
        }
        let n = CFStringGetLength(v);
        let mut buf = vec![0u16; n.max(0) as usize];
        CFStringGetCharacters(v, Range { loc: 0, len: n }, buf.as_mut_ptr());
        Some(String::from_utf16_lossy(&buf))
    }
}

fn attr(el: Ref, name: &str) -> Cf {
    let key = cfstr(name);
    let mut out: Ref = std::ptr::null();
    unsafe {
        if AXUIElementCopyAttributeValue(el, key.0, &mut out) != 0 {
            return Cf(std::ptr::null());
        }
    }
    Cf(out)
}

fn attr_str(el: Ref, name: &str) -> String {
    string_of(attr(el, name).0).unwrap_or_default()
}

fn attr_bool(el: Ref, name: &str) -> bool {
    let v = attr(el, name);
    unsafe { !v.0.is_null() && CFGetTypeID(v.0) == CFBooleanGetTypeID() && CFBooleanGetValue(v.0) != 0 }
}

fn frame(el: Ref) -> Option<[i32; 4]> {
    let p = attr(el, "AXPosition");
    let s = attr(el, "AXSize");
    if p.0.is_null() || s.0.is_null() {
        return None;
    }
    let mut pt = Point::default();
    let mut sz = Size::default();
    unsafe {
        if AXValueGetValue(p.0, 1, &mut pt as *mut Point as *mut c_void) == 0 || AXValueGetValue(s.0, 2, &mut sz as *mut Size as *mut c_void) == 0 {
            return None;
        }
    }
    Some([pt.x as i32, pt.y as i32, (pt.x + sz.w) as i32, (pt.y + sz.h) as i32])
}

fn children(el: Ref) -> Vec<Ref> {
    let v = attr(el, "AXChildren");
    let mut out = Vec::new();
    unsafe {
        if v.0.is_null() || CFGetTypeID(v.0) != CFArrayGetTypeID() {
            return out;
        }
        let n = CFArrayGetCount(v.0).min(400);
        for i in 0..n {
            let c = CFArrayGetValueAtIndex(v.0, i);
            if !c.is_null() {
                out.push(CFRetain(c));
            }
        }
    }
    out
}

fn trusted(prompt: bool) -> bool {
    unsafe {
        let keys = [kAXTrustedCheckOptionPrompt];
        let vals = [if prompt { kCFBooleanTrue } else { std::ptr::null() }];
        if !prompt {
            return AXIsProcessTrustedWithOptions(std::ptr::null()) != 0;
        }
        let d = Cf(CFDictionaryCreate(std::ptr::null(), keys.as_ptr(), vals.as_ptr(), 1, &kCFTypeDictionaryKeyCallBacks as *const u8 as *const c_void, &kCFTypeDictionaryValueCallBacks as *const u8 as *const c_void));
        AXIsProcessTrustedWithOptions(d.0) != 0
    }
}

fn role_of(r: &str, sub: &str) -> Option<&'static str> {
    Some(match r {
        "AXButton" | "AXDisclosureTriangle" | "AXMenuButton" => "button",
        "AXCheckBox" => "checkbox",
        "AXRadioButton" => if sub == "AXTabButton" { "tab" } else { "radio" },
        "AXPopUpButton" | "AXComboBox" => "combobox",
        "AXTextField" | "AXTextArea" | "AXSearchField" => "field",
        "AXStaticText" => "text",
        "AXLink" => "link",
        "AXImage" => "image",
        "AXMenuItem" | "AXMenuBarItem" => "menuitem",
        "AXSlider" => "slider",
        "AXIncrementor" | "AXStepper" => "spinner",
        "AXCell" => "cell",
        "AXRow" | "AXOutlineRow" => "item",
        "AXWebArea" => "document",
        "AXScrollArea" | "AXSplitGroup" => "pane",
        "AXGroup" => "group",
        _ => return None,
    })
}

struct Win {
    owner: String,
    name: String,
    pid: i32,
}

fn ours(name: &str) -> bool {
    name == "LocalMaxxer" || name == "Electron"
}

fn system() -> Cf {
    let sys = Cf(unsafe { AXUIElementCreateSystemWide() });
    unsafe { AXUIElementSetMessagingTimeout(sys.0, 1.5) };
    sys
}

fn front_app() -> Cf {
    let app = attr(system().0, "AXFocusedApplication");
    if !app.0.is_null() {
        return app;
    }
    match windows_list().into_iter().next() {
        Some(w) => Cf(unsafe { AXUIElementCreateApplication(w.pid) }),
        None => app,
    }
}

fn front_window(app: &Cf) -> Cf {
    let win = attr(app.0, "AXFocusedWindow");
    if win.0.is_null() { attr(app.0, "AXMainWindow") } else { win }
}

fn title_of(app: &Cf, win: &Cf) -> String {
    let name = attr_str(app.0, "AXTitle");
    let t = attr_str(win.0, "AXTitle");
    if t.is_empty() { name } else if name.is_empty() || t.contains(&name) { t } else { format!("{t} - {name}") }
}

pub fn front_title() -> String {
    let app = front_app();
    let win = front_window(&app);
    title_of(&app, &win)
}

pub fn secure() -> bool {
    unsafe { IsSecureEventInputEnabled() != 0 }
}

fn set_true(el: Ref, name: &str) -> bool {
    let k = cfstr(name);
    unsafe { AXUIElementSetAttributeValue(el, k.0, kCFBooleanTrue) == 0 }
}

fn act_on(el: Ref, action: &str) -> i32 {
    let a = cfstr(action);
    unsafe { AXUIElementPerformAction(el, a.0) }
}

fn windows_of(app: Ref) -> Vec<Cf> {
    let v = attr(app, "AXWindows");
    unsafe {
        if v.0.is_null() || CFGetTypeID(v.0) != CFArrayGetTypeID() {
            return Vec::new();
        }
        (0..CFArrayGetCount(v.0)).map(|i| Cf(CFRetain(CFArrayGetValueAtIndex(v.0, i)))).collect()
    }
}

fn wake(app: &Cf, name: &str) {
    static LAST: Mutex<Vec<i32>> = Mutex::new(Vec::new());
    let mut pid = 0;
    if app.0.is_null() || unsafe { AXUIElementGetPid(app.0, &mut pid) } != 0 {
        return;
    }
    let mut seen = LAST.lock().unwrap_or_else(|e| e.into_inner());
    if seen.contains(&pid) {
        return;
    }
    if seen.len() > 64 {
        seen.clear();
    }
    seen.push(pid);
    let web = ["Chrome", "Chromium", "Edge", "Brave", "Vivaldi", "Opera", "Arc"].iter().any(|w| name.contains(w));
    if set_true(app.0, "AXManualAccessibility") || web && set_true(app.0, "AXEnhancedUserInterface") {
        std::thread::sleep(Duration::from_millis(700));
    }
}

fn windows_list() -> Vec<Win> {
    let mut out = Vec::new();
    unsafe {
        let list = Cf(CGWindowListCopyWindowInfo(1 | 16, 0));
        if list.0.is_null() {
            return out;
        }
        let (ko, kn, kl, kp) = (cfstr("kCGWindowOwnerName"), cfstr("kCGWindowName"), cfstr("kCGWindowLayer"), cfstr("kCGWindowOwnerPID"));
        for i in 0..CFArrayGetCount(list.0) {
            let d = CFArrayGetValueAtIndex(list.0, i);
            let mut layer: i32 = -1;
            let l = CFDictionaryGetValue(d, kl.0);
            if !l.is_null() {
                CFNumberGetValue(l, 3, &mut layer as *mut i32 as *mut c_void);
            }
            if layer != 0 {
                continue;
            }
            let owner = string_of(CFDictionaryGetValue(d, ko.0)).unwrap_or_default();
            let name = string_of(CFDictionaryGetValue(d, kn.0)).unwrap_or_default();
            if owner.is_empty() || ours(&owner) {
                continue;
            }
            let mut pid: i32 = 0;
            let p = CFDictionaryGetValue(d, kp.0);
            if !p.is_null() {
                CFNumberGetValue(p, 3, &mut pid as *mut i32 as *mut c_void);
            }
            out.push(Win { owner, name, pid });
        }
    }
    out
}

pub fn shown_by(pids: &[u32]) -> Vec<(String, String)> {
    windows_list().into_iter().filter(|w| pids.contains(&(w.pid as u32))).map(|w| (if w.name.is_empty() { w.owner } else { w.name }, String::new())).collect()
}

fn desktop() -> ((i32, i32), (i32, i32)) {
    unsafe {
        let mut ids = [0u32; 16];
        let mut n = 0u32;
        CGGetActiveDisplayList(16, ids.as_mut_ptr(), &mut n);
        let (mut l, mut t, mut r, mut b) = (0f64, 0f64, 0f64, 0f64);
        for id in ids.iter().take(n as usize) {
            let rc = CGDisplayBounds(*id);
            l = l.min(rc.o.x);
            t = t.min(rc.o.y);
            r = r.max(rc.o.x + rc.s.w);
            b = b.max(rc.o.y + rc.s.h);
        }
        (((r - l) as i32, (b - t) as i32), (l as i32, t as i32))
    }
}

fn bring(pid: i32, title: &str) {
    let app = Cf(unsafe { AXUIElementCreateApplication(pid) });
    if !title.is_empty() {
        if let Some(w) = windows_of(app.0).into_iter().find(|w| attr_str(w.0, "AXTitle").to_lowercase().contains(title)) {
            act_on(w.0, "AXRaise");
            set_true(w.0, "AXMain");
        }
    }
    set_true(app.0, "AXFrontmost");
    std::thread::sleep(Duration::from_millis(250));
}

pub fn real_foreground() -> isize {
    if ours(&attr_str(front_app().0, "AXTitle")) {
        if let Some(w) = windows_list().into_iter().next() {
            bring(w.pid, "");
        }
    }
    0
}

pub fn observe() -> Result<View, String> {
    if !trusted(false) && !trusted(true) {
        return Err("PC Maxxer needs Accessibility access on this Mac. Open System Settings → Privacy & Security → Accessibility, turn on LocalMaxxer, then try again.".into());
    }
    let app = front_app();
    let app_name = attr_str(app.0, "AXTitle");
    wake(&app, &app_name);
    let win = front_window(&app);
    let title = title_of(&app, &win);
    let window = frame(win.0).unwrap_or([0, 0, 0, 0]);
    let win_area = ((window[2] - window[0]) * (window[3] - window[1])).max(1);
    let mut items: Vec<Item> = Vec::new();
    let mut keep: Vec<usize> = Vec::new();
    let mut roots: Vec<Ref> = Vec::new();
    let sheet = if win.0.is_null() { None } else { children(win.0).into_iter().map(Cf).find(|c| attr_str(c.0, "AXRole") == "AXSheet") };
    let modal = sheet.is_some() || !win.0.is_null() && (attr_str(win.0, "AXRole") == "AXSheet" || attr_str(win.0, "AXSubrole") == "AXSystemDialog" || attr_bool(win.0, "AXModal"));
    let bar = attr(app.0, "AXMenuBar");
    if !bar.0.is_null() && !modal {
        for c in children(bar.0) {
            let name = attr_str(c, "AXTitle");
            if attr_bool(c, "AXSelected") {
                roots.extend(children(c));
            }
            if let (Some(r), false) = (frame(c), name.is_empty() || name == "Apple") {
                items.push(Item { role: "menuitem", name, rect: r, focused: false, password: false, key: keep.len().to_string() });
                keep.push(c as usize);
            } else {
                unsafe { CFRelease(c) };
            }
        }
    }
    for c in children(app.0) {
        if attr_str(c, "AXRole") == "AXMenu" {
            roots.push(c);
        } else {
            unsafe { CFRelease(c) };
        }
    }
    if let Some(top) = sheet.as_ref().or(Some(&win)).filter(|t| !t.0.is_null()) {
        roots.insert(0, unsafe { CFRetain(top.0) });
    }
    let mut seen = 0usize;
    while let Some(el) = roots.pop() {
        seen += 1;
        if seen > 3000 || STOP.load(Ordering::Relaxed) {
            unsafe { CFRelease(el) };
            continue;
        }
        let role = attr_str(el, "AXRole");
        let sub = attr_str(el, "AXSubrole");
        let mut kept = false;
        if let (Some(r), Some(rect)) = (role_of(&role, &sub), frame(el)) {
            let (w, h) = (rect[2] - rect[0], rect[3] - rect[1]);
            if w > 2 && h > 2 {
                let mut name = attr_str(el, "AXTitle");
                if name.is_empty() {
                    name = attr_str(el, "AXDescription");
                }
                if name.is_empty() && matches!(r, "text" | "field" | "cell") {
                    name = attr_str(el, "AXValue").chars().take(80).collect();
                }
                if name.is_empty() {
                    name = attr_str(el, "AXHelp");
                }
                let name = name.replace(['\n', '\r'], " ").trim().to_string();
                let big = w * h * 10 >= win_area;
                let ok = match r {
                    "text" => !name.is_empty() && name.chars().count() <= 80,
                    "image" => !name.is_empty() || big,
                    "pane" | "group" => big,
                    _ => true,
                };
                if ok && items.len() < 400 {
                    items.push(Item { role: r, name, rect, focused: attr_bool(el, "AXFocused"), password: sub == "AXSecureTextField", key: keep.len().to_string() });
                    keep.push(el as usize);
                    kept = true;
                }
            }
        }
        if !matches!(role.as_str(), "AXStaticText" | "AXImage" | "AXButton" | "AXCheckBox" | "AXRadioButton" | "AXTextField" | "AXSearchField") {
            let mut kids = children(el);
            kids.reverse();
            roots.extend(kids);
        }
        if !kept {
            unsafe { CFRelease(el) };
        }
    }
    {
        let mut old = ELEMS.lock().unwrap_or_else(|e| e.into_inner());
        for p in old.drain(..) {
            unsafe { CFRelease(p as Ref) };
        }
        *old = keep;
    }
    let mut windows: Vec<String> = Vec::new();
    for w in windows_list().into_iter().filter(|w| w.owner != app_name) {
        let label = if w.name.is_empty() { w.owner } else { format!("{} - {}", w.name, w.owner) };
        if !windows.contains(&label) && windows.len() < 12 {
            windows.push(label);
        }
    }
    let (screen, origin) = desktop();
    Ok(View { title, items, windows, screen, origin, window, note: String::new() })
}

fn element(it: &Item) -> Option<Ref> {
    let i: usize = it.key.parse().ok()?;
    ELEMS.lock().unwrap_or_else(|e| e.into_inner()).get(i).map(|p| *p as Ref)
}

pub fn press(it: &Item) -> bool {
    if !matches!(it.role, "button" | "menuitem" | "checkbox" | "radio" | "tab" | "link") {
        return false;
    }
    let Some(el) = element(it) else { return false };
    if frame(el) != Some(it.rect) {
        return false;
    }
    let done = act_on(el, "AXPress");
    done == 0 || done == BUSY && it.role == "menuitem"
}

pub fn holding() -> usize {
    super::focused().filter(|i| i.role == "document").and_then(|i| element(&i)).map(|el| attr_str(el, "AXValue").trim().chars().count()).unwrap_or(0)
}

pub fn insert(it: &Item, _text: &str) -> bool {
    if let Some(el) = element(it).filter(|el| frame(*el) == Some(it.rect)) {
        set_true(el, "AXFocused");
    }
    false
}

fn post(ev: Ref) {
    if ev.is_null() {
        return;
    }
    unsafe {
        CGEventSetIntegerValueField(ev, USER_DATA, MAGIC);
        CGEventPost(0, ev);
        CFRelease(ev);
    }
}

fn mouse(kind: u32, x: i32, y: i32, button: u32, clicks: i64) {
    unsafe {
        let ev = CGEventCreateMouseEvent(std::ptr::null(), kind, Point { x: x as f64, y: y as f64 }, button);
        if !ev.is_null() && clicks > 0 {
            CGEventSetIntegerValueField(ev, 1, clicks);
        }
        post(ev);
    }
}

pub fn move_to(x: i32, y: i32) {
    mouse(5, x, y, 0, 0);
}

pub fn click(x: i32, y: i32, button: &str, count: u32) {
    move_to(x, y);
    std::thread::sleep(Duration::from_millis(40));
    let (down, up, b) = match button {
        "right" => (3, 4, 1),
        "middle" => (25, 26, 2),
        _ => (1, 2, 0),
    };
    for i in 1..=count.max(1) {
        mouse(down, x, y, b, i as i64);
        mouse(up, x, y, b, i as i64);
        std::thread::sleep(Duration::from_millis(60));
    }
}

pub fn drag(a: (i32, i32), b: (i32, i32)) {
    move_to(a.0, a.1);
    std::thread::sleep(Duration::from_millis(60));
    mouse(1, a.0, a.1, 0, 1);
    std::thread::sleep(Duration::from_millis(60));
    let steps = ((((b.0 - a.0).pow(2) + (b.1 - a.1).pow(2)) as f32).sqrt() / 12.0).clamp(10.0, 80.0) as i32;
    for s in 1..=steps {
        let k = s as f32 / steps as f32;
        mouse(6, a.0 + ((b.0 - a.0) as f32 * k) as i32, a.1 + ((b.1 - a.1) as f32 * k) as i32, 0, 0);
        std::thread::sleep(Duration::from_millis(10));
    }
    mouse(2, b.0, b.1, 0, 1);
}

pub fn wheel(x: i32, y: i32, amount: i32) {
    move_to(x, y);
    std::thread::sleep(Duration::from_millis(30));
    unsafe { post(CGEventCreateScrollWheelEvent(std::ptr::null(), 1, 1, -amount * 3)) };
}

fn key(code: u16, down: bool, flags: u64) {
    unsafe {
        let ev = CGEventCreateKeyboardEvent(std::ptr::null(), code, down);
        if !ev.is_null() {
            CGEventSetFlags(ev, flags);
        }
        post(ev);
    }
}

pub fn type_text(s: &str) {
    let mut chunk: Vec<u16> = Vec::new();
    let flush = |chunk: &mut Vec<u16>| {
        if chunk.is_empty() {
            return;
        }
        unsafe {
            for down in [true, false] {
                let ev = CGEventCreateKeyboardEvent(std::ptr::null(), 0, down);
                if !ev.is_null() {
                    CGEventSetFlags(ev, 0);
                    CGEventKeyboardSetUnicodeString(ev, chunk.len(), chunk.as_ptr());
                }
                post(ev);
            }
        }
        chunk.clear();
        std::thread::sleep(Duration::from_millis(12));
    };
    for ch in s.chars() {
        if STOP.load(Ordering::Relaxed) {
            return;
        }
        if ch == '\r' {
            continue;
        }
        if ch == '\n' || ch == '\t' {
            flush(&mut chunk);
            let code = if ch == '\n' { 36 } else { 48 };
            key(code, true, 0);
            key(code, false, 0);
            std::thread::sleep(Duration::from_millis(10));
            continue;
        }
        let mut u = [0u16; 2];
        chunk.extend_from_slice(ch.encode_utf16(&mut u));
        if chunk.len() >= 16 {
            flush(&mut chunk);
        }
    }
    flush(&mut chunk);
}

fn adapt_step(step: &str) -> String {
    let parts: Vec<&str> = step.split('+').filter(|p| !p.is_empty()).collect();
    let Some((last, mods)) = parts.split_last() else { return step.to_string() };
    let has = |n: &[&str]| mods.iter().any(|m| n.contains(m));
    let ctrl = has(&["ctrl", "control"]);
    let shift = has(&["shift"]);
    let others = mods.iter().any(|m| !["ctrl", "control", "shift"].contains(m));
    let with = |m: &str, k: &str| if shift { format!("{m}+shift+{k}") } else { format!("{m}+{k}") };
    if others {
        return if step == "alt+tab" { "cmd+tab".into() } else { step.to_string() };
    }
    match (ctrl, *last) {
        (true, "y") => "cmd+shift+z".into(),
        (true, "home") => with("cmd", "up"),
        (true, "end") => with("cmd", "down"),
        (true, "left" | "right" | "backspace") => with("alt", last),
        (true, "enter" | "return" | "plus" | "minus" | "=" | "-") => with("cmd", last),
        (true, k) if k.chars().count() == 1 && k.chars().all(|c| c.is_ascii_alphanumeric()) && !(matches!(k, "h" | "m") && !shift) => with("cmd", k),
        (false, "home") => with("cmd", "left"),
        (false, "end") => with("cmd", "right"),
        (false, "f5") if !shift => "cmd+r".into(),
        _ => step.to_string(),
    }
}

pub fn adapt_keys(spec: &str) -> String {
    if super::in_terminal() {
        return spec.to_string();
    }
    spec.to_lowercase().replace(' ', "").split(',').map(adapt_step).collect::<Vec<_>>().join(", ")
}

pub fn vk_of(name: &str) -> Option<Key> {
    let n = name.trim().to_ascii_lowercase();
    Some(match n.as_str() {
        "cmd" | "command" | "win" | "windows" | "super" | "meta" => 55,
        "shift" => 56,
        "alt" | "option" | "opt" => 58,
        "ctrl" | "control" => 59,
        "enter" | "return" => 36,
        "tab" => 48,
        "space" => 49,
        "backspace" => 51,
        "esc" | "escape" => 53,
        "delete" | "del" => 117,
        "home" => 115,
        "end" => 119,
        "pageup" | "pgup" => 116,
        "pagedown" | "pgdn" => 121,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "f1" => 122,
        "f2" => 120,
        "f3" => 99,
        "f4" => 118,
        "f5" => 96,
        "f6" => 97,
        "f7" => 98,
        "f8" => 100,
        "f9" => 101,
        "f10" => 109,
        "f11" => 103,
        "f12" => 111,
        "plus" | "=" => 24,
        "minus" | "-" => 27,
        _ => {
            let mut cs = n.chars();
            let c = cs.next()?;
            if cs.next().is_some() {
                return None;
            }
            let table = "asdfhgzxcv\0bqweryt123465=97-80]ou[ip\0lj'k;\\,/nm.\0\0`";
            return table.chars().position(|t| t == c && t != '\0').map(|p| p as Key);
        }
    })
}

pub fn chord(keys: &[Key]) {
    let flag = |k: Key| -> u64 {
        match k {
            55 => 0x10_0000,
            56 => 0x2_0000,
            58 => 0x8_0000,
            59 => 0x4_0000,
            _ => 0,
        }
    };
    let mods: Vec<Key> = keys.iter().copied().filter(|k| flag(*k) != 0).collect();
    let main: Vec<Key> = keys.iter().copied().filter(|k| flag(*k) == 0).collect();
    let mut flags = 0u64;
    for m in &mods {
        flags |= flag(*m);
        key(*m as u16, true, flags);
    }
    for k in &main {
        key(*k as u16, true, flags);
        key(*k as u16, false, flags);
    }
    for m in mods.iter().rev() {
        flags &= !flag(*m);
        key(*m as u16, false, flags);
    }
}

pub fn open(target: &str) -> Result<(), String> {
    let t = target.trim();
    let looks_path = t.contains('/') || t.contains(':') || t.contains('.');
    let ok = if looks_path {
        std::process::Command::new("open").arg(t).status().map(|s| s.success()).unwrap_or(false)
    } else {
        let names = match t.to_lowercase().as_str() {
            "notepad" | "text editor" | "editor" => vec!["TextEdit"],
            "calc" | "calculator" => vec!["Calculator"],
            "paint" | "mspaint" | "drawing" => vec!["Preview"],
            "explorer" | "file explorer" | "files" | "finder" => vec!["Finder"],
            "settings" | "system settings" | "control panel" => vec!["System Settings", "System Preferences"],
            "browser" | "edge" | "safari" => vec!["Safari"],
            "chrome" | "google chrome" => vec!["Google Chrome"],
            _ => vec![t],
        };
        names.iter().any(|n| std::process::Command::new("open").arg("-a").arg(n).status().map(|s| s.success()).unwrap_or(false))
    };
    if ok { Ok(()) } else { Err(format!("macOS could not open {t}")) }
}

pub fn focus(title: &str) -> Result<String, String> {
    let want = title.trim().to_lowercase();
    let all = windows_list();
    let named = |w: &Win| {
        let app = Cf(unsafe { AXUIElementCreateApplication(w.pid) });
        windows_of(app.0).iter().map(|x| attr_str(x.0, "AXTitle")).find(|t| t.to_lowercase().contains(&want) || want.contains(&t.to_lowercase()) && t.chars().count() > 3)
    };
    let hit = all.iter().find(|w| w.name.to_lowercase().contains(&want) || w.owner.to_lowercase() == want).map(|w| (w, w.name.clone())).or_else(|| all.iter().find_map(|w| named(w).map(|t| (w, t)))).or_else(|| all.iter().find(|w| w.owner.to_lowercase().contains(&want) || want.contains(&w.owner.to_lowercase())).map(|w| (w, String::new())));
    let (w, name) = hit.filter(|_| !want.is_empty()).ok_or_else(|| format!("no open window matches \"{title}\""))?;
    bring(w.pid, &name.to_lowercase());
    Ok(if name.is_empty() { w.owner.clone() } else { format!("{name} - {}", w.owner) })
}

extern "C" fn tap(_proxy: Ref, kind: u32, ev: Ref, info: *mut c_void) -> Ref {
    unsafe {
        if kind == 0xFFFF_FFFE || kind == 0xFFFF_FFFF {
            let t = if info.is_null() { std::ptr::null() } else { *(info as *const usize) as Ref };
            if !t.is_null() {
                CGEventTapEnable(t, true);
            }
            return ev;
        }
        if kind == 10 && ARMED.load(Ordering::Relaxed) && CGEventGetIntegerValueField(ev, 9) == 53 && CGEventGetIntegerValueField(ev, USER_DATA) != MAGIC {
            STOP.store(true, Ordering::SeqCst);
        }
    }
    ev
}

pub fn close(title: &str) -> Result<(String, bool), String> {
    if !title.is_empty() {
        focus(title)?;
        std::thread::sleep(Duration::from_millis(200));
    }
    let app = front_app();
    let owner = attr_str(app.0, "AXTitle");
    if ours(&owner) {
        return Err("that is LocalMaxxer itself, so it stays open".into());
    }
    let win = front_window(&app);
    let name = title_of(&app, &win);
    if win.0.is_null() {
        return Err(format!("{owner} has no open window to close"));
    }
    let before = windows_of(app.0).len();
    let button = attr(win.0, "AXCloseButton");
    if button.0.is_null() || act_on(button.0, "AXPress") != 0 {
        let keys: Vec<Key> = ["cmd", "w"].iter().filter_map(|k| vk_of(k)).collect();
        chord(&keys);
    }
    for _ in 0..12 {
        std::thread::sleep(Duration::from_millis(100));
        if windows_of(app.0).len() < before {
            return Ok((name, true));
        }
    }
    Ok((name, false))
}

pub fn start_hook() {
    std::thread::spawn(|| unsafe {
        let slot = Box::into_raw(Box::new(0usize));
        let t = loop {
            let t = CGEventTapCreate(1, 0, 1, 1 << 10, tap, slot as *mut c_void);
            if !t.is_null() {
                break t;
            }
            std::thread::sleep(Duration::from_secs(2));
        };
        *slot = t as usize;
        let src = CFMachPortCreateRunLoopSource(std::ptr::null(), t, 0);
        CFRunLoopAddSource(CFRunLoopGetCurrent(), src, kCFRunLoopCommonModes);
        CGEventTapEnable(t, true);
        CFRunLoopRun();
    });
}

pub fn post_hook(on: bool) {
    ARMED.store(on, Ordering::SeqCst);
}

pub fn ai_cursor(_: bool) {}
