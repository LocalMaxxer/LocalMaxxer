import { spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as net from 'node:net';

export interface ApiStatus {
  state: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
  url: string;
  /** Why the port is not the usual one. */
  note: string | null;
}

const DEFAULT_PORT = 8787;

const asPort = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v > 0 && v < 65536 ? v : null);
/** The port the user insists on, if any. */
const fixedPort = (): number | null => asPort(Number(process.env.LMX_API_PORT));
const urlOf = (port: number): string => `http://127.0.0.1:${port}/v1`;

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

const isFree = async (port: number): Promise<boolean> => !(await answers(port)) && (await tryBind(port)) !== null;

async function otherPort(): Promise<number | null> {
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 20; port++) if (await isFree(port)) return port;
  return tryBind(0);
}

export class ApiServer extends EventEmitter {
  private child: ChildProcess | null = null;
  private closed: Promise<void> = Promise.resolve();
  private stopped: Promise<void> = Promise.resolve();
  private run = 0;
  status: ApiStatus = { state: 'off', error: null, url: urlOf(fixedPort() ?? DEFAULT_PORT), note: null };

  private set(state: ApiStatus['state'], error: string | null = null): void {
    this.status = { ...this.status, state, error };
    this.emit('status', this.status);
  }

  /** `saved` is the port from the app's settings. Another choice is told with a `port` event. */
  async start(exe: string, env: Record<string, string>, saved?: number): Promise<void> {
    const gone = this.stop();
    const run = this.run;
    this.status = { ...this.status, note: null };
    this.set('starting');
    await gone;
    if (run !== this.run) return;
    if (!fs.existsSync(exe)) return this.set('error', `Engine not found at ${exe}.`);
    const fixed = fixedPort();
    const wanted = fixed ?? asPort(saved) ?? DEFAULT_PORT;
    const free = await isFree(wanted);
    if (run !== this.run) return;
    if (!free && fixed !== null) return this.set('error', `Port ${fixed}, set by LMX_API_PORT, is in use by another program.`);
    const port = free ? wanted : await otherPort();
    if (run !== this.run) return;
    if (port === null) return this.set('error', 'No free port was found.');
    const expected = asPort(saved) ?? DEFAULT_PORT;
    let note: string | null = null;
    if (port !== expected) {
      const why = fixed !== null ? `The API runs on port ${port}, set by LMX_API_PORT.` : `Port ${expected} is in use by another program, so the API runs on port ${port}.`;
      note = `${why} If you added it to opencode, click "Add to opencode" again.`;
    } else if (fixed === null && port !== DEFAULT_PORT) note = `The API runs on port ${port}, saved in the app settings.`;
    this.status = { ...this.status, url: urlOf(port), note };
    if (fixed === null && port !== saved) this.emit('port', port);
    const child = spawn(exe, ['api', '--port', String(port), '--parent-pid', String(process.pid)], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, ...env } });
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
        done(up || !said || said.startsWith('[info]') ? `The API process exited (code ${code ?? signal}).` : said);
      });
    });
  }

  /** Resolves when the engine is gone, or after 5 seconds if it cannot be killed. */
  stop(): Promise<void> {
    this.run += 1;
    const child = this.child;
    this.child = null;
    if (this.status.state !== 'off') this.set('off');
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
