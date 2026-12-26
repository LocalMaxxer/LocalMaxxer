import { AgentSettings, Bench, HwReport, ModelRec, Plan, RemoteSettings, newId, on, request, send } from './api.js';
import { tiers as sharedTiers, myTier, withBits, needRam } from './tiers.js';
import { FileRef, drop as dropFiles, fileChip, forModel, fromDataUrl, ingest, missing as filesMissing, prefetch } from './files.js';
import { Step, ToolHandlers, agentHistory, fileOf, patchToolGroup, patchToolRow, summary as stepSummary, toolGroup, toolRow } from './agent.js';
import { clear, fmt, h, icon, logo, pcMark, fitRow } from './dom.js';
import { chooseFolder, downloadPanel, modelsFolder, variantOf as dlVariantOf, variantsOf, watch } from './downloads.js';
import { VIDEO_VOICES, voiceControl, voiceReady, voiceSettings } from './voices.js';
import { copyButton, renderMarkdown } from './markdown.js';
import { primaryGpu } from './onboarding.js';
import { Job, JobRun, VIDEO_FORMATS, describe, jobPage, newJob, nextRun, whenText } from './jobs.js';
import { askPin, confirmPanic, lockOrSetup, setupPin } from './lock.js';
import { MediaItem, PanelTask, TaskStep, TermEntry, createPanel } from './panel.js';
import { IMAGE_VARIANTS, ImageItem, ImageMode, ImageRun, SIZES, chosenImage, createImageView, imageDone, imageParts, imageReady, imageSize, mergePrompt, setImageVariant, startImageDownload, threadOf } from './images.js';
import { iconPop } from './popover.js';
import { Recorder, microphones, transcribe } from './voice.js';
import { openVersions } from './versions.js';
import { PaletteItem, openPalette } from './palette.js';
import { notify, setNotesRight } from './notes.js';
import { select } from './select.js';
import { ThemePref, setThemePref, themePref } from './theme.js';
import * as store from './store.js';

interface Stats {
  tokens: number;
  ttft_ms: number;
  tok_s: number;
  prompt_tokens: number;
  prefilled_tokens: number;
  context_used?: number;
  context_full?: boolean;
  actions?: number;
  files_changed?: number;
  lines_added?: number;
  lines_removed?: number;
  // Remote mode: prefill vs pure decode split (tok_s = tokens / decode).
  prefill_ms?: number;
  decode_ms?: number;
}

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  reasoning?: string;
  thinkMs?: number;
  stats?: Stats;
  cancelled?: boolean;
  cutoff?: boolean;
  agent?: boolean;
  steps?: Step[];
  at?: number;
  ms?: number;
  files?: FileRef[];
}

interface Chat {
  id: string;
  title: string;
  created: number;
  updated: number;
  model?: string;
  messages: Msg[];
  ctxUsed?: number;
  summary?: string;
  summaryUpTo?: number;
  allow?: string[];
  folder?: string;
  jobId?: string;
  tools?: boolean;
  video?: boolean;
  pc?: boolean;
  vfmt?: string;
  vsound?: string;
  vlen?: string;
  voice?: string;
}

const VIDEO_LENGTHS: { id: string; label: string; note: string }[] = [
  { id: 'auto', label: 'Auto', note: '' },
  { id: '5', label: '5 s', note: 'exactly 5 seconds (video.duration = 5): one or two quick shots' },
  { id: '10', label: '10 s', note: 'exactly 10 seconds (video.duration = 10)' },
  { id: '15', label: '15 s', note: 'exactly 15 seconds (video.duration = 15)' },
  { id: '30', label: '30 s', note: 'exactly 30 seconds (video.duration = 30)' },
  { id: '60', label: '60 s', note: 'exactly 60 seconds (video.duration = 60)' },
  { id: 'custom', label: 'Custom', note: '' },
];
const customSecs = (v: string | undefined): number | null => {
  const n = Number(v);
  return v && /^\d+$/.test(v) && !VIDEO_LENGTHS.some((l) => l.id === v) && n >= 1 && n <= 300 ? n : null;
};
interface VideoItem {
  path: string;
  name: string;
  thumb?: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  bytes: number;
  codec: string;
  audio: boolean;
  created: number;
  chatId?: string;
}


export interface MainCtx {
  hw: HwReport;
  bench: Bench | null;
  plan: Plan;
  modelId: string | null;
}

const MAX_CHATS = 500;
const DAY = 86_400_000;
const CTX_STEPS = [4096, 8192, 16384, 32768, 65536, 98304, 131072, 196608, 262144, 393216, 524288, 786432, 1048576];

const GREETINGS: [number, number, string[]][] = [
  [0, 5, ['Late night maxxing', 'Night owl maxxing', 'Burning the midnight oil?']],
  [5, 9, ['Early coffee maxxing', 'Rise and maxx', 'Early bird maxxing']],
  [9, 12, ['Ready for some local maxxing?', 'Morning maxxing', 'Fresh brain, fresh maxxing']],
  [12, 17, ['Afternoon maxxing', 'Ready for some local maxxing?', 'Midday maxxing']],
  [17, 22, ['Evening maxxing', 'Ready for some local maxxing?', 'After-hours maxxing']],
  [22, 24, ['Late night maxxing', 'One more prompt?', 'Night shift maxxing']],
];

function greeting(): string {
  const hr = new Date().getHours();
  const set = GREETINGS.find(([a, b]) => hr >= a && hr < b)?.[2] ?? ['Ready for some local maxxing?'];
  return set[Math.floor(Math.random() * set.length)];
}

function groupLabel(ts: number): string {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  if (ts >= startOfToday) return 'Today';
  if (ts >= startOfToday - DAY) return 'Yesterday';
  if (ts >= startOfToday - 7 * DAY) return 'Previous 7 days';
  if (ts >= startOfToday - 30 * DAY) return 'Previous 30 days';
  return new Date(ts).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
}

function iconBtn(name: string, title: string, onclick: () => void, extra = ''): HTMLButtonElement {
  return h('button', { class: `icon-btn ${extra}`, type: 'button', 'data-tip': title, 'aria-label': title, onclick }, icon(name, 17)) as HTMLButtonElement;
}

const ctxLabel = (n: number) => (n >= 1048576 ? `${n / 1048576}M` : `${n / 1024}K`);
const gbOf = (mb: number | null) => (mb === null ? '—' : `${fmt(mb / 1024, 1)} GB`);

// Subtle prefill/decode breakdown shown next to tok/s. Only remote runs
// report these fields; local engine runs omit them and render nothing.
function rateSplit(s: Stats): HTMLElement | null {
  if (s.prefill_ms === undefined || s.decode_ms === undefined) return null;
  return h(
    'span',
    { title: 'Time the model spent reading the prompt (prefill) vs streaming tokens back (decode). tok/s counts decode time only.' },
    `prefill ${fmt(s.prefill_ms)} ms · decode ${fmt(s.decode_ms)} ms`,
  );
}

let tbCleanup: (() => void) | null = null;

export function runMain(root: HTMLElement, ctx: MainCtx, onRescan: () => void): void {
  let chats: Chat[] = store
    .load<Chat[]>('chats', [])
    .map((c) => ({ ...c, updated: c.updated ?? c.created ?? Date.now() }))
    .sort((a, b) => b.updated - a.updated);
  let current: Chat | null = null;
  let active: { id: string; msg: Msg; body: HTMLElement; sentAt: number; firstAt: number | null; tokens: number; thinkAt: number | null; kind: 'chat' | 'compact'; upTo?: number; turn: number; chat?: Chat; promptTokens?: number; turnTokens?: number; meterAt?: number } | null = null;
  let renderQueued = false;
  let query = '';
  let pendingDelete: string | null = null;
  let pendingTimer: number | undefined;
  let collapsed = store.load<boolean>('sidebarCollapsed', false);
  type Effort = 'off' | 'low' | 'high' | 'xhigh';
  let effort: Effort = store.load<Effort>('effort', store.load<boolean>('thinking', false) ? 'high' : 'off');
  let thinking = effort !== 'off';
  let toolsOn = false;
  const chatTools = (): boolean => current?.tools ?? toolsOn;
  let permMode = store.load<'bypass' | 'ask'>('permMode', 'bypass');
  const RESEARCH = { quick: { lookups: 4, secs: 90 }, balanced: { lookups: 8, secs: 240 }, deep: { lookups: 16, secs: 600 } };
  const THINK = { short: 1000, medium: 3000, long: 12000, none: 0 };
  type Research = keyof typeof RESEARCH;
  type ThinkLimit = keyof typeof THINK;
  const research = (): Research => { const v = store.load<string>('researchLimit', 'balanced'); return v in RESEARCH ? (v as Research) : 'balanced'; };
  const thinkLimit = (): ThinkLimit => { const v = store.load<string>('thinkLimit', 'medium'); return v in THINK ? (v as ThinkLimit) : 'medium'; };
  let draftFolder: string | null = store.load<string | null>('lastFolder', null);
  const folderOf = (): string | null => current?.folder ?? (current && current.messages.length ? agentCfg?.workspace ?? null : draftFolder);
  async function pickFolder(): Promise<string | null> {
    const p = await window.lmx.chooseWorkspace();
    if (!p) return null;
    draftFolder = p;
    store.save('lastFolder', p);
    if (current) {
      current.folder = p;
      persist();
    }
    renderControls();
    return p;
  }
  let agentCfg: AgentSettings | null = null;
  let remoteOn = false;
  let remoteCfg: RemoteSettings | null = null;
  let maxSpeed = false;
  void window.lmx.perf().then((p) => {
    maxSpeed = !!p?.maxSpeed;
  });
  void window.lmx.agentSettings().then((s) => {
    agentCfg = s;
    renderControls();
  });
  void window.lmx.remoteConfig().then((s) => {
    if (s && typeof s === 'object') {
      remoteCfg = s as RemoteSettings;
      remoteOn = remoteCfg.enabled === true;
      renderControls();
    }
  });
  interface Task { id: string; title: string; kind: 'agent' | 'shell'; started: number; ended?: number; state: string; chatId?: string; actions?: number; files?: number; added?: number; removed?: number; exit?: number }
  const tasks = new Map<string, Task>();
  let view: 'chat' | 'models' | 'job' | 'image' = 'chat';
  let jobs: Job[] = store.load<Job[]>('jobs', []);
  type SideMode = 'chats' | 'image' | 'video' | 'jobs';
  let sideMode = store.load<SideMode>('sideMode', 'chats');
  let videos: VideoItem[] = store.load<VideoItem[]>('videos', []);
  let images: ImageItem[] = store.load<ImageItem[]>('images', []);
  let imageRun: ImageRun | null = null;
  let imageMode = false;
  let imageThread: string | null = images[0] ? threadOf(images[0]) : null;
  const threadItems = (tid: string | null): ImageItem[] => (tid ? images.filter((x) => threadOf(x) === tid).sort((a, b) => a.created - b.created) : []);
  let imagesRoot: string | null = null;
  void window.lmx.imagesDir().then((d) => (imagesRoot = d));
  let videoDraft: { id: string; folder: string } | null = null;
  let pcOn = false;
  const isPcChat = (): boolean => !isVideoChat() && !!(current ? current.pc ?? pcOn : pcOn);
  const pcModel = () => ctx.plan.models.find((m) => /^qwen4/i.test(m.id)) ?? null;
  const PC_MIN_CTX = 32768;
  let videosRoot: string | null = null;
  void window.lmx.videosDir().then((d) => (videosRoot = d));
  const isVideoChat = (): boolean => (current ? !!current.video : sideMode === 'video');
  const mediaCache = new Map<string, Promise<string | null>>();
  const mediaUrl = (p: string): Promise<string | null> => {
    let u = mediaCache.get(p);
    if (!u) {
      u = window.lmx.mediaUrl(p).catch(() => null);
      mediaCache.set(p, u);
    }
    return u;
  };
  let currentJob: Job | null = null;
  const saveJobs = () => store.save('jobs', jobs);
  let loadedId: string | null = null;
  let loadedCtx = 0;
  let loading = false;
  let loadedVariant: string | null = null;
  let downloaded = new Set<string>();
  let mem: { ram_mb: number | null; vram_mb: number | null } = { ram_mb: null, vram_mb: null };
  const hello = greeting();

  const model = () => ctx.plan.models.find((m) => m.id === ctx.modelId) ?? ctx.plan.models.find((m) => m.best) ?? null;
  const short = (m: ModelRec | null) => m?.short ?? m?.name ?? 'the model';
  const haveModel = () => remoteOn || (!!model() && downloaded.has(model()!.id));
  const ctxSteps = () => CTX_STEPS.filter((s) => s <= (model()?.context_max_model ?? 32768));
  const ctxMax = () => model()?.context_max ?? 32768;
  const VIDEO_MIN_CTX = 32768;
  const contextLen = () => {
    const c = Math.min(store.load<number>('context', 32768), ctxMax());
    return isVideoChat() ? Math.max(c, Math.min(VIDEO_MIN_CTX, ctxMax())) : c;
  };
  if (!store.load<boolean>('videoDefaults2', false)) {
    store.save('videoLength', '5');
    store.save('videoVoice', 'off');
    store.save('videoDefaults2', true);
  }
  const videoPick = () => ({
    fmt: current?.vfmt ?? store.load<string>('videoFormat', 'tiktok'),
    len: current?.vlen ?? store.load<string>('videoLength', '5'),
    voice: current?.voice ?? store.load<string>('videoVoice', 'off'),
    sound: current?.vsound ?? store.load<string>('videoSound', 'on'),
  });
  const setVideoPick = (k: 'fmt' | 'len' | 'voice' | 'sound', v: string) => {
    store.save(k === 'fmt' ? 'videoFormat' : k === 'len' ? 'videoLength' : k === 'sound' ? 'videoSound' : 'videoVoice', v);
    if (current?.video) {
      if (k === 'fmt') current.vfmt = v;
      else if (k === 'len') current.vlen = v;
      else if (k === 'sound') current.vsound = v;
      else current.voice = v;
      persist();
    }
    renderControls();
  };
  const videoNote = (c: Chat): string => {
    const f = VIDEO_FORMATS.find((x) => x.id === (c.vfmt ?? 'tiktok')) ?? VIDEO_FORMATS[0];
    const cs = customSecs(c.vlen);
    const l = cs ? { id: String(cs), label: `${cs} s`, note: `exactly ${cs} seconds (video.duration = ${cs})` } : VIDEO_LENGTHS.find((x) => x.id === (c.vlen ?? 'auto'));
    const soundOff = (c.vsound ?? 'on') === 'off';
    const v = voiceReady() ? VIDEO_VOICES.find((x) => x.id === c.voice) : undefined;
    const dims = f.id === 'youtube' ? [1920, 1080] : f.id === 'square' ? [1080, 1080] : [1080, 1920];
    const parts = [`Format: ${f.note}. Use exactly video = { width: ${dims[0]}, height: ${dims[1]} } and lay every shot out for that shape (the app renders at this size).`];
    if (l?.note) parts.push(`Length: ${l.note}.`);
    if (soundOff && !v) parts.push('Sound: off. Leave audio out completely: no music, no sound effects and no narration. The app renders the video silent.');
    else if (soundOff && v) parts.push(`Sound: off, narration only. No music and no sound effects. Narrator: the ${v.label} voice. Write a narration and put it in audio.voice = { voice: "${v.id}", lines: [[time, "line"], ...] }; show it with captions(ctx, W, H, t, audio.voice). Put nothing else in audio.`);
    else parts.push(!v ? 'Narrator: none. Do not add a voice; tell the story with pictures, on-screen text, music and sound.' : `Narrator: the ${v.label} voice. Write a narration and put it in audio.voice = { voice: "${v.id}", lines: [[time, "line"], ...] }; show it with captions(ctx, W, H, t, audio.voice).`);
    return `Video settings the user picked in the app (follow them unless their message says otherwise): ${parts.join(' ')}`;
  };

  const variantOf = (id: string) => store.load<string | null>(`variant.${id}`, null) ?? ctx.plan.models.find((x) => x.id === id)?.plan?.pack ?? null;
  const turboOf = (_id: string) => true;
  const loadModel = (id: string) => {
    loading = true;
    loadedVariant = variantOf(id);
    renderControls();
    renderNav();
    send({ type: 'load', model: id, context: contextLen(), variant: variantOf(id) ?? undefined, turbo: turboOf(id) });
  };
  const unloadModel = () => send({ type: 'unload' });

  const ctlRow = h('div', { class: 'ctl-row' });
  const vidRow = h('div', { class: 'vid-row hidden' });
  const vidVoice = voiceControl({ cls: 'iv-size iv-sel', value: () => videoPick().voice, pick: (v) => setVideoPick('voice', v), disabled: () => !!active });
  const fitVideo = fitRow(vidRow, vidVoice.el);
  const headCtl = h('div', { class: 'head-ctl' });
  const ctxRing = h('button', { class: 'chip ctx-meter', type: 'button' });
  const compactBar = h('div', { class: 'compact-bar hidden' });
  const tasksBtn = h('button', { class: 'tasks-btn', type: 'button', title: 'Show the side panel: tasks, terminal, browser and context' });
  const pickerMenu = h('div', { class: 'ctl-menu hidden' });
  const closePicker = () => {
    pickerMenu.classList.add('hidden');
    document.removeEventListener('mousedown', onDocPicker);
  };
  const onDocPicker = (e: Event) => {
    const t = e.target as HTMLElement;
    if (!pickerMenu.contains(t) && !t.closest?.('.ctl-model')) closePicker();
  };
  function modelList(close: () => void, loadNow: boolean): HTMLElement[] {
    const ready = ctx.plan.models.filter((m) => m.runs !== false && (downloaded.has(m.id) || variantsOf(m.id).some((v) => v.status === 'done')));
    if (!ready.length) return remoteOn
      ? [h('div', { class: 'ctl-empty' }, `Served remotely: ${remoteCfg?.model ?? 'your remote model'} — nothing to download on this PC.`)]
      : [h('div', { class: 'ctl-empty' }, 'No models downloaded yet')];
    return ready.flatMap((m) => {
      const vs = variantsOf(m.id).filter((v) => v.status === 'done');
      return (vs.length ? vs : [null]).map((v) => {
        const sel = m.id === model()?.id && (!v || variantOf(m.id) === v.variant);
        const isLoaded = loadedId === m.id && (!v || loadedVariant === v.variant);
        return h('button', {
          class: `ctl-item ${(loadNow ? isLoaded : sel) ? 'on' : ''}`,
          type: 'button',
          disabled: loadNow && (loading || !!active),
          onclick: () => {
            close();
            if (v) store.save(`variant.${m.id}`, v.variant);
            const reload = !!v && loadedId === m.id && loadedVariant !== v.variant && !active;
            selectModel(m.id);
            if (reload) loadModel(m.id);
            else if (loadNow && loadedId !== m.id && !loading && !active) loadModel(m.id);
          },
        }, h('span', { class: 'ctl-item-name' }, m.name), h('span', { class: 'ctl-item-sub' }, [v?.label, isLoaded ? 'Loaded' : null, m.turbo ? 'Turbo' : null].filter(Boolean).join(' · ')));
      });
    });
  }

  const tbMenu = h('div', { class: 'ctl-menu tb-menu hidden' });
  const closeTbMenu = () => {
    tbMenu.classList.add('hidden');
    document.removeEventListener('mousedown', onDocTb);
    document.removeEventListener('keydown', onKeyTb);
  };
  const onDocTb = (e: Event) => {
    const t = e.target as HTMLElement;
    if (!tbMenu.contains(t) && !t.closest?.('.status-pill')) closeTbMenu();
  };
  const onKeyTb = (e: KeyboardEvent) => {
    if (e.key === 'Escape') closeTbMenu();
  };
  function renderTbMenu() {
    const lm = loadedId ? ctx.plan.models.find((x) => x.id === loadedId) ?? null : null;
    const iv = chosenImage();
    const head = imageRun
      ? h('div', { class: 'ctl-empty' }, 'Making an image · stop it in the Image tab to switch models')
      : lm
        ? h('button', { class: 'ctl-item power', type: 'button', disabled: loading || !!active, title: active ? 'Stop the reply first' : 'Unload and free the memory', onclick: () => { closeTbMenu(); unloadModel(); } }, icon('power', 14), `Offload ${withBits(short(lm), loadedVariant)}`)
        : imageMode
          ? h('button', { class: 'ctl-item power', type: 'button', onclick: () => { closeTbMenu(); send({ type: 'unload' }); } }, icon('power', 14), 'Offload Qwen-Image-2.1')
          : h('div', { class: 'ctl-empty' }, loading ? 'Loading…' : 'Pick a model to load it now');
    const imageItem = imageDone(iv)
      ? [h('div', { class: 'ctl-sep-label' }, 'Image generation'),
         h('button', { class: `ctl-item ${imageMode ? 'on' : ''}`, type: 'button', disabled: !!imageRun || !!active || loading, title: 'Only one model runs at a time: this offloads the chat model', onclick: () => { closeTbMenu(); send({ type: 'image_load' }); loadedId = null; setSideMode('image'); } },
           h('span', { class: 'ctl-item-name' }, 'Qwen-Image-2.1 Turbo'),
           h('span', { class: 'ctl-item-sub' }, [IMAGE_VARIANTS[iv]?.bits, imageRun ? 'Working' : imageMode ? 'Loaded' : null].filter(Boolean).join(' · ')))]
      : [];
    tbMenu.replaceChildren(
      head,
      ...(imageRun ? [] : modelList(closeTbMenu, true)),
      ...imageItem,
      h('button', { class: 'ctl-item manage', type: 'button', onclick: () => { closeTbMenu(); openSettingsAt('models'); } }, icon('layers', 14), 'Manage models'),
    );
  }
  function openTbMenu(anchor: HTMLElement) {
    renderTbMenu();
    const r = anchor.getBoundingClientRect();
    tbMenu.style.top = `${Math.round(r.bottom + 6)}px`;
    tbMenu.style.right = `${Math.max(8, Math.round(window.innerWidth - r.right))}px`;
    tbMenu.classList.remove('hidden');
    document.addEventListener('mousedown', onDocTb);
    document.addEventListener('keydown', onKeyTb);
  }
  const onTbEvent = (e: Event) => {
    const anchor = (e as CustomEvent<HTMLElement>).detail;
    if (tbMenu.classList.contains('hidden') && anchor) openTbMenu(anchor);
    else closeTbMenu();
  };
  tbCleanup?.();
  window.addEventListener('lmx:model-menu', onTbEvent);
  document.body.append(tbMenu);
  tbCleanup = () => {
    closeTbMenu();
    window.removeEventListener('lmx:model-menu', onTbEvent);
    tbMenu.remove();
  };
  document.querySelector('.status-pill')?.classList.add('clickable');

  function openPicker() {
    const cur = model();
    const curOn = !!cur && loadedId === cur.id;
    pickerMenu.replaceChildren(
      cur && haveModel() && !remoteOn
        ? h('button', { class: 'ctl-item power', type: 'button', disabled: loading || !!active, onclick: () => { closePicker(); if (curOn) unloadModel(); else loadModel(cur.id); } }, icon('power', 14), curOn ? `Unload ${short(cur)}` : `Load ${short(cur)} now`)
        : h('span', null),
      ...modelList(closePicker, false),
      h('button', { class: 'ctl-item manage', type: 'button', onclick: () => { closePicker(); openSettingsAt('models'); } }, icon('layers', 14), 'Manage models'),
    );
    pickerMenu.classList.add('up');
    pickerMenu.classList.remove('hidden');
    document.addEventListener('mousedown', onDocPicker);
  }

  function selectModel(id: string) {
    ctx.modelId = id;
    store.save('model', id);
    if (current) {
      current.model = id;
      if (current.messages.length) persist();
    }
    if (loadedId && loadedId !== id && downloaded.has(id) && !active) loadModel(id);
    renderAll();
  }

  function renderControls() {
    const m = model();
    const have = haveModel();
    const on = !!m && loadedId === m.id;
    const state = loading ? 'loading' : on ? 'on' : 'off';
    const modelChip = h('button', { class: `chip ctl-model ${on || remoteOn ? 'live' : ''}`, type: 'button', title: remoteOn ? `Answered by your remote computer${remoteCfg?.model ? ` (${remoteCfg.model})` : ''} · click to switch models` : !have ? 'Not downloaded yet' : loading ? 'Loading…' : on ? 'Loaded · click to switch or unload' : 'Not loaded · loads on first message', onclick: () => (pickerMenu.classList.contains('hidden') ? openPicker() : closePicker()) },
      h('span', { class: `chip-dot ${remoteOn ? 'on' : state}` }), h('span', { class: 'chip-text' }, remoteOn ? `Remote: ${remoteCfg?.model ?? short(m)}` : m ? withBits(short(m), on ? loadedVariant ?? variantOf(m.id) : variantOf(m.id)) : short(m)), icon('chevron', 13));
    const tooSmall = (s: number) => isVideoChat() && s < VIDEO_MIN_CTX;
    const ctxSel = select(
      ctxSteps().map((s) => ({ value: String(s), label: `${ctxLabel(s)} context`, disabled: s > ctxMax() || tooSmall(s), sub: s > ctxMax() ? 'Does not fit in this PC’s memory' : tooSmall(s) ? 'Too small for videos: the video guide and script need about 20K' : undefined })),
      String(contextLen()),
      (v) => {
        const n = Number(v);
        store.save('context', n);
        if (loadedId && loadedCtx !== n && !active) {
          loadModel(loadedId);
          toast(`Reloading with ${ctxLabel(n)} context…`);
        }
        renderMeter();
      },
      { cls: 'chip', title: 'How much of the conversation the model can see', up: true },
    );
    const ws = folderOf() ?? '';
    const wsName = ws.split(/[\\/]/).filter(Boolean).pop() ?? ws;
    const canTools = m?.tools !== false;
    const tOn = chatTools() && canTools;
    const toolsPop = !canTools ? h('button', { class: 'ctl-icon', type: 'button', disabled: true, 'data-tip': `Tools: ${short(m)} can only chat for now` }, icon('wrench', 16)) : iconPop({
      icon: 'wrench', tip: tOn ? 'Tools: on' : 'Tools: off', on: tOn, width: 310,
      sections: () => [{
        title: 'Tools in this chat',
        items: [
          { label: 'On', sub: 'The AI can work with files, run commands and use the web for agentic tasks.', checked: tOn, onClick: () => setChatTools(true) },
          { label: 'Off', sub: 'Runs faster, but the AI can only chat. It cannot do agentic tasks.', checked: !tOn, onClick: () => setChatTools(false) },
        ],
      }],
    });
    const folderPop = true
      ? iconPop({
          icon: 'folder', tip: ws ? `Folder: ${wsName}` : 'Choose a folder', on: !!ws, disabled: !!active, width: 300,
          sections: () => [{
            title: 'Working folder',
            items: [
              ...(ws ? [{ label: wsName, sub: ws, icon: 'folder', checked: true, onClick: () => void window.lmx.showItem(ws) }] : []),
              { label: ws ? 'Change folder…' : 'Choose a folder…', icon: 'edit', onClick: () => void pickFolder() },
            ],
            note: 'The AI reads, writes and runs commands in this folder.',
          }],
        })
      : null;
    const EFFORTS: [Effort, string, string][] = [['off', 'Off', 'Answers right away.'], ['high', 'On', 'Thinks step by step first. Slower, smarter.']];
    const thinkPop = iconPop({
      icon: 'brain', tip: effort === 'off' ? 'Thinking: off' : 'Thinking: on', on: effort !== 'off',
      sections: () => [{ title: 'Thinking', items: EFFORTS.map(([v, label, sub]) => ({ label, sub, checked: (effort === 'off') === (v === 'off'), onClick: () => { effort = v; thinking = v !== 'off'; store.save('effort', v); store.save('thinking', thinking); renderControls(); } })) }],
    });
    const permPop = tOn
      ? iconPop({
          icon: permMode === 'bypass' ? 'unlock' : 'shield', tip: permMode === 'bypass' ? 'Permissions: Bypass' : 'Permissions: Ask first', on: permMode === 'ask', width: 300,
          sections: () => [{
            title: 'Permissions',
            items: [
              { label: 'Ask first', sub: 'The AI asks before editing files, running commands or typing into web pages.', icon: 'shield', checked: permMode === 'ask', onClick: () => { permMode = 'ask'; store.save('permMode', permMode); renderControls(); } },
              { label: 'Bypass permissions', sub: 'The AI acts without asking. File uploads still ask.', icon: 'unlock', checked: permMode === 'bypass', onClick: () => { permMode = 'bypass'; store.save('permMode', permMode); renderControls(); } },
            ],
          }],
        })
      : null;
    const engineName = { duckduckgo: 'DuckDuckGo', bing: 'Bing', brave: 'Brave Search' } as const;
    const curEngine = (agentCfg?.search ?? 'duckduckgo') as keyof typeof engineName;
    const searchPop = tOn
      ? iconPop({
          icon: 'globe', tip: `Web: ${engineName[curEngine]}`, on: false, width: 280,
          sections: () => [
            { title: 'Search engine', items: (Object.keys(engineName) as (keyof typeof engineName)[]).map((k) => ({ label: engineName[k], checked: curEngine === k, onClick: async () => { agentCfg = await window.lmx.agentSettings({ search: k }); renderControls(); } })) },

          ],
        })
      : null;
    const vid = isVideoChat();
    if (vid) {
      const pick = videoPick();
      const soundOn = pick.sound !== 'off';
      const soundBtn = h('button', { class: `iv-size ${soundOn ? 'on' : ''}`, type: 'button', title: soundOn ? 'Music and sound effects are on' : 'Music and sound effects are off', disabled: !!active, onclick: () => setVideoPick('sound', soundOn ? 'off' : 'on') }, icon(soundOn ? 'sound' : 'mute', 14), h('span', { class: 'vid-word' }, soundOn ? 'Sound' : 'Muted'));
      const cur = customSecs(pick.len);
      const lenSel = select(
        VIDEO_LENGTHS.map((l) => ({ value: l.id, label: l.id === 'auto' ? 'Length: auto' : l.id === 'custom' ? (cur ? 'Custom' : 'Custom…') : l.label, sub: l.id === 'custom' ? 'Type any length up to 5 minutes' : undefined })),
        cur ? 'custom' : pick.len,
        (v) => {
          if (v === 'custom') {
            setVideoPick('len', String(cur ?? 20));
            setTimeout(() => (vidRow.querySelector('.vid-secs') as HTMLInputElement | null)?.select(), 30);
          } else setVideoPick('len', v);
        },
        { cls: 'iv-size iv-sel', title: 'Video length', up: true },
      );
      const secs = cur
        ? h('label', { class: 'vid-secs-wrap', title: 'Video length in seconds (1 to 300)' },
            h('input', {
              class: 'vid-secs',
              type: 'number',
              min: '1',
              max: '300',
              step: '1',
              value: String(cur),
              onchange: (e: Event) => {
                const n = Math.round(Number((e.target as HTMLInputElement).value));
                setVideoPick('len', String(Math.min(300, Math.max(1, Number.isFinite(n) ? n : cur))));
              },
            }),
            h('span', null, 's'))
        : null;
      vidVoice.sync();
      vidRow.replaceChildren(h('div', { class: 'vid-opts' },
        ...VIDEO_FORMATS.map((f) => h('button', { class: `iv-size vid-pick ${pick.fmt === f.id ? 'on' : ''}`, type: 'button', title: f.tip, disabled: !!active, onclick: () => setVideoPick('fmt', f.id) }, icon(f.ic, 14), f.ratio)),
        h('span', { class: 'vid-row-sep' }),
        lenSel,
        ...(secs ? [secs] : []),
        soundBtn,
        vidVoice.el,
      ));
      if (isEmptyChat()) {
        vidRow.append(
          h('button', { class: 'btn btn-primary iv-go vid-go', type: 'button', 'aria-label': 'Make video', disabled: !!active, onclick: () => (vidRow.closest('.composer')?.querySelector('.send-btn') as HTMLButtonElement | null)?.click() }, icon('spark', 14), h('span', { class: 'vid-tail' }, 'Make video')),
        );
      }
    }
    vidRow.classList.toggle('hidden', !vid);
    const comp = vidRow.closest('.composer') as HTMLElement | null;
    const box = comp?.querySelector('.composer-box') as HTMLElement | null;
    const firstVid = vid && isEmptyChat();
    comp?.classList.toggle('vid-first', firstVid);
    if (box) {
      if (firstVid && vidRow.parentElement !== box) box.append(vidRow);
      else if (!firstVid && vidRow.parentElement === box) box.before(vidRow);
    }
    if (vid) fitVideo();
    const pcNow = isPcChat();
    const pcIc = pcMark(16);
    pcIc.classList.toggle('dim', !pcNow);
    const pcPop = iconPop({
          icon: pcIc, tip: pcNow ? 'PC Maxxer (Text): on' : 'PC Maxxer (Text): off', on: pcNow, disabled: !!active, width: 320,
          sections: () => [{
            title: 'PC Maxxer (Text)',
            items: [
              { label: 'On', sub: 'Qwen 4 uses your computer: it reads the screen, clicks, types and opens apps while you watch. Esc stops it.', checked: pcNow, onClick: () => void setChatPc(true) },
              { label: 'Off', sub: 'A normal chat. Tools and files work as usual.', checked: !pcNow, onClick: () => void setChatPc(false) },
            ],
          }],
        });
    ctlRow.replaceChildren(
      ...(vid || pcNow ? [] : [toolsPop, ...(folderPop ? [folderPop] : [])]), thinkPop, ...(vid ? [] : [pcPop]), ...(vid || pcNow ? [] : [...(permPop ? [permPop] : []), ...(searchPop ? [searchPop] : [])]),
      h('span', { class: 'ctl-sep' }),
      h('div', { class: 'ctl-anchor' }, modelChip, pickerMenu), ctxSel,
      h('span', { class: 'ctl-spacer' }), ctxWrap,
    );
    renderMeter();
    renderAttach();
    input.placeholder = isPcChat() ? (current?.messages.length ? 'Tell Qwen 4 what to do next' : 'Tell Qwen 4 what to do, like “open Notepad and write a shopping list”') : isVideoChat() ? (current?.messages.length ? 'Ask for changes to the video' : 'Describe your video') : `Message ${short(m)}`;
  }

  const idleMins = () => store.load<number>('idleMins', 15);
  const sendIdle = () => send({ type: 'config', idle_unload_secs: idleMins() * 60 });
  let clearArmed = false;
  let clearTimer: number | undefined;
  let section = 'model';

  function clearAllChats() {
    if (active) return;
    dropFiles(chats.flatMap((c) => c.messages.flatMap((x) => x.files ?? [])));
    chats = [];
    current = null;
    store.remove('chats');
    toast('All chats deleted.');
    renderAll();
  }

  const modelsNav = h('button', { class: 'nav-btn', type: 'button', onclick: () => showView(view === 'models' ? 'chat' : 'models') });
  const renderNav = () => {
    modelsNav.classList.toggle('on', view === 'models');
    modelsNav.dataset.tip = 'Settings';
    modelsNav.replaceChildren(icon('gear', 16), h('span', { class: 'nav-label' }, 'Settings'));
  };

  const searchInput = h('input', { class: 'search-input', type: 'text', placeholder: 'Search chats', spellcheck: 'false' }) as HTMLInputElement;
  const searchRow = h('div', { class: 'side-search hidden' }, icon('search', 15), searchInput, iconBtn('close', 'Close search', () => closeSearch(), 'sm'));
  const chatList = h('div', { class: 'chat-list' });
  const sideNewLabel = h('span', { class: 'side-label' }, 'New chat');
  const sideNewBtn = h('button', { class: 'btn btn-primary side-new', 'data-tip': 'New chat', onclick: () => (sideMode === 'jobs' ? createJob() : sideMode === 'video' ? newVideo() : sideMode === 'image' ? newImage() : newChat()) }, icon('plus', 16), sideNewLabel);
  const sideTabs = h('div', { class: 'side-tabs four', role: 'tablist' });
  function renderSideTabs() {
    const label = sideMode === 'jobs' ? 'New job' : sideMode === 'video' ? 'New video' : sideMode === 'image' ? 'New image' : 'New chat';
    sideNewLabel.textContent = label;
    sideNewBtn.dataset.tip = label;
    const runningJob = jobs.some((j) => isJobRunning(j));
    const rendering = !!active?.chat?.video && (active.msg.steps ?? []).some((s) => s.kind === 'video' && (s.status === 'running' || s.status === 'pending'));
    const tab = (m: SideMode, ic: string, name: string, busy: boolean) =>
      h('button', { class: `side-tab ${sideMode === m ? 'on' : ''}`, type: 'button', 'data-tip': name, onclick: () => setSideMode(m) }, icon(ic, 15), h('span', { class: 'side-label' }, name), busy ? h('span', { class: 'spinner-xs' }) : null);
    sideTabs.replaceChildren(
      tab('chats', 'chat', 'Chat', false),
      tab('video', 'film', 'Video', rendering),
      tab('image', 'image', 'Image', !!imageRun),
      tab('jobs', 'agent', 'Job', runningJob),
    );
  }
  function setChatTools(v: boolean) {
    if (current) {
      current.tools = v;
      if (current.messages.length) persist();
    } else {
      toolsOn = v;
    }
    toast(v ? 'Tools on: the AI can work with files, commands and the web.' : 'Tools off: faster replies, chat only.');
    renderControls();
  }

  function setSideMode(m: SideMode) {
    if (appEl.classList.contains('rail')) appEl.classList.add('rail-open');
    const changed = sideMode !== m;
    sideMode = m;
    store.save('sideMode', m);
    if (m === 'jobs') {
      if (!currentJob || !jobs.includes(currentJob)) currentJob = jobs[0] ?? null;
      showView('job');
      return;
    }
    if (m === 'image') {
      showView('image');
      return;
    }
    const wantVideo = m === 'video';
    if (current && (!!current.video !== wantVideo || !!current.jobId)) current = null;
    if (changed || view !== 'chat') {
      if (view !== 'chat') showView('chat');
      syncHud();
      renderAll();
      return;
    }
    renderSideTabs();
    renderChatList();
  }
  const lockBtn = iconBtn('lock', 'Lock LocalMaxxer now', () => void lockOrSetup(), 'side-lock');
  const sidebar = h('aside', { class: 'sidebar' },
    h('div', { class: 'side-top' },
      sideNewBtn,
      h('div', { class: 'side-icons' },
        iconBtn('search', 'Search (Ctrl+K)', () => openSearch()),
        lockBtn,
        iconBtn('sidebar', 'Hide sidebar (Ctrl+B)', () => setCollapsed(true)),
      ),
    ),
    sideTabs,
    searchRow,
    chatList,
    h('div', { class: 'side-foot settings-foot' }, modelsNav),
  );

  function snippet(text: string, q: string): string {
    const i = text.toLowerCase().indexOf(q.toLowerCase());
    if (i < 0) return '';
    const s = Math.max(0, i - 40);
    return `${s > 0 ? '…' : ''}${text.slice(s, i + q.length + 70).replace(/\s+/g, ' ').trim()}${i + q.length + 70 < text.length ? '…' : ''}`;
  }

  function paletteItems(q: string): PaletteItem[] {
    const ql = q.toLowerCase();
    const out: PaletteItem[] = [];
    const actions: PaletteItem[] = [
      { group: 'Actions', title: 'New chat', icon: 'plus', hint: '', run: () => { setSideMode('chats'); newChat(); } },
      { group: 'Actions', title: 'New job', icon: 'agent', run: () => { setSideMode('jobs'); createJob(); } },
      { group: 'Actions', title: 'New video', icon: 'film', run: () => { setSideMode('video'); newVideo(); } },
      { group: 'Actions', title: 'Settings', icon: 'gear', run: () => showView('models') },
      { group: 'Actions', title: 'Open the side panel', icon: 'sidebar', run: () => { if (current?.messages.length) panel.show(); else toast('Open a chat first. The side panel shows what the AI did in it.'); } },
    ];
    out.push(...actions.filter((a) => !ql || a.title.toLowerCase().includes(ql)));
    const found = !ql
      ? chats.slice(0, 8).map((c) => ({ c, sub: groupLabel(c.updated) }))
      : chats
          .map((c) => {
            if (c.title.toLowerCase().includes(ql)) return { c, sub: groupLabel(c.updated) };
            const m = c.messages.find((x) => x.text.toLowerCase().includes(ql));
            return m ? { c, sub: snippet(m.text, q) } : null;
          })
          .filter((x): x is { c: Chat; sub: string } => !!x)
          .slice(0, 30);
    out.push(...found.map(({ c, sub }) => ({ group: c.jobId ? 'Job runs' : c.video ? 'Videos' : 'Chats', title: c.title, sub, icon: c.jobId ? 'clock' : c.video ? 'film' : 'chat', run: () => { setSideMode(c.video ? 'video' : 'chats'); openChat(c); } })));
    out.push(...jobs.filter((j) => !ql || j.name.toLowerCase().includes(ql) || j.prompt.toLowerCase().includes(ql)).slice(0, 10).map((j) => ({ group: 'Jobs', title: j.name, sub: describe(j.schedule), icon: 'agent', run: () => { setSideMode('jobs'); openJob(j); } })));
    return ql ? out : [...out.filter((x) => x.group !== 'Actions'), ...out.filter((x) => x.group === 'Actions')];
  }

  function openSearch() {
    appEl.classList.remove('rail-open');
    openPalette(paletteItems);
  }
  function closeSearch() {
    query = '';
    searchInput.value = '';
    searchRow.classList.add('hidden');
    renderChatList();
  }
  searchInput.addEventListener('input', () => {
    query = searchInput.value;
    renderChatList();
  });
  searchInput.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeSearch();
    if (e.key === 'Enter') chatList.querySelector<HTMLButtonElement>('.chat-open')?.click();
  });

  function renderJobList() {
    clear(chatList);
    if (!jobs.length) {
      chatList.append(h('div', { class: 'side-empty jobs-empty' }, h('div', null, 'No jobs yet'), h('div', { class: 'side-empty-sub' }, 'Give the AI a task to repeat, like a market brief every morning at 7.')));
      return;
    }
    for (const j of jobs) {
      const running = isJobRunning(j);
      const n = nextRun(j, running);
      chatList.append(
        h('div', { class: `chat-item job-item ${j === currentJob && view === 'job' ? 'on' : ''}` },
          h('button', { class: 'chat-open job-open', title: `${j.name}\n${describe(j.schedule)}`, onclick: () => openJob(j) },
            h('span', { class: `job-dot ${running ? 'run' : j.enabled && j.prompt.trim() ? 'on' : 'off'}` }),
            h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, j.name), h('span', { class: 'job-sub' }, running ? 'Running now' : !j.enabled ? 'Paused' : n === null ? describe(j.schedule) : `Next ${whenText(n)}`)),
          ),
        ),
      );
    }
  }

  function videoThumb(v: VideoItem | undefined, cls: string): HTMLElement {
    const box = h('span', { class: cls }, icon('film', 14));
    if (v?.thumb)
      void mediaUrl(v.thumb).then((u) => {
        if (u) box.replaceChildren(h('img', { src: u, alt: '' }));
      });
    return box;
  }

  function renderVideoList() {
    clear(chatList);
    const list = chats.filter((c) => c.video);
    if (!list.length) {
      chatList.append(h('div', { class: 'side-empty jobs-empty' }, h('div', null, 'No videos yet'), h('div', { class: 'side-empty-sub' }, 'Describe a video and the AI writes the animation, then renders an MP4 right on your PC.')));
    }
    let lastGroup = '';
    for (const c of list) {
      const g = groupLabel(c.updated);
      if (g !== lastGroup) {
        chatList.append(h('div', { class: 'chat-group' }, g));
        lastGroup = g;
      }
      const mine = videos.filter((v) => v.chatId === c.id);
      const latest = mine[0];
      const confirming = pendingDelete === c.id;
      const live = active?.chat === c;
      const sub = live ? 'Working…' : latest ? `${mine.length > 1 ? `${mine.length} videos · ` : ''}${latest.duration.toFixed(1)} s · ${latest.width}×${latest.height}` : 'No video yet';
      chatList.append(
        h('div', { class: `chat-item vid-item ${c === current && view === 'chat' ? 'on' : ''}` },
          h('button', { class: 'chat-open vid-open', title: c.title, onclick: () => openChat(c) },
            videoThumb(latest, `vid-mini ${latest && latest.height > latest.width ? 'tall' : ''}`),
            h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, c.title), h('span', { class: 'job-sub' }, live ? h('span', { class: 'spinner-xs' }) : null, sub)),
          ),
          h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete the video and its files' : 'Delete video', onclick: () => askDelete(c) }, confirming ? 'Delete' : icon('trash', 14)),
        ),
      );
    }
    chatList.append(h('button', { class: 'vid-folder', type: 'button', title: videosRoot ?? 'Videos folder', onclick: () => void window.lmx.openMediaDir('videos') }, icon('folder', 13), 'Open the Videos folder'));
  }

  function imageThumb(it: ImageItem): HTMLElement {
    const box = h('span', { class: `vid-mini ${it.height > it.width ? 'tall' : ''}` }, icon('image', 14));
    void mediaUrl(it.thumb ?? it.path).then((u) => {
      if (u) box.replaceChildren(h('img', { src: u, alt: '' }));
    });
    return box;
  }

  function openImage(it: ImageItem) {
    imageThread = threadOf(it);
    appEl.classList.remove('rail-open');
    if (view !== 'image') showView('image');
    else imageView.render();
    renderChatList();
  }

  function newImage() {
    imageThread = null;
    if (view !== 'image') showView('image');
    imageView.render();
    imageView.focus();
    renderChatList();
  }

  function askDeleteImage(tid: string) {
    if (pendingDelete === tid) {
      pendingDelete = null;
      const gone = images.filter((x) => threadOf(x) === tid);
      images = images.filter((x) => threadOf(x) !== tid);
      store.save('images', images);
      if (imageThread === tid) imageThread = images[0] ? threadOf(images[0]) : null;
      if (gone.some((it) => panel.video?.path === it.path)) panel.clearVideo();
      void window.lmx.deleteVideo({ files: gone.flatMap((it) => [it.path, ...(it.thumb ? [it.thumb] : [])]) });
      renderImages();
      return;
    }
    pendingDelete = tid;
    window.clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => {
      pendingDelete = null;
      renderChatList();
    }, 3000);
    renderChatList();
  }

  function renderImageList() {
    clear(chatList);
    const threads = new Map<string, ImageItem[]>();
    for (const it of images) {
      const k = threadOf(it);
      const list = threads.get(k);
      if (list) list.push(it);
      else threads.set(k, [it]);
    }
    if (imageRun && !threads.has(imageRun.thread)) {
      chatList.append(
        h('div', { class: `chat-item vid-item ${imageThread === imageRun.thread || (!imageThread && view === 'image') ? 'on' : ''}` },
          h('button', { class: 'chat-open vid-open', title: imageRun.ask, onclick: () => { imageThread = imageRun?.thread ?? null; showView('image'); imageView.render(); renderChatList(); } },
            h('span', { class: 'vid-mini' }, h('span', { class: 'spinner-xs' })),
            h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, imageRun.ask), h('span', { class: 'job-sub' }, 'Making…')),
          ),
        ),
      );
    }
    if (!images.length && !imageRun) {
      chatList.append(h('div', { class: 'side-empty jobs-empty' }, h('div', null, 'No images yet'), h('div', { class: 'side-empty-sub' }, 'Describe a picture and it is made right on your PC.')));
    }
    let lastGroup = '';
    for (const [tid, list] of threads) {
      const latest = list[0];
      const first = list[list.length - 1];
      const g = groupLabel(latest.created);
      if (g !== lastGroup) {
        chatList.append(h('div', { class: 'chat-group' }, g));
        lastGroup = g;
      }
      const confirming = pendingDelete === tid;
      const making = imageRun?.thread === tid;
      const title = first.ask ?? first.prompt;
      chatList.append(
        h('div', { class: `chat-item vid-item ${imageThread === tid && view === 'image' ? 'on' : ''}` },
          h('button', { class: 'chat-open vid-open', title, onclick: () => openImage(latest) },
            imageThumb(latest),
            h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, title), h('span', { class: 'job-sub' }, making ? h('span', { class: 'spinner-xs' }) : null, making ? 'Making…' : list.length > 1 ? `${list.length} pictures` : `${latest.width}×${latest.height}`)),
          ),
          h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete these pictures' : 'Delete', onclick: () => askDeleteImage(tid) }, confirming ? 'Delete' : icon('trash', 14)),
        ),
      );
    }
    chatList.append(h('button', { class: 'vid-folder', type: 'button', title: imagesRoot ?? 'Images folder', onclick: () => void window.lmx.openMediaDir('images') }, icon('folder', 13), 'Open the Images folder'));
  }

  function renderImages() {
    renderSideTabs();
    if (sideMode === 'image') renderChatList();
    if (view === 'image') imageView.render();
    panel.renderIf('media');
  }

  function imageRequest(text: string, width: number, height: number, mode: ImageMode) {
    const thread = mode === 'new' ? [] : threadItems(imageThread);
    const last = thread[thread.length - 1];
    if (!last) {
      void makeImage(text, width, height, undefined, { ask: text });
      return;
    }
    const prompt = mergePrompt(thread, text);
    void makeImage(prompt, last.width, last.height, undefined, { ask: text, thread: threadOf(last), editOf: mode === 'tweak' ? last : undefined, seed: mode === 'fresh' ? undefined : last.seed, changed: mode !== 'fresh' });
  }

  async function makeImage(prompt: string, width: number, height: number, jobId?: string, o: { ask?: string; thread?: string; editOf?: ImageItem; seed?: number; changed?: boolean } = {}) {
    if (imageRun) return;
    if (active || loading) {
      toast('The chat is busy right now. Make the image when it is done.');
      return;
    }
    if (!imageReady()) {
      toast('Download the image model first.');
      return;
    }
    const dir = imagesRoot ?? (imagesRoot = await window.lmx.imagesDir());
    if (!dir) {
      toast('Could not open the Images folder.');
      return;
    }
    const id = newId('i');
    const ask = o.ask ?? prompt;
    const slug = ask.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'image';
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 17);
    const sep = dir.includes('\\') ? '\\' : '/';
    const seed = o.editOf ? o.editOf.seed : o.seed ?? Math.floor(Math.random() * 2147483647);
    const thread = o.thread ?? id;
    imageView.setError(null);
    imageRun = { id, prompt, width, height, stage: 'text', progress: 0, started: Date.now(), jobId, thread, ask, edit: !!o.editOf || !!o.changed };
    if (!jobId && !o.thread) imageThread = thread;
    send({ type: 'image', id, prompt, width, height, seed, variant: chosenImage(), out: `${dir}${sep}${slug}-${stamp}.png`, ...(o.editOf ? { edit_of: o.editOf.path, init_step: 5 } : {}) });
    loadedId = null;
    void window.lmx.keepAwake(true);
    renderImages();
    renderControls();
  }

  function renderChatList() {
    pruneMediaSoon();
    renderSideTabs();
    if (sideMode === 'jobs') {
      renderJobList();
      return;
    }
    if (sideMode === 'image') {
      renderImageList();
      return;
    }
    if (sideMode === 'video') {
      renderVideoList();
      return;
    }
    clear(chatList);
    const q = query.trim().toLowerCase();
    const plain = chats.filter((c) => !c.jobId && !c.video);
    const list = q ? plain.filter((c) => c.title.toLowerCase().includes(q) || c.messages.some((m) => m.text.toLowerCase().includes(q))) : plain;
    if (!plain.length) {
      chatList.append(h('div', { class: 'side-empty' }, 'No chats yet'));
      return;
    }
    if (!list.length) {
      chatList.append(h('div', { class: 'side-empty' }, `No chats match “${query.trim()}”`));
      return;
    }
    let lastGroup = '';
    for (const c of list) {
      const g = groupLabel(c.updated);
      if (g !== lastGroup) {
        chatList.append(h('div', { class: 'chat-group' }, g));
        lastGroup = g;
      }
      const confirming = pendingDelete === c.id;
      chatList.append(
        h('div', { class: `chat-item ${c === current && view === 'chat' ? 'on' : ''}` },
          h('button', { class: 'chat-open', title: c.title, onclick: () => openChat(c) }, c.jobId ? h('span', { class: 'chat-job-ic' }, icon('clock', 12)) : null, c.title),
          h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete' : 'Delete chat', onclick: () => askDelete(c) }, confirming ? 'Delete' : icon('trash', 14)),
        ),
      );
    }
  }

  function askDelete(c: Chat) {
    if (active && current === c) return;
    if (pendingDelete === c.id) {
      dropFiles(c.messages.flatMap((x) => x.files ?? []));
      chats = chats.filter((x) => x !== c);
      if (c.video) {
        const mine = videos.filter((v) => v.chatId === c.id);
        const stepFiles = c.messages.flatMap((x) => (x.steps ?? []).flatMap((s) => (s.kind === 'video' && s.path && /\.(mp4|webm|m4v|mov)$/i.test(s.path) ? [s.path, ...(s.thumb ? [s.thumb] : [])] : [])));
        const files = Array.from(new Set([...mine.flatMap((v) => [v.path, ...(v.thumb ? [v.thumb] : [])]), ...stepFiles]));
        if (panel.video && files.includes(panel.video.path)) panel.clearVideo();
        void window.lmx.deleteVideo({ files, folder: c.folder });
        videos = videos.filter((v) => v.chatId !== c.id);
        store.save('videos', videos);
      }
      if (current === c) current = null;
      pendingDelete = null;
      persist();
      renderAll();
      return;
    }
    pendingDelete = c.id;
    window.clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => {
      pendingDelete = null;
      renderChatList();
    }, 3000);
    renderChatList();
  }

  function setCollapsed(v: boolean) {
    collapsed = v;
    store.save('sidebarCollapsed', v);
    appEl.classList.toggle('collapsed', v);
    expandBtn.classList.toggle('hidden', !v);
    expandHero.classList.toggle('hidden', !v);
    for (const b of reopenBtns) b.classList.toggle('hidden', !v);
    syncPeek();
  }
  const reopenBtns: HTMLElement[] = [];

  function syncPeek() {
    const host = sidebarPeek.parentElement;
    if (!host) return;
    const shown = (b: HTMLElement) => !b.classList.contains('hidden') && b.getClientRects().length > 0;
    const need = collapsed && view !== 'models' && ![expandBtn, expandHero, ...reopenBtns].some(shown);
    sidebarPeek.classList.toggle('hidden', !need);
    host.classList.toggle('peek', need);
  }

  const expandBtn = iconBtn('sidebar', 'Show sidebar (Ctrl+B)', () => setCollapsed(false), 'hidden');
  const expandHero = iconBtn('sidebar', 'Show sidebar (Ctrl+B)', () => setCollapsed(false), 'hidden float');
  const sidebarPeek = iconBtn('sidebar', 'Show sidebar (Ctrl+B)', () => setCollapsed(false), 'hidden float sidebar-peek');
  const chatTitle = h('div', { class: 'chat-title' });
  const hudTtft = h('span', { class: 'hud-val' }, '—');
  const hudRate = h('span', { class: 'hud-val' }, '—');
  // Subtle prefill/decode breakdown under the Speed readout (remote runs only).
  const hudSplit = h('span', { class: 'hud-split' }, '');
  const warmFill = h('span', { class: 'hud-warm-fill' });
  const warmPct = h('span', { class: 'hud-warm-pct' }, '0%');
  const hudWarm = h('div', { class: 'hud-item hud-warm hidden', 'data-tip': 'Replies speed up once this finishes' },
    h('span', { class: 'hud-label' }, 'Warming up'),
    h('span', { class: 'hud-val hud-warm-val' }, h('span', { class: 'hud-warm-bar' }, warmFill), warmPct),
  );
  const head = h('header', { class: 'chat-head' },
    h('div', { class: 'head-left' }, expandBtn, chatTitle),
    h('div', { class: 'head-right' }, h('div', { class: 'hud' }, hudWarm, hudItem('First token', hudTtft), h('div', { class: 'hud-item' }, h('span', { class: 'hud-label' }, 'Speed'), hudRate, hudSplit)), tasksBtn),
  );
  let warmT0 = 0;
  let warmStale: number | undefined;
  const warmHide = () => {
    warmT0 = 0;
    window.clearTimeout(warmStale);
    hudWarm.classList.add('hidden');
  };
  const warmFinish = () => {
    if (hudWarm.classList.contains('hidden')) return warmHide();
    warmT0 = 0;
    window.clearTimeout(warmStale);
    hudWarm.classList.remove('sweep');
    warmFill.style.width = '100%';
    warmPct.textContent = '100%';
    warmStale = window.setTimeout(warmHide, 900);
  };
  on((m) => {
    if (m.type === 'load_start' || (m.type === 'model_state' && !m.loaded) || (m.type === 'engine_status' && !m.running)) warmHide();
    if (m.type !== 'warm_progress') return;
    const total = Number(m.total) || 0;
    if (m.finished || total <= 0) return warmFinish();
    const frac = Math.min(1, (Number(m.done) || 0) / total);
    const now = performance.now();
    if (!warmT0) warmT0 = now;
    const secs = (now - warmT0) / 1000 + 1;
    if (hudWarm.classList.contains('hidden') && secs >= 2 && ((1 - frac) * secs) / Math.max(frac, 1e-6) > 10) hudWarm.classList.remove('hidden');
    const pct = Math.floor(frac * 100);
    hudWarm.classList.toggle('sweep', pct < 1);
    warmFill.style.width = `${pct}%`;
    warmPct.textContent = `${pct}%`;
    window.clearTimeout(warmStale);
    warmStale = window.setTimeout(warmHide, 6000);
  });

  const msgs = h('div', { class: 'msgs' });
  const transcript = h('div', { class: 'transcript' }, msgs);
  const input = h('textarea', { class: 'composer-input', rows: 1, spellcheck: 'false' }) as HTMLTextAreaElement;
  const sendBtn = h('button', { class: 'send-btn', 'data-tip': 'Send (Enter)', 'aria-label': 'Send' }, icon('send', 18)) as HTMLButtonElement;
  const micBtn = h('button', { class: 'mic-btn', type: 'button', 'data-tip': 'Talk instead of typing', 'aria-label': 'Voice typing' }, icon('mic', 18)) as HTMLButtonElement;
  let pending: FileRef[] = [];
  let attaching = 0;
  const attachRow = h('div', { class: 'attach-row hidden' });
  const sees = () => !!model()?.vision;
  const attachBtn = h('button', { class: 'attach-btn', type: 'button', onclick: () => void addFiles(window.lmx.pickFiles()) }, icon('plus', 18));
  const renderAttach = () => {
    attachBtn.dataset.tip = sees() ? 'Add files or images' : 'Add files';
    attachRow.classList.toggle('hidden', !pending.length && !attaching);
    attachRow.replaceChildren(
      ...pending.map((r) => fileChip(r, {
        note: r.kind === 'image' && !sees() ? `${short(model())} cannot see images` : undefined,
        onRemove: () => {
          pending = pending.filter((x) => x !== r);
          dropFiles([r]);
          renderAttach();
        },
      })),
      ...(attaching ? [h('div', { class: 'fchip busy' }, h('span', { class: 'spinner-sm' }), h('span', { class: 'fchip-text' }, h('span', { class: 'fchip-name' }, 'Reading…')))] : []),
    );
  };
  async function addRefs(p: Promise<FileRef[]>) {
    attaching++;
    renderAttach();
    try {
      const refs = await p;
      pending = [...pending, ...refs].slice(0, 20);
      const bad = refs.filter((r) => r.error);
      if (bad.length) toast(`${bad[0].name}: ${bad[0].error}`);
    } finally {
      attaching--;
      renderAttach();
      input.focus();
    }
  }
  async function addFiles(p: Promise<import('./api.js').Attachment[]>) {
    const list = await p;
    if (list.length) await addRefs(ingest(list));
  }
  let rec: Recorder | null = null;
  let recTimer: number | undefined;
  let transcribing = false;
  const voiceVariant = () => store.load<string>('voice', 'off');
  function renderMic() {
    const v = voiceVariant();
    micBtn.classList.toggle('rec', !!rec);
    micBtn.classList.toggle('busy', transcribing);
    if (rec) {
      const s = Math.floor((Date.now() - rec.started) / 1000);
      const lvl = Math.min(1, rec.level() * 9);
      micBtn.replaceChildren(h('span', { class: 'mic-dot', style: { transform: `scale(${(1 + lvl * 0.9).toFixed(2)})` } }), h('span', { class: 'mic-time' }, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`));
      micBtn.dataset.tip = 'Stop and turn speech into text (Esc cancels)';
    } else if (transcribing) {
      micBtn.replaceChildren(h('span', { class: 'spinner-sm' }));
      micBtn.dataset.tip = 'Turning speech into text…';
    } else {
      micBtn.replaceChildren(icon('mic', 18));
      micBtn.dataset.tip = v === 'off' ? 'Voice typing: pick a voice model in Settings' : 'Talk instead of typing';
    }
  }
  async function toggleMic() {
    if (transcribing) return;
    if (rec) {
      const r = rec;
      rec = null;
      window.clearInterval(recTimer);
      transcribing = true;
      renderMic();
      try {
        const pcm = await r.stop();
        if (pcm.length < 16000 * 0.4) {
          toast('That was too short to hear anything.');
          return;
        }
        const out = await transcribe(pcm, voiceVariant(), store.load<string>('voiceLang', 'auto'));
        const text = out.text.trim();
        if (!text) {
          toast('No speech was heard. Try again a little closer to the mic.');
          return;
        }
        const s = input.selectionStart ?? input.value.length;
        const e = input.selectionEnd ?? s;
        const before = input.value.slice(0, s);
        const sep = before && !/\s$/.test(before) ? ' ' : '';
        input.value = `${before}${sep}${text}${input.value.slice(e)}`;
        const pos = before.length + sep.length + text.length;
        input.setSelectionRange(pos, pos);
        input.focus();
      } catch (err) {
        toast(`Voice typing failed: ${err instanceof Error ? err.message : String(err)}`);
      } finally {
        transcribing = false;
        renderMic();
      }
      return;
    }
    const v = voiceVariant();
    if (v === 'off') {
      toast('Pick a voice model in Settings → Voice to talk instead of typing.');
      openSettingsAt('voice');
      return;
    }
    // dlVariantOf() (not variantsOf()) — whisper's "Large v3 Turbo" is id
    // 'turbo', which variantsOf() filters out as a chat-model variant.
    const st = dlVariantOf('whisper', v);
    if (st?.status !== 'done') {
      if (!st || st.status === 'missing' || st.status === 'paused' || st.status === 'error') void window.lmx.download('start', 'whisper', v);
      toast('The voice model is still downloading. It only takes a moment.');
      openSettingsAt('voice');
      return;
    }
    try {
      const r = new Recorder();
      await r.start(store.load<string>('micId', 'default'));
      rec = r;
      recTimer = window.setInterval(() => {
        if (rec && Date.now() - rec.started > 120_000) void toggleMic();
        else renderMic();
      }, 150);
      renderMic();
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      toast(name === 'NotFoundError' ? 'No microphone was found on this PC. Plug one in to use voice typing.' : name === 'NotAllowedError' ? 'The microphone is blocked. Allow desktop apps to use it in Windows Settings → Privacy → Microphone.' : 'LocalMaxxer could not start the microphone.');
    }
  }
  micBtn.addEventListener('click', () => void toggleMic());
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && rec) {
      rec.cancel();
      rec = null;
      window.clearInterval(recTimer);
      renderMic();
    }
  });
  const composerBox = h('div', { class: 'composer-box' }, attachBtn, input, micBtn, sendBtn);
  const composer = h('div', { class: 'composer' }, compactBar, attachRow, vidRow, composerBox, ctlRow);
  composer.addEventListener('dragover', (e) => {
    if (!e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    composer.classList.add('drop-on');
  });
  composer.addEventListener('dragleave', (e) => {
    if (!composer.contains(e.relatedTarget as Node)) composer.classList.remove('drop-on');
  });
  composer.addEventListener('drop', (e) => {
    composer.classList.remove('drop-on');
    const list = Array.from(e.dataTransfer?.files ?? []);
    if (!list.length) return;
    e.preventDefault();
    const paths = list.map((f) => window.lmx.filePath(f)).filter(Boolean);
    if (paths.length) void addFiles(window.lmx.readFiles(paths));
  });
  input.addEventListener('paste', (e) => {
    const imgs = Array.from(e.clipboardData?.items ?? []).filter((it) => it.kind === 'file' && it.type.startsWith('image/'));
    if (!imgs.length) return;
    e.preventDefault();
    for (const it of imgs) {
      const f = it.getAsFile();
      if (!f) continue;
      const p = window.lmx.filePath(f);
      if (p) {
        void addFiles(window.lmx.readFiles([p]));
        continue;
      }
      const rd = new FileReader();
      rd.onload = () => void addRefs(fromDataUrl(f.name && f.name !== 'image.png' ? f.name : `Pasted image ${new Date().toLocaleTimeString()}.png`, String(rd.result)));
      rd.readAsDataURL(f);
    }
  });
  let atEnd = true;
  transcript.addEventListener('scroll', () => {
    atEnd = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
  });
  new ResizeObserver(() => {
    if (atEnd) transcript.scrollTop = transcript.scrollHeight;
  }).observe(transcript);
  const heroSub = h('div', { class: 'hero-sub' });
  const greetEl = h('h1', { class: 'greet' }, hello);
  const heroInner = h('div', { class: 'start-inner' }, logo(48), greetEl, heroSub);
  const hero = h('div', { class: 'start' }, expandHero, heroInner);
  const banner = h('div', { class: 'banner hidden' });
  const chatView = h('main', { class: 'chat' }, head, banner, transcript, hero);
  const modelsView = h('main', { class: 'models-view hidden' });
  const jobView = h('main', { class: 'job-view hidden' });
  const imageView = createImageView({
    thread: () => threadItems(imageThread),
    threadId: () => imageThread,
    running: () => imageRun,
    mediaUrl: (p) => mediaUrl(p),
    generate: (text, w, hh, mode) => imageRequest(text, w, hh, mode),
    again: (it) => void makeImage(it.prompt, it.width, it.height, undefined, { ask: 'Another take', thread: threadOf(it) }),
    stop: () => {
      if (imageRun) send({ type: 'image_stop', id: imageRun.id });
    },
    copy: (p) => void window.lmx.copyImage(p).then((ok) => toast(ok ? 'Image copied.' : 'Could not copy the image.')),
    showItem: (p) => void window.lmx.showItem(p),
    open: (p) => void showImage(p),
    chatBusy: () => !!active,
  });
  for (const v of [imageView.el]) {
    const reopen = iconBtn('sidebar', 'Show sidebar (Ctrl+B)', () => setCollapsed(false), 'float hidden');
    reopenBtns.push(reopen);
    v.prepend(reopen, h('button', { class: 'icon-btn float-r', type: 'button', title: 'Show or hide the side panel', 'aria-label': 'Show or hide the side panel', onclick: () => panel.toggle(panel.open ? undefined : 'media') }, h('span', { class: 'mirror-x' }, icon('sidebar', 16))));
  }
  const toastEl = h('div', { class: 'toast' });
  const appEl = h('div', { class: 'app' }, sidebar, chatView, modelsView, jobView, imageView.el, sidebarPeek, toastEl);
  clear(root);
  root.append(appEl);

  function hudItem(label: string, val: HTMLElement) {
    return h('div', { class: 'hud-item' }, h('span', { class: 'hud-label' }, label), val);
  }

  function toast(text: string) {
    notify(text);
  }

  const isEmptyChat = () => !current || !current.messages.length;

  function renderTranscript() {
    const empty = isEmptyChat();
    chatView.classList.toggle('empty-mode', empty);
    head.classList.toggle('hidden', empty);
    expandHero.classList.toggle('hidden', !collapsed);
    panel.suspend(view === 'chat' ? empty : view !== 'image');
    transcript.classList.toggle('hidden', empty);
    hero.classList.toggle('hidden', !empty);
    syncPeek();
    if (empty) {
      const m = model();
      const vid = isVideoChat();
      const ready = !m || haveModel() || variantsOf(m.id).some((v) => v.status === 'done');
      greetEl.textContent = vid ? 'What video should we make?' : hello;
      chatView.classList.toggle('video-mode', vid);
      heroSub.replaceChildren(
        vid && ready
          ? h('p', { class: 'sub' }, `${m ? short(m) : 'The AI'} animates it and saves an MP4 on your PC.`)
          : ready
          ? h('p', { class: 'sub' }, m ? `${short(m)} · running privately on your PC` : 'Pick a model to start')
          : h('div', { class: 'card dl-card' },
              h('div', { class: 'dl-title' }, `Download ${m.name} to ${isVideoChat() ? 'make videos' : 'start chatting'}`),
              h('div', { class: 'dl-sub' }, 'It is saved on this PC and checked for integrity before it is used.'),
              downloadPanel(m.id, { prefer: m.plan?.pack }),
            ),
      );
      if (composer.parentElement !== chatView) chatView.append(composer);
      return;
    }
    if (composer.parentElement !== chatView) chatView.append(composer);
    chatTitle.textContent = current!.title;
    clear(msgs);
    current!.messages.forEach((m, i) => {
      if (current!.summary && i === current!.summaryUpTo) msgs.append(summaryDivider(current!.summary));
      msgs.append(messageEl(m, i));
    });
    if (current!.summary && current!.summaryUpTo === current!.messages.length) msgs.append(summaryDivider(current!.summary));
    if (active && active.kind === 'chat' && active.chat === current) {
      const b = msgs.querySelector(`[data-i="${current!.messages.indexOf(active.msg)}"]`)?.querySelector<HTMLElement>('.agent-steps, .md');
      if (b) {
        active.body = b;
        b.classList.add('streaming');
      }
    }
    transcript.scrollTop = transcript.scrollHeight;
  }

  function thinkEl(m: Msg, live: boolean): HTMLElement | null {
    if (!m.reasoning) return null;
    const running = live && m.thinkMs === undefined;
    const label = running ? h('span', { class: 'think-live' }, 'Thinking') : h('span', null, m.thinkMs !== undefined ? `Thought for ${fmt(m.thinkMs / 1000, 1)} s` : 'Thoughts');
    const body = h('div', { class: 'md think-body' });
    body.append(renderMarkdown(m.reasoning));
    const d = h('details', { class: `think ${running ? 'running' : ''}` }, h('summary', null, icon('brain', 13), label, h('span', { class: 'think-chev' }, icon('chevron', 13))), body) as HTMLDetailsElement;
    if (running) d.open = true;
    return d;
  }

  const toolHandlers: ToolHandlers = {
    decide: (s, allow, always) => {
      if (!active || !s.call) return;
      send({ type: 'tool_decision', id: active.id, call: s.call, allow, always });
      if (allow && always && active.chat && s.name) {
        active.chat.allow = Array.from(new Set([...(active.chat.allow ?? []), s.name]));
      }
      s.status = allow ? 'running' : 'denied';
      scheduleRender();
    },
    answer: (s, text) => {
      if (!active || !s.call) return;
      send({ type: 'tool_answer', id: active.id, call: s.call, text });
      s.answer = text;
      s.status = 'running';
      scheduleRender();
    },
    showItem: (p) => void window.lmx.showItem(p),
    preview: (p) => { panel.show('browser'); void window.lmx.browserNav('preview', p); },
    showBrowser: () => panel.show('browser'),
    playVideo: (p) => void playPath(p),
    thumbUrl: (p) => mediaUrl(p),
  };

  let pruneAt = 0;
  let pruning = false;
  function pruneMediaSoon() {
    if (pruning || Date.now() - pruneAt < 4000) return;
    pruning = true;
    pruneAt = Date.now();
    const all = [...videos.map((v) => v.path), ...images.map((i) => i.path)];
    if (!window.lmx.existing) {
      pruning = false;
      return;
    }
    void window.lmx.existing(all).then((found) => {
      pruning = false;
      const ok = new Set(found);
      const nv = videos.filter((v) => ok.has(v.path));
      const ni = images.filter((i) => ok.has(i.path));
      if (nv.length === videos.length && ni.length === images.length) return;
      videos = nv;
      images = ni;
      store.save('videos', videos);
      store.save('images', images);
      if (imageThread && !images.some((x) => threadOf(x) === imageThread)) imageThread = images[0] ? threadOf(images[0]) : null;
      renderChatList();
      panel.renderIf('media');
      if (view === 'image') imageView.render();
    }).catch(() => {
      pruning = false;
    });
  }

  function mediaList(): MediaItem[] {
    const all: (MediaItem & { at: number })[] = [
      ...videos.map((v) => ({ kind: 'video' as const, path: v.path, name: v.name, thumb: v.thumb, at: v.created })),
      ...images.map((i) => ({ kind: 'image' as const, path: i.path, name: i.name, at: i.created })),
    ];
    return all.sort((a, b) => b.at - a.at);
  }

  async function showImage(p: string) {
    mediaCache.delete(p);
    const url = await mediaUrl(p);
    if (!url) {
      toast('That image file is gone. It may have been moved or deleted.');
      return;
    }
    const it = images.find((x) => x.path === p);
    panel.playVideo({ kind: 'image', path: p, url, name: it?.name ?? fileOf(p), width: it?.width ?? 0, height: it?.height ?? 0, fps: 0, duration: 0, bytes: it?.bytes });
  }

  async function playPath(p: string) {
    mediaCache.delete(p);
    const url = await mediaUrl(p);
    if (!url) {
      toast('That video file is gone. It may have been moved or deleted.');
      return;
    }
    const v = videos.find((x) => x.path === p);
    panel.playVideo({ path: p, url, name: v?.name ?? fileOf(p), width: v?.width ?? 0, height: v?.height ?? 0, fps: v?.fps ?? 30, duration: v?.duration ?? 0, bytes: v?.bytes, codec: v ? (v.codec === 'vp9' ? 'VP9' : 'H.264') : undefined, audio: v?.audio });
  }

  const openGroups = new Set<string>();
  const partSig = new WeakMap<Element, string>();
  const stepSig = (s: Step) => JSON.stringify(s, (_k, v) => (typeof v === 'string' && v.length > 160 ? `${v.length}:${v.slice(0, 60)}:${v.slice(-60)}` : v));
  function renderSteps(el: HTMLElement, m: Msg, live: boolean) {
    const steps = m.steps ?? [];
    const want: { key: string; sig: string; make: () => HTMLElement; patch?: (el: HTMLElement) => boolean }[] = [];
    let run: Step[] = [];
    let runAt = 0;
    const flush = () => {
      if (!run.length) return;
      const r = run;
      want.push({
        key: `t${runAt}`,
        sig: r.map(stepSig).join('\n'),
        make: () => (r.length === 1 ? toolRow(r[0], toolHandlers) : toolGroup(r, toolHandlers, openGroups)),
        patch: (el) => (r.length === 1 ? patchToolRow(el, r[0]) : patchToolGroup(el, r, toolHandlers)),
      });
      run = [];
    };
    steps.forEach((s, i) => {
      if (s.t === 'text') {
        if (!s.text?.trim()) return;
        flush();
        const streaming = live && i === steps.length - 1;
        const text = s.text;
        want.push({
          key: `x${i}`,
          sig: `${streaming ? 1 : 0}${text}`,
          make: () => {
            const md = h('div', { class: `md ${streaming ? 'streaming' : ''}` });
            md.append(renderMarkdown(text));
            return md;
          },
          patch: (el) => {
            if (!el.classList.contains('md')) return false;
            el.classList.toggle('streaming', streaming);
            el.replaceChildren(renderMarkdown(text));
            return true;
          },
        });
      } else {
        if (!run.length) runAt = i;
        run.push(s);
      }
    });
    flush();
    if (live && (!steps.length || steps[steps.length - 1].t === 'tool' && steps[steps.length - 1].status === 'done')) want.push({ key: 'live', sig: '', make: () => h('div', { class: 'md streaming' }) });
    const old = new Map<string, HTMLElement>();
    for (const c of Array.from(el.children) as HTMLElement[]) if (c.dataset.key) old.set(c.dataset.key, c);
    const parts = want.map((w) => {
      const prev = old.get(w.key);
      if (prev && partSig.get(prev) === w.sig) return prev;
      if (prev && w.patch?.(prev)) {
        partSig.set(prev, w.sig);
        return prev;
      }
      const n = w.make();
      n.dataset.key = w.key;
      partSig.set(n, w.sig);
      return n;
    });
    const cur = Array.from(el.children);
    if (cur.length !== parts.length || parts.some((p, i) => cur[i] !== p)) el.replaceChildren(...parts);
  }

  function summaryDivider(text: string): HTMLElement {
    const body = h('div', { class: 'md summary-body' });
    body.append(renderMarkdown(text));
    return h('details', { class: 'summary-div' }, h('summary', null, icon('compress', 13), h('span', null, 'Earlier messages were compacted into a summary'), h('span', { class: 'think-chev' }, icon('chevron', 13))), body);
  }

  function reuseOf(s: Stats): string | null {
    if (!s.prompt_tokens) return null;
    return `${fmt((100 * Math.min(s.prefilled_tokens, s.prompt_tokens)) / s.prompt_tokens)}% reused`;
  }

  function messageEl(m: Msg, index: number): HTMLElement {
    const el = messageElInner(m, index);
    el.dataset.i = String(index);
    return el;
  }

  function messageElInner(m: Msg, index: number): HTMLElement {
    const last = !!current && index === current.messages.length - 1;
    if (m.role === 'user') {
      const actions = h('div', { class: 'msg-actions' },
        copyButton(() => m.text),
        h('button', { class: 'copy-btn', type: 'button', title: 'Edit and send again (replaces the replies after it)', onclick: () => editFrom(index) }, icon('edit', 14), h('span', null, 'Edit')),
      );
      const files = m.files?.length ? h('div', { class: 'msg-files' }, ...m.files.map((r) => fileChip(r, { onOpen: r.path ? () => void window.lmx.showItem(r.path) : undefined }))) : null;
      return h('div', { class: 'msg user' }, h('div', { class: 'user-col' }, files, m.text ? h('div', { class: 'bubble' }, m.text) : null, actions));
    }
    const body = m.agent ? h('div', { class: 'agent-steps' }) : h('div', { class: 'md' });
    if (m.agent) renderSteps(body, m, false);
    else body.append(renderMarkdown(m.text));
    const reuse = m.stats ? reuseOf(m.stats) : null;
    const s = m.stats;
    const meta = s
      ? h('div', { class: 'msg-meta' },
          s.actions ? h('span', { class: 'meta-agent' }, `${s.actions} action${s.actions === 1 ? '' : 's'}${s.files_changed ? ` · ${s.files_changed} file${s.files_changed === 1 ? '' : 's'} changed` : ''}`) : null,
          s.actions && (s.lines_added || s.lines_removed) ? h('span', { class: 'tool-delta' }, h('span', { class: 'plus' }, `+${s.lines_added ?? 0}`), h('span', { class: 'minus' }, `−${s.lines_removed ?? 0}`)) : null,
          h('span', null, `${fmt(s.tok_s, 1)} tok/s`),
          rateSplit(s),
          h('span', null, `first token ${fmt(s.ttft_ms)} ms`),
          reuse ? h('span', { title: 'How much of the conversation was already in memory, so it did not have to be read again' }, reuse) : null,
          m.cancelled ? h('span', null, 'stopped') : null,
        )
      : null;
    const actions = m.text
      ? h('div', { class: 'msg-actions' },
          copyButton(() => m.text),
          last ? h('button', { class: 'copy-btn', type: 'button', title: 'Write this answer again', onclick: () => regenerate() }, icon('retry', 14), h('span', null, 'Retry')) : null,
          meta,
        )
      : meta;
    return h('div', { class: 'msg assistant' }, h('div', { class: 'avatar' }, logo(24)), h('div', { class: 'msg-body' }, h('div', { class: 'think-slot' }, thinkEl(m, false)), body, actions));
  }

  const SECTIONS: [string, string, string][] = [
    ['model', 'memory', 'Model & memory'],
    ['remote', 'globe', 'Remote LLM'],
    ['models', 'layers', 'Models'],
    ['voice', 'mic', 'Voice'],
    ['agent', 'agent', 'Tools'],
    ['privacy', 'lock', 'Privacy & security'],
    ['look', 'palette', 'Appearance'],
    ['chats', 'chat', 'Chats'],
    ['storage', 'folder', 'Storage'],
    ['pc', 'cpu', 'This PC'],
    ['about', 'info', 'About & updates'],
  ];

  function memBar(label: string, usedMb: number | null, totalGb: number | null, note: string): HTMLElement {
    const used = usedMb === null ? null : usedMb / 1024;
    const pct = used !== null && totalGb ? Math.min(100, (100 * used) / totalGb) : 0;
    return h('div', { class: 'mem-row' },
      h('div', { class: 'mem-top' }, h('span', { class: 'mem-label' }, label), h('span', { class: 'mem-val mem-live-val', 'data-kind': label }, used === null ? '—' : `${fmt(used, 1)} GB`), h('span', { class: 'mem-of' }, totalGb ? `of ${fmt(totalGb, 1)} GB` : '')),
      h('div', { class: 'mem-bar' }, h('div', { class: 'mem-fill', style: { width: `${pct.toFixed(1)}%` } })),
      h('div', { class: 'mem-note' }, note),
    );
  }

  function setRow(title: string, sub: string | null, control: HTMLElement | null): HTMLElement {
    return h('div', { class: 'set-row' }, h('div', { class: 'set-text' }, h('div', { class: 'set-title' }, title), sub ? h('div', { class: 'set-sub' }, sub) : null), control);
  }

  function renderModels() {
    const micSlot = h('div', { class: 'mic-slot' }, h('span', { class: 'set-muted' }, 'Looking for microphones…'));
    void microphones().then((mics) => {
      if (!mics.length) {
        micSlot.replaceChildren(h('span', { class: 'set-muted' }, 'No microphone found on this PC'));
        return;
      }
      const cur = store.load<string>('micId', 'default');
      micSlot.replaceChildren(select(mics.map((m) => ({ value: m.id, label: m.label })), mics.some((m) => m.id === cur) ? cur : mics[0].id, (v) => store.save('micId', v), { cls: 'sel-plain', width: 300 }));
    });
    const g = primaryGpu(ctx.hw);
    const b = ctx.plan.budget;
    const avail = ctx.plan.models.filter((m) => variantsOf(m.id).length > 0 || downloaded.has(m.id));
    const pcRam = ctx.hw.ram.installed_gb ?? ctx.hw.ram.total_gb;
    const tiers = (): HTMLElement[] => {
      const TIERS = sharedTiers();
      const mine = myTier(pcRam);
      return TIERS.map((t) => h('div', { class: `tier ${t.ram === mine ? 'mine' : ''}` },
        h('div', { class: 'm-group tier-head' }, t.title, t.ram === mine ? h('span', { class: 'badge accent' }, 'This PC') : null),
        ...t.picks.map(([id, vid]) => {
          const m = ctx.plan.models.find((x) => x.id === id);
          if (!m || !vid) return null;
          const v = variantsOf(id).find((x) => x.variant === vid);
          const need = needRam(id, vid);
          const fits = pcRam + 1 >= need || v?.status === 'done';
          return h('div', { class: `card tier-row ${model()?.id === id && variantOf(id) === vid ? 'on' : ''}` },
            h('div', { class: 'tier-main' },
              h('div', { class: 'tier-name' }, h('span', null, m.name), h('span', { class: 'tier-ver' }, v?.label ?? vid)),
              h('div', { class: 'tier-sub' }, !fits ? `Won't fit this PC: needs ${need} GB of RAM, this PC has ${Math.round(pcRam)} GB` : v ? `${fmt(v.total / 1e9, 1)} GB${v.status === 'done' ? ' · downloaded' : ' download'}` : ''),
            ),
            rowActions(m, vid, fits),
          );
        }),
        imageRow(t.image),
      ));
    };
    const imageRow = (v: string): HTMLElement => {
      const info = IMAGE_VARIANTS[v];
      const row = h('div', { class: 'card tier-row' });
      watch(row, () => {
        const fits = (g?.vram_gb ?? 0) + 0.5 >= info.vram || imageDone(v);
        const parts = imageParts(v);
        const total = imageSize(v);
        const done = imageDone(v);
        const sel = done && chosenImage() === v;
        const busy = parts.some((p) => p.status === 'downloading' || p.status === 'checking' || p.status === 'verifying');
        const got = parts.reduce((n, p) => n + p.done, 0);
        const pct = total ? Math.min(100, (100 * got) / total) : 0;
        const ib = (ic: string, title: string, fn: () => void) => h('button', { class: 'icon-btn sm2', type: 'button', title, 'aria-label': title, onclick: fn }, icon(ic, 15));
        const bar = h('div', { class: 'mini-bar' }, h('div', { class: 'mini-fill', style: { width: `${pct.toFixed(1)}%` } }));
        const acts = h('div', { class: 'row-acts' },
          ...(!fits
            ? [h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: true }, 'Not supported on this PC')]
            : done
              ? [sel ? h('span', { class: 'badge accent' }, 'In Image tab') : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { setImageVariant(v); renderModels(); imageView.render(); } }, 'Use for images'),
                 ...(sel ? [] : [ib('trash', 'Delete this image model', () => void window.lmx.download('remove', 'qwen-image-2.1-turbo', v))])]
              : busy
                ? [bar, h('span', { class: 'v-pct' }, `${fmt(pct)}%`), ib('pause', 'Pause', () => parts.forEach((p) => void window.lmx.download('pause', p.model, p.variant)))]
                : got > 0
                  ? [bar, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => startImageDownload(v) }, 'Resume')]
                  : [h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => startImageDownload(v) }, icon('download', 14), 'Download')]),
        );
        row.classList.toggle('on', sel);
        row.replaceChildren(
          h('div', { class: 'tier-main' },
            h('div', { class: 'tier-name' }, h('span', null, 'Qwen-Image-2.1 Turbo'), h('span', { class: 'tier-ver' }, `Image generation · ${info.bits}`)),
            h('div', { class: 'tier-sub' }, !fits ? `Won't fit this PC: needs ${info.vram} GB of graphics memory` : `${fmt(total / 1e9, 1)} GB${done ? ' · downloaded' : ' download'} · makes pictures in the Image tab`),
          ),
          acts,
        );
      });
      return row;
    };
    const lm = ctx.plan.models.find((x) => x.id === loadedId) ?? null;
    const cm = model();
    const vlabel = (id: string) => variantsOf(id).find((v) => v.variant === variantOf(id))?.label ?? '';
    const clearBtn = h('button', {
      class: `btn btn-sm ${clearArmed ? 'btn-danger' : 'btn-ghost'}`,
      disabled: !chats.length || !!active,
      onclick: () => {
        if (!clearArmed) {
          clearArmed = true;
          window.clearTimeout(clearTimer);
          clearTimer = window.setTimeout(() => {
            clearArmed = false;
            renderModels();
          }, 3000);
          renderModels();
          return;
        }
        clearArmed = false;
        clearAllChats();
      },
    }, icon('trash', 14), clearArmed ? `Click again to delete all ${chats.length}` : 'Clear all chats');
    const loadSw = h('button', {
      class: `switch ${lm ? 'on' : ''}`, role: 'switch', 'aria-checked': String(!!lm), type: 'button',
      disabled: loading || !!active || (!lm && !haveModel()),
      title: lm ? 'Unload and free the memory' : 'Load the model now',
      onclick: () => { if (lm) unloadModel(); else if (cm) loadModel(cm.id); },
    }, h('span', { class: 'knob' }));
    const sec = (id: string, ic: string, title: string, ...body: (HTMLElement | null)[]) =>
      h('section', { class: 'set-sec', id: `set-${id}`, 'data-sec': id }, h('h3', { class: 'set-h' }, icon(ic, 16), title), ...body);

    function secRemote(): HTMLElement {
      const cfg = remoteCfg ?? { enabled: false, baseUrl: 'http://localhost:8080/v1', apiKey: 'your-api-key', model: 'Qwen4-35B-A3B', speakEnabled: true };
      const urlIn = h('input', { class: 'set-in', type: 'text', value: cfg.baseUrl, spellcheck: 'false', oninput: async (e: Event) => { remoteCfg = (await window.lmx.remoteConfig({ baseUrl: (e.target as HTMLInputElement).value })) ?? remoteCfg; } }) as HTMLInputElement;
      const keyIn = h('input', { class: 'set-in', type: 'text', value: cfg.apiKey, spellcheck: 'false', oninput: async (e: Event) => { remoteCfg = (await window.lmx.remoteConfig({ apiKey: (e.target as HTMLInputElement).value })) ?? remoteCfg; } }) as HTMLInputElement;
      const modelIn = h('input', { class: 'set-in', type: 'text', value: cfg.model, spellcheck: 'false', oninput: async (e: Event) => { remoteCfg = (await window.lmx.remoteConfig({ model: (e.target as HTMLInputElement).value })) ?? remoteCfg; } }) as HTMLInputElement;
      const testOut = h('span', { class: 'set-note' });
      const testBtn = h('button', {
        class: 'btn btn-sm btn-ghost', type: 'button',
        onclick: async () => {
          testBtn.replaceChildren(h('span', { class: 'spinner-sm' }));
          testOut.textContent = '';
          // The request runs in the main process (lmx:remoteTest) — renderer
          // fetch to a LAN http:// endpoint is blocked by CORS.
          try {
            const r = await window.lmx.remoteTest();
            testOut.textContent = r?.text ?? 'Failed: the main process returned nothing.';
          } catch (e) {
            testOut.textContent = `Failed: ${e instanceof Error ? e.message : String(e)}`;
          } finally {
            testBtn.replaceChildren('Test connection');
          }
        },
      }, 'Test connection');
      return sec('remote', 'globe', 'Remote LLM',
        h('div', { class: 'card set-card' },
          setRow('Use a remote computer for the AI', 'On: chat, PC Maxxer and the video skill get their answers from an OpenAI-compatible server on your network. Voice typing, files and the browser still run on this PC.', h('button', {
            class: `switch ${remoteOn ? 'on' : ''}`, role: 'switch', 'aria-checked': String(remoteOn), type: 'button',
            onclick: async () => { remoteCfg = (await window.lmx.remoteConfig({ enabled: !remoteOn })) as RemoteSettings | null; remoteOn = remoteCfg?.enabled === true; renderModels(); renderControls(); },
          }, h('span', { class: 'knob' }))),
          remoteOn ? h('div', null,
            setRow('Server address', 'The OpenAI-compatible endpoint, e.g. http://localhost:8080/v1.', urlIn),
            setRow('API key', 'Sent as a Bearer token. Leave as-is for a local server that needs none.', keyIn),
            setRow('Model name', 'The exact model id the server serves.', modelIn),
            h('div', { class: 'set-row' }, setRow('Check the connection', 'Sends a tiny test message to the server.', testBtn), testOut),
            setRow('Speak PC Maxxer replies aloud', 'On: when PC Maxxer finishes explaining something, it reads its short summary out loud with a voice installed on this PC (Windows SAPI — no download). Mouse and keyboard actions are never blocked.', h('button', {
              class: `switch ${cfg.speakEnabled !== false ? 'on' : ''}`, role: 'switch', 'aria-checked': String(cfg.speakEnabled !== false), type: 'button',
              onclick: async () => { remoteCfg = (await window.lmx.remoteConfig({ speakEnabled: cfg.speakEnabled === false })) as RemoteSettings | null; renderModels(); renderControls(); },
            }, h('span', { class: 'knob' }))),
            h('div', { class: 'set-row' },
              h('button', {
                class: 'btn btn-sm btn-ghost', type: 'button',
                // Two utterances, queued in order: English first, then Arabic.
                // If the Arabic part comes out as a short notice instead of
                // speech, no Arabic voice is registered yet (see re_notes).
                onclick: () => {
                  void window.lmx.remoteSay('Hello! This is the local Windows voice. When PC Maxxer finishes explaining something, it will read its summary out loud, just like this.');
                  void window.lmx.remoteSay('هذا اختبار الصوت العربي. إذا سمعت هذه الجملة تُنطق بوضوح، فالصوت العربي مثبَّت ويعمل بشكل صحيح.');
                },
              }, 'Test voice'),
              h('span', { class: 'set-note' }, 'Speaks an English phrase, then an Arabic one. Arabic replies automatically pick an Arabic voice when one is installed on this PC.')),
            h('div', { class: 'set-note' }, icon('info', 14), 'Images attached to a message are sent to the remote model as text only — remote vision depends on the server.'),
          ) : null,
        ),
      );
    }
    const nav = h('nav', { class: 'set-nav' },
      h('button', { class: 'set-back', type: 'button', onclick: () => showView('chat') }, icon('chevron', 14), 'Back to chat'),
      ...SECTIONS.map(([id, ic, label]) => h('button', {
        class: `set-link ${section === id ? 'on' : ''}`, type: 'button',
        onclick: () => {
          section = id;
          modelsView.querySelector(`#set-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          modelsView.querySelectorAll('.set-link').forEach((x) => x.classList.toggle('on', x === document.activeElement));
        },
      }, icon(ic, 15), label)),
    );
    const content = h('div', { class: 'set-content' },
      h('h2', { class: 'set-page-title' }, 'Settings'),
      sec('model', 'memory', 'Model & memory',
        h('div', { class: 'card set-card' },
          setRow(lm ? `${lm.name} is loaded` : loading ? 'Loading…' : 'No model loaded', lm ? `${vlabel(lm.id)} · ${ctxLabel(loadedCtx)} context${lm.turbo ? ' · Turbo on' : ''}` : 'Loads automatically when you send a message.', loadSw),
          h('div', { class: 'mem-grid' },
            memBar('RAM', mem.ram_mb, ctx.hw.ram.total_gb, 'Model files and working memory used by the engine'),
            memBar('Graphics memory', mem.vram_mb, g ? g.vram_gb : null, 'Model layers and the expert cache on the GPU'),
          ),
          setRow('Maximum speed', maxSpeed ? 'On: uses every CPU core and runs the CPU and graphics card flat out together while reading long prompts. Only for PCs with strong cooling and power supply.' : 'Off (recommended): leaves CPU cores free and eases peak power. Long prompts read a bit slower, replies stay almost as fast.', h('button', {
            class: `switch ${maxSpeed ? 'on' : ''}`, role: 'switch', 'aria-checked': String(maxSpeed), type: 'button', disabled: !!active,
            onclick: async () => { const p = await window.lmx.perf({ maxSpeed: !maxSpeed }); maxSpeed = !!p?.maxSpeed; toast(maxSpeed ? 'Maximum speed on. The engine restarted.' : 'Maximum speed off. The engine restarted.'); renderModels(); },
          }, h('span', { class: 'knob' }))),
          setRow('Turn the model off when idle', 'Frees all its memory after a quiet period. It reloads on your next message.',
            select([['0', 'Never'], ['5', 'After 5 min'], ['15', 'After 15 min'], ['30', 'After 30 min'], ['60', 'After 1 hour']].map(([value, label]) => ({ value, label })), String(idleMins()), (v) => {
              store.save('idleMins', Number(v));
              sendIdle();
            }, { cls: 'sel-plain' })),
        ),
      ),
      sec('models', 'layers', 'Models',
        ...tiers(),
      ),
      sec('voice', 'mic', 'Voice',
        h('div', { class: 'card set-card' },
          setRow('Voice typing', 'Talk instead of typing: the mic button in the chat box turns your speech into text, fully on this PC.', select([
            { value: 'off', label: 'Off' },
            { value: 'base', label: 'Whisper Base', sub: '148 MB · fastest, good for clear speech' },
            { value: 'small', label: 'Whisper Small', sub: '488 MB · more accurate, still quick' },
            { value: 'turbo', label: 'Whisper Large v3 Turbo', sub: '574 MB · most accurate' },
          ], store.load<string>('voice', 'off'), (v) => {
            store.save('voice', v);
            if (v !== 'off' && dlVariantOf('whisper', v)?.status !== 'done') void window.lmx.download('start', 'whisper', v);
            renderModels();
            renderMic();
          }, { cls: 'sel-plain', width: 300 })),
          store.load<string>('voice', 'off') !== 'off' ? h('div', { class: 'set-dl' }, downloadPanel('whisper', { variant: store.load<string>('voice', 'off'), removable: true })) : null,
          setRow('Microphone', 'Which microphone voice typing listens to.', micSlot),
          setRow('Language', 'Auto-detect works for most speech. Pick your language if it guesses wrong.', select(
            [['auto', 'Auto-detect'], ['en', 'English'], ['es', 'Spanish'], ['de', 'German'], ['fr', 'French'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['pl', 'Polish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['sr', 'Serbian'], ['hr', 'Croatian'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean']].map(([value, label]) => ({ value, label })),
            store.load<string>('voiceLang', 'auto'), (v) => store.save('voiceLang', v), { cls: 'sel-plain', width: 220 })),
          voiceSettings(),
          h('div', { class: 'set-note' }, icon('info', 14), 'Press the mic in the chat box to talk, and press it again to stop. Speech is turned into text on this PC and never leaves it.'),
        ),
      ),
      sec('agent', 'agent', 'Tools',
        h('div', { class: 'card set-card' },
          setRow('Let the AI use tools', 'The AI can read and edit files in each chat’s folder, run commands and use the web when a question needs it, and just answers when it does not.', h('button', {
            class: `switch ${toolsOn ? 'on' : ''}`, role: 'switch', 'aria-checked': String(toolsOn), type: 'button',
            onclick: () => { toolsOn = !toolsOn; renderControls(); renderModels(); },
          }, h('span', { class: 'knob' }))),
          setRow('Search engine', 'Used when the AI searches the web. Searches go from this PC straight to that site.', select([
            { value: 'duckduckgo', label: 'DuckDuckGo' },
            { value: 'bing', label: 'Bing' },
            { value: 'brave', label: 'Brave Search' },
          ], agentCfg?.search ?? 'duckduckgo', async (v) => { agentCfg = await window.lmx.agentSettings({ search: v as AgentSettings['search'] }); }, { cls: 'sel-plain' })),
          setRow('Research limit', 'How much the AI may search and read online before it has to answer with what it found.', select([
            { value: 'quick', label: 'Quick · 4 lookups, about 1½ min' },
            { value: 'balanced', label: 'Balanced · 8 lookups, about 4 min' },
            { value: 'deep', label: 'Deep · 16 lookups, about 10 min' },
          ], research(), (v) => store.save('researchLimit', v), { cls: 'sel-plain', width: 290 })),
          setRow('Thinking limit', 'The most the AI may think before each answer. Steps that use tools get a shorter limit. Lower is faster.', select([
            { value: 'short', label: 'Short · 1,000 tokens' },
            { value: 'medium', label: 'Medium · 3,000 tokens' },
            { value: 'long', label: 'Long · 12,000 tokens' },
            { value: 'none', label: 'No limit' },
          ], thinkLimit(), (v) => store.save('thinkLimit', v), { cls: 'sel-plain', width: 290 })),
        ),
      ),
      sec('privacy', 'lock', 'Privacy & security',
        h('div', { class: 'card set-card' },
          setRow('App lock', store.vaultOn() ? 'On. LocalMaxxer asks for your PIN when it opens. Chats and jobs are stored encrypted (AES-256, key made from your PIN with scrypt). Three wrong PINs erase everything.' : 'Ask for a PIN when LocalMaxxer opens and keep chats and jobs encrypted on disk. Three wrong PINs erase everything.', h('button', {
            class: `switch ${store.vaultOn() ? 'on' : ''}`, role: 'switch', 'aria-checked': String(store.vaultOn()), type: 'button',
            onclick: async () => {
              if (!store.vaultOn()) {
                const ok = await setupPin(async (pin) => {
                  const data = store.secureData();
                  const done = await window.lmx.lockEnable(pin, data, store.plainSnapshot());
                  if (done) store.useVault(data);
                  return done;
                });
                if (ok) toast('App lock is on. LocalMaxxer restarts once to remove the old unencrypted copies.');
              } else {
                const ok = await askPin('Turn off the app lock', 'Enter your PIN. Chats are then stored without encryption.', async (pin) => {
                  store.flushNow();
                  const mem = store.secureData();
                  const r = await window.lmx.lockDisable(pin);
                  if (r.ok) {
                    store.leaveVault(mem);
                    return null;
                  }
                  return r.wipe ? 'Too many wrong PINs. Erasing everything…' : `Wrong PIN. ${r.left} ${r.left === 1 ? 'try' : 'tries'} left before everything is erased.`;
                });
                if (ok) toast('App lock is off.');
              }
              renderModels();
            },
          }, h('span', { class: 'knob' }))),
          store.vaultOn() ? setRow('Lock now', 'Closes your chats until the PIN is entered again.', h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { store.flushNow(); window.setTimeout(() => void window.lmx.lockNow(), 450); } }, icon('lock', 14), 'Lock')) : null,
        ),
        h('div', { class: 'card set-card danger-card' },
          setRow('Panic: erase everything', 'Deletes every downloaded model, all chats and jobs, the agent browser profile, settings and caches from this PC, then restarts LocalMaxxer like new. Files made by AI models in your folders stay.', h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: !!active, onclick: () => void confirmPanic() }, icon('alert', 14), 'Erase everything')),
        ),
      ),
      sec('look', 'palette', 'Appearance',
        h('div', { class: 'card set-card' },
          setRow('Theme', null, select([{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }], themePref() === 'light' ? 'light' : 'dark', (v) => setThemePref(v as ThemePref), { cls: 'sel-plain' })),
        ),
      ),
      sec('chats', 'chats', 'Chats',
        h('div', { class: 'card set-card' },
          setRow(chats.length ? `${chats.length} chat${chats.length === 1 ? '' : 's'} saved on this PC` : 'No saved chats', 'Chats never leave this computer.', clearBtn),
        ),
      ),
      sec('storage', 'folder', 'Storage',
        h('div', { class: 'card set-card' },
          setRow('Model files folder', modelsFolder(), h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => { const err = await chooseFolder(); if (err) toast(err); renderModels(); } }, 'Change')),
        ),
      ),
      sec('pc', 'cpu', 'This PC',
        h('div', { class: 'card set-card' },
          h('div', { class: 'pc-strip flat' },
            pcItem('gpu', g ? g.name : 'No GPU', g ? `${fmt(g.vram_gb, 1)} GB` : 'CPU only'),
            pcItem('ram', `${fmt(ctx.hw.ram.installed_gb ?? ctx.hw.ram.total_gb)} GB RAM`, `${fmt(b.ram_bw_gbs)} GB/s`),
            pcItem('cpu', ctx.hw.cpu.brand.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim(), `${ctx.hw.cpu.physical_cores} cores`),
          ),
          setRow('Scan again', 'Re-check the hardware after an upgrade or driver update.', h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => onRescan() }, icon('refresh', 14), 'Re-scan')),
        ),
      ),
      secRemote(),
      sec('about', 'info', 'About & updates', h('div', { class: 'card set-card' }, updateRow())),
    );
    const scroller = h('div', { class: 'set-scroll' }, content);
    const prevTop = (modelsView.querySelector('.set-scroll') as HTMLElement | null)?.scrollTop ?? 0;
    modelsView.replaceChildren(h('div', { class: 'set-wrap' }, nav, scroller));
    scroller.scrollTo({ top: prevTop, behavior: 'instant' });
    scroller.addEventListener('scroll', () => {
      let cur = SECTIONS[0][0];
      for (const el of Array.from(scroller.querySelectorAll<HTMLElement>('.set-sec'))) if (el.offsetTop - scroller.offsetTop <= scroller.scrollTop + 80) cur = el.dataset.sec ?? cur;
      if (cur !== section) {
        section = cur;
        nav.querySelectorAll<HTMLElement>('.set-link').forEach((x, i) => x.classList.toggle('on', SECTIONS[i][0] === cur));
      }
    });
  }

  function openSettingsAt(id: string) {
    section = id;
    showView('models');
    requestAnimationFrame(() => modelsView.querySelector(`#set-${id}`)?.scrollIntoView({ block: 'start' }));
  }

  function pcItem(ic: string, title: string, sub: string) {
    return h('div', { class: 'pc-item', title: `${title} · ${sub}` }, h('span', { class: 'pc-icon' }, icon(ic, 16)), h('span', { class: 'pc-name' }, title), h('span', { class: 'pc-sub' }, sub));
  }

  let upd: import('./api.js').UpdateInfo | null = null;
  let updBusy = '';
  function updateRow(): HTMLElement {
    const slot = h('div', { class: 'upd' });
    const render = () => {
      const cur = upd?.current ?? '';
      const desc = updBusy ? updBusy : !upd ? 'Checks GitHub for a newer version. Nothing updates unless you say so.' : upd.error ? upd.error : upd.newer ? `Version ${upd.latest} is available.${upd.asset ? ` ${fmt(upd.asset.size / 1e6)} MB download.` : ''}` : `You have the latest version${upd.latest ? ` (${upd.latest})` : ''}.`;
      const btn = upd?.newer && upd.asset && upd.installable
        ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', disabled: !!updBusy, onclick: async () => {
            updBusy = 'Downloading the update…';
            render();
            const err = await window.lmx.updateInstall();
            updBusy = err ?? 'Installing. LocalMaxxer restarts in a moment…';
            render();
          } }, icon('download', 14), 'Download and install')
        : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: !!updBusy, onclick: async () => {
            updBusy = 'Checking…';
            render();
            upd = await window.lmx.updateCheck();
            updBusy = '';
            render();
          } }, icon('refresh', 14), 'Check for updates');
      slot.replaceChildren(setRow(`LocalMaxxer${cur ? ` ${cur}` : ''}`, desc, btn), ...(upd?.newer && upd.notes ? [h('pre', { class: 'upd-notes' }, upd.notes)] : []));
    };
    render();
    return slot;
  }

  function rowActions(m: ModelRec, vid: string, fits: boolean): HTMLElement {
    const el = h('div', { class: 'row-acts' });
    let armed = false;
    let timer: number | undefined;
    const render = () => {
      if (!fits) {
        el.replaceChildren(
          h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: true }, 'Not supported on this PC'),
          h('button', { class: 'icon-btn sm2', type: 'button', title: 'Re-scan this PC', onclick: () => onRescan() }, icon('refresh', 15)),
        );
        return;
      }
      const s = variantsOf(m.id).find((x) => x.variant === vid);
      if (!s) {
        el.replaceChildren(h('span', { class: 'set-muted' }, 'Not available'));
        return;
      }
      const act = (a: 'start' | 'pause' | 'remove') => void window.lmx.download(a, s.model, s.variant);
      const ib = (ic: string, title: string, fn: () => void, cls = '') => h('button', { class: `icon-btn sm2 ${cls}`, type: 'button', title, 'aria-label': title, onclick: fn }, icon(ic, 15));
      const pct = s.total > 0 ? Math.min(100, (100 * s.done) / s.total) : 0;
      const bar = () => h('div', { class: 'mini-bar', title: s.error ?? `${fmt(pct)}%` }, h('div', { class: 'mini-fill', style: { width: `${pct.toFixed(1)}%` } }));
      if (s.status === 'missing') {
        el.replaceChildren(h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => act('start') }, icon('download', 14), 'Download'));
        return;
      }
      if (s.status === 'downloading' || s.status === 'checking' || s.status === 'verifying') {
        el.replaceChildren(bar(), h('span', { class: 'v-pct' }, s.status === 'downloading' ? `${fmt(pct)}%` : 'Checking…'), ...(s.status === 'downloading' ? [ib('pause', 'Pause', () => act('pause'))] : []));
        return;
      }
      if (s.status === 'paused' || s.status === 'error') {
        el.replaceChildren(bar(), h('button', { class: 'btn btn-sm btn-primary', type: 'button', title: s.error ?? '', onclick: () => act('start') }, s.status === 'error' ? 'Retry' : 'Resume'));
        return;
      }
      const sel = model()?.id === m.id && variantOf(m.id) === vid;
      const on = loadedId === m.id && loadedVariant === vid;
      const pickThis = () => {
        store.save(`variant.${m.id}`, vid);
        selectModel(m.id);
      };
      el.replaceChildren(
        sel ? h('span', { class: 'badge accent' }, 'In chat') : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { pickThis(); renderModels(); } }, 'Use in chat'),
                h('button', { class: `switch ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), type: 'button', disabled: loading || !!active, title: on ? 'Turn off and free the memory' : 'Turn on now', onclick: () => { if (on) unloadModel(); else { pickThis(); loadModel(m.id); } } }, h('span', { class: 'knob' })),
        ib('folder', `Show in folder · ${s.dir}`, () => void window.lmx.reveal(s.model, s.variant)),
        ib('trash', armed ? 'Click again to delete these files' : 'Delete files', () => {
          if (!armed) {
            armed = true;
            window.clearTimeout(timer);
            timer = window.setTimeout(() => { armed = false; render(); }, 3000);
            render();
            return;
          }
          armed = false;
          if (on) unloadModel();
          act('remove');
        }, armed ? 'danger' : ''),
      );
    };
    watch(el, render);
    return el;
  }
  function showView(v: 'chat' | 'models' | 'job' | 'image') {
    view = v;
    chatView.classList.toggle('hidden', v !== 'chat');
    modelsView.classList.toggle('hidden', v !== 'models');
    jobView.classList.toggle('hidden', v !== 'job');
    imageView.el.classList.toggle('hidden', v !== 'image');
    if (v === 'job') renderJobView();
    if (v === 'image') {
      imageView.render();
      imageView.focus();
    }
    if (v === 'models') {
      send({ type: 'memory' });
      renderModels();
    } else if (v !== 'image') input.focus();
    renderNav();
    renderChatList();
    panel.suspend(v === 'chat' ? isEmptyChat() : v !== 'image');
    syncPeek();
  }

  function renderAll() {
    renderNav();
    renderControls();
    renderCompactBar();
    renderChatList();
    renderTranscript();
    if (view === 'models') renderModels();
    if (view === 'job') renderJobView();
    panel.render();
  }

  function openChat(c: Chat) {
    appEl.classList.remove('rail-open');
    current = c;
    if (c.video && panel.open && panel.tab === 'media') {
      const latest = videos.find((v) => v.chatId === c.id);
      if (latest && panel.video?.path !== latest.path) void mediaUrl(latest.path).then((url) => url && panel.playVideo({ ...latest, url, codec: latest.codec === 'vp9' ? 'VP9' : 'H.264' }, false));
    }
    if (c.model && c.model !== ctx.modelId && ctx.plan.models.some((m) => m.id === c.model)) {
      ctx.modelId = c.model;
      store.save('model', c.model);
    }
    if (view !== 'chat') showView('chat');
    syncHud();
    renderAll();
    input.focus();
  }

  function syncHud() {
    if (active) return;
    const last = current ? [...current.messages].reverse().find((m) => m.role === 'assistant' && m.stats) : undefined;
    hudTtft.textContent = last?.stats ? `${fmt(last.stats.ttft_ms)} ms` : '—';
    hudRate.textContent = last?.stats ? `${fmt(last.stats.tok_s, 1)} tok/s` : '—';
    const ls = last?.stats;
    hudSplit.textContent = ls && ls.prefill_ms !== undefined && ls.decode_ms !== undefined
      ? `prefill ${fmt(ls.prefill_ms)} ms · decode ${fmt(ls.decode_ms)} ms`
      : '';
  }

  async function pcAllowed(voice: boolean): Promise<boolean> {
    const s = await window.lmx.pcPermission();
    if (!s || s.platform !== 'darwin') return true;
    if (s.accessibility && (!voice || s.microphone === 'granted')) return true;
    return new Promise<boolean>((resolve) => {
      let done = false;
      const finish = (ok: boolean) => {
        if (done) return;
        done = true;
        back.remove();
        resolve(ok);
      };
      const row = (title: string, sub: string, ok: boolean, label: string, kind: 'accessibility' | 'microphone' | 'input') =>
        h('div', { class: 'pcp-row' },
          h('span', { class: `pcp-dot ${ok ? 'ok' : ''}` }),
          h('div', { class: 'pcp-text' }, h('b', null, title), h('small', null, sub)),
          ok ? h('span', { class: 'pcp-ok' }, 'Allowed') : h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => { await window.lmx.pcPermissionAsk(kind); void recheck(); } }, label),
        );
      const body = h('div', { class: 'pcp-rows' });
      const status = h('p', { class: 'pcp-note' }, 'After you switch LocalMaxxer on in System Settings, come back and press Check again.');
      const render = (st: { accessibility: boolean; microphone: string }) => {
        body.replaceChildren(
          row('Accessibility', 'Required. Lets Qwen 4 read app windows, click and type.', st.accessibility, 'Open Settings', 'accessibility'),
          ...(voice ? [row('Microphone', 'Required for voice. Your voice is turned into text on this Mac.', st.microphone === 'granted', 'Allow', 'microphone')] : []),
          row('Input Monitoring', 'Optional. Lets the Esc key stop PC Maxxer. The Stop button always works.', false, 'Open Settings', 'input'),
        );
      };
      const recheck = async () => {
        const st = await window.lmx.pcPermission();
        if (!st) return;
        if (st.accessibility && (!voice || st.microphone === 'granted')) finish(true);
        else render(st);
      };
      render(s);
      const back = h('div', { class: 'modal-back' }, h('div', { class: 'modal pcp' },
        h('button', { class: 'modal-x', type: 'button', 'aria-label': 'Close', onclick: () => finish(false) }, icon('close', 15)),
        h('div', { class: 'pcp-head' }, pcMark(22), h('h3', null, 'Let PC Maxxer use your Mac')),
        h('p', { class: 'pcp-sub' }, 'macOS asks you to allow this once. Everything stays on your Mac.'),
        body,
        status,
        h('div', { class: 'pcp-btns' }, h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => finish(false) }, 'Cancel'), h('button', { class: 'btn btn-primary', type: 'button', onclick: () => void recheck() }, 'Check again')),
      ));
      document.body.append(back);
    });
  }

  async function startVoicePc() {
    if (!(await pcAllowed(true))) return;
    const q = pcModel();
    if (!remoteOn && (!q || !downloaded.has(q.id))) {
      toast('PC Maxxer (Voice) needs Qwen 4. Download it in Settings → Models first.');
      return;
    }
    const v = voiceVariant();
    if (v === 'off') {
      toast('Pick a voice model in Settings → Voice so you can talk to PC Maxxer.');
      openSettingsAt('voice');
      return;
    }
    // dlVariantOf() (not variantsOf()) — see toggleMic(): whisper 'turbo' is
    // filtered out of variantsOf() but IS the downloaded Large v3 Turbo.
    const st = dlVariantOf('whisper', v);
    if (st?.status !== 'done') {
      if (!st || st.status === 'missing' || st.status === 'paused' || st.status === 'error') void window.lmx.download('start', 'whisper', v);
      toast('The voice model is still downloading. It only takes a moment.');
      openSettingsAt('voice');
      return;
    }
    if (!(await microphones()).length) {
      toast('No microphone was found on this PC. Plug one in to use PC Maxxer (Voice).');
      return;
    }
    if (active || imageRun) {
      toast('Wait for the current answer to finish first.');
      return;
    }
    const quickest = dlVariantOf('whisper', 'small')?.status === 'done' ? 'small' : v;
    const ok = await window.lmx.pcVoice({
      whisper: quickest,
      lang: store.load<string>('voiceLang', 'auto'),
      mic: store.load<string>('micId', 'default'),
      gen: { model: q?.id ?? 'remote', variant: q ? variantOf(q.id) ?? undefined : undefined, context: Math.max(contextLen(), Math.min(PC_MIN_CTX, ctxMax())), turbo: q ? turboOf(q.id) : true, think_limit: THINK[thinkLimit()] },
    });
    if (!ok) toast('PC Maxxer (Voice) could not start. Is the engine running?');
  }
  window.addEventListener('lmx:pcvoice', () => void startVoicePc());

  async function setChatPc(v: boolean) {
    if (v) {
      const q = pcModel();
      if (!(await pcAllowed(false))) return;
      if (!remoteOn && (!q || !downloaded.has(q.id))) {
        toast('PC Maxxer needs Qwen 4. Download it in Settings → Models first.');
        return;
      }
      if (q && q.id !== ctx.modelId) {
        ctx.modelId = q.id;
        store.save('model', q.id);
      }
    }
    if (current) {
      current.pc = v;
      if (current.messages.length) persist();
    } else {
      pcOn = v;
    }
    toast(v ? 'PC Maxxer (Text) on: Qwen 4 uses your computer in this chat. Esc stops it.' : 'PC Maxxer (Text) off: back to a normal chat.');
    renderAll();
  }
  function newChat() {
    current = null;
    if (view !== 'chat') showView('chat');
    syncHud();
    renderAll();
    input.focus();
  }

  function newVideo() {
    current = null;
    if (view !== 'chat') showView('chat');
    syncHud();
    renderAll();
    input.focus();
  }

  function persist() {
    chats = chats.slice(0, MAX_CHATS);
    if (chats.length) store.save('chats', chats);
    else store.remove('chats');
  }

  function ensureChat(firstText: string): Chat {
    if (current) return current;
    const now = Date.now();
    const title = firstText.slice(0, 60) + (firstText.length > 60 ? '…' : '');
    const c: Chat = isVideoChat() && videoDraft
      ? { id: videoDraft.id, title, created: now, updated: now, model: model()?.id, messages: [], folder: videoDraft.folder, tools: true, video: true }
      : { id: newId('c'), title, created: now, updated: now, model: model()?.id, messages: [], folder: toolsOn ? draftFolder ?? undefined : undefined, tools: toolsOn, ...(pcOn ? { pc: true } : {}) };
    videoDraft = null;
    chats.unshift(c);
    current = c;
    return c;
  }

  function touch(c: Chat) {
    c.updated = Date.now();
    chats = [c, ...chats.filter((x) => x !== c)];
  }

  input.addEventListener('input', () => {
    const m = model();
    if (m && !remoteOn && haveModel() && !loadedId && !loading && !active && input.value.trim().length >= 2) loadModel(m.id);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  });
  sendBtn.addEventListener('click', () => (active ? stop() : void submit()));

  document.addEventListener('keydown', (e) => {
    if (e.ctrlKey && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      openSearch();
    } else if (e.ctrlKey && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      setCollapsed(!collapsed);
    } else if (e.key === 'Escape') {
      closePicker();
    }
  });

  function setBusy(busy: boolean) {
    sendBtn.replaceChildren(icon(busy ? 'stop' : 'send', 18));
    sendBtn.classList.toggle('busy', busy);
    sendBtn.dataset.tip = busy ? 'Stop' : 'Send (Enter)';
    renderControls();
  }

  async function submit() {
    const text = input.value.trim();
    if (!text && !pending.length) return;
    if (attaching) {
      toast('Still reading your files…');
      return;
    }
    if (active) {
      toast(active.chat?.jobId ? 'A job is running. Wait for it, or press stop.' : 'The AI is still answering. Wait for it, or press stop.');
      return;
    }
    if (imageRun) {
      toast('An image is being made. Wait for it, or stop it in the Image tab.');
      return;
    }
    const m = model();
    if (!m || !haveModel()) {
      toast(`Download ${short(m)} first — open Settings → Models to get it.`);
      return;
    }
    if (isPcChat()) {
      const q = pcModel();
      if (!(await pcAllowed(false))) return;
      if (q && !remoteOn && !downloaded.has(q.id)) {
        toast('PC Maxxer needs Qwen 4. Download it in Settings → Models first.');
        return;
      }
      if (q && q.id !== ctx.modelId) {
        ctx.modelId = q.id;
        store.save('model', q.id);
      }
    }
    if (isVideoChat() && m.tools === false && !remoteOn) {
      toast(`${short(m)} cannot make videos. Switch to Qwen 4 in the model picker.`);
      return;
    }
    if (isVideoChat() && !current) {
      const cid = newId('c');
      const ws = await window.lmx.videoWorkspace(cid);
      if (!ws) {
        toast('Could not create a folder for this video.');
        return;
      }
      videoDraft = { id: cid, folder: ws };
    }
    if (!isVideoChat() && !isPcChat() && chatTools() && m.tools !== false && !folderOf()) {
      toast('Choose a folder for the AI to work in first.');
      if (!(await pickFolder())) return;
    }
    const files = pending;
    const chat = ensureChat(text || files.map((f) => f.name).join(', '));
    chat.messages.push(files.length ? { role: 'user', text, files } : { role: 'user', text });
    pending = [];
    renderAttach();
    input.value = '';
    run(chat);
  }

  function editFrom(index: number) {
    if (active || !current) return;
    const m = current.messages[index];
    if (!m || m.role !== 'user') return;
    if (current.summary && index < (current.summaryUpTo ?? 0)) {
      current.summary = undefined;
      current.summaryUpTo = undefined;
    }
    current.messages = current.messages.slice(0, index);
    persist();
    pending = m.files ?? [];
    renderAttach();
    renderAll();
    input.value = m.text;
    input.focus();
  }

  function regenerate() {
    if (active || !current) return;
    if (current.messages[current.messages.length - 1]?.role === 'assistant') current.messages.pop();
    if (!current.messages.length) return;
    run(current);
  }

  function historyFor(chat: Chat): ReturnType<typeof agentHistory> {
    const from = chat.summary ? chat.summaryUpTo ?? 0 : 0;
    const out: ReturnType<typeof agentHistory> = [];
    for (const x of chat.messages.slice(from)) {
      if (x.role === 'assistant' && x.agent && x.steps?.length) out.push(...agentHistory(x.steps, x.text));
      else if (x.role === 'user' && x.files?.length) {
        const fm = forModel(x.text, x.files, sees(), chat.tools ?? toolsOn);
        out.push(fm.images.length ? { role: 'user', content: fm.content, images: fm.images } : { role: 'user', content: fm.content });
      } else if (x.text || x.role === 'user') out.push({ role: x.role, content: x.text });
    }
    if (chat.summary) out.unshift({ role: 'system', content: `Summary of the earlier part of this conversation (older messages were compacted to save context):\n\n${chat.summary}` });
    return out;
  }

  function run(chat: Chat, opts: { thinking?: boolean; perm?: 'bypass' | 'ask'; tools?: boolean; model?: string } = {}) {
    const m = (opts.model ? ctx.plan.models.find((x) => x.id === opts.model) : null) ?? model();
    if (!m || (!remoteOn && !downloaded.has(m.id))) return;
    const refs = chat.messages.flatMap((x) => x.files ?? []);
    if (filesMissing(refs)) {
      void prefetch(refs).then(() => run(chat, opts));
      return;
    }
    const think = opts.thinking ?? thinking;
    const mode = opts.perm ?? permMode;
    const usePc = !chat.video && !!(chat.pc ?? pcOn) && (remoteOn || /^qwen4/i.test(m.id));
    const useTools = usePc || ((opts.tools ?? chat.tools ?? toolsOn) && m.tools !== false);
    chat.model = chat.model ?? m.id;
    if (chat.video) {
      chat.vfmt = chat.vfmt ?? store.load<string>('videoFormat', 'tiktok');
      chat.vlen = chat.vlen ?? store.load<string>('videoLength', '5');
      chat.voice = chat.voice ?? store.load<string>('videoVoice', 'off');
      chat.vsound = chat.vsound ?? store.load<string>('videoSound', 'on');
      void window.lmx.videoPrefs({ fmt: chat.vfmt, len: chat.vlen, sound: chat.vsound, voice: voiceReady() ? chat.voice : 'off' });
    }
    const history = historyFor(chat);
    if (chat.video) history.unshift({ role: 'system', content: videoNote(chat) });
    if (!useTools) history.unshift({ role: 'system', content: 'Tools are turned off in this chat, so you cannot create or save files, run commands or browse the web. If the user asks for that, give them the full result here and mention they can turn tools on with the wrench button under the message box so you can do it for them.' });
    const reply: Msg = useTools ? { role: 'assistant', text: '', agent: true, steps: [], at: Date.now() } : { role: 'assistant', text: '', at: Date.now() };
    chat.messages.push(reply);
    touch(chat);
    if (!remoteOn && loadedId !== m.id) loading = true;
    renderAll();
    const el = chat === current ? msgs.querySelector<HTMLElement>(`[data-i="${chat.messages.length - 1}"]`) : null;
    const body = (el?.querySelector('.agent-steps, .md') as HTMLElement | null) ?? h('div', { class: reply.agent ? 'agent-steps' : 'md' });
    body.classList.add('streaming');
    const id = newId('g');
    active = { id, msg: reply, body, sentAt: performance.now(), firstAt: null, tokens: 0, thinkAt: null, kind: 'chat', turn: 0, chat };
    if (chat.video && sideMode === 'video') renderChatList();
    hudTtft.textContent = '…';
    hudRate.textContent = '…';
    hudSplit.textContent = '';
    setBusy(true);
    send({
      type: 'generate', id, chat: chat.id, messages: history, effort: opts.thinking !== undefined ? (think ? 'high' : 'off') : effort, model: m.id, context: chat.video ? Math.max(contextLen(), Math.min(VIDEO_MIN_CTX, ctxMax())) : usePc ? Math.max(contextLen(), Math.min(PC_MIN_CTX, ctxMax())) : contextLen(), variant: variantOf(m.id) ?? undefined, turbo: turboOf(m.id),
      think_limit: THINK[thinkLimit()],
      agent: usePc ? { workspace: agentCfg?.workspace, bypass: true, pc: true } : useTools ? { workspace: chat.folder ?? agentCfg?.workspace, allow: chat.allow ?? [], bypass: mode === 'bypass', research: RESEARCH[research()], video: !!chat.video } : undefined,
    });
  }

  function settleSkills(msg: Msg) {
    for (const s of msg.steps ?? []) if (s.kind === 'skill' && s.status === 'running') s.status = 'done';
  }

  function onToolEvent(m: any) {
    const a = active!;
    const st = a.msg.steps ?? (a.msg.steps = []);
    const find = () => st.find((s) => s.t === 'tool' && s.call === m.call);
    if (m.type === 'skill') {
      st.push({ t: 'tool', turn: a.turn, call: `${m.id}:skill:${m.name}`, kind: 'skill', label: m.label ?? m.name, status: 'running', args: { skill: m.name } });
      scheduleRender();
      return;
    }
    settleSkills(a.msg);
    if (m.type === 'tool_prep') {
      if (m.state === 'start') st.push({ t: 'tool', turn: a.turn, status: 'prep' });
      else if (m.state === 'progress') {
        const p = [...st].reverse().find((s) => s.status === 'prep');
        if (p) {
          p.chars = m.chars;
          if (m.name) p.name = m.name;
          if (typeof m.delta === 'string') p.live = (p.live ?? '') + m.delta;
        }
      }
    } else if (m.type === 'tool_call') {
      let s = st.find((x) => x.t === 'tool' && x.status === 'prep');
      if (!s) {
        s = { t: 'tool', turn: Math.max(0, a.turn - 1) };
        st.push(s);
      }
      Object.assign(s, { call: m.call, name: m.name, kind: m.kind, label: m.label, args: m.args, status: 'pending', live: undefined });
      renderTasks();
    } else if (m.type === 'tool_ask') {
      const s = find();
      if (s) {
        s.status = 'ask';
        s.preview = m.preview;
      }
    } else if (m.type === 'tool_start') {
      const s = find();
      if (s && s.status !== 'question') s.status = 'running';
    } else if (m.type === 'tool_question') {
      const s = find();
      if (s) {
        s.status = 'question';
        s.question = m.question;
      }
    } else if (m.type === 'tool_result') {
      const s = find();
      if (s) Object.assign(s, { status: m.denied ? 'denied' : m.ok ? 'done' : 'error', title: m.title, detail: m.detail, model: m.model, path: m.path ?? s.path ?? undefined, added: m.added, removed: m.removed, ms: m.ms, pct: undefined });
      renderTasks();
      if (s?.kind === 'video') renderSideTabs();
    } else if (m.type === 'video_progress') {
      const s = find();
      if (s) {
        if (s.status === 'pending') s.status = 'running';
        s.pct = Math.max(0, Math.min(1, Number(m.pct) || 0));
      }
      if (sideMode === 'video') renderChatList();
      else renderSideTabs();
    } else if (m.type === 'video_done') {
      const s = find();
      const v = m.video as VideoItem;
      mediaCache.delete(v.path);
      if (v.thumb) mediaCache.delete(v.thumb);
      if (s) Object.assign(s, { path: v.path, thumb: v.thumb, vw: v.width, vh: v.height, vdur: v.duration });
      videos = [{ ...v, chatId: a.chat?.id }, ...videos.filter((x) => x.path !== v.path)].slice(0, 300);
      store.save('videos', videos);
      if (m.url) mediaCache.set(v.path, Promise.resolve(m.url));
      if (v.thumb && m.thumbUrl) mediaCache.set(v.thumb, Promise.resolve(m.thumbUrl));
      if (a.chat === current && m.url) panel.playVideo({ ...v, url: m.url, codec: v.codec === 'vp9' ? 'VP9' : 'H.264' });
      renderChatList();
    } else if (m.type === 'video_open') {
      if (a.chat === current && m.url) {
        const v = videos.find((x) => x.path === m.path);
        panel.playVideo({ path: m.path, url: m.url, name: v?.name ?? fileOf(m.path), width: v?.width ?? 0, height: v?.height ?? 0, fps: v?.fps ?? 30, duration: v?.duration ?? 0, bytes: v?.bytes, codec: v ? (v.codec === 'vp9' ? 'VP9' : 'H.264') : undefined, audio: v?.audio });
      }
    } else if (m.type === 'turn_end') {
      if (!m.calls) a.msg.steps = st.filter((s) => s.status !== 'prep');
      a.turn += 1;
    }
    scheduleRender();
    if (a.chat === current) panel.renderIf(['terminal', 'tasks']);
  }

  const taskOut = new Map<string, string>();
  const toolSteps = (m: Msg) => (m.steps ?? []).filter((s) => s.t === 'tool' && s.status !== 'prep' && s.name);
  function taskList(): PanelTask[] {
    const out: PanelTask[] = [];
    const cleared = store.load<number>('tasksCleared', 0);
    for (const c of chats) {
      c.messages.forEach((m, i) => {
        if (m.role !== 'assistant') return;
        const tools = toolSteps(m);
        if (!tools.length) return;
        const live = active?.msg === m;
        const at = m.at ?? c.updated;
        if (!live && at < cleared) return;
        const prompt = [...c.messages.slice(0, i)].reverse().find((x) => x.role === 'user')?.text ?? c.title;
        const steps: TaskStep[] = tools.map((s) => ({
          title: stepSummary(s),
          kind: s.kind ?? 'other',
          status: s.status ?? 'done',
          added: s.added,
          removed: s.removed,
          path: s.path,
          detail: s.detail?.trim() ? s.detail : s.kind === 'edit' ? s.args?.content ?? s.args?.new ?? '' : s.model ?? '',
          diff: s.kind === 'edit',
        }));
        out.push({
          id: live ? active!.id : `${c.id}:${i}`,
          title: prompt.split('\n')[0].slice(0, 120),
          kind: 'agent',
          started: at,
          ended: live ? undefined : at + (m.ms ?? 0),
          state: live ? 'running' : m.cancelled ? 'stopped' : 'done',
          chatId: c.id,
          msgIndex: i,
          actions: tools.length,
          files: new Set(tools.filter((s) => s.path && (s.added ?? 0) + (s.removed ?? 0) > 0).map((s) => s.path)).size,
          added: tools.reduce((n, s) => n + (s.added ?? 0), 0),
          removed: tools.reduce((n, s) => n + (s.removed ?? 0), 0),
          last: steps[steps.length - 1]?.title,
          steps,
        });
      });
    }
    for (const t of tasks.values()) if (t.kind === 'shell' && (t.state === 'running' || t.started >= cleared)) out.push(t);
    return out.sort((a, b) => b.started - a.started).slice(0, 40);
  }

  function renderTasks() {
    const running = (active && active.msg.steps && toolSteps(active.msg).length ? 1 : 0) + Array.from(tasks.values()).filter((t) => t.state === 'running').length;
    tasksBtn.classList.toggle('live', running > 0);
    tasksBtn.classList.toggle('on', panel.open);
    if (tasksBtn.dataset.running !== String(running)) {
      tasksBtn.dataset.running = String(running);
      tasksBtn.replaceChildren(...(running ? [h('span', { class: 'spinner-sm' }), h('span', null, `${running} running`)] : [h('span', { class: 'mirror-x' }, icon('sidebar', 16))]));
    }
    panel.renderIf('tasks');
  }
  tasksBtn.addEventListener('click', () => panel.toggle(!panel.open && tasksBtn.classList.contains('live') ? 'tasks' : undefined));

  function cliOf(s: Step): string {
    const a = s.args ?? {};
    const q = (v?: string) => (v === undefined ? '' : /\s/.test(v) ? `"${v}"` : v);
    const n = s.name ?? '';
    if (n === 'read' || n === 'read_file' || n === 'list_directory') return `read ${a.path ?? '.'}${a.offset ? ` --from ${a.offset}` : ''}`;
    if (n === 'write' || n === 'write_file') return `write ${a.path ?? ''}`;
    if (n === 'edit' || n === 'edit_file') return `edit ${a.path ?? ''}`;
    if (n === 'find' || n === 'search_files' || n === 'grep') return `find${a.name || a.pattern ? ` ${q(a.name ?? a.pattern)}` : ''}${a.text || a.query ? ` --text ${q(a.text ?? a.query)}` : ''}${a.path ? ` in ${a.path}` : ''}`;
    if (n === 'browser' || n === 'web_search' || n === 'web_fetch') {
      const act = a.action ?? (n === 'web_search' ? 'search' : 'open');
      const obj = a.url ?? (a.query !== undefined ? q(a.query) : a.ref ? `[${a.ref}]` : a.index ?? '');
      return `browser ${act}${obj ? ` ${obj}` : ''}${act === 'type' && a.text ? ` ${q(a.text)}` : act === 'key' && a.text ? ` ${a.text}` : ''}`;
    }
    if (n === 'ask' || n === 'ask_user') return `ask ${q(a.question ?? '')}`;
    return n;
  }

  function clipLines(t: string, n: number): string {
    const lines = t.split('\n');
    return lines.length > n ? `${lines.slice(0, n).join('\n')}\n… ${lines.length - n} more lines` : t;
  }

  function terminalEntries(): TermEntry[] {
    const out: TermEntry[] = [];
    const chat = current;
    if (!chat) return out;
    for (const msg of chat.messages) {
      for (const s of msg.steps ?? []) {
        if (s.t !== 'tool' || !s.call || s.status === 'prep') continue;
        const secs = s.ms !== undefined ? ` · ${(s.ms / 1000).toFixed(1)}s` : '';
        const state = s.status === 'denied' ? 'declined' : s.status === 'error' ? 'failed' : s.status === 'done' ? 'done' : s.status === 'ask' ? 'waiting for you' : 'running…';
        if (s.kind !== 'exec') {
          const isEdit = s.kind === 'edit';
          const body = s.status === 'ask' ? '' : s.detail ?? '';
          const delta = isEdit && (s.added || s.removed) ? ` · +${s.added ?? 0} −${s.removed ?? 0}` : '';
          out.push({ key: s.call, command: cliOf(s), output: clipLines(body.trim(), isEdit ? 40 : s.kind === 'web' ? 14 : 12), status: s.status ?? 'done', footer: `${s.title ?? state}${delta}${secs}`, kind: s.kind, diff: isEdit });
          continue;
        }
        const cmd = s.args?.command ?? '';
        const bg = /running in the background as (\S+?)\)/.exec(s.detail ?? '')?.[1];
        let body = s.detail ?? '';
        if (body.startsWith('$ ')) body = body.slice(body.indexOf('\n') + 1 || body.length);
        let footer: string | undefined;
        const tail = /\n?\[(exit code [^\]]+|running|finished[^\]]*|stopped[^\]]*|exited[^\]]*)\]([^\n]*)$/.exec(body);
        if (tail) {
          footer = `${tail[1]}${tail[2] ?? ''}`.trim();
          body = body.slice(0, tail.index);
        }
        if (bg) {
          const t = tasks.get(bg);
          const live = t?.state === 'running';
          out.push({ key: s.call, command: cmd || 'background command', output: taskOut.get(bg) ?? '', status: live ? 'running' : 'done', footer: t ? (live ? `running in the background · ${bg}` : t.state === 'stopped' ? 'stopped' : `exit code ${t.exit ?? '?'}`) : `background task ${bg}`, task: bg, kind: 'exec' });
          continue;
        }
        if (!cmd) {
          out.push({ key: s.call, command: `shell --check ${s.args?.task ?? s.args?.task_id ?? ''}`, output: body.trim(), status: s.status ?? 'done', footer, kind: 'exec' });
          continue;
        }
        out.push({ key: s.call, command: cmd, output: s.status === 'ask' ? '' : body.trim(), status: s.status ?? 'done', footer: s.status === 'running' || s.status === 'pending' ? 'running…' : footer ?? state, kind: 'exec' });
      }
    }
    return out;
  }
  function contextInfo() {
    const m = model();
    const lastStats = [...(current?.messages ?? [])].reverse().find((x) => x.role === 'assistant' && x.stats)?.stats;
    return {
      model: short(m),
      loaded: !!m && loadedId === m.id,
      used: current?.ctxUsed ?? 0,
      total: contextLen(),
      prompt: lastStats?.prompt_tokens,
      reused: lastStats?.prefilled_tokens,
      speed: lastStats?.tok_s,
      ram_mb: mem.ram_mb,
      vram_mb: mem.vram_mb,
      messages: current?.messages.length ?? 0,
      compacted: !!current?.summary,
      canCompact: !!current && current.messages.length > 1 && !active && haveModel(),
    };
  }

  const panel = createPanel({
    tasks: taskList,
    terminal: terminalEntries,
    context: contextInfo,
    taskOutput: (id) => taskOut.get(id),
    fetchOutput: (id) => send({ type: 'task_output', id, task: id }),
    stopTask: (t) => {
      if (t.kind === 'shell') send({ type: 'task_stop', id: t.id, task: t.id });
      else if (active?.id === t.id) stop();
    },
    openChat: (id, idx) => {
      const c = chats.find((x) => x.id === id);
      if (!c) return;
      if (c !== current) openChat(c);
      if (idx === undefined) return;
      requestAnimationFrame(() => {
        const el = msgs.querySelector<HTMLElement>(`[data-i="${idx}"]`);
        if (!el) return;
        transcript.scrollTo({ top: el.getBoundingClientRect().top - transcript.getBoundingClientRect().top + transcript.scrollTop - 16, behavior: 'smooth' });
        el.classList.remove('flash');
        void el.offsetWidth;
        el.classList.add('flash');
        el.querySelectorAll<HTMLElement>('.tool-row').forEach((r) => r.classList.add('open'));
      });
    },
    showItem: (p) => void window.lmx.showItem(p),
    preview: (p) => { panel.show('browser'); void window.lmx.browserNav('preview', p); },
    playVideo: (p) => void playPath(p),
    media: () => {
      pruneMediaSoon();
      return mediaList();
    },
    openMedia: (m) => void (m.kind === 'image' ? showImage(m.path) : playPath(m.path)),
    copyImage: (p) => void window.lmx.copyImage(p).then((ok) => toast(ok ? 'Image copied.' : 'Could not copy the image.')),
    clearFinished: () => {
      store.save('tasksCleared', Date.now());
      for (const [k, t] of tasks) if (t.state !== 'running') tasks.delete(k);
      renderTasks();
    },
    compact: () => current && compact(current),
  });
  appEl.insertBefore(panel.el, toastEl);
  const notesRo = new ResizeObserver(() => setNotesRight(16 + (panel.el.offsetWidth || 0)));
  notesRo.observe(panel.el);
  const updateRail = () => {
    const narrow = window.innerWidth < 1060 || (panel.open && window.innerWidth < 1400);
    appEl.classList.toggle('rail', narrow);
    if (!narrow) appEl.classList.remove('rail-open');
  };
  window.addEventListener('resize', updateRail);
  document.addEventListener('mousedown', (e) => {
    if (appEl.classList.contains('rail-open') && !sidebar.contains(e.target as Node)) appEl.classList.remove('rail-open');
  });
  panel.onToggle(() => {
    updateRail();
    tasksBtn.classList.toggle('on', panel.open);
    if (panel.open) send({ type: 'memory' });
  });

  window.setInterval(() => {
    const running = Array.from(tasks.values()).filter((t) => t.state === 'running');
    if (!running.length || !panel.open) return;
    if (panel.tab === 'tasks') panel.render();
    if (panel.tab === 'terminal') for (const t of running) if (t.kind === 'shell') send({ type: 'task_output', id: t.id, task: t.id });
  }, 1500);
  let jobStarting = false;
  function isJobRunning(j: Job): boolean {
    return (!!active && active.chat?.jobId === j.id) || imageRun?.jobId === j.id;
  }

  function createJob() {
    const j = newJob(newId('j'), draftFolder, permMode);
    jobs.unshift(j);
    saveJobs();
    openJob(j);
  }

  function openJob(j: Job) {
    currentJob = j;
    appEl.classList.remove('rail-open');
    showView('job');
    renderChatList();
  }

  const jobDeps = {
    save: () => saveJobs(),
    remove: (j: Job) => {
      jobs = jobs.filter((x) => x !== j);
      saveJobs();
      currentJob = null;
      showView('chat');
      renderChatList();
      toast(`Deleted “${j.name}”. Its past runs stay in your chats.`);
    },
    runNow: (j: Job) => {
      if (runJob(j)) return;
      if (active || loading || imageRun) toast('The AI is busy right now. The job can run when it is free.');
      else if ((j.kind ?? 'agent') === 'image') toast('Download the image model in the Image tab first.');
      else toast('Download the model first.');
    },
    stop: (j: Job) => {
      if (imageRun?.jobId === j.id) send({ type: 'image_stop', id: imageRun.id });
      else if (isJobRunning(j)) stop();
    },
    pickFolder: () => window.lmx.chooseWorkspace(),
    openRun: (id: string) => {
      if (id.startsWith('img:')) {
        const it = images.find((x) => x.id === id.slice(4));
        if (it) {
          setSideMode('image');
          openImage(it);
        }
        return;
      }
      const c = chats.find((x) => x.id === id);
      if (c) openChat(c);
    },
    runs: (j: Job): JobRun[] =>
      j.runs
        .map((id): JobRun | null => {
          if (id.startsWith('img:')) {
            const it = images.find((x) => x.id === id.slice(4));
            return it ? { id, title: it.prompt, when: it.created, status: 'done' } : null;
          }
          const c = chats.find((x) => x.id === id);
          if (!c) return null;
          const last = c.messages.find((x) => x.role === 'assistant');
          return { id: c.id, title: c.title, when: c.created, status: active?.chat === c ? 'running' : !last ? 'error' : last.text.startsWith('⚠') ? 'error' : last.cancelled ? 'stopped' : 'done' };
        })
        .filter((r): r is JobRun => !!r),
    running: (j: Job) => isJobRunning(j),
    busy: () => !!active || loading || !!imageRun || jobStarting,
    sizes: SIZES,
    imageReady: () => imageReady(),
    openMedia: (k: 'videos' | 'images') => void window.lmx.openMediaDir(k),
  };

  function renderJobView() {
    if (!currentJob || !jobs.includes(currentJob)) {
      jobView.replaceChildren(h('div', { class: 'jb-empty' }, icon('clock', 24), h('div', null, 'Pick a job, or make a new one.')));
      return;
    }
    const scroll = jobView.scrollTop;
    jobView.replaceChildren(jobPage(currentJob, jobDeps, () => {
      renderJobView();
      renderJobList();
    }));
    jobView.scrollTop = scroll;
  }

  function jobModel(): ModelRec | null {
    const usable = (x: ModelRec | null | undefined): x is ModelRec => !!x && x.runs !== false && x.tools !== false && (remoteOn || downloaded.has(x.id));
    const cur = model();
    if (usable(cur)) return cur;
    const all = ctx.plan.models.filter(usable);
    return all.find((x) => /qwen/i.test(x.id)) ?? all[0] ?? null;
  }

  function runJob(j: Job): boolean {
    if (active || loading || imageRun || jobStarting || !j.prompt.trim()) return false;
    const kind = j.kind ?? 'agent';
    const now = Date.now();
    if (kind === 'image') {
      if (!imageReady()) return false;
      const s = SIZES.find((x) => x.id === j.size) ?? SIZES[0];
      j.lastRun = now;
      j.count += 1;
      saveJobs();
      jobStarting = true;
      void makeImage(j.prompt, s.w, s.h, j.id).finally(() => {
        jobStarting = false;
        renderChatList();
        if (view === 'job') renderJobView();
      });
      return true;
    }
    const m = jobModel();
    if (!m) return false;
    const stamp = new Date(now).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const chat: Chat = { id: newId('c'), title: `${j.name} · ${stamp}`, created: now, updated: now, model: m.id, messages: [{ role: 'user', text: j.prompt }], folder: kind === 'video' ? undefined : j.folder ?? draftFolder ?? undefined, jobId: j.id, tools: true, video: kind === 'video' || undefined, ...(kind === 'video' ? { vfmt: j.vfmt ?? 'tiktok', vlen: j.vlen ?? '5', vsound: j.vsound ?? 'on', voice: j.voice ?? 'off' } : {}) };
    j.lastRun = now;
    j.count += 1;
    j.runs = [chat.id, ...j.runs].slice(0, 100);
    saveJobs();
    const start = () => {
      chats.unshift(chat);
      persist();
      void window.lmx.keepAwake(true);
      run(chat, { thinking: j.thinking, perm: kind === 'video' ? 'bypass' : j.perm, tools: true, model: m.id });
      renderChatList();
      if (view === 'job') renderJobView();
    };
    if (kind !== 'video') {
      start();
      return true;
    }
    jobStarting = true;
    void window.lmx.videoWorkspace(chat.id).then((ws) => {
      jobStarting = false;
      if (!ws || active || loading || imageRun) {
        j.lastStatus = 'error';
        saveJobs();
        if (view === 'job') renderJobView();
        return;
      }
      chat.folder = ws;
      start();
    });
    return true;
  }

  function jobFinished(chat: Chat, msg: Msg, status: 'done' | 'error' | 'stopped') {
    void window.lmx.keepAwake(false);
    const j = jobs.find((x) => x.id === chat.jobId);
    if (!j) return;
    j.lastEnd = Date.now();
    j.lastStatus = status;
    saveJobs();
    if (status !== 'stopped' && (document.hidden || current !== chat)) {
      try {
        const n = new Notification(status === 'done' ? `${j.name} is ready` : `${j.name} failed`, { body: msg.text.replace(/[#*`>|_]/g, '').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Open LocalMaxxer to see the result.' });
        n.onclick = () => {
          window.focus();
          openChat(chat);
        };
      } catch {
      }
    }
    renderChatList();
    if (view === 'job') renderJobView();
  }

  let lastBusy = Date.now();
  let primedFor = '';
  window.setInterval(() => {
    if (active || loading) {
      lastBusy = Date.now();
      return;
    }
    const video = sideMode === 'video';
    const key = `${loadedId}|${effort}|${video}`;
    if ((!toolsOn && !video) || !loadedId || primedFor === key || Date.now() - lastBusy < 8000 || document.activeElement === input && input.value.trim()) return;
    primedFor = key;
    send({ type: 'prime', effort, video });
  }, 2000);

  function tickJobs() {
    if (!active && !loading) {
      const now = Date.now();
      for (const j of jobs) {
        const n = nextRun(j, false, now);
        if (n !== null && n <= now && runJob(j)) break;
      }
    }
    if (sideMode === 'jobs') renderJobList();
  }
  window.setInterval(tickJobs, 15_000);

  const COMPACT_ASK =
    'Write a compact summary of our whole conversation so far, so we can keep going with less context. Keep: what I am trying to do, my requests and preferences, decisions we made, important facts, names, numbers, file names and paths, and the current state of any code we are working on (copy short code exactly; for long code keep its structure and the parts still being changed). Leave out greetings and anything already resolved. Write it as plain notes in English, not as a reply to me.';

  function compact(chat: Chat) {
    const m = model();
    if (active || !m || !haveModel() || chat.messages.length < 2) return;
    const history = historyFor(chat);
    history.push({ role: 'user', content: COMPACT_ASK });
    const id = newId('k');
    const msg: Msg = { role: 'assistant', text: '' };
    active = { id, msg, body: h('div', null), sentAt: performance.now(), firstAt: null, tokens: 0, thinkAt: null, kind: 'compact', upTo: chat.messages.length, turn: 0 };
    if (!remoteOn && loadedId !== m.id) loading = true;
    setBusy(true);
    renderCompactBar();
    send({ type: 'generate', id, chat: chat.id, messages: history, effort: 'off', max_tokens: 1500, model: m.id, context: contextLen(), variant: variantOf(m.id) ?? undefined, turbo: turboOf(m.id) });
  }

  function renderMeter() {
    const total = contextLen();
    const used = current?.ctxUsed ?? 0;
    const frac = Math.max(0, Math.min(1, used / total));
    const r = 7;
    const circ = 2 * Math.PI * r;
    const ring = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    ring.setAttribute('viewBox', '0 0 18 18');
    ring.setAttribute('width', '16');
    ring.setAttribute('height', '16');
    ring.setAttribute('class', 'ring');
    ring.innerHTML = `<circle cx="9" cy="9" r="${r}" class="ring-bg"/><circle cx="9" cy="9" r="${r}" class="ring-fg" stroke-dasharray="${(frac * circ).toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 9 9)"/>`;
    const k = (n: number) => (n >= 1000 ? `${fmt(n / 1000, n >= 100000 ? 0 : 1)}K` : String(n));
    const label = current?.summary && !current.ctxUsed ? 'compacted' : used ? `${k(used)} / ${ctxLabel(total)}` : `0 / ${ctxLabel(total)}`;
    ctxRing.replaceChildren(ring, h('span', null, label));
    ctxRing.classList.toggle('warn', frac >= 0.8);
    ctxRing.classList.toggle('full', frac >= 0.95);
    ctxRing.title = current?.messages.length
      ? `${fmt(used)} of ${fmt(total)} tokens of context used (${fmt(frac * 100)}%)`
      : 'How much of the context this chat uses';
    (ctxRing as HTMLButtonElement).disabled = false;
  }
  const ctxMenu = h('div', { class: 'ipop-menu ctx-pop hidden' });
  const ctxDim = h('div', { class: 'pop-dim' });
  const ctxWrap = h('div', { class: 'ipop ctx-wrap' }, ctxRing, ctxMenu);
  const closeCtx = () => {
    ctxMenu.classList.add('hidden');
    ctxWrap.classList.remove('open');
    ctxDim.remove();
    document.removeEventListener('mousedown', ctxOutside, true);
  };
  const ctxOutside = (e: Event) => {
    if (!ctxWrap.contains(e.target as Node)) closeCtx();
  };
  function renderCtxPop() {
    const total = contextLen();
    const used = current?.ctxUsed ?? 0;
    const frac = Math.max(0, Math.min(1, used / total));
    const size = 92;
    const r = (size - 8) / 2;
    const circ = 2 * Math.PI * r;
    const big = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    big.setAttribute('viewBox', `0 0 ${size} ${size}`);
    big.setAttribute('width', String(size));
    big.setAttribute('height', String(size));
    big.setAttribute('class', `ctx-ring ${frac >= 0.95 ? 'full' : frac >= 0.8 ? 'warn' : ''}`);
    big.innerHTML = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-bg" stroke-width="8"/><circle cx="${size / 2}" cy="${size / 2}" r="${r}" class="ring-fg" stroke-width="8" stroke-dasharray="${(Math.max(0.003, frac) * circ).toFixed(2)} ${circ.toFixed(2)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>`;
    const last = [...(current?.messages ?? [])].reverse().find((x) => x.role === 'assistant' && x.stats)?.stats;
    const can = !!current && current.messages.length > 1 && !active && haveModel();
    ctxMenu.replaceChildren(
      h('div', { class: 'ctx-pop-top' },
        h('div', { class: 'cx-ring-wrap sm' }, big, h('div', { class: 'cx-ring-mid' }, h('div', { class: 'cx-pct' }, `${fmt(frac * 100)}%`), h('div', { class: 'cx-pct-sub' }, 'used'))),
        h('div', { class: 'ctx-pop-text' },
          h('div', { class: 'ctx-pop-big' }, `${fmt(used)} / ${fmt(total)} tokens`),
          h('div', { class: 'ctx-pop-sub' }, `${fmt(Math.max(0, total - used))} tokens left in this chat`),
          last ? h('div', { class: 'ctx-pop-sub' }, `Last reply reused ${fmt((100 * (last.prefilled_tokens ?? 0)) / Math.max(1, last.prompt_tokens))}% from cache`) : null,
        ),
      ),
      h('div', { class: 'ctx-pop-note' }, current?.summary ? 'This chat was compacted before. The summary carries over.' : 'When a chat gets long, compacting turns older messages into a short summary so you can keep going.'),
      h('button', { class: 'btn btn-sm btn-ghost ctx-pop-btn', type: 'button', disabled: !can, onclick: () => { closeCtx(); if (current) compact(current); } }, icon('compress', 14), 'Compact chat'),
    );
  }
  ctxRing.addEventListener('click', () => {
    if (!ctxMenu.classList.contains('hidden')) {
      closeCtx();
      return;
    }
    renderCtxPop();
    ctxMenu.classList.remove('hidden');
    ctxWrap.classList.add('open');
    document.body.append(ctxDim);
    document.addEventListener('mousedown', ctxOutside, true);
  });

  function renderCompactBar() {
    const c = current;
    const compacting = active?.kind === 'compact';
    const used = c?.ctxUsed ?? 0;
    const lastMsg = c?.messages[c.messages.length - 1];
    const cut = !!lastMsg?.cutoff;
    const near = !!c && c.messages.length > 1 && used / contextLen() >= 0.8;
    if (!compacting && !cut && !near) {
      compactBar.classList.add('hidden');
      return;
    }
    compactBar.classList.remove('hidden');
    if (compacting) {
      compactBar.replaceChildren(h('span', { class: 'spinner-sm' }), h('span', null, `Compacting this chat… ${active!.tokens ? `${fmt(active!.tokens)} tokens` : ''}`));
      return;
    }
    compactBar.replaceChildren(
      icon(cut ? 'alert' : 'info', 15),
      h('span', { class: 'compact-text' }, cut ? 'The context is full, so the last reply was cut off. Compact the chat to keep going.' : `This chat uses ${fmt((100 * used) / contextLen())}% of its context. Compact it to keep going smoothly.`),
      h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => c && compact(c) }, icon('compress', 14), 'Compact and continue'),
    );
  }

  function stop() {
    if (active) send({ type: 'cancel', id: active.id });
  }

  const thinkShown = new WeakMap<HTMLElement, string>();
  let renderCost = 0;
  let renderAt = 0;
  function scheduleRender() {
    if (renderQueued) return;
    renderQueued = true;
    const wait = renderAt + renderCost * 4 - performance.now();
    const go = () => requestAnimationFrame(() => {
      renderQueued = false;
      if (!active) return;
      const t0 = performance.now();
      const nearBottom = transcript.scrollHeight - transcript.scrollTop - transcript.clientHeight < 80;
      const slot = active.body.parentElement?.querySelector('.think-slot');
      if (slot) {
        const prev = slot.querySelector('details') as HTMLDetailsElement | null;
        const running = active.msg.thinkMs === undefined;
        const body = prev?.querySelector<HTMLElement>('.think-body');
        if (prev && body && active.msg.reasoning && prev.classList.contains('running') === running) {
          if (thinkShown.get(body) !== active.msg.reasoning) {
            const stick = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
            body.replaceChildren(renderMarkdown(active.msg.reasoning));
            thinkShown.set(body, active.msg.reasoning);
            if (stick) body.scrollTop = body.scrollHeight;
          }
        } else {
          const t = thinkEl(active.msg, true) as HTMLDetailsElement | null;
          if (t && prev) t.open = prev.open;
          slot.replaceChildren(...(t ? [t] : []));
          const nb = t?.querySelector<HTMLElement>('.think-body');
          if (nb && active.msg.reasoning) thinkShown.set(nb, active.msg.reasoning);
        }
      }
      if (active.msg.agent) renderSteps(active.body, active.msg, true);
      else active.body.replaceChildren(renderMarkdown(active.msg.text));
      if (nearBottom && active.chat === current) transcript.scrollTop = transcript.scrollHeight;
      renderAt = performance.now();
      renderCost = Math.min(renderAt - t0, 250);
    });
    if (wait > 4) window.setTimeout(go, wait);
    else go();
  }

  on(function handleMsg(m) {
    if (imageRun && m.id === imageRun.id) {
      if (m.type === 'image_progress') {
        imageRun.stage = String(m.stage ?? '');
        imageRun.progress = Number(m.progress) || 0;
        if (view === 'image') imageView.render();
        return;
      }
      if (m.type === 'image_done' || m.type === 'error') {
        const run = imageRun;
        imageRun = null;
        void window.lmx.keepAwake(false);
        const job = run.jobId ? jobs.find((x) => x.id === run.jobId) : undefined;
        if (job) {
          job.lastEnd = Date.now();
          job.lastStatus = m.type === 'error' ? 'error' : m.cancelled ? 'stopped' : 'done';
          if (m.type !== 'error' && !m.cancelled && m.path) job.runs = [`img:${run.id}`, ...job.runs].slice(0, 100);
          saveJobs();
          if (view === 'job') renderJobView();
        }
        if (m.type === 'error') imageView.setError(String(m.message ?? 'The image could not be made.'));
        else if (m.cancelled) toast('Stopped.');
        else if (m.path) {
          const item: ImageItem = { id: run.id, path: m.path, name: fileOf(m.path), prompt: run.prompt, width: m.width, height: m.height, seed: m.seed, thumb: m.thumb, bytes: m.bytes, ms: m.ms, created: Date.now(), thread: run.thread, ask: run.ask, edit: run.edit || undefined };
          images = [item, ...images].slice(0, 1000);
          store.save('images', images);
          if (!imageThread) imageThread = run.thread;
          if (document.hidden || view !== 'image') {
            try {
              const n = new Notification('Your image is ready', { body: run.ask.slice(0, 120) });
              n.onclick = () => {
                window.focus();
                setSideMode('image');
                openImage(item);
              };
            } catch {
            }
          }
        }
        renderImages();
        renderControls();
        return;
      }
    }
    if (m.type === 'hello' && Array.isArray(m.downloaded)) {
      downloaded = new Set(m.downloaded as string[]);
      renderAll();
      return;
    }
    if (m.type === 'model_state') {
      const was = loadedId;
      imageMode = !!m.image;
      loadedId = m.loaded ? (m.model as string) : null;
      loadedCtx = m.context ?? 0;
      loading = false;
      if (loadedId) downloaded.add(loadedId);
      if (was !== loadedId) {
        send({ type: 'memory' });
        primedFor = '';
        lastBusy = Date.now();
        if (!loadedId && was) toast(m.reason === 'idle' ? 'Model turned off after being idle — memory released.' : 'Model off — memory released.');
      }
      renderNav();
      renderControls();
      if (!tbMenu.classList.contains('hidden')) renderTbMenu();
      if (view === 'models') renderModels();
      return;
    }
    if (m.type === 'memory') {
      mem = { ram_mb: m.ram_mb ?? null, vram_mb: m.vram_mb ?? null };
      panel.renderIf('context');
      modelsView.querySelectorAll('.mem-live').forEach((el) => (el.textContent = `RAM ${gbOf(mem.ram_mb)} · VRAM ${gbOf(mem.vram_mb)}`));
      const gpuGb = primaryGpu(ctx.hw)?.vram_gb ?? null;
      modelsView.querySelectorAll<HTMLElement>('.mem-row').forEach((row) => {
        const kind = row.querySelector<HTMLElement>('.mem-live-val')?.dataset.kind;
        const mb = kind === 'RAM' ? mem.ram_mb : mem.vram_mb;
        const total = kind === 'RAM' ? ctx.hw.ram.total_gb : gpuGb;
        const val = row.querySelector<HTMLElement>('.mem-live-val');
        const fill = row.querySelector<HTMLElement>('.mem-fill');
        if (val) val.textContent = mb === null ? '—' : `${fmt(mb / 1024, 1)} GB`;
        if (fill && total && mb !== null) fill.style.setProperty('width', `${Math.min(100, (100 * mb) / 1024 / total).toFixed(1)}%`);
      });
      return;
    }
    if (m.type === 'engine_status') {
      banner.classList.toggle('hidden', !!m.running);
      banner.textContent = m.running ? '' : m.error ?? 'The engine is not running.';
      if (!m.running && m.error) {
        loadedId = null;
        if (active) handleMsg({ type: 'error', id: active.id, message: 'The engine stopped unexpectedly. It restarts by itself; send your message again.' });
      }
      return;
    }
    if (m.type === 'error' && (!active || m.id !== active.id)) {
      loading = false;
      renderControls();
      renderNav();
      if (m.message) toast(m.message);
      return;
    }
    if (m.type === 'task') {
      const t = tasks.get(m.task);
      if (t) {
        t.state = m.state;
        if (m.state !== 'running') {
          t.ended = Date.now();
          t.exit = m.exit_code;
        }
      } else tasks.set(m.task, { id: m.task, title: String(m.command ?? 'Command'), kind: 'shell', started: Date.now(), state: m.state, exit: m.exit_code });
      renderTasks();
      return;
    }
    if (m.type === 'task_output') {
      taskOut.set(m.task, m.text ?? '');
      renderTasks();
      panel.renderIf('terminal');
      return;
    }
    if (m.type === 'browser_state') {
      panel.browser({ tabs: m.tabs ?? [], active: m.active ?? -1, busy: m.busy ?? null });
      return;
    }
    if (!active || m.id !== active.id) return;
    if (m.type === 'tool_prep' || m.type === 'tool_call' || m.type === 'tool_ask' || m.type === 'tool_start' || m.type === 'tool_question' || m.type === 'tool_result' || m.type === 'turn_end' || m.type === 'tool_exec' || m.type === 'video_progress' || m.type === 'video_done' || m.type === 'video_open' || m.type === 'skill') {
      if (m.type !== 'tool_exec') onToolEvent(m);
      return;
    }
    if (m.type === 'error') {
      if (active.kind === 'compact') {
        toast(`Could not compact the chat: ${m.message}`);
        active = null;
        loading = false;
        setBusy(false);
        renderAll();
        return;
      }
      active.msg.text = active.msg.text || `⚠ ${m.message}`;
      active.msg.cancelled = true;
      const failed = active.chat;
      const failedMsg = active.msg;
      active = null;
      if (failed?.jobId) jobFinished(failed, failedMsg, 'error');
      loading = false;
      setBusy(false);
      persist();
      renderAll();
      return;
    }
    if (active.kind === 'compact') {
      if (m.type === 'gen_start') {
        loading = false;
        renderControls();
        renderNav();
      } else if (m.type === 'tokens') {
        if (!m.think) active.msg.text += m.text;
        active.tokens += m.count ?? 1;
        renderCompactBar();
      } else if (m.type === 'done') {
        const job = active;
        active = null;
        setBusy(false);
        const chat = current;
        const text = job.msg.text.trim();
        if (chat && !m.cancelled && text) {
          chat.summary = text;
          chat.summaryUpTo = job.upTo ?? chat.messages.length;
          chat.ctxUsed = 0;
          const lastMsg = chat.messages[chat.messages.length - 1];
          const resume = !!lastMsg?.cutoff;
          if (lastMsg) lastMsg.cutoff = false;
          persist();
          renderAll();
          toast('Chat compacted. You can keep going.');
          if (resume) {
            chat.messages.push({ role: 'user', text: 'Continue exactly where you left off.' });
            run(chat);
          }
        } else renderAll();
      }
      return;
    }
    const now = performance.now();
    if (m.type === 'gen_start') {
      loading = false;
      if (typeof m.prompt_tokens === 'number') {
        active.promptTokens = m.prompt_tokens;
        active.turnTokens = 0;
        if (active.chat) active.chat.ctxUsed = m.prompt_tokens;
      }
      renderControls();
      renderNav();
      return;
    }
    if (m.type === 'tokens') {
      settleSkills(active.msg);
      if (active.firstAt === null) {
        active.firstAt = now;
        hudTtft.textContent = `${fmt(now - active.sentAt)} ms`;
      }
      if (m.think) {
        if (active.thinkAt === null) active.thinkAt = now;
        active.msg.reasoning = (active.msg.reasoning ?? '') + m.text;
        if (m.think_done) active.msg.thinkMs = now - active.thinkAt;
      } else {
        active.msg.text += m.text;
        if (active.msg.agent) {
          const st = active.msg.steps ?? (active.msg.steps = []);
          const lastStep = st[st.length - 1];
          if (lastStep && lastStep.t === 'text' && lastStep.turn === active.turn) lastStep.text = (lastStep.text ?? '') + m.text;
          else st.push({ t: 'text', turn: active.turn, text: m.text });
        }
      }
      active.tokens += m.count ?? 1;
      active.turnTokens = (active.turnTokens ?? 0) + (m.count ?? 1);
      if (active.chat && active.promptTokens !== undefined) {
        active.chat.ctxUsed = active.promptTokens + (active.turnTokens ?? 0);
        if (now - (active.meterAt ?? 0) > 250) {
          active.meterAt = now;
          if (active.chat === current) {
            renderMeter();
            panel.renderIf('context');
          }
        }
      }
      const secs = (now - active.firstAt) / 1000;
      if (secs > 0.15) hudRate.textContent = `${fmt((active.tokens - 1) / secs, 0)} tok/s`;
      scheduleRender();
    } else if (m.type === 'done') {
      if (active.msg.reasoning && active.msg.thinkMs === undefined && active.thinkAt !== null) active.msg.thinkMs = now - active.thinkAt;
      active.msg.stats = m.stats;
      active.msg.cancelled = !!m.cancelled;
      active.msg.cutoff = !!m.stats?.context_full;
      hudRate.textContent = `${fmt(m.stats?.tok_s, 1)} tok/s`;
      hudSplit.textContent = m.stats && m.stats.prefill_ms !== undefined && m.stats.decode_ms !== undefined
        ? `prefill ${fmt(m.stats.prefill_ms)} ms · decode ${fmt(m.stats.decode_ms)} ms`
        : '';
      settleSkills(active.msg);
      if (active.msg.steps) active.msg.steps = active.msg.steps.filter((s) => s.status !== 'prep').map((s) => (s.t === 'tool' && (s.status === 'ask' || s.status === 'question' || s.status === 'running' || s.status === 'pending') ? { ...s, status: 'error', title: s.title ?? `${s.label ?? s.name} was stopped` } : s));
      if (active.msg.at) active.msg.ms = Date.now() - active.msg.at;
      const fin = active.chat ?? current;
      const finMsg = active.msg;
      active = null;
      renderTasks();
      setBusy(false);
      if (fin) {
        const s = m.stats as Stats | undefined;
        if (s) fin.ctxUsed = s.context_used ?? s.prompt_tokens + s.tokens;
        touch(fin);
      }
      persist();
      if (fin?.jobId) jobFinished(fin, finMsg, m.cancelled ? 'stopped' : 'done');
      renderAll();
    }
  });

  appEl.classList.toggle('collapsed', collapsed);
  expandBtn.classList.toggle('hidden', !collapsed);
  expandHero.classList.toggle('hidden', !collapsed);
  for (const b of reopenBtns) b.classList.toggle('hidden', !collapsed);
  updateRail();
  renderMic();
  renderTasks();
  renderAll();
  if (sideMode === 'image') showView('image');
  else if (sideMode === 'jobs') {
    currentJob = jobs[0] ?? null;
    showView('job');
  } else input.focus();
  sendIdle();
  if (!window.lmx.demo) {
    void request<{ hw: HwReport }>({ type: 'probe' }, ['probe_result'])
      .then((r) => {
        const live = r.hw;
        if (!live?.ram?.total_gb) return;
        const old = ctx.hw;
        const changed = Math.abs((old?.ram?.total_gb ?? 0) - live.ram.total_gb) > 0.5 || JSON.stringify(old?.gpus?.map((g) => [g.name, Math.round(g.vram_gb)])) !== JSON.stringify(live.gpus?.map((g) => [g.name, Math.round(g.vram_gb)]));
        if (!changed) return;
        ctx.hw = { ...old, ...live };
        store.save('hw', ctx.hw);
        renderAll();
      })
      .catch(() => {});
  }
  void request<{ plan: Plan }>({ type: 'recommend' }, ['plan'])
    .then((r) => {
      ctx.plan = r.plan;
      store.save('plan', r.plan);
      renderAll();
    })
    .catch(() => {});
  send({ type: 'hello' });
  send({ type: 'memory' });
  window.setInterval(() => {
    if (view === 'models' || (panel.open && panel.tab === 'context')) send({ type: 'memory' });
  }, 4000);
}
