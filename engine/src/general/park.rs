use super::cpu::Kv;
use super::General;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;

const WORTH: usize = 256;

type Host = (Vec<Kv>, Vec<Vec<f32>>, Vec<Vec<f32>>);

struct Park {
    home: String,
    toks: Vec<u32>,
    card: Vec<Vec<u8>>,
    host: Option<Host>,
    bytes: usize,
}

static PARKS: Mutex<Vec<Park>> = Mutex::new(Vec::new());

fn most() -> usize {
    let held: usize = PARKS.lock().unwrap_or_else(|e| e.into_inner()).iter().map(|p| p.bytes).sum();
    crate::os::memory_status().map(|m| ((m.total / 24) as usize).min(m.avail.saturating_sub(400 << 20) as usize + held)).unwrap_or(256 << 20)
}

fn shared(a: &[u32], b: &[u32]) -> usize {
    a.iter().zip(b).take_while(|(a, b)| a == b).count()
}

impl General {
    fn best_park(&self, ids: &[u32]) -> usize {
        let back = self.can_go_back();
        PARKS
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .iter()
            .filter(|p| p.home == self.home && p.toks.len() + 1 < self.max_t)
            .map(|p| match shared(&p.toks, ids) {
                n if back => n.min(ids.len().saturating_sub(1)),
                n if n == p.toks.len() && n < ids.len() => n,
                _ => 0,
            })
            .max()
            .unwrap_or(0)
    }

    pub(super) fn park(&mut self) -> Result<(), String> {
        let n = self.toks.len();
        if n < WORTH || std::env::var("LMX_NOPARK").is_ok() {
            return Ok(());
        }
        {
            let mut all = PARKS.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(i) = all.iter().position(|p| p.home == self.home && p.toks == self.toks) {
                let p = all.remove(i);
                all.push(p);
                return Ok(());
            }
        }
        let list = self.card.as_ref().map(|c| c.kept(&self.sp, n)).unwrap_or_default();
        let on_host = self.cpu.as_ref().map(|c| c.kv.iter().map(|k| k.k.len() + k.v.len()).sum::<usize>() + c.conv.iter().chain(&c.state).map(|v| v.len() * 4).sum::<usize>()).unwrap_or(0);
        let bytes = list.iter().map(|x| x.1).sum::<usize>() + on_host + n * 4;
        let room = most();
        if bytes > room {
            return Ok(());
        }
        let t0 = Instant::now();
        let card = match self.card.as_mut() {
            Some(c) => c.lift(&list)?,
            None => Vec::new(),
        };
        let host = self.cpu.as_ref().map(|c| (c.kv.clone(), c.conv.clone(), c.state.clone()));
        let mut all = PARKS.lock().unwrap_or_else(|e| e.into_inner());
        let back = self.can_go_back();
        all.retain(|p| p.home != self.home || !(back && self.toks.starts_with(&p.toks)));
        while !all.is_empty() && all.iter().map(|p| p.bytes).sum::<usize>() + bytes > room {
            all.remove(0);
        }
        all.push(Park { home: self.home.clone(), toks: self.toks.clone(), card, host, bytes });
        crate::ipc::log("info", format!("kept a chat of {n} tokens in RAM, {} MB in {:.0} ms", bytes >> 20, t0.elapsed().as_secs_f64() * 1000.0));
        Ok(())
    }

    fn unpark(&mut self, ids: &[u32], want: usize) -> Result<bool, String> {
        let back = self.can_go_back();
        let mut all = PARKS.lock().unwrap_or_else(|e| e.into_inner());
        let Some(i) = all.iter().position(|p| p.home == self.home && if back { shared(&p.toks, ids) >= want } else { p.toks.len() == want && ids.starts_with(&p.toks) }) else { return Ok(false) };
        let p = all.remove(i);
        let t0 = Instant::now();
        if let Some(c) = self.card.as_mut() {
            super::hot::make_room(c, &self.sp, p.toks.len())?;
            let list = c.kept(&self.sp, p.toks.len());
            if list.len() != p.card.len() || list.iter().zip(&p.card).any(|(a, b)| a.1 != b.len()) {
                return Ok(false);
            }
            c.lower(&list, &p.card)?;
        }
        if let (Some(c), Some((kv, conv, state))) = (self.cpu.as_mut(), p.host.as_ref()) {
            c.kv = kv.clone();
            c.conv = conv.clone();
            c.state = state.clone();
        }
        self.toks = p.toks.clone();
        self.lose_thread();
        self.lose_draft();
        crate::ipc::log("info", format!("took a chat of {} tokens back from RAM in {:.0} ms", self.toks.len(), t0.elapsed().as_secs_f64() * 1000.0));
        all.push(p);
        Ok(true)
    }

    pub(super) fn swap_chat(&mut self, ids: &[u32], live: usize) -> Result<bool, String> {
        let want = self.best_park(ids);
        let lost = self.toks.len() >= live + WORTH;
        if want > live + 128 {
            if lost {
                self.park()?;
            }
            return self.unpark(ids, want);
        }
        if lost {
            self.park()?;
        }
        Ok(false)
    }
}

const MARK: u64 = 0x4c4d_5842_4547_0004;
const LEAST: usize = 200;
const FILES: usize = 6;

fn sum_of(data: &[u8]) -> u64 {
    let mut h = 0xcbf2_9ce4_8422_2325u64 ^ data.len() as u64;
    let words = data.chunks_exact(8);
    let rest = words.remainder();
    for w in words {
        h = (h ^ u64::from_le_bytes(w.try_into().unwrap())).wrapping_mul(0x0000_0100_0000_01b3).rotate_left(23);
    }
    rest.iter().fold(h, |h, b| (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3))
}

fn floats(v: &[f32]) -> Vec<u8> {
    v.iter().flat_map(|x| x.to_le_bytes()).collect()
}

fn unfloats(v: &[u8]) -> Vec<f32> {
    v.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
}

impl General {
    fn begin_file(&self, ids: &[u32]) -> Option<PathBuf> {
        let mut all: Vec<u8> = ids.iter().flat_map(|t| t.to_le_bytes()).collect();
        for v in [self.files.t.values().map(|w| w.size()).sum::<u64>(), self.cut as u64, self.groups.iter().map(|g| g.len() as u64).sum::<u64>(), MARK] {
            all.extend(v.to_le_bytes());
        }
        Some(self.nest.as_ref()?.join(format!("begin-{:016x}.bin", sum_of(&all))))
    }

    pub fn open_begin(&mut self, ids: &[u32]) -> bool {
        let Some(file) = self.begin_file(ids).filter(|f| f.is_file()) else { return false };
        let t0 = Instant::now();
        match self.read_begin(&file, ids) {
            Ok(()) => {
                crate::ipc::log("info", format!("opened a saved start of {} tokens in {:.0} ms", ids.len(), t0.elapsed().as_secs_f64() * 1000.0));
                true
            }
            Err(e) => {
                crate::ipc::log("info", format!("saved start not used: {e}"));
                let _ = std::fs::remove_file(&file);
                false
            }
        }
    }

    fn read_begin(&mut self, file: &std::path::Path, ids: &[u32]) -> Result<(), String> {
        let mut raw = Vec::new();
        std::fs::File::open(file).and_then(|mut f| f.read_to_end(&mut raw)).map_err(|e| e.to_string())?;
        if raw.len() < 32 {
            return Err("too short".into());
        }
        let (data, tail) = raw.split_at(raw.len() - 8);
        if sum_of(data) != u64::from_le_bytes(tail.try_into().unwrap()) {
            return Err("damaged".into());
        }
        let mut at = 0;
        let mut num = || {
            let v = data.get(at..at + 8).map(|b| u64::from_le_bytes(b.try_into().unwrap()) as usize);
            at += 8;
            v.ok_or("too short")
        };
        if num()? as u64 != MARK || num()? != ids.len() {
            return Err("another model".into());
        }
        let (on_card, many) = (num()?, num()?);
        let lens = (0..many).map(|_| num()).collect::<Result<Vec<usize>, _>>()?;
        let mut parts = Vec::new();
        for n in lens {
            parts.push(data.get(at..at + n).ok_or("too short")?.to_vec());
            at += n;
        }
        let host = parts.split_off(on_card.min(parts.len()));
        let list = match self.card.as_mut() {
            Some(c) => {
                super::hot::make_room(c, &self.sp, ids.len())?;
                c.kept(&self.sp, ids.len())
            }
            None => Vec::new(),
        };
        let layers = self.cpu.as_ref().map(|c| c.kv.len()).unwrap_or(0);
        if list.len() != parts.len() || list.iter().zip(&parts).any(|(a, b)| a.1 != b.len()) || host.len() != 4 * layers {
            return Err("another shape".into());
        }
        if let Some(c) = self.card.as_mut() {
            c.lower(&list, &parts)?;
        }
        if let Some(c) = self.cpu.as_mut() {
            for (l, p) in host.chunks(4).enumerate() {
                c.kv[l] = Kv { k: p[0].clone(), v: p[1].clone() };
                c.conv[l] = unfloats(&p[2]);
                c.state[l] = unfloats(&p[3]);
            }
        }
        self.toks = ids.to_vec();
        self.lose_thread();
        self.lose_draft();
        Ok(())
    }

    pub fn write_begin(&mut self) {
        let ids = self.toks.clone();
        let Some(file) = self.begin_file(&ids).filter(|f| ids.len() >= LEAST && !f.exists()) else { return };
        let list = self.card.as_ref().map(|c| c.kept(&self.sp, ids.len())).unwrap_or_default();
        let on_card = list.len();
        let mut parts = match self.card.as_mut().map(|c| c.lift(&list)) {
            Some(Ok(p)) => p,
            Some(Err(_)) => return,
            None => Vec::new(),
        };
        if let Some(c) = self.cpu.as_ref() {
            for l in 0..c.kv.len() {
                parts.extend([c.kv[l].k.clone(), c.kv[l].v.clone(), floats(&c.conv[l]), floats(&c.state[l])]);
            }
        }
        std::thread::spawn(move || {
            let mut out: Vec<u8> = Vec::new();
            for v in [MARK as usize, ids.len(), on_card, parts.len()].into_iter().chain(parts.iter().map(|p| p.len())) {
                out.extend((v as u64).to_le_bytes());
            }
            parts.iter().for_each(|p| out.extend_from_slice(p));
            out.extend(sum_of(&out).to_le_bytes());
            let part = file.with_extension("part");
            let ok = std::fs::File::create(&part).and_then(|mut f| f.write_all(&out).and_then(|_| f.sync_all())).and_then(|_| std::fs::rename(&part, &file));
            if ok.is_err() {
                let _ = std::fs::remove_file(&part);
                return;
            }
            let Some(dir) = file.parent() else { return };
            let mut old: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(dir).into_iter().flatten().flatten().filter(|e| {
                let n = e.file_name().to_string_lossy().into_owned();
                n.starts_with("begin-") && n.ends_with(".bin")
            }).filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path()))).collect();
            old.sort();
            for (_, p) in old.iter().take(old.len().saturating_sub(FILES)) {
                let _ = std::fs::remove_file(p);
            }
        });
    }
}

impl Drop for General {
    fn drop(&mut self) {
        if let Err(e) = self.park() {
            crate::ipc::log("info", format!("the chat could not be kept: {e}"));
        }
    }
}
