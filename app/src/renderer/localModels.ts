import { LocalDetails, LocalModel, LocalPickResult, ModelRec, Plan, on } from './api.js';
import { PC, fmt, h, icon } from './dom.js';

export interface LocalDeps {
  plan(): Plan;
  sharedMemory(): boolean;
  has(id: string): boolean;
  selectedId(): string | null;
  loadedId(): string | null;
  locked(): boolean;
  use(id: string): void;
  load(id: string): void;
  unload(): void;
  forget(id: string): void;
  refresh(): Promise<void>;
  rerender(): void;
  showChat(): void;
  toast(text: string): void;
}

const size = (b: number) => (b >= 1e9 ? `${fmt(b / 1e9, 1)} GB` : `${fmt(Math.max(1, b / 1e6))} MB`);
const gib = (b: number) => b / 1073741824;

export function localMemory(m: ModelRec, shared: boolean): string {
  const p = m.plan;
  if (!p) return m.fits ? '' : `This model needs more memory than this ${PC} has. It may be very slow or fail to load`;
  if (p.mode === 'disk-assisted' || p.mode === 'cpu-disk') return `Larger than the memory of this ${PC}, so parts are read from disk. Answers will be slow`;
  if (shared) return `Fits in the memory of this ${PC}`;
  const parts = [p.vram_needed_gb > 0 ? `${fmt(p.vram_needed_gb, 1)} GB of graphics memory` : '', p.ram_needed_gb > 0 ? `${fmt(p.ram_needed_gb, 1)} GB of RAM` : ''].filter(Boolean);
  return parts.length ? `Will use about ${parts.join(' and ')}` : '';
}

export function localNotReady(m: ModelRec): string {
  return m.problem ?? (m.runs === false ? `This model cannot run on this ${PC}.` : 'LocalMaxxer cannot find or read the model file. Check Settings → Models.');
}

function estimate(d: LocalDetails, deps: LocalDeps): string[] {
  const b = deps.plan().budget;
  const weights = gib(Math.max(0, d.tensorBytes - d.perLayerBytes));
  const vram = b.cpu_only ? 0 : b.usable_vram_gb;
  const shared = deps.sharedMemory();
  const room = shared ? Math.max(vram, b.ram_budget_gb) : vram + b.ram_budget_gb;
  const have = shared || !vram
    ? `This ${PC} has about ${fmt(room, 1)} GB of memory for models.`
    : `This ${PC} has about ${fmt(vram, 1)} GB of graphics memory and ${fmt(b.ram_budget_gb, 1)} GB of RAM for models.`;
  const out = [
    `${d.perLayerBytes > 0 ? 'Without its lookup table, the model' : 'The model'} takes about ${fmt(weights, 1)} GB of memory. ${have}`,
    weights > room
      ? 'That is more than it has, so parts would be read from disk while it answers, which is slow, or it may not run.'
      : 'That should fit, though chats need some memory too.',
  ];
  if (d.perLayerBytes > 0) out.push(`The lookup table is another ${fmt(gib(d.perLayerBytes), 1)} GB. LocalMaxxer reads it from disk as needed, so it does not have to fit in memory.`);
  return out;
}

function openModal(title: string, onClose: () => void = () => {}) {
  const body = h('div', { class: 'lm-body' });
  const x = h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, icon('close', 15));
  const head = h('h3', { class: 'lm-title' }, title);
  const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal lm' }, x, head, body));
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    back.remove();
    document.removeEventListener('keydown', key, true);
    onClose();
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  document.addEventListener('keydown', key, true);
  document.body.append(back);
  return { body, head, close, isOpen: () => open };
}

const button = (label: string, cls: string, fn: () => void, disabled = false) => h('button', { class: `btn btn-sm ${cls}`, type: 'button', disabled, onclick: fn }, label);

export function createLocalModels(deps: LocalDeps) {
  let list: LocalModel[] = [];
  let listError: string | null = null;
  let picking = false;
  let armed: string | null = null;
  let timer: number | undefined;
  let box: HTMLElement | null = null;
  const removing = new Set<string>();

  async function openImport() {
    if (picking || document.querySelector('.modal.lm')) return;
    picking = true;
    let r: LocalPickResult | null;
    try {
      r = await window.lmx.localPick();
    } catch {
      r = { ok: false, error: 'That file could not be read.', missing: [], incomplete: [] };
    } finally {
      picking = false;
    }
    if (!r) return;
    if (r.ok) details(r.token, r.details);
    else failed(r.error);
  }

  function failed(error: string) {
    const m = openModal('This file cannot be used');
    m.body.append(
      h('div', { class: 'lm-note bad', role: 'alert' }, icon('alert', 15), h('span', null, error)),
      h('div', { class: 'lm-acts' }, button('Close', 'btn-ghost', m.close), button('Choose another file', 'btn-primary', () => { m.close(); void openImport(); })),
    );
  }

  function details(token: string, first: LocalDetails) {
    let d = first;
    let checking = false;
    let adding = false;
    let error: string | null = null;
    let off = () => {};
    const m = openModal('Use your own model', () => {
      off();
      if (checking) void window.lmx.localCancel(token);
    });

    const name = h('input', { class: 'ask-input lm-name', type: 'text', maxlength: 80, spellcheck: 'false', 'aria-label': 'Model name' });
    name.value = first.existing?.name ?? first.name;
    const top = h('div', { class: 'lm-rest' });
    const acts = h('div', { class: 'lm-acts' });
    const add = h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => void save() });
    name.addEventListener('input', () => sync());
    name.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !add.disabled) void save();
    });

    const busy = () => !!d.existing && deps.loadedId() === d.existing.id && deps.locked();
    const sync = () => {
      add.disabled = !d.canAdd || checking || adding || !name.value.trim();
      add.textContent = adding ? 'Adding…' : d.check === 'differs' ? 'Import anyway' : d.check === 'unverified' && d.canAdd ? 'Import without checking' : d.existing ? 'Update model' : 'Import';
    };

    const fact = (k: string, v: string) => h('div', { class: 'lm-fact' }, h('span', null, k), h('b', null, v));
    const note = (cls: string, ic: string, text: string) => h('div', { class: `lm-note ${cls}` }, icon(ic, 15), h('span', null, text));

    const fill = h('div', { class: 'progress-fill' });
    const pct = h('span', { class: 'sk-imp-pct' }, '0%');
    const file = h('span', { class: 'sk-imp-stage' }, 'Starting…');
    const stop = button('Stop check', 'btn-ghost', () => {
      stop.disabled = true;
      void window.lmx.localCancel(token);
    });
    const progress = h('div', { class: 'lm-check' },
      h('div', { class: 'lm-check-row' }, h('span', { class: 'spinner-sm' }), h('div', { class: 'sk-imp-text' }, h('span', { class: 'sk-imp-name' }, 'Checking the file'), file), pct, stop),
      h('div', { class: 'progress' }, fill));

    const render = () => {
      const bad = d.check === 'differs';
      top.replaceChildren(
        h('div', { class: 'lm-facts' },
          fact('Parts', String(d.files.length)),
          fact('Size', size(d.bytes)),
          fact('Layers', fmt(d.layers)),
          fact('Context', d.context ? `${fmt(d.context)} tokens` : 'Not stated'),
        ),
        note(bad ? 'warn' : d.check === 'match' ? 'ok' : '', bad ? 'alert' : d.check === 'match' ? 'check' : 'info', d.message),
        ...(bad && d.canAdd ? [h('p', { class: 'lm-text warn' }, 'Only import it if you trust where it came from. It may not work or may give wrong answers.')] : []),
        ...(d.check === 'unverified' && !d.canAdd ? [h('p', { class: 'lm-text' }, 'This file has to be checked before it can be imported.')] : []),
        ...(checking ? [progress] : d.check === 'unverified' ? [button('Check file', 'btn-ghost lm-checkbtn', () => void verify())] : []),
        h('div', { class: 'lm-mem' }, ...estimate(d, deps).map((t) => h('p', { class: 'lm-text' }, t))),
        ...(d.existing ? [h('p', { class: 'lm-text' }, `This file is already in your list as “${d.existing.name}”. Importing it updates that entry.`)] : []),
        ...(d.erasable ? [h('p', { class: 'lm-text warn' }, 'This file is inside one of LocalMaxxer’s own folders. “Erase everything” in Settings would delete it too.')] : []),
        ...(error ? [note('bad', 'alert', error)] : []),
      );
      sync();
    };

    const verify = async () => {
      checking = true;
      error = null;
      stop.disabled = false;
      fill.style.setProperty('width', '0%');
      pct.textContent = '0%';
      file.textContent = 'Starting…';
      off = on((e) => {
        if (e?.type !== 'local_verify' || e.token !== token) return;
        const f = e.total > 0 ? Math.min(100, (100 * e.done) / e.total) : 0;
        fill.style.setProperty('width', `${f.toFixed(1)}%`);
        pct.textContent = `${Math.floor(f)}%`;
        file.textContent = e.file;
      });
      render();
      const r = await window.lmx.localVerify(token);
      off();
      checking = false;
      if (!m.isOpen()) return;
      if (r.ok) d = r.details;
      else if (!r.cancelled) error = r.error;
      render();
    };

    const save = async () => {
      if (add.disabled) return;
      if (busy()) {
        error = 'This model is in use right now. Wait until it is free, then update it.';
        return render();
      }
      adding = true;
      error = null;
      sync();
      const r = await window.lmx.localAdd(token, name.value.trim());
      adding = false;
      if (r.ok) {
        const open = m.isOpen();
        m.close();
        const done = deps.refresh();
        if (open) added(r.model, r.updated, done);
        else deps.toast(`“${r.model.name}” is in your list of local models.`);
        void done.then(() => deps.rerender());
        return;
      }
      if (!m.isOpen()) return deps.toast(r.error);
      error = r.error;
      render();
    };

    acts.append(button('Cancel', 'btn-ghost', m.close), add);
    m.body.append(h('label', { class: 'lm-label' }, h('span', null, 'Name'), name), top, acts);
    render();
    name.select();
  }

  function added(model: LocalModel, updated: boolean, refreshed: Promise<void>) {
    const m = openModal(updated ? 'Model updated' : 'Model added');
    const status = h('p', { class: 'lm-text' }, 'Getting it ready…');
    const acts = h('div', { class: 'lm-acts' }, button('Done', 'btn-ghost', m.close));
    m.body.append(h('div', { class: 'lm-note ok' }, icon('check', 15), h('span', null, `“${model.name}” is in your list of local models.`)), status, acts);
    void refreshed.then(() => {
      const rec = deps.plan().models.find((x) => x.id === model.id);
      if (rec && rec.runs !== false && !rec.problem && deps.has(model.id)) {
        status.textContent = `${localMemory(rec, deps.sharedMemory()) || 'It is ready to use'}.`;
        acts.append(button('Use in chat', 'btn-primary', () => {
          m.close();
          deps.use(model.id);
          deps.showChat();
        }));
      } else status.textContent = rec ? localNotReady(rec) : 'It cannot be used yet. Restart LocalMaxxer if it does not show up.';
    });
  }

  function rename(model: LocalModel) {
    const m = openModal('Rename model');
    const input = h('input', { class: 'ask-input lm-name', type: 'text', maxlength: 80, spellcheck: 'false', 'aria-label': 'Model name' });
    input.value = model.name;
    const error = h('div', { class: 'sk-fail hidden', role: 'alert' });
    let saving = false;
    const save = async () => {
      const name = input.value.trim();
      if (!name || saving) return;
      saving = true;
      const r = await window.lmx.localRename(model.id, name);
      saving = false;
      if (!r.ok) {
        error.textContent = r.error;
        error.classList.remove('hidden');
        return;
      }
      m.close();
      await deps.refresh();
      deps.rerender();
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') void save();
    });
    m.body.append(input, error, h('div', { class: 'lm-acts' }, button('Cancel', 'btn-ghost', m.close), button('Save', 'btn-primary', () => void save())));
    input.select();
  }

  async function remove(model: LocalModel) {
    if (deps.locked() || removing.has(model.id)) return;
    removing.add(model.id);
    paint();
    const r = await window.lmx.localRemove(model.id);
    removing.delete(model.id);
    if (!r.ok) {
      deps.toast(r.error);
      paint();
      return;
    }
    list = list.filter((x) => x.id !== model.id);
    deps.forget(model.id);
    deps.rerender();
    await deps.refresh();
  }

  function row(model: LocalModel): HTMLElement {
    const rec = deps.plan().models.find((x) => x.id === model.id);
    const on = deps.loadedId() === model.id;
    const usable = !model.missing && !!rec && rec.runs !== false && !rec.problem && deps.has(model.id);
    const sure = armed === model.id;
    const trouble = model.missing ? 'File not found. Put it back, or remove this entry.' : rec?.problem ?? (rec?.runs === false ? localNotReady(rec) : null);
    const status = sure
      ? 'Click the trash again to remove it from this list. Your file stays.'
      : trouble ?? (on ? 'Loaded' : usable && rec ? localMemory(rec, deps.sharedMemory()) : 'Not ready yet');
    const ib = (ic: string, title: string, fn: () => void, cls = '', disabled = false) => h('button', { class: `icon-btn sm2 ${cls}`, type: 'button', title, 'aria-label': title, disabled, onclick: fn }, icon(ic, 15));
    return h('div', { class: 'card tier-row' },
      h('div', { class: 'tier-main' },
        h('div', { class: 'tier-name' }, h('span', null, model.name), h('span', { class: 'tier-ver' }, size(model.bytes)), on ? h('span', { class: 'badge ok' }, 'Loaded') : null),
        status && status !== 'Loaded' ? h('div', { class: `tier-sub ${sure ? 'lm-warn' : trouble ? 'lm-bad' : ''}` }, status) : null,
      ),
      h('div', { class: 'row-acts' },
        deps.selectedId() === model.id && usable
          ? h('span', { class: 'badge accent' }, 'In chat')
          : button('Use in chat', 'btn-ghost', () => { deps.use(model.id); deps.rerender(); }, !usable),
        h('button', { class: `switch ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), 'aria-label': 'Loaded', type: 'button', disabled: deps.locked() || (!on && !usable), title: on ? 'Turn off and free the memory' : 'Turn on now', onclick: () => {
          if (on) deps.unload();
          else {
            deps.use(model.id);
            deps.load(model.id);
          }
        } }, h('span', { class: 'knob' })),
        ib('folder', `Show in folder · ${model.path}`, () => void window.lmx.localReveal(model.id), '', model.missing),
        ib('edit', 'Rename', () => rename(model)),
        ib('trash', sure ? 'Click again to remove. Only the entry goes, your file stays.' : 'Remove from this list. Your file stays.', () => {
          window.clearTimeout(timer);
          if (!sure) {
            armed = model.id;
            timer = window.setTimeout(() => { armed = null; paint(); }, 4000);
            paint();
            return;
          }
          armed = null;
          void remove(model);
        }, sure ? 'danger' : '', deps.locked() || removing.has(model.id)),
      ),
    );
  }

  function paint() {
    box?.replaceChildren(
      h('div', { class: 'm-group lm-head' }, h('span', null, 'Your local models'), button('Import model', 'btn-ghost', () => void openImport())),
      ...(listError ? [h('div', { class: 'lm-note warn' }, icon('alert', 15), h('span', null, listError))] : []),
      ...(list.length ? list.map(row) : [h('div', { class: 'set-muted lm-empty' }, `Already have a Qwen 4 GGUF file? Import it and use it here. The file stays where it is on your ${PC}.`)]),
    );
  }

  function section(): HTMLElement {
    const el = h('div', { class: 'tier mine lm-list' });
    box = el;
    paint();
    void window.lmx.localList().then((r) => {
      if (!r || box !== el) return;
      list = r.models;
      listError = r.error;
      paint();
    });
    return el;
  }

  const pickerItem = (close: () => void) => h('button', { class: 'ctl-item manage', type: 'button', onclick: () => { close(); void openImport(); } }, icon('plus', 14), 'Use local model');

  return { section, pickerItem };
}
