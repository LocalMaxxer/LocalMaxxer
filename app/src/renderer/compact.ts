import type { EngineMsg } from './agent.js';

export const COMPACT_ASK =
  'Write a compact technical handoff of our conversation so far so work can continue seamlessly in a fresh context window. Keep it under 650 words and put what is still open near the top. Write plain structured notes in English, not a reply to me, with these sections:\n- Goal: what the user is trying to build/analyze/solve and any constraints.\n- Stage & Progress: current stage/milestone, what is complete, and any on-disk plan/progress files (e.g. .localmaxxer/PROGRESS.md).\n- Done: verified outcomes, exact file paths created/modified, commands/tests run and their observed outputs.\n- Open & Immediate Next Step: unfinished work, failing checks, active remote task IDs/status, and the exact next tool call to run first.\n- Technical Facts: exact hex addresses/offsets, symbol/function names, struct layouts, tool paths, build/test commands, decisions, and dead ends already ruled out (preserve exact identifiers and numbers; do not generalize them away).\nLeave out greetings and obsolete chatter.';

export const GO_ON = 'Continue exactly where you left off and finish what I asked for. Do not repeat what is already there.';

export const GO_ON_TOOLS = 'Continue the original request immediately from the checkpoint above using your tools. Do not ask permission to continue and do not re-read files or repeat checks that are already verified unless they changed. Finish the open work and verify the outcomes with real tool output before reporting completion.';

export const WRAP_UP = 'Tell me in two or three sentences what is finished and what is still open. Do not use tools now.';

const GAP = '\n[… left out to save context …]\n';

export interface Pace {
  read: number;
  write: number;
}

const between = (low: number, x: number, high: number): number => Math.round(Math.max(low, Math.min(high, x)));

export function budget(p: Pace, room: number): { write: number; notes: number; keep: number; ask: number; most: number; ms: number } {
  return {
    write: between(260, p.write * 18, Math.min(1400, room / 5)),
    notes: between(2200, p.read * 32, Math.min(12000, room * 0.8)),
    keep: between(400, p.read * 12, Math.min(8000, room * 0.25)),
    ask: between(1500, p.read * 30, Math.min(9000, room * 0.8)),
    most: between(600, p.read * 8, 4500),
    ms: between(45_000, (240 / p.write + 900 / p.read) * 2000, 120_000),
  };
}

export const charsOf = (list: EngineMsg[]): number =>
  list.reduce((n, m) => n + 16 + m.content.length + (m.tool_calls ?? []).reduce((a, c) => a + 40 + c.name.length + Object.entries(c.args ?? {}).reduce((b, [k, v]) => b + k.length + String(v).length + 16, 0), 0), 0);

function cut(text: string, most: number, end = false): string {
  if (text.length <= most) return text;
  const room = Math.max(0, most - GAP.length);
  const head = end ? 0 : Math.ceil(room * 0.6);
  return text.slice(0, head) + GAP + text.slice(text.length - (room - head));
}

function slim(m: EngineMsg, most: number): EngineMsg {
  const out: EngineMsg = { role: m.role, content: cut(m.content, most, m.role === 'assistant') };
  if (m.tool_calls?.length) out.tool_calls = m.tool_calls.map((c) => ({ name: c.name, args: Object.fromEntries(Object.entries(c.args ?? {}).map(([k, v]) => [k, cut(String(v), most)])) }));
  return out;
}

export function sound(text: string): boolean {
  const t = text.trim();
  if (t.length < 60 || /^<\|?(tool_call|function)/.test(t)) return false;
  const lines = t.split('\n').map((l) => l.trim().toLowerCase()).filter((l) => l.length > 12);
  return lines.length < 6 || new Set(lines).size / lines.length > 0.7;
}

export function plainNotes(list: EngineMsg[]): string {
  const before = list.filter((m) => m.role === 'system').map((m) => cut(m.content, 3200));
  const asked = list.filter((m) => m.role === 'user').slice(-12).map((m) => `- ${cut(m.content.replace(/\s+/g, ' ').trim(), 450)}`);
  const edited = new Set<string>();
  const did: string[] = [];
  for (const g of groupsOf(list.filter((m) => m.role !== 'system' && m.role !== 'user'))) {
    (g[0].tool_calls ?? []).forEach((c, i) => {
      const target = String(c.args?.path ?? c.args?.command ?? c.args?.query ?? c.args?.url ?? '').trim();
      if ((c.name === 'write' || c.name === 'edit' || c.name === 'write_file' || c.name === 'edit_file') && c.args?.path) {
        edited.add(String(c.args.path));
      }
      const res = cut(String(g[i + 1]?.content ?? '').replace(/\s+/g, ' ').trim(), 160);
      const entry = `- ${c.name} ${cut(target, 160)}${res ? ` -> ${res}` : ''}`.trim();
      if (!did.includes(entry)) did.push(entry);
    });
  }
  const last = [...list].reverse().find((m) => m.role === 'assistant' && m.content.trim())?.content.trim();
  return [
    ...before,
    asked.length ? `What the user asked, oldest first:\n${asked.join('\n')}` : '',
    edited.size ? `Files written or edited:\n${[...edited].slice(-25).map((p) => `- ${p}`).join('\n')}` : '',
    did.length ? `Recent tool actions and results:\n${did.slice(-24).join('\n')}` : '',
    last ? `Latest assistant analysis:\n${cut(last, 1600)}` : '',
  ].filter(Boolean).join('\n\n');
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

export function digest(list: EngineMsg[], most: number): EngineMsg[] {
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
  const said = keep.some((m) => m.role === 'user') ? '' : [...list].reverse().find((m) => m.role === 'user')?.content ?? '';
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
