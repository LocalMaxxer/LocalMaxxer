import { COLORS, Look, Mood, asLook, asleep } from './botface.js';
import { LOGO_L, LOGO_M, LOGO_ORANGE } from './dom.js';
import { M4, Skin, Stage3D, V3, at, ball, block, clamp, coil, lathe, limb, mix, move, outBack, paint, ring, size, smooth, span, tile, turn } from './stage3d.js';

const PAD = 1.34;
const BOARD = 512;
const ROOM = 48e6;
const BEAT = 42;
const AHEAD = 84;
const NEAR = 64;
const PI2 = Math.PI * 2;

interface View {
  key: string;
  once?: boolean;
  draw: (s: Stage3D) => void;
}
interface Sheet {
  pic: HTMLCanvasElement;
  keys: string[];
}
interface Cell {
  sheet: Sheet;
  x: number;
  y: number;
}
interface Figure {
  el: HTMLCanvasElement;
  g: CanvasRenderingContext2D | null;
  px: number;
  last: string;
  pose: (t: number) => View;
}

const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
const day = () => document.documentElement.dataset.theme === 'light';
const steps = (v: number, n: number) => Math.floor((((v % 1) + 1) % 1) * n) / n;
const near = (v: number, n: number) => Math.round(v * n) / n;

function build(s: Stage3D) {
  const half = (from: number, y: number) => Array.from({ length: 11 }, (_, i): [number, number] => {
    const a = from + (i / 10) * (Math.PI / 2);
    return [Math.max(0, Math.cos(a)), y + Math.sin(a)];
  });
  return {
    ball: s.mesh(ball(56)),
    rod: s.mesh(lathe([[1, 0], [1, 1]], 20)),
    eye: s.mesh(lathe([...half(-Math.PI / 2, -1.1), ...half(0, 1.1)], 20)),
    halo: s.mesh(ring(0.72, 0.042, 96)),
    loop: s.mesh(ring(0.66, 0.1, 72)),
    bar: s.mesh(block(1, 0.24, 0.24, 0.07)),
    pipe: s.mesh(coil(64, 14)),
    plate: s.mesh(tile(0.92, 0.215, 0.24, 0.05)),
    back: s.mesh(tile(0.99, 0.235, 0.2, 0.05)),
    mark: s.label(1024, 1024, (c) => {
      c.scale(16, 16);
      c.fillStyle = '#141413';
      c.fill(new Path2D(LOGO_L));
      c.fill(new Path2D(LOGO_M));
    }),
  };
}
type Kit = ReturnType<typeof build>;

let stage: Stage3D | null | undefined;
let kit: Kit;
let lost = 0;
let held = 0;
const cells = new Map<string, Cell>();
const sheets = new Set<Sheet>();

function open(): Stage3D | null {
  if (stage !== undefined) return stage;
  const board = document.createElement('canvas');
  board.width = board.height = BOARD;
  stage = Stage3D.start(board, 512);
  if (!stage) return null;
  kit = build(stage);
  board.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    lost += 1;
    stage = lost > 4 ? null : undefined;
  });
  return stage;
}
export const has3d = (): boolean => !!open();

const tints = new Map<string, V3>();
const tint = (hex: string): V3 => {
  let v = tints.get(hex);
  if (!v) tints.set(hex, (v = paint(hex)));
  return v;
};
const HOT = '#ff5c08';

function skins(look: Look): { body: string; eye: string; extra: string } {
  const l = asLook(look);
  const light = day();
  if (!l.color) return light ? { body: '#1c1b19', eye: '#ffffff', extra: HOT } : { body: '#f4f2ec', eye: '#1c1b19', extra: HOT };
  return { body: COLORS[l.color][1], eye: '#ffffff', extra: l.color === 1 ? (light ? '#1c1b19' : '#f4f2ec') : HOT };
}

interface Pose {
  yaw: number;
  pitch: number;
  lid: number;
  hop: number;
  tilt: number;
  squash: number;
  dot: number;
  wave: number;
  spin: number;
  z: number;
}
const REST: Pose = { yaw: 0, pitch: 0, lid: 1, hop: 0, tilt: 0, squash: 0, dot: 0, wave: -1, spin: -1, z: -1 };

function figure(s: Stage3D, m: M4, look: Look, p: Pose): void {
  const { body, eye, extra } = skins(look);
  const g = at(m, move(0, p.hop - 0.5, 0), turn('z', p.tilt), size(1 + p.squash * 0.5, 1 - p.squash, 1 + p.squash * 0.5), move(0, 0.5, 0));
  const skin: Skin = { color: tint(body), rough: 0.4, coat: 1, glow: body === '#1c1b19' ? 0 : 0.07 };
  s.add(kit.ball, at(g, size(0.5)), skin);
  s.add(kit.rod, at(g, turn('y', p.yaw * 0.3), limb([0, 0.47, 0], [0, 0.65, 0], 0.036)), skin);
  s.add(kit.ball, at(g, move(0, 0.71, 0), size(0.092 + p.dot * 0.012)), { color: tint(extra), rough: 0.3, coat: 1, glow: 0.12 + p.dot * 1.5 });
  for (const k of [-1, 1]) {
    const shut = 1 - p.lid;
    s.add(kit.eye, at(g, turn('y', p.yaw + k * 0.35), turn('x', p.pitch), move(0, 0.03, 0.468), size(0.056 + shut * 0.022, 0.064 * Math.max(0.17, p.lid), 0.045)), { color: tint(eye), rough: 0.25, coat: 0.5, glow: eye === '#ffffff' ? 0.35 : 0 });
  }
  if (p.wave >= 0) s.shine([m[12], m[13] + 0.71, m[14]], 0.1 + p.wave * 0.24, tint(HOT), 1 - p.wave, 0.16);
}

function dream(s: Stage3D, x: number, y: number, k: number, phase: number): void {
  for (const i of [0, 1]) {
    const u = (phase + i * 0.5) % 1;
    const fade = Math.sin(u * Math.PI);
    if (fade < 0.06) continue;
    const r = k * mix(0.5, 0.95, u);
    const g = at(move(x + u * 0.62 * k, y + u * 2.3 * k, 0.12), turn('z', -0.12 + Math.sin(u * 5) * 0.12), turn('y', -0.25), size(r));
    const skin: Skin = { color: tint(day() ? '#55534d' : '#e6e2da'), rough: 0.45, coat: 0.6, fade: fade * 0.98 };
    s.add(kit.bar, at(g, move(0, 0.42, 0)), skin);
    s.add(kit.bar, at(g, turn('z', 0.73), size(1.02, 0.95, 0.9)), skin);
    s.add(kit.bar, at(g, move(0, -0.42, 0)), skin);
  }
}

function moods(m: Mood, t: number, since: number, seed: number): Pose {
  const p = { ...REST };
  if (m === 'work') {
    const k = steps(t / 1.36, 32);
    p.spin = k;
    p.yaw = 0.27 * Math.sin(k * PI2);
    p.hop = 0.035 * Math.abs(Math.sin(k * PI2));
  } else if (m === 'ask') {
    const k = steps(t / 2.6, 40);
    p.tilt = -0.2 * (smooth(span(k, 0.5, 0.62)) - smooth(span(k, 0.86, 0.98)));
    p.hop = 0.06 * Math.abs(Math.sin(span(k, 0.05, 0.42) * PI2));
  } else if (m === 'idle') {
    const [a, b] = [(t + seed * 5.3) % 5.3, (t + seed * 31) % 8.7];
    p.lid = a < 0.05 || (a > 0.12 && a < 0.17) ? 0.45 : a <= 0.12 ? 0.05 : 1;
    p.yaw = near((smooth(span(b, 0, 0.3)) - smooth(span(b, 1.5, 1.8))) * (seed > 0.5 ? 0.3 : -0.3), 12);
  } else {
    p.lid = 0;
    if (m === 'done' && since < 1.2) {
      const k = steps(since / 0.6, 14);
      p.lid = 1;
      p.hop = 0.2 * Math.sin(k * Math.PI);
      p.squash = 0.1 * (1 - span(k, 0, 0.18)) + 0.06 * span(k, 0.88, 1);
    } else if (m === 'soon') {
      const k = steps(t / 0.95, 22);
      p.wave = k;
      p.dot = 1;
      p.hop = 0.03 * Math.abs(Math.sin(k * Math.PI));
      p.z = 0.32;
    } else if (m === 'plan') {
      const k = steps(t / 3, 34);
      p.dot = near(0.5 + 0.5 * Math.cos(k * PI2), 20);
      p.z = k;
    } else {
      const k = steps((t + seed * 3.4) / 3.4, 36);
      p.z = k;
      p.squash = 0.014 * Math.sin(k * PI2);
    }
  }
  return p;
}

const sign = (p: Pose) => Object.values(p).map((v) => Math.round(v * 200)).join('.');

const mouse = { x: -1, y: -1 };
window.addEventListener('pointermove', (e) => {
  [mouse.x, mouse.y] = [e.clientX, e.clientY];
}, { passive: true });

function botPose(look: Look, mood: () => Mood, px: number, el: HTMLCanvasElement, lively = false): (t: number) => View {
  const seed = Math.random();
  let [was, began, yaw, pitch] = [mood(), -99, 0, 0];
  return (t) => {
    const m = mood();
    if (m !== was) [was, began] = [m, t];
    const p = calm.matches ? { ...REST, lid: asleep(m) ? 0 : 1, z: asleep(m) ? 0.4 : -1 } : moods(m, t, t - began, seed);
    const once = px >= NEAR && !calm.matches && (m === 'idle' || m === 'ask');
    if (once) {
      const r = el.getBoundingClientRect();
      const [dx, dy] = mouse.x < 0 ? [0, 0] : [mouse.x - r.left - r.width / 2, mouse.y - r.top - r.height / 2];
      yaw += (clamp(dx / 420, -0.42, 0.42) - yaw) * 0.22;
      pitch += (clamp(dy / 460, -0.34, 0.34) - pitch) * 0.22;
      [p.yaw, p.pitch] = [near(yaw, 60), near(pitch, 60)];
      const close = 1 - clamp(Math.hypot(dx, dy) / (px * 1.1));
      if (close > 0) p.hop = Math.max(p.hop, near(Math.abs(Math.sin(t * 5.4)) * 0.11 * smooth(close), 60));
      if (lively) {
        const turnAt = (t - began) % 4.6;
        const k = (turnAt % 0.56) / 0.56;
        p.tilt += near(0.13 * Math.sin(t * 1.5), 120);
        p.hop = Math.max(p.hop, near(0.035 + 0.035 * Math.sin(t * 3), 120));
        if (turnAt > 3.2 && turnAt < 4.32) {
          const hopAt = ((turnAt - 3.2) % 0.56) / 0.56;
          p.hop = Math.max(p.hop, near(0.2 * Math.sin(hopAt * Math.PI), 120));
          p.squash = near(0.1 * (1 - span(hopAt, 0, 0.2)) + 0.07 * span(hopAt, 0.84, 1), 120);
        } else p.squash = near(0.012 * Math.sin(k * PI2), 200);
      }
    }
    const l = asLook(look).color;
    return {
      key: `b${l}.${sign(p)}`,
      once,
      draw: (s) => {
        s.aim({ eye: [0, 0.86, 3.98], to: [0, 0.17, 0], fov: 0.41, reach: 1.7 });
        if (px >= 28) s.floor(0, 0, 0.74, 1.5, -0.5, 0);
        figure(s, move(0, 0, 0), look, p);
        if (p.spin >= 0) s.add(kit.halo, at(move(0, 0.02 + p.hop * 0.5, 0), turn('x', 0.3), turn('z', 0.24)), { color: tint(skins(look).extra), rough: 0.26, coat: 1, glow: 0.12, run: [1.5, 2, p.spin * 2] });
        if (p.z >= 0) dream(s, 0.5, 0.36, px >= 28 ? 0.19 : 0.25, p.z);
      },
    };
  };
}

function logoPose(): (t: number) => View {
  return (t) => {
    const still = calm.matches ? 0 : 1;
    const hop = near(still * Math.sin(t * 1.9) * 0.045, 200);
    const sway = near(still * Math.sin(t * 1.15) * 0.13, 200);
    const lean = near(still * Math.sin(t * 1.9 + 0.8) * 0.04, 200);
    return {
      key: `l${hop}.${sway}.${lean}`,
      once: true,
      draw: (s) => {
        s.aim({ eye: [0, 0.12, 3.98], to: [0, 0.12, 0], fov: 0.41, reach: 1.7 });
        const g = at(move(0, 0.12 + hop, 0), turn('z', lean), turn('y', sway), size(1.04));
        s.add(kit.back, at(g, move(0, 0, -0.05)), { color: tint(day() ? '#1c1b19' : '#0f0e0d'), rough: 0.55, coat: 0.3 });
        s.add(kit.plate, at(g, move(0, 0, 0.03)), { color: tint(LOGO_ORANGE), rough: 0.34, coat: 1, glow: 0.1, tex: kit.mark, side: 2, box: [0, 0, 0.4907, 0.4907] });
      },
    };
  };
}

function cyclePose(looks: Look[], mood: () => Mood, px: number): (t: number) => View {
  const crew = Array.from({ length: 3 }, (_, i) => asLook(looks.length ? looks[i % looks.length] : { color: 0 }));
  const same = crew.every((c) => c.color === crew[0].color);
  const seed = Math.random();
  return (t) => {
    const m = mood();
    const rest = asleep(m);
    const moving = m === 'work' && !calm.matches;
    const k = moving ? (same ? steps(t / 1.5, 34) / 3 : steps(t / 4.5, 102)) : 0;
    const z = rest ? (calm.matches ? 0.4 : steps((t + seed * 3.4) / 3.4, 36)) : -1;
    const glow = m === 'plan' || m === 'soon' ? near(0.5 + 0.5 * Math.cos(z * PI2), 18) : 0;
    const blink = m === 'idle' && !calm.matches && (t + seed * 5) % 5 < 0.13 ? 0.05 : rest ? 0 : 1;
    return {
      key: `c${crew.map((c) => c.color).join('')}.${m === 'work' ? 1 : rest ? 2 : 0}.${Math.round(k * 1000)}.${Math.round(z * 100)}.${glow}.${blink}`,
      draw: (s) => {
        s.aim({ eye: [0, 2.35, 3.5], to: [0, 0.16, 0], fov: 0.49, reach: 1.9 });
        s.floor(0, 0, 1.12, 1.15, -0.1, 0);
        s.add(kit.loop, turn('y', -k * PI2), { color: tint(HOT), rough: 0.26, coat: 1, glow: 0.06 + glow * 0.5, run: [moving ? 1.3 : 0, 3, k * 6] });
        crew.forEach((look, i) => {
          const a = (i / 3 + k + 0.25) * PI2;
          const hop = moving ? Math.abs(Math.sin((k * 3 + i / 3) * PI2)) * 0.05 : 0;
          figure(s, at(move(0.66 * Math.cos(a), 0.33 + hop, 0.66 * Math.sin(a)), size(0.56)), look, { ...REST, lid: blink, dot: glow });
        });
        if (z >= 0) dream(s, 0.68, 0.56, px >= 30 ? 0.17 : 0.2, z);
      },
    };
  };
}

const seen = new Set<Figure>();
const known = new WeakMap<Element, Figure>();
let timer = 0;

const wide = (px: number) => Math.min(BOARD, Math.round(px * PAD * Math.min(3, window.devicePixelRatio || 1)));

function put(f: Figure, from: HTMLCanvasElement, x: number, y: number, w: number): void {
  if (f.el.width !== w) f.el.width = f.el.height = w;
  f.g ??= f.el.getContext('2d', { willReadFrequently: f.px < NEAR })!;
  f.g.clearRect(0, 0, w, w);
  f.g.drawImage(from, x, y, w, w, 0, 0, w, w);
}

function bake(list: [string, View][], w: number): void {
  const s = open();
  if (!s) return;
  const per = Math.floor(BOARD / w);
  s.day = day();
  list.forEach(([, view], i) => {
    s.view = [(i % per) * w, BOARD - (Math.floor(i / per) + 1) * w, w, w];
    view.draw(s);
    s.render();
  });
  const pic = document.createElement('canvas');
  pic.width = Math.min(list.length, per) * w;
  pic.height = Math.ceil(list.length / per) * w;
  pic.getContext('2d', { willReadFrequently: true })!.drawImage(s.canvas, 0, 0);
  const sheet: Sheet = { pic, keys: list.map(([key]) => key) };
  list.forEach(([key], i) => cells.set(key, { sheet, x: (i % per) * w, y: Math.floor(i / per) * w }));
  sheets.add(sheet);
  held += pic.width * pic.height * 4;
  for (const old of sheets) {
    if (held <= ROOM || old === sheet) break;
    sheets.delete(old);
    held -= old.pic.width * old.pic.height * 4;
    for (const key of old.keys) if (cells.get(key)?.sheet === old) cells.delete(key);
  }
}

function show(list: Figure[], now: number): void {
  const t = now / 1000;
  const mark = (view: View, w: number) => `${view.key}|${w}|${day() ? 1 : 0}`;
  const due: [Figure, string, number][] = [];
  const lacks = new Map<number, { views: Map<string, View>; who: Figure[] }>();
  for (const f of list) {
    const w = wide(f.px);
    const view = f.pose(t);
    const key = mark(view, w);
    if (key === f.last) continue;
    if (view.once) {
      const s = open();
      if (!s) continue;
      s.view = [0, BOARD - w, w, w];
      s.day = day();
      view.draw(s);
      s.render();
      put(f, s.canvas, 0, 0, w);
      f.last = key;
      continue;
    }
    const lack = lacks.get(w);
    if (!cells.has(key) && !lack?.views.has(key)) {
      if (lack) {
        lack.views.set(key, view);
        lack.who.push(f);
      } else lacks.set(w, { views: new Map([[key, view]]), who: [f] });
    }
    due.push([f, key, w]);
  }
  let spare = true;
  for (const [w, { views, who }] of lacks) {
    const room = Math.floor(BOARD / w) ** 2;
    if (spare) {
      spare = false;
      for (const f of who) {
        for (let j = 1; j <= AHEAD && views.size < room; j++) {
          const view = f.pose(t + (j * BEAT) / 1000);
          const key = mark(view, w);
          if (!view.once && !cells.has(key)) views.set(key, view);
        }
      }
    }
    const all = [...views];
    for (let i = 0; i < all.length; i += room) bake(all.slice(i, i + room), w);
  }
  for (const [f, key, w] of due) {
    const cell = cells.get(key);
    if (!cell) continue;
    put(f, cell.sheet.pic, cell.x, cell.y, w);
    f.last = key;
    sheets.delete(cell.sheet);
    sheets.add(cell.sheet);
  }
}

function round(): void {
  timer = 0;
  if (!seen.size || document.hidden) return;
  const now = performance.now();
  show([...seen], now);
  timer = window.setTimeout(round, calm.matches ? 400 : BEAT);
}
const kick = () => {
  if (!timer) round();
};
document.addEventListener('visibilitychange', kick);
const watch = new IntersectionObserver((list) => {
  for (const e of list) {
    const f = known.get(e.target);
    if (!f) continue;
    if (e.isIntersecting) seen.add(f);
    else seen.delete(f);
  }
  kick();
}, { rootMargin: '40px', scrollMargin: '160px' } as IntersectionObserverInit);

let fresh: Figure[] = [];
function enter(): void {
  const list = fresh.filter(({ el }) => {
    const r = (el.parentElement?.parentElement ?? el).getBoundingClientRect();
    return r.width > 0 && r.bottom > -40 && r.top < window.innerHeight + 40;
  });
  fresh = [];
  show(list, performance.now());
}

function make(px: number, cls: string, pose: (el: HTMLCanvasElement) => (t: number) => View): HTMLCanvasElement | null {
  if (!open()) return null;
  const el = document.createElement('canvas');
  const room = px * PAD;
  el.className = `f3 ${cls}`.trim();
  el.setAttribute('aria-hidden', 'true');
  el.width = el.height = 1;
  el.style.width = el.style.height = `${room}px`;
  el.style.margin = `${(px - room) / 2}px`;
  const f: Figure = { el, g: null, px, last: '', pose: pose(el) };
  known.set(el, f);
  if (!fresh.length) window.requestAnimationFrame(enter);
  fresh.push(f);
  watch.observe(el);
  return el;
}

const call = (m: Mood | (() => Mood)) => (typeof m === 'function' ? m : () => m);
export const bot3d = (look: Look, mood: Mood | (() => Mood), px: number, cls: string): HTMLCanvasElement | null => make(px, `bf ${cls}`, (el) => botPose(look, call(mood), px, el, cls === 'lively'));
export const logo3d = (px: number): HTMLCanvasElement | null => make(px, '', () => logoPose());
export const cycle3d = (looks: Look[], mood: Mood | (() => Mood), px: number): HTMLCanvasElement | null => make(px, 'cy', () => cyclePose(looks, call(mood), px));

export interface Way {
  from: number;
  to: number;
  kind: 'plain' | 'on' | 'flow' | 'back';
}
export interface Track {
  canvas: HTMLCanvasElement;
  draw(ways: Way[]): void;
}

let big: Stage3D | null | undefined;
let bigKit: Kit;
let turnNo = 0;

export function track3d(width: number, height: number, rx: number, ry: number): Track | null {
  if (big === undefined) {
    const c = document.createElement('canvas');
    big = Stage3D.start(c, 512);
    if (big) bigKit = build(big);
    c.addEventListener('webglcontextlost', () => { big = undefined; });
  }
  const s = big;
  if (!s) return null;
  const mine = ++turnNo;
  const canvas = s.canvas;
  canvas.className = 'rg-pipe';
  let ways: Way[] = [];
  let going = 0;
  const made = performance.now();
  const born = canvas.isConnected ? -1e9 : made;
  const paintAll = (now: number) => {
    going = 0;
    if (mine !== turnNo || (!canvas.isConnected && now - made > 1500)) return;
    s.fit(width, height, Math.min(2, window.devicePixelRatio || 1));
    s.day = day();
    const far = 34;
    s.aim({ eye: [0, 0, far], to: [0, 0, 0], fov: 2 * Math.atan(height / 200 / far), reach: 5 });
    const [t, grow] = [now / 1000, calm.matches ? 1 : outBack(clamp((now - born) / 420))];
    const idle = tint(day() ? '#ededed' : '#4a4843');
    for (const w of ways) {
      const spotAt = (a: number): V3 => [(rx / 100) * Math.sin(a), (ry / 100) * Math.cos(a), 0];
      if (w.kind === 'back') {
        const long = Math.hypot(rx, ry) * 0.72 * (w.to - w.from);
        const n = Math.max(2, Math.round(long / 15));
        for (let i = 0; i <= n; i++) s.add(bigKit.ball, at(move(...spotAt(mix(w.from, w.to, i / n))), size(0.034 * grow)), { color: idle, rough: 0.4, coat: 0.8 });
        continue;
      }
      const on = w.kind !== 'plain';
      const r = (on ? 0.066 : 0.052) * grow;
      const skin: Skin = { color: on ? tint(HOT) : idle, rough: 0.28, coat: 1, glow: on ? 0.06 : 0, run: w.kind === 'flow' ? [1.6, 2, t * 1.5] : [0, 1, 0] };
      s.add(bigKit.pipe, move(0, 0, 0), { ...skin, coil: [0, 0, r], arc: [w.from, w.to, rx / 100, ry / 100] });
      for (const a of [w.from, w.to]) s.add(bigKit.ball, at(move(...spotAt(a)), size(r)), { ...skin, run: [0, 1, 0] });
    }
    s.render();
    if (!calm.matches && (now - born < 460 || ways.some((w) => w.kind === 'flow'))) next();
  };
  const next = () => {
    if (!going) going = window.setTimeout(() => (document.hidden ? ((going = 0), window.setTimeout(next, 500)) : paintAll(performance.now())), 33);
  };
  return {
    canvas,
    draw: (list) => {
      ways = list;
      paintAll(performance.now());
    },
  };
}
