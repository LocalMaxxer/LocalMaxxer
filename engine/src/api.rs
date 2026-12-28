// OpenAI-compatible HTTP api (Phase 1 of PLAN-serve-mode).
// Hand-rolled HTTP/1.1 on std::net — no new dependencies.
use crate::json::Json;
use crate::tokenizer::{self, ChatMessage};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

pub struct Api {
    pub state: crate::Shared,
    pub model: Option<String>,
    pub context: usize,
    pub busy: AtomicBool,
}

type SharedApi = Arc<Api>;

pub fn run(port: u16, model: Option<&str>, context: usize) {
    crate::pool::init(crate::compute_threads());
    let api: SharedApi = Arc::new(Api { state: Arc::new(Mutex::new(crate::State::default())), model: model.map(str::to_string), context, busy: AtomicBool::new(false) });
    crate::ensure_hw(&api.state);
    let listener = TcpListener::bind(("127.0.0.1", port)).unwrap_or_else(|e| {
        eprintln!("cannot bind 127.0.0.1:{port}: {e}");
        std::process::exit(1);
    });
    ipc_log(format!("lmx-engine {VERSION} api listening on http://127.0.0.1:{port}/v1"));
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let api = Arc::clone(&api);
                std::thread::spawn(move || handle_conn(stream, &api));
            }
            Err(e) => ipc_log(format!("accept failed: {e}")),
        }
    }
}

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn ipc_log(msg: impl AsRef<str>) {
    crate::ipc::log("info", msg);
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn lock(s: &crate::Shared) -> std::sync::MutexGuard<'_, crate::State> {
    s.lock().unwrap_or_else(|e| e.into_inner())
}

// ---------- http plumbing ----------

struct Req {
    method: String,
    path: String,
    body: Vec<u8>,
}

fn read_request(stream: &mut TcpStream) -> std::io::Result<Option<Req>> {
    let mut buf: Vec<u8> = Vec::with_capacity(8 * 1024);
    let mut chunk = [0u8; 4096];
    // Read until end of headers.
    let head_end = loop {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Ok(None);
        }
        buf.extend_from_slice(&chunk[..n]);
        if let Some(p) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break p + 4;
        }
        if buf.len() > 1024 * 1024 {
            return Ok(None);
        }
    };
    let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
    let mut lines = head.lines();
    let Some(request_line) = lines.next() else { return Ok(None) };
    let mut parts = request_line.split_whitespace();
    let (method, path) = (parts.next().unwrap_or("").to_string(), parts.next().unwrap_or("/").to_string());
    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            if k.eq_ignore_ascii_case("content-length") {
                content_length = v.trim().parse().unwrap_or(0);
            }
        }
    }
    content_length = content_length.min(32 * 1024 * 1024);
    let mut body = buf[head_end..].to_vec();
    while body.len() < content_length {
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&chunk[..n]);
    }
    body.truncate(content_length);
    Ok(Some(Req { method, path, body }))
}

fn respond(stream: &mut TcpStream, code: u16, ctype: &str, body: &str) {
    let reason = match code {
        200 => "OK",
        400 => "Bad Request",
        404 => "Not Found",
        405 => "Method Not Allowed",
        408 => "Request Timeout",
        429 => "Too Many Requests",
        500 => "Internal Server Error",
        503 => "Service Unavailable",
        _ => "Unknown",
    };
    let head = format!("HTTP/1.1 {code} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n", body.len());
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body.as_bytes());
    let _ = stream.flush();
}

fn json_error(stream: &mut TcpStream, code: u16, msg: &str, kind: &str) {
    let body = Json::obj().set("error", Json::obj().set("message", msg).set("type", kind).set("code", code)).to_string();
    respond(stream, code, "application/json", &body);
}

fn handle_conn(mut stream: TcpStream, api: &SharedApi) {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(30))).ok();
    let req = match read_request(&mut stream) {
        Ok(Some(r)) => r,
        _ => return,
    };
    match (req.method.as_str(), req.path.as_str()) {
        ("GET", "/health") => respond(&mut stream, 200, "application/json", r#"{"status":"ok"}"#),
        ("GET", "/v1/models") => respond(&mut stream, 200, "application/json", &models_json()),
        ("POST", "/v1/chat/completions") => chat(stream, req.body, api),
        _ => json_error(&mut stream, 404, "not found", "invalid_request_error"),
    }
}

// ---------- routes ----------

fn models_json() -> String {
    let data: Vec<Json> = crate::catalog::MODELS
        .iter()
        .map(|m| {
            Json::obj()
                .set("id", m.id)
                .set("object", "model")
                .set("created", 0u64)
                .set("owned_by", "localmaxxer")
                .set("downloaded", crate::runtime::find_model_file(m.id).is_some())
                .set("max_context", m.max_context)
        })
        .collect();
    Json::obj().set("object", "list").set("data", data).to_string()
}

/// OpenAI messages -> internal ChatMessage. OpenAI sends content as string or
/// array of parts; tool_calls as {id, function:{name, arguments:<json string>}}.
fn messages_of(body: &Json) -> Result<Vec<ChatMessage>, String> {
    let Some(arr) = body.get("messages").and_then(|m| m.as_arr()) else {
        return Err("missing 'messages'".into());
    };
    if arr.is_empty() {
        return Err("'messages' is empty".into());
    }
    let mut out = Vec::new();
    for m in arr {
        let role = m.str_of("role").unwrap_or("user");
        let content = match m.get("content") {
            Some(Json::Str(s)) => s.clone(),
            Some(Json::Arr(parts)) => parts
                .iter()
                .filter(|p| p.str_of("type").unwrap_or("text") == "text")
                .filter_map(|p| p.str_of("text"))
                .collect::<Vec<_>>()
                .join("\n"),
            _ => String::new(),
        };
        let mut cm = ChatMessage::new(role, content);
        if let Some(calls) = m.get("tool_calls").and_then(|c| c.as_arr()) {
            for c in calls {
                let Some(func) = c.get("function") else { continue };
                let Some(name) = func.str_of("name") else { continue };
                let args_str = func.str_of("arguments").unwrap_or("{}");
                let mut args = Vec::new();
                if let Ok(Json::Obj(kv)) = crate::json::parse(args_str) {
                    for (k, v) in kv {
                        args.push((k, match v {
                            Json::Str(s) => s,
                            other => other.to_string(),
                        }));
                    }
                }
                cm.tool_calls.push(tokenizer::ToolCall { name: name.to_string(), args });
            }
        }
        out.push(cm);
    }
    Ok(out)
}

fn gid_of() -> String {
    format!("chatcmpl-{}", now())
}

fn chat(mut stream: TcpStream, body: Vec<u8>, api: &SharedApi) {
    let body = match crate::json::parse(&String::from_utf8_lossy(&body)) {
        Ok(b) => b,
        Err(e) => return json_error(&mut stream, 400, &format!("bad json: {e}"), "invalid_request_error"),
    };
    let messages = match messages_of(&body) {
        Ok(m) => m,
        Err(e) => return json_error(&mut stream, 400, &e, "invalid_request_error"),
    };
    let want_model = body.str_of("model").map(str::to_string);
    let model = match want_model {
        Some(m) if crate::catalog::MODELS.iter().any(|x| x.id == m) => m,
        Some(m) => return json_error(&mut stream, 400, &format!("unknown model '{m}'"), "invalid_request_error"),
        None => match &api.model {
            Some(m) => m.clone(),
            None => crate::catalog::MODELS[0].id.to_string(),
        },
    };
    let stream_out = body.bool_of("stream").unwrap_or(false);

    // Single slot: one generation at a time.
    if api.busy.compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst).is_err() {
        return json_error(&mut stream, 503, "the engine is busy with another request", "server_error");
    }

    let gid = gid_of();
    let cancel = Arc::new(AtomicBool::new(false));
    // Load the model and spawn generation; any failure here happens before any
    // response bytes are written, so we can still answer with a JSON error.
    let started: Result<std::sync::mpsc::Receiver<Json>, String> = (|| {
        crate::load(&api.state, &model, api.context, None, true)?;
        let mut s = lock(&api.state);
        s.last_activity = std::time::Instant::now();
        let Some(engine) = s.model.as_ref().map(|m| Arc::clone(&m.engine)) else {
            return Err("the model could not be loaded".into());
        };
        s.gens.insert(gid.clone(), Arc::clone(&cancel));
        let max_tokens = body.num_of("max_tokens").map(|v| v as usize).unwrap_or(usize::MAX);
        let mut params = runtime::GenParams::for_effort(tokenizer::Effort::Off, max_tokens);
        if let Some(t) = body.num_of("temperature") {
            params.temp = t.clamp(0.0, 2.0) as f32;
        }
        if let Some(p) = body.num_of("top_p") {
            params.top_p = p.clamp(0.0, 1.0) as f32;
        }
        params.no_tools = true;
        let rx = crate::ipc::subscribe(&gid);
        let (g, e, m, pa, c, st) = (gid.clone(), engine, messages, params, Arc::clone(&cancel), Arc::clone(&api.state));
        std::thread::spawn(move || {
            runtime::generate(e, g.clone(), m, pa, c);
            let mut s = lock(&st);
            s.gens.remove(&g);
            s.last_activity = std::time::Instant::now();
        });
        Ok(rx)
    })();
    let started = match started {
        Ok(rx) => rx,
        Err(e) => {
            api.busy.store(false, Ordering::SeqCst);
            return json_error(&mut stream, 500, &e, "server_error");
        }
    };
    let result = if stream_out {
        serve_stream(stream, started, &gid, &model)
    } else {
        serve_buffered(stream, started, &gid, &model)
    };
    if let Err(e) = result {
        // Client went away mid-stream: stop the generation.
        ipc_log(format!("{gid}: {e}"));
        cancel.store(true, Ordering::Relaxed);
    }
    lock(&api.state).gens.remove(&gid);
    crate::ipc::unsubscribe(&gid);
    api.busy.store(false, Ordering::SeqCst);
}

use crate::runtime;

// ---------- event mapping ----------

fn usage_of(done: &Json) -> Json {
    let stats = done.get("stats");
    let prompt = stats.and_then(|s| s.num_of("prompt_tokens")).unwrap_or(0.0) as u64;
    let completion = stats.and_then(|s| s.num_of("tokens")).unwrap_or(0.0) as u64;
    Json::obj().set("prompt_tokens", prompt).set("completion_tokens", completion).set("total_tokens", prompt + completion)
}

fn chunk_obj(gid: &str, model: &str, delta: Json, finish: Option<&str>) -> String {
    Json::obj()
        .set("id", gid)
        .set("object", "chat.completion.chunk")
        .set("created", now() as f64)
        .set("model", model)
        .set("choices", vec![Json::obj().set("index", 0).set("delta", delta).set("finish_reason", Option::<&str>::from(finish))])
        .to_string()
}

/// SSE streaming: map `tokens` events to delta chunks, `done` to a final chunk.
fn serve_stream(stream: TcpStream, rx: std::sync::mpsc::Receiver<Json>, gid: &str, model: &str) -> Result<(), String> {
    let mut stream = stream;
    stream.set_write_timeout(Some(std::time::Duration::from_secs(120))).ok();
    stream.set_write_timeout(Some(std::time::Duration::from_secs(120))).ok();
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\nAccess-Control-Allow-Origin: *\r\n\r\n";
    let _ = stream.write_all(head.as_bytes());
    let mut out = Vec::new();
    // Role chunk first, so clients see the message skeleton immediately.
    out.extend_from_slice(format!("data: {}\n\n", chunk_obj(gid, model, Json::obj().set("role", "assistant"), None)).as_bytes());
    let _ = stream.write_all(&out);
    let _ = stream.flush();
    for msg in rx.iter() {
        match msg.str_of("type").unwrap_or("") {
            "tokens" => {
                if msg.bool_of("think").unwrap_or(false) {
                    continue; // reasoning deltas stay internal for now
                }
                let Some(text) = msg.str_of("text") else { continue };
                let data = chunk_obj(gid, model, Json::obj().set("content", text), None);
                if write_err(&mut stream, format!("data: {data}\n\n")) {
                    break;
                }
            }
            "done" => {
                let stats = msg.get("stats");
                let finish = if stats.map(|s| s.bool_of("context_full").unwrap_or(false)).unwrap_or(false) { "length" } else { "stop" };
                let data = chunk_obj(gid, model, Json::obj(), Some(finish));
                if write_err(&mut stream, format!("data: {data}\n\ndata: [DONE]\n\n")) {
                    break;
                }
                return Ok(());
            }
            "error" => {
                let m = msg.str_of("message").unwrap_or("generation failed");
                let data = Json::obj().set("error", Json::obj().set("message", m).set("type", "server_error")).to_string();
                let _ = write_err(&mut stream, format!("data: {data}\n\ndata: [DONE]\n\n"));
                return Err(m.to_string());
            }
            _ => {}
        }
    }
    // Client went away (write failed or connection closed): stop generation.
    Err("client disconnected".into())
}

/// Buffered mode: collect content deltas, answer with one `chat.completion`.
fn serve_buffered(stream: TcpStream, rx: std::sync::mpsc::Receiver<Json>, gid: &str, model: &str) -> Result<(), String> {
    let mut stream = stream;
    let mut text = String::new();
    let mut finish = "stop";
    let mut usage = Json::obj();
    let mut error: Option<String> = None;
    for msg in rx.iter() {
        match msg.str_of("type").unwrap_or("") {
            "tokens" => {
                if msg.bool_of("think").unwrap_or(false) {
                    continue;
                }
                if let Some(t) = msg.str_of("text") {
                    text.push_str(t);
                }
            }
            "done" => {
                let stats = msg.get("stats");
                if stats.map(|s| s.bool_of("context_full").unwrap_or(false)).unwrap_or(false) {
                    finish = "length";
                }
                usage = usage_of(&msg);
                break;
            }
            "error" => {
                error = Some(msg.str_of("message").unwrap_or("generation failed").to_string());
                break;
            }
            _ => {}
        }
    }
    if let Some(e) = error {
        return Err(e);
    }
    let body = Json::obj()
        .set("id", gid)
        .set("object", "chat.completion")
        .set("created", now() as f64)
        .set("model", model)
        .set("choices", vec![Json::obj().set("index", 0).set("message", Json::obj().set("role", "assistant").set("content", text)).set("finish_reason", finish)])
        .set("usage", usage)
        .to_string();
    respond(&mut stream, 200, "application/json", &body);
    Ok(())
}

/// Returns true when the socket is gone (client disconnected).
fn write_err(stream: &mut TcpStream, s: String) -> bool {
    if stream.write_all(s.as_bytes()).is_err() || stream.flush().is_err() {
        return true;
    }
    false
}