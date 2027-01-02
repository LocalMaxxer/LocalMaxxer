import assert from 'node:assert/strict';
import { test } from 'node:test';

// Minimal DOM test surface. Exercise the built scheduleEditor this app uses,
// not a reimplementation of the UI or mock of the policy callback.
class Element {
  constructor(tag, text = '') { this.tagName = tag; this.text = text; this.children = []; this.attrs = {}; this.handlers = {}; }
  get textContent() { return this.text + this.children.map(c => c.textContent).join(''); }
  set textContent(value) { this.text = value; this.children = []; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, fn) { this.handlers[k] = fn; }
  appendChild(el) { this.children.push(el); return el; }
  append(...els) { for (const el of els) this.appendChild(el); }
  replaceChildren(...els) { this.children = els; this.text = ''; }
  click() { this.handlers.click?.(); }
}
globalThis.window = { setInterval: () => 0 };
globalThis.document = {
  createElement: tag => new Element(tag),
  createElementNS: (_ns, tag) => new Element(tag),
  createTextNode: text => new Element('#text', text),
};
const { scheduleEditor } = await import('../ui/js/schedule.js');
const find = (el, text) => el.tagName === 'button' && el.textContent === text ? el : el.children.map(c => find(c, text)).find(Boolean);
const pressed = (el, text) => find(el, text).attrs['aria-pressed'];

test('real editor selects, saves and restores opt-in missed-run policy', () => {
  const model = { enabled: true, schedule: { kind: 'once', at: Date.now() + 3600000 } };
  let saved = 0;
  const root = scheduleEditor(model, () => saved++);
  assert.equal(pressed(root, 'Default'), 'true');
  assert.equal(pressed(root, 'Skip'), 'false');
  assert.equal(pressed(root, 'Run once'), 'false');
  find(root, 'Skip').click();
  assert.equal(saved, 1);
  assert.equal(model.schedule.missedRuns, 'skip');
  assert.equal(pressed(root, 'Skip'), 'true');
  find(root, 'Run once').click();
  assert.equal(saved, 2);
  assert.equal(model.schedule.missedRuns, 'run-once');
  const reopened = scheduleEditor(JSON.parse(JSON.stringify(model)), () => {});
  assert.equal(pressed(reopened, 'Run once'), 'true');
  find(root, 'Default').click();
  assert.equal(saved, 3);
  assert.equal(model.schedule.missedRuns, undefined);
  assert.equal(pressed(root, 'Default'), 'true');
});

test('manual schedules have no missed-run controls', () => {
  const root = scheduleEditor({ enabled: true, schedule: { kind: 'manual' } }, () => {});
  assert.equal(find(root, 'Skip'), undefined);
  assert.equal(find(root, 'Run once'), undefined);
});
