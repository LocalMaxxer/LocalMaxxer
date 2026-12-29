import type { Opencode } from './cliConnect';
import type { ControlLink } from './controlTypes';

export class Failure extends Error {}
export class UsageError extends Error {}
export class Interrupted extends Error {}

export interface System {
  engine(): string;
  folder(dir: string): { writable: boolean; free: number | null };
  port(port: number): Promise<'free' | 'api' | 'taken'>;
  probe(engine: string, modelsDir: string, ms: number): Promise<Record<string, unknown>>;
}

export interface Deps {
  write(text: string): void;
  error(text: string): void;
  /** True when there is a person to ask: stdin and stdout are both terminals. */
  tty: boolean;
  color: boolean;
  env: NodeJS.ProcessEnv;
  cwd: string;
  version: string;
  open(): Promise<ControlLink>;
  ask(question: string): Promise<string>;
  onInterrupt(fn: () => void): () => void;
  sleep(ms: number): Promise<void>;
  system: System;
  opencode(): Opencode;
}

/** Runs a request that Ctrl+C can stop. `after` reads back what really happened and says it. */
export async function cancellable<T>(d: Deps, run: (signal: AbortSignal) => Promise<T>, after?: () => Promise<string>): Promise<T> {
  const abort = new AbortController();
  const off = d.onInterrupt(() => abort.abort());
  try {
    const result = await run(abort.signal);
    if (!abort.signal.aborted) return result;
  } catch (e) {
    if (!abort.signal.aborted) throw e;
  } finally {
    off();
  }
  if (after) d.error(`${await after().catch(() => 'Stopped, but what happened could not be read back')}.\n`);
  throw new Interrupted();
}

export const clean = (s: unknown): string => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, '');

export const sentence = (s: string): string => {
  const t = clean(s.replace(/\s*\n\s*/g, ' ')).trim();
  return /[.!?]$/.test(t) ? t : `${t}.`;
};

export const size = (n: number): string => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : n > 0 ? `${Math.max(1, Math.round(n / 1e3))} KB` : '0 MB');

export const paint = (on: boolean, code: number, s: string): string => (on ? `\x1b[${code}m${s}\x1b[0m` : s);

export function table(rows: string[][]): string[] {
  const width: number[] = [];
  for (const r of rows) r.forEach((c, i) => (width[i] = Math.max(width[i] ?? 0, c.length)));
  return rows.map((r) => r.map((c, i) => (i === r.length - 1 ? c : c.padEnd(width[i]))).join('  ').trimEnd());
}
