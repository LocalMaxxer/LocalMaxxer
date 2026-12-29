import type { ModelRow } from './controlTypes';
import { clean, Failure, UsageError } from './cliIo';

const VALUES = ['output', 'model', 'variant', 'context', 'port', 'idle', 'name'];
const SWITCHES = ['yes', 'no-tui', 'plan', 'status', 'stop', 'write', 'check', 'background', 'help', 'version'];
const SHORT: Record<string, string> = { '-h': '--help', '-V': '--version', '-y': '--yes' };

export interface Args {
  pos: string[];
  flags: Record<string, string | true>;
}

export function parseArgs(argv: string[]): Args {
  const out: Args = { pos: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = SHORT[argv[i]] ?? argv[i];
    if (a === '--') {
      out.pos.push(...argv.slice(i + 1));
      break;
    }
    if (a.length < 2 || !a.startsWith('-') || /^-\d/.test(a)) {
      out.pos.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq < 0 ? undefined : eq);
    if (a.startsWith('--') && VALUES.includes(name)) {
      const value = eq < 0 ? argv[++i] : a.slice(eq + 1);
      if (value === undefined || value === '' || (eq < 0 && value.startsWith('--'))) throw new UsageError(`--${name} needs a value`);
      out.flags[name] = value;
    } else if (a.startsWith('--') && SWITCHES.includes(name) && eq < 0) out.flags[name] = true;
    else throw new UsageError(`Unknown option ${clean(a)}`);
  }
  return out;
}

export function parseContext(s: string): number {
  const m = /^(\d+)([km])?$/i.exec(s.trim());
  const n = m ? Number(m[1]) * (m[2]?.toLowerCase() === 'k' ? 1024 : m[2] ? 1024 * 1024 : 1) : NaN;
  if (!(n >= 2048 && n <= 1 << 20)) throw new UsageError(`The context size must be like 32k, 64k, 128k or a number from 2048 to 1048576, not "${clean(s)}"`);
  return n;
}

export function parseNumber(s: string, name: string, min: number, max: number): number {
  const n = /^\d+$/.test(s.trim()) ? Number(s) : NaN;
  if (!(n >= min && n <= max)) throw new UsageError(`${name} must be a number from ${min} to ${max}, not "${clean(s)}"`);
  return n;
}

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1] + 1, row[j] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

export function closest(word: string, list: string[]): string | null {
  const w = word.toLowerCase();
  const best = list.map((s) => [distance(w, s.toLowerCase()), s] as const).sort((a, b) => a[0] - b[0])[0];
  return best && best[0] <= Math.max(1, Math.min(3, Math.floor(w.length / 2))) ? best[1] : null;
}

export function unknownWord(what: string, word: string, list: string[]): string {
  const near = closest(word, list);
  return `Unknown ${what} "${clean(word)}"${near ? `, did you mean "${clean(near)}"?` : `; use one of ${list.map(clean).join(', ')}`}`;
}

const ids = (rows: ModelRow[]): string[] => [...new Set(rows.map((r) => r.model))];
const lower = (s: string | null): string => (s ?? '').toLowerCase();

/** All rows of the one model that `name` stands for: its id, an imported model's name, or an unambiguous start of either unless `exact`. */
export function findModel(rows: ModelRow[], name: string, exact = false): ModelRow[] {
  const n = name.toLowerCase();
  const by = (test: (s: string) => boolean) => ids(rows.filter((r) => test(lower(r.model)) || (r.kind === 'imported' && test(lower(r.label)))));
  let found = by((s) => s === n);
  if (!found.length && !exact) found = by((s) => s.startsWith(n));
  if (found.length === 1) return rows.filter((r) => r.model === found[0]);
  if (found.length) throw new Failure(`"${clean(name)}" matches several models: ${found.map(clean).join(', ')}`);
  const starts = exact ? by((s) => s.startsWith(n)) : [];
  if (starts.length) throw new Failure(`Give the full name here: ${starts.map(clean).join(', ')}`);
  throw new Failure(unknownWord('model', name, ids(rows)));
}

export function findVariant(rows: ModelRow[], name: string, exact = false): ModelRow {
  const n = name.toLowerCase();
  const list = rows.filter((r) => r.variant !== null);
  let found = list.filter((r) => lower(r.variant) === n);
  if (!found.length) found = list.filter((r) => lower(r.label) === n);
  if (!found.length && !exact) found = list.filter((r) => lower(r.variant).startsWith(n));
  if (found.length === 1) return found[0];
  const names = (found.length ? found : list).map((r) => r.variant ?? '');
  if (found.length) throw new Failure(`"${clean(name)}" matches several versions: ${names.map(clean).join(', ')}`);
  if (!list.length) throw new Failure(`${clean(rows[0].model)} has no versions to choose from`);
  throw new Failure(unknownWord(`version of ${clean(rows[0].model)}`, name, names));
}

export const versions = (rows: ModelRow[]): string => rows.map((r) => clean(r.variant)).join(', ');
