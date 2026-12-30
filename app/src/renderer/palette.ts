import { h, icon } from './dom.js';

export interface PaletteItem {
  group: string;
  title: string;
  sub?: string;
  icon: string;
  hint?: string;
  run(): void;
}

function mark(text: string, q: string): (Node | string)[] {
  if (!q) return [text];
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return [text];
  return [text.slice(0, i), h('mark', null, text.slice(i, i + q.length)), text.slice(i + q.length)];
}

export function openPalette(items: (q: string) => PaletteItem[], placeholder = 'Search chats, bots and cycles'): void {
  if (document.querySelector('.pal-back')) return;
  const input = h('input', { class: 'pal-input', type: 'text', placeholder, spellcheck: 'false' }) as HTMLInputElement;
  const list = h('div', { class: 'pal-list', role: 'listbox' });
  const back = h('div', { class: 'pal-back' }, h('div', { class: 'pal', role: 'dialog', 'aria-label': 'Search' },
    h('div', { class: 'pal-head' }, icon('search', 17), input, h('kbd', { class: 'pal-kbd' }, 'Esc')),
    list,
  ));
  let sel = 0;
  let shown: PaletteItem[] = [];
  const close = () => {
    back.classList.add('leaving');
    window.setTimeout(() => back.remove(), 140);
    document.removeEventListener('keydown', onKey, true);
  };
  const render = () => {
    const q = input.value.trim();
    shown = items(q);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    if (!shown.length) {
      list.replaceChildren(h('div', { class: 'pal-empty' }, q ? `Nothing matches “${q}”` : 'Nothing here yet'));
      return;
    }
    const out: HTMLElement[] = [];
    let group = '';
    shown.forEach((it, i) => {
      if (it.group !== group) {
        group = it.group;
        out.push(h('div', { class: 'pal-group' }, group));
      }
      const row = h('button', { class: `pal-item ${i === sel ? 'on' : ''}`, type: 'button', role: 'option', 'aria-selected': String(i === sel), onclick: () => { close(); it.run(); } },
        h('span', { class: 'pal-ic' }, icon(it.icon, 16)),
        h('span', { class: 'pal-text' }, h('span', { class: 'pal-title' }, ...mark(it.title, q)), it.sub ? h('span', { class: 'pal-sub' }, ...mark(it.sub, q)) : null),
        it.hint ? h('span', { class: 'pal-hint' }, it.hint) : null,
      );
      row.addEventListener('mousemove', () => {
        if (sel === i) return;
        sel = i;
        list.querySelectorAll('.pal-item').forEach((el, k) => el.classList.toggle('on', k === sel));
      });
      out.push(row);
    });
    list.replaceChildren(...out);
    list.querySelector('.pal-item.on')?.scrollIntoView({ block: 'nearest' });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!shown.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
      render();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = shown[sel];
      if (it) {
        close();
        it.run();
      }
    }
  };
  input.addEventListener('input', () => {
    sel = 0;
    render();
  });
  back.addEventListener('mousedown', (e) => {
    if (e.target === back) close();
  });
  document.addEventListener('keydown', onKey, true);
  document.body.append(back);
  render();
  input.focus();
}
