const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { inspectWorkspaceBrief, loadProjectState, saveProjectState } = require('../dist/main/projectState.js');

async function loadAutonomous() {
  const code = readFileSync(path.join(__dirname, '../ui/js/autonomous.js'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

async function loadCompact() {
  const code = readFileSync(path.join(__dirname, '../ui/js/compact.js'), 'utf8');
  return import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'));
}

test('parses large multi-stage plans (12+ stages, e.g. N64 ROM RE) with no 8-item cap', async () => {
  const auto = await loadAutonomous();
  const planMd = [
    '# N64 Reverse Engineering Plan',
    '',
    '## Stage 1: ROM Header & Byte-Order Verification (done)',
    '- Check magic 0x80371240 and entry point.',
    '- Verify: sha256 matches original ROM.',
    '',
    '## Stage 2: Bootcode & IPL3 Analysis',
    '- Disassemble 0x1000-0x2000 boot sequence.',
    '- Verify: boot map written to docs/boot.md.',
    '',
    ...Array.from({ length: 10 }, (_, i) => [
      `## Stage ${i + 3}: Subsystem ${i + 1} Decompilation`,
      `- Disassemble and reconstruct C code for overlay ${i + 1}.`,
      `- Verify: byte-identical object match for overlay_${i + 1}.o.`,
      '',
    ].join('\n')),
  ].join('\n');

  const stages = auto.extractStagesFromMarkdown(planMd);
  assert.equal(stages.length, 12);
  assert.equal(stages[0].done, true);
  assert.equal(stages[1].done, false);
  assert.match(stages[1].verification, /docs\/boot\.md/);

  const state = auto.setProjectStages(
    auto.createInitialProjectState('chat_n64', 'Reverse engineer game.z64', 'plan.md'),
    stages,
  );
  assert.equal(state.phase, 'running');
  assert.equal(state.activeIndex, 1);
  assert.equal(state.stages[0].status, 'done');
  assert.equal(state.stages[1].status, 'active');
  assert.equal(state.stages[11].id, 'S12');
});

test('parses <project_plan> JSON and <stage_handoff> with dynamic stage expansion and lossless fact carryover', async () => {
  const auto = await loadAutonomous();
  const planOutput = `I inspected game.z64 (8 MB big-endian N64 ROM, entry 0x80025C00).
<project_plan>
{
  "stages": [
    {"title": "ROM Header & Memory Map", "objective": "Extract header, DMA table, and segment offsets into docs/memory-map.md", "verification": "python scripts/check_dma.py exits 0"},
    {"title": "Decompress Code Overlays", "objective": "Decompress Yay0 segments and verify CRCs", "verification": "python scripts/verify_overlays.py passes"}
  ],
  "facts": ["ROM magic 0x80371240 big-endian (.z64)", "Entry point 0x80025C00"]
}
</project_plan>`;

  const parsed = auto.parseProjectPlan(planOutput);
  assert.equal(parsed.stages.length, 2);
  assert.equal(parsed.facts.length, 2);

  let state = auto.setProjectStages(
    auto.createInitialProjectState('chat_re', 'Reverse engineer game.z64'),
    parsed.stages,
    parsed.facts,
  );

  const stage1Output = `Completed DMA table extraction.
<stage_handoff>
status: done
summary: Mapped all 14 DMA entries and verified non-overlapping ROM ranges.
artifacts: docs/memory-map.md, scripts/check_dma.py
facts:
- DMA table located at ROM offset 0x00012F00 (14 entries, 16 bytes each)
- Main code segment 0x001000..0x0C4800 maps to RAM 0x80025C00
decisions:
- Store symbol tables in symbols/main.txt for downstream stages
dead_ends:
- Segment 3 is raw PCM audio, not Yay0 compressed
verified: python scripts/check_dma.py exited 0 with 14/14 valid entries
add_stages:
- Audio Bank & Sequence Table Extraction: Parse PCM audio bank at segment 3
</stage_handoff>`;

  const handoff = auto.parseStageHandoff(stage1Output);
  assert.ok(handoff);
  assert.equal(handoff.status, 'done');
  assert.equal(handoff.artifacts.length, 2);
  assert.equal(handoff.facts.length, 2);
  assert.equal(handoff.addStages.length, 1);

  // Also verify inline single-line key formatting emitted by local models
  const inlineHandoff = auto.parseStageHandoff(`<stage_handoff> status: done summary: Stage 1 done. artifacts: scripts/rom_info.py, docs/01-rom-header.md facts:
- Source ROM: Super Mario 64 (USA).z64, 8,388,608 bytes
- CRC32: 0x3CE60709
verified: rom_info.py --verify exited 0 </stage_handoff>`);
  assert.ok(inlineHandoff);
  assert.equal(inlineHandoff.status, 'done');
  assert.match(inlineHandoff.summary, /Stage 1 done/);
  assert.equal(inlineHandoff.artifacts.length, 2);
  assert.equal(inlineHandoff.facts.length, 2);
  assert.match(inlineHandoff.facts[1], /0x3CE60709/);
  assert.match(inlineHandoff.verified, /rom_info\.py/);

  const displayDone = auto.formatAutonomousDisplayText('All checks green.\n\n<stage_handoff> status: done summary: Stage 1 done. </stage_handoff>');
  assert.equal(displayDone.visible, 'All checks green.');
  assert.equal(displayDone.handoff?.status, 'done');
  assert.equal(displayDone.handoffPending, false);

  const displayStreaming = auto.formatAutonomousDisplayText('Handing off now.\n\n<stage_handoff> status: done summary: partial');
  assert.equal(displayStreaming.visible, 'Handing off now.');
  assert.equal(displayStreaming.handoff, null);
  assert.equal(displayStreaming.handoffPending, true);

  const harvest = auto.harvestStepProgress([
    { t: 'tool', turn: 0, name: 'write', kind: 'edit', status: 'done', path: 'docs/memory-map.md' },
    { t: 'tool', turn: 1, name: 'shell', kind: 'exec', status: 'done', args: { command: 'python scripts/check_dma.py' }, detail: '14/14 valid entries' },
  ]);
  assert.equal(harvest.meaningfulTools, 2);
  assert.deepEqual(harvest.editedFiles, ['docs/memory-map.md']);

  const decision = auto.decideAutonomousNext(state, { text: stage1Output, handoff, harvest, ctxFrac: 0.65 });
  assert.equal(decision.action, 'advance_stage');
  assert.equal(decision.rollover, true);

  state = auto.applyHandoffToProject(state, handoff, harvest);
  assert.equal(state.stages.length, 3);
  assert.equal(state.stages[0].status, 'done');
  assert.equal(state.stages[1].status, 'active');
  assert.equal(state.activeIndex, 1);
  assert.equal(state.stages[2].title, 'Audio Bank & Sequence Table Extraction');

  const rolloverSummary = auto.buildStageRolloverSummary(state, state.stages[0]);
  assert.match(rolloverSummary, /0x00012F00/);
  assert.match(rolloverSummary, /0x80025C00/);
  assert.match(rolloverSummary, /docs\/memory-map\.md/);
  assert.match(rolloverSummary, /Decompress Code Overlays/);

  const stage2Note = auto.buildStageSystemNote(state);
  assert.match(stage2Note, /ACTIVE STAGE — S2: Decompress Code Overlays/);
  assert.match(stage2Note, /0x00012F00/);
  assert.match(stage2Note, /raw PCM audio/);
});

test('handles mid-stage auto-compaction, premature pauses, user questions, and stagnation guard cleanly', async () => {
  const auto = await loadAutonomous();
  let state = auto.setProjectStages(
    auto.createInitialProjectState('chat_guard', 'Decompile functions'),
    [{ title: 'Disassemble main loop', objective: 'Disassemble 0x80025C00..0x80027000', verification: 'Write docs/main_loop.s' }],
  );

  const readHarvest = auto.harvestStepProgress([
    { t: 'tool', turn: 0, name: 'read', kind: 'read', status: 'done', path: 'game.z64' },
  ]);
  // Read-only RE progress near context limit triggers compact_and_continue, NOT wrap up
  const highCtx = auto.decideAutonomousNext(state, {
    text: 'I inspected the first 200 instructions. Next steps: disassemble the branch targets.',
    handoff: null,
    harvest: readHarvest,
    ctxFrac: 0.80,
  });
  assert.equal(highCtx.action, 'compact_and_continue');
  assert.equal(highCtx.rollover, true);

  // Explicit QUESTION pauses cleanly for user
  const qDec = auto.decideAutonomousNext(state, {
    text: 'QUESTION: Should we target IDO 5.3 or GCC 2.7.2 for matching compilation?',
    handoff: null,
    harvest: readHarvest,
    ctxFrac: 0.30,
  });
  assert.equal(qDec.action, 'wait_user');
  assert.match(qDec.reason, /IDO 5\.3/);

  // Zero-progress stagnation pauses cleanly after 3 empty turns
  const emptyHarvest = auto.harvestStepProgress([]);
  state.stageNoProgressTurns = 2;
  const stag = auto.decideAutonomousNext(state, {
    text: 'Still thinking about it.',
    handoff: null,
    harvest: emptyHarvest,
    ctxFrac: 0.25,
  });
  assert.equal(stag.action, 'pause_stagnated');
});

test('persists project state and PROGRESS.md safely on disk and inspects single-binary workspaces', async () => {
  const auto = await loadAutonomous();
  const root = mkdtempSync(path.join(tmpdir(), 'lmx-auto-state-'));
  try {
    const projectDir = path.join(root, 'n64-re');
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(path.join(projectDir, 'game.z64'), Buffer.from([0x80, 0x37, 0x12, 0x40, 0x00, 0x00, 0x00, 0x0F]));
    writeFileSync(path.join(root, 'outside.md'), '# Secret\nShould never be read.');

    const brief = await inspectWorkspaceBrief(projectDir, '../outside.md');
    assert.ok(brief);
    assert.equal(brief.entries.some((e) => e.name === 'game.z64' && e.bytes === 8), true);
    assert.equal(brief.notes.some((n) => n.text.includes('Should never be read')), false);

    const state = auto.setProjectStages(
      auto.createInitialProjectState('chat/unsafe:id', 'Reverse engineer game.z64'),
      [{ title: 'Inspect ROM header', objective: 'Parse header fields', verification: 'Verify magic bytes' }],
      ['ROM magic is 0x80371240'],
    );
    const md = auto.renderProgressMarkdown(state);
    const saved = await saveProjectState(projectDir, state.chatId, state, md);
    assert.equal(saved.ok, true);
    assert.ok(saved.progressPath && saved.progressPath.endsWith('PROGRESS.md'));

    const loaded = await loadProjectState(projectDir, state.chatId);
    assert.ok(loaded && loaded.state);
    const hydrated = auto.hydrateProjectState(loaded.state);
    assert.ok(hydrated);
    assert.equal(hydrated.stages.length, 1);
    assert.equal(hydrated.facts[0], 'ROM magic is 0x80371240');

    const diskMd = readFileSync(saved.progressPath, 'utf8');
    assert.match(diskMd, /ROM magic is 0x80371240/);
    assert.match(diskMd, /Inspect ROM header/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('compact.ts plainNotes preserves edited files and shell outputs for fallback rollover', async () => {
  const compact = await loadCompact();
  const notes = compact.plainNotes([
    { role: 'user', content: 'Reverse engineer game.z64' },
    {
      role: 'assistant',
      content: '',
      tool_calls: [
        { name: 'write', args: { path: 'docs/memory-map.md', content: '# Map' } },
        { name: 'shell', args: { command: 'python parse_rom.py' } },
      ],
    },
    { role: 'tool', content: 'Wrote docs/memory-map.md' },
    { role: 'tool', content: 'CRC OK: entry=0x80025C00 segments=14' },
  ]);
  assert.match(notes, /docs\/memory-map\.md/);
  assert.match(notes, /0x80025C00/);
});
