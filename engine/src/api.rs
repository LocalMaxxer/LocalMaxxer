// OpenAI-compatible HTTP api (`lmx-engine api`), hand-rolled HTTP/1.1 on std::net.
use crate::json::Json;
use crate::runtime;
use crate::tokenizer::{self, ChatMessage};
use std::io::{ErrorKind, Read, Write};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_HEAD: usize = 64 * 1024;
const MAX_BODY: usize = 32 * 1024 * 1024;
const MAX_CONNS: usize = 32;
const IO_WAIT: Duration = Duration::from_secs(30);
const SLOT_WAIT: Duration = Duration::from_secs(60);
const KEEPALIVE: Duration = Duration::from_secs(15);
const TICK: Duration = Duration::from_millis(250);
// The runtime may start an answer over while it has at most this many tokens (`Out::strays`).
const HOLD: usize = 72;

/// What `lmx-engine api` was asked for.
#[derive(Debug, PartialEq)]
pub struct Options {
    pub port: u16,
    pub model: Option<String>,
    /// The version of `model` to load. None leaves the choice to the engine.
    pub variant: Option<String>,
    pub context: usize,
    pub idle_mins: u64,
    pub parent: Option<u32>,
}

pub fn options(args: &[String], env: impl Fn(&str) -> Option<String>) -> Result<Options, String> {
    let text = |name: &str| env(name).filter(|s| !s.is_empty());
    let mut o = Options {
        port: env("LMX_API_PORT").and_then(|v| v.parse().ok()).unwrap_or(8787),
        model: text("LMX_API_MODEL"),
        variant: None,
        context: crate::DEFAULT_CONTEXT,
        idle_mins: env("LMX_API_IDLE_MINS").and_then(|v| v.parse().ok()).unwrap_or(15),
        parent: None,
    };
    let mut it = args.iter();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--port" => o.port = it.next().and_then(|v| v.parse().ok()).unwrap_or(o.port),
            "--model" => o.model = it.next().cloned().filter(|s| !s.is_empty()),
            "--variant" => o.variant = it.next().cloned().filter(|s| !s.is_empty()),
            "--context" => o.context = it.next().and_then(|v| v.parse().ok()).unwrap_or(o.context).clamp(2048, 1 << 20),
            "--idle-mins" => o.idle_mins = it.next().and_then(|v| v.parse().ok()).unwrap_or(o.idle_mins),
            "--parent-pid" => o.parent = it.next().and_then(|v| v.parse().ok()).or(o.parent),
            other => return Err(format!("usage: lmx-engine api [--port 8787] [--model <id>] [--variant <id>] [--context N] [--idle-mins 15] [--parent-pid N] (unknown '{other}')")),
        }
    }
    // The variable belongs to LMX_API_MODEL, not to another model from the command line.
    if o.variant.is_none() && text("LMX_API_MODEL").is_none_or(|m| Some(m) == o.model) {
        o.variant = text("LMX_API_VARIANT");
    }
    if o.variant.is_some() && o.model.is_none() {
        return Err("a version (--variant or LMX_API_VARIANT) needs a model (--model or LMX_API_MODEL)".into());
    }
    Ok(o)
}

pub struct Api {
    state: crate::Shared,
    model: Option<String>,
    variant: Option<String>,
    context: usize,
    busy: Mutex<bool>,
    freed: Condvar,
}

impl Api {
    fn new(model: Option<&str>, variant: Option<&str>, context: usize) -> Api {
        Api { state: Arc::new(Mutex::new(crate::State::default())), model: model.map(str::to_string), variant: variant.map(str::to_string), context, busy: Mutex::new(false), freed: Condvar::new() }
    }

    /// The version that was asked for, if it was asked for this model.
    fn variant_of(&self, model: &str) -> Option<&str> {
        self.variant.as_deref().filter(|_| self.model.as_deref() == Some(model))
    }

    fn busy(&self) -> MutexGuard<'_, bool> {
        self.busy.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub fn run(o: &Options) {
    let port = o.port;
    crate::ipc::API.store(true, Ordering::Relaxed);
    if let Some(Err(f)) = o.model.as_deref().map(|m| usable(m).and_then(|_| installed(m, o.variant.as_deref()))) {
        eprintln!("{}", f.message);
        std::process::exit(1);
    }
    crate::pool::init(crate::compute_threads());
    let api = Arc::new(Api::new(o.model.as_deref(), o.variant.as_deref(), o.context));
    crate::lock(&api.state).idle_unload_secs = o.idle_mins.saturating_mul(60);
    crate::spawn_idle_watch(Arc::clone(&api.state));
    crate::ensure_hw(&api.state);
    let listener = TcpListener::bind(("127.0.0.1", port)).unwrap_or_else(|e| {
        eprintln!("cannot bind 127.0.0.1:{port}: {e}");
        std::process::exit(1);
    });
    log(format!("lmx-engine {} api listening on http://127.0.0.1:{port}/v1", crate::VERSION));
    for stream in listener.incoming() {
        let api = Arc::clone(&api);
        if let Err(e) = stream.and_then(|s| std::thread::Builder::new().spawn(move || handle_conn(s, &api))) {
            log(format!("connection failed: {e}"));
            std::thread::sleep(TICK);
        }
    }
}

fn log(msg: impl AsRef<str>) {
    crate::ipc::log("info", msg);
}

// ---------- http ----------

#[derive(Debug)]
struct Fail {
    status: u16,
    code: Option<&'static str>,
    headers: &'static str,
    message: String,
}

fn fail(status: u16, message: impl Into<String>) -> Fail {
    let headers = if status == 503 { "Retry-After: 5\r\n" } else { "" };
    Fail { status, code: None, headers, message: message.into() }
}

impl Fail {
    fn json(&self) -> String {
        let kind = if self.status < 500 { "invalid_request_error" } else { "server_error" };
        Json::obj().set("error", Json::obj().set("message", self.message.as_str()).set("type", kind).set("param", Json::Null).set("code", self.code)).to_string()
    }
}

struct Req {
    method: String,
    path: String,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Req {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.as_str())
    }
}

/// Reads what has arrived. False means the client is gone.
fn read_some(stream: &mut TcpStream, buf: &mut Vec<u8>) -> Result<bool, Fail> {
    let mut chunk = [0u8; 16 * 1024];
    match stream.read(&mut chunk) {
        Ok(n) => {
            buf.extend_from_slice(&chunk[..n]);
            Ok(n > 0)
        }
        Err(e) if e.kind() == ErrorKind::Interrupted => Ok(true),
        Err(e) if matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => Err(fail(408, "the request took too long to arrive")),
        Err(_) => Ok(false),
    }
}

/// Everything up to the body. None means the client left.
fn read_head(stream: &mut TcpStream) -> Result<Option<Req>, Fail> {
    let mut buf = Vec::with_capacity(16 * 1024);
    let end = loop {
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p;
        }
        if buf.len() > MAX_HEAD {
            return Err(fail(431, "the request headers are too large"));
        }
        if !read_some(stream, &mut buf)? {
            return Ok(None);
        }
    };
    let head = String::from_utf8_lossy(&buf[..end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or("").split(' ');
    let (Some(method), Some(target)) = (first.next(), first.next()) else { return Err(fail(400, "bad request line")) };
    let path = target.split('?').next().unwrap_or("").to_string();
    let headers = lines.filter_map(|l| l.split_once(':')).map(|(k, v)| (k.to_ascii_lowercase(), v.trim().to_string())).collect();
    Ok(Some(Req { method: method.to_string(), path, headers, body: buf.split_off(end + 4) }))
}

/// Web pages must not reach the engine: a page always sends its Origin with a POST,
/// and one that points its own host name at 127.0.0.1 still sends that name.
/// An image or a link has no Origin, but browsers mark it with Sec-Fetch-Site.
fn check_local(req: &Req) -> Result<(), Fail> {
    let host = req.header("host").unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
    let page = req.header("origin").is_some() || req.header("sec-fetch-site").map(|s| s != "none").unwrap_or(false);
    if page || !matches!(host.as_str(), "127.0.0.1" | "localhost") {
        return Err(fail(403, "only programs on this computer may use this api, not web pages"));
    }
    Ok(())
}

/// False means the client left.
fn read_body(stream: &mut TcpStream, req: &mut Req) -> Result<bool, Fail> {
    if !req.header("content-type").unwrap_or("").split(';').next().unwrap_or("").trim().eq_ignore_ascii_case("application/json") {
        return Err(fail(415, "the Content-Type must be application/json"));
    }
    let Some(len) = req.header("content-length").filter(|_| req.header("transfer-encoding").is_none()) else {
        return Err(fail(411, "the request needs a Content-Length"));
    };
    let len: usize = len.parse().map_err(|_| fail(400, "bad Content-Length"))?;
    if len > MAX_BODY {
        return Err(fail(413, "the request is too large"));
    }
    if req.body.len() < len && req.header("expect").is_some() {
        let _ = stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n");
    }
    while req.body.len() < len {
        if !read_some(stream, &mut req.body)? {
            return Ok(false);
        }
    }
    req.body.truncate(len);
    Ok(true)
}

fn respond(stream: &mut TcpStream, status: u16, headers: &str, body: &str) {
    let reason = match status {
        200 => "OK",
        400 => "Bad Request",
        403 => "Forbidden",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        411 => "Length Required",
        413 => "Content Too Large",
        415 => "Unsupported Media Type",
        431 => "Request Header Fields Too Large",
        503 => "Service Unavailable",
        _ => "Internal Server Error",
    };
    let head = format!("HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{headers}Connection: close\r\n\r\n", body.len());
    let _ = stream.write_all((head + body).as_bytes());
}

/// Has the client hung up? Bytes after the request are dropped, no reply will read them.
fn gone(stream: &mut TcpStream) -> bool {
    if stream.set_nonblocking(true).is_err() {
        return true;
    }
    let r = stream.read(&mut [0u8; 4096]);
    let _ = stream.set_nonblocking(false);
    match r {
        Ok(n) => n == 0,
        Err(e) => !matches!(e.kind(), ErrorKind::WouldBlock | ErrorKind::Interrupted),
    }
}

/// Closing with unread bytes would reset the connection and could take the reply with it.
fn close(mut stream: TcpStream) {
    let _ = stream.shutdown(Shutdown::Write);
    let _ = stream.set_read_timeout(Some(Duration::from_secs(1)));
    let end = Instant::now() + Duration::from_secs(2);
    while Instant::now() < end && matches!(stream.read(&mut [0u8; 4096]), Ok(n) if n > 0) {}
}

fn handle_conn(mut stream: TcpStream, api: &Arc<Api>) {
    let _ = stream.set_nodelay(true);
    let _ = stream.set_read_timeout(Some(IO_WAIT));
    let _ = stream.set_write_timeout(Some(IO_WAIT));
    // Every open connection holds one Arc, as do the accept loop and a running answer.
    let result = if Arc::strong_count(api) > MAX_CONNS { Err(fail(503, "too many open connections")) } else { catch_unwind(AssertUnwindSafe(|| route(&mut stream, api))).unwrap_or_else(|_| Err(fail(500, "the engine ran into an internal error"))) };
    if let Err(f) = result {
        respond(&mut stream, f.status, f.headers, &f.json());
    }
    close(stream);
}

fn route(stream: &mut TcpStream, api: &Arc<Api>) -> Result<(), Fail> {
    let Some(mut req) = read_head(stream)? else { return Ok(()) };
    check_local(&req)?;
    let (method, allow) = match req.path.as_str() {
        "/health" | "/v1/models" => ("GET", "Allow: GET\r\n"),
        "/v1/chat/completions" => ("POST", "Allow: POST\r\n"),
        _ => return Err(fail(404, format!("there is no {}", req.path))),
    };
    if req.method != method {
        return Err(Fail { headers: allow, ..fail(405, format!("use {method} for {}", req.path)) });
    }
    match req.path.as_str() {
        "/health" => respond(stream, 200, "", r#"{"status":"ok"}"#),
        "/v1/models" => respond(stream, 200, "", &models_json()),
        _ => {
            if read_body(stream, &mut req)? {
                chat(stream, &req.body, api)?;
            }
        }
    }
    Ok(())
}

// ---------- request ----------

fn models_json() -> String {
    let data: Vec<Json> = crate::catalog::MODELS
        .iter()
        .map(|m| {
            Json::obj()
                .set("id", m.id)
                .set("object", "model")
                .set("created", 0u64)
                .set("owned_by", "localmaxxer")
                .set("downloaded", runtime::find_model_file(m.id).is_some())
                .set("max_context", m.max_context)
        })
        .collect();
    Json::obj().set("object", "list").set("data", data).to_string()
}

/// Checked before `load`, which lets go of the loaded model first.
fn usable(id: &str) -> Result<(), Fail> {
    let why = if !crate::catalog::MODELS.iter().any(|m| m.id == id) {
        "does not exist, see /v1/models"
    } else if runtime::find_model_file(id).is_none() {
        "is not downloaded yet"
    } else {
        return Ok(());
    };
    Err(Fail { code: Some("model_not_found"), ..fail(404, format!("the model '{id}' {why}")) })
}

/// A version goes by its catalog id or by its folder, as the app names one added from Hugging Face.
fn installed(id: &str, variant: Option<&str>) -> Result<(), Fail> {
    let folder = |v: &str| runtime::find_variant(id, Some(v)).is_some_and(|p| p.parent().and_then(|d| d.file_name()).is_some_and(|d| d == v));
    match variant {
        Some(v) if runtime::variant_for(id, v).as_deref() != Some(v) && !folder(v) => Err(fail(404, format!("the model '{id}' has no downloaded version '{v}'"))),
        _ => Ok(()),
    }
}

struct Ask {
    model: Option<String>,
    messages: Vec<ChatMessage>,
    max_tokens: usize,
    temp: Option<f64>,
    top_p: Option<f64>,
    stream: bool,
    include_usage: bool,
    tools: Option<Tools>,
}

/// A missing or null field is None, a wrong type is an error.
fn field<'a, T>(body: &'a Json, key: &str, what: &str, get: impl Fn(&'a Json) -> Option<T>) -> Result<Option<T>, Fail> {
    match body.get(key) {
        None | Some(Json::Null) => Ok(None),
        Some(v) => get(v).map(Some).ok_or_else(|| fail(400, format!("'{key}' must be {what}"))),
    }
}

fn ask_of(body: &Json) -> Result<Ask, Fail> {
    let num = |key: &str| field(body, key, "a number", Json::as_f64);
    if num("n")?.map(|n| n != 1.0).unwrap_or(false) {
        return Err(fail(400, "only one answer per request is supported ('n' must be 1)"));
    }
    if body.get("response_format").and_then(|f| f.str_of("type")).map(|t| t != "text").unwrap_or(false) {
        return Err(fail(400, "only the response_format 'text' is supported"));
    }
    if !matches!(body.get("stop"), None | Some(Json::Null)) {
        log("'stop' is not supported and was ignored");
    }
    let max = num("max_completion_tokens")?.or(num("max_tokens")?);
    if max.map(|m| m < 1.0).unwrap_or(false) {
        return Err(fail(400, "'max_tokens' must be at least 1"));
    }
    Ok(Ask {
        model: field(body, "model", "a string", Json::as_str)?.map(str::to_string),
        messages: messages_of(body)?,
        max_tokens: max.map(|m| m as usize).unwrap_or(usize::MAX),
        temp: num("temperature")?,
        top_p: num("top_p")?,
        stream: field(body, "stream", "true or false", Json::as_bool)?.unwrap_or(false),
        include_usage: body.get("stream_options").and_then(|o| o.bool_of("include_usage")).unwrap_or(false),
        tools: tools_of(body)?,
    })
}

/// OpenAI messages -> internal ChatMessage. OpenAI sends content as string or
/// array of parts; tool_calls as {id, function:{name, arguments:<json string>}}.
fn messages_of(body: &Json) -> Result<Vec<ChatMessage>, Fail> {
    let list = field(body, "messages", "a list", Json::as_arr)?.unwrap_or(&[]);
    if list.is_empty() {
        return Err(fail(400, "'messages' is missing or empty"));
    }
    let mut out = Vec::new();
    // Call ids of the last assistant message, and the places of the results that follow it.
    let (mut asked, mut ranks) = (Vec::new(), Vec::new());
    for m in list {
        let role = match m.str_of("role") {
            Some("developer") => "system",
            Some(r @ ("system" | "user" | "assistant" | "tool")) => r,
            _ => return Err(fail(400, "every message needs a role: system, developer, user, assistant or tool")),
        };
        let content = match m.get("content") {
            None | Some(Json::Null) => String::new(),
            Some(Json::Str(s)) => s.clone(),
            Some(Json::Arr(parts)) => {
                let texts: Option<Vec<&str>> = parts.iter().map(|p| p.str_of("text").filter(|_| p.str_of("type") == Some("text"))).collect();
                texts.ok_or_else(|| fail(400, "only text content is supported"))?.join("\n")
            }
            Some(_) => return Err(fail(400, "'content' must be a string or a list of text parts")),
        };
        let mut cm = ChatMessage::new(role, content);
        let mut ids = Vec::new();
        for c in m.get("tool_calls").and_then(|c| c.as_arr()).unwrap_or(&[]) {
            let Some(func) = c.get("function") else { continue };
            let Some(name) = func.str_of("name") else { continue };
            let mut args = Vec::new();
            if let Ok(Json::Obj(kv)) = crate::json::parse(func.str_of("arguments").unwrap_or("{}")) {
                for (k, v) in kv {
                    args.push((k, match v {
                        Json::Str(s) => s,
                        other => spaced(&other),
                    }));
                }
            }
            cm.tool_calls.push(tokenizer::ToolCall { name: name.to_string(), args });
            ids.push(c.str_of("id"));
        }
        if role == "tool" {
            // The engine matches results to calls by position only.
            let rank = m.str_of("tool_call_id").and_then(|id| asked.iter().position(|a| *a == Some(id))).unwrap_or(usize::MAX);
            let at = ranks.partition_point(|r| *r <= rank);
            out.insert(out.len() - ranks.len() + at, cm);
            ranks.insert(at, rank);
        } else {
            (asked, ranks) = (ids, Vec::new());
            out.push(cm);
        }
    }
    Ok(out)
}

// ---------- tools ----------

/// The client's tools: the lines for the model, and the parameter schemas that type its calls.
struct Tools {
    lines: Arc<str>,
    schemas: Vec<(String, Json)>,
}

/// Json with `, ` and `: ` as Python's `json.dumps` writes it, the form models are trained on.
fn spaced(j: &Json) -> String {
    match j {
        Json::Arr(a) => format!("[{}]", a.iter().map(spaced).collect::<Vec<_>>().join(", ")),
        Json::Obj(m) => object(m.iter().map(|(k, v)| (k.as_str(), spaced(v)))),
        other => other.to_string(),
    }
}

/// A spaced object from values that are JSON text already.
fn object<'a>(pairs: impl Iterator<Item = (&'a str, String)>) -> String {
    format!("{{{}}}", pairs.map(|(k, v)| format!("{}: {v}", Json::from(k))).collect::<Vec<_>>().join(", "))
}

fn tools_of(body: &Json) -> Result<Option<Tools>, Fail> {
    let (mut lines, mut schemas) = (String::new(), Vec::new());
    for t in field(body, "tools", "a list", Json::as_arr)?.unwrap_or(&[]) {
        let func = t.get("function").filter(|_| t.str_of("type") == Some("function"));
        let named = func.and_then(|f| f.str_of("name").filter(|n| !n.is_empty()).map(|n| (f, n)));
        let Some((func, name)) = named else { return Err(fail(400, "every tool needs the type 'function' and a function with a name")) };
        let kept = ["name", "description", "parameters"].iter().filter_map(|k| Some((k.to_string(), func.get(k).filter(|v| **v != Json::Null)?.clone()))).collect();
        lines.push_str(&spaced(&Json::obj().set("type", "function").set("function", Json::Obj(kept))));
        lines.push('\n');
        schemas.push((name.to_string(), func.get("parameters").cloned().unwrap_or(Json::Null)));
    }
    let off = match body.get("tool_choice") {
        None | Some(Json::Null) => false,
        Some(Json::Str(s)) if s == "auto" => false,
        Some(Json::Str(s)) if s == "none" => true,
        Some(c) if c.as_str() == Some("required") || c.str_of("type") == Some("function") && c.get("function").and_then(|f| f.str_of("name")).is_some() => {
            log("'tool_choice' cannot force a call and was treated as 'auto'");
            false
        }
        Some(_) => return Err(fail(400, "'tool_choice' must be 'none', 'auto', 'required' or name a function")),
    };
    Ok((!off && !lines.is_empty()).then(|| Tools { lines: lines.into(), schemas }))
}

/// The types a parameter's schema allows.
fn types_of<'a>(schema: &'a Json, out: &mut Vec<&'a str>) {
    match schema.get("type") {
        Some(Json::Str(t)) => out.push(t),
        Some(Json::Arr(a)) => out.extend(a.iter().filter_map(Json::as_str)),
        _ => {}
    }
    for key in ["anyOf", "oneOf", "allOf"] {
        schema.get(key).and_then(Json::as_arr).unwrap_or(&[]).iter().for_each(|s| types_of(s, out));
    }
}

/// The parser also takes `007`, `1.` and `-.5`, which a client's would not.
fn strict_numbers(json: &str) -> bool {
    let b = json.as_bytes();
    let digit = |i: usize| b.get(i).map(u8::is_ascii_digit).unwrap_or(false);
    let (mut quoted, mut escaped) = (false, false);
    b.iter().enumerate().all(|(i, &c)| {
        if quoted {
            quoted = escaped || c != b'"';
            escaped = !escaped && c == b'\\';
            return true;
        }
        quoted = c == b'"';
        let before = |n: usize| i.checked_sub(n).map(|j| b[j]);
        let starts = match before(1) {
            Some(b'-') => !matches!(before(2), Some(b'e' | b'E')),
            Some(p) => !(p.is_ascii_digit() || matches!(p, b'.' | b'e' | b'E' | b'+')),
            None => true,
        };
        match c {
            b'.' => i > 0 && digit(i - 1) && digit(i + 1),
            b'-' => digit(i + 1),
            b'0' => !(starts && digit(i + 1)),
            _ => true,
        }
    })
}

/// The parser also takes `\u+041`.
fn strict_escapes(json: &str) -> bool {
    let b = json.as_bytes();
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'\\' {
            if b.get(i + 1) == Some(&b'u') && !b.get(i + 2..i + 6).map(|h| h.iter().all(u8::is_ascii_hexdigit)).unwrap_or(false) {
                return false;
            }
            i += 1;
        }
        i += 1;
    }
    true
}

/// `raw` as JSON text, kept as written where it can be: an f64 would round long integers.
fn json_text(raw: &str) -> Option<(Json, String)> {
    let raw = raw.trim();
    let v = crate::json::parse(raw).ok().filter(|_| strict_escapes(raw))?;
    let text = if strict_numbers(raw) { raw.to_string() } else { spaced(&v) };
    Some((v, text))
}

/// One argument as JSON text. The model wrote a raw string, the schema says what it stands for.
fn arg_json(raw: &str, schema: Option<&Json>) -> String {
    let string = || Json::from(raw).to_string();
    let Some(schema) = schema else { return string() };
    let mut types = Vec::new();
    types_of(schema, &mut types);
    let allows = |t: &str| types.contains(&t);
    if allows("string") {
        if raw == "null" && allows("null") {
            return raw.to_string();
        }
        return match json_text(raw) {
            Some((Json::Obj(_), text)) if allows("object") => text,
            Some((Json::Arr(_), text)) if allows("array") => text,
            _ => string(),
        };
    }
    if types.is_empty() && schema.get("enum").and_then(Json::as_arr).unwrap_or(&[]).iter().any(|v| v.as_str() == Some(raw)) {
        return string();
    }
    let word = raw.trim().to_ascii_lowercase();
    if allows("boolean") && matches!(word.as_str(), "true" | "false") {
        return word;
    }
    json_text(raw).map(|(_, text)| text).unwrap_or_else(string)
}

/// The engine's `calls` as OpenAI `tool_calls`.
fn calls_of(done: &Json, schemas: &[(String, Json)]) -> Vec<Json> {
    let calls = done.get("calls").and_then(Json::as_arr).unwrap_or(&[]);
    let one = |c: &Json| {
        let name = c.str_of("name")?;
        let props = schemas.iter().find(|s| s.0 == name).and_then(|s| s.1.get("properties"));
        let mut args: Vec<(&str, &str)> = Vec::new();
        for pair in c.get("args").and_then(Json::as_arr).unwrap_or(&[]) {
            let Some([Json::Str(k), Json::Str(v)]) = pair.as_arr() else { continue };
            match args.iter_mut().find(|a| a.0 == k) {
                Some(a) => a.1 = v,
                None => args.push((k, v)),
            }
        }
        let args = object(args.into_iter().map(|(k, v)| (k, arg_json(v, props.and_then(|p| p.get(k))))));
        Some(Json::obj().set("id", new_id("call_")).set("type", "function").set("function", Json::obj().set("name", name).set("arguments", args)))
    };
    calls.iter().filter_map(one).collect()
}

// ---------- reply ----------

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!("{prefix}{:x}-{}", now(), NEXT.fetch_add(1, Ordering::Relaxed))
}

/// The engine names a too long chat only in its text.
fn engine_fail(msg: &str) -> Fail {
    if msg.contains("more than the context length of") {
        return Fail { code: Some("context_length_exceeded"), ..fail(400, msg) };
    }
    fail(500, msg)
}

fn finish_of(done: &Json, max_tokens: usize) -> Result<&'static str, Fail> {
    if done.bool_of("cancelled").unwrap_or(false) {
        return Err(fail(500, "the answer was stopped"));
    }
    if done.bool_of("failed").unwrap_or(false) {
        return Err(fail(500, "the graphics card failed while writing the answer"));
    }
    let stats = done.get("stats");
    let full = stats.and_then(|s| s.bool_of("context_full")).unwrap_or(false);
    let tokens = stats.and_then(|s| s.num_of("tokens")).unwrap_or(0.0) as usize;
    Ok(if full || tokens >= max_tokens { "length" } else { "stop" })
}

fn usage_of(done: &Json) -> Json {
    let num = |key: &str| done.get("stats").and_then(|s| s.num_of(key)).unwrap_or(0.0) as u64;
    let (prompt, completion) = (num("prompt_tokens"), num("tokens"));
    Json::obj().set("prompt_tokens", prompt).set("completion_tokens", completion).set("total_tokens", prompt + completion)
}

/// One answer, built from the engine's events: `take` each event, then `chunks`
/// for what a stream can send now, or `whole` once `finish` is set.
struct Reply {
    id: String,
    model: String,
    created: u64,
    max_tokens: usize,
    hold: usize,
    begun: bool,
    seen: usize,
    text: String,
    sent: usize,
    finish: Option<&'static str>,
    usage: Json,
    include_usage: bool,
    schemas: Vec<(String, Json)>,
    calls: Vec<Json>,
}

impl Reply {
    /// `hold`: how many tokens the engine may still take back. A stream cannot, so it waits for more.
    fn new(id: &str, model: &str, max_tokens: usize, hold: usize) -> Reply {
        Reply { id: id.to_string(), model: model.to_string(), created: now(), max_tokens, hold, begun: false, seen: 0, text: String::new(), sent: 0, finish: None, usage: Json::Null, schemas: Vec::new(), calls: Vec::new(), include_usage: false }
    }

    fn take(&mut self, ev: &Json) -> Result<(), Fail> {
        match ev.str_of("type").unwrap_or("") {
            "gen_start" => self.begun = true,
            "tokens" if !ev.bool_of("think").unwrap_or(false) => {
                // `redo` replaces the text so far. What a stream has sent stays, the new text follows it.
                if ev.bool_of("redo").unwrap_or(false) {
                    if self.sent == 0 {
                        self.text.clear();
                        self.seen = 0;
                    } else {
                        self.text.push_str("\n\n");
                    }
                }
                self.text.push_str(ev.str_of("text").unwrap_or(""));
                self.seen += ev.num_of("count").unwrap_or(0.0) as usize;
            }
            "done" => {
                // The final version of the answer. What a stream has sent must still be its start.
                if let Some(t) = ev.str_of("text").filter(|t| t.starts_with(&self.text[..self.sent])) {
                    self.text = t.to_string();
                }
                let mut finish = finish_of(ev, self.max_tokens)?;
                self.calls = calls_of(ev, &self.schemas);
                if !self.calls.is_empty() {
                    finish = "tool_calls";
                } else if ev.bool_of("cut").unwrap_or(false) && finish != "length" {
                    return Err(fail(500, "the model's tool call was incomplete or unreadable"));
                }
                self.finish = Some(finish);
                self.usage = usage_of(ev);
            }
            "error" => return Err(engine_fail(ev.str_of("message").unwrap_or("the engine failed"))),
            _ => {}
        }
        Ok(())
    }

    fn chunk(&self, delta: Json, finish: Option<&str>) -> String {
        let choice = Json::obj().set("index", 0).set("delta", delta).set("finish_reason", finish);
        let body = Json::obj().set("id", &self.id).set("object", "chat.completion.chunk").set("created", self.created).set("model", &self.model).set("choices", vec![choice]);
        format!("data: {body}\n\n")
    }

    /// Only white space beside calls is no answer.
    fn blank(&self, text: &str) -> bool {
        !self.calls.is_empty() && text.trim().is_empty()
    }

    fn chunks(&mut self) -> String {
        let mut out = String::new();
        if self.text.len() > self.sent && !self.blank(&self.text[self.sent..]) && (self.seen > self.hold || self.finish.is_some()) {
            let mut delta = Json::obj();
            if self.sent == 0 {
                delta.push("role", "assistant");
            }
            delta.push("content", &self.text[self.sent..]);
            self.sent = self.text.len();
            out.push_str(&self.chunk(delta, None));
        }
        if self.finish.is_some() {
            if !self.calls.is_empty() {
                let mut delta = Json::obj();
                if self.sent == 0 {
                    delta.push("role", "assistant");
                }
                let mut calls = self.calls.clone();
                for (i, c) in calls.iter_mut().enumerate() {
                    if let Json::Obj(m) = c {
                        m.insert(0, ("index".to_string(), i.into()));
                    }
                }
                delta.push("tool_calls", calls);
                out.push_str(&self.chunk(delta, None));
            }
            out.push_str(&self.chunk(Json::obj(), self.finish));
            if self.include_usage {
                let body = Json::obj().set("id", &self.id).set("object", "chat.completion.chunk").set("created", self.created).set("model", &self.model).set("choices", Vec::<Json>::new()).set("usage", self.usage.clone());
                out.push_str(&format!("data: {body}\n\n"));
            }
            out.push_str("data: [DONE]\n\n");
        }
        out
    }

    fn whole(&self) -> String {
        let content = Some(&self.text).filter(|t| !self.blank(t));
        let mut message = Json::obj().set("role", "assistant").set("content", content);
        if !self.calls.is_empty() {
            message.push("tool_calls", self.calls.clone());
        }
        let choice = Json::obj().set("index", 0).set("message", message).set("finish_reason", self.finish);
        Json::obj().set("id", &self.id).set("object", "chat.completion").set("created", self.created).set("model", &self.model).set("choices", vec![choice]).set("usage", self.usage.clone()).to_string()
    }
}

// ---------- chat ----------

/// The engine writes one answer at a time.
struct Slot(Arc<Api>);

impl Drop for Slot {
    fn drop(&mut self) {
        *self.0.busy() = false;
        self.0.freed.notify_one();
    }
}

/// None means the client left while waiting.
fn take_slot(api: &Arc<Api>, stream: &mut TcpStream, wait: Duration) -> Result<Option<Slot>, Fail> {
    let end = Instant::now() + wait;
    let mut busy = api.busy();
    while *busy {
        if gone(stream) {
            return Ok(None);
        }
        if Instant::now() >= end {
            return Err(fail(503, "the engine is busy with another request"));
        }
        busy = api.freed.wait_timeout(busy, TICK).unwrap_or_else(|e| e.into_inner()).0;
    }
    *busy = true;
    Ok(Some(Slot(Arc::clone(api))))
}

/// Lives in the generation thread, so the slot is free only when the engine is.
struct Running {
    id: String,
    slot: Slot,
}

impl Drop for Running {
    fn drop(&mut self) {
        crate::ipc::unsubscribe(&self.id);
        let mut s = crate::lock(&self.slot.0.state);
        s.gens.remove(&self.id);
        s.last_activity = Instant::now();
        if std::thread::panicking() {
            crate::unload(&mut s); // its state is unknown now, the next request loads it again
        }
    }
}

/// Stops the generation when the handler ends, whatever the reason.
struct Cancel(Arc<AtomicBool>);

impl Drop for Cancel {
    fn drop(&mut self) {
        self.0.store(true, Ordering::Relaxed);
    }
}

/// What the engine gets, and the reply that reads its events.
fn begin(id: &str, model: &str, max_tokens: usize, deep: bool, (temp, top_p): (Option<f64>, Option<f64>), tools: Option<Tools>) -> (runtime::GenParams, Reply) {
    let mut params = runtime::GenParams::for_effort(tokenizer::Effort::Off, max_tokens);
    if let Some(t) = temp {
        params.temp = t.clamp(0.0, 2.0) as f32;
    }
    if let Some(p) = top_p {
        params.top_p = p.clamp(0.0, 1.0) as f32;
    }
    params.no_tools = true;
    // DeepSeek may rewrite any part of its answer until the end.
    let mut reply = Reply::new(id, model, max_tokens, if deep { usize::MAX } else { HOLD });
    if let Some(t) = tools {
        params.client_tools = Some(t.lines);
        reply.schemas = t.schemas;
    }
    (params, reply)
}

fn chat(stream: &mut TcpStream, body: &[u8], api: &Arc<Api>) -> Result<(), Fail> {
    let text = std::str::from_utf8(body).map_err(|_| fail(400, "the body is not UTF-8"))?;
    let ask = ask_of(&crate::json::parse(text).map_err(|e| fail(400, format!("bad json: {e}")))?)?;
    let loaded = || crate::lock(&api.state).model.as_ref().map(|m| m.id.clone());
    let model = ask.model.or_else(|| api.model.clone()).or_else(loaded).ok_or_else(|| fail(400, "'model' is missing, see /v1/models"))?;
    usable(&model)?;
    let Some(slot) = take_slot(api, stream, SLOT_WAIT)? else { return Ok(()) };

    // Keeps the idle watch away until the generation is listed in `gens`.
    crate::lock(&api.state).last_activity = Instant::now();
    crate::load(&api.state, &model, api.context, api.variant_of(&model), true).map_err(|e| fail(500, e))?;
    if gone(stream) {
        return Ok(()); // loading cannot be interrupted
    }
    let id = new_id("chatcmpl-");
    let cancel = Cancel(Arc::new(AtomicBool::new(false)));
    let engine = {
        let mut s = crate::lock(&api.state);
        let Some(engine) = s.model.as_ref().map(|m| Arc::clone(&m.engine)) else { return Err(fail(500, "the model could not be loaded")) };
        s.gens.insert(id.clone(), Arc::clone(&cancel.0));
        engine
    };
    let running = Running { id: id.clone(), slot };
    let max_tokens = ask.max_tokens.min(api.context);
    let (params, mut reply) = begin(&id, &model, max_tokens, engine.deep.is_some(), (ask.temp, ask.top_p), ask.tools);
    reply.include_usage = ask.include_usage;
    let rx = crate::ipc::subscribe(&id);
    let (messages, flag) = (ask.messages, Arc::clone(&cancel.0));
    let run = move || {
        let _running = running;
        runtime::await_warm(&flag);
        runtime::generate(engine, id, messages, params, flag);
    };
    std::thread::Builder::new().spawn(run).map_err(|e| fail(500, format!("cannot start the answer: {e}")))?;
    answer(stream, &rx, reply, ask.stream)
}

const SSE_HEAD: &str = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";

/// Passes the events on until the answer is complete or the client leaves.
/// The status line waits for the first output, so an early error still gets its own status.
fn answer(stream: &mut TcpStream, rx: &Receiver<Json>, mut reply: Reply, streaming: bool) -> Result<(), Fail> {
    let mut open = false;
    let (mut looked, mut wrote) = (Instant::now(), Instant::now());
    loop {
        let step = match rx.recv_timeout(TICK) {
            Ok(ev) => reply.take(&ev),
            Err(RecvTimeoutError::Timeout) => Ok(()),
            Err(RecvTimeoutError::Disconnected) => Err(fail(500, "the engine stopped in the middle of the answer")),
        };
        if looked.elapsed() >= TICK {
            if gone(stream) {
                return Ok(());
            }
            looked = Instant::now();
        }
        if let Err(f) = step {
            if !open {
                return Err(f);
            }
            let _ = stream.write_all(format!("data: {}\n\n", f.json()).as_bytes());
            return Ok(());
        }
        if !streaming {
            if reply.finish.is_some() {
                respond(stream, 200, "", &reply.whole());
                return Ok(());
            }
            continue;
        }
        let mut out = reply.chunks();
        if out.is_empty() && reply.begun && wrote.elapsed() >= KEEPALIVE {
            out.push_str(": keepalive\n\n");
        }
        if out.is_empty() {
            continue;
        }
        if !open {
            out.insert_str(0, SSE_HEAD);
            open = true;
        }
        if stream.write_all(out.as_bytes()).is_err() || reply.finish.is_some() {
            return Ok(());
        }
        wrote = Instant::now();
    }
}

#[cfg(test)]
mod option_tests {
    use super::*;

    fn read(args: &str, env: &[(&str, &str)]) -> Result<Options, String> {
        let args: Vec<String> = args.split_whitespace().map(str::to_string).collect();
        options(&args, |name| env.iter().find(|(k, _)| *k == name).map(|(_, v)| v.to_string()))
    }

    fn pick(args: &str, env: &[(&str, &str)]) -> (Option<String>, Option<String>) {
        let o = read(args, env).unwrap();
        (o.model, o.variant)
    }

    #[test]
    fn options_come_from_arguments_then_variables() {
        assert_eq!(read("", &[]).unwrap(), Options { port: 8787, model: None, variant: None, context: 32768, idle_mins: 15, parent: None });
        let all = read("--port 9000 --model a --variant q4 --context 1 --idle-mins 0 --parent-pid 7", &[("LMX_API_PORT", "1"), ("LMX_API_MODEL", "b"), ("LMX_API_VARIANT", "q8"), ("LMX_API_IDLE_MINS", "3")]).unwrap();
        assert_eq!(all, Options { port: 9000, model: Some("a".into()), variant: Some("q4".into()), context: 2048, idle_mins: 0, parent: Some(7) });
        assert!(read("--nope", &[]).unwrap_err().contains("[--variant <id>]"));
    }

    #[test]
    fn a_version_belongs_to_its_model() {
        let some = |s: &str| Some(s.to_string());
        let env = [("LMX_API_MODEL", "a"), ("LMX_API_VARIANT", "q4")];
        assert_eq!(pick("", &env), (some("a"), some("q4")));
        assert_eq!(pick("--model a", &env), (some("a"), some("q4")));
        assert_eq!(pick("--model b", &env), (some("b"), None));
        assert_eq!(pick("--variant q8", &env), (some("a"), some("q8")));
        assert_eq!(pick("--model b", &env[1..]), (some("b"), some("q4")));
        assert!(read("--variant q4", &[]).unwrap_err().contains("needs a model"));
        assert!(read("", &env[1..]).unwrap_err().contains("needs a model"));
        let api = Api::new(Some("a"), Some("q4"), 4096);
        assert_eq!((api.variant_of("a"), api.variant_of("b")), (Some("q4"), None));
        assert_eq!(Api::new(Some("a"), None, 4096).variant_of("a"), None);
    }

    /// Runs itself again, because the models folder is a variable of the whole process.
    #[test]
    fn only_a_downloaded_version_is_taken() {
        const NAME: &str = "api::option_tests::only_a_downloaded_version_is_taken";
        const ID: &str = "qwen4-35b-a3b";
        if std::env::var("LMX_VARIANT_TEST").is_ok() {
            let dir_of = |v: &str| runtime::find_variant(ID, Some(v)).unwrap().parent().unwrap().file_name().unwrap().to_str().unwrap().to_string();
            assert_eq!(dir_of(""), "ggml-org-Q8_0");
            for (v, dir) in [("q4_k_m", "ggml-org-Q4_K_M"), ("q8_0", "ggml-org-Q8_0"), ("ggml-org-Q4_K_M", "ggml-org-Q4_K_M"), ("someone-Uncensored-Q4", "someone-Uncensored-Q4")] {
                assert!(installed(ID, Some(v)).is_ok(), "{v}");
                assert_eq!(dir_of(v), dir);
            }
            for v in ["ud_q5_k_m", "nope", "empty", "..", "unsloth-UD-Q5_K_M"] {
                assert!(installed(ID, Some(v)).unwrap_err().message.contains(&format!("no downloaded version '{v}'")));
            }
            assert!(installed(ID, None).is_ok());
            return;
        }
        let root = std::env::temp_dir().join(format!("lmx-variant-{}", std::process::id()));
        let model = root.join(ID);
        for dir in ["ggml-org-Q4_K_M", "ggml-org-Q8_0", "someone-Uncensored-Q4", "empty"] {
            std::fs::create_dir_all(model.join(dir)).unwrap();
            if dir != "empty" {
                std::fs::write(model.join(dir).join("m.gguf"), [&b"GGUF"[..], &3u32.to_le_bytes(), &[0; 16]].concat()).unwrap();
            }
        }
        let out = std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact", NAME]).env("LMX_VARIANT_TEST", "1").env("LMX_MODELS", &root).output().unwrap();
        let _ = std::fs::remove_dir_all(&root);
        let said = String::from_utf8_lossy(&out.stdout);
        assert!(out.status.success() && said.contains("1 passed"), "{said}{}", String::from_utf8_lossy(&out.stderr));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, Sender};

    const JSON: &str = "Host: localhost\r\nContent-Type: application/json\r\n";

    /// A connected (client, server).
    fn pair() -> (TcpStream, TcpStream) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        client.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        (client, listener.accept().unwrap().0)
    }

    fn served() -> TcpStream {
        let (client, server) = pair();
        std::thread::spawn(move || handle_conn(server, &Arc::new(Api::new(None, None, 4096))));
        client
    }

    fn rest(mut client: TcpStream) -> String {
        let mut out = String::new();
        client.read_to_string(&mut out).unwrap();
        out
    }

    fn ask(raw: impl AsRef<[u8]>) -> String {
        let mut client = served();
        client.write_all(raw.as_ref()).unwrap();
        rest(client)
    }

    fn post(body: impl AsRef<[u8]>) -> String {
        let body = body.as_ref();
        ask([format!("POST /v1/chat/completions HTTP/1.1\r\n{JSON}Content-Length: {}\r\n\r\n", body.len()).as_bytes(), body].concat())
    }

    fn status(reply: &str) -> u16 {
        reply.split(' ').nth(1).unwrap().parse().unwrap()
    }

    /// The status and code of an error reply, after checking its shape.
    fn error(reply: &str) -> (u16, Option<String>) {
        let body = crate::json::parse(reply.split_once("\r\n\r\n").unwrap().1).unwrap();
        let e = body.get("error").unwrap();
        assert!(e.str_of("message").is_some() && e.str_of("type").is_some() && e.get("param").is_some());
        (status(reply), e.get("code").unwrap().as_str().map(str::to_string))
    }

    fn ev(json: &str) -> Json {
        crate::json::parse(json).unwrap()
    }

    fn tokens(text: &str, count: usize) -> Json {
        Json::obj().set("type", "tokens").set("text", text).set("count", count)
    }

    fn redo(text: &str) -> Json {
        tokens(text, 0).set("redo", true)
    }

    fn done() -> Json {
        ev(r#"{"type":"done","stats":{"prompt_tokens":3,"tokens":5}}"#)
    }

    fn reply(hold: usize) -> Reply {
        Reply::new("id", "m", 100, hold)
    }

    /// The deltas of a piece of stream.
    fn deltas(sse: &str) -> Vec<Json> {
        sse.split("\n\n").filter_map(|l| l.strip_prefix("data: ")).filter(|l| *l != "[DONE]").map(|l| ev(l).get("choices").unwrap().as_arr().unwrap()[0].get("delta").unwrap().clone()).collect()
    }

    fn text_of(sse: &str) -> String {
        deltas(sse).iter().filter_map(|d| d.str_of("content")).collect()
    }

    fn asked(body: &str) -> Result<Ask, Fail> {
        ask_of(&ev(body))
    }

    fn with(fields: &str) -> Result<Ask, Fail> {
        asked(&format!(r#"{{"messages":[{{"role":"user","content":"hi"}}],{fields}}}"#))
    }

    #[test]
    fn health_answers_local_names() {
        for (path, host) in [("/health", "localhost:1"), ("/health", "127.0.0.1"), ("/health?x=1", "LOCALHOST")] {
            let r = ask(format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n"));
            assert_eq!(status(&r), 200);
            assert!(r.ends_with(r#"{"status":"ok"}"#));
        }
    }

    #[test]
    fn web_pages_are_refused() {
        for headers in ["", "Host: evil.example\r\n", "Host: 127.0.0.1.evil.example\r\n", "Host: localhost\r\nOrigin: null\r\n", "Host: localhost\r\nOrigin: http://localhost:3000\r\n", "Host: localhost\r\nSec-Fetch-Site: cross-site\r\n"] {
            for first in ["GET /health", "OPTIONS /v1/chat/completions"] {
                let r = ask(format!("{first} HTTP/1.1\r\n{headers}\r\n"));
                assert_eq!(error(&r).0, 403, "{headers}");
                assert!(!r.to_lowercase().contains("access-control"));
            }
        }
    }

    #[test]
    fn unknown_path_and_wrong_method() {
        assert_eq!(error(&ask("GET /nope HTTP/1.1\r\nHost: localhost\r\n\r\n")).0, 404);
        for (first, allow) in [("GET /v1/chat/completions", "Allow: POST\r\n"), ("POST /v1/models", "Allow: GET\r\n")] {
            let r = ask(format!("{first} HTTP/1.1\r\nHost: localhost\r\n\r\n"));
            assert_eq!(error(&r).0, 405);
            assert!(r.contains(allow));
        }
    }

    #[test]
    fn content_type_must_be_json() {
        let send = |kind: &str| error(&ask(format!("POST /v1/chat/completions HTTP/1.1\r\nHost: localhost\r\nContent-Type: {kind}\r\nContent-Length: 2\r\n\r\n{{}}"))).0;
        assert_eq!(send("text/plain"), 415);
        assert_eq!(send("application/json; charset=utf-8"), 400); // gets as far as the missing messages
    }

    #[test]
    fn bad_sizes() {
        for (headers, want) in [("Transfer-Encoding: chunked\r\n", 411), ("", 411), ("Content-Length: x\r\n", 400), ("Content-Length: 99999999999\r\n", 413)] {
            assert_eq!(error(&ask(format!("POST /v1/chat/completions HTTP/1.1\r\n{JSON}{headers}\r\n"))).0, want, "{headers}");
        }
        assert_eq!(error(&ask(format!("GET /health HTTP/1.1\r\nX: {}", "x".repeat(MAX_HEAD)))).0, 431);
    }

    #[test]
    fn expect_continue() {
        let mut client = served();
        client.write_all(format!("POST /v1/chat/completions HTTP/1.1\r\n{JSON}Expect: 100-continue\r\nContent-Length: 2\r\n\r\n").as_bytes()).unwrap();
        let mut line = [0u8; 25];
        client.read_exact(&mut line).unwrap();
        assert_eq!(&line, b"HTTP/1.1 100 Continue\r\n\r\n");
        client.write_all(b"{}").unwrap();
        assert_eq!(error(&rest(client)).0, 400);
    }

    #[test]
    fn bad_bodies() {
        assert_eq!(error(&post("{")).0, 400);
        assert_eq!(error(&post(b"\"\xff\"")).0, 400);
        assert_eq!(error(&post(r#"{"model":"nope","messages":[{"role":"user","content":"hi"}]}"#)), (404, Some("model_not_found".into())));
    }

    #[test]
    fn split_body_and_unread_body() {
        let mut client = served();
        client.write_all(format!("POST /v1/chat/completions HTTP/1.1\r\n{JSON}Content-Length: 4\r\n\r\n").as_bytes()).unwrap();
        for part in [b"{ ", b" }"] {
            std::thread::sleep(Duration::from_millis(30));
            client.write_all(part).unwrap();
        }
        assert_eq!(error(&rest(client)).0, 400);

        let body = "x".repeat(1024 * 1024);
        assert_eq!(error(&ask(format!("POST /nope HTTP/1.1\r\nHost: localhost\r\nContent-Length: {}\r\n\r\n{body}", body.len()))).0, 404);
    }

    #[test]
    fn token_limits() {
        assert_eq!(with(r#""max_tokens":5,"max_completion_tokens":7"#).unwrap().max_tokens, 7);
        assert_eq!(with(r#""max_tokens":5,"max_completion_tokens":null"#).unwrap().max_tokens, 5);
        assert_eq!(with(r#""max_tokens":null"#).unwrap().max_tokens, usize::MAX);
        for bad in ["0", "-1", r#""100""#] {
            assert_eq!(with(&format!(r#""max_tokens":{bad}"#)).err().unwrap().status, 400, "{bad}");
        }
    }

    #[test]
    fn roles_and_content() {
        let one = |m: &str| asked(&format!(r#"{{"messages":[{m}]}}"#)).map(|a| (a.messages[0].role.clone(), a.messages[0].content.clone())).map_err(|f| f.status);
        let ok = |role: &str, content: &str| Ok((role.to_string(), content.to_string()));
        assert_eq!(one(r#"{"role":"developer","content":"a"}"#), ok("system", "a"));
        assert_eq!(one(r#"{"role":"user","content":[{"type":"text","text":"a"},{"type":"text","text":"b"}]}"#), ok("user", "a\nb"));
        assert_eq!(one(r#"{"role":"assistant","content":null}"#), ok("assistant", ""));
        for bad in [r#"{"role":"robot","content":"a"}"#, r#"{"content":"a"}"#, r#"{"role":"user","content":1}"#, r#"{"role":"user","content":[{"type":"image_url","image_url":{"url":"x"}}]}"#] {
            assert_eq!(one(bad), Err(400), "{bad}");
        }
        assert_eq!(asked(r#"{"messages":[]}"#).err().unwrap().status, 400);
    }

    #[test]
    fn unsupported_fields() {
        for bad in [r#""n":2"#, r#""response_format":{"type":"json_object"}"#, r#""stream":"yes""#] {
            assert_eq!(with(bad).err().unwrap().status, 400, "{bad}");
        }
        assert!(with(r#""n":1,"tools":[],"tool_choice":"auto","stop":["x"],"response_format":{"type":"text"},"whatever":1"#).is_ok());
    }

    #[test]
    fn whole_answer_after_redo() {
        let mut r = reply(HOLD);
        for e in [tokens("old", 90), redo("new"), tokens(" text", 2), done()] {
            r.take(&e).unwrap();
        }
        let body = ev(&r.whole());
        let choice = &body.get("choices").unwrap().as_arr().unwrap()[0];
        assert_eq!(choice.get("message").unwrap().str_of("content"), Some("new text"));
        assert_eq!(choice.str_of("finish_reason"), Some("stop"));
        assert_eq!(body.get("usage").unwrap().num_of("total_tokens"), Some(8.0));
    }

    #[test]
    fn stream_waits_until_text_is_final() {
        let mut r = reply(HOLD);
        r.take(&tokens("old", 72)).unwrap();
        assert_eq!(r.chunks(), "");
        r.take(&redo("")).unwrap();
        r.take(&tokens("new", 72)).unwrap();
        assert_eq!(r.chunks(), "");
        r.take(&tokens(" text", 1)).unwrap();
        let first = deltas(&r.chunks());
        assert_eq!((first.len(), first[0].str_of("role"), first[0].str_of("content")), (1, Some("assistant"), Some("new text")));
        assert_eq!(r.chunks(), "");
        r.take(&tokens(" more", 1)).unwrap();
        let next = deltas(&r.chunks());
        assert_eq!((next.len(), next[0].get("role"), next[0].str_of("content")), (1, None, Some(" more")));
    }

    #[test]
    fn stream_can_wait_for_the_end() {
        let mut r = reply(usize::MAX);
        r.take(&tokens("all", 5000)).unwrap();
        assert_eq!(r.chunks(), "");
        r.take(&done()).unwrap();
        let out = r.chunks();
        assert_eq!(text_of(&out), "all");
        assert!(out.contains(r#""finish_reason":"stop""#) && out.ends_with("data: [DONE]\n\n"));
    }

    #[test]
    fn late_redo_continues_after_a_blank_line() {
        let mut r = reply(HOLD);
        r.take(&tokens("old", 73)).unwrap();
        let mut out = r.chunks();
        for e in [redo(""), tokens("new", 1), done()] {
            r.take(&e).unwrap();
            out.push_str(&r.chunks());
        }
        assert_eq!(text_of(&out), "old\n\nnew");
    }

    #[test]
    fn thinking_stays_inside() {
        let mut r = reply(0);
        r.take(&tokens("secret", 80).set("think", true)).unwrap();
        assert_eq!(r.chunks(), "");
        r.take(&done()).unwrap();
        let out = r.chunks();
        assert!(!out.contains("secret") && out.contains(r#""finish_reason":"stop""#) && out.ends_with("data: [DONE]\n\n"));
    }

    #[test]
    fn finish_reasons() {
        let full = ev(r#"{"type":"done","stats":{"tokens":5,"context_full":true}}"#);
        let stopped = ev(r#"{"type":"done","cancelled":true}"#);
        assert_eq!(finish_of(&done(), 6).unwrap(), "stop");
        assert_eq!(finish_of(&done(), 5).unwrap(), "length");
        assert_eq!(finish_of(&full, 100).unwrap(), "length");
        assert_eq!(finish_of(&stopped, 100).unwrap_err().status, 500);
        assert_eq!(finish_of(&done().set("failed", true), 100).unwrap_err().status, 500);
    }

    const TOO_LONG: &str = "This chat is 9000 tokens long, which is more than the context length of 4096 tokens. Compact the chat, raise the context length, or start a new chat.";

    #[test]
    fn engine_errors() {
        let f = engine_fail(TOO_LONG);
        assert_eq!((f.status, f.code, f.message.as_str()), (400, Some("context_length_exceeded"), TOO_LONG));
        let f = engine_fail("something else");
        assert_eq!((f.status, f.code), (500, None));
    }

    /// Runs `answer` on these events; its result and what the client got.
    fn answered(events: &[Json], streaming: bool) -> (Result<(), Fail>, String) {
        let (client, mut server) = pair();
        let (tx, rx) = channel();
        for e in events {
            tx.send(e.clone()).unwrap();
        }
        drop(tx);
        let result = answer(&mut server, &rx, reply(0), streaming);
        drop(server);
        (result, rest(client))
    }

    #[test]
    fn errors_before_and_after_the_first_output() {
        let error = Json::obj().set("type", "error").set("message", TOO_LONG);
        for streaming in [true, false] {
            let (result, got) = answered(&[ev(r#"{"type":"gen_start"}"#), error.clone()], streaming);
            assert_eq!((result.unwrap_err().status, got.as_str()), (400, ""));
        }
        let (result, got) = answered(&[tokens("hi", 1), error], true);
        assert!(result.is_ok());
        assert_eq!(got.matches("HTTP/1.1").count(), 1);
        assert!(got.contains(r#"data: {"error":"#) && !got.contains("[DONE]"));
    }

    #[test]
    fn engine_that_stops_without_done() {
        for streaming in [true, false] {
            assert_eq!(answered(&[], streaming).0.unwrap_err().status, 500);
        }
    }

    #[test]
    fn leaving_client_ends_the_answer() {
        for (streaming, extra) in [(true, ""), (false, ""), (true, "more"), (false, "more")] {
            let (mut client, mut server) = pair();
            let (_tx, rx): (Sender<Json>, _) = channel();
            client.write_all(extra.as_bytes()).unwrap();
            drop(client);
            let start = Instant::now();
            assert!(answer(&mut server, &rx, reply(0), streaming).is_ok());
            assert!(start.elapsed() < Duration::from_secs(2));
        }
    }

    #[test]
    fn one_slot() {
        let api = Arc::new(Api::new(None, None, 4096));
        let (client, mut server) = pair();
        let slot = take_slot(&api, &mut server, Duration::ZERO).unwrap().unwrap();
        assert_eq!(take_slot(&api, &mut server, Duration::from_millis(20)).err().unwrap().status, 503);
        let freeing = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            drop(slot);
        });
        let slot = take_slot(&api, &mut server, Duration::from_secs(10)).unwrap();
        assert!(slot.is_some());
        freeing.join().unwrap();
        drop(client);
        assert!(take_slot(&api, &mut server, Duration::from_secs(10)).unwrap().is_none());
    }

    /// The engine writes one answer at a time, so tests that act as the engine take turns.
    fn engine() -> MutexGuard<'static, ()> {
        static ONE: Mutex<()> = Mutex::new(());
        crate::ipc::API.store(true, Ordering::Relaxed);
        ONE.lock().unwrap_or_else(|e| e.into_inner())
    }

    #[test]
    fn failed_gpu_step_belongs_to_its_answer() {
        let _one = engine();
        let (a, b) = (new_id("test-"), new_id("test-"));
        let first = crate::ipc::subscribe(&a);
        crate::ipc::log("warn", "GPU forward failed: on purpose");
        crate::ipc::send(&done().set("id", a.as_str()));
        let second = crate::ipc::subscribe(&b);
        crate::ipc::send(&done().set("id", b.as_str()));
        assert_eq!(reply(0).take(&first.recv().unwrap()).unwrap_err().status, 500);
        assert!(reply(0).take(&second.recv().unwrap()).is_ok());
        crate::ipc::unsubscribe(&a);
        crate::ipc::unsubscribe(&b);
    }

    #[test]
    fn panic_in_the_engine_frees_everything() {
        let _one = engine();
        let api = Arc::new(Api::new(None, None, 4096));
        let (_client, mut server) = pair();
        let id = new_id("test-");
        let running = Running { id: id.clone(), slot: take_slot(&api, &mut server, Duration::ZERO).unwrap().unwrap() };
        crate::lock(&api.state).gens.insert(id.clone(), Arc::new(AtomicBool::new(false)));
        let rx = crate::ipc::subscribe(&id);
        let engine = std::thread::spawn(move || {
            let _running = running;
            crate::ipc::send(&tokens("hi", 1).set("id", id));
            panic!("on purpose");
        });
        assert_eq!(rx.recv().unwrap().str_of("text"), Some("hi"));
        assert!(rx.recv().is_err());
        assert!(engine.join().is_err());
        assert!(crate::lock(&api.state).gens.is_empty());
        assert!(!*api.busy());
    }

    #[test]
    fn cancel_and_ids() {
        let flag = Arc::new(AtomicBool::new(false));
        drop(Cancel(Arc::clone(&flag)));
        assert!(flag.load(Ordering::Relaxed));
        let ids: std::collections::BTreeSet<String> = (0..1000).map(|_| new_id("x-")).collect();
        assert_eq!(ids.len(), 1000);
    }

    #[test]
    fn stream_sends_usage_only_when_asked() {
        for (options, asked) in [("", false), (r#","stream_options":{"include_usage":false}"#, false), (r#","stream_options":{"include_usage":true}"#, true)] {
            let ask = ask_of(&ev(&format!(r#"{{"messages":[{{"role":"user","content":"hi"}}],"stream":true{options}}}"#))).unwrap();
            assert_eq!(ask.include_usage, asked);
            let mut reply = Reply::new("id", "m", 100, 0);
            reply.include_usage = ask.include_usage;
            reply.take(&ev(r#"{"type":"done","stats":{"prompt_tokens":3,"tokens":2}}"#)).unwrap();
            let out = reply.chunks();
            assert!(out.ends_with("data: [DONE]\n\n"));
            let chunks: Vec<Json> = out.split("\n\n").filter_map(|l| l.strip_prefix("data: ")).filter(|d| *d != "[DONE]").map(ev).collect();
            assert_eq!(chunks.len(), if asked { 2 } else { 1 });
            let last = chunks.last().unwrap();
            assert_eq!(last.get("usage").and_then(|u| u.num_of("total_tokens")), asked.then_some(5.0));
            if asked {
                assert!(last.get("choices").and_then(Json::as_arr).unwrap().is_empty());
            }
        }
    }
}

#[cfg(test)]
mod tool_tests {
    use super::*;

    const TOOLS: &str = r#""tools":[{"type":"function","function":{"name":"read","description":"Read a file.","strict":true,"parameters":{"type":"object","properties":{"path":{"type":"string"},"limit":{"type":"integer"}},"required":["path"]}}}]"#;

    fn parse(s: &str) -> Json {
        crate::json::parse(s).unwrap()
    }

    fn ask(extra: &str) -> Result<Ask, Fail> {
        ask_of(&parse(&format!(r#"{{"messages":[{{"role":"user","content":"hi"}}]{extra}}}"#)))
    }

    fn done(calls: &str, text: &str, cut: bool, tokens: usize) -> Json {
        parse(&format!(r#"{{"type":"done","cancelled":false,"stats":{{"tokens":{tokens}}},"calls":{calls},"text":{},"cut":{cut}}}"#, Json::from(text)))
    }

    fn reply(hold: usize) -> Reply {
        let mut r = Reply::new("id", "m", 100, hold);
        r.schemas = ask(&format!(",{TOOLS}")).unwrap().tools.unwrap().schemas;
        r
    }

    fn say(r: &mut Reply, text: &str) {
        r.take(&Json::obj().set("type", "tokens").set("text", text).set("count", 5)).unwrap();
    }

    fn choices(sse: &str) -> Vec<Json> {
        sse.lines().filter_map(|l| l.strip_prefix("data: ")).filter(|l| *l != "[DONE]").map(|l| parse(l).get("choices").unwrap().as_arr().unwrap()[0].clone()).collect()
    }

    fn message(r: &Reply) -> Json {
        parse(&r.whole()).get("choices").unwrap().as_arr().unwrap()[0].get("message").unwrap().clone()
    }

    fn arguments(call: &Json) -> &str {
        call.get("function").unwrap().str_of("arguments").unwrap()
    }

    const TWO: &str = r#"[{"name":"read","args":[["path","a.rs"],["limit","5"]]},{"name":"nope","args":[]}]"#;

    #[test]
    fn tool_lines_are_exact() {
        let t = ask(&format!(",{TOOLS}")).unwrap().tools.unwrap();
        assert_eq!(&*t.lines, concat!(r#"{"type": "function", "function": {"name": "read", "description": "Read a file.", "parameters": {"type": "object", "properties": {"path": {"type": "string"}, "limit": {"type": "integer"}}, "required": ["path"]}}}"#, "\n"));
        let t = ask(r#","tools":[{"type":"function","function":{"name":"a"}},{"type":"function","function":{"parameters":{},"name":"b"}}]"#).unwrap().tools.unwrap();
        assert_eq!(&*t.lines, "{\"type\": \"function\", \"function\": {\"name\": \"a\"}}\n{\"type\": \"function\", \"function\": {\"name\": \"b\", \"parameters\": {}}}\n");
    }

    #[test]
    fn tools_and_their_errors() {
        for none in ["", r#","tools":null"#, r#","tools":[]"#] {
            assert!(ask(none).unwrap().tools.is_none());
        }
        for bad in [r#"{}"#, r#"[{}]"#, r#"[{"type":"web","function":{"name":"a"}}]"#, r#"[{"type":"function"}]"#, r#"[{"type":"function","function":{"name":""}}]"#, r#"[{"type":"function","function":{"name":1}}]"#] {
            assert_eq!(ask(&format!(r#","tools":{bad}"#)).err().map(|f| f.status), Some(400), "{bad}");
        }
    }

    #[test]
    fn tool_choice() {
        let with = |c: &str| ask(&format!(r#",{TOOLS},"tool_choice":{c}"#));
        for c in ["null", r#""auto""#, r#""required""#, r#"{"type":"function","function":{"name":"read"}}"#] {
            assert!(with(c).unwrap().tools.is_some(), "{c}");
        }
        assert!(with(r#""none""#).unwrap().tools.is_none());
        for c in [r#""any""#, "1", "{}", r#"{"type":"function"}"#] {
            assert_eq!(with(c).err().map(|f| f.status), Some(400), "{c}");
        }
    }

    #[test]
    fn spaced_is_like_python() {
        let j = parse(r#"{"a":[1,2.5,true,null,{}],"b c":"x,y:\n\"ü\"","d":[]}"#);
        assert_eq!(spaced(&j), r#"{"a": [1, 2.5, true, null, {}], "b c": "x,y:\n\"ü\"", "d": []}"#);
    }

    #[test]
    fn arguments_get_their_types_from_the_schema() {
        let typed = |schema: &str, raw: &str| arg_json(raw, Some(&parse(schema)));
        let q = |s: &str| Json::from(s).to_string();
        for raw in ["5", "null", "true", r#"{"a":1}"#, " x "] {
            assert_eq!(typed(r#"{"type":"string"}"#, raw), q(raw));
        }
        let some = r#"{"type":["string","null","object"]}"#;
        assert_eq!(typed(some, "null"), "null");
        assert_eq!(typed(some, r#"{"a": 1}"#), r#"{"a": 1}"#);
        assert_eq!(typed(some, "[1]"), q("[1]"));
        assert_eq!(typed(some, "5"), q("5"));
        let any = r#"{"anyOf":[{"type":"string"},{"type":"array"}]}"#;
        assert_eq!(typed(any, "[1, 2]"), "[1, 2]");
        assert_eq!(typed(any, "null"), q("null"));
        assert_eq!(typed(r#"{"oneOf":[{"type":"integer"},{"type":"null"}]}"#, "null"), "null");
        assert_eq!(typed(r#"{"type":"integer"}"#, "42"), "42");
        assert_eq!(typed(r#"{"type":"integer"}"#, "many"), q("many"));
        assert_eq!(typed(r#"{"type":"number"}"#, "-0.5e-05"), "-0.5e-05");
        assert_eq!(typed(r#"{"type":"object"}"#, r#"{"a":"007"}"#), r#"{"a":"007"}"#);
        assert_eq!(typed(r#"{"type":"boolean"}"#, "True"), "true");
        assert_eq!(typed(r#"{"type":["boolean","null"]}"#, "FALSE"), "false");
        assert_eq!(typed(r#"{"type":"boolean"}"#, "yes"), q("yes"));
        let pick = r#"{"enum":["1","b"]}"#;
        assert_eq!(typed(pick, "1"), q("1"));
        assert_eq!(typed(pick, "2"), "2");
        for bare in ["{}", "true", r##"{"$ref":"#/x"}"##] {
            assert_eq!(typed(bare, "[3]"), "[3]");
            assert_eq!(typed(bare, "a b"), q("a b"));
        }
        assert_eq!(arg_json("5", None), q("5"));
    }

    #[test]
    fn long_and_odd_numbers() {
        let int = parse(r#"{"type":"integer"}"#);
        assert_eq!(arg_json("12345678901234567890", Some(&int)), "12345678901234567890");
        assert_eq!(arg_json("[9007199254740993]", Some(&parse("{}"))), "[9007199254740993]");
        for (raw, out) in [("007", "7"), ("1.", "1"), ("-.5", "-0.5"), ("-01", "-1"), ("[1,02]", "[1, 2]")] {
            assert_eq!(arg_json(raw, Some(&int)), out);
        }
        assert!(["0", "-0", "10", "0.05", "1e05", "1E+05", r#"{"a\"01":100}"#].iter().all(|s| strict_numbers(s)));
    }

    #[test]
    fn calls_are_typed_by_name_and_key() {
        let calls = calls_of(&done(r#"[{"name":"read","args":[["path","1"],["limit","3"],["extra","4"],["limit","7"]]},{"name":"nope","args":[["limit","3"]]},{"name":"read","args":[]}]"#, "", false, 1), &reply(0).schemas);
        assert_eq!(calls.iter().map(arguments).collect::<Vec<_>>(), [r#"{"path": "1", "limit": 7, "extra": "4"}"#, r#"{"limit": "3"}"#, "{}"]);
        assert!(calls.iter().all(|c| c.str_of("type") == Some("function") && c.str_of("id").unwrap().starts_with("call_")));
        assert_ne!(calls[0].str_of("id"), calls[1].str_of("id"));
    }

    #[test]
    fn stream_with_text_and_two_calls() {
        let mut r = reply(0);
        say(&mut r, "Let me");
        let mut sse = r.chunks();
        r.take(&done(TWO, "Let me look.", false, 9)).unwrap();
        sse.push_str(&r.chunks());
        assert!(sse.ends_with("data: [DONE]\n\n"));
        let c = choices(&sse);
        assert_eq!(c.len(), 4);
        assert_eq!(c[0].get("delta").unwrap().str_of("role"), Some("assistant"));
        assert_eq!(c[0].get("delta").unwrap().str_of("content"), Some("Let me"));
        assert_eq!(c[1].get("delta").unwrap().str_of("content"), Some(" look."));
        let delta = c[2].get("delta").unwrap();
        assert!(delta.get("role").is_none());
        let calls = delta.get("tool_calls").unwrap().as_arr().unwrap();
        assert_eq!(calls.iter().map(|c| c.num_of("index")).collect::<Vec<_>>(), [Some(0.0), Some(1.0)]);
        assert_eq!(arguments(&calls[0]), r#"{"path": "a.rs", "limit": 5}"#);
        assert_eq!(c[3].str_of("finish_reason"), Some("tool_calls"));
    }

    #[test]
    fn stream_without_text() {
        for blank in ["", "\n\n"] {
            let mut r = reply(HOLD);
            say(&mut r, blank);
            assert_eq!(r.chunks(), "");
            r.take(&done(TWO, blank, false, 9)).unwrap();
            let c = choices(&r.chunks());
            assert_eq!(c.len(), 2);
            assert_eq!(c[0].get("delta").unwrap().str_of("role"), Some("assistant"));
            assert!(c[0].get("delta").unwrap().get("content").is_none());
            assert_eq!(c[1].str_of("finish_reason"), Some("tool_calls"));
        }
    }

    #[test]
    fn whole_reply_with_and_without_text() {
        let mut r = reply(0);
        r.take(&done(TWO, "Looking.", false, 100)).unwrap();
        assert_eq!(r.finish, Some("tool_calls"));
        assert_eq!(message(&r).str_of("content"), Some("Looking."));
        assert!(message(&r).get("tool_calls").unwrap().as_arr().unwrap().iter().all(|c| c.get("index").is_none()));
        let mut r = reply(0);
        say(&mut r, "\n");
        r.take(&done(TWO, "\n", false, 9)).unwrap();
        assert_eq!(message(&r).get("content"), Some(&Json::Null));
        let mut r = reply(0);
        r.take(&done("[]", "Done.", false, 9)).unwrap();
        assert_eq!(r.finish, Some("stop"));
        assert!(message(&r).get("tool_calls").is_none());
    }

    #[test]
    fn final_text_must_continue_what_was_sent() {
        let mut r = reply(0);
        say(&mut r, "one");
        r.chunks();
        r.take(&done("[]", "other", false, 9)).unwrap();
        assert_eq!(r.text, "one");
    }

    #[test]
    fn cut_calls() {
        let mut r = reply(0);
        r.take(&done(TWO, "", true, 100)).unwrap();
        assert_eq!(r.finish, Some("tool_calls"));
        let mut r = reply(0);
        r.take(&done("[]", "", true, 100)).unwrap();
        assert_eq!(r.finish, Some("length"));
        let e = reply(0).take(&done("[]", "", true, 9)).err().unwrap();
        assert_eq!(e.status, 500);
        assert!(e.message.contains("tool call"));
        for broken in ["failed", "cancelled"] {
            let Json::Obj(mut ev) = done(TWO, "", false, 9) else { unreachable!() };
            ev.retain(|f| f.0 != broken);
            ev.push((broken.to_string(), true.into()));
            assert_eq!(reply(0).take(&Json::Obj(ev)).unwrap_err().status, 500, "{broken}");
        }
    }

    #[test]
    fn results_follow_the_call_order() {
        let call = |id: &str| format!(r#"{{"id":"{id}","type":"function","function":{{"name":"read","arguments":"{{}}"}}}}"#);
        let result = |id: &str, text: &str| format!(r#"{{"role":"tool",{id}"content":"{text}"}}"#);
        let list = [
            format!(r#"{{"role":"assistant","tool_calls":[{},{},{}]}}"#, call("a"), call("b"), call("c")),
            result(r#""tool_call_id":"zz","#, "?1"),
            result(r#""tool_call_id":"c","#, "C"),
            result("", "?2"),
            result(r#""tool_call_id":"a","#, "A"),
            result(r#""tool_call_id":"b","#, "B"),
            r#"{"role":"user","content":"u"}"#.to_string(),
            result(r#""tool_call_id":"b","#, "late"),
            result(r#""tool_call_id":"a","#, "later"),
        ];
        let out = messages_of(&parse(&format!(r#"{{"messages":[{}]}}"#, list.join(",")))).unwrap();
        assert_eq!(out.iter().map(|m| m.content.as_str()).collect::<Vec<_>>(), ["", "A", "B", "C", "?1", "?2", "u", "late", "later"]);
    }

    #[test]
    fn round_trip() {
        let mut r = reply(0);
        r.take(&done(r#"[{"name":"read","args":[["path","a.rs"],["limit","5"]]},{"name":"read","args":[["path","{\"x\":1}"],["more","[1,2]"]]}]"#, "Looking.", false, 9)).unwrap();
        let said = message(&r);
        let ids: Vec<&str> = said.get("tool_calls").unwrap().as_arr().unwrap().iter().map(|c| c.str_of("id").unwrap()).collect();
        let next = format!(
            r#"{{{TOOLS},"messages":[{{"role":"user","content":"go"}},{said},{{"role":"tool","tool_call_id":"{}","content":"second"}},{{"role":"tool","tool_call_id":"{}","content":[{{"type":"text","text":"first"}}]}}]}}"#,
            ids[1], ids[0]
        );
        let ask = ask_of(&parse(&next)).unwrap();
        assert!(ask.tools.is_some());
        let m = &ask.messages;
        assert_eq!(m.iter().map(|m| (m.role.as_str(), m.content.as_str())).collect::<Vec<_>>(), [("user", "go"), ("assistant", "Looking."), ("tool", "first"), ("tool", "second")]);
        let args = |i: usize| m[1].tool_calls[i].args.iter().map(|a| (a.0.as_str(), a.1.as_str())).collect::<Vec<_>>();
        assert_eq!(m[1].tool_calls.len(), 2);
        assert_eq!(args(0), [("path", "a.rs"), ("limit", "5")]);
        assert_eq!(args(1), [("path", r#"{"x":1}"#), ("more", "[1,2]")]);
        let nested = messages_of(&parse(r#"{"messages":[{"role":"assistant","tool_calls":[{"function":{"name":"a","arguments":"{\"o\":{\"k\":[1,true]}}"}}]}]}"#)).unwrap();
        assert_eq!(nested[0].tool_calls[0].args[0].1, r#"{"k": [1, true]}"#);
    }

    #[test]
    fn invalid_escapes_and_all_of() {
        let object = parse(r#"{"type":"object"}"#);
        assert_eq!(arg_json(r#"{"a":"\u+041"}"#, Some(&object)), r#""{\"a\":\"\\u+041\"}""#);
        assert_eq!(arg_json(r#"{"a":"\\u+041\u0041"}"#, Some(&object)), r#"{"a":"\\u+041\u0041"}"#);
        assert_eq!(arg_json("5", Some(&parse(r#"{"allOf":[{"type":"string"},{"minLength":1}]}"#))), r#""5""#);
    }

    #[test]
    fn a_request_reaches_the_engine_and_its_calls_the_client() {
        use crate::runtime::client_tests::done_of;
        use tokenizer::ChatStyle::*;
        let ask = ask(&format!(r#","temperature":0.5,"top_p":0.25,{TOOLS}"#)).unwrap();
        let tools = ask.tools.as_ref().unwrap().lines.to_string();
        let (params, _) = begin("id", "m", 100, false, (None, None), None);
        assert!(params.no_tools && params.client_tools.is_none());
        for (family, good, bad) in [
            ((Qwen4, false), "<tool_call>\n<function=read>\n<parameter=path>\n5\n</parameter>\n<parameter=limit>\n5\n</parameter>\n</function>\n</tool_call>", "<tool_call>\n{\"name\": \"read\"}\n</tool_call>"),
            ((QwenPlain, true), "<|tool_call_start|>[read('5', 5)]<|tool_call_end|>", "<|tool_call_start|>[read('it's')]<|tool_call_end|>"),
            ((DeepSeek, false), "<｜DSML｜ calls>\n<｜DSML｜ invoke name=\"read\">\n<｜DSML｜ parameter name=\"path\" string=\"true\">5</｜DSML｜ parameter>\n<｜DSML｜ parameter name=\"limit\" string=\"false\">5</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>", "<｜DSML｜ calls>\n</｜DSML｜ calls>"),
        ] {
            let begun = || begin("id", "m", 100, family.0 == DeepSeek, (ask.temp, ask.top_p), super::tool_tests::ask(&format!(",{TOOLS}")).unwrap().tools);
            let (params, mut r) = begun();
            assert_eq!((params.temp, params.top_p, params.client_tools.as_deref()), (0.5, 0.25, Some(&tools[..])));
            r.take(&done_of(family, &tools, &format!("Hi {good}"))).unwrap();
            assert_eq!((r.finish, r.calls.len(), arguments(&r.calls[0])), (Some("tool_calls"), 1, r#"{"path": "5", "limit": 5}"#));
            assert_eq!(begun().1.take(&done_of(family, &tools, bad)).unwrap_err().status, 500);
        }
    }
}
