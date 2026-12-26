const assert = require('node:assert/strict');
const { registerHooks } = require('node:module');
const test = require('node:test');

const stub = registerHooks({ resolve: (id, ctx, next) => next(id === 'electron' ? 'node:net' : id, ctx) });
const { headerFile, hfModelId, quantVariants } = require('../dist/main/hub');
stub.deregister();

const repo = 'maker/model-GGUF';
const model = hfModelId(repo);
const listing = (...names) => ({ repo, sha: 'a'.repeat(40), files: names.map((path) => ({ path, bytes: 100, sha256: 'b'.repeat(64) })) });

test('model IDs distinguish repositories with the same flattened name', () => {
  assert.equal(hfModelId(repo.toLowerCase()), model);
  assert.notEqual(hfModelId('a-b/c'), hfModelId('a/b-c'));
  for (const id of ['../bad', 'a/..', 'a/b/c', 'a/b?x=1']) assert.throws(() => hfModelId(id));
});

test('custom models keep files without quant labels and distinct builds of the same quant', () => {
  const files = listing('model.gguf', 'chat/model-Q4_K_M.gguf', 'base/model-Q4_K_M.gguf');
  const variants = quantVariants(model, files);
  assert.equal(variants.length, 3);
  assert.equal(new Set(variants.map((v) => v.id)).size, 3);
  assert.equal(headerFile(variants.find((v) => v.label === 'GGUF')), 'model.gguf');
  assert.ok(variants.every((v) => v.files.length === 1 && v.revision === files.sha));
  assert.deepEqual(quantVariants(model, listing('same.gguf', 'same.gguf')), []);
  assert.deepEqual(quantVariants('qwen4-35b-a3b', files).map((v) => v.id), ['maker-Q4_K_M']);
});

test('split GGUF files must contain each part exactly once', () => {
  const first = 'q4/chat-Q4_K_M-00001-of-00002.GGUF';
  const last = 'q4/chat-Q4_K_M-00002-of-00002.GGUF';
  const [v] = quantVariants(model, listing(last, first));
  assert.equal(headerFile(v), first);
  assert.deepEqual(v.files.map((f) => f.path), [first, last]);
  for (const files of [[first], [last], [first, first], [first, last, last]]) {
    assert.deepEqual(quantVariants(model, listing(...files)), []);
  }
});

test('helper weights and unsafe paths cannot become chat models', () => {
  const files = listing('mmproj-F16.gguf', 'draft/model.gguf', 'model-mtp.gguf', 'config.json', '../a.gguf', '/b.gguf', 'bad\\c.gguf', 'd:part.gguf', 'nul.gguf', 'a*.gguf');
  assert.deepEqual(quantVariants(model, files), []);
});
