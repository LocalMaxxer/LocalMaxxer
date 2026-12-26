use super::live::{Live, Pace, VOCAB};
use super::maths;
use super::remark::Remark;
use super::scene::{Part, Scene};
use crate::gpu::MANY;
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;

const LEAST: (f32, f32) = (0.25, 0.42);
const CLEAR: f32 = 0.8;
const FREE: (f32, f32) = (0.0, 1.0);
const SHAKY: (f32, f32) = (0.6, 0.97);
const GAP: f32 = 0.8;
const SLACK: f32 = 0.3;
const FETCH: usize = 5;
const FIRM: (f32, f32) = (0.2, 9.0);
const CARE: (f32, f32) = (0.4, 9.0);
const AMID: (f32, f32) = (0.35, 9.0);
const INTRO: (usize, f32) = (160, 0.5);
const WARY: (f32, f32) = (0.76, 0.16);
const READY: f32 = 0.55;
const CERTAIN: f32 = 0.7;
const SHARD: f32 = 2.0;
const ENOUGH: (usize, usize, f32) = (40, 240, 12.0);

pub struct Dice(u64);

impl Dice {
    pub fn new(s: u64) -> Dice {
        Dice((s ^ 0x9e37_79b9_7f4a_7c15).max(1))
    }
    fn next(&mut self) -> f32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 40) as f32 / (1u64 << 24) as f32
    }
}

fn choose(lg: &[f32], ban: &[u32]) -> u32 {
    let ok = |i: usize| !ban.contains(&(i as u32));
    let (mut top, mut m) = (0usize, f32::MIN);
    for (i, x) in lg.iter().enumerate() {
        if *x > m && ok(i) {
            (top, m) = (i, *x);
        }
    }
    top as u32
}

pub struct Words {
    fresh: Vec<bool>,
    edge: Vec<u8>,
    fence: Vec<bool>,
    long: Vec<bool>,
    stop: Vec<bool>,
    asks: Vec<bool>,
    bytes: Vec<u8>,
    ends: Vec<u32>,
    like: Vec<u32>,
    sort: Vec<u8>,
    ends_rule: Vec<u32>,
}

impl Words {
    pub fn new(tok: &crate::tokenizer::Tokenizer) -> Words {
        let all = 0..tok.vocab_size() as u32;
        let fresh = all.clone().map(|k| matches!(tok.piece(k), [b' ', c, ..] if c.is_ascii_alphabetic() || *c > 127)).collect();
        let fence = all.clone().map(|k| tok.piece(k).windows(3).any(|w| w == b"```")).collect();
        let edge = all
            .map(|k| {
                let p = tok.piece(k);
                let (a, b) = (p.first().copied().unwrap_or(0), p.last().copied().unwrap_or(0));
                let part = a & 0xC0 == 0x80;
                let cut = std::str::from_utf8(p).err().map(|e| e.error_len().is_none()).unwrap_or(false);
                (a.is_ascii_alphanumeric() || part) as u8 | ((b.is_ascii_alphanumeric() || b == b'#' || cut) as u8) << 1
            })
            .collect();
        let long = (0..tok.vocab_size() as u32).map(|k| tok.piece(k).len() >= 5 && tok.piece(k)[1..].iter().all(|c| c.is_ascii_alphabetic())).collect();
        let stop = (0..tok.vocab_size() as u32).map(|k| tok.piece(k).iter().any(|c| matches!(c, b'.' | b'!' | b'?' | b'\n' | b':'))).collect();
        let asks = (0..tok.vocab_size() as u32).map(|k| tok.piece(k).contains(&b'?')).collect();
        let (mut bytes, mut ends) = (Vec::new(), vec![0u32]);
        for k in 0..tok.vocab_size() as u32 {
            bytes.extend_from_slice(tok.piece(k));
            ends.push(bytes.len() as u32);
        }
        let mut same: HashMap<Vec<u8>, u32> = HashMap::new();
        let (mut like, mut sort) = (Vec::new(), Vec::new());
        for k in 0..tok.vocab_size() as u32 {
            let low = tok.piece(k).trim_ascii().to_ascii_lowercase();
            let letters = low.iter().filter(|c| c.is_ascii_alphabetic() || **c > 127).count();
            sort.push(if letters >= 3 && letters == low.len() { 2 } else { low.iter().any(|c| c.is_ascii_alphanumeric() || *c > 127) as u8 });
            like.push(if low.is_empty() { k } else { *same.entry(low).or_insert(k) });
        }
        Words { fresh, edge, fence, long, stop, asks, bytes, ends, like, sort, ends_rule: (0..tok.vocab_size() as u32).filter(|k| tok.piece(*k).trim_ascii() == b"}").collect() }
    }
    fn piece(&self, k: u32) -> &[u8] {
        let k = k as usize;
        if k + 1 < self.ends.len() { &self.bytes[self.ends[k] as usize..self.ends[k + 1] as usize] } else { &[] }
    }
    fn find(&self, want: &[u8]) -> Option<u32> {
        (0..self.ends.len() as u32 - 1).find(|k| self.piece(*k) == want)
    }
    fn alike(&self, a: u32, b: u32) -> bool {
        a == b || matches!((self.like.get(a as usize), self.like.get(b as usize)), (Some(x), Some(y)) if x == y)
    }
    fn sort(&self, k: u32) -> u8 {
        self.sort.get(k as usize).copied().unwrap_or(1)
    }
    fn fence(&self, k: u32) -> bool {
        self.fence.get(k as usize).copied().unwrap_or(false)
    }
    fn whole(&self, k: u32) -> bool {
        self.fresh.get(k as usize).copied().unwrap_or(false)
    }
    fn joined(&self, a: u32, b: u32) -> bool {
        let side = |k: u32| self.edge.get(k as usize).copied().unwrap_or(0);
        side(a) & 2 > 0 && side(b) & 1 > 0
    }
}

fn stuck(past: &[u32]) -> Option<(u32, f32)> {
    let n = past.len();
    for p in 1..=1024.min(n / 2) {
        let r = (p..n).take_while(|i| past[n - 1 - (i - p)] == past[n - 1 - i]).count();
        let c = r / p;
        if p >= 16 && r >= p.max(32) {
            return Some((past[n - p], (5.0 * c as f32).min(16.0)));
        }
        if p >= 6 && c >= 2 {
            return Some((past[n - p], (4.0 * (c - 1) as f32).min(16.0)));
        }
        if c >= if p == 1 { 3 } else { 2 } {
            return Some((past[n - p], (1.0 + 1.5 * (c - 2) as f32).min(12.0)));
        }
    }
    None
}

fn echo(past: &[u32], from: usize, (least, weight, grow): (usize, f32, f32)) -> Vec<(u32, f32)> {
    let n = past.len();
    let mut found: Vec<(u32, usize, usize)> = Vec::new();
    for j in from + least..n {
        let r = (0..(j - from).min(32)).take_while(|i| past[j - 1 - i] == past[n - 1 - i]).count();
        if r < least {
            continue;
        }
        match found.iter_mut().find(|f| f.0 == past[j]) {
            Some(f) => {
                f.1 = f.1.max(r);
                f.2 += 1;
            }
            None => found.push((past[j], r, 1)),
        }
    }
    found.into_iter().map(|(k, r, c)| (k, (weight * grow.powi((r - least) as i32) * c.min(3) as f32).min(12.0))).collect()
}

const SPAN: usize = 8;
const VIEW: usize = 64;
const WORN: usize = 59;
const TIMES: u16 = 3;
const TAIL: usize = 64;
const CIRCLE: f32 = 0.97;
const ROW: usize = 12;
const RING: usize = 96;
const BENT: usize = 48;
const FORGET: usize = 500;
const ROUND: [usize; 4] = [40, 50, 88, 90];
const TEXT: (usize, f32, f32) = (4, 0.8, 1.75);
const BREAK: (usize, f32, f32) = (10, 1.0, 1.35);

#[derive(Default, Clone)]
struct Loops {
    next: HashMap<[u32; SPAN], Vec<(u32, u16)>>,
    seen: VecDeque<bool>,
    old: usize,
    wear: f32,
    scene: Scene,
    bits: HashSet<[u32; 3]>,
    tail: VecDeque<bool>,
    worn: usize,
}

impl Loops {
    fn key(past: &[u32]) -> Option<[u32; SPAN]> {
        past.last_chunk::<SPAN>().copied()
    }

    fn note(&mut self, past: &[u32], k: u32, words: &Words) {
        self.scene.read(words.piece(k));
        if words.fence(k) {
            self.tail.clear();
            self.worn = 0;
        }
        if let [.., a, b] = past[..] {
            let known = !self.bits.insert([a, b, k]);
            self.tail.push_back(known);
            self.worn += known as usize;
            if self.tail.len() > TAIL {
                self.worn -= self.tail.pop_front().unwrap_or(false) as usize;
            }
        }
        let Some(at) = Loops::key(past) else { return };
        let v = self.next.entry(at).or_default();
        let c = match v.iter_mut().find(|p| p.0 == k) {
            Some(p) => {
                p.1 = p.1.saturating_add(1);
                p.1
            }
            None => {
                v.push((k, 1));
                1
            }
        };
        self.seen.push_back(c > TIMES);
        self.old += (c > TIMES) as usize;
        if self.seen.len() > VIEW {
            self.old -= self.seen.pop_front().unwrap_or(false) as usize;
        }
        self.wear = if self.old >= WORN { (self.wear + 0.15).min(14.0) } else { (self.wear - 0.05).max(0.0) };
    }

    fn stale(&self) -> f32 {
        if self.tail.len() < TAIL { 0.0 } else { self.worn as f32 / TAIL as f32 }
    }

    fn markup(&self) -> bool {
        self.scene.swift() && self.stale() < CIRCLE
    }

    fn prose(&self) -> bool {
        !self.scene.code()
    }

    fn tired(&self) -> bool {
        self.wear > 0.5
    }

    fn ease(&self, past: &[u32]) -> Vec<(u32, f32)> {
        let Some(v) = Loops::key(past).and_then(|k| self.next.get(&k)) else { return Vec::new() };
        v.iter().filter(|p| p.1 >= TIMES).map(|p| (p.0, self.wear)).collect()
    }
}

fn peak(l: &[f32]) -> f32 {
    l.iter().fold(f32::MIN, |a, b| a.max(*b))
}


pub struct Writer {
    from: usize,
    past: Vec<u32>,
    at: HashMap<[u32; 3], usize>,
    sharp: bool,
    rows: HashSet<[u32; ROW]>,
    ring: VecDeque<(bool, usize)>,
    hot: usize,
    kind: usize,
    text: Vec<(u32, usize)>,
    head: usize,
    built: bool,
    remark: Remark,
    calling: bool,
    slow: usize,
    steady: usize,
    weighed: usize,
    pub slowly: bool,
    pub latin: bool,
    pub short: bool,
    pub avoid: Vec<String>,
    lines: usize,
    asked: usize,
    own: f32,
    ready: f32,
    kit: Option<usize>,
    intro: bool,
    wary: bool,
    lg: Vec<f32>,
    ban: Vec<u32>,
    dice: Dice,
    held: Option<u32>,
    queue: VecDeque<u32>,
    shut: bool,
    bends: usize,
    shy: Vec<(u32, f32)>,
    loose: bool,
    strict: bool,
    bent: usize,
    body: bool,
    luck: f32,
    turbo: bool,
    stops: Vec<u32>,
    words: Arc<Words>,
    eye: Option<f32>,
    loops: Loops,
    calm: usize,
    pub looks: u64,
    pub over: bool,
}

impl Writer {
    pub fn new(past: &[u32], lg: Vec<f32>, ban: Vec<u32>, dice: Dice, turbo: bool, stops: Vec<u32>, words: Arc<Words>) -> Writer {
        let mut w = Writer { from: past.len(), weighed: 0, slowly: false, latin: false, short: false, avoid: Vec::new(), lines: 0, past: Vec::with_capacity(past.len() + 1024), at: HashMap::new(), sharp: false, rows: HashSet::new(), ring: VecDeque::new(), hot: 0, kind: 0, text: Vec::new(), head: 0, built: false, remark: Remark::default(), calling: false, slow: 0, steady: 0, asked: 0, own: 0.8, ready: 0.0, kit: None, intro: false, wary: false, lg, ban, dice, held: None, queue: VecDeque::new(), shut: false, bends: 0, shy: Vec::new(), loose: false, strict: false, bent: 0, body: false, luck: 1.0, turbo, stops, words, eye: None, loops: Loops::default(), calm: 0, looks: 0, over: false };
        past.iter().for_each(|k| w.note(*k));
        w
    }

    pub fn resume(&mut self, said: &[u32], calm: usize, slow: usize) {
        said.iter().for_each(|k| self.note(*k));
        self.calm = self.past.len() + calm;
        self.slow = self.past.len() + slow;
        self.lines = if self.loops.scene.part == Part::Script { said.len() } else { 0 };
    }

    fn line(&self) -> String {
        let mut said: Vec<&[u8]> = Vec::new();
        for t in self.past[self.from.min(self.past.len())..].iter().rev().take(220) {
            let p = self.words.piece(*t);
            match p.iter().rposition(|b| *b == b'\n') {
                Some(i) => {
                    said.push(&p[i + 1..]);
                    break;
                }
                None => said.push(p),
            }
        }
        said.reverse();
        String::from_utf8_lossy(&said.concat()).into_owned()
    }

    fn again(&self, piece: &[u8]) -> bool {
        if self.calling || !self.loops.prose() {
            return false;
        }
        let Ok(text) = std::str::from_utf8(piece) else { return false };
        let line = if self.avoid.is_empty() { String::new() } else { self.line() };
        let word: String = text.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect();
        if !word.is_empty() && !line.contains(char::is_alphanumeric) && self.avoid.iter().any(|a| *a == word || word.len() >= 3 && a.starts_with(&word)) {
            return true;
        }
        if !text.trim_start().starts_with(|c: char| c.is_lowercase() || matches!(c, '*' | '"' | '(')) {
            return false;
        }
        let line = self.line();
        let cell = if line.trim_start().starts_with('|') { line.rsplit('|').next().unwrap_or("") } else { &line };
        line.matches('`').count() % 2 == 0 && crate::leash::repeats(cell, text)
    }

    fn strung(&self, piece: &[u8]) -> bool {
        let dash = "\u{2014}".as_bytes();
        let has = |p: &[u8], m: &[u8]| p.windows(m.len()).any(|w| w == m);
        let marks: [&[u8]; 5] = [b";", dash, b"/", b"~", b","];
        if self.calling || !self.loops.prose() || !marks.iter().any(|m| has(piece, m)) {
            return false;
        }
        let line = self.line();
        if line.matches('`').count() % 2 == 1 {
            return false;
        }
        if line.trim_start().starts_with('|') {
            let cell = line.rsplit('|').next().unwrap_or("");
            let long = cell.len() > 170;
            return has(piece, b";") && (long || cell.matches(';').count() >= 3) || has(piece, b"~") && (long || cell.matches('~').count() >= 3) || has(piece, b",") && long && !cell.ends_with(|c: char| c.is_ascii_digit()) || has(piece, b" /") && (long || cell.matches(" /").count() >= 4);
        }
        let from = [". ", "! ", "? ", ".** ", ": "].iter().filter_map(|e| line.rfind(e).map(|i| i + e.len())).max().unwrap_or(0);
        let part = &line[from..];
        if has(piece, b"~") && part.matches('~').count() >= 4 || has(piece, b";") && part.matches(';').count() >= 2 || has(piece, dash) && part.matches('\u{2014}').count() >= 2 {
            return true;
        }
        let word = part.rsplit(' ').next().unwrap_or("");
        let alias = piece.starts_with(b" /") || piece.starts_with(b"/") && part.ends_with(['"', '*', ')', '\u{201d}', ' ']) || has(piece, b"\"/") || has(piece, b"*/");
        alias && !word.contains("://") && part.matches('/').count() >= 2
    }

    fn fits(&self, k: u32) -> bool {
        let piece = self.words.piece(k);
        let twice = match self.past[..] {
            [.., a, b] => {
                let (a, b) = (self.words.piece(a), self.words.piece(b));
                a.ends_with(b"/") && b.len() < 4 && b.iter().all(u8::is_ascii_alphabetic) && piece.len() > b.len() + 1 && piece[0] == b' ' && piece[1..].starts_with(b)
            }
            _ => false,
        };
        let tail: Vec<u8> = self.past.iter().rev().take(4).flat_map(|t| self.words.piece(*t).iter().rev().copied().collect::<Vec<u8>>()).take(4).collect();
        let run = tail.iter().take_while(|b| (0x80..0xc0).contains(*b)).count();
        let need = match tail.get(run) {
            Some(b) if *b >= 0xf0 => 3usize.saturating_sub(run),
            Some(b) if *b >= 0xe0 => 2usize.saturating_sub(run),
            Some(b) if *b >= 0xc0 => 1usize.saturating_sub(run),
            _ => 0,
        };
        let goes_on = piece.first().map(|b| (0x80..0xc0).contains(b)).unwrap_or(false);
        let whole = self.stops.contains(&k) || piece.is_empty() || goes_on == (need > 0);
        let far = self.latin && piece.iter().any(|b| (0xe3..=0xed).contains(b)) && std::str::from_utf8(piece).map(crate::leash::foreign).unwrap_or(need == 0);
        whole && !twice && !far && !self.strung(piece) && !self.again(piece) && !(self.stops.contains(&k) && (self.short || self.loops.scene.unfinished())) && self.loops.scene.allows(piece)
    }

    fn choose(&mut self, l: &[f32]) -> u32 {
        let k = self.select(l);
        if self.fits(k) {
            return k;
        }
        let (open, piece) = (self.loops.scene.parens(), self.words.piece(k));
        if self.loops.scene.unclosed(piece) {
            let best = self.words.ends_rule.iter().copied().filter(|k| self.loops.scene.allows(self.words.piece(*k))).max_by(|a, b| l[*a as usize].total_cmp(&l[*b as usize]));
            if let Some(k) = best {
                return k;
            }
        }
        let shut = piece.iter().take_while(|b| **b == b')').count();
        if shut > 0 && shut < open {
            let want = [&vec![b')'; open][..], &piece[shut..]].concat();
            if let Some(k) = self.words.find(&want).or_else(|| self.words.find(&want[..open])).filter(|k| self.loops.scene.allows(self.words.piece(*k))) {
                return k;
            }
        }
        let mut l = l.to_vec();
        let mut k = k;
        for _ in 0..600 {
            l[k as usize] = f32::MIN;
            k = self.select(&l);
            if self.fits(k) {
                break;
            }
        }
        k
    }

    fn select(&mut self, l: &[f32]) -> u32 {
        if self.past.len() >= self.calm || self.sharp || self.calling && !self.body && !self.loose || self.quick() || self.script() {
            return choose(l, &self.ban);
        }
        let mut l = l.to_vec();
        l.iter_mut().zip(&self.words.asks).filter(|(_, a)| **a).for_each(|(x, _)| *x -= 100.0);
        choose(&l, &self.ban)
    }

    fn note(&mut self, k: u32) {
        if let [.., a, b, c] = self.past[..] {
            self.at.insert([a, b, c], self.past.len());
        }
        if self.past.len() >= self.from {
            self.loops.note(&self.past[self.from..], k, &self.words);
        }
        self.past.push(k);
        if self.past.len() > self.from {
            if self.loops.scene.blank() {
                self.head = self.past.len();
            }
            if self.loops.scene.code() {
                self.built = true;
                self.remark = Remark::default();
            } else if self.built {
                self.remark.note(k, self.past.len() - 1, self.words.stop[k as usize]);
            }
        }
        self.watch(k);
    }

    pub fn call(&mut self, on: bool, body: Option<(&str, &str)>) {
        self.calling = on;
        if body.is_some() != self.body {
            self.body = body.is_some();
            let (kind, text) = body.unwrap_or_default();
            self.loops.scene.file(kind);
            self.loops.scene.read(text.as_bytes());
        }
    }

    pub fn vary(&mut self, on: bool, strict: bool, copy: Vec<(u32, f32)>) {
        self.loose = on;
        self.strict = strict;
        self.shy = copy;
        if self.held.map(|k| self.shy.iter().any(|s| s.0 == k && s.1 > 10.0)).unwrap_or(false) && !self.lg.is_empty() {
            self.held = None;
            self.eye = None;
        }
    }

    pub fn full(&self) -> bool {
        self.shut && self.body && self.loops.scene.bare()
    }

    pub fn steady(&mut self, words: usize) {
        self.steady = self.past.len() + words;
    }

    pub fn careful(&mut self, words: usize) {
        self.steady(words.clamp(16, 64));
    }

    pub fn named(&self, word: &str) -> (usize, usize) {
        let mut line = self.past.len();
        while line > self.from && !self.words.piece(self.past[line - 1]).contains(&b'\n') {
            line -= 1;
        }
        let mut said = Vec::new();
        let mut at = line;
        while at < self.past.len() && String::from_utf8_lossy(&said).trim() != word {
            said.extend_from_slice(self.words.piece(self.past[at]));
            at += 1;
        }
        (line - self.from, at - self.from)
    }

    pub fn stutter(&self) -> Option<usize> {
        if !matches!(self.loops.scene.part, Part::Talk | Part::Text) {
            return None;
        }
        let said = &self.past[self.from..];
        let n = said.len();
        if n < 12 {
            return None;
        }
        let last = &said[n - 3..];
        let page = self.loops.scene.page();
        if !last.iter().any(|k| self.words.piece(*k).iter().any(|b| b.is_ascii_alphabetic() || *b > 127 || page && b.is_ascii_digit())) {
            return None;
        }
        let from = n.saturating_sub(36);
        let hits: Vec<usize> = (from..n - 2).filter(|i| said[*i..*i + 3] == *last).collect();
        (hits.len() >= 4).then(|| hits[1])
    }

    pub fn worded(&self) -> usize {
        let mut at = self.past.len();
        while at > self.from {
            at -= 1;
            if self.words.piece(self.past[at]).iter().any(u8::is_ascii_alphanumeric) {
                break;
            }
        }
        at - self.from
    }

    pub fn above(&self, lines: usize) -> usize {
        let (mut at, mut seen) = (self.past.len(), 0);
        while at > self.from && seen <= lines {
            at -= 1;
            seen += self.words.piece(self.past[at]).iter().filter(|b| **b == b'\n').count();
        }
        at += 1;
        while at + 1 < self.past.len() && self.words.piece(self.past[at]).iter().all(u8::is_ascii_whitespace) {
            at += 1;
        }
        at - self.from
    }

    pub fn styled(&self) -> bool {
        self.loops.scene.part == Part::Style
    }

    pub fn pass(&mut self, close: bool) {
        self.ring.clear();
        self.hot = 0;
        if self.styled() {
            self.shut = close;
        } else {
            self.slow = self.past.len() + BENT;
        }
    }

    pub fn building(&self) -> bool {
        self.loops.scene.code()
    }

    pub fn rambles(&self) -> Option<usize> {
        self.remark.rambles().map(|at| at - self.from)
    }

    fn watch(&mut self, k: u32) {
        let n = self.past.len();
        if n < self.from + ROW {
            return;
        }
        let kind = match self.loops.scene.part {
            Part::Talk => 0,
            Part::Text if !self.loops.scene.page() => 0,
            Part::Text => 1,
            Part::Script => 2,
            Part::Style => 3,
            _ => return,
        };
        if kind == 1 {
            if self.words.sort(k) == 0 {
                return;
            }
            self.text.push((k, n - 1));
        }
        if kind != self.kind {
            self.kind = kind;
            self.ring.clear();
            self.hot = 0;
        }
        let (row, start) = if kind == 1 {
            let Some(r) = self.text.last_chunk::<ROW>() else { return };
            (r.map(|x| x.0), r[0].1)
        } else {
            let Some(r) = self.past.last_chunk::<ROW>() else { return };
            (*r, n - ROW)
        };
        let seen = !self.rows.insert(row);
        self.ring.push_back((seen, start));
        self.hot += seen as usize;
        if self.ring.len() > RING {
            self.hot -= self.ring.pop_front().map(|r| r.0).unwrap_or(false) as usize;
        }
    }

    pub fn shun(&mut self, name: &str) {
        self.loops.scene.shun(name);
    }

    pub fn closer(&self) -> Option<&'static str> {
        self.loops.scene.closer()
    }

    pub fn circle(&self) -> Option<usize> {
        if self.ring.len() < RING || self.hot * 100 < ROUND[self.kind] * RING {
            return None;
        }
        self.ring.iter().find(|r| r.0).map(|r| r.1.saturating_sub(self.from))
    }

    fn script(&self) -> bool {
        self.loops.scene.part == Part::Script && self.past.len() >= self.slow
    }

    fn long(&self) -> bool {
        self.loops.scene.part == Part::Script && self.loops.scene.page()
    }

    fn quick(&self) -> bool {
        self.loops.markup() && self.past.len() >= self.slow
    }

    fn within(&self) -> impl FnMut(u32) -> bool + '_ {
        let mut scene = self.quick().then(|| self.loops.scene.clone());
        let cuts = !self.loops.scene.heading();
        move |k| scene.as_mut().map(|s| {
            s.read(self.words.piece(k));
            s.swift() && !(cuts && s.heading())
        }).unwrap_or(true)
    }

    fn guess(&self) -> Vec<u32> {
        let n = self.past.len();
        let [.., a, b, c] = self.past[..] else { return Vec::new() };
        let Some(&p) = self.at.get(&[a, b, c]) else { return Vec::new() };
        let same = (1..=p.min(64)).take_while(|i| self.past[p - i] == self.past[n - i]).count();
        let k = match same {
            0..=4 => return Vec::new(),
            5..=19 if self.luck < 0.6 => return Vec::new(),
            5..=19 => 2,
            20..=47 => 3,
            _ => MANY - 1,
        };
        let d: Vec<u32> = self.past[p..(p + k).min(n)].iter().copied().take_while(|k| self.fine(*k)).collect();
        if d.len() < 2 { Vec::new() } else { d }
    }

    fn fine(&self, k: u32) -> bool {
        k > 2 && !self.stops.contains(&k) && !self.ban.contains(&k)
    }

    fn caught(&self) -> Option<(u32, f32)> {
        stuck(&self.past)
    }

    fn echo(&self) -> Vec<(u32, f32)> {
        if self.calling && !self.body {
            Vec::new()
        } else if self.loops.prose() {
            echo(&self.past, self.from, TEXT)
        } else if self.past.len() < self.slow {
            echo(&self.past, self.from, BREAK)
        } else {
            Vec::new()
        }
    }

    fn over(&mut self, l: &[f32]) -> Option<u32> {
        if self.short {
            return None;
        }
        let n = self.past.len() - self.from;
        let last = self.words.piece(*self.past.last()?);
        let ends = last.contains(&b'\n') || matches!(last.trim_ascii_end().last(), Some(b'.' | b'!' | b'?' | b')' | b'*' | b'"'));
        let file = self.calling && self.body;
        if n == 0 || self.asked == n || !ends || self.calling && !file || !self.loops.prose() {
            return None;
        }
        self.asked = n;
        let top = peak(l);
        let all: f32 = l.iter().map(|x| (x - top).exp()).sum();
        let part = |k: u32| (l[k as usize] - top).exp() / all;
        let list: Vec<u32> = if file { self.words.find(b"</").into_iter().collect() } else { self.stops.clone() };
        let p: f32 = list.iter().map(|k| part(*k)).sum();
        let far = ((n as f32 - ENOUGH.0 as f32) / (ENOUGH.1 - ENOUGH.0) as f32).clamp(0.0, 1.0);
        let push = 1.0 + (ENOUGH.2 - 1.0) * far;
        let q = p * push / (1.0 - p + p * push);
        if self.dice.next() >= q {
            return None;
        }
        list.into_iter().max_by(|a, b| l[*a as usize].total_cmp(&l[*b as usize]))
    }

    fn pick(&mut self, l: &[f32]) -> u32 {
        if let Some(k) = self.over(l) {
            return k;
        }
        let own = (!self.shy.is_empty()).then(|| {
            let mut v = l.to_vec();
            self.shy.iter().for_each(|(k, w)| v[*k as usize] -= w);
            v
        });
        let l = own.as_deref().unwrap_or(l);
        let caught = self.caught();
        let (echo, extra) = (self.echo(), self.extra());
        if caught.is_none() && echo.is_empty() && !self.loops.tired() && extra.is_empty() {
            return self.choose(l);
        }
        let mut l = l.to_vec();
        let mut worn: Vec<(u32, f32)> = caught.into_iter().chain(echo).chain(extra).collect();
        if self.loops.tired() {
            worn.extend(self.loops.ease(&self.past[self.from..]));
        }
        if let (true, Some(last)) = (self.loops.prose(), self.past.last()) {
            worn.retain(|w| !self.words.joined(*last, w.0));
        }
        worn.iter().for_each(|(k, w)| l[*k as usize] -= w);
        if self.loops.prose() {
            self.shards(&worn).into_iter().for_each(|(k, w)| l[k as usize] -= w);
        }
        self.choose(&l)
    }

    fn shards(&self, worn: &[(u32, f32)]) -> Vec<(u32, f32)> {
        let mut out: Vec<(u32, f32)> = Vec::new();
        for (k, w) in worn.iter().filter(|w| w.1 >= SHARD) {
            let whole = self.words.piece(*k);
            let start = whole.iter().take_while(|b| **b == b' ').count();
            if whole.len() < start + 2 || !whole[start..].iter().all(|b| b.is_ascii_alphabetic() || *b > 127) {
                continue;
            }
            for n in start + 1..whole.len() {
                out.extend(self.words.find(&whole[..n]).map(|p| (p, *w)));
            }
        }
        out
    }

    fn mirror(&self, said: &[u32], o: &mut HashMap<u32, f32>) {
        let Some(&last) = said.last() else { return };
        let piece = self.words.piece(last).trim_ascii();
        let word = |k: u32| self.words.piece(k).trim_ascii_start().first().map(|b| b.is_ascii_alphanumeric() || *b > 127).unwrap_or(false);
        if self.words.long[last as usize] {
            *o.entry(last).or_default() += 9.0;
        }
        let ended = |k: u32| self.words.piece(k).trim_ascii_end().last().map(|b| matches!(b, b'.' | b'!' | b'?')).unwrap_or(false);
        if ended(last) {
            let mut seen = 0;
            for i in (1..said.len() - 1).rev() {
                if self.words.piece(said[i]).contains(&b'\n') || seen == 4 {
                    break;
                }
                if ended(said[i - 1]) || self.words.piece(said[i - 1]).contains(&b'\n') {
                    *o.entry(said[i]).or_default() += 3.0;
                    seen += 1;
                }
            }
        }
        if piece.last().map(|b| b.is_ascii_alphanumeric() || *b > 127).unwrap_or(false) {
            let start = said.iter().rposition(|k| self.words.piece(*k).first() == Some(&b' ')).filter(|i| said.len() - i <= 6 && said.len() - i > 1);
            if let Some(i) = start {
                let long: usize = said[i..].iter().map(|k| self.words.piece(*k).len()).sum();
                if long >= 5 {
                    let e = o.entry(said[i]).or_default();
                    *e = e.max(8.0);
                }
            }
        }
        if !matches!(piece.last(), Some(b'(' | b'/')) || piece.len() > 4 {
            return;
        }
        for k in said[..said.len() - 1].iter().rev().take(14) {
            let p = self.words.piece(*k);
            if p.iter().any(|b| matches!(b, b'.' | b'!' | b'?' | b'\n' | b'(' | b')' | b':')) {
                break;
            }
            if !word(*k) {
                continue;
            }
            let bare = p.trim_ascii_start();
            let mut spaced = vec![b' '];
            spaced.extend_from_slice(bare);
            for v in [Some(*k), self.words.find(bare), self.words.find(&spaced)].into_iter().flatten() {
                let e = o.entry(v).or_default();
                *e = e.max(14.0);
            }
        }
    }

    fn extra(&self) -> Vec<(u32, f32)> {
        if !self.loops.prose() || self.calling {
            return Vec::new();
        }
        let mut o: HashMap<u32, f32> = HashMap::new();
        self.mirror(&self.past[self.from..], &mut o);
        o.into_iter().collect()
    }

    fn watchful(&self) -> bool {
        self.free() || self.loops.scene.part == Part::Script && self.caught().is_none()
    }

    fn free(&self) -> bool {
        !self.loops.tired() && self.caught().is_none()
    }

    fn plan(&mut self, v: &mut Live, word: u32, most: usize) -> Result<Vec<u32>, String> {
        v.trust.clear();
        v.joined.clear();
        if self.turbo && self.calling && !self.body && !self.strict && most > MANY {
            let known = self.guess();
            if !known.is_empty() {
                return Ok(known);
            }
        }
        if !self.turbo || most <= MANY {
            return Ok(Vec::new());
        }
        if !v.drafts() {
            return Ok(self.guess());
        }
        let least = if self.quick() { LEAST.0 } else { LEAST.1 };
        let mut within = self.within();
        let g: Vec<(u32, f32)> = v.draft(word, least)?.into_iter().take(MANY - 1).take_while(|g| self.fine(g.0) && within(g.0)).collect();
        drop(within);
        let before: Vec<u32> = std::iter::once(word).chain(g.iter().map(|g| g.0)).collect();
        v.joined = before.iter().zip(v.line()).map(|(a, b)| self.words.joined(*a, *b)).collect();
        v.trust = std::iter::once(1.0).chain(g.iter().map(|g| g.1)).collect();
        Ok(g.iter().map(|g| g.0).collect())
    }

    fn shaky(&self, v: &Live, l: &[f32]) -> bool {
        if v.pos <= 2 {
            return false;
        }
        let next = l.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).map(|b| b.0 as u32).unwrap_or(0);
        let inside = self.past.last().map(|k| self.words.joined(*k, next)).unwrap_or(false);
        let (bar, gap) = if inside { (SHAKY.1, 0.5 * GAP) } else { (SHAKY.0, GAP) };
        maths::top(l) < bar && v.doubt() >= gap && self.watchful()
    }

    fn grave(&mut self, k: u32) -> bool {
        if self.weighed == self.past.len() + 1 || !self.watchful() {
            return false;
        }
        let piece = self.words.piece(k);
        let shuts = match self.loops.scene.part {
            Part::Script | Part::Style if self.loops.scene.page() => piece.windows(2).any(|w| w == b"</"),
            Part::Script => piece.windows(3).any(|w| w == b"```"),
            _ => false,
        };
        if shuts {
            self.weighed = self.past.len() + 1;
            self.steady = self.steady.max(self.past.len() + 3);
        }
        shuts
    }

    fn look(&mut self, v: &Live, l: &[f32], k: u32) {
        self.held = Some(k);
        self.lg = l.to_vec();
        self.eye = Some(peak(l) - l[k as usize]);
        v.fetch(FETCH);
    }

    pub fn stop_at(&mut self, list: &[u32]) {
        for k in list {
            if !self.stops.contains(k) {
                self.stops.push(*k);
            }
        }
    }

    pub fn fill(&mut self, list: Vec<u32>) {
        self.queue = list.into();
    }

    pub fn filling(&self) -> bool {
        !self.queue.is_empty()
    }

    pub fn force(&mut self, k: u32) {
        self.held = Some(k);
        self.lg.clear();
        self.eye = None;
    }

    pub fn sample(&mut self, temp: f32, top_k: usize, top_p: f32) {
        if self.held.is_some() || self.lg.is_empty() {
            return;
        }
        let k = crate::model::sample_but(&self.lg, &self.ban, temp, top_k, top_p, &mut self.dice.0);
        self.force(k);
    }

    fn plain(&mut self, v: &mut Live) -> Result<Vec<u32>, String> {
        if let Some(k) = self.queue.pop_front() {
            self.force(k);
        }
        let k = match self.held.take() {
            Some(k) => k,
            None => choose(&self.lg, &self.ban),
        };
        if self.stops.contains(&k) {
            self.over = true;
            return Ok(Vec::new());
        }
        self.past.push(k);
        v.trust.clear();
        v.joined.clear();
        self.lg = v.batch(&[k])?;
        Ok(vec![k])
    }

    pub fn next(&mut self, v: &mut Live, most: usize) -> Result<Vec<u32>, String> {
        if !self.turbo {
            return self.plain(v);
        }
        if self.loops.scene.round() {
            self.loops.scene.turn();
            self.bends = if self.past.len() > self.bent + FORGET { 1 } else { self.bends + 1 };
            self.bent = self.past.len();
            if self.bends > 2 {
                self.bends = 0;
                self.shut = true;
            }
        }
        if self.loops.scene.crowded() {
            self.words.find(b"</").into_iter().for_each(|k| self.force(k));
        }
        if self.shut {
            if let Some(end) = self.loops.scene.closer() {
                self.shut = false;
                self.words.find(end.as_bytes()).into_iter().for_each(|k| self.force(k));
            }
        }
        if let Some(k) = self.queue.pop_front() {
            self.force(k);
        }
        let k = match self.held.take() {
            Some(k) => k,
            None => {
                let l = std::mem::take(&mut self.lg);
                self.pick(&l)
            }
        };
        let eye = self.eye.take().and_then(|g| Some((g, *v.toks.last()?)));
        if self.stops.contains(&k) && eye.is_none() {
            self.over = true;
            return Ok(Vec::new());
        }
        let before = eye.is_some().then(|| self.loops.clone());
        self.note(k);
        if self.past.len() == self.from + 1 {
            if let Some(i) = v.leaning() {
                v.stock(i);
                self.intro = true;
            }
        }
        let kit = self.loops.scene.kit();
        if kit != self.kit {
            self.kit = kit;
            self.intro = false;
            self.ready = 0.0;
            if let Some(i) = kit {
                v.stock(i);
            }
        }
        v.tune()?;
        let (mut copy, mut after) = (false, None);
        let known: Vec<u32> = (0..self.queue.len().min(MANY - 1)).filter_map(|_| self.queue.pop_front()).collect();
        let draft = if !known.is_empty() {
            v.trust.clear();
            v.joined.clear();
            known.clone()
        } else if self.shut || self.stops.contains(&k) {
            Vec::new()
        } else {
            if self.wary {
                v.trust.clear();
                v.joined.clear();
                Vec::new()
            } else {
                let d = self.plan(v, k, most)?;
                let sure = v.trust.iter().skip(1).take_while(|c| **c >= CLEAR).count();
                if eye.is_none() && sure >= 2 && self.loops.scene.code() && !self.quick() && !self.long() && self.past.len() >= self.slow && self.loops.stale() < CIRCLE {
                    copy = true;
                    after = v.line().get(sure).copied();
                    v.trust.truncate(sure + 1);
                    v.joined.truncate(sure + 1);
                    d[..sure].to_vec()
                } else {
                    d
                }
            }
        };
        let mut toks = vec![k];
        toks.extend(&draft);
        let skip = eye.is_some() as usize;
        if let Some((_, p)) = eye {
            toks.insert(0, p);
            toks.truncate(MANY);
            v.trust.insert(0, 1.0);
            v.joined.insert(0, false);
            v.back(1);
            self.looks += 1;
        }
        let n = toks.len();
        self.lines = if self.loops.scene.part == Part::Script { self.lines + n } else { self.lines };
        v.pace = match self.loops.scene.part {
            _ if self.past.len() < self.steady => Pace::Calm,
            Part::Script if self.slowly || self.lines > 500 => Pace::Calm,
            Part::Script | Part::Talk => Pace::Brisk,
            _ => Pace::Swift,
        };
        let swift = v.pace == Pace::Swift;
        v.easy = copy;
        v.firm = if swift { FIRM.1 } else { FIRM.0 };
        v.care = if swift {
            CARE.1
        } else if self.intro && v.pace == Pace::Brisk {
            INTRO.1
        } else if v.pace == Pace::Brisk {
            if self.ready >= READY { AMID.1 } else { AMID.0 }
        } else if v.pos < v.fore || self.own < WARY.0 && !self.loops.scene.code() {
            WARY.1
        } else {
            CARE.0
        };
        let before_step = (v.stats.held, v.stats.seen, v.stats.near);
        self.wary = false;
        let free = if swift && !copy && !self.script() { FREE.1 } else { 1.0 };
        let lg = v.batch(&toks)?;
        if let Some((gap, _)) = eye {
            let l = &lg[..VOCAB];
            if peak(l) - l[k as usize] > gap + SLACK {
                v.back(n - 1);
                self.past.pop();
                self.loops = before.unwrap_or_default();
                self.held = Some(self.pick(l));
                self.lg = l.to_vec();
                return Ok(Vec::new());
            }
        }
        if self.stops.contains(&k) {
            v.back(n - 1);
            self.over = true;
            return Ok(Vec::new());
        }
        let (held, seen) = (v.stats.held - before_step.0, v.stats.seen - before_step.1);
        if seen > 0.0 {
            let near = ((v.stats.near - before_step.2) / seen) as f32;
            self.ready = if self.ready == 0.0 { near } else { 0.7 * self.ready + 0.3 * near };
        }
        if seen > 0.0 && !swift && !self.loops.scene.code() {
            self.own = 0.88 * self.own + 0.12 * (held / seen) as f32;
        }
        let mut i = skip;
        self.sharp = copy;
        loop {
            let l = &lg[i * VOCAB..(i + 1) * VOCAB];
            if i + 1 == n {
                if copy {
                    let c = self.pick(l);
                    self.sharp = false;
                    if after.map(|a| self.words.alike(a, c)).unwrap_or(false) || self.words.sort(c) == 0 {
                        self.lg = l.to_vec();
                    } else {
                        self.look(v, l, c);
                    }
                } else {
                    let c = l.iter().enumerate().max_by(|a, b| a.1.total_cmp(b.1)).map(|b| b.0 as u32).unwrap_or(0);
                    if self.shaky(v, l) || self.grave(c) {
                        let c = self.pick(l);
                        self.look(v, l, c);
                    } else {
                        self.lg = l.to_vec();
                    }
                }
                break;
            }
            let next = toks[i + 1];
            if i < known.len() {
                self.note(next);
                i += 1;
                continue;
            }
            let mut c = self.pick(l);
            if c != next && self.words.whole(c) && self.words.whole(next) && l[next as usize] >= l[c as usize] - free && self.free() && self.fits(next) && self.echo().iter().all(|e| e.0 != next) {
                c = next;
            }
            let unsure = copy && self.words.sort(c) > 0 && maths::top(l) < CERTAIN;
            let grave = self.grave(c);
            if c != next || unsure || grave {
                v.back(n - 1 - i);
                self.held = Some(c);
                self.lg = l.to_vec();
                if grave || unsure || copy && self.words.sort(c) > 0 && !self.words.alike(c, next) || !copy && self.shaky(v, l) {
                    self.wary = copy;
                    self.look(v, l, c);
                }
                break;
            }
            self.note(c);
            i += 1;
        }
        self.sharp = false;
        if n > skip + 1 && !copy {
            self.luck = 0.6 * self.luck + 0.4 * (i - skip) as f32 / (n - 1 - skip) as f32;
        }
        toks.truncate(i + 1);
        toks.drain(..skip);
        Ok(toks)
    }
}
