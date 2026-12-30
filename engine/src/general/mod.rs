pub mod calls;
mod cpu;
mod flow;
pub mod draft;
pub mod hot;
mod long;
mod next;
mod relay;
mod park;
mod porter;
pub mod jinja;
#[cfg(target_arch = "x86_64")]
pub mod mat;
pub mod judge;
pub mod spec;
pub mod talk;
pub mod small;
mod triple;
mod vk;

use cpu::Cpu;
use flow::{M, R, X};
use spec::{Files, Norm, Spec};
use std::path::Path;
use std::sync::Arc;
use vk::Card;

pub struct General {
    pub sp: Spec,
    files: Arc<Files>,
    cpu: Option<Cpu>,
    card: Option<Card>,
    pub cut: usize,
    pub max_t: usize,
    batch: usize,
    pub toks: Vec<u32>,
    marks: Vec<Vec<u32>>,
    tied: bool,
    pub from_disk: bool,
    pub why_slow: Option<String>,
    draft: Option<draft::Draft>,
    pub room_for: u64,
    next: Option<next::Next>,
    soft: Option<next::Soft>,
    stay: usize,
    home: String,
    pub nest: Option<std::path::PathBuf>,
    tap: Option<Tap>,
    room: u64,
    groups: Vec<Vec<usize>>,
    turns: Vec<Option<usize>>,
    tuned: bool,
    pace: [f64; 2],
    pub fit: crate::runtime::Fit,
}

struct Tap {
    after: Vec<usize>,
    got: Vec<Vec<f32>>,
}

impl Tap {
    fn wants(&self, l: usize) -> bool {
        self.after.contains(&(l + 1))
    }

    fn put(&mut self, l: usize, v: &[f32]) {
        for (a, g) in self.after.iter().zip(&mut self.got) {
            if *a == l + 1 {
                g.extend_from_slice(v);
            }
        }
    }

    fn done(&self, l: usize) -> bool {
        self.after.iter().all(|a| *a <= l + 1)
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Plan {
    pub cut: usize,
    pub guest: bool,
    pub hot: u64,
    pub vram: u64,
    pub from_disk: bool,
    pub room: u64,
}

const SPARE: u64 = 320 << 20;

fn habits(arch: &str) -> Option<&'static [u8]> {
    match arch {
        "nemochonk" => Some(include_bytes!("../../assets/nemochonk-nano-95b.use")),
        _ => None,
    }
}

pub fn plan(sp: &Spec, files: &Files, vram: u64, ram_free: u64, ctx: usize, batch: usize) -> Plan {
    let n = sp.layers.len();
    let tied = files.get("output.weight").is_none();
    let head = files.get(if tied { "token_embd.weight" } else { "output.weight" }).map(|w| w.size()).unwrap_or(0);
    let mut body = vec![0u64; n];
    let mut experts = vec![0u64; n];
    for (k, w) in &files.t {
        if let Some(l) = k.strip_prefix("blk.").and_then(|r| r.split('.').next()).and_then(|v| v.parse::<usize>().ok()).filter(|l| *l < n) {
            if cpu::is_expert(k) {
                experts[l] += w.size();
            } else {
                body[l] += w.size() + 256;
            }
        }
    }
    let base = vk::scratch_bytes(sp, files, batch) + head + SPARE;
    let mut left = vram.saturating_sub(base);
    let mut cut = n;
    let whole: u64 = body.iter().sum::<u64>() + (0..n).map(|l| sp.state_bytes(l, ctx)).sum::<u64>();
    let can = sp.side == 0 && sp.streams <= 1 && sp.layers.iter().all(|y| matches!(y.mix, spec::Mix::Attn | spec::Mix::Delta)) && !sp.experts();
    let host = (0..n).map(|l| vk::guest_bytes(files, l) as u64 + sp.state_bytes(l, ctx)).max().unwrap_or(0) + (1 << 20);
    let guest = can && whole > left && left > 2 * host;
    if guest {
        left -= host;
    }
    if vram > base {
        while cut > 0 {
            let need = body[cut - 1] + sp.room_of(cut - 1, ctx);
            if need > left {
                break;
            }
            left -= need;
            cut -= 1;
        }
    }
    if cut > sp.layers.iter().filter_map(|y| y.from).min().unwrap_or(n) {
        cut = n;
    }
    if guest && cut > 2 && cut < n {
        let want = if sp.recurrent() { host + (0..cut).map(|l| sp.room_of(l, ctx)).sum::<u64>() * 2 / 3 } else { host };
        while left < want && want < vram / 6 && cut + 1 < n {
            left += body[cut] + sp.room_of(cut, ctx);
            cut += 1;
        }
    }
    let hot = if cut == 0 && sp.experts() { left } else { 0 };
    let on_cpu: u64 = body[..cut].iter().sum::<u64>() + experts.iter().sum::<u64>().saturating_sub(hot);
    Plan { cut, guest: guest && cut > 0, hot, vram: vram.saturating_sub(left), from_disk: on_cpu > ram_free.saturating_sub(2 << 30), room: if guest { left } else { 0 } }
}

fn embed_of(files: &Files, sp: &Spec, toks: &[u32]) -> Vec<f32> {
    let h = sp.hidden;
    let k = sp.streams.max(1);
    let w = files.t["token_embd.weight"];
    let mut x = vec![0f32; toks.len() * h * k];
    for (t, tok) in toks.iter().enumerate() {
        let at = t * h * k;
        if let Some(seen) = crate::eyes::word(*tok).filter(|s| s.len() == h) {
            x[at..at + h].copy_from_slice(&seen);
            for i in 1..k {
                x.copy_within(at..at + h, at + i * h);
            }
            continue;
        }
        w.row_into((*tok as usize).min(w.rows - 1), &mut x[at..at + h]);
        let e = &mut x[at..at + h];
        if let Some(s) = sp.spin.as_ref().filter(|s| s.embed) {
            s.back(e);
        }
        if sp.embed_norm {
            let r = 1.0 / (e.iter().map(|v| v * v).sum::<f32>() / h as f32 + 1e-5).sqrt();
            e.iter_mut().for_each(|v| *v *= r);
        }
        if sp.embed_scale != 1.0 {
            e.iter_mut().for_each(|v| *v *= sp.embed_scale);
        }
        for i in 1..k {
            x.copy_within(at..at + h, at + i * h);
        }
    }
    x
}

pub fn batch_for(experts: bool, vram: Option<u64>) -> usize {
    match vram {
        Some(v) if experts && v > 6 << 30 => 512,
        Some(v) if experts && v > 3 << 30 => 256,
        _ if experts => 64,
        Some(v) if v > 5 << 30 => 256,
        _ => 128,
    }
}

impl General {
    pub fn load(path: &Path, card: Option<(usize, u64)>, extra: u64, ctx: usize, pair: Option<bool>, told: &mut dyn FnMut(f32) -> bool) -> Result<General, String> {
        let gm = spec::open(path)?;
        let mut files = Files::open(&gm)?;
        let mut sp = Spec::read(&gm, &mut files, ctx, pair)?;
        for y in &sp.layers {
            if y.mix == spec::Mix::None && y.ffn == spec::Ffn::None || y.mix == spec::Mix::Mamba {
                return Err(format!("This kind of model ({}) is not supported yet.", sp.arch));
            }
        }
        let files = Arc::new(files);
        let ctx = ctx.min(sp.ctx.max(512));
        let batch = batch_for(sp.experts(), card.map(|c| c.1.saturating_sub(extra)));
        let tied = files.get("output.weight").is_none();
        let ram = crate::os::memory_status().map(|m| m.avail).unwrap_or(8 << 30);
        let n = sp.layers.len();
        let ahead = next::cost(&sp, &files, ctx, batch);
        if sp.next.is_some() && (sp.experts() || std::env::var("LMX_NONEXT").is_ok()) {
            sp.next = None;
        }
        let mut ahead = if sp.next.is_some() { ahead } else { 0 };
        let mut room_for = if sp.next.is_some() { 0 } else { extra };
        if let Some((_, v)) = card.filter(|_| room_for > 0 && !sp.experts()) {
            let cut = |less: u64| plan(&sp, &files, v.saturating_sub(less), ram, ctx, batch).cut;
            let time = |cut: usize| (10 * cut + n - cut) as f64;
            let (all, less) = (cut(ahead), cut(ahead + room_for));
            if time(less) > 1.5 * time(all) {
                crate::ipc::log("info", format!("the drafter stays off, {} more layers on the graphics card are worth more", less - all));
                room_for = 0;
            }
        }
        ahead += room_for;
        let mut why = None;
        let mut on = None;
        let mut p = Plan { cut: n, guest: false, hot: 0, vram: 0, room: 0, from_disk: files.t.values().map(|w| w.size()).sum::<u64>() > ram.saturating_sub(2 << 30) };
        if let Some((index, vram)) = card {
            let mut less = 0u64;
            loop {
                let q = plan(&sp, &files, vram.saturating_sub(less + ahead), ram, ctx, batch);
                if q.cut == n {
                    why = Some("The graphics memory is too small for this model, so it runs on the processor.".to_string());
                    break;
                }
                match General::fill(&files, &sp, index, ctx, batch, &q, tied, room_for, told) {
                    Ok(c) => {
                        on = Some(c);
                        p = q;
                        break;
                    }
                    Err(e) if e.contains("alloc") && less < 2 << 30 => {
                        crate::ipc::log("info", format!("the plan was too large for the graphics card ({e}), trying a smaller one"));
                        less += 160 << 20;
                    }
                    Err(e) => {
                        why = Some(e);
                        break;
                    }
                }
            }
        }
        crate::ipc::log("info", format!("general engine: {} · {} layers, {} on the graphics card, {:.2} GB of graphics memory, {:.2} GB for experts, from disk: {}", sp.arch, n, n - p.cut, p.vram as f64 / 1e9, p.hot as f64 / 1e9, p.from_disk));
        let mut stay = p.cut;
        if p.from_disk && !sp.experts() {
            let mut left = crate::os::memory_status().map(|m| m.avail).unwrap_or(ram).saturating_sub(3 << 30);
            stay = 0;
            while stay < p.cut {
                let need: u64 = cpu::layer_parts(&files, stay).iter().map(|b| b.len() as u64).sum::<u64>() + sp.state_bytes(stay, ctx);
                if need > left {
                    break;
                }
                left -= need;
                stay += 1;
            }
            crate::ipc::log("info", format!("{} of {} layers stay in RAM, the others are read from the drive for every word", stay, p.cut));
        }
        let mut cpu = (p.cut > 0 || on.is_none()).then(|| Cpu::new(files.clone(), &sp, batch));
        if let Some(c) = cpu.as_mut() {
            c.from_disk = p.from_disk;
            c.undoes = !p.from_disk;
        }
        let next = match on.as_mut().filter(|_| sp.next.is_some()) {
            Some(c) => next::Next::load(c, &sp, &files).map_err(|e| crate::ipc::log("info", format!("the drafting head stays off: {e}"))).ok(),
            None => None,
        };
        let soft = if sp.next.is_some() && on.is_none() && !p.from_disk { next::Soft::load(&sp, &files).ok() } else { None };
        if next.is_some() || soft.is_some() {
            crate::ipc::log("info", "turbo: this model brings its own drafting head".to_string());
        }
        Ok(General { sp, files, next, soft, cpu, card: on, cut: p.cut, max_t: ctx, batch, toks: Vec::new(), marks: Vec::new(), tied, from_disk: p.from_disk, why_slow: why, draft: None, room_for, stay, home: path.display().to_string(), nest: None, tap: None, room: p.room, groups: Vec::new(), turns: vec![None; n], tuned: false, pace: [0.0; 2], fit: crate::runtime::Fit::loose() })
    }

    #[allow(clippy::too_many_arguments)]
    fn fill(files: &Arc<Files>, sp: &Spec, index: usize, ctx: usize, batch: usize, p: &Plan, tied: bool, room_for: u64, told: &mut dyn FnMut(f32) -> bool) -> Result<Card, String> {
        let n = sp.layers.len();
        let mut c = Card::new(files.clone(), sp, index, ctx, batch)?;
        if room_for > 0 {
            c.g.arena_keep(room_for)?;
        }
        c.from_disk = p.from_disk;
        c.load_head(tied)?;
        let body = |l: usize| -> Vec<&'static [u8]> {
            let head = format!("blk.{l}.");
            files.t.iter().filter(|(k, w)| k.starts_with(&head) && !cpu::is_expert(k) && files.mapped(w)).map(|(_, w)| w.bytes()).collect()
        };
        (p.cut..(p.cut + 2).min(n)).for_each(|l| crate::os::prefetch(&body(l)));
        for l in p.cut..n {
            if l + 2 < n {
                crate::os::prefetch(&body(l + 2));
            }
            c.load_layer(sp, l)?;
            if !told((l + 1 - p.cut) as f32 / (n - p.cut) as f32) {
                return Err("stopped".into());
            }
        }
        for y in sp.layers.iter().filter(|y| y.mix == spec::Mix::Attn) {
            c.sees(y.hd);
        }
        c.find_shapes()?;
        c.make_saves(sp)?;
        if p.hot > 0 {
            hot::build(&mut c, sp, p.hot)?;
        }
        if p.guest {
            c.make_guest(sp, p.cut)?;
        }
        Ok(c)
    }

    pub fn attach(&mut self, path: &Path) -> Result<(), String> {
        if !self.can_redo() {
            return Err("this model cannot use a drafter".into());
        }
        let card = self.card.as_mut().ok_or("the drafter needs the graphics card")?;
        card.g.arena_give(self.room_for);
        let d = draft::Draft::load(card, &self.sp, path)?;
        if d.reads {
            card.ears = Some(vk::Ears { layers: d.taps.clone(), feat: d.feat, h: self.sp.hidden, many: d.taps.len(), far: None, at: None });
            if let Some(c) = self.cpu.as_mut() {
                c.ears = d.taps.iter().copied().filter(|l| *l < self.cut).collect();
            }
        }
        self.draft = Some(d);
        Ok(())
    }

    pub fn on_card(&self) -> bool {
        self.card.is_some()
    }

    pub fn may_rest(&self) -> bool {
        self.draft.is_some() && self.next.is_none() && self.soft.is_none()
    }

    pub fn drafts(&self) -> bool {
        self.next.as_ref().is_some_and(|n| n.ready()) || self.soft.as_ref().is_some_and(|n| n.ready()) || self.draft.as_ref().map(|d| d.known() == self.toks.len() && d.known() > 0).unwrap_or(false)
    }

    pub fn guess(&mut self, last: u32, many: usize, enough: &dyn Fn(&[f32]) -> bool) -> Result<(Vec<u32>, Vec<f32>), String> {
        if let Some(mut n) = self.next.take() {
            let mut card = self.card.take().ok_or("no card")?;
            let r = n.guess(&mut card, &self.files, &|t| self.embed(t), last, self.toks.len(), many.min(7), enough);
            (self.next, self.card) = (Some(n), Some(card));
            return r;
        }
        if let Some(mut n) = self.soft.take() {
            let mut cpu = self.cpu.take().ok_or("no processor part")?;
            let r = n.guess(&mut cpu, &self.files, &|t| self.embed(t), last, self.toks.len(), many.min(7), enough);
            (self.soft, self.cpu) = (Some(n), Some(cpu));
            return r;
        }
        let (Some(d), Some(c)) = (self.draft.as_mut(), self.card.as_mut()) else { return Ok((Vec::new(), Vec::new())) };
        d.guess(c, &self.files, last, many)
    }

    pub fn use_counts(&self) -> Option<Vec<f32>> {
        self.card.as_ref()?.hot.as_ref().map(|h| h.total.iter().flatten().copied().collect())
    }

    pub fn warm(&mut self, counts: Option<Vec<f32>>, told: &mut dyn FnMut(f32) -> bool) -> Result<(), String> {
        let Some(c) = self.card.as_mut().filter(|c| c.hot.is_some()) else { return Ok(()) };
        let ne = self.sp.moe.n;
        let all = ne * self.sp.layers.len();
        let known = habits(&self.sp.arch).filter(|b| b.len() == all);
        let mut v = counts.filter(|v| v.len() == all).unwrap_or_else(|| vec![0f32; all]);
        if let Some(b) = known {
            for (v, b) in v.chunks_mut(ne).zip(b.chunks(ne)) {
                let s: f32 = b.iter().map(|x| (*x as f32).powi(2)).sum::<f32>().max(1.0);
                v.iter_mut().zip(b).for_each(|(v, x)| *v += 4000.0 * (*x as f32).powi(2) / s);
            }
        }
        c.hot.as_mut().unwrap().learn(v.chunks(ne).map(|c| c.to_vec()).collect());
        hot::fill(c, &self.sp, told)
    }

    pub fn ease(&mut self) {
        if let Some(c) = self.card.as_mut() {
            hot::ease(c, &self.sp);
        }
    }

    pub fn near(&self) -> Option<Arc<hot::Near>> {
        self.card.as_ref().and_then(|c| c.hot.as_ref()).map(|h| h.near.clone())
    }

    pub fn to_ram(&self) -> Vec<(Option<(usize, usize)>, Vec<&'static [u8]>)> {
        let ne = self.sp.moe.n;
        let mut list = Vec::new();
        let mut parts: Vec<(f32, (usize, usize), Vec<&'static [u8]>)> = Vec::new();
        for l in 0..self.sp.layers.len() {
            let moe = self.sp.layers[l].ffn == spec::Ffn::Moe;
            if l < self.stay {
                let head = format!("blk.{l}.");
                list.push((None, self.files.t.iter().filter(|(k, w)| k.starts_with(&head) && !cpu::is_expert(k) && self.files.mapped(w)).map(|(_, w)| w.bytes()).collect()));
            }
            if !moe {
                continue;
            }
            let hot = self.card.as_ref().and_then(|c| c.hot.as_ref());
            for e in 0..ne {
                if hot.map(|h| h.holds(l, e)).unwrap_or(false) {
                    continue;
                }
                let own = ["ffn_gate", "ffn_up", "ffn_down"].iter().filter_map(|n| self.files.get(&format!("blk.{l}.{n}_exps.weight"))).filter(|w| self.files.mapped(w)).map(|w| w.part(e * w.rows / ne, w.rows / ne).bytes()).collect();
                parts.push((hot.map(|h| h.rank(l, e)).unwrap_or(0.0), (l, e), own));
            }
        }
        parts.sort_by(|a, b| b.0.total_cmp(&a.0));
        list.extend(parts.into_iter().map(|p| (Some(p.1), p.2)));
        list
    }

    pub fn waits(&mut self) -> Option<[f64; 4]> {
        let h = self.card.as_mut()?.hot.as_mut()?;
        Some(std::mem::take(&mut h.spent))
    }

    pub fn hit_rate(&mut self) -> Option<(f32, u64, u32, u64, u64)> {
        self.card.as_ref()?.hot.as_ref()?;
        let h = self.card.as_mut()?.hot.as_mut()?;
        let r = (h.asks > 0).then(|| (h.hits as f32 / h.asks as f32, h.cold, h.near.many(), h.trips, h.back));
        (h.asks, h.hits, h.cold, h.trips, h.back) = (0, 0, 0, 0, 0);
        r
    }

    fn embed(&self, toks: &[u32]) -> Vec<f32> {
        embed_of(&self.files, &self.sp, toks)
    }

    fn own_rows(&self, toks: &[u32]) -> Vec<f32> {
        let d = self.sp.side;
        if d == 0 {
            return Vec::new();
        }
        let all = d * self.sp.layers.len();
        let w = self.files.t["per_layer_token_embd.weight"];
        let mut own = vec![0f32; toks.len() * all];
        for (t, tok) in toks.iter().enumerate() {
            let id = if *tok >= crate::eyes::FIRST { 0 } else { *tok as usize };
            w.row_into(id.min(w.rows - 1), &mut own[t * all..(t + 1) * all]);
        }
        own.iter_mut().for_each(|v| *v *= (d as f32).sqrt());
        own
    }

    fn sides(&self, own: &[f32], x: &[f32], n: usize) -> Vec<f32> {
        let d = self.sp.side;
        if d == 0 {
            return Vec::new();
        }
        let (h, all) = (self.sp.hidden, d * self.sp.layers.len());
        let mut y = vec![0f32; n * all];
        cpu::mul(&self.files.t["per_layer_model_proj.weight"], x, h, n, &mut y, all);
        let nw = self.files.t["per_layer_proj_norm.weight"].to_vec();
        for t in 0..n {
            for l in 0..self.sp.layers.len() {
                let p = &mut y[t * all + l * d..t * all + (l + 1) * d];
                let src = p.to_vec();
                cpu::norm_into(&src, p, Some(&nw), None, false, self.sp.eps);
                p.iter_mut().zip(&own[t * all + l * d..]).for_each(|(p, o)| *p = (*p + o) * std::f32::consts::FRAC_1_SQRT_2);
            }
        }
        y
    }

    pub fn tiny(&self) -> bool {
        self.files.t.values().map(|w| (w.rows * w.cols) as u64).sum::<u64>() < 5_000_000_000
    }

    pub fn pos(&self) -> usize {
        self.toks.len()
    }

    pub fn chunk(&self) -> usize {
        self.batch
    }

    pub fn few(&self) -> usize {
        vk::FEW
    }

    pub fn can_go_back(&self) -> bool {
        !self.sp.recurrent()
    }

    pub fn feed(&mut self, toks: &[u32], want: usize) -> Result<Vec<f32>, String> {
        let n = toks.len();
        let pos = self.pos();
        assert!(n > 0 && n <= self.batch && want <= n && want <= vk::FEW);
        if pos + n > self.max_t {
            return Err("The chat is longer than the context length.".into());
        }
        let h = self.sp.hidden;
        let k = self.sp.streams.max(1);
        let mut x = self.embed(toks);
        let own = self.own_rows(toks);
        let side = if self.cpu.is_some() { self.sides(&own, &x, toks.len()) } else { Vec::new() };
        if self.soft.is_some() && self.cpu.is_some() {
            let (mut nx, mut c) = (self.soft.take().unwrap(), self.cpu.take().unwrap());
            let r = nx.flush(&mut c, &self.files, &|t| self.embed(t));
            (self.soft, self.cpu) = (Some(nx), Some(c));
            r?;
        }
        let sp = &self.sp;
        let files = self.files.clone();
        if let Some(c) = self.cpu.as_mut() {
            c.side.clone_from(&side);
            c.s[X][..n * h * k].copy_from_slice(&x);
            c.heard.clear();
            let begun = std::time::Instant::now();
            for l in 0..self.cut {
                if let Some(g) = self.turns[l] {
                    let group = &self.groups[g];
                    if group[0] != l {
                        continue;
                    }
                    let card = self.card.as_mut().unwrap();
                    card.call(group)?;
                    card.begin(sp, &c.s[X][..n * h], pos, n);
                    for (i, l) in group.iter().copied().enumerate() {
                        let wide = |name: &str| cpu::wide_of(&files, l, name);
                        flow::layer(card, sp, l, &wide, pos, n)?;
                        let tap = self.draft.as_ref().and_then(|d| Some((d, d.tap_of(l)?)));
                        let last = i + 1 == group.len();
                        if tap.is_some() || last {
                            let to = card.s[X];
                            c.s[X][..n * h].copy_from_slice(&card.hear(&[(to, n * h)])?[0]);
                            if let Some((d, t)) = tap {
                                d.put(t, n, &c.s[X]);
                            }
                            if !last {
                                card.begin(sp, &c.s[X][..n * h], pos, n);
                            }
                        }
                    }
                    card.call(&self.groups[(g + 1) % self.groups.len()])?;
                    continue;
                }
                if self.from_disk && sp.experts() && l + 1 < self.cut {
                    crate::os::prefetch(&cpu::layer_parts(&files, l + 1));
                }
                if self.stay < self.cut {
                    let next = if l == 0 { self.stay..self.stay + 2 } else if l >= self.stay { l + 2..l + 3 } else { 0..0 };
                    for k in next.filter(|k| *k < self.cut && *k > l) {
                        crate::os::prefetch(&cpu::layer_parts(&files, k));
                    }
                }
                let wide = |name: &str| cpu::wide_of(&files, l, name);
                if k > 1 {
                    triple::layer(c, sp, l, &wide, pos, n)?;
                } else {
                    flow::layer(c, sp, l, &wide, pos, n)?;
                }
                if let Some((d, t)) = self.draft.as_ref().and_then(|d| Some((d, d.tap_of(l)?))) {
                    d.put(t, n, &c.s[X]);
                }
                if l >= self.stay {
                    crate::os::release(&cpu::layer_parts(&files, l));
                }
                if let Some(t) = self.tap.as_mut().filter(|t| t.wants(l)) {
                    t.put(l, &c.s[X][..n * h * k]);
                    if t.done(l) {
                        self.toks.extend_from_slice(toks);
                        return Ok(Vec::new());
                    }
                }
            }
            self.pace[0] = begun.elapsed().as_secs_f64();
            if let Some(d) = self.draft.as_ref().filter(|d| d.reads) {
                for (l, v) in &c.heard {
                    d.put(d.taps.iter().position(|t| t == l).unwrap(), n, v);
                }
            }
            if self.card.is_some() {
                x.copy_from_slice(&c.s[X][..n * h * k]);
            }
        }
        if self.next.is_some() && self.card.is_some() {
            let (mut nx, mut c) = (self.next.take().unwrap(), self.card.take().unwrap());
            let r = nx.flush(&mut c, &files, &|t| self.embed(t));
            (self.next, self.card) = (Some(nx), Some(c));
            r?;
        }
        let sp = &self.sp;
        let begun = std::time::Instant::now();
        let mut out = Vec::new();
        if let Some(c) = self.card.as_mut() {
            hot::make_room(c, sp, self.marks.iter().map(|m| m.len()).max().unwrap_or(0).max(pos + n))?;
            c.begin(sp, &x, pos, n);
            c.lend(sp, if self.cut > 0 { &side } else { &own }, n, self.cut > 0);
            if let Some(d) = &self.draft {
                for l in 0..self.cut {
                    if let Some(t) = d.tap_of(l).or(d.taps.iter().position(|t| d.reads && *t == l)) {
                        d.send(c, t, n);
                    }
                }
                c.g.barrier();
            }
            let mut work = 0u64;
            for l in self.cut..sp.layers.len() {
                let wide = |name: &str| cpu::wide_of(&files, l, name);
                if k > 1 {
                    triple::layer(c, sp, l, &wide, pos, n)?;
                } else {
                    flow::layer(c, sp, l, &wide, pos, n)?;
                }
                if let Some((d, t)) = self.draft.as_ref().and_then(|d| Some((d, d.tap_of(l)?))) {
                    d.take(c, t, n);
                }
                if let Some(t) = self.tap.as_mut().filter(|t| t.wants(l)) {
                    let to = c.s[X];
                    t.put(l, &c.hear(&[(to, n * h * k)])?[0]);
                    if t.done(l) {
                        self.toks.extend_from_slice(toks);
                        return Ok(Vec::new());
                    }
                }
                work += (h * h * 12 * n) as u64;
                if work > 60_000_000_000 {
                    c.g.submit()?;
                    work = 0;
                }
            }
            if let Some(d) = self.draft.as_mut() {
                if d.reads && d.taps.last() == Some(&draft::LAST) {
                    c.end_of(sp, n, n);
                    c.listen(d.taps.len() - 1, n);
                }
                d.learn(c, pos, n);
            }
            if let Some(nx) = self.next.as_mut() {
                nx.heard(c, toks, pos);
            }
            if want > 0 {
                out = c.finish(sp, n, want)?;
            } else {
                c.g.submit()?;
                c.g.wait()?;
                c.g.stage_done();
            }
        } else {
            if let (Some(nx), Some(c)) = (self.soft.as_mut(), self.cpu.as_mut()) {
                nx.heard(c, toks, pos);
            }
            if want > 0 {
                out = self.head_on_cpu(n, want);
            }
        }
        self.pace[1] = begun.elapsed().as_secs_f64();
        self.toks.extend_from_slice(toks);
        let (s, cap) = (self.sp.logit_scale, self.sp.logit_cap);
        if self.card.is_none() && (s != 1.0 || cap > 0.0) {
            out.iter_mut().for_each(|v| {
                *v *= s;
                if cap > 0.0 {
                    *v = cap * (*v / cap).tanh();
                }
            });
        }
        Ok(out)
    }

    fn head_on_cpu(&mut self, n: usize, want: usize) -> Vec<f32> {
        use triple::Streams;
        let sp = &self.sp;
        let h = sp.hidden;
        let k = sp.streams.max(1);
        let c = self.cpu.as_mut().unwrap();
        let from = (n - want) * h * k;
        c.s[X].copy_within(from..from + want * h * k, 0);
        if k > 1 {
            c.read(sp, "hc_head_read.weight", M, want);
        } else {
            let x = c.s[X][..want * h].to_vec();
            c.s[M][..want * h].copy_from_slice(&x);
        }
        let name = if self.files.get("output_norm.weight").is_some() { "output_norm" } else { "token_embd_norm" };
        let nm = Norm { w: format!("{name}.weight"), b: self.files.get(&format!("{name}.bias")).map(|_| format!("{name}.bias")), center: sp.center };
        flow::Ops::norm(c, &nm, M, M, h, sp.eps, want);
        let w = self.files.t[if self.tied { "token_embd.weight" } else { "output.weight" }];
        let mut out = vec![0f32; want * w.rows];
        if let Some(s) = sp.spin.as_ref().filter(|s| s.names.contains("output.weight")) {
            c.s[M][..want * h].chunks_mut(h).for_each(|r| s.turn(r, "output.weight"));
        }
        cpu::mul(&w, &c.s[M], h, want, &mut out, w.rows);
        if self.files.get("output.bias").is_some() {
            let b = c.need("output.bias");
            for row in out.chunks_mut(w.rows) {
                row.iter_mut().zip(b.iter()).for_each(|(a, b)| *a += b);
            }
        }
        let _ = R;
        out
    }

    pub fn far(&self) -> usize {
        if self.card.as_ref().map(|c| c.guest.is_some()).unwrap_or(false) { 2048 } else { 0 }
    }

    pub fn feed_far(&mut self, toks: &[u32], tick: &mut dyn FnMut(usize) -> bool) -> Result<bool, String> {
        let pos = self.pos();
        if pos + toks.len() > self.max_t {
            return Err("The chat is longer than the context length.".into());
        }
        let h = self.sp.hidden;
        let mut x = self.embed(toks);
        let sp = &self.sp;
        let files = self.files.clone();
        let (cpu, card) = (self.cpu.as_mut().unwrap(), self.card.as_mut().unwrap());
        let total = sp.layers.len();
        let mut done = 0;
        let late = toks.len().saturating_sub(1024);
        let kept = toks.len() - late;
        let mut far: Vec<(usize, Vec<f32>)> = Vec::new();
        for l in 0..total {
            let relay = self.turns[l].is_some();
            let away = l < self.cut && !relay;
            if relay {
                card.call(&[l])?;
            }
            if l > self.stay && away {
                crate::os::release(&cpu::layer_parts(&files, l - 1));
            }
            if away {
                if l + 1 < self.cut {
                    crate::os::prefetch(&cpu::layer_parts(&files, l + 1));
                }
                card.invite(sp, l, cpu)?;
            }
            let wide = |name: &str| cpu::wide_of(&files, l, name);
            for at in (0..toks.len()).step_by(self.batch) {
                let n = (toks.len() - at).min(self.batch);
                card.begin(sp, &x[at * h..(at + n) * h], pos + at, n);
                flow::layer(card, sp, l, &wide, pos + at, n)?;
                let to = card.s[X];
                let got = card.hear(&[(to, n * h)])?;
                x[at * h..(at + n) * h].copy_from_slice(&got[0]);
            }
            if let Some(t) = self.draft.as_ref().and_then(|d| d.tap_of(l)) {
                far.push((t, x[late * h..].to_vec()));
            }
            if let Some(nx) = self.next.as_mut().filter(|_| l + 1 == total) {
                for at in (0..toks.len()).step_by(self.batch) {
                    let n = (toks.len() - at).min(self.batch);
                    card.begin(sp, &x[at * h..(at + n) * h], pos + at, n);
                    nx.heard(card, &toks[at..at + n], pos + at);
                    if at + n < toks.len() {
                        card.g.submit_wait()?;
                        nx.flush(card, &files, &|t| embed_of(&files, sp, t))?;
                    }
                    card.g.submit_wait()?;
                }
            }
            if away {
                let rb = sp.layers[l].nkv * Spec::row_bytes(sp.layers[l].hd);
                card.farewell(sp, l, pos * rb, toks.len() * rb, cpu)?;
            }
            done += 1;
            if !tick(toks.len() * done / total) {
                cpu.back_to(sp, pos);
                if sp.recurrent() {
                    cpu.reset();
                    card.clear(sp)?;
                    self.toks.clear();
                }
                return Ok(false);
            }
        }
        if let Some(d) = self.draft.as_mut() {
            for at in (0..kept).step_by(self.batch) {
                let n = (kept - at).min(self.batch);
                card.g.begin();
                for (t, x) in &far {
                    d.put(*t, n, &x[at * h..]);
                    d.send(card, *t, n);
                }
                card.g.barrier();
                d.learn(card, pos + late + at, n);
                card.g.submit_wait()?;
            }
        }
        self.toks.extend_from_slice(toks);
        Ok(true)
    }

    fn best_mark(&self, ids: &[u32], most: usize) -> Option<usize> {
        (0..self.marks.len()).filter(|i| self.marks[*i].len() <= most && ids.starts_with(&self.marks[*i])).max_by_key(|i| self.marks[*i].len())
    }

    pub fn seek(&mut self, ids: &[u32]) -> Result<usize, String> {
        let n = self.go_to(ids)?;
        crate::eyes::lay(ids);
        crate::eyes::look(&ids[n..])?;
        Ok(n)
    }

    fn go_to(&mut self, ids: &[u32]) -> Result<usize, String> {
        let same = |g: &General| g.toks.iter().zip(ids).take_while(|(a, b)| a == b).count();
        let on = same(self);
        let goes_on = on == self.toks.len() && on < ids.len();
        let live = if goes_on || self.can_go_back() { on } else { self.best_mark(ids, on).map(|i| self.marks[i].len()).unwrap_or(0) };
        self.swap_chat(ids, live)?;
        let same = same(self);
        if same == self.toks.len() && same < ids.len() {
            return Ok(same);
        }
        let most = same.min(ids.len().saturating_sub(1));
        if self.can_go_back() {
            self.back_to(most);
            return Ok(most);
        }
        let best = self.best_mark(ids, most);
        match best {
            Some(i) => {
                if let Some(c) = self.card.as_mut() {
                    c.load(&self.sp, i)?;
                }
                if let Some(c) = self.cpu.as_mut() {
                    c.load(&self.sp, i, self.marks[i].len());
                }
                if self.toks.starts_with(&self.marks[i]) {
                    let to = self.marks[i].len();
                    self.draft.iter_mut().for_each(|d| d.back_to(to));
                } else {
                    self.lose_draft();
                }
                self.toks = self.marks[i].clone();
                self.lose_thread();
            }
            None => {
                self.lose_thread();
                self.lose_draft();
                self.toks.clear();
                if let Some(c) = self.card.as_mut() {
                    c.clear(&self.sp)?;
                }
                if let Some(c) = self.cpu.as_mut() {
                    c.reset();
                }
            }
        }
        Ok(self.toks.len())
    }

    pub fn back_to(&mut self, pos: usize) {
        if pos < self.toks.len() {
            self.lose_thread();
        }
        self.toks.truncate(pos);
        if let Some(d) = self.draft.as_mut() {
            d.back_to(pos);
        }
        if let Some(c) = self.cpu.as_mut() {
            c.back_to(&self.sp, pos);
        }
    }

    fn lose_draft(&mut self) {
        self.draft.iter_mut().for_each(|d| d.forget());
    }

    fn lose_thread(&mut self) {
        self.next.iter_mut().for_each(|n| n.forget());
        self.soft.iter_mut().for_each(|n| n.forget());
    }

    pub fn mark(&mut self, slot: usize) -> Result<(), String> {
        if self.can_go_back() || self.toks.is_empty() {
            return Ok(());
        }
        while self.marks.len() <= slot {
            let i = self.marks.len();
            self.marks.push(self.toks.clone());
            if let Some(c) = self.card.as_mut() {
                c.save(&self.sp, i, self.toks.len())?;
            }
            if let Some(c) = self.cpu.as_mut() {
                c.save(i);
            }
        }
        if self.marks[slot] == self.toks {
            return Ok(());
        }
        self.marks[slot] = self.toks.clone();
        if let Some(c) = self.card.as_mut() {
            c.save(&self.sp, slot, self.toks.len())?;
        }
        if let Some(c) = self.cpu.as_mut() {
            c.save(slot);
        }
        Ok(())
    }

    pub fn marked(&self, slot: usize) -> Option<&[u32]> {
        self.marks.get(slot).map(|v| &v[..])
    }

    pub fn states(&mut self, toks: &[u32], after: &[usize]) -> Result<Vec<Vec<f32>>, String> {
        self.back_to(0);
        self.tap = Some(Tap { after: after.to_vec(), got: vec![Vec::new(); after.len()] });
        let r = toks.chunks(self.batch).try_for_each(|c| self.feed(c, 0).map(|_| ()));
        let got = self.tap.take().map(|t| t.got).unwrap_or_default();
        r.map(|_| got)
    }

    pub fn proof(&mut self, ids: &[u32]) -> Result<f32, String> {
        let vocab = self.sp.vocab;
        let (mut sum, mut n) = (0f64, 0usize);
        if self.can_go_back() {
            self.back_to(0);
        }
        for at in (0..ids.len() - 1).step_by(vk::FEW) {
            let ch = &ids[at..(at + vk::FEW).min(ids.len() - 1)];
            let lg = self.feed(ch, ch.len())?;
            for (k, row) in lg.chunks(vocab).enumerate() {
                if at + k < 4 {
                    continue;
                }
                let top = row.iter().fold(f32::MIN, |a, b| a.max(*b));
                let all: f64 = row.iter().map(|v| ((v - top) as f64).exp()).sum();
                let one = all.ln() - (row[ids[at + k + 1] as usize] - top) as f64;
                sum += one;
                n += 1;
            }
        }
        Ok((sum / n.max(1) as f64) as f32)
    }

    pub fn profile(&mut self) -> Option<String> {
        self.card.as_mut().and_then(|c| c.g.prof_report())
    }
}
