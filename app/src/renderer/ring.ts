import { Bot } from './bots.js';
import { Mood, botAvatar } from './botface.js';
import { h, icon } from './dom.js';
import { Way, track3d } from './figure3d.js';

export interface RingOpts {
  width: number;
  height: number;
  bots: (Bot | null)[];
  mood(i: number): Mood;
  at(): number;
  picked: number;
  pick(i: number): void;
  move(from: number, to: number): void;
  middle: HTMLElement;
}

const NS = 'http://www.w3.org/2000/svg';
const SEEN = 14;
const STEPS = 720;
const SIDE = 92;
const EDGE = 34;

export function ring(o: RingOpts): HTMLElement {
  const n = o.bots.length;
  const all = n + 1;
  const long = all > SEEN + 1;
  const many = long ? SEEN : all;
  const from = long ? Math.max(0, Math.min(all - many, o.picked - Math.floor(many / 2))) : 0;
  const less = from;
  const more = long ? all - many - from : 0;
  const lead = less ? 1 : 0;
  const slots = Math.max(many + lead + (more ? 1 : 0), 1);
  const [cx, cy] = [o.width / 2, o.height / 2];
  const face = 58;
  const [rx, ry] = [cx - face / 2 - SIDE, cy - face / 2 - EDGE];
  const point = (t: number): [number, number] => [cx + rx * Math.sin(t), cy - ry * Math.cos(t)];
  const run: number[] = [0];
  for (let k = 1; k <= STEPS; k++) {
    const [[x0, y0], [x1, y1]] = [point(((k - 1) / STEPS) * Math.PI * 2), point((k / STEPS) * Math.PI * 2)];
    run.push(run[k - 1] + Math.hypot(x1 - x0, y1 - y0));
  }
  const total = run[STEPS];
  const turnAt = (u: number): number => {
    const want = (((u % 1) + 1) % 1) * total;
    let k = run.findIndex((v) => v >= want);
    if (k < 1) k = 1;
    return ((k - 1 + (want - run[k - 1]) / Math.max(run[k] - run[k - 1], 1e-6)) / STEPS) * Math.PI * 2;
  };
  const spot = (u: number) => point(turnAt(u));
  const slotOf = (i: number) => i - from + lead;
  const gap = (face / 2 + 9) / total;
  const track = (s: number, cls: string): SVGPathElement | null => {
    const [a, b] = [s / slots + gap, (s + 1) / slots - gap];
    if (b - a < 0.004) return null;
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', `M${Array.from({ length: 9 }, (_, k) => spot(a + ((b - a) * k) / 8).map((v) => v.toFixed(1)).join(' ')).join('L')}`);
    p.setAttribute('class', cls);
    return p;
  };
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${o.width} ${o.height}`);
  svg.setAttribute('class', 'rg-track');
  const pipe = track3d(o.width, o.height, rx, ry);
  const el = h('div', { class: 'rg open', style: { width: `${o.width}px`, height: `${o.height}px` } }, pipe?.canvas ?? (svg as unknown as Node));
  const draw = () => {
    const now = o.at();
    if (pipe) {
      const ways: Way[] = [];
      for (let s = 0; n && s < slots; s++) {
        const [a, b] = [s / slots, (s + 1) / slots];
        const i = s + from - lead;
        const way = i >= 0 && i < n - 1 && s < slots - 1;
        ways.push({ from: turnAt(a), to: s === slots - 1 ? Math.PI * 2 : turnAt(b), kind: !way ? 'back' : now === i ? 'flow' : now > i || o.picked === i ? 'on' : 'plain' });
      }
      pipe.draw(ways);
      return;
    }
    const paths: (SVGPathElement | null)[] = [];
    for (let s = 0; s < slots; s++) {
      const i = s + from - lead;
      const way = i >= 0 && i < n - 1 && s < slots - 1;
      paths.push(track(s, way ? `rg-way ${now === i ? 'flow' : now > i ? 'past' : ''} ${o.picked === i ? 'picked' : ''}` : 'rg-way back'));
    }
    svg.replaceChildren(...(n ? paths.filter((p): p is SVGPathElement => !!p) : []));
  };
  draw();
  const put = (e: HTMLElement, [x, y]: [number, number]) => {
    e.style.left = `${x}px`;
    e.style.top = `${y}px`;
  };
  const nearest = (t: number): number => {
    const k = Math.round((((t / (Math.PI * 2)) % 1) + 1) * STEPS) % STEPS;
    return run[k] / total;
  };
  for (let i = from; i < Math.min(from + many, n); i++) {
    const b = o.bots[i];
    const look = b ? (botAvatar(b.look, () => o.mood(i), face) as unknown as Node) : icon('alert', face / 2);
    const here = spot(slotOf(i) / slots);
    const name = b?.name ?? 'Deleted bot';
    const e = h('button', { class: `rg-bot ${b ? '' : 'gone'} ${o.picked === i ? 'picked' : ''}`, type: 'button', title: name, 'aria-label': name }, look);
    put(e, here);
    let start: [number, number] | null = null;
    let turned: number | null = null;
    e.addEventListener('pointerdown', (ev) => {
      start = [ev.clientX, ev.clientY];
      e.setPointerCapture(ev.pointerId);
    });
    e.addEventListener('pointermove', (ev) => {
      if (!start || n < 2 || (turned === null && Math.hypot(ev.clientX - start[0], ev.clientY - start[1]) < 7)) return;
      const box = el.getBoundingClientRect();
      turned = Math.atan2((ev.clientX - box.left - cx) / rx, -(ev.clientY - box.top - cy) / ry);
      e.classList.add('held');
      put(e, point(turned));
    });
    e.addEventListener('pointerup', () => {
      const t = turned;
      start = null;
      turned = null;
      if (t === null) {
        o.pick(i);
        return;
      }
      const s = Math.round(nearest(t) * slots) % slots;
      o.move(i, Math.max(from, Math.min(s + from - lead, from + many - 1, n - 1)));
    });
    const [dx, dy] = [(here[0] - cx) / rx, (here[1] - cy) / ry];
    const size = Math.hypot(dx, dy) || 1;
    const [ux, uy] = [dx / size, dy / size];
    const far = face / 2 + (ux > 0.25 && uy < -0.1 ? 25 : 11);
    el.append(e, h('span', { class: `rg-name ${o.picked === i ? 'picked' : ''}`, style: { left: `${here[0] + far * ux}px`, top: `${here[1] + far * uy}px`, transform: `translate(${(-50 + 50 * ux).toFixed(0)}%, ${(-50 + 50 * uy).toFixed(0)}%)` } }, name));
  }
  const round = (label: Node, title: string, u: number, cls: string, fn: () => void) => {
    const e = h('button', { class: `rg-plus ${cls}`, type: 'button', title, 'aria-label': title, style: { width: `${face - 10}px`, height: `${face - 10}px` }, onclick: fn }, label);
    put(e, spot(u));
    el.append(e);
  };
  if (from + many >= all) round(icon('plus', 19) as unknown as Node, 'Add a bot', slotOf(n) / slots, o.picked === n ? 'picked' : '', () => o.pick(n));
  if (less) round(document.createTextNode(`+${less}`), `${less} before`, 0, 'turn', () => o.pick(Math.max(0, from - Math.ceil(many / 2))));
  if (more) round(document.createTextNode(`+${more}`), `${more} after`, (slots - 1) / slots, 'turn', () => o.pick(Math.min(n, from + many - 1 + Math.ceil(many / 2))));
  if (long) {
    el.addEventListener('wheel', (e) => {
      if ((e.target as HTMLElement).closest('.rg-mid textarea, .rg-picks')) return;
      e.preventDefault();
      o.pick(Math.max(0, Math.min(n, o.picked + Math.sign(e.deltaY))));
    }, { passive: false });
  }
  el.append(h('div', { class: 'rg-mid' }, o.middle));
  const tone = () => document.documentElement.dataset.theme;
  let [last, was] = [o.at(), tone()];
  const t = window.setInterval(() => {
    if (!el.isConnected) {
      window.clearInterval(t);
      return;
    }
    const now = o.at();
    if (now !== last || tone() !== was) {
      [last, was] = [now, tone()];
      draw();
    }
  }, 700);
  return el;
}
