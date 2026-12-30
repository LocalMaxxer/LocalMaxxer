import { createServer, IncomingMessage, Server, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { ProviderHttpError, translateChatRequest } from './providerGenerate';
import type { GenerationHooks, GenerationResult, GenerationTokensEvent, NormalizedChatRequest } from './providerGenerate';

/*
 * OpenAI-compatible provider server.
 *
 * Routes: GET /health, GET /v1/models, POST /v1/chat/completions
 * (non-streaming JSON, plus SSE when the request sets stream=true).
 * Node built-in http only; no dependencies, no persistence.
 *
 * Injected dependencies:
 * - listModels: downloaded model ids (or Download-like states) for /v1/models
 * - generate:   normalized chat request -> structured generation result
 *               (see providerGenerate.ts; streaming passes hooks.onTokens
 *               through this same seam)
 * - authorize:  hashed-key auth checker for /v1/* (absent = allow)
 * - settings:   bind host/port defaults (absent = explicit start args/defaults)
 */

export const DEFAULT_PROVIDER_HOST = '127.0.0.1';
/** 11434 is the familiar local OpenAI-compatible port (Ollama convention);
 *  explicit start args or injected settings override it. */
export const DEFAULT_PROVIDER_PORT = 11434;

export interface ProviderSettings {
  host?: string;
  port?: number;
}

/** A downloaded model as the client sees it: a bare engine model id string,
 *  or a Download-like state ({ model, status, drafter }). The second form
 *  lets callers hand over download states directly; only 'done', non-drafter
 *  entries are listed — nothing is invented here. */
export type ProviderModelInput =
  | string
  | { id?: unknown; model?: unknown; status?: unknown; drafter?: unknown };

export interface ProviderServerDeps {
  listModels?: () => ProviderModelInput[] | Promise<ProviderModelInput[]>;
  /** Engine generate seam. Receives the validated, normalized chat request
   *  (OpenAI messages already translated to engine messages) and returns a
   *  structured result; this server formats the OpenAI response. Errors
   *  thrown as ProviderHttpError map onto their OpenAI-style status/code.
   *  Streaming requests pass hooks.onTokens through this same seam. */
  generate?: (request: NormalizedChatRequest, hooks?: GenerationHooks) => Promise<GenerationResult>;
  /** Cancel the in-flight provider generation (streaming client disconnect).
   *  Optional; the pending request still settles via the engine's own
   *  done/error for that generation id. */
  cancelGeneration?: () => void;
  /** Auth seam (later slice: hashed keys). Return false to reject with 401.
   *  Checked on /v1/* only; /health stays public. */
  authorize?: (authorization: string | null, req: IncomingMessage) => boolean | Promise<boolean>;
  /** Settings seam (later slice: Settings-driven bind/port). */
  settings?: () => ProviderSettings;
}

export interface ProviderBind {
  host: string;
  port: number;
}

const MAX_BODY_BYTES = 4 * 1024 * 1024;

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(payload));
}

function sendError(res: ServerResponse, status: number, message: string, type: string, code: string | null, param: string | null = null): void {
  sendJson(res, status, { error: { message, type, param, code } });
}

function sendProviderError(res: ServerResponse, e: ProviderHttpError): void {
  sendError(res, e.status, e.message, e.errorType, e.code, e.param);
}

/** Format a structured generation result as an OpenAI chat.completion. */
function chatCompletionPayload(result: GenerationResult): Record<string, unknown> {
  return {
    id: `chatcmpl-${randomUUID()}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: result.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: result.toolCalls?.length ? null : result.content,
          ...(result.reasoningContent ? { reasoning_content: result.reasoningContent } : {}),
          ...(result.toolCalls?.length
            ? {
                tool_calls: result.toolCalls.map((c) => ({
                  id: c.id,
                  type: 'function',
                  function: { name: c.name, arguments: c.arguments },
                })),
              }
            : {}),
        },
        finish_reason: result.finishReason,
      },
    ],
    ...(result.usage
      ? {
          usage: {
            prompt_tokens: result.usage.promptTokens,
            completion_tokens: result.usage.completionTokens,
            total_tokens: result.usage.totalTokens,
          },
        }
      : {}),
  };
}

/**
 * Token-event -> delta-content conversion for the SSE path.
 * Think-channel events never become content deltas. Incremental events
 * append. A redo event carries a full snapshot of the content channel
 * replacing everything accumulated so far (the engine rewrites its last
 * part); SSE deltas are append-only, so the delta is the snapshot suffix
 * after the longest common prefix with what was already streamed. When a
 * rewrite changes already-streamed text mid-stream the append-only client
 * view can diverge from the final text — unavoidable in this protocol;
 * the non-streaming result always carries the exact snapshot.
 */
const TOOL_MARKERS = ['<tool_call', '<|tool_call_start|>', '<｜DSML｜', '<function='];

/** End of the safely-streamable prefix: before the first tool-call marker,
 *  and before any trailing partial marker (it may complete next event). */
function toolSafeEnd(text: string): number {
  let end = text.length;
  for (const m of TOOL_MARKERS) {
    const i = text.indexOf(m);
    if (i >= 0 && i < end) end = i;
    const from = Math.max(0, text.length - m.length + 1);
    for (let i = from; i < text.length; i++) {
      if (m.startsWith(text.slice(i))) {
        if (i < end) end = i;
        break;
      }
    }
  }
  return end;
}

export class StreamDeltaTracker {
  private accumulated = '';
  /** toolMode: tool markup is held back (parsed calls arrive at the end
   *  via the result), only pre-marker text streams as content deltas. */
  private emitted = 0;

  constructor(private readonly toolMode = false) {}

  push(event: GenerationTokensEvent): string | null {
    if (event.think) return null;
    if (!event.redo) {
      this.accumulated += event.text;
      if (!this.toolMode) return event.text ? event.text : null;
    } else {
      const snap = event.text;
      if (!this.toolMode) {
        let i = 0;
        const limit = Math.min(this.accumulated.length, snap.length);
        while (i < limit && this.accumulated[i] === snap[i]) i += 1;
        this.accumulated = snap;
        const delta = snap.slice(i);
        return delta ? delta : null;
      }
      this.accumulated = snap;
    }
    // toolMode: emit only the safe prefix not yet emitted.
    const safe = toolSafeEnd(this.accumulated);
    if (safe <= this.emitted) {
      this.emitted = Math.min(this.emitted, safe);
      return null;
    }
    const delta = this.accumulated.slice(this.emitted, safe);
    this.emitted = safe;
    return delta ? delta : null;
  }

  /** End-of-generation flush for toolMode without calls: emit any remaining
   *  pre-marker text that was held back. */
  finish(): string | null {
    if (!this.toolMode) return null;
    const safe = toolSafeEnd(this.accumulated);
    if (safe <= this.emitted) return null;
    const delta = this.accumulated.slice(this.emitted, safe);
    this.emitted = safe;
    return delta ? delta : null;
  }
}

/** One OpenAI `chat.completion.chunk` payload (content or final). */
function chatCompletionChunk(options: {
  id: string;
  created: number;
  model: string;
  delta: Record<string, unknown>;
  finishReason: GenerationResult['finishReason'] | null;
  usage?: GenerationResult['usage'];
}): Record<string, unknown> {
  return {
    id: options.id,
    object: 'chat.completion.chunk',
    created: options.created,
    model: options.model,
    choices: [
      {
        index: 0,
        delta: options.delta,
        finish_reason: options.finishReason,
      },
    ],
    ...(options.usage
      ? {
          usage: {
            prompt_tokens: options.usage.promptTokens,
            completion_tokens: options.usage.completionTokens,
            total_tokens: options.usage.totalTokens,
          },
        }
      : {}),
  };
}

/** Normalize injected model inputs to client-facing engine model ids:
 *  download states keep only status 'done' and non-drafter rows, ids come
 *  from `model` (the engine id) or `id`, empties drop, order-preserving dedupe. */
export function normalizeModelIds(inputs: ProviderModelInput[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of inputs) {
    let id = '';
    if (typeof item === 'string') {
      id = item;
    } else if (item && typeof item === 'object') {
      if (typeof item.status === 'string' && item.status !== 'done') continue;
      if (item.drafter === true) continue;
      if (typeof item.model === 'string' && item.model) id = item.model;
      else if (typeof item.id === 'string') id = item.id;
    }
    id = id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    total += buf.length;
    if (total > MAX_BODY_BYTES) throw new Error('request body too large');
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('request body must be a JSON object');
  return parsed as Record<string, unknown>;
}

export class ProviderServer {
  private server: Server | null = null;
  private bound: ProviderBind | null = null;

  constructor(private readonly deps: ProviderServerDeps = {}) {}

  get running(): boolean {
    return this.server !== null;
  }

  /** Actual bound address (the real port when started with port 0). */
  get address(): ProviderBind | null {
    return this.bound ? { ...this.bound } : null;
  }

  /**
   * Start listening. Host/port are explicit params:
   * start(host, port), start({ host, port }), or start() for injected
   * settings / defaults (127.0.0.1:11434).
   */
  async start(host?: string, port?: number): Promise<ProviderBind>;
  async start(options?: ProviderSettings, port?: number): Promise<ProviderBind>;
  async start(hostOrOptions?: string | ProviderSettings, portArg?: number): Promise<ProviderBind> {
    if (this.server) throw new Error('provider server is already running');
    const injected = this.deps.settings?.() ?? {};
    let host: string | undefined;
    let port: number | undefined;
    if (typeof hostOrOptions === 'string') host = hostOrOptions;
    else if (hostOrOptions) {
      host = hostOrOptions.host;
      port = hostOrOptions.port;
    }
    if (portArg !== undefined) port = portArg;
    host ??= injected.host ?? DEFAULT_PROVIDER_HOST;
    port ??= injected.port ?? DEFAULT_PROVIDER_PORT;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError(`invalid provider port: ${port}`);

    const server = createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) sendError(res, 500, 'internal error', 'server_error', null);
        else res.end();
      });
    });
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port as number, host);
    }).catch((err: unknown) => {
      server.close(() => undefined);
      throw err;
    });
    const actual = server.address() as AddressInfo;
    this.server = server;
    this.bound = { host: actual.address, port: actual.port };
    return { ...this.bound };
  }

  async stop(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = null;
    this.bound = null;
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /**
   * SSE streaming path for POST /v1/chat/completions with stream=true.
   * Forwards each non-think tokens event as a content delta via the
   * generate(request, hooks) seam, then a final chunk carrying
   * finish_reason (and usage only when present), then `data: [DONE]`.
   * Headers are deferred until the first frame so a generation that fails
   * before any token can still return its JSON error + status; once frames
   * have started, a late failure can only end the stream.
   */
  private async streamChatCompletion(res: ServerResponse, request: NormalizedChatRequest): Promise<void> {
    const generate = this.deps.generate;
    if (!generate) {
      sendError(res, 501, 'chat completions are not available yet', 'not_implemented', 'not_implemented');
      return;
    }
    const id = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    let streamStarted = false;
    const writeFrame = (line: string): void => {
      if (!streamStarted) {
        streamStarted = true;
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache',
        });
      }
      res.write(line);
    };
    const writeChunk = (payload: Record<string, unknown>): void => {
      writeFrame(`data: ${JSON.stringify(payload)}\n\n`);
    };

    const tracker = new StreamDeltaTracker(!!request.clientTools);
    let clientGone = false;
    let finished = false;
    res.on('close', () => {
      if (finished) return;
      clientGone = true;
      this.deps.cancelGeneration?.();
    });
    let result: GenerationResult;
    try {
      result = await generate(request, {
        onTokens: (event) => {
          if (clientGone) return;
          const content = tracker.push(event);
          if (content === null) return;
          writeChunk(
            chatCompletionChunk({
              id,
              created,
              model: request.model,
              delta: { content },
              finishReason: null,
            }),
          );
        },
      });
    } catch (e) {
      if (!streamStarted) {
        if (e instanceof ProviderHttpError) return sendProviderError(res, e);
        return sendError(res, 500, 'generation failed', 'server_error', null);
      }
      res.end();
      return;
    }

    if (!clientGone) {
      if (result.toolCalls?.length) {
        // Held-back markup arrives now as one structured tool_calls delta
        // (all calls in a single chunk; clients accumulate by index).
        writeChunk(
          chatCompletionChunk({
            id,
            created,
            model: result.model,
            delta: {
              tool_calls: result.toolCalls.map((c, index) => ({
                index,
                id: c.id,
                type: 'function',
                function: { name: c.name, arguments: c.arguments },
              })),
            },
            finishReason: null,
          }),
        );
      } else {
        const tail = tracker.finish();
        if (tail) {
          writeChunk(
            chatCompletionChunk({
              id,
              created,
              model: result.model,
              delta: { content: tail },
              finishReason: null,
            }),
          );
        }
      }
    }
    writeChunk(
      chatCompletionChunk({
        id,
        created,
        model: result.model,
        delta: {},
        finishReason: result.finishReason,
        ...(result.usage ? { usage: result.usage } : {}),
      }),
    );
    writeFrame('data: [DONE]\n\n');
    finished = true;
    res.end();
  }

  private async authorized(req: IncomingMessage): Promise<boolean> {
    if (!this.deps.authorize) return true;
    const header = req.headers.authorization;
    return this.deps.authorize(typeof header === 'string' ? header : null, req);
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? 'GET';
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    } catch {
      pathname = req.url ?? '/';
    }
    if (pathname.length > 1 && pathname.endsWith('/')) pathname = pathname.slice(0, -1);

    if (pathname === '/health') {
      if (method !== 'GET') return sendError(res, 405, 'method not allowed', 'invalid_request_error', null);
      return sendJson(res, 200, { status: 'ok' });
    }

    if (pathname === '/v1/models' || pathname === '/v1/chat/completions') {
      if (!(await this.authorized(req))) {
        return sendError(res, 401, 'Unauthorized', 'invalid_request_error', 'invalid_api_key');
      }
    }

    if (pathname === '/v1/models') {
      if (method !== 'GET') return sendError(res, 405, 'method not allowed', 'invalid_request_error', null);
      let ids: string[];
      try {
        ids = normalizeModelIds((await this.deps.listModels?.()) ?? []);
      } catch {
        return sendError(res, 500, 'could not list models', 'server_error', null);
      }
      return sendJson(res, 200, {
        object: 'list',
        data: ids.map((id) => ({ id, object: 'model', created: 0, owned_by: 'localmaxxer' })),
      });
    }

    if (pathname === '/v1/chat/completions') {
      if (method !== 'POST') return sendError(res, 405, 'method not allowed', 'invalid_request_error', null);
      if (!this.deps.generate) {
        return sendError(res, 501, 'chat completions are not available yet', 'not_implemented', 'not_implemented');
      }
      let body: Record<string, unknown>;
      try {
        body = await readJsonBody(req);
      } catch (e) {
        const message = e instanceof Error && e.message === 'request body too large' ? e.message : 'invalid JSON body';
        return sendError(res, 400, message, 'invalid_request_error', null);
      }
      const stream = body.stream === true;
      let request: NormalizedChatRequest;
      try {
        request = translateChatRequest(body);
      } catch (e) {
        if (e instanceof ProviderHttpError) return sendProviderError(res, e);
        return sendError(res, 400, 'invalid request', 'invalid_request_error', null);
      }
      if (stream) return this.streamChatCompletion(res, request);
      try {
        return sendJson(res, 200, chatCompletionPayload(await this.deps.generate(request)));
      } catch (e) {
        if (e instanceof ProviderHttpError) return sendProviderError(res, e);
        return sendError(res, 500, 'generation failed', 'server_error', null);
      }
    }

    return sendError(res, 404, 'not found', 'invalid_request_error', null);
  }
}

export function createProviderServer(deps?: ProviderServerDeps): ProviderServer {
  return new ProviderServer(deps);
}
