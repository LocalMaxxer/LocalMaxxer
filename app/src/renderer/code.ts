import { h } from './dom.js';
import { Line, langOf, lineTokens, sniff } from './highlight.js';
import { clean, output, shows } from './shell.js';

export interface CodeLine {
  mark: '' | 'add' | 'del' | 'cmd';
  sign: string;
  tokens: Line;
}

const SHELL = window.lmx.platform === 'win32' ? 'ps1' : 'bash';
const shown = new WeakMap<HTMLElement, string[]>();

export function plainLines(text: string, lang = ''): CodeLine[] {
  return lineTokens(text, lang).map((tokens) => ({ mark: '', sign: '', tokens }));
}

export function diffLines(text: string, lang = ''): CodeLine[] {
  const rows = text.split('\n').map((l) => (/^[+\- ]/.test(l) ? { sign: l[0], body: l.slice(1) } : { sign: '', body: l }));
  const tokens = lineTokens(rows.map((r) => r.body).join('\n'), lang);
  return rows.map((r, i) => ({ mark: r.sign === '+' ? 'add' : r.sign === '-' ? 'del' : '', sign: r.sign, tokens: tokens[i] ?? [] }));
}

export const commandLines = (text: string): CodeLine[] => plainLines(text, SHELL);

export function outputLines(text: string, command = ''): CodeLine[] {
  const file = langOf(shows(command) ?? '');
  const bare = text.trim();
  const json = !file && /^[[{]/.test(bare) && /[\]}]$/.test(bare) && /["\]}\d]/.test(bare);
  if (file || json) return plainLines(clean(text), file || 'json');
  if (/^(?:diff --git |--- .+\n\+\+\+ |@@ -)/m.test(text)) {
    return clean(text).split('\n').map((l) => {
      if (/^(?:\+\+\+ |--- |diff |index )/.test(l)) return { mark: '', sign: '', tokens: [[l, 'com']] };
      if (l.startsWith('@@')) return { mark: '', sign: '', tokens: [[l, 'lit']] };
      return /^[+-]/.test(l) ? { mark: l[0] === '+' ? 'add' : 'del', sign: l[0], tokens: l.length > 1 ? [[l.slice(1), null]] : [] } : { mark: '', sign: '', tokens: l ? [[l, null]] : [] };
    });
  }
  return output(text).map((tokens) => ({ mark: '', sign: '', tokens }));
}

function shellLines(text: string, command = ''): CodeLine[] {
  if (!text.startsWith('$ ')) return outputLines(text);
  const cmd = command && text.startsWith(command, 2) ? command : text.slice(2).split('\n')[0];
  const out = commandLines(cmd).map((l, i): CodeLine => ({ mark: 'cmd', sign: i ? '  ' : '$ ', tokens: l.tokens }));
  let body = text.slice(2 + cmd.length).replace(/^\n/, '');
  const end = /(?:^|\n)(\[exit code (-?\d+)[^\]\n]*\](?:\n\[stopped[^\n]*)?|\[(?:stopped|exited|running|finished)[^\n]*)$/.exec(body);
  if (end) body = body.slice(0, end.index);
  if (body) out.push(...outputLines(body, cmd));
  if (end) out.push(...end[1].split('\n').map((l, i): CodeLine => ({ mark: '', sign: '', tokens: [[l, i || (end[2] !== undefined && end[2] !== '0') ? 'tag' : 'com']] })));
  return out;
}

export function stepLines(s: { kind?: string; name?: string; path?: string; status?: string; command?: string }, text: string, diff: boolean): CodeLine[] {
  if (s.kind === 'exec' && s.status !== 'denied') return s.status === 'ask' ? commandLines(text) : shellLines(text, s.command);
  if (s.status === 'error' || s.status === 'denied') return plainLines(text);
  const lang = langOf(s.path);
  if (diff) return diffLines(text, lang);
  if (s.kind === 'read' && (s.name === 'read' || s.name === 'read_file')) return plainLines(text, lang);
  return plainLines(text);
}

function lineEl(l: CodeLine): HTMLElement {
  const el = h('span', { class: `ln ${l.mark}` });
  if (l.sign) el.append(h('span', { class: 'ln-sign' }, l.sign));
  for (const [t, cls] of l.tokens) el.append(cls ? h('span', { class: `tok-${cls}` }, t) : t);
  return el;
}

export function paint(box: HTMLElement, lines: CodeLine[]): void {
  const keys = lines.map((l) => `${l.mark}\u0001${l.sign}\u0001${l.tokens.map(([t, c]) => `${c ?? ''}\u0002${t}`).join('\u0003')}`);
  const old = shown.get(box) ?? [];
  let same = 0;
  while (same < old.length && same < keys.length && old[same] === keys[same]) same++;
  while (box.childNodes.length > same) box.lastChild!.remove();
  const frag = document.createDocumentFragment();
  for (let i = same; i < lines.length; i++) frag.append(lineEl(lines[i]));
  box.append(frag);
  shown.set(box, keys);
}

export function codePre(lines: CodeLine[], cls: string, attrs: Record<string, string> = {}): HTMLElement {
  const box = h('span', { class: 'code-lines' });
  paint(box, lines);
  return h('pre', { class: cls, ...attrs }, box);
}

export function repaint(pre: HTMLElement, lines: CodeLine[]): void {
  const box = pre.querySelector<HTMLElement>(':scope > .code-lines');
  if (!box) return;
  const stick = pre.scrollHeight - pre.scrollTop - pre.clientHeight < 40;
  paint(box, lines);
  if (stick) pre.scrollTop = pre.scrollHeight;
}

const ENDS = ['\n</parameter>', '\n</｜DSML｜parameter>', '\n</｜DSML｜ parameter>', '</parameter>', '</｜DSML｜parameter>', '</｜DSML｜ parameter>'];

function openEnd(s: string): string {
  let cut = 0;
  for (const e of ENDS) for (let n = Math.min(e.length, s.length); n > cut; n--) if (s.endsWith(e.slice(0, n))) cut = n;
  return cut ? s.slice(0, -cut) : s;
}

function pythonArgs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const key = /[(,]\s*(\w+)\s*=\s*/y;
  const quote = /"""|'''|"|'/y;
  let i = raw.indexOf('(');
  while (i >= 0 && i < raw.length) {
    key.lastIndex = i;
    const k = key.exec(raw);
    if (!k) break;
    i = key.lastIndex;
    quote.lastIndex = i;
    const q = quote.exec(raw)?.[0];
    if (!q) {
      const v = /^[^,)]*/.exec(raw.slice(i))![0];
      out[k[1]] = v.trim();
      i += v.length;
      continue;
    }
    i += q.length;
    const parts: string[] = [];
    while (i < raw.length && !raw.startsWith(q, i)) {
      if (raw[i] === '\\') {
        const c = raw[i + 1] ?? '';
        parts.push(c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '' : c);
        i += 2;
        continue;
      }
      let e = i + 1;
      while (e < raw.length && raw[e] !== '\\' && raw[e] !== q[0]) e++;
      parts.push(raw.slice(i, e));
      i = e;
    }
    out[k[1]] = parts.join('');
    i += q.length;
    while (raw[i] === ' ' || raw[i] === '\n') i++;
  }
  return out;
}

const SLIPS: Record<string, string> = { n: '\n', t: '\t', r: '', b: '', f: '' };
const HEAD = /\{\s*(?:"(?:name|type|id|tool_name)"\s*:\s*"[^"]*"\s*,\s*|"function"\s*:\s*\{\s*)*"(?:arguments|parameters|args)"\s*:\s*(?=\{)/;
const WIDE = '<|"|>';

function objectArgs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const head = HEAD.exec(raw.slice(0, 400));
  let i = head ? head.index + head[0].length : raw.indexOf('{');
  const gap = () => {
    while (i < raw.length && /[\s,]/.test(raw[i])) i++;
  };
  const text = (): string => {
    if (raw.startsWith(WIDE, i)) {
      i += WIDE.length;
      const end = raw.indexOf(WIDE, i);
      const s = raw.slice(i, end < 0 ? raw.length : end);
      i = end < 0 ? raw.length : end + WIDE.length;
      return s;
    }
    i += 1;
    const parts: string[] = [];
    while (i < raw.length && raw[i] !== '"') {
      if (raw[i] === '\\') {
        const c = raw[i + 1];
        if (c === undefined || (c === 'u' && i + 6 > raw.length)) {
          i = raw.length;
          break;
        }
        parts.push(c === 'u' ? String.fromCharCode(parseInt(raw.slice(i + 2, i + 6), 16) || 32) : SLIPS[c] ?? c);
        i += c === 'u' ? 6 : 2;
        continue;
      }
      let e = i + 1;
      while (e < raw.length && raw[e] !== '\\' && raw[e] !== '"') e++;
      parts.push(raw.slice(i, e));
      i = e;
    }
    i += 1;
    return parts.join('');
  };
  const quoted = () => raw[i] === '"' || raw.startsWith(WIDE, i);
  i += 1;
  while (i < raw.length) {
    gap();
    if (i >= raw.length || raw[i] === '}') break;
    let key: string;
    if (quoted()) key = text();
    else {
      const end = raw.indexOf(':', i);
      if (end < 0) break;
      key = raw.slice(i, end).trim();
      i = end;
    }
    gap();
    if (raw[i] !== ':') break;
    i += 1;
    gap();
    if (quoted()) {
      out[key] = text();
      continue;
    }
    let deep = 0;
    const from = i;
    while (i < raw.length) {
      if (raw[i] === '"') {
        text();
        continue;
      }
      if (raw[i] === '{' || raw[i] === '[') deep += 1;
      else if (raw[i] === '}' || raw[i] === ']') {
        if (!deep) break;
        deep -= 1;
      } else if (raw[i] === ',' && !deep) break;
      i += 1;
    }
    out[key] = raw.slice(from, i).trim();
  }
  return out;
}

export function liveArgs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  const tag = /<(?:｜DSML｜ ?)?parameter(?:=([^>]*)| name="([^"]*)"[^>]*)>\n?/g;
  let any = false;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(raw))) {
    any = true;
    const from = tag.lastIndex;
    const rest = raw.slice(from);
    const end = rest.search(/\n?<\/(?:｜DSML｜ ?)?parameter>/);
    out[(m[1] ?? m[2] ?? '').trim()] = end < 0 ? openEnd(rest) : rest.slice(0, end);
    tag.lastIndex = end < 0 ? raw.length : from + end;
  }
  const pair = /<arg_key>([^<]*)<\/arg_key>\s*<arg_value>/g;
  while (!any && (m = pair.exec(raw))) {
    const rest = raw.slice(pair.lastIndex);
    const end = rest.indexOf('</arg_value>');
    out[m[1].trim()] = end < 0 ? rest.replace(/<\/?[a-z_]*$/, '') : rest.slice(0, end);
    if (end < 0) return out;
    pair.lastIndex += end;
  }
  if (any || Object.keys(out).length || /<(?:function|｜DSML｜)/.test(raw)) return out;
  const first = raw.search(/[({]/);
  return first >= 0 && raw[first] === '{' ? objectArgs(raw) : pythonArgs(raw);
}

export function liveCode(raw: string): { text: string; lines: CodeLine[] } {
  const a = liveArgs(raw);
  const lang = langOf(a.path) || sniff(a.content ?? a.new ?? a.old ?? '');
  if (a.content !== undefined) return { text: a.content, lines: plainLines(a.content, lang) };
  if (a.old !== undefined || a.new !== undefined) {
    const mark = (s: string | undefined, c: string) => (s ? s.split('\n').map((l) => c + l) : []);
    const text = [...mark(a.old, '-'), ...mark(a.new, '+')].join('\n');
    return { text, lines: diffLines(text, lang) };
  }
  if (a.command !== undefined) return { text: a.command, lines: commandLines(a.command) };
  const text = Object.entries(a).map(([k, v]) => `${k}: ${v}`).join('\n');
  return { text, lines: plainLines(text) };
}
