const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const processApi = require('node:child_process');
const { Llama } = require('../dist/main/llama');

const model = { model: 'hf-smol', variant: 'q4', context: 2048 };
const chat = { ...model, type: 'generate', id: 'a', messages: [{ role: 'user', content: 'Hello' }], temperature: 0, top_p: 0.8, max_tokens: 5 };

test('Cancelling a pending load releases the request', () => {
  const events = [];
  const llama = new Llama(() => 'llama-server', () => 'model.gguf', (m) => events.push(m));
  llama.send({ ...model, type: 'load' });
  llama.send(chat);
  assert.ok(llama.loading && llama.busy);
  assert.equal(llama.send({ type: 'cancel', id: 'other' }), false);
  llama.send({ type: 'cancel', id: chat.id });
  assert.ok(!llama.active && !llama.busy);
  assert.deepEqual(events.map((m) => m.type), ['load_start', 'done', 'model_state']);
  assert.equal(events[1].cancelled, true);
});

test('Only the launched llama-server can receive chat messages', { timeout: 5000 }, async (t) => {
  const events = new EventEmitter();
  const llama = new Llama(() => 'llama-server', () => 'my model.gguf', (m) => events.emit(m.type, m));
  t.after(() => llama.stop());
  const spawn = t.mock.method(processApi, 'spawn', () => new EventEmitter());
  const request = t.mock.method(global, 'fetch', async () => Response.json({ data: [{ id: 'other' }] }));
  const failed = once(events, 'error');
  llama.send(chat);
  const [error] = await failed;
  assert.equal(error.id, chat.id);
  assert.match(error.message, /connect/);
  const [, args, opts] = spawn.mock.calls[0].arguments;
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(request.mock.callCount(), 1);
  const [url, req] = request.mock.calls[0].arguments;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/v1\/models$/);
  assert.equal(req.headers.Authorization, `Bearer ${opts.env.LLAMA_API_KEY}`);
  assert.equal(req.body, undefined);
});

const { LMX_TEST_LLAMA, LMX_TEST_GGUF } = process.env;
test('A local GGUF streams text and reports usage', { skip: !LMX_TEST_LLAMA || !LMX_TEST_GGUF, timeout: 60_000 }, async (t) => {
  const events = new EventEmitter();
  const llama = new Llama(() => LMX_TEST_LLAMA, () => LMX_TEST_GGUF, (m) => events.emit(m.type, m));
  t.after(() => llama.stop());
  let text = '';
  events.on('tokens', (m) => { if (!m.think) text += m.text; });
  const done = once(events, 'done');
  llama.send({ ...model, type: 'load' });
  llama.send(chat);
  const [result] = await done;
  assert.ok(text.length > 0);
  assert.ok(result.stats.tokens > 0 && result.stats.tokens <= chat.max_tokens);
  assert.ok(result.stats.prompt_tokens > 0);
  assert.ok(llama.active && !llama.busy);
  const stopped = once(events, 'done');
  events.once('tokens', () => llama.send({ type: 'cancel', id: 'b' }));
  llama.send({ ...chat, id: 'b' });
  assert.equal((await stopped)[0].cancelled, true);
  llama.send({ type: 'unload' });
  assert.equal(llama.active, false);
});
