// Runs the built AI browser with a stand-in for Electron, so no window opens and nothing goes online.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';

const names = { 'router.example.com': '192.168.1.1' };
let ses;
let opened;

function page() {
  const wc = Object.assign(new EventEmitter(), { loadURL: async (url) => void opened.push(url), downloadURL: (url) => ses.download(url), getTitle: () => '', getURL: () => '', isLoading: () => false });
  for (const f of ['setAudioMuted', 'setWebRTCIPHandlingPolicy', 'setWindowOpenHandler', 'setUserAgent']) wc[f] = () => {};
  return wc;
}

const electron = {
  app: { getPath: () => os.tmpdir() },
  session: { fromPartition: () => ses },
  BaseWindow: class {
    contentView = { addChildView() {}, removeChildView() {} };
    isDestroyed = () => false;
    getContentSize = () => [800, 600];
  },
  WebContentsView: class {
    webContents = page();
    setBackgroundColor() {}
    setBounds() {}
  },
};
const load = Module._load;
Module._load = (id, ...rest) => (id === 'electron' ? electron : load(id, ...rest));
const { AgentBrowser } = createRequire(import.meta.url)('../dist/main/agentBrowser.js');

/** A browser with one open tab and a working folder. */
async function start(t) {
  opened = [];
  ses = Object.assign(new EventEmitter(), {
    setUserAgent() {},
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    webRequest: { onBeforeRequest: (f) => (ses.check = f) },
    resolveHost: async (host) => ({ endpoints: [{ address: names[host] ?? '93.184.215.14' }] }),
    /** What the browser says when the page at `from`, or a frame inside it, asks for this address. */
    allows: (url, from = 'https://example.com/', frame) => {
      const top = { url: from };
      const who = frame ? { resourceType: 'xhr', frame: { url: frame, parent: top } } : { resourceType: 'xhr', frame: top };
      return new Promise((done) => (ses.check ? ses.check({ url, ...who }, (r) => done(!r.cancel)) : done(true)));
    },
    download(url) {
      const item = Object.assign(new EventEmitter(), {
        getFilename: () => 'file.txt',
        getURLChain: () => [url],
        setSavePath(p) {
          item.savedTo = p;
          fs.writeFileSync(p, 'x');
          setImmediate(() => item.emit('done', {}, 'completed'));
        },
        setSaveDialogOptions: () => (item.asked = true),
      });
      ses.emit('will-download', { preventDefault: () => (item.stopped = true) }, item);
      return item;
    },
  });
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-test-'));
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  const browser = new AgentBrowser(() => {});
  browser.userNav('newtab');
  await browser.run({ action: 'none' }, { workspace });
  opened = [];
  return { browser, workspace };
}

test('a download started by a page asks the user, one at a time', async (t) => {
  await start(t);
  const first = ses.download('https://example.com/file.txt');
  assert.equal(first.savedTo, undefined, 'the page saved a file without asking');
  assert.equal(first.asked, true);
  assert.equal(ses.download('https://example.com/file.txt').stopped, true, 'a second one waits for the first answer');
});

test("the AI's own download still saves into the working folder", async (t) => {
  const { browser, workspace } = await start(t);
  const r = await browser.run({ action: 'download', url: 'https://example.com/file.txt' }, { workspace });
  assert.equal(r.path, path.join(workspace, 'Downloads', 'file.txt'));
});

test('pages cannot reach this PC or the local network', async (t) => {
  await start(t);
  for (const url of ['http://192.168.1.1/', 'http://localhost:3000/', 'ws://127.0.0.1/', 'http://router.example.com/']) assert.equal(await ses.allows(url), false, `a page reached ${url}`);
  assert.equal(await ses.allows('https://example.com/'), true);
});

test('the AI cannot open a name that points to the local network', async (t) => {
  const { browser, workspace } = await start(t);
  const r = await browser.run({ action: 'open', url: 'http://router.example.com/' }, { workspace });
  assert.deepEqual(opened, [], 'the AI opened a local device');
  assert.equal(r.title, 'Blocked address');
});

test('a local address the user types still opens', async (t) => {
  const { browser } = await start(t);
  browser.userNav('go', 'http://192.168.1.1/');
  assert.equal(await ses.allows('http://192.168.1.1/style.css', 'http://192.168.1.1/'), true);
});

test('a project on this PC still works, and a web page inside it gets no access', async (t) => {
  const { browser, workspace } = await start(t);
  // Not awaited: it would read the page next, and the stand-in has none.
  void browser.run({ action: 'open', url: 'http://localhost:3000/' }, { workspace }).catch(() => undefined);
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(opened, ['http://localhost:3000/']);
  assert.equal(await ses.allows('http://localhost:8080/api', 'http://localhost:3000/'), true);
  assert.equal(await ses.allows('http://192.168.1.1/', 'http://localhost:3000/'), false, 'the project reached another device');
  assert.equal(await ses.allows('http://localhost:8080/api', 'http://localhost:3000/', 'https://example.com/ad'), false, 'a web page inside the project reached this PC');
});
