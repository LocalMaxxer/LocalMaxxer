# Remote LLM Mode

This fork of [LocalMaxxer/LocalMaxxer](https://github.com/LocalMaxxer/LocalMaxxer) (MIT) adds **Remote LLM mode**: LLM inference is routed to any OpenAI-compatible endpoint — for example a remote GPU box running llama.cpp, vLLM or LM Studio — while the rest of LocalMaxxer (Whisper speech-to-text, UI/rendering, local file tools) stays on your machine.

The patch is **JS-only** (Electron main + renderer). The Rust engine, its binary and the on-disk model format are untouched, so the upstream installers and engine keep working as-is.

## What goes remote, what stays local

| Component | Where it runs |
|---|---|
| Chat generation | **Remote** (OpenAI-compatible `/v1/chat/completions`) |
| PC Maxxer agent loop (computer use) | **Remote** model, tools executed locally |
| Video Skill generation | **Remote** |
| Whisper speech-to-text (incl. Large v3 Turbo) | **Local** — unchanged |
| Local file tools (read/write/edit/find/shell) | **Local** — executed in-app |
| UI, rendering, encrypted chats, settings | **Local** — unchanged |

## Enabling

1. Open **Settings → Remote LLM**, enable the toggle, and fill in:
   - **Server address** — the OpenAI-compatible endpoint, e.g. `http://localhost:8080/v1`
   - **API key** — your endpoint's key (or any string if it has none)
   - **Model** — the model name your server serves
2. Press **Test connection** (runs in the main process, so there are no CORS problems with LAN endpoints).
3. The top-bar model chip switches to `Remote: <model>`, and PC Maxxer / Video Skill stop requiring a local model download.

You can also pre-seed `%APPDATA%\LocalMaxxer\settings.json` (this file is local-only and never committed):

```json
{
  "remote": {
    "enabled": true,
    "baseUrl": "http://localhost:8080/v1",
    "apiKey": "your-api-key",
    "model": "Qwen4-35B-A3B"
  }
}
```

The defaults compiled into the source are generic (`http://localhost:8080/v1`, `your-api-key`); your real endpoint lives in the settings file above.

**Endpoint requirements:** an OpenAI-compatible `/v1/chat/completions` that supports SSE streaming and OpenAI `tool_calls` (function calling). Streaming of a separate `reasoning_content` field is used when present (thinking models). Ollama-style `/api/chat` endpoints are **not** supported — point them at their OpenAI-compatible `/v1` surface instead.

## Architecture

### Main-process client & agent loop — `app/src/main/remote.ts`

- **CORS-free SSE client.** All HTTP streaming happens in the Electron main process (`fetch` + `ReadableStream`), mirroring the local engine's event contract (`gen_start` / `tokens` / `done` / `error` / `tool_*`) so the renderer needs no transport changes. The earlier renderer-side fetch failed CORS against plain-HTTP LAN endpoints; the fix moved testing and generation to the main process.
- **Delta accumulation** for `reasoning_content` (thinking), `content` (answer) and `tool_calls` arguments, re-emitted as the engine-shaped events the renderer already understands.
- **JS agent loop** (`runChat` / `runPc`) mirroring the Rust `runtime.rs` agent: local tools (`read`/`write`/`edit`/`find`/`shell`) are executed in-app via `docs.ts`; delegated tools (`browser`, `web_search`, `web_fetch`, `video`) round-trip to the renderer through `tool_exec` exactly like the engine does.
- **Honest tok/s.** Agent runs used to report wall-clock speed (including UIA waits and server prefill), showing ~9 tok/s against 112 tok/s for plain chat. Speed is now measured over the pure token stream (first delta → last delta) and reported with a **prefill/decode split** (`prefill_ms` / `decode_ms`), surfaced as a subtle hint next to tok/s in chat and the HUD.
- **Stop / Esc kill-switch.** Cancelling aborts the in-flight stream, kills the UIA helper process, emits `done {cancelled:true}` (previously the AbortError escaped the loop and the renderer stayed busy forever), and stopped tool calls get an explicit "not done, because the run was stopped" result.
- **Computer loop guard.** Detects stuck loops by action signature (same action ×3, same signature ×3, 12 consecutive no-progress actions, or a 60-action cap), then stops gracefully and runs one final explanation turn so the model reports what is blocking it.

### Modular computer control — `app/src/main/uia.ts`

A PowerShell UI Automation helper (written to `%APPDATA%\LocalMaxxer\uia\uia-helper.ps1` at runtime) exposing `open/close/focus/click/double_click/right_click/type/key/scroll/drag/move/wait/look` plus window snapshot/diffing for progress detection. It is deliberately modular: a future v2 can swap in native element-id UIA + vision without touching the agent loop. PS 5.1 compatibility quirks (UIA window enumeration, WinForms screen size, minimized-window bounding rectangles) are handled in-code.

### Optional spoken replies — `app/src/main/tts.ts`

Settings toggle "Speak PC Maxxer replies aloud" + bilingual **Test voice** button. A persistent PowerShell worker speaks via SAPI: Arabic text uses an installed `ar*` SAPI voice, falling back to WinRT/OneCore synthesis when available, and to a short English notice when no Arabic voice exists. Code blocks and markdown are stripped before speaking; speech is fire-and-forget (non-blocking).

### Whisper Large v3 Turbo fix — `app/src/main/downloads.ts`

`variantOf()` previously filtered `variant !== 'turbo'` (a chat-model concept), but the Whisper *Large v3 Turbo* model **is** id `turbo` — so a fully downloaded turbo model never satisfied the voice gate ("The voice model is still downloading"). The new `variantOf(model, variant)` does an exact lookup including `turbo`; all call sites (mic toggle, PC voice, settings, quickest-model) use it.

### Prompts & tool schemas — `app/src/main/prompts.ts`

Ported system prompts (static/PC/video) and OpenAI-formatted tool schemas mirroring the Rust engine's `tools.rs`, including approval/preview/resolvePath semantics, so remote agent behaviour matches the local engine's.

### Renderer changes — `app/src/renderer/chat.ts`

Remote LLM settings section (toggle, three inputs, Test connection, speak toggle), `Remote: <model>` chip, gate bypasses (PC Maxxer and Video Skill no longer require local downloads when remote is on), and the prefill/decode split hint.

## Known limitations

- **Images are text-only** in remote mode for now (endpoint vision support varies; a vision refactor is planned).
- The UIA helper runs through PowerShell; a native element-id UIA + vision implementation is the v2 plan.
- Remote mode requires tool-calling support on the endpoint; some servers need `--tool-call-parser` style flags (llama.cpp) to expose `tool_calls`.

## Commit history (this branch)

| Commit | Subject |
|---|---|
| `c205fb7` | route chat/PC Maxxer/video skill to OpenAI-compatible endpoint (JS-only patch) |
| `f20be76` | fix UIA helper for PS 5.1 (UIA window enumeration, WinForms screen size) |
| `2803c83` | move Test connection to main process (fix renderer CORS) |
| `e9adb36` | bypass local-model gates for PC Maxxer (text+voice), video skill, job model; label bottom model chip `Remote:<model>` |
| `b31fa4c` | fix whisper turbo gate + local SAPI TTS for PC Maxxer replies |
| `3abb0a0` | honest tok/s (decode-time only) + WinRT Arabic TTS fallback |
| `b6aaea6` | stop/esc kill-switch, pure-stream tok/s, computer loop guard |
| `509ba48` | subtle prefill/decode split hint next to tok/s (remote runs) |

## Credits & license

Fork of **[LocalMaxxer/LocalMaxxer](https://github.com/LocalMaxxer/LocalMaxxer)** — original app, Rust engine and marketing by the LocalMaxxer contributors, MIT License (see [LICENSE](LICENSE)). The remote-LLM layer described here (routing, JS agent loop, UIA helper, TTS, fixes) was added on top in JavaScript only.
