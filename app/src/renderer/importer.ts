import { DlState } from './api.js';
import { h, icon } from './dom.js';
import { items, refresh, watch } from './downloads.js';

export interface ImportDeps {
  row(s: DlState): HTMLElement;
  done(model: string, name: string): void;
}

export const imported = (): DlState[] => items().filter((x) => x.own && x.status !== 'missing');

let busy = false;
export async function pickModel(file?: string, again?: string): Promise<{ model: string; name: string } | { error: string } | null> {
  if (busy) return null;
  busy = true;
  try {
    const r = await window.lmx.importModel(file, again);
    if (!r) return null;
    if (!r.ok || !r.model) return { error: r.error ?? 'This file could not be read.' };
    await refresh();
    return { model: r.model, name: r.name ?? 'Your model' };
  } finally {
    busy = false;
  }
}

export function createImport(deps: ImportDeps): HTMLElement {
  let reading = '';
  let error = '';
  const el = h('div', { class: 'im' });
  const go = async (file?: string) => {
    if (reading) return;
    error = '';
    reading = file ? file.split(/[\\/]/).pop() ?? 'file' : 'your file';
    draw();
    const r = await pickModel(file);
    reading = '';
    if (r && 'error' in r) error = r.error;
    draw();
    if (r && 'model' in r) deps.done(r.model, r.name);
  };
  const zone = h('div', { class: 'card im-zone' });
  const list = h('div', { class: 'im-list' });
  zone.addEventListener('dragover', (e) => {
    e.preventDefault();
    e.stopPropagation();
    zone.classList.add('over');
  });
  zone.addEventListener('dragleave', () => zone.classList.remove('over'));
  zone.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    zone.classList.remove('over');
    const f = [...(e.dataTransfer?.files ?? [])].find((x) => /\.gguf$/i.test(x.name)) ?? e.dataTransfer?.files[0];
    const p = f ? window.lmx.filePath(f) : '';
    if (p) void go(p);
  });
  function draw() {
    zone.classList.toggle('busy', !!reading);
    zone.replaceChildren(
      h('span', { class: 'im-icon' }, reading ? h('span', { class: 'spinner-sm' }) : icon('box', 26)),
      h('b', null, reading ? 'Reading the file…' : 'Import your own model'),
      h('span', { class: 'im-sub' }, 'GGUF file. It stays where it is.'),
      ...(error ? [h('span', { class: 'im-error' }, icon('alert', 14), error)] : []),
      h('button', { class: 'btn btn-primary', type: 'button', disabled: !!reading, onclick: () => void go() }, icon('folder', 15), 'Choose file'),
    );
  }
  draw();
  watch(list, () => {
    const mine = imported();
    list.replaceChildren(...(mine.length ? [h('div', { class: 'm-group' }, 'Imported'), ...mine.map((s) => deps.row(s))] : []));
  });
  el.append(zone, list);
  return el;
}
