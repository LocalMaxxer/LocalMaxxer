import { net } from 'electron';
import type { FileSpec, VariantSpec } from './downloads';
import { Found, Look, ModelInfo, Opened, Version, bitsIn, freeName, getJson, makerOf, mediaRows, pretty } from './finder';
import { repoListing } from './hub';

export const IMAGE_HOME = 'qwen-image-2.1-turbo';
export const PICTURES = 'pictures';
export const VIDEO_HOME = 'minimax-h3';
export const MOVIES = 'movies';

const HUB = 'https://huggingface.co';
const SIDE = /(mmproj|vae|encoder|clip|umt5|(^|[-_/])t5|qwen_?-?[23](\.\d)?-?_?vl|qwen3vl|gemma|audio_|lora|upscal|controlnet|tokenizer|[-_.]delta)/i;
const QUANT = /(UD-|AD-)?(IQ[1-4]_(?:XXS|XS|S|M)|Q[2-8]_K(?:_XL|_L|_M|_S)?|Q[4-8]_[01]|BF16|F16|F32)/i;
const FEW = /(turbo|lightning|distill|lcm|schnell|[-_ ]\d{1,2}[-_ ]?steps?|dmd|hyper|viggle)/i;

type Shapes = Map<string, number[]>;

async function shapesOf(repo: string, sha: string, file: string, sizes = [256 << 10, 3 << 20, 14 << 20]): Promise<Shapes> {
  for (const n of sizes) {
    const r = await net.fetch(`${HUB}/${repo}/resolve/${sha}/${file.split('/').map(encodeURIComponent).join('/')}`, { headers: { 'User-Agent': 'LocalMaxxer', Range: `bytes=0-${n - 1}` }, credentials: 'omit', signal: AbortSignal.timeout(20_000) });
    if (r.status === 401 || r.status === 403) throw new Error('This model asks for an account on Hugging Face, so it cannot be downloaded here.');
    if (!r.ok) throw new Error(`Hugging Face answered with an error (${r.status}). Try again in a moment.`);
    try {
      return readShapes(Buffer.from(await r.arrayBuffer()));
    } catch (e) {
      if (!(e instanceof RangeError)) throw e;
    }
  }
  throw new Error('This file could not be read.');
}

function readShapes(b: Buffer): Shapes {
  if (b.toString('latin1', 0, 4) !== 'GGUF') throw new Error('This file is not a GGUF model.');
  let o = 8;
  const u32 = () => {
    o += 4;
    return b.readUInt32LE(o - 4);
  };
  const u64 = () => {
    o += 8;
    return Number(b.readBigUInt64LE(o - 8));
  };
  const text = () => {
    const n = u64();
    if (o + n > b.length) throw new RangeError('short');
    o += n;
    return b.toString('utf8', o - n, o);
  };
  const width = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
  const skip = (t: number): void => {
    if (t === 8) text();
    else if (t === 9) {
      const inner = u32();
      const n = u64();
      if (inner === 8) for (let i = 0; i < n; i++) text();
      else o += width[inner] * n;
    } else o += width[t] ?? 0;
  };
  const tensors = u64();
  const keys = u64();
  for (let i = 0; i < keys; i++) {
    text();
    skip(u32());
  }
  const out: Shapes = new Map();
  for (let i = 0; i < tensors; i++) {
    const name = text().replace(/^model\.diffusion_model\./, '');
    const dims = Array.from({ length: u32() }, u64);
    u32();
    u64();
    out.set(name, dims);
  }
  return out;
}

function familyOf(s: Shapes): { media: 'image' | 'video'; home: string; quick?: boolean } | null {
  const is = (name: string, ...d: number[]) => s.get(name)?.join() === d.join();
  if (is('img_in.weight', 64, 4096) && is('txt_in.in_layer.weight', 4096, 4096) && s.has('transformer_blocks.0.attn.to_q.weight') && (s.has('transformer_blocks.0.img_mlp.gate_up.weight') || s.has('transformer_blocks.0.img_mlp.gate_layer.weight'))) return { media: 'image', home: IMAGE_HOME };
  if (is('cap_embedder.1.weight', 2560, 3840) && s.has('noise_refiner.0.attention.qkv.weight') && s.has('layers.0.adaLN_modulation.0.weight')) return { media: 'image', home: PICTURES };
  if (is('img_in.weight', 128, 3072) && is('txt_in.weight', 7680, 3072) && s.has('double_stream_modulation_img.lin.weight') && s.has('single_blocks.0.linear1.weight')) return { media: 'image', home: PICTURES, quick: true };
  if (is('video_patch_proj.weight', 96, 5376) && s.has('audio_patch_proj.weight') && s.has('blocks.0.attn.qkv_proj.weight') && s.has('adaln_t_table')) return { media: 'video', home: VIDEO_HOME };
  if (s.get('patch_embedding.weight')?.length === 5 && s.get('patch_embedding.weight')?.[3] === 48 && s.has('blocks.0.self_attn.q.weight') && s.has('blocks.0.cross_attn.q.weight')) return { media: 'video', home: MOVIES };
  return null;
}

const known = new Map<string, { at: number; out: Opened }>();

export async function openMedia(repo: string, media: 'image' | 'video'): Promise<Opened> {
  const old = known.get(repo);
  if (old && Date.now() - old.at < 10 * 60_000) return old.out;
  const [meta, listing] = await Promise.all([getJson<{ downloads?: number; likes?: number; tags?: string[] }>(`${HUB}/api/models/${repo}`), repoListing(repo)]);
  const groups = new Map<string, FileSpec[]>();
  for (const f of listing.files) {
    if (!/\.gguf$/i.test(f.path) || SIDE.test(f.path) || /ref2v|r2v/i.test(f.path)) continue;
    const stem = f.path.replace(/-\d{5}-of-\d{5}\.gguf$/i, '').replace(/\.gguf$/i, '');
    groups.set(stem, [...(groups.get(stem) ?? []), f]);
  }
  const all = [...groups.entries()].map(([stem, files]) => ({ stem, files, bytes: files.reduce((n, f) => n + f.bytes, 0) })).sort((a, b) => a.bytes - b.bytes);
  if (!all.length) throw new Error(`This page holds no ${media} model file that runs here (GGUF).`);
  const family = familyOf(await shapesOf(repo, listing.sha, all[0].files[0].path));
  const home = family?.home ?? (media === 'image' ? IMAGE_HOME : VIDEO_HOME);
  const key = repo.replace('/', '--').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 70);
  const name = pretty(repo);
  const quantOf = (stem: string) => QUANT.exec(stem.split('/').pop() ?? stem)?.[0].toUpperCase() ?? 'Original';
  const many = new Set<string>();
  const specs: VariantSpec[] = all.map((g) => {
    const q = quantOf(g.stem);
    let id = `${key}--${q}`;
    for (let i = 2; many.has(id); i++) id = `${key}--${q}--${i}`;
    many.add(id);
    return { model: home, id, label: q, note: '', repo, revision: listing.sha, dir: id, files: g.files };
  });
  const twice = new Set(all.map((g) => quantOf(g.stem))).size < all.length;
  const versions: Version[] = all.map((g, i) => {
    const q = quantOf(g.stem);
    const quant = twice ? (g.stem.split('/').pop() ?? g.stem).slice(-46) : q;
    return { id: specs[i].id, quant, bits: bitsIn(q), bytes: g.bytes, parts: g.files.length, best: false, tok_s: 0, place: 'gpu', vram_gb: 0, ram_gb: 0, disk_gb: 0 };
  });
  const few = FEW.test(repo) || all.every((g) => FEW.test(g.stem)) || !!family?.quick && !/[-_ ]base[-_ .]/i.test(`${repo}-`);
  const works = !!family;
  const info: ModelInfo = {
    repo, model: home, name, short: name, maker: makerOf(repo, ''), arch: family ? home : '', moe: false, params: 0, active: 0, layers: 0, experts: 0, used: 0, context: 0, context_max: 0, tools: false, thinks: false, tuned: false,
    runs: works, why: works ? null : media === 'image' ? 'This image model is built in a way that does not run here yet. Models based on Qwen-Image-2.1, Z-Image and FLUX.2 klein 4B do.' : 'This video model is built in a way that does not run here yet. Models based on MiniMax H3 and Wan 2.2 5B do.',
    media: family?.media ?? media, few,
  };
  const out: Opened = { info, versions, specs, downloads: meta.downloads ?? 0, likes: meta.likes ?? 0, free: freeName(repo, meta.tags) };
  if (known.size > 120) known.clear();
  known.set(repo, { at: Date.now(), out });
  return out;
}

const ROOT = { image: ['Qwen-Image-2.1', 'Z-Image', 'FLUX.2-klein-4B', 'FLUX.2-klein'], video: ['H3', 'Wan2.2-TI2V-5B'] };
const lists = new Map<string, { at: number; hits: Found[] }>();
const seen = new Map<string, boolean>();

export async function mediaList(media: 'image' | 'video'): Promise<Look> {
  const old = lists.get(media);
  if (old && Date.now() - old.at < 10 * 60_000) return { hits: old.hits };
  try {
    const found = (await Promise.all(ROOT[media].map((w) => mediaRows(w, media).catch(() => [])))).flat();
    if (!found.length) throw new Error('net::');
    const rows = found
      .filter((r, i) => found.findIndex((x) => x.hit.repo === r.hit.repo) === i)
      .sort((a, b) => (b.hit.downloads ?? 0) - (a.hit.downloads ?? 0))
      .map((r) => ({ hit: r.hit, files: r.files.filter((f) => /\.gguf$/i.test(f) && !SIDE.test(f) && !/ref2v|r2v/i.test(f)) }))
      .filter((r) => r.files.length)
      .slice(0, 60);
    const runs: (boolean | null)[] = rows.map((r) => seen.get(r.hit.repo) ?? null);
    for (let round = 0; round < 2; round++) {
      const open = runs.flatMap((v, i) => (v === null ? [i] : []));
      const worker = async () => {
        for (let i = open.shift(); i !== undefined; i = open.shift()) {
          const { hit, files } = rows[i];
          runs[i] = await shapesOf(hit.repo, 'main', files[0], [256 << 10]).then((s) => familyOf(s)?.media === media, (e: unknown) => (e instanceof RangeError || (e instanceof Error && /read|account|GGUF/.test(e.message)) ? false : null));
          if (runs[i] !== null) seen.set(hit.repo, runs[i] === true);
        }
      };
      await Promise.all(Array.from({ length: 12 }, worker));
    }
    const hits = rows.filter((_, i) => runs[i]).map((r) => r.hit);
    if (hits.length && runs.every((v) => v !== null)) lists.set(media, { at: Date.now(), hits });
    return { hits };
  } catch (e) {
    return { error: e instanceof Error && !/net::|fetch/i.test(e.message) ? e.message : 'Hugging Face cannot be reached. Check your internet connection.' };
  }
}
