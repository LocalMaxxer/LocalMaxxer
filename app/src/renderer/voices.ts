import { DlState } from './api.js';
import { fmt, h, icon } from './dom.js';
import { running, downloadLine, notifyDownloads, variantsOf, watch } from './downloads.js';
import { select } from './select.js';

export const VIDEO_VOICES: { id: string; label: string }[] = [
  { id: 'us-male', label: 'US male' },
  { id: 'us-female', label: 'US female' },
  { id: 'uk-male', label: 'UK male' },
  { id: 'uk-female', label: 'UK female' },
];

const state = (): DlState | undefined => variantsOf('kokoro').find((x) => x.variant === 'v1');
const act = (a: 'start' | 'pause' | 'remove') => void window.lmx.download(a, 'kokoro', 'v1');
const busy = running;
const percent = (s: DlState | undefined) => (s && s.total > 0 ? Math.min(100, (100 * s.done) / s.total) : 0);
const megabytes = (s: DlState | undefined) => `${fmt((s?.total ?? 0) / 1e6)} MB`;

export const voiceReady = (): boolean => state()?.status === 'done';

function progress() {
  const fill = h('div', { class: 'mini-fill' });
  const num = h('span', { class: 'v-pct' });
  return {
    bar: h('div', { class: 'mini-bar' }, fill),
    num,
    set: (s: DlState | undefined) => {
      const p = percent(s);
      fill.style.width = `${p.toFixed(1)}%`;
      num.textContent = `${Math.floor(p)}%`;
    },
  };
}

let popped = false;

export function voiceControl(opts: { cls: string; value: () => string; pick: (v: string) => void; disabled: () => boolean }): { el: HTMLElement; sync: () => void } {
  const root = h('div', { class: 'voice-ctl' });
  const p = progress();
  const line = h('div', { class: 'voice-pop-line' });
  const title = h('span', { class: 'voice-pop-title' });
  const action = h('span', { class: 'voice-pop-act' });
  const pop = h('div', { class: 'voice-pop hidden', role: 'dialog', 'aria-label': 'Voice download' }, h('div', { class: 'voice-pop-top' }, title, p.num, action), p.bar, line);
  let shown = '';
  let was = '';
  const onDoc = (e: Event) => {
    if (!root.contains(e.target as Node)) close();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
  };
  const close = () => {
    popped = false;
    pop.classList.add('hidden');
    document.removeEventListener('mousedown', onDoc);
    document.removeEventListener('keydown', onKey);
  };
  const open = () => {
    popped = true;
    pop.classList.remove('hidden');
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
  };
  const small = (label: string, ic: string, fn: () => void) => h('button', { class: 'icon-btn sm2', type: 'button', title: label, 'aria-label': label, onclick: fn }, icon(ic, 14));
  const sync = () => {
    const s = state();
    const status = s?.status ?? 'missing';
    const label = status === 'missing' ? 'Voices' : status === 'error' ? 'Try again' : `Voices ${Math.floor(percent(s))}%`;
    p.set(s);
    title.textContent = status === 'done' ? 'Voices are ready' : status === 'paused' ? 'Download paused' : status === 'error' ? 'Download stopped' : status === 'verifying' ? 'Checking the files' : 'Downloading the voices';
    line.textContent = !s ? '' : status === 'done' ? 'Pick one for your video.' : status === 'missing' ? 'Starting…' : downloadLine(s);
    pop.classList.toggle('bad', status === 'error');
    if (status !== was) {
      action.replaceChildren(...(status === 'paused' || status === 'error' ? [small('Resume', 'play', () => act('start'))] : busy(s) ? [small('Pause', 'pause', () => act('pause'))] : []));
      if (status === 'done' && was && popped) window.setTimeout(close, 1400);
      was = status;
    }
    const key = status === 'done' ? `done|${opts.value()}|${opts.disabled()}` : `${label}|${opts.disabled()}`;
    if (key === shown) return;
    shown = key;
    const ctl = status === 'done'
      ? select([{ value: 'off', label: 'No voice' }, ...VIDEO_VOICES.map((v) => ({ value: v.id, label: v.label }))], opts.value(), opts.pick, { cls: opts.cls, title: 'Voice that reads the video out loud', up: true, disabled: opts.disabled() })
      : h('button', {
          class: `${opts.cls} voice-get ${busy(s) ? 'on' : ''}`,
          type: 'button',
          title: status === 'missing' ? `Download the voices that read your videos out loud (${megabytes(s)})` : 'Show the download',
          disabled: opts.disabled(),
          onclick: () => {
            if (status === 'missing' || status === 'error') {
              act('start');
              if (opts.value() === 'off') opts.pick('us-male');
              open();
            } else if (popped) close();
            else open();
          },
        }, icon('download', 14), h('span', null, label));
    root.replaceChildren(ctl, pop);
  };
  watch(root, sync);
  if (popped && state() && state()!.status !== 'done') open();
  return { el: root, sync };
}

export function voiceSettings(): HTMLElement {
  const sub = h('div', { class: 'set-sub' });
  const acts = h('div', { class: 'row-acts' });
  const row = h('div', { class: 'set-row' }, h('div', { class: 'set-text' }, h('div', { class: 'set-title' }, 'Video voices'), sub), acts);
  const p = progress();
  let shown = '';
  let sure = false;
  watch(row, () => {
    const s = state();
    const status = s?.status ?? 'missing';
    p.set(s);
    sub.textContent = !s || status === 'missing' || status === 'done' ? 'Read your videos out loud. Pick one in the Video tab.' : downloadLine(s);
    const key = `${status}|${sure}`;
    if (key === shown) return;
    shown = key;
    const remove = () => {
      if (sure) {
        sure = false;
        act('remove');
        return;
      }
      sure = true;
      notifyDownloads();
      window.setTimeout(() => {
        sure = false;
        notifyDownloads();
      }, 3000);
    };
    acts.replaceChildren(
      ...(status === 'done'
        ? [h('button', { class: `btn btn-sm ${sure ? 'btn-danger' : 'btn-ghost'}`, type: 'button', onclick: remove }, icon('trash', 14), sure ? 'Click again to delete' : 'Delete')]
        : busy(s)
          ? [p.bar, p.num, h('button', { class: 'icon-btn sm2', type: 'button', title: 'Pause', 'aria-label': 'Pause', onclick: () => act('pause') }, icon('pause', 15))]
          : status === 'paused'
            ? [p.bar, p.num, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => act('start') }, 'Resume')]
            : [h('button', { class: 'btn btn-sm btn-primary', type: 'button', disabled: !s, onclick: () => act('start') }, icon('download', 14), status === 'error' ? 'Try again' : `Download · ${megabytes(s)}`)]),
    );
  });
  return row;
}
