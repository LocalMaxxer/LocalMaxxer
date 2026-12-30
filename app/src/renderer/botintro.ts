import { botMark } from './botface.js';
import { h } from './dom.js';

const EASE = 'cubic-bezier(0.22, 0.8, 0.24, 1)';

export async function playBotIntro(swap: () => void, full: boolean): Promise<void> {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    swap();
    return;
  }
  const tab = document.querySelector('.side-tab.bots')?.getBoundingClientRect();
  const from = tab && tab.width ? [tab.left + tab.width / 2, tab.top + tab.height / 2] : [120, 90];
  const far = Math.ceil(Math.hypot(window.innerWidth, window.innerHeight)) + 40;
  const ring = (r: number, [x, y]: number[]) => `circle(${r}px at ${x}px ${y}px)`;
  const mark = h('div', { class: 'bi-mark' }, botMark(118) as unknown as Node);
  const word = h('div', { class: 'bi-word' }, 'Maxx', h('b', null, 'Bot'));
  const clip = h('div', { class: 'bi-clip' }, word);
  const flash = h('div', { class: 'bi-layer flash' });
  const cover = h('div', { class: 'bi-layer cover' }, h('div', { class: 'bi-in' }, mark, clip));
  const root = h('div', { class: 'bi' }, flash, cover);
  document.body.append(root);

  let skipped = false;
  let wake: () => void = () => undefined;
  const wait = (ms: number) => new Promise<void>((ok) => {
    if (skipped) return ok();
    const t = window.setTimeout(ok, ms);
    wake = () => {
      window.clearTimeout(t);
      ok();
    };
  });
  const skip = () => {
    skipped = true;
    wake();
  };
  root.addEventListener('mousedown', skip);
  window.addEventListener('keydown', skip, { once: true });

  const grow = [{ clipPath: ring(0, from) }, { clipPath: ring(far, from) }];
  flash.animate(grow, { duration: 460, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
  cover.animate(grow, { duration: 480, delay: 90, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
  mark.animate([{ transform: 'scale(0)', opacity: 0 }, { transform: 'scale(1.12)', opacity: 1, offset: 0.65 }, { transform: 'scale(1)', opacity: 1 }], { duration: 420, delay: 330, easing: EASE, fill: 'both' });
  mark.querySelectorAll('.bf-eyes').forEach((eye) => eye.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.12)' }, { transform: 'scaleY(1)' }], { duration: 190, delay: full ? 1120 : 720, easing: 'ease-in-out' }));
  if (full) {
    const w = word.offsetWidth;
    clip.animate([{ width: '0px' }, { width: `${w + 24}px` }], { duration: 460, delay: 620, easing: EASE, fill: 'both' });
    word.animate([{ transform: `translateX(-${w}px)` }, { transform: 'none' }], { duration: 460, delay: 620, easing: EASE, fill: 'both' });
  } else clip.remove();

  await wait(full ? 1500 : 880);
  swap();
  await wait(30);
  flash.remove();
  const end = cover.animate([{ clipPath: ring(far, from) }, { clipPath: ring(0, from) }], { duration: skipped ? 180 : 420, easing: 'cubic-bezier(0.6, 0, 0.3, 1)', fill: 'both' });
  await end.finished.catch(() => undefined);
  window.removeEventListener('keydown', skip);
  root.remove();
}
