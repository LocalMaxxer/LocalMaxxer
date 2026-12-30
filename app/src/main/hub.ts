import { net } from 'electron';
import type { FileSpec, VariantSpec } from './downloads';

const HUB = 'https://huggingface.co';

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
  if (!info.sha) throw new Error(`Could not read ${repo}`);
  const tree = await getJson<TreeEntry[]>(`${HUB}/api/models/${repo}/tree/${info.sha}?recursive=true`);
  const files = tree.filter((t) => t.type === 'file' && t.lfs?.oid && /^[0-9a-f]{64}$/.test(t.lfs.oid)).map((t) => ({ path: t.path, bytes: t.lfs!.size, sha256: t.lfs!.oid }));
  return { repo, sha: info.sha, files };
}

const QUANT = /(UD-)?(IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-8]_K(?:_XL|_XXL|_L|_M|_S)?|Q[4-8]_[01]|Q8_K_XL|P?TQ[12]_0|P?Q2_0|Q1_0|MXFP4(?:_MOE)?|BF16|F16|F32)(?=[-_.]|$)/i;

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

const HELPER = /(^|\/)(mtp|dflash|dspark|draft|eagle|mmproj|imatrix)[-_/.]|(^|[-_/])(mtp|dflash|dspark|mmproj|imatrix)([-_.]|$)/i;

export function quantVariants(model: string, l: RepoListing): VariantSpec[] {
  const author = l.repo.split('/')[0];
  const groups = new Map<string, { q: string; files: FileSpec[] }>();
  for (const f of l.files) {
    const name = f.path.split('/').pop() ?? f.path;
    if (!/\.gguf$/i.test(name) || HELPER.test(f.path)) continue;
    const stem = f.path.replace(/-\d{5}-of-\d{5}\.gguf$/i, '').replace(/\.gguf$/i, '');
    const m = QUANT.exec(stem.split('/').pop() ?? stem);
    if (!m) continue;
    const q = `${m[1] ?? ''}${m[2]}`.toUpperCase();
    const g = groups.get(stem) ?? { q, files: [] };
    g.files.push(f);
    groups.set(stem, g);
  }
  const seen = new Set<string>();
  const out: VariantSpec[] = [];
  for (const { q, files } of groups.values()) {
    if (seen.has(q)) continue;
    seen.add(q);
    const use = files.sort((a, b) => a.path.localeCompare(b.path));
    const bytes = use.reduce((s, f) => s + f.bytes, 0);
    const dir = `${author}-${q}`.replace(/[^A-Za-z0-9._-]/g, '_');
    out.push({ model, id: dir, label: friendly(q), note: `${q} from ${author} · ${(bytes / 1e9).toFixed(1)} GB`, repo: l.repo, revision: l.sha, dir, files: use });
  }
  return out.sort((a, b) => a.files.reduce((s, f) => s + f.bytes, 0) - b.files.reduce((s, f) => s + f.bytes, 0));
}

export function drafterOf(model: string, l: RepoListing): VariantSpec | null {
  const list = l.files.filter((f) => /\.gguf$/i.test(f.path) && /dflash/i.test(f.path.split('/').pop() ?? '') && !/-\d{5}-of-\d{5}/.test(f.path) && !/BF16|F16|F32/i.test(f.path)).sort((a, b) => a.bytes - b.bytes);
  const f = list.find((x) => /Q[4-8]/i.test(x.path)) ?? list[0];
  if (!f) return null;
  return { model, id: 'turbo', drafter: true, label: 'Turbo drafter', note: `${(f.bytes / 1e9).toFixed(1)} GB`, repo: l.repo, revision: l.sha, dir: 'turbo', files: [f] };
}

const EYES = /(^|[-_/.])mmproj([-_./]|$)/i;
export const hasEyes = (files: string[]): boolean => files.some((f) => EYES.test(f) && /\.gguf$/i.test(f));

export type Fits = (header: Buffer) => Promise<boolean>;

const headers = new Map<string, Promise<boolean>>();

export async function eyesIn(model: string, l: RepoListing, fits: Fits): Promise<VariantSpec | null> {
  const list = l.files.filter((f) => EYES.test(f.path) && /\.gguf$/i.test(f.path) && !/-\d{5}-of-\d{5}/.test(f.path)).sort((a, b) => a.bytes - b.bytes);
  const f = list.find((x) => /Q8_0/i.test(x.path)) ?? list.find((x) => /BF16/i.test(x.path)) ?? list.find((x) => /F16/i.test(x.path)) ?? list[0];
  if (!f) return null;
  const url = `${HUB}/${l.repo}/resolve/${l.sha}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
  let known = headers.get(url);
  if (!known) {
    known = net.fetch(url, { headers: { 'User-Agent': 'LocalMaxxer', Range: 'bytes=0-1048575' }, credentials: 'omit' }).then(async (r) => r.ok && fits(Buffer.from(await r.arrayBuffer())));
    headers.set(url, known);
    known.catch(() => headers.delete(url));
  }
  if (!(await known)) return null;
  const size = f.bytes >= 1e9 ? `${(f.bytes / 1e9).toFixed(1)} GB` : `${Math.round(f.bytes / 1e6)} MB`;
  return { model, id: 'eyes', eyes: true, label: 'Vision', note: `${size} · lets the model see pictures`, repo: l.repo, revision: l.sha, dir: 'eyes', files: [f] };
}

export interface GgufProbe {
  arch: string;
  name: string;
  experts: number;
  used: number;
  layers: number;
  context: number;
  moe: boolean;
  runs: boolean;
}

const RUNNABLE = new Set(['qwen4exp']);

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
  str() {
    const n = this.u64();
    this.need(n);
    const s = this.b.toString('utf8', this.o, this.o + n);
    this.o += n;
    return s;
  }
  value(t: number): unknown {
    const sizes: Record<number, number> = { 0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8 };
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
    return {
      arch,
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
    if (!r.ok && r.status !== 206) throw new Error(`Could not read the model header (${r.status})`);
    const b = Buffer.from(await r.arrayBuffer());
    const p = parseHeader(b);
    if (p !== 'more') return p;
    if (b.length < n) break;
  }
  throw new Error('The model header is too large to check');
}

export function headerFile(v: VariantSpec): string {
  return v.files.find((f) => /-00001-of-\d{5}\.gguf$/i.test(f.path))?.path ?? v.files[0].path;
}
