const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Downloads } = require('../dist/main/downloads');

test('cleanup only touches managed files in a shared model folder', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lmx-downloads-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const downloads = () => new Downloads(() => root, () => path.join(root, 'catalog.json'), {});
  const file = { path: 'chat.gguf', sha256: 'a'.repeat(64), bytes: 4 };
  const v = { model: 'hf-test', id: 'q4', dir: 'q4', repo: 'test/model', revision: 'b'.repeat(40), files: [file] };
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
