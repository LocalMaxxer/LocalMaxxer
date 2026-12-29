use crate::json::{self, Json};
use std::collections::BTreeMap;
use std::io::{self, Read, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};

pub const MAX_FRAME: usize = 16 * 1024 * 1024;

static OUT: Mutex<()> = Mutex::new(());

// Set in api mode: events go to the subscriber of their id and never to stdout,
// where an unread pipe would block the engine.
pub static API: AtomicBool = AtomicBool::new(false);
// A failed GPU step ends in a normal `done`; the log is the only place that tells.
// One answer is written at a time, so this belongs to the latest subscriber.
static FAILED: AtomicBool = AtomicBool::new(false);

static SUBS: Mutex<BTreeMap<String, mpsc::Sender<Json>>> = Mutex::new(BTreeMap::new());

pub fn subscribe(id: &str) -> mpsc::Receiver<Json> {
    let (tx, rx) = mpsc::channel();
    FAILED.store(false, Ordering::Relaxed);
    SUBS.lock().unwrap_or_else(|e| e.into_inner()).insert(id.to_string(), tx);
    rx
}

pub fn unsubscribe(id: &str) {
    SUBS.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
}

pub fn send(msg: &Json) {
    if API.load(Ordering::Relaxed) {
        let subs = SUBS.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(tx) = msg.str_of("id").and_then(|id| subs.get(id)) {
            let mut msg = msg.clone();
            if msg.str_of("type") == Some("done") {
                msg.push("failed", FAILED.load(Ordering::Relaxed));
            }
            let _ = tx.send(msg);
        }
        return;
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
    let msg = msg.as_ref();
    if msg.starts_with("GPU forward failed") {
        FAILED.store(true, Ordering::Relaxed);
    }
    eprintln!("[{level}] {msg}");
}
