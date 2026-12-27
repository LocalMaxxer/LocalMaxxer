use super::grammar::{Logic, Sheet, Tongue};

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Part {
    Talk,
    Text,
    Gap,
    Tag,
    Style,
    Script,
}

const DEPTH: usize = 40;
const VOID: [&[u8]; 14] = [b"br", b"hr", b"img", b"input", b"meta", b"link", b"source", b"area", b"base", b"col", b"embed", b"track", b"wbr", b"param"];
const BOXES: [&[u8]; 17] = [b"div", b"section", b"main", b"header", b"footer", b"nav", b"form", b"ul", b"ol", b"table", b"article", b"aside", b"figure", b"button", b"h1", b"h2", b"h3"];
const ONCE: [&[u8]; 4] = [b"html", b"head", b"body", b"title"];

#[derive(Clone)]
struct Tree {
    on: bool,
    open: [[u8; 12]; DEPTH],
    deep: usize,
    seen: u8,
    typed: bool,
    done: bool,
}

impl Default for Tree {
    fn default() -> Tree {
        Tree { on: false, open: [[0; 12]; DEPTH], deep: 0, seen: 0, typed: false, done: false }
    }
}

impl Tree {
    fn has(&self, name: &[u8], whole: bool) -> bool {
        self.open[..self.deep].iter().any(|o| {
            let n = o.iter().position(|b| *b == 0).unwrap_or(o.len());
            if whole { &o[..n] == name } else { o[..n].starts_with(name) }
        })
    }

    fn reach(&self, name: &[u8], whole: bool) -> bool {
        for o in self.open[..self.deep].iter().rev() {
            let n = o.iter().position(|b| *b == 0).unwrap_or(o.len());
            if if whole { &o[..n] == name } else { o[..n].starts_with(name) } {
                return true;
            }
            if BOXES.contains(&&o[..n]) {
                return false;
            }
        }
        false
    }

    fn seen(&self, i: usize) -> bool {
        self.seen >> i & 1 == 1
    }

    fn push(&mut self, name: &[u8]) {
        if self.on && self.has(b"html", true) && !ONCE[..3].contains(&name) && !self.seen(2) {
            if HEAD.contains(&name) {
                if !self.seen(1) {
                    self.push(b"head");
                }
            } else {
                if self.has(b"head", true) {
                    self.pop(b"head");
                }
                self.push(b"body");
            }
        }
        if name == b"body" && self.has(b"head", true) {
            self.pop(b"head");
        }
        if let Some(i) = ONCE.iter().position(|o| *o == name) {
            self.seen |= 1 << i;
        }
        self.on |= name == b"html";
        if self.deep < DEPTH && !VOID.contains(&name) && name.len() <= 12 {
            self.open[self.deep] = [0; 12];
            self.open[self.deep][..name.len()].copy_from_slice(name);
            self.deep += 1;
        }
    }

    fn pop(&mut self, name: &[u8]) {
        if !self.has(name, true) {
            return;
        }
        while self.deep > 0 {
            self.deep -= 1;
            let o = &self.open[self.deep];
            let n = o.iter().position(|b| *b == 0).unwrap_or(o.len());
            if &o[..n] == name {
                break;
            }
        }
        self.done |= name == b"html";
    }

    fn bars(&self, name: &[u8], b: u8) -> bool {
        if !self.on {
            return false;
        }
        let goes = b.is_ascii_alphanumeric() || b == b'-';
        match name.first() {
            None => match b {
                b'/' => self.deep == 0,
                _ => false,
            },
            Some(b'!') if name == b"!doctype" => b == b'>',
            Some(b'!') => name.len() == 1 && goes && b != b'-' && (self.typed || b != b'd'),
            Some(b'/') => {
                let mut full = [0u8; 13];
                let n = name.len() - 1;
                full[..n].copy_from_slice(&name[1..]);
                if goes {
                    full[n.min(12)] = b;
                    n < 12 && !self.reach(&full[..n + 1], false)
                } else {
                    !self.reach(&full[..n], true)
                }
            }
            Some(_) => {
                let had = |i: usize| self.seen >> i & 1 == 1;
                match ONCE.iter().position(|o| *o == name) {
                    Some(i) => !goes && had(i) || b == b'-',
                    None => goes && ONCE.iter().enumerate().any(|(i, o)| i != 1 && had(i) && o.len() == name.len() + 1 && o.starts_with(name) && o[name.len()] == b),
                }
            }
        }
    }
}

#[derive(Clone)]
pub struct Scene {
    tree: Tree,
    pub part: Part,
    fenced: bool,
    tongue: usize,
    web: bool,
    header: bool,
    boxed: bool,
    col: usize,
    ticks: u8,
    quote: u8,
    naming: bool,
    name: [u8; 12],
    len: usize,
    tail: [u8; 9],
    sheet: Sheet,
    logic: Logic,
    plain: bool,
    line: (u32, bool),
    row: (u32, usize),
    filled: bool,
}

const CROWD: usize = 60;
const HEAD: [&[u8]; 9] = [b"!doctype", b"html", b"head", b"meta", b"title", b"link", b"style", b"script", b"base"];
const SPEAKS: [&[u8]; 26] = [
    b"p", b"h1", b"h2", b"h3", b"h4", b"h5", b"h6", b"li", b"a", b"span", b"button", b"td", b"th", b"label", b"figcaption", b"strong", b"em", b"b", b"i", b"blockquote", b"title", b"option", b"dt", b"dd", b"small", b"text",
];

impl Default for Scene {
    fn default() -> Scene {
        Scene { tree: Tree::default(), part: Part::Talk, fenced: false, tongue: 1, web: false, header: false, boxed: false, col: 0, ticks: 0, quote: 0, naming: false, name: [0; 12], len: 0, tail: [0; 9], sheet: Sheet::default(), logic: Logic::default(), plain: true, line: (0, false), row: (0, 0), filled: false }
    }
}

impl Scene {
    pub fn code(&self) -> bool {
        self.fenced || self.part != Part::Talk
    }

    pub fn kit(&self) -> Option<usize> {
        match self.part {
            Part::Script if self.web => Some(3),
            Part::Script => Some(self.tongue),
            Part::Style | Part::Gap | Part::Tag => Some(0),
            Part::Text if self.web => Some(0),
            _ => None,
        }
    }

    pub fn unclosed(&self, piece: &[u8]) -> bool {
        self.part == Part::Style && self.plain && self.sheet.unclosed(piece)
    }

    pub fn parens(&self) -> usize {
        if self.part == Part::Style { self.sheet.parens() } else { 0 }
    }

    pub fn page(&self) -> bool {
        self.web
    }

    pub fn heading(&self) -> bool {
        self.part == Part::Style && self.sheet.heading()
    }

    pub fn round(&self) -> bool {
        self.part == Part::Style && self.sheet.round
    }

    pub fn file(&mut self, kind: &str) {
        self.leave();
        if !kind.is_empty() {
            self.len = kind.len().min(self.name.len());
            self.name[..self.len].copy_from_slice(&kind.as_bytes()[..self.len]);
            self.enter();
        }
    }

    pub fn bare(&self) -> bool {
        self.part == Part::Style && !self.web && !self.fenced && self.sheet.blank() && self.sheet.depth() == 0
    }

    pub fn crowded(&mut self) -> bool {
        let full = self.web && self.col == 0 && self.row.1 >= CROWD && !matches!(self.part, Part::Style | Part::Script);
        if full {
            self.row = (0, 0);
        }
        full
    }

    fn count(&mut self, b: u8) {
        if b == b'\n' {
            let (shape, digit) = std::mem::replace(&mut self.line, (0, false));
            if shape != 0 {
                self.row = if digit && shape == self.row.0 { (shape, self.row.1 + 1) } else { (shape, 1) };
            }
        } else if !b.is_ascii_whitespace() && !(b.is_ascii_digit() && self.tail[7].is_ascii_digit()) {
            let digit = b.is_ascii_digit();
            self.line = ((self.line.0 ^ if digit { b'#' } else { b } as u32).wrapping_add(1).wrapping_mul(0x01000193), self.line.1 || digit);
        }
    }

    pub fn turn(&mut self) {
        self.sheet.turn();
    }

    pub fn shun(&mut self, name: &str) {
        self.sheet.shun(name);
    }

    pub fn blank(&self) -> bool {
        self.part == Part::Style && self.sheet.blank()
    }

    pub fn closer(&self) -> Option<&'static str> {
        (self.part == Part::Style && (self.web || self.fenced) && self.sheet.blank()).then(|| if self.sheet.depth() > 0 { "}" } else if self.web { "</" } else { "```" })
    }

    pub fn swift(&self) -> bool {
        matches!(self.part, Part::Gap | Part::Tag | Part::Style)
    }

    pub fn allows(&self, piece: &[u8]) -> bool {
        let hollow = self.web && !self.filled;
        if !matches!(self.part, Part::Style | Part::Script) && !hollow && !self.tree.on && !self.header {
            return true;
        }
        let mut s = self.clone();
        for b in piece {
            let barred = match s.part {
                Part::Style => s.plain && s.sheet.bars(*b) || s.web && s.raw(b.to_ascii_lowercase()),
                Part::Script => s.logic.bars(*b) || s.web && s.logic.bare(*b) || s.web && !s.logic.inert() && s.raw(b.to_ascii_lowercase()),
                Part::Tag if s.naming => s.tree.bars(s.named(), b.to_ascii_lowercase()),
                Part::Text | Part::Gap => s.tree.on && s.tree.done && !b.is_ascii_whitespace() && (*b != b'`' || s.col != s.ticks as usize),
                _ => false,
            };
            if s.header && *b == b'<' && s.ends(b"```") {
                return false;
            }
            if barred || *b == b'`' && s.ticks == 2 && s.col == 2 && s.unfinished() {
                return false;
            }
            s.byte(*b);
            if hollow && s.part == Part::Tag && s.naming && s.named().starts_with(b"/ht") {
                return false;
            }
        }
        true
    }

    pub fn unfinished(&self) -> bool {
        self.fenced && self.tree.on && !self.tree.done
    }

    fn raw(&self, b: u8) -> bool {
        if self.ends(b"</") {
            return b.is_ascii_alphabetic() && b != b's';
        }
        self.ends(b"<") && self.col == 1 && (b.is_ascii_alphabetic() || b == b'!')
    }

    pub fn read(&mut self, piece: &[u8]) {
        piece.iter().for_each(|b| self.byte(*b));
    }

    fn ends(&self, s: &[u8]) -> bool {
        self.tail.ends_with(s)
    }

    fn open(&mut self) {
        self.part = Part::Tag;
        self.naming = true;
        self.len = 0;
        self.quote = 0;
    }

    fn named(&self) -> &[u8] {
        &self.name[..self.len]
    }

    fn leave(&mut self) {
        *self = Scene { tail: self.tail, col: self.col, ..Scene::default() };
    }

    fn enter(&mut self) {
        self.header = false;
        self.web = false;
        self.tongue = match self.named() {
            b"python" | b"py" => 2,
            b"javascript" | b"js" | b"typescript" | b"ts" | b"jsx" | b"tsx" | b"node" | b"json" => 3,
            b"java" | b"csharp" | b"cs" | b"cpp" | b"c" | b"rust" | b"rs" | b"go" | b"kotlin" | b"swift" | b"dart" | b"scala" => 4,
            b"bash" | b"sh" | b"shell" | b"zsh" | b"powershell" | b"ps1" | b"dockerfile" | b"yaml" => 5,
            b"sql" => 6,
            _ => 1,
        };
        self.part = match self.named() {
            b"html" | b"htm" | b"xml" | b"svg" | b"vue" | b"php" | b"xhtml" => {
                self.web = true;
                Part::Gap
            }
            b"css" | b"scss" | b"less" | b"sass" => {
                self.plain = self.named() == b"css";
                Part::Style
            }
            b"" | b"text" | b"txt" | b"plaintext" | b"markdown" | b"md" => Part::Text,
            _ => Part::Script,
        };
        self.sheet = Sheet::default();
        self.logic = Logic::default();
        self.logic.tongue = match self.named() {
            b"javascript" | b"js" | b"typescript" | b"ts" | b"node" => Tongue::Script,
            b"python" | b"py" | b"python3" => Tongue::Python,
            b"java" | b"c" => Tongue::Curly,
            _ => Tongue::Other,
        };
        self.len = 0;
    }

    fn byte(&mut self, b: u8) {
        let low = b.to_ascii_lowercase();
        self.tail.rotate_left(1);
        self.tail[8] = low;
        self.count(b);
        self.ticks = if b == b'`' { self.ticks + 1 } else { 0 };
        self.col = if b == b'\n' { 0 } else { self.col + !matches!(b, b' ' | b'\t') as usize };
        if self.ticks == 3 && (self.col == 3 || self.fenced && self.web && self.tree.done) {
            if self.fenced {
                self.leave();
            } else {
                self.leave();
                self.fenced = true;
                self.header = true;
                self.part = Part::Text;
            }
            return;
        }
        if self.header {
            match b {
                b'`' | b' ' | b'\r' => return,
                b'\n' => return self.enter(),
                b'<' => self.enter(),
                _ => {
                    if self.len < self.name.len() {
                        self.name[self.len] = low;
                        self.len += 1;
                    }
                    return;
                }
            }
        }
        match self.part {
            Part::Talk => {
                if self.ends(b"<!doctype") && self.col == 9 || self.ends(b"<html") && self.col == 5 {
                    self.web = true;
                    self.open();
                    self.naming = false;
                }
            }
            Part::Text | Part::Gap => {
                if !self.web {
                    if b == b'<' && self.fenced {
                        self.web = true;
                    } else {
                        return;
                    }
                }
                if b == b'<' {
                    self.open();
                } else if !b.is_ascii_whitespace() {
                    self.part = Part::Text;
                    self.boxed = false;
                } else if b == b'\n' && self.boxed {
                    self.part = Part::Gap;
                }
            }
            Part::Tag => self.tag(b, low),
            Part::Style => {
                self.sheet.byte(b);
                if self.web && self.ends(b"</style") {
                    self.close();
                }
            }
            Part::Script => {
                self.logic.byte(b);
                if self.web && self.ends(b"</script") {
                    self.close();
                }
            }
        }
    }

    fn close(&mut self) {
        if self.tree.deep > 0 {
            self.tree.deep -= 1;
        }
        self.open();
        self.name[0] = b'/';
        self.len = 1;
        self.naming = false;
    }

    fn tag(&mut self, b: u8, low: u8) {
        if self.naming {
            if low.is_ascii_alphanumeric() || matches!(low, b'/' | b'!' | b'-') && (low == b'-' || self.len == 0) {
                if self.len < self.name.len() {
                    self.name[self.len] = low;
                    self.len += 1;
                }
                return;
            }
            self.naming = false;
            self.filled |= !self.named().starts_with(b"/") && !self.named().starts_with(b"!--") && !HEAD.contains(&self.named());
        }
        if self.named().starts_with(b"!--") {
            if self.ends(b"-->") {
                self.part = Part::Text;
                self.boxed = true;
            }
            return;
        }
        if self.quote != 0 {
            if b == self.quote {
                self.quote = 0;
            }
            return;
        }
        match b {
            b'"' | b'\'' => self.quote = b,
            b'>' => {
                if !self.fenced && self.ends(b"</html>") {
                    return self.leave();
                }
                self.boxed = !SPEAKS.contains(&self.named());
                let (name, len) = (self.name, self.len);
                if len > 1 && name[0] == b'/' {
                    self.tree.pop(&name[1..len]);
                } else if name[..len].starts_with(b"!doctype") {
                    self.tree.typed = true;
                    self.tree.on = true;
                } else if len > 0 && name[0] != b'/' && name[0] != b'!' && !self.ends(b"/>") {
                    self.tree.push(&name[..len]);
                }
                self.part = match self.named() {
                    b"style" => {
                        self.sheet = Sheet::default();
                        self.plain = true;
                        Part::Style
                    }
                    b"script" => {
                        self.logic = Logic::default();
                        self.logic.tongue = Tongue::Script;
                        Part::Script
                    }
                    _ => Part::Text,
                };
            }
            _ => {}
        }
    }
}
