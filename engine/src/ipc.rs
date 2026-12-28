use crate::json::{self, Json};
use std::cell::RefCell;
use std::io::{self, Read, Write};
use std::sync::Mutex;

pub const MAX_FRAME: usize = 16 * 1024 * 1024;

static OUT: Mutex<()> = Mutex::new(());

thread_local! {
    static SINK: RefCell<Option<Box<dyn FnMut(&Json)>>> = const { RefCell::new(None) };
}

/// Route events sent from this thread to `sink` instead of the app's stdout.
/// The HTTP server uses this to turn the engine's token stream into SSE chunks.
pub fn with_sink(sink: Box<dyn FnMut(&Json)>) {
    SINK.with(|s| *s.borrow_mut() = Some(sink));
}

pub fn clear_sink() {
    SINK.with(|s| *s.borrow_mut() = None);
}

pub fn send(msg: &Json) {
    let routed = SINK.with(|s| match s.borrow_mut().as_mut() {
        Some(sink) => {
            sink(msg);
            true
        }
        None => false,
    });
    if routed {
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
    eprintln!("[{level}] {}", msg.as_ref());
}
