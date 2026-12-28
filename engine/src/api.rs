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

pub struct Api {
    state: crate::Shared,
    model: Option<String>,
    context: usize,
    busy: Mutex<bool>,
    freed: Condvar,
}

impl Api {
    fn new(model: Option<&str>, context: usize) -> Api {
        Api { state: Arc::new(Mutex::new(crate::State::default())), model: model.map(str::to_string), context, busy: Mutex::new(false), freed: Condvar::new() }
    }

    fn busy(&self) -> MutexGuard<'_, bool> {
        self.busy.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub fn run(port: u16, model: Option<&str>, context: usize, idle_secs: u64) {
    crate::ipc::API.store(true, Ordering::Relaxed);
    if let Some(Err(f)) = model.map(usable) {
        eprintln!("{}", f.message);
        std::process::exit(1);
    }
    crate::pool::init(crate::compute_threads());
    let api = Arc::new(Api::new(model, context));
    crate::lock(&api.state).idle_unload_secs = idle_secs;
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

struct Ask {
    model: Option<String>,
    messages: Vec<ChatMessage>,
    max_tokens: usize,
    temp: Option<f64>,
    top_p: Option<f64>,
    stream: bool,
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
        for c in m.get("tool_calls").and_then(|c| c.as_arr()).unwrap_or(&[]) {
            let Some(func) = c.get("function") else { continue };
            let Some(name) = func.str_of("name") else { continue };
            let mut args = Vec::new();
            if let Ok(Json::Obj(kv)) = crate::json::parse(func.str_of("arguments").unwrap_or("{}")) {
                for (k, v) in kv {
                    args.push((k, match v {
                        Json::Str(s) => s,
                        other => other.to_string(),
                    }));
                }
            }
            cm.tool_calls.push(tokenizer::ToolCall { name: name.to_string(), args });
        }
        out.push(cm);
    }
    Ok(out)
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
}

impl Reply {
    /// `hold`: how many tokens the engine may still take back. A stream cannot, so it waits for more.
    fn new(id: &str, model: &str, max_tokens: usize, hold: usize) -> Reply {
        Reply { id: id.to_string(), model: model.to_string(), created: now(), max_tokens, hold, begun: false, seen: 0, text: String::new(), sent: 0, finish: None, usage: Json::Null }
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
                self.finish = Some(finish_of(ev, self.max_tokens)?);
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

    fn chunks(&mut self) -> String {
        let mut out = String::new();
        if self.text.len() > self.sent && (self.seen > self.hold || self.finish.is_some()) {
            let mut delta = Json::obj();
            if self.sent == 0 {
                delta.push("role", "assistant");
            }
            delta.push("content", &self.text[self.sent..]);
            self.sent = self.text.len();
            out.push_str(&self.chunk(delta, None));
        }
        if self.finish.is_some() {
            out.push_str(&self.chunk(Json::obj(), self.finish));
            out.push_str("data: [DONE]\n\n");
        }
        out
    }

    fn whole(&self) -> String {
        let message = Json::obj().set("role", "assistant").set("content", &self.text);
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

fn chat(stream: &mut TcpStream, body: &[u8], api: &Arc<Api>) -> Result<(), Fail> {
    let text = std::str::from_utf8(body).map_err(|_| fail(400, "the body is not UTF-8"))?;
    let ask = ask_of(&crate::json::parse(text).map_err(|e| fail(400, format!("bad json: {e}")))?)?;
    let loaded = || crate::lock(&api.state).model.as_ref().map(|m| m.id.clone());
    let model = ask.model.or_else(|| api.model.clone()).or_else(loaded).ok_or_else(|| fail(400, "'model' is missing, see /v1/models"))?;
    usable(&model)?;
    let Some(slot) = take_slot(api, stream, SLOT_WAIT)? else { return Ok(()) };

    // Keeps the idle watch away until the generation is listed in `gens`.
    crate::lock(&api.state).last_activity = Instant::now();
    crate::load(&api.state, &model, api.context, None, true).map_err(|e| fail(500, e))?;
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
    let mut params = runtime::GenParams::for_effort(tokenizer::Effort::Off, max_tokens);
    if let Some(t) = ask.temp {
        params.temp = t.clamp(0.0, 2.0) as f32;
    }
    if let Some(p) = ask.top_p {
        params.top_p = p.clamp(0.0, 1.0) as f32;
    }
    params.no_tools = true;
    // DeepSeek may rewrite any part of its answer until the end.
    let reply = Reply::new(&id, &model, max_tokens, if engine.deep.is_some() { usize::MAX } else { HOLD });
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
        std::thread::spawn(move || handle_conn(server, &Arc::new(Api::new(None, 4096))));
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
        let api = Arc::new(Api::new(None, 4096));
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
        let api = Arc::new(Api::new(None, 4096));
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
}
