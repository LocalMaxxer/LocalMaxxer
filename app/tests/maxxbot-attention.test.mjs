import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAttention } from '../ui/js/attention.js';

test('a notification opens only its exact still-pending prompt', () => {
  const a = createAttention(), opened = [];
  let pendingA = true, pendingB = true;
  const tokA = a.register({ key: 'bot-A/report/first', bot: 'A', pending: () => pendingA, open: () => opened.push('first') });
  const tokB = a.register({ key: 'bot-A/live/run-2/call-9', bot: 'A', pending: () => pendingB, open: () => opened.push('second') });
  assert.ok(tokA && tokB && tokA !== tokB);
  assert.equal(a.open('B', tokA), false);
  assert.deepEqual(opened, []);
  assert.equal(a.open('A', tokB), true);
  assert.deepEqual(opened, ['second']);
  pendingB = false;
  assert.equal(a.open('A', tokB), false);
  assert.equal(a.open('A', tokA), true);
  assert.deepEqual(opened, ['second', 'first']);
  pendingA = false;
  assert.equal(a.open('A', tokA), false);
});

test('duplicate events, stale tokens and nonpending prompts are rejected', () => {
  const a = createAttention();
  let pending = true, count = 0;
  const make = () => ({ key: 'bot/run/call', bot: 'bot', pending: () => pending, open: () => count++ });
  const first = a.register(make());
  assert.ok(first);
  assert.equal(a.register(make()), null);
  pending = false;
  assert.equal(a.open('bot', first), false);
  assert.equal(a.register(make()), null);
  pending = true;
  const next = a.register(make());
  assert.ok(next && first !== next);
  assert.equal(a.open('bot', first), false);
  assert.equal(a.open('bot', next), true);
  assert.equal(count, 1);
  assert.equal(createAttention().open('bot', next), false);
});

// Tiny DOM fixture uses the actual toolRow and focusToolPrompt code without Electron.
class El {
  constructor(tag) {
    this.tag = tag; this.children = []; this.className = ''; this.attrs = {}; this.style = { setProperty() {} }; this.events = {};
    this.classList = {
      add: (k) => { if (!this.classList.contains(k)) this.className += ' ' + k; },
      contains: (k) => this.className.split(/\s+/).includes(k)
    };
  }
  appendChild(x) { this.children.push(x); x.parent = this; return x; }
  append(...xs) { for (const x of xs) this.appendChild(x); }
  setAttribute(k,v) { this.attrs[k] = v; }
  addEventListener(k,f) { this.events[k] = f; }
  matches(sel) { return sel.split('.').slice(1).every((k) => this.classList.contains(k)); }
  querySelectorAll(sel) { return this.children.flatMap((x) => [...(x.matches(sel) ? [x] : []), ...x.querySelectorAll(sel)]); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
  closest(sel) { return this.matches(sel) ? this : this.parent?.closest(sel) ?? null; }
  focus() { globalThis.focused = this; }
  scrollIntoView() { globalThis.scrolled = this; }
}
globalThis.window = { lmx: { platform: 'linux' }, setInterval: () => 0 };
globalThis.document = { createElement: (tag) => new El(tag), createElementNS: (_ns, tag) => new El(tag), createTextNode: () => new El('text') };
const { toolRow, focusToolPrompt } = await import('../ui/js/agent.js');

test('review targets exact live UI row without calling decision or answer handlers', async () => {
  let actions = 0;
  const handlers = { decide() { actions++; }, answer() { actions++; }, showItem() {}, showBrowser() {} };
  const one = { t:'tool', turn: 1, call:'same-id', name:'shell', kind:'exec', status:'ask' };
  const two = { t:'tool', turn: 2, call:'same-id', name:'ask', status:'question', question:'Private question' };
  const host = new El('div'), group = new El('div');
  group.className = 'tool-group'; host.append(group);
  const row1 = toolRow(one, handlers), row2 = toolRow(two, handlers);
  group.append(row1,row2);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(focusToolPrompt(host, one), true);
  assert.equal(scrolled, row1);
  assert.equal(focused, row1.querySelector('.tool-head'));
  assert.ok(group.classList.contains('open'));
  assert.equal(focusToolPrompt(host, two), true);
  assert.equal(scrolled,row2);
  assert.equal(focused,row2.querySelector('.ask-input'));
  two.status = 'running';
  assert.equal(focusToolPrompt(host, two), false);
  assert.equal(focusToolPrompt(host, { ...one }), false);
  assert.equal(actions, 0);
});
