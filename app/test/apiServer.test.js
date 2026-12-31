const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { after, beforeEach, test } = require('node:test');
const { ApiServer, pyJson, readChat, typedArgs, untilStop } = require('../dist/main/apiServer.js');
const { ApiKeyStore } = require('../dist/main/apiKeys.js');

const TOOL = { type: 'function', function: { name: 'write', description: 'Write a file', parameters: { type: 'object', properties: { path: { type: 'string' }, lines: { type: 'integer' }, tags: { type: 'array' } }, required: ['path'] } } };
const STATS = { prompt_tokens: 10, tokens: 4, prefilled_tokens: 8 };

let sent = [];
let model = { model: 'qwen4-35b-a3b', variant: 'q4', context: 32768 };
let downloaded = [{ model: 'qwen4-35b-a3b', variant: 'q4' }];
let ctxSetting;
const keys = new ApiKeyStore(() => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-test-keys-')), 'keys.json'));
const KEY = keys.create('test').key;
let script = () => [];
const api = new ApiServer((m) => {
  sent.push(m);
  if (m.type === 'generate') for (const e of script(m)) setImmediate(() => api.engineMessage({ id: m.id, ...e }));
  return true;
}, () => model, {
  keys,
  context: () => ctxSetting,
  listModels: async () => downloaded,
});
let base = '';

// Port 0 lets the system pick a free one.
const ready = api.start(0).then(() => {
  base = `http://127.0.0.1:${api.server.address().port}`;
});
after(() => api.stop());
beforeEach(async () => {
  await ready;
  sent = [];
  ctxSetting = undefined;
});

const post = (body, headers = {}) => fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}`, ...headers }, body: JSON.stringify(body) });
const ask = (extra = {}) => ({ model: 'qwen4-35b-a3b', messages: [{ role: 'user', content: 'Hi' }], ...extra });
const events = async (res) => (await res.text()).split('\n\n').filter((l) => l.startsWith('data: ')).map((l) => (l === 'data: [DONE]' ? 'DONE' : JSON.parse(l.slice(6))));

test('answers a plain chat and reports usage', async () => {
  script = () => [{ type: 'gen_start' }, { type: 'tokens', text: 'Hel' }, { type: 'tokens', text: 'lo' }, { type: 'done', stats: STATS, calls: [] }];
  const r = await (await post(ask())).json();
  assert.equal(r.choices[0].message.content, 'Hello');
  assert.equal(r.choices[0].finish_reason, 'stop');
  assert.equal(r.model, 'qwen4-35b-a3b');
  assert.deepEqual(r.usage, { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, prompt_tokens_details: { cached_tokens: 8 } });
  assert.equal(sent[0].api, true);
  assert.equal(sent[0].context, 32768);
  assert.equal(sent[0].tools, undefined);
});

test('streams thinking, text and tool calls', async () => {
  script = () => [
    { type: 'gen_start' },
    { type: 'tokens', text: 'plan', think: true },
    { type: 'tokens', text: 'Writing.' },
    { type: 'tool_prep', state: 'start' },
    { type: 'done', stats: STATS, calls: [{ name: 'write', args: { path: '42', lines: '3', tags: '["a"]' } }] },
  ];
  const list = await events(await post(ask({ stream: true, stream_options: { include_usage: true }, tools: [TOOL] })));
  assert.equal(list.at(-1), 'DONE');
  assert.equal(list.at(-2).usage.total_tokens, 14);
  const deltas = list.slice(0, -2).map((e) => e.choices[0]);
  assert.equal(deltas.map((d) => d.delta.reasoning_content ?? '').join(''), 'plan');
  assert.equal(deltas.map((d) => d.delta.content ?? '').join(''), 'Writing.');
  const [call] = deltas.find((d) => d.delta.tool_calls).delta.tool_calls;
  assert.equal(call.index, 0);
  assert.match(call.id, /^call_/);
  assert.deepEqual(JSON.parse(call.function.arguments), { path: '42', lines: 3, tags: ['a'] });
  assert.equal(deltas.at(-1).finish_reason, 'tool_calls');
});

test('hands the client tools and history to the engine', async () => {
  script = () => [{ type: 'done', stats: STATS, calls: [] }];
  const call = (id, path) => ({ id, type: 'function', function: { name: 'write', arguments: JSON.stringify({ path, lines: 2, tags: ['x', 'y'] }) } });
  await post(ask({
    tools: [TOOL],
    reasoning_effort: 'low',
    messages: [
      { role: 'developer', content: 'Be brief.' },
      { role: 'user', content: [{ type: 'text', text: 'Go \ud800' }] },
      { role: 'assistant', content: null, tool_calls: [call('a', '1.txt'), call('b', '2.txt')] },
      { role: 'tool', tool_call_id: 'b', content: 'second' },
      { role: 'tool', tool_call_id: 'a', content: 'first' },
    ],
  }));
  const m = JSON.parse(JSON.stringify(sent[0]));
  assert.equal(m.effort, 'low');
  assert.equal(m.tools, `${pyJson(TOOL)}\n`);
  assert.ok(m.tools.startsWith('{"type": "function", "function": {"name": "write", "description": '));
  assert.deepEqual(m.messages, [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Go \ufffd' },
    { role: 'assistant', content: '', tool_calls: [{ name: 'write', args: { path: '1.txt', lines: '2', tags: '["x", "y"]' } }, { name: 'write', args: { path: '2.txt', lines: '2', tags: '["x", "y"]' } }] },
    { role: 'tool', content: 'first' },
    { role: 'tool', content: 'second' },
  ]);
});

test('cuts at a stop string that arrives in pieces', async () => {
  script = (m) => {
    if (m.type !== 'generate') return [];
    return [{ type: 'gen_start' }, { type: 'tokens', text: 'one EN' }, { type: 'tokens', text: 'D two' }, { type: 'done', cancelled: true, stats: STATS, calls: [] }];
  };
  const r = await (await post(ask({ stop: 'END' }))).json();
  assert.equal(r.choices[0].message.content, 'one ');
  assert.equal(r.choices[0].finish_reason, 'stop');
  assert.equal(sent[1].type, 'cancel');
  assert.deepEqual(untilStop('abc', ['cd']), { send: 'ab', keep: 'c', hit: false });
});

test('answers one request at a time', async () => {
  script = () => [];
  const first = post(ask());
  const second = post(ask());
  const until = async (n) => { while (sent.length < n) await new Promise((r) => setTimeout(r, 5)); };
  await until(1);
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(sent.length, 1);
  api.engineMessage({ type: 'done', id: sent[0].id, stats: STATS, calls: [] });
  await until(2);
  api.engineMessage({ type: 'done', id: sent[1].id, stats: STATS, calls: [] });
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});

test('cancels the engine when the client hangs up, then goes on', async () => {
  script = () => [{ type: 'gen_start' }];
  const stop = new AbortController();
  const res = await fetch(`${base}/v1/chat/completions`, { method: 'POST', signal: stop.signal, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${KEY}` }, body: JSON.stringify(ask({ stream: true })) });
  assert.equal(res.status, 200);
  stop.abort();
  while (!sent.some((m) => m.type === 'cancel')) await new Promise((r) => setTimeout(r, 5));
  api.engineMessage({ type: 'done', id: sent[0].id, cancelled: true });
  script = () => [{ type: 'done', stats: STATS, calls: [] }];
  assert.equal((await post(ask())).status, 200);
});

test('reports engine errors, and a full context the way agents expect it', async () => {
  script = () => [{ type: 'error', message: 'This chat is 9 tokens long, which is more than the context length of 5 tokens.' }];
  const long = await post(ask());
  assert.equal(long.status, 400);
  assert.equal((await long.json()).error.code, 'context_length_exceeded');
  script = () => [];
  const cut = post(ask());
  while (!sent[1]) await new Promise((r) => setTimeout(r, 5));
  api.engineStopped();
  assert.equal((await cut).status, 500);
  const old = model;
  const oldDownloaded = downloaded;
  model = null;
  downloaded = [];
  // A requested model that is not downloaded is a 404; with no model
  // requested and nothing loaded, the API cannot answer (503).
  assert.equal((await post(ask())).status, 404);
  const unasked = ask();
  delete unasked.model;
  assert.equal((await post(unasked)).status, 503);
  assert.deepEqual((await (await fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${KEY}` } })).json()).data, []);
  model = old;
  downloaded = oldDownloaded;
  assert.equal((await (await fetch(`${base}/v1/models`, { headers: { Authorization: `Bearer ${KEY}` } })).json()).data[0].id, 'qwen4-35b-a3b');
});

test('turns away web pages and other hosts', async () => {
  const get = (headers) => new Promise((resolve) => http.get(`${base}/v1/models`, { headers: { Authorization: `Bearer ${KEY}`, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); }));
  assert.equal(await get({ Host: 'evil.example' }), 403);
  assert.equal(await get({ Origin: 'https://evil.example' }), 403);
  assert.equal(await get({ Origin: 'null' }), 403);
  assert.equal(await get({ Origin: 'http://localhost:3000' }), 200);
  const text = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { Authorization: `Bearer ${KEY}` }, body: JSON.stringify(ask()) });
  assert.equal(text.status, 415);
  assert.equal(sent.length, 0);
});

test('refuses what it cannot do instead of ignoring it', () => {
  for (const bad of [{ n: 2 }, { response_format: { type: 'json_object' } }, { temperature: 3 }, { reasoning_effort: 'toString' }, { messages: [] }, { messages: [{ role: 'user', content: [{ type: 'image_url' }] }] }]) assert.throws(() => readChat(ask(bad)), undefined, JSON.stringify(bad));
  assert.equal(readChat(ask({ tools: [TOOL], tool_choice: 'none' })).toolText, '');
  // 'required' behaves as 'auto'; a named choice offers only that tool.
  assert.notEqual(readChat(ask({ tools: [TOOL], tool_choice: 'required' })).toolText, '');
  assert.equal(readChat(ask({ tools: [TOOL], tool_choice: { type: 'function', function: { name: 'write' } } })).toolText, `${pyJson(TOOL)}\n`);
  assert.throws(() => readChat(ask({ tools: [TOOL], tool_choice: { type: 'function', function: { name: 'nope' } } })));
});

test('types arguments by the schema and never guesses', () => {
  const props = { s: { type: 'string' }, n: { type: ['integer', 'null'] }, b: { type: 'boolean' }, o: { type: 'object' }, any: {}, u: { anyOf: [{ type: 'string' }, { type: 'null' }] } };
  assert.deepEqual(typedArgs(props, { s: '1', n: 'null', b: 'True', o: '{"a": 1}', any: '7', u: 'null', x: '9' }), { s: '1', n: null, b: true, o: { a: 1 }, any: '7', u: null, x: '9' });
  assert.deepEqual(typedArgs(props, { o: '{broken' }), { o: '{broken' });
});

test('requires a valid API key on /v1, health stays open', async () => {
  const noKey = await fetch(`${base}/v1/chat/completions`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ask()) });
  assert.equal(noKey.status, 401);
  assert.equal((await noKey.json()).error.code, 'invalid_api_key');
  const badKey = await fetch(`${base}/v1/models`, { headers: { Authorization: 'Bearer lmx_nope_nope_nope' } });
  assert.equal(badKey.status, 401);
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal(sent.length, 0);
});

test('an unknown requested model is a 404 naming the model', async () => {
  const r = await post(ask({ model: 'no-such-model' }));
  assert.equal(r.status, 404);
  const body = await r.json();
  assert.equal(body.error.code, 'model_not_found');
  assert.equal(sent.length, 0);
});

test('the context setting reaches the engine message', async () => {
  ctxSetting = 65536;
  script = () => [{ type: 'done', stats: STATS, calls: [] }];
  assert.equal((await post(ask())).status, 200);
  assert.equal(sent[0].context, 65536);
});
