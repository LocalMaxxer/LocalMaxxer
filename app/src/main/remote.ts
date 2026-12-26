// Remote LLM mode: routes chat / PC Maxxer / Video Skill generations to an
// OpenAI-compatible endpoint (e.g. a remote GPU box) from the Electron
// main process, mirroring the local engine's event contract (runtime.rs) so the
// renderer (chat.ts) and pcOverlay work unchanged. Whisper, TTS, images,
// downloads and the browser/video renderers stay local (engine + agentBrowser).

import * as fs from 'node:fs';
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { spawn } from 'node:child_process';
import { readDoc, writeDoc } from './docs.js';
import {
  CHAT_TOOLS, PC_TOOLS, PC_PROMPT, PC_TASK, STATIC_PROMPT, VIDEO_SKILL,
  clip, isDelegated, isDoc, lineDiff, needsApproval, pcContext, preview,
  resolvePath, systemPrompt, toolKind, toolLabel,
} from './prompts.js';
import { Tts } from './tts.js';
import { UiaPc } from './uia.js';

export interface RemoteCfg {
  enabled: boolean;
  baseUrl: string;
  apiKey: string;
  model: string;
  speakEnabled: boolean;
}

export const REMOTE_DEFAULTS: RemoteCfg = {
  enabled: false,
  baseUrl: 'http://localhost:8080/v1',
  apiKey: 'your-api-key',
  model: 'Qwen4-35B-A3B',
  speakEnabled: true,
};

export interface RemoteDeps {
  emit: (m: Record<string, unknown>) => void;
  workspace: () => string;
}

interface ChatMsg {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  name?: string;
  tool_call_id?: string;
  tool_calls?: { id: string; name: string; args: Record<string, string> }[];
  reasoning?: string;
}

interface ToolOut {
  ok: boolean;
  title: string;
  detail: string;
  model: string;
  path?: string;
  added?: number;
  removed?: number;
}

const err = (title: string, msg: string): ToolOut => ({ ok: false, title, model: `Error: ${msg}`, detail: msg });
const MODEL_MAX = 8000;

// Turn an agent reply into something worth reading aloud: drop code blocks,
// strip markdown decoration, collapse whitespace and cap the length (~45 s).
function speakable(text: string): string {
  let t = text;
  t = t.replace(/```[\s\S]*?```/g, ' ');
  t = t.replace(/`([^`\n]+)`/g, '$1');
  t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
  t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  t = t.replace(/[*_#>|~]+/g, ' ');
  t = t.replace(/\s+/g, ' ').trim();
  if (t.length > 700) t = `${t.slice(0, 700)}…`;
  return t;
}

interface Pending {
  resolve: (v: ToolOut) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface Gen {
  id: string;
  cancelled: boolean;
  abort: AbortController;
  toolWait: Map<string, Pending>;
  decisionWait: Map<string, Pending>;
  answerWait: Map<string, Pending>;
  names: Map<string, string>;
}

interface SseDeltaToolCall {
  index: number;
  id?: string;
  function?: { name?: string; arguments?: string };
}

export class Remote {
  private cfg: RemoteCfg = { ...REMOTE_DEFAULTS };
  private gens = new Map<string, Gen>();
  private pcSessions = new Map<string, ChatMsg[]>();
  private pcLastSnapshot: string[] = [];
  private uia = new UiaPc();
  private tts = new Tts();
  private bgTasks = new Map<string, { command: string; buf: string; exit: number | null }>();
  private bgSeq = 0;

  constructor(private deps: RemoteDeps) {}

  configure(c: Partial<RemoteCfg> | null | undefined): RemoteCfg {
    if (c && typeof c === 'object') {
      if (typeof c.enabled === 'boolean') this.cfg.enabled = c.enabled;
      if (typeof c.baseUrl === 'string' && c.baseUrl.trim()) this.cfg.baseUrl = c.baseUrl.trim().replace(/\/+$/, '');
      if (typeof c.apiKey === 'string') this.cfg.apiKey = c.apiKey;
      if (typeof c.model === 'string' && c.model.trim()) this.cfg.model = c.model.trim();
      if (typeof c.speakEnabled === 'boolean') this.cfg.speakEnabled = c.speakEnabled;
    }
    return { ...this.cfg };
  }

  config(): RemoteCfg {
    return { ...this.cfg };
  }

  // Non-streaming connection test. Runs in the Node main process, so it is
  // NOT subject to renderer CORS (the Settings "Test connection" button).
  async test(): Promise<{ ok: boolean; text: string }> {
    const url = `${this.cfg.baseUrl}/chat/completions`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.cfg.model,
          messages: [{ role: 'user', content: 'Reply with the single word: ok' }],
          stream: false,
          max_tokens: 16,
        }),
        signal: ctrl.signal,
      });
      if (!res.ok) return { ok: false, text: `Failed: the endpoint answered ${res.status}.` };
      const j = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const reply = j.choices?.[0]?.message?.content ?? '';
      return { ok: true, text: `Connected. The remote model answered: “${reply.trim().slice(0, 80)}”.` };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, text: /abort/i.test(msg) ? 'Failed: the server did not answer within 15 seconds.' : `Failed: ${msg}` };
    } finally {
      clearTimeout(timer);
    }
  }

  owns(id: string): boolean {
    return this.gens.has(id);
  }

  ownsCall(call: string): boolean {
    for (const g of this.gens.values()) {
      if (g.toolWait.has(call) || g.decisionWait.has(call) || g.answerWait.has(call)) return true;
    }
    return false;
  }

  cancel(id: string): void {
    const g = this.gens.get(id);
    if (!g) return;
    g.cancelled = true;
    g.abort.abort();
    for (const w of [...g.toolWait.values(), ...g.decisionWait.values(), ...g.answerWait.values()]) {
      clearTimeout(w.timer);
      w.resolve(err('Stopped', 'The action was stopped.'));
    }
  }

  decision(m: { id?: unknown; call?: unknown; allow?: unknown; always?: unknown }): void {
    const g = this.gens.get(String(m.id ?? ''));
    const call = String(m.call ?? '');
    if (!g) return;
    const w = g.decisionWait.get(call);
    if (!w) return;
    g.decisionWait.delete(call);
    clearTimeout(w.timer);
    const name = g.names.get(call);
    if (m.always === true && name) this.alwaysFor(g.id).add(name);
    w.resolve({ ok: true, title: '', detail: '', model: '' });
  }

  private alwaysMaps = new Map<string, Set<string>>();
  private alwaysFor(id: string): Set<string> {
    let s = this.alwaysMaps.get(id);
    if (!s) { s = new Set(); this.alwaysMaps.set(id, s); }
    return s;
  }

  answer(m: { id?: unknown; call?: unknown; text?: unknown }): void {
    const g = this.gens.get(String(m.id ?? ''));
    const call = String(m.call ?? '');
    if (!g) return;
    const w = g.answerWait.get(call);
    if (!w) return;
    g.answerWait.delete(call);
    clearTimeout(w.timer);
    const text = String(m.text ?? '');
    w.resolve({ ok: true, title: 'You answered', detail: text, model: `The user answered: ${text}` });
  }

  toolOutput(m: { id?: unknown; call?: unknown; ok?: unknown; text?: unknown; title?: unknown; model?: unknown; path?: unknown; added?: unknown; removed?: unknown }): void {
    const g = this.gens.get(String(m.id ?? ''));
    const call = String(m.call ?? '');
    if (!g) return;
    const w = g.toolWait.get(call);
    if (!w) return;
    g.toolWait.delete(call);
    clearTimeout(w.timer);
    const ok = m.ok === true;
    const text = String(m.text ?? '');
    w.resolve({
      ok,
      title: String(m.title ?? (ok ? 'Done' : 'Failed')),
      detail: text,
      model: ok ? String(m.model ?? text) : `Error: ${text}`,
      path: typeof m.path === 'string' ? m.path : undefined,
      added: Number(m.added ?? 0),
      removed: Number(m.removed ?? 0),
    });
  }

  // ---- generation entry points ----

  async generate(msg: Record<string, any>): Promise<void> {
    const id = String(msg.id ?? '');
    if (!id || this.gens.has(id)) return;
    const gen: Gen = { id, cancelled: false, abort: new AbortController(), toolWait: new Map(), decisionWait: new Map(), answerWait: new Map(), names: new Map() };
    this.gens.set(id, gen);
    const allow0 = this.alwaysFor(id);
    for (const a of (Array.isArray(msg.agent?.allow) ? msg.agent.allow : []) as unknown[]) if (typeof a === 'string') allow0.add(a);
    try {
      if (msg.agent?.pc === true) await this.runPc(gen, msg);
      else await this.runChat(gen, msg);
    } catch (e) {
      if (!gen.cancelled) this.deps.emit({ type: 'error', id, message: e instanceof Error ? e.message : String(e) });
    } finally {
      this.gens.delete(id);
      this.alwaysMaps.delete(id);
    }
  }

  // ---- chat / video-skill loop (mirrors runtime.rs generate_agent non-pc path) ----

  private async runChat(gen: Gen, msg: Record<string, any>): Promise<void> {
    const { id } = gen;
    const agent = (msg.agent ?? {}) as { workspace?: string; bypass?: boolean; video?: boolean };
    const ws = typeof agent.workspace === 'string' && fsSync.existsSync(agent.workspace) ? agent.workspace : this.deps.workspace();
    const bypass = agent.bypass === true;
    const useTools = msg.agent !== undefined; // engine sends agent only when tools are on
    const history = (Array.isArray(msg.messages) ? msg.messages : []) as { role: string; content: string }[];

    const sys: ChatMsg[] = [{ role: 'system', content: STATIC_PROMPT }];
    if (agent.video === true) {
      sys.push({ role: 'system', content: VIDEO_SKILL });
      this.deps.emit({ type: 'skill', id, name: 'video', label: 'Video maker' });
    }
    sys.push({ role: 'system', content: systemPrompt(ws, 6) });

    const messages: ChatMsg[] = [
      ...sys,
      ...history.map((m) => ({ role: (m.role === 'system' ? 'system' : m.role === 'assistant' ? 'assistant' : 'user') as ChatMsg['role'], content: String(m.content ?? '') })),
    ];

    const t0 = Date.now();
    let totalTokens = 0;
    let promptTokens = Math.ceil(messages.reduce((s, m) => s + m.content.length, 0) / 4);
    let firstTokAt: number | null = null;
    // Pure LLM round-trip time only — tool/UIA waits are excluded from tok/s
    // so agent runs report true decode speed, not wall time.
    let decodeMs = 0;
    const maxSteps = 40;

    for (let step = 0; step < maxSteps; step += 1) {
      if (gen.cancelled) break;
      this.deps.emit({ type: 'gen_start', id, prompt_tokens: promptTokens, prefilled_tokens: 0 });
      const cStart = Date.now();
      const turn = await this.complete(gen, messages, useTools ? CHAT_TOOLS : [], step);
      decodeMs += Date.now() - cStart;
      totalTokens += turn.tokens;
      if (firstTokAt === null && turn.tokens > 0) firstTokAt = Date.now();
      const assistant: ChatMsg = { role: 'assistant', content: turn.text.trim(), tool_calls: turn.calls.length ? turn.calls : undefined, reasoning: turn.reasoning.trim() || undefined };
      messages.push(assistant);
      this.deps.emit({ type: 'turn_end', id, step, calls: turn.calls.length, retry: false });
      if (gen.cancelled || turn.calls.length === 0) break;

      for (let k = 0; k < turn.calls.length; k += 1) {
        const call = turn.calls[k];
        const cid = `${id}.${step}.${k}`;
        const out = await this.runTool(gen, cid, call.name, call.args, { workspace: ws, bypass, id });
        messages.push({ role: 'tool', content: out.model, tool_call_id: call.id, name: call.name });
      }
      promptTokens = Math.ceil(messages.reduce((s, m) => s + m.content.length, 0) / 4);
    }

    const secs = Math.max(0.001, decodeMs / 1000);
    this.deps.emit({
      type: 'done', id, cancelled: gen.cancelled,
      stats: { tokens: totalTokens, tok_s: Math.round((totalTokens / secs) * 10) / 10, context_used: promptTokens + totalTokens, prompt_tokens: promptTokens },
    });
  }

  // ---- PC Maxxer loop (mirrors runtime.rs pc path + tools.rs PC_PROMPT) ----

  private async runPc(gen: Gen, msg: Record<string, any>): Promise<void> {
    const { id } = gen;
    const agent = (msg.agent ?? {}) as { workspace?: string };
    const ws = typeof agent.workspace === 'string' && fsSync.existsSync(agent.workspace) ? agent.workspace : this.deps.workspace();
    const key = String(msg.chat ?? id);
    const history = (Array.isArray(msg.messages) ? msg.messages : []) as { role: string; content: string }[];
    const task = [...history].reverse().find((m) => m.role === 'user')?.content ?? '';

    let session = this.pcSessions.get(key);
    if (!session) {
      session = [{ role: 'system', content: `${PC_PROMPT}\n\n${pcContext()}` }];
      this.pcSessions.set(key, session);
      this.pcLastSnapshot = [];
    }
    // Keep the session user history in sync with the chat, then append the task.
    const lastUser = [...history].reverse().find((m) => m.role === 'user');
    if (lastUser && session.length === 1) {
      session.push({ role: 'user', content: `${PC_TASK}${lastUser.content}` });
    } else {
      session.push({ role: 'user', content: `${PC_TASK}${task}` });
    }
    this.deps.emit({ type: 'skill', id, name: 'pc', label: 'PC Maxxer' });

    const t0 = Date.now();
    let totalTokens = 0;
    let firstTokAt: number | null = null;
    let lastText = '';
    // Pure LLM round-trip time only — the ~0.5-1 s PowerShell UIA startup per
    // computer action (and every other tool wait) must NOT count against tok/s.
    let decodeMs = 0;
    const maxSteps = 80;

    for (let step = 0; step < maxSteps; step += 1) {
      if (gen.cancelled) break;
      this.deps.emit({ type: 'gen_start', id, prompt_tokens: Math.ceil(session.reduce((s, m) => s + m.content.length, 0) / 4), prefilled_tokens: 0 });
      const cStart = Date.now();
      const turn = await this.complete(gen, session, PC_TOOLS, step);
      decodeMs += Date.now() - cStart;
      totalTokens += turn.tokens;
      if (firstTokAt === null && turn.tokens > 0) firstTokAt = Date.now();
      const assistant: ChatMsg = { role: 'assistant', content: turn.text.trim(), tool_calls: turn.calls.length ? turn.calls : undefined };
      session.push(assistant);
      if (turn.text.trim()) lastText = turn.text;
      this.deps.emit({ type: 'turn_end', id, step, calls: turn.calls.length, retry: false });
      if (gen.cancelled || turn.calls.length === 0) break;

      let broke = false;
      for (let k = 0; k < turn.calls.length; k += 1) {
        const call = turn.calls[k];
        const cid = `${id}.${step}.${k}`;
        if (broke) {
          session.push({ role: 'tool', content: 'Not done, because the step before it did not work.', tool_call_id: call.id, name: call.name });
          continue;
        }
        if (call.name === 'computer') {
          const out = await this.runComputer(gen, cid, call.args);
          session.push({ role: 'tool', content: out.model, tool_call_id: call.id, name: call.name });
          if (!out.ok) broke = true;
        } else {
          const out = await this.runTool(gen, cid, call.name, call.args, { workspace: ws, bypass: true, id });
          session.push({ role: 'tool', content: out.model, tool_call_id: call.id, name: call.name });
        }
      }
      // Compact old screen views to keep context small (mirrors compact_views).
      if (session.length > 60) {
        const head = session.slice(0, 1);
        const tail = session.slice(-40);
        this.pcSessions.set(key, [...head, ...tail]);
      }
    }

    const secs = Math.max(0.001, decodeMs / 1000);
    this.deps.emit({
      type: 'done', id, cancelled: gen.cancelled,
      stats: { tokens: totalTokens, tok_s: Math.round((totalTokens / secs) * 10) / 10, context_used: 0, prompt_tokens: 0 },
    });

    // Spoken wrap-up (optional, Settings → Remote LLM): read the final
    // explanation aloud with a local Windows voice. Fire-and-forget — the
    // mouse/keyboard work is already done and the UI is never blocked.
    if (!gen.cancelled && this.cfg.speakEnabled) {
      const say = speakable(lastText);
      if (say) this.tts.speak(say);
    }
  }

  // Speak an arbitrary phrase (Settings → Remote LLM → "Test voice").
  say(text: string): void {
    const t = speakable(String(text ?? '').slice(0, 900));
    if (t) this.tts.speak(t);
  }

  dispose(): void {
    this.tts.stop();
  }

  // ---- computer tool via the PowerShell UIA helper (v1; v2 swaps in native UIA) ----

  private async runComputer(gen: Gen, cid: string, args: Record<string, string>): Promise<ToolOut> {
    const base = { id: gen.id, call: cid, name: 'computer', kind: 'pc', label: toolLabel('computer'), args };
    this.deps.emit({ type: 'tool_call', ...base });
    const t0 = Date.now();
    let out: ToolOut;
    try {
      const r = await this.uia.act(args);
      const before = this.pcLastSnapshot;
      const after = r.snapshot ?? [];
      this.pcLastSnapshot = after;
      const diff = diffSnapshots(before, after);
      const detail = r.text + (diff ? `\n\n[Screen changed]\n${diff}` : '');
      out = { ok: r.ok, title: r.ok ? 'Done' : 'Failed', detail, model: r.ok ? `${r.text}${diff ? `\n[Screen changed]\n${diff}` : ''}` : `Error: ${r.text}` };
    } catch (e) {
      out = err('PC control failed', e instanceof Error ? e.message : String(e));
    }
    this.deps.emit({ type: 'tool_start', id: gen.id, call: cid });
    this.deps.emit({ type: 'tool_result', id: gen.id, call: cid, ok: out.ok, title: out.title, detail: out.detail, model: out.model, added: 0, removed: 0, ms: Date.now() - t0 });
    return out;
  }

  // ---- shared tool runner (mirrors runtime.rs run_tool) ----

  private async runTool(gen: Gen, cid: string, name: string, args: Record<string, string>, ctx: { workspace: string; bypass: boolean; id: string }): Promise<ToolOut> {
    const kind = toolKind(name);
    const base = { id: gen.id, call: cid, name, kind, label: toolLabel(name), args };
    this.deps.emit({ type: 'tool_call', ...base });
    gen.names.set(cid, name);

    const always = this.alwaysFor(gen.id);
    if (needsApproval(name, args, ctx.bypass, ctx.workspace) && !always.has(name)) {
      this.deps.emit({ type: 'tool_ask', ...base, preview: preview(name, args, ctx.workspace) });
      const decision = await this.wait<ToolOut>(gen, gen.decisionWait, cid, 300_000);
      if (!decision) {
        const out: ToolOut = { ok: false, title: `${toolLabel(name)} was declined`, detail: '', model: 'The user declined this action. Do not try it again; ask the user what to do instead or continue another way.' };
        this.deps.emit({ type: 'tool_result', id: gen.id, call: cid, ok: false, denied: true, title: out.title, detail: '', model: out.model, ms: 0 });
        return out;
      }
    }

    this.deps.emit({ type: 'tool_start', id: gen.id, call: cid });
    const t0 = Date.now();
    let out: ToolOut;

    if (name === 'ask' || name === 'ask_user') {
      this.deps.emit({ type: 'tool_question', ...base, question: String(args.question ?? '') });
      const ans = await this.wait<ToolOut>(gen, gen.answerWait, cid, 600_000);
      out = ans ?? err('No answer', 'The user did not answer.');
    } else if (isDelegated(name, args)) {
      const resolved = name === 'read' || name === 'write' ? resolvePath(String(args.path ?? ''), ctx.workspace) : undefined;
      const limit = name === 'video' ? 1_500_000 : String(args.action ?? '').toLowerCase() === 'download' ? 200_000 : 75_000;
      this.deps.emit({ type: 'tool_exec', ...base, workspace: ctx.workspace, ...(resolved ? { resolved } : {}), focus: undefined });
      const r = await this.wait<ToolOut>(gen, gen.toolWait, cid, limit);
      if (!r) out = err('No response in time', 'The tool did not respond in time. Try a different page or answer with what you have.');
      else out = r;
    } else {
      out = await this.runLocal(name, args, ctx.workspace);
    }

    this.deps.emit({
      type: 'tool_result', id: gen.id, call: cid, ok: out.ok, title: out.title, detail: out.detail,
      model: out.model, path: out.path ?? undefined, added: out.added ?? 0, removed: out.removed ?? 0, ms: Date.now() - t0,
    });
    return out;
  }

  private wait<T>(gen: Gen, map: Map<string, Pending>, key: string, ms: number): Promise<T | null> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => { map.delete(key); resolve(null); }, ms);
      map.set(key, { resolve: resolve as (v: ToolOut) => void, timer });
    });
  }

  // ---- local tools in Node (mirrors tools.rs run_local) ----

  private async runLocal(name: string, args: Record<string, string>, ws: string): Promise<ToolOut> {
    try {
      switch (name) {
        case 'read': return await this.toolRead(args, ws);
        case 'write': return await this.toolWrite(args, ws);
        case 'edit': return this.toolEdit(args, ws);
        case 'find': return this.toolFind(args, ws);
        case 'shell': return await this.toolShell(args, ws);
        default: return err('Unknown tool', `Remote mode does not know the tool "${name}".`);
      }
    } catch (e) {
      return err('Tool failed', e instanceof Error ? e.message : String(e));
    }
  }

  private async toolRead(args: Record<string, string>, ws: string): Promise<ToolOut> {
    const p = resolvePath(String(args.path ?? ''), ws);
    const st = fsSync.existsSync(p) ? fsSync.statSync(p) : null;
    if (st?.isDirectory()) {
      const entries = fsSync.readdirSync(p, { withFileTypes: true }).slice(0, 200);
      const text = entries.map((e) => `${e.isDirectory() ? '[dir] ' : ''}${e.name}`).join('\n');
      return { ok: true, title: 'Listed a folder', detail: text, model: clip(`Contents of ${p}:\n${text}`, MODEL_MAX), path: p };
    }
    const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
    if (isDoc(p)) {
      const r = readDoc(p, num(args.offset), num(args.limit));
      if (!r.ok) return err(r.title ?? 'Could not read', r.text);
      return { ok: true, title: r.title ?? 'Read a file', detail: clip(r.text, 40_000), model: clip(r.model ?? r.text, MODEL_MAX), path: p };
    }
    // Plain text file: line-windowed read like the engine does.
    let content: string;
    try { content = fsSync.readFileSync(p, 'utf8'); } catch (e) { return err('Could not read', e instanceof Error ? e.message : String(e)); }
    const lines = content.split('\n');
    const s = Math.max(0, (num(args.offset) ?? 1) - 1);
    const e2 = Math.min(lines.length, s + (num(args.limit) ?? 400));
    const more = e2 < lines.length ? `\n… ${lines.length - e2} more lines. Read again with offset=${e2 + 1}.` : '';
    const body = lines.slice(s, e2).join('\n');
    return { ok: true, title: `Read ${path.basename(p)} · ${lines.length} lines`, detail: clip(body, 40_000), model: clip(`${p} (${lines.length} lines of text):\n${body}${more}`, MODEL_MAX), path: p };
  }

  private async toolWrite(args: Record<string, string>, ws: string): Promise<ToolOut> {
    const p = resolvePath(String(args.path ?? ''), ws);
    const content = String(args.content ?? '');
    fsSync.mkdirSync(path.dirname(p), { recursive: true });
    const existed = fsSync.existsSync(p);
    const old = existed && !isDoc(p) ? safeRead(p) : '';
    const r = await writeDoc(p, content);
    if (!r.ok) return err(r.title ?? 'Could not write', r.text);
    const diff = existed ? lineDiff(old, content) : content.split('\n').map((l) => `+${l}`).join('\n');
    return { ok: true, title: existed ? 'Edited a file' : 'Wrote a file', detail: clip(diff, 40_000), model: existed ? `The file ${p} was updated.` : `Wrote ${p} (${content.length} characters).`, path: p, added: existed ? 0 : content.split('\n').length };
  }

  private toolEdit(args: Record<string, string>, ws: string): ToolOut {
    const p = resolvePath(String(args.path ?? ''), ws);
    const oldS = String(args.old ?? '');
    const newS = String(args.new ?? '');
    const all = String(args.all ?? '').toLowerCase() === 'true';
    if (!fsSync.existsSync(p)) return err('File not found', `${p} does not exist.`);
    const content = fsSync.readFileSync(p, 'utf8');
    const count = content.split(oldS).length - 1;
    if (count === 0) return err('Nothing to replace', `The text was not found in ${p}.`);
    if (count > 1 && !all) return err('Not unique', `The text appears ${count} times in ${p}. Give more context or set all=true.`);
    const next = all ? content.split(oldS).join(newS) : content.replace(oldS, newS);
    fsSync.writeFileSync(p, next, 'utf8');
    return { ok: true, title: 'Edited a file', detail: clip(lineDiff(oldS, newS), 40_000), model: `Edited ${p}.`, path: p };
  }

  private toolFind(args: Record<string, string>, ws: string): ToolOut {
    const nameGlob = String(args.name ?? '').trim();
    const text = String(args.text ?? '').trim();
    const root = args.path ? resolvePath(String(args.path), ws) : ws;
    if (!fsSync.existsSync(root)) return err('Folder not found', `${root} does not exist.`);
    const rx = nameGlob ? globToRx(nameGlob) : null;
    const out: string[] = [];
    const walk = (dir: string, depth: number): void => {
      if (out.length >= 100 || depth > 6) return;
      let entries: fsSync.Dirent[];
      try { entries = fsSync.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        if (out.length >= 100) return;
        if (e.name === 'node_modules' || e.name === '.git') continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) { walk(full, depth + 1); continue; }
        if (rx && !rx.test(e.name)) continue;
        if (text) {
          try {
            const st = fsSync.statSync(full);
            if (st.size > 2_000_000) continue;
            const c = fsSync.readFileSync(full, 'utf8');
            if (!c.toLowerCase().includes(text.toLowerCase())) continue;
          } catch { continue; }
        }
        out.push(full);
      }
    };
    walk(root, 0);
    const body = out.length ? out.join('\n') : `Nothing found under ${root}.`;
    return { ok: true, title: 'Searched files', detail: clip(body, 40_000), model: clip(body, MODEL_MAX) };
  }

  private async toolShell(args: Record<string, string>, ws: string): Promise<ToolOut> {
    const command = String(args.command ?? '').trim();
    const taskKey = String(args.task ?? '').trim();
    if (taskKey) {
      const t = this.bgTasks.get(taskKey);
      if (!t) return err('No such task', `Task ${taskKey} is not running or already finished.`);
      if (t.exit === null) return { ok: true, title: 'Task running', detail: t.buf, model: clip(`Still running.\n${t.buf}`, MODEL_MAX) };
      return { ok: t.exit === 0, title: t.exit === 0 ? 'Task finished' : 'Task failed', detail: t.buf, model: clip(`Exit code ${t.exit}.\n${t.buf}`, MODEL_MAX) };
    }
    if (!command) return err('No command', 'The command is empty.');
    const dir = args.dir ? resolvePath(String(args.dir), ws) : ws;
    const background = String(args.background ?? '').toLowerCase() === 'true';
    const run = (cmd: string, cwd: string): Promise<{ buf: string; exit: number }> => new Promise((resolve) => {
      const child = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', cmd], { cwd, windowsHide: true });
      let buf = '';
      const timer = setTimeout(() => { child.kill(); }, 120_000);
      child.stdout.on('data', (d: Buffer) => { buf += d.toString(); });
      child.stderr.on('data', (d: Buffer) => { buf += d.toString(); });
      child.on('close', (code) => { clearTimeout(timer); resolve({ buf, exit: code ?? 0 }); });
      child.on('error', (e) => { clearTimeout(timer); resolve({ buf: String(e), exit: 1 }); });
    });
    if (background) {
      this.bgSeq += 1;
      const key = `bg${this.bgSeq}`;
      const t = { command, buf: '', exit: null as number | null };
      this.bgTasks.set(key, t);
      this.deps.emit({ type: 'task', task: key, command, state: 'running' });
      void run(command, dir).then((r) => {
        t.buf = r.buf;
        t.exit = r.exit;
        this.deps.emit({ type: 'task', task: key, command, state: 'done', exit: r.exit });
      });
      return { ok: true, title: 'Started a background task', detail: '', model: `Running in the background as task ${key}. Check it with shell task=${key}.` };
    }
    const r = await run(command, dir);
    const body = clip(r.buf || '(no output)', 40_000);
    return { ok: r.exit === 0, title: r.exit === 0 ? 'Ran a command' : 'Command failed', detail: body, model: clip(`Exit code ${r.exit}.\n${r.buf || '(no output)'}`, MODEL_MAX) };
  }

  // ---- OpenAI-compatible streaming call (mirrors runtime.rs token events) ----

  private async complete(gen: Gen, messages: ChatMsg[], tools: unknown[], step: number): Promise<{ text: string; reasoning: string; calls: { id: string; name: string; args: Record<string, string> }[]; tokens: number }> {
    const url = `${this.cfg.baseUrl}/chat/completions`;
    const body: Record<string, unknown> = {
      model: this.cfg.model,
      messages: messages.map((m) => {
        if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content };
        if (m.role === 'assistant' && m.tool_calls?.length) return { role: 'assistant', content: m.content || null, tool_calls: m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } })) };
        return { role: m.role, content: m.content };
      }),
      stream: true,
      temperature: step === 0 ? 0.2 : 0.4,
      max_tokens: 8192,
    };
    if (tools.length) body.tools = tools;

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(this.cfg.apiKey ? { authorization: `Bearer ${this.cfg.apiKey}` } : {}) },
      body: JSON.stringify(body),
      signal: gen.abort.signal,
    });
    if (!res.ok || !res.body) {
      const t = await res.text().catch(() => '');
      throw new Error(`The remote endpoint answered ${res.status}. ${t.slice(0, 300)}`);
    }

    let text = '';
    let reasoning = '';
    let tokens = 0;
    let thinking = false;
    let pending = '';
    let pendingN = 0;
    let lastFlush = 0;
    const callAcc: { id: string; name: string; args: string }[] = [];
    const flush = (thinkDone = false) => {
      if (pendingN === 0) return;
      this.deps.emit({ type: 'tokens', id: gen.id, text: pending, count: pendingN, think: thinking, ...(thinkDone ? { think_done: true } : {}) });
      pending = '';
      pendingN = 0;
      lastFlush = Date.now();
    };

    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      if (gen.cancelled) { await reader.cancel().catch(() => undefined); break; }
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let j: any;
        try { j = JSON.parse(data); } catch { continue; }
        const ch = j?.choices?.[0];
        const d = ch?.delta;
        if (d?.reasoning_content) {
          if (!thinking) { flush(); thinking = true; }
          reasoning += d.reasoning_content;
          pending += d.reasoning_content;
          pendingN += 1;
          tokens += 1;
          if (Date.now() - lastFlush >= 16 || tokens === 1) flush();
        }
        if (d?.content) {
          if (thinking) { flush(true); thinking = false; }
          text += d.content;
          pending += d.content;
          pendingN += 1;
          tokens += 1;
          if (Date.now() - lastFlush >= 16 || tokens === 1) flush();
        }
        const tcs = d?.tool_calls as SseDeltaToolCall[] | undefined;
        if (tcs) {
          for (const tc of tcs) {
            while (callAcc.length <= (tc.index ?? callAcc.length)) callAcc.push({ id: '', name: '', args: '' });
            const acc = callAcc[tc.index ?? callAcc.length - 1];
            if (tc.id) acc.id = tc.id;
            if (tc.function?.name) acc.name = tc.function.name;
            if (tc.function?.arguments) acc.args += tc.function.arguments;
          }
        }
        if (ch?.finish_reason === 'tool_calls' || ch?.finish_reason === 'stop') {
          // final flush happens after the loop
        }
      }
    }
    flush(thinking);

    const calls = callAcc
      .filter((c) => c.name)
      .map((c, i) => {
        let args: Record<string, string> = {};
        try {
          const parsed = JSON.parse(c.args || '{}') as Record<string, unknown>;
          for (const [k, v] of Object.entries(parsed)) args[k] = typeof v === 'string' ? v : String(v ?? '');
        } catch {
          args = {};
        }
        return { id: c.id || `${gen.id}.${step}.${i}`, name: c.name, args };
      });
    return { text, reasoning, calls, tokens };
  }
}

function safeRead(p: string): string {
  try { return fsSync.readFileSync(p, 'utf8'); } catch { return ''; }
}

function globToRx(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'i');
}

// Compare two UIA snapshots: "+ name" for new controls, "gone: n,n" for removed ones.
function diffSnapshots(before: string[], after: string[]): string {
  const key = (s: string) => s.replace(/^\d+\.\s*/, '');
  const bSet = new Set(before.map(key));
  const aSet = new Set(after.map(key));
  const added = after.filter((s) => !bSet.has(key(s)));
  const removedNums = before.filter((s) => !aSet.has(key(s))).map((s) => s.match(/^(\d+)\./)?.[1]).filter(Boolean);
  const parts: string[] = [];
  for (const a of added.slice(0, 20)) parts.push(`+ ${a}`);
  if (removedNums.length) parts.push(`gone: ${removedNums.slice(0, 30).join(', ')}`);
  return parts.join('\n');
}