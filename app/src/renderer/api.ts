export interface HubHit {
  repo: string;
  downloads: number;
  likes: number;
  updated: string;
}

export interface HubRepo {
  repo: string;
  model: string;
  error?: string;
  probe: { arch: string; name: string; experts: number; used: number; layers: number; context: number; moe: boolean; runs: boolean } | null;
  variants: { id: string; label: string; note: string; bytes: number; parts: number; status: string }[];
}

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
  sees?: boolean;
  media?: 'image' | 'video';
}

export interface Version {
  id: string;
  quant: string;
  bits: number;
  bytes: number;
  parts: number;
  best: boolean;
  tok_s: number;
  place: 'gpu' | 'both' | 'ram' | 'disk';
  vram_gb: number;
  ram_gb: number;
  disk_gb: number;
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

export interface LockState {
  enabled: boolean;
  unlocked: boolean;
  fails: number;
  max: number;
}

export type UnlockResult = { ok: true; data: Record<string, unknown> } | { ok: false; left: number; wipe: boolean; unsaved?: boolean };

export interface Skill {
  id: string;
  name: string;
  description: string;
  tokens: number;
  file: string;
  dir: string;
  extras: number;
  added: number;
}

export interface LmxBridge {
  skills(): Promise<Skill[] | null>;
  skillPick(): Promise<string[] | null>;
  skillImport(path: string): Promise<{ skill?: Skill; error?: string } | null>;
  skillTexts(ids: string[]): Promise<(Skill & { text: string })[] | null>;
  skillRemove(id: string): Promise<boolean>;
  platform: string;
  demo: boolean;
  onboard: boolean;
  send(msg: object): Promise<boolean>;
  onEvent(cb: (msg: any) => void): () => void;
  setIcon(dataUrl: string): Promise<boolean>;
  status(): Promise<{ running: boolean; error: string | null } | null>;
  downloads(): Promise<{ dir: string; items: DlState[] } | null>;
  download(action: 'start' | 'pause' | 'remove', model: string, variant: string): Promise<boolean>;
  chooseModelsDir(): Promise<{ dir: string; error: string | null } | null>;
  reveal(model: string, variant: string): Promise<boolean>;
  setTheme(colors: { bar: string; symbols: string; back: string }): Promise<boolean>;
  coverButtons(on: boolean): Promise<boolean>;
  copy(text: string): Promise<boolean>;
  openLink(url: string): Promise<boolean>;
  agentSettings(patch?: Partial<AgentSettings>): Promise<AgentSettings | null>;
  chooseWorkspace(): Promise<string | null>;
  perf(patch?: { maxSpeed?: boolean; later?: boolean }): Promise<{ maxSpeed: boolean } | null>;
  showAgentBrowser(): Promise<boolean>;
  keepAwake(on: boolean): Promise<boolean>;
  hubSearch(q: string): Promise<{ hits?: HubHit[]; error?: string } | null>;
  look(q: string, kind: string): Promise<{ hits: Found[]; note?: string } | { open: string; pick?: string; media?: 'image' | 'video' } | { error: string } | null>;
  face(name: string): Promise<string | null>;
  openRepo(repo: string, media?: string): Promise<{ info: ModelInfo; versions: Version[]; downloads: number; likes: number; free: boolean } | { error: string } | null>;
  importModel(file?: string, again?: string): Promise<{ ok: boolean; model?: string; name?: string; error?: string } | null>;
  getModel(repo: string, variant: string, media?: string): Promise<{ ok: boolean; model?: string; error?: string }>;
  modelRepos(model: string): Promise<{ repos: string[]; error?: string } | null>;
  hubRepo(repo: string, model?: string): Promise<HubRepo | null>;
  hubAdd(repo: string, variant: string, model?: string): Promise<{ ok: boolean; model?: string; error?: string }>;
  lockState(): Promise<LockState | null>;
  unlock(pin: string): Promise<UnlockResult>;
  lockEnable(pin: string, data: Record<string, unknown>, plain: Record<string, string>): Promise<boolean>;
  lsRestore(): Promise<Record<string, string> | null>;
  version(): Promise<string | null>;
  bookLoad(): Promise<string | null>;
  bookSave(text: string): Promise<boolean>;
  bookSaveNow(text: string): boolean;
  lockDisable(pin: string): Promise<UnlockResult>;
  vaultSave(data: Record<string, unknown>): Promise<boolean>;
  lockNow(): Promise<boolean>;
  panic(): Promise<string[] | null>;
  browserBounds(r: { x: number; y: number; width: number; height: number } | null): Promise<boolean>;
  browserView(owner: string): Promise<boolean>;
  browserDrop(owner: string): Promise<boolean>;
  browserNav(action: string, arg?: number | string): Promise<unknown>;
  showItem(p: string): Promise<boolean>;
  pickFiles(): Promise<Attachment[]>;
  updateCheck(): Promise<UpdateInfo | null>;
  updateInstall(): Promise<string | null>;
  readFiles(paths: string[]): Promise<Attachment[]>;
  filePath(f: File): string;
  mediaUrl(p: string): Promise<string | null>;
  videosDir(): Promise<string | null>;
  existing(list: string[]): Promise<string[]>;
  alert(a: { id: string; name: string; label: string; look: import('./botface.js').Look; text: string; trial?: boolean; ask?: boolean }): Promise<boolean>;
  botFolder(id: string, name: string): Promise<string | null>;
  skillSave(id: string | null, text: string): Promise<{ skill?: Skill; error?: string } | null>;
  skillRaw(id: string): Promise<string | null>;
  openMediaDir(kind: 'videos' | 'images'): Promise<boolean>;
  pcPermission(): Promise<{ platform: string; accessibility: boolean; microphone: string; wayland: boolean } | null>;
  pcPermissionAsk(kind: 'accessibility' | 'microphone' | 'input'): Promise<boolean>;
  pcVoice(cfg: { whisper: string; lang: string; mic: string; gen: { model: string; variant?: string; context: number; turbo?: boolean; think_limit?: number } }): Promise<boolean>;
  videoPrefs(p: { fmt?: string; len?: string; sound?: string; voice?: string }): Promise<boolean>;
  imagesDir(): Promise<string | null>;
  copyImage(p: string): Promise<boolean>;
  videoWorkspace(id: string): Promise<string | null>;
  deleteVideo(req: { files: string[]; folder?: string }): Promise<number>;
  blobPut(id: string, data: string): Promise<boolean>;
  blobGet(id: string): Promise<string | null>;
  blobDrop(ids: string[]): Promise<boolean>;
  devicesState(): Promise<DevicesSnapshot | null>;
  devicesEnabled(on: boolean): Promise<DevicesSnapshot | null>;
  devicesSave(rec: Partial<DeviceRecord> & { name: string; type: 'ssh' | 'http' }): Promise<{ ok: boolean; device?: DeviceView; error?: string; snapshot: DevicesSnapshot } | null>;
  devicesRemove(id: string): Promise<DevicesSnapshot | null>;
  devicesProbe(id: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot } | null>;
  devicesLoad(id: string, model?: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot } | null>;
  devicesUnload(id: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot } | null>;
  devicesDownload(id: string, catalogKey: string): Promise<{ ok: boolean; error?: string; snapshot: DevicesSnapshot } | null>;
  devicesCancelDownload(id: string): Promise<DevicesSnapshot | null>;
  devicesStopTask(taskId: string): Promise<DevicesSnapshot | null>;
  devicesImportDistragent(): Promise<{ ok: boolean; imported: number; error?: string; snapshot: DevicesSnapshot } | null>;
}

export interface SshDeviceConfig {
  user: string;
  host: string;
  backend?: 'llama' | 'lmx';
  interfaceAlias?: string;
  hostKeyAlias?: string;
  mac?: string;
  identityFile?: string;
  knownHostsFile?: string;
  remotePort: number;
  localPort: number;
  remoteModelDir: string;
  remoteLlamaBin: string;
  remoteLmxBin?: string;
  remoteLdPath?: string;
}

export interface HttpDeviceConfig {
  baseUrl: string;
  apiKey?: string;
}

export interface DeviceRecord {
  id: string;
  name: string;
  hostLabel: string;
  type: 'ssh' | 'http';
  role: string;
  capabilities: string[];
  gpu: string;
  vramGb: number;
  ramGb: number;
  selectedModel: string;
  ctxSize: number;
  turbo?: boolean;
  resumeOnStart?: boolean;
  ssh?: SshDeviceConfig;
  http?: HttpDeviceConfig;
}

export interface RemoteModelInfo {
  id: string;
  sizeGb?: number;
  path?: string;
  vision?: boolean;
  turbo?: boolean;
}

export interface DeviceHardware {
  online: boolean;
  gpu?: string;
  vramUsedGb?: number;
  vramTotalGb?: number;
  ramUsedGb?: number;
  ramTotalGb?: number;
  hasMmproj?: boolean;
  mmprojPath?: string;
  draftPath?: string;
  lastChecked?: number;
}

export type DeviceStatus = 'offline' | 'idle' | 'downloading' | 'loading' | 'loaded' | 'busy' | 'error';

export interface CatalogVariant {
  key: string;
  model: string;
  variant: string;
  name: string;
  label: string;
  note: string;
  dir: string;
  totalBytes: number;
  primaryFile: string;
  onMainPc: boolean;
  vision?: boolean;
  turbo?: boolean;
}

export interface DeviceDownloadState {
  key: string;
  label: string;
  fileName: string;
  fileIndex: number;
  fileCount: number;
  doneBytes: number;
  totalBytes: number;
  speedBps: number;
  method: 'lan' | 'hf' | 'relay';
}

export interface DelegateTaskView {
  id: string;
  deviceId: string;
  deviceName: string;
  model: string;
  prompt: string;
  thinking: string;
  output: string;
  prefillRead?: number;
  prefillTotal?: number;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  tokS?: number;
  error?: string;
}

export interface DeviceView extends DeviceRecord {
  status: DeviceStatus;
  loadedModel: string | null;
  availableModels: RemoteModelInfo[];
  hardware: DeviceHardware;
  activeTasks: DelegateTaskView[];
  download: DeviceDownloadState | null;
  lastTokS?: number;
  error: string | null;
}

export interface DevicesSnapshot {
  enabled: boolean;
  devices: DeviceView[];
  tasks: DelegateTaskView[];
  catalog: CatalogVariant[];
  hasDistragent: boolean;
}

export interface AgentSettings {
  browser: 'hidden' | 'visible';
  search: 'mixed' | 'google' | 'duckduckgo' | 'bing' | 'brave';
  workspace: string;
}

export type DlStatus = 'missing' | 'downloading' | 'checking' | 'verifying' | 'preparing' | 'paused' | 'done' | 'error';

export interface DlState {
  model: string;
  variant: string;
  label: string;
  note: string;
  status: DlStatus;
  wait?: string | null;
  room?: { need: number; free: number } | null;
  done: number;
  total: number;
  speed: number;
  error: string | null;
  dir: string;
  drafter?: boolean;
  eyes?: boolean;
  info?: ModelInfo;
  own?: string;
}

declare global {
  interface Window {
    lmx: LmxBridge;
  }
}

export interface Gpu {
  index: number;
  name: string;
  vendor: string;
  discrete: boolean;
  vram_gb: number;
  usable_vram_gb: number;
  vulkan: string;
  driver: string;
  resizable_bar: boolean;
  int8_dot_accel: boolean;
  coop_matrix_usable: boolean;
  kernel_path: string;
  backend: string;
}

export interface HwReport {
  cpu: {
    brand: string;
    physical_cores: number;
    logical_processors: number;
    perf_cores: number;
    efficiency_cores: number;
    l2_mb: number;
    l3_mb: number;
    kernel_path: string;
    isa: Record<string, boolean>;
  };
  ram: {
    total_gb: number;
    installed_gb?: number;
    available_gb: number;
    type: string;
    speed_mts: number;
    sticks: number;
    mismatched_sticks: boolean;
  };
  gpus: Gpu[];
  primary_gpu: number | null;
  gpu_error: string | null;
}

export interface Bench {
  ram: { read_gbs: number; read_gbs_1t: number; threads: number };
  gpu: { vram_bw_gbs: number; h2d_gbs: number; d2h_gbs: number; h2d_queue: string } | null;
  gpu_error: string | null;
}

export interface UpdateInfo {
  current: string;
  latest: string | null;
  newer: boolean;
  notes: string;
  asset: { name: string; url: string; size: number } | null;
  configured: boolean;
  installable: boolean;
  error?: string;
}

export interface Attachment {
  name: string;
  path: string;
  kind: 'text' | 'doc' | 'image' | 'other';
  size: number;
  text?: string;
  truncated?: boolean;
  data?: string;
  error?: string;
}

export interface ModelPlan {
  pack: string;
  pack_label: string;
  mode: string;
  tok_s_low: number;
  tok_s_high: number;
  tok_s_ceiling: number;
  hit_rate: number;
  experts_resident: number;
  residency: number;
  vram_cache_gb: number;
  vram_needed_gb: number;
  ram_needed_gb: number;
  download_gb: number;
  prefill_8k_s: number;
}

export interface ModelRec {
  id: string;
  name: string;
  short?: string;
  turbo?: boolean;
  runs?: boolean;
  arch?: string;
  vision?: boolean;
  tools?: boolean;
  moe?: boolean;
  thinks?: boolean;
  own?: boolean;
  maker: string;
  released: string;
  context: string;
  blurb: string;
  aa_index: number | null;
  available_in: string;
  fits: boolean;
  best: boolean;
  fastest: boolean;
  plan?: ModelPlan;
  context_max?: number;
  context_max_model?: number;
  kv_kb_per_token?: number;
  variants?: { id: string; label: string; download_gb: number; fits: boolean; tok_s: number | null }[];
}

export interface Plan {
  tier: { gpu_class: string; headline: string; primary_target: boolean };
  budget: {
    cpu_only: boolean;
    usable_vram_gb: number;
    ram_total_gb: number;
    ram_budget_gb: number;
    gpu_bw_gbs: number;
    ram_bw_gbs: number;
    pcie_gbs: number;
    measured: boolean;
  };
  warnings: { level: string; title: string; text: string }[];
  models: ModelRec[];
  estimate_note: string;
}

type Listener = (m: any) => void;
const listeners = new Set<Listener>();
let seq = 0;

export function initEvents(): void {
  window.lmx.onEvent((m) => listeners.forEach((l) => l(m)));
}

export function on(cb: Listener): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function newId(prefix = 'r'): string {
  seq += 1;
  return `${prefix}${Date.now().toString(36)}${seq.toString(36)}`;
}

export function send(msg: object): Promise<boolean> {
  return window.lmx.send(msg);
}

export function request<T = any>(
  msg: { type: string; [k: string]: unknown },
  doneTypes: string[],
  onProgress?: (m: any) => void,
  timeoutMs = 120_000,
): Promise<T> {
  const id = newId();
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error('The engine did not answer in time.'));
    }, timeoutMs);
    const off = on((m) => {
      if (!m || m.id !== id) return;
      if (m.type === 'error') {
        clearTimeout(timer);
        off();
        reject(new Error(m.message));
      } else if (doneTypes.includes(m.type)) {
        clearTimeout(timer);
        off();
        resolve(m as T);
      } else {
        onProgress?.(m);
      }
    });
    send({ ...msg, id }).then((ok) => {
      if (!ok) {
        clearTimeout(timer);
        off();
        reject(new Error('The engine is not running.'));
      }
    });
  });
}
