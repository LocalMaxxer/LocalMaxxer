import { ChildProcess, execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { setTimeout as wait } from 'node:timers/promises';
import { ToolAgent, ToolCalls, plainHistory, toolHistory } from './llamaTools';

type Msg = Record<string, unknown>;

export type GpuShare = { id: string; share: number };

const llamaEnv = () => Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^LLAMA_/i.test(k)));
const deviceId = (id: unknown): id is string => typeof id === 'string' && /^[a-z][a-z0-9_.-]{0,31}$/i.test(id) && !/^(none|cpu)$/i.test(id);

export function validGpus(list: unknown): list is GpuShare[] {
  if (!Array.isArray(list) || list.length > 16) return false;
  const ids = new Set<string>();
  for (const g of list) {
    if (!deviceId(g?.id) || ids.has(g.id) || !Number.isInteger(g.share) || g.share < 1 || g.share > 100) return false;
    ids.add(g.id);
  }
  return true;
}

export function listGpus(exe: string): Promise<{ id: string; name: string }[]> {
  return new Promise((resolve, reject) => {
    execFile(exe, ['--list-devices'], { env: llamaEnv(), windowsHide: true, timeout: 15000 }, (err, stdout, stderr) => {
      const devices = stdout.split('Available devices:')[1] ?? stderr?.split('Available devices:')[1];
      if (err || devices === undefined) return reject(new Error('Could not list GPUs. Check the llama-server path and build.'));
      const out = new Map<string, string>();
      for (const line of devices.split('\n')) {
        const m = /^([^:]+):\s+(.+)$/.exec(line.trim());
        if (m && deviceId(m[1])) out.set(m[1], m[2]);
      }
      resolve([...out].map(([id, name]) => ({ id, name })));
    });
  });
}

export interface LoopSettings {
  arch: string;
  max: number;
  count: number;
  lastLoop: boolean;
  budget: number;
}

export function loopSettings(model: { arch: string; max: number }, saved?: Partial<LoopSettings>): LoopSettings {
  const { arch, max } = model;
  const dory = arch === 'dory2';
  const count = saved?.count ?? 0;
  const budget = saved?.budget ?? 512;
  return {
    arch, max,
    count: Number.isInteger(count) && count >= 1 && count <= max ? count : dory ? 2 : max,
    lastLoop: dory && saved?.lastLoop === true,
    budget: !dory ? 0 : [0, 512, 1000, 4000].includes(budget) ? budget : 512,
  };
}

function loopArgs(l: LoopSettings): string[] {
  if (l.arch === 'dory2') return [
    '-ngl', '999', '--jinja', '--no-context-shift', '--temp', '1', '--top-p', '0.95', '--top-k', '0', '--min-p', '0', '--repeat-penalty', '1',
    ...(l.budget ? ['--reasoning', 'on', '--reasoning-budget', String(l.budget)] : ['--reasoning', 'off']),
    '--override-kv', `dory2.num_loops=int:${l.count},dory2.recurrent_kv_cache_mode=str:${l.lastLoop ? 'last_loop' : 'per_loop'}`,
  ];
  if (l.count === l.max) return [];
  if (l.arch === 'inkling2_loop') return ['--override-kv', `inkling2_loop.loop.count=int:${l.count}`];
  if (l.arch === 'nanbeige') return ['--override-kv', `nanbeige.num_loops=int:${l.count}`];
  return [];
}

interface Session {
  child?: ChildProcess;
  model: string;
  variant?: string;
  context: number;
  loops?: LoopSettings;
  tools?: boolean;
  key: string;
  url: string;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      server.close(() => resolve(addr.port));
    });
  });
}

export class Llama {
  private session: Session | null = null;
  private agent?: ToolAgent;
  private current: { msg: Msg; cancel: AbortController } | null = null;
  private idle = 0;
  private timer?: NodeJS.Timeout;

  constructor(
    private exe: () => string,
    private file: (model: string, variant?: string) => string | null,
    private emit: (m: Msg) => void,
    private settings?: (file: string, model: string, variant?: string) => Promise<{ loops?: LoopSettings; tools?: boolean }>,
    private gpus?: () => GpuShare[] | undefined,
    private engine?: (msg: Msg) => boolean,
  ) {}

  get active(): boolean {
    return !!this.session;
  }

  get busy(): boolean {
    return !!this.current;
  }

  get loading(): boolean {
    return !!this.session && !this.session.url;
  }

  uses(model: string, variant: string): boolean {
    return this.session?.model === model && this.session.variant === variant;
  }

  engineMessage(m: Msg): boolean {
    // A delegated browser or document action can still be in the pipe after Stop.
    if (typeof m?.call === 'string' && m.call.startsWith('gguf:') && !this.agent?.owns(m)) return true;
    if (this.agent && m?.id === this.agent.id) {
      if (m.type === 'error') {
        this.finish({ type: 'error', message: m.message });
        return true;
      }
      this.agent.message(m);
    }
    return m?.type === 'gguf_ready';
  }

  engineStopped(): void {
    if (this.agent) this.finish({ type: 'error', message: 'The engine stopped while using tools.' });
  }

  send(msg: Msg): boolean {
    const { type, id } = msg;
    if (type === 'config') {
      this.idle = Number(msg.idle_unload_secs) || 0;
      this.resetIdle();
      return true;
    }
    if (type === 'unload') {
      this.stop();
      return true;
    }
    if (type === 'cancel') {
      if (!this.current || id !== this.current.msg.id) return false;
      if (!this.session?.url) this.stop();
      else this.finish({ type: 'done', cancelled: true });
      return true;
    }
    if (type !== 'load' && type !== 'generate') return false;
    const model = String(msg.model);
    const variant = typeof msg.variant === 'string' ? msg.variant : undefined;
    const s = this.session;
    const same = s?.model === model && s.variant === variant;
    const context = Math.min(1 << 20, Math.max(512, Math.floor(Number(msg.context) || (same ? s.context : 8192))));
    try {
      if (this.busy) throw new Error('The model is still answering. Wait for it to finish first.');
      const file = this.file(model, variant);
      if (!file) throw new Error('Download the GGUF model before using it.');
      if (!same || s.context !== context) {
        this.stop();
        const next = { model, variant, context, key: randomBytes(32).toString('hex'), url: '' };
        this.session = next;
        this.emit({ type: 'load_start', model });
        void this.start(next, file).catch((e) => this.fail(next, (e as Error).message));
      }
      if (type === 'generate') this.current = { msg, cancel: new AbortController() };
      if (this.session?.url) this.ready(this.session);
    } catch (e) {
      this.emit({ type: 'error', id, message: (e as Error).message });
    }
    return true;
  }

  private fail(s: Session, message: string): void {
    if (s !== this.session) return;
    if (this.current) this.finish({ type: 'error', message });
    else this.emit({ type: 'error', message });
    this.stop();
  }

  private async start(s: Session, file: string): Promise<void> {
    const cfg = await this.settings?.(file, s.model, s.variant);
    s.loops = cfg?.loops;
    s.tools = cfg?.tools;
    const port = await freePort();
    if (s !== this.session) return;
    const url = `http://127.0.0.1:${port}`;
    const alias = randomBytes(16).toString('hex');
    const args = ['-m', file, '--host', '127.0.0.1', '--port', String(port), '--alias', alias, '-c', String(s.context), '-np', '1', '--no-webui'];
    const gpus = this.gpus?.() ?? [];
    if (!validGpus(gpus)) throw new Error('Choose GPUs again in Settings.');
    if (gpus.length) args.push('--device', gpus.map((g) => g.id).join(','));
    if (gpus.length > 1) args.push('--split-mode', 'layer', '--tensor-split', gpus.map((g) => g.share).join(','));
    if (s.loops) args.push(...loopArgs(s.loops));
    if (s.tools && s.loops?.arch !== 'dory2') args.push('--jinja');
    const child = spawn(this.exe(), args, { env: { ...llamaEnv(), LLAMA_API_KEY: s.key }, windowsHide: true, stdio: 'ignore' });
    s.child = child;
    child.on('error', () => this.fail(s, 'Could not start llama-server. Install llama.cpp or select llama-server in Settings.'));
    const failed = s.loops?.arch === 'dory2' ? 'Could not load Dory 2. Choose a llama-server build with Dory 2 support in Settings and check available memory.' : 'llama-server could not load this GGUF. Check the model and available memory.';
    const hint = gpus.length ? ' Check the selected GPUs in Settings or try Automatic.' : '';
    child.on('exit', () => this.fail(s, s.url ? 'llama-server stopped unexpectedly.' : failed + hint));
    const headers = { Authorization: `Bearer ${s.key}` };
    const end = Date.now() + 300_000;
    while (Date.now() < end) {
      await wait(250);
      if (s !== this.session) return;
      const res = await fetch(url + '/v1/models', { headers, redirect: 'error', signal: AbortSignal.timeout(2000) }).catch(() => null);
      if (!res) continue;
      if (res.status === 503) {
        await res.body?.cancel();
        continue;
      }
      const list = await res.json() as { data?: { id: string }[] };
      if (s !== this.session) return;
      if (list.data?.[0]?.id !== alias) throw new Error('Could not connect to the loaded model.');
      s.url = url;
      this.ready(s);
      return;
    }
    throw new Error('llama-server took too long to load the model.');
  }

  private ready(s: Session): void {
    const { model, variant, context } = s;
    this.emit({ type: 'model_state', loaded: true, model, variant, context, turbo: false });
    const job = this.current;
    if (job) {
      clearTimeout(this.timer);
      void this.generate(s, job.msg, job.cancel.signal).catch((e) => {
        if (job === this.current) this.finish({ type: 'error', message: (e as Error).message });
      });
    } else this.resetIdle();
  }

  private async generate(s: Session, msg: Msg, signal: AbortSignal): Promise<void> {
    const { id, max_tokens, temperature, top_p, stop } = msg;
    const history = msg.messages as Msg[];
    const agent = msg.agent as Msg | undefined;
    if (agent && !msg.api && !msg.summary && msg.plain === false) {
      if (!s.tools || agent.pc || agent.video) throw new Error('This model does not support these tools.');
      if (!this.engine || typeof id !== 'string') throw new Error('The LocalMaxxer engine is unavailable.');
      this.agent = new ToolAgent(id, this.engine);
    }
    const runner = this.agent;
    this.emit({ type: 'gen_start', id });
    const messages = runner ? toolHistory(history, await runner.start(agent, s.context)) : plainHistory(history);
    let thinking = !!msg.effort && msg.effort !== 'off';
    if (s.loops?.arch === 'dory2') {
      const room = !max_tokens || Number(max_tokens) > s.loops.budget;
      thinking = !!s.loops.budget && !msg.summary && room && (!!msg.api || thinking);
    }
    const body = { messages, tools: runner?.tools, max_tokens, temperature, top_p, stop, stream: true, stream_options: { include_usage: true }, chat_template_kwargs: { enable_thinking: thinking } };
    let total = 0;
    let count = 0;
    let elapsed = 0;
    let ttft = 0;
    for (let step = 0; !signal.aborted; step++) {
      const turn = await this.stream(s, id, body, signal);
      if (signal.aborted) return;
      const { tokens, prompt, reused, reason, text, calls } = turn;
      const actions = calls.finish(reason, body.tools);
      if (runner) this.emit({ type: 'turn_end', id, step, calls: actions.length });
      total += tokens;
      elapsed += turn.secs;
      ttft ||= turn.ttft;
      if (!runner || !actions.length) {
        const stats = {
          tokens: total, prompt_tokens: prompt, prefilled_tokens: reused, context_used: prompt + tokens,
          context_full: reason === 'length' && !max_tokens, ttft_ms: ttft, tok_s: Math.max(0, total - step - 1) / elapsed,
        };
        this.finish({ type: 'done', cancelled: false, finish_reason: reason, stats });
        return;
      }
      if (count + actions.length > 120) throw new Error('Too many tool calls. Try a smaller task.');
      messages.push({ role: 'assistant', content: text, tool_calls: actions.map((a) => a.call) });
      for (const { call, name, args } of actions) {
        if (signal.aborted) return;
        const result = await runner.run(`gguf:${id}.${step}.${count++}`, name, args);
        if (signal.aborted) return;
        if (result.denied) {
          this.finish({ type: 'done', cancelled: true });
          return;
        }
        messages.push({ role: 'tool', tool_call_id: call.id, content: String(result.model ?? '') });
      }
    }
  }

  private async stream(s: Session, id: unknown, body: Msg, signal: AbortSignal) {
    const start = performance.now();
    const res = await fetch(s.url + '/v1/chat/completions', {
      method: 'POST', signal, redirect: 'error', body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.key}` },
    });
    if (!res.ok || !res.body) {
      const data = await res.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new Error(data?.error?.message || `llama-server answered ${res.status}.`);
    }
    let pending = '';
    let first = 0;
    let tokens = 0;
    let prompt = 0;
    let reused = 0;
    let reason = 'stop';
    let text = '';
    const calls = new ToolCalls();
    const decoder = new TextDecoder();
    const completed = () => {
      const secs = Math.max(0.001, (performance.now() - first) / 1000);
      return { tokens, prompt, reused, reason, text, calls, secs, ttft: first ? first - start : 0 };
    };
    for await (const chunk of res.body) {
      const lines = (pending + decoder.decode(chunk, { stream: true })).split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        signal.throwIfAborted();
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return completed();
        const part = JSON.parse(data);
        if (part.error) throw new Error(part.error.message || 'llama-server could not answer.');
        const choice = part.choices?.[0];
        reason = choice?.finish_reason ?? reason;
        for (const delta of choice?.delta?.tool_calls ?? []) {
          if (!first) first = performance.now();
          calls.add(delta);
        }
        if (body.tools && choice?.delta?.content) text += choice.delta.content;
        for (const [key, think] of [['reasoning_content', true], ['content', false]] as const) {
          const text = choice?.delta?.[key];
          if (!text) continue;
          if (!first) first = performance.now();
          tokens++;
          this.emit({ type: 'tokens', id, text, count: 1, think });
          signal.throwIfAborted();
        }
        if (part.usage) {
          tokens = part.usage.completion_tokens ?? tokens;
          prompt = part.usage.prompt_tokens ?? 0;
          reused = part.usage.prompt_tokens_details?.cached_tokens ?? 0;
        }
      }
    }
    if (pending.startsWith('data:') && pending.slice(5).trim() === '[DONE]') return completed();
    throw new Error('llama-server stopped before finishing the reply.');
  }

  private finish(event: Msg): void {
    const job = this.current;
    if (!job) return;
    this.current = null;
    job.cancel.abort();
    this.agent?.stop();
    this.agent = undefined;
    this.resetIdle();
    this.emit({ ...event, id: job.msg.id });
  }

  private resetIdle(): void {
    if (!this.session?.url || this.busy) return;
    clearTimeout(this.timer);
    if (this.idle > 0) this.timer = setTimeout(() => this.stop('idle'), this.idle * 1000);
  }

  stop(reason = 'user'): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    clearTimeout(this.timer);
    if (s.child?.pid && s.child.exitCode === null) s.child.kill('SIGKILL');
    this.finish({ type: 'done', cancelled: true });
    this.emit({ type: 'model_state', loaded: false, reason });
  }
}
