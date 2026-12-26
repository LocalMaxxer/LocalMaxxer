import { DlState, on } from './api.js';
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
    if (s.status === 'done') void window.lmx.send({ type: 'hello' });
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
  const mine = items.filter((x) => x.model === model && x.variant !== 'turbo');
  return mine.find((x) => x.status === 'done') ?? mine.find((x) => x.status !== 'missing') ?? mine.find((x) => x.variant === prefer) ?? mine[0] ?? null;
}

export function variantsOf(model: string): DlState[] {
  return items.filter((x) => x.model === model && x.variant !== 'turbo');
}

export function turboOf(model: string): DlState | null {
  return items.find((x) => x.model === model && x.variant === 'turbo') ?? null;
}

// Exact-variant lookup INCLUDING 'turbo'. variantsOf() drops 'turbo' because
// for chat models it means the separate Qwen-turbo variant — but Whisper's
// "Large v3 Turbo" is literally id 'turbo', so voice gates must use this.
export function variantOf(model: string, variant: string): DlState | null {
  return items.find((x) => x.model === model && x.variant === variant) ?? null;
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
      return [`${size(s.done)} of ${size(s.total)}`, s.speed > 0 ? `${fmt(s.speed / 1e6)} MB/s` : 'starting…', eta(s)].filter(Boolean).join(' · ');
    case 'checking':
      return `Checking what was already downloaded… ${size(s.done)}`;
    case 'verifying':
      return 'Verifying the file…';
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
    const active = s.status === 'downloading' || s.status === 'checking' || s.status === 'verifying';
    const showBar = active || s.status === 'paused' || (s.status === 'error' && s.done > 0);
    const act = (action: 'start' | 'pause' | 'remove') => void window.lmx.download(action, s.model, s.variant);
    let button: HTMLElement | null = null;
    if (s.status === 'missing') button = h('button', { class: 'btn btn-primary btn-sm', onclick: () => act('start') }, icon('download', 15), 'Download');
    else if (s.status === 'downloading' || s.status === 'checking') button = h('button', { class: 'btn btn-ghost btn-sm', onclick: () => act('pause') }, 'Pause');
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
    );
  };
  watch(el, render);
  return el;
}
