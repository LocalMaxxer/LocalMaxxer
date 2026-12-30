use super::calls::{self, Ev, Reader, THINK};
use super::jinja::{self, from_json, list, map, s, V};
use super::General;
use crate::ipc;
use crate::json::{self, Json};
use crate::model;
use crate::runtime::{GenParams, Turn};
use crate::tokenizer::{ChatMessage, Effort, StreamDecoder, ToolCall, Tokenizer};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Instant;

static TAIL: AtomicUsize = AtomicUsize::new(0);

struct Round {
    ask: Vec<u32>,
    same: usize,
    said: Vec<u32>,
    text: String,
    calls: Vec<String>,
}

#[derive(Default)]
struct Own {
    home: String,
    asked: Vec<(Vec<u32>, usize)>,
    rounds: Vec<Round>,
    swaps: Vec<(Vec<u32>, Vec<u32>)>,
}

static OWN: Mutex<Vec<Own>> = Mutex::new(Vec::new());

impl Own {
    fn swap(&self, ids: &mut Vec<u32>) {
        let mut from = 0;
        for (key, own) in &self.swaps {
            if let Some(i) = (from..ids.len().saturating_sub(key.len() - 1)).find(|&i| ids[i] == key[0] && ids[i..i + key.len()] == key[..]) {
                ids.splice(i..i + key.len(), own.iter().copied());
                from = i + own.len() - 1;
            }
        }
    }

    fn learn(&mut self, messages: &[ChatMessage], ids: &mut Vec<u32>, stops: &[u32]) {
        let mine = |r: &Round| {
            let said = |m: &ChatMessage| m.role == "assistant" && m.content.trim() == r.text.trim() && m.tool_calls.iter().map(|c| &c.name).eq(r.calls.iter());
            r.same > 0 && ids.len() > r.same && ids[..r.same] == r.ask[..r.same] && messages.iter().any(said)
        };
        let Some(i) = self.rounds.iter().rposition(mine) else { return };
        let same = self.rounds[i].same;
        let Some(end) = ids[same..].iter().position(|t| stops.contains(t)).map(|i| same + i) else { return };
        let r = self.rounds.remove(i);
        let mut own = r.ask[r.same - 1..].to_vec();
        own.extend(&r.said);
        own.push(ids[end]);
        let key = ids[r.same - 1..=end].to_vec();
        if key != own {
            ids.splice(r.same - 1..=end, own.iter().copied());
            self.swaps.push((key, own));
        }
    }
}

fn own_of<'a>(all: &'a mut Vec<Own>, home: &str) -> &'a mut Own {
    let i = all.iter().position(|o| o.home == home).unwrap_or_else(|| {
        all.push(Own { home: home.to_string(), ..Default::default() });
        all.len() - 1
    });
    &mut all[i]
}

pub fn enter(home: &str) {
    let mut all = OWN.lock().unwrap_or_else(|e| e.into_inner());
    match all.iter().position(|o| o.home == home) {
        Some(i) => {
            let o = all.remove(i);
            all.insert(0, o);
        }
        None => all.insert(0, Own { home: home.to_string(), ..Default::default() }),
    }
    all[0].rounds.clear();
    all[0].asked.clear();
    all.truncate(6);
}

fn tool_list(tools: &str) -> Vec<Json> {
    if let Ok(Json::Arr(v)) = json::parse(tools) {
        return v;
    }
    tools.lines().filter_map(|l| json::parse(l.trim()).ok()).collect()
}

pub fn tool_names(tools: &str) -> Vec<String> {
    tool_list(tools).iter().filter_map(|t| t.get("function").unwrap_or(t).str_of("name").map(str::to_string)).collect()
}

fn value_of(v: &str) -> Json {
    let t = v.trim();
    let first = t.chars().next().unwrap_or(' ');
    if matches!(t, "true" | "false" | "null") || first == '{' || first == '[' || (first.is_ascii_digit() || first == '-') && t.parse::<f64>().is_ok() && t.len() < 16 {
        json::parse(t).unwrap_or_else(|_| Json::from(v))
    } else {
        Json::from(v)
    }
}

fn call_json(c: &ToolCall) -> Json {
    Json::obj().set("name", c.name.as_str()).set("arguments", Json::Obj(c.args.iter().map(|(k, v)| (k.clone(), value_of(v))).collect()))
}

fn tool_text(tools: &[Json]) -> String {
    let mut t = String::from("# Tools\n\nYou can use these functions:\n<tools>\n");
    for x in tools {
        t.push_str(&x.to_string());
        t.push('\n');
    }
    t.push_str("</tools>\n\nTo use one, write only this and then stop:\n<tool_call>\n{\"name\": \"function-name\", \"arguments\": {\"argument-name\": \"value\"}}\n</tool_call>\nThe result comes back in the next message. When no function is needed, answer normally.");
    t
}

struct Shape {
    own_tools: bool,
    system: bool,
    roles: bool,
    keeps: bool,
}

fn shaped(messages: &[ChatMessage], tools: &[Json], sh: &Shape) -> Vec<V> {
    let mut sys: Vec<String> = messages.iter().filter(|m| m.role == "system" || m.role == "developer").map(|m| m.content.trim().to_string()).filter(|c| !c.is_empty()).collect();
    if !sh.own_tools && !tools.is_empty() {
        sys.push(tool_text(tools));
    }
    let sys = sys.join("\n\n");
    let mut out: Vec<(String, String, Vec<(&str, V)>)> = Vec::new();
    if sh.system && !sys.is_empty() {
        out.push(("system".into(), sys.clone(), Vec::new()));
    }
    let mut lead = if sh.system { String::new() } else { sys };
    let mut n = 0usize;
    let mut open: Vec<(String, String)> = Vec::new();
    for m in messages {
        match m.role.as_str() {
            "system" | "developer" => {}
            "user" => {
                let c = if lead.is_empty() { m.content.clone() } else { format!("{}\n\n{}", std::mem::take(&mut lead), m.content) };
                match out.last_mut().filter(|l| l.0 == "user" && sh.roles) {
                    Some(l) => l.1.push_str(&format!("\n\n{c}")),
                    None => out.push(("user".into(), c, Vec::new())),
                }
            }
            "assistant" => {
                let mut c = m.content.trim().to_string();
                let mut more = Vec::new();
                if !m.reasoning.trim().is_empty() {
                    more.push(("reasoning_content", s(m.reasoning.trim())));
                    if sh.keeps && c.is_empty() && !m.tool_calls.is_empty() {
                        more.push(("thinking", s(m.reasoning.trim())));
                    }
                }
                if !m.tool_calls.is_empty() {
                    if sh.own_tools {
                        let mut v = Vec::new();
                        open.clear();
                        for call in &m.tool_calls {
                            n += 1;
                            let id = format!("call{n:05}");
                            open.push((id.clone(), call.name.clone()));
                            let j = call_json(call);
                            v.push(map(vec![("id", s(&id)), ("type", s("function")), ("function", from_json(&j))]));
                        }
                        more.push(("tool_calls", list(v)));
                    } else {
                        for call in &m.tool_calls {
                            c.push_str(&format!("\n<tool_call>\n{}\n</tool_call>", call_json(call).to_string()));
                        }
                        c = c.trim().to_string();
                    }
                }
                out.push(("assistant".into(), c, more));
            }
            _ => {
                if sh.own_tools {
                    let (id, name) = if open.is_empty() { (format!("call{n:05}"), String::new()) } else { open.remove(0) };
                    out.push(("tool".into(), m.content.clone(), vec![("tool_call_id", s(&id)), ("name", s(&name))]));
                } else {
                    let c = format!("<tool_response>\n{}\n</tool_response>", m.content);
                    match out.last_mut().filter(|l| l.0 == "user") {
                        Some(l) => l.1.push_str(&format!("\n{c}")),
                        None => out.push(("user".into(), c, Vec::new())),
                    }
                }
            }
        }
    }
    if !lead.is_empty() {
        out.insert(0, ("user".into(), lead, Vec::new()));
    }
    out.into_iter()
        .map(|(role, c, more)| {
            let mut v = vec![("role", s(&role)), ("content", s(&c))];
            v.extend(more);
            map(v)
        })
        .collect()
}

fn effort_word(tpl: &str, e: Effort) -> Option<&'static str> {
    let list: &[&'static str] = match e {
        Effort::Off => &["none", "off", "no_think", "minimal", "low"],
        Effort::Low => &["low", "minimal", "medium"],
        Effort::High => &["high", "medium"],
        Effort::XHigh => &["xhigh", "max", "high"],
    };
    let i = tpl.find("reasoning_effort")?;
    let near = &tpl[i..];
    list.iter().find(|w| near.contains(&format!("'{w}'")) || near.contains(&format!("\"{w}\""))).copied().or(Some(match e {
        Effort::Off | Effort::Low => "low",
        Effort::High | Effort::XHigh => "high",
    }))
}

fn render(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, tools: &[Json], add_gen: bool) -> Result<String, String> {
    let any = tok.any.as_ref().ok_or("no chat format")?;
    let tpl = &any.template.text;
    let think = effort != Effort::Off;
    let own = any.own_tools;
    let has_system = tpl.contains("system") || !tpl.contains("role");
    let mut last = String::new();
    let keeps = calls::channels(tpl);
    for sh in [Shape { own_tools: own, system: has_system, roles: false, keeps }, Shape { own_tools: own, system: false, roles: true, keeps }, Shape { own_tools: false, system: has_system, roles: true, keeps }, Shape { own_tools: false, system: false, roles: true, keeps }] {
        let msgs = shaped(messages, tools, &sh);
        let give = sh.own_tools && !tools.is_empty();
        let mut vars = vec![
            ("messages", list(msgs)),
            ("tools", if give { list(tools.iter().map(from_json).collect()) } else { V::Null }),
            ("add_generation_prompt", V::Bool(add_gen)),
            ("bos_token", s(&any.bos_text)),
            ("eos_token", s(&any.eos_text)),
            ("enable_thinking", V::Bool(think)),
            ("thinking", V::Bool(think)),
            ("date_string", s(&jinja::date("%d %b %Y"))),
        ];
        if let Some(w) = effort_word(tpl, effort) {
            vars.push(("reasoning_effort", s(w)));
        }
        match any.template.render(vars) {
            Ok(t) => {
                let asked = messages.iter().rev().find(|m| m.role == "user").map(|m| m.content.trim().chars().take(24).collect::<String>()).unwrap_or_default();
                if asked.is_empty() || t.contains(&asked) || t.contains("< |") {
                    return Ok(t);
                }
                last = "the chat format left out the question".into();
            }
            Err(e) => last = e,
        }
    }
    Err(format!("The chat format of this model did not work: {last}"))
}

fn opened(t: &str) -> Option<&'static str> {
    let tail = &t[t.char_indices().rev().nth(60).map(|(i, _)| i).unwrap_or(0)..];
    THINK.iter().filter_map(|(a, b)| tail.rfind(a.trim_end()).filter(|i| !tail[*i..].contains(b)).map(|i| (i, *b))).max_by_key(|v| v.0).map(|v| v.1)
}

const FINAL: &str = "<|channel|>final<|message|>";

fn quiet(tpl: &str, t: &mut String, tools: bool) {
    if calls::channels(tpl) {
        if t.ends_with("<|start|>assistant") && !tools {
            t.push_str(FINAL);
        }
        return;
    }
    if tpl.contains("to=self") {
        if t.ends_with("<|start|>assistant") && !tools {
            t.push_str(" to=user<|message|>");
        }
        return;
    }
    if let Some(end) = opened(t) {
        let gap = if t.ends_with('\n') { "\n" } else { "" };
        t.push_str(&format!("{gap}{end}{}", if gap.is_empty() { "" } else { "\n\n" }));
        return;
    }
    let shut = THINK.iter().any(|(_, b)| t.trim_end().ends_with(b));
    if shut || tpl.contains("enable_thinking") {
        return;
    }
    if tpl.contains("[THINK]") {
        t.push_str("[THINK][/THINK]");
    } else if tpl.contains("<think>") {
        t.push_str("<think>\n\n</think>\n\n");
    }
}

pub fn prompt(tok: &Tokenizer, messages: &[ChatMessage], effort: Effort, tools: Option<&str>, add_gen: bool) -> Result<Vec<u32>, String> {
    let tools: Vec<Json> = tools.map(tool_list).unwrap_or_default();
    let tpl = &tok.any.as_ref().ok_or("no chat format")?.template.text;
    let mut t = render(tok, messages, effort, &tools, add_gen)?;
    if add_gen && effort == Effort::Off {
        quiet(tpl, &mut t, !tools.is_empty());
    }
    let mut ids = tok.encode_all(&t);
    let stops = &tok.any.as_ref().unwrap().stops;
    let mut all = OWN.lock().unwrap_or_else(|e| e.into_inner());
    let own = own_of(&mut all, &tok.any.as_ref().unwrap().home);
    own.swap(&mut ids);
    own.learn(messages, &mut ids, stops);
    if add_gen {
        let mut short = render(tok, messages, effort, &tools, false).map(|t| tok.encode_all(&t)).unwrap_or_default();
        own.swap(&mut short);
        let same = short.iter().zip(&ids).take_while(|(a, b)| a == b).count();
        TAIL.store((ids.len() - same).clamp(1, 64), Ordering::Relaxed);
        if own.asked.len() >= 8 {
            own.asked.remove(0);
        }
        own.asked.push((ids.clone(), same));
    }
    Ok(ids)
}

pub fn start_of(tok: &Tokenizer, fixed: &[ChatMessage], effort: Effort, tools: Option<&str>) -> Vec<u32> {
    let one = |s: &str, u: &str| {
        let mut m = fixed.to_vec();
        m.push(ChatMessage::new("system", s));
        m.push(ChatMessage::new("user", u));
        prompt(tok, &m, effort, tools, false).unwrap_or_default()
    };
    let (mut a, b) = (one("Alpha", "Hello"), one("7 birds", "Why?"));
    let same = a.iter().zip(&b).take_while(|(a, b)| a == b).count();
    a.truncate(same.saturating_sub(2));
    a
}

pub fn no_thoughts(tok: &Tokenizer, ids: &mut Vec<u32>) {
    let tail = tok.decode(&ids[ids.len().saturating_sub(24)..]);
    if let Some(end) = opened(&tail) {
        let gap = tail.ends_with('\n');
        let t = format!("{}{end}{}", if gap { "\n" } else { "" }, if gap { "\n\n" } else { "" });
        let more = tok.encode_all(&t);
        let skip = tok.any.as_ref().map(|a| a.add_bos).unwrap_or(false) && more.first() == tok.bos.as_ref();
        ids.extend(&more[skip as usize..]);
    } else if tail.ends_with("<|start|>assistant") {
        let own = tok.any.as_ref().is_some_and(|a| calls::channels(&a.template.text));
        let more = tok.encode_all(if own { FINAL } else { " to=user<|message|>" });
        let skip = tok.any.as_ref().map(|a| a.add_bos).unwrap_or(false) && more.first() == tok.bos.as_ref();
        ids.extend(&more[skip as usize..]);
    }
}

fn ahead(all: &[u32], most: usize) -> (Vec<u32>, Vec<f32>) {
    let n = all.len();
    let mut best = (0usize, 0usize);
    for j in (1..n).rev() {
        if all[j - 1] != all[n - 1] {
            continue;
        }
        let len = (0..j.min(24)).take_while(|k| all[j - 1 - k] == all[n - 1 - k]).count();
        if len > best.0 {
            best = (len, j);
            if len == 24 {
                break;
            }
        }
    }
    let (len, j) = best;
    if len < 2 {
        return (Vec::new(), Vec::new());
    }
    let list = all[j..(j + most).min(n)].to_vec();
    let odds = (0..list.len()).map(|i| (((len + i).min(11)) as f32 + 0.5) / 12.0).collect();
    (list, odds)
}

const ECHO: usize = 240;

fn single(tok: &Tokenizer, mark: &str) -> Option<u32> {
    let ids = tok.encode_all(mark);
    let ids = &ids[(tok.any.as_ref().is_some_and(|a| a.add_bos) && ids.first() == tok.bos.as_ref()) as usize..];
    if let [t] = ids { Some(*t) } else { None }
}

fn copied(text: &str) -> usize {
    if text.len() < 2 * ECHO + 80 || !text.is_char_boundary(ECHO) || text.starts_with("```") {
        return 0;
    }
    let head = &text[..ECHO];
    let from = text.len() - ECHO;
    let tail = &text[(from..text.len()).find(|i| text.is_char_boundary(*i)).unwrap_or(text.len())..];
    let start = head.get(..head.char_indices().nth(8).map(|c| c.0).unwrap_or(ECHO)).unwrap_or(head);
    tail.match_indices(start).map(|(i, _)| i).find(|i| head.starts_with(&tail[*i..]) && text[..text.len() - tail.len() + i].ends_with('\n')).map(|i| tail.len() - i).unwrap_or(0)
}

fn stuck(said: &[u32]) -> bool {
    let n = said.len();
    if n < 96 {
        return false;
    }
    (1..=n / 4).filter(|p| p * 4 >= 64 || said[n - 64.min(n)..].iter().all(|t| *t == said[n - 1])).take_while(|p| *p <= 160).any(|p| {
        let reps = if p < 16 { 64 / p } else { 4 };
        n >= p * reps && (p..p * reps).all(|i| said[n - 1 - i] == said[n - 1 - i % p])
    })
}

fn rut(tok: &Tokenizer, said: &[u32]) -> Option<(u32, bool)> {
    const LEAST: usize = 900;
    if said.len() < LEAST {
        return None;
    }
    let from = said.len().saturating_sub(4000);
    let number = |t: u32| {
        let p = tok.piece(t);
        !p.is_empty() && p.iter().all(|b| b.is_ascii_digit())
    };
    let mut line: Vec<u32> = Vec::with_capacity(said.len() - from);
    for t in &said[from..] {
        let v = if number(*t) { u32::MAX } else { *t };
        if v != u32::MAX || line.last() != Some(&v) {
            line.push(v);
        }
    }
    let n = line.len();
    let last = *line.last()?;
    let p = (8..=n.min(1600) / 8).find(|p| {
        let long = (12 * p).max(LEAST).min(n - p);
        line[n - 1 - p] == last && long >= 8 * p && (0..long).all(|i| line[n - 1 - i] == line[n - 1 - i - p])
    })?;
    let at_end = tok.decode(&[*said.last()?]);
    let rests = at_end.contains('\n') || at_end.trim_end().ends_with(['}', ';', ',', '>', '.', ')']);
    Some((line[n - p], rests && line[n - p] != u32::MAX))
}

fn feed_all(g: &mut General, ids: &[u32], id: Option<&str>, total: usize, stop: &dyn Fn() -> bool) -> Result<bool, String> {
    let chunk = g.chunk();
    let far = g.far();
    let mut ids = ids;
    while far > 0 && ids.len() >= 16 {
        let n = ids.len().min(far);
        let at = g.pos();
        let ok = g.feed_far(&ids[..n], &mut |k| {
            if let Some(id) = id {
                ipc::send(&Json::obj().set("type", "gen_progress").set("id", id).set("read", at + k).set("total", total));
            }
            !stop()
        })?;
        if !ok {
            return Ok(false);
        }
        ids = &ids[n..];
    }
    let long = g.long();
    while long > 0 && ids.len() > chunk {
        let n = ids.len().min(long);
        let at = g.pos();
        let ok = g.feed_long(&ids[..n], &mut |k| {
            if let Some(id) = id {
                ipc::send(&Json::obj().set("type", "gen_progress").set("id", id).set("read", at + k).set("total", total));
            }
            !stop()
        })?;
        if !ok {
            return Ok(false);
        }
        ids = &ids[n..];
    }
    for ch in ids.chunks(chunk) {
        if stop() {
            return Ok(false);
        }
        if let Some(id) = id.filter(|_| ids.len() > 32) {
            ipc::send(&Json::obj().set("type", "gen_progress").set("id", id).set("read", g.pos()).set("total", total));
        }
        g.feed(ch, 0)?;
    }
    Ok(true)
}

pub fn prime(g: &Mutex<General>, ids: &[u32], stop: &dyn Fn() -> bool) -> Result<bool, String> {
    let mut g = g.lock().unwrap_or_else(|e| e.into_inner());
    if g.toks.starts_with(ids) || g.marked(0).map(|m| m == ids).unwrap_or(false) || ids.len() + 64 > g.max_t {
        return Ok(false);
    }
    let mut probe = ids.to_vec();
    probe.push(0);
    let from = g.seek(&probe)?;
    if from < ids.len() && !g.open_begin(ids) {
        if !feed_all(&mut g, &ids[from..], None, ids.len(), stop)? {
            return Ok(false);
        }
        g.write_begin();
    }
    g.mark(0)?;
    Ok(true)
}

pub fn short(tok: &Tokenizer, g: &Mutex<General>, ids: &[u32], most: usize, stop: &dyn Fn() -> bool) -> Result<Option<String>, String> {
    let mut g = g.lock().unwrap_or_else(|e| e.into_inner());
    if ids.len() + most + 8 > g.max_t {
        return Ok(None);
    }
    let from = g.seek(ids)?;
    g.mark(2)?;
    let tail = TAIL.load(Ordering::Relaxed).min(ids.len() - from).max(1);
    let hold = ids.len() - tail;
    if !feed_all(&mut g, &ids[from..hold], None, ids.len(), stop)? {
        return Ok(None);
    }
    let mut lg = Vec::new();
    for ch in ids[hold..].chunks(g.chunk()) {
        lg = g.feed(ch, 1)?;
    }
    let stops = &tok.any.as_ref().unwrap().stops;
    let mut said = Vec::new();
    while said.len() < most && !stop() {
        let t = model::argmax(&lg);
        if stops.contains(&t) {
            break;
        }
        said.push(t);
        lg = g.feed(&[t], 1)?;
    }
    Ok(Some(tok.decode(&said)))
}

pub fn weigh(g: &Mutex<General>, ids: &[u32], answer: &[u32], stop: &dyn Fn() -> bool) -> Result<Option<f32>, String> {
    let mut g = g.lock().unwrap_or_else(|e| e.into_inner());
    if answer.is_empty() || ids.len() + answer.len() + 8 > g.max_t {
        return Ok(None);
    }
    let from = g.seek(ids)?;
    g.mark(2)?;
    let tail = TAIL.load(Ordering::Relaxed).min(ids.len() - from).max(1);
    let hold = ids.len() - tail;
    if !feed_all(&mut g, &ids[from..hold], None, ids.len(), stop)? {
        return Ok(None);
    }
    let mut lg = Vec::new();
    for ch in ids[hold..].chunks(g.chunk()) {
        lg = g.feed(ch, 1)?;
    }
    let mut sum = 0f32;
    for (i, t) in answer.iter().enumerate() {
        let top = lg.iter().copied().fold(f32::MIN, f32::max);
        let all: f32 = lg.iter().map(|v| (v - top).exp()).sum();
        sum += lg.get(*t as usize).copied().unwrap_or(f32::MIN / 2.0) - top - all.ln();
        if i + 1 < answer.len() {
            lg = g.feed(&[*t], 1)?;
        }
    }
    Ok(Some(sum / answer.len() as f32))
}

struct Say<'a> {
    id: &'a str,
    text: String,
    n: usize,
    think: bool,
    last: Instant,
    any: bool,
    call_n: usize,
    call_len: usize,
    name: Option<String>,
    more: String,
    api: bool,
}

impl Say<'_> {
    fn flush(&mut self, done: bool) {
        if self.n > 0 || done {
            if !self.think && !self.api {
                crate::plan::heard(&self.text);
            }
            let mut j = Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.text)).set("count", self.n).set("think", self.think);
            if done {
                j.push("think_done", true);
            }
            ipc::send(&j);
            self.n = 0;
            self.any = true;
            self.last = Instant::now();
        }
    }

    fn call(&mut self, state: &str) {
        let mut j = Json::obj().set("type", "tool_prep").set("id", self.id).set("state", state).set("count", self.call_n);
        if state == "progress" {
            j.push("chars", self.call_len);
            j.push("name", self.name.clone());
            j.push("delta", std::mem::take(&mut self.more));
        }
        ipc::send(&j);
        self.call_n = 0;
        self.last = Instant::now();
    }
}

fn name_in(body: &str) -> Option<String> {
    for (a, b) in [("<function=", ">"), ("name=\"", "\""), ("\"name\": \"", "\""), ("\"name\":\"", "\""), ("call:", "{")] {
        if let Some(i) = body.find(a) {
            let r = &body[i + a.len()..];
            return r.find(b).map(|e| r[..e].to_string());
        }
    }
    body.find("[ARGS]").map(|e| body[..e].trim().to_string())
}

pub fn turn(tok: &Tokenizer, gen: &Mutex<General>, id: &str, ids: &[u32], params: &GenParams, cancel: &Arc<AtomicBool>, base_len: usize, room: (usize, usize), names: &[String]) -> Result<Turn, String> {
    let any = tok.any.as_ref().ok_or("no chat format")?;
    let start = Instant::now();
    let mut g = gen.lock().unwrap_or_else(|e| e.into_inner());
    crate::runtime::took_turn();
    let pool = crate::pool::get();
    let spare = std::thread::available_parallelism().map(|n| n.get() > pool.size()).unwrap_or(false);
    let _awake = g.sp.experts().then(|| pool.awake(std::time::Duration::from_micros(if spare { 1500 } else { 200 })));
    let limit = g.max_t;
    if ids.len() + room.0 + room.1 > limit {
        if params.fold {
            return Ok(crate::runtime::filled(id, ids.len()));
        }
        return Err(crate::runtime::too_long(ids.len(), limit));
    }
    let most = params.max_tokens.min(limit - ids.len() - 8 - room.1);
    let reused = g.seek(ids)?;
    ipc::send(&Json::obj().set("type", "gen_start").set("id", id).set("prompt_tokens", ids.len()).set("prefilled_tokens", reused));
    let stop = || cancel.load(Ordering::Relaxed);
    let tail = if g.can_go_back() { 1 } else { TAIL.load(Ordering::Relaxed).min(ids.len() - reused).max(1) };
    let hold = ids.len() - tail;
    let mut at = reused;
    let mut going = true;
    if base_len > at && base_len < hold {
        let saved = params.api.is_none() && g.open_begin(&ids[..base_len]);
        going = saved || feed_all(&mut g, &ids[at..base_len], Some(id), ids.len(), &stop)?;
        if going {
            if !saved && params.api.is_none() {
                g.write_begin();
            }
            g.mark(0)?;
            at = base_len;
        }
    }
    going = going && feed_all(&mut g, &ids[at.min(hold)..hold], Some(id), ids.len(), &stop)?;
    let mut lg = Vec::new();
    if going {
        g.mark(1)?;
        for ch in ids[hold..].chunks(g.chunk()) {
            lg = g.feed(ch, 1)?;
        }
    }
    let ttft_ms = start.elapsed().as_secs_f64() * 1000.0;
    let _ = (g.hit_rate(), g.waits());
    let mut rng = crate::runtime::seed(&start);
    let first = Instant::now();
    let shown = tok.decode(&ids[ids.len().saturating_sub(40)..]);
    let mut read = Reader::new(&any.template.text, &shown, params.tools || params.no_tools);
    let mut say = Say { id, text: String::new(), n: 0, think: read.thinking(), last: Instant::now(), any: false, call_n: 0, call_len: 0, name: None, more: String::new(), api: params.api.is_some() };
    let mut dec = StreamDecoder::default();
    let (mut text, mut thoughts, mut found) = (String::new(), String::new(), Vec::<ToolCall>::new());
    let (mut n, mut think_n, mut cancelled, mut full, mut ended) = (0usize, 0usize, !going, false, false);
    let mut whole = false;
    let mut all = ids.to_vec();
    let hush = params.effort == Effort::Off;
    let bare = params.no_tools || params.tools && !any.template.text.contains("<tool_call>");
    let mut holding = false;
    let mut after_call = false;
    let mut force: Vec<u32> = Vec::new();
    let forward = g.can_redo() && std::env::var("LMX_NOSPEC").is_err();
    let vocab = g.sp.vocab;
    let mut fit = std::mem::replace(&mut g.fit, crate::runtime::Fit::loose());
    let drafted = g.drafts();
    let reach = g.few() - 1;
    let (mut passes, mut taken) = (0usize, 0usize);
    let can_rest = drafted && g.may_rest();
    let (mut rest, mut nap, mut lost, mut aim) = (0usize, 8usize, 0usize, reach);
    let (mut looked, mut in_rut, mut breaks) = (0usize, false, 0usize);
    let shut: Vec<u32> = if params.no_tools { calls::OPEN.iter().filter(|(a, _)| any.template.text.contains(a.trim_end())).filter_map(|(a, _)| single(tok, a.trim_end())).collect() } else { Vec::new() };
    let calm = std::cell::Cell::new(false);
    let pick = |lg: &[f32], rng: &mut _| {
        let temp = if calm.get() { params.temp.min(0.25) } else { params.temp };
        if shut.is_empty() { model::sample(lg, temp, params.top_k, params.top_p, rng) } else { model::sample_but(lg, &shut, temp, params.top_k, params.top_p, rng) }
    };
    let channels = calls::channels(&any.template.text);
    let shut_word = if channels { single(tok, "<|end|>") } else { None };
    let mut since = Instant::now();
    let mut waiting: Vec<u32> = if going { vec![pick(&lg, &mut rng)] } else { Vec::new() };
    if going && params.must_call && !read.thinking() {
        let mark = if channels { "<|channel|>commentary to=functions." } else { calls::OPEN.iter().map(|o| o.0).find(|a| any.template.text.contains(a.trim_end())).unwrap_or("<tool_call>") };
        let ids = tok.encode_all(mark);
        let lead = ids[(any.add_bos && ids.first() == tok.bos.as_ref()) as usize..].to_vec();
        if let Some((_, first)) = lead.split_last() {
            for t in first {
                g.feed(&[*t], 0)?;
            }
            waiting = lead;
        }
    }
    while going && !ended {
        let mut events = Vec::new();
        let batch = std::mem::take(&mut waiting);
        let mut fed: Vec<u32> = Vec::new();
        for t in batch {
            if any.stops.contains(&t) || read.closing() && Some(t) == shut_word {
                ended = true;
                whole = true;
                break;
            }
            n += 1;
            fed.push(t);
            all.push(t);
            let piece = dec.push(tok, t);
            if read.thinking() {
                think_n += 1;
            }
            if read.calling() {
                say.call_n += 1;
            } else {
                say.n += 1;
            }
            events.extend(read.push(&piece, false));
            if n >= most {
                full = ids.len() + n + 16 + room.1 >= limit;
                ended = true;
                break;
            }
        }
        if ended {
            // Cut off by the token limit, a call is only half there. An API client would run it as if it were whole.
            let cut = params.api.is_some() && !whole;
            events.extend(read.push("", true).into_iter().filter(|e| !cut || !matches!(e, Ev::Calls(_))));
        }
        calm.set(read.calling());
        for e in events {
            match e {
                Ev::Text(t) => {
                    if after_call && !t.trim().is_empty() {
                        ended = true;
                        break;
                    }
                    if say.think {
                        say.flush(false);
                        say.think = false;
                    }
                    let t = if text.is_empty() { t.trim_start().to_string() } else { t };
                    if t.is_empty() {
                        continue;
                    }
                    if text.is_empty() && bare && t.starts_with(['{', '[']) {
                        holding = true;
                    }
                    text.push_str(&t);
                    if !holding {
                        say.text.push_str(&t);
                    }
                }
                Ev::Think(t) => {
                    thoughts.push_str(&t);
                    if !hush {
                        if !say.think {
                            say.flush(false);
                            say.think = true;
                        }
                        say.text.push_str(&t);
                    }
                }
                Ev::ThinkEnd => {
                    if say.think && !hush {
                        say.flush(true);
                    }
                    say.think = false;
                }
                Ev::CallStart => {
                    if !params.no_tools {
                        say.flush(false);
                        say.call_len = 0;
                        say.name = None;
                        say.call("start");
                    }
                }
                Ev::CallMore(t) => {
                    say.call_len += t.len();
                    say.more.push_str(&t);
                    if say.name.is_none() {
                        say.name = name_in(&say.more);
                    }
                    if !params.no_tools && say.last.elapsed().as_millis() >= 50 {
                        say.call("progress");
                    }
                }
                Ev::Calls(c) => {
                    if !params.no_tools {
                        found.extend(c);
                        say.call("end");
                    }
                    after_call = true;
                }
            }
        }
        let copied = if params.after { copied(&text) } else { 0 };
        if copied == ECHO {
            ipc::log("info", "an answer started over from its beginning, the copy was left out".to_string());
            text.truncate(text.len() - copied);
            text.truncate(text.trim_end().len());
            say.text.truncate(say.text.len().saturating_sub(copied));
            ended = true;
        }
        if !holding && copied == 0 && !read.calling() && (say.last.elapsed().as_millis() >= 16 || !say.any) && !say.text.is_empty() {
            say.flush(false);
        }
        if ended || fed.is_empty() {
            break;
        }
        if params.api.is_none() && crate::plan::full() {
            break;
        }
        if stop() {
            cancelled = true;
            break;
        }
        if n % 32 == 0 && stuck(&all[ids.len()..]) {
            ipc::log("info", "stopped an answer that repeated itself".to_string());
            break;
        }
        if params.think_limit > 0 && think_n > params.think_limit && read.thinking() && force.is_empty() {
            if let Some((_, b)) = THINK.iter().find(|(a, b)| any.template.text.contains(a.trim_end()) && any.template.text.contains(b)) {
                let t = tok.encode_all(&if channels { format!("{b}<|start|>assistant") } else { format!("\n{b}\n\n") });
                let skip = any.add_bos && t.first() == tok.bos.as_ref();
                force = t[skip as usize..].to_vec();
            }
        }
        let last = *fed.last().unwrap();
        if !force.is_empty() {
            g.feed(&[last], 0)?;
            waiting = std::mem::take(&mut force);
            for t in &waiting[..waiting.len() - 1] {
                g.feed(&[*t], 0)?;
            }
            think_n = 0;
            let end = *waiting.last().unwrap();
            let batch = std::mem::take(&mut waiting);
            for t in batch {
                all.push(t);
                for e in read.push(&dec.push(tok, t), false) {
                    if matches!(e, Ev::ThinkEnd) {
                        if say.think && !hush {
                            say.flush(true);
                        }
                        say.think = false;
                    }
                }
            }
            lg = g.feed(&[end], 1)?;
            waiting = vec![pick(&lg, &mut rng)];
            continue;
        }
        if in_rut || n >= looked + 48 {
            looked = n;
            let next = rut(tok, &all[ids.len()..]);
            in_rut = next.is_some() && breaks < 6;
            if let Some((t, _)) = next.filter(|x| in_rut && x.1) {
                if breaks == 0 {
                    ipc::log("info", "an answer went round in circles, it has to go on another way".to_string());
                }
                breaks += 1;
                in_rut = false;
                lg = g.feed(&[last], 1)?;
                waiting = vec![model::sample_but(&lg, &[t], params.temp, params.top_k, params.top_p, &mut rng)];
                continue;
            }
        }
        let mut sure = Vec::new();
        if crate::runtime::gives_way(params, &since) {
            g.fit = std::mem::replace(&mut fit, crate::runtime::Fit::loose());
            drop(g);
            crate::runtime::step_aside(cancel);
            g = gen.lock().unwrap_or_else(|e| e.into_inner());
            fit = std::mem::replace(&mut g.fit, crate::runtime::Fit::loose());
            let from = g.seek(&all)?;
            let had = all.len() - 1;
            if from < had && !feed_all(&mut g, &all[from..had], None, all.len(), &stop)? {
                cancelled = true;
                break;
            }
            since = Instant::now();
        }
        if can_rest && passes == 4 && fit.told(1).is_none() {
            rest = 1;
        }
        let guess = if g.drafts() && forward && !in_rut && rest == 0 {
            let t = Instant::now();
            let ask = if can_rest { (aim + 2).clamp(3, reach) } else { reach };
            let (mut list, odds) = g.guess(last, ask, &|sure| fit.enough(sure))?;
            let spent = t.elapsed().as_secs_f32();
            let many = if can_rest && fit.told(1).is_some() { fit.worth(&odds, list.len(), spent) } else { fit.many(&odds, list.len(), spent) };
            list.truncate(many);
            aim = many;
            if can_rest && many == 0 {
                lost += 1;
                if lost >= 3 {
                    (rest, lost) = (nap, 0);
                    nap = (nap * 2).min(64);
                }
            } else if can_rest {
                lost = lost.saturating_sub(1);
                nap = nap.max(9) - 1;
            }
            sure = odds;
            list
        } else if forward && !in_rut {
            rest = rest.saturating_sub(1);
            let (mut list, odds) = ahead(&all, g.few() - 1);
            list.truncate(fit.worth(&odds, list.len(), 0.0));
            sure = odds;
            list
        } else {
            Vec::new()
        };
        let guess: Vec<u32> = guess.into_iter().take(limit.saturating_sub(g.pos() + 2).min(most.saturating_sub(n + 1))).take_while(|t| !any.stops.contains(t)).collect();
        if guess.is_empty() {
            let t = Instant::now();
            lg = g.feed(&[last], 1)?;
            fit.time(1, t.elapsed().as_secs_f32());
            waiting = vec![pick(&lg, &mut rng)];
            continue;
        }
        let pos = g.pos();
        let mut toks = vec![last];
        toks.extend(&guess);
        let t = Instant::now();
        lg = g.feed(&toks, toks.len())?;
        fit.time(toks.len(), t.elapsed().as_secs_f32());
        let mut good = 0;
        for i in 0..toks.len() {
            let t = pick(&lg[i * vocab..(i + 1) * vocab], &mut rng);
            waiting.push(t);
            if guess.get(i) == Some(&t) {
                good += 1;
            } else {
                break;
            }
        }
        g.keep(pos, 1 + good)?;
        fit.learn(&sure, guess.len(), good);
        passes += 1;
        taken += good;
    }
    g.fit = fit;
    let secs = first.elapsed().as_secs_f64();
    if holding {
        let c = calls::bare(&text, names);
        if c.is_empty() {
            say.text.push_str(&text);
        } else {
            if !params.no_tools {
                found.extend(c);
            }
            text.clear();
        }
    }
    say.flush(false);
    if hush && text.trim().is_empty() && found.is_empty() && !thoughts.trim().is_empty() && !cancelled {
        text = thoughts.trim().to_string();
        say.think = false;
        say.text = text.clone();
        say.n = 1;
        say.flush(false);
        thoughts.clear();
    }
    if whole && !cancelled {
        let mut kept = OWN.lock().unwrap_or_else(|e| e.into_inner());
        let own = own_of(&mut kept, &any.home);
        if let Some(i) = own.asked.iter().rposition(|a| a.0 == ids) {
            let (ask, same) = own.asked.remove(i);
            if own.rounds.len() >= 6 {
                own.rounds.remove(0);
            }
            own.rounds.push(Round { ask, same, said: all[ids.len()..].to_vec(), text: text.clone(), calls: found.iter().map(|c| c.name.clone()).collect() });
        }
    }
    if passes > 0 {
        ipc::log("info", format!("{}: {:.1} words taken per round, {passes} rounds for {n} words", if drafted { "turbo" } else { "looking back" }, taken as f64 / passes as f64));
    }
    if let Some(p) = g.profile() {
        ipc::log("info", p);
    }
    if let Some((h, cold, near, trips, back)) = g.hit_rate() {
        let [cpu, card, plan, line] = g.waits().unwrap_or_default();
        ipc::log("info", format!("{:.0}% of the experts came from the graphics card, {:.1} per token from the drive, {:.1} moved to the card, {:.1} back to RAM, {near} wait in RAM, processor {:.0} ms, waiting for the card {:.0} ms, planning {:.1} ms, in line {:.1} ms per token", h * 100.0, cold as f64 / n.max(1) as f64, trips as f64 / n.max(1) as f64, back as f64 / n.max(1) as f64, cpu * 1000.0 / n.max(1) as f64, card * 1000.0 / n.max(1) as f64, plan * 1000.0 / n.max(1) as f64, line * 1000.0 / n.max(1) as f64));
    }
    Ok(Turn { text, reasoning: thoughts, calls: found, n, cancelled, full, prompt: ids.len(), reused, ttft_ms, secs })
}
