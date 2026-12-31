import { h, icon } from './dom.js';
import { t } from './i18n.js';

export type NoteKind = 'info' | 'ok' | 'warn' | 'error';

let stack: HTMLElement | null = null;

function host(): HTMLElement {
  if (!stack || !stack.isConnected) {
    stack = h('div', { class: 'notes', role: 'status', 'aria-live': 'polite' });
    document.body.append(stack);
  }
  return stack;
}

export function setNotesRight(px: number): void {
  host().style.setProperty('right', `${Math.round(px)}px`);
}

export function notify(text: string, opts: { kind?: NoteKind; ms?: number; action?: { label: string; onClick: () => void } } = {}): void {
  text = t(text);
  const kind = opts.kind ?? (/^(could not|failed|error|⚠)/i.test(text) ? 'error' : 'info');
  const el = h('div', { class: `note ${kind}` });
  let timer: number | undefined;
  const close = () => {
    window.clearTimeout(timer);
    el.classList.add('leaving');
    window.setTimeout(() => el.remove(), 180);
  };
  const arm = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(close, opts.ms ?? (kind === 'error' ? 9000 : 5500));
  };
  el.append(
    h('span', { class: 'note-ic' }, icon(kind === 'ok' ? 'check' : kind === 'error' || kind === 'warn' ? 'alert' : 'info', 15)),
    h('span', { class: 'note-text' }, text),
    ...(opts.action ? [h('button', { class: 'note-act', type: 'button', onclick: () => { close(); opts.action!.onClick(); } }, opts.action.label)] : []),
    h('button', { class: 'note-x', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close', 13)),
  );
  el.addEventListener('mouseenter', () => window.clearTimeout(timer));
  el.addEventListener('mouseleave', arm);
  const s = host();
  s.append(el);
  while (s.children.length > 4) s.firstElementChild?.remove();
  arm();
}
