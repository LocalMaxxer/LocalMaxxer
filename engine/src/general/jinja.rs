use crate::json::Json;
use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

#[derive(Clone)]
pub enum V {
    Undef,
    Null,
    Bool(bool),
    Int(i64),
    Num(f64),
    Str(Arc<str>),
    List(Rc<RefCell<Vec<V>>>),
    Map(Rc<RefCell<Vec<(String, V)>>>),
    Macro(Rc<Macro>),
    Func(&'static str),
    Bound(Rc<(V, String)>),
}

pub struct Macro {
    args: Vec<(String, Option<Ex>)>,
    body: Vec<Node>,
}

#[derive(Clone, Debug)]
enum Ex {
    Lit(Lit),
    Name(String),
    Attr(Box<Ex>, String),
    Item(Box<Ex>, Box<Ex>),
    Slice(Box<Ex>, Option<Box<Ex>>, Option<Box<Ex>>, Option<Box<Ex>>),
    Call(Box<Ex>, Vec<Ex>, Vec<(String, Ex)>),
    Filter(Box<Ex>, String, Vec<Ex>, Vec<(String, Ex)>),
    Test(Box<Ex>, String, Vec<Ex>, bool),
    Bin(&'static str, Box<Ex>, Box<Ex>),
    Not(Box<Ex>),
    Neg(Box<Ex>),
    If(Box<Ex>, Box<Ex>, Option<Box<Ex>>),
    List(Vec<Ex>),
    Dict(Vec<(Ex, Ex)>),
}

#[derive(Clone, Debug)]
enum Lit {
    Null,
    Bool(bool),
    Int(i64),
    Num(f64),
    Str(Arc<str>),
}

#[derive(Clone, Debug)]
enum Node {
    Text(String),
    Out(Ex),
    Set(Vec<Ex>, Ex),
    SetBlock(Ex, Vec<Node>, Vec<(String, Vec<Ex>)>),
    For(Vec<String>, Ex, Option<Ex>, Vec<Node>, Vec<Node>),
    If(Vec<(Option<Ex>, Vec<Node>)>),
    Macro(String, Vec<(String, Option<Ex>)>, Vec<Node>),
    Plain(Vec<Node>),
    Call(Ex, Vec<Node>),
    Filter(Vec<(String, Vec<Ex>)>, Vec<Node>),
    Break,
    Continue,
}

pub fn s(v: &str) -> V {
    V::Str(v.into())
}

pub fn list(v: Vec<V>) -> V {
    V::List(Rc::new(RefCell::new(v)))
}

pub fn map(v: Vec<(&str, V)>) -> V {
    V::Map(Rc::new(RefCell::new(v.into_iter().map(|(k, v)| (k.to_string(), v)).collect())))
}

pub fn from_json(j: &Json) -> V {
    match j {
        Json::Null => V::Null,
        Json::Bool(b) => V::Bool(*b),
        Json::Num(n) if n.fract() == 0.0 && n.abs() < 9e15 => V::Int(*n as i64),
        Json::Num(n) => V::Num(*n),
        Json::Str(t) => s(t),
        Json::Arr(a) => list(a.iter().map(from_json).collect()),
        Json::Obj(kv) => V::Map(Rc::new(RefCell::new(kv.iter().map(|(k, v)| (k.clone(), from_json(v))).collect()))),
    }
}

#[derive(Clone, Debug, PartialEq)]
enum Tk {
    Name(String),
    Str(String),
    Int(i64),
    Num(f64),
    Op(&'static str),
}

enum Part {
    Text(String),
    Out(Vec<Tk>),
    Tag(Vec<Tk>),
}

const OPS: [&str; 29] = ["**", "//", "==", "!=", "<=", ">=", "(", ")", "[", "]", "{", "}", ",", ":", ".", "|", "+", "-", "*", "/", "%", "~", "<", ">", "=", ";", "&", "@", "!"];

fn lex(src: &str) -> Result<Vec<Tk>, String> {
    let c: Vec<char> = src.chars().collect();
    let mut i = 0;
    let mut out = Vec::new();
    while i < c.len() {
        let ch = c[i];
        if ch.is_whitespace() {
            i += 1;
        } else if ch.is_alphabetic() || ch == '_' {
            let st = i;
            while i < c.len() && (c[i].is_alphanumeric() || c[i] == '_') {
                i += 1;
            }
            out.push(Tk::Name(c[st..i].iter().collect()));
        } else if ch.is_ascii_digit() {
            let st = i;
            while i < c.len() && (c[i].is_ascii_digit() || c[i] == '_' || c[i] == '.' && c.get(i + 1).map(|d| d.is_ascii_digit()).unwrap_or(false)) {
                i += 1;
            }
            let t: String = c[st..i].iter().filter(|c| **c != '_').collect();
            out.push(if t.contains('.') { Tk::Num(t.parse().map_err(|_| "bad number")?) } else { Tk::Int(t.parse().map_err(|_| "bad number")?) });
        } else if ch == '"' || ch == '\'' {
            let mut t = String::new();
            i += 1;
            while i < c.len() && c[i] != ch {
                if c[i] == '\\' && i + 1 < c.len() {
                    i += 1;
                    match c[i] {
                        'n' => t.push('\n'),
                        't' => t.push('\t'),
                        'r' => t.push('\r'),
                        '0' => t.push('\0'),
                        'u' | 'x' | 'U' => {
                            let n = match c[i] { 'u' => 4, 'x' => 2, _ => 8 };
                            let h: String = c[(i + 1).min(c.len())..(i + 1 + n).min(c.len())].iter().collect();
                            if let Some(u) = u32::from_str_radix(&h, 16).ok().and_then(char::from_u32) {
                                t.push(u);
                                i += n;
                            }
                        }
                        '\n' => {}
                        o if o == '\\' || o == '\'' || o == '"' => t.push(o),
                        o => {
                            t.push('\\');
                            t.push(o);
                        }
                    }
                } else {
                    t.push(c[i]);
                }
                i += 1;
            }
            if i >= c.len() {
                return Err("unclosed text".into());
            }
            i += 1;
            out.push(Tk::Str(t));
        } else {
            let op = OPS.iter().find(|o| o.chars().enumerate().all(|(k, x)| c.get(i + k) == Some(&x))).ok_or(format!("unknown sign {ch}"))?;
            i += op.len();
            out.push(Tk::Op(op));
        }
    }
    Ok(out)
}

fn end_of(src: &str, from: usize, close: &str) -> Option<usize> {
    let b = src.as_bytes();
    let mut i = from;
    let mut quote = 0u8;
    while i < b.len() {
        if quote != 0 {
            if b[i] == b'\\' {
                i += 1;
            } else if b[i] == quote {
                quote = 0;
            }
        } else if b[i] == b'"' || b[i] == b'\'' {
            quote = b[i];
        } else if src[i..].starts_with(close) {
            return Some(i);
        }
        i += 1;
        while i < b.len() && !src.is_char_boundary(i) {
            i += 1;
        }
    }
    None
}

fn split(src: &str) -> Result<Vec<Part>, String> {
    let src = src.replace("\r\n", "\n");
    let mut out = Vec::new();
    let mut at = 0;
    let mut strip_next = false;
    let mut eat_line = false;
    while at < src.len() {
        let next = ["{{", "{%", "{#"].iter().filter_map(|o| src[at..].find(o).map(|i| at + i)).min();
        let stop = next.unwrap_or(src.len());
        let mut text = src[at..stop].to_string();
        if strip_next {
            text = text.trim_start().to_string();
        } else if eat_line && text.starts_with('\n') {
            text.remove(0);
        }
        strip_next = false;
        eat_line = false;
        let Some(open) = next else {
            if !text.is_empty() {
                out.push(Part::Text(text));
            }
            break;
        };
        let kind = &src[open..open + 2];
        let sign = src[open + 2..].chars().next().unwrap_or(' ');
        if sign == '-' {
            text = text.trim_end().to_string();
        } else if kind != "{{" && sign != '+' {
            let tail = text.rfind('\n').map(|i| i + 1).unwrap_or(0);
            if text[tail..].chars().all(|c| c == ' ' || c == '\t') && (tail > 0 || at == 0 || src[..at].ends_with('\n')) {
                text.truncate(tail);
            }
        }
        if !text.is_empty() {
            out.push(Part::Text(text));
        }
        let body = open + 2 + matches!(sign, '-' | '+') as usize;
        let close = match kind { "{{" => "}}", "{%" => "%}", _ => "#}" };
        let end = if kind == "{#" { src[open + 2..].find(close).map(|i| open + 2 + i) } else { end_of(&src, body, close) }.ok_or("unclosed tag")?;
        let mut inner = &src[body.min(end)..end];
        if inner.ends_with('-') {
            strip_next = true;
            inner = &inner[..inner.len() - 1];
        } else if inner.ends_with('+') && kind != "{{" {
            inner = &inner[..inner.len() - 1];
        } else {
            eat_line = kind != "{{";
        }
        match kind {
            "{{" => out.push(Part::Out(lex(inner)?)),
            "{%" => {
                let t = lex(inner)?;
                if t.first() == Some(&Tk::Name("raw".into())) {
                    let from = end + 2;
                    let stop = src[from..].find("{%").map(|i| from + i).ok_or("unclosed raw")?;
                    out.push(Part::Text(src[from..stop].to_string()));
                    at = src[stop..].find("%}").map(|i| stop + i + 2).ok_or("unclosed raw")?;
                    continue;
                }
                out.push(Part::Tag(t));
            }
            _ => {}
        }
        at = end + 2;
    }
    Ok(out)
}

struct Ps {
    t: Vec<Tk>,
    i: usize,
}

impl Ps {
    fn peek(&self) -> Option<&Tk> {
        self.t.get(self.i)
    }
    fn op(&mut self, o: &str) -> bool {
        if matches!(self.peek(), Some(Tk::Op(x)) if *x == o) {
            self.i += 1;
            return true;
        }
        false
    }
    fn word(&mut self, w: &str) -> bool {
        if matches!(self.peek(), Some(Tk::Name(x)) if x == w) {
            self.i += 1;
            return true;
        }
        false
    }
    fn need(&mut self, o: &str) -> Result<(), String> {
        if self.op(o) { Ok(()) } else { Err(format!("expected {o} at {:?}", self.peek())) }
    }
    fn name(&mut self) -> Result<String, String> {
        match self.t.get(self.i) {
            Some(Tk::Name(n)) => {
                self.i += 1;
                Ok(n.clone())
            }
            o => Err(format!("expected a name, found {o:?}")),
        }
    }

    fn expr(&mut self) -> Result<Ex, String> {
        let a = self.or()?;
        if self.word("if") {
            let c = self.or()?;
            let e = if self.word("else") { Some(Box::new(self.expr()?)) } else { None };
            return Ok(Ex::If(Box::new(c), Box::new(a), e));
        }
        Ok(a)
    }
    fn or(&mut self) -> Result<Ex, String> {
        let mut a = self.and()?;
        while self.word("or") {
            a = Ex::Bin("or", Box::new(a), Box::new(self.and()?));
        }
        Ok(a)
    }
    fn and(&mut self) -> Result<Ex, String> {
        let mut a = self.not()?;
        while self.word("and") {
            a = Ex::Bin("and", Box::new(a), Box::new(self.not()?));
        }
        Ok(a)
    }
    fn not(&mut self) -> Result<Ex, String> {
        if self.word("not") {
            return Ok(Ex::Not(Box::new(self.not()?)));
        }
        self.compare()
    }
    fn compare(&mut self) -> Result<Ex, String> {
        let mut a = self.add()?;
        loop {
            let op = ["==", "!=", "<=", ">=", "<", ">"].into_iter().find(|o| matches!(self.peek(), Some(Tk::Op(x)) if x == o));
            if let Some(o) = op {
                self.i += 1;
                a = Ex::Bin(o, Box::new(a), Box::new(self.add()?));
            } else if self.word("in") {
                a = Ex::Bin("in", Box::new(a), Box::new(self.add()?));
            } else if matches!(self.peek(), Some(Tk::Name(n)) if n == "not") && matches!(self.t.get(self.i + 1), Some(Tk::Name(n)) if n == "in") {
                self.i += 2;
                a = Ex::Not(Box::new(Ex::Bin("in", Box::new(a), Box::new(self.add()?))));
            } else {
                return Ok(a);
            }
        }
    }
    fn add(&mut self) -> Result<Ex, String> {
        let mut a = self.join()?;
        loop {
            if self.op("+") {
                a = Ex::Bin("+", Box::new(a), Box::new(self.join()?));
            } else if self.op("-") {
                a = Ex::Bin("-", Box::new(a), Box::new(self.join()?));
            } else {
                return Ok(a);
            }
        }
    }
    fn join(&mut self) -> Result<Ex, String> {
        let mut a = self.times()?;
        while self.op("~") {
            a = Ex::Bin("~", Box::new(a), Box::new(self.times()?));
        }
        Ok(a)
    }
    fn times(&mut self) -> Result<Ex, String> {
        let mut a = self.unary()?;
        loop {
            let op = ["**", "//", "*", "/", "%"].into_iter().find(|o| matches!(self.peek(), Some(Tk::Op(x)) if x == o));
            let Some(o) = op else { return Ok(a) };
            self.i += 1;
            a = Ex::Bin(o, Box::new(a), Box::new(self.unary()?));
        }
    }
    fn unary(&mut self) -> Result<Ex, String> {
        if self.op("-") {
            return Ok(Ex::Neg(Box::new(self.unary()?)));
        }
        if self.op("+") {
            return self.unary();
        }
        let a = self.atom()?;
        self.after(a)
    }
    fn args(&mut self) -> Result<(Vec<Ex>, Vec<(String, Ex)>), String> {
        let (mut a, mut k) = (Vec::new(), Vec::new());
        while !self.op(")") {
            if matches!((self.peek(), self.t.get(self.i + 1)), (Some(Tk::Name(_)), Some(Tk::Op("=")))) {
                let n = self.name()?;
                self.i += 1;
                k.push((n, self.expr()?));
            } else {
                self.op("**");
                self.op("*");
                a.push(self.expr()?);
            }
            if !self.op(",") {
                self.need(")")?;
                break;
            }
        }
        Ok((a, k))
    }
    fn after(&mut self, mut a: Ex) -> Result<Ex, String> {
        loop {
            if self.op(".") {
                a = match self.t.get(self.i).cloned() {
                    Some(Tk::Int(n)) => {
                        self.i += 1;
                        Ex::Item(Box::new(a), Box::new(Ex::Lit(Lit::Int(n))))
                    }
                    _ => Ex::Attr(Box::new(a), self.name()?),
                };
            } else if self.op("[") {
                let first = if matches!(self.peek(), Some(Tk::Op(":"))) { None } else { Some(Box::new(self.expr()?)) };
                if self.op(":") {
                    let end = if matches!(self.peek(), Some(Tk::Op(":")) | Some(Tk::Op("]"))) { None } else { Some(Box::new(self.expr()?)) };
                    let step = if self.op(":") && !matches!(self.peek(), Some(Tk::Op("]"))) { Some(Box::new(self.expr()?)) } else { None };
                    self.need("]")?;
                    a = Ex::Slice(Box::new(a), first, end, step);
                } else {
                    self.need("]")?;
                    a = Ex::Item(Box::new(a), first.ok_or("empty index")?);
                }
            } else if self.op("(") {
                let (x, k) = self.args()?;
                a = Ex::Call(Box::new(a), x, k);
            } else if self.op("|") {
                let n = self.name()?;
                let (x, k) = if self.op("(") { self.args()? } else { Default::default() };
                a = Ex::Filter(Box::new(a), n, x, k);
            } else if self.word("is") {
                let no = self.word("not");
                let n = self.name()?;
                let mut x = Vec::new();
                if self.op("(") {
                    x = self.args()?.0;
                } else if matches!(self.peek(), Some(Tk::Str(_)) | Some(Tk::Int(_)) | Some(Tk::Num(_)) | Some(Tk::Op("["))) || matches!(self.peek(), Some(Tk::Name(n)) if !matches!(n.as_str(), "and" | "or" | "else" | "if" | "is" | "not" | "in")) {
                    let b = self.atom()?;
                    x.push(b);
                }
                a = Ex::Test(Box::new(a), n, x, no);
            } else {
                return Ok(a);
            }
        }
    }
    fn atom(&mut self) -> Result<Ex, String> {
        let t = self.t.get(self.i).cloned().ok_or("unexpected end")?;
        self.i += 1;
        Ok(match t {
            Tk::Str(mut v) => {
                while let Some(Tk::Str(more)) = self.t.get(self.i) {
                    v.push_str(more);
                    self.i += 1;
                }
                Ex::Lit(Lit::Str(v.as_str().into()))
            }
            Tk::Int(n) => Ex::Lit(Lit::Int(n)),
            Tk::Num(n) => Ex::Lit(Lit::Num(n)),
            Tk::Name(n) => match n.as_str() {
                "true" | "True" => Ex::Lit(Lit::Bool(true)),
                "false" | "False" => Ex::Lit(Lit::Bool(false)),
                "none" | "None" => Ex::Lit(Lit::Null),
                _ => Ex::Name(n),
            },
            Tk::Op("(") => {
                let mut v = Vec::new();
                let mut tuple = false;
                while !self.op(")") {
                    v.push(self.expr()?);
                    if self.op(",") {
                        tuple = true;
                    } else {
                        self.need(")")?;
                        break;
                    }
                }
                if tuple || v.is_empty() { Ex::List(v) } else { v.pop().unwrap() }
            }
            Tk::Op("[") => {
                let mut v = Vec::new();
                while !self.op("]") {
                    v.push(self.expr()?);
                    if !self.op(",") {
                        self.need("]")?;
                        break;
                    }
                }
                Ex::List(v)
            }
            Tk::Op("{") => {
                let mut v = Vec::new();
                while !self.op("}") {
                    let k = self.expr()?;
                    self.need(":")?;
                    v.push((k, self.expr()?));
                    if !self.op(",") {
                        self.need("}")?;
                        break;
                    }
                }
                Ex::Dict(v)
            }
            o => return Err(format!("unexpected {o:?}")),
        })
    }
    fn tuple(&mut self) -> Result<Ex, String> {
        let a = self.expr()?;
        if !matches!(self.peek(), Some(Tk::Op(","))) {
            return Ok(a);
        }
        let mut v = vec![a];
        while self.op(",") {
            if self.peek().is_none() {
                break;
            }
            v.push(self.expr()?);
        }
        Ok(Ex::List(v))
    }
    fn filters(&mut self) -> Result<Vec<(String, Vec<Ex>)>, String> {
        let mut v = Vec::new();
        loop {
            let n = self.name()?;
            let x = if self.op("(") { self.args()?.0 } else { Vec::new() };
            v.push((n, x));
            if !self.op("|") {
                return Ok(v);
            }
        }
    }
}

struct Build {
    p: std::iter::Peekable<std::vec::IntoIter<Part>>,
}

impl Build {
    fn body(&mut self, ends: &[&str]) -> Result<(Vec<Node>, String, Ps), String> {
        let mut out = Vec::new();
        while let Some(part) = self.p.next() {
            match part {
                Part::Text(t) => out.push(Node::Text(t)),
                Part::Out(t) => {
                    let mut p = Ps { t, i: 0 };
                    out.push(Node::Out(p.tuple()?));
                }
                Part::Tag(t) => {
                    let mut p = Ps { t, i: 0 };
                    let w = p.name()?;
                    if ends.contains(&w.as_str()) {
                        return Ok((out, w, p));
                    }
                    out.push(self.tag(&w, p)?);
                }
            }
        }
        if ends.is_empty() { Ok((out, String::new(), Ps { t: Vec::new(), i: 0 })) } else { Err(format!("missing {}", ends[0])) }
    }

    fn params(p: &mut Ps) -> Result<Vec<(String, Option<Ex>)>, String> {
        let mut args = Vec::new();
        if p.op("(") {
            while !p.op(")") {
                let n = p.name()?;
                let d = if p.op("=") { Some(p.expr()?) } else { None };
                args.push((n, d));
                if !p.op(",") {
                    p.need(")")?;
                    break;
                }
            }
        }
        Ok(args)
    }

    fn tag(&mut self, w: &str, mut p: Ps) -> Result<Node, String> {
        Ok(match w {
            "set" => {
                let mut to = vec![p.unary()?];
                while p.op(",") {
                    to.push(p.unary()?);
                }
                if p.op("=") {
                    Node::Set(to, p.tuple()?)
                } else {
                    let (mut target, mut fs) = (to.remove(0), Vec::new());
                    while let Ex::Filter(inner, n, a, _) = target {
                        fs.insert(0, (n, a));
                        target = *inner;
                    }
                    let (b, _, _) = self.body(&["endset"])?;
                    Node::SetBlock(target, b, fs)
                }
            }
            "for" => {
                let mut names = Vec::new();
                let paren = p.op("(");
                loop {
                    names.push(p.name()?);
                    if !p.op(",") {
                        break;
                    }
                }
                if paren {
                    p.need(")")?;
                }
                if !p.word("in") {
                    return Err("for without in".into());
                }
                let it = p.or()?;
                let cond = if p.word("if") { Some(p.expr()?) } else { None };
                let (b, end, _) = self.body(&["endfor", "else"])?;
                let other = if end == "else" { self.body(&["endfor"])?.0 } else { Vec::new() };
                Node::For(names, it, cond, b, other)
            }
            "if" => {
                let mut arms = Vec::new();
                let mut c = Some(p.expr()?);
                loop {
                    let (b, end, mut q) = self.body(&["endif", "elif", "else"])?;
                    arms.push((c.take(), b));
                    match end.as_str() {
                        "elif" => c = Some(q.expr()?),
                        "else" => {
                            arms.push((None, self.body(&["endif"])?.0));
                            break;
                        }
                        _ => break,
                    }
                }
                Node::If(arms)
            }
            "macro" => {
                let n = p.name()?;
                let args = Build::params(&mut p)?;
                Node::Macro(n, args, self.body(&["endmacro"])?.0)
            }
            "call" => {
                Build::params(&mut p)?;
                let e = p.expr()?;
                Node::Call(e, self.body(&["endcall"])?.0)
            }
            "filter" => {
                let f = p.filters()?;
                Node::Filter(f, self.body(&["endfilter"])?.0)
            }
            "generation" => Node::Plain(self.body(&["endgeneration"])?.0),
            "block" => Node::Plain(self.body(&["endblock"])?.0),
            "with" => {
                let mut v = Vec::new();
                while let Ok(n) = p.name() {
                    p.need("=")?;
                    v.push(Node::Set(vec![Ex::Name(n)], p.expr()?));
                    p.op(",");
                }
                v.extend(self.body(&["endwith"])?.0);
                Node::Plain(v)
            }
            "break" => Node::Break,
            "continue" => Node::Continue,
            "do" => Node::Set(Vec::new(), p.expr()?),
            o => return Err(format!("unknown tag {o}")),
        })
    }
}

pub struct Template {
    nodes: Vec<Node>,
    pub text: String,
}

enum Flow {
    Next,
    Break,
    Continue,
}

struct Run {
    scopes: Vec<HashMap<String, V>>,
    depth: usize,
}

pub fn truthy(v: &V) -> bool {
    match v {
        V::Undef | V::Null => false,
        V::Bool(b) => *b,
        V::Int(n) => *n != 0,
        V::Num(n) => *n != 0.0,
        V::Str(t) => !t.is_empty(),
        V::List(l) => !l.borrow().is_empty(),
        V::Map(m) => !m.borrow().is_empty(),
        _ => true,
    }
}

fn text(v: &V) -> String {
    match v {
        V::Undef => String::new(),
        V::Null => "None".into(),
        V::Bool(b) => if *b { "True" } else { "False" }.into(),
        V::Int(n) => n.to_string(),
        V::Num(n) => if n.fract() == 0.0 && n.abs() < 1e16 { format!("{n:.1}") } else { n.to_string() },
        V::Str(t) => t.to_string(),
        V::List(l) => format!("[{}]", l.borrow().iter().map(repr).collect::<Vec<_>>().join(", ")),
        V::Map(m) => format!("{{{}}}", m.borrow().iter().map(|(k, v)| format!("{}: {}", repr(&s(k)), repr(v))).collect::<Vec<_>>().join(", ")),
        _ => String::new(),
    }
}

fn repr(v: &V) -> String {
    match v {
        V::Str(t) if t.contains('\'') && !t.contains('"') => format!("\"{}\"", t.replace('\\', "\\\\").replace('\n', "\\n")),
        V::Str(t) => format!("'{}'", t.replace('\\', "\\\\").replace('\'', "\\'").replace('\n', "\\n")),
        o => text(o),
    }
}

fn quote(t: &str, ascii: bool, out: &mut String) {
    out.push('"');
    for c in t.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            '\u{8}' => out.push_str("\\b"),
            '\u{c}' => out.push_str("\\f"),
            c if (c as u32) < 32 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c if ascii && !c.is_ascii() => {
                let mut b = [0u16; 2];
                for u in c.encode_utf16(&mut b) {
                    out.push_str(&format!("\\u{u:04x}"));
                }
            }
            c => out.push(c),
        }
    }
    out.push('"');
}

struct Js {
    indent: Option<usize>,
    item: String,
    key: String,
    sort: bool,
    ascii: bool,
}

fn dump(v: &V, j: &Js, level: usize, out: &mut String) {
    let gap = |out: &mut String, l: usize| {
        if let Some(n) = j.indent {
            out.push('\n');
            out.push_str(&" ".repeat(n * l));
        }
    };
    match v {
        V::Undef | V::Null | V::Macro(_) | V::Func(_) | V::Bound(_) => out.push_str("null"),
        V::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
        V::Str(t) => quote(t, j.ascii, out),
        V::List(l) => {
            let l = l.borrow();
            out.push('[');
            for (i, x) in l.iter().enumerate() {
                if i > 0 {
                    out.push_str(&j.item);
                }
                gap(out, level + 1);
                dump(x, j, level + 1, out);
            }
            if !l.is_empty() {
                gap(out, level);
            }
            out.push(']');
        }
        V::Map(m) => {
            let m = m.borrow();
            let mut order: Vec<usize> = (0..m.len()).collect();
            if j.sort {
                order.sort_by(|a, b| m[*a].0.cmp(&m[*b].0));
            }
            out.push('{');
            for (i, k) in order.iter().enumerate() {
                if i > 0 {
                    out.push_str(&j.item);
                }
                gap(out, level + 1);
                quote(&m[*k].0, j.ascii, out);
                out.push_str(&j.key);
                dump(&m[*k].1, j, level + 1, out);
            }
            if !m.is_empty() {
                gap(out, level);
            }
            out.push('}');
        }
        o => out.push_str(&text(o)),
    }
}

fn number(v: &V) -> Option<f64> {
    match v {
        V::Int(n) => Some(*n as f64),
        V::Num(n) => Some(*n),
        V::Bool(b) => Some(*b as i64 as f64),
        _ => None,
    }
}

fn same(a: &V, b: &V) -> bool {
    match (a, b) {
        (V::Str(a), V::Str(b)) => a == b,
        (V::Undef | V::Null, V::Undef | V::Null) => true,
        (V::List(a), V::List(b)) => a.borrow().len() == b.borrow().len() && a.borrow().iter().zip(b.borrow().iter()).all(|(x, y)| same(x, y)),
        (V::Map(a), V::Map(b)) => a.borrow().len() == b.borrow().len() && a.borrow().iter().all(|(k, v)| b.borrow().iter().any(|(q, w)| k == q && same(v, w))),
        _ => matches!((number(a), number(b)), (Some(x), Some(y)) if x == y),
    }
}

fn items(v: &V) -> Vec<V> {
    match v {
        V::List(l) => l.borrow().clone(),
        V::Map(m) => m.borrow().iter().map(|(k, _)| s(k)).collect(),
        V::Str(t) => t.chars().map(|c| s(&c.to_string())).collect(),
        _ => Vec::new(),
    }
}

fn less(a: &V, b: &V) -> std::cmp::Ordering {
    match (a, b) {
        (V::Str(a), V::Str(b)) => a.cmp(b),
        _ => number(a).unwrap_or(0.0).total_cmp(&number(b).unwrap_or(0.0)),
    }
}

fn get(v: &V, k: &str) -> V {
    match v {
        V::Map(m) => m.borrow().iter().find(|(q, _)| q == k).map(|(_, v)| v.clone()).unwrap_or(V::Undef),
        _ => V::Undef,
    }
}

fn has_method(v: &V, n: &str) -> bool {
    match v {
        V::Map(_) => matches!(n, "items" | "keys" | "values" | "get" | "update" | "pop" | "copy" | "setdefault"),
        V::List(_) => matches!(n, "append" | "extend" | "insert" | "pop" | "index" | "count" | "copy" | "reverse"),
        V::Str(_) => true,
        _ => false,
    }
}

fn put(m: &V, k: &str, v: V) {
    if let V::Map(m) = m {
        let mut m = m.borrow_mut();
        match m.iter_mut().find(|(q, _)| q == k) {
            Some(e) => e.1 = v,
            None => m.push((k.to_string(), v)),
        }
    }
}

fn strip(t: &str, set: Option<String>, left: bool, right: bool) -> String {
    let has = |c: char| set.as_ref().map(|x| x.contains(c)).unwrap_or(c.is_whitespace());
    let mut t = t;
    if left {
        t = t.trim_start_matches(has);
    }
    if right {
        t = t.trim_end_matches(has);
    }
    t.to_string()
}

fn title(t: &str) -> String {
    let mut up = true;
    t.chars()
        .map(|c| {
            let r = if up { c.to_uppercase().next().unwrap_or(c) } else { c.to_lowercase().next().unwrap_or(c) };
            up = !c.is_alphanumeric();
            r
        })
        .collect()
}

fn cap(t: &str) -> String {
    let mut c = t.chars();
    c.next().map(|f| f.to_uppercase().collect::<String>() + &c.as_str().to_lowercase()).unwrap_or_default()
}

impl Run {
    fn find(&self, n: &str) -> V {
        for sc in self.scopes.iter().rev() {
            if let Some(v) = sc.get(n) {
                return v.clone();
            }
        }
        match n {
            "namespace" => V::Func("namespace"),
            "range" => V::Func("range"),
            "raise_exception" => V::Func("raise"),
            "strftime_now" => V::Func("now"),
            "dict" => V::Func("namespace"),
            "joiner" => V::Undef,
            _ => V::Undef,
        }
    }

    fn eval(&mut self, e: &Ex) -> Result<V, String> {
        Ok(match e {
            Ex::Lit(l) => match l {
                Lit::Null => V::Null,
                Lit::Bool(b) => V::Bool(*b),
                Lit::Int(n) => V::Int(*n),
                Lit::Num(n) => V::Num(*n),
                Lit::Str(t) => V::Str(t.clone()),
            },
            Ex::Name(n) => self.find(n),
            Ex::Attr(a, n) => {
                let v = self.eval(a)?;
                match get(&v, n) {
                    V::Undef if has_method(&v, n) => V::Bound(Rc::new((v, n.clone()))),
                    o => o,
                }
            }
            Ex::Item(a, k) => {
                let v = self.eval(a)?;
                let k = self.eval(k)?;
                match (&v, &k) {
                    (V::Map(_), k) => get(&v, &text(k)),
                    (V::List(l), V::Int(i)) => {
                        let l = l.borrow();
                        let at = if *i < 0 { l.len() as i64 + i } else { *i };
                        l.get(at.max(-1) as usize).cloned().unwrap_or(V::Undef)
                    }
                    (V::Str(t), V::Int(i)) => {
                        let n = t.chars().count() as i64;
                        let at = if *i < 0 { n + i } else { *i };
                        t.chars().nth(at.max(0) as usize).filter(|_| at >= 0).map(|c| s(&c.to_string())).unwrap_or(V::Undef)
                    }
                    _ => V::Undef,
                }
            }
            Ex::Slice(a, from, to, step) => {
                let v = self.eval(a)?;
                let mut num = |e: &Option<Box<Ex>>| -> Result<Option<i64>, String> {
                    Ok(match e {
                        Some(e) => match self.eval(e)? {
                            V::Int(n) => Some(n),
                            _ => None,
                        },
                        None => None,
                    })
                };
                let (from, to, step) = (num(from)?, num(to)?, num(step)?.unwrap_or(1));
                let is_text = matches!(v, V::Str(_));
                let all = items(&v);
                let n = all.len() as i64;
                let fix = |x: i64| if x < 0 { (n + x).max(0) } else { x.min(n) };
                let mut out = Vec::new();
                if step > 0 {
                    let (mut i, end) = (from.map(fix).unwrap_or(0), to.map(fix).unwrap_or(n));
                    while i < end {
                        out.push(all[i as usize].clone());
                        i += step;
                    }
                } else if step < 0 {
                    let mut i = from.map(|x| if x < 0 { n + x } else { x.min(n - 1) }).unwrap_or(n - 1);
                    let end = to.map(|x| if x < 0 { n + x } else { x }).unwrap_or(-1);
                    while i > end && i >= 0 {
                        out.push(all[i as usize].clone());
                        i += step;
                    }
                }
                if is_text { s(&out.iter().map(text).collect::<String>()) } else { list(out) }
            }
            Ex::Call(f, a, k) => {
                let f = self.eval(f)?;
                let a: Vec<V> = a.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?;
                let k: Vec<(String, V)> = k.iter().map(|(n, x)| self.eval(x).map(|v| (n.clone(), v))).collect::<Result<_, _>>()?;
                self.call(&f, a, k)?
            }
            Ex::Filter(a, n, x, k) => {
                let v = self.eval(a)?;
                let x: Vec<V> = x.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?;
                let k: Vec<(String, V)> = k.iter().map(|(n, x)| self.eval(x).map(|v| (n.clone(), v))).collect::<Result<_, _>>()?;
                self.filter(v, n, x, k)?
            }
            Ex::Test(a, n, x, no) => {
                let v = self.eval(a)?;
                let x: Vec<V> = x.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?;
                V::Bool(self.test(&v, n, &x)? != *no)
            }
            Ex::Not(a) => V::Bool(!truthy(&self.eval(a)?)),
            Ex::Neg(a) => match self.eval(a)? {
                V::Int(n) => V::Int(-n),
                o => V::Num(-number(&o).unwrap_or(0.0)),
            },
            Ex::If(c, a, b) => {
                if truthy(&self.eval(c)?) {
                    self.eval(a)?
                } else {
                    match b {
                        Some(b) => self.eval(b)?,
                        None => V::Undef,
                    }
                }
            }
            Ex::List(v) => list(v.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?),
            Ex::Dict(v) => {
                let m = map(Vec::new());
                for (k, x) in v {
                    let k = text(&self.eval(k)?);
                    let x = self.eval(x)?;
                    put(&m, &k, x);
                }
                m
            }
            Ex::Bin(op, a, b) => {
                let x = self.eval(a)?;
                match *op {
                    "and" => return if truthy(&x) { self.eval(b) } else { Ok(x) },
                    "or" => return if truthy(&x) { Ok(x) } else { self.eval(b) },
                    _ => {}
                }
                let y = self.eval(b)?;
                match *op {
                    "==" => V::Bool(same(&x, &y)),
                    "!=" => V::Bool(!same(&x, &y)),
                    "<" => V::Bool(less(&x, &y).is_lt()),
                    ">" => V::Bool(less(&x, &y).is_gt()),
                    "<=" => V::Bool(less(&x, &y).is_le()),
                    ">=" => V::Bool(less(&x, &y).is_ge()),
                    "~" => s(&(text(&x) + &text(&y))),
                    "in" => V::Bool(match (&x, &y) {
                        (_, V::Str(t)) => t.contains(&text(&x)),
                        (_, V::Map(m)) => m.borrow().iter().any(|(k, _)| *k == text(&x)),
                        (_, o) => items(o).iter().any(|i| same(i, &x)),
                    }),
                    "+" => match (&x, &y) {
                        (V::Str(p), V::Str(q)) => s(&format!("{p}{q}")),
                        (V::Str(p), V::Undef) => V::Str(p.clone()),
                        (V::Undef, V::Str(q)) => V::Str(q.clone()),
                        (V::List(p), V::List(q)) => list(p.borrow().iter().chain(q.borrow().iter()).cloned().collect()),
                        (V::Int(p), V::Int(q)) => V::Int(p + q),
                        _ => match (number(&x), number(&y)) {
                            (Some(p), Some(q)) => V::Num(p + q),
                            _ => return Err("can only add texts to texts".into()),
                        },
                    },
                    _ => {
                        if let (V::Str(p), "%", _) = (&x, *op, &y) {
                            return Ok(s(&percent(p, &y)));
                        }
                        if let (V::Str(p), "*", V::Int(n)) = (&x, *op, &y) {
                            return Ok(s(&p.repeat((*n).max(0) as usize)));
                        }
                        match (&x, &y) {
                            (V::Int(p), V::Int(q)) if *op != "/" => match *op {
                                "-" => V::Int(p - q),
                                "*" => V::Int(p * q),
                                "%" if *q != 0 => V::Int(p.rem_euclid(*q)),
                                "//" if *q != 0 => V::Int(p.div_euclid(*q)),
                                "**" => V::Int(p.pow((*q).max(0) as u32)),
                                _ => return Err("division by zero".into()),
                            },
                            _ => {
                                let (p, q) = (number(&x).unwrap_or(0.0), number(&y).unwrap_or(0.0));
                                V::Num(match *op { "-" => p - q, "*" => p * q, "/" => p / q, "//" => (p / q).floor(), "%" => p.rem_euclid(q), _ => p.powf(q) })
                            }
                        }
                    }
                }
            }
        })
    }

    fn call(&mut self, f: &V, a: Vec<V>, k: Vec<(String, V)>) -> Result<V, String> {
        match f {
            V::Macro(m) => {
                self.depth += 1;
                if self.depth > 60 {
                    return Err("the chat format calls itself without end".into());
                }
                let mut sc = HashMap::new();
                for (i, (n, d)) in m.args.iter().enumerate() {
                    let v = match k.iter().find(|(q, _)| q == n) {
                        Some((_, v)) => v.clone(),
                        None => match a.get(i) {
                            Some(v) => v.clone(),
                            None => match d {
                                Some(d) => self.eval(d)?,
                                None => V::Undef,
                            },
                        },
                    };
                    sc.insert(n.clone(), v);
                }
                if let Some((_, c)) = k.iter().find(|(q, _)| q == "caller") {
                    sc.insert("caller".into(), c.clone());
                }
                let inner = self.scopes.split_off(1);
                self.scopes.push(sc);
                let mut out = String::new();
                let r = self.run(&m.body, &mut out);
                self.scopes.truncate(1);
                self.scopes.extend(inner);
                self.depth -= 1;
                r?;
                Ok(s(&out))
            }
            V::Func("namespace") => {
                let m = map(Vec::new());
                if let Some(V::Map(o)) = a.first() {
                    for (n, v) in o.borrow().iter() {
                        put(&m, n, v.clone());
                    }
                }
                for (n, v) in k {
                    put(&m, &n, v);
                }
                Ok(m)
            }
            V::Func("range") => {
                let n = |i: usize| a.get(i).and_then(number).map(|v| v as i64);
                let (from, to, step) = if a.len() > 1 { (n(0).unwrap_or(0), n(1).unwrap_or(0), n(2).unwrap_or(1)) } else { (0, n(0).unwrap_or(0), 1) };
                let mut v = Vec::new();
                let mut i = from;
                while step != 0 && (step > 0 && i < to || step < 0 && i > to) && v.len() < 1_000_000 {
                    v.push(V::Int(i));
                    i += step;
                }
                Ok(list(v))
            }
            V::Func("raise") => Err(a.first().map(text).unwrap_or_default()),
            V::Func("now") => Ok(s(&date(&a.first().map(text).unwrap_or_else(|| "%Y-%m-%d".into())))),
            V::Func("caller") => Ok(self.find("__caller")),
            V::Bound(b) => self.method(&b.0, &b.1, a, k),
            _ => Err("the chat format calls something that is not known here".into()),
        }
    }

    fn method(&mut self, v: &V, n: &str, a: Vec<V>, k: Vec<(String, V)>) -> Result<V, String> {
        let arg = |i: usize| a.get(i).map(text);
        Ok(match (v, n) {
            (V::Str(t), _) => match n {
                "strip" => s(&strip(t, arg(0), true, true)),
                "lstrip" => s(&strip(t, arg(0), true, false)),
                "rstrip" => s(&strip(t, arg(0), false, true)),
                "startswith" | "endswith" => {
                    let list = match a.first() {
                        Some(V::List(l)) => l.borrow().iter().map(text).collect(),
                        Some(o) => vec![text(o)],
                        None => Vec::new(),
                    };
                    V::Bool(list.iter().any(|p| if n == "startswith" { t.starts_with(p.as_str()) } else { t.ends_with(p.as_str()) }))
                }
                "split" | "rsplit" => {
                    let most = a.get(1).or(k.iter().find(|(q, _)| q == "maxsplit").map(|(_, v)| v)).and_then(number).filter(|m| *m >= 0.0).map(|m| m as usize + 1);
                    match arg(0) {
                        Some(p) if !p.is_empty() => {
                            let v: Vec<V> = match (most, n) {
                                (Some(m), "split") => t.splitn(m, p.as_str()).map(s).collect(),
                                (Some(m), _) => {
                                    let mut v: Vec<V> = t.rsplitn(m, p.as_str()).map(s).collect();
                                    v.reverse();
                                    v
                                }
                                _ => t.split(p.as_str()).map(s).collect(),
                            };
                            list(v)
                        }
                        _ => list(t.split_whitespace().map(s).collect()),
                    }
                }
                "splitlines" => list(t.lines().map(s).collect()),
                "upper" => s(&t.to_uppercase()),
                "lower" => s(&t.to_lowercase()),
                "title" => s(&title(t)),
                "capitalize" => s(&cap(t)),
                "replace" => s(&match a.get(2).and_then(number) {
                    Some(m) => t.replacen(&arg(0).unwrap_or_default(), &arg(1).unwrap_or_default(), m.max(0.0) as usize),
                    None => t.replace(&arg(0).unwrap_or_default(), &arg(1).unwrap_or_default()),
                }),
                "find" => V::Int(t.find(&arg(0).unwrap_or_default()).map(|b| t[..b].chars().count() as i64).unwrap_or(-1)),
                "rfind" => V::Int(t.rfind(&arg(0).unwrap_or_default()).map(|b| t[..b].chars().count() as i64).unwrap_or(-1)),
                "count" => V::Int(t.matches(&arg(0).unwrap_or_default()).count() as i64),
                "join" => s(&a.first().map(items).unwrap_or_default().iter().map(text).collect::<Vec<_>>().join(t)),
                "isdigit" => V::Bool(!t.is_empty() && t.chars().all(|c| c.is_ascii_digit())),
                "isspace" => V::Bool(!t.is_empty() && t.chars().all(|c| c.is_whitespace())),
                "removeprefix" => s(t.strip_prefix(&arg(0).unwrap_or_default()[..]).unwrap_or(t)),
                "removesuffix" => s(t.strip_suffix(&arg(0).unwrap_or_default()[..]).unwrap_or(t)),
                "format" => {
                    let mut out = t.to_string();
                    for x in &a {
                        out = out.replacen("{}", &text(x), 1);
                    }
                    for (n, x) in &k {
                        out = out.replace(&format!("{{{n}}}"), &text(x));
                    }
                    s(&out)
                }
                _ => return Err(format!("unknown text function {n}")),
            },
            (V::Map(m), _) => match n {
                "items" => list(m.borrow().iter().map(|(k, v)| list(vec![s(k), v.clone()])).collect()),
                "keys" => list(m.borrow().iter().map(|(k, _)| s(k)).collect()),
                "values" => list(m.borrow().iter().map(|(_, v)| v.clone()).collect()),
                "get" => match get(v, &arg(0).unwrap_or_default()) {
                    V::Undef => a.get(1).cloned().unwrap_or(V::Null),
                    o => o,
                },
                "update" => {
                    if let Some(V::Map(o)) = a.first() {
                        for (n, x) in o.borrow().clone() {
                            put(v, &n, x);
                        }
                    }
                    for (n, x) in k {
                        put(v, &n, x);
                    }
                    V::Null
                }
                "pop" => {
                    let key = arg(0).unwrap_or_default();
                    let old = get(v, &key);
                    m.borrow_mut().retain(|(k, _)| *k != key);
                    if matches!(old, V::Undef) { a.get(1).cloned().unwrap_or(V::Null) } else { old }
                }
                "copy" => V::Map(Rc::new(RefCell::new(m.borrow().clone()))),
                "setdefault" => match get(v, &arg(0).unwrap_or_default()) {
                    V::Undef => {
                        let d = a.get(1).cloned().unwrap_or(V::Null);
                        put(v, &arg(0).unwrap_or_default(), d.clone());
                        d
                    }
                    o => o,
                },
                _ => return Err(format!("unknown function {n}")),
            },
            (V::List(l), _) => match n {
                "append" => {
                    l.borrow_mut().push(a.first().cloned().unwrap_or(V::Null));
                    V::Null
                }
                "extend" => {
                    let more = a.first().map(items).unwrap_or_default();
                    l.borrow_mut().extend(more);
                    V::Null
                }
                "insert" => {
                    let at = a.first().and_then(number).unwrap_or(0.0).max(0.0) as usize;
                    let len = l.borrow().len();
                    l.borrow_mut().insert(at.min(len), a.get(1).cloned().unwrap_or(V::Null));
                    V::Null
                }
                "pop" => {
                    let mut l = l.borrow_mut();
                    let at = a.first().and_then(number).map(|v| if v < 0.0 { l.len() as i64 + v as i64 } else { v as i64 }).unwrap_or(l.len() as i64 - 1);
                    if at >= 0 && (at as usize) < l.len() { l.remove(at as usize) } else { V::Undef }
                }
                "index" => V::Int(l.borrow().iter().position(|x| a.first().map(|y| same(x, y)).unwrap_or(false)).map(|i| i as i64).unwrap_or(-1)),
                "count" => V::Int(l.borrow().iter().filter(|x| a.first().map(|y| same(x, y)).unwrap_or(false)).count() as i64),
                "copy" => list(l.borrow().clone()),
                "reverse" => {
                    l.borrow_mut().reverse();
                    V::Null
                }
                _ => return Err(format!("unknown list function {n}")),
            },
            (V::Func("loop"), _) => V::Undef,
            _ => return Err(format!("unknown function {n}")),
        })
    }

    fn filter(&mut self, v: V, n: &str, a: Vec<V>, k: Vec<(String, V)>) -> Result<V, String> {
        let arg = |i: usize, name: &str| a.get(i).cloned().or_else(|| k.iter().find(|(q, _)| q == name).map(|(_, v)| v.clone()));
        Ok(match n {
            "tojson" => {
                let indent = arg(0, "indent").and_then(|v| number(&v)).map(|v| v as usize).filter(|_| k.iter().any(|(q, _)| q == "indent") || a.len() == 1);
                let (mut item, mut key) = (if indent.is_some() { "," } else { ", " }.to_string(), ": ".to_string());
                if let Some((_, V::List(l))) = k.iter().find(|(q, _)| q == "separators") {
                    let l = l.borrow();
                    item = l.first().map(text).unwrap_or(item);
                    key = l.get(1).map(text).unwrap_or(key);
                }
                let flag = |n: &str| k.iter().find(|(q, _)| q == n).map(|(_, v)| truthy(v)).unwrap_or(false);
                let mut out = String::new();
                dump(&v, &Js { indent, item, key, sort: flag("sort_keys"), ascii: flag("ensure_ascii") }, 0, &mut out);
                s(&out)
            }
            "trim" => s(&strip(&text(&v), a.first().map(text), true, true)),
            "string" => s(&text(&v)),
            "length" | "count" => V::Int(match &v {
                V::Str(t) => t.chars().count(),
                V::List(l) => l.borrow().len(),
                V::Map(m) => m.borrow().len(),
                _ => 0,
            } as i64),
            "default" | "d" => {
                let loose = arg(1, "boolean").map(|b| truthy(&b)).unwrap_or(false);
                if matches!(v, V::Undef) || loose && !truthy(&v) { arg(0, "default_value").unwrap_or(s("")) } else { v }
            }
            "upper" => s(&text(&v).to_uppercase()),
            "lower" => s(&text(&v).to_lowercase()),
            "title" => s(&title(&text(&v))),
            "capitalize" => s(&cap(&text(&v))),
            "replace" => s(&match a.get(2).and_then(number) {
                Some(m) => text(&v).replacen(&a.first().map(text).unwrap_or_default(), &a.get(1).map(text).unwrap_or_default(), m as usize),
                None => text(&v).replace(&a.first().map(text).unwrap_or_default(), &a.get(1).map(text).unwrap_or_default()),
            }),
            "join" => {
                let by = arg(0, "d").map(|v| text(&v)).unwrap_or_default();
                let of = k.iter().find(|(q, _)| q == "attribute").map(|(_, v)| text(v));
                s(&items(&v).iter().map(|x| of.as_ref().map(|o| text(&get(x, o))).unwrap_or_else(|| text(x))).collect::<Vec<_>>().join(&by))
            }
            "first" => items(&v).first().cloned().unwrap_or(V::Undef),
            "last" => items(&v).last().cloned().unwrap_or(V::Undef),
            "list" => list(items(&v)),
            "items" | "dictsort" => {
                let mut l: Vec<(String, V)> = if let V::Map(m) = &v { m.borrow().clone() } else { Vec::new() };
                if n == "dictsort" {
                    l.sort_by(|a, b| a.0.cmp(&b.0));
                }
                list(l.into_iter().map(|(k, v)| list(vec![s(&k), v])).collect())
            }
            "int" => V::Int(match &v {
                V::Str(t) => t.trim().parse::<f64>().unwrap_or(0.0) as i64,
                o => number(o).unwrap_or(0.0) as i64,
            }),
            "float" => V::Num(match &v {
                V::Str(t) => t.trim().parse().unwrap_or(0.0),
                o => number(o).unwrap_or(0.0),
            }),
            "abs" => match v {
                V::Int(n) => V::Int(n.abs()),
                o => V::Num(number(&o).unwrap_or(0.0).abs()),
            },
            "round" => V::Num(number(&v).unwrap_or(0.0).round()),
            "reverse" => match &v {
                V::Str(t) => s(&t.chars().rev().collect::<String>()),
                o => {
                    let mut l = items(o);
                    l.reverse();
                    list(l)
                }
            },
            "sort" => {
                let by = k.iter().find(|(q, _)| q == "attribute").map(|(_, v)| text(v));
                let mut l = items(&v);
                l.sort_by(|a, b| match &by {
                    Some(k) => less(&get(a, k), &get(b, k)),
                    None => less(a, b),
                });
                if arg(0, "reverse").map(|v| truthy(&v)).unwrap_or(false) {
                    l.reverse();
                }
                list(l)
            }
            "unique" => {
                let mut l: Vec<V> = Vec::new();
                for x in items(&v) {
                    if !l.iter().any(|y| same(&x, y)) {
                        l.push(x);
                    }
                }
                list(l)
            }
            "sum" => V::Num(items(&v).iter().filter_map(number).sum()),
            "min" => items(&v).into_iter().min_by(less).unwrap_or(V::Undef),
            "max" => items(&v).into_iter().max_by(less).unwrap_or(V::Undef),
            "map" => {
                if let Some((_, by)) = k.iter().find(|(q, _)| q == "attribute") {
                    let by = text(by);
                    let d = k.iter().find(|(q, _)| q == "default").map(|(_, v)| v.clone());
                    list(items(&v).iter().map(|x| match get(x, &by) { V::Undef => d.clone().unwrap_or(V::Undef), o => o }).collect())
                } else {
                    let f = a.first().map(text).unwrap_or_default();
                    let more: Vec<V> = a.iter().skip(1).cloned().collect();
                    list(items(&v).into_iter().map(|x| self.filter(x, &f, more.clone(), Vec::new())).collect::<Result<_, _>>()?)
                }
            }
            "selectattr" | "rejectattr" | "select" | "reject" => {
                let by_attr = n.ends_with("attr");
                let key = a.first().map(text).unwrap_or_default();
                let at = by_attr as usize;
                let test = a.get(at).map(text);
                let more: Vec<V> = a.iter().skip(at + 1).cloned().collect();
                let keep = n.starts_with("select");
                let mut out = Vec::new();
                for x in items(&v) {
                    let y = if by_attr { get(&x, &key) } else { x.clone() };
                    let ok = match &test {
                        Some(t) => self.test(&y, t, &more)?,
                        None => truthy(&y),
                    };
                    if ok == keep {
                        out.push(x);
                    }
                }
                list(out)
            }
            "indent" => {
                let w = " ".repeat(a.first().and_then(number).unwrap_or(4.0) as usize);
                let first = arg(1, "first").map(|v| truthy(&v)).unwrap_or(false);
                s(&text(&v).split('\n').enumerate().map(|(i, l)| if i == 0 && !first || l.is_empty() { l.to_string() } else { format!("{w}{l}") }).collect::<Vec<_>>().join("\n"))
            }
            "escape" | "e" => s(&text(&v).replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&#34;").replace('\'', "&#39;")),
            "safe" | "forceescape" => v,
            "wordcount" => V::Int(text(&v).split_whitespace().count() as i64),
            "format" => s(&percent(&text(&v), &list(a))),
            "attr" => get(&v, &a.first().map(text).unwrap_or_default()),
            "batch" => {
                let n = a.first().and_then(number).unwrap_or(1.0).max(1.0) as usize;
                list(items(&v).chunks(n).map(|c| list(c.to_vec())).collect())
            }
            _ => return Err(format!("unknown filter {n}")),
        })
    }

    fn test(&mut self, v: &V, n: &str, a: &[V]) -> Result<bool, String> {
        Ok(match n {
            "defined" => !matches!(v, V::Undef | V::Bound(_)),
            "undefined" => matches!(v, V::Undef | V::Bound(_)),
            "none" | "None" => matches!(v, V::Null),
            "string" => matches!(v, V::Str(_)),
            "number" => matches!(v, V::Int(_) | V::Num(_)),
            "integer" => matches!(v, V::Int(_)),
            "float" => matches!(v, V::Num(_)),
            "boolean" => matches!(v, V::Bool(_)),
            "true" => matches!(v, V::Bool(true)),
            "false" => matches!(v, V::Bool(false)),
            "mapping" => matches!(v, V::Map(_)),
            "iterable" | "sequence" => matches!(v, V::List(_) | V::Map(_) | V::Str(_)),
            "callable" => matches!(v, V::Macro(_) | V::Func(_) | V::Bound(_)),
            "odd" => number(v).map(|n| n as i64 % 2 != 0).unwrap_or(false),
            "even" => number(v).map(|n| n as i64 % 2 == 0).unwrap_or(false),
            "divisibleby" => number(v).zip(a.first().and_then(number)).map(|(x, y)| x % y == 0.0).unwrap_or(false),
            "equalto" | "eq" | "==" => a.first().map(|b| same(v, b)).unwrap_or(false),
            "ne" | "!=" => !a.first().map(|b| same(v, b)).unwrap_or(false),
            "gt" | "greaterthan" => a.first().map(|b| less(v, b).is_gt()).unwrap_or(false),
            "lt" | "lessthan" => a.first().map(|b| less(v, b).is_lt()).unwrap_or(false),
            "ge" => a.first().map(|b| less(v, b).is_ge()).unwrap_or(false),
            "le" => a.first().map(|b| less(v, b).is_le()).unwrap_or(false),
            "in" => a.first().map(|b| match b {
                V::Str(t) => t.contains(&text(v)),
                o => items(o).iter().any(|i| same(i, v)),
            }).unwrap_or(false),
            "sameas" => matches!((v, a.first()), (V::Bool(x), Some(V::Bool(y))) if x == y) || matches!((v, a.first()), (V::Null, Some(V::Null))),
            "lower" => text(v) == text(v).to_lowercase(),
            "upper" => text(v) == text(v).to_uppercase(),
            "startingwith" => a.first().map(|b| text(v).starts_with(&text(b))).unwrap_or(false),
            _ => return Err(format!("unknown test {n}")),
        })
    }

    fn assign(&mut self, to: &Ex, v: V) -> Result<(), String> {
        match to {
            Ex::Name(n) => {
                self.scopes.last_mut().unwrap().insert(n.clone(), v);
            }
            Ex::Attr(o, n) => {
                let m = self.eval(o)?;
                put(&m, n, v);
            }
            Ex::Item(o, k) => {
                let m = self.eval(o)?;
                let k = self.eval(k)?;
                match (&m, &k) {
                    (V::List(l), V::Int(i)) => {
                        if let Some(x) = l.borrow_mut().get_mut(*i as usize) {
                            *x = v;
                        }
                    }
                    _ => put(&m, &text(&k), v),
                }
            }
            _ => return Err("cannot set this".into()),
        }
        Ok(())
    }

    fn run(&mut self, nodes: &[Node], out: &mut String) -> Result<Flow, String> {
        for n in nodes {
            match n {
                Node::Text(t) => out.push_str(t),
                Node::Out(e) => {
                    let v = self.eval(e)?;
                    if !matches!(v, V::Bound(_)) {
                        out.push_str(&text(&v));
                    }
                }
                Node::Set(to, e) => {
                    let v = self.eval(e)?;
                    if to.len() == 1 {
                        self.assign(&to[0], v)?;
                    } else {
                        for (t, x) in to.iter().zip(items(&v)) {
                            self.assign(t, x)?;
                        }
                    }
                }
                Node::SetBlock(to, b, fs) => {
                    let mut t = String::new();
                    self.run(b, &mut t)?;
                    let mut v = s(&t);
                    for (n, a) in fs {
                        let a: Vec<V> = a.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?;
                        v = self.filter(v, n, a, Vec::new())?;
                    }
                    self.assign(to, v)?;
                }
                Node::Filter(fs, b) => {
                    let mut t = String::new();
                    self.run(b, &mut t)?;
                    let mut v = s(&t);
                    for (n, a) in fs {
                        let a: Vec<V> = a.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?;
                        v = self.filter(v, n, a, Vec::new())?;
                    }
                    out.push_str(&text(&v));
                }
                Node::Plain(b) => match self.run(b, out)? {
                    Flow::Next => {}
                    f => return Ok(f),
                },
                Node::Call(e, b) => {
                    let m = V::Macro(Rc::new(Macro { args: Vec::new(), body: b.clone() }));
                    if let Ex::Call(f, a, k) = e {
                        let f = self.eval(f)?;
                        let a: Vec<V> = a.iter().map(|x| self.eval(x)).collect::<Result<_, _>>()?;
                        let mut k: Vec<(String, V)> = k.iter().map(|(n, x)| self.eval(x).map(|v| (n.clone(), v))).collect::<Result<_, _>>()?;
                        k.push(("caller".into(), m));
                        out.push_str(&text(&self.call(&f, a, k)?));
                    }
                }
                Node::Macro(n, args, body) => {
                    let m = V::Macro(Rc::new(Macro { args: args.clone(), body: body.clone() }));
                    self.scopes[0].insert(n.clone(), m);
                }
                Node::If(arms) => {
                    for (c, b) in arms {
                        let go = match c {
                            Some(c) => truthy(&self.eval(c)?),
                            None => true,
                        };
                        if go {
                            match self.run(b, out)? {
                                Flow::Next => {}
                                f => return Ok(f),
                            }
                            break;
                        }
                    }
                }
                Node::For(names, it, cond, b, other) => {
                    let v = self.eval(it)?;
                    let mut all = items(&v);
                    if let Some(c) = cond {
                        let mut keep = Vec::new();
                        for x in all {
                            self.scopes.push(HashMap::new());
                            self.name_all(names, &x);
                            let ok = self.eval(c).map(|v| truthy(&v));
                            self.scopes.pop();
                            if ok? {
                                keep.push(x);
                            }
                        }
                        all = keep;
                    }
                    if all.is_empty() {
                        self.run(other, out)?;
                        continue;
                    }
                    let n = all.len();
                    let mut end = Ok(());
                    for (i, x) in all.iter().enumerate() {
                        self.scopes.push(HashMap::new());
                        self.name_all(names, x);
                        let l = map(vec![
                            ("index", V::Int(i as i64 + 1)),
                            ("index0", V::Int(i as i64)),
                            ("revindex", V::Int((n - i) as i64)),
                            ("revindex0", V::Int((n - i - 1) as i64)),
                            ("first", V::Bool(i == 0)),
                            ("last", V::Bool(i + 1 == n)),
                            ("length", V::Int(n as i64)),
                            ("previtem", if i > 0 { all[i - 1].clone() } else { V::Undef }),
                            ("nextitem", all.get(i + 1).cloned().unwrap_or(V::Undef)),
                        ]);
                        self.scopes.last_mut().unwrap().insert("loop".into(), l);
                        let r = self.run(b, out);
                        self.scopes.pop();
                        match r {
                            Ok(Flow::Break) => break,
                            Ok(_) => {}
                            Err(e) => {
                                end = Err(e);
                                break;
                            }
                        }
                    }
                    end?;
                }
                Node::Break => return Ok(Flow::Break),
                Node::Continue => return Ok(Flow::Continue),
            }
        }
        Ok(Flow::Next)
    }

    fn name_all(&mut self, names: &[String], x: &V) {
        let sc = self.scopes.last_mut().unwrap();
        if names.len() == 1 {
            sc.insert(names[0].clone(), x.clone());
        } else {
            for (n, v) in names.iter().zip(items(x)) {
                sc.insert(n.clone(), v);
            }
        }
    }
}

fn percent(t: &str, v: &V) -> String {
    let mut args = match v {
        V::List(l) => l.borrow().clone(),
        o => vec![o.clone()],
    }
    .into_iter();
    let mut out = String::new();
    let mut c = t.chars().peekable();
    while let Some(ch) = c.next() {
        if ch != '%' {
            out.push(ch);
            continue;
        }
        let mut spec = String::new();
        while c.peek().map(|x| x.is_ascii_digit() || *x == '.' || *x == '-').unwrap_or(false) {
            spec.push(c.next().unwrap());
        }
        match c.next() {
            Some('%') => out.push('%'),
            Some('f') => {
                let p = spec.split('.').nth(1).and_then(|p| p.parse().ok()).unwrap_or(6);
                out.push_str(&format!("{:.*}", p, args.next().as_ref().and_then(number).unwrap_or(0.0)));
            }
            Some(_) => out.push_str(&args.next().as_ref().map(text).unwrap_or_default()),
            None => {}
        }
    }
    out
}

pub fn date(f: &str) -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0);
    let days = secs.div_euclid(86400);
    let rest = secs.rem_euclid(86400);
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z.rem_euclid(146097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + (m <= 2) as i64;
    const MONTHS: [&str; 12] = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    const DAYS: [&str; 7] = ["Thursday", "Friday", "Saturday", "Sunday", "Monday", "Tuesday", "Wednesday"];
    let (mon, day) = (MONTHS[(m - 1) as usize], DAYS[days.rem_euclid(7) as usize]);
    f.replace("%Y", &y.to_string())
        .replace("%m", &format!("{m:02}"))
        .replace("%d", &format!("{d:02}"))
        .replace("%-d", &d.to_string())
        .replace("%B", mon)
        .replace("%b", &mon[..3])
        .replace("%A", day)
        .replace("%a", &day[..3])
        .replace("%H", &format!("{:02}", rest / 3600))
        .replace("%M", &format!("{:02}", rest / 60 % 60))
        .replace("%S", &format!("{:02}", rest % 60))
}

impl Template {
    pub fn parse(src: &str) -> Result<Template, String> {
        let mut b = Build { p: split(src)?.into_iter().peekable() };
        let (nodes, _, _) = b.body(&[])?;
        Ok(Template { nodes, text: src.to_string() })
    }

    pub fn render(&self, vars: Vec<(&str, V)>) -> Result<String, String> {
        let mut r = Run { scopes: vec![vars.into_iter().map(|(k, v)| (k.to_string(), v)).collect()], depth: 0 };
        let mut out = String::new();
        r.run(&self.nodes, &mut out)?;
        Ok(out)
    }
}
