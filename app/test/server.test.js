const assert = require('node:assert/strict');
const { once } = require('node:events');
const { request } = require('node:http');
const { createServer } = require('node:net');
const test = require('node:test');
const { ApiServer } = require('../dist/main/server');

const model = 'qwen4-35b-a3b';
const messages = [{ role: 'user', content: 'Hello' }];

async function setup(t, send, token = '') {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  socket.close();
  await once(socket, 'close');
  const list = async () => [{ model, variant: 'a' }, { model, variant: 'b' }, { model: 'hf-test', variant: 'c' }];
  const api = new ApiServer(list, (m) => send(m, (data) => api.message({ id: m.id, ...data })) !== false, () => true);
  t.after(() => api.stop());
  await api.configure({ enabled: true, lan: false, token, port });
  const url = `http://127.0.0.1:${port}`;
  const post = (opts = {}) => fetch(url + '/v1/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, messages, ...opts }),
  });
  return { api, url, port, post };
}

test('lists model IDs once and forwards only plain chat fields', async (t) => {
  let sent;
  const { api, url, post } = await setup(t, (m, emit) => {
    sent = m;
    emit({ type: 'tokens', think: true, text: 'internal' });
    emit({ type: 'tokens', text: 'Hi' });
    emit({ type: 'done', stats: { prompt_tokens: 8, tokens: 1 } });
  });
  assert.equal(api.message({ id: 'ui', type: 'done' }), false);
  assert.deepEqual(await (await fetch(url + '/health')).json(), { status: 'ok' });
  const list = await (await fetch(url + '/v1/models')).json();
  assert.equal(list.object, 'list');
  assert.deepEqual(list.data.map((v) => v.id), [model, 'hf-test']);
  const res = await post({ temperature: 0, top_p: 0.9, max_tokens: 1, agent: { pc: true }, messages: [{ ...messages[0], tool_calls: [{}] }] });
  const chat = await res.json();
  assert.equal(sent.type, 'generate');
  assert.equal(sent.variant, 'a');
  assert.equal(sent.agent, undefined);
  assert.deepEqual(sent.messages, messages);
  assert.equal(sent.temperature, 0);
  assert.equal(sent.top_p, 0.9);
  assert.equal(sent.max_tokens, 1);
  assert.equal(chat.object, 'chat.completion');
  assert.equal(chat.model, model);
  assert.deepEqual(chat.choices, [{ index: 0, message: { role: 'assistant', content: 'Hi' }, finish_reason: 'length' }]);
  assert.deepEqual(chat.usage, { prompt_tokens: 8, completion_tokens: 1, total_tokens: 9 });
  assert.equal(api.busy, false);
});

test('streams SSE, cuts split stop strings and sends one terminator', async (t) => {
  const sent = [];
  const { post } = await setup(t, (m, emit) => {
    sent.push(m.type);
    if (m.type === 'cancel') return emit({ type: 'done', cancelled: true });
    for (const text of ['Yo', 'u st', 'ill see', ' sto', 'p and more']) emit({ type: 'tokens', text });
  });
  const res = await post({ stream: true, stop: ['stop', 'other'] });
  assert.equal(res.headers.get('content-type'), 'text/event-stream');
  const data = (await res.text()).trim().split('\n\n');
  assert.equal(data.pop(), 'data: [DONE]');
  const chunks = data.map((s) => JSON.parse(s.slice(6)));
  assert.ok(chunks.every((c) => c.object === 'chat.completion.chunk' && c.id === chunks[0].id && c.model === model));
  assert.equal(chunks[0].choices[0].delta.role, 'assistant');
  assert.equal(chunks.map((c) => c.choices[0].delta.content).join(''), 'You still see ');
  assert.equal(chunks.at(-1).choices[0].finish_reason, 'stop');
  assert.deepEqual(sent, ['generate', 'cancel']);
});

test('flushes a partial stop at the end and optionally reports stream usage', async (t) => {
  const { post } = await setup(t, (m, emit) => {
    emit({ type: 'gen_start', prompt_tokens: 6 });
    emit({ type: 'tokens', text: 'Hello!', count: 2 });
    emit({ type: 'done' });
  });
  const res = await post({ stream: true, stop: '!!', stream_options: { include_usage: true } });
  const events = (await res.text()).trim().split('\n\n').slice(0, -1).map((s) => JSON.parse(s.slice(6)));
  const usage = events.pop();
  assert.deepEqual(usage.choices, []);
  assert.equal(usage.usage.total_tokens, 8);
  assert.equal(events.map((c) => c.choices[0].delta.content).join(''), 'Hello!');
});

test('keeps a model stop at the token limit', async (t) => {
  const { post } = await setup(t, (m, emit) => {
    emit({ type: 'tokens', text: 'Hi' });
    emit({ type: 'done', finish_reason: 'stop', stats: { tokens: 1 } });
  });
  const chat = await (await post({ max_tokens: 1 })).json();
  assert.equal(chat.choices[0].finish_reason, 'stop');
});

test('finishes a stop even if the engine cannot accept cancel', { timeout: 5000 }, async (t) => {
  const { api, post } = await setup(t, (m, emit) => {
    if (m.type === 'cancel') return false;
    emit({ type: 'tokens', text: 'Hi! More text' });
  });
  const chat = await (await post({ stop: '!' })).json();
  assert.equal(chat.choices[0].message.content, 'Hi');
  assert.equal(api.busy, false);
});

test('can stop while starting and listen again on the same port', { timeout: 5000 }, async (t) => {
  const { api, port, url } = await setup(t, () => assert.fail('unexpected inference'));
  const cfg = { enabled: true, port, lan: false, token: '' };
  const starting = api.configure(cfg);
  api.stop();
  await starting;
  await api.configure(cfg);
  assert.equal((await fetch(url + '/health')).status, 200);
});

test('releases the request when the engine exits during a stream', async (t) => {
  const { api, post } = await setup(t, (m, emit) => {
    emit({ type: 'tokens', text: 'Hi' });
    api.engineStopped();
  });
  const data = (await (await post({ stream: true })).text()).trim().split('\n\n');
  assert.equal(api.busy, false);
  assert.match(data.at(-2), /"type":"server_error"/);
  assert.equal(data.at(-1), 'data: [DONE]');
});

test('rejects invalid requests and requires a key for LAN', async (t) => {
  const { api, url, port, post } = await setup(t, () => assert.fail('unexpected inference'));
  assert.equal((await post({ messages: [] })).status, 400);
  assert.equal((await post({ messages: [{ role: 'user', content: '\ud800' }] })).status, 400);
  assert.equal((await post({ max_tokens: -1 })).status, 400);
  assert.equal((await post({ stop: [''] })).status, 400);
  const bad = await post({ model: 'unknown' });
  assert.equal(bad.status, 404);
  assert.match((await bad.json()).error.message, /qwen4-35b-a3b/);
  assert.equal((await fetch(url + '/health', { headers: { Origin: 'https://other.example' } })).status, 403);
  await assert.rejects(api.configure({ enabled: true, port, lan: true, token: '' }), /key/);
});

test('checks the configured key for all endpoints', async (t) => {
  const { post, url } = await setup(t, () => assert.fail('unexpected inference'), 'local');
  assert.equal((await post()).status, 401);
  assert.equal((await fetch(url + '/v1/models')).status, 401);
  assert.equal((await fetch(url + '/health', { headers: { Authorization: 'Bearer local' } })).status, 200);
});

test('rejects concurrent chat and cancels on disconnect', { timeout: 5000 }, async (t) => {
  const { promise, resolve } = Promise.withResolvers();
  const { api, url, post } = await setup(t, (m, emit) => {
    if (m.type === 'cancel') {
      emit({ type: 'done', cancelled: true });
      resolve();
    } else emit({ type: 'tokens', text: 'Hi' });
  });
  const req = request(url + '/v1/chat/completions', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
  req.end(JSON.stringify({ model, messages, stream: true }));
  const [res] = await once(req, 'response');
  assert.equal(res.statusCode, 200);
  assert.equal((await post()).status, 429);
  res.destroy();
  await promise;
  assert.equal(api.busy, false);
});
