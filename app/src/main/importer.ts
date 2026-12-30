import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Downloads, VariantSpec } from './downloads';
import { Ask, ModelInfo, bitsIn, pretty } from './finder';

export interface Imported {
  ok: boolean;
  model?: string;
  name?: string;
  error?: string;
}

const PART = /^(.*)-(\d{5})-of-(\d{5})\.gguf$/i;
const QUANT = /(UD-)?(IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-8]_K(?:_XL|_XXL|_L|_M|_S)?|Q[4-8]_[01]|TQ[12]_0|BF16|F16|F32)/i;
const DULL = /^(ggml[ _-]?)?(model|models|checkpoint.*|merged.*|output|out|final|gguf|hf|unknown|untitled|test|tmp.*|\d*)$/i;

async function partsOf(file: string): Promise<string[]> {
  const m = PART.exec(path.basename(file));
  if (!m) return [file];
  const n = Number(m[3]);
  const all = Array.from({ length: n }, (_, i) => path.join(path.dirname(file), `${m[1]}-${String(i + 1).padStart(5, '0')}-of-${m[3]}.gguf`));
  const gone = all.filter((p) => !fs.existsSync(p)).length;
  if (gone) throw new Error(`This model has ${n} parts and ${gone} of them ${gone === 1 ? 'is' : 'are'} missing. Put all parts into one folder and try again.`);
  return all;
}

async function isGguf(file: string): Promise<boolean> {
  const h = await fsp.open(file, 'r');
  try {
    const b = Buffer.alloc(4);
    await h.read(b, 0, 4, 0);
    return b.toString('latin1') === 'GGUF';
  } finally {
    await h.close();
  }
}

const words = (s: string): string => s.replace(/[\s_]+/g, ' ').replace(/^[\s-]+|[\s-]+$/g, '');

function nameOf(file: string, inside: string): string {
  const stem = path.basename(file).replace(/\.gguf$/i, '').replace(/-\d{5}-of-\d{5}$/, '').replace(QUANT, ' ');
  const own = words(stem.replace(/[-.\s]+$/, ''));
  const meta = words(inside.split(/[\\/]/).pop() ?? '');
  const pick = own.length > 1 && !DULL.test(own) ? own : meta.length > 1 && !DULL.test(meta) ? meta : own || 'My model';
  const name = pretty(`own/${pick.replace(/ /g, '-')}`).slice(0, 60);
  return name === name.toLowerCase() || /^[a-z]/.test(name) ? name.split(' ').map((w) => (/^(v?\d|of$|the$|and$|for$|with$)/.test(w) ? w : w.charAt(0).toUpperCase() + w.slice(1))).join(' ') : name;
}

const same = (a: string, b: string): boolean => (process.platform === 'linux' ? a === b : a.toLowerCase() === b.toLowerCase());

export async function importModel(file: string, downloads: Downloads, ask: Ask, again?: string): Promise<Imported> {
  try {
    if (!path.isAbsolute(file) || !/\.gguf$/i.test(file) || !fs.existsSync(file)) return { ok: false, error: 'Choose a file that ends in .gguf.' };
    const from = await partsOf(file);
    for (const p of from) if (!(await isGguf(p))) return { ok: false, error: `${path.basename(p)} is not a GGUF file, or it is damaged.` };
    const known = downloads.all().find((v) => (v.from ?? v.files.map((f) => path.join(downloads.folder(v.model, v.id) ?? '', path.basename(f.path)))).some((p) => same(p, from[0])));
    if (known && known.model !== again) return known.info || !known.from ? { ok: true, model: known.model, name: known.info?.name ?? known.label } : { ok: false, error: 'This file is already in use.' };
    const sizes = await Promise.all(from.map(async (p) => (await fsp.stat(p)).size));
    const total = sizes.reduce((a, b) => a + b, 0);
    const got = await ask({ type: 'forecast', paths: from, sizes: [total] });
    if (got.complete === false) return { ok: false, error: 'This file is not complete. Download or export it again.' };
    if (!got.runs) return { ok: false, error: (got.why as string | null) ?? 'This kind of model does not run here yet.' };
    const quant = QUANT.exec(path.basename(file))?.[0]?.toUpperCase() ?? '';
    const bits = bitsIn(quant) || Math.max(1, Math.round((total * 8) / Math.max(1, Number(got.params))));
    const old = again ? downloads.all().find((v) => v.model === again && v.from) : undefined;
    const name = old?.info?.name ?? nameOf(file, String(got.name ?? ''));
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'model';
    let model = old?.model ?? `own--${slug}`;
    for (let n = 2; !old && downloads.all().some((v) => v.model === model); n++) model = `own--${slug}-${n}`;
    const id = old?.id ?? (quant || `${bits}-bit`);
    const info: ModelInfo = {
      repo: '', model, name, short: name.length > 26 ? `${name.slice(0, 25).trimEnd()}…` : name, maker: '', arch: String(got.arch), moe: !!got.moe,
      params: Number(got.params), active: Number(got.active), layers: Number(got.layers), experts: Number(got.experts), used: Number(got.used),
      context: Number(got.context), context_max: Number(got.context_max), tools: true, thinks: !!got.thinks, tuned: !!got.tuned, runs: true, why: null,
    };
    const spec: VariantSpec = { model, id, label: quant || `${bits}-bit`, note: 'Your file', repo: '', revision: '', dir: id, files: from.map((p, i) => ({ path: path.basename(p), bytes: sizes[i], sha256: '' })), from, info };
    downloads.register(spec);
    await downloads.start(model, id);
    return { ok: true, model, name };
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    return { ok: false, error: /unknown type/i.test(m) ? 'This file uses a number format that does not run here yet.' : /truncated|not complete/i.test(m) ? 'This file is not complete.' : m };
  }
}
