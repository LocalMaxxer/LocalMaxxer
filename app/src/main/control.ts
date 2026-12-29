import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { ApiOptions, ApiServer, isFree, taken, urlOf } from './apiServer';
import type { ApiState, ControlLink, LaunchOptions, ModelRow, OpName, Ops, Progress, SettingInfo, StatusInfo } from './controlTypes';
import { DlState, Downloads, VARIANTS, VariantSpec } from './downloads';
import { KNOWN_BUILDS } from './knownBuilds';
import { LocalModel, LocalModels, officialBuilds } from './localModels';
import { SettingSpec, Settings, SettingsStore, appVersion, defaultModelsDir, defaultWorkspace, enginePath, fixedPort, isPackaged, parseSetting, specOf, userDataDir } from './settings';

export interface Core {
  dir: () => string;
  settings: SettingsStore;
  downloads: Downloads;
  localModels: LocalModels;
  api: ApiServer;
}

/** The objects that own the files of LocalMaxxer. The app and `lmx` build them the same way. */
export function createCore(dir: () => string, packaged: boolean, workspace: () => string = defaultWorkspace): Core {
  const settings = new SettingsStore(() => path.join(dir(), 'settings.json'), { modelsDir: () => defaultModelsDir(packaged, dir()), agentWorkspace: workspace });
  const models = () => settings.modelsDir();
  const downloads = new Downloads(models, () => path.join(dir(), 'catalog.json'), {
    home: () => path.join(dir(), 'downloader'),
    engine: () => enginePath(packaged),
    app: () => (packaged ? process.env.APPIMAGE ?? process.execPath : ''),
  });
  const localModels = new LocalModels(
    {
      models,
      backups: dir,
      builtIn: () => [...new Set(downloads.all().map((v) => path.join(models(), v.model)))],
      erased: () => [dir(), ...(process.platform !== 'darwin' && !settings.data.modelsDir && packaged ? [defaultModelsDir(packaged, dir())] : [])],
    },
    [...officialBuilds(VARIANTS), ...KNOWN_BUILDS],
  );
  const api = new ApiServer(() => settings.get('localApiPort') as number, { record: () => path.join(dir(), 'api.json'), log: () => path.join(dir(), 'api.log') });
  return { dir, settings, downloads, localModels, api };
}

export const engineEnv = (s: SettingsStore): Record<string, string> => ({ LMX_MODELS: s.modelsDir(), ...(s.get('maxSpeed') ? { LMX_ALLCORES: '1' } : { LMX_NOPIPE: '1' }) });

/** What only the running app can do. Without the app there is nothing to do. */
export interface Hooks {
  app: boolean;
  engine: () => string;
  /** A sentence that says why the engine cannot be interrupted now. */
  busy: () => string | null;
  /** Unloads the model from the app's own engine: any model, or only this one. */
  unload: (model?: string) => Promise<void>;
  restartEngine: () => void;
  tell: (msg: Record<string, unknown>) => void;
}

type Exclusive = <T>(change: () => Promise<T>, signal: AbortSignal) => Promise<T>;
type Run = { progress: (p: Progress) => void; signal: AbortSignal };

const IMAGE = 'qwen-image-2.1-turbo';
const isImage = (v: VariantSpec): boolean => v.model === IMAGE && v.id.startsWith('dit');
const kindOf = (v: VariantSpec): ModelRow['kind'] => (v.drafter || (v.model === IMAGE && !isImage(v)) ? 'part' : v.model === IMAGE ? 'image' : v.model === 'whisper' || v.model === 'kokoro' ? 'voice' : 'chat');
const imported = (id: string): boolean => id.startsWith('local:');

function must(r: { ok: boolean; error?: string }): void {
  if (!r.ok) throw new Error(r.error ?? 'That did not work.');
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export class Control {
  private ended = false;
  private turn = 0;

  constructor(private core: Core, private hooks: Hooks, private exclusive: Exclusive = (change) => change()) {}

  private ops: { [K in OpName]: (args: Ops[K]['args'], run: Run) => Promise<Ops[K]['result']> } = {
    status: () => this.status(),
    'settings.list': async () => this.list(),
    'settings.set': (a, run) => this.set(a.key, a.value, run.signal),
    'settings.reset': (a, run) => this.set(a.key, undefined, run.signal),
    'models.list': () => this.models(),
    'models.use': (a, run) => this.use(a.model, a.variant, run.signal),
    'models.remove': (a, run) => this.remove(a.model, a.variant, run.signal),
    'models.rename': (a, run) => this.rename(a.model, a.name, run.signal),
    'models.import': (a, run) => this.import(a.path, a.name, run),
    'download.start': (a, run) => this.download(a.model, a.variant, run.signal),
    'download.state': (a) => this.core.downloads.peek(this.variant(a.model, a.variant)),
    'download.pause': (a, run) => this.pause(a.model, a.variant, run.signal),
    'api.start': (a, run) => this.startApi(a, run.signal),
    'api.stop': (_, run) => this.stopApi(run.signal),
  };

  async run<K extends OpName>(op: K, args: Ops[K]['args'], progress: (p: Progress) => void = () => {}, signal: AbortSignal = new AbortController().signal): Promise<Ops[K]['result']> {
    check(op, args);
    signal.throwIfAborted();
    return this.ops[op](args, { progress, signal });
  }

  /** Nothing may start again, because everything is about to be erased. */
  end(): void {
    this.ended = true;
  }

  /** What the app does once the files are its own: it takes over or starts the API and goes on with the downloads. */
  async begin(): Promise<void> {
    const { api, downloads } = this.core;
    const up = api.adopt().then((there) => (there ? undefined : this.restartApi()));
    await downloads.resume();
    const items = await downloads.list();
    for (const it of items) {
      const extra = downloads.drafter(it.model);
      if (!extra || it.variant === extra || it.status !== 'done') continue;
      const t = items.find((x) => x.model === it.model && x.variant === extra);
      if (!t || (t.status !== 'done' && t.status !== 'downloading')) void downloads.start(it.model, extra);
    }
    await up;
  }

  private async status(): Promise<StatusInfo> {
    const { settings, downloads } = this.core;
    const states = await Promise.all(downloads.all().map((v) => downloads.peek(v)));
    const model = settings.get('model') as string | null;
    return {
      version: appVersion(), app: this.hooks.app, modelsDir: settings.modelsDir(), userData: this.core.dir(), model,
      variant: model ? (settings.prefs()[`variant.${model}`] as string | undefined) ?? null : null,
      api: await this.apiState(), downloads: states.filter((s) => s.status !== 'missing' && s.status !== 'done'),
    };
  }

  private async apiState(): Promise<ApiState> {
    const { api, settings } = this.core;
    const now = api.running;
    if (!now && !this.hooks.app) {
      const alone = await api.find();
      if (alone) return { state: 'on', error: null, url: urlOf(alone.port), note: null, port: alone.port, owner: 'lmx', model: alone.model ?? null, variant: alone.variant ?? null, context: alone.context ?? null };
    }
    return { ...api.status, port: now?.options.port ?? settings.apiPort(), owner: now ? (now.alone ? 'lmx' : 'app') : null, model: now?.options.model ?? null, variant: now?.options.variant ?? null, context: now?.options.context ?? null };
  }

  private list(): SettingInfo[] {
    return this.core.settings.all();
  }

  private async set(key: string, value: unknown, signal: AbortSignal): Promise<SettingInfo> {
    const spec = specOf(key);
    if (!spec) throw new Error(/^variant\./.test(key) ? 'Choose the version of a model with: lmx models use' : `There is no setting called "${key}".`);
    if (spec.readOnly) throw new Error(`${key} can only be changed in the app: open LocalMaxxer and choose the folder in its settings.`);
    const next = value === undefined ? undefined : parseSetting(spec, value);
    if (key === 'model' && typeof next === 'string') await this.use(next, undefined, signal);
    else {
      await this.exclusive(async () => {
        const turn = this.turn;
        await this.apply(spec, next, false);
        const s = await this.core.api.settled();
        if (s.state === 'error' && this.turn !== turn) throw new Error(`${key} was changed, but the API could not start. ${s.error ?? ''}`.trim());
      }, signal);
    }
    return this.core.settings.info(key);
  }

  /** Stores a setting and does what the app does with it. `undefined` goes back to the default. `asked` is true when the window asks, which has its own rules for a busy engine. */
  async apply(spec: SettingSpec, value: unknown, asked = true): Promise<void> {
    const { settings, downloads, api } = this.core;
    const before = settings.get(spec.key);
    const next = value === undefined ? settings.defaultOf(spec) : value;
    const save = () => settings.patch({ [spec.key]: value } as Settings);
    if (spec.pref) return this.setPrefs({ [spec.key]: next, ...(spec.key === 'effort' ? { thinking: next !== 'off' } : {}) });
    if (spec.type === 'path' && value !== undefined && !isDir(value as string)) throw new Error(`There is no folder at ${value as string}. Create it first.`);
    if (spec.key === 'localApi') return this.switchApi(next === true);
    if (spec.key === 'modelsDir' || spec.key === 'maxSpeed') {
      if (spec.key === 'modelsDir' && next !== before && downloads.working()) throw new Error('Pause downloads before changing the model folder.');
      const busy = next === before || asked ? null : this.hooks.busy();
      if (busy) throw new Error(busy);
      if (!this.hooks.app) await api.adopt();
      save();
      if (next === before) return;
      downloads.reload();
      this.tellSettings(spec.key === 'modelsDir');
      this.hooks.restartEngine();
      return this.restartApi();
    }
    const port = spec.key === 'localApiPort' ? fixedPort() ?? (next as number) : null;
    const now = api.running;
    const move = port !== null && (now ? !now.alone && now.options.port !== port : this.hooks.app && settings.get('localApi') === true);
    if (move && fixedPort() === null && !(await isFree(port))) throw new Error(`localApiPort was not changed. ${await taken(port)}`);
    save();
    this.tellSettings();
    if (move) await this.restartApi(port);
  }

  /** Changes preferences here and in the window. */
  setPrefs(values: Record<string, unknown>): void {
    this.core.settings.patch({ prefs: values });
    this.hooks.tell({ type: 'prefs', values });
  }

  tellSettings(moved = false): void {
    const { settings } = this.core;
    this.hooks.tell({ type: 'settings', maxSpeed: settings.get('maxSpeed'), agent: { browser: settings.get('agentBrowser'), search: settings.get('agentSearch'), workspace: settings.get('agentWorkspace') }, dir: settings.modelsDir(), moved });
  }

  private async models(): Promise<ModelRow[]> {
    const { settings, downloads, localModels } = this.core;
    const prefs = settings.prefs();
    const all = downloads.all();
    const states = await Promise.all(all.map((v) => downloads.peek(v)));
    const done = (model: string) => all.filter((v, i) => v.model === model && !v.drafter && states[i].status === 'done');
    const active = (v: VariantSpec): boolean => {
      const kind = kindOf(v);
      if (v.model === 'whisper') return settings.get('voice') === v.id;
      if (kind !== 'chat' || prefs.model !== v.model) return false;
      const chosen = prefs[`variant.${v.model}`];
      return chosen ? chosen === v.id : done(v.model).length === 1 && done(v.model)[0] === v;
    };
    const rows = all.map((v, i): ModelRow => {
      const s = states[i];
      return { model: v.model, variant: v.id, label: v.label, note: v.note, kind: kindOf(v), status: s.status, done: s.done, total: s.total, error: s.error, active: active(v), path: s.status === 'missing' ? null : s.dir };
    });
    for (const m of (await localModels.list()).models) rows.push(this.row(m, prefs.model === m.id));
    return rows;
  }

  private row(m: LocalModel, active: boolean): ModelRow {
    return { model: m.id, variant: null, label: m.name, note: 'Your own file', kind: 'imported', status: m.missing ? 'missing-file' : 'done', done: m.missing ? 0 : m.bytes, total: m.bytes, error: m.missing ? 'The model file is not there any more.' : null, active, path: m.path };
  }

  private known(model: string): VariantSpec[] {
    const all = this.core.downloads.all().filter((v) => v.model === model);
    if (!all.length) throw new Error(`There is no model called "${model}". See: lmx models list`);
    return all;
  }

  private variant(model: string, variant: string): VariantSpec {
    const all = this.known(model);
    const hit = all.find((v) => v.id === variant);
    if (!hit) throw new Error(`"${model}" has no version called "${variant}". It has: ${all.map((v) => v.id).join(', ')}.`);
    return hit;
  }

  private async use(model: string, variant: string | undefined, signal: AbortSignal): Promise<ModelRow> {
    await this.exclusive(async () => {
      const { settings, downloads, localModels } = this.core;
      if (imported(model)) {
        const m = (await localModels.list()).models.find((x) => x.id === model);
        if (!m) throw new Error(`There is no model called "${model}". See: lmx models list`);
        if (m.missing) throw new Error(`The file of "${m.name}" is not at ${m.path} any more.`);
        return this.setPrefs({ model });
      }
      const all = variant === undefined ? this.known(model) : [this.variant(model, variant)];
      const kinds = all.filter((v) => kindOf(v) === 'chat' || v.model === 'whisper');
      if (!kinds.length) throw new Error(all.some((v) => kindOf(v) === 'part') && all.length === 1 ? 'This is a part of another model, so it cannot be chosen by itself.' : 'Only chat models and Whisper can be chosen here. Pick image models and video voices in the app.');
      const states = await Promise.all(kinds.map((v) => downloads.peek(v)));
      const ready = kinds.filter((_, i) => states[i].status === 'done');
      if (!ready.length) throw new Error(`"${model}"${variant ? ` (${variant})` : ''} is not downloaded yet. Get it with: lmx models download ${model}${variant ? ` ${variant}` : ''}`);
      const now = model === 'whisper' ? settings.get('voice') : settings.prefs()[`variant.${model}`];
      const pick = ready.find((v) => v.id === now) ?? ready[0];
      this.setPrefs(model === 'whisper' ? { voice: pick.id } : { model, [`variant.${model}`]: pick.id });
    }, signal);
    return (await this.models()).find((r) => r.model === model && r.active)!;
  }

  private async rename(model: string, name: string, signal: AbortSignal): Promise<null> {
    if (!imported(model)) throw new Error('Only models that you imported can be renamed.');
    await this.exclusive(async () => must(this.core.localModels.rename(model, name)), signal);
    this.hooks.tell({ type: 'models_changed' });
    return null;
  }

  private async import(file: string, name: string | undefined, run: Run): Promise<LocalModel> {
    const { localModels } = this.core;
    if (!path.isAbsolute(file)) throw new Error('Give the full path of the GGUF file.');
    const pick = await localModels.inspect(file);
    if (!pick.ok) throw new Error(pick.error);
    const stop = () => void localModels.cancel(pick.token);
    run.signal.addEventListener('abort', stop);
    let details = pick.details;
    try {
      if (details.check === 'unverified') {
        const r = await localModels.verify(pick.token, (p) => run.progress({ text: `Checking ${p.file}`, done: p.done, total: p.total }));
        if (!r.ok) throw new Error(r.error);
        details = r.details;
      }
    } finally {
      run.signal.removeEventListener('abort', stop);
    }
    run.signal.throwIfAborted();
    if (!details.canAdd) throw new Error(details.message || 'This model cannot be imported.');
    const busy = details.existing ? this.hooks.busy() : null;
    if (busy) throw new Error(busy);
    const r = await this.exclusive(() => localModels.add(pick.token, name ?? details.existing?.name ?? details.name, (id) => this.hooks.unload(id)), run.signal);
    if (!r.ok) throw new Error(r.error);
    this.hooks.tell({ type: 'models_changed' });
    return r.model;
  }

  private async remove(model: string, variant: string | undefined, signal: AbortSignal): Promise<Ops['models.remove']['result']> {
    return this.exclusive(async () => {
      const { downloads, localModels } = this.core;
      if (imported(model)) {
        if (!localModels.find(model)) throw new Error(`There is no model called "${model}". See: lmx models list`);
        const busy = this.hooks.busy();
        if (busy) throw new Error(busy);
        await this.hooks.unload(model);
        must(await localModels.remove(model));
        if (this.core.settings.get('model') === model) this.core.settings.patch({ prefs: { model: null } });
        this.hooks.tell({ type: 'models_changed', removed: model });
        return null;
      }
      const all = variant === undefined ? this.known(model) : [this.variant(model, variant)];
      const states = await Promise.all(all.map((v) => downloads.peek(v)));
      const there = all.filter((v, i) => states[i].status !== 'missing' && (variant !== undefined || !v.drafter));
      if (!there.length) throw new Error(`"${model}"${variant ? ` (${variant})` : ''} is not on this computer.`);
      if (there.length > 1) throw new Error(`Several versions of "${model}" are on this computer: ${there.map((v) => v.id).join(', ')}. Say which one to remove.`);
      const busy = this.hooks.busy();
      if (busy) throw new Error(busy);
      signal.throwIfAborted();
      const { state: s, note } = await this.removeFiles(model, there[0].id);
      if (s?.status === 'error') throw new Error(s.error ?? 'Some files could not be deleted.');
      const again = await this.core.api.settled();
      if (again.state === 'error' && !this.hooks.app) throw new Error(`The model was removed, but the API could not start again. ${again.error ?? ''}`.trim());
      return note ? { note } : null;
    }, signal);
  }

  /** Frees the files, deletes them and starts the API again if it ran and still has a model to serve. */
  async removeFiles(model: string, variant: string): Promise<{ state: DlState | null; note: string | null }> {
    const { api, downloads, settings } = this.core;
    if (!this.hooks.app) await api.adopt();
    const was = api.running;
    this.turn += 1;
    const freed = this.hooks.unload();
    await api.stop();
    await freed;
    let state: DlState | null = null;
    let note: string | null = null;
    try {
      state = await downloads.remove(model, variant);
    } finally {
      const served = was && ((was.options.auto === 'model' ? undefined : was.options.model) ?? process.env.LMX_API_MODEL);
      if (served === model && !(await this.versions(model)).length) {
        note = `The local API served ${model}, so it is off now. Start it with another model: lmx launch`;
        if (this.hooks.app) settings.patch({ localApi: false });
        api.emit('status', api.status);
      } else await this.restartApi(undefined, was);
    }
    return { state, note };
  }

  /** Starts a download and the parts that belong to it. */
  async fetch(model: string, variant: string, signal?: AbortSignal): Promise<void> {
    const { downloads } = this.core;
    const v = this.variant(model, variant);
    const extra = isImage(v) ? downloads.all().filter((x) => x.model === IMAGE && !isImage(x)).map((x) => x.id) : [downloads.drafter(model)];
    signal?.throwIfAborted();
    await Promise.all([variant, ...extra.filter((x): x is string => !!x && x !== variant)].map((id) => downloads.start(model, id)));
  }

  private async download(model: string, variant: string, signal: AbortSignal): Promise<DlState> {
    const v = this.variant(model, variant);
    return this.exclusive(async () => {
      const { downloads } = this.core;
      await this.fetch(model, variant, signal);
      if (!this.hooks.app) await Promise.all(downloads.all().filter((x) => x.model === model).map((x) => downloads.reported(model, x.id, 5000)));
      const s = await downloads.peek(v);
      if (s.status === 'error') throw new Error(s.error ?? 'The download could not start.');
      return s;
    }, signal);
  }

  private async pause(model: string, variant: string, signal: AbortSignal): Promise<null> {
    this.variant(model, variant);
    await this.exclusive(async () => {
      if (!(await this.core.downloads.halt(model, variant))) throw new Error(`"${model}" (${variant}) is not being downloaded.`);
    }, signal);
    return null;
  }

  /** The downloaded versions of a chat model. */
  private async versions(model: string): Promise<string[]> {
    const { downloads } = this.core;
    const all = downloads.all().filter((v) => v.model === model && kindOf(v) === 'chat');
    const states = await Promise.all(all.map((v) => downloads.peek(v)));
    return all.filter((_, i) => states[i].status === 'done').map((v) => v.id);
  }

  /** Fills in the model and version chosen in the settings where nothing was asked for. */
  private async chosen(asked: ApiOptions): Promise<ApiOptions> {
    const { auto, model, variant, ...rest } = asked;
    const { LMX_API_MODEL, LMX_API_VARIANT } = process.env;
    const want = { ...rest, ...(model && auto !== 'model' ? { model } : {}) };
    const id = want.model ?? (LMX_API_MODEL || this.core.settings.get('model'));
    if (typeof id !== 'string' || imported(id)) return want;
    const there = await this.versions(id);
    if (variant && !auto && there.includes(variant)) return { ...want, variant };
    if (LMX_API_VARIANT && (!LMX_API_MODEL || LMX_API_MODEL === id)) return want.model ? want : { ...want, model: id, auto: 'model' };
    const pref = this.core.settings.prefs()[`variant.${id}`] as string | undefined;
    return pref && there.includes(pref) ? { ...want, model: id, variant: pref, auto: want.model ? 'variant' : 'model' } : want;
  }

  /** Starts the API again with the same options, or for the first time if the setting says so. */
  async restartApi(port?: number, was = this.core.api.running): Promise<void> {
    const { api, settings } = this.core;
    if (this.ended || (!was && !(this.hooks.app && settings.get('localApi')))) return;
    const turn = ++this.turn;
    const options = await this.chosen(was?.options ?? { port: settings.apiPort(), move: true });
    if (this.ended || turn !== this.turn) return;
    await api.start(this.hooks.engine(), engineEnv(settings), port ? { ...options, port, move: false } : options, was?.alone ?? false);
  }

  /** The switch in the app. A server that `lmx` started is used instead of a second one. */
  async switchApi(on: boolean): Promise<void> {
    const { api, settings } = this.core;
    settings.patch({ localApi: on });
    if (!this.hooks.app) return;
    if (on && !(await api.adopt())) await this.restartApi();
    if (!on) {
      this.turn += 1;
      await api.stop();
    }
  }

  private async startApi(want: LaunchOptions, signal: AbortSignal): Promise<ApiState> {
    if (want.variant !== undefined && want.model === undefined) throw new Error('Say which model the version belongs to.');
    return this.exclusive(async () => {
      const { api, settings } = this.core;
      await api.adopt();
      if (api.running) {
        await api.settled();
        const now = api.running;
        if (now) {
          const other = (['port', 'model', 'variant', 'context', 'idleMins'] as const).filter((k) => want[k] !== undefined && want[k] !== now.options[k]);
          if (!other.length) return this.apiState();
          const names = { port: 'port', model: 'model', variant: 'version', context: 'context size', idleMins: 'idle time' };
          throw new Error(`The API already runs at ${api.status.url} with another ${other.map((k) => names[k]).join(' and ')}. Stop it first with: lmx launch --stop`);
        }
      }
      if (want.model !== undefined) await this.servable(want.model, want.variant);
      const options = await this.chosen({ ...want, port: want.port ?? settings.apiPort() });
      signal.throwIfAborted();
      this.turn += 1;
      const stop = () => void api.stop();
      signal.addEventListener('abort', stop);
      try {
        await api.start(this.hooks.engine(), engineEnv(settings), options, !this.hooks.app);
        const s = await api.settled();
        if (signal.aborted) await api.stop();
        signal.throwIfAborted();
        if (s.state !== 'on') throw new Error(s.error ?? 'The API was turned off while it started.');
      } finally {
        signal.removeEventListener('abort', stop);
      }
      if (this.hooks.app) {
        settings.patch({ localApi: true });
        api.emit('status', api.status);
      }
      return this.apiState();
    }, signal);
  }

  private async servable(model: string, variant?: string): Promise<void> {
    if (imported(model)) throw new Error('The API cannot use models that you imported yet. Pick one from: lmx models list');
    if (!(variant === undefined ? this.known(model) : [this.variant(model, variant)]).some((v) => kindOf(v) === 'chat')) throw new Error(`"${model}"${variant ? ` (${variant})` : ''} is not a chat model.`);
    const there = await this.versions(model);
    if (variant === undefined ? !there.length : !there.includes(variant)) throw new Error(`"${model}"${variant ? ` (${variant})` : ''} is not downloaded yet. Get it with: lmx models download ${model}${variant ? ` ${variant}` : ''}`);
  }

  private async stopApi(signal: AbortSignal): Promise<ApiState> {
    return this.exclusive(async () => {
      const { api, settings } = this.core;
      await api.adopt();
      if (this.hooks.app && settings.get('localApi')) settings.patch({ localApi: false });
      this.turn += 1;
      await api.stop();
      if (await api.find()) throw new Error('The API server did not stop.');
      return this.apiState();
    }, signal);
  }
}

type Kind = 'string' | 'number' | 'any';
const SHAPES: { [K in OpName]: Record<string, [Kind, boolean]> } = {
  status: {},
  'settings.list': {},
  'settings.set': { key: ['string', true], value: ['any', true] },
  'settings.reset': { key: ['string', true] },
  'models.list': {},
  'models.use': { model: ['string', true], variant: ['string', false] },
  'models.remove': { model: ['string', true], variant: ['string', false] },
  'models.rename': { model: ['string', true], name: ['string', true] },
  'models.import': { path: ['string', true], name: ['string', false] },
  'download.start': { model: ['string', true], variant: ['string', true] },
  'download.state': { model: ['string', true], variant: ['string', true] },
  'download.pause': { model: ['string', true], variant: ['string', true] },
  'api.start': { port: ['number', false], model: ['string', false], variant: ['string', false], context: ['number', false], idleMins: ['number', false] },
  'api.stop': {},
};
const LIMITS: Record<string, [number, number, string]> = { port: [1, 65535, 'The port'], context: [2048, 1 << 20, 'The context size'], idleMins: [0, 100_000, 'The idle time in minutes'] };

function check(op: unknown, args: unknown): asserts op is OpName {
  if (typeof op !== 'string' || !Object.hasOwn(SHAPES, op)) throw new Error(`LocalMaxxer does not know the request "${String(op).slice(0, 60)}".`);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error(`The request "${op}" is not valid.`);
  const shape = SHAPES[op as OpName];
  const given = args as Record<string, unknown>;
  for (const k of Object.keys(given)) if (!Object.hasOwn(shape, k)) throw new Error(`The request "${op}" does not take "${k.slice(0, 60)}".`);
  for (const [k, [kind, needed]] of Object.entries(shape)) {
    const v = given[k];
    if (v === undefined) {
      if (needed) throw new Error(`The request "${op}" needs "${k}".`);
      continue;
    }
    if (kind === 'any' ? v !== null && !['string', 'number', 'boolean'].includes(typeof v) : typeof v !== kind) throw new Error(`"${k}" is not valid.`);
    if (typeof v === 'string' && (v.length > 4096 || v.includes('\0'))) throw new Error(`"${k}" is not valid.`);
    const limit = LIMITS[k];
    if (limit && op === 'api.start' && !(Number.isInteger(v) && (v as number) >= limit[0] && (v as number) <= limit[1])) throw new Error(`${limit[2]} must be a whole number from ${limit[0]} to ${limit[1]}.`);
  }
}

const MAX_REQUEST = 64 * 1024;
const MAX_ANSWER = 16 << 20;
const MAX_CLIENTS = 32;
const MAX_OPEN = 16;
const HELLO_MS = 3000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Where the owner of the files in `dir` listens. */
export function controlPath(dir: string): string {
  const at = path.resolve(dir);
  const name = crypto.createHash('sha256').update(process.platform === 'win32' ? `${os.userInfo().username}\n${at.toLowerCase()}` : at).digest('hex').slice(0, 24);
  if (process.platform === 'win32') return `\\\\.\\pipe\\localmaxxer-${name}`;
  const file = path.join(at, 'control.sock');
  return Buffer.byteLength(file) <= 100 ? file : path.join(os.tmpdir(), `localmaxxer-${process.getuid?.() ?? 0}`, `${name}.sock`);
}

function readyFolder(sock: string, dir: string): void {
  if (process.platform === 'win32') return;
  fs.mkdirSync(path.dirname(sock), { recursive: true, mode: 0o700 });
  mustBePrivate(sock, dir);
}

/** The folder for a long path is in a place where others can write, so they could have made it. */
function mustBePrivate(sock: string, dir: string): void {
  const folder = path.dirname(sock);
  if (process.platform === 'win32' || folder === path.resolve(dir)) return;
  const st = fs.lstatSync(folder, { throwIfNoEntry: false });
  if (!st) return;
  if (!st.isDirectory() || st.uid !== process.getuid?.() || (st.mode & 0o077) !== 0) throw new Error(`${folder} is not a private folder of yours, so it cannot be used.`);
}

function onLines(s: net.Socket, max: number, line: (msg: unknown) => void, bad: (why: string) => void): void {
  let parts: Buffer[] = [];
  let held = 0;
  s.on('data', (d: Buffer) => {
    let from = 0;
    for (;;) {
      const at = d.indexOf(10, from);
      const piece = d.subarray(from, at < 0 ? undefined : at);
      held += piece.length;
      if (held > max) {
        parts = [];
        return bad('The message is too long.');
      }
      parts.push(piece);
      if (at < 0) return;
      const text = Buffer.concat(parts).toString('utf8');
      parts = [];
      held = 0;
      from = at + 1;
      if (!text.trim()) continue;
      let msg: unknown;
      try {
        msg = JSON.parse(text);
      } catch {
        return bad('The message is not valid JSON.');
      }
      line(msg);
      if (s.destroyed) return;
    }
  });
}

const say = (s: net.Socket, msg: unknown): void => {
  if (!s.destroyed && s.writable) s.write(`${JSON.stringify(msg)}\n`);
};

type Seen = { kind: 'none' | 'silent' | 'closed' } | { kind: 'app' | 'cli'; socket: net.Socket };

/** Looks who listens. The socket of an app or `lmx` that answers is handed over paused. */
function look(sock: string): Promise<Seen> {
  return new Promise((resolve) => {
    const s = net.connect(sock);
    const end = (r: Seen) => {
      clearTimeout(timer);
      s.removeAllListeners();
      s.on('error', () => {});
      if (!('socket' in r)) s.destroy();
      resolve(r);
    };
    const timer = setTimeout(() => end({ kind: 'silent' }), HELLO_MS);
    let there = false;
    s.on('connect', () => (there = true));
    s.on('error', (e: NodeJS.ErrnoException) => end({ kind: there || !['ECONNREFUSED', 'ENOENT', 'ENOTSOCK'].includes(e.code ?? '') ? 'closed' : 'none' }));
    s.on('close', () => end({ kind: 'closed' }));
    let text = '';
    const hear = (d: Buffer) => {
      text += d.toString('utf8');
      const at = text.indexOf('\n');
      if (at < 0 && text.length < 4096) return;
      s.pause();
      s.off('data', hear);
      try {
        const m = JSON.parse(text.slice(0, at)) as { localmaxxer?: unknown; app?: unknown };
        if (m.localmaxxer !== 1) return end({ kind: 'silent' });
        end({ kind: m.app === true ? 'app' : 'cli', socket: s });
      } catch {
        end({ kind: 'silent' });
      }
    };
    s.on('data', hear);
  });
}

/** Listens on the socket. Whoever listens is the only one who writes the files of LocalMaxxer. */
class Owner {
  private clients = new Set<net.Socket>();
  private ready: Promise<Control>;
  private give: (c: Control) => void = () => {};
  private bye = () => this.close();

  private constructor(private server: net.Server, private app: boolean) {
    this.ready = new Promise((r) => (this.give = r));
    server.on('connection', (s) => this.serve(s));
    server.on('error', () => {});
  }

  static listen(sock: string, app: boolean): Promise<Owner | null> {
    return new Promise((resolve, reject) => {
      const server = net.createServer();
      server.once('error', (e: NodeJS.ErrnoException) => (e.code === 'EADDRINUSE' || (process.platform === 'win32' && e.code === 'EACCES') ? resolve(null) : reject(new Error(`LocalMaxxer could not open its control connection at ${sock} (${e.code ?? e.message}).`))));
      const owner = new Owner(server, app);
      const mask = process.platform === 'win32' ? 0 : process.umask(0o177);
      try {
        server.listen(sock, () => {
          process.once('exit', owner.bye);
          resolve(owner);
        });
      } finally {
        if (process.platform !== 'win32') process.umask(mask);
      }
    });
  }

  answer(control: Control): void {
    this.give(control);
  }

  close(): void {
    process.off('exit', this.bye);
    for (const s of this.clients) s.destroy();
    this.server.close();
  }

  private serve(s: net.Socket): void {
    if (this.clients.size >= MAX_CLIENTS) return void s.destroy();
    this.clients.add(s);
    const open = new Map<number, AbortController>();
    s.on('error', () => {});
    s.on('close', () => {
      this.clients.delete(s);
      for (const c of open.values()) c.abort(new Error('The request was stopped.'));
    });
    say(s, { localmaxxer: 1, app: this.app, pid: process.pid });
    onLines(s, MAX_REQUEST, (raw) => {
      const m = raw as { id?: unknown; op?: unknown; args?: unknown; cancel?: unknown } | null;
      if (!m || typeof m !== 'object' || !Number.isSafeInteger(m.id)) {
        say(s, { id: null, error: 'The message is not a request.' });
        return void s.end();
      }
      const id = m.id as number;
      if (m.cancel === true) return open.get(id)?.abort(new Error('The request was stopped.'));
      const fail = (error: string) => say(s, { id, error });
      if (!this.app) return fail('Another lmx command is changing LocalMaxxer right now.');
      if (open.has(id) || open.size >= MAX_OPEN) return fail('Too many requests at once.');
      const stop = new AbortController();
      open.set(id, stop);
      void this.ready
        .then((c) => c.run(m.op as OpName, (m.args ?? {}) as never, (progress) => say(s, { id, progress }), stop.signal))
        .then((result) => say(s, { id, result }), (e: unknown) => fail(e instanceof Error ? e.message : String(e)))
        .finally(() => open.delete(id));
    }, (why) => {
      say(s, { id: null, error: why });
      s.end();
      s.removeAllListeners('data');
      s.resume();
    });
  }
}

/** Removes a socket file that a crashed owner left. Only one process does it at a time. */
async function sweep(sock: string): Promise<void> {
  if (process.platform === 'win32') return;
  const guard = `${sock}.clean`;
  try {
    fs.closeSync(fs.openSync(guard, 'wx', 0o600));
  } catch {
    try {
      if (Date.now() - fs.statSync(guard).mtimeMs > 10_000) fs.rmSync(guard, { force: true });
    } catch {
    }
    return;
  }
  try {
    for (let i = 0; i < 2; i++) {
      const seen = await look(sock);
      if (seen.kind !== 'none') return 'socket' in seen ? void seen.socket.destroy() : undefined;
      if (!i) await sleep(50);
    }
    fs.rmSync(sock, { force: true });
  } finally {
    fs.rmSync(guard, { force: true });
  }
}

/** Becomes the owner. Returns the socket of the app instead if `lmx` asks and the app runs, and null when the wait is over. */
async function own(dir: string, app: boolean, waitMs: number, signal?: AbortSignal): Promise<Owner | net.Socket | null> {
  const sock = controlPath(dir);
  readyFolder(sock, dir);
  const until = Date.now() + waitMs;
  for (;;) {
    signal?.throwIfAborted();
    const owner = await Owner.listen(sock, app);
    if (owner) return owner;
    const seen = await look(sock);
    if (seen.kind === 'app' && !app) return seen.socket;
    if (seen.kind === 'none') await sweep(sock);
    else if ('socket' in seen) seen.socket.destroy();
    if (Date.now() > until) return null;
    await sleep(30 + Math.random() * 40);
  }
}

/** The app's side: takes the files, answers `lmx`, and keeps trying if an `lmx` command holds them for long. */
export class ControlHost {
  private owner: Owner | null = null;
  private control: Control | null = null;
  private ended = false;
  private unshared = false;

  constructor(private dir: () => string, private late: () => void) {}

  async open(waitMs = 5000): Promise<boolean> {
    try {
      const got = await own(this.dir(), true, waitMs);
      if (got instanceof Owner) this.owner = got;
      else {
        console.warn('Another lmx command still holds the settings. LocalMaxxer starts anyway and takes them over when it is done.');
        void this.retry();
      }
    } catch (e) {
      this.unshared = true;
      console.warn(`lmx cannot reach this window: ${(e as Error).message}`);
    }
    if (this.ended) this.close();
    return !!this.owner;
  }

  private async retry(): Promise<void> {
    while (!this.owner && !this.ended) {
      const got = await own(this.dir(), true, 2000).catch(() => null);
      if (!(got instanceof Owner)) {
        await sleep(1000);
        continue;
      }
      if (this.ended) return got.close();
      this.owner = got;
      this.late();
      if (this.control) void this.serve(this.control);
    }
  }

  /** Answers `lmx` and lets the app begin, now or as soon as the files are its own. */
  async serve(control: Control): Promise<void> {
    this.control = control;
    if (!this.owner && !this.unshared) return;
    this.owner?.answer(control);
    await control.begin().catch((e: unknown) => console.warn((e as Error).message));
  }

  close(): void {
    this.ended = true;
    this.owner?.close();
    this.owner = null;
  }
}

class Remote {
  private seq = 0;
  private open = new Map<number, { done: (v: never) => void; fail: (e: Error) => void; progress?: (p: Progress) => void }>();
  gone = false;

  constructor(private socket: net.Socket) {
    const end = (why: string) => {
      this.gone = true;
      for (const o of this.open.values()) o.fail(new Error(why));
      this.open.clear();
      socket.destroy();
    };
    onLines(socket, MAX_ANSWER, (raw) => {
      const m = raw as { id?: number | null; result?: unknown; error?: string; progress?: Progress };
      if (m.id === null) return end(m.error ?? 'LocalMaxxer refused the request.');
      const o = this.open.get(m.id as number);
      if (!o) return;
      if (m.progress) return o.progress?.(m.progress);
      this.open.delete(m.id as number);
      if (typeof m.error === 'string') o.fail(new Error(m.error));
      else o.done(m.result as never);
    }, end);
    socket.on('error', () => {});
    socket.on('close', () => end('LocalMaxxer was closed before it answered.'));
    if (socket.destroyed) end('LocalMaxxer was closed before it answered.');
    else socket.resume();
  }

  run<K extends OpName>(op: K, args: Ops[K]['args'], progress?: (p: Progress) => void, signal?: AbortSignal): Promise<Ops[K]['result']> {
    return new Promise((resolve, reject) => {
      if (this.gone) return reject(new Error('LocalMaxxer was closed before it answered.'));
      if (signal?.aborted) return reject(signal.reason as Error);
      const id = ++this.seq;
      const stop = () => say(this.socket, { id, cancel: true });
      const over = () => signal?.removeEventListener('abort', stop);
      this.open.set(id, { progress, done: (v) => { over(); resolve(v); }, fail: (e) => { over(); reject(e); } });
      signal?.addEventListener('abort', stop);
      say(this.socket, { id, op, args });
    });
  }

  close(): void {
    this.socket.end();
    this.socket.destroy();
  }
}

/** The app started while `lmx` worked on its own, so the request has to go there. */
class AppRuns extends Error {
  constructor(readonly socket: net.Socket) {
    super('LocalMaxxer has started.');
  }
}

class Link implements ControlLink {
  private remote: Remote | null = null;
  private core: Core;
  private control: Control;

  constructor(private waitMs: number) {
    const packaged = isPackaged();
    this.core = createCore(userDataDir, packaged);
    const hooks: Hooks = { app: false, engine: () => enginePath(packaged), busy: () => null, unload: async () => {}, restartEngine: () => {}, tell: () => {} };
    this.control = new Control(this.core, hooks, (change, signal) => this.alone(change, signal));
  }

  get app(): boolean {
    return !!this.remote && !this.remote.gone;
  }

  async reach(): Promise<Remote | null> {
    if (this.app) return this.remote;
    this.remote = null;
    for (let i = 0; i < 20; i++) {
      const sock = controlPath(userDataDir());
      mustBePrivate(sock, userDataDir());
      const seen = await look(sock);
      if (seen.kind === 'app') return (this.remote = new Remote(seen.socket));
      if ('socket' in seen) seen.socket.destroy();
      if (seen.kind === 'silent') throw new Error('LocalMaxxer is running but does not answer. Try again, or restart it.');
      if (seen.kind !== 'closed') return null;
      await sleep(50);
    }
    return null;
  }

  private refresh(): void {
    this.core.settings.load();
    this.core.downloads.reload();
  }

  private async alone<T>(change: () => Promise<T>, signal: AbortSignal): Promise<T> {
    const got = await own(userDataDir(), false, this.waitMs, signal);
    if (!got) throw new Error('Another lmx command is changing LocalMaxxer right now. Try again in a moment.');
    if (!(got instanceof Owner)) throw new AppRuns(got);
    try {
      signal.throwIfAborted();
      this.refresh();
      return await change();
    } finally {
      this.core.downloads.release();
      await this.core.api.leave();
      got.close();
    }
  }

  async run<K extends OpName>(op: K, args: Ops[K]['args'], progress?: (p: Progress) => void, signal?: AbortSignal): Promise<Ops[K]['result']> {
    const app = await this.reach();
    if (app) return app.run(op, args, progress, signal);
    try {
      this.refresh();
      return await this.control.run(op, args, progress, signal);
    } catch (e) {
      if (!(e instanceof AppRuns)) throw e;
      this.remote = new Remote(e.socket);
      return this.remote.run(op, args, progress, signal);
    }
  }

  watch(model: string, variant: string): Promise<DlState> {
    return this.run('download.state', { model, variant });
  }

  async close(): Promise<void> {
    this.remote?.close();
    this.remote = null;
  }
}

/** Connects to the running app. Without one, this process does the work and takes the files only while it changes them. */
export async function openControl(opts: { waitMs?: number } = {}): Promise<ControlLink> {
  const link = new Link(opts.waitMs ?? 10_000);
  await link.reach();
  return link;
}
