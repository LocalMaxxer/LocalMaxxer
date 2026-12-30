import { net } from 'electron';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import type { VariantSpec } from './downloads';
import { drafterOf, eyesIn, Fits, hasEyes, headerFile, quantVariants, repoListing, RepoListing } from './hub';

const HUB = 'https://huggingface.co';
const AGENT = { 'User-Agent': 'LocalMaxxer' };

export interface Found {
  repo: string;
  name: string;
  by: string;
  maker: string;
  downloads: number;
  likes: number;
  updated: string;
  arch: string;
  params: number;
  context: number;
  moe: boolean | null;
  free: boolean;
  gated: boolean;
  thinks: boolean;
  sees: boolean;
  media?: 'image' | 'video';
}

export interface Forecast {
  tok_s: number;
  place: 'gpu' | 'both' | 'ram' | 'disk';
  vram_gb: number;
  ram_gb: number;
  disk_gb: number;
}

export interface Version extends Forecast {
  id: string;
  quant: string;
  bits: number;
  bytes: number;
  parts: number;
  best: boolean;
}

export interface ModelInfo {
  repo: string;
  model: string;
  name: string;
  short: string;
  maker: string;
  arch: string;
  moe: boolean;
  params: number;
  active: number;
  layers: number;
  experts: number;
  used: number;
  context: number;
  context_max: number;
  tools: boolean;
  thinks: boolean;
  sees?: boolean;
  tuned: boolean;
  runs: boolean;
  why: string | null;
  media?: 'image' | 'video';
  few?: boolean;
}

export type Look = { hits: Found[]; note?: string } | { open: string; pick?: string; media?: 'image' | 'video' } | { error: string };

export async function getJson<T>(url: string): Promise<T> {
  const r = await net.fetch(url, { headers: { ...AGENT, Accept: 'application/json' }, credentials: 'omit' });
  if (r.status === 401 || r.status === 404) throw new Error('This model was not found on Hugging Face. It may be private or removed.');
  if (r.status === 403) throw new Error('This model asks for an account on Hugging Face, so it cannot be downloaded here.');
  if (r.status === 429) throw new Error('Hugging Face asks to slow down. Try again in a few minutes.');
  if (!r.ok) throw new Error(`Hugging Face answered with an error (${r.status}). Try again in a moment.`);
  return (await r.json()) as T;
}

const NAME = '[A-Za-z0-9][\\w.-]*';
const LINK = new RegExp(`(?:huggingface\\.co|hf\\.co|hf-mirror\\.com)/(?:api/models/|models/)?(${NAME})/(${NAME})(?:/(?:blob|resolve|raw|tree)/[^/?#\\s]+/?([^?#\\s"']*))?(?::([\\w.-]+))?`, 'i');
const SHORT = new RegExp(`(?:^|\\s)(${NAME})/(${NAME})(?::([\\w.-]+))?(?:\\s+(\\S+\\.gguf))?(?=\\s|$)`);
const NOT_REPOS = new Set(['datasets', 'spaces', 'docs', 'blog', 'collections', 'papers', 'organizations', 'settings', 'join', 'login']);
const QUANT = /(UD-)?(IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-8]_K(?:_XL|_XXL|_L|_M|_S)?|Q[4-8]_[01]|Q8_K_XL|BF16|F16|F32)/i;

export function readLink(raw: string): { repo: string; pick?: string } | null {
  const q = raw.trim().replace(/^<|>$/g, '');
  const m = LINK.exec(q);
  if (m && !NOT_REPOS.has(m[1].toLowerCase())) return { repo: `${m[1]}/${m[2].replace(/\.git$/, '')}`, pick: (m[4] ?? QUANT.exec(m[3] ?? '')?.[0])?.toUpperCase() };
  const command = /\b(?:hf download|huggingface-cli download|ollama (?:run|pull)|llama-(?:cli|server)|-hf|--hf-repo|git clone)\b/i.test(q);
  if (/^https?:/i.test(q)) return null;
  if (!command && /\s/.test(q)) return null;
  const s = SHORT.exec(command ? q.replace(/\bhf\.co\//i, '') : q);
  return s ? { repo: `${s[1]}/${s[2]}`, pick: (s[3] ?? QUANT.exec(s[4] ?? '')?.[0])?.toUpperCase() } : null;
}

interface Row {
  id: string;
  author?: string;
  downloads?: number;
  likes?: number;
  lastModified?: string;
  tags?: string[];
  gated?: boolean | string;
  pipeline_tag?: string;
  gguf?: { total?: number; architecture?: string; context_length?: number; chat_template?: string };
  siblings?: { rfilename: string }[];
}

const FIELDS = ['downloads', 'likes', 'lastModified', 'tags', 'gated', 'pipeline_tag', 'gguf', 'siblings', 'author'].map((f) => `expand[]=${f}`).join('&');
const OTHER = new Set(['text-to-image', 'image-to-image', 'text-to-video', 'image-to-video', 'text-to-speech', 'text-to-audio', 'automatic-speech-recognition', 'audio-to-audio', 'feature-extraction', 'sentence-similarity', 'text-ranking', 'text-classification', 'token-classification', 'object-detection', 'image-classification', 'image-segmentation', 'depth-estimation', 'image-to-3d', 'text-to-3d', 'robotics', 'translation']);
const HELPER = /(^|[-_/])(mmproj|mtp|dflash|dspark|draft|eagle|imatrix|lora)([-_./]|$)/i;
const HELPER_ARCH = new Set(['clip', 'dflash', 'controlvector', 'strata-ple', 'adapter', 'bert', 'nomic-bert', 'jina-bert-v2', 't5encoder', 'flux', 'flux2', 'lumina2', 'z_image', 'chroma', 'sd1', 'sdxl', 'sd3', 'wan', 'ltxv', 'hunyuan-video', 'qwen_image', 'whisper', 'kokoro']);
const MIXED = /(moe|qwen4exp|qwen3next|gpt-oss|deepseek[2-9]|deepseek4|deepseek41|glm5|glm-dsa|bailing|minimax|kimi|dots1|afmoe|nemochonk|inkling2_loop|hy_v|hyv4|ergo|grok|dbrx|arctic|olmoe|llama4)/i;
const PICTURE = /(qwen[-_ ]?image|z[-_ ]?image|flux[-_. ]?\d|flux1|chroma|stable[-_ ]?diffusion|sdxl|\bsd[-_ ]?(1\.5|3)|krea|hidream|ideogram|moss[-_ ]?image|h3[-_ ]?image|kandinsky|longcat[-_ ]?image|omnigen|lumina)/i;
const MOVIE = /(wan[-_ ]?\d|\bwan\b|ltx|hunyuan[-_ ]?video|minimax[-_ ]?h3|mochi|cogvideo|sulphur|animate|text2video|t2v|i2v|ti2v)/i;
const DRAWS = new Set(['text-to-image', 'image-to-image']);
const FILMS = new Set(['text-to-video', 'image-to-video', 'video-to-video', 'image-text-to-video']);
const FREE = /(uncensored|abliterat|heretic|unfiltered|decensor|derestrict|jailbr|amoral|no-?refus)/i;

const sizeOf = (name: string): number => {
  const m = /(?:^|[-_ ])(\d+(?:\.\d+)?)\s?([BM])(?=[-_ .]|$)/i.exec(name);
  return m ? Number(m[1]) * (m[2].toUpperCase() === 'B' ? 1e9 : 1e6) : 0;
};

export function pretty(repo: string): string {
  let n = repo.split('/')[1] ?? repo;
  n = n.replace(/[-_.]?(i1-)?GGUF.*$/i, '').replace(/^[A-Za-z0-9.]+_(?=[A-Z])/, '');
  n = n.replace(/[-_](?:UD|imatrix|quantized|quants?)$/i, '').replace(/[-_]+/g, ' ').trim();
  return n.replace(/\bNemoChonk(?! \d+B.*Mistral)\b/i, /mistral/i.test(n) ? '' : 'Mistral 5').replace(/\s+/g, ' ').trim().replace(/\b(\d+(?:\.\d+)?)b\b/g, '$1B').slice(0, 64);
}

const base = (r: Row): string => {
  const t = (r.tags ?? []).find((x) => x.startsWith('base_model:quantized:')) ?? (r.tags ?? []).find((x) => /^base_model:[^:]+\/[^:]+$/.test(x));
  return t ? t.slice(t.lastIndexOf(':') + 1) : '';
};

const ALIAS: [RegExp, string][] = [[/mistral\s*(small\s*)?5|mistral\s*nano/i, 'NemoChonk']];

const KNOWN: [RegExp, string][] = [
  [/qwen|qwq/i, 'Qwen'], [/gemma/i, 'google'], [/muse|llama/i, 'meta-models'], [/nemochonk|mistral|ministral|devstral|magistral/i, 'mistralai'], [/lfm/i, 'LiquidAI'], [/deepseek/i, 'deepseek-ai'], [/gpt-oss/i, 'openai'], [/phi-?\d/i, 'microsoft'], [/glm/i, 'zai-org'], [/granite/i, 'ibm-granite'], [/smollm/i, 'HuggingFaceTB'], [/nemotron/i, 'nvidia'], [/minicpm/i, 'openbmb'], [/kimi/i, 'moonshotai'], [/minimax/i, 'MiniMaxAI'], [/hunyuan|hy-?mt|hy-?v/i, 'tencent'], [/olmo/i, 'allenai'], [/command|aya/i, 'CohereLabs'], [/exaone/i, 'LGAI-EXAONE'], [/ernie/i, 'baidu'], [/falcon/i, 'tiiuae'],
];
export const makerOf = (repo: string, from: string): string => KNOWN.find(([re]) => re.test(repo))?.[1] ?? (from || repo).split('/')[0];

function mediaOf(r: Row): 'image' | 'video' | undefined {
  const tag = r.pipeline_tag ?? '';
  const name = r.id.split('/')[1] ?? r.id;
  if (tag === 'text-generation' || tag === 'image-text-to-text' || tag === 'any-to-any') return undefined;
  if (FILMS.has(tag)) return PICTURE.test(name) && !MOVIE.test(name) ? 'image' : 'video';
  if (DRAWS.has(tag)) return 'image';
  if (PICTURE.test(name)) return 'image';
  return MOVIE.test(name) ? 'video' : undefined;
}

function chats(r: Row): boolean {
  if (r.pipeline_tag && OTHER.has(r.pipeline_tag)) return false;
  const files = (r.siblings ?? []).map((s) => s.rfilename).filter((f) => /\.gguf$/i.test(f));
  if (r.siblings && !files.some((f) => !HELPER.test(f))) return false;
  const arch = r.gguf?.architecture ?? '';
  return !(HELPER_ARCH.has(arch) && !files.some((f) => !HELPER.test(f)));
}

function row(r: Row): Found {
  const from = base(r);
  const arch = HELPER_ARCH.has(r.gguf?.architecture ?? '') ? '' : r.gguf?.architecture ?? '';
  const routed = /[-_]A\d+(?:\.\d+)?B/i.test(r.id) || /\bmoe\b/i.test(r.id.replace(/[-_]/g, ' '));
  return {
    repo: r.id,
    name: pretty(r.id),
    by: r.id.split('/')[0],
    maker: makerOf(r.id, from),
    downloads: r.downloads ?? 0,
    likes: r.likes ?? 0,
    updated: r.lastModified ?? '',
    arch,
    params: sizeOf(r.id) || (arch ? r.gguf?.total ?? 0 : 0),
    context: r.gguf?.context_length ?? 0,
    moe: routed || (arch ? MIXED.test(arch) : null),
    free: FREE.test(r.id) || (r.tags ?? []).some((t) => FREE.test(t)),
    gated: !!r.gated,
    thinks: /enable_thinking|reasoning_effort|<think>|\[THINK\]/.test(r.gguf?.chat_template ?? ''),
    sees: hasEyes((r.siblings ?? []).map((s) => s.rfilename)),
  };
}

function mediaRow(r: Row): Found {
  return { ...row(r), arch: '', params: 0, context: 0, moe: null, thinks: false, sees: false, media: mediaOf(r) };
}

export async function mediaRows(word: string, media: 'image' | 'video'): Promise<{ hit: Found; files: string[] }[]> {
  const list = await getJson<Row[]>(`${HUB}/api/models?filter=gguf&sort=downloads&direction=-1&limit=300&${FIELDS}&search=${encodeURIComponent(word)}`);
  return list.filter((r) => mediaOf(r) === media).map((r) => ({ hit: mediaRow(r), files: (r.siblings ?? []).map((s) => s.rfilename) }));
}

const lists = new Map<string, { at: number; rows: Found[] }>();

async function fetchList(query: string, limit: number, all = false): Promise<Found[]> {
  const url = `${HUB}/api/models?filter=gguf&sort=downloads&direction=-1&limit=${limit}&${FIELDS}${query}`;
  const old = lists.get(url + all);
  if (old && Date.now() - old.at < 5 * 60_000) return old.rows;
  const held = (r: Row) => (r.siblings ?? []).some((s) => /\.gguf$/i.test(s.rfilename));
  const rows = (await getJson<Row[]>(url)).flatMap((r) => (mediaOf(r) ? (all && held(r) ? [mediaRow(r)] : []) : chats(r) ? [row(r)] : []));
  if (lists.size > 60) lists.clear();
  lists.set(url + all, { at: Date.now(), rows });
  return rows;
}

const join = (all: Found[][]): Found[] => {
  const seen = new Set<string>();
  return all.flat().filter((r) => !seen.has(r.repo) && seen.add(r.repo)).sort((a, b) => b.downloads - a.downloads);
};

export async function look(raw: string, kind: string): Promise<Look> {
  const q = raw.trim();
  const link = q ? readLink(q) : null;
  try {
    if (link) {
      const files = await getJson<Row>(`${HUB}/api/models/${link.repo}`);
      const repo = files.id ?? link.repo;
      if ((files.siblings ?? []).some((s) => /\.gguf$/i.test(s.rfilename) && !HELPER.test(s.rfilename))) return { open: repo, pick: link.pick, media: mediaOf({ ...files, id: repo }) };
      const rows = await fetchList(`&filter=${encodeURIComponent(`base_model:quantized:${repo}`)}`, 40);
      if (rows.length) return { hits: rows, note: `Versions of ${repo.split('/')[1]} that run here` };
      const again = await fetchList(`&search=${encodeURIComponent(repo.split('/')[1])}`, 40);
      return again.length ? { hits: again, note: `Versions of ${repo.split('/')[1]} that run here` } : { error: 'This model has no version yet that runs on a normal computer (GGUF).' };
    }
    if (/^https?:/i.test(q)) return { error: 'This link does not point to a model on Hugging Face.' };
    const search = q ? `&search=${encodeURIComponent(q)}` : '';
    let rows: Found[];
    if (kind === 'free' && !FREE.test(q)) rows = join(await Promise.all(['uncensored', 'abliterated', 'heretic'].map((w) => fetchList(`&search=${encodeURIComponent(`${q} ${w}`.trim())}`, 60))));
    else if (q) {
      const said = [q, ...ALIAS.filter(([re]) => re.test(q)).map(([, name]) => name)];
      rows = join(await Promise.all(said.map((w) => fetchList(`&search=${encodeURIComponent(w)}`, 60, true))));
    } else rows = await fetchList(search, 60);
    if (!rows.length && q.includes(' ')) rows = await fetchList(`&search=${encodeURIComponent(q.replace(/\s+/g, '-'))}`, 60, true);
    return { hits: rows.slice(0, 60) };
  } catch (e) {
    return { error: e instanceof Error ? (/net::|fetch/i.test(e.message) ? 'Hugging Face cannot be reached. Check your internet connection.' : e.message) : String(e) };
  }
}

const faces = new Map<string, Promise<string | null>>();

export function face(name: string, dir: string): Promise<string | null> {
  if (!/^[\w.-]{1,96}$/.test(name)) return Promise.resolve(null);
  const old = faces.get(name);
  if (old) return old;
  const go = (async () => {
    const file = path.join(dir, `${name.toLowerCase()}.txt`);
    const kept = await fsp.stat(file).then(async (s) => (Date.now() - s.mtimeMs < 30 * 86400_000 ? await fsp.readFile(file, 'utf8') : null)).catch(() => null);
    if (kept !== null) return kept || null;
    let url: string | undefined;
    for (const kind of ['organizations', 'users']) {
      const r = await net.fetch(`${HUB}/api/${kind}/${name}/overview`, { headers: AGENT, credentials: 'omit' }).catch(() => null);
      if (r?.ok) url = ((await r.json()) as { avatarUrl?: string }).avatarUrl;
      if (url) break;
    }
    if (!url) return null;
    const r = await net.fetch(url.startsWith('/') ? HUB + url : url, { headers: AGENT, credentials: 'omit' });
    const type = (r.headers.get('content-type') ?? '').split(';')[0];
    if (!r.ok || !/^image\/(png|jpe?g|webp|gif)$/.test(type)) return null;
    const b = Buffer.from(await r.arrayBuffer());
    if (b.length > 1_500_000) return null;
    const out = `data:${type};base64,${b.toString('base64')}`;
    await fsp.mkdir(dir, { recursive: true }).then(() => fsp.writeFile(file, out)).catch(() => {});
    return out;
  })().catch(() => null);
  faces.set(name, go);
  return go;
}

async function head(repo: string, sha: string, file: string, bytes: number, to: string): Promise<void> {
  const url = `${HUB}/${repo}/resolve/${sha}/${file.split('/').map(encodeURIComponent).join('/')}`;
  const r = await net.fetch(url, { headers: { ...AGENT, Range: `bytes=0-${bytes - 1}` }, credentials: 'omit' });
  if (r.status === 401 || r.status === 403) throw new Error('This model asks for an account on Hugging Face, so it cannot be downloaded here.');
  if (!r.ok) throw new Error(`Hugging Face answered with an error (${r.status}). Try again in a moment.`);
  await fsp.writeFile(to, Buffer.from(await r.arrayBuffer()));
}

export type Ask = (msg: Record<string, unknown>) => Promise<Record<string, unknown>>;

export interface Opened {
  info: ModelInfo;
  versions: Version[];
  specs: VariantSpec[];
  drafter?: VariantSpec | null;
  eyes?: VariantSpec | null;
  ahead?: boolean;
  card?: number;
  downloads: number;
  likes: number;
  free: boolean;
}

export const eyeCheck = (tmp: string, ask: Ask): Fits => async (header) => {
  await fsp.mkdir(tmp, { recursive: true });
  const p = path.join(tmp, `eyes-${process.pid}-${++asks}.gguf`);
  try {
    await fsp.writeFile(p, header);
    return (await ask({ type: 'sees', path: p })).ok === true;
  } finally {
    fs.rm(p, { force: true }, () => {});
  }
};

export async function findEyes(model: string, repo: string, listing: RepoListing | null, fits: Fits): Promise<VariantSpec | null> {
  const own = listing ?? (await repoListing(repo).catch(() => null));
  if (own && hasEyes(own.files.map((f) => f.path))) return eyesIn(model, own, fits);
  let from = repo;
  for (let step = 0; step < 3; step++) {
    const tags = await getJson<Row>(`${HUB}/api/models/${from}?${FIELDS}`).catch(() => null);
    const up = tags ? base(tags) : '';
    if (!up || up === from) return null;
    from = up;
    const near = await getJson<Row[]>(`${HUB}/api/models?filter=${encodeURIComponent(`base_model:quantized:${from}`)}&sort=downloads&direction=-1&limit=40&${FIELDS}`).catch(() => [] as Row[]);
    const rank = (id: string) => ['ggml-org', from.split('/')[0], 'unsloth', 'bartowski'].indexOf(id.split('/')[0]) + 1 || 9;
    const with1 = near.filter((r) => hasEyes((r.siblings ?? []).map((s) => s.rfilename))).sort((a, b) => rank(a.id) - rank(b.id))[0];
    const l = with1 && (await repoListing(with1.id).catch(() => null));
    if (l) return eyesIn(model, l, fits);
  }
  return null;
}

export const bitsIn = (q: string): number => (/F32/i.test(q) ? 32 : /F16|Original/i.test(q) ? 16 : Number(/Q(\d)/i.exec(q)?.[1] ?? 0));
export const freeName = (repo: string, tags: string[] = []): boolean => FREE.test(repo) || tags.some((t) => FREE.test(t));

let asks = 0;
const opened = new Map<string, { at: number; out: Opened }>();
const RANK = ['Q4_K_M', 'UD-Q4_K_M', 'UD-Q4_K_XL', 'Q4_K_XL', 'Q4_K_S', 'UD-IQ4_XS', 'IQ4_XS', 'Q5_K_M', 'UD-Q5_K_M', 'UD-Q5_K_XL', 'Q4_0', 'UD-Q3_K_XL', 'Q3_K_M', 'UD-IQ3_XXS', 'IQ3_M', 'IQ3_XXS', 'UD-Q2_K_XL', 'UD-IQ2_M', 'Q2_K', 'UD-IQ2_XXS', 'IQ2_M', 'Q6_K', 'Q8_0'];

export const idFor = (repo: string): string => `hf--${repo.replace('/', '--').replace(/[^A-Za-z0-9._-]/g, '_')}`.slice(0, 120);

const TERNARY = /^(P?TQ1_0|P?Q2_0|TQ2_0|Q1_0)$/;

function choose(list: Version[]): void {
  const low = list.filter((v) => TERNARY.test(v.quant));
  if (low.length && low.length === list.length) {
    low.sort((a, b) => b.tok_s - a.tok_s || a.bytes - b.bytes)[0].best = true;
    return;
  }
  const rank = (q: string) => (RANK.indexOf(q) < 0 ? 50 : RANK.indexOf(q));
  const order = (a: Version, b: Version) => rank(a.quant) - rank(b.quant) || b.bytes - a.bytes;
  const from = (bits: number, speed: number) => list.filter((v) => v.bits >= bits && v.bits < 9 && v.place !== 'disk' && v.tok_s >= speed).sort(order)[0];
  const rich = list.filter((v) => v.bits >= 5 && v.bits < 9 && v.place === 'gpu' && v.tok_s >= 45).sort((a, b) => b.bytes - a.bytes)[0];
  const best = rich ?? from(4, 10) ?? from(3, 6) ?? from(4, 3) ?? from(3, 2.5) ?? from(4, 1.2) ?? from(2, 1) ?? [...list].sort((a, b) => a.bytes - b.bytes)[0];
  if (best) best.best = true;
}

export async function openRepo(repo: string, tmp: string, ask: Ask): Promise<Opened> {
  const old = opened.get(repo);
  if (old && Date.now() - old.at < 10 * 60_000) return old.out;
  const model = idFor(repo);
  const [meta, listing] = await Promise.all([getJson<Row>(`${HUB}/api/models/${repo}?${FIELDS}`), repoListing(repo)]);
  const specs = quantVariants(model, listing);
  if (!specs.length) throw new Error('This page holds no version that runs here (GGUF).');
  const bytesOf = (v: VariantSpec) => v.files.reduce((s, f) => s + f.bytes, 0);
  const plain = specs.filter((v) => /Q[45]_K|Q8_0|IQ4/i.test(v.id));
  const probe = (plain.length ? plain : specs).sort((a, b) => a.files.length - b.files.length || bytesOf(a) - bytesOf(b))[0];
  await fsp.mkdir(tmp, { recursive: true });
  const files = probe.files.length > 1 ? probe.files : [{ ...probe.files[0], path: headerFile(probe) }];
  let got: Record<string, unknown> | null = null;
  let error = '';
  const mine = ++asks;
  const paths = files.map((_, i) => path.join(tmp, `head-${process.pid}-${mine}-${i}.gguf`));
  try {
    for (const n of [12 << 20, 40 << 20]) {
      await Promise.all(files.map((f, i) => head(repo, listing.sha, f.path, Math.min(f.bytes, i === 0 ? n : 4 << 20), paths[i])));
      try {
        got = await ask({ type: 'forecast', paths, sizes: specs.map(bytesOf) });
        break;
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
        if (!/truncated/i.test(error)) break;
      }
    }
  } finally {
    for (const p of paths) fs.rm(p, { force: true }, () => {});
  }
  if (!got) throw new Error(/unknown type/i.test(error) ? 'These files use a number format that does not run here yet.' : error || 'The model could not be checked.');
  const each = got.each as Forecast[];
  const versions = specs.map((v, i): Version => {
    const quant = v.id.slice(v.id.indexOf('-') + 1).replace(/^[^-]*?-(?=(UD-)?I?Q\d|BF16|F16|F32)/, '');
    return { id: v.id, quant, bits: bitsIn(quant), bytes: bytesOf(v), parts: v.files.length, best: false, ...each[i] };
  });
  choose(versions);
  const name = pretty(repo);
  const info: ModelInfo = {
    repo, model, name,
    short: name.length > 26 ? `${name.slice(0, 25).trimEnd()}…` : name,
    maker: makerOf(repo, base(meta)),
    arch: String(got.arch), moe: !!got.moe, params: Number(got.params), active: Number(got.active), layers: Number(got.layers), experts: Number(got.experts), used: Number(got.used),
    context: Number(got.context), context_max: Number(got.context_max), tools: true, thinks: !!got.thinks, tuned: !!got.tuned, runs: !!got.runs, why: (got.why as string | null) ?? null,
  };
  const eyes = info.tuned || !info.runs ? null : await findEyes(model, repo, listing, eyeCheck(tmp, ask)).catch(() => null);
  info.sees = !!eyes;
  const out = { info, versions, specs, eyes, drafter: info.tuned ? null : drafterOf(model, listing), ahead: got.ahead === true, card: Number(got.free_vram_gb ?? 0) + Number(got.held_vram_gb ?? 0), downloads: meta.downloads ?? 0, likes: meta.likes ?? 0, free: FREE.test(repo) || (meta.tags ?? []).some((t) => FREE.test(t)) };
  if (opened.size > 40) opened.clear();
  opened.set(repo, { at: Date.now(), out });
  return out;
}
