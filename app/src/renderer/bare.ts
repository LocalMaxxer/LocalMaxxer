export interface Bare {
  lang: string;
  end: number;
  done: boolean;
  sure: boolean;
}

const PAGE = /^\s*(<!doctype html\b|<html[\s>])/i;
const PAGE_END = /<\/html\s*>/i;
const TAG = /^\s*<(\/?[a-z][\w-]*(\s[^<>]*)?\/?>|!--)/i;

const STARTS: [RegExp, string][] = [
  [/^<\?php\b/, 'php'],
  [/^<\?xml\b/, 'xml'],
  [/^<(head|body|div|section|main|header|footer|nav|article|aside|style|script|svg|table|form|ul|ol|template|button|canvas|video|h[1-6]|p|a|img|input|link|meta)\b[^<>]*>/i, 'html'],
  [/^#!.*\bpython/, 'python'],
  [/^#!.*\bnode\b/, 'js'],
  [/^#!.*\b(ba|z|k)?sh\b/, 'bash'],
  [/^(from [\w.]+ import [\w*(][\w*(), ]*|import [\w.]+( as \w+)?(, ?[\w.]+( as \w+)?)*|(async )?def \w+\(.*|class \w+(\([\w., =]*\))?:|if __name__ == .+:|with open\(.+:)\s*(#.*)?$/, 'python'],
  [/^(import [\w*{][^;]* from ['"].+['"];?|import ['"].+['"];?|export (default |const |let |function |class |async |interface |type |\{)|(const|let|var) [\w$[{][^=]*=\s*\S|(async )?function\*? ?\w*\(|document\.\w+|window\.\w+|console\.\w+\(|module\.exports\b|interface \w+ \{|type \w+ = )/, 'js'],
  [/^(#include\s*[<"]|#define \w|using namespace \w+;|int main\(|template ?<)/, 'cpp'],
  [/^(package [\w.]+;|import [\w.*]+;|public (static |final |abstract |sealed )*(class|interface|enum|record) )/, 'java'],
  [/^(package \w+$|func (\(\w+ \*?\w+\) )?\w+\(|import \($)/, 'go'],
  [/^(use \w+(::[\w{}*, ]+)+;|(pub(\(\w+\))? )?(async )?(fn|struct|enum|impl|trait|mod) [\w<]|#!?\[\w+)/, 'rust'],
  [/^(using [\w.]+;|namespace [\w.]+[;{ ]*$)/, 'csharp'],
  [/^(SELECT\b.+|INSERT INTO\b.+|UPDATE \S+ SET\b.*|CREATE (OR REPLACE )?(TABLE|INDEX|VIEW|DATABASE|FUNCTION)\b.+|DELETE FROM\b.+|ALTER TABLE\b.+|DROP TABLE\b.+|WITH \w+ AS ?\(.*)$/, 'sql'],
  [/^(\$ \S|sudo \S|npm (i|ci|install|run|start|init)\b|npx \S|yarn (add|install|run)\b|pnpm \S|pip3? install |git (clone|add|commit|push|pull|init|checkout|status)\b|cd [\w./~\\-]+$|mkdir (-p )?[\w./-]+$|curl -|wget http|apt(-get)? |brew install |docker (run|build|compose|pull|exec)\b|python3? [\w./-]+\.py\b|node [\w./-]+\.m?js\b|cargo (run|build|new|add|install)\b|echo ["'$])/, 'bash'],
  [/^(FROM \S+(:\S+)?( AS \w+)?$|WORKDIR \/)/, 'dockerfile'],
  [/^(@(media|import|keyframes|font-face|supports)\b.*|[.#:*[a-z][\w.#:*[\]="'>+~, ()-]*)\s*\{\s*$/, 'css'],
];
const PLAIN_START = new Set(['css', 'bash', 'html']);
const HASH = new Set(['python', 'bash', 'dockerfile', 'yaml']);

const ENDS = /[;{}()[\],>]\s*$|=>\s*$|\\\s*$/;
const CLOSES = /^\s*([})\]]|<\/)/;
const REMARK = /^\s*(\/\/|\/\*|\*\/|\* |--\s|<!--)/;
const SETS = /^\s*[\w$.[\]'"-]+\s*(:\s*[\w<>[\]| ]+)?\s*([+\-*/|&]?=|:=)\s*\S/;
const CALLS = /^\s*(await |return |yield |new )?[\w$.]+\(.*\)\s*;?\s*$/;
const FLOW = /^\s*((if|elif|for|while|with|except|class|def|match|case)\b.*|else|try|finally)\s*:\s*(#.*)?$|^\s*(return|break|continue|pass|raise|yield|end|fi|done|esac)\b/;
const CLAUSE = /^\s*(SELECT|FROM|WHERE|JOIN|LEFT|RIGHT|INNER|OUTER|GROUP BY|ORDER BY|HAVING|LIMIT|VALUES|SET|AND|OR|ON|UNION|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP)\b/;
const MARK = /^(#{1,6}\s+\S|\s*[-*+•]\s+\S|\s*\d+[.)]\s+\S|\s*>|\s*```|\s*~~~|\s*\|.*\|\s*$)/;
const PROSE = /^[A-Z"“'][^;{}=<>]*\s\S+.*[.!?:…]["”')]?\s*$|^([A-Z][\w'’-]*,?)(\s+[\w'’()-]+,?){3,}\s*$/;

function startOf(line: string, next: string | undefined): string | null {
  if (PAGE.test(line)) return 'html';
  if (/^[{[]\s*$/.test(line) && next !== undefined && /^\s*("[^"]*"\s*:|[{["\d\]}-])/.test(next)) return 'json';
  for (const [re, lang] of STARTS) {
    if (!re.test(line)) continue;
    if (lang === 'css' && /[.!?]\s*\{/.test(line)) return null;
    return lang;
  }
  return null;
}

export const mayOpen = (line: string): boolean => /^[{[]\s*$/.test(line) || startOf(line, undefined) !== null;

function codeish(line: string, lang: string): boolean {
  if (/^(\t| {2,})\S/.test(line)) return true;
  if (CLOSES.test(line) || REMARK.test(line) || ENDS.test(line)) return true;
  if (HASH.has(lang) && /^\s*#/.test(line)) return true;
  if (lang === 'sql' && CLAUSE.test(line)) return true;
  if ((lang === 'html' || lang === 'xml') && TAG.test(line)) return true;
  if (startOf(line, undefined) !== null) return true;
  return SETS.test(line) || CALLS.test(line) || FLOW.test(line);
}

export function bareCode(lines: string[], from: number, whole: boolean): Bare | null {
  const first = lines[from];
  if (!first || /^\s/.test(first) || first.startsWith('```')) return null;
  const lang = startOf(first, lines[from + 1]);
  if (!lang) return null;
  const last = whole ? lines.length : lines.length - 1;
  if (PAGE.test(first)) {
    for (let i = from; i < last; i++) if (PAGE_END.test(lines[i])) return { lang, end: i + 1, done: true, sure: true };
    return { lang, end: lines.length, done: false, sure: true };
  }
  let end = from + 1;
  let full = 1;
  let done = false;
  for (let i = from + 1; i < last; i++) {
    const line = lines[i];
    if (line.trim() === '') continue;
    const gap = end < i;
    const code = codeish(line, lang);
    const mark = MARK.test(line) && !(HASH.has(lang) && /^#\s/.test(line)) && !/^\s{2,}/.test(line);
    if ((mark && !(code && REMARK.test(line))) || (!code && (gap || PROSE.test(line)))) {
      done = true;
      break;
    }
    end = i + 1;
    full++;
  }
  const least = PLAIN_START.has(lang) ? 2 : 3;
  const sure = full >= least;
  if (!sure && (done || whole)) return null;
  if (!done && !whole) end = lines.length;
  return { lang, end, done, sure };
}

const PIPES = /^\s*\|.*\|\s*$/;
const RULE = /^\s*\+(-+\+|=+\+)+\s*$/;
const LOOSE = /^\s*[^|\s][^|]*( \| [^|]+){2,}$/;

export function bareTable(lines: string[], from: number): { rows: string[][]; end: number } | null {
  const line = lines[from];
  if (RULE.test(line) || PIPES.test(line)) {
    const rows: string[][] = [];
    let i = from;
    for (; i < lines.length && (RULE.test(lines[i]) || PIPES.test(lines[i])); i++) {
      if (RULE.test(lines[i]) || /^[\s|:=-]+$/.test(lines[i])) continue;
      rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
    }
    const wide = rows[0]?.length ?? 0;
    return rows.length > 1 && wide > 1 && rows.every((r) => Math.abs(r.length - wide) <= 1) ? { rows, end: i } : null;
  }
  if (/\S\t+\S/.test(line) && !/^\s/.test(line)) {
    const rows: string[][] = [];
    let i = from;
    for (; i < lines.length && /\S\t+\S/.test(lines[i]) && !/^\s/.test(lines[i]); i++) rows.push(lines[i].split(/\t+/).map((c) => c.trim()));
    const wide = rows[0].length;
    return rows.length > 1 && rows.every((r) => r.length === wide) ? { rows, end: i } : null;
  }
  if (LOOSE.test(line)) {
    const rows: string[][] = [];
    let i = from;
    for (; i < lines.length && (LOOSE.test(lines[i]) || (i > from && /^[\s|:+=-]+$/.test(lines[i]) && lines[i].trim())); i++) {
      if (!/^[\s|:+=-]+$/.test(lines[i])) rows.push(lines[i].split(' | ').map((c) => c.trim()));
    }
    const wide = rows[0].length;
    return rows.length > 2 && rows.every((r) => r.length === wide && r.every((c) => c.length < 200)) ? { rows, end: i } : null;
  }
  return null;
}

export const plainBox = (lang: string): boolean => /^(text|txt|plain|plaintext)?$/i.test(lang);

export const proseBox = (lang: string, first: boolean): boolean => plainBox(lang) || (first && /^(markdown|md)$/i.test(lang));

export function unbox(lines: string[], lang: string): string | null {
  const heads = lines.filter((l) => /^#{1,4} \S/.test(l)).length;
  if (heads >= (lang ? 1 : 2) && lines.some((l) => /^##/.test(l) || (lang && /^# /.test(l)))) return lines.join('\n');
  const full = lines.filter((l) => l.trim());
  if (lang && full.length && full.every((l) => l.length > 60 && l.split(' ').length > 8 && /[.!?:]["”')*]*\s*$/.test(l))) return full.join('\n\n');
  const out: string[] = [];
  let found = false;
  for (let i = 0; i < lines.length; ) {
    const t = bareTable(lines, i);
    if (t) {
      found = true;
      out.push('', ...lines.slice(i, t.end), '');
      i = t.end;
    } else out.push(lines[i++], '');
  }
  return found ? out.join('\n') : null;
}
