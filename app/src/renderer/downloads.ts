import { DlState, ModelRec, on } from './api.js';
import { fmt, h, icon } from './dom.js';
import { plainName } from './facts.js';

let all: DlState[] = [];
export const items = (): DlState[] => all;
let folder = '';
const subs = new Set<() => void>();

export function notifyDownloads(): void {
  subs.forEach((cb) => cb());
}

export async function initDownloads(): Promise<void> {
  on((m) => {
    if (m.type !== 'download') return;
    const s = { ...m } as DlState & { type?: string };
    delete s.type;
    const i = all.findIndex((x) => x.model === s.model && x.variant === s.variant);
    if (i >= 0) all[i] = s;
    else all.push(s);
    notifyDownloads();
    if (s.status === 'done') void window.lmx.send({ type: 'hello' });
  });
  await refresh();
}

export async function refresh(): Promise<void> {
  const r = await window.lmx.downloads();
  if (r) {
    all = r.items;
    folder = r.dir;
  }
  notifyDownloads();
}

export function forModel(model: string | null, prefer?: string | null): DlState | null {
  if (!model) return null;
  const mine = variantsOf(model);
  return mine.find((x) => x.status === 'done') ?? mine.find((x) => x.status !== 'missing') ?? mine.find((x) => x.variant === prefer) ?? mine[0] ?? null;
}

export const running = (s: DlState | null | undefined): boolean => !!s && ['downloading', 'checking', 'verifying', 'preparing'].includes(s.status);

export function variantsOf(model: string): DlState[] {
  return all.filter((x) => x.model === model && !x.drafter);
}

export function ownModels(): ModelRec[] {
  const out = new Map<string, ModelRec>();
  for (const x of all) {
    const i = x.info;
    if (!i || i.media || x.status !== 'done') continue;
    const had = out.get(x.model);
    if (had) continue;
    out.set(x.model, {
      id: x.model, name: i.name, short: x.own ? i.short : plainName(i.name), runs: i.runs, arch: i.arch, tools: true, moe: i.moe, thinks: i.thinks, vision: !!i.sees, own: true, maker: i.maker, released: '', context: '', blurb: '', aa_index: null, available_in: '', fits: true, best: false, fastest: false,
      context_max: Math.max(4096, i.context_max), context_max_model: Math.max(4096, i.context), plan: { pack: x.variant } as ModelRec['plan'],
    });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export const nameFor = (id: string): string | null => all.find((x) => x.model === id && x.info)?.info?.name ?? null;

export const hasQwen4 = (model?: string): boolean => all.some((x) => /^qwen4/i.test(x.model) && (model === undefined || x.model === model) && !x.drafter && !x.eyes && x.status === 'done');

export function pcModelFor(m: ModelRec | null): ModelRec | null {
  return m && m.runs !== false && m.tools !== false && hasQwen4(m.id) ? m : null;
}

export function onDownloads(cb: () => void): void {
  subs.add(cb);
}

export function turboOf(model: string): DlState | null {
  return all.find((x) => x.model === model && x.drafter && !x.eyes) ?? null;
}

export function eyesOf(model: string): DlState | null {
  const home = model.replace(/-uncensored$/, '');
  return all.find((x) => x.model === home && x.eyes) ?? null;
}

export function modelsFolder(): string {
  return folder;
}

export async function chooseFolder(): Promise<string | null> {
  const r = await window.lmx.chooseModelsDir();
  if (!r) return null;
  folder = r.dir;
  await refresh();
  return r.error;
}

export function watch(el: HTMLElement, render: () => void): void {
  let seen = false;
  const cb = () => {
    if (el.isConnected) seen = true;
    else if (seen) {
      subs.delete(cb);
      return;
    }
    render();
  };
  subs.add(cb);
  render();
}

const gb = (b: number) => `${fmt(b / 1e9, 1)} GB`;
const size = (b: number) => (b >= 1e9 ? gb(b) : `${fmt(b / 1e6)} MB`);

function eta(s: DlState): string {
  if (s.speed <= 0) return '';
  const secs = (s.total - s.done) / s.speed;
  if (secs < 90) return 'less than 2 min left';
  const mins = Math.round(secs / 60);
  if (mins < 60) return `about ${mins} min left`;
  return `about ${Math.floor(mins / 60)} h ${mins % 60} min left`;
}

export function downloadLine(s: DlState): string {
  switch (s.status) {
    case 'missing':
      return `${size(s.total)} download`;
    case 'downloading':
      if (s.wait) return `${size(s.done)} of ${size(s.total)} · ${s.wait}…`;
      return [`${size(s.done)} of ${size(s.total)}`, s.speed > 0 ? `${fmt(s.speed / 1e6)} MB/s` : 'starting…', eta(s)].filter(Boolean).join(' · ');
    case 'checking':
      return s.done > 0 ? `Checking the files on your drive… ${size(s.done)} of ${size(s.total)}` : 'Getting ready…';
    case 'verifying':
      return s.wait ? `${s.wait}…` : 'Verifying the file…';
    case 'preparing':
      return 'Getting the model ready. This takes a few minutes, once…';
    case 'paused':
      return `Paused at ${size(s.done)} of ${size(s.total)}`;
    case 'done':
      return `Downloaded · ${size(s.total)}`;
    case 'error':
      return s.error ?? 'Download failed';
  }
}

export function downloadPanel(model: string | null, opts: { removable?: boolean; prefer?: string | null; variant?: string } = {}): HTMLElement {
  const el = h('div', { class: 'dl' });
  let confirmRemove = false;
  let confirmTimer: number | undefined;
  const render = () => {
    const s = opts.variant ? all.find((x) => x.model === model && x.variant === opts.variant) ?? null : forModel(model, opts.prefer);
    if (!s) {
      el.replaceChildren(h('div', { class: 'dl-line muted' }, 'This model is not available for download yet.'));
      return;
    }
    const pct = s.total > 0 ? Math.min(100, (100 * s.done) / s.total) : 0;
    const active = running(s);
    const showBar = active || s.status === 'paused' || (s.status === 'error' && s.done > 0 && !s.room);
    const act = (action: 'start' | 'pause' | 'remove') => void window.lmx.download(action, s.model, s.variant);
    let button: HTMLElement | null = null;
    if (s.status === 'missing') button = h('button', { class: 'btn btn-primary btn-sm', onclick: () => act('start') }, icon('download', 15), 'Download');
    else if (active) button = h('button', { class: 'btn btn-ghost btn-sm', onclick: () => act('pause') }, 'Pause');
    else if (s.status === 'paused') button = h('button', { class: 'btn btn-primary btn-sm', onclick: () => act('start') }, 'Resume');
    else if (s.status === 'error') button = h('button', { class: 'btn btn-primary btn-sm', onclick: () => act('start') }, 'Try again');
    else if (s.status === 'done' && opts.removable)
      button = h('button', {
        class: `link-btn ${confirmRemove ? 'danger' : ''}`,
        onclick: () => {
          if (confirmRemove) {
            confirmRemove = false;
            act('remove');
            return;
          }
          confirmRemove = true;
          window.clearTimeout(confirmTimer);
          confirmTimer = window.setTimeout(() => {
            confirmRemove = false;
            render();
          }, 3000);
          render();
        },
      }, icon('trash', 13), confirmRemove ? 'Click again to delete' : 'Delete files');
    el.replaceChildren(
      h('div', { class: 'dl-row' },
        h('div', { class: `dl-line ${s.status === 'error' ? 'error' : ''}` }, s.status === 'done' ? icon('check', 14) : null, downloadLine(s)),
        button,
      ),
      ...(showBar ? [h('div', { class: 'progress dl-bar' }, h('div', { class: 'progress-fill', style: { width: `${pct.toFixed(1)}%` } }))] : []),
      ...(active && s.total >= 2e9 ? [h('div', { class: 'dl-keep' }, 'You can close LocalMaxxer. The download keeps going on its own.')] : []),
    );
  };
  watch(el, render);
  return el;
}
