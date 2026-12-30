use std::cell::Cell;

enum Node {
    Char(char),
    Any,
    Set(Vec<(char, char)>, bool),
    Start,
    End,
    Edge(bool),
    Group(Vec<Vec<Item>>),
}

struct Item {
    node: Node,
    least: usize,
    most: usize,
    lazy: bool,
}

pub struct Rx {
    ways: Vec<Vec<Item>>,
}

const STEPS: usize = 60_000;
const ROUNDS: usize = 200;

pub fn looks(q: &str) -> bool {
    let b: Vec<char> = q.chars().collect();
    q.starts_with('^')
        || q.ends_with('$')
        || q.contains(".*")
        || q.contains(".+")
        || (0..b.len()).any(|i| match b[i] {
            '|' => i > 0 && i + 1 < b.len() && b[i - 1] != ' ' && b[i - 1] != '|' && b[i + 1] != '|',
            '\\' => b.get(i + 1).is_some_and(|c| "dwsbDWSB.()[]{}*+?|$^/".contains(*c)),
            '[' => b[i + 1..].iter().position(|c| *c == ']').is_some_and(|n| n > 1 && b.get(i + n + 2).is_some_and(|c| "+*?{".contains(*c))),
            _ => false,
        })
}

fn class(c: char) -> Option<(Vec<(char, char)>, bool)> {
    let set = match c.to_ascii_lowercase() {
        'd' => vec![('0', '9')],
        'w' => vec![('0', '9'), ('a', 'z'), ('A', 'Z'), ('_', '_'), ('\u{c0}', '\u{24f}')],
        's' => vec![(' ', ' '), ('\t', '\r'), ('\u{a0}', '\u{a0}')],
        _ => return None,
    };
    Some((set, c.is_ascii_uppercase()))
}

fn plain(c: char) -> char {
    match c {
        't' => '\t',
        'n' => '\n',
        'r' => '\r',
        c => c,
    }
}

struct Reader {
    s: Vec<char>,
    i: usize,
}

impl Reader {
    fn ways(&mut self, deep: usize) -> Option<Vec<Vec<Item>>> {
        let mut all = vec![Vec::new()];
        while let Some(&c) = self.s.get(self.i) {
            if c == ')' {
                return (deep > 0).then_some(all);
            }
            self.i += 1;
            let node = match c {
                '|' => {
                    all.push(Vec::new());
                    continue;
                }
                '.' => Node::Any,
                '^' => Node::Start,
                '$' => Node::End,
                '(' => {
                    if self.s.get(self.i) == Some(&'?') {
                        match self.s.get(self.i + 1) {
                            Some(':') => self.i += 2,
                            Some('i') if self.s.get(self.i + 2) == Some(&')') => {
                                self.i += 3;
                                continue;
                            }
                            _ => return None,
                        }
                    }
                    let inner = self.ways(deep + 1)?;
                    if self.s.get(self.i) != Some(&')') {
                        return None;
                    }
                    self.i += 1;
                    Node::Group(inner)
                }
                '[' => self.set()?,
                '\\' => {
                    let e = *self.s.get(self.i)?;
                    self.i += 1;
                    match e {
                        'b' => Node::Edge(true),
                        'B' => Node::Edge(false),
                        e => class(e).map(|(s, no)| Node::Set(s, no)).unwrap_or(Node::Char(plain(e))),
                    }
                }
                '*' | '+' | '?' => return None,
                c => Node::Char(c),
            };
            let (least, most) = self.times()?;
            let lazy = (least, most) != (1, 1) && self.s.get(self.i) == Some(&'?');
            self.i += lazy as usize;
            all.last_mut()?.push(Item { node, least, most, lazy });
        }
        (deep == 0).then_some(all)
    }

    fn times(&mut self) -> Option<(usize, usize)> {
        let got = match self.s.get(self.i) {
            Some('*') => (0, usize::MAX),
            Some('+') => (1, usize::MAX),
            Some('?') => (0, 1),
            Some('{') => {
                let end = self.s[self.i..].iter().position(|c| *c == '}');
                let body: String = match end {
                    Some(n) => self.s[self.i + 1..self.i + n].iter().collect(),
                    None => return Some((1, 1)),
                };
                let (a, b) = match body.split_once(',') {
                    Some((a, "")) => (a.trim().parse().ok(), Some(usize::MAX)),
                    Some((a, b)) => (a.trim().parse().ok(), b.trim().parse().ok()),
                    None => (body.trim().parse().ok(), body.trim().parse().ok()),
                };
                let (Some(a), Some(b)) = (a, b) else { return Some((1, 1)) };
                self.i += end? + 1;
                return Some((a, b));
            }
            _ => return Some((1, 1)),
        };
        self.i += 1;
        Some(got)
    }

    fn set(&mut self) -> Option<Node> {
        let no = self.s.get(self.i) == Some(&'^');
        self.i += no as usize;
        let (mut set, from) = (Vec::new(), self.i);
        loop {
            let mut c = *self.s.get(self.i)?;
            self.i += 1;
            if c == ']' && self.i > from + 1 {
                return Some(Node::Set(set, no));
            }
            if c == '\\' {
                let e = *self.s.get(self.i)?;
                self.i += 1;
                if let Some((s, false)) = class(e) {
                    set.extend(s);
                    continue;
                }
                c = plain(e);
            }
            if self.s.get(self.i) == Some(&'-') && self.s.get(self.i + 1).is_some_and(|c| *c != ']') {
                let to = self.s[self.i + 1];
                self.i += 2;
                set.push((c, to));
            } else {
                set.push((c, c));
            }
        }
    }
}

fn low(c: char) -> char {
    c.to_lowercase().next().unwrap_or(c)
}

fn same(n: &Node, c: char) -> bool {
    match n {
        Node::Char(x) => *x == c || low(*x) == low(c),
        Node::Any => true,
        Node::Set(s, no) => s.iter().any(|(a, b)| (*a..=*b).contains(&c) || (*a..=*b).contains(&low(c)) || c.to_uppercase().next().is_some_and(|u| (*a..=*b).contains(&u))) != *no,
        _ => false,
    }
}

fn wordy(c: Option<&char>) -> bool {
    c.is_some_and(|c| c.is_alphanumeric() || *c == '_')
}

fn run(seq: &[Item], s: &[char], at: usize, left: &Cell<usize>, then: &mut dyn FnMut(usize) -> bool) -> bool {
    let Some((it, rest)) = seq.split_first() else { return then(at) };
    if left.get() == 0 {
        return false;
    }
    left.set(left.get() - 1);
    match &it.node {
        Node::Char(_) | Node::Any | Node::Set(..) => {
            let n = s[at..].iter().take(it.most).take_while(|c| same(&it.node, **c)).count();
            if n < it.least {
                return false;
            }
            if it.lazy {
                (it.least..=n).any(|k| run(rest, s, at + k, left, then))
            } else {
                (it.least..=n).rev().any(|k| run(rest, s, at + k, left, then))
            }
        }
        Node::Start => at == 0 && run(rest, s, at, left, then),
        Node::End => at == s.len() && run(rest, s, at, left, then),
        Node::Edge(want) => (wordy(at.checked_sub(1).and_then(|i| s.get(i))) != wordy(s.get(at))) == *want && run(rest, s, at, left, then),
        Node::Group(ways) => again(it, ways, 0, rest, s, at, left, then),
    }
}

#[allow(clippy::too_many_arguments)]
fn again(it: &Item, ways: &[Vec<Item>], done: usize, rest: &[Item], s: &[char], at: usize, left: &Cell<usize>, then: &mut dyn FnMut(usize) -> bool) -> bool {
    if it.lazy && done >= it.least && run(rest, s, at, left, then) {
        return true;
    }
    if done < it.most.min(ROUNDS) && ways.iter().any(|w| run(w, s, at, left, &mut |to| (to > at || done < it.least) && again(it, ways, done + 1, rest, s, to, left, then))) {
        return true;
    }
    !it.lazy && done >= it.least && run(rest, s, at, left, then)
}

impl Rx {
    pub fn new(q: &str) -> Option<Rx> {
        let mut r = Reader { s: q.chars().collect(), i: 0 };
        let ways = r.ways(0)?;
        (r.i == r.s.len() && ways.iter().any(|w| !w.is_empty())).then_some(Rx { ways })
    }

    pub fn needles(&self) -> Option<Vec<String>> {
        self.ways
            .iter()
            .map(|w| {
                let (mut best, mut now) = (String::new(), String::new());
                for it in w {
                    match it.node {
                        Node::Char(c) if c.is_ascii() && (it.least, it.most) == (1, 1) => now.push(c.to_ascii_lowercase()),
                        _ => now.clear(),
                    }
                    if now.len() > best.len() {
                        best = now.clone();
                    }
                }
                (best.len() > 2).then_some(best)
            })
            .collect()
    }

    pub fn hits(&self, line: &str) -> bool {
        let s: Vec<char> = line.chars().take(20_000).collect();
        let left = Cell::new(STEPS);
        (0..=s.len()).any(|at| self.ways.iter().any(|w| run(w, &s, at, &left, &mut |_| true)))
    }
}
