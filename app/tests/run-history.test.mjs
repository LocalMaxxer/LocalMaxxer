import { test } from 'node:test';
import assert from 'node:assert/strict';
import { beginHistory, elapsed, filterHistory, finishHistory, historyOf } from '../ui/js/run-history-data.js';

test('previous results survive later runs and ask continuation updates the same run', () => {
  const owner = { name: 'Invoice bot', lastRun: 1, lastEnd: 9, lastStatus: 'done', last: 'Previous report' };
  beginHistory(owner, 'first', 1000);
  finishHistory(owner, 'ask', 1500, 'Which customer?');
  beginHistory(owner, 'second', 2000);
  finishHistory(owner, 'error', 3000, 'Missing input');
  finishHistory(owner, 'done', 61000, 'Invoice drafted', 'first');
  assert.deepEqual(owner.history.map(r => [r.id, r.status]), [['second', 'error'], ['first', 'done'], ['previous', 'done']]);
  assert.equal(owner.history[2].result, 'Previous report');
  assert.equal(elapsed(owner.history[1]), '1m 0s');
  assert.equal(elapsed(owner.history[0]), '1s');
  assert.equal(owner.history[1].result, 'Invoice drafted');
  assert.deepEqual(filterHistory([owner], 'missing', 'error').map(r => r.id), ['second']);
  assert.deepEqual(filterHistory([owner], 'invoice', 'done').map(r => r.id), ['first', 'previous']);
});

test('legacy stale status is not treated as a finished run, output and history are bounded', () => {
  const owner = { name: 'Bot', lastRun: 100, lastEnd: 99, lastStatus: 'done' };
  assert.deepEqual(historyOf(owner), []);
  for (let i = 0; i < 120; i++) beginHistory(owner, String(i), i + 100);
  finishHistory(owner, 'stopped', 1000, 'x'.repeat(5000));
  assert.equal(owner.history.length, 100);
  assert.equal(owner.history[0].result.length, 4000);
  assert.equal(owner.history[1].status, 'unfinished');
  assert.equal(elapsed(owner.history[1]), '—');
  const copy = JSON.parse(JSON.stringify(owner));
  assert.deepEqual(historyOf(copy), owner.history);
  assert.equal(filterHistory([copy], '', '', '2000-01-01').length, 0);
});

class Element {
  constructor(tag, text = '') { this.tag = tag; this.data = text; this.children = []; this.attrs = {}; this.listeners = {}; this.value = ''; this.className = ''; this.style = { setProperty() {} }; }
  setAttribute(k, v) { this.attrs[k] = v; if (k === 'value') this.value = v; }
  appendChild(n) { this.children.push(n); n.parent = this; }
  append(...ns) { ns.forEach(n => this.appendChild(n)); }
  replaceChildren(...ns) { this.children = []; this.append(...ns); }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
  focus() { document.activeElement = this; }
  showModal() { this.open = true; }
  close() { this.open = false; this.listeners.close(); }
  get isConnected() { return !!this.parent; }
  get textContent() { return this.data + this.children.map(n => n.textContent).join(''); }
  set textContent(v) { this.data = v; this.children = []; }
  find(fn) { if (fn(this)) return this; return this.children.map(n => n.find(fn)).find(Boolean); }
}

test('actual dialog entry renders local history, filters inputs, and closes cleanly', async () => {
  const timers = new Map();
  let id = 0;
  globalThis.window = { lmx: { platform: 'linux' }, setInterval(fn) { timers.set(++id, fn); return id; }, clearInterval(k) { timers.delete(k); } };
  globalThis.HTMLElement = Element;
  const body = new Element('body');
  globalThis.document = { body, createElement: t => new Element(t), createTextNode: t => new Element('#text', t), activeElement: null,
    querySelector: q => body.find(e => q === '.' + e.className) };
  const opener = new Element('button');
  body.append(opener); opener.focus();
  const { showRunHistory } = await import('../ui/js/run-history.js');
  const a = { name: 'Alpha' }, b = { name: 'Beta' };
  const date = new Date(2026, 11, 8, 9).getTime();
  beginHistory(a, 'a', date); finishHistory(a, 'done', date + 2000, '<b>Draft report</b>');
  beginHistory(b, 'b', date + 3000); finishHistory(b, 'error', date + 4000, 'Failed input');
  showRunHistory(() => [a, b]);
  const d = body.find(e => e.tag === 'dialog');
  const search = d.find(e => e.attrs['aria-label'] === 'Search runs');
  const status = d.find(e => e.attrs['aria-label'] === 'Run status');
  const from = d.find(e => e.attrs['aria-label'] === 'From date');
  assert.ok(d.open);
  assert.equal(document.activeElement, search);
  assert.match(d.textContent, /2 runs/);
  assert.match(d.textContent, /Elapsed: 2s/);
  assert.match(d.textContent, /<b>Draft report<\/b>/);
  assert.equal(d.find(e => e.tag === 'b'), undefined);
  search.value = 'failed'; search.listeners.input();
  assert.match(d.textContent, /1 runs/);
  assert.doesNotMatch(d.textContent, /Draft report/);
  search.value = ''; status.value = 'done'; status.listeners.input();
  assert.match(d.textContent, /Draft report/);
  assert.doesNotMatch(d.textContent, /Failed input/);
  from.value = '2026-12-09'; from.listeners.input();
  assert.match(d.textContent, /No matching runs/);
  showRunHistory(() => [a, b]); assert.equal(body.children.filter(n => n.tag === 'dialog').length, 1);
  d.close();
  assert.equal(body.find(e => e.tag === 'dialog'), undefined);
  assert.equal(document.activeElement, opener);
  assert.equal(timers.size, 1); // existing dom beat timer only
});
