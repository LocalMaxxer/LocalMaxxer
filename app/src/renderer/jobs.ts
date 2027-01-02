export type ScheduleKind = 'manual' | 'once' | 'interval' | 'daily' | 'monthly' | 'loop' | 'cron';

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
  since?: number;
  lastRun?: number;
  lastEnd?: number;
  lastStatus?: 'done' | 'error' | 'stopped' | 'ask';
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

export function parseTime(t: string): [number, number] | null {
  if (typeof t !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return null;
  const hh = Number(m[1]), mm = Number(m[2]);
  return hh <= 23 && mm <= 59 ? [hh, mm] : null;
}

function parseField(f: string, lo: number, hi: number, names?: string[], sunday = false): Set<number> | null {
  const out = new Set<number>();
  for (const part of f.toLowerCase().split(',')) {
    const pieces = part.split('/');
    if (pieces.length > 2 || pieces.some((piece) => !piece)) return null;
    const [rangeRaw, stepRaw] = pieces;
    if (stepRaw !== undefined && !/^\d+$/.test(stepRaw)) return null;
    const step = stepRaw === undefined ? 1 : Number(stepRaw);
    if (!Number.isSafeInteger(step) || step < 1) return null;
    const val = (v: string) => {
      if (names) {
        const i = names.findIndex((name) => name === v || name.slice(0, 3) === v);
        if (i >= 0) return i + (lo === 1 ? 1 : 0);
      }
      return /^\d+$/.test(v) ? Number(v) : NaN;
    };
    let a: number;
    let b: number;
    if (rangeRaw === '*') {
      a = lo;
      b = sunday ? 6 : hi;
    } else if (rangeRaw.includes('-')) {
      const range = rangeRaw.split('-');
      if (range.length !== 2) return null;
      a = val(range[0]);
      b = val(range[1]);
    } else {
      a = val(rangeRaw);
      b = stepRaw === undefined ? a : hi;
    }
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < lo || b > hi || a > b) return null;
    for (let v = a; v <= b; v += step) out.add(sunday && v === 7 ? 0 : v);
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

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DOWS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function parseCron(expr: string): Cron | null {
  const alias: Record<string, string> = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *', '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *' };
  if (typeof expr !== 'string') return null;
  const normalized = expr.trim().toLowerCase();
  const f = (Object.hasOwn(alias, normalized) ? alias[normalized] : normalized).split(/\s+/);
  if (f.length !== 5) return null;
  const min = parseField(f[0], 0, 59);
  const hour = parseField(f[1], 0, 23);
  const dom = parseField(f[2], 1, 31);
  const mon = parseField(f[3], 1, 12, MONTHS);
  const dow = parseField(f[4], 0, 7, DOWS, true);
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

export function scheduleIssue(s: Schedule): string | null {
  if (s.kind === 'daily' && s.times?.some((t) => !parseTime(t))) return 'Choose a valid daily time';
  if (s.kind === 'monthly') {
    if (s.dom !== undefined && (!Number.isInteger(s.dom) || s.dom < 1 || s.dom > 31)) return 'Choose a valid day of the month';
    if (s.times?.some((t) => !parseTime(t))) return 'Choose a valid monthly time';
  }
  if (s.kind === 'cron' && !parseCron(s.cron ?? '')) return 'Enter a valid cron expression';
  return null;
}

function after(s: Schedule, from: number): number | null {
  if (scheduleIssue(s)) return null;
  if (s.kind === 'interval') return from + Math.max(1, s.every ?? 1) * (s.unit === 'days' ? 24 * HOUR : s.unit === 'hours' ? HOUR : MIN);
  if (s.kind === 'daily') {
    const times = (s.times?.length ? s.times : ['07:00']).map(parseTime).filter((t): t is [number, number] => t !== null).sort((a, b) => a[0] * 60 + a[1] - (b[0] * 60 + b[1]));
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
    const time = parseTime(s.times?.[0] ?? '09:00');
    if (!time) return null;
    const [hh, mm] = time;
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
  if (!job.enabled || running || s.kind === 'manual' || !job.prompt.trim()) return null;
  if (s.maxRuns && job.count >= s.maxRuns && (s.kind === 'interval' || s.kind === 'loop')) return null;
  if (s.kind === 'once') return !s.at || Math.max(job.lastRun ?? 0, job.since ?? 0) >= s.at ? null : s.at;
  if (s.kind === 'loop') return (job.lastEnd ?? job.lastRun ?? job.created - (s.pause ?? 0) * MIN) + (s.pause ?? 0) * MIN;
  const base = Math.max(job.lastRun ?? job.created, job.since ?? 0);
  let n = after(s, base);
  if (n !== null && n < now - CATCH_UP) n = after(s, now);
  return n;
}

export const clock = (t: string): string => {
  const time = parseTime(t);
  if (!time) return 'Invalid time';
  const [hh, mm] = time;
  return new Date(2000, 0, 1, hh, mm).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

const ordinal = (n: number) => `${n}${n % 10 === 1 && n !== 11 ? 'st' : n % 10 === 2 && n !== 12 ? 'nd' : n % 10 === 3 && n !== 13 ? 'rd' : 'th'}`;

export function describe(s: Schedule): string {
  if (s.kind === 'manual') return 'Instantly';
  const issue = scheduleIssue(s);
  if (issue) return issue;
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
  if (d < HOUR - MIN) return `in ${Math.max(1, Math.round(d / MIN))} min`;
  const same = new Date(t).toDateString() === new Date(now).toDateString();
  const tomorrow = new Date(t).toDateString() === new Date(now + 24 * HOUR).toDateString();
  const time = new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (same) return `today ${time}`;
  if (tomorrow) return `tomorrow ${time}`;
  return new Date(t).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

const FILM = '(?:video|clip|short|ad|advert|animation|reel|tiktok|film|movie|cartoon|intro)s?';
export function videoWish(text: string): { fmt?: string; len?: string } {
  const s = text.toLowerCase();
  const out: { fmt?: string; len?: string } = {};
  if (/\b16\s*[:x]\s*9\b|\bwide\s?screen\b|\bhorizontal\b|\b(?:video|clip|it)\s+(?:in\s+|to\s+)?(?:wide|landscape)\b/.test(s) || new RegExp(`\\b(?:wide|landscape|youtube)\\s+(?:\\w+\\s+){0,2}${FILM}\\b`).test(s) && !/\byoutube shorts?\b/.test(s)) out.fmt = 'youtube';
  else if (/\b9\s*[:x]\s*16\b|\byoutube shorts?\b|\b(?:video|clip|it)\s+(?:in\s+|to\s+)?(?:vertical|portrait)\b/.test(s) || new RegExp(`\\b(?:vertical|portrait|tall)\\s+(?:\\w+\\s+){0,2}${FILM}\\b`).test(s)) out.fmt = 'tiktok';
  else if (/\b1\s*[:x]\s*1\b/.test(s) || new RegExp(`\\bsquare\\s+(?:\\w+\\s+){0,2}${FILM}\\b`).test(s)) out.fmt = 'square';
  const unit = '(s|secs?|seconds?|m|mins?|minutes?)';
  const m = new RegExp(`\\b(\\d{1,3})[\\s-]*${unit}[\\s-]+(?:long\\s+)?(?:\\w+\\s+){0,3}?${FILM}\\b`).exec(s) ?? new RegExp(`\\b${FILM}\\b[^.!?]{0,40}?\\b(\\d{1,3})[\\s-]*${unit}\\s+long\\b`).exec(s) ?? new RegExp(`^\\W*(\\d{1,3})[\\s-]*${unit}\\b\\W*(?:long\\b)?\\W*[,:]`).exec(s);
  if (m) {
    const secs = Number(m[1]) * (/^m/.test(m[2]) ? 60 : 1);
    if (secs >= 1 && secs <= 300) out.len = String(secs);
  }
  return out;
}
