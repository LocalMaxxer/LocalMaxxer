import { ModelRec, Skill } from './api.js';
import { askBox } from './ask.js';
import { Bot, Cycle, ruler } from './bots.js';
import { ctxWord, factsOf } from './facts.js';
import { COLORS, Look, Mood, PLAIN, botAvatar, cycleMark } from './botface.js';
import { beat, h, icon, PC } from './dom.js';
import { nextRun, whenText } from './jobs.js';
import { makerMark } from './maker.js';
import { ring } from './ring.js';
import { scheduleEditor } from './schedule.js';
import { select } from './select.js';

export interface Work {
  bot: string | null;
  cycle: string | null;
  step: number;
  doing: string;
  asks: boolean;
}

export interface MaxxDeps {
  bots(): Bot[];
  cycles(): Cycle[];
  work(): Work[];
  save(): void;
  blankBot(first?: Partial<Bot>): Bot;
  blankCycle(): Cycle;
  putBot(b: Bot): Bot;
  putCycle(c: Cycle): Cycle;
  removeBot(b: Bot): void;
  removeCycle(c: Cycle): void;
  run(b: Bot): void;
  runCycle(c: Cycle): void;
  stop(id: string): void;
  openChat(b: Bot): void;
  pickFolder(): Promise<string | null>;
  models(): ModelRec[];
  modelFor(b: Bot): ModelRec | null;
  makerOf(id: string): string;
  contexts(m: ModelRec | null): number[];
  skills(): Promise<Skill[]>;
  saveSkill(id: string | null, text: string): Promise<Skill | null>;
  importSkill(file?: string): Promise<Skill | null>;
  skillText(id: string): Promise<string | null>;
  mic(put: (text: string) => void): HTMLElement;
  getModel(): void;
  toast(text: string): void;
  changed(): void;
  show(): void;
}

type Page = { at: 'home' } | { at: 'bot'; id: string } | { at: 'cycle'; id: string };
interface Draft<T> {
  it: T;
  was: string;
  fresh: boolean;
}

const SOON = 2 * 60_000;
const K = (n: number) => (n >= 1048576 ? `${n / 1048576}M` : `${n / 1024}K`);
const copy = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;
const botSig = (b: Bot) => JSON.stringify([b.name, b.label ?? '', b.look, b.prompt, b.skill ?? '', b.skills ?? [], b.schedule, b.enabled, b.model ?? '', b.context ?? 0, b.thinking, b.folder ?? '', b.alert]);
const cycleSig = (c: Cycle) => JSON.stringify([c.name, c.steps, c.schedule, c.enabled]);

export function createMaxxBot(deps: MaxxDeps) {
  const el = h('main', { class: 'mb hidden' });
  let page: Page = { at: 'home' };
  let bot: Draft<Bot> | null = null;
  let cycle: Draft<Cycle> | null = null;
  let stash: { cycle: Draft<Cycle>; spot: number } | null = null;
  let spot = 0;
  let more = false;
  let editing: string | null = null;
  let drawn = '';

  const botOf = (id: string) => deps.bots().find((b) => b.id === id) ?? null;
  const cycleOf = (id: string) => deps.cycles().find((c) => c.id === id) ?? null;
  const isRunning = (id: string) => deps.work().some((w) => w.bot === id);
  const workOf = (id: string) => deps.work().find((w) => w.cycle === id);
  const paused = (x: Bot | Cycle) => !x.enabled && x.schedule.kind !== 'manual';
  const bossOf = (x: Bot | Cycle): Cycle | undefined => ('steps' in x ? undefined : ruler(x, deps.cycles()));
  const nextOf = (x: Bot | Cycle) => nextRun({ ...(bossOf(x) ?? x), prompt: 'x' } as unknown as Bot, false);
  const aboutModel = (m: ModelRec): string => {
    if (m.own) return m.name;
    const f = factsOf(m.id);
    return [f.params, f.context ? `${ctxWord(f.context)} context` : ''].filter(Boolean).join(' · ') || m.name;
  };
  const ready = (b: Bot) => !!b.prompt.trim() || !!b.skill || !!(b.skills?.length);

  const timed = (x: Bot | Cycle): Mood => {
    if (paused(x)) return 'sleep';
    const n = nextOf(x);
    return n !== null ? (n - Date.now() < SOON ? 'soon' : 'plan') : 'sleep';
  };
  const mood = (id: string) => (): Mood => {
    const b = botOf(id);
    if (!b) return 'sleep';
    if (isRunning(id)) return 'work';
    if (b.lastStatus === 'ask') return 'ask';
    if (b.lastEnd && Date.now() - b.lastEnd < 60_000 && b.lastStatus === 'done') return 'done';
    if (b.lastStatus === 'error') return 'bad';
    return timed(b);
  };
  const cycleMood = (id: string) => (): Mood => {
    const c = cycleOf(id);
    if (!c) return 'sleep';
    if (workOf(id)) return 'work';
    if (c.lastStatus === 'ask') return 'ask';
    return timed(c);
  };

  const ago = (t: number) => {
    const s = Math.max(0, (Date.now() - t) / 1000);
    return s < 90 ? 'just now' : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 129600 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} days ago`;
  };
  const planned = (x: Bot | Cycle): string | null => {
    const boss = bossOf(x);
    if (boss) return `Runs in “${boss.name}”`;
    if (paused(x)) return 'Paused';
    const n = nextOf(x);
    if (n === null) return null;
    const left = n - Date.now();
    return left <= 0 ? 'Runs when you are done' : left < SOON ? `Runs in ${Math.max(1, Math.round(left / 1000))} s` : `Runs ${whenText(n)}`;
  };
  const ended = (x: Bot | Cycle): string => (x.lastStatus === 'error' ? 'Did not finish' : x.lastEnd ? `${x.lastStatus === 'stopped' ? 'Stopped' : 'Done'} ${ago(x.lastEnd)}` : 'Ready');
  const status = (b: Bot): string => {
    const w = deps.work().find((x) => x.bot === b.id);
    if (w) return w.doing || 'Working';
    if (b.lastStatus === 'ask') return 'Needs your answer';
    if (!ready(b)) return 'Needs a job';
    return planned(b) ?? ended(b);
  };
  const cycleStatus = (c: Cycle): string => {
    const w = workOf(c.id);
    if (w?.asks) return 'Needs your answer';
    if (w) return `Bot ${w.step + 1} of ${c.steps.length} is working`;
    if (c.lastStatus === 'ask') return 'Needs your answer';
    if (!c.steps.length) return 'No bots yet';
    return planned(c) ?? ended(c);
  };
  const live = (cls: string, text: () => string): HTMLElement => {
    const e = h('span', { class: cls }, text());
    beat(e, () => {
      const v = text();
      if (e.textContent !== v) e.textContent = v;
    });
    return e;
  };

  const go = (p: Page) => {
    page = p;
    if (p.at !== 'bot') bot = null;
    if (p.at !== 'cycle') cycle = null;
    if (p.at === 'home') stash = null;
    editing = null;
    more = false;
    el.scrollTop = 0;
    draw();
    deps.changed();
  };
  const face = (look: Look, m: Mood | (() => Mood), px: number, cls = '') => botAvatar(look, m, px, cls) as unknown as Node;
  const mark = (px: number, looks: Look[] = [], m: Mood | (() => Mood) = 'idle') => cycleMark(px, looks, m) as unknown as Node;

  const dirty = (): boolean => (page.at === 'bot' && !!bot && (editing !== null || botSig(bot.it) !== bot.was)) || (page.at === 'cycle' && !!cycle && cycleSig(cycle.it) !== cycle.was) || !!stash;

  function holds(next: () => void): boolean {
    if (!dirty()) {
      if (page.at !== 'home') {
        bot = null;
        cycle = null;
        stash = null;
        page = { at: 'home' };
      }
      return false;
    }
    const d = (bot ?? cycle)!;
    const kind = bot ? 'bot' : 'cycle';
    askBox(d.fresh ? `Save this ${kind}?` : 'Save your changes?', d.fresh ? `${d.it.name} is not saved yet.` : `You changed ${d.it.name}.`, [
      { label: 'Do not save', go: () => { go({ at: 'home' }); next(); } },
      { label: 'Save', main: true, go: () => { if (keep()) { go({ at: 'home' }); next(); } } },
    ]);
    return true;
  }
  const leave = (next: () => void) => {
    if (!holds(next)) next();
  };

  function miss(sel: string, text: string): false {
    const box = el.querySelector<HTMLElement>(sel);
    const note = el.querySelector<HTMLElement>('.mb-miss');
    if (note) note.textContent = text;
    box?.classList.add('bad');
    box?.addEventListener('input', () => { box.classList.remove('bad'); if (note) note.textContent = ''; }, { once: true });
    box?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    (box?.matches('textarea, input') ? box : box?.querySelector<HTMLElement>('textarea, input'))?.focus({ preventScroll: true });
    return false;
  }

  function keepBot(): Bot | null {
    if (!bot) return null;
    if (!ready(bot.it)) {
      miss('.mb-job', 'Give the bot a job or a skill first.');
      return null;
    }
    const saved = deps.putBot(bot.it);
    bot = { it: copy(saved), was: botSig(saved), fresh: false };
    return saved;
  }
  function keepCycle(): Cycle | null {
    if (!cycle) return null;
    if (cycle.it.steps.length < 2) {
      miss('.rg-stage', 'Pick at least two bots.');
      return null;
    }
    const saved = deps.putCycle(cycle.it);
    cycle = { it: copy(saved), was: cycleSig(saved), fresh: false };
    return saved;
  }
  const keep = (): boolean => (bot ? !!keepBot() : cycle ? !!keepCycle() : true);

  const editBot = (b: Bot) => {
    const it = settle(copy(b));
    bot = { it, was: botSig(it), fresh: false };
    go({ at: 'bot', id: b.id });
  };
  const newBot = (first?: Partial<Bot>) => {
    const it = settle(deps.blankBot());
    const was = botSig(it);
    bot = { it: { ...it, ...first }, was, fresh: true };
    go({ at: 'bot', id: it.id });
  };
  const editCycle = (c: Cycle) => {
    spot = 0;
    cycle = { it: copy(c), was: cycleSig(c), fresh: false };
    go({ at: 'cycle', id: c.id });
  };
  const newCycle = () => {
    spot = 0;
    const it = deps.blankCycle();
    cycle = { it, was: cycleSig(it), fresh: true };
    go({ at: 'cycle', id: it.id });
  };
  function settle(b: Bot): Bot {
    const m = deps.modelFor(b);
    const sizes = deps.contexts(m);
    if (m && b.model !== m.id) b.model = m.id;
    if (sizes.length && (!b.context || !sizes.includes(b.context))) b.context = sizes.filter((s) => s <= 32768).pop() ?? sizes[0];
    return b;
  }

  const small = (ic: string, title: string, fn: () => void, cls = '') => h('button', { class: `icon-btn sm2 ${cls}`, type: 'button', 'data-tip': title, 'aria-label': title, onclick: (e: Event) => { e.stopPropagation(); fn(); } }, icon(ic, 16)) as HTMLButtonElement;
  const trash = (name: string, fire: () => void, cls = '') => {
    let timer = 0;
    const b = small('trash', `Delete ${name}`, () => {
      if (b.classList.contains('danger')) {
        fire();
        return;
      }
      b.classList.add('danger');
      b.dataset.tip = 'Click again to delete';
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { b.classList.remove('danger'); b.dataset.tip = `Delete ${name}`; }, 3000);
    }, cls);
    return b;
  };
  const dropBot = (b: Bot) => { deps.removeBot(b); go({ at: 'home' }); };
  const dropCycle = (c: Cycle) => { deps.removeCycle(c); go({ at: 'home' }); };

  const goBtn = (name: string, id: string, on: boolean, start: () => void) => {
    const mine = botOf(id);
    const boss = mine && !on ? bossOf(mine) : undefined;
    if (boss) return h('span', { class: 'mb-go ruled', 'data-tip': `Runs in “${boss.name}”`, 'aria-label': `${name} runs in ${boss.name}` }, icon('repeat', 15));
    const label = on ? `Stop ${name}` : `Run ${name}`;
    return h('button', { class: `mb-go ${on ? 'on' : ''}`, type: 'button', 'data-tip': on ? 'Stop' : 'Run', 'aria-label': label, onclick: (e: Event) => { e.stopPropagation(); if (on) deps.stop(id); else start(); } }, icon(on ? 'stop' : 'play', 15));
  };
  const tile = (on: boolean, open: () => void, ...kids: (Node | null)[]) => h('div', { class: `mb-tile ${on ? 'on' : ''}`, role: 'button', tabindex: '0', onclick: open, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) open(); } }, ...kids);
  const runBot = (b: Bot) => {
    if (ready(b)) {
      deps.run(b);
      return;
    }
    editBot(b);
    miss('.mb-job', 'Give the bot a job or a skill first.');
  };
  const runCycle = (c: Cycle) => (c.steps.length ? deps.runCycle(c) : editCycle(c));

  function botTile(b: Bot): HTMLElement {
    const on = isRunning(b.id);
    return tile(on, () => deps.openChat(b),
      h('span', { class: 'mb-face' }, face(b.look, mood(b.id), 40)),
      h('div', { class: 'mb-tt' },
        h('div', { class: 'mb-name', title: b.name }, h('b', null, b.name), b.label?.trim() ? h('span', null, b.label) : null),
        live(`mb-status ${b.lastStatus === 'ask' ? 'ask' : ''}`, () => status(b))),
      h('span', { class: 'mb-tools' }, small('gear', 'Settings', () => editBot(b)), trash(b.name, () => dropBot(b))),
      goBtn(b.name, b.id, on, () => runBot(b)));
  }

  const looksOf = (c: Cycle): Look[] => c.steps.map((s) => botOf(s.bot)).filter((b, i, all): b is Bot => !!b && all.indexOf(b) === i).slice(0, 3).map((b) => b.look);
  function cycleTile(c: Cycle): HTMLElement {
    const on = !!workOf(c.id);
    return tile(on, () => editCycle(c),
      h('span', { class: 'mb-face' }, mark(44, looksOf(c), cycleMood(c.id))),
      h('div', { class: 'mb-tt' },
        h('div', { class: 'mb-name', title: c.name }, h('b', null, c.name), h('span', null, `${c.steps.length} ${c.steps.length === 1 ? 'bot' : 'bots'}`)),
        live(`mb-status ${c.lastStatus === 'ask' ? 'ask' : ''}`, () => cycleStatus(c))),
      h('span', { class: 'mb-tools' }, small('gear', 'Settings', () => editCycle(c)), trash(c.name, () => dropCycle(c))),
      goBtn(c.name, c.id, on, () => runCycle(c)));
  }

  const MANY = 12;
  const finds = { bots: '', cycles: '' };
  let side: 'bots' | 'cycles' = 'bots';
  const busyFirst = <T extends Bot | Cycle>(all: T[]): T[] => {
    const now = new Set(deps.work().flatMap((w) => [w.bot, w.cycle]));
    const rank = (x: T) => (x.lastStatus === 'ask' ? 2 : now.has(x.id) ? 1 : 0);
    return [...all].sort((a, b) => rank(b) - rank(a) || (b.pinned ?? 0) - (a.pinned ?? 0));
  };

  function part<T extends Bot | Cycle>(id: 'bots' | 'cycles', title: string, all: T[], make: (x: T) => HTMLElement, none: HTMLElement | null): HTMLElement {
    const rows = h('div', { class: 'mb-rows' });
    const fill = () => {
      const q = finds[id].trim().toLowerCase();
      const hits = q ? all.filter((x) => `${x.name} ${(x as Bot).label ?? ''} ${(x as Bot).prompt ?? ''}`.toLowerCase().includes(q)) : all;
      rows.replaceChildren(...(hits.length ? hits.map(make) : all.length ? [h('div', { class: 'mb-nohit' }, 'Nothing found')] : none ? [none] : []));
    };
    fill();
    const find = all.length > MANY ? h('input', { class: 'mb-find', type: 'text', value: finds[id], placeholder: 'Find', 'aria-label': `Find in ${title}`, spellcheck: 'false' }) as HTMLInputElement : null;
    find?.addEventListener('input', () => { finds[id] = find.value; fill(); });
    if (!find) finds[id] = '';
    return h('section', { class: `mb-part ${id} ${side === id ? 'front' : ''}`, id: `mb-${id}` },
      h('header', { class: 'mb-part-head' }, h('h2', null, title), h('span', { class: 'mb-n' }, String(all.length)), find),
      rows);
  }

  const people = (names: string[]): string => (names.length < 3 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`);
  function hero(bots: Bot[], cycles: Cycle[]): HTMLElement {
    const asks = [...bots, ...cycles].filter((x) => x.lastStatus === 'ask');
    const works = deps.work().filter((w) => w.bot || w.cycle);
    const names = [...new Set(works.map((w) => (w.bot ? botOf(w.bot)?.name : cycleOf(w.cycle!)?.name)).filter((n): n is string => !!n))];
    const lead = asks[0] ? asks[0] : works[0]?.bot ? botOf(works[0].bot) : null;
    const who = asks.length ? people(asks.map((x) => x.name)) : people(names);
    const does = asks.length ? `${asks.length > 1 ? 'need' : 'needs'} your answer` : names.length ? `${names.length > 1 ? 'are' : 'is'} working` : 'All asleep';
    const target = asks[0] ?? lead;
    const goTo = target ? () => { const b = botOf(target.id); if (b) deps.openChat(b); else editCycle(target as Cycle); } : null;
    const under = () => {
      if (asks.length && names.length) return `${people(names)} ${names.length > 1 ? 'are' : 'is'} working`;
      if (names.length === 1 && works[0]?.bot) return deps.work().find((w) => w.bot === works[0].bot)?.doing || 'Working';
      const soon = [...bots.filter(ready), ...cycles].map((x) => ({ x, n: nextOf(x) })).filter((v): v is { x: Bot | Cycle; n: number } => v.n !== null).sort((a, b) => a.n - b.n)[0];
      return soon ? `${soon.x.name} runs ${whenText(soon.n)}` : 'Nothing is planned';
    };
    const look = lead && 'look' in lead ? lead.look : PLAIN;
    return h('header', { class: 'mb-hello' },
      h('span', { class: 'mb-hello-face' }, face(look, asks.length ? 'ask' : names.length ? 'work' : 'sleep', 64)),
      h(goTo ? 'button' : 'div', goTo ? { class: 'mb-hello-text', type: 'button', onclick: goTo } : { class: 'mb-hello-text' }, h('h1', { title: `${who} ${does}`.trim() }, who ? h('span', null, who) : null, h('b', null, does)), live('mb-hello-sub', under)),
      h('div', { class: 'mb-hello-acts' },
        h('button', { class: 'btn btn-primary', type: 'button', onclick: () => newBot() }, icon('plus', 15), 'New bot'),
        h('button', { class: 'btn btn-primary', type: 'button', onclick: newCycle }, icon('plus', 15), 'New cycle')));
  }

  function home(): HTMLElement[] {
    const bots = deps.bots();
    const cycles = deps.cycles();
    if (!bots.length) {
      return [h('div', { class: 'mb-first' },
        face(PLAIN, 'idle', 76),
        h('h1', null, 'Make your first bot'),
        h('p', null, `Give it a job. It works on this ${PC} and tells you when it is done.`),
        h('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: () => newBot() }, icon('plus', 16), 'New bot'),
      )];
    }
    const tab = (id: 'bots' | 'cycles', title: string, n: number) => h('button', { class: side === id ? 'on' : '', type: 'button', 'aria-pressed': String(side === id), onclick: () => { side = id; draw(); } }, `${title} ${n}`);
    return [
      hero(bots, cycles),
      h('div', { class: 'seg mb-flip' }, tab('bots', 'Bots', bots.length), tab('cycles', 'Cycles', cycles.length)),
      h('div', { class: 'mb-two' },
        part('bots', 'Bots', busyFirst(bots), botTile, null),
        part('cycles', 'Cycles', busyFirst(cycles), cycleTile, h('button', { class: 'mb-none', type: 'button', onclick: newCycle }, mark(44, [], 'idle'), h('span', null, h('b', null, 'Let bots work one after another'), h('span', null, 'The first one hands its result to the next.'))))),
    ];
  }

  const block = (title: string, note: string, ...kids: (HTMLElement | null)[]) => h('section', { class: 'mb-field' }, h('div', { class: 'mb-ft' }, title, note ? h('span', null, note) : null), ...kids);
  const row = (title: string, ...kids: (HTMLElement | null)[]) => h('div', { class: 'mb-set' }, h('span', { class: 'mb-set-t' }, title), h('div', { class: 'mb-set-c' }, ...kids));
  const seg = <T extends string>(value: T, items: [T, string, string][], set: (v: T) => void) => h('div', { class: 'seg' }, ...items.map(([v, label, ic]) => h('button', { class: value === v ? 'on' : '', type: 'button', 'aria-pressed': String(value === v), onclick: () => { set(v); draw(); } }, icon(ic, 14), label)));
  const text = (cls: string, value: string, place: string, max: number, on: (v: string) => void) => {
    const i = h('input', { class: cls, type: 'text', value, placeholder: place, 'aria-label': place, maxlength: String(max), spellcheck: 'false' }) as HTMLInputElement;
    i.addEventListener('input', () => on(i.value));
    return i;
  };
  const cancel = () => {
    if (stash) {
      cycle = stash.cycle;
      spot = stash.spot;
      stash = null;
      page = { at: 'cycle', id: cycle.it.id };
      bot = null;
      draw();
      return;
    }
    go({ at: 'home' });
  };
  const bar = (label: string, ...acts: (HTMLElement | null)[]) => h('div', { class: 'mb-bar' }, h('button', { class: 'mb-back', type: 'button', onclick: () => (stash ? cancel() : leave(() => go({ at: 'home' }))) }, icon('chevron', 15), label), h('span', { class: 'mb-gap' }), ...acts);
  const foot = (now: boolean, on: boolean, save: () => void, start: () => void) => h('div', { class: 'mb-foot' },
    h('span', { class: 'mb-miss', role: 'alert' }),
    h('button', { class: 'btn btn-ghost', type: 'button', onclick: cancel }, 'Cancel'),
    stash
      ? h('button', { class: 'btn btn-primary', type: 'button', onclick: save }, icon('check', 15), 'Save and add')
      : on
        ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => deps.stop(page.at === 'home' ? '' : page.id) }, icon('stop', 15), 'Stop')
        : null,
    ...(stash || on ? [] : [
      h('button', { class: `btn ${now ? 'btn-ghost' : 'btn-primary'}`, type: 'button', onclick: save }, 'Save'),
      now ? h('button', { class: 'btn btn-primary', type: 'button', onclick: start }, icon('play', 15), 'Save and run') : null]));

  function skillBox(b: Bot): HTMLElement {
    const box = h('div', { class: 'mb-skill' });
    const take = (s: Skill | null) => {
      if (!s) return;
      b.skill = s.id;
      b.skillName = s.name;
      if (!b.skills) b.skills = [];
      if (!b.skills.includes(s.id)) b.skills.push(s.id);
      show();
    };
    const show = () => {
      if (editing !== null) {
        const area = h('textarea', { class: 'mb-area code', rows: '14', spellcheck: 'false', 'aria-label': 'Skill' }) as HTMLTextAreaElement;
        area.value = editing;
        area.addEventListener('input', () => { editing = area.value; });
        box.replaceChildren(area, h('div', { class: 'mb-acts end' },
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { editing = null; show(); } }, 'Cancel'),
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => {
            const s = await deps.saveSkill(b.skill ?? null, area.value);
            if (!s) return;
            editing = null;
            take(s);
          } }, icon('check', 14), 'Save skill')));
        area.focus();
        area.setSelectionRange(0, 0);
        area.scrollTop = 0;
        return;
      }
      const line = h('div', { class: 'mb-acts' });
      const chipRow = h('div', { class: 'mb-skill-chips' });
      box.replaceChildren(line, chipRow);
      void deps.skills().then((all) => {
        if (!line.isConnected && box.isConnected) return;
        // Clean up invalid skill references
        if (b.skill && !all.find((s) => s.id === b.skill)) {
          b.skill = undefined;
          b.skillName = undefined;
        }
        if (b.skills) b.skills = b.skills.filter((id) => all.find((s) => s.id === id));
        // Migrate legacy single-skill bots into the array so the chips show them as on
        if (b.skill && !(b.skills ?? []).includes(b.skill)) {
          b.skills = [...(b.skills ?? []), b.skill];
        }
        const active = new Set(b.skills ?? []);
        // Build chips for all skills
        chipRow.replaceChildren(
          ...all.map((s) => {
            const on = active.has(s.id);
            return h('button', {
              class: `mb-skill-chip ${on ? 'on' : ''}`,
              type: 'button',
              title: s.description?.slice(0, 120) || s.name,
              onclick: () => {
                if (!b.skills) b.skills = [];
                const i = b.skills.indexOf(s.id);
                if (i >= 0) b.skills.splice(i, 1);
                else b.skills.push(s.id);
                // Keep b.skill in sync with first skill for editing
                b.skill = b.skills[0] ?? undefined;
                b.skillName = all.find((x) => x.id === b.skill)?.name;
                show();
              },
            },
              icon('book', 13),
              h('span', null, s.name),
              on ? icon('check', 12) : null,
            );
          }),
          h('button', { class: 'mb-skill-chip mb-skill-import', type: 'button', onclick: async () => take(await deps.importSkill()) }, icon('folder', 13), h('span', null, 'Import')),
        );
        // Edit button for the primary skill
        const has = b.skill ? all.find((s) => s.id === b.skill) : null;
        line.replaceChildren(
          h('span', { class: 'mb-skill-label' }, icon('book', 14), 'Skills', all.length ? h('span', { class: 'mb-skill-count' }, String(all.length)) : null),
          has ? small('edit', 'Edit this skill', async () => {
            const t = await deps.skillText(has.id);
            if (t === null) deps.toast('This skill file is gone.');
            else editing = t;
            show();
          }) : h('span', { hidden: true }),
        );
      });
    };
    box.addEventListener('dragover', (e) => { e.preventDefault(); box.classList.add('over'); });
    box.addEventListener('dragleave', () => box.classList.remove('over'));
    box.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      box.classList.remove('over');
      const f = e.dataTransfer?.files[0];
      const p = f ? window.lmx.filePath(f) : '';
      if (p) void deps.importSkill(p).then(take);
    });
    show();
    return box;
  }

  function botPage(d: Draft<Bot>): HTMLElement[] {
    const b = d.it;
    const real = d.fresh ? null : botOf(b.id);
    const on = isRunning(b.id);
    const stage = h('div', { class: 'mb-hero' });
    const dots = h('div', { class: 'mb-dots', role: 'group', 'aria-label': 'Color' });
    const paint = () => {
      stage.replaceChildren(face(b.look, real ? mood(b.id) : 'idle', 84));
      dots.replaceChildren(...COLORS.map(([name, c], i) => h('button', { class: `mb-dot ${b.look.color === i ? 'on' : ''}`, type: 'button', title: name, 'aria-label': name, 'aria-pressed': String(b.look.color === i), style: { '--c': i ? c : 'var(--text)' }, onclick: () => { b.look = { color: i }; paint(); } })));
    };
    paint();
    const area = h('textarea', { class: 'mb-area mb-job', rows: '5', placeholder: 'Look at Hacker News and tell me the five best posts about AI.', 'aria-label': 'Job', spellcheck: 'false' }) as HTMLTextAreaElement;
    area.value = b.prompt;
    area.addEventListener('input', () => { b.prompt = area.value; });
    const list = deps.models();
    const m = deps.modelFor(b);
    const sizes = deps.contexts(m);
    const folder = b.folder?.split(/[\\/]/).filter(Boolean).pop();
    const save = () => {
      const s = keepBot();
      if (!s) return;
      if (stash) {
        const back = stash;
        back.cycle.it.steps.push({ bot: s.id, pass: '' });
        cancel();
        spot = back.cycle.it.steps.length;
        draw();
        return;
      }
      go({ at: 'home' });
    };
    const start = () => {
      const s = keepBot();
      if (!s) return;
      go({ at: 'home' });
      deps.run(s);
    };
    return [
      bar(stash ? stash.cycle.it.name : 'Bots', ...(real ? [small('chat', 'Chat', () => leave(() => deps.openChat(real))), trash(b.name, () => dropBot(real))] : [])),
      h('div', { class: 'mb-form' },
        h('section', { class: 'mb-badge', 'aria-label': 'Identity' }, stage,
          text('mb-big-name', b.name, 'Name', 40, (v) => { b.name = v.trim() || 'Bot'; }),
          text('mb-sub-name', b.label ?? '', 'Label, like News reader', 60, (v) => { b.label = v; }),
          dots),
        block('Job', '', h('div', { class: 'mb-ask' }, area, deps.mic((t) => { area.value = `${area.value.trimEnd()} ${t}`.trim(); b.prompt = area.value; }))),
        block('Skill', 'optional', skillBox(b)),
        block('Run', '', real && bossOf(real) ? h('div', { class: 'mb-ruled' }, icon('repeat', 16), h('span', null, `“${bossOf(real)!.name}” decides when this bot runs.`), h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => leave(() => editCycle(bossOf(real)!)) }, 'Open the cycle')) : scheduleEditor(b, () => tellFoot())),
        block('Settings', '', h('div', { class: 'mb-sets' },
          row('Tell me by', b.alert === 'screen' ? small('play', 'Show me', () => void window.lmx.alert({ id: b.id, name: b.name, label: b.label ?? '', look: b.look, text: 'The job is done. My report shows up here.', trial: true })) : null, seg(b.alert, [['note', 'Message', 'chat'], ['screen', 'Whole screen', 'expand']], (v) => { b.alert = v; })),
          row('Model', list.length
            ? select(list.map((x) => ({ value: x.id, label: x.short ?? x.name, sub: aboutModel(x), sees: !!x.vision, pic: () => makerMark(deps.makerOf(x.id), 18) })), b.model ?? '', (v) => { b.model = v; b.context = undefined; settle(b); draw(); }, { cls: 'sel-plain', width: 220 })
            : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => leave(() => deps.getModel()) }, icon('download', 14), 'Get a model')),
          h('button', { class: `mb-more ${more ? 'on' : ''}`, type: 'button', 'aria-expanded': String(more), onclick: () => { more = !more; draw(); } }, 'More', icon('chevron', 14)),
          ...(!more ? [] : [
            list.length && sizes.length ? row('Context', select(sizes.map((s) => ({ value: String(s), label: K(s) })), String(b.context), (v) => { b.context = Number(v); }, { cls: 'sel-plain' })) : null,
            list.length ? row('Think', h('button', { class: `switch ${b.thinking ? 'on' : ''}`, role: 'switch', 'aria-checked': String(b.thinking), 'aria-label': 'Think', type: 'button', onclick: () => { b.thinking = !b.thinking; draw(); } }, h('span', { class: 'knob' }))) : null,
            row('Folder', h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: b.folder ?? '', onclick: async () => { const p = await deps.pickFolder(); if (p) { b.folder = p; draw(); } } }, icon('folder', 14), folder ?? 'Its own'), b.folder && real ? small('arrowRight', 'Open the folder', () => void window.lmx.showItem(b.folder!)) : null)]))),
        h('div', { class: 'mb-foot-slot' }, foot(b.schedule.kind === 'manual' && !(real && bossOf(real)), on, save, start))),
    ];
  }

  function tellFoot() {
    const slot = el.querySelector('.mb-foot-slot');
    const d = bot ?? cycle;
    if (!slot || !d || (slot.querySelector('.btn-primary')?.textContent === 'Save and run') === (d.it.schedule.kind === 'manual')) return;
    const top = el.scrollTop;
    draw();
    el.scrollTop = top;
  }

  function cyclePage(d: Draft<Cycle>): HTMLElement[] {
    const c = d.it;
    const real = d.fresh ? null : cycleOf(c.id);
    const on = !!workOf(c.id);
    const n = c.steps.length;
    if (on) spot = workOf(c.id)!.step;
    if (spot > n) spot = n;
    const at = () => workOf(c.id)?.step ?? -1;
    const stepMood = (i: number): Mood => (at() < 0 ? 'idle' : at() === i ? 'work' : at() > i ? 'done' : 'idle');
    const move = (from: number, to: number) => {
      if (!on && to >= 0 && to < n && from !== to) {
        const [s] = c.steps.splice(from, 1);
        c.steps.splice(to, 0, s);
        spot = to;
      }
      draw();
    };
    const ib = (ic: string, title: string, off: boolean, fn: () => void, cls = '') => h('button', { class: `icon-btn sm2 ${cls}`, type: 'button', 'data-tip': title, 'aria-label': title, disabled: off || on, onclick: fn }, icon(ic, 15));
    let middle: HTMLElement;
    if (spot === n) {
      const able = deps.bots().filter(ready);
      const find = able.length > MANY ? h('input', { class: 'mb-find rg-find', type: 'text', placeholder: 'Find', 'aria-label': 'Find a bot', spellcheck: 'false' }) as HTMLInputElement : null;
      find?.addEventListener('input', () => {
        const q = find.value.trim().toLowerCase();
        middle.querySelectorAll<HTMLElement>('.rg-picks > button[title]').forEach((x) => x.classList.toggle('hidden', !!q && !x.title.toLowerCase().includes(q)));
      });
      middle = h('div', { class: 'rg-add' },
        h('b', null, n ? 'Who is next?' : 'Who goes first?'),
        find,
        h('div', { class: 'rg-picks' }, ...able.map((b) => h('button', { type: 'button', title: b.name, disabled: on, onclick: () => { c.steps.push({ bot: b.id, pass: '' }); spot = c.steps.length; draw(); } }, face(b.look, 'idle', 34), h('span', null, b.name))),
          h('button', { type: 'button', disabled: on, onclick: () => { const was = { cycle: d, spot }; newBot(); stash = was; draw(); } }, h('span', { class: 'rg-fresh' }, icon('plus', 16)), h('span', null, 'New bot'))));
    } else {
      const s = c.steps[spot];
      const b = botOf(s.bot);
      const nextBot = c.steps[spot + 1] ? botOf(c.steps[spot + 1].bot) : null;
      const pass = h('textarea', { class: 'rg-say', rows: '3', placeholder: `What should ${nextBot?.name ?? 'it'} do with it?`, 'aria-label': 'Message', spellcheck: 'false', disabled: on }) as HTMLTextAreaElement;
      pass.value = s.pass;
      pass.addEventListener('input', () => { s.pass = pass.value; });
      middle = h('div', { class: 'rg-one' },
        h('div', { class: 'rg-who' }, h('b', null, b?.name ?? 'Deleted bot'), nextBot ? h('span', null, 'tells', h('b', null, nextBot.name)) : h('span', null, 'reports to you')),
        nextBot ? pass : null,
        h('div', { class: 'rg-acts' },
          ib('chevron', 'Earlier', spot === 0, () => move(spot, spot - 1), 'left'),
          ib('trash', 'Take out', false, () => { c.steps.splice(spot, 1); spot = Math.max(0, Math.min(spot, c.steps.length - 1)); draw(); }),
          ib('chevron', 'Later', spot === n - 1, () => move(spot, spot + 1), 'right')));
    }
    const save = () => { if (keepCycle()) go({ at: 'home' }); };
    const start = () => {
      const s = keepCycle();
      if (!s) return;
      go({ at: 'home' });
      deps.runCycle(s);
    };
    const top = bar('Cycles', ...(real ? [trash(c.name, () => dropCycle(real))] : []));
    top.classList.add('named');
    top.append(h('div', { class: 'mb-id' }, mark(40, looksOf(c), real ? cycleMood(c.id) : 'idle'), text('mb-big-name', c.name, 'Name', 40, (v) => { c.name = v.trim() || 'Cycle'; })));
    return [
      top,
      h('div', { class: 'mb-form' },
        h('div', { class: 'rg-stage' }, ring({ width: 698, height: 500, bots: c.steps.map((s) => botOf(s.bot)), mood: stepMood, at, picked: spot, pick: (i) => { spot = i; draw(); }, move, middle })),
        block('Run', '', scheduleEditor(c, () => tellFoot())),
        h('div', { class: 'mb-foot-slot' }, foot(c.schedule.kind === 'manual', on, save, start))),
    ];
  }

  const key = () => `${page.at}|${page.at === 'home' ? '' : page.id}|${deps.work().map((w) => `${w.bot}:${w.cycle}:${w.step}`).join(' ')}`;
  function draw() {
    if (el.classList.contains('hidden')) return;
    if (page.at === 'bot' && !bot) page = { at: 'home' };
    if (page.at === 'cycle' && !cycle) page = { at: 'home' };
    const top = el.scrollTop;
    const tops = [...el.querySelectorAll('.mb-rows')].map((x) => x.scrollTop);
    const typing = document.activeElement instanceof HTMLInputElement && document.activeElement.classList.contains('mb-find') ? document.activeElement.closest('.mb-part')?.id : null;
    drawn = key();
    el.replaceChildren(h('div', { class: `mb-in ${page.at} ${page.at === 'home' && !deps.bots().length ? 'none' : ''}` }, ...(page.at === 'bot' ? botPage(bot!) : page.at === 'cycle' ? cyclePage(cycle!) : home())));
    el.scrollTop = top;
    el.querySelectorAll('.mb-rows').forEach((x, i) => { x.scrollTop = tops[i] ?? 0; });
    if (typing) {
      const f = el.querySelector<HTMLInputElement>(`#${typing} .mb-find`);
      f?.focus();
      f?.setSelectionRange(f.value.length, f.value.length);
    }
  }
  function render() {
    if (page.at !== 'home' && drawn === key()) return;
    draw();
  }

  const pinned = <T extends Bot | Cycle>(all: T[]): T[] => [...all].sort((a, b) => (b.pinned ?? 0) - (a.pinned ?? 0));
  const sideRow = (x: Bot | Cycle, open: () => void, on: boolean, look: Node, sub: () => string, drop: () => void): HTMLElement => {
    const label = x.pinned ? 'Unpin' : 'Pin on top';
    return h('div', { class: `mb-row ${on ? 'on' : ''}` },
      h('button', { class: 'mb-li', type: 'button', title: x.name, onclick: open }, look, h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, x.name), live(`job-sub ${x.lastStatus === 'ask' ? 'ask' : ''}`, sub))),
      h('span', { class: 'mb-row-acts' },
        h('button', { class: `chat-del chat-pin ${x.pinned ? 'on' : ''}`, type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(!!x.pinned), onclick: () => { x.pinned = x.pinned ? undefined : Date.now(); deps.save(); deps.changed(); } }, icon('pin', 14)),
        trash(x.name, drop, 'mb-row-del')));
  };
  const sidePart = (cls: string, ic: Node, title: string, add: string, make: () => void, rows: HTMLElement[]) =>
    h('section', { class: `mb-side-part ${cls}` },
      h('div', { class: 'mb-side-head' },
        h('button', { class: 'mb-side-title', type: 'button', onclick: () => leave(() => { go({ at: 'home' }); side = cls === 'cycles' ? 'cycles' : 'bots'; draw(); deps.show(); }) }, ic, title),
        h('button', { class: 'mb-side-add', type: 'button', title: add, 'aria-label': add, onclick: () => leave(() => { deps.show(); make(); }) }, icon('plus', 15))),
      h('div', { class: 'mb-side-rows' }, ...rows));

  function list(host: HTMLElement, open: string | null) {
    const bots = pinned(deps.bots());
    const cycles = pinned(deps.cycles());
    const at = open ?? (page.at === 'home' ? '' : page.id);
    const sig = JSON.stringify([at, bots.map((b) => [b.id, b.name, b.look, b.pinned ?? 0, b.lastStatus]), cycles.map((c) => [c.id, c.name, c.pinned ?? 0, c.lastStatus, looksOf(c)])]);
    const old = host.firstElementChild as HTMLElement | null;
    if (old?.dataset.sig === sig) return;
    const tops = [...host.querySelectorAll('.mb-side-rows')].map((x) => x.scrollTop);
    const side = h('div', { class: 'mb-side' },
      sidePart('bots', icon('bot', 17), 'Bots', 'New bot', () => newBot(), bots.map((b) => sideRow(b, () => leave(() => deps.openChat(b)), at === b.id, face(b.look, mood(b.id), 30), () => status(b), () => dropBot(b)))),
      sidePart('cycles', mark(19), 'Cycles', 'New cycle', newCycle, cycles.map((c) => sideRow(c, () => leave(() => { deps.show(); editCycle(c); }), at === c.id, mark(34, looksOf(c), cycleMood(c.id)), () => cycleStatus(c), () => dropCycle(c)))));
    side.dataset.sig = sig;
    host.replaceChildren(side);
    host.querySelectorAll('.mb-side-rows').forEach((x, i) => { x.scrollTop = tops[i] ?? 0; });
  }

  return {
    el,
    render,
    list,
    holds,
    newBot: () => leave(() => newBot()),
    newCycle: () => leave(newCycle),
    open: (id: string) => { const b = botOf(id); if (b) editBot(b); },
    openCycle: (id: string) => leave(() => { const c = cycleOf(id); if (c) { deps.show(); editCycle(c); } }),
    home: () => go({ at: 'home' }),
    mood,
    status,
    nextOf,
    get page() {
      return page;
    },
  };
}
