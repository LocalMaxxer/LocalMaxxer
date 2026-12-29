const SECURE = new Set(['chats', 'jobs', 'lastFolder', 'tasksCleared']);
const SHARED = new Set(['model', 'context', 'idleMins', 'deepTurbo', 'effort', 'thinking', 'researchLimit', 'thinkLimit', 'voice', 'voiceLang', 'theme', 'videoFormat', 'videoLength', 'videoVoice', 'videoSound']);
const shared = (key: string): boolean => SHARED.has(key) || key.startsWith('variant.');
let vault: Record<string, unknown> | null = null;
let pin = false;
let dirty = false;
let failed: (() => void) | null = null;
let flushTimer: number | undefined;

async function write(): Promise<void> {
  if (!vault) return;
  dirty = false;
  const ok = pin ? await window.lmx.vaultSave(JSON.parse(JSON.stringify(vault))) : await window.lmx.bookSave(JSON.stringify(vault));
  if (!ok) {
    dirty = true;
    failed?.();
  }
}

function flush(): void {
  dirty = true;
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => void write(), 400);
}

export function onSaveFailed(cb: () => void): void {
  failed = cb;
}

export async function openBook(): Promise<void> {
  const text = await window.lmx.bookLoad();
  if (text) {
    vault = JSON.parse(text) as Record<string, unknown>;
    return;
  }
  const old: Record<string, unknown> = {};
  for (const k of SECURE) {
    const raw = localStorage.getItem(`lmx.${k}`);
    if (raw !== null) old[k] = JSON.parse(raw);
  }
  const next = JSON.stringify(old);
  if (!(await window.lmx.bookSave(next)) || (await window.lmx.bookLoad()) !== next) return;
  vault = old;
  for (const k of SECURE) {
    const raw = localStorage.getItem(`lmx.${k}`);
    if (raw === null) continue;
    localStorage.removeItem(`lmx.${k}`);
    try {
      localStorage.setItem(`lmx-before-0.3.${k}`, raw);
    } catch {
    }
  }
}

window.addEventListener('pagehide', () => {
  if (vault && dirty && !pin) window.lmx.bookSaveNow(JSON.stringify(vault));
});

export function load<T>(key: string, fallback: T): T {
  if (vault && SECURE.has(key)) return key in vault ? (vault[key] as T) : fallback;
  try {
    const raw = localStorage.getItem(`lmx.${key}`);
    return raw === null ? fallback : (JSON.parse(raw) as T);
  } catch {
    return fallback;
  }
}

export function save(key: string, value: unknown): void {
  if (vault && SECURE.has(key)) {
    vault[key] = value;
    flush();
    return;
  }
  keep(key, value);
  if (shared(key)) void window.lmx.prefSet(key, value).catch(() => {});
}

function keep(key: string, value: unknown): void {
  try {
    localStorage.setItem(`lmx.${key}`, JSON.stringify(value));
  } catch {
  }
}

/** Takes preferences that were changed outside this window. */
export function follow(values: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(values)) if (shared(k)) keep(k, v);
}

/** The settings file decides. It gets what it does not have yet from this window. */
export async function openPrefs(): Promise<void> {
  const mine: Record<string, unknown> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i)?.replace(/^lmx\./, '') ?? '';
    if (shared(k) && localStorage.getItem(`lmx.${k}`) !== null) mine[k] = load<unknown>(k, null);
  }
  const all = await window.lmx.prefsOpen(mine).catch(() => null);
  if (!all) return;
  follow(all);
  if (['videoLength', 'videoVoice'].some((k) => k in all && all[k] !== mine[k])) keep('videoDefaults2', true);
}

export function remove(key: string): void {
  if (vault && SECURE.has(key)) {
    delete vault[key];
    flush();
    return;
  }
  try {
    localStorage.removeItem(`lmx.${key}`);
  } catch {
  }
}

export function secureData(): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of SECURE) {
    const v = load<unknown>(k, undefined);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

export function useVault(data: Record<string, unknown>): void {
  vault = { ...data };
  pin = true;
  for (const k of SECURE) {
    try {
      localStorage.removeItem(`lmx.${k}`);
      localStorage.removeItem(`lmx-before-0.3.${k}`);
    } catch {
    }
  }
}

export function leaveVault(data: Record<string, unknown>): void {
  vault = { ...data };
  pin = false;
  flushNow();
}

export function vaultOn(): boolean {
  return vault !== null && pin;
}

export function flushNow(): void {
  window.clearTimeout(flushTimer);
  void write();
}

export function plainSnapshot(): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (!k || !k.startsWith('lmx.') || SECURE.has(k.slice(4))) continue;
    const v = localStorage.getItem(k);
    if (v !== null) out[k] = v;
  }
  return out;
}

export function restorePlain(map: Record<string, string>): void {
  for (const [k, v] of Object.entries(map)) {
    if (typeof v === 'string' && k.startsWith('lmx.') && !SECURE.has(k.slice(4))) localStorage.setItem(k, v);
  }
}