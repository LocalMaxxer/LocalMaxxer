'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { main } = require('../dist/main/cli.js');
const { parseArgs, parseContext, findModel, findVariant, closest } = require('../dist/main/cliArgs.js');

const row = (model, variant, extra = {}) => ({ model, variant, label: `${model} ${variant}`, note: '', kind: 'chat', status: 'missing', done: 0, total: 2e9, error: null, active: false, path: null, ...extra });
const ROWS = () => [
  row('qwen4-35b-a3b', 'q4_k_m', { label: 'Standard 4-bit', status: 'done', done: 2e9, active: true }),
  row('qwen4-35b-a3b', 'q8_0', { label: 'Near-lossless 8-bit' }),
  row('lfm2.5-8b-a1b', 'Q4', { label: 'LFM' }),
  row('local-1', null, { label: 'My\u001b[31m Model', kind: 'imported', status: 'done', done: 1e9, path: '/m/a.gguf' }),
];
const state = (status, done = 0) => ({ model: 'qwen4-35b-a3b', variant: 'q8_0', label: 'Near-lossless 8-bit', note: '', status, done, total: 2e9, speed: 0, error: null, wait: null, room: null, dir: '/m', drafter: false });
const API = { note: null, variant: null, context: null, state: 'off', error: null, url: 'http://127.0.0.1:8787/v1', port: 8787, owner: null, model: null };
const STATUS = () => ({ version: '1', app: false, modelsDir: '/m', userData: '/u', model: 'qwen4-35b-a3b', variant: 'q4_k_m', api: { ...API }, downloads: [state('paused', 1e9)] });
const SETTINGS = [
  { key: 'maxSpeed', type: 'boolean', value: true, default: true, help: 'fast' },
  { key: 'context', type: 'number', value: 32768, default: 32768, help: 'context' },
  { key: 'modelsDir', type: 'path', value: '/m', default: '/m', help: 'folder' },
];

function fake(over = {}) {
  const calls = [];
  const io = { out: '', err: '', calls, closed: 0 };
  const ops = {
    status: () => STATUS(),
    'models.list': () => ROWS(),
    'settings.list': () => SETTINGS,
    'settings.set': (a) => ({ ...SETTINGS.find((s) => s.key === a.key), value: a.value }),
    'models.remove': () => null,
    'models.use': () => ROWS()[0],
    'download.start': () => state('downloading'),
    'download.pause': () => null,
    'api.start': (a) => ({ ...API, state: 'on', owner: 'lmx', model: a.model, variant: a.variant ?? null, context: a.context ?? null, port: a.port ?? 8787, url: `http://127.0.0.1:${a.port ?? 8787}/v1` }),
    'api.stop': () => ({ ...API }),
    ...over.ops,
  };
  const link = {
    app: false,
    run: async (op, args) => {
      calls.push([op, args]);
      return ops[op](args);
    },
    watch: over.watch ?? (async () => state('done', 2e9)),
    close: async () => void io.closed++,
  };
  const answers = [...(over.answers ?? [])];
  io.deps = {
    write: (s) => (io.out += s),
    error: (s) => (io.err += s),
    tty: false,
    color: false,
    env: {},
    cwd: '/work',
    version: '9.9.9',
    open: async () => link,
    ask: async (q) => {
      io.out += q;
      assert.ok(answers.length, `unexpected question ${q}`);
      return answers.shift();
    },
    onInterrupt: (fn) => ((io.interrupt = fn), () => {}),
    sleep: async () => {},
    opencode: () => assert.fail('opencode'),
    system: { engine: () => __filename, folder: () => ({ writable: true, free: 1e11 }), port: async () => 'free', probe: async () => ({ hw: { gpus: [{ index: 0, name: 'GPU', usable_vram_gb: 7 }], primary_gpu: 0 } }) },
    ...over.deps,
  };
  return io;
}
async function run(line, over) {
  const io = fake(over);
  io.code = await main(Array.isArray(line) ? line : line.split(' ').filter(Boolean), io.deps);
  return io;
}
const ran = (io) => io.calls.map((c) => c[0]);

test('argument parsing', () => {
  assert.deepEqual(parseArgs(['launch', '--port=9000', '--context', '64k', '-y']), { pos: ['launch'], flags: { port: '9000', context: '64k', yes: true } });
  assert.deepEqual(parseArgs(['settings', 'set', 'k', '-1']).pos, ['settings', 'set', 'k', '-1']);
  assert.deepEqual(parseArgs(['settings', 'set', 'k', '--', '--x']).pos, ['settings', 'set', 'k', '--x']);
  assert.throws(() => parseArgs(['--port']), /needs a value/);
  assert.throws(() => parseArgs(['--nope']), /Unknown option/);
});

test('size parsing', () => {
  assert.equal(parseContext('32k'), 32768);
  assert.equal(parseContext('128K'), 131072);
  assert.equal(parseContext('40000'), 40000);
  for (const bad of ['', '12', '2m', 'abc', '32kb']) assert.throws(() => parseContext(bad), /context size/);
});

test('name matching', () => {
  const rows = ROWS();
  assert.equal(findModel(rows, 'QWEN4-35B-A3B').length, 2);
  assert.equal(findModel(rows, 'lfm')[0].model, 'lfm2.5-8b-a1b');
  assert.throws(() => findModel(rows, 'l'), /matches several models: lfm2\.5-8b-a1b, local-1/);
  assert.throws(() => findModel(rows, 'lfm', true), /full name here: lfm2\.5-8b-a1b/);
  assert.throws(() => findModel(rows, 'gpt'), /use one of qwen4-35b-a3b, lfm2\.5-8b-a1b, local-1/);
  assert.equal(findVariant(findModel(rows, 'qwen4-35b-a3b'), 'Q8_0').variant, 'q8_0');
  assert.throws(() => findVariant(findModel(rows, 'qwen4-35b-a3b'), 'q'), /several versions: q4_k_m, q8_0/);
  assert.equal(closest('statsu', ['status', 'settings']), 'status');
});

test('wrong usage exits 2 and suggests the closest command', async () => {
  let io = await run('statsu');
  assert.equal(io.code, 2);
  assert.match(io.err, /did you mean "status"/);
  assert.equal(io.out, '');
  for (const line of ['models remvoe x', 'status extra', 'status --write', '--output xml status', 'launch --port 0', 'launch --context 1', 'settings set a', 'launch --status --stop']) {
    io = await run(line);
    assert.equal(io.code, 2, line);
    assert.equal(io.err.split('\n').length, 2, line);
  }
});

test('help and version need no link', async () => {
  const deps = { open: async () => assert.fail('opened') };
  assert.match((await run('help launch', { deps })).out, /lmx launch --status \| --stop/);
  assert.match((await run('launch --help', { deps })).out, /--no-tui/);
  assert.match((await run('', { deps })).out, /doctor/);
  assert.equal((await run('--version', { deps })).out, 'lmx 9.9.9\n');
  assert.deepEqual(JSON.parse((await run('--version --output json', { deps })).out), { version: '9.9.9' });
});

test('failures exit 1 and close the link', async () => {
  const io = await run('status', { ops: { status: () => { throw new Error('No\nluck'); } } });
  assert.equal(io.code, 1);
  assert.equal(io.err, 'lmx: No luck.\n');
  assert.equal(io.closed, 1);
});

test('every read command prints one JSON document', async () => {
  for (const line of ['status', 'models', 'models list', 'downloads', 'settings', 'settings get maxspeed', 'doctor', 'launch --status', 'launch --plan']) {
    const io = await run(`${line} --output json`);
    assert.equal(io.code, 0, `${line}: ${io.err}`);
    assert.doesNotThrow(() => JSON.parse(io.out), line);
  }
});

test('names from files lose their control characters', async () => {
  const io = await run('models');
  assert.match(io.out, /My\[31m Model/);
  assert.ok(!io.out.includes('\u001b'));
});

test('settings set passes the text to the op and resolves paths and sizes', async () => {
  const value = async (argv) => (await run(argv)).calls.find((c) => c[0] === 'settings.set')[1].value;
  assert.equal(await value('settings set maxSpeed off'), 'off');
  assert.equal((await run('settings set maxSpeed nope')).code, 2);
  assert.equal((await run('settings set context 1000')).code, 2);
  assert.equal(await value('settings set context 64k'), 65536);
  assert.equal(await value('settings set modelsDir sub'), path.resolve('/work', 'sub'));
  const io = await run('settings get maxSpede');
  assert.equal(io.code, 2);
  assert.match(io.err, /did you mean "maxSpeed"/);
});

test('remove without a terminal needs --yes', async () => {
  let io = await run('models remove qwen4-35b-a3b q4_k_m');
  assert.equal(io.code, 1);
  assert.match(io.err, /needs --yes/);
  assert.ok(!ran(io).includes('models.remove'));
  io = await run('models remove local-1 --yes');
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /list entry.*the file \/m\/a\.gguf stays/);
  assert.deepEqual(io.calls.at(-1), ['models.remove', { model: 'local-1' }]);
});

test('remove asks on a terminal and takes only whole names', async () => {
  let io = await run('models remove qwen4-35b-a3b', { deps: { tty: true, ask: async () => '' } });
  assert.equal(io.code, 1);
  assert.ok(!ran(io).includes('models.remove'));
  io = await run('models remove qwen --yes');
  assert.equal(io.code, 1);
  assert.match(io.err, /full name here/);
});

test('download follows the progress to the end', async () => {
  let n = 0;
  const io = await run('models download qwen4-35b-a3b q8_0', { watch: async () => (++n < 3 ? state('downloading', n * 5e8) : state('done', 2e9)) });
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /25%[\s\S]*is installed/);
});

test('download --background returns at once', async () => {
  const io = await run('models download qwen4-35b-a3b q8_0 --background', { watch: async () => assert.fail('watched') });
  assert.equal(io.code, 0, io.err);
});

test('a download without a version lists the versions', async () => {
  const io = await run('models download qwen4-35b-a3b');
  assert.equal(io.code, 1);
  assert.match(io.err, /q4_k_m, q8_0/);
});

test('Ctrl+C pauses a download and exits 130', async () => {
  let io;
  let pressed = false;
  io = fake({ watch: async () => (pressed ? state('paused', 5e8) : ((pressed = true), io.interrupt(), state('downloading'))) });
  assert.equal(await main(['models', 'download', 'qwen4-35b-a3b', 'q8_0'], io.deps), 130);
  assert.ok(ran(io).includes('download.pause'));
  assert.match(io.err, /lmx models download qwen4-35b-a3b q8_0/);
});

test('launch without a terminal asks nothing', async () => {
  let io = await run('launch --port 9001 --context 64k');
  assert.equal(io.code, 0, io.err);
  assert.deepEqual(io.calls.at(-1), ['api.start', { port: 9001, context: 65536, model: 'qwen4-35b-a3b', variant: 'q4_k_m' }]);
  io = await run('launch');
  assert.deepEqual(io.calls.at(-1), ['api.start', { context: 32768, model: 'qwen4-35b-a3b', variant: 'q4_k_m' }]);
  assert.match(io.out, /no terminal to ask on[\s\S]*--variant/);
  io = await run('launch --port 9001 --context 64k');
  assert.match(io.out, /http:\/\/127\.0\.0\.1:9001\/v1[\s\S]*qwen4-35b-a3b[\s\S]*lmx connect opencode/);
  io = await run('launch --model lfm');
  assert.equal(io.code, 1);
  assert.match(io.err, /pass --yes/);
  assert.ok(!ran(io).includes('download.start'));
  io = await run('launch --model lfm --yes');
  assert.equal(io.code, 0, io.err);
  assert.ok(ran(io).includes('download.start'));
});

test('launch --plan changes nothing', async () => {
  const io = await run('launch --plan --model lfm --port 9002');
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /Download {2}2\.0 GB[\s\S]*9002[\s\S]*Nothing was changed/);
  assert.deepEqual([...new Set(ran(io))].sort(), ['models.list', 'settings.list', 'status']);
});

test('guided launch can stop at the download', async () => {
  const io = await run('launch', { answers: ['3', '', '', 'n'], deps: { tty: true } });
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /Nothing was changed/);
  assert.ok(!ran(io).some((op) => /download|api\.start|models\.use/.test(op)));
});

test('guided launch starts what was picked', async () => {
  const io = await run('launch', { answers: ['1', 'x', '64k', ''], deps: { tty: true } });
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /context size must be/);
  assert.deepEqual(io.calls.slice(-2), [['models.use', { model: 'qwen4-35b-a3b', variant: 'q4_k_m' }], ['api.start', { context: 65536, port: 8787, model: 'qwen4-35b-a3b', variant: 'q4_k_m' }]]);
});

test('a start that fails is reported', async () => {
  const io = await run('launch --yes', { ops: { 'api.start': () => ({ ...API, state: 'error', error: 'Port 8787 is taken' }) } });
  assert.equal(io.code, 1);
  assert.equal(io.err, 'lmx: Port 8787 is taken.\n');
});

const opencode = (over = {}) => {
  const written = [];
  const mod = {
    opencodeDir: () => '/cfg/opencode',
    apiModels: async () => ['lfm2.5-8b-a1b'],
    addToOpencode: (url, models, dir, context) => (written.push([url, models, dir, context]), { ok: true, changed: true, files: [], backups: [], message: 'Added.' }),
    ...over,
  };
  return { written, deps: { opencode: () => mod } };
};

test('connect lists the programs', async () => {
  const io = await run('connect');
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /lmx connect opencode/);
});

test('connect without a terminal only prints, --write writes', async () => {
  let o = opencode();
  let io = await run('connect opencode', { deps: o.deps });
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /\/cfg\/opencode[\s\S]*8787\/v1[\s\S]*lfm2[\s\S]*Nothing was written/);
  assert.equal(o.written.length, 0);
  io = await run('connect opencode --write', { deps: o.deps });
  assert.equal(io.code, 0, io.err);
  assert.deepEqual(o.written, [['http://127.0.0.1:8787/v1', ['lfm2.5-8b-a1b'], '/cfg/opencode', undefined]]);
  o = opencode();
  const on = { ...STATUS(), api: { ...API, state: 'on', context: 65536 } };
  io = await run('connect opencode', { answers: ['y'], ops: { status: () => on }, deps: { ...o.deps, tty: true } });
  assert.match(io.out, /65536 tokens[\s\S]*Write this/);
  assert.equal(o.written[0][3], 65536);
  o = opencode();
  io = await run('connect opencode', { answers: [''], deps: { ...o.deps, tty: true } });
  assert.equal(o.written.length, 0);
  assert.match(io.out, /Nothing was written/);
});

test('connect says how to start the API, and reports a refusal', async () => {
  let io = await run('connect opencode', { deps: opencode({ apiModels: async () => { throw new Error('refused'); } }).deps });
  assert.equal(io.code, 1);
  assert.match(io.err, /lmx launch/);
  io = await run('connect opencode --write', { deps: opencode({ addToOpencode: () => ({ ok: false, message: 'No model is downloaded yet.' }) }).deps });
  assert.equal(io.code, 1);
  assert.equal(io.err, 'lmx: No model is downloaded yet.\n');
});

test('connect --check sends one request with a tool', async () => {
  let seen;
  let answer = [200, { choices: [{ message: { tool_calls: [{}] } }] }];
  const server = require('node:http').createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen = JSON.parse(body);
      res.writeHead(answer[0], { 'Content-Type': 'application/json', Connection: 'close' });
      res.end(JSON.stringify(answer[1]));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const over = { ops: { status: () => ({ ...STATUS(), api: { ...API, port: server.address().port } }) }, deps: opencode().deps };
  let io = await run('connect opencode --check', over);
  assert.equal(io.code, 0, io.err);
  assert.equal(seen.tools.length, 1);
  assert.match(io.out, /called the tool/);
  answer = [503, { error: { message: 'busy' } }];
  io = await run('connect opencode --check', over);
  assert.equal(io.code, 1);
  assert.match(io.err, /busy/);
  server.close();
});

test('doctor fails on a taken port', async () => {
  const io = fake();
  io.deps.system.port = async () => 'taken';
  assert.equal(await main(['doctor'], io.deps), 1);
  assert.match(io.out, /fail {2}API port/);
});

test('launch leaves a running API alone', async () => {
  const on = { ...STATUS(), api: { ...API, state: 'on', owner: 'lmx' } };
  const io = await run('launch', { ops: { status: () => on } });
  assert.equal(io.code, 0, io.err);
  assert.match(io.out, /already runs/);
  assert.ok(!ran(io).includes('api.start'));
});

test('launch refuses an imported model', async () => {
  const io = await run('launch --model local-1');
  assert.equal(io.code, 1);
  assert.match(io.err, /cannot use/);
});

test('Ctrl+C while the API starts exits 130', async () => {
  let io;
  io = fake({ ops: { 'api.start': () => (io.interrupt(), { ...API, state: 'on' }) } });
  assert.equal(await main(['launch', '--yes'], io.deps), 130);
});

test('launch sends the version and prints the one that runs', async () => {
  let io = await run('launch --model qwen4-35b-a3b --variant Q8_0 --yes');
  assert.equal(io.code, 0, io.err);
  assert.equal(io.calls.at(-1)[1].variant, 'q8_0');
  assert.match(io.out, /Version {2}q8_0/);
  io = await run('launch', { ops: { 'api.start': () => ({ ...API, state: 'on', model: 'qwen4-35b-a3b', variant: 'other' }) } });
  assert.match(io.out, /Version {2}other/);
  assert.equal((await run('launch --variant q8_0')).code, 2);
});

test('Ctrl+C messages say what the state read back is', async () => {
  for (const [state, want] of [['on', /is running at .*launch --stop/], ['off', /was not started/]]) {
    let io, stopped = false;
    io = fake({ ops: { status: () => ({ ...STATUS(), api: { ...API, state: stopped ? state : 'off' } }), 'api.start': () => (io.interrupt(), (stopped = true), { ...API, state: 'on' }) } });
    assert.equal(await main(['launch', '--yes'], io.deps), 130);
    assert.match(io.err, want);
  }
  for (const [status, want] of [['paused', /^Paused\. Continue/], ['missing', /before anything was saved/], ['done', /already finished/], ['downloading', /still running/]]) {
    let io, pressed = false;
    io = fake({ watch: async () => (pressed ? state(status) : ((pressed = true), io.interrupt(), state('downloading'))) });
    assert.equal(await main(['models', 'download', 'qwen4-35b-a3b', 'q8_0'], io.deps), 130);
    assert.match(io.err, want, status);
  }
});

test('plan: idle 0 is never, and nothing downloaded still shows a plan', async () => {
  assert.match((await run('launch --plan --idle 0')).out, /never unload/);
  const none = { 'models.list': () => ROWS().filter((r) => r.kind === 'chat').map((r) => ({ ...r, status: 'missing', done: 0, active: false })) };
  for (const line of ['launch --plan', 'launch --plan --model qwen4-35b-a3b']) {
    const io = await run(line, { ops: none });
    assert.equal(io.code, 0, io.err);
    assert.match(io.out, /q4_k_m[\s\S]*Download {2}2\.0 GB[\s\S]*not downloaded/);
    assert.ok(!ran(io).some((op) => /start|use/.test(op)));
  }
});

test('read-only settings are marked and the op refuses them', async () => {
  const locked = [{ key: 'agentWorkspace', type: 'path', value: '/w', default: '/w', help: 'folder', readOnly: true }];
  const ops = { 'settings.list': () => locked, 'settings.set': () => { throw new Error('agentWorkspace can only be changed in the app.'); } };
  assert.match((await run('settings', { ops })).out, /read-only/);
  const io = await run('settings set agentWorkspace /x', { ops });
  assert.equal(io.code, 1);
  assert.equal(io.err, 'lmx: agentWorkspace can only be changed in the app.\n');
});

test('a running API is only sent what was asked for', async () => {
  const on = { ...STATUS(), api: { ...API, state: 'on', owner: 'lmx' } };
  const io = await run('launch --port 8787', { ops: { status: () => on } });
  assert.equal(io.code, 0, io.err);
  assert.deepEqual(io.calls.at(-1), ['api.start', { port: 8787 }]);
});
