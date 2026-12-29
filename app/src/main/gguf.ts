import * as fsp from 'node:fs/promises';

const CHUNK = 1 << 20;
const MAX_HEADER = 256 << 20;
const MAX_STRING = 8 << 20;
const MAX_ARRAY = 16_000_000;
const MAX_KV = 100_000;
const MAX_TENSORS = 1_000_000;
const MAX_DIMS = 4;
const KEEP_KEY = 256;
const KEEP_TEXT = 512;
const PER_LAYER_TABLE = 'per_layer_token_embd.weight';

const TYPES: Record<number, [number, number]> = {
  0: [1, 4], 1: [1, 2], 2: [32, 18], 3: [32, 20], 6: [32, 22], 7: [32, 24], 8: [32, 34], 9: [32, 36],
  10: [256, 84], 11: [256, 110], 12: [256, 144], 13: [256, 176], 14: [256, 210], 15: [256, 292],
  16: [256, 66], 17: [256, 74], 18: [256, 98], 19: [256, 50], 20: [32, 18], 21: [256, 110], 22: [256, 82], 23: [256, 136],
  24: [1, 1], 25: [1, 2], 26: [1, 4], 27: [1, 8], 28: [1, 8], 29: [256, 56], 30: [1, 2], 39: [32, 17],
};
const FIXED: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

export interface GgufInfo {
  arch: string;
  name: string;
  layers: number;
  context: number;
  experts: number;
  expertsUsed: number;
  splits: number;
  tensors: number;
  complete: boolean;
  bytes: number;
  tensorBytes: number;
  perLayerBytes: number;
}

export class GgufError extends Error {
  constructor(public readonly kind: 'foreign' | 'truncated' | 'invalid', message: string) {
    super(message);
  }
}

const invalid = (what: string) => new GgufError('invalid', `This GGUF file is damaged or not supported: ${what}.`);
const truncated = () => new GgufError('truncated', 'This GGUF file is cut off. Download it again.');

class Reader {
  private buf = Buffer.allocUnsafe(CHUNK);
  private at = 0;
  private end = 0;
  private base = 0;

  constructor(private fh: fsp.FileHandle, private size: number) {}

  get pos(): number {
    return this.base + this.at;
  }

  has(n: number): boolean {
    return this.end - this.at >= n;
  }

  async fill(n: number): Promise<void> {
    if (this.pos + n > this.size) throw truncated();
    if (this.pos + n > MAX_HEADER) throw invalid('its header is too large');
    this.buf.copy(this.buf, 0, this.at, this.end);
    this.base += this.at;
    this.end -= this.at;
    this.at = 0;
    while (this.end < n) {
      const { bytesRead } = await this.fh.read(this.buf, this.end, CHUNK - this.end, this.base + this.end);
      if (!bytesRead) throw truncated();
      this.end += bytesRead;
    }
  }

  async u32(): Promise<number> {
    if (!this.has(4)) await this.fill(4);
    this.at += 4;
    return this.buf.readUInt32LE(this.at - 4);
  }

  async u64(): Promise<number> {
    if (!this.has(8)) await this.fill(8);
    this.at += 8;
    return Number(this.buf.readBigUInt64LE(this.at - 8));
  }

  skip(n: number): void {
    if (this.pos + n > this.size) throw truncated();
    if (this.pos + n > MAX_HEADER) throw invalid('its header is too large');
    if (this.has(n)) this.at += n;
    else {
      this.base = this.pos + n;
      this.at = this.end = 0;
    }
  }

  async text(keep: number): Promise<{ text: string; length: number }> {
    const length = await this.u64();
    if (length > MAX_STRING) throw invalid('a text in its header is too long');
    const n = Math.min(length, keep);
    if (!this.has(n)) await this.fill(n);
    const text = this.buf.toString('utf8', this.at, this.at + n);
    this.skip(length);
    return { text, length };
  }

  async value(type: number, depth = 0): Promise<number | string | null> {
    if (type === 8) return (await this.text(KEEP_TEXT)).text;
    if (type === 9) {
      if (depth > 2) throw invalid('its lists are nested too deeply');
      const of = await this.u32();
      const n = await this.u64();
      if (n > MAX_ARRAY) throw invalid('a list in its header is too long');
      if (FIXED[of]) this.skip(FIXED[of] * n);
      else if (of === 8) {
        for (let i = 0; i < n; i++) {
          if (!this.has(8)) await this.fill(8);
          const length = Number(this.buf.readBigUInt64LE(this.at));
          if (length > MAX_STRING) throw invalid('a text in its header is too long');
          this.at += 8;
          this.skip(length);
        }
      } else for (let i = 0; i < n; i++) await this.value(of, depth + 1);
      return null;
    }
    const n = FIXED[type];
    if (!n) throw invalid(`unknown value type ${type}`);
    if (!this.has(n)) await this.fill(n);
    const o = this.at;
    this.at += n;
    if (type === 0) return this.buf.readUInt8(o);
    if (type === 1) return this.buf.readInt8(o);
    if (type === 2) return this.buf.readUInt16LE(o);
    if (type === 3) return this.buf.readInt16LE(o);
    if (type === 4) return this.buf.readUInt32LE(o);
    if (type === 5) return this.buf.readInt32LE(o);
    if (type === 10) return Number(this.buf.readBigUInt64LE(o));
    if (type === 11) return Number(this.buf.readBigInt64LE(o));
    return null;
  }
}

async function parse(fh: fsp.FileHandle, size: number): Promise<GgufInfo> {
  const r = new Reader(fh, size);
  if (size < 4 || (await r.u32()) !== 0x46554747) throw new GgufError('foreign', 'This is not a GGUF model file.');
  const version = await r.u32();
  if (version !== 2 && version !== 3) throw invalid(`GGUF version ${version} is not supported`);
  const tensors = await r.u64();
  const entries = await r.u64();
  if (tensors > MAX_TENSORS || entries > MAX_KV) throw invalid('its header does not make sense');

  const kv = new Map<string, number | string | null>();
  for (let i = 0; i < entries; i++) {
    const key = await r.text(KEEP_KEY);
    const v = await r.value(await r.u32());
    if (key.length <= KEEP_KEY && !kv.has(key.text)) kv.set(key.text, v);
  }
  const text = (k: string) => {
    const v = kv.get(k);
    return typeof v === 'string' ? v : '';
  };
  const count = (k: string) => {
    const v = kv.get(k);
    return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0;
  };
  const align = typeof kv.get('general.alignment') === 'number' ? (kv.get('general.alignment') as number) : 32;
  if (align < 1 || align > 1 << 20 || !Number.isInteger(Math.log2(align))) throw invalid('its alignment does not make sense');

  let tensorBytes = 0;
  let perLayerBytes = 0;
  const spans: [number, number][] = [];
  for (let i = 0; i < tensors; i++) {
    const name = await r.text(KEEP_KEY);
    if (name.length > KEEP_KEY) throw invalid('a tensor name is too long');
    const dims = await r.u32();
    if (dims < 1 || dims > MAX_DIMS) throw invalid(`a tensor has ${dims} dimensions`);
    const row = await r.u64();
    let elements = row;
    for (let d = 1; d < dims; d++) elements *= await r.u64();
    const type = TYPES[await r.u32()];
    const offset = await r.u64();
    if (!type) throw invalid('it uses an unknown tensor type');
    const bytes = (elements / type[0]) * type[1];
    if (!Number.isSafeInteger(elements) || !Number.isSafeInteger(offset + bytes)) throw invalid('a tensor is implausibly large');
    if (row % type[0] || offset % align) throw invalid('a tensor has an impossible shape or position');
    spans.push([offset, offset + bytes]);
    tensorBytes += bytes;
    if (name.text === PER_LAYER_TABLE) perLayerBytes += bytes;
  }
  const data = Math.ceil(r.pos / align) * align;
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let complete = true;
  spans.forEach(([start, end], i) => {
    if (i && start < spans[i - 1][1]) throw invalid('its tensors overlap');
    if (data + end > size) complete = false;
  });

  const arch = text('general.architecture');
  return {
    arch,
    name: text('general.name'),
    layers: count(`${arch}.block_count`),
    context: count(`${arch}.context_length`),
    experts: count(`${arch}.expert_count`),
    expertsUsed: count(`${arch}.expert_used_count`),
    splits: count('split.count'),
    tensors,
    complete,
    bytes: size,
    tensorBytes,
    perLayerBytes,
  };
}

export async function readGguf(file: string): Promise<GgufInfo> {
  if (!(await fsp.stat(file)).isFile()) throw new GgufError('foreign', 'This is not a GGUF model file.');
  const fh = await fsp.open(file, 'r');
  try {
    return await parse(fh, (await fh.stat()).size);
  } finally {
    await fh.close();
  }
}
