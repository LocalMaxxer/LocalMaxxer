use crate::json::{self, Json};
use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::sync::mpsc;
use std::sync::Mutex;

pub const MAX_FRAME: usize = 16 * 1024 * 1024;

static OUT: Mutex<()> = Mutex::new(());

// Subscribers: extra listeners per message id (used by the HTTP api mode).
// stdout stays the primary channel; subscribers are a copy, never a replacement.
type Subs = HashMap<String, Vec<mpsc::Sender<Json>>>;
static SUBS: std::sync::LazyLock<Mutex<Subs>> = std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn subscribe(id: &str) -> mpsc::Receiver<Json> {
    let (tx, rx) = mpsc::channel();
    SUBS.lock().unwrap_or_else(|e| e.into_inner()).entry(id.to_string()).or_default().push(tx);
    rx
}

pub fn unsubscribe(id: &str) {
    SUBS.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

pub fn send(msg: &Json) {
    if let Some(id) = msg.str_of("id") {
        let senders: Option<Vec<mpsc::Sender<Json>>> = SUBS.lock().unwrap_or_else(|e| e.into_inner()).get(id).cloned();
        if let Some(list) = senders {
            for tx in &list {
                let _ = tx.send(msg.clone());
            }
        }
        if matches!(msg.str_of("type"), Some("done") | Some("error")) {
            SUBS.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
        }
    }
    let body = msg.to_string();
    let len = (body.len() as u32).to_le_bytes();
    let _guard = OUT.lock().unwrap_or_else(|e| e.into_inner());
    let stdout = io::stdout();
    let mut out = stdout.lock();
    let _ = out.write_all(&len);
    let _ = out.write_all(body.as_bytes());
    let _ = out.flush();
}

pub fn read_frame(r: &mut impl Read) -> io::Result<Option<Json>> {
    let mut len = [0u8; 4];
    match r.read_exact(&mut len) {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(e) => return Err(e),
    }
    let n = u32::from_le_bytes(len) as usize;
    if n > MAX_FRAME {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "frame too large"));
    }
    let mut buf = vec![0u8; n];
    r.read_exact(&mut buf)?;
    let text = String::from_utf8(buf).map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "frame is not utf-8"))?;
    json::parse(&text)
        .map(Some)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, format!("bad json: {e}")))
}

pub fn log(level: &str, msg: impl AsRef<str>) {
    eprintln!("[{level}] {}", msg.as_ref());
}
