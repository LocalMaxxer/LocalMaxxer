import { h, icon } from './dom.js';

export interface AskBtn {
  label: string;
  main?: boolean;
  go(): void;
}

export function askBox(title: string, text: string, buttons: AskBtn[]): void {
  const close = () => {
    back.remove();
    document.removeEventListener('keydown', key, true);
  };
  const key = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  const back = h('div', { class: 'modal-back', onmousedown: (e: Event) => { if (e.target === back) close(); } }, h('div', { class: 'modal ask-box', role: 'dialog', 'aria-label': title },
    h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: close }, icon('close', 15)),
    h('h3', null, title),
    h('p', null, text),
    h('div', { class: 'ask-row' }, ...buttons.map((b) => h('button', { class: `btn btn-sm ${b.main ? 'btn-primary' : 'btn-ghost'}`, type: 'button', onclick: () => { close(); b.go(); } }, b.label))),
  ));
  document.addEventListener('keydown', key, true);
  document.body.append(back);
  back.querySelector<HTMLButtonElement>('.btn-primary')?.focus();
}
