// Run chats on a model served by another computer, through an OpenAI-compatible
// HTTP API (llama.cpp server, vLLM, LM Studio, Ollama, SGLang and others).
//
// Only the model runs remotely: the agent loop, the tools, files, the browser and
// PC control all keep running on this PC, exactly as with a local model. The
// engine has no HTTP dependency, so this speaks plain HTTP/1.1 over a TCP socket,
// which is what servers on a local network use.

use crate::ipc;
use crate::json::{self, Json};
use crate::runtime::{self, GenParams, Turn};
use crate::tokenizer::{ChatMessage, Effort, ToolCall};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
// A long prompt on a busy server can take minutes before the first token.
const IDLE_TIMEOUT: Duration = Duration::from_secs(600);
const LIST_TIMEOUT: Duration = Duration::from_secs(15);
const MAX_BODY: usize = 8 * 1024 * 1024;

#[derive(Clone, Debug, PartialEq)]
pub struct Remote {
    pub url: String,
    pub key: String,
    pub model: String,
}

#[derive(Clone)]
struct Target {
    host: String,
    port: u16,
    base: String,
}

impl Target {
    /// The server's root, for APIs outside the OpenAI prefix (/health, /props, /models/load).
    fn root(&self) -> Target {
        let base = self.base.strip_suffix("/v1").unwrap_or(&self.base).to_string();
        Target { base, ..self.clone() }
    }
}

impl Remote {
    /// Reads `{url, key, model}`. A missing, null or empty url means "use the local model".
    pub fn from_json(j: Option<&Json>) -> Result<Option<Remote>, String> {
        let Some(j) = j.filter(|j| !matches!(j, Json::Null)) else { return Ok(None) };
        let url = j.str_of("url").unwrap_or("").trim().to_string();
        if url.is_empty() {
            return Ok(None);
        }
        parse_url(&url)?;
        Ok(Some(Remote { url, key: j.str_of("key").unwrap_or("").trim().to_string(), model: j.str_of("model").unwrap_or("").trim().to_string() }))
    }

    /// host:port, for the UI.
    pub fn host(&self) -> String {
        parse_url(&self.url).map(|t| if t.port == 80 { t.host } else { format!("{}:{}", t.host, t.port) }).unwrap_or_else(|_| self.url.clone())
    }

    pub fn to_json(&self) -> Json {
        Json::obj().set("url", self.url.as_str()).set("host", self.host()).set("model", self.model.as_str()).set("key", !self.key.is_empty())
    }
}

fn parse_url(url: &str) -> Result<Target, String> {
    let u = url.trim();
    let lower = u.to_ascii_lowercase();
    if lower.starts_with("https://") {
        return Err("LocalMaxxer can't connect to https:// servers yet. Use the server's http:// address, for example http://192.168.1.20:8080/v1.".into());
    }
    let rest = if lower.starts_with("http://") { &u[7..] } else if lower.contains("://") { return Err(format!("'{u}' is not an http:// address.")) } else { u };
    let (hostport, path) = match rest.find('/') {
        Some(i) => (&rest[..i], &rest[i..]),
        None => (rest, ""),
    };
    let (host, port) = if let Some(h) = hostport.strip_prefix('[') {
        let end = h.find(']').ok_or("The server address has a broken IPv6 part.")?;
        let p = h[end + 1..].strip_prefix(':');
        (format!("[{}]", &h[..end]), p)
    } else {
        match hostport.rsplit_once(':') {
            Some((h, p)) => (h.to_string(), Some(p)),
            None => (hostport.to_string(), None),
        }
    };
    if host.is_empty() || host == "[]" {
        return Err("The server address needs a host name or IP, like http://192.168.1.20:8080/v1.".into());
    }
    let port = match port {
        Some(p) => p.parse::<u16>().map_err(|_| format!("'{p}' is not a valid port number."))?,
        None => 80,
    };
    let path = path.split(['?', '#']).next().unwrap_or("").trim_end_matches('/');
    // Most servers put the OpenAI API under /v1; accept a bare host:port too.
    let base = if path.is_empty() { "/v1".to_string() } else { path.to_string() };
    Ok(Target { host, port, base })
}

enum Mode {
    Chunked { left: usize, done: bool },
    Length(usize),
    Close,
}

struct Body {
    r: BufReader<TcpStream>,
    mode: Mode,
}

impl Body {
    fn line(&mut self) -> std::io::Result<String> {
        let mut b = Vec::new();
        self.r.read_until(b'\n', &mut b)?;
        Ok(String::from_utf8_lossy(&b).trim().to_string())
    }
}

impl Read for Body {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        match &mut self.mode {
            Mode::Close => self.r.read(buf),
            Mode::Length(left) => {
                if *left == 0 {
                    return Ok(0);
                }
                let cap = buf.len().min(*left);
                let n = self.r.read(&mut buf[..cap])?;
                *left -= n;
                Ok(n)
            }
            Mode::Chunked { left, done } => {
                if *done {
                    return Ok(0);
                }
                if *left == 0 {
                    let head = self.line()?;
                    let size = usize::from_str_radix(head.split(';').next().unwrap_or("").trim(), 16).map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidData, "bad chunk size"))?;
                    if size == 0 {
                        while !self.line()?.is_empty() {}
                        self.mode = Mode::Chunked { left: 0, done: true };
                        return Ok(0);
                    }
                    self.mode = Mode::Chunked { left: size, done: false };
                }
                let Mode::Chunked { left, .. } = &mut self.mode else { unreachable!() };
                let cap = buf.len().min(*left);
                let n = self.r.read(&mut buf[..cap])?;
                if n == 0 {
                    return Err(std::io::Error::new(std::io::ErrorKind::UnexpectedEof, "connection closed mid-chunk"));
                }
                *left -= n;
                if *left == 0 {
                    self.line()?;
                }
                Ok(n)
            }
        }
    }
}

struct Response {
    status: u16,
    content_type: String,
    body: Body,
    /// Keeps Stop working until the answer has been read.
    _watch: Option<Watch>,
}

fn connect(t: &Target) -> Result<TcpStream, String> {
    let host = t.host.trim_start_matches('[').trim_end_matches(']');
    let addrs: Vec<_> = (host, t.port).to_socket_addrs().map_err(|e| format!("Can't find the model server {}: {e}", t.host))?.collect();
    let mut last = String::from("no address");
    for a in addrs {
        match TcpStream::connect_timeout(&a, CONNECT_TIMEOUT) {
            Ok(s) => return Ok(s),
            Err(e) => last = e.to_string(),
        }
    }
    Err(format!("Can't reach the model server at {}:{} ({last}). Check that it is running and that this PC can reach it.", t.host, t.port))
}

fn request(t: &Target, method: &str, path: &str, key: &str, body: Option<&str>, idle: Duration, stop: Option<Stop>) -> Result<Response, String> {
    let mut sock = connect(t)?;
    // From here on, not from the first byte of the answer: a server can read a long
    // prompt for minutes before it answers at all.
    let watch = stop.map(|s| Watch::start(&sock, s));
    let _ = sock.set_nodelay(true);
    let _ = sock.set_read_timeout(Some(idle));
    let _ = sock.set_write_timeout(Some(Duration::from_secs(60)));
    let host = if t.port == 80 { t.host.clone() } else { format!("{}:{}", t.host, t.port) };
    let mut head = format!("{method} {}{path} HTTP/1.1\r\nHost: {host}\r\nUser-Agent: LocalMaxxer/{}\r\nAccept: application/json, text/event-stream\r\nConnection: close\r\n", t.base, env!("CARGO_PKG_VERSION"));
    if !key.is_empty() {
        head += &format!("Authorization: Bearer {key}\r\n");
    }
    if let Some(b) = body {
        head += &format!("Content-Type: application/json\r\nContent-Length: {}\r\n", b.len());
    }
    head += "\r\n";
    let mut out = head.into_bytes();
    if let Some(b) = body {
        out.extend_from_slice(b.as_bytes());
    }
    sock.write_all(&out).map_err(|e| format!("Couldn't send the request to the model server: {e}"))?;
    let reader = sock.try_clone().map_err(|e| e.to_string())?;
    let mut r = BufReader::new(reader);
    let read_line = |r: &mut BufReader<TcpStream>| -> Result<String, String> {
        let mut b = Vec::new();
        r.read_until(b'\n', &mut b).map_err(|e| io_msg(&e))?;
        Ok(String::from_utf8_lossy(&b).trim_end().to_string())
    };
    let mut status_line = read_line(&mut r)?;
    loop {
        let status: u16 = status_line.split_whitespace().nth(1).and_then(|s| s.parse().ok()).ok_or_else(|| if status_line.is_empty() { "The model server closed the connection without answering.".to_string() } else { format!("The model server sent an answer that isn't HTTP: {}", status_line.chars().take(80).collect::<String>()) })?;
        let (mut chunked, mut length, mut content_type) = (false, None, String::new());
        loop {
            let line = read_line(&mut r)?;
            if line.is_empty() {
                break;
            }
            if let Some((k, v)) = line.split_once(':') {
                let (k, v) = (k.trim().to_ascii_lowercase(), v.trim());
                match k.as_str() {
                    "transfer-encoding" => chunked = v.to_ascii_lowercase().contains("chunked"),
                    "content-length" => length = v.parse::<usize>().ok(),
                    "content-type" => content_type = v.to_ascii_lowercase(),
                    _ => {}
                }
            }
        }
        if status == 100 {
            status_line = read_line(&mut r)?;
            continue;
        }
        let mode = if chunked { Mode::Chunked { left: 0, done: false } } else if let Some(n) = length { Mode::Length(n) } else { Mode::Close };
        return Ok(Response { status, content_type, body: Body { r, mode }, _watch: watch });
    }
}

fn io_msg(e: &std::io::Error) -> String {
    match e.kind() {
        std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut => "The model server stopped answering.".into(),
        _ => format!("The connection to the model server broke: {e}"),
    }
}

fn read_all(body: &mut Body) -> Result<String, String> {
    let mut b = Vec::new();
    body.take(MAX_BODY as u64).read_to_end(&mut b).map_err(|e| io_msg(&e))?;
    Ok(String::from_utf8_lossy(&b).to_string())
}

fn server_error(status: u16, text: &str) -> String {
    let msg = json::parse(text)
        .ok()
        .and_then(|j| j.get("error").and_then(|e| e.str_of("message").map(str::to_string).or_else(|| e.as_str().map(str::to_string))).or_else(|| j.str_of("message").map(str::to_string)))
        .unwrap_or_else(|| text.trim().chars().take(300).collect());
    match status {
        401 | 403 => format!("The model server refused the API key ({status}). {msg}"),
        404 => format!("The model server has no OpenAI API at this address (404). Check the address, which usually ends in /v1. {msg}"),
        503 => format!("The model server can't answer right now (503): {msg}"),
        _ => format!("The model server answered with an error ({status}): {msg}"),
    }
}

/// The app matches this text to offer compacting, as it does for local models.
pub const TOO_LONG: &str = "This chat is longer than the model server's context";

/// Whether an error answer means the prompt doesn't fit the server's context. Servers
/// word it differently: vLLM "maximum context length is", llama.cpp "exceeds the
/// available context size", others "context_length_exceeded" or "too many tokens".
fn too_long(status: u16, text: &str) -> bool {
    let t = text.to_ascii_lowercase();
    matches!(status, 400 | 413 | 422 | 500)
        && (t.contains("context_length_exceeded")
            || t.contains("exceed_context")
            || t.contains("maximum context length")
            || (t.contains("context") && (t.contains("exceed") || t.contains("too long") || t.contains("too many tokens") || t.contains("longer than"))))
}

/// Shuts the socket when the user presses Stop, so a blocked read returns at once.
struct Watch(Arc<AtomicBool>);

type Stop = Box<dyn Fn() -> bool + Send>;

impl Watch {
    fn start(sock: &TcpStream, stop: Stop) -> Watch {
        let done = Arc::new(AtomicBool::new(false));
        if let Ok(sock) = sock.try_clone() {
            let done = Arc::clone(&done);
            std::thread::spawn(move || {
                while !done.load(Ordering::Relaxed) {
                    if stop() {
                        let _ = sock.shutdown(std::net::Shutdown::Both);
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(40));
                }
            });
        }
        Watch(done)
    }
}

impl Drop for Watch {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// How a server lets apps load and unload its models.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Control {
    /// llama.cpp server in router mode: status.value in
    /// /v1/models, POST /models/load and /models/unload.
    Router,
    /// No load API that LocalMaxxer knows: status only.
    None,
}

impl Control {
    fn name(self) -> &'static str {
        match self {
            Control::Router => "router",
            Control::None => "none",
        }
    }
}

/// What the server says about the chosen model.
#[derive(Clone, Debug, PartialEq)]
pub struct Status {
    /// loaded, loading, unloaded, failed, available (listed, no state given), missing or unreachable.
    pub state: String,
    pub control: Control,
    /// The model's id on the server.
    pub model: String,
    pub error: String,
    /// The context length the server reports for the model, in tokens.
    pub context: Option<u64>,
}

impl Status {
    fn new(state: &str, control: Control, model: &str) -> Status {
        Status { state: state.into(), control, model: model.into(), error: String::new(), context: None }
    }

    /// Whether chats can go to it now (as far as the server says).
    pub fn usable(&self) -> bool {
        matches!(self.state.as_str(), "loaded" | "available")
    }

    pub fn to_json(&self) -> Json {
        Json::obj()
            .set("state", self.state.as_str())
            .set("control", self.control.name())
            .set("server_model", self.model.as_str())
            .set("context", self.context)
            .set("error", (!self.error.is_empty()).then(|| self.error.clone()))
    }
}

fn get_json(t: &Target, path: &str, key: &str) -> Result<(u16, Json), String> {
    let mut r = request(t, "GET", path, key, None, Duration::from_secs(8), None)?;
    let text = read_all(&mut r.body)?;
    Ok((r.status, json::parse(&text).unwrap_or(Json::Null)))
}

/// The context length in a model entry, under the names servers use for it: the
/// running size first (LM Studio, llama.cpp), then the configured or maximum one
/// (vLLM's max_model_len, OpenRouter's context_length).
fn context_of(m: &Json) -> Option<u64> {
    let n = ["loaded_context_length", "n_ctx", "max_model_len", "context_length", "max_context_length", "context_window"]
        .iter()
        .find_map(|k| m.num_of(k))
        .or_else(|| m.get("top_provider").and_then(|t| t.num_of("context_length")))
        .or_else(|| m.get("meta").and_then(|t| t.num_of("n_ctx")))?;
    (n >= 512.0 && n < 1e9).then_some(n as u64)
}

fn same(a: &str, b: &str) -> bool {
    !a.is_empty() && a.trim().eq_ignore_ascii_case(b.trim())
}

/// Asks the server how the chosen model is doing. Never loads anything.
pub fn status(r: &Remote) -> Status {
    let t = match parse_url(&r.url) {
        Ok(t) => t,
        Err(e) => {
            let mut st = Status::new("unreachable", Control::None, &r.model);
            st.error = e;
            return st;
        }
    };
    let (code, list) = match get_json(&t, "/models", &r.key) {
        Ok(x) => x,
        Err(e) => {
            let mut st = Status::new("unreachable", Control::None, &r.model);
            st.error = e;
            return st;
        }
    };
    if code != 200 {
        let mut st = Status::new("unreachable", Control::None, &r.model);
        st.error = server_error(code, &list.to_string());
        return st;
    }
    let items = list.get("data").or_else(|| list.get("models")).and_then(|d| d.as_arr()).unwrap_or(&[]);
    let id_of = |m: &Json| m.str_of("id").or_else(|| m.str_of("model")).or_else(|| m.str_of("name")).unwrap_or("").to_string();
    let entry = if r.model.is_empty() { items.first() } else { items.iter().find(|m| same(&id_of(m), &r.model)) };
    let Some(entry) = entry else {
        let mut st = Status::new(if items.is_empty() { "available" } else { "missing" }, Control::None, &r.model);
        if !items.is_empty() {
            st.error = format!("The server doesn't list a model called {}.", r.model);
        }
        return st;
    };
    let id = id_of(entry);
    let reported = entry.get("status").and_then(|s| s.str_of("value").or_else(|| s.as_str())).map(|s| s.to_ascii_lowercase());
    if let Some(v) = reported {
        let state = match v.as_str() {
            _ if entry.get("status").and_then(|s| s.bool_of("failed")).unwrap_or(false) => "failed",
            // A sleeping model wakes up with the next message.
            "loaded" | "ready" | "running" | "sleeping" => "loaded",
            "loading" | "unloading" | "starting" | "downloading" => "loading",
            "failed" | "error" => "failed",
            _ => "unloaded",
        };
        // Other servers copy the status field without the load API; only llama.cpp signs its models.
        let control = if entry.str_of("owned_by") == Some("llamacpp") { Control::Router } else { Control::None };
        let mut st = Status::new(state, control, &id);
        st.context = context_of(entry);
        return st;
    }
    // No per-model state: a single-model server (vLLM, plain llama-server) or a hosted API.
    let state = match get_json(&t.root(), "/health", &r.key) {
        Ok((200, _)) => "loaded",
        Ok((503, j)) if j.to_string().to_ascii_lowercase().contains("loading") => "loading",
        _ => "available",
    };
    let mut st = Status::new(state, Control::None, &id);
    st.context = context_of(entry).or_else(|| {
        // llama-server keeps the size it runs with in /props.
        get_json(&t.root(), "/props", &r.key).ok().filter(|(c, _)| *c == 200).and_then(|(_, j)| j.get("default_generation_settings").and_then(|g| g.num_of("n_ctx")).or_else(|| j.num_of("n_ctx"))).filter(|n| *n >= 512.0).map(|n| n as u64)
    });
    st
}

/// Loads (true) or unloads (false) the model, if the server has an API for that.
/// The server returns at once and loads in the background; status() follows it.
pub fn set_loaded(r: &Remote, st: &Status, load: bool) -> Result<(), String> {
    let t = parse_url(&r.url)?.root();
    let (path, model) = match st.control {
        Control::Router => (if load { "/models/load" } else { "/models/unload" }, st.model.clone()),
        Control::None => return Err("This server doesn't let apps load or unload its models, so LocalMaxxer can only show its status. Load or unload it on the server itself.".into()),
    };
    let body = Json::obj().set("model", model).to_string();
    let mut res = request(&t, "POST", path, &r.key, Some(&body), Duration::from_secs(30), None)?;
    let text = read_all(&mut res.body).unwrap_or_default();
    if res.status == 200 {
        return Ok(());
    }
    let msg = json::parse(&text).ok().and_then(|j| j.str_of("error").map(str::to_string).or_else(|| j.get("error").and_then(|e| e.str_of("message")).map(str::to_string))).unwrap_or_else(|| text.trim().chars().take(300).collect());
    Err(format!("The model server couldn't {} the model: {msg}", if load { "load" } else { "unload" }))
}

/// Lists the models the server offers (GET /models).
pub fn list_models(url: &str, key: &str) -> Result<Vec<String>, String> {
    let t = parse_url(url)?;
    let mut r = request(&t, "GET", "/models", key, None, LIST_TIMEOUT, None)?;
    let text = read_all(&mut r.body)?;
    if r.status != 200 {
        return Err(server_error(r.status, &text));
    }
    let j = json::parse(&text).map_err(|_| "The model server's model list isn't JSON. Is this an OpenAI-compatible address?".to_string())?;
    let mut out = Vec::new();
    for key in ["data", "models"] {
        for m in j.get(key).and_then(|v| v.as_arr()).unwrap_or(&[]) {
            if let Some(id) = m.str_of("id").or_else(|| m.str_of("model")).or_else(|| m.str_of("name")) {
                if !out.iter().any(|x: &String| x == id) {
                    out.push(id.to_string());
                }
            }
        }
    }
    Ok(out)
}

fn arg_json(v: &str) -> Json {
    match v {
        "true" => Json::Bool(true),
        "false" => Json::Bool(false),
        _ if !v.is_empty() && v.len() < 16 && (v == "0" || !v.starts_with('0')) && !v.starts_with('+') && v.parse::<i64>().is_ok() => Json::Num(v.parse::<i64>().unwrap() as f64),
        _ => Json::Str(v.to_string()),
    }
}

/// Engine chat history to OpenAI messages. Tool results are tied to the calls before
/// them by generated ids, and system prompts are joined at the start, because many
/// chat templates only accept a single system message there.
pub fn to_openai(msgs: &[ChatMessage]) -> Json {
    let mut out = Vec::new();
    let lead = msgs.iter().take_while(|m| m.role == "system").count();
    let system: Vec<&str> = msgs[..lead].iter().map(|m| m.content.trim()).filter(|s| !s.is_empty()).collect();
    if !system.is_empty() {
        out.push(Json::obj().set("role", "system").set("content", system.join("\n\n")));
    }
    let mut ids: VecDeque<String> = VecDeque::new();
    // Calls the user stopped before they ran still need a result: servers reject a call without one.
    let close = |ids: &mut VecDeque<String>, out: &mut Vec<Json>| {
        for cid in ids.drain(..) {
            out.push(Json::obj().set("role", "tool").set("tool_call_id", cid).set("content", "Not done: the user stopped before this ran."));
        }
    };
    for (i, m) in msgs.iter().enumerate().skip(lead) {
        if m.role != "tool" {
            close(&mut ids, &mut out);
        }
        match m.role.as_str() {
            "assistant" => {
                let mut j = Json::obj().set("role", "assistant").set("content", m.content.as_str());
                if !m.reasoning.is_empty() {
                    j.push("reasoning_content", m.reasoning.as_str());
                }
                if !m.tool_calls.is_empty() {
                    let calls: Vec<Json> = m
                        .tool_calls
                        .iter()
                        .enumerate()
                        .map(|(k, c)| {
                            let cid = format!("call_{i}_{k}");
                            ids.push_back(cid.clone());
                            let args = Json::Obj(c.args.iter().map(|(k, v)| (k.clone(), arg_json(v))).collect());
                            Json::obj().set("id", cid).set("type", "function").set("function", Json::obj().set("name", c.name.as_str()).set("arguments", args.to_string()))
                        })
                        .collect();
                    j.push("tool_calls", calls);
                }
                out.push(j);
            }
            "tool" => match ids.pop_front() {
                Some(cid) => out.push(Json::obj().set("role", "tool").set("tool_call_id", cid).set("content", m.content.as_str())),
                None => out.push(Json::obj().set("role", "user").set("content", format!("Tool result:\n{}", m.content))),
            },
            "system" => out.push(Json::obj().set("role", "user").set("content", format!("[System note] {}", m.content))),
            _ => out.push(Json::obj().set("role", "user").set("content", m.content.as_str())),
        }
    }
    close(&mut ids, &mut out);
    Json::Arr(out)
}

fn body_json(r: &Remote, messages: &[ChatMessage], params: &GenParams, tools: Option<&str>, full: bool, stream: bool) -> String {
    let mut b = Json::obj().set("messages", to_openai(messages)).set("stream", stream).set("temperature", params.temp).set("top_p", params.top_p);
    if !r.model.is_empty() {
        b.push("model", r.model.as_str());
    }
    if params.max_tokens != usize::MAX {
        b.push("max_tokens", params.max_tokens);
    }
    if let Some(t) = tools {
        let list: Vec<Json> = t.lines().filter(|l| !l.trim().is_empty()).filter_map(|l| json::parse(l).ok()).collect();
        if !list.is_empty() {
            b.push("tools", list);
            if params.no_tools {
                b.push("tool_choice", "none");
            }
        }
    }
    if full {
        // Extras most local servers understand. Sent once; if the server rejects the
        // request, it is sent again without them.
        b.push("top_k", params.top_k);
        if stream {
            b.push("stream_options", Json::obj().set("include_usage", true));
        }
        b.push("chat_template_kwargs", Json::obj().set("enable_thinking", params.effort != Effort::Off));
    }
    b.to_string()
}

struct Call {
    name: String,
    args: String,
}

#[derive(PartialEq, Clone, Copy)]
enum Sink {
    Text,
    Think,
    Call,
}

struct Em<'a> {
    id: &'a str,
    pending: String,
    pending_n: usize,
    thinking: bool,
    last_flush: Instant,
    text: String,
    reasoning: String,
    events: usize,
    tail: String,
    sink: Sink,
    inline: String,
    calls: Vec<Call>,
    prep: Option<usize>,
    prep_sent: usize,
    out: Vec<ToolCall>,
}

const TAGS: [&str; 4] = ["<think>", "</think>", "<tool_call>", "</tool_call>"];

impl<'a> Em<'a> {
    fn new(id: &'a str) -> Em<'a> {
        Em { id, pending: String::new(), pending_n: 0, thinking: false, last_flush: Instant::now(), text: String::new(), reasoning: String::new(), events: 0, tail: String::new(), sink: Sink::Text, inline: String::new(), calls: Vec::new(), prep: None, prep_sent: 0, out: Vec::new() }
    }

    fn flush(&mut self) {
        if self.pending_n > 0 {
            ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n).set("think", self.thinking));
            self.pending_n = 0;
            self.last_flush = Instant::now();
        }
    }

    fn emit(&mut self, piece: &str, think: bool) {
        if piece.is_empty() {
            return;
        }
        if think != self.thinking {
            if self.thinking {
                self.end_think();
            } else {
                self.flush();
                self.thinking = true;
            }
        }
        if think {
            self.reasoning.push_str(piece);
        } else {
            self.text.push_str(piece);
        }
        self.pending.push_str(piece);
        self.pending_n += 1;
        if self.last_flush.elapsed().as_millis() >= 16 || self.events <= 1 {
            self.flush();
        }
    }

    fn end_think(&mut self) {
        if self.thinking {
            ipc::send(&Json::obj().set("type", "tokens").set("id", self.id).set("text", std::mem::take(&mut self.pending)).set("count", self.pending_n + 1).set("think", true).set("think_done", true));
            self.pending_n = 0;
            self.thinking = false;
            self.last_flush = Instant::now();
        }
    }

    fn reason(&mut self, s: &str) {
        self.end_prep();
        self.emit(s, true);
    }

    /// Answer text. Also catches <think> and <tool_call> written inline, for servers
    /// that pass the model's raw output through without parsing it.
    fn content(&mut self, s: &str) {
        let mut buf = std::mem::take(&mut self.tail);
        buf.push_str(s);
        loop {
            let found = TAGS.iter().filter_map(|t| buf.find(t).map(|i| (i, *t))).min_by_key(|x| x.0);
            match found {
                Some((i, tag)) => {
                    let before = buf[..i].to_string();
                    self.route(&before);
                    buf = buf[i + tag.len()..].to_string();
                    match (tag, self.sink) {
                        ("<think>", Sink::Text) if self.text.trim().is_empty() => self.sink = Sink::Think,
                        ("</think>", Sink::Think) => {
                            self.sink = Sink::Text;
                            self.end_think();
                        }
                        ("<tool_call>", Sink::Text) | ("<tool_call>", Sink::Think) => {
                            self.end_prep();
                            self.end_think();
                            self.flush();
                            self.sink = Sink::Call;
                            self.inline.clear();
                            self.prep_sent = 0;
                            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "start"));
                        }
                        ("</tool_call>", Sink::Call) => {
                            let body = std::mem::take(&mut self.inline);
                            self.inline_call(&body);
                            self.sink = Sink::Text;
                            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "end"));
                        }
                        _ => {}
                    }
                }
                None => {
                    // Hold back what could be the start of a tag split across chunks.
                    let mut keep = 0;
                    for t in TAGS {
                        for k in (1..t.len()).rev() {
                            if k > keep && buf.ends_with(&t[..k]) {
                                keep = k;
                                break;
                            }
                        }
                    }
                    let cut = buf.len() - keep;
                    let now = buf[..cut].to_string();
                    self.route(&now);
                    self.tail = buf[cut..].to_string();
                    return;
                }
            }
        }
    }

    fn route(&mut self, s: &str) {
        if s.is_empty() {
            return;
        }
        match self.sink {
            Sink::Text => {
                self.end_prep();
                self.emit(s, false);
            }
            Sink::Think => self.emit(s, true),
            Sink::Call => {
                self.inline.push_str(s);
                if self.last_flush.elapsed().as_millis() >= 50 {
                    let name = self.inline.find("<function=").and_then(|i| self.inline[i + 10..].find('>').map(|e| self.inline[i + 10..i + 10 + e].to_string())).or_else(|| json::parse(self.inline.trim()).ok().and_then(|j| j.str_of("name").map(str::to_string)));
                    let delta = self.inline[self.prep_sent.min(self.inline.len())..].to_string();
                    self.prep_sent = self.inline.len();
                    self.last_flush = Instant::now();
                    ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "progress").set("chars", self.inline.len()).set("name", name).set("delta", delta));
                }
            }
        }
    }

    fn inline_call(&mut self, body: &str) {
        if body.contains("<function=") {
            self.out.extend(runtime::parse_call(body));
        } else if let Ok(j) = json::parse(body.trim()) {
            runtime::json_calls(&j, &mut self.out);
        }
    }

    /// A tool call streamed in the OpenAI `tool_calls` delta format.
    fn call_delta(&mut self, d: &Json) {
        let idx = d.num_of("index").map(|v| v as usize).unwrap_or(self.calls.len().saturating_sub(1));
        let f = d.get("function");
        let name = f.and_then(|f| f.str_of("name")).unwrap_or("");
        let args = f.and_then(|f| match f.get("arguments") {
            Some(Json::Str(s)) => Some(s.clone()),
            Some(Json::Null) | None => None,
            Some(other) => Some(other.to_string()),
        });
        if self.prep != Some(idx) {
            self.end_prep();
            self.end_think();
            self.flush();
            while self.calls.len() <= idx {
                self.calls.push(Call { name: String::new(), args: String::new() });
            }
            self.prep = Some(idx);
            self.prep_sent = 0;
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "start"));
        }
        let c = &mut self.calls[idx];
        if !name.is_empty() && c.name.is_empty() {
            c.name = name.to_string();
        }
        if let Some(a) = args {
            c.args.push_str(&a);
        }
        if self.last_flush.elapsed().as_millis() >= 50 {
            let c = &self.calls[idx];
            let delta = c.args[self.prep_sent.min(c.args.len())..].to_string();
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "progress").set("chars", c.args.len()).set("name", (!c.name.is_empty()).then(|| c.name.clone())).set("delta", delta));
            self.prep_sent = c.args.len();
            self.last_flush = Instant::now();
        }
    }

    fn end_prep(&mut self) {
        if self.prep.take().is_some() {
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "end"));
        }
    }

    fn finish(&mut self) -> Vec<ToolCall> {
        let rest = std::mem::take(&mut self.tail);
        self.route(&rest);
        if self.sink == Sink::Call {
            let body = std::mem::take(&mut self.inline);
            self.inline_call(&body);
            ipc::send(&Json::obj().set("type", "tool_prep").set("id", self.id).set("state", "end"));
            self.sink = Sink::Text;
        }
        self.end_prep();
        self.flush();
        self.end_think();
        let mut out = std::mem::take(&mut self.out);
        for c in self.calls.drain(..).filter(|c| !c.name.is_empty()) {
            let before = out.len();
            let j = Json::obj().set("name", c.name.as_str()).set("arguments", c.args.as_str());
            runtime::json_calls(&j, &mut out);
            if out.len() == before {
                out.push(ToolCall { name: c.name, args: Vec::new() });
            }
        }
        out
    }

    /// One parsed chunk (stream) or whole answer (no stream).
    fn chunk(&mut self, j: &Json, finish: &mut Option<String>, usage: &mut Option<Json>) {
        if let Some(u) = j.get("usage").filter(|u| matches!(u, Json::Obj(_))) {
            *usage = Some(u.clone());
        }
        let Some(choice) = j.get("choices").and_then(|c| c.as_arr()).and_then(|c| c.first()) else { return };
        if let Some(f) = choice.str_of("finish_reason") {
            *finish = Some(f.to_string());
        }
        let Some(d) = choice.get("delta").or_else(|| choice.get("message")) else { return };
        self.events += 1;
        if let Some(r) = d.str_of("reasoning_content").or_else(|| d.str_of("reasoning")).filter(|s| !s.is_empty()) {
            self.reason(r);
        }
        if let Some(c) = d.str_of("content").filter(|s| !s.is_empty()) {
            self.content(c);
        }
        for tc in d.get("tool_calls").and_then(|t| t.as_arr()).unwrap_or(&[]) {
            self.call_delta(tc);
        }
    }
}

fn stop_on(cancel: &Arc<AtomicBool>) -> Stop {
    let c = Arc::clone(cancel);
    Box::new(move || c.load(Ordering::Relaxed))
}

/// A short question on the side, not shown in the chat: no thinking, no tools, no streaming.
pub fn ask(r: &Remote, messages: &[ChatMessage], tools: Option<&str>, most: usize, stop: Stop) -> Option<String> {
    let t = parse_url(&r.url).ok()?;
    let params = GenParams { temp: 0.0, no_tools: true, ..GenParams::for_effort(Effort::Off, most) };
    let mut res = request(&t, "POST", "/chat/completions", &r.key, Some(&body_json(r, messages, &params, tools, true, false)), Duration::from_secs(60), Some(stop)).ok()?;
    if res.status != 200 {
        return None;
    }
    let j = json::parse(&read_all(&mut res.body).ok()?).ok()?;
    let text = j.get("choices")?.as_arr()?.first()?.get("message")?.str_of("content")?;
    Some(text.rsplit("</think>").next().unwrap_or("").trim().to_string())
}

/// Runs one model turn on the server and streams it to the app like a local turn.
pub fn turn(r: &Remote, id: &str, messages: &[ChatMessage], params: &GenParams, tools: Option<&str>, cancel: &Arc<AtomicBool>) -> Result<Turn, String> {
    let start = Instant::now();
    let t = parse_url(&r.url)?;
    let guess = messages.iter().map(|m| m.content.len() + m.reasoning.len()).sum::<usize>() / 4 + tools.map(|t| t.len() / 4).unwrap_or(0);
    ipc::send(&Json::obj().set("type", "gen_start").set("id", id).set("prompt_tokens", guess).set("prefilled_tokens", 0));
    let mut resp = None;
    for full in [true, false] {
        if cancel.load(Ordering::Relaxed) {
            break;
        }
        let mut res = match request(&t, "POST", "/chat/completions", &r.key, Some(&body_json(r, messages, params, tools, full, true)), IDLE_TIMEOUT, Some(stop_on(cancel))) {
            Ok(res) => res,
            Err(_) if cancel.load(Ordering::Relaxed) => break,
            Err(e) => return Err(e),
        };
        if res.status == 200 {
            resp = Some(res);
            break;
        }
        let text = read_all(&mut res.body).unwrap_or_default();
        if too_long(res.status, &text) {
            if params.fold {
                return Ok(runtime::filled(id, guess));
            }
            return Err(format!("{TOO_LONG} ({}). Compact the chat to keep going, or start a new chat.", server_error(res.status, &text).split(": ").skip(1).collect::<Vec<_>>().join(": ").trim()));
        }
        if !(full && matches!(res.status, 400 | 422)) {
            return Err(server_error(res.status, &text));
        }
        ipc::log("info", format!("model server refused the request ({}); retrying without optional fields: {}", res.status, text.chars().take(200).collect::<String>()));
    }
    let mut em = Em::new(id);
    let (mut finish, mut usage) = (None, None);
    let mut first: Option<Instant> = None;
    let mut cancelled = cancel.load(Ordering::Relaxed);
    if let Some(mut res) = resp {
        if res.content_type.contains("event-stream") {
            let mut rd = BufReader::new(&mut res.body);
            let mut data = String::new();
            loop {
                let mut line = Vec::new();
                match rd.read_until(b'\n', &mut line) {
                    Ok(0) => break,
                    Ok(_) => {}
                    Err(e) => {
                        if cancel.load(Ordering::Relaxed) {
                            break;
                        }
                        if em.events == 0 {
                            return Err(io_msg(&e));
                        }
                        ipc::log("error", format!("model server stream ended early: {e}"));
                        break;
                    }
                }
                let line = String::from_utf8_lossy(&line);
                let line = line.trim_end_matches(['\r', '\n']);
                if let Some(d) = line.strip_prefix("data:") {
                    if !data.is_empty() {
                        data.push('\n');
                    }
                    data.push_str(d.strip_prefix(' ').unwrap_or(d));
                    continue;
                }
                if !line.is_empty() {
                    continue;
                }
                let ev = std::mem::take(&mut data);
                if ev.trim() == "[DONE]" {
                    break;
                }
                if ev.is_empty() {
                    continue;
                }
                match json::parse(&ev) {
                    Ok(j) => {
                        if let Some(e) = j.get("error") {
                            return Err(format!("The model server stopped with an error: {}", e.str_of("message").map(str::to_string).unwrap_or_else(|| e.to_string())));
                        }
                        first.get_or_insert_with(Instant::now);
                        em.chunk(&j, &mut finish, &mut usage);
                    }
                    Err(_) => ipc::log("error", format!("model server sent a bad stream event: {}", ev.chars().take(120).collect::<String>())),
                }
            }
        } else {
            match read_all(&mut res.body).and_then(|text| json::parse(&text).map_err(|_| "The model server's answer isn't JSON.".to_string())) {
                Ok(j) => {
                    first = Some(Instant::now());
                    em.chunk(&j, &mut finish, &mut usage);
                }
                Err(_) if cancel.load(Ordering::Relaxed) => {}
                Err(e) => return Err(e),
            }
        }
        cancelled = cancel.load(Ordering::Relaxed);
    }
    let calls = em.finish();
    let first = first.unwrap_or_else(Instant::now);
    let u = usage.unwrap_or(Json::Null);
    let n = u.num_of("completion_tokens").map(|v| v as usize).unwrap_or(em.events);
    let prompt = u.num_of("prompt_tokens").map(|v| v as usize).unwrap_or(guess);
    let reused = u.get("prompt_tokens_details").and_then(|d| d.num_of("cached_tokens")).map(|v| v as usize).unwrap_or(0);
    Ok(Turn {
        text: em.text,
        reasoning: em.reasoning,
        calls,
        n,
        cancelled,
        full: !cancelled && finish.as_deref() == Some("length") && params.max_tokens == usize::MAX,
        prompt,
        reused,
        ttft_ms: first.duration_since(start).as_secs_f64() * 1000.0,
        secs: first.elapsed().as_secs_f64(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn urls() {
        let t = parse_url("http://192.168.1.20:8094/v1").unwrap();
        assert_eq!((t.host.as_str(), t.port, t.base.as_str()), ("192.168.1.20", 8094, "/v1"));
        let t = parse_url("192.168.1.20:8094").unwrap();
        assert_eq!((t.port, t.base.as_str()), (8094, "/v1"));
        let t = parse_url("http://box.lan/api/v1/").unwrap();
        assert_eq!((t.port, t.base.as_str()), (80, "/api/v1"));
        let t = parse_url("http://[::1]:9000/v1").unwrap();
        assert_eq!((t.host.as_str(), t.port), ("[::1]", 9000));
        assert!(parse_url("https://api.example.com/v1").is_err());
        assert!(parse_url("http://host:notaport/v1").is_err());
    }

    #[test]
    fn history() {
        let mut a = ChatMessage::new("assistant", "");
        a.tool_calls.push(ToolCall { name: "read".into(), args: vec![("path".into(), "a.txt".into()), ("limit".into(), "20".into())] });
        let msgs = vec![ChatMessage::new("system", "one"), ChatMessage::new("system", "two"), ChatMessage::new("user", "hi"), a, ChatMessage::new("tool", "file text"), ChatMessage::new("tool", "orphan")];
        let j = to_openai(&msgs);
        let arr = j.as_arr().unwrap();
        assert_eq!(arr.len(), 5);
        assert_eq!(arr[0].str_of("content"), Some("one\n\ntwo"));
        let call = &arr[2].get("tool_calls").unwrap().as_arr().unwrap()[0];
        let args = json::parse(call.get("function").unwrap().str_of("arguments").unwrap()).unwrap();
        assert_eq!(args.num_of("limit"), Some(20.0));
        assert_eq!(arr[3].str_of("tool_call_id"), call.str_of("id"));
        assert_eq!(arr[4].str_of("role"), Some("user"));
    }

    #[test]
    fn stopped_calls_get_a_result() {
        let mut a = ChatMessage::new("assistant", "");
        for app in ["one", "two"] {
            a.tool_calls.push(ToolCall { name: "computer".into(), args: vec![("app".into(), app.into())] });
        }
        let j = to_openai(&[ChatMessage::new("user", "go"), a, ChatMessage::new("tool", "ok"), ChatMessage::new("user", "no, stop")]);
        let roles: Vec<&str> = j.as_arr().unwrap().iter().map(|m| m.str_of("role").unwrap()).collect();
        assert_eq!(roles, ["user", "assistant", "tool", "tool", "user"]);
    }

    #[test]
    fn overflow_errors() {
        assert!(too_long(400, r#"{"error":{"message":"This model's maximum context length is 262144 tokens. However, you requested 500000 tokens."}}"#));
        assert!(too_long(400, r#"{"error":{"code":400,"message":"the request exceeds the available context size, try increasing it","type":"exceed_context_size_error"}}"#));
        assert!(too_long(400, r#"{"error":{"code":"context_length_exceeded"}}"#));
        assert!(!too_long(400, r#"{"error":{"message":"Unrecognized request argument: top_k"}}"#));
        assert!(!too_long(503, r#"{"error":{"message":"context is loading"}}"#));
    }

    #[test]
    fn inline_tags() {
        let mut em = Em::new("t");
        for piece in ["<thi", "nk>pondering</th", "ink>Hello ", "<tool_", "call>\n{\"name\": \"read\", \"arguments\": {\"path\": \"x\"}}\n</tool_call>"] {
            em.content(piece);
        }
        let calls = em.finish();
        assert_eq!(em.reasoning, "pondering");
        assert_eq!(em.text, "Hello ");
        assert_eq!(calls.len(), 1);
        assert_eq!(calls[0].name, "read");
        assert_eq!(calls[0].args, vec![("path".to_string(), "x".to_string())]);
    }
}
