import { Found, ModelInfo, Version } from './api.js';
import { kindTag } from './brain.js';
import { fmt, h, icon, PC } from './dom.js';
import { items, refresh, variantsOf, watch } from './downloads.js';
import { factRow } from './facts.js';

export interface ExploreDeps {
  actions(model: string, variant: string): HTMLElement;
  media(kind: 'image' | 'video', variant: string): HTMLElement;
  vram(): number;
  toast(text: string): void;
  typing(on: boolean): void;
}

export type Kind = '' | 'free' | 'image' | 'video';

export const count = (n: number): string => (n >= 1e6 ? `${fmt(n / 1e6, n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${fmt(n / 1e3)}K` : String(n));
export const params = (n: number): string => (!n ? '' : n >= 1e12 ? `${fmt(n / 1e12, 1)}T` : n >= 9.95e9 ? `${fmt(n / 1e9)}B` : n >= 1e9 ? `${fmt(n / 1e9, 1).replace(/\.0$/, '')}B` : `${fmt(n / 1e6)}M`);
const gb = (b: number): string => `${fmt(b / 1e9, b < 9.95e9 ? 1 : 0)} GB`;

const PLACE: Record<Version['place'], [string, string]> = {
  gpu: ['Graphics card', 'Fits in the graphics card completely'],
  both: ['Graphics card + RAM', 'Part of it runs from normal memory'],
  ram: ['RAM', 'Runs on the processor from normal memory'],
  disk: ['SSD', 'Larger than the memory, so parts are read from the drive. Slow, but it runs.'],
};

export const sharedTag = (): HTMLElement => h('span', { class: 'kind plain', title: 'Larger than the graphics card, so parts wait in normal memory. Slower.' }, icon('layers', 13), PLACE.both[0]);

export const ssdTag = (): HTMLElement => h('span', { class: 'kind plain', title: PLACE.disk[1] }, icon('drive', 13), PLACE.disk[0]);

export const speed = (v: { tok_s: number }): string => (v.tok_s >= 10 ? `${fmt(v.tok_s)} tok/s` : `${fmt(Math.max(0.1, v.tok_s), 1)} tok/s`);

function backFor(img: HTMLImageElement): string {
  const n = 24;
  const c = document.createElement('canvas');
  c.width = n;
  c.height = n;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return '';
  g.drawImage(img, 0, 0, n, n);
  const p = g.getImageData(0, 0, n, n).data;
  let [solid, light] = [0, 0];
  for (let i = 0; i < p.length; i += 4) {
    if (p[i + 3] < 100) continue;
    solid += 1;
    light += p[i] * 0.3 + p[i + 1] * 0.59 + p[i + 2] * 0.11;
  }
  if (!solid || solid > n * n * 0.9) return '';
  return light / solid < 90 ? 'on-white' : light / solid > 225 ? 'on-black' : '';
}

const faces = new Map<string, Promise<string | null>>();
export function faceOf(maker: string, size = 34): HTMLElement {
  if (!maker) return h('span', { class: 'mf own', style: { '--mf': `${size}px` } }, icon('box', Math.round(size * 0.5)));
  const el = h('span', { class: 'mf', style: { '--mf': `${size}px` } }, (maker[0] ?? '?').toUpperCase());
  let p = faces.get(maker);
  if (!p) {
    p = window.lmx.face(maker).catch(() => null);
    faces.set(maker, p);
  }
  void p.then((url) => {
    if (!url) return;
    const img = h('img', { alt: '' }) as HTMLImageElement;
    img.src = url;
    img.addEventListener('load', () => {
      const back = backFor(img);
      if (back) el.classList.add(back);
      el.replaceChildren(img);
    });
  });
  return el;
}

export const bitWord = (v: { bits: number }): string => (v.bits >= 32 ? 'Original' : v.bits === 16 ? 'Original' : `${v.bits}-bit`);

const mediaTag = (m: 'image' | 'video'): HTMLElement => h('span', { class: 'kind plain' }, icon(m === 'image' ? 'image' : 'film', 13), m === 'image' ? 'Image' : 'Video');
export const sized = (name: string, n: number): string => {
  const m = /(?:^|[\s_-])(\d+(?:\.\d+)?)\s?B\b/i.exec(name);
  return m ? `${m[1]}B` : params(n);
};

export function createExplore(deps: ExploreDeps) {
  let kind: Kind = '';
  let query = '';
  let turn = 0;
  let hits: Found[] | null = null;
  let note = '';
  let error = '';
  let busy = false;
  let opened: string | null = null;
  let timer: number | undefined;
  let shown = 20;

  const input = h('input', { class: 'ex-input', type: 'text', spellcheck: 'false', placeholder: 'Search Hugging Face, or paste a link', 'aria-label': 'Search models' }) as HTMLInputElement;
  const clear = h('button', { class: 'ex-clear hidden', type: 'button', 'aria-label': 'Clear', onclick: () => { input.value = ''; type(); input.focus(); } }, icon('close', 14));
  const spin = h('span', { class: 'spinner-sm hidden' });
  const bar = h('label', { class: 'ex-bar' }, icon('search', 17), input, spin, clear);
  const list = h('div', { class: 'ex-list' });
  const el = h('div', { class: 'ex' }, bar, list);

  const type = () => {
    query = input.value.trim();
    clear.classList.toggle('hidden', !query);
    deps.typing(!!query);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void go(), /[/:]/.test(query) ? 60 : 320);
  };
  input.addEventListener('input', type);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      window.clearTimeout(timer);
      void go();
    }
    if (e.key === 'Escape' && input.value) {
      e.stopPropagation();
      input.value = '';
      type();
    }
  });

  async function go() {
    const my = ++turn;
    busy = true;
    error = '';
    note = '';
    spin.classList.remove('hidden');
    if (!hits) drawList();
    const r = await window.lmx.look(query, query ? '' : kind);
    if (my !== turn) return;
    busy = false;
    shown = 20;
    spin.classList.add('hidden');
    if (!r || 'error' in r) {
      error = r?.error ?? 'The search did not work. Try again.';
      hits = [];
    } else if ('open' in r) {
      hits = [];
      opened = r.open;
      note = '';
      drawList(r.open, r.pick, r.media);
      return;
    } else {
      hits = r.hits;
      note = r.note ?? '';
      opened = null;
    }
    drawList();
  }

  function detail(repo: string, pick?: string, media?: 'image' | 'video'): HTMLElement {
    const box = h('div', { class: 'ex-detail' }, h('div', { class: 'ex-wait' }, h('span', { class: 'spinner-sm' }), `Checking how it runs on this ${PC}`));
    void window.lmx.openRepo(repo, media).then((r) => {
      if (!r || 'error' in r) {
        box.replaceChildren(h('div', { class: 'ex-no' }, icon('alert', 15), r?.error ?? 'This model could not be checked. Try again.'));
        return;
      }
      box.replaceChildren(...body(r.info, r.versions, pick));
    });
    return box;
  }

  function body(info: ModelInfo, versions: Version[], pick?: string): HTMLElement[] {
    const facts = info.media ? h('span', null) : h('div', { class: 'ex-facts' }, kindTag(info.moe), factRow({ params: sized(info.name, info.params), experts: info.moe ? `${info.used} of ${info.experts}` : undefined, context: info.context, thinks: info.thinks, sees: info.sees }));
    if (!info.runs) return [facts, h('div', { class: 'ex-no' }, icon('alert', 15), info.why ?? 'This model does not run yet.')];
    const want = pick ? versions.find((v) => v.quant === pick || v.quant.endsWith(pick)) : undefined;
    const room = deps.vram();
    const first = want ?? (info.media ? [...versions].reverse().find((v) => v.bits < 16 && v.bytes / 1e9 + 1.4 <= room) : versions.find((v) => v.best)) ?? versions[0];
    const action = (v: Version, main: boolean): HTMLElement => {
      const slot = h('div', { class: 'ex-act' });
      const known = () => variantsOf(info.model).some((x) => x.variant === v.id && x.status !== 'missing');
      let was: boolean | null = null;
      const start = async () => {
        was = null;
        slot.replaceChildren(h('span', { class: 'spinner-sm' }));
        const r = await window.lmx.getModel(info.repo, v.id, info.media);
        if (!r.ok) {
          deps.toast(r.error ?? 'The download could not start.');
          draw();
          return;
        }
        await refresh();
        draw();
      };
      const draw = () => {
        const now = known();
        if (now === was && !(now && info.media)) return;
        was = now;
        slot.replaceChildren(known() ? (info.media ? deps.media(info.media, v.id) : deps.actions(info.model, v.id)) : h('button', { class: `btn btn-sm ${main ? 'btn-primary' : 'btn-ghost'}`, type: 'button', onclick: () => void start() }, icon('download', 14), 'Download'));
      };
      watch(slot, () => {
        if (!slot.querySelector('.spinner-sm')) draw();
      });
      return slot;
    };
    const cell = (v: Version, main: boolean) => {
      const [place, tip] = PLACE[v.place];
      const extra = info.media ? variantsOf(info.model).filter((x) => ['te', 'tok', 'vae', 'vae2'].includes(x.variant) && x.status !== 'done').reduce((n, x) => n + x.total, 0) : 0;
      const tight = !!info.media && v.bytes / 1e9 + 1.4 > room;
      return h('div', { class: `ex-ver ${main ? 'main' : ''} ${v.place}` },
        h('div', { class: 'ex-ver-text' },
          h('div', { class: 'ex-ver-name' }, h('b', null, bitWord(v)), h('span', null, v.quant), main ? h('span', { class: 'badge accent' }, want ? 'From your link' : `Best for this ${PC}`) : null),
          h('div', { class: 'ex-ver-sub', title: extra ? `The ${gb(extra)} are shared by all ${info.media} models and downloaded once` : info.media ? '' : tip }, h('span', null, extra ? `${gb(v.bytes)} + ${gb(extra)} once` : gb(v.bytes)), ...(info.media ? (tight ? [h('span', { class: 'ex-dot' }), h('span', null, PLACE.both[0])] : []) : [h('span', { class: 'ex-dot' }), h('span', { class: 'ex-speed' }, `about ${speed(v)}`), h('span', { class: 'ex-dot' }), h('span', null, place)])),
        ),
        action(v, main),
      );
    };
    const rest = versions.filter((v) => v !== first);
    const more = h('div', { class: 'ex-more hidden' });
    const btn = rest.length
      ? h('button', { class: 'ex-all', type: 'button', 'aria-expanded': 'false', onclick: () => {
          const on = more.classList.toggle('hidden') === false;
          if (on && !more.childElementCount) more.append(...rest.map((v) => cell(v, false)));
          btn!.setAttribute('aria-expanded', String(on));
          btn!.querySelector('span')!.textContent = on ? 'Fewer versions' : `${rest.length} more ${rest.length === 1 ? 'version' : 'versions'}`;
        } }, h('span', null, `${rest.length} more ${rest.length === 1 ? 'version' : 'versions'}`), icon('chevron', 14))
      : null;
    return [facts, cell(first, true), ...(btn ? [btn, more] : [])];
  }

  function card(f: Found): HTMLElement {
    const here = items().some((x) => (x.model === `hf--${f.repo.replace('/', '--')}` || x.info?.repo === f.repo) && x.status === 'done');
    const wrap = h('div', { class: `card ex-item ${opened === f.repo ? 'open' : ''}` });
    const row = h('button', { class: 'ex-row', type: 'button', 'aria-expanded': String(opened === f.repo), onclick: () => {
      const on = !wrap.classList.contains('open');
      list.querySelectorAll('.ex-item.open').forEach((x) => {
        x.classList.remove('open');
        x.querySelector('.ex-row')?.setAttribute('aria-expanded', 'false');
        x.querySelector('.ex-detail')?.remove();
      });
      opened = on ? f.repo : null;
      if (on) {
        wrap.classList.add('open');
        row.setAttribute('aria-expanded', 'true');
        wrap.append(detail(f.repo, undefined, f.media));
      }
    } },
      faceOf(f.maker),
      h('span', { class: 'ex-main' },
        h('span', { class: 'ex-name' }, h('span', { class: 'ex-title' }, f.name), f.media ? mediaTag(f.media) : kindTag(f.moe), f.params ? h('span', { class: 'ex-size' }, sized(f.name, f.params)) : null, f.sees ? h('span', { class: 'ex-eye', 'data-tip': 'Understands pictures', 'aria-label': 'Understands pictures' }, icon('eye', 14)) : null, f.free ? h('span', { class: 'ex-free' }, 'Uncensored') : null, here ? h('span', { class: 'badge accent' }, 'Installed') : null),
        h('span', { class: 'ex-sub' }, h('span', null, f.by), h('span', { class: 'ex-dot' }), h('span', { title: 'Downloads in the last 30 days' }, icon('download', 12), count(f.downloads)), f.likes ? h('span', { class: 'ex-dot' }) : null, f.likes ? h('span', null, `${count(f.likes)} likes`) : null),
      ),
      h('span', { class: 'ex-chev' }, icon('chevron', 16)),
    );
    wrap.append(row);
    if (opened === f.repo) wrap.append(detail(f.repo, undefined, f.media));
    return wrap;
  }

  function drawList(only?: string, pick?: string, media?: 'image' | 'video') {
    if (only) {
      const [by, name] = only.split('/');
      list.replaceChildren(h('div', { class: 'card ex-item open single' },
        h('div', { class: 'ex-row' }, faceOf(by), h('span', { class: 'ex-main' }, h('span', { class: 'ex-name' }, h('span', { class: 'ex-title' }, name.replace(/[-_.]?GGUF$/i, '').replace(/[-_]+/g, ' '))), h('span', { class: 'ex-sub' }, h('span', null, by)))),
        detail(only, pick, media)));
      return;
    }
    if (!hits && busy) {
      list.replaceChildren(...Array.from({ length: 6 }, () => h('div', { class: 'card ex-item ghost' }, h('div', { class: 'ex-row' }, h('span', { class: 'mf' }), h('span', { class: 'ex-main' }, h('span', { class: 'gh a' }), h('span', { class: 'gh b' }))))));
      return;
    }
    if (error) {
      list.replaceChildren(h('div', { class: 'ex-none' }, h('b', null, error), h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => void go() }, icon('refresh', 14), 'Try again')));
      return;
    }
    if (!hits?.length) {
      list.replaceChildren(h('div', { class: 'ex-none' }, h('b', null, 'No model found'), h('span', null, 'Try a shorter word, like Qwen or Gemma.')));
      return;
    }
    list.replaceChildren(
      ...(note ? [h('div', { class: 'ex-note' }, note)] : []),
      ...hits.slice(0, shown).map(card),
      ...(hits.length > shown ? [h('button', { class: 'ex-all wide', type: 'button', onclick: () => { shown += 20; drawList(); } }, h('span', null, 'Show more'), icon('chevron', 14))] : []),
    );
  }

  return {
    el,
    get kind() {
      return kind;
    },
    setKind(k: Kind) {
      if (k === kind && !query) return;
      kind = k;
      if (input.value) {
        input.value = '';
        query = '';
        clear.classList.add('hidden');
      }
      hits = null;
      void go();
    },
    focus() {
      input.focus();
      input.select();
    },
    show() {
      if (!hits && !busy) void go();
      else drawList();
    },
  };
}
