use crate::json::Json;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

static HEARD: Mutex<Option<String>> = Mutex::new(None);
static FULL: AtomicBool = AtomicBool::new(false);

pub fn watch(on: bool) {
    FULL.store(false, Ordering::Relaxed);
    *HEARD.lock().unwrap_or_else(|e| e.into_inner()) = on.then(String::new);
}

pub fn full() -> bool {
    FULL.load(Ordering::Relaxed)
}

pub fn heard(text: &str) {
    if let Some(all) = HEARD.lock().unwrap_or_else(|e| e.into_inner()).as_mut() {
        all.push_str(text);
        FULL.store(ended(all), Ordering::Relaxed);
    }
}

fn numbered(l: &str) -> bool {
    let l = l.trim().trim_start_matches(['*', '#', '-', ' ', '•']);
    let digits = l.chars().take_while(|c| c.is_ascii_digit()).count();
    (1..=2).contains(&digits) && l[digits..].starts_with(['.', ')', ':'])
}

fn ended(text: &str) -> bool {
    let lines: Vec<&str> = text.lines().filter(|l| !l.trim().is_empty()).collect();
    let rows = lines.iter().filter(|l| numbered(l)).count();
    text.contains("```") || rows >= 2 && lines.last().is_some_and(|l| !numbered(l) && !l.trim().chars().all(|c| c.is_ascii_digit() || "*#-• ".contains(c)) && !text.ends_with('\n'))
}

pub const ASK: &str = "[First answer the user in one or two short sentences: what you will do about this now, in the language of the request. Be concrete and name the parts you will make or change. If the work has more than one real step, write your plan below that as 2 to 6 short lines. Every line is one big goal that the user can see finished, never a single command, edit or tool call. It has at most 8 words and starts with its number, like: 1. Look at the project. The last line is the check of the result. Plan only what was asked for. If it is one small step, write only the sentence. No heading, no question, no code, and do not use a tool now.]";
pub const AGAIN: &str = "[This is a new request. The plan from before is finished: do not repeat it, do not go on with it and do not list what is already done. Plan only what is new now, and start again with number 1.]\n";
pub const DO: &str = "[Good. Now do exactly that and nothing beyond it.]";
pub const GO: &str = "[Good. Now do step 1 with the tools, then the others one after the other.]";
pub const LATE: &str = "[This takes more than a few steps. Write down the plan as 3 to 8 short lines: first what is already done, then what is still open. Every line is one big goal, never a single command or edit, has at most 8 words and starts with its number. The last line is the check of the result. Write only these lines, in the language of the request, and do not use a tool now.]";
pub const ON: &str = "[Good. Go on with the next open step.]";
pub const ALOUD: &str = " Begin each new step with the word Step and its number.";

#[derive(Default)]
pub struct Plan {
    pub items: Vec<String>,
    pub at: usize,
    pub asked: usize,
    pub all: bool,
}

pub fn read(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in text.lines() {
        let l = l.trim().trim_start_matches(['*', '#', '-', ' ', '•']);
        let digits = l.chars().take_while(|c| c.is_ascii_digit()).count();
        let rest = &l[digits..];
        if digits == 0 || digits > 2 || !rest.starts_with(['.', ')', ':']) {
            continue;
        }
        let words = rest[1..].replace("**", "").replace('`', "");
        let words = words.trim().trim_end_matches(['.', ':', ',', ';']).trim();
        if words.len() < 3 {
            continue;
        }
        let short: String = if words.chars().count() > 90 { words.chars().take(88).collect::<String>().trim_end().to_string() + "…" } else { words.to_string() };
        if !out.contains(&short) {
            out.push(short);
        }
    }
    out.truncate(10);
    if out.len() < 2 { Vec::new() } else { out }
}

pub fn big(ask: &str) -> bool {
    let words = ask.split_whitespace().count();
    let low = format!(" {} ", ask.to_lowercase());
    let parts = low.matches([',', '.', ';', '\n', ':']).count() + [" and ", " then ", " also ", " und ", " dann ", " y ", " et ", " e "].iter().map(|w| low.matches(w).count()).sum::<usize>();
    words >= 22 && parts >= 2 || words >= 45
}

pub fn several(ask: &str) -> bool {
    let low = format!(" {} ", ask.to_lowercase());
    big(ask) || ask.split_whitespace().count() >= 9 && [",", ". ", ";", "\n", " and ", " then ", " after ", " und ", " dann ", " y ", " et ", " e "].iter().map(|w| low.matches(w).count()).sum::<usize>() >= 2
}

impl Plan {
    pub fn place(&self) -> String {
        let list = self.items.iter().enumerate().map(|(i, t)| format!("{}. {t}", i + 1)).collect::<Vec<_>>().join("\n");
        format!("[Check] This is the plan:\n{list}\nLook at everything you did above. Which of these steps is the first one that is not finished yet? Answer only with its number, or with 0 if all of them are finished.")
    }

    pub fn echoed(&self, said: &str) -> bool {
        let again = read(said);
        let words = |s: &str| s.to_lowercase().split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() > 3).map(str::to_string).collect::<Vec<_>>();
        self.items.len() >= 2 && again.len() * 3 >= self.items.len() * 2 && {
            let mine: Vec<String> = self.items.iter().flat_map(|i| words(i)).collect();
            let theirs: Vec<String> = again.iter().flat_map(|i| words(i)).collect();
            theirs.iter().filter(|w| mine.contains(w)).count() * 2 >= theirs.len().max(1) && said.lines().filter(|l| !l.trim().is_empty()).count() <= again.len() + 2
        }
    }

    pub fn tell(&self, id: &str, over: bool) {
        if self.items.is_empty() {
            return;
        }
        let list: Vec<Json> = self.items.iter().map(|i| Json::from(i.as_str())).collect();
        crate::ipc::send(&Json::obj().set("type", "plan").set("id", id).set("items", list).set("at", if over { self.items.len() } else { self.at }).set("over", over));
    }

    pub fn hear(&mut self, id: &str, said: &str) {
        let low = said.to_lowercase();
        let hit = ["step ", "schritt "].iter().filter_map(|w| low.rfind(w).map(|i| (i, i + w.len()))).max();
        if let Some((_, from)) = hit.filter(|_| !self.items.is_empty()) {
            let n: String = low[from..].chars().take_while(|c| c.is_ascii_digit()).collect();
            if !n.is_empty() {
                self.step(id, &n, false);
            }
        }
    }

    pub fn last(&mut self, id: &str) {
        if self.items.len() > self.at + 1 {
            self.at = self.items.len() - 1;
            self.tell(id, false);
        }
    }

    pub fn step(&mut self, id: &str, said: &str, far: bool) {
        let n: String = said.chars().skip_while(|c| !c.is_ascii_digit()).take_while(|c| c.is_ascii_digit()).collect();
        let n = n.parse::<usize>().ok();
        self.all = n == Some(0);
        if self.all {
            return self.last(id);
        }
        let Some(n) = n.filter(|n| (1..=self.items.len()).contains(n)) else { return };
        if n - 1 > self.at {
            self.at = if far { n - 1 } else { (n - 1).min(self.at + 2) };
            self.tell(id, false);
        }
    }
}
