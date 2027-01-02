import { spawn } from 'node:child_process';
import * as path from 'node:path';

const LANGS: Record<string, string> = { uz: 'uz-Latn', 'uz-cyrl': 'uz-Cyrl', 'uz-ru': 'uz-Latin-Russian' };
const LIMIT_MS = 80_000;

interface Word {
  text: string;
}

export const isTiny = (variant: unknown): boolean => variant === 'uz';

export function transcribe(exe: string, models: string, pcm: Buffer, lang: string): Promise<{ text: string; lang: string; ms: number }> {
  const dir = path.join(models, 'whisper', 'uz');
  const t0 = Date.now();
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [path.join(dir, 'uz.tzf'), path.join(dir, 'silero_vad.onnx'), LANGS[lang] ?? LANGS.uz, '4'], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const out: Buffer[] = [];
    let err = '';
    const timer = setTimeout(() => child.kill(), LIMIT_MS);
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    child.stdin.on('error', () => {});
    child.on('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(err.trim() || 'TinyASR stopped before it was done.'));
      try {
        const r = JSON.parse(Buffer.concat(out).toString('utf8')) as { lang: string; pieces: Word[][] };
        resolve({ text: r.pieces.flat().map((w) => w.text).join(' ').trim(), lang: r.lang, ms: Date.now() - t0 });
      } catch (e) {
        reject(e);
      }
    });
    child.stdin.end(pcm);
  });
}
