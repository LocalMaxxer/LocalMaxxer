import { test } from 'node:test';
import assert from 'node:assert/strict';

let downloads = [];
globalThis.window = { setInterval: () => 0, lmx: { downloads: async () => ({ items: downloads, dir: '/unused' }) } };
const mod = await import('../ui/js/downloads.js');
const standard = 'qwen4-35b-a3b';
const alternate = 'qwen4-35b-a3b-uncensored';
const ready = (model, extra = {}) => ({ model, variant: 'q4_k_m', status: 'done', ...extra });
const model = (id, extra = {}) => ({ id, runs: true, tools: true, ...extra });
async function setItems(items) { downloads = items; await mod.refresh(); }

test('only the installed selected Qwen4 ID is available', async () => {
  await setItems([ready(alternate)]);
  assert.equal(mod.hasQwen4(standard), false);
  assert.equal(mod.hasQwen4(alternate), true);
});
test('PC model selection respects the selected compatible installed model', async () => {
  await setItems([ready(alternate)]);
  const picked = model(alternate);
  assert.equal(mod.pcModelFor(picked), picked);
  assert.equal(mod.pcModelFor(model(standard)), null);
  await setItems([ready(standard), ready(alternate)]);
  assert.equal(mod.pcModelFor(picked), picked);
  const normal = model(standard);
  assert.equal(mod.pcModelFor(normal), normal);
});
test('auxiliary, incomplete, unsupported or absent models cannot enable PC use', async () => {
  await setItems([ready(alternate, { eyes: true }), ready(alternate, { drafter: true }), ready(alternate, { status: 'downloading' }), ready('other-model')]);
  assert.equal(mod.hasQwen4(), false);
  assert.equal(mod.pcModelFor(model(alternate)), null);
  assert.equal(mod.pcModelFor(model('other-model')), null);
  assert.equal(mod.pcModelFor(null), null);
  await setItems([ready(alternate)]);
  assert.equal(mod.pcModelFor(model(alternate, { runs: false })), null);
  assert.equal(mod.pcModelFor(model(alternate, { tools: false })), null);
});
