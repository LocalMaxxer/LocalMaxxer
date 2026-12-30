use crate::gpu::{self, Gpu, GpuWeight, Push};
use crate::image::{ew, grid, mm, norm, Buf, GT};
use crate::video::Slot;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

pub const FIRST: u32 = 1 << 30;
static NINE: AtomicBool = AtomicBool::new(false);
const ROOM: u32 = 14;
const OPEN: char = '\u{E000}';
const SHUT: char = '\u{E001}';
const PIECE: usize = 1024;
const KEPT: usize = 6;

pub struct Sight {
    pub gw: usize,
    pub gh: usize,
    pub dim: usize,
    pub emb: Vec<f32>,
}

#[derive(Clone)]
struct Shot {
    file: PathBuf,
    w: usize,
    h: usize,
    sight: Option<Arc<Sight>>,
    used: u64,
}

#[derive(Default)]
struct Album {
    shots: HashMap<u32, Shot>,
    clock: u64,
}

fn album() -> &'static Mutex<Album> {
    static A: OnceLock<Mutex<Album>> = OnceLock::new();
    A.get_or_init(|| Mutex::new(Album::default()))
}

struct Eye {
    file: PathBuf,
    card: Option<usize>,
    pad: u32,
    sure: bool,
}

static FORM: Mutex<Option<crate::sight::Form>> = Mutex::new(None);

fn eye() -> &'static Mutex<Option<Eye>> {
    static E: OnceLock<Mutex<Option<Eye>>> = OnceLock::new();
    E.get_or_init(|| Mutex::new(None))
}

pub fn find(model: &Path) -> Option<PathBuf> {
    if let Some(p) = std::env::var_os("LMX_EYES").map(PathBuf::from).filter(|p| p.is_file()) {
        return Some(p);
    }
    let near = [model.parent(), model.parent().and_then(|p| p.parent())];
    let name = near[1].and_then(|p| p.file_name()).map(|n| n.to_string_lossy().trim_end_matches("-uncensored").to_string()).unwrap_or_default();
    let home = near[1].and_then(|p| p.parent()).filter(|_| !name.is_empty()).map(|m| m.join(&name).join("eyes"));
    let dirs: Vec<PathBuf> = near.iter().flatten().flat_map(|d| [d.to_path_buf(), d.join("eyes")]).chain(home).collect();
    dirs.iter().flat_map(|d| std::fs::read_dir(d).into_iter().flatten().flatten()).map(|e| e.path()).find(|p| {
        let n = p.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
        n.contains("mmproj") && n.ends_with(".gguf")
    })
}

fn cells(w: usize, h: usize) -> (usize, usize) {
    if let Some(f) = FORM.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|f| !crate::sight::known(&f.kind)) {
        return f.cells(w, h);
    }
    if !NINE.load(Ordering::Relaxed) {
        return (w / 32, h / 32);
    }
    let words = (w * h) as f64 / 2304.0;
    let f = ((words * 1.2).clamp(280.0, 1120.0) / words).sqrt() / 48.0;
    let (gw, gh) = (((w as f64 * f) as usize).max(1), ((h as f64 * f) as usize).max(1));
    (gw.min(1120 / gh.min(1120)).max(1), gh.min(1120))
}

struct Roomy {
    _card: Gpu,
    index: usize,
    size: u64,
}
unsafe impl Send for Roomy {}
static ROOMY: Mutex<Option<Roomy>> = Mutex::new(None);

pub fn reserve(card: Option<usize>, size: u64) {
    let mut r = ROOMY.lock().unwrap_or_else(|e| e.into_inner());
    *r = None;
    if let Some(mut g) = card.filter(|_| size > 0).and_then(|gi| Gpu::plain(gi, false).ok()) {
        g.hold(size);
        *r = Some(Roomy { _card: g, index: card.unwrap_or(0), size });
    }
}

fn note(file: &Path) -> PathBuf {
    file.with_extension("look")
}

pub fn open(file: Option<PathBuf>, card: Option<usize>, pad: Option<u32>) -> bool {
    let read = file.and_then(|file| match GT::open(&file).and_then(|t| crate::sight::Form::read(t.head()).map(|f| (t, f))) {
        Ok((t, f)) => Some((file, t, f)),
        Err(e) => {
            crate::ipc::log("info", format!("no vision: {e}"));
            None
        }
    });
    let mut form = read.as_ref().map(|r| r.2.clone());
    let e = read.map(|(file, t, f)| {
        NINE.store(t.info("v.std_bias").is_ok() || t.info("v.blk.0.attn_post_norm.weight").is_ok(), Ordering::Relaxed);
        let way = std::fs::read_to_string(note(&file)).ok();
        let found = way.as_ref().and_then(|w| f.others().into_iter().find(|o| o.way() == w.trim()));
        let sure = found.is_some() || crate::sight::known(&f.kind) && std::env::var("LMX_SEE").is_err();
        form = Some(found.unwrap_or(f));
        Eye { file, card, pad: pad.unwrap_or(0), sure }
    });
    *FORM.lock().unwrap_or_else(|e| e.into_inner()) = form;
    album().lock().unwrap_or_else(|e| e.into_inner()).shots.values_mut().for_each(|s| s.sight = None);
    lay(&[]);
    let sees = e.is_some();
    *eye().lock().unwrap_or_else(|e| e.into_inner()) = e;
    sees
}

pub fn unsure() -> Vec<crate::sight::Form> {
    let open = eye().lock().unwrap_or_else(|e| e.into_inner()).as_ref().is_some_and(|e| !e.sure);
    FORM.lock().unwrap_or_else(|e| e.into_inner()).as_ref().filter(|_| open).map(|f| f.others()).unwrap_or_default()
}

pub fn wear(form: &crate::sight::Form, sure: bool, keep: bool) {
    *FORM.lock().unwrap_or_else(|e| e.into_inner()) = Some(form.clone());
    album().lock().unwrap_or_else(|e| e.into_inner()).shots.values_mut().for_each(|s| s.sight = None);
    if let Some(e) = eye().lock().unwrap_or_else(|e| e.into_inner()).as_mut().filter(|_| sure) {
        e.sure = true;
        if keep {
            let _ = std::fs::write(note(&e.file), form.way());
        }
    }
}

pub fn pad() -> u32 {
    eye().lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|e| e.pad).unwrap_or(0)
}

pub fn fresh(ids: &[u32]) -> bool {
    let a = album().lock().unwrap_or_else(|e| e.into_inner());
    ids.iter().filter(|i| **i >= FIRST).any(|i| a.shots.get(&((i - FIRST) >> ROOM)).is_some_and(|s| s.sight.is_none()))
}

pub fn look(ids: &[u32]) -> Result<(), String> {
    if !ids.iter().any(|i| *i >= FIRST) {
        return Ok(());
    }
    let Some((file, card)) = eye().lock().unwrap_or_else(|e| e.into_inner()).as_ref().map(|e| (e.file.clone(), e.card)) else { return Err("this model cannot see pictures".into()) };
    ready(ids, &file, card)
}

pub fn add(file: &Path, w: usize, h: usize) -> Result<String, String> {
    if w == 0 || h == 0 || w % 32 != 0 || h % 32 != 0 || w * h / 1024 >= 1 << ROOM {
        return Err(format!("a picture of {w} x {h} has the wrong size"));
    }
    let data = std::fs::read(file).map_err(|e| format!("{}: {e}", file.display()))?;
    if data.len() != w * h * 3 {
        return Err("the picture data is not complete".into());
    }
    let sum = data.iter().fold(0xcbf2_9ce4_8422_2325u64 ^ (w as u64) << 20 ^ h as u64, |s, b| (s ^ *b as u64).wrapping_mul(0x0100_0000_01b3));
    let key = ((sum ^ sum >> 32) as u32) & ((1 << (30 - ROOM)) - 1);
    let mut a = album().lock().unwrap_or_else(|e| e.into_inner());
    a.shots.entry(key).or_insert(Shot { file: file.to_path_buf(), w, h, sight: None, used: 0 }).file = file.to_path_buf();
    Ok(format!("{OPEN}{key}{SHUT}"))
}

pub fn grid_of(id: u32) -> Option<(usize, usize, usize)> {
    if id < FIRST {
        return None;
    }
    let a = album().lock().unwrap_or_else(|e| e.into_inner());
    let s = a.shots.get(&((id - FIRST) >> ROOM))?;
    let (gw, gh) = cells(s.w, s.h);
    Some(((id & ((1 << ROOM) - 1)) as usize, gw, gh))
}

pub fn marked(text: &str) -> bool {
    text.contains(OPEN)
}

pub fn plain(text: &str) -> String {
    if !marked(text) {
        return text.to_string();
    }
    cut(text).iter().filter_map(|b| if let Bit::Text(t) = b { Some(*t) } else { None }).collect()
}

pub enum Bit<'a> {
    Text(&'a str),
    Shot(u32),
}

pub fn cut(text: &str) -> Vec<Bit<'_>> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(i) = rest.find(OPEN) {
        let inner = &rest[i + OPEN.len_utf8()..];
        let Some((key, end)) = inner.find(SHUT).and_then(|e| inner[..e].parse::<u32>().ok().filter(|k| *k < 1 << (30 - ROOM)).map(|k| (k, e))) else { break };
        if i > 0 {
            out.push(Bit::Text(&rest[..i]));
        }
        out.push(Bit::Shot(FIRST + (key << ROOM)));
        rest = &inner[end + SHUT.len_utf8()..];
    }
    if !rest.is_empty() {
        out.push(Bit::Text(rest));
    }
    out
}

pub fn splice(ids: &[u32], before: Option<u32>, row: Option<u32>, after: Option<u32>) -> Vec<u32> {
    let mut out = Vec::with_capacity(ids.len());
    for id in ids {
        let Some((_, gw, gh)) = grid_of(*id) else {
            if *id < FIRST {
                out.push(*id);
            }
            continue;
        };
        out.extend(before);
        for y in 0..gh {
            out.extend(row.filter(|_| y > 0));
            out.extend((0..gw).map(|x| id + (y * gw + x) as u32));
        }
        out.extend(after);
    }
    out
}

fn ready(ids: &[u32], file: &Path, card: Option<usize>) -> Result<(), String> {
    let mut keys: Vec<u32> = ids.iter().filter(|i| **i >= FIRST).map(|i| (i - FIRST) >> ROOM).collect();
    keys.dedup();
    for k in keys {
        let shot = {
            let mut a = album().lock().unwrap_or_else(|e| e.into_inner());
            a.clock += 1;
            let now = a.clock;
            let Some(s) = a.shots.get_mut(&k) else { return Err("a picture of this chat is missing".into()) };
            s.used = now;
            s.clone()
        };
        if shot.sight.is_some() {
            continue;
        }
        let t = Instant::now();
        let rgb = std::fs::read(&shot.file).map_err(|e| format!("{}: {e}", shot.file.display()))?;
        let kept = ROOMY.lock().unwrap_or_else(|e| e.into_inner()).take().map(|r| (r.index, r.size));
        let seen = see(file, card, &rgb, shot.w, shot.h);
        if let Some((gi, size)) = kept {
            reserve(Some(gi), size);
        }
        let sight = Arc::new(seen?);
        crate::ipc::log("info", format!("looked at a picture of {} x {} in {:.2} s, {} words", shot.w, shot.h, t.elapsed().as_secs_f64(), sight.gw * sight.gh));
        let mut a = album().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(s) = a.shots.get_mut(&k) {
            s.sight = Some(sight);
        }
        let mut full: Vec<(u64, u32)> = a.shots.iter().filter(|(_, s)| s.sight.is_some()).map(|(k, s)| (s.used, *k)).collect();
        full.sort();
        for (_, old) in full.iter().rev().skip(KEPT) {
            if let Some(s) = a.shots.get_mut(old) {
                s.sight = None;
            }
        }
    }
    Ok(())
}

#[derive(Clone, Copy, Debug)]
pub struct Span {
    at: usize,
    gw: usize,
    gh: usize,
}

pub fn spans(ids: &[u32]) -> Vec<Span> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < ids.len() {
        match grid_of(ids[i]) {
            Some((k, gw, gh)) if gw * gh > k => {
                out.push(Span { at: i - k.min(i), gw, gh });
                i += gw * gh - k;
            }
            _ => i += 1,
        }
    }
    out
}

pub fn place(spans: &[Span], k: usize) -> [i64; 3] {
    let mut shift = 0i64;
    for s in spans {
        if k < s.at {
            break;
        }
        let n = s.gw * s.gh;
        if k < s.at + n {
            let base = s.at as i64 + shift;
            let i = k - s.at;
            return [base, base + (i / s.gw) as i64, base + (i % s.gw) as i64];
        }
        shift += s.gw.max(s.gh) as i64 - n as i64;
    }
    [k as i64 + shift; 3]
}

static LAID: Mutex<Vec<Span>> = Mutex::new(Vec::new());
static ANY: AtomicBool = AtomicBool::new(false);

pub fn lay(ids: &[u32]) {
    let found = spans(ids);
    ANY.store(!found.is_empty(), Ordering::Relaxed);
    *LAID.lock().unwrap_or_else(|e| e.into_inner()) = found;
}

pub fn at(pos: usize) -> [f64; 3] {
    if !ANY.load(Ordering::Relaxed) {
        return [pos as f64; 3];
    }
    place(&LAID.lock().unwrap_or_else(|e| e.into_inner()), pos).map(|p| p as f64)
}

pub fn word(id: u32) -> Option<Vec<f32>> {
    let s = sight(id)?;
    let k = ((id - FIRST) & ((1 << ROOM) - 1)) as usize;
    Some(s.emb.get(k * s.dim..(k + 1) * s.dim)?.to_vec())
}

pub fn sight(id: u32) -> Option<Arc<Sight>> {
    album().lock().unwrap_or_else(|e| e.into_inner()).shots.get(&(id.checked_sub(FIRST)? >> ROOM))?.sight.clone()
}

pub(crate) fn split8(rows: usize, cols: usize, rb: usize, data: &[u8]) -> (Vec<u8>, Vec<u8>) {
    let nb = cols / 32;
    let (mut qs, mut sc) = (vec![0u8; rows * cols], vec![0u8; rows * nb * 4]);
    for r in 0..rows {
        for b in 0..nb {
            let blk = &data[r * rb + b * 34..r * rb + b * 34 + 34];
            sc[(r * nb + b) * 4..(r * nb + b) * 4 + 4].copy_from_slice(&crate::quant::f16_to_f32(u16::from_le_bytes([blk[0], blk[1]])).to_le_bytes());
            qs[r * cols + b * 32..r * cols + b * 32 + 32].copy_from_slice(&blk[2..34]);
        }
    }
    (qs, sc)
}

fn load(t: &GT, g: &mut Gpu, slot: &mut Slot, name: &str) -> Result<GpuWeight, String> {
    let ti = t.info(name)?;
    let (rows, cols, rb) = GT::shape(ti);
    let data = t.data(ti);
    match ti.ggml_type {
        0 | 30 => slot.data(g, ti.ggml_type, rows, cols, rb, data),
        8 if cols % 32 == 0 => {
            let (q, c) = split8(rows, cols, rb, data);
            slot.q8(g, rows, cols, &q, &c)
        }
        _ => {
            let f = t.f32s(name)?;
            slot.data(g, 0, rows, cols, cols * 4, crate::image::as_bytes(&f))
        }
    }
}

fn weight(t: &GT, parts: &[&str]) -> u64 {
    parts.iter().filter_map(|n| t.info(n).ok()).map(|i| {
        let (rows, cols, _) = GT::shape(i);
        let all = (rows * cols) as u64;
        match i.ggml_type {
            8 if cols % 32 == 0 => all * 9 / 8 + 4096,
            30 => all * 2 + 4096,
            _ => all * 4 + 4096,
        }
    }).sum()
}

fn number(t: &GT, key: &str) -> Option<usize> {
    t.number(&format!("clip.vision.{key}"))
}

fn scaled(rgb: &[u8], w: usize, h: usize, tw: usize, th: usize) -> Vec<u8> {
    let mut out = vec![0u8; tw * th * 3];
    let along = |i: usize, from: usize, to: usize| {
        let p = ((i as f32 + 0.5) * from as f32 / to as f32 - 0.5).clamp(0.0, (from - 1) as f32);
        let a = p as usize;
        (a, (a + 1).min(from - 1), p - a as f32)
    };
    for y in 0..th {
        let (y0, y1, fy) = along(y, h, th);
        for x in 0..tw {
            let (x0, x1, fx) = along(x, w, tw);
            for c in 0..3 {
                let at = |y: usize, x: usize| rgb[(y * w + x) * 3 + c] as f32;
                let v = (at(y0, x0) * (1.0 - fx) + at(y0, x1) * fx) * (1.0 - fy) + (at(y1, x0) * (1.0 - fx) + at(y1, x1) * fx) * fy;
                out[(y * tw + x) * 3 + c] = v.round() as u8;
            }
        }
    }
    out
}

fn sizes(t: &GT) -> Result<(usize, usize, usize, usize, usize), String> {
    let layers = number(t, "block_count").ok_or("this vision file has no layers")?;
    let dim = number(t, "embedding_length").ok_or("this vision file has no width")?;
    let ff = number(t, "feed_forward_length").ok_or("this vision file has no inner width")?;
    let heads = number(t, "attention.head_count").ok_or("this vision file has no heads")?;
    Ok((layers, dim, ff, heads, number(t, "patch_size").unwrap_or(16)))
}

pub(crate) fn look_of(hd: usize) -> Result<(&'static str, &'static [u8]), String> {
    Ok(match hd {
        48 => ("ix_see48", gpu::IX_SEE48),
        64 => ("ix_see64", gpu::IX_SEE64),
        80 => ("ix_see80", gpu::IX_SEE80),
        72 => ("ix_see72", gpu::IX_SEE72),
        96 => ("ix_see96", gpu::IX_SEE96),
        128 => ("ix_see128", gpu::IX_SEE128),
        _ => return Err(format!("this vision file has heads of {hd}, which is new to LocalMaxxer")),
    })
}

pub fn see(file: &Path, card: Option<usize>, rgb: &[u8], w: usize, h: usize) -> Result<Sight, String> {
    let t = GT::open(file)?;
    let form = match FORM.lock().unwrap_or_else(|e| e.into_inner()).clone() {
        Some(f) => f,
        None => crate::sight::Form::read(t.head())?,
    };
    let same = std::env::var("LMX_SEE").is_ok();
    let Some(gi) = card.filter(|_| crate::sight::known(&form.kind) && !same) else {
        let grid = if crate::sight::known(&form.kind) { cells(w, h) } else { form.cells(w, h) };
        return crate::sight::see(&t, &form, card, rgb, w, h, grid);
    };
    special(&t, gi, rgb, w, h).or_else(|e| {
        crate::ipc::log("info", format!("the picture is read on the processor: {e}"));
        crate::sight::see(&t, &form, None, rgb, w, h, cells(w, h))
    })
}

fn special(t: &GT, gi: usize, rgb: &[u8], w: usize, h: usize) -> Result<Sight, String> {
    if t.info("mm.patch_merger.weight").is_ok() {
        return see_rows(t, gi, rgb, w, h);
    }
    if t.info("v.pre_ln.bias").is_ok() && t.info("v.blk.0.attn_q.bias").is_ok() && t.info("mm.1.weight").is_ok() {
        return see_wide(t, gi, rgb, w, h);
    }
    if t.info("v.blk.0.attn_post_norm.weight").is_ok() {
        return see_nine(t, gi, rgb, w, h);
    }
    if t.info("v.position_embd.weight").is_err() || t.info("v.blk.0.attn_qkv.weight").is_err() {
        return Err("LocalMaxxer cannot read the vision file of this model yet".into());
    }
    let layers = number(t, "block_count").ok_or("this vision file has no layers")?;
    let dim = number(t, "embedding_length").ok_or("this vision file has no width")?;
    let ff = number(t, "feed_forward_length").ok_or("this vision file has no inner width")?;
    let heads = number(t, "attention.head_count").ok_or("this vision file has no heads")?;
    let patch = number(t, "patch_size").unwrap_or(16);
    let (hd, cell) = (dim / heads, 3 * patch * patch);
    let (pw, ph) = (w / patch, h / patch);
    let n = pw * ph;
    let mut px = vec![0f32; n * cell];
    let mut spot = Vec::with_capacity(n);
    for by in 0..ph / 2 {
        for bx in 0..pw / 2 {
            for (y, x) in [(0, 0), (0, 1), (1, 0), (1, 1)] {
                let (py, pxx) = (2 * by + y, 2 * bx + x);
                let to = &mut px[spot.len() * cell..(spot.len() + 1) * cell];
                for r in 0..patch {
                    for c in 0..patch {
                        let at = ((py * patch + r) * w + pxx * patch + c) * 3;
                        for ch in 0..3 {
                            to[ch * patch * patch + r * patch + c] = rgb[at + ch] as f32 / 127.5 - 1.0;
                        }
                    }
                }
                spot.push((py, pxx));
            }
        }
    }
    let grid_side = 48usize;
    let table = t.f32s("v.position_embd.weight")?;
    let mut place = vec![0f32; n * dim];
    let along = |i: usize, all: usize| -> (usize, usize, f32) {
        let f = if all > 1 { i as f32 * (grid_side - 1) as f32 / (all - 1) as f32 } else { 0.0 };
        let a = f.floor() as usize;
        (a, (a + 1).min(grid_side - 1), f - a as f32)
    };
    for (k, (py, pxx)) in spot.iter().enumerate() {
        let (y0, y1, fy) = along(*py, ph);
        let (x0, x1, fx) = along(*pxx, pw);
        for (y, x, s) in [(y0, x0, (1.0 - fy) * (1.0 - fx)), (y0, x1, (1.0 - fy) * fx), (y1, x0, fy * (1.0 - fx)), (y1, x1, fy * fx)] {
            let from = &table[(y * grid_side + x) * dim..(y * grid_side + x + 1) * dim];
            place[k * dim..(k + 1) * dim].iter_mut().zip(from).for_each(|(a, b)| *a += b * s);
        }
    }
    let quarter = hd / 4;
    let mut turns = Vec::with_capacity(n * hd);
    for (py, pxx) in &spot {
        for p in [*py, *pxx] {
            for i in 0..quarter {
                let a = p as f64 * 10000f64.powf(-2.0 * i as f64 / (hd / 2) as f64);
                turns.push(a.cos() as f32);
                turns.push(a.sin() as f32);
            }
        }
    }
    let watch = std::env::var("LMX_PROF").is_ok();
    let t0 = Instant::now();
    let mut g = Gpu::plain(gi, false)?;
    let look = look_of(hd)?;
    g.add_pipelines(&[("mm", gpu::MM), ("ix_norm", gpu::IX_NORM), ("ix_rope", gpu::IX_ROPE), ("ix_ew", gpu::IX_EW), look])?;
    let opened = t0.elapsed().as_secs_f64();
    let (mut fetch, mut attend, mut rest) = (0f64, 0f64, 0f64);
    let wide = 3 * dim;
    let (x, y, o) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?);
    let qkv = Buf::new(&mut g, n * wide)?;
    let up = Buf::new(&mut g, PIECE * ff.max(4 * dim))?;
    let cs = Buf::new(&mut g, n * hd)?;
    cs.put(&mut g, &turns)?;
    let big = (dim * wide + dim * dim + dim * ff) * 5 / 4 + (dim * ff * 4) + 8 * 4 * (wide + ff + 4 * dim);
    let big = big.max(2 * (16 * dim * dim) * 5 / 4 + 64 * dim);
    let real = weight(t, &["v.blk.0.attn_qkv.weight", "v.blk.0.attn_out.weight", "v.blk.0.ffn_up.weight", "v.blk.0.ffn_down.weight"]).max(weight(t, &["mm.0.weight", "mm.2.weight"]));
    let mut slot = Slot::new(&mut g, (big as u64).max(real) + (4 << 20))?;
    let with = |g: &mut Gpu, w: &GpuWeight, bias: u64, from: u64, to: u64, n: usize, cols: usize| {
        mm(g, w, from, to, n, cols);
        g.barrier();
        ew(g, 4, to, 0, bias, n * w.rows, w.rows, 1.0);
    };
    let less = |v: Vec<f32>| -> Vec<f32> { v.into_iter().map(|a| a - 1.0).collect() };
    {
        let (a, b) = (t.f32s("v.patch_embd.weight")?, t.f32s("v.patch_embd.weight.1")?);
        let both: Vec<f32> = a.iter().zip(&b).map(|(a, b)| a + b).collect();
        let first = slot.data(&mut g, 0, dim, cell, cell * 4, crate::image::as_bytes(&both))?;
        let bias = slot.floats(&mut g, &t.f32s("v.patch_embd.bias")?)?;
        let input = Buf::new(&mut g, n * cell)?;
        input.put(&mut g, &px)?;
        o.put(&mut g, &place)?;
        with(&mut g, &first, bias, input.a, x.a, n, cell);
        ew(&mut g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
    }
    let per = (heads * 60_000_000 / (n * n).max(1)).clamp(1, heads);
    for i in 0..layers {
        let mut clock = Instant::now();
        slot.reset();
        let name = |k: &str| format!("v.blk.{i}.{k}");
        let (a, out, rise, fall) = (load(t, &mut g, &mut slot, &name("attn_qkv.weight"))?, load(t, &mut g, &mut slot, &name("attn_out.weight"))?, load(t, &mut g, &mut slot, &name("ffn_up.weight"))?, load(t, &mut g, &mut slot, &name("ffn_down.weight"))?);
        let mut v = HashMap::new();
        for k in ["attn_qkv.bias", "attn_out.bias", "ffn_up.bias", "ffn_down.bias", "ln1.bias", "ln2.bias"] {
            v.insert(k, slot.floats(&mut g, &t.f32s(&name(k))?)?);
        }
        let (n1, n2) = (slot.floats(&mut g, &less(t.f32s(&name("ln1.weight"))?))?, slot.floats(&mut g, &less(t.f32s(&name("ln2.weight"))?))?);
        if watch {
            g.submit_wait()?;
            fetch += clock.elapsed().as_secs_f64();
            clock = Instant::now();
        }
        norm(&mut g, x.a, y.a, None, Some(n1), n, dim, dim, dim, 2, false, 1e-6);
        ew(&mut g, 4, y.a, 0, v["ln1.bias"], n * dim, dim, 1.0);
        with(&mut g, &a, v["attn_qkv.bias"], y.a, qkv.a, n, dim);
        for part in 0..2 {
            let push = Push::new().addr(qkv.at(part * dim)).addr(cs.a).u32(n as u32).u32(heads as u32).u32(wide as u32).u32((hd / 2) as u32).u32(1);
            let (gx, gy) = grid(n * heads * (hd / 2), 256);
            g.dispatch2("ix_rope", &push, gx, gy);
        }
        g.barrier();
        if watch {
            g.submit_wait()?;
            rest += clock.elapsed().as_secs_f64();
            clock = Instant::now();
        }
        for h in (0..heads).step_by(per) {
            let push = Push::new().addr(qkv.at(h * hd)).addr(qkv.at(dim + h * hd)).addr(qkv.at(2 * dim + h * hd)).addr(o.at(h * hd)).u32(n as u32).u32((wide / 4) as u32).u32((dim / 4) as u32).u32(heads as u32).f32(1.0 / (hd as f32).sqrt());
            g.dispatch2(look.0, &push, n.div_ceil(64) as u32, per.min(heads - h) as u32);
            g.barrier();
            if per < heads {
                g.submit_wait()?;
            }
        }
        if watch {
            g.submit_wait()?;
            attend += clock.elapsed().as_secs_f64();
            clock = Instant::now();
        }
        with(&mut g, &out, v["attn_out.bias"], o.a, y.a, n, dim);
        ew(&mut g, 2, x.a, y.a, 0, n * dim, dim, 1.0);
        norm(&mut g, x.a, y.a, None, Some(n2), n, dim, dim, dim, 2, false, 1e-6);
        ew(&mut g, 4, y.a, 0, v["ln2.bias"], n * dim, dim, 1.0);
        for c in (0..n).step_by(PIECE) {
            let many = (n - c).min(PIECE);
            with(&mut g, &rise, v["ffn_up.bias"], y.at(c * dim), up.a, many, dim);
            ew(&mut g, 3, up.a, 0, 0, many * ff, ff, 1.0);
            with(&mut g, &fall, v["ffn_down.bias"], up.a, o.at(c * dim), many, ff);
        }
        ew(&mut g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
        rest += clock.elapsed().as_secs_f64();
    }
    if watch {
        eprintln!("eyes: open {opened:.2} s, weights {fetch:.2} s, attention {attend:.2} s, matrices {rest:.2} s, all {:.2} s, {} MB on the card", t0.elapsed().as_secs_f64(), g.vram_used >> 20);
    }
    slot.reset();
    let four = 4 * dim;
    let (last, lastb) = (slot.floats(&mut g, &less(t.f32s("v.post_ln.weight")?))?, slot.floats(&mut g, &t.f32s("v.post_ln.bias")?)?);
    let (a, b) = (load(t, &mut g, &mut slot, "mm.0.weight")?, load(t, &mut g, &mut slot, "mm.2.weight")?);
    let (ab, bb) = (slot.floats(&mut g, &t.f32s("mm.0.bias")?)?, slot.floats(&mut g, &t.f32s("mm.2.bias")?)?);
    let words = n / 4;
    let done = Buf::new(&mut g, words * b.rows)?;
    norm(&mut g, x.a, y.a, None, Some(last), n, dim, dim, dim, 2, false, 1e-6);
    ew(&mut g, 4, y.a, 0, lastb, n * dim, dim, 1.0);
    with(&mut g, &a, ab, y.a, o.a, words, four);
    ew(&mut g, 3, o.a, 0, 0, words * four, four, 1.0);
    with(&mut g, &b, bb, o.a, done.a, words, four);
    g.submit_wait()?;
    let emb = g.download_f32(done.b, 0, words * b.rows)?;
    if emb.iter().any(|v| !v.is_finite()) {
        return Err("the picture could not be read on this graphics card".into());
    }
    Ok(Sight { gw: pw / 2, gh: ph / 2, dim: b.rows, emb })
}

fn see_rows(t: &GT, gi: usize, rgb: &[u8], w: usize, h: usize) -> Result<Sight, String> {
    let (layers, dim, ff, heads, patch) = sizes(t)?;
    let (gw, gh, unit, hd, cell) = (w / 32, h / 32, 2 * patch, dim / heads, 3 * patch * patch);
    let fitted = scaled(rgb, w, h, gw * unit, gh * unit);
    let (w, n) = (gw * unit, gw * gh * 4);
    let (mean, spread) = ([0.481_454_67f32, 0.457_827_5, 0.408_210_73], [0.268_629_55f32, 0.261_302_6, 0.275_777_1]);
    let mut px = vec![0f32; n * cell];
    let mut turns = Vec::with_capacity(n * hd);
    let pairs = hd / 4;
    let base = 10000f64;
    for k in 0..n {
        let (by, bx) = (k / 4 / gw, k / 4 % gw);
        let (py, pxx) = (2 * by + k % 4 / 2, 2 * bx + k % 2);
        let to = &mut px[k * cell..(k + 1) * cell];
        for r in 0..patch {
            for c in 0..patch {
                let at = ((py * patch + r) * w + pxx * patch + c) * 3;
                for ch in 0..3 {
                    to[ch * patch * patch + r * patch + c] = (fitted[at + ch] as f32 / 255.0 - mean[ch]) / spread[ch];
                }
            }
        }
        for (p, shift) in [(py, 0.0), (pxx, 1.0)] {
            for i in 0..pairs {
                let a = p as f64 * base.powf(-(4.0 * i as f64 + 2.0 * shift) / hd as f64);
                turns.push(a.cos() as f32);
                turns.push(a.sin() as f32);
            }
        }
    }
    let watch = std::env::var("LMX_PROF").is_ok();
    let t0 = Instant::now();
    let mut g = Gpu::plain(gi, false)?;
    let look = look_of(hd)?;
    g.add_pipelines(&[("mm", gpu::MM), ("ix_norm", gpu::IX_NORM), ("ix_rope", gpu::IX_ROPE), ("ix_ew", gpu::IX_EW), look])?;
    let (x, y, o) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?);
    let (q, k, v) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?);
    let (up, gate) = (Buf::new(&mut g, PIECE * ff)?, Buf::new(&mut g, PIECE * ff)?);
    let cs = Buf::new(&mut g, n * hd)?;
    cs.put(&mut g, &turns)?;
    let four = 4 * dim;
    let names = ["attn_q", "attn_k", "attn_v", "attn_out", "ffn_gate", "ffn_up", "ffn_down"].map(|n| format!("v.blk.0.{n}.weight"));
    let most = weight(t, &names.each_ref().map(|n| n.as_str())).max((4 * four * dim) as u64).max(weight(t, &["mm.1.weight", "mm.2.weight"]));
    let mut slot = Slot::new(&mut g, most + (8 << 20))?;
    {
        let first = slot.data(&mut g, 0, dim, cell, cell * 4, crate::image::as_bytes(&t.f32s("v.patch_embd.weight")?))?;
        let pre = slot.floats(&mut g, &t.f32s("v.pre_ln.weight")?)?;
        let input = Buf::new(&mut g, n * cell)?;
        input.put(&mut g, &px)?;
        mm(&mut g, &first, input.a, y.a, n, cell);
        g.barrier();
        norm(&mut g, y.a, x.a, Some(pre), None, n, dim, dim, dim, 0, false, 1e-5);
        g.submit_wait()?;
    }
    let per = (heads * 60_000_000 / (n * n).max(1)).clamp(1, heads);
    for i in 0..layers {
        slot.reset();
        let name = |k: &str| format!("v.blk.{i}.{k}.weight");
        let mut w = Vec::new();
        for part in ["attn_q", "attn_k", "attn_v", "attn_out", "ffn_gate", "ffn_up", "ffn_down"] {
            w.push(load(t, &mut g, &mut slot, &name(part))?);
        }
        let (n1, n2) = (slot.floats(&mut g, &t.f32s(&name("ln1"))?)?, slot.floats(&mut g, &t.f32s(&name("ln2"))?)?);
        norm(&mut g, x.a, y.a, Some(n1), None, n, dim, dim, dim, 0, false, 1e-5);
        for (w, to) in w.iter().zip([&q, &k, &v]) {
            mm(&mut g, w, y.a, to.a, n, dim);
        }
        g.barrier();
        for part in [&q, &k] {
            let push = Push::new().addr(part.a).addr(cs.a).u32(n as u32).u32(heads as u32).u32(dim as u32).u32((hd / 2) as u32).u32(0);
            let (gx, gy) = grid(n * heads * (hd / 2), 256);
            g.dispatch2("ix_rope", &push, gx, gy);
        }
        g.barrier();
        g.submit_wait()?;
        for h in (0..heads).step_by(per) {
            let push = Push::new().addr(q.at(h * hd)).addr(k.at(h * hd)).addr(v.at(h * hd)).addr(o.at(h * hd)).u32(n as u32).u32((dim / 4) as u32).u32((dim / 4) as u32).u32(heads as u32).f32(1.0 / (hd as f32).sqrt());
            g.dispatch2(look.0, &push, n.div_ceil(64) as u32, per.min(heads - h) as u32);
            g.barrier();
            g.submit_wait()?;
        }
        mm(&mut g, &w[3], o.a, y.a, n, dim);
        g.barrier();
        ew(&mut g, 2, x.a, y.a, 0, n * dim, dim, 1.0);
        norm(&mut g, x.a, y.a, Some(n2), None, n, dim, dim, dim, 0, false, 1e-5);
        for c in (0..n).step_by(PIECE) {
            let many = (n - c).min(PIECE);
            mm(&mut g, &w[4], y.at(c * dim), gate.a, many, dim);
            mm(&mut g, &w[5], y.at(c * dim), up.a, many, dim);
            g.barrier();
            ew(&mut g, 8, gate.a, gate.a, up.a, many * ff, ff, 1.0);
            mm(&mut g, &w[6], gate.a, o.at(c * dim), many, ff);
            g.barrier();
        }
        ew(&mut g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
    }
    slot.reset();
    let loose = t.f32s("mm.patch_merger.weight")?;
    let mut close = vec![0f32; loose.len()];
    for (from, to) in loose.chunks_exact(four).zip(close.chunks_exact_mut(four)) {
        for c in 0..dim {
            for p in 0..4 {
                to[p * dim + c] = from[c * 4 + p];
            }
        }
    }
    let merge = slot.data(&mut g, 0, dim, four, four * 4, crate::image::as_bytes(&close))?;
    let last = slot.floats(&mut g, &t.f32s("mm.input_norm.weight")?)?;
    let words = n / 4;
    norm(&mut g, x.a, y.a, Some(last), None, n, dim, dim, dim, 0, false, 1e-5);
    mm(&mut g, &merge, y.a, o.a, words, four);
    g.submit_wait()?;
    slot.reset();
    let (a, b) = (load(t, &mut g, &mut slot, "mm.1.weight")?, load(t, &mut g, &mut slot, "mm.2.weight")?);
    let (mid, done) = (Buf::new(&mut g, words * a.rows)?, Buf::new(&mut g, words * b.rows)?);
    mm(&mut g, &a, o.a, mid.a, words, dim);
    g.barrier();
    ew(&mut g, 13, mid.a, 0, 0, words * a.rows, a.rows, 1.0);
    mm(&mut g, &b, mid.a, done.a, words, a.rows);
    g.submit_wait()?;
    if watch {
        eprintln!("eyes: all {:.2} s, {} MB on the card", t0.elapsed().as_secs_f64(), g.vram_used >> 20);
    }
    let emb = g.download_f32(done.b, 0, words * b.rows)?;
    if emb.iter().any(|v| !v.is_finite()) {
        return Err("the picture could not be read on this graphics card".into());
    }
    Ok(Sight { gw, gh, dim: b.rows, emb })
}

struct Line {
    w: GpuWeight,
    ends: Option<(u64, u64)>,
}

fn line(t: &GT, g: &mut Gpu, slot: &mut Slot, name: &str) -> Result<Line, String> {
    let w = load(t, g, slot, &format!("{name}.weight"))?;
    let end = |k: &str| t.f32s(&format!("{name}.{k}")).ok().and_then(|v| v.first().copied());
    let ends = match (end("input_min"), end("input_max"), end("output_min"), end("output_max")) {
        (Some(a), Some(b), Some(c), Some(d)) => Some((slot.floats(g, &[a, b])?, slot.floats(g, &[c, d])?)),
        _ => None,
    };
    Ok(Line { w, ends })
}

fn through(g: &mut Gpu, l: &Line, from: u64, to: u64, spare: u64, n: usize, cols: usize) {
    match l.ends {
        Some((a, b)) => {
            ew(g, 12, from, spare, a, n * cols, cols, 1.0);
            g.barrier();
            mm(g, &l.w, spare, to, n, cols);
            g.barrier();
            ew(g, 12, to, to, b, n * l.w.rows, l.w.rows, 1.0);
        }
        None => mm(g, &l.w, from, to, n, cols),
    }
    g.barrier();
}

fn see_nine(t: &GT, gi: usize, rgb: &[u8], w: usize, h: usize) -> Result<Sight, String> {
    let (layers, dim, ff, heads, patch) = sizes(t)?;
    let ((gw, gh), hd, cell) = (cells(w, h), dim / heads, 3 * patch * patch);
    let unit = 3 * patch;
    let seen = scaled(rgb, w, h, gw * unit, gh * unit);
    let (w, n) = (gw * unit, gw * gh * 9);
    let table = t.f32s("v.position_embd.weight")?;
    let side = table.len() / dim / 2;
    let mut px = vec![0f32; n * cell];
    let mut place = vec![0f32; n * dim];
    let mut turns = Vec::with_capacity(n * hd);
    let quarter = hd / 4;
    for k in 0..n {
        let (py, pxx) = (3 * (k / 9 / gw) + k % 9 / 3, 3 * (k / 9 % gw) + k % 3);
        let to = &mut px[k * cell..(k + 1) * cell];
        for r in 0..patch {
            for c in 0..patch {
                let at = ((py * patch + r) * w + pxx * patch + c) * 3;
                for ch in 0..3 {
                    to[ch * patch * patch + r * patch + c] = seen[at + ch] as f32 / 127.5 - 1.0;
                }
            }
        }
        for (axis, p) in [(0, pxx), (1, py)] {
            let from = (axis * side + p.min(side - 1)) * dim;
            place[k * dim..(k + 1) * dim].iter_mut().zip(&table[from..from + dim]).for_each(|(a, b)| *a += b);
            for i in 0..quarter {
                let a = p as f64 * 100f64.powf(-2.0 * i as f64 / (hd / 2) as f64);
                turns.push(a.cos() as f32);
                turns.push(a.sin() as f32);
            }
        }
    }
    let watch = std::env::var("LMX_PROF").is_ok();
    let t0 = Instant::now();
    let mut g = Gpu::plain(gi, false)?;
    let look = look_of(hd)?;
    g.add_pipelines(&[("mm", gpu::MM), ("ix_norm", gpu::IX_NORM), ("ix_rope", gpu::IX_ROPE), ("ix_ew", gpu::IX_EW), look])?;
    let (x, y, o, s) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, (n * dim).max(PIECE * ff))?);
    let (q, k, v) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?);
    let (up, gate) = (Buf::new(&mut g, PIECE * ff)?, Buf::new(&mut g, PIECE * ff)?);
    let cs = Buf::new(&mut g, n * hd)?;
    cs.put(&mut g, &turns)?;
    let mut slot = Slot::new(&mut g, (4 * (4 * dim * dim + 3 * dim * ff)).max(8 * dim * 8192) as u64 + (8 << 20))?;
    {
        let first = slot.data(&mut g, 0, dim, cell, cell * 4, crate::image::as_bytes(&t.f32s("v.patch_embd.weight")?))?;
        let input = Buf::new(&mut g, n * cell)?;
        input.put(&mut g, &px)?;
        o.put(&mut g, &place)?;
        mm(&mut g, &first, input.a, x.a, n, cell);
        g.barrier();
        ew(&mut g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
    }
    let eps = 1e-6;
    let per = (heads * 60_000_000 / (n * n).max(1)).clamp(1, heads);
    for i in 0..layers {
        slot.reset();
        let name = |k: &str| format!("v.blk.{i}.{k}");
        let mut l = Vec::new();
        for part in ["attn_q", "attn_k", "attn_v", "attn_out", "ffn_gate", "ffn_up", "ffn_down"] {
            l.push(line(t, &mut g, &mut slot, &name(part))?);
        }
        let mut norms = Vec::new();
        for part in ["ln1", "attn_post_norm", "ln2", "ffn_post_norm", "attn_q_norm", "attn_k_norm"] {
            norms.push(slot.floats(&mut g, &t.f32s(&name(&format!("{part}.weight")))?)?);
        }
        norm(&mut g, x.a, y.a, Some(norms[0]), None, n, dim, dim, dim, 0, false, eps);
        for (l, to) in l.iter().zip([&q, &k, &v]) {
            through(&mut g, l, y.a, to.a, s.a, n, dim);
        }
        for (part, own) in [(&q, Some(norms[4])), (&k, Some(norms[5])), (&v, None)] {
            norm(&mut g, part.a, part.a, own, None, n * heads, hd, hd, hd, 0, false, eps);
        }
        for part in [&q, &k] {
            let push = Push::new().addr(part.a).addr(cs.a).u32(n as u32).u32(heads as u32).u32(dim as u32).u32((hd / 2) as u32).u32(2);
            let (gx, gy) = grid(n * heads * (hd / 2), 256);
            g.dispatch2("ix_rope", &push, gx, gy);
        }
        g.barrier();
        g.submit_wait()?;
        for h in (0..heads).step_by(per) {
            let push = Push::new().addr(q.at(h * hd)).addr(k.at(h * hd)).addr(v.at(h * hd)).addr(o.at(h * hd)).u32(n as u32).u32((dim / 4) as u32).u32((dim / 4) as u32).u32(heads as u32).f32(1.0);
            g.dispatch2(look.0, &push, n.div_ceil(64) as u32, per.min(heads - h) as u32);
            g.barrier();
            g.submit_wait()?;
        }
        through(&mut g, &l[3], o.a, y.a, s.a, n, dim);
        norm(&mut g, y.a, y.a, Some(norms[1]), None, n, dim, dim, dim, 0, false, eps);
        ew(&mut g, 2, x.a, y.a, 0, n * dim, dim, 1.0);
        norm(&mut g, x.a, y.a, Some(norms[2]), None, n, dim, dim, dim, 0, false, eps);
        for c in (0..n).step_by(PIECE) {
            let many = (n - c).min(PIECE);
            through(&mut g, &l[4], y.at(c * dim), gate.a, s.a, many, dim);
            through(&mut g, &l[5], y.at(c * dim), up.a, s.a, many, dim);
            ew(&mut g, 11, gate.a, up.a, 0, many * ff, ff, 1.0);
            through(&mut g, &l[6], up.a, o.at(c * dim), s.a, many, ff);
        }
        norm(&mut g, o.a, o.a, Some(norms[3]), None, n, dim, dim, dim, 0, false, eps);
        ew(&mut g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
    }
    slot.reset();
    let words = gw * gh;
    let raw = g.download_f32(x.b, 0, n * dim)?;
    let shift = t.f32s("v.std_bias").ok().zip(t.f32s("v.std_scale").ok());
    let loud = (dim as f32).sqrt() / 9.0;
    let mut pooled = vec![0f32; words * dim];
    for (k, to) in pooled.chunks_exact_mut(dim).enumerate() {
        for p in 0..9 {
            to.iter_mut().zip(&raw[(k * 9 + p) * dim..]).for_each(|(a, b)| *a += b * loud);
        }
        if let Some((bias, scale)) = &shift {
            to.iter_mut().zip(bias.iter().zip(scale)).for_each(|(a, (b, s))| *a = (*a - b) * s);
        }
        let r = 1.0 / (to.iter().map(|a| a * a).sum::<f32>() / dim as f32 + eps).sqrt();
        to.iter_mut().for_each(|a| *a *= r);
    }
    let last = load(t, &mut g, &mut slot, "mm.input_projection.weight")?;
    let done = Buf::new(&mut g, words * last.rows)?;
    y.put(&mut g, &pooled)?;
    mm(&mut g, &last, y.a, done.a, words, dim);
    g.submit_wait()?;
    if watch {
        eprintln!("eyes: all {:.2} s, {} MB on the card", t0.elapsed().as_secs_f64(), g.vram_used >> 20);
    }
    let emb = g.download_f32(done.b, 0, words * last.rows)?;
    if emb.iter().any(|v| !v.is_finite()) {
        return Err("the picture could not be read on this graphics card".into());
    }
    Ok(Sight { gw, gh, dim: last.rows, emb })
}

fn see_wide(t: &GT, gi: usize, rgb: &[u8], w: usize, h: usize) -> Result<Sight, String> {
    let (layers, dim, ff, heads, patch) = sizes(t)?;
    let (gw, gh, unit, hd, cell) = (w / 32, h / 32, 2 * patch, dim / heads, 3 * patch * patch);
    let seen = scaled(rgb, w, h, gw * unit, gh * unit);
    let (w, pw, ph) = (gw * unit, 2 * gw, 2 * gh);
    let n = pw * ph;
    let table = t.f32s("v.position_embd.weight")?;
    let side = ((table.len() / dim) as f64).sqrt() as usize;
    let mut spot = Vec::with_capacity(n);
    let mut windows = Vec::new();
    for wy in (0..ph).step_by(side) {
        for wx in (0..pw).step_by(side) {
            let from = spot.len();
            for y in wy..(wy + side).min(ph) {
                spot.extend((wx..(wx + side).min(pw)).map(|x| (y, x)));
            }
            windows.push((from, spot.len() - from));
        }
    }
    let mut px = vec![0f32; n * cell];
    let mut place = vec![0f32; n * dim];
    let mut turns = Vec::with_capacity(n * hd);
    let along = |i: usize, all: usize| {
        let u = (i as f32 + 0.5) * side as f32 / all as f32 - 0.5;
        let a = u.floor();
        [(a as i64, 1.0 - (u - a)), (a as i64 + 1, u - a)]
    };
    for (k, (py, pxx)) in spot.iter().enumerate() {
        let to = &mut px[k * cell..(k + 1) * cell];
        for r in 0..patch {
            for c in 0..patch {
                let at = ((py * patch + r) * w + pxx * patch + c) * 3;
                for ch in 0..3 {
                    to[ch * patch * patch + r * patch + c] = seen[at + ch] as f32 / 127.5 - 1.0;
                }
            }
        }
        for (y, fy) in along(*py, ph) {
            for (x, fx) in along(*pxx, pw) {
                if (0..side as i64).contains(&y) && (0..side as i64).contains(&x) {
                    let from = (y as usize * side + x as usize) * dim;
                    place[k * dim..(k + 1) * dim].iter_mut().zip(&table[from..from + dim]).for_each(|(a, b)| *a += b * fy * fx);
                }
            }
        }
        for p in [*pxx + 1, *py + 1] {
            for i in 0..hd / 4 {
                let a = p as f64 * 10000f64.powf(-2.0 * i as f64 / (hd / 2) as f64);
                turns.push(a.cos() as f32);
                turns.push(a.sin() as f32);
            }
        }
    }
    let watch = std::env::var("LMX_PROF").is_ok();
    let t0 = Instant::now();
    let mut g = Gpu::plain(gi, false)?;
    let look = look_of(hd)?;
    g.add_pipelines(&[("mm", gpu::MM), ("ix_norm", gpu::IX_NORM), ("ix_rope", gpu::IX_ROPE), ("ix_ew", gpu::IX_EW), look])?;
    let (x, y, o) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?);
    let (q, k, v) = (Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?, Buf::new(&mut g, n * dim)?);
    let up = Buf::new(&mut g, PIECE * ff)?;
    let cs = Buf::new(&mut g, n * hd)?;
    cs.put(&mut g, &turns)?;
    let four = 4 * dim;
    let mut slot = Slot::new(&mut g, (4 * (4 * dim * dim + 2 * dim * ff)).max(8 * four * 4096) as u64 + (8 << 20))?;
    let less = |v: Vec<f32>| -> Vec<f32> { v.into_iter().map(|a| a - 1.0).collect() };
    let with = |g: &mut Gpu, w: &GpuWeight, bias: u64, from: u64, to: u64, n: usize, cols: usize| {
        mm(g, w, from, to, n, cols);
        g.barrier();
        ew(g, 4, to, 0, bias, n * w.rows, w.rows, 1.0);
    };
    let even = |g: &mut Gpu, from: u64, to: u64, (scale, bias): (u64, u64)| {
        norm(g, from, to, None, Some(scale), n, dim, dim, dim, 2, false, 1e-5);
        ew(g, 4, to, 0, bias, n * dim, dim, 1.0);
    };
    {
        let mut both = t.f32s("v.patch_embd.weight")?;
        if let Ok(second) = t.f32s("v.patch_embd.weight.1") {
            both.iter_mut().zip(&second).for_each(|(a, b)| *a += b);
        }
        let first = slot.data(&mut g, 0, dim, cell, cell * 4, crate::image::as_bytes(&both))?;
        let pre = (slot.floats(&mut g, &less(t.f32s("v.pre_ln.weight")?))?, slot.floats(&mut g, &t.f32s("v.pre_ln.bias")?)?);
        let input = Buf::new(&mut g, n * cell)?;
        input.put(&mut g, &px)?;
        o.put(&mut g, &place)?;
        mm(&mut g, &first, input.a, y.a, n, cell);
        g.barrier();
        ew(&mut g, 2, y.a, o.a, 0, n * dim, dim, 1.0);
        even(&mut g, y.a, x.a, pre);
        g.submit_wait()?;
    }
    for i in 0..layers {
        slot.reset();
        let name = |k: &str| format!("v.blk.{i}.{k}");
        let mut l = Vec::new();
        for part in ["attn_q", "attn_k", "attn_v", "attn_out", "ffn_up", "ffn_down"] {
            l.push((load(t, &mut g, &mut slot, &name(&format!("{part}.weight")))?, slot.floats(&mut g, &t.f32s(&name(&format!("{part}.bias")))?)?));
        }
        let mut norms = Vec::new();
        for part in ["ln1", "ln2"] {
            norms.push((slot.floats(&mut g, &less(t.f32s(&name(&format!("{part}.weight")))?))?, slot.floats(&mut g, &t.f32s(&name(&format!("{part}.bias")))?)?));
        }
        even(&mut g, x.a, y.a, norms[0]);
        for ((w, b), to) in l.iter().zip([&q, &k, &v]) {
            with(&mut g, w, *b, y.a, to.a, n, dim);
        }
        for part in [&q, &k] {
            let push = Push::new().addr(part.a).addr(cs.a).u32(n as u32).u32(heads as u32).u32(dim as u32).u32((hd / 2) as u32).u32(0);
            let (gx, gy) = grid(n * heads * (hd / 2), 256);
            g.dispatch2("ix_rope", &push, gx, gy);
        }
        g.barrier();
        g.submit_wait()?;
        let whole = [(0, n)];
        let parts = if i % 4 == 3 || i + 1 == layers { &whole[..] } else { &windows[..] };
        for (from, m) in parts {
            let per = (heads * 60_000_000 / (m * m).max(1)).clamp(1, heads);
            for h in (0..heads).step_by(per) {
                let at = from * dim + h * hd;
                let push = Push::new().addr(q.at(at)).addr(k.at(at)).addr(v.at(at)).addr(o.at(at)).u32(*m as u32).u32((dim / 4) as u32).u32((dim / 4) as u32).u32(heads as u32).f32(1.0 / (hd as f32).sqrt());
                g.dispatch2(look.0, &push, m.div_ceil(64) as u32, per.min(heads - h) as u32);
                g.barrier();
                g.submit_wait()?;
            }
        }
        with(&mut g, &l[3].0, l[3].1, o.a, y.a, n, dim);
        ew(&mut g, 2, x.a, y.a, 0, n * dim, dim, 1.0);
        even(&mut g, x.a, y.a, norms[1]);
        for c in (0..n).step_by(PIECE) {
            let many = (n - c).min(PIECE);
            with(&mut g, &l[4].0, l[4].1, y.at(c * dim), up.a, many, dim);
            ew(&mut g, 13, up.a, 0, 0, many * ff, ff, 1.0);
            with(&mut g, &l[5].0, l[5].1, up.a, o.at(c * dim), many, ff);
        }
        ew(&mut g, 2, x.a, o.a, 0, n * dim, dim, 1.0);
        g.submit_wait()?;
    }
    slot.reset();
    let last = (slot.floats(&mut g, &less(t.f32s("v.post_ln.weight")?))?, slot.floats(&mut g, &t.f32s("v.post_ln.bias")?)?);
    even(&mut g, x.a, y.a, last);
    g.submit_wait()?;
    let raw = g.download_f32(y.b, 0, n * dim)?;
    let words = gw * gh;
    let mut close = vec![0f32; words * four];
    for (k, (py, pxx)) in spot.iter().enumerate() {
        let (word, p) = (py / 2 * gw + pxx / 2, py % 2 * 2 + pxx % 2);
        for c in 0..dim {
            close[word * four + c * 4 + p] = raw[k * dim + c];
        }
    }
    x.put(&mut g, &close)?;
    let mut mats = Vec::new();
    for part in ["mm.0.weight", "mm.1.weight", "mm.2.weight"] {
        mats.push(load(t, &mut g, &mut slot, part)?);
    }
    let (one, two, done) = (Buf::new(&mut g, words * mats[0].rows)?, Buf::new(&mut g, words * mats[1].rows)?, Buf::new(&mut g, words * mats[2].rows)?);
    mm(&mut g, &mats[0], x.a, one.a, words, four);
    g.barrier();
    ew(&mut g, 13, one.a, 0, 0, words * mats[0].rows, 1, 1.0);
    mm(&mut g, &mats[1], one.a, two.a, words, mats[0].rows);
    g.barrier();
    ew(&mut g, 13, two.a, 0, 0, words * mats[1].rows, 1, 1.0);
    mm(&mut g, &mats[2], two.a, done.a, words, mats[1].rows);
    g.submit_wait()?;
    if watch {
        eprintln!("eyes: all {:.2} s, {} MB on the card", t0.elapsed().as_secs_f64(), g.vram_used >> 20);
    }
    let out = mats[2].rows;
    let mut emb = g.download_f32(done.b, 0, words * out)?;
    if emb.iter().any(|v| !v.is_finite()) {
        return Err("the picture could not be read on this graphics card".into());
    }
    for v in emb.chunks_exact_mut(out) {
        let r = 1.0 / (v.iter().map(|a| a * a).sum::<f32>() / out as f32 + 1e-5).sqrt();
        v.iter_mut().for_each(|a| *a *= r);
    }
    Ok(Sight { gw, gh, dim: out, emb })
}
