import { AudioTrack, VideoTrack, avcLevel, mux, vp9Config } from './mp4.js';
import { LayoutCheck, PictureCheck, ownPieces } from './videoCheck.js';
import { KIT, KIT_ANIMALS, forgive, freshFrame, lendTo, setLend, settleTitles, takeNotes, wrapText } from './videoKit.js';
import { mixAudio } from './videoAudio.js';

interface Job {
  script: string;
  name: string;
  size?: { width: number; height: number } | null;
  format?: string | null;
  voice?: string;
  length?: number | null;
  sound?: boolean;
  raw?: { width: number; height: number; frames: number; fps: number; audio: string | null } | null;
}

interface RunResult {
  ok: boolean;
  error?: string;
  mp4?: ArrayBuffer;
  thumb?: ArrayBuffer;
  width?: number;
  height?: number;
  fps?: number;
  duration?: number;
  frames?: number;
  codec?: string;
  audio?: boolean;
  warnings?: string[];
  ms?: number;
  sheet?: { data: ArrayBuffer; w: number; h: number; at: number[] };
}

interface Lmxv {
  job(): Promise<Job>;
  read(name: string): Promise<{ data: ArrayBuffer; type: string } | { error: string }>;
  speak(lines: string[]): Promise<{ lines: { name: string; dur: number; words: [string, number, number][] }[] } | { error: string }>;
  frame(i: number): Promise<{ data: ArrayBuffer } | { error: string }>;
  progress(p: number, note?: string): void;
  done(r: RunResult): Promise<void>;
}

declare global {
  interface Window {
    lmxv: Lmxv;
  }
}

type DrawFn = (ctx: CanvasRenderingContext2D, t: number, W: number, H: number) => void;

interface Spec {
  video?: { width?: number; height?: number; fps?: number; duration?: number; background?: string };
  draw?: DrawFn;
  assets?: Record<string, string>;
  audio?: Record<string, unknown>;
  use?: (c: CanvasRenderingContext2D | null, t: number) => void;
}

const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));

const KIT_NAMES = Object.keys(KIT);
const HELPER_NAMES = [...KIT_NAMES, 'wrapText', 'images', 'module', 'exports', 'W', 'H', 'FPS', 'DURATION'];

function prepare(script: string): string {
  return script.replace(/^\s*export\s+default\s+/gm, '').replace(/^(\s*)export\s+(?=(const|let|var|function|async|class)\b)/gm, '$1');
}

const HEAD = `"use strict";\nreturn (function () {\nlet ctx = null, t = 0;\n`;

function compile(script: string): Function {
  const body = `${HEAD}${prepare(script)}\n;return { video: typeof video !== "undefined" ? video : (module.exports && module.exports.video), draw: typeof draw === "function" ? draw : (module.exports && module.exports.draw), assets: typeof assets !== "undefined" ? assets : (module.exports && module.exports.assets), audio: typeof audio !== "undefined" ? audio : (module.exports && module.exports.audio), use: function (c, s) { ctx = c; t = s; } };\n})();`;
  try {
    return new Function(...HELPER_NAMES, body);
  } catch (e) {
    if (!/already been declared/.test(String((e as Error)?.message))) throw e;
    return new Function(...HELPER_NAMES, body.replace(/(^|[;{}(]\s*|\n\s*)(?:const|let)(\s+(?:[\w$]+|\{[^}\n]*\}|\[[^\]\n]*\])\s*[=,;])/g, '$1var$2'));
  }
}

let lineOffset = 4;

function probeOffset(): void {
  try {
    new Function(...HELPER_NAMES, `${HEAD}throw new Error("probe");\n})();`)();
  } catch (e) {
    const m = /<anonymous>:(\d+):\d+/.exec(String((e as Error).stack ?? ''));
    if (m) lineOffset = Number(m[1]) - 1;
  }
}

function where(e: unknown): string {
  const stack = String((e as Error)?.stack ?? '');
  const m = /<anonymous>:(\d+):(\d+)/.exec(stack);
  return m ? ` (line ${Math.max(1, Number(m[1]) - lineOffset)})` : '';
}

function message(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`;
  return String(e);
}

function evaluate(script: string, W: number, H: number, fps: number, duration: number, images: Record<string, CanvasImageSource>): Spec {
  const mod = { exports: {} as Record<string, unknown> };
  const fn = compile(script);
  return fn(...KIT_NAMES.map((k) => KIT[k]), wrapText, images, mod, mod.exports, W, H, fps, duration) as Spec;
}

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2);

async function loadImage(data: ArrayBuffer, type: string): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const img = new Image();
  img.src = url;
  await img.decode();
  return img;
}

async function waitDequeue(enc: VideoEncoder | AudioEncoder, max: number): Promise<void> {
  while (enc.encodeQueueSize > max) {
    await new Promise<void>((resolve) => {
      const done = () => {
        enc.removeEventListener('dequeue', done);
        resolve();
      };
      enc.addEventListener('dequeue', done);
      setTimeout(done, 20);
    });
  }
}

async function pickVideo(w: number, h: number, fps: number, bitrate: number): Promise<{ config: VideoEncoderConfig; codec: 'avc' | 'vp9' }> {
  const lvl = avcLevel(w, h, fps);
  const base = { width: w, height: h, bitrate, framerate: fps, latencyMode: 'quality' as LatencyMode };
  const tries: { config: VideoEncoderConfig; codec: 'avc' | 'vp9' }[] = [
    { config: { ...base, codec: `avc1.6400${lvl}`, avc: { format: 'avc' } }, codec: 'avc' },
    { config: { ...base, codec: `avc1.4d00${lvl}`, avc: { format: 'avc' } }, codec: 'avc' },
    { config: { ...base, codec: `avc1.4200${lvl}`, avc: { format: 'avc' } }, codec: 'avc' },
    { config: { ...base, codec: 'vp09.00.40.08' }, codec: 'vp9' },
  ];
  for (const t of tries) {
    try {
      const s = await VideoEncoder.isConfigSupported(t.config);
      if (s.supported) return t;
    } catch {
    }
  }
  throw new Error(`This ${/Mac/.test(navigator.userAgent) ? 'Mac' : 'PC'} has no H.264 or VP9 video encoder available.`);
}

async function narrate(spec: Spec, job: Job, duration: number, warnings: string[]): Promise<number> {
  const a = spec.audio;
  const vo = a && typeof a.voice === 'object' && a.voice ? (a.voice as Record<string, unknown>) : null;
  const raw = vo && Array.isArray(vo.lines) ? (vo.lines as unknown[]) : [];
  const lines = raw
    .filter((l): l is unknown[] => Array.isArray(l) && l.length >= 2)
    .map((l) => ({ at: Math.max(0, Number(l[0]) || 0), text: String(typeof l[1] === 'number' ? l[2] ?? '' : l[1] ?? '').trim() }))
    .filter((l) => l.text);
  const voice = job.voice ?? 'off';
  if (!lines.length) {
    if (voice !== 'off') warnings.push('The user picked a narrator voice, but the script has no narration. Add audio.voice = { voice: "' + voice + '", lines: [[time, "line"], ...] } and show it with captions(ctx, W, H, t, audio.voice).');
    return duration;
  }
  if (voice === 'off' || !a || !vo) return duration;
  window.lmxv.progress(0, 'Recording the narration');
  const got = await window.lmxv.speak(lines.map((l) => l.text));
  if ('error' in got) {
    if (got.error !== 'off') warnings.push(`The narration was skipped: ${got.error}.`);
    return duration;
  }
  const timing: [number, number, string, [string, number, number][]][] = [];
  const clips: { name: string; at: number }[] = [];
  let prevEnd = 0;
  let moved = 0;
  got.lines.forEach((g, i) => {
    const want = lines[i].at;
    const start = i ? Math.max(want, prevEnd + 0.15) : want;
    if (start - want > 0.3) moved++;
    const end = start + Math.max(0.1, g.dur);
    timing.push([start, end, lines[i].text, g.words.map(([w, s, e]) => [w, start + s, start + e] as [string, number, number])]);
    clips.push({ name: g.name, at: start });
    prevEnd = end;
  });
  vo.timing = timing;
  a.voiceClips = clips;
  if (moved) warnings.push(`${moved} narration line${moved > 1 ? 's' : ''} started later than planned because the line before was still being spoken. Space the lines further apart (about 0.35 s per word) so the voice matches the picture.`);
  if (prevEnd + 0.3 > duration) {
    const nd = Math.min(300, Math.round((prevEnd + 0.6) * 10) / 10);
    warnings.push(`The narration runs until ${prevEnd.toFixed(1)} s, so the video was made ${nd} s long instead of ${duration} s. Set video.duration to fit the narration.`);
    return nd;
  }
  return duration;
}

async function encodeAudio(spec: Spec, duration: number): Promise<{ track: AudioTrack | null; warning?: string }> {
  let mixed;
  try {
    mixed = await mixAudio(spec.audio, duration, (n) => window.lmxv.read(n));
  } catch (e) {
    return { track: null, warning: `The sound could not be made: ${message(e)}` };
  }
  if (!mixed) return { track: null };
  const warning = mixed.warnings.length ? mixed.warnings.join(' ') : undefined;
  if (!mixed.left.length) return { track: null, warning };
  const r = await encodePcm(mixed.left, mixed.right);
  return { track: r.track, warning: [warning, r.warning].filter(Boolean).join(' ') || undefined };
}

async function encodePcm(L: Float32Array, R: Float32Array): Promise<{ track: AudioTrack | null; warning?: string }> {
  const rate = 48000;
  const len = L.length;
  for (let i = 0; i < len; i++) {
    L[i] = clamp(L[i], -1, 1);
    R[i] = clamp(R[i], -1, 1);
  }
  const choices: { codec: 'aac' | 'opus'; config: AudioEncoderConfig }[] = [
    { codec: 'aac', config: { codec: 'mp4a.40.2', sampleRate: rate, numberOfChannels: 2, bitrate: 160000 } },
    { codec: 'opus', config: { codec: 'opus', sampleRate: rate, numberOfChannels: 2, bitrate: 128000 } },
  ];
  let pick: (typeof choices)[number] | null = null;
  for (const c of choices) {
    try {
      if ((await AudioEncoder.isConfigSupported(c.config)).supported) {
        pick = c;
        break;
      }
    } catch {
    }
  }
  if (!pick) return { track: null, warning: `This ${/Mac/.test(navigator.userAgent) ? 'Mac' : 'PC'} has no audio encoder, so the video has no sound.` };
  const samples: { data: Uint8Array; frames: number }[] = [];
  let desc: Uint8Array | null = null;
  let err: unknown = null;
  const frameLen = pick.codec === 'aac' ? 1024 : 960;
  const enc = new AudioEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !desc) desc = new Uint8Array(d instanceof ArrayBuffer ? d : (d as ArrayBufferView).buffer.slice(0));
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      const frames = chunk.duration ? Math.max(1, Math.round((chunk.duration * rate) / 1e6)) : frameLen;
      samples.push({ data, frames });
    },
    error: (e) => {
      err = e;
    },
  });
  enc.configure(pick.config);
  for (let s = 0; s < len; s += frameLen) {
    const n = Math.min(frameLen, len - s);
    const data = new Float32Array(n * 2);
    data.set(L.subarray(s, s + n), 0);
    data.set(R.subarray(s, s + n), n);
    const ad = new AudioData({ format: 'f32-planar', sampleRate: rate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((s * 1e6) / rate), data });
    enc.encode(ad);
    ad.close();
    await waitDequeue(enc, 32);
  }
  await enc.flush();
  enc.close();
  if (err) return { track: null, warning: `The audio could not be encoded: ${message(err)}` };
  const config: Uint8Array = desc ?? (pick.codec === 'aac' ? new Uint8Array([0x11, 0x90]) : new Uint8Array(0));
  return { track: { codec: pick.codec, rate, channels: 2, bitrate: Number(pick.config.bitrate ?? 128000), config, samples, preSkip: pick.codec === 'opus' ? 312 : 0 } };
}

function signature(src: HTMLCanvasElement, probe: CanvasRenderingContext2D): string {
  probe.clearRect(0, 0, 16, 16);
  probe.drawImage(src, 0, 0, 16, 16);
  const d = probe.getImageData(0, 0, 16, 16).data;
  let s = '';
  for (let i = 0; i < d.length; i += 16) s += (d[i] >> 4).toString(16) + (d[i + 1] >> 4).toString(16) + (d[i + 2] >> 4).toString(16);
  return s;
}

async function runRaw(job: Job): Promise<RunResult> {
  const started = performance.now();
  const r = job.raw as NonNullable<Job['raw']>;
  const W = even(r.width);
  const H = even(r.height);
  const fps = Math.round(clamp(r.fps || 24, 12, 60));
  const total = Math.max(1, r.frames);
  const warnings: string[] = [];
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D;
  const img = ctx.createImageData(W, H);
  const audio = r.audio ? await encodeAudio({ audio: { file: r.audio, volume: 1, fadeIn: 0, fadeOut: 0.05 } }, total / fps) : { track: null };
  if (audio.warning) warnings.push(audio.warning);
  const bitrate = Math.round(clamp(W * H * fps * 0.16, 2_000_000, 16_000_000));
  const pick = await pickVideo(W, H, fps, bitrate);
  const samples: VideoTrack['samples'] = [];
  let avcC: Uint8Array | null = null;
  let err: unknown = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !avcC) avcC = new Uint8Array(d instanceof ArrayBuffer ? d : (d as ArrayBufferView).buffer.slice(0));
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === 'key', ts: chunk.timestamp });
    },
    error: (e) => {
      err = e;
    },
  });
  enc.configure(pick.config);
  const tw = W >= H ? 640 : Math.round((640 * W) / H);
  const th = Math.round((tw * H) / W);
  const tc = document.createElement('canvas');
  tc.width = tw;
  tc.height = th;
  const thumbAt = Math.floor(total * 0.4);
  for (let i = 0; i < total; i++) {
    if (err) break;
    const got = await window.lmxv.frame(i);
    if ('error' in got) {
      enc.close();
      return { ok: false, error: `Frame ${i} could not be read: ${got.error}` };
    }
    const src = new Uint8Array(got.data);
    const dst = img.data;
    for (let p = 0, q = 0; p < src.length; p += 3, q += 4) {
      dst[q] = src[p];
      dst[q + 1] = src[p + 1];
      dst[q + 2] = src[p + 2];
      dst[q + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    if (i === thumbAt) (tc.getContext('2d') as CanvasRenderingContext2D).drawImage(canvas, 0, 0, tw, th);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    enc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    await waitDequeue(enc, 6);
    if (i % 6 === 0) window.lmxv.progress(i / total);
  }
  if (err) return { ok: false, error: `The video encoder failed: ${message(err)}` };
  await enc.flush();
  enc.close();
  if (err) return { ok: false, error: `The video encoder failed: ${message(err)}` };
  if (pick.codec === 'avc' && !avcC) return { ok: false, error: 'The H.264 encoder did not return its configuration.' };
  const track: VideoTrack = { codec: pick.codec, w: W, h: H, fps, config: pick.codec === 'avc' ? (avcC as unknown as Uint8Array) : vp9Config(), samples };
  const blob = mux(track, audio.track);
  const thumb = await new Promise<Blob | null>((res) => tc.toBlob(res, 'image/jpeg', 0.82));
  window.lmxv.progress(1);
  return { ok: true, mp4: await blob.arrayBuffer(), thumb: thumb ? await thumb.arrayBuffer() : undefined, width: W, height: H, fps, duration: total / fps, frames: total, codec: pick.codec === 'avc' ? 'H.264' : 'VP9', audio: !!audio.track, warnings, ms: Math.round(performance.now() - started) };
}

class Sheet {
  readonly at: number[];
  private readonly g: CanvasRenderingContext2D;
  private readonly cols: number;
  private readonly cw: number;
  private readonly ch: number;
  readonly w: number;
  readonly h: number;
  constructor(W: number, H: number, private readonly total: number, private readonly fps: number) {
    const n = 6;
    this.at = Array.from({ length: n }, (_, i) => Math.min(total - 1, Math.floor((total * (i + 0.5)) / n)));
    this.cols = W > H * 0.8 ? 3 : 6;
    this.cw = Math.floor(1344 / this.cols);
    this.ch = Math.round((this.cw * H) / W);
    const rows = Math.ceil(n / this.cols);
    this.w = 1344;
    this.h = Math.ceil((rows * (this.ch + 26)) / 32) * 32;
    const c = document.createElement('canvas');
    c.width = this.w;
    c.height = this.h;
    this.g = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    this.g.fillStyle = '#ffffff';
    this.g.fillRect(0, 0, this.w, this.h);
    this.g.imageSmoothingQuality = 'high';
  }
  take(i: number, from: HTMLCanvasElement): void {
    const k = this.at.indexOf(i);
    if (k < 0) return;
    const x = (k % this.cols) * this.cw;
    const y = Math.floor(k / this.cols) * (this.ch + 26);
    this.g.drawImage(from, x + 2, y + 24, this.cw - 4, this.ch - 4);
    this.g.fillStyle = '#000000';
    this.g.font = '600 18px sans-serif';
    this.g.fillText(`${(i / this.fps).toFixed(1)} s`, x + 8, y + 18);
  }
  done(): { data: ArrayBuffer; w: number; h: number; at: number[] } {
    const px = this.g.getImageData(0, 0, this.w, this.h).data;
    const out = new Uint8Array(this.w * this.h * 3);
    for (let i = 0, o = 0; i < px.length; i += 4, o += 3) {
      out[o] = px[i];
      out[o + 1] = px[i + 1];
      out[o + 2] = px[i + 2];
    }
    return { data: out.buffer, w: this.w, h: this.h, at: this.at.map((i) => i / this.fps) };
  }
}

async function run(job: Job): Promise<RunResult> {
  if (job.raw) return runRaw(job);
  const started = performance.now();
  probeOffset();
  const warnings: string[] = [];
  let spec: Spec;
  try {
    spec = evaluate(job.script, 1920, 1080, 30, 5, {});
  } catch (e) {
    return { ok: false, error: `The script did not run: ${message(e)}${where(e)}. Fix it and render again.` };
  }
  if (typeof spec.draw !== 'function') return { ok: false, error: 'The script has no draw(ctx, t, W, H) function. Define function draw(ctx, t, W, H) { ... } that paints one frame at time t.' };
  const v = spec.video ?? {};
  const forced = job.size && job.size.width > 0 && job.size.height > 0 ? job.size : null;
  const W = even(clamp(forced ? forced.width : Number(v.width) || 1920, 128, 1920));
  const H = even(clamp(forced ? forced.height : Number(v.height) || 1080, 128, 1920));
  if (forced && (Number(v.width) !== forced.width || Number(v.height) !== forced.height)) {
    const label = job.format === 'youtube' ? '16:9' : job.format === 'square' ? '1:1' : '9:16';
    warnings.push(`The user picked ${label} in the app, so the video was rendered at ${forced.width}×${forced.height} instead of ${Number(v.width) || '?'}×${Number(v.height) || '?'}. Set video = { width: ${forced.width}, height: ${forced.height} } and lay every shot out for that shape.`);
  }
  const fps = Math.round(clamp(Number(v.fps) || 30, 12, 60));
  let duration = clamp(Number(v.duration) || 5, 0.5, 300);
  if (job.length && job.length > 0 && Math.abs(job.length - duration) > 0.05) {
    warnings.push(`The user picked a ${job.length} s video in the app, so it was rendered ${job.length} s long instead of ${duration} s. Set video.duration = ${job.length} and time the shots to fit.`);
    duration = job.length;
  }
  if (Number(v.width) > 1920 || Number(v.height) > 1920) warnings.push('Sizes above 1920 pixels were reduced to 1920.');
  const images: Record<string, CanvasImageSource> = {};
  for (const [key, file] of Object.entries(spec.assets ?? {})) {
    const got = await window.lmxv.read(String(file));
    if ('error' in got) {
      warnings.push(`Image "${file}" was not loaded: ${got.error}`);
      continue;
    }
    try {
      images[key] = await loadImage(got.data, got.type);
    } catch {
      warnings.push(`Image "${file}" could not be decoded.`);
    }
  }
  try {
    spec = evaluate(job.script, W, H, fps, duration, images);
  } catch (e) {
    return { ok: false, error: `The script did not run: ${message(e)}${where(e)}.` };
  }
  if (job.sound === false) spec.audio = job.voice && job.voice !== 'off' && spec.audio?.voice ? { voice: spec.audio.voice } : undefined;
  duration = await narrate(spec, job, duration, warnings);
  const named = KIT_ANIMALS.filter((a) => new RegExp(`\\b${a}s?\\b`, 'i').test(job.script));
  if (named.length && !/\banimal\s*\(/.test(job.script)) warnings.push(`The script mentions ${named.slice(0, 3).join(', ')} but never calls animal(). Draw animals with animal(ctx, "${named[0]}", x, y, size, { t, pose }), never with character(), and make them big enough to see.`);
  const draw = spec.draw as DrawFn;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d', { alpha: false }) as CanvasRenderingContext2D;
  const probeCanvas = document.createElement('canvas');
  probeCanvas.width = 16;
  probeCanvas.height = 16;
  const probe = probeCanvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  const bg = typeof v.background === 'string' ? v.background : '#000000';
  const paint = (t: number, under = bg): void => {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.filter = 'none';
    ctx.shadowBlur = 0;
    ctx.shadowColor = 'transparent';
    freshFrame();
    ctx.fillStyle = under;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    lendTo(ctx, t);
    draw(ctx, t, W, H);
    ctx.restore();
  };
  const total = Math.max(1, Math.round(duration * fps));
  forgive(where);
  setLend(typeof spec.use === 'function' ? (spec.use as Parameters<typeof setLend>[0]) : null);
  try {
    settleTitles((t) => paint(t), duration, W, H);
    for (const k of [0, 0.5, 0.95]) paint(Math.min(duration, k * duration));
  } catch (e) {
    return { ok: false, error: `draw() failed: ${message(e)}${where(e)}. Fix it and render again.` };
  }
  const audio = await encodeAudio(spec, total / fps);
  if (audio.warning) warnings.push(audio.warning);
  const bitrate = Math.round(clamp(W * H * fps * 0.12, 2_000_000, 16_000_000));
  const pick = await pickVideo(W, H, fps, bitrate);
  const samples: VideoTrack['samples'] = [];
  let avcC: Uint8Array | null = null;
  let err: unknown = null;
  const enc = new VideoEncoder({
    output: (chunk, meta) => {
      const d = meta?.decoderConfig?.description;
      if (d && !avcC) avcC = new Uint8Array(d instanceof ArrayBuffer ? d : (d as ArrayBufferView).buffer.slice(0));
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      samples.push({ data, key: chunk.type === 'key', ts: chunk.timestamp });
    },
    error: (e) => {
      err = e;
    },
  });
  enc.configure(pick.config);
  const sigs = new Set<string>();
  const sampleAt = new Set(Array.from({ length: 16 }, (_, k) => Math.floor((total * (k + 0.5)) / 16)));
  const lo = new Float32Array(256).fill(255);
  const hi = new Float32Array(256);
  const layout = new LayoutCheck(W, H);
  const pictures = new PictureCheck();
  try {
    for (let k = 0; k < 8; k++) {
      const t = Math.floor((total * (k + 0.5)) / 8) / fps;
      pictures.frame(t, canvas, (under) => paint(t, under));
    }
  } catch {
  }
  const sheet = new Sheet(W, H, total, fps);
  takeNotes();
  for (let i = 0; i < total; i++) {
    if (err) break;
    const t = i / fps;
    try {
      if (sampleAt.has(i)) layout.frame(t, () => paint(t));
      else paint(t);
    } catch (e) {
      layout.stop();
      enc.close();
      return { ok: false, error: `draw() failed at ${t.toFixed(2)} s: ${message(e)}${where(e)}. Fix it and render again.` };
    }
    if (sampleAt.has(i)) {
      sigs.add(signature(canvas, probe));
      const d = probe.getImageData(0, 0, 16, 16).data;
      for (let c = 0; c < 256; c++) {
        const l = 0.3 * d[c * 4] + 0.6 * d[c * 4 + 1] + 0.1 * d[c * 4 + 2];
        lo[c] = Math.min(lo[c], l);
        hi[c] = Math.max(hi[c], l);
      }
    }
    sheet.take(i, canvas);
    const frame = new VideoFrame(canvas, { timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
    enc.encode(frame, { keyFrame: i % (fps * 2) === 0 });
    frame.close();
    await waitDequeue(enc, 6);
    if (i % 10 === 0) window.lmxv.progress(i / total);
  }
  if (err) return { ok: false, error: `The video encoder failed: ${message(err)}` };
  await enc.flush();
  enc.close();
  if (err) return { ok: false, error: `The video encoder failed: ${message(err)}` };
  if (pick.codec === 'avc' && !avcC) return { ok: false, error: 'The H.264 encoder did not return its configuration.' };
  layout.stop();
  const onScreen = /\b(?:appFrame|chatApp|webPage|codePanel)\s*\(/.test(job.script);
  warnings.push(...ownPieces(job.script), ...(onScreen ? [] : pictures.report()), ...layout.report());
  warnings.push(...takeNotes());
  if (sigs.size <= 1 && total > fps) warnings.push('The frames sampled across the video all look the same. Check that draw() animates with t.');
  const still = lo.filter((v, c) => hi[c] - v < 14).length / 256;
  if (sigs.size > 1 && still > 0.55) warnings.push(`About ${Math.round(still * 100)}% of the picture never changes from start to end, so it looks like one fixed background. Give each shot its own place, framing and camera move, then render again.`);
  const track: VideoTrack = { codec: pick.codec, w: W, h: H, fps, config: pick.codec === 'avc' ? (avcC as unknown as Uint8Array) : vp9Config(), samples };
  const blob = mux(track, audio.track);
  paint(Math.min(duration * 0.3, 2));
  const tw = W >= H ? 640 : Math.round((640 * W) / H);
  const th = Math.round((tw * H) / W);
  const tc = document.createElement('canvas');
  tc.width = tw;
  tc.height = th;
  (tc.getContext('2d') as CanvasRenderingContext2D).drawImage(canvas, 0, 0, tw, th);
  const thumb = await new Promise<Blob | null>((r) => tc.toBlob(r, 'image/jpeg', 0.82));
  window.lmxv.progress(1);
  return {
    ok: true,
    mp4: await blob.arrayBuffer(),
    thumb: thumb ? await thumb.arrayBuffer() : undefined,
    width: W,
    height: H,
    fps,
    duration: total / fps,
    frames: total,
    codec: pick.codec === 'avc' ? 'H.264' : 'VP9',
    audio: !!audio.track,
    warnings,
    ms: Math.round(performance.now() - started),
    sheet: sheet.done(),
  };
}

async function main(): Promise<void> {
  let result: RunResult;
  try {
    result = await run(await window.lmxv.job());
  } catch (e) {
    result = { ok: false, error: `Rendering failed: ${message(e)}${where(e)}` };
  }
  await window.lmxv.done(result);
}

void main();
