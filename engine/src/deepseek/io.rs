use crate::gguf;
use crate::os::{open_raw, open_wide, read_at, read_many, read_spans};
use std::alloc::{alloc, dealloc, Layout};
use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, OnceLock};

const PAGE: usize = 4096;

pub static HUSH: AtomicU64 = AtomicU64::new(0);

pub struct Loft {
    pub total: usize,
    free: Mutex<Vec<(usize, usize, u64)>>,
}

impl Loft {
    pub fn new(free: Vec<(usize, usize, u64)>) -> Arc<Loft> {
        Arc::new(Loft { total: free.iter().map(|f| f.0).sum(), free: Mutex::new(free) })
    }
    pub fn take(self: &Arc<Self>, want: usize) -> Option<Aligned> {
        let mut v = self.free.lock().unwrap();
        let i = (0..v.len()).filter(|i| v[*i].0 >= want && v[*i].0 <= want + want / 32).min_by_key(|i| v[*i].0)?;
        let (cap, ptr, gpu) = v.swap_remove(i);
        Some(Aligned { ptr: ptr as *mut u8, cap, gpu, home: Some(self.clone()) })
    }
    pub fn has(&self, want: usize) -> bool {
        self.free.lock().unwrap().iter().any(|v| v.0 >= want && v.0 <= want + want / 32)
    }
    pub fn left(&self) -> usize {
        self.free.lock().unwrap().iter().map(|v| v.0).sum()
    }
}

pub struct Aligned {
    ptr: *mut u8,
    pub cap: usize,
    pub gpu: u64,
    home: Option<Arc<Loft>>,
}

unsafe impl Send for Aligned {}
unsafe impl Sync for Aligned {}

impl Aligned {
    pub fn new(cap: usize) -> Aligned {
        let cap = cap.div_ceil(PAGE).max(1) * PAGE;
        let ptr = unsafe { alloc(Layout::from_size_align(cap, PAGE).unwrap()) };
        assert!(!ptr.is_null(), "out of memory");
        Aligned { ptr, cap, gpu: 0, home: None }
    }
    pub fn slice(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.ptr, self.cap) }
    }
    pub fn slice_mut(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.ptr, self.cap) }
    }
}

impl Drop for Aligned {
    fn drop(&mut self) {
        if let Some(h) = &self.home {
            h.free.lock().unwrap_or_else(|e| e.into_inner()).push((self.cap, self.ptr as usize, self.gpu));
            return;
        }
        unsafe { dealloc(self.ptr, Layout::from_size_align(self.cap, PAGE).unwrap()) };
    }
}

#[derive(Clone, Debug)]
pub struct Tensor {
    pub ty: u32,
    pub cols: usize,
    pub rows: usize,
    pub count: usize,
    pub row_bytes: usize,
    pub file: usize,
    pub off: u64,
    pub len: u64,
}

pub const LANES: usize = 8;

pub struct Lanes {
    path: PathBuf,
    lane: [OnceLock<File>; LANES],
    wide: OnceLock<File>,
}

impl Lanes {
    pub fn new(path: &Path) -> Lanes {
        Lanes { path: path.to_path_buf(), lane: Default::default(), wide: Default::default() }
    }
    fn one<'a>(&self, at: &'a OnceLock<File>, wide: bool) -> Result<&'a File, String> {
        if at.get().is_none() {
            let f = if wide { open_wide(&self.path) } else { open_raw(&self.path) };
            let _ = at.set(f.map_err(|e| format!("cannot open {}: {e}", self.path.display()))?);
        }
        at.get().ok_or_else(|| "file handle missing".to_string())
    }
    pub fn read(&self, lane: usize, off: u64, buf: &mut [u8]) -> Result<usize, String> {
        read_at(self.one(&self.lane[lane % LANES], false)?, off, buf).map_err(|e| format!("cannot read {}: {e}", self.path.display()))
    }
    pub fn spans(&self, list: &[(u64, usize, usize)], buf: &mut [u8]) -> Result<(), String> {
        read_spans(self.one(&self.wide, true)?, list, buf)
    }
    pub fn many(&self, at: &[u64], bufs: &mut [u8]) -> Result<(), String> {
        read_many(self.one(&self.wide, true)?, at, bufs)
    }
}

pub struct Store {
    pub lanes: Vec<Lanes>,
    pub map: HashMap<String, Tensor>,
    pub meta: gguf::Gguf,
    parts: Vec<[Part; 3]>,
}

pub fn span(off: u64, len: usize) -> (u64, usize, usize) {
    let a = off / PAGE as u64 * PAGE as u64;
    let skip = (off - a) as usize;
    (a, (skip + len).div_ceil(PAGE) * PAGE, skip)
}

impl Store {
    pub fn one(file: &Path) -> Result<Store, String> {
        Store::read(vec![file.to_path_buf()])
    }

    fn read(names: Vec<PathBuf>) -> Result<Store, String> {
        let mut lanes = Vec::new();
        let mut map = HashMap::new();
        let mut meta = None;
        for p in names {
            let g = gguf::Gguf::open(&p)?;
            let i = lanes.len();
            lanes.push(Lanes::new(&p));
            for t in &g.tensors {
                let (_, blk, bsz) = gguf::type_info(t.ggml_type).ok_or_else(|| format!("{} has an unknown type", t.name))?;
                let cols = t.dims[0] as usize;
                map.insert(t.name.clone(), Tensor {
                    ty: t.ggml_type,
                    cols,
                    rows: *t.dims.get(1).unwrap_or(&1) as usize,
                    count: *t.dims.get(2).unwrap_or(&1) as usize,
                    row_bytes: cols / blk as usize * bsz as usize,
                    file: i,
                    off: g.data_offset + t.offset,
                    len: t.n_bytes,
                });
            }
            if meta.is_none() {
                meta = Some(g);
            }
        }
        Ok(Store { lanes, map, meta: meta.ok_or("no model files")?, parts: Vec::new() })
    }

    pub fn open(dir: &Path) -> Result<Store, String> {
        let mut names: Vec<PathBuf> = std::fs::read_dir(dir).map_err(|e| e.to_string())?.flatten().map(|e| e.path()).filter(|p| {
            let n = p.file_name().unwrap_or_default().to_string_lossy().to_string();
            n.contains("-of-") && n.ends_with(".gguf")
        }).collect();
        names.sort();
        let mut st = Store::read(names)?;
        for n in ["token_embd.weight", "output.weight", "output_norm.weight", "per_layer_token_embd.weight"] {
            st.find(n)?;
        }
        for l in 0..super::maths::LAYERS {
            let mut p = [Part::default(); 3];
            for (k, n) in ["gate", "up", "down"].iter().enumerate() {
                let t = st.find(&format!("blk.{l}.ffn_{n}_exps.weight"))?;
                p[k] = Part { ty: t.ty, file: t.file, off: t.off, len: t.rows * t.row_bytes, row_bytes: t.row_bytes };
            }
            st.parts.push(p);
        }
        Ok(st)
    }

    pub fn find(&self, name: &str) -> Result<&Tensor, String> {
        self.map.get(name).ok_or_else(|| format!("the model file has no {name}"))
    }

    pub fn load(&self, name: &str) -> Result<Mat, String> {
        let t = self.find(name)?.clone();
        let (a, n, skip) = span(t.off, t.len as usize);
        let mut b = Aligned::new(n);
        let mut done = 0;
        while done < n {
            let k = (n - done).min(8 << 20);
            let got = self.lanes[t.file].read(0, a + done as u64, &mut b.slice_mut()[done..done + k])?;
            if got < k && done + got < skip + t.len as usize {
                return Err(format!("{name} is not on disk yet"));
            }
            done += k;
        }
        Ok(Mat { ty: t.ty, rows: t.rows * t.count, cols: t.cols, row_bytes: t.row_bytes, skip, buf: b })
    }

    pub fn floats(&self, name: &str) -> Result<Vec<f32>, String> {
        let m = self.load(name)?;
        let mut out = vec![0f32; m.rows * m.cols];
        for r in 0..m.rows {
            crate::quant::dequantize(m.ty, m.row(r), m.cols, &mut out[r * m.cols..(r + 1) * m.cols])?;
        }
        Ok(out)
    }
}

pub struct Mat {
    pub ty: u32,
    pub rows: usize,
    pub cols: usize,
    pub row_bytes: usize,
    skip: usize,
    buf: Aligned,
}

impl Mat {
    pub fn row(&self, r: usize) -> &[u8] {
        let o = self.skip + r * self.row_bytes;
        &self.buf.slice()[o..o + self.row_bytes]
    }
    pub fn bytes(&self) -> &[u8] {
        &self.buf.slice()[self.skip..self.skip + self.rows * self.row_bytes]
    }
}

#[derive(Clone, Copy, Default, Debug)]
pub struct Part {
    pub ty: u32,
    pub file: usize,
    pub off: u64,
    pub len: usize,
    pub row_bytes: usize,
}

pub struct Expert {
    pub buf: Aligned,
    pub at: [usize; 3],
    pub part: [Part; 3],
}

impl Expert {
    pub fn piece(&self, k: usize) -> &[u8] {
        &self.buf.slice()[self.at[k]..self.at[k] + self.part[k].len]
    }
}

impl Store {
    pub fn parts(&self, l: usize, e: usize) -> [Part; 3] {
        self.parts[l].map(|p| Part { off: p.off + (e * p.len) as u64, ..p })
    }
}
