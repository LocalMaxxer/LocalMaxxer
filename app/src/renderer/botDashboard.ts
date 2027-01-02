import type { Bot, Cycle } from './bots.js';
import { ruler } from './bots.js';
import { beat, h } from './dom.js';
import { nextRun } from './jobs.js';
import type { Work } from './maxxbot.js';

type State = 'waiting' | 'running' | 'queued' | 'failed' | 'other';
interface Row { bot: Bot; state: State; detail: string }
interface DashboardDeps {
  bots(): Bot[];
  cycles(): Cycle[];
  work(): Work[];
  openChat(b: Bot): void;
}

const lanes: { state: State; label: string }[] = [
  { state: 'waiting', label: 'Awaiting approval or answer' },
  { state: 'running', label: 'Running' },
  { state: 'queued', label: 'Queued / due' },
  { state: 'failed', label: 'Last run failed' },
  { state: 'other', label: 'Other' },
];

export function dashboardRows(bots: Bot[], cycles: Cycle[], work: Work[], now = Date.now()): Row[] {
  const due = (x: Bot | Cycle) => {
    const n = nextRun({ ...x, prompt: 'x' } as Bot, false, now);
    return n !== null && n <= now;
  };
  return bots.map((bot): Row => {
    const active = work.find((w) => w.bot === bot.id);
    if (active?.asks) return { bot, state: 'waiting', detail: 'Needs your approval or answer' };
    if (active) return { bot, state: 'running', detail: active.doing || 'Working' };
    if (bot.lastStatus === 'ask') return { bot, state: 'waiting', detail: 'Needs your answer' };
    const boss = ruler(bot, cycles);
    const cycleWork = boss ? work.find((w) => w.cycle === boss.id) : undefined;
    if (boss && cycleWork && boss.steps.slice(Math.max(0, cycleWork.step)).some((s) => s.bot === bot.id)) {
      return { bot, state: 'queued', detail: `Pending step in ${boss.name}` };
    }
    if (!(bot.prompt.trim() || bot.skill)) return { bot, state: 'other', detail: 'Needs a job or skill' };
    if ((!boss && due(bot)) || (boss && !cycleWork && boss.steps[0]?.bot === bot.id && due(boss))) {
      return { bot, state: 'queued', detail: bot.lastStatus === 'error' ? 'Due; last run failed' : 'Due, not started' };
    }
    if (bot.lastStatus === 'error') return { bot, state: 'failed', detail: 'Last recorded run did not finish' };
    if (boss) return { bot, state: 'other', detail: `Runs in ${boss.name}` };
    if (!bot.enabled && bot.schedule.kind !== 'manual') return { bot, state: 'other', detail: 'Paused' };
    if (bot.lastRun && (!bot.lastEnd || bot.lastRun > bot.lastEnd)) return { bot, state: 'other', detail: 'No completion recorded for latest run' };
    return { bot, state: 'other', detail: bot.schedule.kind === 'manual' ? 'Manual run' : 'Not due' };
  });
}

export function botDashboard(deps: DashboardDeps): HTMLElement {
  const root = h('section', { class: 'mb-dashboard', 'aria-label': 'Bot dashboard' },
    h('h2', null, 'Bot dashboard'),
    h('p', null, 'Queued / due means a scheduled run is due or a live cycle has pending steps. It may still be blocked; start is not guaranteed.'));
  const grid = h('div', { class: 'mb-dashboard-grid' });
  const cards = lanes.map(({ state, label }) => {
    const count = h('span', { class: 'mb-dashboard-count', 'aria-live': 'polite' }, '0');
    const list = h('ul', { class: 'mb-dashboard-list' });
    const card = h('details', { class: 'mb-dashboard-card', 'data-state': state },
      h('summary', null, h('span', null, label), count), list);
    grid.append(card);
    return { state, count, list, sig: '' };
  });
  root.append(grid);
  const update = () => {
    const rows = dashboardRows(deps.bots(), deps.cycles(), deps.work());
    for (const card of cards) {
      const all = rows.filter((r) => r.state === card.state);
      const sig = JSON.stringify(all.map((r) => [r.bot.id, r.bot.name, r.detail]));
      if (card.sig === sig) continue;
      card.sig = sig;
      if (card.count.textContent !== String(all.length)) card.count.textContent = String(all.length);
      card.list.replaceChildren(...(all.length ? all.map(({ bot, detail }) =>
        h('li', null, h('button', { class: 'mb-dashboard-bot', type: 'button', onclick: () => {
          const current = deps.bots().find((b) => b.id === bot.id);
          if (current) deps.openChat(current);
        } }, h('b', null, bot.name), h('span', null, detail))))
        : [h('li', { class: 'mb-dashboard-empty' }, 'None')]));
    }
  };
  update();
  beat(root, update);
  return root;
}
