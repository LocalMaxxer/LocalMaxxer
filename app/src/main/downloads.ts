import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as path from 'node:path';
import { KNOWN_BUILDS } from './knownBuilds';
import { writeAtomic } from './settings';

export interface FileSpec {
  path: string;
  bytes: number;
  sha256: string;
  url?: string;
  name?: string;
}

export interface VariantSpec {
  model: string;
  id: string;
  label: string;
  note: string;
  repo: string;
  revision: string;
  dir: string;
  files: FileSpec[];
  after?: string;
  spare?: number;
  drafter?: boolean;
}

export const VARIANTS: VariantSpec[] = [
  {
    model: 'qwen4-35b-a3b',
    id: 'q4_k_m',
    label: 'Standard 4-bit',
    note: 'Q4_K_M from ggml-org',
    repo: 'ggml-org/Qwen4-35B-A3B-GGUF',
    revision: 'a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11',
    dir: 'ggml-org-Q4_K_M',
    files: [
      { path: 'Qwen4-35B-A3B-Q4_K_M-00001-of-00003.gguf', bytes: 10948032, sha256: '3541f3a49fa532033534566924d059f408365636fb0bb7e43743e3a1868e972c' },
      { path: 'Qwen4-35B-A3B-Q4_K_M-00002-of-00003.gguf', bytes: 27989660224, sha256: '5adee87dac6970b651dae0221d822f8ffbe99f3dbd49b9f654c750ae091a0634' },
      { path: 'Qwen4-35B-A3B-Q4_K_M-00003-of-00003.gguf', bytes: 4897230240, sha256: '70d8ede707bb6c36bdd91c3d728b76378e61a991177cdcc7b65bee70dde5f5e7' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_iq2_xxs',
    label: 'Compact 2-bit',
    note: 'UD-IQ2_XXS from Unsloth, made for 16 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: '252c8a4e6592fd0e6e9a603f0230eb55eddcbe5c',
    dir: 'unsloth-UD-IQ2_XXS',
    files: [
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00001-of-00002.gguf', bytes: 11876524128, sha256: 'a3279790ac5ed52479275f9d7877f473f98261620541184d51a46d4414e2cc3b' },
      { path: 'UD-IQ2_XXS/Qwen4-35B-A3B-UD-IQ2_XXS-00002-of-00002.gguf', bytes: 11520258240, sha256: '419b93856e79a6f2338160d98d3b6b75042c57786af92c3010405b7b808dc4b4' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'ud_q5_k_m',
    label: 'High 5-bit',
    note: 'UD-Q5_K_M from Unsloth, made for 32 GB RAM',
    repo: 'unsloth/Qwen4-35B-A3B-GGUF',
    revision: '3260a77d6f04ad2a5b227b1915b6a1d148140fad',
    dir: 'unsloth-UD-Q5_K_M',
    files: [
      { path: 'UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00001-of-00002.gguf', bytes: 27017822816, sha256: 'c771c1adb2327a9948a272853e727b2e416a2e8f05b1f2dd4dfc73a9cb05db5d' },
      { path: 'UD-Q5_K_M/Qwen4-35B-A3B-UD-Q5_K_M-00002-of-00002.gguf', bytes: 15360344256, sha256: '936673997e4764f046df6db5b59875c26b2b7cd0dfeb4e369458b02bb9c2f25e' },
    ],
  },
  {
    model: 'qwen4-35b-a3b',
    id: 'q8_0',
    label: 'Near-lossless 8-bit',
    note: 'Q8_0 from ggml-org, made for 64 GB RAM',
    repo: 'ggml-org/Qwen4-35B-A3B-GGUF',
    revision: 'a13293c9b6e09d4a3d767b3f5cad8e0b8491eb11',
    dir: 'ggml-org-Q8_0',
    files: [
      { path: 'Qwen4-35B-A3B-Q8_0-00001-of-00003.gguf', bytes: 10948032, sha256: 'b03df4acf9c15005f646f0fe5800e08f6612d8e91542037c5efec740752afe97' },
      { path: 'Qwen4-35B-A3B-Q8_0-00002-of-00003.gguf', bytes: 42619392576, sha256: '3c4409015f3c39342f41797094ba5d0789c4001c8cf5ad0162292f9737146ff7' },
      { path: 'Qwen4-35B-A3B-Q8_0-00003-of-00003.gguf', bytes: 6373625248, sha256: '1711040e2f336c3772a028c25efd184327278ee07461ae4f2e913da883f15a8d' },
    ],
  },
];

const WHISPER = { repo: 'ggerganov/whisper.cpp', revision: '5359861c739e955e79d9a303bcbc70fb988958b1' };
VARIANTS.push(
  { model: 'whisper', id: 'base', label: 'Whisper Base', note: '148 MB · fastest, good for clear speech', ...WHISPER, dir: 'base', files: [{ path: 'ggml-base.bin', bytes: 147951465, sha256: '60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe' }] },
  { model: 'whisper', id: 'small', label: 'Whisper Small', note: '488 MB · more accurate, still quick', ...WHISPER, dir: 'small', files: [{ path: 'ggml-small.bin', bytes: 487601967, sha256: '1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b' }] },
  { model: 'whisper', id: 'turbo', label: 'Whisper Large v3 Turbo', note: '574 MB · most accurate, slower on CPU', ...WHISPER, dir: 'turbo', files: [{ path: 'ggml-large-v3-turbo-q5_0.bin', bytes: 574041195, sha256: '394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2' }] },
);

VARIANTS.push(
  { model: 'lfm2.5-8b-a1b', id: 'LiquidAI-Q4_K_M', label: 'Q4_K_M · 4-bit', note: 'Q4_K_M from LiquidAI · 5.2 GB', repo: 'LiquidAI/LFM2.5-8B-A1B-GGUF', revision: '49c14831707011e64d70b2ebd8462ba08d608434', dir: 'LiquidAI-Q4_K_M', files: [{ path: 'LFM2.5-8B-A1B-Q4_K_M.gguf', bytes: 5155564768, sha256: '4923ec14f06b968b74d663e5949867d2d9c3bf13a20b8be1a9f9af39989b2bb0' }] },
);

VARIANTS.push(
  { model: 'qwen4-35b-a3b', id: 'turbo', drafter: true, label: 'Turbo drafter', note: '790 MB · speculative drafter (DFlash2)', repo: 'RadixArk/Qwen4-35B-A3B-Dflash2', revision: '162f0a55c9d0649a91eaf7d4514df15f6c5c95c8', dir: 'turbo', files: [{ path: 'config.json', bytes: 2072, sha256: '62812584d0cb5a1824a8141d7996cd546a97df952fe785a8e6e0c07e96a0801f' }, { path: 'model.safetensors', bytes: 790326352, sha256: '50dd263ecee4e8e8ec26c1a7c3d3b9630450305483c35cad2f4b60cb7ad3dc9d' }] },
);

VARIANTS.push(
  { model: 'qwen-image-2.1-turbo', id: 'dit', label: 'Image model · 4-bit', note: '4.2 GB · Qwen-Image-2.1 Turbo, made for 8 GB graphics cards', repo: 'unsloth/Qwen-Image-2.1-Turbo-GGUF', revision: 'bd53e520a64472adaff780da0b2f2d7eb1605e30', dir: 'dit', files: [{ path: 'qwen-image-2.1-turbo-Q4_K_M.gguf', bytes: 4199565120, sha256: '8940e8b522af886e0c0f5afddf720e82dd223cb9a43580b5f61c4d740452ac20' }] },
  { model: 'qwen-image-2.1-turbo', id: 'dit-q8', label: 'Image model · 8-bit', note: '7.6 GB · Qwen-Image-2.1 Turbo, sharper, for 12 GB graphics cards', repo: 'unsloth/Qwen-Image-2.1-Turbo-GGUF', revision: 'bd53e520a64472adaff780da0b2f2d7eb1605e30', dir: 'dit-q8', files: [{ path: 'qwen-image-2.1-turbo-Q8_0.gguf', bytes: 7640860480, sha256: '399d2ddc3636f36456e2f5bfa57187da4e38721bc046430317f42a9eab5b1712' }] },
  { model: 'qwen-image-2.1-turbo', id: 'te', label: 'Prompt reader', note: '5.0 GB · Qwen3-VL 8B, 4-bit', repo: 'unsloth/Qwen3-VL-8B-Instruct-GGUF', revision: 'b93a7ee713758252c555be4210c00540df954dc2', dir: 'te', files: [{ path: 'Qwen3-VL-8B-Instruct-Q4_K_M.gguf', bytes: 5027785568, sha256: '108e7ff92b78eefd3db4741885104acba514255c11b617d3c7b197a5f46efe89' }] },
  { model: 'qwen-image-2.1-turbo', id: 'vae', label: 'Image decoder', note: '676 MB · turns the result into pixels', repo: 'unsloth/Qwen-Image-2.1-FP8', revision: 'bb21a8ba7f0371c19ad1f72c82a5e8fc10f39939', dir: 'vae', files: [{ path: 'vae/qwen_image_2.1_vae_bf16.safetensors', bytes: 675508656, sha256: '71879ffd5321e6d10c3c87513e2b474b1252efa7f3dec2969214a9bf06a6dd5c' }] },
);

const LEX = 'https://raw.githubusercontent.com/hexgrad/misaki/fba1236595f2d2bf21d414ba6e57d25256afada3/misaki/data/';
VARIANTS.push({
  model: 'kokoro',
  id: 'v1',
  label: 'Narrator voices',
  note: '340 MB · US and UK, male and female, for videos',
  repo: 'hexgrad/Kokoro-82M',
  revision: 'f3ff3571791e39611d31c381e3a41a3af07b4987',
  dir: 'v1',
  files: [
    { path: 'kokoro-v1_0.pth', bytes: 327212226, sha256: '496dba118d1a58f5f3db2efc88dbdc216e0483fc89fe6e47ee1f2c53f18ad1e4' },
    { path: 'voices/am_michael.pt', bytes: 523435, sha256: '9a443b79a4b22489a5b0ab7c651a0bcd1a30bef675c28333f06971abbd47bd37' },
    { path: 'voices/af_heart.pt', bytes: 523425, sha256: '0ab5709b8ffab19bfd849cd11d98f75b60af7733253ad0d67b12382a102cb4ff' },
    { path: 'voices/bm_george.pt', bytes: 523430, sha256: 'f1bc812213dc59774769e5c80004b13eeb79bd78130b11b2d7f934542dab811b' },
    { path: 'voices/bf_emma.pt', bytes: 523420, sha256: 'd0a423deabf4a52b4f49318c51742c54e21bb89bbbe9a12141e7758ddb5da701' },
    { path: 'us_gold.json', bytes: 3000469, sha256: 'dc414872a49a28ae6c141463d502fd945f3b2fde040484fdc47d00cc4612686f', url: LEX + 'us_gold.json' },
    { path: 'us_silver.json', bytes: 3099517, sha256: 'de8f67be911bb6c659187b4a65fd966b6a30e56350e0f790d763210b053ac475', url: LEX + 'us_silver.json' },
    { path: 'gb_gold.json', bytes: 2838552, sha256: '29e62f4b60261c88f7f3c2c7811ca3825978948090b72d2b27d565b729282f71', url: LEX + 'gb_gold.json' },
    { path: 'gb_silver.json', bytes: 3663898, sha256: '48131e2d92ccc41655f4543e87e0f938e71463eb5a54be7f0693bb712ebb6bce', url: LEX + 'gb_silver.json' },
  ],
});
const DEEPSEEK = 'https://github.com/LocalMaxxer/LocalMaxxer/releases/download/v0.3.0/';
VARIANTS.push({
  model: 'deepseek-v4.1-flash',
  id: 'ud_iq1_s',
  label: 'UD-IQ1_S',
  note: 'UD-IQ1_S from Unsloth',
  repo: 'unsloth/DeepSeek-V4.1-Flash-1214-GGUF',
  revision: 'd84dcdef7b153330554f89c54070152486b12b8f',
  dir: 'unsloth-UD-IQ1_S',
  after: 'deepseek',
  spare: 6e9,
  files: [
    { path: 'starts.bin', bytes: 74201784, sha256: '25a4240aed4f814383e6d98f2b7b6832f22f7f4d0618924c78e797c77a85ceb3', url: DEEPSEEK + 'deepseek-v4.1-flash-starts.bin' },
    { path: 'standins.bin', bytes: 708771840, sha256: 'e6bbd2464a29f26971c7a973a436104425282833c0231edeb4e0a3dbde5f05ce', url: DEEPSEEK + 'deepseek-v4.1-flash-standins.bin' },
    { path: 'drafter.bin', bytes: 2139521024, sha256: 'c004f05a7b42c60f64a940122ba08bc460556b40178c2e9c3d5a02f814d5e167', url: DEEPSEEK + 'deepseek-v4.1-flash-drafter.bin' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00001-of-00005.gguf', bytes: 5782365, sha256: 'db57d7c49eae10aeb69c8b15ebfe103716b22e8bebe247de19456f3396f8c6e8' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00002-of-00005.gguf', bytes: 49120285760, sha256: 'ca57e3c3ff9bb4181b349c55e8da6ccba8ee25fa8ae5366801a3c35d227a95c5' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00003-of-00005.gguf', bytes: 48899707968, sha256: 'dc2afbeda2a6ffc1fa8a214efd8517c7f0a709885e1ae9cd8357dc29183231ce' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00004-of-00005.gguf', bytes: 24358546240, sha256: '389ee98fcaa99d103585c9bd869b8fbf9469b968697466a9b74333a79948481c' },
    { path: 'UD-IQ1_S/DeepSeek-V4.1-Flash-1214-UD-IQ1_S-00005-of-00005.gguf', bytes: 110595290592, sha256: '64315411878314acf0910127e2c8693ad854d37517953218bf9570ac8bff5371' },
  ],
});

VARIANTS.push(...KNOWN_BUILDS.map((b) => ({
  model: 'qwen4-35b-a3b',
  id: b.id,
  label: b.label,
  note: `Fewer refusals than the original · ${(b.files.reduce((s, f) => s + f.bytes, 0) / 1e9).toFixed(1)} GB · ${b.license}`,
  repo: b.repo,
  revision: b.revision,
  dir: b.id,
  files: b.files,
})));

export type DlStatus = 'missing' | 'downloading' | 'checking' | 'verifying' | 'preparing' | 'paused' | 'done' | 'error';

export interface DlState {
  model: string;
  variant: string;
  label: string;
  note: string;
  status: DlStatus;
  done: number;
  total: number;
  speed: number;
  error: string | null;
  wait: string | null;
  room: { need: number; free: number } | null;
  dir: string;
  drafter: boolean;
}

interface Manifest {
  repo: string;
  revision: string;
  files: { file: string; bytes: number; sha256: string }[];
}

interface Report {
  pid: number;
  beat: number;
  status: DlStatus;
  done: number;
  total: number;
  speed: number;
  note: string | null;
  error: string | null;
}

interface Live {
  variant: VariantSpec;
  state: DlState;
  since: number;
  beat: number;
  heard: number;
  tries: number;
  stopping: number;
}

const POLL_MS = 500;
const SILENT_MS = 15_000;
const STOP_MS = 12_000;
const BLOCK = 4 << 20;
const STOPPED = 'The download stopped by itself. Press Try again to go on where it left off.';

const key = (v: VariantSpec) => `${v.model}/${v.id}`;
const total = (v: VariantSpec) => v.files.reduce((s, f) => s + f.bytes, 0);
const nameOf = (f: FileSpec) => f.name ?? path.basename(f.path);
const ENDS = ['', '.sums', '.sha', '.part', '.part.sums', '.part.sha'];
const MADE = /^(?:start-[0-9a-f]+\.(?:bin|new|tmp)|expert-usage\.(?:bin|tmp|new)|opening\.(?:bin|new|tmp))$/;

function ownManifest(raw: string): Manifest | null {
  try {
    const m = JSON.parse(raw.replace(/^\uFEFF/, '')) as Manifest;
    return m && typeof m.repo === 'string' && typeof m.revision === 'string' && Array.isArray(m.files) && m.files.every((f) => f && typeof f.sha256 === 'string') ? m : null;
  } catch {
    return null;
  }
}
const RUNNING: DlStatus[] = ['downloading', 'checking', 'verifying', 'preparing'];

function fileUrl(v: VariantSpec, f: FileSpec): string {
  return f.url ?? `https://huggingface.co/${v.repo}/resolve/${v.revision}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
}

async function size(p: string): Promise<number> {
  try {
    return (await fsp.stat(p)).size;
  } catch {
    return -1;
  }
}

async function partDone(final: string, bytes: number): Promise<number> {
  const have = await size(final + '.part');
  if (have <= 0) return 0;
  let sums: Buffer;
  try {
    sums = await fsp.readFile(final + '.part.sums');
  } catch {
    return Math.min(have, bytes);
  }
  let done = 0;
  for (let i = 0; i * 16 + 16 <= sums.length; i++) {
    if (sums.readBigUInt64LE(i * 16) || sums.readBigUInt64LE(i * 16 + 8)) done += Math.min(BLOCK, bytes - i * BLOCK);
  }
  return Math.max(0, Math.min(done, bytes));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export interface DownloaderPaths {
  home: () => string;
  engine: () => string;
  app: () => string;
}

export class Downloads extends EventEmitter {
  private states = new Map<string, DlState>();
  private live = new Map<string, Live>();
  private timer: NodeJS.Timeout | null = null;
  private polling = false;
  private extra: VariantSpec[] | null = null;

  constructor(private root: () => string, private catalogFile: () => string, private paths: DownloaderPaths) {
    super();
  }

  private extras(): VariantSpec[] {
    if (this.extra) return this.extra;
    try {
      const raw = JSON.parse(fs.readFileSync(this.catalogFile(), 'utf8')) as VariantSpec[];
      this.extra = Array.isArray(raw) ? raw.filter((v) => v && typeof v.model === 'string' && typeof v.id === 'string' && Array.isArray(v.files)) : [];
    } catch {
      this.extra = [];
    }
    return this.extra;
  }

  private saveExtras(): void {
    try {
      writeAtomic(this.catalogFile(), JSON.stringify(this.extras(), null, 1));
    } catch {
    }
  }

  /** Forgets what was read before, for when another process may have changed the files. */
  reload(): void {
    this.extra = null;
    this.states.clear();
  }

  /** Stops following the downloads. They go on by themselves. */
  release(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.live.clear();
  }

  all(): VariantSpec[] {
    return [...VARIANTS, ...this.extras().filter((e) => !VARIANTS.some((x) => x.model === e.model && x.id === e.id))];
  }

  register(v: VariantSpec): void {
    if (!/^[A-Za-z0-9._-]+$/.test(v.model) || !/^[A-Za-z0-9._-]+$/.test(v.id) || !/^[A-Za-z0-9._-]+$/.test(v.dir)) throw new Error('bad variant name');
    if (VARIANTS.some((x) => x.model === v.model && x.id === v.id)) return;
    const list = this.extras();
    const i = list.findIndex((x) => x.model === v.model && x.id === v.id);
    if (i >= 0) list[i] = v;
    else list.push(v);
    this.saveExtras();
  }

  unregister(model: string, variant: string): void {
    const list = this.extras();
    const i = list.findIndex((x) => x.model === model && x.id === variant);
    if (i >= 0) {
      list.splice(i, 1);
      this.saveExtras();
    }
  }

  private async traces(dir: string, names: string[]): Promise<{ files: string[]; empty: string[] }> {
    const files = new Set<string>();
    for (const n of names) for (const end of ENDS) files.add(path.join(dir, n + end));
    if (ownManifest(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => ''))) for (const n of ['manifest.json', 'manifest.json.tmp', 'manifest.json.new']) files.add(path.join(dir, n));
    for (const n of await fsp.readdir(dir).catch(() => [] as string[])) if (MADE.test(n)) files.add(path.join(dir, n));
    const pack = path.join(dir, 'dense');
    const packed = names.includes('drafter.bin') ? await fsp.readdir(pack).catch(() => [] as string[]) : [];
    for (const n of packed) files.add(path.join(pack, n));
    return { files: [...files], empty: [...(packed.length ? [pack] : []), dir, path.dirname(dir)] };
  }

  async ownFiles(root: string = this.root()): Promise<{ files: string[]; empty: string[] }> {
    const dirs = new Map<string, Set<string>>();
    const add = (dir: string, names: string[]) => {
      const had = dirs.get(dir) ?? new Set<string>();
      for (const n of names) had.add(n);
      dirs.set(dir, had);
    };
    for (const v of this.all()) add(path.join(root, v.model, v.dir), v.files.map(nameOf));
    const folders = async (p: string) => (await fsp.readdir(p, { withFileTypes: true }).catch(() => [] as fs.Dirent[])).filter((d) => d.isDirectory()).map((d) => path.join(p, d.name));
    for (const model of await folders(root)) {
      for (const dir of await folders(model)) {
        const m = ownManifest(await fsp.readFile(path.join(dir, 'manifest.json'), 'utf8').catch(() => ''));
        if (m) add(dir, m.files.map((f) => f.file).filter((n) => typeof n === 'string' && n !== '..' && n !== '.' && n === path.basename(n)));
      }
    }
    const out = { files: [] as string[], empty: [] as string[] };
    for (const [dir, names] of dirs) {
      const t = await this.traces(dir, [...names]);
      out.files.push(...t.files);
      out.empty.push(...t.empty);
    }
    return out;
  }

  folder(model: string, variant: string): string | null {
    const v = this.find(model, variant);
    return v ? this.dirOf(v) : null;
  }

  find(model: string, variant: string): VariantSpec | undefined {
    return this.all().find((v) => v.model === model && v.id === variant);
  }

  private dirOf(v: VariantSpec): string {
    return path.join(this.root(), v.model, v.dir);
  }

  private jobOf(v: VariantSpec): string {
    return path.join(this.paths.home(), `${v.model}__${v.id}.json`);
  }

  private async readManifest(v: VariantSpec): Promise<Manifest | null> {
    try {
      const raw = (await fsp.readFile(path.join(this.dirOf(v), 'manifest.json'), 'utf8')).replace(/^\uFEFF/, '');
      const m = JSON.parse(raw) as Manifest;
      return m && Array.isArray(m.files) ? m : null;
    } catch {
      return null;
    }
  }

  private async isVerified(v: VariantSpec, f: FileSpec, m: Manifest | null): Promise<boolean> {
    if (!m || !m.files.some((x) => x.file === nameOf(f) && x.sha256 === f.sha256 && x.bytes === f.bytes)) return false;
    return (await size(path.join(this.dirOf(v), nameOf(f)))) === f.bytes;
  }

  private base(v: VariantSpec): DlState {
    return { model: v.model, variant: v.id, label: v.label, note: v.note, status: 'missing', done: 0, total: total(v), speed: 0, error: null, wait: null, room: null, dir: this.dirOf(v), drafter: !!v.drafter };
  }

  async scan(v: VariantSpec): Promise<DlState> {
    const now = this.live.get(key(v));
    if (now) return now.state;
    const before = this.states.get(key(v));
    const m = await this.readManifest(v);
    let done = 0;
    let complete = true;
    for (const f of v.files) {
      if (await this.isVerified(v, f, m)) {
        done += f.bytes;
        continue;
      }
      complete = false;
      done += await partDone(path.join(this.dirOf(v), nameOf(f)), f.bytes);
    }
    const s = { ...this.base(v), done, status: (complete ? 'done' : done > 0 ? 'paused' : 'missing') as DlStatus };
    if (before?.status === 'error' && !complete) {
      s.status = 'error';
      s.error = before.error;
      s.room = before.room;
    }
    this.states.set(key(v), s);
    return s;
  }

  async list(): Promise<DlState[]> {
    return Promise.all(this.all().map((v) => this.scan(v)));
  }

  busy(): boolean {
    return this.live.size > 0;
  }

  private tell(s: DlState): void {
    this.emit('state', { ...s });
  }

  private report(v: VariantSpec): Report | null {
    try {
      const r = JSON.parse(fs.readFileSync(this.jobOf(v) + '.status', 'utf8')) as Report;
      return r && typeof r.beat === 'number' && typeof r.status === 'string' ? r : null;
    } catch {
      return null;
    }
  }

  /** True while a downloader works on this job, no matter who started it. */
  private held(v: VariantSpec): boolean {
    try {
      const age = Date.now() - fs.statSync(this.jobOf(v)).mtimeMs;
      const r = this.report(v);
      return r ? RUNNING.includes(r.status) && alive(r.pid) && Date.now() - r.beat < 6 * SILENT_MS : age < SILENT_MS;
    } catch {
      return false;
    }
  }

  working(): boolean {
    return this.live.size > 0 || this.all().some((v) => this.held(v));
  }

  /** The state of a download, read from its files. Changes nothing on disk. */
  async peek(v: VariantSpec): Promise<DlState> {
    const now = this.live.get(key(v));
    if (now) return { ...now.state };
    const s = { ...(await this.scan(v)) };
    const r = this.report(v);
    if (this.held(v)) return r ? { ...s, status: r.status, done: r.done, total: r.total, speed: r.speed, wait: r.note, error: null } : { ...s, status: 'checking', error: null };
    return r?.status === 'error' && s.status !== 'done' ? { ...s, status: 'error', error: r.error ?? STOPPED } : s;
  }

  /** Waits until the downloader of a new job has reported, so that others can see that it runs. */
  async reported(model: string, variant: string, ms: number): Promise<void> {
    const v = this.find(model, variant);
    const until = Date.now() + ms;
    while (v && this.live.has(key(v)) && !this.report(v) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  }

  private clear(v: VariantSpec): void {
    const r = this.report(v);
    const free = !!r && (!RUNNING.includes(r.status) || !alive(r.pid));
    for (const end of ['', '.status', '.stop', '.new', '.status.new', ...(free ? ['.lock'] : [])]) {
      try {
        fs.rmSync(this.jobOf(v) + end, { force: true });
      } catch {
      }
    }
  }

  private helper(): string {
    const engine = this.paths.engine();
    const st = fs.statSync(engine);
    const dir = this.paths.home();
    const end = process.platform === 'win32' ? '.exe' : '';
    const name = `lmx-download-${Math.round(st.mtimeMs).toString(36)}${end}`;
    const exe = path.join(dir, name);
    fs.mkdirSync(dir, { recursive: true });
    if (!fs.existsSync(exe) || fs.statSync(exe).size !== st.size) {
      for (const old of fs.readdirSync(dir)) {
        if (!old.startsWith('lmx-download-') || old === name) continue;
        try {
          fs.rmSync(path.join(dir, old), { force: true });
        } catch {
        }
      }
      fs.copyFileSync(engine, exe + '.new');
      if (process.platform !== 'win32') fs.chmodSync(exe + '.new', 0o755);
      fs.renameSync(exe + '.new', exe);
    }
    return exe;
  }

  private launch(l: Live): void {
    const env = { ...process.env };
    if (env.APPIMAGE) delete env.LD_LIBRARY_PATH;
    delete env.ELECTRON_RUN_AS_NODE;
    const child = spawn(this.helper(), ['download', this.jobOf(l.variant)], { detached: true, stdio: 'ignore', windowsHide: true, cwd: this.paths.home(), env });
    child.on('error', () => {
      l.tries = 99;
      l.heard = 0;
    });
    child.unref();
    l.heard = Date.now();
  }

  private track(v: VariantSpec, s: DlState): Live {
    const l: Live = { variant: v, state: s, since: Date.now(), beat: 0, heard: Date.now(), tries: 0, stopping: 0 };
    this.live.set(key(v), l);
    this.states.set(key(v), s);
    this.watch();
    return l;
  }

  private watch(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.polling) return;
      this.polling = true;
      void this.poll().finally(() => (this.polling = false));
    }, POLL_MS);
  }

  private async poll(): Promise<void> {
    for (const l of [...this.live.values()]) {
      const r = this.report(l.variant);
      const now = Date.now();
      if (r && r.beat !== l.beat) {
        l.beat = r.beat;
        l.heard = now;
        if (r.status === 'done' || r.status === 'error' || r.status === 'paused') {
          await this.finish(l, r.status, r.error);
          continue;
        }
        Object.assign(l.state, { status: r.status, done: r.done, total: r.total, speed: r.speed, wait: r.note, error: null });
        this.tell(l.state);
      } else if (l.stopping && (now - l.stopping > STOP_MS || (r && !alive(r.pid)))) {
        await this.finish(l, 'paused', null);
      } else if (now - l.heard > SILENT_MS) {
        if (r && alive(r.pid) && now - l.heard < 6 * SILENT_MS) continue;
        l.tries += 1;
        if (l.tries > 3) {
          await this.finish(l, 'error', STOPPED);
          continue;
        }
        try {
          this.launch(l);
        } catch {
          await this.finish(l, 'error', STOPPED);
        }
      }
    }
    if (!this.live.size && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private async finish(l: Live, status: DlStatus, error: string | null, room: DlState['room'] = null): Promise<void> {
    this.live.delete(key(l.variant));
    this.states.delete(key(l.variant));
    this.clear(l.variant);
    const s = await this.scan(l.variant);
    if (status === 'error') {
      s.status = 'error';
      s.error = error ?? STOPPED;
      s.room = room;
    }
    this.tell(s);
  }

  async resume(): Promise<void> {
    for (const v of this.all()) {
      if (this.live.has(key(v)) || !fs.existsSync(this.jobOf(v))) continue;
      const r = this.report(v);
      if (r && (r.status === 'done' || r.status === 'paused' || r.status === 'error')) {
        this.clear(v);
        const s = await this.scan(v);
        if (r.status === 'error' && s.status !== 'done') Object.assign(s, { status: 'error', error: r.error ?? STOPPED });
        this.tell(s);
        continue;
      }
      const s = { ...(await this.scan(v)), status: 'checking' as DlStatus, error: null };
      const l = this.track(v, s);
      this.tell(s);
      if (this.held(v)) continue;
      try {
        this.launch(l);
      } catch {
        await this.finish(l, 'error', STOPPED);
      }
    }
  }

  drafter(model: string): string | null {
    return this.all().find((v) => v.model === model && v.drafter)?.id ?? null;
  }

  pause(model: string, variant: string): void {
    const l = this.live.get(`${model}/${variant}`);
    if (!l || l.stopping) return;
    l.stopping = Date.now();
    try {
      fs.writeFileSync(this.jobOf(l.variant) + '.stop', '');
    } catch {
    }
  }

  /** Pauses a download that this process may not follow yet. False when there is none. */
  async halt(model: string, variant: string): Promise<boolean> {
    const v = this.find(model, variant);
    if (!v) return false;
    if (!this.live.has(key(v))) {
      if (!fs.existsSync(this.jobOf(v))) return false;
      if (!this.held(v)) {
        this.clear(v);
        return true;
      }
      this.track(v, { ...(await this.scan(v)), status: 'checking', error: null });
    }
    this.pause(model, variant);
    await this.stopped(key(v));
    return true;
  }

  pauseAll(): void {
    for (const l of [...this.live.values()]) this.pause(l.variant.model, l.variant.id);
  }

  private async stopped(k: string): Promise<void> {
    const until = Date.now() + STOP_MS + 2000;
    while (this.live.has(k) && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  }

  async repair(model: string): Promise<void> {
    for (const v of this.all().filter((x) => x.model === model)) {
      if ((await this.scan(v)).status === 'done') await this.start(v.model, v.id, true);
    }
  }

  async remove(model: string, variant: string): Promise<DlState | null> {
    const v = this.find(model, variant);
    if (!v) return null;
    await this.halt(model, variant);
    const dir = this.dirOf(v);
    let failed = false;
    const drop = async (target: string) => {
      try {
        await fsp.rm(target, { force: true });
      } catch {
        failed = true;
      }
    };
    const own = await this.traces(dir, v.files.map(nameOf));
    for (const f of own.files) await drop(f);
    if (!failed) for (const p of own.empty) await fsp.rmdir(p).catch(() => {});
    this.states.delete(key(v));
    const s = await this.scan(v);
    if (!failed && !VARIANTS.includes(v)) {
      this.unregister(model, variant);
      s.status = 'missing';
      this.emit('removed', { model, variant });
    }
    if (failed) {
      s.status = 'error';
      s.error = 'Some files are still in use. Turn the model off, then try again.';
    }
    this.tell(s);
    return s;
  }

  async start(model: string, variant: string, recheck = false): Promise<void> {
    const v = this.find(model, variant);
    if (!v || this.live.has(key(v))) return;
    this.states.delete(key(v));
    const s = await this.scan(v);
    if (this.live.has(key(v))) return;
    if (this.held(v)) {
      const l = this.track(v, { ...s, status: 'checking', error: null });
      this.tell(l.state);
      return;
    }
    if (s.status === 'done' && !recheck) {
      this.tell(s);
      return;
    }
    Object.assign(s, { status: 'checking', speed: 0, error: null, wait: null, room: null });
    const l = this.track(v, s);
    this.tell(s);
    const fail = async (msg: string, room: DlState['room'] = null) => this.finish(l, 'error', msg, room);
    try {
      await fsp.mkdir(this.dirOf(v), { recursive: true });
      const need = Math.max(0, s.total - s.done) + (v.spare ?? 0);
      const st = await fsp.statfs(this.dirOf(v));
      const free = Number(st.bavail) * Number(st.bsize);
      if (free < need + 1e9) {
        await fail(`Not enough disk space. This needs ${((need + 1e9) / 1e9).toFixed(1)} GB free and the drive has ${(free / 1e9).toFixed(1)} GB.`, { need: need + 1e9, free });
        await fsp.rmdir(this.dirOf(v)).catch(() => {});
        await fsp.rmdir(path.dirname(this.dirOf(v))).catch(() => {});
        return;
      }
      await fsp.mkdir(this.paths.home(), { recursive: true });
      this.clear(v);
      const job = { model: v.model, variant: v.id, dir: this.dirOf(v), repo: v.repo, revision: v.revision, after: v.after ?? '', app: this.paths.app(), recheck, files: v.files.map((f) => ({ name: nameOf(f), url: fileUrl(v, f), bytes: f.bytes, sha256: f.sha256 })) };
      await fsp.writeFile(this.jobOf(v) + '.new', JSON.stringify(job, null, 1));
      await fsp.rename(this.jobOf(v) + '.new', this.jobOf(v));
      if (l.stopping) {
        await this.finish(l, 'paused', null);
        return;
      }
      this.launch(l);
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      const denied = err.syscall === 'mkdir' || err.syscall === 'statfs' || err.code === 'EACCES' || err.code === 'EPERM' || err.code === 'UNKNOWN';
      await fail(denied ? `LocalMaxxer could not write to ${path.dirname(this.dirOf(v))}. Choose another model folder in Settings, then try again.` : err.message || String(e));
    }
  }
}
