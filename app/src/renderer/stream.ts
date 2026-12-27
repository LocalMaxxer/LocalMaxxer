import { h } from './dom.js';
import { highlight } from './highlight.js';
import { bareCode, mayOpen, proseBox } from './bare.js';
import { codeShell, openFence, renderMarkdown } from './markdown.js';

interface Code {
  lang: string;
  bare: boolean;
  from: number;
  start: number;
  at: number;
  done: HTMLElement;
  tail: HTMLElement;
}

interface State {
  src: string;
  at: number;
  kept: number;
  code: Code | null;
}

const FENCE = /^ *```/;
const LEAST = 24;
const MOST = 90;
const SMALL = 6000;
const states = new WeakMap<HTMLElement, State>();

function lineEnd(src: string, i: number): number {
  const j = src.indexOf('\n', i);
  return j < 0 ? src.length : j;
}

function trim(el: HTMLElement, kept: number): void {
  while (el.childNodes.length > kept) el.lastChild!.remove();
}

function keep(el: HTMLElement, s: State, to: number): void {
  trim(el, s.kept);
  el.append(renderMarkdown(s.src.slice(s.at, to), !s.src.slice(0, s.at).trim()));
  s.kept = el.childNodes.length;
  s.at = to;
}

function settle(el: HTMLElement, s: State): boolean {
  const src = s.src;
  let i = s.at;
  let gap = false;
  let last = -1;
  while (i < src.length) {
    const j = lineEnd(src, i);
    const line = src.slice(i, j);
    const bare = j < src.length && !FENCE.test(line) && mayOpen(line) ? bareCode(src.slice(i).split('\n'), 0, false) : null;
    if (bare && !bare.sure) break;
    if (bare?.done) {
      for (let n = 0; n < bare.end; n++) i = lineEnd(src, i) + 1;
      keep(el, s, i);
      last = -1;
      gap = false;
      continue;
    }
    if ((bare || FENCE.test(line)) && j < src.length) {
      if (!bare && !line.startsWith('```')) return false;
      if (!bare && proseBox(openFence(line).lang, !src.slice(0, i).trim())) {
        const shut = /\n\s*```[ \t]*\n/.exec(src.slice(j));
        if (shut) {
          i = j + shut.index + shut[0].length;
          keep(el, s, i);
          last = -1;
          gap = false;
          continue;
        }
        if (src.length - i < SMALL || /^#{1,4} \S/m.test(src.slice(j, j + 400))) {
          keep(el, s, i);
          return false;
        }
      }
      keep(el, s, i);
      const { lang, rest } = bare ? { lang: bare.lang, rest: 0 } : openFence(line);
      const start = rest < line.length ? i + rest : j + 1;
      const shell = codeShell(lang, () => s.src.slice(start));
      const done = h('span', null);
      const tail = h('span', null);
      shell.code.append(done, tail);
      el.append(shell.block);
      s.code = { lang, bare: !!bare, from: i, start, at: start, done, tail };
      return true;
    }
    if (line.trim() === '') gap = true;
    else {
      if (gap && /^[^\s|>*+\-\d`]/.test(line)) last = i;
      gap = false;
    }
    i = j + 1;
  }
  if (last > s.at) keep(el, s, last);
  return false;
}

function modeOf(code: string, lang: string): string {
  if (!/^(html?|xml|vue|svelte)?$/i.test(lang)) return lang;
  const style = code.lastIndexOf('<style');
  if (style > code.lastIndexOf('</style')) return 'css';
  const script = code.lastIndexOf('<script');
  if (script > code.lastIndexOf('</script')) return 'js';
  return lang || (/^\s*</.test(code) ? 'html' : lang);
}

function modeAt(src: string, c: Code, start: number): string {
  const mode = modeOf(src.slice(start, c.at), c.lang);
  if (mode === c.lang || (mode !== 'css' && mode !== 'js')) return mode;
  return src.slice(c.at, lineEnd(src, c.at)).includes(mode === 'css' ? '</style' : '</script') ? 'html' : mode;
}

function whole(part: string, mode: string): boolean {
  const last = part.slice(part.lastIndexOf('\n') + 1).trim();
  if (mode === 'html' || mode === 'xml') return last.endsWith('>') && part.lastIndexOf('<!--') <= part.lastIndexOf('-->');
  if (mode === 'css') return last.endsWith('}') && part.split('{').length === part.split('}').length;
  return last === '' || /^[\])}]+[;,]?$/.test(last);
}

function chunk(src: string, c: Code, start: number): number {
  const mode = modeAt(src, c, start);
  const closes = mode === 'css' && mode !== c.lang ? '</style' : mode === 'js' && mode !== c.lang ? '</script' : '';
  const opens = mode !== 'css' && mode !== 'js' ? /<(style|script)\b/i : null;
  let i = c.at;
  let lines = 0;
  let best = -1;
  while (true) {
    const j = src.indexOf('\n', i);
    if (j < 0) return -1;
    const line = src.slice(i, j);
    if (closes && line.includes(closes)) return i;
    lines++;
    if (opens?.test(line)) return j + 1;
    if (whole(src.slice(c.at, j), mode)) best = j + 1;
    if (lines >= LEAST && best > 0) return best;
    if (lines >= MOST) return j + 1;
    i = j + 1;
  }
}

function writeCode(el: HTMLElement, s: State): boolean {
  const c = s.code!;
  const start = c.start;
  if (c.bare) {
    const part = s.src.slice(c.from);
    const b = bareCode(part.split('\n'), 0, false);
    if (!b || b.done) {
      let to = c.from;
      for (let n = 0; n < (b?.end ?? 0); n++) to = lineEnd(s.src, to) + 1;
      s.code = null;
      keep(el, s, to);
      return true;
    }
  }
  let i = Math.max(lineEnd(s.src, c.from) + 1, s.src.lastIndexOf('\n', c.at) + 1);
  while (!c.bare && i < s.src.length) {
    const j = lineEnd(s.src, i);
    if (/^\s*```\s*$/.test(s.src.slice(i, j)) && j < s.src.length) {
      s.code = null;
      keep(el, s, j + 1);
      return true;
    }
    i = j + 1;
  }
  for (let to = chunk(s.src, c, start); to > c.at; to = chunk(s.src, c, start)) {
    const part = h('span', null);
    part.append(highlight(s.src.slice(c.at, to), modeAt(s.src, c, start)));
    c.done.append(part);
    c.at = to;
  }
  c.tail.replaceChildren(highlight(s.src.slice(c.at), modeAt(s.src, c, start)));
  return false;
}

export function endStream(el: HTMLElement): void {
  states.delete(el);
}

export function streamMarkdown(el: HTMLElement, src: string): void {
  let s = states.get(el);
  if (!s || src.length < s.src.length || !src.startsWith(s.src) || el.childNodes.length < s.kept) {
    s = { src: '', at: 0, kept: 0, code: null };
    states.set(el, s);
    el.replaceChildren();
  }
  if (src === s.src) return;
  s.src = src;
  while (s.code ? writeCode(el, s) : settle(el, s));
  if (s.code) return;
  trim(el, s.kept);
  el.append(renderMarkdown(src.slice(s.at), !src.slice(0, s.at).trim()));
}
