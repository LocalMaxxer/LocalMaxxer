# Delegation: Chat can hand work to bots

Status: Draft (T2). Target branch: `feature/chat-delegates-to-bots`, base 0.4.0 (e8f3840).

## Goal

A chat assistant should be able to delegate tasks to a bot during a conversation —
analogous to the existing cycle/baton principle, but triggered by the model itself
instead of only from the UI.

## Existing building blocks (0.4.0)

| Building block | Location | Purpose |
| --- | --- | --- |
| Bot definition (`Bot extends Job`) | `app/src/renderer/bots.ts` | prompt, workspace, model, skills, perm |
| Job start `runJob(j: Bot)` | `app/src/renderer/chat.ts` (~line 3926) | creates chat, `run(chat, {tools:true, perm})` |
| Cycle + baton | `chat.ts` (`cycleRun`, `botNote`) | handoff: sender, message, result, files |
| Engine tool schemas | `engine/src/tools.rs` (`schema(video)`, `tool()`) | JSON schemas that the model sees |
| Tool gate in main | `app/src/main/main.ts` (`ALLOWED`, `tool_decision`/`tool_answer`) | approval/response channel |
| Bot folder IPC | `main.ts` (`lmx:botFolder`) | workspace access |

## New tool contract: `delegate`

### Model-side schema (in `engine/src/tools.rs`, `schema()`)

```json
{"type":"function","function":{"name":"delegate",
 "description":"Delegate the current subtask to a bot. The bot runs in its own chat with its own prompt, workspace and model, does the job and reports back. Use when a task fits a bot's job description better than this chat. One delegate call at a time; wait for the result before delegating again.",
 "parameters":{"type":"object","properties":{
   "bot":{"type":"string","description":"name of the bot to delegate to"},
   "prompt":{"type":"string","description":"the task, self-contained: what to do, which files, what counts as done"},
   "context":{"type":"string","description":"optional background from this chat the bot should know"}},
  "required":["bot","prompt"]}}}
```

### Flow

1. Chat model emits `tool_call delegate` → existing `tool_decision` flow:
   user approves like any other tool call (no bypass).
2. Renderer (`chat.ts`): recognize `delegate` in decision handler, look up bot by
   name in `jobs`:
   - not found → `tool_answer` with error listing available bots, done.
   - found but `active || botRun || loading` → error "worker busy".
3. Start: `runJob(bot)` with expanded prompt — instead of "Do your job now" the
   delegation: `prompt` + `context` (baton-like, same fields as
   `Baton`: from, message, result, files — reuse instead of new type).
4. `jobFinished` is the return channel: when the running chat delegated the job,
   the bot chat's final result is fed back into the original chat as `tool_answer`
   (id of the original `tool_decision`) — the model reads the result and either
   continues working or delegates further.
5. Result text = last assistant message from bot chat + file list from
   `botRun.chat` (analogous to cycle: `said` + `files`).

### Scope / non-goals (v1)

- No parallel delegations (single bot-run lock like `runJob` today).
- No delegate-in-delegate (bots don't start delegations themselves;
  `schema()` doesn't include `delegate` for bot chats → flag like `video`).
- Cycles remain unchanged; `delegate` is a separate, chat-driven path.
- Abort: uses existing `task_stop`/`stopWork` path (T6).

## Error cases

| Case | Behavior |
| --- | --- |
| Bot name unknown | `tool_answer`: "No bot named X. Available: …" |
| Bot/engine busy | `tool_answer`: "Worker busy, try again later" — no waiting in model |
| User denies | existing `denied` handling in `tools.rs`, model continues on its own |
| Bot run dies | `jobFinished(…, 'error')` → error as `tool_answer` |
| Chat closed | delegation pending is discarded, result is lost (ok for v1) |

## Important architecture insight (cache consistency)

The tool schema string is cached as a **KV-cache prefix**: `tool_base`/`any_base`
build the prompt, `prime` (IPC from the app, with `video`/`plain`/`effort`) caches it
once per model load, `has_tool_base` checks the hit. The `delegate` schema must therefore:
1. **be in the same position** in the schema string as `video` (after `ask`), so the
   cached prefix for existing chats remains unchanged (no cache miss,
   see context-optimization skill: first changed token).
2. **have `bot` threaded through**: `schema(video, bot)`, `tool_base(…, bot)`,
   `any_base(…, bot)`, `has_tool_base(…, bot)`, `prime(…, bot)` and the `prime`/
   `has_tool_base` IPC handlers in `main.rs` read `bot` like `video`. Default `false`
   (chat) → app doesn't need to send anything yet; when the app later primes bot
   prompts, it sends `bot:true` and the cache stays consistent.

Without (2), bots would see `delegate` or the cache would be missing for bot chats.

## Implementation steps (see ~/.localmaxxer/TASKS.md)

- T3: `delegate` schema + prompt hint in `engine/src/tools.rs`
  (only for non-bot chats; add `positional`/`other_names`/`kind`/`label`)
  **plus** `bot` flag through `schema`/`tool_base`/`any_base`/`has_tool_base`/`prime`
  and the `prime` IPC handlers in `main.rs` (cache consistency, see above).
- T4: Renderer: decision handler + bot start + `tool_answer` return channel
  (reuse `runJob`/`jobFinished`, baton fields).
- T5: UI status ("Delegating to <Bot>…") in chat history.
- T6: Abort/restart robustness.
- T7: Test (tool contract) + changelog.

## Open design questions (before T3)

1. Should `delegate` only be offered in chats with `tools:true`? (Yes — like other tools.)
2. Result length: full last message vs. truncated (`clip()` from tools.rs)?
   Suggestion: clip to ~2k characters + file list.