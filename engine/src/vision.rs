use crate::gguf::{Gguf, TensorInfo};
use crate::os::MappedFile;
use crate::pool;
use crate::quant;
use crate::simd::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

pub const STOPPED: &str = "stopped";
pub const MARK: &str = "<|image_pad|>";

const TILE: usize = 32;
const PATCH: usize = 16;
const NR: usize = 16;
const MR: usize = 6;
const KC: usize = 256;
const NC: usize = 96;
const GROUP: usize = 4;
const SPAN: usize = 1056;
const STRIP: usize = 256;
const EPS: f32 = 1e-6;

// A picture's tokens carry ids above every vocabulary: the top bit, then which
// picture, then which of its tokens. Two pictures of one size so never look
// alike to the prompt cache, which compares ids.
const VIRTUAL: u32 = 1 << 31;
const INDEX_BITS: u32 = 13;
const MAX_TOKENS: usize = 1 << INDEX_BITS;
const MAX_SLOTS: usize = 1 << (31 - INDEX_BITS);
const KEEP_BYTES: usize = 192 << 20;

static PAD: AtomicU32 = AtomicU32::new(0);
static WANTED: AtomicUsize = AtomicUsize::new(0);
static DONE: AtomicU32 = AtomicU32::new(0);
static ENCODING: Mutex<()> = Mutex::new(());
static SHELF: Mutex<Option<Shelf>> = Mutex::new(None);

struct Slot {
    gw: usize,
    gh: usize,
    rgb: Option<Vec<u8>>,
    emb: Option<Arc<Vec<f32>>>,
    used: u64,
}

#[derive(Default)]
struct Shelf {
    slots: Vec<Slot>,
    by_key: HashMap<String, u32>,
    clock: u64,
}

fn shelf<R>(f: impl FnOnce(&mut Shelf) -> R) -> R {
    let mut g = SHELF.lock().unwrap_or_else(|e| e.into_inner());
    f(g.get_or_insert_with(Shelf::default))
}

pub fn set_pad(id: Option<u32>) {
    PAD.store(id.unwrap_or(0), Ordering::Relaxed);
}

pub fn is_virtual(id: u32) -> bool {
    id & VIRTUAL != 0
}

pub fn plain(id: u32) -> u32 {
    if is_virtual(id) { PAD.load(Ordering::Relaxed) } else { id }
}

fn split(id: u32) -> (usize, usize) {
    (((id & !VIRTUAL) >> INDEX_BITS) as usize, id as usize & (MAX_TOKENS - 1))
}

/// Which token of its picture this is, and how many columns and rows that has.
pub fn cell(id: u32) -> Option<(usize, usize, usize)> {
    if !is_virtual(id) {
        return None;
    }
    let (s, i) = split(id);
    shelf(|sh| sh.slots.get(s).map(|p| (i, p.gw, p.gh)))
}

pub fn embedding(id: u32, width: usize) -> Option<Vec<f32>> {
    let (s, i) = split(id);
    shelf(|sh| sh.slots.get(s)?.emb.as_ref()?.get(i * width..(i + 1) * width).map(|v| v.to_vec()))
}

pub fn tokens(slot: u32) -> Vec<u32> {
    let n = shelf(|sh| sh.slots.get(slot as usize).map(|p| p.gw * p.gh)).unwrap_or(0);
    (0..n as u32).map(|i| VIRTUAL | slot << INDEX_BITS | i).collect()
}

/// The place kept for a picture. Its tokens are known from its size alone, so a
/// prompt can be laid out before the picture has been looked at.
pub fn reserve(key: &str, w: usize, h: usize) -> Result<u32, String> {
    let (gw, gh) = (w / TILE, h / TILE);
    if key.is_empty() || w % TILE != 0 || h % TILE != 0 || gw == 0 || gh == 0 || gw.saturating_mul(gh) > MAX_TOKENS {
        return Err(format!("a picture of {w}x{h} cannot be used"));
    }
    let name = format!("{key}:{w}x{h}");
    shelf(|sh| {
        if let Some(&s) = sh.by_key.get(&name) {
            return Ok(s);
        }
        if sh.slots.len() >= MAX_SLOTS {
            return Err("too many pictures since the engine started".into());
        }
        let s = sh.slots.len() as u32;
        sh.slots.push(Slot { gw, gh, rgb: None, emb: None, used: 0 });
        sh.by_key.insert(name, s);
        Ok(s)
    })
}

pub fn put(key: &str, w: usize, h: usize, rgb: Vec<u8>) -> Result<u32, String> {
    let s = reserve(key, w, h)?;
    if rgb.len() != w * h * 3 {
        return Err(format!("a picture of {w}x{h} came with {} bytes", rgb.len()));
    }
    shelf(|sh| {
        let p = &mut sh.slots[s as usize];
        if p.emb.is_none() {
            p.rgb = Some(rgb);
        }
    });
    Ok(s)
}

pub fn drop_key(key: &str) {
    let start = format!("{key}:");
    shelf(|sh| {
        let hit: Vec<u32> = sh.by_key.iter().filter(|(k, _)| k.starts_with(&start)).map(|(_, s)| *s).collect();
        for s in hit {
            let p = &mut sh.slots[s as usize];
            p.rgb = None;
            p.emb = None;
        }
    });
}

/// Held while an answer needs its pictures, so that work already under way for
/// them goes on instead of making room for the answer.
pub struct Want;

impl Want {
    pub fn new() -> Want {
        WANTED.fetch_add(1, Ordering::SeqCst);
        Want
    }
}

impl Drop for Want {
    fn drop(&mut self) {
        WANTED.fetch_sub(1, Ordering::SeqCst);
    }
}

pub fn wanted() -> bool {
    WANTED.load(Ordering::SeqCst) > 0
}

pub fn waiting() -> Vec<u32> {
    shelf(|sh| sh.slots.iter().enumerate().filter(|(_, p)| p.rgb.is_some() && p.emb.is_none()).map(|(i, _)| i as u32).collect())
}

fn turn(stop: &dyn Fn() -> bool, wait: &mut dyn FnMut(f32)) -> Result<MutexGuard<'static, ()>, String> {
    loop {
        match ENCODING.try_lock() {
            Ok(g) => return Ok(g),
            Err(std::sync::TryLockError::Poisoned(e)) => return Ok(e.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => {}
        }
        if stop() {
            return Err(STOPPED.into());
        }
        wait(f32::from_bits(DONE.load(Ordering::Relaxed)));
        std::thread::sleep(Duration::from_millis(10));
    }
}

pub fn file(model: &str) -> Option<PathBuf> {
    let rd = std::fs::read_dir(crate::runtime::models_dir().join(model).join("vision")).ok()?;
    let mut all: Vec<PathBuf> = rd.flatten().map(|e| e.path()).filter(|p| p.extension().map(|e| e == "gguf").unwrap_or(false) && p.file_name().and_then(|n| n.to_str()).map(|n| n.starts_with("mmproj")).unwrap_or(false)).collect();
    all.sort();
    all.into_iter().next()
}

/// Looks at every picture in `slots` that has not been looked at yet. The
/// encoder is mapped for this call only, so its memory is free again before the
/// text model starts.
pub fn ensure(model: &str, slots: &[u32], stop: &dyn Fn() -> bool, tell: &mut dyn FnMut(usize, usize, f32)) -> Result<(), String> {
    let missing = || -> Vec<u32> {
        shelf(|sh| {
            sh.clock += 1;
            let now = sh.clock;
            let mut out = Vec::new();
            for &s in slots {
                if let Some(p) = sh.slots.get_mut(s as usize) {
                    p.used = now;
                    if p.emb.is_none() && !out.contains(&s) {
                        out.push(s);
                    }
                }
            }
            out
        })
    };
    let first = missing();
    if first.is_empty() {
        return Ok(());
    }
    let _one = turn(stop, &mut |f| tell(0, first.len(), f))?;
    let todo = missing();
    if todo.is_empty() {
        return Ok(());
    }
    let path = file(model).ok_or("The vision part of this model is not downloaded yet.")?;
    let tower = Tower::open(&path)?;
    for (k, &s) in todo.iter().enumerate() {
        let (w, h, rgb) = shelf(|sh| {
            let p = &sh.slots[s as usize];
            p.rgb.clone().map(|v| (p.gw * TILE, p.gh * TILE, v))
        })
        .ok_or("A picture in this chat could not be found. Attach it again.")?;
        let t = std::time::Instant::now();
        let gone = || shelf(|sh| sh.slots[s as usize].rgb.is_none());
        let emb = tower.encode(&rgb, w, h, &|| stop() || gone(), &mut |f| {
            DONE.store(f.to_bits(), Ordering::Relaxed);
            tell(k, todo.len(), f)
        });
        DONE.store(0, Ordering::Relaxed);
        let emb = match emb {
            Err(e) if e == STOPPED && !stop() && gone() => continue,
            e => e?,
        };
        crate::ipc::log("info", format!("looked at a {w}x{h} picture ({} tokens) in {:.1}s", emb.len() / tower.out, t.elapsed().as_secs_f64()));
        shelf(|sh| {
            let p = &mut sh.slots[s as usize];
            p.emb = Some(Arc::new(emb));
            p.rgb = None;
            tidy(sh, slots);
        });
    }
    Ok(())
}

fn tidy(sh: &mut Shelf, keep: &[u32]) {
    let size = |p: &Slot| p.emb.as_ref().map(|e| e.len() * 4).unwrap_or(0);
    let mut held: usize = sh.slots.iter().map(size).sum();
    while held > KEEP_BYTES {
        let old = sh.slots.iter().enumerate().filter(|(i, p)| p.emb.is_some() && !keep.contains(&(*i as u32))).min_by_key(|(_, p)| p.used).map(|(i, _)| i);
        let Some(i) = old else { break };
        held -= size(&sh.slots[i]);
        sh.slots[i].emb = None;
    }
}

#[derive(Clone, Copy)]
struct Raw<T>(*mut T);

unsafe impl<T> Sync for Raw<T> {}
unsafe impl<T> Send for Raw<T> {}

impl<T> Raw<T> {
    #[allow(clippy::mut_from_ref)]
    unsafe fn part(&self, at: usize, n: usize) -> &mut [T] {
        std::slice::from_raw_parts_mut(self.0.add(at), n)
    }
    fn at(&self, i: usize) -> *mut T {
        unsafe { self.0.add(i) }
    }
}

thread_local! {
    static SCRATCH: RefCell<[Vec<f32>; 3]> = const { RefCell::new([Vec::new(), Vec::new(), Vec::new()]) };
}

fn sized(v: &mut Vec<f32>, n: usize) -> &mut [f32] {
    if v.len() < n {
        v.resize(n, 0.0);
    }
    &mut v[..n]
}

struct Weight {
    at: usize,
    bytes: usize,
    ty: u32,
    rows: usize,
    cols: usize,
    bias: Vec<f32>,
}

struct Norm {
    g: Vec<f32>,
    b: Vec<f32>,
}

struct Layer {
    ln1: Norm,
    qkv: Weight,
    out: Weight,
    ln2: Norm,
    up: Weight,
    down: Weight,
}

pub struct Tower {
    map: MappedFile,
    dim: usize,
    heads: usize,
    side: usize,
    pub out: usize,
    patch: Vec<f32>,
    patch_bias: Vec<f32>,
    pos: Vec<f32>,
    layers: Vec<Layer>,
    post: Norm,
    fc1: Weight,
    fc2: Weight,
}

struct File<'a> {
    g: &'a Gguf,
    map: &'a MappedFile,
}

impl File<'_> {
    fn info(&self, name: &str) -> Result<&TensorInfo, String> {
        self.g.tensors.iter().find(|t| t.name == name).ok_or(format!("the vision file has no {name}"))
    }

    fn span(&self, t: &TensorInfo) -> Result<(usize, usize), String> {
        let at = (self.g.data_offset + t.offset) as usize;
        let n = t.n_bytes as usize;
        if at.checked_add(n).map(|e| e > self.map.bytes().len()).unwrap_or(true) {
            return Err(format!("{} runs past the end of the vision file", t.name));
        }
        Ok((at, n))
    }

    fn floats(&self, name: &str, want: usize) -> Result<Vec<f32>, String> {
        let t = self.info(name)?;
        let n = t.n_elements as usize;
        if n != want {
            return Err(format!("{name} has {n} values, not {want}"));
        }
        let (at, len) = self.span(t)?;
        let mut v = vec![0f32; n];
        quant::dequantize(t.ggml_type, &self.map.bytes()[at..at + len], n, &mut v)?;
        Ok(v)
    }

    fn weight(&self, name: &str, rows: usize, cols: usize) -> Result<Weight, String> {
        let t = self.info(&format!("{name}.weight"))?;
        if t.dims.first() != Some(&(cols as u64)) || t.n_elements != (rows * cols) as u64 || rows % NR != 0 {
            return Err(format!("{name} has an unexpected shape {:?}", t.dims));
        }
        if !quant::supported(t.ggml_type) {
            return Err(format!("{name} is stored as {}, which is not supported", t.type_name()));
        }
        let (at, bytes) = self.span(t)?;
        Ok(Weight { at, bytes, ty: t.ggml_type, rows, cols, bias: self.floats(&format!("{name}.bias"), rows)? })
    }

    fn norm(&self, name: &str, n: usize) -> Result<Norm, String> {
        Ok(Norm { g: self.floats(&format!("{name}.weight"), n)?, b: self.floats(&format!("{name}.bias"), n)? })
    }
}

impl Tower {
    pub fn open(path: &Path) -> Result<Tower, String> {
        if !ready() {
            return Err("Looking at pictures needs a processor with AVX2.".into());
        }
        let g = Gguf::open(path)?;
        let map = MappedFile::open(path)?;
        let f = File { g: &g, map: &map };
        let num = |k: &str| g.u64(&format!("clip.vision.{k}")).map(|v| v as usize).ok_or(format!("the vision file does not say its {k}"));
        let (dim, ff, heads, depth) = (num("embedding_length")?, num("feed_forward_length")?, num("attention.head_count")?, num("block_count")?);
        if num("patch_size")? != PATCH || heads == 0 || dim % heads != 0 || dim / heads % 4 != 0 {
            return Err("this vision file is of a kind that is not supported".into());
        }
        if g.tensors.iter().any(|t| t.name.contains("deepstack")) {
            return Err("vision files with deepstack layers are not supported".into());
        }
        let area = 3 * PATCH * PATCH;
        let mut patch = f.floats("v.patch_embd.weight", dim * area)?;
        // A still picture fills both frames of the time axis, so their filters add up.
        for (a, b) in patch.iter_mut().zip(f.floats("v.patch_embd.weight.1", dim * area)?) {
            *a += b;
        }
        let spots = f.info("v.position_embd.weight")?.n_elements as usize / dim;
        let side = (spots as f64).sqrt().round() as usize;
        if side < 2 || side * side != spots {
            return Err("the vision file has an odd position table".into());
        }
        let layers = (0..depth)
            .map(|i| {
                let p = |s: &str| format!("v.blk.{i}.{s}");
                Ok(Layer { ln1: f.norm(&p("ln1"), dim)?, qkv: f.weight(&p("attn_qkv"), 3 * dim, dim)?, out: f.weight(&p("attn_out"), dim, dim)?, ln2: f.norm(&p("ln2"), dim)?, up: f.weight(&p("ffn_up"), ff, dim)?, down: f.weight(&p("ffn_down"), dim, ff)? })
            })
            .collect::<Result<Vec<_>, String>>()?;
        let out = *f.info("mm.2.weight")?.dims.get(1).ok_or("mm.2 has no rows")? as usize;
        let (pos, patch_bias, post) = (f.floats("v.position_embd.weight", dim * spots)?, f.floats("v.patch_embd.bias", dim)?, f.norm("v.post_ln", dim)?);
        let (fc1, fc2) = (f.weight("mm.0", 4 * dim, 4 * dim)?, f.weight("mm.2", out, 4 * dim)?);
        Ok(Tower { dim, heads, side, out, patch, patch_bias, pos, layers, post, fc1, fc2, map })
    }

    /// Rows of `out` values, one for each 32x32 tile, left to right and top to bottom.
    pub fn encode(&self, rgb: &[u8], w: usize, h: usize, stop: &dyn Fn() -> bool, tell: &mut dyn FnMut(f32)) -> Result<Vec<f32>, String> {
        if w == 0 || h == 0 || w % TILE != 0 || h % TILE != 0 || rgb.len() != w * h * 3 {
            return Err(format!("a picture of {w}x{h} cannot be used"));
        }
        let d = self.dim;
        let (pw, ph) = (w / PATCH, h / PATCH);
        let n = pw * ph;
        // Patches go in blocks of 2x2, because the last step joins each block into one token.
        let spots: Vec<(usize, usize)> = (0..n).map(|i| (i / (2 * pw) * 2 + (i % 4) / 2, i % (2 * pw) / 4 * 2 + i % 2)).collect();
        let mut x = self.patches(rgb, w, &spots);
        self.add_places(&mut x, &spots, pw, ph);
        let rope = self.rope(&spots);
        let mut hid = vec![0f32; n * d];
        let mut qkv = vec![0f32; n * 3 * d];
        let mut big = vec![0f32; n * self.layers.first().map(|l| l.up.rows).unwrap_or(0)];
        let mut y = vec![0f32; n * d];
        for (i, l) in self.layers.iter().enumerate() {
            if stop() {
                return Err(STOPPED.into());
            }
            tell(i as f32 / self.layers.len() as f32);
            norm(&x, &mut hid, d, &l.ln1);
            self.linear(&hid, n, &l.qkv, &mut qkv);
            self.attention(&mut qkv, n, &rope, &mut hid);
            self.linear(&hid, n, &l.out, &mut y);
            add(&mut x, &y);
            norm(&x, &mut hid, d, &l.ln2);
            self.linear(&hid, n, &l.up, &mut big);
            gelu(&mut big);
            self.linear(&big, n, &l.down, &mut y);
            add(&mut x, &y);
        }
        norm(&x, &mut hid, d, &self.post);
        let m = n / 4;
        let mut a = vec![0f32; m * self.fc1.rows];
        self.linear(&hid, m, &self.fc1, &mut a);
        let to = Raw(a.as_mut_ptr());
        let row = self.fc1.rows;
        pool::get().run(m, |t| {
            for v in unsafe { to.part(t * row, row) } {
                *v *= 0.5 * (1.0 + crate::whisper::erf(*v * std::f32::consts::FRAC_1_SQRT_2));
            }
        });
        let mut e = vec![0f32; m * self.out];
        self.linear(&a, m, &self.fc2, &mut e);
        tell(1.0);
        if e.iter().any(|v| !v.is_finite()) {
            return Err("looking at the picture gave broken numbers".into());
        }
        Ok(e)
    }

    fn patches(&self, rgb: &[u8], w: usize, spots: &[(usize, usize)]) -> Vec<f32> {
        let d = self.dim;
        let area = PATCH * PATCH;
        let mut x = vec![0f32; spots.len() * d];
        let to = Raw(x.as_mut_ptr());
        pool::get().run(spots.len(), |t| {
            let (r, c) = spots[t];
            let mut px = [0f32; 3 * PATCH * PATCH];
            for i in 0..area {
                let at = ((r * PATCH + i / PATCH) * w + c * PATCH + i % PATCH) * 3;
                for ch in 0..3 {
                    px[ch * area + i] = rgb[at + ch] as f32 / 127.5 - 1.0;
                }
            }
            for (j, v) in unsafe { to.part(t * d, d) }.iter_mut().enumerate() {
                *v = crate::kernels::dot_ff(&px, &self.patch[j * 3 * area..(j + 1) * 3 * area]) + self.patch_bias[j];
            }
        });
        x
    }

    fn add_places(&self, x: &mut [f32], spots: &[(usize, usize)], pw: usize, ph: usize) {
        let (d, side) = (self.dim, self.side);
        let along = |i: usize, n: usize| {
            let v = if n > 1 { i as f32 * (side - 1) as f32 / (n - 1) as f32 } else { 0.0 };
            let a = (v as usize).min(side - 1);
            (a, (a + 1).min(side - 1), v - a as f32)
        };
        for (t, &(r, c)) in spots.iter().enumerate() {
            let ((r0, r1, fr), (c0, c1, fc)) = (along(r, ph), along(c, pw));
            let o = &mut x[t * d..(t + 1) * d];
            for (rr, cc, k) in [(r0, c0, (1.0 - fr) * (1.0 - fc)), (r0, c1, (1.0 - fr) * fc), (r1, c0, fr * (1.0 - fc)), (r1, c1, fr * fc)] {
                let at = (rr * side + cc) * d;
                crate::kernels::axpy(k, &self.pos[at..at + d], o);
            }
        }
    }

    fn rope(&self, spots: &[(usize, usize)]) -> Vec<f32> {
        let half = self.dim / self.heads / 2;
        let quarter = half / 2;
        let mut out = vec![0f32; spots.len() * 2 * half];
        for (t, &(r, c)) in spots.iter().enumerate() {
            for i in 0..half {
                let at = if i < quarter { r } else { c };
                let f = 10000f64.powf(-((i % quarter) as f64) / quarter as f64);
                let (sn, cs) = (at as f64 * f).sin_cos();
                out[t * 2 * half + i] = cs as f32;
                out[(t * 2 + 1) * half + i] = sn as f32;
            }
        }
        out
    }

    fn linear(&self, x: &[f32], n: usize, w: &Weight, y: &mut [f32]) {
        let (rows, cols) = (w.rows, w.cols);
        assert!(x.len() >= n * cols && y.len() >= n * rows);
        let data = &self.map.bytes()[w.at..w.at + w.bytes];
        let rb = w.bytes / rows;
        let wide = GROUP * NR;
        let (parts, spans) = (rows.div_ceil(wide), n.div_ceil(SPAN));
        let to = Raw(y.as_mut_ptr());
        pool::get().run(parts * spans, |k| {
            let (g, s) = (k / spans, k % spans);
            let (r0, r1) = (g * wide, ((g + 1) * wide).min(rows));
            let (t0, t1) = (s * SPAN, ((s + 1) * SPAN).min(n));
            SCRATCH.with(|c| {
                let [pack, one, _] = &mut *c.borrow_mut();
                let pack = sized(pack, (r1 - r0) * cols);
                let one = sized(one, NR * STRIP);
                for (p, panel) in pack.chunks_exact_mut(NR * cols).enumerate() {
                    for (i, to) in panel.chunks_mut(NR * STRIP).enumerate() {
                        let many = to.len() / NR;
                        for (r, o) in one.chunks_exact_mut(STRIP).enumerate() {
                            let row = &data[(r0 + p * NR + r) * rb..][..rb];
                            let _ = quant::dequantize(w.ty, &row[i * STRIP * rb / cols..], many, o);
                        }
                        for (c, t) in to.chunks_exact_mut(NR).enumerate() {
                            for (r, v) in t.iter_mut().enumerate() {
                                *v = one[r * STRIP + c];
                            }
                        }
                    }
                }
                for t in t0..t1 {
                    unsafe { to.part(t * rows + r0, r1 - r0) }.copy_from_slice(&w.bias[r0..r1]);
                }
                unsafe { multiply(x.as_ptr().add(t0 * cols), cols, t1 - t0, cols, pack.as_ptr(), (r1 - r0) / NR, to.at(t0 * rows + r0), rows) };
            });
        });
    }

    fn attention(&self, qkv: &mut [f32], n: usize, rope: &[f32], out: &mut [f32]) {
        let (d, nh) = (self.dim, self.heads);
        let hd = d / nh;
        let half = hd / 2;
        let src = Raw(qkv.as_mut_ptr());
        pool::get().run(n, |t| {
            let (cs, sn) = rope[t * hd..(t + 1) * hd].split_at(half);
            for h in 0..2 * nh {
                let (a, b) = unsafe { src.part(t * 3 * d + h * hd, hd) }.split_at_mut(half);
                for i in 0..half {
                    let (p, q) = (a[i], b[i]);
                    a[i] = p * cs[i] - q * sn[i];
                    b[i] = q * cs[i] + p * sn[i];
                }
            }
        });
        let qkv = &*qkv;
        let wide = n.next_multiple_of(NR);
        let vw = hd.next_multiple_of(NR);
        let mut keys = vec![0f32; nh * wide * hd];
        let mut vals = vec![0f32; nh * vw * n];
        let (tk, tv) = (Raw(keys.as_mut_ptr()), Raw(vals.as_mut_ptr()));
        pool::get().run(nh, |h| {
            let (k, v) = unsafe { (tk.part(h * wide * hd, wide * hd), tv.part(h * vw * n, vw * n)) };
            for t in 0..n {
                let ks = &qkv[t * 3 * d + d + h * hd..][..hd];
                let vs = &qkv[t * 3 * d + 2 * d + h * hd..][..hd];
                let base = t / NR * NR * hd + t % NR;
                for i in 0..hd {
                    k[base + i * NR] = ks[i];
                    v[(i / NR * n + t) * NR + i % NR] = vs[i];
                }
            }
        });
        let scale = 1.0 / (hd as f32).sqrt();
        let spans = n.div_ceil(NC);
        let to = Raw(out.as_mut_ptr());
        pool::get().run(nh * spans, |j| {
            let (h, s) = (j / spans, j % spans);
            let (t0, t1) = (s * NC, ((s + 1) * NC).min(n));
            let m = t1 - t0;
            SCRATCH.with(|c| {
                let [q, sc, o] = &mut *c.borrow_mut();
                let (q, sc, o) = (sized(q, m * hd), sized(sc, m * wide), sized(o, m * vw));
                for t in 0..m {
                    for (a, b) in q[t * hd..(t + 1) * hd].iter_mut().zip(&qkv[(t0 + t) * 3 * d + h * hd..][..hd]) {
                        *a = b * scale;
                    }
                }
                sc.fill(0.0);
                o.fill(0.0);
                unsafe {
                    multiply(q.as_ptr(), hd, m, hd, keys.as_ptr().add(h * wide * hd), wide / NR, sc.as_mut_ptr(), wide);
                    for t in 0..m {
                        softmax(&mut sc[t * wide..(t + 1) * wide], n);
                    }
                    multiply(sc.as_ptr(), wide, m, n, vals.as_ptr().add(h * vw * n), vw / NR, o.as_mut_ptr(), vw);
                    for t in 0..m {
                        to.part((t0 + t) * d + h * hd, hd).copy_from_slice(&o[t * vw..t * vw + hd]);
                    }
                }
            });
        });
    }
}

/// y += x * w for `n` rows of x with `cols` values. `w` holds `panels` groups of
/// 16 outputs, each with its 16 weights for one column side by side.
#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
#[allow(clippy::too_many_arguments)]
unsafe fn multiply(x: *const f32, xs: usize, n: usize, cols: usize, w: *const f32, panels: usize, y: *mut f32, ys: usize) {
    for t0 in (0..n).step_by(NC) {
        let t1 = (t0 + NC).min(n);
        for k0 in (0..cols).step_by(KC) {
            let k = KC.min(cols - k0);
            for p in 0..panels {
                let wp = w.add((p * cols + k0) * NR);
                let mut t = t0;
                while t + MR <= t1 {
                    kernel::<MR>(k, x.add(t * xs + k0), xs, wp, y.add(t * ys + p * NR), ys);
                    t += MR;
                }
                while t < t1 {
                    kernel::<1>(k, x.add(t * xs + k0), xs, wp, y.add(t * ys + p * NR), ys);
                    t += 1;
                }
            }
        }
    }
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn kernel<const M: usize>(k: usize, x: *const f32, xs: usize, w: *const f32, y: *mut f32, ys: usize) {
    let mut acc = [[_mm256_setzero_ps(); 2]; M];
    for i in 0..k {
        let (w0, w1) = (_mm256_loadu_ps(w.add(i * NR)), _mm256_loadu_ps(w.add(i * NR + 8)));
        for (t, a) in acc.iter_mut().enumerate() {
            let v = _mm256_set1_ps(*x.add(t * xs + i));
            a[0] = _mm256_fmadd_ps(v, w0, a[0]);
            a[1] = _mm256_fmadd_ps(v, w1, a[1]);
        }
    }
    for (t, a) in acc.iter().enumerate() {
        let o = y.add(t * ys);
        _mm256_storeu_ps(o, _mm256_add_ps(_mm256_loadu_ps(o), a[0]));
        _mm256_storeu_ps(o.add(8), _mm256_add_ps(_mm256_loadu_ps(o.add(8)), a[1]));
    }
}

#[inline]
#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn exp8(x: __m256) -> __m256 {
    // The lower bound comes last in a min/max pair written with max alone, as the
    // Apple shim has no min.
    let neg = |v: __m256| _mm256_mul_ps(v, _mm256_set1_ps(-1.0));
    let x = neg(_mm256_max_ps(neg(x), _mm256_set1_ps(-88.0)));
    let x = _mm256_max_ps(x, _mm256_set1_ps(-87.0));
    let n = _mm256_cvtps_epi32(_mm256_mul_ps(x, _mm256_set1_ps(std::f32::consts::LOG2_E)));
    let nf = _mm256_cvtepi32_ps(n);
    let r = _mm256_fmadd_ps(nf, _mm256_set1_ps(-0.693_359_4), x);
    let r = _mm256_fmadd_ps(nf, _mm256_set1_ps(2.121_944_4e-4), r);
    let mut p = _mm256_set1_ps(1.0 / 720.0);
    for c in [1.0 / 120.0, 1.0 / 24.0, 1.0 / 6.0, 0.5, 1.0, 1.0] {
        p = _mm256_fmadd_ps(p, r, _mm256_set1_ps(c));
    }
    let two = _mm256_castsi256_ps(_mm256_slli_epi32(_mm256_add_epi32(n, _mm256_set1_epi32(127)), 23));
    _mm256_mul_ps(p, two)
}

#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn softmax(row: &mut [f32], n: usize) {
    row[n..].fill(-1e30);
    let mut top = _mm256_set1_ps(f32::MIN);
    for c in row.chunks_exact(8) {
        top = _mm256_max_ps(top, _mm256_loadu_ps(c.as_ptr()));
    }
    let mut lanes = [0f32; 8];
    _mm256_storeu_ps(lanes.as_mut_ptr(), top);
    let less = _mm256_set1_ps(-lanes.iter().copied().fold(f32::MIN, f32::max));
    let mut sum = _mm256_setzero_ps();
    for c in row.chunks_exact_mut(8) {
        let e = exp8(_mm256_add_ps(_mm256_loadu_ps(c.as_ptr()), less));
        sum = _mm256_add_ps(sum, e);
        _mm256_storeu_ps(c.as_mut_ptr(), e);
    }
    _mm256_storeu_ps(lanes.as_mut_ptr(), sum);
    let k = 1.0 / lanes.iter().sum::<f32>();
    row.iter_mut().for_each(|v| *v *= k);
}

fn gelu(x: &mut [f32]) {
    const STEP: usize = 16384;
    let (n, to) = (x.len(), Raw(x.as_mut_ptr()));
    pool::get().run(n.div_ceil(STEP), |p| unsafe { gelu_part(to.part(p * STEP, STEP.min(n - p * STEP))) });
}

/// The tanh form of GELU: x * (1 + tanh(u)) / 2 is x / (1 + exp(-2u)).
#[cfg_attr(target_arch = "x86_64", target_feature(enable = "avx2,fma"))]
unsafe fn gelu_part(x: &mut [f32]) {
    const K: f32 = -2.0 * 0.797_884_6;
    let mut it = x.chunks_exact_mut(8);
    for c in &mut it {
        let v = _mm256_loadu_ps(c.as_ptr());
        let cube = _mm256_fmadd_ps(_mm256_mul_ps(v, v), _mm256_set1_ps(0.044715), _mm256_set1_ps(1.0));
        let e = _mm256_add_ps(exp8(_mm256_mul_ps(_mm256_mul_ps(v, cube), _mm256_set1_ps(K))), _mm256_set1_ps(1.0));
        let mut d = [0f32; 8];
        _mm256_storeu_ps(d.as_mut_ptr(), e);
        c.iter_mut().zip(d).for_each(|(v, d)| *v /= d);
    }
    for v in it.into_remainder() {
        *v /= 1.0 + (K * *v * (1.0 + 0.044715 * *v * *v)).exp();
    }
}

fn norm(x: &[f32], y: &mut [f32], d: usize, w: &Norm) {
    let to = Raw(y.as_mut_ptr());
    pool::get().run(x.len() / d, |t| {
        let r = &x[t * d..(t + 1) * d];
        let mean = r.iter().sum::<f32>() / d as f32;
        let var = r.iter().map(|v| (v - mean) * (v - mean)).sum::<f32>() / d as f32;
        let k = 1.0 / (var + EPS).sqrt();
        for (i, o) in unsafe { to.part(t * d, d) }.iter_mut().enumerate() {
            *o = (r[i] - mean) * k * w.g[i] + w.b[i];
        }
    });
}

fn add(x: &mut [f32], y: &[f32]) {
    crate::kernels::axpy(1.0, y, x);
}

/// Where a token sits for the rotary embedding: time, row and column. Text moves
/// all three on together. A picture holds time still and counts its rows and
/// columns, and the text after it goes on from the longer side.
#[derive(Clone, Copy, Debug, PartialEq, Default)]
pub struct Track {
    shift: usize,
    last: [[u32; 3]; 3],
}

impl Track {
    pub fn text(pos: usize) -> Track {
        let at = |back: usize| [pos.saturating_sub(back) as u32; 3];
        Track { shift: 0, last: [at(3), at(2), at(1)] }
    }

    pub fn is_text(&self) -> bool {
        self.shift == 0
    }

    /// The place of the token `back` steps before the next one, 1 to 3.
    pub fn before(&self, back: usize) -> [u32; 3] {
        self.last[3 - back]
    }

    pub fn step(&mut self, pos: usize, id: u32) -> [u32; 3] {
        let at = match cell(id) {
            None => [(pos - self.shift) as u32; 3],
            Some((i, gw, gh)) => {
                let start = (pos - i.min(pos)).saturating_sub(self.shift);
                if i + 1 == gw * gh {
                    self.shift += gw * gh - gw.max(gh);
                }
                [start as u32, (start + i / gw) as u32, (start + i % gw) as u32]
            }
        };
        self.last = [self.last[1], self.last[2], at];
        at
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn walk(ids: &[u32]) -> Vec<[u32; 3]> {
        let mut t = Track::text(0);
        ids.iter().enumerate().map(|(p, &id)| t.step(p, id)).collect()
    }

    #[test]
    fn text_counts_up() {
        assert_eq!(walk(&[5, 6, 7]), vec![[0; 3], [1; 3], [2; 3]]);
    }

    #[test]
    fn pictures_count_rows_and_columns() {
        let s = reserve("track-a", 96, 64).unwrap();
        let mut ids = vec![1, 2];
        ids.extend(tokens(s));
        ids.push(3);
        ids.extend(tokens(s));
        ids.push(4);
        let want = vec![[0, 0, 0], [1, 1, 1], [2, 2, 2], [2, 2, 3], [2, 2, 4], [2, 3, 2], [2, 3, 3], [2, 3, 4], [5, 5, 5], [6, 6, 6], [6, 6, 7], [6, 6, 8], [6, 7, 6], [6, 7, 7], [6, 7, 8], [9, 9, 9]];
        assert_eq!(walk(&ids), want);
    }

    #[test]
    fn a_picture_can_be_cut_anywhere() {
        let s = reserve("track-b", 160, 96).unwrap();
        let mut ids = vec![1];
        ids.extend(tokens(s));
        ids.extend([2, 3]);
        let whole = walk(&ids);
        for cut in 1..ids.len() {
            let mut t = Track::text(0);
            let mut got: Vec<_> = ids[..cut].iter().enumerate().map(|(p, &id)| t.step(p, id)).collect();
            let mut u = t;
            got.extend(ids[cut..].iter().enumerate().map(|(p, &id)| u.step(cut + p, id)));
            assert_eq!(got, whole);
            for back in 1..=cut.min(3) {
                assert_eq!(t.before(back), whole[cut - back]);
            }
        }
    }

    #[test]
    fn equal_sizes_get_different_ids() {
        let (a, b) = (reserve("same-a", 64, 64).unwrap(), reserve("same-b", 64, 64).unwrap());
        assert_ne!(tokens(a), tokens(b));
        assert_eq!(a, reserve("same-a", 64, 64).unwrap());
        assert!(reserve("odd", 65, 64).is_err() && reserve("none", 0, 64).is_err() && reserve("huge", 32 * 1024, 32 * 1024).is_err());
    }

    #[test]
    fn multiply_matches_the_plain_sum() {
        let (n, cols, rows) = (103usize, 300usize, 48usize);
        let mut s = 7u32;
        let mut r = || {
            s = s.wrapping_mul(1664525).wrapping_add(1013904223);
            (s >> 8) as f32 / (1 << 24) as f32 - 0.5
        };
        let x: Vec<f32> = (0..n * cols).map(|_| r()).collect();
        let w: Vec<f32> = (0..rows * cols).map(|_| r()).collect();
        let mut pack = vec![0f32; rows * cols];
        for i in 0..rows {
            for c in 0..cols {
                pack[(i / NR * cols + c) * NR + i % NR] = w[i * cols + c];
            }
        }
        let mut y = vec![0f32; n * rows];
        unsafe { multiply(x.as_ptr(), cols, n, cols, pack.as_ptr(), rows / NR, y.as_mut_ptr(), rows) };
        for t in 0..n {
            for i in 0..rows {
                let want: f32 = (0..cols).map(|c| x[t * cols + c] * w[i * cols + c]).sum();
                assert!((want - y[t * rows + i]).abs() < 1e-3);
            }
        }
    }

    #[test]
    fn exp_and_softmax_are_close() {
        for i in -86..88 {
            let v = i as f32 + 0.37;
            let mut o = [0f32; 8];
            unsafe { _mm256_storeu_ps(o.as_mut_ptr(), exp8(_mm256_set1_ps(v))) };
            assert!((o[0] / v.exp() - 1.0).abs() < 2e-6, "{v}: {} {}", o[0], v.exp());
        }
        let mut row = [0.5f32; 16];
        unsafe { softmax(&mut row, 10) };
        assert!((row[0] - 0.1).abs() < 1e-6 && row[10] < 1e-30);
    }
}
