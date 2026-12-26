use super::io::{span, Aligned, Store};
use crate::gguf::Gguf;
use std::collections::HashMap;
use std::sync::Mutex;

pub struct Engram {
    mult: Vec<i64>,
    off: Vec<u64>,
    size: Vec<u64>,
    map: Vec<u32>,
    pad: i64,
    near: Mutex<HashMap<u64, Vec<u8>>>,
}

fn ints(g: &Gguf, k: &str) -> Result<Vec<i64>, String> {
    let v = g.get(k).and_then(|v| v.as_arr()).ok_or_else(|| format!("the model file has no {k}"))?;
    Ok(v.iter().filter_map(|v| v.as_i64()).collect())
}

pub const PER: usize = 24;
pub const ED: usize = 256;
const RB: usize = 144;
const NEAR: usize = 100_000;

impl Engram {
    pub fn new(st: &Store) -> Result<Engram, String> {
        let g = &st.meta;
        let map: Vec<u32> = ints(g, "deepseek41.engram.token_map")?.iter().map(|&v| v as u32).collect();
        let pad = *map.get(2).ok_or("the n-gram map is empty")? as i64;
        Ok(Engram {
            mult: ints(g, "deepseek41.ple.layer_multipliers")?,
            off: ints(g, "deepseek41.ple.head_offsets")?.iter().map(|&v| v as u64).collect(),
            size: ints(g, "deepseek41.ple.head_vocab_sizes")?.iter().map(|&v| v as u64).collect(),
            map,
            pad,
            near: Mutex::new(HashMap::new()),
        })
    }

    pub fn ids(&self, toks: &[u32], t: usize, which: usize) -> [u64; PER] {
        let mut out = [0u64; PER];
        let m = &self.mult[which * 4..which * 4 + 4];
        let at = |s: usize| if t >= s { self.map[toks[t - s] as usize] as i64 } else { self.pad };
        let mut roll = at(0).wrapping_mul(m[0]);
        for i in 1..4 {
            roll ^= at(i).wrapping_mul(m[i]);
            for h in 0..8 {
                let k = which * PER + (i - 1) * 8 + h;
                out[(i - 1) * 8 + h] = roll.rem_euclid(self.size[k] as i64) as u64 + self.off[k];
            }
        }
        out
    }

    pub fn rows_at(&self, st: &Store, toks: &[u32], from: usize, which: usize) -> Result<Vec<f32>, String> {
        let all: Vec<u64> = (from..toks.len()).flat_map(|t| self.ids(toks, t, which)).collect();
        let mut need = all.clone();
        need.sort_unstable();
        need.dedup();
        let got = self.fetch(st, &need)?;
        let mut out = vec![0f32; all.len() * ED];
        for (i, r) in all.iter().enumerate() {
            crate::quant::dequantize(20, &got[r], ED, &mut out[i * ED..(i + 1) * ED])?;
        }
        Ok(out)
    }

    fn fetch(&self, st: &Store, need: &[u64]) -> Result<HashMap<u64, Vec<u8>>, String> {
        let t = st.find("per_layer_token_embd.weight")?;
        let mut have = HashMap::with_capacity(need.len());
        let near = || self.near.lock().unwrap_or_else(|e| e.into_inner());
        let miss: Vec<u64> = {
            let g = near();
            need.iter().copied().filter(|r| match g.get(r) {
                Some(v) => {
                    have.insert(*r, v.clone());
                    false
                }
                None => true,
            }).collect()
        };
        if miss.is_empty() {
            return Ok(have);
        }
        {
            let mut g = near();
            if g.len() > NEAR {
                g.clear();
            }
        }
        let mut b = Aligned::new(256 * 8192);
        for part in miss.chunks(256) {
            let at: Vec<(u64, usize)> = part.iter().map(|r| {
                let (a, _, skip) = span(t.off + r * RB as u64, RB);
                (a, skip)
            }).collect();
            let off: Vec<u64> = at.iter().map(|a| a.0).collect();
            st.lanes[t.file].many(&off, &mut b.slice_mut()[..part.len() * 8192])?;
            let mut g = near();
            for (i, r) in part.iter().enumerate() {
                let v = b.slice()[i * 8192 + at[i].1..i * 8192 + at[i].1 + RB].to_vec();
                g.insert(*r, v.clone());
                have.insert(*r, v);
            }
        }
        Ok(have)
    }
}
