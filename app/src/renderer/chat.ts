import { AgentSettings, Bench, DlState, HwReport, ModelRec, Plan, newId, on, request, send } from './api.js';
import { HubPick, bitsOf, fromDrive, hubId, inTurbo, tiers as sharedTiers, myTier, withBits } from './tiers.js';
import { makerMark } from './maker.js';
import { FileRef, drop as dropFiles, fileChip, forModel, fromDataUrl, ingest, missing as filesMissing, prefetch } from './files.js';
import { EngineMsg, Step, ToolHandlers, agentHistory, type TurnNote, fileOf, patchToolGroup, patchToolRow, summary as stepSummary, toolGroup, toolRow } from './agent.js';
import { clear, fmt, h, icon, logo, pcMark, turboMark, fitRow, PC, KEY } from './dom.js';
import { emptyCard, pixelText } from './empty.js';
import { running, eyesOf, chooseFolder, downloadPanel, items, modelsFolder, onDownloads, ownModels, refresh as refreshDownloads, variantsOf, watch, hasQwen4 } from './downloads.js';
import { kindTag, kindsCard } from './brain.js';
import { Kind, createExplore, faceOf, sharedTag, sized, ssdTag } from './explore.js';
import { askRoom } from './room.js';
import { VIDEO_VOICES, voiceControl, voiceReady, voiceSettings } from './voices.js';
import { copyButton, renderMarkdown, linkify, onPage } from './markdown.js';
import { endStream, streamMarkdown } from './stream.js';
import { type Part, settle } from './parts.js';
import { type PlanState, moved, planPart, splitPlan } from './plan.js';
import { primaryGpu } from './onboarding.js';
import { VIDEO_FORMATS, describe, nextRun, videoWish } from './jobs.js';
import { Baton, Bot, Cycle, botNote, newBot, newCycle, questionIn, ruler, upgrade } from './bots.js';
import { Work, createMaxxBot } from './maxxbot.js';
import { botAvatar } from './botface.js';
import { askBox } from './ask.js';
import { ClipItem, ClipRun, VideoEngine, chosenClip, clipDone, clipKind, clipName, CLIP_HOMES, clipHome, clipParts, clipReady, clipSize, clipVariants, createClipView, engineSeg, setClipVariant, startClipDownload } from './clips.js';
import { sizeWord, faceName, factRow, factsOf } from './facts.js';
import { playBotIntro } from './botintro.js';
import { overButtons } from './cover.js';
import { askPin, confirmPanic, lockOrSetup, setupPin } from './lock.js';
import { createCrew } from './crew.js';
import { BrowserInfo, MediaItem, PanelTask, TaskStep, TermEntry, createPanel } from './panel.js';
import { ImageItem, ImageMode, ImageRun, SIZES, chosenImage, createImageView, IMAGE_HOMES, imageDone, imageHome, imageKind, imageName, imageParts, imageVariants, imageReady, imageSize, mergePrompt, setImageVariant, startImageDownload, threadOf } from './images.js';
import { createImport, pickModel } from './importer.js';
import { iconPop } from './popover.js';
import { Recorder, microphones, transcribe } from './voice.js';
import { openVersions } from './versions.js';
import { createMe, nameRow, onName, withName } from './me.js';
import { PaletteItem, openPalette } from './palette.js';
import { notify, setNotesRight } from './notes.js';
import { select } from './select.js';
import { ThemePref, setThemePref, themePref } from './theme.js';
import * as store from './store.js';
import { SkillUse, createSkills } from './skills.js';
import { COMPACT_ASK, GO_ON, GO_ON_TOOLS, WRAP_UP, charsOf, lastPart, plainNotes, sound, summaryNote, digest, budget, type Pace } from './compact.js';
import {
  type ProjectStage,
  type ProjectState,
  activeStage,
  applyHandoffToProject,
  applyStepHarvestToProject,
  buildPlanningSystemNote,
  buildStageRolloverSummary,
  buildStageStartPrompt,
  buildStageSystemNote,
  createInitialProjectState,
  decideAutonomousNext,
  explicitQuestionIn,
  extractExplicitPlanFile,
  extractStagesFromMarkdown,
  formatAutonomousDisplayText,
  harvestStepProgress,
  hydrateProjectState,
  parseProjectPlan,
  parseStageHandoff,
  renderProgressMarkdown,
  setProjectStages,
  summarizePlanGoal,
  MID_STAGE_COMPACT_CTX_FRAC,
  STAGE_ROLLOVER_CTX_FRAC,
} from './autonomous.js';

interface Stats {
  tokens: number;
  ttft_ms: number;
  tok_s: number;
  prompt_tokens: number;
  prefilled_tokens: number;
  context_used?: number;
  parts?: { system: number; tools: number; calls: number; chat: number };
  context_full?: boolean;
  actions?: number;
  files_changed?: number;
  lines_added?: number;
  lines_removed?: number;
}

interface Msg {
  role: 'user' | 'assistant';
  text: string;
  reasoning?: string;
  thinkMs?: number;
  stats?: Stats;
  cancelled?: boolean;
  live?: boolean;
  cutoff?: boolean;
  agent?: boolean;
  steps?: Step[];
  notes?: TurnNote[];
  plan?: PlanState;
  ask?: string;
  muse?: boolean;
  at?: number;
  ms?: number;
  files?: FileRef[];
  skills?: string[];
  auto?: boolean;
}

const endSteps = (steps: Step[]): Step[] => steps.filter((s) => s.status !== 'prep').map((s) => (s.t === 'tool' && (s.status === 'ask' || s.status === 'question' || s.status === 'running' || s.status === 'pending') ? { ...s, status: 'error', title: s.title ?? `${s.label ?? s.name} was stopped` } : s));

const reopened = (m: Msg): Msg => {
  if (!m.live) return m;
  const { live: _, muse: _m, ...rest } = m;
  if (rest.plan?.asking) delete rest.plan;
  return { ...rest, cancelled: true, ...(m.reasoning ? { thinkMs: m.thinkMs ?? 0 } : {}), ...(m.steps ? { steps: endSteps(m.steps) } : {}) };
};

interface RunOpts {
  thinking?: boolean;
  perm?: 'bypass' | 'ask';
  tools?: boolean;
  model?: string;
  skill?: SkillUse;
  hops?: number;
  noProgressHops?: number;
  wrap?: boolean;
  note?: string;
}

interface Fold {
  upTo: number;
  keep: EngineMsg[];
  ask: string;
  rate: number;
  tries: number;
  opts: RunOpts;
  then?: 'answer' | 'go on' | 'wrap up';
  next?: 'digest' | 'notes';
  read?: number;
  most: number;
  ms: number;
}

interface Chat {
  id: string;
  title: string;
  named?: boolean;
  created: number;
  updated: number;
  model?: string;
  messages: Msg[];
  ctxUsed?: number;
  summary?: string;
  summaryUpTo?: number;
  summaryKeep?: EngineMsg[];
  summaryAsk?: string;
  allow?: string[];
  folder?: string;
  jobId?: string;
  ctx?: number;
  tools?: boolean;
  autoMode?: boolean;
  autonomous?: ProjectState;
  video?: boolean;
  pc?: boolean;
  pinned?: number;
  skills?: string[];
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

let tbCleanup: (() => void) | null = null;

export function runMain(root: HTMLElement, ctx: MainCtx, onRescan: () => void): void {
  let chats: Chat[] = store
    .load<Chat[]>('chats', [])
    .map((c) => {
      const hydrated = c.autonomous ? hydrateProjectState(c.autonomous) : null;
      const autonomous = hydrated && (hydrated.phase === 'running' || hydrated.phase === 'planning')
        ? { ...hydrated, phase: 'paused' as const, lastNote: hydrated.lastNote || 'Paused when the app closed. Click Resume to continue.' }
        : hydrated ?? undefined;
      return { ...c, autonomous, updated: c.updated ?? c.created ?? Date.now(), messages: c.messages.map(reopened) };
    })
    .sort((a, b) => b.updated - a.updated);
  let current: Chat | null = null;
  interface Run { waits?: boolean; fresh?: boolean; reading?: { at: number; n: number }; id: string; msg: Msg; body: HTMLElement; sentAt: number; firstAt: number | null; tokens: number; thinkAt: number | null; kind: 'chat' | 'compact'; fold?: Fold; opts?: RunOpts; turn: number; chat?: Chat; handoffCaptured?: string; ttftText?: string; rateText?: string; promptTokens?: number; turnTokens?: number; meterAt?: number; lastAt?: number; genMs?: number; genTokens?: number }
  let active: Run | null = null;
  let renderQueued = false;
  let query = '';
  let pendingDelete: string | null = null;
  let pendingTimer: number | undefined;
  let collapsed = store.load<boolean>('sidebarCollapsed', false);
  type Effort = 'off' | 'low' | 'high' | 'xhigh';
  let effort: Effort = store.load<Effort>('effort', store.load<boolean>('thinking', false) ? 'high' : 'off');
  let toolsOn = false;
  const chatTools = (): boolean => current?.tools ?? toolsOn;
  let autoModeOn = false;
  const chatAuto = (): boolean => !current?.jobId && !isVideoChat() && !isPcChat() && (current ? !!(current.autoMode || current.autonomous) : autoModeOn);
  const projectOpen = new Set<string>();
  let permMode = store.load<'bypass' | 'ask'>('permMode', 'bypass');
  const RESEARCH = { none: { lookups: 0, secs: 0 }, quick: { lookups: 4, secs: 0 }, balanced: { lookups: 8, secs: 0 }, deep: { lookups: 16, secs: 0 } };
  const THINK = { short: 1000, medium: 3000, long: 12000, none: 0 };
  type Research = keyof typeof RESEARCH;
  type ThinkLimit = keyof typeof THINK;
  const research = (): Research => { const v = store.load<string>('researchLimit', 'none'); return v in RESEARCH ? (v as Research) : 'none'; };
  const thinkLimit = (): ThinkLimit => { const v = store.load<string>('thinkLimit', 'medium'); return v in THINK ? (v as ThinkLimit) : 'medium'; };
  let draftFolder: string | null = store.load<string | null>('lastFolder', null);
  const folderOf = (): string | null => current?.folder ?? (current && current.messages.length ? agentCfg?.workspace ?? null : draftFolder);
  onPage((html) => { panel.show('browser'); void window.lmx.browserNav('page', html); });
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
  const browsers = new Map<string, BrowserInfo>();
  let browserFor = '';
  function syncBrowser() {
    const owner = current?.jobId ?? '';
    if (owner === browserFor) return;
    browserFor = owner;
    void window.lmx.browserView(owner);
    panel.browser(browsers.get(owner) ?? { tabs: [], active: -1, busy: null });
  }
  let maxSpeed = true;
  void window.lmx.perf().then((p) => {
    maxSpeed = p?.maxSpeed !== false;
  });
  let speedWait: number | undefined;
  const setSpeed = async () => {
    window.clearInterval(speedWait);
    const busy = () => answering() || !!imageRun || !!clipRun || loading;
    const later = busy();
    const p = await window.lmx.perf({ maxSpeed: !maxSpeed, later });
    maxSpeed = !!p?.maxSpeed;
    if (later) {
      speedWait = window.setInterval(() => {
        if (busy()) return;
        window.clearInterval(speedWait);
        void window.lmx.perf({ maxSpeed });
      }, 400);
    }
    toast(`Maximum speed ${maxSpeed ? 'on' : 'off'}. ${later ? 'It starts when the current work is done.' : 'The engine restarted.'}`);
    renderModels();
  };
  void window.lmx.agentSettings().then((s) => {
    agentCfg = s;
    renderControls();
  });
  interface Task { id: string; title: string; kind: 'agent' | 'shell'; started: number; ended?: number; state: string; chatId?: string; actions?: number; files?: number; added?: number; removed?: number; exit?: number }
  const tasks = new Map<string, Task>();
  let view: 'chat' | 'models' | 'job' | 'image' | 'clip' = 'chat';
  let jobs: Bot[] = store.load<Bot[]>('jobs', []).map(upgrade);
  let cycles: Cycle[] = store.load<Cycle[]>('cycles', []);
  let botRun: { bot: Bot; chat: Chat } | null = null;
  let asking: { chat: Chat; run: typeof cycleRun }[] = [];
  let cycleRun: { cycle: Cycle; step: number; baton?: Baton } | null = null;
  let before = new Set<string>();
  const pause = { since: 0, from: 0, read: 0, total: 0, again: false };
  const crew = createCrew(
    () => ({ active, botRun, cycleRun, pause: { ...pause } }),
    (s) => {
      ({ active, botRun, cycleRun } = s);
      Object.assign(pause, s.pause);
    },
    () => ({ active: null, botRun: null, cycleRun: null, pause: { since: 0, from: 0, read: 0, total: 0, again: false } }) as { active: Run | null; botRun: { bot: Bot; chat: Chat } | null; cycleRun: { cycle: Cycle; step: number; baton?: Baton } | null; pause: { since: number; from: number; read: number; total: number; again: boolean } },
    (s) => !!(s.active || s.botRun || s.cycleRun),
    () => {
      if (face()) renderAll();
    },
  );
  const answering = (): boolean => !!crew.find((s) => !!s.active);
  const busyBot = (id: string): boolean => !!crew.find((s) => s.botRun?.bot.id === id) || imageRun?.jobId === id;
  function face(): boolean {
    if (crew.aside() || crew.held()) return false;
    const chat = active?.chat ?? botRun?.chat;
    if (current && chat !== current) {
      const x = crew.find((s) => (s.active?.chat ?? s.botRun?.chat) === current);
      if (x) {
        crew.lead(x);
        return true;
      }
    }
    if (!(chat ? chat.jobId && chat !== current : cycleRun)) return false;
    crew.free();
    return true;
  }
  let userAt = 0;
  let liveClean: () => void = () => undefined;
  type SideMode = 'chats' | 'image' | 'video' | 'jobs';
  let sideMode = store.load<SideMode>('sideMode', 'chats');
  let videos: VideoItem[] = store.load<VideoItem[]>('videos', []);
  let images: ImageItem[] = store.load<ImageItem[]>('images', []);
  let imageRun: ImageRun | null = null;
  let imageMode = false;
  let clips: ClipItem[] = store.load<ClipItem[]>('clips', []);
  let clipRun: ClipRun | null = null;
  let clipMode = false;
  let clipCurrent: ClipItem | null = null;
  let videoEngine = store.load<VideoEngine>('videoEngine', 'qwen');
  let imageThread: string | null = images[0] ? threadOf(images[0]) : null;
  const threadItems = (tid: string | null): ImageItem[] => (tid ? images.filter((x) => threadOf(x) === tid).sort((a, b) => a.created - b.created) : []);
  let imagesRoot: string | null = null;
  void window.lmx.imagesDir().then((d) => (imagesRoot = d));
  let videoDraft: { id: string; folder: string } | null = null;
  let pcOn = false;
  const qwenPicked = (): boolean => hasQwen4() && /^qwen4/i.test(pickedModel()?.id ?? '');
  const isPcChat = (): boolean => qwenPicked() && !isVideoChat() && !!(current ? current.pc ?? pcOn : pcOn);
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
  const saveJobs = () => store.save('jobs', jobs);
  let loadedId: string | null = null;
  let loadedCtx = 0;
  let loading = false;
  let loadedVariant: string | null = null;
  let downloaded = new Set<string>();
  let mem: { ram_mb: number | null; vram_mb: number | null } = { ram_mb: null, vram_mb: null };
  let gpuOff: string | null = null;
  const hello = greeting();
  let loadedAll: { id: string; variant: string | null; context: number }[] = [];
  const isOn = (id: string, v?: string | null): boolean => loadedAll.some((x) => x.id === id && (!v || !x.variant || x.variant === v));
  let ownSig = '';
  const syncOwn = (): boolean => {
    const own = ownModels();
    const next = own.map((m) => m.id).join();
    if (next === ownSig) return false;
    ownSig = next;
    ctx.plan.models = [...ctx.plan.models.filter((m) => !m.own), ...own];
    return true;
  };
  syncOwn();
  const isHere = (id: string): boolean => downloaded.has(id) || variantsOf(id).some((v) => v.status === 'done');

  const pickedModel = () => {
    const own = ctx.plan.models.find((m) => m.id === ctx.modelId);
    const best = ctx.plan.models.find((m) => m.best);
    if (own && isHere(own.id)) {
      if (store.load<string | null>('had', null) !== own.id) store.save('had', own.id);
      return own;
    }
    if (best && isHere(best.id)) return best;
    const begun = (m: ModelRec | undefined): m is ModelRec => !!m && variantsOf(m.id).some((v) => !v.own && v.status !== 'missing' && v.status !== 'done');
    const gone = !!own && store.load<string | null>('had', null) === own.id;
    const offer = gone ? ctx.plan.models.find((m) => m.runs !== false && !m.own && m.id !== own!.id) : own;
    return ctx.plan.models.find((m) => m.runs !== false && isHere(m.id)) ?? (begun(own) ? own : ctx.plan.models.find(begun)) ?? offer ?? best ?? null;
  };
  const botHere = (): Bot | null => (current?.jobId ? jobs.find((b) => b.id === current!.jobId) ?? null : null);
  const canVideo = (m: ModelRec | null | undefined): boolean => !!m && /^qwen/i.test(m.id) && m.tools !== false;
  const videoModel = (): ModelRec | null => (canVideo(pickedModel()) ? pickedModel() : ctx.plan.models.find((m) => canVideo(m) && isHere(m.id)) ?? ctx.plan.models.find(canVideo) ?? null);
  const model = () => {
    const b = botHere();
    return (b && !isVideoChat() ? botModel(b) : null) ?? (isVideoChat() ? videoModel() ?? pickedModel() : pickedModel());
  };
  const short = (m: ModelRec | null) => m?.short ?? m?.name ?? 'the model';
  const haveModel = () => !!model() && isHere(model()!.id);
  const ctxSteps = () => CTX_STEPS.filter((s) => s <= (model()?.context_max_model ?? 32768));
  const ctxMax = () => model()?.context_max ?? 32768;
  const VIDEO_MIN_CTX = 32768;
  const contextLen = () => {
    const c = Math.min(botHere()?.context ?? store.load<number>('context', 32768), ctxMax());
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
    else parts.push(!v ? 'Narrator: none. Do not add a voice; tell the story with pictures, acting, music and sound, and put no text over the picture unless the user asks for it.' : `Narrator: the ${v.label} voice. Write a narration and put it in audio.voice = { voice: "${v.id}", lines: [[time, "line"], ...] }; show it with captions(ctx, W, H, t, audio.voice).`);
    return `Video settings the user picked in the app (follow them unless their message says otherwise): ${parts.join(' ')}`;
  };

  const variantOf = (id: string) => store.load<string | null>(`variant.${id}`, null) ?? ctx.plan.models.find((x) => x.id === id)?.plan?.pack ?? null;
  const isDeep = (id: string | undefined): boolean => /^deepseek/i.test(id ?? '');
  const deepTurbo = (): boolean => store.load<boolean>('deepTurbo', true);
  const turboOf = (id: string): boolean => !isDeep(id) || deepTurbo();
  const setDeepTurbo = (on: boolean): void => {
    if (answering() || on === deepTurbo()) return;
    store.save('deepTurbo', on);
    if (loadedId && isDeep(loadedId)) loadModel(loadedId);
    renderControls();
  };
  const sizeFor = (id: string): number => {
    const m = ctx.plan.models.find((x) => x.id === id);
    return Math.min(contextLen(), m?.context_max ?? 32768);
  };
  const loadModel = (id: string) => {
    void (async () => {
      const m = ctx.plan.models.find((x) => x.id === id);
      const others = loadedAll.filter((x) => x.id !== id);
      let keep = false;
      if (others.length && m) {
        const near = others.map((x) => ctx.plan.models.find((y) => y.id === x.id) ?? null);
        const alike = near.some((x) => short(x) === short(m));
        const say = await askRoom({ id, name: alike ? m.name : short(m), variant: variantOf(id), context: sizeFor(id) }, near.map((x) => (alike && x ? x.name : short(x))));
        if (say === 'stop') {
          renderControls();
          return;
        }
        keep = say === 'both';
      }
      loading = true;
      loadedVariant = variantOf(id);
      renderControls();
      renderNav();
      whenFree(() => send({ type: 'load', model: id, context: sizeFor(id), variant: variantOf(id) ?? undefined, turbo: turboOf(id), keep }));
    })();
  };
  const unloadModel = (id?: string) => whenFree(() => send(id ? { type: 'unload', model: id } : { type: 'unload' }));

  let draftSkills: string[] = [];
  const skillMenu = createSkills({
    picked: () => (current ? current.skills ?? [] : draftSkills),
    pick: (ids) => {
      if (current) {
        current.skills = ids;
        if (current.messages.length) persist();
      } else draftSkills = ids;
    },
    context: () => contextLen(),
    locked: () => !!active,
    toast: (t) => toast(t),
  });
  const ctlRow = h('div', { class: 'ctl-row' });
  const vidRow = h('div', { class: 'vid-row hidden' });
  const vidVoice = voiceControl({ cls: 'iv-size iv-sel', value: () => videoPick().voice, pick: (v) => setVideoPick('voice', v), disabled: () => !!active });
  const fitVideo = fitRow(vidRow, vidVoice.el);
  const headCtl = h('div', { class: 'head-ctl' });
  const ctxRing = h('button', { class: 'chip ctx-meter', type: 'button' });
  const projectBar = h('div', { class: 'project-bar hidden' });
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
  const makerOf = (id: string): string => variantsOf(id).find((v) => v.info?.maker)?.info?.maker ?? faceName(id);
  function modelList(close: () => void, loadNow: boolean): HTMLElement[] {
    const ready = ctx.plan.models.filter((m) => m.runs !== false && isHere(m.id) && (loadNow || !isVideoChat() || canVideo(m)));
    if (!ready.length) return [h('div', { class: 'ctl-empty' }, !loadNow && isVideoChat() ? 'No Qwen model downloaded yet' : 'No models downloaded yet')];
    return ready.flatMap((m) => {
      const vs = variantsOf(m.id).filter((v) => v.status === 'done');
      return (vs.length ? vs : [null]).map((v) => {
        const sel = m.id === model()?.id && (!v || variantOf(m.id) === v.variant);
        const isLoaded = isOn(m.id, v?.variant);
        return h('button', {
          class: `ctl-item pick ${(loadNow ? isLoaded : sel) ? 'on' : ''}`,
          type: 'button',
          disabled: loadNow && (loading || answering()),
          onclick: () => {
            close();
            if (v) store.save(`variant.${m.id}`, v.variant);
            const reload = !!v && isOn(m.id) && !isLoaded && !answering();
            selectModel(m.id);
            if (reload) loadModel(m.id);
            else if (loadNow && !loading && !answering()) loadModel(m.id);
          },
        }, makerMark(makerOf(m.id), 22), h('span', { class: 'ctl-item-text' }, h('span', { class: 'ctl-item-name' }, m.name, m.vision ? h('span', { class: 'name-eye', 'data-tip': 'Understands pictures', 'aria-label': 'Understands pictures' }, icon('eye', 14)) : null), h('span', { class: 'ctl-item-sub' }, [bitsOf(v?.variant) ? `${bitsOf(v?.variant)}-bit` : v?.label, m.moe === undefined ? null : m.moe ? 'MoE' : 'Dense', isLoaded ? 'Loaded' : null, inTurbo(m.id) && turboOf(m.id) ? 'Turbo' : null].filter(Boolean).join(' · '))));
      });
    });
  }

  function modelPicks(close: () => void, loadNow: boolean): HTMLElement[] {
    const rows = modelList(close, loadNow);
    const box = h('div', { class: 'ctl-list' }, ...rows);
    if (rows.length <= 5) return [box];
    const none = h('div', { class: 'ctl-empty hidden' }, 'No model found');
    const find = h('input', { class: 'ctl-find-input', type: 'text', placeholder: 'Search models', 'aria-label': 'Search models', spellcheck: 'false' }) as HTMLInputElement;
    const shown = () => rows.filter((r) => !r.classList.contains('hidden')) as HTMLButtonElement[];
    find.addEventListener('input', () => {
      const words = find.value.toLowerCase().split(/\s+/).filter(Boolean);
      for (const r of rows) r.classList.toggle('hidden', !words.every((w) => (r.textContent ?? '').toLowerCase().includes(w)));
      none.classList.toggle('hidden', shown().length > 0);
      box.scrollTop = 0;
    });
    const step = (e: KeyboardEvent) => {
      const list = shown();
      const at = list.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const next = at + (e.key === 'ArrowDown' ? 1 : -1);
        if (next < 0) find.focus();
        else list[Math.min(next, list.length - 1)]?.focus();
      } else if (e.key === 'Enter' && at < 0) {
        e.preventDefault();
        list[0]?.click();
      } else if (e.key === 'Escape') {
        e.stopPropagation();
        if (find.value) {
          find.value = '';
          find.dispatchEvent(new Event('input'));
          find.focus();
        } else close();
      }
    };
    const wrap = h('div', { class: 'ctl-picks', onkeydown: step }, h('label', { class: 'ctl-find' }, icon('search', 14), find), box, none);
    requestAnimationFrame(() => {
      const on = box.querySelector<HTMLElement>('.ctl-item.on');
      if (on) box.scrollTop = Math.max(0, on.offsetTop - box.offsetTop - 90);
      find.focus({ preventScroll: true });
    });
    return [wrap];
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
    const head = imageRun
      ? h('div', { class: 'ctl-empty' }, 'Making an image · stop it in the Image tab to switch models')
      : lm
        ? h('button', { class: 'ctl-item power', type: 'button', disabled: loading || answering(), title: answering() ? 'Stop the reply first' : 'Unload and free the memory', onclick: () => { closeTbMenu(); unloadModel(); } }, icon('power', 14), loadedAll.length > 1 ? `Offload all ${loadedAll.length} models` : `Offload ${withBits(short(lm), loadedVariant)}`)
        : imageMode
          ? h('button', { class: 'ctl-item power', type: 'button', onclick: () => { closeTbMenu(); send({ type: 'unload' }); } }, icon('power', 14), `Offload ${imageName()}`)
          : h('div', { class: 'ctl-empty' }, loading ? 'Loading…' : 'Pick a model to load it now');
    tbMenu.replaceChildren(
      head,
      ...(imageRun ? [] : modelPicks(closeTbMenu, true)),
      h('button', { class: 'ctl-item manage', type: 'button', onclick: () => { closeTbMenu(); openPage('models'); } }, icon('brain', 14), 'Models'),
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
    liveClean();
  };
  document.querySelector('.status-pill')?.classList.add('clickable');

  function openPicker() {
    const cur = model();
    const curOn = !!cur && isOn(cur.id);
    pickerMenu.replaceChildren(
      cur && haveModel()
        ? h('button', { class: 'ctl-item power', type: 'button', disabled: loading || answering(), onclick: () => { closePicker(); if (curOn) unloadModel(cur.id); else loadModel(cur.id); } }, icon('power', 14), curOn ? `Unload ${short(cur)}` : `Load ${short(cur)} now`)
        : h('span', null),
      ...modelPicks(closePicker, false),
      h('button', { class: 'ctl-item manage', type: 'button', onclick: () => { closePicker(); openPage('models'); } }, icon('brain', 14), 'Models'),
    );
    pickerMenu.classList.add('up');
    pickerMenu.classList.remove('hidden');
    document.addEventListener('mousedown', onDocPicker);
  }

  function selectModel(id: string) {
    const bot = botHere();
    if (bot) {
      bot.model = id;
      saveJobs();
      if (current) current.model = id;
      renderAll();
      return;
    }
    ctx.modelId = id;
    store.save('model', id);
    if (!/^qwen4/i.test(id)) {
      pcOn = false;
      if (current?.pc) current.pc = false;
    }
    if (current) {
      current.model = id;
      if (current.messages.length) persist();
    }
    if (loadedId && !isOn(id) && isHere(id) && !answering()) loadModel(id);
    renderAll();
  }

  function renderControls() {
    if (crew.later(renderControls)) return;
    const m = model();
    window.dispatchEvent(new CustomEvent('lmx:picked', { detail: qwenPicked() }));
    const have = haveModel();
    const on = !!m && isOn(m.id);
    const state = loading ? 'loading' : on ? 'on' : 'off';
    const modelChip = h('button', { class: `chip ctl-model ${on ? 'live' : ''}`, type: 'button', title: !have ? 'Not downloaded yet' : loading ? 'Loading…' : on ? 'Loaded · click to switch or unload' : 'Not loaded · loads on first message', onclick: () => (pickerMenu.classList.contains('hidden') ? openPicker() : closePicker()) },
      h('span', { class: `chip-dot ${state}` }), h('span', { class: 'chip-text' }, m ? withBits(short(m), on ? loadedVariant ?? variantOf(m.id) : variantOf(m.id)) : short(m)), icon('chevron', 13));
    const tooSmall = (s: number) => isVideoChat() && s < VIDEO_MIN_CTX;
    const ctxSel = select(
      ctxSteps().map((s) => ({ value: String(s), label: `${ctxLabel(s)} context`, disabled: s > ctxMax() || tooSmall(s), sub: s > ctxMax() ? `Does not fit in this ${PC}’s memory` : tooSmall(s) ? 'Too small for videos: the video guide and script need about 20K' : undefined })),
      String(contextLen()),
      (v) => {
        const n = Number(v);
        const bot = botHere();
        if (bot) {
          bot.context = n;
          if (current) current.ctx = n;
          saveJobs();
          renderMeter();
          return;
        }
        store.save('context', n);
        if (loadedId && loadedCtx !== n && !answering()) {
          loadModel(loadedId);
          toast(`Reloading with ${ctxLabel(n)} context…`);
        }
        renderMeter();
      },
      { cls: 'chip', title: 'How much of the conversation the model can see', up: true },
    );
    const thinks = botHere() ? !!botHere()!.thinking : effort !== 'off';
    const ws = folderOf() ?? '';
    const wsName = ws.split(/[\\/]/).filter(Boolean).pop() ?? ws;
    const canTools = m?.tools !== false;
    const tOn = chatTools() && canTools;
    const toolsPop = !canTools ? h('button', { class: 'ctl-icon', type: 'button', disabled: true, 'data-tip': `Tools: ${short(m)} can only chat for now` }, icon('wrench', 16)) : iconPop({
      icon: 'wrench', tip: tOn ? 'Tools: on' : 'Tools: off', on: tOn, off: !tOn, width: 310,
      sections: () => [{
        title: 'Tools in this chat',
        items: [
          { label: 'On', sub: 'The AI can work with files, run commands and use the web for agentic tasks.', checked: tOn, onClick: () => setChatTools(true) },
          { label: 'Off', sub: 'Runs faster, but the AI can only chat. It cannot do agentic tasks.', checked: !tOn, onClick: () => setChatTools(false) },
        ],
      }],
    });
    const folderPop = tOn
      ? iconPop({
          icon: 'folder', tip: ws ? `Folder: ${wsName}` : 'Choose a folder', on: !!ws, off: !ws, disabled: !!active, width: 300,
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
    const EFFORTS: [Effort, string, string][] = [['high', 'On', 'Thinks step by step first. Slower, smarter.'], ['off', 'Off', 'Answers right away.']];
    const thinkPop = m?.thinks === false ? h('button', { class: 'ctl-icon off', type: 'button', disabled: true, 'data-tip': `Thinking: ${short(m)} always answers right away` }, icon('brain', 16)) : iconPop({
      icon: 'brain', tip: thinks ? 'Thinking: on' : 'Thinking: off', on: thinks, off: !thinks,
      sections: () => [{ title: 'Thinking', items: EFFORTS.map(([v, label, sub]) => ({ label, sub, checked: !thinks === (v === 'off'), onClick: () => { const bot = botHere(); if (bot) { bot.thinking = v !== 'off'; saveJobs(); renderControls(); return; } effort = v; store.save('effort', v); store.save('thinking', v !== 'off'); renderControls(); } })) }],
    });
    const turboPop = isDeep(m?.id)
      ? iconPop({
          icon: 'bolt', tip: deepTurbo() ? 'DeepSeek Turbo: on' : 'DeepSeek Turbo: off', on: deepTurbo(), off: !deepTurbo(), disabled: !!active || loading,
          sections: () => [{
            title: 'DeepSeek Turbo',
            items: [
              { label: 'On', sub: 'Much faster, less accurate.', checked: deepTurbo(), onClick: () => setDeepTurbo(true) },
              { label: 'Off', sub: 'Much slower, more accurate.', checked: !deepTurbo(), onClick: () => setDeepTurbo(false) },
            ],
          }],
        })
      : null;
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
    const autoOn = chatAuto() && canTools;
    const autoPop = canTools && !current?.jobId
      ? iconPop({
          icon: 'repeat',
          tip: autoOn ? 'Autonomous project: on' : 'Autonomous project: off',
          on: autoOn,
          off: !autoOn,
          disabled: !!active,
          width: 330,
          sections: () => [{
            title: 'Autonomous project mode',
            items: [
              { label: 'On (Plan & execute stages)', sub: 'Plans ordered stages, saves durable progress to .localmaxxer/PROGRESS.md, and auto-compacts & continues across every stage right in this chat.', icon: 'repeat', checked: autoOn, onClick: () => setChatAuto(true) },
              { label: 'Off (Standard chat)', sub: 'Normal interactive chat. Long tool runs still auto-compact cleanly.', checked: !autoOn, onClick: () => setChatAuto(false) },
            ],
          }],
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
          micBtn,
          h('button', { class: 'btn btn-primary iv-go vid-go', type: 'button', 'aria-label': 'Make video', disabled: !!active, onclick: () => (vidRow.closest('.composer')?.querySelector('.send-btn') as HTMLButtonElement | null)?.click() }, icon('film', 14), h('span', { class: 'vid-tail' }, 'Make video')),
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
    if (!firstVid && micBtn.parentElement !== composerBox) sendBtn.before(micBtn);
    if (vid) fitVideo();
    const pcNow = isPcChat();
    const pcIc = pcMark(16);
    pcIc.classList.toggle('dim', !pcNow);
    const pcPop = iconPop({
          icon: pcIc, tip: !hasQwen4() ? 'PC Maxxer needs Qwen 4. Download it in Settings.' : !qwenPicked() ? 'PC Maxxer works with Qwen 4 only. Pick Qwen 4 first.' : pcNow ? 'PC Maxxer (Text): on' : 'PC Maxxer (Text): off', on: pcNow, disabled: !!active || !qwenPicked(), width: 320,
          sections: () => [{
            title: 'PC Maxxer (Text)',
            items: [
              { label: 'On', sub: 'Qwen 4 uses your computer: it reads the screen, clicks, types and opens apps while you watch. Esc stops it.', checked: pcNow, onClick: () => void setChatPc(true) },
              { label: 'Off', sub: 'A normal chat. Tools and files work as usual.', checked: !pcNow, onClick: () => void setChatPc(false) },
            ],
          }],
        });
    ctlRow.replaceChildren(
      ...(vid || pcNow ? [] : [toolsPop, ...(autoPop ? [autoPop] : []), ...(folderPop ? [folderPop] : [])]), thinkPop, ...(turboPop ? [turboPop] : []), ...(vid ? [] : [pcPop]), ...(vid || pcNow ? [] : [...(permPop ? [permPop] : [])]), ...(canSkill() ? [skillMenu.el] : []),
      h('span', { class: 'ctl-sep' }),
      h('div', { class: 'ctl-anchor' }, modelChip, pickerMenu), ctxSel,
      h('span', { class: 'ctl-spacer' }), ctxWrap,
    );
    if (canSkill()) skillMenu.sync();
    else skillMenu.close();
    drawSend();
    renderMeter();
    renderAttach();
    input.placeholder = isPcChat() ? (current?.messages.length ? 'Tell Qwen 4 what to do next' : 'Tell Qwen 4 what to do, like “open Notepad and write a shopping list”') : isVideoChat() ? (current?.messages.length ? 'Ask for changes to the video' : 'Describe your video') : botHere() ? `Message ${botHere()!.name}` : `Message ${m ? short(m).trim().split(/[\s_-]+/)[0] : 'the model'}`;
  }

  const canSkill = () => !isVideoChat() && !isPcChat() && !current?.jobId;
  const idleMins = () => store.load<number>('idleMins', 15);
  const sendIdle = () => send({ type: 'config', idle_unload_secs: idleMins() * 60 });
  let clearArmed = false;
  let clearTimer: number | undefined;
  let section = 'you';

  function clearAllChats() {
    if (answering()) return;
    dropFiles(chats.flatMap((c) => c.messages.flatMap((x) => x.files ?? [])));
    chats = [];
    current = null;
    store.remove('chats');
    toast('All chats deleted.');
    renderAll();
  }

  const me = createMe((p) => (view === 'models' && page === p ? goBack() : openPage(p)));
  const goBack = () => showView(sideMode === 'jobs' && !current?.jobId ? 'job' : sideMode === 'image' ? 'image' : 'chat');
  const renderNav = () => {
    me.mark(view === 'models' ? page : null);
  };

  const searchInput = h('input', { class: 'search-input', type: 'text', placeholder: 'Search chats', spellcheck: 'false' }) as HTMLInputElement;
  const searchRow = h('div', { class: 'side-search hidden' }, icon('search', 15), searchInput, iconBtn('close', 'Close search', () => closeSearch(), 'sm'));
  const chatList = h('div', { class: 'chat-list' });
  const sideNewLabel = h('span', { class: 'side-label' }, 'New chat');
  const sideNewBtn = h('button', { class: 'btn btn-primary side-new', 'data-tip': 'New chat', onclick: () => (sideMode === 'jobs' ? (showView('job'), maxx.newBot()) : sideMode === 'video' ? newVideo() : sideMode === 'image' ? newImage() : newChat()) }, icon('plus', 16), sideNewLabel);
  const sideTabs = h('div', { class: 'side-tabs four', role: 'tablist' });
  function renderSideTabs() {
    const label = sideMode === 'jobs' ? 'New bot' : sideMode === 'video' ? 'New video' : sideMode === 'image' ? 'New image' : 'New chat';
    sideNewLabel.textContent = label;
    sideNewBtn.dataset.tip = label;
    const KINDS: [SideMode, string, string, string][] = [['chats', 'chat', 'Chat', 'Talk, write code, use tools'], ['image', 'image', 'Image', 'Make pictures from words'], ['video', 'film', 'Video', 'Make videos from words']];
    if (sideMode !== 'jobs') lastKind = sideMode;
    const now = KINDS.find((k) => k[0] === lastKind) ?? KINDS[0];
    const on = sideMode !== 'jobs';
    const menu = h('div', { class: 'kind-menu hidden', role: 'menu' }, ...KINDS.map(([m, ic, name, sub]) => h('button', { class: `kind-item ${lastKind === m && on ? 'on' : ''}`, type: 'button', role: 'menuitem', onclick: () => { shut(); setSideMode(m); } }, icon(ic, 17), h('span', null, h('b', null, name), h('span', null, sub)))));
    const shut = () => {
      menu.classList.add('hidden');
      document.removeEventListener('mousedown', away, true);
      document.removeEventListener('keydown', esc, true);
    };
    const away = (e: Event) => {
      if (!sideTabs.contains(e.target as Node)) shut();
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') shut();
    };
    const drop = () => {
      if (!menu.classList.contains('hidden')) return shut();
      menu.classList.remove('hidden');
      document.addEventListener('mousedown', away, true);
      document.addEventListener('keydown', esc, true);
    };
    sideTabs.replaceChildren(
      h('div', { class: `side-tab split ${on ? 'on' : ''}` },
        h('button', { class: 'split-main', type: 'button', 'data-tip': now[2], onclick: () => (on ? drop() : setSideMode(now[0])) }, icon(now[1], 15), h('span', { class: 'side-label' }, now[2])),
        h('button', { class: 'split-drop', type: 'button', 'aria-label': 'Chat, Image or Video', 'aria-haspopup': 'menu', onclick: drop }, icon('chevron', 13))),
      h('button', { class: `side-tab bots ${on ? '' : 'on'}`, type: 'button', 'data-tip': 'Bot', onclick: () => setSideMode('jobs') }, icon('bot', 15), h('span', { class: 'side-label' }, 'Bot')),
      menu,
    );
  }
  function setChatTools(v: boolean) {
    if (current) {
      current.tools = v;
      if (!v) current.autoMode = false;
      if (current.messages.length) persist();
    } else {
      toolsOn = v;
      if (!v) autoModeOn = false;
    }
    toast(v ? 'Tools on: the AI can work with files, commands and the web.' : 'Tools off: faster replies, chat only.');
    renderControls();
    renderProjectBar();
  }
  function setChatAuto(v: boolean) {
    if (current) {
      current.autoMode = v;
      if (v) current.tools = true;
      else if (current.autonomous && (current.autonomous.phase === 'running' || current.autonomous.phase === 'planning')) {
        current.autonomous.phase = 'paused';
        current.autonomous.lastNote = 'Autonomous mode turned off.';
        current.autonomous.updatedAt = Date.now();
        void saveAutonomousToDisk(current);
      }
      if (current.messages.length) persist();
    } else {
      autoModeOn = v;
      if (v) toolsOn = true;
    }
    if (v && permMode === 'ask') {
      permMode = 'bypass';
      store.save('permMode', permMode);
    }
    toast(v
      ? 'Autonomous project mode on: plans stages, saves progress to .localmaxxer/PROGRESS.md, and auto-compacts through every stage.'
      : 'Autonomous project mode off.');
    renderControls();
    renderProjectBar();
  }

  const putBot = (b: Bot): Bot => {
    const now = Date.now();
    const live = jobs.find((x) => x.id === b.id);
    if (!live) {
      const fresh: Bot = { ...b, created: now, since: now };
      jobs.unshift(fresh);
      saveJobs();
      if (!fresh.folder) {
        void window.lmx.botFolder(fresh.id, fresh.name).then((p) => {
          if (!p || fresh.folder) return;
          fresh.folder = p;
          saveJobs();
        });
      }
      return fresh;
    }
    const again = JSON.stringify([live.schedule, live.enabled]) !== JSON.stringify([b.schedule, b.enabled]);
    Object.assign(live, { name: b.name, label: b.label, look: b.look, prompt: b.prompt, skill: b.skill, skillName: b.skillName, schedule: b.schedule, enabled: b.enabled, model: b.model, context: b.context, thinking: b.thinking, folder: b.folder, alert: b.alert }, again ? { since: now, count: 0 } : {});
    for (const c of chats) if (c.jobId === live.id) c.title = live.name;
    saveJobs();
    return live;
  };
  const putCycle = (c: Cycle): Cycle => {
    const now = Date.now();
    const live = cycles.find((x) => x.id === c.id);
    const out: Cycle = live ?? { ...c, created: now, since: now };
    if (live) {
      const again = JSON.stringify([live.schedule, live.enabled]) !== JSON.stringify([c.schedule, c.enabled]);
      Object.assign(live, { name: c.name, steps: c.steps, schedule: c.schedule, enabled: c.enabled }, again ? { since: now, count: 0 } : {});
    } else cycles.unshift(out);
    store.save('cycles', cycles);
    return out;
  };
  let lastKind: SideMode = 'chats';
  let introSeen = false;
  let turning = false;
  const held = (again: () => void): boolean => view === 'job' && maxx.holds(again);
  function setSideMode(m: SideMode) {
    if (turning || held(() => setSideMode(m))) return;
    if (m === 'jobs' && sideMode !== 'jobs') {
      turning = true;
      overButtons(true);
      void playBotIntro(() => {
        turning = false;
        introSeen = true;
        moveTo('jobs');
      }, !introSeen).finally(() => overButtons(false));
      return;
    }
    moveTo(m);
  }
  function moveTo(m: SideMode) {
    if (appEl.classList.contains('rail')) appEl.classList.add('rail-open');
    const changed = sideMode !== m;
    sideMode = m;
    store.save('sideMode', m);
    if (m === 'jobs') {
      if (current && !current.jobId) current = null;
      maxx.home();
      showView('job');
      return;
    }
    if (m === 'image') {
      showView('image');
      return;
    }
    if (m === 'video' && videoEngine === 'h3') {
      if (current) current = null;
      showView('clip');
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
        iconBtn('search', `Search (${KEY}K)`, () => openSearch()),
        lockBtn,
        iconBtn('sidebar', `Hide sidebar (${KEY}B)`, () => setCollapsed(true)),
      ),
    ),
    sideTabs,
    searchRow,
    chatList,
    me.el,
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
      { group: 'Actions', title: 'Bots', icon: 'bot', run: () => setSideMode('jobs') },
      { group: 'Actions', title: 'New video', icon: 'film', run: () => { setSideMode('video'); newVideo(); } },
      { group: 'Actions', title: 'Settings', icon: 'gear', run: () => openPage('app') },
      { group: 'Actions', title: 'Models', icon: 'brain', run: () => openPage('models') },
      { group: 'Actions', title: 'Open the side panel', icon: 'sidebar', run: () => { if (current?.messages.length) panel.show(); else toast('Open a chat first. The side panel shows what the AI did in it.'); } },
    ];
    out.push(...actions.filter((a) => !ql || a.title.toLowerCase().includes(ql)));
    const found = !ql
      ? chats.filter((c) => !c.jobId).slice(0, 8).map((c) => ({ c, sub: groupLabel(c.updated) }))
      : [...chats].sort((a, b) => Number(!!a.jobId) - Number(!!b.jobId))
          .map((c) => {
            if (!c.jobId && c.title.toLowerCase().includes(ql)) return { c, sub: groupLabel(c.updated) };
            const m = c.messages.find((x) => x.text.toLowerCase().includes(ql));
            return m ? { c, sub: snippet(m.text, q) } : null;
          })
          .filter((x): x is { c: Chat; sub: string } => !!x)
          .slice(0, 200);
    out.push(...found.map(({ c, sub }) => ({ group: c.jobId ? 'Bot chats' : c.video ? 'Videos' : 'Chats', title: c.title, sub, icon: c.jobId ? 'bot' : c.video ? 'film' : 'chat', run: () => { if (c.jobId) sideMode = 'jobs'; else setSideMode(c.video ? 'video' : 'chats'); openChat(c); } })));
    const hit = (...t: (string | undefined)[]) => t.some((x) => x?.toLowerCase().includes(ql));
    out.push(...jobs.filter((j) => !ql || hit(j.name, j.label, j.prompt, j.skillName)).slice(0, ql ? 200 : 8).map((j) => ({ group: 'Bots', title: j.name, sub: ql && !hit(j.name, j.label) ? snippet(j.prompt, q) || j.skillName : j.label || describe(j.schedule), icon: 'bot', run: () => { sideMode = 'jobs'; openBot(j); } })));
    out.push(...cycles.filter((c) => !ql || hit(c.name, ...c.steps.flatMap((s) => [s.pass, jobs.find((j) => j.id === s.bot)?.name]))).slice(0, ql ? 200 : 4).map((c) => ({ group: 'Cycles', title: c.name, sub: `${c.steps.length} ${c.steps.length === 1 ? 'bot' : 'bots'}`, icon: 'repeat', run: () => { setSideMode('jobs'); maxx.openCycle(c.id); } })));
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
    maxx.list(chatList, view === 'chat' ? current?.jobId ?? null : null);
  }

  function pinBtn(on: boolean, flip: () => void): HTMLElement {
    const label = on ? 'Unpin' : 'Pin on top';
    return h('button', { class: `chat-del chat-pin ${on ? 'on' : ''}`, type: 'button', title: label, 'aria-label': label, 'aria-pressed': String(on), onclick: flip }, icon('pin', 14));
  }

  function pinChat(c: Chat) {
    c.pinned = c.pinned ? undefined : Date.now();
    persist();
    renderChatList();
  }

  function listGroups<T>(list: T[], pin: (x: T) => number, when: (x: T) => number, row: (x: T) => HTMLElement) {
    const top = list.filter((x) => pin(x) > 0).sort((a, b) => pin(b) - pin(a));
    let last = '';
    const first = list.find((x) => !(pin(x) > 0)) ?? top[0];
    if (top.length) {
      last = groupLabel(when(first));
      chatList.append(h('div', { class: 'chat-group' }, last), ...top.map(row));
    }
    for (const x of list) {
      if (pin(x) > 0) continue;
      const g = groupLabel(when(x));
      if (g !== last) {
        chatList.append(h('div', { class: 'chat-group' }, g));
        last = g;
      }
      chatList.append(row(x));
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
    if (clipRun) {
      chatList.append(h('div', { class: `chat-item vid-item ${view === 'clip' && !clipCurrent ? 'on' : ''}` },
        h('button', { class: 'chat-open vid-open', title: clipRun.prompt, onclick: () => newClip() },
          h('span', { class: 'vid-mini' }, h('span', { class: 'spinner-xs' })),
          h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, clipRun.prompt), h('span', { class: 'job-sub' }, 'Making…')))));
    }
    if (!list.length && !clips.length && !clipRun) {
      chatList.append(emptyCard('video', 'No videos yet', `Describe one and it is saved as an MP4 on your ${PC}.`));
    }
    const isClip = (x: Chat | ClipItem): x is ClipItem => 'prompt' in x;
    const both: (Chat | ClipItem)[] = [...list, ...clips].sort((a, b) => (isClip(b) ? b.created : b.updated) - (isClip(a) ? a.created : a.updated));
    listGroups(both, (x) => x.pinned ?? 0, (x) => (isClip(x) ? x.created : x.updated), (x) => {
      if (isClip(x)) return clipRow(x);
      const c = x;
      const mine = videos.filter((v) => v.chatId === c.id);
      const latest = mine[0];
      const confirming = pendingDelete === c.id;
      const live = !!crew.find((s) => s.active?.chat === c);
      const sub = live ? 'Working…' : latest ? `${mine.length > 1 ? `${mine.length} videos · ` : ''}${latest.duration.toFixed(1)} s · ${latest.width}×${latest.height}` : 'No video yet';
      return h('div', { class: `chat-item vid-item ${c === current && view === 'chat' ? 'on' : ''}` },
        h('button', { class: 'chat-open vid-open', title: c.title, onclick: () => openChat(c) },
          videoThumb(latest, `vid-mini ${latest && latest.height > latest.width ? 'tall' : ''}`),
          h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, c.title), h('span', { class: 'job-sub' }, live ? h('span', { class: 'spinner-xs' }) : null, sub)),
        ),
        pinBtn(!!c.pinned, () => pinChat(c)),
        h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete the video and its files' : 'Delete video', onclick: () => askDelete(c) }, confirming ? 'Delete' : icon('trash', 14)),
      );
    });
    chatList.append(h('button', { class: 'vid-folder', type: 'button', title: videosRoot ?? 'Videos folder', onclick: () => void window.lmx.openMediaDir('videos') }, icon('folder', 13), 'Open the Videos folder'));
  }

  const setVideoEngine = (e: VideoEngine) => {
    videoEngine = e;
    store.save('videoEngine', e);
    newVideo();
  };

  function openClip(it: ClipItem) {
    clipCurrent = it;
    appEl.classList.remove('rail-open');
    if (view !== 'clip') showView('clip');
    else clipView.render();
    renderChatList();
  }

  function newClip() {
    clipCurrent = null;
    if (view !== 'clip') showView('clip');
    clipView.render();
    clipView.focus();
    renderChatList();
  }

  function askDeleteClip(it: ClipItem) {
    if (pendingDelete === it.id) {
      pendingDelete = null;
      clips = clips.filter((x) => x.id !== it.id);
      store.save('clips', clips);
      if (clipCurrent?.id === it.id) clipCurrent = null;
      if (panel.video?.path === it.path) panel.clearVideo();
      void window.lmx.deleteVideo({ files: [it.path, ...(it.thumb ? [it.thumb] : [])] });
      renderClips();
      return;
    }
    pendingDelete = it.id;
    window.clearTimeout(pendingTimer);
    pendingTimer = window.setTimeout(() => {
      pendingDelete = null;
      renderChatList();
    }, 3000);
    renderChatList();
  }

  function renderClips() {
    renderSideTabs();
    if (sideMode === 'video') renderChatList();
    if (view === 'clip') clipView.render();
    panel.renderIf('media');
  }

  async function makeClip(prompt: string, width: number, height: number, seconds: number, sound: boolean) {
    if (clipRun || imageRun) return;
    if (answering() || loading) {
      toast('The chat is busy right now. Make the video when it is done.');
      return;
    }
    if (!clipReady()) {
      toast('Download the video model first.');
      return;
    }
    const dir = videosRoot ?? (videosRoot = await window.lmx.videosDir());
    if (!dir) {
      toast('Could not open the Videos folder.');
      return;
    }
    const id = newId('v');
    const slug = prompt.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'video';
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const sep = dir.includes('\\') ? '\\' : '/';
    clipView.setError(null);
    clipCurrent = null;
    clipRun = { id, prompt, width, height, seconds, stage: 'text', progress: 0, started: Date.now() };
    send({ type: 'video', id, prompt, width, height, seconds, seed: Math.floor(Math.random() * 2147483647), variant: chosenClip(), sound, out: `${dir}${sep}${slug}-${stamp}.mp4` });
    loadedId = null;
    void window.lmx.keepAwake(true);
    renderClips();
    renderControls();
  }

  function clipRow(it: ClipItem): HTMLElement {
    const confirming = pendingDelete === it.id;
    return h('div', { class: `chat-item vid-item ${clipCurrent?.id === it.id && view === 'clip' ? 'on' : ''}` },
      h('button', { class: 'chat-open vid-open', title: it.prompt, onclick: () => openClip(it) },
        videoThumb(it as unknown as VideoItem, `vid-mini ${it.height > it.width ? 'tall' : ''}`),
        h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, it.prompt), h('span', { class: 'job-sub' }, `${it.duration.toFixed(1)} s · ${it.width}×${it.height}`)),
      ),
      pinBtn(!!it.pinned, () => {
        it.pinned = it.pinned ? undefined : Date.now();
        store.save('clips', clips);
        renderChatList();
      }),
      h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete the video' : 'Delete video', onclick: () => askDeleteClip(it) }, confirming ? 'Delete' : icon('trash', 14)),
    );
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
      chatList.append(emptyCard('image', 'No images yet', `Describe one and it is made on your ${PC}.`));
    }
    const pins = store.load<Record<string, number>>('pinnedImages', {});
    listGroups([...threads.entries()], ([tid]) => pins[tid] ?? 0, ([, list]) => list[0].created, ([tid, list]) => {
      const latest = list[0];
      const first = list[list.length - 1];
      const confirming = pendingDelete === tid;
      const making = imageRun?.thread === tid;
      const title = first.ask ?? first.prompt;
      return h('div', { class: `chat-item vid-item ${imageThread === tid && view === 'image' ? 'on' : ''}` },
        h('button', { class: 'chat-open vid-open', title, onclick: () => openImage(latest) },
          imageThumb(latest),
          h('span', { class: 'job-text' }, h('span', { class: 'job-name' }, title), h('span', { class: 'job-sub' }, making ? h('span', { class: 'spinner-xs' }) : null, making ? 'Making…' : list.length > 1 ? `${list.length} pictures` : `${latest.width}×${latest.height}`)),
        ),
        pinBtn(!!pins[tid], () => {
          if (pins[tid]) delete pins[tid];
          else pins[tid] = Date.now();
          store.save('pinnedImages', Object.fromEntries(Object.entries(pins).filter(([k]) => threads.has(k))));
          renderChatList();
        }),
        h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete these pictures' : 'Delete', onclick: () => askDeleteImage(tid) }, confirming ? 'Delete' : icon('trash', 14)),
      );
    });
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
    if (answering() || loading) {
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
    send({ type: 'image', id, prompt, width, height, seed, model: imageHome(chosenImage()), variant: chosenImage(), few: imageKind(chosenImage())?.few !== false, out: `${dir}${sep}${slug}-${stamp}.png`, ...(o.editOf ? { edit_of: o.editOf.path, init_step: 5 } : {}) });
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
      chatList.append(emptyCard('chat', 'No chats yet'));
      return;
    }
    if (!list.length) {
      chatList.append(emptyCard('search', `No chats match “${query.trim()}”`));
      return;
    }
    listGroups(list, (c) => c.pinned ?? 0, (c) => c.updated, (c) => {
      const confirming = pendingDelete === c.id;
      return h('div', { class: `chat-item ${c === current && view === 'chat' ? 'on' : ''}` },
        h('button', { class: 'chat-open', title: c.title, onclick: () => openChat(c) }, c.title),
        pinBtn(!!c.pinned, () => pinChat(c)),
        h('button', { class: `chat-del ${confirming ? 'confirm' : ''}`, title: confirming ? 'Click again to delete' : 'Delete chat', onclick: () => askDelete(c) }, confirming ? 'Delete' : icon('trash', 14)),
      );
    });
  }

  function askDelete(c: Chat) {
    if (crew.find((s) => (s.active?.chat ?? s.botRun?.chat) === c)) return;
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

  const expandBtn = iconBtn('sidebar', `Show sidebar (${KEY}B)`, () => setCollapsed(false), 'hidden');
  const expandHero = iconBtn('sidebar', `Show sidebar (${KEY}B)`, () => setCollapsed(false), 'hidden float');
  const sidebarPeek = iconBtn('sidebar', `Show sidebar (${KEY}B)`, () => setCollapsed(false), 'hidden float sidebar-peek');
  const chatTitle = h('div', { class: 'chat-title' });
  const hudTtft = h('span', { class: 'hud-val' }, '—');
  const hudRate = h('span', { class: 'hud-val' }, '—');
  const warmFill = h('span', { class: 'hud-warm-fill' });
  const warmPct = h('span', { class: 'hud-warm-pct' }, '0%');
  const hudWarm = h('div', { class: 'hud-item hud-warm hidden', 'data-tip': 'Replies speed up once this finishes' },
    h('span', { class: 'hud-label' }, 'Warming up'),
    h('span', { class: 'hud-val hud-warm-val' }, h('span', { class: 'hud-warm-bar' }, warmFill), warmPct),
  );
  const head = h('header', { class: 'chat-head' },
    h('div', { class: 'head-left' }, expandBtn, chatTitle),
    h('div', { class: 'head-right' }, h('div', { class: 'hud' }, hudWarm, hudItem('First token', hudTtft), hudItem('Speed', hudRate)), tasksBtn),
  );
  let warmStale: number | undefined;
  let warming = false;
  const syncHead = () => {
    const empty = !current?.messages.length;
    hudWarm.classList.toggle('hidden', !warming || empty);
    head.classList.toggle('hidden', empty);
    head.classList.toggle('bare', empty);
  };
  const warmHide = () => {
    window.clearTimeout(warmStale);
    warming = false;
    syncHead();
  };
  const warmFinish = () => {
    if (!warming) return;
    window.clearTimeout(warmStale);
    hudWarm.classList.remove('sweep');
    warmFill.style.width = '100%';
    warmPct.textContent = '100%';
    warmStale = window.setTimeout(warmHide, 900);
  };
  on((m) => {
    if (m.type === 'load_start' || (m.type === 'model_state' && !m.loaded) || (m.type === 'engine_status' && !m.running)) warmHide();
    if (m.type !== 'warm_progress') return;
    if (m.finished) return warmFinish();
    const total = Number(m.total) || 0;
    const pct = total > 0 ? Math.min(100, Math.floor((100 * (Number(m.done) || 0)) / total)) : 0;
    warming = true;
    syncHead();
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
  const mics: (() => void)[] = [];
  const micBtn = dictation(() => (text) => insertText(input, text));
  let pending: FileRef[] = [];
  let attaching = 0;
  const attachStrip = h('div', { class: 'attach-strip' });
  const attachPrev = h('button', { class: 'attach-go prev', type: 'button', 'aria-label': 'Earlier files', onclick: () => slideAttach(-1) }, icon('chevron', 16));
  const attachNext = h('button', { class: 'attach-go next', type: 'button', 'aria-label': 'More files', onclick: () => slideAttach(1) }, icon('chevron', 16));
  const attachRow = h('div', { class: 'attach-row hidden' }, attachStrip, attachPrev, attachNext);
  const edgeAttach = () => {
    const rest = attachStrip.scrollWidth - attachStrip.clientWidth - attachStrip.scrollLeft;
    attachRow.classList.toggle('more-prev', attachStrip.scrollLeft > 2);
    attachRow.classList.toggle('more-next', rest > 2);
  };
  const slideAttach = (dir: 1 | -1) => {
    const view = attachStrip.getBoundingClientRect();
    const cards = [...attachStrip.children].map((c) => c.getBoundingClientRect());
    const room = 48;
    const next = dir > 0 ? cards.find((c) => c.right > view.right - room + 8) : cards.reverse().find((c) => c.left < view.left + room - 8);
    if (next) attachStrip.scrollBy({ left: dir > 0 ? next.left - view.left - room : next.right - view.right + room, behavior: 'smooth' });
  };
  attachStrip.addEventListener('scroll', edgeAttach, { passive: true });
  attachStrip.addEventListener('wheel', (e) => {
    if (attachStrip.scrollWidth <= attachStrip.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
    e.preventDefault();
    attachStrip.scrollLeft += e.deltaY;
  }, { passive: false });
  new ResizeObserver(edgeAttach).observe(attachStrip);
  const sees = () => !!model()?.vision;
  const attachBtn = h('button', { class: 'attach-btn', type: 'button', onclick: () => void addFiles(window.lmx.pickFiles()) }, icon('plus', 18));
  const renderAttach = () => {
    attachBtn.dataset.tip = sees() ? 'Add files or images' : 'Add files';
    attachRow.classList.toggle('hidden', !pending.length && !attaching);
    attachStrip.replaceChildren(
      ...pending.map((r) => fileChip(r, {
        note: r.kind === 'image' && !sees() ? `${short(model())} cannot see images` : undefined,
        sub: r.thumb ? 'Not seen' : 'Model cannot see images',
        onRemove: () => {
          pending = pending.filter((x) => x !== r);
          dropFiles([r]);
          renderAttach();
        },
      })),
      ...(attaching ? [h('div', { class: 'fchip busy' }, h('span', { class: 'spinner-sm' }), h('span', { class: 'fchip-text' }, h('span', { class: 'fchip-name' }, 'Reading…')))] : []),
    );
    edgeAttach();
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
      attachStrip.scrollTo({ left: attachStrip.scrollWidth, behavior: 'smooth' });
      input.focus();
    }
  }
  async function addFiles(p: Promise<import('./api.js').Attachment[]>) {
    const list = await p;
    if (list.length) await addRefs(ingest(list));
  }
  const voiceVariant = () => store.load<string>('voice', 'off');
  const renderMic = () => mics.forEach((draw) => draw());
  function insertText(box: HTMLTextAreaElement, text: string) {
    const s = box.selectionStart ?? box.value.length;
    const e = box.selectionEnd ?? s;
    const before = box.value.slice(0, s);
    const sep = before && !/\s$/.test(before) ? ' ' : '';
    box.value = `${before}${sep}${text}${box.value.slice(e)}`;
    const pos = before.length + sep.length + text.length;
    box.setSelectionRange(pos, pos);
    box.focus();
  }
  function fetchVoice(st: ReturnType<typeof variantsOf>[number] | undefined, v: string) {
    const at = st && st.total > 0 ? ` ${fmt((100 * st.done) / st.total)}%` : '';
    if (!st || ['missing', 'paused', 'error'].includes(st.status)) void window.lmx.download('start', 'whisper', v);
    toast(st?.status === 'error' ? `The voice model download stopped: ${st.error ?? 'unknown reason'}. Trying again.` : !st || st.status === 'missing' ? 'Downloading the voice model. Voice typing works when it is done.' : st.status === 'paused' ? 'Resuming the voice model download.' : `The voice model is still downloading.${at}`);
  }
  function dictation(begin: () => (text: string) => void): HTMLButtonElement {
    const btn = h('button', { class: 'mic-btn', type: 'button', 'data-tip': 'Talk instead of typing', 'aria-label': 'Voice typing' }, icon('mic', 18)) as HTMLButtonElement;
    let rec: Recorder | null = null;
    let timer: number | undefined;
    let transcribing = false;
    let put: (text: string) => void = () => {};
    const draw = () => {
      const turned = btn.classList.contains('rec') !== !!rec;
      btn.classList.toggle('rec', !!rec);
      btn.classList.toggle('busy', transcribing);
      if (rec) {
        const s = Math.floor((Date.now() - rec.started) / 1000);
        const lvl = Math.min(1, rec.level() * 9);
        btn.replaceChildren(h('span', { class: 'mic-dot', style: { transform: `scale(${(1 + lvl * 0.9).toFixed(2)})` } }), h('span', { class: 'mic-time' }, `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`));
        btn.dataset.tip = 'Stop and turn speech into text (Esc cancels)';
      } else if (transcribing) {
        btn.replaceChildren(h('span', { class: 'spinner-sm' }));
        btn.dataset.tip = 'Turning speech into text…';
      } else {
        btn.replaceChildren(icon('mic', 18));
        btn.dataset.tip = voiceVariant() === 'off' ? 'Voice typing: pick a voice model in Settings' : 'Talk instead of typing';
      }
      if (turned) fitVideo();
    };
    const toggle = async () => {
      if (transcribing) return;
      if (rec) {
        const r = rec;
        rec = null;
        window.clearInterval(timer);
        transcribing = true;
        draw();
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
          put(text);
        } catch (err) {
          toast(`Voice typing failed: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          transcribing = false;
          draw();
        }
        return;
      }
      const v = voiceVariant();
      if (v === 'off') {
        toast('Pick a voice model in Settings → Voice to talk instead of typing.');
        openSettingsAt('voice');
        return;
      }
      const st = variantsOf('whisper').find((x) => x.variant === v);
      if (st?.status !== 'done') {
        fetchVoice(st, v);
        openSettingsAt('voice');
        return;
      }
      try {
        const r = new Recorder();
        await r.start(store.load<string>('micId', 'default'));
        put = begin();
        rec = r;
        timer = window.setInterval(() => {
          if (rec && (Date.now() - rec.started > 120_000 || !btn.offsetParent)) void toggle();
          else draw();
        }, 150);
        draw();
      } catch (err) {
        const name = err instanceof DOMException ? err.name : '';
        toast(name === 'NotFoundError' ? `No microphone was found on this ${PC}. Plug one in to use voice typing.` : name === 'NotAllowedError' ? window.lmx.platform === 'win32' ? 'The microphone is blocked. Allow desktop apps to use it in Windows Settings → Privacy → Microphone.' : window.lmx.platform === 'darwin' ? 'The microphone is blocked. Allow LocalMaxxer in System Settings → Privacy & Security → Microphone.' : 'The microphone is blocked. Allow it in your sound settings.' : 'LocalMaxxer could not start the microphone.');
      }
    };
    btn.addEventListener('mousedown', (e) => e.preventDefault());
    btn.addEventListener('click', () => void toggle());
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && rec) {
        rec.cancel();
        rec = null;
        window.clearInterval(timer);
        draw();
      }
    });
    mics.push(draw);
    return btn;
  }
  const composerBox = h('div', { class: 'composer-box' }, attachBtn, input, micBtn, sendBtn);
  const composer = h('div', { class: 'composer' }, projectBar, compactBar, attachRow, vidRow, composerBox, ctlRow);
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
  const greetEl = h('h1', { class: 'greet' }, withName(hello));
  onName(() => { if (!current && !isVideoChat()) greetEl.textContent = withName(hello); });
  const heroMark = h('div', { class: 'hero-mark' }, logo(48));
  const heroInner = h('div', { class: 'start-inner' }, heroMark, greetEl, heroSub);
  const hero = h('div', { class: 'start' }, expandHero, heroInner);
  const banner = h('div', { class: 'banner hidden' });
  const botHead = h('header', { class: 'bot-head hidden' });
  const chatView = h('main', { class: 'chat' }, head, botHead, banner, transcript, hero);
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
    chatBusy: () => answering(),
    choose: () => {
      openPage('models');
      toTab('all', 'image');
    },
    mic: (box) => dictation(() => (text) => insertText(box, text)),
  });
  const clipView = createClipView({
    current: () => clipCurrent,
    running: () => clipRun,
    mediaUrl: (p) => mediaUrl(p),
    generate: (prompt, w, hh, secs, snd) => void makeClip(prompt, w, hh, secs, snd),
    stop: () => {
      if (clipRun) send({ type: 'video_stop', id: clipRun.id });
    },
    showItem: (p) => void window.lmx.showItem(p),
    open: (p) => void mediaUrl(p).then((url) => {
      const it = clips.find((x) => x.path === p);
      if (url && it) panel.playVideo({ ...(it as unknown as VideoItem), url, codec: it.codec === 'vp9' ? 'VP9' : 'H.264' });
    }),
    chatBusy: () => answering(),
    choose: () => {
      openPage('models');
      toTab('all', 'video');
    },
    setEngine: (e) => setVideoEngine(e),
  });
  for (const v of [imageView.el, clipView.el]) {
    const reopen = iconBtn('sidebar', `Show sidebar (${KEY}B)`, () => setCollapsed(false), 'float hidden');
    reopenBtns.push(reopen);
    v.prepend(reopen, h('button', { class: 'icon-btn float-r', type: 'button', title: 'Show or hide the side panel', 'aria-label': 'Show or hide the side panel', onclick: () => panel.toggle(panel.open ? undefined : 'media') }, h('span', { class: 'mirror-x' }, icon('sidebar', 16))));
  }
  const toastEl = h('div', { class: 'toast' });
  const appEl = h('div', { class: 'app' }, sidebar, chatView, modelsView, jobView, imageView.el, clipView.el, sidebarPeek, toastEl);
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
    if (crew.later(renderTranscript)) return;
    const empty = isEmptyChat();
    chatView.classList.toggle('empty-mode', empty);
    syncHead();
    expandHero.classList.toggle('hidden', !collapsed);
    panel.suspend(view === 'chat' ? empty : view !== 'image' && view !== 'clip');
    transcript.classList.toggle('hidden', empty);
    hero.classList.toggle('hidden', !empty);
    syncPeek();
    drawBotHead();
    if (empty && current?.jobId) {
      const b = jobs.find((x) => x.id === current!.jobId);
      heroMark.replaceChildren(b ? botAvatar(b.look, maxx.mood(b.id), 76) : logo(48));
      greetEl.textContent = b ? `Hi, I am ${b.name}` : withName(hello);
      heroSub.replaceChildren(h('p', { class: 'sub' }, b && ruler(b, cycles) ? `I work in the cycle “${ruler(b, cycles)!.name}”. Take me out of it to run me alone.` : b?.prompt.trim() || b?.skill ? 'Press Run or ask me something.' : 'I need a job first.'));
      if (composer.parentElement !== chatView) chatView.append(composer);
      return;
    }
    if (heroMark.firstElementChild?.classList.contains('bf')) heroMark.replaceChildren(logo(48));
    if (empty) {
      const m = model();
      const vid = isVideoChat();
      const here = !!m && (haveModel() || variantsOf(m.id).some((v) => v.status === 'done'));
      const ready = !m || here || store.load<string | null>('offerOff', null) === m.id;
      greetEl.textContent = vid ? 'What video should we make?' : withName(hello);
      chatView.classList.toggle('video-mode', vid);
      heroSub.replaceChildren(
        vid && ready
          ? h('div', { class: 'vid-start' }, h('p', { class: 'sub' }, m && here ? `${short(m)} running privately on your ${PC}` : 'Pick a model to start'), engineSeg('qwen', setVideoEngine))
          : ready
          ? h('p', { class: 'sub' }, m && here ? `${short(m)} running privately on your ${PC}` : 'Pick a model to start')
          : h('div', { class: 'card dl-card' },
              iconBtn('close', 'Close', () => { store.save('offerOff', m.id); renderAll(); }, 'sm dl-close'),
              h('div', { class: 'dl-title' }, `Download ${m.name} to ${isVideoChat() ? 'make videos' : 'start chatting'}`),
              h('div', { class: 'dl-sub' }, `It is saved on this ${PC} and checked for integrity before it is used.`),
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
      if (!m.auto) msgs.append(messageEl(m, i));
    });
    if (current!.summary && current!.summaryUpTo === current!.messages.length) msgs.append(summaryDivider(current!.summary));
    if (active && active.kind === 'chat' && active.chat === current) {
      const b = msgs.querySelector(`[data-i="${current!.messages.indexOf(active.msg)}"]`)?.querySelector<HTMLElement>('.msg-body > .agent-steps, .msg-body > .md');
      if (b) {
        active.body = b;
        b.classList.add('streaming');
        if (active.msg.agent) renderSteps(b, active.msg, true);
        scheduleRender();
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
  const planned = new WeakMap<Msg, number>();
  const HOLD = 900;
  const FOLD = 380;
  const stepSig = (s: Step) => JSON.stringify(s, (_k, v) => (typeof v === 'string' && v.length > 160 ? `${v.length}:${v.slice(0, 60)}:${v.slice(-60)}` : v));
  function handoffCard(parsed: ReturnType<typeof formatAutonomousDisplayText>): HTMLElement | null {
    if (parsed.handoffPending) {
      return h('div', { class: 'handoff-pill live' }, h('span', { class: 'spinner-xs' }), h('span', null, 'Saving stage handoff to PROGRESS.md…'));
    }
    if (parsed.planPending) {
      return h('div', { class: 'handoff-pill live' }, h('span', { class: 'spinner-xs' }), h('span', null, 'Saving project plan to PROGRESS.md…'));
    }
    if (parsed.handoff) {
      const ho = parsed.handoff;
      const badge = ho.status === 'done' ? 'Stage complete · handoff saved' : ho.status === 'blocked' ? 'Stage blocked · handoff saved' : 'Stage checkpoint saved';
      const rows: HTMLElement[] = [];
      if (ho.summary) rows.push(h('div', { class: 'ho-row' }, h('b', null, 'Summary: '), ho.summary));
      if (ho.verified) rows.push(h('div', { class: 'ho-row' }, h('b', null, 'Verified: '), ho.verified));
      if (ho.artifacts.length) rows.push(h('div', { class: 'ho-row' }, h('b', null, 'Artifacts: '), ho.artifacts.join(', ')));
      if (ho.facts.length) rows.push(h('div', { class: 'ho-row' }, h('b', null, 'Carried facts:'), h('ul', { class: 'ho-list' }, ...ho.facts.map((f) => h('li', null, f)))));
      if (ho.decisions.length) rows.push(h('div', { class: 'ho-row' }, h('b', null, 'Decisions:'), h('ul', { class: 'ho-list' }, ...ho.decisions.map((d) => h('li', null, d)))));
      if (ho.deadEnds.length) rows.push(h('div', { class: 'ho-row' }, h('b', null, 'Ruled out:'), h('ul', { class: 'ho-list' }, ...ho.deadEnds.map((d) => h('li', null, d)))));
      return h('details', { class: `handoff-card s-${ho.status}` },
        h('summary', null, icon(ho.status === 'done' ? 'check' : ho.status === 'blocked' ? 'alert' : 'doc', 13), h('span', { class: 'ho-title' }, badge), ho.summary ? h('span', { class: 'ho-preview' }, ho.summary) : null, h('span', { class: 'think-chev' }, icon('chevron', 13))),
        h('div', { class: 'handoff-body' }, ...rows));
    }
    if (parsed.planSaved) {
      return h('div', { class: 'handoff-pill done' }, icon('check', 13), h('span', null, 'Project plan saved to PROGRESS.md'));
    }
    return null;
  }

  function chunks(list: [Step, number][], streamAt: number): Part[] {
    const want: Part[] = [];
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
    for (const [s, i] of list) {
      if (s.t === 'text') {
        if (!s.text?.trim() || s.hush) continue;
        flush();
        const streaming = i === streamAt;
        const parsed = formatAutonomousDisplayText(s.text);
        const text = parsed.visible;
        if (text) {
          want.push({
            key: `x${i}`,
            sig: `${streaming ? 1 : 0}${text}`,
            make: () => {
              const md = h('div', { class: `md ${streaming ? 'streaming' : ''}` });
              if (streaming) streamMarkdown(md, text);
              else md.append(renderMarkdown(text));
              return md;
            },
            patch: (el) => {
              if (!el.classList.contains('md')) return false;
              el.classList.toggle('streaming', streaming);
              if (streaming) streamMarkdown(el, text);
              else {
                endStream(el);
                el.replaceChildren(renderMarkdown(text));
              }
              return true;
            },
          });
        }
        const card = handoffCard(parsed);
        if (card) {
          want.push({
            key: `ho${i}`,
            sig: JSON.stringify([parsed.handoffPending, parsed.planPending, parsed.planSaved, parsed.handoff]),
            make: () => card,
          });
        }
      } else {
        if (!run.length) runAt = i;
        run.push(s);
      }
    }
    flush();
    return want;
  }

  function renderSteps(el: HTMLElement, m: Msg, live: boolean) {
    const steps = m.steps ?? [];
    const last = steps[steps.length - 1];
    const streamAt = live ? steps.length - 1 : -1;
    const waiting: Part[] = live && !steps.some((s) => s.status === 'prep' && s.name === 'brief') && (!last || last.hush || last.t === 'tool' && last.status === 'done') ? [{ key: 'live', sig: '', make: () => h('div', { class: 'md streaming' }) }] : [];
    const all = steps.map((s, i): [Step, number] => [s, i]);
    let plan = m.plan;
    if (plan?.asking) {
      const sketch = plan.turn ?? 0;
      const said = splitPlan(all.filter(([s]) => s.t === 'text' && s.turn === sketch).map(([s]) => s.text ?? '').join(''));
      for (const pair of all) if (pair[0].t === 'text' && pair[0].turn === sketch) pair[0] = { ...pair[0], text: said.lead };
      plan = said.items.length || last?.hush ? { ...plan, items: said.items } : undefined;
    }
    const ended = planned.get(m);
    if (!plan || !live && (ended === undefined || !plan.items.length)) {
      settle(el, [...chunks(all, streamAt), ...waiting]);
      return;
    }
    if (live) planned.set(m, 0);
    let leaves: number | undefined;
    if (!live) {
      const since = ended || performance.now();
      planned.set(m, since);
      leaves = Math.round((plan.over ? HOLD : 0) - (performance.now() - since));
      window.setTimeout(() => {
        planned.delete(m);
        el.querySelector(':scope > .plan-card')?.remove();
      }, Math.max(0, leaves + FOLD));
    }
    const card = planPart({ state: plan, waits: steps.some((s) => s.status === 'ask' || s.status === 'question'), leaves });
    settle(el, [...chunks(all, streamAt), ...(plan.over ? waiting : []), card]);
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
      return h('div', { class: 'msg user' }, h('div', { class: 'user-col' }, files, m.text ? h('div', { class: 'bubble' }, ...linkify(m.text)) : null, actions));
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
          h('span', null, `first token ${fmt(s.ttft_ms)} ms`),
          m.skills?.length ? h('span', { class: 'meta-skill', title: m.skills.join('\n') }, m.skills.length === 1 ? `skill: ${m.skills[0]}` : `${m.skills.length} skills`) : null,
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
    const bot = botHere();
    return h('div', { class: 'msg assistant' }, h('div', { class: `avatar ${bot ? 'bot' : ''}` }, bot ? botAvatar(bot.look, 'idle', 30) : logo(24)), h('div', { class: 'msg-body' }, h('div', { class: 'think-slot' }, thinkEl(m, false)), body, actions));
  }

  const SECTIONS: [string, string, string][] = [
    ['you', 'user', 'Your name'],
    ['about', 'info', 'Version & Updates'],
    ['model', 'memory', 'Model & memory'],
    ['voice', 'mic', 'Voice'],
    ['agent', 'agent', 'Tools'],
    ['privacy', 'lock', 'Privacy & security'],
    ['look', 'palette', 'Appearance'],
    ['chats', 'chat', 'Chats'],
    ['storage', 'folder', 'Storage'],
    ['pc', 'cpu', `This ${PC}`],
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

  const openTiers = new Set<number>();
  const variantsAll = (): DlState[] => items().filter((x) => !x.drafter);
  type ModelTab = 'turbo' | 'all' | 'search' | 'installed' | 'import';
  let page: 'app' | 'models' = 'app';
  let modelTab: ModelTab = 'turbo';
  const explore = createExplore({
    actions: (id, vid) => {
      const m = ctx.plan.models.find((x) => x.id === id) ?? ({ id, name: id, runs: true } as ModelRec);
      return rowActions(m, vid);
    },
    media: (kind, vid) => (kind === 'image' ? imageActs(vid) : clipActs(vid)),
    vram: () => primaryGpu(ctx.hw)?.vram_gb ?? 0,
    toast: (t) => toast(t),
    typing: (on) => {
      if (view !== 'models' || page !== 'models' || (modelTab !== 'all' && modelTab !== 'search')) return;
      const next: ModelTab = on ? 'search' : 'all';
      if (next === modelTab) return;
      modelTab = next;
      markTab();
    },
  });
  const ownRow = (s: DlState): HTMLElement => {
    const i = s.info!;
    const m = ctx.plan.models.find((x) => x.id === s.model) ?? ({ id: s.model, name: i.name, runs: true, moe: i.moe } as ModelRec);
    return h('div', { class: 'card tier-row' },
      faceOf(i.maker, 38),
      h('div', { class: 'tier-main' },
        h('div', { class: 'tier-name' }, h('span', null, i.name), h('span', { class: 'tier-ver' }, bitsOf(s.variant) ? `${bitsOf(s.variant)}-bit` : s.label), kindTag(i.moe)),
        factRow({ params: sized(i.name, i.params), experts: i.moe && i.experts ? `${i.used} of ${i.experts}` : undefined, context: i.context, thinks: i.thinks, sees: i.sees, size: s.total })),
      rowActions(m, s.variant));
  };
  const importer = createImport({
    row: ownRow,
    done: (_, name) => toast(`${name} is ready.`),
  });
  const KIND_WORDS: Record<Kind, string> = { '': 'Popular', free: 'Uncensored', image: 'Image', video: 'Video' };
  const allTitle = (): string => `All Models (${KIND_WORDS[explore.kind]})`;
  function markTab() {
    modelsView.querySelectorAll<HTMLElement>('.set-link[data-tab]').forEach((x) => x.classList.toggle('on', x.dataset.tab === (modelTab === 'all' ? `all${explore.kind}` : modelTab)));
    const t = modelsView.querySelector('.set-page-title');
    if (t && (modelTab === 'all' || modelTab === 'search')) t.textContent = modelTab === 'search' ? 'Search Models' : allTitle();
  }
  function openPage(p: 'app' | 'models', tab?: ModelTab) {
    if (held(() => openPage(p, tab))) return;
    page = p;
    if (tab) modelTab = tab;
    showView('models');
    modelsView.querySelector('.set-scroll')?.scrollTo({ top: 0, behavior: 'instant' });
  }
  function toTab(t: ModelTab, kind?: Kind) {
    modelTab = t;
    if (kind !== undefined) explore.setKind(kind);
    renderModels();
    modelsView.querySelector('.set-scroll')?.scrollTo({ top: 0, behavior: 'instant' });
    if (t === 'search') explore.focus();
  }
  let mediaSeen = '';
  onDownloads(() => {
    if (syncOwn()) {
      renderControls();
      if (view === 'models' && page === 'models') renderModels();
    }
    const now = [chosenImage(), ...imageVariants().filter(imageDone), chosenClip(), ...clipVariants().filter(clipDone)].join('|');
    if (now === mediaSeen) return;
    mediaSeen = now;
    if (view === 'image') imageView.render();
    if (view === 'clip') clipView.render();
  });
  function renderModels() {
    const micSlot = h('div', { class: 'mic-slot' }, h('span', { class: 'set-muted' }, 'Looking for microphones…'));
    void microphones().then((mics) => {
      if (!mics.length) {
        micSlot.replaceChildren(h('span', { class: 'set-muted' }, `No microphone found on this ${PC}`));
        return;
      }
      const cur = store.load<string>('micId', 'default');
      micSlot.replaceChildren(select(mics.map((m) => ({ value: m.id, label: m.label })), mics.some((m) => m.id === cur) ? cur : mics[0].id, (v) => store.save('micId', v), { cls: 'sel-plain', width: 300 }));
    });
    const g = primaryGpu(ctx.hw);
    const b = ctx.plan.budget;
    const pcRam = ctx.hw.ram.installed_gb ?? ctx.hw.ram.total_gb;
    const tiers = (): HTMLElement[] => {
      const mine = myTier(pcRam);
      const TIERS = [...sharedTiers()].sort((a, b) => Number(b.ram === mine) - Number(a.ram === mine));
      const head = (ram: number, title: string): HTMLElement => {
        if (ram === mine) return h('div', { class: 'm-group tier-head' }, title, h('span', { class: 'badge accent' }, `This ${PC}`));
        const b = h('button', { class: 'm-group tier-head tier-fold', type: 'button', 'aria-expanded': String(openTiers.has(ram)), onclick: () => {
          const on = !openTiers.has(ram);
          if (on) openTiers.add(ram);
          else openTiers.delete(ram);
          b.setAttribute('aria-expanded', String(on));
          b.parentElement?.classList.toggle('shut', !on);
        } }, h('span', null, title), h('span', { class: 'tier-chev' }, icon('chevron', 14)));
        return b;
      };
      return TIERS.map((t) => h('div', { class: `tier ${t.ram === mine ? 'mine' : openTiers.has(t.ram) ? '' : 'shut'}` },
        head(t.ram, t.title),
        ...t.picks.map(([id, vid]) => {
          const m = ctx.plan.models.find((x) => x.id === id);
          if (!m || !vid) return null;
          const v = variantsOf(id).find((x) => x.variant === vid);
          return v ? turboRow(m, vid) : null;
        }),
        ...(t.hub ?? []).map(hubRow),
        imageRow(t.image),
      ));
    };
    const turboRow = (m: ModelRec, vid: string): HTMLElement => {
      const v = variantsOf(m.id).find((x) => x.variant === vid);
      const bits = bitsOf(vid);
      return h('div', { class: 'card tier-row' },
        faceOf(faceName(m.id), 38),
        h('div', { class: 'tier-main' },
          h('div', { class: 'tier-name' }, h('span', null, m.name), bits ? h('span', { class: 'tier-ver' }, `${bits}-bit`) : null, kindTag(m.moe ?? !!factsOf(m.id).experts), fromDrive(m.id, vid, pcRam) ? ssdTag() : null),
          factRow({ ...factsOf(m.id), size: v?.total }),
        ),
        rowActions(m, vid),
      );
    };
    const hubRow = (x: HubPick): HTMLElement => {
      const row = h('div', { class: 'card tier-row' });
      const slot = h('div', { class: 'ex-act' });
      row.append(
        faceOf(x.maker, 38),
        h('div', { class: 'tier-main' },
          h('div', { class: 'tier-name' }, h('span', null, x.name), h('span', { class: 'tier-ver' }, `${bitsOf(x.version)}-bit`), kindTag(false)),
          factRow({ params: x.params, context: x.context, thinks: true, sees: x.sees, size: x.size }),
        ),
        slot,
      );
      const get = async () => {
        slot.replaceChildren(h('span', { class: 'spinner-sm' }));
        await window.lmx.openRepo(x.repo);
        const r = await window.lmx.getModel(x.repo, x.version);
        if (!r.ok) toast(r.error ?? 'The download could not start.');
        await refreshDownloads();
        draw();
      };
      let was = '';
      const draw = () => {
        const here = variantsOf(hubId(x.repo)).find((v) => v.status !== 'missing');
        const known = ctx.plan.models.find((y) => y.id === hubId(x.repo));
        const m = known ?? ({ id: hubId(x.repo), name: x.name, short: x.name } as ModelRec);
        const now = here ? `${here.variant} ${!!known}` : 'get';
        if (now === was && !slot.querySelector('.spinner-sm')) return;
        was = now;
        slot.replaceChildren(here ? rowActions(m, here.variant) : h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => void get() }, icon('download', 14), 'Download'));
      };
      watch(row, () => { if (!slot.querySelector('.spinner-sm')) draw(); });
      return row;
    };
    const imageRow = (v: string): HTMLElement => {
      const info = imageKind(v);
      if (!info) return h('span', null);
      const row = h('div', { class: 'card tier-row' });
      watch(row, () => {
        const total = imageSize(v);
        const acts = imageActs(v);
        row.replaceChildren(
          faceOf(info.maker, 38),
          h('div', { class: 'tier-main' },
            h('div', { class: 'tier-name' }, h('span', null, info.name), h('span', { class: 'tier-ver' }, info.bits), h('span', { class: 'kind plain' }, icon('image', 13), 'Image'), (g?.vram_gb ?? 0) + 0.5 < info.vram ? sharedTag() : null),
            factRow({ size: total }),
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
      disabled: !chats.length || answering(),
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
      disabled: loading || answering() || (!lm && !haveModel()),
      title: lm ? 'Unload and free the memory' : 'Load the model now',
      onclick: () => { if (lm) unloadModel(); else if (cm) loadModel(cm.id); },
    }, h('span', { class: 'knob' }));
    const sec = (id: string, ic: string, title: string, ...body: (HTMLElement | null)[]) =>
      h('section', { class: 'set-sec', id: `set-${id}`, 'data-sec': id }, h('h3', { class: 'set-h' }, icon(ic, 16), title), ...body);
    const tabLink = (id: string, ic: string | null, label: string, fn: () => void) => h('button', { class: `set-link ${ic ? '' : 'sub'}`, 'data-tab': id, type: 'button', onclick: fn }, ic === 'turbo' ? turboMark(20) : ic ? icon(ic, 15) : null, label);
    const nav = h('nav', { class: 'set-nav' },
      h('button', { class: 'set-back', type: 'button', onclick: () => goBack() }, icon('chevron', 14), 'Back'),
      ...(page === 'models'
        ? [
            tabLink('turbo', 'turbo', 'Turbo Models', () => toTab('turbo')),
            tabLink('every', 'brain', 'All Models', () => toTab('all', '')),
            tabLink('all', null, 'Popular', () => toTab('all', '')),
            tabLink('allfree', null, 'Uncensored', () => toTab('all', 'free')),
            tabLink('allimage', null, 'Image', () => toTab('all', 'image')),
            tabLink('allvideo', null, 'Video', () => toTab('all', 'video')),
            tabLink('import', 'folder', 'Import', () => toTab('import')),
            tabLink('search', 'search', 'Search Models', () => toTab('search')),
            tabLink('installed', 'download', 'Installed', () => toTab('installed')),
          ]
        : SECTIONS.map(([id, ic, label]) => h('button', {
            class: `set-link ${section === id ? 'on' : ''}`, type: 'button',
            onclick: () => {
              section = id;
              modelsView.querySelector(`#set-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              modelsView.querySelectorAll('.set-link').forEach((x) => x.classList.toggle('on', x === document.activeElement));
            },
          }, icon(ic, 15), label))),
    );
    const kinds = () => kindsCard(store.load<boolean>('kindsOpen', true), (on) => store.save('kindsOpen', on));
    const installed = (): HTMLElement[] => {
      const here = variantsAll().filter((v) => v.status !== 'missing');
      const group = (title: string, rows: HTMLElement[]) => (rows.length ? [h('div', { class: 'm-group' }, title), ...rows] : []);
      const chatRow = (s: DlState): HTMLElement => {
        const m = ctx.plan.models.find((x) => x.id === s.model) ?? ({ id: s.model, name: s.info?.name ?? s.model, runs: true, moe: s.info?.moe } as ModelRec);
        return s.info ? ownRow(s) : turboRow(m, s.variant);
      };
      const voiceRow = (s: DlState): HTMLElement => h('div', { class: 'card tier-row' },
        faceOf(faceName(s.model), 38),
        h('div', { class: 'tier-main' }, h('div', { class: 'tier-name' }, h('span', null, s.label), h('span', { class: 'kind plain' }, icon(s.model === 'whisper' ? 'mic' : 'sound', 13), s.model === 'whisper' ? 'Voice typing' : 'Narrator')), factRow({ size: s.total })),
        h('div', { class: 'row-acts' }, h('button', { class: 'icon-btn sm2', type: 'button', title: 'Delete', 'aria-label': `Delete ${s.label}`, onclick: () => void window.lmx.download('remove', s.model, s.variant).then(() => renderModels()) }, icon('trash', 15))));
      const image = imageVariants().filter((v) => here.some((s) => s.model === imageHome(v) && s.variant === v));
      const film = clipVariants().filter((v) => here.some((s) => s.model === clipHome(v) && s.variant === v));
      const voice = here.filter((s) => s.model === 'whisper' || s.model === 'kokoro');
      const chat = here.filter((s) => !['whisper', 'kokoro', ...CLIP_HOMES, ...IMAGE_HOMES].includes(s.model));
      const clipLine = (v: string): HTMLElement => {
        const k = clipKind(v)!;
        const el = h('div', { class: 'card tier-row' });
        watch(el, () => el.replaceChildren(faceOf(k.maker, 38), h('div', { class: 'tier-main' }, h('div', { class: 'tier-name' }, h('span', null, k.name), h('span', { class: 'tier-ver' }, k.bits), h('span', { class: 'kind plain' }, icon('film', 13), 'Video')), factRow({ size: clipSize(v) })), clipActs(v)));
        return el;
      };
      if (!chat.length && !image.length && !film.length && !voice.length) return [h('div', { class: 'ex-none' }, h('b', null, 'No models yet'), h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => toTab('turbo') }, 'Turbo Models'))];
      return [
        ...group('Chat', chat.map(chatRow)),
        ...group('Image', image.map(imageRow)),
        ...group('Video', film.map(clipLine)),
        ...group('Voice', voice.map(voiceRow)),
        wipeRow(chat.length + image.length + film.length + voice.length)!,
      ];
    };
    const models = (): HTMLElement => {
      const title = modelTab === 'turbo' ? 'Turbo Models' : modelTab === 'installed' ? 'Installed' : modelTab === 'search' ? 'Search Models' : modelTab === 'import' ? 'Import' : allTitle();
      return h('div', { class: 'set-content wide' },
        h('h2', { class: 'set-page-title' }, modelTab === 'turbo' ? turboMark(38) : null, title),
        modelTab === 'turbo' ? h('p', { class: 'set-lead' }, 'We tested these models and made our engine extra fast for them. All other models run on our general engine.') : null,
        ...(modelTab === 'turbo' ? [kinds(), ...tiers()] : modelTab === 'installed' ? installed() : modelTab === 'import' ? [importer] : [explore.el]),
      );
    };
    const content = page === 'models' ? models() : h('div', { class: 'set-content' },
      h('h2', { class: 'set-page-title' }, 'Settings'),
      sec('you', 'user', 'Your name',
        h('div', { class: 'card set-card' }, nameRow()),
      ),
      sec('about', 'info', 'Version & Updates', updateRow()),
      sec('model', 'memory', 'Model & memory',
        h('div', { class: 'card set-card' },
          setRow(lm ? `${lm.name} is loaded` : loading ? 'Loading…' : 'No model loaded', lm ? `${vlabel(lm.id)} · ${ctxLabel(loadedCtx)} context${inTurbo(lm.id) && turboOf(lm.id) ? ' · Turbo on' : ''}` : 'Loads automatically when you send a message.', loadSw),
          h('div', { class: 'mem-grid' },
            memBar('RAM', mem.ram_mb, ctx.hw.ram.total_gb, 'Model files and working memory used by the engine'),
            memBar('Graphics memory', mem.vram_mb, g ? g.vram_gb : null, gpuOff ? `Not used: ${gpuOff}` : 'Model layers and the expert cache on the GPU'),
          ),
          setRow('Maximum speed', maxSpeed ? `On, for every model. Turn it off if your ${PC} gets too loud or hot.` : 'Off: quieter and cooler, but slower, most of all with long prompts.', h('button', {
            class: `switch ${maxSpeed ? 'on' : ''}`, role: 'switch', 'aria-checked': String(maxSpeed), type: 'button', 'data-tip': `Turn ${maxSpeed ? 'off' : 'on'}. ${lm ? `${short(lm)} is offloaded and loads again.` : 'The engine restarts.'}`,
            onclick: () => void setSpeed(),
          }, h('span', { class: 'knob' }))),
          setRow('Turn the model off when idle', 'Frees all its memory after a quiet period. It reloads on your next message.',
            select([['0', 'Never'], ['5', 'After 5 min'], ['15', 'After 15 min'], ['30', 'After 30 min'], ['60', 'After 1 hour']].map(([value, label]) => ({ value, label })), String(idleMins()), (v) => {
              store.save('idleMins', Number(v));
              sendIdle();
            }, { cls: 'sel-plain' })),
        ),
      ),
      sec('voice', 'mic', 'Voice',
        h('div', { class: 'card set-card' },
          setRow('Voice typing', `Talk instead of typing: the mic button in the chat box turns your speech into text, fully on this ${PC}.`, select([
            { value: 'off', label: 'Off' },
            { value: 'base', label: 'Whisper Base', sub: '148 MB · fastest, good for clear speech' },
            { value: 'small', label: 'Whisper Small', sub: '488 MB · more accurate, still quick' },
            { value: 'turbo', label: 'Whisper Large v3 Turbo', sub: '574 MB · most accurate' },
          ], store.load<string>('voice', 'off'), (v) => {
            store.save('voice', v);
            if (v !== 'off' && variantsOf('whisper').find((x) => x.variant === v)?.status !== 'done') void window.lmx.download('start', 'whisper', v);
            renderModels();
            renderMic();
          }, { cls: 'sel-plain', width: 300 })),
          store.load<string>('voice', 'off') !== 'off' ? h('div', { class: 'set-dl' }, downloadPanel('whisper', { variant: store.load<string>('voice', 'off'), removable: true })) : null,
          setRow('Microphone', 'Which microphone voice typing listens to.', micSlot),
          setRow('Language', 'Auto-detect works for most speech. Pick your language if it guesses wrong.', select(
            [['auto', 'Auto-detect'], ['en', 'English'], ['es', 'Spanish'], ['de', 'German'], ['fr', 'French'], ['it', 'Italian'], ['pt', 'Portuguese'], ['nl', 'Dutch'], ['pl', 'Polish'], ['ru', 'Russian'], ['uk', 'Ukrainian'], ['sr', 'Serbian'], ['hr', 'Croatian'], ['tr', 'Turkish'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['zh', 'Chinese'], ['ja', 'Japanese'], ['ko', 'Korean']].map(([value, label]) => ({ value, label })),
            store.load<string>('voiceLang', 'auto'), (v) => store.save('voiceLang', v), { cls: 'sel-plain', width: 220 })),
          voiceSettings(),
          h('div', { class: 'set-note' }, icon('info', 14), `Press the mic in the chat box to talk, and press it again to stop. Speech is turned into text on this ${PC} and never leaves it.`),
        ),
      ),
      sec('agent', 'agent', 'Tools',
        h('div', { class: 'card set-card' },
          setRow('Let the AI use tools', 'The AI can read and edit files in each chat’s folder, run commands and use the web when a question needs it, and just answers when it does not.', h('button', {
            class: `switch ${toolsOn ? 'on' : ''}`, role: 'switch', 'aria-checked': String(toolsOn), type: 'button',
            onclick: () => { toolsOn = !toolsOn; renderControls(); renderModels(); },
          }, h('span', { class: 'knob' }))),
          setRow('Search engine', `Used when the AI searches the web. Searches go from this ${PC} straight to that site. If one does not answer, the next one is used.`, select([
            { value: 'mixed', label: 'Mixed', sub: 'Takes turns between all four' },
            { value: 'google', label: 'Google' },
            { value: 'duckduckgo', label: 'DuckDuckGo' },
            { value: 'bing', label: 'Bing' },
            { value: 'brave', label: 'Brave Search' },
          ], agentCfg?.search ?? 'mixed', async (v) => { agentCfg = await window.lmx.agentSettings({ search: v as AgentSettings['search'] }); }, { cls: 'sel-plain' })),
          setRow('Research limit', 'The most the AI may search and read online before it answers. Also for bots.', select([
            { value: 'none', label: 'No limit' },
            { value: 'quick', label: 'Quick · 4 lookups' },
            { value: 'balanced', label: 'Balanced · 8 lookups' },
            { value: 'deep', label: 'Deep · 16 lookups' },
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
          setRow('App lock', store.vaultOn() ? 'On. LocalMaxxer asks for your PIN when it opens. Chats and bots are stored encrypted (AES-256, key made from your PIN with scrypt). Three wrong PINs erase everything.' : 'Ask for a PIN when LocalMaxxer opens and keep chats and jobs encrypted on disk. Three wrong PINs erase everything.', h('button', {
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
                  if (r.unsaved) return 'Your chats could not be saved without the lock. Free some space, then try again.';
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
          setRow('Panic: erase everything', `Deletes every downloaded model, all chats and bots, the agent browser profile, settings and caches from this ${PC}, then restarts LocalMaxxer like new. Files made by AI models in your folders stay.`, h('button', { class: 'btn btn-sm btn-danger', type: 'button', disabled: answering(), onclick: () => void confirmPanic() }, icon('alert', 14), 'Erase everything')),
        ),
      ),
      sec('look', 'palette', 'Appearance',
        h('div', { class: 'card set-card' },
          setRow('Theme', null, select([{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }], themePref() === 'light' ? 'light' : 'dark', (v) => setThemePref(v as ThemePref), { cls: 'sel-plain' })),
        ),
      ),
      sec('chats', 'chats', 'Chats',
        h('div', { class: 'card set-card' },
          setRow(chats.length ? `${chats.length} chat${chats.length === 1 ? '' : 's'} saved on this ${PC}` : 'No saved chats', 'Chats never leave this computer.', clearBtn),
        ),
      ),
      sec('storage', 'folder', 'Storage',
        h('div', { class: 'card set-card' },
          setRow('Model files folder', modelsFolder(), h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: async () => { const err = await chooseFolder(); if (err) toast(err); renderModels(); } }, 'Change')),
        ),
      ),
      sec('pc', 'cpu', `This ${PC}`,
        h('div', { class: 'card set-card' },
          h('div', { class: 'pc-strip flat' },
            pcItem('gpu', g ? g.name : 'No GPU', g ? PC === 'Mac' ? 'Shared memory' : `${fmt(g.vram_gb, 1)} GB` : 'CPU only'),
            pcItem('ram', `${fmt(ctx.hw.ram.installed_gb ?? ctx.hw.ram.total_gb)} GB RAM`, `${fmt(b.ram_bw_gbs)} GB/s`),
            pcItem('cpu', ctx.hw.cpu.brand.replace(/\(R\)|\(TM\)|CPU|@.*$/g, '').replace(/\s+/g, ' ').trim(), `${ctx.hw.cpu.physical_cores} cores`),
          ),
          setRow('Scan again', 'Re-check the hardware after an upgrade or driver update.', h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => onRescan() }, icon('refresh', 14), 'Re-scan')),
        ),
      ),
    );
    const scroller = h('div', { class: 'set-scroll' }, content);
    const prevTop = (modelsView.querySelector('.set-scroll') as HTMLElement | null)?.scrollTop ?? 0;
    modelsView.replaceChildren(h('div', { class: 'set-wrap' }, nav, scroller));
    scroller.scrollTo({ top: prevTop, behavior: 'instant' });
    renderNav();
    if (page === 'models') {
      markTab();
      if (modelTab === 'all' || modelTab === 'search') explore.show();
      return;
    }
    scroller.addEventListener('scroll', () => {
      let cur = SECTIONS[0][0];
      for (const el of Array.from(scroller.querySelectorAll<HTMLElement>('.set-sec'))) if (el.offsetTop - scroller.offsetTop <= scroller.scrollTop + 80) cur = el.dataset.sec ?? cur;
      if (cur !== section) {
        section = cur;
        nav.querySelectorAll<HTMLElement>('.set-link').forEach((x, i) => x.classList.toggle('on', SECTIONS[i][0] === cur));
      }
    });
  }

  let wipeArmed = false;
  let wipeTimer: number | undefined;
  function wipeRow(count: number): HTMLElement | null {
    const list = variantsAll().filter((v) => v.status !== 'missing');
    if (!list.length) return null;
    const total = list.reduce((n, v) => n + v.done, 0);
    return h('div', { class: 'wipe-row' }, h('button', {
      class: `btn btn-sm ${wipeArmed ? 'btn-danger' : 'btn-ghost'}`, type: 'button', disabled: answering() || loading || !!imageRun,
      onclick: () => {
        window.clearTimeout(wipeTimer);
        if (!wipeArmed) {
          wipeArmed = true;
          wipeTimer = window.setTimeout(() => { wipeArmed = false; renderModels(); }, 3500);
          renderModels();
          return;
        }
        wipeArmed = false;
        unloadModel();
        void (async () => {
          for (const v of list) await window.lmx.download('remove', v.model, v.variant);
          toast('All models are deleted. Your other files were not touched.');
          renderModels();
        })();
        renderModels();
      },
    }, icon('trash', 14), wipeArmed ? `Click again to delete ${count} ${count === 1 ? 'model' : 'models'}` : 'Delete All Models', wipeArmed ? null : h('span', { class: 'wipe-size' }, `${fmt(total / 1e9, total < 1e10 ? 1 : 0)} GB`)));
  }

  function openSettingsAt(id: string) {
    page = 'app';
    section = id;
    showView('models');
    requestAnimationFrame(() => modelsView.querySelector(`#set-${id}`)?.scrollIntoView({ block: 'start' }));
  }

  function pcItem(ic: string, title: string, sub: string) {
    return h('div', { class: 'pc-item', title: `${title} · ${sub}` }, h('span', { class: 'pc-icon' }, icon(ic, 16)), h('span', { class: 'pc-name' }, title), h('span', { class: 'pc-sub' }, sub));
  }

  let upd: import('./api.js').UpdateInfo | null = null;
  const updNow: { stage: '' | 'check' | 'load' | 'install'; done: number; total: number; error: string } = { stage: '', done: 0, total: 0, error: '' };
  let paintUpdate: () => void = () => undefined;
  let ownVersion = '';
  const install = async () => {
    Object.assign(updNow, { stage: 'load', done: 0, total: upd?.asset?.size ?? 0, error: '' });
    paintUpdate();
    const err = await window.lmx.updateInstall();
    Object.assign(updNow, { stage: err ? '' : 'install', error: err ?? '' });
    paintUpdate();
  };
  function updateRow(): HTMLElement {
    const num = h('div', { class: 'ver-num' });
    const side = h('div', { class: 'ver-side' });
    const fill = h('div', { class: 'ver-fill' });
    const bar = h('div', { class: 'ver-bar', role: 'progressbar', 'aria-label': 'Update download' }, fill);
    const notes = h('pre', { class: 'upd-notes hidden' });
    const showNumber = () => { if (ownVersion && !num.childElementCount) num.append(pixelText(ownVersion) as unknown as Node); };
    if (ownVersion) showNumber();
    else void window.lmx.version().then((v) => { ownVersion = v ?? ''; showNumber(); });
    const check = async () => {
      Object.assign(updNow, { stage: 'check', error: '' });
      paintUpdate();
      upd = await window.lmx.updateCheck();
      Object.assign(updNow, { stage: '', error: upd?.error ?? '' });
      paintUpdate();
    };
    const mb = (n: number) => fmt(n / 1e6);
    const state = (cls: string, ...kids: (Node | string)[]) => h('div', { class: `ver-state ${cls}` }, ...kids);
    const again = () => h('button', { class: 'btn btn-sm btn-ghost ver-again', type: 'button', title: 'Check again', 'aria-label': 'Check again', onclick: () => void check() }, icon('refresh', 14));
    paintUpdate = () => {
      const { stage, done, total, error } = updNow;
      const pct = total > 0 ? Math.min(100, (100 * done) / total) : 0;
      bar.classList.toggle('on', stage === 'load' || stage === 'install');
      bar.classList.toggle('sweep', stage === 'install' || (stage === 'load' && !done));
      fill.style.width = stage === 'load' && done ? `${pct.toFixed(1)}%` : '';
      const news = !!upd?.newer && !!upd.notes && !stage;
      notes.classList.toggle('hidden', !news);
      notes.textContent = news ? upd!.notes : '';
      side.replaceChildren(...(
        stage === 'load' ? [state('', total ? `${fmt(pct)}% · ${mb(done)} of ${mb(total)} MB` : 'Downloading')]
        : stage === 'install' ? [state('new', 'Installing. LocalMaxxer restarts by itself.')]
        : stage === 'check' ? [h('button', { class: 'btn btn-sm btn-ghost', type: 'button', disabled: true }, h('span', { class: 'spinner-xs' }), 'Checking')]
        : error ? [state('bad', error), h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => void (upd?.newer && upd.installable ? install() : check()) }, icon('refresh', 14), 'Try again')]
        : upd?.newer && upd.asset && upd.installable ? [state('new', `Version ${upd.latest} is here`), h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => void install() }, icon('download', 14), `Update · ${mb(upd.asset.size)} MB`)]
        : upd?.newer ? [state('new', `Version ${upd.latest} is here. ${window.lmx.platform === 'darwin' ? 'Download it and drag it to Applications to get it.' : 'Run the installer again to get it.'}`), again()]
        : upd ? [state('ok', icon('check', 14) as unknown as Node, 'Up to date'), again()]
        : [h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => void check() }, icon('refresh', 14), 'Check for updates')]
      ));
    };
    paintUpdate();
    return h('div', { class: 'card ver' },
      h('div', { class: 'ver-row' },
        h('div', { class: 'ver-logo' }, logo(46)),
        h('div', { class: 'ver-main' }, h('div', { class: 'ver-name' }, 'LocalMaxxer'), num),
        side),
      notes, bar);
  }

  const dropParts = (home: string, v: string) => void window.lmx.download('remove', home, v).then(() => renderModels());
  function clipActs(v: string): HTMLElement {
    const parts = clipParts(v);
    const total = clipSize(v);
    const done = clipDone(v);
    const sel = done && chosenClip() === v;
    const got = parts.reduce((n, p) => n + p.done, 0);
    const pct = total ? Math.min(100, (100 * got) / total) : 0;
    const ib = (ic: string, title: string, fn: () => void) => h('button', { class: 'icon-btn sm2', type: 'button', title, 'aria-label': title, onclick: fn }, icon(ic, 15));
    const bar = h('div', { class: 'mini-bar' }, h('div', { class: 'mini-fill', style: { width: `${pct.toFixed(1)}%` } }));
    return h('div', { class: 'row-acts' },
      ...(done
        ? [sel ? h('span', { class: 'badge accent' }, 'In Video tab') : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { setClipVariant(v); renderModels(); clipView.render(); } }, 'Use in Video'),
           h('button', { class: `switch ${clipMode && sel ? 'on' : ''}`, role: 'switch', 'aria-checked': String(clipMode && sel), type: 'button', disabled: loading || answering() || !!imageRun || !!clipRun, title: clipMode && sel ? 'Turn off and free the memory' : 'Turn on now', onclick: () => { if (clipMode && sel) send({ type: 'unload' }); else { setClipVariant(v); send({ type: 'video_load', variant: v }); loadedId = null; } } }, h('span', { class: 'knob' })),
           ib('trash', 'Delete this video model', () => void window.lmx.download('remove', clipHome(v), v).then(() => renderModels()))]
        : parts.some(running)
          ? [bar, h('span', { class: 'v-pct' }, `${fmt(pct)}%`), ib('pause', 'Pause', () => parts.forEach((p) => void window.lmx.download('pause', p.model, p.variant)))]
          : parts.some((p) => p.status === 'paused' || p.status === 'error')
            ? [bar, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => startClipDownload(v) }, 'Resume'), ib('trash', 'Delete this download', () => dropParts(clipHome(v), v))]
            : [h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => startClipDownload(v) }, icon('download', 14), 'Download')]));
  }

  function imageActs(v: string): HTMLElement {
    const parts = imageParts(v);
    const total = imageSize(v);
    const done = imageDone(v);
    const sel = done && chosenImage() === v;
    const busy = parts.some(running);
    const got = parts.reduce((n, p) => n + p.done, 0);
    const pct = total ? Math.min(100, (100 * got) / total) : 0;
    const ib = (ic: string, title: string, fn: () => void) => h('button', { class: 'icon-btn sm2', type: 'button', title, 'aria-label': title, onclick: fn }, icon(ic, 15));
    const bar = h('div', { class: 'mini-bar' }, h('div', { class: 'mini-fill', style: { width: `${pct.toFixed(1)}%` } }));
    return h('div', { class: 'row-acts' },
      ...(done
          ? [sel ? h('span', { class: 'badge accent' }, 'In Image tab') : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { setImageVariant(v); renderModels(); imageView.render(); } }, 'Use in Image'),
             h('button', { class: `switch ${imageMode && sel ? 'on' : ''}`, role: 'switch', 'aria-checked': String(imageMode && sel), type: 'button', disabled: loading || answering() || !!imageRun || !!clipRun, title: imageMode && sel ? 'Turn off and free the memory' : 'Turn on now', onclick: () => { if (imageMode && sel) send({ type: 'unload' }); else { setImageVariant(v); send({ type: 'image_load', model: imageHome(v), variant: v }); loadedId = null; } } }, h('span', { class: 'knob' })),
             ib('trash', 'Delete this image model', () => void window.lmx.download('remove', imageHome(v), v).then(() => renderModels()))]
          : busy
            ? [bar, h('span', { class: 'v-pct' }, `${fmt(pct)}%`), ib('pause', 'Pause', () => parts.forEach((p) => void window.lmx.download('pause', p.model, p.variant)))]
            : parts.some((p) => p.status === 'paused' || p.status === 'error')
              ? [bar, h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => startImageDownload(v) }, 'Resume'), ib('trash', 'Delete this download', () => dropParts(imageHome(v), v))]
              : [h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => startImageDownload(v) }, icon('download', 14), 'Download')]),
    );
  }

  function rowActions(m: ModelRec, vid: string): HTMLElement {
    const el = h('div', { class: 'row-acts' });
    let armed = false;
    let timer: number | undefined;
    const render = () => {
      const s = variantsOf(m.id).find((x) => x.variant === vid);
      if (!s) {
        el.replaceChildren(h('span', { class: 'set-muted' }, 'Not available'));
        return;
      }
      const act = (a: 'start' | 'pause' | 'remove') => void window.lmx.download(a, s.model, s.variant).then(() => { if (a === 'remove' && view === 'models') renderModels(); });
      const ib = (ic: string, title: string, fn: () => void, cls = '') => h('button', { class: `icon-btn sm2 ${cls}`, type: 'button', title, 'aria-label': title, onclick: fn }, icon(ic, 15));
      const pct = s.total > 0 ? Math.min(100, (100 * s.done) / s.total) : 0;
      const bar = () => h('div', { class: 'mini-bar', title: s.error ?? `${fmt(pct)}%` }, h('div', { class: 'mini-fill', style: { width: `${pct.toFixed(1)}%` } }));
      if (s.status === 'missing') {
        el.replaceChildren(h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => act('start') }, icon('download', 14), 'Download'));
        return;
      }
      if (running(s)) {
        el.replaceChildren(bar(), h('span', { class: 'v-pct' }, s.status === 'downloading' ? `${fmt(pct)}%` : s.status === 'preparing' ? 'Getting ready…' : 'Checking…'), ib('pause', 'Pause', () => act('pause')));
        return;
      }
      if (s.own && s.status === 'error') {
        el.replaceChildren(
          h('span', { class: 'v-room', title: s.error ?? '' }, 'File not found'),
          h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => void pickModel(undefined, m.id).then((r) => { if (r && 'error' in r) toast(r.error); }) }, icon('folder', 14), 'Find it'),
          ib('trash', 'Remove from the list', () => act('remove')));
        return;
      }
      if (s.status === 'paused' || s.status === 'error') {
        const what = s.status === 'error' && s.room ? h('span', { class: 'v-room', title: s.error ?? '' }, `Needs ${fmt(Math.ceil(s.room.need / 1e9))} GB free, you have ${fmt(Math.floor(s.room.free / 1e9))} GB`) : s.status === 'error' && !s.done ? h('span', { class: 'v-room', title: s.error ?? '' }, 'Download stopped') : bar();
        el.replaceChildren(what, h('button', { class: 'btn btn-sm btn-primary', type: 'button', title: s.error ?? '', onclick: () => act('start') }, s.status === 'error' ? 'Retry' : 'Resume'), ib('trash', 'Delete this download', () => act('remove')));
        return;
      }
      const sel = model()?.id === m.id && variantOf(m.id) === vid;
      const on = isOn(m.id, vid);
      const pickThis = () => {
        store.save(`variant.${m.id}`, vid);
        selectModel(m.id);
      };
      el.replaceChildren(
        sel ? h('span', { class: 'badge accent' }, 'In chat') : h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => { pickThis(); renderModels(); } }, 'Use in chat'),
                h('button', { class: `switch ${on ? 'on' : ''}`, role: 'switch', 'aria-checked': String(on), type: 'button', disabled: loading || answering(), title: on ? 'Turn off and free the memory' : 'Turn on now', onclick: () => { if (on) unloadModel(m.id); else { pickThis(); loadModel(m.id); } } }, h('span', { class: 'knob' })),
        ib('folder', `Show in folder · ${s.dir}`, () => void window.lmx.reveal(s.model, s.variant)),
        ib('trash', s.own ? (armed ? 'Click again to remove it' : 'Remove from the list. Your file stays.') : armed ? 'Click again to delete these files' : 'Delete files', () => {
          if (!armed) {
            armed = true;
            window.clearTimeout(timer);
            timer = window.setTimeout(() => { armed = false; render(); }, 3000);
            render();
            return;
          }
          armed = false;
          if (on) unloadModel(m.id);
          act('remove');
        }, armed ? 'danger' : ''),
      );
    };
    watch(el, render);
    return el;
  }
  function showView(v: 'chat' | 'models' | 'job' | 'image' | 'clip') {
    view = v;
    chatView.classList.toggle('hidden', v !== 'chat');
    modelsView.classList.toggle('hidden', v !== 'models');
    jobView.classList.toggle('hidden', v !== 'job');
    imageView.el.classList.toggle('hidden', v !== 'image');
    clipView.el.classList.toggle('hidden', v !== 'clip');
    if (v === 'clip') {
      clipView.render();
      clipView.focus();
    }
    if (v === 'job') renderJobView();
    if (v === 'image') {
      imageView.render();
      imageView.focus();
    }
    if (v === 'models') {
      send({ type: 'memory' });
      renderModels();
    } else if (v !== 'image' && v !== 'clip') input.focus();
    renderNav();
    renderChatList();
    panel.suspend(v === 'chat' ? isEmptyChat() : v !== 'image' && v !== 'clip');
    syncPeek();
  }

  function renderAll() {
    if (crew.later(renderAll)) return;
    face();
    syncBrowser();
    renderNav();
    renderControls();
    renderProjectBar();
    renderCompactBar();
    renderChatList();
    renderTranscript();
    if (view === 'models') renderModels();
    if (view === 'job') renderJobView();
    panel.render();
  }

  function openChat(c: Chat) {
    if (held(() => openChat(c))) return;
    appEl.classList.remove('rail-open');
    current = c;
    if (c.autonomous && c.folder && !active) {
      void window.lmx.projectLoadState(c.folder, c.id).then((loaded) => {
        if (!loaded?.state || current !== c) return;
        const disk = hydrateProjectState(loaded.state);
        if (disk && disk.updatedAt > (c.autonomous?.updatedAt ?? 0)) {
          const normalized = disk.phase === 'running' || disk.phase === 'planning'
            ? { ...disk, phase: 'paused' as const }
            : disk;
          c.autonomous = { ...normalized, progressPath: loaded.progressPath };
          persist();
          renderProjectBar();
        } else if (loaded.progressPath && c.autonomous && !c.autonomous.progressPath) {
          c.autonomous.progressPath = loaded.progressPath;
          renderProjectBar();
        }
      }).catch(() => {});
    }
    if (c.video && panel.open && panel.tab === 'media') {
      const latest = videos.find((v) => v.chatId === c.id);
      if (latest && panel.video?.path !== latest.path) void mediaUrl(latest.path).then((url) => url && panel.playVideo({ ...latest, url, codec: latest.codec === 'vp9' ? 'VP9' : 'H.264' }, false));
    }
    if (!c.jobId && c.model && c.model !== ctx.modelId && ctx.plan.models.some((m) => m.id === c.model)) {
      ctx.modelId = c.model;
      store.save('model', c.model);
    }
    if (view !== 'chat') showView('chat');
    syncHud();
    renderAll();
    input.focus();
  }

  function syncHud() {
    if (crew.later(syncHud)) return;
    face();
    if (active && active.chat === current) {
      hudTtft.textContent = active.ttftText ?? '…';
      hudRate.textContent = active.rateText ?? '…';
      return;
    }
    const last = current ? [...current.messages].reverse().find((m) => m.role === 'assistant' && m.stats) : undefined;
    hudTtft.textContent = last?.stats ? `${fmt(last.stats.ttft_ms)} ms` : '—';
    hudRate.textContent = last?.stats ? `${fmt(last.stats.tok_s, 1)} tok/s` : '—';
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
      const status = h('p', { class: 'pcp-note' }, 'After you switch LocalMaxxer on in System Settings, come back and press Check again. Already on? Switch it off and on again.');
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
    if (!q || !hasQwen4()) {
      toast('PC Maxxer (Voice) needs Qwen 4. Download it in Settings → Models first.');
      return;
    }
    if (!qwenPicked()) {
      toast('PC Maxxer works with Qwen 4 only. Pick Qwen 4 first.');
      return;
    }
    const v = voiceVariant();
    if (v === 'off') {
      toast('Pick a voice model in Settings → Voice so you can talk to PC Maxxer.');
      openSettingsAt('voice');
      return;
    }
    const st = variantsOf('whisper').find((x) => x.variant === v);
    if (st?.status !== 'done') {
      fetchVoice(st, v);
      openSettingsAt('voice');
      return;
    }
    if (!(await microphones()).length) {
      toast(`No microphone was found on this ${PC}. Plug one in to use PC Maxxer (Voice).`);
      return;
    }
    if (answering() || imageRun) {
      toast('Wait for the current answer to finish first.');
      return;
    }
    const quickest = variantsOf('whisper').find((x) => x.variant === 'small')?.status === 'done' ? 'small' : v;
    const ok = await window.lmx.pcVoice({
      whisper: quickest,
      lang: store.load<string>('voiceLang', 'auto'),
      mic: store.load<string>('micId', 'default'),
      gen: { model: q.id, variant: variantOf(q.id) ?? undefined, context: Math.max(contextLen(), Math.min(PC_MIN_CTX, ctxMax())), turbo: turboOf(q.id), think_limit: THINK[thinkLimit()] },
    });
    if (!ok) toast('PC Maxxer (Voice) could not start. Is the engine running?');
  }
  window.addEventListener('lmx:pcvoice', () => void startVoicePc());
  window.addEventListener('lmx:update-now', (e) => {
    upd = (e as CustomEvent<import('./api.js').UpdateInfo>).detail;
    openSettingsAt('about');
    if (upd.asset && upd.installable && !updNow.stage) void install();
  });

  async function setChatPc(v: boolean) {
    if (v) {
      const q = pcModel();
      if (!(await pcAllowed(false))) return;
      if (!q || !hasQwen4()) {
        toast('PC Maxxer needs Qwen 4. Download it in Settings → Models first.');
        return;
      }
      if (!qwenPicked()) {
        toast('PC Maxxer works with Qwen 4 only. Pick Qwen 4 first.');
        return;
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
    draftSkills = [];
    if (view !== 'chat') showView('chat');
    syncHud();
    renderAll();
    input.focus();
  }

  function newVideo() {
    current = null;
    if (videoEngine === 'h3') {
      newClip();
      return;
    }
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
    if (current) {
      if (current.jobId && !chats.includes(current)) chats.unshift(current);
      return current;
    }
    const now = Date.now();
    const title = firstText.slice(0, 60) + (firstText.length > 60 ? '…' : '');
    const c: Chat = isVideoChat() && videoDraft
      ? { id: videoDraft.id, title, created: now, updated: now, model: model()?.id, messages: [], folder: videoDraft.folder, tools: true, video: true }
      : { id: newId('c'), title, created: now, updated: now, model: model()?.id, messages: [], folder: (toolsOn || autoModeOn) ? draftFolder ?? undefined : undefined, tools: toolsOn || autoModeOn, ...(autoModeOn ? { autoMode: true } : {}), ...(pcOn ? { pc: true } : {}), ...(draftSkills.length ? { skills: draftSkills } : {}) };
    videoDraft = null;
    draftSkills = [];
    chats.unshift(c);
    current = c;
    return c;
  }

  const naming = new Map<string, Chat>();
  function nameIt(m: any) {
    const c = naming.get(m.id);
    naming.delete(m.id);
    const text = String(m.text ?? '').trim();
    if (!c || c.named || !text) return;
    c.title = text;
    c.named = true;
    persist();
    renderChatList();
    if (c !== current) return;
    chatTitle.textContent = text;
    chatTitle.classList.remove('fresh');
    void chatTitle.offsetWidth;
    chatTitle.classList.add('fresh');
  }

  function touch(c: Chat) {
    c.updated = Date.now();
    chats = [c, ...chats.filter((x) => x !== c)];
  }

  input.addEventListener('input', () => {
    const m = model();
    if (m && haveModel() && !loadedId && !loading && !answering() && input.value.trim().length >= 2) loadModel(m.id);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  });
  sendBtn.addEventListener('click', () => (writingHere() ? stop() : void submit()));

  document.addEventListener('keydown', (e) => {
    if ((PC === 'Mac' ? e.metaKey : e.ctrlKey) && (e.key === 'k' || e.key === 'K')) {
      e.preventDefault();
      openSearch();
    } else if ((PC === 'Mac' ? e.metaKey : e.ctrlKey) && (e.key === 'b' || e.key === 'B')) {
      e.preventDefault();
      setCollapsed(!collapsed);
    } else if (e.key === 'Escape') {
      closePicker();
    }
  });

  const writingHere = (): boolean => !!active && (!active.chat || active.chat === current);
  function drawSend() {
    const busy = writingHere();
    if (sendBtn.classList.contains('busy') === busy) return;
    sendBtn.replaceChildren(icon(busy ? 'stop' : 'send', 18));
    sendBtn.classList.toggle('busy', busy);
    sendBtn.dataset.tip = busy ? 'Stop' : 'Send (Enter)';
  }

  async function submit() {
    const text = input.value.trim();
    if (!text && !pending.length) return;
    if (attaching) {
      toast('Still reading your files…');
      return;
    }
    face();
    if (active || current?.jobId && busyBot(current.jobId)) {
      toast('The AI is still answering. Wait for it, or press stop.');
      return;
    }
    if (imageRun) {
      toast('An image is being made. Wait for it, or stop it in the Image tab.');
      return;
    }
    const m = model();
    if (!m || !haveModel()) {
      toast(`Download ${short(m)} first — open Models to get it.`);
      return;
    }
    if (isPcChat()) {
      const q = pcModel();
      if (!(await pcAllowed(false))) return;
      if (!q || !isHere(q.id)) {
        toast('PC Maxxer needs Qwen 4. Download it in Settings → Models first.');
        return;
      }
      if (!qwenPicked()) {
        toast('PC Maxxer works with Qwen 4 only. Pick Qwen 4 first.');
        return;
      }
    }
    if (isVideoChat() && m.tools === false) {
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
    if (sees() && pending.some((f) => f.kind === 'image' && !f.error)) {
      const eyes = eyesOf(m.id);
      if (eyes && eyes.status !== 'done') {
        const on = running(eyes);
        if (!on) void window.lmx.download('start', eyes.model, eyes.variant);
        toast(on ? `Vision is still downloading: ${Math.floor((100 * eyes.done) / Math.max(1, eyes.total))}%` : `Vision is downloading first (${sizeWord(eyes.total)}). Send your picture again when it is done.`);
        return;
      }
    }
    if (!isVideoChat() && !isPcChat() && (chatTools() || chatAuto()) && m.tools !== false && !folderOf()) {
      toast('Choose a folder for the AI to work in first.');
      if (!(await pickFolder())) return;
    }
    userAt = Date.now();
    const files = pending;
    const chat = ensureChat(text || files.map((f) => f.name).join(', '));
    chat.messages.push(files.length ? { role: 'user', text, files } : { role: 'user', text });
    pending = [];
    renderAttach();
    input.value = '';
    if (chat.autoMode || chat.autonomous) {
      if (!chat.folder) chat.folder = folderOf() ?? undefined;
      void startAutonomousProject(chat, text);
    } else {
      run(chat);
    }
  }

  function editFrom(index: number) {
    if (active || !current) return;
    const m = current.messages[index];
    if (!m || m.role !== 'user') return;
    current.messages = current.messages.slice(0, index);
    unfold(current);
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
    unfold(current);
    run(current);
  }

  function unfold(chat: Chat) {
    if (!chat.summary || chat.messages.length >= (chat.summaryUpTo ?? 0)) return;
    chat.summary = chat.summaryUpTo = chat.summaryKeep = chat.summaryAsk = undefined;
    chat.ctxUsed = TOOL_ROOM + Math.round(charsOf(historyFor(chat)) * 0.3);
  }

  function historyFor(chat: Chat, upTo = chat.messages.length): EngineMsg[] {
    const from = chat.summary ? chat.summaryUpTo ?? 0 : 0;
    const out: EngineMsg[] = [];
    if (chat.summary) out.push({ role: 'system', content: summaryNote(chat.summary, chat.summaryAsk, chat.tools ?? toolsOn) }, ...(chat.summaryKeep ?? []));
    const asked = (x: Msg, content: string) => (x.ask ? `${content}\n\n${x.ask}` : content);
    for (const x of chat.messages.slice(from, upTo)) {
      if (x.role === 'assistant' && x.agent && x.steps?.length) out.push(...agentHistory(x.steps, x.text, x.notes));
      else if (x.role === 'user' && x.files?.length) {
        const fm = forModel(x.text, x.files, sees(), chat.tools ?? toolsOn);
        out.push(fm.images.length ? { role: 'user', content: asked(x, fm.content), images: fm.images } : { role: 'user', content: asked(x, fm.content) });
      } else if (x.text || x.role === 'user') out.push({ role: x.role, content: x.role === 'user' ? asked(x, x.text) : x.text });
    }
    return out;
  }

  const TOOL_ROOM = 1200;
  const modelFor = (opts: RunOpts, chat?: Chat) => {
    const m = (opts.model ? ctx.plan.models.find((x) => x.id === opts.model) : null) ?? (chat && !chat.video ? pickedModel() : model());
    return chat?.video && !canVideo(m) ? videoModel() ?? m : m;
  };
  const pcRun = (chat: Chat, m: ModelRec) => !chat.video && !!(chat.pc ?? pcOn) && hasQwen4() && /^qwen4/i.test(m.id);
  const roomFor = (chat: Chat, m: ModelRec) => (chat.video ? Math.max(contextLen(), Math.min(VIDEO_MIN_CTX, ctxMax())) : pcRun(chat, m) ? Math.max(contextLen(), Math.min(PC_MIN_CTX, ctxMax())) : Math.min(chat.ctx ?? store.load<number>('context', 32768), m.context_max ?? 32768));

  function requestFor(chat: Chat, m: ModelRec, id: string, list: EngineMsg[], opts: RunOpts) {
    const usePc = pcRun(chat, m);
    const useTools = usePc || ((opts.tools ?? chat.tools ?? toolsOn) && m.tools !== false);
    const messages = [...list];
    if (chat.video) messages.unshift({ role: 'system', content: videoNote(chat) });
    if (opts.skill?.note) messages.unshift({ role: 'system', content: opts.skill.note });
    if (opts.note && !usePc) messages.unshift({ role: 'system', content: opts.note });
    const used = chat.messages.some((x) => x.steps?.some((s) => s.t === 'tool' && s.name));
    return {
      type: 'generate', id, chat: chat.id, messages, effort: opts.thinking !== undefined ? (opts.thinking ? 'high' : 'off') : effort, model: m.id, context: roomFor(chat, m), variant: variantOf(m.id) ?? undefined, turbo: turboOf(m.id),
      think_limit: THINK[thinkLimit()], plain: !useTools, ...(opts.wrap ? { summary: true, max_tokens: 500 } : {}),
      agent: usePc ? { workspace: agentCfg?.workspace, bypass: true, pc: true, quiet: !!chat.jobId } : useTools ? { workspace: chat.folder ?? agentCfg?.workspace, allow: chat.allow ?? [], bypass: (opts.perm ?? permMode) === 'bypass', research: RESEARCH[research()], video: !!chat.video, bot: botRun?.chat === chat, browser: chat.jobId, skills: opts.skill?.dirs ?? [], used } : undefined,
    };
  }

  function crowded(chat: Chat, m: ModelRec): boolean {
    const last = chat.messages[chat.messages.length - 1];
    if (last?.role !== 'user' || chat.messages.length < 3 || pcRun(chat, m) || !chat.ctxUsed) return false;
    const extra = charsOf(historyFor(chat)) - charsOf(historyFor(chat, chat.messages.length - 1));
    const room = roomFor(chat, m);
    return chat.ctxUsed + extra * 0.3 > room - Math.min(room / 6, 1800) - Math.max(600, room * 0.08);
  }

  function run(chat: Chat, opts: RunOpts = {}) {
    const bot = chat.jobId ? jobs.find((b) => b.id === chat.jobId) : undefined;
    if (bot) opts = { thinking: bot.thinking, perm: 'bypass', tools: true, model: botModel(bot)?.id, ...opts };
    if (bot && opts.note === undefined) {
      const own = botRun?.chat === chat;
      const baton = own && cycleRun?.baton ? cycleRun.baton : undefined;
      void (bot.skill ? window.lmx.skillRaw(bot.skill) : Promise.resolve(null)).then(crew.mine((skill: string | null) => {
        if (!active && (!own || botRun?.chat === chat)) run(chat, { ...opts, note: botNote(bot, skill, baton) });
      }));
      return;
    }
    if (!bot && chat.autonomous && (chat.autonomous.phase === 'running' || chat.autonomous.phase === 'planning') && opts.note === undefined) {
      opts = {
        ...opts,
        tools: true,
        note: chat.autonomous.phase === 'running'
          ? buildStageSystemNote(chat.autonomous)
          : buildPlanningSystemNote(chat.autonomous, null),
      };
    }
    const m = modelFor(opts, chat);
    if (!m || !isHere(m.id)) {
      if (botRun?.chat === chat) jobFinished(chat, { role: 'assistant', text: 'The model is not on this ' + PC + ' any more.' }, 'error');
      return;
    }
    if (chat.skills?.length && !opts.skill && !chat.video && !chat.jobId && !(chat.pc ?? pcOn)) {
      void skillMenu.use(chat.skills, (opts.tools ?? chat.tools ?? toolsOn) && m.tools !== false).then(crew.mine((skill: NonNullable<RunOpts['skill']> & { left: string[] }) => {
        if (skill.left.length) toast(`${skill.left.join(', ')} ${skill.left.length === 1 ? 'is' : 'are'} too long for this chat's context, so the AI did not get ${skill.left.length === 1 ? 'it' : 'them'}. Turn tools on or pick a bigger context.`);
        if (!active) run(chat, { ...opts, skill });
      }));
      return;
    }
    const refs = chat.messages.flatMap((x) => x.files ?? []);
    if (filesMissing(refs)) {
      void prefetch(refs).then(crew.mine(() => run(chat, opts)));
      return;
    }
    if (!opts.hops && crowded(chat, m) && compact(chat, 'answer', opts)) return;
    const usePc = pcRun(chat, m);
    const useTools = usePc || ((opts.tools ?? chat.tools ?? toolsOn) && m.tools !== false);
    chat.model = chat.model ?? m.id;
    if (chat.video) {
      chat.vfmt = chat.vfmt ?? store.load<string>('videoFormat', 'tiktok');
      chat.vlen = chat.vlen ?? store.load<string>('videoLength', '5');
      chat.voice = chat.voice ?? store.load<string>('videoVoice', 'off');
      chat.vsound = chat.vsound ?? store.load<string>('videoSound', 'on');
      const wish = videoWish([...chat.messages].reverse().find((x) => x.role === 'user')?.text ?? '');
      chat.vfmt = wish.fmt ?? chat.vfmt;
      chat.vlen = wish.len ?? chat.vlen;
      if (chat === current && (wish.fmt || wish.len)) renderControls();
      void window.lmx.videoPrefs({ fmt: chat.vfmt, len: chat.vlen, sound: chat.vsound, voice: voiceReady() ? chat.voice : 'off' });
    }
    const reply: Msg = useTools ? { role: 'assistant', text: '', agent: true, steps: [], at: Date.now() } : { role: 'assistant', text: '', at: Date.now() };
    if (opts.skill?.names.length) {
      const seen = new Set(chat.messages.flatMap((x) => x.skills ?? []));
      reply.skills = opts.skill.names.map((s) => s.name);
      reply.steps?.push(...opts.skill.names.filter((s) => !seen.has(s.name)).map((s): Step => ({ t: 'tool', turn: 0, call: `skill:${s.id}`, kind: 'skill', label: s.name, status: 'done', args: { skill: s.id } })));
    }
    reply.live = true;
    chat.messages.push(reply);
    touch(chat);
    persist();
    if (loadedId !== m.id) loading = true;
    renderAll();
    const el = chat === current ? msgs.querySelector<HTMLElement>(`[data-i="${chat.messages.length - 1}"]`) : null;
    const body = (el?.querySelector('.agent-steps, .md') as HTMLElement | null) ?? h('div', { class: reply.agent ? 'agent-steps' : 'md' });
    body.classList.add('streaming');
    const id = newId('g');
    active = { id, msg: reply, body, sentAt: performance.now(), firstAt: null, tokens: 0, thinkAt: null, kind: 'chat', turn: 0, chat, opts };
    if (chat.video && sideMode === 'video') renderChatList();
    syncHud();
    pausing(true);
    renderControls();
    renderProjectBar();
    const name = !chat.named && !chat.jobId && !opts.hops && chat.messages.filter((x) => x.role === 'user').length === 1;
    if (name) naming.set(id, chat);
    whenFree(crew.mine(() => send({ ...requestFor(chat, m, id, historyFor(chat, chat.messages.indexOf(reply)), opts), fold: !usePc, ...(name ? { name } : {}) })), id);
  }

  function saveAutonomousToDisk(chat: Chat): Promise<void> {
    if (!chat.autonomous || !chat.folder) return Promise.resolve();
    const md = renderProgressMarkdown(chat.autonomous);
    return window.lmx.projectSaveState(chat.folder, chat.id, chat.autonomous, md).then((res) => {
      if (res?.ok && res.progressPath && chat.autonomous) {
        chat.autonomous.progressPath = res.progressPath;
      }
    }).catch(() => {});
  }

  function rolloverAutonomousStage(chat: Chat, opts: RunOpts, previousStage?: ProjectStage | null) {
    if (!chat.autonomous) return;
    const summary = buildStageRolloverSummary(chat.autonomous, previousStage);
    chat.autonomous.totalRollovers += 1;
    chat.autonomous.updatedAt = Date.now();
    chat.summary = summary;
    chat.summaryUpTo = chat.messages.length;
    chat.summaryKeep = [];
    chat.summaryAsk = undefined;
    chat.ctxUsed = TOOL_ROOM + Math.round(summary.length * 0.3);
    chat.messages.push({ role: 'user', text: buildStageStartPrompt(chat.autonomous, previousStage), auto: true });
    persist();
    void saveAutonomousToDisk(chat).then(() => {
      renderAll();
      run(chat, { ...opts, hops: 0, noProgressHops: 0, note: undefined });
    });
  }

  async function startAutonomousProject(chat: Chat, userPrompt: string) {
    chat.tools = true;
    chat.autoMode = true;
    if (!chat.folder) chat.folder = folderOf() ?? agentCfg?.workspace ?? undefined;
    void window.lmx.keepAwake(true);

    const existing = chat.autonomous;
    if (existing && existing.phase !== 'done') {
      if (userPrompt.trim()) {
        existing.decisions = [...existing.decisions, `User guidance: ${userPrompt.trim().slice(0, 240)}`].slice(-40);
      }
      existing.stageNoProgressTurns = 0;
      existing.phase = existing.stages.length ? 'running' : 'planning';
      existing.lastNote = undefined;
      existing.updatedAt = Date.now();
      persist();
      await saveAutonomousToDisk(chat);
      renderProjectBar();
      const m = modelFor({ tools: true }, chat);
      const room = m ? roomFor(chat, m) : contextLen();
      const frac = (chat.ctxUsed ?? 0) / Math.max(1, room);
      if (existing.phase === 'running' && frac >= MID_STAGE_COMPACT_CTX_FRAC) {
        existing.totalRollovers += 1;
        const cur = activeStage(existing);
        if (cur) cur.rollovers += 1;
        void saveAutonomousToDisk(chat);
        if (compact(chat, 'go on', { tools: true, hops: 0, noProgressHops: 0 })) return;
      }
      run(chat, { tools: true });
      return;
    }

    const planFile = extractExplicitPlanFile(userPrompt);
    let state = createInitialProjectState(chat.id, userPrompt, planFile);
    chat.autonomous = state;
    persist();
    renderProjectBar();

    const promptStages = extractStagesFromMarkdown(userPrompt);
    if (promptStages.length >= 2) {
      state = setProjectStages(
        { ...state, goal: summarizePlanGoal(userPrompt) },
        promptStages,
        [`Loaded ${promptStages.length} stages directly from the user prompt`],
      );
      chat.autonomous = state;
      persist();
      await saveAutonomousToDisk(chat);
      renderProjectBar();
      run(chat, { tools: true });
      return;
    }

    const brief = chat.folder ? await window.lmx.projectWorkspaceBrief(chat.folder, planFile).catch(() => null) : null;
    if (chat.autonomous !== state) return;

    const explicitNote = planFile
      ? brief?.notes.find((n) => n.file.toLowerCase() === planFile.toLowerCase())
      : /\bplan\b/i.test(userPrompt)
        ? brief?.notes.find((n) => /^(?:plan|roadmap)\.md$/i.test(n.file))
        : undefined;
    const prePlanned = explicitNote ? extractStagesFromMarkdown(explicitNote.text) : [];
    if (prePlanned.length >= 2) {
      state = setProjectStages(state, prePlanned, [`Loaded ${prePlanned.length} stages from ${explicitNote!.file}`]);
      chat.autonomous = state;
      persist();
      await saveAutonomousToDisk(chat);
      renderProjectBar();
      run(chat, { tools: true });
      return;
    }

    await saveAutonomousToDisk(chat);
    renderProjectBar();
    run(chat, { tools: true, note: buildPlanningSystemNote(state, brief) });
  }

  function resumeAutonomousProject(chat: Chat) {
    if (!chat.autonomous || active) return;
    chat.tools = true;
    chat.autoMode = true;
    chat.autonomous.stageNoProgressTurns = 0;
    chat.autonomous.phase = chat.autonomous.stages.length ? 'running' : 'planning';
    chat.autonomous.lastNote = undefined;
    chat.autonomous.updatedAt = Date.now();
    const cur = activeStage(chat.autonomous);
    chat.messages.push({
      role: 'user',
      auto: true,
      text: cur
        ? `Resume autonomous project on stage ${cur.id}: ${cur.title}. Check \`.localmaxxer/PROGRESS.md\` if needed, continue using tools immediately, and emit <stage_handoff> when ${cur.id} is verified complete.`
        : 'Resume autonomous project planning, inspect the workspace, and output <project_plan> JSON.',
    });
    void window.lmx.keepAwake(true);
    persist();
    void saveAutonomousToDisk(chat);
    renderAll();
    const m = modelFor({ tools: true }, chat);
    const room = m ? roomFor(chat, m) : contextLen();
    if (chat.autonomous.phase === 'running' && (chat.ctxUsed ?? 0) / Math.max(1, room) >= MID_STAGE_COMPACT_CTX_FRAC) {
      chat.autonomous.totalRollovers += 1;
      if (cur) cur.rollovers += 1;
      void saveAutonomousToDisk(chat);
      if (compact(chat, 'go on', { tools: true, hops: 0, noProgressHops: 0 })) return;
    }
    run(chat, { tools: true });
  }

  function pauseAutonomousProject(chat: Chat) {
    if (!chat.autonomous) return;
    chat.autonomous.phase = 'paused';
    chat.autonomous.lastNote = 'Paused by user.';
    chat.autonomous.updatedAt = Date.now();
    void saveAutonomousToDisk(chat);
    void window.lmx.keepAwake(false);
    persist();
    if (active && active.chat === chat) stop();
    else renderAll();
  }

  function onAutonomousTurnDone(chat: Chat, msg: Msg, ran: RunOpts, capturedText?: string): boolean {
    const state = chat.autonomous;
    if (!state || (state.phase !== 'planning' && state.phase !== 'running')) return false;
    const list = msg.steps ?? [];
    const tail = list.slice(list.map((s) => s.t).lastIndexOf('tool') + 1).filter((s) => s.t === 'text' && s.text?.trim());
    const said = (capturedText?.trim() || (tail.length ? tail.map((s) => s.text!).join('\n') : msg.text)).trim();
    const harvest = harvestStepProgress(list);
    const m = modelFor(ran, chat);
    const room = m ? roomFor(chat, m) : contextLen();
    const ctxFrac = (chat.ctxUsed ?? 0) / Math.max(1, room);

    if (state.phase === 'planning') {
      const fromTail = parseProjectPlan(said);
      const fromFull = fromTail.stages.length ? fromTail : parseProjectPlan(msg.text);
      const planCardStages = !fromFull.stages.length && (msg.plan?.items?.length ?? 0) >= 2
        ? msg.plan!.items.map((title) => ({ title, objective: title }))
        : [];
      const stages = fromFull.stages.length ? fromFull.stages : planCardStages;
      const facts = fromFull.facts;
      if (stages.length > 0) {
        let nextState = setProjectStages(state, stages, facts);
        nextState = applyStepHarvestToProject(nextState, harvest);
        chat.autonomous = nextState;
        persist();
        void saveAutonomousToDisk(chat);
        if (nextState.phase === 'done') {
          void window.lmx.keepAwake(false);
          renderAll();
          return false;
        }
        if (ctxFrac >= STAGE_ROLLOVER_CTX_FRAC) {
          rolloverAutonomousStage(chat, { ...ran, tools: true }, null);
        } else {
          chat.messages.push({ role: 'user', text: buildStageStartPrompt(nextState, null), auto: true });
          persist();
          renderAll();
          run(chat, { ...ran, tools: true, hops: 0, noProgressHops: 0, note: undefined });
        }
        return true;
      }

      const q = explicitQuestionIn(said);
      if (q) {
        state.phase = 'waiting_user';
        state.lastNote = q;
        state.updatedAt = Date.now();
        void saveAutonomousToDisk(chat);
        void window.lmx.keepAwake(false);
        persist();
        renderAll();
        return false;
      }

      state.stageNoProgressTurns += 1;
      if (state.stageNoProgressTurns >= 2) {
        let nextState = setProjectStages(state, [{ title: 'Execute and verify project', objective: state.goal, verification: 'Verify all deliverables and outputs with real tools.' }], harvest.shellFacts);
        nextState = applyStepHarvestToProject(nextState, harvest);
        chat.autonomous = nextState;
        persist();
        void saveAutonomousToDisk(chat);
        chat.messages.push({ role: 'user', text: buildStageStartPrompt(nextState, null), auto: true });
        renderAll();
        run(chat, { ...ran, tools: true, hops: 0, noProgressHops: 0, note: undefined });
        return true;
      }

      chat.messages.push({
        role: 'user',
        auto: true,
        text: 'Output the concrete multi-stage roadmap now inside a `<project_plan>{"stages":[{"title":"...","objective":"...","verification":"..."}],"facts":[...]}</project_plan>` block so execution of Stage 1 can start immediately.',
      });
      persist();
      renderAll();
      run(chat, { ...ran, tools: true, note: buildPlanningSystemNote(state, null) });
      return true;
    }

    const handoff = parseStageHandoff(said);
    const curBefore = activeStage(state);
    const decision = decideAutonomousNext(state, { text: said, handoff, harvest, ctxFrac });

    const bumpAttempts = (st: ProjectState): ProjectState => ({
      ...st,
      stages: st.stages.map((s, idx) => (idx === st.activeIndex ? { ...s, attempts: s.attempts + 1 } : s)),
    });

    if (decision.action === 'wait_user') {
      chat.autonomous = { ...applyStepHarvestToProject(bumpAttempts(state), harvest), phase: 'waiting_user', lastNote: decision.reason, updatedAt: Date.now() };
      void saveAutonomousToDisk(chat);
      void window.lmx.keepAwake(false);
      persist();
      renderAll();
      return false;
    }

    if (decision.action === 'blocked') {
      chat.autonomous = handoff
        ? applyHandoffToProject(bumpAttempts(state), handoff, harvest)
        : { ...applyStepHarvestToProject(bumpAttempts(state), harvest), phase: 'blocked', lastNote: decision.reason, updatedAt: Date.now() };
      chat.autonomous.phase = 'blocked';
      chat.autonomous.lastNote = decision.reason;
      void saveAutonomousToDisk(chat);
      void window.lmx.keepAwake(false);
      persist();
      renderAll();
      return false;
    }

    if (decision.action === 'pause_stagnated') {
      chat.autonomous = { ...applyStepHarvestToProject(bumpAttempts(state), harvest), phase: 'paused', lastNote: decision.reason, updatedAt: Date.now() };
      void saveAutonomousToDisk(chat);
      void window.lmx.keepAwake(false);
      persist();
      renderAll();
      return false;
    }

    if (decision.action === 'complete_project') {
      const updated = handoff
        ? applyHandoffToProject(bumpAttempts(state), handoff, harvest)
        : applyStepHarvestToProject(bumpAttempts(state), harvest);
      updated.phase = 'done';
      updated.lastNote = 'All stages completed and verified.';
      updated.updatedAt = Date.now();
      chat.autonomous = updated;
      void saveAutonomousToDisk(chat);
      void window.lmx.keepAwake(false);
      persist();
      toast('Autonomous project completed!');
      renderAll();
      return false;
    }

    if (decision.action === 'advance_stage') {
      const updated = handoff
        ? applyHandoffToProject(bumpAttempts(state), handoff, harvest)
        : applyStepHarvestToProject(bumpAttempts(state), harvest);
      const finishedStage = curBefore ? updated.stages.find((s) => s.id === curBefore.id) ?? curBefore : null;
      chat.autonomous = updated;
      persist();
      if (decision.rollover) {
        rolloverAutonomousStage(chat, { ...ran, tools: true }, finishedStage);
      } else {
        void saveAutonomousToDisk(chat);
        chat.messages.push({ role: 'user', text: buildStageStartPrompt(updated, finishedStage), auto: true });
        persist();
        renderAll();
        run(chat, { ...ran, tools: true, hops: 0, noProgressHops: 0, note: undefined });
      }
      return true;
    }

    const madeProgress = harvest.meaningfulTools > 0 || harvest.editedFiles.length > 0 || (handoff?.facts.length ?? 0) > 0 || (handoff?.artifacts.length ?? 0) > 0;
    const updated = handoff
      ? applyHandoffToProject(bumpAttempts(state), { ...handoff, status: 'continue' }, harvest)
      : applyStepHarvestToProject(bumpAttempts(state), harvest);
    updated.stageNoProgressTurns = madeProgress ? 0 : state.stageNoProgressTurns + 1;
    chat.autonomous = updated;
    persist();
    void saveAutonomousToDisk(chat);

    if (decision.action === 'compact_and_continue') {
      updated.totalRollovers += 1;
      const cur = activeStage(updated);
      if (cur) cur.rollovers += 1;
      void saveAutonomousToDisk(chat);
      if (compact(chat, 'go on', { ...ran, tools: true, hops: (ran.hops ?? 0) + 1, noProgressHops: 0, note: undefined })) {
        return true;
      }
    }

    chat.messages.push({ role: 'user', text: decision.prompt || GO_ON_TOOLS, auto: true });
    persist();
    renderAll();
    run(chat, { ...ran, tools: true, note: undefined });
    return true;
  }

  function renderProjectBar() {
    if (crew.later(renderProjectBar)) return;
    const c = current;
    const st = c && !c.jobId && !c.video && !c.pc ? c.autonomous : undefined;
    if (!st) {
      projectBar.classList.add('hidden');
      return;
    }
    projectBar.classList.remove('hidden');
    const busy = !!active && active.chat === c;
    const doneCount = st.stages.filter((s) => s.status === 'done').length;
    const cur = activeStage(st);
    const expanded = projectOpen.has(c!.id);

    const statusIcon = busy || st.phase === 'running' || st.phase === 'planning'
      ? h('span', { class: 'spinner-sm' })
      : st.phase === 'done'
        ? icon('check', 15)
        : st.phase === 'waiting_user'
          ? icon('info', 15)
          : icon('pause', 15);

    const headline = st.phase === 'planning'
      ? 'Planning project stages…'
      : st.phase === 'done'
        ? `Project complete · ${doneCount}/${st.stages.length} stages`
        : st.phase === 'waiting_user'
          ? `Waiting for your input${cur ? ` · ${cur.id}: ${cur.title}` : ''}`
          : st.phase === 'blocked'
            ? `Blocked${cur ? ` on ${cur.id}: ${cur.title}` : ''}`
            : st.phase === 'paused'
              ? `Paused · ${cur ? `${cur.id}/${st.stages.length}: ${cur.title}` : `${doneCount}/${st.stages.length} done`}`
              : cur
                ? `${cur.id}/${st.stages.length} · ${cur.title}`
                : `Working · ${doneCount}/${st.stages.length} stages`;

    const metaParts: string[] = [];
    if (st.stages.length) metaParts.push(`${doneCount}/${st.stages.length} done`);
    if (st.totalRollovers > 0) metaParts.push(`${st.totalRollovers} rollover${st.totalRollovers === 1 ? '' : 's'}`);
    if (st.facts.length > 0) metaParts.push(`${st.facts.length} facts saved`);

    const head = h('div', { class: 'project-bar-head' },
      h('span', { class: `project-bar-ic ${st.phase}` }, statusIcon),
      h('div', { class: 'project-bar-text' },
        h('div', { class: 'project-bar-title', title: headline }, headline),
        st.lastNote && (st.phase === 'paused' || st.phase === 'blocked' || st.phase === 'waiting_user')
          ? h('div', { class: 'project-bar-sub' }, st.lastNote)
          : metaParts.length
            ? h('div', { class: 'project-bar-sub' }, metaParts.join(' · '))
            : null,
      ),
      h('div', { class: 'project-bar-acts' },
        st.stages.length
          ? h('button', {
              class: 'btn btn-sm btn-ghost',
              type: 'button',
              onclick: () => {
                if (projectOpen.has(c!.id)) projectOpen.delete(c!.id);
                else projectOpen.add(c!.id);
                renderProjectBar();
              },
            }, icon('lines', 13), expanded ? 'Hide stages' : `Stages (${st.stages.length})`)
          : null,
        st.progressPath
          ? h('button', {
              class: 'btn btn-sm btn-ghost',
              type: 'button',
              title: st.progressPath,
              onclick: () => void window.lmx.showItem(st.progressPath!),
            }, icon('doc', 13), 'PROGRESS.md')
          : null,
        busy || st.phase === 'running' || st.phase === 'planning'
          ? h('button', { class: 'btn btn-sm btn-ghost', type: 'button', onclick: () => c && pauseAutonomousProject(c) }, icon('pause', 13), 'Pause')
          : st.phase !== 'done'
            ? h('button', { class: 'btn btn-sm btn-primary', type: 'button', disabled: !!active, onclick: () => c && resumeAutonomousProject(c) }, icon('play', 13), 'Resume')
            : null,
      ),
    );

    const listEl = expanded && st.stages.length
      ? h('ol', { class: 'project-stages' }, ...st.stages.map((s) =>
          h('li', { class: `project-stage ${s.status}` },
            h('span', { class: 'ps-badge' }, s.status === 'done' ? icon('check', 12) : s.status === 'active' ? (busy ? h('span', { class: 'spinner-xs' }) : icon('play', 11)) : s.status === 'blocked' ? icon('alert', 12) : h('span', { class: 'ps-dot' })),
            h('div', { class: 'ps-body' },
              h('div', { class: 'ps-title' }, h('b', null, s.id), ' ', s.title),
              s.summary ? h('div', { class: 'ps-note' }, s.summary) : s.objective && s.objective !== s.title ? h('div', { class: 'ps-note' }, s.objective) : null,
            ),
          )))
      : null;

    projectBar.replaceChildren(head, ...(listEl ? [listEl] : []));
  }

  function goOn(chat: Chat, msg: Msg, opts: RunOpts): boolean {
    const m = modelFor(opts, chat);
    if (!m || pcRun(chat, m)) return false;
    const hops = opts.hops ?? 0;
    if (opts.wrap) return false;
    const steps = msg.steps ?? [];
    const did = msg.text.trim().length > 120 || steps.some((s) => s.t === 'tool' && s.name);
    const moved = msg.text.trim().length > 200 || steps.some((s) => s.t === 'tool' && s.status === 'done' && s.kind !== 'skill');
    const noProgressHops = moved ? 0 : (opts.noProgressHops ?? 0) + 1;
    const isAuto = !!chat.autonomous && (chat.autonomous.phase === 'running' || chat.autonomous.phase === 'planning');
    const maxHops = isAuto ? 24 : 40;
    if (isAuto && chat.autonomous) {
      const harvest = harvestStepProgress(steps);
      chat.autonomous = applyStepHarvestToProject(chat.autonomous, harvest);
      chat.autonomous.totalRollovers += 1;
      const cur = activeStage(chat.autonomous);
      if (cur) cur.rollovers += 1;
      void saveAutonomousToDisk(chat);
      renderProjectBar();
    }
    if (did && hops < maxHops) {
      const shouldWrap = !isAuto && noProgressHops >= 3;
      return compact(chat, shouldWrap ? 'wrap up' : 'go on', { ...opts, hops, noProgressHops });
    }
    if (hops || chat.messages.length < 3) {
      if (!msg.text.trim() && !msg.steps?.length) msg.text = `⚠ This does not fit in a context of ${ctxLabel(roomFor(chat, m))} tokens. Pick a longer context under the message box, or send less at once.`;
      return false;
    }
    chat.messages.pop();
    return compact(chat, 'answer', opts);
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
    if (m.type === 'plan_ask') {
      const list = a.chat?.messages ?? [];
      const mine = [...list].reverse().find((x) => x.role === 'user');
      if (mine) mine.ask = m.note;
      if (m.plan) {
        a.msg.plan = { items: [], at: 0, asking: true, turn: a.turn };
        scheduleRender();
      }
      return;
    }
    if (m.type === 'muse') {
      a.msg.muse = true;
      if (m.plan) a.msg.plan = { items: [], at: 0, asking: true, turn: a.turn };
      scheduleRender();
      return;
    }
    if (m.type === 'plan') {
      const at = Number(m.at) || 0;
      a.msg.plan = moved(a.msg.plan, m.items ?? [], at, !!m.over, a.turn);
      scheduleRender();
      return;
    }
    if (m.type === 'tool_prep') {
      countTokens(Number(m.count) || 0);
      if (m.state === 'start') st.push({ t: 'tool', turn: a.turn, status: 'prep', ...(m.name ? { name: m.name } : {}) });
      else if (m.state === 'progress') {
        const p = [...st].reverse().find((s) => s.status === 'prep');
        if (p) {
          p.chars = m.chars;
          if (m.name) p.name = m.name;
          if (typeof m.delta === 'string') p.live = m.redo ? m.delta : (p.live ?? '') + m.delta;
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
        if (botRun && botRun.chat === a.chat) tellUser(botRun.bot, `May I do this? ${stepTitle(s)}`, true);
      }
    } else if (m.type === 'tool_start') {
      const s = find();
      if (s && s.status !== 'question') s.status = 'running';
    } else if (m.type === 'tool_question') {
      const s = find();
      if (s) {
        s.status = 'question';
        s.question = m.question;
        if (botRun && botRun.chat === a.chat) tellUser(botRun.bot, String(m.question ?? ''), true);
      }
    } else if (m.type === 'tool_result') {
      const s = find();
      const mine = s?.name === 'browser' && /^(open|newtab)$/i.test(s.args?.action ?? '') && /^(file:|(https?:\/\/)?(localhost|127\.0\.0\.1)\b)|\.html?$/i.test(s.args?.url ?? '');
      if (m.ok && mine && a.chat === current && !a.chat?.jobId && view === 'chat') panel.show('browser');
      if (s) Object.assign(s, { status: m.denied ? 'denied' : m.ok ? 'done' : 'error', title: m.title, detail: m.detail, model: m.model, path: m.path ?? s.path ?? undefined, added: m.added, removed: m.removed, ms: m.ms, pct: undefined });
      renderTasks();
      if (s?.kind === 'video') renderSideTabs();
    } else if (m.type === 'tool_model') {
      const s = find();
      if (s) s.model = m.model;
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
      if (m.retry) {
        const said = st.filter((s) => s.t === 'text' && s.turn === a.turn).map((s) => s.text ?? '').join('');
        const auto = a.chat?.autonomous;
        const captured = auto && !a.handoffCaptured && (
          (auto.phase === 'running' && (() => {
            const h = parseStageHandoff(said);
            return !!h && (h.status === 'done' || h.status === 'blocked');
          })()) ||
          (auto.phase === 'planning' && parseProjectPlan(said).stages.length > 0)
        );
        if (captured) {
          a.handoffCaptured = said;
          send({ type: 'cancel', id: a.id });
          a.turn += 1;
          a.msg.muse = undefined;
          if (a.msg.plan?.asking) a.msg.plan = undefined;
          a.lastAt = undefined;
          scheduleRender();
          return;
        }
        if (!m.keep) a.msg.steps = (a.msg.steps ?? []).filter((s) => s.t !== 'text' || s.turn !== a.turn);
        if (!m.keep && said && a.msg.text.endsWith(said)) a.msg.text = a.msg.text.slice(0, -said.length);
        if (typeof m.note === 'string') (a.msg.notes ??= []).push({ turn: a.turn, said: said.trim(), note: m.note });
        if (m.keep && said) {
          const lead = splitPlan(said).lead || (a.msg.plan?.items.length ? '' : said.trim());
          const own = (a.msg.steps ?? []).filter((s) => s.t === 'text' && s.turn === a.turn);
          own.forEach((s, i) => { s.text = i ? '' : lead; });
          if (a.msg.text.endsWith(said)) a.msg.text = `${a.msg.text.slice(0, -said.length)}${lead}\n\n`;
        }
      }
      a.turn += 1;
      a.msg.muse = undefined;
      if (a.msg.plan?.asking) a.msg.plan = undefined;
      a.lastAt = undefined;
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
        const live = crew.find((s) => s.active?.msg === m)?.s.active;
        const at = m.at ?? c.updated;
        if (!live && at < cleared) return;
        const prompt = [...c.messages.slice(0, i)].reverse().find((x) => x.role === 'user' && !x.auto)?.text ?? c.title;
        const steps: TaskStep[] = tools.map((s) => ({
          title: stepSummary(s),
          name: s.name,
          kind: s.kind ?? 'other',
          status: s.status ?? 'done',
          added: s.added,
          removed: s.removed,
          path: s.path ?? s.args?.path,
          command: s.args?.command,
          detail: s.detail?.trim() ? s.detail : s.kind === 'edit' ? s.args?.content ?? s.args?.new ?? '' : s.model ?? '',
          diff: s.kind === 'edit' && !!s.detail?.trim() && s.status !== 'error',
        }));
        out.push({
          id: live ? live.id : `${c.id}:${i}`,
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
    if (crew.later(renderTasks)) return;
    const running = crew.all().filter((x) => x.s.active?.msg.steps && toolSteps(x.s.active.msg).length).length + Array.from(tasks.values()).filter((t) => t.state === 'running').length;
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
          out.push({ key: s.call, command: cliOf(s), output: clipLines(body.trim(), isEdit ? 40 : s.kind === 'web' ? 14 : 12), status: s.status ?? 'done', footer: `${s.title ?? state}${delta}${secs}`, kind: s.kind, name: s.name, path: s.path ?? s.args?.path, diff: isEdit && s.status !== 'error' });
          continue;
        }
        const cmd = s.args?.command ?? '';
        const bg = /running in the background as (\S+?)\)/.exec(s.detail ?? '')?.[1];
        let body = s.detail ?? '';
        if (cmd && body.startsWith(`\$ ${cmd}`)) body = body.slice(cmd.length + 2).replace(/^\n/, '');
        else if (body.startsWith('$ ')) body = body.slice(body.indexOf('\n') + 1 || body.length);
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

  function countTokens(n: number) {
    const a = active;
    if (!a || n <= 0) return;
    const now = performance.now();
    if (a.firstAt === null) {
      a.firstAt = now;
      a.ttftText = `${fmt(now - a.sentAt)} ms`;
      syncHud();
    }
    if (a.lastAt !== undefined) {
      a.genMs = (a.genMs ?? 0) + (now - a.lastAt);
      a.genTokens = (a.genTokens ?? 0) + n;
    }
    a.lastAt = now;
    a.tokens += n;
    a.turnTokens = (a.turnTokens ?? 0) + n;
    if (a.chat && a.promptTokens !== undefined) {
      a.chat.ctxUsed = a.promptTokens + a.turnTokens;
      if (now - (a.meterAt ?? 0) > 250) {
        a.meterAt = now;
        if (a.chat === current) {
          renderMeter();
          panel.renderIf('context');
        }
      }
    }
    if ((a.genMs ?? 0) > 150) {
      a.rateText = `${fmt(((a.genTokens ?? 0) * 1000) / a.genMs!, (a.genTokens ?? 0) * 1000 < a.genMs! * 20 ? 1 : 0)} tok/s`;
      syncHud();
    }
  }

  const panel = createPanel({
    tasks: taskList,
    terminal: terminalEntries,
    context: contextInfo,
    taskOutput: (id) => taskOut.get(id),
    fetchOutput: (id) => send({ type: 'task_output', id, task: id }),
    stopTask: (t) => {
      if (t.kind === 'shell') send({ type: 'task_stop', id: t.id, task: t.id });
      else {
        const x = crew.find((s) => s.active?.id === t.id);
        if (x) crew.within(x, stop);
      }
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
  let offBy = 0;
  function isJobRunning(j: Bot): boolean {
    return !!crew.find((s) => s.active?.chat?.jobId === j.id) || imageRun?.jobId === j.id;
  }

  const work = (): Work[] => [
    ...crew.all().filter((x) => x.s.botRun || x.s.cycleRun).map(({ s }): Work => {
      const step = s.active?.msg.steps?.filter((t) => t.t === 'tool').pop();
      const asks = step?.status === 'question' || step?.status === 'ask';
      const fresh = !!s.active && s.active.promptTokens === undefined;
      return { bot: s.botRun?.bot.id ?? null, cycle: s.cycleRun?.cycle.id ?? null, step: s.cycleRun?.step ?? -1, asks, doing: !s.botRun ? '' : asks ? 'Needs your answer' : s.active?.waits ? 'Waits for the other model' : fresh && loading ? 'Loading the model' : step && step.status !== 'done' ? stepTitle(step) : s.active?.msg.text ? 'Writing the report' : 'Thinking' };
    }),
    ...(imageRun?.jobId ? [{ bot: imageRun.jobId, cycle: null, step: -1, asks: false, doing: 'Making an image' }] : []),
  ];
  const DOING: Record<string, string> = { browser: 'Browsing', read: 'Reading', write: 'Writing a file', edit: 'Editing a file', find: 'Searching files', shell: 'Running a command', ask: 'Writing a question', video: 'Making a video', computer: 'Using your PC' };
  const stepTitle = (s: Step): string => String(s.title ?? s.label ?? DOING[s.name ?? ''] ?? 'Working').slice(0, 48);

  const botChat = (b: Bot): Chat => {
    const had = chats.find((c) => c.jobId === b.id);
    if (had) return had;
    const now = Date.now();
    return { id: newId('c'), title: b.name, named: true, created: now, updated: now, messages: [], folder: b.folder, jobId: b.id, tools: true };
  };
  const wipeBot = (b: Bot) => {
    const old = chats.filter((c) => c.jobId === b.id);
    if (!old.length) return;
    dropFiles(old.flatMap((c) => c.messages.flatMap((x) => x.files ?? [])));
    chats = chats.filter((c) => c.jobId !== b.id);
    if (current && old.includes(current)) current = null;
  };
  const maxx = createMaxxBot({
    bots: () => jobs,
    cycles: () => cycles,
    work,
    save: () => {
      saveJobs();
      store.save('cycles', cycles);
    },
    blankBot: () => newBot(newId('j'), null, jobs, jobModel('agent')?.id),
    blankCycle: () => newCycle(newId('y'), cycles),
    putBot,
    putCycle,
    removeBot: (b) => {
      if (busyBot(b.id)) stopWork(b.id);
      wipeBot(b);
      void window.lmx.browserDrop(b.id);
      jobs = jobs.filter((x) => x !== b);
      for (const c of cycles) c.steps = c.steps.filter((s) => s.bot !== b.id);
      saveJobs();
      store.save('cycles', cycles);
      persist();
      toast(`${b.name} is gone. Files in its folder stay.`);
    },
    removeCycle: (c) => {
      if (crew.find((s) => s.cycleRun?.cycle === c)) stopWork(c.id);
      cycles = cycles.filter((x) => x !== c);
      store.save('cycles', cycles);
    },
    run: (b) => {
      if (startBot(b)) openBot(b);
    },
    runCycle: (c) => startCycle(c),
    stop: (id) => stopWork(id),
    openChat: (b) => openBot(b),
    pickFolder: () => window.lmx.chooseWorkspace(),
    models: () => ctx.plan.models.filter((m) => m.runs !== false && isHere(m.id)),
    modelFor: (b) => botModel(b),
    makerOf: (id) => makerOf(id),
    contexts: (m) => CTX_STEPS.filter((s) => s >= 8192 && s <= (m?.context_max ?? 32768)),
    saveSkill: async (id, text) => {
      const r = await window.lmx.skillSave(id, text);
      if (r?.error) toast(r.error);
      return r?.skill ?? null;
    },
    skills: async () => (await window.lmx.skills()) ?? [],
    importSkill: async (file) => {
      const p = file ? [file] : await window.lmx.skillPick();
      if (!p?.length) return null;
      const r = await window.lmx.skillImport(p[0]);
      if (r?.error) toast(r.error);
      return r?.skill ?? null;
    },
    skillText: async (id) => (await window.lmx.skillRaw(id)) ?? null,
    mic: (put) => dictation(() => put),
    getModel: () => openPage('models', 'turbo'),
    toast: (x) => toast(x),
    show: () => {
      current = null;
      showView('job');
    },
    changed: () => {
      if (sideMode === 'jobs' && view === 'chat' && maxx.page.at !== 'home') showView('job');
      if (sideMode === 'jobs') renderJobList();
      drawBotHead();
    },
  });
  jobView.replaceChildren(maxx.el);

  function openBot(b: Bot) {
    if (held(() => openBot(b))) return;
    appEl.classList.remove('rail-open');
    current = botChat(b);
    showView('chat');
    syncHud();
    renderAll();
    input.focus();
  }

  function renderJobView() {
    maxx.el.classList.remove('hidden');
    maxx.render();
  }

  function drawBotHead() {
    const b = current?.jobId ? jobs.find((x) => x.id === current!.jobId) ?? null : null;
    botHead.classList.toggle('hidden', !b);
    chatView.classList.toggle('bot-mode', !!b);
    if (!b) return;
    const running = busyBot(b.id);
    const ready = running || !!b.prompt.trim() || !!b.skill;
    const sig = `${ready}|${b.id}|${b.name}|${b.label}|${JSON.stringify(b.look)}|${running}`;
    if (botHead.dataset.sig !== sig) {
      botHead.dataset.sig = sig;
      botHead.replaceChildren(
        botAvatar(b.look, maxx.mood(b.id), 46),
        h('div', { class: 'bh-text' }, h('b', null, b.name), h('span', { class: 'bh-status' }, maxx.status(b))),
        h('span', { class: 'mb-gap' }),
        h('button', { class: 'icon-btn', type: 'button', 'data-tip': 'Browser', 'aria-label': 'Browser', onclick: () => (panel.open && panel.tab === 'browser' ? panel.toggle() : panel.show('browser')) }, icon('globe', 16)),
        h('button', { class: 'icon-btn', type: 'button', 'data-tip': 'Settings', 'aria-label': 'Settings', onclick: () => { maxx.open(b.id); showView('job'); } }, icon('gear', 16)),
        ...(!running && ruler(b, cycles) ? [] : [h('button', { class: `mb-go ${running ? 'on' : ''}`, type: 'button', 'data-tip': running ? 'Stop' : 'Run', 'aria-label': running ? 'Stop' : 'Run', onclick: () => { if (running) stopWork(b.id); else if (!ready) { maxx.open(b.id); showView('job'); } else if (startBot(b)) openBot(b); } }, icon(running ? 'stop' : 'play', 15))]),
      );
    } else {
      const s = botHead.querySelector('.bh-status');
      if (s) s.textContent = maxx.status(b);
    }
  }
  window.setInterval(() => {
    if (current?.jobId && view === 'chat') drawBotHead();
  }, 1500);

  function jobModel(kind: string): ModelRec | null {
    const usable = (x: ModelRec | null | undefined): x is ModelRec => !!x && x.runs !== false && x.tools !== false && isHere(x.id) && (kind !== 'video' || canVideo(x));
    const cur = pickedModel();
    if (usable(cur)) return cur;
    const all = ctx.plan.models.filter(usable);
    return all.find((x) => /qwen/i.test(x.id)) ?? all[0] ?? null;
  }
  function botModel(b: Bot): ModelRec | null {
    const own = b.model ? ctx.plan.models.find((x) => x.id === b.model && isHere(x.id)) : null;
    return own ?? jobModel(b.kind ?? 'agent');
  }

  const freeNow = (): boolean => !crew.find((s) => !!(s.active || s.botRun || s.cycleRun)) && !loading && !imageRun && !jobStarting && !closing;
  const canStart = (): boolean => !imageRun && !clipRun && !jobStarting && !closing;
  const remember = () => {
    if (!crew.find((s) => !!(s.botRun || s.cycleRun))) before = new Set(loadedAll.map((x) => x.id));
  };

  function startBot(b: Bot): boolean {
    const boss = ruler(b, cycles);
    if (boss) {
      toast(`${b.name} works in “${boss.name}”. Take it out of that cycle to run it alone.`);
      return false;
    }
    if (!b.prompt.trim() && !b.skill) {
      toast(`${b.name} has no job yet. Describe it first.`);
      maxx.open(b.id);
      showView('job');
      return false;
    }
    if (busyBot(b.id)) {
      toast(`${b.name} is already working.`);
      return false;
    }
    if (!canStart()) {
      toast('The AI is busy right now. Run the bot when it is free.');
      return false;
    }
    if (!botModel(b)) {
      toast('Download a model in Settings first.');
      return false;
    }
    remember();
    return crew.fresh(() => runJob(b));
  }

  function startCycle(c: Cycle): boolean {
    c.steps = c.steps.filter((s) => jobs.some((b) => b.id === s.bot));
    if (!c.steps.length) {
      toast('Put at least one bot in this cycle.');
      return false;
    }
    if (crew.find((s) => s.cycleRun?.cycle.id === c.id)) {
      toast(`${c.name} is already working.`);
      return false;
    }
    if (!canStart()) {
      toast('The AI is busy right now. Run the cycle when it is free.');
      return false;
    }
    remember();
    c.lastRun = Date.now();
    c.count += 1;
    const first = jobs.find((b) => b.id === c.steps[0].bot)!;
    const ok = crew.fresh(() => {
      cycleRun = { cycle: c, step: 0 };
      store.save('cycles', cycles);
      if (busyBot(first.id)) nextUp(first, 700);
      else if (!runJob(first)) {
        endCycle('error');
        return false;
      }
      return true;
    });
    maxx.render();
    renderJobList();
    return ok;
  }

  function nextUp(b: Bot, ms: number) {
    const at = cycleRun;
    const go = crew.mine(() => {
      if (!cycleRun || cycleRun !== at) return;
      if (busyBot(b.id) || !canStart()) {
        window.setTimeout(go, 700);
        return;
      }
      if (!runJob(b)) {
        endCycle('error');
        offload();
      }
      renderChatList();
      if (view === 'job') renderJobView();
    });
    window.setTimeout(go, ms);
  }

  function endCycle(status: 'done' | 'error' | 'stopped') {
    if (!cycleRun) return;
    cycleRun.cycle.lastEnd = Date.now();
    cycleRun.cycle.lastStatus = status;
    cycleRun = null;
    store.save('cycles', cycles);
  }

  function stopWork(id: string) {
    if (imageRun?.jobId === id) send({ type: 'image_stop', id: imageRun.id });
    const x = crew.find((s) => s.botRun?.bot.id === id || s.cycleRun?.cycle.id === id);
    if (x) {
      crew.within(x, () => {
        endCycle('stopped');
        if (active) stop();
        else if (botRun) jobFinished(botRun.chat, { role: 'assistant', text: '' }, 'stopped');
      });
    }
    maxx.render();
    renderJobList();
  }

  function offload() {
    if (crew.find((s) => !!(s.active || s.botRun || s.cycleRun))) return;
    const mine = loadedAll.filter((x) => !before.has(x.id));
    if (mine.length) offBy = Date.now();
    for (const x of mine) unloadModel(x.id);
    const back = [...before].find((id) => !loadedAll.some((x) => x.id === id) && isHere(id));
    if (back) window.setTimeout(() => whenFree(() => { if (freeNow() && !loadedId) loadModel(back); }), 300);
  }

  function runJob(j: Bot): boolean {
    const kind = j.kind ?? 'agent';
    if (active || botRun || (kind === 'image' && !freeNow()) || (!j.prompt.trim() && !j.skill)) return false;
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
    const m = botModel(j);
    if (!m) return false;
    const watching = view === 'chat' && current?.jobId === j.id;
    wipeBot(j);
    const stamp = new Date(now).toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const ask = kind === 'video' ? j.prompt : `Do your job now. It is ${stamp}.`;
    const chat: Chat = { id: newId('c'), title: j.name, named: true, created: now, updated: now, model: m.id, ctx: j.context, pc: false, messages: [{ role: 'user', text: ask }], folder: kind === 'video' ? undefined : j.folder ?? draftFolder ?? undefined, jobId: j.id, tools: true, video: kind === 'video' || undefined, ...(kind === 'video' ? { vfmt: j.vfmt ?? 'tiktok', vlen: j.vlen ?? '5', vsound: j.vsound ?? 'on', voice: j.voice ?? 'off' } : {}) };
    j.lastRun = now;
    j.count += 1;
    j.runs = [];
    saveJobs();
    const start = () => {
      botRun = { bot: j, chat };
      chats.unshift(chat);
      if (watching) current = chat;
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
    void window.lmx.videoWorkspace(chat.id).then(crew.mine((ws: string | null) => {
      jobStarting = false;
      if (!ws || active || loading || imageRun) {
        j.lastStatus = 'error';
        saveJobs();
        if (view === 'job') renderJobView();
        return;
      }
      chat.folder = ws;
      start();
    }));
    return true;
  }

  function jobFinished(chat: Chat, msg: Msg, status: 'done' | 'error' | 'stopped') {
    if (!answering()) void window.lmx.keepAwake(false);
    const open = asking.find((a) => a.chat === chat);
    if (!botRun && open && status !== 'stopped') {
      const bot = jobs.find((x) => x.id === chat.jobId);
      if (bot && !cycleRun) {
        botRun = { bot, chat };
        cycleRun = open.run;
      }
      asking = asking.filter((a) => a !== open);
    }
    const mine = botRun?.chat === chat;
    if (!mine) return;
    botRun = null;
    const j = jobs.find((x) => x.id === chat.jobId);
    if (!j) {
      endCycle('stopped');
      offload();
      return;
    }
    const list = msg.steps ?? [];
    const tail = list.slice(list.map((s) => s.t).lastIndexOf('tool') + 1).filter((s) => s.t === 'text' && s.text?.trim());
    const said = (tail.length ? tail[tail.length - 1].text! : msg.text).trim();
    const asks = status === 'done' ? questionIn(said) : null;
    j.lastEnd = Date.now();
    j.lastStatus = asks ? 'ask' : status;
    if (status === 'done' && !asks && said) j.last = said.slice(0, 4000);
    saveJobs();
    if (asks) {
      const tidy = (t: string) => t.replace(/^(\W*)QUESTION:\s*/im, '$1');
      msg.text = tidy(msg.text);
      for (const s of msg.steps ?? []) if (s.t === 'text' && s.text) s.text = tidy(s.text);
      asking = [...asking.filter((a) => a.chat !== chat), { chat, run: cycleRun }];
      if (cycleRun) {
        cycleRun.cycle.lastStatus = 'ask';
        cycleRun.cycle.lastEnd = Date.now();
        cycleRun = null;
        store.save('cycles', cycles);
      }
      persist();
      offload();
      tellUser(j, asks, true);
      renderChatList();
      if (view === 'job') renderJobView();
      else if (current === chat) renderTranscript();
      return;
    }
    const run = cycleRun;
    const next = run && status === 'done' ? run.cycle.steps[run.step + 1] : undefined;
    const nextBot = next ? jobs.find((b) => b.id === next.bot) : undefined;
    if (run && next && nextBot) {
      const files = [...new Set((msg.steps ?? []).filter((s) => s.t === 'tool' && s.status === 'done' && s.kind === 'edit' && s.path).map((s) => String(s.path)))];
      cycleRun = { cycle: run.cycle, step: run.step + 1, baton: { from: j.name, message: run.cycle.steps[run.step].pass, result: said, files, earlier: run.baton ? [...(run.baton.earlier ?? []), { from: run.baton.from, result: run.baton.result, files: run.baton.files }] : [] } };
      nextUp(nextBot, 400);
    } else {
      if (run) endCycle(status);
      offload();
      if (status !== 'stopped') tellUser(j, status === 'done' ? said || 'The job is done.' : `${run ? `The cycle "${run.cycle.name}" stopped here. ` : ''}${j.name} could not finish. ${said.replace(/^⚠\s*/, '').slice(0, 400)}`.trim());
    }
    renderChatList();
    if (view === 'job') renderJobView();
  }

  function tellUser(b: Bot, text: string, ask = false) {
    if (b.alert === 'screen') {
      void window.lmx.alert({ id: b.id, name: b.name, label: b.label ?? '', look: b.look, text, ask });
      return;
    }
    try {
      const n = new Notification(ask ? `${b.name} needs an answer` : b.name, { body: text.replace(/[#*`>|_]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240) });
      n.onclick = () => {
        window.focus();
        sideMode = 'jobs';
        openBot(b);
      };
    } catch {
    }
  }

  let lastBusy = Date.now();
  let primedFor = '';
  window.setInterval(() => {
    if (answering() || loading || closing) {
      lastBusy = Date.now();
      return;
    }
    const video = sideMode === 'video';
    const plain = !toolsOn && !video;
    const key = `${loadedId}|${effort}|${video}|${plain}`;
    if (!loadedId || (video && !/^qwen/i.test(loadedId)) || primedFor === key || Date.now() - lastBusy < 8000 || document.activeElement === input && input.value.trim()) return;
    primedFor = key;
    send({ type: 'prime', effort, video, plain });
  }, 2000);

  const QUIET = 2 * 60_000;
  const inUse = (): boolean => (!!active && !active.chat?.jobId) || Date.now() - userAt < QUIET || (view === 'chat' && !current?.jobId && !!input.value.trim());
  const liveBox = h('div', { class: 'bot-live hidden' });
  const liveText = h('button', { class: 'bot-live-text', type: 'button' }) as HTMLButtonElement;
  const liveBtn = h('button', { class: 'bot-live-btn', type: 'button' }) as HTMLButtonElement;
  const liveFace = h('span', { class: 'bot-live-face' });
  liveBox.append(liveFace, liveText, liveBtn);
  document.querySelector('.status-pill')?.before(liveBox);
  liveClean = () => liveBox.remove();
  let liveSig = '';
  function drawLive() {
    const list = work().filter((x) => x.bot);
    const w = list.find((x) => x.asks) ?? list[0];
    const many = list.length;
    const now = Date.now();
    const cyc = cycles.find((c) => c.id === w?.cycle);
    const b = jobs.find((x) => x.id === w?.bot);
    let sig = '';
    let text = '';
    if (b) {
      sig = `work|${b.id}|${cyc?.id ?? ''}|${many}`;
      const does = w?.asks ? 'needs your answer' : 'is working';
      text = many > 1 && !w?.asks ? `${many} bots are working` : cyc ? `${cyc.name}: ${b.name} ${does}` : `${b.name} ${does}`;
    }
    const next = b ? undefined : [...cycles.filter((c) => c.steps.length), ...jobs.filter((j) => (j.prompt.trim() || j.skill) && !ruler(j, cycles))]
      .map((x) => ({ x, n: maxx.nextOf(x) }))
      .filter((x): x is { x: Bot | Cycle; n: number } => x.n !== null && x.n - now < 60_000)
      .sort((p, q) => p.n - q.n)[0];
    if (next) {
      sig = `next|${next.x.id}`;
      text = next.n <= now ? `${next.x.name} waits until you are done` : `${next.x.name} starts in ${Math.max(1, Math.round((next.n - now) / 1000))} s`;
    }
    liveBox.classList.toggle('hidden', !sig);
    if (liveText.textContent !== text) liveText.textContent = text;
    if (sig === liveSig) return;
    liveSig = sig;
    if (!sig) return;
    const who = b ?? jobs.find((x) => x.id === (next && 'steps' in next.x ? next.x.steps[0]?.bot : next?.x.id));
    liveFace.replaceChildren(who ? (botAvatar(who.look, b ? 'work' : 'soon', 20) as unknown as Node) : '');
    liveText.onclick = () => {
      if (!who) return;
      if (many > 1 && !work().some((x) => x.bot === who.id && x.asks)) {
        setSideMode('jobs');
        return;
      }
      sideMode = 'jobs';
      openBot(who);
    };
    liveBtn.replaceChildren(icon(b ? 'stop' : 'close', 13));
    liveBtn.title = b ? (many > 1 ? 'Stop all' : 'Stop') : 'Skip this time';
    liveBtn.setAttribute('aria-label', liveBtn.title);
    liveBtn.onclick = () => {
      if (b) for (const x of work()) stopWork(x.cycle ?? x.bot!);
      else if (next) {
        next.x.since = Math.max(next.n, Date.now());
        saveJobs();
        store.save('cycles', cycles);
        maxx.render();
      }
      drawLive();
    };
  }
  window.setInterval(drawLive, 1000);

  let ruled = new Set<string>();
  function tickJobs() {
    const now = new Set(jobs.filter((b) => ruler(b, cycles)).map((b) => b.id));
    const free = jobs.filter((b) => ruled.has(b.id) && !now.has(b.id));
    if (free.length) {
      for (const b of free) b.since = Date.now();
      store.save('jobs', jobs);
    }
    ruled = now;
    if (canStart() && !inUse()) {
      const now = Date.now();
      const due = (x: Bot | Cycle) => {
        const n = nextRun({ ...x, prompt: 'x' } as unknown as Bot, false, now);
        return n !== null && n <= now;
      };
      for (const c of cycles) if (c.steps.length > 0 && due(c) && canStart() && !crew.find((s) => s.cycleRun?.cycle.id === c.id)) startCycle(c);
      for (const b of jobs) {
        if (!(b.prompt.trim() || b.skill) || ruled.has(b.id) || !due(b) || !canStart() || busyBot(b.id) || !botModel(b)) continue;
        remember();
        crew.fresh(() => runJob(b));
      }
    }
  }
  window.setInterval(tickJobs, 1000);
  window.setInterval(() => {
    if (sideMode === 'jobs') renderJobList();
  }, 3000);

  function paceOf(id: string): Pace {
    const p = store.load<Record<string, Pace>>('pace', {})[id];
    return { read: p?.read || 60, write: p?.write || 10 };
  }
  function learnPace(id: string | null, now: Partial<Pace>) {
    if (!id) return;
    const all = store.load<Record<string, Pace>>('pace', {});
    const blend = (was: number | undefined, x: number | undefined) => (x ? (was ? 0.5 * was + 0.5 * x : x) : was ?? 0);
    all[id] = { read: blend(all[id]?.read, now.read), write: blend(all[id]?.write, now.write) };
    store.save('pace', all);
  }
  function timeReading(m: any) {
    const a = active!;
    if (m.type === 'gen_start') a.reading = { at: performance.now(), n: (Number(m.prompt_tokens) || 0) - (Number(m.prefilled_tokens) || 0) };
    else if (a.reading && (m.type === 'tokens' || m.type === 'tool_prep')) {
      const secs = (performance.now() - a.reading.at) / 1000;
      if (a.reading.n >= 300 && secs > 0.05) learnPace(loadedId, { read: a.reading.n / secs });
      a.reading = undefined;
    } else if (m.type === 'done' || m.type === 'error') {
      a.reading = undefined;
      if (!m.cancelled && m.stats?.tokens >= 20 && m.stats.tok_s > 0) learnPace(loadedId, { write: m.stats.tok_s });
    }
  }
  function hurry(next: 'digest' | 'notes') {
    if (active?.kind !== 'compact' || !active.fold || active.fold.next) return;
    active.fold.next = next;
    send({ type: 'cancel', id: active.id });
  }
  window.setInterval(() => {
    for (const x of crew.all()) {
      crew.within(x, () => {
        if (active?.kind === 'compact' && !loading && performance.now() - active.sentAt > (active.fold?.ms ?? 90_000)) hurry('notes');
      });
    }
  }, 1000);

  function compact(chat: Chat, then?: Fold['then'], opts: RunOpts = {}, tries = 0): boolean {
    const m = modelFor(opts, chat);
    const upTo = chat.messages.length - ((!then || then === 'answer') && chat.messages[chat.messages.length - 1]?.role === 'user' ? 1 : 0);
    if (active || !m || !haveModel() || upTo < 1) return false;
    const room = roomFor(chat, m);
    const list = historyFor(chat, upTo);
    const size = Math.max(1, charsOf(list));
    const rate = chat.ctxUsed ? Math.max(0.2, Math.min(1.5, (chat.ctxUsed - TOOL_ROOM) / size)) : 0.3;
    const left = room - (chat.ctxUsed ?? room) - Math.round(COMPACT_ASK.length / 4) - 60;
    const whole = !tries && left >= 600;
    const plan = budget(paceOf(m.id), room);
    const out = whole ? Math.min(left, plan.write) : plan.write;
    const { keep, ask } = lastPart(list, Math.max(600, Math.min(plan.keep, size * rate * 0.35, room * 0.6 - TOOL_ROOM - out) / rate), plan.ask);
    const id = newId('k');
    const msg: Msg = { role: 'assistant', text: '' };
    active = { id, msg, body: h('div', null), sentAt: performance.now(), firstAt: null, tokens: 0, thinkAt: null, kind: 'compact', fold: { upTo, keep, ask, rate, tries, opts, then, most: plan.most, ms: plan.ms }, turn: 0, chat };
    if (loadedId !== m.id) loading = true;
    renderControls();
    renderAll();
    const q = requestFor(chat, m, id, [...(whole ? list : digest(list, plan.notes)), { role: 'user', content: COMPACT_ASK }], opts);
    whenFree(() => send(pcRun(chat, m) ? { ...q, agent: undefined, effort: 'off', max_tokens: out, summary: true } : { ...q, max_tokens: out, summary: true }), id);
    return true;
  }

  function compacted(chat: Chat, f: Fold, text: string) {
    const cutOff = !!chat.messages[f.upTo - 1]?.cutoff;
    chat.summary = text;
    chat.summaryUpTo = f.upTo;
    chat.summaryKeep = f.keep;
    chat.summaryAsk = f.ask || undefined;
    if (chat.messages[f.upTo - 1]) chat.messages[f.upTo - 1].cutoff = false;
    chat.ctxUsed = TOOL_ROOM + Math.round(charsOf(historyFor(chat)) * f.rate);
    persist();
    const next = { ...f.opts, hops: (f.opts.hops ?? 0) + 1 };
    if (f.then === 'answer') run(chat, next);
    else if (f.then || cutOff) {
      const wrap = f.then === 'wrap up';
      const worked = !!chat.messages[f.upTo - 1]?.steps?.some((s) => s.t === 'tool' && s.name);
      const autoStage = !wrap && chat.autonomous && chat.autonomous.phase === 'running' ? activeStage(chat.autonomous) : null;
      const stageReminder = autoStage
        ? `\nActive stage: ${autoStage.id} — ${autoStage.title} (objective: ${autoStage.objective}). Durable project dossier is at \`.localmaxxer/PROGRESS.md\`. Emit <stage_handoff> when ${autoStage.id} is complete and verified.`
        : '';
      chat.messages.push({ role: 'user', text: (wrap ? WRAP_UP : worked || !!autoStage ? GO_ON_TOOLS : GO_ON) + stageReminder, auto: true });
      run(chat, { ...next, wrap, note: undefined });
    } else {
      renderAll();
      toast('Chat compacted. You can keep going.');
    }
  }

  function compactFailed(chat: Chat, f: Fold) {
    if (!f.tries && f.next !== 'notes' && compact(chat, f.then, f.opts, 1)) return;
    compacted(chat, f, plainNotes(historyFor(chat, f.upTo)));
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
  function guessParts(c: Chat, used: number): [string, string, number][] {
    const list = historyFor(c).filter((x) => x.role !== 'system');
    const said = charsOf(list.filter((x) => x.role !== 'tool').map((x) => ({ role: x.role, content: x.content })));
    const calls = charsOf(list) - said;
    const scale = Math.min(0.3, used / Math.max(1, said + calls));
    const [talk, work] = [said * scale, calls * scale];
    return [['sys', 'System prompt and tools', Math.max(0, used - talk - work)], ['calls', 'Tool calls and results', work], ['chat', 'Messages', talk]];
  }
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
    const p = used ? last?.parts : undefined;
    const known = p ? p.system + p.tools + p.calls + p.chat : 0;
    const every: [string, string, number][] = p
      ? [['sys', 'System prompt', p.system], ['tools', 'Tool definitions', p.tools], ['calls', 'Tool calls and results', p.calls], ['chat', 'Messages', p.chat + Math.max(0, used - known)]]
      : used && current ? guessParts(current, used) : [];
    const rows = every.filter((x) => x[2] >= 1);
    const short1 = (n: number) => (n >= 1000 ? `${fmt(n / 1000, n >= 100000 ? 0 : 1)}K` : fmt(Math.round(n)));
    const split = rows.length
      ? h('div', { class: 'ctx-split' },
          h('div', { class: 'ctx-bar' }, ...rows.map(([k, , n]) => { const seg = h('span', { class: `ctx-seg ${k}` }); seg.style.width = `${Math.max(0.6, (100 * n) / Math.max(total, used))}%`; return seg; })),
          ...rows.map(([k, label, n]) => h('div', { class: 'ctx-row' }, h('span', { class: `ctx-key ${k}` }), h('span', { class: 'ctx-name' }, label), h('span', { class: 'ctx-num' }, `${p ? '' : '~'}${short1(n)}`))))
      : null;
    ctxMenu.replaceChildren(
      h('div', { class: 'ctx-pop-top' },
        h('div', { class: 'cx-ring-wrap sm' }, big, h('div', { class: 'cx-ring-mid' }, h('div', { class: 'cx-pct' }, `${fmt(frac * 100)}%`), h('div', { class: 'cx-pct-sub' }, 'used'))),
        h('div', { class: 'ctx-pop-text' },
          h('div', { class: 'ctx-pop-big' }, `${fmt(used)} / ${fmt(total)} tokens`),
          h('div', { class: 'ctx-pop-sub' }, `${fmt(Math.max(0, total - used))} tokens left in this chat`),
          last ? h('div', { class: 'ctx-pop-sub' }, `Last reply reused ${fmt((100 * (last.prefilled_tokens ?? 0)) / Math.max(1, last.prompt_tokens))}% from cache`) : null,
        ),
      ),
      ...(split ? [split] : []),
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
    if (crew.later(renderCompactBar)) return;
    const c = current;
    const compacting = active?.kind === 'compact' && active.chat === c;
    const autoRunning = !!c?.autonomous && (c.autonomous.phase === 'running' || c.autonomous.phase === 'planning');
    const used = c?.ctxUsed ?? 0;
    const lastMsg = c?.messages[c.messages.length - 1];
    const cut = !!lastMsg?.cutoff;
    const near = !!c && c.messages.length > 1 && used / contextLen() >= 0.8;
    if (!compacting && !cut && (!near || autoRunning)) {
      compactBar.classList.add('hidden');
      return;
    }
    compactBar.classList.remove('hidden');
    if (compacting) {
      const stage = c?.autonomous ? activeStage(c.autonomous) : null;
      const prefix = stage ? `Rolling over context for ${stage.id}…` : 'Compacting this chat…';
      compactBar.replaceChildren(h('span', { class: 'spinner-sm' }), h('span', null, `${prefix} ${active!.tokens ? `${fmt(active!.tokens)} tokens` : active!.fold?.read ? `reading ${active!.fold.read}%` : ''}`));
      return;
    }
    compactBar.replaceChildren(
      icon(cut ? 'alert' : 'info', 15),
      h('span', { class: 'compact-text' }, cut ? 'The context is full, so the last reply was cut off. Compact the chat to keep going.' : `This chat uses ${fmt((100 * used) / contextLen())}% of its context. Compact it to keep going smoothly.`),
      h('button', { class: 'btn btn-sm btn-primary', type: 'button', onclick: () => c && compact(c, cut ? 'go on' : undefined) }, icon('compress', 14), cut ? 'Compact and continue' : 'Compact chat'),
    );
  }

  let closing: { id: string; chat?: Chat; msg: Msg; turn: number } | null = null;
  let waiting: { id?: string; go: () => void }[] = [];

  function whenFree(go: () => void, id?: string) {
    if (closing) waiting.push({ id, go });
    else go();
  }

  function released() {
    closing = null;
    const list = waiting;
    waiting = [];
    for (const w of list) whenFree(w.go, w.id);
  }

  function stop() {
    if (!active) return;
    const { id, chat, msg, turn } = active;
    const held = waiting.some((w) => w.id === id);
    if (held) waiting = waiting.filter((w) => w.id !== id);
    else send({ type: 'cancel', id });
    loading = false;
    handleMsg({ type: 'done', id, cancelled: true });
    if (!held) closing = { id, chat, msg, turn };
  }

  function addText(msg: Msg, turn: number, text: string) {
    msg.text += text;
    if (!msg.agent) return;
    const st = msg.steps ?? (msg.steps = []);
    const last = st[st.length - 1];
    if (last && last.t === 'text' && last.turn === turn) last.text = (last.text ?? '') + text;
    else st.push({ t: 'text', turn, text, ...(msg.muse ? { hush: true } : {}) });
    const film = msg.muse ? st.find((s) => s.status === 'prep' && s.name === 'brief') : undefined;
    if (film) film.chars = (film.chars ?? 0) + text.length;
  }

  function dropText(msg: Msg, turn: number) {
    const at = msg.agent ? (msg.steps ?? []).findIndex((s) => s.t === 'text' && s.turn === turn) : -1;
    const gone = at >= 0 ? msg.steps![at].text ?? '' : msg.agent ? '' : msg.text;
    if (at >= 0) msg.steps!.splice(at, 1);
    msg.text = msg.text.slice(0, msg.text.length - gone.length);
  }

  function lateMsg(m: any) {
    const c = closing!;
    if (m.type === 'tokens' && m.redo) dropText(c.msg, c.turn);
    if (m.type === 'tokens' && !m.think) addText(c.msg, c.turn, m.text);
    if (m.type !== 'done' && m.type !== 'error') return;
    const s = m.stats as Stats | undefined;
    if (s) {
      c.msg.stats = s;
      if (c.chat) c.chat.ctxUsed = s.context_used ?? s.prompt_tokens + s.tokens;
    }
    released();
    persist();
    if (!active && c.chat === current) {
      syncHud();
      renderAll();
    }
  }

  const thinkShown = new WeakMap<HTMLElement, string>();
  const WAIT_MS = 2000;
  store.onSaveFailed(() => toast('Your chats could not be saved. Check the free space on this drive.'));
  const FIX_MS = 1600;
  let fixUntil = 0;
  const waitFill = h('span', { class: 'wait-fill' });
  const waitText = h('span', { class: 'wait-text' });
  const waitBox = h('div', { class: 'wait-box' }, h('span', { class: 'wait-bar' }, waitFill), waitText);
  function pausing(on: boolean) {
    pause.since = on ? performance.now() : 0;
    pause.from = pause.read = pause.total = 0;
    pause.again = false;
    if (!on && !crew.aside()) waitBox.remove();
  }
  function drawWait() {
    if (crew.aside()) return;
    const a = active;
    const took = pause.since ? performance.now() - pause.since : 0;
    const host = a?.body.parentElement;
    const fixing = performance.now() < fixUntil;
    if (!a || !host || a.kind !== 'chat' || a.chat !== current || (took < WAIT_MS && !fixing)) {
      waitBox.remove();
      return;
    }
    if (waitBox.parentElement !== host) a.body.after(waitBox);
    const size = pause.total - pause.from;
    const done = Math.min(size, pause.read - pause.from);
    const reading = size > 0 && done < size;
    const m = modelFor(a.opts ?? {}, a.chat);
    const n = (x: number) => (x >= 1000 ? `${fmt(x / 1000, 1)}K` : fmt(x));
    const others = a.waits ? work().filter((w) => w.bot).map((w) => jobs.find((b) => b.id === w.bot)?.name).filter(Boolean) : [];
    const what = a.waits ? (others.length ? `Runs when ${others.join(' and ')} ${others.length > 1 ? 'are' : 'is'} done` : 'Runs when the other model is done') : loading ? `Loading ${m ? short(m) : 'the model'}` : fixing || (pause.again && isDeep(m?.id)) ? 'Fixing itself' : pause.again ? 'Rewriting the last part' : reading ? `Reading ${n(done)} of ${n(size)} tokens` : pause.total ? 'Starting the answer' : 'Preparing';
    waitBox.classList.toggle('sweep', !reading);
    waitFill.style.width = reading ? `${Math.max(2, (100 * done) / size).toFixed(1)}%` : '';
    waitText.textContent = took < WAIT_MS ? what : `${what} · ${Math.round(took / 1000)} s`;
  }
  window.setInterval(drawWait, 250);
  const FRAME_MS = 50;
  let renderCost = 0;
  let renderAt = 0;
  function scheduleRender() {
    if (renderQueued || crew.aside()) return;
    renderQueued = true;
    const wait = renderAt + Math.max(FRAME_MS, renderCost * 6) - performance.now();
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
            streamMarkdown(body, active.msg.reasoning);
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
      else streamMarkdown(active.body, active.msg.text);
      if (nearBottom && active.chat === current) transcript.scrollTop = transcript.scrollHeight;
      renderAt = performance.now();
      renderCost = Math.min(renderAt - t0, 250);
    });
    if (wait > 4) window.setTimeout(go, wait);
    else go();
  }

  function handleMsg(m: any) {
    if (m.id && m.id !== active?.id && !crew.aside()) {
      const x = crew.find((s) => s.active?.id === m.id);
      if (x) {
        crew.within(x, () => handleMsg(m));
        return;
      }
    }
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
    if (clipRun && m.id === clipRun.id) {
      if (m.type === 'video_progress') {
        clipRun.stage = String(m.stage ?? '');
        clipRun.progress = Number(m.progress) || 0;
        if (view === 'clip') clipView.render();
        return;
      }
      if (m.type === 'video_done' || m.type === 'error') {
        const run = clipRun;
        clipRun = null;
        void window.lmx.keepAwake(false);
        if (m.type === 'error') clipView.setError(String(m.message ?? 'The video could not be made.'));
        else if (m.cancelled) toast('Stopped.');
        else if (m.path) {
          const item: ClipItem = { id: run.id, path: m.path, name: fileOf(m.path), prompt: run.prompt, width: m.width, height: m.height, seconds: run.seconds, fps: m.fps, duration: m.duration, seed: m.seed, thumb: m.thumb ?? undefined, bytes: m.bytes, ms: m.ms, audio: !!m.audio, codec: m.codec, created: Date.now() };
          clips = [item, ...clips].slice(0, 500);
          store.save('clips', clips);
          if (view === 'clip' && !clipCurrent) clipCurrent = item;
          if (document.hidden || view !== 'clip') {
            try {
              const n = new Notification('Your video is ready', { body: run.prompt.slice(0, 120) });
              n.onclick = () => {
                window.focus();
                setSideMode('video');
                openClip(item);
              };
            } catch {
            }
          }
        }
        renderClips();
        renderControls();
        return;
      }
    }
    if (m.type === 'bot_open') {
      const b = jobs.find((x) => x.id === m.bot);
      if (b) {
        sideMode = 'jobs';
        openBot(b);
      }
      return;
    }
    if (m.type === 'hello' && Array.isArray(m.downloaded)) {
      downloaded = new Set(m.downloaded as string[]);
      renderAll();
      return;
    }
    if (m.type === 'prime_stopped') {
      primedFor = '';
      return;
    }
    if (m.type === 'model_state') {
      const was = loadedId;
      imageMode = !!m.image;
      clipMode = !!m.video;
      loadedId = m.loaded ? (m.model as string) : null;
      loadedAll = (m.models as typeof loadedAll | undefined) ?? (loadedId ? [{ id: loadedId, variant: (m.variant as string | null) ?? null, context: m.context ?? 0 }] : []);
      loadedVariant = loadedId ? variantsOf(loadedId).find((v) => v.variant.toLowerCase() === String(m.variant ?? '').toLowerCase())?.variant ?? variantOf(loadedId) : null;
      loadedCtx = m.context ?? 0;
      gpuOff = loadedId && typeof m.gpu_off === 'string' ? m.gpu_off : null;
      loading = false;
      if (loadedId) downloaded.add(loadedId);
      if (was !== loadedId) {
        const quietOff = offBy > Date.now() - 8000;
        send({ type: 'memory' });
        primedFor = '';
        lastBusy = Date.now();
        if (gpuOff) toast(`The graphics card is not used, so answers are slow: ${gpuOff}`);
        if (!loadedId && was && !quietOff) toast(m.reason === 'idle' ? 'Model turned off after being idle — memory released.' : 'Model off — memory released.');
      }
      renderNav();
      renderControls();
      if (!tbMenu.classList.contains('hidden')) renderTbMenu();
      if (view === 'models') renderModels();
      return;
    }
    if (m.type === 'update_progress') {
      Object.assign(updNow, { done: Number(m.done) || 0, total: Number(m.total) || updNow.total });
      paintUpdate();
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
        loadedAll = [];
        closing = null;
        waiting = [];
        for (const x of crew.all()) if (x.s.active) handleMsg({ type: 'error', id: x.s.active.id, message: `The engine stopped unexpectedly. It restarts by itself; ${x.s.botRun ? 'start the bot' : 'send your message'} again.` });
      }
      return;
    }
    if (closing && m.id === closing.id) {
      lateMsg(m);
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
      browsers.set(String(m.owner ?? ''), { tabs: m.tabs ?? [], active: m.active ?? -1, busy: m.busy ?? null });
      if (browserFor === String(m.owner ?? '')) panel.browser(browsers.get(browserFor)!);
      return;
    }
    if (m.type === 'title') {
      nameIt(m);
      return;
    }
    if (!active || m.id !== active.id) return;
    if (m.type === 'gen_wait') {
      active.waits = true;
      loading = false;
      renderControls();
      return;
    }
    if (m.type === 'fresh') {
      active.fresh = !!m.on;
      pausing(true);
      return;
    }
    if (active.fresh && m.type !== 'error' && m.type !== 'done') {
      if (m.type === 'gen_start') [pause.from, pause.read, pause.total] = [Number(m.prefilled_tokens) || 0, Number(m.prefilled_tokens) || 0, Number(m.prompt_tokens) || 0];
      if (m.type === 'gen_progress') pause.read = Number(m.read) || 0;
      return;
    }
    if (m.type === 'gen_start') active.waits = false;
    timeReading(m);
    if (active.kind === 'compact' && !['error', 'gen_start', 'gen_progress', 'tokens', 'done'].includes(m.type)) return;
    if (m.type === 'tool_prep' || m.type === 'tool_call' || m.type === 'tool_ask' || m.type === 'tool_start' || m.type === 'tool_question' || m.type === 'tool_result' || m.type === 'tool_model' || m.type === 'turn_end' || m.type === 'tool_exec' || m.type === 'video_progress' || m.type === 'video_done' || m.type === 'video_open' || m.type === 'skill' || m.type === 'plan' || m.type === 'plan_ask' || m.type === 'muse') {
      if (m.type === 'tool_result') pausing(true);
      else if (m.type !== 'turn_end' && m.type !== 'tool_model' && m.type !== 'tool_exec' && m.type !== 'skill' && m.type !== 'plan' && m.type !== 'plan_ask' && m.type !== 'muse') pausing(false);
      if (m.type !== 'tool_exec') onToolEvent(m);
      return;
    }
    if (m.type === 'error') {
      if (active.kind === 'compact') {
        const { chat, fold } = active;
        active = null;
        loading = false;
        renderControls();
        compactFailed(chat!, fold!);
        return;
      }
      active.msg.text = active.msg.text || `⚠ ${m.message}`;
      active.msg.cancelled = true;
      delete active.msg.live;
      const failed = active.chat;
      const failedMsg = active.msg;
      active = null;
      if (failed?.jobId) jobFinished(failed, failedMsg, 'error');
      else if (failed?.autonomous && (failed.autonomous.phase === 'planning' || failed.autonomous.phase === 'running')) {
        failed.autonomous.phase = 'paused';
        failed.autonomous.lastNote = `Paused after error: ${String(m.message ?? 'unknown error').slice(0, 180)}`;
        failed.autonomous.updatedAt = Date.now();
        void saveAutonomousToDisk(failed);
        void window.lmx.keepAwake(false);
      }
      loading = false;
      renderControls();
      syncHud();
      persist();
      renderAll();
      return;
    }
    if (active.kind === 'compact') {
      if (m.type === 'gen_start') {
        if (loading) active.sentAt = performance.now();
        loading = false;
        renderControls();
        renderNav();
        if (!active.fold?.tries && Number(m.prompt_tokens) - Number(m.prefilled_tokens) > (active.fold?.most ?? 3000)) hurry('digest');
      } else if (m.type === 'gen_progress') {
        if (active.fold) active.fold.read = Math.min(99, Math.round((100 * (Number(m.read) || 0)) / Math.max(1, Number(m.total) || 1)));
        renderCompactBar();
      } else if (m.type === 'tokens') {
        if (m.redo) active.msg.text = m.text ?? '';
        else if (!m.think) active.msg.text += m.text;
        active.tokens += m.count ?? 1;
        renderCompactBar();
      } else if (m.type === 'done') {
        const { chat, fold, msg } = active;
        active = null;
        renderControls();
        const text = msg.text.trim();
        if (m.cancelled && fold!.next) compactFailed(chat!, fold!);
        else if (m.cancelled) {
          if (chat!.jobId) jobFinished(chat!, chat!.messages[chat!.messages.length - 1], 'stopped');
          else if (chat!.autonomous && (chat!.autonomous.phase === 'running' || chat!.autonomous.phase === 'planning')) {
            chat!.autonomous.phase = 'paused';
            chat!.autonomous.lastNote = 'Paused during context rollover.';
            chat!.autonomous.updatedAt = Date.now();
            void saveAutonomousToDisk(chat!);
            void window.lmx.keepAwake(false);
            persist();
          }
          renderAll();
        } else if (sound(text)) compacted(chat!, fold!, text);
        else compactFailed(chat!, fold!);
      }
      return;
    }
    const now = performance.now();
    if (m.type === 'gen_progress') {
      pause.read = Number(m.read) || 0;
      return;
    }
    if (m.type === 'gen_start') {
      loading = false;
      if (typeof m.prompt_tokens === 'number') {
        pause.from = pause.read = Number(m.prefilled_tokens) || 0;
        pause.total = m.prompt_tokens;
        active.promptTokens = m.prompt_tokens;
        active.turnTokens = 0;
        if (active.chat) active.chat.ctxUsed = m.prompt_tokens;
      }
      renderControls();
      renderNav();
      return;
    }
    if (m.type === 'tokens') {
      if (active.handoffCaptured) return;
      if (m.redo) {
        pausing(true);
        pause.again = true;
        if (isDeep(modelFor(active.opts ?? {}, active.chat)?.id)) {
          fixUntil = now + FIX_MS;
          drawWait();
        }
      } else if (pause.since && (m.text || m.count)) {
        pausing(false);
        drawWait();
      }
      settleSkills(active.msg);
      if (m.redo) {
        dropText(active.msg, active.turn);
        if (m.text) addText(active.msg, active.turn, m.text);
      } else if (m.think) {
        if (active.thinkAt === null) {
          active.thinkAt = now;
          if (active.msg.reasoning?.trim()) active.msg.reasoning = `${active.msg.reasoning.trimEnd()}\n\n`;
        }
        active.msg.reasoning = (active.msg.reasoning ?? '') + m.text;
        if (m.think_done) {
          active.msg.thinkMs = (active.msg.thinkMs ?? 0) + now - active.thinkAt;
          active.thinkAt = null;
        }
      } else {
        addText(active.msg, active.turn, m.text);
      }
      countTokens(m.count ?? 1);
      scheduleRender();
    } else if (m.type === 'done') {
      fixUntil = 0;
      pausing(false);
      if (active.msg.reasoning && active.msg.thinkMs === undefined && active.thinkAt !== null) active.msg.thinkMs = now - active.thinkAt;
      active.msg.stats = m.stats;
      active.msg.cancelled = !!m.cancelled;
      delete active.msg.live;
      active.msg.cutoff = !!m.stats?.context_full;
      settleSkills(active.msg);
      if (active.msg.steps) active.msg.steps = endSteps(active.msg.steps);
      if (active.msg.at) active.msg.ms = Date.now() - active.msg.at;
      const fin = active.chat ?? current;
      const finMsg = active.msg;
      const ran = active.opts ?? {};
      const handoffCaptured = active.handoffCaptured;
      if (handoffCaptured) finMsg.cancelled = false;
      active = null;
      renderTasks();
      renderControls();
      if (fin) {
        const s = m.stats as Stats | undefined;
        if (s) fin.ctxUsed = s.context_used ?? s.prompt_tokens + s.tokens;
        touch(fin);
      }
      syncHud();
      persist();
      if (fin?.autonomous && handoffCaptured && (fin.autonomous.phase === 'planning' || fin.autonomous.phase === 'running')) {
        if (onAutonomousTurnDone(fin, finMsg, ran, handoffCaptured)) return;
      }
      if (fin && finMsg.cutoff && !m.cancelled && goOn(fin, finMsg, ran)) return;
      if (fin?.jobId) jobFinished(fin, finMsg, m.cancelled ? 'stopped' : 'done');
      else if (fin?.autonomous && (fin.autonomous.phase === 'planning' || fin.autonomous.phase === 'running')) {
        if (m.cancelled) {
          fin.autonomous.phase = 'paused';
          fin.autonomous.lastNote = 'Paused by user.';
          fin.autonomous.updatedAt = Date.now();
          void saveAutonomousToDisk(fin);
          void window.lmx.keepAwake(false);
          persist();
        } else if (onAutonomousTurnDone(fin, finMsg, ran)) {
          return;
        }
      } else userAt = Date.now();
      renderAll();
    }
  }
  on((m) => crew.solid(() => handleMsg(m)));
  window.setInterval(() => {
    if (crew.find((s) => s.active?.kind === 'chat' && !!s.active.tokens)) persist();
  }, 10_000);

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
    introSeen = true;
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
      ownSig = '';
      syncOwn();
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
