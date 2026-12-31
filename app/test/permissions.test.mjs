// Runs the real chat screen on a small stand-in for the page, and looks at what it sends to the engine.
import assert from 'node:assert/strict';
import test from 'node:test';

/** Stands in for everything the test does not look at: it can be read, called or listed. */
const any = new Proxy(function () {}, {
  get: (_t, k) => (k === Symbol.toPrimitive ? () => 0 : k === Symbol.iterator ? [][Symbol.iterator].bind([]) : k === 'then' ? undefined : k === 'length' ? 0 : any),
  set: () => true,
  apply: () => any,
  construct: () => any,
});

function node(tag, text = '') {
  const el = {
    tag, attrs: {}, on: {}, kids: [], className: '', value: '', isConnected: true,
    get textContent() { return text + el.kids.map((k) => k.textContent).join(''); },
    set textContent(v) { text = String(v); el.kids = []; },
    get firstChild() { return el.kids[0] ?? null; },
    get lastChild() { return el.kids.at(-1) ?? null; },
    get children() { return el.kids; },
    get childNodes() { return el.kids; },
    classList: {
      contains: (c) => el.className.split(' ').includes(c),
      add: (...c) => void (el.className += ` ${c.join(' ')}`),
      remove: (...c) => void (el.className = el.className.split(' ').filter((x) => !c.includes(x)).join(' ')),
      toggle: (c, on = !el.classList.contains(c)) => (on ? el.classList.add(c) : el.classList.remove(c)),
    },
    setAttribute: (k, v) => void (el.attrs[k] = v),
    addEventListener: (k, f) => void (el.on[k] = f),
    appendChild: (k) => (el.kids.push(k), k),
    append: (...k) => void el.kids.push(...k.map((x) => (typeof x === 'object' ? x : node('#text', x)))),
    prepend: (...k) => void el.kids.unshift(...k),
    insertBefore: (k) => (el.kids.push(k), k),
    replaceChildren: (...k) => void (el.kids = k),
    removeChild: (k) => void (el.kids = el.kids.filter((x) => x !== k)),
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    getAttribute: (k) => el.attrs[k] ?? null,
    contains: () => false,
  };
  return new Proxy(el, { get: (t, k) => (k in t ? t[k] : any) });
}

const all = (el) => [el, ...el.kids.flatMap(all)];
const find = (el, ok) => all(el).find(ok);

const saved = new Map();
const sent = [];
let toApp;
const doc = node('document');
Object.assign(doc, { body: node('body'), documentElement: node('html'), createElement: (t) => node(t), createElementNS: (_n, t) => node(t), createTextNode: (t) => node('#text', t), createDocumentFragment: () => node('#fragment') });
const lmx = new Proxy({ platform: 'win32', demo: true, onEvent: (f) => (toApp = f), send: async (m) => (sent.push(m), true), videoWorkspace: async () => 'C:\\videos' }, { get: (t, k) => t[k] ?? (async () => null) });
const later = setTimeout;
const localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => void saved.set(k, v), removeItem: (k) => void saved.delete(k), length: 0 };
const page = { document: doc, localStorage, lmx, addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, matchMedia: () => any, getComputedStyle: () => any, requestAnimationFrame: () => 0, cancelAnimationFrame() {}, setInterval: () => 0, clearInterval() {}, setTimeout: (...a) => later(...a).unref(), clearTimeout, HTMLInputElement: class {}, innerWidth: 1200, innerHeight: 800 };
for (const o of ['ResizeObserver', 'MutationObserver', 'IntersectionObserver', 'Image', 'Audio', 'Path2D']) page[o] = any;
for (const [k, v] of Object.entries({ ...page, window: page })) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });

const { initEvents } = await import('../ui/js/api.js');
const { runMain } = await import('../ui/js/chat.js');
initEvents();

/** Opens the app with these saved settings and a ready model. */
function open(settings) {
  saved.clear();
  sent.length = 0;
  for (const [k, v] of Object.entries(settings)) saved.set(`lmx.${k}`, JSON.stringify(v));
  const root = node('root');
  const model = { id: 'qwen4-test', name: 'Qwen 4', runs: true, tools: true, best: true, fits: true, context_max: 32768, context_max_model: 32768, variants: [] };
  runMain(root, { hw: { cpu: {}, ram: {}, gpus: [], primary_gpu: null }, bench: null, plan: { tier: {}, budget: {}, warnings: [], models: [model] }, modelId: model.id }, () => {});
  toApp({ type: 'hello', downloaded: [model.id] });
  return root;
}

// Video jobs made before 0.4.0 are bots now and keep the permission they were saved with.
const videoJob = (perm) => ({ id: 'j1', name: 'Daily video', prompt: 'Make a video', kind: 'video', perm, thinking: false, enabled: true, schedule: { kind: 'daily', times: ['07:00'], days: [] }, created: 1, count: 0, runs: [] });

async function runNow(perm) {
  const root = open({ sideMode: 'jobs', jobs: [videoJob(perm)] });
  find(root, (e) => e.attrs['data-tip'] === 'Bot').on.click();
  find(root, (e) => e.attrs['data-tip'] === 'Run').on.click({ stopPropagation() {} });
  await new Promise((r) => later(r, 20));
  return sent.find((m) => m.type === 'generate').agent.bypass;
}

test('a video job set to ask first asks first', async () => {
  assert.equal(await runNow('ask'), false, 'the job ran in bypass mode');
  assert.equal(await runNow('bypass'), true);
});

test('new users start in ask mode', () => {
  const root = open({});
  const tips = () => all(root).map((e) => e.attrs['data-tip']).filter((x) => /^Permissions:/.test(x));
  find(root, (e) => e.attrs['data-tip'] === 'Tools: off').on.click();
  find(root, (e) => e.attrs.role === 'menuitemradio' && e.textContent.startsWith('On')).on.click();
  assert.ok(tips().length, 'the permission button is not shown');
  for (const tip of tips()) assert.equal(tip, 'Permissions: Ask first');
});
