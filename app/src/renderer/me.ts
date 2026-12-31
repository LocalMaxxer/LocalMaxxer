import { h, icon, PC } from './dom.js';
import { getLocale } from './i18n.js';
import { playLaunch } from './launch.js';
import * as store from './store.js';

export const NOBODY = getLocale() === 'zh-CN' ? '用户' : 'User';
const MOST = 32;
const watching = new Set<() => void>();

export const myName = (): string => store.load<string>('name', '').trim() || NOBODY;

export function saveName(v: string): void {
  store.save('name', v.replace(/\s+/g, ' ').trim().slice(0, MOST));
  watching.forEach((f) => f());
}

export function onName(f: () => void): void {
  watching.add(f);
}

export function withName(text: string): string {
  return getLocale() === 'zh-CN' ? `${myName()}，${text}` : `${myName()}, ${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

export function meFace(size: number): HTMLElement {
  const el = h('span', { class: 'me-face', 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px`, 'font-size': `${Math.round(size * 0.46)}px` } });
  const held = new WeakRef(el);
  const paint = () => {
    const x = held.deref();
    if (x) x.textContent = (Array.from(myName())[0] ?? 'U').toUpperCase();
    else watching.delete(paint);
  };
  paint();
  onName(paint);
  return el;
}

export function nameInput(enter?: () => void): HTMLInputElement {
  const i = h('input', { class: 'me-input', type: 'text', value: myName() === NOBODY ? '' : myName(), placeholder: NOBODY, maxlength: String(MOST), 'aria-label': 'Display name', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  i.addEventListener('input', () => saveName(i.value));
  i.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    if (enter) enter();
    else i.blur();
  });
  return i;
}

export function createMe(open: (page: 'app' | 'models') => void) {
  const label = h('span', { class: 'me-name' });
  const paint = () => { label.textContent = myName(); };
  paint();
  onName(paint);
  const item = (ic: string, title: string, go: () => void) => h('button', { class: 'kind-item', type: 'button', role: 'menuitem', onclick: () => { shut(); go(); } }, icon(ic, 17), h('b', null, title));
  const settings = item('gear', 'Settings', () => open('app'));
  const models = item('brain', 'Models', () => open('models'));
  const menu = h('div', { class: 'kind-menu me-menu hidden', role: 'menu' }, item('gauge', 'Usage limits', playLaunch), h('span', { class: 'me-line' }), settings, models);
  const btn = h('button', { class: 'me-btn', type: 'button', 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-label': 'Settings and models', onclick: () => (menu.classList.contains('hidden') ? drop() : shut()) }, meFace(24), label, icon('chevron', 14));
  const el = h('div', { class: 'me' }, menu, btn);
  const away = (e: Event) => {
    if (!el.contains(e.target as Node)) shut();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    shut();
    btn.focus();
  };
  function shut(): void {
    menu.classList.add('hidden');
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('mousedown', away, true);
    document.removeEventListener('keydown', esc, true);
  }
  function drop(): void {
    menu.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('mousedown', away, true);
    document.addEventListener('keydown', esc, true);
  }
  return {
    el,
    mark(page: 'app' | 'models' | null) {
      settings.classList.toggle('on', page === 'app');
      models.classList.toggle('on', page === 'models');
    },
  };
}

export function nameRow(): HTMLElement {
  const el = h('div', { class: 'set-row me-row' });
  let editing = false;
  const show = (on: boolean) => {
    editing = on;
    const before = store.load<string>('name', '');
    const input = on ? nameInput(() => show(false)) : null;
    input?.addEventListener('blur', () => { if (editing) show(false); });
    input?.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      saveName(before);
      show(false);
    });
    const label = on ? 'Done' : 'Edit';
    el.replaceChildren(
      meFace(40),
      input ?? h('b', { class: 'me-shown' }, myName()),
      h('span', { class: 'me-acts' },
        h('button', { class: 'icon-btn', type: 'button', 'data-tip': label, 'aria-label': label, onclick: () => show(!editing) }, icon(on ? 'check' : 'edit', 17)),
        h('span', { class: 'me-info', role: 'img', 'data-tip': nameNote, 'aria-label': nameNote }, icon('info', 17)),
      ),
    );
    input?.focus();
    input?.select();
  };
  show(false);
  return el;
}

export const nameNote = `It stays on this ${PC}. LocalMaxxer only uses it to greet you.`;
