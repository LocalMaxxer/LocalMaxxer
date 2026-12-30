import { append, h, icon, logo, PC } from './dom.js';
import { running, variantsOf, watch } from './downloads.js';
import { select } from './select.js';

export const IMAGE_MODEL = 'qwen-image-2.1-turbo';
export const IMAGE_HOMES = [IMAGE_MODEL, 'pictures'];
const SIDES = ['te', 'vae', 'vae2'];
const states = () => IMAGE_HOMES.flatMap((m) => variantsOf(m));
export const imageHome = (v: string): string => states().find((s) => s.variant === v && !SIDES.includes(v))?.model ?? IMAGE_MODEL;

export interface ImageItem {
  id: string;
  path: string;
  name: string;
  prompt: string;
  width: number;
  height: number;
  seed: number;
  thumb?: string;
  bytes?: number;
  ms?: number;
  created: number;
  thread?: string;
  ask?: string;
  edit?: boolean;
}

export interface ImageRun {
  id: string;
  prompt: string;
  width: number;
  height: number;
  stage: string;
  progress: number;
  started: number;
  jobId?: string;
  thread: string;
  ask: string;
  edit?: boolean;
}

export type ImageMode = 'new' | 'change' | 'tweak' | 'fresh';

export interface ImageDeps {
  thread(): ImageItem[];
  threadId(): string | null;
  running(): ImageRun | null;
  mediaUrl(p: string): Promise<string | null>;
  generate(text: string, width: number, height: number, mode: ImageMode): void;
  again(item: ImageItem): void;
  stop(): void;
  copy(p: string): void;
  showItem(p: string): void;
  open(p: string): void;
  chatBusy(): boolean;
  choose(): void;
  mic(box: HTMLTextAreaElement): HTMLElement;
}

export const threadOf = (it: ImageItem): string => it.thread ?? it.id;

const sentence = (s: string): string => {
  const t = s.trim().replace(/\s+/g, ' ');
  if (!t) return '';
  const c = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]$/.test(c) ? c : `${c}.`;
};

export function mergePrompt(thread: ImageItem[], ask: string): string {
  if (!thread.length) return ask.trim();
  const base = thread[0].prompt;
  const edits = [...thread.slice(1).filter((x) => x.ask && x.ask !== 'Another take').map((x) => x.ask as string), ask];
  const seen = new Set<string>();
  const keep = edits.filter((e) => {
    const k = e.trim().toLowerCase();
    if (!k || seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return [sentence(base), ...keep.slice(-4).map(sentence)].join(' ').slice(0, 2400);
}

export const SIZES: { id: string; label: string; w: number; h: number; ic: string }[] = [
  { id: 'square', label: 'Square', w: 1024, h: 1024, ic: 'M5 5h14v14H5z' },
  { id: 'wide', label: 'Wide', w: 1344, h: 768, ic: 'M3 7h18v10H3z' },
  { id: 'tall', label: 'Tall', w: 768, h: 1344, ic: 'M7 3h10v18H7z' },
  { id: 'quick', label: 'Quick', w: 768, h: 768, ic: 'M7 7h10v10H7z' },
];

const OURS: Record<string, { bits: string; vram: number }> = {
  dit: { bits: '4-bit', vram: 6 },
  'dit-q8': { bits: '8-bit', vram: 10 },
};

export interface ImageKind {
  name: string;
  bits: string;
  vram: number;
  maker: string;
  few: boolean;
}


export const imageNeeds = (bytes: number): number => Math.ceil(bytes / 1e9 + 1.4);

export function imageKind(v: string): ImageKind | null {
  if (OURS[v]) return { name: 'Qwen-Image 2.1', ...OURS[v], maker: 'Qwen', few: true };
  const s = states().find((x) => x.variant === v && x.info);
  const bits = /Q(\d)/i.exec(s?.label ?? '')?.[1];
  return s?.info ? { name: s.info.name, bits: bits ? `${bits}-bit` : s.label, vram: imageNeeds(s.total), maker: s.info.maker, few: s.info.few !== false } : null;
}

export const imageVariants = (): string[] => [...Object.keys(OURS), ...states().filter((s) => s.info).map((s) => s.variant)];
export const imageName = (): string => imageKind(chosenImage())?.name ?? 'Qwen-Image 2.1';

export function imageParts(variant: string) {
  return variantsOf(imageHome(variant)).filter((s) => SIDES.includes(s.variant) || s.variant === variant);
}

export function imageDone(variant: string): boolean {
  const p = imageParts(variant);
  return p.length > 2 && p.some((s) => s.variant === variant) && p.every((s) => s.status === 'done');
}

export function chosenImage(): string {
  const want = localStorage.getItem('lmx.imageVariant');
  if (want && imageKind(want) && imageDone(want)) return want;
  const done = imageVariants().filter((v) => imageDone(v));
  const begun = imageVariants().filter((v) => imageParts(v).some((p) => p.variant === v && (p.done > 0 || running(p))));
  return done[0] ?? (want && begun.includes(want) ? want : begun[0]) ?? (want && imageKind(want) ? want : 'dit');
}

export function setImageVariant(v: string): void {
  if (imageKind(v)) localStorage.setItem('lmx.imageVariant', v);
}

export function startImageDownload(v: string): void {
  setImageVariant(v);
  for (const s of imageParts(v)) if (s.status !== 'done' && !running(s)) void window.lmx.download('start', s.model, s.variant);
}

export function imageSize(v: string): number {
  return imageParts(v).reduce((n, s) => n + s.total, 0);
}

export const imageReady = (): boolean => imageDone(chosenImage());

const STAGE: Record<string, string> = { text: 'Reading your prompt', load: 'Loading the image model', denoise: 'Drawing', decode: 'Finishing the picture' };

export function stageText(r: ImageRun): string {
  const base = STAGE[r.stage] ?? 'Starting';
  return r.stage === 'denoise' || r.stage === 'load' ? `${base} · ${Math.round(r.progress * 100)}%` : base;
}

export function overallProgress(r: ImageRun): number {
  const w: Record<string, [number, number]> = { text: [0, 0.1], load: [0.1, 0.2], denoise: [0.2, 0.92], decode: [0.92, 1] };
  const [a, b] = w[r.stage] ?? [0, 0.05];
  return a + (b - a) * Math.max(0, Math.min(1, r.progress));
}

function svgIcon(d: string): SVGElement {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('width', '14');
  s.setAttribute('height', '14');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', '1.8');
  s.setAttribute('class', 'icon');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', d);
  s.append(p);
  return s;
}

export function modelPick(host: HTMLElement, have: { id: string; kind: { name: string; bits: string } }[], now: string, busy: boolean, pick: (v: string) => void, choose: () => void): void {
  const sig = `${have.map((x) => x.id).join()}|${now}|${busy}`;
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  host.replaceChildren(...(have.length
    ? [select([...have.map((x) => ({ value: x.id, label: x.kind.name, sub: x.kind.bits })), { value: '+', label: 'More models' }], now, (v) => {
        if (v !== '+') return pick(v);
        host.dataset.sig = '';
        choose();
      }, { up: true, disabled: busy, width: 220, cls: 'chip' })]
    : []));
}

export function noModel(kind: 'image' | 'video', choose: () => void): HTMLElement {
  return h('div', { class: 'iv-none' }, h('p', { class: 'sub' }, `You need ${kind === 'image' ? 'an image' : 'a video'} model for this.`), h('button', { class: 'btn btn-primary', type: 'button', onclick: choose }, `Choose ${kind === 'image' ? 'an image' : 'a video'} model`));
}

export function createImageView(deps: ImageDeps) {
  let size = localStorage.getItem('lmx.imageSize') ?? 'square';
  const input = h('textarea', { class: 'composer-input iv-input', rows: 2, spellcheck: 'true', placeholder: 'Describe the picture: subject, style, light, colors' }) as HTMLTextAreaElement;
  const sizeRow = h('div', { class: 'iv-sizes' });
  const goBtn = h('button', { class: 'btn btn-primary iv-go', type: 'button' }) as HTMLButtonElement;
  const pickEl = h('div', { class: 'iv-pick' });
  const stage = h('div', { class: 'iv-stage' });
  const errEl = h('div', { class: 'iv-error hidden', role: 'alert' });
  const composer = h('div', { class: 'iv-composer' }, input, h('div', { class: 'iv-row' }, sizeRow, h('span', { class: 'iv-spacer' }), pickEl, deps.mic(input), goBtn));
  const el = h('main', { class: 'image-view hidden' }, stage, errEl, composer);
  let tick: number | undefined;
  type Follow = 'change' | 'tweak' | 'fresh';
  const saved = localStorage.getItem('lmx.imageFollow');
  let followMode: Follow = saved === 'tweak' || saved === 'fresh' ? saved : 'change';
  let shownThread: string | null = null;

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      go();
    }
  });

  function go() {
    if (deps.running()) {
      deps.stop();
      return;
    }
    const text = input.value.trim();
    if (!text) {
      input.focus();
      return;
    }
    const thread = deps.thread();
    const last = thread[thread.length - 1];
    if (last) deps.generate(text, last.width, last.height, followMode);
    else {
      const s = SIZES.find((x) => x.id === size) ?? SIZES[0];
      deps.generate(text, s.w, s.h, 'new');
    }
    input.value = '';
  }
  goBtn.addEventListener('click', go);

  function renderControls() {
    const run = deps.running();
    const inThread = deps.thread().length > 0;
    if (inThread) {
      const opt = (m: Follow, label: string, tip: string, ic: string) =>
        h('button', { class: `iv-size ${followMode === m ? 'on' : ''}`, type: 'button', title: tip, disabled: !!run, onclick: () => { followMode = m; localStorage.setItem('lmx.imageFollow', m); renderControls(); } }, icon(ic, 14), h('span', null, label));
      sizeRow.replaceChildren(
        opt('change', 'Change it', 'Redraws the picture with your change, keeping the same start so it stays close', 'edit'),
        opt('tweak', 'Small tweak', 'Keeps the picture almost exactly and only adjusts details. Faster, but it cannot change the style', 'settings'),
        opt('fresh', 'New take', 'Draws the updated description again from a new random start', 'retry'),
      );
    } else {
      sizeRow.replaceChildren(
        ...SIZES.map((s) =>
          h('button', { class: `iv-size ${s.id === size ? 'on' : ''}`, type: 'button', title: `${s.w}×${s.h}`, disabled: !!run, onclick: () => { size = s.id; localStorage.setItem('lmx.imageSize', s.id); renderControls(); } }, svgIcon(s.ic), h('span', null, s.label)),
        ),
      );
    }
    input.placeholder = inThread ? 'Describe a change, like “make the background cartoon style too”' : 'Describe the picture: subject, style, light, colors';
    goBtn.replaceChildren(...(run ? [icon('stop', 18)] : inThread ? [icon('send', 14), h('span', null, followMode === 'fresh' ? 'Draw again' : 'Change it')] : [icon('image', 14), h('span', null, 'Make image')]));
    goBtn.className = run ? 'send-btn busy' : 'btn btn-primary iv-go';
    if (run) {
      goBtn.dataset.tip = 'Stop';
      goBtn.setAttribute('aria-label', 'Stop');
    } else {
      delete goBtn.dataset.tip;
      goBtn.removeAttribute('aria-label');
    }
    goBtn.disabled = !run && !imageReady();
    modelPick(pickEl, imageVariants().filter(imageDone).map((v) => ({ id: v, kind: imageKind(v)! })), chosenImage(), !!run, (v) => { setImageVariant(v); render(); }, deps.choose);
  }

  function downloadCard(): HTMLElement {
    const card = h('div', { class: 'card dl-card iv-dl' });
    let sig = '';
    watch(card, () => {
      const v = chosenImage();
      const parts = imageParts(v);
      const missing = parts.filter((p) => p.status !== 'done');
      if (parts.length && !missing.length) {
        render();
        return;
      }
      const total = parts.reduce((s, p) => s + p.total, 0);
      const done = parts.reduce((s, p) => s + Math.min(p.done, p.total), 0);
      const speed = parts.reduce((s, p) => s + (p.status === 'downloading' ? p.speed : 0), 0);
      const live = parts.some(running);
      const err = parts.find((p) => p.status === 'error' && p.error)?.error ?? null;
      const full = !live && parts.some((p) => p.status === 'error' && p.room);
      const started = done > 0;
      const frac = total ? done / total : 0;
      const gbs = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
      const left = speed > 0 ? Math.max(0, (total - done) / speed) : 0;
      const mins = left >= 60 ? `about ${Math.ceil(left / 60)} min left` : left > 0 ? 'less than a minute left' : '';
      const next = `${v}|${live}|${err}|${started}|${Math.round(frac * 400)}|${Math.round(speed / 1e5)}`;
      if (next === sig) return;
      sig = next;
      const pause = () => {
        for (const p of parts) if (p.status === 'downloading' || p.status === 'checking') void window.lmx.download('pause', p.model, p.variant);
      };
      card.replaceChildren();
      append(card, [
        h('div', { class: 'iv-dl-ic' }, icon('image', 22)),
        h('div', { class: 'dl-title' }, live ? 'Downloading the image model' : started && !err ? 'Download paused' : 'Download the image model to start'),
        h('div', { class: 'dl-sub' }, `${imageName()}, ${imageKind(v)?.bits ?? ''}, ${gbs(total)}. Saved on this ${PC}.`),
        (started && !full) || live ? h('div', { class: 'iv-dl-bar' }, h('div', { class: 'iv-dl-fill', style: { width: `${(frac * 100).toFixed(1)}%` } })) : null,
        started || live ? h('div', { class: 'iv-dl-meta' }, [`${gbs(done)} of ${gbs(total)}`, live && speed > 0 ? `${(speed / 1e6).toFixed(1)} MB/s` : '', live ? mins : ''].filter(Boolean).join(' · ')) : null,
        err ? h('div', { class: 'iv-dl-err' }, err) : null,
        live
          ? h('button', { class: 'btn btn-ghost iv-dl-btn', type: 'button', onclick: pause }, icon('pause', 15), 'Pause')
          : h('button', { class: 'btn btn-primary iv-dl-btn', type: 'button', onclick: () => startImageDownload(v) }, icon(err ? 'retry' : 'download', 15), err ? 'Try again' : started ? 'Resume download' : `Download · ${gbs(total)}`),
      ]);
    });
    return card;
  }

  function said(text: string): HTMLElement {
    return h('div', { class: 'msg user' }, h('div', { class: 'user-col' }, h('div', { class: 'bubble' }, text)));
  }

  function picture(item: ImageItem): HTMLElement {
    const img = h('img', { class: 'iv-img', alt: item.prompt }) as HTMLImageElement;
    const frame = h('div', { class: 'iv-frame', style: { 'aspect-ratio': `${item.width} / ${item.height}` }, title: 'Open full size' }, img);
    let result: HTMLElement | null = null;
    const gone = () => result?.remove();
    img.addEventListener('error', gone);
    void deps.mediaUrl(item.path).then((u) => (u ? (img.src = u) : gone()));
    frame.addEventListener('click', () => deps.open(item.path));
    return (result = h('div', { class: 'iv-result' },
      frame,
      h('div', { class: 'iv-meta' },
        h('div', { class: 'iv-sub' }, [item.edit ? 'Changed from the picture above' : '', `${item.width}×${item.height}`].filter(Boolean).join(' · ')),
        h('div', { class: 'iv-acts' },
          h('button', { class: 'copy-btn', type: 'button', onclick: () => deps.copy(item.path) }, icon('copy', 14), h('span', null, 'Copy')),
          h('button', { class: 'copy-btn', type: 'button', onclick: () => deps.showItem(item.path) }, icon('folder', 14), h('span', null, 'Show in folder')),
          h('button', { class: 'copy-btn', type: 'button', title: 'Draw this description again with a new random start', disabled: !!deps.running(), onclick: () => deps.again(item) }, icon('retry', 14), h('span', null, 'Another take')),
        ),
      ),
    ));
  }

  const RING = 2 * Math.PI * 34;
  let wait: { id: string; root: HTMLElement; arc: SVGCircleElement; pct: HTMLElement; stage: HTMLElement; time: HTMLElement; edge: HTMLElement } | null = null;

  const clock = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`);

  function waitCard(r: ImageRun): HTMLElement {
    if (!wait || wait.id !== r.id) {
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      svg.setAttribute('viewBox', '0 0 80 80');
      svg.setAttribute('class', 'iv-ring');
      const track = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      const arc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
      for (const c of [track, arc]) {
        c.setAttribute('cx', '40');
        c.setAttribute('cy', '40');
        c.setAttribute('r', '34');
      }
      track.setAttribute('class', 'iv-ring-track');
      arc.setAttribute('class', 'iv-ring-arc');
      arc.setAttribute('stroke-dasharray', `0 ${RING}`);
      svg.append(track, arc);
      const pct = h('div', { class: 'iv-ring-pct' }, '0%');
      const st = h('div', { class: 'iv-wait-stage' });
      const time = h('div', { class: 'iv-wait-time' });
      const edge = h('div', { class: 'iv-edge-fill' });
      const root = h('div', { class: 'iv-progress' },
        h('div', { class: 'iv-frame iv-wait', style: { 'aspect-ratio': `${r.width} / ${r.height}` } },
          h('div', { class: 'iv-glow' }),
          h('div', { class: 'iv-grain' }),
          h('div', { class: 'iv-wait-mid' }, h('div', { class: 'iv-ring-wrap' }, svg, pct), st, time),
          h('div', { class: 'iv-edge' }, edge),
        ),
        h('div', { class: 'iv-meta' },
          h('div', { class: 'iv-sub' }, [r.edit ? 'Changing the picture above' : '', `${r.width}×${r.height}`].filter(Boolean).join(' · ')),
        ),
      );
      wait = { id: r.id, root, arc, pct, stage: st, time, edge };
    }
    const p = overallProgress(r);
    const secs = (Date.now() - r.started) / 1000;
    const left = p > 0.22 ? (secs * (1 - p)) / p : null;
    wait.arc.setAttribute('stroke-dasharray', `${(Math.max(0.01, p) * RING).toFixed(1)} ${RING.toFixed(1)}`);
    wait.pct.textContent = `${Math.round(p * 100)}%`;
    wait.stage.textContent = STAGE[r.stage] ?? 'Starting';
    wait.time.textContent = left !== null ? `${clock(secs)} so far · about ${clock(Math.max(1, left))} left` : `${clock(secs)} so far`;
    wait.edge.style.setProperty('width', `${(p * 100).toFixed(1)}%`);
    return wait.root;
  }

  function render() {
    renderControls();
    window.clearTimeout(tick);
    if (!imageReady()) {
      wait = null;
      stage.dataset.key = '';
      stage.classList.remove('thread');
      stage.replaceChildren(h('div', { class: 'iv-empty' }, logo(48), h('h1', { class: 'greet' }, 'What should we draw?'), imageParts(chosenImage()).some((p) => p.variant === chosenImage() && (p.done > 0 || running(p))) ? downloadCard() : noModel('image', deps.choose)));
      return;
    }
    const run = deps.running();
    const tid = deps.threadId();
    const thread = deps.thread();
    const live = run && (run.thread === tid || (!tid && !thread.length)) ? run : null;
    if (!thread.length && !live) {
      wait = null;
      stage.dataset.key = '';
      stage.classList.remove('thread');
      stage.replaceChildren(
        h('div', { class: 'iv-empty' },
          logo(48),
          h('h1', { class: 'greet' }, 'What should we draw?'),
          h('p', { class: 'sub' }, deps.chatBusy() ? 'The chat is busy. Images start when it is free.' : run ? 'Another picture is being made. You can describe the next one.' : `${imageName()} running privately on your ${PC}`),
        ),
      );
      return;
    }
    const key = `${tid}|${thread.map((x) => x.id).join(',')}|${live?.id ?? ''}|${run ? 1 : 0}`;
    if (stage.dataset.key !== key) {
      const list = h('div', { class: 'iv-thread' });
      for (const it of thread) list.append(said(it.ask ?? it.prompt), picture(it));
      if (live) list.append(said(live.ask), waitCard(live));
      else wait = null;
      stage.classList.add('thread');
      stage.replaceChildren(list);
      stage.dataset.key = key;
      if (shownThread !== tid || live) requestAnimationFrame(() => (stage.scrollTop = stage.scrollHeight));
      shownThread = tid;
    } else if (live) waitCard(live);
    if (live) tick = window.setTimeout(render, 1000);
  }

  return {
    el,
    render,
    focus: () => input.focus(),
    setError: (t: string | null) => {
      errEl.textContent = t ?? '';
      errEl.classList.toggle('hidden', !t);
    },
    setPrompt: (t: string) => {
      input.value = t;
    },
  };
}
