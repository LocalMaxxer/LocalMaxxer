'use strict';
const assert = require('node:assert/strict');
const { fork, spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { test, beforeEach, afterEach } = require('node:test');
const { ApiServer } = require('../dist/main/apiServer.js');
const { Control, controlPath, createCore, openControl } = require('../dist/main/control.js');
const { SettingsStore, cleanPrefs, defaultModelsDir, userDataDir } = require('../dist/main/settings.js');

const posix = { skip: process.platform === 'win32' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let dir;
let apps = [];
let links = [];
let servers = [];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-test-'));
  Object.assign(process.env, { LMX_PROFILE: path.join(dir, 'profile'), LMX_MODELS: path.join(dir, 'models'), LMX_ENGINE: path.join(__dirname, 'support', 'engine.js'), FAKE_LOG: path.join(dir, 'engine.log') });
  delete process.env.LMX_API_PORT;
  fs.mkdirSync(process.env.LMX_PROFILE);
});

afterEach(async () => {
  for (const l of links.splice(0)) await l.close();
  for (const s of servers.splice(0)) s.close();
  for (const a of apps.splice(0)) a.child.kill('SIGKILL');
  for (const r of runs()) {
    try {
      process.kill(r.pid, 'SIGKILL');
    } catch {
    }
  }
  await sleep(50);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const file = (name) => path.join(process.env.LMX_PROFILE, name);
const stored = () => JSON.parse(fs.readFileSync(file('settings.json'), 'utf8'));
const runs = (kind) => (fs.existsSync(process.env.FAKE_LOG) ? fs.readFileSync(process.env.FAKE_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => !kind || r.args[0] === kind) : []);
const lives = (pid) => {
  try {
    process.kill(pid, 0);
    return !/^\d+ \(.*\) Z/.test(fs.existsSync(`/proc/${pid}/stat`) ? fs.readFileSync(`/proc/${pid}/stat`, 'utf8') : '');
  } catch {
    return false;
  }
};
async function until(what, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const r = await what();
    if (r) return r;
    assert.ok(Date.now() < end, 'waited too long');
    await sleep(30);
  }
}

async function link(opts) {
  const l = await openControl(opts);
  links.push(l);
  return l;
}

async function app(env = {}) {
  const child = fork(path.join(__dirname, 'support', 'app.js'), { env: { ...process.env, ...env } });
  let seq = 0;
  const [first] = await once(child, 'message');
  const a = {
    child,
    owned: first.ready,
    do: (what, value) => new Promise((resolve, reject) => {
      const id = ++seq;
      const hear = (m) => {
        if (m.id !== id) return;
        child.off('message', hear);
        if (m.error) reject(new Error(m.error));
        else resolve(m.result);
      };
      child.on('message', hear);
      child.send({ id, what, value });
    }),
    quit: async () => {
      const gone = once(child, 'exit');
      await a.do('quit');
      await gone;
    },
  };
  apps.push(a);
  return a;
}

async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close();
  await once(s, 'close');
  return port;
}

function tiny() {
  fs.writeFileSync(file('catalog.json'), JSON.stringify([{ model: 'tiny', id: 'q4', label: 'Tiny', note: '', repo: 'a/b', revision: 'x', dir: 'q4', files: [{ path: 'tiny.gguf', bytes: 10, sha256: 'a'.repeat(64) }] }]));
}

function downloaded(model = 'tiny', dirName = 'q4', name = 'tiny.gguf', sha256 = 'a'.repeat(64)) {
  const at = path.join(process.env.LMX_MODELS, model, dirName);
  fs.mkdirSync(at, { recursive: true });
  fs.writeFileSync(path.join(at, name), '0123456789');
  fs.writeFileSync(path.join(at, 'manifest.json'), JSON.stringify({ repo: 'a/b', revision: 'x', files: [{ file: name, bytes: 10, sha256 }] }));
}

test('folders follow the environment', () => {
  assert.equal(userDataDir(), process.env.LMX_PROFILE);
  assert.equal(defaultModelsDir(false), process.env.LMX_MODELS);
  if (process.platform !== 'linux') return;
  const { XDG_DATA_HOME } = process.env;
  process.env.XDG_DATA_HOME = '/data';
  assert.equal(defaultModelsDir(true), '/data/LocalMaxxer/models');
  if (XDG_DATA_HOME === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = XDG_DATA_HOME;
});

test('settings are replaced in one step and keep keys this version does not know', () => {
  fs.writeFileSync(file('settings.json'), JSON.stringify({ later: { a: 1 }, maxSpeed: false }));
  const s = new SettingsStore(() => file('settings.json'), { modelsDir: () => '/m', agentWorkspace: () => '/w' });
  s.load();
  const inode = fs.statSync(file('settings.json')).ino;
  s.patch({ modelsDir: '/models' });
  assert.deepEqual(stored(), { later: { a: 1 }, maxSpeed: false, modelsDir: '/models' });
  assert.notEqual(fs.statSync(file('settings.json')).ino, inode);
  assert.match(fs.readFileSync(file('settings.json'), 'utf8'), /^ {2}"modelsDir": "\/models"/m);
  assert.deepEqual(fs.readdirSync(process.env.LMX_PROFILE), ['settings.json']);
});

test('a damaged settings file is kept as a copy', async () => {
  fs.writeFileSync(file('settings.json'), '{"modelsDir": "/precious", ');
  const l = await link();
  await l.run('settings.list', {});
  assert.equal(fs.readdirSync(process.env.LMX_PROFILE).length, 1);
  await l.run('settings.set', { key: 'maxSpeed', value: 'off' });
  assert.equal(stored().maxSpeed, false);
  const copy = fs.readdirSync(process.env.LMX_PROFILE).find((n) => n.startsWith('settings.damaged-'));
  assert.equal(fs.readFileSync(file(copy), 'utf8'), '{"modelsDir": "/precious", ');
});

test('only shared preferences are taken from the window', () => {
  assert.deepEqual(cleanPrefs({ model: 'a', 'variant.a': 'b', permMode: 'bypass', chats: [], context: 5, theme: 'light', micId: 'x' }), { model: 'a', 'variant.a': 'b', theme: 'light' });
});

test('settings are checked, stored and reset without the app', async () => {
  const l = await link();
  assert.equal(l.app, false);
  assert.equal((await l.run('settings.set', { key: 'context', value: '65536' })).value, 65536);
  assert.equal((await l.run('settings.set', { key: 'localApiPort', value: 9000 })).value, 9000);
  await l.run('settings.set', { key: 'effort', value: 'high' });
  assert.deepEqual(stored(), { prefs: { context: 65536, effort: 'high', thinking: true }, localApiPort: 9000 });
  assert.equal((await l.run('settings.reset', { key: 'context' })).value, 32768);
  assert.equal(stored().prefs.context, 32768);
  await l.run('settings.reset', { key: 'localApiPort' });
  assert.equal('localApiPort' in stored(), false);
  await assert.rejects(l.run('settings.set', { key: 'context', value: 5 }), /context must be one of 4096/);
  await assert.rejects(l.run('settings.set', { key: 'permMode', value: 'bypass' }), /no setting called "permMode"/);
  await assert.rejects(l.run('settings.set', { key: 'modelsDir', value: '/no/such/folder' }), /no folder/);
  await assert.rejects(l.run('models.use', { model: 'nope' }), /no model called "nope"/);
  assert.equal(fs.existsSync(controlPath(process.env.LMX_PROFILE)), false);
});

test('two processes change settings at the same time without loss', async () => {
  const start = (...args) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'support', 'change.js'), ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
    return once(p, 'exit');
  };
  const codes = await Promise.all([start('a', '20'), start('b', '20'), start('a', '20'), start('b', '20')]);
  assert.deepEqual(codes.map((c) => c[0]), [0, 0, 0, 0]);
  assert.deepEqual(stored().prefs, { idleMins: 60, theme: 'light', voiceLang: 'de', videoSound: 'off', effort: 'high', thinking: true });
});

test('a change through the running app survives a later save of the app', async () => {
  const a = await app();
  assert.equal(a.owned, true);
  const l = await link();
  assert.equal(l.app, true);
  if (process.platform !== 'win32') assert.equal(fs.statSync(controlPath(process.env.LMX_PROFILE)).mode & 0o777, 0o600);
  await l.run('settings.set', { key: 'agentSearch', value: 'brave' });
  await l.run('settings.set', { key: 'theme', value: 'light' });
  assert.deepEqual((await a.do('told')).map((m) => m.type), ['settings', 'prefs']);
  await a.do('patch', { agentBrowser: 'visible', prefs: { idleMins: 5 } });
  assert.deepEqual(stored(), { agentSearch: 'brave', prefs: { theme: 'light', idleMins: 5 }, agentBrowser: 'visible' });
  assert.deepEqual(await a.do('data'), stored());
  assert.equal((await l.run('status', {})).app, true);
  await a.do('busy', 'Busy now.');
  await assert.rejects(l.run('settings.set', { key: 'maxSpeed', value: false }), /Busy now/);
  await a.quit();
  await until(() => !l.app);
  await l.run('settings.set', { key: 'theme', value: 'dark' });
  assert.equal(l.app, false);
  assert.equal(stored().prefs.theme, 'dark');
});

test('an open link notices that the app has started', async () => {
  const l = await link();
  await l.run('settings.set', { key: 'theme', value: 'light' });
  const a = await app();
  assert.equal((await a.do('data')).prefs.theme, 'light');
  await l.run('settings.set', { key: 'theme', value: 'dark' });
  assert.equal(l.app, true);
  assert.equal((await a.do('data')).prefs.theme, 'dark');
});

test('a socket left by a crash does not block anyone', posix, async () => {
  const a = await app();
  a.child.kill('SIGKILL');
  await once(a.child, 'exit');
  assert.equal(fs.existsSync(controlPath(process.env.LMX_PROFILE)), true);
  const some = await Promise.all([link(), link(), link()]);
  await Promise.all(some.map((l, i) => l.run('settings.set', { key: ['theme', 'voiceLang', 'idleMins'][i], value: ['light', 'de', 5][i] })));
  assert.deepEqual(stored().prefs, { theme: 'light', voiceLang: 'de', idleMins: 5 });
  assert.equal((await app()).owned, true);
});

test('a second command waits, and the app starts even if one holds on', posix, async () => {
  const sock = controlPath(process.env.LMX_PROFILE);
  const other = net.createServer((s) => s.write('{"localmaxxer":1,"app":false}\n')).listen(sock);
  await once(other, 'listening');
  const l = await link({ waitMs: 200 });
  await assert.rejects(l.run('settings.set', { key: 'theme', value: 'light' }), /Another lmx command/);
  const a = await app({ APP_WAIT: '200' });
  assert.equal(a.owned, false);
  other.close();
  await until(() => a.do('late'));
  await until(async () => (await link()).app);
});

test('a deep folder gets a short socket path', posix, () => {
  const deep = controlPath(path.join(dir, 'x'.repeat(120)));
  assert.ok(Buffer.byteLength(deep) < 100 && deep.startsWith(os.tmpdir()), deep);
});

test('requests that are not valid are refused', async () => {
  await app();
  const talk = async (text) => {
    const s = net.connect(controlPath(process.env.LMX_PROFILE));
    let got = '';
    s.on('data', (d) => (got += d));
    s.on('error', () => {});
    await once(s, 'connect');
    s.write(text);
    await until(() => got.trim().split('\n').length > 1);
    s.destroy();
    return JSON.parse(got.trim().split('\n')[1]);
  };
  assert.match((await talk('{"id":1,"op":"wipe","args":{}}\n')).error, /does not know the request "wipe"/);
  assert.match((await talk('{"id":1,"op":"constructor","args":{}}\n')).error, /does not know/);
  assert.match((await talk('{"id":1,"op":"settings.set","args":{"key":"theme","value":{}}}\n')).error, /"value" is not valid/);
  assert.match((await talk('{"id":1,"op":"settings.set","args":{"key":"theme"}}\n')).error, /needs "value"/);
  assert.match((await talk('{"id":1,"op":"status","args":{"x":1}}\n')).error, /does not take "x"/);
  assert.match((await talk('{"id":1,"op":"api.start","args":{"port":70000}}\n')).error, /port must be/);
  assert.match((await talk('nonsense\n')).error, /not valid JSON/);
  assert.match((await talk('null\n')).error, /not a request/);
  assert.match((await talk('x'.repeat(70_000))).error, /too long/);
  assert.equal((await talk('{"id":7,"op":"status","args":{}}\n')).id, 7);
});

test('a download that lmx starts is followed, taken over and never started twice', posix, async () => {
  tiny();
  const l = await link();
  const s = await l.run('download.start', { model: 'tiny', variant: 'q4' });
  assert.ok(['checking', 'downloading'].includes(s.status), s.status);
  assert.equal(runs('download')[0].node, null);
  await until(async () => (await l.watch('tiny', 'q4')).status === 'downloading');
  const second = await link();
  await second.run('download.start', { model: 'tiny', variant: 'q4' });
  assert.equal((await second.run('status', {})).downloads.length, 1);
  await assert.rejects(second.run('settings.set', { key: 'modelsDir', value: dir }), /Pause downloads/);
  const a = await app();
  await until(async () => (await a.do('downloads')).find((d) => d.model === 'tiny').status === 'downloading');
  await l.run('download.start', { model: 'tiny', variant: 'q4' });
  assert.equal((await l.watch('tiny', 'q4')).status, 'downloading');
  await a.quit();
  assert.equal(runs('download').length, 1);
  const { pid } = runs('download')[0];
  assert.equal(lives(pid), true);
  await l.run('download.pause', { model: 'tiny', variant: 'q4' });
  await until(() => !lives(pid));
  assert.equal(fs.existsSync(file('downloader/tiny__q4.json')), false);
  await assert.rejects(l.run('download.pause', { model: 'tiny', variant: 'q4' }), /not being downloaded/);
  await assert.rejects(l.run('download.start', { model: 'tiny', variant: 'q9' }), /no version called "q9". It has: q4/);
});

test('models can be chosen and removed without the app', async () => {
  tiny();
  const l = await link();
  await assert.rejects(l.run('models.use', { model: 'tiny' }), /not downloaded yet/);
  downloaded();
  const row = await l.run('models.use', { model: 'tiny' });
  assert.deepEqual([row.model, row.variant, row.active, row.status], ['tiny', 'q4', true, 'done']);
  assert.deepEqual(stored().prefs, { model: 'tiny', 'variant.tiny': 'q4' });
  const st = await l.run('status', {});
  assert.deepEqual([st.model, st.variant], ['tiny', 'q4']);
  await l.run('models.remove', { model: 'tiny' });
  assert.equal(fs.existsSync(path.join(process.env.LMX_MODELS, 'tiny')), false);
  await assert.rejects(l.run('models.remove', { model: 'whisper' }), /is not on this computer/);
});

test('the API runs without the app, once, and can be stopped', posix, async () => {
  const port = await freePort();
  const l = await link();
  const on = await l.run('api.start', { port, context: 8192, idleMins: 0 });
  assert.deepEqual(on, { state: 'on', error: null, url: `http://127.0.0.1:${port}/v1`, note: null, port, owner: 'lmx', model: null, variant: null, context: 8192 });
  assert.equal(fs.existsSync(controlPath(process.env.LMX_PROFILE)), false);
  const [run] = runs('api');
  assert.deepEqual(run.args, ['api', '--port', String(port), '--context', '8192', '--idle-mins', '0']);
  assert.equal(run.models, process.env.LMX_MODELS);
  const other = await link();
  assert.equal((await other.run('api.start', {})).port, port);
  await assert.rejects(other.run('api.start', { port: port + 1 }), /already runs at .* with another port/);
  assert.equal(runs('api').length, 1);
  assert.equal((await other.run('status', {})).api.owner, 'lmx');
  assert.equal((await other.run('api.stop', {})).state, 'off');
  assert.equal(lives(run.pid), false);
  assert.equal(fs.existsSync(file('api.json')), false);
});

test('a taken port gives a clear error', posix, async () => {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  try {
    const l = await link();
    await assert.rejects(l.run('api.start', { port }), new RegExp(`Port ${port} is in use by another program.*--port`));
    assert.equal(fs.existsSync(file('api.json')), false);
    const a = await app();
    await assert.rejects(l.run('api.start', { port }), new RegExp(`Port ${port} is in use`));
    assert.equal(fs.existsSync(file('settings.json')) && stored().localApi === true, false);
    const other = await freePort();
    await l.run('settings.set', { key: 'localApiPort', value: other });
    await l.run('settings.set', { key: 'maxSpeed', value: false });
    assert.deepEqual([stored().localApiPort, stored().maxSpeed, runs('api').length], [other, false, 0]);
    await a.do('patch', { localApiPort: port });
    const moved = await a.do('switchApi', true);
    assert.equal(moved.state, 'on');
    assert.match(moved.note, new RegExp(`^Port ${port} is in use by another program, so the API runs on port`));
    assert.equal(moved.url, `http://127.0.0.1:${stored().localApiPort}/v1`);
    assert.notEqual(stored().localApiPort, port);
  } finally {
    s.close();
  }
});

test('the app takes over the API server of lmx, and its switch stops it', posix, async () => {
  const port = await freePort();
  const l = await link();
  await l.run('api.start', { port });
  const { pid } = runs('api')[0];
  const a = await app();
  const seen = await a.do('api');
  assert.deepEqual([seen.state, seen.url, seen.running.alone], ['on', `http://127.0.0.1:${port}/v1`, true]);
  await a.quit();
  assert.equal(lives(pid), true);
  const b = await app();
  assert.equal((await b.do('switchApi', true)).state, 'on');
  assert.equal(runs('api').length, 1);
  assert.equal((await b.do('switchApi', false)).state, 'off');
  await until(() => !lives(pid));
  const started = await l.run('api.start', { port });
  assert.deepEqual([started.owner, started.port, stored().localApi], ['app', port, true]);
  assert.ok(runs('api').at(-1).args.includes('--parent-pid'));
  assert.equal((await l.run('api.stop', {})).state, 'off');
  assert.equal(stored().localApi, false);
});

test('a reused pid is never stopped', posix, async () => {
  const bystander = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  try {
    fs.writeFileSync(file('api.json'), JSON.stringify({ pid: bystander.pid, port: 8787, mark: '1 lmx-engine api --port 8787' }));
    const l = await link();
    assert.equal((await l.run('status', {})).api.state, 'off');
    await l.run('api.stop', {});
    assert.equal(lives(bystander.pid), true);
    assert.equal(fs.existsSync(file('api.json')), false);
  } finally {
    bystander.kill('SIGKILL');
  }
});

/** Another command that has the files. */
async function holder() {
  const s = net.createServer((c) => c.on('error', () => {}).write('{"localmaxxer":1,"app":false}\n')).listen(controlPath(process.env.LMX_PROFILE));
  servers.push(s);
  await once(s, 'listening');
  return s;
}

const letGo = async (s) => {
  s.close();
  await once(s, 'close');
};

function two() {
  const v = (id, sha) => ({ model: 'tiny', id, label: id, note: '', repo: 'a/b', revision: 'x', dir: id, files: [{ path: 'tiny.gguf', bytes: 10, sha256: sha.repeat(64) }] });
  fs.writeFileSync(file('catalog.json'), JSON.stringify([v('q4', 'a'), v('q8', 'b')]));
  downloaded('tiny', 'q4');
  downloaded('tiny', 'q8', 'tiny.gguf', 'b'.repeat(64));
}

const after = (args, flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);

test('a request stopped while it waits changes nothing', posix, async () => {
  tiny();
  const port = await freePort();
  for (const [op, args] of [['api.start', { port }], ['download.start', { model: 'tiny', variant: 'q4' }], ['settings.set', { key: 'theme', value: 'light' }]]) {
    const s = await holder();
    const l = await link();
    const stop = new AbortController();
    const done = assert.rejects(l.run(op, args, undefined, stop.signal), (e) => e.name === 'AbortError', op);
    await sleep(150);
    stop.abort();
    await sleep(50);
    await letGo(s);
    await done;
  }
  await sleep(500);
  assert.deepEqual(runs(), []);
  assert.equal(fs.existsSync(file('settings.json')), false);
});

test('a start that is stopped leaves no server, whenever that happens', posix, async () => {
  const port = await freePort();
  const l = await link();
  const stop = new AbortController();
  const done = assert.rejects(l.run('api.start', { port }, undefined, stop.signal), { name: 'AbortError' });
  await until(() => runs('api').length);
  stop.abort();
  await done;
  await until(() => !lives(runs('api')[0].pid));
  assert.equal(fs.existsSync(file('api.json')), false);

  tiny();
  downloaded();
  const core = createCore(userDataDir, false);
  const mine = new Control(core, { app: true, engine: () => process.env.LMX_ENGINE, busy: () => null, unload: async () => {}, restartEngine: () => {}, tell: () => {} });
  const early = new AbortController();
  const peek = core.downloads.peek.bind(core.downloads);
  core.downloads.peek = (v) => (early.abort(), peek(v));
  await assert.rejects(mine.run('api.start', { port, model: 'tiny' }, undefined, early.signal), { name: 'AbortError' });
  assert.equal(core.api.status.state, 'off');
  assert.equal(runs('api').length, 1);
});

test('the API gets the chosen version of the model', posix, async () => {
  two();
  const port = await freePort();
  const l = await link();
  await l.run('models.use', { model: 'tiny', variant: 'q4' });
  const start = async (args) => {
    const on = await l.run('api.start', { port, ...args });
    const run = runs('api').at(-1).args;
    assert.deepEqual([after(run, '--model'), after(run, '--variant')], [on.model, on.variant]);
    return on;
  };
  assert.equal((await start({ model: 'tiny' })).variant, 'q4');
  assert.equal((await (await link()).run('status', {})).api.variant, 'q4');
  await assert.rejects(l.run('api.start', { model: 'tiny', variant: 'q8' }), /with another version/);
  await l.run('api.stop', {});
  assert.equal((await start({ model: 'tiny', variant: 'q8' })).variant, 'q8');
  await l.run('models.remove', { model: 'tiny', variant: 'q8' });
  const now = (await l.run('status', {})).api;
  assert.deepEqual([now.state, now.model, now.variant], ['on', 'tiny', 'q4']);
  await l.run('api.stop', {});
  await assert.rejects(l.run('api.start', { model: 'tiny', variant: 'q9' }), /no version called "q9"/);
  await assert.rejects(l.run('api.start', { model: 'qwen4-35b-a3b', variant: 'q8_0' }), /\(q8_0\) is not downloaded yet/);
  await assert.rejects(l.run('api.start', { variant: 'q4' }), /which model/);

  const a = await app();
  await a.do('patch', { localApiPort: port });
  assert.equal((await a.do('switchApi', true)).state, 'on');
  const { args } = runs('api').at(-1);
  assert.deepEqual([after(args, '--model'), after(args, '--variant')], ['tiny', 'q4']);
});

test('a taken port is refused before the working server stops', posix, async () => {
  const [first, second] = [await freePort(), await freePort()];
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  try {
    const a = await app();
    await a.do('patch', { localApiPort: first });
    await a.do('switchApi', true);
    const l = await link();
    await assert.rejects(l.run('settings.set', { key: 'localApiPort', value: port }), new RegExp(`was not changed. Port ${port} is in use`));
    assert.deepEqual([stored().localApiPort, (await a.do('api')).state, runs('api').length], [first, 'on', 1]);
    process.kill(runs('api')[0].pid, 'SIGKILL');
    await until(async () => (await a.do('api')).state === 'error');
    await assert.rejects(l.run('settings.set', { key: 'localApiPort', value: port }), /was not changed/);
    await l.run('settings.set', { key: 'localApiPort', value: second });
    const now = await a.do('api');
    assert.deepEqual([now.state, now.url], ['on', `http://127.0.0.1:${second}/v1`]);
  } finally {
    s.close();
  }
});

test('the folder of the agent can be seen but not changed', async () => {
  const l = await link();
  const no = async () => {
    await assert.rejects(l.run('settings.set', { key: 'agentWorkspace', value: dir }), /can only be changed in the app/);
    await assert.rejects(l.run('settings.reset', { key: 'agentWorkspace' }), /can only be changed in the app/);
    assert.deepEqual((await l.run('settings.list', {})).filter((s) => s.readOnly).map((s) => s.key), ['agentWorkspace']);
  };
  await no();
  const a = await app();
  await no();
  assert.equal(l.app, true);
  await a.do('patch', { agentWorkspace: dir });
  assert.equal((await l.run('settings.list', {})).find((s) => s.key === 'agentWorkspace').value, dir);
});

test('the app starts nothing before the files are its own', posix, async () => {
  tiny();
  fs.writeFileSync(file('settings.json'), JSON.stringify({ localApi: true, localApiPort: await freePort() }));
  fs.mkdirSync(file('downloader'));
  fs.writeFileSync(file('downloader/tiny__q4.json'), '{}');
  fs.utimesSync(file('downloader/tiny__q4.json'), 1, 1);
  const s = await holder();
  const a = await app({ APP_WAIT: '100' });
  assert.equal(a.owned, false);
  await sleep(500);
  assert.deepEqual(runs(), []);
  await letGo(s);
  await until(() => runs('api').length && runs('download').length);
  await until(async () => (await a.do('api')).state === 'on');
  assert.deepEqual([runs('api').length, runs('download').length], [1, 1]);
});

test('removing the model that the API serves turns it off', posix, async () => {
  const port = await freePort();
  const go = async (l) => {
    await l.run('api.start', { port, model: 'tiny' });
    const { pid } = runs('api').at(-1);
    assert.match((await l.run('models.remove', { model: 'tiny' })).note, /served tiny, so it is off now/);
    assert.equal((await l.run('status', {})).api.state, 'off');
    assert.equal(lives(pid), false);
  };
  const ready = () => (tiny(), downloaded());
  ready();
  await go(await link());
  ready();
  await app();
  const l = await link();
  assert.equal(l.app, true);
  await go(l);
  assert.equal(stored().localApi, false);
  assert.equal(runs('api').length, 2);
});

test('a folder that others can write to is not trusted', posix, async () => {
  const { TMPDIR } = process.env;
  process.env.TMPDIR = dir;
  process.env.LMX_PROFILE = path.join(dir, 'x'.repeat(120));
  const sock = controlPath(process.env.LMX_PROFILE);
  fs.mkdirSync(path.dirname(sock));
  fs.chmodSync(path.dirname(sock), 0o777);
  let asked = 0;
  const s = net.createServer((c) => (asked++, c.on('error', () => {}).write('{"localmaxxer":1,"app":true}\n'))).listen(sock);
  try {
    await once(s, 'listening');
    await assert.rejects(link(), /not a private folder of yours/);
    assert.equal(asked, 0);
    fs.chmodSync(path.dirname(sock), 0o700);
    assert.equal((await link()).app, true);
  } finally {
    s.close();
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
  }
});

test('a server is known again in another time zone', { skip: process.platform === 'win32' || !fs.existsSync('/bin/ps') }, async () => {
  const { TZ } = process.env;
  const real = Object.getOwnPropertyDescriptor(process, 'platform');
  const files = { record: () => file('api.json'), log: () => file('api.log') };
  const port = await freePort();
  Object.defineProperty(process, 'platform', { ...real, value: 'darwin' });
  try {
    process.env.TZ = 'Asia/Tokyo';
    const api = new ApiServer(() => port, files);
    await api.start(process.env.LMX_ENGINE, {}, { port }, true);
    assert.equal(api.status.state, 'on');
    await api.leave();
    process.env.TZ = 'America/New_York';
    assert.equal((await new ApiServer(() => port, files).find())?.port, port);
  } finally {
    Object.defineProperty(process, 'platform', real);
    if (TZ === undefined) delete process.env.TZ;
    else process.env.TZ = TZ;
  }
});
