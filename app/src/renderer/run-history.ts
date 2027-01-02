import { h } from './dom.js';
import { HistoryOwner, RUN_LABELS, elapsed, filterHistory } from './run-history-data.js';

export function showRunHistory(owners: () => HistoryOwner[]): void {
  if (document.querySelector('.mb-history')) return;
  const search = h('input', { type: 'search', placeholder: 'Find a name, result or error', 'aria-label': 'Search runs' });
  const status = h('select', { 'aria-label': 'Run status' }, h('option', { value: '' }, 'All statuses'),
    ...Object.entries(RUN_LABELS).map(([value, label]) => h('option', { value }, label)));
  const from = h('input', { type: 'date', 'aria-label': 'From date' });
  const to = h('input', { type: 'date', 'aria-label': 'Through date' });
  const list = h('div', { class: 'mb-history-list' });
  const count = h('p', { role: 'status' });
  let signature = '';
  const draw = () => {
    const results = filterHistory(owners(), search.value, status.value, from.value, to.value);
    const next = JSON.stringify(results);
    if (next === signature) return;
    signature = next;
    count.textContent = `${results.length} runs`;
    list.replaceChildren(...results.map((r) => h('article', { class: 'mb-history-run' },
      h('strong', null, r.name), h('span', null, RUN_LABELS[r.status]),
      h('time', { datetime: new Date(r.started).toISOString() }, new Date(r.started).toLocaleString()),
      h('span', null, `Elapsed: ${elapsed(r)}`),
      r.result ? h('p', null, r.result) : null)));
    if (!results.length) list.append(h('p', null, 'No matching runs.'));
  };
  const lastFocus = document.activeElement;
  const dialog = h('dialog', { class: 'mb-history', 'aria-label': 'Run history' },
    h('header', null, h('h2', null, 'Run history'), h('button', { type: 'button', class: 'btn', onclick: () => dialog.close() }, 'Close')),
    h('p', null, 'Up to 100 runs per bot or cycle, stored with that bot. Elapsed time includes pauses while waiting for an answer.'),
    h('div', { class: 'mb-history-filters' }, search, status, h('label', null, 'From ', from), h('label', null, 'Through ', to)),
    count, list);
  for (const input of [search, status, from, to]) input.addEventListener('input', draw);
  dialog.addEventListener('close', () => {
    window.clearInterval(timer);
    dialog.remove();
    if (lastFocus instanceof HTMLElement && lastFocus.isConnected) lastFocus.focus();
  }, { once: true });
  document.body.append(dialog);
  draw();
  dialog.showModal();
  search.focus();
  const timer = window.setInterval(draw, 2000);
}
