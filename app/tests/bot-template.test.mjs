import { test } from 'node:test';
import assert from 'node:assert/strict';
import { templateOf, parseTemplate, botFromTemplate } from '../ui/js/botTemplate.js';
import { nextRun } from '../ui/js/jobs.js';

const source = {
  id: 'old', name: 'Daily bot', label: 'Review', look: { color: 3 }, thinking: true,
  prompt: 'secret token in free text', folder: '/private', skill: 'local-skill', skillName: 'secret skill',
  perm: 'bypass', enabled: true, schedule: { kind: 'loop' }, lastEnd: 99, created: 44,
  runs: ['secret history'], count: 5, last: 'secret report', model: 'local-model', context: 8192,
  alert: 'screen', allow: ['secret grant'], token: 'secret token',
};

test('export is allowlisted and job text is opt-in', () => {
  const t = templateOf(source);
  assert.deepEqual(t, { version: 1, name: 'Daily bot', label: 'Review', color: 3, thinking: true, prompt: '' });
  assert.equal(templateOf(source, true).prompt, source.prompt);
  assert.equal(JSON.stringify(t).includes('secret'), false);
  assert.deepEqual(parseTemplate(JSON.stringify(t)), t);
});

test('import rejects hidden fields, invalid values, and wrong versions', () => {
  for (const bad of [
    { enabled: true }, { folder: '/private' }, { perm: 'bypass' }, { runs: [] }, { token: 'key' },
    { version: 2 }, { color: 8 }, { name: '' }, { prompt: 3 }, { thinking: 'true' }, { schedule: { kind: 'loop' } },
  ]) assert.throws(() => parseTemplate(JSON.stringify({ ...templateOf(source), ...bad })));
  assert.throws(() => parseTemplate('not JSON'));
  assert.throws(() => parseTemplate('x'.repeat(128001)));
  assert.throws(() => parseTemplate('{"__proto__":{},"version":1}'));
});

test('import creates an independent disabled ask-only bot with no inherited folder or grants', () => {
  const t = parseTemplate(JSON.stringify(templateOf(source, true)));
  const a = botFromTemplate(t, 'new', 100);
  assert.deepEqual(a, {
    id: 'new', name: 'Daily bot', label: 'Review', look: { color: 3 }, prompt: source.prompt,
    thinking: true, perm: 'ask', enabled: false, schedule: { kind: 'manual' },
    created: 100, since: 100, count: 0, runs: [], alert: 'note',
  });
  assert.equal(nextRun(a, false, 200), null);
  assert.equal(nextRun({ ...a, enabled: true }, false, 200), null);
  a.look.color = 0;
  assert.equal(t.color, 3);
});

class El {
  constructor(tag) { this.tag = tag; this.children = []; this.attrs = {}; this.events = {}; this.value = ''; this.checked = false; this.style = { setProperty() {} }; }
  appendChild(c) { this.children.push(c); return c; }
  append(...kids) { kids.forEach(c => this.appendChild(c)); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, cb) { this.events[k] = cb; }
  remove() { remove(document.body, this); }
  focus() {}
  querySelector(sel) { return walk(this).find(x => x.className?.split(' ').includes(sel.slice(1))); }
}
const walk = x => [x, ...(x.children ?? []).flatMap(walk)];
function remove(parent, el) { parent.children = parent.children.filter(c => c !== el); for (const c of parent.children) if (c.children) remove(c, el); }
const text = x => x.tag === '#text' ? x.value : (x.children ?? []).map(text).join('');
const find = label => walk(document.body).find(x => x.tag === 'button' && text(x) === label);
globalThis.document = {
  body: new El('body'), createElement: t => new El(t), createElementNS: (_, t) => new El(t),
  createTextNode: value => Object.assign(new El('#text'), { value }),
  addEventListener() {}, removeEventListener() {},
};
let copied = '';
globalThis.window = { setInterval: () => 0, lmx: { platform: 'linux', copy: async x => { copied = x; return true; } } };
const { exportBotTemplate, importBotTemplate } = await import('../ui/js/botTemplateDialog.js');

test('actual template dialogs require review and confirmation, never run a job', async () => {
  const notices = [], created = [];
  const notify = x => notices.push(x);
  exportBotTemplate(source, notify);
  let area = walk(document.body).find(x => x.tag === 'textarea');
  assert.equal(JSON.parse(area.value).prompt, '');
  const checkbox = walk(document.body).find(x => x.attrs.type === 'checkbox');
  checkbox.checked = true;
  checkbox.events.change();
  assert.equal(JSON.parse(area.value).prompt, source.prompt);
  area.value = JSON.stringify({ ...JSON.parse(area.value), prompt: 'Reviewed task' });
  find('Copy reviewed template').events.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(copied).prompt, 'Reviewed task');
  assert.equal(document.body.children.length, 0);

  const open = () => importBotTemplate(() => 'new', b => created.push(b), notify);
  open();
  area = walk(document.body).find(x => x.tag === 'textarea');
  area.value = JSON.stringify({ ...JSON.parse(copied), enabled: true });
  find('Review import').events.click();
  assert.equal(created.length, 0);
  assert.ok(notices.at(-1).includes('Invalid'));
  area.value = copied;
  find('Review import').events.click();
  assert.equal(created.length, 0);
  find('Cancel').events.click();
  assert.equal(created.length, 0);
  open();
  walk(document.body).find(x => x.tag === 'textarea').value = copied;
  find('Review import').events.click();
  find('Create disabled bot').events.click();
  assert.equal(created.length, 1);
  assert.equal(created[0].enabled, false);
  assert.equal(created[0].perm, 'ask');
  assert.equal(nextRun(created[0], false), null);
  assert.equal(created[0].prompt, 'Reviewed task');
});
