import { Look, botAvatar } from './botface.js';
import { logo } from './dom.js';
import { logo3d } from './figure3d.js';
import { t } from './i18n.js';

interface AlertData {
  id: string;
  name: string;
  label: string;
  look: Look;
  text: string;
  theme: string;
  trial?: boolean;
  ask?: boolean;
}

interface AlertBridge {
  data(): Promise<AlertData | null>;
  on(cb: (a: AlertData) => void): void;
  close(): void;
  open(): void;
}

const bridge = (window as unknown as { alertx: AlertBridge }).alertx;

const make = <K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text = ''): HTMLElementTagNameMap[K] => {
  const e = document.createElement(tag);
  e.className = cls;
  if (text) e.textContent = text;
  return e;
};

function inline(host: HTMLElement, text: string): HTMLElement {
  const parts = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((\S+?)\)|(https?:\/\/\S+[\w/])/g;
  let from = 0;
  for (let m = parts.exec(text); m; m = parts.exec(text)) {
    host.append(text.slice(from, m.index));
    if (m[1]) host.append(make('code', '', m[1]));
    else if (m[2]) host.append(make('b', '', m[2]));
    else host.append(make('span', 'link', m[3] ?? m[5]));
    from = m.index + m[0].length;
  }
  host.append(text.slice(from));
  return host;
}

function lines(text: string): HTMLElement {
  const box = make('div', 'al-text');
  let list: HTMLElement | null = null;
  let code: HTMLElement | null = null;
  let para: HTMLElement | null = null;
  for (const raw of text.split('\n')) {
    if (/^\s*```/.test(raw)) {
      code = code ? null : make('pre', '');
      if (code) box.append(code);
      list = para = null;
      continue;
    }
    if (code) {
      code.append(`${raw}\n`);
      continue;
    }
    const line = raw.trim();
    if (!line || /^([-*_])\1{2,}$/.test(line)) {
      list = para = null;
      continue;
    }
    const title = /^#{1,6}\s+(.*)$/.exec(line);
    const point = /^(?:([-*•])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (title) {
      box.append(inline(make('h4', ''), title[1].replace(/\*\*/g, '')));
      list = para = null;
    } else if (point) {
      const kind = point[1] ? 'ul' : 'ol';
      if ((list as HTMLElement | null)?.localName !== kind) {
        list = make(kind, '');
        if (point[2]) list.setAttribute('start', point[2]);
        box.append(list);
      }
      list!.append(inline(make('li', ''), point[3]));
      para = null;
    } else {
      list = null;
      if (para) para.append(document.createElement('br'));
      else {
        para = make('p', '');
        box.append(para);
      }
      inline(para, line);
    }
  }
  return box;
}

const EASE = 'cubic-bezier(0.22, 0.8, 0.24, 1)';
const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
let leaving = false;

const disc = (r: number): string => `circle(${r}px at 50% 46%)`;
const far = (): number => Math.ceil(Math.hypot(window.innerWidth, window.innerHeight)) + 40;

function leave(then: () => void): void {
  if (leaving) return;
  leaving = true;
  const cover = document.querySelector('.al-cover');
  document.querySelector('.al-flash')?.remove();
  if (!cover || calm) {
    then();
    return;
  }
  void cover.animate([{ clipPath: disc(far()) }, { clipPath: disc(0) }], { duration: 380, easing: 'cubic-bezier(0.6, 0, 0.3, 1)', fill: 'both' }).finished.then(then, then);
}

function keyRow(): HTMLElement {
  const box = make('div', 'al-keys');
  const key = (cls: string, label: string, name: string, fn: () => void) => {
    const b = make('button', `al-key ${cls}`);
    b.append(make('span', '', label), make('kbd', '', name));
    b.addEventListener('click', fn);
    return b;
  };
  box.append(key('', t('Exit'), 'Esc', () => leave(bridge.close)), key('main', t('Chat'), 'Enter', () => leave(bridge.open)));
  return box;
}

function draw(a: AlertData | null): void {
  if (!a) return;
  document.documentElement.dataset.theme = a.theme === 'light' ? 'light' : 'dark';
  leaving = false;
  const born = performance.now();
  const mood = () => {
    const t = performance.now() - born;
    return a.ask ? 'ask' : t > 1100 && t < 2200 ? 'done' : 'idle';
  };
  const tall = window.innerHeight;
  const text = lines(a.text);
  const many = (text.textContent ?? '').length + text.children.length * 24;
  const long = many >= 620;
  text.classList.add(many < 90 ? 'huge' : many < 240 ? 'large' : long ? 'small' : 'mid');
  text.tabIndex = 0;
  const bot = make('div', 'al-bot');
  bot.append(botAvatar(a.look, mood, Math.round(Math.min(190, Math.max(80, tall * (long ? 0.085 : 0.15)))), 'lively'));
  const who = make('div', 'al-who');
  who.append(make('b', '', a.name), ...(a.label ? [make('span', '', a.label)] : []));
  const brand = make('div', 'al-brand');
  brand.append(logo3d(76) ?? logo(64));
  const middle = make('div', 'al-middle');
  const room = make('div', 'al-room');
  const card = make('div', 'al-card');
  const first = text.firstElementChild;
  const bold = first?.localName === 'p' && first.firstElementChild?.localName === 'b' && first.firstElementChild.textContent === first.textContent;
  if (first && text.children.length > 1 && (first.localName === 'h4' || bold) && (first.textContent ?? '').length < 60) {
    card.classList.add('named');
    card.append(make('div', 'al-title', first.textContent ?? ''));
    first.remove();
  }
  text.querySelectorAll('ol').forEach((o) => { o.style.counterReset = `n ${o.start - 1}`; });
  card.append(text);
  room.append(card);
  middle.append(bot, who, room);
  const cover = make('div', 'al-cover');
  const row = keyRow();
  cover.append(brand, middle, row);
  const flash = make('div', 'al-flash');
  document.body.replaceChildren(flash, cover);
  text.focus({ preventScroll: true });
  if (calm) return;
  const grow = [{ clipPath: disc(0) }, { clipPath: disc(far()) }];
  flash.animate(grow, { duration: 460, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
  cover.animate(grow, { duration: 480, delay: 90, easing: 'cubic-bezier(0.5, 0, 0.3, 1)', fill: 'both' });
  const high = -Math.round(tall * 0.62);
  bot.animate([
    { transform: `translateY(${high}px) scale(0.92, 1.1)`, easing: 'cubic-bezier(0.55, 0, 0.9, 0.5)' },
    { transform: 'translateY(0) scale(0.95, 1.06)', offset: 0.5, easing: 'ease-out' },
    { transform: 'translateY(8px) scale(1.16, 0.8)', offset: 0.58, easing: 'ease-out' },
    { transform: 'translateY(-38px) scale(0.96, 1.05)', offset: 0.76, easing: 'ease-in' },
    { transform: 'translateY(2px) scale(1.06, 0.94)', offset: 0.92, easing: 'ease-out' },
    { transform: 'none' },
  ], { duration: 900, delay: 330, fill: 'both' });
  const rise = (el: Element, delay: number) => el.animate([{ opacity: 0, transform: 'translateY(26px)' }, { opacity: 1, transform: 'none' }], { duration: 520, delay, easing: EASE, fill: 'both' });
  rise(who, 760);
  rise(row, 1080);
  card.animate([{ opacity: 0, transform: 'translateY(40px) scale(0.96)' }, { opacity: 1, transform: 'none' }], { duration: 560, delay: 800, easing: EASE, fill: 'both' });
  Array.from(text.children).forEach((el, i) => rise(el, 980 + Math.min(i, 9) * 80));
  brand.animate([{ opacity: 0, transform: 'scale(0.4)' }, { opacity: 1, transform: 'none' }], { duration: 480, delay: 700, easing: 'cubic-bezier(0.2, 1.3, 0.4, 1)', fill: 'both' });
}

window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' && e.key !== 'Enter') return;
  e.preventDefault();
  document.querySelector(e.key === 'Enter' ? '.al-key.main' : '.al-key')?.classList.add('down');
  window.setTimeout(() => leave(e.key === 'Enter' ? bridge.open : bridge.close), calm ? 0 : 110);
});
bridge.on(draw);
void bridge.data().then(draw);
