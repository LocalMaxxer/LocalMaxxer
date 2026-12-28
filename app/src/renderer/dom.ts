type Child = Node | string | number | null | undefined | false;
type Attrs = Record<string, unknown> | null;

export const PC = window.lmx.platform === 'darwin' ? 'Mac' : 'PC';
export const KEY = PC === 'Mac' ? '⌘' : 'Ctrl+';

const PHASE: [RegExp, number][] = [[/\bspinner(-sm|-xs)?\b/, 900], [/\b(sp-dot|job-dot)\b/, 1400], [/\bchip-dot\b.*\bloading\b|\bloading\b.*\bchip-dot\b/, 1000]];

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs?: Attrs, ...children: (Child | Child[])[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') {
        el.className = String(v);
        const ph = PHASE.find(([re]) => re.test(el.className));
        if (ph) el.style.setProperty('animation-delay', `-${Math.round(performance.now() % ph[1])}ms`);
      }
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      else if (k === 'style' && typeof v === 'object') {
        for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) el.style.setProperty(sk, String(sv));
      } else el.setAttribute(k, v === true ? '' : String(v));
    }
  }
  append(el, children);
  return el;
}

export function append(el: Node, children: (Child | Child[])[]): void {
  for (const c of children.flat()) {
    if (c === null || c === undefined || c === false) continue;
    el.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
  }
}

export function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

const NS = 'http://www.w3.org/2000/svg';

function svgEl(tag: string, attrs: Record<string, string | number>): SVGElement {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

const ICONS: Record<string, string[]> = {
  cpu: ['M7 7h10v10H7z', 'M9.5 9.5h5v5h-5z', 'M9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3'],
  ram: ['M3 8h18v8H3z', 'M6 11h2M10 11h2M14 11h2', 'M5 16v3M9 16v3M13 16v3M17 16v3'],
  gpu: ['M3 6h15v11H3z', 'M18 9h3M18 14h3', 'M10.5 11.5m-3 0a3 3 0 1 0 6 0a3 3 0 1 0-6 0', 'M6 17v3M14 17v3'],
  bolt: ['M13 3 5 14h6l-1 7 8-11h-6z'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  chat: ['M4 5h16v11H9l-5 4z'],
  agent: ['M12 3v3', 'M5 8h14v10H5z', 'M9 12.5h.01M15 12.5h.01', 'M9.5 15.5h5', 'M3 12v3M21 12v3'],
  plus: ['M12 5v14M5 12h14'],
  send: ['M5 12h13', 'M12 5l7 7-7 7'],
  stop: ['M7 7h10v10H7z'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  info: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M12 11v6', 'M12 7.5h.01'],
  alert: ['M12 3 2 20h20z', 'M12 10v4', 'M12 17h.01'],
  brain: ['M9.2 4.6A2.6 2.6 0 0 0 6.6 7v.3A2.9 2.9 0 0 0 4.4 10a2.9 2.9 0 0 0 .7 1.9A3.1 3.1 0 0 0 6.2 17a2.9 2.9 0 0 0 3 2.6 2.4 2.4 0 0 0 2.8-1.7V6.4a2.3 2.3 0 0 0-2.8-1.8z', 'M14.8 4.6A2.6 2.6 0 0 1 17.4 7v.3a2.9 2.9 0 0 1 2.2 2.7 2.9 2.9 0 0 1-.7 1.9 3.1 3.1 0 0 1-1.1 5.1 2.9 2.9 0 0 1-3 2.6 2.4 2.4 0 0 1-2.8-1.7', 'M8.4 9.6c.9 0 1.7.5 2 1.3', 'M15.6 9.6c-.9 0-1.7.5-2 1.3', 'M8 14.6c.9.3 1.8 0 2.3-.8', 'M16 14.6c-.9.3-1.8 0-2.3-.8'],
  shield: ['M12 3l7 3v5.2c0 4.3-2.9 7.9-7 9.8-4.1-1.9-7-5.5-7-9.8V6z', 'M9 12l2 2 4-4'],
  unlock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 6.8-1.2'],
  clock: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z', 'M12 7v5l3 2'],
  lock: ['M6 11h12v9H6z', 'M8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
  spark: ['M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z', 'M19 16l.7 2 2 .7-2 .7-.7 2-.7-2-2-.7 2-.7z'],
  refresh: ['M20 11a8 8 0 1 0-2.3 5.7', 'M20 5v6h-6'],
  download: ['M12 4v11', 'M7 10l5 5 5-5', 'M5 20h14'],
  arrowRight: ['M5 12h14', 'M13 6l6 6-6 6'],
  chevron: ['M6 9l6 6 6-6'],
  search: ['M11 4a7 7 0 1 0 0 14a7 7 0 1 0 0-14', 'M20 20l-4.3-4.3'],
  sidebar: ['M4 5h16v14H4z', 'M9.5 5v14'],
  wrench: ['M14.7 6.3a4 4 0 0 0-5.4 5.2L4 16.8 7.2 20l5.3-5.3a4 4 0 0 0 5.2-5.4l-2.5 2.5-2.4-.6-.6-2.4z'],
  paperclip: ['M20.5 11.5l-8.2 8.2a5 5 0 0 1-7.1-7.1l8.6-8.6a3.4 3.4 0 0 1 4.8 4.8l-8.6 8.6a1.7 1.7 0 0 1-2.4-2.4l7.9-7.9'],
  gear: ['M19.05 10.11L21.48 10.5L21.48 13.5L19.05 13.89L18.32 15.65L19.77 17.64L17.64 19.77L15.65 18.32L13.89 19.05L13.5 21.48L10.5 21.48L10.11 19.05L8.35 18.32L6.36 19.77L4.23 17.64L5.68 15.65L4.95 13.89L2.52 13.5L2.52 10.5L4.95 10.11L5.68 8.35L4.23 6.36L6.36 4.23L8.35 5.68L10.11 4.95L10.5 2.52L13.5 2.52L13.89 4.95L15.65 5.68L17.64 4.23L19.77 6.36L18.32 8.35z', 'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z'],
  settings: ['M4 7h9', 'M17 7h3', 'M15 5v4', 'M4 17h3', 'M11 17h9', 'M9 15v4'],
  close: ['M6 6l12 12', 'M18 6 6 18'],
  pin: ['M9 4h6l-1 6 3 3v2H7v-2l3-3z', 'M12 15v5'],
  trash: ['M5 7h14', 'M10 7V5h4v2', 'M7 7l1 12h8l1-12'],
  gauge: ['M4 15a8 8 0 1 1 16 0', 'M12 15l4-5', 'M12 15h.01'],
  layers: ['M12 3 3 8l9 5 9-5z', 'M3 13l9 5 9-5'],
  mic: ['M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3z', 'M5 11a7 7 0 0 0 14 0', 'M12 18v3'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
  pause: ['M9 6v12', 'M15 6v12'],
  tall: ['M7 3h10v18H7z'],
  wide: ['M3 7h18v10H3z'],
  square: ['M5 5h14v14H5z'],
  sound: ['M4 9h4l5-4v14l-5-4H4z', 'M16 9a4 4 0 0 1 0 6', 'M18.5 6.5a8 8 0 0 1 0 11'],
  mute: ['M4 9h4l5-4v14l-5-4H4z', 'M16 9l5 6', 'M21 9l-5 6'],
  power: ['M12 3v8', 'M6.3 7.3a8 8 0 1 0 11.4 0'],
  copy: ['M9 9h10v11H9z', 'M5 15V4h10'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13.5 6.5l4 4'],
  retry: ['M4 12a8 8 0 0 1 14-5.3', 'M18 3v4h-4', 'M20 12a8 8 0 0 1-14 5.3', 'M6 21v-4h4'],
  image: ['M4 5h16v14H4z', 'M4 16l5-5 4 4 3-3 4 4', 'M15.5 9h.01'],
  compress: ['M8 3v5H3', 'M16 3v5h5', 'M8 21v-5H3', 'M16 21v-5h5'],
  terminal: ['M4 5h16v14H4z', 'M8 10l3 2-3 2', 'M13 15h3'],
  globe: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M3 12h18', 'M12 3c3 3.5 3 14.5 0 18', 'M12 3c-3 3.5-3 14.5 0 18'],
  file: ['M6 3h8l4 4v14H6z', 'M14 3v4h4'],
  book: ['M12 6.8C9.9 5.3 7 4.7 3.2 4.9v12.9c3.8-.2 6.7.4 8.8 1.9 2.1-1.5 5-2.1 8.8-1.9V4.9c-3.8-.2-6.7.4-8.8 1.9z', 'M12 6.8v12.9', 'M6.3 8.9c1.2.1 2.2.3 3.1.7M6.3 12.2c1.2.1 2.2.3 3.1.7', 'M16.3 8.3l.75 2.05 2.05.75-2.05.75-.75 2.05-.75-2.05-2.05-.75 2.05-.75z'],
  doc: ['M6 3h8l4 4v14H6z', 'M14 3v4h4', 'M9 12h6', 'M9 16h6'],
  memory: ['M5 7h14v10H5z', 'M8 7V4M12 7V4M16 7V4M8 20v-3M12 20v-3M16 20v-3'],
  palette: ['M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-1.2-1-1.6-1-2.6 0-.9.7-1.6 1.6-1.6H17a4 4 0 0 0 4-4C21 6.5 17 3 12 3z', 'M7.5 11.5h.01M10 7.5h.01M14.5 7.5h.01'],
  chats: ['M4 5h12v9H8l-4 3z', 'M16 9h4v9l-3-2h-6v-2'],
  film: ['M4 5h16v14H4z', 'M8 5v14M16 5v14', 'M4 9h4M4 15h4M16 9h4M16 15h4'],
  play: ['M8 5.5v13l10.5-6.5z'],
  stepback: ['M7 6v12', 'M18 6l-8 6 8 6z'],
  stepfwd: ['M17 6v12', 'M6 6l8 6-8 6z'],
  repeat: ['M17 3l3 3-3 3', 'M4 11V9a3 3 0 0 1 3-3h13', 'M7 21l-3-3 3-3', 'M20 13v2a3 3 0 0 1-3 3H4'],
};

export function icon(name: keyof typeof ICONS | string, size = 18): SVGElement {
  const s = svgEl('svg', {
    viewBox: '0 0 24 24',
    width: size,
    height: size,
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 1.8,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    class: 'icon',
    'aria-hidden': 'true',
  });
  for (const d of ICONS[name] ?? []) s.appendChild(svgEl('path', { d }));
  return s;
}

export const LOGO_ORANGE = '#EE6A1F';
const LOGO_L = 'M12.5 17H18.5V41H27.5V47H12.5Z';
const LOGO_M = 'M30.5 47V17H36.5L41 29L45.5 17H51.5V47H46V29.5L43 38H39L36 29.5V47Z';

export function logo(size = 32): SVGElement {
  const s = svgEl('svg', { viewBox: '0 0 64 64', width: size, height: size, class: 'logo', role: 'img', 'aria-label': 'LocalMaxxer' });
  s.appendChild(svgEl('rect', { x: 2, y: 2, width: 60, height: 60, rx: 14, fill: LOGO_ORANGE }));
  s.appendChild(svgEl('path', { d: LOGO_L, fill: '#141413' }));
  s.appendChild(svgEl('path', { d: LOGO_M, fill: '#141413' }));
  return s;
}

export function pcMark(size = 18): SVGElement {
  const s = svgEl('svg', { viewBox: '0 0 24 24', width: size, height: size, class: 'pc-mark', 'aria-hidden': 'true' });
  s.appendChild(svgEl('rect', { x: 2, y: 3.5, width: 20, height: 13.5, rx: 2.6, fill: '#ff6a14' }));
  s.appendChild(svgEl('path', { d: 'M8 21h8M12 17v4', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round' }));
  s.appendChild(svgEl('path', { d: 'M16.05 6.2L12.62 14.3L11.69 10.56L7.95 11.48Z', fill: '#141413', stroke: '#141413', 'stroke-width': 1.1, 'stroke-linejoin': 'round' }));
  return s;
}

export function themeMark(dark: boolean, size = 16): SVGElement {
  const s = svgEl('svg', { viewBox: '0 0 24 24', width: size, height: size, class: 'icon', 'aria-hidden': 'true' });
  s.appendChild(svgEl('circle', { cx: 12, cy: 12, r: 8.6, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8 }));
  s.appendChild(svgEl('path', { d: `M12 3.4a8.6 8.6 0 0 ${dark ? 1 : 0} 0 17.2z`, fill: 'currentColor' }));
  return s;
}

export function fmt(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || !isFinite(n)) return '—';
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

export function fitRow(row: HTMLElement, also?: HTMLElement): () => void {
  const steps = ['fit-1', 'fit-2', 'fit-3', 'fit-4', 'fit-5', 'fit-6'];
  const tight = () =>
    [row, ...row.querySelectorAll<HTMLElement>('.vid-opts')].some((box) => {
      const edge = box.getBoundingClientRect().right + 0.5;
      return Array.from(box.children).some((c) => (c as HTMLElement).offsetParent !== null && c.getBoundingClientRect().right > edge);
    });
  const fit = () => {
    if (!row.offsetParent) return;
    row.classList.remove(...steps);
    for (const s of steps) {
      if (!tight()) break;
      row.classList.add(s);
    }
  };
  const ro = new ResizeObserver(fit);
  ro.observe(row);
  if (also) ro.observe(also);
  return fit;
}
