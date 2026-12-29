import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SettingInfo } from './controlTypes';

export interface Settings {
  modelsDir?: string;
  agentBrowser?: 'hidden' | 'visible';
  agentSearch?: 'duckduckgo' | 'bing' | 'brave';
  agentWorkspace?: string;
  maxSpeed?: boolean;
  localApi?: boolean;
  /** The local api's port, 8787 if unset. Changes when another program holds it. */
  localApiPort?: number;
  prefs?: Record<string, unknown>;
}

export interface SettingSpec {
  key: string;
  type: SettingInfo['type'];
  choices?: (string | number)[];
  min?: number;
  max?: number;
  default: unknown;
  help: string;
  /** Kept under `prefs` and shared with the window. */
  pref?: boolean;
  /** Only the app may change it. */
  readOnly?: boolean;
  test?: (v: string) => boolean;
  rule?: string;
}

const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const LANGS = ['auto', 'en', 'es', 'de', 'fr', 'it', 'pt', 'nl', 'pl', 'ru', 'uk', 'sr', 'hr', 'tr', 'ar', 'hi', 'zh', 'ja', 'ko'];
const seconds = (v: string): boolean => v === 'auto' || (/^\d{1,3}$/.test(v) && Number(v) >= 1 && Number(v) <= 300);

export const SPECS: SettingSpec[] = [
  { key: 'modelsDir', type: 'path', default: null, help: 'Folder for the model files' },
  { key: 'maxSpeed', type: 'boolean', default: true, help: 'Use the whole computer for the fastest answers; off is quieter and cooler' },
  { key: 'localApi', type: 'boolean', default: false, help: 'Start the local API together with the app' },
  { key: 'localApiPort', type: 'number', min: 1, max: 65535, default: 8787, help: 'Port of the local API' },
  { key: 'agentBrowser', type: 'choice', choices: ['hidden', 'visible'], default: 'hidden', help: 'Whether the browser of the AI is shown' },
  { key: 'agentSearch', type: 'choice', choices: ['duckduckgo', 'bing', 'brave'], default: 'duckduckgo', help: 'Search engine the AI uses' },
  { key: 'agentWorkspace', type: 'path', default: null, help: 'Folder the AI works in when a chat has none', readOnly: true },
  { key: 'model', type: 'string', default: null, help: 'Model for new answers', pref: true, test: (v) => MODEL_ID.test(v), rule: 'a model id' },
  { key: 'context', type: 'choice', choices: [4096, 8192, 16384, 32768, 65536, 98304, 131072, 196608, 262144, 393216, 524288, 786432, 1048576], default: 32768, help: 'How many tokens of a chat the model can see', pref: true },
  { key: 'idleMins', type: 'choice', choices: [0, 5, 15, 30, 60], default: 15, help: 'Minutes without use after which the model is unloaded; 0 is never', pref: true },
  { key: 'deepTurbo', type: 'boolean', default: true, help: 'DeepSeek Turbo: much faster, less accurate', pref: true },
  { key: 'effort', type: 'choice', choices: ['off', 'low', 'high', 'xhigh'], default: 'off', help: 'How much the model thinks before it answers', pref: true },
  { key: 'researchLimit', type: 'choice', choices: ['quick', 'balanced', 'deep'], default: 'balanced', help: 'How much the AI may read online for one answer', pref: true },
  { key: 'thinkLimit', type: 'choice', choices: ['short', 'medium', 'long', 'none'], default: 'medium', help: 'The most the AI may think before an answer', pref: true },
  { key: 'voice', type: 'choice', choices: ['off', 'base', 'small', 'turbo'], default: 'off', help: 'Whisper model for voice typing', pref: true },
  { key: 'voiceLang', type: 'choice', choices: LANGS, default: 'auto', help: 'Language for voice typing', pref: true },
  { key: 'theme', type: 'choice', choices: ['dark', 'light'], default: 'dark', help: 'Colors of the app', pref: true },
  { key: 'videoFormat', type: 'choice', choices: ['tiktok', 'youtube', 'square'], default: 'tiktok', help: 'Shape of new videos', pref: true },
  { key: 'videoLength', type: 'string', default: '5', help: 'Length of new videos: auto or 1 to 300 seconds', pref: true, test: seconds, rule: 'auto or a number of seconds from 1 to 300' },
  { key: 'videoVoice', type: 'choice', choices: ['off', 'us-male', 'us-female', 'uk-male', 'uk-female'], default: 'off', help: 'Voice that reads new videos out loud', pref: true },
  { key: 'videoSound', type: 'choice', choices: ['on', 'off'], default: 'on', help: 'Music and sound effects in new videos', pref: true },
];

/** The port the user insists on, if any. */
export const fixedPort = (): number | null => {
  const n = Number(process.env.LMX_API_PORT);
  return Number.isInteger(n) && n > 0 && n < 65536 ? n : null;
};

export const specOf = (key: string): SettingSpec | undefined => SPECS.find((s) => s.key === key);

/** Turns what was typed or stored into a valid value, or throws a sentence that says what is allowed. */
export function parseSetting(spec: SettingSpec, raw: unknown): unknown {
  const text = typeof raw === 'string' ? raw.trim() : typeof raw === 'number' || typeof raw === 'boolean' ? String(raw) : null;
  const no = (what: string) => new Error(`${spec.key} must be ${what}.`);
  if (spec.key === 'model' && (raw === null || text === '')) return null;
  if (spec.type === 'boolean') {
    if (text && /^(true|on|yes|1)$/i.test(text)) return true;
    if (text && /^(false|off|no|0)$/i.test(text)) return false;
    throw no('on or off');
  }
  if (spec.type === 'number') {
    const n = text && /^\d{1,9}$/.test(text) ? Number(text) : NaN;
    if (n >= (spec.min ?? 0) && n <= (spec.max ?? Number.MAX_SAFE_INTEGER)) return n;
    throw no(`a whole number from ${spec.min} to ${spec.max}`);
  }
  if (spec.type === 'choice') {
    const hit = spec.choices?.find((c) => String(c) === text) ?? spec.choices?.find((c) => String(c).toLowerCase() === text?.toLowerCase());
    if (hit !== undefined) return hit;
    throw no(`one of ${spec.choices?.join(', ')}`);
  }
  if (spec.type === 'path') {
    if (typeof raw === 'string' && path.isAbsolute(raw) && raw.length < 4096 && !raw.includes('\0')) return path.normalize(raw);
    throw no('the full path of a folder');
  }
  if (text && (!spec.test || spec.test(text))) return text;
  throw no(spec.rule ?? 'some text');
}

const variantKey = (key: string): boolean => key.startsWith('variant.') && MODEL_ID.test(key.slice(8));

/** The preferences the window may store here. Everything else stays in the window. */
export function cleanPref(key: unknown, value: unknown): { value: unknown } | null {
  if (typeof key !== 'string') return null;
  if (variantKey(key)) return typeof value === 'string' && MODEL_ID.test(value) ? { value } : null;
  if (key === 'thinking') return typeof value === 'boolean' ? { value } : null;
  const spec = specOf(key);
  if (!spec?.pref) return null;
  try {
    return { value: parseSetting(spec, value) };
  } catch {
    return null;
  }
}

export function cleanPrefs(all: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!all || typeof all !== 'object') return out;
  for (const [k, v] of Object.entries(all).slice(0, 500)) {
    const ok = cleanPref(k, v);
    if (ok) out[k] = ok.value;
  }
  return out;
}

export function userDataDir(): string {
  if (process.env.LMX_PROFILE) return path.resolve(process.env.LMX_PROFILE);
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'LocalMaxxer');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'LocalMaxxer');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'LocalMaxxer');
}

const ENGINE = process.platform === 'win32' ? 'lmx-engine.exe' : 'lmx-engine';
const ROOT = path.resolve(__dirname, '..', '..', '..');

/** Packaged files are at <resources>/app/dist/main, next to <resources>/engine. */
export const isPackaged = (): boolean => /[\\/]resources[\\/]app[\\/]dist[\\/]main$/i.test(__dirname) || fs.existsSync(path.join(ROOT, 'engine', ENGINE));

export function enginePath(packaged = isPackaged()): string {
  if (process.env.LMX_ENGINE) return process.env.LMX_ENGINE;
  return packaged ? path.join(ROOT, 'engine', ENGINE) : path.join(ROOT, 'engine', 'target', 'release', ENGINE);
}

export function defaultModelsDir(packaged = isPackaged(), userData = userDataDir()): string {
  if (!packaged) return process.env.LMX_MODELS ? path.resolve(process.env.LMX_MODELS) : path.join(ROOT, 'models');
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA ?? userData, 'LocalMaxxer', 'models');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'LocalMaxxer', 'models');
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'LocalMaxxer', 'models');
}

export function defaultWorkspace(): string {
  let docs = path.join(os.homedir(), 'Documents');
  if (process.platform === 'linux') {
    try {
      const m = /^\s*XDG_DOCUMENTS_DIR="(.+)"\s*$/m.exec(fs.readFileSync(path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'user-dirs.dirs'), 'utf8'));
      const dir = m?.[1].replace(/^\$HOME(?=\/|$)/, os.homedir());
      if (dir && path.isAbsolute(dir)) docs = dir;
    } catch {
    }
  }
  return path.join(docs, 'LocalMaxxer');
}

export function appVersion(): string {
  try {
    return String((JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8')) as { version?: unknown }).version ?? '');
  } catch {
    return '';
  }
}

export function writeAtomic(file: string, text: string): void {
  let target = file;
  try {
    target = fs.realpathSync(file);
  } catch {
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}-${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, text, { flag: 'wx', flush: true });
    fs.renameSync(tmp, target);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export class SettingsStore {
  data: Settings = {};

  constructor(private file: () => string, private defaults: { modelsDir: () => string; agentWorkspace: () => string }) {}

  /** Null when the file is there but damaged. */
  private read(): Settings | null {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file(), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw new Error(`The settings in ${this.file()} could not be read.`);
    }
    try {
      const v = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown;
      return isObject(v) ? (v as Settings) : null;
    } catch {
      return null;
    }
  }

  load(): Settings {
    try {
      const v = this.read();
      if (v) this.data = v;
      else console.warn(`${this.file()} is damaged. It is kept as a copy before the next change.`);
    } catch (e) {
      console.warn((e as Error).message);
    }
    return this.data;
  }

  /** Changes only the given keys, on top of what the file holds now. `undefined` removes a key. */
  patch(change: Settings): void {
    const now = this.read();
    if (!now) {
      const file = this.file();
      try {
        fs.copyFileSync(file, path.join(path.dirname(file), `settings.damaged-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.json`), fs.constants.COPYFILE_EXCL);
      } catch {
        throw new Error(`The settings in ${file} are damaged and could not be copied, so nothing was changed.`);
      }
    }
    const next: Settings = { ...(now ?? this.data) };
    const had = isObject(next.prefs) ? next.prefs : {};
    Object.assign(next, change);
    if (change.prefs) next.prefs = { ...had, ...change.prefs };
    try {
      writeAtomic(this.file(), JSON.stringify(next, null, 2));
    } catch {
      throw new Error(`The settings could not be saved in ${path.dirname(this.file())}.`);
    }
    this.data = JSON.parse(JSON.stringify(next)) as Settings;
  }

  prefs(): Record<string, unknown> {
    return cleanPrefs(this.data.prefs);
  }

  defaultOf(spec: SettingSpec): unknown {
    return spec.key === 'modelsDir' ? this.defaults.modelsDir() : spec.key === 'agentWorkspace' ? this.defaults.agentWorkspace() : spec.default;
  }

  get(key: string): unknown {
    const spec = specOf(key);
    if (!spec) return undefined;
    const raw = spec.pref ? (isObject(this.data.prefs) ? this.data.prefs[key] : undefined) : (this.data as Record<string, unknown>)[key];
    if (raw === undefined) return this.defaultOf(spec);
    try {
      return parseSetting(spec, raw);
    } catch {
      return this.defaultOf(spec);
    }
  }

  info(key: string): SettingInfo {
    const s = specOf(key)!;
    return { key, type: s.type, ...(s.choices ? { choices: s.choices } : {}), ...(s.min !== undefined ? { min: s.min, max: s.max } : {}), ...(s.readOnly ? { readOnly: true } : {}), value: this.get(key), default: this.defaultOf(s), help: s.help };
  }

  all(): SettingInfo[] {
    return SPECS.map((s) => this.info(s.key));
  }

  modelsDir(): string {
    return this.get('modelsDir') as string;
  }

  apiPort(): number {
    return fixedPort() ?? (this.get('localApiPort') as number);
  }
}
