'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test, beforeEach, afterEach } = require('node:test');
const { addToOpencode } = require('../dist/main/opencode.js');

const URL = 'http://127.0.0.1:8787/v1';
const QWEN = 'qwen4-35b-a3b';
const LFM = 'lfm2.5-8b-a1b';
const DEEP = 'deepseek-v4.1-flash';
let dir;

beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-opencode-'))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const file = () => path.join(dir, 'opencode.json');
const read = () => JSON.parse(fs.readFileSync(file(), 'utf8'));
const add = (context, ids = [QWEN, LFM, DEEP]) => {
  const r = addToOpencode(URL, ids, dir, context);
  assert.equal(r.ok, true, r.message);
  return r.changed;
};
const limits = () => Object.values(read().provider.localmaxxer.models).map((m) => [m.limit.context, m.limit.output]);

test('the usual context is written when none is given', () => {
  assert.equal(add(), true);
  assert.deepEqual(limits(), [[32768, 8192], [32768, 8192], [16384, 8192]]);
  assert.equal(add(), false);
});

test('the context of the running API is written, as far as the model allows', () => {
  add(262144);
  assert.deepEqual(limits(), [[262144, 8192], [128000, 8192], [16384, 8192]]);
  fs.rmSync(file());
  add(4096);
  assert.deepEqual(limits(), [[4096, 2048], [4096, 2048], [4096, 2048]]);
});

test('another context changes only that number', () => {
  add(undefined, [QWEN]);
  const mine = read();
  Object.assign(mine.provider.localmaxxer.models[QWEN], { name: 'My Qwen', limit: { context: 32768, output: 1000 } });
  mine.theme = 'x';
  fs.writeFileSync(file(), JSON.stringify(mine, null, 4));
  assert.equal(add(undefined, [QWEN]), false);
  assert.equal(add(65536, [QWEN]), true);
  mine.provider.localmaxxer.models[QWEN].limit.context = 65536;
  assert.equal(fs.readFileSync(file(), 'utf8'), JSON.stringify(mine, null, 4));
  assert.equal(add(65536, [QWEN]), false);
});

test('the providers form is updated too', () => {
  fs.writeFileSync(file(), JSON.stringify({ providers: { localmaxxer: { settings: { baseURL: URL }, models: { [QWEN]: { limit: { context: 32768, output: 1 } }, [LFM]: { name: 'no limit' } } } } }));
  add(65536);
  const { models } = read().providers.localmaxxer;
  assert.deepEqual([models[QWEN], models[LFM], models[DEEP].limit], [{ limit: { context: 65536, output: 1 } }, { name: 'no limit' }, { context: 16384, output: 8192 }]);
});
