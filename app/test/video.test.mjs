// Runs the built video maker with a stand-in for Electron. Only the drawing itself is skipped.
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import Module, { createRequire } from 'node:module';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';

const ses = { protocol: { handle() {} }, webRequest: { onBeforeRequest() {} }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {} };
const electron = { session: { fromPartition: () => ses }, ipcMain: { handle() {}, on() {} } };
const load = Module._load;
Module._load = (id, ...rest) => (id === 'electron' ? electron : load(id, ...rest));
const { VideoMaker } = createRequire(import.meta.url)('../dist/main/video.js');

test('a render does not replace a video that was already there', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const own = path.join(dir, 'intro.mp4');
  fs.writeFileSync(own, 'my own video');
  fs.writeFileSync(path.join(dir, 'intro.js'), 'const video = {};');
  const maker = new VideoMaker(dir, () => path.join(dir, 'thumbs'), '');
  maker.init();
  maker.runWindow = async () => ({ ok: true, mp4: new TextEncoder().encode('new render').buffer });

  const first = await maker.render('intro.js', dir, () => {});
  assert.equal(fs.readFileSync(own, 'utf8'), 'my own video', 'the render replaced the user\'s video');
  assert.equal(first.path, path.join(dir, 'intro-2.mp4'));

  const again = await maker.render('intro.js', dir, () => {});
  assert.equal(again.path, first.path, 'rendering the same script again updates its own video');
});
