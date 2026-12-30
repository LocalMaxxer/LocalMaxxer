use super::cpu;
use super::spec::Mix;
use super::vk;
use super::General;
use std::time::Instant;

const SLOTS: usize = 3;

struct Pace {
    slow: f64,
    near: f64,
    trip: f64,
}

fn best_mix(p: &Pace, cut: usize, slots: usize, places: &dyn Fn(usize) -> usize) -> (f64, usize, usize) {
    let hop = 4e-4;
    let mut best = (p.slow * cut as f64 * 0.93, 0, 0);
    for many in 1..=slots {
        let bar = best.0 * if many > 1 { 0.97 } else { 1.0 };
        for stay in 1..=8usize {
            let groups = (cut / (stay + many)).min(places(many) / many);
            let rest = cut - groups * (stay + many);
            let t = groups as f64 * ((stay as f64 * p.slow).max(many as f64 * p.trip) + many as f64 * p.near + hop) + rest as f64 * p.slow;
            if t < best.0 && t < bar {
                best = (t, stay, many);
            }
        }
    }
    best
}

fn free_now() -> Option<u64> {
    let probe = crate::hw::probe();
    let g = probe.compute_gpu()?;
    Some(g.vram_budget_bytes?.saturating_sub(g.vram_used_bytes?))
}

impl General {
    pub fn turn_time(&mut self) -> Result<f64, String> {
        let best = |m: &mut General, n: usize, rounds: usize| -> Result<f64, String> { (0..rounds).map(|_| m.try_words(n, 1)).try_fold(f64::MAX, |a, t| Ok(a.min(t?))) };
        self.try_words(1, 1)?;
        let read = best(self, 64, 2)? / 64.0;
        Ok(800.0 * read + 300.0 * best(self, 1, 4)?)
    }

    pub fn tune(&mut self) -> Result<(), String> {
        if self.tuned {
            return Ok(());
        }
        self.tuned = true;
        let r = if std::env::var("LMX_NORELAY").is_ok() { Ok(()) } else { self.pass_layers() };
        self.learn_pace()?;
        r
    }

    fn try_words(&mut self, n: usize, want: usize) -> Result<f64, String> {
        let pos = self.pos();
        if pos + n > self.max_t {
            return Err("no room to measure".into());
        }
        let toks = vec![self.toks.last().copied().unwrap_or(1); n];
        let t = Instant::now();
        self.feed(&toks, want)?;
        let t = t.elapsed().as_secs_f64();
        self.keep(pos, 0)?;
        Ok(t)
    }

    fn learn_pace(&mut self) -> Result<(), String> {
        if !self.can_redo() || self.from_disk || self.sp.experts() {
            return Ok(());
        }
        let most = vk::FEW;
        let first = self.try_words(1, 1)?;
        let list: &[usize] = if first > 0.15 { &[1, 4, 8] } else { &[1, 2, 3, 4, 6, 8, 12, most] };
        let mut told = Vec::new();
        for n in list.iter().copied() {
            let mut t = f64::MAX;
            for _ in 0..if first > 0.15 { 1 } else { 3 } {
                t = t.min(self.try_words(n, n)?);
            }
            self.fit.time(n, t as f32);
            told.push(format!("{n}: {:.1}", t * 1e3));
        }
        crate::ipc::log("info", format!("words per round and their time in ms: {}", told.join(", ")));
        Ok(())
    }

    fn pass_layers(&mut self) -> Result<(), String> {
        if self.cut < 3 || self.from_disk || self.sp.streams > 1 || self.sp.experts() || self.sp.layers[..self.cut].iter().any(|y| !matches!(y.mix, Mix::Attn | Mix::Delta) || y.from.is_some()) {
            return Ok(());
        }
        if self.cpu.is_none() || self.card.as_ref().is_none_or(|c| c.guest.is_none()) {
            return Ok(());
        }
        let n = if self.draft.is_some() || self.next.is_some() { 4 } else { 1 };
        let (mut slow, mut near) = (f64::MAX, f64::MAX);
        for i in 0..3 {
            if i > 0 && slow * self.cut as f64 > 0.3 {
                break;
            }
            self.try_words(n, 0)?;
            slow = slow.min(self.pace[0] / self.cut as f64);
            near = near.min(self.pace[1] / (self.sp.layers.len() - self.cut).max(1) as f64);
        }
        let most = (0..self.cut).map(|l| vk::guest_bytes(&self.files, l)).max().unwrap_or(0);
        let card = self.card.as_mut().unwrap();
        let pace = Pace { slow, near, trip: card.swift()? * most as f64 };
        crate::ipc::log("info", format!("one layer takes the processor {:.1} ms, the card {:.1} ms, the way over {:.1} ms", slow * 1e3, near * 1e3, pace.trip * 1e3));
        let word = (0..self.cut).map(|l| self.sp.room_of(l, self.max_t)).max().unwrap_or(0);
        let state = |l: usize| if self.sp.layers[l].mix == Mix::Attn { 0 } else { self.sp.room_of(l, self.max_t) + (1 << 20) };
        let firm = (0..self.cut).map(state).max().unwrap_or(0);
        let empty = free_now().map(|v| v.saturating_sub(120 << 20)).unwrap_or(self.room);
        let places = |k: usize| if firm == 0 { usize::MAX } else { (empty.saturating_sub((k as u64 - 1) * most as u64) / firm) as usize };
        let fits = (1..=SLOTS).rev().find(|k| (*k as u64 - 1) * most as u64 <= self.room.max(word)).unwrap_or(1);
        let mut best = best_mix(&pace, self.cut, fits, &places);
        if best.2 == 0 {
            return Ok(());
        }
        let got = card.open_slots(best.2, most)?;
        if got < best.2 {
            best = best_mix(&pace, self.cut, got, &places);
            if best.2 == 0 {
                return Ok(());
            }
        }
        let (_, stay, many) = best;
        let mut l = stay;
        let mut why = None;
        let mut left = free_now().map(|v| v.saturating_sub(120 << 20)).unwrap_or(self.room);
        while l + many <= self.cut && why.is_none() {
            let mut group = Vec::new();
            for slot in 0..many {
                let word = self.sp.room_of(l + slot, self.max_t);
                let later = (l + slot + 1..self.cut).filter(|x| (x - l) % (stay + many) < many).map(state).sum::<u64>();
                let out = word + (1 << 20) + later > left && self.sp.layers[l + slot].mix == Mix::Attn;
                let need = if out { 0 } else { word + (1 << 20) };
                if out && crate::os::memory_status().is_some_and(|m| m.avail < word + (2 << 30)) {
                    why = Some("the memory is full".to_string());
                    break;
                }
                if need > left {
                    why = Some("the graphics memory is full".to_string());
                    break;
                }
                left -= need;
                if let Err(e) = card.enlist(&self.sp, l + slot, slot, self.cpu.as_mut().unwrap(), out) {
                    why = Some(e);
                    break;
                }
                crate::os::release(&cpu::layer_parts(&self.files, l + slot));
                self.turns[l + slot] = Some(self.groups.len());
                group.push(l + slot);
            }
            if !group.is_empty() {
                self.groups.push(group);
            }
            l += stay + many;
        }
        if self.sp.recurrent() && !self.groups.is_empty() {
            self.marks.clear();
            if let Err(e) = card.new_saves(&self.sp) {
                crate::ipc::log("info", format!("fewer places to go back to: {e}"));
            }
        }
        if let Some(g) = self.groups.first() {
            card.call(g)?;
        }
        let moved = self.groups.iter().map(|g| g.len()).sum::<usize>();
        crate::ipc::log("info", format!("{moved} of {} processor layers now pass through the card, {many} after every {stay}{}", self.cut, why.map(|e| format!(" (then: {e})")).unwrap_or_default()));
        Ok(())
    }
}
