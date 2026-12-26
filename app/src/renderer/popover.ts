import { h, icon } from './dom.js';

export interface PopItem {
  label: string;
  sub?: string;
  checked?: boolean;
  disabled?: boolean;
  icon?: string;
  onClick?: () => void;
}

export interface PopSection {
  title?: string;
  items: PopItem[];
  note?: string;
}

let closeOpen: (() => void) | null = null;

export function iconPop(opts: { icon: string | SVGElement; tip: string; on?: boolean; off?: boolean; disabled?: boolean; sections: () => PopSection[]; label?: string; width?: number }): HTMLElement {
  const btn = h('button', { class: `ctl-icon ${opts.on ? 'on' : ''} ${opts.off ? 'off' : ''} ${opts.label ? 'with-label' : ''}`, type: 'button', 'data-tip': opts.tip, 'aria-label': opts.tip, 'aria-haspopup': 'menu', 'aria-expanded': 'false', disabled: !!opts.disabled },
    typeof opts.icon === 'string' ? icon(opts.icon, 16) : opts.icon,
    opts.label ? h('span', { class: 'ctl-icon-label' }, opts.label) : null,
  ) as HTMLButtonElement;
  const menu = h('div', { class: 'ipop-menu hidden', role: 'menu' });
  if (opts.width) menu.style.setProperty('width', `${opts.width}px`);
  const wrap = h('div', { class: 'ipop' }, btn, menu);
  const dim = h('div', { class: 'pop-dim' });
  const close = () => {
    dim.remove();
    menu.classList.add('hidden');
    wrap.classList.remove('open');
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', outside, true);
    document.removeEventListener('keydown', esc, true);
    if (closeOpen === close) closeOpen = null;
  };
  const outside = (e: Event) => {
    if (!wrap.contains(e.target as Node)) close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      close();
    }
  };
  const build = () => {
    menu.replaceChildren(
      ...opts.sections().map((s) =>
        h('div', { class: 'ipop-sec' },
          s.title ? h('div', { class: 'ipop-title' }, s.title) : null,
          ...s.items.map((it) =>
            h('button', { class: `ipop-item ${it.checked ? 'checked' : ''}`, type: 'button', role: 'menuitemradio', 'aria-checked': String(!!it.checked), disabled: !!it.disabled, onclick: () => {
              close();
              it.onClick?.();
            } },
              it.icon ? h('span', { class: 'ipop-ic' }, icon(it.icon, 15)) : null,
              h('span', { class: 'ipop-text' }, h('span', { class: 'ipop-label' }, it.label), it.sub ? h('span', { class: 'ipop-sub' }, it.sub) : null),
              h('span', { class: 'ipop-check' }, it.checked ? icon('check', 14) : null),
            ),
          ),
          s.note ? h('div', { class: 'ipop-note' }, s.note) : null,
        ),
      ),
    );
  };
  btn.addEventListener('click', () => {
    if (!menu.classList.contains('hidden')) {
      close();
      return;
    }
    closeOpen?.();
    build();
    menu.classList.remove('hidden');
    document.body.append(dim);
    wrap.classList.add('open');
    btn.setAttribute('aria-expanded', 'true');
    closeOpen = close;
    document.addEventListener('mousedown', outside, true);
    document.addEventListener('keydown', esc, true);
  });
  return wrap;
}
