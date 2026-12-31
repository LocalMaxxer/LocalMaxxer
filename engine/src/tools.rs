use crate::ipc;
use crate::json::Json;
use crate::tokenizer::ToolCall;
use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub struct AgentCfg {
    pub workspace: PathBuf,
    pub allow: Vec<String>,
    pub bypass: bool,
    pub web_max: usize,
    pub web_secs: u64,
    pub video: bool,
    pub pc: bool,
    pub used: bool,
    pub bot: bool,
    pub session: String,
    pub chat: String,
    pub skills: Vec<PathBuf>,
    pub room: usize,
    pub asked: String,
    pub stop: Option<Arc<std::sync::atomic::AtomicBool>>,
}

impl AgentCfg {
    pub fn new(workspace: PathBuf) -> AgentCfg {
        AgentCfg { workspace, allow: Vec::new(), bypass: false, web_max: 8, web_secs: 240, video: false, pc: false, used: false, bot: false, session: String::new(), chat: String::new(), skills: Vec::new(), room: MODEL_MAX, asked: String::new(), stop: None }
    }
}

pub struct ToolOut {
    pub ok: bool,
    pub model: String,
    pub title: String,
    pub detail: String,
    pub path: Option<String>,
    pub added: usize,
    pub removed: usize,
}

impl ToolOut {
    pub fn ok(title: String, model: String, detail: String) -> ToolOut {
        ToolOut { ok: true, model, title, detail, path: None, added: 0, removed: 0 }
    }
    pub fn err(title: impl Into<String>, msg: impl Into<String>) -> ToolOut {
        let m = msg.into();
        ToolOut { ok: false, model: format!("Error: {m}"), title: title.into(), detail: m, path: None, added: 0, removed: 0 }
    }
    pub fn denied(name: &str) -> ToolOut {
        ToolOut { ok: false, model: "The user declined this action. Do not try it again; ask the user what to do instead or continue another way.".into(), title: format!("{name} was declined"), detail: String::new(), path: None, added: 0, removed: 0 }
    }
}

const MODEL_MAX: usize = 8_000;
const UI_MAX: usize = 40_000;

fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut head = max * 2 / 3;
    while !s.is_char_boundary(head) {
        head -= 1;
    }
    let mut tail = s.len() - (max - head);
    while !s.is_char_boundary(tail) {
        tail += 1;
    }
    format!("{}\n… [{} characters cut] …\n{}", &s[..head], tail - head, &s[tail..])
}

fn tool(name: &str, desc: &str, props: &[(&str, &str, &str)], required: &[&str]) -> String {
    let p: Vec<String> = props
        .iter()
        .map(|(k, t, d)| if d.is_empty() { format!("\"{k}\": {{\"type\": \"{t}\"}}") } else { format!("\"{k}\": {{\"type\": \"{t}\", \"description\": {}}}", Json::from(*d)) })
        .collect();
    let r: Vec<String> = required.iter().map(|k| format!("\"{k}\"")).collect();
    format!("{{\"type\": \"function\", \"function\": {{\"name\": \"{name}\", \"description\": {}, \"parameters\": {{\"type\": \"object\", \"properties\": {{{}}}, \"required\": [{}]}}}}}}\n", Json::from(desc), p.join(", "), r.join(", "))
}

pub fn schema(video: bool, bot: bool) -> String {
    let mut s = String::new();
    s += &tool("read", "Read a file (any text or code, csv, docx, xlsx, pptx, pdf) or list a folder.", &[("path", "string", ""), ("offset", "integer", "first line"), ("limit", "integer", "")], &["path"]);
    s += &tool("write", "Create or overwrite a file. For .docx write markdown, for .xlsx write CSV.", &[("path", "string", ""), ("content", "string", "")], &["path", "content"]);
    s += &tool("edit", "Replace exact text in a file. old must be unique unless all is true.", &[("path", "string", ""), ("old", "string", ""), ("new", "string", ""), ("all", "boolean", "")], &["path", "old", "new"]);
    s += &tool("find", "Find files by name glob and/or text inside files.", &[("name", "string", "glob like *.py"), ("text", "string", ""), ("path", "string", "")], &[]);
    s += &tool("shell", "Run a shell command. background=true for long jobs; pass task to check one.", &[("command", "string", ""), ("dir", "string", ""), ("background", "boolean", ""), ("task", "string", "")], &[]);
    s += &tool("browser", "Web browser. action: search(query), open(url), newtab(url), read, find(text), click(ref), rightclick(ref), hover(ref), type(ref,text), select(ref,text), key(text), copy(ref), scroll(text=up/down), back, download(url or ref), upload(ref,path), tabs, tab(index), close(index). read lists elements with refs.", &[("action", "string", ""), ("query", "string", ""), ("url", "string", ""), ("ref", "integer", ""), ("text", "string", ""), ("path", "string", ""), ("index", "integer", "")], &["action"]);
    s += &tool("ask", "Ask the user and wait for the answer.", &[("question", "string", "")], &["question"]);
    if !bot {
        s += &tool("delegate", "Hand this subtask to a bot. The bot runs in its own chat with its own prompt, workspace and model, does the job and reports back here. Use it when a task fits a bot's job better than this chat, or when the user asks to give work to a bot. One delegate call at a time; wait for its result before delegating again. The user must approve the delegation.", &[("bot", "string", "name of the bot to delegate to"), ("prompt", "string", "the task, self-contained: what to do, which files, what counts as done"), ("context", "string", "optional background from this chat the bot should know")], &["bot", "prompt"]);
        s += &tool("delegate_cycle", "Hand this task to a cycle. The cycle runs its bots one after another, each handing its result to the next, and reports the final result back here. Use it when a task needs several bots in a row, or when the user asks to run a cycle. One delegate_cycle call at a time; wait for its result before delegating again. The user must approve the delegation.", &[("cycle", "string", "name of the cycle to run"), ("prompt", "string", "the task for the cycle, self-contained: what to do, which files, what counts as done"), ("context", "string", "optional background from this chat the cycle should know")], &["cycle", "prompt"]);
    }
    if video {
        s += &tool("video", "Make an MP4 video from an animation script (.js) you wrote with write. action: render(path) renders it and shows it to the user; play(path) shows an .mp4 again.", &[("action", "string", ""), ("path", "string", "")], &["action", "path"]);
    }
    s
}

pub const VIDEO_SKILL: &str = include_str!("../assets/films/skill.md");

pub const FILMS: &[(&str, &str)] = &[("story", include_str!("../assets/films/story.md")), ("ad", include_str!("../assets/films/ad.md")), ("explain", include_str!("../assets/films/explain.md")), ("demo", include_str!("../assets/films/demo.md"))];

pub const FILM_ASK: &str = "Which kind of video does my message ask for? story: people, animals or things that experience something, a mood, a scene, a joke, music. demo: software on a screen, an app, website, tool or game being used, with typing, clicking, code or its interface. ad: any other product, brand, shop, offer or announcement. explain: how or why something works, a lesson, steps, facts or numbers. other: no video is wanted at all, only a greeting or a question that is answered with text. Answer with exactly one word: story, demo, ad, explain or other.";

pub const BRIEF_ASK: &str = "[First write only the brief for this video, as in step 1 of your skill. No script and no tool in this answer. 500 to 900 words, everything decided. Say for every shot, from back to front, which ready pieces you will call, each with its place, size, color and options: at least seven per shot, plus light and something moving in the air (in a demo of software: which interface pieces, what is typed and clicked, and every word on the screen). Name the cast with outfit, colors and size, give pose and mood timelines with exact times, and keep figures at least 0.3 W apart. Say what makes the story charming, funny or exciting, and how it ends. Plan no writing over the picture, unless I asked for words or it is an ad: then one short line at the bottom of the last shot.]";

pub const BRIEF_DEMO: &str = "[First write only the brief for this video. No script and no tool in this answer. 300 to 600 words, everything decided. Begin with the pieces: go through every part of the screen that I describe and name the one ready interface piece that shows it (showroom, chatApp or appFrame, field, uiButton, codePanel, webPage, listRows, statCard, mouse, appLogo) together with the options that make it look like I said. Nothing on the screen is drawn by hand. Then the timeline with exact times: what is typed, when the pointer arrives where and clicks, what appears, how long the result stays. Then the camera and the sound.]";

pub const BRIEF_GO: &str = "[Good. Now write the complete script into one .js file with write. Follow your brief line by line: every ready piece, every color and every time named there is in the script. Then render it.]";

pub fn unfilmed(written: bool) -> String {
    if written { "[Check] There is no finished video yet, because no render worked so far. Correct the script with edit or write it again in a simpler way, then render it with the video tool.".into() } else { "[Check] There is no video yet, only text. The brief is done, do not write it again. Write the complete script into one .js file with write now, then render it with the video tool.".into() }
}

pub const UNSHOWN: &str = "[Check] You changed the script after the last render, so the user still sees the old version. Render the same path once more now.";

pub fn film_wish(messages: &[crate::tokenizer::ChatMessage]) -> String {
    let end = messages.iter().position(|m| m.tool_calls.iter().any(|c| c.name == "video")).unwrap_or(messages.len());
    let all: Vec<&str> = messages[..end].iter().filter(|m| m.role == "user").map(|m| m.content.as_str()).collect();
    all.join("\n\n").chars().take(6000).collect()
}

pub fn film_of(answer: &str) -> &'static str {
    let a = answer.trim().to_lowercase();
    if a.starts_with("other") {
        return "other";
    }
    FILMS.iter().find(|f| a.starts_with(f.0)).or_else(|| FILMS.iter().find(|f| a.contains(f.0))).unwrap_or(&FILMS[0]).0
}

pub fn film_example(kind: &str) -> &'static str {
    FILMS.iter().find(|f| f.0 == kind).unwrap_or(&FILMS[0]).1
}

const VIDEO_LOOKS: &[&str] = &[
    "warm golden hour: low sun from the left, long soft shadows, amber and teal",
    "bright summer day: clear sky, saturated candy colors, white clouds",
    "rainy evening: blue dusk, wet ground with reflections, warm lit windows",
    "soft spring morning: pastel sky, fresh greens, blossom trees, birds",
    "cozy night: deep blue outside, lamps and lit windows, warm light inside",
    "autumn afternoon: orange and red trees, drifting leaves and dust in the light",
    "sunset: violet to orange sky, dark ridges, glowing edges",
    "crisp winter: snow, blue shadows, a warm light somewhere",
    "fresh and airy: light colors, lots of sky, one strong accent color",
    "dreamy dusk: violet and pink sky, first stars, soft halos",
];

pub fn video_look(seed: &str) -> String {
    let h = seed.bytes().fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3));
    let look = VIDEO_LOOKS[((h >> 17) % VIDEO_LOOKS.len() as u64) as usize];
    format!("Suggested look for this video, unless the user names a style or the topic clearly needs another: {look}.")
}

pub fn made_video(messages: &[crate::tokenizer::ChatMessage]) -> bool {
    messages.iter().any(|m| m.tool_calls.iter().any(|c| c.name == "video"))
}

pub fn positional(name: &str, i: usize) -> Option<&'static str> {
    let order: &[&str] = match name {
        "read" => &["path", "offset", "limit"],
        "write" => &["path", "content"],
        "edit" => &["path", "old", "new", "all"],
        "find" => &["name", "text", "path"],
        "shell" => &["command", "dir", "background", "task"],
        "browser" => &["action", "query", "url", "ref", "text", "path", "index"],
        "ask" => &["question"],
        "delegate" => &["bot", "prompt", "context"],
        "delegate_cycle" => &["cycle", "prompt", "context"],
        "video" => &["action", "path"],
        _ => &[],
    };
    order.get(i).copied()
}

const PATHS: &[&str] = &["file_path", "filepath", "filePath", "file", "filename", "file_name"];

fn other_names(tool: &str) -> &'static [(&'static str, &'static [&'static str])] {
    match tool {
        "read" | "video" => &[("path", PATHS)],
        "write" => &[("path", PATHS), ("content", &["contents", "text", "file_text", "body"])],
        "edit" => &[
            ("path", PATHS),
            ("old", &["old_string", "old_str", "old_text", "oldString", "oldText", "search"]),
            ("new", &["new_string", "new_str", "new_text", "newString", "newText", "replace", "replacement"]),
            ("all", &["replace_all", "replaceAll"]),
        ],
        "find" => &[("path", &["dir", "directory", "folder"]), ("text", &["query"]), ("name", &["glob", "include"])],
        "shell" => &[("command", &["cmd"]), ("dir", &["directory", "cwd", "workdir"]), ("task", &["task_id"]), ("background", &["run_in_background"])],
        "delegate" => &[("bot", &["agent", "worker", "name"]), ("prompt", &["task", "instruction", "message"]), ("context", &["background", "info"])],
        "delegate_cycle" => &[("cycle", &["team", "group", "name"]), ("prompt", &["task", "instruction", "message"]), ("context", &["background", "info"])],
        _ => &[],
    }
}

pub fn own_names(c: &mut ToolCall) {
    for (own, others) in other_names(&c.name) {
        if c.args.iter().any(|(n, _)| n == own) {
            continue;
        }
        if let Some(a) = c.args.iter_mut().find(|(n, _)| others.contains(&n.as_str())) {
            a.0 = own.to_string();
        }
    }
}

pub const STYLE: &str = "When you write code in a reply, or a whole file such as a web page, put it in a fenced code block with its language after the opening fence, for example ```html. Write everything else as normal text, with headings, lists or tables where they help.";

pub const SHOW: &str = " The browser tool is a real browser inside this app. Its open action takes a web address, a localhost address or the path of a file on this computer, so you can open and preview a page you made yourself.";

pub const PAGE: &str = " A web page goes into one ```html block with everything in it. The user sees it by clicking Preview above that block, so never tell them to save it as a file.";

pub const DIRECT: &str = "Thinking is off. Begin with the answer itself. Never write down your reasoning, plans, notes to yourself or remarks about what the user is asking.";

pub const NAME_ASK: &str = "Give this chat a short name of 2 to 5 words that says what it is about, written like a headline, in the language of my message. Do not start on the task. Reply with the name only.";

pub const PLAIN: &str = "Tools are turned off in this chat, so you cannot create or save files, run commands or browse the web. If the user asks for that, give them the full result here and mention they can turn tools on with the wrench button under the message box so you can do it for them.";

pub const STATIC_PROMPT: &str = "You are LocalMaxxer, a helpful assistant running on the user's PC. Answer directly when no tool is needed. Use tools for files, commands and the web. Read files before editing. Edits, commands and typing into web pages need the user's approval; never repeat a declined action. Use ask for logins or decisions. Keep thinking short and act early. For facts, rules, prices or news that may have changed, search instead of reasoning from memory: search once, open the one to three best results, then answer and name your sources; stop as soon as you can answer. If a cookie or terms pop-up blocks a page, click its accept button. If the user wants a video made, tell them to use the Video tab. Be brief.";

pub fn pc_schema() -> String {
    let mut s = String::new();
    s += &tool(
        "computer",
        "Control this PC. action: open (app: an app name, a file or folder path, or a website address); close (window: part of its title; the app itself asks about unsaved work); focus (window: part of its title); click, double_click, right_click (id, or x and y); type (text, optional id to click first, enter=true presses Enter after); key (keys like ctrl+s, enter, alt+tab); scroll (amount, positive is down; optional id or x,y); drag (id or x,y to to_id or to_x,to_y); move (id or x,y); wait (ms, only while something is still loading); look (lists more controls; with text, finds controls by name). Set confirmed=true only after the user agreed with ask.",
        &[("action", "string", ""), ("id", "string", "number or exact name of the control"), ("x", "integer", ""), ("y", "integer", ""), ("to_id", "string", ""), ("to_x", "integer", ""), ("to_y", "integer", ""), ("text", "string", ""), ("enter", "boolean", ""), ("keys", "string", ""), ("app", "string", ""), ("window", "string", ""), ("amount", "integer", ""), ("ms", "integer", ""), ("confirmed", "boolean", "")],
        &["action"],
    );
    s += &tool("ask", "Ask the user and wait for the answer.", &[("question", "string", "")], &["question"]);
    s
}

pub const PC_PROMPT: &str = r###"You are PC Maxxer: Qwen 4 running locally on this computer and using it for the user with the computer tool, while the user watches. You see the active window as a list of controls, one per line: number, role, name. Big areas also show [left,top to right,bottom]; controls without a name show @x,y. After an action you get what changed: + lines are new controls, gone lists numbers that disappeared, every other control is still there under the same number.

How to work:
- Do the task with the computer tool, right away. Never write a plan or explain before acting; saying you did something does nothing.
- To get to any app, file, folder or website, use action open once with its name, full path or address. It does the whole job and brings the window to the front, so never use the Start menu, the address bar, a browser shortcut or another app to get there. For example: app=Spotify, app=C:\Users\me\Music, app=bbc.com.
- Use close to close a window or app and focus for one that is already open.
- When you can already tell the next steps, send them together as several computer calls in one reply, in order. Stop where you need to see the result first.
- Every action already waits for the screen and tells you what changed. If nothing changed, it did not work: never repeat it, do something different.
- Inside an app, type the whole text at once instead of clicking keys or buttons one by one, and use shortcuts like ctrl+s.
- type sends text to whatever has focus; give the id of a field to click it first.
- If something you need is not listed, click it by its name, or use look.
- For a canvas, a game or any area without controls, use x and y inside the area's corners.
- When the screen shows the task is done, stop using tools and tell the user in one or two short sentences what you did. If you could not do it, say so and why. Never claim something the screen does not show.

Safety:
- Only touch what the user asked for. Never delete, move, rename or overwrite anything else. Close only the app or window the user named, with close; if it asks about unsaved work, ask the user what to do.
- Before anything that deletes, sends, posts, buys, pays, signs out, installs or changes settings, ask the user with ask, then repeat the action with confirmed=true.
- Never type passwords or payment details; ask the user to type them.
- If the user presses Esc or Stop, everything stops."###;

pub fn pc_context() -> String {
    let hint = if cfg!(windows) {
        "open takes the name of any installed app."
    } else if cfg!(target_os = "macos") {
        "This is a Mac: use cmd instead of ctrl for shortcuts (cmd+s save, cmd+c copy, cmd+v paste, cmd+a select all). The app's menu bar (File, Edit, View) is in the controls list. Apps to open by name: TextEdit, Calculator, Preview, Finder, Safari, or any app in /Applications."
    } else {
        "This is Linux: apps to open by name include the text editor, calculator, files, firefox, or any app in the app menu. Prefer clicking controls by id over x and y."
    };
    format!("System: {}. Today: {}. {hint}", if cfg!(windows) { "Windows" } else if cfg!(target_os = "macos") { "macOS" } else { "Linux" }, today())
}

pub const DO_IT: &str = "\n\nWhen the user wants a file made or changed, or a command run, do it with a tool call right away. Never put the file in your answer instead, and never say it is done before the tool has answered.";

pub fn system_prompt(cfg: &AgentCfg) -> String {    let os = if cfg!(windows) { "Windows, shell is PowerShell".to_string() } else if cfg!(target_os = "macos") { format!("macOS, shell is {}", shell_name()) } else { format!("Linux, shell is {}", shell_name()) };
    format!("Working folder: \"{}\". System: {os}. Today: {}. Web lookups allowed: {}.", cfg.workspace.display(), today(), if cfg.web_max == usize::MAX { "as many as the request needs".to_string() } else { cfg.web_max.to_string() })
}

fn alias(c: &ToolCall, cfg: &AgentCfg) -> ToolCall {
    let a = |k: &str| arg(c, k).map(str::to_string);
    let mk = |name: &str, kv: Vec<(&str, Option<String>)>| ToolCall { name: name.to_string(), args: kv.into_iter().filter_map(|(k, v)| v.map(|v| (k.to_string(), v))).collect() };
    match c.name.as_str() {
        "read" => {
            let p = resolve(cfg, arg(c, "path").unwrap_or("."));
            if p.is_dir() { mk("list_directory", vec![("path", a("path"))]) } else { mk("read_file", vec![("path", a("path")), ("offset", a("offset")), ("limit", a("limit"))]) }
        }
        "write" => mk("write_file", vec![("path", a("path")), ("content", a("content"))]),
        "edit" => mk("edit_file", vec![("path", a("path")), ("old_string", a("old")), ("new_string", a("new")), ("replace_all", a("all"))]),
        "find" => match a("text").filter(|t| !matches!(t.trim(), "" | "*" | ".*")) {
            Some(t) => mk("grep", vec![("query", Some(t)), ("path", a("path")), ("include", a("name"))]),
            None => mk("search_files", vec![("pattern", Some(a("name").unwrap_or_else(|| "*".into()))), ("path", a("path"))]),
        },
        "shell" => match a("command").filter(|t| !t.trim().is_empty()) {
            Some(cmd) => mk("run_shell_command", vec![("command", Some(cmd)), ("directory", a("dir")), ("background", a("background")), ("timeout_seconds", a("timeout"))]),
            None if a("task").is_some() => mk("background_output", vec![("task_id", a("task"))]),
            None => mk("run_shell_command", Vec::new()),
        },
        _ => c.clone(),
    }
}
const TOOL_WORDS: &[&str] = &[
    "search", "google", "googling", "browse", "browsing", "website", "websites", "webpage", "web", "online", "internet", "url", "link", "links",
    "news", "latest", "today", "todays", "tonight", "yesterday", "tomorrow", "current", "currently", "recent", "recently", "price", "prices",
    "stock", "stocks", "weather", "forecast", "score", "scores", "file", "files", "folder", "folders", "directory", "desktop", "documents",
    "downloads", "rename", "delete", "install", "uninstall", "execute", "terminal", "powershell", "cmd", "shell", "script", "compile",
    "deploy", "repo", "repository", "codebase", "spreadsheet", "excel", "docx", "pdf", "csv", "research", "researching", "requirements",
    "requirement", "regulation", "regulations", "law", "laws", "legal", "legally", "visa", "visas", "citizenship", "naturalization",
    "naturalisation", "residency", "permit", "permits", "tax", "taxes", "fee", "fees", "cost", "costs", "salary", "salaries", "population",
    "statistics", "election", "elections", "version", "versions", "release", "released", "review", "reviews", "compare", "comparison", "vs",
    "versus", "sources", "cite", "official", "schedule", "flights", "hotels", "rent", "minimum", "maximum", "deadline", "eligibility", "eligible",
    "video", "videos", "animation", "animate", "animated", "mp4", "reel", "reels", "shorts", "tiktok", "slideshow", "render",
    "browser", "preview", "localhost", "page", "pages", "site", "sites", "webapp",
];

const TOOL_PHRASES: &[&str] = &[
    "look up", "find out", "right now", "this week", "this month", "this year", "last week", "who won", "release date", "how much is",
    "how much does", "what's new", "whats new", "make me a", "build me a", "create a", "make a folder", "make a file", "save it", "save this",
    "save that", "write it to", "write this to", "write to a", "on my pc", "on my computer", "my computer", "my pc", "my files", "my folder",
    "my project", "my code", "my app", "run it", "run this", "run the", "open the", "open my", "open it", "open that", "open up", "show me the", "check the", "fix the bug", "edit the", "read the file",
    "read my", "in this folder", "in the folder", "working folder", "download", "how do i apply", "how to apply", "according to", "find me",
    "look into", "check online", "up to date", "up-to-date", "what are the rules", "is it legal", "do i need a",
];

const EXTS: &[&str] = &[
    "txt", "md", "py", "js", "ts", "tsx", "jsx", "json", "csv", "xlsx", "xls", "docx", "doc", "pdf", "pptx", "html", "htm", "css", "rs", "go",
    "java", "c", "cpp", "h", "cs", "sh", "ps1", "bat", "yaml", "yml", "toml", "ini", "log", "xml", "sql", "png", "jpg", "jpeg", "zip", "exe",
];

const TLDS: &[&str] = &["com", "org", "net", "io", "dev", "ai", "co", "gov", "edu", "uk", "de", "info", "app", "me", "tv", "us", "eu"];

fn strip_attached(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    loop {
        let next = ["<file ", "<image "].iter().filter_map(|t| rest.find(t).map(|i| (i, *t))).min_by_key(|x| x.0);
        let Some((i, tag)) = next else {
            out.push_str(rest);
            return out;
        };
        out.push_str(&rest[..i]);
        let after = &rest[i..];
        let close = if tag == "<file " { "</file>" } else { "</image>" };
        let self_end = after.find("/>");
        let open_end = after.find('>');
        rest = match (open_end, self_end) {
            (Some(o), Some(se)) if se + 1 == o => &after[o + 1..],
            _ => match after.find(close) {
                Some(e) => &after[e + close.len()..],
                None => "",
            },
        };
    }
}

const SAVES: [&str; 14] = ["html", "htm", "css", "js", "ts", "py", "md", "txt", "json", "csv", "svg", "xml", "sh", "bat"];

fn file_name(text: &str) -> Option<String> {
    text.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | '(' | ')')).map(|w| w.trim_end_matches(['.', '!', '?', ':', ';'])).find(|w| w.rsplit_once('.').map(|(stem, ext)| !stem.is_empty() && SAVES.contains(&ext.to_lowercase().as_str()) && !w.contains("://")).unwrap_or(false)).map(str::to_string)
}

fn code_in(text: &str) -> Option<(String, String)> {
    let mut best: Option<(String, String)> = None;
    let mut rest = text;
    while let Some(a) = rest.find("```") {
        let body = &rest[a + 3..];
        let (Some(line), Some(end)) = (body.find('\n'), body.find("\n```")) else { break };
        if line < end {
            let (lang, code) = (body[..line].trim().to_lowercase(), body[line + 1..end].to_string());
            let cut = ["truncated for", "(truncated", "for brevity", "rest of the code", "rest of your code"].iter().any(|w| code.to_lowercase().contains(w));
            if !cut && code.len() > 40 && best.as_ref().map(|b| code.len() > b.1.len()).unwrap_or(true) {
                best = Some((lang, code));
            }
        }
        rest = &body[end + 4..];
    }
    best
}

pub fn file_in(answer: &str, messages: &[crate::tokenizer::ChatMessage]) -> Option<ToolCall> {
    let asked = messages.iter().rev().find(|m| m.role == "user")?;
    let text = strip_attached(&asked.content).to_lowercase();
    let named = file_name(&strip_attached(&asked.content));
    let saves = ["save", "create", "make", "write", "put", "store", "build"].iter().any(|w| text.contains(w)) && ["file", "folder", "workspace"].iter().any(|w| text.contains(w));
    if named.is_none() && !saves {
        return None;
    }
    let (lang, code) = code_in(answer).or_else(|| messages.iter().rev().filter(|m| m.role == "assistant").find_map(|m| code_in(&m.content)))?;
    if code.contains("\"name\"") && (code.contains("\"parameters\"") || code.contains("\"arguments\"")) {
        return None;
    }
    let ext = match lang.as_str() {
        "javascript" => "js",
        "typescript" => "ts",
        "python" => "py",
        "markdown" => "md",
        l if SAVES.contains(&l) => l,
        _ if code.trim_start().starts_with('<') => "html",
        _ => "txt",
    };
    let path = named.or_else(|| messages.iter().rev().filter(|m| m.role == "user").find_map(|m| file_name(&m.content))).unwrap_or_else(|| format!("page.{ext}"));
    Some(ToolCall { name: "write".into(), args: vec![("path".into(), path), ("content".into(), code)] })
}

pub fn wants_tools(messages: &[crate::tokenizer::ChatMessage]) -> bool {
    if messages.iter().any(|m| m.role == "tool" || !m.tool_calls.is_empty()) {
        return true;
    }
    let Some(last) = messages.iter().rev().find(|m| m.role == "user") else { return false };
    let text = strip_attached(&last.content).to_lowercase();
    if text.contains("http://") || text.contains("https://") || text.contains("www.") || text.contains(":\\") || text.contains("~/") || text.contains("./") {
        return true;
    }
    if TOOL_PHRASES.iter().any(|p| text.contains(p)) {
        return true;
    }
    for raw in text.split(|c: char| c.is_whitespace() || c == ',' || c == '(' || c == ')' || c == '"' || c == '\'') {
        let w = raw.trim_matches(|c: char| !c.is_alphanumeric() && c != '.' && c != '/' && c != '\\' && c != '_' && c != '-');
        if w.is_empty() {
            continue;
        }
        let bare = w.trim_matches(|c: char| !c.is_alphanumeric());
        if TOOL_WORDS.contains(&bare) {
            return true;
        }
        if let Ok(y) = bare.parse::<u32>() {
            if (2000..=2100).contains(&y) {
                return true;
            }
        }
        if let Some((stem, ext)) = w.trim_end_matches('.').rsplit_once('.') {
            if !stem.is_empty() && stem.chars().any(|c| c.is_alphabetic()) && (EXTS.contains(&ext) || TLDS.contains(&ext)) {
                return true;
            }
        }
        if w.contains('/') && w.len() > 2 && w.chars().filter(|c| *c == '/').count() >= 1 && w.chars().any(|c| c.is_alphabetic()) && !w.starts_with('/') && !w.ends_with('/') && w.split('/').all(|p| !p.is_empty()) {
            return true;
        }
    }
    false
}

pub fn today() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn arg<'a>(c: &'a ToolCall, k: &str) -> Option<&'a str> {
    c.args.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str())
}

fn arg_num(c: &ToolCall, k: &str) -> Option<usize> {
    arg(c, k).and_then(|v| v.trim().parse::<f64>().ok()).map(|v| v.max(0.0) as usize)
}

fn arg_bool(c: &ToolCall, k: &str) -> bool {
    arg(c, k).map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes")).unwrap_or(false)
}

fn normalize(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn from_linux(raw: &str) -> Option<&str> {
    let rest = raw.strip_prefix('/').filter(|r| cfg!(windows) && !r.starts_with(['/', '\\']))?;
    let mut parts = rest.splitn(3, ['/', '\\']);
    let first = parts.next().filter(|f| f.len() > 1)?;
    if Path::new(&format!("\\{first}")).is_dir() {
        return None;
    }
    Some(match first {
        "home" | "Users" | "mnt" => parts.nth(1).unwrap_or(""),
        "tmp" | "workspace" | "app" | "root" | "content" | "data" | "var" | "opt" | "project" => rest[first.len()..].trim_start_matches(['/', '\\']),
        _ => rest,
    })
}

fn is_page(t: &str) -> bool {
    let low = t.to_ascii_lowercase();
    ["<!doctype html", "<html", "<body", "<head"].iter().any(|k| low.contains(k))
}

pub fn meant(c: &ToolCall) -> Option<ToolCall> {
    if c.name != "browser" || arg(c, "action").is_some_and(|a| matches!(a.trim().to_ascii_lowercase().as_str(), "type" | "find" | "select")) {
        return None;
    }
    let page = ["content", "html", "code", "body", "text"].iter().find_map(|k| arg(c, k)).filter(|t| is_page(t))?;
    let named = ["path", "file", "filename", "name", "url"].iter().filter_map(|k| arg(c, k)).map(|p| p.trim().trim_start_matches("file://")).find(|p| {
        let low = p.to_ascii_lowercase();
        (low.ends_with(".html") || low.ends_with(".htm")) && !low.starts_with("http")
    });
    let path = named.map(|p| p.strip_prefix('/').filter(|r| r.as_bytes().get(1) == Some(&b':')).unwrap_or(p).to_string()).unwrap_or_else(|| {
        let low = page.to_ascii_lowercase();
        let title = low.find("<title>").and_then(|a| low[a + 7..].find("</title>").map(|b| low[a + 7..a + 7 + b].to_string())).unwrap_or_default();
        let slug: String = title.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '-' }).collect::<String>().split('-').filter(|w| !w.is_empty()).take(4).collect::<Vec<_>>().join("-");
        format!("{}.html", if slug.is_empty() { "page" } else { &slug })
    });
    Some(ToolCall { name: "write".into(), args: vec![("path".into(), path), ("content".into(), page.to_string())] })
}

pub fn resolve(cfg: &AgentCfg, p: &str) -> PathBuf {
    let mut raw = p.trim().trim_matches('"');
    if let Some(r) = from_linux(raw) {
        raw = r;
    }
    while raw.len() > 1 && raw.ends_with('.') && !raw.ends_with("..") && !raw.ends_with("/.") && !raw.ends_with("\\.") {
        raw = &raw[..raw.len() - 1];
    }
    let whole;
    if cfg!(windows) && (raw.contains("./") || raw.contains(".\\")) {
        whole = raw.split_inclusive(['/', '\\']).map(|s| {
            let name = s.trim_end_matches(['/', '\\']);
            if name.chars().all(|c| c == '.') { s.to_string() } else { format!("{}{}", name.trim_end_matches('.'), &s[name.len()..]) }
        }).collect::<String>();
        raw = &whole;
    }
    let home = if raw == "~" || raw.starts_with("~/") || raw.starts_with("~\\") { home_dir() } else { None };
    let path = match &home {
        Some(h) => h.join(raw[1..].trim_start_matches(['/', '\\'])),
        None => PathBuf::from(raw),
    };
    let p = normalize(&if path.is_absolute() { path } else { cfg.workspace.join(path) });
    let p = mistyped(cfg, &p).unwrap_or(p);
    shortened(cfg, &p).unwrap_or(p)
}

fn shortened(cfg: &AgentCfg, p: &Path) -> Option<PathBuf> {
    if cfg.asked.is_empty() {
        return None;
    }
    let own = normalize(&cfg.workspace);
    let above = |d: &Path| fold(d.to_string_lossy().into_owned()) != fold(own.to_string_lossy().into_owned()) && under(d, &own);
    let (dir, file) = if above(p) { (p, None) } else { (p.parent()?, p.file_name()) };
    let said = cfg.asked.to_lowercase();
    let named = dir.file_name().map(|n| said.contains(&n.to_string_lossy().to_lowercase())).unwrap_or(false);
    let wide = ["folder above", "parent folder", "one level up", "outside", "home folder", "user folder", "drive", "disk", "my pc", "computer", "other folder", "another folder"].iter().any(|w| said.contains(w));
    if !above(dir) || named || wide {
        return None;
    }
    match file {
        None => Some(own),
        Some(f) => (!p.exists()).then(|| own.join(f)),
    }
}

fn mistyped(cfg: &AgentCfg, p: &Path) -> Option<PathBuf> {
    if p.exists() || p.parent().map(|d| d.exists()).unwrap_or(true) {
        return None;
    }
    let same = |a: Component, b: Component| a.as_os_str().eq_ignore_ascii_case(b.as_os_str());
    let begins = p.components().filter(|c| matches!(c, Component::Normal(_))).zip(cfg.workspace.components().filter(|c| matches!(c, Component::Normal(_)))).next().map(|(a, b)| same(a, b)).unwrap_or(false);
    let own = cfg.workspace.components().next_back()?;
    let parts: Vec<Component> = p.components().collect();
    let at = parts.iter().rposition(|c| same(*c, own))?;
    let q = parts[at + 1..].iter().fold(cfg.workspace.clone(), |d, c| d.join(c.as_os_str()));
    (begins && (q.exists() || q.parent().map(|d| d.exists()).unwrap_or(false))).then_some(q)
}

pub fn home_dir() -> Option<PathBuf> {
    let v = if cfg!(windows) { std::env::var_os("USERPROFILE") } else { std::env::var_os("HOME") };
    v.filter(|s| !s.is_empty()).map(PathBuf::from)
}

fn fold(s: String) -> String {
    if cfg!(any(windows, target_os = "macos")) { s.to_lowercase() } else { s }
}

fn under(dir: &Path, p: &Path) -> bool {
    let a = fold(p.to_string_lossy().into_owned());
    let b = fold(normalize(dir).to_string_lossy().into_owned());
    a == b || a.starts_with(&(b.trim_end_matches(['\\', '/']).to_string() + std::path::MAIN_SEPARATOR_STR))
}

fn inside(cfg: &AgentCfg, p: &Path) -> bool {
    under(&cfg.workspace, p)
}

fn rel(cfg: &AgentCfg, p: &Path) -> String {
    p.strip_prefix(&cfg.workspace).map(|r| r.display().to_string()).unwrap_or_else(|_| p.display().to_string()).replace('\\', "/")
}

pub fn kind(name: &str) -> &'static str {
    match name {
        "read" | "find" | "list_directory" | "read_file" | "search_files" | "grep" => "read",
        "write" | "edit" | "write_file" | "edit_file" => "edit",
        "shell" | "run_shell_command" | "background_output" => "exec",
        "browser" | "web_search" | "web_fetch" => "web",
        "ask" | "ask_user" => "ask",
        "delegate" => "delegate",
        "delegate_cycle" => "delegate",
        "video" => "video",
        "computer" => "pc",
        _ => "other",
    }
}

pub const DOC_EXT: [&str; 6] = ["docx", "xlsx", "pptx", "pdf", "xlsm", "odt"];

pub fn is_doc(p: &str) -> bool {
    let l = p.trim().trim_matches('"').to_ascii_lowercase();
    DOC_EXT.iter().any(|e| l.ends_with(&format!(".{e}")))
}

pub fn is_delegated(c: &ToolCall) -> bool {
    match c.name.as_str() {
        "browser" | "web_search" | "web_fetch" | "video" | "delegate" | "delegate_cycle" => true,
        "read" => arg(c, "path").is_some_and(|p| is_doc(p) || p.contains('*')),
        "write" => arg(c, "path").map(is_doc).unwrap_or(false),
        _ => false,
    }
}

const DROPS: [&str; 24] = ["delete", "deleting", "remove", "removing", "erase", "lösch", "entfern", "supprim", "enlev", "elimina", "elimine", "borra", "quita", "apaga", "rimuov", "cancella", "verwijder", "usuń", "obriš", "obris", "ukloni", "удал", "删除", "削除"];
const TURNS: [&str; 16] = ["make", "change", "add", "rename", "move", "replace", "fix", "give", "put", "translate", "convert", "turn", "update", "correct", "swap", "set"];

fn drops(text: &str) -> bool {
    let t = text.to_lowercase();
    t.contains("get rid of") || DROPS.iter().any(|w| if w.is_ascii() { t.split(|c: char| !c.is_alphanumeric()).any(|x| x.starts_with(w)) } else { t.contains(w) })
}

pub fn cuts(call: &ToolCall, ask: &str, said: &str) -> bool {
    let (Some(old), Some(new)) = (arg(call, "old"), arg(call, "new")) else { return false };
    let mixed = ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| TURNS.contains(&w));
    call.name == "edit" && !old.trim().is_empty() && old == new && if mixed { drops(said) && drops(ask) } else { drops(ask) }
}

pub fn begs(question: &str) -> bool {
    let q = question.trim().to_lowercase();
    let asks = ["may i ", "can i ", "shall i ", "should i go ahead", "should i proceed", "is it ok if i ", "is it okay if i ", "do you approve", "do i have permission", "do i have your permission"].iter().any(|s| q.starts_with(s));
    asks && !q.contains(" or ") && ["edit", "write", "change", "create", "save", "update", "overwrite", "replace", "fix", "proceed", "go ahead", "approve", "permission"].iter().any(|w| q.contains(w))
}

pub fn at_home(c: &ToolCall, was: bool) -> bool {
    let act = arg(c, "action").map(|a| a.trim().to_ascii_lowercase()).unwrap_or_default();
    c.name == "browser" && if matches!(act.as_str(), "open" | "newtab") { opens_here(c).is_some() } else { was }
}

const OPEN_NET: &str = " Note: 0.0.0.0 opens this server to every device in the network, and the system then asks the user to allow that. Use 127.0.0.1 unless the user wants other devices to reach it.";

fn opens_net(text: &str) -> &'static str {
    if text.contains("0.0.0.0") && (text.len() < 400 || ["host", "listen", "bind", "HOST", "ADDR", "addr"].iter().any(|w| text.contains(w))) { OPEN_NET } else { "" }
}

fn opens_here(c: &ToolCall) -> Option<Option<PathBuf>> {
    let act = arg(c, "action")?.trim().to_ascii_lowercase();
    if c.name != "browser" || !matches!(act.as_str(), "open" | "newtab") {
        return None;
    }
    let to = arg(c, "url").or(arg(c, "text"))?.trim().trim_matches(['"', '\'']);
    let low = to.to_ascii_lowercase();
    let host = low.trim_start_matches("https://").trim_start_matches("http://");
    if ["localhost", "127.", "[::1]"].iter().any(|h| host.starts_with(h)) {
        return Some(None);
    }
    let file = low.strip_prefix("file:").map(|r| to[to.len() - r.trim_start_matches('/').len()..].replace("%20", " "));
    match file {
        Some(f) => Some(Some(PathBuf::from(if cfg!(windows) { f } else { format!("/{f}") }))),
        None if low.contains("://") => None,
        None => Some(PathBuf::from(to)).filter(|p| p.is_absolute()).map(Some),
    }
}

pub fn needs_approval(c: &ToolCall, cfg: &AgentCfg) -> bool {
    if c.name == "browser" && arg(c, "action").map(|a| a.trim().eq_ignore_ascii_case("upload")).unwrap_or(false) {
        return true;
    }
    if cfg.bypass {
        return false;
    }
    if let Some(at) = opens_here(c) {
        return at.map(|p| !inside(cfg, &p)).unwrap_or(true);
    }
    match kind(&c.name) {
        "read" => {
            let p = arg(c, "path").map(|p| resolve(cfg, p)).unwrap_or_else(|| cfg.workspace.clone());
            !inside(cfg, &p) && !cfg.skills.iter().any(|d| under(d, &p))
        }
        "edit" => true,
        "delegate" => true,
        "delegate_cycle" => true,
        "exec" => arg(c, "command").map(|s| !s.trim().is_empty()).unwrap_or(false),
        "web" => matches!(arg(c, "action").map(|a| a.trim().to_ascii_lowercase()).as_deref(), Some("click") | Some("type") | Some("key") | Some("select") | Some("rightclick") | Some("download")),
        _ => false,
    }
}

pub fn preview(c: &ToolCall, cfg: &AgentCfg) -> String {
    if c.name == "browser" {
        let act = arg(c, "action").unwrap_or("");
        return match act {
            "type" => format!("Type into element [{}]:\n{}", arg(c, "ref").unwrap_or("?"), arg(c, "text").unwrap_or("")),
            "upload" => format!("Upload this file from your PC to the page (element [{}]):\n{}", arg(c, "ref").unwrap_or("?"), resolve(cfg, arg(c, "path").unwrap_or("")).display()),
            "download" => format!("Download {} into the working folder", arg(c, "url").or(arg(c, "ref")).unwrap_or("the file")),
            "select" => format!("Choose “{}” in dropdown [{}]", arg(c, "text").unwrap_or(""), arg(c, "ref").unwrap_or("?")),
            "click" => format!("Click element [{}] on the current page", arg(c, "ref").unwrap_or("?")),
            "key" => format!("Press {}", arg(c, "text").unwrap_or("")),
            other => format!("{other} {}", arg(c, "url").or(arg(c, "query")).unwrap_or("")),
        };
    }
    let c = &alias(c, cfg);
    match c.name.as_str() {
        "run_shell_command" => format!("{}{}", arg(c, "command").unwrap_or(""), arg(c, "directory").map(|d| format!("\n(in {d})")).unwrap_or_default()),
        "write_file" => {
            let p = resolve(cfg, arg(c, "path").unwrap_or(""));
            let new = arg(c, "content").unwrap_or("");
            let old = std::fs::read_to_string(&p).ok();
            match old {
                Some(o) => clip(&diff(&o, new), UI_MAX),
                None => clip(&new.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), UI_MAX),
            }
        }
        "edit_file" => {
            let o = arg(c, "old_string").unwrap_or("");
            let n = arg(c, "new_string").unwrap_or("");
            clip(&diff(o, n), UI_MAX)
        }
        "delegate" => format!("Give the bot “{}” this task:\n{}", arg(c, "bot").unwrap_or("?"), clip(arg(c, "prompt").unwrap_or(""), UI_MAX)),
        "delegate_cycle" => format!("Give the cycle “{}” this task:\n{}", arg(c, "cycle").unwrap_or("?"), clip(arg(c, "prompt").unwrap_or(""), UI_MAX)),
        _ => c.args.iter().map(|(k, v)| format!("{k}: {}", clip(v, 400))).collect::<Vec<_>>().join("\n"),
    }
}

fn diff(old: &str, new: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (mut s, mut e) = (0usize, 0usize);
    while s < a.len() && s < b.len() && a[s] == b[s] {
        s += 1;
    }
    while e < a.len() - s && e < b.len() - s && a[a.len() - 1 - e] == b[b.len() - 1 - e] {
        e += 1;
    }
    let mut out = Vec::new();
    let ctx = 3;
    for l in &a[s.saturating_sub(ctx)..s] {
        out.push(format!(" {l}"));
    }
    for l in &a[s..a.len() - e] {
        out.push(format!("-{l}"));
    }
    for l in &b[s..b.len() - e] {
        out.push(format!("+{l}"));
    }
    for l in &a[a.len() - e..(a.len() - e + ctx).min(a.len())] {
        out.push(format!(" {l}"));
    }
    out.join("\n")
}

fn counts(old: &str, new: &str) -> (usize, usize) {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    let (mut s, mut e) = (0usize, 0usize);
    while s < a.len() && s < b.len() && a[s] == b[s] {
        s += 1;
    }
    while e < a.len() - s && e < b.len() - s && a[a.len() - 1 - e] == b[b.len() - 1 - e] {
        e += 1;
    }
    (b.len() - s - e, a.len() - s - e)
}

pub fn run_local(c: &ToolCall, cfg: &AgentCfg) -> ToolOut {
    if c.name == "computer" {
        return crate::desktop::tool(c);
    }
    let c = &alias(c, cfg);
    if c.name == "write_file" {
        if let Some(why) = blind(c, cfg) {
            return ToolOut::err("Did not overwrite a file", why);
        }
    }
    let r = match c.name.as_str() {
        "list_directory" => list_dir(c, cfg),
        "read_file" => read_file(c, cfg),
        "write_file" => write_file(c, cfg),
        "edit_file" => edit_file(c, cfg),
        "search_files" => search_files(c, cfg),
        "grep" => grep(c, cfg),
        "run_shell_command" => shell(c, cfg),
        "background_output" => need(c, "task_id").and_then(|id| watch(id.trim(), cfg)),
        "delegate" => Err("delegation is not wired up in this build yet; the app side comes next".to_string()),
        "delegate_cycle" => Err("cycle delegation is not wired up in this build yet; the app side comes next".to_string()),
        other => Err(format!("there is no tool called {other}")),
    };
    match r {
        Ok(o) => {
            if let Some(p) = arg(c, "path").filter(|_| matches!(c.name.as_str(), "read_file" | "write_file" | "edit_file")) {
                crate::chores::learn(&cfg.chat, &resolve(cfg, p));
            }
            o
        }
        Err(e) => ToolOut::err(format!("{} failed", label(&c.name)), e),
    }
}

fn blind(c: &ToolCall, cfg: &AgentCfg) -> Option<String> {
    let p = resolve(cfg, arg(c, "path")?);
    if crate::chores::knows(&cfg.chat, &p) {
        return None;
    }
    let lines = crate::files::load(&p).ok()?.0.lines().count();
    let new = arg(c, "content").unwrap_or("").lines().count();
    (lines >= 20 && new * 5 < lines * 3).then(|| format!("not saved: {} already exists with {lines} lines, and you have not read it in this chat. The new content has only {new} lines, so most of that would be lost. Read it first, then change the parts you need with edit. To add something at the end, use edit with an empty old.", p.display()))
}

pub fn label(name: &str) -> &'static str {
    match name {
        "read" => "Reading",
        "write" => "Writing a file",
        "edit" => "Editing a file",
        "find" => "Searching files",
        "shell" => "Running a command",
        "browser" => "Browsing",
        "ask" => "Question",
        "delegate" => "Delegating to a bot",
        "delegate_cycle" => "Delegating to a cycle",
        "video" => "Making a video",
        "computer" => "Using your PC",
        "list_directory" => "Listing a folder",
        "read_file" => "Reading a file",
        "write_file" => "Writing a file",
        "edit_file" => "Editing a file",
        "search_files" => "Finding files",
        "grep" => "Searching files",
        "run_shell_command" => "Running a command",
        "background_output" => "Checking a background task",
        "web_search" => "Searching the web",
        "web_fetch" => "Opening a page",
        "ask_user" => "Question",
        _ => "Tool",
    }
}

fn need<'a>(c: &'a ToolCall, k: &str) -> Result<&'a str, String> {
    let public = match k { "old_string" => "old", "task_id" => "task", "pattern" => "name", "query" => "text", "directory" => "dir", other => other };
    arg(c, k).ok_or(format!("missing the {public} parameter"))
}

fn list_dir(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, arg(c, "path").unwrap_or("."));
    let mut items: Vec<(bool, String, u64)> = std::fs::read_dir(&p)
        .map_err(|e| format!("{}: {e}", p.display()))?
        .flatten()
        .map(|e| {
            let md = e.metadata().ok();
            (md.as_ref().map(|m| m.is_dir()).unwrap_or(false), e.file_name().to_string_lossy().into_owned(), md.map(|m| m.len()).unwrap_or(0))
        })
        .collect();
    items.sort_by(|a, b| b.0.cmp(&a.0).then(a.1.to_lowercase().cmp(&b.1.to_lowercase())));
    let total = items.len();
    let lines: Vec<String> = items.iter().take(500).map(|(d, n, s)| if *d { format!("{n}/") } else { format!("{n}  ({})", human(*s)) }).collect();
    let mut text = lines.join("\n");
    if total > 500 {
        text += &format!("\n… and {} more", total - 500);
    }
    if total == 0 {
        text = "(empty folder)".into();
    }
    let papers = items.iter().filter(|i| !i.0 && is_doc(&i.1)).count();
    let small = items.iter().filter(|i| !i.0 && i.2 < 20_000).count();
    if papers >= 5 || small >= 40 {
        text += "\n[read can open many of these at once, also Word, Excel and PDF files, with a pattern as the path, for example this folder and *.docx]";
    }
    let name = rel(cfg, &p);
    let name = if name.is_empty() { "the working folder".to_string() } else { name };
    Ok(ToolOut::ok(format!("Listed {name} · {total} item{}", if total == 1 { "" } else { "s" }), format!("{}{}:\n{text}", if arg(c, "path").is_some() { "" } else { "No path was given, so this is only the working folder. To read a file, pass its path.\n" }, p.display()), text))
}

fn human(n: u64) -> String {
    if n >= 1 << 30 {
        format!("{:.1} GB", n as f64 / (1u64 << 30) as f64)
    } else if n >= 1 << 20 {
        format!("{:.1} MB", n as f64 / (1u64 << 20) as f64)
    } else if n >= 1 << 10 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else {
        format!("{n} B")
    }
}

fn nearby(p: &Path) -> String {
    let Some(dir) = p.ancestors().skip(1).find(|d| d.is_dir()) else { return String::new() };
    let mut names: Vec<String> = std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| format!("{}{}", e.file_name().to_string_lossy(), if e.path().is_dir() { "/" } else { "" })).collect();
    names.sort();
    let many = names.len();
    names.truncate(40);
    match many {
        0 => format!(" {} is empty.", dir.display()),
        _ => format!(" {} holds: {}{}", dir.display(), names.join(", "), if many > 40 { format!(" and {} more.", many - 40) } else { ".".into() }),
    }
}

fn open_text(p: &Path) -> Result<(String, crate::files::Kind), String> {
    crate::files::load(p).map_err(|e| if p.exists() { e } else { format!("{e}{}", nearby(p)) })
}

fn read_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let off = arg_num(c, "offset").unwrap_or(1).max(1);
    let lim = arg_num(c, "limit").unwrap_or(usize::MAX).max(1);
    let most = cfg.room.saturating_sub(300).max(2_000);
    if crate::files::huge(&p) {
        let got = crate::files::piece(&p, off - 1, lim, most)?;
        let e = off - 1 + got.lines.len();
        let body = got.lines.join("\n");
        let mut o = ToolOut::ok(format!("Read {} · lines {off}-{e} of {}", rel(cfg, &p), got.all), format!("{body}\n[showing lines {off}-{e} of {}; read more with offset={}. This file is very big: use find with text to get to the right lines.]", got.all, e + 1), clip(&body, UI_MAX));
        o.path = Some(p.display().to_string());
        return Ok(o);
    }
    let (text, _) = open_text(&p)?;
    let lines: Vec<&str> = text.lines().collect();
    if off > 1 && off > lines.len() {
        return Ok(ToolOut::ok(format!("Read {} · {} line{}", rel(cfg, &p), lines.len(), if lines.len() == 1 { "" } else { "s" }), format!("[The file has only {} lines, so there is nothing from line {off} on. That was the whole file.]", lines.len()), String::new()));
    }
    let s = (off - 1).min(lines.len());
    let mut e = s.saturating_add(lim).min(lines.len());
    let mut size = 0;
    for (i, l) in lines[s..e].iter().enumerate() {
        size += l.len() + 1;
        if size > most && i > 0 {
            e = s + i;
            break;
        }
    }
    let mut body = lines[s..e].join("\n");
    if body.len() > most {
        body = clip(&body, most);
    }
    let more = if e < lines.len() { format!("\n[showing lines {}-{} of {}; read more with offset={}. To get one entry of a long file, use find with a part of its text. To change it, use edit with only that line.]", s + 1, e, lines.len(), e + 1) } else { String::new() };
    let title = if s == 0 && e == lines.len() { format!("Read {} · {} line{}", rel(cfg, &p), lines.len(), if lines.len() == 1 { "" } else { "s" }) } else { format!("Read {} · lines {}-{} of {}", rel(cfg, &p), s + 1, e, lines.len()) };
    let mut o = ToolOut::ok(title, format!("{}{more}", body), clip(&lines[s..e].join("\n"), UI_MAX));
    o.path = Some(p.display().to_string());
    Ok(o)
}

fn write_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let content = need(c, "content")?;
    let web = p.extension().map(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")).unwrap_or(false);
    let tags = content.match_indices('<').any(|(i, _)| content[i + 1..].starts_with(|c: char| c.is_ascii_alphabetic() || c == '!'));
    if web && !tags {
        return Err("not saved: this is an HTML file, but the content has no HTML tags, so a browser would show plain text. Call write again with the whole page: <!DOCTYPE html>, <style> with the design, and the text inside tags.".into());
    }
    let was = crate::files::load(&p).ok();
    let kind = was.as_ref().map(|w| w.1).unwrap_or(crate::files::Kind::Utf8);
    let old = was.map(|w| w.0);
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("{}: {e}", dir.display()))?;
    }
    let spare = if old.as_ref().is_some_and(|o| o.lines().count() >= 20) && !crate::chores::knows(&cfg.chat, &p) { crate::chores::spare(&p) } else { None };
    let spare = spare.map(|s| format!(" This file was already there and you had not read it. The old version is kept at {}, look there if something is missing now.", s.display())).unwrap_or_default();
    crate::files::save(&p, content, kind)?;
    let (added, removed) = match &old {
        Some(o) => counts(o, content),
        None => (content.lines().count(), 0),
    };
    let verb = if old.is_some() { "Rewrote" } else { "Created" };
    let bare = if web && !content.to_ascii_lowercase().contains("<body") && !["{%", "{{", "<%", "<?"].iter().any(|m| content.contains(m)) { " The page has no <body> yet, so a browser shows nothing. Add the <body> with the content before </html> with edit." } else { "" };
    let mut o = ToolOut::ok(format!("{verb} {}", rel(cfg, &p)), format!("{verb} {} ({} lines).{bare}{spare}{}", p.display(), content.lines().count(), opens_net(content)), match &old {
        Some(o) => clip(&diff(o, content), UI_MAX),
        None => clip(&content.lines().map(|l| format!("+{l}")).collect::<Vec<_>>().join("\n"), UI_MAX),
    });
    o.path = Some(p.display().to_string());
    o.added = added;
    o.removed = removed;
    Ok(o)
}

fn seam(text: &str, shut: &[&str]) -> usize {
    let low = text.to_ascii_lowercase();
    let mut at = low.len();
    loop {
        let t = low[..at].trim_end();
        match shut.iter().find(|s| t.ends_with(**s)) {
            Some(s) => at = t.len() - s.len(),
            None => return at,
        }
    }
}

fn edit_file(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let p = resolve(cfg, need(c, "path")?);
    let old_s = need(c, "old_string")?;
    let new_s = arg(c, "new_string").ok_or("missing the new parameter, so nothing was changed. Pass the text that should stand there instead, or an empty new to delete the old text.")?;
    if old_s.is_empty() && !new_s.is_empty() && p.is_file() {
        let (text, kind) = open_text(&p)?;
        let nl = if text.contains("\r\n") { "\r\n" } else { "\n" };
        let web = p.extension().map(|e| e.eq_ignore_ascii_case("html") || e.eq_ignore_ascii_case("htm")).unwrap_or(false);
        let start = new_s.trim_start().to_ascii_lowercase();
        if web && !text.trim().is_empty() && (start.starts_with("<!doctype") || start.starts_with("<html")) {
            return Err("new is a whole page, but this file already has one, so nothing was changed. Pass only the piece that comes next, or put the text that is wrong in old and the corrected text in new.".into());
        }
        let shut: &[&str] = if start.starts_with('<') { &["</body>", "</html>"] } else { &["</script>", "</body>", "</html>"] };
        let at = if web { seam(&text, shut) } else { text.len() };
        let own = if web && at < text.len() { seam(new_s, shut) } else { new_s.len() };
        let (head, tail) = text.split_at(at);
        let gap = if head.is_empty() || head.ends_with('\n') { "" } else { nl };
        let more = new_s[..own].replace("\r\n", "\n").replace('\n', nl);
        let table = p.extension().map(|e| e.eq_ignore_ascii_case("csv") || e.eq_ignore_ascii_case("tsv")).unwrap_or(false);
        let more = if table { more.trim_start_matches(['\r', '\n']).to_string() } else { more };
        let last = if tail.is_empty() || more.ends_with('\n') { "" } else { nl };
        let updated = format!("{head}{gap}{more}{last}{}", tail.trim_start());
        crate::files::save(&p, &updated, kind)?;
        let (added, removed) = counts(&text, &updated);
        let mut o = ToolOut::ok(format!("Edited {}", rel(cfg, &p)), format!("Edited {}: old was empty, so new was added at the end ({added} lines).", p.display()), clip(&diff("", new_s), UI_MAX));
        o.path = Some(p.display().to_string());
        o.added = added;
        o.removed = removed;
        return Ok(o);
    }
    if old_s.is_empty() {
        return Err("old is empty; use write to create a file".into());
    }
    if old_s.contains(" characters cut] …") || old_s.contains(" characters left out here") {
        return Err("old contains a mark where a long text was shortened, which is not in the file. Read those lines with offset and limit first, then pass only the few real lines you want to change.".into());
    }
    let (text, kind) = open_text(&p)?;
    let crlf = text.matches("\r\n").count() * 2 > text.matches('\n').count();
    let fit = |s: &str| if crlf { s.replace("\r\n", "\n").replace('\n', "\r\n") } else { s.replace("\r\n", "\n") };
    if fit(old_s) == fit(new_s) {
        let mut o = ToolOut::ok(format!("Nothing to change in {}", rel(cfg, &p)), "old and new are exactly the same, so nothing was changed. The file already says this. If that is right, this part is done or was already correct: say so and go on with the next open part of the request. If not, put the corrected text in new, or leave new empty to delete the old text.".into(), String::new());
        o.path = Some(p.display().to_string());
        return Ok(o);
    }
    let all = arg_bool(c, "replace_all");
    let (places, put, near) = match crate::files::spot(&text, &fit(old_s), new_s) {
        crate::files::Spot::Here(at) => (at, fit(new_s), false),
        crate::files::Spot::Near(a, b, new) => (vec![(a, b)], fit(&new), true),
        crate::files::Spot::Many(n) => return Err(format!("old appears {n} times; add more surrounding lines to make it unique, or set all=true")),
        crate::files::Spot::Gone(why) => return Err(format!("old was not found in the file, so nothing was changed.{why}\nCopy the exact text from there into old.")),
    };
    let n = places.len();
    if n > 1 && !all {
        return Err(format!("old appears {n} times; add more surrounding lines to make it unique, or set all=true"));
    }
    let mut updated = text.clone();
    places.iter().rev().for_each(|(a, b)| updated.replace_range(*a..*b, &put));
    crate::files::save(&p, &updated, kind)?;
    let odd = crate::files::odd_bracket(&p, &updated).filter(|_| crate::files::strict(&p) || crate::files::odd_bracket(&p, &text).is_none());
    let odd = odd.map(|o| format!(" But the file is broken now: {o}. Fix that before you run it.")).unwrap_or_default();
    let (added, removed) = counts(&text, &updated);
    let mut o = ToolOut::ok(format!("Edited {}", rel(cfg, &p)), format!("Edited {} ({} replacement{}).{}", p.display(), if all { n } else { 1 }, if all && n > 1 { "s" } else { "" }, if near { " old differed from the file only in spaces, so the matching lines were taken." } else { "" }) + &odd, clip(&diff(old_s, new_s), UI_MAX));
    o.path = Some(p.display().to_string());
    o.added = added;
    o.removed = removed;
    Ok(o)
}

fn search_files(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let pat = need(c, "pattern")?;
    let root = resolve(cfg, arg(c, "path").unwrap_or("."));
    if !root.exists() {
        return Err(format!("{} does not exist{}", root.display(), nearby(&root)));
    }
    let names = crate::files::Names::new(pat);
    let (mut hits, mut all) = (Vec::new(), 0usize);
    let trip = crate::files::walk(&root, |_, r| {
        if names.has(r) {
            all += 1;
            if hits.len() < 300 {
                hits.push(r.to_string());
            }
        }
        true
    });
    let more = if all > hits.len() { format!("\n… and {} more. Use a narrower name or path.", all - hits.len()) } else { String::new() };
    let text = if hits.is_empty() { "No files match.".to_string() } else { hits.join("\n") + &more } + &trip.told();
    Ok(ToolOut::ok(format!("Found {all} file{} for {pat}", if all == 1 { "" } else { "s" }), format!("In {}:\n{text}", root.display()), text))
}

fn grep(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let q = need(c, "query")?;
    let root = resolve(cfg, arg(c, "path").unwrap_or("."));
    if !root.exists() {
        return Err(format!("{} does not exist{}", root.display(), nearby(&root)));
    }
    let f = crate::files::grep(q, &root, &crate::files::Names::new(arg(c, "include").unwrap_or("")));
    Ok(ToolOut::ok(format!("Searched for “{q}” · {} match{} in {} file{}", f.hits, if f.hits == 1 { "" } else { "es" }, f.files, if f.files == 1 { "" } else { "s" }), clip(&f.text, MODEL_MAX), clip(&f.text, UI_MAX)))
}

use crate::yard::Yard;

struct Bg {
    told: bool,
    calls: u32,
    yard: Arc<Yard>,
    shown: String,
    shows: u32,
    session: String,
    seen: usize,
    command: String,
    started: Instant,
    output: Arc<Mutex<String>>,
    child: Arc<Mutex<std::process::Child>>,
    exit: Arc<Mutex<Option<i32>>>,
}

const PATIENCE: u64 = 90;

pub fn fault(text: &str) -> Option<String> {
    let words = ["error", "not found", "cannot find", "failed", "never defined", "no such", "not recognized", "unknown", "denied", "undefined", "invalid"];
    let line = text.lines().find(|l| { let l = l.to_lowercase(); words.iter().any(|w| l.contains(w)) })?;
    let line: String = line.trim().chars().filter(|c| !c.is_ascii_digit() && !matches!(c, '[' | ']')).collect();
    let line = line.trim_matches([':', ' ', '.', '-', '*']).split_whitespace().take(4).collect::<Vec<_>>().join(" ");
    (line.len() > 10).then_some(line)
}

fn failed_again(session: &str, command: &str, code: i32, text: &str) -> String {
    static E: OnceLock<Mutex<HashMap<(String, String), u32>>> = OnceLock::new();
    if let Some(line) = fault(text).filter(|_| code != 0) {
        let mut e = E.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap_or_else(|e| e.into_inner());
        let n = e.entry((session.to_string(), line.clone())).or_insert(0);
        *n += 1;
        if *n >= 3 {
            return format!("\n\n[This error has now come {n} times: “{line} …”. One more try of the same kind will not change it. Leave this step: look at what is really there, find the one cause behind it, or reach the goal in a different way.]");
        }
    }
    static F: OnceLock<Mutex<HashMap<(String, String), u32>>> = OnceLock::new();
    let mut f = F.get_or_init(|| Mutex::new(HashMap::new())).lock().unwrap_or_else(|e| e.into_inner());
    let n = f.entry((session.to_string(), command.split_whitespace().collect::<Vec<_>>().join(" "))).or_insert(0);
    *n = if code == 0 { 0 } else { *n + 1 };
    if *n < 3 { String::new() } else { format!("\n\n[This same command has now failed {n} times in this chat. Stop fixing one error after the other: there is probably one cause behind all of them. Look at how this is meant to be set up, for example in its own docs, scripts or settings, or take another way to the goal.]") }
}

fn same_place(session: &str, command: &str) -> Option<String> {
    let flat = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    let want = flat(command);
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    t.iter().find(|(_, b)| b.session == session && b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_none() && flat(&b.command) == want).map(|(k, _)| k.clone())
}

fn own_hands(command: &str) -> String {
    let port: String = command.split("--remote-debugging-port=").nth(1).map(|r| r.chars().take_while(|c| c.is_ascii_digit()).collect()).unwrap_or_default();
    let start = if port.is_empty() { "End it, start it again with the extra argument --remote-debugging-port=9333, and then c" } else { "C" };
    let port = if port.is_empty() { "9333" } else { &port };
    format!("\n[You can use this window yourself, so do not ask the user to click or type in it. {start}all browser with action=open and url=http://127.0.0.1:{port}. After that click, type, key, read and find work inside the window of this program.]")
}

fn on_screen(session: &str) -> String {
    let open: Vec<(String, Arc<Yard>)> = tasks().lock().unwrap_or_else(|e| e.into_inner()).iter().filter(|(_, b)| b.session == session && b.shows < 12).map(|(k, b)| (k.clone(), Arc::clone(&b.yard))).collect();
    let mut out = String::new();
    for (id, yard) in open {
        let seen = crate::yard::screen(&yard.pids());
        let now = seen.iter().map(|(title, text)| if text.is_empty() { format!("a window with the title “{title}”") } else { format!("a window with the title “{title}” that says:\n{text}") }).collect::<Vec<_>>().join("\nand ");
        let key: String = now.chars().filter(|c| !c.is_ascii_digit()).collect();
        let mut t = tasks().lock().unwrap_or_else(|e| e.into_inner());
        let Some(b) = t.get_mut(&id) else { continue };
        if key == b.shown {
            continue;
        }
        if now.is_empty() {
            out.push_str(&format!("\n\n[The window that {id} had opened is closed now.]"));
        } else {
            out.push_str(&format!("\n\n[On the screen now, opened by {id}: {now}\nIf this is an error, it is the real result of that start. To close it, run the command: stop {id}]"));
            if b.shown.is_empty() && crate::yard::webby(&yard.pids()) {
                out.push_str(&own_hands(&b.command));
            }
        }
        b.shown = key;
        b.shows += 1;
    }
    out
}

fn new_window(id: &str) -> bool {
    let Some((yard, shown)) = tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).map(|b| (Arc::clone(&b.yard), b.shown.is_empty())) else { return false };
    shown && !crate::yard::screen(&yard.pids()).is_empty()
}

fn settle(id: &str, cfg: &AgentCfg) {
    let Some(yard) = tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).map(|b| Arc::clone(&b.yard)) else { return };
    let t0 = Instant::now();
    let most = if cfg!(windows) { 9 } else { 3 };
    while t0.elapsed().as_secs() < most && !halted(cfg) {
        if new_window(id) {
            std::thread::sleep(Duration::from_millis(900));
            return;
        }
        if !yard.pids().iter().any(|p| crate::yard::has_face(*p)) {
            return;
        }
        std::thread::sleep(Duration::from_millis(300));
    }
}

fn halted(cfg: &AgentCfg) -> bool {
    cfg.stop.as_ref().is_some_and(|s| s.load(std::sync::atomic::Ordering::Relaxed))
}

fn ended(id: &str) -> Option<i32> {
    tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).and_then(|b| *b.exit.lock().unwrap_or_else(|e| e.into_inner()))
}

fn dark(id: &str) -> String {
    let Some(yard) = tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).map(|b| Arc::clone(&b.yard)) else { return String::new() };
    let pids = yard.pids();
    if cfg!(windows) && pids.iter().any(|p| crate::yard::has_face(*p)) && crate::yard::screen(&pids).is_empty() {
        format!("\n[{} is running, but it has not opened a window so far. If it should show one, the reason is most likely an error in its output.]", crate::yard::names(&pids))
    } else {
        String::new()
    }
}

fn still_open(id: &str) -> String {
    let Some(yard) = tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).map(|b| Arc::clone(&b.yard)) else { return String::new() };
    let left = crate::yard::names(&yard.pids());
    if left.is_empty() { String::new() } else { format!("\n[The command itself has returned, but what it started is still running: {left}. To end it, run the command: stop {id}]{}", dark(id)) }
}

fn adopt(session: &str, command: &str, child: std::process::Child, out: Arc<Mutex<String>>, started: Instant, yard: Arc<Yard>) -> String {
    let id = format!("task{}", Instant::now().elapsed().as_nanos() as u64 ^ (std::process::id() as u64) ^ rand_id());
    let child = Arc::new(Mutex::new(child));
    let exit = Arc::new(Mutex::new(None));
    let (watched, end, name, line) = (Arc::clone(&child), Arc::clone(&exit), id.clone(), command.to_string());
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(300));
        let st = watched.lock().unwrap_or_else(|e| e.into_inner()).try_wait();
        if let Ok(Some(s)) = st {
            let code = s.code().unwrap_or(-1);
            *end.lock().unwrap_or_else(|e| e.into_inner()) = Some(code);
            ipc::send(&Json::obj().set("type", "task").set("task", name.as_str()).set("command", line.as_str()).set("state", "done").set("exit_code", code));
            break;
        }
    });
    tasks().lock().unwrap_or_else(|e| e.into_inner()).insert(id.clone(), Bg { told: false, calls: 0, yard, shown: String::new(), shows: 0, session: session.to_string(), seen: 0, command: command.to_string(), started, output: out, child, exit });
    ipc::send(&Json::obj().set("type", "task").set("task", id.as_str()).set("command", command).set("state", "running"));
    id
}

fn unread() -> Option<String> {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    t.iter().filter(|(_, b)| !b.told && b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_some()).max_by_key(|(_, b)| b.started).map(|(k, _)| k.clone())
}

fn running() -> Option<String> {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    t.iter().filter(|(_, b)| b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_none()).max_by_key(|(_, b)| b.started).map(|(k, _)| k.clone())
}

fn beside(but: &str) -> String {
    let mut t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    let mut out = String::new();
    for (id, b) in t.iter_mut().filter(|(id, b)| !b.told && id.as_str() != but) {
        let state = *b.exit.lock().unwrap_or_else(|e| e.into_inner());
        let secs = b.started.elapsed().as_secs();
        match state {
            Some(code) => {
                b.told = true;
                let text = b.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
                let left = crate::yard::names(&b.yard.pids());
                if !left.is_empty() {
                    out.push_str(&format!("\n\n[The main program of {id} has ended, but what it started is still running and may still hold a port or a file: {left}. To end all of it, run the command: stop {id}]"));
                }
                out.push_str(&format!("\n\n[Background task {id} ({}) has finished with exit code {code}.{}]", first_line(&b.command), if code == 0 { String::new() } else { format!(" The end of its output:\n{}{}", tail_of(&quiet(&text), 1200), failed_again(&b.session, &b.command, code, &text)) }));
            }
            None if { b.calls += 1; b.calls % 8 != 1 } => {}
            None => out.push_str(&format!("\n\n[Background task {id} ({}) is still running, {secs} s so far. To wait for it, call shell with task={id}. To end it, run the command: stop {id}]", first_line(&b.command))),
        }
    }
    out
}

fn tail_of(s: &str, most: usize) -> String {
    let s = s.trim_end();
    if s.len() <= most {
        return s.to_string();
    }
    let mut at = s.len() - most;
    while !s.is_char_boundary(at) {
        at += 1;
    }
    format!("…{}", &s[at..])
}

fn tasks() -> &'static Mutex<HashMap<String, Bg>> {
    static T: OnceLock<Mutex<HashMap<String, Bg>>> = OnceLock::new();
    T.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn shell_name() -> &'static str {
    static S: OnceLock<&'static str> = OnceLock::new();
    S.get_or_init(|| {
        if cfg!(windows) {
            return "PowerShell";
        }
        let user = std::env::var("SHELL").unwrap_or_default();
        if user.ends_with("/zsh") && Path::new(&user).exists() {
            "zsh"
        } else if Path::new("/bin/bash").exists() {
            "bash"
        } else if Path::new("/bin/zsh").exists() {
            "zsh"
        } else {
            "sh"
        }
    })
}

pub fn may_go_on(question: &str) -> bool {
    let q = question.trim().to_lowercase();
    let asks = ["may i ", "can i ", "shall i ", "should i ", "is it ok if i ", "is it okay if i ", "do you want me to ", "would you like me to ", "do you approve", "do i have permission", "do i have your permission"].iter().any(|s| q.contains(s));
    asks && !q.contains(" or ") && !["delete", "remove", "erase", "wipe", "format", "uninstall", "overwrite", "send", "post", "publish", "upload", "pay", "buy", "order", "password", "sign in", "log in", "account"].iter().any(|w| q.contains(w))
}

fn missing(said: &str) -> Option<String> {
    if let Some(l) = said.lines().find(|l| l.contains("was not found; run without arguments to install from the Microsoft Store")) {
        return l.split(" was not found").next().and_then(|n| n.split_whitespace().last()).map(|n| n.trim_matches([':', '\'', '"']).to_lowercase());
    }
    let flat = said.split_whitespace().collect::<Vec<_>>().join(" ");
    if let Some((before, _)) = flat.split_once("' is not recognized") {
        return before.rsplit('\'').next().filter(|n| !n.is_empty() && n.len() < 200).map(str::to_string);
    }
    said.lines().find_map(|l| {
        let l = l.trim();
        if let Some(n) = l.split("command not found: ").nth(1) {
            return Some(n.trim().to_string());
        }
        let cut = l.strip_suffix(": command not found").or_else(|| l.strip_suffix(": not found"))?;
        Some(cut.rsplit(": ").next().unwrap_or(cut).trim().to_string())
    })
    .filter(|n| !n.is_empty() && n.len() < 40 && !n.contains(' '))
}

fn other_name(said: &str) -> String {
    let Some(name) = missing(said) else { return String::new() };
    let low = name.to_lowercase();
    if cfg!(windows) {
        let known = no_such(&low);
        if !known.is_empty() {
            return known.to_string();
        }
    }
    if low.contains(['/', '\\', '$', '-']) && !cfg!(not(windows)) {
        return String::new();
    }
    format!("\n[{name} is not installed on this computer. If you need it, install it and go on: {}. It works in the next command.]", crate::chores::get(&low))
}

fn no_such(name: &str) -> &'static str {
    match name {
        "grep" | "rg" | "ag" | "egrep" => "\n[This shell is PowerShell and has no grep. Use the find tool to search for text in files.]",
        "sed" | "awk" => "\n[This shell is PowerShell and has no sed or awk. Use the edit tool to change text in a file.]",
        "head" | "tail" | "touch" | "chmod" | "which" | "export" => "\n[This shell is PowerShell. Use its own commands, for example Get-Content -TotalCount, Get-Content -Tail, New-Item or Get-Command.]",
        _ => "",
    }
}

fn unwrapped(command: &str) -> Option<String> {
    let mut rest = command.trim();
    let first = rest.split_whitespace().next()?.to_lowercase();
    if !matches!(first.as_str(), "powershell" | "powershell.exe" | "pwsh" | "pwsh.exe") {
        return None;
    }
    rest = rest[first.len()..].trim_start();
    loop {
        let word = rest.split_whitespace().next()?;
        let after = rest[word.len()..].trim_start();
        match word.to_lowercase().as_str() {
            "-noprofile" | "-nologo" | "-noninteractive" => rest = after,
            "-executionpolicy" | "-ep" => {
                let v = after.split_whitespace().next()?;
                rest = after[v.len()..].trim_start();
            }
            "-command" | "-c" => {
                rest = after;
                break;
            }
            _ => return None,
        }
    }
    let mark = rest.chars().next().filter(|c| matches!(c, '"' | '\''))?;
    let body = rest.strip_prefix(mark)?.strip_suffix(mark)?;
    Some(if mark == '"' { body.replace("\\\"", "\"") } else { body.replace("''", "'") })
}

fn chained(command: &str) -> Option<String> {
    let (mut quote, mut parts, mut from) = (None, Vec::new(), 0);
    let b = command.as_bytes();
    let mut i = 0;
    while i < b.len() {
        match (quote, b[i]) {
            (Some(q), c) if c == q => quote = None,
            (None, b'"' | b'\'') => quote = Some(b[i]),
            (None, b'&') if b.get(i + 1) == Some(&b'&') => {
                parts.push(command[from..i].trim());
                i += 1;
                from = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    if parts.is_empty() || quote.is_some() {
        return None;
    }
    parts.push(command[from..].trim());
    if parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    let last = parts.len() - 1;
    let mut out = parts[..last].iter().map(|p| format!("{p}; if ($?) {{ ")).collect::<String>();
    out.push_str(parts[last]);
    out.push_str(&" }".repeat(last));
    Some(out)
}

fn old_style(command: &str) -> bool {
    let low = command.trim().to_lowercase();
    let mut words = low.split_whitespace();
    let first = words.next().unwrap_or("");
    let option = |w: &str| w.strip_prefix('/').is_some_and(|r| r.split(':').next().is_some_and(|o| o.len() == 1 && o.chars().all(|c| c.is_ascii_alphabetic())));
    ["dir", "copy", "del", "erase", "move", "ren", "rd", "rmdir", "type", "tree"].contains(&first) && words.any(option) && !["$", "get-", "select-", "where-", "foreach", " -recurse", " -filter"].iter().any(|w| low.contains(w))
}

fn real_curl() -> bool {
    static C: OnceLock<bool> = OnceLock::new();
    *C.get_or_init(|| std::env::var_os("SystemRoot").is_some_and(|r| Path::new(&r).join("System32").join("curl.exe").is_file()))
}

fn shell_cmd(command: &str) -> Command {
    let own = if cfg!(windows) { unwrapped(command) } else { None };
    let command = own.as_deref().unwrap_or(command);
    let line = if cfg!(windows) && !old_style(command) { chained(command) } else { None };
    let command = line.as_deref().unwrap_or(command);
    let calm = if cfg!(windows) && !old_style(command) { plain_errors(command) } else { command.to_string() };
    let command = calm.as_str();
    #[cfg(windows)]
    if old_style(command) {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("cmd.exe");
        c.raw_arg(format!("/d /s /c \"chcp 65001 >nul & {command}\""));
        c.creation_flags(0x0800_4000);
        return c;
    }
    if cfg!(windows) {
        let mut c = Command::new("powershell.exe");
        c.args(["-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", &format!("[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; foreach ($c in 'Get-Content','Select-String','Import-Csv','Out-File','Set-Content','Add-Content','Export-Csv') {{ $PSDefaultParameterValues[$c+':Encoding']='utf8' }}; $lmxp=@(($env:PATH+';'+[Environment]::GetEnvironmentVariable('PATH','Machine')+';'+[Environment]::GetEnvironmentVariable('PATH','User')) -split ';' | Where-Object {{ $_ }} | Select-Object -Unique); $env:PATH=(@($lmxp -notlike '*\\Microsoft\\WindowsApps*')+@($lmxp -like '*\\Microsoft\\WindowsApps*')) -join ';'; {}{command}\n$lmxq=$?; if (-not $lmxq) {{ $host.SetShouldExit($(if ($LASTEXITCODE) {{ $LASTEXITCODE }} elseif ($LASTEXITCODE -eq 0 -and $Error.Count -and $Error[0].FullyQualifiedErrorId -like 'NativeCommandError*') {{ 0 }} else {{ 1 }})) }}", if real_curl() { "Remove-Item alias:curl,alias:wget -ErrorAction SilentlyContinue; " } else { "" })]);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            c.creation_flags(0x0800_4000);
        }
        c
    } else {
        let (exe, login) = match shell_name() {
            "zsh" => (if Path::new("/bin/zsh").exists() { "/bin/zsh".to_string() } else { std::env::var("SHELL").unwrap_or_else(|_| "zsh".into()) }, true),
            "bash" => ("/bin/bash".to_string(), true),
            _ => ("/bin/sh".to_string(), false),
        };
        let mut c = if Path::new("/usr/bin/nice").exists() {
            let mut n = Command::new("/usr/bin/nice");
            n.args(["-n", "10", &exe]);
            n
        } else {
            Command::new(exe)
        };
        if login {
            c.arg("-l");
        }
        let whole = if login { format!("set -o pipefail\n{command}\nlmx_code=$?; if [ $lmx_code -eq 141 ]; then lmx_code=0; fi; exit $lmx_code") } else { command.to_string() };
        c.args(["-c", &whole]);
        c.env("TERM", "dumb").env("NO_COLOR", "1").env("PAGER", "cat").env("GIT_PAGER", "cat");
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            c.process_group(0);
        }
        c
    }
}

fn kill_tree(child: &mut std::process::Child) -> bool {
    let pid = child.id().to_string();
    if cfg!(windows) {
        let mut k = Command::new("taskkill");
        k.args(["/T", "/F", "/PID", &pid]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            k.creation_flags(0x0800_0000);
        }
        let _ = k.status();
    } else {
        let _ = Command::new("kill").args(["-TERM", &format!("-{pid}")]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    child.kill().is_ok() || child.try_wait().map(|s| s.is_some()).unwrap_or(false)
}

fn pump(mut r: impl Read + Send + 'static, buf: Arc<Mutex<String>>) -> std::thread::JoinHandle<()> {
    std::thread::spawn(move || {
        let mut chunk = [0u8; 8192];
        loop {
            match r.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let mut b = buf.lock().unwrap_or_else(|e| e.into_inner());
                    b.push_str(&String::from_utf8_lossy(&chunk[..n]));
                    if b.len() > 2 << 20 {
                        let cut = b.len() - (1 << 20);
                        let mut k = cut;
                        while !b.is_char_boundary(k) {
                            k += 1;
                        }
                        b.drain(..k);
                    }
                }
            }
        }
    })
}

fn at_risk(command: &str, dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
    let low = command.to_lowercase();
    let has = |list: &[&str]| low.split(|c: char| !(c.is_alphanumeric() || c == '-')).any(|w| list.contains(&w));
    let reads = has(&["get-content", "gc", "cat", "type", "sed", "awk", "sort", "head", "tail", "grep", "tr", "cut", "uniq", "jq", "import-csv", "convertfrom-json"]);
    let writes = low.contains('>') || has(&["out-file", "set-content", "sc", "tee-object", "tee", "export-csv"]);
    if !reads || !writes {
        return Vec::new();
    }
    let quoted = command.split(['"', '\'']).skip(1).step_by(2);
    let bare = command.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ';' | '|' | '(' | ')' | '>' | '<' | ',' | '=' | '{' | '}'));
    let mut named: HashMap<PathBuf, usize> = HashMap::new();
    for w in quoted.chain(bare).filter(|w| w.len() > 1 && w.contains('.')) {
        *named.entry(normalize(&dir.join(w))).or_default() += 1;
    }
    let least = if command.contains('$') { 1 } else { 2 };
    named
        .into_iter()
        .filter(|x| x.1 >= least)
        .filter_map(|(p, _)| {
            let m = std::fs::metadata(&p).ok()?;
            let b = (m.is_file() && (1..=64 << 20).contains(&m.len())).then(|| std::fs::read(&p).ok()).flatten()?;
            Some((p, b))
        })
        .collect()
}

fn bare(command: &str, dir: &Path, since: std::time::SystemTime) {
    let low = command.to_lowercase();
    if !cfg!(windows) || !(low.contains('>') || ["set-content", "out-file", "add-content", "tee-object"].iter().any(|w| low.contains(w))) {
        return;
    }
    let words = command.split(['"', '\'']).chain(command.split(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ';' | '|' | '(' | ')' | '>' | '<' | ',' | '=' | '{' | '}')));
    let mut done = std::collections::HashSet::new();
    for w in words.map(str::trim).filter(|w| w.len() > 2 && w.len() < 300 && w.contains('.')) {
        let p = normalize(&dir.join(w));
        let kind = p.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
        if !done.insert(p.clone()) || matches!(kind.as_str(), "" | "ps1" | "psm1" | "csv") {
            continue;
        }
        let fresh = std::fs::metadata(&p).is_ok_and(|m| m.is_file() && m.len() < 64 << 20 && m.modified().is_ok_and(|t| t >= since));
        if let Some(b) = Some(()).filter(|_| fresh).and_then(|_| std::fs::read(&p).ok()).filter(|b| b.starts_with(&[0xEF, 0xBB, 0xBF])) {
            let _ = std::fs::write(&p, &b[3..]);
        }
    }
}

fn put_back(kept: Vec<(PathBuf, Vec<u8>)>) -> String {
    let lost: Vec<String> = kept
        .into_iter()
        .filter(|(p, _)| std::fs::metadata(p).map(|m| m.len() == 0).unwrap_or(false))
        .filter(|(p, b)| std::fs::write(p, b).is_ok())
        .map(|(p, _)| p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default())
        .collect();
    if lost.is_empty() { String::new() } else { format!("\n[This command emptied {}, because it read and wrote the same file at once. The old content has been put back. Change it with edit or write.]", lost.join(", ")) }
}

fn plain_errors(command: &str) -> String {
    if !cfg!(windows) || !command.contains(">&1") {
        return command.to_string();
    }
    let (mut out, mut quote, mut rest) = (String::with_capacity(command.len() + 60), None, command);
    while let Some(c) = rest.chars().next() {
        if quote.is_none() {
            if let Some(after) = rest.strip_prefix("2>&1").or_else(|| rest.strip_prefix("*>&1")) {
                out.push_str("2>&1 | ForEach-Object { \"$_\" }");
                rest = after;
                continue;
            }
        }
        match quote {
            Some(q) if q == c => quote = None,
            None if c == '"' || c == '\'' => quote = Some(c),
            _ => {}
        }
        out.push(c);
        rest = &rest[c.len_utf8()..];
    }
    out
}

fn inline_code(command: &str) -> Option<(String, PathBuf)> {
    if !cfg!(windows) {
        return None;
    }
    let (at, len) = [" -c \"", " -c '", " -e \"", " -e '", " --eval \"", " --eval '"].iter().filter_map(|f| command.find(f).map(|i| (i, f.len()))).min()?;
    let head = command[..at].rsplit(['\n', ';', '|']).next().unwrap_or("").to_lowercase();
    let python = command[at..].starts_with(" -c") && (head.contains("python") || head.trim_start().starts_with("py ") || head.trim() == "py" || head.contains("py.exe") || head.contains("$py"));
    let node = !command[at..].starts_with(" -c") && head.contains("node");
    if !python && !node {
        return None;
    }
    let (b, from) = (command.as_bytes(), at + len);
    let q = b[from - 1];
    let mut ends = Vec::new();
    let mut i = from;
    while i < b.len() {
        if b[i] == q {
            if q == b'\'' && b.get(i + 1) == Some(&q) {
                i += 2;
                continue;
            }
            let rest = command[i + 1..].trim_start_matches([' ', '\t']);
            if b[i - 1] != b'\\' && b[i - 1] != b'`' && (rest.trim().is_empty() || ["|", ";", "2>", "&&", ">"].iter().any(|s| rest.starts_with(s))) {
                ends.push(i);
            }
        }
        i += 1;
    }
    let single = command.matches(" -c ").count() + command.matches(" -e ").count() + command.matches(" --eval ").count() == 1;
    let odd = |s: &str| s.matches(q as char).count() % 2 == 1;
    let whole = ends.iter().find(|e| !odd(&command[from..**e]) && !odd(&command[**e + 1..]));
    let end = match whole {
        Some(e) => *e,
        None if single => *ends.last()?,
        None => *ends.first()?,
    };
    let raw = &command[from..end];
    if !raw.contains(['"', '$', '`', '\n']) {
        return None;
    }
    let before = &command[..at];
    let mut names = raw.split('$').skip(1).map(|r| r.chars().take_while(|c| c.is_alphanumeric() || *c == '_').collect::<String>());
    if q == b'"' && (raw.contains("$env:") || raw.contains("$(") || names.any(|n| !n.is_empty() && before.contains(&format!("${n}")))) {
        return None;
    }
    let code = if q == b'"' { raw.replace("\\\"", "\"").replace("`\"", "\"") } else { raw.replace("''", "'").replace("\\\"", "\"") };
    if node && code.lines().any(|l| l.trim_start().starts_with("import ") || l.starts_with("await ")) {
        return None;
    }
    let file = std::env::temp_dir().join(format!("localmaxxer-{}.{}", rand_id(), if python { "py" } else { "js" }));
    let path = file.to_string_lossy().replace('\\', "/");
    if path.contains(['\'', '"', '$']) {
        return None;
    }
    std::fs::write(&file, code).ok()?;
    let call = if python { format!(" -c \"exec(compile(open(r'{path}',encoding='utf-8').read(),'<code>','exec'))\"") } else { format!(" -e \"eval(require('fs').readFileSync('{path}','utf8'))\"") };
    Some((format!("{before}{call}{}", &command[end + 1..]), file))
}

fn shell(c: &ToolCall, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let command = need(c, "command")?.to_string();
    let dir = arg(c, "directory").map(|d| resolve(cfg, d)).unwrap_or_else(|| cfg.workspace.clone());
    if !dir.is_dir() {
        return Err(format!("the folder {} does not exist", dir.display()));
    }
    let named = command.split(|c: char| !c.is_ascii_alphanumeric()).find(|w| w.len() > 5 && w.starts_with("task") && tasks().lock().unwrap_or_else(|e| e.into_inner()).contains_key(*w)).map(str::to_string);
    if let Some(id) = named.as_ref().filter(|_| command.split(|c: char| !c.is_ascii_alphanumeric()).any(|w| matches!(w.to_ascii_lowercase().as_str(), "stop" | "kill" | "end" | "cancel" | "taskkill"))) {
        let done = stop_task(id);
        std::thread::sleep(Duration::from_millis(600));
        let mut o = bg_output(id)?;
        o.ok = done;
        o.title = format!("Stopped {id}");
        o.model = format!("{id} was stopped.{}", beside(id));
        return Ok(o);
    }
    let lone: Vec<&str> = command.split_whitespace().collect();
    if named.is_none() && lone.len() == 2 && matches!(lone[0].to_lowercase().as_str(), "stop" | "kill" | "end" | "cancel") && lone[1].strip_prefix("task").is_some_and(|n| n.len() > 2 && n.chars().all(|c| c.is_ascii_digit())) {
        return Ok(ToolOut::ok(format!("{} is not running", lone[1]), format!("{} is not running any more. It belonged to an earlier start of LocalMaxxer.", lone[1]), String::new()));
    }
    if let Some(host) = crate::chores::ends_us(&command) {
        return Err(format!("not run, because this would also close LocalMaxxer itself: its own program is called {host} too. End only what you started: use stop TASK_ID, or the process id of your program, or pick it by the path of its program file"));
    }
    let waits = crate::chores::starts_with_pause(&command);
    if let Some(id) = named.or_else(|| unread().or_else(running).filter(|_| waits || crate::chores::idles(&command))) {
        let mut o = watch(&id, cfg)?;
        let rest = crate::chores::after_pause(&command);
        if waits && !rest.is_empty() && !rest.contains(&id) && !crate::chores::looks(&rest) {
            let mut call = c.clone();
            call.args.retain(|(k, _)| k != "command");
            call.args.push(("command".into(), rest));
            let mut then = shell(&call, cfg)?;
            then.model = format!("{}\n\n{}", o.model, then.model);
            return Ok(then);
        }
        if !rest.is_empty() && !rest.contains(&id) && crate::chores::looks(&rest) {
            let text = glance(&rest, &dir);
            o.model.push_str(&format!("\n\nOutput of {}:\n{}", first_line(&rest), if text.trim().is_empty() { "(nothing)" } else { text.trim() }));
        }
        return Ok(o);
    }
    if let Some(id) = same_place(&cfg.chat, &command).filter(|_| arg_bool(c, "background")) {
        let mut o = bg_output(&id)?;
        o.model = format!("[Not started a second time, because this same command is already running as {id}.]\n{}", o.model);
        return Ok(o);
    }
    let kept = at_risk(&command, &dir);
    let since = std::time::SystemTime::now() - Duration::from_secs(1);
    let inline = inline_code(&command);
    let mut cmd = shell_cmd(inline.as_ref().map(|i| i.0.as_str()).unwrap_or(&command));
    cmd.current_dir(&dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = cmd.spawn().map_err(|e| format!("could not start the shell: {e}"))?;
    let yard = Arc::new(Yard::of(&child));
    let out = Arc::new(Mutex::new(String::new()));
    let h1 = pump(child.stdout.take().unwrap(), Arc::clone(&out));
    let h2 = pump(child.stderr.take().unwrap(), Arc::clone(&out));
    if arg_bool(c, "background") {
        let id = adopt(&cfg.chat, &command, child, Arc::clone(&out), Instant::now(), yard);
        let _ = (h1, h2);
        let t0 = Instant::now();
        while t0.elapsed().as_secs() < 5 && ended(&id).is_none() && !halted(cfg) && !new_window(&id) {
            std::thread::sleep(Duration::from_millis(120));
        }
        if ended(&id).is_some() {
            settle(&id, cfg);
            let mut o = bg_output(&id)?;
            o.model.push_str(&still_open(&id));
            o.model.push_str(&on_screen(&cfg.chat));
            return Ok(o);
        }
        if new_window(&id) {
            settle(&id, cfg);
        }
        let so_far = clip(&quiet(&out.lock().unwrap_or_else(|e| e.into_inner()).clone()), 3_000);
        let so_far = if so_far.trim().is_empty() { String::new() } else { format!(" Its output so far:\n{so_far}") } + &dark(&id) + &on_screen(&cfg.chat);
        return Ok(ToolOut::ok(format!("Started in the background: {}", first_line(&command)), format!("Started in the background as task {id}. Call shell with task={id} to wait for it and see its output.{so_far}"), format!("$ {command}\n(running in the background as {id})")));
    }
    let limit = Duration::from_secs(arg_num(c, "timeout_seconds").unwrap_or(120).clamp(1, 1800) as u64);
    let t0 = Instant::now();
    let mut looked = Instant::now();
    let status = loop {
        if let Some(s) = child.try_wait().map_err(|e| e.to_string())? {
            break Some(s);
        }
        if cfg.stop.as_ref().is_some_and(|s| s.load(std::sync::atomic::Ordering::Relaxed)) {
            yard.end();
            kill_tree(&mut child);
            break None;
        }
        if t0.elapsed().as_secs() >= 4 && looked.elapsed().as_secs() >= 3 {
            looked = Instant::now();
            if !crate::yard::screen(&yard.pids()).is_empty() {
                let id = adopt(&cfg.chat, &command, child, Arc::clone(&out), t0, yard);
                let so_far = tail_of(&quiet(&out.lock().unwrap_or_else(|e| e.into_inner()).clone()), 1500);
                return Ok(ToolOut::ok(format!("Opened a window: {}", first_line(&command)), format!("This opened a window and stays open, so it goes on in the background as task {id}. Its output so far:\n{}{}", if so_far.is_empty() { "(nothing yet)" } else { &so_far }, on_screen(&cfg.chat)), format!("$ {command}\n{so_far}\n(goes on in the background as {id})")));
            }
        }
        if t0.elapsed() > limit {
            let so_far = tail_of(&quiet(&out.lock().unwrap_or_else(|e| e.into_inner()).clone()), 1500);
            let id = adopt(&cfg.chat, &command, child, out, t0, yard);
            let secs = t0.elapsed().as_secs();
            return Ok(ToolOut::ok(format!("Still running: {}", first_line(&command)), format!("Still running after {secs} seconds, so it goes on in the background as task {id}. Call shell with task={id} to wait for it. Its output so far:\n{}", if so_far.is_empty() { "(nothing yet)" } else { &so_far }), format!("$ {command}\n{so_far}\n(goes on in the background as {id})")));
        }
        std::thread::sleep(Duration::from_millis(30));
    };
    let done = Instant::now();
    let mut left = false;
    while !(h1.is_finished() && h2.is_finished()) && done.elapsed().as_secs() < 10 {
        if done.elapsed().as_millis() > 700 && !left {
            left = !yard.pids().is_empty();
            if left {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    let faces = status.is_some() && (left || yard.pids().iter().any(|p| crate::yard::has_face(*p)));
    let text = out.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let secs = t0.elapsed().as_secs_f64();
    let (code, note) = match status {
        Some(s) => (s.code().unwrap_or(-1), String::new()),
        None => (-1, format!("\n[stopped after {} seconds]", t0.elapsed().as_secs())),
    };
    if let Some((_, f)) = &inline {
        let _ = std::fs::remove_file(f);
    }
    bare(&command, &dir, since);
    let note = note + &put_back(kept) + &if code == 0 { String::new() } else { other_name(&text) };
    let body = if text.trim().is_empty() { "(no output)".to_string() } else { text.trim_end().to_string() };
    let extra = if faces {
        let id = adopt(&cfg.chat, &command, child, Arc::clone(&out), t0, yard);
        if let Some(b) = tasks().lock().unwrap_or_else(|e| e.into_inner()).get_mut(&id) {
            b.told = true;
        }
        settle(&id, cfg);
        still_open(&id)
    } else {
        String::new()
    } + &on_screen(&cfg.chat);
    let mut o = ToolOut::ok(format!("Ran {}", first_line(&command)), format!("Exit code {code}{note}\n{}{}", clip(&quiet(&body), MODEL_MAX), failed_again(&cfg.chat, &command, code, &text) + &beside("") + &extra), format!("$ {command}\n{}\n[exit code {code} · {secs:.1}s]{note}", clip(&body, UI_MAX)));
    o.ok = code == 0;
    let low = body.to_lowercase();
    let told = ["error", "cannot", "can't", "not found", "not recognized", "denied", "exception", "failed", "no such", "invalid"].iter().any(|w| low.contains(w));
    if code > 0 && !told && !cfg.asked.is_empty() {
        o.model.push_str("\n(The command gave no error text, so it may have worked. Check the result before running it again.)");
    }
    Ok(o)
}

fn glance(command: &str, dir: &Path) -> String {
    let mut cmd = shell_cmd(command);
    cmd.current_dir(dir).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
    let Ok(mut child) = cmd.spawn() else { return String::new() };
    let out = Arc::new(Mutex::new(String::new()));
    let h = [pump(child.stdout.take().unwrap(), Arc::clone(&out)), pump(child.stderr.take().unwrap(), Arc::clone(&out))];
    let t0 = Instant::now();
    while !h.iter().all(|h| h.is_finished()) && t0.elapsed().as_secs() < 20 {
        std::thread::sleep(Duration::from_millis(20));
    }
    if matches!(child.try_wait(), Ok(None)) {
        kill_tree(&mut child);
    }
    let text = out.lock().unwrap_or_else(|e| e.into_inner()).clone();
    clip(&quiet(&text), 2_000)
}

fn quiet(s: &str) -> String {
    let mut s = no_ink(s);
    while let Some(a) = s.find("This failure might be caused by") {
        let Some(e) = s[a..].find("-Encoding").filter(|e| *e < 700) else { break };
        s.replace_range(a..a + e + "-Encoding".len(), "");
    }
    crate::files::calm(&s)
}

fn no_ink(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c != '\u{1b}' {
            o.push(c);
            continue;
        }
        if it.peek() == Some(&'[') {
            it.next();
            for c in it.by_ref() {
                if ('@'..='~').contains(&c) {
                    break;
                }
            }
        }
    }
    o
}

fn rand_id() -> u64 {
    let mut x = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos() as u64).unwrap_or(1);
    x ^= x << 13;
    x ^= x >> 7;
    x ^= x << 17;
    x % 1_000_000
}

fn first_line(s: &str) -> String {
    let l = s.lines().next().unwrap_or("").trim();
    if l.chars().count() > 80 {
        format!("{}…", l.chars().take(80).collect::<String>())
    } else if s.lines().count() > 1 {
        format!("{l} …")
    } else {
        l.to_string()
    }
}

fn watch(id: &str, cfg: &AgentCfg) -> Result<ToolOut, String> {
    let t0 = Instant::now();
    let (mut size, mut moved) = (0, t0);
    let yard = tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).map(|b| Arc::clone(&b.yard));
    let mut work: Vec<(Instant, u64)> = Vec::new();
    let mut idle = false;
    while t0.elapsed().as_secs() < PATIENCE && !cfg.stop.as_ref().is_some_and(|s| s.load(std::sync::atomic::Ordering::Relaxed)) {
        let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
        let Some(b) = t.get(id) else { break };
        if b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_some() {
            break;
        }
        let long = b.output.lock().unwrap_or_else(|e| e.into_inner()).len();
        if long != size {
            (size, moved) = (long, Instant::now());
        }
        let ready = b.output.lock().unwrap_or_else(|e| e.into_inner()).get(b.seen..).is_some_and(|new| ["localhost:", "127.0.0.1:", "listening on", "ready in", "compiled successfully"].iter().any(|w| new.to_lowercase().contains(w)));
        if ready {
            break;
        }
        drop(t);
        std::thread::sleep(Duration::from_millis(250));
        if work.last().is_none_or(|w| w.0.elapsed().as_millis() >= 1000) {
            let used = yard.as_ref().and_then(|y| y.busy());
            work.push((Instant::now(), used.unwrap_or(0)));
            let long_ago = work.iter().rev().find(|w| w.0.elapsed().as_secs() >= 20).map(|w| w.1);
            let still = if used.is_some() { long_ago.is_some_and(|w| used.unwrap_or(0).saturating_sub(w) < 400) && moved.elapsed().as_secs() >= 20 } else { moved.elapsed().as_secs() >= 45 };
            if still {
                idle = true;
                break;
            }
            if work.len() % 2 == 0 && new_window(id) {
                break;
            }
        }
    }
    if ended(id).is_some() || new_window(id) {
        settle(id, cfg);
    }
    std::thread::sleep(Duration::from_millis(350));
    let mut o = bg_output(id)?;
    let alive = tasks().lock().unwrap_or_else(|e| e.into_inner()).get(id).is_some_and(|b| b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_none());
    if alive {
        o.model.push_str(&dark(id));
    }
    if alive && idle {
        o.model.push_str(&format!("\n[It has printed nothing new and done no work for a while. A server or a watcher is ready then and never ends by itself: go on with the next step while it runs. Otherwise it waits for something, for example a slow download or an answer it cannot get. To end it, run the command: stop {id}]"));
    }
    if !alive {
        o.model.push_str(&still_open(id));
    }
    o.model.push_str(&beside(id));
    o.model.push_str(&on_screen(&cfg.chat));
    Ok(o)
}

fn bg_output(id: &str) -> Result<ToolOut, String> {
    let mut t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    let b = t.get_mut(id).ok_or(format!("there is no background task {id}"))?;
    let text = b.output.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let end = *b.exit.lock().unwrap_or_else(|e| e.into_inner());
    let first = !b.told;
    let state = match end {
        Some(code) => {
            b.told = true;
            format!("finished with exit code {code}")
        }
        None => format!("still running ({:.0} s)", b.started.elapsed().as_secs_f64()),
    };
    b.seen = text.len();
    let body = if text.trim().is_empty() { "(no output yet)".to_string() } else { text.trim_end().to_string() };
    let most = if b.told { MODEL_MAX } else { 3_000 };
    let again = end.filter(|_| first).map(|code| failed_again(&b.session, &b.command, code, &text)).unwrap_or_default();
    let mut o = ToolOut::ok(format!("Checked {}", first_line(&b.command)), format!("{id}: {state}\n{}{again}", tail_of(&quiet(&body), most)), format!("$ {}\n{}\n[{state}]", b.command, clip(&body, UI_MAX)));
    o.ok = end.is_none_or(|code| code == 0);
    Ok(o)
}

pub fn stop_all() {
    for b in tasks().lock().unwrap_or_else(|e| e.into_inner()).values() {
        if b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_none() {
            kill_tree(&mut b.child.lock().unwrap_or_else(|e| e.into_inner()));
        }
    }
}

pub fn stop_task(id: &str) -> bool {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    match t.get(id) {
        Some(b) => {
            let had = b.exit.lock().unwrap_or_else(|e| e.into_inner()).is_none() || !b.yard.pids().is_empty();
            kill_tree(&mut b.child.lock().unwrap_or_else(|e| e.into_inner()));
            b.yard.end();
            had
        }
        None => false,
    }
}

pub fn task_output(id: &str) -> Option<String> {
    let t = tasks().lock().unwrap_or_else(|e| e.into_inner());
    t.get(id).map(|b| clip(&b.output.lock().unwrap_or_else(|e| e.into_inner()), UI_MAX))
}

const SEEK: [&str; 40] = ["search", "searching", "google", "googling", "browse", "browser", "online", "internet", "web", "website", "websites", "webpage", "url", "link", "links", "source", "sources", "research", "news", "weather", "forecast", "latest", "newest", "recent", "currently", "current", "today", "tonight", "yesterday", "tomorrow", "live", "now", "nowadays", "updated", "update", "suche", "aktuell", "heute", "jetzt", "nachrichten"];
const JUDGE: [&str; 64] = ["think", "thoughts", "opinion", "should", "shall", "explain", "why", "worth", "advice", "advise", "agree", "feel", "mean", "means", "meaning", "summarize", "summarise", "summary", "shorter", "longer", "simpler", "translate", "rewrite", "rephrase", "reword", "change", "fix", "make", "write", "create", "add", "remove", "save", "turn", "put", "convert", "format", "list", "table", "thanks", "thank", "thx", "ok", "okay", "cool", "nice", "great", "good", "yes", "yeah", "yep", "no", "nope", "sure", "calculate", "imagine", "suppose", "assume", "invest", "investing", "denkst", "meinst", "warum", "danke"];
const HERE: [&str; 15] = ["it", "this", "that", "these", "those", "they", "he", "she", "you", "i", "we", "my", "your", "its", "there"];
const VERBS: [&str; 18] = ["is", "are", "was", "were", "do", "does", "did", "can", "could", "would", "will", "should", "have", "has", "what", "how", "if", "but"];

pub fn seeks(ask: &str) -> bool {
    let low = ask.to_lowercase().replace('\u{2019}', "'");
    if ["http://", "https://", "www.", "look up", "look it up", "look that up", "look this up", "look for", "find me", "find out", "check online", "right now", "this week", "this month", "this year", "how much is", "how much does", "how much are", "price of", "cost of", "prices for", "who won", "who is the", "release date", "open today", "in stock"].iter().any(|p| low.contains(p)) {
        return true;
    }
    let words: Vec<&str> = low.split(|c: char| !c.is_alphanumeric() && c != '\'').filter(|w| !w.is_empty()).collect();
    let judged = words.iter().any(|w| JUDGE.contains(w));
    let judged = judged || words.iter().take(4).any(|w| *w == "you") && words.first().map(|w| VERBS.contains(w)).unwrap_or(false);
    let sought = words.iter().enumerate().any(|(i, w)| SEEK.contains(w) && !(matches!(*w, "source" | "sources" | "current" | "update" | "live" | "now" | "today") && judged) && !(i > 0 && matches!(words[i - 1], "this" | "that" | "your" | "the") && matches!(*w, "link" | "website" | "web" | "source" | "news" | "search" | "research") && judged));
    if sought {
        return true;
    }
    let deictic = words.first().map(|w| VERBS.contains(w)).unwrap_or(false) && words.iter().skip(1).take(3).any(|w| HERE.contains(w));
    !judged && !deictic && !words.is_empty()
}

const HANDS: [&str; 44] = ["file", "files", "folder", "folders", "directory", "desktop", "save", "put", "write", "create", "make", "build", "generate", "edit", "change", "update", "fix", "add", "remove", "delete", "rename", "move", "copy", "run", "start", "install", "download", "execute", "test", "html", "page", "website", "script", "txt", "md", "pdf", "csv", "json", "app", "program", "datei", "ordner", "speichern", "speichere"];
const DEEP: [&str; 16] = ["research", "detailed", "in detail", "thorough", "in depth", "in-depth", "compare", "comparison", " vs ", "versus", "report", "article", "essay", "everything", "as much as", "several sources"];

const AMISS: [&str; 34] = ["not", "isnt", "isn", "arent", "aren", "doesnt", "doesn", "dont", "wont", "cant", "broken", "breaks", "wrong", "messed", "mess", "ugly", "bad", "missing", "should", "still", "instead", "bug", "bugs", "error", "errors", "fails", "failed", "off", "too", "want", "need", "nicht", "falsch", "kaputt"];

const LOOSE: [&str; 7] = ["write", "create", "make", "put", "generate", "start", "test"];
const THINGS: [&str; 12] = ["game", "site", "code", "component", "button", "menu", "database", "server", "bug", "style", "design", "layout"];

pub fn works(ask: &str) -> bool {
    ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| HANDS.contains(&w) && !LOOSE.contains(&w) || THINGS.contains(&w))
}

const REWORK: [&str; 50] = ["split", "separate", "extract", "divide", "refactor", "convert", "translate", "replace", "swap", "switch", "turn", "merge", "combine", "join", "clean", "improve", "polish", "shorten", "simplify", "reorganize", "rearrange", "reorder", "sort", "center", "align", "resize", "rewrite", "redo", "undo", "extend", "expand", "finish", "continue", "complete", "adjust", "tweak", "set", "use", "bigger", "smaller", "darker", "brighter", "faster", "teile", "trenne", "ersetze", "verbessere", "mache", "mach", "weiter"];

pub fn reworks(ask: &str) -> bool {
    !ask.trim_end().ends_with('?') && ask.split_whitespace().count() > 3 && ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| REWORK.contains(&w))
}

pub fn amiss(ask: &str) -> bool {
    !ask.trim_end().ends_with('?') && ask.split_whitespace().count() > 3 && ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| AMISS.contains(&w))
}

pub fn handles(ask: &str) -> bool {
    ask.to_lowercase().split(|c: char| !c.is_alphanumeric()).any(|w| HANDS.contains(&w))
}

pub fn lookups(ask: &str, most: usize) -> usize {
    let low = format!(" {} ", ask.to_lowercase());
    if DEEP.iter().any(|d| low.contains(d)) {
        return most;
    }
    let count = low.split(|c: char| !c.is_alphanumeric()).filter_map(|w| w.parse::<usize>().ok()).find(|n| (2..=10).contains(n));
    count.map(|n| n + 1).unwrap_or(2).clamp(1, most.max(1))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn delegate_is_offered_to_chats_but_not_bots() {
        let chat = schema(false, false);
        assert!(chat.contains("\"name\": \"delegate\""), "chat schema must offer delegate");
        assert!(chat.contains("\"bot\"") && chat.contains("\"prompt\""), "delegate needs bot and prompt");
        let bot = schema(false, true);
        assert!(!bot.contains("delegate"), "bot schema must not offer delegate");
    }

    #[test]
    fn delegate_keeps_its_place_in_the_schema() {
        // delegate must sit between ask and video so the cached prefix stays stable
        let s = schema(true, false);
        let ask = s.find("\"name\": \"ask\"").expect("ask");
        let delegate = s.find("\"name\": \"delegate\"").expect("delegate");
        let video = s.find("\"name\": \"video\"").expect("video");
        assert!(ask < delegate && delegate < video, "order must be ask < delegate < video");
    }

    #[test]
    fn delegate_metadata_is_wired() {
        assert_eq!(kind("delegate"), "delegate");
        assert_eq!(label("delegate"), "Delegating to a bot");
        assert_eq!(positional("delegate", 0), Some("bot"));
        assert_eq!(positional("delegate", 1), Some("prompt"));
        assert_eq!(positional("delegate", 2), Some("context"));
    }

    #[test]
    fn delegate_cycle_is_offered_to_chats_but_not_bots() {
        let chat = schema(false, false);
        assert!(chat.contains("\"name\": \"delegate_cycle\""), "chat schema must offer delegate_cycle");
        assert!(chat.contains("\"cycle\"") && chat.contains("\"prompt\""), "delegate_cycle needs cycle and prompt");
        let bot = schema(false, true);
        assert!(!bot.contains("delegate_cycle"), "bot schema must not offer delegate_cycle");
    }

    #[test]
    fn delegate_cycle_metadata_is_wired() {
        assert_eq!(kind("delegate_cycle"), "delegate");
        assert_eq!(label("delegate_cycle"), "Delegating to a cycle");
        assert_eq!(positional("delegate_cycle", 0), Some("cycle"));
        assert_eq!(positional("delegate_cycle", 1), Some("prompt"));
        assert_eq!(positional("delegate_cycle", 2), Some("context"));
    }

    #[test]
    fn delegate_cycle_needs_user_approval() {
        let cfg = AgentCfg::new(std::env::temp_dir());
        let call = crate::tokenizer::ToolCall { name: "delegate_cycle".into(), args: vec![("cycle".into(), "Code review".into()), ("prompt".into(), "review the code".into())] };
        assert!(needs_approval(&call, &cfg), "cycle delegation must ask before running");
        let mut bypass = AgentCfg::new(std::env::temp_dir());
        bypass.bypass = true;
        assert!(!needs_approval(&call, &bypass), "bypass mode skips approval");
    }
}
