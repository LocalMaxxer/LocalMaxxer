const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const processApi = require('node:child_process');
const { Llama, loopSettings } = require('../dist/main/llama');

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
  assert.ok(!args.includes('--override-kv') && !args.includes('--reasoning-budget'));
  assert.equal(args[args.indexOf('--host') + 1], '127.0.0.1');
  assert.equal(request.mock.callCount(), 1);
  const [url, req] = request.mock.calls[0].arguments;
  assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/v1\/models$/);
  assert.equal(req.headers.Authorization, `Bearer ${opts.env.LLAMA_API_KEY}`);
  assert.equal(req.body, undefined);
});

test('loop settings only override supported metadata at load time', async (t) => {
  const dory = { arch: 'dory2', max: 4 };
  let settings = loopSettings(dory);
  assert.deepEqual(settings, { ...dory, count: 2, budget: 512, lastLoop: false });
  for (const count of [0, -1, 5, 1.5, '3']) assert.deepEqual(loopSettings(dory, { count, budget: -1, lastLoop: 'false' }), settings);
  const events = new EventEmitter();
  const llama = new Llama(() => 'llama-server', () => 'model.gguf', () => {}, async () => settings);
  t.after(() => llama.stop());
  t.mock.method(processApi, 'spawn', (_, args) => {
    events.emit('args', args);
    return new EventEmitter();
  });
  const load = async () => {
    llama.stop();
    const args = once(events, 'args');
    llama.send({ ...model, type: 'load' });
    return (await args)[0];
  };
  let args = await load();
  assert.equal(args[args.indexOf('--override-kv') + 1], 'dory2.num_loops=int:2,dory2.recurrent_kv_cache_mode=str:per_loop');
  assert.equal(args[args.indexOf('--reasoning-budget') + 1], '512');
  assert.equal(args[args.indexOf('-ngl') + 1], '999');
  settings = loopSettings(dory, { count: 4, lastLoop: true, budget: 0 });
  args = await load();
  assert.equal(args[args.indexOf('--override-kv') + 1], 'dory2.num_loops=int:4,dory2.recurrent_kv_cache_mode=str:last_loop');
  assert.equal(args[args.indexOf('--reasoning') + 1], 'off');
  assert.ok(!args.includes('--reasoning-budget'));
  for (const [arch, key] of [['inkling2_loop', 'loop.count'], ['nanbeige', 'num_loops']]) {
    settings = loopSettings({ arch, max: 3 });
    assert.ok(!(await load()).includes('--override-kv'));
    settings = loopSettings({ arch, max: 3 }, { count: 1 });
    args = await load();
    assert.equal(args[args.indexOf('--override-kv') + 1], `${arch}.${key}=int:1`);
    assert.ok(!args.includes('--reasoning'));
  }
});

test('Dory keeps room for an answer when thinking is enabled', async (t) => {
  const events = new EventEmitter();
  const preset = loopSettings({ arch: 'dory2', max: 4 });
  const llama = new Llama(() => 'llama-server', () => 'model.gguf', (m) => events.emit(m.type, m), async () => preset);
  t.after(() => llama.stop());
  const spawn = t.mock.method(processApi, 'spawn', () => new EventEmitter());
  const requests = [];
  t.mock.method(global, 'fetch', async (_, opts) => {
    if (!opts.body) {
      const args = spawn.mock.calls[0].arguments[1];
      return Response.json({ data: [{ id: args[args.indexOf('--alias') + 1] }] });
    }
    requests.push(JSON.parse(opts.body).chat_template_kwargs.enable_thinking);
    return new Response('data: [DONE]\n\n');
  });
  for (const opts of [{ effort: 'high' }, { api: true }, { api: true, max_tokens: 32 }, { effort: 'high', summary: true }, { effort: 'off' }]) {
    const done = once(events, 'done');
    llama.send({ ...chat, max_tokens: 1024, ...opts });
    await done;
  }
  assert.deepEqual(requests, [true, true, false, false, false]);
  assert.equal(spawn.mock.callCount(), 1);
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
