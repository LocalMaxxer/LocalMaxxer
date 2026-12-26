import { randomUUID, timingSafeEqual } from 'node:crypto';
import * as http from 'node:http';

export interface ServerConfig {
  enabled: boolean;
  lan: boolean;
  port: number;
  token: string;
}

type Message = Record<string, unknown>;
type Model = { model: string; variant: string };
const MAX_BODY = 2 * 1024 * 1024;
const validText = (s: unknown): s is string => typeof s === 'string' && !/[\uD800-\uDFFF]/u.test(s);

function json(res: http.ServerResponse, code: number, body: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

function fail(res: http.ServerResponse, code: number, message: string): void {
  const type = code === 401 ? 'authentication_error' : code === 429 ? 'rate_limit_error' : code >= 500 ? 'server_error' : 'invalid_request_error';
  const body = { error: { message, type, param: null, code: null } };
  if (res.headersSent) res.end(`data: ${JSON.stringify(body)}\n\ndata: [DONE]\n\n`);
  else json(res, code, body);
}

async function readChat(req: http.IncomingMessage, res: http.ServerResponse) {
  if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') return fail(res, 415, 'Expected application/json.');
  let bytes = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > MAX_BODY) {
      req.resume();
      return fail(res, 413, 'Request too large.');
    }
    parts.push(chunk);
  }
  let body: Message;
  try {
    body = JSON.parse(Buffer.concat(parts).toString('utf8'));
  } catch {
    return fail(res, 400, 'Invalid JSON.');
  }
  if (typeof body?.model !== 'string' || !body.model) return fail(res, 400, 'Expected a model ID.');
  if (!Array.isArray(body.messages) || !body.messages.length) return fail(res, 400, 'Expected a non-empty messages array.');
  const messages = [];
  for (const m of body.messages) {
    const parts = m?.content;
    const content = Array.isArray(parts) && parts.every((p) => p?.type === 'text' && typeof p.text === 'string') ? parts.map((p) => p.text).join('') : parts;
    if (!['system', 'user', 'assistant'].includes(m?.role) || !validText(content)) return fail(res, 400, 'Use system, user or assistant messages with text content.');
    messages.push({ role: m.role, content });
  }
  const { model, temperature, top_p, stream = false } = body;
  const includeUsage = (body.stream_options as Message | undefined)?.include_usage === true;
  const max_tokens = body.max_tokens ?? body.max_completion_tokens;
  const stop = typeof body.stop === 'string' ? [body.stop] : body.stop ?? [];
  if (typeof stream !== 'boolean') return fail(res, 400, 'stream must be a boolean.');
  if (temperature != null && (typeof temperature !== 'number' || temperature < 0 || temperature > 2)) return fail(res, 400, 'temperature must be between 0 and 2.');
  if (top_p != null && (typeof top_p !== 'number' || top_p < 0 || top_p > 1)) return fail(res, 400, 'top_p must be between 0 and 1.');
  if (max_tokens != null && (typeof max_tokens !== 'number' || !Number.isSafeInteger(max_tokens) || max_tokens < 1 || max_tokens > 1 << 20)) return fail(res, 400, 'Invalid max_tokens.');
  if (!Array.isArray(stop) || stop.length > 4 || stop.some((s) => !validText(s) || !s.length || s.length > 256)) return fail(res, 400, 'Use up to four stop strings of 1 to 256 characters.');
  return { model, messages, temperature, top_p, max_tokens, stream, includeUsage, stop: stop as string[] };
}

export class ApiServer {
  private server: http.Server | null = null;
  private active: { id: string; receive: (m: Message) => void } | null = null;

  constructor(private list: () => Promise<Model[]>, private send: (msg: Message) => boolean, private available: () => boolean) {}

  get busy(): boolean {
    return !!this.active;
  }

  async configure(cfg: ServerConfig): Promise<void> {
    this.stop();
    const { enabled, port, lan, token } = cfg;
    if (enabled !== true) return;
    if (typeof lan !== 'boolean') throw new Error('Choose whether to allow other devices.');
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Choose a port from 1 to 65535.');
    if (lan && !token) throw new Error('Set an API key to allow other devices.');
    if (typeof token !== 'string' || !/^[!-~]{0,512}$/.test(token)) throw new Error('Use up to 512 ASCII characters without spaces for the API key.');
    const key = Buffer.from(`Bearer ${token}`);
    const server = http.createServer({ requestTimeout: 30_000, headersTimeout: 10_000 }, (req, res) => {
      const host = req.headers.host;
      if (!host || (!lan && !/^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(host)) || (req.headers.origin && req.headers.origin !== `http://${host}`)) return fail(res, 403, 'Forbidden.');
      if (token) {
        const auth = Buffer.from(req.headers.authorization ?? '');
        if (auth.length !== key.length || !timingSafeEqual(auth, key)) return fail(res, 401, 'Invalid API key.');
      }
      void this.request(req, res, server).catch(() => {
        if (!res.destroyed && !res.writableEnded) fail(res, 500, 'Could not process the request.');
      });
    });
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      server.once('close', resolve);
      server.once('error', (err) => {
        if (this.server === server) this.stop();
        reject(err);
      });
      server.listen(port, lan ? '0.0.0.0' : '127.0.0.1', resolve);
    });
  }

  stop(): void {
    this.server?.close();
    this.server?.closeAllConnections();
    this.server = null;
    if (this.active) {
      const { id } = this.active;
      this.active = null;
      this.send({ type: 'cancel', id });
    }
  }

  engineStopped(): void {
    if (this.active) this.message({ type: 'error', id: this.active.id, message: 'The engine stopped.' });
  }

  message(m: Message): boolean {
    if (typeof m.id !== 'string' || !m.id.startsWith('chatcmpl-')) return false;
    const active = this.active;
    if (active && m.id === active.id) {
      if (m.type === 'done' || m.type === 'error') this.active = null;
      active.receive(m);
    }
    return true;
  }

  private async request(req: http.IncomingMessage, res: http.ServerResponse, server: http.Server): Promise<void> {
    const url = req.url?.split('?')[0];
    if (req.method === 'GET' && url === '/health') return json(res, 200, { status: 'ok' });
    if (req.method === 'GET' && url === '/v1/models') {
      const ids = new Set((await this.list()).map((v) => v.model));
      return json(res, 200, { object: 'list', data: Array.from(ids, (id) => ({ id, object: 'model', created: 0, owned_by: 'localmaxxer' })) });
    }
    if (req.method !== 'POST' || url !== '/v1/chat/completions') return fail(res, 404, 'Unknown endpoint.');
    const chat = await readChat(req, res);
    if (!chat) return;
    const { model, messages, temperature, top_p, max_tokens, stream, includeUsage, stop } = chat;
    const models = await this.list();
    if (res.destroyed || this.server !== server) return;
    const choice = models.find((v) => v.model === model);
    if (!choice) return fail(res, 404, `Unknown model. Installed models: ${[...new Set(models.map((v) => v.model))].join(', ') || 'none'}.`);
    if (this.active || !this.available()) return fail(res, 429, 'The engine is busy. Try again in a moment.');
    const id = `chatcmpl-${randomUUID()}`;
    const base = { id, model, created: Math.floor(Date.now() / 1000) };
    let pending = '';
    let content = '';
    let stopped = false;
    let prompt_tokens = 0;
    let completion_tokens = 0;
    const cancel = () => {
      if (!this.send({ type: 'cancel', id })) this.engineStopped();
    };
    const chunk = (delta: Message, finish_reason: string | null = null, usage?: Message) => {
      const body = { ...base, object: 'chat.completion.chunk', choices: usage ? [] : [{ index: 0, delta, finish_reason }], usage };
      res.write(`data: ${JSON.stringify(body)}\n\n`);
    };
    const write = (text: string) => {
      if (!stream) {
        content += text;
        return;
      }
      if (!res.headersSent) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
        chunk({ role: 'assistant', content: '' });
      }
      if (text) chunk({ content: text });
    };
    const receive = (m: Message) => {
      if (res.destroyed || res.writableEnded) return;
      if (m.type === 'error' && !stopped) return fail(res, 500, String(m.message ?? 'Generation failed.'));
      if (m.type === 'gen_start') {
        prompt_tokens = Number(m.prompt_tokens ?? 0);
        write('');
      }
      if (m.type === 'tokens' && !m.think && !stopped && typeof m.text === 'string') {
        completion_tokens += Number(m.count ?? 0);
        pending += m.text;
        let end = pending.length;
        for (const s of stop) {
          const at = pending.indexOf(s);
          if (at >= 0) end = Math.min(end, at);
        }
        if (end < pending.length) {
          stopped = true;
          write(pending.slice(0, end));
          pending = '';
          cancel();
          return;
        }
        for (const s of stop) {
          for (let i = Math.min(s.length - 1, pending.length); i > 0; i--) {
            if (pending.endsWith(s.slice(0, i))) {
              end = Math.min(end, pending.length - i);
              break;
            }
          }
        }
        write(pending.slice(0, end));
        pending = pending.slice(end);
      }
      if (m.type !== 'done' && m.type !== 'error') return;
      if (m.cancelled && !stopped) return fail(res, 503, 'Generation cancelled.');
      write(pending);
      const stats = m.stats as Message | undefined;
      prompt_tokens = Number(stats?.prompt_tokens ?? prompt_tokens);
      completion_tokens = Number(stats?.tokens ?? completion_tokens);
      const usage = { prompt_tokens, completion_tokens, total_tokens: prompt_tokens + completion_tokens };
      const limit = m.finish_reason ? m.finish_reason === 'length' : stats?.context_full || (max_tokens && completion_tokens >= max_tokens);
      const finish_reason = !stopped && limit ? 'length' : 'stop';
      if (stream) {
        chunk({}, finish_reason);
        if (includeUsage) chunk({}, null, usage);
        res.end('data: [DONE]\n\n');
      } else {
        json(res, 200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason }], usage });
      }
    };
    this.active = { id, receive };
    res.once('close', () => {
      if (this.active?.id === id && !stopped) cancel();
    });
    if (!this.send({ type: 'generate', id, model, variant: choice.variant, messages, temperature, top_p, max_tokens, stop: stop.length ? stop : undefined, api: true, plain: true, effort: 'off' })) {
      this.active = null;
      fail(res, 503, 'The engine is not running.');
    }
  }
}
