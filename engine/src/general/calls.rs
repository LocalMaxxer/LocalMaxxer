use crate::json::{self, Json};
use crate::runtime::{json_calls, parse_call, parse_lfm_calls};
use crate::tokenizer::ToolCall;

pub const THINK: [(&str, &str); 14] = [
    ("<think>", "</think>"),
    ("[THINK]", "[/THINK]"),
    ("<|channel>thought\n", "<channel|>"),
    ("<|channel>thought", "<channel|>"),
    ("<thinking>", "</thinking>"),
    ("<seed:think>", "</seed:think>"),
    ("<|START_THINKING|>", "<|END_THINKING|>"),
    ("<|think_start|>", "<|think_end|>"),
    ("<mm:think>", "</mm:think>"),
    ("<reasoning>", "</reasoning>"),
    ("<thought>", "</thought>"),
    ("<|begin_of_thought|>", "<|end_of_thought|>"),
    ("<think_on>", "<think_off>"),
    ("<|channel|>analysis<|message|>", "<|end|>"),
];

pub const OPEN: [(&str, &str); 19] = [
    ("```tool_call", "```"),
    ("```tool_code", "```"),
    ("<tool_call>", "</tool_call>"),
    ("<|tool_call_start|>", "<|tool_call_end|>"),
    ("[TOOL_CALLS]", ""),
    ("<atem:function_calls>", "</atem:function_calls>"),
    ("<minimax:tool_call>", "</minimax:tool_call>"),
    ("<function_calls>", "</function_calls>"),
    ("<|tool_call>", "<tool_call|>"),
    ("<|tool_calls_section_begin|>", "<|tool_calls_section_end|>"),
    ("<｜tool▁calls▁begin｜>", "<｜tool▁calls▁end｜>"),
    ("<|START_ACTION|>", "<|END_ACTION|>"),
    ("<|tool_call|>", ""),
    ("<|python_tag|>", ""),
    ("<function name=", "</function>"),
    ("<function=", "</function>"),
    ("<tool_code>", "</tool_code>"),
    ("functools[", ""),
    ("<|action_start|><|plugin|>", "<|action_end|>"),
];

fn between<'a>(s: &'a str, a: &str, b: &str) -> Option<(&'a str, &'a str)> {
    let i = s.find(a)? + a.len();
    let j = s[i..].find(b)?;
    Some((&s[i..i + j], &s[i + j + b.len()..]))
}

fn plain(t: &str) -> String {
    let t = t.strip_prefix('\n').unwrap_or(t);
    let t = t.strip_suffix('\n').unwrap_or(t);
    let t = t.strip_prefix("<![CDATA[").and_then(|t| t.strip_suffix("]]>")).unwrap_or(t);
    t.to_string()
}

fn unescape(t: &str) -> String {
    t.replace("&quot;", "\"").replace("&#39;", "'").replace("&lt;", "<").replace("&gt;", ">").replace("&amp;", "&")
}

fn invokes(s: &str) -> Vec<ToolCall> {
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(i) = rest.find("invoke name=\"").map(|i| (i, 13)).into_iter().chain(rest.find("<function name=\"").map(|i| (i, 16))).min() {
        rest = &rest[i.0 + i.1..];
        let Some(q) = rest.find('"') else { break };
        let name = unescape(&rest[..q]);
        let stop = ["</invoke", ":invoke>", "</function>"].iter().filter_map(|e| rest.find(e)).min().unwrap_or(rest.len());
        let mut body = &rest[q + 1..stop.max(q + 1)];
        let mut args = Vec::new();
        while let Some(i) = body.find("parameter name=\"").map(|i| (i, 16)).into_iter().chain(body.find("<param name=\"").map(|i| (i, 13))).min() {
            body = &body[i.0 + i.1..];
            let Some(q) = body.find('"') else { break };
            let k = unescape(&body[..q]);
            let Some(g) = body[q..].find('>').map(|g| q + g + 1) else { break };
            let end = ["</parameter>", "</param>", "</atem:parameter>"].iter().filter_map(|e| body[g..].find(e).map(|i| g + i)).min().unwrap_or(body.len());
            args.push((k, plain(&body[g..end])));
            body = &body[end..];
        }
        out.push(ToolCall { name, args });
        rest = &rest[stop.max(q + 1)..];
    }
    out
}

fn keyed(s: &str) -> Option<ToolCall> {
    let head = s.find("<arg_key>")?;
    let name = s[..head].trim().trim_end_matches("<tool_sep>").trim().to_string();
    let mut rest = &s[head..];
    let mut args = Vec::new();
    while let Some((k, more)) = between(rest, "<arg_key>", "</arg_key>") {
        let (v, more) = between(more, "<arg_value>", "</arg_value>")?;
        args.push((k.trim().to_string(), plain(v)));
        rest = more;
    }
    Some(ToolCall { name, args })
}

fn spaced(j: &Json) -> Vec<(String, String)> {
    let mut v = Vec::new();
    json_calls(&Json::obj().set("name", "x").set("arguments", j.clone()), &mut v);
    v.pop().map(|c| c.args).unwrap_or_default()
}

pub fn first_json(s: &str) -> Option<(Json, usize)> {
    let start = s.find(['{', '['])?;
    let (mut depth, mut quote, mut skip) = (0usize, false, false);
    for (i, c) in s[start..].char_indices() {
        if skip {
            skip = false;
            continue;
        }
        match c {
            '\\' if quote => skip = true,
            '"' => quote = !quote,
            '{' | '[' if !quote => depth += 1,
            '}' | ']' if !quote => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    let end = start + i + c.len_utf8();
                    return json::parse(&s[start..end]).ok().map(|j| (j, end));
                }
            }
            _ => {}
        }
    }
    None
}

fn mistral(s: &str) -> Vec<ToolCall> {
    let mut out = Vec::new();
    for part in s.split("[TOOL_CALLS]") {
        let part = part.trim();
        if part.starts_with('[') || part.starts_with('{') {
            if let Some((j, _)) = first_json(part) {
                json_calls(&j, &mut out);
            }
            continue;
        }
        let stop = part.find("[ARGS]").or_else(|| part.find("[CALL_ID]")).or_else(|| part.find('{')).unwrap_or(part.len());
        let name = part[..stop].trim();
        if name.is_empty() {
            continue;
        }
        if let Some((j, _)) = first_json(&part[stop..].replacen("[ARGS]", "", 1)) {
            out.push(ToolCall { name: name.to_string(), args: spaced(&j) });
        }
    }
    out
}

fn gemma(s: &str) -> Option<ToolCall> {
    let s = s.trim().strip_prefix("call:")?;
    let open = s.find('{')?;
    let name = s[..open].trim().to_string();
    let q = "<|\"|>";
    let mut body = &s[open + 1..s.rfind('}').unwrap_or(s.len())];
    let mut args = Vec::new();
    loop {
        body = body.trim_start_matches([',', ' ', '\n']);
        let Some(c) = body.find(':') else { break };
        let k = body[..c].trim().replace(q, "");
        body = &body[c + 1..];
        if let Some(t) = body.strip_prefix(q) {
            let e = t.find(q).unwrap_or(t.len());
            args.push((k, t[..e].to_string()));
            body = t.get(e + q.len()..).unwrap_or("");
        } else {
            let (mut depth, mut end, mut text) = (0i32, body.len(), false);
            let mut i = 0;
            while i < body.len() {
                if body[i..].starts_with(q) {
                    text = !text;
                    i += q.len();
                    continue;
                }
                let ch = body[i..].chars().next().unwrap();
                if !text {
                    match ch {
                        '{' | '[' => depth += 1,
                        '}' | ']' => depth -= 1,
                        ',' if depth == 0 => {
                            end = i;
                            break;
                        }
                        _ => {}
                    }
                }
                i += ch.len_utf8();
            }
            args.push((k, body[..end].trim().replace(q, "\"")));
            body = &body[end..];
        }
    }
    Some(ToolCall { name, args })
}

fn sections(s: &str) -> Vec<ToolCall> {
    let mut out = Vec::new();
    for part in s.split("<|tool_call_begin|>").skip(1) {
        let Some((id, args)) = part.split_once("<|tool_call_argument_begin|>") else { continue };
        let name = id.trim().trim_start_matches("functions.");
        let name = name.rsplit_once(':').map(|v| v.0).unwrap_or(name);
        if let Some((j, _)) = first_json(args) {
            out.push(ToolCall { name: name.to_string(), args: spaced(&j) });
        }
    }
    for part in s.split("<｜tool▁call▁begin｜>").skip(1) {
        let Some((kind, rest)) = part.split_once("<｜tool▁sep｜>") else { continue };
        let name = rest.lines().next().unwrap_or("").trim();
        let name = if name.is_empty() || name.starts_with('{') { kind.trim() } else { name };
        if let Some((j, _)) = first_json(rest) {
            out.push(ToolCall { name: name.to_string(), args: spaced(&j) });
        }
    }
    out
}

pub fn parse(open: &str, body: &str) -> Vec<ToolCall> {
    let mut out = match open {
        "to=functions" => return sent(body),
        "[TOOL_CALLS]" => mistral(body),
        "<|tool_call_start|>" => parse_lfm_calls(body),
        "<|tool_call>" => gemma(body).into_iter().collect(),
        "<|tool_calls_section_begin|>" | "<｜tool▁calls▁begin｜>" => sections(body),
        "<function name=" | "<function=" => {
            let whole = format!("{open}{body}</function>");
            let v = invokes(&whole);
            if v.is_empty() { parse_call(&whole).into_iter().collect() } else { v }
        }
        _ => Vec::new(),
    };
    if out.is_empty() {
        out = invokes(body);
    }
    if out.is_empty() {
        out.extend(keyed(body));
    }
    if out.is_empty() {
        out.extend(parse_call(body));
    }
    if out.is_empty() {
        let mut rest = body;
        while let Some((j, end)) = first_json(rest) {
            json_calls(&fix_names(j), &mut out);
            rest = &rest[end..];
        }
    }
    if out.is_empty() {
        out = parse_lfm_calls(body);
    }
    if out.is_empty() && open == "<tool_call>" && !body.trim().is_empty() && body.trim().chars().all(|c| c.is_alphanumeric() || c == '_') {
        out.push(ToolCall { name: body.trim().to_string(), args: Vec::new() });
    }
    out
}

fn fix_names(j: Json) -> Json {
    match j {
        Json::Arr(v) => Json::Arr(v.into_iter().map(fix_names).collect()),
        Json::Obj(kv) => Json::Obj(kv.into_iter().map(|(k, v)| (if k == "tool_name" { "name".into() } else { k }, v)).collect()),
        o => o,
    }
}

pub fn bare(text: &str, known: &[String]) -> Vec<ToolCall> {
    let t = text.trim();
    let t = t.strip_prefix("```json").or(t.strip_prefix("```")).map(|t| t.trim_end_matches('`').trim()).unwrap_or(t);
    if !t.starts_with(['{', '[']) {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut rest = t;
    while let Some((j, end)) = first_json(rest) {
        json_calls(&fix_names(j), &mut out);
        rest = rest[end..].trim_start_matches([';', ',', '\n', ' ']);
    }
    if out.iter().any(|c| known.contains(&c.name)) { out } else { Vec::new() }
}

pub enum Ev {
    Text(String),
    Think(String),
    ThinkEnd,
    CallStart,
    CallMore(String),
    Calls(Vec<ToolCall>),
}

pub fn channels(template: &str) -> bool {
    template.contains("<|channel|>") && template.contains("<|message|>")
}

fn sent(body: &str) -> Vec<ToolCall> {
    let (name, rest) = body.split_once('\n').unwrap_or((body, ""));
    let args = first_json(rest).map(|(j, _)| spaced(&j)).unwrap_or_default();
    vec![ToolCall { name: name.trim().to_string(), args }]
}

pub struct Reader {
    channels: bool,
    closing: bool,
    held: String,
    think: Option<&'static str>,
    call: Option<(&'static str, &'static str, String)>,
    marks: Vec<(&'static str, u8, usize)>,
    header: bool,
    seen_text: bool,
}

const MUSE: [&str; 2] = ["<|start|>assistant", "<|eom|>"];

impl Reader {
    pub fn new(template: &str, prompt: &str, tools: bool) -> Reader {
        let tail: String = prompt.chars().rev().take(80).collect::<Vec<_>>().into_iter().rev().collect();
        let open = THINK.iter().filter_map(|(a, b)| tail.rfind(a.trim_end()).filter(|i| !tail[*i..].contains(b)).map(|i| (i, *b))).max_by_key(|v| v.0).map(|v| v.1);
        let mut marks: Vec<(&'static str, u8, usize)> = THINK.iter().enumerate().map(|(i, t)| (t.0, 0u8, i)).collect();
        marks.extend(THINK.iter().enumerate().map(|(i, t)| (t.1, 3u8, i)));
        if tools {
            marks.extend(OPEN.iter().enumerate().filter(|(_, o)| o.0 != "<|tool_call|>" || !template.contains("<|tool_call|>\n")).map(|(i, o)| (o.0, 1u8, i)));
        }
        let muse = template.contains("to=self");
        if muse {
            marks.extend(MUSE.iter().enumerate().map(|(i, m)| (*m, 2u8, i)));
        }
        let channels = channels(template);
        if channels {
            marks.retain(|m| !m.0.starts_with("<|channel|>"));
            marks.extend([(MUSE[0], 2u8, 0), ("<|channel|>", 2u8, 0), ("<|return|>", 3u8, 0)]);
        }
        marks.sort_by_key(|m| std::cmp::Reverse(m.0.len()));
        Reader { channels, closing: false, held: String::new(), think: open, call: None, marks, header: (muse || channels) && prompt.ends_with("<|start|>assistant"), seen_text: false }
    }

    pub fn thinking(&self) -> bool {
        self.think.is_some()
    }

    pub fn closing(&self) -> bool {
        self.closing
    }

    pub fn calling(&self) -> bool {
        self.call.is_some()
    }

    fn tail_kept(s: &str, marks: &[&str]) -> usize {
        let most = marks.iter().map(|m| m.len()).max().unwrap_or(0).min(s.len());
        (1..=most).rev().find(|n| s.is_char_boundary(s.len() - n) && marks.iter().any(|m| m.len() > *n && m.starts_with(&s[s.len() - n..]))).unwrap_or(0)
    }

    pub fn push(&mut self, piece: &str, last: bool) -> Vec<Ev> {
        self.held.push_str(piece);
        let mut out = Vec::new();
        loop {
            if self.header {
                let Some(i) = self.held.find("<|message|>") else {
                    if last && self.channels {
                        self.held.clear();
                    }
                    return out;
                };
                let head: String = self.held.drain(..i + 11).collect();
                self.header = false;
                if !self.channels {
                    if head.contains("to=self") {
                        self.think = Some("<|eom|>");
                    }
                } else if let Some(k) = head.find("to=").filter(|k| !head[*k..].starts_with("to=user") && !head[*k..].starts_with("to=assistant")) {
                    let name: String = head[k + 3..].chars().take_while(|c| !c.is_whitespace() && *c != '<').collect();
                    let name = name.strip_prefix("functions.").unwrap_or(&name).to_string();
                    out.push(Ev::CallStart);
                    out.push(Ev::CallMore(format!("\"name\": \"{name}\" ")));
                    self.call = Some(("to=functions", "<|call|>", format!("{name}\n")));
                } else if head.contains("analysis") {
                    self.think = Some("<|end|>");
                } else {
                    self.closing = head.contains("final");
                }
                continue;
            }
            if let Some((open, close, body)) = self.call.as_mut() {
                let ends: Vec<&str> = if close.is_empty() { Vec::new() } else { vec![close] };
                if let Some(i) = ends.first().and_then(|e| self.held.find(e)) {
                    body.push_str(&self.held[..i]);
                    out.push(Ev::CallMore(self.held[..i].to_string()));
                    let calls = parse(open, body);
                    self.held.drain(..i + close.len());
                    self.call = None;
                    out.push(Ev::Calls(calls));
                    continue;
                }
                let keep = if last { 0 } else { Self::tail_kept(&self.held, &ends) };
                let cut = self.held.len() - keep;
                let t: String = self.held.drain(..cut).collect();
                body.push_str(&t);
                if !t.is_empty() {
                    out.push(Ev::CallMore(t));
                }
                if last {
                    let calls = parse(open, body);
                    self.call = None;
                    out.push(Ev::Calls(calls));
                }
                return out;
            }
            if let Some(end) = self.think {
                if let Some(i) = self.held.find(end) {
                    if i > 0 {
                        out.push(Ev::Think(self.held[..i].to_string()));
                    }
                    self.held.drain(..i + end.len());
                    self.think = None;
                    out.push(Ev::ThinkEnd);
                    continue;
                }
                let keep = if last { 0 } else { Self::tail_kept(&self.held, &[end]) };
                let cut = self.held.len() - keep;
                if cut > 0 {
                    out.push(Ev::Think(self.held.drain(..cut).collect()));
                }
                return out;
            }
            let hit = self.marks.iter().filter(|(m, k, _)| *k != 0 || !self.seen_text || m.starts_with("<|") || m.starts_with('[')).filter_map(|(m, k, i)| self.held.find(m).map(|at| (at, std::cmp::Reverse(m.len()), *k, *i, m.len()))).min();
            if let Some((at, _, kind, i, len)) = hit {
                if at > 0 {
                    let t: String = self.held[..at].to_string();
                    self.seen_text |= !t.trim().is_empty();
                    out.push(Ev::Text(t));
                }
                self.held.drain(..at + len);
                match kind {
                    0 => self.think = Some(THINK[i].1),
                    1 => {
                        self.call = Some((OPEN[i].0, OPEN[i].1, String::new()));
                        out.push(Ev::CallStart);
                    }
                    2 if i == 0 => self.header = true,
                    _ => {}
                }
                continue;
            }
            let names: Vec<&str> = self.marks.iter().map(|m| m.0).collect();
            let keep = if last { 0 } else { Self::tail_kept(&self.held, &names) };
            let cut = self.held.len() - keep;
            if cut > 0 {
                let t: String = self.held.drain(..cut).collect();
                self.seen_text |= !t.trim().is_empty();
                out.push(Ev::Text(t));
            }
            return out;
        }
    }
}

pub fn writes_tools(template: &str) -> bool {
    template.contains("tools") && (OPEN.iter().any(|o| template.contains(o.0)) || template.contains("\"parameters\"") || template.contains("tool_calls"))
}
