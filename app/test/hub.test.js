const assert = require('node:assert/strict');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { registerHooks } = require('node:module');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');

const stub = registerHooks({ resolve: (id, ctx, next) => next(id === 'electron' ? 'node:net' : id, ctx) });
const { headerFile, hfModelId, localGguf, quantVariants } = require('../dist/main/hub');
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

test('loop controls follow the GGUF architecture and its supported range', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lmx-gguf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'dory2.gguf');
  const int = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const str = (s) => Buffer.concat([int(s.length), int(0), Buffer.from(s)]);
  const read = async (arch, metadata) => {
    const keys = Object.entries({ 'general.architecture': arch, ...metadata });
    const data = keys.flatMap(([k, v]) => [str(k), ...(typeof v === 'string' ? [int(8), str(v)] : [int(4), int(v)])]);
    await writeFile(file, Buffer.concat([Buffer.from('GGUF'), int(3), int(0), int(0), int(keys.length), int(0), ...data]));
    return (await localGguf(file)).loop;
  };
  assert.deepEqual(await read('dory2', { 'dory2.loop_conditioning.max_loops': 4 }), { arch: 'dory2', max: 4 });
  assert.deepEqual(await read('nanbeige', { 'nanbeige.num_loops': 3 }), { arch: 'nanbeige', max: 3 });
  assert.deepEqual(await read('inkling2_loop', { 'inkling2_loop.loop.count': 4, 'inkling2_loop.loop.varying': 1 }), { arch: 'inkling2_loop', max: 4 });
  assert.equal(await read('inkling2_loop', { 'inkling2_loop.loop.count': 2 }), undefined);
  assert.equal(await read('llama', { 'dory2.num_loops': 4 }), undefined);
});
