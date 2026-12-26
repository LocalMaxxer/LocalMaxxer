const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const processApi = require('node:child_process');
const { Llama } = require('../dist/main/llama');

const parameters = { type: 'object', properties: { path: { type: 'string' }, limit: { type: 'integer' } }, required: ['path'] };
const tools = [{ type: 'function', function: { name: 'read', description: 'Read a file', parameters } }];
const chat = { type: 'generate', id: 'a', model: 'hf-test', variant: 'q4', messages: [{ role: 'user', content: 'Read the notes' }], agent: { workspace: 'work', bypass: false }, plain: false };

function stream(deltas, reason) {
  const parts = [...deltas.map((delta) => ({ delta })), { delta: {}, finish_reason: reason }];
  return parts.map((part) => 'data: ' + JSON.stringify({ choices: [part] }) + '\n\n').join('') + 'data: [DONE]\n\n';
}

function call(name = 'read', args = '{"path":"notes.txt","limit":2}', reason = 'tool_calls') {
  return stream([
    { tool_calls: [{ index: 0, id: 'call1', type: 'function', function: { name, arguments: args.slice(0, 12) } }] },
    { tool_calls: [{ index: 0, function: { arguments: args.slice(12) } }] },
  ], reason);
}

function setup(t, replies, hold = false) {
  const requests = [], sent = [], events = [];
  const bus = new EventEmitter();
  const spawn = t.mock.method(processApi, 'spawn', () => new EventEmitter());
  t.mock.method(global, 'fetch', async (_, opts) => {
    if (!opts.body) {
      const args = spawn.mock.calls[0].arguments[1];
      return Response.json({ data: [{ id: args[args.indexOf('--alias') + 1] }] });
    }
    requests.push(JSON.parse(opts.body));
    return new Response(replies.shift() ?? stream([{ content: 'Finished' }], 'stop'));
  });
  const llama = new Llama(() => 'llama-server', () => 'model.gguf', (m) => {
    events.push(m);
    if (m.type === 'done' || m.type === 'error') bus.emit('end', m);
  }, async () => ({ tools: true }), undefined, (m) => {
    sent.push(m);
    if (m.type === 'gguf_agent') queueMicrotask(() => llama.engineMessage({ type: 'gguf_ready', id: m.id, system: 'Read notes', tools }));
    if (m.type === 'gguf_tool') {
      bus.emit('tool', m);
      if (!hold) queueMicrotask(() => llama.engineMessage({ type: 'tool_result', id: m.id, call: m.call, ok: true, model: 'Two notes' }));
    }
    return true;
  });
  t.after(() => llama.stop());
  const run = async (opts = {}) => {
    const end = once(bus, 'end');
    llama.send({ ...chat, ...opts });
    return (await end)[0];
  };
  return { llama, requests, sent, events, bus, run };
}

test('GGUF joins streamed tool arguments and returns the engine result to the model', { timeout: 5000 }, async (t) => {
  const { requests, sent, events, run } = setup(t, [call()]);
  assert.equal((await run()).type, 'done');
  assert.deepEqual(sent.map((m) => m.type), ['gguf_agent', 'gguf_tool', 'cancel']);
  assert.equal(sent[1].id, chat.id);
  assert.ok(sent[1].call);
  assert.equal(sent[1].name, 'read');
  assert.deepEqual({ ...sent[1].args }, { path: 'notes.txt', limit: '2' });
  assert.deepEqual(requests[0].tools, tools);
  assert.equal(requests.length, 2);
  const [assistant, result] = requests[1].messages.slice(-2);
  assert.equal(assistant.tool_calls[0].function.name, 'read');
  assert.equal(result.role, 'tool');
  assert.ok(result.tool_call_id && result.tool_call_id === assistant.tool_calls[0].id);
  assert.equal(result.content, 'Two notes');
  assert.equal(events.filter((m) => m.type === 'tokens').map((m) => m.text).join(''), 'Finished');
});

test('GGUF history pairs tool results without running old calls again', { timeout: 5000 }, async (t) => {
  const { requests, sent, run } = setup(t, []);
  const messages = [...chat.messages, { role: 'assistant', content: '', tool_calls: [{ name: 'read', args: { path: 'old.txt' } }] }, { role: 'tool', content: 'Old result' }, { role: 'user', content: 'Summarize it' }];
  assert.equal((await run({ messages })).type, 'done');
  assert.ok(!sent.some((m) => m.type === 'gguf_tool'));
  const [assistant, result] = requests[0].messages.slice(-3);
  assert.deepEqual(JSON.parse(assistant.tool_calls[0].function.arguments), { path: 'old.txt' });
  assert.ok(result.tool_call_id && result.tool_call_id === assistant.tool_calls[0].id);
  assert.equal(result.content, 'Old result');
});

test('Turning tools off keeps their results out of user messages', { timeout: 5000 }, async (t) => {
  const { requests, sent, run } = setup(t, []);
  const messages = [...chat.messages,
    { role: 'assistant', content: '', tool_calls: [{ name: 'read', args: { path: 'notes.txt' } }] },
    { role: 'tool', content: 'Old result' }, { role: 'assistant', content: 'My answer' }, { role: 'user', content: 'Continue' },
  ];
  await run({ messages, plain: true });
  assert.deepEqual(requests[0].messages, [messages[0], { role: 'assistant', content: '[Tool result]\nOld result\n\nMy answer' }, messages[4]]);
  assert.equal(sent.length, 0);
});

test('GGUF runs a complete batch in call order even if deltas arrive out of order', { timeout: 5000 }, async (t) => {
  const batch = stream([{ tool_calls: [
    { index: 1, function: { name: 'read', arguments: '{"path":"second"}' } },
    { index: 0, function: { name: 'read', arguments: '{"path":"first"}' } },
  ] }], 'tool_calls');
  const { sent, run } = setup(t, [batch]);
  assert.equal((await run()).type, 'done');
  assert.deepEqual(sent.filter((m) => m.type === 'gguf_tool').map((m) => m.args.path), ['first', 'second']);
});

test('Cancelling a pending GGUF tool releases the chat and ignores late results', { timeout: 5000 }, async (t) => {
  const { llama, bus, sent, requests, run } = setup(t, [call()], true);
  const tool = once(bus, 'tool');
  const end = run();
  const [{ id, call: cid }] = await tool;
  const delegated = { type: 'tool_exec', id, call: cid, name: 'read' };
  assert.equal(llama.engineMessage(delegated), false);
  llama.send({ type: 'cancel', id });
  assert.equal((await end).cancelled, true);
  assert.ok(!llama.busy && sent.some((m) => m.type === 'cancel' && m.id === id));
  assert.equal(llama.engineMessage(delegated), true);
  assert.equal(llama.engineMessage({ ...delegated, call: 'native.0.0' }), false);
  assert.equal(llama.engineMessage({ type: 'tool_result', id, call: cid, ok: true, model: 'Late' }), true);
  assert.equal((await run({ id: 'b' })).type, 'done');
  assert.equal(requests.length, 2);
});

test('API, plain chat and summaries cannot start a GGUF agent', { timeout: 5000 }, async (t) => {
  const { requests, sent, run } = setup(t, [call(), call(), call(), call()]);
  for (const opts of [{ api: true }, { plain: true }, { summary: true }, { agent: undefined }]) await run(opts);
  assert.ok(!sent.some((m) => m.type === 'gguf_agent' || m.type === 'gguf_tool'));
  assert.equal(requests.length, 4);
  assert.ok(requests.every((r) => !r.tools));
});

test('Malformed, unknown and truncated GGUF calls never reach the engine', { timeout: 5000 }, async (t) => {
  const replies = [];
  const { sent, run } = setup(t, replies);
  const batch = stream([{ tool_calls: [
    { index: 0, id: 'first', function: { name: 'read', arguments: '{"path":"file"}' } },
    { index: 1, id: 'second', function: { name: 'read', arguments: '{"path":"file","limit":1.5}' } },
  ] }], 'tool_calls');
  const missing = stream([{ tool_calls: [{ index: 1, function: { name: 'read', arguments: '{"path":"file"}' } }] }], 'tool_calls');
  for (const reply of [batch, missing, call(['read']), call('read', '{'), call('read', '{}'), call('read', '{"path":false}'), call('other'), call('read', '{"path":"file"}', 'length')]) {
    replies.push(reply);
    assert.equal((await run()).type, 'error');
    assert.equal(replies.length, 0);
  }
  assert.ok(!sent.some((m) => m.type === 'gguf_tool'));
});

const { LMX_TEST_ENGINE } = process.env;
test('The Rust agent asks before writing and editing files for GGUF chat', { skip: !LMX_TEST_ENGINE, timeout: 30000 }, async (t) => {
  const { mkdtemp, readFile, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const { join } = require('node:path');
  const { EngineProcess } = require('../dist/main/engine');
  const { ToolAgent } = require('../dist/main/llamaTools');
  const workspace = await mkdtemp(join(tmpdir(), 'lmx-tools-'));
  const engine = new EngineProcess(LMX_TEST_ENGINE, { LMX_MODELS: workspace });
  const agent = new ToolAgent('test', (msg) => engine.send(msg));
  t.after(async () => {
    agent.stop();
    engine.stop();
    await rm(workspace, { recursive: true, force: true });
  });
  const asks = [];
  engine.on('message', (m) => {
    agent.message(m);
    if (m.type === 'tool_ask') {
      asks.push(m.call);
      engine.send({ type: 'tool_decision', id: m.id, call: m.call, allow: m.call !== 'deny' });
    }
  });
  engine.start();
  await agent.start({ workspace, bypass: false }, 8192);
  const path = 'notes.txt';
  assert.equal((await agent.run('save', 'write', { path, content: 'blue' })).ok, true);
  assert.match((await agent.run('read', 'read', { path })).model, /blue/);
  assert.equal((await agent.run('change', 'edit', { path, old: 'blue', new: 'green' })).ok, true);
  assert.equal((await agent.run('deny', 'write', { path, content: 'red' })).denied, true);
  assert.equal(await readFile(join(workspace, path), 'utf8'), 'green');
  assert.deepEqual(asks, ['save', 'change', 'deny']);
});
