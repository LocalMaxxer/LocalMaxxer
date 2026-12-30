use super::vk::B;
use crate::gpu::Gpu;
use ash::vk;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Sender};
use std::sync::Arc;

const DOCKS: usize = 28;

pub struct Room {
    at: *mut u8,
    len: usize,
    pub b: Option<(vk::Buffer, u64)>,
    _own: Option<Box<[u8]>>,
}

unsafe impl Send for Room {}
unsafe impl Sync for Room {}

impl std::ops::Deref for Room {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        unsafe { std::slice::from_raw_parts(self.at, self.len) }
    }
}

impl std::ops::DerefMut for Room {
    fn deref_mut(&mut self) -> &mut [u8] {
        unsafe { std::slice::from_raw_parts_mut(self.at, self.len) }
    }
}

impl Room {
    pub fn plain(len: usize) -> Room {
        let mut own = vec![0u8; len].into_boxed_slice();
        Room { at: own.as_mut_ptr(), len, b: None, _own: Some(own) }
    }

    pub fn fill(&mut self, parts: &[&[u8]]) {
        let mut off = 0;
        for p in parts {
            assert!(off + p.len() <= self.len);
            unsafe { std::ptr::copy_nonoverlapping(p.as_ptr(), self.at.add(off), p.len()) };
            off += (p.len() + 31) & !15;
        }
    }
}

#[derive(Default)]
pub struct Attic {
    halls: Vec<(vk::Buffer, usize)>,
    shut: Vec<vk::Buffer>,
    open: std::collections::HashMap<usize, (vk::Buffer, usize, u64)>,
    free: std::collections::HashMap<usize, Vec<Room>>,
}

pub const HALL: u64 = 64 << 20;

impl Attic {
    pub fn add(&mut self, b: vk::Buffer, at: *mut u8) {
        self.halls.push((b, at as usize));
    }

    pub fn take(&mut self, size: usize) -> Option<Room> {
        if let Some(r) = self.free.get_mut(&size).and_then(|v| v.pop()) {
            return Some(r);
        }
        let one = (size as u64 + 255) & !255;
        if self.open.get(&size).is_none_or(|o| o.2 + one > HALL) {
            let (b, at) = self.halls.pop()?;
            self.open.insert(size, (b, at, 0));
        }
        let o = self.open.get_mut(&size)?;
        let room = Room { at: (o.1 + o.2 as usize) as *mut u8, len: size, b: Some((o.0, o.2)), _own: None };
        o.2 += one;
        Some(room)
    }

    pub fn give(&mut self, room: Room) {
        if !room.b.is_some_and(|b| self.shut.contains(&b.0)) {
            self.free.entry(room.len).or_default().push(room);
        }
    }

    pub fn close(&mut self, b: vk::Buffer) {
        self.shut.push(b);
        self.halls.retain(|h| h.0 != b);
        self.open.retain(|_, o| o.0 != b);
        self.free.values_mut().for_each(|v| v.retain(|r| r.b.is_none_or(|x| x.0 != b)));
    }

    pub fn unused(&self) -> Option<vk::Buffer> {
        self.halls.last().map(|h| h.0)
    }

    pub fn first(&self) -> Option<(vk::Buffer, u64)> {
        self.halls.first().map(|h| (h.0, 0))
    }
}

pub enum Chore {
    Free(Room),
    Forget(Vec<&'static [u8]>),
    Copy(Load),
}

pub struct Load {
    parts: Vec<(usize, &'static [u8])>,
    to: usize,
    done: Arc<AtomicBool>,
}

pub struct Trip {
    pub layer: usize,
    pub slot: usize,
    pub expert: usize,
}

pub struct Home {
    pub layer: usize,
    pub expert: usize,
    pub room: Room,
}

enum Step {
    Ready,
    Pack(Arc<AtomicBool>),
    Ship(u32),
    Store(Arc<AtomicBool>),
}

struct Going {
    trip: Option<Trip>,
    to: B,
    parts: Vec<(usize, usize)>,
    from: Option<(vk::Buffer, u64)>,
    back: Option<Home>,
    step: Step,
}

struct Dock {
    off: u64,
    up: usize,
    down: usize,
    going: Option<Going>,
}

pub struct Porter {
    docks: Vec<Dock>,
    ups: vk::Buffer,
    downs: vk::Buffer,
    flags: (vk::Buffer, usize),
    count: u32,
    line: Option<Sender<Chore>>,
    hand: Option<std::thread::JoinHandle<()>>,
}

impl Drop for Porter {
    fn drop(&mut self) {
        self.line.take();
        if let Some(h) = self.hand.take() {
            let _ = h.join();
        }
    }
}

impl Porter {
    pub fn new(g: &mut Gpu, largest: usize) -> Result<Porter, String> {
        if !g.ports() {
            return Err("no second line to the card".into());
        }
        let flags = g.readback_buffer((DOCKS * 4) as u64)?;
        unsafe { std::ptr::write_bytes(flags.2, 0, DOCKS * 4) };
        let one = (largest as u64 + 319) & !255;
        let (_, ups, up) = g.host_buffer(one * DOCKS as u64)?;
        let (_, downs, down) = g.readback_buffer(one * DOCKS as u64)?;
        let docks = (0..DOCKS as u64).map(|i| Dock { off: i * one, up: up as usize + (i * one) as usize, down: down as usize + (i * one) as usize, going: None }).collect();
        let (line, jobs) = channel::<Chore>();
        let hand = std::thread::Builder::new()
            .name("porter".into())
            .spawn(move || {
                for j in jobs {
                    match j {
                        Chore::Free(room) => drop(room),
                        Chore::Forget(list) => crate::os::release(&list),
                        Chore::Copy(j) => {
                            for (off, data) in &j.parts {
                                unsafe { std::ptr::copy_nonoverlapping(data.as_ptr(), (j.to + off) as *mut u8, data.len()) };
                            }
                            j.done.store(true, Ordering::Release);
                        }
                    }
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Porter { docks, ups, downs, flags: (flags.1, flags.2 as usize), count: 0, line: Some(line), hand: Some(hand) })
    }

    pub fn chore(&self, c: Chore) {
        if let Some(line) = &self.line {
            let _ = line.send(c);
        }
    }

    pub fn uses(&self, b: vk::Buffer) -> bool {
        self.docks.iter().filter_map(|d| d.going.as_ref()).any(|g| g.from.is_some_and(|f| f.0 == b) || g.back.as_ref().and_then(|h| h.room.b).is_some_and(|f| f.0 == b))
    }

    pub fn free(&self) -> usize {
        self.docks.iter().filter(|d| d.going.is_none()).count()
    }

    pub fn send(&mut self, trip: Trip, to: B, parts: Vec<(usize, &'static [u8])>, from: Option<(vk::Buffer, u64)>, back: Option<Home>) -> bool {
        let (Some(d), Some(line)) = (self.docks.iter_mut().find(|d| d.going.is_none()), &self.line) else { return false };
        let done = Arc::new(AtomicBool::new(false));
        let sizes = parts.iter().map(|(o, p)| (*o, p.len())).collect();
        if from.is_some() {
            d.going = Some(Going { trip: Some(trip), to, parts: sizes, from, back, step: Step::Ready });
            return true;
        }
        if line.send(Chore::Copy(Load { parts, to: d.up, done: done.clone() })).is_err() {
            return false;
        }
        d.going = Some(Going { trip: Some(trip), to, parts: sizes, from: None, back, step: Step::Pack(done) });
        true
    }

    pub fn arrivals(&mut self, g: &mut Gpu) -> Result<(Vec<Trip>, Vec<Home>), String> {
        let (mut here, mut homes) = (Vec::new(), Vec::new());
        for (i, d) in self.docks.iter_mut().enumerate() {
            let Some(go) = d.going.as_mut() else { continue };
            if matches!(&go.step, Step::Pack(done) if done.load(Ordering::Acquire)) {
                go.step = Step::Ready;
            }
            match &go.step {
                Step::Ready => {
                    let (ups, off) = go.from.unwrap_or((self.ups, d.off));
                    let up: Vec<_> = go.parts.iter().map(|(o, n)| (ups, off + *o as u64, go.to.b, go.to.o + *o as u64, *n as u64)).collect();
                    let (downs, down_off) = go.back.as_ref().and_then(|h| h.room.b).unwrap_or((self.downs, d.off));
                    let down: Vec<_> = if go.back.is_some() { go.parts.iter().map(|(o, n)| (go.to.b, go.to.o + *o as u64, downs, down_off + *o as u64, *n as u64)).collect() } else { Vec::new() };
                    let ticket = self.count.wrapping_add(1).max(1);
                    if g.ship(&down, &up, (self.flags.0, (i * 4) as u64, ticket))? {
                        self.count = ticket;
                        go.step = Step::Ship(ticket);
                    }
                }
                Step::Ship(t) if unsafe { std::ptr::read_volatile((self.flags.1 as *const u32).add(i)) } == *t => {
                    std::sync::atomic::fence(Ordering::Acquire);
                    here.extend(go.trip.take());
                    if go.back.as_ref().is_none_or(|h| h.room.b.is_some()) {
                        homes.extend(go.back.take());
                        d.going = None;
                        continue;
                    }
                    let size = go.parts.iter().map(|(o, n)| o + n).max().unwrap_or(0);
                    let done = Arc::new(AtomicBool::new(false));
                    let sent = match (&mut go.back, &self.line) {
                        (Some(h), Some(line)) => line.send(Chore::Copy(Load { parts: vec![(0, unsafe { std::slice::from_raw_parts(d.down as *const u8, size.min(h.room.len())) })], to: h.room.as_mut_ptr() as usize, done: done.clone() })).is_ok(),
                        _ => false,
                    };
                    if sent {
                        go.step = Step::Store(done);
                    } else {
                        d.going = None;
                    }
                }
                Step::Store(done) if done.load(Ordering::Acquire) => {
                    homes.extend(go.back.take());
                    d.going = None;
                }
                _ => {}
            }
        }
        Ok((here, homes))
    }
}
