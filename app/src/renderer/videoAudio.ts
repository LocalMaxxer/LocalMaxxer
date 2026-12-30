type AC = OfflineAudioContext;
type Read = (name: string) => Promise<{ data: ArrayBuffer; type: string } | { error: string }>;

const RATE = 48000;
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const rnd = (seed: number): number => {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const hz = (midi: number): number => 440 * Math.pow(2, (midi - 69) / 12);

interface Kit {
  ac: AC;
  noise: AudioBuffer;
  verb: ConvolverNode;
  len: number;
  cents?: number;
}

function makeNoise(ac: AC): AudioBuffer {
  const b = ac.createBuffer(1, RATE * 2, RATE);
  const d = b.getChannelData(0);
  let s = 22222;
  for (let i = 0; i < d.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    d[i] = (s / 0x3fffffff) - 1;
  }
  return b;
}

function makeVerb(ac: AC, secs = 2.2): ConvolverNode {
  const n = Math.floor(RATE * secs);
  const b = ac.createBuffer(2, n, RATE);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c);
    for (let i = 0; i < n; i++) d[i] = (rnd(i * 1.37 + c * 91.1) * 2 - 1) * Math.pow(1 - i / n, 3.2);
  }
  const v = ac.createConvolver();
  v.buffer = b;
  return v;
}

function env(g: GainNode, when: number, peak: number, attack: number, decay: number, sustain = 0, hold = 0, release = 0.05) {
  const p = g.gain;
  p.setValueAtTime(0.0001, Math.max(0, when));
  p.linearRampToValueAtTime(Math.max(0.0002, peak), when + Math.max(0.001, attack));
  if (sustain > 0) {
    p.exponentialRampToValueAtTime(Math.max(0.0002, peak * sustain), when + attack + Math.max(0.005, decay));
    p.setValueAtTime(Math.max(0.0002, peak * sustain), when + attack + decay + hold);
    p.exponentialRampToValueAtTime(0.0001, when + attack + decay + hold + Math.max(0.01, release));
  } else p.exponentialRampToValueAtTime(0.0001, when + attack + Math.max(0.005, decay));
}

function osc(k: Kit, type: OscillatorType, f: number, when: number, dur: number, dest: AudioNode, f2?: number, glide = 0.1, detune = 0): OscillatorNode {
  const o = k.ac.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(Math.max(1, f), Math.max(0, when));
  if (f2 !== undefined) o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), when + Math.max(0.005, glide));
  o.detune.value = detune + (k.cents ?? 0);
  o.connect(dest);
  o.start(Math.max(0, when));
  o.stop(when + dur + 0.05);
  return o;
}

function noiseSrc(k: Kit, when: number, dur: number, dest: AudioNode, offset = 0): AudioBufferSourceNode {
  const s = k.ac.createBufferSource();
  s.buffer = k.noise;
  s.loop = true;
  if (k.cents) s.playbackRate.value = Math.pow(2, k.cents / 1200);
  s.connect(dest);
  s.start(Math.max(0, when), (offset * 0.731) % 1.9);
  s.stop(when + dur + 0.05);
  return s;
}

function filt(k: Kit, type: BiquadFilterType, f: number, q = 0.8, dest?: AudioNode): BiquadFilterNode {
  const b = k.ac.createBiquadFilter();
  b.type = type;
  b.frequency.value = f;
  b.Q.value = q;
  if (k.cents) b.detune.value = k.cents;
  if (dest) b.connect(dest);
  return b;
}

function gain(k: Kit, v: number, dest: AudioNode): GainNode {
  const g = k.ac.createGain();
  g.gain.value = v;
  g.connect(dest);
  return g;
}

function pan(k: Kit, p: number, dest: AudioNode): AudioNode {
  const n = k.ac.createStereoPanner();
  n.pan.value = clamp(p, -1, 1);
  n.connect(dest);
  return n;
}

function kick(k: Kit, w: number, v: number, out: AudioNode, low = 42) {
  const g = gain(k, 0, out);
  env(g, w, v, 0.002, 0.42);
  osc(k, 'sine', 155, w, 0.5, g, low, 0.11);
  const c = gain(k, 0, out);
  env(c, w, v * 0.25, 0.001, 0.012);
  noiseSrc(k, w, 0.03, filt(k, 'highpass', 3000, 0.7, c), w);
}

function snare(k: Kit, w: number, v: number, out: AudioNode, len = 0.18, verb?: AudioNode) {
  const g = gain(k, 0, out);
  env(g, w, v * 0.75, 0.001, len);
  const f = filt(k, 'bandpass', 1900, 0.6, g);
  if (verb) {
    const s = gain(k, 0, verb);
    env(s, w, v * 0.35, 0.001, len);
    f.connect(s);
  }
  noiseSrc(k, w, len + 0.05, f, w);
  const t = gain(k, 0, out);
  env(t, w, v * 0.4, 0.001, 0.09);
  osc(k, 'triangle', 200, w, 0.12, t, 160, 0.08);
}

function clap(k: Kit, w: number, v: number, out: AudioNode, verb?: AudioNode) {
  for (let i = 0; i < 3; i++) {
    const g = gain(k, 0, out);
    env(g, w + i * 0.011, v * (i === 2 ? 0.8 : 0.5), 0.001, i === 2 ? 0.16 : 0.02);
    const f = filt(k, 'bandpass', 1250, 0.9, g);
    if (verb && i === 2) {
      const s = gain(k, 0, verb);
      env(s, w, v * 0.3, 0.001, 0.2);
      f.connect(s);
    }
    noiseSrc(k, w + i * 0.011, 0.2, f, w + i);
  }
}

function hat(k: Kit, w: number, v: number, out: AudioNode, open = false) {
  const g = gain(k, 0, out);
  env(g, w, v * 0.35, 0.001, open ? 0.28 : 0.045);
  noiseSrc(k, w, open ? 0.32 : 0.06, filt(k, 'highpass', 7600, 0.7, g), w * 3);
}

function boom(k: Kit, w: number, v: number, out: AudioNode, verb?: AudioNode) {
  const g = gain(k, 0, out);
  env(g, w, v, 0.003, 1.6);
  osc(k, 'sine', 72, w, 1.7, g, 34, 0.9);
  const n = gain(k, 0, out);
  env(n, w, v * 0.55, 0.002, 0.5);
  const f = filt(k, 'lowpass', 420, 0.7, n);
  noiseSrc(k, w, 0.6, f, w);
  if (verb) {
    const s = gain(k, 0, verb);
    env(s, w, v * 0.5, 0.002, 1.2);
    f.connect(s);
  }
}

function tom(k: Kit, w: number, f: number, v: number, out: AudioNode) {
  const g = gain(k, 0, out);
  env(g, w, v, 0.002, 0.55);
  osc(k, 'sine', f, w, 0.6, g, f * 0.62, 0.35);
}

type Voice = 'saw' | 'strings' | 'keys' | 'piano' | 'pluck' | 'bell' | 'bass' | 'sub' | 'brass' | 'square' | 'soft';

function voice(k: Kit, kind: Voice, midi: number, w: number, dur: number, v: number, out: AudioNode, verb?: AudioNode) {
  const f = hz(midi);
  const g = gain(k, 0, out);
  if (verb) {
    const s = gain(k, kind === 'pluck' || kind === 'bell' || kind === 'piano' || kind === 'keys' ? 0.35 : 0.2, verb);
    g.connect(s);
  }
  switch (kind) {
    case 'saw':
    case 'strings': {
      const lp = filt(k, 'lowpass', kind === 'strings' ? 1150 : 1500, 0.6, g);
      env(g, w, v, kind === 'strings' ? 0.45 : 0.18, 0.3, 0.75, Math.max(0, dur - 0.5), 0.5);
      for (const d of kind === 'strings' ? [-9, 0, 8] : [-7, 7]) osc(k, 'sawtooth', f, w, dur + 0.6, lp, undefined, 0, d);
      break;
    }
    case 'soft': {
      env(g, w, v, 0.6, 0.4, 0.8, Math.max(0, dur - 0.6), 0.8);
      osc(k, 'sine', f, w, dur + 1, g);
      osc(k, 'triangle', f * 2, w, dur + 1, gain(k, 0.15, g));
      break;
    }
    case 'keys': {
      env(g, w, v, 0.005, 1.4, 0.25, Math.max(0, dur - 1.4), 0.3);
      osc(k, 'sine', f, w, dur + 0.4, g);
      osc(k, 'sine', f * 2, w, dur + 0.4, gain(k, 0.25, g));
      osc(k, 'triangle', f * 4, w, 0.3, gain(k, 0.04, g));
      break;
    }
    case 'piano': {
      env(g, w, v, 0.003, Math.min(2.2, dur + 1.2));
      osc(k, 'triangle', f, w, dur + 1.3, g);
      osc(k, 'sine', f * 2, w, dur + 1.3, gain(k, 0.3, g));
      osc(k, 'sine', f * 3, w, 0.5, gain(k, 0.08, g));
      break;
    }
    case 'pluck': {
      const lp = filt(k, 'lowpass', 3200, 1.2, g);
      lp.frequency.setValueAtTime(3600, w);
      lp.frequency.exponentialRampToValueAtTime(500, w + 0.25);
      env(g, w, v, 0.002, Math.min(0.5, dur + 0.25));
      osc(k, 'sawtooth', f, w, 0.6, lp);
      break;
    }
    case 'bell': {
      env(g, w, v, 0.002, 1.8);
      osc(k, 'sine', f, w, 1.9, g);
      osc(k, 'sine', f * 2.76, w, 1.0, gain(k, 0.35, g));
      osc(k, 'sine', f * 5.4, w, 0.4, gain(k, 0.15, g));
      break;
    }
    case 'bass': {
      const lp = filt(k, 'lowpass', 520, 1.4, g);
      env(g, w, v, 0.004, 0.15, 0.7, Math.max(0, dur - 0.2), 0.06);
      osc(k, 'sawtooth', f, w, dur + 0.1, lp);
      osc(k, 'sine', f / 2, w, dur + 0.1, gain(k, 0.5, g));
      break;
    }
    case 'sub': {
      const ws = k.ac.createWaveShaper();
      const curve = new Float32Array(256);
      for (let i = 0; i < 256; i++) {
        const x = (i / 255) * 2 - 1;
        curve[i] = Math.tanh(x * 2.2);
      }
      ws.curve = curve;
      ws.connect(g);
      env(g, w, v, 0.004, Math.max(0.3, dur), 0, 0, 0.1);
      osc(k, 'sine', f * 1.5, w, dur + 0.3, ws, f, 0.06);
      break;
    }
    case 'brass': {
      const lp = filt(k, 'lowpass', 700, 0.9, g);
      lp.frequency.setValueAtTime(600, w);
      lp.frequency.linearRampToValueAtTime(2200, w + 0.25);
      env(g, w, v, 0.09, 0.3, 0.8, Math.max(0, dur - 0.4), 0.3);
      osc(k, 'sawtooth', f, w, dur + 0.4, lp, undefined, 0, -5);
      osc(k, 'sawtooth', f, w, dur + 0.4, lp, undefined, 0, 5);
      break;
    }
    case 'square': {
      const lp = filt(k, 'lowpass', 2400, 0.7, g);
      env(g, w, v, 0.002, Math.min(0.3, dur + 0.1));
      osc(k, 'square', f, w, 0.4, lp);
      break;
    }
  }
}

interface Style {
  bpm: number;
  minor: boolean;
  root: number;
  prog: number[];
  drums: string;
  bass: string;
  lead: string;
  pad: Voice | 'none';
  swing?: number;
  sevenths?: boolean;
  crackle?: boolean;
  pump?: boolean;
}

const STYLES: Record<string, Style> = {
  upbeat: { bpm: 118, minor: false, root: 60, prog: [0, 4, 5, 3], drums: 'four', bass: 'eighths', lead: 'arp', pad: 'saw', pump: true },
  lofi: { bpm: 78, minor: false, root: 62, prog: [1, 4, 0, 5], drums: 'lofi', bass: 'roots', lead: 'keys', pad: 'keys', swing: 0.2, sevenths: true, crackle: true },
  chill: { bpm: 92, minor: false, root: 64, prog: [0, 5, 3, 4], drums: 'soft', bass: 'roots', lead: 'bell', pad: 'soft', sevenths: true },
  ambient: { bpm: 70, minor: false, root: 62, prog: [0, 3, 5, 4], drums: 'none', bass: 'drone', lead: 'bell', pad: 'soft' },
  cinematic: { bpm: 84, minor: true, root: 57, prog: [0, 5, 2, 6], drums: 'epic', bass: 'pulse', lead: 'none', pad: 'strings' },
  epic: { bpm: 96, minor: true, root: 57, prog: [0, 5, 2, 6], drums: 'epic', bass: 'pulse', lead: 'brass', pad: 'strings' },
  corporate: { bpm: 112, minor: false, root: 60, prog: [0, 5, 3, 4], drums: 'light', bass: 'eighths', lead: 'pluck', pad: 'keys' },
  synthwave: { bpm: 100, minor: true, root: 57, prog: [0, 5, 2, 6], drums: 'gated', bass: 'octaves', lead: 'arp', pad: 'saw' },
  suspense: { bpm: 72, minor: true, root: 52, prog: [0, 0, 5, 1], drums: 'tick', bass: 'drone', lead: 'stabs', pad: 'strings' },
  playful: { bpm: 124, minor: false, root: 65, prog: [0, 3, 4, 0], drums: 'light', bass: 'bouncy', lead: 'pluck', pad: 'none' },
  trap: { bpm: 140, minor: true, root: 53, prog: [0, 5, 6, 4], drums: 'trap', bass: '808', lead: 'bell', pad: 'soft' },
  sad: { bpm: 68, minor: true, root: 57, prog: [0, 5, 2, 6], drums: 'none', bass: 'roots', lead: 'piano', pad: 'soft' },
  news: { bpm: 120, minor: true, root: 57, prog: [0, 0, 5, 6], drums: 'light', bass: 'pulse', lead: 'stabs', pad: 'saw' },
  rock: { bpm: 128, minor: true, root: 52, prog: [0, 5, 6, 4], drums: 'rock', bass: 'eighths', lead: 'square', pad: 'saw' },
  happy: { bpm: 120, minor: false, root: 62, prog: [0, 4, 5, 3], drums: 'light', bass: 'bouncy', lead: 'bell', pad: 'keys' },
  dramatic: { bpm: 80, minor: true, root: 55, prog: [0, 6, 5, 4], drums: 'epic', bass: 'drone', lead: 'piano', pad: 'strings' },
};
const ALIASES: Record<string, string> = { pop: 'upbeat', edm: 'upbeat', energetic: 'upbeat', hype: 'upbeat', tiktok: 'upbeat', 'lo-fi': 'lofi', calm: 'chill', relaxing: 'chill', inspiring: 'corporate', tech: 'corporate', business: 'corporate', retro: 'synthwave', '80s': 'synthwave', horror: 'suspense', tension: 'suspense', mystery: 'suspense', thriller: 'suspense', funny: 'playful', kids: 'playful', comedy: 'playful', hiphop: 'trap', 'hip-hop': 'trap', emotional: 'sad', documentary: 'dramatic', trailer: 'epic', action: 'epic', space: 'ambient', nature: 'ambient' };

export const MUSIC_STYLES = Object.keys(STYLES);

const KEYS: Record<string, number> = { c: 0, 'c#': 1, db: 1, d: 2, 'd#': 3, eb: 3, e: 4, f: 5, 'f#': 6, gb: 6, g: 7, 'g#': 8, ab: 8, a: 9, 'a#': 10, bb: 10, b: 11 };

function music(k: Kit, out: AudioNode, o: Record<string, unknown>, duration: number, warn: string[]) {
  const name = String(o.style ?? 'upbeat').toLowerCase().trim();
  const base = STYLES[name] ?? STYLES[ALIASES[name] ?? ''];
  if (!base) warn.push(`Music style "${name}" does not exist, so "upbeat" was used. Styles: ${MUSIC_STYLES.join(', ')}.`);
  const st: Style = { ...(base ?? STYLES.upbeat) };
  const bpm = clamp(num(o.bpm, st.bpm), 50, 190);
  const beat = 60 / bpm;
  const bar = beat * 4;
  const s16 = beat / 4;
  const keyName = typeof o.key === 'string' ? o.key.toLowerCase().replace(/m(inor)?$/, '') : '';
  const minor = typeof o.key === 'string' && /m(inor)?$/i.test(o.key) ? true : o.mood === 'dark' ? true : o.mood === 'bright' ? false : st.minor;
  const root = keyName in KEYS ? 48 + KEYS[keyName] : st.root - 12;
  const scale = minor ? [0, 2, 3, 5, 7, 8, 10] : [0, 2, 4, 5, 7, 9, 11];
  const deg = (d: number, oct = 0) => root + 12 * (oct + Math.floor(d / 7)) + scale[((d % 7) + 7) % 7];
  const chordOf = (d: number) => [deg(d), deg(d + 2), deg(d + 4), ...(st.sevenths ? [deg(d + 6)] : [])];
  const energy = clamp(num(o.energy, 1), 0.2, 1.5);
  const drop = num(o.drop, -1);
  const seed = name.length * 13 + bpm;
  const drums = gain(k, 0.9 * energy, out);
  const pumpG = k.ac.createGain();
  pumpG.connect(out);
  const tonal = gain(k, 0.75, pumpG);
  const bars = Math.ceil(duration / bar) + 1;
  const intro = duration > bar * 3 && drop < 0 ? 1 : 0;
  if (st.crackle) {
    const g = gain(k, 0.025, out);
    noiseSrc(k, 0, duration, filt(k, 'bandpass', 3000, 0.4, g), 1);
    for (let i = 0; i < duration * 7; i++) {
      const w = rnd(i * 3.3) * duration;
      const c = gain(k, 0, out);
      env(c, w, 0.08 * rnd(i), 0.001, 0.008);
      noiseSrc(k, w, 0.02, filt(k, 'highpass', 2000, 0.5, c), i);
    }
  }
  const motif = Array.from({ length: 8 }, (_, i) => [0, 2, 4, 2, 1, 4, 3, 5][(i + Math.floor(rnd(seed) * 3)) % 8]);
  const rhythm = [[0, 6, 10], [0, 4, 8, 12], [0, 3, 6, 10, 12], [0, 8, 10, 14]][Math.floor(rnd(seed + 1) * 4)];
  for (let b = 0; b < bars; b++) {
    const t0 = b * bar;
    if (t0 > duration + 0.5) break;
    const chordDeg = st.prog[b % st.prog.length];
    const chord = chordOf(chordDeg);
    const beforeDrop = drop >= 0 && t0 < drop;
    const full = !beforeDrop && b >= intro;
    const sw = (step: number) => t0 + step * s16 + (step % 2 === 1 ? (st.swing ?? 0) * s16 : 0);
    if (st.pump && full) {
      for (let q = 0; q < 4; q++) {
        pumpG.gain.setValueAtTime(0.45, t0 + q * beat);
        pumpG.gain.linearRampToValueAtTime(1, t0 + q * beat + beat * 0.6);
      }
    }
    if (st.pad !== 'none') for (const m of chord) voice(k, st.pad, m + 12, t0, bar, 0.07 / Math.sqrt(chord.length) * (full ? 1 : 0.8), tonal, k.verb);
    for (let s = 0; s < 16; s++) {
      const w = sw(s);
      if (w > duration) break;
      if (full || (beforeDrop && t0 > drop - bar * 2)) {
        const roll = beforeDrop && t0 > drop - bar * 2;
        if (roll) {
          if (s % (t0 > drop - bar ? 1 : 2) === 0) snare(k, w, 0.25 + 0.5 * ((t0 + s * s16 - (drop - bar * 2)) / (bar * 2)), drums);
          continue;
        }
        switch (st.drums) {
          case 'four':
            if (s % 4 === 0) kick(k, w, 0.95, drums);
            if (s === 4 || s === 12) clap(k, w, 0.6, drums, k.verb);
            if (s % 4 === 2) hat(k, w, 0.55, drums, true);
            else hat(k, w, 0.22, drums);
            break;
          case 'light':
            if (s === 0 || s === 8 || (s === 10 && b % 2)) kick(k, w, 0.75, drums);
            if (s === 4 || s === 12) clap(k, w, 0.38, drums, k.verb);
            if (s % 2 === 0) hat(k, w, s % 4 === 2 ? 0.4 : 0.22, drums);
            break;
          case 'lofi':
            if (s === 0 || s === 7 || s === 10) kick(k, w, 0.7, drums, 48);
            if (s === 4 || s === 12) snare(k, w, 0.38, drums, 0.14, k.verb);
            if (s % 2 === 0) hat(k, w, 0.2 + rnd(b * 16 + s) * 0.1, drums);
            break;
          case 'soft':
            if (s === 0 || s === 8) kick(k, w, 0.5, drums, 50);
            if (s === 12) clap(k, w, 0.22, drums, k.verb);
            if (s % 4 === 2) hat(k, w, 0.18, drums);
            break;
          case 'epic':
            if (s === 0 && b % 2 === 0) boom(k, w, 0.9, drums, k.verb);
            if (s === 6 || s === 8 || s === 11) tom(k, w, s === 8 ? 82 : 110, 0.55, drums);
            if (s === 14 && b % 2 === 1) tom(k, w, 130, 0.5, drums);
            if (s === 4 || s === 12) snare(k, w, 0.35, drums, 0.3, k.verb);
            break;
          case 'gated':
            if (s === 0 || s === 8 || s === 10) kick(k, w, 0.85, drums);
            if (s === 4 || s === 12) snare(k, w, 0.6, drums, 0.32, k.verb);
            hat(k, w, s % 2 ? 0.15 : 0.28, drums);
            break;
          case 'rock':
            if (s === 0 || s === 6 || s === 8 || s === 10) kick(k, w, 0.9, drums);
            if (s === 4 || s === 12) snare(k, w, 0.7, drums, 0.22, k.verb);
            if (s % 2 === 0) hat(k, w, 0.3, drums, s === 14);
            break;
          case 'trap':
            if (s === 0 || s === 7 || s === 11) kick(k, w, 0.85, drums, 38);
            if (s === 8) clap(k, w, 0.6, drums, k.verb);
            hat(k, w, 0.22, drums);
            if (s >= 13 && b % 2 === 1) hat(k, w + s16 / 2, 0.18, drums);
            break;
          case 'tick':
            if (s % 4 === 0) {
              const g = gain(k, 0, drums);
              env(g, w, 0.18, 0.001, 0.03);
              osc(k, 'square', s % 8 === 0 ? 1900 : 1500, w, 0.05, filt(k, 'bandpass', 2000, 2, g));
            }
            if (s === 0) kick(k, w, 0.6, drums, 36);
            break;
        }
      }
      const bassOn = b >= intro || st.bass === 'drone';
      if (bassOn && !beforeDrop) {
        const r = chord[0] - 12;
        switch (st.bass) {
          case 'eighths':
            if (s % 2 === 0) voice(k, 'bass', r, w, s16 * 1.6, 0.32, tonal);
            break;
          case 'octaves':
            if (s % 2 === 0) voice(k, 'bass', s % 4 === 0 ? r : r + 12, w, s16 * 1.5, 0.3, tonal);
            break;
          case 'roots':
            if (s === 0 || s === 8) voice(k, 'bass', r, w, beat * 1.8, 0.34, tonal);
            break;
          case 'pulse':
            voice(k, 'bass', r, w, s16 * 0.8, s % 4 === 0 ? 0.3 : 0.18, tonal);
            break;
          case 'bouncy':
            if (s % 4 === 0) voice(k, 'bass', s % 8 === 0 ? r : r + 7, w, s16 * 1.2, 0.34, tonal);
            break;
          case '808':
            if (s === 0 || s === 7 || s === 11) voice(k, 'sub', r, w, s === 0 ? beat * 1.6 : beat * 0.9, 0.55, tonal);
            break;
          case 'drone':
            if (s === 0) voice(k, 'soft', r, w, bar, 0.22, tonal);
            break;
        }
      }
      const leadOn = b >= intro;
      if (leadOn && st.lead !== 'none') {
        const phraseBar = b % 2;
        switch (st.lead) {
          case 'arp':
            voice(k, 'pluck', chord[[0, 1, 2, 1][s % 4]] + 24 + (s >= 8 && phraseBar ? 0 : 0), w, s16, 0.07, tonal, k.verb);
            break;
          case 'pluck':
            if (rhythm.includes(s)) voice(k, 'pluck', chord[(s + b) % chord.length] + 24, w, s16 * 2, 0.11, tonal, k.verb);
            break;
          case 'keys':
            if (s === 2 || s === 10) for (const m of chord) voice(k, 'keys', m + 12, w, beat * 1.5, 0.05, tonal, k.verb);
            break;
          case 'bell':
            if (rhythm.includes(s)) voice(k, 'bell', deg(chordDeg + motif[(rhythm.indexOf(s) + phraseBar * 3) % 8], 2), w, beat, 0.07, tonal, k.verb);
            break;
          case 'piano':
            if (s % 4 === 0) voice(k, 'piano', deg(chordDeg + motif[(s / 4 + phraseBar * 4) % 8], 1), w, beat * 1.2, 0.1, tonal, k.verb);
            break;
          case 'brass':
            if (s === 0 && b % 2 === 0) for (const m of chord.slice(0, 3)) voice(k, 'brass', m, w, bar * 1.6, 0.06, tonal, k.verb);
            break;
          case 'stabs':
            if ((s === 0 || s === 3 || s === 10) && rnd(b * 7 + s) > 0.3) voice(k, 'square', chord[0] + 12 + (s === 3 ? 1 : 0), w, s16, 0.05, tonal, k.verb);
            break;
          case 'square':
            if (rhythm.includes(s)) voice(k, 'square', deg(chordDeg + motif[(rhythm.indexOf(s) + phraseBar * 2) % 8], 1), w, s16 * 2, 0.06, tonal, k.verb);
            break;
        }
      }
    }
  }
  if (drop >= 0 && drop < duration) {
    sfx(k, out, 'riser', Math.max(0, drop - Math.min(2, drop)), { dur: Math.min(2, drop), volume: 0.6 }, warn);
    sfx(k, out, 'impact', drop, { volume: 0.8 }, warn);
  }
}

export const SFX_NAMES = ['whoosh', 'swoosh', 'swipe', 'pop', 'bubble', 'click', 'tick', 'typing', 'ding', 'chime', 'success', 'error', 'notification', 'coin', 'impact', 'hit', 'thud', 'punch', 'explosion', 'riser', 'drop', 'reverse', 'camera', 'heartbeat', 'applause', 'cheer', 'magic', 'boing', 'glitch', 'beep', 'alarm', 'clock', 'thunder', 'wind', 'rain', 'splash', 'engine', 'knock', 'whistle', 'drumroll', 'tada', 'levelup', 'scratch', 'glass', 'footsteps', 'meow', 'bark', 'birds', 'fire', 'ocean', 'crickets', 'sizzle', 'pour', 'crunch', 'horn'];

const SFX_ALIAS: Record<string, string> = { swish: 'swoosh', transition: 'whoosh', woosh: 'whoosh', tap: 'click', keyboard: 'typing', type: 'typing', bell: 'ding', correct: 'success', win: 'success', wrong: 'error', buzzer: 'error', fail: 'error', message: 'notification', notify: 'notification', collect: 'coin', boom: 'impact', slam: 'impact', bass: 'drop', bassdrop: 'drop', build: 'riser', rise: 'riser', shutter: 'camera', snap: 'camera', clapping: 'applause', crowd: 'cheer', sparkle: 'magic', twinkle: 'magic', shine: 'magic', jump: 'boing', spring: 'boing', siren: 'alarm', 'tick-tock': 'clock', ticktock: 'clock', countdown: 'clock', hum: 'engine', water: 'splash', door: 'knock', fanfare: 'tada', 'level-up': 'levelup', 'record-scratch': 'scratch', explode: 'explosion', break: 'glass', shatter: 'glass', smash: 'glass', crash: 'glass', 'glass-break': 'glass', glassbreak: 'glass', footstep: 'footsteps', steps: 'footsteps', step: 'footsteps', walk: 'footsteps', walking: 'footsteps', running: 'footsteps', cat: 'meow', purr: 'meow', dog: 'bark', woof: 'bark', bird: 'birds', chirp: 'birds', tweet: 'birds', birdsong: 'birds', nature: 'birds', forest: 'birds', campfire: 'fire', crackle: 'fire', flame: 'fire', sea: 'ocean', waves: 'ocean', wave: 'ocean', beach: 'ocean', cricket: 'crickets', night: 'crickets', frying: 'sizzle', grill: 'sizzle', steam: 'sizzle', pouring: 'pour', drink: 'pour', bite: 'crunch', eat: 'crunch', chew: 'crunch', munch: 'crunch', honk: 'horn', carhorn: 'horn', thump: 'thud', land: 'thud', fall: 'thud', cash: 'coin', money: 'coin', zap: 'glitch', laser: 'glitch', storm: 'thunder', breeze: 'wind', air: 'wind', heart: 'heartbeat', ring: 'notification', phone: 'notification', laugh: 'cheer', yay: 'cheer', celebrate: 'cheer', party: 'tada', car: 'engine', motor: 'engine', plane: 'engine', rocket: 'explosion', punchline: 'boing', bounce: 'boing', swing: 'swoosh', fly: 'swoosh', sword: 'swipe', paper: 'swipe', page: 'swipe', drip: 'bubble', droplet: 'bubble', blink: 'tick', sting: 'chime' };

function sfx(k: Kit, out: AudioNode, raw: string, w: number, o: Record<string, unknown>, warn: string[]) {
  const name0 = String(raw ?? '').toLowerCase().trim();
  const words = name0.split(/[\s_-]+/);
  const name = SFX_NAMES.includes(name0) ? name0 : SFX_ALIAS[name0] ?? SFX_ALIAS[words.join('')] ?? words.map((q) => (SFX_NAMES.includes(q) ? q : SFX_ALIAS[q])).find(Boolean);
  if (!name) {
    warn.push(`Sound "${raw}" does not exist. Sounds: ${SFX_NAMES.join(', ')}.`);
    return;
  }
  const v = clamp(num(o.volume, 1), 0, 2);
  const dur = Math.max(0.05, num(o.dur, num(o.duration, 0)));
  const p = clamp(num(o.pan, 0), -1, 1);
  const dest = gain(k, v, p ? pan(k, p, out) : out);
  const n = (when: number, d: number, type: BiquadFilterType, f: number, peak: number, decay: number, q = 0.8, attack = 0.002) => {
    const g = gain(k, 0, dest);
    env(g, when, peak, attack, decay);
    const fl = filt(k, type, f, q, g);
    noiseSrc(k, when, d, fl, when * 7 + f);
    return fl;
  };
  const tone = (type: OscillatorType, f: number, when: number, peak: number, decay: number, f2?: number, glide = 0.1, attack = 0.002) => {
    const g = gain(k, 0, dest);
    env(g, when, peak, attack, decay);
    return osc(k, type, f, when, decay + 0.1, g, f2, glide);
  };
  switch (name) {
    case 'whoosh':
    case 'swoosh':
    case 'swipe': {
      const d = dur > 0.05 && o.dur !== undefined ? dur : name === 'swipe' ? 0.25 : name === 'swoosh' ? 0.4 : 0.7;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.linearRampToValueAtTime(0.6, w + d * 0.55);
      g.gain.exponentialRampToValueAtTime(0.0001, w + d);
      const pn = k.ac.createStereoPanner();
      pn.pan.setValueAtTime(-0.7, w);
      pn.pan.linearRampToValueAtTime(0.7, w + d);
      pn.connect(g);
      const f = filt(k, 'bandpass', 400, 1.2, pn);
      f.frequency.setValueAtTime(350, w);
      f.frequency.exponentialRampToValueAtTime(3200, w + d * 0.6);
      f.frequency.exponentialRampToValueAtTime(900, w + d);
      noiseSrc(k, w, d, f, w);
      break;
    }
    case 'pop':
      tone('sine', 900, w, 0.7, 0.09, 220, 0.07);
      n(w, 0.02, 'highpass', 2500, 0.2, 0.015);
      break;
    case 'bubble':
      tone('sine', 300, w, 0.5, 0.12, 1200, 0.1);
      break;
    case 'click':
      n(w, 0.02, 'highpass', 2200, 0.5, 0.012);
      tone('sine', 3200, w, 0.12, 0.02);
      break;
    case 'tick':
      tone('square', 2000, w, 0.18, 0.025);
      break;
    case 'typing': {
      const d = dur > 0.05 ? dur : 1.5;
      let tt = w;
      let i = 0;
      while (tt < w + d) {
        n(tt, 0.03, 'bandpass', 2400 + rnd(i) * 1800, 0.35 + rnd(i * 2) * 0.25, 0.02, 1.5);
        tt += 0.055 + rnd(i * 3.1) * 0.09 + (rnd(i * 5.7) > 0.9 ? 0.2 : 0);
        i++;
      }
      break;
    }
    case 'ding':
      voice(k, 'bell', 88, w, 1, 0.45, dest, k.verb);
      break;
    case 'chime':
      [84, 88, 91].forEach((m, i) => voice(k, 'bell', m, w + i * 0.07, 0.8, 0.3, dest, k.verb));
      break;
    case 'success':
      [72, 76, 79, 84].forEach((m, i) => voice(k, 'bell', m, w + i * 0.08, 0.6, 0.32, dest, k.verb));
      break;
    case 'error': {
      const g = gain(k, 0, dest);
      env(g, w, 0.35, 0.005, 0.38);
      const lp = filt(k, 'lowpass', 900, 0.7, g);
      osc(k, 'square', 140, w, 0.45, lp);
      osc(k, 'square', 148, w, 0.45, lp);
      break;
    }
    case 'notification':
      tone('sine', 880, w, 0.4, 0.15);
      tone('sine', 1320, w + 0.12, 0.4, 0.3);
      break;
    case 'coin':
      tone('square', 988, w, 0.2, 0.08);
      tone('square', 1319, w + 0.08, 0.2, 0.35);
      break;
    case 'impact':
    case 'hit':
    case 'thud':
    case 'punch': {
      const big = name === 'impact';
      const low = name === 'thud' ? 0.5 : 1;
      tone('sine', big ? 85 : 120 * low, w, big ? 1 : 0.8, big ? 1.1 : 0.35, big ? 32 : 50, big ? 0.6 : 0.15);
      n(w, big ? 0.6 : 0.15, 'lowpass', big ? 500 : name === 'punch' ? 1800 : 700, big ? 0.7 : 0.5, big ? 0.45 : 0.1);
      if (big) {
        const s = gain(k, 0.5, k.verb);
        n(w, 0.3, 'lowpass', 900, 0.4, 0.3).connect(s);
      }
      break;
    }
    case 'explosion':
      tone('sine', 70, w, 1, 1.6, 28, 1.2);
      n(w, 2.4, 'lowpass', 900, 0.9, 2.2, 0.5);
      n(w, 0.4, 'bandpass', 2000, 0.4, 0.3);
      break;
    case 'riser': {
      const d = dur > 0.05 ? dur : 2;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.exponentialRampToValueAtTime(0.5, w + d);
      g.gain.exponentialRampToValueAtTime(0.0001, w + d + 0.08);
      const f = filt(k, 'bandpass', 300, 1.5, g);
      f.frequency.setValueAtTime(250, w);
      f.frequency.exponentialRampToValueAtTime(7000, w + d);
      noiseSrc(k, w, d + 0.1, f, w);
      const sg = gain(k, 0.08, g);
      osc(k, 'sawtooth', 180, w, d, sg, 900, d);
      break;
    }
    case 'drop':
      tone('sine', 140, w, 0.9, 1.3, 30, 1.0);
      break;
    case 'reverse': {
      const d = dur > 0.05 ? dur : 1.2;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.exponentialRampToValueAtTime(0.55, w + d);
      g.gain.setValueAtTime(0.0001, w + d + 0.01);
      noiseSrc(k, w, d, filt(k, 'highpass', 4500, 0.6, g), w);
      break;
    }
    case 'camera':
      n(w, 0.03, 'highpass', 1500, 0.7, 0.025);
      n(w + 0.07, 0.05, 'bandpass', 2500, 0.5, 0.05);
      break;
    case 'heartbeat': {
      const d = dur > 0.05 ? dur : 2;
      for (let tt = w; tt < w + d; tt += 0.86) {
        tone('sine', 60, tt, 0.9, 0.16, 40, 0.1);
        tone('sine', 55, tt + 0.22, 0.65, 0.16, 38, 0.1);
      }
      break;
    }
    case 'applause':
    case 'cheer': {
      const d = dur > 0.05 ? dur : 2.5;
      const count = Math.floor(d * 70);
      for (let i = 0; i < count; i++) {
        const tt = w + rnd(i * 1.7) * d;
        const sw = Math.sin((Math.PI * (tt - w)) / d);
        n(tt, 0.03, 'bandpass', 1100 + rnd(i) * 1200, 0.12 * (0.4 + sw), 0.02 + rnd(i * 3) * 0.02, 1.2);
      }
      if (name === 'cheer') {
        const g = gain(k, 0, dest);
        g.gain.setValueAtTime(0.0001, w);
        g.gain.linearRampToValueAtTime(0.18, w + d * 0.3);
        g.gain.linearRampToValueAtTime(0.0001, w + d);
        const f = filt(k, 'bandpass', 650, 0.8, g);
        noiseSrc(k, w, d, f, w);
      }
      break;
    }
    case 'magic':
      for (let i = 0; i < 9; i++) voice(k, 'bell', [84, 86, 88, 91, 93, 96, 98, 100, 103][Math.floor(rnd(i * 2.3 + w) * 9)], w + i * 0.055, 0.3, 0.12, dest, k.verb);
      break;
    case 'boing': {
      const g = gain(k, 0, dest);
      env(g, w, 0.5, 0.005, 0.5);
      const o2 = osc(k, 'sine', 180, w, 0.55, g);
      o2.frequency.setValueAtTime(180, w);
      o2.frequency.exponentialRampToValueAtTime(520, w + 0.12);
      o2.frequency.exponentialRampToValueAtTime(300, w + 0.45);
      const lfo = k.ac.createOscillator();
      lfo.frequency.value = 18;
      const lg = k.ac.createGain();
      lg.gain.value = 40;
      lg.connect(o2.frequency);
      lfo.connect(lg);
      lfo.start(w);
      lfo.stop(w + 0.55);
      break;
    }
    case 'glitch':
      for (let i = 0; i < 7; i++) tone('square', 200 + rnd(i * 4.1 + w) * 2400, w + i * 0.035, 0.18, 0.03);
      n(w, 0.25, 'highpass', 3000, 0.25, 0.2);
      break;
    case 'beep':
      tone('sine', 1000, w, 0.35, 0.16);
      break;
    case 'alarm': {
      const d = dur > 0.05 ? dur : 1.6;
      for (let tt = w, i = 0; tt < w + d; tt += 0.25, i++) tone('triangle', i % 2 ? 960 : 720, tt, 0.25, 0.22);
      break;
    }
    case 'clock': {
      const d = dur > 0.05 ? dur : 2;
      for (let tt = w, i = 0; tt < w + d; tt += 0.5, i++) n(tt, 0.03, 'bandpass', i % 2 ? 2600 : 3400, 0.5, 0.02, 4);
      break;
    }
    case 'thunder': {
      const d = dur > 0.05 ? dur : 3;
      n(w, d, 'lowpass', 220, 0.9, d, 0.6, 0.15);
      for (let i = 0; i < 5; i++) n(w + rnd(i) * d * 0.4, 0.3, 'lowpass', 900, 0.4, 0.25);
      break;
    }
    case 'wind':
    case 'rain':
    case 'engine': {
      const d = dur > 0.05 ? dur : 3;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.linearRampToValueAtTime(name === 'engine' ? 0.25 : 0.22, w + Math.min(0.8, d / 3));
      g.gain.setValueAtTime(name === 'engine' ? 0.25 : 0.22, w + d - Math.min(0.8, d / 3));
      g.gain.linearRampToValueAtTime(0.0001, w + d);
      if (name === 'wind') {
        const f = filt(k, 'bandpass', 500, 1.2, g);
        for (let i = 0; i < d; i += 0.7) f.frequency.linearRampToValueAtTime(350 + rnd(i * 9.1 + w) * 700, w + i);
        noiseSrc(k, w, d, f, w);
      } else if (name === 'rain') {
        noiseSrc(k, w, d, filt(k, 'highpass', 1400, 0.4, g), w);
        for (let i = 0; i < d * 25; i++) n(w + rnd(i * 2.9) * d, 0.02, 'bandpass', 3000 + rnd(i) * 3000, 0.08, 0.01, 2);
      } else {
        noiseSrc(k, w, d, filt(k, 'lowpass', 260, 0.7, g), w);
        osc(k, 'sawtooth', 58, w, d, filt(k, 'lowpass', 180, 0.7, gain(k, 0.5, g)));
      }
      break;
    }
    case 'splash':
      n(w, 0.7, 'bandpass', 900, 0.7, 0.6, 0.5);
      for (let i = 0; i < 5; i++) tone('sine', 400 + rnd(i * 5 + w) * 800, w + 0.1 + i * 0.07, 0.12, 0.06, 1200, 0.05);
      break;
    case 'knock':
      for (let i = 0; i < 3; i++) {
        tone('sine', 160, w + i * 0.18, 0.7, 0.1, 90, 0.08);
        n(w + i * 0.18, 0.05, 'bandpass', 900, 0.3, 0.04);
      }
      break;
    case 'whistle':
      tone('sine', 900, w, 0.25, 0.5, 2000, 0.45, 0.05);
      break;
    case 'drumroll': {
      const d = dur > 0.05 ? dur : 2;
      for (let tt = w; tt < w + d; tt += 0.045) snare(k, tt, 0.12 + 0.35 * ((tt - w) / d), dest, 0.05);
      snare(k, w + d, 0.6, dest, 0.25, k.verb);
      kick(k, w + d, 0.8, dest);
      break;
    }
    case 'tada':
      [60, 64, 67, 72].forEach((m, i) => voice(k, 'brass', m, w + i * 0.09, 0.9 - i * 0.09, 0.09, dest, k.verb));
      break;
    case 'glass':
      n(w, 0.05, 'highpass', 3500, 0.9, 0.04);
      for (let i = 0; i < 16; i++) {
        const tt = w + 0.01 + rnd(i * 3.1 + w) * 0.42 * (i / 16 + 0.2);
        tone('sine', 2400 + rnd(i * 7.7 + w) * 4600, tt, 0.16 * (1 - i / 22), 0.08 + rnd(i) * 0.22);
        if (i % 3 === 0) n(tt, 0.04, 'highpass', 5000, 0.3, 0.03);
      }
      break;
    case 'footsteps': {
      const d = dur > 0.05 ? dur : 1.5;
      for (let tt = w, i = 0; tt < w + d; tt += 0.42, i++) {
        tone('sine', 110 + (i % 2) * 14, tt, 0.4, 0.07, 60, 0.05);
        n(tt, 0.06, 'bandpass', 700 + (i % 2) * 250, 0.32, 0.05, 1.1);
        n(tt + 0.09, 0.05, 'bandpass', 1500, 0.12, 0.04, 1);
      }
      break;
    }
    case 'meow': {
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.linearRampToValueAtTime(0.42, w + 0.09);
      g.gain.linearRampToValueAtTime(0.34, w + 0.36);
      g.gain.exponentialRampToValueAtTime(0.0001, w + 0.68);
      const f1 = filt(k, 'bandpass', 900, 2.2, g);
      f1.frequency.setValueAtTime(700, w);
      f1.frequency.linearRampToValueAtTime(1700, w + 0.2);
      f1.frequency.linearRampToValueAtTime(800, w + 0.62);
      const o1 = osc(k, 'sawtooth', 480, w, 0.7, f1);
      o1.frequency.setValueAtTime(460, w);
      o1.frequency.linearRampToValueAtTime(760, w + 0.17);
      o1.frequency.linearRampToValueAtTime(690, w + 0.34);
      o1.frequency.linearRampToValueAtTime(410, w + 0.66);
      break;
    }
    case 'bark':
      for (const at of [0, 0.24]) {
        const g = gain(k, 0, dest);
        env(g, w + at, 0.75, 0.008, 0.13);
        const f1 = filt(k, 'bandpass', 780, 1.1, g);
        osc(k, 'sawtooth', 330, w + at, 0.2, f1, 150, 0.12);
        n(w + at, 0.08, 'bandpass', 1300, 0.3, 0.07, 0.8);
      }
      break;
    case 'birds': {
      const d = dur > 0.05 ? dur : 3;
      for (let tt = w + 0.1, i = 0; tt < w + d - 0.2; i++) {
        const base = 2300 + rnd(i * 4.3 + 1) * 1900;
        const notes = 2 + Math.floor(rnd(i * 2.9) * 4);
        for (let q = 0; q < notes; q++) tone('sine', base * (1 + 0.12 * rnd(i + q * 3)), tt + q * 0.095, 0.2, 0.06, base * (q % 2 ? 1.35 : 0.78), 0.05, 0.01);
        tt += notes * 0.095 + 0.25 + rnd(i * 6.1) * 0.7;
      }
      break;
    }
    case 'fire': {
      const d = dur > 0.05 ? dur : 3;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.linearRampToValueAtTime(0.16, w + Math.min(0.4, d / 4));
      g.gain.setValueAtTime(0.16, w + d - Math.min(0.4, d / 4));
      g.gain.linearRampToValueAtTime(0.0001, w + d);
      noiseSrc(k, w, d, filt(k, 'lowpass', 420, 0.6, g), w);
      for (let i = 0; i < d * 13; i++) n(w + rnd(i * 3.7) * d, 0.02, 'bandpass', 1400 + rnd(i * 5) * 3800, 0.12 + rnd(i) * 0.25, 0.012, 2);
      break;
    }
    case 'ocean': {
      const d = dur > 0.05 ? dur : 4;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      for (let tt = 0; tt < d; tt += 3.4) {
        g.gain.linearRampToValueAtTime(0.3, w + Math.min(d, tt + 1.3));
        g.gain.linearRampToValueAtTime(0.07, w + Math.min(d, tt + 3.3));
      }
      g.gain.linearRampToValueAtTime(0.0001, w + d + 0.05);
      const f1 = filt(k, 'lowpass', 700, 0.5, g);
      for (let tt = 0; tt < d; tt += 3.4) {
        f1.frequency.linearRampToValueAtTime(1900, w + Math.min(d, tt + 1.4));
        f1.frequency.linearRampToValueAtTime(500, w + Math.min(d, tt + 3.3));
      }
      noiseSrc(k, w, d + 0.1, f1, w);
      break;
    }
    case 'crickets': {
      const d = dur > 0.05 ? dur : 3;
      for (let tt = w, i = 0; tt < w + d; tt += 0.62 + rnd(i) * 0.12, i++) for (let q = 0; q < 4; q++) tone('sine', 4300 + (i % 3) * 180, tt + q * 0.045, 0.13, 0.022, undefined, 0.1, 0.004);
      break;
    }
    case 'sizzle': {
      const d = dur > 0.05 ? dur : 1.8;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.linearRampToValueAtTime(0.26, w + 0.05);
      g.gain.linearRampToValueAtTime(0.1, w + d * 0.6);
      g.gain.linearRampToValueAtTime(0.0001, w + d);
      noiseSrc(k, w, d, filt(k, 'highpass', 4200, 0.6, g), w);
      for (let i = 0; i < d * 16; i++) n(w + rnd(i * 2.3) * d, 0.015, 'bandpass', 3500 + rnd(i) * 3500, 0.12, 0.01, 2);
      break;
    }
    case 'pour': {
      const d = dur > 0.05 ? dur : 1.8;
      const g = gain(k, 0, dest);
      g.gain.setValueAtTime(0.0001, w);
      g.gain.linearRampToValueAtTime(0.22, w + 0.08);
      g.gain.setValueAtTime(0.22, w + d - 0.15);
      g.gain.linearRampToValueAtTime(0.0001, w + d);
      const f1 = filt(k, 'bandpass', 700, 1.4, g);
      f1.frequency.setValueAtTime(620, w);
      f1.frequency.linearRampToValueAtTime(1900, w + d);
      noiseSrc(k, w, d, f1, w);
      for (let i = 0; i < d * 14; i++) tone('sine', 500 + (i / (d * 14)) * 900 + rnd(i) * 300, w + rnd(i * 3.3) * d, 0.1, 0.05, 1200 + rnd(i) * 500, 0.04);
      break;
    }
    case 'crunch':
      for (let i = 0; i < 9; i++) n(w + i * 0.022 + rnd(i * 5 + w) * 0.015, 0.03, 'bandpass', 1300 + rnd(i * 3) * 2600, 0.65 * (1 - i / 13), 0.025, 1.4);
      break;
    case 'horn':
      for (const at of [0, 0.32]) for (const f1 of [392, 494]) {
        const g = gain(k, 0, dest);
        env(g, w + at, 0.22, 0.015, at ? 0.42 : 0.18);
        osc(k, 'sawtooth', f1, w + at, at ? 0.5 : 0.24, filt(k, 'lowpass', 1500, 0.8, g));
      }
      break;
    case 'levelup':
      [72, 76, 79, 84, 88].forEach((m, i) => voice(k, 'square', m, w + i * 0.07, 0.07, 0.12, dest));
      break;
    case 'scratch': {
      const g = gain(k, 0, dest);
      env(g, w, 0.5, 0.005, 0.35);
      const f = filt(k, 'bandpass', 1200, 2, g);
      f.frequency.setValueAtTime(600, w);
      f.frequency.exponentialRampToValueAtTime(3000, w + 0.12);
      f.frequency.exponentialRampToValueAtTime(400, w + 0.3);
      noiseSrc(k, w, 0.35, f, w);
      break;
    }
  }
}

export interface Mixed {
  left: Float32Array;
  right: Float32Array;
  warnings: string[];
}

export async function mixAudio(spec: unknown, duration: number, read: Read): Promise<Mixed | null> {
  if (!spec || typeof spec !== 'object') return null;
  const a = spec as Record<string, unknown>;
  const warn: string[] = [];
  const len = Math.max(1, Math.round(duration * RATE));
  const ac = new OfflineAudioContext(2, len, RATE);
  const k: Kit = { ac, noise: makeNoise(ac), verb: ac.createConvolver(), len };
  const comp = ac.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.knee.value = 8;
  comp.ratio.value = 4;
  comp.attack.value = 0.004;
  comp.release.value = 0.2;
  comp.connect(ac.destination);
  const master = ac.createGain();
  master.connect(comp);
  const vol = clamp(num(a.volume, 1), 0, 2);
  const fi = Math.max(0, num(a.fadeIn, 0.15));
  const fo = Math.max(0, num(a.fadeOut, 1.2));
  master.gain.setValueAtTime(fi > 0 ? 0.0001 : vol, 0);
  if (fi > 0) master.gain.linearRampToValueAtTime(vol, Math.min(duration, fi));
  if (fo > 0 && duration > fo + fi) {
    master.gain.setValueAtTime(vol, duration - fo);
    master.gain.linearRampToValueAtTime(0.0001, duration);
  }
  k.verb = makeVerb(ac);
  const verbOut = gain(k, 0.5, master);
  k.verb.connect(verbOut);
  let used = false;
  const duck = gain(k, 1, master);
  const musicOpt = a.music;
  const file = typeof musicOpt === 'string' && /\.[a-z0-9]{2,5}$/i.test(musicOpt) ? musicOpt : typeof a.file === 'string' ? a.file : null;
  if (file) {
    const got = await read(file);
    if ('error' in got) warn.push(`Music "${file}" was not added: ${got.error}`);
    else {
      try {
        const buf = await ac.decodeAudioData(got.data.slice(0));
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        src.connect(gain(k, clamp(num(a.musicVolume, 0.8), 0, 2), duck));
        src.start(0);
        used = true;
      } catch {
        warn.push(`Music "${file}" could not be decoded. Use an mp3, wav, ogg or m4a file.`);
      }
    }
  } else if (musicOpt && musicOpt !== 'none') {
    const mo = typeof musicOpt === 'string' ? { style: musicOpt } : typeof musicOpt === 'object' ? (musicOpt as Record<string, unknown>) : { style: 'upbeat' };
    if (String(mo.style ?? '') !== 'none') {
      music(k, gain(k, clamp(num(mo.volume, 0.6), 0, 2), duck), mo, duration, warn);
      used = true;
    }
  }
  const list = Array.isArray(a.sfx) ? a.sfx : Array.isArray(a.sounds) ? a.sounds : [];
  const sfxBus = gain(k, 0.9, master);
  const seen = new Map<string, number>();
  const quiet = new Set(['tick', 'typing', 'click', 'clock', 'heartbeat', 'beep', 'rain', 'wind', 'engine']);
  for (const item of list.slice(0, 400)) {
    let at = 0;
    let name = '';
    let opts: Record<string, unknown> = {};
    if (Array.isArray(item)) {
      at = num(item[0], 0);
      name = String(item[1] ?? '');
      if (typeof item[2] === 'number') opts = { dur: item[2] };
      else if (item[2] && typeof item[2] === 'object') opts = item[2] as Record<string, unknown>;
    } else if (item && typeof item === 'object') {
      const r = item as Record<string, unknown>;
      at = num(r.at ?? r.t ?? r.time, 0);
      name = String(r.name ?? r.sound ?? r.type ?? '');
      opts = r;
    }
    if (at < 0 || at >= duration) continue;
    const nk = name.toLowerCase().trim();
    const n = seen.get(nk) ?? 0;
    seen.set(nk, n + 1);
    let hash = 0;
    for (let i = 0; i < nk.length; i++) hash += nk.charCodeAt(i) * (i + 1);
    k.cents = opts.pitch !== undefined ? clamp(num(opts.pitch, 0), -24, 24) * 100 : n > 0 ? (rnd(n * 7.31 + hash) - 0.5) * 520 : 0;
    sfx(k, sfxBus, name, at, n > 0 && opts.volume === undefined ? { ...opts, volume: 0.8 + rnd(n * 3.1 + hash) * 0.3 } : opts, warn);
    k.cents = 0;
    used = true;
  }
  for (const [nk, n] of seen) if (n > 5 && !quiet.has(nk)) warn.push(`The sound "${nk}" plays ${n} times. Keep it for the 2 or 3 biggest moments and use different sounds for the rest, or most beats need no sound at all.`);
  const clips = Array.isArray(a.voiceClips) ? (a.voiceClips as { name?: unknown; at?: unknown }[]) : [];
  if (clips.length) {
    const vbus = gain(k, clamp(num(a.voiceVolume, 1), 0, 2), master);
    for (const c of clips.slice(0, 120)) {
      const at = num(c.at, 0);
      if (at >= duration) continue;
      const got = await read(String(c.name ?? ''));
      if ('error' in got) {
        warn.push(`A narration line could not be loaded: ${got.error}`);
        continue;
      }
      try {
        const buf = await ac.decodeAudioData(got.data.slice(0));
        const src = ac.createBufferSource();
        src.buffer = buf;
        src.connect(vbus);
        src.start(at);
        duck.gain.setTargetAtTime(0.28, Math.max(0, at - 0.12), 0.06);
        duck.gain.setTargetAtTime(1, Math.min(duration, at + buf.duration) + 0.05, 0.3);
        used = true;
      } catch {
        warn.push('A narration line could not be decoded.');
      }
    }
  }
  if (typeof a.synth === 'function') {
    try {
      (a.synth as (ac: OfflineAudioContext, out: AudioNode, d: number) => void)(ac, gain(k, 1, master), duration);
      used = true;
    } catch (e) {
      warn.push(`audio.synth failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!used) return warn.length ? { left: new Float32Array(0), right: new Float32Array(0), warnings: warn } : null;
  const out = await ac.startRendering();
  return { left: out.getChannelData(0), right: out.numberOfChannels > 1 ? out.getChannelData(1) : out.getChannelData(0), warnings: [...new Set(warn)].slice(0, 6) };
}
