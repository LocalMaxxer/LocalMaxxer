import { h, icon, fitRow, PC } from './dom.js';
import { select } from './select.js';
import { voiceControl } from './voices.js';

export type ScheduleKind = 'once' | 'interval' | 'daily' | 'monthly' | 'loop' | 'cron';

export interface Schedule {
  kind: ScheduleKind;
  at?: number;
  every?: number;
  unit?: 'minutes' | 'hours' | 'days';
  times?: string[];
  days?: number[];
  dom?: number;
  cron?: string;
  pause?: number;
  maxRuns?: number;
}

export const VIDEO_FORMATS: { id: string; ratio: string; ic: string; tip: string; note: string }[] = [
  { id: 'tiktok', ratio: '9:16', ic: 'tall', tip: 'Vertical, 1080×1920', note: 'vertical 1080x1920 for TikTok, Shorts and Reels' },
  { id: 'youtube', ratio: '16:9', ic: 'wide', tip: 'Wide, 1920×1080', note: 'horizontal 1920x1080 for YouTube and presentations' },
  { id: 'square', ratio: '1:1', ic: 'square', tip: 'Square, 1080×1080', note: 'square 1080x1080 for feeds' },
];

export interface Job {
  id: string;
  name: string;
  prompt: string;
  folder?: string;
  thinking: boolean;
  perm: 'bypass' | 'ask';
  kind?: 'agent' | 'video' | 'image';
  size?: string;
  vfmt?: string;
  vlen?: string;
  vsound?: string;
  voice?: string;
  enabled: boolean;
  schedule: Schedule;
  created: number;
  lastRun?: number;
  lastEnd?: number;
  lastStatus?: 'done' | 'error' | 'stopped';
  count: number;
  runs: string[];
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const CATCH_UP = 6 * HOUR;

export function newJob(id: string, folder: string | null, perm: 'bypass' | 'ask'): Job {
  return { id, name: 'New job', prompt: '', folder: folder ?? undefined, thinking: false, perm, enabled: true, schedule: { kind: 'daily', times: ['07:00'], days: [] }, created: Date.now(), count: 0, runs: [] };
}

function hm(t: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  return m ? [Math.min(23, Number(m[1])), Math.min(59, Number(m[2]))] : [7, 0];
}

function parseField(f: string, lo: number, hi: number, names?: string[]): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.toLowerCase().split(',')) {
    const [rangeRaw, stepRaw] = part.split('/');
    const step = stepRaw ? Number(stepRaw) : 1;
    if (!Number.isInteger(step) || step < 1) return null;
    const val = (s: string) => {
      if (names) {
        const i = names.findIndex((n) => n.toLowerCase() === s.slice(0, 3));
        if (i >= 0) return i + (lo === 1 ? 1 : 0);
      }
      const n = Number(s);
      return Number.isInteger(n) ? n : NaN;
    };
    let a: number;
    let b: number;
    if (rangeRaw === '*') {
      a = lo;
      b = hi;
    } else if (rangeRaw.includes('-')) {
      const [x, y] = rangeRaw.split('-');
      a = val(x);
      b = val(y);
    } else {
      a = val(rangeRaw);
      b = stepRaw ? hi : a;
    }
    if (Number.isNaN(a) || Number.isNaN(b)) return null;
    if (hi === 6 && b === 7) b = 6;
    if (hi === 6 && a === 7) a = 0;
    if (a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(v);
  }
  return out.size ? out : null;
}

interface Cron {
  min: Set<number>;
  hour: Set<number>;
  dom: Set<number>;
  mon: Set<number>;
  dow: Set<number>;
  domAny: boolean;
  dowAny: boolean;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DOWS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function parseCron(expr: string): Cron | null {
  const alias: Record<string, string> = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };
  const f = (alias[expr.trim().toLowerCase()] ?? expr).trim().split(/\s+/);
  if (f.length !== 5) return null;
  const min = parseField(f[0], 0, 59);
  const hour = parseField(f[1], 0, 23);
  const dom = parseField(f[2], 1, 31);
  const mon = parseField(f[3], 1, 12, MONTHS);
  const dow = parseField(f[4], 0, 6, DOWS);
  if (!min || !hour || !dom || !mon || !dow) return null;
  return { min, hour, dom, mon, dow, domAny: f[2] === '*', dowAny: f[4] === '*' };
}

function cronNext(c: Cron, after: number): number | null {
  const start = new Date(after + MIN);
  start.setSeconds(0, 0);
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  const hours = [...c.hour].sort((a, b) => a - b);
  const mins = [...c.min].sort((a, b) => a - b);
  for (let i = 0; i < 1500; i++) {
    const d = new Date(day.getFullYear(), day.getMonth(), day.getDate() + i);
    if (!c.mon.has(d.getMonth() + 1)) continue;
    const domOk = c.dom.has(d.getDate());
    const dowOk = c.dow.has(d.getDay());
    const ok = c.domAny && c.dowAny ? true : c.domAny ? dowOk : c.dowAny ? domOk : domOk || dowOk;
    if (!ok) continue;
    for (const hh of hours) for (const mm of mins) {
      const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm).getTime();
      if (t >= start.getTime()) return t;
    }
  }
  return null;
}

function after(s: Schedule, from: number): number | null {
  if (s.kind === 'interval') return from + Math.max(1, s.every ?? 1) * (s.unit === 'days' ? 24 * HOUR : s.unit === 'hours' ? HOUR : MIN);
  if (s.kind === 'daily') {
    const times = (s.times?.length ? s.times : ['07:00']).map(hm).sort((a, b) => a[0] * 60 + a[1] - (b[0] * 60 + b[1]));
    const base = new Date(from);
    for (let i = 0; i < 9; i++) {
      const d = new Date(base.getFullYear(), base.getMonth(), base.getDate() + i);
      if (s.days?.length && !s.days.includes(d.getDay())) continue;
      for (const [hh, mm] of times) {
        const t = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hh, mm).getTime();
        if (t > from) return t;
      }
    }
    return null;
  }
  if (s.kind === 'monthly') {
    const [hh, mm] = hm(s.times?.[0] ?? '09:00');
    const base = new Date(from);
    for (let i = 0; i < 14; i++) {
      const y = base.getFullYear();
      const m = base.getMonth() + i;
      const last = new Date(y, m + 1, 0).getDate();
      const day = Math.min(s.dom ?? 1, last);
      const t = new Date(y, m, day, hh, mm).getTime();
      if (t > from) return t;
    }
    return null;
  }
  if (s.kind === 'cron') {
    const c = parseCron(s.cron ?? '');
    return c ? cronNext(c, from) : null;
  }
  return null;
}

export function nextRun(job: Job, running: boolean, now = Date.now()): number | null {
  const s = job.schedule;
  if (!job.enabled || running || !job.prompt.trim()) return null;
  if (s.maxRuns && job.count >= s.maxRuns && (s.kind === 'interval' || s.kind === 'loop')) return null;
  if (s.kind === 'once') return job.lastRun || !s.at ? null : s.at;
  if (s.kind === 'loop') return (job.lastEnd ?? job.lastRun ?? job.created - (s.pause ?? 0) * MIN) + (s.pause ?? 0) * MIN;
  const base = job.lastRun ?? job.created;
  let n = after(s, base);
  if (n !== null && n < now - CATCH_UP) n = after(s, now);
  return n;
}

const clock = (t: string) => {
  const [hh, mm] = hm(t);
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

export function describe(s: Schedule): string {
  const times = (s.times?.length ? s.times : ['07:00']).map(clock).join(', ');
  if (s.kind === 'once') return s.at ? `Once, ${new Date(s.at).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : 'Once (pick a time)';
  if (s.kind === 'interval') return `Every ${s.every ?? 1} ${(s.unit ?? 'minutes').replace(/s$/, (s.every ?? 1) === 1 ? '' : 's')}${s.maxRuns ? ` · ${s.maxRuns} times` : ''}`;
  if (s.kind === 'daily') {
    const d = [...(s.days ?? [])].sort();
    const which = !d.length || d.length === 7 ? 'Every day' : d.join() === '1,2,3,4,5' ? 'Weekdays' : d.join() === '0,6' ? 'Weekends' : d.map((x) => DAY_NAMES[x]).join(', ');
    return `${which} at ${times}`;
  }
  if (s.kind === 'monthly') return `Monthly on the ${(s.dom ?? 1) >= 31 ? 'last day' : ordinal(s.dom ?? 1)} at ${clock(s.times?.[0] ?? '09:00')}`;
  if (s.kind === 'loop') return `Loop${s.pause ? ` · ${s.pause} min pause` : ' · back to back'}${s.maxRuns ? ` · ${s.maxRuns} runs` : ''}`;
  return parseCron(s.cron ?? '') ? `Cron ${s.cron}` : 'Cron (invalid)';
}

export function whenText(t: number | null, now = Date.now()): string {
  if (t === null) return '—';
  const d = t - now;
  if (d <= 30_000) return 'now';
  if (d < HOUR) return `in ${Math.round(d / MIN)} min`;
  const same = new Date(t).toDateString() === new Date(now).toDateString();
  const tomorrow = new Date(t).toDateString() === new Date(now + 24 * HOUR).toDateString();
  const time = new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (same) return `today ${time}`;
  if (tomorrow) return `tomorrow ${time}`;
  return new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export interface JobRun {
  id: string;
  title: string;
  when: number;
  status: string;
}

export interface JobPageDeps {
  save(job: Job): void;
  remove(job: Job): void;
  runNow(job: Job): void;
  stop(job: Job): void;
  pickFolder(): Promise<string | null>;
  openRun(chatId: string): void;
  runs(job: Job): JobRun[];
  running(job: Job): boolean;
  busy(): boolean;
  sizes: { id: string; label: string; w: number; h: number }[];
  imageReady(): boolean;
  openMedia(kind: 'videos' | 'images'): void;
  mic: HTMLElement;
}

function localInput(t: number): string {
  const d = new Date(t - new Date(t).getTimezoneOffset() * MIN);
  return d.toISOString().slice(0, 16);
}

export function jobPage(job: Job, deps: JobPageDeps, rerender: () => void): HTMLElement {
  const s = job.schedule;
  const save = () => deps.save(job);
  const field = (label: string, ...kids: (Node | string | null)[]) => h('label', { class: 'jb-field' }, h('span', { class: 'jb-label' }, label), ...kids);
  const num = (value: number, min: number, max: number, on: (v: number) => void) => {
    const i = h('input', { class: 'jb-input jb-num', type: 'number', min: String(min), max: String(max), value: String(value) }) as HTMLInputElement;
    i.addEventListener('change', () => {
      const v = Math.max(min, Math.min(max, Math.round(Number(i.value) || min)));
      i.value = String(v);
      on(v);
      save();
      rerender();
    });
    return i;
  };
  const timeInput = (value: string, on: (v: string) => void) => {
    const i = h('input', { class: 'jb-input jb-time', type: 'time', value }) as HTMLInputElement;
    i.addEventListener('change', () => {
      if (!i.value) return;
      on(i.value);
      save();
      rerender();
    });
    return i;
  };

  const name = h('input', { class: 'jb-name', type: 'text', value: job.name, placeholder: 'Job name', spellcheck: 'false' }) as HTMLInputElement;
  name.addEventListener('change', () => {
    job.name = name.value.trim() || 'Untitled job';
    save();
    rerender();
  });
  const kind = job.kind ?? 'agent';
  const HINTS = {
    agent: 'For example: Research today’s NVIDIA stock price and the main news moving it, then write me a short market brief with the price, the change since yesterday and three bullet points.',
    video: 'For example: Make a 20 second video with a fun science fact, big text and a little animation.',
    image: 'For example: A cozy cabin in a snowy forest at dusk, warm light in the windows, painted style.',
  };
  const prompt = h('textarea', { class: 'jb-prompt', rows: 5, placeholder: HINTS[kind], spellcheck: 'false' }) as HTMLTextAreaElement;
  prompt.value = job.prompt;
  prompt.addEventListener('change', () => {
    job.prompt = prompt.value;
    save();
    rerender();
  });

  const running = deps.running(job);
  const next = nextRun(job, running);
  const kinds: [ScheduleKind, string][] = [['daily', 'Daily'], ['interval', 'Repeat'], ['monthly', 'Monthly'], ['once', 'Once']];
  const seg = h('div', { class: 'jb-seg jb-when' },
    ...kinds.map(([k, label]) =>
      h('button', { class: `jb-seg-btn ${s.kind === k ? 'on' : ''}`, type: 'button', onclick: () => {
        if (s.kind === k) return;
        job.schedule = k === 'daily' ? { kind: k, times: s.times?.length ? s.times : ['07:00'], days: [] }
          : k === 'interval' ? { kind: k, every: 1, unit: 'hours' }
          : k === 'monthly' ? { kind: k, dom: 1, times: [s.times?.[0] ?? '09:00'] }
          : k === 'once' ? { kind: k, at: Date.now() + HOUR }
          : k === 'loop' ? { kind: k, pause: 5, maxRuns: 0 }
          : { kind: k, cron: '0 7 * * 1-5' };
        save();
        rerender();
      } }, label),
    ),
  );

  let detail: HTMLElement;
  if (s.kind === 'daily') {
    const days = s.days ?? [];
    const order = [1, 2, 3, 4, 5, 6, 0];
    const set = (list: number[]) => { s.days = list.length === 7 ? [] : list; save(); rerender(); };
    const same = (list: number[]) => (days.length ? days : order).slice().sort().join() === list.slice().sort().join();
    detail = h('div', { class: 'jb-detail' },
      h('div', { class: 'jb-times' },
        ...(s.times ?? ['07:00']).map((t, i) => h('span', { class: 'jb-time-wrap' }, timeInput(t, (v) => (s.times![i] = v)),
          (s.times?.length ?? 0) > 1 ? h('button', { class: 'jb-x', type: 'button', title: 'Remove this time', onclick: () => { s.times!.splice(i, 1); save(); rerender(); } }, icon('close', 11)) : null)),
        h('button', { class: 'jb-add', type: 'button', title: 'Add another time', 'aria-label': 'Add another time', onclick: () => { s.times = [...(s.times ?? ['07:00']), '18:00']; save(); rerender(); } }, icon('plus', 15)),
      ),
      h('div', { class: 'jb-days' },
        ...order.map((d) => h('button', { class: `jb-day ${!days.length || days.includes(d) ? 'on' : ''}`, type: 'button', title: DAY_NAMES[d], onclick: () => {
          const cur = days.length ? [...days] : [...order];
          const nx = cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d];
          set(nx.length ? nx : [...order]);
        } }, DAY_NAMES[d].slice(0, 2))),
      ),
      h('div', { class: 'jb-presets' },
        ...([['Every day', [...order]], ['Weekdays', [1, 2, 3, 4, 5]], ['Weekends', [6, 0]]] as [string, number[]][]).map(([label, list]) =>
          h('button', { class: `jb-preset ${same(list) ? 'on' : ''}`, type: 'button', onclick: () => set(list) }, label)),
      ),
    );
  } else if (s.kind === 'interval') {
    detail = h('div', { class: 'jb-detail' },
      field('Every', h('div', { class: 'jb-row' }, num(s.every ?? 1, 1, 999, (v) => (s.every = v)),
        select([{ value: 'minutes', label: 'minutes' }, { value: 'hours', label: 'hours' }, { value: 'days', label: 'days' }], s.unit ?? 'hours', (v) => { s.unit = v as Schedule['unit']; save(); rerender(); }, { cls: 'sel-plain' }))),
      field('Stop after', h('div', { class: 'jb-row' }, num(s.maxRuns ?? 0, 0, 9999, (v) => (s.maxRuns = v)), h('span', { class: 'jb-hint' }, 'runs (0 keeps going)'))),
    );
  } else if (s.kind === 'monthly') {
    detail = h('div', { class: 'jb-detail' },
      field('On day', select([...Array.from({ length: 28 }, (_, i) => ({ value: String(i + 1), label: ordinal(i + 1) })), { value: '31', label: 'Last day of the month' }], String(Math.min(s.dom ?? 1, 31) > 28 ? 31 : s.dom ?? 1), (v) => { s.dom = Number(v); save(); rerender(); }, { cls: 'sel-plain', width: 220 })),
      field('At', timeInput(s.times?.[0] ?? '09:00', (v) => (s.times = [v]))),
    );
  } else if (s.kind === 'once') {
    const i = h('input', { class: 'jb-input', type: 'datetime-local', value: localInput(s.at ?? Date.now() + HOUR) }) as HTMLInputElement;
    i.addEventListener('change', () => {
      const t = new Date(i.value).getTime();
      if (Number.isFinite(t)) {
        s.at = t;
        job.lastRun = undefined;
        save();
        rerender();
      }
    });
    detail = h('div', { class: 'jb-detail' }, field('At', i));
  } else if (s.kind === 'loop') {
    detail = h('div', { class: 'jb-detail' },
      field('Pause between runs', h('div', { class: 'jb-row' }, num(s.pause ?? 5, 0, 1440, (v) => (s.pause = v)), h('span', { class: 'jb-hint' }, 'minutes'))),
      field('Stop after', h('div', { class: 'jb-row' }, num(s.maxRuns ?? 0, 0, 9999, (v) => (s.maxRuns = v)), h('span', { class: 'jb-hint' }, 'runs (0 keeps going until you pause it)'))),
    );
  } else {
    const i = h('input', { class: 'jb-input jb-cron', type: 'text', value: s.cron ?? '', placeholder: 'minute hour day month weekday', spellcheck: 'false' }) as HTMLInputElement;
    i.addEventListener('change', () => {
      s.cron = i.value.trim();
      save();
      rerender();
    });
    const c = parseCron(s.cron ?? '');
    const upcoming: number[] = [];
    if (c) {
      let t = Date.now();
      for (let k = 0; k < 3; k++) {
        const n = cronNext(c, t);
        if (n === null) break;
        upcoming.push(n);
        t = n;
      }
    }
    detail = h('div', { class: 'jb-detail' },
      field('Expression', i),
      h('div', { class: 'jb-hint' }, c ? `Next: ${upcoming.map((t) => whenText(t)).join(' · ')}` : 'Five fields: minute hour day-of-month month weekday. Examples: “0 7 * * 1-5” weekdays at 7:00, “*/30 9-17 * * *” every 30 minutes during work hours, “@daily”.'),
    );
  }

  const runs = deps.runs(job);
  const folderName = job.folder ? job.folder.split(/[\\/]/).filter(Boolean).pop() : null;
  const toggle = (on: boolean, label: string, onclick: () => void) => h('button', { class: `jb-power ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), 'aria-label': label, type: 'button', onclick }, h('span', { class: 'knob' }), h('span', { class: 'word' }, on ? 'On' : 'Off'));

  return h('div', { class: 'jb' },
    h('h1', { class: 'jb-top' }, 'Agent Jobs'),
    h('div', { class: 'card jb-head' },
      h('div', { class: `jb-head-ic ${running ? 'run' : job.enabled ? 'on' : ''}` }, icon(kind === 'image' ? 'image' : kind === 'video' ? 'film' : 'agent', 18)),
      name,
      h('div', { class: 'jb-head-acts' },
        toggle(job.enabled, 'Job on or off', () => { job.enabled = !job.enabled; save(); rerender(); }),
        running
          ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => deps.stop(job) }, icon('stop', 13), 'Stop')
          : h('button', { class: 'btn btn-sm btn-primary', type: 'button', disabled: !job.prompt.trim() || deps.busy(), title: deps.busy() ? 'The AI is busy with another reply' : '', onclick: () => deps.runNow(job) }, icon('send', 13), 'Run now'),
        h('button', { class: 'btn btn-sm btn-ghost jb-del', type: 'button', 'aria-label': 'Delete this job', title: 'Delete this job', onclick: (e: Event) => {
          const b = e.currentTarget as HTMLButtonElement;
          if (b.classList.contains('confirm')) deps.remove(job);
          else {
            b.classList.add('confirm');
            b.lastChild!.textContent = 'Delete?';
            setTimeout(() => {
              b.classList.remove('confirm');
              if (b.lastChild) b.lastChild.textContent = '';
            }, 3000);
          }
        } }, icon('trash', 13), h('span', null, '')),
      ),
    ),
    h('div', { class: 'jb-grid' },
    h('section', { class: 'card jb-card jb-task' },
      h('div', { class: 'jb-seg jb-kind' },
        ...([['agent', 'agent', 'Agent'], ['video', 'film', 'Video'], ['image', 'image', 'Image']] as const).map(([k, ic, label]) =>
          h('button', { class: `jb-seg-btn ${kind === k ? 'on' : ''}`, type: 'button', onclick: () => { if (kind === k) return; job.kind = k; save(); rerender(); } }, icon(ic, 14), label),
        ),
      ),
      h('div', { class: 'jb-card-title' }, kind === 'image' ? 'What picture should it make?' : kind === 'video' ? 'What video should it make?' : 'What should the AI do?'),
      h('div', { class: 'jb-ask' }, prompt, deps.mic),
      kind === 'image'
        ? h('div', { class: 'jb-opts' },
            ...deps.sizes.map((sz) => h('button', { class: `jb-size ${(job.size ?? deps.sizes[0].id) === sz.id ? 'on' : ''}`, type: 'button', title: `${sz.w}×${sz.h}`, onclick: () => { job.size = sz.id; save(); rerender(); } }, sz.label)),
            deps.imageReady() ? h('button', { class: 'jb-size jb-folder', type: 'button', title: 'Open the folder where job pictures are saved', onclick: () => deps.openMedia('images') }, icon('folder', 14), 'Images folder') : h('span', { class: 'jb-opt-text' }, 'Download the image model in the Image tab first'),
          )
        : kind === 'video'
          ? (() => {
              const lens = ['5', '10', '15', '30', '60'];
              const len = job.vlen ?? '5';
              const custom = !lens.includes(len);
              const loud = (job.vsound ?? 'on') !== 'off';
              const setLen = (v: string) => { job.vlen = v; save(); rerender(); };
              const voice = voiceControl({ cls: 'jb-size', value: () => job.voice ?? 'off', pick: (v) => { job.voice = v; save(); }, disabled: () => false });
              const row = h('div', { class: 'jb-opts jb-video' },
                ...VIDEO_FORMATS.map((f) => h('button', { class: `jb-size jb-shape vid-pick ${(job.vfmt ?? 'tiktok') === f.id ? 'on' : ''}`, type: 'button', title: f.tip, onclick: () => { job.vfmt = f.id; save(); rerender(); } }, icon(f.ic, 14), f.ratio)),
                h('span', { class: 'vid-row-sep' }),
                select([...lens.map((l) => ({ value: l, label: `${l} s` })), { value: 'custom', label: custom ? 'Custom' : 'Custom…', sub: 'Type any length up to 5 minutes' }], custom ? 'custom' : len, (v) => setLen(v === 'custom' ? (custom ? len : '20') : v), { cls: 'jb-size', title: 'Video length' }),
                custom
                  ? h('label', { class: 'vid-secs-wrap', title: 'Video length in seconds (1 to 300)' },
                      h('input', { class: 'vid-secs', type: 'number', min: '1', max: '300', step: '1', value: len, onchange: (e: Event) => { const n = Math.round(Number((e.target as HTMLInputElement).value)); setLen(String(Math.min(300, Math.max(1, Number.isFinite(n) ? n : 20)))); } }),
                      h('span', null, 's'))
                  : null,
                h('button', { class: `jb-size jb-shape ${loud ? 'on' : ''}`, type: 'button', title: loud ? 'Music and sound effects are on' : 'Music and sound effects are off', onclick: () => { job.vsound = loud ? 'off' : 'on'; save(); rerender(); } }, icon(loud ? 'sound' : 'mute', 14), h('span', { class: 'vid-word' }, loud ? 'Sound' : 'Muted')),
                voice.el,
                h('button', { class: `ctl-icon jb-opt ${job.thinking ? 'on' : 'off'}`, type: 'button', 'data-tip': job.thinking ? 'Thinking on' : 'Thinking off', onclick: () => { job.thinking = !job.thinking; save(); rerender(); } }, icon('brain', 15)),
                h('button', { class: 'jb-size jb-folder', type: 'button', title: 'Open the folder where job videos are saved', onclick: () => deps.openMedia('videos') }, icon('folder', 14), h('span', { class: 'vid-tail' }, 'Videos folder')),
              );
              fitRow(row, voice.el);
              return row;
            })()
          : h('div', { class: 'jb-opts' },
              h('button', { class: 'ctl-icon jb-opt', type: 'button', 'data-tip': job.folder ? `Folder: ${folderName}` : 'Choose a folder', onclick: async () => { const p = await deps.pickFolder(); if (p) { job.folder = p; save(); rerender(); } } }, icon('folder', 15)),
              h('span', { class: 'jb-opt-text' }, folderName ?? 'No folder yet'),
              h('button', { class: `ctl-icon jb-opt ${job.thinking ? 'on' : 'off'}`, type: 'button', 'data-tip': job.thinking ? 'Thinking on' : 'Thinking off', onclick: () => { job.thinking = !job.thinking; save(); rerender(); } }, icon('brain', 15)),
              h('button', { class: `ctl-icon jb-opt ${job.perm === 'ask' ? 'on' : ''}`, type: 'button', 'data-tip': job.perm === 'bypass' ? 'Bypass permissions · click to ask first' : 'Ask permissions · click to bypass', onclick: () => { job.perm = job.perm === 'bypass' ? 'ask' : 'bypass'; save(); rerender(); } }, icon(job.perm === 'bypass' ? 'unlock' : 'shield', 15)),
            ),
    ),
    h('section', { class: 'card jb-card jb-plan' },
      h('div', { class: 'jb-card-title' }, 'Schedule', h('span', { class: 'jb-info', title: `Jobs run while LocalMaxxer is open, one at a time. If your ${PC} was asleep, a missed run starts when it wakes, up to 6 hours late.` }, icon('info', 14))),
      seg,
      detail,
      h('div', { class: `jb-next ${next !== null ? 'set' : ''}` },
        icon('clock', 15),
        h('div', { class: 'jb-next-text' },
          h('span', null, running ? 'Running now' : !job.prompt.trim() ? 'No task yet' : !job.enabled ? 'Paused' : next === null ? 'No upcoming run' : `Next run ${whenText(next)}`),
          h('span', { class: 'jb-sched' }, describe(s)),
        ),
      ),
    ),
    ),
    h('section', { class: 'card jb-card jb-log' },
      h('div', { class: 'jb-card-title' }, `Runs${runs.length ? ` · ${runs.length}` : ''}`),
      runs.length
        ? h('div', { class: 'jb-runs' }, ...runs.map((r) => h('button', { class: `jb-run ${r.status}`, type: 'button', onclick: () => deps.openRun(r.id) },
            h('span', { class: 'jb-run-ic' }, r.status === 'running' ? h('span', { class: 'spinner-xs' }) : icon(r.status === 'error' ? 'alert' : r.status === 'stopped' ? 'stop' : 'check', 13)),
            h('span', { class: 'jb-run-title' }, r.title),
            h('span', { class: 'jb-run-when' }, new Date(r.when).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })),
          )))
        : h('div', { class: 'jb-hint' }, 'Each run is saved as a chat you can open and continue.'),
    ),
  );
}
