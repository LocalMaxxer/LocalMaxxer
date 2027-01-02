import { test } from 'node:test';
import assert from 'node:assert/strict';

const { parseCron, nextRun, describe, clock } = await import(process.env.JOBS_TEST_MODULE ?? '../ui/js/jobs.js');
const base = new Date(2027, 0, 1, 10).getTime(); // Friday
const job = (schedule, overrides = {}) => ({ id: 'test', name: 'test', prompt: 'run', enabled: true, schedule, created: base, count: 0, ...overrides });
const cron = (expr) => job({ kind: 'cron', cron: expr });
const days = (expr) => [...parseCron(expr).dow].sort((a,b)=>a-b);

test('numeric Sunday 7 is one weekday, not every day', () => {
  assert.deepEqual(days('0 9 * * 7'), [0]);
  assert.deepEqual(days('0 9 * * 7-7'), [0]);
  assert.equal(nextRun(cron('0 9 * * 7'), false, base), new Date(2027,0,3,9).getTime());
});
test('range ending in 7 includes Sunday', () => {
  assert.deepEqual(days('0 9 * * 5-7'), [0,5,6]);
  assert.deepEqual(days('0 9 * * 6,7'), [0,6]);
  assert.deepEqual(days('0 9 * * 0-7'), [0,1,2,3,4,5,6]);
  const saturday = new Date(2027,0,2,10).getTime();
  assert.equal(nextRun(job({kind:'cron',cron:'0 9 * * 5-7'},{created:saturday}),false,saturday), new Date(2027,0,3,9).getTime());
});
test('rejects malformed cron steps and ranges', () => {
  for (const expr of ['0 9 * * 2/3/4','0 9 * * 2/','0 9 * * */0','0 9 * * 1-2-3','0 9 * * 1/1e2','0 9 * * 8','0 9 * * 3-2']) assert.equal(parseCron(expr),null,expr);
});
test('rejects empty list members', () => {
  for (const expr of ['0 9 * * ,','0 9 * * ,2','0 9 * * 2,','0 9 * * 1,,2','0 9 * , *']) assert.equal(parseCron(expr),null,expr);
});
test('rejects invented names; accepts exact abbreviated and full names', () => {
  assert.equal(parseCron('0 9 * * sundayXYZ'),null);
  assert.equal(parseCron('0 9 * janXYZ sun'),null);
  assert.deepEqual(days('0 9 * JANUARY sunday'),[0]);
  assert.deepEqual(days('0 9 * jan SUN'),[0]);
});
test('invalid time never silently runs at a different time', () => {
  for (const t of ['24:99','bad','15:60','99:00']) {
    assert.equal(nextRun(job({kind:'daily',times:[t]}),false,base),null,t);
    assert.equal(nextRun(job({kind:'monthly',times:[t],dom:2}),false,base),null,t);
    assert.equal(clock(t),'Invalid time');
    assert.match(describe({kind:'daily',times:[t]}),/valid daily time/);
  }
  assert.equal(nextRun(job({kind:'daily',times:['20:00','bad']}),false,base),null);
});
test('invalid month day cannot become a previous month date', () => {
  for (const dom of [0,-1,32,1.5]) {
    const schedule={kind:'monthly',times:['09:00'],dom};
    assert.equal(nextRun(job(schedule),false,base),null);
    assert.match(describe(schedule),/valid day/);
  }
});
test('existing valid day/time/interval/cron behavior is preserved', () => {
  assert.equal(nextRun(job({kind:'daily',times:['09:00','11:00']}),false,base),new Date(2027,0,1,11).getTime());
  assert.equal(nextRun(job({kind:'daily',times:['9:00'],days:[1]}),false,base),new Date(2027,0,4,9).getTime());
  assert.equal(nextRun(job({kind:'interval',every:30,unit:'minutes'}),false,base),base+30*60_000);
  assert.deepEqual(days('0 9 * * */2'),[0,2,4,6]);
  assert.deepEqual(days('0 9 * * MON-FRI'),[1,2,3,4,5]);
  assert.equal(nextRun(cron('@weekly'),false,base),new Date(2027,0,3,0).getTime());
  const b=new Date(2027,1,1).getTime();
  assert.equal(nextRun(job({kind:'monthly',times:['09:00'],dom:31},{created:b}),false,b),new Date(2027,1,28,9).getTime());
});
test('invalid cron alias names do not throw', () => {
  for (const expr of ['constructor','__proto__','toString']) assert.equal(parseCron(expr),null);
});
test('disabled, running, expired once and manual remain ineligible', () => {
  assert.equal(nextRun(cron('0 9 * * 7'),true,base),null);
  assert.equal(nextRun(job({kind:'daily',times:['11:00']},{enabled:false}),false,base),null);
  assert.equal(nextRun(job({kind:'once',at:base-1},{lastRun:base}),false,base),null);
  assert.equal(nextRun(job({kind:'manual'}),false,base),null);
});
