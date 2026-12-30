import { randomUUID } from 'node:crypto';

/*
 * Provider generation bridge: OpenAI chat-completion requests -> the real
 * Rust engine over the existing length-prefixed JSON IPC, plain generation
 * only.
 *
 * Hard rule: external (provider API) requests must NEVER enable
 * LocalMaxxer's agent/tool execution. This bridge therefore never sends an
 * `agent` field to the engine — it sends `plain: true` and nothing else
 * that could turn tool use on.
 *
 * Seam shape (so later slices plug in without repainting):
 * - `generate(request, hooks?)`: the server's non-streaming path uses just
 *   the promise; the SSE slice passes `hooks.onTokens` to receive each raw
 *   engine tokens event (text/redo/think) as it arrives.
 * - `handleEngineMessage(m)`: main.ts feeds every engine message here
 *   first; returning true means "consumed, do not forward to the UI".
 * - `failAll(err)`: main.ts calls this when the engine process dies or the
 *   app quits, so a queued/in-flight request rejects instead of hanging.
 *   The disconnect-cancel slice can reuse the same path.
 * - No timeout is imposed on generation: a slow local model must not hit a
 *   short deadline. Serialization (one engine generation at a time, since
 *   the engine holds a single loaded model) plus `failAll` on engine death
 *   are the bounds.
 */

export type ProviderChatRole = 'system' | 'user' | 'assistant' | 'tool';

/** One tool call in engine history shape (runtime.rs parse_messages). */
export interface ProviderHistoryToolCall {
  name: string;
  args: Record<string, string>;
}

/** An engine-ready chat message: string content, optional history calls. */
export interface ProviderChatMessage {
  role: ProviderChatRole;
  content: string;
  toolCalls?: ProviderHistoryToolCall[];
}

export interface NormalizedChatRequest {
  model: string;
  messages: ProviderChatMessage[];
  maxTokens?: number;
  /** Client tools pre-rendered in the engine's tools-schema line format,
   *  one `{"type":"function","function":{...}}` JSON object per line.
   *  Absent when the client sent no tools or tool_choice=none. */
  clientTools?: string;
}

/** One OpenAI tool call in a provider response. */
export interface ProviderToolCall {
  id: string;
  name: string;
  /** JSON-encoded arguments object (OpenAI wire format). */
  arguments: string;
}

export interface GenerationUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface GenerationResult {
  model: string;
  variant?: string;
  content: string;
  /** Reasoning-channel text, kept out of `content`. */
  reasoningContent?: string;
  /** Tool calls the model emitted (client tools mode only). */
  toolCalls?: ProviderToolCall[];
  finishReason: 'stop' | 'length' | 'tool_calls';
  usage?: GenerationUsage;
}

/** One raw engine `tokens` event, normalized. */
export interface GenerationTokensEvent {
  text: string;
  redo: boolean;
  think: boolean;
  count?: number;
}

export interface GenerationHooks {
  onTokens?: (event: GenerationTokensEvent) => void;
}

/** A downloaded-model row as the bridge needs it (downloads.list() shape). */
export interface DownloadedModelLike {
  model: string;
  variant?: unknown;
  status?: unknown;
  drafter?: unknown;
}

export interface EngineBridgeDeps {
  /** Send one framed JSON message to the engine; false = engine not up. */
  send: (msg: Record<string, unknown>) => boolean;
  listDownloaded: () => Promise<DownloadedModelLike[]> | DownloadedModelLike[];
  nextId?: () => string;
  /** Provider context-length setting (tokens). Undefined = engine default. */
  context?: () => number | undefined;
}

/** An error that maps directly onto an OpenAI-style error response. */
export class ProviderHttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly errorType: string,
    public readonly code: string | null,
    message: string,
    public readonly param: string | null = null,
  ) {
    super(message);
    this.name = 'ProviderHttpError';
  }
}

const badRequest = (message: string, param: string | null = null): ProviderHttpError =>
  new ProviderHttpError(400, 'invalid_request_error', null, message, param);

const isRecord = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Tokens-channel reducer with the renderer's semantics (chat.ts):
 * - `redo: true`  -> the event text is a full snapshot replacing the
 *   channel's accumulated text (the engine "rewrites the last part");
 * - `think: true` -> reasoning channel: appended, never mixed into content
 *   (a redo on the think channel replaces the reasoning snapshot);
 * - otherwise     -> incremental append to the content channel.
 * Engine redo events are never think events in practice; the symmetric
 * think-redo handling keeps the reducer honest if that ever changes.
 */
export class GenerationAccumulator {
  content = '';
  reasoning = '';

  push(event: { text?: unknown; redo?: unknown; think?: unknown }): void {
    const text = typeof event.text === 'string' ? event.text : '';
    const redo = event.redo === true;
    const think = event.think === true;
    if (redo) {
      if (think) this.reasoning = text;
      else this.content = text;
    } else if (think) {
      this.reasoning += text;
    } else {
      this.content += text;
    }
  }
}

function translateContent(message: Record<string, unknown>, index: number): string {
  const content = message.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const part of content) {
      if (!isRecord(part)) {
        throw badRequest(`messages[${index}].content parts must be objects`, 'messages');
      }
      const type = part.type;
      if (type === 'text' || type === 'input_text') {
        if (typeof part.text !== 'string') {
          throw badRequest(`messages[${index}].content text part is missing its text`, 'messages');
        }
        parts.push(part.text);
      } else {
        // e.g. image_url / input_audio / file: refuse loudly instead of
        // silently dropping the part.
        throw badRequest(
          `unsupported content part type '${typeof type === 'string' ? type : 'unknown'}' in messages[${index}]: only text content is supported`,
          'messages',
        );
      }
    }
    return parts.join('');
  }
  throw badRequest(`messages[${index}].content is required and must be a string or an array of text parts`, 'messages');
}

/** Engine argument values are strings; non-strings keep their JSON form. */
function argText(v: unknown): string {
  return typeof v === 'string' ? v : JSON.stringify(v) ?? '';
}

function translateToolCalls(raw: unknown, index: number): ProviderHistoryToolCall[] | undefined {
  const calls: unknown[] = Array.isArray(raw) ? raw : isRecord(raw) ? [raw] : [];
  if (!calls.length) return undefined;
  const out: ProviderHistoryToolCall[] = [];
  for (const c of calls) {
    if (!isRecord(c)) throw badRequest(`messages[${index}].tool_calls entries must be objects`, 'messages');
    const fn = isRecord(c.function) ? c.function : c;
    const name = fn.name;
    if (typeof name !== 'string' || !name) throw badRequest(`messages[${index}].tool_calls entry is missing its function name`, 'messages');
    let argsObj: Record<string, unknown> = {};
    const rawArgs = fn.arguments ?? fn.args;
    if (typeof rawArgs === 'string') {
      try {
        const parsed = JSON.parse(rawArgs) as unknown;
        if (isRecord(parsed)) argsObj = parsed;
      } catch {
        argsObj = { value: rawArgs };
      }
    } else if (isRecord(rawArgs)) {
      argsObj = rawArgs;
    }
    const args: Record<string, string> = {};
    for (const [k, v] of Object.entries(argsObj)) args[k] = argText(v);
    out.push({ name, args });
  }
  return out;
}

function translateMessage(raw: unknown, index: number): ProviderChatMessage {
  if (!isRecord(raw)) throw badRequest(`messages[${index}] must be an object`, 'messages');
  const role = raw.role;
  let mapped: ProviderChatRole;
  if (role === 'system' || role === 'user' || role === 'assistant') mapped = role;
  else if (role === 'developer') mapped = 'system';
  else if (role === 'tool' || role === 'function') mapped = 'tool';
  else {
    throw badRequest(`messages[${index}].role is required and must be one of system, user, assistant, or tool`, 'messages');
  }
  // Tool-result messages carry their text as content (string or text parts).
  if (mapped === 'tool') return { role: mapped, content: translateContent(raw, index) };
  const content = raw.content === null || raw.content === undefined && Array.isArray(raw.tool_calls) ? '' : translateContent(raw, index);
  const toolCalls = translateToolCalls(raw.tool_calls ?? (raw.function_call !== undefined ? [raw.function_call] : undefined), index);
  return { role: mapped, content, ...(toolCalls ? { toolCalls } : {}) };
}

/** One client tool definition, normalized to the engine schema line. */
interface ClientToolDef {
  name: string;
  line: string;
}

function translateTools(raw: unknown): ClientToolDef[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw badRequest(`'tools' must be an array`, 'tools');
  const out: ClientToolDef[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (!isRecord(t)) throw badRequest(`tools[${i}] must be an object`, 'tools');
    const fn = isRecord(t.function) ? t.function : t;
    const name = fn.name;
    if (typeof name !== 'string' || !name) throw badRequest(`tools[${i}] is missing its function name`, 'tools');
    const description = typeof fn.description === 'string' ? fn.description : '';
    const parameters = isRecord(fn.parameters) ? fn.parameters : { type: 'object', properties: {} };
    out.push({ name, line: JSON.stringify({ type: 'function', function: { name, description, parameters } }) });
  }
  return out;
}

/** Resolve tool_choice (or legacy function_call) to the tool subset to send. */
function selectTools(defs: ClientToolDef[], choice: unknown, present: boolean): string | undefined {
  if (!defs.length || choice === 'none') return undefined;
  if (choice === undefined || choice === 'auto' || choice === 'required' || choice === true) {
    return defs.map((d) => d.line).join('\n');
  }
  let name: string | null = null;
  if (typeof choice === 'string') name = choice;
  else if (isRecord(choice)) {
    const fn = isRecord(choice.function) ? choice.function : choice;
    if (typeof fn.name === 'string') name = fn.name;
  }
  if (!name) throw badRequest(`unsupported tool_choice shape`, 'tool_choice');
  const hit = defs.find((d) => d.name === name);
  if (!hit) throw badRequest(`tool_choice names unknown tool '${name}'`, 'tool_choice');
  void present;
  return hit.line;
}

function translateMaxTokens(body: Record<string, unknown>): number | undefined {
  // max_completion_tokens is the newer spelling and wins when both appear.
  const raw = body.max_completion_tokens !== undefined ? body.max_completion_tokens : body.max_tokens;
  if (raw === undefined) return undefined;
  const param = body.max_completion_tokens !== undefined ? 'max_completion_tokens' : 'max_tokens';
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) {
    throw badRequest(`'${param}' must be a positive number`, param);
  }
  return Math.floor(raw);
}

/**
 * Translate a parsed OpenAI chat-completion body into an engine-ready
 * request. Throws ProviderHttpError(400) for anything this plain,
 * non-tool slice cannot honor — never a silent drop. Model *existence*
 * (404) is checked by the bridge against downloaded models at run time.
 */
export function translateChatRequest(body: Record<string, unknown>): NormalizedChatRequest {
  // Client tools are rendered into the model template by the engine and any
  // emitted calls come back as OpenAI tool_calls — LocalMaxxer's own agent
  // tool execution is never involved. Legacy `functions`/`function_call`
  // are accepted as aliases for `tools`/`tool_choice`.
  const toolDefs = translateTools(body.tools ?? body.functions);
  const choiceRaw = body.tool_choice ?? body.function_call;
  const clientTools = selectTools(toolDefs, choiceRaw, choiceRaw !== undefined);
  if (body.n !== undefined && body.n !== 1) {
    throw badRequest(`only 'n' = 1 is supported`, 'n');
  }
  const model = body.model;
  if (typeof model !== 'string' || !model.trim()) {
    throw badRequest(`'model' is required: pass a downloaded model id`, 'model');
  }
  const rawMessages = body.messages;
  if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
    throw badRequest(`'messages' is required and must be a non-empty array`, 'messages');
  }
  const messages = rawMessages.map((m, i) => translateMessage(m, i));
  const maxTokens = translateMaxTokens(body);
  return {
    model: model.trim(),
    messages,
    ...(maxTokens !== undefined ? { maxTokens } : {}),
    ...(clientTools ? { clientTools } : {}),
  };
}

const finiteNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined;

interface PendingGeneration {
  id: string;
  model: string;
  variant?: string;
  acc: GenerationAccumulator;
  hooks: GenerationHooks;
  resolve: (result: GenerationResult) => void;
  reject: (err: unknown) => void;
}

/** Tool-call markup openers, per engine template family. */
const TOOL_MARKERS = ['<tool_call', '<|tool_call_start|>', '<｜DSML｜', '<function='];

/** Content up to the first tool-call marker (markup itself is reported as
 *  structured calls, never shown as text). */
function contentBeforeToolMarkup(text: string): string {
  let cut = text.length;
  for (const m of TOOL_MARKERS) {
    const i = text.indexOf(m);
    if (i >= 0 && i < cut) cut = i;
  }
  return text.slice(0, cut);
}

function buildResult(pending: PendingGeneration, doneMsg: Record<string, unknown>): GenerationResult {
  const stats = isRecord(doneMsg.stats) ? doneMsg.stats : undefined;
  let usage: GenerationUsage | undefined;
  if (stats) {
    const promptTokens = finiteNum(stats.prompt_tokens) ?? 0;
    const completionTokens = finiteNum(stats.tokens) ?? finiteNum(stats.completion_tokens) ?? 0;
    const totalTokens = finiteNum(stats.total_tokens) ?? promptTokens + completionTokens;
    usage = { promptTokens, completionTokens, totalTokens };
  }
  // Tool calls the engine collected during plain (client-tools) generation.
  const rawCalls = Array.isArray(doneMsg.calls) ? doneMsg.calls : [];
  const toolCalls: ProviderToolCall[] = [];
  for (const c of rawCalls) {
    if (!isRecord(c) || typeof c.name !== 'string' || !c.name) continue;
    const args = isRecord(c.args) ? c.args : {};
    const argsObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) argsObj[k] = v;
    toolCalls.push({ id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`, name: c.name, arguments: JSON.stringify(argsObj) });
  }
  const hasCalls = toolCalls.length > 0;
  // Engine `context_full` means generation stopped at max_tokens.
  const finishReason: GenerationResult['finishReason'] = hasCalls
    ? 'tool_calls'
    : doneMsg.cancelled === true
      ? 'stop'
      : stats?.context_full === true
        ? 'length'
        : 'stop';
  return {
    model: pending.model,
    ...(pending.variant ? { variant: pending.variant } : {}),
    content: hasCalls ? contentBeforeToolMarkup(pending.acc.content) : pending.acc.content,
    ...(pending.acc.reasoning ? { reasoningContent: pending.acc.reasoning } : {}),
    ...(hasCalls ? { toolCalls } : {}),
    finishReason,
    ...(usage ? { usage } : {}),
  };
}

/**
 * Serialized bridge to the engine's `generate` IPC. One generation runs at
 * a time (the engine holds a single loaded model); later calls queue.
 */
export class EngineChatBridge {
  private pending: PendingGeneration | null = null;
  private tail: Promise<void> = Promise.resolve();

  constructor(private readonly deps: EngineBridgeDeps) {}

  generate(request: NormalizedChatRequest, hooks: GenerationHooks = {}): Promise<GenerationResult> {
    const run = this.tail.then(() => this.runOnce(request, hooks));
    // The queue tail always settles fulfilled, so one failed generation
    // never blocks or poisons the requests behind it.
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /**
   * Feed one engine message. Returns true when the message belongs to the
   * in-flight provider generation (tokens/done/error/progress) and must
   * not be forwarded to the renderer UI.
   */
  handleEngineMessage(m: unknown): boolean {
    if (!isRecord(m)) return false;
    const pending = this.pending;
    if (!pending || typeof m.id !== 'string' || m.id !== pending.id) return false;
    const type = typeof m.type === 'string' ? m.type : '';
    if (type === 'tokens') {
      const event: GenerationTokensEvent = {
        text: typeof m.text === 'string' ? m.text : '',
        redo: m.redo === true,
        think: m.think === true,
        ...(finiteNum(m.count) !== undefined ? { count: m.count as number } : {}),
      };
      pending.acc.push(event);
      try {
        pending.hooks.onTokens?.(event);
      } catch {
        // A consumer hook must never break the generation itself.
      }
      return true;
    }
    if (type === 'done') {
      this.pending = null;
      pending.resolve(buildResult(pending, m));
      return true;
    }
    if (type === 'error') {
      this.pending = null;
      const message = typeof m.message === 'string' && m.message ? m.message : 'generation failed';
      pending.reject(new ProviderHttpError(500, 'server_error', 'engine_error', message));
      return true;
    }
    if (type === 'gen_start' || type === 'gen_progress' || type === 'tool_prep') return true;
    // Anything else carrying our id (e.g. model_state from an engine-side
    // model load) still flows to the UI so its loaded-model state stays true.
    return false;
  }

  /**
   * Ask the engine to cancel the in-flight generation (streaming client
   * disconnected). The pending promise still settles through the engine's
   * own done(cancelled)/error for that id, so the HTTP handler unwinds
   * normally. Returns true when a generation was actually cancelled.
   */
  cancelPending(): boolean {
    const pending = this.pending;
    if (!pending) return false;
    try {
      return this.deps.send({ type: 'cancel', id: pending.id });
    } catch {
      return false;
    }
  }

  /** Reject the in-flight generation (engine died / app quitting). */
  failAll(error: Error): void {
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    pending.reject(error);
  }

  private async runOnce(request: NormalizedChatRequest, hooks: GenerationHooks): Promise<GenerationResult> {
    const downloaded = await this.deps.listDownloaded();
    const candidates = downloaded.filter(
      (d) =>
        !!d &&
        d.model === request.model &&
        d.drafter !== true &&
        (typeof d.status !== 'string' || d.status === 'done'),
    );
    if (candidates.length === 0) {
      throw new ProviderHttpError(404, 'invalid_request_error', 'model_not_found', `The model '${request.model}' does not exist`, 'model');
    }
    const variantRaw = candidates[0].variant;
    const variant = typeof variantRaw === 'string' && variantRaw ? variantRaw : undefined;
    const id = this.deps.nextId?.() ?? `provider-${randomUUID()}`;
    const acc = new GenerationAccumulator();
    return new Promise<GenerationResult>((resolve, reject) => {
      // Register pending BEFORE sending: a sender may emit engine replies
      // synchronously (test fakes do; the real engine does not).
      this.pending = { id, model: request.model, variant, acc, hooks, resolve, reject };
      const msg: Record<string, unknown> = {
        type: 'generate',
        id,
        model: request.model,
        ...(variant ? { variant } : {}),
        messages: request.messages,
        // Plain generation only. Deliberately NO `agent` field: its mere
        // presence is what turns the engine's tool execution on.
        plain: true,
        ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
        ...((this.deps.context?.()) !== undefined ? { context: this.deps.context?.() } : {}),
        ...(request.clientTools ? { client_tools: request.clientTools } : {}),
      };
      let sent = false;
      try {
        sent = this.deps.send(msg);
      } catch {
        sent = false;
      }
      if (!sent) {
        if (this.pending?.id === id) this.pending = null;
        reject(new ProviderHttpError(503, 'server_error', 'engine_not_running', 'The engine is not running.'));
      }
      // No timer: slow generation settles on done/error, or on failAll()
      // when the engine actually dies.
    });
  }
}
