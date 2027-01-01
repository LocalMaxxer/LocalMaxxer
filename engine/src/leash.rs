const TURNS: [&str; 12] = ["no,", "no.", "no ", "wait", "actually", "hmm", "or ", "let me ", "maybe ", "i recall", "not sure", "better "];
const LOUD: [&str; 6] = ["wait", "actually", "hmm", "let me ", "i recall", "better "];
const ASKS: [&str; 34] = ["is", "are", "was", "were", "do", "does", "did", "can", "could", "should", "would", "will", "has", "have", "had", "may", "what", "why", "how", "when", "where", "who", "which", "whose", "and", "but", "so", "want", "need", "ready", "looking", "ever", "still", "worried"];
const KIND: [&str; 27] = ["know", "explain", "show", "walk", "give", "break", "share", "start", "introduce", "tell", "help", "guide", "list", "describe", "summarize", "summarise", "outline", "lay", "put", "offer", "point", "answer", "clarify", "suggest", "highlight", "paint", "begin"];
const VOWS: [&str; 7] = ["recall", "need to", "should", "shouldn't", "am overthinking", "am getting carried", "think i "];
const DEEDS: [&str; 11] = ["verify", "check", "be careful", "avoid", "decide", "recall", "make sure i", "state", "phrase", "double", "not "];

fn after<'a>(s: &'a str, list: &[&str]) -> Option<&'a str> {
    list.iter().find_map(|p| s.strip_prefix(p))
}

fn word(s: &str) -> Option<&str> {
    let n = s.find(|c: char| !c.is_alphanumeric() && c != '\'')?;
    (n > 0).then(|| &s[..n])
}

fn own(s: &str, tools: bool) -> bool {
    let s = s.replace('’', "'").to_lowercase();
    let s = s.as_str();
    let bare = after(s, &["but ", "oh, ", "oh "]).unwrap_or(s);
    if let Some(r) = after(bare, &["wait", "hold on"]) {
        let t = r.trim_start_matches([' ', '*']);
        let held = ["no", "actually", "i", "that", "there", "this", "is", "the user"].iter().any(|w| r.starts_with(' ') && after(t, &[w]).map(|x| x.starts_with([' ', ',', '\''])).unwrap_or(false));
        return t.starts_with([',', '.', ':', ';', '!', '?', '…', '—', '–', '-']) || held;
    }
    if let Some(w) = word(s) {
        if w == "oops" || w.len() > 1 && w.starts_with('h') && w[1..].bytes().all(|b| b == b'm') {
            return true;
        }
    }
    let calm = after(s, &["okay", "ok", "alright"]).and_then(|r| r.strip_prefix([',', '.', ' '])).map(|r| after(r.trim_start(), &["so, ", "so ", "now, ", "now "]).unwrap_or(r.trim_start()));
    if let Some(r) = calm {
        if after(r, &["i'm ", "i am ", "i need to", "i should", "i think", "the user", "we "]).is_some() {
            return true;
        }
    }
    let rest = calm.unwrap_or(s);
    let rest = after(rest, &["but ", "so ", "and ", "now ", "actually, ", "actually ", "instead, ", "instead "]).unwrap_or(rest);
    if let Some(r) = rest.strip_prefix("let me ") {
        let r = after(r, &["just ", "quickly ", "also "]).unwrap_or(r);
        return !tools && word(r).map(|w| !KIND.contains(&w)).unwrap_or(false);
    }
    if let Some(r) = after(rest, &["i'm overthinking", "i'm getting carried"]) {
        return r.len() < s.len();
    }
    if let Some(r) = rest.strip_prefix("i ") {
        if let Some(d) = after(r, &VOWS) {
            return r.starts_with("recall") && d.starts_with([' ', ':', ',']) || r.starts_with("am ") || r.starts_with("think i ") || after(d.trim_start(), &DEEDS).is_some() && !tools;
        }
    }
    if after(rest, &["better not", "better avoid", "better phrase", "better to phrase", "don't assert", "don't overstate", "do not assert", "do not overstate", "let's not assert", "need verify", "need to verify", "need to be careful", "need to answer", "need answer", "need be careful"]).is_some() {
        return true;
    }
    let who = s.strip_prefix("the ").unwrap_or(s);
    after(who, &["user said", "user says", "user asked", "user asks", "user wants", "user wrote", "user likely", "user probably", "user meant", "user is asking"]).is_some() || after(s, &["they likely mean", "they probably mean"]).is_some()
}

fn heads(s: &str, whole: bool) -> Vec<usize> {
    let b = s.as_bytes();
    let mut out = Vec::new();
    let mut next = whole;
    let mut i = 0;
    while i < s.len() {
        if next {
            let mut j = i + s[i..].len() - s[i..].trim_start_matches([' ', '\t']).len();
            let line = &s[j..];
            let mark = line.len() - line.trim_start_matches(|c: char| c.is_ascii_digit() || matches!(c, '-' | '*' | '•' | '#' | '.' | ')')).len();
            if mark > 0 && line[mark..].starts_with(' ') {
                j += mark + 1;
            }
            j += s[j..].len() - s[j..].trim_start_matches(['*', '_', '"', '“', ' ']).len();
            if j < s.len() && out.last() != Some(&j) {
                out.push(j);
            }
        }
        let c = s[i..].chars().next().unwrap();
        let end = i + c.len_utf8();
        let stop = matches!(c, '.' | '?' | '!' | ':' | ';' | '—' | '–');
        let gap = stop && {
            let r = s[end..].trim_start_matches(['"', '”', '\'', ')', '*']);
            r.starts_with(' ')
        };
        if gap {
            let r = s[end..].trim_start_matches(['"', '”', '\'', ')', '*']);
            i = s.len() - r.len();
            next = true;
            continue;
        }
        next = b[i] == b'\n' || b[i] == b'(';
        i = end;
    }
    out
}

pub fn slip(s: &str, whole: bool, tools: bool) -> Option<(usize, bool)> {
    let mut best: Option<(usize, bool)> = None;
    let mut take = |at: usize, own: bool| if best.map(|b| at < b.0).unwrap_or(true) { best = Some((at, own)) };
    for at in heads(s, whole) {
        let end = s[at..].char_indices().nth(60).map(|c| at + c.0).unwrap_or(s.len());
        if own(&s[at..end], tools) {
            take(at, true);
            break;
        }
    }
    let ends = [". ", "! ", "? ", "\n", "— ", "; ", ": ", ".** "];
    for (i, _) in s.match_indices('?') {
        let rest = s[i + 1..].trim_start_matches(['*', '_', ')', '"', '”', '\'']);
        let near: String = rest.trim_start().chars().take(20).collect::<String>().to_lowercase();
        if !rest.starts_with(' ') || !TURNS.iter().any(|p| near.starts_with(p)) || near.starts_with("let me know") || near.starts_with("let me k") && near.len() < 11 || near.starts_with("let me") && near.len() < 9 {
            continue;
        }
        let line = s[..i].rfind('\n').map(|p| p + 1).unwrap_or(0);
        let from = ends.iter().filter_map(|e| s[line..i].rfind(e).map(|p| line + p + e.len())).max().unwrap_or(line);
        let ask = s[from..i].to_lowercase();
        let first = ask.trim_start_matches(|c: char| !c.is_alphanumeric()).split(|c: char| !c.is_alphanumeric()).next().unwrap_or("").to_string();
        let loud = LOUD.iter().any(|p| near.starts_with(p));
        if ask.split(|c: char| !c.is_alphanumeric()).any(|w| w == "you" || w == "your") || ASKS.contains(&first.as_str()) && !loud {
            continue;
        }
        take(s[from..i].rfind(", ").map(|p| from + p + 1).unwrap_or(from), false);
    }
    best
}

const NEAR: usize = 8;
const KNOWN: f32 = 0.85;
const LEAST: usize = 4;

fn stems(s: &str) -> Vec<String> {
    s.to_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '-')
        .filter(|w| w.chars().count() >= 3 || w.chars().any(|c| c.is_ascii_digit()))
        .map(|w| ["ing", "ed", "es", "s"].iter().find_map(|e| w.strip_suffix(e)).unwrap_or(w).to_string())
        .collect()
}

pub fn lines(s: &str) -> Vec<(usize, &str)> {
    let mut out = Vec::new();
    let mut from = 0;
    for (i, c) in s.char_indices() {
        let end = i + c.len_utf8();
        let next = s[end..].chars().next();
        if c == '\n' || matches!(c, '.' | '!' | '?' | ':') && next.map(|n| n.is_whitespace() || matches!(n, '"' | '”' | ')' | '*')).unwrap_or(true) {
            if !s[from..end].trim().is_empty() {
                out.push((from, &s[from..end]));
            }
            from = end;
        }
    }
    out
}

pub fn rounds(s: &str) -> Option<usize> {
    let mut past: Vec<Vec<String>> = Vec::new();
    let mut first: Option<usize> = None;
    for (at, line) in lines(s) {
        let w = stems(line);
        if w.len() < LEAST {
            if !w.is_empty() {
                past.push(w);
            }
            continue;
        }
        let near = &past[past.len().saturating_sub(NEAR)..];
        let known = w.iter().filter(|x| near.iter().any(|p| p.contains(x))).count() as f32 / w.len() as f32;
        if known < KNOWN {
            first = None;
        } else if first.is_some() {
            return first;
        } else {
            first = Some(at);
        }
        past.push(w);
    }
    None
}

const DECLARES: [&str; 11] = ["const", "let", "class", "function", "async function", "export const", "export function", "fn", "pub fn", "struct", "def"];

const HOST: [&str; 78] = [
    "if", "for", "while", "switch", "catch", "function", "return", "typeof", "await", "super", "import", "with", "do", "else", "case", "in", "of", "new", "delete", "void", "throw", "yield", "async", "constructor",
    "parseInt", "parseFloat", "isNaN", "isFinite", "setTimeout", "setInterval", "clearTimeout", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame", "requestIdleCallback", "queueMicrotask",
    "fetch", "alert", "confirm", "prompt", "encodeURIComponent", "decodeURIComponent", "encodeURI", "decodeURI", "escape", "unescape", "atob", "btoa", "structuredClone", "getComputedStyle", "matchMedia",
    "addEventListener", "removeEventListener", "dispatchEvent", "open", "close", "print", "focus", "blur", "scroll", "scrollTo", "scrollBy", "getSelection", "createImageBitmap", "postMessage", "eval", "require", "define",
    "String", "Number", "Boolean", "Array", "Object", "Symbol", "BigInt", "Date", "Error", "RegExp",
];

fn bared(code: &str) -> String {
    let b = code.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    let mut last = b';';
    let mut open: Vec<u8> = Vec::new();
    while i < b.len() {
        let c = b[i];
        if open.last() == Some(&b'`') {
            match c {
                b'\\' => i += 1,
                b'`' => {
                    open.pop();
                    last = b'"';
                }
                b'$' if b.get(i + 1) == Some(&b'{') => {
                    open.push(b'{');
                    i += 1;
                    last = b'{';
                }
                _ => {}
            }
            out.push(b' ');
            i += 1;
            continue;
        }
        match c {
            b'/' if b.get(i + 1) == Some(&b'/') => {
                while i < b.len() && b[i] != b'\n' {
                    i += 1;
                }
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += 2;
                while i < b.len() && !(b[i] == b'*' && b.get(i + 1) == Some(&b'/')) {
                    i += 1;
                }
                i += 2;
                out.push(b' ');
                continue;
            }
            b'/' if matches!(last, b'(' | b',' | b'=' | b':' | b'[' | b'!' | b'&' | b'|' | b'?' | b'{' | b'}' | b';' | b'>') => {
                let mut class = false;
                i += 1;
                while i < b.len() && b[i] != b'\n' && (b[i] != b'/' || class) {
                    match b[i] {
                        b'\\' => i += 1,
                        b'[' => class = true,
                        b']' => class = false,
                        _ => {}
                    }
                    i += 1;
                }
                i += 1;
                while i < b.len() && b[i].is_ascii_alphabetic() {
                    i += 1;
                }
                last = b'"';
                out.push(b'"');
                continue;
            }
            b'"' | b'\'' => {
                i += 1;
                while i < b.len() && b[i] != c && b[i] != b'\n' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
                i += 1;
                last = b'"';
                out.push(b'"');
                continue;
            }
            b'`' => {
                open.push(b'`');
                out.push(b' ');
                i += 1;
                continue;
            }
            b'{' => open.push(b'{'),
            b'}' => {
                open.pop();
            }
            _ => {}
        }
        if !c.is_ascii_whitespace() {
            last = c;
        }
        out.push(c);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub fn missing(code: &str) -> Option<String> {
    let text = bared(code);
    let b = text.as_bytes();
    let part = |c: u8| c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c > 127;
    let mut seen: Vec<(&str, usize, bool)> = Vec::new();
    let mut i = 0;
    while i < b.len() {
        if !part(b[i]) {
            i += 1;
            continue;
        }
        let from = i;
        while i < b.len() && part(b[i]) {
            i += 1;
        }
        let word = &text[from..i];
        if b[from].is_ascii_digit() || HOST.contains(&word) {
            continue;
        }
        let before = text[..from].trim_end();
        if before.ends_with('.') && !before.ends_with("...") {
            continue;
        }
        let after = text[i..].trim_start();
        let mut call = after.starts_with('(') && !before.ends_with("function") && !before.ends_with("function*") && !before.ends_with("class");
        if call {
            let (mut deep, mut end) = (0i32, None);
            for (k, c) in after.char_indices() {
                match c {
                    '(' => deep += 1,
                    ')' => {
                        deep -= 1;
                        if deep == 0 {
                            end = Some(k + 1);
                            break;
                        }
                    }
                    _ => {}
                }
            }
            call = !end.map(|k| after[k..].trim_start().starts_with('{')).unwrap_or(true) || before.ends_with(['=', '(', ',', '&', '|', '!', '?', ':', '+', '-', '*', '/', '%', '<', '>']) || before.ends_with("return");
        }
        let fresh = before.ends_with(" new") || before.ends_with("(new") || before.ends_with("\nnew");
        match seen.iter_mut().find(|s| s.0 == word) {
            Some(s) => {
                s.1 += call as usize;
                s.2 &= call;
            }
            None => seen.push((word, call as usize, call && !fresh)),
        }
    }
    seen.into_iter().find(|s| s.2 && s.1 > 0 && s.0.starts_with(|c: char| c.is_ascii_lowercase() || c == '_')).map(|s| s.0.to_string())
}

const WORLD: [&str; 60] = [
    "this", "true", "false", "null", "undefined", "NaN", "Infinity", "arguments", "let", "const", "var", "class", "extends", "static", "get", "set", "break", "continue", "default", "debugger", "try", "finally", "instanceof", "from", "as", "export", "enum",
    "window", "document", "console", "Math", "JSON", "Promise", "Map", "Set", "WeakMap", "WeakSet", "Intl", "Reflect", "Proxy", "performance", "navigator", "location", "history", "localStorage", "sessionStorage", "screen", "devicePixelRatio", "innerWidth", "innerHeight", "event", "self", "globalThis", "crypto", "URL", "Blob", "File", "Image", "Audio", "module",
];

fn units(text: &str) -> Vec<(usize, usize)> {
    let (mut out, mut deep, mut from) = (Vec::new(), 0i32, 0usize);
    let b = text.as_bytes();
    for (i, c) in b.iter().enumerate() {
        match c {
            b'{' | b'(' | b'[' => deep += 1,
            b'}' | b')' | b']' => deep -= 1,
            b'\n' if deep <= 0 => {
                deep = 0;
                if !text[from..i].trim().is_empty() {
                    out.push((from, i));
                }
                from = i + 1;
            }
            b';' if deep <= 0 => {
                out.push((from, i + 1));
                from = i + 1;
            }
            _ => {}
        }
    }
    out
}

fn names(text: &str) -> (Vec<&str>, Vec<(&str, bool)>) {
    let b = text.as_bytes();
    let part = |c: u8| c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c > 127;
    let (mut made, mut used): (Vec<&str>, Vec<(&str, bool)>) = (Vec::new(), Vec::new());
    let mut spans: Vec<(usize, usize)> = Vec::new();
    let mut i = 0;
    let mut open: Vec<(u8, usize)> = Vec::new();
    while i < b.len() {
        match b[i] {
            c @ (b'(' | b'{' | b'[') => open.push((c, i)),
            b')' | b'}' | b']' => {
                if let Some((c, at)) = open.pop() {
                    let after = text[i + 1..].trim_start();
                    let before = text[..at].trim_end();
                    let word = before.rsplit(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).next().unwrap_or("");
                    let head = c == b'(' && (after.starts_with("=>") || after.starts_with('{') && !matches!(word, "if" | "while" | "switch" | "for" | "with"));
                    let bind = c != b'(' && after.starts_with('=') && !after.starts_with("==") && !after.starts_with("=>") || c != b'(' && ["const", "let", "var", "import"].contains(&word);
                    if head || bind {
                        spans.push((at, i));
                    }
                }
            }
            _ => {}
        }
        i += 1;
    }
    i = 0;
    let mut decl = false;
    let mut depth = 0i32;
    let mut base = 0i32;
    while i < b.len() {
        if !part(b[i]) {
            match b[i] {
                b'(' | b'[' | b'{' => depth += 1,
                b')' | b']' | b'}' => {
                    depth -= 1;
                    decl &= depth >= base;
                }
                b';' => decl = false,
                _ => {}
            }
            i += 1;
            continue;
        }
        let from = i;
        while i < b.len() && part(b[i]) {
            i += 1;
        }
        let word = &text[from..i];
        if b[from].is_ascii_digit() {
            continue;
        }
        let before = text[..from].trim_end();
        let after = text[i..].trim_start();
        if matches!(word, "let" | "const" | "var") {
            decl = true;
            base = depth;
            continue;
        }
        if before.ends_with('.') && !before.ends_with("...") {
            continue;
        }
        let prev = before.rsplit(|c: char| !(c.is_alphanumeric() || c == '_' || c == '$')).next().unwrap_or("");
        let tied = before.ends_with(prev) && !prev.is_empty();
        let named = tied && matches!(prev, "function" | "class" | "let" | "const" | "var" | "import" | "as") || before.ends_with("function*");
        let listed = decl && depth == base && before.ends_with(',') && (after.starts_with('=') && !after.starts_with("==") || after.starts_with(',') || after.starts_with(';'));
        let arrow = after.starts_with("=>");
        let taken = spans.iter().any(|s| s.0 < from && from < s.1) && !(tied && prev == "new");
        let key = after.starts_with(':') && before.ends_with(['{', ',']) && !taken;
        let short = before.ends_with(['{', ',']) && after.starts_with(['}', ',']);
        if named || listed || arrow || taken {
            made.push(word);
        } else if key || HOST.contains(&word) || WORLD.contains(&word) {
            continue;
        } else {
            let _ = short;
            used.push((word, tied && prev == "new"));
        }
    }
    (made, used)
}

fn tops(unit: &str) -> Vec<&str> {
    let part = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let words = |s: &str| -> usize { s.find(|c: char| !part(c)).unwrap_or(s.len()) };
    let mut t = unit.trim_start();
    for k in ["export ", "default ", "async "] {
        t = t.strip_prefix(k).unwrap_or(t).trim_start();
    }
    for k in ["function*", "function", "class"] {
        if let Some(r) = t.strip_prefix(k).map(str::trim_start) {
            return vec![&r[..words(r)]];
        }
    }
    if t.starts_with("import") {
        return t.split(|c: char| !part(c)).filter(|w| !w.is_empty()).collect();
    }
    let Some(r) = ["let ", "const ", "var "].iter().find_map(|k| t.strip_prefix(k)) else { return Vec::new() };
    let (mut out, mut deep, mut want, mut i) = (Vec::new(), 0i32, true, 0usize);
    while i < r.len() {
        let c = r[i..].chars().next().unwrap_or(' ');
        if want && part(c) {
            let n = words(&r[i..]);
            out.push(&r[i..i + n]);
            want = false;
            i += n;
            continue;
        }
        if want && matches!(c, '{' | '[') {
            let end = r[i..].find(" =").or_else(|| r[i..].find('=')).map(|e| i + e).unwrap_or(r.len());
            out.extend(r[i..end].split(|c: char| !part(c)).filter(|w| !w.is_empty()));
            want = false;
            i = end;
            continue;
        }
        match c {
            '(' | '{' | '[' => deep += 1,
            ')' | '}' | ']' => deep -= 1,
            ',' if deep == 0 => want = true,
            _ => {}
        }
        i += c.len_utf8();
    }
    out
}
pub fn stray(code: &str) -> Option<(usize, String)> {
    let text = bared(code);
    if text.contains("import {") && text.contains("export ") {
        return None;
    }
    let list = units(&text);
    let last = *list.last()?;
    let unit = &text[last.0..last.1];
    let pad = |s: &str| s.len() - s.trim_start_matches([' ', '\t']).len();
    let base = text.lines().find(|l| !l.trim().is_empty()).map(pad).unwrap_or(0);
    let start = ["function", "async function", "class ", "const ", "let ", "var "].iter().any(|k| unit.trim_start().starts_with(k));
    if unit.lines().count() < 3 || !start || pad(unit.trim_start_matches('\n')) != base || !unit.trim_end().ends_with(['}', ';', ')']) {
        return None;
    }
    let (own, used) = names(unit);
    let mut far: Option<Vec<&str>> = None;
    for (w, new) in used {
        if own.contains(&w) || !(w.len() <= 2 && w.starts_with(|c: char| c.is_ascii_lowercase()) || new && w.starts_with(|c: char| c.is_ascii_uppercase())) {
            continue;
        }
        let known = far.get_or_insert_with(|| list[..list.len() - 1].iter().flat_map(|u| tops(&text[u.0..u.1])).collect());
        if known.contains(&w) {
            continue;
        }
        if new && !text.contains(&format!(".{w}(")) && !text.contains("new THREE.") {
            continue;
        }
        return Some((text[last.0..].matches('\n').count(), w.to_string()));
    }
    None
}

const RUNGS: [usize; 4] = [18, 12, 8, 8];
const ENDLESS: usize = 150;

fn rung(line: &str) -> (String, Vec<i64>) {
    let (mut shape, mut nums, mut open) = (String::new(), Vec::new(), false);
    for c in line.trim().chars() {
        match c.to_digit(10) {
            Some(d) if open => {
                if let Some(n) = nums.last_mut() {
                    *n = i64::wrapping_add(i64::wrapping_mul(*n, 10), d as i64);
                }
            }
            Some(d) => {
                shape.push('#');
                nums.push(d as i64);
                open = true;
            }
            None => {
                shape.push(c);
                open = false;
            }
        }
    }
    (shape, nums)
}

fn imports(line: &str) -> Vec<&str> {
    let Some((names, _)) = line.trim().strip_prefix("import ").and_then(|l| l.split_once(" from ")) else { return Vec::new() };
    names.split([',', '{', '}']).map(|n| n.rsplit(" as ").next().unwrap_or(n).trim()).filter(|n| !n.is_empty() && !n.starts_with("type ")).collect()
}

fn twice(code: &str) -> bool {
    let mut back = code.rsplit('\n');
    let last = back.next().unwrap_or("").trim();
    let fresh = imports(last);
    if !fresh.is_empty() {
        return back.any(|l| imports(l).iter().any(|n| fresh.contains(n)));
    }
    let talk = last.strip_prefix("//").or_else(|| last.strip_prefix("# ")).unwrap_or("");
    talk.chars().filter(|c| c.is_alphabetic()).count() >= 16 && back.take(12).filter(|l| l.trim() == last).count() >= 2
}

const REGRETS: [&str; 14] = ["wait,", "wait ", "wait.", "wait\u{2014}", "wait \u{2013}", "actually, let me", "let me rephrase", "let me correct", "let me clarify", "let me restate", "let me fix", "correction:", "sorry, ", "hmm"];

pub const AGAIN: &str = "Wait, let me rewrite that correctly:\n\n";
const BALKS: [&str; 9] = ["wait", "hmm", "hold on", "but wait", "oh wait", "no wait", "wait no", "let me re-read", "let me reread"];
const META: [&str; 12] = ["the user", "the prompt", "in the prompt", "the assistant", "the actual message", "the actual question", "the message in the", "i need to answer", "i should answer", "let me re-read", "let me parse", "let me list three"];

pub fn sentence(raw: &str) -> usize {
    [". ", "! ", "? ", "\n", ".** ", ") "].iter().filter_map(|e| raw.rfind(e).map(|i| i + e.len())).max().unwrap_or(0)
}

pub fn askew(code: &str) -> Option<(usize, String)> {
    let b = code.as_bytes();
    let mut open: Vec<(u8, usize)> = Vec::new();
    let (mut i, mut line, mut base) = (0, 0, 0);
    let mut last = b'\n';
    let pad = |at: usize| b[at..].iter().take_while(|c| matches!(c, b' ' | b'\t')).count();
    let mut deep: Vec<usize> = Vec::new();
    while i < b.len() {
        let c = b[i];
        match c {
            b'\n' => {
                line = i + 1;
                base = pad(line);
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                i += b[i..].iter().position(|c| *c == b'\n').unwrap_or(b.len() - i);
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += code.get(i + 2..)?.find("*/")? + 4;
                continue;
            }
            b'/' if matches!(last, b'(' | b',' | b'=' | b':' | b'[' | b'!' | b'&' | b'|' | b'?' | b'{' | b'}' | b';' | b'\n') => {
                let mut set = false;
                i += 1;
                while i < b.len() && b[i] != b'\n' && (set || b[i] != b'/') {
                    match b[i] {
                        b'\\' => i += 1,
                        b'[' => set = true,
                        b']' => set = false,
                        _ => {}
                    }
                    i += 1;
                }
            }
            b'\'' | b'"' => {
                i += 1;
                while i < b.len() && b[i] != c && b[i] != b'\n' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
            }
            b'`' => {
                i = quasi(b, i + 1, open.len(), &mut deep)?;
                if !deep.is_empty() && deep.last() == Some(&open.len()) && b[i] == b'{' {
                    open.push((b'`', base));
                }
            }
            b'(' | b'[' | b'{' => open.push((c, base)),
            b')' | b']' => {
                let (k, at) = open.pop()?;
                if k != if c == b')' { b'(' } else { b'[' } {
                    return None;
                }
                base = base.min(at);
            }
            b'}' => {
                let (k, at) = open.pop()?;
                if k == b'`' {
                    deep.pop();
                    i = quasi(b, i + 1, open.len(), &mut deep)?;
                    if deep.last() == Some(&open.len()) && b[i] == b'{' {
                        open.push((b'`', base));
                    }
                } else if k != b'{' {
                    return None;
                } else if line + pad(line) == i && i - line < at {
                    let kind = if b[line..i].contains(&b'\t') { "\t" } else { " " };
                    return Some((line, kind.repeat(at)));
                } else {
                    base = base.min(at);
                }
            }
            _ => {}
        }
        if i < b.len() && !matches!(b[i], b' ' | b'\t' | b'\r') {
            last = b[i];
        }
        i += 1;
    }
    None
}

fn quasi(b: &[u8], mut i: usize, depth: usize, deep: &mut Vec<usize>) -> Option<usize> {
    while i < b.len() {
        match b[i] {
            b'\\' => i += 1,
            b'`' => return Some(i),
            b'$' if b.get(i + 1) == Some(&b'{') => {
                deep.push(depth);
                return Some(i + 1);
            }
            _ => {}
        }
        i += 1;
    }
    None
}

pub fn slanted(page: &str) -> Option<(usize, String)> {
    let end = page.trim_end_matches(['\n', ' ', '\t', '\r']);
    let line = end.rfind('\n')? + 1;
    let above = end[..line - 1].rfind('\n').map(|i| i + 1).unwrap_or(0);
    if !end[line..].trim_start().starts_with('}') && !end[above..line].trim_start().starts_with('}') {
        return None;
    }
    let from = match page.rfind("<script") {
        Some(i) if !page[i..].contains("</script") => i + page[i..].find('>')? + 1,
        Some(_) => return None,
        None => {
            let tongue = page.lines().next()?.trim().to_lowercase();
            if !["js", "javascript", "ts", "typescript"].contains(&tongue.as_str()) {
                return None;
            }
            page.find('\n')? + 1
        }
    };
    let (at, pad) = askew(&page[from..])?;
    (from + at >= above).then(|| (from + at, format!("{pad}}}")))
}

pub fn stalls(page: &str) -> Option<(usize, String, String)> {
    let mut low = page.len().saturating_sub(120);
    while !page.is_char_boundary(low) {
        low += 1;
    }
    let (at, call) = ["requestAnimationFrame(", "setTimeout("].iter().filter_map(|k| page[low..].rfind(k).map(|i| (low + i, *k))).max()?;
    let line = page[..at].rfind('\n')? + 1;
    if !page[line..at].trim().is_empty() {
        return None;
    }
    let last = page[at..].split_once('\n')?.0.trim();
    let rest = &last[call.len().min(last.len())..];
    let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_' || *c == '$').collect();
    if name.is_empty() || !last.ends_with(';') {
        return None;
    }
    let from = page.rfind(&format!("function {name}("))?;
    let start = from + page[from..].find('{')? + 1;
    let body = page.get(start..line)?;
    if body.matches('{').count() != body.matches('}').count() {
        return None;
    }
    let again = format!("{call}{name}");
    let bad = body.match_indices("return;").any(|(i, _)| {
        let above = body[..i].rfind("if (").map(|k| &body[k..i]).unwrap_or("").to_lowercase();
        let ended = ["over", "end", "stop", "dead", "won", "lost", "running", "start", "finish", "alive"].iter().any(|w| above.contains(w));
        !above.is_empty() && !ended && !body[..i].contains(&again)
    });
    if !bad {
        return None;
    }
    let pad = &page[line..at];
    Some((start, format!("\n{pad}{last}\n"), name))
}

const MUMBLES: [&str; 43] = ["wait", "hmm", "actually", "let me ", "i'm ", "i am ", "i'll ", "i need", "i should", "i think", "simpler approach", "simpler:", "even simpler", "or simpler", "this is getting", "this is messy", "stop.", "oops", "ok,", "ok so", "okay", "better approach", "on second thought", "scratch that", "let's simplify", "let's rewrite", "let's just", "let's write", "we'll write", "we'll just", "we need to write", "no, ", "never mind", "too complicated", "fix typo", "typo", "we'll build", "we'll add", "we'll create", "we'll define", "we'll fill", "we will build", "we will add"];

pub fn mumbles(page: &str) -> Option<usize> {
    let mut low = page.len().saturating_sub(160);
    while !page.is_char_boundary(low) {
        low += 1;
    }
    let mut from = low + page[low..].find('\n')? + 1;
    for line in page[from..].split('\n') {
        let s = line.trim_start();
        let note = s.strip_prefix("//").or_else(|| s.strip_prefix("# "));
        if let Some(n) = note {
            let n = n.trim_start_matches(['/', ' ', '-', '(']).to_lowercase().replace('\u{2019}', "'");
            if MUMBLES.iter().any(|m| n.starts_with(m)) {
                return Some(from);
            }
        }
        if let Some(i) = line.find("// ").filter(|i| line[..*i].matches(['"', '\'', '`']).count() % 2 == 0) {
            let n = line[i + 3..].to_lowercase().replace('\u{2019}', "'");
            let talks = ["? actually", "? let's", "? let me", "? i'", "?? ", ". let's ", ". let me ", ". actually", "actually,", "hmm", "i'm going", "i'll write", "i'll use", "i'll define", "i need to stop", "i'm confused", "i'm looping", "wait,", "stop."].iter().any(|k| n.contains(k)) || line[..i].trim().len() > 0 && MUMBLES[..12].iter().any(|m| n.starts_with(m));
            if talks || n.len() > 220 {
                return Some(from + i);
            }
        }
        from += line.len() + 1;
    }
    None
}

pub fn retitled(page: &str) -> Option<usize> {
    let body = page.find("<body")?;
    let end = page.rfind("</h2>")? + 5;
    if page.len() - end > 40 || end < body {
        return None;
    }
    let at = page[body..end].rfind("<h2")? + body;
    let name = page[at..end - 5].split_once('>')?.1.trim();
    let twice = page[body..at].split("</h2>").filter_map(|p| p.rfind("<h2").and_then(|i| p[i..].split_once('>'))).any(|x| x.1.trim() == name);
    if name.is_empty() || !twice {
        return None;
    }
    let line = page[..at].rfind('\n').map(|i| i + 1).unwrap_or(at);
    let above = page[..line.saturating_sub(1)].rfind('\n').map(|i| i + 1).unwrap_or(line);
    let opens = ["<section", "<div", "<article"].iter().any(|k| page[above..line].trim_start().starts_with(k)) && !page[above..line].contains("</");
    Some(if opens { above } else { line })
}

pub fn echoed(page: &str) -> Option<usize> {
    let body = page.find("<body")?;
    let from = page.rfind('>')? + 1;
    if from < body || page.rfind("<script") > page.rfind("</script") {
        return None;
    }
    let text = &page[from..];
    let last = text.rfind(' ')?;
    let mut at = last;
    let mut words = Vec::new();
    for w in text[..last].rsplit(' ').take(4) {
        at -= w.len();
        words.push((at, w));
        at = at.saturating_sub(1);
    }
    words.windows(2).find(|p| p[0].1 == p[1].1 && p[0].1.chars().count() >= 5 && p[0].1.chars().all(char::is_alphabetic)).map(|p| from + p[0].0)
}

pub fn chatter(page: &str) -> bool {
    let Some(from) = page.rfind('>').map(|i| i + 1) else { return false };
    if page[..from].rfind("<script") > page[..from].rfind("</script") || page[..from].rfind("<style") > page[..from].rfind("</style") {
        return false;
    }
    let s = page[from..].trim_start().to_lowercase().replace('\u{2019}', "'");
    s.len() > 6 && ["wait", "hmm", "let me ", "i'll write", "i need to", "i'm not sure", "i should", "now i'll", "actually,"].iter().any(|k| s.starts_with(k))
}

pub fn elided(page: &str) -> Option<usize> {
    let end = lastly(page)?;
    if page.len() - end > 46 {
        return None;
    }
    let from = page[..end].rfind('\n')? + 1;
    let line = page[from..end].trim();
    if line.starts_with('<') && [">...</", ">\u{2026}</"].iter().any(|k| line.contains(k)) {
        return Some(from);
    }
    if !["//", "/*", "<!--", "#"].iter().any(|k| line.starts_with(k)) {
        return None;
    }
    let low = line.to_lowercase();
    let dots = low.contains("...") || low.contains('\u{2026}');
    let lazy = ["rest of", "remaining", "existing code", "same as", "your code", "code here", "code goes", "omitted", "implementation here", "other functions", "as before", "and so on", "script below"].iter().any(|k| low.contains(k));
    (dots && (lazy || low.trim_matches(|c: char| !c.is_alphanumeric()).is_empty()) || lazy && low.len() < 60).then_some(from)
}

fn unmapped(page: &str) -> Option<(usize, String, String)> {
    let open = page.rfind("<script")?;
    let code = page[open..].split_once('>')?.1;
    if code.len() > 600 || code.contains("</script") || page[..open].contains("importmap") {
        return None;
    }
    let done = &code[..code.rfind('\n')?];
    let name = done.lines().map(str::trim).filter(|l| l.starts_with("import ")).filter_map(|l| l.rsplit_once("from ")).map(|x| x.1.trim().trim_matches(['\'', '"', ';'])).find(|s| !s.is_empty() && !s.starts_with(['.', '/']) && !s.contains("://"))?;
    Some((open, format!("<script type=\"importmap\">\n{{\"imports\":{{\"{name}\":\"https://"), "map".to_string()))
}

pub fn unfinished(page: &str) -> Option<(usize, String, String)> {
    if let Some(m) = unmapped(page) {
        return Some(m);
    }
    let end = page.rfind("</script")?;
    if page.len() - end > 40 {
        return None;
    }
    let open = page[..end].rfind("<script")?;
    let (head, code) = page[open..end].split_once('>')?;
    if ["src=", "importmap", "json"].iter().any(|k| head.contains(k)) {
        return None;
    }
    let last = !page[..open].contains("<script") || page[..open].contains("importmap") || page[..open].contains("<body");
    (hollow(code) && last).then(|| (page[..end].trim_end().len(), "\n\n// ---------- 1. ".to_string(), "hollow".to_string()))
}

pub const FULL: &str = "Here is the complete file with every part written out in full:\n\n";
pub const WHOLE: &str = "Here is the whole file, from the first line to the last:\n\n";

pub fn foreign(text: &str) -> bool {
    text.chars().any(|c| matches!(c, '\u{3040}'..='\u{30ff}' | '\u{4e00}'..='\u{9fff}' | '\u{ac00}'..='\u{d7af}'))
}

pub fn hollow(code: &str) -> bool {
    let mut s = code.trim_start();
    while !s.is_empty() {
        let rest = if s.starts_with("//") {
            s.split_once('\n').map(|x| x.1)
        } else if s.starts_with("/*") {
            s.split_once("*/").map(|x| x.1)
        } else if s.starts_with("import ") {
            let Some((_, r)) = s.split_once(" from ") else { return false };
            let r = r.trim_start();
            let Some(q) = r.chars().next().filter(|c| matches!(c, '\'' | '"')) else { return false };
            r[1..].split_once(q).map(|x| x.1.trim_start_matches(';'))
        } else {
            return false;
        };
        s = rest.unwrap_or("").trim_start();
    }
    true
}

pub fn absent(page: &str) -> Option<(usize, &'static str, String)> {
    let open = page.rfind("<script")?;
    let (html, rest) = page.split_at(open);
    let code = rest.split_once('>')?.1;
    if !html.contains("<body") || code.contains("</script") {
        return None;
    }
    let at = code.rfind("getElementById(")?;
    let arg = &code[at + 15..];
    let quote = arg.chars().next().filter(|c| matches!(c, '\'' | '"'))?;
    let (id, after) = arg[1..].split_once(quote)?;
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return None;
    }
    if after.len() < 2 || after.len() > 40 || !after.starts_with(')') || after.starts_with(")?") {
        return None;
    }
    let before = &code[..at];
    if before.matches('{').count() != before.matches('}').count() || [".id = ", "innerHTML", "insertAdjacentHTML", "createElement("].iter().any(|k| before.contains(k)) {
        return None;
    }
    if [format!("id=\"{id}\""), format!("id='{id}'"), format!("id={id}")].iter().any(|k| html.contains(k)) {
        return None;
    }
    let line = format!("{} {id}", before.rsplit('\n').next().unwrap_or("")).to_lowercase();
    let has = |k: &[&str]| k.iter().any(|w| line.contains(w));
    let tag = if after.starts_with(").getContext") || has(&["canvas"]) { "canvas" } else if has(&["btn", "button"]) { "button" } else if has(&["input"]) { "input" } else { "div" };
    Some((open, tag, id.to_string()))
}

pub fn endless(page: &str) -> Option<(usize, String)> {
    let body = page.find("<body")?;
    if page.rfind("<script") > page.rfind("</script") {
        return None;
    }
    let line = page.trim_end().rfind('\n')? + 1;
    let row = page[line..].trim_end();
    let pad = row.len() - row.trim_start().len();
    let name: String = row.trim_start().strip_prefix('<')?.chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    if line < body || !["div", "article", "li", "section", "figure", "a"].contains(&name.as_str()) || !row.contains("class=") || !row.ends_with('>') || page.len() - line > row.len() + 40 {
        return None;
    }
    if !page[body..line].trim_end().rsplit('\n').next().unwrap_or("").trim().starts_with(&format!("</{name}")) {
        return None;
    }
    let marker = format!("\n{row}\n");
    let cards: Vec<&str> = page[body..line].split(marker.as_str()).skip(1).collect();
    if cards.len() < 6 {
        return None;
    }
    let endings = |card: &str| -> Vec<String> {
        card.split('<').filter_map(|p| p.split_once('>')).map(|x| x.1.trim()).filter(|t| t.split_whitespace().count() >= 6).map(|t| t.split_whitespace().rev().take(3).collect::<Vec<_>>().join(" ")).collect()
    };
    let last: Vec<Vec<String>> = cards.iter().rev().take(6).map(|c| endings(c)).collect();
    let same = last.first()?.iter().any(|e| last.iter().filter(|o| o.contains(e)).count() >= 4);
    if !same {
        return None;
    }
    let above = page[body..line].lines().rev().find(|l| !l.trim().is_empty() && l.len() - l.trim_start().len() < pad && l.trim_start().starts_with('<') && !l.trim_start().starts_with("</"))?;
    let parent: String = above.trim_start()[1..].chars().take_while(|c| c.is_ascii_alphanumeric()).collect();
    let inner = &above[..above.len() - above.trim_start().len()];
    Some((line, format!("{inner}</{parent}>")))
}

pub fn lifeless(page: &str) -> Option<usize> {
    let end = page.rfind("</body")?;
    if page.len() - end > 24 || page.contains("<script") {
        return None;
    }
    let mut body = page[page.find("<body")?..end].to_string();
    while let Some(a) = body.find("<style") {
        let b = body[a..].find("</style>").map(|i| a + i + 8).unwrap_or(body.len());
        body.replace_range(a..b, "");
    }
    let tag = |name: &str| body.match_indices(name).filter_map(|m| body[m.0..].split('>').next()).map(str::to_string).collect::<Vec<_>>();
    let seen = ["<img", "<svg", "<video", "<audio", "<iframe", "<input", "<object"].iter().any(|t| body.contains(t));
    let words = body.split('<').filter_map(|p| p.split_once('>')).any(|p| !p.1.trim().is_empty());
    let idle = tag("<button").iter().any(|b| (b.contains(" id=") || b.contains(" data-")) && !b.contains("submit") && !b.contains("onclick")) || tag("<form").iter().any(|b| b.contains("novalidate"));
    let bare = body.split('<').zip(body.split('<').skip(1)).any(|(a, b)| a.contains(" id=") && a.ends_with('>') && ["div ", "span ", "ul ", "ol ", "tbody ", "main ", "section "].iter().any(|k| a.starts_with(k)) && b.starts_with('/'));
    (body.contains("<canvas") || idle || bare || !seen && !words).then_some(end)
}

pub fn astray(page: &str) -> Option<usize> {
    let body = page.find("<body")?;
    let last = page.rfind("<script").unwrap_or(0);
    if last > 0 && !page[last..].contains("</script>") {
        return None;
    }
    if let Some(i) = page.rfind("</body>") {
        let rest = page[i + 7..].trim_start();
        let odd = rest.len() >= 2 && !rest.starts_with("</") && !rest.starts_with("<!") && !rest.get(..rest.len().min(7)).map(|r| "<script".starts_with(r)).unwrap_or(false) && !rest.starts_with("<script");
        return (odd && rest.is_char_boundary(2)).then(|| page.len() - rest.len());
    }
    let at = page.rfind(" id=\"")?;
    let (id, after) = page[at + 5..].split_once('"')?;
    if after.len() > 40 || id.is_empty() || id.contains(['<', '>', ' ', '\n']) {
        return None;
    }
    let want = format!(" id=\"{id}\"");
    page[body..at].contains(&want).then(|| page[..at].rfind('\n').map(|i| i + 1).unwrap_or(at))
}

pub fn padded(raw: &str) -> Option<usize> {
    let marks: Vec<usize> = raw.match_indices("```").map(|m| m.0).collect();
    let n = marks.len();
    if n % 2 == 1 {
        let new = &raw[marks[n - 1]..];
        let head = &new[..new.find("</title>")? + 8];
        return (0..n / 2).map(|i| &raw[marks[2 * i]..marks[2 * i + 1]]).any(|b| b.contains("</html>") && b.starts_with(head)).then(|| marks[n - 1]);
    }
    if n < 2 || marks[n - 1] - marks[n - 2] < 300 {
        return None;
    }
    let mut at = marks[n - 1] + 3;
    let mut heads: Vec<String> = Vec::new();
    for line in raw[at..].split_inclusive('\n') {
        let s = line.trim();
        if line.ends_with('\n') && (s.starts_with('#') || s.starts_with("**") && s.ends_with(['*', ':'])) {
            let name: String = s.chars().filter(|c| c.is_alphanumeric() || *c == ' ').collect::<String>().trim().to_lowercase();
            if heads.len() >= 4 || heads.contains(&name) {
                return Some(at);
            }
            heads.push(name);
        }
        at += line.len();
    }
    None
}

pub fn notes(raw: &str) -> bool {
    if raw.contains("```") {
        return false;
    }
    let s = raw.trim_start().to_lowercase().replace('\u{2019}', "'");
    let opens = ["<analysis", "<thinking", "<think", "<reasoning", "<reflection", "<scratchpad", "<summary", "let me review", "let me look at the conversation", "let me go through", "let me look back", "turn 1", "**turn 1", "i called ", "we need answer", "we need to answer", "we need to produce", "we need produce", "we need to write", "we need write", "we need to parse", "need to answer", "need answer", "user asks", "user wants", "the user asks", "the user wants"];
    if opens.iter().any(|p| s.starts_with(p)) {
        return true;
    }
    s.split(['.', '?', '!', '\n']).filter(|p| p.trim_start().starts_with("need ") || p.trim_start().starts_with("we need ")).count() >= 3
}

pub fn balks(raw: &str) -> Option<usize> {
    let from = sentence(raw);
    let s = raw[from..].trim().trim_matches(['*', '_', ',', '.', '-', '\u{2014}', '\u{2013}', '\u{2026}', ' ']).to_lowercase();
    BALKS.contains(&s.as_str()).then_some(from)
}

pub fn meta(raw: &str) -> Option<usize> {
    let from = sentence(raw);
    let s = raw[from..].trim_start_matches(['*', '_', '(', '"', ' ']).to_lowercase();
    if s.len() > 90 || !META.iter().any(|m| s.starts_with(m) || s.split(", ").nth(1).map(|r| r.starts_with(m)).unwrap_or(false) || s.contains("the user's") || s.contains("in the prompt")) {
        return None;
    }
    Some(raw[..from].trim_end().len())
}

const MUTTERS: [&str; 20] = ["let me recall", "let me get the", "(?)", "side?)", "let's be careful", "let's state", "let's not", "let's say", "let's check", "let me be careful", "let me think", "let me check", "let me state", "let's keep", "i'm not sure", "i am not sure", "or maybe", "to be careful", "better: \"", "let's use"];

pub fn mutters(raw: &str) -> Option<usize> {
    let mut low = raw.len().saturating_sub(30);
    while !raw.is_char_boundary(low) {
        low += 1;
    }
    let tail = raw[low..].to_lowercase().replace('\u{2019}', "'");
    MUTTERS.iter().any(|m| tail.contains(m)).then(|| {
        let from = sentence(&raw[..low]);
        let inner = raw[from..].rfind([';', '(', ':']).map(|i| from + i).filter(|i| *i + 60 > raw.len() && *i > from + 20);
        inner.unwrap_or(from)
    })
}

pub fn last_regret(raw: &str) -> usize {
    raw.rfind(AGAIN.trim_end()).map(|i| i + AGAIN.trim_end().len()).unwrap_or(0)
}

pub fn regrets(part: &str) -> bool {
    let p: String = part.trim_start().trim_start_matches(['*', '_', '(']).chars().take(24).collect::<String>().to_lowercase();
    REGRETS.iter().any(|r| p.starts_with(r))
}

pub fn mended(text: &str, done: bool) -> String {
    if text.contains("```") {
        let mark = AGAIN.trim_end();
        let Some(at) = text.rfind(mark) else { return text.to_string() };
        let rest = text[at + mark.len()..].trim_start();
        if !rest.starts_with("```") || rest.len() < 60 && !done {
            return text.to_string();
        }
        let intro = text[..text.find("```").unwrap_or(0)].trim_end();
        return if intro.is_empty() { rest.to_string() } else { format!("{intro}\n\n{rest}") };
    }
    if !text.contains("\n\n") {
        return text.to_string();
    }
    let mut parts: Vec<String> = text.split("\n\n").map(str::to_string).collect();
    let mut i = 1;
    while i < parts.len() {
        if !regrets(&parts[i]) {
            i += 1;
            continue;
        }
        let p = &parts[i];
        let head: usize = p.char_indices().take(220).last().map(|c| c.0).unwrap_or(0);
        let end = [". ", ": ", ".\n", ":\n", "! ", "? "].iter().filter_map(|e| p[..head].find(e).map(|k| k + e.len())).min();
        let rest = end.map(|e| p[e..].trim().to_string()).unwrap_or_default();
        if rest.chars().count() >= 20 {
            parts[i] = rest;
        } else if i + 1 < parts.len() && !parts[i + 1].trim().is_empty() || done {
            parts.remove(i);
            if i >= parts.len() {
                break;
            }
        } else {
            break;
        }
        if !parts[i - 1].trim_start().starts_with('#') {
            parts.remove(i - 1);
        } else {
            i += 1;
        }
        i = i.max(1);
    }
    parts.join("\n\n")
}

const MILD: [&str; 12] = ["approximate", "approximately", "approx", "roughly", "rough", "about", "with", "some", "more", "other", "also", "summary"];

fn heading(line: &str) -> Option<String> {
    let t = line.trim_start().trim_start_matches(|c: char| c.is_ascii_digit() || matches!(c, '.' | ')' | '-' | '#' | ' ') || c == '•');
    let t = t.strip_prefix("**").or_else(|| t.strip_prefix("* **")).unwrap_or(if line.trim_start().starts_with('#') { t } else { return None });
    let end = t.find("**").unwrap_or(t.len());
    let words: Vec<String> = t[..end].split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_lowercase).collect();
    (words.iter().map(|w| w.len()).sum::<usize>() >= 7).then(|| words.join(" "))
}

pub fn relisted(text: &str) -> Option<usize> {
    let from = text.trim_end_matches('\n').rfind('\n').map(|i| i + 1)?;
    let line = text[from..].trim_end();
    let bold = line.match_indices("**").nth(1).map(|m| line.len() - m.0 <= 44).unwrap_or(false);
    if !(bold || line.starts_with('#') && text.ends_with('\n')) {
        return None;
    }
    let name = heading(line)?;
    let mine: Vec<&str> = name.split(' ').filter(|w| w.len() > 3 && !MILD.contains(w)).collect();
    let alike = |h: &String| {
        let other: Vec<&str> = h.split(' ').filter(|w| w.len() > 3 && !MILD.contains(w)).collect();
        let both = mine.iter().filter(|w| other.contains(w)).count();
        *h == name || !mine.is_empty() && !other.is_empty() && both * 3 >= 2 * mine.len().max(other.len())
    };
    let bare = mine.is_empty() && name.split(' ').any(|w| MILD.contains(&w));
    (bare || text[..from].lines().filter_map(heading).any(|h| alike(&h))).then_some(from)
}

pub fn restated(text: &str) -> Option<usize> {
    let mut low = text.len().saturating_sub(24);
    while !text.is_char_boundary(low) {
        low += 1;
    }
    let text = &text[..low + text[low..].rfind(['.', '!', '?'])? + 1];
    let from = text[..text.len() - 1].rfind(['>', '.', '!', '?', '\n']).map(|i| i + 1)?;
    let line = text[from..].trim();
    let body = text.find("<body")?;
    if from < body || line.chars().count() < 22 || line.contains(['<', '{', ';']) {
        return None;
    }
    let at = from + (text[from..].len() - text[from..].trim_start().len());
    text[body..from].contains(line).then_some(at)
}

pub fn reset(page: &str) -> Option<usize> {
    let open = page.rfind("<script")?;
    let start = open + page[open..].find('>')? + 1;
    let code = &page[start..];
    if code.contains("</script") {
        return None;
    }
    let mut low = code.len().saturating_sub(160);
    while !code.is_char_boundary(low) {
        low += 1;
    }
    let mut from = low + code[low..].find('\n')? + 1;
    let named = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    for line in code[from..].split('\n') {
        let s = line.trim_start();
        let name = &s[..s.find(|c: char| !named(c)).unwrap_or(s.len())];
        let rest = s[name.len()..].trim_start();
        let sets = rest.starts_with("= ") || ["+= ", "-= ", "*= ", "++;", "--;"].iter().any(|k| rest.starts_with(k));
        if !name.is_empty() && !name.starts_with(|c: char| c.is_ascii_digit()) && sets {
            let made = |k: &str| code[..from].match_indices(&format!("{k} {name}")).any(|(i, m)| !code[i + m.len()..].starts_with(named));
            let fixed = code[..from].match_indices(&format!("\nconst {name}")).any(|(i, m)| !code[i + m.len()..].starts_with(named));
            let other = made("let") || made("var") || code[..from].contains(&format!("({name}")) || code[..from].contains(&format!(", {name}"));
            if fixed && !other {
                return Some(start + from);
            }
        }
        from += line.len() + 1;
    }
    None
}

pub fn anew(page: &str) -> Option<usize> {
    let open = page.rfind("<script")?;
    let code = &page[open..];
    if code.contains("</script") {
        return None;
    }
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let lines: Vec<&str> = code[..end].rsplit('\n').take(16).collect();
    let last = *lines.first()?;
    let s = last.trim();
    let pad = |l: &str| l.len() - l.trim_start().len();
    let note = s.starts_with("//") && s.len() > 14 && s.chars().any(char::is_alphabetic);
    let sets = s.ends_with(';') && s.split_once(" = ").map(|x| x.0.contains('.') && !x.0.contains(' ') && !x.1.contains(['(', '+', '-', '!'])).unwrap_or(false);
    if !note && !sets {
        return None;
    }
    let own = s.split(" = ").next().unwrap_or("");
    for l in &lines[1..] {
        if l.trim().is_empty() {
            continue;
        }
        if pad(l) < pad(last) {
            return None;
        }
        if l.trim() == s && pad(l) == pad(last) {
            return Some(open + end - last.len());
        }
        if sets && l.contains(own) {
            return None;
        }
    }
    None
}

pub fn laps(code: &str) -> bool {
    let line = code.rsplit('\n').next().unwrap_or("");
    let mut low = line.len().saturating_sub(40);
    while !line.is_char_boundary(low) {
        low += 1;
    }
    if line.len() > 160 && line.matches(&line[low..]).count() >= (if line.contains("//") { 4 } else { 10 }) && line[low..].contains(char::is_alphabetic) {
        return true;
    }
    let rows: Vec<&str> = code.trim_end().rsplit('\n').skip(1).map(str::trim).filter(|l| !l.is_empty()).take(75).collect();
    (1..=25).any(|p| {
        let most = if p == 1 { 12 } else if p <= 3 { 6 } else { 3 };
        rows.len() >= most * p && (0..(most - 1) * p).all(|i| rows[i] == rows[i + p]) && rows[..p].iter().any(|l| l.len() > 3)
    })
}

fn code_of(page: &str) -> Option<(usize, &str)> {
    let open = page.rfind("<script")?;
    let start = open + page[open..].find('>')? + 1;
    let code = &page[start..];
    (!code.contains("</script")).then_some((start, code))
}

pub fn stale(page: &str) -> Option<usize> {
    let (start, code) = code_of(page)?;
    let mut end = code.rfind('\n')?;
    for _ in 0..3 {
        if code.len() - end > 120 {
            return None;
        }
        let from = code[..end].rfind('\n')? + 1;
        let s = code[from..end].trim();
        let above = code[..from].trim_end().rsplit('\n').next().unwrap_or("").trim();
        if s.starts_with("//") && s.len() > 24 && s.chars().filter(|c| c.is_alphabetic()).count() > 14 && code[..from].lines().filter(|l| l.trim() == s).count() >= 2 {
            return Some(start + from);
        }
        let idle = ["ignore", "nothing", "noop", "no-op", "skip", "already", "unused", "done", "handled", "optional", "end of", "above", "below", "elsewhere", "later"];
        let low = above.to_lowercase();
        if s.starts_with('}') && above.starts_with("//") && above.split_whitespace().count() >= 4 && !idle.iter().any(|w| low.contains(w)) && !low.trim_end().ends_with([';', '}', ')']) {
            return Some(start + from);
        }
        let head = above.trim_end_matches('{').trim_end();
        let bare = s.starts_with('}') && above.ends_with('{') && !above.contains("catch") && (above.contains("if (") || above.contains("for (") || above.contains("while (") || head.ends_with("else") || above.starts_with("function ") || above.ends_with("=> {") && ![".then", "noop", "=> {}"].iter().any(|k| above.contains(k)));
        if bare && !code[..from].trim_end_matches([' ', '\t']).ends_with("\n\n") {
            return Some(start + from);
        }
        if s.split(|c: char| !c.is_alphanumeric()).any(swells) {
            return Some(start + from);
        }
        end = from - 1;
    }
    None
}

fn swells(word: &str) -> bool {
    let b = word.as_bytes();
    let twice = b.len() >= 9 && (4..=8).any(|p| (0..b.len().saturating_sub(2 * p - 1)).any(|i| b[i].is_ascii_uppercase() && b[i + 1].is_ascii_lowercase() && b[i..i + p] == b[i + p..i + 2 * p]));
    twice || b.len() >= 9 && b[0].is_ascii_alphabetic() && (3..=8).any(|p| (0..b.len().saturating_sub(3 * p - 1)).any(|i| b[i].is_ascii_uppercase() && b[i..i + p] == b[i + p..i + 2 * p] && b[i..i + p] == b[i + 2 * p..i + 3 * p]))
}

pub fn misnamed(page: &str) -> Option<(usize, String, String)> {
    let (start, code) = code_of(page)?;
    let mut low = code.len().saturating_sub(90);
    while !code.is_char_boundary(low) {
        low += 1;
    }
    let named = |c: char| c.is_ascii_alphanumeric() || c == '_';
    let mut at = low + code[low..].find(|c: char| !named(c))?;
    while let Some(i) = code[at..].find(|c: char| c.is_ascii_uppercase()) {
        at += i;
        let n = code[at..].find(|c: char| !named(c))?;
        let word = &code[at..at + n];
        let before = code[..at].chars().next_back().unwrap_or(' ');
        let line = &code[code[..at].rfind('\n').map(|i| i + 1).unwrap_or(0)..at];
        let quoted = line.contains("//") || line.matches(['\'', '"', '`']).count() % 2 == 1;
        if n >= 4 && !named(before) && before != '.' && !quoted && word.chars().all(|c| c.is_ascii_uppercase() || c == '_') {
            let known = |w: &str| code[..at].match_indices(w).any(|(k, _)| {
                let left = code[..k].trim_end();
                let right = code[k + w.len()..].trim_start();
                (left.ends_with([',', '{']) || left.ends_with("const") || left.ends_with("let") || left.ends_with("var")) && right.starts_with('=') && !right.starts_with("==") || left.ends_with("function") || left.ends_with("class")
            });
            if !known(word) && !code[..at].contains(&format!(" {word},")) {
                let near = [format!("{word}S"), word.trim_end_matches('S').to_string(), format!("{word}ES")];
                if let Some(right) = near.into_iter().find(|w| w != word && w.len() >= 3 && known(w)) {
                    return Some((start + at, right, word.to_string()));
                }
            }
        }
        at += n.max(1);
    }
    None
}

pub fn botched(page: &str, web: bool) -> Option<usize> {
    let open = page.rfind("<script").map(|i| (i, page[i..].contains("</script")));
    if open.map(|o| o.1).unwrap_or(page.contains("<html")) {
        return None;
    }
    let mut low = page.len().saturating_sub(400).max(open.map(|o| o.0).unwrap_or(0));
    while !page.is_char_boundary(low) {
        low += 1;
    }
    let mut from = low + page[low..].find('\n')? + 1;
    for line in page[from..].split('\n') {
        let vague = line.split_once("//").map(|x| x.1.trim_start_matches([' ', '(', '[']).to_lowercase()).map(|c| ["placeholder", "todo:", "todo implement", "tbd", "fixme"].iter().any(|w| c.starts_with(w)) || ["fill in later", "implement later"].iter().any(|w| c.contains(w))).unwrap_or(false);
        let odd = line.split("new THREE.").skip(1).any(|r| r.starts_with(|c: char| c.is_ascii_lowercase()));
        if page.len() - from < 400 && (vague || web && (odd || points(line)) || circles(line)) {
            return Some(from);
        }
        from += line.len() + 1;
    }
    None
}

const BUILT: [&str; 97] = ["await", "async", "break", "case", "catch", "class", "const", "continue", "debugger", "default", "delete", "do", "else", "export", "extends", "false", "finally", "for", "function", "get", "if", "import", "in", "instanceof", "let", "new", "null", "of", "return", "set", "static", "super", "switch", "this", "throw", "true", "try", "typeof", "undefined", "var", "void", "while", "with", "yield", "arguments", "window", "document", "navigator", "location", "localStorage", "sessionStorage", "console", "performance", "Math", "JSON", "Object", "Array", "String", "Number", "Boolean", "Date", "RegExp", "Map", "Set", "WeakMap", "Promise", "Symbol", "Error", "Infinity", "NaN", "Image", "Audio", "URL", "Blob", "FileReader", "innerWidth", "innerHeight", "devicePixelRatio", "screen", "event", "self", "globalThis", "parseInt", "parseFloat", "isNaN", "fetch", "crypto", "history", "Uint8Array", "Int32Array", "Float32Array", "Uint16Array", "Uint32Array", "Float64Array", "THREE", "React", "Event"];

struct Mark<'a> {
    at: usize,
    word: &'a str,
    fun: bool,
    top: usize,
}

fn marks(code: &str) -> Vec<Mark<'_>> {
    let b = code.as_bytes();
    let (mut v, mut open, mut i, mut top): (Vec<Mark>, Vec<(u8, bool)>, usize, usize) = (Vec::new(), Vec::new(), 0, 0);
    let mut last = b';';
    let mut head = false;
    while i < b.len() {
        let c = b[i];
        match c {
            b'\n' => {
                if open.is_empty() && !matches!(b.get(i + 1), Some(b' ' | b'\t' | b'}' | b')' | b']' | b'\n')) {
                    top = i + 1;
                    head = false;
                }
            }
            b'/' if b.get(i + 1) == Some(&b'/') => {
                i += b[i..].iter().position(|c| *c == b'\n').unwrap_or(b.len() - i);
                continue;
            }
            b'/' if b.get(i + 1) == Some(&b'*') => {
                i += code[i + 2..].find("*/").map(|k| k + 4).unwrap_or(b.len() - i);
                continue;
            }
            b'/' if matches!(last, b'(' | b',' | b'=' | b':' | b'[' | b'!' | b'&' | b'|' | b'?' | b'{' | b';') => {
                i += 1;
                while i < b.len() && b[i] != b'\n' && b[i] != b'/' {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
            }
            b'\'' | b'"' | b'`' => {
                i += 1;
                while i < b.len() && b[i] != c && (c == b'`' || b[i] != b'\n') {
                    i += if b[i] == b'\\' { 2 } else { 1 };
                }
            }
            b'(' | b'[' | b'{' => {
                let line = &code[code[..i].rfind('\n').map(|k| k + 1).unwrap_or(0)..i];
                let made = c == b'{' && (line.trim_end().ends_with("=>") || line.contains("function") || line.contains("class ") || last == b')' && !["for", "if", "while", "switch", "catch", "else"].iter().any(|k| line.contains(&format!("{k} (")) || line.contains(&format!("{k}("))));
                open.push((c, made));
            }
            b')' | b']' | b'}' => {
                open.pop();
            }
            _ if c.is_ascii_alphabetic() || c == b'_' || c == b'$' => {
                let n = b[i..].iter().take_while(|c| c.is_ascii_alphanumeric() || **c == b'_' || **c == b'$').count();
                let word = &code[i..i + n];
                head |= word == "function" || word == "class";
                let arrow = code[i + n..].split('\n').next().unwrap_or("").contains("=>") || code[code[..i].rfind('\n').map(|k| k + 1).unwrap_or(0)..i].contains("=>");
                if last != b'.' {
                    v.push(Mark { at: i, word, fun: head || arrow || open.iter().any(|o| o.1), top });
                }
                last = b'a';
                i += n;
                continue;
            }
            _ if c.is_ascii_digit() => {
                let n = b[i..].iter().take_while(|c| c.is_ascii_alphanumeric() || **c == b'.').count();
                last = b'0';
                i += n;
                continue;
            }
            _ => {}
        }
        if !matches!(c, b' ' | b'\t' | b'\n' | b'\r') {
            last = c;
        }
        i += 1;
    }
    v
}

pub fn unmade(page: &str) -> Option<(usize, String)> {
    let (start, code) = code_of(page)?;
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let line = code[..end].rfind('\n')? + 1;
    let text = &code[line..end];
    if !text.contains('(') && !text.contains('=') || ["addEventListener", "setInterval", "setTimeout", "requestAnimationFrame", " on", "import "].iter().any(|k| text.contains(k)) {
        return None;
    }
    let all = marks(&code[..end]);
    let from = all.iter().position(|m| m.at >= line)?;
    all[from..].iter().find_map(|m| {
        let next = code[m.at + m.word.len()..end].trim_start().chars().next().unwrap_or(';');
        let before = code[line..m.at].trim_end();
        let fresh = ["const", "let", "var", "function", "class", "catch ("].iter().any(|k| before.ends_with(k)) || before.starts_with("const ") && !before.contains('=') || before.starts_with("let ") && !before.contains('=') || before.contains("for (const [") && !before.contains(" of ") || before.contains("(let ") && next == '=' || before.contains("(const ") && !before.contains(" of ") && !before.contains(" in ") || (before.starts_with("const ") || before.starts_with("let ") || before.starts_with("var ") || before.contains("(let ")) && next == '=';
        let first = !all[..from].iter().any(|o| o.word == m.word) && !all[from..].iter().any(|o| o.word == m.word && o.at < m.at);
        let bad = first && !m.fun && !fresh && m.word.len() > 1 && !BUILT.contains(&m.word) && !matches!(next, '(' | ':' | '=' | '}') && !before.ends_with('{');
        bad.then(|| (start + m.top, m.word.to_string()))
    })
}

pub fn keyed(page: &str) -> Option<(usize, String)> {
    let (start, code) = code_of(page)?;
    let from = code.rfind('\n')? + 1;
    let line = &code[from..];
    let (at, op) = [("=== ", "== "), ("!== ", "!= ")].iter().filter_map(|(k, r)| line.rfind(k).map(|i| (i, *r))).max()?;
    let rest = &line[at + 4..];
    let name: String = rest.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect();
    if name.is_empty() || rest.len() == name.len() || rest.len() > 40 || rest[name.len()..].starts_with(['.', '[', '(']) {
        return None;
    }
    let head = code[..from].rfind(&format!("(const {name} in ")).or_else(|| code[..from].rfind(&format!("(let {name} in ")))?;
    let body = &code[head..from];
    let depth = body.matches('{').count() as i32 - body.matches('}').count() as i32;
    let again = body[1..].contains(&format!("const {name} =")) || body[1..].contains(&format!("({name}"));
    (depth > 0 && !again && !line[..at].trim_end().ends_with(['"', '\''])).then(|| (start + from + at, format!("{op}{name}")))
}

pub fn cloned(page: &str) -> Option<usize> {
    let (start, code) = code_of(page)?;
    let end = code.rfind("\n}\n")? + 3;
    if code.len() - end > 60 {
        return None;
    }
    let from = code[..end].rfind("\nfunction ")? + 1;
    let body = |at: usize, to: usize| -> Option<Vec<&str>> {
        let inner = code[at..to].split_once('{')?.1;
        let rows: Vec<&str> = inner.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with("//")).collect();
        (rows.len() >= 3).then_some(rows)
    };
    let mine = body(from, end)?;
    let mut at = 0;
    while let Some(i) = code[at..from].find("\nfunction ").map(|i| at + i + 1) {
        let Some(to) = code[i..from].find("\n}\n").map(|k| i + k + 3) else { break };
        if body(i, to).map(|b| b == mine).unwrap_or(false) {
            return Some(start + from);
        }
        at = i;
    }
    None
}

pub fn relived(page: &str) -> Option<usize> {
    let (start, code) = code_of(page)?;
    let end = lastly(code)?;
    if code.len() - end > 66 {
        return None;
    }
    let rows: Vec<&str> = code[..end].rsplit('\n').take(40).collect();
    let base = code.lines().find(|l| ["const ", "let ", "function "].iter().any(|k| l.trim_start().starts_with(k))).map(|l| l.len() - l.trim_start().len())?;
    let pad = |l: &str| l.len() - l.trim_start().len();
    let last = rows.first()?;
    if pad(last) != base || last.trim().is_empty() || last.trim().starts_with("//") {
        return None;
    }
    let n = rows.iter().position(|l| pad(l) == base && !l.trim().is_empty() && !l.trim().starts_with(['}', ')', ']']))?;
    let size: usize = rows[..=n].iter().map(|l| l.len() + 1).sum::<usize>() - 1;
    let from = end - size;
    let text = &code[from..end];
    if text.len() < 60 || text.contains("====") || text.contains("----") || text.trim_start().starts_with("for (") {
        return None;
    }
    let whole = format!("\n{text}\n");
    code[..from].contains(&whole).then_some(start + from)
}

pub fn remade(page: &str) -> Option<usize> {
    let (start, code) = code_of(page)?;
    let mut low = code.len().saturating_sub(90);
    while !code.is_char_boundary(low) {
        low += 1;
    }
    let named = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let mut from = low + code[low..].find('\n')? + 1;
    let base = code.lines().find(|l| ["const ", "let ", "function "].iter().any(|k| l.trim_start().starts_with(k))).map(|l| l.len() - l.trim_start().len())?;
    for line in code[from..].split('\n') {
        let pad = line.len() - line.trim_start().len();
        if pad == base {
            for k in ["const ", "let ", "class ", "function "] {
                let Some(rest) = line.trim_start().strip_prefix(k) else { continue };
                let n = rest.find(|c: char| !named(c)).unwrap_or(rest.len());
                if n < 2 || n == rest.len() {
                    continue;
                }
                let name = &rest[..n];
                let sep = " ".repeat(base);
                if ["const ", "let ", "class ", "function "].iter().any(|d| code[..from].match_indices(&format!("\n{sep}{d}{name}")).any(|(i, m)| !code[i + m.len()..].starts_with(named))) {
                    return Some(start + from);
                }
            }
        }
        from += line.len() + 1;
    }
    None
}

pub fn twin(page: &str) -> Option<usize> {
    let (start, code) = code_of(page)?;
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let line = code[..end].rfind('\n')? + 1;
    let above = code[..line - 1].rfind('\n')? + 1;
    let second = code[line..end].trim();
    let first = code[above..line - 1].trim();
    let other = second.strip_prefix("else ")?;
    if other.starts_with("if ") || !first.contains("if (") || !first.ends_with(other) || other.len() < 6 || !other.contains(|c: char| c.is_ascii_digit()) {
        return None;
    }
    let from = line + code[line..end].find(other)?;
    let digit = code[from..end].char_indices().find(|(i, c)| c.is_ascii_digit() && code[..from + i].ends_with([' ', '(', ',']))?.0;
    Some(start + from + digit)
}

pub fn unclosed(page: &str) -> Option<usize> {
    let (start, code) = code_of(page)?;
    let from = code.rfind('\n')? + 1;
    let line = &code[from..];
    let at = line.match_indices(" = ").map(|m| m.0).last()?;
    if line.len() - at > 40 {
        return None;
    }
    let b = line.as_bytes();
    let (mut round, mut i) = (0i32, at);
    while i > 0 {
        i -= 1;
        match b[i] {
            b')' => round += 1,
            b'(' if round == 0 => return None,
            b'(' => round -= 1,
            b']' | b';' | b'{' | b'}' | b'"' | b'\'' | b'`' => return None,
            b'[' if round == 0 => {
                let index = i > 0 && (b[i - 1].is_ascii_alphanumeric() || matches!(b[i - 1], b'_' | b')' | b']'));
                return index.then_some(start + from + at);
            }
            _ => {}
        }
    }
    None
}

fn points(line: &str) -> bool {
    let line = line.split("//").next().unwrap_or("");
    if line.contains(['"', '\'', '`']) {
        return false;
    }
    line.split(|c: char| !c.is_ascii_digit() && c != '.').any(|n| n.split('.').filter(|p| !p.is_empty()).count() >= 3)
}

fn circles(line: &str) -> bool {
    let flat: Vec<u8> = {
        let mut v: Vec<u8> = Vec::with_capacity(line.len());
        for c in line.bytes() {
            if c.is_ascii_digit() {
                if v.last() != Some(&b'#') {
                    v.push(b'#');
                }
            } else {
                v.push(c);
            }
        }
        v
    };
    let counts = flat.len() > 80 && (12..=60).any(|p| {
        flat.len() >= 5 * p && {
            let t = &flat[flat.len() - 5 * p..];
            (0..4 * p).all(|i| t[i] == t[i + p]) && t[..p].windows(3).any(|w| w == b" = ")
        }
    });
    if counts {
        return true;
    }
    let b = line.as_bytes();
    (6..=24).any(|p| {
        (0..b.len().saturating_sub(3 * p - 1)).any(|i| {
            let u = &b[i..i + p];
            u == &b[i + p..i + 2 * p] && u == &b[i + 2 * p..i + 3 * p] && u.iter().any(|c| matches!(c, b'+' | b'-' | b'*' | b'/' | b'%')) && u.iter().any(u8::is_ascii_alphanumeric) && !u.iter().any(|c| matches!(c, b',' | b'\'' | b'"' | b'`' | b'='))
        })
    })
}

pub fn recast(text: &str) -> Option<usize> {
    let end = text.rfind('{')? + 1;
    if text.len() - end > 40 || !restyled(&text[..end]) {
        return None;
    }
    let from = text[..end - 1].rfind(['}', '>', ';', '/']).map(|i| i + 1).unwrap_or(0);
    Some(from + (text[from..].len() - text[from..].trim_start().len()))
}

pub fn restyled(text: &str) -> bool {
    let tail = text.trim_end();
    if !tail.ends_with('{') {
        return false;
    }
    let css = tail.rfind("<style").and_then(|i| tail[i..].split_once('>')).map(|x| x.1).unwrap_or(tail);
    if css.contains("</style") || tail.contains("<script") && tail.rfind("<script") > tail.rfind("<style") {
        return false;
    }
    let (mut deep, mut from, mut heads) = (0i32, 0usize, Vec::new());
    for (i, c) in css.char_indices() {
        match c {
            '{' => {
                if deep == 0 {
                    heads.push(css[from..i].rsplit("*/").next().unwrap_or("").trim());
                }
                deep += 1;
            }
            '}' => {
                deep = (deep - 1).max(0);
                from = i + 1;
            }
            ';' if deep == 0 => from = i + 1,
            _ => {}
        }
    }
    let last = heads.pop().unwrap_or("");
    let chained = last.split([',', ' ', '>', '+', '~']).any(|s| s.matches("::").count() >= 2);
    let stem = last.split("::").next().unwrap_or(last);
    let many = last.contains("::") && heads.iter().filter(|h| h.contains("::") && h.split("::").next() == Some(stem)).count() >= 3;
    let flat = |h: &str| h.chars().map(|c| if c.is_ascii_digit() { '#' } else { c }).collect::<String>().replace("##", "#");
    let steps = last.contains(|c: char| c.is_ascii_digit()) && !last.starts_with(|c: char| c.is_ascii_digit()) && heads.iter().filter(|h| flat(h) == flat(last)).count() >= 6;
    deep == 1 && !last.is_empty() && !last.starts_with('@') && (heads.contains(&last) || chained || many || steps)
}

pub fn ladder(code: &str) -> Option<usize> {
    let end = code.rfind('\n')?;
    if twice(&code[..end]) {
        return Some(1);
    }
    let rows: Vec<(String, Vec<i64>)> = code[..end].rsplit('\n').take(ENDLESS + 8).map(rung).collect();
    let now = code[end..].trim();
    (1..=RUNGS.len()).find_map(|p| {
        let step = |i: usize| rows[i].1.iter().zip(&rows[i + p].1).map(|(a, b)| a.wrapping_sub(*b)).collect::<Vec<i64>>();
        let same = (0..rows.len().saturating_sub(p)).take_while(|i| rows[*i].0 == rows[i + p].0).count();
        let idle = p == 1 && same > 0 && ["const ", "let ", "var "].iter().any(|k| rows[0].0.starts_with(k)) && step(0).len() > 1 && step(0)[1..].iter().all(|d| *d == 0);
        let least = if idle { 5 } else { p * RUNGS[p - 1] };
        if same + p < least || !(0..p).any(|i| step(i).iter().any(|d| *d != 0)) {
            return None;
        }
        let even = (0..same - p).take_while(|i| step(*i) == step(i + p)).count();
        let run = even + 2 * p;
        if run >= least {
            return Some(run - 2 * p);
        }
        let more = !now.is_empty() && code[..end].rsplit('\n').nth(p - 1).map(|l| l.trim().starts_with(now)).unwrap_or(false);
        (same + p >= ENDLESS && more).then_some(0)
    })
}

pub fn script(text: &str) -> &str {
    match text.rfind("<script") {
        Some(i) => match text[i..].split_once('>') {
            Some((_, code)) if !code.contains("</script") => code,
            _ => "",
        },
        None => text,
    }
}

pub fn around(file: &str, old: &str) -> String {
    let text = file.replace("\r\n", "\n");
    let old = old.replace("\r\n", "\n");
    let left = if old.is_empty() { text } else { text.replacen(&old, "", 1) };
    let code = match left.rfind("<script").and_then(|i| left[i..].split_once('>')) {
        Some((_, c)) => c.split("</script").next().unwrap_or("").to_string(),
        None => left,
    };
    format!("{}\n", code.trim_end())
}

pub fn declared(code: &str) -> Option<&'static str> {
    if code.contains("#[cfg") {
        return None;
    }
    let at = code.rfind('\n')? + 1;
    let line = &code[at..];
    let pad = line.len() - line.trim_start().len();
    let base = code.lines().find(|l| !l.trim().is_empty()).map(|l| l.len() - l.trim_start().len())?;
    let body = &line[pad..];
    let word = DECLARES.iter().find(|k| pad == base && body.strip_prefix(**k).map(|r| r.starts_with(' ')).unwrap_or(false))?;
    let rest = &body[word.len() + 1..];
    let named = |c: char| c.is_alphanumeric() || c == '_' || c == '$';
    let n = rest.find(|c: char| !named(c)).filter(|n| *n > 0 && rest.len() - n < 40)?;
    let known = DECLARES.iter().any(|k| {
        let want = format!("\n{}{k} {}", &line[..pad], &rest[..n]);
        code[..at].match_indices(&want).any(|(i, _)| !code[i + want.len()..].starts_with(named))
    });
    let beside = code[..at].lines().filter(|x| x.len() - x.trim_start().len() == pad && DECLARES.iter().any(|k| x.trim_start().starts_with(k))).any(|x| x.contains(&format!(", {} =", &rest[..n])));
    let known = known || beside;
    let root = rest[..n].trim_end_matches(|c: char| c.is_ascii_digit());
    let row = root.len() < n && !root.is_empty() && {
        let mut made = std::collections::HashSet::new();
        for k in DECLARES {
            let want = format!("\n{}{k} {root}", &line[..pad]);
            for (i, _) in code[..at].match_indices(&want) {
                let tail = &code[i + want.len()..];
                let end = tail.find(|c: char| !named(c)).unwrap_or(tail.len());
                if tail[..end].chars().all(|c| c.is_ascii_digit()) {
                    made.insert(tail[..end].to_string());
                }
            }
        }
        made.contains("") && made.len() >= 2
    };
    (known || row).then_some(*word)
}

const SPANS: [(usize, f32); 2] = [(70, 0.85), (120, 0.75)];
const BLOCK: usize = 700;

const FILED: [(usize, f32); 2] = [(100, 0.85), (160, 0.78)];

pub fn retold(s: &str, least: usize) -> Option<usize> {
    let at = window(s, least, &SPANS)?;
    let block = s[..at].rfind("\n\n").map(|p| p + 2).unwrap_or(0);
    Some(if block > least && at - block < BLOCK { block } else { at })
}

pub fn trimmed(s: &str) -> Option<usize> {
    let line = s.trim_end().rsplit('\n').next().unwrap_or("");
    if line.chars().count() < 80 || line.starts_with(|c: char| matches!(c, '-' | '*' | '|' | '#' | '>') || c.is_ascii_digit()) {
        return None;
    }
    let at = window(s, 0, &FILED)?;
    let cut = s[at..].find("\n\n").map(|p| at + p).unwrap_or(at);
    let mut kept = s[..cut].trim_end();
    while let Some((head, last)) = kept.rsplit_once('\n').filter(|x| x.1.trim().is_empty() || x.1.starts_with('#')) {
        let _ = last;
        kept = head.trim_end();
    }
    (kept.split_whitespace().count() >= 60).then_some(kept.len())
}

fn window(s: &str, least: usize, spans: &[(usize, f32)]) -> Option<usize> {
    let list: Vec<(usize, Vec<String>)> = lines(s)
        .into_iter()
        .map(|(at, line)| {
            let mut w = stems(line);
            w.sort_unstable();
            w.dedup();
            (at, w)
        })
        .filter(|l| !l.1.is_empty())
        .collect();
    spans.iter().find_map(|(span, share)| {
        let (mut i, mut n) = (list.len(), 0);
        while i > 0 && n < *span {
            i -= 1;
            n += list[i].1.len();
        }
        let before: std::collections::HashSet<&String> = list[..i].iter().flat_map(|l| &l.1).collect();
        if n < *span || before.len() < *span || list[i].0 < least {
            return None;
        }
        let known = list[i..].iter().flat_map(|l| &l.1).filter(|w| before.contains(w)).count();
        (known as f32 >= share * n as f32).then(|| list[i].0)
    })
}

fn roots(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| w.chars().count() >= 4 || w.chars().any(|c| c.is_ascii_digit())).map(|w| w.to_lowercase().chars().take(6).collect()).collect()
}

fn plain(raw: &str) -> bool {
    raw.matches("```").count() % 2 == 0
}

pub fn retread(raw: &str) -> Option<(usize, bool)> {
    if !plain(raw) {
        return None;
    }
    let start = raw.rfind("```").map(|i| i + 3).unwrap_or(0);
    let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut list: Vec<(usize, bool, usize, usize)> = Vec::new();
    let mut add = |from: usize, to: usize, end: (usize, bool)| {
        let clause = &raw[from..to];
        let s = roots(clause);
        let count = clause.split_whitespace().filter(|w| w.contains(char::is_alphanumeric)).count();
        let fresh = s.iter().filter(|w| !seen.contains(*w)).collect::<std::collections::HashSet<_>>().len();
        seen.extend(s);
        if from < start || clause.trim_start().starts_with(['#', '|', '>']) {
            list.clear();
        } else if count > 0 {
            list.push((end.0, end.1, count, fresh));
        }
    };
    let (mut before, mut from) = ((0usize, false), 0);
    let mut it = raw.char_indices().peekable();
    while let Some((i, c)) = it.next() {
        let next = it.peek().map(|n| n.1).unwrap_or(' ');
        let ends = match c {
            '\n' | ';' | '\u{2014}' => true,
            '.' | '!' | '?' => next.is_whitespace() || next == '*',
            _ => false,
        };
        if ends {
            let to = i + c.len_utf8();
            add(from, to, before);
            before = if matches!(c, '.' | '!' | '?' | '\n') { (to, false) } else { (i, true) };
            from = to;
        }
    }
    let (mut words, mut fresh, mut parts, mut found) = (0, 0, 0, None);
    for c in list.iter().rev() {
        words += c.2;
        fresh += c.3;
        parts += 1;
        if fresh > 1 + words / 18 {
            break;
        }
        if parts >= 2 && words >= 28 && c.3 == 0 && fresh * 18 <= words {
            found = Some((c.0, c.1));
        }
    }
    found.filter(|r| raw[start..r.0.max(start)].split_whitespace().count() >= 30)
}

pub fn goal(ask: &str) -> usize {
    let low = ask.to_lowercase();
    let units = ["word", "words", "wörter", "worte", "wörtern", "worten", "palabras", "mots", "parole", "palavras", "woorden", "riječi", "reči", "słów", "слов", "kelime", "ord"];
    let caps = ["max", "maximum", "max.", "under", "below", "up to", "less than", "fewer than", "more than", "at most", "within", "höchstens", "maximal", "unter", "bis zu", "weniger als", "first", "last", "top"];
    let number = |s: &str| -> Option<(usize, usize)> {
        let len = s.char_indices().take_while(|(i, c)| c.is_ascii_digit() || matches!(c, ',' | '.') && s[i + 1..].starts_with(|c: char| c.is_ascii_digit())).map(|x| x.0 + 1).last()?;
        Some((s[..len].replace([',', '.'], "").parse().ok()?, len))
    };
    let mut at = 0;
    while let Some(i) = low[at..].find(|c: char| c.is_ascii_digit()).map(|i| at + i) {
        let Some((n, len)) = number(&low[i..]) else { return 0 };
        at = i + len;
        let mut rest = low[at..].trim_start_matches([' ', '-', '–', '+']);
        for k in ["to ", "or ", "bis "] {
            rest = rest.strip_prefix(k).unwrap_or(rest);
        }
        if let Some((_, l)) = number(rest) {
            rest = rest[l..].trim_start_matches([' ', '-', '+']);
        }
        let unit: String = rest.chars().take_while(|c| c.is_alphabetic()).collect();
        if !units.contains(&unit.as_str()) || !(60..=20000).contains(&n) {
            continue;
        }
        let before = low[..i].trim_end();
        let more = before.ends_with("more than") && !before.ends_with("no more than") && !before.ends_with("not more than");
        let after = rest[unit.len()..].trim_start();
        let cap = !more && caps.iter().any(|c| before.ends_with(c)) || ["max", "or less", "or fewer", "limit", "or under", "at most"].iter().any(|c| after.starts_with(c));
        return if cap { 0 } else { n };
    }
    0
}

pub fn openings(raw: &str) -> Vec<String> {
    let mut list: Vec<String> = Vec::new();
    for p in raw.split("\n\n") {
        let word: String = p.trim_start().chars().skip_while(|c| !c.is_alphanumeric()).take_while(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect();
        if !word.is_empty() && !list.contains(&word) {
            list.push(word);
        }
    }
    list
}

pub fn rowed(raw: &str) -> Option<usize> {
    if !plain(raw) {
        return None;
    }
    let end = raw.rfind('\n')?;
    if raw.len() - end > 60 {
        return None;
    }
    let from = raw[..end].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let cell = |l: &str| -> Option<Vec<String>> {
        let l = l.trim();
        let item = l.strip_prefix("- ").or_else(|| l.strip_prefix("* ")).or_else(|| l.split_once(". ").filter(|x| !x.0.is_empty() && x.0.chars().all(|c| c.is_ascii_digit())).map(|x| x.1));
        if let Some(text) = item {
            let r = roots(text);
            return (r.len() >= 2).then_some(r);
        }
        if !l.starts_with('|') || l.matches('|').count() < 3 || l.chars().all(|c| matches!(c, '|' | '-' | ':' | ' ')) {
            return None;
        }
        let name = l.trim_start_matches('|').split('|').next()?;
        Some(name.split(|c: char| !c.is_alphanumeric()).filter(|w| w.len() > 1).map(|w| w.to_lowercase()).collect())
    };
    let mine = cell(&raw[from..end])?;
    if mine.is_empty() {
        return None;
    }
    let table = raw[from..end].trim().starts_with('|');
    let rows: Vec<&str> = raw[..from].lines().rev().take_while(|l| !table || l.trim().starts_with('|')).take(if table { 400 } else { 24 }).collect();
    if !table {
        let set: std::collections::HashSet<&String> = mine.iter().collect();
        let same = rows.iter().filter_map(|l| cell(l)).any(|o| {
            let other: std::collections::HashSet<&String> = o.iter().collect();
            set.intersection(&other).count() * 10 >= 9 * set.len().max(other.len())
        });
        return same.then_some(from);
    }
    let body = |l: &str| -> std::collections::HashSet<String> { l.trim().trim_start_matches('|').split_once('|').map(|x| roots(x.1).into_iter().collect()).unwrap_or_default() };
    let own = body(&raw[from..end]);
    if own.len() >= 5 && rows.len() >= 10 && rows.iter().map(|l| body(l)).any(|o| own.intersection(&o).count() * 4 >= 3 * own.len()) {
        return Some(from);
    }
    let twice = rows.len() >= 6 && rows.iter().filter_map(|l| cell(l)).any(|o| {
        let both = mine.iter().filter(|w| o.contains(w)).count();
        !o.is_empty() && both * 3 >= 2 * mine.len().max(o.len())
    });
    twice.then_some(from)
}

pub fn redrawn(raw: &str) -> Option<usize> {
    let marks: Vec<usize> = raw.match_indices("```").map(|m| m.0).collect();
    if marks.len() < 6 || marks.len() % 2 == 1 || raw.len() - marks[marks.len() - 1] > 40 {
        return None;
    }
    let shape = |i: usize| -> std::collections::HashSet<String> {
        raw[marks[2 * i]..marks[2 * i + 1]].lines().skip(1).map(|l| {
            let mut o = String::new();
            for c in l.trim().chars() {
                if o.chars().next_back() != Some(c) {
                    o.push(c);
                }
            }
            o
        }).filter(|l| !l.is_empty()).collect()
    };
    let n = marks.len() / 2;
    let mine = shape(n - 1);
    let alike = |o: &std::collections::HashSet<String>| {
        let both = mine.intersection(o).count();
        mine.len() >= 3 && both * 10 >= 6 * mine.len().max(o.len())
    };
    (0..n - 1).any(|i| alike(&shape(i))).then(|| marks[2 * n - 3] + 3)
}

pub fn loose(raw: &str) -> Option<usize> {
    if !plain(raw) {
        return None;
    }
    let mut low = raw.len().saturating_sub(90);
    while !raw.is_char_boundary(low) {
        low += 1;
    }
    let names = ["shell", "read", "write", "edit", "find", "browser", "tool", "tool_call", "tool_calls", "tool_name", "invoke", "function_calls", "function", "parameter", "command", "run_shell_command", "read_file", "write_file", "edit_file"];
    raw[low..].match_indices('<').map(|m| low + m.0).find(|i| {
        let line = raw[..*i].rsplit('\n').next().unwrap_or("").trim();
        let name = &raw[i + 1..];
        line.is_empty() && names.iter().any(|n| name.strip_prefix(n).map(|r| r.starts_with(['>', ' ', '='])).unwrap_or(false))
    })
}

pub fn commaless(code: &str) -> Option<usize> {
    let from = code.rfind('\n')? + 1;
    let end = from - 1;
    let above = code[..end].rfind('\n')? + 1;
    let (first, second) = (&code[above..end], &code[from..]);
    let key = |l: &str| -> bool {
        let l = l.trim_start();
        let Some(q) = l.chars().next().filter(|c| matches!(c, '"' | '\'')) else { return false };
        l[1..].split_once(q).map(|x| x.1.trim_start().starts_with(':') && x.1.trim().len() > 1).unwrap_or(false)
    };
    let pad = |l: &str| l.len() - l.trim_start().len();
    let last = first.trim_end().chars().next_back()?;
    let open = matches!(last, ',' | '{' | '[' | '(' | ':' | '+' | '\\' | '|' | '&' | '?' | '=' | '#');
    (key(first) && key(second) && pad(first) == pad(second) && !open && !first.contains(" # ") && !first.contains("//")).then(|| above + first.trim_end().len())
}

pub fn kin(code: &str) -> Option<usize> {
    let end = lastly(code)?;
    if code.len() - end > 66 {
        return None;
    }
    let head = |l: &str| -> Option<String> {
        let l = l.trim_start();
        let k = ["def ", "async def ", "function ", "fn ", "pub fn ", "func ", "fun ", "sub ", "void ", "int ", "public ", "private ", "static ", "const ", "let ", "class "].iter().find(|k| l.starts_with(**k))?;
        let body = &l[k.len()..];
        let name = body.split(['(', ' ', '=', ':', '{', '<']).filter(|w| !w.is_empty() && !["static", "void", "int", "async", "function", "final", "String", "def", "fn"].contains(w)).next()?;
        (l.contains('(') || l.contains('{')).then(|| name.to_string())
    };
    let mut blocks: Vec<(usize, String, String)> = Vec::new();
    let mut at = 0;
    for line in code[..end].split('\n') {
        let deep = line.len() - line.trim_start().len();
        let top = head(line).filter(|_| deep <= 4 && line.trim_end().ends_with(['{', ':', ')', '>']));
        if let Some(name) = top {
            blocks.push((at, name, String::new()));
        } else if let Some(b) = blocks.last_mut() {
            let mut quote = None;
            let mut o = String::new();
            for c in line.trim().chars() {
                match quote {
                    Some(q) if c == q => {
                        quote = None;
                        o.push('S');
                    }
                    Some(_) => {}
                    None if matches!(c, '"' | '\'' | '`') => quote = Some(c),
                    None if c.is_ascii_digit() => {
                        if !o.ends_with('0') {
                            o.push('0');
                        }
                    }
                    None => o.push(c),
                }
            }
            if !o.is_empty() {
                b.2.push_str(&o);
                b.2.push('\n');
            }
        }
        at += line.len() + 1;
    }
    if let Some(b) = blocks.last().filter(|b| code.len() - b.0 < 200) {
        let line = code[b.0..].lines().next().unwrap_or("");
        let whole = format!("\n{line}\n");
        if line.len() >= 10 && !line.starts_with([' ', '\t']) && line.contains('(') && code[..b.0].contains(&whole) {
            return Some(b.0);
        }
    }
    let n = blocks.len();
    if let Some(b) = blocks.last().filter(|b| b.1.len() > 48 && code.len() - b.0 < 400) {
        return Some(b.0);
    }
    if n < 5 {
        return None;
    }
    let done = &blocks[n - 5..n - 1];
    let same = done.iter().all(|b| b.2 == done[0].2) && done[0].2.lines().count() >= 2;
    let lead = |a: &str, b: &str| a.chars().zip(b.chars()).take_while(|(x, y)| x == y).count();
    let named = done.windows(2).all(|w| lead(&w[0].1, &w[1].1) >= 10) && lead(&done[3].1, &blocks[n - 1].1) >= 10;
    (same && named).then(|| blocks[n - 1].0)
}

fn bare(w: &str) -> String {
    w.trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase()
}

pub fn repeats(line: &str, piece: &str) -> bool {
    if !piece.contains(char::is_alphanumeric) || !(piece.starts_with([' ', '*', '"', '(', '\u{201c}']) || line.ends_with([' ', '*', '"', '(', '\u{201c}'])) {
        return false;
    }
    let text = format!("{line}{piece}");
    let words: Vec<&str> = text.split_whitespace().filter(|w| w.contains(char::is_alphanumeric)).collect();
    let n = words.len();
    if n < 8 {
        return false;
    }
    let last = bare(words[n - 1]);
    let run = [bare(words[n - 4]), bare(words[n - 3]), bare(words[n - 2])];
    (n.saturating_sub(29)..n - 4).any(|i| {
        if i + 3 >= n - 4 + 3 || (0..3).any(|k| bare(words[i + k]) != run[k]) || !bare(words[i + 3]).starts_with(&last) {
            return false;
        }
        let heavy: Vec<&str> = (0..4).map(|k| words[i + k].trim_matches(|c: char| !c.is_alphanumeric())).filter(|w| w.chars().count() >= 4).collect();
        heavy.len() >= 2 && heavy.iter().any(|w| w.starts_with(char::is_lowercase)) && words[n - 1].trim_start_matches(|c: char| !c.is_alphanumeric()).starts_with(char::is_lowercase)
    })
}

pub fn chained(raw: &str) -> Option<usize> {
    if !plain(raw) {
        return None;
    }
    let from = raw.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = &raw[from..];
    if line.matches('`').count() % 2 == 1 {
        return None;
    }
    let mut items: Vec<(usize, String)> = Vec::new();
    let (mut at, mut mark) = (0, 0);
    let marks: Vec<(usize, char)> = line.char_indices().collect();
    for (k, (i, c)) in marks.iter().enumerate() {
        let before = if k > 0 { marks[k - 1].1 } else { ' ' };
        let next = marks.get(k + 1).map(|x| x.1).unwrap_or(' ');
        let cut = match c {
            ';' | '\u{2014}' | '~' | '|' => true,
            ',' => !next.is_ascii_digit(),
            '/' => [before, next].iter().any(|x| matches!(x, ' ' | '"' | '*' | '\u{201c}' | '\u{201d}')),
            '.' | '!' | '?' => next.is_whitespace() && before.is_alphabetic() && !line[..*i].ends_with("e.g") && !line[..*i].ends_with("i.e"),
            _ => false,
        };
        if !cut {
            continue;
        }
        let text = &line[at..*i];
        let words: Vec<String> = text.split_whitespace().map(bare).filter(|w| !w.is_empty() && !matches!(w.as_str(), "the" | "a" | "an" | "or" | "and" | "e.g" | "i.e" | "old")).collect();
        let key = words.join(" ");
        if words.len() > 5 || text.contains('`') || text.contains("://") {
            items.clear();
        } else if !key.is_empty() {
            let sum: String = words[0].chars().take_while(|c| c.is_ascii_digit() || matches!(c, ',' | '.')).collect();
            let sum = if sum.len() >= 3 { format!("#{sum}") } else { String::new() };
            let same = items.iter().filter(|x| x.1 == key).count();
            let sums: Vec<usize> = items.iter().rev().take(4).filter(|x| !sum.is_empty() && x.1.starts_with(&sum[1..]) && sum.len() > 1).map(|x| x.0).collect();
            if key.chars().filter(|c| c.is_alphabetic()).count() >= 4 && same >= 1 && items.len() >= 3 {
                return Some(from + mark);
            }
            if sums.len() >= 2 {
                return Some(from + sums[sums.len() - 2]);
            }
            items.push((mark, key));
        }
        (at, mark) = (i + c.len_utf8(), *i);
        if matches!(c, '|' | '.' | '!' | '?') {
            items.clear();
        }
    }
    None
}

const CURLY: [&str; 24] = ["rust", "rs", "go", "golang", "java", "c", "cpp", "c++", "csharp", "cs", "javascript", "js", "typescript", "ts", "jsx", "tsx", "kotlin", "swift", "dart", "scala", "css", "scss", "json", "node"];

pub fn sums(code: &str, tag: &str) -> (i32, i32) {
    let web = ["javascript", "js", "typescript", "ts", "jsx", "tsx", "node"].contains(&tag);
    let soft = web || tag == "dart" || tag == "css" || tag == "scss";
    let s: Vec<char> = code.chars().collect();
    let (mut curly, mut round, mut i, mut sign) = (0, 0, 0, '\n');
    let skip = |mut k: usize, end: char, rows: bool| {
        while k < s.len() && s[k] != end && (rows || s[k] != '\n') {
            k += if s[k] == '\\' { 2 } else { 1 };
        }
        k
    };
    while i < s.len() {
        let (c, next) = (s[i], s.get(i + 1).copied().unwrap_or(' '));
        match c {
            '/' if next == '/' && tag != "css" => i = skip(i, '\n', false),
            '/' if next == '*' => {
                while i + 1 < s.len() && !(s[i] == '*' && s[i + 1] == '/') {
                    i += 1;
                }
                i += 1;
            }
            '/' if web && matches!(sign, '(' | '=' | ',' | ':' | '[' | '!' | '&' | '|' | '?' | '{' | '}' | ';' | '\n') => i = skip(i + 1, '/', false),
            '"' => i = skip(i + 1, '"', false),
            '`' if web || tag.starts_with("go") => i = skip(i + 1, '`', true),
            '\'' if soft => i = skip(i + 1, '\'', false),
            '\'' if next == '\\' => i = skip(i + 1, '\'', false),
            '\'' if s.get(i + 2) == Some(&'\'') => i += 2,
            '{' => curly += 1,
            '}' => curly -= 1,
            '(' => round += 1,
            ')' => round -= 1,
            _ => {}
        }
        if !c.is_whitespace() || c == '\n' {
            sign = c;
        }
        i += 1;
    }
    (curly, round)
}

pub fn cutoff(raw: &str) -> Option<(usize, String)> {
    let shut = raw.rfind("```")?;
    if raw.len() - shut > 44 || raw.matches("```").count() % 2 == 1 {
        return None;
    }
    let open = raw[..shut].rfind("```")? + 3;
    let (tag, code) = raw[open..shut].split_once('\n')?;
    let tag = tag.trim().to_lowercase();
    let code = code.trim_end();
    let last = code.rsplit('\n').next()?;
    if !CURLY.contains(&tag.as_str()) || code.contains("...\n") || code.contains('\u{2026}') || code.lines().filter(|l| !l.trim().is_empty()).count() < 3 {
        return None;
    }
    let at = open + raw[open..shut].trim_end().len();
    let pad: String = last.chars().take_while(|c| c.is_whitespace()).collect();
    let step = if code.contains("\n\t") { "\t" } else { "    " };
    let head = ["fn ", "pub fn ", "async fn ", "func ", "function ", "async function ", "fun ", "class ", "impl "].iter().any(|k| last.trim_start().starts_with(k));
    let (curly, _) = sums(code, &tag);
    if head && !last.contains('{') && last.ends_with([')', '>']) {
        return Some((at, format!(" {{\n{pad}{step}")));
    }
    if curly <= 0 {
        return None;
    }
    if curly == 1 && last.ends_with('}') && !pad.is_empty() {
        return Some((at, "\n}\n".to_string()));
    }
    Some((at, if last.ends_with('{') { format!("\n{pad}{step}") } else { format!("\n{pad}") }))
}

pub fn short(code: &str) -> Option<(usize, String)> {
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let from = code[..end].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = code[from..end].trim_end();
    let word = line.trim_start();
    if !line.ends_with(';') || word.starts_with("for") || word.starts_with(['/', '#', '*', '-']) || line.contains("//") || line.contains('`') || line.matches('"').count() % 2 == 1 {
        return None;
    }
    let (curly, round) = sums(line, "rust");
    let quoted = line.matches('\'').count();
    (curly == 0 && (1..=2).contains(&round) && quoted % 2 == 0).then(|| (from + line.len() - 1, ")".repeat(round as usize)))
}

fn note(l: &str) -> Option<String> {
    let l = l.trim();
    let t = ["//", "# ", "-- ", "% "].iter().find_map(|k| l.strip_prefix(*k))?;
    let t: String = t.chars().filter(|c| c.is_alphanumeric()).flat_map(char::to_lowercase).collect();
    (t.len() >= 4).then_some(t)
}

fn latest(code: &str) -> Option<(usize, &str)> {
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let from = code[..end].rfind('\n')? + 1;
    Some((from, code[from..end].trim_end()))
}

pub fn idle(code: &str) -> Option<usize> {
    let (from, line) = latest(code)?;
    let mine = note(line)?;
    code[..from - 1].rsplit('\n').take(12).take_while(|l| l.trim().is_empty() || note(l).is_some()).any(|l| note(l).as_ref() == Some(&mine)).then_some(from)
}

const LAZY: [&str; 27] = ["for simplicity", "let's define", "we'll use", "but the above", "note: the above", "the above list", "placeholder for", "placeholder implementation", "placeholder logic", "todo: implement", "implement this", "implement me", "implementation goes", "implementation left", "logic goes here", "logic here", "code goes here", "add your", "kept simple", "intentionally minimal", "intentionally left", "omitted for brevity", "for brevity", "left as an exercise", "see corrected", "the above line is", "fill in"];

pub fn lazy(code: &str) -> Option<usize> {
    let (from, line) = latest(code)?;
    let line = line.trim_start();
    let mark = ["//", "# ", "-- ", "/*"].iter().find(|k| line.starts_with(**k))?;
    let t = line[mark.len()..].trim_matches(|c: char| !c.is_alphanumeric()).to_lowercase();
    (t == "placeholder" || t.len() < 90 && LAZY.iter().any(|k| t.starts_with(k))).then_some(from)
}

pub fn fetched(code: &str) -> Option<usize> {
    let (from, line) = latest(code)?;
    let kind = ["use ", "import ", "from ", "#include", "using "].iter().any(|k| line.starts_with(k));
    (kind && line.len() > 7 && code[..from - 1].split('\n').any(|l| l.trim_end() == line)).then_some(from)
}

const ALOUD: [&str; 56] = ["let me review", "let me go through", "let me look back", "let me look at the conversation", "i need to produce", "i need to write", "i need to ensure", "i need to expand", "i need to reach", "i need to draft", "i need to count", "need to ensure", "need to write", "we need to produce", "we need to write", "let's draft", "let me draft", "let me write this", "let me count", "must include", "word count", "target word", "hmm", "hm,", "hm.", "wait,", "wait.", "wait \u{2014}", "wait\u{2014}", "wait \u{2013}", "wait -", "wait:", "wait, ", "oh wait", "no, wait", "no wait", "but wait", "hold on", "let me think", "let me recall", "let me see", "let me reconsider", "let me re-", "let me double", "let me check", "let me verify", "let me parse", "actually, no", "actually no", "actually, wait", "actually, let me", "on second thought", "scratch that", "okay, so the user", "i need to think", "thinking about it"];
const QUERY: [&str; 34] = ["is", "are", "was", "were", "do", "does", "did", "can", "could", "should", "would", "will", "has", "have", "had", "may", "might", "must", "what", "why", "who", "whom", "whose", "how", "when", "where", "which", "isn't", "aren't", "don't", "doesn't", "can't", "need", "ever"];

pub fn guesses(raw: &str, tools: bool) -> Option<usize> {
    if raw.matches("```").count() % 2 == 1 {
        return None;
    }
    let from = sentence(raw);
    let lead = raw[from..].len() - raw[from..].trim_start_matches(['*', '_', '(', ' ', '\u{2014}', '\u{2013}']).len();
    let mut end = (from + lead + 40).min(raw.len());
    while !raw.is_char_boundary(end) {
        end -= 1;
    }
    let s = raw[from + lead..end].to_lowercase().replace('\u{2019}', "'");
    let plans = tools && ["let me check", "let me see", "let me verify"].iter().any(|p| s.starts_with(p));
    if !plans && ALOUD.iter().any(|d| s.starts_with(d)) {
        return Some(from);
    }
    let denies = ["no", "nope", "not quite", "not exactly"].iter().any(|n| s.strip_prefix(n).map(|r| r.starts_with([' ', ',', '.', '\u{2014}', '\u{2013}', ':', ';'])).unwrap_or(false));
    let before = raw[..from].trim_end_matches([' ', '*', '_']);
    if !denies || !before.ends_with('?') || raw[before.len()..from].contains('*') {
        return None;
    }
    let ask = [". ", "! ", "? ", "\n"].iter().filter_map(|e| before[..before.len() - 1].rfind(e).map(|i| i + e.len())).max().unwrap_or(0);
    let guess = before[ask..].trim_start_matches([' ', '-', '*', '>']);
    let first: String = guess.chars().take_while(|c| c.is_alphabetic() || matches!(c, '\'' | '\u{2019}')).flat_map(char::to_lowercase).collect::<String>().replace('\u{2019}', "'");
    let quoted = guess.starts_with(['"', '\u{201c}', '\'', '#']) || guess.starts_with("Q:");
    (!quoted && !QUERY.contains(&first.as_str())).then_some(ask)
}

pub fn knotted(code: &str, tag: &str) -> Option<usize> {
    if ["bash", "sh", "shell", "zsh", "dockerfile", "powershell", "ps1", "bat", "cmd", "makefile", "yaml", "yml", "text", "txt", "html", "css", "scss", "sql", "mysql", "md", "markdown", "diff"].contains(&tag) {
        return None;
    }
    let from = code.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = &code[from..];
    let word = line.trim_start();
    if word.starts_with(['/', '#', '*', '<', '|', '"', '\'']) || line.len() < 12 {
        return None;
    }
    let pad = line.len() - word.len();
    if ["php", "javascript", "js", "typescript", "ts", "jsx", "tsx", "java", "c", "cpp", "c++", "csharp", "cs", "dart"].contains(&tag) {
        let head = ["if (", "while (", "} else if (", "else if (", "elseif (", "} elseif ("].iter().find(|h| word.starts_with(**h)).map(|h| pad + h.len() - 1);
        if let Some(open) = head {
            let (mut deep, mut quote, mut skip) = (0, ' ', false);
            for (i, c) in line[open..].char_indices() {
                if skip {
                    skip = false;
                } else if c == '\\' {
                    skip = true;
                } else if quote != ' ' {
                    if c == quote {
                        quote = ' ';
                    }
                } else if matches!(c, '"' | '\'' | '`') {
                    quote = c;
                } else if c == '(' {
                    deep += 1;
                } else if c == ')' {
                    deep -= 1;
                    if deep == 0 {
                        let rest = line[open + i + 1..].trim_start();
                        if ["&&", "||", "??", "==", "!=", ">=", "<="].iter().any(|o| rest.starts_with(o)) {
                            return Some(from + open + i);
                        }
                        break;
                    }
                }
            }
        }
    }
    let mut parts: Vec<(usize, &str, bool)> = Vec::new();
    let (mut at, mut mark) = (0, 0);
    let mut cuts: Vec<usize> = ["&&", "||", "??"].iter().flat_map(|o| line.match_indices(o).map(|m| m.0)).collect();
    cuts.sort_unstable();
    for c in cuts.iter().copied().filter(|c| line.is_char_boundary(*c)) {
        if c < at {
            continue;
        }
        parts.push((mark, &line[at..c], true));
        (mark, at) = (c, c + 2);
    }
    if parts.is_empty() {
        return None;
    }
    let tail = &line[at..];
    if let Some(i) = tail.find([')', ';', '{', ',']) {
        parts.push((mark, &tail[..i], true));
    }
    let core = |s: &str| -> String {
        let s = s.rsplit('(').next().unwrap_or(s);
        let s = s.split(')').next().unwrap_or(s);
        s.split_whitespace().collect::<Vec<_>>().join(" ")
    };
    let first = |s: &str| -> String { core(s).rsplit(['=', '?', ':', ',', '{']).next().unwrap_or("").trim().to_string() };
    let mut list: Vec<String> = Vec::new();
    for (i, p) in parts.iter().enumerate() {
        let own = if i == 0 && !p.1.contains("==") && !p.1.contains("!=") { first(p.1) } else { core(p.1) };
        if own.chars().filter(|c| c.is_alphanumeric()).count() >= 2 && i > 0 {
            let same = list.iter().filter(|x| **x == own).count();
            if list.last() == Some(&own) || same >= 2 {
                return Some(from + p.0);
            }
        }
        list.push(own);
    }
    None
}

pub fn again_block(code: &str) -> Option<usize> {
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let mut lines: Vec<(usize, &str)> = Vec::new();
    let mut to = end;
    while lines.len() < 30 {
        let from = code[..to].rfind('\n').map(|i| i + 1).unwrap_or(0);
        if !code[from..to].trim().is_empty() {
            lines.push((from, code[from..to].trim_end()));
        }
        if from == 0 {
            break;
        }
        to = from - 1;
    }
    (3..=lines.len() / 2).find(|k| {
        let (last, before) = (&lines[..*k], &lines[*k..2 * k]);
        last.iter().zip(before).all(|(a, b)| a.1 == b.1)
            && last.iter().all(|l| !l.1.trim_start().starts_with(['<', '|', '+', '*']))
            && last.iter().any(|l| l.1.contains(['(', '=']))
            && last.iter().map(|l| l.1.trim().len()).sum::<usize>() >= 30
            && last.iter().any(|l| l.1 != last[0].1)
    }).map(|k| lines[k - 1].0)
}

const BRACED: [&str; 27] = ["php", "rust", "rs", "go", "golang", "java", "c", "cpp", "c++", "csharp", "cs", "c#", "javascript", "js", "typescript", "ts", "jsx", "tsx", "kotlin", "kt", "swift", "dart", "scala", "json", "python", "py", "node"];

fn brackets(code: &str, tag: &str) -> (Vec<(char, usize)>, Option<(usize, char)>) {
    let hash = matches!(tag, "python" | "py" | "php");
    let web = matches!(tag, "javascript" | "js" | "typescript" | "ts" | "jsx" | "tsx" | "node");
    let single = web || hash || tag == "dart";
    let s: Vec<(usize, char)> = code.char_indices().collect();
    let at = |i: usize| s.get(i).map(|x| x.1).unwrap_or('\n');
    let mut open: Vec<(char, usize)> = Vec::new();
    let (mut i, mut sign) = (0, '\n');
    let skip = |mut k: usize, end: char, rows: bool| {
        while k < s.len() && s[k].1 != end && (rows || s[k].1 != '\n') {
            k += if s[k].1 == '\\' { 2 } else { 1 };
        }
        k
    };
    while i < s.len() {
        let (pos, c) = s[i];
        let next = at(i + 1);
        match c {
            '/' if next == '/' && !matches!(tag, "python" | "py") => i = skip(i, '\n', false),
            '#' if hash && next != '[' => i = skip(i, '\n', false),
            '/' if next == '*' => {
                while i + 1 < s.len() && !(s[i].1 == '*' && s[i + 1].1 == '/') {
                    i += 1;
                }
                i += 1;
            }
            '/' if web && matches!(sign, '(' | '=' | ',' | ':' | '[' | '!' | '&' | '|' | '?' | '{' | '}' | ';' | '\n') => {
                i += 1;
                let mut set = false;
                while i < s.len() && at(i) != '\n' && (set || at(i) != '/') {
                    match at(i) {
                        '\\' => i += 1,
                        '[' => set = true,
                        ']' => set = false,
                        _ => {}
                    }
                    i += 1;
                }
            }
            '"' | '\'' if at(i + 1) == c && at(i + 2) == c && matches!(tag, "python" | "py" | "java" | "kotlin" | "kt" | "swift" | "scala" | "dart") => {
                i += 3;
                while i < s.len() && !(at(i) == c && at(i + 1) == c && at(i + 2) == c) {
                    i += 1;
                }
                i += 2;
            }
            '"' => i = skip(i + 1, '"', tag == "php"),
            '`' if web || tag.starts_with("go") => i = skip(i + 1, '`', true),
            '\'' if single => i = skip(i + 1, '\'', tag == "php"),
            '\'' if next == '\\' => i = skip(i + 1, '\'', false),
            '\'' if at(i + 2) == '\'' => i += 2,
            '(' | '[' | '{' => open.push((c, pos)),
            ')' | ']' | '}' => {
                let want = match open.last() {
                    Some(('(', _)) => ')',
                    Some(('[', _)) => ']',
                    Some(('{', _)) => '}',
                    _ => return (open, None),
                };
                if want != c {
                    return (open, Some((pos, want)));
                }
                open.pop();
            }
            _ => {}
        }
        if !c.is_whitespace() || c == '\n' {
            sign = c;
        }
        i += 1;
    }
    (open, None)
}

fn clear(code: &str, tag: &str) -> bool {
    BRACED.contains(&tag) && !code.contains("r#\"") && !code.contains("R\"(") && !code.contains("@\"") && !code.contains("<<<") && !(tag == "php" && code.contains("?>"))
}

pub fn wrong_closer(code: &str, tag: &str) -> Option<(usize, String)> {
    let mut low = code.len().saturating_sub(9);
    while !code.is_char_boundary(low) {
        low += 1;
    }
    if !code[low..].contains([')', ']', '}']) || !clear(code, tag) || matches!(tag, "jsx" | "tsx") {
        return None;
    }
    let (open, bad) = brackets(code, tag);
    let (at, want) = bad.filter(|b| b.0 >= low)?;
    let row = code[..at].rfind('\n').map(|i| i + 1).unwrap_or(0);
    (want != '}' && !code[at..].starts_with('}') && open.last().map(|o| o.1 >= row).unwrap_or(false)).then(|| (at, want.to_string()))
}

pub fn one_liner(code: &str, tag: &str) -> Option<(usize, String)> {
    let end = lastly(code)?;
    if code.len() - end > 46 || !clear(code, tag) || matches!(tag, "python" | "py" | "json") {
        return None;
    }
    let from = code[..end].rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = code[from..end].trim_end();
    let word = line.trim_start();
    if !["if ", "if(", "} else if ", "elseif ", "} elseif "].iter().any(|h| word.starts_with(h)) || !line.ends_with(';') {
        return None;
    }
    let (open, bad) = brackets(line, tag);
    let body = open.first().map(|o| line[o.1 + 1..].trim().len()).unwrap_or(0);
    (bad.is_none() && open.len() == 1 && open[0].0 == '{' && body > 3 && !word.starts_with('}')).then(|| (from + line.len(), " }".to_string()))
}

pub fn worn_line(code: &str) -> Option<usize> {
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let from = code[..end].rfind('\n')? + 1;
    let line = code[from..end].trim();
    let head = line.starts_with("if ") || line.starts_with("if(");
    if line.len() < 30 || !line.contains('(') || line.starts_with(['<', '/', '#', '*', '|']) || !line.ends_with([';', '}', ')']) {
        return None;
    }
    let one = head && line.contains(['{', ':']) || head && line.ends_with(';');
    let near = code[..from - 1].rsplit('\n').filter(|l| !l.trim().is_empty()).take(14).filter(|l| l.trim() == line).count();
    let pad = code[from..end].len() - code[from..end].trim_start().len();
    let same_block = code[..from - 1].rsplit('\n').filter(|l| !l.trim().is_empty()).take(14).take_while(|l| l.len() - l.trim_start().len() + 1 > pad).any(|l| l.trim() == line);
    (one && same_block || near >= 5).then_some(from)
}

pub fn asked_again(code: &str) -> Option<usize> {
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let from = code[..end].rfind('\n')? + 1;
    let line = code[from..end].trim();
    let head = |l: &str| l.starts_with("if ") || l.starts_with("if(") || l.starts_with("} else if ") || l.starts_with("elif ") || l.starts_with("} elseif ") || l.starts_with("while ");
    if line.len() < 34 || !head(line) || !line.ends_with(['{', ':']) {
        return None;
    }
    let pad = code[from..end].len() - code[from..end].trim_start().len();
    code[..from - 1].rsplit('\n').take(9).take_while(|l| l.trim().is_empty() || l.len() - l.trim_start().len() >= pad.saturating_sub(4)).any(|l| l.trim() == line).then_some(from)
}

pub fn tagged(raw: &str) -> Option<usize> {
    if raw.matches("```").count() % 2 == 1 {
        return None;
    }
    let from = raw.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = &raw[from..];
    let s = line.trim_start();
    s.starts_with("</").then_some(from + line.len() - s.len())
}

pub fn untagged(raw: &str) -> String {
    let mut code = false;
    let mut out: Vec<&str> = Vec::new();
    for l in raw.split('\n') {
        let s = l.trim();
        code ^= s.starts_with("```");
        if !code && s.starts_with("</") && s.len() < 24 && !s.contains(' ') {
            continue;
        }
        out.push(l);
    }
    out.join("\n")
}

pub fn listed_again(code: &str) -> Option<(usize, String)> {
    let end = lastly(code)?;
    if code.len() - end > 46 {
        return None;
    }
    let from = code[..end].rfind('\n')? + 1;
    let line = code[from..end].trim();
    if line.len() < 8 || !line.ends_with(',') || !line.starts_with(['{', '[', '(', '"', '\'']) || !line.contains(char::is_alphabetic) {
        return None;
    }
    let pair = ["\",", "\":", "\" =>", "',", "':", "' =>"].iter().any(|p| line[..line.len() - 1].contains(p));
    if !pair {
        return None;
    }
    let pad = code[from..end].len() - code[from..end].trim_start().len();
    let above: Vec<&str> = code[..from - 1].rsplit('\n').take(80).take_while(|l| l.trim().is_empty() || l.len() - l.trim_start().len() >= pad).collect();
    if above.len() < 4 || !above.iter().any(|l| l.trim() == line) {
        return None;
    }
    let head = code[..from - 1].rsplit('\n').nth(above.len())?;
    let shut = match head.trim_end().chars().next_back().or_else(|| line.chars().next())? {
        '{' => '}',
        '[' => ']',
        '(' => ')',
        _ => return None,
    };
    let lead: String = head.chars().take_while(|c| c.is_whitespace()).collect();
    Some((from, format!("{lead}{shut}")))
}

fn lastly(code: &str) -> Option<usize> {
    let body = code[..code.rfind('\n')?].trim_end_matches([' ', '\t', '\n']);
    (!body.is_empty()).then_some(body.len())
}

pub fn flat_body(code: &str, tag: &str) -> Option<(usize, String)> {
    if !["php", "rust", "rs", "go", "golang", "java", "c", "cpp", "c++", "csharp", "cs", "javascript", "js", "typescript", "ts", "jsx", "tsx", "kotlin", "swift", "dart", "scala", "node"].contains(&tag) {
        return None;
    }
    let from = code.rfind('\n')? + 1;
    let line = &code[from..];
    let word = line.trim_start_matches([' ', '\t']);
    if word.chars().count() < 2 || word.len() > 24 || word.starts_with(['}', ')', ']', '/', '#', '*', '{', '<', '?', '@']) || ["case", "default", "goto", "break;"].iter().any(|k| word.starts_with(k)) {
        return None;
    }
    let above = code[..from].trim_end();
    if code[above.len()..from].matches('\n').count() > 2 {
        return None;
    }
    let row = above.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let head = &above[row..];
    let start = head.trim_start();
    let opens = ["if ", "if(", "for ", "for(", "while ", "while(", "} else", "else ", "func ", "fun ", "fn ", "pub fn ", "function ", "foreach ", "foreach(", "try ", "do ", "guard "].iter().any(|k| start.starts_with(k)) && head.ends_with('{');
    let pad = |l: &str| l.len() - l.trim_start().len();
    if !opens || pad(line) > pad(head) || start.is_empty() {
        return None;
    }
    let lead = &head[..pad(head)];
    let step = if lead.contains('\t') || code.contains("\n\t") { "\t" } else if code.contains("\n    ") { "    " } else { "  " };
    Some((from, format!("{lead}{step}")))
}

pub fn closers(raw: &str) -> Option<(usize, String)> {
    let shut = raw.rfind("```")?;
    let open = raw[..shut].rfind("```")? + 3;
    let (tag, code) = raw[open..shut].split_once('\n')?;
    let (curly, _) = sums(code, &tag.trim().to_lowercase());
    let at = open + raw[open..shut].trim_end().len();
    (1..=6).contains(&curly).then(|| (at, format!("{}\n", "\n}".repeat(curly as usize))))
}

pub fn listed_word(code: &str, tag: &str) -> Option<usize> {
    if matches!(tag, "css" | "scss" | "html" | "vue" | "text" | "txt" | "md" | "markdown" | "") {
        return None;
    }
    let from = code.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = &code[from..];
    if !line.ends_with([' ', ',', ']', ')']) {
        return None;
    }
    let mut words: Vec<(usize, &str)> = Vec::new();
    let mut at = None;
    for (i, c) in line.char_indices() {
        if matches!(c, ' ' | ',' | ']' | ')' | '[' | '(' | '{') {
            if let Some(a) = at.take() {
                words.push((a, &line[a..i]));
            }
        } else if at.is_none() {
            at = Some(i);
        }
    }
    let n = words.len();
    let (_, w) = *words.last()?;
    let named = w.starts_with(['.', '"', '\'']) && w.chars().filter(|c| c.is_alphabetic()).count() >= 2;
    (n >= 5 && named && words[n - 2].1 == w && words[n - 3].1.starts_with(w.chars().next()?)).then(|| from + line[..words[n - 1].0].trim_end_matches([' ', ',']).len())
}

pub fn piped(code: &str, tag: &str) -> Option<usize> {
    if !matches!(tag, "powershell" | "ps1" | "bash" | "sh" | "shell") {
        return None;
    }
    let from = code.rfind('\n')? + 1;
    let line = &code[from..];
    let word = line.trim_start();
    let above = code[..from].trim_end();
    (word.starts_with('|') && !word.starts_with("||") && word.len() < 12 && above.ends_with('|') && !above.ends_with("||")).then(|| from + line.len() - word.len())
}

pub fn slashed(code: &str, tag: &str) -> Option<(usize, String)> {
    if !matches!(tag, "powershell" | "ps1") {
        return None;
    }
    let from = code.rfind('\n').map(|i| i + 1).unwrap_or(0);
    let line = &code[from..];
    let at = line.rfind("\\$")?;
    let quoted = line[..at].matches(['"', '\'']).count() % 2 == 1;
    (!quoted && line.len() - at < 24).then(|| (from + at, "$".to_string()))
}

pub const LEADS: [&str; 8] = ["Over time, ", "Beyond that, ", "At the same time, ", "Another part of it is ", "Looking closer, ", "In everyday life, ", "Elsewhere, ", "In the end, "];

pub fn plans(raw: &str) -> bool {
    let s = raw.trim_start().trim_start_matches(['*', '_']).to_lowercase().replace('\u{2019}', "'");
    let Some(rest) = ["let me ", "let's ", "i'll ", "i will ", "i'm going to ", "i am going to ", "first, let me ", "first let me ", "okay, let me ", "ok, let me ", "sure, let me ", "i need to ", "i should "].iter().find_map(|p| s.strip_prefix(*p)) else { return false };
    let rest = ["first ", "quickly ", "now ", "just "].iter().fold(rest, |r, w| r.strip_prefix(*w).unwrap_or(r));
    ["check", "look", "search", "open", "find", "get", "pull", "fetch", "verify", "see ", "read", "browse", "gather", "grab", "confirm", "dig", "double", "try", "review", "research"].iter().any(|v| rest.starts_with(v))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_output_cleaning_does_not_panic() {
        assert_eq!(listed_again("function f() {\n  // 生成噪声工具\n}"), None);
        assert_eq!(listed_again("const x = {\n  \"name\": 5,\n  a: 1,\n  b: 2,\n  c: 3,\n  d: 4,\n  \"name\": 5,\n}"), Some((57, "}".to_string())));
        assert_eq!(mutters("中 let me check"), Some(0));
    }
}
