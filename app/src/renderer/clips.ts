import { append, h, icon, PC } from './dom.js';
import { running as busy, variantsOf, watch } from './downloads.js';
import { modelPick, noModel } from './images.js';

export const CLIP_MODEL = 'minimax-h3';
const MOVIES = 'movies';
export const CLIP_HOMES = [CLIP_MODEL, MOVIES];

export interface ClipItem {
  id: string;
  path: string;
  name: string;
  prompt: string;
  width: number;
  height: number;
  seconds: number;
  fps: number;
  duration: number;
  seed: number;
  thumb?: string;
  bytes?: number;
  ms?: number;
  audio?: boolean;
  codec?: string;
  created: number;
  pinned?: number;
}

export interface ClipRun {
  id: string;
  prompt: string;
  width: number;
  height: number;
  seconds: number;
  stage: string;
  progress: number;
  started: number;
  jobId?: string;
}

export type VideoEngine = 'h3' | 'qwen';

export function engineSeg(on: VideoEngine, pick: (e: VideoEngine) => void): HTMLElement {
  const b = (id: VideoEngine, ic: string, label: string, tip: string) => h('button', { class: on === id ? 'on' : '', type: 'button', title: tip, 'aria-pressed': String(on === id), onclick: () => { if (on !== id) pick(id); } }, icon(ic, 14), label);
  return h('div', { class: 'seg cv-engine' }, b('qwen', 'motion', 'Animation (Code)', 'A chat model writes an animation'), b('h3', 'film', 'Real video', 'A video model films it, with sound'));
}

export interface ClipDeps {
  current(): ClipItem | null;
  running(): ClipRun | null;
  mediaUrl(p: string): Promise<string | null>;
  generate(prompt: string, width: number, height: number, seconds: number, sound: boolean): void;
  stop(): void;
  showItem(p: string): void;
  open(p: string): void;
  chatBusy(): boolean;
  choose(): void;
  setEngine(e: VideoEngine): void;
}

export const CLIP_SHAPES: { id: string; label: string; w: number; h: number; ic: string }[] = [
  { id: 'wide', label: 'Wide', w: 832, h: 480, ic: 'M3 7h18v10H3z' },
  { id: 'tall', label: 'Tall', w: 480, h: 832, ic: 'M7 3h10v18H7z' },
  { id: 'square', label: 'Square', w: 640, h: 640, ic: 'M5 5h14v14H5z' },
  { id: 'quick', label: 'Quick', w: 640, h: 352, ic: 'M7 7h10v10H7z' },
];

export const CLIP_LENGTHS = [3, 5, 8];

const SIDES: Record<string, string[]> = { [CLIP_MODEL]: ['te', 'tok', 'vae'], [MOVIES]: ['te', 'vae'] };
const OURS: Record<string, ClipKind> = { dit: { name: 'MiniMax H3 Turbo', bits: '4-bit', maker: 'MiniMaxAI' }, 'wan-turbo': { name: 'Wan 2.2 5B Turbo', bits: '4-bit', maker: 'Wan-AI' } };
const own = () => CLIP_HOMES.flatMap((m) => variantsOf(m)).filter((s) => s.info && !SIDES[s.model].includes(s.variant));

export interface ClipKind {
  name: string;
  bits: string;
  maker: string;
}

export function clipKind(v: string): ClipKind | null {
  if (OURS[v]) return OURS[v];
  const s = own().find((x) => x.variant === v);
  const bits = /Q(\d)/i.exec(s?.label ?? '')?.[1];
  return s?.info ? { name: s.info.name, bits: bits ? `${bits}-bit` : s.label, maker: s.info.maker } : null;
}

export const clipHome = (v: string): string => (v === 'wan-turbo' || variantsOf(MOVIES).some((s) => s.info && s.variant === v) ? MOVIES : CLIP_MODEL);
export const clipVariants = (): string[] => [...Object.keys(OURS), ...own().map((s) => s.variant)];
export const clipParts = (v = chosenClip()) => variantsOf(clipHome(v)).filter((s) => SIDES[clipHome(v)].includes(s.variant) || s.variant === v);
export const clipSound = (v = chosenClip()): boolean => clipHome(v) === CLIP_MODEL;

export function clipDone(v: string): boolean {
  const p = clipParts(v);
  return p.length === SIDES[clipHome(v)].length + 1 && p.every((s) => s.status === 'done');
}

export function chosenClip(): string {
  const want = localStorage.getItem('lmx.clipVariant');
  if (want && clipKind(want) && clipDone(want)) return want;
  const begun = clipVariants().filter((v) => clipParts(v).some((p) => p.variant === v && (p.done > 0 || busy(p))));
  return clipVariants().find((v) => clipDone(v)) ?? (want && begun.includes(want) ? want : begun[0]) ?? (want && clipKind(want) ? want : 'dit');
}

export function setClipVariant(v: string): void {
  if (clipKind(v)) localStorage.setItem('lmx.clipVariant', v);
}

export const clipReady = (): boolean => clipDone(chosenClip());
export const clipSize = (v = chosenClip()): number => clipParts(v).reduce((n, s) => n + s.total, 0);
export const clipName = (): string => clipKind(chosenClip())?.name ?? 'MiniMax H3 Turbo';

export function startClipDownload(v = chosenClip()): void {
  setClipVariant(v);
  for (const s of clipParts(v)) if (s.status !== 'done' && !busy(s)) void window.lmx.download('start', s.model, s.variant);
}

const STAGE: Record<string, string> = { text: 'Reading your prompt', load: 'Loading the video model', denoise: 'Making the frames', decode: 'Turning it into pixels', encode: 'Saving the MP4' };

export function clipStage(r: ClipRun): string {
  const base = STAGE[r.stage] ?? 'Starting';
  return r.stage === 'denoise' || r.stage === 'load' || r.stage === 'decode' ? `${base} · ${Math.round(r.progress * 100)}%` : base;
}

export function clipProgress(r: ClipRun): number {
  const w: Record<string, [number, number]> = { text: [0, 0.08], load: [0.08, 0.14], denoise: [0.14, 0.8], decode: [0.8, 0.97], encode: [0.97, 1] };
  const [a, b] = w[r.stage] ?? [0, 0.03];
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

export function createClipView(deps: ClipDeps) {
  let shape = localStorage.getItem('lmx.clipShape') ?? 'wide';
  let seconds = Number(localStorage.getItem('lmx.clipSeconds')) || 5;
  let sound = localStorage.getItem('lmx.clipSound') !== 'off';
  const input = h('textarea', { class: 'composer-input iv-input', rows: 2, spellcheck: 'true', placeholder: 'Describe the video: who, what happens, where, the sound' }) as HTMLTextAreaElement;
  const shapeRow = h('div', { class: 'iv-sizes' });
  const lenRow = h('div', { class: 'iv-sizes cv-lens' });
  const goBtn = h('button', { class: 'btn btn-primary iv-go', type: 'button' }) as HTMLButtonElement;
  const pickEl = h('div', { class: 'iv-pick' });
  const stage = h('div', { class: 'iv-stage' });
  const errEl = h('div', { class: 'iv-error hidden', role: 'alert' });
  const composer = h('div', { class: 'iv-composer' }, input, h('div', { class: 'iv-row' }, shapeRow, lenRow, h('span', { class: 'iv-spacer' }), pickEl, goBtn));
  const el = h('main', { class: 'image-view clip-view hidden' }, stage, errEl, composer);
  let tick: number | undefined;

  const autosize = () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(180, input.scrollHeight)}px`;
  };
  input.addEventListener('input', autosize);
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
    const s = CLIP_SHAPES.find((x) => x.id === shape) ?? CLIP_SHAPES[0];
    deps.generate(text, s.w, s.h, seconds, sound && clipSound());
  }
  goBtn.addEventListener('click', go);

  function renderControls() {
    const run = deps.running();
    shapeRow.replaceChildren(
      ...CLIP_SHAPES.map((s) =>
        h('button', { class: `iv-size ${s.id === shape ? 'on' : ''}`, type: 'button', title: `${s.w}×${s.h}`, disabled: !!run, onclick: () => { shape = s.id; localStorage.setItem('lmx.clipShape', s.id); renderControls(); } }, svgIcon(s.ic), h('span', null, s.label)),
      ),
    );
    lenRow.replaceChildren(
      ...CLIP_LENGTHS.map((n) =>
        h('button', { class: `iv-size ${n === seconds ? 'on' : ''}`, type: 'button', title: `${n} seconds`, disabled: !!run, onclick: () => { seconds = n; localStorage.setItem('lmx.clipSeconds', String(n)); renderControls(); } }, h('span', null, `${n} s`)),
      ),
      h('button', { class: `iv-size ${sound ? 'on' : ''}`, type: 'button', 'aria-pressed': String(sound), disabled: !!run, onclick: () => { sound = !sound; localStorage.setItem('lmx.clipSound', sound ? 'on' : 'off'); renderControls(); } }, icon(sound ? 'sound' : 'mute', 14), h('span', null, sound ? 'Sound' : 'Muted')),
    );
    goBtn.replaceChildren(...(run ? [icon('stop', 14), h('span', null, 'Stop')] : [icon('film', 14), h('span', null, 'Make video')]));
    goBtn.classList.toggle('btn-primary', !run);
    goBtn.classList.toggle('btn-ghost', !!run);
    goBtn.disabled = !run && !clipReady();
    modelPick(pickEl, clipVariants().filter(clipDone).map((v) => ({ id: v, kind: clipKind(v)! })), chosenClip(), !!run, (v) => { setClipVariant(v); render(); }, deps.choose);
  }

  function downloadCard(): HTMLElement {
    const card = h('div', { class: 'card dl-card iv-dl' });
    let sig = '';
    watch(card, () => {
      const parts = clipParts();
      const missing = parts.filter((p) => p.status !== 'done');
      if (parts.length && !missing.length) {
        render();
        return;
      }
      const total = parts.reduce((s, p) => s + p.total, 0);
      const done = parts.reduce((s, p) => s + Math.min(p.done, p.total), 0);
      const speed = parts.reduce((s, p) => s + (p.status === 'downloading' ? p.speed : 0), 0);
      const live = parts.some((p) => p.status === 'downloading' || p.status === 'checking' || p.status === 'verifying');
      const err = parts.find((p) => p.status === 'error' && p.error)?.error ?? null;
      const started = done > 0;
      const frac = total ? done / total : 0;
      const gbs = (n: number) => `${(n / 1e9).toFixed(1)} GB`;
      const left = speed > 0 ? Math.max(0, (total - done) / speed) : 0;
      const mins = left >= 60 ? `about ${Math.ceil(left / 60)} min left` : left > 0 ? 'less than a minute left' : '';
      const next = `${live}|${err}|${started}|${Math.round(frac * 400)}|${Math.round(speed / 1e5)}|${total}`;
      if (next === sig) return;
      sig = next;
      const pause = () => {
        for (const p of parts) if (p.status === 'downloading' || p.status === 'checking') void window.lmx.download('pause', p.model, p.variant);
      };
      card.replaceChildren();
      append(card, [
        h('div', { class: 'iv-dl-ic' }, icon('film', 22)),
        h('div', { class: 'dl-title' }, live ? 'Downloading the video model' : started && !err ? 'Download paused' : 'Download the video model to start'),
        h('div', { class: 'dl-sub' }, `${clipName()}, ${gbs(total)}. Saved on this ${PC}.`),
        started || live ? h('div', { class: 'iv-dl-bar' }, h('div', { class: 'iv-dl-fill', style: { width: `${(frac * 100).toFixed(1)}%` } })) : null,
        started || live ? h('div', { class: 'iv-dl-meta' }, [`${gbs(done)} of ${gbs(total)}`, live && speed > 0 ? `${(speed / 1e6).toFixed(1)} MB/s` : '', live ? mins : ''].filter(Boolean).join(' · ')) : null,
        err ? h('div', { class: 'iv-dl-err' }, err) : null,
        live
          ? h('button', { class: 'btn btn-ghost iv-dl-btn', type: 'button', onclick: pause }, icon('pause', 15), 'Pause')
          : h('button', { class: 'btn btn-primary iv-dl-btn', type: 'button', onclick: () => startClipDownload() }, icon(err ? 'retry' : 'download', 15), err ? 'Try again' : started ? 'Resume download' : `Download · ${gbs(total)}`),
      ]);
    });
    return card;
  }

  function player(item: ClipItem): HTMLElement {
    const vid = h('video', { class: 'iv-img cv-video', controls: true, playsinline: true, loop: true, preload: 'auto' }) as HTMLVideoElement;
    void deps.mediaUrl(item.path).then((u) => {
      if (u) {
        vid.src = u;
        void vid.play().catch(() => {});
      }
    });
    const frame = h('div', { class: 'iv-frame', style: { 'aspect-ratio': `${item.width} / ${item.height}` } }, vid);
    return h('div', { class: 'iv-result' },
      frame,
      h('div', { class: 'iv-meta' },
        h('div', { class: 'iv-prompt', title: item.prompt }, item.prompt),
        h('div', { class: 'iv-sub' }, [`${item.width}×${item.height}`, `${item.duration.toFixed(1)} s`, item.audio ? 'with sound' : '', item.ms ? `made in ${Math.round(item.ms / 60000) >= 1 ? `${Math.round(item.ms / 60000)} min` : `${Math.round(item.ms / 1000)} s`}` : ''].filter(Boolean).join(' · ')),
        h('div', { class: 'iv-acts' },
          h('button', { class: 'copy-btn', type: 'button', onclick: () => deps.open(item.path) }, icon('play', 14), h('span', null, 'Open in player')),
          h('button', { class: 'copy-btn', type: 'button', onclick: () => deps.showItem(item.path) }, icon('folder', 14), h('span', null, 'Show in folder')),
          h('button', { class: 'copy-btn', type: 'button', onclick: () => { input.value = item.prompt; autosize(); input.focus(); } }, icon('edit', 14), h('span', null, 'Edit prompt')),
          h('button', { class: 'copy-btn', type: 'button', disabled: !!deps.running(), onclick: () => deps.generate(item.prompt, item.width, item.height, item.seconds || 5, sound && clipSound()) }, icon('retry', 14), h('span', null, 'Another one')),
        ),
      ),
    );
  }

  const RING = 2 * Math.PI * 34;
  let wait: { id: string; root: HTMLElement; arc: SVGCircleElement; pct: HTMLElement; stage: HTMLElement; time: HTMLElement; edge: HTMLElement } | null = null;
  const clock = (s: number) => (s >= 60 ? `${Math.floor(s / 60)} min ${String(Math.round(s % 60)).padStart(2, '0')} s` : `${Math.round(s)} s`);

  function waitCard(r: ClipRun): HTMLElement {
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
          h('div', { class: 'iv-prompt', title: r.prompt }, r.prompt),
          h('div', { class: 'iv-sub' }, `${r.width}×${r.height} · ${r.seconds} s`),
        ),
      );
      wait = { id: r.id, root, arc, pct, stage: st, time, edge };
    }
    const p = clipProgress(r);
    const secs = (Date.now() - r.started) / 1000;
    const left = p > 0.2 ? (secs * (1 - p)) / p : null;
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
    if (!clipReady()) {
      wait = null;
      stage.replaceChildren(h('div', { class: 'iv-empty' }, h('h1', { class: 'greet' }, 'What should we film?'), engineSeg('h3', (e) => deps.setEngine(e)), clipParts().some((p) => p.variant === chosenClip() && (p.done > 0 || busy(p))) ? downloadCard() : noModel('video', deps.choose)));
      return;
    }
    const run = deps.running();
    if (run) {
      const card = waitCard(run);
      if (stage.firstChild !== card) stage.replaceChildren(card);
      tick = window.setTimeout(render, 1000);
      return;
    }
    wait = null;
    const cur = deps.current();
    if (cur) {
      stage.replaceChildren(player(cur));
      return;
    }
    stage.replaceChildren(
      h('div', { class: 'iv-empty' },
        h('h1', { class: 'greet' }, 'What should we film?'),
        h('p', { class: 'sub' }, deps.chatBusy() ? 'The chat is busy. Videos start when it is free.' : `${clipName()} running privately on your ${PC}`),
        engineSeg('h3', (e) => deps.setEngine(e)),
      ),
    );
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
      autosize();
    },
  };
}
