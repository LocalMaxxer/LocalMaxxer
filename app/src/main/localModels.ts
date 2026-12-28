import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { VariantSpec } from './downloads';
import { GgufError, GgufInfo, readGguf } from './gguf';
import type { KnownBuild } from './knownBuilds';

const ARCH = 'qwen4exp';
const STATE = 'local-state';
const MAX_SHARDS = 1000;
const MAX_PENDING = 8;
const READ = 1 << 20;
const TICK_MS = 200;

const REGISTRY = 'local-models.json';
const REGISTRY_VERSION = 1;

export interface LocalEntry {
  id: string;
  path: string;
  name: string;
  arch: string;
  context: number;
  layers: number;
  bytes: number;
  sha256: string[] | null;
  known: string | null;
}

const entryId = (file: string): string => `local:${crypto.createHash('sha256').update(pathKey(file)).digest('hex').slice(0, 16)}`;
const stateName = (id: string): string | null => /^local:([0-9a-f]+)$/.exec(id)?.[1] ?? null;

function toEntry(x: unknown): LocalEntry | null {
  if (!x || typeof x !== 'object') return null;
  const e = x as Record<string, unknown>;
  if (typeof e.id !== 'string' || !e.id.startsWith('local:') || typeof e.path !== 'string' || !path.isAbsolute(e.path) || typeof e.name !== 'string') return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0);
  return {
    id: e.id,
    path: e.path,
    name: e.name,
    arch: typeof e.arch === 'string' ? e.arch : '',
    context: num(e.context),
    layers: num(e.layers),
    bytes: num(e.bytes),
    sha256: Array.isArray(e.sha256) && e.sha256.every((h) => typeof h === 'string') ? (e.sha256 as string[]) : null,
    known: typeof e.known === 'string' ? e.known : null,
  };
}

export interface LocalModel extends LocalEntry {
  missing: boolean;
}

export type LocalCheck = 'unknown' | 'unverified' | 'match' | 'differs';

export interface LocalBuild {
  id: string;
  label: string;
  repo: string;
  revision: string;
  license: string;
}

export interface LocalDetails {
  path: string;
  files: { name: string; bytes: number }[];
  name: string;
  arch: string;
  layers: number;
  context: number;
  experts: number;
  expertsUsed: number;
  tensors: number;
  bytes: number;
  tensorBytes: number;
  perLayerBytes: number;
  check: LocalCheck;
  build: LocalBuild | null;
  differing: string[];
  message: string;
  canAdd: boolean;
  existing: { id: string; name: string } | null;
  erasable: boolean;
}

export interface LocalMissing {
  name: string;
  published: string | null;
}

export type LocalPickResult = { ok: true; token: string; details: LocalDetails } | { ok: false; error: string; missing: LocalMissing[]; incomplete: string[] };
export type LocalVerifyResult = { ok: true; details: LocalDetails } | { ok: false; cancelled: boolean; error: string };
export type LocalAddResult = { ok: true; model: LocalModel; updated: boolean } | { ok: false; error: string };
export type LocalResult = { ok: true } | { ok: false; error: string };
export interface LocalListResult {
  models: LocalModel[];
  error: string | null;
}
export interface LocalProgress {
  token: string;
  file: string;
  done: number;
  total: number;
}

export interface LocalPaths {
  models: () => string;
  backups: () => string;
  builtIn: () => string[];
  erased: () => string[];
}

interface Shard {
  file: string;
  bytes: number;
  mtime: number;
}

interface Pending {
  shards: Shard[];
  details: LocalDetails;
  candidates: KnownBuild[];
  sha256: string[] | null;
  running: AbortController | null;
}

class Problem extends Error {
  constructor(message: string, public readonly missing: LocalMissing[] = [], public readonly incomplete: string[] = []) {
    super(message);
  }
}

const EXPIRED = 'This selection has expired. Choose the file again.';
const CHANGED = 'The file changed since you chose it. Choose it again.';
const GONE = 'This model is not in your list any more.';

const pathKey = (p: string): string => (process.platform === 'linux' ? path.resolve(p) : path.resolve(p).toLowerCase());
const within = (p: string, dir: string): boolean => pathKey(p).startsWith(pathKey(dir).replace(/[\\/]+$/, '') + path.sep);
const quoted = (names: string[]): string => names.map((n) => `"${n}"`).join(', ');
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;

function real(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function explain(e: unknown): string {
  if (e instanceof Problem || e instanceof GgufError) return e.message;
  return code(e) === 'ENOENT' ? 'That file is not there any more.' : 'That file could not be read.';
}

function splitOf(name: string): { index: number; names: string[] } | null {
  const i = name.lastIndexOf('-of-');
  if (i < 5) return null;
  const at = name.slice(i - 5, i);
  const of = name.slice(i + 4, i + 9);
  if (!/^\d{5}$/.test(at) || !/^\d{5}$/.test(of)) return null;
  const total = Number(of);
  if (total < 1 || total > MAX_SHARDS || Number(at) < 1 || Number(at) > total) throw new Problem(`The part numbers in the file name "${name}" do not make sense.`);
  return { index: Number(at), names: Array.from({ length: total }, (_, k) => `${name.slice(0, i - 5)}${String(k + 1).padStart(5, '0')}-of-${of}${name.slice(i + 9)}`) };
}

function shardsOf(file: string): string[] {
  try {
    return (splitOf(path.basename(file))?.names ?? [path.basename(file)]).map((n) => path.join(path.dirname(file), n));
  } catch {
    return [file];
  }
}

const tidy = (s: string): string => [...s.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim()].slice(0, 80).join('').trim();

export function validName(v: unknown): string | null {
  if (typeof v !== 'string' || v.length > 1000) return null;
  const s = v.trim();
  return s && [...s].length <= 80 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(s) ? s : null;
}

export function officialBuilds(variants: VariantSpec[]): KnownBuild[] {
  return variants
    .filter((v) => v.model.startsWith('qwen4') && !v.drafter && v.files.every((f) => /\.gguf$/i.test(f.path)))
    .map((v) => ({ id: `${v.model}/${v.id}`, label: `${v.label} (${v.note})`, repo: v.repo, revision: v.revision, license: '', files: v.files }));
}

async function statShard(file: string): Promise<Shard | null> {
  try {
    const st = await fsp.stat(file);
    return st.isFile() ? { file, bytes: st.size, mtime: st.mtimeMs } : null;
  } catch (e) {
    if (code(e) === 'ENOENT' || code(e) === 'ENOTDIR') return null;
    throw e;
  }
}

async function hashShard(s: Shard, signal: AbortSignal, onBytes: (n: number) => void): Promise<string> {
  const hash = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(READ);
  const fh = await fsp.open(s.file, 'r');
  try {
    for (;;) {
      signal.throwIfAborted();
      const { bytesRead } = await fh.read(buf, 0, READ, null);
      if (!bytesRead) return hash.digest('hex');
      hash.update(buf.subarray(0, bytesRead));
      onBytes(bytesRead);
    }
  } finally {
    await fh.close();
  }
}

export class LocalModels {
  private pending = new Map<string, Pending>();

  constructor(private paths: LocalPaths, private builds: KnownBuild[]) {}

  private registry(): string {
    return path.join(this.paths.models(), REGISTRY);
  }

  private stateRoot(): string {
    return path.join(path.resolve(this.paths.models()), STATE);
  }

  private read(): { models: LocalEntry[]; damaged: boolean } {
    let raw: string;
    try {
      raw = fs.readFileSync(this.registry(), 'utf8');
    } catch (e) {
      if (code(e) === 'ENOENT') return { models: [], damaged: false };
      throw new Problem('The list of imported models could not be read.');
    }
    try {
      const v = JSON.parse(raw.replace(/^\uFEFF/, '')) as { version?: unknown; models?: unknown } | null;
      if (v?.version !== REGISTRY_VERSION || !Array.isArray(v.models)) return { models: [], damaged: true };
      const models = v.models.map(toEntry).filter((x) => x !== null);
      return { models, damaged: models.length !== v.models.length };
    } catch {
      return { models: [], damaged: true };
    }
  }

  private write(models: LocalEntry[], damaged: boolean): void {
    const file = this.registry();
    const tmp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    try {
      if (damaged) {
        fs.mkdirSync(this.paths.backups(), { recursive: true });
        fs.copyFileSync(file, path.join(this.paths.backups(), `local-models.damaged-${Date.now()}-${crypto.randomBytes(3).toString('hex')}.json`), fs.constants.COPYFILE_EXCL);
      }
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(tmp, JSON.stringify({ version: REGISTRY_VERSION, models }, null, 2), { flush: true, flag: 'wx' });
      fs.renameSync(tmp, file);
    } catch {
      fs.rmSync(tmp, { force: true });
      throw new Problem(`The list of imported models could not be saved in ${path.dirname(file)}.`);
    }
  }

  private refuseOwnFolders(files: string[]): void {
    const hit = (dir: string) => files.some((f) => within(f, dir) || within(real(f), real(dir)));
    if (hit(this.stateRoot())) throw new Problem(`This file is in the "${STATE}" folder, which LocalMaxxer cleans up by itself. Move it to another folder first, then import it.`);
    if (files.some((f) => [f, real(f)].some((x) => pathKey(x) === pathKey(this.registry())))) throw new Problem('This is LocalMaxxer’s own list of imported models, not a model.');
    const root = this.paths.models();
    const inHub = (f: string, dir: string) => within(f, dir) && /^hf-[^\\/]*[\\/]/i.test(path.relative(pathKey(dir), pathKey(f)));
    if (this.paths.builtIn().some(hit) || files.some((f) => inHub(f, root) || inHub(real(f), real(root)))) throw new Problem('This file is in the folder of a model that LocalMaxxer manages. Deleting that model could delete this file too. Move it to another folder first, then import it.');
  }

  private missingShards(names: string[], found: (Shard | null)[]): LocalMissing[] {
    const fits = found[0] ? this.builds.filter((b) => b.files.length === names.length && found.every((s, i) => !s || s.bytes === b.files[i].bytes)) : [];
    return names.flatMap((name, i) => {
      if (found[i]) return [];
      const other = new Set(fits.map((b) => path.posix.basename(b.files[i].path)).filter((n) => !/\d{5}-of-\d{5}/.test(n)));
      return [{ name, published: other.size === 1 ? [...other][0] : null }];
    });
  }

  async inspect(chosen: string): Promise<LocalPickResult> {
    try {
      const { shards, details, candidates } = await this.look(path.resolve(chosen));
      const token = crypto.randomBytes(16).toString('hex');
      this.pending.set(token, { shards, details, candidates, sha256: null, running: null });
      for (const [old, p] of this.pending) {
        if (this.pending.size <= MAX_PENDING) break;
        p.running?.abort();
        this.pending.delete(old);
      }
      return { ok: true, token, details };
    } catch (e) {
      return { ok: false, error: explain(e), missing: e instanceof Problem ? e.missing : [], incomplete: e instanceof Problem ? e.incomplete : [] };
    }
  }

  private async look(chosen: string): Promise<Pick<Pending, 'shards' | 'details' | 'candidates'>> {
    const dir = path.dirname(chosen);
    const split = splitOf(path.basename(chosen));
    const names = split?.names ?? [path.basename(chosen)];
    const files = names.map((n) => path.join(dir, n));
    this.refuseOwnFolders(files);

    const found: (Shard | null)[] = [];
    for (const f of files) found.push(await statShard(f));
    if (!split && !found[0]) throw new Problem('That file is not there any more.');
    const infos: GgufInfo[] = [];
    const incomplete: string[] = [];
    for (const s of found) {
      if (!s) continue;
      const name = path.basename(s.file);
      try {
        const g = await readGguf(s.file);
        infos.push(g);
        if (!g.complete) incomplete.push(name);
      } catch (e) {
        if (!(e instanceof GgufError)) throw e;
        if (e.kind !== 'truncated') throw new Problem(names.length > 1 ? `"${name}": ${e.message}` : e.message);
        incomplete.push(name);
      }
    }
    const missing = this.missingShards(names, found);
    if (missing.length || incomplete.length) {
      const say: string[] = [];
      if (missing.length) say.push(`This model has ${names.length} parts and ${missing.length === 1 ? 'one is' : `${missing.length} are`} missing. LocalMaxxer expects ${quoted(missing.map((m) => m.name))} in ${dir}.`);
      for (const m of missing) if (m.published) say.push(`This part is published as "${m.published}". Rename it to "${m.name}" and put it in that folder.`);
      if (incomplete.length) say.push(`Not fully downloaded: ${quoted(incomplete)}. Download ${incomplete.length === 1 ? 'it' : 'them'} again.`);
      throw new Problem(say.join(' '), missing, incomplete);
    }

    const shards = found.filter((s) => s !== null);
    const head = infos[0];
    if (head.arch !== ARCH) throw new Problem(`Only Qwen 4 models (${ARCH}) can be imported. This file is ${head.arch ? `"${tidy(head.arch)}"` : 'of an unknown kind'}.`);
    if (!head.layers) throw new Problem('This GGUF file is damaged or not supported: it does not say how many layers the model has.');
    const candidates = this.builds.filter((b) => b.files.length === shards.length && b.files.every((f, i) => f.bytes === shards[i].bytes));
    if (!candidates.length && !split && head.splits > 1) throw new Problem(`This file is one part of a model with ${head.splits} parts, but it was renamed. Give all parts their original names, then choose the first one.`);
    if (!candidates.length && head.experts < 2) throw new Problem('LocalMaxxer only runs mixture-of-experts (MoE) models, and this one is not MoE.');

    const sum = (pick: (g: GgufInfo) => number) => infos.reduce((s, g) => s + pick(g), 0);
    const stem = names[0].replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '');
    const details: LocalDetails = {
      path: files[0],
      files: shards.map((s) => ({ name: path.basename(s.file), bytes: s.bytes })),
      name: tidy(head.name) || tidy(stem) || 'Imported model',
      arch: head.arch,
      layers: head.layers,
      context: head.context,
      experts: head.experts,
      expertsUsed: head.expertsUsed,
      tensors: sum((g) => g.tensors),
      bytes: shards.reduce((s, x) => s + x.bytes, 0),
      tensorBytes: sum((g) => g.tensorBytes),
      perLayerBytes: sum((g) => g.perLayerBytes),
      check: 'unknown',
      build: null,
      differing: [],
      message: '',
      canAdd: false,
      existing: null,
      erasable: this.paths.erased().some((dir) => files.some((f) => within(f, dir) || within(real(f), real(dir)))),
    };
    try {
      const had = this.read().models.find((m) => pathKey(m.path) === pathKey(files[0]));
      if (had) details.existing = { id: had.id, name: had.name };
    } catch {
    }
    return { shards, candidates, details: this.judge(details, candidates, null) };
  }

  private judge(d: LocalDetails, candidates: KnownBuild[], sha256: string[] | null): LocalDetails {
    const wrong = (b: KnownBuild) => (sha256 ? b.files.flatMap((f, i) => (f.sha256 === sha256[i] ? [] : [d.files[i].name])) : []);
    const best = [...candidates].sort((a, b) => wrong(a).length - wrong(b).length)[0];
    const differing = best ? wrong(best) : [];
    const check: LocalCheck = !best ? 'unknown' : !sha256 ? 'unverified' : differing.length ? 'differs' : 'match';
    const message = !best
      ? 'LocalMaxxer does not know this build, so it cannot tell whether the file is intact. You can still import it.'
      : check === 'unverified'
        ? `The size matches ${best.label}. Check the file to be sure it is intact.`
        : check === 'match'
          ? `This is ${best.label}, and it is intact.`
          : `The size matches ${best.label}, but the content of ${quoted(differing)} is different. The file may be damaged or altered.`;
    const build = best ? { id: best.id, label: best.label, repo: best.repo, revision: best.revision, license: best.license } : null;
    return { ...d, check, build, differing, message, canAdd: d.experts > 1 || check === 'match' };
  }

  private async unchanged(shards: Shard[]): Promise<void> {
    for (const s of shards) {
      const now = await statShard(s.file);
      if (!now || now.bytes !== s.bytes || now.mtime !== s.mtime) throw new Problem(CHANGED);
    }
  }

  async verify(token: string, onProgress: (p: LocalProgress) => void = () => {}): Promise<LocalVerifyResult> {
    const p = this.pending.get(token);
    if (!p) return { ok: false, cancelled: false, error: EXPIRED };
    if (p.running) return { ok: false, cancelled: false, error: 'This file is already being checked.' };
    if (p.sha256 || !p.candidates.length) return { ok: true, details: p.details };
    const ctl = new AbortController();
    p.running = ctl;
    try {
      await this.unchanged(p.shards);
      const total = p.details.bytes;
      const sums: string[] = [];
      let done = 0;
      let told = 0;
      for (const s of p.shards) {
        const tell = () => onProgress({ token, file: path.basename(s.file), done, total });
        tell();
        sums.push(await hashShard(s, ctl.signal, (n) => {
          done += n;
          if (Date.now() - told < TICK_MS && done < total) return;
          told = Date.now();
          tell();
        }));
      }
      await this.unchanged(p.shards);
      ctl.signal.throwIfAborted();
      p.sha256 = sums;
      p.details = this.judge(p.details, p.candidates, sums);
      return { ok: true, details: p.details };
    } catch (e) {
      return ctl.signal.aborted ? { ok: false, cancelled: true, error: 'The check was stopped.' } : { ok: false, cancelled: false, error: explain(e) };
    } finally {
      p.running = null;
    }
  }

  cancel(token: string): boolean {
    const run = this.pending.get(token)?.running;
    run?.abort();
    return !!run;
  }

  async add(token: string, name: unknown, release: (id: string) => Promise<void> = async () => {}): Promise<LocalAddResult> {
    const p = this.pending.get(token);
    if (!p) return { ok: false, error: EXPIRED };
    const label = validName(name);
    if (!label) return { ok: false, error: 'Give the model a name with 1 to 80 characters.' };
    if (p.running) return { ok: false, error: 'The file is still being checked. Wait for that or stop it first.' };
    const d = p.details;
    if (!d.canAdd) return { ok: false, error: d.check === 'differs' ? 'This file does not match the known build, so it cannot be imported.' : 'This file has to be checked before it can be imported.' };
    try {
      await this.unchanged(p.shards);
      this.refuseOwnFolders(p.shards.map((s) => s.file));
      const same = (m: LocalEntry) => pathKey(m.path) === pathKey(d.path);
      const had = this.read().models;
      const old = had.find(same);
      if (old) {
        await release(old.id);
        const dir = this.stateFolder(old.id, had);
        if (dir) await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      }
      const { models, damaged } = this.read();
      const i = models.findIndex(same);
      const entry: LocalEntry = { id: i < 0 ? entryId(d.path) : models[i].id, path: d.path, name: label, arch: d.arch, context: d.context, layers: d.layers, bytes: d.bytes, sha256: p.sha256, known: d.check === 'match' ? d.build?.id ?? null : null };
      if (i < 0) models.push(entry);
      else models[i] = entry;
      this.write(models, damaged);
      this.pending.delete(token);
      return { ok: true, model: { ...entry, missing: false }, updated: i >= 0 };
    } catch (e) {
      return { ok: false, error: explain(e) };
    }
  }

  async list(): Promise<LocalListResult> {
    try {
      const { models, damaged } = this.read();
      const there = (f: string) => fsp.stat(f).then((s) => s.isFile(), () => false);
      const out = await Promise.all(models.map(async (m) => ({ ...m, missing: !(await Promise.all(shardsOf(m.path).map(there))).every(Boolean) })));
      return { models: out, error: damaged ? 'The list of imported models is damaged, so some models may not be shown. Your model files are not affected. Import a missing model again to add it back.' : null };
    } catch (e) {
      return { models: [], error: explain(e) };
    }
  }

  find(id: string): LocalEntry | null {
    try {
      return this.read().models.find((m) => m.id === id) ?? null;
    } catch {
      return null;
    }
  }

  rename(id: string, name: unknown): LocalResult {
    const label = validName(name);
    if (!label) return { ok: false, error: 'Give the model a name with 1 to 80 characters.' };
    try {
      const { models, damaged } = this.read();
      if (!models.some((m) => m.id === id)) return { ok: false, error: GONE };
      this.write(models.map((m) => (m.id === id ? { ...m, name: label } : m)), damaged);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: explain(e) };
    }
  }

  async remove(id: string): Promise<LocalResult> {
    try {
      const had = this.read().models;
      if (!had.some((m) => m.id === id)) return { ok: false, error: GONE };
      const dir = this.stateFolder(id, had);
      if (dir) {
        try {
          await fsp.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        } catch {
          return { ok: false, error: 'Some files are still in use. Turn the model off, then try again.' };
        }
      }
      const { models, damaged } = this.read();
      this.write(models.filter((m) => m.id !== id), damaged);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: explain(e) };
    }
  }

  private realDir(dir: string): boolean {
    try {
      return fs.lstatSync(dir).isDirectory();
    } catch {
      return false;
    }
  }

  private modelFiles(models: LocalEntry[]): string[] {
    return models.flatMap((m) => shardsOf(m.path)).flatMap((f) => [path.resolve(f), real(f)]);
  }

  private stateFolder(id: string, models: LocalEntry[]): string | null {
    const root = this.stateRoot();
    const name = stateName(id);
    if (!name) return null;
    const dir = path.resolve(root, name);
    if (path.dirname(dir) !== root || !this.realDir(root) || !this.realDir(dir)) return null;
    return this.modelFiles(models).some((f) => within(f, dir) || within(f, real(dir))) ? null : dir;
  }

  traces(): { files: string[]; empty: string[] } {
    const out = { files: [this.registry()], empty: [] as string[] };
    let keep = new Set<string>();
    try {
      keep = new Set(this.modelFiles(this.read().models).map(pathKey));
    } catch {
    }
    const walk = (dir: string) => {
      let items: fs.Dirent[] = [];
      try {
        items = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
      }
      for (const d of items) {
        const p = path.join(dir, d.name);
        if (d.isDirectory()) walk(p);
        else if (!keep.has(pathKey(p)) && !keep.has(pathKey(real(p)))) out.files.push(p);
      }
      out.empty.push(dir);
    };
    if (this.realDir(this.stateRoot())) walk(this.stateRoot());
    return out;
  }
}
