import test from 'node:test';
import assert from 'node:assert/strict';
import { RunLimit, checkRunLimits, runMinutes } from '../ui/js/run-limit.js';

test('old and invalid preferences stay unlimited', () => {
  for (const value of [undefined, null, 0, -1, 0.1, 6, Infinity, NaN, '15']) {
    assert.equal(runMinutes(value), undefined);
    const limit = new RunLimit(value, 0);
    limit.check(9_999_999, () => assert.fail('unlimited run stopped'));
    assert.equal(limit.timedOut, false);
  }
});

test('deadline snapshot is exact, cancels once and records timeout before dispatch', () => {
  const limit = new RunLimit(5, 123);
  let cancels = 0;
  const cancel = () => { assert.equal(limit.timedOut, true); cancels++; };
  limit.check(300_122, cancel);
  assert.equal(cancels, 0);
  limit.check(300_123, cancel);
  limit.check(900_000, cancel);
  assert.equal(cancels, 1);
});

test('scheduler stops only due active bot and passes exact run to cancellation', () => {
  const a = { id: 'first' }, b = { id: 'second' };
  const shifts = [{ s: { botRun: { chat: a } } }, { s: { botRun: { chat: b } } }, { s: { botRun: null } }];
  const limits = new WeakMap([[a, new RunLimit(5, 0)], [b, new RunLimit(15, 0)]]);
  const stopped = [];
  checkRunLimits(shifts, limits, 300_000, () => true, (shift, chat) => stopped.push([shift, chat]));
  assert.deepEqual(stopped, [[shifts[0], a]]);
  // A user-cancelled/finished run no longer carries a deadline.
  limits.delete(b);
  checkRunLimits(shifts, limits, 1_000_000, () => true, (shift, chat) => stopped.push([shift, chat]));
  assert.deepEqual(stopped, [[shifts[0], a]]);
});

test('pending engine cancellation defers other due stops without losing deadline', () => {
  const a = {}, b = {};
  const shifts = [{ s: { botRun: { chat: a } } }, { s: { botRun: { chat: b } } }];
  const limits = new WeakMap([[a, new RunLimit(5, 0)], [b, new RunLimit(5, 0)]]);
  const stopped = [];
  let closing = false;
  const stop = (_, chat) => { stopped.push(chat); closing = true; };
  checkRunLimits(shifts, limits, 300_000, () => !closing, stop);
  assert.deepEqual(stopped, [a]);
  assert.equal(limits.get(b).timedOut, false);
  closing = false;
  checkRunLimits(shifts, limits, 301_000, () => !closing, stop);
  assert.deepEqual(stopped, [a, b]);
});

import { readFileSync } from 'node:fs';
const code = readFileSync(new URL('../ui/js/chat.js', import.meta.url), 'utf8');
function extract(start, end) {
  const first = code.indexOf(start), last = code.indexOf(end, first);
  assert.ok(first >= 0 && last > first, 'compiled run functions are present');
  return code.slice(first, last);
}
const stopSource = extract('    function stop() {', '    function addText(');
const finishSource = extract('    function jobFinished(', '    function tellUser(');

// Exercise the actual compiled Stop and jobFinished functions with isolated
// IPC and render fakes rather than launching a real engine or real tool.
function botHarness(waitingForEngine = false) {
  const go = new Function('RunLimit', 'checkRunLimits', `
    const job = {id:'bot', name:'Bot'};
    const next = {id:'next', name:'Next'};
    const msg = {role:'assistant',text:'Partial report',steps:[{t:'tool',status:'ask'}]};
    const chat = {jobId:job.id,messages:[msg]};
    let active = {id:'gen-1',chat,msg,turn:1};
    let waiting = ${waitingForEngine ? "[{id:'gen-1'}]" : "[]"}, closing = null, loading = true;
    let botRun = {bot:job,chat}, asking = [], cycleRun = {cycle:{name:'Cycle',steps:[{bot:job.id},{bot:next.id}]},step:0};
    const jobs=[job,next], botLimits=new WeakMap([[chat,new RunLimit(5,0)]]);
    const sent=[], notified=[], ended=[], advanced=[], saves=[];
    const send=x=>sent.push(x), saveJobs=()=>saves.push(job.lastStatus);
    const handleMsg=m=>{active=null; jobFinished(chat,msg,m.cancelled?'stopped':'done');};
    const answering=()=>!!active;
    const window={lmx:{keepAwake:async()=>{}}}, persist=()=>{}, offload=()=>{};
    const endCycle=status=>{ended.push(status);cycleRun=null;};
    const nextUp=b=>advanced.push(b.id);
    const tellUser=(_,text)=>notified.push(text), questionIn=()=>null;
    const renderChatList=()=>{}, renderJobView=()=>{}, view='job';
    ${stopSource}
    ${finishSource}
    return {job,chat,sent,notified,ended,advanced,saves,stop,
      tick:now=>checkRunLimits([{s:{botRun}}],botLimits,now,()=>!closing,()=>stop())};
  `);
  return go(RunLimit, checkRunLimits);
}

test('actual timeout dispatch while an approval is pending cancels one generation, stops cycle, and preserves partial report', () => {
  const a = botHarness();
  a.tick(300_000);
  a.tick(600_000);
  assert.deepEqual(a.sent, [{type:'cancel',id:'gen-1'}]);
  assert.deepEqual(a.ended, ['stopped']);
  assert.deepEqual(a.advanced, []);
  assert.equal(a.job.lastStatus, 'stopped');
  assert.match(a.job.lastStopReason, /5-minute time limit/);
  assert.equal(a.chat.messages[0].text, 'Partial report');
  assert.equal(a.notified.length, 1);
  assert.match(a.chat.messages[1].text, /time limit/);
});

test('actual user cancellation remains stopped without timeout reason or notification', () => {
  const a = botHarness();
  a.stop();
  a.tick(600_000);
  assert.deepEqual(a.sent, [{type:'cancel',id:'gen-1'}]);
  assert.equal(a.job.lastStatus, 'stopped');
  assert.equal(a.job.lastStopReason, undefined);
  assert.deepEqual(a.notified, []);
  assert.equal(a.chat.messages.length, 1);
});

test('actual timeout before engine dispatch removes queued generation rather than sending unrelated IPC cancel', () => {
  const a = botHarness(true);
  a.tick(300_000);
  assert.deepEqual(a.sent, []);
  assert.deepEqual(a.ended, ['stopped']);
  assert.equal(a.job.lastStatus, 'stopped');
  assert.match(a.job.lastStopReason, /time limit/);
});
