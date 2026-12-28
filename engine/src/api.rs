use crate::catalog;
use crate::ipc;
use crate::json::{self, Json};
use crate::runtime::{self, Engine};
use crate::tokenizer;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, mpsc};

const NAME: &str = "LocalMaxxer";
const VERSION: &str = env!("CARGO_PKG_VERSION");
const MAX_BODY: usize = 8 << 20;

type Shared = Arc<Mutex<crate::State>>;
type Queue = Arc<Mutex<Vec<Request>>>;

#[derive(Clone)]
struct Request {
    id: String,
    engine: Arc<Engine>,
    messages: Vec<tokenizer::ChatMessage>,
    params: runtime::GenParams,
    cancel: Arc<AtomicBool>,
}

/// Serve the OpenAI-compatible API. `host` and `port` are already validated.
/// Blocks forever; call this from its own thread.
pub fn serve(state: Shared, host: &str, port: u16) -> std::io::Result<()> {
    let listener = TcpListener::bind((host, port))?;
    ipc::log("info", format!("OpenAI-compatible API on http://{host}:{port}/v1"));
    let queue: Queue = Arc::new(Mutex::new(Vec::new()));
    let worker_queue = Arc::clone(&queue);
    let worker_state = Arc::clone(&state);
    std::thread::spawn(move || run_queue(worker_state, worker_queue));
    for stream in listener.incoming() {
        match stream {
            Ok(stream) => {
                let queue = Arc::clone(&queue);
                let state = Arc::clone(&state);
                std::thread::spawn(move || {
                    if let Err(e) = handle(stream, &state, &queue) {
                        ipc::log("error", format!("API request failed: {e}"));
                    }
                });
            }
            Err(e) => ipc::log("error", format!("API accept failed: {e}")),
        }
    }
    Ok(())
}

/// One generation at a time: the engine keeps a single live KV session, so
/// turns run strictly in order, each holding the engine's generation lock.
fn run_queue(state: Shared, queue: Queue) {
    loop {
        let req = loop {
            if let Some(r) = queue.lock().unwrap_or_else(|e| e.into_inner()).first().cloned() {
                break r;
            }
            std::thread::sleep(std::time::Duration::from_millis(20));
        };
        let _guard = runtime::gen_guard();
        ipc::log("info", format!("API generation {} on {}", req.id, req.engine.turbo));
        runtime::generate(req.engine, req.id.clone(), req.messages, req.params, req.cancel);
        queue.lock().unwrap_or_else(|e| e.into_inner()).retain(|r| r.id != req.id);
        let mut s = state.lock().unwrap_or_else(|e| e.into_inner());
        s.last_activity = std::time::Instant::now();
    }
}

fn handle(mut stream: TcpStream, state: &Shared, queue: &Queue) -> std::io::Result<()> {
    stream.set_read_timeout(Some(std::time::Duration::from_secs(60)))?;
    stream.set_write_timeout(Some(std::time::Duration::from_secs(300)))?;
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut line = String::new();
    if reader.read_line(&mut line)? == 0 {
        return Ok(());
    }
    let mut parts = line.trim_end().split(' ');
    let method = parts.next().unwrap_or("").to_string();
    let path = parts.next().unwrap_or("").to_string();
    let mut headers: Vec<(String, String)> = Vec::new();
    loop {
        let mut h = String::new();
        if reader.read_line(&mut h)? == 0 {
            break;
        }
        let h = h.trim_end().to_string();
        if h.is_empty() {
            break;
        }
        if let Some((k, v)) = h.split_once(':') {
            headers.push((k.trim().to_lowercase(), v.trim().to_string()));
        }
    }
    let header = |name: &str| headers.iter().find(|(k, _)| k == name).map(|(_, v)| v.clone());
    if !authorized(&header("authorization")) {
        return respond(&mut stream, 401, "application/json", &error_json("invalid or missing API key").to_string());
    }
    match (method.as_str(), path.as_str()) {
        ("GET", "/health") => respond(&mut stream, 200, "application/json", &Json::obj().set("status", "ok").set("engine", NAME).set("version", VERSION).to_string()),
        ("GET", "/v1/models") => respond(&mut stream, 200, "application/json", &models_json().to_string()),
        ("POST", "/v1/chat/completions") => chat(&mut stream, state, queue, &header("content-length"), &mut reader),
        _ => respond(&mut stream, 404, "application/json", &error_json("not found").to_string()),
    }
}

fn authorized(header: &Option<String>) -> bool {
    match std::env::var("LMX_API_KEY").ok() {
        None => true,
        Some(want) => header.as_deref().map(|h| h.trim() == format!("Bearer {want}")).unwrap_or(false),
    }
}

fn error_json(msg: impl Into<String>) -> Json {
    Json::obj().set("error", Json::obj().set("message", msg.into()).set("type", "invalid_request_error"))
}

fn respond(stream: &mut TcpStream, code: u16, ctype: &str, body: &str) -> std::io::Result<()> {
    let reason = match code {
        200 => "OK",
        400 => "Bad Request",
        401 => "Unauthorized",
        404 => "Not Found",
        413 => "Payload Too Large",
        500 => "Internal Server Error",
        _ => "OK",
    };
    write!(stream, "HTTP/1.1 {code} {reason}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n{}", body.len(), body)?;
    stream.flush()
}

fn models_json() -> Json {
    let data: Vec<Json> = catalog::MODELS
        .iter()
        .filter(|m| runtime::find_model_file(m.id).is_some())
        .map(|m| {
            Json::obj()
                .set("id", m.id)
                .set("object", "model")
                .set("created", 0u64)
                .set("owned_by", m.maker)
        })
        .collect();
    Json::obj().set("object", "list").set("data", data)
}

fn chat(stream: &mut TcpStream, state: &Shared, queue: &Queue, len: &Option<String>, reader: &mut BufReader<TcpStream>) -> std::io::Result<()> {
    let n: usize = len.as_deref().and_then(|v| v.parse().ok()).unwrap_or(0);
    if n > MAX_BODY {
        return respond(stream, 413, "application/json", &error_json("request body too large").to_string());
    }
    let mut body = vec![0u8; n];
    if n > 0 {
        reader.read_exact(&mut body)?;
    }
    let msg = match json::parse(&String::from_utf8_lossy(&body)) {
        Ok(m) => m,
        Err(e) => return respond(stream, 400, "application/json", &error_json(format!("invalid JSON: {e}")).to_string()),
    };
    let messages = runtime::parse_messages(&msg);
    if messages.is_empty() {
        return respond(stream, 400, "application/json", &error_json("at least one message is required").to_string());
    }
    let model = msg.str_of("model").unwrap_or("local-model").to_string();
    let streaming = msg.bool_of("stream").unwrap_or(false);
    let params = params_for(&msg);
    let cancel = Arc::new(AtomicBool::new(false));
    let id = format!("api-{}", std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
    let engine = match engine_for(state, msg.str_of("model")) {
        Ok(e) => e,
        Err(e) => return respond(stream, 404, "application/json", &error_json(e).to_string()),
    };
    queue.lock().unwrap_or_else(|e| e.into_inner()).push(Request { id: id.clone(), engine, messages, params, cancel: Arc::clone(&cancel) });
    if streaming {
        stream_completions(stream, &id, &model)
    } else {
        one_completion(stream, &id, &model)
    }
}

fn engine_for(state: &Shared, wanted: Option<&str>) -> Result<Arc<Engine>, String> {
    {
        let s = state.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(m) = &s.model {
            if wanted.is_none() || wanted == Some(m.id.as_str()) {
                return Ok(Arc::clone(&m.engine));
            }
            let known: Vec<&str> = catalog::MODELS.iter().map(|m| m.id).collect();
            return Err(format!("model '{}' is not loaded. Loaded: {}. Known: {}", wanted.unwrap_or(""), m.id, known.join(", ")));
        }
    }
    let id = wanted.unwrap_or("qwen4-35b-a3b");
    if !catalog::MODELS.iter().any(|m| m.id == id) {
        let known: Vec<&str> = catalog::MODELS.iter().map(|m| m.id).collect();
        return Err(format!("unknown model '{id}'. Known: {}", known.join(", ")));
    }
    crate::load(state, id, crate::DEFAULT_CONTEXT, None, true)?;
    let s = state.lock().unwrap_or_else(|e| e.into_inner());
    s.model.as_ref().map(|m| Arc::clone(&m.engine)).ok_or_else(|| format!("model '{id}' failed to load"))
}

fn params_for(msg: &Json) -> runtime::GenParams {
    let mut params = runtime::GenParams::for_effort(tokenizer::Effort::Off, msg.num_of("max_tokens").map(|v| v as usize).unwrap_or(usize::MAX));
    if let Some(t) = msg.num_of("temperature") {
        params.temp = t as f32;
    }
    if let Some(p) = msg.num_of("top_p") {
        params.top_p = p as f32;
    }
    params.no_tools = true;
    params.real = true;
    params.plain = true;
    params
}

fn now() -> u64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn one_completion(stream: &mut TcpStream, id: &str, model: &str) -> std::io::Result<()> {
    let (tx, rx) = mpsc::channel::<Json>();
    let tid = id.to_string();
    ipc::with_sink(Box::new(move |msg: &Json| {
        if msg.str_of("id") != Some(tid.as_str()) {
            return;
        }
        let _ = tx.send(msg.clone());
    }));
    let mut text = String::new();
    let mut finish = "stop";
    loop {
        match rx.recv() {
            Ok(msg) => match msg.str_of("type") {
                Some("tokens") => {
                    if msg.bool_of("redo").unwrap_or(false) {
                        text.clear();
                    } else if !msg.bool_of("think").unwrap_or(false) {
                        text.push_str(msg.str_of("text").unwrap_or(""));
                    }
                }
                Some("done") => {
                    finish = if msg.bool_of("cancelled").unwrap_or(false) { "length" } else { "stop" };
                    break;
                }
                Some("error") => {
                    ipc::clear_sink();
                    return respond(stream, 500, "application/json", &error_json(msg.str_of("message").unwrap_or("generation failed")).to_string());
                }
                _ => {}
            },
            Err(_) => break,
        }
    }
    ipc::clear_sink();
    let completion = Json::obj()
        .set("id", format!("chatcmpl-{id}"))
        .set("object", "chat.completion")
        .set("created", now())
        .set("model", model)
        .set("choices", Json::Arr(vec![Json::obj()
            .set("index", 0u64)
            .set("message", Json::obj().set("role", "assistant").set("content", text))
            .set("finish_reason", finish)]))
        .set("usage", Json::obj().set("prompt_tokens", 0u64).set("completion_tokens", 0u64).set("total_tokens", 0u64));
    respond(stream, 200, "application/json", &completion.to_string())
}

fn stream_completions(stream: &mut TcpStream, id: &str, model: &str) -> std::io::Result<()> {
    let (tx, rx) = mpsc::channel::<Json>();
    let tid = id.to_string();
    ipc::with_sink(Box::new(move |msg: &Json| {
        if msg.str_of("id") != Some(tid.as_str()) {
            return;
        }
        let _ = tx.send(msg.clone());
    }));
    write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n")?;
    stream.flush()?;
    loop {
        match rx.recv() {
            Ok(msg) => match msg.str_of("type") {
                Some("tokens") => {
                    if msg.bool_of("think").unwrap_or(false) {
                        continue;
                    }
                    let text = msg.str_of("text").unwrap_or("");
                    if text.is_empty() {
                        continue;
                    }
                    let chunk = Json::obj()
                        .set("id", format!("chatcmpl-{id}"))
                        .set("object", "chat.completion.chunk")
                        .set("created", now())
                        .set("model", model)
                        .set("choices", Json::Arr(vec![Json::obj()
                            .set("index", 0u64)
                            .set("delta", Json::obj().set("content", text))
                            .set("finish_reason", Json::Null)]));
                    write!(stream, "data: {}\n\n", chunk)?;
                    stream.flush()?;
                }
                Some("done") => {
                    let chunk = Json::obj()
                        .set("id", format!("chatcmpl-{id}"))
                        .set("object", "chat.completion.chunk")
                        .set("created", now())
                        .set("model", model)
                        .set("choices", Json::Arr(vec![Json::obj()
                            .set("index", 0u64)
                            .set("delta", Json::obj())
                            .set("finish_reason", "stop")]));
                    write!(stream, "data: {}\n\ndata: [DONE]\n\n", chunk)?;
                    stream.flush()?;
                    break;
                }
                Some("error") => {
                    let e = error_json(msg.str_of("message").unwrap_or("generation failed"));
                    write!(stream, "data: {}\n\ndata: [DONE]\n\n", e)?;
                    stream.flush()?;
                    break;
                }
                _ => {}
            },
            Err(_) => break,
        }
    }
    ipc::clear_sink();
    Ok(())
}