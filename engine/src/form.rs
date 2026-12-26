use crate::json::Json;
use crate::tokenizer::DSML;

struct Tool {
    name: String,
    keys: Vec<(String, bool)>,
    needs: Vec<String>,
}

const KINDS: [(&str, &str); 63] = [("html", "html"), ("htm", "html"), ("xhtml", "html"), ("svg", "svg"), ("xml", "xml"), ("vue", "vue"), ("svelte", "vue"), ("astro", "vue"), ("php", "php"), ("css", "css"), ("scss", "scss"), ("less", "less"), ("sass", "sass"), ("js", "js"), ("mjs", "js"), ("cjs", "js"), ("ts", "ts"), ("mts", "ts"), ("cts", "ts"), ("jsx", "jsx"), ("tsx", "tsx"), ("json", "json"), ("jsonc", "json"), ("py", "py"), ("pyw", "py"), ("java", "java"), ("kt", "kotlin"), ("kts", "kotlin"), ("swift", "swift"), ("dart", "dart"), ("scala", "scala"), ("c", "c"), ("h", "c"), ("cpp", "cpp"), ("cc", "cpp"), ("cxx", "cpp"), ("hpp", "cpp"), ("cs", "cs"), ("rs", "rs"), ("go", "go"), ("rb", "ruby"), ("lua", "lua"), ("pl", "perl"), ("r", "r"), ("sql", "sql"), ("sh", "sh"), ("bash", "sh"), ("zsh", "sh"), ("ps1", "ps1"), ("psm1", "ps1"), ("bat", "bat"), ("cmd", "bat"), ("yaml", "yaml"), ("yml", "yaml"), ("toml", "toml"), ("ini", "toml"), ("cfg", "toml"), ("conf", "toml"), ("tex", "tex"), ("md", ""), ("markdown", ""), ("txt", ""), ("rst", "")];

pub struct Form {
    tools: Vec<Tool>,
}

pub struct Body<'a> {
    pub text: &'a str,
    pub kind: Option<&'static str>,
    pub whole: bool,
}

impl Body<'_> {
    pub fn open(&self) -> Option<&'static str> {
        if !self.whole || self.kind != Some("html") || self.text.contains("</html>") {
            return None;
        }
        let code = self.text.rfind("<script").and_then(|i| self.text[i..].split_once('>')).map(|s| s.1).filter(|c| !c.contains("</script")).unwrap_or("");
        let mut lines = code.lines().filter(|l| !l.trim().is_empty()).peekable();
        let bare = self.text.contains("<body") && lines.peek().is_some() && lines.all(|l| l.trim_start().starts_with("import ") && l.contains(" from "));
        Some(if bare { "</" } else { DSML })
    }

    pub fn turns(&self) -> Option<usize> {
        if self.kind != Some("") || !self.text.ends_with(['.', '!', '?', '\n']) {
            return None;
        }
        let mut from = self.text.len().saturating_sub(3000);
        while !self.text.is_char_boundary(from) {
            from += 1;
        }
        crate::leash::rounds(&self.text[from..]).map(|at| from + at).filter(|at| *at > 0).or_else(|| crate::leash::trimmed(self.text))
    }
}

fn rest<'a>(want: &'a str, have: &str) -> Option<&'a str> {
    want.strip_prefix(have)
}

impl Form {
    pub fn new(schema: &str) -> Form {
        let tools = schema
            .lines()
            .filter_map(|l| crate::json::parse(l).ok())
            .filter_map(|j| {
                let f = j.get("function")?;
                let p = f.get("parameters")?;
                let Some(Json::Obj(props)) = p.get("properties") else { return None };
                let keys = props.iter().map(|(k, v)| (k.to_string(), v.get("type").and_then(|t| t.as_str()).map(|t| t == "string").unwrap_or(true))).collect();
                let needs = match p.get("required") {
                    Some(Json::Arr(v)) => v.iter().filter_map(|x| x.as_str().map(str::to_string)).collect(),
                    _ => Vec::new(),
                };
                Some(Tool { name: f.get("name")?.as_str()?.to_string(), keys, needs })
            })
            .collect();
        Form { tools }
    }

    pub fn body<'a>(call: &'a str) -> Option<Body<'a>> {
        let named = |name: &str| format!("<{DSML} parameter name=\"{name}\" string=\"true\">");
        let (content, new) = (named("content"), named("new"));
        let (at, head, whole) = call.rfind(&content).map(|i| (i, &content, true)).or_else(|| call.rfind(&new).map(|i| (i, &new, false)))?;
        let text = &call[at + head.len()..];
        if text.contains(&format!("</{DSML}")) {
            return None;
        }
        let key = format!("<{DSML} parameter name=\"path\" string=\"true\">");
        let path = call[..at].rfind(&key).and_then(|i| call[i + key.len()..at].split(&format!("</{DSML}")).next()).unwrap_or("").trim().to_lowercase();
        let kind = KINDS.iter().find(|k| path.rsplit('.').next() == Some(k.0) && path.contains('.')).map(|k| k.1);
        let code = |k: &&str| match *k {
            "html" | "vue" | "php" => {
                let low = text.to_ascii_lowercase();
                ["<script", "<style", "<html"].iter().any(|t| low.contains(t))
            }
            "js" | "ts" | "jsx" | "tsx" | "py" | "java" | "c" | "cpp" | "cs" | "rs" | "go" | "kotlin" | "swift" | "dart" | "scala" => true,
            _ => false,
        };
        Some(Body { text, kind: kind.filter(|k| whole || code(k)), whole })
    }

    pub fn rewrites(call: &str) -> Option<&str> {
        let key = format!("<{DSML} invoke name=\"");
        let part = call[call.rfind(&key)? + key.len()..].strip_prefix("write\"")?;
        let head = format!("<{DSML} parameter name=\"path\" string=\"true\">");
        let (path, rest) = part[part.find(&head)? + head.len()..].split_once(&format!("</{DSML}"))?;
        (rest.len() < 240).then_some(path.trim())
    }

    pub fn target(call: &str) -> Option<(&str, &str)> {
        let part = |name: &str| {
            let key = format!("<{DSML} parameter name=\"{name}\" string=\"true\">");
            let at = call.rfind(&key)? + key.len();
            call[at..].split(&format!("</{DSML}")).next()
        };
        Form::newer(call).then_some(())?;
        Some((part("path")?.trim(), part("old").unwrap_or("")))
    }

    pub fn newer(call: &str) -> bool {
        call.rfind(&format!("<{DSML} parameter name=\"new\" string=\"true\">")).map(|i| !call[i..].contains(&format!("</{DSML}"))).unwrap_or(false)
    }

    pub fn twin(call: &str) -> Option<(&str, usize)> {
        let key = |name: &str| format!("<{DSML} parameter name=\"{name}\" string=\"true\">");
        let shut = format!("</{DSML}");
        let (old, new) = (key("old"), key("new"));
        let at = call.rfind(&new)?;
        let text = &call[at + new.len()..];
        if text.contains(&shut) {
            return None;
        }
        let from = call[..at].rfind(&old)? + old.len();
        let before = call[from..at].split(&shut).next()?;
        before.strip_prefix(text).filter(|r| !r.is_empty()).map(|r| (r, text.len()))
    }

    pub fn end(call: &str) -> String {
        let mut out = String::new();
        if let Some(b) = Form::body(call) {
            let low = b.text.to_ascii_lowercase();
            let open = |tag: &str| low.matches(&format!("<{tag}")).count() > low.matches(&format!("</{tag}")).count();
            if b.whole && b.kind == Some("html") && !low.contains("</html>") {
                for tag in ["style", "script", "body", "html"] {
                    if open(tag) {
                        out.push_str(&format!("\n</{tag}>"));
                    }
                }
                out.push('\n');
            }
            out.push_str(&format!("</{DSML} parameter>"));
        }
        out.push_str(&format!("\n</{DSML} invoke>\n</{DSML} calls>"));
        out
    }

    pub fn next(&self, call: &str) -> Option<String> {
        let mark = format!("<{DSML}");
        if call == mark {
            return Some(format!(" calls>\n{mark} invoke name=\""));
        }
        if Form::body(call).map(|b| b.kind == Some("") && b.text.ends_with("</")).unwrap_or(false) {
            return Some(format!("{DSML} parameter>\n"));
        }
        let from = call.rfind(&format!("{mark} invoke name=\""))?;
        let body = &call[from + mark.len() + 14..];
        let end = body.find('"')?;
        let tool = self.tools.iter().find(|t| t.name == body[..end])?;
        let said = &body[end + 1..];
        let open = format!("{mark} parameter name=\"");
        let shut = format!("</{DSML} parameter>");
        let used: Vec<&str> = said.match_indices(&open).filter_map(|(i, _)| said[i + open.len()..].split('"').next()).collect();
        let ask = |key: Option<&str>| match key {
            Some(k) => {
                let text = tool.keys.iter().find(|x| x.0 == k).map(|x| x.1).unwrap_or(true);
                format!("{open}{k}\" string=\"{text}\">")
            }
            None => open.clone(),
        };
        let miss = tool.needs.iter().map(String::as_str).find(|k| !used.contains(k));
        if used.is_empty() {
            let tail = rest(">\n", said)?;
            return (!tool.keys.is_empty()).then(|| format!("{tail}{}", ask(miss)));
        }
        let last = &said[said.rfind(&open)? + open.len()..];
        if !last.contains(&shut) && last.ends_with(&format!("</{DSML}")) {
            return Some(" parameter>\n".to_string());
        }
        let page = said.split(&open).any(|p| p.starts_with("path\"") && p.split(&format!("</{DSML}")).next().map(|v| v.trim_end().to_lowercase()).map(|v| v.ends_with(".html") || v.ends_with(".htm")).unwrap_or(false));
        if page && last.starts_with("content\"") && !last.contains(&shut) && last.trim_end().ends_with("</html>") && last.matches("<script").count() == last.matches("</script").count() {
            return Some(format!("{shut}\n"));
        }
        if page && last == "content\" string=\"true\">" {
            return Some("<!DOCTYPE html>\n<html".to_string());
        }
        if let Some(i) = last.rfind(&shut) {
            let after = &last[i + shut.len()..];
            if miss.is_none() {
                let full = tool.keys.iter().all(|k| used.contains(&k.0.as_str()));
                let want = if full { format!("\n</{DSML} invoke>\n") } else { "\n".to_string() };
                return rest(&want, after).filter(|r| !r.is_empty()).map(str::to_string);
            }
            let tail = rest("\n", after)?;
            return miss.map(|k| format!("{tail}{}", ask(Some(k))));
        }
        let e = last.find('"')?;
        let text = tool.keys.iter().find(|x| x.0 == last[..e])?.1;
        rest(&format!(" string=\"{text}\">"), &last[e + 1..]).filter(|r| !r.is_empty()).map(str::to_string)
    }
}
