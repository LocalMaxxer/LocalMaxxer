import { h } from './dom.js';

const ART = {
  video: [
    '###############',
    '#             #',
    '#    oo       #',
    '#    oooo     #',
    '#    oooooo   #',
    '#    oooo     #',
    '#    oo       #',
    '#             #',
    '###############',
    '               ',
    'oooooo#########',
  ],
  image: [
    '###############',
    '#             #',
    '#  oo         #',
    '#  oo    #    #',
    '#       ###   #',
    '#   #  #####  #',
    '#  ########## #',
    '# #############',
    '###############',
  ],
  job: [
    '    #######    ',
    '  ##       ##  ',
    ' #     o     # ',
    '#      o      #',
    '#      o      #',
    '#      oooo   #',
    '#             #',
    '#             #',
    ' #           # ',
    '  ##       ##  ',
    '    #######    ',
  ],
  chat: [
    '###############',
    '#             #',
    '#  ooooooo    #',
    '#             #',
    '#  #########  #',
    '#             #',
    '###############',
    '   ###         ',
    '   ##          ',
    '   #           ',
  ],
  search: [
    '   #####       ',
    '  #     #      ',
    ' #  oo   #     ',
    ' # o     #     ',
    ' #       #     ',
    '  #     #      ',
    '   #######     ',
    '         ##    ',
    '          ##   ',
    '           ##  ',
  ],
  skill: [
    '####### #######',
    '#     ###     #',
    '# ooo  #  ### #',
    '#      #      #',
    '# ooo  #  ### #',
    '#      #      #',
    '# ooo  #  ### #',
    '#      #      #',
    '####### #######',
    '      ###      ',
  ],
};

export type EmptyKind = keyof typeof ART;

const NS = 'http://www.w3.org/2000/svg';
const STEP = 5;
const seen = new Set<string>();

export function pixelArt(kind: EmptyKind): SVGElement {
  const rows = ART[kind];
  const [w, hgt] = [rows[0].length * STEP, rows.length * STEP];
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${hgt}`);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(hgt));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `px-art ${seen.has(kind) ? '' : 'fresh'}`);
  seen.add(kind);
  rows.forEach((row, y) => Array.from(row).forEach((c, x) => {
    if (c === ' ') return;
    const r = document.createElementNS(NS, 'rect');
    r.setAttribute('x', String(x * STEP));
    r.setAttribute('y', String(y * STEP));
    r.setAttribute('width', String(STEP - 1));
    r.setAttribute('height', String(STEP - 1));
    r.setAttribute('class', c === 'o' ? 'hot' : 'dim');
    r.style.animationDelay = `${(x + y) * 18 + (c === 'o' ? 160 : 0)}ms`;
    svg.append(r);
  }));
  return svg;
}

const DIGITS: Record<string, string[]> = {
  0: ['###', '# #', '# #', '# #', '###'],
  1: [' # ', '## ', ' # ', ' # ', '###'],
  2: ['###', '  #', '###', '#  ', '###'],
  3: ['###', '  #', '###', '  #', '###'],
  4: ['# #', '# #', '###', '  #', '  #'],
  5: ['###', '#  ', '###', '  #', '###'],
  6: ['###', '#  ', '###', '# #', '###'],
  7: ['###', '  #', '  #', '  #', '  #'],
  8: ['###', '# #', '###', '# #', '###'],
  9: ['###', '# #', '###', '  #', '###'],
  '.': [' ', ' ', ' ', ' ', '#'],
};

export function pixelCells(text: string): { cells: [number, number][]; width: number } {
  const cells: [number, number][] = [];
  let left = 0;
  for (const c of text) {
    const rows = DIGITS[c];
    if (!rows) continue;
    rows.forEach((row, y) => Array.from(row).forEach((p, x) => { if (p === '#') cells.push([left + x, y]); }));
    left += rows[0].length + 1;
  }
  return { cells, width: Math.max(1, left - 1) };
}

export function pixelText(text: string, step = 5): SVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'px-art px-num fresh');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', text);
  let left = 0;
  for (const c of text) {
    const rows = DIGITS[c];
    if (!rows) continue;
    rows.forEach((row, y) => Array.from(row).forEach((p, x) => {
      if (p !== '#') return;
      const r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', String((left + x) * step));
      r.setAttribute('y', String(y * step));
      r.setAttribute('width', String(step - 1));
      r.setAttribute('height', String(step - 1));
      r.setAttribute('class', 'hot');
      r.style.animationDelay = `${(left + x) * 22 + y * 14}ms`;
      svg.append(r);
    }));
    left += rows[0].length + 1;
  }
  const w = Math.max(1, (left - 1) * step);
  svg.setAttribute('viewBox', `0 0 ${w} ${5 * step}`);
  svg.setAttribute('width', String(w));
  svg.setAttribute('height', String(5 * step));
  return svg;
}

export function emptyCard(kind: EmptyKind, title: string, sub?: string): HTMLElement {
  return h('div', { class: 'blank' },
    h('div', { class: 'blank-art' }, pixelArt(kind) as unknown as Node),
    h('div', { class: 'blank-title' }, title),
    sub ? h('div', { class: 'blank-sub' }, sub) : null);
}
