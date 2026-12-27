export type Tokens = [string, string | null][];

type Put = (text: string, cls: string | null) => void;

const POSIX_KW = new Set('if then else elif fi for while until do done case esac in select function time coproc'.split(' '));
const POSIX_LEAD = new Set('if then else elif while until do time'.split(' '));
const POSIX_WRAP = new Set('sudo doas env nohup nice exec command builtin xargs watch caffeinate stdbuf'.split(' '));
const PS_KW = new Set('begin break catch class continue data do else elseif end enum exit filter finally for foreach function if in param process return switch throw trap try until using while'.split(' '));
const PS_LEAD = new Set('do else try finally begin process end return throw'.split(' '));
const PS_OPS = /^-(?:[ci]?(?:eq|ne|gt|ge|lt|le|like|notlike|match|notmatch|contains|notcontains|in|notin|replace|split)|join|and|or|not|xor|is|isnot|as|band|bor|bxor|bnot|shl|shr|f)$/i;
const PATHY = /^(?:~(?:[\\/]|$)|\.{1,2}(?:[\\/]|$)|[A-Za-z]:[\\/]|\\\\|\/[\w.~@+-]|[\w.@+*-]+[\\/][\w.@+*\\/-]|[a-z][a-z0-9+.-]*:\/\/)/i;
const NUM = /^\d[\d_]*(?:\.\d+)?(?:[kmgtp]i?b?|ms|s|m|h|d|%)?$/i;

const word = (t: string): string | null => (NUM.test(t) ? 'num' : /^\$?(?:true|false|null)$/i.test(t) ? 'lit' : PATHY.test(t) ? 'prop' : null);

function quoted(text: string, vars: RegExp, put: Put): void {
  let last = 0;
  for (const m of text.matchAll(vars)) {
    const i = m.index ?? 0;
    if (i > last) put(text.slice(last, i), 'str');
    put(m[0], 'var');
    last = i + m[0].length;
  }
  if (last < text.length) put(text.slice(last), 'str');
}

const POSIX_VAR = /\$\{[^}\n]*\}|\$[A-Za-z_]\w*|\$[0-9@#?*$!-]/g;
const POSIX = /(?<nl>\r?\n)|(?<ws>[ \t]+|\\\r?\n)|(?<com>#[^\n]*)|(?<here><<-?[ \t]*(?:"[\w.-]+"|'[\w.-]+'|\\?[\w.-]+))|(?<dq>\$?"(?:\\[\s\S]|[^"\\])*"?)|(?<sq>\$?'[^']*'?)|(?<var>\$\{[^}\n]*\}|\$[A-Za-z_]\w*|\$[0-9@#?*$!-])|(?<sub>\$\(\(?|`)|(?<braces>\{\})|(?<redir>&>>?|\d*[<>]&\d?-?|\d*<<<|\d*>>?\|?|\d*<)|(?<op>\|\|?&?|&&?|;;?&?)|(?<open>[({])|(?<close>[)}\]]+)|(?<set>[A-Za-z_]\w*(?:\[[^\]\n]*\])?\+?=)|(?<flag>--?[A-Za-z?][\w-]*=?)|(?<word>(?:\\[\s\S]|[^\s"'$`|&;<>(){}\\])+)|(?<any>[\s\S])/gy;

export function posix(code: string, put: Put): void {
  POSIX.lastIndex = 0;
  let head = true;
  let wrap = false;
  let gap = true;
  let deep = 0;
  const ends: { word: string; tabs: boolean }[] = [];
  for (let m = POSIX.exec(code); m; m = POSIX.exec(code)) {
    const g = m.groups!;
    const t = m[0];
    const fresh = gap;
    gap = false;
    if (g.nl !== undefined) {
      put(t, null);
      head = gap = true;
      wrap = false;
      while (ends.length) {
        const e = ends.shift()!;
        const rest = code.slice(POSIX.lastIndex);
        const stop = new RegExp(`^${e.tabs ? '\\t*' : ''}${e.word.replace(/[.]/g, '\\.')}[ \\t]*$`, 'm').exec(rest);
        const body = stop ? rest.slice(0, stop.index) : rest;
        if (body) put(body, 'str');
        if (stop) put(stop[0], 'kw');
        POSIX.lastIndex += body.length + (stop ? stop[0].length : 0);
      }
    } else if (g.ws !== undefined) {
      put(t, null);
      gap = true;
    } else if (g.com !== undefined) {
      if (fresh) put(t, 'com');
      else {
        put('#', null);
        POSIX.lastIndex = m.index + 1;
      }
    } else if (g.here) {
      ends.push({ word: t.replace(/^<<-?[ \t]*/, '').replace(/["'\\]/g, ''), tabs: t[2] === '-' });
      put(t, 'kw');
    } else if (g.dq) {
      quoted(t, POSIX_VAR, put);
      if (fresh) head = false;
    } else if (g.sq) {
      put(t, 'str');
      if (fresh) head = false;
    } else if (g.var) {
      put(t, 'var');
      head = false;
    } else if (g.sub) {
      put(t, 'kw');
      gap = true;
      head = t !== '$((';
      if (t !== '`') deep += t.length - 1;
    } else if (g.redir) put(t, 'kw');
    else if (g.braces) put(t, null);
    else if (g.op) {
      put(t, 'kw');
      head = gap = true;
      wrap = false;
    } else if (g.open) {
      put(t, 'punc');
      if (t === '(') deep++;
      head = gap = true;
    } else if (g.close) {
      put(t, 'punc');
      const shut = t.split(')').length - 1;
      if (shut) gap = true;
      if (shut > deep) head = true;
      deep = Math.max(0, deep - shut);
    } else if (g.set && (head || wrap)) {
      put(t.slice(0, -1), 'var');
      put('=', 'punc');
    } else if (g.flag && fresh) {
      const eq = t.endsWith('=');
      put(eq ? t.slice(0, -1) : t, 'attr');
      if (eq) put('=', 'punc');
    } else if (head && fresh && POSIX_KW.has(t)) {
      put(t, 'kw');
      head = POSIX_LEAD.has(t);
    } else if (fresh && (t === 'in' || t === 'do') && !head) {
      put(t, 'kw');
      head = t === 'do';
    } else if (head && fresh && !g.any) {
      put(t, 'fn');
      wrap = POSIX_WRAP.has(t);
      head = wrap;
    } else put(t, word(t));
  }
}

const PS_VAR = /\$\{[^}\n]*\}|\$(?:[A-Za-z_]\w*:)?[A-Za-z_]\w*|\$[?$^]/g;
const PS = /(?<nl>\r?\n)|(?<ws>[ \t]+|`\r?\n)|(?<com><#[\s\S]*?(?:#>|$)|#[^\n]*)|(?<here>@"[ \t]*\r?\n[\s\S]*?(?:\n"@|$)|@'[ \t]*\r?\n[\s\S]*?(?:\n'@|$))|(?<dq>"(?:`[\s\S]|""|[^"`])*"?)|(?<sq>'(?:''|[^'])*'?)|(?<sub>\$\(|@\(|@\{)|(?<var>\$\{[^}\n]*\}|\$(?:[A-Za-z_]\w*:)?[A-Za-z_]\w*|\$[?$^]|@[A-Za-z_]\w*|%[A-Za-z_]\w*%)|(?<redir>[\d*]?>>?(?:&\d)?|<)|(?<op>\|\|?|&&?|;)|(?<type>\[[A-Za-z_][\w.]*(?:\[\])?\](?=[$:'"@([]))|(?<open>[({])|(?<close>[)}\]])|(?<member>(?:\.|::)[A-Za-z_]\w*)|(?<eq>[+*/-]?=)|(?<flag>--?[A-Za-z?][\w-]*:?|\/[A-Za-z?](?=[\s:]|$))|(?<word>(?:`[^\n]|[^\s"'$`|&;<>(){}`,=])+)|(?<any>[\s\S])/gy;

export function powershell(code: string, put: Put): void {
  PS.lastIndex = 0;
  let head = true;
  let gap = true;
  let hash = 0;
  const nest: boolean[] = [];
  for (let m = PS.exec(code); m; m = PS.exec(code)) {
    const g = m.groups!;
    const t = m[0];
    const fresh = gap;
    gap = false;
    if (g.nl !== undefined) {
      put(t, null);
      head = gap = true;
    } else if (g.ws !== undefined) {
      put(t, null);
      gap = true;
    } else if (g.com) {
      if (fresh || t.startsWith('<#')) put(t, 'com');
      else {
        put('#', null);
        PS.lastIndex = m.index + 1;
      }
    } else if (g.here) quoted(t, t[1] === '"' ? PS_VAR : /$^/g, put);
    else if (g.dq) {
      quoted(t, PS_VAR, put);
      head = false;
    } else if (g.sq) {
      put(t, 'str');
      head = false;
    } else if (g.sub) {
      put(t, 'punc');
      nest.push(t === '@{');
      if (t === '@{') hash++;
      head = gap = true;
    } else if (g.var) {
      put(t, t.toLowerCase() === '$true' || t.toLowerCase() === '$false' || t.toLowerCase() === '$null' ? 'lit' : 'var');
      head = false;
    } else if (g.redir) put(t, 'kw');
    else if (g.op) {
      put(t, 'kw');
      head = gap = true;
    } else if (g.type) put(t, 'type');
    else if (g.open) {
      put(t, 'punc');
      nest.push(false);
      head = gap = true;
    } else if (g.close) {
      put(t, 'punc');
      if (t !== ']' && nest.pop()) hash--;
      head = t === '}';
    } else if (g.member && !fresh) {
      const dots = t.startsWith('::') ? 2 : 1;
      put(t.slice(0, dots), 'punc');
      put(t.slice(dots), code[PS.lastIndex] === '(' ? 'fn' : 'prop');
    } else if (g.eq) {
      put(t, 'punc');
      head = gap = true;
    } else if (g.flag && fresh) {
      put(t, PS_OPS.test(t) ? 'kw' : 'attr');
      if (PS_OPS.test(t)) head = false;
    } else if (head && fresh && !g.any) {
      const w = t.toLowerCase();
      if (hash && nest[nest.length - 1] && /^\s*=/.test(code.slice(PS.lastIndex, PS.lastIndex + 40))) put(t, 'prop');
      else if (PS_KW.has(w)) {
        put(t, 'kw');
        head = PS_LEAD.has(w);
        continue;
      } else if (/^rem$/i.test(t) || t === '::') {
        const rest = /^[^\n]*/.exec(code.slice(PS.lastIndex))![0];
        put(t + rest, 'com');
        PS.lastIndex += rest.length;
      } else put(t, /^\d[\d.]*$/.test(t) || NUM.test(t) ? 'num' : 'fn');
      head = false;
    } else if (fresh && /^in$/i.test(t) && nest.length) {
      put(t, 'kw');
      head = true;
    } else put(t, word(t));
  }
}

const SGR = /\u001b\[([\d;]*)m|\u001b\[[\d;?]*[A-Za-ln-z]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[()][A-Z0-9]|\u001b[=>78]/g;
const INK: Record<number, string> = { 0: 'com', 1: 'tag', 2: 'str', 3: 'num', 4: 'fn', 5: 'lit', 6: 'type' };

const OUT = /(?<url>\bhttps?:\/\/[^\s"'<>)\]]+)|(?<str>"(?:\\.|[^"\\\n])*"|(?<![\w'])'[^'\n]{1,200}'(?!\w))|(?<path>(?<![\w.])(?:[A-Za-z]:\\|\\\\[\w.$-]+\\|~\/|\.{1,2}[\\/]|\/(?=[\w.@+-]+\/))[^\s"'<>|*?:,;()]*(?::\d+(?::\d+)?)?|\b[\w@.+-]+(?:[\\/][\w@.+-]+)*\.[A-Za-z]{1,5}:\d+(?::\d+)?)|(?<date>\b\d{1,4}[-/]\d{1,2}[-/]\d{1,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:\s?[AP]M)?\b)|(?<bad>\b(?:errors?|err!|fatal|fail(?:ed|ures?)?|exceptions?|traceback|panicked|denied|not found|not recognized|no such file or directory|cannot|undefined reference|abort(?:ed)?)(?!\w))|(?<warn>\b(?:warnings?|warn|deprecated|skipp(?:ed|ing))\b)|(?<good>\b(?:success(?:ful(?:ly)?)?|succeeded|pass(?:ed)?|ok|done|finished|completed?|up to date)\b)|(?<lit>\b(?:true|false|null|none|nan)\b)|(?<num>(?<![\w.-])[-+]?\d[\d,]*(?:\.\d+)*(?:\s?(?:[KMGT]i?B|ms|%)|[kmgtsx])?(?![\w]))/gi;
const NONE = /\b(?:0|no) (?:errors?|warnings?|fail(?:ed|ures?)?|skipped)\b/i;

function plainOut(line: string, put: Put): void {
  const bare = line.trim();
  if (/^[-=_*+|─━═┌┐└┘├┤┬┴┼│ ]{4,}$/.test(bare) || /^(?:\+ |At line:|At [A-Z]:\\)/.test(bare)) return put(line, 'com');
  let from = 0;
  const key = /^(\s*)([A-Za-z][\w /().-]{0,40}?)([ .]*)(:|=)(?=\s|$)/.exec(line);
  if (key && !/\b(?:error|warning|fatal|exception|fail(?:ed|ure)?)\b/i.test(key[2]) && !/[\\/]\w+$/.test(key[2])) {
    if (key[1]) put(key[1], null);
    put(key[2], 'attr');
    put(key[3] + key[4], 'punc');
    from = key[0].length;
  } else {
    const step = /^(\s*)((?:Compiling|Finished|Running|Downloaded|Downloading|Installing|Collecting|Building|Updating|Creating|Created|Added|Removed|Fetching|Checking|Bundling|Linking|Installed|Get|Hit|Reading|Unpacking|Selecting|Preparing|Setting up)\b)(?=[ :]\S)/.exec(line) ?? /^()([dlbcps-](?:[r-][w-][xsStT-]){3}[@+.]?)(?= )/.exec(line) ?? /^()([dlar-][-arhsl]{4,5})(?= )/.exec(line);
    if (step) {
      if (step[1]) put(step[1], null);
      put(step[2], step[1] === '' && /^[dlbcpsar-]/.test(step[2]) && step[2].includes('-') ? 'com' : 'str');
      from = step[0].length;
    }
  }
  const none = NONE.exec(line);
  let last = from;
  OUT.lastIndex = from;
  for (let m = OUT.exec(line); m; m = OUT.exec(line)) {
    const g = m.groups!;
    if (!m[0]) {
      OUT.lastIndex++;
      continue;
    }
    const calm = none && m.index >= none.index && m.index < none.index + none[0].length;
    const cls = g.url || g.path ? 'prop' : g.str ? 'str' : g.date || g.num ? 'num' : g.bad ? (calm ? null : 'tag') : g.warn ? (calm ? null : 'var') : g.good ? 'str' : g.lit ? 'lit' : null;
    if (!cls) continue;
    if (m.index > last) put(line.slice(last, m.index), null);
    put(m[0], cls);
    last = m.index + m[0].length;
  }
  if (last < line.length) put(line.slice(last), null);
}

export function output(text: string): Tokens[] {
  let ink: string | null = null;
  return text.split('\n').map((raw) => {
    const row: Tokens = [];
    const put: Put = (t, c) => {
      if (t) row.push([t, c]);
    };
    const line = raw.replace(/\r$/, '');
    const tail = line.lastIndexOf('\r');
    const l = tail >= 0 ? line.slice(tail + 1) : line;
    if (!l.includes('\u001b') && !ink) {
      if (l.length > 4000) put(l, null);
      else if (l) plainOut(l, put);
      return row;
    }
    let last = 0;
    for (const m of l.matchAll(SGR)) {
      put(l.slice(last, m.index), ink);
      last = (m.index ?? 0) + m[0].length;
      if (m[1] === undefined) continue;
      const codes = m[1].split(';').map(Number);
      for (let i = 0; i < codes.length; i++) {
        const c = codes[i];
        if (c === 38 || c === 48) {
          const n = codes[i + 1] === 5 ? codes[i + 2] : -1;
          if (c === 38) ink = n >= 0 && n < 16 ? INK[n % 8] ?? null : n >= 0 ? 'fn' : 'attr';
          i += codes[i + 1] === 5 ? 2 : 4;
        } else if (c === 0 || c === 39) ink = null;
        else if (c === 2 || c === 90) ink = 'com';
        else if ((c >= 30 && c <= 37) || (c >= 91 && c <= 97)) ink = INK[c % 10] ?? null;
      }
    }
    put(l.slice(last), ink);
    return row;
  });
}

export const clean = (text: string): string => text.replace(SGR, '');

const READS = /^\s*(?:cat|bat|less|more|type|gc|get-content)\s+(?:-(?:raw|path|encoding\s+\w+)\s+)*(?:"([^"|;&<>]+)"|'([^'|;&<>]+)'|([^\s|;&<>"'$]+))(?:\s+-(?:raw|encoding\s+\w+))*\s*$/i;

export function shows(command: string): string | null {
  const m = READS.exec(command);
  return m ? m[1] ?? m[2] ?? m[3] : null;
}
