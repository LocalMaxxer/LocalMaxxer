// Adds LocalMaxxer as a provider to the user's global opencode config.
// Node built-ins only, so that programs other than the app can use it.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { JsonNode, addProperty, isBlank, member, parseJsonc, replaceValue } from './jsonc';

export interface OpencodeResult {
  ok: boolean;
  /** False if the config was already up to date, or on failure. */
  changed: boolean;
  /** The files written. If nothing changed, the one that holds the entry. */
  files: string[];
  backups: string[];
  /** For the user. */
  message: string;
}

const ID = 'localmaxxer';
/** `context` is what the api gives without being asked, `most` what it can always give. */
const MODELS: Record<string, { name: string; context: number; most: number }> = {
  'qwen4-35b-a3b': { name: 'Qwen 4 35B-A3B', context: 32768, most: 1048576 },
  'lfm2.5-8b-a1b': { name: 'LFM2.5 8B-A1B', context: 32768, most: 128000 },
  // The api may give DeepSeek as little as this, see "Limits" in the README.
  'deepseek-v4.1-flash': { name: 'DeepSeek V4.1 Flash', context: 16384, most: 16384 },
};

type Obj = Record<string, unknown>;

interface Config {
  file: string;
  /** What `file` points to, the same path unless it is a link. */
  target: string;
  text: string | null;
  mode: number | null;
}

/** A problem whose text the user gets to read. */
class Refused extends Error {}

/** A failed write that left some files changed. */
class Partial extends Error {
  constructor(message: string, readonly files: string[], readonly backups: string[]) {
    super(message);
  }
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

export function opencodeDir(env: NodeJS.ProcessEnv = process.env, home: string = os.homedir()): string {
  return env.OPENCODE_CONFIG_DIR || path.join(env.XDG_CONFIG_HOME || path.join(home, '.config'), 'opencode');
}

/** The ids of the downloaded models, as the running api lists them. Throws if it cannot tell. */
export async function apiModels(baseURL: string): Promise<string[]> {
  const r = await fetch(`${baseURL}/models`, { signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const list = (await r.json()) as { data: { id: string; downloaded: boolean }[] };
  return list.data.filter((m) => m.downloaded).map((m) => m.id);
}

const contextOf = (id: string, asked?: number): number => (asked ? Math.min(asked, MODELS[id].most) : MODELS[id].context);
const limit = (id: string, asked?: number): Obj => ({ context: contextOf(id, asked), output: Math.min(8192, Math.floor(contextOf(id, asked) / 2)) });
const media = (): Obj => ({ input: ['text'], output: ['text'] });
/** A model in OpenCode 2's `providers` form. */
const model2 = (id: string, context?: number): Obj => ({ name: MODELS[id].name, capabilities: { tools: true, ...media() }, limit: limit(id, context) });

function entry(baseURL: string, ids: string[], context?: number): Obj {
  const models = ids.map((id) => [id, { name: MODELS[id].name, tool_call: true, modalities: media(), limit: limit(id, context) }]);
  return { npm: '@ai-sdk/openai-compatible', name: 'LocalMaxxer', options: { baseURL }, models: Object.fromEntries(models) };
}

function resolveLinks(file: string): string {
  let at = file;
  for (let i = 0; i < 40; i++) {
    let link: boolean;
    try {
      link = fs.lstatSync(at).isSymbolicLink();
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return at;
      throw e;
    }
    if (!link) return at;
    at = path.resolve(fs.realpathSync(path.dirname(at)), fs.readlinkSync(at));
  }
  throw new Error('too many symbolic links');
}

function read(file: string): Config {
  try {
    const target = resolveLinks(file);
    let bytes: Buffer;
    try {
      bytes = fs.readFileSync(target);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { file, target, text: null, mode: null };
      throw e;
    }
    // Refuses other encodings, which writing back would damage.
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { file, target, text, mode: fs.statSync(target).mode & 0o7777 };
  } catch (e) {
    throw new Refused(`${file} could not be read: ${why(e)}`);
  }
}

/** The top level object, after checking everything that may have to be changed. */
function check(file: string, text: string): JsonNode {
  let root: JsonNode;
  try {
    root = parseJsonc(text);
  } catch (e) {
    throw new Refused(`${file} is not valid JSON: ${why(e)}.`);
  }
  if (!root.props) throw new Refused(`${file} does not hold a JSON object.`);
  const need = (keys: string[]): void => {
    let at: unknown = root.value;
    for (const [i, k] of keys.entries()) {
      if (!isObj(at) || !(k in at)) return;
      at = at[k];
      if (!isObj(at)) throw new Refused(`In ${file}, "${keys.slice(0, i + 1).join('.')}" is not an object.`);
    }
  };
  need(['provider', ID, 'options']);
  need(['provider', ID, 'models']);
  need(['providers', ID, 'settings']);
  need(['providers', ID, 'models']);
  return root;
}

function at(root: JsonNode, keys: string[]): JsonNode | undefined {
  return keys.reduce<JsonNode | undefined>((n, k) => n && member(n, k), root);
}

/** Adds what is missing under `keys`. Values that are there stay as they are. */
function fill(text: string, keys: string[], want: Obj): string {
  for (const [k, v] of Object.entries(want)) {
    const obj = at(parseJsonc(text), keys)!;
    const have = member(obj, k);
    if (!have) text = addProperty(text, obj, k, v);
    else if (isObj(v) && have.props) text = fill(text, [...keys, k], v);
  }
  return text;
}

/** Sets a value, creating the objects on the way. */
function put(text: string, keys: string[], value: unknown): string {
  let obj = parseJsonc(text);
  for (const [i, k] of keys.entries()) {
    const next = member(obj, k);
    if (!next) return addProperty(text, obj, k, keys.slice(i + 1).reduceRight<unknown>((v, key) => ({ [key]: v }), value));
    obj = next;
  }
  return obj.value === value ? text : replaceValue(text, obj, value);
}

/** Sets the context of the models that are there already, and an output that would fill it. The rest stays as it is. */
function resize(text: string, ids: string[], context: number): string {
  for (const form of ['provider', 'providers'])
    for (const id of ids) {
      const keys = [form, ID, 'models', id, 'limit'];
      const limits = at(parseJsonc(text), keys)?.value as { context?: unknown; output?: unknown } | undefined;
      if (typeof limits?.context !== 'number') continue;
      const next = contextOf(id, context);
      text = put(text, [...keys, 'context'], next);
      if (typeof limits.output === 'number' && limits.output >= next) text = put(text, [...keys, 'output'], Math.floor(next / 2));
    }
  return text;
}

function edit(text: string, baseURL: string, ids: string[], context?: number): string {
  if (context) text = resize(text, ids, context);
  const root = parseJsonc(text);
  const v1 = at(root, ['provider', ID]);
  const v2 = at(root, ['providers', ID]);
  // OpenCode 2's own `providers` form wins over `provider`, so an old port there must go.
  if (v2 && (!v1 || at(v2, ['settings', 'baseURL']))) text = put(text, ['providers', ID, 'settings', 'baseURL'], baseURL);
  // A `providers` entry with its own models gets the missing ones in that form, not a second entry.
  if (!v1 && v2 && member(v2, 'models')) {
    for (const id of ids) {
      const models = at(parseJsonc(text), ['providers', ID, 'models'])!;
      if (!member(models, id)) text = addProperty(text, models, id, model2(id, context));
    }
    return text;
  }
  text = fill(text, [], { provider: { [ID]: entry(baseURL, ids, context) } });
  return put(text, ['provider', ID, 'options', 'baseURL'], baseURL);
}

function backup(config: Config): string {
  for (let n = 1; ; n++) {
    const to = `${config.file}.lmx-backup${n > 1 ? `-${n}` : ''}`;
    try {
      fs.copyFileSync(config.target, to, fs.constants.COPYFILE_EXCL);
      return to;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

function remove(file: string): void {
  try {
    fs.rmSync(file, { force: true });
  } catch {
  }
}

const tmpOf = (config: Config): string => `${config.target}.lmx-tmp-${process.pid}`;

/** Writes the new text beside the file, ready to be renamed over it. */
function stage(config: Config, text: string): void {
  const tmp = tmpOf(config);
  fs.mkdirSync(path.dirname(config.target), { recursive: true });
  fs.rmSync(tmp, { force: true });
  // Closed to others until it has the old file's permissions: it can hold api keys.
  fs.writeFileSync(tmp, text, { flag: 'wx', mode: config.mode === null ? 0o666 : 0o600 });
  if (config.mode !== null) fs.chmodSync(tmp, config.mode);
}

/**
 * Writes all files or none, and returns the backups' paths. Everything that can fail is
 * done before the first file is replaced. A failure leaves no temporary file or backup.
 */
function write(changes: [Config, string][]): string[] {
  const saved = new Map<Config, string>();
  const done: Config[] = [];
  let current = changes[0][0];
  try {
    for (const [c, text] of changes) stage((current = c), text);
    for (const [c] of changes) if ((current = c).text !== null) saved.set(c, backup(c));
    for (const [c] of changes) {
      fs.renameSync(tmpOf((current = c)), c.target);
      done.push(c);
    }
    return [...saved.values()];
  } catch (e) {
    const stuck = done.filter((c) => {
      try {
        if (c.text === null) fs.rmSync(c.target);
        else {
          stage(c, c.text);
          fs.renameSync(tmpOf(c), c.target);
        }
        return false;
      } catch {
        return true;
      }
    });
    for (const [c] of changes) remove(tmpOf(c));
    for (const [c, file] of saved) if (!stuck.includes(c)) remove(file);
    const failed = `${current.file} could not be written: ${why(e)}`;
    if (!stuck.length) throw new Refused(failed);
    const kept = stuck.flatMap((c) => saved.get(c) ?? []);
    const old = kept.length ? ` The old version is saved as ${kept.join(' and ')}.` : '';
    throw new Partial(`Only part of the change was made. ${stuck.map((c) => c.file).join(' and ')} was changed and could not be put back, but ${failed}.${old}`, stuck.map((c) => c.file), kept);
  }
}

function blank(c: Config): boolean {
  try {
    return isBlank(c.text ?? '');
  } catch (e) {
    throw new Refused(`${c.file} is not valid JSON: ${why(e)}.`);
  }
}

/** A warning if opencode's own provider lists would hide the entry. `configs` is in order of priority. */
function hidden(configs: [string, string][]): string {
  const setting = (key: string): [string, unknown[]] | null => {
    for (const [file, text] of configs) {
      const v = (parseJsonc(text).value as Obj)[key];
      if (v !== undefined) return Array.isArray(v) ? [file, v] : null;
    }
    return null;
  };
  const only = setting('enabled_providers');
  const off = setting('disabled_providers');
  const hints: string[] = [];
  if (only && !only[1].includes(ID)) hints.push(` opencode will not show it until you add "${ID}" to "enabled_providers" in ${only[0]}.`);
  if (off && off[1].includes(ID)) hints.push(` opencode will not show it until you remove "${ID}" from "disabled_providers" in ${off[0]}.`);
  return hints.join('');
}

/**
 * Writes the entry into the config in `dir`. `downloaded` holds the ids of the models
 * on disk, as the api names them, `context` the size the api was started with if it is
 * not the usual one. Never throws.
 */
export function addToOpencode(baseURL: string, downloaded: string[], dir: string = opencodeDir(), context?: number): OpencodeResult {
  try {
    const ids = downloaded.filter((id) => Object.hasOwn(MODELS, id));
    if (!ids.length) throw new Refused('No model is downloaded yet. Download one in LocalMaxxer first, then try again.');
    // opencode merges both, and the .jsonc wins.
    const jsonc = read(path.join(dir, 'opencode.jsonc'));
    const json = read(path.join(dir, 'opencode.json'));
    const found = [jsonc, json].filter((c) => c.text !== null && !blank(c));
    const roots = new Map(found.map((c) => [c, check(c.file, c.text!)]));
    const defines = (c: Config): boolean => !!roots.get(c) && !!(at(roots.get(c)!, ['provider', ID]) || at(roots.get(c)!, ['providers', ID]));
    const main = [jsonc, json].find(defines) ?? (jsonc.text !== null ? jsonc : json);

    const old = main.text ?? '';
    let next: string;
    if (blank(main)) {
      const fresh = JSON.stringify({ $schema: 'https://opencode.ai/config.json' }, null, 2);
      const lead = old && !/[\r\n]$/.test(old) ? `${old}\n` : old;
      next = `${lead}${edit(fresh, baseURL, ids, context)}\n`;
    } else next = edit(old, baseURL, ids, context);
    const changes: [Config, string][] = next === old ? [] : [[main, next]];

    // A `providers` entry in the other file would still bring its old port.
    const other = main === jsonc ? json : jsonc;
    const v2 = ['providers', ID, 'settings', 'baseURL'];
    const theirs = roots.get(other);
    if (theirs && at(theirs, v2) && !at(parseJsonc(next), v2) && other.target !== main.target) {
      const fixed = put(other.text!, v2, baseURL);
      if (fixed !== other.text) changes.push([other, fixed]);
    }

    for (const [c, text] of changes) check(c.file, text);
    const after = [jsonc, json].flatMap((c): [string, string][] => {
      const text = changes.find(([x]) => x === c)?.[1] ?? (c === main ? next : c.text);
      return text === null || isBlank(text) ? [] : [[c.file, text]];
    });
    const hint = hidden(after);

    if (!changes.length) return { ok: true, changed: false, files: [main.file], backups: [], message: `${main.file} already has LocalMaxxer at ${baseURL}, nothing changed. If opencode does not show it, restart opencode and pick the model with /models.${hint}` };
    const saved = write(changes);
    const kept = saved.length ? ` The old version is saved as ${saved.map((f) => path.basename(f)).join(' and ')}.` : '';
    const files = changes.map(([c]) => c.file);
    return { ok: true, changed: true, files, backups: saved, message: `Added LocalMaxxer (${baseURL}) to ${files.join(' and ')}.${kept} Restart opencode, then pick the model with /models.${hint}` };
  } catch (e) {
    if (e instanceof Partial) return { ok: false, changed: true, files: e.files, backups: e.backups, message: e.message };
    return { ok: false, changed: false, files: [], backups: [], message: e instanceof Refused ? `Nothing was added to opencode. ${e.message}` : `Could not add LocalMaxxer to opencode: ${why(e)}` };
  }
}
