import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runMinutes } from '../ui/js/run-limit.js';

const code = readFileSync(new URL('../ui/js/chat.js', import.meta.url), 'utf8');
const from = code.indexOf('    const putBot = (b) => {');
const to = code.indexOf('    const putCycle =', from);
assert.ok(from >= 0 && to > from, 'compiled putBot callback exists');
const source = code.slice(from, to);
const createHarness = new Function('runMinutes', `
  const live = {id:'bot', name:'Old', schedule:{kind:'daily'}, enabled:true, count:4, since:123, maxRunMinutes:5, folder:'/fixture', history:[{id:'old'}]};
  const jobs=[live], chats=[], saves=[];
  const saveJobs=()=>saves.push(JSON.parse(JSON.stringify(jobs)));
  ${source}
  return {putBot, live, jobs, saves};
`);

test('actual existing bot edit saves changed deadline without resetting schedule or history', () => {
  const {putBot,live,saves} = createHarness(runMinutes);
  const result = putBot({...live,maxRunMinutes:30});
  assert.equal(result, live);
  assert.equal(live.maxRunMinutes,30);
  assert.equal(saves.at(-1)[0].maxRunMinutes,30);
  assert.equal(live.count,4);
  assert.equal(live.since,123);
  assert.deepEqual(live.history,[{id:'old'}]);
});

test('actual existing bot edit clears deadline to unlimited in persisted data', () => {
  const {putBot,live,saves} = createHarness(runMinutes);
  putBot({...live,maxRunMinutes:undefined});
  assert.equal(live.maxRunMinutes,undefined);
  assert.equal('maxRunMinutes' in saves.at(-1)[0],false);
  assert.equal(live.count,4);
});

test('actual creation and edit reject unsupported limits', () => {
  const {putBot,live,saves} = createHarness(runMinutes);
  const fresh = putBot({...live,id:'new',maxRunMinutes:15});
  assert.equal(fresh.maxRunMinutes,15);
  assert.equal(saves.at(-1)[0].maxRunMinutes,15);
  putBot({...fresh,maxRunMinutes:7});
  assert.equal(fresh.maxRunMinutes,undefined);
});
