use crate::rx::{self, Rx};
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Utf8,
    Marked,
    Wide(bool),
    Old,
}

const HIGH: [char; 32] = [
    '\u{20ac}', '\u{81}', '\u{201a}', '\u{192}', '\u{201e}', '\u{2026}', '\u{2020}', '\u{2021}', '\u{2c6}', '\u{2030}', '\u{160}', '\u{2039}', '\u{152}', '\u{8d}', '\u{17d}', '\u{8f}', '\u{90}', '\u{2018}', '\u{2019}', '\u{201c}', '\u{201d}', '\u{2022}', '\u{2013}', '\u{2014}', '\u{2dc}', '\u{2122}', '\u{161}',
    '\u{203a}', '\u{153}', '\u{9d}', '\u{17e}', '\u{178}',
];
const WHOLE: u64 = 20 << 20;
const SHOWN: usize = 150;
const PATIENCE: Duration = Duration::from_secs(25);

fn old(b: u8) -> char {
    if (0x80..0xa0).contains(&b) { HIGH[b as usize - 0x80] } else { b as char }
}

pub fn decode(b: &[u8]) -> Option<(String, Kind)> {
    if let Some(r) = b.strip_prefix(&[0xef, 0xbb, 0xbf]) {
        return Some((String::from_utf8_lossy(r).into_owned(), Kind::Marked));
    }
    for (mark, little) in [([0xff, 0xfe], true), ([0xfe, 0xff], false)] {
        if let Some(r) = b.strip_prefix(&mark) {
            let w: Vec<u16> = r.chunks_exact(2).map(|c| if little { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) }).collect();
            return Some((String::from_utf16_lossy(&w), Kind::Wide(little)));
        }
    }
    if b.iter().take(8000).any(|x| *x == 0) {
        return None;
    }
    match std::str::from_utf8(b) {
        Ok(s) => Some((s.to_string(), Kind::Utf8)),
        Err(e) if b.len() - e.valid_up_to() < 4 && b.len() as u64 >= WHOLE => Some((String::from_utf8_lossy(&b[..e.valid_up_to()]).into_owned(), Kind::Utf8)),
        Err(_) => Some((b.iter().map(|x| old(*x)).collect(), Kind::Old)),
    }
}

pub fn encode(s: &str, kind: Kind) -> Result<Vec<u8>, char> {
    Ok(match kind {
        Kind::Utf8 => s.as_bytes().to_vec(),
        Kind::Marked => [&[0xef, 0xbb, 0xbf], s.as_bytes()].concat(),
        Kind::Wide(little) => {
            let mut out = if little { vec![0xff, 0xfe] } else { vec![0xfe, 0xff] };
            s.encode_utf16().for_each(|w| out.extend(if little { w.to_le_bytes() } else { w.to_be_bytes() }));
            out
        }
        Kind::Old => {
            let one = |c: char| -> Option<u8> { if (c as u32) < 0x80 || (0xa0..0x100).contains(&(c as u32)) { Some(c as u8) } else { HIGH.iter().position(|h| *h == c).map(|i| i as u8 + 0x80) } };
            s.chars().map(|c| one(c).ok_or(c)).collect::<Result<_, _>>()?
        }
    })
}

pub fn load(p: &Path) -> Result<(String, Kind), String> {
    let size = std::fs::metadata(p).map_err(|e| format!("{}: {e}", p.display()))?.len();
    if size > WHOLE {
        return Err(format!("the file has {} MB, too much to change as a whole", size >> 20));
    }
    let b = std::fs::read(p).map_err(|e| format!("{}: {e}", p.display()))?;
    decode(&b).ok_or("this looks like a binary file, not text".into())
}

pub fn save(p: &Path, s: &str, kind: Kind) -> Result<(), String> {
    let bytes = encode(s, kind).map_err(|c| format!("{}: not saved, Windows-1252 cannot represent {c:?} (U+{:04X})", p.display(), c as u32))?;
    std::fs::write(p, bytes).map_err(|e| format!("{}: {e}", p.display()))
}

pub fn huge(p: &Path) -> bool {
    std::fs::metadata(p).is_ok_and(|m| m.is_file() && m.len() > WHOLE)
}

fn each_line(p: &Path, mut f: impl FnMut(usize, &str) -> bool) -> Result<(), String> {
    let file = std::fs::File::open(p).map_err(|e| format!("{}: {e}", p.display()))?;
    let mut r = BufReader::with_capacity(1 << 20, file);
    let head = r.fill_buf().map_err(|e| e.to_string())?;
    if head.starts_with(&[0xff, 0xfe]) || head.starts_with(&[0xfe, 0xff]) {
        let mut b = Vec::new();
        r.take(256 << 20).read_to_end(&mut b).map_err(|e| e.to_string())?;
        let (s, _) = decode(&b).ok_or("this file cannot be read as text")?;
        s.lines().enumerate().all(|(i, l)| f(i, l));
        return Ok(());
    }
    if head.iter().take(8000).any(|x| *x == 0) {
        return Err("this looks like a binary file, not text".into());
    }
    let (mut b, mut i) = (Vec::new(), 0);
    loop {
        b.clear();
        if r.by_ref().take(4 << 20).read_until(b'\n', &mut b).map_err(|e| e.to_string())? == 0 {
            return Ok(());
        }
        while matches!(b.last(), Some(b'\n' | b'\r')) {
            b.pop();
        }
        let go = match std::str::from_utf8(&b) {
            Ok(s) => f(i, s),
            Err(_) => f(i, &b.iter().map(|x| old(*x)).collect::<String>()),
        };
        if !go {
            return Ok(());
        }
        i += 1;
    }
}

pub struct Piece {
    pub lines: Vec<String>,
    pub all: usize,
}

pub fn piece(p: &Path, from: usize, many: usize, most: usize) -> Result<Piece, String> {
    let (mut lines, mut all, mut size) = (Vec::new(), 0, 0);
    each_line(p, |i, l| {
        all = i + 1;
        if i >= from && lines.len() < many && size < most {
            let l = if l.len() > most { short(l, most) } else { l.to_string() };
            size += l.len() + 1;
            if size <= most || lines.is_empty() {
                lines.push(l);
            }
        }
        true
    })?;
    Ok(Piece { lines, all })
}

pub fn short(l: &str, most: usize) -> String {
    match l.char_indices().nth(most) {
        Some((at, _)) => format!("{}…", &l[..at]),
        None => l.to_string(),
    }
}

pub fn glob(pat: &[u8], s: &[u8]) -> bool {
    match (pat.first(), s.first()) {
        (None, None) => true,
        (Some(b'*'), _) if pat.get(1) == Some(&b'*') => {
            let rest = if pat.get(2) == Some(&b'/') { &pat[3..] } else { &pat[2..] };
            (0..=s.len()).any(|i| (i == 0 || s[i - 1] == b'/') && glob(rest, &s[i..])) || glob(rest, s)
        }
        (Some(b'*'), _) => (0..=s.len()).take_while(|&i| i == 0 || s[i - 1] != b'/').any(|i| glob(&pat[1..], &s[i..])),
        (Some(b'?'), Some(c)) if *c != b'/' => glob(&pat[1..], &s[1..]),
        (Some(p), Some(c)) if p.eq_ignore_ascii_case(c) => glob(&pat[1..], &s[1..]),
        _ => false,
    }
}

fn spread(pat: &str) -> Vec<String> {
    if let (Some(a), Some(b)) = (pat.find('{'), pat.find('}')) {
        if a < b {
            return pat[a + 1..b].split(',').flat_map(|x| spread(&format!("{}{}{}", &pat[..a], x.trim(), &pat[b + 1..]))).collect();
        }
    }
    vec![pat.to_string()]
}

pub struct Names(Vec<String>);

impl Names {
    pub fn new(pat: &str) -> Names {
        let pat = pat.replace('\\', "/");
        let list = pat.split(['|', ';']).flat_map(|p| if p.contains('{') { spread(p) } else { p.split(',').map(str::to_string).collect() }).map(|p| p.trim().trim_start_matches("./").to_string()).filter(|p| !p.is_empty());
        Names(list.map(|p| if p.contains('/') { p } else { format!("**/{p}") }).collect())
    }

    pub fn has(&self, r: &str) -> bool {
        self.0.is_empty() || self.0.iter().any(|p| glob(p.as_bytes(), r.as_bytes()))
    }
}

struct Ignore(Vec<(PathBuf, String, bool)>);

impl Ignore {
    fn at(root: &Path) -> Ignore {
        let mut list = Vec::new();
        for d in root.ancestors().take(8) {
            Ignore::learn(&mut list, d);
            if d.join(".git").exists() {
                break;
            }
        }
        Ignore(list)
    }

    fn learn(list: &mut Vec<(PathBuf, String, bool)>, d: &Path) {
        let Ok(t) = std::fs::read_to_string(d.join(".gitignore")) else { return };
        for l in t.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#')) {
            let (l, keep) = l.strip_prefix('!').map(|l| (l, true)).unwrap_or((l, false));
            let l = l.trim_end_matches('/').trim_end_matches("/**").trim_end_matches("/*");
            let pat = if let Some(r) = l.strip_prefix('/') { r.to_string() } else if l.contains('/') { l.to_string() } else { format!("**/{l}") };
            if !pat.trim_matches('*').trim_matches('/').is_empty() {
                list.push((d.to_path_buf(), pat, keep));
            }
        }
    }

    fn hides(&self, p: &Path) -> bool {
        let mut hidden = false;
        for (base, pat, keep) in &self.0 {
            if let Ok(r) = p.strip_prefix(base) {
                if glob(pat.as_bytes(), r.to_string_lossy().replace('\\', "/").as_bytes()) {
                    hidden = !keep;
                }
            }
        }
        hidden
    }
}

#[derive(Default)]
pub struct Trip {
    pub left_out: Vec<String>,
    pub late: bool,
}

const NEVER: [&str; 8] = [".git", "node_modules", "__pycache__", ".venv", "venv", ".hg", ".svn", ".cache"];

pub fn walk(root: &Path, mut f: impl FnMut(&Path, &str) -> bool) -> Trip {
    let t0 = Instant::now();
    let hidden = Ignore::at(root);
    let mut trip = Trip::default();
    let mut line = std::collections::VecDeque::from([root.to_path_buf()]);
    while let Some(d) = line.pop_front() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        let mut all: Vec<_> = rd.flatten().collect();
        all.sort_by_key(|e| e.file_name());
        for e in all {
            let p = e.path();
            let r = p.strip_prefix(root).map(|x| x.to_string_lossy().replace('\\', "/")).unwrap_or_default();
            let Ok(t) = e.file_type() else { continue };
            if t.is_dir() {
                let name = e.file_name().to_string_lossy().into_owned();
                if NEVER.contains(&name.as_str()) || p.join("CACHEDIR.TAG").exists() || hidden.hides(&p) {
                    trip.left_out.push(r);
                } else {
                    line.push_back(p);
                }
            } else if !f(&p, &r) {
                return trip;
            }
            if t0.elapsed() > PATIENCE {
                trip.late = true;
                return trip;
            }
        }
    }
    trip
}

impl Trip {
    pub fn told(&self) -> String {
        let mut out = String::new();
        if !self.left_out.is_empty() {
            let mut names: Vec<&str> = self.left_out.iter().map(String::as_str).collect();
            names.sort_by_key(|n| (n.matches('/').count(), n.len()));
            let more = if names.len() > 6 { format!(" and {} more", names.len() - 6) } else { String::new() };
            out += &format!("\n[Not searched: {}{more}. To look inside one of them, pass it as path.]", names[..names.len().min(6)].join(", "));
        }
        if self.late {
            out += "\n[This folder is very big, so not everything was searched. Search a smaller folder with path.]";
        }
        out
    }
}

pub struct Found {
    pub text: String,
    pub hits: usize,
    pub files: usize,
}

struct Test {
    words: String,
    ascii: bool,
    rx: Option<Rx>,
    first: Option<Vec<Vec<u8>>>,
}

fn inside(hay: &[u8], needle: &[u8]) -> bool {
    let Some((head, rest)) = needle.split_first() else { return true };
    let mut from = 0;
    while let Some(i) = hay[from..].iter().position(|b| b == head) {
        if hay[from + i + 1..].starts_with(rest) {
            return true;
        }
        from += i + 1;
    }
    false
}

impl Test {
    fn new(q: &str) -> Test {
        let words = q.to_lowercase();
        let rx = if rx::looks(q) { Rx::new(q) } else { None };
        let mut first = match &rx {
            Some(r) => r.needles(),
            None => Some(Vec::new()),
        };
        if let Some(f) = &mut first {
            f.push(words.clone());
        }
        let first = first.filter(|f| f.iter().all(|w| w.is_ascii())).map(|f| f.into_iter().map(String::into_bytes).collect());
        Test { ascii: words.is_ascii(), words, rx, first }
    }

    fn may(&self, b: &[u8]) -> bool {
        let Some(first) = &self.first else { return true };
        let mut low = b.to_vec();
        low.make_ascii_lowercase();
        match String::from_utf8(low) {
            Ok(s) => first.iter().filter_map(|w| std::str::from_utf8(w).ok()).any(|w| s.contains(w)),
            Err(e) => first.iter().any(|w| inside(e.as_bytes(), w)),
        }
    }

    fn line(&self, l: &str) -> bool {
        let there = if self.ascii && l.is_ascii() {
            let (h, w) = (l.as_bytes(), self.words.as_bytes());
            h.len() >= w.len() && h.windows(w.len().max(1)).any(|x| x.eq_ignore_ascii_case(w))
        } else {
            l.to_lowercase().contains(&self.words)
        };
        there || self.rx.as_ref().is_some_and(|r| r.hits(l))
    }

    fn file(&self, p: &Path) -> (usize, Vec<String>) {
        let (mut n, mut kept) = (0, Vec::new());
        let size = std::fs::metadata(p).map(|m| m.len()).unwrap_or(0);
        if size <= WHOLE {
            let Ok(b) = std::fs::read(p) else { return (0, kept) };
            let wide = b.starts_with(&[0xff, 0xfe]) || b.starts_with(&[0xfe, 0xff]);
            if !wide && (b.iter().take(8000).any(|x| *x == 0) || !self.may(&b)) {
                return (0, kept);
            }
        }
        let _ = each_line(p, |i, l| {
            if self.line(l) {
                n += 1;
                if kept.len() < 40 {
                    let at = l.to_lowercase().find(&self.words).map(|b| l.to_lowercase()[..b].chars().count()).unwrap_or(0);
                    let l: String = if at > 200 { format!("…{}", l.chars().skip(at - 80).collect::<String>()) } else { l.trim_end().to_string() };
                    kept.push(format!("{}: {}", i + 1, short(&l, 240)));
                }
            }
            true
        });
        (n, kept)
    }
}

pub fn grep(q: &str, root: &Path, names: &Names) -> Found {
    let test = Test::new(q);
    let mut list: Vec<(PathBuf, String)> = Vec::new();
    let mut trip = Trip::default();
    if root.is_file() {
        list.push((root.to_path_buf(), root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    } else {
        trip = walk(root, |p, r| {
            if names.has(r) {
                list.push((p.to_path_buf(), r.to_string()));
            }
            true
        });
    }
    let (next, t0) = (std::sync::atomic::AtomicUsize::new(0), Instant::now());
    let late = std::sync::atomic::AtomicBool::new(false);
    let got = std::sync::Mutex::new(Vec::new());
    let many = std::thread::available_parallelism().map(|n| n.get() / 2).unwrap_or(1).clamp(1, 4).min(list.len().max(1));
    std::thread::scope(|s| {
        for _ in 0..many {
            s.spawn(|| loop {
                let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                let Some((p, r)) = list.get(i) else { break };
                if t0.elapsed() > PATIENCE {
                    late.store(true, std::sync::atomic::Ordering::Relaxed);
                    break;
                }
                let (n, kept) = test.file(p);
                if n > 0 {
                    got.lock().unwrap_or_else(|e| e.into_inner()).push((i, (r.clone(), n, kept)));
                }
            });
        }
    });
    trip.late |= late.into_inner();
    let mut got = got.into_inner().unwrap_or_else(|e| e.into_inner());
    got.sort_by_key(|g: &(usize, (String, usize, Vec<String>))| g.0);
    let all: Vec<(String, usize, Vec<String>)> = got.into_iter().map(|g| g.1).collect();
    let hits: usize = all.iter().map(|a| a.1).sum();
    let files = all.len();
    let each = if hits <= SHOWN { 40 } else { (SHOWN / files.max(1)).clamp(2, 40) };
    let mut text = String::new();
    for (r, n, kept) in all.iter().take(SHOWN / 2) {
        kept.iter().take(each).for_each(|k| text += &format!("{r}:{k}\n"));
        if *n > each.min(kept.len()) {
            text += &format!("{r}: … {} more here\n", n - each.min(kept.len()));
        }
    }
    if files > SHOWN / 2 {
        text += &format!("… and {} more files: {}\n", files - SHOWN / 2, all.iter().skip(SHOWN / 2).take(12).map(|a| a.0.as_str()).collect::<Vec<_>>().join(", "));
    }
    let text = if hits == 0 { "No matches.".to_string() } else { format!("{hits} matches in {files} files:\n{}", text.trim_end()) };
    Found { text: text + &trip.told(), hits, files }
}

pub enum Spot {
    Here(Vec<(usize, usize)>),
    Near(usize, usize, String),
    Many(usize),
    Gone(String),
}

fn edges(text: &str) -> Vec<(usize, usize)> {
    let mut at = 0;
    text.split_inclusive('\n')
        .map(|l| {
            let s = (at, at + l.trim_end_matches(['\n', '\r']).len());
            at += l.len();
            s
        })
        .collect()
}

fn lean(l: &str) -> String {
    l.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn indent(l: &str) -> &str {
    &l[..l.len() - l.trim_start().len()]
}

pub fn spot(text: &str, old: &str, new: &str) -> Spot {
    let exact: Vec<(usize, usize)> = text.match_indices(old).map(|(i, m)| (i, i + m.len())).collect();
    if !exact.is_empty() {
        return Spot::Here(exact);
    }
    let flat: Vec<usize> = text.match_indices("\r\n").map(|x| x.0).collect();
    let (soft, old) = (text.replace("\r\n", "\n"), old.replace("\r\n", "\n"));
    let back = |at: usize| {
        let mut n = flat.partition_point(|x| *x < at);
        while n < flat.len() && flat[n] - n < at {
            n += 1;
        }
        while n > 0 && flat[n - 1] - (n - 1) >= at {
            n -= 1;
        }
        at + n
    };
    let loose: Vec<(usize, usize)> = soft.match_indices(old.as_str()).map(|(i, m)| (back(i), back(i + m.len()))).collect();
    if !loose.is_empty() {
        return Spot::Here(loose);
    }
    let lines = edges(text);
    let have: Vec<&str> = lines.iter().map(|(a, b)| &text[*a..*b]).collect();
    let want: Vec<&str> = old.trim_matches('\n').lines().collect();
    if want.is_empty() || want.iter().all(|w| w.trim().is_empty()) {
        return Spot::Gone(String::new());
    }
    let ways: [fn(&str) -> String; 3] = [|l| l.trim_end().to_string(), |l| l.trim().to_string(), lean];
    for way in ways {
        let w: Vec<String> = want.iter().map(|l| way(l)).collect();
        let hits: Vec<usize> = (0..(have.len() + 1).saturating_sub(w.len())).filter(|i| w.iter().enumerate().all(|(k, x)| way(have[i + k]) == *x)).collect();
        match hits[..] {
            [] => continue,
            [i] => {
                let k = want.iter().position(|l| !l.trim().is_empty()).unwrap_or(0);
                let (theirs, ours) = (indent(have[i + k]), indent(want[k]));
                let fixed: Vec<String> = new.replace("\r\n", "\n").trim_matches('\n').split('\n').map(|l| if theirs != ours && !l.trim().is_empty() { l.strip_prefix(ours).map(|r| format!("{theirs}{r}")).unwrap_or(l.to_string()) } else { l.to_string() }).collect();
                return Spot::Near(lines[i].0, lines[i + want.len() - 1].1, fixed.join("\n"));
            }
            _ => return Spot::Many(hits.len()),
        }
    }
    let gone = want.iter().find(|w| !w.trim().is_empty() && !have.iter().any(|h| lean(h) == lean(w)));
    let parts = |l: &str| -> Vec<String> { l.split(|c: char| !c.is_alphanumeric() && c != '_').filter(|w| w.len() > 1).map(str::to_lowercase).collect() };
    let sought: Vec<Vec<String>> = want.iter().map(|l| parts(l)).collect();
    let best = (0..have.len())
        .map(|i| {
            let s: usize = sought.iter().enumerate().filter_map(|(k, w)| have.get(i + k).map(|h| (w, parts(h)))).map(|(w, h)| w.iter().filter(|x| h.contains(x)).count()).sum();
            (s, i)
        })
        .max_by_key(|x| (x.0, usize::MAX - x.1));
    let mut say = gone.map(|g| format!(" This line of old is not in the file: {}", short(g.trim(), 200))).unwrap_or_default();
    if let Some((_, i)) = best.filter(|b| b.0 >= 2) {
        let (a, b) = (i.saturating_sub(2), (i + want.len() + 2).min(have.len()).min(i + 30));
        say += &format!("\nThe closest place is lines {}-{}, and it really says:\n{}", a + 1, b, have[a..b].iter().map(|l| short(l, 400)).collect::<Vec<_>>().join("\n"));
    }
    Spot::Gone(say)
}

pub fn calm(s: &str) -> String {
    let key = |l: &str| -> String {
        let mut k = String::with_capacity(l.len());
        for c in l.trim().chars().map(|c| if c.is_ascii_digit() { '0' } else { c }) {
            if !(c == '0' && k.ends_with('0')) && !(c == k.chars().last().unwrap_or(' ') && "=#.-\u{2588}\u{2592}\u{2591}\u{2501} ".contains(c)) {
                k.push(c);
            }
        }
        k
    };
    let lines: Vec<&str> = s.lines().map(|l| l.trim_end_matches('\r').rsplit('\r').find(|p| !p.trim().is_empty()).unwrap_or("")).collect();
    let keys: Vec<String> = lines.iter().map(|l| key(l)).collect();
    let (mut out, mut i) = (Vec::with_capacity(lines.len()), 0);
    while i < lines.len() {
        let mut j = i + 1;
        while j < lines.len() && keys[j] == keys[i] {
            j += 1;
        }
        let same = lines[i..j].iter().all(|l| *l == lines[i]);
        let ticks = |l: &str| l.contains('%') || l.contains("B/s") || l.to_lowercase().contains("progress") || l.as_bytes().windows(3).any(|w| w[0].is_ascii_digit() && w[1] == b'/' && w[2].is_ascii_digit());
        if j - i > 4 && keys[i].contains('0') && !same && ticks(lines[i]) || j - i > 3 && same && !keys[i].is_empty() {
            out.push(lines[i].to_string());
            if j - i > 2 {
                out.push(format!("[… {} more lines like this …]", j - i - 2));
            }
            out.push(lines[j - 1].to_string());
        } else {
            out.extend(lines[i..j].iter().map(|l| l.to_string()));
        }
        i = j;
    }
    out.join("\n")
}

fn tongue(p: &Path) -> Option<(&'static [&'static str], bool, &'static [&'static str])> {
    let e = p.extension()?.to_string_lossy().to_lowercase();
    Some(match e.as_str() {
        "py" | "pyw" => (&["#"], false, &["\"\"\"", "'''", "\"", "'"]),
        "json" => (&[], false, &["\""]),
        "css" | "scss" | "less" => (&[], true, &["\"", "'"]),
        "js" | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "vue" | "svelte" => (&["//"], true, &["`", "\"", "'"]),
        "go" | "java" | "kt" | "cs" | "c" | "h" | "cpp" | "hpp" | "cc" | "swift" | "dart" | "scala" | "php" => (&["//"], true, &["\"", "'"]),
        "rs" => (&["//"], true, &["\""]),
        _ => return None,
    })
}

pub fn strict(p: &Path) -> bool {
    p.extension().is_some_and(|e| matches!(e.to_string_lossy().to_lowercase().as_str(), "py" | "pyw" | "json"))
}

pub fn odd_bracket(p: &Path, text: &str) -> Option<String> {
    let (notes, blocks, quotes) = tongue(p)?;
    let b = text.as_bytes();
    let mut open: Vec<(u8, usize)> = Vec::new();
    let (mut i, mut line) = (0, 1);
    while i < b.len() {
        let c = b[i];
        if c == b'\n' {
            line += 1;
            i += 1;
            continue;
        }
        if notes.iter().any(|n| b[i..].starts_with(n.as_bytes())) {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if blocks && b[i..].starts_with(b"/*") {
            let end = text.get(i + 2..).and_then(|r| r.find("*/")).map(|e| i + 2 + e + 2).unwrap_or(b.len());
            line += b[i..end].iter().filter(|c| **c == b'\n').count();
            i = end;
            continue;
        }
        if let Some(q) = quotes.iter().find(|q| b[i..].starts_with(q.as_bytes())) {
            let (q, from) = (q.as_bytes(), line);
            let long = q.len() == 3 || q == b"`";
            i += q.len();
            loop {
                match b.get(i) {
                    None if long => return Some(format!("the text that starts in line {from} never ends")),
                    None => break,
                    Some(b'\n') if !long => return Some(format!("line {from} has a quote that is not closed: {}", text.lines().nth(from - 1).unwrap_or("").trim().chars().take(160).collect::<String>())),
                    Some(b'\n') => line += 1,
                    Some(b'\\') => {
                        i += 1;
                        line += (b.get(i) == Some(&b'\n')) as usize;
                    }
                    Some(_) if b[i..].starts_with(q) => break,
                    Some(_) => {}
                }
                i += 1;
            }
            i += q.len();
            continue;
        }
        match c {
            b'(' | b'[' | b'{' => open.push((c, line)),
            b')' | b']' | b'}' => {
                let want = match c {
                    b')' => b'(',
                    b']' => b'[',
                    _ => b'{',
                };
                match open.pop() {
                    Some((o, _)) if o == want => {}
                    Some((o, at)) => return Some(format!("the {} of line {at} is not closed before the {} in line {line}: {}", o as char, c as char, text.lines().nth(at - 1).unwrap_or("").trim().chars().take(160).collect::<String>())),
                    None => return Some(format!("line {line} has a {} too many: {}", c as char, text.lines().nth(line - 1).unwrap_or("").trim().chars().take(160).collect::<String>())),
                }
            }
            _ => {}
        }
        i += 1;
    }
    open.pop().map(|(o, at)| format!("the {} of line {at} is never closed: {}", o as char, text.lines().nth(at - 1).unwrap_or("").trim().chars().take(160).collect::<String>()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn windows_1252_keeps_supported_characters() {
        assert_eq!(encode("café €", Kind::Old).unwrap(), b"caf\xe9 \x80");
        assert_eq!(encode("café ✓", Kind::Old), Err('✓'));
    }

    #[test]
    fn unicode_files_still_accept_check_marks() {
        for kind in [Kind::Utf8, Kind::Marked, Kind::Wide(true), Kind::Wide(false)] {
            let bytes = encode("café ✓", kind).unwrap();
            assert_eq!(decode(&bytes), Some(("café ✓".into(), kind)));
        }
    }

    #[test]
    fn unsupported_edit_leaves_windows_1252_file_unchanged() {
        let path = std::env::temp_dir().join(format!("lmx-encoding-{}.txt", std::process::id()));
        let original = b"caf\xe9\r\n";
        let mut file = std::fs::File::create_new(&path).unwrap();
        std::io::Write::write_all(&mut file, original).unwrap();
        drop(file);
        let (text, kind) = load(&path).unwrap();
        let result = save(&path, &format!("{text}✓\r\n"), kind);
        let saved = std::fs::read(&path).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(saved, original);
        assert!(result.unwrap_err().contains("Windows-1252"));
    }
}
