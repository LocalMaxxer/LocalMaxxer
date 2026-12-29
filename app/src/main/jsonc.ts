// JSON with comments and trailing commas, parsed with source offsets so that a file
// can be changed in place without losing anything the user wrote.

export interface JsonNode {
  start: number;
  end: number;
  value: unknown;
  /** Set for objects only. */
  props: JsonProp[] | null;
}

export interface JsonProp {
  key: string;
  keyStart: number;
  node: JsonNode;
  /** Offset of the comma after the value, or -1. */
  comma: number;
}

const BOM = '\uFEFF';

function skip(text: string, i: number): number {
  for (;;) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || (i === 0 && c === BOM)) i += 1;
    else if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i += 1;
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) fail(text, i, 'a comment is never closed');
      i = end + 2;
    } else return i;
  }
}

function fail(text: string, at: number, why: string): never {
  throw new SyntaxError(`${why} (line ${text.slice(0, at).split(/\r\n|\r|\n/).length})`);
}

function token(text: string, i: number): JsonNode {
  const re = /"(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/y;
  re.lastIndex = i;
  const m = re.exec(text);
  if (!m) fail(text, i, i >= text.length ? 'the file ends too early' : 'unexpected text');
  return { start: i, end: re.lastIndex, value: JSON.parse(m[0]) as unknown, props: null };
}

function node(text: string, i: number, depth: number): JsonNode {
  const open = text[i];
  if (open !== '{' && open !== '[') return token(text, i);
  if (depth > 200) fail(text, i, 'nested too deeply');
  const close = open === '{' ? '}' : ']';
  const props: JsonProp[] = [];
  const items: unknown[] = [];
  let at = skip(text, i + 1);
  while (text[at] !== close) {
    let key = '';
    const keyStart = at;
    if (open === '{') {
      if (text[at] !== '"') fail(text, at, 'expected a key in quotes');
      const k = token(text, at);
      key = k.value as string;
      at = skip(text, k.end);
      if (text[at] !== ':') fail(text, at, 'expected ":"');
      at = skip(text, at + 1);
    }
    const value = node(text, at, depth + 1);
    at = skip(text, value.end);
    const comma = text[at] === ',' ? at : -1;
    if (comma >= 0) at = skip(text, at + 1);
    else if (text[at] !== close) fail(text, at, `expected "," or "${close}"`);
    if (open === '{') props.push({ key, keyStart, node: value, comma });
    else items.push(value.value);
  }
  const value = open === '{' ? Object.fromEntries(props.map((p) => [p.key, p.node.value])) : items;
  return { start: i, end: at + 1, value, props: open === '{' ? props : null };
}

export function parseJsonc(text: string): JsonNode {
  const root = node(text, skip(text, 0), 0);
  const rest = skip(text, root.end);
  if (rest < text.length) fail(text, rest, 'unexpected text after the end');
  return root;
}

/** True if there is nothing but white space and comments. */
export function isBlank(text: string): boolean {
  return skip(text, 0) >= text.length;
}

/** The last one wins, as in `JSON.parse`. */
export function member(obj: JsonNode, key: string): JsonNode | undefined {
  return obj.props?.filter((p) => p.key === key).pop()?.node;
}

const INLINE = new Set(['modalities', 'limit']);

function format(value: unknown, indent: string | null, unit: string, eol: string, key = ''): string {
  if (Array.isArray(value)) return `[${value.map((v) => format(v, null, unit, eol)).join(', ')}]`;
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const entries = Object.entries(value);
  if (!entries.length) return '{}';
  const inner = indent === null || INLINE.has(key) ? null : indent + unit;
  const parts = entries.map(([k, v]) => `${JSON.stringify(k)}: ${format(v, inner, unit, eol, k)}`);
  return inner === null ? `{ ${parts.join(', ')} }` : `{${eol}${inner}${parts.join(`,${eol}${inner}`)}${eol}${indent}}`;
}

// A lone CR ends a line too. Missing that would put new text inside a `//` comment.
const BREAK = /[\r\n]/;
const lineIndent = (text: string, at: number): string => /^[ \t]*/.exec(text.slice(Math.max(text.lastIndexOf('\n', at - 1), text.lastIndexOf('\r', at - 1)) + 1, at))?.[0] ?? '';
const startsLine = (text: string, at: number): boolean => /(^|[\r\n])\uFEFF?[ \t]*$/.test(text.slice(0, at));

export function replaceValue(text: string, target: JsonNode, value: unknown): string {
  return text.slice(0, target.start) + JSON.stringify(value) + text.slice(target.end);
}

/** Adds a property at the end of an object, in the style of what is already there. */
export function addProperty(text: string, obj: JsonNode, key: string, value: unknown): string {
  const eol = /\r\n|\r|\n/.exec(text)?.[0] ?? '\n';
  const unit = /[\r\n](\t| +)(?=")/.exec(text)?.[1] ?? '  ';
  const props = obj.props ?? [];
  const last = props[props.length - 1];
  const close = obj.end - 1;
  let tail = close;
  while (' \t\r\n'.includes(text[tail - 1])) tail -= 1;
  const oneLine = !!last && !BREAK.test(text.slice(obj.start, obj.end));
  const outer = lineIndent(text, obj.start);
  const indent = last && startsLine(text, last.keyStart) ? lineIndent(text, last.keyStart) : outer + unit;
  const entry = `${JSON.stringify(key)}: ${format(value, oneLine ? null : indent, unit, eol, key)}`;
  const added = (oneLine ? ' ' : eol + indent) + entry + (last && last.comma >= 0 ? ',' : '');
  let space = text.slice(tail, close);
  if (!oneLine && !BREAK.test(space)) space = eol + outer;
  let head = text.slice(0, tail);
  if (last && last.comma < 0) head = head.slice(0, last.node.end) + ',' + head.slice(last.node.end);
  return head + added + space + text.slice(close);
}
