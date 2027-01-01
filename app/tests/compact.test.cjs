const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

async function loadCompact() {
  const code = readFileSync(path.join(__dirname, '../ui/js/compact.js'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

test('plainNotes preserves edited files and command outputs across fallback rollover', async () => {
  const compact = await loadCompact();
  const notes = compact.plainNotes([
    { role: 'user', content: 'Analyze binary layout and write docs/memory-map.md' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { name: 'write', args: { path: 'docs/memory-map.md', content: '# Map' } },
        { name: 'shell', args: { command: 'python scripts/scan_rom.py' } },
      ],
    },
    { role: 'tool', content: 'Wrote docs/memory-map.md' },
    { role: 'tool', content: 'OK entry=0x80246000 segments=14' },
  ]);
  assert.match(notes, /docs\/memory-map\.md/);
  assert.match(notes, /0x80246000/);
  assert.ok(compact.budget({ read: 100, write: 60 }, 65536).write >= 1000);
});
