import { net } from 'electron';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { VARIANTS, type FileSpec, type VariantSpec } from './downloads';

const HUB = 'https://huggingface.co';

const suffix = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);

export function hfModelId(repo: string): string {
  if (!/^[\w-][\w.-]*\/[\w-][\w.-]*$/.test(repo) || repo.length > 193 || repo.includes('..')) throw new Error('Enter a Hugging Face repository like owner/model.');
  const name = repo.toLowerCase();
  return 'hf-' + name.replace('/', '-').slice(0, 60) + '-' + suffix(name);
}

async function getJson<T>(url: string): Promise<T> {
  const r = await net.fetch(url, { headers: { 'User-Agent': 'LocalMaxxer', Accept: 'application/json' }, credentials: 'omit' });
  if (!r.ok) throw new Error(`Hugging Face answered ${r.status} for ${url.replace(HUB, '')}`);
  return (await r.json()) as T;
}

export interface HubSearchHit {
  repo: string;
  downloads: number;
  likes: number;
  updated: string;
}

export async function hubSearch(q: string, limit = 24): Promise<HubSearchHit[]> {
  const u = `${HUB}/api/models?search=${encodeURIComponent(q)}&filter=gguf&sort=downloads&direction=-1&limit=${limit}`;
  const rows = await getJson<{ id: string; downloads?: number; likes?: number; lastModified?: string }[]>(u);
  return rows.map((r) => ({ repo: r.id, downloads: r.downloads ?? 0, likes: r.likes ?? 0, updated: r.lastModified ?? '' }));
}

interface TreeEntry {
  type: string;
  path: string;
  size: number;
  lfs?: { oid: string; size: number };
}

export interface RepoListing {
  repo: string;
  sha: string;
  files: FileSpec[];
}

export async function repoListing(repo: string): Promise<RepoListing> {
  const info = await getJson<{ sha?: string }>(`${HUB}/api/models/${repo}`);
  if (!info.sha || !/^[0-9a-f]{40}$/.test(info.sha)) throw new Error(`Could not read ${repo}`);
  const tree = await getJson<TreeEntry[]>(`${HUB}/api/models/${repo}/tree/${info.sha}?recursive=true`);
  const files = tree.filter((t) => t.type === 'file' && t.lfs?.oid && /^[0-9a-f]{64}$/.test(t.lfs.oid)).map((t) => ({ path: t.path, bytes: t.lfs!.size, sha256: t.lfs!.oid }));
  return { repo, sha: info.sha, files };
}

const QUANT = /(UD-)?(IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-8]_K(?:_XL|_XXL|_L|_M|_S)?|Q[4-8]_[01]|Q8_K_XL|TQ[12]_0|MXFP4(?:_MOE)?|BF16|F16|F32)(?=[-_.]|$)/i;

function bitsOf(q: string): number {
  const u = q.toUpperCase();
  if (u.includes('F32')) return 32;
  if (u.includes('BF16') || u === 'F16' || u.endsWith('-F16')) return 16;
  const m = /Q(\d)|IQ(\d)|TQ(\d)/.exec(u);
  if (u.includes('MXFP4')) return 4;
  return m ? Number(m[1] ?? m[2] ?? m[3]) : 0;
}

export function friendly(quant: string): string {
  const b = bitsOf(quant);
  const q = quant.toUpperCase();
  if (q.includes('F32')) return 'Full precision (F32)';
  if (q.includes('BF16')) return 'Original weights (BF16)';
  if (q === 'F16' || q.endsWith('-F16')) return 'Original weights (F16)';
  return `${b}-bit · ${q}`;
}

const HELPER = /(^|\/)(mtp|dflash|draft|eagle|mmproj|imatrix)[-_/.]|(^|[-_/])(mtp|dflash|mmproj|imatrix)([-_.]|$)/i;

export function quantVariants(model: string, l: RepoListing): VariantSpec[] {
  const author = l.repo.split('/')[0];
  const custom = model.startsWith('hf-');
  const groups = new Map<string, { q: string; files: FileSpec[] }>();
  for (const f of l.files) {
    const name = f.path.split('/').pop() ?? f.path;
    if (!/\.gguf$/i.test(name) || HELPER.test(f.path) || !Number.isSafeInteger(f.bytes) || f.bytes <= 0) continue;
    if (/[\\:*?"<>|\x00-\x1f]/.test(f.path) || f.path.split('/').some((s) => !s || s === '.' || s === '..')) continue;
    if (/^(con|prn|aux|nul|com\d|lpt\d)\./i.test(name)) continue;
    const stem = f.path.replace(/-\d{5}-of-(\d{5})\.gguf$/i, '-of-$1').replace(/\.gguf$/i, '');
    const m = QUANT.exec(stem.split('/').pop() ?? stem);
    if (!m && !custom) continue;
    const q = m ? m[0].toUpperCase() : 'GGUF';
    const g = groups.get(stem) ?? { q, files: [] };
    g.files.push(f);
    groups.set(stem, g);
  }
  const seen = new Set<string>();
  const out: VariantSpec[] = [];
  for (const [stem, { q, files }] of groups) {
    if (!custom && seen.has(q)) continue;
    const use = files.sort((a, b) => a.path.localeCompare(b.path));
    const split = /-\d{5}-of-(\d{5})\.gguf$/i.exec(use[0].path);
    if (!split && use.length !== 1) continue;
    if (split && (use.length !== Number(split[1]) || use.some((f, i) => !f.path.toLowerCase().endsWith('-' + String(i + 1).padStart(5, '0') + '-of-' + split[1] + '.gguf')))) continue;
    seen.add(q);
    const bytes = use.reduce((s, f) => s + f.bytes, 0);
    if (custom) {
      const dir = q + '-' + suffix(stem);
      const label = q === 'GGUF' ? 'GGUF' : friendly(q);
      out.push({ model, id: dir, label, note: use[0].path, repo: l.repo, revision: l.sha, dir, files: use });
      continue;
    }
    const dir = `${author}-${q}`.replace(/[^A-Za-z0-9._-]/g, '_');
    const known = VARIANTS.find((v) => v.model === model && v.dir === dir);
    out.push(known ? { ...known, label: friendly(q) } : { model, id: dir, label: friendly(q), note: `${q} from ${author} · ${(bytes / 1e9).toFixed(1)} GB`, repo: l.repo, revision: l.sha, dir, files: use });
  }
  return out.sort((a, b) => a.files.reduce((s, f) => s + f.bytes, 0) - b.files.reduce((s, f) => s + f.bytes, 0));
}
export interface GgufProbe {
  arch: string;
  maxLoops?: number;
  name: string;
  experts: number;
  used: number;
  layers: number;
  context: number;
  moe: boolean;
  runs: boolean;
}

const RUNNABLE = new Set(['qwen4exp', 'lfm2moe']);
const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };

class Reader {
  o = 0;
  constructor(private b: Buffer) {}
  need(n: number) {
    if (this.o + n > this.b.length) throw new RangeError('more');
  }
  u32() {
    this.need(4);
    const v = this.b.readUInt32LE(this.o);
    this.o += 4;
    return v;
  }
  u64() {
    this.need(8);
    const v = Number(this.b.readBigUInt64LE(this.o));
    this.o += 8;
    return v;
  }
  str(n = this.u64()) {
    this.need(n);
    const s = this.b.toString('utf8', this.o, this.o + n);
    this.o += n;
    return s;
  }
  value(t: number): unknown {
    if (t === 8) return this.str();
    if (t === 9) {
      const et = this.u32();
      const n = this.u64();
      if (et === 8) {
        for (let i = 0; i < n; i++) this.str();
      } else {
        const sz = sizes[et] ?? 0;
        this.need(sz * n);
        this.o += sz * n;
      }
      return null;
    }
    const sz = sizes[t];
    if (!sz) throw new Error(`bad GGUF type ${t}`);
    this.need(sz);
    let v: number;
    if (t === 4) v = this.b.readUInt32LE(this.o);
    else if (t === 5) v = this.b.readInt32LE(this.o);
    else if (t === 10 || t === 11) v = Number(this.b.readBigUInt64LE(this.o));
    else if (t === 6) v = this.b.readFloatLE(this.o);
    else if (t === 12) v = this.b.readDoubleLE(this.o);
    else if (t === 2) v = this.b.readUInt16LE(this.o);
    else if (t === 3) v = this.b.readInt16LE(this.o);
    else v = this.b[this.o];
    this.o += sz;
    return v;
  }
}

function parseHeader(b: Buffer): GgufProbe | 'more' {
  if (b.length < 24) return 'more';
  if (b.toString('latin1', 0, 4) !== 'GGUF') throw new Error('not a GGUF file');
  const r = new Reader(b);
  r.o = 8;
  try {
    r.u64();
    const kvs = r.u64();
    const kv = new Map<string, unknown>();
    for (let i = 0; i < kvs; i++) {
      const k = r.str();
      const t = r.u32();
      if (k.startsWith('tokenizer.') && kv.has('general.architecture')) break;
      kv.set(k, r.value(t));
    }
    const arch = String(kv.get('general.architecture') ?? '');
    const experts = Number(kv.get(`${arch}.expert_count`) ?? 0);
    const maxLoops = arch === 'dory2' ? Math.min(4, Number(kv.get('dory2.loop_conditioning.max_loops') ?? 4))
      : arch === 'nanbeige' ? Number(kv.get('nanbeige.num_loops'))
      : arch === 'inkling2_loop' && kv.get('inkling2_loop.loop.varying') === 1 ? Number(kv.get('inkling2_loop.loop.count')) : 0;
    return {
      arch,
      maxLoops: Number.isInteger(maxLoops) && maxLoops > 1 && maxLoops <= 64 ? maxLoops : undefined,
      name: String(kv.get('general.name') ?? ''),
      experts,
      used: Number(kv.get(`${arch}.expert_used_count`) ?? 0),
      layers: Number(kv.get(`${arch}.block_count`) ?? 0),
      context: Number(kv.get(`${arch}.context_length`) ?? 0),
      moe: experts > 1,
      runs: RUNNABLE.has(arch),
    };
  } catch (e) {
    if (e instanceof RangeError) return 'more';
    throw e;
  }
}

export async function probeGguf(repo: string, revision: string, path: string): Promise<GgufProbe> {
  const url = `${HUB}/${repo}/resolve/${revision}/${path.split('/').map(encodeURIComponent).join('/')}`;
  for (const n of [1 << 20, 4 << 20, 16 << 20]) {
    const r = await net.fetch(url, { headers: { 'User-Agent': 'LocalMaxxer', Range: `bytes=0-${n - 1}` }, credentials: 'omit' });
    if (r.status !== 206 || Number(r.headers.get('content-length')) > n) {
      await r.body?.cancel();
      throw new Error('Could not read the model header separately.');
    }
    const b = Buffer.from(await r.arrayBuffer());
    const p = parseHeader(b);
    if (p !== 'more') return p;
    if (b.length < n) break;
  }
  throw new Error('The model header is too large to check');
}

function toolTemplate(s: string): boolean {
  let tools = false;
  let calls = false;
  const tag = /{[{%#]/g;
  let open;
  while ((open = tag.exec(s))) {
    const end = s.indexOf(open[0] === '{{' ? '}}' : open[0][1] + '}', tag.lastIndex);
    if (end < 0) return false;
    const body = s.slice(tag.lastIndex, end);
    tag.lastIndex = end + 2;
    if (open[0] === '{#') continue;
    const code = body.replace(/(?:\[\s*|\.get\(\s*)['"]tool_calls?['"]|['"]tool_calls?['"](?=\s+in\b)/g, '.tool_calls')
      .replace(/"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?/gs, ' ');
    tools ||= /(?:^|[^.\w])tools\b/.test(code);
    calls ||= /\btool_calls?\b/.test(code);
    if (tools && calls) return true;
  }
  return false;
}

// The template often follows hundreds of thousands of tokens. Skip their bytes
// without decoding the vocabulary or keeping the entire header in memory.
async function localTools(f: fs.FileHandle, b: Buffer): Promise<boolean> {
  const limit = 32 << 20;
  let r = new Reader(b);
  let base = 0;
  async function need(n: number) {
    if (r.o + n <= b.length) return;
    base += r.o;
    if (n > b.length || base + n > limit) throw new RangeError('GGUF metadata too large');
    const { bytesRead } = await f.read(b, 0, Math.min(b.length, limit - base), base);
    b = b.subarray(0, bytesRead);
    r = new Reader(b);
    r.need(n);
  }
  r.o = 16;
  const kvs = r.u64();
  if (kvs > 65536) return false;
  for (let i = 0; i < kvs; i++) {
    await need(8);
    const len = r.u64();
    if (len > 65535) return false;
    await need(len + 4);
    const key = r.str(len);
    const type = r.u32();
    let t = type;
    let count = 1;
    if (type === 9) {
      await need(12);
      t = r.u32();
      count = r.u64();
    }
    if (t !== 8) {
      if (!sizes[t]) return false;
      r.o += sizes[t] * count;
      continue;
    }
    if (count > (1 << 20)) return false;
    for (let j = 0; j < count; j++) {
      if (r.o + 8 > b.length) await need(8);
      const n = r.u64();
      if (type === 8 && (key === 'tokenizer.chat_template' || key === 'tokenizer.chat_template.tool_use')) {
        await need(n);
        if (toolTemplate(r.str(n))) return true;
      } else r.o += n;
    }
  }
  return false;
}

export async function localGguf(file: string) {
  const name = path.basename(file);
  if (!/\.gguf$/i.test(name)) throw new Error('Choose a GGUF file.');
  const split = /-(\d{5})-of-\d{5}\.gguf$/i.exec(name);
  if (split && split[1] !== '00001') throw new Error('Choose the first part of the model.');
  const f = await fs.open(file, 'r');
  try {
    const b = Buffer.alloc(1 << 20);
    const { bytesRead } = await f.read(b, 0, b.length, 0);
    const p = parseHeader(b.subarray(0, bytesRead));
    if (p === 'more' ? bytesRead < b.length : !p.arch) throw new Error('Could not read the model header.');
    const loop = p !== 'more' && p.maxLoops ? { arch: p.arch, max: p.maxLoops } : undefined;
    const tools = await localTools(f, b.subarray(0, bytesRead)).catch(() => false);
    return { model: 'local-' + suffix(file), file, context: p === 'more' ? 0 : p.context, loop, tools };
  } finally {
    await f.close();
  }
}

export function headerFile(v: VariantSpec): string {
  return v.files.find((f) => /-00001-of-\d{5}\.gguf$/i.test(f.path))?.path ?? v.files[0].path;
}
