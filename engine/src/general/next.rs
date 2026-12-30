use super::flow::*;
use super::spec::{Files, Mix, Norm, Spec};
use super::vk::{Card, Gw, B};
use super::cpu::{self, Cpu};
use super::General;
use crate::model;
use std::sync::Arc;

pub struct Next {
    sp: Spec,
    l: usize,
    hidden: B,
    last: B,
    parts: B,
    pair: B,
    words: (ash::vk::Buffer, *mut u8),
    ropes: (ash::vk::Buffer, *mut u8),
    toks: Vec<u32>,
    at: usize,
    ready: bool,
    rows: usize,
    rare: f32,
}

unsafe impl Send for Next {}

fn name(l: usize, s: &str) -> String {
    format!("blk.{l}.nextn.{s}.weight")
}

pub fn cost(sp: &Spec, files: &Files, ctx: usize, batch: usize) -> u64 {
    let l = sp.layers.len();
    let Some(y) = &sp.next else { return 0 };
    let head = format!("blk.{l}.");
    let own: u64 = files.t.iter().filter(|(k, _)| k.starts_with(&head)).map(|(_, w)| w.size() + 256).sum();
    own + (2 * ctx * y.nkv * Spec::row_bytes(y.hd) + (6 * (batch + 1) + 2) * sp.hidden * 4) as u64
}

impl Next {
    pub fn load(card: &mut Card, sp: &Spec, files: &Arc<Files>) -> Result<Next, String> {
        let l = sp.layers.len();
        let mut own = sp.clone();
        own.layers.push(sp.next.clone().ok_or("nothing to look ahead with")?);
        card.load_layer(&own, l)?;
        let ask = |c: &mut Card, floats: usize| c.g.arena_alloc((floats * 4) as u64).map(|(a, b, o)| B { a, b, o });
        let (h, m) = (sp.hidden, card.batch + 1);
        let dims: usize = sp.ropes.iter().map(|r| r.dims).sum::<usize>().max(1);
        let words = card.g.host_buffer((m * h * 4) as u64)?;
        let ropes = card.g.host_buffer((m * dims * 4) as u64)?;
        let vocab = files.get("output.weight").or(files.get("token_embd.weight")).map(|w| w.rows).unwrap_or(sp.vocab);
        let rows = if vocab > 100_000 { vocab / 3 / 256 * 256 } else { vocab };
        Ok(Next { l, sp: own, hidden: ask(card, m * h)?, last: ask(card, h)?, parts: ask(card, 2 * m * h)?, pair: ask(card, 2 * m * h)?, words: (words.1, words.2), ropes: (ropes.1, ropes.2), toks: Vec::new(), at: 0, ready: false, rows, rare: 0.0 })
    }

    pub fn ready(&self) -> bool {
        self.ready
    }

    pub fn forget(&mut self) {
        self.toks.clear();
        self.ready = false;
    }

    pub fn keep(&mut self, n: usize) {
        self.toks.truncate(n);
    }

    pub fn heard(&mut self, card: &mut Card, toks: &[u32], pos: usize) {
        let (h, n) = (self.sp.hidden, toks.len());
        let nm = Norm { w: "output_norm.weight".into(), b: None, center: self.sp.center };
        card.norm_at(&nm, card.s[X].a, self.hidden.at(h), h, self.sp.eps, n);
        self.toks = toks.to_vec();
        self.at = pos;
        self.ready = true;
    }

    fn carry(&mut self, card: &mut Card) {
        let (h, n) = (self.sp.hidden, self.toks.len());
        if n > 0 {
            card.g.barrier();
            card.g.copy(self.hidden.b, self.hidden.o + (n * h * 4) as u64, self.hidden.b, self.hidden.o, (h * 4) as u64);
            card.g.barrier();
        }
        self.toks.clear();
    }

    pub fn flush(&mut self, card: &mut Card, files: &Files, embed: &dyn Fn(&[u32]) -> Vec<f32>) -> Result<(), String> {
        if !self.toks.is_empty() {
            let toks = self.toks.clone();
            self.pass(card, files, &embed(&toks), self.hidden, toks.len(), self.at)?;
            self.carry(card);
        }
        Ok(())
    }

    fn pass(&mut self, card: &mut Card, files: &Files, x: &[f32], from: B, n: usize, pos: usize) -> Result<(), String> {
        let (h, l, eps) = (self.sp.hidden, self.l, self.sp.eps);
        card.g.begin();
        unsafe { std::ptr::copy_nonoverlapping(x.as_ptr() as *const u8, self.words.1, x.len() * 4) };
        card.turns(&self.sp, self.ropes.1, pos, n);
        let to = card.s[X];
        card.g.barrier();
        card.g.copy(self.words.0, 0, to.b, to.o, (n * h * 4) as u64);
        card.turn_to(&self.sp, self.ropes.0, n, 0, n);
        let nm = |s: &str| Norm { w: name(l, s), b: None, center: self.sp.center };
        card.norm_at(&nm("enorm"), to.a, self.parts.a, h, eps, n);
        card.norm_at(&nm("hnorm"), from.a, self.parts.at(n * h), h, eps, n);
        card.ew_at(self.parts.a, self.parts.a, self.pair.a, n, &Ew { len: h, ..Default::default() }, [h, h, 2 * h]);
        card.ew_at(self.parts.at(n * h), self.parts.a, self.pair.at(h), n, &Ew { len: h, ..Default::default() }, [h, h, 2 * h]);
        let key = name(l, "eh_proj");
        let w = card.w[&key];
        let x = card.turned(&key, self.pair.a, 2 * h, n);
        card.mul_in(&w, x, to.a, n, 2 * h, h);
        card.g.barrier();
        let wide = |name: &str| cpu::wide_of(files, l, name);
        layer(card, &self.sp, l, &wide, pos, n)
    }

    fn say(&mut self, card: &mut Card, n: usize) -> Result<Vec<f32>, String> {
        let h = self.sp.hidden;
        let x = card.s[X].at((n - 1) * h);
        let m = card.s[M];
        card.norm_at(&Norm { w: name(self.l, "shared_head_norm"), b: None, center: self.sp.center }, x, m.a, h, self.sp.eps, 1);
        card.g.copy(m.b, m.o, self.last.b, self.last.o, (h * 4) as u64);
        let w = card.w["output.weight"];
        let rows = if self.rare > 0.06 { w.rows } else { self.rows.min(w.rows) };
        let w = Gw { rows, own: w.own.map(|o| crate::gpu::GpuWeight { rows, ..o }), ..w };
        card.line_of(&w, m.a, h)
    }

    pub fn guess(&mut self, card: &mut Card, files: &Files, embed: &dyn Fn(&[u32]) -> Vec<f32>, last: u32, pos: usize, most: usize, enough: &dyn Fn(&[f32]) -> bool) -> Result<(Vec<u32>, Vec<f32>), String> {
        let (mut out, mut sure) = (Vec::new(), Vec::new());
        let small = self.rows as u32;
        self.rare = self.rare * 0.98 + if last >= small { 0.02 } else { 0.0 };
        let mut toks = std::mem::take(&mut self.toks);
        toks.push(last);
        let n = toks.len();
        let at = pos + 1 - n;
        self.pass(card, files, &embed(&toks), self.hidden, n, at)?;
        self.toks = toks;
        self.toks.pop();
        self.carry(card);
        let mut said = self.say(card, n)?;
        loop {
            let top = model::top_of(&said, 16);
            let all: f32 = top.iter().map(|t| (t.1 - top[0].1).exp()).sum();
            out.push(top[0].0);
            sure.push(1.0 / all);
            let at = pos + out.len();
            if out.len() >= most || at + 1 >= card.max_t || enough(&sure) {
                break;
            }
            let from = self.last;
            self.pass(card, files, &embed(&out[out.len() - 1..]), from, 1, at)?;
            said = self.say(card, 1)?;
        }
        Ok((out, sure))
    }
}

pub struct Soft {
    sp: Spec,
    l: usize,
    hidden: Vec<f32>,
    last: Vec<f32>,
    toks: Vec<u32>,
    at: usize,
    ready: bool,
    rows: usize,
    rare: f32,
}

impl Soft {
    pub fn load(sp: &Spec, files: &Files) -> Result<Soft, String> {
        let mut own = sp.clone();
        own.layers.push(sp.next.clone().ok_or("nothing to look ahead with")?);
        let vocab = files.get("output.weight").or(files.get("token_embd.weight")).map(|w| w.rows).unwrap_or(sp.vocab);
        Ok(Soft { l: sp.layers.len(), hidden: vec![0.0; sp.hidden], last: Vec::new(), toks: Vec::new(), at: 0, ready: false, rows: if vocab > 100_000 { vocab / 3 / 256 * 256 } else { vocab }, rare: 0.0, sp: own })
    }

    pub fn ready(&self) -> bool {
        self.ready
    }

    pub fn forget(&mut self) {
        self.toks.clear();
        self.ready = false;
    }

    pub fn keep(&mut self, n: usize) {
        self.toks.truncate(n);
    }

    pub fn heard(&mut self, c: &mut Cpu, toks: &[u32], pos: usize) {
        let (h, n) = (self.sp.hidden, toks.len());
        self.hidden.resize((n + 1) * h, 0.0);
        let w = c.need("output_norm.weight");
        for t in 0..n {
            cpu::norm_into(&c.s[X][t * h..(t + 1) * h], &mut self.hidden[(t + 1) * h..(t + 2) * h], Some(&w), None, self.sp.center, self.sp.eps);
        }
        self.toks = toks.to_vec();
        self.at = pos;
        self.ready = true;
    }

    fn carry(&mut self) {
        let (h, n) = (self.sp.hidden, self.toks.len());
        self.hidden.copy_within(n * h..(n + 1) * h, 0);
        self.toks.clear();
    }

    pub fn flush(&mut self, c: &mut Cpu, files: &Files, embed: &dyn Fn(&[u32]) -> Vec<f32>) -> Result<(), String> {
        if !self.toks.is_empty() {
            let toks = self.toks.clone();
            let from = std::mem::take(&mut self.hidden);
            self.pass(c, files, &embed(&toks), &from, toks.len(), self.at)?;
            self.hidden = from;
            self.carry();
        }
        Ok(())
    }

    fn pass(&mut self, c: &mut Cpu, files: &Files, x: &[f32], from: &[f32], n: usize, pos: usize) -> Result<(), String> {
        let (h, l, eps) = (self.sp.hidden, self.l, self.sp.eps);
        let mut pair = vec![0f32; 2 * n * h];
        let (e, k) = (c.need(&name(l, "enorm")), c.need(&name(l, "hnorm")));
        for t in 0..n {
            let (a, b) = pair[2 * t * h..2 * (t + 1) * h].split_at_mut(h);
            cpu::norm_into(&x[t * h..(t + 1) * h], a, Some(&e), None, self.sp.center, eps);
            cpu::norm_into(&from[t * h..(t + 1) * h], b, Some(&k), None, self.sp.center, eps);
        }
        cpu::mul(&files.t[&name(l, "eh_proj")], &pair, 2 * h, n, &mut c.s[X], h);
        let kv = &mut c.kv[l];
        let row = pos * self.sp.layers[l].nkv * Spec::row_bytes(self.sp.layers[l].hd);
        kv.k.resize(row, 0);
        kv.v.resize(row, 0);
        let wide = |name: &str| cpu::wide_of(files, l, name);
        layer(c, &self.sp, l, &wide, pos, n)
    }

    fn say(&mut self, c: &mut Cpu, files: &Files, n: usize) -> Vec<f32> {
        let h = self.sp.hidden;
        let w = c.need(&name(self.l, "shared_head_norm"));
        let mut m = vec![0f32; h];
        cpu::norm_into(&c.s[X][(n - 1) * h..n * h], &mut m, Some(&w), None, self.sp.center, self.sp.eps);
        let w = files.get("output.weight").unwrap_or_else(|| files.t["token_embd.weight"]);
        let w = w.part(0, if self.rare > 0.06 { w.rows } else { self.rows.min(w.rows) });
        let mut out = vec![0f32; w.rows];
        cpu::mul(&w, &m, h, 1, &mut out, w.rows);
        self.last = m;
        out
    }

    pub fn guess(&mut self, c: &mut Cpu, files: &Files, embed: &dyn Fn(&[u32]) -> Vec<f32>, last: u32, pos: usize, most: usize, enough: &dyn Fn(&[f32]) -> bool) -> Result<(Vec<u32>, Vec<f32>), String> {
        let (mut out, mut sure) = (Vec::new(), Vec::new());
        self.rare = self.rare * 0.98 + if last >= self.rows as u32 { 0.02 } else { 0.0 };
        let mut toks = std::mem::take(&mut self.toks);
        toks.push(last);
        let n = toks.len();
        let from = std::mem::take(&mut self.hidden);
        self.pass(c, files, &embed(&toks), &from, n, pos + 1 - n)?;
        self.hidden = from;
        self.toks = toks;
        self.toks.pop();
        self.carry();
        let mut said = self.say(c, files, n);
        loop {
            let top = model::top_of(&said, 16);
            let all: f32 = top.iter().map(|t| (t.1 - top[0].1).exp()).sum();
            out.push(top[0].0);
            sure.push(1.0 / all);
            let at = pos + out.len();
            if out.len() >= most || enough(&sure) {
                break;
            }
            let from = std::mem::take(&mut self.last);
            self.pass(c, files, &embed(&out[out.len() - 1..]), &from, 1, at)?;
            said = self.say(c, files, 1);
        }
        Ok((out, sure))
    }
}

impl General {
    pub fn can_redo(&self) -> bool {
        self.can_go_back() || self.card.as_ref().is_none_or(|c| c.can_undo(&self.sp)) && self.cpu.as_ref().is_none_or(|c| c.undoes)
    }

    pub fn keep(&mut self, pos: usize, good: usize) -> Result<(), String> {
        if self.can_go_back() {
            let (next, soft) = (self.next.take(), self.soft.take());
            self.back_to(pos + good);
            (self.next, self.soft) = (next, soft);
        } else if good < self.toks.len() - pos {
            if let Some(c) = self.card.as_mut() {
                c.undo(&self.sp, good)?;
            }
            if let Some(c) = self.cpu.as_mut() {
                for l in 0..self.cut {
                    if self.turns[l].is_none() && matches!(self.sp.layers[l].mix, Mix::Delta | Mix::Conv | Mix::Triple) {
                        c.undo(&self.sp, l, good);
                    }
                }
                c.back_to(&self.sp, pos + good);
            }
            self.toks.truncate(pos + good);
            if let Some(d) = self.draft.as_mut() {
                d.back_to(pos + good);
            }
        }
        if let Some(n) = self.next.as_mut() {
            n.keep(good);
        }
        if let Some(n) = self.soft.as_mut() {
            n.keep(good);
        }
        Ok(())
    }
}
