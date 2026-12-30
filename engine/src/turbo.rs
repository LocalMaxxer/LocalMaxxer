use crate::gpu::{self, Gpu, GpuWeight};
use crate::json::{self, Json};
use crate::os::MappedFile;
use ash::vk;
use std::collections::HashMap;
use std::path::Path;

pub const RING: usize = 4096;
pub const MAX_ROWS: usize = 512;

pub struct DCfg {
    pub hidden: usize,
    pub layers: usize,
    pub nh: usize,
    pub nkv: usize,
    pub hd: usize,
    pub ff: usize,
    pub block: usize,
    pub mask: u32,
    pub taps: Vec<usize>,
    pub window: usize,
    pub theta: f64,
    pub eps: f32,
    pub rank: usize,
    pub topk: usize,
    pub gsize: usize,
    pub ctaps: usize,
}

#[derive(Clone, Copy)]
pub struct Buf {
    pub a: u64,
    pub b: vk::Buffer,
}

pub struct Drafter {
    map: MappedFile,
    pub cfg: DCfg,
    pub w: HashMap<String, GpuWeight>,
    pub v: HashMap<String, u64>,
    pred: usize,
    succ: usize,
    pub s: HashMap<&'static str, Buf>,
    pub ring_k: Vec<u64>,
    pub ring_v: Vec<u64>,
    pub ring_b: Vec<vk::Buffer>,
    pub host: (u64, vk::Buffer, *mut u8),
    pub rb: (u64, vk::Buffer, *mut u8),
    pub dv: usize,
    pub mask_emb: Option<Vec<f32>>,
    pub sel: bool,
    pub conv: bool,
}

unsafe impl Send for Drafter {}
unsafe impl Sync for Drafter {}

fn bf16(b: &[u8], i: usize) -> f32 {
    f32::from_bits((u16::from_le_bytes([b[2 * i], b[2 * i + 1]]) as u32) << 16)
}

fn num(j: &Json, k: &str) -> Option<f64> {
    j.get(k).and_then(|v| v.as_f64())
}

impl Drafter {
    pub fn load(g: &mut Gpu, dir: &Path, dv: usize) -> Result<Drafter, String> {
        let cfg_txt = std::fs::read_to_string(dir.join("config.json")).map_err(|e| format!("drafter config: {e}"))?;
        let cj = json::parse(&cfg_txt)?;
        let dj = cj.get("turbo_config").or_else(|| cj.get("dflash_config")).ok_or("drafter config has no turbo_config")?;
        let taps: Vec<usize> = dj.get("target_layer_ids").and_then(|v| v.as_arr()).map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default();
        let cfg = DCfg {
            hidden: num(&cj, "hidden_size").unwrap_or(2048.0) as usize,
            layers: num(&cj, "num_hidden_layers").unwrap_or(5.0) as usize,
            nh: num(&cj, "num_attention_heads").unwrap_or(16.0) as usize,
            nkv: num(&cj, "num_key_value_heads").unwrap_or(2.0) as usize,
            hd: num(&cj, "head_dim").unwrap_or(128.0) as usize,
            ff: num(&cj, "intermediate_size").unwrap_or(6144.0) as usize,
            block: num(dj, "block_size").or_else(|| num(&cj, "block_size")).unwrap_or(8.0) as usize,
            mask: num(dj, "mask_token_id").unwrap_or(248077.0) as u32,
            taps,
            window: num(&cj, "sliding_window").unwrap_or(2048.0) as usize,
            theta: num(&cj, "rope_theta").unwrap_or(1e7),
            eps: num(&cj, "rms_norm_eps").unwrap_or(1e-6) as f32,
            rank: num(dj, "selector_rank").unwrap_or(256.0) as usize,
            topk: num(dj, "selector_top_k").unwrap_or(16.0) as usize,
            gsize: num(dj, "conv_group_size").unwrap_or(16.0) as usize,
            ctaps: num(dj, "conv_kernel_size").unwrap_or(2.0) as usize,
        };
        if cfg.taps.is_empty() || cfg.nkv == 0 || cfg.nh % cfg.nkv != 0 || !(cfg.nh / cfg.nkv == 8 || cfg.nh / cfg.nkv == 4) || cfg.hd > 128 || cfg.block > 8 {
            return Err("this drafter layout is not supported".into());
        }
        let map = MappedFile::open(&dir.join("model.safetensors"))?;
        let bytes = map.bytes();
        if bytes.len() < 8 {
            return Err("drafter file is too small".into());
        }
        let hlen = u64::from_le_bytes(bytes[0..8].try_into().unwrap()) as usize;
        if 8 + hlen > bytes.len() {
            return Err("drafter header is outside the file".into());
        }
        let header = json::parse(std::str::from_utf8(&bytes[8..8 + hlen]).map_err(|_| "drafter header is not UTF-8")?)?;
        let base = 8 + hlen;
        let Json::Obj(entries) = &header else { return Err("drafter header is not an object".into()) };
        let mut w = HashMap::new();
        let mut v = HashMap::new();
        let (mut pred, mut succ) = (usize::MAX, usize::MAX);
        let mut mask_emb = None;
        for (name, t) in entries {
            if name == "__metadata__" {
                continue;
            }
            let (es, ty) = match t.str_of("dtype") {
                Some("BF16") => (2usize, 30u32),
                Some("F32") => (4usize, 0u32),
                _ => return Err(format!("drafter tensor {name} has an unsupported type")),
            };
            let shape: Vec<usize> = t.get("shape").and_then(|s| s.as_arr()).map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default();
            let offs: Vec<usize> = t.get("data_offsets").and_then(|s| s.as_arr()).map(|a| a.iter().filter_map(|x| x.as_f64()).map(|x| x as usize).collect()).unwrap_or_default();
            if offs.len() != 2 || base + offs[1] > bytes.len() || offs[1] < offs[0] {
                return Err(format!("drafter tensor {name} has bad offsets"));
            }
            let count: usize = shape.iter().product();
            if offs[1] - offs[0] != count * es {
                return Err(format!("drafter tensor {name} has a size mismatch"));
            }
            let data = &bytes[base + offs[0]..base + offs[1]];
            if name.ends_with("predecessor_codebook") {
                pred = base + offs[0];
                continue;
            }
            if name.ends_with("successor_codebook") {
                succ = base + offs[0];
                continue;
            }
            let val = |i: usize| if es == 2 { bf16(data, i) } else { f32::from_le_bytes([data[4 * i], data[4 * i + 1], data[4 * i + 2], data[4 * i + 3]]) };
            if name == "mask_embedding" {
                mask_emb = Some((0..count).map(val).collect());
                continue;
            }
            if shape.len() == 2 && !name.ends_with("base_kernel") {
                let gw = if shape[1] % 256 == 0 {
                    let w = crate::general::spec::W { ptr: data.as_ptr(), ty, cols: shape[1], rows: shape[0], row_bytes: shape[1] * es, fold: 0 };
                    let (q, row) = crate::general::small::pack(&w, 12);
                    gpu::upload_weight(g, 12, shape[0], shape[1], row, &q)?
                } else {
                    gpu::upload_weight_q8(g, ty, shape[0], shape[1], shape[1] * es, data)?
                };
                w.insert(name.clone(), gw);
            } else {
                let f: Vec<u8> = (0..count).flat_map(|i| val(i).to_le_bytes()).collect();
                let (addr, buf, off) = g.arena_alloc(f.len() as u64)?;
                g.upload(buf, off, &f)?;
                v.insert(name.clone(), addr);
            }
        }
        let sel = pred != usize::MAX && succ != usize::MAX;
        let conv = v.contains_key("layers.0.attention_conv.base_kernel");
        if !conv && mask_emb.is_none() {
            return Err("drafter has no mask embedding".into());
        }
        let (h, ff, nkv, hd) = (cfg.hidden, cfg.ff, cfg.nkv, cfg.hd);
        let nt = cfg.taps.len();
        let mut s = HashMap::new();
        let sizes: Vec<(&'static str, usize)> = vec![
            ("taps", MAX_ROWS * nt * h),
            ("ctx", MAX_ROWS * h),
            ("ctxn", MAX_ROWS * h),
            ("kc", MAX_ROWS * nkv * hd),
            ("vc", MAX_ROWS * nkv * hd),
            ("kn", MAX_ROWS * nkv * hd),
            ("rope", MAX_ROWS * hd),
            ("x", 8 * h),
            ("res", 8 * h),
            ("hn", 8 * h),
            ("hc", 8 * h),
            ("proj", 8 * 2 * cfg.ctaps * (h / cfg.gsize)),
            ("q", 8 * cfg.nh * hd),
            ("qn", 8 * cfg.nh * hd),
            ("k", 8 * nkv * hd),
            ("v", 8 * nkv * hd),
            ("att", 8 * cfg.nh * hd),
            ("o", 8 * h),
            ("gate", 8 * ff),
            ("up", 8 * ff),
            ("act", 8 * ff),
            ("hout", 8 * h),
            ("hf", 8 * h),
            ("logits", 8 * dv),
            ("hp", 8 * cfg.rank),
        ];
        for (name, n) in sizes {
            let (a, b) = g.buffer((n * 4) as u64)?;
            s.insert(name, Buf { a, b });
        }
        let mut ring_k = Vec::new();
        let mut ring_v = Vec::new();
        let mut ring_b = Vec::new();
        for _ in 0..cfg.layers {
            for ring in [&mut ring_k, &mut ring_v] {
                let (a, b) = g.buffer((RING * nkv * hd * 4) as u64)?;
                ring.push(a);
                ring_b.push(b);
            }
        }
        let host = g.host_buffer(((8 * h + MAX_ROWS * hd) * 4) as u64)?;
        let rb = g.readback_buffer(((8 * dv + 8 * cfg.rank) * 4) as u64)?;
        Ok(Drafter { map, cfg, w, v, pred, succ, s, ring_k, ring_v, ring_b, host, rb, dv, mask_emb, sel, conv })
    }

    pub fn rope_rows(&self, pos0: usize, n: usize) -> Vec<f32> {
        let hd = self.cfg.hd;
        let half = hd / 2;
        let mut out = vec![0f32; n * hd];
        for t in 0..n {
            for i in 0..half {
                let freq = self.cfg.theta.powf(-2.0 * i as f64 / hd as f64);
                let (sn, cs) = ((pos0 + t) as f64 * freq).sin_cos();
                out[t * hd + i] = cs as f32;
                out[t * hd + half + i] = sn as f32;
            }
        }
        out
    }

    fn code(&self, off: usize, id: u32, r: usize) -> f32 {
        let b = self.map.bytes();
        let i = off + (id as usize * self.cfg.rank + r) * 2;
        f32::from_bits((u16::from_le_bytes([b[i], b[i + 1]]) as u32) << 16)
    }

    pub fn sure(&self, anchor: u32, cands: &[Vec<(u32, f32)>], hp: &[f32], said: &[u32]) -> Vec<f32> {
        let rank = if self.sel { self.cfg.rank } else { 0 };
        let mut prev = anchor;
        let mut out = Vec::with_capacity(said.len());
        for (e, cs) in cands.iter().enumerate().take(said.len()) {
            let pv: Vec<f32> = (0..rank).map(|r| self.code(self.pred, prev, r) * hp[e * rank + r]).collect();
            let sc: Vec<f32> = cs.iter().map(|&(id, u)| u + (0..rank).map(|r| pv[r] * self.code(self.succ, id, r)).sum::<f32>()).collect();
            let mx = sc.iter().cloned().fold(f32::NEG_INFINITY, f32::max);
            let all: f32 = sc.iter().map(|s| (s - mx).exp()).sum();
            out.push(cs.iter().position(|c| c.0 == said[e]).map(|i| (sc[i] - mx).exp() / all).unwrap_or(0.0));
            prev = said[e];
        }
        out
    }

    pub fn walk_sample(&self, anchor: u32, cands: &[Vec<(u32, f32)>], hp: &[f32], temp: f32, top_p: f32, rng: &mut u64) -> (Vec<u32>, Vec<Vec<(u32, f32)>>) {
        let rank = self.cfg.rank;
        let mut prev = anchor;
        let mut out = Vec::with_capacity(cands.len());
        let mut qs = Vec::with_capacity(cands.len());
        for (e, cs) in cands.iter().enumerate() {
            let rank = if self.sel { rank } else { 0 };
            let pv: Vec<f32> = (0..rank).map(|r| self.code(self.pred, prev, r) * hp[e * rank + r]).collect();
            let mut sc: Vec<(u32, f32)> = cs
                .iter()
                .map(|&(id, u)| {
                    let mut s = u;
                    for r in 0..rank {
                        s += pv[r] * self.code(self.succ, id, r);
                    }
                    (id, s)
                })
                .collect();
            sc.sort_by(|a, b| b.1.total_cmp(&a.1));
            let logits: Vec<f32> = sc.iter().map(|s| s.1).collect();
            let q: Vec<(u32, f32)> = crate::model::sample_dist(&logits, temp, logits.len(), top_p).into_iter().map(|(i, p)| (sc[i as usize].0, p)).collect();
            let t = crate::model::draw(&q, rng);
            out.push(t);
            qs.push(q);
            prev = t;
        }
        (out, qs)
    }

    pub fn walk(&self, anchor: u32, cands: &[Vec<(u32, f32)>], hp: &[f32], use_sel: bool) -> Vec<u32> {
        let rank = self.cfg.rank;
        let mut prev = anchor;
        let mut out = Vec::with_capacity(cands.len());
        for (e, cs) in cands.iter().enumerate() {
            let mut best = (f32::NEG_INFINITY, 0u32);
            let use_sel = use_sel && self.sel;
            let pv: Vec<f32> = if use_sel { (0..rank).map(|r| self.code(self.pred, prev, r) * hp[e * rank + r]).collect() } else { Vec::new() };
            for &(id, u) in cs {
                let mut s = u;
                if use_sel {
                    for r in 0..rank {
                        s += pv[r] * self.code(self.succ, id, r);
                    }
                }
                if s > best.0 {
                    best = (s, id);
                }
            }
            out.push(best.1);
            prev = best.1;
        }
        out
    }
}
