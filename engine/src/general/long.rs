use super::cpu::{self, group, route};
use super::flow::{self, Ew, Ops, E, K, M, Q, R, X, Y, Z};
use super::hot;
use super::spec::{Ffn, Norm, Spec};
use super::triple::{self, Streams};
use super::vk::{Card, B};
use super::General;
use ash::vk;

#[derive(Clone, Copy)]
pub struct Long {
    pub x: B,
    pub m: B,
    pub y: B,
    pub z: Option<B>,
    pub ear: (vk::Buffer, *mut u8),
    pub copy: (vk::Buffer, *mut u8),
    pub soft: (u64, *mut u8),
    pub turn: (vk::Buffer, *mut u8),
    pub most: usize,
}

struct Half<'a> {
    c: &'a mut Card,
    after: bool,
    seen: bool,
    at: usize,
    long: Long,
}

const FAR: usize = 1024;

type Pick = (Vec<usize>, Vec<f32>);

fn choose(sp: &Spec, long: &Long, at: usize, n: usize, bias: &[f32]) -> Vec<Pick> {
    let rows = sp.moe.n;
    let logits = unsafe { std::slice::from_raw_parts((long.ear.1 as *const f32).add(at * rows), n * rows) };
    let parts: Vec<std::sync::Mutex<Vec<Pick>>> = (0..n.div_ceil(32)).map(|_| Default::default()).collect();
    crate::pool::get().run(parts.len(), |i| *parts[i].lock().unwrap() = (i * 32..n.min(i * 32 + 32)).map(|t| route(sp, &logits[t * rows..(t + 1) * rows], bias)).collect());
    parts.into_iter().flat_map(|p| p.into_inner().unwrap()).collect()
}

impl Half<'_> {
    fn on(&self) -> bool {
        self.seen == self.after
    }

    fn also(&mut self, slot: usize, n: usize, len: usize) {
        let from = self.c.s[slot];
        self.c.g.copy(from.b, from.o, self.long.copy.0, (self.at * len * 4) as u64, (n * len * 4) as u64);
    }

    fn tell(&mut self, sp: &Spec, n: usize) {
        let (from, rows) = (self.c.s[R], sp.moe.n);
        self.c.g.barrier();
        self.c.g.copy(from.b, from.o, self.long.ear.0, (self.at * rows * 4) as u64, (n * rows * 4) as u64);
    }
}

impl Ops for Half<'_> {
    fn has(&self, name: &str) -> bool {
        self.c.has(name)
    }

    fn mm(&mut self, w: &str, x: usize, y: usize, n: usize, wait: bool) {
        if self.on() {
            self.c.mm(w, x, y, n, wait);
        }
    }

    fn ew(&mut self, e: Ew, n: usize) {
        if self.on() {
            self.c.ew(e, n);
        }
    }

    fn norm(&mut self, nm: &Norm, x: usize, y: usize, len: usize, eps: f32, n: usize) {
        if self.on() {
            self.c.norm(nm, x, y, len, eps, n);
        }
    }

    fn attend(&mut self, sp: &Spec, l: usize, pos: usize, n: usize) {
        if self.on() {
            self.c.attend(sp, l, pos, n);
        }
    }

    fn conv(&mut self, sp: &Spec, l: usize, n: usize) {
        if self.on() {
            self.c.conv(sp, l, n);
        }
    }

    fn delta(&mut self, sp: &Spec, l: usize, n: usize) {
        if self.on() {
            self.c.delta(sp, l, n);
        }
    }

    fn side(&mut self, sp: &Spec, l: usize, n: usize) {
        if self.on() {
            self.c.side(sp, l, n);
        }
    }

    fn moe(&mut self, sp: &Spec, l: usize, n: usize, told: bool) -> Result<(), String> {
        if !self.after {
            if !told {
                super::flow::line(&mut *self.c, &format!("blk.{l}.ffn_gate_inp"), M, R, sp.moe.n, n, true);
            }
            let h = sp.hidden;
            self.c.store(self.long.x, self.at, X, n, h);
            self.c.store(self.long.m, self.at, M, n, h);
            self.also(M, n, h);
            if let Some(z) = self.long.z {
                self.c.store(z, self.at, Z, n, h);
            }
            self.tell(sp, n);
        }
        self.seen = true;
        Ok(())
    }
}

impl Streams for Half<'_> {
    fn read(&mut self, sp: &Spec, w: &str, y: usize, n: usize) {
        if self.on() {
            self.c.read(sp, w, y, n);
        }
    }

    fn write(&mut self, sp: &Spec, mix: &str, w: &str, v: usize, n: usize) {
        if self.on() {
            self.c.write(sp, mix, w, v, n);
        }
    }

    fn tapped(&mut self, sp: &Spec, l: usize, n: usize) {
        if self.on() {
            self.c.tapped(sp, l, n);
        }
    }

    fn routed(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String> {
        if !self.after {
            let (gate, down) = (format!("blk.{l}.ffn_gate_inp.weight"), format!("blk.{l}.ffn_latent_down.weight"));
            self.c.mm(&gate, Z, R, n, false);
            self.c.mm(&down, Z, Q, n, true);
            let lat = self.c.w[&down].rows;
            self.c.store(self.long.m, self.at, Q, n, lat);
            self.also(Q, n, lat);
            self.tell(sp, n);
        }
        self.seen = true;
        Ok(())
    }

    fn settle(&mut self, sp: &Spec, l: usize, n: usize) -> Result<(), String> {
        if self.on() {
            let lat = self.c.w[&format!("blk.{l}.ffn_latent_down.weight")].rows;
            self.c.norm(&Norm { w: format!("blk.{l}.ffn_routed_norm.weight"), b: None, center: false }, E, K, lat, sp.eps, n);
            self.c.mm(&format!("blk.{l}.ffn_latent_up.weight"), K, E, n, true);
        }
        Ok(())
    }
}

pub fn room(card: &mut Card, sp: &Spec, budget: u64) -> u64 {
    let many = sp.streams.max(1);
    let lat = (0..sp.layers.len()).find_map(|l| card.files.get(&format!("blk.{l}.ffn_latent_down.weight"))).map(|w| w.rows).unwrap_or(sp.hidden);
    let each = (sp.hidden * many + 2 * lat + if sp.twin { sp.hidden } else { 0 }) * 4;
    let most = ((budget / 30) as usize / each / card.batch * card.batch).min(4096);
    if most < 2 * card.batch || sp.side > 0 || std::env::var("LMX_NOLONG").is_ok() {
        return 0;
    }
    let ask = |c: &mut Card, floats: usize| c.g.arena_alloc((floats * 4) as u64).map(|(a, b, o)| B { a, b, o });
    let got = (|| -> Result<Long, String> {
        let ear = card.g.readback_buffer((most * sp.moe.n * 4) as u64)?;
        let turn = card.g.host_buffer((most * sp.ropes.iter().map(|r| r.dims).sum::<usize>().max(1) * 4) as u64)?;
        let copy = card.g.readback_buffer((most * lat * 4) as u64)?;
        let soft = card.g.host_buffer((most * lat * 4) as u64)?;
        Ok(Long { copy: (copy.1, copy.2), soft: (soft.0, soft.2), ear: (ear.1, ear.2), turn: (turn.1, turn.2), x: ask(card, most * sp.hidden * many)?, m: ask(card, most * lat)?, y: ask(card, most * lat)?, z: if sp.twin { Some(ask(card, most * sp.hidden)?) } else { None }, most })
    })();
    match got {
        Ok(l) => {
            card.long = Some(l);
            (most * each) as u64
        }
        Err(_) => 0,
    }
}

impl General {
    pub fn long(&self) -> usize {
        match &self.card {
            Some(c) if self.cut == 0 && self.draft.as_ref().is_none_or(|d| d.reads) => c.long.map(|l| l.most).unwrap_or(0),
            _ => 0,
        }
    }

    pub fn feed_long(&mut self, toks: &[u32], tick: &mut dyn FnMut(usize) -> bool) -> Result<bool, String> {
        let (pos, n) = (self.pos(), toks.len());
        if pos + n > self.max_t {
            return Err("The chat is longer than the context length.".into());
        }
        let x = self.embed(toks);
        let sp = &self.sp;
        let many = sp.streams.max(1);
        let wide_x = sp.hidden * many;
        let files = self.files.clone();
        let c = self.card.as_mut().unwrap();
        let long = c.long.ok_or("no room for long texts")?;
        hot::make_room(c, sp, self.marks.iter().map(|m| m.len()).max().unwrap_or(0).max(pos + n))?;
        c.g.upload(long.x.b, long.x.o, unsafe { std::slice::from_raw_parts(x.as_ptr() as *const u8, x.len() * 4) })?;
        let batch = c.batch;
        c.turns(sp, long.turn.1, pos, n);
        let pieces: Vec<(usize, usize)> = (0..n).step_by(batch).map(|at| (at, (n - at).min(batch))).collect();
        let first = n.saturating_sub(FAR);
        if let Some((many, None)) = c.ears.as_ref().map(|e| (e.many * e.h, e.far)) {
            let b = c.g.readback_buffer((FAR * many * 4) as u64)?;
            c.ears.as_mut().unwrap().far = Some((b.1, FAR));
        }
        let ear = |c: &mut Card, at: Option<usize>| {
            if let Some(e) = c.ears.as_mut() {
                e.at = at.map(|at| (at, first));
            }
        };
        for l in 0..sp.layers.len() {
            let wide = |name: &str| cpu::wide_of(&files, l, name);
            let moe = sp.layers[l].ffn == Ffn::Moe;
            let lat = files.get(&format!("blk.{l}.ffn_latent_down.weight")).map(|w| w.rows).unwrap_or(sp.hidden);
            if !moe {
                for (at, m) in pieces.iter().copied() {
                    ear(c, Some(at));
                    c.turn_to(sp, long.turn.0, n, at, m);
                    c.fetch(long.x, at, X, m, wide_x);
                    if many > 1 { triple::layer(c, sp, l, &wide, pos + at, m)? } else { flow::layer(c, sp, l, &wide, pos + at, m)? }
                    c.store(long.x, at, X, m, wide_x);
                    c.g.pass_on()?;
                }
            } else {
                let mut picks = Vec::with_capacity(n);
                let bias = files.get(&format!("blk.{l}.exp_probs_b.bias")).map(|w| w.to_vec()).unwrap_or_default();
                for (i, (at, m)) in pieces.iter().copied().enumerate() {
                    c.g.begin();
                    if i >= 2 {
                        picks.append(&mut choose(sp, &long, pieces[i - 2].0, pieces[i - 2].1, &bias));
                    }
                    if many == 1 {
                        c.turn_to(sp, long.turn.0, n, at, m);
                    }
                    c.fetch(long.x, at, X, m, wide_x);
                    let mut o = Half { c: &mut *c, after: false, seen: false, at, long };
                    if many > 1 { triple::layer(&mut o, sp, l, &wide, pos + at, m)? } else { flow::layer(&mut o, sp, l, &wide, pos + at, m)? }
                    c.g.pass_on()?;
                }
                c.g.calm()?;
                for (at, m) in &pieces[pieces.len().saturating_sub(2)..] {
                    picks.append(&mut choose(sp, &long, *at, *m, &bias));
                }
                cpu::weigh(&files, l, &mut picks);
                let tray = hot::Tray { x: unsafe { std::slice::from_raw_parts(long.copy.1 as *const f32, n * lat) }, y: long.soft };
                hot::flood(c, sp, l, group(&picks), long.m, lat, lat, n, long.y, tray)?;
                for (at, m) in pieces.iter().copied() {
                    c.g.begin();
                    c.fetch(long.x, at, X, m, wide_x);
                    if many > 1 {
                        c.turn_to(sp, long.turn.0, n, at, m);
                        c.fetch(long.y, at, E, m, lat);
                    } else {
                        c.fetch(long.m, at, M, m, lat);
                        c.fetch(long.y, at, Y, m, lat);
                    }
                    if let Some(z) = long.z {
                        c.fetch(z, at, Z, m, sp.hidden);
                    }
                    ear(c, Some(at));
                    let mut o = Half { c: &mut *c, after: true, seen: false, at, long };
                    if many > 1 { triple::layer(&mut o, sp, l, &wide, pos + at, m)? } else { flow::layer(&mut o, sp, l, &wide, pos + at, m)? }
                    c.store(long.x, at, X, m, wide_x);
                    c.g.pass_on()?;
                }
            }
            if !tick(n * (l + 1) / sp.layers.len()) {
                ear(c, None);
                c.g.calm()?;
                if sp.recurrent() {
                    c.clear(sp)?;
                    self.toks.clear();
                    self.draft.iter_mut().for_each(|d| d.forget());
                }
                return Ok(false);
            }
        }
        c.g.calm()?;
        ear(c, None);
        if let Some(d) = self.draft.as_mut() {
            let (far, feat, row) = c.ears.as_ref().map(|e| (e.far.unwrap().0, e.feat, (e.many * e.h * 4) as u64)).unwrap();
            for at in (first..n).step_by(batch) {
                let m = (n - at).min(batch);
                c.g.begin();
                c.g.copy(far, (at - first) as u64 * row, feat.b, feat.o, m as u64 * row);
                c.fetch(long.x, at, X, m, wide_x);
                c.end_of(sp, m, m);
                c.listen(d.taps.len() - 1, m);
                d.learn(c, pos + at, m);
                c.g.submit_wait()?;
            }
        }
        c.g.stage_done();
        if let Some(h) = c.hot.as_mut() {
            h.fresh();
        }
        self.toks.extend_from_slice(toks);
        Ok(true)
    }
}
