export interface Look {
  color: number;
}

import { beat } from './dom.js';
import { bot3d, cycle3d } from './figure3d.js';

export type Mood = 'idle' | 'plan' | 'soon' | 'work' | 'sleep' | 'done' | 'bad' | 'ask';

export const COLORS: [string, string][] = [['Plain', 'currentColor'], ['Orange', '#ff6a14'], ['Yellow', '#f7b500'], ['Green', '#3fae49'], ['Teal', '#12a89a'], ['Blue', '#2f7df6'], ['Purple', '#7c5cff'], ['Pink', '#f0629d']];
export const PLAIN: Look = { color: 0 };

export function asLook(v: unknown): Look {
  const c = (v as Partial<Look> | null | undefined)?.color;
  return { color: typeof c === 'number' && COLORS[c] ? c : 0 };
}

const NS = 'http://www.w3.org/2000/svg';
function s(tag: string, attrs: Record<string, string | number>, ...kids: SVGElement[]): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'style') e.style.cssText = String(v);
    else e.setAttribute(k, String(v));
  }
  e.append(...kids);
  return e;
}

const LINE = { fill: 'none', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
const ORANGE = 'var(--accent, #ff6a14)';

function shape(body: string, eyes: string): SVGElement[] {
  return [
    s('circle', { class: 'bf-ring', cx: 12, cy: 13.4, r: 10.9, stroke: ORANGE, ...LINE, 'stroke-width': 1.7, 'stroke-dasharray': '24 44.5' }),
    s('g', { class: 'bf-all' },
      s('path', { class: 'bf-tip', d: 'M12 5.8V3.4', stroke: body, ...LINE }),
      s('circle', { cx: 12, cy: 13.4, r: 8.5, fill: body }),
      s('path', { class: 'bf-eyes', d: 'M9.4 12.2v2.4M14.6 12.2v2.4', stroke: eyes, ...LINE, 'stroke-width': 2 }),
      s('circle', { class: 'bf-wave', cx: 12, cy: 2.8, r: 1.9, stroke: ORANGE, fill: 'none', 'stroke-width': 1 }),
      s('circle', { class: 'bf-dot', cx: 12, cy: 2.8, r: 1.9, fill: ORANGE })),
    s('path', { class: 'bf-z', d: 'M18.2 2.6h3.2l-3.2 3.8h3.2', stroke: 'var(--muted)', ...LINE, 'stroke-width': 1.4 }),
  ];
}

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');

function act(eyes: Element): void {
  const r = Math.random();
  if (r < 0.2) {
    const to = `translateX(${Math.random() < 0.5 ? -1.1 : 1.1}px)`;
    eyes.animate([{ transform: 'none' }, { transform: to, offset: 0.2 }, { transform: to, offset: 0.8 }, { transform: 'none' }], { duration: 1700, easing: 'ease-in-out' });
    return;
  }
  const shut = 'scaleY(0.08)';
  eyes.animate([{ transform: 'none' }, { transform: shut, offset: 0.4 }, { transform: shut, offset: 0.55 }, { transform: 'none' }], { duration: 480, easing: 'ease-in-out', iterations: r < 0.38 ? 2 : 1 });
}

export const asleep = (m: Mood): boolean => m !== 'work' && m !== 'ask' && m !== 'idle';

function alive(el: SVGElement, mood: () => Mood): void {
  const eyes = el.querySelector('.bf-eyes');
  if (!eyes || calm.matches) return;
  const next = (ms: number) => window.setTimeout(() => {
    if (!el.isConnected) return;
    if (!document.hidden && !asleep(mood()) && mood() !== 'work') act(eyes);
    next(2600 + Math.random() * 4200);
  }, ms);
  next(500 + Math.random() * 2800);
}

function follow<T>(el: SVGElement, read: () => T, paint: (v: T) => void): void {
  let at = read();
  paint(at);
  beat(el, () => {
    const next = read();
    if (next === at) return;
    at = next;
    paint(at);
  });
}

export type Drawn = SVGElement | HTMLCanvasElement;

export function botAvatar(look: Look, mood: Mood | (() => Mood), px: number, cls = ''): Drawn {
  const deep = bot3d(look, mood, px, cls);
  if (deep) return deep;
  const l = asLook(look);
  const now = () => (typeof mood === 'function' ? mood() : mood);
  const el = s('svg', { viewBox: '2 2.2 20 20', width: px, height: px, 'aria-hidden': 'true' }, ...shape(COLORS[l.color][1], l.color ? '#fff' : 'var(--bg)'));
  const paint = (m: Mood) => el.setAttribute('class', `bf ${m} ${asleep(m) ? 'rest' : ''} ${cls}`.replace(/\s+/g, ' ').trim());
  if (typeof mood === 'function') follow(el, now, paint);
  else paint(mood);
  if (!cls.includes('still')) alive(el, now);
  return el;
}

export function botMark(size: number): SVGElement {
  return s('svg', { viewBox: '2 2.2 20 20', width: size, height: size, class: 'bot-mark', role: 'img', 'aria-label': 'MaxxBot' }, ...shape('#ee6a1f', '#141413'));
}

const TURN = Math.PI * 2;

export function cycleMark(size: number, looks: Look[] = [], mood: Mood | (() => Mood) = 'idle'): Drawn {
  const deep = size < 26 ? null : cycle3d(looks, mood, size);
  if (deep) return deep;
  const [cx, cy, r, head] = [12, 12.9, 7.7, 3.7];
  const spot = (a: number) => [cx + r * Math.cos(a), cy + r * Math.sin(a)];
  const at = (i: number) => (i / 3) * TURN - TURN / 4;
  const gap = 0.7;
  const kids: SVGElement[] = [];
  for (let i = 0; i < 3; i++) {
    const [[x0, y0], [x1, y1]] = [spot(at(i) + gap), spot(at(i + 1) - gap)];
    kids.push(s('path', { class: 'cy-way', d: `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 0 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`, stroke: 'currentColor', ...LINE, 'stroke-width': 1.7 }));
  }
  for (let i = 0; i < 3; i++) {
    const [x, y] = spot(at(i));
    const l = looks.length ? asLook(looks[i % looks.length]) : PLAIN;
    const [body, eyes] = [COLORS[l.color][1], l.color ? '#fff' : 'var(--bg)'];
    kids.push(s('g', { class: 'cy-bot', style: `animation-delay:${i * 0.22}s` },
      s('path', { d: `M${x.toFixed(2)} ${(y - head).toFixed(2)}v-1.2`, stroke: body, ...LINE, 'stroke-width': 1.3 }),
      s('circle', { cx: x.toFixed(2), cy: y.toFixed(2), r: head, fill: body }),
      s('path', { class: 'cy-eyes', d: `M${(x - 1.2).toFixed(2)} ${(y - 0.6).toFixed(2)}v1.2M${(x + 1.2).toFixed(2)} ${(y - 0.6).toFixed(2)}v1.2`, stroke: eyes, ...LINE, 'stroke-width': 1.1 })));
  }
  kids.push(s('path', { class: 'bf-z', d: 'M18.6 1.4h3l-3 3.6h3', stroke: 'var(--muted)', ...LINE, 'stroke-width': 1.4 }));
  const el = s('svg', { viewBox: '0 0 24 24', width: size, height: size, 'aria-hidden': 'true' }, ...kids);
  const paint = (m: Mood) => el.setAttribute('class', `cy ${m} ${asleep(m) ? 'rest' : ''}`.trim());
  if (typeof mood === 'function') follow(el, mood, paint);
  else paint(mood);
  return el;
}
