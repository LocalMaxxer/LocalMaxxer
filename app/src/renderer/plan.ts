import { h, icon } from './dom.js';
import { Part } from './parts.js';

export interface PlanState {
  items: string[];
  at: number;
  over?: boolean;
  asking?: boolean;
  turn?: number;
}

export interface PlanView {
  state: PlanState;
  waits: boolean;
  leaves?: number;
}

type Kind = 'done' | 'now' | 'wait' | 'open';

const NS = 'http://www.w3.org/2000/svg';
const ROW = /^[*#\-•\s]*\d{1,2}[.):]\s*/;

export function splitPlan(text: string): { lead: string; items: string[] } {
  const lines = text.split('\n');
  const first = lines.findIndex((l) => ROW.test(l));
  const items = first < 0 ? [] : lines.slice(first).filter((l) => ROW.test(l)).map((l) => l.replace(ROW, '').replace(/\*\*|`/g, '').trim().replace(/[.:,;]+$/, '')).filter((l) => l.length > 2);
  const lead = (first < 0 ? lines : lines.slice(0, first)).join('\n').replace(/\n\s*[*#\-•]*\s*\d{0,2}$/, '').replace(/(^|\n)[^\n.!?]{0,60}:\s*$/, '').trim();
  return { lead, items };
}

export function moved(was: PlanState | undefined, items: string[], at: number, over: boolean, turn: number): PlanState {
  return { items, at, over, turn: was?.turn ?? turn };
}

function mark(kind: Kind): SVGElement {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 18 18');
  s.setAttribute('class', `plan-mark ${kind}`);
  s.setAttribute('aria-hidden', 'true');
  const put = (tag: string, attrs: Record<string, string>) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    s.appendChild(e);
  };
  const line = { fill: 'none', 'stroke-width': '1.7', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  if (kind === 'done') {
    put('circle', { cx: '9', cy: '9', r: '8', class: 'plan-disc' });
    put('path', { d: 'M5.6 9.3l2.3 2.3 4.5-4.9', class: 'plan-tick', pathLength: '1', ...line });
  } else if (kind === 'now') {
    put('circle', { cx: '9', cy: '9', r: '7', class: 'plan-rail', ...line });
    put('path', { d: 'M9 2a7 7 0 0 1 7 7', class: 'plan-arc', ...line });
  } else if (kind === 'wait') {
    put('circle', { cx: '9', cy: '9', r: '7', class: 'plan-ring', ...line });
    put('path', { d: 'M9 5.6v3.8M9 12.3v.1', class: 'plan-ring', ...line });
  } else put('circle', { cx: '9', cy: '9', r: '7', class: 'plan-rail', ...line, 'stroke-width': '1.4', 'stroke-dasharray': '2.4 2.5' });
  return s;
}

let changes = 0;

function dress(el: HTMLElement, v: PlanView, moving: boolean): void {
  const p = v.state;
  const waits = v.waits && !p.asking && !p.over && p.items.length > 0;
  const note = el.querySelector<HTMLElement>('.plan-count')!;
  const text = waits ? 'Waiting for you' : '';
  if (note.textContent !== text) note.textContent = text;
  el.classList.toggle('asking', !!p.asking && !p.items.length);
  if (v.leaves !== undefined && !el.classList.contains('leaves')) {
    el.style.animationDelay = `${v.leaves}ms`;
    el.classList.add('leaves');
  }
  const list = el.querySelector<HTMLElement>('.plan-list')!;
  p.items.forEach((title, i) => {
    let li = list.children[i] as HTMLElement | undefined;
    if (!li) {
      li = h('li', { class: 'plan-item open' }, mark('open') as unknown as Node, h('span', { class: 'plan-text' }));
      li.dataset.kind = 'open';
      if (moving) li.classList.add('fresh');
      list.append(li);
    }
    const kind: Kind = p.over || i < p.at && !p.asking ? 'done' : i !== p.at || p.asking ? 'open' : waits ? 'wait' : 'now';
    if (li.dataset.kind !== kind) {
      const next = mark(kind);
      if (moving && kind === 'done') next.classList.add('pop');
      li.querySelector('.plan-mark')!.replaceWith(next);
      li.classList.remove(li.dataset.kind ?? 'open');
      li.classList.add(kind);
      li.dataset.kind = kind;
    }
    const name = li.querySelector('.plan-text')!;
    if (name.textContent !== title) name.textContent = title;
    if (kind === 'now') li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  });
  while (list.childElementCount > p.items.length) list.lastElementChild!.remove();
}

export function planPart(v: PlanView): Part {
  return {
    key: 'plan',
    sig: String(++changes),
    make: () => {
      const el = h('section', { class: 'plan-card', 'aria-label': 'Plan' },
        h('button', { class: 'plan-head', type: 'button', 'aria-expanded': 'true', onclick: () => {
          const shut = el.classList.toggle('shut');
          el.querySelector('.plan-head')?.setAttribute('aria-expanded', String(!shut));
        } }, h('span', { class: 'plan-title' }, 'Plan'), h('span', { class: 'plan-count' }), h('span', { class: 'think-chev' }, icon('chevron', 13))),
        h('div', { class: 'plan-wait' }), h('div', { class: 'plan-wait short' }),
        h('div', { class: 'plan-body' }, h('ol', { class: 'plan-list' })));
      dress(el, v, false);
      return el;
    },
    patch: (el) => {
      dress(el, v, true);
      return true;
    },
  };
}
