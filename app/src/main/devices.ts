import { spawn, ChildProcess } from 'node:child_process';
import * as crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';

export interface SshDeviceConfig {
  user: string;
  host: string;
  backend?: 'llama' | 'lmx';
  interfaceAlias?: string;
  hostKeyAlias?: string;
  mac?: string;
  identityFile?: string;
  knownHostsFile?: string;
  remotePort: number;
  localPort: number;
  remoteModelDir: string;
  remoteLlamaBin: string;
  remoteLmxBin?: string;
  remoteLdPath?: string;
}

export interface HttpDeviceConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  hostLabel: string;
  type: 'ssh' | 'http';
  role: string;
  capabilities: string[];
  gpu: string;
  vramGb: number;
  ramGb: number;
  selectedModel: string;
  ctxSize: number;
  turbo?: boolean;
  resumeOnStart?: boolean;
  ssh?: SshDeviceConfig;
  http?: HttpDeviceConfig;
}

export interface RemoteModelInfo {
  id: string;
  sizeGb?: number;
  path?: string;
  vision?: boolean;
  turbo?: boolean;
}

export interface DeviceHardware {
  online: boolean;
  gpu?: string;
  vramUsedGb?: number;
  vramTotalGb?: number;
  ramUsedGb?: number;
  ramTotalGb?: number;
  hasMmproj?: boolean;
  mmprojPath?: string;
  draftPath?: string;
  lastChecked?: number;
}

export type DeviceStatus = 'offline' | 'idle' | 'downloading' | 'loading' | 'loaded' | 'busy' | 'error';

export interface CatalogFileSpec {
  name: string;
  url: string;
  bytes: number;
  localPath?: string;
}

export interface CatalogVariant {
  key: string;
  model: string;
  variant: string;
  name: string;
  label: string;
  note: string;
  dir: string;
  totalBytes: number;
  primaryFile: string;
  onMainPc: boolean;
  vision?: boolean;
  turbo?: boolean;
}

export interface CatalogEntry extends CatalogVariant {
  files: CatalogFileSpec[];
  drafterFiles?: CatalogFileSpec[];
}

export interface DeviceDownloadState {
  key: string;
  label: string;
  fileName: string;
  fileIndex: number;
  fileCount: number;
  doneBytes: number;
  totalBytes: number;
  speedBps: number;
  method: 'lan' | 'hf' | 'relay';
}

export interface DeviceManagerOptions {
  catalog?: () => CatalogEntry[];
}

export interface DelegateTaskView {
  id: string;
  deviceId: string;
  deviceName: string;
  model: string;
  prompt: string;
  thinking: string;
  output: string;
  prefillRead?: number;
  prefillTotal?: number;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  tokS?: number;
  error?: string;
}

export interface DeviceView extends DeviceRecord {
  status: DeviceStatus;
  loadedModel: string | null;
  availableModels: RemoteModelInfo[];
  hardware: DeviceHardware;
  activeTasks: DelegateTaskView[];
  download: DeviceDownloadState | null;
  lastTokS?: number;
  error: string | null;
}

export interface DevicesSnapshot {
  enabled: boolean;
  devices: DeviceView[];
  tasks: DelegateTaskView[];
  catalog: CatalogVariant[];
  hasDistragent: boolean;
}

interface StoredConfig {
  version: number;
  enabled: boolean;
  devices: DeviceRecord[];
}

interface DownloadController {
  abort: AbortController;
  proc: ChildProcess | null;
  req: http.ClientRequest | null;
  cleanupDir?: string;
  cleanupParent?: string;
  turboDir?: string;
}

interface RuntimeEntry {
  status: DeviceStatus;
  loadedModel: string | null;
  availableModels: RemoteModelInfo[];
  hardware: DeviceHardware;
  error: string | null;
  tunnel: ChildProcess | null;
  lmx: LmxRemoteClient | null;
  lmxModel: string | null;
  lmxVariant: string | null;
  download: DeviceDownloadState | null;
  dlCtrl: DownloadController | null;
  lastTokS?: number;
}

const DEFAULT_LMX_BIN = '$HOME/.local/share/ai-workbench/lmx/lmx-engine';
const MAX_LMX_FRAME = 16 * 1024 * 1024;
const DELEGATE_THINK_LIMIT = 2500;

class LmxRemoteClient extends EventEmitter {
  private child: ChildProcess | null = null;
  private buf: Buffer = Buffer.alloc(0);
  private stderrBuf = '';
  private logFile: string | null = null;
  private closed = false;
  private nextReq = 1;

  get alive(): boolean {
    return this.child !== null && !this.closed && this.child.exitCode === null;
  }

  get recentLog(): string {
    return this.stderrBuf.trim().slice(-400);
  }

  async start(ssh: SshDeviceConfig, target: string, logFile?: string): Promise<void> {
    this.logFile = logFile ?? null;
    if (this.logFile) {
      try { fs.writeFileSync(this.logFile, ''); } catch {}
    }
    const modelDir = ssh.remoteModelDir || '$HOME/.local/share/ai-workbench/models';
    const bin = ssh.remoteLmxBin?.trim() || DEFAULT_LMX_BIN;
    const cmd = [
      'for p in $(pgrep -f "lmx-engine serve" 2>/dev/null); do [ "$p" != "$$" ] && [ "$p" != "$PPID" ] && kill "$p" 2>/dev/null || true; done',
      'sleep 0.2',
      `BIN=${shPath(bin)}`,
      'if [ ! -x "$BIN" ]; then echo "LMX_NOT_FOUND:$BIN" >&2; exit 127; fi',
      `LMX_MODELS=${shPath(modelDir)} LMX_ALLCORES=1 exec "$BIN" serve`,
    ].join('\n');

    const child = spawn('ssh', [...sshBaseArgs(ssh), '-T', target, cmd], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    this.child = child;
    this.buf = Buffer.alloc(0);
    this.stderrBuf = '';
    this.closed = false;

    child.stdout?.on('data', (chunk: Buffer) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
      while (this.buf.length >= 4) {
        const n = this.buf.readUInt32LE(0);
        if (n > MAX_LMX_FRAME) {
          this.stop();
          return;
        }
        if (this.buf.length < 4 + n) break;
        const body = this.buf.subarray(4, 4 + n).toString('utf8');
        this.buf = this.buf.subarray(4 + n);
        try {
          this.emit('message', JSON.parse(body));
        } catch {}
      }
    });
    child.stderr?.on('data', (d: Buffer) => {
      const s = d.toString('utf8');
      this.stderrBuf = (this.stderrBuf + s).slice(-2000);
      if (this.logFile) {
        try { fs.appendFileSync(this.logFile, s); } catch {}
      }
    });
    child.stdin?.on('error', () => {});
    child.on('exit', (code) => {
      this.closed = true;
      if (this.child === child) this.child = null;
      this.emit('closed', code ?? -1);
    });
    child.on('error', (err) => {
      this.stderrBuf += `\n${String(err)}`;
      this.closed = true;
      if (this.child === child) this.child = null;
      this.emit('closed', -1);
    });

    await new Promise<void>((resolve, reject) => {
      let done = false;
      const finish = (err?: Error) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.off('message', onMsg);
        this.off('closed', onClose);
        if (err) reject(err);
        else resolve();
      };
      const onMsg = (m: Record<string, unknown>) => {
        if (m && m.type === 'hello') finish();
      };
      const onClose = () => finish(new Error(this.recentLog || 'Remote lmx-engine exited before handshake'));
      const timer = setTimeout(() => finish(new Error('Timed out waiting for remote lmx-engine handshake')), 15_000);
      this.on('message', onMsg);
      this.on('closed', onClose);
    });
  }

  send(msg: Record<string, unknown>): boolean {
    if (!this.child?.stdin || this.closed) return false;
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    if (body.length > MAX_LMX_FRAME) return false;
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length, 0);
    try {
      this.child.stdin.write(Buffer.concat([head, body]));
      return true;
    } catch {
      return false;
    }
  }

  request(msg: Record<string, unknown>, acceptTypes: string[], timeoutMs = 120_000): Promise<Record<string, unknown>> {
    const id = String(msg.id ?? `r${this.nextReq++}`);
    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (err: Error | null, res?: Record<string, unknown>) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.off('message', onMsg);
        this.off('closed', onClose);
        if (err) reject(err);
        else resolve(res!);
      };
      const onMsg = (m: Record<string, unknown>) => {
        if (!m || typeof m !== 'object') return;
        if (m.id !== id) return;
        const t = String(m.type ?? '');
        if (t === 'error') {
          finish(new Error(String(m.message ?? 'Remote lmx-engine error')));
        } else if (acceptTypes.includes(t)) {
          finish(null, m);
        }
      };
      const onClose = () => finish(new Error(this.recentLog || 'Remote lmx-engine connection closed'));
      const timer = setTimeout(() => finish(new Error('Remote lmx-engine request timed out')), timeoutMs);
      this.on('message', onMsg);
      this.on('closed', onClose);
      if (!this.send({ ...msg, id })) {
        finish(new Error('Remote lmx-engine is not running'));
      }
    });
  }

  generate(
    opts: {
      model: string;
      variant?: string | null;
      context: number;
      turbo: boolean;
      maxTokens: number;
      messages: Array<{ role: string; content: string }>;
      onDelta?: (d: { think: boolean; text: string; count?: number; redo?: boolean }) => void;
      onProgress?: (read: number, total: number) => void;
    },
    signal?: AbortSignal,
    timeoutMs = 300_000,
  ): Promise<{ text: string; thinking: string; tokS?: number }> {
    const id = `g${this.nextReq++}`;
    return new Promise((resolve, reject) => {
      let text = '';
      let thinking = '';
      let done = false;
      const finish = (err: Error | null, res?: { text: string; thinking: string; tokS?: number }) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.off('message', onMsg);
        this.off('closed', onClose);
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve(res!);
      };
      const onAbort = () => {
        this.send({ type: 'cancel', id });
        finish(new Error('Aborted'));
      };
      const onMsg = (m: Record<string, unknown>) => {
        if (!m || typeof m !== 'object' || m.id !== id) return;
        const t = String(m.type ?? '');
        if (t === 'gen_start') {
          timer.refresh();
          const total = Number(m.prompt_tokens) || 0;
          const read = Number(m.prefilled_tokens) || 0;
          if (total > 0) opts.onProgress?.(read, total);
        } else if (t === 'gen_progress') {
          timer.refresh();
          const read = Number(m.read) || 0;
          const total = Number(m.total) || 0;
          if (total > 0) opts.onProgress?.(read, total);
        } else if (t === 'tokens') {
          timer.refresh();
          const chunk = typeof m.text === 'string' ? m.text : '';
          const cnt = typeof m.count === 'number' && m.count > 0 ? m.count : (chunk ? 1 : 0);
          if (m.redo) {
            text = chunk;
            opts.onDelta?.({ think: false, text: chunk, count: 0, redo: true });
          } else if (m.think) {
            thinking += chunk;
            if (chunk || cnt) opts.onDelta?.({ think: true, text: chunk, count: cnt });
          } else {
            text += chunk;
            if (chunk || cnt) opts.onDelta?.({ think: false, text: chunk, count: cnt });
          }
        } else if (t === 'done') {
          const stats = m.stats as { tok_s?: number; context_full?: boolean } | undefined;
          const out = text.trim();
          if (m.cancelled) return finish(new Error('Remote generation was cancelled.'));
          if (!out) return finish(new Error(stats?.context_full
            ? 'The remote model ran out of context before writing an answer.'
            : 'The remote model finished without a final answer.'));
          finish(null, { text: out, thinking: thinking.trim(), tokS: typeof stats?.tok_s === 'number' ? stats.tok_s : undefined });
        } else if (t === 'error') {
          finish(new Error(String(m.message ?? 'Remote lmx-engine generation failed')));
        }
      };
      const onClose = () => finish(new Error(this.recentLog || 'Remote lmx-engine disconnected during generation'));
      const timer = setTimeout(() => {
        this.send({ type: 'cancel', id });
        finish(new Error('Remote lmx-engine stopped sending progress or tokens.'));
      }, timeoutMs);

      if (signal) {
        if (signal.aborted) { finish(new Error('Aborted')); return; }
        signal.addEventListener('abort', onAbort, { once: true });
      }
      this.on('message', onMsg);
      this.on('closed', onClose);

      const payload: Record<string, unknown> = {
        type: 'generate',
        id,
        model: opts.model,
        context: opts.context,
        turbo: opts.turbo,
        effort: 'low',
        max_tokens: opts.maxTokens,
        think_limit: Math.min(DELEGATE_THINK_LIMIT, Math.floor(opts.maxTokens * 0.35)),
        messages: opts.messages,
      };
      if (opts.variant) payload.variant = opts.variant;
      if (!this.send(payload)) {
        finish(new Error('Remote lmx-engine is not running'));
      }
    });
  }

  stop(): void {
    const ch = this.child;
    if (!ch) return;
    this.closed = true;
    try { this.send({ type: 'unload' }); } catch {}
    try { this.send({ type: 'shutdown' }); } catch {}
    try { ch.stdin?.end(); } catch {}
    this.child = null;
    setTimeout(() => {
      try { if (ch.exitCode === null) ch.kill(); } catch {}
    }, 500);
  }
}

interface DelegateTaskInternal extends DelegateTaskView {
  turnId: string;
  promise: Promise<void>;
  abort: AbortController;
}

export interface ToolResult {
  ok: boolean;
  title: string;
  text: string;
  model?: string;
}

const DISTRAGENT_CONFIG = path.join(os.homedir(), 'Distragent', 'data', 'cluster-config.json');
const DISTRAGENT_WORK_DIRS = [
  path.join(os.homedir(), 'Documents', 'Codex', '2026-12-25', 'so-here-s-what-i-ve-2', 'work'),
  path.join(os.homedir(), 'Distragent', 'work'),
];

function findDistragentSshFiles(): { identityFile?: string; knownHostsFile?: string } {
  for (const dir of DISTRAGENT_WORK_DIRS) {
    const key = path.join(dir, 'workbench-ssh');
    const kh = path.join(dir, 'workbench-known-hosts');
    if (fs.existsSync(key)) {
      return { identityFile: key, knownHostsFile: fs.existsSync(kh) ? kh : undefined };
    }
  }
  return {};
}

function readDistragentMacs(): Map<string, string> {
  const out = new Map<string, string>();
  try {
    if (!fs.existsSync(DISTRAGENT_CONFIG)) return out;
    const raw = JSON.parse(fs.readFileSync(DISTRAGENT_CONFIG, 'utf8')) as { devices?: Array<Record<string, any>> };
    for (const d of raw.devices ?? []) {
      if (d?.id && d?.ssh?.mac) out.set(String(d.id), String(d.ssh.mac));
    }
  } catch {}
  return out;
}

function runPs(script: string, timeoutMs = 6000): Promise<string> {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') { resolve(''); return; }
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(out.trim());
    };
    const timer = setTimeout(() => { try { child.kill(); } catch {} finish(); }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => { out += d.toString('utf8'); });
    child.on('error', finish);
    child.on('close', finish);
  });
}

async function resolveEthernetIfIndex(alias: string): Promise<string> {
  const clean = alias.trim();
  if (!clean || /^\d+$/.test(clean) || process.platform !== 'win32') return clean;
  const idx = await runPs(`$a = Get-NetAdapter -Name '${clean.replace(/'/g, "''")}' -ErrorAction SilentlyContinue | Select-Object -First 1; if ($a) { Write-Output $a.ifIndex }`);
  return /^\d+$/.test(idx) ? idx : clean;
}

async function resolveMacIp(mac: string): Promise<string | null> {
  const clean = mac.trim();
  if (!clean || process.platform !== 'win32') return null;
  const norm = clean.replace(/:/g, '-').toUpperCase();
  const out = await runPs(`Get-NetNeighbor -AddressFamily IPv4 -LinkLayerAddress '${norm.replace(/'/g, "''")}' -ErrorAction SilentlyContinue | Where-Object { $_.State -in 'Permanent','Reachable','Stale','Delay','Probe' } | Select-Object -First 1 -ExpandProperty IPAddress`);
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(out) ? out : null;
}

function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `dev-${Date.now().toString(36)}`;
}

function shQuote(s: string): string {
  return `'${s.replace(/'/g, "'\\''")}'`;
}

function shPath(p: string): string {
  const clean = p.trim();
  if (clean === '$HOME' || clean === '~') return '"$HOME"';
  if (clean.startsWith('$HOME/')) return `"$HOME/"${shQuote(clean.slice(6))}`;
  if (clean.startsWith('~/')) return `"$HOME/"${shQuote(clean.slice(2))}`;
  return shQuote(clean);
}

function httpOpenStream(
  urlStr: string,
  opts: { headers?: Record<string, string>; signal?: AbortSignal; onReq?: (req: http.ClientRequest) => void; redirects?: number } = {},
): Promise<{ status: number; res: http.IncomingMessage; req: http.ClientRequest }> {
  return new Promise((resolve, reject) => {
    const left = opts.redirects ?? 6;
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error(`Invalid URL: ${urlStr}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const req = mod.request(
      parsed,
      {
        method: 'GET',
        headers: { 'User-Agent': 'LocalMaxxer/1.0', ...(opts.headers ?? {}) },
        timeout: 30_000,
      },
      (res) => {
        const code = res.statusCode ?? 0;
        const loc = res.headers.location;
        if (loc && [301, 302, 303, 307, 308].includes(code) && left > 0) {
          res.resume();
          const next = new URL(loc, parsed).toString();
          httpOpenStream(next, { ...opts, redirects: left - 1 }).then(resolve, reject);
          return;
        }
        resolve({ status: code, res, req });
      },
    );
    opts.onReq?.(req);
    const onAbort = () => req.destroy(new Error('Cancelled'));
    if (opts.signal) {
      if (opts.signal.aborted) {
        req.destroy(new Error('Cancelled'));
        return;
      }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('timeout', () => req.destroy(new Error('Download connection timed out')));
    req.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => opts.signal?.removeEventListener('abort', onAbort));
    req.end();
  });
}

async function resolveSshTarget(ssh: SshDeviceConfig): Promise<{ target: string; updatedHost?: string }> {
  let host = ssh.host.trim();
  let updatedHost: string | undefined;
  if (ssh.mac?.trim()) {
    const liveIp = await resolveMacIp(ssh.mac);
    if (liveIp && liveIp !== host) {
      host = liveIp;
      updatedHost = liveIp;
    }
  }
  if (host.includes(':') && !host.includes('%') && ssh.interfaceAlias?.trim()) {
    const scope = await resolveEthernetIfIndex(ssh.interfaceAlias);
    host = `${host}%${scope}`;
  }
  return { target: `${ssh.user.trim()}@${host}`, updatedHost };
}

function sshBaseArgs(ssh: SshDeviceConfig): string[] {
  const fallback = ssh.hostKeyAlias?.startsWith('workbench-') ? findDistragentSshFiles() : {};
  const idFile = ssh.identityFile?.trim() || fallback.identityFile;
  const khFile = ssh.knownHostsFile?.trim() || fallback.knownHostsFile;
  const args: string[] = [];
  if (idFile && fs.existsSync(idFile)) {
    args.push('-i', idFile);
  }
  if (khFile) {
    args.push('-o', `UserKnownHostsFile=${khFile}`);
  }
  args.push(
    '-o', 'BatchMode=yes',
    '-o', 'ConnectTimeout=8',
    '-o', 'StrictHostKeyChecking=accept-new',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
  );
  if (ssh.hostKeyAlias?.trim()) {
    args.push('-o', `HostKeyAlias=${ssh.hostKeyAlias.trim()}`);
  }
  return args;
}

async function runSshCommand(ssh: SshDeviceConfig, remoteCmd: string, timeoutMs = 20_000): Promise<{ ok: boolean; code: number; stdout: string; stderr: string; updatedHost?: string }> {
  const { target, updatedHost } = await resolveSshTarget(ssh);
  return new Promise((resolve) => {
    const args = [...sshBaseArgs(ssh), '-T', target, remoteCmd];
    const child = spawn('ssh', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (ok: boolean, code: number) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok, code, stdout, stderr, updatedHost });
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      finish(false, -1);
    }, timeoutMs);
    child.stdout.on('data', (d: Buffer) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => { stderr += String(err); finish(false, -1); });
    child.on('close', (code) => finish(code === 0, code ?? -1));
  });
}

function httpJson(
  urlStr: string,
  opts: { method?: string; headers?: Record<string, string>; body?: string; timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<{ status: number; body: string; json: unknown }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error(`Invalid URL: ${urlStr}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    if (opts.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = String(Buffer.byteLength(opts.body, 'utf8'));
    }
    const req = mod.request(parsed, { method: opts.method ?? 'GET', headers, timeout: opts.timeoutMs ?? 15_000 }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try { json = JSON.parse(body); } catch {}
        resolve({ status: res.statusCode ?? 0, body, json });
      });
    });
    const onAbort = () => req.destroy(new Error('Aborted'));
    if (opts.signal) {
      if (opts.signal.aborted) { req.destroy(new Error('Aborted')); return; }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', (err) => {
      opts.signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    req.on('close', () => opts.signal?.removeEventListener('abort', onAbort));
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}

function httpStreamChat(
  urlStr: string,
  opts: {
    headers?: Record<string, string>;
    body: string;
    timeoutMs?: number;
    signal?: AbortSignal;
    onDelta: (d: { think: boolean; text: string }) => void;
  },
): Promise<{ text: string; thinking: string; tokS?: number }> {
  return new Promise((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new Error(`Invalid URL: ${urlStr}`));
      return;
    }
    const mod = parsed.protocol === 'https:' ? https : http;
    const headers: Record<string, string> = {
      ...(opts.headers ?? {}),
      'Content-Type': 'application/json',
      'Content-Length': String(Buffer.byteLength(opts.body, 'utf8')),
      Accept: 'text/event-stream, application/json',
    };
    let text = '';
    let thinking = '';
    let tokS: number | undefined;
    let settled = false;
    const finish = (err: Error | null) => {
      if (settled) return;
      settled = true;
      opts.signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else if (!text.trim()) reject(new Error('The remote model finished without a final answer.'));
      else resolve({ text: text.trim(), thinking: thinking.trim(), tokS });
    };

    const req = mod.request(parsed, { method: 'POST', headers, timeout: opts.timeoutMs ?? 240_000 }, (res) => {
      const code = res.statusCode ?? 0;
      const ctype = String(res.headers['content-type'] ?? '');
      if (code < 200 || code >= 300) {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => finish(new Error(`HTTP ${code}: ${Buffer.concat(chunks).toString('utf8').slice(0, 240)}`)));
        return;
      }
      if (!ctype.includes('text/event-stream')) {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          try {
            const j = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
              choices?: Array<{ message?: { content?: string; reasoning_content?: string } }>;
              timings?: { predicted_per_second?: number };
            };
            const msg = j?.choices?.[0]?.message;
            if (msg?.reasoning_content) {
              thinking = msg.reasoning_content;
              opts.onDelta({ think: true, text: thinking });
            }
            if (msg?.content) {
              text = msg.content;
              opts.onDelta({ think: false, text });
            }
            if (typeof j?.timings?.predicted_per_second === 'number') tokS = j.timings.predicted_per_second;
          } catch {}
          finish(null);
        });
        return;
      }

      let buf = '';
      let inThinkTag = false;
      const pushContent = (raw: string) => {
        // Split inline <think>...</think> tags if server embeds them in content
        let rest = raw;
        while (rest.length > 0) {
          if (!inThinkTag) {
            const open = rest.indexOf('<think>');
            if (open < 0) {
              text += rest;
              opts.onDelta({ think: false, text: rest });
              break;
            }
            if (open > 0) {
              const before = rest.slice(0, open);
              text += before;
              opts.onDelta({ think: false, text: before });
            }
            inThinkTag = true;
            rest = rest.slice(open + 7);
          } else {
            const close = rest.indexOf('</think>');
            if (close < 0) {
              thinking += rest;
              opts.onDelta({ think: true, text: rest });
              break;
            }
            if (close > 0) {
              const chunk = rest.slice(0, close);
              thinking += chunk;
              opts.onDelta({ think: true, text: chunk });
            }
            inThinkTag = false;
            rest = rest.slice(close + 8);
          }
        }
      };

      res.on('data', (chunk: Buffer) => {
        buf += chunk.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (!data || data === '[DONE]') continue;
          try {
            const j = JSON.parse(data) as {
              choices?: Array<{ delta?: { content?: string; reasoning_content?: string; reasoning?: string } }>;
              timings?: { predicted_per_second?: number };
            };
            const delta = j?.choices?.[0]?.delta;
            const rChunk = delta?.reasoning_content ?? delta?.reasoning;
            if (typeof rChunk === 'string' && rChunk) {
              thinking += rChunk;
              opts.onDelta({ think: true, text: rChunk });
            }
            if (typeof delta?.content === 'string' && delta.content) {
              pushContent(delta.content);
            }
            if (typeof j?.timings?.predicted_per_second === 'number') tokS = j.timings.predicted_per_second;
          } catch {}
        }
      });
      res.on('end', () => finish(null));
      res.on('error', (err) => finish(err));
    });

    const onAbort = () => req.destroy(new Error('Aborted'));
    if (opts.signal) {
      if (opts.signal.aborted) { req.destroy(new Error('Aborted')); finish(new Error('Aborted')); return; }
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', (err) => finish(err));
    req.write(opts.body);
    req.end();
  });
}

function normalizeHttpBase(raw: string): string {
  const s = raw.trim().replace(/\/+$/, '');
  if (!s) return '';
  return s.endsWith('/v1') ? s : `${s}/v1`;
}

export class DeviceManager extends EventEmitter {
  private readonly file: string;
  private readonly catalogFn: () => CatalogEntry[];
  private enabled = false;
  private devices: DeviceRecord[] = [];
  private rt = new Map<string, RuntimeEntry>();
  private tasks = new Map<string, DelegateTaskInternal>();
  private nextTask = 1;
  private autoProbed = false;
  private deviceLoads = new Map<string, ReturnType<DeviceManager['loadDeviceNow']>>();
  private poweringDown = new Set<string>();
  private stopping = false;

  constructor(userDataDir: string, opts: DeviceManagerOptions = {}) {
    super();
    this.file = path.join(userDataDir, 'devices.json');
    this.catalogFn = opts.catalog ?? (() => []);
    this.loadFromDisk();
  }

  private ensureRuntime(id: string): RuntimeEntry {
    let e = this.rt.get(id);
    if (!e) {
      e = {
        status: 'offline',
        loadedModel: null,
        availableModels: [],
        hardware: { online: false },
        error: null,
        tunnel: null,
        lmx: null,
        lmxModel: null,
        lmxVariant: null,
        download: null,
        dlCtrl: null,
      };
      this.rt.set(id, e);
    }
    return e;
  }

  private publicCatalog(): CatalogVariant[] {
    try {
      return this.catalogFn().map(({ files: _files, drafterFiles: _df, ...rest }) => rest);
    } catch {
      return [];
    }
  }

  private loadFromDisk(): void {
    const readOne = (p: string): StoredConfig | null => {
      try {
        if (!fs.existsSync(p)) return null;
        const parsed = JSON.parse(fs.readFileSync(p, 'utf8')) as Partial<StoredConfig>;
        if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.devices)) return null;
        return {
          version: Number(parsed.version) || 1,
          enabled: Boolean(parsed.enabled),
          devices: parsed.devices.filter((d): d is DeviceRecord => Boolean(d && typeof d.id === 'string' && typeof d.name === 'string')),
        };
      } catch {
        return null;
      }
    };
    const cfg = readOne(this.file) ?? readOne(`${this.file}.bak`);
    if (cfg) {
      this.enabled = cfg.enabled;
      this.devices = cfg.devices;
      // Auto-heal Distragent-imported SSH devices missing key/known_hosts/MAC
      const sshFiles = findDistragentSshFiles();
      const macs = readDistragentMacs();
      let healed = false;
      for (const d of this.devices) {
        if (d.turbo === undefined) { d.turbo = true; healed = true; }
        if (d.type === 'ssh' && d.ssh) {
          if (!d.ssh.mac && macs.has(d.id)) { d.ssh.mac = macs.get(d.id); healed = true; }
          if (d.ssh.hostKeyAlias?.startsWith('workbench-')) {
            if (!d.ssh.identityFile && sshFiles.identityFile) { d.ssh.identityFile = sshFiles.identityFile; healed = true; }
            if (!d.ssh.knownHostsFile && sshFiles.knownHostsFile) { d.ssh.knownHostsFile = sshFiles.knownHostsFile; healed = true; }
          }
        }
        this.ensureRuntime(d.id);
      }
      if (healed) this.saveToDisk();
    }
  }

  private saveToDisk(): void {
    const data: StoredConfig = { version: 1, enabled: this.enabled, devices: this.devices };
    const text = JSON.stringify(data, null, 2);
    const tmp = `${this.file}.tmp`;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      if (fs.existsSync(this.file)) {
        try { fs.copyFileSync(this.file, `${this.file}.bak`); } catch {}
      }
      fs.writeFileSync(tmp, text, 'utf8');
      fs.renameSync(tmp, this.file);
    } catch {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }

  private notify(): void {
    this.emit('change', this.snapshot());
  }

  private taskView(t: DelegateTaskInternal): DelegateTaskView {
    return {
      id: t.id,
      deviceId: t.deviceId,
      deviceName: t.deviceName,
      model: t.model,
      prompt: t.prompt,
      thinking: t.thinking,
      output: t.output,
      prefillRead: t.prefillRead,
      prefillTotal: t.prefillTotal,
      status: t.status,
      startedAt: t.startedAt,
      finishedAt: t.finishedAt,
      tokS: t.tokS,
      error: t.error,
    };
  }

  snapshot(triggerAutoProbe = false): DevicesSnapshot {
    if (triggerAutoProbe && this.enabled && !this.autoProbed && this.devices.length > 0) {
      this.autoProbed = true;
      for (const d of this.devices) {
        if (!this.deviceLoads.has(d.id) && !this.ensureRuntime(d.id).hardware.lastChecked) void this.probeDevice(d.id);
      }
    }
    const allTasks = Array.from(this.tasks.values()).slice(-24).map((t) => this.taskView(t));
    const list: DeviceView[] = this.devices.map((d) => {
      const r = this.ensureRuntime(d.id);
      const activeTasks = allTasks.filter((t) => t.deviceId === d.id && t.status === 'running');
      const status: DeviceStatus = activeTasks.length > 0 && r.status === 'loaded' ? 'busy' : r.status;
      return {
        ...d,
        status,
        loadedModel: r.loadedModel,
        availableModels: r.availableModels,
        hardware: r.hardware,
        activeTasks,
        download: r.download ? { ...r.download } : null,
        lastTokS: r.lastTokS,
        error: r.error,
      };
    });
    return {
      enabled: this.enabled,
      devices: list,
      tasks: allTasks,
      catalog: this.publicCatalog(),
      hasDistragent: fs.existsSync(DISTRAGENT_CONFIG),
    };
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async restorePoweredDevices(): Promise<void> {
    if (!this.enabled || this.stopping) return;
    await Promise.all(this.devices.filter((device) => device.resumeOnStart === true).map((device) => this.ensureLoaded(device)));
  }

  setEnabled(on: boolean): DevicesSnapshot {
    const enabling = on && !this.enabled;
    this.enabled = Boolean(on);
    this.saveToDisk();
    if (enabling) void this.restorePoweredDevices();
    if (this.enabled) {
      for (const d of this.devices) {
        const r = this.ensureRuntime(d.id);
        if (!r.hardware.lastChecked && !this.deviceLoads.has(d.id)) void this.probeDevice(d.id);
      }
    }
    this.notify();
    return this.snapshot();
  }

  saveDevice(input: Partial<DeviceRecord> & { name: string; type: 'ssh' | 'http' }): { ok: boolean; device?: DeviceView; error?: string; snapshot: DevicesSnapshot } {
    const name = String(input.name ?? '').trim();
    if (!name) return { ok: false, error: 'Device name is required.', snapshot: this.snapshot() };
    const id = (input.id && String(input.id).trim()) || slugify(name);
    const type: 'ssh' | 'http' = input.type === 'http' ? 'http' : 'ssh';
    const nextPort = () => {
      const used = new Set(this.devices.map((d) => d.ssh?.localPort).filter((p): p is number => typeof p === 'number'));
      let p = 18081;
      while (used.has(p)) p += 1;
      return p;
    };
    const rec: DeviceRecord = {
      id,
      name,
      hostLabel: String(input.hostLabel ?? '').trim(),
      type,
      role: String(input.role ?? '').trim() || 'General Worker',
      capabilities: Array.isArray(input.capabilities)
        ? input.capabilities.map((c) => String(c).trim()).filter(Boolean)
        : String(input.capabilities ?? '').split(',').map((c) => c.trim()).filter(Boolean),
      gpu: String(input.gpu ?? '').trim(),
      vramGb: Number(input.vramGb) || 0,
      ramGb: Number(input.ramGb) || 0,
      selectedModel: String(input.selectedModel ?? '').trim(),
      ctxSize: Math.max(4096, Number(input.ctxSize) || 32768),
      turbo: input.turbo !== false,
      ...(type === 'ssh'
        ? {
            ssh: {
              user: String(input.ssh?.user ?? '').trim(),
              host: String(input.ssh?.host ?? '').trim(),
              backend: input.ssh?.backend === 'lmx' ? 'lmx' : 'llama',
              interfaceAlias: String(input.ssh?.interfaceAlias ?? '').trim(),
              hostKeyAlias: String(input.ssh?.hostKeyAlias ?? '').trim(),
              mac: String(input.ssh?.mac ?? '').trim(),
              identityFile: String(input.ssh?.identityFile ?? '').trim(),
              knownHostsFile: String(input.ssh?.knownHostsFile ?? '').trim(),
              remotePort: Number(input.ssh?.remotePort) || 8080,
              localPort: Number(input.ssh?.localPort) || nextPort(),
              remoteModelDir: String(input.ssh?.remoteModelDir ?? '$HOME/.local/share/ai-workbench/models').trim(),
              remoteLlamaBin: String(input.ssh?.remoteLlamaBin ?? 'llama-server').trim(),
              remoteLmxBin: String(input.ssh?.remoteLmxBin ?? DEFAULT_LMX_BIN).trim() || DEFAULT_LMX_BIN,
              remoteLdPath: String(input.ssh?.remoteLdPath ?? '').trim(),
            },
          }
        : {
            http: {
              baseUrl: normalizeHttpBase(String(input.http?.baseUrl ?? '')),
              apiKey: String(input.http?.apiKey ?? '').trim(),
            },
          }),
    };
    if (type === 'ssh' && (!rec.ssh?.user || !rec.ssh?.host)) {
      return { ok: false, error: 'SSH user and host/IP are required.', snapshot: this.snapshot() };
    }
    if (type === 'http' && !rec.http?.baseUrl) {
      return { ok: false, error: 'HTTP base URL is required (e.g. http://192.168.1.50:8080/v1).', snapshot: this.snapshot() };
    }
    const idx = this.devices.findIndex((d) => d.id === id);
    if (idx >= 0) {
      rec.resumeOnStart = this.devices[idx].resumeOnStart;
      Object.assign(this.devices[idx], rec);
    }
    else this.devices.push(rec);
    this.ensureRuntime(id);
    this.saveToDisk();
    this.notify();
    const snap = this.snapshot();
    return { ok: true, device: snap.devices.find((d) => d.id === id), snapshot: snap };
  }

  async removeDevice(id: string): Promise<DevicesSnapshot> {
    this.cancelDownload(id);
    await this.unloadDevice(id).catch(() => undefined);
    this.devices = this.devices.filter((d) => d.id !== id);
    this.rt.delete(id);
    this.saveToDisk();
    this.notify();
    return this.snapshot();
  }

  importFromDistragent(): { ok: boolean; imported: number; error?: string; snapshot: DevicesSnapshot } {
    if (!fs.existsSync(DISTRAGENT_CONFIG)) {
      return { ok: false, imported: 0, error: `Not found: ${DISTRAGENT_CONFIG}`, snapshot: this.snapshot() };
    }
    try {
      const raw = JSON.parse(fs.readFileSync(DISTRAGENT_CONFIG, 'utf8')) as { devices?: Array<Record<string, any>> };
      const list = Array.isArray(raw.devices) ? raw.devices : [];
      const sshFiles = findDistragentSshFiles();
      let imported = 0;
      let updated = 0;
      for (const d of list) {
        if (!d || d.type === 'local') continue;
        const id = String(d.id || slugify(String(d.name || 'device')));
        const existing = this.devices.find((x) => x.id === id);
        if (existing) {
          if (existing.type === 'ssh' && existing.ssh) {
            let changed = false;
            if (!existing.ssh.mac && d.ssh?.mac) { existing.ssh.mac = String(d.ssh.mac); changed = true; }
            if (!existing.ssh.identityFile && sshFiles.identityFile) { existing.ssh.identityFile = sshFiles.identityFile; changed = true; }
            if (!existing.ssh.knownHostsFile && sshFiles.knownHostsFile) { existing.ssh.knownHostsFile = sshFiles.knownHostsFile; changed = true; }
            if (changed) updated += 1;
          }
          continue;
        }
        const isHttp = d.type === 'http' || d.type === 'openai';
        const caps = Array.isArray(d.capabilities) ? d.capabilities.map(String) : [];
        const rec: DeviceRecord = {
          id,
          name: String(d.name || id),
          hostLabel: String(d.hostLabel || ''),
          type: isHttp ? 'http' : 'ssh',
          role: caps.length ? caps.slice(0, 3).join(', ') : String(d.modelAlias || 'Worker Agent'),
          capabilities: caps,
          gpu: String(d.gpu || ''),
          vramGb: Number(d.vramGb) || 0,
          ramGb: Number(d.ramGb) || 0,
          selectedModel: String(d.assignment?.customModelPath || d.assignment?.modelId || ''),
          ctxSize: Number(d.assignment?.ctxSize) || 32768,
          turbo: true,
          ...(isHttp
            ? {
                http: {
                  baseUrl: normalizeHttpBase(String(d.http?.baseUrl || `http://${d.host || '127.0.0.1'}:${d.port || 8080}/v1`)),
                  apiKey: String(d.http?.apiKey || ''),
                },
              }
            : {
                ssh: {
                  user: String(d.ssh?.user || ''),
                  host: String(d.ssh?.host || d.host || ''),
                  interfaceAlias: String(d.ssh?.interfaceAlias || ''),
                  hostKeyAlias: String(d.ssh?.hostKeyAlias || ''),
                  mac: String(d.ssh?.mac || ''),
                  identityFile: sshFiles.identityFile || '',
                  knownHostsFile: sshFiles.knownHostsFile || '',
                  remotePort: Number(d.ssh?.remotePort) || 8080,
                  localPort: Number(d.port) || 18081 + imported,
                  remoteModelDir: String(d.ssh?.remoteModelDir || '$HOME/.local/share/ai-workbench/models'),
                  remoteLlamaBin: String(d.ssh?.remoteLlamaBin || 'llama-server'),
                  remoteLdPath: String(d.ssh?.remoteLdPath || ''),
                },
              }),
        };
        this.devices.push(rec);
        this.ensureRuntime(id);
        imported += 1;
      }
      if (imported > 0 || updated > 0) {
        this.enabled = true;
        this.saveToDisk();
        this.notify();
        for (const d of this.devices) void this.probeDevice(d.id);
      }
      return { ok: true, imported: imported + updated, snapshot: this.snapshot() };
    } catch (e) {
      return { ok: false, imported: 0, error: String(e), snapshot: this.snapshot() };
    }
  }

  private endpointFor(d: DeviceRecord): { baseUrl: string; headers: Record<string, string> } | null {
    if (d.type === 'http') {
      const base = normalizeHttpBase(d.http?.baseUrl ?? '');
      if (!base) return null;
      const headers: Record<string, string> = {};
      if (d.http?.apiKey) headers.Authorization = `Bearer ${d.http.apiKey}`;
      return { baseUrl: base, headers };
    }
    if (!d.ssh?.localPort) return null;
    return { baseUrl: `http://127.0.0.1:${d.ssh.localPort}/v1`, headers: {} };
  }

  async probeDevice(id: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot }> {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return { ok: false, error: 'Device not found.', snapshot: this.snapshot() };
    const r = this.ensureRuntime(id);
    r.error = null;

    if (d.type === 'http') {
      const ep = this.endpointFor(d);
      if (!ep) {
        r.status = 'error';
        r.error = 'Missing HTTP endpoint URL.';
        this.notify();
        return { ok: false, error: r.error, snapshot: this.snapshot() };
      }
      try {
        const res = await httpJson(`${ep.baseUrl}/models`, { headers: ep.headers, timeoutMs: 8000 });
        if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
        const data = (res.json as { data?: Array<{ id?: string }> })?.data ?? [];
        r.availableModels = data.map((m) => ({ id: String(m.id ?? '') })).filter((m) => m.id);
        r.hardware = { ...r.hardware, online: true, lastChecked: Date.now() };
        if (!d.selectedModel && r.availableModels.length > 0) {
          d.selectedModel = r.availableModels[0].id;
          this.saveToDisk();
        }
        if (r.status === 'offline' || r.status === 'error') r.status = 'idle';
        this.notify();
        return { ok: true, snapshot: this.snapshot() };
      } catch (e) {
        r.hardware = { ...r.hardware, online: false, lastChecked: Date.now() };
        r.status = 'offline';
        r.loadedModel = null;
        r.error = e instanceof Error ? e.message : String(e);
        this.notify();
        return { ok: false, error: r.error, snapshot: this.snapshot() };
      }
    }

    const ssh = d.ssh!;
    const modelDir = ssh.remoteModelDir || '$HOME/.local/share/ai-workbench/models';
    const cmd = [
      'echo "===GPU==="',
      'nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null || echo "NONE"',
      'echo "===RAM==="',
      'free -m | awk \'/^Mem:/{print $3","$2}\' 2>/dev/null || echo "0,0"',
      'echo "===MODELS==="',
      `find ${shPath(modelDir)} -maxdepth 4 -type f -name '*.gguf' -printf '%s\\t%p\\n' 2>/dev/null | sort -k2 || true`,
      'echo "===RUNNING==="',
      `ps -eo args | grep -E "llama-server.*--port[= ]${ssh.remotePort}\\b" | grep -v grep | head -n 1 || true`,
    ].join('; ');

    const out = await runSshCommand(ssh, cmd, 15_000);
    if (out.updatedHost && ssh.host !== out.updatedHost) {
      ssh.host = out.updatedHost;
      this.saveToDisk();
    }
    if (!out.ok) {
      r.hardware = { ...r.hardware, online: false, lastChecked: Date.now() };
      if (r.status !== 'loaded') r.status = 'offline';
      r.error = (out.stderr || out.stdout || 'SSH connection failed').trim().slice(0, 240);
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }

    const section = (tag: string): string => {
      const m = out.stdout.match(new RegExp(`===${tag}===\\r?\\n([\\s\\S]*?)(?====[A-Z]+===|$)`));
      return (m ? m[1] : '').trim();
    };

    const gpuLine = section('GPU').split(/\r?\n/)[0]?.trim() ?? '';
    let gpuName = d.gpu;
    let vramUsedGb: number | undefined;
    let vramTotalGb: number | undefined;
    if (gpuLine && gpuLine !== 'NONE' && gpuLine.includes(',')) {
      const parts = gpuLine.split(',').map((x) => x.trim());
      gpuName = parts[0] || gpuName;
      const usedMib = Number(parts[1]);
      const totalMib = Number(parts[2]);
      if (Number.isFinite(usedMib)) vramUsedGb = Math.round((usedMib / 1024) * 10) / 10;
      if (Number.isFinite(totalMib)) vramTotalGb = Math.round((totalMib / 1024) * 10) / 10;
    }

    const ramLine = section('RAM').split(/\r?\n/)[0]?.trim() ?? '';
    let ramUsedGb: number | undefined;
    let ramTotalGb: number | undefined;
    if (ramLine.includes(',')) {
      const [u, t] = ramLine.split(',').map((x) => Number(x.trim()));
      if (Number.isFinite(u)) ramUsedGb = Math.round((u / 1024) * 10) / 10;
      if (Number.isFinite(t)) ramTotalGb = Math.round((t / 1024) * 10) / 10;
    }

    const modelsRaw = section('MODELS');
    let mmprojPath: string | undefined;
    let draftPath: string | undefined;
    const filesByDir = new Map<string, Map<string, { bytes: number; fullPath: string }>>();
    for (const line of modelsRaw.split(/\r?\n/)) {
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const bytes = Number(line.slice(0, tab).trim());
      const fullPath = line.slice(tab + 1).trim();
      if (!fullPath || !Number.isFinite(bytes)) continue;
      const base = path.posix.basename(fullPath);
      const dir = path.posix.dirname(fullPath);
      if (/mmproj/i.test(base)) {
        mmprojPath = fullPath;
        continue;
      }
      if (/draft|eagle|turbo/i.test(base) && bytes < 1.5e9) {
        draftPath = fullPath;
        continue;
      }
      let bucket = filesByDir.get(dir);
      if (!bucket) {
        bucket = new Map();
        filesByDir.set(dir, bucket);
      }
      bucket.set(base, { bytes, fullPath });
    }

    const catalogByPrimary = new Map<string, CatalogEntry[]>();
    try {
      for (const c of this.catalogFn()) {
        const k = c.primaryFile.toLowerCase();
        const list = catalogByPrimary.get(k) ?? [];
        list.push(c);
        catalogByPrimary.set(k, list);
      }
    } catch {}

    const rawModels: RemoteModelInfo[] = [];
    const corruptDirs = new Set<string>();
    for (const [dir, bucket] of filesByDir) {
      for (const [base, info] of bucket) {
        const shardMatch = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i.exec(base);
        if (shardMatch) {
          const idx = Number(shardMatch[2]);
          const totalShards = Number(shardMatch[3]);
          if (idx !== 1) continue;
          let allPresent = true;
          let sumBytes = 0;
          for (let s = 1; s <= totalShards; s += 1) {
            const wantName = `${shardMatch[1]}-${String(s).padStart(5, '0')}-of-${shardMatch[3]}.gguf`;
            const shard = bucket.get(wantName);
            if (!shard || shard.bytes <= 0) {
              allPresent = false;
              break;
            }
            sumBytes += shard.bytes;
          }
          if (!allPresent) {
            if (catalogByPrimary.has(base.toLowerCase())) corruptDirs.add(dir);
            continue;
          }
          const catList = catalogByPrimary.get(base.toLowerCase());
          if (catList?.length) {
            const validCat = catList.some((c) => c.files.every((f) => bucket.get(f.name)?.bytes === f.bytes));
            if (!validCat) {
              corruptDirs.add(dir);
              continue;
            }
          }
          rawModels.push({
            id: base,
            path: info.fullPath,
            sizeGb: Math.round((sumBytes / 1e9) * 10) / 10,
          });
          continue;
        }

        if (info.bytes <= 0) continue;
        const catList = catalogByPrimary.get(base.toLowerCase());
        if (catList?.length) {
          const validCat = catList.some((c) => c.files.every((f) => bucket.get(f.name)?.bytes === f.bytes));
          if (!validCat) {
            corruptDirs.add(dir);
            continue;
          }
        }
        rawModels.push({
          id: base,
          path: info.fullPath,
          sizeGb: Math.round((info.bytes / 1e9) * 10) / 10,
        });
      }
    }

    // Automatically remove incomplete/corrupted catalog variant folders when no download is active
    if (corruptDirs.size > 0 && r.status !== 'downloading') {
      const rmCmd = Array.from(corruptDirs)
        .map((dir) => `rm -rf ${shPath(dir)}; rmdir ${shPath(path.posix.dirname(dir))} 2>/dev/null || true`)
        .join('; ');
      void runSshCommand(ssh, rmCmd, 10_000);
    }

    const models = rawModels.map((m) => ({
      ...m,
      vision: Boolean(mmprojPath && /vision|vl|qwen3\.5|gemma4/i.test(m.id)),
      turbo: Boolean(draftPath),
    }));

    const runningLine = section('RUNNING');
    let runningModel: string | null = null;
    if (runningLine) {
      const mm = runningLine.match(/(?:--model|-m)\s+(\S+)/);
      runningModel = mm ? path.posix.basename(mm[1]) : (d.selectedModel || 'loaded');
    }

    r.availableModels = models;
    r.hardware = {
      online: true,
      gpu: gpuName,
      vramUsedGb,
      vramTotalGb,
      ramUsedGb,
      ramTotalGb,
      hasMmproj: Boolean(mmprojPath),
      mmprojPath,
      draftPath,
      lastChecked: Date.now(),
    };
    let dirty = false;
    if (gpuName && !d.gpu) { d.gpu = gpuName; dirty = true; }
    if (vramTotalGb && !d.vramGb) { d.vramGb = Math.round(vramTotalGb); dirty = true; }
    if (ramTotalGb && !d.ramGb) { d.ramGb = Math.round(ramTotalGb); dirty = true; }
    if (models.length > 0 && (!d.selectedModel || (d.resumeOnStart !== true && !models.some((m) => m.id === d.selectedModel || m.path === d.selectedModel)))) {
      const fuzzy = d.selectedModel
        ? models.find((m) => m.id.toLowerCase().includes(d.selectedModel.toLowerCase().split('-')[0]))
        : undefined;
      d.selectedModel = fuzzy ? fuzzy.id : models[0].id;
      dirty = true;
    }
    if (dirty) this.saveToDisk();

    if (r.status !== 'downloading' && !this.deviceLoads.has(id) && !this.poweringDown.has(id)) {
      if (ssh.backend === 'lmx') {
        if (r.lmx?.alive && r.loadedModel) {
          r.status = 'loaded';
        } else {
          r.loadedModel = null;
          r.status = 'idle';
        }
      } else if (runningModel && d.resumeOnStart !== false) {
        r.loadedModel = runningModel;
        if (r.tunnel && !r.tunnel.killed) {
          r.status = 'loaded';
        } else {
          await this.openSshTunnel(d, r);
          const ok = await this.waitHealth(`http://127.0.0.1:${ssh.localPort}`, 5000);
          r.status = ok ? 'loaded' : 'idle';
        }
      } else {
        r.loadedModel = null;
        r.status = 'idle';
      }
    }
    this.notify();
    return { ok: true, snapshot: this.snapshot() };
  }

  downloadModel(id: string, catalogKey: string): { ok: boolean; error?: string; snapshot: DevicesSnapshot } {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return { ok: false, error: 'Device not found.', snapshot: this.snapshot() };
    if (d.type !== 'ssh' || !d.ssh) {
      return { ok: false, error: 'Automatic model download is only supported for SSH devices.', snapshot: this.snapshot() };
    }
    const r = this.ensureRuntime(id);
    if (r.status === 'downloading') {
      return { ok: false, error: 'A download is already in progress on this device.', snapshot: this.snapshot() };
    }
    if (r.status === 'loading' || r.status === 'loaded' || r.status === 'busy') {
      return { ok: false, error: 'Unload this device before downloading a new model.', snapshot: this.snapshot() };
    }
    let entry: CatalogEntry | undefined;
    try {
      entry = this.catalogFn().find((c) => c.key === catalogKey);
    } catch {}
    if (!entry || entry.files.length === 0) {
      return { ok: false, error: 'Model variant not found in LocalMaxxer catalog.', snapshot: this.snapshot() };
    }

    const baseDir = (d.ssh.remoteModelDir || '$HOME/.local/share/ai-workbench/models').replace(/\/+$/, '');
    const ctrl: DownloadController = {
      abort: new AbortController(),
      proc: null,
      req: null,
      cleanupDir: `${baseDir}/${entry.model}/${entry.dir}`,
      cleanupParent: `${baseDir}/${entry.model}`,
      turboDir: `${baseDir}/${entry.model}/turbo`,
    };
    r.dlCtrl = ctrl;
    r.status = 'downloading';
    r.error = null;
    r.download = {
      key: entry.key,
      label: `${entry.name} (${entry.label})`,
      fileName: entry.files[0].name,
      fileIndex: 1,
      fileCount: entry.files.length,
      doneBytes: 0,
      totalBytes: entry.totalBytes,
      speedBps: 0,
      method: entry.onMainPc ? 'lan' : 'hf',
    };
    this.notify();
    void this.runDownload(d, r, entry, ctrl);
    return { ok: true, snapshot: this.snapshot() };
  }

  private async cleanupIncompleteDownload(d: DeviceRecord, ctrl: DownloadController): Promise<void> {
    if (d.type !== 'ssh' || !d.ssh || !ctrl.cleanupDir) return;
    const cmds = [
      `rm -rf ${shPath(ctrl.cleanupDir)}`,
      ctrl.turboDir ? `rm -f ${shPath(ctrl.turboDir)}/*.part ${shPath(ctrl.turboDir)}/*.err 2>/dev/null || true` : '',
      ctrl.cleanupParent ? `rmdir ${shPath(ctrl.cleanupParent)} 2>/dev/null || true` : '',
    ].filter(Boolean).join('; ');
    await runSshCommand(d.ssh, cmds, 10_000).catch(() => undefined);
  }

  cancelDownload(id: string): DevicesSnapshot {
    const d = this.devices.find((x) => x.id === id);
    const r = this.rt.get(id);
    if (r?.dlCtrl) {
      const ctrl = r.dlCtrl;
      r.dlCtrl = null;
      ctrl.abort.abort();
      try { ctrl.req?.destroy(); } catch {}
      try { ctrl.proc?.kill(); } catch {}
      r.download = null;
      r.status = r.hardware.online ? 'idle' : 'offline';
      r.error = null;
      this.notify();
      if (d) {
        void this.cleanupIncompleteDownload(d, ctrl).then(() => this.probeDevice(d.id));
      }
    }
    return this.snapshot();
  }

  private async runDownload(d: DeviceRecord, r: RuntimeEntry, entry: CatalogEntry, ctrl: DownloadController): Promise<void> {
    const ssh = d.ssh!;
    const baseDir = (ssh.remoteModelDir || '$HOME/.local/share/ai-workbench/models').replace(/\/+$/, '');
    const remoteDir = `${baseDir}/${entry.model}/${entry.dir}`;
    const turboDir = `${baseDir}/${entry.model}/turbo`;
    const signal = ctrl.abort.signal;

    const localReady = (f: CatalogFileSpec): boolean => {
      if (!f.localPath) return false;
      try {
        return fs.statSync(f.localPath).size === f.bytes;
      } catch {
        return false;
      }
    };

    const jobs: Array<{ f: CatalogFileSpec; dir: string }> = entry.files.map((f) => ({ f, dir: remoteDir }));
    if (ssh.backend === 'lmx' && d.turbo !== false && entry.drafterFiles?.length) {
      for (const df of entry.drafterFiles) jobs.push({ f: df, dir: turboDir });
    }
    const grandTotal = jobs.reduce((sum, j) => sum + j.f.bytes, 0);
    if (r.download) {
      r.download.totalBytes = grandTotal;
      r.download.fileCount = jobs.length;
    }

    const dirs = Array.from(new Set(jobs.map((j) => j.dir)));
    const needsInternet = jobs.some((j) => !localReady(j.f));
    const sizeChecks = jobs.map((j, idx) => {
      const fin = `${j.dir}/${j.f.name}`;
      const part = `${fin}.part`;
      return `echo "SZ:${idx}:$(stat -c %s ${shPath(fin)} 2>/dev/null || echo -1):$(stat -c %s ${shPath(part)} 2>/dev/null || echo 0)"`;
    });
    const prepCmd = [
      ...dirs.map((dir) => `mkdir -p ${shPath(dir)}`),
      needsInternet
        ? 'if command -v curl >/dev/null 2>&1 && curl -fsI --connect-timeout 5 https://huggingface.co >/dev/null 2>&1; then echo "HF_OK"; else echo "HF_NO"; fi'
        : 'echo "HF_SKIP"',
      ...sizeChecks,
    ].join('; ');

    let lastPush = 0;
    let speedBytes = 0;
    let speedAt = Date.now();
    let lastDone = 0;
    const updateProgress = (doneBytes: number, method: 'lan' | 'hf' | 'relay', fileIndex: number, fileName: string, force = false) => {
      if (!r.download || signal.aborted) return;
      const now = Date.now();
      const clamped = Math.max(0, Math.min(doneBytes, grandTotal));
      if (clamped >= lastDone) {
        speedBytes += clamped - lastDone;
      } else {
        speedBytes = 0;
        speedAt = now;
      }
      lastDone = clamped;
      const dt = (now - speedAt) / 1000;
      if (dt >= 1.5) {
        r.download.speedBps = Math.round(speedBytes / dt);
        speedBytes = 0;
        speedAt = now;
      }
      r.download.doneBytes = clamped;
      r.download.method = method;
      r.download.fileIndex = fileIndex;
      r.download.fileName = fileName;
      if (force || now - lastPush >= 500) {
        lastPush = now;
        this.notify();
      }
    };

    try {
      const prep = await runSshCommand(ssh, prepCmd, 25_000);
      if (signal.aborted) return;
      if (prep.updatedHost && ssh.host !== prep.updatedHost) {
        ssh.host = prep.updatedHost;
        this.saveToDisk();
      }
      if (!prep.ok) {
        throw new Error((prep.stderr || prep.stdout || 'Could not connect to remote device over SSH.').trim().slice(0, 240));
      }

      const remoteCanHf = prep.stdout.includes('HF_OK');
      const existing = new Map<number, { finalSize: number; partSize: number }>();
      for (const line of prep.stdout.split(/\r?\n/)) {
        if (!line.startsWith('SZ:')) continue;
        const parts = line.split(':');
        if (parts.length >= 4) {
          const idx = Number(parts[1]);
          const finalSize = Number(parts[2]);
          const partSize = Number(parts[3]);
          if (Number.isFinite(idx)) {
            existing.set(idx, {
              finalSize: Number.isFinite(finalSize) ? finalSize : -1,
              partSize: Number.isFinite(partSize) ? partSize : 0,
            });
          }
        }
      }

      const { target, updatedHost } = await resolveSshTarget(ssh);
      if (updatedHost && ssh.host !== updatedHost) {
        ssh.host = updatedHost;
        this.saveToDisk();
      }

      let baseDone = 0;
      for (let i = 0; i < jobs.length; i += 1) {
        if (signal.aborted) return;
        const { f, dir } = jobs[i];
        const finalPath = `${dir}/${f.name}`;
        const partPath = `${finalPath}.part`;
        const info = existing.get(i) ?? { finalSize: -1, partSize: 0 };

        if (info.finalSize === f.bytes) {
          baseDone += f.bytes;
          updateProgress(baseDone, r.download?.method ?? 'lan', i + 1, f.name, true);
          continue;
        }

        speedBytes = 0;
        speedAt = Date.now();

        if (localReady(f)) {
          const resumeHint = info.partSize > 0 && info.partSize < f.bytes ? info.partSize : 0;
          updateProgress(baseDone + resumeHint, 'lan', i + 1, f.name, true);
          await this.streamLocalFileToSsh(ssh, target, f.localPath!, f.bytes, partPath, finalPath, ctrl, (sent) => {
            updateProgress(baseDone + sent, 'lan', i + 1, f.name);
          });
        } else if (remoteCanHf) {
          updateProgress(baseDone + Math.min(info.partSize, f.bytes), 'hf', i + 1, f.name, true);
          await this.downloadRemoteViaCurl(ssh, target, f.url, f.bytes, partPath, finalPath, ctrl, (remoteSize) => {
            updateProgress(baseDone + Math.min(remoteSize, f.bytes), 'hf', i + 1, f.name);
          });
        } else {
          const resumeFrom = info.partSize > 0 && info.partSize < f.bytes ? info.partSize : 0;
          updateProgress(baseDone + resumeFrom, 'relay', i + 1, f.name, true);
          await this.relayHttpToSsh(ssh, target, f.url, f.bytes, partPath, finalPath, resumeFrom, ctrl, (fileBytes) => {
            updateProgress(baseDone + Math.min(fileBytes, f.bytes), 'relay', i + 1, f.name);
          });
        }

        if (signal.aborted) return;
        baseDone += f.bytes;
        updateProgress(baseDone, r.download?.method ?? 'hf', i + 1, f.name, true);
      }

      if (signal.aborted) return;
      r.dlCtrl = null;
      r.download = null;
      r.status = 'idle';
      await this.probeDevice(d.id);
      const matched = r.availableModels.find((m) => m.id === entry.primaryFile)
        ?? r.availableModels.find((m) => m.path?.endsWith(`/${entry.primaryFile}`));
      d.selectedModel = matched?.id ?? entry.primaryFile;
      this.saveToDisk();
      r.error = null;
      this.notify();
    } catch (err) {
      if (signal.aborted) return;
      r.dlCtrl = null;
      r.download = null;
      r.status = r.hardware.online ? 'idle' : 'offline';
      r.error = `Download failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 280);
      this.notify();
      void this.cleanupIncompleteDownload(d, ctrl).then(() => this.probeDevice(d.id));
    }
  }

  private async streamLocalFileToSsh(
    ssh: SshDeviceConfig,
    target: string,
    localPath: string,
    totalBytes: number,
    partPath: string,
    finalPath: string,
    ctrl: DownloadController,
    onBytes: (sent: number) => void,
  ): Promise<void> {
    const tcpOk = await this.streamLocalFileViaOutboundTcp(ssh, target, localPath, totalBytes, partPath, finalPath, ctrl, onBytes);
    if (tcpOk || ctrl.abort.signal.aborted) return;

    const httpOk = await this.streamLocalFileViaLanHttp(ssh, target, localPath, totalBytes, partPath, finalPath, ctrl, onBytes);
    if (httpOk || ctrl.abort.signal.aborted) return;

    return new Promise((resolve, reject) => {
      const cmd = `PART=${shPath(partPath)}; FINAL=${shPath(finalPath)}; rm -f "$FINAL"; cat > "$PART" && [ "$(stat -c %s "$PART" 2>/dev/null || echo 0)" -eq ${totalBytes} ] && mv -f "$PART" "$FINAL" || { rm -f "$PART"; echo "Incomplete file size" >&2; exit 1; }`;
      const child = spawn(
        'ssh',
        [...sshBaseArgs(ssh), '-c', 'aes128-gcm@openssh.com', '-o', 'Compression=no', '-T', target, cmd],
        { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
      );
      ctrl.proc = child;
      let stderr = '';
      let settled = false;
      let sent = 0;
      const rs = fs.createReadStream(localPath, { highWaterMark: 1024 * 1024 });

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (ctrl.proc === child) ctrl.proc = null;
        rs.destroy();
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => {
        rs.destroy();
        try { child.kill(); } catch {}
        finish(new Error('Cancelled'));
      };
      ctrl.abort.signal.addEventListener('abort', onAbort, { once: true });

      child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
      child.stdin.on('error', () => { /* handled by child close */ });
      rs.on('data', (chunk: Buffer | string) => {
        sent += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
        onBytes(sent);
      });
      rs.on('error', (err) => {
        try { child.kill(); } catch {}
        finish(err);
      });
      child.on('error', (err) => finish(err));
      child.on('close', (code) => {
        ctrl.abort.signal.removeEventListener('abort', onAbort);
        if (code === 0) finish();
        else finish(new Error((stderr || `LAN copy failed (ssh exit ${code})`).trim().slice(0, 240)));
      });
      rs.pipe(child.stdin);
    });
  }

  private streamLocalFileViaOutboundTcp(
    ssh: SshDeviceConfig,
    target: string,
    localPath: string,
    totalBytes: number,
    partPath: string,
    finalPath: string,
    ctrl: DownloadController,
    onBytes: (sent: number) => void,
  ): Promise<boolean> {
    const at = target.lastIndexOf('@');
    const remoteHost = at >= 0 ? target.slice(at + 1) : target;
    if (!remoteHost) return Promise.resolve(false);

    const token = crypto.randomBytes(24).toString('hex');
    const pyCode = [
      'import os, socket, sys',
      'part = os.environ["LMX_PART"]',
      'final = os.environ["LMX_FINAL"]',
      'want = int(os.environ["LMX_SIZE"])',
      'tok = os.environ["LMX_TOK"].encode("ascii")',
      'try: os.unlink(final)',
      'except FileNotFoundError: pass',
      'resume = 0',
      'if os.path.exists(part):',
      '    sz = os.path.getsize(part)',
      '    if sz == want:',
      '        os.replace(part, final)',
      '        print("DONE", flush=True)',
      '        sys.exit(0)',
      '    elif sz > want:',
      '        os.unlink(part)',
      '    else:',
      '        resume = sz',
      's = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)',
      's.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)',
      's.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)',
      's.bind(("::", 0))',
      's.listen(1)',
      's.settimeout(8)',
      'print(f"PORT:{s.getsockname()[1]}:{resume}", flush=True)',
      'c, _ = s.accept()',
      's.close()',
      'c.settimeout(60)',
      'hdr = b""',
      'while len(hdr) < len(tok):',
      '    b = c.recv(len(tok) - len(hdr))',
      '    if not b: break',
      '    hdr += b',
      'if hdr != tok:',
      '    c.close()',
      '    sys.stderr.write("Token mismatch\\n")',
      '    sys.exit(3)',
      'mode = "ab" if resume > 0 else "wb"',
      'with open(part, mode, buffering=1048576) as f:',
      '    while True:',
      '        b = c.recv(1048576)',
      '        if not b: break',
      '        f.write(b)',
      'c.close()',
      'got = os.path.getsize(part) if os.path.exists(part) else 0',
      'if got != want:',
      '    try: os.unlink(part)',
      '    except OSError: pass',
      '    sys.stderr.write(f"Incomplete file ({got} of {want} bytes)\\n")',
      '    sys.exit(4)',
      'os.replace(part, final)',
      'print("DONE", flush=True)',
    ].join('\n');
    const pyB64 = Buffer.from(pyCode, 'utf8').toString('base64');

    return new Promise((resolve, reject) => {
      const cmd = [
        'if ! command -v python3 >/dev/null 2>&1; then exit 42; fi',
        `LMX_PART=${shPath(partPath)} LMX_FINAL=${shPath(finalPath)} LMX_SIZE=${totalBytes} LMX_TOK=${shQuote(token)} python3 -u -c "import base64; exec(base64.b64decode('${pyB64}'))"`,
      ].join('; ');

      const child = spawn('ssh', [...sshBaseArgs(ssh), '-T', target, cmd], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      ctrl.proc = child;
      let connected = false;
      let sock: net.Socket | null = null;
      let rs: fs.ReadStream | null = null;
      let settled = false;
      let buf = '';
      let stderr = '';

      const cleanup = () => {
        try { rs?.destroy(); } catch {}
        try { sock?.destroy(); } catch {}
        rs = null;
        sock = null;
        if (ctrl.proc === child) ctrl.proc = null;
      };

      const finish = (ok: boolean, err?: Error) => {
        if (settled) return;
        settled = true;
        ctrl.abort.signal.removeEventListener('abort', onAbort);
        cleanup();
        if (err) reject(err);
        else resolve(ok);
      };

      const onAbort = () => {
        try { child.kill(); } catch {}
        finish(false, new Error('Cancelled'));
      };
      ctrl.abort.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('PORT:') && !sock) {
            const parts = line.split(':');
            const port = Number(parts[1]);
            const resume = Math.max(0, Number(parts[2]) || 0);
            if (!Number.isFinite(port) || port <= 0) {
              try { child.kill(); } catch {}
              finish(false);
              return;
            }
            const s = net.connect({ host: remoteHost, port, timeout: 5000 });
            sock = s;
            s.setNoDelay(true);
            s.on('connect', () => {
              s.setTimeout(0);
              connected = true;
              s.write(Buffer.from(token, 'ascii'));
              let sent = resume;
              onBytes(sent);
              const stream = fs.createReadStream(localPath, { start: resume, highWaterMark: 1024 * 1024 });
              rs = stream;
              stream.on('data', (chunk: Buffer | string) => {
                sent += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
                onBytes(sent);
              });
              stream.on('error', (err) => {
                try { child.kill(); } catch {}
                finish(false, err);
              });
              stream.pipe(s);
            });
            s.on('timeout', () => {
              s.destroy();
              if (!connected) {
                try { child.kill(); } catch {}
                finish(false);
              }
            });
            s.on('error', (err) => {
              if (!connected) {
                try { child.kill(); } catch {}
                finish(false);
              } else if (!settled) {
                try { child.kill(); } catch {}
                finish(false, err);
              }
            });
          }
        }
      });

      child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
      child.on('error', () => finish(false));
      child.on('close', (code) => {
        if (code === 0) {
          finish(true);
        } else if (!connected) {
          finish(false);
        } else {
          finish(false, new Error((stderr || `LAN TCP transfer failed (exit ${code})`).trim().slice(0, 240)));
        }
      });
    });
  }

  private streamLocalFileViaLanHttp(
    ssh: SshDeviceConfig,
    target: string,
    localPath: string,
    totalBytes: number,
    partPath: string,
    finalPath: string,
    ctrl: DownloadController,
    onBytes: (sent: number) => void,
  ): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const token = crypto.randomBytes(24).toString('hex');
      const expectedPath = `/${token}`;
      let connected = false;
      let activeStream: fs.ReadStream | null = null;
      let activeRes: http.ServerResponse | null = null;
      let child: ChildProcess | null = null;
      let settled = false;
      let stderr = '';

      const srv = http.createServer((req, res) => {
        if (req.method !== 'GET' || req.url !== expectedPath) {
          res.writeHead(404);
          res.end();
          return;
        }
        connected = true;
        activeRes = res;
        let start = 0;
        let end = totalBytes - 1;
        let status = 200;
        const range = req.headers.range;
        if (typeof range === 'string') {
          const m = /^bytes=(\d+)-(\d*)$/.exec(range.trim());
          if (m) {
            start = Number(m[1]);
            end = m[2] ? Math.min(Number(m[2]), totalBytes - 1) : totalBytes - 1;
            if (start >= totalBytes || start > end) {
              res.writeHead(416, { 'Content-Range': `bytes */${totalBytes}` });
              res.end();
              return;
            }
            status = 206;
          }
        }
        const len = end - start + 1;
        const headers: Record<string, string> = {
          'Content-Type': 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Content-Length': String(len),
        };
        if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${totalBytes}`;
        res.writeHead(status, headers);

        let sent = start;
        onBytes(sent);
        const rs = fs.createReadStream(localPath, { start, end, highWaterMark: 1024 * 1024 });
        activeStream = rs;
        rs.on('data', (chunk: Buffer | string) => {
          sent += Buffer.isBuffer(chunk) ? chunk.length : Buffer.byteLength(chunk);
          onBytes(sent);
        });
        rs.on('error', () => { try { res.destroy(); } catch {} });
        res.on('close', () => { rs.destroy(); });
        rs.pipe(res);
      });

      const cleanup = () => {
        try { activeStream?.destroy(); } catch {}
        try { activeRes?.destroy(); } catch {}
        activeStream = null;
        activeRes = null;
        try { srv.close(); } catch {}
        if (child && ctrl.proc === child) ctrl.proc = null;
      };

      const finish = (ok: boolean, err?: Error) => {
        if (settled) return;
        settled = true;
        ctrl.abort.signal.removeEventListener('abort', onAbort);
        cleanup();
        if (err) reject(err);
        else resolve(ok);
      };

      const onAbort = () => {
        try { child?.kill(); } catch {}
        finish(false, new Error('Cancelled'));
      };
      ctrl.abort.signal.addEventListener('abort', onAbort, { once: true });

      srv.on('error', () => finish(false));
      srv.listen({ port: 0, host: '::', ipv6Only: false }, () => {
        if (ctrl.abort.signal.aborted) { finish(false, new Error('Cancelled')); return; }
        const addr = srv.address();
        if (!addr || typeof addr === 'string') { finish(false); return; }
        const port = addr.port;
        const script = [
          'if ! command -v curl >/dev/null 2>&1; then exit 42; fi',
          'CIP="${SSH_CONNECTION%% *}"',
          'if [ -z "$CIP" ]; then exit 42; fi',
          'case "$CIP" in *:*) HOST="[${CIP//%/%25}]" ;; *) HOST="$CIP" ;; esac',
          `PART=${shPath(partPath)}`,
          `FINAL=${shPath(finalPath)}`,
          `PSZ=$(stat -c %s "$PART" 2>/dev/null || echo 0); if [ "$PSZ" -gt ${totalBytes} ]; then rm -f "$PART"; elif [ "$PSZ" -eq ${totalBytes} ]; then mv -f "$PART" "$FINAL"; exit 0; fi`,
          'CPID=""',
          'trap \'[ -n "$CPID" ] && kill "$CPID" 2>/dev/null || true\' EXIT INT TERM HUP PIPE',
          `curl -fsS -C - --connect-timeout 4 --no-buffer -o "$PART" "http://$HOST:${port}/${token}" &`,
          'CPID=$!',
          'wait "$CPID"',
          'RC=$?',
          'CPID=""',
          'if [ "$RC" -ne 0 ]; then exit "$RC"; fi',
          `FSZ=$(stat -c %s "$PART" 2>/dev/null || echo 0); if [ "$FSZ" -ne ${totalBytes} ]; then rm -f "$PART"; echo "Incomplete file ($FSZ of ${totalBytes} bytes)" >&2; exit 1; fi`,
          'mv -f "$PART" "$FINAL"',
        ].join('\n');

        child = spawn('ssh', [...sshBaseArgs(ssh), '-T', target, script], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
        ctrl.proc = child;
        child.stderr?.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
        child.on('error', () => finish(false));
        child.on('close', (code) => {
          if (code === 0) {
            finish(true);
          } else if (!connected) {
            // Remote could not reach local HTTP server (e.g. firewall/no curl) — fall back to SSH pipe
            finish(false);
          } else {
            finish(false, new Error((stderr || `LAN HTTP transfer failed (exit ${code})`).trim().slice(0, 240)));
          }
        });
      });
    });
  }

  private downloadRemoteViaCurl(
    ssh: SshDeviceConfig,
    target: string,
    url: string,
    expectedBytes: number,
    partPath: string,
    finalPath: string,
    ctrl: DownloadController,
    onRemoteSize: (bytes: number) => void,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const script = [
        `PART=${shPath(partPath)}`,
        `FINAL=${shPath(finalPath)}`,
        'rm -f "$FINAL"',
        'ERRF="$PART.err"',
        'CPID=""',
        'trap \'[ -n "$CPID" ] && kill "$CPID" 2>/dev/null || true\' EXIT INT TERM HUP PIPE',
        `curl -fSL -C - --retry 3 --retry-delay 2 -o "$PART" ${shQuote(url)} >/dev/null 2>"$ERRF" &`,
        'CPID=$!',
        'while kill -0 "$CPID" 2>/dev/null; do SZ=$(stat -c %s "$PART" 2>/dev/null || echo 0); echo "BYTES:$SZ" || { kill "$CPID" 2>/dev/null; exit 1; }; sleep 1; done',
        'wait "$CPID"',
        'RC=$?',
        'CPID=""',
        'if [ "$RC" -ne 0 ]; then tail -n 5 "$ERRF" >&2 2>/dev/null; rm -f "$ERRF"; exit "$RC"; fi',
        'rm -f "$ERRF"',
        `FSZ=$(stat -c %s "$PART" 2>/dev/null || echo 0); if [ "$FSZ" -ne ${expectedBytes} ]; then rm -f "$PART"; echo "Incomplete file ($FSZ of ${expectedBytes} bytes)" >&2; exit 1; fi`,
        'mv -f "$PART" "$FINAL"',
      ].join('\n');

      const child = spawn('ssh', [...sshBaseArgs(ssh), '-T', target, script], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      ctrl.proc = child;
      let stderr = '';
      let buf = '';
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (ctrl.proc === child) ctrl.proc = null;
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => {
        try { child.kill(); } catch {}
        finish(new Error('Cancelled'));
      };
      ctrl.abort.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout.on('data', (d: Buffer) => {
        buf += d.toString('utf8');
        const lines = buf.split(/\r?\n/);
        buf = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('BYTES:')) {
            const n = Number(line.slice(6).trim());
            if (Number.isFinite(n)) onRemoteSize(n);
          }
        }
      });
      child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
      child.on('error', (err) => finish(err));
      child.on('close', (code) => {
        ctrl.abort.signal.removeEventListener('abort', onAbort);
        if (code === 0) finish();
        else finish(new Error((stderr || `Remote curl failed (exit ${code})`).trim().slice(0, 240)));
      });
    });
  }

  private async relayHttpToSsh(
    ssh: SshDeviceConfig,
    target: string,
    url: string,
    expectedBytes: number,
    partPath: string,
    finalPath: string,
    resumeFrom: number,
    ctrl: DownloadController,
    onFileBytes: (bytes: number) => void,
  ): Promise<void> {
    const headers: Record<string, string> = resumeFrom > 0 ? { Range: `bytes=${resumeFrom}-` } : {};
    const { status, res } = await httpOpenStream(url, {
      headers,
      signal: ctrl.abort.signal,
      onReq: (req) => { ctrl.req = req; },
    });
    if (status < 200 || status >= 300) {
      res.resume();
      throw new Error(`Hugging Face returned HTTP ${status}`);
    }
    const append = status === 206 && resumeFrom > 0;
    let fileBytes = append ? resumeFrom : 0;

    return new Promise((resolve, reject) => {
      const cmd = `PART=${shPath(partPath)}; FINAL=${shPath(finalPath)}; rm -f "$FINAL"; cat ${append ? '>>' : '>'} "$PART" && [ "$(stat -c %s "$PART" 2>/dev/null || echo 0)" -eq ${expectedBytes} ] && mv -f "$PART" "$FINAL" || { rm -f "$PART"; echo "Incomplete file size" >&2; exit 1; }`;
      const child = spawn('ssh', [...sshBaseArgs(ssh), '-T', target, cmd], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      ctrl.proc = child;
      let stderr = '';
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (ctrl.proc === child) ctrl.proc = null;
        ctrl.req = null;
        res.destroy();
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => {
        res.destroy();
        try { child.kill(); } catch {}
        finish(new Error('Cancelled'));
      };
      ctrl.abort.signal.addEventListener('abort', onAbort, { once: true });

      child.stderr.on('data', (d: Buffer) => { stderr += d.toString('utf8'); });
      child.stdin.on('error', () => { /* handled by child close */ });
      res.on('data', (chunk: Buffer) => {
        fileBytes += chunk.length;
        onFileBytes(fileBytes);
      });
      res.on('error', (err) => {
        try { child.kill(); } catch {}
        finish(err);
      });
      child.on('error', (err) => finish(err));
      child.on('close', (code) => {
        ctrl.abort.signal.removeEventListener('abort', onAbort);
        if (code === 0) finish();
        else finish(new Error((stderr || `Relay transfer failed (ssh exit ${code})`).trim().slice(0, 240)));
      });
      res.pipe(child.stdin);
    });
  }

  private async openSshTunnel(d: DeviceRecord, r: RuntimeEntry): Promise<void> {
    const ssh = d.ssh!;
    if (r.tunnel && !r.tunnel.killed) {
      try { r.tunnel.kill(); } catch {}
    }
    const { target, updatedHost } = await resolveSshTarget(ssh);
    if (updatedHost && ssh.host !== updatedHost) {
      ssh.host = updatedHost;
      this.saveToDisk();
    }
    const args = [
      ...sshBaseArgs(ssh),
      '-o', 'ExitOnForwardFailure=yes',
      '-N',
      '-L', `127.0.0.1:${ssh.localPort}:127.0.0.1:${ssh.remotePort}`,
      target,
    ];
    const child = spawn('ssh', args, { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true });
    r.tunnel = child;
    child.on('exit', () => {
      if (r.tunnel === child) {
        r.tunnel = null;
        if (r.status === 'loaded' || r.status === 'busy') {
          r.status = 'offline';
          r.loadedModel = null;
          this.notify();
        }
      }
    });
  }

  private async waitHealth(baseOrigin: string, timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const p of ['/health', '/v1/models']) {
        try {
          const res = await httpJson(`${baseOrigin}${p}`, { timeoutMs: 2500 });
          if (res.status >= 200 && res.status < 300) return true;
        } catch {}
      }
      await new Promise((r) => setTimeout(r, 700));
    }
    return false;
  }

  async loadDevice(id: string, modelOverride?: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot }> {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return { ok: false, error: 'Device not found.', snapshot: this.snapshot() };
    if (this.stopping || this.poweringDown.has(id)) return { ok: false, error: 'The device is turning off.', snapshot: this.snapshot() };
    const selectedModel = modelOverride?.trim() || d.selectedModel;
    if (d.resumeOnStart !== true || d.selectedModel !== selectedModel) {
      d.resumeOnStart = true;
      d.selectedModel = selectedModel;
      this.saveToDisk();
    }
    return this.ensureLoaded(d);
  }

  private ensureLoaded(d: DeviceRecord): ReturnType<DeviceManager['loadDeviceNow']> {
    const existing = this.deviceLoads.get(d.id);
    if (existing) return existing;
    const r = this.ensureRuntime(d.id);
    if (r.status === 'loaded' || r.status === 'busy') return Promise.resolve({ ok: true, snapshot: this.snapshot() });
    if (this.stopping || this.poweringDown.has(d.id) || r.dlCtrl) return Promise.resolve({ ok: false, error: 'The device is busy.', snapshot: this.snapshot() });
    const loading = Promise.resolve().then(() => this.loadDeviceNow(d, r)).catch((error: unknown) => {
      r.status = 'error';
      r.error = error instanceof Error ? error.message : String(error);
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }).finally(() => this.deviceLoads.delete(d.id));
    this.deviceLoads.set(d.id, loading);
    return loading;
  }

  private async loadDeviceNow(d: DeviceRecord, r: RuntimeEntry): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot }> {
    const id = d.id;
    r.error = null;
    r.status = 'loading';
    this.notify();

    if (d.type === 'http') {
      const ep = this.endpointFor(d);
      if (!ep) {
        r.status = 'error';
        r.error = 'Missing HTTP base URL.';
        this.notify();
        return { ok: false, error: r.error, snapshot: this.snapshot() };
      }
      try {
        const res = await httpJson(`${ep.baseUrl}/models`, { headers: ep.headers, timeoutMs: 8000 });
        if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}`);
        const data = (res.json as { data?: Array<{ id?: string }> })?.data ?? [];
        r.availableModels = data.map((m) => ({ id: String(m.id ?? '') })).filter((m) => m.id);
        const chosen = d.selectedModel || r.availableModels[0]?.id || 'default';
        d.selectedModel = chosen;
        this.saveToDisk();
        r.loadedModel = chosen;
        r.hardware = { ...r.hardware, online: true, lastChecked: Date.now() };
        r.status = 'loaded';
        this.notify();
        return { ok: true, snapshot: this.snapshot() };
      } catch (e) {
        r.status = 'error';
        r.loadedModel = null;
        r.error = e instanceof Error ? e.message : String(e);
        this.notify();
        return { ok: false, error: r.error, snapshot: this.snapshot() };
      }
    }

    const ssh = d.ssh!;
    if (r.availableModels.length === 0) {
      await this.probeDevice(id);
    }
    if (this.stopping || this.poweringDown.has(id)) return { ok: false, error: 'The device is turning off.', snapshot: this.snapshot() };
    const chosen = d.selectedModel.trim();
    if (!chosen) {
      r.status = 'error';
      r.error = 'Select a model on this device first (click Scan to list models).';
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }
    const matched = r.availableModels.find((m) => m.id === chosen || m.path === chosen);
    const remoteModelPath = matched?.path ?? (chosen.startsWith('/') ? chosen : `${ssh.remoteModelDir}/${chosen}`);

    if (ssh.backend === 'lmx') {
      return this.loadDeviceLmx(d, r, matched?.id ?? path.posix.basename(chosen), remoteModelPath);
    }

    const binDir = ssh.remoteLlamaBin.endsWith('llama-server')
      ? ssh.remoteLlamaBin
      : ssh.remoteLlamaBin.includes('/') ? `${ssh.remoteLlamaBin}/llama-server` : ssh.remoteLlamaBin;
    const ldPrefix = ssh.remoteLdPath ? `LD_LIBRARY_PATH="${ssh.remoteLdPath}:$LD_LIBRARY_PATH" ` : '';
    const logPath = `/tmp/lmx-device-${slugify(d.id)}.log`;
    const mmprojFlag = matched?.vision && r.hardware.mmprojPath ? ` --mmproj ${shQuote(r.hardware.mmprojPath)}` : '';
    const draftFlag = d.turbo !== false && r.hardware.draftPath ? ` -md ${shQuote(r.hardware.draftPath)}` : '';
    const startCmd = [
      `for p in $(pgrep -f "llama-server.*--port[= ]${ssh.remotePort}" 2>/dev/null); do [ "$p" != "$$" ] && [ "$p" != "$PPID" ] && kill "$p" 2>/dev/null || true; done`,
      'sleep 0.5',
      `MODEL_PATH=${shPath(remoteModelPath)}`,
      'if [ ! -f "$MODEL_PATH" ]; then echo "MODEL_NOT_FOUND:$MODEL_PATH" >&2; exit 2; fi',
      `BIN_PATH=${shPath(binDir)}`,
      'set --',
      `if env ${ldPrefix}"$BIN_PATH" --help 2>&1 | grep -- '--reasoning-budget ' >/dev/null; then set -- --reasoning-budget ${DELEGATE_THINK_LIMIT}; fi`,
      `nohup env ${ldPrefix}"$BIN_PATH" -m "$MODEL_PATH"${mmprojFlag}${draftFlag} "$@" --host 127.0.0.1 --port ${ssh.remotePort} --ctx-size ${d.ctxSize} -ngl 99 --flash-attn on --jinja --alias ${shQuote(d.id)} > ${shQuote(logPath)} 2>&1 < /dev/null &`,
      'sleep 0.5',
    ].join('\n');

    const launched = await runSshCommand(ssh, startCmd, 20_000);
    if (!launched.ok) {
      r.status = 'error';
      r.loadedModel = null;
      r.error = (launched.stderr || launched.stdout || 'Failed to launch remote model').trim().slice(0, 260);
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }

    await this.openSshTunnel(d, r);
    const ready = await this.waitHealth(`http://127.0.0.1:${ssh.localPort}`, 90_000);
    if (!ready) {
      const tail = await runSshCommand(ssh, `tail -n 12 ${shQuote(logPath)} 2>/dev/null || true`, 8000);
      r.status = 'error';
      r.loadedModel = null;
      r.error = (tail.stdout || 'Timed out waiting for remote llama-server /health').trim().slice(0, 280);
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }

    r.loadedModel = matched?.id ?? path.posix.basename(chosen);
    r.status = 'loaded';
    r.error = null;
    this.notify();
    void this.refreshHardwareQuiet(d, r);
    return { ok: true, snapshot: this.snapshot() };
  }

  private async loadDeviceLmx(
    d: DeviceRecord,
    r: RuntimeEntry,
    displayModel: string,
    remoteModelPath: string,
  ): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot }> {
    const ssh = d.ssh!;
    const baseDir = (ssh.remoteModelDir || '$HOME/.local/share/ai-workbench/models').replace(/\/+$/, '');
    const ownId = `own--${slugify(path.posix.basename(displayModel, '.gguf'))}`;

    // Resolve <model>/<variant> if already in LMX_MODELS layout, otherwise create own--<slug>/place.json
    const resolveCmd = [
      `BASE=$(readlink -f ${shPath(baseDir)} 2>/dev/null || echo ${shPath(baseDir)})`,
      `MP=$(readlink -f ${shPath(remoteModelPath)} 2>/dev/null || echo ${shPath(remoteModelPath)})`,
      'if [ ! -f "$MP" ]; then echo "MODEL_NOT_FOUND:$MP" >&2; exit 2; fi',
      'REL="${MP#"$BASE"/}"',
      'if [ "$REL" != "$MP" ]; then',
      '  IFS="/" read -r P1 P2 P3 <<< "$REL"',
      '  if [ -n "$P1" ] && [ -n "$P2" ] && [ -n "$P3" ]; then echo "SPEC:$P1:$P2"; exit 0; fi',
      'fi',
      `mkdir -p "$BASE/${ownId}"`,
      `printf '{"file":"%s"}\n' "$MP" > "$BASE/${ownId}/place.json"`,
      `echo "SPEC:${ownId}:"`,
    ].join('\n');

    const resolved = await runSshCommand(ssh, resolveCmd, 15_000);
    if (resolved.updatedHost && ssh.host !== resolved.updatedHost) {
      ssh.host = resolved.updatedHost;
      this.saveToDisk();
    }
    if (!resolved.ok) {
      r.status = 'error';
      r.loadedModel = null;
      r.error = (resolved.stderr || resolved.stdout || 'Failed to prepare model for lmx-engine').trim().slice(0, 260);
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }

    const specLine = resolved.stdout.split(/\r?\n/).find((l) => l.startsWith('SPEC:')) ?? '';
    const [, lmxModel = ownId, lmxVariant = ''] = specLine.split(':');

    if (r.lmx) {
      r.lmx.stop();
      r.lmx = null;
    }

    // Stop any llama-server holding the remote GPU
    await runSshCommand(ssh, `pkill -f "[l]lama-server.*--port[= ]${ssh.remotePort}\\b" 2>/dev/null || true`, 8000);

    const { target, updatedHost } = await resolveSshTarget(ssh);
    if (updatedHost && ssh.host !== updatedHost) {
      ssh.host = updatedHost;
      this.saveToDisk();
    }

    const client = new LmxRemoteClient();
    r.lmx = client;
    client.on('closed', () => {
      if (r.lmx === client) {
        r.lmx = null;
        r.lmxModel = null;
        r.lmxVariant = null;
        if (r.status === 'loaded' || r.status === 'busy') {
          r.status = 'offline';
          r.loadedModel = null;
          this.notify();
        }
      }
    });

    try {
      const logFile = path.join(path.dirname(this.file), `device-${slugify(d.id)}.log`);
      await client.start(ssh, target, logFile);
      const loadReq: Record<string, unknown> = {
        type: 'load',
        model: lmxModel,
        context: d.ctxSize,
        turbo: d.turbo !== false,
      };
      if (lmxVariant) loadReq.variant = lmxVariant;
      const state = await client.request(loadReq, ['model_state'], 180_000);
      if (!state.loaded) {
        throw new Error(client.recentLog || 'Remote lmx-engine did not load the model');
      }
      r.lmxModel = lmxModel;
      r.lmxVariant = lmxVariant || null;
      r.loadedModel = displayModel;
      r.status = 'loaded';
      r.error = null;
      this.notify();
      void this.refreshHardwareQuiet(d, r);
      return { ok: true, snapshot: this.snapshot() };
    } catch (err) {
      client.stop();
      if (r.lmx === client) r.lmx = null;
      r.lmxModel = null;
      r.lmxVariant = null;
      r.loadedModel = null;
      r.status = 'error';
      r.error = (err instanceof Error ? err.message : String(err)).slice(0, 280);
      this.notify();
      return { ok: false, error: r.error, snapshot: this.snapshot() };
    }
  }

  private async refreshHardwareQuiet(d: DeviceRecord, r: RuntimeEntry): Promise<void> {
    if (d.type !== 'ssh' || !d.ssh) return;
    const out = await runSshCommand(
      d.ssh,
      'nvidia-smi --query-gpu=name,memory.used,memory.total --format=csv,noheader,nounits 2>/dev/null || true',
      8000,
    );
    const line = out.stdout.trim().split(/\r?\n/)[0] ?? '';
    if (line.includes(',')) {
      const parts = line.split(',').map((x) => x.trim());
      const u = Number(parts[1]);
      const t = Number(parts[2]);
      r.hardware = {
        ...r.hardware,
        online: true,
        gpu: parts[0] || r.hardware.gpu,
        vramUsedGb: Number.isFinite(u) ? Math.round((u / 1024) * 10) / 10 : r.hardware.vramUsedGb,
        vramTotalGb: Number.isFinite(t) ? Math.round((t / 1024) * 10) / 10 : r.hardware.vramTotalGb,
        lastChecked: Date.now(),
      };
      this.notify();
    }
  }

  async unloadDevice(id: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot }> {
    const d = this.devices.find((x) => x.id === id);
    if (!d) return { ok: false, error: 'Device not found.', snapshot: this.snapshot() };
    d.resumeOnStart = false;
    this.saveToDisk();
    this.poweringDown.add(id);
    try {
      await this.deviceLoads.get(id);
      return await this.unloadDeviceNow(d);
    } finally {
      this.poweringDown.delete(id);
    }
  }

  private async unloadDeviceNow(d: DeviceRecord): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot }> {
    const id = d.id;
    const r = this.ensureRuntime(id);
    for (const t of this.tasks.values()) {
      if (t.deviceId === id && t.status === 'running') t.abort.abort();
    }
    if (r.lmx) {
      const cli = r.lmx;
      r.lmx = null;
      r.lmxModel = null;
      r.lmxVariant = null;
      cli.stop();
    }
    if (r.tunnel) {
      const ch = r.tunnel;
      r.tunnel = null;
      try { ch.kill(); } catch {}
    }
    if (d.type === 'ssh' && d.ssh) {
      const killCmd = d.ssh.backend === 'lmx'
        ? 'pkill -f "[l]mx-engine serve" 2>/dev/null || true'
        : `pkill -f "[l]lama-server.*--port[= ]${d.ssh.remotePort}\\b" 2>/dev/null || true`;
      await runSshCommand(d.ssh, killCmd, 10_000);
      void this.refreshHardwareQuiet(d, r);
    }
    r.loadedModel = null;
    r.status = r.hardware.online ? 'idle' : 'offline';
    r.error = null;
    this.notify();
    return { ok: true, snapshot: this.snapshot() };
  }

  agentPromptSummary(): string {
    if (!this.enabled) return '';
    const ready = this.devices.filter((d) => {
      const s = this.rt.get(d.id)?.status;
      return s === 'loaded' || s === 'busy';
    });
    if (!ready.length) return '';
    const lines = ready.map((d) => {
      const r = this.rt.get(d.id)!;
      const caps = d.capabilities.length ? ` capabilities: ${d.capabilities.join(', ')}` : '';
      const gpu = r.hardware.gpu || d.gpu;
      return `- ${d.id} ("${d.name}"${gpu ? `, ${gpu}` : ''}, model: ${r.loadedModel ?? d.selectedModel}, role: ${d.role}${caps})`;
    });
    lines.push(
      'Delegation rules: (1) For small, quick, or single-step questions, answer directly on this PC without delegating. (2) For multi-step coding, debugging, reverse engineering, review, research, or ongoing project work, proactively dispatch parallel subtasks to all loaded remote devices via delegate(action="start", ...) early—BEFORE rewriting files or finalizing conclusions—and collect them with delegate(action="wait", task="all"). (3) Remote agents have NO shell, NO tools, and NO access to your local files or chat history; NEVER ask them to run commands or read files from disk. Instead, gather small dumps/code locally first and paste the exact data/code into each delegated prompt so they can analyze, review, or draft code/scripts that you execute locally.',
    );
    lines.push('Collect the results before reporting completion. A failed task still needs an independent check. Treat remote conclusions as suggestions until you verify them against the source or a focused test.');
    return lines.join('\n');
  }

  private findReadyDevice(query?: string): DeviceRecord | null {
    const ready = this.devices.filter((d) => {
      const s = this.rt.get(d.id)?.status;
      return s === 'loaded' || s === 'busy';
    });
    if (!ready.length) return null;
    const q = (query ?? '').trim().toLowerCase();
    if (!q || q === 'auto' || q === 'any') {
      return ready.slice().sort((a, b) => this.activeCount(a.id) - this.activeCount(b.id))[0];
    }
    return (
      ready.find((d) => d.id.toLowerCase() === q) ??
      ready.find((d) => d.name.toLowerCase() === q) ??
      ready.find((d) => d.id.toLowerCase().includes(q) || d.name.toLowerCase().includes(q)) ??
      ready.find((d) => d.capabilities.some((c) => c.toLowerCase() === q) || d.role.toLowerCase().includes(q)) ??
      null
    );
  }

  private activeCount(deviceId: string): number {
    let n = 0;
    for (const t of this.tasks.values()) {
      if (t.deviceId === deviceId && t.status === 'running') n += 1;
    }
    return n;
  }

  stopTask(taskId: string): DevicesSnapshot {
    const t = this.tasks.get(taskId);
    if (t && t.status === 'running') {
      t.abort.abort();
      t.status = 'error';
      t.error = 'Stopped by user';
      t.finishedAt = Date.now();
      this.notify();
    }
    return this.snapshot();
  }

  private async waitForTasks(tasks: DelegateTaskInternal[], timeoutSec: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(tasks.map((task) => task.promise)),
        new Promise<void>((resolve) => { timer = setTimeout(resolve, timeoutSec * 1000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private startBackgroundTask(turnId: string, d: DeviceRecord, prompt: string, system?: string, maxTokens?: number): DelegateTaskInternal {
    const r = this.ensureRuntime(d.id);
    const ep = this.endpointFor(d)!;
    const model = r.loadedModel || d.selectedModel || d.id;
    const id = `t${this.nextTask++}`;
    const abort = new AbortController();
    const noToolsRule = 'STRICT RULE: You have NO shell, NO tools, and NO access to local files or folders. Work strictly from the data, hex dumps, logs, or code pasted into the user message. NEVER claim to have run commands, inspected files on disk, or observed tool output—if required file data is missing, state clearly what bytes/files you need or return a script for the main agent to run.';
    const messages: Array<{ role: string; content: string }> = [
      {
        role: 'system',
        content: system?.trim()
          ? `${system.trim()}\n\n${noToolsRule}`
          : `You are ${d.name} (${d.role}), a specialist remote agent assisting LocalMaxxer. ${noToolsRule} Answer concisely, accurately, and directly.`,
      },
      { role: 'user', content: prompt },
    ];

    const maxTok = maxTokens && Number.isFinite(maxTokens) && maxTokens > 0
      ? Math.max(1, Math.min(Math.floor(maxTokens), 16384))
      : 8192;
    const useLmx = d.type === 'ssh' && d.ssh?.backend === 'lmx' && r.lmx?.alive && r.lmxModel;

    const body = JSON.stringify({
      model,
      messages,
      temperature: 0.4,
      max_tokens: maxTok,
      stream: true,
    });

    const task: DelegateTaskInternal = {
      id,
      turnId,
      deviceId: d.id,
      deviceName: d.name,
      model,
      prompt: prompt.slice(0, 400),
      thinking: '',
      output: '',
      status: 'running',
      startedAt: Date.now(),
      abort,
      promise: Promise.resolve(),
    };

    let lastPush = 0;
    let firstTokAt = 0;
    let tokCount = 0;
    const pushDelta = (addedToks = 0) => {
      if (addedToks > 0) {
        if (!firstTokAt) firstTokAt = Date.now();
        tokCount += addedToks;
        const dt = (Date.now() - firstTokAt) / 1000;
        if (dt >= 0.4 && tokCount >= 4) {
          task.tokS = Math.round((tokCount / dt) * 10) / 10;
          r.lastTokS = task.tokS;
        }
      }
      const now = Date.now();
      if (now - lastPush >= 150) {
        lastPush = now;
        this.notify();
      }
    };

    task.promise = (async () => {
      try {
        if (useLmx && r.lmx && r.lmxModel) {
          const out = await r.lmx.generate(
            {
              model: r.lmxModel,
              variant: r.lmxVariant,
              context: d.ctxSize,
              turbo: d.turbo !== false,
              maxTokens: maxTok,
              messages,
              onProgress: (read, total) => {
                task.prefillRead = read;
                task.prefillTotal = total;
                pushDelta(0);
              },
              onDelta: (delta) => {
                task.prefillRead = undefined;
                task.prefillTotal = undefined;
                if (delta.redo) task.output = delta.text;
                else if (delta.think) task.thinking += delta.text;
                else task.output += delta.text;
                pushDelta(delta.count ?? 0);
              },
            },
            abort.signal,
            300_000,
          );
          task.output = out.text;
          task.thinking = out.thinking;
          if (out.tokS && out.tokS > 0) {
            task.tokS = Math.round(out.tokS * 10) / 10;
            r.lastTokS = task.tokS;
          }
        } else {
          const out = await httpStreamChat(`${ep.baseUrl}/chat/completions`, {
            headers: ep.headers,
            body,
            timeoutMs: 240_000,
            signal: abort.signal,
            onDelta: (delta) => {
              if (delta.think) task.thinking += delta.text;
              else task.output += delta.text;
              pushDelta();
            },
          });
          task.output = out.text;
          task.thinking = out.thinking;
          if (out.tokS && out.tokS > 0) {
            task.tokS = Math.round(out.tokS * 10) / 10;
            r.lastTokS = task.tokS;
          }
        }
        task.status = 'done';
        task.finishedAt = Date.now();
      } catch (e) {
        if (task.status === 'running') {
          task.error = e instanceof Error ? e.message : String(e);
          task.status = 'error';
          task.finishedAt = Date.now();
        }
      } finally {
        this.notify();
      }
    })();

    this.tasks.set(id, task);
    if (this.tasks.size > 64) {
      const oldest = this.tasks.keys().next().value;
      if (oldest && this.tasks.get(oldest)?.status !== 'running') this.tasks.delete(oldest);
    }
    this.notify();
    return task;
  }

  async runDelegateTool(args: Record<string, string>, turnId: string): Promise<ToolResult> {
    if (!this.enabled) {
      return { ok: false, title: 'Multi-Device mode is off', text: 'Multi-Device mode is disabled in Settings → Devices.' };
    }
    const action = String(args.action ?? (args.task ? 'wait' : args.prompt ? 'start' : 'list')).trim().toLowerCase();

    if (action === 'list') {
      const summary = this.agentPromptSummary();
      const running = Array.from(this.tasks.values()).filter((t) => t.status === 'running');
      const lines = [
        summary ? `Loaded remote device agents:\n${summary}` : 'No remote device agents are currently loaded.',
        running.length
          ? `\nActive tasks:\n${running.map((t) => `- ${t.id} on ${t.deviceId} (${Math.round((Date.now() - t.startedAt) / 1000)}s): ${t.prompt}`).join('\n')}`
          : '',
      ].filter(Boolean).join('\n');
      return { ok: true, title: 'Checked remote devices', text: lines };
    }

    if (action === 'status') {
      const want = String(args.task ?? '').trim();
      const list = want && want !== 'all'
        ? want.split(',').map((k) => this.tasks.get(k.trim())).filter((t): t is DelegateTaskInternal => Boolean(t))
        : Array.from(this.tasks.values()).slice(-10);
      if (!list.length) return { ok: true, title: 'No device tasks', text: 'No remote device tasks have been started yet.' };
      const lines = list.map((t) => {
        const secs = (((t.finishedAt ?? Date.now()) - t.startedAt) / 1000).toFixed(1);
        if (t.status === 'running') return `[${t.id}] RUNNING on ${t.deviceId} (${t.model}, ${secs}s): ${t.prompt}`;
        if (t.status === 'error') return `[${t.id}] ERROR on ${t.deviceId} (${secs}s): ${t.error}`;
        return `[${t.id}] DONE on ${t.deviceId} (${t.model}, ${secs}s):\n${t.output}`;
      });
      return { ok: true, title: 'Checked device task status', text: lines.join('\n\n') };
    }

    if (action === 'start') {
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) return { ok: false, title: 'Missing prompt', text: 'Provide a prompt for the remote device agent.' };
      const d = this.findReadyDevice(args.device);
      if (!d) {
        const avail = this.agentPromptSummary();
        return {
          ok: false,
          title: 'Device not loaded',
          text: `No loaded remote device matched "${args.device ?? ''}".\n${avail || 'Load a device in Settings → Devices first.'}`,
        };
      }
      const maxTok = Number(args.max_tokens) || undefined;
      const task = this.startBackgroundTask(turnId, d, prompt, args.system, maxTok);
      return {
        ok: true,
        title: `Started ${task.id} on ${d.name}`,
        text: `Started background task ${task.id} on ${d.id} ("${d.name}", model: ${task.model}). You can continue working or start tasks on other devices right now, then call delegate(action="wait", task="${task.id}") (or task="all") to collect the result.`,
      };
    }

    if (action === 'wait' || action === 'collect') {
      const want = String(args.task ?? 'all').trim();
      const ids = want === 'all' || !want
        ? Array.from(this.tasks.values()).filter((t) => t.turnId === turnId).map((t) => t.id)
        : want.split(',').map((s) => s.trim()).filter(Boolean);
      const targets = ids.map((k) => this.tasks.get(k)).filter((t): t is DelegateTaskInternal => Boolean(t));
      if (!targets.length) {
        return { ok: false, title: 'No matching tasks', text: `No tasks found for "${want}".` };
      }
      const timeoutSec = Math.max(5, Math.min(280, Number(args.timeout) || 180));
      await this.waitForTasks(targets, timeoutSec);
      const sections = targets.map((t) => {
        const secs = (((t.finishedAt ?? Date.now()) - t.startedAt) / 1000).toFixed(1);
        if (t.status === 'done') return `=== ${t.id} · ${t.deviceName} (${t.model}, ${secs}s) ===\n${t.output}`;
        if (t.status === 'error') return `=== ${t.id} · ${t.deviceName} ERROR (${secs}s) ===\n${t.error}`;
        return `=== ${t.id} · ${t.deviceName} STILL RUNNING (${secs}s) ===\nStill running in background; call delegate(action="wait", task="${t.id}") again later.`;
      });
      const doneCount = targets.filter((t) => t.status === 'done').length;
      return {
        ok: doneCount > 0 || targets.every((t) => t.status !== 'error'),
        title: `Collected ${doneCount}/${targets.length} device ${targets.length === 1 ? 'result' : 'results'}`,
        text: sections.join('\n\n'),
      };
    }

    if (action === 'ask' || action === 'run') {
      const prompt = String(args.prompt ?? '').trim();
      if (!prompt) return { ok: false, title: 'Missing prompt', text: 'Provide a prompt for the remote device agent.' };
      const d = this.findReadyDevice(args.device);
      if (!d) {
        const avail = this.agentPromptSummary();
        return {
          ok: false,
          title: 'Device not loaded',
          text: `No loaded remote device matched "${args.device ?? ''}".\n${avail || 'Load a device in Settings → Devices first.'}`,
        };
      }
      const maxTok = Number(args.max_tokens) || undefined;
      const task = this.startBackgroundTask(turnId, d, prompt, args.system, maxTok);
      const timeoutSec = Math.max(5, Math.min(280, Number(args.timeout) || 180));
      await this.waitForTasks([task], timeoutSec);
      const secs = (((task.finishedAt ?? Date.now()) - task.startedAt) / 1000).toFixed(1);
      if (task.status === 'done') {
        return { ok: true, title: `${d.name} · ${task.id} (${secs}s)`, text: `[${d.name} · ${task.model} · ${secs}s]\n${task.output}` };
      }
      if (task.status === 'error') {
        return { ok: false, title: `${d.name} · ${task.id} failed`, text: task.error ?? 'Remote device error' };
      }
      return {
        ok: false,
        title: `${d.name} · ${task.id} still running`,
        text: `Task ${task.id} is still running after ${timeoutSec}s. Call delegate(action="wait", task="${task.id}") to collect it.`,
      };
    }

    return { ok: false, title: 'Unknown delegate action', text: `Unknown action "${action}". Use start, wait, status, ask, or list.` };
  }

  hasActiveRemote(): boolean {
    for (const d of this.devices) {
      if (d.type !== 'ssh') continue;
      const r = this.rt.get(d.id);
      if (!r) continue;
      if (r.status === 'loaded' || r.status === 'busy' || r.status === 'loading' || r.status === 'downloading' || r.lmx || r.tunnel || r.dlCtrl) {
        return true;
      }
    }
    return false;
  }

  async shutdownAll(): Promise<void> {
    this.stopping = true;
    for (const t of this.tasks.values()) {
      if (t.status === 'running') t.abort.abort();
    }
    const jobs: Promise<unknown>[] = [];
    for (const d of this.devices) {
      const r = this.rt.get(d.id);
      if (!r) continue;
      if (r.dlCtrl) {
        const ctrl = r.dlCtrl;
        r.dlCtrl = null;
        ctrl.abort.abort();
        try { ctrl.req?.destroy(); } catch {}
        try { ctrl.proc?.kill(); } catch {}
        r.download = null;
        if (d.type === 'ssh') jobs.push(this.cleanupIncompleteDownload(d, ctrl));
      }
      const needsRemoteStop = d.type === 'ssh' && d.ssh && (
        r.status === 'loaded' || r.status === 'busy' || r.status === 'loading' || r.lmx !== null || r.tunnel !== null
      );
      if (r.lmx) {
        const cli = r.lmx;
        r.lmx = null;
        r.lmxModel = null;
        r.lmxVariant = null;
        cli.stop();
      }
      if (r.tunnel) {
        try { r.tunnel.kill(); } catch {}
        r.tunnel = null;
      }
      r.loadedModel = null;
      if (needsRemoteStop && d.ssh) {
        const killCmd = [
          'for p in $(pgrep -f "lmx-engine serve" 2>/dev/null); do [ "$p" != "$$" ] && [ "$p" != "$PPID" ] && kill "$p" 2>/dev/null || true; done',
          `for p in $(pgrep -f "llama-server.*--port[= ]${d.ssh.remotePort}" 2>/dev/null); do [ "$p" != "$$" ] && [ "$p" != "$PPID" ] && kill "$p" 2>/dev/null || true; done`,
        ].join('\n');
        jobs.push(runSshCommand(d.ssh, killCmd, 5000).catch(() => undefined));
      }
    }
    if (jobs.length) await Promise.allSettled(jobs);
  }

  dispose(): void {
    this.stopping = true;
    for (const t of this.tasks.values()) {
      if (t.status === 'running') t.abort.abort();
    }
    for (const r of this.rt.values()) {
      if (r.dlCtrl) {
        r.dlCtrl.abort.abort();
        try { r.dlCtrl.req?.destroy(); } catch {}
        try { r.dlCtrl.proc?.kill(); } catch {}
        r.dlCtrl = null;
      }
      if (r.lmx) {
        r.lmx.stop();
        r.lmx = null;
      }
      if (r.tunnel) {
        try { r.tunnel.kill(); } catch {}
        r.tunnel = null;
      }
    }
  }
}
