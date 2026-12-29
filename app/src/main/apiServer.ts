import { spawn, ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';

export interface ApiStatus {
  state: 'off' | 'starting' | 'on' | 'error';
  error: string | null;
  url: string;
}

const apiPort = (): number => {
  const n = Number(process.env.LMX_API_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : 8787;
};

export class ApiServer extends EventEmitter {
  private child: ChildProcess | null = null;
  private closed: Promise<void> = Promise.resolve();
  private stopped: Promise<void> = Promise.resolve();
  private run = 0;
  status: ApiStatus = { state: 'off', error: null, url: `http://127.0.0.1:${apiPort()}/v1` };

  private set(state: ApiStatus['state'], error: string | null = null): void {
    this.status = { ...this.status, state, error };
    this.emit('status', this.status);
  }

  async start(exe: string, env: Record<string, string>): Promise<void> {
    const gone = this.stop();
    const run = this.run;
    this.set('starting');
    await gone;
    if (run !== this.run) return;
    if (!fs.existsSync(exe)) return this.set('error', `Engine not found at ${exe}.`);
    const child = spawn(exe, ['api', '--port', String(apiPort()), '--parent-pid', String(process.pid)], { stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: { ...process.env, ...env } });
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
