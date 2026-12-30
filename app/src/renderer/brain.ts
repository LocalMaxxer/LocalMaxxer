import { h } from './dom.js';

const NS = 'http://www.w3.org/2000/svg';

const BIG = [
  '........#######.........',
  '.....#############......',
  '...######.#########.....',
  '..#######.####.######...',
  '.####.####.###.#######..',
  '.#####.###.##.########..',
  '#######.######.##.#####.',
  '########.####.###.######',
  '###.#####.###.####.#####',
  '####.####.########.#####',
  '#####.##.#####.###.####.',
  '.##########.###.#######.',
  '..####..#####.########..',
  '.........#####.######...',
  '..........#########.....',
  '............####........',
  '............###.........',
  '............##..........',
];

const SMALL = [
  '...#####...',
  '.#########.',
  '####.######',
  '#####.#####',
  '###.####.##',
  '.#####.####',
  '...#######.',
  '.....###...',
  '.....##....',
];

const spots = (map: string[]): [number, number][] => map.flatMap((row, y) => [...row].flatMap((c, x) => (c === '#' ? [[x, y] as [number, number]] : [])));

function groupsOf(all: [number, number][], centers: [number, number][], reach: number): Set<number> {
  const on = new Set<number>();
  all.forEach(([x, y], i) => {
    if (centers.some(([cx, cy]) => Math.hypot(x - cx, y - cy) <= reach)) on.add(i);
  });
  return on;
}

const WAYS: [number, number][][] = [
  [[4, 5], [17, 8]],
  [[9, 2], [13, 13]],
  [[19, 5], [7, 10]],
  [[14, 4], [2, 9]],
  [[11, 8], [20, 10]],
];

export function brain(kind: 'dense' | 'moe', size: number, live = false): SVGSVGElement {
  const map = size > 40 ? BIG : SMALL;
  const all = spots(map);
  const w = map[0].length;
  const r = size > 40 ? 0.34 : 0.4;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${map.length}`);
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(Math.round((size * map.length) / w)));
  svg.setAttribute('class', `brain ${kind}`);
  svg.setAttribute('aria-hidden', 'true');
  const few = size > 40 ? groupsOf(all, WAYS[0], 1.45) : groupsOf(all, [[2, 3], [8, 5]], 0.9);
  const dots = all.map(([x, y], i) => {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', String(x + 0.5));
    c.setAttribute('cy', String(y + 0.5));
    c.setAttribute('r', String(r));
    if (kind === 'dense' || few.has(i)) c.setAttribute('class', 'on');
    svg.append(c);
    return c;
  });
  if (live && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    let turn = 0;
    const timer = window.setInterval(() => {
      if (!svg.isConnected) {
        if (turn > 0) window.clearInterval(timer);
        return;
      }
      turn += 1;
      if (kind === 'moe') {
        const on = groupsOf(all, WAYS[turn % WAYS.length], 1.45);
        dots.forEach((d, i) => d.setAttribute('class', on.has(i) ? 'on' : ''));
      } else {
        dots.forEach((d, i) => d.setAttribute('class', (all[i][0] + all[i][1] + turn * 3) % 9 === 0 ? 'on soft' : 'on'));
      }
    }, 1100);
  }
  return svg;
}

export function kindTag(moe: boolean | null | undefined): HTMLElement | null {
  if (moe === null || moe === undefined) return null;
  return h('span', { class: `kind ${moe ? 'moe' : 'dense'}`, title: moe ? 'Mixture of experts: only a few parts work on each word' : 'Dense: the whole model works on each word' }, brain(moe ? 'moe' : 'dense', 17) as unknown as Node, moe ? 'MoE' : 'Dense');
}

export function kindsCard(open: boolean, toggle: (open: boolean) => void): HTMLElement {
  const side = (kind: 'dense' | 'moe', title: string, pill: string, lines: string[]) =>
    h('div', { class: `kd-side ${kind}` },
      h('div', { class: 'kd-art' }, brain(kind, 148, true) as unknown as Node),
      h('div', { class: 'kd-head2' }, h('span', { class: 'kd-title' }, title), h('span', { class: 'kd-line' }, pill)),
      ...lines.map((l) => h('div', { class: 'kd-line' }, l)),
    );
  const body = h('div', { class: 'kd-body' },
    side('dense', 'Dense', 'Example: Qwen 3.8', ['The whole brain lights up', 'Must fit on GPU to be fast']),
    side('moe', 'Mixture of experts', 'Example: Qwen 4', ['Small part of the brain lights up', 'Fast without fitting on GPU']),
  );
  const btn = h('button', { class: 'kd-head', type: 'button', 'aria-expanded': String(open) }, h('span', null, 'Two kinds of models'), h('span', { class: 'kd-word' }, open ? 'Hide' : 'Show'));
  const card = h('div', { class: `card kd ${open ? '' : 'shut'}` }, btn, body);
  btn.addEventListener('click', () => {
    const on = card.classList.toggle('shut') === false;
    btn.setAttribute('aria-expanded', String(on));
    btn.querySelector('.kd-word')!.textContent = on ? 'Hide' : 'Show';
    toggle(on);
  });
  return card;
}
