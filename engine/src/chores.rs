use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

fn known() -> &'static Mutex<HashSet<(String, PathBuf)>> {
    static K: OnceLock<Mutex<HashSet<(String, PathBuf)>>> = OnceLock::new();
    K.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn get(name: &str) -> String {
    if cfg!(windows) {
        return format!("winget search {name} shows its id, then winget install --silent --accept-source-agreements --accept-package-agreements --id THAT_ID");
    }
    if cfg!(target_os = "macos") {
        return format!("brew install {name}");
    }
    let have = |p: &str| Path::new("/usr/bin").join(p).exists();
    if have("apt-get") {
        format!("sudo -n apt-get install -y {name}")
    } else if have("dnf") {
        format!("sudo -n dnf install -y {name}")
    } else if have("pacman") {
        format!("sudo -n pacman -S --noconfirm {name}")
    } else if have("zypper") {
        format!("sudo -n zypper install -y {name}")
    } else {
        "use the package manager of this system".into()
    }
}

pub fn learn(session: &str, p: &Path) {
    known().lock().unwrap_or_else(|e| e.into_inner()).insert((session.to_string(), p.to_path_buf()));
}

pub fn knows(session: &str, p: &Path) -> bool {
    known().lock().unwrap_or_else(|e| e.into_inner()).contains(&(session.to_string(), p.to_path_buf()))
}

pub fn spare(p: &Path) -> Option<PathBuf> {
    let dir = std::env::temp_dir().join("LocalMaxxer").join("old");
    std::fs::create_dir_all(&dir).ok()?;
    let when = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).ok()?.as_secs();
    for e in std::fs::read_dir(&dir).ok()?.flatten() {
        let aged = e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|t| t.as_secs() > 14 * 86_400);
        if aged {
            let _ = std::fs::remove_file(e.path());
        }
    }
    let to = dir.join(format!("{when}-{}", p.file_name()?.to_string_lossy()));
    std::fs::copy(p, &to).ok().map(|_| to)
}

fn parts(command: &str) -> Vec<String> {
    let (mut out, mut now, mut quote) = (Vec::new(), String::new(), None);
    for c in command.chars() {
        match quote {
            Some(q) => {
                if c == q {
                    quote = None;
                }
                now.push(c);
            }
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                now.push(c);
            }
            None if matches!(c, ';' | '|' | '&' | '\n') => out.push(std::mem::take(&mut now)),
            None => now.push(c),
        }
    }
    out.push(now);
    out.into_iter().map(|p| p.trim().to_string()).filter(|p| !p.is_empty()).collect()
}

pub fn ends_us(command: &str) -> Option<String> {
    let low = command.to_lowercase();
    let has = |w: &str| low.split(|c: char| !(c.is_alphanumeric() || matches!(c, '-' | '_' | '.' | ' ')) || c == ' ').any(|x| x.trim_end_matches(".exe") == w);
    if !["stop-process", "spps", "taskkill", "kill", "pkill", "killall"].iter().any(|w| has(w)) && !low.contains(".kill(") && !low.contains(".terminate(") {
        return None;
    }
    let host = std::env::var("LMX_HOST").ok().filter(|h| !h.is_empty())?;
    let stem = host.to_lowercase().trim_end_matches(".exe").to_string();
    let pid = std::env::var("LMX_HOST_PID").unwrap_or_default();
    let own = !pid.is_empty() && has(&pid);
    let narrow = low.contains(".path") || low.contains("commandline") || low.contains("executablepath");
    (own || low.contains(&stem) && !narrow).then_some(host)
}

fn pauses(part: &str) -> bool {
    let low = part.trim().to_lowercase();
    let first = low.split_whitespace().next().unwrap_or("").trim_end_matches(".exe").to_string();
    matches!(first.as_str(), "echo" | "write-host" | "write-output" | "start-sleep" | "sleep" | "timeout" | "wait" | "wait-event")
}

pub fn starts_with_pause(command: &str) -> bool {
    let first = command.split([';', '\n', '|', '&']).next().unwrap_or("").trim().to_lowercase();
    ["start-sleep", "sleep", "timeout"].iter().any(|w| first.starts_with(w))
}

pub fn looks(command: &str) -> bool {
    let list = parts(command);
    !list.is_empty()
        && list.iter().all(|p| {
            let low = p.to_lowercase();
            let first = low.split_whitespace().next().unwrap_or("").trim_start_matches('(').trim_end_matches(".exe").to_string();
            !p.contains('>')
                && (matches!(first.as_str(), "get-process" | "gps" | "tasklist" | "get-childitem" | "gci" | "ls" | "dir" | "tree" | "test-path" | "get-content" | "gc" | "cat" | "type" | "head" | "tail" | "get-item" | "gi" | "get-itemproperty" | "get-command" | "which" | "where" | "where-object" | "findstr" | "find" | "grep" | "rg" | "ps" | "pgrep" | "lsof" | "netstat" | "stat" | "file" | "wc" | "pwd" | "get-location" | "get-date" | "cd" | "set-location" | "resolve-path" | "echo" | "write-host" | "write-output" | "sort" | "convertto-json" | "convertfrom-json" | "measure-object" | "sort-object" | "group-object" | "out-string") || first.starts_with("select-") || first.starts_with("format-"))
        })
}

pub fn after_pause(command: &str) -> String {
    let (mut out, mut now, mut quote) = (Vec::new(), String::new(), None);
    for c in command.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            None if c == '"' || c == '\'' => quote = Some(c),
            _ => {}
        }
        if quote.is_none() && matches!(c, ';' | '\n') {
            out.push(std::mem::take(&mut now));
        } else {
            now.push(c);
        }
    }
    out.push(now);
    out.iter().map(|p| p.trim().trim_start_matches("&&").trim()).filter(|p| !p.is_empty() && !pauses(p)).collect::<Vec<_>>().join("; ")
}

pub fn idles(command: &str) -> bool {
    let list = parts(command);
    list.iter().any(|p| pauses(p))
        && list.iter().all(|p| {
            let low = p.to_lowercase();
            let first = low.split_whitespace().next().unwrap_or("").trim_end_matches(".exe").to_string();
            !p.contains('>') && matches!(first.as_str(), "echo" | "write-host" | "write-output" | "start-sleep" | "sleep" | "timeout" | "wait" | "wait-event" | "tasklist" | "get-process" | "gps" | "ps" | "pgrep" | "findstr" | "find" | "grep" | "select-string" | "where-object" | "select-object" | "sort-object" | "format-table" | "jobs" | "get-job")
        })
}
