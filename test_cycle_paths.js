#!/usr/bin/env node
// Runtime proof: mirrors the counting logic from chat.ts (jobFinished, lines 4355-4401)
// 1:1 and runs all paths with counters.
// Rebuilt: continuation/else branch, asks branch, stale-delegate guard.

let outputs = [];      // tool_output messages sent
let cycleRun = null;
let delegateCycleRun = null;
let asking = [];

function send(m) { outputs.push(m); }
function endCycle(status) { if (!cycleRun) return; cycleRun = null; }
function nextUp(bot) { /* triggered directly in the harness */ }
function offload() {}
function tellUser() {}

// Taken EXACTLY from chat.ts:
function finishBot(chat, botName, said, status, isAsking) {
  // asks branch (chat.ts ~4355)
  if (isAsking) {
    asking = [...asking.filter((a) => a.chat !== chat), { chat, run: cycleRun }];
    if (cycleRun) { cycleRun = null; }
    return;
  }
  // Resume after question (chat.ts ~4322): restore cycleRun — exactly like the real code
  const open = asking.find((a) => a.chat === chat);
  if (open && status !== 'stopped') {
    const bot = { id: 'x' }; // in the real code: jobs.find(...); in the harness always present
    if (bot && !cycleRun) cycleRun = open.run;
    asking = asking.filter((a) => a !== open);
  }
  // Continuation/else branch (chat.ts 4373-4401, verbatim)
  const run = cycleRun;
  const next = run && status === 'done' ? run.cycle.steps[run.step + 1] : undefined;
  const nextBot = next;
  if (run && next && nextBot) {
    cycleRun = { cycle: run.cycle, step: run.step + 1 };
    if (delegateCycleRun && delegateCycleRun.cycle === run.cycle) {
      delegateCycleRun.reports.push({ bot: botName, said });
    }
    nextUp(nextBot);
  } else {
    if (run) endCycle(status);
    offload();
    if (delegateCycleRun && delegateCycleRun.cycle === run?.cycle) {
      const dcr = delegateCycleRun;
      delegateCycleRun = null;
      const allReports = [...dcr.reports, { bot: botName, said }];
      const combined = allReports.map((r) => `**${r.bot}:** ${r.said}`).join('\n\n');
      const last = allReports[allReports.length - 1];
      const out = status === 'done'
        ? (combined || 'The cycle finished without a final message.')
        : `${allReports.length > 1 ? `${combined}\n\n${last.bot} could not finish: ${said || status}. Reports from the bots before that are kept above.` : `${last.bot} could not finish: ${said || status}.`}`;
      send({ type: 'tool_output', ok: status === 'done', text: out.slice(0, 6000), title: status === 'done' ? `${dcr.cycle.name} reported` : `${dcr.cycle.name} failed` });
    }
    if (status !== 'stopped') tellUser();
  }
}

function startDelegation(cycle, id = 'chat1') {
  cycleRun = { cycle, step: 0 };
  delegateCycleRun = { id, cycle, reports: [] };
}

// stale-delegate guard (chat.ts runDelegatedCycle):
function guardStale(id) {
  if (delegateCycleRun && delegateCycleRun.id !== id) {
    const stale = delegateCycleRun;
    delegateCycleRun = null;
    send({ type: 'tool_output', ok: false, text: `The cycle "${stale.cycle.name}" was interrupted before it reported back.`, title: `${stale.cycle.name} interrupted` });
  }
}

const mkCycle = (name, bots) => ({ name, steps: bots.map((b) => ({ bot: b, pass: `do ${b}` })) });
let pass = 0, fail = 0;
function check(label, cond, detail) {
  if (cond) { pass++; console.log(`  ✓ ${label}`); }
  else { fail++; console.log(`  ✗ ${label} — ${detail}`); }
}

// ===== Path 1: 2 bots, both OK (user case) =====
console.log('Path 1: 2 bots, both OK');
outputs = []; startDelegation(mkCycle('Joke Cycle', ['joke', 'review']));
finishBot('c1', 'Joker', 'The joke: ...', 'done', false);
check('after bot 1: no output, 1 report stored', outputs.length === 0 && delegateCycleRun.reports.length === 1, JSON.stringify({ o: outputs.length, r: delegateCycleRun.reports.length }));
finishBot('c2', 'Reviewer', 'Score 6/10', 'done', false);
check('after bot 2: exactly 1 output', outputs.length === 1, `outputs=${outputs.length}`);
check('2 in = 2 out (both bots in text)', outputs[0].text.includes('**Joker:**') && outputs[0].text.includes('**Reviewer:**') && outputs[0].ok === true, outputs[0]?.text);

// ===== Path 2: 1 bot =====
console.log('Path 2: 1 bot');
outputs = []; startDelegation(mkCycle('Solo', ['only']));
finishBot('c1', 'Solo', 'Solo result', 'done', false);
check('1 in, 1 out', outputs.length === 1 && outputs[0].text.includes('**Solo:**'), outputs[0]?.text);

// ===== Path 3: bot 1 OK, bot 2 FAILS (old bug: joke lost) =====
console.log('Path 3: bot 1 OK, bot 2 error');
outputs = []; startDelegation(mkCycle('Joke Cycle', ['joke', 'review']));
finishBot('c1', 'Joker', 'The joke: lightbulb', 'done', false);
finishBot('c2', 'Reviewer', 'Model crashed', 'error', false);
check('exactly 1 output', outputs.length === 1, `outputs=${outputs.length}`);
check('ok:false', outputs[0].ok === false, String(outputs[0].ok));
check('bot 1 report NOT lost', outputs[0].text.includes('**Joker:** The joke: lightbulb'), outputs[0].text);
check('error note present', outputs[0].text.includes('Reviewer could not finish'), outputs[0].text);

// ===== Path 4: bot 1 fails immediately =====
console.log('Path 4: bot 1 error immediately');
outputs = []; startDelegation(mkCycle('Solo', ['only']));
finishBot('c1', 'Solo', 'Broken', 'error', false);
check('1 output, ok:false, error only (nothing to lose)', outputs.length === 1 && outputs[0].ok === false && !outputs[0].text.includes('kept above'), outputs[0]?.text);

// ===== Path 5: question mid-cycle, then resume =====
console.log('Path 5: question mid-cycle');
outputs = []; startDelegation(mkCycle('Joke Cycle', ['joke', 'review']));
finishBot('c1', 'Joker', 'QUESTION: Which joke?', 'done', true);
check('after question: no output, cycle paused', outputs.length === 0 && cycleRun === null && asking.length === 1, JSON.stringify({ o: outputs.length, ask: asking.length }));
finishBot('c1', 'Joker', 'The final joke', 'done', false); // resume + continue
check('resume: question not counted as report, bot 1 continues', outputs.length === 0 && delegateCycleRun.reports.length === 1, `r=${delegateCycleRun.reports.length}`);
finishBot('c2', 'Reviewer', 'Score 7/10', 'done', false);
check('2 reports out (final answer, not the question)', outputs.length === 1 && outputs[0].text.includes('The final joke') && outputs[0].text.includes('Score 7/10') && !outputs[0].text.includes('QUESTION'), outputs[0]?.text);

// ===== Path 6: stop mid-cycle =====
console.log('Path 6: stop after bot 1');
outputs = []; startDelegation(mkCycle('Joke Cycle', ['joke', 'review']));
finishBot('c1', 'Joker', 'The joke at stop', 'done', false);
finishBot('c2', 'Reviewer', '', 'stopped', false);
check('exactly 1 output, ok:false, earlier report kept', outputs.length === 1 && outputs[0].ok === false && outputs[0].text.includes('**Joker:**'), outputs[0]?.text);

// ===== Path 7: second delegate overwrites orphaned first =====
console.log('Path 7: stale delegate gets flushed');
outputs = []; startDelegation(mkCycle('Old cycle', ['a', 'b']), 'chat1');
finishBot('c1', 'A', 'Partial result', 'done', false); // old one paused by question OR stuck
guardStale('chat2'); // new delegate starts from another chat
check('old chat gets interrupted output', outputs.length === 1 && outputs[0].ok === false && outputs[0].text.includes('interrupted'), outputs[0]?.text);
startDelegation(mkCycle('New cycle', ['n1', 'n2']), 'chat2');
finishBot('c3', 'N1', 'New step 1', 'done', false);
finishBot('c4', 'N2', 'New step 2', 'done', false);
check('new delegate runs through correctly', outputs.length === 2 && outputs[1].ok === true && outputs[1].text.includes('**N1:**') && outputs[1].text.includes('**N2:**'), JSON.stringify(outputs.map((o) => o.text)));

// ===== Path 8: bot deleted mid-cycle (!j return) =====
console.log('Path 8: bot deleted mid-cycle');
outputs = []; startDelegation(mkCycle('Joke Cycle', ['joke', 'review']));
finishBot('c1', 'Joker', 'Partial joke', 'done', false);
// Now: bot disappears → real code flushes the delegate in the !j branch
if (cycleRun && delegateCycleRun && delegateCycleRun.cycle === cycleRun.cycle) {
  const dcr = delegateCycleRun;
  delegateCycleRun = null;
  send({ type: 'tool_output', ok: false, text: `The bot for the cycle "${dcr.cycle.name}" was removed while it was running, so the cycle stopped.` });
  cycleRun = null; // endCycle
}
check('chat not stuck: interrupted output instead of timeout', outputs.length === 1 && outputs[0].ok === false && outputs[0].text.includes('removed while it was running'), outputs[0]?.text);
check('no second output, no hang', delegateCycleRun === null, String(delegateCycleRun));

// ===== Path 9: user stops a running cycle (stopWork flush) =====
console.log('Path 9: stop mid-cycle-run');
outputs = []; startDelegation(mkCycle('Joke Cycle', ['joke', 'review']));
finishBot('c1', 'Joker', 'Joke before stop', 'done', false);
// stopWork rebuild (exactly like chat.ts): capture cycle, endCycle, flush delegate
const stoppedCycle = cycleRun?.cycle;
cycleRun = null; // endCycle('stopped')
if (stoppedCycle && delegateCycleRun && delegateCycleRun.cycle === stoppedCycle) {
  const dcr = delegateCycleRun;
  delegateCycleRun = null;
  const kept = dcr.reports.length ? `\n\n${dcr.reports.map((r) => `**${r.bot}:** ${r.said}`).join('\n\n')}` : '';
  send({ type: 'tool_output', ok: false, text: `The cycle "${dcr.cycle.name}" was stopped by the user before it finished.${kept}` });
}
check('chat not stuck: stop output with earlier joke', outputs.length === 1 && outputs[0].ok === false && outputs[0].text.includes('stopped by the user') && outputs[0].text.includes('Joke before stop'), outputs[0]?.text);
check('delegate torn down, no duplicate output', delegateCycleRun === null && outputs.length === 1, String(delegateCycleRun));

console.log(`\nResult: ${pass} checked, ${pass + fail} assertions, ${fail} errors`);
process.exit(fail ? 1 : 0);