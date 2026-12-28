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
fn check_local(req: &Req) -> Result<(), Fail> {
    let host = req.header("host").unwrap_or("").split(':').next().unwrap_or("").to_ascii_lowercase();
    if req.header("origin").is_some() || !matches!(host.as_str(), "127.0.0.1" | "localhost") {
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
    // Every open connection holds one Arc.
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

fn finish_of(done: &Json, max_tokens: usize, failed: bool) -> Result<&'static str, Fail> {
    if done.bool_of("cancelled").unwrap_or(false) {
        return Err(fail(500, "the answer was stopped"));
    }
    if failed {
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
                self.finish = Some(finish_of(ev, self.max_tokens, crate::ipc::FAILED.load(Ordering::Relaxed))?);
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
    crate::ipc::FAILED.store(false, Ordering::Relaxed);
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
