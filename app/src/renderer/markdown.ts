import { h, icon } from './dom.js';
import { highlight } from './highlight.js';
import { bareCode, bareTable, proseBox, unbox } from './bare.js';

export function copyButton(getText: () => string, label = 'Copy'): HTMLButtonElement {
  const text = h('span', null, label);
  const btn = h('button', { class: 'copy-btn', type: 'button', title: 'Copy to clipboard' }, icon('copy', 14), text) as HTMLButtonElement;
  let timer: number | undefined;
  btn.addEventListener('click', async (e) => {
    e.stopPropagation();
    const ok = await window.lmx.copy(getText());
    text.textContent = ok ? 'Copied' : 'Copy failed';
    btn.classList.toggle('done', ok);
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      text.textContent = label;
      btn.classList.remove('done');
    }, 1600);
  });
  return btn;
}

const WEB = /^(?:https?:\/\/|www\.)[^\s<>"]+$/i;

function link(url: string, ...label: Node[]): HTMLElement {
  const to = /^www\./i.test(url) ? `https://${url}` : url;
  const el = h('a', { class: 'md-link', href: to, title: to }, ...(label.length ? label : [document.createTextNode(url)]));
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    void window.lmx.openLink(to);
  });
  return el;
}

function trimUrl(raw: string): string {
  let u = raw.replace(/[.,;:!?…]+$/, '');
  while (/[)\]]$/.test(u)) {
    const [open, shut] = u.endsWith(')') ? ['(', ')'] : ['[', ']'];
    if (u.split(open).length >= u.split(shut).length) break;
    u = u.slice(0, -1).replace(/[.,;:!?…]+$/, '');
  }
  return u;
}

export function linkify(text: string): Node[] {
  const out: Node[] = [];
  let last = 0;
  for (const m of text.matchAll(/(?<![\w/@.])(?:https?:\/\/|www\.)[^\s<>"']+/gi)) {
    const url = trimUrl(m[0]);
    if (!/[^/]\.?[^/.]/.test(url.replace(/^https?:\/\//i, ''))) continue;
    const i = m.index ?? 0;
    if (i > last) out.push(document.createTextNode(text.slice(last, i)));
    out.push(link(url));
    last = i + url.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

function inline(text: string): Node[] {
  const out: Node[] = [];
  const re = /(<https?:\/\/[^>\s]+>|(?<![\w/@.])(?:https?:\/\/|www\.)[^\s<>"'`|*]+|\*\*[^*]+\*\*|(?<![\w_])__(?![a-z0-9]+__)[^_\n]+__(?![\w_])|<br\s*\/?>|<(?:b|strong|i|em|u|code|kbd|del|s|mark|sub|sup)>[^<]*<\/(?:b|strong|i|em|u|code|kbd|del|s|mark|sub|sup)>|`[^`]+`|\[[^\]]+\]\((?:[^()\s]|\([^()\s]*\))+(?:\s+"[^"]*")?\)|\*[^*\s][^*]*\*|~~[^~]+~~)/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    if (i > last) out.push(document.createTextNode(text.slice(last, i)));
    const tok = m[0];
    if (/^(?:https?:|www\.)/i.test(tok)) {
      out.push(...linkify(tok));
      last = i + tok.length;
      continue;
    }
    if (/^<https?:/i.test(tok)) out.push(link(tok.slice(1, -1)));
    else if (/^<br/i.test(tok)) out.push(h('br', null));
    else if (tok.startsWith('<')) {
      const [, tag, body] = /^<(\w+)>([^<]*)</.exec(tok) ?? [];
      const as = ({ b: 'strong', strong: 'strong', i: 'em', em: 'em', code: 'code', kbd: 'code', del: 'del', s: 'del', u: 'u', mark: 'mark', sub: 'sub', sup: 'sup' } as const)[tag as 'b'] ?? 'span';
      out.push(h(as, null, ...(as === 'code' as string ? [body] : inline(body ?? ''))));
    } else if (tok.startsWith('__')) out.push(h('strong', null, ...inline(tok.slice(2, -2))));
    else if (tok.startsWith('**')) out.push(h('strong', null, ...inline(tok.slice(2, -2))));
    else if (tok.startsWith('`')) {
      const body = tok.slice(1, -1);
      out.push(WEB.test(body) ? link(body, h('code', null, body)) : h('code', null, body));
    }
    else if (tok.startsWith('~~')) out.push(h('del', null, tok.slice(2, -2)));
    else if (tok.startsWith('[')) {
      const lm = /^\[([^\]]+)\]\((\S+?)(?:\s+"[^"]*")?\)$/.exec(tok);
      if (lm && WEB.test(lm[2])) out.push(link(lm[2], ...(WEB.test(lm[1]) ? [document.createTextNode(lm[1])] : inline(lm[1]))));
      else out.push(...(lm ? inline(lm[1]) : [document.createTextNode(tok)]));
    } else out.push(h('em', null, tok.slice(1, -1)));
    last = i + tok.length;
  }
  if (last < text.length) out.push(document.createTextNode(text.slice(last)));
  return out;
}

const ITEM = /^\s*([-*+•◦‣▪●–]|\d+[.)])\s+/;
const SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

function cells(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const out: string[] = [];
  let cur = '';
  let code = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '`') code = !code;
    if (c === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
      continue;
    }
    if (c === '|' && !code) {
      out.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  out.push(cur.trim());
  return out;
}

function table(header: string, sep: string, rows: string[]): HTMLElement {
  return grid(cells(header), cells(sep), rows.map(cells));
}

function grid(heads: string[], sep: string[], rows: string[][]): HTMLElement {
  const aligns = sep.map((a) => (a.startsWith(':') && a.endsWith(':') ? 'center' : a.endsWith(':') ? 'right' : 'left'));
  const cell = (tag: 'th' | 'td', text: string, k: number) => h(tag, { style: { textAlign: aligns[k] ?? 'left' } }, ...inline(text));
  const body = rows.map((cs) => {
    return h('tr', null, ...heads.map((_, k) => cell('td', cs[k] ?? '', k)));
  });
  return h('div', { class: 'md-table' }, h('table', null, h('thead', null, h('tr', null, ...heads.map((t, k) => cell('th', t, k)))), h('tbody', null, ...body)));
}

export function openFence(line: string): { lang: string; rest: number } {
  const head = /^\s*```[ \t]*([\w+#.-]*)[ \t]*/.exec(line);
  if (!head) return { lang: '', rest: line.length };
  const glued = head[0].length < line.length && /^[<{(\[/*'"@!:;=]/.test(line.slice(head[0].length));
  return glued ? { lang: head[1], rest: head[0].length } : { lang: line.trim().slice(3).trim(), rest: line.length };
}

let openPage: ((html: string) => void) | null = null;
export const onPage = (fn: (html: string) => void): void => { openPage = fn; };

function pageButton(getText: () => string): HTMLElement {
  return h('button', { class: 'copy-btn', type: 'button', 'data-tip': 'Open in the browser', onclick: (e: Event) => { e.stopPropagation(); openPage?.(getText()); } }, icon('globe', 14), h('span', null, 'Preview'));
}

export function codeShell(lang: string, getText: () => string): { block: HTMLElement; code: HTMLElement } {
  const code = h('code', null);
  const block = h('div', { class: 'code-block' },
    h('div', { class: 'code-head' }, h('span', { class: 'code-lang' }, lang || 'text'), h('span', { class: 'code-acts' }, /^x?html?$/i.test(lang) ? pageButton(getText) : null, copyButton(getText))),
    h('pre', { class: 'code', 'data-lang': lang || null }, code),
  );
  return { block, code };
}

export function renderMarkdown(src: string, top = true): DocumentFragment {
  const frag = document.createDocumentFragment();
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  let para: string[] = [];
  const flush = () => {
    if (para.length) {
      frag.appendChild(h('p', null, ...inline(para.join(' '))));
      para = [];
    }
  };
  while (i < lines.length) {
    const line = lines[i];
    const fence = /^(\s*)(?:```|~~~)/.exec(line);
    if (fence) {
      flush();
      const mark = line.trimStart()[0];
      const { lang, rest } = openFence(line.replace(/^(\s*)~~~/, '$1```'));
      const body: string[] = rest < line.length ? [line.slice(rest)] : [];
      const pad = fence[1].length;
      i++;
      const close = mark === '~' ? /^\s*~~~/ : /^\s*```/;
      while (i < lines.length && !close.test(lines[i])) {
        const b = lines[i++];
        const lead = /^\s*/.exec(b)?.[0].length ?? 0;
        body.push(b.slice(Math.min(pad, lead)));
      }
      i++;
      const open = proseBox(lang, top && !frag.childNodes.length) ? unbox(body, lang) : null;
      if (open !== null) {
        frag.appendChild(renderMarkdown(open));
        continue;
      }
      const code = body.join('\n');
      const shell = codeShell(lang, () => code);
      shell.code.append(highlight(code, lang));
      frag.appendChild(shell.block);
      continue;
    }
    const bare = bareCode(lines, i, true);
    if (bare) {
      flush();
      const code = lines.slice(i, bare.end).join('\n').trimEnd();
      const shell = codeShell(bare.lang, () => code);
      shell.code.append(highlight(code, bare.lang));
      frag.appendChild(shell.block);
      i = bare.end;
      if (/^\s*(```|~~~)\s*$/.test(lines[i] ?? '')) i++;
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      flush();
      const header = line;
      const sep = lines[i + 1];
      i += 2;
      const rows: string[] = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) rows.push(lines[i++]);
      frag.appendChild(table(header, sep, rows));
      continue;
    }
    const loose = bareTable(lines, i);
    if (loose) {
      flush();
      frag.appendChild(grid(loose.rows[0], [], loose.rows.slice(1)));
      i = loose.end;
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flush();
      const level = heading[1].length;
      frag.appendChild(h(level === 1 ? 'h3' : level === 2 ? 'h4' : 'h5', null, ...inline(heading[2].replace(/\s+#+\s*$/, ''))));
      i++;
      continue;
    }
    if (para.length === 1 && /^(=+|-{3,})\s*$/.test(line)) {
      const text = para[0];
      para = [];
      frag.appendChild(h(line.startsWith('=') ? 'h3' : 'h4', null, ...inline(text)));
      i++;
      continue;
    }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
      flush();
      frag.appendChild(h('hr', null));
      i++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      flush();
      const quote: string[] = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) quote.push(lines[i++].replace(/^\s*>\s?/, ''));
      const bq = h('blockquote', null);
      bq.appendChild(renderMarkdown(quote.join('\n')));
      frag.appendChild(bq);
      continue;
    }
    if (ITEM.test(line)) {
      flush();
      const ordered = /^\s*\d+[.)]/.test(line);
      const list = h(ordered ? 'ol' : 'ul', null);
      const startOf = (l: string) => Number(/^\s*(\d+)[.)]/.exec(l)?.[1] ?? '1');
      if (ordered && startOf(line) !== 1) list.setAttribute('start', String(startOf(line)));
      const isItem = (l: string) => ITEM.test(l);
      const sameKind = (l: string) => /^\s{2,}/.test(l) || ordered === /^\s*\d+[.)]/.test(l);
      let gap = false;
      while (i < lines.length) {
        const l = lines[i];
        if (l.trim() === '') {
          let j = i;
          while (j < lines.length && lines[j].trim() === '') j++;
          if (j < lines.length && list.lastElementChild && ((isItem(lines[j]) && sameKind(lines[j])) || /^\s{2,}\S/.test(lines[j]))) {
            i = j;
            gap = true;
            continue;
          }
          break;
        }
        if (/^\s*```/.test(l)) break;
        if (isItem(l)) {
          const nested = /^\s{2,}/.test(l) && list.lastElementChild;
          if (!nested && !sameKind(l)) break;
          const item = h('li', null, ...inline(l.replace(ITEM, '')));
          if (nested) {
            const parent = list.lastElementChild as HTMLElement;
            let sub = parent.querySelector(':scope > ul, :scope > ol');
            if (!sub) {
              sub = h(/^\s*\d+[.)]/.test(l) ? 'ol' : 'ul', null);
              if (/^\s*\d+[.)]/.test(l) && startOf(l) !== 1) sub.setAttribute('start', String(startOf(l)));
              parent.appendChild(sub);
            }
            sub.appendChild(item);
          } else list.appendChild(item);
        } else if (/^\s{2,}\S/.test(l) && list.lastElementChild) {
          const last = list.lastElementChild as HTMLElement;
          if (gap) last.append(h('br', null), ...inline(l.trim()));
          else last.append(' ', ...inline(l.trim()));
        } else break;
        gap = false;
        i++;
      }
      frag.appendChild(list);
      continue;
    }
    if (line.trim() === '') flush();
    else para.push(line);
    i++;
  }
  flush();
  return frag;
}
