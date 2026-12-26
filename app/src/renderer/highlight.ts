import { posix, powershell } from './shell.js';

type Family = 'c' | 'py' | 'sh' | 'bash' | 'ps' | 'sql' | 'html' | 'css' | 'json' | 'yaml' | 'diff' | 'plain';

const ALIASES: Record<string, Family> = {
  js: 'c', javascript: 'c', jsx: 'c', ts: 'c', typescript: 'c', tsx: 'c', mjs: 'c', cjs: 'c', node: 'c',
  java: 'c', c: 'c', h: 'c', cpp: 'c', 'c++': 'c', cc: 'c', hpp: 'c', cs: 'c', csharp: 'c', go: 'c', golang: 'c',
  rust: 'c', rs: 'c', kotlin: 'c', kt: 'c', swift: 'c', php: 'c', dart: 'c', scala: 'c', zig: 'c', glsl: 'c', hlsl: 'c', wgsl: 'c', objc: 'c', groovy: 'c', gradle: 'c',
  python: 'py', py: 'py', python3: 'py', ruby: 'py', rb: 'py',
  bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash', fish: 'bash', ksh: 'bash', console: 'bash', terminal: 'bash', dockerfile: 'sh', docker: 'sh', makefile: 'sh', make: 'sh',
  powershell: 'ps', ps1: 'ps', pwsh: 'ps', ps: 'ps', psm1: 'ps', psd1: 'ps', bat: 'ps', cmd: 'ps', batch: 'ps',
  sql: 'sql', mysql: 'sql', postgres: 'sql', postgresql: 'sql', sqlite: 'sql',
  html: 'html', htm: 'html', xhtml: 'html', xml: 'html', svg: 'html', vue: 'html', svelte: 'html', xaml: 'html', astro: 'html',
  css: 'css', scss: 'css', sass: 'css', less: 'css',
  json: 'json', jsonc: 'json', json5: 'json', jsonl: 'json',
  yaml: 'yaml', yml: 'yaml', toml: 'yaml', ini: 'yaml', env: 'yaml', dotenv: 'yaml', conf: 'yaml', properties: 'yaml',
  diff: 'diff', patch: 'diff',
};

const C_KW = 'abstract as async await break case catch class const continue crate debugger def default defer delete do dyn else enum export extends extern false final finally fn for foreach from func function get go goto if impl implements import in instanceof interface internal is let loop match mod move mut namespace new nil null of override package private protected pub public readonly ref return self Self set sizeof static struct super switch this throw throws trait true try type typeof union unsafe use using var virtual void volatile where while with yield';
const C_TYPES = 'bool boolean byte char double f32 f64 float i8 i16 i32 i64 i128 int isize long number object short str string String u8 u16 u32 u64 u128 uint usize Vec Option Result Some None Ok Err any unknown never undefined';
const PY_KW = 'and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield match case self print len range end begin module require puts unless';
const SH_KW = 'if then else elif fi for while until do done case esac in function return exit export local readonly echo cd ls cp mv rm mkdir sudo source set unset shift break continue true false FROM RUN CMD COPY ADD ENV WORKDIR EXPOSE ENTRYPOINT ARG USER VOLUME';
const SQL_KW = 'select from where insert into values update set delete create table drop alter add column index primary key foreign references join left right inner outer full on group by order having limit offset as and or not null is in like between distinct union all case when then else end exists default unique view returning with';

function words(list: string, ci = false): RegExp {
  return new RegExp(`^(?:${list.split(' ').join('|')})$`, ci ? 'i' : '');
}

const C_KW_RE = words(C_KW);
const C_TYPE_RE = words(C_TYPES);
const PY_KW_RE = words(PY_KW);
const SH_KW_RE = words(SH_KW);
const SQL_KW_RE = words(SQL_KW, true);

type Emit = (text: string, cls: string | null) => void;

interface Spec {
  re: RegExp;
  classify: (groups: Record<string, string | undefined>, text: string, next: string, prev: string) => string | null;
}

function ident(kw: RegExp, types: RegExp | null, text: string, next: string, prev: string): string | null {
  if (kw.test(text)) return /^(true|false|null|nil|None|True|False|undefined)$/.test(text) ? 'lit' : 'kw';
  if (types && types.test(text)) return 'type';
  if (next === '(') return 'fn';
  if (/^[A-Z][A-Za-z0-9_]*$/.test(text) && text.length > 1) return 'type';
  if (prev === '.') return 'prop';
  return null;
}

const SPECS: Record<Exclude<Family, 'html' | 'css' | 'bash' | 'ps'>, Spec> = {
  c: {
    re: /(?<com>\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<str>`(?:\\[\s\S]|[^`\\])*`?|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n]){0,8}'?)|(?<num>\b(?:0x[\da-fA-F_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?)[a-zA-Z0-9]*\b)|(?<attr>#\[[^\]\n]*\]|@[A-Za-z_]\w*)|(?<arrow>=>)|(?<id>[A-Za-z_$][\w$]*!?)/g,
    classify: (g, t, next, prev) => {
      if (g.com) return 'com';
      if (g.str) return 'str';
      if (g.num) return 'num';
      if (g.attr) return 'attr';
      if (g.arrow) return 'kw';
      if (t.endsWith('!')) return 'fn';
      return ident(C_KW_RE, C_TYPE_RE, t, next, prev);
    },
  },
  py: {
    re: /(?<com>#[^\n]*)|(?<str>(?:[rbfuRBFU]{1,2})?(?:"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?))|(?<num>\b\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?j?\b)|(?<attr>@[A-Za-z_][\w.]*)|(?<id>[A-Za-z_]\w*)/g,
    classify: (g, t, next, prev) => (g.com ? 'com' : g.str ? 'str' : g.num ? 'num' : g.attr ? 'attr' : ident(PY_KW_RE, null, t, next, prev)),
  },
  sh: {
    re: /(?<com>(?:^|(?<=\s))#[^\n]*)|(?<str>"(?:\\.|[^"\\])*"?|'[^']*'?)|(?<var>\$\{[^}\n]*\}|\$[A-Za-z_]\w*|\$[0-9@#?*$!])|(?<flag>(?<=\s)--?[A-Za-z][\w-]*)|(?<num>\b\d+\b)|(?<id>[A-Za-z_][\w.-]*)/gm,
    classify: (g, t) => (g.com ? 'com' : g.str ? 'str' : g.var ? 'var' : g.flag ? 'attr' : g.num ? 'num' : SH_KW_RE.test(t) ? 'kw' : null),
  },
  sql: {
    re: /(?<com>--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|(?<str>'(?:''|[^'])*'?|"[^"\n]*"?)|(?<num>\b\d+(?:\.\d+)?\b)|(?<id>[A-Za-z_]\w*)/g,
    classify: (g, t, next) => (g.com ? 'com' : g.str ? 'str' : g.num ? 'num' : SQL_KW_RE.test(t) ? 'kw' : next === '(' ? 'fn' : null),
  },
  json: {
    re: /(?<key>"(?:\\.|[^"\\])*"(?=\s*:))|(?<str>"(?:\\.|[^"\\])*"?)|(?<num>-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)|(?<lit>\btrue\b|\bfalse\b|\bnull\b)|(?<com>\/\/[^\n]*)/g,
    classify: (g) => (g.key ? 'prop' : g.str ? 'str' : g.num ? 'num' : g.lit ? 'lit' : g.com ? 'com' : null),
  },
  yaml: {
    re: /(?<com>(?:^|(?<=\s))[#;][^\n]*)|(?<key>^[ \t-]*[A-Za-z_][\w.-]*(?=\s*[:=]))|(?<sec>^\s*\[[^\]\n]+\])|(?<str>"(?:\\.|[^"\\\n])*"?|'[^'\n]*'?)|(?<num>\b\d+(?:\.\d+)?\b)|(?<lit>\btrue\b|\bfalse\b|\bnull\b|\byes\b|\bno\b)/gm,
    classify: (g) => (g.com ? 'com' : g.key ? 'prop' : g.sec ? 'kw' : g.str ? 'str' : g.num ? 'num' : g.lit ? 'lit' : null),
  },
  diff: {
    re: /(?<meta>^(?:diff |index |--- |\+\+\+ )[^\n]*)|(?<hunk>^@@[^\n]*)|(?<add>^\+[^\n]*)|(?<del>^-[^\n]*)/gm,
    classify: (g) => (g.meta ? 'com' : g.hunk ? 'lit' : g.add ? 'str' : g.del ? 'tag' : null),
  },
  plain: {
    re: /(?<com>(?:^|(?<=\s))(?:#|\/\/)[^\n]*)|(?<str>"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(?<num>\b\d+(?:\.\d+)?\b)/gm,
    classify: (g) => (g.com ? 'com' : g.str ? 'str' : g.num ? 'num' : null),
  },
};

function runSpec(code: string, spec: Spec, emit: Emit): void {
  let last = 0;
  for (const m of code.matchAll(spec.re)) {
    const i = m.index ?? 0;
    const t = m[0];
    if (!t) continue;
    const cls = spec.classify(m.groups ?? {}, t, code[i + t.length] ?? '', code[i - 1] ?? '');
    if (!cls) continue;
    if (i > last) emit(code.slice(last, i), null);
    emit(t, cls);
    last = i + t.length;
  }
  if (last < code.length) emit(code.slice(last), null);
}

const CSS_RE = /(?<com>\/\*[\s\S]*?(?:\*\/|$))|(?<str>"(?:\\.|[^"\\\n])*"?|'(?:\\.|[^'\\\n])*'?)|(?<brace>[{}])|(?<semi>;)|(?<at>@[A-Za-z-]+)|(?<imp>!\s*important\b)|(?<hash>#[\w-]+)|(?<num>-?(?:\d+\.?\d*|\.\d+)(?:[a-zA-Z%]+)?)|(?<pseudo>::?[A-Za-z-]+)|(?<cls>\.[A-Za-z_-][\w-]*)|(?<amp>&)|(?<id>--?[A-Za-z_][\w-]*|[A-Za-z_][\w-]*)|(?<punc>[(),:>+~*[\]=|^$])/g;
const LIST_AT = /^@(?:-\w+-)?(?:media|supports|container|layer|document|keyframes|scope|starting-style)$/i;

function cssTokens(code: string, emit: Emit, inline: boolean): void {
  const stack: string[] = inline ? ['decl'] : [];
  const ws = /\s*/y;
  let at = '';
  let brk = 0;
  let last = 0;
  const out = (i: number, t: string, cls: string | null) => {
    if (i > last) emit(code.slice(last, i), null);
    emit(t, cls);
    last = i + t.length;
  };
  for (const m of code.matchAll(CSS_RE)) {
    const g = m.groups ?? {};
    const t = m[0];
    const i = m.index ?? 0;
    if (!t) continue;
    const decl = stack[stack.length - 1] === 'decl';
    ws.lastIndex = i + t.length;
    ws.exec(code);
    const next = code[ws.lastIndex] ?? '';
    if (g.com) out(i, t, 'com');
    else if (g.str) out(i, t, 'str');
    else if (g.brace) {
      if (t === '{') stack.push(LIST_AT.test(at) ? 'list' : 'decl');
      else stack.pop();
      at = '';
      brk = 0;
    } else if (g.semi) {
      at = '';
    } else if (g.at) {
      at = t;
      out(i, t, 'kw');
    } else if (g.imp) out(i, t, 'kw');
    else if (g.hash) out(i, t, decl ? 'num' : 'type');
    else if (g.num) out(i, t, 'num');
    else if (g.pseudo) {
      if (decl || at) {
        if (decl) {
          const colon = t.startsWith('::') ? 2 : 1;
          out(i + colon, t.slice(colon), 'lit');
        }
      } else out(i, t, 'lit');
    } else if (g.cls) out(i, t, 'type');
    else if (g.amp) out(i, t, 'kw');
    else if (g.id) {
      if (decl || at) {
        if (next === ':' && (decl || code[i - 1] === '(' || /\(\s*$/.test(code.slice(Math.max(0, i - 4), i)))) out(i, t, t.startsWith('--') ? 'var' : 'prop');
        else if (next === '(') out(i, t, 'fn');
        else if (t.startsWith('--')) out(i, t, 'var');
        else if (decl) out(i, t, 'lit');
      } else out(i, t, brk > 0 ? 'attr' : 'tag');
    } else if (g.punc) {
      if (t === '[') brk++;
      else if (t === ']') brk = Math.max(0, brk - 1);
    }
  }
  if (last < code.length) emit(code.slice(last), null);
}

const HTML_RE = /(?<com><!--[\s\S]*?(?:-->|$))|(?<cdata><!\[CDATA\[[\s\S]*?(?:\]\]>|$))|(?<doc><![A-Za-z][^>]*>?)|(?<tag><\/?[A-Za-z][\w:.-]*(?:"[^"]*"?|'[^']*'?|[^'">])*>?)|(?<ent>&#?[A-Za-z0-9]+;)/g;
const TAG_IN = /(?<open>^<\/?)|(?<close>\/?>$)|(?<str>"[^"]*"?|'[^']*'?)|(?<eq>=)|(?<name>[^\s=<>"'/]+)|(?<slash>\/)/g;

function tagTokens(t: string, emit: Emit): void {
  let last = 0;
  let first = true;
  let eq = false;
  let attr = '';
  for (const m of t.matchAll(TAG_IN)) {
    const s = m[0];
    const i = m.index ?? 0;
    const g = m.groups ?? {};
    if (!s) continue;
    if (i > last) emit(t.slice(last, i), null);
    last = i + s.length;
    if (g.eq) {
      emit(s, 'punc');
      eq = true;
      continue;
    }
    if (g.open || g.close || g.slash) emit(s, 'punc');
    else if (g.str) {
      if (eq && attr === 'style' && s.length > 1) {
        const closed = s.length > 1 && s.endsWith(s[0]);
        emit(s[0], 'str');
        cssTokens(s.slice(1, closed ? -1 : undefined), emit, true);
        if (closed) emit(s[0], 'str');
      } else emit(s, 'str');
    } else if (g.name) {
      if (first) emit(s, 'tag');
      else if (eq) emit(s, 'str');
      else {
        attr = s.toLowerCase();
        emit(s, 'attr');
      }
      first = false;
    }
    eq = false;
  }
  if (last < t.length) emit(t.slice(last), null);
}

function htmlTokens(code: string, emit: Emit): void {
  const re = new RegExp(HTML_RE.source, 'g');
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(code))) {
    const t = m[0];
    const i = m.index;
    if (!t) {
      re.lastIndex++;
      continue;
    }
    const g = m.groups ?? {};
    if (i > last) emit(code.slice(last, i), null);
    last = i + t.length;
    if (g.com || g.cdata) emit(t, 'com');
    else if (g.doc) emit(t, 'kw');
    else if (g.ent) emit(t, 'lit');
    else if (g.tag) {
      tagTokens(t, emit);
      const raw = /^<(style|script)\b/i.exec(t);
      if (raw && t.endsWith('>') && !t.endsWith('/>')) {
        const end = new RegExp(`</${raw[1]}\\s*>`, 'ig');
        end.lastIndex = last;
        const e = end.exec(code);
        const stop = e ? e.index : code.length;
        const inner = code.slice(last, stop);
        if (inner) {
          if (raw[1].toLowerCase() === 'style') cssTokens(inner, emit, false);
          else {
            const ty = (/\btype\s*=\s*["']?([^"'\s>]+)/i.exec(t)?.[1] ?? '').toLowerCase();
            runSpec(inner, ty.includes('json') ? SPECS.json : SPECS.c, emit);
          }
        }
        last = stop;
        re.lastIndex = stop;
      }
    }
  }
  if (last < code.length) emit(code.slice(last), null);
}

export function familyOf(lang: string): Family {
  const l = lang.trim().toLowerCase().split(/[\s{]/)[0];
  return ALIASES[l] ?? 'plain';
}

function tokenize(code: string, fam: Family, emit: Emit): void {
  if (fam === 'html') htmlTokens(code, emit);
  else if (fam === 'css') cssTokens(code, emit, false);
  else if (fam === 'bash') posix(code, emit);
  else if (fam === 'ps') powershell(code, emit);
  else runSpec(code, SPECS[fam], emit);
}

export function langOf(path?: string): string {
  const name = (path ?? '').trim().split(/[\\/]/).pop()?.toLowerCase() ?? '';
  const dot = name.lastIndexOf('.');
  const ext = dot >= 0 ? name.slice(dot + 1) : name;
  return Object.hasOwn(ALIASES, ext) ? ext : '';
}

export function sniff(code: string): string {
  const t = code.trimStart().slice(0, 4000);
  if (/^<(?:!doctype|\?xml|!--|[a-z][\w-]*[\s>/])/i.test(t)) return 'html';
  if (/^[[{]\s*(?:"|\]|\}|\{|\[)/.test(t)) return 'json';
  if (/^(?:from [\w.]+ import |import [\w.]+(?: as \w+)?\s*$|def \w+\(|class \w+[:(])/m.test(t)) return 'py';
  const script = /\b(?:const|let|var|function|return|export|import)\b|=>/.test(t);
  if (!script && /[^{};]+\{\s*$/m.test(t) && /^\s*[\w-]+\s*:\s*[^;{}]+;/m.test(t)) return 'css';
  if (script && /[;{}()]/.test(t)) return 'js';
  return '';
}

export type Line = [string, string | null][];

export function lineTokens(code: string, lang: string): Line[] {
  if (!lang || code.length > 400_000) return code.split('\n').map((l) => (l ? [[l, null]] : []));
  const out: Line[] = [[]];
  tokenize(code, familyOf(lang), (text, cls) => {
    text.split('\n').forEach((part, i) => {
      if (i) out.push([]);
      if (part) out[out.length - 1].push([part, cls]);
    });
  });
  return out;
}

export function highlight(code: string, lang: string): DocumentFragment {
  const frag = document.createDocumentFragment();
  if (code.length > 200_000) {
    frag.append(code);
    return frag;
  }
  let fam = familyOf(lang);
  if (fam === 'plain' && !lang.trim() && /^\s*<(?:!DOCTYPE|[A-Za-z])/i.test(code) && /<\/[A-Za-z][\w-]*\s*>/.test(code)) fam = 'html';
  let plain = '';
  const emit: Emit = (text, cls) => {
    if (!text) return;
    if (!cls) {
      plain += text;
      return;
    }
    if (plain) {
      frag.append(plain);
      plain = '';
    }
    const s = document.createElement('span');
    s.className = `tok-${cls}`;
    s.textContent = text;
    frag.append(s);
  };
  tokenize(code, fam, emit);
  if (plain) frag.append(plain);
  return frag;
}
