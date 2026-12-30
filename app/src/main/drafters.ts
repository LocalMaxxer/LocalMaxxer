import { net } from 'electron';
import { createHash } from 'node:crypto';
import { MUSE_DRAFT, NANO_DRAFT } from './downloads';
import type { VariantSpec } from './downloads';
import { getJson } from './finder';
import type { Forecast } from './finder';
import { drafterOf, repoListing } from './hub';
import type { RepoListing } from './hub';

const HUB = 'https://huggingface.co';
const MAKERS = new Set(['z-lab', 'incoai', 'RadixArk', 'nvidia', 'LiquidAI', 'ornith-ai', 'Nanbeige']);
const KNOWN: [RegExp, Omit<VariantSpec, 'model'>][] = [[/nemochonk[-_. ]?nano[-_. ]?95b/i, NANO_DRAFT], [/muse[-_. ]?glimmer[-_. ]?1\.5[-_. ]?30b/i, MUSE_DRAFT]];
const GIB = 1024 ** 3;

interface Hit {
  id: string;
  downloads?: number;
  gated?: boolean | string;
}

interface Config {
  block_size?: number;
  rope_scaling?: { rope_type?: string; type?: string } | null;
  dflash_config?: { block_size?: number; conv_kernel_size?: number; tap_mode?: string };
}

const flat = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const bare = (repo: string): string => (repo.split('/')[1] ?? repo).replace(/[-_.]?(i1-)?GGUF.*$/i, '');

function belongs(id: string, name: string): boolean {
  const n = flat(id.split('/')[1] ?? '');
  const whole = flat(name);
  return [whole, whole.replace(/-(it|instruct|chat|bf16|base)$/, '')].some((x) => x && n.startsWith(`${x}-`) && /^dflash2?(-(b\d+|gguf|q\d[a-z0-9-]*))*$/.test(n.slice(x.length + 1)));
}

async function parent(repo: string): Promise<string> {
  const r = await getJson<{ tags?: string[] }>(`${HUB}/api/models/${repo}`).catch(() => null);
  const tags = r?.tags ?? [];
  const t = tags.find((x) => /^base_model:(quantized|finetune|merge):/.test(x)) ?? tags.find((x) => /^base_model:[^:]+\/[^:]+$/.test(x));
  return t ? t.slice(t.lastIndexOf(':') + 1) : '';
}

async function plainFiles(model: string, l: RepoListing): Promise<VariantSpec | null> {
  const f = l.files.find((x) => x.path === 'model.safetensors');
  if (!f) return null;
  const r = await net.fetch(`${HUB}/${l.repo}/resolve/${l.sha}/config.json`, { headers: { 'User-Agent': 'LocalMaxxer' }, credentials: 'omit' });
  if (!r.ok) return null;
  const raw = Buffer.from(await r.arrayBuffer());
  const c = JSON.parse(raw.toString('utf8')) as Config;
  const d = c.dflash_config;
  const turn = c.rope_scaling?.rope_type ?? c.rope_scaling?.type ?? 'default';
  if (!d || (d.block_size ?? c.block_size ?? 16) > 16 || (d.conv_kernel_size ?? 2) !== 2 || (d.tap_mode ?? 'readout') !== 'readout' || !['default', 'yarn'].includes(turn)) return null;
  const config = { path: 'config.json', bytes: raw.length, sha256: createHash('sha256').update(raw).digest('hex') };
  return { model, id: 'turbo', drafter: true, label: 'Turbo drafter', note: `${(f.bytes / 1e9).toFixed(1)} GB`, repo: l.repo, revision: l.sha, dir: 'turbo', files: [config, f] };
}

const rank = (h: Hit): number => (/dflash[-_]?2/i.test(h.id) ? 4 : 0) + (/gguf/i.test(h.id) ? 2 : 0) + (MAKERS.has(h.id.split('/')[0]) ? 1 : 0);

export async function findDrafter(model: string, repo: string): Promise<VariantSpec | null> {
  let at = repo;
  for (let step = 0; step < 4 && at; step++) {
    const known = KNOWN.find(([re]) => re.test(at));
    if (known) return { model, ...known[1] };
    const name = bare(at);
    const hits = await getJson<Hit[]>(`${HUB}/api/models?search=${encodeURIComponent(`${name}-DFlash`)}&sort=downloads&direction=-1&limit=40`);
    const list = hits.filter((h) => belongs(h.id, name) && !h.gated && (MAKERS.has(h.id.split('/')[0]) || (h.downloads ?? 0) >= 500)).sort((a, b) => rank(b) - rank(a) || (b.downloads ?? 0) - (a.downloads ?? 0));
    for (const h of list.slice(0, 5)) {
      const l = await repoListing(h.id).catch(() => null);
      const v = l && (drafterOf(model, l) ?? (await plainFiles(model, l).catch(() => null)));
      if (v) return v;
    }
    at = await parent(at);
  }
  return null;
}

export function worthIt(v: VariantSpec, size: number, f: Forecast, card: number, moe: boolean): boolean {
  const bytes = v.files.reduce((s, x) => s + x.bytes, 0);
  const need = v.files.some((x) => x.path.endsWith('.safetensors')) ? (bytes * 2) / 7 : bytes;
  if (need * 3 > card * GIB || need > size / 3 || bytes > size * 0.6 || f.place === 'ram' || f.place === 'disk') return false;
  if (!moe && f.place === 'both' && need > size * 0.15) return false;
  return f.place !== 'gpu' || f.vram_gb * GIB + need < card * GIB;
}
