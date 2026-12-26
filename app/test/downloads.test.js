const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Downloads } = require('../dist/main/downloads');

const file = { path: 'chat.gguf', sha256: 'a'.repeat(64), bytes: 4 };
const v = { model: 'hf-test', id: 'q4', dir: 'q4', repo: 'test/model', revision: 'b'.repeat(40), files: [file] };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-downloads-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('cleanup only touches managed files in a shared model folder', async (t) => {
  const root = fixture(t);
  const downloads = () => new Downloads(() => root, () => path.join(root, 'catalog.json'), {});
  const owned = path.join(root, v.model, v.dir);
  const other = path.join(root, 'documents', 'my-files');
  for (const dir of [owned, other]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...v, files: [{ ...file, file: file.path }] }));
    fs.writeFileSync(path.join(dir, file.path), 'GGUF');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'keep');
  }
  downloads().register(v);
  const d = downloads();
  assert.equal(d.gguf(v.model, v.id), null);
  await d.list();
  assert.equal(d.gguf(v.model, v.id), path.join(owned, file.path));
  const job = await d.ownFiles();
  assert.ok(job.files.includes(path.join(owned, file.path)));
  assert.ok(job.files.every((f) => path.dirname(f) === owned));
  await d.remove(v.model, v.id);
  assert.equal(fs.existsSync(path.join(owned, file.path)), false);
  assert.ok(fs.existsSync(path.join(owned, 'notes.txt')));
  assert.ok(fs.existsSync(path.join(other, file.path)));
  assert.equal(downloads().find(v.model, v.id), undefined);
});

test('removing a partial download preserves files that are not in its manifest', async (t) => {
  const root = fixture(t);
  const d = new Downloads(() => root, () => path.join(root, 'catalog.json'), {});
  d.register(v);
  const dir = d.folder(v.model, v.id);
  fs.mkdirSync(dir, { recursive: true });
  const keep = [file.path, 'opening.bin', 'start-abc.bin', 'other.part.sums'];
  for (const name of [...keep, 'chat.gguf.part', 'chat.gguf.part.sums']) fs.writeFileSync(path.join(dir, name), 'keep');
  const job = await d.ownFiles();
  assert.ok(job.files.every((name) => name.startsWith(path.join(dir, 'chat.gguf.part'))));
  await d.remove(v.model, v.id);
  assert.deepEqual(fs.readdirSync(dir).sort(), keep.sort());
});

test('a completed download is bound to the scanned folder and version', async (t) => {
  const root = fixture(t);
  let folder = root;
  const d = new Downloads(() => folder, () => path.join(root, 'catalog.json'), {});
  d.register(v);
  const dir = d.folder(v.model, v.id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ ...v, files: [{ ...file, file: file.path }] }));
  fs.writeFileSync(path.join(dir, file.path), 'GGUF');
  await d.list();
  assert.equal(d.gguf(v.model), path.join(dir, file.path));
  folder = path.join(root, 'other');
  assert.equal(d.gguf(v.model), null);
  folder = root;
  d.register({ ...v, files: [{ ...file, sha256: 'c'.repeat(64) }] });
  assert.equal(d.gguf(v.model), null);
});

test('a linked download folder is neither loaded nor removed', async (t) => {
  const root = fixture(t);
  const d = new Downloads(() => root, () => path.join(root, 'catalog.json'), {});
  d.register(v);
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  fs.mkdirSync(path.join(root, v.model));
  fs.writeFileSync(path.join(other, 'manifest.json'), JSON.stringify({ ...v, files: [{ ...file, file: file.path }] }));
  fs.writeFileSync(path.join(other, file.path), 'GGUF');
  fs.symlinkSync(other, d.folder(v.model, v.id), 'junction');
  await d.list();
  assert.equal(d.gguf(v.model), null);
  assert.deepEqual((await d.ownFiles()).files, []);
  await d.remove(v.model, v.id);
  assert.equal(fs.readFileSync(path.join(other, file.path), 'utf8'), 'GGUF');
});

test('changing folders during a scan does not start a download in either folder', async (t) => {
  const root = fixture(t);
  let folder = root;
  const d = new Downloads(() => folder, () => path.join(root, 'catalog.json'), {});
  d.register(v);
  const first = d.folder(v.model, v.id);
  const start = d.start(v.model, v.id);
  folder = path.join(root, 'other');
  await start;
  assert.equal(d.busy(), false);
  assert.equal(fs.existsSync(first), false);
  assert.equal(fs.existsSync(d.folder(v.model, v.id)), false);
});

test('starting a GGUF download does not overwrite a file with the same name', async (t) => {
  const root = fixture(t);
  const d = new Downloads(() => root, () => path.join(root, 'catalog.json'), { home: () => root });
  d.register(v);
  const dir = d.folder(v.model, v.id);
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, file.path);
  fs.writeFileSync(target, 'keep');
  await d.start(v.model, v.id);
  assert.match((await d.scan(d.find(v.model, v.id))).error, /already here/);
  assert.equal(fs.readFileSync(target, 'utf8'), 'keep');
});
