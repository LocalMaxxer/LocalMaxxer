import assert from 'node:assert/strict';
import { test } from 'node:test';

const clocks = [];
class Element {
  constructor(tag, text = '') {
    this.tag = tag; this.text = text; this.children = []; this.attrs = {};
    this.listeners = {}; this.isConnected = true; this.className = '';
  }
  appendChild(c) { this.children.push(c); return c; }
  append(...nodes) { nodes.forEach((n) => this.appendChild(n)); }
  replaceChildren(...nodes) { this.children = nodes; this.text = ''; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, fn) { this.listeners[k] = fn; }
  get textContent() { return this.text + this.children.map((c) => c.textContent).join(''); }
  set textContent(v) { this.text = v; this.children = []; }
}
globalThis.window = { lmx: {}, setInterval: (fn) => clocks.push(fn), matchMedia: () => ({ matches: false }), addEventListener() {} };
globalThis.document = { createElement: (tag) => new Element(tag), createTextNode: (s) => new Element('#text', String(s)), hidden: false, addEventListener() {} };
globalThis.IntersectionObserver = class { observe() {} unobserve() {} };
const { dashboardRows, botDashboard } = await import('../ui/js/botDashboard.js');
const now = Date.now();
const bot = (id, extra = {}) => ({ id, name: id, prompt: 'task', enabled: true, schedule: { kind: 'manual' }, created: now, count: 0, runs: [], ...extra });
const due = { kind: 'once', at: now - 5000 };
const cycle = (id, ids, extra = {}) => ({ id, name: id, steps: ids.map((bot) => ({ bot, pass: '' })), schedule: { kind: 'manual' }, enabled: true, created: now, count: 0, ...extra });
const work = (bot, extra = {}) => ({ bot, cycle: null, step: -1, asks: false, doing: 'Writing', ...extra });
const states = (rows) => Object.fromEntries(rows.map((r) => [r.bot.id, r.state]));

test('live state supersedes stale status; due, failed, waiting and inactive are distinct', () => {
  const bots = [bot('approval', { lastStatus: 'error' }), bot('active', { lastStatus: 'ask' }), bot('question', { lastStatus: 'ask' }), bot('due', { schedule: due }), bot('failed', { lastStatus: 'error' }), bot('disabled', { schedule: due, enabled: false }), bot('empty', { schedule: due, prompt: ' ' }), bot('future', { schedule: { kind: 'once', at: now + 10000 } }), bot('skilled', { schedule: due, prompt: '', skill: 's' })];
  const before = JSON.stringify(bots);
  const rows = dashboardRows(bots, [], [work('approval', { asks: true }), work('active')], now);
  assert.deepEqual(states(rows), { approval: 'waiting', active: 'running', question: 'waiting', due: 'queued', failed: 'failed', disabled: 'other', empty: 'other', future: 'other', skilled: 'queued' });
  assert.equal(rows.length, bots.length);
  assert.equal(JSON.stringify(bots), before);
});

test('pending cycle does not imply every future step is queued; live cycle counts only remaining steps', () => {
  const bots = ['a','b','c'].map((id) => bot(id, { schedule: due }));
  const c = cycle('C', ['a','b','c'], { schedule: due });
  assert.deepEqual(states(dashboardRows(bots, [c], [], now)), { a: 'queued', b: 'other', c: 'other' });
  assert.deepEqual(states(dashboardRows(bots, [c], [work('b', { cycle: 'C', step: 1 })], now)), { a: 'other', b: 'running', c: 'queued' });
  assert.deepEqual(states(dashboardRows(bots, [c], [work(null, { cycle: 'C', step: 1 })], now)), { a: 'other', b: 'queued', c: 'queued' });
});

test('latest failed result visible, due retry not falsely reported as already running', () => {
  const rows = dashboardRows([bot('retry', { lastStatus: 'error', schedule: due }), bot('unfinished', { lastRun: now - 10 })], [], [], now);
  assert.equal(rows[0].state, 'queued');
  assert.match(rows[0].detail, /last run failed/);
  assert.equal(rows[1].state, 'other');
  assert.match(rows[1].detail, /No completion recorded/);
});

test('rendered dashboard exposes current counts, real bot buttons and live state changes; opening does not start work', () => {
  let bots = [bot('Alpha', { schedule: due }), bot('Beta', { lastStatus: 'error' })];
  let works = [];
  const opened = [];
  const root = botDashboard({ bots: () => bots, cycles: () => [], work: () => works, openChat: (b) => opened.push(b.id) });
  const cards = root.children[2].children;
  const card = (state) => cards.find((c) => c.attrs['data-state'] === state);
  const count = (state) => card(state).children[0].children[1].textContent;
  assert.equal(root.attrs['aria-label'], 'Bot dashboard');
  assert.match(root.textContent, /start is not guaranteed/);
  assert.equal(count('queued'), '1');
  assert.equal(count('failed'), '1');
  assert.equal(count('waiting'), '0');
  const button = card('queued').children[1].children[0].children[0];
  assert.equal(button.tag, 'button');
  button.listeners.click();
  assert.deepEqual(opened, ['Alpha']);
  works = [work('Alpha', { asks: true })];
  clocks.forEach((fn) => fn());
  assert.equal(count('queued'), '0');
  assert.equal(count('waiting'), '1');
  assert.match(card('waiting').textContent, /AlphaNeeds your approval or answer/);
  works = [work('Alpha', { doing: 'Reading' })];
  clocks.forEach((fn) => fn());
  assert.equal(count('running'), '1');
  assert.equal(count('waiting'), '0');
  bots = bots.filter((b) => b.id !== 'Alpha');
  button.listeners.click();
  assert.deepEqual(opened, ['Alpha']);
});
