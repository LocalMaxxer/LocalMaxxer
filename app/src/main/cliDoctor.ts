import { execFile } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
import type { StatusInfo } from './controlTypes';
import { clean, paint, size, System } from './cliIo';
import type { Ctx } from './cli';

export interface Check {
  name: string;
  status: 'ok' | 'warn' | 'fail';
  detail: string;
  hint: string | null;
}

/** Whether what listens on the port answers like the LocalMaxxer API. */
const answers = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/v1/models', timeout: 2000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d: string) => (body = (body + d).slice(0, 100000)));
      res.on('end', () => resolve(res.statusCode === 200 && /qwen4-35b-a3b|lfm2\.5-8b-a1b|deepseek-v4\.1-flash/.test(body)));
    });
    req.on('timeout', () => req.destroy());
    req.on('error', () => resolve(false));
    req.on('close', () => resolve(false));
  });

export const system = (engine: () => string): System => ({
  engine,
  folder(dir) {
    let at = dir;
    while (!fs.existsSync(at) && path.dirname(at) !== at) at = path.dirname(at);
    let writable = true;
    try {
      if (!fs.statSync(at).isDirectory()) writable = false;
      else fs.accessSync(at, fs.constants.W_OK);
    } catch {
      writable = false;
    }
    try {
      const s = fs.statfsSync(at);
      return { writable, free: Number(s.bavail) * Number(s.bsize) };
    } catch {
      return { writable, free: null };
    }
  },
  port: (port) =>
    new Promise((resolve) => {
      const server = net.createServer();
      server.once('error', () => void answers(port).then((ours) => resolve(ours ? 'api' : 'taken')));
      server.listen(port, '127.0.0.1', () => server.close(() => resolve('free')));
    }),
  probe: (exe, modelsDir, ms) =>
    new Promise((resolve, reject) => {
      execFile(exe, ['probe'], { timeout: ms, windowsHide: true, maxBuffer: 16 << 20, env: { ...process.env, LMX_MODELS: modelsDir } }, (err, stdout, stderr) => {
        if (err) return reject(new Error(err.killed ? `no answer within ${ms / 1000} seconds` : stderr.trim().split('\n').pop() || err.message));
        try {
          resolve(JSON.parse(stdout.trim().split('\n').pop() ?? '') as Record<string, unknown>);
        } catch {
          reject(new Error('its answer could not be read'));
        }
      });
    }),
});

export async function doctor(c: Ctx): Promise<number> {
  const sys = c.d.system;
  const checks: Check[] = [];
  const add = (name: string, status: Check['status'], detail: string, hint: string | null = null) => checks.push({ name, status, detail: clean(detail), hint });
  let status: StatusInfo | null = null;
  try {
    status = await (await c.link()).run('status', {});
  } catch (e) {
    add('Control', 'fail', (e as Error).message, 'Close LocalMaxxer and other lmx commands, then try again.');
  }

  let engine: string | null = null;
  try {
    const exe = sys.engine();
    if (fs.existsSync(exe) && fs.statSync(exe).isFile()) engine = exe;
    add('Engine', engine ? 'ok' : 'fail', engine ? exe : `missing at ${exe}`, engine ? null : 'Run the installer again.');
  } catch (e) {
    add('Engine', 'fail', (e as Error).message, 'Run the installer again.');
  }

  if (status) {
    const dir = sys.folder(status.modelsDir);
    const free = dir.free === null ? 'free space unknown' : `${size(dir.free)} free`;
    if (!dir.writable) add('Models', 'fail', `${status.modelsDir} is not writable`, 'Choose another folder with lmx settings set modelsDir <folder>.');
    else if (dir.free !== null && dir.free < 6e9) add('Models', 'warn', `${status.modelsDir}, ${free}`, 'The smallest chat model needs about 6 GB.');
    else add('Models', 'ok', `${status.modelsDir}, ${free}`);

    add('App', 'ok', status.app ? 'running' : 'not running, lmx does the work itself');

    const { port, state, owner } = status.api;
    const used = await sys.port(port);
    if (state === 'on' || state === 'starting') add('API port', 'ok', `${port} is used by the local API${owner ? ` run by ${owner}` : ''}`);
    else if (used === 'free') add('API port', 'ok', `${port} is free`);
    else if (used === 'api') add('API port', 'warn', `${port} is used by a LocalMaxxer API that was started outside the app and lmx`, 'Stop it, or choose another port with lmx launch --port N.');
    else add('API port', 'fail', `${port} is taken by another program`, 'Stop that program, or choose another port with lmx launch --port N.');
  }

  if (engine) {
    try {
      const r = (await sys.probe(engine, status?.modelsDir ?? '', 30000)) as { hw?: { gpus?: { index?: number; name?: string; usable_vram_gb?: number }[]; primary_gpu?: number | null; gpu_error?: string | null; ram?: { total_gb?: number } } };
      const gpu = r.hw?.gpus?.find((g) => g.index === r.hw?.primary_gpu) ?? r.hw?.gpus?.[0];
      const ram = r.hw?.ram?.total_gb ? `, ${Math.round(r.hw.ram.total_gb)} GB RAM` : '';
      if (gpu) add('Probe', 'ok', `${gpu.name}${gpu.usable_vram_gb ? `, ${gpu.usable_vram_gb.toFixed(1)} GB usable` : ''}${ram}`);
      else add('Probe', 'warn', `no graphics card found${r.hw?.gpu_error ? `: ${r.hw.gpu_error}` : ''}${ram}`, 'Install the Vulkan driver of your graphics card.');
    } catch (e) {
      add('Probe', 'fail', `the engine does not run: ${(e as Error).message}`, 'Run the installer again.');
    }
  }

  const failed = checks.some((x) => x.status === 'fail');
  const color = { ok: 32, warn: 33, fail: 31 };
  c.show({ ok: !failed, checks }, () => checks.map((x) => `${paint(c.d.color, color[x.status], x.status.padEnd(4))}  ${x.name.padEnd(8)}  ${x.detail}${x.hint ? `. ${x.hint}` : ''}`));
  return failed ? 1 : 0;
}
