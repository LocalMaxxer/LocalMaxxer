import type { EngineMsg } from './agent.js';
import { PICTURE_MARK, type Picture } from './files.js';

export const COMPACT_ASK =
  'Write a compact summary of our whole conversation so far, so we can keep going with less context. Keep it under 400 words and start with what is still open. Write plain notes in English, not a reply to me, with these parts: Goal (what I am trying to do and how I want it). Done (what is finished, with exact file names and paths, commands that were run and what came out). Open (what I asked for that is not done yet, and the exact next step; write “nothing” when everything I asked for is finished). Facts (decisions, names, numbers, errors and anything else that is still needed; copy short code exactly, for long code keep its structure and the parts still being changed). Leave out greetings and anything that no longer matters.';

export const GO_ON = 'Continue exactly where you left off and finish what I asked for. Do not repeat what is already there.';

export const GO_ON_TOOLS = 'Go on with what I asked for. Everything under Done is finished and correct, so do not read or check those files again. If nothing is open any more, tell me in one or two sentences that it is done.';

export const WRAP_UP = 'Tell me in two or three sentences what is finished and what is still open. Do not use tools now.';

const GAP = '\n[… left out to save context …]\n';

export interface Pace {
  read: number;
  write: number;
}

const between = (low: number, x: number, high: number): number => Math.round(Math.max(low, Math.min(high, x)));

export function budget(p: Pace, room: number): { write: number; notes: number; keep: number; ask: number; most: number; ms: number } {
  return {
    write: between(200, p.write * 15, Math.min(1000, room / 6)),
    notes: between(1800, p.read * 30, Math.min(9000, room * 0.8)),
    keep: between(300, p.read * 10, Math.min(6000, room * 0.2)),
    ask: between(1500, p.read * 30, Math.min(9000, room * 0.8)),
    most: between(500, p.read * 8, 4000),
    ms: between(45_000, (200 / p.write + 900 / p.read) * 2000, 120_000),
  };
}

/** About as many characters as text of the same token count has. */
const pictureChars = (p: Picture): number => Math.round((p.w * p.h) / 1024 / 0.3);

const withoutPictures = (m: EngineMsg): EngineMsg => {
  if (!m.images?.length) return m;
  const { images: _, ...rest } = m;
  return { ...rest, content: m.content.split(PICTURE_MARK).join('\n(An image was shown here earlier.)\n') };
};

export const charsOf = (list: EngineMsg[]): number =>
  list.reduce((n, m) => n + 16 + m.content.length + (m.images ?? []).reduce((a, p) => a + pictureChars(p), 0) + (m.tool_calls ?? []).reduce((a, c) => a + 40 + c.name.length + Object.entries(c.args ?? {}).reduce((b, [k, v]) => b + k.length + String(v).length + 16, 0), 0), 0);

function cut(text: string, most: number, end = false): string {
  if (text.length <= most) return text;
  const room = Math.max(0, most - GAP.length);
  const head = end ? 0 : Math.ceil(room * 0.6);
  return text.slice(0, head) + GAP + text.slice(text.length - (room - head));
}

function slim(m: EngineMsg, most: number): EngineMsg {
  const out: EngineMsg = { role: m.role, content: cut(withoutPictures(m).content, most, m.role === 'assistant') };
  if (m.tool_calls?.length) out.tool_calls = m.tool_calls.map((c) => ({ name: c.name, args: Object.fromEntries(Object.entries(c.args ?? {}).map(([k, v]) => [k, cut(String(v), most)])) }));
  return out;
}

export function sound(text: string): boolean {
  const t = text.trim();
  if (t.length < 60 || /^<\|?(tool_call|function)/.test(t)) return false;
  const lines = t.split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l.length > 12);
  return lines.length < 6 || new Set(lines).size / lines.length > 0.7;
}

export function plainNotes(given: EngineMsg[]): string {
  const list = given.map(withoutPictures);
  const before = list.filter((m) => m.role === 'system').map((m) => cut(m.content, 2400));
  const asked = list.filter((m) => m.role === 'user').slice(-12).map((m) => `- ${cut(m.content.replace(/\s+/g, ' ').trim(), 400)}`);
  const did = [...new Set(list.flatMap((m) => m.tool_calls ?? []).map((c) => `- ${c.name} ${cut(String(c.args?.path ?? c.args?.command ?? c.args?.query ?? c.args?.url ?? ''), 160)}`.trim()))].slice(-20);
  const last = [...list].reverse().find((m) => m.role === 'assistant' && m.content.trim())?.content.trim();
  return [...before, asked.length ? `What the user asked, oldest first:\n${asked.join('\n')}` : '', did.length ? `Tools used:\n${did.join('\n')}` : '', last ? `The last answer:\n${cut(last, 1200)}` : ''].filter(Boolean).join('\n\n');
}

function groupsOf(list: EngineMsg[]): EngineMsg[][] {
  const out: EngineMsg[][] = [];
  for (const m of list) {
    if (m.role === 'tool' && out.length) out[out.length - 1].push(m);
    else out.push([m]);
  }
  return out;
}

const shape = (m: EngineMsg): string => (m.tool_calls ?? []).map((c) => `${c.name} ${JSON.stringify(c.args ?? {})}`).join('\n').replace(/\d+/g, '#');

export function thin(list: EngineMsg[]): EngineMsg[] {
  const groups = groupsOf(list);
  return groups.filter((g, i) => {
    const s = shape(g[0]);
    return !s || g[0].content.trim() !== '' || !groups[i + 1] || shape(groups[i + 1][0]) !== s;
  }).flat();
}

const line = (s: string, most: number): string => cut(s.replace(/\s+/g, ' ').trim(), most).replace(/\s+/g, ' ');

export function digest(given: EngineMsg[], most: number): EngineMsg[] {
  const list = given.map(withoutPictures);
  const old = list.filter((m) => m.role === 'system').map((m) => cut(m.content, most * 0.25));
  const asks = list.filter((m) => m.role === 'user');
  const last = asks[asks.length - 1];
  const before = asks.slice(0, -1).slice(-8).map((m) => `- ${line(m.content, 240)}`);
  const log: { text: string; same: string; n: number }[] = [];
  for (const g of groupsOf(list.filter((m) => m.role !== 'system' && m.role !== 'user'))) {
    (g[0].tool_calls ?? []).forEach((c, i) => {
      const what = String(c.args?.path ?? c.args?.command ?? c.args?.query ?? c.args?.url ?? c.args?.action ?? '');
      const same = `${c.name} ${what}`.replace(/\d+/g, '#');
      const text = `- ${c.name} ${line(what, 150)} -> ${line(g[i + 1]?.content ?? '', 110)}`;
      const prev = log[log.length - 1];
      if (prev?.same === same) Object.assign(prev, { text, n: prev.n + 1 });
      else log.push({ text, same, n: 1 });
    });
  }
  const said = list.filter((m) => m.role === 'assistant' && m.content.trim()).slice(-3).map((m) => `- ${line(m.content, 500)}`);
  const head = [...old, before.length ? `Earlier requests of the user:\n${before.join('\n')}` : '', last ? `The user's latest request:\n${cut(last.content, most * 0.4)}` : '', said.length ? `The latest answers:\n${said.join('\n')}` : ''].filter(Boolean).join('\n\n');
  const steps: string[] = [];
  let left = Math.max(1000, most - head.length);
  for (const l of log.reverse()) {
    const t = l.n > 1 ? `${l.text} (${l.n} times)` : l.text;
    if (t.length > left) break;
    steps.unshift(t);
    left -= t.length;
  }
  return [{ role: 'user', content: `These are the notes of our conversation so far.\n\n${head}${steps.length ? `\n\nTool calls and results, oldest first:\n${steps.join('\n')}` : ''}` }, { role: 'assistant', content: 'I have read the notes.' }];
}

export function lastPart(list: EngineMsg[], room: number, askMost = 6000): { keep: EngineMsg[]; ask: string } {
  const groups = groupsOf(thin(list.filter((m) => m.role !== 'system')));
  const keep: EngineMsg[] = [];
  let left = room;
  for (let i = groups.length - 1; i >= 0; i--) {
    let g = groups[i].map((m) => slim(m, Math.max(400, room / 3)));
    if (charsOf(g) > left) {
      if (keep.length) break;
      g = groups[i].map((m) => slim(m, Math.max(200, room / (groups[i].length * 2))));
    }
    keep.unshift(...g);
    left -= charsOf(g);
    if (left <= 0) break;
  }
  const asked = [...list].reverse().find((m) => m.role === 'user');
  const said = asked && !keep.some((m) => m.role === 'user') ? withoutPictures(asked).content : '';
  return { keep, ask: cut(said, Math.max(400, askMost)) };
}

export function shorten(list: EngineMsg[], over: number): EngineMsg[] {
  if (over <= 0) return list;
  const out = [...list];
  const goal = Math.max(600, charsOf(list) - over);
  for (const most of [2400, 900, 300]) {
    for (let i = out.length - 1; i >= 0; i--) {
      if (charsOf(out) <= goal) return out;
      if (out[i].role !== 'system') out[i] = slim(out[i], most);
    }
  }
  while (out.length > 2 && charsOf(out) > goal) {
    const at = out.findIndex((m) => m.role !== 'system');
    if (at < 0) break;
    out.splice(at, 1);
    while (out[at]?.role === 'tool') out.splice(at, 1);
  }
  return out;
}

export function summaryNote(summary: string, ask: string | undefined, tools: boolean): string {
  const parts = [`Summary of the earlier part of this conversation (older messages were compacted to save context):\n\n${summary}`];
  if (ask) parts.push(`The user's last request, word for word:\n${ask}`);
  parts.push(tools ? 'All your tools work exactly as before. Whatever is listed as open is not done yet: do it with tool calls, do not only say that you will. Whatever is listed as done is finished: do not read or check it again unless you have to change it.' : 'Whatever is listed as open is not done yet.');
  return parts.join('\n\n');
}
