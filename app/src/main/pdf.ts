import * as crypto from 'crypto';
import * as zlib from 'zlib';

class Name {
  constructor(readonly v: string) {}
}
class Ref {
  constructor(readonly n: number, readonly g: number) {}
}
class Op {
  constructor(readonly v: string) {}
}
type Dict = Map<string, Val>;
interface Stream {
  dict: Dict;
  raw: Buffer;
  key: [number, number] | null;
}
type Val = null | boolean | number | Buffer | Name | Ref | Op | Val[] | Dict | Stream;

const isStream = (v: Val | undefined): v is Stream => !!v && typeof v === 'object' && 'raw' in v;
const isDict = (v: Val | undefined): v is Dict => v instanceof Map;
const SPACE = new Set([0, 9, 10, 12, 13, 32]);
const MARK = new Set([...'()<>[]{}/%'].map((c) => c.charCodeAt(0)));

class Reader {
  constructor(readonly b: Buffer, public p = 0, readonly end = b.length) {}

  skip(): void {
    while (this.p < this.end) {
      const c = this.b[this.p];
      if (SPACE.has(c)) this.p++;
      else if (c === 37) while (this.p < this.end && this.b[this.p] !== 10 && this.b[this.p] !== 13) this.p++;
      else break;
    }
  }

  word(): string {
    const s = this.p;
    while (this.p < this.end && !SPACE.has(this.b[this.p]) && !MARK.has(this.b[this.p])) this.p++;
    return this.b.toString('latin1', s, this.p);
  }

  value(refs = true): Val | undefined {
    this.skip();
    if (this.p >= this.end) return undefined;
    const c = this.b[this.p];
    if (c === 47) {
      this.p++;
      return new Name(this.word().replace(/#([0-9a-fA-F]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16))));
    }
    if (c === 40) return this.text();
    if (c === 60 && this.b[this.p + 1] === 60) {
      this.p += 2;
      const d: Dict = new Map();
      for (;;) {
        this.skip();
        if (this.p >= this.end) return d;
        if (this.b[this.p] === 62) {
          this.p += 2;
          return d;
        }
        const k = this.value(false);
        if (!(k instanceof Name)) {
          if (k === undefined) return d;
          continue;
        }
        const v = this.value(refs);
        if (v === undefined) return d;
        d.set(k.v, v);
      }
    }
    if (c === 60) {
      const e = this.b.indexOf(62, this.p);
      const stop = e < 0 ? this.end : e;
      const h = this.b.toString('latin1', this.p + 1, stop).replace(/[^0-9a-fA-F]/g, '');
      this.p = stop + 1;
      return Buffer.from(h.length % 2 ? `${h}0` : h, 'hex');
    }
    if (c === 91) {
      this.p++;
      const l: Val[] = [];
      for (;;) {
        this.skip();
        if (this.p >= this.end) return l;
        if (this.b[this.p] === 93) {
          this.p++;
          return l;
        }
        const v = this.value(refs);
        if (v === undefined) return l;
        l.push(v);
      }
    }
    if (MARK.has(c)) {
      this.p++;
      return new Op(String.fromCharCode(c));
    }
    const w = this.word();
    if (/^[+-]?(\d+\.?\d*|\.\d+)/.test(w)) {
      const n = parseFloat(w);
      if (refs && /^\d+$/.test(w)) {
        const back = this.p;
        this.skip();
        const g = this.word();
        if (/^\d+$/.test(g)) {
          this.skip();
          if (this.b[this.p] === 82 && (this.p + 1 >= this.end || SPACE.has(this.b[this.p + 1]) || MARK.has(this.b[this.p + 1]))) {
            this.p++;
            return new Ref(n, Number(g));
          }
        }
        this.p = back;
      }
      return n;
    }
    if (w === 'true') return true;
    if (w === 'false') return false;
    if (w === 'null') return null;
    if (!w) this.p++;
    return new Op(w);
  }

  text(): Buffer {
    const out: number[] = [];
    let deep = 1;
    this.p++;
    while (this.p < this.end) {
      let c = this.b[this.p++];
      if (c === 40) deep++;
      else if (c === 41 && --deep === 0) break;
      else if (c === 92) {
        c = this.b[this.p++];
        if (c >= 48 && c <= 55) {
          let n = c - 48;
          for (let i = 0; i < 2 && this.b[this.p] >= 48 && this.b[this.p] <= 55; i++) n = n * 8 + this.b[this.p++] - 48;
          out.push(n & 255);
          continue;
        }
        if (c === 13) {
          if (this.b[this.p] === 10) this.p++;
          continue;
        }
        if (c === 10) continue;
        c = c === 110 ? 10 : c === 114 ? 13 : c === 116 ? 9 : c === 98 ? 8 : c === 102 ? 12 : c;
      }
      out.push(c);
    }
    return Buffer.from(out);
  }
}

function unpack85(b: Buffer): Buffer {
  const out: number[] = [];
  let n = 0;
  let v = 0;
  for (const c of b) {
    if (c === 126) break;
    if (c === 122 && n === 0) out.push(0, 0, 0, 0);
    if (c < 33 || c > 117) continue;
    v = v * 85 + c - 33;
    if (++n === 5) {
      out.push((v / 16777216) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
      n = v = 0;
    }
  }
  if (n > 1) {
    for (let i = n; i < 5; i++) v = v * 85 + 84;
    out.push(...[(v / 16777216) & 255, (v >>> 16) & 255, (v >>> 8) & 255].slice(0, n - 1));
  }
  return Buffer.from(out);
}

function unLzw(b: Buffer, early: number): Buffer {
  const out: Buffer[] = [];
  let table: Buffer[] = [];
  const fresh = () => {
    table = Array.from({ length: 258 }, (_, i) => Buffer.from(i < 256 ? [i] : []));
  };
  fresh();
  let bits = 9;
  let acc = 0;
  let have = 0;
  let last: Buffer | null = null;
  for (const c of b) {
    acc = ((acc << 8) | c) & 0xffffff;
    have += 8;
    if (have < bits) continue;
    const code = (acc >>> (have - bits)) & ((1 << bits) - 1);
    have -= bits;
    if (code === 257) break;
    if (code === 256) {
      fresh();
      bits = 9;
      last = null;
      continue;
    }
    const now: Buffer | null = table[code] ?? (last ? Buffer.concat([last, last.subarray(0, 1)]) : null);
    if (!now) break;
    out.push(now);
    if (last && table.length < 4096) table.push(Buffer.concat([last, now.subarray(0, 1)]));
    last = now;
    const size = table.length + early;
    bits = size >= 2048 ? 12 : size >= 1024 ? 11 : size >= 512 ? 10 : 9;
  }
  return Buffer.concat(out);
}

function unFlate(b: Buffer): Buffer {
  const soft = { finishFlush: zlib.constants.Z_SYNC_FLUSH };
  try {
    return zlib.inflateSync(b, soft);
  } catch {
    try {
      return zlib.inflateRawSync(b.subarray(2), soft);
    } catch {
      return Buffer.alloc(0);
    }
  }
}

function unPredict(b: Buffer, kind: number, colors: number, bits: number, columns: number): Buffer {
  const bpp = Math.max(1, (colors * bits) >> 3);
  const row = (colors * bits * columns + 7) >> 3;
  if (kind === 2) {
    if (bits === 8) for (let i = 0; i < b.length; i++) if (i % row >= bpp) b[i] = (b[i] + b[i - bpp]) & 255;
    return b;
  }
  const rows = Math.floor((b.length + row) / (row + 1));
  const out = Buffer.alloc(rows * row);
  for (let y = 0; y < rows; y++) {
    const t = b[y * (row + 1)];
    for (let x = 0; x < row; x++) {
      const v = b[y * (row + 1) + 1 + x] ?? 0;
      const a = x >= bpp ? out[y * row + x - bpp] : 0;
      const u = y ? out[(y - 1) * row + x] : 0;
      const c = x >= bpp && y ? out[(y - 1) * row + x - bpp] : 0;
      const p = a + u - c;
      const [pa, pu, pc] = [Math.abs(p - a), Math.abs(p - u), Math.abs(p - c)];
      const add = t === 1 ? a : t === 2 ? u : t === 3 ? (a + u) >> 1 : t === 4 ? (pa <= pu && pa <= pc ? a : pu <= pc ? u : c) : 0;
      out[y * row + x] = (v + add) & 255;
    }
  }
  return out;
}

function rc4(key: Buffer, data: Buffer): Buffer {
  const s = Uint8Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) {
    j = (j + s[i] + key[i % key.length]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
  }
  const out = Buffer.alloc(data.length);
  for (let k = 0, i = 0, j = 0; k < data.length; k++) {
    i = (i + 1) & 255;
    j = (j + s[i]) & 255;
    [s[i], s[j]] = [s[j], s[i]];
    out[k] = data[k] ^ s[(s[i] + s[j]) & 255];
  }
  return out;
}

const FILL = Buffer.from('28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a', 'hex');
const md5 = (...b: Buffer[]) => crypto.createHash('md5').update(Buffer.concat(b)).digest();

const WIN: Record<number, number> = { 128: 0x20ac, 130: 0x201a, 131: 0x192, 132: 0x201e, 133: 0x2026, 134: 0x2020, 135: 0x2021, 136: 0x2c6, 137: 0x2030, 138: 0x160, 139: 0x2039, 140: 0x152, 142: 0x17d, 145: 0x2018, 146: 0x2019, 147: 0x201c, 148: 0x201d, 149: 0x2022, 150: 0x2013, 151: 0x2014, 152: 0x2dc, 153: 0x2122, 154: 0x161, 155: 0x203a, 156: 0x153, 158: 0x17e, 159: 0x178 };
const MAC = 'ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\uf8ffÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ';
const GLYPHS: Record<string, string> = {
  space: ' ', exclam: '!', quotedbl: '"', numbersign: '#', dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',', hyphen: '-', period: '.', slash: '/', zero: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', colon: ':', semicolon: ';', less: '<', equal: '=', greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\', bracketright: ']', asciicircum: '^', underscore: '_', grave: '`', braceleft: '{', bar: '|', braceright: '}', asciitilde: '~', quoteleft: '‘', quoteright: '’', quotedblleft: '“', quotedblright: '”', quotesinglbase: '‚', quotedblbase: '„', endash: '–', emdash: '—', bullet: '•', ellipsis: '…', dagger: '†', daggerdbl: '‡', fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl', germandbls: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', oslash: 'ø', Oslash: 'Ø', aring: 'å', Aring: 'Å', eth: 'ð', Eth: 'Ð', thorn: 'þ', Thorn: 'Þ', dotlessi: 'ı', lslash: 'ł', Lslash: 'Ł', Euro: '€', sterling: '£', yen: '¥', cent: '¢', section: '§', paragraph: '¶', copyright: '©', registered: '®', trademark: '™', degree: '°', plusminus: '±', multiply: '×', divide: '÷', minus: '−', mu: 'µ', guillemotleft: '«', guillemotright: '»', guilsinglleft: '‹', guilsinglright: '›', periodcentered: '·', exclamdown: '¡', questiondown: '¿', ordfeminine: 'ª', ordmasculine: 'º', onehalf: '½', onequarter: '¼', threequarters: '¾', onesuperior: '¹', twosuperior: '²', threesuperior: '³', logicalnot: '¬', brokenbar: '¦', currency: '¤', macron: '¯', acute: '´', dieresis: '¨', cedilla: '¸', nbspace: ' ', sfthyphen: '-', alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', epsilon1: 'ϵ', zeta: 'ζ', eta: 'η', theta: 'θ', iota: 'ι', kappa: 'κ', lambda: 'λ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', phi1: 'ϕ', chi: 'χ', psi: 'ψ', omega: 'ω', Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω', infinity: '∞', lessequal: '≤', greaterequal: '≥', notequal: '≠', approxequal: '≈', arrowright: '→', arrowleft: '←', arrowdblright: '⇒', element: '∈', summation: '∑', product: '∏', integral: '∫', partialdiff: '∂', nabla: '∇', radical: '√', similar: '∼', equivalence: '≡', asteriskmath: '∗', check: '✓',
};
const ACCENTS: Record<string, string> = { grave: '\u0300', acute: '\u0301', circumflex: '\u0302', tilde: '\u0303', macron: '\u0304', breve: '\u0306', dotaccent: '\u0307', dieresis: '\u0308', ring: '\u030a', hungarumlaut: '\u030b', caron: '\u030c', cedilla: '\u0327', commaaccent: '\u0327', ogonek: '\u0328' };

function glyph(name: string): string {
  const base = name.split('.')[0];
  if (GLYPHS[base]) return GLYPHS[base];
  if (/^[A-Za-z]$/.test(base)) return base;
  const u = /^uni([0-9A-Fa-f]{4})/.exec(base) ?? /^u([0-9A-Fa-f]{4,6})$/.exec(base);
  if (u) return String.fromCodePoint(parseInt(u[1], 16));
  const a = /^([A-Za-z])([a-z]+)$/.exec(base);
  if (a && ACCENTS[a[2]]) return (a[1] + ACCENTS[a[2]]).normalize('NFC');
  if (base.includes('_')) return base.split('_').map(glyph).join('');
  return '';
}

interface Font {
  wide: boolean;
  map: Map<number, string> | null;
  chars: string[];
  widths: Map<number, number>;
  normal: number;
  scale: number;
}
type Matrix = [number, number, number, number, number, number];
const mul = (a: Matrix, b: Matrix): Matrix => [a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3], a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3], a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5]];
const utf16 = (b: Buffer): string => {
  let s = '';
  for (let i = 0; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i] << 8) | b[i + 1]);
  return s;
};
const code = (b: Buffer): number => b.reduce((a, c) => a * 256 + c, 0);

class Doc {
  private at = new Map<number, number>();
  private packed = new Map<number, [number, number]>();
  private seen = new Map<number, Val>();
  private boxes = new Map<number, Map<number, Val>>();
  private fonts = new Map<Dict, Font>();
  private key: Buffer | null = null;
  private aes = false;
  private whole = false;
  root: Dict | null = null;
  locked = false;

  constructor(readonly b: Buffer) {
    const s = b.toString('latin1');
    for (const m of s.matchAll(/(?:^|[\s>])(\d+)[ \t\r\n]+(\d+)[ \t\r\n]+obj\b/g)) this.at.set(Number(m[1]), m.index! + m[0].length);
    let lock: Val | undefined;
    let id: Val | undefined;
    const take = (d: Dict) => {
      if (d.has('Root')) this.root = (this.get(d.get('Root')) as Dict) ?? this.root;
      lock ??= d.get('Encrypt');
      id ??= d.get('ID');
    };
    const heads: Dict[] = [];
    for (const m of s.matchAll(/\btrailer\b/g)) {
      const d = new Reader(b, m.index! + 7).value();
      if (isDict(d)) heads.push(d);
    }
    const streams: Stream[] = [];
    for (const m of s.matchAll(/\/(XRef|ObjStm)\b/g)) {
      const from = s.lastIndexOf('obj', m.index);
      const n = /(\d+)\s+\d+\s+$/.exec(s.slice(Math.max(0, from - 30), from))?.[1];
      const v = n ? this.get(new Ref(Number(n), 0)) : null;
      if (!isStream(v)) continue;
      if (m[1] === 'XRef') heads.push(v.dict);
      else {
        streams.push(v);
        (v as Stream & { n?: number }).n = Number(n);
      }
    }
    for (const d of heads) {
      lock ??= d.get('Encrypt');
      id ??= d.get('ID');
    }
    if (lock) this.unlock(this.get(lock), this.get(id));
    for (const v of streams) {
      const n = (v as Stream & { n?: number }).n!;
      const count = Number(this.get(v.dict.get('N')) ?? 0);
      const r = new Reader(this.data(v));
      for (let i = 0; i < count; i++) {
        const k = r.value(false);
        const off = r.value(false);
        if (typeof k !== 'number' || typeof off !== 'number') break;
        const old = this.at.get(k);
        if (old === undefined || old < (this.at.get(n) ?? 0)) {
          this.packed.set(k, [n, off]);
          this.at.delete(k);
        }
      }
    }
    this.seen.clear();
    heads.forEach(take);
    if (!this.root || !this.root.has('Pages')) {
      for (const k of [...this.at.keys(), ...this.packed.keys()]) {
        const d = this.get(new Ref(k, 0));
        if (isDict(d) && this.name(d.get('Type')) === 'Catalog') this.root = d;
      }
    }
  }

  private unlock(e: Val | undefined, ids: Val | undefined): void {
    if (!isDict(e)) return;
    const v = Number(e.get('V') ?? 0);
    const r = Number(e.get('R') ?? 2);
    const cf = this.get(e.get('CF'));
    const std = isDict(cf) ? this.get(cf.get('StdCF')) : null;
    const how = isDict(std) ? this.name(std.get('CFM')) : '';
    this.aes = how === 'AESV2' || how === 'AESV3';
    this.whole = v >= 5;
    const [O, U, UE] = ['O', 'U', 'UE'].map((k) => this.get(e.get(k)) as Buffer);
    if (v >= 5 && Buffer.isBuffer(U) && Buffer.isBuffer(UE)) {
      const hash = (salt: Buffer): Buffer => {
        let k = crypto.createHash('sha256').update(salt).digest();
        if (r < 6) return k;
        for (let i = 0; ; i++) {
          const one = Buffer.concat(Array.from({ length: 64 }, () => k));
          const c = crypto.createCipheriv('aes-128-cbc', k.subarray(0, 16), k.subarray(16, 32)).setAutoPadding(false);
          const x = Buffer.concat([c.update(one), c.final()]);
          const mod = x.subarray(0, 16).reduce((a, q) => a + q, 0) % 3;
          k = crypto.createHash(['sha256', 'sha384', 'sha512'][mod]).update(x).digest();
          if (i >= 63 && x[x.length - 1] <= i - 31) break;
        }
        return k.subarray(0, 32);
      };
      if (!hash(U.subarray(32, 40)).equals(U.subarray(0, 32))) {
        this.locked = true;
        return;
      }
      const d = crypto.createDecipheriv('aes-256-cbc', hash(U.subarray(40, 48)), Buffer.alloc(16)).setAutoPadding(false);
      this.key = Buffer.concat([d.update(UE), d.final()]);
      return;
    }
    const len = v === 1 ? 5 : Math.min(16, Number(e.get('Length') ?? 40) >> 3) || (this.aes ? 16 : 5);
    const size = this.aes ? 16 : len;
    const P = Buffer.alloc(4);
    P.writeInt32LE(Number(e.get('P') ?? 0) | 0);
    const first = Array.isArray(ids) ? this.get(ids[0]) : null;
    const id = Buffer.isBuffer(first) ? first : Buffer.alloc(0);
    let k = md5(FILL, O.subarray(0, 32), P, id, r >= 4 && e.get('EncryptMetadata') === false ? Buffer.alloc(4, 255) : Buffer.alloc(0));
    if (r >= 3) for (let i = 0; i < 50; i++) k = md5(k.subarray(0, size));
    k = k.subarray(0, size);
    let test = r >= 3 ? rc4(k, md5(FILL, id)) : rc4(k, FILL);
    if (r >= 3) for (let i = 1; i < 20; i++) test = rc4(Buffer.from(k.map((x) => x ^ i)), test);
    this.locked = !test.subarray(0, 16).equals(U.subarray(0, 16));
    this.key = k;
  }

  private open(b: Buffer, id: [number, number]): Buffer {
    if (!this.key || this.locked) return b;
    let k = this.key;
    if (!this.whole) {
      const [n, g] = id;
      const tail = Buffer.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, g & 255, (g >> 8) & 255]);
      k = md5(k, tail, this.aes ? Buffer.from('sAlT') : Buffer.alloc(0)).subarray(0, Math.min(16, k.length + 5));
    }
    if (!this.aes) return rc4(k, b);
    if (b.length < 32) return Buffer.alloc(0);
    const d = crypto.createDecipheriv(k.length === 32 ? 'aes-256-cbc' : 'aes-128-cbc', k, b.subarray(0, 16)).setAutoPadding(false);
    const out = d.update(b.subarray(16, b.length - (b.length % 16)));
    const pad = out[out.length - 1];
    return pad >= 1 && pad <= 16 ? out.subarray(0, out.length - pad) : out;
  }

  name(v: Val | undefined): string {
    const x = this.get(v);
    return x instanceof Name ? x.v : '';
  }

  get(v: Val | undefined): Val | undefined {
    for (let i = 0; v instanceof Ref && i < 20; i++) v = this.load(v.n);
    return v;
  }

  private load(n: number): Val | undefined {
    if (this.seen.has(n)) return this.seen.get(n);
    this.seen.set(n, null);
    let v: Val | undefined = null;
    const box = this.packed.get(n);
    if (box) {
      const s = this.get(new Ref(box[0], 0));
      if (isStream(s)) {
        let all = this.boxes.get(box[0]);
        if (!all) this.boxes.set(box[0], (all = new Map()));
        const b = this.data(s);
        v = new Reader(b, Number(this.get(s.dict.get('First')) ?? 0) + box[1]).value() ?? null;
      }
    } else if (this.at.has(n)) {
      const r = new Reader(this.b, this.at.get(n)!);
      v = r.value() ?? null;
      if (isDict(v)) {
        r.skip();
        if (this.b.toString('latin1', r.p, r.p + 6) === 'stream') {
          let from = r.p + 6;
          if (this.b[from] === 13) from++;
          if (this.b[from] === 10) from++;
          const len = this.get(v.get('Length'));
          let to = typeof len === 'number' ? from + len : -1;
          if (to < 0 || to > this.b.length || !/^\s*endstream/.test(this.b.toString('latin1', to, to + 14))) {
            to = this.b.indexOf('endstream', from);
            if (to < 0) to = this.b.length;
          }
          v = { dict: v, raw: this.b.subarray(from, to), key: [n, 0] };
        }
      }
    }
    this.seen.set(n, v ?? null);
    return v;
  }

  data(s: Stream): Buffer {
    const list = (v: Val | undefined): Val[] => {
      const x = this.get(v);
      return Array.isArray(x) ? x : x === undefined || x === null ? [] : [x];
    };
    let b = s.raw;
    if (s.key && this.name(s.dict.get('Type')) !== 'XRef') b = this.open(b, s.key);
    const how = list(s.dict.get('Filter') ?? s.dict.get('F')).map((f) => this.name(f));
    const parms = list(s.dict.get('DecodeParms') ?? s.dict.get('DP')).map((p) => this.get(p));
    how.forEach((f, i) => {
      const p = parms[i];
      const num = (k: string, d: number) => (isDict(p) ? Number(this.get(p.get(k)) ?? d) : d);
      if (f === 'FlateDecode' || f === 'Fl') b = unFlate(b);
      else if (f === 'LZWDecode' || f === 'LZW') b = unLzw(b, num('EarlyChange', 1));
      else if (f === 'ASCII85Decode' || f === 'A85') b = unpack85(b);
      else if (f === 'ASCIIHexDecode' || f === 'AHx') b = Buffer.from(b.toString('latin1').split('>')[0].replace(/[^0-9a-fA-F]/g, ''), 'hex');
      else if (f !== 'Crypt') b = Buffer.alloc(0);
      const kind = num('Predictor', 1);
      if (kind > 1 && /Decode$/.test(f)) b = unPredict(b, kind, num('Colors', 1), num('BitsPerComponent', 8), num('Columns', 1));
    });
    return b;
  }

  private codes(s: Stream): Map<number, string> {
    const map = new Map<number, string>();
    const r = new Reader(this.data(s));
    let args: Val[] = [];
    for (let v = r.value(false); v !== undefined; v = r.value(false)) {
      if (!(v instanceof Op)) {
        args.push(v);
        continue;
      }
      if (v.v === 'endbfchar') for (let i = 0; i + 1 < args.length; i += 2) map.set(code(args[i] as Buffer), Buffer.isBuffer(args[i + 1]) ? utf16(args[i + 1] as Buffer) : '');
      if (v.v === 'endbfrange') {
        for (let i = 0; i + 2 < args.length; i += 3) {
          const [a, z, to] = [code(args[i] as Buffer), code(args[i + 1] as Buffer), args[i + 2]];
          for (let c = a; c <= z && c - a < 65536; c++) {
            if (Array.isArray(to)) {
              const t = to[c - a];
              if (Buffer.isBuffer(t)) map.set(c, utf16(t));
            } else if (Buffer.isBuffer(to)) {
              const t = utf16(to);
              map.set(c, t.slice(0, -1) + String.fromCharCode(t.charCodeAt(t.length - 1) + c - a));
            }
          }
        }
      }
      args = [];
    }
    return map;
  }

  font(d: Dict): Font {
    const have = this.fonts.get(d);
    if (have) return have;
    const wide = this.name(d.get('Subtype')) === 'Type0';
    const tu = this.get(d.get('ToUnicode'));
    const map = isStream(tu) ? this.codes(tu) : null;
    const widths = new Map<number, number>();
    const f: Font = { wide, map, chars: [], widths, normal: wide ? 1000 : 500, scale: 0.001 };
    if (wide) {
      const kid = this.get((this.get(d.get('DescendantFonts')) as Val[] | undefined)?.[0]);
      if (isDict(kid)) {
        f.normal = Number(this.get(kid.get('DW')) ?? 1000);
        const w = this.get(kid.get('W'));
        if (Array.isArray(w)) {
          for (let i = 0; i < w.length; ) {
            const a = Number(this.get(w[i]));
            const n = this.get(w[i + 1]);
            if (Array.isArray(n)) {
              n.forEach((x, k) => widths.set(a + k, Number(this.get(x))));
              i += 2;
            } else {
              for (let c = a; c <= Number(n) && c - a < 65536; c++) widths.set(c, Number(this.get(w[i + 2])));
              i += 3;
            }
          }
        }
      }
    } else {
      const first = Number(this.get(d.get('FirstChar')) ?? 0);
      const w = this.get(d.get('Widths'));
      if (Array.isArray(w)) w.forEach((x, i) => widths.set(first + i, Number(this.get(x))));
      if (this.name(d.get('Subtype')) === 'Type3') {
        const m = this.get(d.get('FontMatrix'));
        if (Array.isArray(m)) f.scale = Math.abs(Number(this.get(m[0]))) || 0.001;
      }
      const enc = this.get(d.get('Encoding'));
      const base = enc instanceof Name ? enc.v : isDict(enc) ? this.name(enc.get('BaseEncoding')) : '';
      for (let c = 0; c < 256; c++) f.chars[c] = c < 32 ? '' : c < 127 ? String.fromCharCode(c) : base === 'MacRomanEncoding' && c >= 128 ? MAC[c - 128] ?? '' : String.fromCharCode(WIN[c] ?? c);
      if (/Dingbats/i.test(this.name(d.get('BaseFont')))) for (let c = 33; c < 256; c++) f.chars[c] = c === 110 ? '■' : c === 51 || c === 52 ? '✓' : c >= 53 && c <= 56 ? '✗' : '•';
      const diff = isDict(enc) ? this.get(enc.get('Differences')) : null;
      if (Array.isArray(diff)) {
        let c = 0;
        for (const x of diff) {
          const v = this.get(x);
          if (typeof v === 'number') c = v;
          else if (v instanceof Name) {
            const g = glyph(v.v);
            if (g) f.chars[c] = g;
            c++;
          }
        }
      }
    }
    this.fonts.set(d, f);
    return f;
  }

  pages(): Dict[] {
    const out: Dict[] = [];
    const been = new Set<Dict>();
    const walk = (v: Val | undefined, from: Dict | null, deep: number) => {
      const d = this.get(v);
      if (!isDict(d) || been.has(d) || deep > 60) return;
      been.add(d);
      if (from && !d.has('Resources') && from.has('Resources')) d.set('Resources', from.get('Resources')!);
      const kids = this.get(d.get('Kids'));
      if (Array.isArray(kids)) kids.forEach((k) => walk(k, d, deep + 1));
      else out.push(d);
    };
    if (this.root) walk(this.root.get('Pages'), null, 0);
    if (!out.length) {
      for (const k of [...this.at.keys(), ...this.packed.keys()].sort((a, b) => a - b)) {
        const d = this.get(new Ref(k, 0));
        if (isDict(d) && this.name(d.get('Type')) === 'Page') out.push(d);
      }
    }
    return out;
  }

  text(page: Dict): string {
    const c = this.get(page.get('Contents'));
    const parts = (Array.isArray(c) ? c : [c]).map((x) => this.get(x)).filter(isStream).map((s) => this.data(s));
    const pen = new Pen();
    this.run(Buffer.concat(parts.flatMap((p) => [p, Buffer.from('\n')])), this.get(page.get('Resources')), pen, [1, 0, 0, 1, 0, 0], 0);
    const notes = this.get(page.get('Annots'));
    const fields = (Array.isArray(notes) ? notes : [])
      .map((n) => this.get(n))
      .filter((n): n is Dict => isDict(n) && this.name(n.get('Subtype')) === 'Widget')
      .map((n) => {
        const up = this.get(n.get('Parent'));
        const pick = (k: string) => this.get(n.get(k)) ?? (isDict(up) ? this.get(up.get(k)) : undefined);
        const str = (v: Val | undefined) => (Buffer.isBuffer(v) ? (v[0] === 254 && v[1] === 255 ? utf16(v.subarray(2)) : v.toString('latin1')) : v instanceof Name ? v.v : '');
        const [t, v] = [str(pick('T')), str(pick('V'))];
        return v && v !== 'Off' ? `${t}: ${v}` : '';
      })
      .filter(Boolean);
    return [pen.done(), ...fields].filter(Boolean).join('\n');
  }

  private run(b: Buffer, res: Val | undefined, pen: Pen, ctm: Matrix, deep: number): void {
    const from = (kind: string, key: string): Val | undefined => {
      const all = isDict(res) ? this.get(res.get(kind)) : null;
      return isDict(all) ? this.get(all.get(key)) : undefined;
    };
    const r = new Reader(b);
    const kept: [Matrix, Font | null, number, number, number, number, number][] = [];
    let font: Font | null = null;
    let [size, gap, word, wide, lead, rise] = [1, 0, 0, 1, 0, 0];
    let tm: Matrix = [1, 0, 0, 1, 0, 0];
    let line: Matrix = tm;
    let a: Val[] = [];
    const num = (i: number) => (typeof a[i] === 'number' ? (a[i] as number) : 0);
    const move = (x: number, y: number) => {
      line = mul([1, 0, 0, 1, x, y], line);
      tm = line;
    };
    const show = (s: Buffer) => {
      if (!font) return;
      const step = font.wide ? 2 : 1;
      for (let i = 0; i + step <= s.length; i += step) {
        const c = font.wide ? (s[i] << 8) | s[i + 1] : s[i];
        const t = font.map?.get(c) ?? (font.wide ? '' : font.chars[c] ?? '');
        const w = ((font.widths.get(c) ?? font.normal) * font.scale * size + gap + (step === 1 && c === 32 ? word : 0)) * wide;
        const at = mul([size * wide, 0, 0, size, 0, rise], mul(tm, ctm));
        tm = mul([1, 0, 0, 1, w, 0], tm);
        const to = mul(tm, ctm);
        pen.put(t, at[4], at[5], to[4], to[5], Math.hypot(at[2], at[3]) || 1);
      }
    };
    for (let v = r.value(false); v !== undefined; v = r.value(false)) {
      if (!(v instanceof Op)) {
        a.push(v);
        if (a.length > 200) a = a.slice(-20);
        continue;
      }
      switch (v.v) {
        case 'q': kept.push([ctm, font, size, gap, word, wide, lead]); break;
        case 'Q': if (kept.length) [ctm, font, size, gap, word, wide, lead] = kept.pop()!; break;
        case 'cm': ctm = mul(a.slice(-6).map(Number) as Matrix, ctm); break;
        case 'BT': tm = line = [1, 0, 0, 1, 0, 0]; break;
        case 'Tf': {
          const f = a[0] instanceof Name ? from('Font', (a[0] as Name).v) : null;
          font = isDict(f) ? this.font(f) : font;
          size = num(1);
          break;
        }
        case 'Tc': gap = num(0); break;
        case 'Tw': word = num(0); break;
        case 'Tz': wide = num(0) / 100; break;
        case 'TL': lead = num(0); break;
        case 'Ts': rise = num(0); break;
        case 'Td': move(num(0), num(1)); break;
        case 'TD': lead = -num(1); move(num(0), num(1)); break;
        case 'Tm': tm = line = a.slice(-6).map(Number) as Matrix; break;
        case 'T*': move(0, -lead); break;
        case 'Tj': if (Buffer.isBuffer(a[0])) show(a[0]); break;
        case "'": move(0, -lead); if (Buffer.isBuffer(a[0])) show(a[0]); break;
        case '"': word = num(0); gap = num(1); move(0, -lead); if (Buffer.isBuffer(a[2])) show(a[2]); break;
        case 'TJ':
          for (const x of Array.isArray(a[0]) ? a[0] : []) {
            if (typeof x === 'number') tm = mul([1, 0, 0, 1, (-x / 1000) * size * wide, 0], tm);
            else if (Buffer.isBuffer(x)) show(x);
          }
          break;
        case 'Do': {
          const x = a[0] instanceof Name ? from('XObject', (a[0] as Name).v) : null;
          if (isStream(x) && this.name(x.dict.get('Subtype')) === 'Form' && deep < 12) {
            const m = this.get(x.dict.get('Matrix'));
            this.run(this.data(x), this.get(x.dict.get('Resources')) ?? res, pen, Array.isArray(m) ? mul(m.map((q) => Number(this.get(q))) as Matrix, ctm) : ctm, deep + 1);
          }
          break;
        }
        case 'BI': {
          const e = /\sEI(?=\s)/.exec(b.toString('latin1', r.p));
          r.p = e ? r.p + e.index + 3 : b.length;
          break;
        }
      }
      a = [];
    }
  }
}

class Pen {
  private lines: { y: number; x: number; size: number; text: string }[] = [];
  private x = 0;
  private y = 0;
  private size = 1;
  private fresh = true;

  put(t: string, x: number, y: number, x2: number, y2: number, size: number): void {
    const now = this.lines[this.lines.length - 1];
    const level = Math.abs(y - this.y) < 0.45 * Math.max(size, this.size);
    if (this.fresh || !now || !level || x < this.x - 2.5 * size) {
      const old = !this.fresh && t.trim() ? this.lines.slice(-60).reverse().find((l) => Math.abs(l.y - y) < 0.25 * size && x > l.x - 0.3 * size) : undefined;
      if (old && old !== now) {
        this.lines.splice(this.lines.indexOf(old), 1);
        this.lines.push(old);
        if (!/\s$/.test(old.text)) old.text += '\t';
        old.x = x2;
        old.text += t;
      } else this.lines.push({ y, x: x2, size, text: t });
    } else {
      const hole = x - this.x;
      if (t !== ' ' && hole > 1.6 * size) now.text = `${now.text.trimEnd()}\t`;
      else if (t !== ' ' && hole > 0.17 * size && !/\s$/.test(now.text)) now.text += ' ';
      now.text += t;
      now.x = x2;
    }
    [this.x, this.y, this.size, this.fresh] = [x2, y2, size, false];
  }

  done(): string {
    const out: string[] = [];
    let last: { y: number; size: number } | null = null;
    for (const l of this.lines) {
      const t = l.text.replace(/[^\S\t]+/g, ' ').trim();
      if (!t) continue;
      if (last && last.y - l.y > 2.1 * Math.max(l.size, last.size)) out.push('');
      out.push(t);
      last = l;
    }
    return out.join('\n');
  }
}

export interface PdfText {
  text: string;
  pages: number;
  locked: boolean;
  readable: boolean;
}

export function pdfText(b: Buffer): PdfText {
  const doc = new Doc(b);
  const pages = doc.pages();
  if (doc.locked) return { text: '', pages: pages.length, locked: true, readable: true };
  const texts = pages.map((p) => {
    try {
      return doc.text(p);
    } catch {
      return '';
    }
  });
  const any = texts.some((t) => t.trim());
  const text = !any ? '' : texts.length === 1 ? texts[0] : texts.map((t, i) => `## Page ${i + 1}\n${t || '(no text on this page)'}`).join('\n\n');
  return { text: text.trim(), pages: pages.length, locked: false, readable: pages.length > 0 };
}
