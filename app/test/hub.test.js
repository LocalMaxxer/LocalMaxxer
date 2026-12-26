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

test('the versions list reuses built-in IDs for the same download folder', () => {
  const repo = 'ggml-org/Qwen4-35B-A3B-GGUF';
  const files = { ...listing('Qwen4-35B-A3B-Q4_K_M.gguf'), repo };
  const [v] = quantVariants('qwen4-35b-a3b', files);
  assert.equal(v.id, 'q4_k_m');
  assert.equal(v.dir, 'ggml-org-Q4_K_M');
  assert.notEqual(quantVariants(hfModelId(repo), files)[0].dir, v.dir);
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

const int = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const str = (s) => Buffer.concat([int(Buffer.byteLength(s)), int(0), Buffer.from(s)]);

async function gguf(t) {
  const dir = await mkdtemp(join(tmpdir(), 'lmx-gguf-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'model.gguf');
  return async (arch, metadata) => {
    const keys = Object.entries({ 'general.architecture': arch, ...metadata });
    const data = keys.flatMap(([k, v]) => [str(k), ...(Buffer.isBuffer(v) ? [v] : typeof v === 'string' ? [int(8), str(v)] : [int(4), int(v)])]);
    await writeFile(file, Buffer.concat([Buffer.from('GGUF'), int(3), int(0), int(0), int(keys.length), int(0), ...data]));
    return localGguf(file);
  };
}

test('loop controls follow the GGUF architecture and its supported range', async (t) => {
  const model = await gguf(t);
  const read = async (arch, metadata) => (await model(arch, metadata)).loop;
  assert.deepEqual(await read('dory2', { 'dory2.loop_conditioning.max_loops': 4 }), { arch: 'dory2', max: 4 });
  assert.deepEqual(await read('nanbeige', { 'nanbeige.num_loops': 3 }), { arch: 'nanbeige', max: 3 });
  assert.deepEqual(await read('inkling2_loop', { 'inkling2_loop.loop.count': 4, 'inkling2_loop.loop.varying': 1 }), { arch: 'inkling2_loop', max: 4 });
  assert.equal(await read('inkling2_loop', { 'inkling2_loop.loop.count': 2 }), undefined);
  assert.equal(await read('llama', { 'dory2.num_loops': 4 }), undefined);
});

test('a truncated GGUF header cannot be registered as a local model', async (t) => {
  const read = await gguf(t);
  await assert.rejects(read('llama', { 'general.name': Buffer.concat([int(8), int(50), int(0)]) }), /header/);
});

test('tool support requires both tools and calls in one chat template', async (t) => {
  const read = await gguf(t);
  const key = 'tokenizer.chat_template';
  const tpl = "{{ tools | tojson }}{% for call in message['tool_calls'] %}{{ call }}{% endfor %}";
  assert.equal((await read('llama', { [key]: tpl })).tools, true);
  assert.equal((await read('llama', { [key]: 'plain', [key + '.tool_use']: '{{ tools }}{{ message.get("tool_calls") }}' })).tools, true);
  assert.equal((await read('llama', { [key]: "{% if 'tool_calls' in message %}{{ tools }}{% endif %}" })).tools, true);
  for (const metadata of [
    { [key + '.other']: tpl, 'general.description': tpl },
    { [key]: '{{ tools }}', [key + '.tool_use']: '{{ message.tool_calls }}' },
    { [key]: 'tools and tool_calls {{ "tools tool_call" }} {# {{ tools }}{{ message.tool_calls }} #}' },
    { [key]: '{{ tools }} <tool_call> {{ "tool_calls" }}' },
    { [key]: Buffer.concat([int(8), int(99999999), int(0), Buffer.from(tpl)]) },
    { 'tokenizer.ggml.tokens': Buffer.concat([int(9), int(8), int(10), int(0), str(tpl)]) },
  ]) assert.equal((await read('llama', metadata)).tools, false);
});

test('tool detection skips large vocabularies without losing Dory metadata', async (t) => {
  const read = await gguf(t);
  const model = await read('dory2', {
    'dory2.context_length': 8192,
    'tokenizer.ggml.tokens': Buffer.concat([int(9), int(8), int(1 << 19), int(0), Buffer.alloc(8 << 20, str('abcdefgh'))]),
    'tokenizer.ggml.scores': Buffer.concat([int(9), int(6), int(2), int(0), int(0), int(0)]),
    'tokenizer.chat_template': '{%- for tool in tools %}{{ tool.name }}{% endfor %}{% if message.tool_calls %}{{ message.tool_calls }}{% endif %}',
  });
  assert.equal(model.tools, true);
  assert.equal(model.context, 8192);
  assert.deepEqual(model.loop, { arch: 'dory2', max: 4 });
});
