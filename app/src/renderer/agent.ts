import { fmt, h, icon, pcMark, PC } from './dom.js';
import { copyButton } from './markdown.js';
import { codePre, liveArgs, liveCode, repaint, stepLines } from './code.js';
import type { DelegateTaskView } from './api.js';

export type StepStatus = 'prep' | 'pending' | 'ask' | 'running' | 'done' | 'error' | 'denied' | 'question';

export interface Step {
  t: 'text' | 'tool';
  hush?: boolean;
  turn: number;
  text?: string;
  call?: string;
  name?: string;
  kind?: string;
  label?: string;
  args?: Record<string, string>;
  status?: StepStatus;
  preview?: string;
  title?: string;
  detail?: string;
  model?: string;
  path?: string;
  added?: number;
  removed?: number;
  ms?: number;
  question?: string;
  answer?: string;
  chars?: number;
  live?: string;
  pct?: number;
  thumb?: string;
  vw?: number;
  vh?: number;
  vdur?: number;
}

export interface ToolHandlers {
  decide(step: Step, allow: boolean, always: boolean): void;
  answer(step: Step, text: string): void;
  showItem(path: string): void;
  showBrowser(): void;
  preview?(path: string): void;
  playVideo?(path: string): void;
  thumbUrl?(path: string): Promise<string | null>;
}

const KIND_ICON: Record<string, string> = { read: 'file', edit: 'edit', exec: 'terminal', web: 'globe', ask: 'info', video: 'film', device: 'nodes', other: 'agent' };
const kindIcon = (k: string): Element | null => (k === 'pc' ? pcMark(15) : k === 'skill' ? null : icon(KIND_ICON[k] ?? 'agent', 15));

function videoCard(s: Step, on: ToolHandlers): HTMLElement | null {
  if (s.kind !== 'video' || s.status !== 'done' || !s.path || !/\.(mp4|m4v|webm|mov)$/i.test(s.path) || !on.playVideo) return null;
  const img = h('img', { class: 'vid-thumb', alt: '' }) as HTMLImageElement;
  if (s.thumb && on.thumbUrl) void on.thumbUrl(s.thumb).then((u) => { if (u) img.src = u; else img.remove(); });
  else img.remove();
  const meta = [s.vdur ? `${s.vdur.toFixed(1)} s` : '', s.vw && s.vh ? `${s.vw}×${s.vh}` : ''].filter(Boolean).join(' · ');
  return h('button', { class: `vid-card ${s.vh && s.vw && s.vh > s.vw ? 'tall' : ''}`, type: 'button', title: 'Play this video', onclick: () => on.playVideo!(s.path!) },
    h('span', { class: 'vid-frame' }, img, h('span', { class: 'vid-play' }, icon('play', 18))),
    h('span', { class: 'vid-text' }, h('span', { class: 'vid-name' }, fileOf(s.path)), meta ? h('span', { class: 'vid-meta' }, meta) : null),
  );
}

export function summary(s: Step): string {
  if (s.kind === 'skill') return `${s.status === 'running' ? 'Loading skill' : 'Loaded skill'} · ${s.label ?? 'Skill'}`;
  if (s.kind === 'video' && (s.status === 'running' || s.status === 'pending') && !s.title) {
    const what = fileOf(s.args?.path) || 'the video';
    return `${s.args?.action === 'play' ? 'Opening' : 'Rendering'} ${what}${s.pct !== undefined ? ` · ${Math.round(s.pct * 100)}%` : ''}`;
  }
  if (s.title) return s.title;
  const a = s.args ?? {};
  if (s.name === 'browser') {
    const verb: Record<string, string> = { search: 'Searching for', open: 'Opening', newtab: 'Opening', read: 'Reading the page', click: 'Clicking element', type: 'Typing into element', key: 'Pressing', scroll: 'Scrolling', back: 'Going back', tabs: 'Checking tabs', tab: 'Switching to tab', close: 'Closing tab' };
    const obj = a.query ?? a.url ?? (a.action === 'key' ? a.text : a.ref ?? a.index) ?? '';
    return `${verb[a.action ?? ''] ?? 'Browsing'}${obj ? ` ${obj}` : ''}`;
  }
  if (s.name === 'delegate') {
    const act = (a.action ?? '').toLowerCase();
    if (act === 'start') return `Starting parallel task on ${a.device || 'remote device'}`;
    if (act === 'wait' || act === 'collect') return `Collecting results from ${a.task || 'remote devices'}`;
    if (act === 'ask' || act === 'run') return `Asking ${a.device || 'remote device'}`;
    if (act === 'status') return `Checking remote device tasks`;
    if (act === 'list') return `Checking loaded remote devices`;
    return `Delegating to ${a.device || 'remote device'}`;
  }
  const pick = a.path ?? a.command ?? a.query ?? a.text ?? a.name ?? a.url ?? a.pattern ?? a.task ?? a.task_id ?? a.question ?? '';
  const short = pick.split('\n')[0];
  return `${s.label ?? s.name ?? 'Tool'}${short ? ` · ${short.length > 90 ? short.slice(0, 90) + '…' : short}` : ''}`;
}

const detailEl = (s: Step, text: string): HTMLElement => codePre(stepLines({ kind: s.kind, name: s.name, status: s.status, path: s.path ?? s.args?.path, command: s.args?.command }, text, s.kind === 'edit' && s.status !== 'error'), 'tool-pre');

const openRows = new WeakSet<Step>();
const rowStep = new WeakMap<HTMLElement, Step>();
const rowShape = new WeakMap<HTMLElement, string>();
const rowText = new WeakMap<HTMLElement, string>();

const PREP_VERB: Record<string, string> = { write: 'Writing', edit: 'Editing', read: 'Reading', find: 'Searching', shell: 'Preparing a command', browser: 'Preparing a web step', video: 'Preparing the render', brief: 'Planning the film', ask: 'Writing a question', delegate: 'Delegating to a remote device' };

function prepTitle(s: Step): string {
  const file = fileOf(liveArgs((s.live ?? '').slice(0, 2000)).path?.trim());
  const verb = PREP_VERB[s.name ?? ''] ?? (s.name ? `Preparing ${s.label ?? s.name}` : 'Preparing an action');
  const what = file && (s.name === 'write' || s.name === 'edit' || s.name === 'read') ? ` ${file}` : s.name === 'write' || s.name === 'edit' ? ' a file' : '';
  return `${verb}${what}…${s.chars ? ` ${Math.round(s.chars / 4)} tokens` : ''}`;
}

const titleOf = (s: Step): string => (s.status === 'prep' ? prepTitle(s) : s.status === 'question' ? 'Question' : summary(s));
const contentOf = (s: Step): string => (s.status === 'prep' ? liveCode(s.live ?? '').text : s.status === 'ask' ? s.preview ?? '' : s.detail ?? '');
const shapeOf = (s: Step): string => [s.status, s.kind, s.name, s.path ?? '', s.thumb ?? '', s.added ?? 0, s.removed ?? 0, s.ms ?? '', s.question ?? '', s.status === 'prep' ? '' : contentOf(s).length].join('|');

export function patchToolRow(row: HTMLElement, s: Step): boolean {
  if (rowStep.get(row) !== s || rowShape.get(row) !== shapeOf(s)) return false;
  const title = row.querySelector(':scope > .tool-head > .tool-title');
  const t = titleOf(s);
  if (title && title.textContent !== t) title.textContent = t;
  if (s.status === 'prep') {
    const { text, lines } = liveCode(s.live ?? '');
    rowText.set(row, text);
    const pre = row.querySelector<HTMLElement>(':scope > .tool-body > .tool-pre');
    if (pre) repaint(pre, lines);
    else if (text) {
      const note = row.querySelector(':scope > .tool-body > .tool-note');
      const p = codePre(lines, 'tool-pre live');
      if (note) note.replaceWith(p);
      if (row.classList.contains('open')) p.scrollTop = p.scrollHeight;
    }
  }
  return true;
}

export function toolRow(s: Step, on: ToolHandlers): HTMLElement {
  const busy = s.status === 'prep' || s.status === 'running' || s.status === 'pending';
  const stateIcon = busy ? h('span', { class: 'spinner-sm' }) : s.status === 'done' ? icon('check', 14) : s.status === 'ask' || s.status === 'question' ? icon('info', 14) : icon('close', 14);
  const isEdit = s.kind === 'edit';
  const delta = isEdit && (s.added || s.removed) ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${s.added ?? 0}`), h('span', { class: 'minus' }, `−${s.removed ?? 0}`)) : null;
  const head = h('button', { class: 'tool-head', type: 'button' },
    h('span', { class: 'tool-icon' }, kindIcon(s.kind === 'skill' && s.args?.skill === 'pc' ? 'pc' : s.kind ?? 'other')),
    h('span', { class: 'tool-title' }, titleOf(s)),
    delta,
    s.ms !== undefined && s.status === 'done' && s.ms > 1500 ? h('span', { class: 'tool-ms' }, `${(s.ms / 1000).toFixed(1)}s`) : null,
    h('span', { class: `tool-state ${s.status}` }, stateIcon),
    h('span', { class: 'think-chev' }, icon('chevron', 13)),
  );
  const content = contentOf(s);
  let row: HTMLElement | null = null;
  const body = h('div', { class: 'tool-body' },
    content ? (s.status === 'prep' ? codePre(liveCode(s.live ?? '').lines, 'tool-pre live') : detailEl(s, content)) : s.status === 'denied' ? h('div', { class: 'tool-note' }, 'You declined this action.') : h('div', { class: 'tool-note' }, s.status === 'done' ? 'No output.' : 'Working…'),
    h('div', { class: 'tool-foot' },
      content || s.status === 'prep' ? copyButton(() => (row ? rowText.get(row) ?? content : content)) : null,
      s.path && /\.html?$/i.test(s.path) && on.preview ? h('button', { class: 'copy-btn', type: 'button', onclick: () => on.preview!(s.path!) }, icon('globe', 14), h('span', null, 'Preview')) : null,
      s.path ? h('button', { class: 'copy-btn', type: 'button', onclick: () => on.showItem(s.path!) }, icon('folder', 14), h('span', null, 'Show in folder')) : null,
      s.kind === 'web' ? h('button', { class: 'copy-btn', type: 'button', onclick: () => on.showBrowser() }, icon('globe', 14), h('span', null, 'Show browser')) : null,
    ),
  );
  const open = openRows.has(s) && s.status !== 'question' || s.status === 'ask' || (s.status === 'error' && !!s.detail);
  const el = h('div', { class: `tool-row k-${s.kind ?? 'other'} s-${s.status ?? 'pending'} ${open ? 'open' : ''}` }, head, videoCard(s, on), body);
  row = el;
  rowStep.set(el, s);
  rowShape.set(el, shapeOf(s));
  rowText.set(el, content);
  head.addEventListener('click', () => {
    const now = el.classList.toggle('open');
    if (now) openRows.add(s);
    else openRows.delete(s);
    const pre = body.querySelector<HTMLElement>('.tool-pre.live');
    if (now && pre) pre.scrollTop = pre.scrollHeight;
  });
  if (open && s.status === 'prep') {
    requestAnimationFrame(() => {
      const pre = body.querySelector('.tool-pre');
      if (pre) pre.scrollTop = pre.scrollHeight;
    });
  }
  return finishRow(el, s, on);
}

function finishRow(row: HTMLElement, s: Step, on: ToolHandlers): HTMLElement {
  if (s.status === 'ask') {
    const act = s.args?.action;
    const what = s.kind === 'exec' ? 'run this command' : s.kind === 'edit' ? (s.name === 'write' || s.name === 'write_file' ? 'write this file' : 'make this edit') : s.kind === 'web' ? (act === 'type' ? 'type this into the page' : act === 'click' ? 'click this on the page' : 'press this key on the page') : 'do this';
    row.append(
      h('div', { class: 'tool-ask' },
        h('span', { class: 'ask-text' }, `Allow the AI to ${what}?`),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => on.decide(s, false, false) }, 'Deny'),
        h('button', { class: 'btn btn-sm btn-ghost', type: 'button', title: 'Allow this kind of action for the rest of this chat', onclick: () => on.decide(s, true, true) }, 'Allow for this chat'),
        h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => on.decide(s, true, false) }, 'Allow'),
      ),
    );
  }
  if (s.status === 'question') {
    const input = h('input', { class: 'ask-input', type: 'text', placeholder: 'Type your answer…' }) as HTMLInputElement;
    const sendIt = () => {
      const v = input.value.trim();
      if (v) on.answer(s, v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendIt();
    });
    row.append(h('div', { class: 'tool-ask question' }, h('div', { class: 'ask-q' }, s.question ?? ''), h('div', { class: 'ask-line' }, input, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: sendIt }, 'Send'))));
    setTimeout(() => input.focus(), 0);
  }
  return row;
}

const hostOf = (u?: string): string => {
  if (!u) return '';
  try {
    return new URL(/^https?:/i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};
export const fileOf = (p?: string): string => (p ?? '').split(/[\\/]/).filter(Boolean).pop() ?? '';
const actionOf = (s: Step): string => s.args?.action ?? (s.name === 'web_search' ? 'search' : s.name === 'web_fetch' ? 'open' : '');

export function groupTitle(ss: Step[]): string {
  const parts: string[] = [];
  const vids = ss.filter((s) => s.kind === 'video' && s.status === 'done' && s.args?.action !== 'play');
  if (vids.length) parts.push(`made ${fileOf(vids[vids.length - 1].path) || 'a video'}`);
  const web = ss.filter((s) => s.kind === 'web');
  if (web.length) {
    const searches = web.filter((s) => actionOf(s) === 'search').map((s) => s.args?.query ?? s.args?.text ?? '');
    const opens = web.filter((s) => ['open', 'newtab'].includes(actionOf(s)) && s.status !== 'error' && s.status !== 'denied').map((s) => s.args?.url ?? '');
    const isPage = (u: string): boolean => !/^https?:/i.test(u) && /\.html?$/i.test(u);
    const pages = [...new Set(opens.filter(isPage).map(fileOf))].filter(Boolean);
    const hosts = [...new Set(opens.filter((u) => !isPage(u)).map((u) => hostOf(u)).filter(Boolean))];
    if (searches.length) parts.push(`searched the web for “${searches[0]}”${searches.length > 1 ? ` and ${searches.length - 1} more` : ''}`);
    if (hosts.length) parts.push(`opened ${hosts[0]}${hosts.length > 1 ? ` and ${hosts.length - 1} more site${hosts.length > 2 ? 's' : ''}` : ''} in browser`);
    if (pages.length) parts.push(`opened ${pages.length === 1 ? pages[0] : `${pages.length} pages`} in browser`);
    if (!parts.length) parts.push('used the browser');
  }
  const edits = ss.filter((s) => s.kind === 'edit');
  if (edits.length) {
    const files = [...new Set(edits.map((s) => fileOf(s.args?.path)))].filter(Boolean);
    const created = edits.every((s) => /^Created/.test(s.title ?? ''));
    parts.push(`${created ? 'created' : 'edited'} ${files.length === 1 ? files[0] : `${files.length} files`}`);
  }
  const reads = ss.filter((s) => s.kind === 'read');
  if (reads.length) {
    const files = [...new Set(reads.map((s) => fileOf(s.args?.path)))].filter(Boolean);
    parts.push(files.length === 1 && reads.length === 1 ? `read ${files[0]}` : reads.every((s) => s.name === 'find' || s.name === 'grep' || s.name === 'search_files') ? 'searched your files' : `looked through ${reads.length} files`);
  }
  const exec = ss.filter((s) => s.kind === 'exec');
  if (exec.length) parts.push(exec.length === 1 ? 'ran a command' : `ran ${exec.length} commands`);
  const pc = ss.filter((s) => s.kind === 'pc' && s.status === 'done');
  if (pc.length) {
    const opened = [...new Set(pc.filter((s) => s.args?.action === 'open').map((s) => s.args?.app ?? s.args?.text ?? '').filter(Boolean))];
    if (opened.length) parts.push(`opened ${opened.slice(0, 2).join(' and ')}`);
    parts.push(`took ${pc.length} action${pc.length === 1 ? '' : 's'} on your ${PC}`);
  }
  const skills = ss.filter((s) => s.kind === 'skill');
  if (skills.length) parts.push(skills.length === 1 ? `loaded the skill ${skills[0].label ?? ''}` : `loaded ${skills.length} skills`);
  const devs = ss.filter((s) => s.kind === 'device');
  if (devs.length) parts.push(devs.length === 1 ? 'checked a remote agent' : `coordinated ${devs.length} remote agent steps`);
  const ask = ss.filter((s) => s.kind === 'ask');
  if (ask.length) parts.push('asked you a question');
  const t = parts.slice(0, 3).join(', ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

interface GroupLook {
  title: string;
  state: string;
  delta: string;
  main: string;
  needs: boolean;
  vid: string;
}

function groupLook(ss: Step[]): GroupLook {
  const busy = ss.some((s) => s.status === 'prep' || s.status === 'running' || s.status === 'pending');
  const needs = ss.some((s) => s.status === 'ask' || s.status === 'question');
  const bad = ss.some((s) => s.status === 'error' || s.status === 'denied');
  const last = ss[ss.length - 1];
  const kinds = ss.map((s) => s.kind ?? 'other');
  const main = ['video', 'pc', 'device', 'edit', 'exec', 'web', 'read', 'ask', 'skill'].find((k) => kinds.includes(k)) ?? 'other';
  const added = ss.reduce((n, s) => n + (s.kind === 'edit' ? s.added ?? 0 : 0), 0);
  const removed = ss.reduce((n, s) => n + (s.kind === 'edit' ? s.removed ?? 0 : 0), 0);
  const lastVid = [...ss].reverse().find((s) => s.kind === 'video' && s.status === 'done');
  return {
    title: busy ? `${titleOf(last).replace(/…(\s\d+ tokens)?$/, '')}…` : groupTitle(ss),
    state: busy ? 'running' : needs ? 'ask' : bad ? 'error' : 'done',
    delta: added + removed > 0 ? `${added}|${removed}` : '',
    main,
    needs,
    vid: lastVid?.path ?? '',
  };
}

const groupLooks = new WeakMap<HTMLElement, GroupLook>();

function stateEl(state: string): HTMLElement {
  return h('span', { class: `tool-state ${state}` }, state === 'running' ? h('span', { class: 'spinner-sm' }) : state === 'ask' ? icon('info', 14) : state === 'error' ? icon('alert', 14) : icon('check', 14));
}

function deltaEl(delta: string): HTMLElement | null {
  if (!delta) return null;
  const [a, r] = delta.split('|');
  return h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${a}`), h('span', { class: 'minus' }, `−${r}`));
}

export function patchToolGroup(box: HTMLElement, ss: Step[], on: ToolHandlers): boolean {
  const prev = groupLooks.get(box);
  if (!prev) return false;
  const look = groupLook(ss);
  if (look.main !== prev.main || look.vid !== prev.vid || look.needs !== prev.needs) return false;
  const head = box.querySelector<HTMLElement>(':scope > .tg-head');
  const body = box.querySelector<HTMLElement>(':scope > .tg-body');
  if (!head || !body) return false;
  const title = head.querySelector('.tool-title');
  if (title && title.textContent !== look.title) title.textContent = look.title;
  if (look.delta !== prev.delta) {
    head.querySelector('.tool-delta')?.remove();
    const d = deltaEl(look.delta);
    if (d) head.querySelector('.tg-count')?.before(d);
  }
  const count = head.querySelector('.tg-count');
  if (count) count.textContent = `${ss.length} steps`;
  if (look.state !== prev.state) head.querySelector('.tool-state')?.replaceWith(stateEl(look.state));
  const rows = Array.from(body.children) as HTMLElement[];
  ss.forEach((s, i) => {
    const cur = rows[i];
    if (cur && patchToolRow(cur, s)) return;
    const fresh = toolRow(s, on);
    if (cur) cur.replaceWith(fresh);
    else body.append(fresh);
  });
  for (const extra of rows.slice(ss.length)) extra.remove();
  groupLooks.set(box, look);
  return true;
}

export function toolGroup(ss: Step[], on: ToolHandlers, openSet: Set<string>): HTMLElement {
  const key = ss[0].call ?? String(ss[0].turn);
  const look = groupLook(ss);
  const head = h('button', { class: 'tool-head tg-head', type: 'button' },
    h('span', { class: 'tool-icon' }, kindIcon(look.main)),
    h('span', { class: 'tool-title' }, look.title),
    deltaEl(look.delta),
    h('span', { class: 'tg-count' }, `${ss.length} steps`),
    stateEl(look.state),
    h('span', { class: 'think-chev' }, icon('chevron', 13)),
  );
  const open = look.needs || openSet.has(key);
  const lastVid = [...ss].reverse().find((s) => s.kind === 'video' && s.status === 'done');
  const box = h('div', { class: `tool-group ${open ? 'open' : ''}` }, head, !open && lastVid ? videoCard(lastVid, on) : null, h('div', { class: 'tg-body' }, ...ss.map((s) => toolRow(s, on))));
  groupLooks.set(box, look);
  head.addEventListener('click', () => {
    const now = !box.classList.contains('open');
    box.classList.toggle('open', now);
    if (now) openSet.add(key);
    else openSet.delete(key);
  });
  return box;
}

export function delegateTaskId(s: Step): string | null {
  if (s.name !== 'delegate') return null;
  const fromTitle = /\b(t\d+)\b/i.exec(s.title ?? '')?.[1];
  if (fromTitle) return fromTitle;
  const fromDetail = /\btask\s+(t\d+)\b/i.exec(s.detail ?? '')?.[1];
  return fromDetail ?? null;
}

export function isSubAgentStep(s: Step): boolean {
  if (s.t !== 'tool' || s.name !== 'delegate') return false;
  const act = (s.args?.action ?? '').toLowerCase();
  if (act === 'start' || act === 'ask' || act === 'run') return true;
  if (act === 'wait' || act === 'collect' || act === 'status' || act === 'list') return false;
  return Boolean(delegateTaskId(s) || s.args?.prompt);
}

function shortRemoteModel(raw: string): string {
  const stem = raw
    .replace(/\.gguf$/i, '')
    .replace(/-\d{5}-of-\d{5}$/i, '');
  const quant = /[-_]((?:UD-)?(?:IQ|Q)\d(?:_[A-Za-z0-9]+)*|MXFP\d|FP16|BF16|F16)$/i.exec(stem);
  const name = (quant ? stem.slice(0, quant.index) : stem)
    .replace(/[_-]+/g, ' ')
    .replace(/\b(qwen)(\d)/gi, '$1 $2')
    .replace(/\b(deepseek)\s*v?(\d)/gi, 'DeepSeek V$2')
    .replace(/\b(mimo)\b/gi, 'MiMo')
    .replace(/\s+/g, ' ')
    .trim() || raw;
  return quant ? `${name} · ${quant[1].toUpperCase()}` : name;
}

const openSubCards = new Set<string>();
const openSubThink = new Set<string>();
const subCardCopy = new WeakMap<HTMLElement, string>();

function applySubAgentState(el: HTMLElement, s: Step, task: DelegateTaskView | null, onStop?: (id: string) => void): void {
  const tid = task?.id ?? delegateTaskId(s) ?? '';
  if (tid) el.dataset.taskId = tid;
  const status = task ? task.status : (s.status === 'prep' || s.status === 'running' || s.status === 'pending' ? 'running' : s.status === 'error' ? 'error' : 'done');
  const running = status === 'running';
  el.classList.remove('s-prep', 's-pending', 's-running', 's-done', 's-error');
  el.classList.add(`s-${status}`);

  const devName = task?.deviceName || s.args?.device || (/\bon\s+(.+)$/i.exec(s.title ?? '')?.[1] ?? 'Remote agent');
  const modelText = task?.model ? shortRemoteModel(task.model) : '';
  const nameEl = el.querySelector<HTMLElement>('.sa-name');
  const modelEl = el.querySelector<HTMLElement>('.sa-model');
  if (nameEl) nameEl.textContent = devName;
  if (modelEl) {
    modelEl.textContent = modelText;
    modelEl.classList.toggle('hidden', !modelText);
  }

  const phaseEl = el.querySelector<HTMLElement>('.sa-phase');
  if (phaseEl) {
    let phase = '';
    if (running) {
      if (task?.output) phase = 'Writing…';
      else if (task?.thinking) phase = 'Thinking…';
      else if (task?.prefillTotal) {
        const pct = Math.min(99, Math.round((100 * (task.prefillRead ?? 0)) / Math.max(1, task.prefillTotal)));
        phase = `Reading ${pct}%`;
      } else phase = 'Working…';
    } else if (status === 'error') {
      phase = task?.error === 'Stopped by user' ? 'Stopped' : 'Failed';
    }
    phaseEl.textContent = phase;
    phaseEl.classList.toggle('hidden', !phase);
  }

  const speedEl = el.querySelector<HTMLElement>('.sa-speed');
  if (speedEl) {
    const tokS = task?.tokS;
    speedEl.textContent = tokS && tokS > 0 ? `${fmt(tokS, 1)} tok/s` : '';
    speedEl.classList.toggle('hidden', !(tokS && tokS > 0));
  }

  const msEl = el.querySelector<HTMLElement>('.sa-time');
  if (msEl) {
    let secs = '';
    if (task) {
      const end = task.finishedAt ?? Date.now();
      secs = `${Math.max(0.1, (end - task.startedAt) / 1000).toFixed(1)}s`;
    } else if (s.ms !== undefined && s.ms > 0) {
      secs = `${(s.ms / 1000).toFixed(1)}s`;
    }
    msEl.textContent = secs;
    msEl.classList.toggle('hidden', !secs);
  }

  const stopBtn = el.querySelector<HTMLButtonElement>('.sa-stop');
  if (stopBtn) {
    stopBtn.classList.toggle('hidden', !running || !tid || !onStop);
    stopBtn.onclick = (e) => {
      e.stopPropagation();
      if (tid && onStop) onStop(tid);
    };
  }

  const stEl = el.querySelector<HTMLElement>('.tool-state');
  if (stEl) {
    const prev = stEl.dataset.st;
    if (prev !== status) {
      stEl.dataset.st = status;
      stEl.className = `tool-state ${status}`;
      stEl.replaceChildren(running ? h('span', { class: 'spinner-sm' }) : status === 'error' ? icon('alert', 14) : icon('check', 14));
    }
  }

  const promptEl = el.querySelector<HTMLElement>('.sa-prompt');
  const promptText = (task?.prompt || s.args?.prompt || '').trim();
  if (promptEl) {
    promptEl.textContent = promptText;
    promptEl.classList.toggle('hidden', !promptText);
  }

  const thinkDetails = el.querySelector<HTMLDetailsElement>('.sa-think');
  const thinkLabel = el.querySelector<HTMLElement>('.sa-think-label');
  const thinkBody = el.querySelector<HTMLElement>('.sa-think-body');
  const thinkingText = task?.thinking ?? '';
  if (thinkDetails && thinkBody) {
    const hasThink = thinkingText.length > 0;
    thinkDetails.classList.toggle('hidden', !hasThink);
    if (hasThink) {
      if (thinkLabel) thinkLabel.textContent = running && !task?.output ? 'Thinking…' : 'Thought process';
      const atBottom = thinkBody.scrollHeight - thinkBody.scrollTop - thinkBody.clientHeight < 36;
      if (thinkBody.textContent !== thinkingText) {
        thinkBody.textContent = thinkingText;
        if (atBottom) thinkBody.scrollTop = thinkBody.scrollHeight;
      }
      if (tid && openSubThink.has(tid)) thinkDetails.open = true;
    }
  }

  const outEl = el.querySelector<HTMLElement>('.sa-out');
  const prefillNote = task?.prefillTotal
    ? `Reading prompt (${task.prefillRead ?? 0} / ${task.prefillTotal} tokens)…`
    : 'Starting remote agent…';
  const outText = task
    ? (task.status === 'error'
      ? [task.error || 'Sub-agent failed.', task.output].filter(Boolean).join('\n\n')
      : task.output || (task.thinking ? '' : prefillNote))
    : (s.detail && !/^Started background task\b/i.test(s.detail) ? s.detail : (s.status === 'prep' ? 'Preparing subtask…' : 'Completed in an earlier session.'));
  if (outEl) {
    outEl.classList.toggle('hidden', !outText);
    outEl.classList.toggle('muted', running && !task?.output);
    outEl.classList.toggle('err', status === 'error');
    const atBottom = outEl.scrollHeight - outEl.scrollTop - outEl.clientHeight < 36;
    if (outEl.textContent !== outText) {
      outEl.textContent = outText;
      if (atBottom) outEl.scrollTop = outEl.scrollHeight;
    }
  }

  subCardCopy.set(el, task?.output || task?.thinking || outText || '');
}

const subCardStep = new WeakMap<HTMLElement, Step>();

export function subAgentCard(s: Step, task: DelegateTaskView | null, onStop?: (id: string) => void): HTMLElement {
  const tid = task?.id ?? delegateTaskId(s) ?? '';
  const openKey = tid || `${s.call ?? ''}:${s.turn}`;
  const isOpen = openSubCards.has(openKey);

  const head = h('div', { class: 'tool-head sa-head', role: 'button', tabindex: '0' },
    h('span', { class: 'tool-icon' }, icon('nodes', 15)),
    h('span', { class: 'tool-title sa-title' },
      h('span', { class: 'sa-name' }),
      h('span', { class: 'sa-model hidden' }),
    ),
    h('span', { class: 'sa-phase hidden' }),
    h('span', { class: 'sa-speed hidden' }),
    h('span', { class: 'tool-ms sa-time hidden' }),
    h('button', { class: 'btn btn-sm btn-ghost sa-stop hidden', type: 'button', title: 'Stop this remote sub-agent' }, 'Stop'),
    h('span', { class: 'tool-state' }),
    h('span', { class: 'think-chev' }, icon('chevron', 13)),
  );

  const thinkDetails = h('details', { class: 'think sa-think hidden' },
    h('summary', null, icon('brain', 14), h('span', { class: 'sa-think-label' }, 'Thinking…'), h('span', { class: 'think-chev' }, icon('chevron', 13))),
    h('div', { class: 'think-body sa-think-body' }),
  ) as HTMLDetailsElement;
  thinkDetails.addEventListener('toggle', () => {
    const id = el.dataset.taskId || openKey;
    if (thinkDetails.open) openSubThink.add(id);
    else openSubThink.delete(id);
  });

  let el: HTMLElement;
  const body = h('div', { class: 'tool-body sa-body' },
    h('div', { class: 'sa-prompt hidden' }),
    thinkDetails,
    h('div', { class: 'sa-out' }),
    h('div', { class: 'tool-foot' }, copyButton((): string => subCardCopy.get(el) ?? '')),
  );

  el = h('div', { class: `tool-row k-device subagent-card ${isOpen ? 'open' : ''}` }, head, body);
  if (tid) el.dataset.taskId = tid;
  subCardStep.set(el, s);

  head.addEventListener('click', () => {
    const now = el.classList.toggle('open');
    const id = el.dataset.taskId || openKey;
    if (now) openSubCards.add(id);
    else openSubCards.delete(id);
  });

  applySubAgentState(el, s, task, onStop);
  return el;
}

export function patchSubAgentCard(el: HTMLElement, s: Step, task: DelegateTaskView | null, onStop?: (id: string) => void): boolean {
  if (!el.classList.contains('subagent-card')) return false;
  subCardStep.set(el, s);
  applySubAgentState(el, s, task, onStop);
  return true;
}

export function patchSubAgentCards(container: HTMLElement, tasks: DelegateTaskView[], onStop?: (id: string) => void): void {
  if (!tasks.length) return;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  container.querySelectorAll<HTMLElement>('.subagent-card[data-task-id]').forEach((el) => {
    const tid = el.dataset.taskId;
    if (!tid) return;
    const t = byId.get(tid);
    const s = subCardStep.get(el);
    if (t && s) applySubAgentState(el, s, t, onStop);
  });
}

export interface EngineMsg {
  role: string;
  content: string;
  reasoning?: string;
  tool_calls?: { name: string; args: Record<string, string> }[];
  images?: string[];
}

export interface TurnNote {
  turn: number;
  said: string;
  note: string;
}

export function agentHistory(steps: Step[], finalText: string, notes: TurnNote[] = []): EngineMsg[] {
  const out: EngineMsg[] = [];
  const turns = Array.from(new Set([...steps, ...notes].map((s) => s.turn))).sort((a, b) => a - b);
  for (const t of turns) {
    const told = notes.find((n) => n.turn === t);
    if (told) {
      out.push({ role: 'assistant', content: told.said }, { role: 'user', content: told.note });
      continue;
    }
    const ss = steps.filter((s) => s.turn === t);
    const text = ss.filter((s) => s.t === 'text').map((s) => s.text ?? '').join('').trim();
    const calls = ss.filter((s) => s.t === 'tool' && s.status !== 'prep' && s.name);
    out.push({ role: 'assistant', content: text, tool_calls: calls.length ? calls.map((c) => ({ name: c.name!, args: c.args ?? {} })) : undefined });
    for (const c of calls) out.push({ role: 'tool', content: c.model ?? c.title ?? '' });
  }
  if (!out.length) out.push({ role: 'assistant', content: finalText });
  return out;
}
