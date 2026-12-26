static NAMES: &str = include_str!("lists/styles.txt");

fn names() -> &'static [&'static [u8]] {
    static LIST: std::sync::OnceLock<Vec<&[u8]>> = std::sync::OnceLock::new();
    LIST.get_or_init(|| NAMES.split(' ').map(str::as_bytes).collect())
}

#[derive(Clone, Copy, Default)]
struct Name {
    from: usize,
    to: usize,
    len: usize,
    free: bool,
}

impl Name {
    fn with(self, b: u8) -> Name {
        let b = b.to_ascii_lowercase();
        if self.free || self.len == 0 && !b.is_ascii_alphabetic() {
            return Name { free: true, ..self };
        }
        let all = names();
        let (from, to) = if self.len == 0 { (0, all.len()) } else { (self.from, self.to) };
        let next = |i: usize| all[i].get(self.len).copied().unwrap_or(0);
        let a = (from..to).find(|i| next(*i) == b).unwrap_or(to);
        let z = (a..to).find(|i| next(*i) != b).unwrap_or(to);
        Name { from: a, to: z, len: self.len + 1, free: false }
    }

    fn fits(&self) -> bool {
        self.free || self.from < self.to
    }

    fn whole(&self) -> bool {
        self.free || self.from < self.to && names()[self.from].len() == self.len
    }
}

const TAGS: &str = "a abbr article aside blockquote body button code dd details div dl dt em fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr html iframe img input label li main nav ol p pre section select small span strong summary table tbody td textarea tfoot th thead tr ul video";

const SEED: u32 = 0x811c9dc5;
const OPENED: u8 = 3;
const APART: u32 = 24;
const CLOSE: u32 = 3;
const ROWS: u16 = 8;
const HOLD: u8 = 4;

#[derive(Clone, Default)]
pub struct Sheet {
    heads: Vec<(u32, u8, u32)>,
    opened: u32,
    outer: [u32; 16],
    head: u32,
    shape: u32,
    digit: bool,
    counted: bool,
    shapes: Vec<(u32, u16)>,
    lead: Vec<u8>,
    led: bool,
    worn: Vec<u8>,
    pub round: bool,
    shun: Vec<u8>,
    hold: u8,
    props: Vec<(u32, u8)>,
    stale: u8,
    name: Name,
    hit: usize,
    depth: usize,
    rules: u16,
    at_rule: bool,
    letters: [u8; 10],
    len: usize,
    begun: bool,
    value: bool,
    parens: u8,
    dots: u8,
    link: bool,
    hash: Option<u8>,
    quote: u8,
    note: bool,
    nests: bool,
    last: u8,
}

impl Sheet {
    fn inside(&self) -> bool {
        self.depth > 0 && self.rules >> (self.depth - 1) & 1 == 1
    }

    pub fn heading(&self) -> bool {
        self.quote == 0 && !self.note && !self.inside()
    }

    pub fn unclosed(&self, piece: &[u8]) -> bool {
        let word = piece.trim_ascii();
        let Some(first) = word.first().filter(|_| self.inside() && !self.begun && !self.nests && self.quote == 0 && !self.note) else { return false };
        matches!(first, b'.' | b'#' | b'*' | b'@' | b'<') || TAGS.split(' ').any(|t| {
            let n = t.len().min(word.len());
            word[..n].eq_ignore_ascii_case(&t.as_bytes()[..n]) && (word.len() <= t.len() || !word[n].is_ascii_alphanumeric() && word[n] != b'-')
        })
    }

    pub fn parens(&self) -> usize {
        if self.value { self.parens as usize } else { 0 }
    }

    pub fn blank(&self) -> bool {
        self.heading() && !self.begun
    }

    pub fn depth(&self) -> usize {
        self.depth
    }

    pub fn turn(&mut self) {
        self.round = false;
        self.shun = std::mem::take(&mut self.worn);
        self.hold = HOLD;
        self.hit = 0;
    }

    pub fn shun(&mut self, name: &str) {
        self.shun = name.as_bytes().to_vec();
        self.hold = 1;
        self.hit = 0;
    }

    pub fn bars(&self, b: u8) -> bool {
        if self.note || self.quote != 0 || self.link {
            return false;
        }
        if !self.shun.is_empty() && self.hit + 1 == self.shun.len().min(2) && b == self.shun[self.hit] && self.heading() {
            return true;
        }
        if self.begun && !self.value && self.last == b'-' && b.is_ascii_whitespace() && self.inside() {
            return true;
        }
        if self.stale >= 2 && self.inside() && !self.begun {
            return !b.is_ascii_whitespace() && b != b'}';
        }
        if let Some(n) = self.hash {
            let digit = b.is_ascii_hexdigit();
            if matches!(n, 0 | 1 | 2 | 5 | 7) && !digit || n == 8 && b.is_ascii_alphanumeric() || !digit && b.is_ascii_alphabetic() {
                return true;
            }
        }
        if self.inside() && !self.nests && !self.value {
            let name = if self.begun { self.name } else { Name::default() };
            let letter = b.is_ascii_alphabetic() || b == b'-' && name.len > 0;
            let bad = if letter {
                !name.with(b).fits() || self.begun && !name.free && self.last.is_ascii_whitespace()
            } else {
                self.begun && !name.free && !(name.whole() && (b == b':' || b.is_ascii_whitespace()))
            };
            if bad || self.last == b'/' && b != b'*' {
                return true;
            }
        }
        if self.value && self.parens > 0 && matches!(b, b';' | b'}' | b'{' | b':') || self.value && self.parens == 0 && b == b')' {
            return true;
        }
        if self.value && self.last == b'.' && self.dots == 1 && !b.is_ascii_digit() {
            return true;
        }
        if self.value && b == b'.' && self.dots == 1 && self.last.is_ascii_digit() {
            return true;
        }
        if self.value && b == b'{' && !self.nests {
            return true;
        }
        if self.begun && self.depth == 0 && !self.at_rule && (b == b';' || b == b'-' && self.last.is_ascii_whitespace()) {
            return true;
        }
        if !self.begun && self.depth > 0 {
            return b == b'<' || self.inside() && !self.nests && matches!(b, b'.' | b'#' | b'@' | b'>' | b'+' | b'~' | b'[' | b':' | b'{' | b'(' | b')' | b',' | b'0'..=b'9');
        }
        !self.begun && self.depth == 0 && matches!(b, b'}' | b'{' | b';')
    }

    pub fn byte(&mut self, b: u8) {
        let before = std::mem::replace(&mut self.last, b);
        if self.note {
            self.note = !(before == b'*' && b == b'/');
            if !self.note {
                self.last = 0;
            }
            return;
        }
        if self.quote != 0 {
            self.mix(b);
            if b == self.quote && before != b'\\' || b == b'\n' {
                self.quote = 0;
            }
            return;
        }
        if before == b'/' && b == b'*' {
            self.note = true;
            self.last = 0;
            self.begun = self.begun && (self.value || self.len > 1);
            return;
        }
        if self.link {
            self.link = b != b')';
            self.parens = if self.link { self.parens } else { self.parens.saturating_sub(1) };
            return;
        }
        self.hash = match self.hash {
            Some(n) if b.is_ascii_hexdigit() => Some(n + 1),
            _ => None,
        };
        self.dots = match b {
            b'.' => self.dots + 1,
            _ if b.is_ascii_digit() => self.dots,
            _ => 0,
        };
        match b {
            b'"' | b'\'' => self.quote = b,
            b'{' => {
                self.open();
                let word = &self.letters[..self.len];
                let holds = !self.at_rule || word.starts_with(b"font-face") || word.starts_with(b"page") || word.starts_with(b"property");
                self.rules = self.rules & !(1 << self.depth.min(15)) | (holds as u16) << self.depth.min(15);
                self.depth = (self.depth + 1).min(15);
                self.props.clear();
                self.stale = 0;
                self.fresh();
            }
            b'}' => {
                self.depth = self.depth.saturating_sub(1);
                self.props.clear();
                self.stale = 0;
                self.fresh();
            }
            b';' => self.fresh(),
            b':' if self.inside() => {
                if !self.value && !self.nests {
                    let most = if self.lead.starts_with(b"--") { 1 } else { 2 };
                    match self.props.iter_mut().find(|p| p.0 == self.head) {
                        Some(p) => {
                            p.1 = p.1.saturating_add(1);
                            self.stale += (p.1 > most) as u8;
                        }
                        None => self.props.push((self.head, 1)),
                    }
                }
                self.value = true;
            }
            b'(' if self.value => {
                self.parens += 1;
                self.link = self.letters[..self.len].ends_with(b"url");
            }
            b')' if self.value => self.parens = self.parens.saturating_sub(1),
            b'#' if self.value => self.hash = Some(0),
            _ if b.is_ascii_whitespace() => return,
            _ => {}
        }
        if matches!(b, b'{' | b'}' | b';') {
            return;
        }
        if !self.begun {
            self.begun = true;
            self.at_rule = b == b'@';
            self.head = self.depth.checked_sub(1).map(|d| self.outer[d]).unwrap_or(SEED);
            self.shape = self.head;
            self.digit = false;
            self.counted = false;
            self.lead.clear();
            self.led = false;
            self.hit = 0;
            self.nests |= b == b'&';
            self.name = Name::default();
            self.len = 0;
        }
        if before.is_ascii_whitespace() {
            self.mix(b' ');
        }
        if !self.value {
            self.name = self.name.with(b);
        }
        self.mix(b);
        if !self.led {
            self.led = before.is_ascii_whitespace() && !self.lead.is_empty() || !(b.is_ascii_alphanumeric() || matches!(b, b'.' | b'#' | b'-' | b'_'));
            if !self.led {
                self.lead.push(b);
            }
        }
        self.hit = if self.hit < self.shun.len() && self.shun[self.hit] == b { self.hit + 1 } else { usize::MAX - 1 };
        if b.is_ascii_alphabetic() || b == b'-' {
            if self.len == self.letters.len() {
                if self.value {
                    self.letters.rotate_left(1);
                    self.len -= 1;
                } else {
                    return;
                }
            }
            self.letters[self.len] = b.to_ascii_lowercase();
            self.len += 1;
        } else if self.value && b != b'(' {
            self.len = 0;
        }
    }

    fn mix(&mut self, b: u8) {
        self.head = (self.head ^ b as u32).wrapping_mul(0x01000193);
        let digit = b.is_ascii_digit();
        if !(digit && self.digit) {
            self.shape = (self.shape ^ if digit { b'#' } else { b } as u32).wrapping_mul(0x01000193);
        }
        self.digit = digit;
        self.counted |= digit;
    }

    fn open(&mut self) {
        self.outer[self.depth.min(15)] = self.head;
        self.hold = self.hold.saturating_sub(1);
        if self.hold == 0 {
            self.shun.clear();
        }
        if self.at_rule || self.inside() {
            return;
        }
        self.opened += 1;
        if self.counted {
            match self.shapes.iter_mut().find(|s| s.0 == self.shape) {
                Some(s) => {
                    s.1 = s.1.saturating_add(1);
                    self.round |= s.1 > ROWS;
                }
                None => self.shapes.push((self.shape, 1)),
            }
        }
        match self.heads.iter_mut().find(|h| h.0 == self.head) {
            Some(h) => {
                let gap = self.opened - h.2;
                h.1 = if gap > APART { 1 } else { h.1 + 1 };
                h.2 = self.opened;
                self.round |= h.1 >= OPENED || gap <= CLOSE;
            }
            None => self.heads.push((self.head, 1, self.opened)),
        }
        if self.round {
            self.worn = self.lead.clone();
        }
    }

    fn fresh(&mut self) {
        self.begun = false;
        self.at_rule = false;
        self.value = false;
        self.parens = 0;
        self.link = false;
        self.hash = None;
        self.len = 0;
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
pub enum Tongue {
    #[default]
    Other,
    Curly,
    Script,
    Python,
}

const LEADS: [&[u8]; 10] = [b"return", b"typeof", b"case", b"in", b"of", b"delete", b"void", b"throw", b"else", b"do"];

#[derive(Clone, Default)]
pub struct Logic {
    pub tongue: Tongue,
    word: [u8; 7],
    len: usize,
    lead: u8,
    before: u8,
    quote: u8,
    triple: bool,
    empty: bool,
    row: u8,
    line: bool,
    note: bool,
    last: u8,
    sign: u8,
    wants: bool,
    loops: bool,
    mixed: bool,
    regex: bool,
    fresh: bool,
    class: bool,
    skip: bool,
    lost: bool,
    dots: u8,
    open: Vec<u8>,
}

impl Logic {
    pub fn inert(&self) -> bool {
        self.tongue == Tongue::Other || self.quote != 0 || self.line || self.note || self.mixed || self.regex || self.open.last() == Some(&b'`')
    }

    pub fn bare(&self, b: u8) -> bool {
        if self.inert() || self.lost || !self.open.is_empty() {
            return false;
        }
        matches!(b, b')' | b']' | b'}') || b == b'n' && self.len == 5 && self.word[..5] == *b"retur"
    }

    fn closes(&self, b: u8) -> bool {
        match self.open.last() {
            Some(o) => match b {
                b')' => matches!(o, b'(' | b'f'),
                b']' => *o == b'[',
                _ => matches!(o, b'{' | b'$'),
            },
            None => true,
        }
    }

    pub fn bars(&self, b: u8) -> bool {
        if self.inert() {
            return false;
        }
        if self.dots > 2 && self.tongue == Tongue::Script && matches!(b, b'\n' | b'\r' | b']' | b'}' | b')' | b',' | b';' | b'/' | b'<') {
            return true;
        }
        if !self.lost {
            let top = self.open.last().copied().unwrap_or(0);
            let bad = match b {
                b')' | b']' | b'}' => !self.closes(b),
                b'=' => top == b'[' && matches!(self.last, b'+' | b'-' | b'*' | b'/' | b'%'),
                b';' => self.tongue != Tongue::Python && matches!(top, b'(' | b'['),
                _ => false,
            };
            if bad {
                return true;
            }
        }
        if self.tongue == Tongue::Python {
            return false;
        }
        if self.wants {
            return !b.is_ascii_whitespace() && b != b'(' && b != b'/' && !(self.loops && b == b'a');
        }
        self.key() && !b.is_ascii_whitespace() && !b.is_ascii_alphanumeric() && !matches!(b, b'(' | b'_' | b'$' | b'/' | b':' | b'\'' | b'"' | b'-')
    }

    fn key(&self) -> bool {
        (matches!(&self.word[..self.len], b"if" | b"while" | b"switch") || self.tongue == Tongue::Script && self.word[..self.len] == *b"for") && !matches!(self.lead, b'.' | b'#' | b'@' | b'-' | b'\'' | b'"' | b'$')
    }

    fn string(&mut self, b: u8, before: u8) {
        if self.skip {
            self.skip = false;
            self.row = 0;
            return;
        }
        if b == b'\\' {
            self.skip = true;
            return;
        }
        if self.triple {
            self.row = if b == self.quote { self.row + 1 } else { 0 };
            if self.row == 3 {
                self.quote = 0;
                self.triple = false;
                self.sign = b'"';
            }
            return;
        }
        if b == self.quote {
            self.empty = before == b;
            self.quote = 0;
            self.sign = b'"';
        } else if b == b'\n' {
            self.quote = 0;
        }
    }

    pub fn byte(&mut self, b: u8) {
        let before = std::mem::replace(&mut self.last, b);
        self.dots = match b {
            _ if self.inert() => 0,
            b'.' => self.dots.saturating_add(1),
            b' ' | b'\t' => self.dots,
            _ => 0,
        };
        if self.line {
            self.line = b != b'\n';
            return;
        }
        if self.note {
            self.note = !(before == b'*' && b == b'/');
            if !self.note {
                self.last = 0;
            }
            return;
        }
        if self.quote != 0 {
            return self.string(b, before);
        }
        if self.open.last() == Some(&b'`') {
            if std::mem::take(&mut self.skip) {
                return;
            }
            match b {
                b'\\' => self.skip = true,
                b'`' => {
                    self.open.pop();
                    self.sign = b'"';
                }
                b'{' if before == b'$' => self.open.push(b'$'),
                _ => {}
            }
            return;
        }
        if self.regex {
            if std::mem::take(&mut self.skip) {
                return;
            }
            if std::mem::take(&mut self.fresh) && matches!(b, b'/' | b'*') {
                self.regex = false;
                self.line = b == b'/';
                self.note = b == b'*';
                self.sign = b';';
                return;
            }
            match b {
                b'\\' => self.skip = true,
                b'[' => self.class = true,
                b']' => self.class = false,
                b'/' if !self.class => {
                    self.regex = false;
                    self.sign = b'"';
                }
                b'\n' => self.regex = false,
                _ => {}
            }
            return;
        }
        if b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b > 127 {
            if self.len == 0 {
                self.lead = before;
                self.mixed |= before == b'<' && matches!(self.before, b' ' | b'(' | b'\n' | b'\t') && self.tongue == Tongue::Script;
            }
            self.wants = false;
            self.empty = false;
            self.sign = b'a';
            if self.len < self.word.len() {
                self.word[self.len] = b;
                self.len += 1;
            }
            return;
        }
        if self.key() && b.is_ascii_whitespace() {
            self.wants = true;
            self.loops = self.word[..self.len] == *b"for";
        } else if !b.is_ascii_whitespace() {
            self.wants = false;
        }
        let word = self.word;
        let n = std::mem::take(&mut self.len);
        let leads = n > 0 && LEADS.contains(&&word[..n]);
        if n > 0 && b.is_ascii_whitespace() {
            self.sign = if leads { b'(' } else if word[..n] == *b"for" { b'f' } else { b'a' };
        }
        self.before = before;
        self.mixed |= self.tongue == Tongue::Script && before == b'<' && matches!(b, b'>' | b'/');
        let python = self.tongue == Tongue::Python;
        let empty = std::mem::take(&mut self.empty);
        match b {
            _ if b.is_ascii_whitespace() => return,
            b'"' | b'\'' => {
                self.triple = python && empty && before == b;
                self.row = 0;
                self.quote = b;
                return;
            }
            b'`' if self.tongue == Tongue::Script => {
                self.open.push(b'`');
                return;
            }
            b'#' if python => {
                self.line = true;
                return;
            }
            b'/' if before == b'/' && !python => {
                self.line = true;
                self.sign = b';';
                return;
            }
            b'*' if before == b'/' && !python => {
                self.note = true;
                return;
            }
            b'/' if self.tongue == Tongue::Script && (leads || !matches!(self.sign, b'a' | b')' | b']' | b'}' | b'"' | b'/')) => {
                self.sign = b'/';
                self.regex = true;
                self.fresh = true;
                self.class = false;
                return;
            }
            b'(' => self.open.push(if self.sign == b'f' || word[..n] == *b"for" { b'f' } else { b'(' }),
            b'[' | b'{' => self.open.push(b),
            b')' | b']' | b'}' => {
                self.lost |= !self.closes(b);
                self.open.pop();
            }
            _ => {}
        }
        self.sign = b;
    }
}
