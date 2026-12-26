import { DlState, ModelRec, on } from './api.js';
import { fmt, h, icon } from './dom.js';

let items: DlState[] = [];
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
    const i = items.findIndex((x) => x.model === s.model && x.variant === s.variant);
    if (i >= 0) items[i] = s;
    else items.push(s);
    notifyDownloads();
    if (s.status === 'done') {
      if (s.custom) void refresh();
      void window.lmx.send({ type: 'hello' });
    }
  });
  await refresh();
}

export async function refresh(): Promise<void> {
  const r = await window.lmx.downloads();
  if (r) {
    items = r.items;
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
  return items.filter((x) => x.model === model && !x.drafter);
}

export function ggufModels(selected?: (model: string) => string | null): ModelRec[] {
  const models = new Map<string, ModelRec>();
  for (const v of items) {
    if (!v.custom || models.has(v.model)) continue;
    const name = v.custom.replace(/-GGUF$/i, '');
    const variant = selected?.(v.model);
    const ready = variantsOf(v.model).find((x) => x.status === 'done' && (!variant || x.variant === variant));
    const context = ready?.context || v.context || 8192;
    models.set(v.model, {
      id: v.model, name, short: name.split('/').pop(), maker: v.custom.split('/')[0], tools: !!ready?.tools, vision: false,
      context: String(context), context_max: context, context_max_model: context, blurb: v.note, released: '', available_in: 'llama.cpp',
      aa_index: null, fits: true, best: false, fastest: false,
    });
  }
  return [...models.values()];
}

export const hasQwen4 = (): boolean => items.some((x) => /^qwen4/i.test(x.model) && !x.drafter && x.status === 'done');

export function onDownloads(cb: () => void): void {
  subs.add(cb);
}

export function turboOf(model: string): DlState | null {
  return items.find((x) => x.model === model && x.drafter) ?? null;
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
    const s = opts.variant ? items.find((x) => x.model === model && x.variant === opts.variant) ?? null : forModel(model, opts.prefer);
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
