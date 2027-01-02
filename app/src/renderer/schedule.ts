import { h, icon } from './dom.js';
import { Job, Schedule, ScheduleKind, clock, nextRun, whenText } from './jobs.js';

const HOUR = 3_600_000;
const HALF = new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12 === true;
const DAYS: [number, string][] = [[1, 'Monday'], [2, 'Tuesday'], [3, 'Wednesday'], [4, 'Thursday'], [5, 'Friday'], [6, 'Saturday'], [0, 'Sunday']];
const KINDS: [ScheduleKind, string, string][] = [['manual', 'play', 'Instantly'], ['once', 'once', 'Once'], ['daily', 'sun', 'Daily'], ['monthly', 'calendar', 'Monthly'], ['interval', 'repeat', 'Repeat']];
const EVERY: [string, number, Schedule['unit']][] = [['15 min', 15, 'minutes'], ['30 min', 30, 'minutes'], ['1 hour', 1, 'hours'], ['3 hours', 3, 'hours'], ['12 hours', 12, 'hours']];
const two = (n: number): string => String(n).padStart(2, '0');

function timePick(value: string, set: (v: string) => void, drop?: () => void): HTMLElement {
  let [hh, mm] = value.split(':').map(Number);
  const face = h('span', null, clock(value));
  const pop = h('div', { class: 'tp hidden' });
  const root = h('div', { class: 'sc-time' },
    h('button', { class: 'sc-time-btn', type: 'button', 'aria-haspopup': 'dialog', onclick: () => (pop.classList.contains('hidden') ? open() : close()) }, icon('clock', 15), face),
    drop ? h('button', { class: 'sc-time-x', type: 'button', title: 'Remove', 'aria-label': 'Remove this time', onclick: drop }, icon('close', 12)) : null,
    pop);
  const away = (e: Event) => {
    if (!root.contains(e.target as Node)) close();
  };
  const esc = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  const take = (a: number, b: number) => {
    hh = a;
    mm = b;
    const v = `${two(hh)}:${two(mm)}`;
    face.textContent = clock(v);
    set(v);
    draw();
  };
  const cell = (label: string, on: boolean, fn: () => void) => h('button', { class: `tp-cell ${on ? 'on' : ''}`, type: 'button', onclick: fn }, label);
  const draw = () => {
    const late = hh >= 12;
    pop.replaceChildren(
      h('div', { class: 'tp-head' }, h('span', null, 'Hour'), HALF ? h('div', { class: 'seg small' }, ...[false, true].map((pm) => h('button', { class: late === pm ? 'on' : '', type: 'button', onclick: () => take((hh % 12) + (pm ? 12 : 0), mm) }, pm ? 'PM' : 'AM'))) : null),
      h('div', { class: 'tp-grid' }, ...(HALF ? Array.from({ length: 12 }, (_, i) => cell(String(i || 12), hh % 12 === i, () => take(i + (late ? 12 : 0), mm))) : Array.from({ length: 24 }, (_, i) => cell(two(i), hh === i, () => take(i, mm))))),
      h('div', { class: 'tp-head' }, h('span', null, 'Minute')),
      h('div', { class: 'tp-grid' }, ...Array.from({ length: 12 }, (_, i) => cell(two(i * 5), mm === i * 5, () => take(hh, i * 5)))),
    );
  };
  const open = () => {
    draw();
    pop.classList.remove('hidden');
    const r = root.getBoundingClientRect();
    pop.classList.toggle('up', window.innerHeight - r.bottom < 330 && r.top > 340);
    pop.classList.toggle('left', window.innerWidth - r.left < 290);
    document.addEventListener('mousedown', away, true);
    document.addEventListener('keydown', esc, true);
  };
  const close = () => {
    pop.classList.add('hidden');
    document.removeEventListener('mousedown', away, true);
    document.removeEventListener('keydown', esc, true);
  };
  return root;
}

export function scheduleEditor(job: { schedule: Schedule; enabled: boolean; lastRun?: number; since?: number }, keep: () => void): HTMLElement {
  const el = h('div', { class: 'sc' });
  let week = 0;
  let own = false;
  const save = () => {
    job.since = Date.now();
    keep();
    tell();
  };
  const next = h('div', { class: 'sc-next' });
  const tell = () => {
    const s = job.schedule;
    const n = s.kind === 'manual' ? null : nextRun({ ...job, prompt: 'x', enabled: true, count: 0, created: Date.now() } as unknown as Job, false);
    const timed = s.kind !== 'manual';
    next.replaceChildren(icon(timed ? 'clock' : 'play', 14), h('span', null, !timed ? 'Runs when you press Run' : !job.enabled ? 'Paused' : n === null ? 'Pick a time in the future' : `Next: ${whenText(n)}`),
      ...(timed ? [h('button', { class: `switch ${job.enabled ? 'on' : ''}`, role: 'switch', 'aria-checked': String(job.enabled), 'aria-label': 'Schedule', type: 'button', title: job.enabled ? 'Pause the schedule' : 'Turn the schedule on', onclick: () => { job.enabled = !job.enabled; save(); } }, h('span', { class: 'knob' }))] : []));
  };
  const chip = (label: string, on: boolean, fn: () => void) => h('button', { class: `chip2 ${on ? 'on' : ''}`, type: 'button', 'aria-pressed': String(on), onclick: () => { fn(); save(); draw(); } }, label);
  const line = (label: string, ...kids: (HTMLElement | null)[]) => h('div', { class: 'sc-line' }, h('span', { class: 'sc-lab' }, label), h('div', { class: 'sc-ctl' }, ...kids));

  function body(): HTMLElement[] {
    const s = job.schedule;
    if (s.kind === 'once') {
      const at = new Date(s.at ?? Date.now() + HOUR);
      const today = new Date();
      today.setHours(0, 0, 0, 0);
      const put = (d: Date, t: string) => {
        const [a, b] = t.split(':').map(Number);
        s.at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), a, b).getTime();
        job.lastRun = undefined;
      };
      const time = `${two(at.getHours())}:${two(at.getMinutes())}`;
      const days = Array.from({ length: 7 }, (_, i) => new Date(today.getFullYear(), today.getMonth(), today.getDate() + week * 7 + i));
      return [
        line('Day',
          h('div', { class: 'sc-strip' },
            h('button', { class: 'sc-turn back', type: 'button', disabled: week === 0, 'aria-label': 'Earlier days', onclick: () => { week -= 1; draw(); } }, icon('chevron', 15)),
            ...days.map((d) => h('button', { class: `sc-date ${d.toDateString() === at.toDateString() ? 'on' : ''}`, type: 'button', onclick: () => { put(d, time); save(); draw(); } }, h('span', null, d.toDateString() === today.toDateString() ? 'Today' : d.toLocaleDateString(undefined, { weekday: 'short' })), h('b', null, String(d.getDate())), h('span', null, d.toLocaleDateString(undefined, { month: 'short' })))),
            h('button', { class: 'sc-turn', type: 'button', 'aria-label': 'Later days', onclick: () => { week += 1; draw(); } }, icon('chevron', 15)))),
        line('Time', timePick(time, (v) => { put(new Date(s.at ?? at), v); save(); })),
      ];
    }
    if (s.kind === 'daily') {
      const on = (d: number) => !s.days?.length || s.days.includes(d);
      const times = s.times?.length ? s.times : (s.times = ['09:00']);
      return [
        line('Days', h('div', { class: 'sc-days' }, ...DAYS.map(([d, name]) => h('button', { class: `sc-day ${on(d) ? 'on' : ''}`, type: 'button', 'aria-label': name, 'aria-pressed': String(on(d)), onclick: () => {
          const all = DAYS.map((x) => x[0]);
          const cur = all.filter(on);
          const list = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d];
          s.days = !list.length || list.length === 7 ? [] : list;
          save();
          draw();
        } }, h('span', { class: 'long' }, name), h('span', { class: 'short' }, name.slice(0, 3)))))),
        line('Time', ...times.map((t, i) => timePick(t, (v) => { times[i] = v; save(); }, times.length > 1 ? () => { times.splice(i, 1); save(); draw(); } : undefined)),
          h('button', { class: 'sc-plus', type: 'button', title: 'Add a time', 'aria-label': 'Add a time', onclick: () => { const last = Number(times[times.length - 1].slice(0, 2)); times.push(`${two((last + 3) % 24)}:00`); save(); draw(); } }, icon('plus', 15))),
      ];
    }
    if (s.kind === 'monthly') {
      const dom = Math.min(s.dom ?? 1, 31);
      return [
        line('Day', h('div', { class: 'sc-month' }, ...Array.from({ length: 28 }, (_, i) => i + 1).map((d) => h('button', { class: `sc-num ${dom === d ? 'on' : ''}`, type: 'button', onclick: () => { s.dom = d; save(); draw(); } }, String(d))), h('button', { class: `sc-num last ${dom > 28 ? 'on' : ''}`, type: 'button', onclick: () => { s.dom = 31; save(); draw(); } }, 'Last day'))),
        line('Time', timePick(s.times?.[0] ?? '09:00', (v) => { s.times = [v]; save(); })),
      ];
    }
    if (s.kind === 'interval') {
      const every = s.every ?? 1;
      const unit = s.unit ?? 'hours';
      const known = EVERY.some(([, n, u]) => n === every && u === unit);
      const free = own || !known;
      const step = (d: number) => { s.every = Math.max(1, Math.min(999, every + d)); own = true; save(); draw(); };
      const box = h('input', { class: 'sc-count', type: 'text', inputmode: 'numeric', value: String(every), 'aria-label': 'How often' }) as HTMLInputElement;
      box.addEventListener('change', () => { s.every = Math.max(1, Math.min(999, Math.round(Number(box.value) || 1))); save(); draw(); });
      return [
        line('Every', h('div', { class: 'sc-row' }, ...EVERY.map(([label, n, u]) => chip(label, !free && n === every && u === unit, () => { own = false; s.every = n; s.unit = u; })), chip('Other', free, () => { own = true; }))),
        ...(free ? [line('', h('div', { class: 'sc-step' }, h('button', { type: 'button', 'aria-label': 'Less', disabled: every <= 1, onclick: () => step(-1) }, '−'), box, h('button', { type: 'button', 'aria-label': 'More', onclick: () => step(1) }, icon('plus', 13))), h('div', { class: 'seg wide' }, ...(['minutes', 'hours', 'days'] as const).map((u) => h('button', { class: unit === u ? 'on' : '', type: 'button', onclick: () => { s.unit = u; own = true; save(); draw(); } }, u))))] : []),
        line('Stop', h('div', { class: 'sc-row' }, ...[0, 3, 5, 10, 25].map((n) => chip(n ? `After ${n}` : 'Never', (s.maxRuns ?? 0) === n, () => { s.maxRuns = n || undefined; })))),
      ];
    }
    return [];
  }

  function draw() {
    const s = job.schedule;
    const rows = body();
    if (s.kind !== 'manual' && s.kind !== 'loop') {
      const setMissed = (policy?: Schedule['missedRuns']) => {
        if (policy) s.missedRuns = policy;
        else delete s.missedRuns;
      };
      rows.push(line('Missed runs', h('div', { class: 'sc-row' },
        chip('Default', !s.missedRuns, () => setMissed()),
        chip('Skip', s.missedRuns === 'skip', () => setMissed('skip')),
        chip('Run once', s.missedRuns === 'run-once', () => setMissed('run-once')))),
        line('', h('small', null, 'After reopening or resuming: skip overdue work, or run once rather than replay every missed time. Default keeps the usual six-hour window for repeating schedules.')));
    }
    el.replaceChildren(
      h('div', { class: 'sc-kinds', role: 'radiogroup' }, ...KINDS.map(([k, ic, label]) => h('button', { class: `sc-kind ${s.kind === k ? 'on' : ''}`, type: 'button', role: 'radio', 'aria-checked': String(s.kind === k), onclick: () => {
        if (s.kind === k) return;
        const t = new Date(Date.now() + HOUR);
        week = 0;
        own = false;
        job.enabled = true;
        job.schedule = k === 'daily' ? { kind: k, times: [s.times?.[0] ?? '09:00'], days: [] }
          : k === 'monthly' ? { kind: k, dom: t.getDate() > 28 ? 1 : t.getDate(), times: [s.times?.[0] ?? '09:00'] }
          : k === 'interval' ? { kind: k, every: 1, unit: 'hours' }
          : k === 'once' ? { kind: k, at: new Date(t.getFullYear(), t.getMonth(), t.getDate(), t.getHours(), 0).getTime() + (t.getMinutes() ? HOUR : 0) }
          : { kind: 'manual' };
        save();
        draw();
      } }, icon(ic, 19), h('span', null, label)))),
      ...(rows.length ? [h('div', { class: 'sc-body' }, ...rows)] : []),
      next,
    );
    tell();
  }
  draw();
  return el;
}
