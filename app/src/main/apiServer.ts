import { execFile, spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';
import { fixedPort, writeAtomic } from './settings';

export interface ApiStatus {
  state: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
  url: string;
  /** Why the port is not the usual one. */
  note: string | null;
}

export interface ApiOptions {
  port: number;
  model?: string;
  /** The version of `model`. */
  variant?: string;
  context?: number;
  idleMins?: number;
  /** What the settings chose and nobody asked for: only the version, or the model and its version. */
  auto?: 'variant' | 'model';
  /** The port is only a wish: another one is taken and told with a `port` event if it is in use. */
  move?: boolean;
}

interface ApiRecord extends ApiOptions {
  pid: number;
  mark: string;
}

const DEFAULT_PORT = 8787;
export const urlOf = (port: number): string => `http://127.0.0.1:${port}/v1`;

/** Binds the port for a moment. Returns the port, or null if that failed. */
const tryBind = (port: number): Promise<number | null> =>
  new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(null));
    s.listen({ port, host: '127.0.0.1', exclusive: true }, () => {
      const got = (s.address() as net.AddressInfo).port;
      s.close(() => resolve(got));
    });
  });

/** A program listening on every address does not stop the bind on macOS and Windows, but it answers. */
const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    const done = (yes: boolean) => {
      s.destroy();
      resolve(yes);
    };
    s.setTimeout(500, () => done(false));
    s.once('connect', () => done(true));
    s.once('error', () => done(false));
  });

export const isFree = async (port: number): Promise<boolean> => !(await answers(port)) && (await tryBind(port)) !== null;

async function otherPort(): Promise<number | null> {
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) if (await isFree(port)) return port;
  return tryBind(0);
}

const START_MS = 60_000;
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** What tells a process from a later one with the same pid: its start time and command line. */
async function markOf(pid: number): Promise<string | null> {
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8');
      const f = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
      return f[0] === 'Z' || f[0] === 'X' ? null : `${f[19]} ${fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replace(/\0/g, ' ').trim()}`;
    } catch {
      return null;
    }
  }
  const [cmd, args] = process.platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `$p = Get-CimInstance Win32_Process -Filter "ProcessId=${pid}"; if ($p) { "$($p.CreationDate.ToFileTimeUtc()) $($p.CommandLine)" }`]]
    : ['/bin/ps', ['-ww', '-o', 'lstart=,command=', '-p', String(pid)]];
  return new Promise((resolve) => execFile(cmd, args, { timeout: 15_000, windowsHide: true, env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' } }, (e, out) => resolve(e ? null : out.trim() || null)));
}

const ours = async (r: ApiRecord): Promise<boolean> => (await markOf(r.pid)) === r.mark;

export async function taken(port: number): Promise<string> {
  const next = (await otherPort()) ?? 18787;
  return `Port ${port}${port === fixedPort() ? ', set by LMX_API_PORT,' : ''} is in use by another program. Pick another one, for example: lmx launch --port ${next}, or for good: lmx settings set localApiPort ${next}`;
}

function explain(said: string, port: number): string {
  if (!/^cannot bind/.test(said)) return said;
  if (/os error (98|48|10048)\b/.test(said)) return `Port ${port} is in use by another program. Pick another one with lmx launch --port N`;
  if (/os error (13|10013)\b/.test(said)) return `LocalMaxxer may not use port ${port}. Pick another one, for example: lmx launch --port 8788`;
  return said;
}

/** The engine as an API server: a child of the app, or on its own (`alone`) when `lmx` starts it. */
export class ApiServer extends EventEmitter {
  private child: ChildProcess | null = null;
  private record: ApiRecord | null = null;
  /** The process of `record` if it was started here, which needs no guess whether it is still the same. */
  private born: ChildProcess | null = null;
  private options: ApiOptions | null = null;
  private closed: Promise<void> = Promise.resolve();
  private stopped: Promise<void> = Promise.resolve();
  private watching: NodeJS.Timeout | null = null;
  private run = 0;
  private now: { state: ApiStatus['state']; error: string | null } = { state: 'off', error: null };

  private note: string | null = null;

  /** `savedPort` is the port from the settings. */
  constructor(private savedPort: () => number, private files: { record: () => string; log: () => string }) {
    super();
  }

  get status(): ApiStatus {
    return { ...this.now, url: urlOf(this.options?.port ?? fixedPort() ?? this.savedPort()), note: this.note };
  }

  /** What runs or starts now. */
  get running(): { options: ApiOptions; alone: boolean } | null {
    return this.options && (this.now.state === 'on' || this.now.state === 'starting') ? { options: this.options, alone: !!this.record } : null;
  }

  private set(state: ApiStatus['state'], error: string | null = null): void {
    this.now = { state, error };
    this.emit('status', this.status);
  }

  async settled(): Promise<ApiStatus> {
    while (this.now.state === 'starting') await wait(50);
    return this.status;
  }

  async start(exe: string, env: Record<string, string>, options: ApiOptions, alone = false): Promise<void> {
    const gone = this.stop();
    const run = this.run;
    this.options = { ...options };
    this.note = null;
    this.set('starting');
    await gone;
    if (run !== this.run) return;
    if (!fs.existsSync(exe)) return this.set('error', `Engine not found at ${exe}.`);
    const free = await isFree(options.port);
    if (run !== this.run) return;
    const fixed = fixedPort();
    if (!free && (!options.move || fixed !== null)) {
      const why = await taken(options.port);
      if (run === this.run) this.set('error', why);
      return;
    }
    const port = free ? options.port : await otherPort();
    if (run !== this.run) return;
    if (port === null) return this.set('error', 'No free port was found.');
    const expected = this.savedPort();
    if (options.move && port !== expected) {
      const why = fixed !== null ? `The API runs on port ${port}, set by LMX_API_PORT.` : `Port ${expected} is in use by another program, so the API runs on port ${port}.`;
      this.note = `${why} If you added it to opencode, click "Add to opencode" again.`;
    } else if (options.move && fixed === null && port !== DEFAULT_PORT) this.note = `The API runs on port ${port}, saved in the app settings.`;
    options = this.options = { ...options, port };
    if (options.move && fixed === null && port !== expected) this.emit('port', port);
    const { model, variant, context, idleMins } = options;
    const args = ['api', '--port', String(port), ...(model ? ['--model', model] : []), ...(model && variant ? ['--variant', variant] : []), ...(context ? ['--context', String(context)] : []), ...(idleMins !== undefined ? ['--idle-mins', String(idleMins)] : [])];
    const full: NodeJS.ProcessEnv = { ...process.env, ...env };
    delete full.ELECTRON_RUN_AS_NODE;
    if (alone) return this.startAlone(exe, args, full, run, options);
    const child = spawn(exe, [...args, '--parent-pid', String(process.pid)], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: full });
    this.child = child;
    let last = '';
    let rest = '';
    let up = false;
    child.stderr?.on('data', (d: Buffer) => {
      const lines = (rest + d.toString('utf8')).split('\n');
      rest = lines.pop() ?? '';
      for (const line of lines.map((l) => l.trim()).filter(Boolean)) {
        last = line;
        this.emit('log', line);
        if (run === this.run && line.includes('api listening on')) {
          up = true;
          this.set('on');
        }
      }
    });
    this.closed = new Promise((resolve) => {
      const done = (why: string) => {
        if (this.child === child) this.child = null;
        if (run === this.run) {
          this.run += 1;
          this.set('error', why);
        }
        resolve();
      };
      child.on('error', (err) => done(String(err)));
      child.on('close', (code, signal) => {
        const said = rest.trim() || last;
        done(up || !said || said.startsWith('[info]') ? `The API process exited (code ${code ?? signal}).` : explain(said, port));
      });
    });
  }

  private async startAlone(exe: string, args: string[], env: NodeJS.ProcessEnv, run: number, options: ApiOptions): Promise<void> {
    let over: string | null = null;
    let child: ChildProcess;
    try {
      const log = fs.openSync(this.files.log(), 'w', 0o600);
      try {
        child = spawn(exe, args, { detached: true, stdio: ['ignore', log, log], windowsHide: true, env });
      } finally {
        fs.closeSync(log);
      }
    } catch (e) {
      return this.set('error', `The API could not start: ${(e as Error).message}`);
    }
    child.on('error', (e) => (over = String(e)));
    child.on('exit', (code, signal) => (over = `The API process exited (code ${code ?? signal}).`));
    child.unref();
    const pid = child.pid;
    const mark = pid ? await markOf(pid) : null;
    const record = pid && mark ? { ...options, pid, mark } : null;
    const kill = () => {
      try {
        child.kill('SIGKILL');
      } catch {
      }
    };
    if (record && !over) {
      try {
        writeAtomic(this.files.record(), JSON.stringify(record, null, 2));
      } catch (e) {
        kill();
        if (run === this.run) this.set('error', `The API could not start: ${(e as Error).message}`);
        return;
      }
    }
    if (run !== this.run) {
      kill();
      return this.forget(record);
    }
    this.record = record;
    this.born = child;
    const began = Date.now();
    for (;;) {
      const said = this.said();
      if (run !== this.run) return;
      if (over) {
        const last = said.at(-1);
        this.end(run, record, last && !last.startsWith('[info]') ? explain(last, options.port) : over);
        return;
      }
      if (record && said.some((l) => l.includes('api listening on'))) break;
      if (Date.now() > began + (pid && !mark ? 1000 : START_MS)) {
        kill();
        this.end(run, record, pid && !mark ? 'The API process could not be identified, so it was stopped.' : 'The API did not start in time.');
        return;
      }
      await wait(50);
    }
    const settled = await markOf(record!.pid);
    if (run !== this.run) return;
    if (settled && settled !== record!.mark) {
      record!.mark = settled;
      writeAtomic(this.files.record(), JSON.stringify(record, null, 2));
    }
    this.set('on');
    this.watch(run);
  }

  private said(): string[] {
    try {
      return fs.readFileSync(this.files.log(), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  private end(run: number, record: ApiRecord | null, why: string): void {
    this.forget(record);
    if (run !== this.run) return;
    this.run += 1;
    this.record = null;
    this.born = null;
    this.set('error', why);
  }

  private forget(record: ApiRecord | null): void {
    if (record && this.saved()?.mark === record.mark) fs.rmSync(this.files.record(), { force: true });
  }

  private saved(): ApiRecord | null {
    try {
      const r = JSON.parse(fs.readFileSync(this.files.record(), 'utf8')) as ApiRecord;
      return r && Number.isInteger(r.pid) && r.pid > 1 && typeof r.mark === 'string' && r.mark && Number.isInteger(r.port) ? r : null;
    } catch {
      return null;
    }
  }

  /** The server an earlier `lmx` started, if it still lives. Changes nothing. */
  async find(): Promise<ApiOptions | null> {
    const r = this.saved();
    return r && (await ours(r)) ? r : null;
  }

  /** Takes over the server an earlier `lmx` started. */
  async adopt(): Promise<boolean> {
    if (this.running) return true;
    const run = this.run;
    const r = this.saved();
    const lives = !!r && (await ours(r));
    if (run !== this.run || this.running) return !!this.running;
    if (!r || !lives) {
      this.forget(r);
      return false;
    }
    this.record = r;
    this.note = null;
    this.options = { port: r.port, model: r.model, variant: r.variant, context: r.context, idleMins: r.idleMins, auto: r.auto };
    this.set('on');
    this.watch(run);
    return true;
  }

  private watch(run: number): void {
    if (this.watching) clearInterval(this.watching);
    this.watching = setInterval(() => {
      const r = this.record;
      if (run !== this.run || !r) return;
      try {
        process.kill(r.pid, 0);
      } catch {
        this.end(run, r, 'The API process ended.');
      }
    }, 2000);
    this.watching.unref();
  }

  /** Lets go without stopping a server that runs on its own. */
  leave(): Promise<void> {
    if (!this.record) return this.stop();
    this.run += 1;
    this.record = null;
    this.born = null;
    this.options = null;
    this.now = { state: 'off', error: null };
    if (this.watching) clearInterval(this.watching);
    return Promise.resolve();
  }

  private async stopRecord(r: ApiRecord, born: ChildProcess | null): Promise<void> {
    const began = Date.now();
    let sent = 0;
    while (Date.now() < began + 5000) {
      if (born ? born.exitCode !== null || born.signalCode !== null : !(await ours(r))) return this.forget(r);
      if (!sent || (sent === 1 && Date.now() > began + 3000)) {
        try {
          process.kill(r.pid, sent ? 'SIGKILL' : 'SIGTERM');
        } catch {
        }
        sent += 1;
      }
      await wait(50);
    }
  }

  /** Resolves when the engine is gone, or after 5 seconds if it cannot be killed. */
  stop(): Promise<void> {
    this.run += 1;
    const child = this.child;
    const record = this.record;
    const born = this.born;
    this.child = null;
    this.record = null;
    this.born = null;
    this.options = null;
    this.note = null;
    if (this.watching) clearInterval(this.watching);
    if (this.now.state !== 'off') this.set('off');
    if (record) return (this.stopped = this.stopRecord(record, born));
    if (!child) return this.stopped;
    child.kill();
    const hard = setTimeout(() => child.kill('SIGKILL'), 3000);
    this.stopped = new Promise((resolve) => {
      const limit = setTimeout(resolve, 5000);
      void this.closed.then(() => {
        clearTimeout(hard);
        clearTimeout(limit);
        resolve();
      });
    });
    return this.stopped;
  }
}
