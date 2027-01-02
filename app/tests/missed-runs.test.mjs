import assert from 'node:assert/strict';
import { test } from 'node:test';
import { nextRun, skipMissedRun, recoveringSchedule } from '../ui/js/jobs.js';

const HOUR = 3600000;
const start = new Date(2027, 0, 2, 8, 0).getTime();
const now = start + 10 * HOUR;
const job = (schedule, patch = {}) => ({
  id: 'example', name: 'Test', prompt: 'example task', thinking: false,
  perm: 'ask', schedule, enabled: true, created: start, count: 0, runs: [], ...patch,
});

test('legacy repeating schedules retain the six-hour catch-up policy', () => {
  const j = job({ kind: 'interval', every: 1, unit: 'hours' });
  assert.equal(nextRun(j, false, start + 2 * HOUR), start + HOUR);
  assert.equal(nextRun(j, false, now), now + HOUR);
  assert.equal(skipMissedRun(j, now), false);
  assert.equal(j.since, undefined);
});

test('opt-in skip persists a cursor and never increments run count', () => {
  const j = job({ kind: 'interval', every: 1, unit: 'hours', missedRuns: 'skip' }, { count: 2 });
  assert.equal(skipMissedRun(j, now), true);
  assert.equal(j.since, now);
  assert.equal(j.count, 2);
  assert.equal(nextRun(j, false, now), now + HOUR);
  const reopened = JSON.parse(JSON.stringify(j));
  assert.equal(skipMissedRun(reopened, now), false);
  assert.equal(nextRun(reopened, false, now), now + HOUR);
});

test('opt-in skip consumes missed one-time work but not future work', () => {
  const missed = job({ kind: 'once', at: start + HOUR, missedRuns: 'skip' });
  const future = job({ kind: 'once', at: now + HOUR, missedRuns: 'skip' });
  assert.equal(skipMissedRun(missed, now), true);
  assert.equal(nextRun(missed, false, now), null);
  assert.equal(skipMissedRun(future, now), false);
  assert.equal(nextRun(future, false, now), now + HOUR);
});

test('run-once coalesces an arbitrarily long interval outage when execution stamps lastRun', () => {
  const j = job({ kind: 'interval', every: 1, unit: 'hours', missedRuns: 'run-once' });
  assert.equal(nextRun(j, false, now), start + HOUR);
  assert.equal(skipMissedRun(j, now), false);
  j.lastRun = now;
  j.count++;
  assert.equal(nextRun(j, false, now), now + HOUR);
  assert.equal(nextRun(JSON.parse(JSON.stringify(j)), false, now), now + HOUR);
});

test('daily, monthly and cron schedules can recover old work once', () => {
  for (const schedule of [
    { kind: 'daily', times: ['09:00'] },
    { kind: 'monthly', dom: 2, times: ['09:00'] },
    { kind: 'cron', cron: '0 9 * * *' },
  ]) {
    const j = job({ ...schedule, missedRuns: 'run-once' });
    assert.equal(nextRun(j, false, now), start + HOUR);
    j.lastRun = now;
    assert.ok(nextRun(j, false, now) > now);
    const skip = job({ ...schedule, missedRuns: 'skip' });
    assert.equal(skipMissedRun(skip, now), true);
    assert.ok(nextRun(skip, false, now) > now);
  }
});

test('startup and a prolonged gap trigger recovery; normal ticks do not', () => {
  assert.equal(recoveringSchedule(undefined, now), true);
  assert.equal(recoveringSchedule(now - 1000, now), false);
  assert.equal(recoveringSchedule(now - 15000, now), false);
  assert.equal(recoveringSchedule(now - 15001, now), true);
  assert.equal(recoveringSchedule(now + 1000, now), false);
});

test('skip respects disabled, empty, manual and exhausted schedules', () => {
  const s = { kind: 'interval', every: 1, unit: 'hours', missedRuns: 'skip' };
  for (const j of [
    job(s, { enabled: false }), job(s, { prompt: '' }),
    job({ kind: 'manual', missedRuns: 'skip' }),
    job({ ...s, maxRuns: 3 }, { count: 3 }),
    job({ kind: 'loop', missedRuns: 'skip' }),
  ]) {
    assert.equal(skipMissedRun(j, now), false);
    assert.equal(j.since, undefined);
  }
});

test('normal one-second dispatch grace is not skipped', () => {
  const j = job({ kind: 'once', at: now - 1000, missedRuns: 'skip' });
  assert.equal(skipMissedRun(j, now), false);
  assert.equal(nextRun(j, false, now), now - 1000);
});

test('actual scheduler recovery leaves running bots and active cycles untouched', async () => {
  const { readFileSync } = await import('node:fs');
  const compiled = readFileSync(new URL('../ui/js/chat.js', import.meta.url), 'utf8');
  const begin = compiled.indexOf('let ruled = new Set();');
  const end = compiled.indexOf('window.setInterval(tickJobs, 1000);', begin);
  assert.ok(begin >= 0 && end > begin, 'scheduler entry point must be present');
  const scheduler = new Function('jobs', 'cycles', 'ruler', 'busyBot', 'crew', 'Date', 'recoveringSchedule',
    'skipMissedRun', 'store', 'saveJobs', 'maxx', 'renderJobList', 'canStart',
    compiled.slice(begin, end) + '\nreturn tickJobs;');
  const schedule = { kind: 'interval', every: 1, unit: 'hours', missedRuns: 'skip' };
  const busy = job(schedule, { id: 'busy' });
  const idle = job(schedule, { id: 'idle' });
  const active = { ...job(schedule, { id: 'active' }), steps: [{ bot: 'member' }] };
  const inactive = { ...job(schedule, { id: 'inactive' }), steps: [{ bot: 'member2' }] };
  let saves = 0, cycleSaves = 0;
  const tick = scheduler([busy, idle], [active, inactive], () => false, id => id === 'busy',
    [{ cycleRun: { cycle: active } }], { now: () => now }, recoveringSchedule, skipMissedRun,
    { save: name => { assert.equal(name, 'cycles'); cycleSaves++; } }, () => saves++,
    { render() {} }, () => {}, () => false);
  tick();
  assert.equal(idle.since, now);
  assert.equal(inactive.since, now);
  assert.equal(busy.since, undefined);
  assert.equal(active.since, undefined);
  assert.equal(saves, 1);
  assert.equal(cycleSaves, 1);
});
