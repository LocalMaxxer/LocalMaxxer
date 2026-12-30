import { randomUUID } from 'node:crypto';
import * as http from 'node:http';

export const API_PORT = 8317;
const HOST = '127.0.0.1';
const MAX_BODY = 12 * 1024 * 1024;
const MAX_WAITING = 32;
const PING_MS = 10_000;

type Obj = Record<string, unknown>;

export interface Serving {
  model: string;
  variant?: string;
  context?: number;
}

export interface DownloadedModel {
  model: string;
  variant?: string;
}

export interface ApiServerDeps {
  /** Key verifier (apiKeys.ts). When present, every /v1 request needs a valid Bearer key. */
  keys?: { verify(presented: string | null): unknown };
  /** Downloaded models for /v1/models and per-request model selection. */
  listModels?: () => Promise<DownloadedModel[]> | DownloadedModel[];
  /** Context-length setting (tokens); undefined keeps the serving model's context. */
  context?: () => number | undefined;
  /** True when bound to all interfaces: Host/Origin localhost checks are replaced by key auth. */
  lanBind?: () => boolean;
}

export interface DownloadedModel {
  model: string;
  variant?: string;
}

export interface ApiServerDeps {
  /** Key verifier (ApiKeyStore.verify). When set, /v1 requires a valid key. */
  keys?: { verify(presented: string | null): unknown };
  /** Downloaded models for /v1/models and per-request model selection. */
  listModels?: () => Promise<DownloadedModel[]> | DownloadedModel[];
  /** Context-length setting (tokens); undefined = engine default. */
  context?: () => number | undefined;
  /** True when bound to all interfaces: relaxes Host/Origin checks (keys still required). */
  lanBind?: () => boolean;
}

interface Chat {
  model?: string;
  messages: Obj[];
  tools: Map<string, Obj>;
  toolText: string;
  effort: string;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  stop: string[];
  stream: boolean;
  usage: boolean;
}

class ApiError extends Error {
  constructor(
    public readonly code: number,
    message: string,
    public readonly errCode: string | null = null,
  ) {
    super(message);
  }
}

const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
// The engine stops reading when a frame holds half a surrogate pair, so none may reach it.
const clean = (s: string): string => s.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');

// Chat templates print tool schemas with Python's json.dumps, and models know that spacing best.
export function pyJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(pyJson).join(', ')}]`;
  if (isObj(v)) return `{${Object.entries(v).filter((e) => e[1] !== undefined).map(([k, x]) => `${JSON.stringify(k)}: ${pyJson(x)}`).join(', ')}}`;
  return JSON.stringify(v) ?? 'null';
}

function textOf(content: unknown): string {
  if (content === null || content === undefined) return '';
  if (typeof content === 'string') return clean(content);
  if (!Array.isArray(content)) throw new ApiError(400, 'Message content must be text.');
  return content.map((p) => {
    if (!isObj(p) || typeof p.text !== 'string') throw new ApiError(400, 'Only text content is supported.');
    return clean(p.text);
  }).join('');
}

function callOf(c: unknown): { id: string; name: string; args: Record<string, string> } {
  const f = isObj(c) ? c.function : null;
  if (!isObj(c) || !isObj(f) || typeof f.name !== 'string' || !f.name) throw new ApiError(400, 'Every tool call needs a function name.');
  let given: unknown = f.arguments;
  if (typeof given === 'string') {
    try {
      given = JSON.parse(given);
    } catch {
      given = {};
    }
  }
  const args: Record<string, string> = {};
  if (isObj(given)) for (const [k, v] of Object.entries(given)) args[clean(k)] = clean(typeof v === 'string' ? v : pyJson(v));
  return { id: String(c.id ?? ''), name: clean(f.name), args };
}

// The engine matches tool results to calls by position, while clients send them back in the order they finished.
function inCallOrder(list: { role: string; id: string; msg: Obj }[], order: string[]): Obj[] {
  const at = (id: string) => (order.includes(id) ? order.indexOf(id) : order.length);
  return list.map((x, i) => ({ x, i })).sort((a, b) => at(a.x.id) - at(b.x.id) || a.i - b.i).map(({ x }) => x.msg);
}

function messagesOf(list: unknown): Obj[] {
  if (!Array.isArray(list) || !list.length) throw new ApiError(400, 'messages must be a list with at least one message.');
  const out: Obj[] = [];
  let order: string[] = [];
  let results: { role: string; id: string; msg: Obj }[] = [];
  const flush = () => {
    out.push(...inCallOrder(results, order));
    results = [];
  };
  for (const m of list) {
    if (!isObj(m)) throw new ApiError(400, 'Every message must be an object.');
    const content = textOf(m.content);
    if (m.role === 'tool') {
      results.push({ role: 'tool', id: String(m.tool_call_id ?? ''), msg: { role: 'tool', content } });
      continue;
    }
    flush();
    if (m.role === 'system' || m.role === 'developer') out.push({ role: 'system', content });
    else if (m.role === 'user') out.push({ role: 'user', content });
    else if (m.role === 'assistant') {
      const calls = Array.isArray(m.tool_calls) ? m.tool_calls.map(callOf) : [];
      order = calls.map((c) => c.id);
      const reasoning = typeof m.reasoning_content === 'string' ? clean(m.reasoning_content) : undefined;
      out.push({ role: 'assistant', content, reasoning, tool_calls: calls.length ? calls.map(({ name, args }) => ({ name, args })) : undefined });
    } else throw new ApiError(400, `Unknown message role: ${String(m.role)}.`);
  }
  flush();
  return out;
}

const EFFORTS: Record<string, string> = { none: 'off', minimal: 'off', low: 'low', medium: 'high', high: 'high', xhigh: 'xhigh', max: 'xhigh' };

function numberOf(body: Obj, key: string, least: number, most: number): number | undefined {
  const v = body[key];
  if (v === null || v === undefined) return undefined;
  if (typeof v !== 'number' || !(v >= least && v <= most)) throw new ApiError(400, `${key} must be a number from ${least} to ${most}.`);
  return v;
}

export function readChat(body: unknown): Chat {
  if (!isObj(body)) throw new ApiError(400, 'The body must be a JSON object.');
  if (body.n !== undefined && body.n !== null && body.n !== 1) throw new ApiError(400, 'Only n = 1 is supported.');
  const format = isObj(body.response_format) ? body.response_format.type : undefined;
  if (format !== undefined && format !== 'text') throw new ApiError(400, 'response_format is not supported.');
  const choice = body.tool_choice ?? 'auto';
  // 'required' behaves as 'auto' (the model still chooses if and what to
  // call); a named choice restricts the offered tools to that one function.
  let namedTool: string | null = null;
  if (isObj(choice)) {
    const fn = isObj(choice.function) ? choice.function : choice;
    if (choice.type === 'function' && typeof fn.name === 'string' && fn.name) namedTool = fn.name;
    else throw new ApiError(400, 'tool_choice must be "auto", "none", "required", or a named function.');
  } else if (choice !== 'auto' && choice !== 'none' && choice !== 'required') {
    throw new ApiError(400, 'tool_choice must be "auto", "none", or "required".');
  }

  const tools = new Map<string, Obj>();
  let toolText = '';
  if (choice !== 'none' && Array.isArray(body.tools)) {
    for (const t of body.tools) {
      const f = isObj(t) && t.type === 'function' ? t.function : null;
      if (!isObj(f) || typeof f.name !== 'string' || !f.name) throw new ApiError(400, 'Only tools of type "function" with a name are supported.');
      if (namedTool && f.name !== namedTool) continue;
      const { name, description, parameters } = f;
      const schema = isObj(parameters) ? parameters : { type: 'object', properties: {} };
      tools.set(name, isObj(schema.properties) ? schema.properties : {});
      toolText += `${clean(pyJson({ type: 'function', function: { name, description, parameters: schema } }))}\n`;
    }
    if (namedTool && !tools.has(namedTool)) throw new ApiError(400, `tool_choice names unknown tool '${namedTool}'.`);
  }

  const effort = body.reasoning_effort ?? 'none';
  if (typeof effort !== 'string' || !Object.hasOwn(EFFORTS, effort)) throw new ApiError(400, `reasoning_effort must be one of: ${Object.keys(EFFORTS).join(', ')}.`);
  const stop = (typeof body.stop === 'string' ? [body.stop] : body.stop) ?? [];
  if (!Array.isArray(stop) || stop.some((s) => typeof s !== 'string' || !s)) throw new ApiError(400, 'stop must be a string or a list of strings.');
  if (body.model !== undefined && body.model !== null && (typeof body.model !== 'string' || !body.model)) throw new ApiError(400, 'model must be a string.');
  const max = numberOf(body, 'max_completion_tokens', 1, Number.MAX_SAFE_INTEGER) ?? numberOf(body, 'max_tokens', 1, Number.MAX_SAFE_INTEGER);
  return {
    model: typeof body.model === 'string' && body.model ? body.model : undefined,
    messages: messagesOf(body.messages),
    tools,
    toolText,
    effort: EFFORTS[effort],
    temperature: numberOf(body, 'temperature', 0, 2),
    top_p: numberOf(body, 'top_p', 0, 1),
    max_tokens: max === undefined ? undefined : Math.floor(max),
    stop,
    stream: body.stream === true,
    usage: isObj(body.stream_options) && body.stream_options.include_usage === true,
  };
}

function typesOf(schema: unknown): string[] {
  if (!isObj(schema)) return [];
  const own = Array.isArray(schema.type) ? schema.type : schema.type === undefined ? [] : [schema.type];
  const nested = [schema.anyOf, schema.oneOf].filter(Array.isArray).flat().flatMap(typesOf);
  return [...own.map(String), ...nested];
}

// The model writes every argument as plain text. The tool's schema says which ones were meant as JSON.
export function typedArgs(props: Obj | undefined, args: Obj): Obj {
  const out: Obj = {};
  for (const [k, raw] of Object.entries(args)) {
    const types = typesOf(props?.[k]);
    out[k] = raw;
    if (typeof raw !== 'string' || !types.length) continue;
    const text = raw.trim();
    if (types.includes('string') && !(text === 'null' && types.includes('null'))) continue;
    try {
      out[k] = JSON.parse(/^(True|False|None)$/.test(text) ? { True: 'true', False: 'false', None: 'null' }[text]! : text);
    } catch {
    }
  }
  return out;
}

// Splits off the text that is safe to send: nothing past a stop string, and no tail that may still become one.
export function untilStop(text: string, stop: string[]): { send: string; keep: string; hit: boolean } {
  const at = Math.min(...stop.map((s) => text.indexOf(s)).filter((i) => i >= 0));
  if (at !== Infinity) return { send: text.slice(0, at), keep: '', hit: true };
  let hold = 0;
  for (const s of stop) for (let n = Math.min(s.length - 1, text.length); n > hold; n--) if (text.endsWith(s.slice(0, n))) hold = n;
  return { send: text.slice(0, text.length - hold), keep: text.slice(text.length - hold), hit: false };
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') throw new ApiError(415, 'Send the request as application/json.');
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of req as AsyncIterable<Buffer>) {
    size += part.length;
    if (size > MAX_BODY) throw new ApiError(413, 'The request is too large.');
    parts.push(part);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    throw new ApiError(400, 'The body is not valid JSON.');
  }
}

// Agents shorten the conversation and try again when they get this error.
const tooLong = (message: string): boolean => message.includes('more than the context length');

function errorBody(code: number, message: string, errCode?: string | null): Obj {
  return { error: { message, type: code >= 500 ? 'server_error' : 'invalid_request_error', param: null, code: errCode ?? (tooLong(message) ? 'context_length_exceeded' : null) } };
}

function reply(res: http.ServerResponse, code: number, body: Obj): void {
  if (res.headersSent || res.destroyed) return;
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

// Web pages can reach localhost too. Only this PC's own programs may use the model.
const localName = (host: string | undefined): boolean => /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host ?? '');
const localOrigin = (origin: string | undefined): boolean => origin === undefined || (/^https?:\/\//i.test(origin) && localName(origin.replace(/^https?:\/\//i, '')));

export class ApiServer {
  private server: http.Server | null = null;
  private running: { id: string; take: (m: Obj) => void } | null = null;
  private last: Promise<void> = Promise.resolve();
  private waiting = 0;

  constructor(
    private readonly send: (msg: Obj) => boolean,
    private readonly serving: () => Serving | null,
    private readonly deps: ApiServerDeps = {},
  ) {}

  get on(): boolean {
    return this.server !== null;
  }

  async start(port: number, host: string = HOST): Promise<void> {
    if (this.server) return;
    const server = http.createServer((req, res) => {
      this.handle(req, res).catch((e: unknown) => {
        const code = e instanceof ApiError ? e.code : 500;
        reply(res, code, errorBody(code, e instanceof Error ? e.message : 'Something went wrong.', e instanceof ApiError ? e.errCode : null));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve();
      });
    });
    this.server = server;
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
  }

  // Returns true when the message answers an API request and is not meant for the window.
  engineMessage(m: Obj): boolean {
    if (typeof m.id !== 'string' || !m.id.startsWith('chatcmpl-')) return false;
    if (this.running?.id === m.id) this.running.take(m);
    return true;
  }

  engineStopped(): void {
    this.running?.take({ type: 'error', message: 'The engine stopped.' });
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const lan = this.deps.lanBind?.() === true;
    if (!lan && (!localName(req.headers.host) || !localOrigin(req.headers.origin))) throw new ApiError(403, 'Only programs on this computer can use the API.');
    const url = req.url?.split('?')[0].replace(/\/+$/, '');
    if (req.method === 'GET' && url === '/health') return reply(res, 200, { status: 'ok' });
    if (this.deps.keys) {
      const auth = req.headers.authorization;
      const presented = typeof auth === 'string' && /^Bearer\s+(.+)$/i.test(auth.trim()) ? /^Bearer\s+(.+)$/i.exec(auth.trim())![1] : null;
      if (!presented || !this.deps.keys.verify(presented)) throw new ApiError(401, 'Unauthorized', 'invalid_api_key');
    }
    if (req.method === 'GET' && url === '/v1/models') {
      const now = this.serving();
      if (this.deps.listModels) {
        const downloaded = await this.deps.listModels();
        return reply(res, 200, {
          object: 'list',
          data: downloaded.map((m) => ({ id: m.model, object: 'model', created: 0, owned_by: 'localmaxxer', context_length: now && now.model === m.model ? now.context : undefined })),
        });
      }
      return reply(res, 200, { object: 'list', data: now ? [{ id: now.model, object: 'model', created: 0, owned_by: 'localmaxxer', context_length: now.context }] : [] });
    }
    if (req.method !== 'POST' || url !== '/v1/chat/completions') throw new ApiError(404, `There is no ${req.method} ${url || '/'} here.`);
    const chat = readChat(await readBody(req));
    if (this.waiting >= MAX_WAITING) throw new ApiError(429, 'Too many requests are waiting.');
    this.waiting += 1;
    const turn = this.last.then(() => this.answer(chat, res));
    this.last = turn.catch(() => undefined).then(() => {
      this.waiting -= 1;
    });
    return turn;
  }

  private async answer(chat: Chat, res: http.ServerResponse): Promise<void> {
    if (res.destroyed) return;
    // Model resolution: an explicit requested model must be downloaded
    // (and loads on demand via the engine's generate path); otherwise the
    // last-loaded model serves, as before.
    let now = this.serving();
    if (chat.model && this.deps.listModels) {
      const downloaded = await this.deps.listModels();
      const hit = downloaded.find((m) => m.model === chat.model);
      if (!hit) throw new ApiError(404, `The model '${chat.model}' does not exist`, 'model_not_found');
      now = { model: hit.model, variant: hit.variant, context: this.deps.context?.() ?? now?.context };
    }
    if (!now) throw new ApiError(503, 'No model is loaded. Pick one in LocalMaxxer first.');
    const servingNow: Serving = { ...now, context: this.deps.context?.() ?? now.context };
    now = servingNow;
    const id = `chatcmpl-${randomUUID()}`;
    const base = { id, created: Math.floor(Date.now() / 1000), model: now.model };
    return new Promise<void>((resolve) => {
      let ping: NodeJS.Timeout | undefined;
      let cancelled = false;
      let hit = false;
      let held = '';
      let text = '';
      let thoughts = '';
      const cancel = () => {
        if (cancelled) return;
        cancelled = true;
        if (!this.send({ type: 'cancel', id })) end();
      };
      const end = () => {
        clearInterval(ping);
        res.off('close', cancel);
        this.running = null;
        resolve();
      };
      const event = (data: unknown) => {
        if (!res.destroyed) res.write(`data: ${typeof data === 'string' ? data : JSON.stringify(data)}\n\n`);
      };
      const chunk = (delta: Obj, finish: string | null = null) => event({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: finish }] });
      const open = () => {
        if (!chat.stream || res.headersSent || res.destroyed) return;
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        chunk({ role: 'assistant', content: '' });
        // Reading a long prompt or writing a long tool call sends nothing for a while, and clients give up on a silent stream.
        ping = setInterval(() => {
          if (!res.destroyed) res.write(': still working\n\n');
        }, PING_MS);
      };
      const say = (part: string) => {
        if (!part) return;
        text += part;
        if (chat.stream) chunk({ content: part });
      };
      const fail = (message: string) => {
        const code = tooLong(message) ? 400 : 500;
        if (res.headersSent) {
          event(errorBody(code, message));
          res.end();
        } else reply(res, code, errorBody(code, message));
        end();
      };
      const finish = (m: Obj) => {
        if (!hit) say(held);
        const stats = isObj(m.stats) ? m.stats : {};
        const prompt_tokens = Number(stats.prompt_tokens ?? 0);
        const completion_tokens = Number(stats.tokens ?? 0);
        const usage = { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens, prompt_tokens_details: { cached_tokens: Number(stats.prefilled_tokens ?? 0) } };
        const calls = (hit || !Array.isArray(m.calls) ? [] : m.calls).filter(isObj).map((c) => ({
          id: `call_${randomUUID().replace(/-/g, '')}`,
          type: 'function',
          function: { name: String(c.name), arguments: JSON.stringify(typedArgs(chat.tools.get(String(c.name)), isObj(c.args) ? c.args : {})) },
        }));
        const full = !hit && (stats.context_full === true || (chat.max_tokens !== undefined && completion_tokens >= chat.max_tokens));
        const reason = full ? 'length' : calls.length ? 'tool_calls' : 'stop';
        if (chat.stream) {
          if (calls.length) chunk({ tool_calls: calls.map((c, index) => ({ index, ...c })) });
          chunk({}, reason);
          if (chat.usage) event({ ...base, object: 'chat.completion.chunk', choices: [], usage });
          event('[DONE]');
          res.end();
        } else {
          const message = { role: 'assistant', content: text || (calls.length ? null : ''), reasoning_content: thoughts || undefined, tool_calls: calls.length ? calls : undefined };
          reply(res, 200, { ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: reason }], usage });
        }
        end();
      };
      const take = (m: Obj) => {
        if (m.type === 'gen_start') open();
        else if (m.type === 'tokens' && typeof m.text === 'string' && m.redo !== true && !hit) {
          if (m.think === true) {
            thoughts += m.text;
            if (chat.stream && m.text) chunk({ reasoning_content: m.text });
            return;
          }
          const part = untilStop(held + m.text, chat.stop);
          say(part.send);
          held = part.keep;
          if (part.hit) {
            hit = true;
            cancel();
          }
        } else if (m.type === 'error') fail(String(m.message ?? 'The model could not answer.'));
        else if (m.type === 'done') {
          if (m.cancelled === true && !hit) fail('The answer was stopped.');
          else finish(m);
        }
      };
      this.running = { id, take };
      res.once('close', cancel);
      const { messages, effort, temperature, top_p, max_tokens } = chat;
      if (!this.send({ type: 'generate', id, api: true, messages, tools: chat.toolText || undefined, effort, temperature, top_p, max_tokens, ...now })) fail('The engine is not running.');
    });
  }
}
