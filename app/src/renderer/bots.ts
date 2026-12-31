import { Job, Schedule } from './jobs.js';
import { Look, PLAIN, asLook } from './botface.js';

export interface Bot extends Job {
  label?: string;
  look: Look;
  skill?: string;
  skills?: string[];
  skillName?: string;
  model?: string;
  context?: number;
  alert: 'screen' | 'note';
  last?: string;
  pinned?: number;
}

export interface Step {
  bot: string;
  pass: string;
}

export interface Cycle {
  id: string;
  name: string;
  steps: Step[];
  schedule: Schedule;
  enabled: boolean;
  created: number;
  since?: number;
  lastRun?: number;
  lastEnd?: number;
  lastStatus?: 'done' | 'error' | 'stopped' | 'ask';
  count: number;
  pinned?: number;
}

export const ruler = (b: Bot, cycles: Cycle[]): Cycle | undefined => cycles.find((c) => c.steps.some((s) => s.bot === b.id));

const NAMES = ['Rivet', 'Bolt', 'Piston', 'Sprocket', 'Gizmo', 'Rusty', 'Cog', 'Widget', 'Dash', 'Turbo', 'Socket', 'Pixel', 'Clamp', 'Diesel', 'Tinker', 'Nova', 'Wedge', 'Spark'];
const any = (n: number) => Math.floor(Math.random() * n);

export function newBot(id: string, folder: string | null, others: Bot[], model?: string): Bot {
  const free = NAMES.filter((n) => !others.some((b) => b.name === n));
  return {
    id, name: free[any(free.length)] ?? `Bot ${others.length + 1}`, prompt: '', folder: folder ?? undefined, thinking: false, perm: 'bypass', enabled: true, schedule: { kind: 'manual' }, created: Date.now(), count: 0, runs: [],
    look: { ...PLAIN }, alert: 'note', model,
  };
}

export function upgrade(j: Job | Bot): Bot {
  const { pc: _, ...b } = j as Bot & { pc?: boolean };
  return { ...b, look: asLook(b.look), alert: b.alert === 'screen' ? 'screen' : 'note' };
}

export function newCycle(id: string, others: Cycle[]): Cycle {
  return { id, name: others.length ? `Cycle ${others.length + 1}` : 'My cycle', steps: [], schedule: { kind: 'manual' }, enabled: true, created: Date.now(), count: 0 };
}

const ASKS = /^\W*QUESTION:\s*/im;
export function questionIn(text: string): string | null {
  const m = ASKS.exec(text);
  return m ? text.slice(m.index + m[0].length).trim() || null : null;
}

export interface Report {
  from: string;
  result: string;
  files: string[];
}

export interface Baton extends Report {
  message: string;
  earlier?: Report[];
}

const reportOf = (r: Report): string => `${r.from}: ${r.result.trim()}${r.files.length ? `\nFiles: ${r.files.join(', ')}` : ''}`;

export function botNote(b: Bot, skills: { id: string; name: string; text: string }[] | null, baton?: Baton): string {
  const parts = [`You are ${b.name}${b.label?.trim() ? `, ${b.label.trim()}` : ''}, a bot that does one job on this PC for the user. Work on your own until the job is done. Decide small things yourself. Use a shell command to add up, count or compare more than three values, never your head. Only when you really cannot go on without the user, stop and write one short question as your last message, starting with QUESTION:`];
  if (b.prompt.trim()) parts.push(`Your job:\n${b.prompt.trim()}`);
  const list = (skills ?? []).filter((s) => s.text?.trim());
  if (list.length === 1) {
    parts.push(`Follow this skill to do it:\n<skill name="${list[0].name.replace(/"/g, "'")}">\n${list[0].text.trim()}\n</skill>`);
  } else if (list.length > 1) {
    parts.push(`You have ${list.length} skills enabled. Follow the one that fits the job; the others when relevant:\n${list.map((s) => `<skill name="${s.name.replace(/"/g, "'")}">\n${s.text.trim()}\n</skill>`).join('\n\n')}`);
  }
  if (b.folder) parts.push(`Your folder is ${b.folder}. Save every file you make there and use full paths.`);
  if (baton) {
    parts.push(`${baton.from} worked before you and hands over to you.${baton.message.trim() ? `\nWhat you should do with it: ${baton.message.trim()}` : ''}\nWhat ${baton.from} reported:\n<report>\n${baton.result.trim()}\n</report>${baton.files.length ? `\nFiles from ${baton.from}:\n${baton.files.join('\n')}` : ''}`);
  }
  if (baton?.earlier?.length) parts.push(`Reports from the bots before ${baton.from}, first to last:\n<earlier>\n${baton.earlier.map(reportOf).join('\n\n')}\n</earlier>`);
  if (b.last) parts.push(`This was your report last time. It is old, so do the job again and look at everything anew:\n<last>\n${b.last}\n</last>`);
  parts.push(`Your last message is shown to the user as your report. Write it like a short message to a person: the result first, at most five sentences.`);
  parts.push(`IMPORTANT: Do not create any files in your workspace unless explicitly instructed to. Answer in chat only.`);
  return parts.join('\n\n');
}
