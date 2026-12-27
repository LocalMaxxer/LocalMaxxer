import { ChildProcess, execFile, execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const PROTOCOL = '2025-06-18';
const START_MS = 120_000;
const CALL_MS = 300_000;
const MAX_LINE = 32 * 1024 * 1024;
const WIN = process.platform === 'win32';

type Schema = Record<string, unknown>;
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export interface McpConfig {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd?: string;
}

interface Entry extends McpConfig {
  enabled: boolean;
  trust: boolean;
  off: string[];
}

interface Tool {
  name: string;
  description: string;
  schema: Schema;
}

export type McpStatus = 'off' | 'starting' | 'ready' | 'error';

export interface McpServerView {
  name: string;
  command: string;
  status: McpStatus;
  error: string | null;
  enabled: boolean;
  trust: boolean;
  tools: { name: string; description: string; on: boolean; tokens: number }[];
}

export interface EngineTool {
  name: string;
  label: string;
  description: string;
  parameters: Schema;
  trust: boolean;
}

export interface McpResult {
  ok: boolean;
  text: string;
  title: string;
}

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function splitCommand(line: string): string[] {
  const out: string[] = [];
  for (const m of line.matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)) out.push(m[0].replace(/"([^"]*)"|'([^']*)'/g, (_x, a, b) => a ?? b ?? ''));
  return out;
}

function nameFor(parts: string[]): string {
  const rest = parts.slice(1).filter((p) => !p.startsWith('-') && !/^[a-z]:?[\\/]|^[/~.]/i.test(p) && !['run', 'exec', 'dlx'].includes(p));
  const raw = (rest[0] ?? path.basename(parts[parts.length - 1])).replace(/(.)@[^@/]*$/, '$1').replace(/\.(m?js|py|ts)$/i, '');
  const base = raw.split('/').pop() ?? raw;
  return clip(base.replace(/^(mcp-server|server|mcp)-|-(mcp|mcp-server|server)$/gi, '') || base, 40);
}

export function parseConfig(text: string): Map<string, McpConfig> {
  const t = text.trim();
  if (!t) throw new Error('Paste a server configuration or a command first.');
  const out = new Map<string, McpConfig>();
  if (!t.startsWith('{') && !t.startsWith('"')) {
    if (/^https?:\/\//i.test(t)) throw new Error('Servers behind a web address are not supported yet. Only servers that run on this PC are.');
    if (t.includes('\n')) throw new Error('A command has to fit on one line. For anything longer, paste the JSON configuration.');
    const parts = splitCommand(t);
    out.set(nameFor(parts), { command: parts[0], args: parts.slice(1), env: {} });
    return out;
  }
  let j: unknown;
  try {
    j = JSON.parse(t.startsWith('"') ? `{${t.replace(/,\s*$/, '')}}` : t);
  } catch (e) {
    throw new Error(`This is not valid JSON: ${message(e)}`);
  }
  if (!isObj(j)) throw new Error('This is not a server configuration.');
  const inner = isObj(j.mcp) ? j.mcp : j;
  const list = isObj(inner.mcpServers) ? inner.mcpServers : isObj(inner.servers) ? inner.servers : inner;
  if (typeof list.command === 'string') throw new Error('The server needs a name: {"my-server": {"command": …}}');
  for (const [rawName, c] of Object.entries(list)) {
    const name = rawName.trim();
    if (!name || name.length > 40) throw new Error('Server names need 1 to 40 characters.');
    if (!isObj(c)) throw new Error(`“${name}” has no command.`);
    if (typeof c.command !== 'string' || !c.command.trim()) {
      throw new Error(typeof c.url === 'string' || typeof c.serverUrl === 'string' ? `“${name}” runs behind a web address, which is not supported yet. Only servers that run on this PC are.` : `“${name}” has no command.`);
    }
    if (c.args !== undefined && !Array.isArray(c.args)) throw new Error(`“args” of “${name}” has to be a list.`);
    const env: Record<string, string> = {};
    if (isObj(c.env)) for (const [k, v] of Object.entries(c.env)) env[k] = String(v);
    out.set(name, { command: c.command.trim(), args: ((c.args as unknown[]) ?? []).map(String), env, cwd: typeof c.cwd === 'string' && c.cwd ? c.cwd : undefined });
  }
  if (!out.size) throw new Error('No server was found in this configuration.');
  return out;
}

export function compactSchema(s: unknown, depth = 0): Schema {
  if (!isObj(s) || depth > 12) return {};
  const out: Schema = {};
  for (const [k, v] of Object.entries(s)) {
    if (['$schema', '$id', 'title', 'examples', 'additionalProperties'].includes(k)) continue;
    if ((k === 'properties' || k === '$defs' || k === 'definitions') && isObj(v)) out[k] = Object.fromEntries(Object.entries(v).map(([n, x]) => [n, compactSchema(x, depth + 1)]));
    else if (k === 'items' && isObj(v)) out[k] = compactSchema(v, depth + 1);
    else if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) out[k] = v.map((x) => compactSchema(x, depth + 1));
    else if (k === 'description') out[k] = clip(String(v).replace(/\s+/g, ' ').trim(), 200);
    else out[k] = v;
  }
  return out;
}

function typesOf(s: unknown, root: Schema, depth = 0): Set<string> {
  const out = new Set<string>();
  if (!isObj(s) || depth > 6) return out;
  for (const t of Array.isArray(s.type) ? s.type : [s.type]) if (typeof t === 'string') out.add(t);
  if (Array.isArray(s.enum)) for (const v of s.enum) out.add(v === null ? 'null' : typeof v);
  if (typeof s.$ref === 'string' && s.$ref.startsWith('#/')) {
    let at: unknown = root;
    for (const k of s.$ref.slice(2).split('/')) at = isObj(at) ? at[k.replace(/~1/g, '/').replace(/~0/g, '~')] : undefined;
    for (const t of typesOf(at, root, depth + 1)) out.add(t);
  }
  for (const k of ['anyOf', 'oneOf', 'allOf']) if (Array.isArray(s[k])) for (const x of s[k] as unknown[]) for (const t of typesOf(x, root, depth + 1)) out.add(t);
  return out;
}

export function coerce(v: string, schema: unknown, root: Schema): unknown {
  const types = typesOf(schema, root);
  const t = v.trim();
  if ((types.has('number') || types.has('integer')) && t !== '' && Number.isFinite(Number(t))) return Number(t);
  if (types.has('boolean') && /^(true|false)$/i.test(t)) return t.toLowerCase() === 'true';
  if (types.has('null') && /^(null|none)$/i.test(t)) return null;
  if ((types.has('object') || types.has('array') || !types.size) && /^[[{]/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
    }
  }
  if (types.has('array') && !types.has('string')) return t ? [v] : [];
  return v;
}

let loginPath: Promise<string> | null = null;
function userPath(): Promise<string> {
  loginPath ??= new Promise((resolve) => {
    const home = os.homedir();
    const have = process.env.PATH ?? '';
    const extra = WIN ? [] : [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin'), path.join(home, '.bun', 'bin'), '/usr/local/bin', '/opt/homebrew/bin'];
    const join = (p: string) => [...new Set([...p.split(path.delimiter), ...have.split(path.delimiter), ...extra].filter(Boolean))].join(path.delimiter);
    if (WIN || !process.env.SHELL) return resolve(join(''));
    const child = execFile(process.env.SHELL, ['-ilc', 'printf "\\n__LMX__%s__LMX__\\n" "$PATH"'], { timeout: 4000, encoding: 'utf8' }, (_e, out) => {
      const p = /__LMX__(.*)__LMX__/.exec(String(out ?? ''))?.[1] ?? '';
      resolve(join(p.includes('/') ? p : ''));
    });
    child.stdin?.end();
  });
  return loginPath;
}

function windowsFile(command: string, searchPath: string): string {
  const exts = path.extname(command) ? [''] : (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';');
  const dirs = /[\\/]/.test(command) ? [''] : searchPath.split(path.delimiter);
  for (const d of dirs) for (const e of exts) {
    const f = path.join(d, command + e);
    if (fs.existsSync(f)) return f;
  }
  return command;
}

class Client {
  tools: Tool[] = [];
  private child: ChildProcess | null = null;
  private seq = 0;
  private buf = '';
  private errTail = '';
  private closed = false;
  private wait = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  constructor(private cfg: McpConfig, private onTools: () => void, private onGone: (why: string) => void) {}

  async start(): Promise<void> {
    const PATH = this.cfg.env.PATH ?? (await userPath());
    if (this.closed) throw new Error('Stopped.');
    const env: NodeJS.ProcessEnv = { ...process.env, ...this.cfg.env };
    for (const k of Object.keys(env)) if (k.toUpperCase() === 'PATH' || k === 'ELECTRON_RUN_AS_NODE') delete env[k];
    env.PATH = PATH;
    const home = os.homedir();
    const tilde = (s: string) => s.replace(/^~(?=[\\/]|$)/, home);
    let file = tilde(this.cfg.command);
    let args = this.cfg.args.map(tilde);
    let verbatim = false;
    if (WIN) {
      file = windowsFile(file, PATH);
      if (/\.(cmd|bat)$/i.test(file)) {
        const quote = (a: string) => `"${a.replace(/"/g, '""')}"`;
        args = ['/d', '/s', '/c', `"${[file, ...args].map(quote).join(' ')}"`];
        file = process.env.ComSpec ?? 'cmd.exe';
        verbatim = true;
      }
    }
    const child = spawn(file, args, { cwd: this.cfg.cwd ? tilde(this.cfg.cwd) : home, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, windowsVerbatimArguments: verbatim, detached: !WIN });
    this.child = child;
    child.stdin!.on('error', () => {});
    child.stdout!.setEncoding('utf8').on('data', (d: string) => this.read(d));
    child.stderr!.setEncoding('utf8').on('data', (d: string) => {
      this.errTail = (this.errTail + d).slice(-2000);
    });
    child.on('error', (e: NodeJS.ErrnoException) => this.gone(e.code === 'ENOENT' ? `“${this.cfg.command}” was not found on this PC. Install it first or use its full path.` : e.message));
    child.on('close', (code, sig) => {
      const tail = this.errTail.trim().split('\n').slice(-6).join('\n');
      this.gone(`The server stopped (${sig ?? `code ${code}`}).${tail ? `\n${tail}` : ''}`);
    });
    await this.request('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'LocalMaxxer', version: '1' } }, START_MS);
    this.write({ jsonrpc: '2.0', method: 'notifications/initialized' });
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    const tools: Tool[] = [];
    let cursor: unknown;
    for (let page = 0; page < 50; page++) {
      const r = await this.request('tools/list', cursor === undefined ? {} : { cursor }, 30_000);
      if (!isObj(r)) break;
      for (const t of Array.isArray(r.tools) ? r.tools : []) {
        if (isObj(t) && typeof t.name === 'string' && t.name) tools.push({ name: t.name, description: String(t.description ?? t.title ?? ''), schema: isObj(t.inputSchema) ? t.inputSchema : { type: 'object', properties: {} } });
      }
      if (typeof r.nextCursor !== 'string' || !r.nextCursor) break;
      cursor = r.nextCursor;
    }
    this.tools = tools;
  }

  private read(d: string): void {
    this.buf += d;
    let nl: number;
    while ((nl = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, nl).trim();
      this.buf = this.buf.slice(nl + 1);
      if (!line) continue;
      try {
        const m: unknown = JSON.parse(line);
        for (const x of Array.isArray(m) ? m : [m]) if (isObj(x)) this.handle(x);
      } catch {
      }
    }
    if (this.buf.length > MAX_LINE) {
      this.gone('The server sent more data than LocalMaxxer accepts.');
      this.stop();
    }
  }

  private handle(m: Record<string, unknown>): void {
    if (typeof m.method === 'string') {
      if (m.id !== undefined) this.write(m.method === 'ping' ? { jsonrpc: '2.0', id: m.id, result: {} } : { jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
      else if (m.method === 'notifications/tools/list_changed') void this.refresh().then(this.onTools, () => {});
      return;
    }
    const w = this.wait.get(Number(m.id));
    if (!w) return;
    this.wait.delete(Number(m.id));
    clearTimeout(w.timer);
    if (isObj(m.error)) w.reject(new Error(String(m.error.message ?? 'The server reported an error.')));
    else w.resolve(m.result);
  }

  private write(m: object): void {
    if (this.child?.stdin?.writable) this.child.stdin.write(`${JSON.stringify(m)}\n`);
  }

  request(method: string, params: object, ms: number, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (this.closed || signal?.aborted) return reject(new Error('Stopped.'));
      const id = ++this.seq;
      const give = (why: string) => {
        if (!this.wait.delete(id)) return;
        clearTimeout(timer);
        if (method !== 'initialize') this.write({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: id, reason: why } });
        reject(new Error(why));
      };
      const timer = setTimeout(() => give('The server did not answer in time.'), ms);
      signal?.addEventListener('abort', () => give('Stopped.'), { once: true });
      this.wait.set(id, { resolve, reject, timer });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  private gone(why: string): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(why);
    this.onGone(why);
  }

  private failAll(why: string): void {
    for (const w of this.wait.values()) {
      clearTimeout(w.timer);
      w.reject(new Error(why));
    }
    this.wait.clear();
  }

  stop(now = false): void {
    this.closed = true;
    this.failAll('Stopped.');
    const c = this.child;
    this.child = null;
    if (!c?.pid) return;
    const pid = c.pid;
    const kill = (sig: NodeJS.Signals) => {
      try {
        if (WIN) execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true, timeout: 3000 });
        else process.kill(-pid, sig);
      } catch {
      }
    };
    c.stdin?.end();
    if (now || WIN) return kill('SIGKILL');
    kill('SIGTERM');
    const t = setTimeout(() => kill('SIGKILL'), 2500);
    c.once('close', () => clearTimeout(t));
  }
}

interface Live {
  client: Client;
  status: McpStatus;
  error: string | null;
}

const slug = (s: string): string => s.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'x';

export class McpHub {
  private entries = new Map<string, Entry>();
  private live = new Map<string, Live>();
  private calls = new Map<string, Set<AbortController>>();

  constructor(private file: () => string, private changed: () => void) {}

  load(): void {
    try {
      const j: unknown = JSON.parse(fs.readFileSync(this.file(), 'utf8'));
      if (!isObj(j) || !isObj(j.servers)) return;
      for (const [name, c] of Object.entries(j.servers)) {
        if (!isObj(c) || typeof c.command !== 'string') continue;
        const env: Record<string, string> = {};
        if (isObj(c.env)) for (const [k, v] of Object.entries(c.env)) env[k] = String(v);
        this.entries.set(name, {
          command: c.command, args: Array.isArray(c.args) ? c.args.map(String) : [], env, cwd: typeof c.cwd === 'string' ? c.cwd : undefined,
          enabled: c.enabled !== false, trust: c.trust === true, off: Array.isArray(c.off) ? c.off.map(String) : [],
        });
      }
    } catch {
    }
    for (const [name, e] of this.entries) if (e.enabled) this.start(name);
  }

  private save(): void {
    const f = this.file();
    fs.mkdirSync(path.dirname(f), { recursive: true });
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ servers: Object.fromEntries(this.entries) }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, f);
  }

  private start(name: string): void {
    const e = this.entries.get(name);
    if (!e) return;
    this.live.get(name)?.client.stop();
    const fail = (why: string) => {
      if (this.live.get(name) !== l) return;
      l.status = 'error';
      l.error = clip(why, 1200);
      this.changed();
    };
    const l: Live = { client: new Client(e, () => this.changed(), fail), status: 'starting', error: null };
    this.live.set(name, l);
    this.changed();
    l.client.start().then(() => {
      if (this.live.get(name) !== l || l.status !== 'starting') return;
      l.status = 'ready';
      this.changed();
    }, (err) => {
      if (l.status === 'starting') fail(message(err));
      l.client.stop();
    });
  }

  private stop(name: string): void {
    const l = this.live.get(name);
    this.live.delete(name);
    l?.client.stop();
  }

  add(text: string): { ok: boolean; names?: string[]; error?: string } {
    try {
      const found = parseConfig(text);
      for (const [name, c] of found) {
        const old = this.entries.get(name);
        const same = !!old && JSON.stringify([old.command, old.args, old.env, old.cwd]) === JSON.stringify([c.command, c.args, c.env, c.cwd]);
        this.entries.set(name, { ...c, enabled: true, trust: same && old.trust, off: old?.off ?? [] });
      }
      this.save();
      for (const name of found.keys()) this.start(name);
      return { ok: true, names: [...found.keys()] };
    } catch (e) {
      return { ok: false, error: message(e) };
    }
  }

  remove(name: string): void {
    this.stop(name);
    if (this.entries.delete(name)) this.save();
    this.changed();
  }

  set(name: string, patch: { enabled?: unknown; trust?: unknown; tool?: unknown; on?: unknown }): void {
    const e = this.entries.get(name);
    if (!e) return;
    if (typeof patch.trust === 'boolean') e.trust = patch.trust;
    if (typeof patch.tool === 'string' && typeof patch.on === 'boolean') e.off = patch.on ? e.off.filter((t) => t !== patch.tool) : [...new Set([...e.off, patch.tool])];
    if (typeof patch.enabled === 'boolean' && patch.enabled !== e.enabled) {
      e.enabled = patch.enabled;
      if (e.enabled) this.start(name);
      else this.stop(name);
    }
    this.save();
    this.changed();
  }

  restart(name: string): void {
    if (this.entries.get(name)?.enabled) this.start(name);
  }

  config(name: string): string | null {
    const e = this.entries.get(name);
    if (!e) return null;
    const c: Record<string, unknown> = { command: e.command, args: e.args };
    if (Object.keys(e.env).length) c.env = e.env;
    if (e.cwd) c.cwd = e.cwd;
    return JSON.stringify({ mcpServers: { [name]: c } }, null, 2);
  }

  list(): McpServerView[] {
    return [...this.entries].map(([name, e]) => {
      const l = this.live.get(name);
      return {
        name, command: [e.command, ...e.args].join(' '), status: l?.status ?? 'off', error: l?.error ?? null, enabled: e.enabled, trust: e.trust,
        tools: l?.status === 'ready' ? l.client.tools.map((t) => ({ name: t.name, description: clip(t.description, 300), on: !e.off.includes(t.name), tokens: Math.ceil(JSON.stringify(this.engineTool(name, e, t, '')).length / 3.5) })) : [],
      };
    });
  }

  private engineTool(server: string, e: Entry, t: Tool, name: string): EngineTool {
    return { name, label: `${server}: ${t.name}`, description: clip(t.description.replace(/\s+/g, ' ').trim(), 400), parameters: compactSchema(t.schema), trust: e.trust };
  }

  private active(): Map<string, { server: string; entry: Entry; live: Live; tool: Tool }> {
    const all: { base: string; server: string; entry: Entry; live: Live; tool: Tool }[] = [];
    for (const [server, entry] of this.entries) {
      const live = this.live.get(server);
      if (live?.status !== 'ready') continue;
      for (const tool of live.client.tools) {
        if (entry.off.includes(tool.name)) continue;
        all.push({ base: `mcp_${slug(server).slice(0, 18)}_${slug(tool.name)}`.slice(0, 52), server, entry, live, tool });
      }
    }
    const uses = new Map<string, number>();
    for (const a of all) uses.set(a.base, (uses.get(a.base) ?? 0) + 1);
    return new Map(all.map((a) => [uses.get(a.base) === 1 ? a.base : `${a.base}_${createHash('sha256').update(`${a.server}\n${a.tool.name}`).digest('hex').slice(0, 8)}`, a]));
  }

  forEngine(context: number, trustedOnly: boolean): { tools: EngineTool[]; dropped: number } {
    let room = Math.max(4096, context) * 0.3 * 3.5;
    let dropped = 0;
    const tools: EngineTool[] = [];
    for (const [name, a] of this.active()) {
      if (trustedOnly && !a.entry.trust) continue;
      const t = this.engineTool(a.server, a.entry, a.tool, name);
      const size = JSON.stringify(t).length;
      if (size > room) {
        dropped++;
        continue;
      }
      room -= size;
      tools.push(t);
    }
    return { tools, dropped };
  }

  async call(gen: string, name: string, args: Record<string, string>): Promise<McpResult> {
    const a = this.active().get(name);
    if (!a) return { ok: false, title: 'Tool not available', text: 'This MCP tool is not available any more. The server may have stopped.' };
    const title = `${a.server}: ${a.tool.name}`;
    const props = isObj(a.tool.schema.properties) ? a.tool.schema.properties : {};
    const input: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(args)) input[k] = coerce(String(v), Object.hasOwn(props, k) ? props[k] : undefined, a.tool.schema);
    const stop = new AbortController();
    const mine = this.calls.get(gen) ?? new Set<AbortController>();
    this.calls.set(gen, mine.add(stop));
    try {
      const r = await a.live.client.request('tools/call', { name: a.tool.name, arguments: input }, CALL_MS, stop.signal);
      return { ok: !(isObj(r) && r.isError === true), title, text: clip(resultText(r), 200_000) };
    } catch (e) {
      return { ok: false, title: `${title} failed`, text: message(e) };
    } finally {
      mine.delete(stop);
      if (!mine.size) this.calls.delete(gen);
    }
  }

  cancel(gen: string): void {
    for (const c of this.calls.get(gen) ?? []) c.abort();
  }

  stopAll(): void {
    for (const l of this.live.values()) l.client.stop(true);
    this.live.clear();
  }
}

export function resultText(r: unknown): string {
  if (!isObj(r)) return 'Done.';
  const parts: string[] = [];
  for (const c of Array.isArray(r.content) ? r.content : []) {
    if (!isObj(c)) continue;
    if (c.type === 'text') parts.push(String(c.text ?? ''));
    else if (c.type === 'resource' && isObj(c.resource)) parts.push(typeof c.resource.text === 'string' ? c.resource.text : `[File: ${String(c.resource.uri ?? '')}]`);
    else if (c.type === 'resource_link') parts.push(`[Link: ${String(c.name ?? '')} ${String(c.uri ?? '')}]`);
    else parts.push(`[The tool returned ${c.type === 'image' ? 'an image' : c.type === 'audio' ? 'audio' : 'content'} that cannot be shown here.]`);
  }
  if (!parts.some((p) => p.trim()) && r.structuredContent !== undefined) return JSON.stringify(r.structuredContent, null, 2);
  return parts.join('\n').trim() || 'Done. The tool returned no text.';
}
