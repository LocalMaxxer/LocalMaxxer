type C = CanvasRenderingContext2D;
type Opts = Record<string, any>;

const TAU = Math.PI * 2;
const num = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const clamp = (x: number, a: number, b: number): number => Math.min(b, Math.max(a, x));
const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;
const seg = (t: number, a: number, b: number): number => clamp((t - a) / (b - a || 1e-9), 0, 1);
const ease = (x: number): number => {
  const k = clamp(x, 0, 1);
  return k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
};
const easeIn = (x: number): number => Math.pow(clamp(x, 0, 1), 3);
const easeOut = (x: number): number => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const easeBack = (x: number): number => {
  const k = clamp(x, 0, 1);
  return 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
};
const bounce = (x: number): number => {
  let k = clamp(x, 0, 1);
  const n = 7.5625;
  const d = 2.75;
  if (k < 1 / d) return n * k * k;
  if (k < 2 / d) return n * (k -= 1.5 / d) * k + 0.75;
  if (k < 2.5 / d) return n * (k -= 2.25 / d) * k + 0.9375;
  return n * (k -= 2.625 / d) * k + 0.984375;
};
const elastic = (x: number): number => {
  const k = clamp(x, 0, 1);
  if (k === 0 || k === 1) return k;
  return Math.pow(2, -10 * k) * Math.sin((k * 10 - 0.75) * (TAU / 3)) + 1;
};
const rand = (seed: number): number => {
  const s = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return s - Math.floor(s);
};
const pulse = (t: number, speed = 1): number => 0.5 - 0.5 * Math.cos(t * speed * TAU);

function scenes(t: number, lengths: number[]): { i: number; k: number; start: number; end: number; local: number } {
  let start = 0;
  const list = Array.isArray(lengths) && lengths.length ? lengths : [1];
  for (let i = 0; i < list.length; i++) {
    const end = start + Math.max(0.001, num(list[i], 1));
    if (t < end || i === list.length - 1) return { i, k: seg(t, start, end), start, end, local: t - start };
    start = end;
  }
  return { i: 0, k: 0, start: 0, end: 1, local: t };
}

function fade(t: number, a: number, b: number, f = 0.4): number {
  return Math.min(seg(t, a, a + f), 1 - seg(t, b - f, b));
}

function along(points: number[][], k: number): { x: number; y: number; angle: number } {
  const pts = (Array.isArray(points) ? points : []).filter((p) => Array.isArray(p) && p.length >= 2);
  if (pts.length === 0) return { x: 0, y: 0, angle: 0 };
  if (pts.length === 1) return { x: pts[0][0], y: pts[0][1], angle: 0 };
  const lens: number[] = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    lens.push(l);
    total += l;
  }
  let d = clamp(k, 0, 1) * total;
  for (let i = 0; i < lens.length; i++) {
    if (d <= lens[i] || i === lens.length - 1) {
      const u = lens[i] ? clamp(d / lens[i], 0, 1) : 0;
      const a = pts[i];
      const b = pts[i + 1];
      return { x: lerp(a[0], b[0], u), y: lerp(a[1], b[1], u), angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    d -= lens[i];
  }
  const z = pts[pts.length - 1];
  return { x: z[0], y: z[1], angle: 0 };
}

const typewriter = (text: string, k: number): string => {
  const s = String(text ?? '');
  return s.slice(0, Math.round(clamp(k, 0, 1) * s.length));
};

function fmtNum(n: number, decimals = 0): string {
  const v = num(n, 0);
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

function compact(n: number): string {
  const v = num(n, 0);
  const a = Math.abs(v);
  const f = (x: number, s: string) => `${x >= 100 ? Math.round(x) : Math.round(x * 10) / 10}${s}`;
  if (a >= 1e12) return (v < 0 ? '-' : '') + f(a / 1e12, 'T');
  if (a >= 1e9) return (v < 0 ? '-' : '') + f(a / 1e9, 'B');
  if (a >= 1e6) return (v < 0 ? '-' : '') + f(a / 1e6, 'M');
  if (a >= 1e3) return (v < 0 ? '-' : '') + f(a / 1e3, 'K');
  return String(Math.round(v));
}

function parseColor(c: string): [number, number, number, number] | null {
  const s = String(c ?? '').trim();
  let m = /^#([0-9a-f]{3,8})$/i.exec(s);
  if (m) {
    let h = m[1];
    if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join('');
    const v = parseInt(h.slice(0, 6), 16);
    return [(v >> 16) & 255, (v >> 8) & 255, v & 255, h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1];
  }
  m = /^rgba?\(([^)]+)\)$/i.exec(s);
  if (m) {
    const p = m[1].split(/[\s,/]+/).filter(Boolean).map(Number);
    return [p[0] || 0, p[1] || 0, p[2] || 0, p.length > 3 ? p[3] : 1];
  }
  return null;
}

const rgba = (r: number, g: number, b: number, a: number) => `rgba(${Math.round(clamp(r, 0, 255))},${Math.round(clamp(g, 0, 255))},${Math.round(clamp(b, 0, 255))},${clamp(a, 0, 1)})`;

function shade(color: string, amount: number): string {
  const c = parseColor(color);
  if (!c) return color;
  const k = clamp(num(amount, 0), -1, 1);
  const f = (v: number) => (k < 0 ? v * (1 + k) : v + (255 - v) * k);
  return rgba(f(c[0]), f(c[1]), f(c[2]), c[3]);
}

function mix(a: string, b: string, k: number): string {
  const x = parseColor(a);
  const y = parseColor(b);
  if (!x || !y) return k < 0.5 ? a : b;
  const u = clamp(num(k, 0), 0, 1);
  return rgba(lerp(x[0], y[0], u), lerp(x[1], y[1], u), lerp(x[2], y[2], u), lerp(x[3], y[3], u));
}

function alpha(color: string, a: number): string {
  const c = parseColor(color);
  return c ? rgba(c[0], c[1], c[2], c[3] * clamp(num(a, 1), 0, 1)) : color;
}

const hsl = (h: number, s = 70, l = 55, a = 1): string => `hsla(${num(h, 0)},${num(s, 70)}%,${num(l, 55)}%,${num(a, 1)})`;

let softInk = 0;
function fillStroke(ctx: C, fill?: string, stroke?: string, lw?: number) {
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    const soft = softInk > 0 && stroke === INK;
    ctx.strokeStyle = soft && typeof fill === 'string' && fill.startsWith('#') ? shade(fill, -0.48) : stroke;
    ctx.lineWidth = (lw ?? 3) * (soft ? 0.7 : 1);
    ctx.stroke();
  }
}

let litPad: C | null = null;
function litThing(ctx: C, box: [number, number, number, number], light: number, fn: (g: C) => void, amount = 1) {
  const m = ctx.getTransform();
  const z = Math.max(0.2, Math.hypot(m.a, m.b));
  const [bx, by, bw, bh] = box;
  const k = Math.min(z, 2400 / bw, 2400 / bh);
  const w = Math.max(1, Math.ceil(bw * k));
  const h = Math.max(1, Math.ceil(bh * k));
  if (softInk > 0 || !(bw > 0) || w < 4 || h < 4) {
    fn(ctx);
    return;
  }
  if (!litPad) litPad = document.createElement('canvas').getContext('2d') as C;
  const g = litPad;
  if (g.canvas.width < w || g.canvas.height < h) {
    g.canvas.width = Math.max(g.canvas.width, w);
    g.canvas.height = Math.max(g.canvas.height, h);
  }
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.clearRect(0, 0, g.canvas.width, g.canvas.height);
  g.setTransform(k, 0, 0, k, -bx * k, -by * k);
  softInk++;
  try {
    fn(g);
  } finally {
    softInk--;
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalCompositeOperation = 'source-atop';
  const q = g.createLinearGradient(light > 0 ? 0 : w, h * 0.1, light > 0 ? w : 0, h);
  q.addColorStop(0.1, `rgba(255,250,235,${0.24 * amount})`);
  q.addColorStop(0.46, 'rgba(255,250,235,0)');
  q.addColorStop(0.56, 'rgba(26,10,44,0)');
  q.addColorStop(1, `rgba(26,10,44,${0.34 * amount})`);
  g.fillStyle = q;
  g.fillRect(0, 0, w, h);
  g.restore();
  ctx.drawImage(g.canvas, 0, 0, w, h, bx, by, bw, bh);
}

function circle(ctx: C, x: number, y: number, r: number, fill?: string, stroke?: string, lw?: number) {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0, num(r, 0)), 0, TAU);
  fillStroke(ctx, fill, stroke, lw);
}

function ellipse(ctx: C, x: number, y: number, rx: number, ry: number, fill?: string, angle = 0, stroke?: string, lw?: number) {
  ctx.beginPath();
  ctx.ellipse(x, y, Math.max(0, num(rx, 0)), Math.max(0, num(ry, 0)), num(angle, 0), 0, TAU);
  fillStroke(ctx, fill, stroke, lw);
}

function rect(ctx: C, x: number, y: number, w: number, h: number, fill?: string, radius = 0, stroke?: string, lw?: number) {
  ctx.beginPath();
  const r = clamp(num(radius, 0), 0, Math.min(Math.abs(w), Math.abs(h)) / 2);
  if (r > 0) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
  fillStroke(ctx, fill, stroke, lw);
}

function line(ctx: C, x1: number, y1: number, x2: number, y2: number, color = '#ffffff', width = 4) {
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.stroke();
}

function arrow(ctx: C, x1: number, y1: number, x2: number, y2: number, color = '#ffffff', width = 6, k = 1) {
  const p = clamp(num(k, 1), 0, 1);
  const ex = lerp(x1, x2, p);
  const ey = lerp(y1, y2, p);
  line(ctx, x1, y1, ex, ey, color, width);
  if (p <= 0.02) return;
  const a = Math.atan2(ey - y1, ex - x1);
  const s = width * 3.2;
  ctx.beginPath();
  ctx.moveTo(ex + Math.cos(a) * s * 0.4, ey + Math.sin(a) * s * 0.4);
  ctx.lineTo(ex - Math.cos(a - 0.5) * s, ey - Math.sin(a - 0.5) * s);
  ctx.lineTo(ex - Math.cos(a + 0.5) * s, ey - Math.sin(a + 0.5) * s);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function polygon(ctx: C, points: number[][], fill?: string, stroke?: string, lw?: number) {
  const pts = (Array.isArray(points) ? points : []).filter((p) => Array.isArray(p) && p.length >= 2);
  if (pts.length < 2) return;
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  ctx.closePath();
  fillStroke(ctx, fill, stroke, lw);
}

function star(ctx: C, x: number, y: number, r: number, fill = '#ffd34d', points = 5, angle = 0) {
  const n = Math.max(3, Math.round(num(points, 5)));
  ctx.beginPath();
  for (let i = 0; i < n * 2; i++) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = angle - Math.PI / 2 + (i * Math.PI) / n;
    const px = x + Math.cos(a) * rr;
    const py = y + Math.sin(a) * rr;
    if (i === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function heart(ctx: C, x: number, y: number, size: number, fill = '#ff4d6d') {
  const s = num(size, 40) / 2;
  ctx.beginPath();
  ctx.moveTo(x, y + s * 0.9);
  ctx.bezierCurveTo(x - s * 1.6, y - s * 0.1, x - s * 0.7, y - s * 1.3, x, y - s * 0.45);
  ctx.bezierCurveTo(x + s * 0.7, y - s * 1.3, x + s * 1.6, y - s * 0.1, x, y + s * 0.9);
  ctx.fillStyle = fill;
  ctx.fill();
}

function at(ctx: C, x: number, y: number, angle: number, scale: number, fn: () => void) {
  ctx.save();
  ctx.translate(num(x, 0), num(y, 0));
  ctx.rotate(num(angle, 0));
  const s = num(scale, 1);
  ctx.scale(s, s);
  try {
    fn();
  } finally {
    ctx.restore();
  }
}

const FONT = "'Segoe UI Variable Display', 'Segoe UI', Inter, system-ui, Arial, sans-serif";
const FONTS: Record<string, string> = {
  display: FONT,
  clean: "'Segoe UI', Inter, system-ui, Arial, sans-serif",
  condensed: "Bahnschrift, 'Arial Narrow', 'Roboto Condensed', sans-serif",
  serif: "Georgia, Cambria, 'Times New Roman', serif",
  mono: "Consolas, 'Cascadia Mono', Menlo, monospace",
  meme: "Impact, 'Arial Black', sans-serif",
  hand: "'Segoe Print', 'Comic Sans MS', cursive",
  own: "'Sitka Display', 'Iowan Old Style', 'Palatino Linotype', Georgia, Cambria, 'Noto Serif', serif",
};
const OWN = '#fbfaf8';
const OWN_INK = '#161310';
const OWN_TRACK = -0.015;
const SHADED = new Set<string>();
function ownBand(ctx: C, y: number, size: number, a: number) {
  const g = ctx.createLinearGradient(0, y - size * 2.3, 0, y + size * 2.5);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(0.42, `rgba(0,0,0,${0.5 * a})`);
  g.addColorStop(0.6, `rgba(0,0,0,${0.5 * a})`);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.fillStyle = g;
  ctx.fillRect(-ctx.canvas.width, y - size * 2.3, ctx.canvas.width * 3, size * 4.8);
  ctx.restore();
}
function ownWord(ctx: C, s: string, x: number, y: number, w: number, size: number, k: number, ink: string, hot: boolean) {
  if (k <= 0) return;
  const e = easeOut(clamp(k, 0, 1));
  const dark = ink === OWN_INK;
  ctx.save();
  ctx.globalAlpha *= e;
  if (k < 1) ctx.filter = `blur(${((1 - e) * size * 0.11).toFixed(2)}px)`;
  ctx.shadowColor = dark ? 'transparent' : 'rgba(0,0,0,0.55)';
  ctx.shadowBlur = size * 0.24;
  ctx.shadowOffsetY = size * 0.04;
  if (hot && !dark) {
    const c = ctx.createLinearGradient(x, y - size * 0.4, x + w, y + size * 0.35);
    c.addColorStop(0, '#ffd9b5');
    c.addColorStop(1, '#ff9a52');
    ctx.fillStyle = c;
  } else ctx.fillStyle = hot ? '#e8590c' : ink;
  ctx.fillText(s, x, y + (1 - e) * size * 0.15);
  ctx.restore();
}
const fontOf = (f: unknown): string => (typeof f === 'string' && f ? FONTS[f] ?? f : FONT);
const NOTES = new Set<string>();
export function kitNote(s: string) {
  if (NOTES.size < 12) NOTES.add(s);
}
let lineOf: (e: Error) => string = () => '';
let forgiving = false;
function missing(what: string): void {
  if (NOTES.size >= 12) return;
  const at = lineOf(new Error(what));
  kitNote(`A value was missing or not a number (NaN) in ${what}${at}, so that shape is wrong or not visible. Check that every parameter you pass there is defined and in the right order.`);
}
export function forgive(find: (e: Error) => string): void {
  lineOf = find;
  if (forgiving) return;
  forgiving = true;
  const p = CanvasRenderingContext2D.prototype;
  const { createRadialGradient, createLinearGradient, arc, ellipse, arcTo, roundRect } = p;
  const real = (v: number, what: string): number => {
    if (Number.isFinite(v)) return v;
    missing(what);
    return 0;
  };
  p.createRadialGradient = function (x0, y0, r0, x1, y1, r1) {
    const f = (v: number) => real(v, 'a radial gradient');
    return createRadialGradient.call(this, f(x0), f(y0), Math.max(0, f(r0)), f(x1), f(y1), Math.max(0, f(r1)));
  };
  p.createLinearGradient = function (x0, y0, x1, y1) {
    const f = (v: number) => real(v, 'a linear gradient');
    return createLinearGradient.call(this, f(x0), f(y0), f(x1), f(y1));
  };
  p.arc = function (x, y, r, a, b, ccw) {
    if (!Number.isFinite(x + y + r)) missing('a circle');
    arc.call(this, x, y, Math.max(0, r), a, b, ccw);
  };
  p.ellipse = function (x, y, rx, ry, rot, a, b, ccw) {
    if (!Number.isFinite(x + y + rx + ry)) missing('an ellipse');
    ellipse.call(this, x, y, Math.max(0, rx), Math.max(0, ry), rot, a, b, ccw);
  };
  p.arcTo = function (x1, y1, x2, y2, r) {
    arcTo.call(this, x1, y1, x2, y2, Math.max(0, r));
  };
  p.roundRect = function (x, y, w, h, radii) {
    const pos = (v: unknown) => (typeof v === 'number' ? Math.max(0, Number.isFinite(v) ? v : 0) : v);
    roundRect.call(this, x, y, w, h, (Array.isArray(radii) ? radii.map(pos) : pos(radii)) as number);
  };
  const g = CanvasGradient.prototype;
  const { addColorStop } = g;
  g.addColorStop = function (k, color) {
    const at = Number.isFinite(k) ? Math.min(1, Math.max(0, k)) : 0;
    try {
      addColorStop.call(this, at, color);
    } catch {
      kitNote(`"${String(color).slice(0, 40)}" is not a color${lineOf(new Error('color'))}. Use hex colors like "#ff7a2f".`);
      addColorStop.call(this, at, 'rgba(0,0,0,0)');
    }
  };
}
export function takeNotes(): string[] {
  const a = [...NOTES];
  NOTES.clear();
  return a;
}

function text(ctx: C, str: unknown, x: number, y: number, o: Opts = {}): number {
  const size = num(o.size, 64);
  const weight = o.weight ?? 'bold';
  ctx.font = `${weight} ${size}px ${fontOf(o.font)}`;
  ctx.textAlign = o.align ?? 'center';
  ctx.textBaseline = o.baseline ?? 'middle';
  const lh = size * num(o.lineHeight, 1.2);
  const lines: string[] = [];
  const maxW = num(o.maxWidth, 0);
  for (const para of String(str ?? '').split('\n')) {
    if (!maxW) {
      lines.push(para);
      continue;
    }
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && ctx.measureText(next).width > maxW) {
        lines.push(cur);
        cur = w;
      } else cur = next;
    }
    lines.push(cur);
  }
  const top = y - ((lines.length - 1) * lh) / 2;
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  if (o.shadow) {
    ctx.shadowColor = typeof o.shadow === 'string' ? o.shadow : 'rgba(0,0,0,0.6)';
    ctx.shadowBlur = size * 0.25;
    ctx.shadowOffsetY = size * 0.06;
  }
  lines.forEach((l, i) => {
    if (o.stroke) {
      ctx.lineJoin = 'round';
      ctx.strokeStyle = o.stroke;
      ctx.lineWidth = num(o.strokeWidth, size * 0.12);
      ctx.strokeText(l, x, top + i * lh);
    }
    ctx.fillStyle = o.color ?? '#ffffff';
    ctx.fillText(l, x, top + i * lh);
  });
  ctx.restore();
  return lines.length * lh;
}

function freeText(ctx: C, str: unknown, x: number, y: number, o: Opts = {}): number {
  const s = String(str ?? '');
  const size = num(o.size, 64);
  if (s.trim().length < 2 || o.baseline) return text(ctx, str, x, y, o);
  ctx.save();
  ctx.font = `${o.weight ?? 'bold'} ${size}px ${fontOf(o.font)}`;
  const full = Math.max(...s.split('\n').map((l) => ctx.measureText(l).width));
  const most = num(o.maxWidth, 0);
  const rows = s.split('\n').length + (most > 0 && full > most ? Math.ceil(full / most) - 1 : 0);
  const w = most > 0 ? Math.min(full, most) : full;
  const h = rows * size * num(o.lineHeight, 1.2);
  const x0 = o.align === 'left' ? x : o.align === 'right' ? x - w : x - w / 2;
  const mark = titleKey(ctx, s, x, y);
  placeTitle(ctx, mark, [x0, y - h / 2, x0 + w, y + h / 2], num(o.alpha, 1));
  const rim = tasting || o.stroke ? undefined : RIMS.get(mark);
  const r = text(ctx, str, x, y, o.stroke ? o : { ...o, ...(rim ? { stroke: rim } : {}), color: readable(ctx, mark, [x0, y - h / 2, x0 + w, y + h / 2], String(o.color ?? '#ffffff')) });
  ctx.restore();
  return r;
}
function pullIn(ctx: C, x0: number, y0: number, x1: number, y1: number): [number, number] {
  const m = ctx.getTransform();
  if (Math.abs(m.b) > 0.2 * Math.abs(m.a) || !m.a || !m.d) return [0, 0];
  const go = (a: number, e: number, p: number, q: number, full: number): number => {
    const u = a * p + e;
    const v = a * q + e;
    const pad = full * 0.03;
    if (v < 0 || u > full || v - u > full - pad * 2) return 0;
    return u < pad ? (pad - u) / a : v > full - pad ? (full - pad - v) / a : 0;
  };
  return [go(m.a, m.e, x0, x1, ctx.canvas.width), go(m.d, m.f, y0, y1, ctx.canvas.height)];
}
function bubble(ctx: C, x: number, y: number, str: unknown, o: Opts = {}) {
  const size = num(o.size, 44);
  ctx.font = `${o.weight ?? 'bold'} ${size}px ${fontOf(o.font)}`;
  const maxW = num(o.maxWidth, size * 12);
  const words = String(str ?? '').split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (cur && ctx.measureText(next).width > maxW) {
      lines.push(cur);
      cur = w;
    } else cur = next;
  }
  if (cur) lines.push(cur);
  const lh = size * 1.25;
  const tw = Math.max(size * 2, ...lines.map((l) => ctx.measureText(l).width));
  const pad = size * 0.6;
  const w = tw + pad * 2;
  const h = lines.length * lh + pad * 1.4;
  const side = o.side === 'left' ? -1 : 1;
  let bx = x + side * size * 0.6 - (side < 0 ? w : 0);
  let by = y - size * 1.2 - h;
  const pull = pullIn(ctx, bx, by, bx + w, by + h);
  bx += pull[0];
  by += pull[1];
  const fill = o.fill ?? '#fffaf0';
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  rect(ctx, bx + size * 0.1, by + size * 0.16, w, h, 'rgba(30,12,44,0.24)', size * 0.7);
  rect(ctx, bx, by, w, h, fill, size * 0.7);
  ctx.beginPath();
  const tx = clamp(side > 0 ? bx + size * 0.6 : bx + w - size * 0.6, bx + size * 0.7, bx + w - size * 0.7);
  ctx.moveTo(tx, by + h - 1);
  ctx.lineTo(x, y);
  ctx.lineTo(tx + side * size * 1.1, by + h - 1);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = o.color ?? '#3a2230';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  lines.forEach((l, i) => ctx.fillText(l, bx + w / 2, by + pad * 0.7 + lh * (i + 0.5)));
  ctx.restore();
}

function limb(ctx: C, x: number, y: number, a1: number, l1: number, a2: number, l2: number, width: number, color: string, end?: (x: number, y: number, a: number) => void) {
  const mx = x + Math.sin(a1) * l1;
  const my = y + Math.cos(a1) * l1;
  const ex = mx + Math.sin(a2) * l2;
  const ey = my + Math.cos(a2) * l2;
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(mx, my);
  ctx.lineTo(ex, ey);
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke();
  end?.(ex, ey, a2);
}

interface Pose {
  legF: [number, number];
  legB: [number, number];
  armF: [number, number];
  armB: [number, number];
  lift: number;
  lean: number;
  hip: number;
}

function poseOf(name: string, t: number): Pose {
  const p = t * TAU;
  switch (name) {
    case 'walk': {
      const s = Math.sin(p * 0.9);
      return { legF: [0.42 * s, 0.5 * Math.max(0, -Math.cos(p * 0.9))], legB: [-0.42 * s, 0.5 * Math.max(0, Math.cos(p * 0.9))], armF: [-0.45 * s, 0.25], armB: [0.45 * s, 0.25], lift: Math.abs(Math.sin(p * 0.9)) * 0.015, lean: 0.03, hip: 0 };
    }
    case 'run': {
      const s = Math.sin(p * 1.4);
      return { legF: [0.85 * s, 1.1 * Math.max(0, -Math.cos(p * 1.4)) + 0.2], legB: [-0.85 * s, 1.1 * Math.max(0, Math.cos(p * 1.4)) + 0.2], armF: [-0.9 * s, 1.4], armB: [0.9 * s, 1.4], lift: Math.abs(Math.sin(p * 1.4)) * 0.05, lean: 0.18, hip: 0 };
    }
    case 'wave':
      return { legF: [0.06, 0], legB: [-0.06, 0], armF: [Math.PI - 0.5, -0.5 + 0.45 * Math.sin(p * 1.6)], armB: [-0.12, 0.1], lift: 0, lean: 0, hip: 0 };
    case 'point':
      return { legF: [0.08, 0], legB: [-0.08, 0], armF: [Math.PI / 2 + 0.05, 0], armB: [-0.1, 0.15], lift: 0, lean: 0, hip: 0 };
    case 'cheer': {
      const b = Math.abs(Math.sin(p * 1.2));
      return { legF: [0.12, 0.2 * b], legB: [-0.12, 0.2 * b], armF: [Math.PI - 0.45, 0.1], armB: [-(Math.PI - 0.45), -0.1], lift: b * 0.06, lean: 0, hip: 0 };
    }
    case 'jump': {
      const j = Math.abs(Math.sin(p * 0.75));
      return { legF: [0.35 * (1 - j), 0.9 * (1 - j)], legB: [0.25 * (1 - j), 0.9 * (1 - j)], armF: [Math.PI * 0.85 * j, 0.2], armB: [-Math.PI * 0.85 * j, -0.2], lift: j * 0.3, lean: 0, hip: 0 };
    }
    case 'dance': {
      const s = Math.sin(p * 1.5);
      return { legF: [0.25 + 0.2 * s, 0.3 * Math.max(0, s)], legB: [-0.25 + 0.2 * s, 0.3 * Math.max(0, -s)], armF: [Math.PI * 0.75 + 0.5 * s, 0.6], armB: [-Math.PI * 0.4 + 0.6 * s, -0.6], lift: Math.abs(s) * 0.03, lean: 0.12 * s, hip: 0 };
    }
    case 'sit':
      return { legF: [Math.PI / 2, -Math.PI / 2], legB: [Math.PI / 2 - 0.1, -Math.PI / 2 + 0.1], armF: [0.6, 0.6], armB: [0.5, 0.6], lift: 0, lean: -0.05, hip: 0.24 };
    case 'think':
      return { legF: [0.06, 0], legB: [-0.06, 0], armF: [0.3, Math.PI - 0.3], armB: [0.1, 1.2], lift: 0, lean: 0, hip: 0 };
    default:
      return { legF: [0.06, 0], legB: [-0.06, 0], armF: [0.14 + 0.03 * Math.sin(p * 0.4), 0.12], armB: [-0.14, 0.12], lift: 0.004 * Math.sin(p * 0.4), lean: 0, hip: 0 };
  }
}

function person(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const S = Math.max(4, num(size, 300));
  const t = num(o.t, 0);
  const poseName = String(o.pose ?? 'stand');
  const pose = poseOf(poseName, t);
  const facing = num(o.facing, 1) < 0 ? -1 : num(o.facing, 1) === 0 ? 0 : 1;
  const dir = facing === 0 ? 1 : facing;
  const skin = o.skin ?? '#f1c27d';
  const shirt = o.shirt ?? '#ff6a14';
  const pants = o.pants ?? '#2f3b52';
  const hair = o.hair ?? '#3b2a20';
  const shoes = o.shoes ?? '#1d1d1d';
  const hairStyle = String(o.hairStyle ?? 'short');
  const mood = String(o.mood ?? 'happy');
  const lw = S * 0.075;
  const thigh = S * 0.235;
  const shin = S * 0.225;
  const upper = S * 0.17;
  const fore = S * 0.17;
  const r = S * 0.115;
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  ctx.translate(x, y - pose.lift * S);
  ctx.scale(dir, 1);
  const hipY = -S * 0.46 + pose.hip * S;
  const shoulderY = -S * 0.77 + pose.hip * S;
  const lean = pose.lean;
  const sx = Math.sin(lean) * (hipY - shoulderY);
  const foot = (fx: number, fy: number) => ellipse(ctx, fx + S * 0.03, fy + lw * 0.15, S * 0.06, S * 0.032, shoes);
  const hand = (hx: number, hy: number) => circle(ctx, hx, hy, lw * 0.62, skin);
  const legB = shade(pants, -0.22);
  const armBc = shade(shirt, -0.22);
  ellipse(ctx, 0, lw * 0.3 + pose.lift * S, S * 0.16, S * 0.025, 'rgba(0,0,0,0.25)');
  if (poseName === 'sit' && o.chair !== false) {
    const cc = typeof o.chair === 'string' ? o.chair : '#8d6e63';
    rect(ctx, -S * 0.16, hipY - S * 0.42, S * 0.05, S * 0.44, shade(cc, -0.15), S * 0.015);
    rect(ctx, -S * 0.16, hipY + S * 0.02, S * 0.36, S * 0.05, cc, S * 0.015);
    rect(ctx, -S * 0.14, hipY + S * 0.06, S * 0.04, -hipY - S * 0.06, shade(cc, -0.15));
    rect(ctx, S * 0.14, hipY + S * 0.06, S * 0.04, -hipY - S * 0.06, shade(cc, -0.15));
  }
  limb(ctx, -S * 0.02, hipY, pose.legB[0], thigh, pose.legB[0] - Math.abs(pose.legB[1]), shin, lw, legB, foot);
  limb(ctx, sx - S * 0.02, shoulderY + S * 0.03, pose.armB[0], upper, pose.armB[0] + pose.armB[1], fore, lw * 0.85, armBc, hand);
  ctx.beginPath();
  ctx.moveTo(sx - S * 0.1, shoulderY);
  ctx.lineTo(sx + S * 0.1, shoulderY);
  ctx.lineTo(S * 0.095, hipY + S * 0.03);
  ctx.lineTo(-S * 0.095, hipY + S * 0.03);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.lineWidth = S * 0.05;
  ctx.strokeStyle = shirt;
  ctx.stroke();
  ctx.fillStyle = shirt;
  ctx.fill();
  rect(ctx, -S * 0.1, hipY - S * 0.01, S * 0.2, S * 0.06, pants, S * 0.02);
  limb(ctx, S * 0.02, hipY, pose.legF[0], thigh, pose.legF[0] - Math.abs(pose.legF[1]), shin, lw, pants, foot);
  const hx = sx + Math.sin(lean) * S * 0.05;
  const hy = shoulderY - r * 1.05;
  rect(ctx, hx - S * 0.025, shoulderY - r * 0.35, S * 0.05, r * 0.5, skin, S * 0.01);
  if (hairStyle === 'long') {
    ctx.beginPath();
    ctx.moveTo(hx - r * 1.05, hy - r * 0.1);
    ctx.quadraticCurveTo(hx - r * 1.2, hy + r * 1.5, hx - r * 0.4, hy + r * 1.55);
    ctx.lineTo(hx + r * 0.6, hy + r * 1.55);
    ctx.quadraticCurveTo(hx + r * 1.15, hy + r * 1.2, hx + r * 1.05, hy - r * 0.1);
    ctx.closePath();
    ctx.fillStyle = hair;
    ctx.fill();
  }
  circle(ctx, hx, hy, r, skin);
  if (hairStyle !== 'bald' && hairStyle !== 'none') {
    ctx.beginPath();
    ctx.arc(hx, hy, r * 1.04, Math.PI * 0.98, Math.PI * 2.02);
    ctx.quadraticCurveTo(hx + r * 0.3, hy - r * 0.35, hx - r * 1.02, hy - r * 0.05);
    ctx.closePath();
    ctx.fillStyle = hair;
    ctx.fill();
    if (hairStyle === 'bun') circle(ctx, hx - r * 0.3, hy - r * 1.15, r * 0.42, hair);
  }
  if (o.hat) {
    rect(ctx, hx - r * 1.25, hy - r * 0.75, r * 2.5, r * 0.22, o.hat, r * 0.1);
    rect(ctx, hx - r * 0.8, hy - r * 1.55, r * 1.6, r * 0.9, o.hat, r * 0.2);
  }
  const look = facing === 0 ? 0 : r * 0.28;
  const blink = Math.sin(t * 2.3 + 1.7) > 0.985 ? 0.15 : 1;
  ellipse(ctx, hx + look - r * 0.34, hy - r * 0.08, r * 0.1, r * 0.14 * blink, '#1b1b1b');
  ellipse(ctx, hx + look + r * 0.3, hy - r * 0.08, r * 0.1, r * 0.14 * blink, '#1b1b1b');
  if (o.glasses) {
    ctx.lineWidth = r * 0.08;
    ctx.strokeStyle = typeof o.glasses === 'string' ? o.glasses : '#222222';
    circle(ctx, hx + look - r * 0.34, hy - r * 0.08, r * 0.24, undefined, ctx.strokeStyle as string, r * 0.08);
    circle(ctx, hx + look + r * 0.3, hy - r * 0.08, r * 0.24, undefined, ctx.strokeStyle as string, r * 0.08);
  }
  const mx = hx + look * 0.8;
  const my = hy + r * 0.42;
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#7a2e2e';
  ctx.lineWidth = r * 0.1;
  const talk = o.talking ? Math.abs(Math.sin(t * 11)) : 0;
  if (talk > 0.05 || mood === 'surprised') {
    ellipse(ctx, mx, my, r * 0.2, r * (mood === 'surprised' ? 0.22 : 0.05 + 0.17 * talk), '#7a2e2e');
  } else {
    ctx.beginPath();
    if (mood === 'sad') ctx.arc(mx, my + r * 0.25, r * 0.3, Math.PI * 1.2, Math.PI * 1.8);
    else if (mood === 'neutral' || mood === 'serious') {
      ctx.moveTo(mx - r * 0.22, my);
      ctx.lineTo(mx + r * 0.22, my);
    } else ctx.arc(mx, my - r * 0.18, r * 0.34, Math.PI * 0.2, Math.PI * 0.8);
    ctx.stroke();
  }
  if (mood === 'happy' || mood === 'excited') {
    circle(ctx, hx + look - r * 0.62, hy + r * 0.25, r * 0.12, 'rgba(255,120,120,0.35)');
    circle(ctx, hx + look + r * 0.58, hy + r * 0.25, r * 0.12, 'rgba(255,120,120,0.35)');
  }
  limb(ctx, sx + S * 0.02, shoulderY + S * 0.03, pose.armF[0], upper, pose.armF[0] + pose.armF[1], fore, lw * 0.85, shirt, (ex, ey) => {
    hand(ex, ey);
    if (o.holding) {
      ctx.save();
      ctx.scale(dir, 1);
      text(ctx, o.holding, ex * dir, ey - S * 0.06, { size: S * 0.12, weight: 'normal' });
      ctx.restore();
    }
  });
  ctx.restore();
}

function crowd(ctx: C, x: number, y: number, width: number, size: number, count: number, t: number, o: Opts = {}) {
  const n = clamp(Math.round(num(count, 5)), 1, 40);
  const shirts = ['#ff6a14', '#3a86ff', '#2ec4b6', '#e63946', '#8338ec', '#ffbe0b', '#06d6a0'];
  const skins = ['#f1c27d', '#e0ac69', '#c68642', '#8d5524', '#ffdbac'];
  const hairs = ['#3b2a20', '#111111', '#a0522d', '#d4a017', '#5a3825'];
  for (let i = 0; i < n; i++) {
    const px = x + (n === 1 ? 0 : (i / (n - 1) - 0.5) * width);
    const sz = size * (0.9 + rand(i * 7.1) * 0.2);
    person(ctx, px, y, sz, {
      pose: o.pose ?? (rand(i * 3.3) > 0.5 ? 'cheer' : 'stand'),
      t: t + rand(i * 1.9) * 3,
      facing: o.facing ?? 0,
      shirt: shirts[Math.floor(rand(i * 5.7) * shirts.length)],
      skin: skins[Math.floor(rand(i * 9.1) * skins.length)],
      hair: hairs[Math.floor(rand(i * 2.3) * hairs.length)],
      hairStyle: rand(i * 4.4) > 0.6 ? 'long' : 'short',
      mood: o.mood ?? 'happy',
    });
  }
}

function bird(ctx: C, x: number, y: number, size: number, t: number, color = '#222222', facing = 1) {
  const s = num(size, 40);
  const flap = Math.sin(num(t, 0) * 14);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(facing < 0 ? -1 : 1, 1);
  ellipse(ctx, 0, 0, s * 0.42, s * 0.2, color);
  circle(ctx, s * 0.36, -s * 0.1, s * 0.15, color);
  polygon(ctx, [[s * 0.48, -s * 0.12], [s * 0.66, -s * 0.06], [s * 0.48, -s * 0.02]], '#f4a000');
  ctx.beginPath();
  ctx.moveTo(-s * 0.1, -s * 0.05);
  ctx.quadraticCurveTo(-s * 0.05, -s * 0.05 - s * 0.6 * flap, s * 0.18, -s * 0.05);
  ctx.closePath();
  ctx.fillStyle = shade(color, 0.15);
  ctx.fill();
  polygon(ctx, [[-s * 0.38, 0], [-s * 0.62, -s * 0.14], [-s * 0.6, s * 0.1]], color);
  ctx.restore();
}

function fish(ctx: C, x: number, y: number, size: number, t: number, color = '#ff9f1c', facing = 1) {
  const s = size;
  const sw = Math.sin(t * 7 + x * 0.01) * 0.14;
  ctx.save();
  ctx.translate(x, y);
  if (facing < 0) ctx.scale(-1, 1);
  ctx.lineJoin = 'round';
  const ink = shade(color, -0.5);
  const lw = Math.max(1, s * 0.012);
  const put = (c: string, build: () => void) => {
    ctx.beginPath();
    build();
    ctx.closePath();
    const g = ctx.createLinearGradient(0, -s * 0.3, 0, s * 0.3);
    g.addColorStop(0, shade(c, 0.18));
    g.addColorStop(0.5, c);
    g.addColorStop(1, shade(c, -0.2));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = ink;
    ctx.lineWidth = lw;
    ctx.stroke();
  };
  put(shade(color, -0.08), () => {
    ctx.moveTo(-s * 0.3, 0);
    ctx.quadraticCurveTo(-s * 0.5, -s * (0.1 + sw), -s * 0.62, -s * (0.26 + sw));
    ctx.quadraticCurveTo(-s * 0.52, 0, -s * 0.62, s * (0.26 - sw));
    ctx.quadraticCurveTo(-s * 0.5, s * (0.1 - sw), -s * 0.3, 0);
  });
  put(shade(color, -0.08), () => {
    ctx.moveTo(-s * 0.16, -s * 0.2);
    ctx.quadraticCurveTo(-s * 0.02, -s * 0.42, s * 0.16, -s * 0.2);
  });
  const body = () => {
    ctx.moveTo(s * 0.46, 0);
    ctx.bezierCurveTo(s * 0.4, -s * 0.28, -s * 0.12, -s * 0.34, -s * 0.38, -s * 0.03);
    ctx.lineTo(-s * 0.38, s * 0.03);
    ctx.bezierCurveTo(-s * 0.12, s * 0.34, s * 0.4, s * 0.28, s * 0.46, 0);
  };
  put(color, body);
  ctx.save();
  ctx.beginPath();
  body();
  ctx.clip();
  ellipse(ctx, s * 0.05, s * 0.24, s * 0.42, s * 0.14, 'rgba(255,255,255,0.32)');
  for (const k of [-0.16, 0.02]) {
    ctx.beginPath();
    ctx.ellipse(s * k, 0, s * 0.045, s * 0.3, 0.1, 0, TAU);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fill();
  }
  ctx.restore();
  put(shade(color, 0.06), () => {
    ctx.moveTo(s * 0.06, s * 0.04);
    ctx.quadraticCurveTo(-s * 0.1, s * (0.1 + sw), -s * 0.12, s * (0.2 + sw * 0.6));
    ctx.quadraticCurveTo(s * 0.02, s * 0.2, s * 0.1, s * 0.08);
  });
  animalEye(ctx, s * 0.27, -s * 0.06, s * 0.05, 'neutral', t, Math.round(x));
  ctx.beginPath();
  ctx.arc(s * 0.38, s * 0.03, s * 0.045, Math.PI * 0.2, Math.PI * 0.8);
  ctx.strokeStyle = ink;
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.restore();
}

function sky(ctx: C, W: number, H: number, top = '#1e3c72', bottom = '#2a5298') {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, top);
  g.addColorStop(1, bottom);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function ground(ctx: C, W: number, H: number, y: number, color = '#3a7d44') {
  ctx.fillStyle = color;
  ctx.fillRect(0, y, W, H - y);
  ctx.fillStyle = shade(color, 0.12);
  ctx.fillRect(0, y, W, Math.max(2, (H - y) * 0.04));
}

function hills(ctx: C, W: number, H: number, y: number, color = '#4caf50', seed = 1, amp = 0.06) {
  ctx.beginPath();
  ctx.moveTo(0, H);
  const a = H * num(amp, 0.06);
  for (let i = 0; i <= 48; i++) {
    const px = (i / 48) * W;
    const py = y - a * (0.6 * Math.sin(i * 0.25 + seed * 3.1) + 0.4 * Math.sin(i * 0.61 + seed * 1.7));
    ctx.lineTo(px, py);
  }
  ctx.lineTo(W, H);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function mountains(ctx: C, W: number, H: number, y: number, color = '#5b6b8c', seed = 1, snow = true) {
  const n = 6;
  for (let i = -1; i <= n; i++) {
    const cx = ((i + 0.5 + (rand(seed * 10 + i) - 0.5) * 0.6) / n) * W;
    const hh = H * (0.18 + rand(seed * 20 + i) * 0.2);
    const ww = W * (0.16 + rand(seed * 30 + i) * 0.12);
    polygon(ctx, [[cx - ww, y], [cx, y - hh], [cx + ww, y]], i % 2 ? color : shade(color, -0.1));
    if (snow) polygon(ctx, [[cx - ww * 0.22, y - hh * 0.78], [cx, y - hh], [cx + ww * 0.22, y - hh * 0.78], [cx + ww * 0.08, y - hh * 0.72], [cx - ww * 0.06, y - hh * 0.8]], '#f4f7fb');
  }
}

function sun(ctx: C, x: number, y: number, r: number, t = 0, color = '#ffd34d') {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(num(t, 0) * 0.3);
  ctx.strokeStyle = color;
  ctx.lineWidth = r * 0.12;
  ctx.lineCap = 'round';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const l = r * (1.35 + 0.12 * Math.sin(num(t, 0) * 3 + i));
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r * 1.15, Math.sin(a) * r * 1.15);
    ctx.lineTo(Math.cos(a) * l, Math.sin(a) * l);
    ctx.stroke();
  }
  ctx.restore();
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = r * 0.8;
  circle(ctx, x, y, r, color);
  ctx.restore();
}

function moon(ctx: C, x: number, y: number, r: number, color = '#f4f1de') {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = r * 0.6;
  circle(ctx, x, y, r, color);
  ctx.restore();
  circle(ctx, x - r * 0.3, y - r * 0.2, r * 0.18, shade(color, -0.08));
  circle(ctx, x + r * 0.25, y + r * 0.3, r * 0.12, shade(color, -0.08));
}

function cloud(ctx: C, x: number, y: number, size: number, color = '#ffffff') {
  const s = num(size, 120);
  ctx.beginPath();
  ctx.arc(x - s * 0.35, y, s * 0.28, 0, TAU);
  ctx.arc(x, y - s * 0.15, s * 0.38, 0, TAU);
  ctx.arc(x + s * 0.38, y, s * 0.3, 0, TAU);
  ctx.rect(x - s * 0.35, y, s * 0.73, s * 0.28);
  ctx.fillStyle = color;
  ctx.fill();
}

function house(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = num(size, 260);
  const wall = o.wall ?? '#f2e8cf';
  rect(ctx, x - s * 0.5, y - s * 0.6, s, s * 0.6, wall);
  polygon(ctx, [[x - s * 0.62, y - s * 0.58], [x, y - s * 1.0], [x + s * 0.62, y - s * 0.58]], o.roof ?? '#bc4749');
  rect(ctx, x - s * 0.1, y - s * 0.32, s * 0.2, s * 0.32, o.door ?? '#6a4c93', s * 0.02);
  const win = o.light ? '#ffe28a' : '#9ad1f5';
  rect(ctx, x - s * 0.4, y - s * 0.48, s * 0.2, s * 0.16, win, s * 0.02);
  rect(ctx, x + s * 0.2, y - s * 0.48, s * 0.2, s * 0.16, win, s * 0.02);
}

function city(ctx: C, W: number, H: number, groundY: number, t = 0, seed = 1, o: Opts = {}) {
  const color = o.color ?? '#1b1f3b';
  let px = -W * 0.02;
  let i = 0;
  while (px < W && i < 80) {
    const bw = W * (0.05 + rand(seed * 11 + i) * 0.07);
    const bh = H * (0.15 + rand(seed * 13 + i) * 0.35);
    const top = groundY - bh;
    ctx.fillStyle = i % 2 ? color : shade(color, 0.08);
    ctx.fillRect(px, top, bw, bh);
    const cols = Math.max(1, Math.floor(bw / (W * 0.018)));
    const rows = Math.max(1, Math.floor(bh / (H * 0.035)));
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const lit = rand(seed * 101 + i * 37 + c * 7 + r * 3 + Math.floor(num(t, 0) * 0.5) * (rand(i + c + r) > 0.9 ? 1 : 0)) > 0.55;
        if (!lit) continue;
        ctx.fillStyle = o.windows ?? 'rgba(255,214,102,0.85)';
        ctx.fillRect(px + (c + 0.25) * (bw / cols), top + (r + 0.3) * (bh / rows), (bw / cols) * 0.5, (bh / rows) * 0.4);
      }
    }
    px += bw + W * 0.004;
    i++;
  }
}

function starfield(ctx: C, W: number, H: number, t = 0, count = 150, seed = 1) {
  const n = clamp(Math.round(num(count, 150)), 1, 1500);
  for (let i = 0; i < n; i++) {
    const tw = 0.5 + 0.5 * Math.sin(num(t, 0) * (1 + rand(seed + i * 3.1) * 3) + i);
    ctx.globalAlpha = 0.3 + 0.7 * tw;
    ctx.fillStyle = '#ffffff';
    const r = (0.5 + rand(seed + i * 5.3) * 1.6) * (H / 1080);
    ctx.fillRect(rand(seed + i * 1.7) * W, rand(seed + i * 2.9) * H, r * 2, r * 2);
  }
  ctx.globalAlpha = 1;
}

function car(ctx: C, x: number, y: number, size: number, color = '#e63946', t = 0, facing = 1) {
  const s = num(size, 260);
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(facing < 0 ? -1 : 1, 1);
  rect(ctx, -s * 0.5, -s * 0.32, s, s * 0.2, color, s * 0.06);
  ctx.beginPath();
  ctx.moveTo(-s * 0.28, -s * 0.3);
  ctx.lineTo(-s * 0.16, -s * 0.5);
  ctx.lineTo(s * 0.16, -s * 0.5);
  ctx.lineTo(s * 0.32, -s * 0.3);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  polygon(ctx, [[-s * 0.2, -s * 0.31], [-s * 0.12, -s * 0.46], [-s * 0.01, -s * 0.46], [-s * 0.01, -s * 0.31]], '#bde0fe');
  polygon(ctx, [[s * 0.03, -s * 0.31], [s * 0.03, -s * 0.46], [s * 0.14, -s * 0.46], [s * 0.26, -s * 0.31]], '#bde0fe');
  rect(ctx, s * 0.44, -s * 0.27, s * 0.06, s * 0.05, '#ffe066', s * 0.01);
  for (const wx of [-s * 0.3, s * 0.3]) {
    circle(ctx, wx, -s * 0.1, s * 0.11, '#1d1d1d');
    circle(ctx, wx, -s * 0.1, s * 0.05, '#bbbbbb');
    const a = num(t, 0) * 12;
    line(ctx, wx, -s * 0.1, wx + Math.cos(a) * s * 0.05, -s * 0.1 + Math.sin(a) * s * 0.05, '#555555', s * 0.015);
  }
  ctx.restore();
}

function rocket(ctx: C, x: number, y: number, size: number, t = 0, angle = 0, fire: unknown = true) {
  const s = num(size, 200);
  const tt = num(t, 0);
  const o = fire && typeof fire === 'object' ? (fire as Opts) : {};
  const red = isColor(o.color) ? String(o.color) : '#e8463c';
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(num(angle, 0));
  if (fire !== false && o.flame !== false) {
    ctx.save();
    ctx.translate(0, s * 0.36);
    ctx.scale(1, -1);
    flame(ctx, 0, 0, s * 0.42, tt * 1.6);
    ctx.restore();
  }
  const cut = (pts: number[][], c: string) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * s, pts[0][1] * s);
    for (let i = 1; i < pts.length; i++) {
      const q = pts[i].map((v) => v * s);
      if (q.length === 2) ctx.lineTo(q[0], q[1]);
      else if (q.length === 4) ctx.quadraticCurveTo(q[0], q[1], q[2], q[3]);
      else ctx.bezierCurveTo(q[0], q[1], q[2], q[3], q[4], q[5]);
    }
    ctx.closePath();
    ctx.fillStyle = tinted(ctx, -s * 0.2, s * 0.2, 0, 0, c, 1, 1.6);
    ctx.fill();
    ctx.strokeStyle = shade(c, -0.48);
    ctx.lineWidth = Math.max(1, s * 0.006);
    ctx.lineJoin = 'round';
    ctx.stroke();
  };
  cut([[-0.09, 0.32], [0.09, 0.32], [0.12, 0.4], [-0.12, 0.4]], '#565d70');
  for (const e of [-1, 1]) cut([[e * 0.13, 0.08], [e * 0.24, 0.12, e * 0.29, 0.26, e * 0.28, 0.42], [e * 0.22, 0.33, e * 0.16, 0.32, e * 0.1, 0.33]], red);
  const body = [[0, -0.5], [0.13, -0.38, 0.185, -0.18, 0.17, 0.06], [0.165, 0.18, 0.14, 0.28, 0.12, 0.34], [0, 0.375, -0.12, 0.34], [-0.14, 0.28, -0.165, 0.18, -0.17, 0.06], [-0.185, -0.18, -0.13, -0.38, 0, -0.5]];
  cut(body, '#f3f4f9');
  ctx.save();
  ctx.clip();
  rect(ctx, -s * 0.3, -s * 0.52, s * 0.6, s * 0.21, red);
  rect(ctx, -s * 0.3, s * 0.2, s * 0.6, s * 0.05, red);
  const g = ctx.createLinearGradient(-s * 0.18, 0, s * 0.18, 0);
  g.addColorStop(0, 'rgba(255,255,255,0.35)');
  g.addColorStop(0.35, 'rgba(255,255,255,0)');
  g.addColorStop(0.6, 'rgba(26,10,44,0)');
  g.addColorStop(1, 'rgba(26,10,44,0.34)');
  ctx.fillStyle = g;
  ctx.fillRect(-s * 0.3, -s * 0.6, s * 0.6, s * 1.1);
  for (let i = 0; i < 7; i++) for (const yy of [-0.29, 0.17]) circle(ctx, s * (-0.15 + i * 0.05), s * yy, s * 0.006, 'rgba(60,60,90,0.4)');
  ctx.restore();
  circle(ctx, 0, -s * 0.1, s * 0.088, '#c4cad8', '#5c6377', Math.max(1, s * 0.006));
  circle(ctx, 0, -s * 0.1, s * 0.066, '#2f7fd8');
  ellipse(ctx, -s * 0.02, -s * 0.125, s * 0.03, s * 0.018, 'rgba(255,255,255,0.75)', -0.6);
  cut([[-0.028, 0.12], [0, 0.06, 0.028, 0.12], [0.034, 0.42], [-0.034, 0.42]], red);
  ctx.restore();
}

function planet(ctx: C, x: number, y: number, r: number, color = '#3a86ff', ring: unknown = false) {
  const c = parseColor(String(color)) ? String(color) : '#3a86ff';
  const seed = Math.round(luma(c) * 97) + String(c).length;
  const band = (front: boolean) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.32);
    ctx.beginPath();
    ctx.rect(-r * 3, front ? 0 : -r * 2, r * 6, r * 2);
    ctx.clip();
    for (const [k, w, a] of [[1.95, 0.1, 0.55], [1.74, 0.16, 0.9], [1.5, 0.13, 0.65]]) {
      ctx.strokeStyle = alpha(mix(shade(c, 0.45), '#ffe9c4', 0.4), a);
      ctx.lineWidth = r * w;
      ctx.beginPath();
      ctx.ellipse(0, 0, r * k, r * k * 0.24, 0, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  };
  halo(ctx, x, y, r * 1.55, shade(c, 0.35), 0.5);
  if (ring) band(false);
  const disc = pEll(x, y, r, r);
  const g = ctx.createRadialGradient(x - r * 0.45, y - r * 0.45, r * 0.1, x, y, r * 1.05);
  g.addColorStop(0, shade(c, 0.32));
  g.addColorStop(0.55, c);
  g.addColorStop(1, shade(c, -0.3));
  ctx.fillStyle = g;
  ctx.fill(disc);
  clipFill(ctx, disc, () => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-0.32);
    if (ring) for (let i = 0; i < 9; i++) {
      const v = rand(seed + i * 3.7);
      ellipse(ctx, 0, (-0.86 + i * 0.21 + v * 0.05) * r, r * 1.1, r * (0.035 + v * 0.07), alpha(shade(c, i % 2 ? 0.3 : -0.24), 0.42));
    } else for (let i = 0; i < 13; i++) {
      const a = rand(seed + i * 2.3) * TAU;
      const d = Math.sqrt(rand(seed + i * 5.1)) * r * 0.92;
      const q = r * (0.05 + rand(seed + i * 7.9) * 0.15);
      const px = Math.cos(a) * d;
      const py = Math.sin(a) * d;
      ellipse(ctx, px, py, q, q * 0.84, alpha(shade(c, -0.26), 0.55));
      ellipse(ctx, px + q * 0.12, py + q * 0.14, q * 0.84, q * 0.68, alpha(shade(c, -0.08), 0.6));
    }
    ctx.restore();
    const sh = ctx.createRadialGradient(x - r * 0.5, y - r * 0.5, r * 0.55, x - r * 0.3, y - r * 0.3, r * 1.5);
    sh.addColorStop(0, 'rgba(10,6,40,0)');
    sh.addColorStop(1, 'rgba(10,6,40,0.72)');
    ctx.fillStyle = sh;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = r * 0.05;
    ctx.beginPath();
    ctx.arc(x, y, r * 0.97, Math.PI * 0.95, Math.PI * 1.65);
    ctx.stroke();
  });
  if (ring) band(true);
}

function burst(ctx: C, x: number, y: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 0), 0, 1);
  if (p <= 0 || p >= 1) return;
  const n = clamp(Math.round(num(o.count, 60)), 1, 400);
  const R = num(o.radius, 300);
  const seed = num(o.seed, 1);
  const g = num(o.gravity, R * 0.35);
  const size = num(o.size, R * 0.022 + 3);
  const e = easeOut(p);
  const e0 = easeOut(Math.max(0, p - 0.08));
  for (let i = 0; i < n; i++) {
    const a = rand(seed * 17 + i) * TAU;
    const sp = 0.55 + rand(seed * 29 + i) * 0.45;
    const px = x + Math.cos(a) * R * sp * e;
    const py = y + Math.sin(a) * R * sp * e + g * p * p;
    const qx = x + Math.cos(a) * R * sp * e0;
    const qy = y + Math.sin(a) * R * sp * e0 + g * Math.max(0, p - 0.08) ** 2;
    const col = Array.isArray(o.colors) ? o.colors[i % o.colors.length] : o.color ?? hsl(rand(seed * 7 + i) * 360, 90, 65);
    ctx.globalAlpha = (1 - p) * (0.6 + 0.4 * rand(i + seed));
    if (o.trails !== false) line(ctx, qx, qy, px, py, col, size * 0.7);
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(px, py, size * (1 - p * 0.5), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function fireworks(ctx: C, x: number, y: number, t: number, start: number, o: Opts = {}) {
  const rise = num(o.rise, 0.9);
  const life = num(o.life, 1.8);
  const local = num(t, 0) - num(start, 0);
  if (local < 0 || local > rise + life) return;
  const fromY = num(o.fromY, y + (o.H ?? ctx.canvas.height) * 0.6);
  const color = o.color ?? hsl(rand(num(o.seed, 1) * 3.7) * 360, 95, 62);
  if (local < rise) {
    const k = easeOut(local / rise);
    const py = lerp(fromY, y, k);
    circle(ctx, x, py, 4 + (o.size ?? 0), '#fff6d5');
    ctx.globalAlpha = 0.5;
    line(ctx, x, py, x, py + 60, color, 3);
    ctx.globalAlpha = 1;
    return;
  }
  const k = (local - rise) / life;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  if (k < 0.15) circle(ctx, x, y, num(o.radius, 260) * 0.25 * (1 - k / 0.15), 'rgba(255,255,255,0.5)');
  burst(ctx, x, y, k, { count: o.count ?? 90, radius: o.radius ?? 260, color, seed: o.seed ?? 1, gravity: o.gravity });
  ctx.restore();
}

function confetti(ctx: C, W: number, H: number, t: number, start = 0, count = 120, seed = 1) {
  const local = num(t, 0) - num(start, 0);
  if (local < 0) return;
  const n = clamp(Math.round(num(count, 120)), 1, 600);
  const colors = ['#ff6a14', '#ffd34d', '#3a86ff', '#2ec4b6', '#e63946', '#8338ec', '#ffffff'];
  for (let i = 0; i < n; i++) {
    const speed = H * (0.18 + rand(seed + i * 1.3) * 0.25);
    const py = -H * 0.05 - rand(seed + i * 2.1) * H * 0.6 + local * speed;
    if (py > H * 1.05) continue;
    const px = rand(seed + i * 3.7) * W + Math.sin(local * 2 + i) * W * 0.02;
    ctx.save();
    ctx.translate(px, py);
    ctx.rotate(local * (2 + rand(i) * 4) + i);
    ctx.fillStyle = colors[i % colors.length];
    const s = H * 0.012;
    ctx.fillRect(-s, -s * 0.5 * Math.abs(Math.cos(local * 5 + i)), s * 2, s);
    ctx.restore();
  }
}

function rain(ctx: C, W: number, H: number, t: number, count = 200, color = 'rgba(180,200,255,0.55)') {
  const n = clamp(Math.round(num(count, 200)), 1, 1200);
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(1, H / 900);
  ctx.beginPath();
  for (let i = 0; i < n; i++) {
    const sp = H * (1.6 + rand(i * 2.3) * 0.8);
    const py = ((rand(i * 1.1) * H + num(t, 0) * sp) % (H * 1.1)) - H * 0.05;
    const px = rand(i * 3.7) * W - (py / H) * W * 0.05;
    ctx.moveTo(px, py);
    ctx.lineTo(px - W * 0.004, py + H * 0.03);
  }
  ctx.stroke();
}

function snow(ctx: C, W: number, H: number, t: number, count = 160, color = '#ffffff') {
  const n = clamp(Math.round(num(count, 160)), 1, 1200);
  ctx.fillStyle = color;
  for (let i = 0; i < n; i++) {
    const sp = H * (0.05 + rand(i * 2.3) * 0.1);
    const py = ((rand(i * 1.1) * H + num(t, 0) * sp) % (H * 1.05)) - H * 0.02;
    const px = rand(i * 3.7) * W + Math.sin(num(t, 0) + i) * W * 0.01;
    ctx.globalAlpha = 0.5 + rand(i) * 0.5;
    ctx.beginPath();
    ctx.arc(px, py, (1 + rand(i * 5.1) * 3) * (H / 1080), 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function sparkle(ctx: C, x: number, y: number, size: number, t = 0, color = '#fff6d5') {
  const k = pulse(num(t, 0), 1.3);
  const s = Math.min(num(size, 30), Math.min(ctx.canvas.width, ctx.canvas.height) * 0.055) * (0.5 + 0.5 * k);
  ctx.save();
  ctx.globalAlpha *= 0.4 + 0.6 * k;
  star(ctx, x, y, s, color, 4, num(t, 0) * 0.8);
  ctx.restore();
}

function vignette(ctx: C, W: number, H: number, amount = 0.5) {
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.max(W, H) * 0.75);
  const a = clamp(num(amount, 0.5), 0, 1);
  g.addColorStop(0, 'rgba(16,6,30,0)');
  g.addColorStop(1, `rgba(16,6,30,${clamp(a * 1.7, 0, 1)})`);
  const e = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.45, W / 2, H / 2, Math.max(W, H) * 0.75);
  e.addColorStop(0, 'rgba(16,6,30,0)');
  e.addColorStop(1, `rgba(16,6,30,${a * 0.3})`);
  ctx.save();
  ctx.globalCompositeOperation = 'soft-light';
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'source-over';
  ctx.fillStyle = e;
  ctx.fillRect(0, 0, W, H);
  ctx.restore();
}

const PALETTE = ['#ff6a14', '#3a86ff', '#2ec4b6', '#ffbe0b', '#e63946', '#8338ec', '#06d6a0', '#fb5607'];

interface Datum { label: string; value: number; color: string }
function dataOf(o: Opts): Datum[] {
  const list: unknown[] = Array.isArray(o.data) ? o.data : Array.isArray(o.values) ? o.values : Array.isArray(o.bars) ? o.bars : Array.isArray(o.items) ? o.items : Array.isArray(o.slices) ? o.slices : o.data && typeof o.data === 'object' ? Object.entries(o.data as object) : [];
  const labels = Array.isArray(o.labels) ? (o.labels as unknown[]) : [];
  const colors = Array.isArray(o.colors) ? (o.colors as unknown[]) : [];
  return list.map((d, i) => {
    const row = d && typeof d === 'object' && !Array.isArray(d) ? (d as Opts) : null;
    const value = Array.isArray(d) ? num(d[1], 0) : row ? num(row.value ?? row.v ?? row.y, 0) : num(d, 0);
    const label = Array.isArray(d) ? d[0] : row ? row.label ?? row.name ?? row.x : labels[i];
    const color = Array.isArray(d) ? d[2] ?? colors[i] : row ? row.color ?? colors[i] : colors[i];
    return { label: String(label ?? labels[i] ?? ''), value, color: isColor(color) ? String(color) : isColor(o.color) && list.length > 1 && !colors.length ? shade(String(o.color), (i % 3) * 0.07 - 0.04) : CHART[i % CHART.length] };
  });
}
const CHART = ['#ff8a3c', '#2f9c95', '#ffc83d', '#5b6cf0', '#e8567a', '#6cab4f', '#9a6be0'];
function chartCard(ctx: C, x: number, y: number, w: number, h: number, o: Opts): string {
  const on = o.card !== false;
  if (on) {
    const r = Math.min(w, h) * 0.07;
    rect(ctx, x + r * 0.12, y + r * 0.26, w, h, 'rgba(24,10,44,0.2)', r);
    rect(ctx, x, y, w, h, isColor(o.background) ? String(o.background) : '#fffaf0', r);
  }
  return String(o.textColor ?? o.labelColor ?? (on ? '#3a2230' : '#ffffff'));
}
const chartWord = (o: Opts, max: number) => (v: number): string => `${o.prefix ?? ''}${typeof o.format === 'function' ? (o.format as (v: number) => string)(v) : Math.abs(max) >= 10000 ? compact(v) : fmtNum(v, max < 10 ? 1 : 0).replace(/\.0$/, '')}${o.unit ?? o.suffix ?? ''}`;

function barChart(ctx: C, o: Opts = {}) {
  const data = dataOf(o);
  if (!data.length) {
    kitNote('barChart got no numbers. Use barChart(ctx, { x, y, w, h, data: [["Label", 12], ["Label", 30]], k }).');
    return;
  }
  const x = num(o.x, 0);
  const y = num(o.y, 0);
  const w = num(o.w ?? o.width, ctx.canvas.width * 0.6);
  const h = num(o.h ?? o.height, ctx.canvas.height * 0.4);
  const k = clamp(num(o.k, 1), 0, 1);
  const ink = chartCard(ctx, x, y, w, h, o);
  const max = num(o.max, Math.max(...data.map((d) => d.value), 1e-9));
  const word = chartWord(o, max);
  const n = data.length;
  const pad = Math.min(w, h) * 0.09;
  const font = Math.min(h * 0.075, (w / n) * 0.24);
  const base = y + h - pad - font * 1.5;
  const full = base - y - pad - font * 1.6;
  const col = (w - pad * 2) / n;
  line(ctx, x + pad * 0.8, base, x + w - pad * 0.8, base, alpha(ink, 0.3), Math.max(2, h * 0.006));
  data.forEach((d, i) => {
    const kk = easeBack(seg(k, (i / n) * 0.5, (i / n) * 0.5 + 0.5));
    const bh = Math.max(0, full * (d.value / max) * kk);
    const bw = col * 0.62;
    const bx = x + pad + i * col + (col - bw) / 2;
    const g = ctx.createLinearGradient(bx, base - bh, bx + bw, base);
    g.addColorStop(0, shade(d.color, 0.16));
    g.addColorStop(1, shade(d.color, -0.12));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(bx, base - bh, bw, bh, [bw * 0.18, bw * 0.18, 0, 0]);
    ctx.fill();
    rect(ctx, bx + bw * 0.1, base - bh + bw * 0.12, bw * 0.12, Math.max(0, bh - bw * 0.24), 'rgba(255,255,255,0.26)', bw * 0.06);
    if (d.label) text(ctx, d.label, bx + bw / 2, base + font * 1.05, { size: font * 0.86, color: ink, weight: 600, font: 'display' });
    if (kk > 0.05) text(ctx, word(d.value * Math.min(1, kk)), bx + bw / 2, base - bh - font * 0.8, { size: font, color: ink, weight: 800, font: 'display' });
  });
}

function pieChart(ctx: C, o: Opts = {}) {
  const data = dataOf(o);
  const total = data.reduce((q, d) => q + Math.max(0, d.value), 0);
  if (!total) {
    kitNote('pieChart got no numbers. Use pieChart(ctx, { x, y, r, data: [["Label", 40], ["Label", 60]], k }).');
    return;
  }
  const x = num(o.x, ctx.canvas.width / 2);
  const y = num(o.y, ctx.canvas.height / 2);
  const r = num(o.r ?? o.radius, Math.min(ctx.canvas.width, ctx.canvas.height) * 0.22);
  const k = easeOut(clamp(num(o.k, 1), 0, 1));
  circle(ctx, x + r * 0.03, y + r * 0.07, r * 1.08, 'rgba(24,10,44,0.22)');
  circle(ctx, x, y, r * 1.07, '#fffaf0');
  let a = -Math.PI / 2;
  data.forEach((d) => {
    const span = (Math.max(0, d.value) / total) * TAU * k;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.arc(x, y, r, a, a + span);
    ctx.closePath();
    const g = ctx.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
    g.addColorStop(0, shade(d.color, 0.16));
    g.addColorStop(1, shade(d.color, -0.1));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = '#fffaf0';
    ctx.lineWidth = r * 0.03;
    ctx.lineJoin = 'round';
    ctx.stroke();
    a += span;
  });
  if (o.donut) circle(ctx, x, y, r * 0.55, isColor(o.hole) ? String(o.hole) : '#fffaf0');
  if (k > 0.6) {
    let b = -Math.PI / 2;
    data.forEach((d) => {
      const span = (Math.max(0, d.value) / total) * TAU;
      const mid = b + span / 2;
      b += span;
      const share = Math.round((d.value / total) * 100);
      ctx.save();
      ctx.globalAlpha *= seg(k, 0.6, 0.95);
      const q = o.donut ? 0.78 : 0.64;
      if (share >= 6) text(ctx, `${share}%`, x + Math.cos(mid) * r * q, y + Math.sin(mid) * r * q, { size: r * 0.17, color: '#ffffff', weight: 800, font: 'display', shadow: 'rgba(24,10,44,0.45)' });
      if (d.label) {
        const right = Math.cos(mid) >= 0;
        const size = r * 0.15;
        ctx.font = `700 ${size}px ${fontOf('display')}`;
        const lw = ctx.measureText(d.label).width + size * 1.3;
        const lx = x + Math.cos(mid) * r * 1.2 + (right ? 0 : -lw);
        const ly = y + Math.sin(mid) * r * 1.22;
        const pull = pullIn(ctx, lx, ly - size, lx + lw, ly + size);
        rect(ctx, lx + pull[0], ly + pull[1] - size * 0.85, lw, size * 1.7, d.color, size * 0.85);
        text(ctx, d.label, lx + pull[0] + lw / 2, ly + pull[1] + size * 0.04, { size, color: '#ffffff', weight: 700, font: 'display' });
      }
      ctx.restore();
    });
  }
}

function lineChart(ctx: C, o: Opts = {}) {
  const data = dataOf(o);
  if (data.length < 2) {
    kitNote('lineChart got no numbers. Use lineChart(ctx, { x, y, w, h, data: [["Mon", 3], ["Tue", 8]], k }).');
    return;
  }
  const x = num(o.x, 0);
  const y = num(o.y, 0);
  const w = num(o.w, ctx.canvas.width * 0.6);
  const h = num(o.h ?? o.height, ctx.canvas.height * 0.4);
  const k = clamp(num(o.k, 1), 0, 1);
  const ink = chartCard(ctx, x, y, w, h, o);
  const color = isColor(o.color) ? String(o.color) : CHART[0];
  const vals = data.map((d) => d.value);
  const hi = num(o.max, Math.max(...vals));
  const lo = num(o.min, Math.min(0, ...vals));
  const span = hi - lo || 1;
  const pad = Math.min(w, h) * 0.1;
  const font = h * 0.07;
  const named = data.some((d) => d.label);
  const x0 = x + pad;
  const x1 = x + w - pad;
  const y0 = y + pad + font * 1.2;
  const y1 = y + h - pad - (named ? font * 1.5 : 0);
  for (let i = 0; i <= 3; i++) line(ctx, x0, lerp(y1, y0, i / 3), x1, lerp(y1, y0, i / 3), alpha(ink, i ? 0.1 : 0.3), Math.max(1.5, h * 0.004));
  const pts = vals.map((v, i) => [lerp(x0, x1, i / (vals.length - 1)), lerp(y1, y0, (v - lo) / span)]);
  const end = along(pts, k);
  const upto = pts.filter((p) => p[0] <= end.x);
  const trace = () => {
    upto.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.lineTo(end.x, end.y);
  };
  ctx.beginPath();
  trace();
  ctx.lineTo(end.x, y1);
  ctx.lineTo(x0, y1);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, alpha(color, 0.38));
  g.addColorStop(1, alpha(color, 0.03));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.beginPath();
  trace();
  ctx.strokeStyle = color;
  ctx.lineWidth = Math.max(4, h * 0.02);
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
  data.forEach((d, i) => {
    if (d.label && vals.length <= 12) text(ctx, d.label, pts[i][0], y1 + font * 1.1, { size: font * 0.8, color: ink, weight: 600, font: 'display' });
  });
  const word = chartWord(o, hi);
  const cur = lerp(lo, hi, (y1 - end.y) / (y1 - y0 || 1));
  circle(ctx, end.x, end.y, h * 0.028, '#ffffff', color, h * 0.013);
  if (k > 0.02) text(ctx, word(cur), Math.min(end.x, x1 - font), end.y - font * 1.1, { size: font * 1.15, color: ink, weight: 800, font: 'display' });
}

function progressBar(ctx: C, x: number, y: number, w: number, h: number, k: number, color = '#ff8a3c', track = '#fffaf0') {
  const done = w * clamp(num(k, 0), 0, 1);
  rect(ctx, x + h * 0.06, y + h * 0.14, w, h, 'rgba(24,10,44,0.22)', h / 2);
  rect(ctx, x, y, w, h, track, h / 2);
  const p = h * 0.14;
  if (done > p * 2) {
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, shade(color, 0.16));
    g.addColorStop(1, shade(color, -0.12));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(x + p, y + p, Math.max(h - p * 2, done - p * 2), h - p * 2, h / 2);
    ctx.fill();
    rect(ctx, x + h * 0.4, y + h * 0.24, Math.max(0, done - h * 0.8), h * 0.14, 'rgba(255,255,255,0.35)', h * 0.07);
  }
}

type Uni = number | number[];
interface ShaderOpts { uniforms?: Record<string, Uni>; scale?: number; alpha?: number; blend?: string }
let glCanvas: HTMLCanvasElement | null = null;
let gl: WebGL2RenderingContext | null = null;
const programs = new Map<string, WebGLProgram>();

function shader(ctx: C, W: number, H: number, t: number, glsl: string, o: ShaderOpts = {}) {
  if (!gl) {
    glCanvas = document.createElement('canvas');
    gl = glCanvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false });
    if (!gl) throw new Error('shader() is not available on this PC, draw this scene with the canvas instead');
  }
  const g = gl;
  const cv = glCanvas as HTMLCanvasElement;
  const s = clamp(Number(o.scale) || 1, 0.1, 1);
  const w = Math.max(2, Math.round(W * s));
  const hh = Math.max(2, Math.round(H * s));
  if (cv.width !== w || cv.height !== hh) {
    cv.width = w;
    cv.height = hh;
  }
  const uni = Object.entries(o.uniforms ?? {}).filter(([k]) => !new RegExp(`uniform\\s+\\w+\\s+${k}\\b`).test(glsl));
  const size = (v: Uni) => (Array.isArray(v) ? clamp(v.length, 2, 4) : 1);
  const body = glsl.replace(/^\s*#version.*$/gm, '').replace(/^\s*precision .*$/gm, '').replace(/uniform\s+\w+\s+(iTime|iResolution)\s*;/g, '');
  const src = `#version 300 es\nprecision highp float;\nuniform float iTime;\nuniform vec3 iResolution;\nout vec4 lmxOut;\n${uni.map(([k, v]) => `uniform ${size(v) === 1 ? 'float' : `vec${size(v)}`} ${k};`).join('\n')}\n#line 1\n${body}\nvoid main() { vec4 c = vec4(0.0, 0.0, 0.0, 1.0); mainImage(c, gl_FragCoord.xy); lmxOut = vec4(c.rgb, 1.0); }`;
  let p = programs.get(src);
  if (!p) {
    const make = (type: number, code: string) => {
      const sh = g.createShader(type) as WebGLShader;
      g.shaderSource(sh, code);
      g.compileShader(sh);
      if (!g.getShaderParameter(sh, g.COMPILE_STATUS)) throw new Error(`shader() did not compile: ${(g.getShaderInfoLog(sh) ?? '').trim().slice(0, 500)}`);
      return sh;
    };
    p = g.createProgram() as WebGLProgram;
    g.attachShader(p, make(g.VERTEX_SHADER, '#version 300 es\nvoid main() { vec2 q = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(q * 2.0 - 1.0, 0.0, 1.0); }'));
    g.attachShader(p, make(g.FRAGMENT_SHADER, src));
    g.linkProgram(p);
    if (!g.getProgramParameter(p, g.LINK_STATUS)) throw new Error(`shader() did not link: ${(g.getProgramInfoLog(p) ?? '').trim().slice(0, 400)}`);
    programs.set(src, p);
  }
  g.viewport(0, 0, w, hh);
  g.useProgram(p);
  g.uniform1f(g.getUniformLocation(p, 'iTime'), t);
  g.uniform3f(g.getUniformLocation(p, 'iResolution'), w, hh, 1);
  for (const [k, v] of Object.entries(o.uniforms ?? {})) {
    const at = g.getUniformLocation(p, k);
    if (!at) continue;
    if (!Array.isArray(v)) g.uniform1f(at, Number(v) || 0);
    else if (v.length <= 2) g.uniform2fv(at, v.slice(0, 2));
    else if (v.length === 3) g.uniform3fv(at, v);
    else g.uniform4fv(at, v.slice(0, 4));
  }
  g.drawArrays(g.TRIANGLES, 0, 3);
  ctx.save();
  ctx.globalAlpha *= clamp(o.alpha ?? 1, 0, 1);
  if (o.blend) ctx.globalCompositeOperation = o.blend as GlobalCompositeOperation;
  ctx.drawImage(cv, 0, 0, W, H);
  ctx.restore();
}

function noise(x: number, y = 0, z = 0): number {
  const hash = (a: number, b: number, c: number) => {
    let n = Math.imul(a, 374761393) ^ Math.imul(b, 668265263) ^ Math.imul(c, 1274126177);
    n = Math.imul(n ^ (n >>> 13), 1103515245);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const [ix, iy, iz] = [Math.floor(x), Math.floor(y), Math.floor(z)];
  const f = (v: number) => v * v * (3 - 2 * v);
  const [u, v, w] = [f(x - ix), f(y - iy), f(z - iz)];
  const m = (a: number, b: number, k: number) => a + (b - a) * k;
  const plane = (c: number) => m(m(hash(ix, iy, c), hash(ix + 1, iy, c), u), m(hash(ix, iy + 1, c), hash(ix + 1, iy + 1, c), u), v);
  return m(plane(iz), plane(iz + 1), w);
}

const EASES: Record<string, (x: number) => number> = { linear: (x) => clamp(x, 0, 1), ease, inOut: ease, in: easeIn, out: easeOut, back: easeBack, bounce, elastic };
const pickEase = (e: unknown): ((x: number) => number) => (typeof e === 'function' ? (e as (x: number) => number) : EASES[String(e)] ?? ease);

function key(t: number, frames: unknown, easing?: unknown): any {
  const list = (Array.isArray(frames) ? frames : []).filter((f) => Array.isArray(f) && f.length >= 2) as [number, unknown, unknown?][];
  if (!list.length) return 0;
  if (t <= num(list[0][0], 0)) return list[0][1];
  for (let i = 1; i < list.length; i++) {
    const [t1, v1, e1] = list[i];
    const [t0, v0] = list[i - 1];
    if (t <= num(t1, 0)) {
      const e = pickEase(e1 ?? easing)(seg(t, num(t0, 0), num(t1, 0)));
      if (Array.isArray(v0) && Array.isArray(v1)) return v0.map((a, j) => lerp(num(a, 0), num(v1[j], num(a, 0)), e));
      if (typeof v0 === 'string' && typeof v1 === 'string') return mix(v0, v1, e);
      return lerp(num(v0, 0), num(v1, 0), e);
    }
  }
  return list[list.length - 1][1];
}

function camera(ctx: C, W: number, H: number, o: Opts = {}, fn?: () => void) {
  const depth = num(o.depth, 1);
  let z = Math.max(0.01, 1 + (num(o.zoom, 1) - 1) * depth);
  let x = W / 2 + (num(o.x, W / 2) - W / 2) * depth;
  let y = H / 2 + (num(o.y, H / 2) - H / 2) * depth;
  const sh = clamp(num(o.shake, 0), 0, 1.5) * depth;
  const tt = num(o.t, 0);
  const m = Math.min(W, H) * 0.02;
  const size = Array.isArray(o.world) ? (o.world as unknown[]) : [o.world, 1];
  const ww = W * Math.max(1, num(size[0], 1));
  const wh = H * Math.max(1, num(size[1], 1));
  const inside = x > -W * 0.02 && x < ww + W * 0.02 && y > -H * 0.02 && y < wh + H * 0.02;
  if (o.free !== true && inside) {
    const tip = Math.abs(num(o.angle, 0)) + (sh ? sh * 0.005 : 0);
    const mx = sh * m + tip * H * 0.5;
    const my = sh * m + tip * W * 0.5;
    const need = Math.max((W / 2 + mx) / Math.max(1, Math.min(x, ww - x)), (H / 2 + my) / Math.max(1, Math.min(y, wh - y)));
    z = Math.max(z, 1 + Math.max(mx / (W / 2), my / (H / 2)), Math.min(need, z * 1.1));
    const hx = (W / 2 + mx) / z;
    const hy = (H / 2 + my) / z;
    x = clamp(x, Math.min(hx, ww / 2), Math.max(ww - hx, ww / 2));
    y = clamp(y, Math.min(hy, wh / 2), Math.max(wh - hy, wh / 2));
  } else if (o.free !== true) kitNote('The camera looked at a point outside the scene. If the scene is wider or taller than the frame, tell the camera: world: [2, 1] means two frames wide.');
  const sx = sh ? (noise(tt * 6.1, 1.3) - 0.5) * 2 * sh * m : 0;
  const sy = sh ? (noise(tt * 6.7, 7.9) - 0.5) * 2 * sh * m : 0;
  const apply = () => {
    ctx.translate(W / 2 + sx, H / 2 + sy);
    ctx.rotate(num(o.angle, 0) + (sh ? (noise(tt * 3.3, 4.4) - 0.5) * sh * 0.01 : 0));
    ctx.scale(z, z);
    ctx.translate(-x, -y);
  };
  if (typeof fn !== 'function') {
    apply();
    return;
  }
  const seen = ctx.globalAlpha;
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  let under: HTMLCanvasElement | null = null;
  if (seen > 0 && seen < 0.995 && !fading) {
    under = layerCtx(5, cw, ch).canvas;
    (under.getContext('2d') as C).drawImage(ctx.canvas, 0, 0);
    fading = true;
  }
  ctx.save();
  if (under) ctx.globalAlpha = 1;
  try {
    apply();
    fn();
  } finally {
    ctx.restore();
    if (under) {
      fading = false;
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.filter = 'none';
      ctx.shadowColor = 'transparent';
      ctx.globalAlpha = 1 - seen;
      ctx.drawImage(under, 0, 0);
      ctx.restore();
    }
  }
}
let fading = false;

const layers: HTMLCanvasElement[] = [];
function layerCtx(i: number, W: number, H: number): C {
  let c = layers[i];
  if (!c) {
    c = document.createElement('canvas');
    layers[i] = c;
  }
  if (c.width !== W || c.height !== H) {
    c.width = W;
    c.height = H;
  }
  const g = c.getContext('2d') as C;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.globalAlpha = 1;
  g.globalCompositeOperation = 'source-over';
  g.filter = 'none';
  g.shadowBlur = 0;
  g.shadowColor = 'transparent';
  g.clearRect(0, 0, W, H);
  return g;
}

type ShotFn = (ctx: C, local: number, k: number, W: number, H: number) => void;

let lend: ((c: C | null, t: number) => void) | null = null;
let lent: [C | null, number] = [null, 0];
export function setLend(fn: ((c: C | null, t: number) => void) | null): void {
  lend = fn;
}
export function lendTo(c: C | null, t: number): void {
  lent = [c, t];
  lend?.(c, t);
}
type ShotArg = 'ctx' | 'local' | 'k' | 'W' | 'H' | 'len';
const shotOrder = new WeakMap<object, ShotArg[]>();
function orderOf(fn: unknown): ShotArg[] {
  const plain: ShotArg[] = ['ctx', 'local', 'k', 'W', 'H'];
  if (typeof fn !== 'function') return plain;
  const known = shotOrder.get(fn);
  if (known) return known;
  const m = /^\s*(?:async\s+)?(?:function\b[^(]*)?\(([^)]*)\)/.exec(Function.prototype.toString.call(fn));
  const names = (m?.[1] ?? '').split(',').map((n) => n.replace(/=.*/, '').trim()).filter(Boolean);
  const order = names.map((n, i): ShotArg => {
    if (i === 0 && !/^(t|tt|time|local|lt|sec|k|p|u|prog|progress|w|h|width|height)$/i.test(n)) return 'ctx';
    if (/^(w|width|cw|ww)$/i.test(n)) return 'W';
    if (/^(h|height|ch|hh)$/i.test(n)) return 'H';
    if (/^(k|p|u|prog|progress|pct|part)$/i.test(n)) return 'k';
    if (/^(d|dur|duration|len|length|total)$/i.test(n)) return 'len';
    if (/^(t|tt|time|local|lt|sec|secs|seconds|localt|tlocal)$/i.test(n)) return 'local';
    return plain[i] ?? 'local';
  });
  const out = names.length ? order : plain;
  shotOrder.set(fn, out);
  return out;
}
function shots(ctx: C, t: number, W: number, H: number, list: unknown, o: Opts = {}): { i: number; local: number; k: number } {
  const items = (Array.isArray(list) ? list : []).filter((s) => Array.isArray(s) && typeof s[1] === 'function') as [number, ShotFn, string?][];
  if (!items.length) return { i: 0, local: t, k: 0 };
  let start = 0;
  let i = 0;
  for (; i < items.length; i++) {
    const len = Math.max(0.05, num(items[i][0], 1));
    if (t < start + len || i === items.length - 1) break;
    start += len;
  }
  const lenOf = (j: number) => Math.max(0.05, num(items[j][0], 1));
  const draw = (c: C, j: number, lt: number) => {
    c.save();
    try {
      skyNow = '';
      outdoors = false;
      wallFoot = 0;
      shotNow = j;
      figCount.clear();
      const have = { ctx: c, local: lt, k: clamp(lt / lenOf(j), 0, 1), W, H, len: lenOf(j) };
      const before = lent;
      lendTo(c, lt);
      try {
        (items[j][1] as unknown as (...a: unknown[]) => void)(...orderOf(items[j][1]).map((n) => have[n]));
      } finally {
        lendTo(before[0], before[1]);
      }
    } finally {
      c.restore();
    }
  };
  const local = t - start;
  const tr = String(items[i][2] ?? o.transition ?? 'cut');
  const dur = Math.max(0.05, num(o.dur, tr === 'flash' ? 0.3 : 0.5));
  if (i === 0 || tr === 'cut' || local >= dur) {
    draw(ctx, i, local);
    return { i, local, k: clamp(local / lenOf(i), 0, 1) };
  }
  const u = clamp(local / dur, 0, 1);
  const e = ease(u);
  const prevLocal = lenOf(i - 1) + local;
  const color = o.color ?? '#ffffff';
  if (tr === 'flash') {
    if (u < 0.5) draw(ctx, i - 1, prevLocal);
    else draw(ctx, i, local);
    ctx.save();
    ctx.globalAlpha = 1 - Math.abs(u - 0.5) * 2;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else if (tr === 'slide' || tr === 'push' || tr === 'up') {
    const vert = tr === 'up';
    ctx.save();
    ctx.translate(vert ? 0 : -e * W, vert ? -e * H : 0);
    draw(ctx, i - 1, prevLocal);
    ctx.restore();
    ctx.save();
    ctx.translate(vert ? 0 : (1 - e) * W, vert ? (1 - e) * H : 0);
    draw(ctx, i, local);
    ctx.restore();
  } else if (tr === 'whip') {
    const a = layerCtx(0, W, H);
    draw(a, i - 1, prevLocal);
    const b = layerCtx(1, W, H);
    draw(b, i, local);
    const blur = Math.sin(u * Math.PI) * W * 0.02;
    ctx.save();
    ctx.filter = `blur(${blur.toFixed(1)}px)`;
    ctx.drawImage(layers[0], -e * W, 0);
    ctx.drawImage(layers[1], (1 - e) * W, 0);
    ctx.restore();
  } else if (tr === 'zoom') {
    ctx.save();
    const sb = 1.25 - 0.25 * e;
    ctx.translate(W / 2, H / 2);
    ctx.scale(sb, sb);
    ctx.translate(-W / 2, -H / 2);
    draw(ctx, i, local);
    ctx.restore();
    const a = layerCtx(0, W, H);
    draw(a, i - 1, prevLocal);
    ctx.save();
    const sa = 1 + 0.6 * e;
    ctx.globalAlpha = 1 - e;
    ctx.translate(W / 2, H / 2);
    ctx.scale(sa, sa);
    ctx.drawImage(layers[0], -W / 2, -H / 2);
    ctx.restore();
  } else if (tr === 'dip' || tr === 'black') {
    draw(ctx, u < 0.5 ? i - 1 : i, u < 0.5 ? prevLocal : local);
    ctx.save();
    ctx.globalAlpha = 1 - Math.abs(u - 0.5) * 2;
    ctx.fillStyle = o.color ?? '#000000';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  } else if (tr === 'glitch' || tr === 'pixel' || tr === 'pixelate' || tr === 'zoomblur' || tr === 'vhs') {
    draw(ctx, u < 0.5 ? i - 1 : i, u < 0.5 ? prevLocal : local);
    const amt = Math.sin(u * Math.PI);
    fx(ctx, W, H, local * 7 + i, tr === 'pixel' ? 'pixelate' : tr, { amount: amt, size: 2 + amt * Math.min(W, H) * 0.045 });
  } else if (tr === 'spin') {
    const a = layerCtx(0, W, H);
    draw(a, i - 1, prevLocal);
    ctx.save();
    ctx.globalAlpha = e;
    ctx.translate(W / 2, H / 2);
    ctx.rotate((1 - e) * 0.6);
    ctx.scale(0.6 + 0.4 * e, 0.6 + 0.4 * e);
    ctx.translate(-W / 2, -H / 2);
    draw(ctx, i, local);
    ctx.restore();
    ctx.save();
    ctx.globalAlpha = 1 - e;
    ctx.translate(W / 2, H / 2);
    ctx.rotate(-e * 0.6);
    ctx.scale(1 + e * 0.8, 1 + e * 0.8);
    ctx.drawImage(layers[0], -W / 2, -H / 2);
    ctx.restore();
  } else {
    draw(ctx, i - 1, prevLocal);
    const b = layerCtx(1, W, H);
    draw(b, i, local);
    ctx.save();
    if (tr === 'stripes' || tr === 'blinds') {
      const n = 9;
      ctx.beginPath();
      for (let s = 0; s < n; s++) {
        const k = clamp(e * 1.6 - (s / n) * 0.6, 0, 1);
        ctx.rect(0, (s * H) / n, W, (H / n) * k);
      }
      ctx.clip();
      ctx.drawImage(layers[1], 0, 0);
    } else if (tr === 'wipe') {
      ctx.beginPath();
      ctx.rect(0, 0, e * W, H);
      ctx.clip();
      ctx.drawImage(layers[1], 0, 0);
      ctx.restore();
      ctx.save();
      ctx.fillStyle = color;
      ctx.globalAlpha = 1 - u;
      ctx.fillRect(e * W - W * 0.004, 0, W * 0.008, H);
    } else if (tr === 'circle' || tr === 'iris') {
      ctx.beginPath();
      ctx.arc(num(o.x, W / 2), num(o.y, H / 2), e * Math.hypot(W, H), 0, TAU);
      ctx.clip();
      ctx.drawImage(layers[1], 0, 0);
    } else {
      if (tr === 'blur') ctx.filter = `blur(${(Math.sin(u * Math.PI) * W * 0.01).toFixed(1)}px)`;
      ctx.globalAlpha = e;
      ctx.drawImage(layers[1], 0, 0);
    }
    ctx.restore();
  }
  return { i, local, k: clamp(local / lenOf(i), 0, 1) };
}

export const PROBE: { on: boolean; mute?: number; items: { kind: string; label: string; box: [number, number, number, number]; alpha: number; body?: [number, number, number, number]; fig?: string; low?: boolean }[] } = { on: false, items: [] };

let shotNow = -1;
let figNow = '';
let brandNow = '';
const NUDGE = new Map<string, number>();
const figCount = new Map<string, number>();
function nudged(ctx: C, kind: string, x: number, size: number): number {
  if (!(size > 0)) return x;
  const n = (figCount.get(kind) ?? 0) + 1;
  figCount.set(kind, n);
  figNow = `${shotNow}|${kind}|${n}`;
  const d = settling ? 0 : NUDGE.get(figNow) ?? 0;
  const a = d ? ctx.getTransform().a : 0;
  return a > 0 ? x + d / a : x;
}

type Area = [number, number, number, number];
const SHIFT = new Map<string, number>();
const SLIP = new Map<string, number>();
const overlap = (a: Area, b: Area): number => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const titleKey = (ctx: C, str: string, x: number, y: number): string => {
  const m = ctx.getTransform();
  return `${shotNow}|${str}|${Math.round((m.d * y + m.f) / (ctx.canvas.height * 0.14))}|${Math.round((m.a * x + m.e) / (ctx.canvas.width * 0.3))}`;
};
const INKS = new Map<string, string>();
const RIMS = new Map<string, string>();
let tasting: Map<string, { ink: string; back: number[] }> | null = null;
let tongue: C | null = null;
const lumen = (r: number, g: number, b: number): number => {
  const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};
function readable(ctx: C, key: string, box: Area, ink: string): string {
  if (!tasting) return INKS.get(key) ?? ink;
  if (!isColor(ink) || ctx.globalAlpha < 0.3 || (tasting.size > 40 && !tasting.has(key))) return ink;
  const [x0, y0, x1, y1] = worldBox(ctx, ...box);
  const [a, b, c, d] = [Math.max(0, x0), Math.max(0, y0), Math.min(ctx.canvas.width, x1), Math.min(ctx.canvas.height, y1)];
  if (c - a < 8 || d - b < 6) return ink;
  if (!tongue) {
    tongue = document.createElement('canvas').getContext('2d', { willReadFrequently: true }) as C;
    tongue.canvas.width = 32;
    tongue.canvas.height = 4;
  }
  tongue.clearRect(0, 0, 32, 4);
  tongue.drawImage(ctx.canvas, a, b, c - a, d - b, 0, 0, 32, 4);
  const px = tongue.getImageData(0, 0, 32, 4).data;
  const cur = tasting.get(key) ?? { ink, back: [] };
  for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 250) cur.back.push(lumen(px[i], px[i + 1], px[i + 2]));
  tasting.set(key, cur);
  return ink;
}
function chooseInks(): void {
  for (const [key, v] of tasting ?? []) {
    if (v.back.length < 32) continue;
    const weak = (ink: string, need: number): number => {
      const c = parseColor(ink);
      if (!c) return 1;
      const own = lumen(c[0], c[1], c[2]);
      return v.back.filter((l) => (Math.max(l, own) + 0.05) / (Math.min(l, own) + 0.05) < need).length / v.back.length;
    };
    if (v.ink === OWN) {
      if (weak(OWN, 3) < 0.25) continue;
      if (v.back.filter((l) => l > 0.55).length > v.back.length * 0.85) INKS.set(key, OWN_INK);
      else SHADED.add(key);
      continue;
    }
    if (weak(v.ink, 2.1) < 0.3) continue;
    let best = 0.15;
    RIMS.delete(key);
    let found = false;
    for (const ink of [shade(v.ink, 0.45), shade(v.ink, -0.45), shade(v.ink, 0.8), shade(v.ink, -0.7), '#fffaf0', '#241a36']) {
      const w = weak(ink, 3.4);
      if (w < best && !found) {
        best = w;
        found = true;
        INKS.set(key, ink);
      }
    }
    if (!found) {
      const c = parseColor(v.ink);
      const light = c ? lumen(c[0], c[1], c[2]) > 0.3 : true;
      RIMS.set(key, light ? '#241a36' : '#fffaf0');
    }
  }
}
let settling = false;
function placeTitle(ctx: C, key: string, box: Area, shown: number, low = false): void {
  const [x0, y0, x1, y1] = box;
  if (PROBE.on && shown > 0.3) PROBE.items.push({ kind: 'title', low, label: key, box: worldBox(ctx, x0, y0, x1, y1), alpha: ctx.globalAlpha });
  const by = PROBE.on && settling ? 0 : SHIFT.get(key) ?? 0;
  const bx = PROBE.on && settling ? 0 : SLIP.get(key) ?? 0;
  const m = ctx.getTransform();
  if ((by || bx) && m.d && m.a) ctx.translate(bx / m.a, by / m.d);
}
function bringIn(reel: (typeof PROBE.items)[], W: number): void {
  const figs = new Map<string, { body: Area; others: Area[] }[]>();
  const whole = (p: (typeof PROBE.items)[number]): Area => {
    const b = p.body ?? p.box;
    return [Math.min(b[0], p.box[0]), Math.min(b[1], p.box[1]), Math.max(b[2], p.box[2]), Math.max(b[3], p.box[3])];
  };
  for (const items of reel) {
    const all = items.filter((p) => p.kind === 'face' && p.fig && p.body);
    for (const p of all) {
      const list = figs.get(p.fig as string) ?? [];
      list.push({ body: whole(p), others: all.filter((q) => q !== p).map(whole) });
      figs.set(p.fig as string, list);
    }
  }
  const pad = W * 0.03;
  for (const [fig, list] of figs) {
    if (list.length < 3) continue;
    const lefts = list.map((f) => f.body[0]);
    if (Math.max(...lefts) - Math.min(...lefts) > W * 0.09) continue;
    const need = list.map(({ body: [x0, , x1] }) => {
      const w = x1 - x0;
      const cut = Math.max(-x0, x1 - W) / w;
      if (w > W * 0.75 || cut < 0.06 || cut > 0.5 || (x0 < 0 && x1 > W)) return 0;
      return x0 < 0 ? pad - x0 : W - pad - x1;
    });
    if (need.some((d) => !d || Math.sign(d) !== Math.sign(need[0]))) continue;
    const full = need.reduce((a, d) => (Math.abs(d) > Math.abs(a) ? d : a), 0);
    for (const part of [1, 0.75, 0.5]) {
      const d = clamp(full * part, -W * 0.24, W * 0.24);
      const crowded = list.some((f) => {
        const b: Area = [f.body[0] + d, f.body[1], f.body[2] + d, f.body[3]];
        return f.others.some((q) => overlap(b, q) > Math.max(overlap(f.body, q), 0.22 * Math.min((b[2] - b[0]) * (b[3] - b[1]), (q[2] - q[0]) * (q[3] - q[1]))));
      });
      if (crowded) continue;
      NUDGE.set(fig, d);
      for (const items of reel) for (const p of items) {
        if (p.fig !== fig || !p.body) continue;
        p.box = [p.box[0] + d, p.box[1], p.box[2] + d, p.box[3]];
        p.body = [p.body[0] + d, p.body[1], p.body[2] + d, p.body[3]];
      }
      break;
    }
  }
}
export function settleTitles(paint: (t: number) => void, duration: number, W: number, H: number): void {
  SHIFT.clear();
  SLIP.clear();
  INKS.clear();
  RIMS.clear();
  SHADED.clear();
  NUDGE.clear();
  shotNow = -1;
  brandNow = '';
  type Seen = { low: boolean; box: Area; frames: { faces: Area[]; bodies: Area[]; later: Area[]; box: Area; others: [string, Area][] }[] };
  const seen = new Map<string, Seen>();
  const n = 24;
  const reel: (typeof PROBE.items)[] = [];
  for (let i = 0; i < n; i++) {
    PROBE.items = [];
    PROBE.on = true;
    settling = true;
    try {
      paint((duration * (i + 0.5)) / n);
    } finally {
      PROBE.on = false;
      settling = false;
    }
    reel.push(PROBE.items.filter((p) => p.alpha > 0.3));
  }
  bringIn(reel, W);
  for (const items of reel) {
    items.forEach((p, at) => {
      if (p.kind !== 'title') return;
      const before = items.slice(0, at).filter((q) => q.kind === 'face');
      const signs = items.filter((q) => q.kind === 'sign').map((q) => q.box);
      const cur = seen.get(p.label) ?? { low: p.low === true, box: p.box, frames: [] };
      cur.box = [Math.min(cur.box[0], p.box[0]), Math.min(cur.box[1], p.box[1]), Math.max(cur.box[2], p.box[2]), Math.max(cur.box[3], p.box[3])];
      cur.frames.push({ faces: [...before.map((q) => q.box), ...signs], bodies: items.filter((q) => q.kind === 'face').map((q) => q.body ?? q.box), later: items.slice(at).filter((q) => q.kind === 'face' && q.fig?.split('|')[0] === p.label.split('|')[0]).map((q) => q.box), box: p.box, others: items.filter((q) => q.kind === 'title' && q.label !== p.label).map((q) => [q.label, q.box]) });
      seen.set(p.label, cur);
    });
  }
  PROBE.items = [];
  const up = (b: Area, d: number): Area => [b[0], b[1] + d, b[2], b[3] + d];
  const wide = (b: Area, g: number): Area => [b[0] - g, b[1] - g, b[2] + g, b[3] + g];
  const size = (b: Area): number => Math.max(1, (b[2] - b[0]) * (b[3] - b[1]));
  const gap = H * 0.012;
  for (const [key, s] of seen) {
    const l = Math.max(...s.frames.map((f) => f.box[0]));
    const r = Math.min(...s.frames.map((f) => f.box[2]));
    const pad = W * 0.035;
    if (r - l > W - pad * 2 || r < W * 0.02 || l > W * 0.98) continue;
    const d = l < W * 0.012 ? pad - l : r > W * 0.988 ? W - pad - r : 0;
    if (!d) continue;
    SLIP.set(key, d);
    s.box = [s.box[0] + d, s.box[1], s.box[2] + d, s.box[3]];
    for (const f of s.frames) f.box = [f.box[0] + d, f.box[1], f.box[2] + d, f.box[3]];
  }
  const fixed = (s: Seen): number => (s.frames.some((f) => f.later.length > 0) ? 0 : 1);
  const order = [...seen.entries()].sort((a, b) => fixed(a[1]) - fixed(b[1]) || a[1].box[1] - b[1].box[1]);
  const done = new Set<string>();
  for (const [key, s] of order) {
    const tops = s.frames.map((f) => f.box[1]).sort((a, b) => a - b);
    const rest = tops[Math.floor(tops.length / 2)];
    const near = s.frames.filter((f) => Math.abs(f.box[1] - rest) < H * 0.03);
    const calm = near.length ? near : s.frames;
    const home: Area = [Math.min(...calm.map((f) => f.box[0])), Math.min(...calm.map((f) => f.box[1])), Math.max(...calm.map((f) => f.box[2])), Math.max(...calm.map((f) => f.box[3]))];
    const clash = (d: number, soft: boolean): boolean => calm.some((f) => {
      const b = up(f.box, d);
      const g = soft ? 0 : gap;
      if (f.faces.some((q) => overlap(wide(b, g), q) > (soft ? Math.min(size(b), size(q)) * 0.1 : 0))) return true;
      if (!soft && f.later.some((q) => overlap(b, q) > 0)) return true;
      return f.others.some(([k, q]) => (done.has(k) || !soft) && overlap(wide(b, g), up(q, done.has(k) ? SHIFT.get(k) ?? 0 : 0)) > (soft ? Math.min(size(b), size(q)) * 0.12 : 0));
    });
    done.add(key);
    const scenic = calm.some((f) => f.later.length > 0);
    const goal = H > W ? H * 0.88 : H * 0.945;
    const sink = s.low && !scenic && home[1] + home[3] < H * 1.2;
    if (!sink && !clash(0, true)) continue;
    let best = Infinity;
    let pick = 0;
    const reach = scenic ? 14 : 92;
    for (let c = -reach; c <= reach; c++) {
      const d = c * H * 0.01;
      const b = up(home, d);
      if (b[1] < H * 0.045 || b[3] > (sink ? goal + H * 0.005 : H * 0.955) || clash(d, false)) continue;
      const cover = Math.max(...calm.map((f) => f.bodies.reduce((a, q) => a + overlap(up(f.box, d), q), 0) / size(f.box)));
      const cost = sink ? goal - b[3] + cover * H * 0.5 : Math.abs(d) + cover * H * 4 + (d > 0 ? H * 0.04 : 0);
      if (cost < best) [best, pick] = [cost, d];
    }
    if (best < Infinity) SHIFT.set(key, pick);
  }
  if (!seen.size) return;
  tasting = new Map();
  try {
    for (let i = 0; i < n; i += 2) paint((duration * (i + 0.5)) / n);
    chooseInks();
  } finally {
    tasting = null;
  }
}
function worldBox(ctx: C, x0: number, y0: number, x1: number, y1: number): [number, number, number, number] {
  const m = ctx.getTransform();
  const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

type P = [number, number];

function ikPref(s: P, tg: P, a: number, b: number, pref: P): [P, P] {
  const dx = tg[0] - s[0];
  const dy = tg[1] - s[1];
  const d = clamp(Math.hypot(dx, dy), Math.abs(a - b) + 1e-3, a + b - 1e-3);
  const ang = Math.atan2(dy, dx);
  const A = Math.acos(clamp((a * a + d * d - b * b) / (2 * a * d), -1, 1));
  const hand: P = [s[0] + Math.cos(ang) * d, s[1] + Math.sin(ang) * d];
  const e1: P = [s[0] + Math.cos(ang + A) * a, s[1] + Math.sin(ang + A) * a];
  const e2: P = [s[0] + Math.cos(ang - A) * a, s[1] + Math.sin(ang - A) * a];
  const mx = (s[0] + hand[0]) / 2;
  const my = (s[1] + hand[1]) / 2;
  const score = (e: P) => (e[0] - mx) * pref[0] + (e[1] - my) * pref[1];
  return [score(e1) >= score(e2) ? e1 : e2, hand];
}

function strokePath(ctx: C, pts: P[], width: number, color: string, outline: string | null, ow: number) {
  const path = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
  };
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (outline) {
    path();
    ctx.strokeStyle = outline;
    ctx.lineWidth = width + ow * 2;
    ctx.stroke();
  }
  path();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.stroke();
}

function shapeFill(ctx: C, build: () => void, fill: string, outline: string | null, ow: number, shadeAmt = 0, shadeX = 0) {
  build();
  ctx.fillStyle = fill;
  ctx.fill();
  if (shadeAmt > 0) {
    ctx.save();
    build();
    ctx.clip();
    ctx.fillStyle = `rgba(20,10,40,${shadeAmt})`;
    ctx.fillRect(shadeX, -1e4, 2e4, 2e4);
    ctx.restore();
  }
  if (outline) {
    build();
    ctx.strokeStyle = outline;
    ctx.lineWidth = ow;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
}

const MOODS = ['happy', 'smile', 'grin', 'laugh', 'excited', 'surprised', 'neutral', 'serious', 'sad', 'angry', 'smug', 'wink', 'worried', 'sleepy', 'scared', 'terrified', 'scream', 'shock', 'cry', 'dizzy', 'money', 'love', 'dead', 'confused', 'proud'];
const MOOD_ALIAS: Record<string, string> = {
  joy: 'happy', joyful: 'happy', glad: 'happy', cheerful: 'happy', smiling: 'smile', calm: 'smile', relaxed: 'smile', content: 'smile', friendly: 'smile',
  afraid: 'scared', fear: 'scared', fearful: 'scared', frightened: 'scared', nervous: 'worried', anxious: 'worried', concerned: 'worried', stressed: 'worried',
  panic: 'terrified', panicked: 'terrified', horrified: 'terrified', screaming: 'scream', yelling: 'scream', shout: 'scream', shouting: 'scream',
  shocked: 'shock', stunned: 'shock', amazed: 'surprised', astonished: 'surprised', crying: 'cry', tears: 'cry', sobbing: 'cry', upset: 'sad', unhappy: 'sad',
  mad: 'angry', furious: 'angry', annoyed: 'angry', disgusted: 'angry', grumpy: 'angry', confident: 'smug', cool: 'smug', sly: 'smug',
  closed: 'proud', eyesclosed: 'proud', peaceful: 'proud', satisfied: 'proud', savoring: 'proud', gentle: 'smile', tender: 'smile', warm: 'smile', hopeful: 'smile', lonely: 'sad', melancholic: 'sad', disappointed: 'sad', heartbroken: 'cry', awe: 'surprised', wonder: 'surprised', curious2: 'confused', delighted: 'happy', overjoyed: 'laugh', playful: 'wink', mischievous: 'smug', guilty: 'worried', embarrassed: 'worried', innocent: 'smile', exhausted: 'sleepy', surprise: 'surprised', astonishment: 'surprised', panting: 'worried', proudly: 'proud',
  thinking: 'neutral', blank: 'neutral', bored: 'sleepy', tired: 'sleepy', sleep: 'sleepy', determined: 'serious', focused: 'serious', stern: 'serious',
  inlove: 'love', loving: 'love', rich: 'money', greedy: 'money', dazed: 'dizzy', ko: 'dead', knocked: 'dead', puzzled: 'confused', curious: 'confused',
  laughing: 'laugh', hysterical: 'laugh', ecstatic: 'excited', hyped: 'excited', winking: 'wink', triumphant: 'proud', smiles: 'smile',
};
function resolveMood(raw: unknown): string {
  if (typeof raw === 'number') return raw < 0.2 ? 'neutral' : raw < 0.6 ? 'smile' : 'happy';
  const s = String(raw ?? 'smile').toLowerCase().trim().replace(/[\s_-]+/g, '');
  if (MOODS.includes(s)) return s;
  if (MOOD_ALIAS[s]) return MOOD_ALIAS[s];
  if (raw !== undefined) kitNote(`Mood "${raw}" does not exist, so the face smiled instead. Moods: ${MOODS.join(', ')}.`);
  return 'smile';
}

function specialEyes(ctx: C, eyes: [number, number][], ey: number, r: number, mood: string, t: number, ink: string, out: string | null, ow: number): boolean {
  if (mood === 'dizzy') {
    eyes.forEach(([ex], i) => {
      ctx.beginPath();
      for (let k = 0; k <= 40; k++) {
        const a = (k / 40) * TAU * 2.2 + t * 6 * (i ? -1 : 1);
        const rr = (k / 40) * r * 0.17;
        const px = ex + Math.cos(a) * rr;
        const py = ey + Math.sin(a) * rr;
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.045;
      ctx.stroke();
    });
    return true;
  }
  if (mood === 'dead') {
    eyes.forEach(([ex]) => {
      line(ctx, ex - r * 0.1, ey - r * 0.1, ex + r * 0.1, ey + r * 0.1, ink, r * 0.065);
      line(ctx, ex + r * 0.1, ey - r * 0.1, ex - r * 0.1, ey + r * 0.1, ink, r * 0.065);
    });
    return true;
  }
  if (mood === 'love') {
    eyes.forEach(([ex]) => heart(ctx, ex, ey + r * 0.02, r * (0.3 + 0.04 * Math.sin(t * 9)), '#ff3b6b'));
    return true;
  }
  if (mood === 'money') {
    eyes.forEach(([ex]) => {
      ellipse(ctx, ex, ey, r * 0.16, r * 0.19, '#ffffff', 0, out ?? undefined, ow * 0.7);
      text(ctx, '$', ex, ey + r * 0.02, { size: r * 0.3, color: '#16a34a', weight: 900, font: 'clean' });
    });
    return true;
  }
  if (mood === 'cry' || mood === 'proud') {
    eyes.forEach(([ex]) => {
      ctx.beginPath();
      if (mood === 'cry') ctx.arc(ex, ey - r * 0.02, r * 0.1, Math.PI * 0.15, Math.PI * 0.85);
      else ctx.arc(ex, ey + r * 0.07, r * 0.1, Math.PI * 1.1, Math.PI * 1.9);
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.07;
      ctx.lineCap = 'round';
      ctx.stroke();
      if (mood === 'cry') {
        const k = (t * 1.7 + ex * 0.01) % 1;
        rect(ctx, ex - r * 0.045, ey + r * 0.08, r * 0.09, r * (0.25 + k * 0.45), 'rgba(110,190,255,0.85)', r * 0.045);
        circle(ctx, ex, ey + r * (0.33 + k * 0.45), r * 0.06, 'rgba(110,190,255,0.85)');
      }
    });
    return true;
  }
  if (mood === 'scared' || mood === 'terrified' || mood === 'scream' || mood === 'shock') {
    const shake = mood === 'shock' ? 0 : Math.sin(t * 40) * r * 0.012;
    eyes.forEach(([ex, w]) => {
      ellipse(ctx, ex + shake, ey, r * 0.17 * w, r * (mood === 'scared' ? 0.19 : 0.23), '#ffffff', 0, out ?? undefined, ow * 0.7);
      circle(ctx, ex + shake, ey + r * 0.01, r * (mood === 'shock' ? 0.075 : 0.05), ink);
    });
    return true;
  }
  return false;
}

const TINT = 'tint';
const inkOf = (out: string | null, fill: string): string | null => (out === TINT ? shade(fill, -0.5) : out);

function tube(ctx: C, pts: P[], w0: number, w1: number, color: string, out: string | null, ow: number, lx = 1) {
  const line2: [number, number, number][] = [];
  const add = (px: number, py: number, k: number) => line2.push([px, py, lerp(w0, w1, k) / 2]);
  if (pts.length < 3) for (let i = 0; i <= 12; i++) add(lerp(pts[0][0], pts[1][0], i / 12), lerp(pts[0][1], pts[1][1], i / 12), i / 12);
  else {
    const [p, m, e] = pts;
    const f = 0.36;
    const s0: P = [lerp(p[0], m[0], 1 - f), lerp(p[1], m[1], 1 - f)];
    const s1: P = [lerp(m[0], e[0], f), lerp(m[1], e[1], f)];
    for (let i = 0; i <= 11; i++) add(lerp(p[0], s0[0], i / 11), lerp(p[1], s0[1], i / 11), (i / 11) * 0.34);
    for (let i = 1; i <= 9; i++) {
      const k = i / 9;
      const j = 1 - k;
      add(j * j * s0[0] + 2 * j * k * m[0] + k * k * s1[0], j * j * s0[1] + 2 * j * k * m[1] + k * k * s1[1], 0.34 + k * 0.32);
    }
    for (let i = 1; i <= 11; i++) add(lerp(s1[0], e[0], i / 11), lerp(s1[1], e[1], i / 11), 0.66 + (i / 11) * 0.34);
  }
  const n = line2.length;
  const norm = line2.map((_, m) => {
    const p = line2[Math.max(0, m - 1)];
    const q = line2[Math.min(n - 1, m + 1)];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    return [-(q[1] - p[1]) / l, (q[0] - p[0]) / l] as P;
  });
  const hull = (grow: number, fill: string) => {
    ctx.beginPath();
    line2.forEach(([px, py, pr], m) => ctx.lineTo(px + norm[m][0] * (pr + grow), py + norm[m][1] * (pr + grow)));
    for (let m = n - 1; m >= 0; m--) ctx.lineTo(line2[m][0] - norm[m][0] * (line2[m][2] + grow), line2[m][1] - norm[m][1] * (line2[m][2] + grow));
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.beginPath();
    for (const m of [0, Math.floor(n / 2), n - 1]) {
      ctx.moveTo(line2[m][0] + line2[m][2] + grow, line2[m][1]);
      ctx.arc(line2[m][0], line2[m][1], line2[m][2] + grow, 0, TAU);
    }
    ctx.fill();
  };
  const strip = (dx: number, dy: number, f: number, color2: string) => {
    ctx.beginPath();
    line2.forEach(([px, py, pr]) => ctx.lineTo(px + dx * pr, py + dy * pr));
    ctx.strokeStyle = color2;
    ctx.lineWidth = Math.max(0.3, (w0 + w1) * 0.5 * f);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  };
  const ink = inkOf(out, color);
  if (ink) hull(ow, ink);
  hull(0, color);
  strip(0.42 * lx, 0.12, 0.52, 'rgba(16,6,34,0.14)');
  strip(-0.48 * lx, -0.1, 0.2, 'rgba(255,255,255,0.13)');
}

function palmDraw(ctx: C, p: P, ang: number, hr: number, col: string, ink: string | null, ow: number, open: boolean, thumb: number) {
  ctx.save();
  ctx.translate(p[0], p[1]);
  ctx.rotate(ang);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (open) {
    const fingers = () => {
      ctx.beginPath();
      [[-0.5, 1.5], [-0.17, 1.78], [0.17, 1.74], [0.5, 1.42]].forEach(([fa, len]) => {
        ctx.moveTo(hr * 0.5 * Math.cos(fa), hr * 0.95 * Math.sin(fa));
        ctx.lineTo(hr * len * Math.cos(fa * 0.8), hr * len * Math.sin(fa * 0.8));
      });
      ctx.moveTo(-hr * 0.1, thumb * hr * 0.45);
      ctx.lineTo(hr * 0.5, thumb * hr * 1.18);
    };
    if (ink) {
      fingers();
      ctx.strokeStyle = ink;
      ctx.lineWidth = hr * 0.46 + ow * 2;
      ctx.stroke();
      ellipse(ctx, hr * 0.26, 0, hr * 0.86 + ow, hr * 0.84 + ow, ink);
    }
    fingers();
    ctx.strokeStyle = col;
    ctx.lineWidth = hr * 0.46;
    ctx.stroke();
    ellipse(ctx, hr * 0.26, 0, hr * 0.86, hr * 0.84, col);
  } else {
    ellipse(ctx, hr * 0.42, 0, hr * 1.02, hr * 0.84, col, 0, ink ?? undefined, ow);
    ellipse(ctx, hr * 0.42, thumb * hr * 0.58, hr * 0.62, hr * 0.3, col, thumb * 0.35, ink ?? undefined, ow * 0.85);
    if (ink) {
      ctx.strokeStyle = ink;
      ctx.globalAlpha *= 0.4;
      ctx.lineWidth = ow * 0.7;
      ctx.beginPath();
      for (const k of [-0.42, -0.08]) {
        ctx.moveTo(hr * 0.95, k * thumb * hr);
        ctx.lineTo(hr * 1.3, k * thumb * hr);
      }
      ctx.stroke();
    }
  }
  ctx.restore();
}

function shoeDraw(ctx: C, x: number, y: number, S: number, ang: number, col: string, side: boolean, sgn: number, out: string | null, ow: number, sole: string | null) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  const u = S;
  ctx.beginPath();
  if (side) {
    ctx.moveTo(-u * 0.036, -u * 0.05);
    ctx.quadraticCurveTo(-u * 0.05, -u * 0.012, -u * 0.044, 0);
    ctx.lineTo(u * 0.074, 0);
    ctx.quadraticCurveTo(u * 0.094, -u * 0.026, u * 0.056, -u * 0.036);
    ctx.quadraticCurveTo(u * 0.034, -u * 0.044, u * 0.03, -u * 0.056);
  } else {
    ctx.moveTo(-u * 0.03, -u * 0.05);
    ctx.quadraticCurveTo(-u * 0.05 + sgn * u * 0.012, -u * 0.012, -u * 0.044 + sgn * u * 0.014, 0);
    ctx.lineTo(u * 0.044 + sgn * u * 0.014, 0);
    ctx.quadraticCurveTo(u * 0.05 + sgn * u * 0.012, -u * 0.012, u * 0.03, -u * 0.05);
  }
  ctx.closePath();
  const g = ctx.createLinearGradient(0, -u * 0.05, 0, 0);
  g.addColorStop(0, shade(col, 0.12));
  g.addColorStop(1, shade(col, -0.1));
  ctx.fillStyle = g;
  ctx.fill();
  const ink = inkOf(out, col);
  if (ink) {
    ctx.strokeStyle = ink;
    ctx.lineWidth = ow;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  const s0 = side ? -u * 0.046 : -u * 0.046 + sgn * u * 0.014;
  const s1 = side ? u * 0.082 : u * 0.046 + sgn * u * 0.014;
  rect(ctx, s0, -u * 0.0105, s1 - s0, u * 0.0125, sole ?? (shade(col, 0) === col ? mix(col, '#ffffff', 0.62) : mix(col, '#ffffff', 0.55)), u * 0.005);
  ctx.restore();
}

function headDraw(ctx: C, hx: number, hy: number, r: number, wide: number, skin: string, side: boolean, lx: number, out: string | null, ow: number) {
  const ink = inkOf(out, skin) ?? undefined;
  const w = r * wide;
  if (side) {
    ellipse(ctx, hx - w * 0.72, hy + r * 0.12, r * 0.17, r * 0.24, skin, 0, ink, ow);
  } else {
    for (const e of [-1, 1]) {
      ellipse(ctx, hx + e * w * 0.99, hy + r * 0.08, r * 0.17, r * 0.24, e * lx > 0 ? shade(skin, -0.12) : skin, 0, ink, ow);
      ellipse(ctx, hx + e * w * 1.0, hy + r * 0.09, r * 0.08, r * 0.13, shade(skin, -0.2));
    }
  }
  const d = side ? 0.05 : 0;
  const face = () => {
    ctx.beginPath();
    ctx.moveTo(hx, hy - r * 1.06);
    ctx.bezierCurveTo(hx + w * 0.68, hy - r * 1.06, hx + w * (1.01 + d), hy - r * 0.62, hx + w * (1.0 + d * 0.4), hy - r * 0.08);
    ctx.bezierCurveTo(hx + w * (0.99 + d), hy + r * 0.48, hx + w * (0.62 + d * 2), hy + r * 0.98, hx + w * d * 2, hy + r * 0.98);
    ctx.bezierCurveTo(hx - w * (0.6 - d), hy + r * 0.98, hx - w * (0.97 - d), hy + r * 0.5, hx - w * (1.0 - d), hy - r * 0.08);
    ctx.bezierCurveTo(hx - w * 1.02, hy - r * 0.62, hx - w * 0.68, hy - r * 1.06, hx, hy - r * 1.06);
    ctx.closePath();
  };
  face();
  const g = ctx.createLinearGradient(hx - lx * r * 0.9, hy - r * 0.8, hx + lx * r, hy + r * 0.8);
  g.addColorStop(0, shade(skin, 0.1));
  g.addColorStop(0.55, skin);
  g.addColorStop(1, shade(skin, -0.13));
  ctx.fillStyle = g;
  ctx.fill();
  if (side) {
    ellipse(ctx, hx - w * 0.68, hy + r * 0.12, r * 0.15, r * 0.22, skin);
    ctx.beginPath();
    ctx.arc(hx - w * 0.68, hy + r * 0.12, r * 0.1, Math.PI * 0.55, Math.PI * 1.6);
    ctx.strokeStyle = shade(skin, -0.28);
    ctx.lineWidth = r * 0.04;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  if (ink) {
    face();
    ctx.strokeStyle = ink;
    ctx.lineWidth = ow;
    ctx.stroke();
  }
}

function drawFace(ctx: C, hx: number, hy: number, r: number, o: Opts, t: number, side: boolean, out: string | null, ow: number) {
  const skin = o.skin ?? '#f2c6a0';
  const mood = resolveMood(o.mood ?? o.face);
  const look = Array.isArray(o.look) ? o.look : [Math.sin(t * 0.7 + num(o.seed, 0)) * 0.25, 0];
  const lkx = clamp(num(look[0], 0), -1, 1);
  const lky = clamp(num(look[1], 0), -1, 1);
  const turn = (side ? 0.26 : 0) * r + lkx * r * 0.05;
  const blinkT = (t * 0.31 + num(o.seed, 0) * 0.13 + 0.35) % 1;
  const blink = mood === 'sleepy' ? 0.35 : blinkT > 0.955 ? 0.06 : 1;
  const ink = '#2a1a1c';
  const soft = out === TINT ? shade(skin, -0.62) : ink;
  const eyeInk = out === TINT ? '#4a2f28' : out;
  const ey = hy - r * 0.04 + lky * r * 0.03;
  const eyes: [number, number][] = side ? [[hx + turn - r * 0.35, 1], [hx + turn + r * 0.36, 0.8]] : [[hx + turn - r * 0.38, 1], [hx + turn + r * 0.38, 1]];
  const girl = o.lashes ?? ['long', 'bun', 'ponytail', 'bob'].includes(String(o.hairStyle ?? ''));
  const beard = String(o.beard ?? 'none');
  const hairC = o.beardColor ?? o.hair ?? '#3b2a20';
  const mx = hx + turn * 1.12;
  const my = hy + r * 0.52;
  if (['happy', 'smile', 'grin', 'excited', 'laugh', 'wink', 'love', 'proud', 'worried', 'cry'].includes(mood) && o.blush !== false) eyes.forEach(([ex, w], i) => ellipse(ctx, ex + (i ? 0.1 : -0.1) * r, hy + r * 0.32, r * 0.19 * w, r * 0.115, 'rgba(240,84,70,0.2)'));
  if (beard !== 'none' && beard !== 'false') {
    const full = beard === 'full';
    if (beard === 'stubble' || beard === 'short' || full) {
      const c = beard === 'stubble' ? mix(skin, hairC, 0.32) : hairC;
      const low = full ? 1.36 : beard === 'short' ? 1.09 : 0.985;
      const top = full ? 0.02 : 0.08;
      ctx.beginPath();
      ctx.moveTo(hx - r * 1.0, hy - r * 0.02);
      ctx.bezierCurveTo(hx - r * (full ? 1.12 : 1.02), hy + r * 0.62, hx - r * 0.6, hy + r * low, hx + turn * 0.4, hy + r * low);
      ctx.bezierCurveTo(hx + r * 0.66, hy + r * low, hx + r * (full ? 1.12 : 1.04), hy + r * 0.62, hx + r * 1.0, hy - r * 0.02);
      ctx.bezierCurveTo(hx + r * 0.84, hy + r * (0.3 + top), mx + r * 0.62, hy + r * (0.32 + top), mx + r * 0.34, hy + r * (0.33 + top));
      ctx.quadraticCurveTo(mx, hy + r * (0.25 + top), mx - r * 0.34, hy + r * (0.33 + top));
      ctx.bezierCurveTo(mx - r * 0.62, hy + r * (0.32 + top), hx - r * 0.84, hy + r * (0.3 + top), hx - r * 1.0, hy - r * 0.02);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, hy, 0, hy + r * 1.3);
      g.addColorStop(0, c);
      g.addColorStop(1, shade(c, beard === 'stubble' ? 0 : 0.12));
      ctx.fillStyle = g;
      ctx.fill();
      const bi = beard === 'stubble' ? null : inkOf(out, c);
      if (bi) {
        ctx.strokeStyle = bi;
        ctx.lineWidth = ow * 0.9;
        ctx.stroke();
      }
    }
    if (beard === 'goatee') ellipse(ctx, mx, hy + r * 0.86, r * 0.24, r * 0.22, hairC, 0, inkOf(out, hairC) ?? undefined, ow * 0.8);
  }
  const handled = specialEyes(ctx, eyes, ey, r, mood, t, ink, eyeInk, ow);
  if (mood === 'scared' || mood === 'terrified' || mood === 'worried') {
    const dx = side ? hx - r * 0.5 : hx + r * 0.78;
    const dk = (t * 0.8) % 1;
    ctx.beginPath();
    ctx.moveTo(dx, hy - r * 0.62 + dk * r * 0.3);
    ctx.quadraticCurveTo(dx + r * 0.12, hy - r * 0.36 + dk * r * 0.3, dx, hy - r * 0.3 + dk * r * 0.3);
    ctx.quadraticCurveTo(dx - r * 0.12, hy - r * 0.36 + dk * r * 0.3, dx, hy - r * 0.62 + dk * r * 0.3);
    ctx.fillStyle = 'rgba(150,210,255,0.92)';
    ctx.fill();
  }
  const iris = String(o.iris ?? '#5b3a24');
  if (!handled) eyes.forEach(([ex, w], i) => {
    const wink = mood === 'wink' && i === eyes.length - 1;
    const closed = wink || mood === 'laugh' || blink < 0.2;
    if (closed) {
      ctx.beginPath();
      if (mood === 'laugh' || wink) ctx.arc(ex, ey + r * 0.1, r * 0.19 * w, Math.PI * 1.1, Math.PI * 1.9);
      else ctx.arc(ex, ey - r * 0.06, r * 0.19 * w, Math.PI * 0.12, Math.PI * 0.88);
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.075;
      ctx.lineCap = 'round';
      ctx.stroke();
      return;
    }
    const big = mood === 'surprised' || mood === 'excited' ? 1.14 : 1;
    const rx = r * 0.205 * w * big;
    const ry = r * 0.25 * big;
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(ex, ey, rx, ry, 0, 0, TAU);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.clip();
    const ix = ex + (side ? r * 0.05 : 0) + lkx * r * 0.075;
    const iy = ey + r * 0.015 + lky * r * 0.075;
    circle(ctx, ix, iy, r * 0.145, shade(iris, -0.15));
    circle(ctx, ix, iy + r * 0.02, r * 0.12, iris);
    circle(ctx, ix, iy, r * 0.076, '#140b0b');
    circle(ctx, ix - r * 0.05, iy - r * 0.065, r * 0.046, '#ffffff');
    circle(ctx, ix + r * 0.05, iy + r * 0.055, r * 0.02, 'rgba(255,255,255,0.75)');
    ellipse(ctx, ex, ey - ry * 1.02, rx * 1.2, ry * 0.34, 'rgba(60,24,24,0.16)');
    const lid = mood === 'sleepy' ? 0.62 : mood === 'smug' ? 0.42 : mood === 'angry' || mood === 'serious' ? 0.24 : 0;
    if (lid) {
      ctx.fillStyle = shade(skin, -0.06);
      ctx.beginPath();
      const slope = mood === 'angry' ? (i === 0 ? 1 : -1) * ry * 0.35 : 0;
      ctx.moveTo(ex - rx * 1.3, ey - ry * 1.4);
      ctx.lineTo(ex + rx * 1.3, ey - ry * 1.4);
      ctx.lineTo(ex + rx * 1.3, ey - ry + ry * 2 * lid + slope);
      ctx.lineTo(ex - rx * 1.3, ey - ry + ry * 2 * lid - slope);
      ctx.closePath();
      ctx.fill();
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.05;
      ctx.beginPath();
      ctx.moveTo(ex - rx * 1.3, ey - ry + ry * 2 * lid - slope);
      ctx.lineTo(ex + rx * 1.3, ey - ry + ry * 2 * lid + slope);
      ctx.stroke();
    }
    ctx.restore();
    ctx.beginPath();
    ctx.ellipse(ex, ey, rx, ry, 0, Math.PI * 1.04, Math.PI * 1.96);
    ctx.strokeStyle = ink;
    ctx.lineWidth = r * 0.058;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(ex, ey, rx, ry, 0, Math.PI * 0.12, Math.PI * 0.88);
    ctx.strokeStyle = eyeInk ?? ink;
    ctx.globalAlpha *= 0.4;
    ctx.lineWidth = r * 0.024;
    ctx.stroke();
    ctx.globalAlpha /= 0.4;
    if (girl) {
      const e = i === 0 ? -1 : 1;
      ctx.beginPath();
      ctx.moveTo(ex + e * rx * 0.86, ey - ry * 0.5);
      ctx.lineTo(ex + e * rx * 1.36, ey - ry * 0.82);
      ctx.moveTo(ex + e * rx * 0.98, ey - ry * 0.2);
      ctx.lineTo(ex + e * rx * 1.42, ey - ry * 0.36);
      ctx.strokeStyle = ink;
      ctx.lineWidth = r * 0.044;
      ctx.stroke();
    }
  });
  const high = ['surprised', 'shock', 'scream', 'terrified', 'excited'].includes(mood) ? 0.54 : ['worried', 'scared', 'cry', 'laugh', 'happy', 'grin'].includes(mood) ? 0.47 : ['angry', 'serious'].includes(mood) ? 0.35 : 0.42;
  const slant = mood === 'angry' ? 0.16 : ['sad', 'worried', 'scared', 'terrified', 'cry'].includes(mood) ? -0.13 : mood === 'serious' ? 0.05 : mood === 'smug' ? 0.05 : 0;
  ctx.lineCap = 'round';
  ctx.strokeStyle = o.brows ?? shade(o.hair ?? '#3b2a20', -0.18);
  ctx.lineWidth = r * (girl ? 0.075 : 0.1);
  eyes.forEach(([ex, w], i) => {
    const e = i === 0 ? 1 : -1;
    const raise = (mood === 'smug' && i === 0) || (mood === 'confused' && i === 1) ? 0.12 : 0;
    const by = ey - r * (high + raise);
    const half = r * 0.2 * w;
    ctx.beginPath();
    ctx.moveTo(ex - half * e, by - slant * r * 0.5 + r * 0.03);
    ctx.quadraticCurveTo(ex, by - r * 0.07, ex + half * e, by + slant * r + r * 0.01);
    ctx.stroke();
  });
  if (o.glasses) {
    const gc = typeof o.glasses === 'string' && o.glasses.startsWith('#') ? o.glasses : '#2a2129';
    const sun = o.glasses === 'sun';
    const round = o.glasses === 'round' || o.glasses === true;
    ctx.lineWidth = r * 0.06;
    ctx.strokeStyle = gc;
    eyes.forEach(([ex, w]) => {
      ctx.beginPath();
      if (round) ctx.ellipse(ex, ey + r * 0.02, r * 0.31 * w, r * 0.31, 0, 0, TAU);
      else ctx.roundRect(ex - r * 0.32 * w, ey - r * 0.23, r * 0.64 * w, r * 0.48, r * 0.12);
      ctx.fillStyle = sun ? 'rgba(20,18,26,0.95)' : 'rgba(200,230,255,0.16)';
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(ex - r * 0.16 * w, ey + r * 0.08);
      ctx.lineTo(ex + r * 0.04 * w, ey - r * 0.16);
      ctx.save();
      ctx.strokeStyle = sun ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.55)';
      ctx.lineWidth = r * 0.05;
      ctx.stroke();
      ctx.restore();
    });
    ctx.beginPath();
    ctx.moveTo(eyes[0][0] + r * 0.31, ey);
    ctx.quadraticCurveTo((eyes[0][0] + eyes[1][0]) / 2, ey - r * 0.07, eyes[1][0] - r * 0.31 * eyes[1][1], ey);
    ctx.stroke();
  }
  ctx.beginPath();
  if (side) {
    ctx.moveTo(hx + turn * 1.15 + r * 0.02, hy + r * 0.06);
    ctx.quadraticCurveTo(hx + turn * 1.15 + r * 0.25, hy + r * 0.24, hx + turn * 1.15 + r * 0.02, hy + r * 0.29);
  } else {
    ctx.moveTo(hx + turn - r * 0.035, hy + r * 0.08);
    ctx.quadraticCurveTo(hx + turn + r * 0.17, hy + r * 0.25, hx + turn - r * 0.03, hy + r * 0.29);
  }
  ctx.strokeStyle = shade(skin, -0.32);
  ctx.lineWidth = r * 0.055;
  ctx.stroke();
  if (['mustache', 'full', 'goatee', 'short'].includes(beard)) {
    ctx.beginPath();
    ctx.moveTo(mx, hy + r * 0.33);
    ctx.bezierCurveTo(mx + r * 0.16, hy + r * 0.28, mx + r * 0.34, hy + r * 0.36, mx + r * 0.4, hy + r * 0.47);
    ctx.bezierCurveTo(mx + r * 0.24, hy + r * 0.46, mx + r * 0.1, hy + r * 0.46, mx, hy + r * 0.41);
    ctx.bezierCurveTo(mx - r * 0.1, hy + r * 0.46, mx - r * 0.24, hy + r * 0.46, mx - r * 0.4, hy + r * 0.47);
    ctx.bezierCurveTo(mx - r * 0.34, hy + r * 0.36, mx - r * 0.16, hy + r * 0.28, mx, hy + r * 0.33);
    ctx.closePath();
    ctx.fillStyle = shade(hairC, -0.1);
    ctx.fill();
  }
  const dark = beard === 'short' || beard === 'full';
  const talk = o.talk === true ? Math.abs(Math.sin(t * 13)) * (0.5 + 0.5 * Math.abs(Math.sin(t * 3.1))) : typeof o.talk === 'number' ? clamp(o.talk, 0, 1) : 0;
  const lip = dark ? '#3a1512' : soft;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const w = side ? 0.9 : 1;
  const openMouth = (half: number, up2: number, down: number, teeth: boolean) => {
    const shape = () => {
      ctx.beginPath();
      ctx.moveTo(mx - r * half * w, my - r * up2);
      ctx.quadraticCurveTo(mx, my - r * up2 * 0.2, mx + r * half * w, my - r * up2);
      ctx.bezierCurveTo(mx + r * half * w, my + r * down * 0.8, mx + r * half * 0.5, my + r * down, mx, my + r * down);
      ctx.bezierCurveTo(mx - r * half * 0.5, my + r * down, mx - r * half * w, my + r * down * 0.8, mx - r * half * w, my - r * up2);
      ctx.closePath();
    };
    shape();
    ctx.fillStyle = '#6e1f1f';
    ctx.fill();
    ctx.save();
    ctx.clip();
    if (teeth) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(mx - r * half, my - r * (up2 + 0.02), r * half * 2, r * (up2 * 0.8 + 0.12));
    }
    ellipse(ctx, mx, my + r * down * 1.0, r * half * 0.62, r * down * 0.5, '#ef7b74');
    ctx.restore();
    shape();
    ctx.strokeStyle = '#4b1512';
    ctx.lineWidth = r * 0.045;
    ctx.stroke();
  };
  if (mood === 'laugh') openMouth(0.36, 0.1, 0.32, true);
  else if (mood === 'grin' || mood === 'excited') openMouth(0.33, 0.08, mood === 'excited' ? 0.28 : 0.2, true);
  else if (mood === 'scream' || mood === 'terrified') openMouth(0.28, 0.14, 0.34 + 0.03 * Math.sin(t * 30), true);
  else if (mood === 'surprised' || mood === 'shock') {
    ellipse(ctx, mx, my + r * 0.05, r * 0.13, r * (mood === 'shock' ? 0.22 : 0.17), '#6e1f1f', 0, '#4b1512', r * 0.045);
  } else if (talk > 0.08) openMouth(0.2 + 0.05 * talk, 0.03, 0.06 + 0.2 * talk, true);
  else if (mood === 'scared') openMouth(0.22, 0.02, 0.1 + 0.03 * Math.sin(t * 25), true);
  else if (mood === 'money') openMouth(0.34, 0.08, 0.2, true);
  else {
    ctx.beginPath();
    ctx.strokeStyle = lip;
    ctx.lineWidth = r * 0.068;
    if (mood === 'sad' || mood === 'worried' || mood === 'cry') {
      ctx.moveTo(mx - r * 0.2 * w, my + r * 0.12);
      ctx.quadraticCurveTo(mx, my - r * 0.07, mx + r * 0.2 * w, my + r * 0.12);
    } else if (mood === 'dizzy' || mood === 'confused') {
      ctx.moveTo(mx - r * 0.2, my + r * 0.04);
      ctx.bezierCurveTo(mx - r * 0.08, my - r * 0.1, mx + r * 0.02, my + r * 0.16, mx + r * 0.2, my);
    } else if (mood === 'neutral' || mood === 'serious' || mood === 'sleepy' || mood === 'dead') {
      ctx.moveTo(mx - r * 0.16 * w, my + r * 0.02);
      ctx.lineTo(mx + r * 0.16 * w, my + r * 0.02);
    } else if (mood === 'angry') {
      ctx.moveTo(mx - r * 0.2 * w, my + r * 0.08);
      ctx.quadraticCurveTo(mx, my - r * 0.05, mx + r * 0.2 * w, my + r * 0.08);
    } else if (mood === 'smug') {
      ctx.moveTo(mx - r * 0.18, my + r * 0.05);
      ctx.quadraticCurveTo(mx + r * 0.08, my + r * 0.09, mx + r * 0.25, my - r * 0.07);
    } else {
      const deep = mood === 'happy' || mood === 'love' || mood === 'proud' ? 0.25 : 0.19;
      ctx.moveTo(mx - r * 0.25 * w, my - r * 0.03);
      ctx.quadraticCurveTo(mx, my + r * deep, mx + r * 0.25 * w, my - r * 0.03);
    }
    ctx.stroke();
  }
}

function drawHair(ctx: C, hx: number, hy: number, r: number, style: string, color: string, t: number, side: boolean, back: boolean, out: string | null, ow: number) {
  const s = side ? -0.1 : 0;
  const X = (k: number) => hx + (k + s) * r;
  const Y = (k: number) => hy + k * r;
  const ink = inkOf(out, color);
  const put = (fill: string, build: () => void, top = -1.4, bottom = 0.2) => {
    build();
    const g = ctx.createLinearGradient(0, Y(top), 0, Y(bottom));
    g.addColorStop(0, shade(fill, 0.14));
    g.addColorStop(0.7, fill);
    g.addColorStop(1, shade(fill, -0.08));
    if (ink) {
      ctx.strokeStyle = ink;
      ctx.lineWidth = ow * 2;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
    ctx.fillStyle = g;
    ctx.fill();
  };
  if (back) {
    if (style === 'long' || style === 'bob') {
      const len = style === 'long' ? 2.15 : 1.08;
      const sw = Math.sin(t * 1.9) * 0.03;
      put(shade(color, -0.16), () => {
        ctx.beginPath();
        ctx.moveTo(X(-1.02), Y(-0.6));
        ctx.bezierCurveTo(X(-1.42), Y(0.2), X(-1.26 + sw), Y(len * 0.75), X(-1.02 + sw), Y(len));
        ctx.quadraticCurveTo(X(sw), Y(len + 0.16), X(1.02 + sw), Y(len));
        ctx.bezierCurveTo(X(1.26 + sw), Y(len * 0.75), X(1.42), Y(0.2), X(1.02), Y(-0.6));
        ctx.closePath();
      }, -0.6, len);
    } else if (style === 'afro') {
      put(color, () => {
        ctx.beginPath();
        for (let i = 0; i <= 12; i++) {
          const a = Math.PI * (0.86 + (i / 12) * 1.28);
          const px = X(Math.cos(a) * 1.18);
          const py = Y(-0.3 + Math.sin(a) * 1.14);
          ctx.moveTo(px + r * 0.44, py);
          ctx.arc(px, py, r * 0.44, 0, TAU);
        }
        ctx.moveTo(X(1.2), Y(-0.3));
        ctx.arc(X(0), Y(-0.3), r * 1.2, 0, TAU);
      });
    } else if (style === 'ponytail') {
      const sw = Math.sin(t * 3) * 0.12;
      const bx = side ? -0.9 : 0.78;
      const e = side ? -1 : 1;
      put(shade(color, -0.12), () => {
        ctx.beginPath();
        ctx.moveTo(X(bx - 0.1 * e), Y(-0.75));
        ctx.bezierCurveTo(X(bx + 0.95 * e + sw * 0.4), Y(-0.75), X(bx + 0.86 * e + sw), Y(0.55), X(bx + 0.42 * e + sw), Y(1.3));
        ctx.bezierCurveTo(X(bx + 0.4 * e + sw * 0.7), Y(0.7), X(bx + 0.1 * e), Y(0.3), X(bx - 0.1 * e), Y(-0.1));
        ctx.closePath();
      }, -0.8, 1.3);
    }
    return;
  }
  if (style === 'bald' || style === 'none') return;
  const dome = () => {
    ctx.beginPath();
    ctx.moveTo(X(-1.06), Y(-0.12));
    ctx.bezierCurveTo(X(-1.24), Y(-1.08), X(-0.64), Y(-1.4), X(0), Y(-1.38));
    ctx.bezierCurveTo(X(0.66), Y(-1.4), X(1.24), Y(-1.08), X(1.06 + (side ? 0.08 : 0)), Y(-0.12));
  };
  const shine = (y0 = -1.08) => {
    ctx.beginPath();
    ctx.moveTo(X(-0.62), Y(y0 + 0.14));
    ctx.quadraticCurveTo(X(-0.2), Y(y0 - 0.12), X(0.36), Y(y0));
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.lineWidth = r * 0.09;
    ctx.lineCap = 'round';
    ctx.stroke();
  };
  if (style === 'buzz') {
    ctx.save();
    ctx.globalAlpha *= 0.78;
    dome();
    ctx.bezierCurveTo(X(0.94), Y(-0.5), X(0.72), Y(-0.74), X(0.4), Y(-0.76));
    ctx.quadraticCurveTo(X(0), Y(-0.72), X(-0.4), Y(-0.76));
    ctx.bezierCurveTo(X(-0.72), Y(-0.74), X(-0.94), Y(-0.5), X(-1.06), Y(-0.12));
    ctx.closePath();
    ctx.clip();
    ellipse(ctx, X(0), Y(-0.1), r * 1.06, r * 1.04, color);
    ctx.restore();
    return;
  }
  if (style === 'mohawk') {
    put(color, () => {
      ctx.beginPath();
      ctx.moveTo(X(-0.34), Y(-0.8));
      for (const [px, py] of [[-0.5, -1.5], [-0.2, -1.25], [-0.1, -1.85], [0.1, -1.35], [0.34, -1.75], [0.36, -0.8]]) ctx.lineTo(X(px), Y(py));
      ctx.quadraticCurveTo(X(0), Y(-0.68), X(-0.34), Y(-0.8));
      ctx.closePath();
    }, -1.8, -0.7);
    return;
  }
  if (style === 'curly' || style === 'afro') {
    put(color, () => {
      ctx.beginPath();
      const n = style === 'afro' ? 8 : 10;
      for (let i = 0; i <= n; i++) {
        const a = Math.PI * (style === 'afro' ? 1.08 + (i / n) * 0.84 : 1.0 + (i / n) * 1.0);
        const rr = style === 'afro' ? 0.36 : 0.36 + 0.05 * Math.sin(i * 2.3);
        const px = X(Math.cos(a) * (style === 'afro' ? 0.9 : 1.0));
        const py = Y(-0.2 + Math.sin(a) * (style === 'afro' ? 0.86 : 0.95));
        ctx.moveTo(px + r * rr, py);
        ctx.arc(px, py, r * rr, 0, TAU);
      }
      for (const [px, py] of [[-0.5, -0.86], [0, -0.95], [0.5, -0.86]]) {
        ctx.moveTo(X(px) + r * 0.34, Y(py));
        ctx.arc(X(px), Y(py), r * 0.34, 0, TAU);
      }
    });
    if (style === 'curly') {
      ctx.strokeStyle = shade(color, -0.2);
      ctx.lineWidth = ow * 0.9;
      for (const [px, py] of [[-0.75, -0.72], [-0.3, -1.05], [0.25, -1.0], [0.72, -0.76]]) {
        ctx.beginPath();
        ctx.arc(X(px), Y(py), r * 0.17, Math.PI * 0.9, Math.PI * 2.1);
        ctx.stroke();
      }
    }
    return;
  }
  if (style === 'bun') {
    put(color, () => {
      ctx.beginPath();
      ctx.arc(X(side ? -0.5 : 0), Y(-1.52), r * 0.42, 0, TAU);
    }, -1.95, -1.1);
  }
  put(color, () => {
    if (style === 'spiky') {
      ctx.beginPath();
      ctx.moveTo(X(-1.08), Y(-0.1));
      for (const [px, py] of [[-1.34, -0.72], [-1.04, -0.8], [-1.12, -1.34], [-0.66, -1.22], [-0.5, -1.72], [-0.12, -1.36], [0.22, -1.82], [0.46, -1.36], [0.96, -1.52], [0.94, -1.02], [1.36, -0.94], [1.08, -0.1]]) ctx.lineTo(X(px), Y(py));
      ctx.bezierCurveTo(X(0.94), Y(-0.44), X(0.8), Y(-0.6), X(0.6), Y(-0.68));
      ctx.lineTo(X(0.34), Y(-0.42));
      ctx.lineTo(X(0.12), Y(-0.7));
      ctx.lineTo(X(-0.16), Y(-0.44));
      ctx.lineTo(X(-0.38), Y(-0.72));
      ctx.bezierCurveTo(X(-0.76), Y(-0.6), X(-0.92), Y(-0.44), X(-1.08), Y(-0.1));
    } else if (style === 'long' || style === 'bob') {
      const low = style === 'long' ? 0.95 : 0.72;
      ctx.beginPath();
      ctx.moveTo(X(-1.12), Y(low));
      ctx.bezierCurveTo(X(-1.36), Y(-0.1), X(-1.24), Y(-1.42), X(0), Y(-1.4));
      ctx.bezierCurveTo(X(1.24), Y(-1.42), X(1.36), Y(-0.1), X(1.12), Y(low));
      ctx.bezierCurveTo(X(0.92), Y(low - 0.25), X(0.98), Y(0.1), X(0.93), Y(-0.16));
      ctx.bezierCurveTo(X(0.72), Y(-0.36), X(0.4), Y(-0.6), X(0.16), Y(-0.92));
      ctx.bezierCurveTo(X(-0.1), Y(-0.55), X(-0.6), Y(-0.34), X(-0.93), Y(-0.16));
      ctx.bezierCurveTo(X(-0.98), Y(0.1), X(-0.92), Y(low - 0.25), X(-1.12), Y(low));
    } else if (style === 'bun' || style === 'ponytail') {
      dome();
      ctx.bezierCurveTo(X(0.98), Y(-0.5), X(0.66), Y(-0.72), X(0.42), Y(-0.86));
      ctx.bezierCurveTo(X(0.1), Y(-0.6), X(-0.5), Y(-0.56), X(-0.78), Y(-0.42));
      ctx.quadraticCurveTo(X(-0.98), Y(-0.3), X(-1.06), Y(-0.12));
    } else if (style === 'side') {
      dome();
      ctx.bezierCurveTo(X(0.96), Y(-0.42), X(0.9), Y(-0.52), X(0.76), Y(-0.62));
      ctx.bezierCurveTo(X(0.3), Y(-0.4), X(-0.32), Y(-0.52), X(-0.58), Y(-0.9));
      ctx.bezierCurveTo(X(-0.76), Y(-0.66), X(-0.94), Y(-0.46), X(-1.06), Y(-0.12));
    } else {
      dome();
      ctx.bezierCurveTo(X(0.92), Y(-0.42), X(0.8), Y(-0.6), X(0.57), Y(-0.67));
      ctx.bezierCurveTo(X(0.26), Y(-0.46), X(-0.23), Y(-0.51), X(-0.44), Y(-0.72));
      ctx.bezierCurveTo(X(-0.75), Y(-0.6), X(-0.88), Y(-0.44), X(-1.06), Y(-0.12));
    }
    ctx.closePath();
  });
  shine();
}

const HAT_KINDS = ['cap', 'beanie', 'top', 'crown', 'party', 'headset', 'chef', 'helmet', 'santa', 'cowboy', 'wizard', 'knight', 'pirate', 'police'];

function drawHat(ctx: C, hx: number, hy: number, r: number, kind: string, color: string, side: boolean, out: string | null, ow: number) {
  const X = (k: number) => hx + k * r;
  const Y = (k: number) => hy + k * r;
  const put = (fill: string, build: () => void, y0 = -1.6, y1 = -0.3) => {
    ctx.beginPath();
    build();
    ctx.closePath();
    const g = ctx.createLinearGradient(X(-1), Y(y0), X(1), Y(y1));
    g.addColorStop(0, shade(fill, 0.14));
    g.addColorStop(0.5, fill);
    g.addColorStop(1, shade(fill, -0.16));
    ctx.fillStyle = g;
    ctx.fill();
    const ink = inkOf(out, fill);
    if (ink) {
      ctx.strokeStyle = ink;
      ctx.lineWidth = ow;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';
      ctx.stroke();
    }
  };
  const dome = (h = 1.62, w = 1.14, base = -0.46) => {
    ctx.moveTo(X(-w), Y(base));
    ctx.bezierCurveTo(X(-w * 1.05), Y(-h * 0.86), X(-w * 0.58), Y(-h), X(0), Y(-h));
    ctx.bezierCurveTo(X(w * 0.58), Y(-h), X(w * 1.05), Y(-h * 0.86), X(w), Y(base));
    ctx.quadraticCurveTo(X(0), Y(base - 0.16), X(-w), Y(base));
  };
  if (kind === 'cap') {
    put(color, () => dome());
    circle(ctx, X(0), Y(-1.62), r * 0.09, shade(color, -0.12), inkOf(out, color) ?? undefined, ow * 0.8);
    put(shade(color, -0.14), () => {
      if (side) {
        ctx.moveTo(X(0.1), Y(-0.66));
        ctx.bezierCurveTo(X(0.9), Y(-0.8), X(1.5), Y(-0.62), X(1.78), Y(-0.34));
        ctx.bezierCurveTo(X(1.3), Y(-0.38), X(0.7), Y(-0.4), X(0.1), Y(-0.42));
      } else {
        ctx.moveTo(X(-0.98), Y(-0.54));
        ctx.bezierCurveTo(X(-0.86), Y(-0.16), X(0.86), Y(-0.16), X(0.98), Y(-0.54));
        ctx.quadraticCurveTo(X(0), Y(-0.78), X(-0.98), Y(-0.54));
      }
    });
  } else if (kind === 'beanie') {
    circle(ctx, X(0), Y(-1.72), r * 0.24, shade(color, 0.18), inkOf(out, color) ?? undefined, ow);
    put(color, () => dome(1.62, 1.12, -0.6));
    put(shade(color, -0.1), () => {
      ctx.roundRect(X(-1.17), Y(-0.86), r * 2.34, r * 0.42, r * 0.16);
    });
    ctx.strokeStyle = shade(color, -0.26);
    ctx.lineWidth = ow * 0.9;
    for (let i = -4; i <= 4; i++) line(ctx, X(i * 0.245), Y(-0.8), X(i * 0.245), Y(-0.5), shade(color, -0.24), ow * 0.9);
  } else if (kind === 'chef') {
    put('#fbf7ef', () => {
      ctx.moveTo(X(-0.86), Y(-0.9));
      ctx.bezierCurveTo(X(-1.7), Y(-1.2), X(-1.2), Y(-2.1), X(-0.56), Y(-1.86));
      ctx.bezierCurveTo(X(-0.3), Y(-2.42), X(0.4), Y(-2.4), X(0.56), Y(-1.86));
      ctx.bezierCurveTo(X(1.24), Y(-2.1), X(1.7), Y(-1.2), X(0.86), Y(-0.9));
    }, -2.2, -0.8);
    put('#efe8da', () => ctx.roundRect(X(-0.98), Y(-1.06), r * 1.96, r * 0.52, r * 0.08));
  } else if (kind === 'knight') {
    const m = '#b3bed3';
    put(color, () => {
      ctx.moveTo(X(0.16), Y(-1.42));
      ctx.bezierCurveTo(X(0.05), Y(-2.5), X(-1.5), Y(-2.45), X(-1.86), Y(-1.15));
      ctx.bezierCurveTo(X(-1.5), Y(-1.5), X(-0.9), Y(-1.7), X(-0.28), Y(-1.3));
    }, -2.4, -1.2);
    put(m, () => {
      if (side) {
        ctx.moveTo(X(-1.02), Y(0.84));
        ctx.bezierCurveTo(X(-1.42), Y(-0.6), X(-1.0), Y(-1.52), X(0), Y(-1.54));
        ctx.bezierCurveTo(X(0.86), Y(-1.52), X(1.2), Y(-1.05), X(1.12), Y(-0.6));
        ctx.lineTo(X(0.3), Y(-0.6));
        ctx.bezierCurveTo(X(-0.1), Y(-0.45), X(-0.16), Y(0.3), X(0.04), Y(0.92));
        ctx.quadraticCurveTo(X(-0.5), Y(1.08), X(-1.02), Y(0.84));
      } else {
        ctx.moveTo(X(-1.04), Y(0.78));
        ctx.bezierCurveTo(X(-1.36), Y(-0.6), X(-1.0), Y(-1.52), X(0), Y(-1.54));
        ctx.bezierCurveTo(X(1.0), Y(-1.52), X(1.36), Y(-0.6), X(1.04), Y(0.78));
        ctx.lineTo(X(0.78), Y(0.72));
        ctx.bezierCurveTo(X(0.96), Y(0), X(0.92), Y(-0.5), X(0.74), Y(-0.6));
        ctx.quadraticCurveTo(X(0), Y(-0.74), X(-0.74), Y(-0.6));
        ctx.bezierCurveTo(X(-0.92), Y(-0.5), X(-0.96), Y(0), X(-0.78), Y(0.72));
      }
    }, -1.54, 0.8);
    put(shade(m, 0.16), () => {
      if (side) {
        ctx.moveTo(X(-0.12), Y(-0.66));
        ctx.lineTo(X(1.3), Y(-0.62));
        ctx.quadraticCurveTo(X(1.52), Y(-1.06), X(1.0), Y(-1.32));
        ctx.quadraticCurveTo(X(0.4), Y(-1.46), X(-0.1), Y(-1.18));
      } else {
        ctx.moveTo(X(-1.06), Y(-0.6));
        ctx.quadraticCurveTo(X(0), Y(-0.86), X(1.06), Y(-0.6));
        ctx.quadraticCurveTo(X(1.12), Y(-1.12), X(0.62), Y(-1.3));
        ctx.quadraticCurveTo(X(0), Y(-1.44), X(-0.62), Y(-1.3));
        ctx.quadraticCurveTo(X(-1.12), Y(-1.12), X(-1.06), Y(-0.6));
      }
    }, -1.4, -0.6);
    for (let i = 0; i < 4; i++) {
      const u = side ? 0.42 + i * 0.22 : -0.45 + i * 0.3;
      line(ctx, X(u), Y(-0.86), X(u), Y(-1.1), '#4a5268', r * 0.055);
    }
    circle(ctx, X(side ? -0.16 : -1.03), Y(-0.86), r * 0.1, '#f0c65a', '#8a6420', ow * 0.7);
    if (!side) circle(ctx, X(1.03), Y(-0.86), r * 0.1, '#f0c65a', '#8a6420', ow * 0.7);
  } else if (kind === 'pirate') {
    put(color, () => {
      ctx.moveTo(X(-1.8), Y(-0.82));
      ctx.bezierCurveTo(X(-1.3), Y(-1.3), X(-1.0), Y(-2.0), X(0), Y(-2.02));
      ctx.bezierCurveTo(X(1.0), Y(-2.0), X(1.3), Y(-1.3), X(1.8), Y(-0.82));
      ctx.bezierCurveTo(X(1.0), Y(-0.46), X(-1.0), Y(-0.46), X(-1.8), Y(-0.82));
    }, -2.0, -0.5);
    ctx.strokeStyle = '#f0c65a';
    ctx.lineWidth = r * 0.075;
    ctx.beginPath();
    ctx.moveTo(X(-1.68), Y(-0.86));
    ctx.bezierCurveTo(X(-0.9), Y(-0.56), X(0.9), Y(-0.56), X(1.68), Y(-0.86));
    ctx.stroke();
    circle(ctx, X(0.05), Y(-1.36), r * 0.24, '#fbf7ee');
    rect(ctx, X(-0.07), Y(-1.22), r * 0.24, r * 0.17, '#fbf7ee', r * 0.03);
    for (const e of [-1, 1]) {
      circle(ctx, X(0.05 + e * 0.09), Y(-1.36), r * 0.06, color);
      line(ctx, X(0.05 - 0.34), Y(-1.0 - e * 0.09), X(0.05 + 0.34), Y(-1.0 + e * 0.09), '#fbf7ee', r * 0.07);
    }
  } else if (kind === 'police') {
    put(color, () => {
      ctx.moveTo(X(-1.36), Y(-1.24));
      ctx.quadraticCurveTo(X(0), Y(-2.06), X(1.36), Y(-1.24));
      ctx.lineTo(X(1.06), Y(-0.8));
      ctx.lineTo(X(-1.06), Y(-0.8));
    }, -1.9, -0.8);
    put(shade(color, -0.3), () => ctx.roundRect(X(-1.08), Y(-0.94), r * 2.16, r * 0.34, r * 0.06));
    put('#23232e', () => {
      if (side) {
        ctx.moveTo(X(0.1), Y(-0.64));
        ctx.bezierCurveTo(X(0.9), Y(-0.72), X(1.4), Y(-0.6), X(1.6), Y(-0.32));
        ctx.bezierCurveTo(X(1.2), Y(-0.4), X(0.7), Y(-0.42), X(0.1), Y(-0.44));
      } else {
        ctx.moveTo(X(-0.96), Y(-0.62));
        ctx.bezierCurveTo(X(-0.84), Y(-0.22), X(0.84), Y(-0.22), X(0.96), Y(-0.62));
      }
    });
    star(ctx, X(side ? 0.5 : 0), Y(-1.22), r * 0.24, '#ffd23f');
  } else if (kind === 'helmet') {
    put(color, () => dome(1.6, 1.2, -0.5));
    put(shade(color, 0.08), () => ctx.roundRect(X(-0.2), Y(-1.66), r * 0.4, r * 1.06, r * 0.16));
    put(shade(color, -0.1), () => ctx.roundRect(X(-1.36), Y(-0.68), r * (side ? 3.0 : 2.72), r * 0.2, r * 0.1));
  } else if (kind === 'santa') {
    put(color, () => {
      ctx.moveTo(X(-1.1), Y(-0.6));
      ctx.bezierCurveTo(X(-1.1), Y(-1.7), X(0.2), Y(-2.1), X(1.5), Y(-1.1));
      ctx.bezierCurveTo(X(1.1), Y(-1.2), X(1.1), Y(-0.9), X(1.1), Y(-0.6));
    });
    circle(ctx, X(1.52), Y(-1.0), r * 0.24, '#fbf7ef', '#b9b2a4', ow);
    put('#fbf7ef', () => ctx.roundRect(X(-1.2), Y(-0.84), r * 2.4, r * 0.4, r * 0.2));
  } else if (kind === 'cowboy') {
    put(color, () => {
      ctx.moveTo(X(-0.92), Y(-0.62));
      ctx.bezierCurveTo(X(-0.86), Y(-1.7), X(-0.5), Y(-1.86), X(0), Y(-1.6));
      ctx.bezierCurveTo(X(0.5), Y(-1.86), X(0.86), Y(-1.7), X(0.92), Y(-0.62));
    });
    put(shade(color, -0.3), () => ctx.roundRect(X(-0.95), Y(-0.92), r * 1.9, r * 0.22, r * 0.05));
    put(shade(color, -0.05), () => {
      ctx.moveTo(X(-1.95), Y(-0.92));
      ctx.bezierCurveTo(X(-1.2), Y(-0.36), X(1.2), Y(-0.36), X(1.95), Y(-0.92));
      ctx.bezierCurveTo(X(1.3), Y(-0.72), X(-1.3), Y(-0.72), X(-1.95), Y(-0.92));
    });
  } else if (kind === 'wizard') {
    put(color, () => {
      ctx.moveTo(X(-0.98), Y(-0.62));
      ctx.quadraticCurveTo(X(-0.3), Y(-1.6), X(0.5), Y(-2.7));
      ctx.quadraticCurveTo(X(0.7), Y(-1.6), X(0.98), Y(-0.62));
    }, -2.7, -0.5);
    star(ctx, X(-0.1), Y(-1.2), r * 0.16, '#ffd766');
    star(ctx, X(0.42), Y(-1.7), r * 0.11, '#ffd766');
    put(shade(color, -0.08), () => ctx.ellipse(X(0), Y(-0.6), r * 1.75, r * 0.26, 0, 0, TAU));
  } else if (kind === 'top') {
    put(color, () => {
      ctx.moveTo(X(-0.76), Y(-0.6));
      ctx.lineTo(X(-0.84), Y(-2.1));
      ctx.quadraticCurveTo(X(0), Y(-2.3), X(0.84), Y(-2.1));
      ctx.lineTo(X(0.76), Y(-0.6));
    }, -2.2, -0.5);
    put('#c0392b', () => {
      ctx.moveTo(X(-0.77), Y(-0.78));
      ctx.lineTo(X(-0.785), Y(-1.08));
      ctx.quadraticCurveTo(X(0), Y(-0.94), X(0.785), Y(-1.08));
      ctx.lineTo(X(0.77), Y(-0.78));
      ctx.quadraticCurveTo(X(0), Y(-0.64), X(-0.77), Y(-0.78));
    });
    put(shade(color, 0.04), () => ctx.ellipse(X(0), Y(-0.62), r * 1.36, r * 0.2, 0, 0, TAU));
  } else if (kind === 'crown') {
    put('#ffc83d', () => {
      ctx.moveTo(X(-0.86), Y(-0.72));
      for (const [px, py] of [[-1.0, -1.62], [-0.48, -1.18], [0, -1.8], [0.48, -1.18], [1.0, -1.62], [0.86, -0.72]]) ctx.lineTo(X(px), Y(py));
      ctx.quadraticCurveTo(X(0), Y(-0.56), X(-0.86), Y(-0.72));
    }, -1.8, -0.6);
    for (const [px, py, c] of [[-0.45, -0.9, '#e5362b'], [0, -0.86, '#3f8cff'], [0.45, -0.9, '#2fae6b']] as [number, number, string][]) circle(ctx, X(px), Y(py), r * 0.1, c, '#9a6b10', ow * 0.7);
  } else if (kind === 'party') {
    put(color, () => {
      ctx.moveTo(X(-0.6), Y(-0.86));
      ctx.lineTo(X(0.1), Y(-2.3));
      ctx.lineTo(X(0.7), Y(-0.82));
      ctx.quadraticCurveTo(X(0.05), Y(-0.66), X(-0.6), Y(-0.86));
    }, -2.3, -0.7);
    circle(ctx, X(0.1), Y(-2.3), r * 0.18, '#fff6d8', '#c7b98a', ow);
  } else if (kind === 'headset') {
    ctx.beginPath();
    ctx.arc(X(0), Y(-0.06), r * 1.3, Math.PI * 1.06, Math.PI * 1.94);
    ctx.strokeStyle = '#1c1b22';
    ctx.lineWidth = r * 0.2;
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.strokeStyle = '#3a3945';
    ctx.lineWidth = r * 0.12;
    ctx.stroke();
    for (const e of side ? [-0.55] : [-1, 1]) {
      rect(ctx, X(e * 1.12) - r * 0.2, Y(-0.24), r * 0.4, r * 0.66, '#2b2a34', r * 0.16, '#121118', ow);
      rect(ctx, X(e * 1.12) - r * 0.1, Y(-0.14), r * 0.2, r * 0.46, typeof color === 'string' && color !== '#e63946' ? color : '#ff7a2b', r * 0.08);
    }
  }
}

interface Rig {
  near: P;
  far: P;
  feet: [P, P];
  lean: number;
  bob: number;
  tilt: number;
  hip: number;
  hold?: P;
  rise?: number;
}

function posePoints(name: string, t: number, S: number, side: boolean, g: { ys: number; yh: number; sw: number; hw: number; a: number; b: number; head: number; r: number }, o: Opts): Rig {
  const { ys, yh, sw, hw } = g;
  const restN: P = [sw + S * 0.025, yh + S * 0.03];
  const restF: P = [-(sw + S * 0.025), yh + S * 0.03];
  const sway = Math.sin(t * 1.7) * S * 0.004;
  const feetStand: [P, P] = side ? [[S * 0.035, 0], [-S * 0.03, 0]] : [[hw * 0.75, 0], [-hw * 0.75, 0]];
  const base: Rig = { near: [restN[0] + sway, restN[1]], far: [restF[0] - sway, restF[1]], feet: feetStand, lean: 0, bob: Math.sin(t * 2.1) * S * 0.003, tilt: 0, hip: 0 };
  const speed = num(o.speed, 1);
  switch (name) {
    case 'walk':
    case 'run': {
      const run = name === 'run';
      const ph = t * TAU * (run ? 1.5 : 0.95) * speed;
      const stride = S * (run ? 0.17 : 0.11);
      const lift = S * (run ? 0.11 : 0.05);
      const footAt = (q: number): P => {
        const fwd = Math.cos(q);
        const kick = run ? Math.max(0, -Math.sin(q) - 0.2) * Math.max(0, fwd + 0.4) * S * 0.12 : 0;
        return [stride * Math.sin(q), -Math.max(0, fwd) * lift * (0.6 + 0.4 * Math.max(0, fwd)) - kick];
      };
      const f1: P = footAt(ph);
      const f2: P = footAt(ph + Math.PI);
      const swing = run ? S * 0.11 : side ? S * 0.05 : S * 0.08;
      return {
        near: !side ? (run ? [sw * 0.75, ys + S * 0.2 - swing * 0.5 * Math.sin(ph)] : [sw + S * 0.012, yh + S * 0.035 - swing * 0.2 * Math.sin(ph)]) : run ? [S * 0.06 - swing * Math.sin(ph), ys + S * 0.13] : [S * 0.025 - swing * Math.sin(ph), yh + S * 0.02],
        far: !side ? (run ? [-sw * 0.75, ys + S * 0.2 + swing * 0.5 * Math.sin(ph)] : [-(sw + S * 0.012), yh + S * 0.035 + swing * 0.2 * Math.sin(ph)]) : run ? [-S * 0.005 + swing * 0.45 * Math.sin(ph), ys + S * 0.11] : [S * 0.01 + swing * Math.sin(ph), yh + S * 0.02],
        feet: side ? [f1, f2] : [[hw * 0.6, f1[1]], [-hw * 0.6, f2[1]]],
        lean: run ? 0.16 : 0.04,
        bob: -Math.abs(Math.sin(ph)) * S * (run ? 0.03 : 0.012),
        tilt: 0,
        hip: 0,
      };
    }
    case 'wave': {
      const w = Math.sin(t * 9) * S * 0.045;
      return { ...base, near: [sw + S * 0.13 + w, ys - S * 0.19], tilt: 0.05 };
    }
    case 'point': {
      const tg = Array.isArray(o.point) ? (o.point as P) : null;
      return { ...base, near: tg ? [0, 0] : [sw + g.a + g.b * 0.9, ys - S * 0.04], tilt: 0.02 };
    }
    case 'present': {
      const bounce = Math.sin(t * 2.4) * S * 0.008;
      return { ...base, near: [sw + S * 0.2, ys + S * 0.08 + bounce], far: [-(sw * 0.2), yh - S * 0.02] };
    }
    case 'hold': {
      const c: P = [side ? S * 0.11 : 0, ys + S * 0.17];
      const hwid = num(o.holdSize, S * 0.3) * 0.5;
      return { ...base, hold: c, near: side ? [c[0] + hwid * 0.85, c[1]] : [c[0] + hwid, c[1]], far: side ? [c[0] - hwid * 0.6, c[1]] : [c[0] - hwid, c[1]] };
    }
    case 'cheer': {
      const j = Math.abs(Math.sin(t * 5));
      if (side) return { ...base, near: [S * 0.2, ys - S * 0.25 - j * S * 0.02], far: [S * 0.15, ys - S * 0.245 - j * S * 0.02], bob: -j * S * 0.03 };
      return { ...base, near: [sw + S * 0.08, ys - S * 0.27 - j * S * 0.02], far: [-(sw + S * 0.08), ys - S * 0.27 - j * S * 0.02], bob: -j * S * 0.03 };
    }
    case 'think':
      return { ...base, near: [side ? S * 0.12 : S * 0.045, ys - S * 0.028], far: [side ? S * 0.04 : -S * 0.02, ys + S * 0.15], tilt: -0.08 };
    case 'shrug': {
      const k = 0.5 + 0.5 * Math.sin(t * 3);
      if (side) return { ...base, near: [S * 0.16, yh - S * 0.05 - k * S * 0.03], tilt: 0.08 * k, rise: k * S * 0.012 };
      return { ...base, near: [sw + S * 0.13, ys + S * 0.05 - k * S * 0.03], far: [-(sw + S * 0.13), ys + S * 0.05 - k * S * 0.03], tilt: 0.1 * k, rise: k * S * 0.012 };
    }
    case 'hips':
      if (side) return { ...base, near: [hw * 0.55, yh - S * 0.03] };
      return { ...base, near: [hw + S * 0.035, yh - S * 0.035], far: [-(hw + S * 0.035), yh - S * 0.035] };
    case 'type': {
      const tap = Math.sin(t * 22) * S * 0.006;
      return { ...base, near: [S * 0.16, yh - S * 0.035 + tap], far: [S * 0.07, yh - S * 0.035 - tap], lean: 0.06 };
    }
    case 'clap': {
      const k = Math.abs(Math.sin(t * 7));
      if (side) return { ...base, near: [S * 0.2 + k * S * 0.035, ys + S * 0.09], far: [S * 0.2 - k * S * 0.035, ys + S * 0.095] };
      return { ...base, near: [S * 0.02 + k * S * 0.07, ys + S * 0.11], far: [-S * 0.02 - k * S * 0.07, ys + S * 0.11] };
    }
    case 'phone':
      if (side) return { ...base, near: [S * 0.15, g.head + g.r * 0.75], tilt: 0.14, hold: [S * 0.155, g.head + g.r * 0.45] };
      return { ...base, near: [S * 0.07, ys + S * 0.07], tilt: 0.12, hold: [S * 0.07, ys + S * 0.03] };
    case 'jump': {
      const j = Math.abs(Math.sin(t * Math.PI * 1.1 * speed));
      const air = j * S * 0.22;
      return { ...base, near: [sw + S * 0.1, ys - S * 0.25 * j], far: [-(sw + S * 0.1), ys - S * 0.25 * j], feet: [[hw * 0.7, -j * S * 0.07], [-hw * 0.7, -j * S * 0.07]], bob: -air, lean: 0 };
    }
    case 'dance': {
      const s = Math.sin(t * TAU * 1.1);
      return { ...base, near: [sw + S * 0.1, ys - S * 0.2 * Math.max(0, s) + S * 0.1 * Math.max(0, -s)], far: [-(sw + S * 0.1), ys - S * 0.2 * Math.max(0, -s) + S * 0.1 * Math.max(0, s)], lean: 0.1 * s, bob: -Math.abs(s) * S * 0.02, tilt: 0.08 * s };
    }
    case 'sit':
      return { ...base, near: [S * 0.14, yh + S * 0.0], far: [S * 0.08, yh + S * 0.0], feet: side ? [[S * 0.24, 0], [S * 0.2, 0]] : [[hw * 0.8, 0], [-hw * 0.8, 0]], hip: S * 0.2 };
    case 'crouch':
      return { ...base, near: [sw + S * 0.06, yh + S * 0.02], far: [-(sw + S * 0.04), yh + S * 0.02], feet: side ? [[S * 0.09, 0], [-S * 0.07, 0]] : [[hw * 1.3, 0], [-hw * 1.3, 0]], hip: S * 0.17, lean: side ? 0.25 : 0 };
    case 'kneel':
      if (!side) return { ...base, near: [sw * 0.75, yh + S * 0.02], far: [-sw * 0.75, yh + S * 0.03], feet: [[hw * 0.8, 0], [-hw * 0.6, 0]], hip: S * 0.1 };
      return { ...base, near: [sw * 0.6, yh + S * 0.02], far: [-sw * 0.3, yh + S * 0.03], feet: side ? [[S * 0.16, 0], [-S * 0.2, 0]] : [[hw * 0.9, 0], [-hw * 0.9, -S * 0.02]], hip: S * 0.15, lean: 0.05 };
    case 'brace':
      if (!side) return { ...base, near: [g.r * 0.55, g.head - g.r * 0.95], far: [-g.r * 0.55, g.head - g.r * 0.95], feet: [[hw * 0.8, 0], [-hw * 0.8, 0]], hip: S * 0.2, tilt: 0.08 };
      return { ...base, near: [S * 0.06, g.head - g.r * 0.4], far: [-S * 0.02, g.head - g.r * 0.5], feet: side ? [[S * 0.2, 0], [S * 0.16, 0]] : [[hw * 0.8, 0], [-hw * 0.8, 0]], hip: S * 0.2, lean: side ? 0.75 : 0.2, tilt: side ? 0.3 : 0.1 };
    case 'scared': {
      const sh = Math.sin(t * 30) * S * 0.003;
      if (side) return { ...base, near: [S * 0.19 + sh, ys - S * 0.07], far: [S * 0.15 - sh, ys - S * 0.04], feet: [[S * 0.05, 0], [-S * 0.06, 0]], hip: S * 0.04, lean: -0.1, tilt: -0.08 };
      if (!side) return { ...base, near: [g.r * 1.02 + sh, g.head + g.r * 0.3], far: [-(g.r * 1.02) - sh, g.head + g.r * 0.3], feet: [[hw * 1.0, 0], [-hw * 1.0, 0]], hip: S * 0.04 };
      return { ...base, near: [sw * 0.35 + sh, ys - S * 0.1], far: [-sw * 0.25 - sh, ys - S * 0.09], feet: side ? [[S * 0.05, 0], [-S * 0.06, 0]] : [[hw * 1.0, 0], [-hw * 1.0, 0]], hip: S * 0.04, lean: -0.08, tilt: -0.06 };
    }
    case 'fall': {
      const f = Math.sin(t * 9);
      return { ...base, near: [sw + S * 0.14, ys - S * 0.18 + f * S * 0.05], far: [-(sw + S * 0.12), ys - S * 0.2 - f * S * 0.05], feet: side ? [[S * 0.12, -S * 0.1 - f * S * 0.03], [-S * 0.1, -S * 0.04 + f * S * 0.03]] : [[hw * 1.4, -S * 0.08], [-hw * 1.4, -S * 0.03]], bob: 0, tilt: 0.1 * f };
    }
    case 'swim': {
      const ph = t * TAU * 0.8 * speed;
      if (side) return { ...base, near: [S * 0.07 + Math.cos(ph) * S * 0.24, ys - S * 0.02 - Math.sin(ph) * S * 0.18], far: [S * 0.07 - Math.cos(ph) * S * 0.24, ys - S * 0.02 + Math.sin(ph) * S * 0.18], feet: [[S * 0.04, -Math.max(0, Math.sin(ph * 2)) * S * 0.05], [-S * 0.04, -Math.max(0, -Math.sin(ph * 2)) * S * 0.05]], bob: 0 };
      if (!side) return { ...base, near: [sw + S * 0.1 + Math.cos(ph) * S * 0.1, ys + S * 0.06 + Math.sin(ph) * S * 0.05], far: [-(sw + S * 0.1 + Math.cos(ph) * S * 0.1), ys + S * 0.06 + Math.sin(ph) * S * 0.05], feet: [[hw * 0.9, -Math.max(0, Math.sin(ph * 2)) * S * 0.04], [-hw * 0.9, -Math.max(0, -Math.sin(ph * 2)) * S * 0.04]], bob: 0 };
      return { ...base, near: [sw * 0.5 + Math.cos(ph) * S * 0.2, ys - S * 0.15 + Math.sin(ph) * S * 0.18], far: [-sw * 0.5 - Math.cos(ph) * S * 0.2, ys - S * 0.15 - Math.sin(ph) * S * 0.18], feet: [[S * 0.04, -Math.max(0, Math.sin(ph * 2)) * S * 0.05], [-S * 0.04, -Math.max(0, -Math.sin(ph * 2)) * S * 0.05]], bob: 0 };
    }
    case 'reach':
      return { ...base, near: [sw + g.a + g.b * 0.85, ys + S * 0.05], far: [-(sw * 0.4), yh + S * 0.01], lean: 0.12, tilt: 0.06 };
    case 'grab': {
      const jit = Math.sin(t * 34) * S * 0.004;
      return { ...base, near: [sw + S * 0.12 + jit, yh - S * 0.02], far: [-(sw + S * 0.12) - jit, yh - S * 0.02], lean: -0.05, hip: S * 0.02 };
    }
    case 'cross':
      if (side) return { ...base, near: [sw * 0.8, ys + S * 0.13] };
      return { ...base, near: [-sw * 0.35, ys + S * 0.12], far: [sw * 0.35, ys + S * 0.14] };
    case 'facepalm':
      if (side) return { ...base, near: [g.r * 0.9, g.head - g.r * 0.1], tilt: 0.16, lean: 0.06 };
      return { ...base, near: [S * 0.012, g.head - g.r * 0.42], far: [-(sw * 0.3), yh], tilt: 0.12, lean: 0.06 };
    case 'salute':
      if (side) return { ...base, near: [g.r * 0.8, g.head - g.r * 0.45] };
      return { ...base, near: [S * 0.08, g.head - g.r * 0.25], far: restF };
    case 'bow':
      return { ...base, near: [sw * 0.4, yh + S * 0.04], far: [-sw * 0.4, yh + S * 0.04], lean: 0.6, tilt: 0.2 };
    default:
      return base;
  }
}

const POSES = ['stand', 'walk', 'run', 'wave', 'point', 'present', 'hold', 'cheer', 'think', 'shrug', 'hips', 'type', 'clap', 'phone', 'jump', 'dance', 'sit', 'crouch', 'kneel', 'brace', 'scared', 'fall', 'swim', 'reach', 'grab', 'cross', 'facepalm', 'salute', 'bow'];
const POSE_ALIAS: Record<string, string> = {
  idle: 'stand', standing: 'stand', still: 'stand', walking: 'walk', running: 'run', sprint: 'run', sprinting: 'run', flee: 'run', waving: 'wave', hello: 'wave',
  pointing: 'point', talk: 'present', talking: 'present', explain: 'present', explaining: 'present', presenting: 'present', speak: 'present', speaking: 'present',
  holding: 'hold', carry: 'hold', carrying: 'hold', celebrate: 'cheer', celebrating: 'cheer', victory: 'cheer', thinking: 'think', wonder: 'think',
  panic: 'scared', fear: 'scared', afraid: 'scared', terrified: 'scared', cower: 'scared', falling: 'fall', swimming: 'swim', jumping: 'jump', dancing: 'dance',
  typing: 'type', computer: 'type', kneeling: 'kneel', crouching: 'crouch', squat: 'crouch', duck: 'crouch', bracing: 'brace', calling: 'phone', texting: 'phone',
  shrugging: 'shrug', clapping: 'clap', applaud: 'clap', handsonhips: 'hips', confident: 'hips', sitting: 'sit', seated: 'sit', reaching: 'reach', grabbing: 'grab',
  grip: 'grab', gripping: 'grab', armscrossed: 'cross', crossed: 'cross', bowing: 'bow',
};
function resolvePose(raw: unknown): string {
  const s = String(raw ?? 'stand').toLowerCase().trim().replace(/[\s_-]+/g, '');
  if (POSES.includes(s)) return s;
  if (POSE_ALIAS[s]) return POSE_ALIAS[s];
  kitNote(`Pose "${raw}" does not exist, so the character stood still instead. Poses: ${POSES.join(', ')}.`);
  return 'stand';
}

function blendRig(a: Rig, b: Rig, k: number): Rig {
  const lp = (p: P, q: P): P => [lerp(p[0], q[0], k), lerp(p[1], q[1], k)];
  return {
    near: lp(a.near, b.near),
    far: lp(a.far, b.far),
    feet: [lp(a.feet[0], b.feet[0]), lp(a.feet[1], b.feet[1])],
    lean: lerp(a.lean, b.lean, k),
    bob: lerp(a.bob, b.bob, k),
    tilt: lerp(a.tilt, b.tilt, k),
    hip: lerp(a.hip, b.hip, k),
    rise: lerp(a.rise ?? 0, b.rise ?? 0, k),
    hold: b.hold ?? (k < 0.5 ? a.hold : undefined),
  };
}

function scheduleAt(t: number, v: unknown): { cur: unknown; prev: unknown; since: number } {
  if (!Array.isArray(v) || !v.length || !Array.isArray(v[0])) return { cur: v, prev: undefined, since: -1 };
  const list = (v as unknown[]).filter((e) => Array.isArray(e) && e.length >= 2) as [number, unknown][];
  let i = 0;
  for (let j = 0; j < list.length; j++) if (t >= num(list[j][0], 0)) i = j;
  return { cur: list[i][1], prev: i > 0 ? list[i - 1][1] : undefined, since: i > 0 || t >= num(list[0][0], 0) ? num(list[i][0], 0) : -1 };
}

const HAIR_CUTS = ['short', 'side', 'spiky', 'curly', 'long', 'bun', 'ponytail', 'bob', 'bald', 'buzz', 'afro', 'mohawk', 'none'];
const colorSeen = new Map<string, boolean>();
function isColor(v: unknown): boolean {
  if (typeof v !== 'string') return false;
  let ok = colorSeen.get(v);
  if (ok === undefined) {
    ok = typeof CSS !== 'undefined' && CSS.supports('color', v);
    colorSeen.set(v, ok);
  }
  return ok;
}
const COSTUMES: Record<string, Opts> = {
  knight: { outfit: 'armor', hat: 'knight', cape: '#c9443a' },
  armor: { outfit: 'armor', hat: 'knight' },
  king: { outfit: 'coat', coat: '#8f2f4a', top: '#f4e3b8', pants: '#4a2f55', shoes: '#5a3a2a', hat: 'crown', hatColor: '#f2bd3c', cape: '#b5344e', fur: true, beard: 'full' },
  queen: { outfit: 'dress', top: '#7a4fb8', hat: 'crown', hatColor: '#f2bd3c', cape: '#5a3590', fur: true, hairStyle: 'bun' },
  prince: { outfit: 'coat', coat: '#3f6fc0', top: '#fff3d6', pants: '#f0ead8', shoes: '#4a3428', hat: 'crown', hatColor: '#f2bd3c', cape: '#2f4f9a' },
  princess: { outfit: 'dress', top: '#f28fb8', hat: 'crown', hatColor: '#f2bd3c', hairStyle: 'long' },
  superhero: { outfit: 'hero', top: '#2f6fe0', pants: '#2f6fe0', shoes: '#d8372f', gloves: '#d8372f', cape: '#d8372f', body: 'strong' },
  wizard: { outfit: 'coat', coat: '#4a50b8', top: '#8a90e8', pants: '#33367a', hat: 'wizard', hatColor: '#4a50b8', beard: 'full', beardColor: '#eef0f6', hair: '#e6e8f0', cape: '#353a92' },
  witch: { outfit: 'dress', top: '#5a3f80', hat: 'wizard', hatColor: '#46306a', hairStyle: 'long', cape: '#3a2858' },
  pirate: { outfit: 'coat', coat: '#8a2f35', top: '#f6ead2', pants: '#33303e', shoes: '#2a2430', hat: 'pirate', hatColor: '#33303e', beard: 'short' },
  police: { outfit: 'shirt', top: '#4a6fb8', pants: '#2b3555', hat: 'police', hatColor: '#2b3555', badge: true },
  firefighter: { outfit: 'coat', coat: '#3f4460', top: '#5a6080', pants: '#3f4460', hat: 'helmet', hatColor: '#e0463e', bands: '#ffe14a' },
  builder: { outfit: 'tee', top: '#ff8a2e', pants: '#3f5a8a', shoes: '#8a5a34', hat: 'helmet', hatColor: '#ffc93c', bands: '#fff3a8' },
  doctor: { outfit: 'lab', top: '#6fb7c9' },
  nurse: { outfit: 'tee', top: '#6fc0c9', pants: '#6fc0c9', shoes: '#f4f6f8' },
  chef: { outfit: 'apron', top: '#fbf7ef', apron: '#ffffff', hat: 'chef' },
  santa: { outfit: 'coat', coat: '#d8372f', top: '#fbf7ef', pants: '#d8372f', hat: 'santa', hatColor: '#d8372f', beard: 'full', beardColor: '#fbfbff', hair: '#fbfbff', body: 'round', fur: true },
  farmer: { outfit: 'shirt', top: '#c9524a', pants: '#4a6a9a', shoes: '#7a5234', hat: 'cowboy', hatColor: '#d9a95a' },
  cowboy: { outfit: 'shirt', top: '#b5563a', pants: '#4a5f8a', shoes: '#7a4a2c', hat: 'cowboy', hatColor: '#9a6a3a', scarf: '#d8372f' },
};
function dressUp(o: Opts): void {
  const name = String(o.outfit ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  const alike: Record<string, string> = { hero: 'superhero', super: 'superhero', fireman: 'firefighter', policeman: 'police', policeofficer: 'police', officer: 'police', cop: 'police', worker: 'builder', construction: 'builder', magician: 'wizard', royal: 'king', medic: 'doctor', cook: 'chef', baker: 'chef' };
  const set = COSTUMES[name] ?? COSTUMES[alike[name] ?? ''];
  if (!set) return;
  for (const [k, v] of Object.entries(set)) if (o[k] === undefined || k === 'outfit') o[k] = v;
  if (o.hat === false || o.hat === 'none') delete o.hat;
}
function character(ctx: C, xIn: unknown, y: number, size: number, oIn: Opts = {}): Record<string, unknown> {
  if (typeof xIn === 'string') return character(ctx, y, size, num(oIn, 400), (arguments[5] as Opts) ?? {});
  const spreadIn = (v: unknown): Opts => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Opts) : {});
  const o: Opts = { ...spreadIn(oIn.looks), ...spreadIn(oIn.look), ...spreadIn(oIn.colors), ...oIn };
  const cutOf = (v: unknown) => String(v ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  if (HAIR_CUTS.includes(cutOf(o.hair))) {
    if (o.hairStyle === undefined) o.hairStyle = cutOf(o.hair);
    delete o.hair;
  }
  dressUp(o);
  if (o.hairStyle !== undefined && !HAIR_CUTS.includes(cutOf(o.hairStyle))) {
    const near2 = HAIR_CUTS.find((h) => cutOf(o.hairStyle).includes(h));
    if (o.hair === undefined && isColor(o.hairStyle)) o.hair = o.hairStyle;
    o.hairStyle = near2 ?? 'short';
  }
  for (const k of ['hair', 'skin', 'top', 'jacket', 'coat', 'pants', 'shoes', 'iris', 'scarf', 'hatColor', 'gloves', 'apron', 'beardColor']) {
    const v = o[k];
    if (typeof v !== 'string' || (k === 'pants' && v === 'shorts') || isColor(v)) continue;
    delete o[k];
  }
  for (const k of ['top', 'jacket', 'pants'] as const) if (o[k] !== undefined && typeof o[k] !== 'string') delete o[k];
  const S = Math.max(8, num(size, 400));
  const t = num(o.t, 0);
  const mv = Array.isArray(xIn) ? (xIn as unknown[]) : Array.isArray(o.move) ? (o.move as unknown[]) : null;
  let x = typeof xIn === 'number' && Number.isFinite(xIn) ? xIn : 0;
  let speedN = 0;
  let mdir = 0;
  if (mv) {
    x = num(key(t, mv), x);
    const dx = num(key(t + 0.05, mv), x) - num(key(t - 0.05, mv), x);
    speedN = Math.abs(dx / 0.1) / S;
    mdir = Math.sign(dx);
  }
  x = nudged(ctx, 'person', x, S);
  const pSched = scheduleAt(t, o.pose);
  let pose = resolvePose(pSched.cur ?? 'stand');
  if (mv && speedN > 0.06 && (o.pose === undefined || pose === 'stand')) pose = speedN > 0.9 ? 'run' : 'walk';
  const mSched = scheduleAt(t, o.mood ?? o.face);
  const moodNow = mSched.cur;
  const react = mSched.since >= 0 ? 1 - easeOut(seg(t, mSched.since, mSched.since + 0.28)) : 0;
  const facing = o.facing !== undefined ? num(o.facing, 0) : mv && mdir ? mdir : 0;
  const side = facing !== 0;
  const dir = facing < 0 ? -1 : 1;
  const kid = o.age === 'kid';
  const body = String(o.body ?? 'average');
  const bw = body === 'slim' ? 0.88 : body === 'round' ? 1.18 : body === 'strong' ? 1.12 : 1;
  const r = S * (kid ? 0.155 : 0.13) * num(o.head, 1);
  const out: string | null = o.outline === false ? null : typeof o.outline === 'string' ? o.outline : TINT;
  const ow = Math.max(0.8, S * 0.0052);
  const skin = o.skin ?? '#f2c6a0';
  const style = String(o.outfit ?? o.topStyle ?? 'tee').replace('astronaut', 'astro').replace('spacesuit', 'astro').replace('sweater', 'hoodie');
  const top = o.top ?? o.shirt ?? (style === 'astro' ? '#f1f2f7' : style === 'coat' ? '#f4ead6' : '#ff6a14');
  const jacket = o.jacket ?? o.coat ?? (style === 'suit' ? '#2b3040' : style === 'lab' ? '#f4f6f8' : style === 'coat' ? '#b5563a' : '#2b2f3a');
  const armor = style === 'armor';
  const metal = isColor(o.metal) ? String(o.metal) : '#b3bed3';
  const pants = armor ? shade(metal, -0.08) : typeof o.pants === 'string' && o.pants !== 'shorts' ? o.pants : style === 'suit' ? jacket : style === 'astro' ? shade(top, -0.04) : '#2f3b52';
  const shoes = armor ? shade(metal, -0.24) : o.shoes ?? '#1d1d24';
  const hair = o.hair ?? '#3b2a20';
  const hairStyle = String(o.hairStyle ?? 'short');
  const yh0 = -S * (kid ? 0.37 : 0.43);
  const headCy0 = -S + r * 1.02;
  const ys0 = headCy0 + r + S * 0.045;
  const sw = S * 0.125 * bw * (kid ? 0.85 : 1) * (side ? 0.86 : 1);
  const hw = S * (body === 'round' ? 0.122 : 0.098) * (kid ? 0.85 : 1) * (side ? 0.86 : 1);
  const a = S * (kid ? 0.13 : 0.152);
  const b = S * (kid ? 0.125 : 0.142);
  const aw = S * 0.064 * (body === 'strong' ? 1.15 : body === 'slim' ? 0.9 : 1);
  const lw = S * 0.08 * (body === 'round' ? 1.12 : body === 'slim' ? 0.9 : 1);
  const hr = S * 0.038;
  const geo = { ys: ys0, yh: yh0, sw, hw, a, b, head: headCy0, r };
  let ps = posePoints(pose, t, S, side, geo, o);
  if (pSched.prev !== undefined && pSched.since >= 0) {
    const kb = easeBack(seg(t, pSched.since, pSched.since + 0.42));
    if (t < pSched.since + 0.42) ps = blendRig(posePoints(resolvePose(pSched.prev), t, S, side, geo, o), ps, kb);
  }
  if (o.seated && pose !== 'sit' && pose !== 'brace') {
    ps.hip = S * 0.2;
    ps.feet = side ? [[S * 0.24, 0], [S * 0.2, 0]] : [[hw * 0.8, 0], [-hw * 0.8, 0]];
    ps.bob = 0;
  }
  const sit = pose === 'sit' || pose === 'brace' || !!o.seated;
  if (!sit && ['stand', 'present', 'think', 'shrug', 'hips', 'wave', 'point', 'cross', 'facepalm', 'phone', 'hold'].includes(pose)) ps.hip += (0.5 + 0.5 * Math.sin(t * 1.15 + num(o.seed, 0) * 1.3 + x * 0.007)) * S * 0.008;
  const drop = ps.hip;
  const yh = yh0 + drop;
  const lean = side ? ps.lean : 0;
  const up = (p: P): P => {
    const dx = p[0];
    const dy = p[1] + drop - yh;
    return [dx * Math.cos(lean) - dy * Math.sin(lean), yh + dx * Math.sin(lean) + dy * Math.cos(lean)];
  };
  const ys = ys0 - (ps.rise ?? 0);
  const headC = up([0, headCy0 - (ps.rise ?? 0) * 0.3]);
  const shN = up([side ? sw * 0.55 : sw - aw * 0.25, ys + aw * 0.35]);
  const shF = up([side ? -sw * 0.45 : -(sw - aw * 0.25), ys + aw * 0.35]);
  const hipN: P = [side ? hw * 0.25 : hw * 0.52, yh];
  const hipF: P = [side ? -hw * 0.3 : -hw * 0.52, yh];
  const bob = ps.bob;
  const sc = 1;
  const W2 = (p: P): P => [x + dir * sc * p[0], y + sc * (p[1] + bob)];
  let nearT = ps.near;
  if (pose === 'point' && Array.isArray(o.point)) {
    const tg = o.point as P;
    const lx = (num(tg[0], x) - x) * dir;
    const lyy = num(tg[1], y) - y - bob;
    const dx = lx - shN[0];
    const dy = lyy - shN[1];
    const d = Math.hypot(dx, dy) || 1;
    const reach = (a + b) * 0.97;
    nearT = [shN[0] + (dx / d) * reach, shN[1] + (dy / d) * reach];
  } else nearT = up(ps.near);
  let farT = up(ps.far);
  const seatedNow = pose === 'sit' || !!o.seated;
  if (side && ['stand', 'wave', 'point', 'present', 'think', 'phone', 'type', 'hold', 'salute', 'facepalm', 'cross', 'reach', 'grab', 'scared', 'kneel', 'crouch', 'sit', 'bow', 'shrug', 'hips', 'run', 'dance', 'swim', 'jump', 'fall'].includes(pose)) farT = up(seatedNow ? [S * 0.13, yh - S * 0.03] : [S * 0.01, yh + S * 0.01]);
  const seedA = num(o.seed, 0) * 1.7 + x * 0.013;
  const anchored = ['hold', 'type', 'phone', 'clap', 'brace', 'grab', 'facepalm', 'cross', 'salute', 'hips', 'swim', 'sit'].includes(pose) || (pose === 'point' && Array.isArray(o.point));
  if (!anchored) {
    const drift = (k: number): P => [Math.sin(t * 1.3 + seedA + k) * S * 0.007, Math.sin(t * 1.7 + seedA * 2 + k) * S * 0.007];
    const dn = drift(0);
    const df = drift(2.1);
    nearT = [nearT[0] + dn[0], nearT[1] + dn[1]];
    farT = [farT[0] + df[0], farT[1] + df[1]];
    const talking = o.talk === true || (typeof o.talk === 'number' && o.talk > 0.05);
    if (talking && ['stand', 'present', 'think', 'shrug', 'wave', 'point'].includes(pose)) {
      const beat = 0.5 + 0.5 * Math.sin(t * 3.1 + seedA);
      const sway = Math.sin(t * 1.9 + seedA);
      if (pose === 'stand' || pose === 'think') {
        const g: P = up([side ? S * 0.16 : sw + S * 0.05, ys + S * 0.16]);
        const k = 0.75;
        nearT = [lerp(nearT[0], g[0], k) + sway * S * 0.025, lerp(nearT[1], g[1], k) - beat * S * 0.05];
      } else {
        nearT = [nearT[0] + sway * S * 0.02, nearT[1] - beat * S * 0.035];
      }
      if (!side && pose === 'stand') {
        const g2: P = up([-(sw + S * 0.03), ys + S * 0.2]);
        farT = [lerp(farT[0], g2[0], 0.45) - Math.sin(t * 2.3 + seedA) * S * 0.015, lerp(farT[1], g2[1], 0.45) - (0.5 + 0.5 * Math.sin(t * 2.7 + seedA + 1)) * S * 0.025];
      }
    }
  }
  const brolly = o.umbrella ? (isColor(o.umbrella) ? String(o.umbrella) : '#e8364a') : null;
  const shaftX = side ? S * 0.1 : sw + S * 0.045;
  if (brolly) nearT = up([shaftX, ys + S * 0.12]);
  const brollyDraw = () => {
    if (!brolly) return;
    const foot = up([shaftX, ys + S * 0.19]);
    const topY = headC[1] - r * 1.75;
    const wide = S * 0.36;
    const cxu = shaftX - (side ? 0 : S * 0.05);
    ctx.lineCap = 'round';
    line(ctx, foot[0], foot[1], cxu, topY - S * 0.12, '#5a4636', S * 0.012);
    const n = 6;
    for (let i = 0; i < n; i++) {
      const a0 = cxu - wide + (i * wide * 2) / n;
      const a1 = a0 + (wide * 2) / n;
      ctx.beginPath();
      ctx.moveTo(cxu, topY - S * 0.17);
      ctx.bezierCurveTo(lerp(cxu, a0, 0.55), topY - S * 0.165, a0, topY - S * 0.09, a0, topY);
      ctx.quadraticCurveTo((a0 + a1) / 2, topY - S * 0.03, a1, topY);
      ctx.bezierCurveTo(a1, topY - S * 0.09, lerp(cxu, a1, 0.55), topY - S * 0.165, cxu, topY - S * 0.17);
      ctx.closePath();
      ctx.fillStyle = shade(brolly, (i % 2 ? 0.1 : 0) + (lx > 0 ? -1 : 1) * (i / (n - 1) - 0.4) * 0.26);
      ctx.fill();
      ctx.strokeStyle = shade(brolly, -0.5);
      ctx.lineWidth = ow;
      ctx.stroke();
    }
    circle(ctx, cxu, topY - S * 0.175, S * 0.009, '#5a4636');
  };
  const handDir = new Map<string, P>();
  const jacketed = style === 'jacket' || style === 'suit' || style === 'lab' || style === 'coat';
  const astro = style === 'astro';
  const sleeveFull = style !== 'tee' && style !== 'dress' && style !== 'tank' && style !== 'apron';
  const sleeve = armor ? metal : astro ? top : jacketed ? jacket : top;
  const lx = (o.light === 'right' ? -1 : 1) * dir;
  const puff = astro ? 1.28 : style === 'hoodie' || style === 'coat' ? 1.12 : 1;
  const armDraw = (sh: P, tg: P, near: boolean) => {
    const fwdElbow = side && ['phone', 'salute', 'facepalm', 'think', 'swim', 'cheer'].includes(pose);
    const pref: P = side ? (fwdElbow ? [0.45, 1] : [near ? -0.35 : -0.6, 1]) : [sh[0] > 0 ? 1 : -1, 0.7];
    const [el, hd] = ikPref(sh, tg, a, b, pref);
    handDir.set(`${hd[0].toFixed(2)},${hd[1].toFixed(2)}`, [hd[0] - el[0], hd[1] - el[1]]);
    const dim = near ? 0 : -0.16;
    const c1 = shade(sleeve, dim);
    const l = Math.hypot(hd[0] - el[0], hd[1] - el[1]) || 1;
    const back = (k: number): P => [hd[0] - ((hd[0] - el[0]) / l) * k, hd[1] - ((hd[1] - el[1]) / l) * k];
    if (sleeveFull) {
      const end = back(hr * 0.5);
      tube(ctx, [sh, el, end], aw * 1.12 * puff, aw * 0.86 * puff, c1, out, ow, lx);
      if (armor) {
        circle(ctx, el[0], el[1], aw * 0.74, shade(metal, dim + 0.12), shade(metal, -0.5), ow * 0.8);
        tube(ctx, [back(hr * 2.1), end], aw * 1.06, aw * 1.22, shade(metal, dim - 0.1), out, ow * 0.8, lx);
        ellipse(ctx, sh[0], sh[1] + aw * 0.12, aw * 1.06, aw * 0.92, shade(metal, dim + 0.16), 0, shade(metal, -0.5), ow);
        ellipse(ctx, sh[0] - lx * aw * 0.3, sh[1] - aw * 0.2, aw * 0.36, aw * 0.2, 'rgba(255,255,255,0.5)', -0.4);
      }
      if (style === 'hoodie' || astro) tube(ctx, [back(hr * 1.25), end], aw * 0.88 * puff, aw * 0.84 * puff, astro ? '#c9ccd6' : shade(c1, -0.14), out, ow * 0.8, lx);
    } else {
      tube(ctx, [sh, el, hd], aw * 0.86, aw * 0.6, shade(skin, dim), out, ow, lx);
      const mid: P = [lerp(sh[0], el[0], 0.66), lerp(sh[1], el[1], 0.66)];
      tube(ctx, [sh, mid], aw * 1.12, aw * 1.16, c1, out, ow, lx);
    }
    return hd;
  };
  const openHand = ['wave', 'cheer', 'present', 'shrug', 'reach', 'scared', 'dance', 'fall', 'jump'].includes(pose);
  const handDraw = (p: P, near: boolean) => {
    const d = handDir.get(`${p[0].toFixed(2)},${p[1].toFixed(2)}`) ?? ([0, 1] as P);
    const col = astro ? (near ? '#ff7a2b' : '#d9631d') : shade(armor ? shade(metal, -0.2) : o.gloves ?? skin, near ? 0 : -0.12);
    const ang = Math.atan2(d[1], d[0]);
    const thumb = (d[0] >= 0 ? -1 : 1) * (side ? -1 : 1);
    const raisedHand = openHand && d[1] < S * 0.05;
    palmDraw(ctx, p, ang, hr, col, inkOf(out, col), ow, raisedHand, thumb);
  };
  const legDraw = (hip: P, foot: P, near: boolean) => {
    const pref: P = side ? [1, 0.2] : [hip[0] > 0 ? 0.25 : -0.25, -0.2];
    const ft: P = [foot[0], foot[1] - lw * 0.35];
    const rest = Math.hypot(hip[0] - foot[0], -yh0 - lw * 0.35);
    const calm = !side && ps.hip < S * 0.012;
    const thigh = rest * (calm ? 0.5008 : 0.505);
    const shin = rest * 0.5;
    const seatedKnee: P = side ? [hip[0] + thigh, hip[1]] : [hip[0] * 1.35, hip[1] + S * 0.035];
    let [kn, an] = sit ? [seatedKnee, [seatedKnee[0] + (side ? S * 0.01 : 0), -lw * 0.35] as P] : ikPref(hip, ft, thigh, shin, pref);
    const bare = style === 'dress' || o.pants === 'shorts';
    const c = shade(bare ? skin : pants, near ? 0 : -0.16);
    const w0 = lw * 1.12 * puff;
    const w1 = lw * (bare ? 0.6 : astro ? 1.05 : 0.74) * puff;
    if (!side && pose === 'kneel') {
      an = [hip[0] + (near ? S * 0.05 : -S * 0.004), -lw * 0.35];
      kn = near ? [hip[0] + S * 0.085, lerp(hip[1], an[1], 0.32)] : [lerp(hip[0], an[0], 0.5), lerp(hip[1], an[1], 0.5)];
      if (!near) {
        tube(ctx, [hip, kn, an], w0, w1, c, out, ow, lx);
        return;
      }
    }
    const air = Math.max(0, -lw * 0.35 - an[1]);
    const footAng = side && !sit ? clamp((Math.atan2(an[0] - kn[0], an[1] - kn[1]) * -0.9) * Math.min(1, air / (S * 0.03)), -0.7, 0.7) : 0;
    const sl = Math.hypot(an[0] - kn[0], an[1] - kn[1]) || 1;
    const cut = Math.min(sl * 0.4, lw * 0.36);
    const cuff: P = [an[0] - ((an[0] - kn[0]) / sl) * cut, an[1] - ((an[1] - kn[1]) / sl) * cut];
    const shoeCol = shade(astro ? '#d5d8e2' : shoes, near ? 0 : -0.16);
    if (bare) tube(ctx, [hip, kn, an], w0, w1, c, out, ow, lx);
    shoeDraw(ctx, an[0], an[1] + lw * 0.35, S * (astro ? 1.32 : 1.12), footAng, shoeCol, side, hip[0] > 0 ? 1 : -1, out, ow, astro ? '#7c8196' : null);
    if (!bare) tube(ctx, [hip, kn, cuff], w0, w1, c, out, ow, lx);
    if (armor && !sit) {
      ellipse(ctx, kn[0], kn[1], lw * 0.52, lw * 0.56, shade(metal, near ? 0.14 : -0.1), 0, shade(metal, -0.5), ow * 0.8);
      ellipse(ctx, kn[0] - lx * lw * 0.12, kn[1] - lw * 0.16, lw * 0.16, lw * 0.1, 'rgba(255,255,255,0.5)');
    }
    if (astro) {
      ctx.beginPath();
      ctx.moveTo(lerp(kn[0], cuff[0], 0.5), lerp(kn[1], cuff[1], 0.5));
      ctx.lineTo(lerp(kn[0], cuff[0], 0.74), lerp(kn[1], cuff[1], 0.74));
      ctx.lineCap = 'butt';
      ctx.strokeStyle = shade('#ff7a2b', near ? 0 : -0.16);
      ctx.lineWidth = lerp(w0, w1, 0.8);
      ctx.stroke();
    }
  };
  const holdW = num(o.holdSize, S * 0.3);
  const holdC = ps.hold ? up(ps.hold) : null;
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  const spin = num(o.angle, 0);
  if (spin) {
    ctx.translate(x, y - S * 0.5);
    ctx.rotate(spin);
    ctx.translate(-x, -(y - S * 0.5));
  }
  if (o.shadow !== false && !sit && !spin) {
    const lift = Math.max(0, -bob) / S;
    const sw2 = S * 0.24 * (1 - lift);
    ctx.save();
    ctx.translate(x + (o.light === 'right' ? -1 : 1) * S * 0.03, y + S * 0.004);
    ctx.scale(1, 0.14);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, Math.max(1, sw2));
    const sa = clamp(0.4 * (1 - lift * 2), 0, 1);
    g.addColorStop(0, `rgba(12,8,24,${sa})`);
    g.addColorStop(0.6, `rgba(12,8,24,${sa * 0.55})`);
    g.addColorStop(1, 'rgba(12,8,24,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1, sw2), 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  ctx.translate(x, y + bob);
  ctx.scale(dir * sc, sc);
  if (o.chair) {
    const cc = typeof o.chair === 'string' ? o.chair : '#7a5a44';
    const ci = inkOf(out, cc) ?? undefined;
    rect(ctx, -S * 0.05, yh + lw * 0.4, S * 0.34, S * 0.04, cc, S * 0.01, ci, ow);
    rect(ctx, -S * 0.02, yh + lw * 0.4, S * 0.025, -yh - lw * 0.4, shade(cc, -0.2), 0, ci, ow);
    rect(ctx, S * 0.25, yh + lw * 0.4, S * 0.025, -yh - lw * 0.4, shade(cc, -0.2), 0, ci, ow);
    rect(ctx, -S * 0.07, yh - S * 0.3, S * 0.035, S * 0.34, shade(cc, -0.1), S * 0.01, ci, ow);
  }
  const yb = yh0;
  const q = (px: number, py: number) => up([px, py]);
  const cx = side ? sw * 0.2 : 0;
  const path = (pts: (number | string)[][], close = true) => {
    ctx.beginPath();
    for (const p of pts) {
      const n: number[] = [];
      for (let i = 1; i < p.length; i += 2) n.push(...q(p[i] as number, p[i + 1] as number));
      if (p[0] === 'M') ctx.moveTo(n[0], n[1]);
      else if (p[0] === 'L') ctx.lineTo(n[0], n[1]);
      else if (p[0] === 'Q') ctx.quadraticCurveTo(n[0], n[1], n[2], n[3]);
      else ctx.bezierCurveTo(n[0], n[1], n[2], n[3], n[4], n[5]);
    }
    if (close) ctx.closePath();
  };
  const paint = (pts: (number | string)[][], fill: string, edge = true, w = 1) => {
    path(pts);
    ctx.fillStyle = fill;
    ctx.fill();
    const e = edge ? inkOf(out, fill) : null;
    if (e) {
      ctx.strokeStyle = e;
      ctx.lineWidth = ow * w;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  };
  const pen = (pts: (number | string)[][], color: string, w: number) => {
    path(pts, false);
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.stroke();
  };
  if (astro) paint([['M', -sw * 1.25, ys - S * 0.02], ['Q', -sw * 1.3, ys - S * 0.05, -sw * 1.05, ys - S * 0.05], ['L', sw * (side ? 0.2 : 1.05), ys - S * 0.05], ['Q', sw * (side ? 0.4 : 1.3), ys - S * 0.05, sw * (side ? 0.4 : 1.25), ys - S * 0.02], ['L', sw * (side ? 0.3 : 1.2), yb - S * 0.03], ['Q', 0, yb, -sw * 1.2, yb - S * 0.03]], '#aeb3c4');
  const scarf = typeof o.scarf === 'string' ? o.scarf : o.scarf === true ? '#f4ead6' : null;
  const hatName = String(o.hat ?? '');
  const cape = isColor(o.cape) ? String(o.cape) : o.cape === true ? '#d8372f' : null;
  if (cape) {
    const wind = Math.min(1.2, speedN) * S * 0.16 + (pose === 'jump' || pose === 'fall' || pose === 'swim' ? S * 0.12 : 0);
    const sway = Math.sin(t * 2.6) * S * 0.012 + (wind ? Math.sin(t * 9) * S * 0.018 : 0);
    const low = Math.min(-S * 0.09, yb + S * 0.33) - wind * 0.45;
    if (side) paint([['M', sw * 0.25, ys - S * 0.014], ['L', -sw * 0.8, ys + S * 0.004], ['C', -sw * 1.5 - wind * 0.6, ys + S * 0.12, -sw * 1.35 - wind - sway, low - S * 0.12, -sw * 1.75 - wind * 1.7 - sway, low], ['Q', -sw * 1.0 - wind, low + S * 0.05, -sw * 0.2 - wind * 0.5, low + S * 0.01], ['C', -sw * 0.1, low - S * 0.2, sw * 0.1, ys + S * 0.14, sw * 0.25, ys - S * 0.014]], cape);
    else {
      paint([['M', -sw * 0.8, ys - S * 0.012], ['L', sw * 0.8, ys - S * 0.012], ['C', sw * 1.5, ys + S * 0.1, sw * 1.45 + sway, low - S * 0.14, sw * 1.85 + sway, low], ['Q', sw * 1.0 + sway, low + S * 0.035, 0, low + S * 0.012], ['Q', -sw * 1.0 + sway, low + S * 0.035, -sw * 1.85 + sway, low], ['C', -sw * 1.45 + sway, low - S * 0.14, -sw * 1.5, ys + S * 0.1, -sw * 0.8, ys - S * 0.012]], cape);
      for (const e of [-1, 1]) pen([['M', e * sw * 1.02, ys + S * 0.1], ['Q', e * sw * 1.2 + sway * 0.5, low - S * 0.16, e * sw * 1.3 + sway, low - S * 0.012]], shade(cape, -0.24), ow * 1.4);
    }
  }
  if (!astro) drawHair(ctx, headC[0], headC[1], r, hairStyle, hair, t, side, true, out, ow);
  if (scarf && side) {
    const sway = Math.sin(t * 5) * S * 0.012 - Math.min(1, speedN) * S * 0.06;
    pen([['M', -sw * 0.35, ys - S * 0.005], ['Q', -sw * 1.1 + sway, ys + S * 0.03, -sw * 1.5 + sway * 1.6, ys + S * 0.1 - Math.min(1, speedN) * S * 0.05]], inkOf(out, scarf) ?? scarf, S * 0.05 + ow * 2);
    pen([['M', -sw * 0.35, ys - S * 0.005], ['Q', -sw * 1.1 + sway, ys + S * 0.03, -sw * 1.5 + sway * 1.6, ys + S * 0.1 - Math.min(1, speedN) * S * 0.05]], shade(scarf, -0.1), S * 0.05);
  }
  const farHand = side ? armDraw(shF, farT, false) : null;
  if (farHand) handDraw(farHand, false);
  legDraw(hipF, ps.feet[1], !side);
  legDraw(hipN, ps.feet[0], true);
  if (style !== 'dress') {
    const pc = up([0, yb - S * 0.004]);
    ellipse(ctx, pc[0], pc[1], hw * 0.98, S * 0.042, pants);
  }
  if (style === 'dress') {
    const sway = Math.sin(t * 2.3) * S * 0.008;
    const fill = ctx.createLinearGradient(-hw * 2, 0, hw * 2, 0);
    fill.addColorStop(lx > 0 ? 0 : 1, shade(top, 0.08));
    fill.addColorStop(0.55, top);
    fill.addColorStop(lx > 0 ? 1 : 0, shade(top, -0.2));
    ctx.beginPath();
    const p1 = q(-hw * 0.98, yb - S * 0.07);
    const p2 = q(hw * 0.98, yb - S * 0.07);
    ctx.moveTo(p1[0], p1[1]);
    ctx.lineTo(p2[0], p2[1]);
    ctx.bezierCurveTo(hw * 1.5, yh + S * 0.02, hw * 1.95, yh + S * 0.1, hw * 2.05 + sway, yh + S * 0.2);
    ctx.quadraticCurveTo(hw * 1.05 + sway, yh + S * 0.235, sway, yh + S * 0.205);
    ctx.quadraticCurveTo(-hw * 1.05 + sway, yh + S * 0.235, -hw * 2.05 + sway, yh + S * 0.2);
    ctx.bezierCurveTo(-hw * 1.95, yh + S * 0.1, -hw * 1.5, yh + S * 0.02, p1[0], p1[1]);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    const e = inkOf(out, top);
    if (e) {
      ctx.strokeStyle = e;
      ctx.lineWidth = ow;
      ctx.stroke();
    }
    ctx.strokeStyle = shade(top, -0.2);
    ctx.lineWidth = ow * 0.9;
    for (const k of [-0.55, 0.1, 0.7]) {
      ctx.beginPath();
      ctx.moveTo(k * hw * 0.9, yh + S * 0.0);
      ctx.quadraticCurveTo(k * hw * 1.4, yh + S * 0.1, k * hw * 1.8 + sway, yh + S * 0.18);
      ctx.stroke();
    }
  }
  if (style === 'coat' || style === 'lab') {
    const c = jacket;
    const len = S * (style === 'lab' ? 0.15 : 0.19);
    const sway = Math.sin(t * 2.1) * S * 0.006 - (side ? Math.min(1, speedN) * S * 0.03 : 0);
    ctx.beginPath();
    const p1 = q(-hw * 1.02, yb - S * 0.03);
    const p2 = q(hw * 1.02, yb - S * 0.03);
    ctx.moveTo(p1[0], p1[1]);
    ctx.lineTo(p2[0], p2[1]);
    ctx.quadraticCurveTo(hw * 1.35, yh + len * 0.5, hw * 1.32 + sway * 0.4, yh + len);
    ctx.quadraticCurveTo(cx + sway, yh + len + S * 0.018, -hw * 1.36 + sway, yh + len);
    ctx.quadraticCurveTo(-hw * 1.35, yh + len * 0.5, p1[0], p1[1]);
    ctx.closePath();
    const gr = ctx.createLinearGradient(-hw * 1.3, 0, hw * 1.3, 0);
    gr.addColorStop(lx > 0 ? 0 : 1, shade(c, 0.07));
    gr.addColorStop(0.5, c);
    gr.addColorStop(lx > 0 ? 1 : 0, shade(c, -0.18));
    ctx.fillStyle = gr;
    ctx.fill();
    const e = inkOf(out, c);
    if (e) {
      ctx.strokeStyle = e;
      ctx.lineWidth = ow;
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(...q(cx, yb));
      ctx.lineTo(cx + sway * 0.6, yh + len + S * 0.006);
      ctx.stroke();
    }
  }
  const nk = r * 0.33;
  const base = armor ? metal : astro ? top : jacketed ? jacket : top;
  const bellyW = body === 'round' ? 1.42 : body === 'strong' ? 1.12 : 1.06;
  const torsoPts: (number | string)[][] = [
    ['M', cx * 0.5 - nk * 1.25, ys - S * 0.016],
    ['C', -sw * 0.72, ys - S * 0.004, -sw * 1.0, ys + S * 0.006, -sw * 1.03, ys + S * 0.062],
    ['C', -sw * 1.0, ys + (yb - ys) * 0.42, -hw * bellyW * 1.04, ys + (yb - ys) * 0.62, -hw * (body === 'round' ? 1.2 : 1.04), yb + S * 0.012],
    ['Q', 0, yb + S * 0.034, hw * (body === 'round' ? 1.2 : 1.04), yb + S * 0.012],
    ['C', hw * bellyW * (side ? 1.12 : 1.04), ys + (yb - ys) * 0.62, sw * (side ? 1.08 : 1.0), ys + (yb - ys) * 0.42, sw * 1.03, ys + S * 0.062],
    ['C', sw * 1.0, ys + S * 0.006, sw * 0.72, ys - S * 0.004, cx * 0.5 + nk * 1.25, ys - S * 0.016],
    ['Q', cx * 0.5, ys + S * 0.01, cx * 0.5 - nk * 1.25, ys - S * 0.016],
  ];
  path(torsoPts);
  const tg0 = q(-sw * 1.05, 0);
  const tg1 = q(sw * 1.05, 0);
  const tg = ctx.createLinearGradient(tg0[0], 0, tg1[0], 0);
  tg.addColorStop(lx > 0 ? 0 : 1, shade(base, 0.08));
  tg.addColorStop(0.5, base);
  tg.addColorStop(lx > 0 ? 1 : 0, shade(base, -0.17));
  ctx.fillStyle = tg;
  ctx.fill();
  ctx.save();
  path(torsoPts);
  ctx.clip();
  const mid = (k: number) => ys + (yb - ys) * k;
  if (jacketed) {
    const inner = style === 'suit' ? o.shirt ?? '#f4f4f6' : top;
    const low = style === 'suit' ? 0.56 : style === 'coat' ? 0.34 : 1.2;
    const open = style === 'coat' ? 0.34 : 0.42;
    const gap = style === 'suit' || style === 'coat' ? 0 : sw * 0.26;
    paint([['M', cx - sw * open, ys - S * 0.03], ['L', cx + sw * open, ys - S * 0.03], ['L', cx + gap, mid(low)], ['L', cx - gap, mid(low)]], inner, false);
    ctx.fillStyle = 'rgba(12,6,24,0.12)';
    ellipse(ctx, ...q(cx, ys + S * 0.004), r * 0.62, r * 0.34, 'rgba(12,6,24,0.16)');
    if (style === 'suit' && o.tie !== false) {
      const tc = typeof o.tie === 'string' ? o.tie : '#c0392b';
      paint([['M', cx - S * 0.013, ys + S * 0.004], ['L', cx + S * 0.013, ys + S * 0.004], ['L', cx + S * 0.009, ys + S * 0.024], ['L', cx + S * 0.02, mid(0.45)], ['L', cx, mid(0.54)], ['L', cx - S * 0.02, mid(0.45)], ['L', cx - S * 0.009, ys + S * 0.024]], tc, true, 0.7);
    }
    const lapel = shade(jacket, 0.09);
    for (const e of [-1, 1]) {
      const end = style === 'suit' ? 0.6 : style === 'coat' ? 0.36 : 0.44;
      paint([['M', cx + e * sw * (open - 0.06), ys - S * 0.022], ['L', cx + e * sw * (open + 0.3), ys + S * 0.052], ['L', cx + e * sw * (open + 0.17), ys + S * 0.07], ['L', cx + e * sw * (open + 0.22), ys + S * 0.086], ['L', cx + e * gap * 0.9 + e * sw * 0.02, mid(end)]], lapel, true, 0.8);
      if (gap) pen([['M', cx + e * gap, mid(end)], ['L', cx + e * gap, yb + S * 0.04]], inkOf(out, jacket) ?? shade(jacket, -0.3), ow * 0.9);
    }
    if (!gap) {
      pen([['M', cx, mid(style === 'suit' ? 0.58 : 0.34)], ['L', cx + sw * 0.03, yb + S * 0.04]], inkOf(out, jacket) ?? shade(jacket, -0.3), ow * 0.9);
      for (const k of style === 'suit' ? [0.68, 0.84] : [0.46, 0.66, 0.86]) circle(ctx, ...q(cx + sw * 0.1, mid(k)), S * 0.0075, shade(jacket, style === 'coat' ? 0.35 : -0.35));
    }
    if (style === 'coat' || style === 'suit' || style === 'lab') pen([['M', cx + sw * 0.42, mid(0.42)], ['L', cx + sw * 0.72, mid(0.4)]], shade(jacket, -0.24), ow * 1.1);
  } else if (style === 'hoodie') {
    paint([['M', cx - sw * 0.52, mid(0.62)], ['L', cx + sw * 0.52, mid(0.62)], ['Q', cx + sw * 0.6, mid(0.8), cx + sw * 0.66, mid(0.94)], ['L', cx - sw * 0.66, mid(0.94)], ['Q', cx - sw * 0.6, mid(0.8), cx - sw * 0.52, mid(0.62)]], shade(top, -0.09), true, 0.8);
    paint([['M', -sw * 1.3, mid(0.95)], ['L', sw * 1.3, mid(0.95)], ['L', sw * 1.3, yb + S * 0.05], ['L', -sw * 1.3, yb + S * 0.05]], shade(top, -0.14), false);
  } else if (style === 'shirt') {
    pen([['M', cx, ys], ['L', cx, yb + S * 0.04]], shade(top, -0.2), ow * 0.9);
    for (let i = 1; i < 5; i++) circle(ctx, ...q(cx + sw * 0.05, mid(i / 4.8)), S * 0.0062, shade(top, 0.5));
    paint([['M', cx + sw * 0.3, mid(0.3)], ['L', cx + sw * 0.7, mid(0.29)], ['L', cx + sw * 0.7, mid(0.48)], ['L', cx + sw * 0.5, mid(0.53)], ['L', cx + sw * 0.3, mid(0.48)]], shade(top, -0.05), true, 0.6);
  } else if (style === 'apron') {
    const ap = o.apron ?? '#f4ead6';
    paint([['M', cx - sw * 0.52, mid(0.22)], ['L', cx + sw * 0.52, mid(0.22)], ['Q', cx + sw * 0.6, mid(0.5), cx + sw * 1.2, mid(0.62)], ['L', cx + sw * 1.2, yb + S * 0.06], ['L', cx - sw * 1.2, yb + S * 0.06], ['L', cx - sw * 1.2, mid(0.62)], ['Q', cx - sw * 0.6, mid(0.5), cx - sw * 0.52, mid(0.22)]], ap, true, 0.9);
    for (const e of [-1, 1]) pen([['M', cx + e * sw * 0.48, mid(0.23)], ['L', cx + e * sw * 0.36, ys - S * 0.02]], shade(ap, -0.12), S * 0.012);
    paint([['M', cx - sw * 0.34, mid(0.72)], ['L', cx + sw * 0.34, mid(0.72)], ['L', cx + sw * 0.34, mid(0.96)], ['L', cx - sw * 0.34, mid(0.96)]], shade(ap, -0.06), true, 0.7);
  } else if (astro) {
    paint([['M', cx - sw * 0.46, mid(0.3)], ['L', cx + sw * 0.46, mid(0.3)], ['L', cx + sw * 0.46, mid(0.66)], ['L', cx - sw * 0.46, mid(0.66)]], '#c3c7d4', true, 0.8);
    paint([['M', cx - sw * 0.34, mid(0.38)], ['L', cx - sw * 0.04, mid(0.38)], ['L', cx - sw * 0.04, mid(0.47)], ['L', cx - sw * 0.34, mid(0.47)]], '#ff7a2b', false);
    paint([['M', cx + sw * 0.06, mid(0.38)], ['L', cx + sw * 0.34, mid(0.38)], ['L', cx + sw * 0.34, mid(0.47)], ['L', cx + sw * 0.06, mid(0.47)]], '#3f8cff', false);
    for (const e of [-0.24, 0, 0.24]) circle(ctx, ...q(cx + sw * e, mid(0.57)), S * 0.008, Math.sin(t * 5 + e * 20) > 0 ? '#7dff9b' : '#4d5264');
    paint([['M', -sw * 1.4, mid(0.86)], ['L', sw * 1.4, mid(0.86)], ['L', sw * 1.4, mid(0.96)], ['L', -sw * 1.4, mid(0.96)]], '#ff7a2b', false);
  } else if (armor) {
    const tab = isColor(o.top) ? String(o.top) : null;
    paint([['M', cx - sw * 0.02, ys], ['Q', cx + sw * 0.1, mid(0.3), cx, mid(0.68)], ['L', cx + sw * 1.4, mid(0.68)], ['L', cx + sw * 1.4, ys]], shade(metal, lx > 0 ? -0.08 : 0.08), false);
    pen([['M', cx, ys + S * 0.01], ['Q', cx + sw * 0.1, mid(0.34), cx, mid(0.68)]], shade(metal, -0.32), ow);
    if (tab) paint([['M', cx - sw * 0.4, ys - S * 0.02], ['L', cx + sw * 0.4, ys - S * 0.02], ['L', cx + sw * 0.46, yb + S * 0.06], ['L', cx - sw * 0.46, yb + S * 0.06]], tab, true, 0.8);
    paint([['M', cx - sw * 0.2, mid(0.28)], ['L', cx + sw * 0.2, mid(0.28)], ['L', cx + sw * 0.2, mid(0.46)], ['Q', cx + sw * 0.16, mid(0.58), cx, mid(0.64)], ['Q', cx - sw * 0.16, mid(0.58), cx - sw * 0.2, mid(0.46)]], '#f0c65a', true, 0.8);
    star(ctx, ...q(cx, mid(0.43)), sw * 0.13, '#fff6d8');
    paint([['M', -sw * 1.4, mid(0.76)], ['L', sw * 1.4, mid(0.76)], ['L', sw * 1.4, mid(0.87)], ['L', -sw * 1.4, mid(0.87)]], '#7a4a30', true, 0.7);
    paint([['M', cx - sw * 0.14, mid(0.745)], ['L', cx + sw * 0.14, mid(0.745)], ['L', cx + sw * 0.14, mid(0.885)], ['L', cx - sw * 0.14, mid(0.885)]], '#f0c65a', true, 0.7);
  } else if (style === 'hero') {
    paint([['M', -sw * 1.4, mid(0.82)], ['L', sw * 1.4, mid(0.82)], ['L', sw * 1.4, mid(0.93)], ['L', -sw * 1.4, mid(0.93)]], '#ffd23f', true, 0.7);
    ellipse(ctx, ...q(cx, mid(0.87)), sw * 0.15, sw * 0.12, '#fff3b8', 0, '#b98a2e', ow * 0.8);
    if (!o.logo) {
      paint([['M', cx - sw * 0.42, mid(0.2)], ['L', cx + sw * 0.42, mid(0.2)], ['L', cx + sw * 0.54, mid(0.32)], ['L', cx, mid(0.64)], ['L', cx - sw * 0.54, mid(0.32)]], '#ffd23f', true, 0.8);
      star(ctx, ...q(cx, mid(0.37)), sw * 0.21, isColor(o.cape) ? String(o.cape) : '#d8372f');
    }
    for (const e of [-1, 1]) pen([['M', cx + e * sw * 0.16, mid(0.68)], ['Q', cx + e * sw * 0.36, mid(0.7), cx + e * sw * 0.44, mid(0.62)]], shade(top, -0.2), ow * 0.9);
  } else if (style !== 'dress') {
    if (o.stripes) {
      const sc2 = typeof o.stripes === 'string' ? o.stripes : '#ffffff';
      for (const k of [0.3, 0.52, 0.74]) paint([['M', -sw * 1.4, mid(k)], ['L', sw * 1.4, mid(k)], ['L', sw * 1.4, mid(k + 0.1)], ['L', -sw * 1.4, mid(k + 0.1)]], sc2, false);
    }
  }
  if (isColor(o.bands)) for (const k of [0.44, 0.7]) paint([['M', -sw * 1.4, mid(k)], ['L', sw * 1.4, mid(k)], ['L', sw * 1.4, mid(k + 0.1)], ['L', -sw * 1.4, mid(k + 0.1)]], String(o.bands), false);
  if (o.badge) star(ctx, ...q(cx + sw * 0.46, mid(0.24)), sw * 0.16, '#ffd23f');
  ellipse(ctx, ...q(cx * 0.8, ys + S * 0.0), r * 0.7, r * 0.3, 'rgba(12,6,24,0.13)');
  ctx.restore();
  path(torsoPts);
  const te = inkOf(out, base);
  if (te) {
    ctx.strokeStyle = te;
    ctx.lineWidth = ow;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  if (o.logo && !jacketed && !astro) {
    const lp = q(cx, mid(style === 'hoodie' ? 0.36 : 0.42));
    ctx.save();
    ctx.translate(lp[0], lp[1]);
    ctx.scale(dir, 1);
    if (typeof o.logo === 'function') (o.logo as (c: C, x: number, y: number, s: number) => void)(ctx, 0, 0, sw * 0.8);
    else text(ctx, String(o.logo), 0, 0, { size: sw * 0.42, color: o.logoColor ?? shade(top, 0.6), weight: 800 });
    ctx.restore();
  }
  if (style === 'hoodie') paint([['M', cx * 0.5 - r * 0.72, ys + S * 0.014], ['C', cx * 0.5 - r * 0.7, ys - S * 0.045, cx * 0.5 + r * 0.7, ys - S * 0.045, cx * 0.5 + r * 0.72, ys + S * 0.014], ['Q', cx * 0.6, ys + S * 0.062, cx * 0.5 - r * 0.72, ys + S * 0.014]], shade(top, -0.13));
  const neckTop = q(side ? r * 0.1 : 0, headCy0 + r * 0.72);
  const neckBot = q(cx * 0.6, ys + S * 0.004);
  if (!astro) {
    tube(ctx, [neckTop, neckBot], r * 0.6, r * 0.66, shade(skin, -0.1), out, ow, lx);
    ellipse(ctx, neckTop[0], neckTop[1] + r * 0.18, r * 0.3, r * 0.16, 'rgba(60,20,20,0.16)');
  }
  if (style === 'hoodie') {
    paint([['M', cx * 0.5 - r * 0.74, ys + S * 0.008], ['Q', cx * 0.6, ys + S * 0.066, cx * 0.5 + r * 0.74, ys + S * 0.008], ['Q', cx * 0.5 + r * 0.55, ys - S * 0.016, cx * 0.5 + r * 0.36, ys - S * 0.012], ['Q', cx * 0.6, ys + S * 0.03, cx * 0.5 - r * 0.36, ys - S * 0.012], ['Q', cx * 0.5 - r * 0.55, ys - S * 0.016, cx * 0.5 - r * 0.74, ys + S * 0.008]], shade(top, -0.07), true, 0.9);
    for (const e of [-1, 1]) pen([['M', cx + e * sw * 0.2, ys + S * 0.034], ['Q', cx + e * sw * 0.25, ys + S * 0.06, cx + e * sw * 0.2 + Math.sin(t * 3 + e) * S * 0.004, ys + S * 0.096]], '#f7f4ee', ow * 1.5);
  } else if (style === 'shirt') {
    for (const e of [-1, 1]) paint([['M', cx * 0.7, ys + S * 0.018], ['L', cx * 0.7 + e * r * 0.38, ys - S * 0.026], ['L', cx * 0.7 + e * r * 0.62, ys + S * 0.012], ['L', cx * 0.7 + e * r * 0.3, ys + S * 0.044]], shade(top, 0.14), true, 0.8);
  } else if (!jacketed && !astro) {
    pen([['M', cx * 0.6 - r * 0.42, ys - S * 0.008], ['Q', cx * 0.7, ys + S * 0.034, cx * 0.6 + r * 0.42, ys - S * 0.008]], shade(top, -0.16), S * 0.012);
  } else if (style === 'coat') {
    for (const e of [-1, 1]) paint([['M', cx * 0.7 + e * r * 0.1, ys + S * 0.03], ['L', cx * 0.7 + e * r * 0.44, ys - S * 0.036], ['L', cx * 0.7 + e * r * 0.82, ys + S * 0.004], ['L', cx * 0.7 + e * r * 0.5, ys + S * 0.05]], shade(jacket, 0.06), true, 0.9);
  }
  if (cape && !o.fur && !scarf) {
    pen([['M', cx * 0.6 - r * 0.7, ys + S * 0.004], ['Q', cx * 0.6, ys + S * 0.05, cx * 0.6 + r * 0.7, ys + S * 0.004]], inkOf(out, cape) ?? cape, S * 0.016 + ow * 1.6);
    pen([['M', cx * 0.6 - r * 0.7, ys + S * 0.004], ['Q', cx * 0.6, ys + S * 0.05, cx * 0.6 + r * 0.7, ys + S * 0.004]], shade(cape, 0.1), S * 0.016);
    circle(ctx, ...q(cx * 0.6, ys + S * 0.028), S * 0.0125, '#f0c65a', '#8a6420', ow * 0.7);
  }
  if (o.fur) {
    const fur = '#fdf8ee';
    paint([['M', cx * 0.6 - r * 0.86, ys - S * 0.018], ['Q', cx * 0.6, ys + S * 0.012, cx * 0.6 + r * 0.86, ys - S * 0.018], ['Q', cx * 0.6 + r * 1.2, ys + S * 0.03, cx * 0.6 + r * 0.7, ys + S * 0.062], ['Q', cx * 0.6, ys + S * 0.092, cx * 0.6 - r * 0.7, ys + S * 0.062], ['Q', cx * 0.6 - r * 1.2, ys + S * 0.03, cx * 0.6 - r * 0.86, ys - S * 0.018]], fur, true, 0.9);
    for (const e of [-0.7, -0.35, 0, 0.35, 0.7]) ellipse(ctx, ...q(cx * 0.6 + e * r, ys + S * (0.045 - Math.abs(e) * 0.026)), S * 0.0038, S * 0.0085, '#3a3448');
  }
  if (scarf) {
    const sway = Math.sin(t * 2.6) * S * 0.008;
    if (!side) for (const e of [-1, 1]) paint([['M', e * r * 0.1, ys + S * 0.01], ['L', e * r * 0.55, ys + S * 0.01], ['L', e * r * 0.56 + sway, ys + S * 0.15], ['L', e * r * 0.14 + sway, ys + S * 0.155]], shade(scarf, e * lx > 0 ? -0.12 : -0.03));
    paint([['M', cx * 0.6 - r * 0.78, ys - S * 0.012], ['Q', cx * 0.6, ys - S * 0.052, cx * 0.6 + r * 0.78, ys - S * 0.012], ['Q', cx * 0.6 + r * 0.86, ys + S * 0.034, cx * 0.6 + r * 0.5, ys + S * 0.04], ['Q', cx * 0.6, ys + S * 0.062, cx * 0.6 - r * 0.5, ys + S * 0.04], ['Q', cx * 0.6 - r * 0.86, ys + S * 0.034, cx * 0.6 - r * 0.78, ys - S * 0.012]], scarf);
    pen([['M', cx * 0.6 - r * 0.5, ys + S * 0.008], ['Q', cx * 0.6, ys + S * 0.034, cx * 0.6 + r * 0.5, ys + S * 0.004]], shade(scarf, -0.18), ow);
  }
  const drawHeld = () => {
    if (pose === 'hold' && typeof o.hold === 'function' && holdC) {
      ctx.save();
      ctx.translate(holdC[0], holdC[1]);
      ctx.scale(dir, 1);
      try {
        (o.hold as (c: C, x: number, y: number, w: number, t: number) => void)(ctx, 0, 0, holdW, t);
      } finally {
        ctx.restore();
      }
    } else if (pose === 'phone' && ps.hold) {
      const pc = up(ps.hold as P);
      rect(ctx, pc[0] - S * 0.022, pc[1] - S * 0.05, S * 0.044, S * 0.085, '#15151c', S * 0.008, '#05050a', ow);
      rect(ctx, pc[0] - S * 0.016, pc[1] - S * 0.043, S * 0.032, S * 0.07, o.screen ?? '#7cc4ff', S * 0.005);
    }
  };
  let handN: P | null = null;
  let handF: P | null = farHand;
  brollyDraw();
  const raised = side && pose !== 'hold' && pose !== 'phone' && pose !== 'swim' && nearT[1] < shN[1] - S * 0.04 && nearT[0] < headC[0] + r * 0.75;
  if (raised) {
    handN = armDraw(shN, nearT, true);
    handDraw(handN, true);
  }
  ctx.save();
  ctx.translate(headC[0], headC[1]);
  ctx.rotate(ps.tilt * 0.5 + num(o.tilt, 0) + Math.sin(t * 1.6 + seedA) * 0.025);
  if (react > 0) ctx.scale(1 + react * 0.12, 1 + react * 0.12);
  ctx.translate(-headC[0], -headC[1]);
  const hx = headC[0];
  const hy = headC[1];
  headDraw(ctx, hx, hy, r, body === 'round' ? 1.05 : 1, skin, side, lx, out, ow);
  drawFace(ctx, hx, hy, r, { ...o, mood: moodNow, skin, hair, hairStyle }, t, side, out, ow);
  if (!astro) {
    const covers = ['cap', 'beanie', 'top', 'chef', 'helmet', 'santa', 'cowboy', 'wizard', 'knight', 'pirate', 'police'].includes(hatName) || (hatName !== '' && !HAT_KINDS.includes(hatName));
    ctx.save();
    if (covers) {
      ctx.beginPath();
      ctx.rect(hx - r * 3, hy - r * 0.62, r * 6, r * 6);
      ctx.clip();
    }
    drawHair(ctx, hx, hy, r, hairStyle, hair, t, side, false, out, ow);
    ctx.restore();
  }
  if (astro && !['long', 'bob', 'afro', 'ponytail', 'bun', 'spiky', 'mohawk'].includes(hairStyle)) drawHair(ctx, hx, hy, r, hairStyle, hair, t, side, false, out, ow);
  else if (astro && hairStyle !== 'bald') drawHair(ctx, hx, hy, r, 'side', hair, t, side, false, out, ow);
  if (hatName && !astro) drawHat(ctx, hx, hy, r, HAT_KINDS.includes(hatName) ? hatName : 'cap', o.hatColor ?? (HAT_KINDS.includes(hatName) ? '#e63946' : hatName), side, out, ow);
  if (astro) {
    const R = r * 1.42;
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.04, R, 0, TAU);
    const gg = ctx.createRadialGradient(hx - lx * R * 0.4, hy - R * 0.5, R * 0.1, hx, hy, R);
    gg.addColorStop(0, 'rgba(220,240,255,0.2)');
    gg.addColorStop(0.7, 'rgba(120,170,235,0.14)');
    gg.addColorStop(1, 'rgba(70,110,190,0.34)');
    ctx.fillStyle = gg;
    ctx.fill();
    ctx.lineWidth = r * 0.2;
    ctx.strokeStyle = '#f2f3f8';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.04, R + r * 0.1, 0, TAU);
    ctx.lineWidth = ow;
    ctx.strokeStyle = inkOf(out, '#e8eaf2') ?? '#8a90a6';
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.04, R - r * 0.1, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(hx, hy - r * 0.04, R * 0.78, lx > 0 ? Math.PI * 1.08 : Math.PI * 1.62, lx > 0 ? Math.PI * 1.38 : Math.PI * 1.92);
    ctx.lineWidth = r * 0.13;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(255,255,255,0.78)';
    ctx.stroke();
    paint([['M', cx * 0.6 - r * 1.0, ys + S * 0.002], ['Q', cx * 0.6, ys + S * 0.045, cx * 0.6 + r * 1.0, ys + S * 0.002], ['L', cx * 0.6 + r * 0.92, ys + S * 0.03], ['Q', cx * 0.6, ys + S * 0.075, cx * 0.6 - r * 0.92, ys + S * 0.03]], '#c9ccd6', true, 0.9);
  }
  ctx.restore();
  if (!side) {
    handF = armDraw(shF, farT, true);
    handN = armDraw(shN, nearT, true);
    drawHeld();
    handDraw(handF, true);
    handDraw(handN, true);
  } else if (!raised) {
    handN = armDraw(shN, nearT, true);
    drawHeld();
    handDraw(handN, true);
  }
  ctx.restore();
  const head = W2(headC);
  const box = Object.assign([x - S * 0.28, y - S * 1.02 + bob, x + S * 0.28, y], { x: x - S * 0.28, y: y - S * 1.02 + bob, w: S * 0.56, h: S * 1.02 - bob });
  if (PROBE.on && !spin) PROBE.items.push({ kind: 'face', fig: figNow, label: String(o.name ?? 'the character'), box: worldBox(ctx, head[0] - r, head[1] - r * 1.05, head[0] + r, head[1] + r * 0.95), alpha: ctx.globalAlpha * clamp(num(o.alpha, 1), 0, 1), body: worldBox(ctx, x - S * 0.15, y - S * 0.98 + bob, x + S * 0.15, y) });
  return {
    head: [head[0], head[1], r],
    top: head[1] - r * 1.1,
    hands: [handN ? W2(handN) : null, handF ? W2(handF) : null],
    hold: holdC ? W2(holdC) : null,
    box,
  };
}

type Paint = (ctx: C, x: number, y: number, w: number, h: number) => void;
const paints = new WeakMap<object, Paint>();
const asPaint = (fn: unknown): Paint => {
  const known = paints.get(fn as object);
  if (known) return known;
  const f = fn as Paint;
  const first = /^(?:async\s*)?(?:function\b[^(]*)?\(?\s*([\w$]+)/.exec(String(fn))?.[1] ?? 'ctx';
  const bare = f.length === 4 && !/^_*(?:ctx|c|g|context|canvas|cv|g2|c2)_*\d*$/i.test(first);
  const made: Paint = bare ? (_, x, y, w, h) => (fn as (x: number, y: number, w: number, h: number) => void)(x, y, w, h) : f;
  paints.set(fn as object, made);
  return made;
};

function inBox(ctx: C, x: number, y: number, w: number, h: number, r: number, fn: unknown) {
  if (typeof fn !== 'function') return;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, r));
  ctx.clip();
  try {
    asPaint(fn)(ctx, x, y, w, h);
  } finally {
    ctx.restore();
  }
}

function glass(ctx: C, x: number, y: number, w: number, h: number, k = 0.12) {
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  const g = ctx.createLinearGradient(x, y, x + w, y + h);
  g.addColorStop(0, `rgba(255,255,255,${k})`);
  g.addColorStop(0.45, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function smoothPath(points: number[][], closed = true): Path2D {
  const pts = points.filter((p) => Array.isArray(p) && p.length >= 2);
  const p = new Path2D();
  if (pts.length < 3) {
    pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
    return p;
  }
  const mid = (a: number[], b: number[]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  if (closed) {
    const m0 = mid(pts[pts.length - 1], pts[0]);
    p.moveTo(m0[0], m0[1]);
    for (let i = 0; i < pts.length; i++) {
      const m = mid(pts[i], pts[(i + 1) % pts.length]);
      p.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    p.closePath();
  } else {
    p.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const m = mid(pts[i], pts[i + 1]);
      p.quadraticCurveTo(pts[i][0], pts[i][1], m[0], m[1]);
    }
    p.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  }
  return p;
}

function shapeOf(shape: unknown, smooth: boolean): { path: Path2D | null; size: number } {
  if (shape instanceof Path2D) return { path: shape, size: 0 };
  if (typeof shape === 'string') {
    const nums = (shape.match(/-?\d*\.?\d+(e-?\d+)?/gi) ?? []).map(Number);
    let w = 0;
    if (nums.length >= 4) {
      const xs = nums.filter((_, i) => i % 2 === 0);
      const ys = nums.filter((_, i) => i % 2 === 1);
      w = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    }
    try {
      return { path: new Path2D(shape), size: w };
    } catch {
      return { path: null, size: 0 };
    }
  }
  if (Array.isArray(shape)) {
    const pts = shape.filter((p) => Array.isArray(p) && p.length >= 2) as number[][];
    if (pts.length < 2) return { path: null, size: 0 };
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    if (smooth) return { path: smoothPath(pts, true), size };
    const p = new Path2D();
    pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
    p.closePath();
    return { path: p, size };
  }
  return { path: null, size: 0 };
}

function toon(ctx: C, shape: unknown, fill: unknown, o: Opts = {}) {
  ctx.save();
  if (o.x !== undefined || o.y !== undefined) ctx.translate(num(o.x, 0), num(o.y, 0));
  if (o.angle) ctx.rotate(num(o.angle, 0));
  if (o.scale !== undefined) {
    const s = o.scale;
    if (Array.isArray(s)) ctx.scale(num(s[0], 1), num(s[1], 1));
    else ctx.scale(num(s, 1), num(s, 1));
  }
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  const color = typeof fill === 'string' || fill instanceof CanvasGradient ? fill : '#cccccc';
  const plainInk = typeof o.outline !== 'string' || o.outline === INK;
  const outline = o.outline === false ? null : plainInk ? (typeof color === 'string' && color.startsWith('#') ? shade(color, -0.5) : 'rgba(40,24,48,0.6)') : (o.outline as string);
  try {
    if (typeof shape === 'function') {
      (shape as (c: C) => void)(ctx);
      ctx.fillStyle = color;
      ctx.fill();
      if (outline) {
        ctx.strokeStyle = outline;
        ctx.lineWidth = num(o.width, 3);
        ctx.lineJoin = 'round';
        ctx.stroke();
      }
      return;
    }
    const { path, size } = shapeOf(shape, o.smooth === true);
    if (!path) return;
    ctx.fillStyle = color;
    ctx.fill(path);
    const d = num(o.depth, Math.max(2, size * 0.07));
    const light = String(o.light ?? 'left');
    const lx = light === 'right' ? 1 : light === 'top' ? 0 : -1;
    const lyy = light === 'bottom' ? 1 : -1;
    const rim = (amount: number, col: string, flip: number) => {
      if (amount <= 0) return;
      ctx.save();
      ctx.clip(path);
      const hole = new Path2D();
      hole.rect(-1e5, -1e5, 2e5, 2e5);
      hole.addPath(path, new DOMMatrix([1, 0, 0, 1, lx * d * flip, lyy * d * flip]));
      ctx.fillStyle = col;
      ctx.globalAlpha *= amount;
      ctx.fill(hole, 'evenodd');
      ctx.restore();
    };
    if (o.shade !== false) rim(num(o.shade, 0.22), '#140a28', 1);
    if (o.highlight !== false) rim(num(o.highlight, 0.18), '#ffffff', -0.45);
    if (outline) {
      ctx.strokeStyle = outline;
      ctx.lineWidth = num(o.width, Math.max(1.5, size * 0.018)) * (plainInk ? 0.6 : 1);
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke(path);
    }
  } finally {
    ctx.restore();
  }
}

function laptop(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const W = Math.max(10, num(w, 500));
  const sh = W * 0.62;
  const open = clamp(num(o.open, 1), 0, 1);
  const body = o.color ?? '#c9ced6';
  const out = o.outline === false ? undefined : o.outline ?? '#20232b';
  const lw = W * 0.005;
  const h = sh * open;
  rect(ctx, x - W / 2, y - h, W, h, shade(body, -0.35), W * 0.03, out, lw);
  if (open > 0.15) {
    const bz = W * 0.03;
    rect(ctx, x - W / 2 + bz, y - h + bz, W - bz * 2, h - bz * 1.6, o.screenColor ?? '#0e1117', W * 0.012);
    inBox(ctx, x - W / 2 + bz, y - h + bz, W - bz * 2, h - bz * 1.6, W * 0.012, o.screen);
    glass(ctx, x - W / 2 + bz, y - h + bz, W - bz * 2, h - bz * 1.6, 0.07);
  }
  polygon(ctx, [[x - W * 0.56, y + W * 0.035], [x + W * 0.56, y + W * 0.035], [x + W * 0.5, y], [x - W * 0.5, y]], body, out, lw);
  rect(ctx, x - W * 0.08, y + W * 0.004, W * 0.16, W * 0.012, shade(body, -0.15), W * 0.006);
  return { screen: [x - W / 2 + W * 0.03, y - h + W * 0.03, W - W * 0.06, h - W * 0.048] };
}

function phone(ctx: C, x: number, y: number, h: number, o: Opts = {}) {
  const Hh = Math.max(10, num(h, 600));
  const W = Hh * 0.49;
  const out = o.outline === false ? undefined : o.outline ?? '#101014';
  ctx.save();
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  rect(ctx, -W / 2, -Hh / 2, W, Hh, o.color ?? '#16161c', W * 0.16, out, Hh * 0.006);
  const bz = W * 0.045;
  rect(ctx, -W / 2 + bz, -Hh / 2 + bz, W - bz * 2, Hh - bz * 2, o.screenColor ?? '#0b0d12', W * 0.12);
  inBox(ctx, -W / 2 + bz, -Hh / 2 + bz, W - bz * 2, Hh - bz * 2, W * 0.12, o.screen);
  rect(ctx, -W * 0.15, -Hh / 2 + bz * 1.8, W * 0.3, W * 0.075, '#000000', W * 0.04);
  glass(ctx, -W / 2, -Hh / 2, W, Hh, 0.06);
  ctx.restore();
  return { screen: [x - W / 2 + bz, y - Hh / 2 + bz, W - bz * 2, Hh - bz * 2] };
}

function screen(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const bz = num(o.bezel, Math.min(w, h) * 0.025);
  const out = o.outline === false ? undefined : o.outline ?? '#0b0b10';
  if (o.stand !== false && o.stand !== undefined) {
    rect(ctx, x + w / 2 - w * 0.03, y + h, w * 0.06, h * 0.18, shade(o.color ?? '#20222a', 0.1), 0, out, w * 0.003);
    rect(ctx, x + w / 2 - w * 0.14, y + h * 1.17, w * 0.28, h * 0.04, o.color ?? '#20222a', h * 0.02, out, w * 0.003);
  }
  if (o.glow) {
    ctx.save();
    ctx.shadowColor = typeof o.glow === 'string' ? o.glow : 'rgba(120,170,255,0.6)';
    ctx.shadowBlur = Math.max(w, h) * 0.08;
    rect(ctx, x, y, w, h, o.color ?? '#20222a', bz);
    ctx.restore();
  }
  rect(ctx, x, y, w, h, o.color ?? '#20222a', bz, out, w * 0.003);
  rect(ctx, x + bz, y + bz, w - bz * 2, h - bz * 2, o.screenColor ?? '#05070b', bz * 0.5);
  inBox(ctx, x + bz, y + bz, w - bz * 2, h - bz * 2, bz * 0.5, o.screen ?? o.content);
  glass(ctx, x + bz, y + bz, w - bz * 2, h - bz * 2, 0.05);
  return { x: x + bz, y: y + bz, w: w - bz * 2, h: h - bz * 2 };
}

function podium(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const W = Math.max(10, num(w, 300));
  const H = W * 1.05;
  const c = o.color ?? '#23262f';
  const out = o.outline === false ? undefined : o.outline ?? '#0c0d12';
  const lw = W * 0.008;
  rect(ctx, x - W * 0.55, y - W * 0.04, W * 1.1, W * 0.06, shade(c, -0.2), W * 0.02, out, lw);
  polygon(ctx, [[x - W * 0.42, y - W * 0.02], [x + W * 0.42, y - W * 0.02], [x + W * 0.5, y - H], [x - W * 0.5, y - H]], c, out, lw);
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(x + W * 0.12, y - W * 0.02);
  ctx.lineTo(x + W * 0.42, y - W * 0.02);
  ctx.lineTo(x + W * 0.5, y - H);
  ctx.lineTo(x + W * 0.16, y - H);
  ctx.closePath();
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fill();
  ctx.restore();
  polygon(ctx, [[x - W * 0.58, y - H], [x + W * 0.58, y - H], [x + W * 0.5, y - H - W * 0.12], [x - W * 0.5, y - H - W * 0.12]], shade(c, 0.15), out, lw);
  if (o.accent) rect(ctx, x - W * 0.46, y - H + W * 0.04, W * 0.92, W * 0.025, o.accent);
  if (typeof o.logo === 'function') (o.logo as (c: C, x: number, y: number, s: number) => void)(ctx, x, y - H * 0.55, W * 0.5);
  else if (o.logo) text(ctx, String(o.logo), x, y - H * 0.55, { size: W * 0.14, color: o.logoColor ?? '#ffffff', weight: 800, maxWidth: W * 0.8 });
  if (o.mic !== false) {
    ctx.strokeStyle = '#3a3d47';
    ctx.lineWidth = W * 0.018;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x + W * 0.15, y - H - W * 0.1);
    ctx.quadraticCurveTo(x + W * 0.1, y - H - W * 0.4, x - W * 0.02, y - H - W * 0.48);
    ctx.stroke();
    ellipse(ctx, x - W * 0.05, y - H - W * 0.5, W * 0.05, W * 0.035, '#15161b', -0.5);
  }
  return { top: y - H - W * 0.12, width: W * 1.16 };
}

function desk(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const W = Math.max(10, num(w, 600));
  const c = o.color ?? '#a36b45';
  const out = o.outline === false ? undefined : o.outline ?? '#2a1d16';
  const lw = W * 0.004;
  const legH = num(o.height, W * 0.42);
  rect(ctx, x - W * 0.45, y, W * 0.035, legH, shade(c, -0.25), 0, out, lw);
  rect(ctx, x + W * 0.415, y, W * 0.035, legH, shade(c, -0.25), 0, out, lw);
  rect(ctx, x - W / 2, y - W * 0.035, W, W * 0.05, c, W * 0.01, out, lw);
  rect(ctx, x - W / 2, y + W * 0.012, W, W * 0.012, shade(c, -0.3));
}


function mic(ctx: C, x: number, y: number, h: number, o: Opts = {}) {
  const Hh = num(h, 400);
  line(ctx, x, y, x, y - Hh, '#2c2f38', Hh * 0.025);
  ellipse(ctx, x, y, Hh * 0.12, Hh * 0.025, '#2c2f38');
  rect(ctx, x - Hh * 0.045, y - Hh * 1.17, Hh * 0.09, Hh * 0.2, o.color ?? '#1b1c22', Hh * 0.045);
  for (let i = 0; i < 4; i++) line(ctx, x - Hh * 0.035, y - Hh * 1.13 + i * Hh * 0.025, x + Hh * 0.035, y - Hh * 1.13 + i * Hh * 0.025, '#5a5e6b', Hh * 0.006);
}

function spotlight(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const color = o.color ?? 'rgba(255,240,210,0.35)';
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, color);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.08, y);
  ctx.lineTo(x + w * 0.08, y);
  ctx.lineTo(x + w / 2, y + h);
  ctx.lineTo(x - w / 2, y + h);
  ctx.closePath();
  ctx.filter = `blur(${Math.max(2, w * 0.04).toFixed(0)}px)`;
  ctx.fill();
  ctx.filter = 'none';
  ellipse(ctx, x, y + h, w / 2, w * 0.08, color);
  ctx.restore();
}

function contact(ctx: C, x: number, y: number, w: number, alpha = 0.3) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, w / 2);
  g.addColorStop(0, `rgba(0,0,0,${clamp(num(alpha, 0.3), 0, 1)})`);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, 0.18);
  ctx.translate(-x, -y);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, w / 2, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function stage(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const accent = o.accent ?? '#4da3ff';
  const wall = o.wall ?? '#07080d';
  const tall = H > W;
  const floorY = num(o.floor, H * (tall ? 0.72 : 0.74));
  sky(ctx, W, H, shade(wall, 0.06), wall);
  const sw = num(o.screenW, W * (tall ? 0.86 : 0.62));
  const shh = sw * 9 / 16;
  const sx = W / 2 - sw / 2;
  const sy = num(o.screenY, tall ? H * 0.1 : H * 0.07);
  ctx.save();
  ctx.shadowColor = accent;
  ctx.shadowBlur = sw * 0.12;
  rect(ctx, sx, sy, sw, shh, '#000000', sw * 0.012);
  ctx.restore();
  rect(ctx, sx, sy, sw, shh, o.screenColor ?? '#05060a', sw * 0.012);
  inBox(ctx, sx, sy, sw, shh, sw * 0.012, o.screen);
  if (o.lights !== false) {
    for (let i = 0; i < 4; i++) {
      const lx = W * (0.12 + i * 0.253);
      spotlight(ctx, lx + Math.sin(t * 0.6 + i * 1.7) * W * 0.03, -H * 0.02, W * 0.34, floorY + H * 0.02, { color: i % 2 ? 'rgba(255,255,255,0.10)' : alpha(accent, 0.14) });
    }
  }
  const fg = ctx.createLinearGradient(0, floorY, 0, H);
  fg.addColorStop(0, o.floorColor ?? '#14161f');
  fg.addColorStop(1, '#040408');
  ctx.fillStyle = fg;
  ctx.fillRect(0, floorY, W, H - floorY);
  ctx.save();
  ctx.globalAlpha = 0.18;
  ctx.beginPath();
  ctx.rect(0, floorY, W, H - floorY);
  ctx.clip();
  ctx.translate(0, floorY * 2);
  ctx.scale(1, -1);
  ctx.filter = `blur(${Math.round(W * 0.006)}px)`;
  rect(ctx, sx, sy, sw, shh, accent, sw * 0.012);
  ctx.restore();
  line(ctx, 0, floorY, W, floorY, alpha(accent, 0.4), Math.max(1, H * 0.002));
  if (o.audience !== false) {
    const n = Math.round(W / (tall ? 90 : 75));
    for (let row = 0; row < 2; row++) {
      for (let i = 0; i <= n; i++) {
        const hx = (i + (row ? 0.5 : 0) + (rand(i * 7 + row) - 0.5) * 0.4) * (W / n);
        const hr = H * (row ? 0.05 : 0.038) * (0.85 + rand(i * 3 + row) * 0.3);
        const hy = H - (row ? hr * 0.45 : hr * 2.1) + Math.sin(t * 2 + i) * hr * 0.03;
        const c = row ? '#000000' : '#07080c';
        circle(ctx, hx, hy, hr, c);
        ellipse(ctx, hx, hy + hr * 1.9, hr * 1.7, hr * 1.2, c);
      }
    }
  }
  return { floorY, screen: { x: sx, y: sy, w: sw, h: shh } };
}

function studio(ctx: C, W: number, H: number, o: Opts = {}) {
  const c = o.color ?? '#2a2f45';
  const floorY = num(o.floor, H * 0.78);
  const g = ctx.createRadialGradient(W / 2, H * 0.4, 0, W / 2, H * 0.4, Math.max(W, H) * 0.8);
  g.addColorStop(0, shade(c, 0.25));
  g.addColorStop(1, shade(c, -0.45));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const f = ctx.createLinearGradient(0, floorY - H * 0.1, 0, H);
  f.addColorStop(0, 'rgba(0,0,0,0)');
  f.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = f;
  ctx.fillRect(0, floorY - H * 0.1, W, H);
  return { floorY };
}

function room(ctx: C, W: number, H: number, o: Opts = {}) {
  const t = num(o.t, 0);
  const wall = o.wall ?? '#f3e9dc';
  const floorC = o.floor ?? '#b9895e';
  const floorY = num(o.floorY, H * 0.74);
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, W, floorY);
  const g = ctx.createLinearGradient(0, 0, 0, floorY);
  g.addColorStop(0, 'rgba(0,0,0,0.08)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, floorY);
  if (o.window !== false) {
    const ww = W * 0.24;
    const wh = H * 0.32;
    const wx = num(o.windowX, W * 0.68);
    const wy = H * 0.14;
    rect(ctx, wx - W * 0.01, wy - W * 0.01, ww + W * 0.02, wh + W * 0.02, '#ffffff', W * 0.006);
    const sk = ctx.createLinearGradient(0, wy, 0, wy + wh);
    const night = o.night === true;
    sk.addColorStop(0, night ? '#0b1033' : '#7ec8ff');
    sk.addColorStop(1, night ? '#2a2366' : '#cdeeff');
    rect(ctx, wx, wy, ww, wh, sk as unknown as string, W * 0.004);
    ctx.save();
    ctx.beginPath();
    ctx.rect(wx, wy, ww, wh);
    ctx.clip();
    if (night) moon(ctx, wx + ww * 0.7, wy + wh * 0.3, ww * 0.09);
    else cloud(ctx, wx + ((t * 12) % (ww * 1.4)) - ww * 0.2, wy + wh * 0.35, ww * 0.35);
    ctx.restore();
    line(ctx, wx + ww / 2, wy, wx + ww / 2, wy + wh, '#ffffff', W * 0.006);
    line(ctx, wx, wy + wh / 2, wx + ww, wy + wh / 2, '#ffffff', W * 0.006);
  }
  if (o.shelf !== false) {
    const sx = W * 0.12;
    const sy = H * 0.3;
    rect(ctx, sx, sy, W * 0.2, H * 0.012, shade(floorC, -0.2), H * 0.004);
    const books = ['#e76f51', '#2a9d8f', '#e9c46a', '#264653', '#f4a261'];
    for (let i = 0; i < 5; i++) rect(ctx, sx + W * 0.01 + i * W * 0.025, sy - H * (0.055 + rand(i) * 0.02), W * 0.02, H * (0.055 + rand(i) * 0.02), books[i], W * 0.002);
  }
  ctx.fillStyle = floorC;
  ctx.fillRect(0, floorY, W, H - floorY);
  ctx.fillStyle = shade(floorC, -0.12);
  for (let i = 0; i < 9; i++) ctx.fillRect(0, floorY + (H - floorY) * (i / 9) ** 1.6, W, Math.max(1, H * 0.002));
  rect(ctx, 0, floorY - H * 0.015, W, H * 0.015, shade(wall, -0.12));
  return { floorY };
}

function gradient(ctx: C, W: number, H: number, colors: unknown, angle = 90) {
  const list = (Array.isArray(colors) && colors.length ? colors : ['#1e1b4b', '#7c3aed']).map(String);
  const a = (num(angle, 90) * Math.PI) / 180;
  const cx = W / 2;
  const cy = H / 2;
  const r = Math.hypot(W, H) / 2;
  const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  list.forEach((c, i) => g.addColorStop(list.length === 1 ? 0 : i / (list.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function blobs(ctx: C, W: number, H: number, t: number, colors: unknown, o: Opts = {}) {
  const list = (Array.isArray(colors) && colors.length ? colors : ['#ff6a14', '#7c3aed', '#06b6d4', '#ec4899']).map(String);
  ctx.save();
  ctx.filter = `blur(${Math.round(Math.min(W, H) * num(o.blur, 0.09))}px)`;
  list.forEach((c, i) => {
    const px = W * (0.5 + 0.38 * Math.sin(t * 0.23 * num(o.speed, 1) + i * 2.1));
    const py = H * (0.5 + 0.34 * Math.cos(t * 0.19 * num(o.speed, 1) + i * 1.3));
    ctx.globalAlpha = num(o.alpha, 0.75);
    circle(ctx, px, py, Math.max(W, H) * (0.22 + 0.06 * Math.sin(t * 0.4 + i)), c);
  });
  ctx.restore();
}

const ICON: Record<string, string> = {
  check: 'M5 12.5l4.5 4.5L19 7.5',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  up: 'M12 19V5M6 11l6-6 6 6',
  down: 'M12 5v14M6 13l6 6 6-6',
  play: 'M8 5.5v13l10.5-6.5z',
  pause: 'M9 6v12M15 6v12',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
  heart: 'M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z',
  bolt: 'M13 3 5 14h6l-1 7 8-11h-6z',
  fire: 'M12 21c-3.9 0-7-2.8-7-6.6 0-3.3 2.4-5.2 3.6-7.6.4 2 1.6 3 2.4 3.4C11 6.6 12.6 4.2 15 3c-.3 2.4.8 4.2 2.2 5.8 1.2 1.4 1.8 3 1.8 4.9C19 17.9 16 21 12 21z',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c.8-4 4-6 8-6s7.2 2 8 6',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20c.6-3.4 3.2-5.2 6.5-5.2s5.9 1.8 6.5 5.2M16 4.3a3.5 3.5 0 0 1 0 6.6M18 14.9c2 .6 3.2 2.3 3.5 5.1',
  chat: 'M4 5h16v11H9l-5 4z',
  mail: 'M3 6h18v12H3zM3 7l9 6 9-6',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4.3-4.3',
  home: 'M3 11l9-7 9 7M5 10v10h14V10M10 20v-6h4v6',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 13a7.4 7.4 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.6 7.6 0 0 0-1.8-1L14.9 3h-4l-.4 2.6a7.6 7.6 0 0 0-1.7 1l-2.4-1-2 3.4L6.6 11a7.4 7.4 0 0 0 0 2l-2.1 1.6 2 3.4 2.4-1c.5.4 1.1.8 1.7 1l.4 2.6h4l.4-2.6c.6-.2 1.2-.6 1.7-1l2.4 1 2-3.4z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  shield: 'M12 3l7 3v5.2c0 4.3-2.9 7.9-7 9.8-4.1-1.9-7-5.5-7-9.8V6z',
  globe: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  chart: 'M4 20V4M4 20h16M8 16v-4M12 16V8M16 16v-6',
  trend: 'M3 17l6-6 4 4 8-8M15 7h6v6',
  money: 'M12 3v18M16.5 7.5c0-1.7-2-3-4.5-3s-4.5 1.3-4.5 3 2 2.6 4.5 3 4.5 1.4 4.5 3.2-2 3-4.5 3-4.5-1.3-4.5-3',
  cart: 'M3 4h2l2.4 11h10.4L20 7H6.3M9 20h.01M17 20h.01',
  gift: 'M4 10h16v10H4zM3 7h18v3H3zM12 7v13M12 7c-1-3-5-4-5-1.5S12 7 12 7zm0 0c1-3 5-4 5-1.5S12 7 12 7z',
  trophy: 'M8 4h8v5a4 4 0 0 1-8 0zM8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M9 17h6v4H9z',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 12h.01',
  rocket: 'M12 3c3.5 2 5 5.5 5 9l-2 4H9l-2-4c0-3.5 1.5-7 5-9zM12 9.5h.01M9 16l-3 3M15 16l3 3M10 20h4',
  bulb: 'M9 18h6M10 21h4M12 3a6 6 0 0 0-3.5 10.9c.6.5 1 1.2 1 2.1h5c0-.9.4-1.6 1-2.1A6 6 0 0 0 12 3z',
  brain: 'M12 5.6c-.5-1-1.4-1.6-2.5-1.6a2.9 2.9 0 0 0-3 2.7 3.1 3.1 0 0 0-2.6 5.3 3.1 3.1 0 0 0 2.6 5.3 2.9 2.9 0 0 0 3 2.7c1.1 0 2-.6 2.5-1.6M12 5.6c.5 -1 1.4 -1.6 2.5 -1.6a2.9 2.9 0 0 1 3 2.7 3.1 3.1 0 0 1 2.6 5.3 3.1 3.1 0 0 1 -2.6 5.3 2.9 2.9 0 0 1 -3 2.7c-1.1 0 -2 -.6 -2.5 -1.6M12 5.6v12.8M6.1 6.8c1.1-.1 2.2.4 2.9 1.4M6.1 17.2c1.1.1 2.2-.4 2.9-1.4M17.9 6.8c-1.1 -.1 -2.2 .4 -2.9 1.4M17.9 17.2c-1.1 .1 -2.2 -.4 -2.9 -1.4',
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
  cpu: 'M7 7h10v10H7zM9.5 9.5h5v5h-5zM9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3',
  phone: 'M7 3h10v18H7zM11 18h2',
  laptop: 'M5 5h14v10H5zM3 19h18l-2-4H5z',
  camera: 'M4 7h4l2-2h4l2 2h4v12H4zM12 16a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  image: 'M4 5h16v14H4zM4 16l5-5 4 4 3-3 4 4M15.5 9h.01',
  video: 'M3 6h13v12H3zM16 10l5-3v10l-5-3',
  music: 'M9 18V5l11-2v13M9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0zM20 16a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
  mic: 'M12 3a3 3 0 0 0-3 3v6a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3',
  sun: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
  moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z',
  cloud: 'M7 18a4.5 4.5 0 0 1-.6-9A6 6 0 0 1 18 9.5a4.3 4.3 0 0 1-.5 8.5z',
  drop: 'M12 3s6 6.5 6 11a6 6 0 0 1-12 0c0-4.5 6-11 6-11z',
  leaf: 'M5 19c0-9 6-14 15-14 0 9-5 15-14 15zM5 19l8-8',
  pin: 'M12 21s7-6.2 7-11.5a7 7 0 0 0-14 0C5 14.8 12 21 12 21zM12 12a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
  plane: 'M21 15.5l-8-4.5V5a1.5 1.5 0 0 0-3 0v6l-8 4.5V17l8-2.5v4.5l-2 1.5V22l3.5-1 3.5 1v-1.5l-2-1.5v-4.5l8 2.5z',
  car: 'M5 16h14M3 16v-3l2-5h14l2 5v3M7 16a2 2 0 1 0 0 .1M17 16a2 2 0 1 0 0 .1',
  alert: 'M12 3 2 20h20zM12 10v4M12 17h.01',
  info: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v6M12 7.5h.01',
  question: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01',
  thumb: 'M7 11v9H4v-9zM7 11l4-8c1.7 0 2.5 1.2 2.2 2.8L12.6 9H19a2 2 0 0 1 2 2.3l-1.2 7A2 2 0 0 1 17.8 20H7',
  eye: 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12zM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z',
  key: 'M14 10a4 4 0 1 1-1.2-2.8L21 7v3h-2v2h-2v2h-3',
  wifi: 'M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01',
  battery: 'M3 8h15v8H3zM21 11v2M5 10h6v4H5z',
  smile: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8.5 14a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01',
  book: 'M4 5a2 2 0 0 1 2-2h14v16H6a2 2 0 0 0-2 2zM4 19V5',
  flag: 'M5 21V4M5 4h12l-2 4 2 4H5',
  medal: 'M8 3l4 6 4-6M12 21a5 5 0 1 0 0-10 5 5 0 0 0 0 10z',
  spark: 'M12 3l1.8 5.4L19 10l-5.2 1.6L12 17l-1.8-5.4L5 10l5.2-1.6z',
};

function icon(ctx: C, name: string, x: number, y: number, size: number, o: Opts = {}) {
  const d = ICON[String(name)] ?? ICON.spark;
  const s = num(size, 64) / 24;
  ctx.save();
  ctx.translate(x - 12 * s, y - 12 * s);
  ctx.scale(s, s);
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  const p = new Path2D(d);
  if (o.fill) {
    ctx.fillStyle = o.fill;
    ctx.fill(p);
  }
  ctx.strokeStyle = o.color ?? '#ffffff';
  ctx.lineWidth = num(o.width, 2);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(p);
  ctx.restore();
}

function badge(ctx: C, x: number, y: number, r: number, o: Opts = {}) {
  const k = clamp(num(o.k, 1), 0, 1);
  const s = easeBack(k);
  if (s <= 0.001) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  if (o.glow) {
    ctx.shadowColor = o.color ?? '#ff6a14';
    ctx.shadowBlur = r * 0.8;
  }
  circle(ctx, 0, 0, r, o.color ?? '#ff6a14', o.ring ?? undefined, r * 0.08);
  ctx.shadowBlur = 0;
  if (o.icon) icon(ctx, String(o.icon), 0, 0, r * 1.05, { color: o.fg ?? '#ffffff', width: 2.2 });
  else if (o.text !== undefined) text(ctx, String(o.text), 0, r * 0.04, { size: r * 1.0, color: o.fg ?? '#ffffff', weight: 900 });
  ctx.restore();
}

function card(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const r = num(o.radius, Math.min(w, h) * 0.08);
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  if (o.shadow !== false) {
    ctx.shadowColor = 'rgba(0,0,0,0.35)';
    ctx.shadowBlur = Math.min(w, h) * 0.12;
    ctx.shadowOffsetY = Math.min(w, h) * 0.04;
  }
  rect(ctx, x, y, w, h, o.color ?? (o.glass ? 'rgba(255,255,255,0.10)' : '#1b1d26'), r);
  ctx.shadowColor = 'transparent';
  if (o.glass || o.border) rect(ctx, x, y, w, h, undefined, r, o.border ?? 'rgba(255,255,255,0.22)', Math.max(1, Math.min(w, h) * 0.006));
  if (o.accent) rect(ctx, x, y + r, Math.max(3, w * 0.012), h - r * 2, o.accent, 2);
  const pad = num(o.pad, Math.min(w, h) * 0.12);
  let cx = x + pad;
  if (o.icon) {
    const isz = Math.min(h - pad * 2, w * 0.22);
    badge(ctx, cx + isz / 2, y + h / 2, isz / 2, { icon: o.icon, color: o.iconColor ?? o.accent ?? '#ff6a14' });
    cx += isz + pad * 0.7;
  }
  const tw = x + w - pad - cx;
  if (o.title) text(ctx, String(o.title), cx, y + (o.body ? h * 0.38 : h / 2), { size: num(o.size, h * 0.2), color: o.titleColor ?? '#ffffff', weight: 800, align: 'left', maxWidth: tw });
  if (o.body) text(ctx, String(o.body), cx, y + h * 0.66, { size: num(o.size, h * 0.2) * 0.68, color: o.bodyColor ?? 'rgba(255,255,255,0.72)', weight: 500, align: 'left', maxWidth: tw });
  ctx.restore();
  return { x, y, w, h };
}

function wordsOf(ctx: C, str: string, maxW: number): string[][] {
  const out: string[][] = [];
  for (const para of str.split('\n')) {
    let cur: string[] = [];
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = [...cur, w];
      if (cur.length && maxW > 0 && ctx.measureText(next.join(' ')).width > maxW) {
        out.push(cur);
        cur = [w];
      } else cur = next;
    }
    out.push(cur);
  }
  return out;
}

function title(ctx: C, str: unknown, x: number, y: number, o: Opts = {}): Record<string, number> {
  let size = num(o.size, 96);
  const k = clamp(num(o.k, 1), 0, 1);
  const style = String(o.style ?? 'rise');
  const weight = o.weight ?? 800;
  ctx.save();
  const own = o.style === 'own';
  ctx.font = `${weight} ${size}px ${fontOf(o.font)}`;
  if (own) ctx.letterSpacing = `${OWN_TRACK * size}px`;
  const s = o.upper ? String(str ?? '').toUpperCase() : String(str ?? '');
  const tm = ctx.getTransform();
  const room = (ctx.canvas.width * 0.92) / (Math.hypot(tm.a, tm.b) || 1);
  const most = Math.min(num(o.maxWidth, 0) || room, room);
  const widest = Math.max(1, ...s.split(/\s+/).map((w) => ctx.measureText(w).width));
  if (widest > most) {
    size *= most / widest;
    ctx.font = `${weight} ${size}px ${fontOf(o.font)}`;
  }
  const lines = wordsOf(ctx, s, most);
  const lh = size * num(o.lineHeight, 1.08);
  const align = String(o.align ?? 'center');
  let color = o.color ?? '#ffffff';
  const accent = o.accent ?? '#ffd23f';
  const marks = new Set((Array.isArray(o.highlight) ? o.highlight : o.highlight ? [o.highlight] : []).map((w: unknown) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
  const space = ctx.measureText(' ').width;
  type Wd = { w: string; x: number; y: number; width: number; i: number; line: number };
  const words: Wd[] = [];
  let maxLine = 0;
  const top = y - ((lines.length - 1) * lh) / 2;
  lines.forEach((ln, li) => {
    const widths = ln.map((w) => ctx.measureText(w).width);
    const lw = widths.reduce((a, b) => a + b, 0) + space * Math.max(0, ln.length - 1);
    maxLine = Math.max(maxLine, lw);
    let cx = align === 'left' ? x : align === 'right' ? x - lw : x - lw / 2;
    ln.forEach((w, i) => {
      words.push({ w, x: cx, y: top + li * lh, width: widths[i], i: words.length, line: li });
      cx += widths[i] + space;
    });
  });
  const n = Math.max(1, words.length);
  const x0 = align === 'left' ? x : align === 'right' ? x - maxLine : x - maxLine / 2;
  const box = { x: x0, y: top - size * 0.6, w: maxLine, h: lines.length * lh + size * 0.2 };
  const mark = titleKey(ctx, s, x, y);
  placeTitle(ctx, mark, [box.x, box.y, box.x + box.w, box.y + box.h], k, o.low === true);
  if (!o.box && !o.outline && k > 0.3) color = readable(ctx, mark, [box.x, box.y, box.x + box.w, box.y + box.h], String(color));
  if (!tasting && !o.outline && !o.box && RIMS.has(mark)) o = { ...o, outline: RIMS.get(mark), outlineWidth: size * 0.13 };
  if (o.box) {
    const pad = size * 0.32;
    ctx.save();
    ctx.globalAlpha *= Math.min(1, k * 3);
    rect(ctx, box.x - pad, box.y - pad * 0.4, box.w * (style === 'wipe' ? easeOut(k) : 1) + pad * 2, box.h + pad * 0.8, typeof o.box === 'string' ? o.box : 'rgba(0,0,0,0.55)', size * 0.22);
    ctx.restore();
  }
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const total = words.reduce((a, w) => a + w.w.length, 0);
  let typed = Math.floor(k * total + 1e-6);
  if (own) {
    if (SHADED.has(mark)) ownBand(ctx, box.y + box.h / 2, Math.max(size, box.h * 0.6), Math.min(1, k * 2.5));
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
    const step = 0.55 / n;
    for (const wd of words) ownWord(ctx, wd.w, wd.x, wd.y, wd.width, size, seg(k, wd.i * step, wd.i * step + 0.45), String(color), marks.has(wd.w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
    ctx.restore();
    return box;
  }
  const stagger = style === 'words' || style === 'rise' || style === 'slide' || style === 'drop' ? 0.65 / n : 0;
  const whole = style === 'pop' ? easeBack(k) : style === 'stamp' ? 1 + (1 - easeOut(k)) * 1.4 : 1;
  if (whole !== 1) {
    const cx = box.x + box.w / 2;
    const cy = y;
    ctx.translate(cx, cy);
    ctx.scale(whole, whole);
    ctx.translate(-cx, -cy);
  }
  if (style === 'fade' || style === 'stamp') ctx.globalAlpha *= Math.min(1, k * 2.5);
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  for (const wd of words) {
    let str2 = wd.w;
    if (style === 'type') {
      if (typed <= 0) break;
      str2 = wd.w.slice(0, typed);
      typed -= wd.w.length;
    }
    const p = stagger ? easeOut(seg(k, wd.i * stagger, wd.i * stagger + 0.35)) : style === 'type' ? 1 : k > 0 ? 1 : 0;
    if (p <= 0.001) continue;
    const key = wd.w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
    const hot = marks.has(key);
    ctx.save();
    let dx = 0;
    let dy = 0;
    if (style === 'rise') {
      ctx.beginPath();
      ctx.rect(wd.x - size, wd.y - lh * 0.62, wd.width + size * 2, lh * 1.24);
      ctx.clip();
      dy = (1 - p) * lh;
    } else if (style === 'drop') {
      dy = -(1 - p) * lh * 1.2;
      ctx.globalAlpha *= p;
    } else if (style === 'slide') {
      dx = -(1 - p) * size * 1.5;
      ctx.globalAlpha *= p;
    } else if (style === 'words') {
      const sc = easeBack(p);
      const cx = wd.x + wd.width / 2;
      ctx.translate(cx, wd.y);
      ctx.scale(sc, sc);
      ctx.translate(-cx, -wd.y);
      ctx.globalAlpha *= Math.min(1, p * 2);
    } else if (style === 'glitch') {
      const j = (1 - k) * size * 0.12;
      ctx.globalAlpha *= Math.min(1, k * 3);
      if (j > 0.5) {
        ctx.fillStyle = 'rgba(255,0,90,0.7)';
        ctx.fillText(str2, wd.x + j * Math.sin(k * 40 + wd.i), wd.y);
        ctx.fillStyle = 'rgba(0,220,255,0.7)';
        ctx.fillText(str2, wd.x - j * Math.cos(k * 37 + wd.i), wd.y);
      }
    }
    if (hot && o.marker) {
      const mw = (wd.width + size * 0.2) * easeOut(seg(p, 0.2, 1));
      rect(ctx, wd.x - size * 0.1 + dx, wd.y - size * 0.42 + dy, mw, size * 0.84, typeof o.marker === 'string' ? o.marker : accent, size * 0.12);
    }
    if (o.shadow) {
      ctx.shadowColor = typeof o.shadow === 'string' ? o.shadow : 'rgba(0,0,0,0.55)';
      ctx.shadowBlur = size * 0.18;
      ctx.shadowOffsetY = size * 0.05;
    }
    if (!o.shadow && !o.outline && !o.box && !(hot && o.marker) && style !== 'glitch') {
      const c = parseColor(hot ? accent : color);
      const light = c ? (0.3 * c[0] + 0.6 * c[1] + 0.1 * c[2]) / 255 : 1;
      ctx.shadowColor = light > 0.55 ? 'rgba(24,10,44,0.55)' : 'rgba(255,250,236,0.8)';
      ctx.shadowBlur = size * 0.3;
    }
    if (o.outline) {
      ctx.strokeStyle = typeof o.outline === 'string' ? o.outline : '#000000';
      ctx.lineWidth = num(o.outlineWidth, size * 0.16);
      ctx.strokeText(str2, wd.x + dx, wd.y + dy);
      ctx.shadowColor = 'transparent';
    }
    ctx.fillStyle = hot ? (o.marker ? o.markerText ?? '#111111' : accent) : color;
    ctx.fillText(str2, wd.x + dx, wd.y + dy);
    ctx.restore();
  }
  if (style === 'type' && k < 1 && Math.floor(num(o.t, k * 8) * 2.5) % 2 === 0) {
    const last = words[Math.min(words.length - 1, Math.max(0, words.findIndex((_, i) => words.slice(0, i + 1).reduce((a, w) => a + w.w.length, 0) >= Math.floor(k * total))))];
    if (last) {
      const done = Math.floor(k * total) - words.slice(0, last.i).reduce((a, w) => a + w.w.length, 0);
      const cw = ctx.measureText(last.w.slice(0, Math.max(0, done))).width;
      rect(ctx, last.x + cw + size * 0.04, last.y - size * 0.4, size * 0.07, size * 0.8, accent);
    }
  }
  ctx.restore();
  return box;
}

function line_(ctx: C, str: unknown, x: number, y: number, o: Opts = {}): Record<string, number> {
  const low = o.top !== true;
  if (o.custom === true) return title(ctx, str, x, y, { ...o, low });
  const m = ctx.getTransform();
  const z = Math.hypot(m.a, m.b) || 1;
  const w = ctx.canvas.width / z;
  const h = ctx.canvas.height / z;
  const tall = h > w;
  const size = clamp(num(o.size, 0) || h * (tall ? 0.044 : 0.06), h * (tall ? 0.036 : 0.05), h * (tall ? 0.066 : 0.095));
  return title(ctx, str, x, y, { size, k: o.k, align: o.align, maxWidth: o.maxWidth ?? w * 0.86, highlight: o.highlight, alpha: o.alpha, lineHeight: 1.12, font: 'own', weight: 400, style: 'own', color: OWN, low });
}

function captions(ctx: C, W: number, H: number, t: number, lines: unknown, o: Opts = {}) {
  const src = lines && typeof lines === 'object' && !Array.isArray(lines) && Array.isArray((lines as Opts).lines) ? ((lines as Opts).lines as unknown[]) : Array.isArray(lines) ? (lines as unknown[]) : [];
  const norm = src.filter((l) => Array.isArray(l) && l.length >= 2) as unknown[][];
  const list = norm.map((l, i) => (typeof l[1] === 'number' ? [num(l[0], 0), num(l[1], 0), String(l[2] ?? '')] : [num(l[0], 0), i + 1 < norm.length ? num(norm[i + 1][0], 0) - 0.05 : num(l[0], 0) + Math.max(1.5, String(l[1]).split(/\s+/).length * 0.38), String(l[1] ?? '')])) as [number, number, string][];
  const tim = lines && typeof lines === 'object' && !Array.isArray(lines) && Array.isArray((lines as Opts).timing) ? ((lines as Opts).timing as unknown[][]) : null;
  const own = o.custom !== true;
  const per = Math.max(1, Math.round(own ? (H > W ? 4 : 6) : num(o.words, 3)));
  let startAt: (n: number) => number = () => 0;
  let words: string[];
  let wi: number;
  let pageStart: number;
  if (tim && tim.length) {
    const cur = tim.find((l) => t >= num(l[0], 0) && t < num(l[1], 0) + 0.3);
    if (!cur) return;
    words = String(cur[2] ?? '').split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const wt = (Array.isArray(cur[3]) ? cur[3] : []) as unknown[][];
    const startOf = (n: number) => num(wt[clamp(n, 0, wt.length - 1)]?.[1], num(cur[0], 0));
    let k = 0;
    for (let n = 0; n < wt.length; n++) if (t >= startOf(n) - 0.04) k = n;
    const toShown = (n: number) => (wt.length === words.length || !wt.length ? n : Math.floor((n / wt.length) * words.length));
    const toSpoken = (n: number) => (wt.length === words.length || !wt.length ? n : Math.floor((n / words.length) * wt.length));
    wi = clamp(wt.length ? toShown(k) : Math.floor(((t - num(cur[0], 0)) / Math.max(0.1, num(cur[1], 0) - num(cur[0], 0))) * words.length), 0, words.length - 1);
    pageStart = wt.length ? startOf(toSpoken(Math.floor(wi / per) * per)) : num(cur[0], 0);
    const each = Math.max(0.1, num(cur[1], 0) - num(cur[0], 0)) / words.length;
    startAt = (n) => (wt.length ? startOf(toSpoken(n)) : num(cur[0], 0) + n * each);
  } else {
    const cur = list.find((l) => t >= num(l[0], 0) && t < num(l[1], 0));
    if (!cur) return;
    const [a, b, str] = cur;
    words = String(str).split(/\s+/).filter(Boolean);
    if (!words.length) return;
    const span = (b - a) / words.length;
    wi = clamp(Math.floor((t - a) / span), 0, words.length - 1);
    pageStart = a + Math.floor(wi / per) * per * span;
    startAt = (n) => a + n * span;
  }
  const page = Math.floor(wi / per);
  const shown = words.slice(page * per, page * per + per);
  if (own) {
    let z = H * (H > W ? 0.044 : 0.06);
    const y = H * (H > W ? 0.775 : 0.91);
    const most = W * (H > W ? 0.86 : 0.78);
    ctx.save();
    const set = () => {
      ctx.font = `400 ${z}px ${fontOf('own')}`;
      ctx.letterSpacing = `${OWN_TRACK * z}px`;
      const gap = z * 0.265;
      const ws = shown.map((w) => ctx.measureText(w).width);
      return { gap, ws, all: ws.reduce((a, b) => a + b, 0) + gap * (ws.length - 1) };
    };
    let m = set();
    if (m.all > most) {
      z *= most / m.all;
      m = set();
    }
    let x = W / 2 - m.all / 2;
    const box: Area = [x, y - z * 0.6, x + m.all, y + z * 0.6];
    if (PROBE.on) PROBE.items.push({ kind: 'sign', label: 'captions', box: worldBox(ctx, ...box), alpha: 1 });
    const mark = `${shotNow}|captions`;
    const ink = readable(ctx, mark, box, OWN);
    if (SHADED.has(mark)) ownBand(ctx, y, z, 1);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    const loud = (Array.isArray(o.highlight) ? o.highlight : o.highlight ? [o.highlight] : []).map((w: unknown) => String(w).toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''));
    shown.forEach((w, i) => {
      ownWord(ctx, w, x, y, m.ws[i], z, (t - startAt(page * per + i) + 0.05) / 0.3, ink, loud.includes(w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')));
      x += m.ws[i] + m.gap;
    });
    ctx.restore();
    return;
  }

  const size = num(o.size, Math.min(W, H) * (H > W ? 0.085 : 0.07));
  const yy = num(o.y, H * (H > W ? 0.68 : 0.82));
  const accent = o.accent ?? '#ffe14d';
  const upper = o.upper !== false;
  ctx.save();
  ctx.font = `${o.weight ?? 900} ${size}px ${fontOf(o.font)}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.lineJoin = 'round';
  const txt = shown.map((w) => (upper ? w.toUpperCase() : w));
  const sp = ctx.measureText(' ').width + size * 0.13;
  const ws = txt.map((w) => ctx.measureText(w).width);
  const maxW = W * 0.86;
  const rows: number[][] = [[]];
  let rw = 0;
  ws.forEach((w, i) => {
    if (rows[rows.length - 1].length && rw + sp + w > maxW) {
      rows.push([]);
      rw = 0;
    }
    rows[rows.length - 1].push(i);
    rw += (rw ? sp : 0) + w;
  });
  const pop = easeBack(seg(t, pageStart, pageStart + 0.12));
  rows.forEach((row, ri) => {
    const width = row.reduce((s2, i) => s2 + ws[i], 0) + sp * (row.length - 1);
    let cx = W / 2 - width / 2;
    const cy = yy + (ri - (rows.length - 1) / 2) * size * 1.15;
    for (const i of row) {
      const gi = page * per + i;
      const active = gi === wi;
      ctx.save();
      const sc = (active ? 1.1 : 1) * (0.85 + 0.15 * pop);
      ctx.translate(cx + ws[i] / 2, cy);
      ctx.scale(sc, sc);
      ctx.translate(-(cx + ws[i] / 2), -cy);
      if (o.style === 'box' && active) rect(ctx, cx - size * 0.12, cy - size * 0.58, ws[i] + size * 0.24, size * 1.16, accent, size * 0.18);
      ctx.strokeStyle = o.outline ?? '#000000';
      ctx.lineWidth = size * 0.2;
      if (o.style !== 'box') ctx.strokeText(txt[i], cx, cy);
      ctx.fillStyle = active ? (o.style === 'box' ? '#000000' : accent) : o.color ?? '#ffffff';
      ctx.fillText(txt[i], cx, cy);
      ctx.restore();
      cx += ws[i] + sp;
    }
  });
  ctx.restore();
}

function counter(ctx: C, x: number, y: number, from: number, to: number, k: number, o: Opts = {}) {
  const v = lerp(num(from, 0), num(to, 0), easeOut(clamp(num(k, 1), 0, 1)));
  const d = Math.max(0, Math.round(num(o.decimals, 0)));
  const str = `${o.prefix ?? ''}${o.compact ? compact(v) : fmtNum(v, d)}${o.suffix ?? ''}`;
  const c = parseColor(String(o.color ?? '#ffffff'));
  const light = c ? (0.3 * c[0] + 0.6 * c[1] + 0.1 * c[2]) / 255 > 0.55 : true;
  const size = num(o.size, 120);
  ctx.save();
  ctx.font = `${o.weight ?? 800} ${size}px ${fontOf(o.font ?? 'display')}`;
  const w = Math.max(ctx.measureText(str).width, ctx.measureText(`${o.prefix ?? ''}${o.compact ? compact(num(to, 0)) : fmtNum(num(to, 0), d)}${o.suffix ?? ''}`).width);
  const x0 = o.align === 'left' ? x : o.align === 'right' ? x - w : x - w / 2;
  placeTitle(ctx, titleKey(ctx, `#${to}${o.suffix ?? ''}`, x, y), [x0, y - size * 0.6, x0 + w, y + size * 0.6], 1);
  const r = text(ctx, str, x, y, { size, color: o.color ?? '#ffffff', weight: o.weight ?? 800, font: o.font ?? 'display', align: o.align, shadow: o.shadow ?? (light ? 'rgba(24,10,44,0.5)' : 'rgba(255,250,236,0.8)'), stroke: o.outline });
  ctx.restore();
  return r;
}

function lowerThird(ctx: C, x: number, y: number, k: number, name: string, sub: string, o: Opts = {}) {
  const size = num(o.size, 46);
  const p = easeOut(clamp(num(k, 1), 0, 1));
  ctx.save();
  ctx.font = `800 ${size}px ${FONT}`;
  const w = Math.max(ctx.measureText(String(name ?? '')).width, ctx.measureText(String(sub ?? '')).width * 0.62) + size * 1.2;
  ctx.beginPath();
  ctx.rect(x, y - size * 1.1, w * p + size * 0.3, size * 2.4);
  ctx.clip();
  rect(ctx, x, y - size * 0.95, size * 0.16, size * 2.1, o.accent ?? '#ff6a14');
  rect(ctx, x + size * 0.16, y - size * 0.95, w, size * 1.2, o.color ?? 'rgba(10,10,16,0.82)');
  text(ctx, String(name ?? ''), x + size * 0.5, y - size * 0.35, { size, color: '#ffffff', weight: 800, align: 'left' });
  if (sub) {
    rect(ctx, x + size * 0.16, y + size * 0.25, w * 0.8, size * 0.9, o.subColor ?? 'rgba(255,255,255,0.92)');
    text(ctx, String(sub), x + size * 0.5, y + size * 0.7, { size: size * 0.6, color: '#111111', weight: 700, align: 'left' });
  }
  ctx.restore();
}

function steps(ctx: C, x: number, y: number, w: number, items: unknown, k: number, o: Opts = {}) {
  const list = (Array.isArray(items) ? items : []).map((s) => (typeof s === 'string' ? { text: s } : (s as Opts)));
  const n = Math.max(1, list.length);
  const gap = num(o.gap, w * 0.17);
  const size = num(o.size, w * 0.055);
  const accent = o.accent ?? '#ff6a14';
  const active = num(o.active, -1);
  list.forEach((s, i) => {
    const p = easeOut(seg(clamp(num(k, 1), 0, 1), (i / n) * 0.8, (i / n) * 0.8 + 0.3));
    if (p <= 0) return;
    const yy = y + i * gap;
    ctx.save();
    ctx.globalAlpha *= p * (active >= 0 && active !== i ? 0.45 : 1);
    ctx.translate((1 - p) * -w * 0.08, 0);
    badge(ctx, x + size * 0.9, yy, size * 0.9, { k: p, text: s.icon ? undefined : String(i + 1), icon: s.icon, color: active === i ? accent : o.badgeColor ?? accent });
    text(ctx, String(s.text ?? ''), x + size * 2.3, yy - (s.sub ? size * 0.35 : 0), { size, color: o.color ?? '#ffffff', weight: 800, align: 'left', maxWidth: w - size * 2.5 });
    if (s.sub) text(ctx, String(s.sub), x + size * 2.3, yy + size * 0.55, { size: size * 0.62, color: o.subColor ?? 'rgba(255,255,255,0.7)', weight: 500, align: 'left', maxWidth: w - size * 2.5 });
    ctx.restore();
  });
}

function callout(ctx: C, tx: number, ty: number, x: number, y: number, label: string, k: number, o: Opts = {}) {
  const p = clamp(num(k, 1), 0, 1);
  if (p <= 0) return;
  const color = o.color ?? '#ffffff';
  const size = num(o.size, 40);
  const lp = easeOut(seg(p, 0, 0.6));
  ctx.font = `800 ${size}px ${fontOf('display')}`;
  const lw = Math.min(ctx.measureText(String(label)).width, num(o.maxWidth, size * 9)) + size;
  const toRight = x >= tx;
  const pull = pullIn(ctx, toRight ? x : x - lw, y - size, toRight ? x + lw : x, y + size);
  x += pull[0];
  y += pull[1];
  circle(ctx, tx, ty, size * 0.22 * easeBack(seg(p, 0, 0.3)), color);
  ctx.save();
  ctx.globalAlpha *= 0.5 * (1 - seg(p, 0.3, 1));
  circle(ctx, tx, ty, size * (0.3 + seg(p, 0, 1) * 0.8), undefined, color, size * 0.06);
  ctx.restore();
  const mx = lerp(tx, x, lp);
  const my = lerp(ty, y, lp);
  line(ctx, tx, ty, mx, my, color, size * 0.07);
  const tp = easeOut(seg(p, 0.5, 1));
  if (tp > 0) {
    ctx.save();
    ctx.globalAlpha *= tp;
    const right = toRight;
    const b = title(ctx, label, x + (right ? size * 0.3 : -size * 0.3), y, { size, color: o.textColor ?? color, weight: 800, align: right ? 'left' : 'right', k: tp, style: 'fade', box: o.box ?? 'rgba(0,0,0,0.6)', maxWidth: num(o.maxWidth, size * 9) });
    ctx.restore();
    return b;
  }
  return null;
}

function connector(ctx: C, x1: number, y1: number, x2: number, y2: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 1), 0, 1);
  const bend = num(o.bend, 0.25);
  const mx = (x1 + x2) / 2 - (y2 - y1) * bend;
  const my = (y1 + y2) / 2 + (x2 - x1) * bend;
  const pts: number[][] = [];
  for (let i = 0; i <= 40; i++) {
    const u = (i / 40) * p;
    pts.push([(1 - u) * (1 - u) * x1 + 2 * (1 - u) * u * mx + u * u * x2, (1 - u) * (1 - u) * y1 + 2 * (1 - u) * u * my + u * u * y2]);
  }
  ctx.save();
  if (o.dash) ctx.setLineDash(Array.isArray(o.dash) ? o.dash : [num(o.width, 6) * 2.2, num(o.width, 6) * 1.6]);
  ctx.beginPath();
  pts.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
  ctx.strokeStyle = o.color ?? '#ffffff';
  ctx.lineWidth = num(o.width, 6);
  ctx.lineCap = 'round';
  ctx.stroke();
  ctx.setLineDash([]);
  if (p > 0.05 && o.head !== false) {
    const a = pts[pts.length - 1];
    const b = pts[pts.length - 3] ?? pts[0];
    const ang = Math.atan2(a[1] - b[1], a[0] - b[0]);
    const s = num(o.width, 6) * 3;
    polygon(ctx, [[a[0] + Math.cos(ang) * s * 0.5, a[1] + Math.sin(ang) * s * 0.5], [a[0] - Math.cos(ang - 0.55) * s, a[1] - Math.sin(ang - 0.55) * s], [a[0] - Math.cos(ang + 0.55) * s, a[1] - Math.sin(ang + 0.55) * s]], o.color ?? '#ffffff');
  }
  ctx.restore();
}

function split(ctx: C, W: number, H: number, k: number, left: unknown, right: unknown, o: Opts = {}) {
  const p = easeOut(clamp(num(k, 1), 0, 1));
  const vert = H > W && o.vertical !== false;
  const half = (vert ? H : W) / 2;
  const cut = half * p;
  const side = (fn: unknown, x: number, y: number, w: number, h: number) => {
    if (typeof fn !== 'function') return;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, w, h);
    ctx.clip();
    try {
      asPaint(fn)(ctx, x, y, w, h);
    } finally {
      ctx.restore();
    }
  };
  if (vert) {
    side(left, 0, half - cut, W, half);
    side(right, 0, half, W, cut);
  } else {
    side(left, half - cut, 0, half, H);
    side(right, half, 0, cut, H);
  }
  if (o.divider !== false) {
    ctx.save();
    ctx.fillStyle = o.color ?? '#ffffff';
    if (vert) ctx.fillRect(0, half - 3, W * p, 6);
    else ctx.fillRect(half - 3, 0, 6, H * p);
    ctx.restore();
  }
  if (o.vs) badge(ctx, W / 2, H / 2, Math.min(W, H) * 0.07, { k: seg(num(k, 1), 0.5, 1), text: String(o.vs), color: o.vsColor ?? '#ff3b5c' });
}

function appWindow(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}, content?: unknown) {
  const dark = o.dark !== false;
  const r = num(o.radius, Math.min(w, h) * 0.035);
  const bar = num(o.bar, Math.max(28, h * 0.075));
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  if (o.shadow !== false) {
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = Math.min(w, h) * 0.08;
    ctx.shadowOffsetY = Math.min(w, h) * 0.03;
  }
  rect(ctx, x, y, w, h, o.color ?? (dark ? '#14151b' : '#ffffff'), r);
  ctx.shadowColor = 'transparent';
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();
  ctx.fillStyle = o.barColor ?? (dark ? '#1f2029' : '#ececf0');
  ctx.fillRect(x, y, w, bar);
  ctx.restore();
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => circle(ctx, x + bar * (0.55 + i * 0.45), y + bar / 2, bar * 0.14, c));
  if (o.url !== undefined) {
    rect(ctx, x + w * 0.22, y + bar * 0.2, w * 0.56, bar * 0.6, dark ? '#2a2b36' : '#ffffff', bar * 0.3);
    text(ctx, String(o.url), x + w / 2, y + bar / 2, { size: bar * 0.34, color: dark ? '#c8cad6' : '#444', weight: 500, maxWidth: w * 0.5 });
  } else if (o.title) text(ctx, String(o.title), x + w / 2, y + bar / 2, { size: bar * 0.38, color: dark ? '#d8dae4' : '#333', weight: 600 });
  rect(ctx, x, y, w, h, undefined, r, dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.12)', Math.max(1, w * 0.002));
  inBox(ctx, x, y + bar, w, h - bar, 0, content ?? o.content);
  ctx.restore();
  return { x, y: y + bar, w, h: h - bar };
}

const KEYWORDS = new Set('const let var function return if else for while do switch case break continue new class extends import from export default async await try catch finally throw typeof in of this true false null undefined def elif lambda pass yield with as print fn let mut pub struct impl use match public private static void int float string bool'.split(' '));

function codeBlock(ctx: C, x: number, y: number, w: number, h: number, code: string, k: number, o: Opts = {}) {
  const src = String(code ?? '');
  const n = Math.floor(clamp(num(k, 1), 0, 1) * src.length);
  const shown = src.slice(0, n);
  const size = num(o.size, Math.max(10, h / 18));
  const lh = size * 1.45;
  const pad = size * 0.9;
  const gutter = o.numbers === false ? 0 : size * 2.4;
  rect(ctx, x, y, w, h, o.bg ?? '#0d1117', num(o.radius, size * 0.5));
  const lines = shown.split('\n');
  const fit = Math.max(1, Math.floor((h - pad * 2) / lh));
  const first = Math.max(0, lines.length - fit);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.font = `500 ${size}px Consolas, "Cascadia Mono", Menlo, monospace`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const theme = { kw: '#ff7b72', str: '#a5d6ff', com: '#8b949e', num: '#79c0ff', fn: '#d2a8ff', tag: '#7ee787', txt: o.color ?? '#e6edf3' };
  const re = /(\/\/.*|#.*|<!--.*?-->|"(?:[^"\\]|\\.)*"?|'(?:[^'\\]|\\.)*'?|`[^`]*`?|<\/?[a-zA-Z][\w-]*|\b\d+(?:\.\d+)?\b|\b[A-Za-z_]\w*(?=\()|\b[A-Za-z_]\w*\b|\s+|.)/g;
  lines.slice(first).forEach((ln, i) => {
    const ly = y + pad + lh * (i + 0.5);
    if (gutter) {
      ctx.fillStyle = '#6e7681';
      ctx.textAlign = 'right';
      ctx.fillText(String(first + i + 1), x + pad + gutter * 0.6, ly);
      ctx.textAlign = 'left';
    }
    let cx = x + pad + gutter;
    for (const m of ln.match(re) ?? []) {
      const tok = m;
      const c = /^(\/\/|#|<!--)/.test(tok) ? theme.com : /^["'`]/.test(tok) ? theme.str : /^<\/?[a-zA-Z]/.test(tok) ? theme.tag : /^\d/.test(tok) ? theme.num : KEYWORDS.has(tok) ? theme.kw : /^[A-Za-z_]\w*$/.test(tok) && ln.slice(ln.indexOf(tok) + tok.length).startsWith('(') ? theme.fn : theme.txt;
      ctx.fillStyle = c;
      ctx.fillText(tok, cx, ly);
      cx += ctx.measureText(tok).width;
    }
    if (i === lines.length - 1 - first && k < 1 && Math.floor(num(o.t, k * 10) * 2.4) % 2 === 0) rect(ctx, cx + 1, ly - size * 0.55, size * 0.55, size * 1.1, o.caret ?? '#58a6ff');
  });
  ctx.restore();
}

function promptBox(ctx: C, x: number, y: number, w: number, h: number, str: string, k: number, o: Opts = {}) {
  const dark = o.dark !== false;
  const r = num(o.radius, h * 0.32);
  const accent = o.accent ?? '#ff6a14';
  const focus = clamp(num(o.focus, k > 0 ? 1 : 0), 0, 1);
  ctx.save();
  ctx.shadowColor = 'rgba(0,0,0,0.35)';
  ctx.shadowBlur = h * 0.4;
  rect(ctx, x, y, w, h, o.color ?? (dark ? '#1c1d25' : '#ffffff'), r);
  ctx.restore();
  rect(ctx, x, y, w, h, undefined, r, focus > 0 ? mix(dark ? '#3a3b47' : '#d0d0d8', accent, focus) : dark ? '#3a3b47' : '#d0d0d8', Math.max(1.5, h * 0.035));
  const full = String(str ?? '');
  const shown = full.slice(0, Math.floor(clamp(num(k, 1), 0, 1) * full.length));
  const size = num(o.size, h * 0.34);
  const bx = x + w - h * 0.55;
  const tx = x + h * 0.4;
  ctx.save();
  ctx.beginPath();
  ctx.rect(tx, y, bx - h * 0.45 - tx, h);
  ctx.clip();
  ctx.font = `500 ${size}px ${FONT}`;
  const tw = ctx.measureText(shown).width;
  const room = bx - h * 0.5 - tx;
  const off = Math.min(0, room - tw);
  text(ctx, shown || String(o.placeholder ?? 'Ask anything…'), tx + off, y + h / 2, { size, color: shown ? (dark ? '#f2f2f5' : '#16161a') : dark ? '#7d7f8c' : '#9a9aa5', weight: 500, align: 'left' });
  if (focus > 0 && Math.floor(num(o.t, 0) * 2.2) % 2 === 0) rect(ctx, tx + off + tw + size * 0.08, y + h * 0.26, Math.max(2, size * 0.08), h * 0.48, accent);
  ctx.restore();
  const press = clamp(num(o.press, 0), 0, 1);
  circle(ctx, bx, y + h / 2, h * 0.32 * (1 - 0.15 * Math.sin(press * Math.PI)), shown.length ? accent : dark ? '#33343f' : '#e0e0e6');
  icon(ctx, 'up', bx, y + h / 2, h * 0.36, { color: '#ffffff', width: 2.6 });
  return { button: [bx, y + h / 2] };
}

function cursor(ctx: C, x: number, y: number, o: Opts = {}) {
  const s = num(o.size, 40) / 40;
  const click = clamp(num(o.click, 0), 0, 1);
  ctx.save();
  ctx.translate(x, y);
  if (click > 0 && click < 1) {
    ctx.save();
    ctx.globalAlpha *= 1 - click;
    circle(ctx, 0, 0, (10 + 40 * click) * s, undefined, o.ring ?? '#ffffff', 4 * s);
    ctx.restore();
  }
  const sq = 1 - 0.15 * Math.sin(click * Math.PI);
  ctx.scale(s * sq, s * sq);
  if (o.hand) {
    toon(ctx, 'M8 2c1.2 0 2 .9 2 2v9l1-1c1-1 2.6-.6 3 .6l.3.8 1-.4c1.2-.4 2.4.4 2.4 1.6l.8-.2c1.2-.2 2.2.7 2.2 1.9V24c0 4-3 7-7 7h-3c-2.4 0-4.4-1.2-5.6-3.2L1.6 21c-.8-1.2-.3-2.8 1-3.3 1-.4 2 0 2.6.8L6 20V4c0-1.1.9-2 2-2z', o.color ?? '#ffffff', { outline: o.outline ?? '#111111', width: 2, shade: false, highlight: false });
  } else {
    polygon(ctx, [[0, 0], [0, 32], [8, 25], [13.5, 37], [19, 34.5], [13.5, 23], [24, 22]], o.color ?? '#ffffff', o.outline ?? '#111111', 2.6);
  }
  ctx.restore();
}

function notification(ctx: C, x: number, y: number, w: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 1), 0, 1);
  if (p <= 0) return;
  const h = num(o.h, w * 0.2);
  const e = easeBack(seg(p, 0, 0.5));
  const outk = seg(p, num(o.hold, 0.85), 1);
  ctx.save();
  ctx.globalAlpha *= Math.min(1, e * 2) * (1 - outk);
  ctx.translate(0, (1 - e) * -h * 1.4 - outk * h * 0.5);
  card(ctx, x, y, w, h, { glass: o.glass, color: o.color ?? 'rgba(30,31,40,0.92)', radius: h * 0.28, icon: o.icon ?? 'bell', iconColor: o.accent ?? '#ff6a14', title: o.title ?? 'Notification', body: o.body, size: h * 0.24 });
  ctx.restore();
}

function messages(ctx: C, x: number, y: number, w: number, list: unknown, k: number, o: Opts = {}) {
  const items = (Array.isArray(list) ? list : []).map((m) => (Array.isArray(m) ? { from: m[0], text: m[1] } : (m as Opts)));
  const size = num(o.size, w * 0.045);
  const shownF = clamp(num(k, 1), 0, 1) * items.length;
  const gap = size * 0.45;
  let yy = y;
  ctx.save();
  ctx.font = `500 ${size}px ${FONT}`;
  for (let i = 0; i < items.length; i++) {
    const p = clamp(shownF - i, 0, 1);
    const typing = p > 0 && p < 0.5 && items[i].from !== 'me';
    if (p <= 0) break;
    const me = items[i].from === 'me';
    const lines = wrapText(ctx, String(items[i].text ?? ''), w * 0.62);
    const tw = typing ? size * 2.4 : Math.max(...lines.map((l) => ctx.measureText(l).width));
    const bh = typing ? size * 1.6 : lines.length * size * 1.25 + size * 0.7;
    const bw = tw + size * 1.2;
    const bx = me ? x + w - bw : x;
    const e = typing ? easeBack(seg(p, 0, 0.15)) : easeBack(me ? p : seg(p, 0.5, 1));
    ctx.save();
    const ox = me ? bx + bw : bx;
    ctx.translate(ox, yy + bh);
    ctx.scale(Math.max(0.01, e), Math.max(0.01, e));
    ctx.translate(-ox, -(yy + bh));
    rect(ctx, bx, yy, bw, bh, me ? o.me ?? '#2f7bf6' : o.them ?? '#e9e9eb', size * 0.8);
    if (typing) {
      for (let d = 0; d < 3; d++) circle(ctx, bx + size * (0.75 + d * 0.45), yy + bh / 2 - Math.abs(Math.sin(num(o.t, p * 6) * 6 + d)) * size * 0.15, size * 0.13, '#8e8e93');
    } else {
      ctx.fillStyle = me ? o.meText ?? '#ffffff' : o.themText ?? '#111111';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      lines.forEach((l, li) => ctx.fillText(l, bx + size * 0.6, yy + size * 0.35 + size * 1.25 * (li + 0.5)));
    }
    ctx.restore();
    yy += bh + gap;
  }
  ctx.restore();
  return yy;
}

let grainTile: HTMLCanvasElement | null = null;
let bloomPad: C | null = null;
function grade(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  const bl = num(o.bloom, 0.22);
  if (bl > 0) {
    const bw = Math.max(2, Math.round(W / 4));
    const bh = Math.max(2, Math.round(H / 4));
    if (!bloomPad) bloomPad = document.createElement('canvas').getContext('2d') as C;
    if (bloomPad.canvas.width !== bw || bloomPad.canvas.height !== bh) {
      bloomPad.canvas.width = bw;
      bloomPad.canvas.height = bh;
    }
    bloomPad.globalCompositeOperation = 'copy';
    bloomPad.filter = `brightness(0.72) contrast(2.2) saturate(1.2) blur(${Math.max(2, Math.round(Math.min(W, H) / 150))}px)`;
    bloomPad.drawImage(ctx.canvas, 0, 0, bw, bh);
    bloomPad.filter = 'none';
    ctx.globalCompositeOperation = 'screen';
    ctx.globalAlpha = clamp(bl, 0, 1);
    ctx.drawImage(bloomPad.canvas, 0, 0, W, H);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  if (o.tint) {
    ctx.globalCompositeOperation = 'soft-light';
    ctx.globalAlpha = num(o.tintAmount, 0.35);
    ctx.fillStyle = o.tint;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  }
  const v = num(o.vignette, 0.35);
  if (v > 0) vignette(ctx, W, H, v);
  const gr = num(o.grain, 0.03);
  if (gr > 0) {
    if (!grainTile) {
      grainTile = document.createElement('canvas');
      grainTile.width = 256;
      grainTile.height = 256;
      const g = grainTile.getContext('2d') as C;
      const img = g.createImageData(256, 256);
      for (let i = 0; i < 256 * 256; i++) {
        const n = Math.floor(rand(i * 1.37 + 0.5) * 255);
        img.data[i * 4] = n;
        img.data[i * 4 + 1] = n;
        img.data[i * 4 + 2] = n;
        img.data[i * 4 + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    }
    const f = Math.floor(num(t, 0) * 24);
    ctx.globalCompositeOperation = 'overlay';
    ctx.globalAlpha = clamp(gr, 0, 1);
    const ox = (f * 97) % 256;
    const oy = (f * 61) % 256;
    const sc = Math.max(1, Math.round(Math.min(W, H) / 900));
    for (let y = -oy * sc; y < H; y += 256 * sc) for (let x = -ox * sc; x < W; x += 256 * sc) ctx.drawImage(grainTile, x, y, 256 * sc, 256 * sc);
  }
  ctx.restore();
}

function glow(ctx: C, color: string, blur: number, fn: () => void) {
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = num(blur, 30);
  try {
    fn();
  } finally {
    ctx.restore();
  }
}

function rays(ctx: C, x: number, y: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 9));
  const len = num(o.length, 1600);
  const spread = num(o.spread, 0.9);
  const ang = num(o.angle, Math.PI / 2);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const a = ang + (i / Math.max(1, n - 1) - 0.5) * spread + Math.sin(t * 0.4 + i) * 0.02;
    const w = len * (0.04 + rand(i * 3.3) * 0.06);
    const g = ctx.createLinearGradient(x, y, x + Math.cos(a) * len, y + Math.sin(a) * len);
    g.addColorStop(0, alpha(o.color ?? '#fff3d6', 0.22 * (0.6 + 0.4 * Math.sin(t * 1.3 + i * 2))));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(a - 0.5 * w / len) * len, y + Math.sin(a - 0.5 * w / len) * len);
    ctx.lineTo(x + Math.cos(a + 0.5 * w / len) * len, y + Math.sin(a + 0.5 * w / len) * len);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function bokeh(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 18));
  const colors = Array.isArray(o.colors) ? o.colors : [o.color ?? '#ffd59a'];
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const r = Math.min(W, H) * num(o.size, 0.05) * (0.5 + rand(i * 2.7) * 1.2);
    const x = ((rand(i * 1.3) * W + t * W * 0.01 * (rand(i) - 0.5) * 4) % (W + r * 2)) - r;
    const y = rand(i * 4.1) * H + Math.sin(t * 0.5 + i) * H * 0.01;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const c = String(colors[i % colors.length]);
    g.addColorStop(0, alpha(c, 0.22));
    g.addColorStop(0.8, alpha(c, 0.12));
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

function particles(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 80));
  const dir = String(o.dir ?? 'up');
  const speed = num(o.speed, 1);
  const size = num(o.size, Math.min(W, H) * 0.004);
  ctx.save();
  if (o.glow) ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const sp = (0.3 + rand(i * 2.2) * 0.7) * speed * H * 0.08;
    let x = rand(i * 1.7) * W + Math.sin(t * 0.8 + i) * W * 0.01;
    let y = rand(i * 3.9) * H;
    if (dir === 'up') y = (((y - t * sp) % H) + H) % H;
    else if (dir === 'down') y = (y + t * sp) % H;
    else x = (x + t * sp) % W;
    ctx.globalAlpha = (0.3 + 0.7 * rand(i * 5.5)) * (0.6 + 0.4 * Math.sin(t * 2 + i));
    circle(ctx, x, y, size * (0.5 + rand(i * 7.7)), String(Array.isArray(o.colors) ? o.colors[i % o.colors.length] : o.color ?? '#ffffff'));
  }
  ctx.restore();
}

function speedLines(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 60));
  const cx = num(o.x, W / 2);
  const cy = num(o.y, H / 2);
  const R = Math.hypot(W, H) * 0.6;
  ctx.save();
  ctx.strokeStyle = o.color ?? 'rgba(255,255,255,0.6)';
  for (let i = 0; i < n; i++) {
    const a = rand(i * 3.1 + Math.floor(t * 12) * 0.37) * TAU;
    const r0 = R * (0.45 + rand(i * 1.9 + Math.floor(t * 12)) * 0.3);
    ctx.lineWidth = 1 + rand(i) * Math.min(W, H) * 0.006;
    ctx.beginPath();
    ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0);
    ctx.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R);
    ctx.stroke();
  }
  ctx.restore();
}

function shine(ctx: C, x: number, y: number, w: number, h: number, k: number, o: Opts = {}) {
  const p = clamp(num(k, 0), 0, 1);
  if (p <= 0 || p >= 1) return;
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, num(o.radius, 0));
  ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  const sx = x - w * 0.3 + p * w * 1.6;
  const g = ctx.createLinearGradient(sx - w * 0.15, y, sx + w * 0.15, y + h * 0.3);
  g.addColorStop(0, 'rgba(255,255,255,0)');
  g.addColorStop(0.5, `rgba(255,255,255,${num(o.strength, 0.45)})`);
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  ctx.restore();
}

function water(ctx: C, W: number, H: number, y: number, t: number, o: Opts = {}) {
  const c = o.color ?? '#1f7ab8';
  const layersN = Math.round(num(o.layers, 3));
  for (let l = 0; l < layersN; l++) {
    const yy = y + l * (H - y) * 0.12;
    const amp = (H - y) * 0.035 * (1 + l * 0.4);
    ctx.beginPath();
    ctx.moveTo(0, H);
    for (let i = 0; i <= 60; i++) {
      const px = (i / 60) * W;
      ctx.lineTo(px, yy + Math.sin(i * 0.5 + t * (1.2 + l * 0.4) + l) * amp + Math.sin(i * 0.17 - t * 0.7) * amp * 0.6);
    }
    ctx.lineTo(W, H);
    ctx.closePath();
    ctx.fillStyle = shade(c, -l * 0.12);
    ctx.fill();
  }
}

function plane(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = num(size, 400) / 100;
  const body = o.color ?? '#f4f6fa';
  const accent = o.accent ?? '#2f6fe4';
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(num(o.angle, 0));
  ctx.scale((num(o.facing, 1) < 0 ? -1 : 1) * s, s);
  const out = o.outline === false ? false : o.outline ?? '#1f1a29';
  toon(ctx, [[-18, -2], [12, -24], [20, -24], [6, -2]], shade(body, -0.12), { outline: out, width: 1.2 });
  toon(ctx, [[-46, -3], [-38, -22], [-32, -22], [-34, -3]], accent, { outline: out, width: 1.2 });
  toon(ctx, 'M-48 -6 C-48 -10 -40 -12 -30 -12 L36 -12 C46 -12 52 -6 52 0 C52 5 46 8 36 8 L-36 8 C-44 8 -48 4 -48 0 Z', body, { outline: out, width: 1.2 });
  for (let i = 0; i < 9; i++) ellipse(ctx, -24 + i * 6.2, -4, 1.6, 2.1, '#5b6b88');
  toon(ctx, 'M42 -7 C46 -7 49 -5 50 -2 L43 -2 Z', '#2b3446', { outline: false, shade: false });
  rect(ctx, -46, 2, 98, 2.2, accent);
  toon(ctx, [[-14, 2], [14, 2], [26, 22], [18, 22]], shade(body, -0.05), { outline: out, width: 1.2 });
  toon(ctx, 'M6 14 h12 a3.5 3.5 0 0 1 0 7 h-12 a3.5 3.5 0 0 1 0 -7 z', '#c9ced8', { outline: out, width: 1.2 });
  if (o.trail) {
    ctx.globalAlpha = 0.4;
    for (let i = 1; i < 8; i++) circle(ctx, -50 - i * 9, -4 + Math.sin(num(o.t, 0) * 6 + i) * 1.5, 2.5 + i * 0.8, 'rgba(255,255,255,0.6)');
  }
  ctx.restore();
}

function boat(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const s = Math.max(10, num(size, 300));
  const t = num(o.t, 0);
  ctx.save();
  if (Array.isArray(x)) x = num(key(t, x), 0);
  ctx.translate(x, y + Math.sin(t * 2) * s * 0.015);
  ctx.rotate(Math.sin(t * 1.6) * 0.04);
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  sailBoat(ctx, s, t, isColor(o.color) ? String(o.color) : '#c9443a', isColor(o.sail) ? String(o.sail) : '#fff7e8');
  ctx.restore();
}

function frameCopy(ctx: C, slot: number): { g: C; c: HTMLCanvasElement; w: number; h: number } {
  const src = ctx.canvas as HTMLCanvasElement;
  const w = src.width;
  const h = src.height;
  const g = layerCtx(slot, w, h);
  g.drawImage(src, 0, 0);
  return { g, c: layers[slot], w, h };
}

function channel(slot: number, from: HTMLCanvasElement, color: string): HTMLCanvasElement {
  const g = layerCtx(slot, from.width, from.height);
  g.drawImage(from, 0, 0);
  g.globalCompositeOperation = 'multiply';
  g.fillStyle = color;
  g.fillRect(0, 0, from.width, from.height);
  g.globalCompositeOperation = 'destination-in';
  g.drawImage(from, 0, 0);
  return layers[slot];
}

const FX_NAMES = ['glitch', 'chromatic', 'vhs', 'film', 'crt', 'scanlines', 'pixelate', 'bloom', 'zoomblur', 'blur', 'bw', 'sepia', 'duotone', 'saturate', 'contrast', 'invert', 'warm', 'cool', 'night', 'dream', 'lightleak', 'letterbox', 'halftone', 'shake', 'flash'];

let halftoneTile: HTMLCanvasElement | null = null;

function fx(ctx: C, W: number, H: number, t: number, name: string, o: Opts = {}) {
  const a = clamp(num(o.amount, 1), 0, 1);
  if (a <= 0.001) return;
  const kind = String(name ?? '').toLowerCase();
  const f = Math.floor(num(t, 0) * 24);
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.filter = 'none';
  ctx.shadowBlur = 0;
  const cw = ctx.canvas.width;
  const ch = ctx.canvas.height;
  const filterCopy = (filter: string, alphaK = a, op: GlobalCompositeOperation = 'source-over') => {
    const { c } = frameCopy(ctx, 2);
    ctx.globalCompositeOperation = op;
    ctx.globalAlpha = alphaK;
    ctx.filter = filter;
    ctx.drawImage(c, 0, 0);
    ctx.filter = 'none';
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
  };
  const split = (px: number) => {
    const { c } = frameCopy(ctx, 2);
    const r = channel(3, c, '#ff0000');
    const gb = channel(4, c, '#00ffff');
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, cw, ch);
    ctx.drawImage(gb, -px * 0.5, 0);
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(r, px, 0);
    ctx.globalCompositeOperation = 'source-over';
  };
  const lines = (gap: number, alphaK: number) => {
    ctx.fillStyle = `rgba(0,0,0,${alphaK})`;
    for (let y = 0; y < ch; y += gap) ctx.fillRect(0, y, cw, gap / 2);
  };
  const slices = (amp: number, count: number) => {
    const { c } = frameCopy(ctx, 2);
    for (let i = 0; i < count; i++) {
      if (rand(f * 13.1 + i * 7.7) > 0.55) continue;
      const y = rand(f * 3.3 + i * 1.9) * ch;
      const h = ch * (0.01 + rand(f * 5.1 + i) * 0.06);
      const dx = (rand(f * 9.7 + i * 3.1) - 0.5) * 2 * amp;
      ctx.drawImage(c, 0, y, cw, h, dx, y, cw, h);
    }
  };
  switch (kind) {
    case 'glitch':
      split(cw * 0.012 * a * (0.5 + rand(f) * 0.8));
      slices(cw * 0.07 * a, 14);
      if (rand(f * 2.2) > 0.7) {
        ctx.globalAlpha = 0.25 * a;
        ctx.fillStyle = rand(f) > 0.5 ? '#00ffd0' : '#ff2d7a';
        ctx.fillRect(0, rand(f * 4.4) * ch, cw, ch * 0.02);
      }
      break;
    case 'chromatic':
    case 'rgb':
      split(cw * 0.008 * a);
      break;
    case 'vhs': {
      split(cw * 0.004 * a);
      slices(cw * 0.015 * a, 6);
      filterCopy('saturate(0.75) contrast(1.08) blur(0.6px)', a * 0.9);
      lines(4, 0.12 * a);
      const band = ((t * 0.25) % 1.2) - 0.1;
      ctx.globalAlpha = 0.12 * a;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, band * ch, cw, ch * 0.04);
      ctx.globalAlpha = 1;
      if (o.label !== false) {
        ctx.font = `700 ${Math.round(ch * 0.035)}px Consolas, monospace`;
        ctx.fillStyle = `rgba(255,255,255,${0.85 * a})`;
        ctx.textBaseline = 'top';
        ctx.textAlign = 'left';
        ctx.fillText(String(o.label ?? 'PLAY ▶'), cw * 0.05, ch * 0.05);
      }
      break;
    }
    case 'film': {
      filterCopy(`sepia(${0.35 * a}) contrast(1.06) brightness(${1 + (rand(f) - 0.5) * 0.08 * a})`, 1);
      ctx.globalAlpha = 0.35 * a;
      ctx.fillStyle = '#f4ead0';
      for (let i = 0; i < 3; i++) if (rand(f * 1.3 + i) > 0.5) ctx.fillRect(rand(f * 7.1 + i) * cw, 0, Math.max(1, cw * 0.0012), ch);
      ctx.fillStyle = '#000000';
      for (let i = 0; i < 12; i++) if (rand(f * 2.9 + i * 4.1) > 0.6) {
        ctx.beginPath();
        ctx.arc(rand(f * 3.7 + i) * cw, rand(f * 5.3 + i) * ch, cw * 0.002 * (0.5 + rand(i + f)), 0, TAU);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
      grade(ctx, W, H, t, { grain: 0.1 * a, vignette: 0.45 * a });
      return;
    }
    case 'crt':
      split(cw * 0.002 * a);
      lines(3, 0.22 * a);
      filterCopy(`blur(${Math.round(cw * 0.004)}px) brightness(1.3)`, 0.25 * a, 'lighter');
      vignette(ctx, cw, ch, 0.55 * a);
      break;
    case 'scanlines':
      lines(Math.max(2, Math.round(num(o.size, 4))), 0.25 * a);
      break;
    case 'pixelate':
    case 'pixel': {
      const s = Math.max(1, num(o.size, Math.min(cw, ch) * 0.02 * a));
      const { c } = frameCopy(ctx, 2);
      const sw = Math.max(1, Math.round(cw / s));
      const sh = Math.max(1, Math.round(ch / s));
      const g = layerCtx(3, sw, sh);
      g.imageSmoothingEnabled = true;
      g.drawImage(c, 0, 0, sw, sh);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(layers[3], 0, 0, sw, sh, 0, 0, cw, ch);
      ctx.imageSmoothingEnabled = true;
      break;
    }
    case 'bloom':
    case 'glow':
      filterCopy(`blur(${Math.round(cw * 0.012)}px) brightness(1.15)`, 0.55 * a, 'screen');
      break;
    case 'zoomblur': {
      const { c } = frameCopy(ctx, 2);
      const cx = num(o.x, cw / 2);
      const cy = num(o.y, ch / 2);
      for (let i = 1; i <= 6; i++) {
        const s = 1 + (i / 6) * 0.12 * a;
        ctx.globalAlpha = 0.18;
        ctx.setTransform(s, 0, 0, s, cx - cx * s, cy - cy * s);
        ctx.drawImage(c, 0, 0);
      }
      break;
    }
    case 'blur':
      filterCopy(`blur(${(num(o.size, cw * 0.006) * a).toFixed(1)}px)`, 1);
      break;
    case 'bw':
    case 'grayscale':
      filterCopy('grayscale(1) contrast(1.1)', a);
      break;
    case 'sepia':
      filterCopy('sepia(0.9) contrast(1.05)', a);
      break;
    case 'saturate':
      filterCopy(`saturate(${1 + 0.8 * a})`, 1);
      break;
    case 'contrast':
      filterCopy(`contrast(${1 + 0.35 * a})`, 1);
      break;
    case 'invert':
      filterCopy('invert(1)', a);
      break;
    case 'warm':
    case 'cool':
    case 'night': {
      ctx.globalCompositeOperation = kind === 'night' ? 'multiply' : 'soft-light';
      ctx.globalAlpha = (kind === 'night' ? 0.75 : 0.4) * a;
      ctx.fillStyle = kind === 'warm' ? '#ff9a3c' : kind === 'cool' ? '#3c8dff' : '#1d3b8a';
      ctx.fillRect(0, 0, cw, ch);
      break;
    }
    case 'duotone': {
      filterCopy('grayscale(1) contrast(1.15)', 1);
      ctx.globalAlpha = a;
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = o.light ?? '#ffb36b';
      ctx.fillRect(0, 0, cw, ch);
      ctx.globalCompositeOperation = 'screen';
      ctx.fillStyle = o.dark ?? '#2a1060';
      ctx.fillRect(0, 0, cw, ch);
      break;
    }
    case 'dream':
      filterCopy(`blur(${Math.round(cw * 0.008)}px) brightness(1.1) saturate(1.2)`, 0.45 * a, 'screen');
      break;
    case 'lightleak': {
      ctx.globalCompositeOperation = 'screen';
      for (let i = 0; i < 2; i++) {
        const x = cw * (0.15 + 0.7 * (0.5 + 0.5 * Math.sin(t * 0.35 + i * 2.4)));
        const y = ch * (i ? 0.85 : 0.1);
        const r = Math.max(cw, ch) * 0.55;
        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, i ? `rgba(255,70,120,${0.45 * a})` : `rgba(255,150,40,${0.55 * a})`);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, cw, ch);
      }
      break;
    }
    case 'letterbox':
    case 'cinema': {
      const bar = ch * (cw > ch ? 0.12 : 0.08) * easeOut(a);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, cw, bar);
      ctx.fillRect(0, ch - bar, cw, bar);
      break;
    }
    case 'halftone': {
      if (!halftoneTile) {
        halftoneTile = document.createElement('canvas');
        halftoneTile.width = 12;
        halftoneTile.height = 12;
        const g = halftoneTile.getContext('2d') as C;
        g.fillStyle = '#ffffff';
        g.fillRect(0, 0, 12, 12);
        g.fillStyle = '#000000';
        g.beginPath();
        g.arc(6, 6, 2.6, 0, TAU);
        g.fill();
      }
      const pat = ctx.createPattern(halftoneTile, 'repeat');
      if (pat) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.globalAlpha = 0.35 * a;
        ctx.fillStyle = pat;
        ctx.fillRect(0, 0, cw, ch);
      }
      break;
    }
    case 'shake': {
      const { c } = frameCopy(ctx, 2);
      const m = Math.min(cw, ch) * 0.02 * a;
      ctx.drawImage(c, (noise(t * 9, 1) - 0.5) * 2 * m, (noise(t * 9, 7) - 0.5) * 2 * m);
      break;
    }
    case 'flash':
      ctx.globalAlpha = a;
      ctx.fillStyle = o.color ?? '#ffffff';
      ctx.fillRect(0, 0, cw, ch);
      break;
    default:
      ctx.restore();
      throw new Error(`fx() has no effect "${kind}". Effects: ${FX_NAMES.join(', ')}`);
  }
  ctx.restore();
}

interface Spot { x: number; y: number; s: number; h: number; z: number; size?: number }
interface Shell {
  vx: number;
  vy: number;
  R: number;
  spot: (u: number, z: number) => Spot;
  wall: (side: number, z: number, v: number) => P;
  back: (u: number, v: number) => P;
  floorY: number;
}

const FLAGS: Record<string, string[]> = {
  us: ['#b22234', '#ffffff', '#3c3b6e'], uk: ['#012169', '#ffffff', '#c8102e'], eu: ['#003399', '#ffcc00'], fr: ['#0055a4', '#ffffff', '#ef4135'],
  de: ['#000000', '#dd0000', '#ffce00'], it: ['#009246', '#ffffff', '#ce2b37'], jp: ['#ffffff', '#bc002d'], ca: ['#ff0000', '#ffffff'], pirate: ['#111111', '#ffffff'],
};

function prop(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  if (['parachute', 'campfire', 'flag', 'mask', 'sign', 'wand', 'lantern'].includes(String(kind).toLowerCase()) || !!o.angle) propArt(ctx, kind, x, y, size, o);
  else litThing(ctx, [x - size * 1.4, y - size * 1.35, size * 2.8, size * 1.5], o.light === 'right' ? -1 : 1, (g) => propArt(g, kind, x, y, size, o));
}
function smallArt(ctx: C, kind: string, s: number, t: number, o: Opts): boolean {
  const lx = leftLit(o) * (num(o.facing, 1) < 0 ? -1 : 1);
  const lw = Math.max(1, s * 0.01);
  const pick = (c: string): string => (isColor(o.color) ? String(o.color) : c);
  const P2 = (pts: number[][]) => hullPath(s, pts);
  const ink = (p: Path2D, c: string, top: number, bottom = 0, edge = true) => inkPath(ctx, p, c, -top * s, -bottom * s, lw, edge);
  const box = (x: number, y: number, w: number, h: number, c: string, r = 0.02, edge = true) => slab(ctx, x * s, -y * s, w * s, h * s, c, r * s, lx, edge);
  const dot = (x: number, y: number, r: number, c: string, edge = false) => circle(ctx, x * s, -y * s, r * s, c, edge ? shade(c, -0.45) : undefined, edge ? lw : undefined);
  const gloss = (x: number, y: number, rx: number, ry: number, a = 0.35, rot = 0) => ellipse(ctx, x * s, -y * s, rx * s, ry * s, 'rgba(255,255,255,' + a + ')', rot);
  const ground = (w: number) => {
    if (o.shadow !== false) ellipse(ctx, lx * 0.03 * s, 0, w * s, w * 0.12 * s, 'rgba(20,10,40,0.2)');
  };
  const stitch = (x0: number, y0: number, x1: number, y1: number, c: string) => {
    ctx.save();
    ctx.setLineDash([s * 0.03, s * 0.022]);
    line(ctx, x0 * s, -y0 * s, x1 * s, -y1 * s, c, lw * 0.9);
    ctx.restore();
  };
  const bow = (x: number, y: number, k: number, c: string) => {
    for (const e of [-1, 1]) {
      const p = P2([[x, -y], [x + e * 0.1 * k, -y - 0.17 * k, x + e * 0.3 * k, -y - 0.17 * k, x + e * 0.27 * k, -y - 0.02 * k], [x + e * 0.24 * k, -y + 0.07 * k, x + e * 0.1 * k, -y + 0.05 * k, x, -y]]);
      ink(p, c, y + 0.17 * k, y - 0.06 * k);
      const q = P2([[x, -y], [x + e * 0.05 * k, -y + 0.1 * k, x + e * 0.13 * k, -y + 0.16 * k], [x + e * 0.17 * k, -y + 0.1 * k], [x + e * 0.1 * k, -y + 0.05 * k, x, -y]]);
      ink(q, shade(c, -0.12), y, y - 0.17 * k);
    }
    dot(x, y, 0.045 * k, shade(c, 0.12), true);
  };
  switch (String(kind).toLowerCase()) {
    case 'suitcase': {
      const c = pick('#c97b45');
      ground(0.5);
      ctx.strokeStyle = shade(c, -0.55);
      ctx.lineWidth = s * 0.05;
      ctx.beginPath();
      ctx.roundRect(-0.13 * s, -0.96 * s, 0.26 * s, 0.2 * s, 0.06 * s);
      ctx.stroke();
      box(-0.5, 0.82, 1, 0.8, c, 0.1);
      for (const x of [-0.33, 0.21]) {
        box(x, 0.82, 0.12, 0.8, shade(c, -0.36), 0.01);
        box(x + 0.02, 0.52, 0.08, 0.09, '#f0c65a', 0.02);
        stitch(x + 0.018, 0.8, x + 0.018, 0.04, 'rgba(255,240,214,0.45)');
      }
      for (const [x, y] of [[-0.5, 0.82], [0.4, 0.82], [-0.5, 0.12], [0.4, 0.12]]) box(x, y, 0.1, 0.1, shade(c, -0.45), 0.04);
      gloss(-0.06, 0.74, 0.12, 0.02);
      ctx.save();
      ctx.translate(-0.06 * s, -0.34 * s);
      ctx.rotate(-0.14);
      rect(ctx, -0.1 * s, -0.07 * s, 0.2 * s, 0.14 * s, '#fff4dc', 0.015 * s);
      circle(ctx, -0.035 * s, 0, 0.035 * s, '#5aa9e0');
      rect(ctx, 0.015 * s, -0.03 * s, 0.065 * s, 0.014 * s, '#e2606a');
      rect(ctx, 0.015 * s, 0.005 * s, 0.05 * s, 0.014 * s, '#8a93a8');
      ctx.restore();
      return true;
    }
    case 'briefcase': {
      const c = pick('#3d4a68');
      ground(0.56);
      ctx.strokeStyle = shade(c, -0.5);
      ctx.lineWidth = s * 0.05;
      ctx.beginPath();
      ctx.roundRect(-0.14 * s, -0.8 * s, 0.28 * s, 0.18 * s, 0.05 * s);
      ctx.stroke();
      box(-0.55, 0.66, 1.1, 0.65, c, 0.07);
      ink(P2([[-0.55, -0.6], [-0.55, -0.66, -0.49, -0.66], [0.49, -0.66], [0.55, -0.66, 0.55, -0.6], [0.55, -0.42], [0.2, -0.3, -0.2, -0.3, -0.55, -0.42]]), shade(c, 0.1), 0.66, 0.3);
      for (const x of [-0.36, 0.28]) box(x, 0.44, 0.08, 0.12, '#f0c65a', 0.015);
      box(-0.05, 0.4, 0.1, 0.09, '#f0c65a', 0.02);
      gloss(-0.2, 0.6, 0.2, 0.018);
      return true;
    }
    case 'book': {
      const c = pick('#d4524a');
      ground(0.42);
      box(-0.3, 0.97, 0.66, 0.95, '#efe4cc', 0.02);
      for (let i = 0; i < 5; i++) line(ctx, (0.325 + i * 0.006) * s, -0.95 * s, (0.325 + i * 0.006) * s, -0.04 * s, 'rgba(120,96,70,0.4)', lw * 0.5);
      box(-0.36, 1, 0.69, 1, c, 0.03);
      box(-0.36, 1, 0.09, 1, shade(c, -0.22), 0.02);
      ctx.strokeStyle = '#f0c65a';
      ctx.lineWidth = lw * 1.2;
      ctx.strokeRect(-0.22 * s, -0.94 * s, 0.49 * s, 0.88 * s);
      if (typeof o.label === 'string') text(ctx, o.label, 0.025 * s, -0.66 * s, { size: s * 0.1, color: '#fff0cc', font: 'serif', weight: 700, align: 'center', maxWidth: 0.42 * s });
      else star(ctx, 0.025 * s, -0.62 * s, 0.11 * s, '#f0c65a');
      line(ctx, -0.1 * s, -0.36 * s, 0.15 * s, -0.36 * s, '#f0c65a', lw * 1.4);
      line(ctx, -0.05 * s, -0.3 * s, 0.1 * s, -0.3 * s, '#f0c65a', lw * 1.4);
      ink(P2([[0.14, -1], [0.22, -1], [0.22, -0.78], [0.18, -0.82], [0.14, -0.78]]), '#5aa9e0', 1, 0.78);
      return true;
    }
    case 'clipboard': {
      ground(0.42);
      box(-0.38, 0.95, 0.76, 0.95, pick('#b57a45'), 0.05);
      rect(ctx, -0.31 * s, -0.84 * s, 0.63 * s, 0.78 * s, 'rgba(40,20,30,0.2)', 0.01 * s);
      box(-0.32, 0.86, 0.63, 0.78, '#fffdf6', 0.01);
      for (let i = 0; i < 5; i++) {
        const y = 0.69 - i * 0.125;
        box(-0.27, y + 0.03, 0.065, 0.065, i < 3 ? '#4fae6a' : '#ffffff', 0.012);
        if (i < 3) {
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = lw * 1.4;
          ctx.beginPath();
          ctx.moveTo(-0.255 * s, -(y - 0.002) * s);
          ctx.lineTo(-0.24 * s, -(y - 0.018) * s);
          ctx.lineTo(-0.216 * s, -(y + 0.018) * s);
          ctx.stroke();
        }
        rect(ctx, -0.17 * s, -(y + 0.008) * s, (0.42 - (i % 2) * 0.1) * s, 0.022 * s, '#a9b2c6', 0.01 * s);
      }
      box(-0.16, 0.98, 0.32, 0.1, '#aeb7c8', 0.03);
      dot(0, 0.98, 0.05, '#c8d0dd', true);
      dot(0, 0.98, 0.02, '#6b7490');
      return true;
    }
    case 'money': {
      const c = pick('#5fae72');
      ground(0.56);
      for (let i = 0; i < 4; i++) {
        const y = 0.17 + i * 0.13;
        const x = -0.5 + (i % 2) * 0.03;
        box(x, y, 1, 0.13, shade(c, -0.06 * (i % 2)), 0.015);
        for (let k = 1; k < 4; k++) line(ctx, x * s, -(y - k * 0.032) * s, (x + 1) * s, -(y - k * 0.032) * s, 'rgba(20,60,40,0.28)', lw * 0.6);
        box(x + 0.4, y, 0.2, 0.13, '#fff0cc', 0.004);
      }
      const p = P2([[-0.5, -0.56], [-0.36, -0.86], [0.64, -0.86], [0.53, -0.56]]);
      ink(p, shade(c, 0.12), 0.86, 0.56);
      ctx.save();
      ctx.transform(1, 0, -0.42, 1, 0.07 * s, -0.71 * s);
      ctx.strokeStyle = shade(c, -0.35);
      ctx.lineWidth = lw;
      ctx.strokeRect(-0.43 * s, -0.115 * s, 0.86 * s, 0.23 * s);
      ellipse(ctx, 0, 0, 0.14 * s, 0.1 * s, shade(c, 0.45), 0, shade(c, -0.35), lw);
      text(ctx, '$', 0, 0.006 * s, { size: s * 0.17, color: shade(c, -0.45), weight: 800, font: 'display' });
      ctx.restore();
      return true;
    }
    case 'trophy': {
      const c = pick('#f2bd3c');
      ground(0.3);
      ctx.lineCap = 'round';
      for (const e of [-1, 1]) for (const [col, w] of [[shade(c, -0.45), 0.075], [shade(c, -0.05), 0.052]] as [string, number][]) {
        ctx.strokeStyle = col;
        ctx.lineWidth = w * s;
        ctx.beginPath();
        ctx.moveTo(e * 0.27 * s, -0.87 * s);
        ctx.bezierCurveTo(e * 0.5 * s, -0.9 * s, e * 0.47 * s, -0.56 * s, e * 0.17 * s, -0.53 * s);
        ctx.stroke();
      }
      box(-0.23, 0.13, 0.46, 0.13, '#6a4434', 0.02);
      box(-0.17, 0.2, 0.34, 0.08, '#83563f', 0.015);
      box(-0.09, 0.105, 0.18, 0.07, '#ffe39a', 0.01);
      ink(P2([[-0.11, -0.2], [-0.03, -0.27, -0.035, -0.42], [0.035, -0.42], [0.03, -0.27, 0.11, -0.2]]), c, 0.42, 0.2);
      const cup2 = P2([[-0.3, -0.97], [-0.3, -0.55, -0.12, -0.4, 0, -0.4], [0.12, -0.4, 0.3, -0.55, 0.3, -0.97]]);
      const g = ctx.createLinearGradient(-0.3 * s, 0, 0.3 * s, 0);
      g.addColorStop(0, shade(c, -0.22));
      g.addColorStop(0.28, shade(c, 0.5));
      g.addColorStop(0.5, c);
      g.addColorStop(1, shade(c, -0.34));
      ctx.fillStyle = g;
      ctx.fill(cup2);
      ctx.strokeStyle = shade(c, -0.5);
      ctx.lineWidth = lw;
      ctx.stroke(cup2);
      ellipse(ctx, 0, -0.97 * s, 0.3 * s, 0.045 * s, shade(c, -0.28), 0, shade(c, -0.5), lw);
      star(ctx, 0, -0.71 * s, 0.11 * s, '#fff3c4');
      return true;
    }
    case 'clock': {
      const c = pick('#e0705a');
      const r = 0.42 * s;
      const cy = -0.5 * s;
      ground(0.3);
      for (const e of [-1, 1]) {
        line(ctx, e * 0.2 * s, -0.16 * s, e * 0.3 * s, -0.015 * s, shade(c, -0.4), 0.06 * s);
        ctx.save();
        ctx.translate(e * 0.25 * s, -0.9 * s);
        ctx.rotate(e * 0.5);
        ink(P2([[-0.13, 0.06], [-0.12, -0.09, 0, -0.09], [0.12, -0.09, 0.13, 0.06]]), '#f0c65a', 0.09, -0.06);
        ctx.restore();
      }
      const g = ctx.createRadialGradient(lx * -0.15 * s, cy - 0.15 * s, r * 0.1, 0, cy, r);
      g.addColorStop(0, shade(c, 0.3));
      g.addColorStop(1, shade(c, -0.24));
      circle(ctx, 0, cy, r, g as unknown as string, shade(c, -0.5), lw);
      circle(ctx, 0, cy, r * 0.82, '#fffaf0', shade(c, -0.4), lw);
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        line(ctx, Math.cos(a) * r * 0.68, cy + Math.sin(a) * r * 0.68, Math.cos(a) * r * 0.75, cy + Math.sin(a) * r * 0.75, '#4a4258', i % 3 ? lw : lw * 2.6);
      }
      const h = num(o.time, 10.15 + t / 3600);
      const ha = (h / 12) * TAU - Math.PI / 2;
      const ma = (h % 1) * TAU - Math.PI / 2 + (o.fast ? t * 5 : t * 0.1);
      line(ctx, 0, cy, Math.cos(ha) * r * 0.42, cy + Math.sin(ha) * r * 0.42, '#3a3346', 0.036 * s);
      line(ctx, 0, cy, Math.cos(ma) * r * 0.62, cy + Math.sin(ma) * r * 0.62, '#3a3346', 0.026 * s);
      circle(ctx, 0, cy, 0.03 * s, '#e0463e');
      return true;
    }
    case 'trash': {
      const c = pick('#6f9c8c');
      ground(0.38);
      const p = P2([[-0.31, -0.84], [0.31, -0.84], [0.26, -0.03], [0.25, 0, 0.22, 0], [-0.22, 0], [-0.25, 0, -0.26, -0.03]]);
      ink(p, c, 0.84);
      clipFill(ctx, p, () => {
        for (const x of [-0.18, -0.06, 0.06, 0.18]) line(ctx, x * 1.12 * s, -0.76 * s, x * 0.92 * s, -0.07 * s, alpha(shade(c, -0.45), 0.5), 0.028 * s);
        rect(ctx, -0.4 * s, -0.86 * s, 0.8 * s, 0.07 * s, 'rgba(20,20,40,0.2)');
      });
      box(-0.36, 0.92, 0.72, 0.09, shade(c, 0.08), 0.03);
      box(-0.1, 0.985, 0.2, 0.065, shade(c, -0.12), 0.03);
      return true;
    }
    case 'mushroom': {
      const c = pick('#e0463e');
      ground(0.3);
      ink(P2([[-0.13, -0.52], [-0.1, -0.3, -0.18, -0.12, -0.17, -0.02], [-0.1, 0.02, 0.1, 0.02, 0.17, -0.02], [0.18, -0.12, 0.1, -0.3, 0.13, -0.52]]), '#f8ead2', 0.5);
      ink(P2([[-0.17, -0.4], [-0.08, -0.33, 0.08, -0.33, 0.17, -0.4], [0.13, -0.47], [-0.13, -0.47]]), '#fff6e4', 0.47, 0.33);
      const cap = P2([[-0.47, -0.5], [-0.48, -0.82, -0.24, -1, 0, -1], [0.24, -1, 0.48, -0.82, 0.47, -0.5], [0.44, -0.43, 0.2, -0.43, 0, -0.43], [-0.2, -0.43, -0.44, -0.43, -0.47, -0.5]]);
      ink(cap, c, 1, 0.43);
      clipFill(ctx, cap, () => {
        for (const [x, y, r] of [[-0.2, 0.74, 0.09], [0.08, 0.86, 0.075], [0.26, 0.64, 0.08], [0, 0.6, 0.055], [-0.38, 0.58, 0.06], [0.44, 0.78, 0.06], [-0.1, 0.97, 0.05]]) ellipse(ctx, x * s, -y * s, r * s, r * 0.82 * s, '#fff6e8');
        gloss(-0.18, 0.9, 0.12, 0.035, 0.35, -0.5);
        rect(ctx, -0.6 * s, -0.49 * s, 1.2 * s, 0.1 * s, 'rgba(60,10,40,0.22)');
      });
      return true;
    }
    case 'fence': {
      const c = pick('#fbf5ea');
      for (const y of [0.68, 0.32]) box(-0.98, y + 0.04, 1.96, 0.09, shade(c, -0.1), 0.012);
      for (let i = 0; i < 8; i++) {
        const x = -0.93 + i * 0.25;
        const p = P2([[x, 0], [x, -0.84], [x + 0.065, -0.95], [x + 0.13, -0.84], [x + 0.13, 0]]);
        ctx.fillStyle = tinted(ctx, x * s, (x + 0.13) * s, -s, 0, c, lx);
        ctx.fill(p);
        ctx.strokeStyle = shade(c, -0.42);
        ctx.lineWidth = lw;
        ctx.stroke(p);
        for (const y of [0.68, 0.32]) dot(x + 0.065, y, 0.011, shade(c, -0.4));
        for (let k = 0; k < 3; k++) polygon(ctx, [[(x - 0.02 + k * 0.06) * s, 0], [(x + 0.01 + k * 0.06) * s, 0], [(x + k * 0.06) * s, -(0.07 + rand(i + k * 3) * 0.06) * s]], '#6da552');
      }
      return true;
    }
    case 'mailbox': {
      const c = pick('#4a86d8');
      ground(0.2);
      box(-0.045, 0.62, 0.09, 0.62, '#96683f', 0.01);
      ink(P2([[-0.3, -0.6], [-0.3, -0.82], [-0.3, -0.98, -0.16, -0.98], [0.26, -0.98], [0.38, -0.98, 0.38, -0.82], [0.38, -0.6]]), c, 0.98, 0.6);
      ink(P2([[-0.3, -0.6], [-0.3, -0.82], [-0.3, -0.98, -0.175, -0.98], [-0.05, -0.98, -0.05, -0.82], [-0.05, -0.6]]), shade(c, -0.16), 0.98, 0.6);
      box(-0.21, 0.8, 0.07, 0.035, '#f0c65a', 0.01);
      gloss(0.16, 0.92, 0.13, 0.018);
      line(ctx, 0.24 * s, -0.78 * s, 0.24 * s, -1.08 * s, '#d8d2c8', 0.022 * s);
      ink(P2([[0.24, -1.1], [0.38, -1.05], [0.24, -0.99]]), '#e0463e', 1.1, 0.99);
      text(ctx, 'MAIL', 0.17 * s, -0.73 * s, { size: s * 0.085, color: '#ffffff', weight: 800, font: 'display' });
      return true;
    }
    case 'bench': {
      const c = pick('#b9743f');
      ground(1.0);
      const iron = '#3f4458';
      for (const e of [-1, 1]) {
        line(ctx, e * 0.78 * s, -0.46 * s, e * 0.84 * s, 0, iron, 0.055 * s);
        line(ctx, e * 0.66 * s, -0.46 * s, e * 0.62 * s, 0, iron, 0.055 * s);
        line(ctx, e * 0.8 * s, -0.46 * s, e * 0.84 * s, -0.98 * s, iron, 0.05 * s);
      }
      for (let i = 0; i < 3; i++) box(-0.95, 1.0 - i * 0.145, 1.9, 0.11, shade(c, i % 2 ? -0.06 : 0.06), 0.025);
      box(-0.98, 0.52, 1.96, 0.09, shade(c, 0.1), 0.025);
      box(-0.98, 0.435, 1.96, 0.055, shade(c, -0.24), 0.02);
      for (const e of [-1, 1]) {
        for (let i = 0; i < 3; i++) dot(e * 0.82, 0.945 - i * 0.145, 0.013, '#5b3a22');
        line(ctx, e * 0.93 * s, -0.5 * s, e * 0.93 * s, -0.7 * s, iron, 0.045 * s);
        line(ctx, e * 0.96 * s, -0.71 * s, e * 0.76 * s, -0.71 * s, iron, 0.05 * s);
      }
      return true;
    }
    case 'hydrant': {
      const c = pick('#e0463e');
      ground(0.32);
      box(-0.27, 0.1, 0.54, 0.1, shade(c, -0.14), 0.02);
      box(-0.18, 0.72, 0.36, 0.64, c, 0.03);
      box(-0.23, 0.74, 0.46, 0.075, shade(c, 0.1), 0.02);
      ink(P2([[-0.19, -0.74], [-0.18, -0.92, 0, -0.93], [0.18, -0.92, 0.19, -0.74]]), c, 0.93, 0.74);
      box(-0.05, 1.0, 0.1, 0.09, '#f0c65a', 0.02);
      for (const e of [-1, 1]) {
        box(e > 0 ? 0.17 : -0.28, 0.58, 0.11, 0.14, shade(c, -0.06), 0.02);
        box(e > 0 ? 0.27 : -0.31, 0.56, 0.04, 0.1, '#f0c65a', 0.01);
      }
      dot(0, 0.42, 0.115, shade(c, -0.12), true);
      dot(0, 0.42, 0.075, '#f0c65a', true);
      for (let i = 0; i < 5; i++) dot(Math.cos((i / 5) * TAU) * 0.095, 0.42 + Math.sin((i / 5) * TAU) * 0.095, 0.012, shade(c, -0.45));
      gloss(-0.12, 0.5, 0.018, 0.16, 0.35);
      return true;
    }
    case 'cone': {
      const c = pick('#ff8a2e');
      ground(0.38);
      const p = P2([[-0.065, -1], [0.065, -1], [0.26, -0.08], [-0.26, -0.08]]);
      const g = ctx.createLinearGradient(-0.26 * s, 0, 0.26 * s, 0);
      g.addColorStop(0, shade(c, lx > 0 ? 0.26 : -0.26));
      g.addColorStop(0.5, c);
      g.addColorStop(1, shade(c, lx > 0 ? -0.26 : 0.26));
      ctx.fillStyle = g;
      ctx.fill(p);
      clipFill(ctx, p, () => {
        for (const [y, h] of [[0.76, 0.14], [0.44, 0.16]]) {
          ctx.fillStyle = tinted(ctx, -0.26 * s, 0.26 * s, -y * s, -(y - h) * s, '#fffaf2', lx);
          ctx.fillRect(-0.4 * s, -y * s, 0.8 * s, h * s);
        }
      });
      ctx.strokeStyle = shade(c, -0.45);
      ctx.lineWidth = lw;
      ctx.stroke(p);
      box(-0.36, 0.09, 0.72, 0.09, shade(c, -0.08), 0.03);
      return true;
    }
    case 'log': {
      const c = pick('#96643f');
      ground(1.0);
      const p = P2([[-0.92, -0.34], [0.86, -0.34], [0.86, 0], [-0.92, 0], [-1.0, -0.06, -1.0, -0.28, -0.92, -0.34]]);
      ink(p, c, 0.36);
      clipFill(ctx, p, () => {
        for (let i = 0; i < 16; i++) line(ctx, (-0.95 + rand(i) * 1.6) * s, -(0.04 + rand(i * 3) * 0.28) * s, (-0.85 + rand(i) * 1.6 + 0.16) * s, -(0.04 + rand(i * 3) * 0.28) * s, alpha(shade(c, rand(i * 7) > 0.5 ? -0.4 : 0.25), 0.55), lw * 1.2);
        for (let i = 0; i < 9; i++) ellipse(ctx, (-0.85 + i * 0.2) * s, -0.345 * s, 0.13 * s, 0.045 * s, '#7fb05a');
      });
      ellipse(ctx, 0.86 * s, -0.17 * s, 0.085 * s, 0.17 * s, '#e8c391', 0, shade(c, -0.45), lw);
      for (const r of [0.7, 0.42, 0.18]) ellipse(ctx, 0.86 * s, -0.17 * s, 0.085 * r * s, 0.17 * r * s, undefined, 0, '#b98a58', lw * 0.8);
      return true;
    }
    case 'snowman': {
      ground(0.36);
      const ball = (y: number, r: number) => {
        const g = ctx.createRadialGradient(-lx * -0.3 * r * s - lx * r * 0.6 * s, -(y + r * 0.4) * s, r * 0.1 * s, 0, -y * s, r * s);
        g.addColorStop(0, '#ffffff');
        g.addColorStop(0.6, '#eef4fc');
        g.addColorStop(1, '#a9c0de');
        circle(ctx, 0, -y * s, r * s, g as unknown as string, '#7f97ba', lw);
      };
      for (const e of [-1, 1]) {
        line(ctx, e * 0.17 * s, -0.55 * s, e * 0.42 * s, -(0.72 + Math.sin(t * 2.4 + e) * 0.02) * s, '#6d4a35', 0.024 * s);
        line(ctx, e * 0.35 * s, -0.67 * s, e * 0.42 * s, -0.63 * s, '#6d4a35', 0.016 * s);
      }
      ball(0.235, 0.24);
      ball(0.54, 0.185);
      ball(0.79, 0.14);
      const scarf = isColor(o.color) ? String(o.color) : '#e0463e';
      ink(P2([[-0.14, -0.69], [0, -0.64, 0.14, -0.69], [0.15, -0.63], [0, -0.58, -0.15, -0.63]]), scarf, 0.69, 0.58);
      ink(P2([[0.05, -0.63], [0.13, -0.64], [0.16, -0.45], [0.07, -0.44]]), shade(scarf, -0.08), 0.64, 0.44);
      for (const y of [0.55, 0.47]) dot(-0.02, y, 0.016, '#3a3448');
      for (const e of [-1, 1]) {
        dot(e * 0.05, 0.825, 0.019, '#2c2838');
        dot(e * 0.05 - 0.005, 0.832, 0.006, '#ffffff');
        ellipse(ctx, e * 0.085 * s, -0.772 * s, 0.022 * s, 0.013 * s, 'rgba(244,120,120,0.4)');
      }
      ink(P2([[0, -0.81], [0.15, -0.785], [0, -0.77]]), '#ff9038', 0.81, 0.77);
      ctx.strokeStyle = '#3a3448';
      ctx.lineWidth = lw * 1.4;
      ctx.beginPath();
      ctx.arc(0, -0.775 * s, 0.06 * s, 0.35, Math.PI - 0.35);
      ctx.stroke();
      box(-0.17, 0.925, 0.34, 0.03, '#3a3650', 0.012);
      box(-0.11, 1.08, 0.22, 0.16, '#3a3650', 0.02);
      box(-0.11, 0.965, 0.22, 0.035, scarf, 0);
      return true;
    }
    case 'chest': {
      const c = pick('#a4673a');
      const open = clamp(num(o.open === true ? 1 : o.open, 0), 0, 1);
      ground(0.56);
      const gold = '#f0bf4a';
      ctx.save();
      ctx.translate(-0.5 * s * open * 0, -0.5 * s);
      ctx.scale(1, 1 - open * 0.45);
      const lid = P2([[-0.52, 0], [-0.52, -0.3, -0.36, -0.4, 0, -0.4], [0.36, -0.4, 0.52, -0.3, 0.52, 0]]);
      ink(lid, shade(c, open > 0.1 ? -0.2 : 0.04), 0.4, 0);
      clipFill(ctx, lid, () => {
        for (const y of [0.13, 0.26]) line(ctx, -0.6 * s, -y * s, 0.6 * s, -y * s, alpha(shade(c, -0.5), 0.45), lw);
        for (const x of [-0.4, 0.32]) rect(ctx, x * s, -0.45 * s, 0.08 * s, 0.5 * s, gold);
      });
      ctx.restore();
      if (open > 0.15) {
        halo(ctx, 0, -0.55 * s, 0.6 * s, '#ffd36b', 0.7 * open);
        for (let i = 0; i < 16; i++) dot(-0.42 + (i % 8) * 0.12, 0.5 + Math.floor(i / 8) * 0.05 + rand(i) * 0.03, 0.055, i % 5 === 2 ? '#e2606a' : i % 7 === 3 ? '#5aa9e0' : gold, true);
      }
      box(-0.52, 0.5, 1.04, 0.5, c, 0.03);
      for (const y of [0.17, 0.33]) line(ctx, -0.51 * s, -y * s, 0.51 * s, -y * s, alpha(shade(c, -0.5), 0.45), lw);
      for (const x of [-0.4, 0.32]) box(x, 0.5, 0.08, 0.5, gold, 0);
      box(-0.54, 0.53, 1.08, 0.075, gold, 0.015);
      box(-0.08, 0.56, 0.16, 0.19, shade(gold, 0.1), 0.03);
      dot(0, 0.485, 0.024, '#4a2f22');
      line(ctx, 0, -0.48 * s, 0, -0.42 * s, '#4a2f22', 0.02 * s);
      return true;
    }
    case 'gift': {
      const c = pick('#e2504a');
      const rib = isColor(o.second) ? String(o.second) : '#ffd45a';
      ground(0.48);
      box(-0.4, 0.62, 0.8, 0.62, c, 0.02);
      for (let i = 0; i < 12; i++) dot(-0.33 + (i % 4) * 0.215 + (Math.floor(i / 4) % 2) * 0.05, 0.1 + Math.floor(i / 4) * 0.19, 0.016, alpha('#ffffff', 0.45));
      box(-0.075, 0.62, 0.15, 0.62, rib, 0);
      rect(ctx, -0.4 * s, -0.62 * s, 0.8 * s, 0.05 * s, 'rgba(40,10,30,0.22)');
      box(-0.45, 0.76, 0.9, 0.17, shade(c, 0.1), 0.02);
      box(-0.075, 0.76, 0.15, 0.17, shade(rib, 0.05), 0);
      bow(0, 0.78, 1, rib);
      return true;
    }
    case 'ball': {
      ground(0.36);
      const r = 0.5 * s;
      ctx.save();
      ctx.translate(0, -r);
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, TAU);
      ctx.fillStyle = '#ffffff';
      ctx.fill();
      ctx.clip();
      ctx.save();
      ctx.rotate(num(o.roll, 0) + num(o.speed, 0) * t);
      const dark = isColor(o.color) ? String(o.color) : '#33364a';
      const pent = (cx: number, cy: number, q: number, a: number) => {
        const pts: number[][] = [];
        for (let i = 0; i < 5; i++) pts.push([cx + Math.cos(a + (i / 5) * TAU) * q, cy + Math.sin(a + (i / 5) * TAU) * q]);
        polygon(ctx, pts as [number, number][], dark);
      };
      pent(0, 0, r * 0.32, -Math.PI / 2);
      for (let i = 0; i < 5; i++) {
        const a = -Math.PI / 2 + (i / 5) * TAU;
        line(ctx, Math.cos(a) * r * 0.32, Math.sin(a) * r * 0.32, Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62, '#8d95ab', lw * 1.4);
        pent(Math.cos(a) * r * 0.9, Math.sin(a) * r * 0.9, r * 0.3, a + Math.PI);
        const b = a + TAU / 10;
        line(ctx, Math.cos(a) * r * 0.62, Math.sin(a) * r * 0.62, Math.cos(b) * r * 0.74, Math.sin(b) * r * 0.74, '#8d95ab', lw * 1.4);
        line(ctx, Math.cos(b) * r * 0.74, Math.sin(b) * r * 0.74, Math.cos(a + TAU / 5) * r * 0.62, Math.sin(a + TAU / 5) * r * 0.62, '#8d95ab', lw * 1.4);
        line(ctx, Math.cos(b) * r * 0.74, Math.sin(b) * r * 0.74, Math.cos(b) * r, Math.sin(b) * r, '#8d95ab', lw * 1.4);
      }
      ctx.restore();
      const g = ctx.createRadialGradient(-lx * -0.35 * r - lx * 0.7 * r, -r * 0.4, r * 0.1, 0, 0, r);
      g.addColorStop(0, 'rgba(255,255,255,0.4)');
      g.addColorStop(0.55, 'rgba(255,255,255,0)');
      g.addColorStop(1, 'rgba(30,24,70,0.4)');
      ctx.fillStyle = g;
      ctx.fillRect(-r, -r, r * 2, r * 2);
      ctx.restore();
      circle(ctx, 0, -r, r, undefined, '#6b728a', lw);
      return true;
    }
    case 'guitar': {
      const c = pick('#d98a3e');
      box(-0.035, 1.0, 0.07, 0.56, '#6d4632', 0.01);
      for (let i = 0; i < 8; i++) rect(ctx, -0.035 * s, -(0.88 - i * 0.045) * s, 0.07 * s, 0.006 * s, '#d9cdb8');
      ink(P2([[-0.055, -0.89], [-0.065, -1.04], [-0.02, -1.07, 0.02, -1.07, 0.065, -1.04], [0.055, -0.89]]), '#573524', 1.07, 0.89);
      for (const e of [-1, 1]) for (let i = 0; i < 3; i++) dot(e * 0.078, 1.02 - i * 0.045, 0.014, '#e8ddc8', true);
      const body = P2([[0, -0.52], [0.13, -0.53, 0.2, -0.47, 0.19, -0.38], [0.18, -0.31, 0.27, -0.27, 0.27, -0.15], [0.27, -0.02, 0.13, 0, 0, 0], [-0.13, 0, -0.27, -0.02, -0.27, -0.15], [-0.27, -0.27, -0.18, -0.31, -0.19, -0.38], [-0.2, -0.47, -0.13, -0.53, 0, -0.52]]);
      const g = ctx.createRadialGradient(0, -0.24 * s, 0.03 * s, 0, -0.24 * s, 0.34 * s);
      g.addColorStop(0, shade(c, 0.34));
      g.addColorStop(0.6, c);
      g.addColorStop(1, shade(c, -0.45));
      ctx.fillStyle = g;
      ctx.fill(body);
      ctx.strokeStyle = shade(c, -0.6);
      ctx.lineWidth = lw;
      ctx.stroke(body);
      dot(0, 0.32, 0.078, '#f4dcb4');
      dot(0, 0.32, 0.064, '#3f2620');
      box(-0.095, 0.125, 0.19, 0.034, '#573524', 0.01);
      for (let i = 0; i < 6; i++) line(ctx, (-0.024 + i * 0.0096) * s, -0.98 * s, (-0.032 + i * 0.0128) * s, -0.115 * s, 'rgba(255,250,236,0.85)', Math.max(1, s * 0.0035));
      gloss(-0.17, 0.2, 0.02, 0.07, 0.3, 0.2);
      return true;
    }
    case 'cactus': {
      const c = pick('#5fae6a');
      ground(0.24);
      const arm = (pts: number[][], w: number) => {
        const p = pLine(pts.map((q) => [q[0] * s, -q[1] * s]));
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (const [col, k] of [[shade(c, -0.45), 1.1], [shade(c, -0.12), 1], [c, 0.72], [shade(c, 0.2), 0.24]] as [string, number][]) {
          ctx.strokeStyle = col;
          ctx.lineWidth = w * k * s;
          ctx.stroke(p);
        }
      };
      arm([[-0.05, 0.34], [-0.25, 0.36], [-0.27, 0.6]], 0.13);
      arm([[0.05, 0.48], [0.25, 0.5], [0.26, 0.76]], 0.12);
      arm([[0, 0.05], [0, 0.88]], 0.23);
      for (let i = 0; i < 14; i++) {
        const x = (i % 2 ? 0.05 : -0.055) + (rand(i) - 0.5) * 0.03;
        const y = 0.12 + i * 0.056;
        line(ctx, x * s, -y * s, (x + 0.02) * s, -(y + 0.018) * s, '#f4fbe6', lw * 0.8);
        line(ctx, x * s, -y * s, (x - 0.02) * s, -(y + 0.018) * s, '#f4fbe6', lw * 0.8);
      }
      for (const [x, y] of [[0, 1.0], [0.26, 0.83]]) {
        for (let i = 0; i < 5; i++) ellipse(ctx, (x + Math.cos((i / 5) * TAU) * 0.032) * s, -(y + Math.sin((i / 5) * TAU) * 0.032) * s, 0.03 * s, 0.022 * s, '#ff7fae', (i / 5) * TAU);
        dot(x, y, 0.018, '#ffd45a');
      }
      return true;
    }
    case 'sword': {
      const c = pick('#d9e0ec');
      const blade = P2([[-0.045, -0.24], [-0.04, -0.9], [0, -1], [0.04, -0.9], [0.045, -0.24]]);
      const g = ctx.createLinearGradient(-0.045 * s, 0, 0.045 * s, 0);
      g.addColorStop(0, shade(c, 0.5));
      g.addColorStop(0.49, shade(c, 0.1));
      g.addColorStop(0.51, shade(c, -0.18));
      g.addColorStop(1, shade(c, -0.04));
      ctx.fillStyle = g;
      ctx.fill(blade);
      ctx.strokeStyle = shade(c, -0.45);
      ctx.lineWidth = lw;
      ctx.stroke(blade);
      box(-0.16, 0.27, 0.32, 0.055, '#f0c65a', 0.02);
      box(-0.027, 0.215, 0.054, 0.17, '#7a4630', 0.01);
      dot(0, 0.03, 0.04, '#f0c65a', true);
      dot(0, 0.243, 0.022, '#e0463e');
      return true;
    }
    case 'shield': {
      const c = pick('#3f6fc0');
      const rim = P2([[0, -1], [0.16, -0.94, 0.3, -0.93, 0.4, -0.93], [0.43, -0.5, 0.3, -0.16, 0, 0], [-0.3, -0.16, -0.43, -0.5, -0.4, -0.93], [-0.3, -0.93, -0.16, -0.94, 0, -1]]);
      ink(rim, '#c9d2e2', 1);
      const face = P2([[0, -0.93], [0.14, -0.88, 0.25, -0.87, 0.335, -0.87], [0.355, -0.5, 0.25, -0.22, 0, -0.075], [-0.25, -0.22, -0.355, -0.5, -0.335, -0.87], [-0.25, -0.87, -0.14, -0.88, 0, -0.93]]);
      ink(face, c, 0.93, 0.07);
      clipFill(ctx, face, () => {
        rect(ctx, 0, -s, 0.5 * s, 0.5 * s, shade(c, -0.22));
        rect(ctx, -0.5 * s, -0.5 * s, 0.5 * s, 0.5 * s, shade(c, -0.22));
      });
      star(ctx, 0, -0.55 * s, 0.17 * s, '#ffd766');
      gloss(-0.2, 0.78, 0.03, 0.11, 0.35, 0.2);
      return true;
    }
    case 'wand': {
      ctx.save();
      ctx.rotate(0.3);
      box(-0.025, 0.72, 0.05, 0.72, '#6a4a80', 0.02);
      box(-0.028, 0.72, 0.056, 0.09, '#f0c65a', 0.01);
      halo(ctx, 0, -0.84 * s, 0.42 * s, '#ffe48a', 0.75);
      star(ctx, 0, -0.84 * s, 0.16 * s, pick('#ffd23f'));
      for (let i = 0; i < 5; i++) {
        const k = (t * 0.8 + i / 5) % 1;
        const a = i * 2.4 + t;
        star(ctx, Math.cos(a) * (0.12 + k * 0.3) * s, (-0.84 + Math.sin(a) * (0.12 + k * 0.3)) * s, 0.035 * s * (1 - k), '#fff3b8');
      }
      ctx.restore();
      return true;
    }
    case 'balloon': {
      const c = pick('#e0504a');
      const sw = Math.sin(t * 1.6 + num(o.seed, 0)) * 0.035;
      ctx.strokeStyle = 'rgba(90,80,110,0.7)';
      ctx.lineWidth = lw * 0.8;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(-0.05 * s, -0.16 * s, (0.05 + sw) * s, -0.3 * s, sw * s, -0.45 * s);
      ctx.stroke();
      ctx.translate(sw * s, 0);
      ink(P2([[0, -0.46], [-0.035, -0.42], [0.035, -0.42]]), shade(c, -0.1), 0.46, 0.42);
      const p = P2([[0, -0.455], [-0.14, -0.5, -0.235, -0.64, -0.235, -0.765], [-0.235, -0.91, -0.13, -1, 0, -1], [0.13, -1, 0.235, -0.91, 0.235, -0.765], [0.235, -0.64, 0.14, -0.5, 0, -0.455]]);
      const g = ctx.createRadialGradient(-lx * -0.09 * s - lx * 0.17 * s, -0.87 * s, 0.02 * s, 0, -0.74 * s, 0.32 * s);
      g.addColorStop(0, shade(c, 0.5));
      g.addColorStop(0.5, c);
      g.addColorStop(1, shade(c, -0.26));
      ctx.fillStyle = g;
      ctx.fill(p);
      ctx.strokeStyle = shade(c, -0.45);
      ctx.lineWidth = lw * 0.8;
      ctx.stroke(p);
      ellipse(ctx, -lx * 0.1 * s, -0.87 * s, 0.03 * s, 0.06 * s, 'rgba(255,255,255,0.6)', 0.5 * lx);
      if (typeof o.label === 'string') text(ctx, o.label, 0, -0.75 * s, { size: s * 0.16, color: '#ffffff', weight: 800, font: 'display', maxWidth: 0.4 * s });
      return true;
    }
    case 'lantern': {
      const c = pick('#4a4f66');
      ground(0.26);
      ctx.strokeStyle = c;
      ctx.lineWidth = 0.03 * s;
      ctx.beginPath();
      ctx.arc(0, -0.78 * s, 0.15 * s, Math.PI, TAU);
      ctx.stroke();
      halo(ctx, 0, -0.38 * s, 0.75 * s, '#ffc35a', 0.6 + 0.06 * Math.sin(t * 9));
      box(-0.17, 0.62, 0.34, 0.5, '#ffdf96', 0.03);
      flame(ctx, 0, -0.16 * s, 0.32 * s, t);
      for (const x of [-0.17, -0.015, 0.14]) box(x, 0.62, 0.03, 0.5, c, 0);
      box(-0.22, 0.13, 0.44, 0.13, c, 0.03);
      ink(P2([[-0.22, -0.61], [-0.1, -0.78], [0.1, -0.78], [0.22, -0.61]]), c, 0.78, 0.6);
      return true;
    }
    case 'basket': {
      const c = pick('#c98f52');
      ground(0.44);
      ctx.strokeStyle = shade(c, -0.25);
      ctx.lineWidth = 0.05 * s;
      ctx.beginPath();
      ctx.ellipse(0, -0.5 * s, 0.33 * s, 0.46 * s, 0, Math.PI, TAU);
      ctx.stroke();
      const goods = ['#e0504a', '#7fb84f', '#f2a83c', '#e0504a', '#9a6fc0', '#f2d04a'];
      for (let i = 0; i < 6; i++) dot(-0.28 + i * 0.112, 0.54 + (i % 2) * 0.05, 0.095, goods[i], true);
      const p = P2([[-0.43, -0.52], [0.43, -0.52], [0.34, -0.04], [0.33, 0, 0.29, 0], [-0.29, 0], [-0.33, 0, -0.34, -0.04]]);
      ink(p, c, 0.52);
      clipFill(ctx, p, () => {
        for (let r = 0; r < 6; r++) for (let i = -5; i < 6; i++) rect(ctx, (i * 0.09 + (r % 2 ? 0.045 : 0)) * s, -(0.46 - r * 0.082) * s, 0.075 * s, 0.05 * s, alpha(shade(c, r % 2 ? 0.2 : -0.2), 0.55), 0.02 * s);
      });
      box(-0.46, 0.56, 0.92, 0.075, shade(c, 0.12), 0.03);
      return true;
    }
    case 'key': {
      const c = pick('#f0bf4a');
      ctx.lineCap = 'round';
      for (const [col, w] of [[shade(c, -0.45), 0.105], [c, 0.082]] as [string, number][]) {
        ctx.strokeStyle = col;
        ctx.lineWidth = w * s;
        ctx.beginPath();
        ctx.arc(0, -0.8 * s, 0.15 * s, 0, TAU);
        ctx.moveTo(0, -0.64 * s);
        ctx.lineTo(0, -0.05 * s);
        ctx.moveTo(0, -0.09 * s);
        ctx.lineTo(0.16 * s, -0.09 * s);
        ctx.moveTo(0, -0.25 * s);
        ctx.lineTo(0.12 * s, -0.25 * s);
        ctx.stroke();
      }
      gloss(-0.07, 0.9, 0.05, 0.016, 0.7, -0.6);
      return true;
    }
    case 'crown': {
      const c = pick('#f2bd3c');
      ground(0.42);
      ink(P2([[-0.42, -0.12], [-0.5, -0.78], [-0.24, -0.46], [0, -0.95], [0.24, -0.46], [0.5, -0.78], [0.42, -0.12]]), c, 0.95, 0.1);
      box(-0.44, 0.24, 0.88, 0.22, shade(c, 0.06), 0.04);
      for (const [x, y, r] of [[-0.5, 0.81, 0.06], [0, 0.98, 0.07], [0.5, 0.81, 0.06]]) dot(x, y, r, '#fff0b8', true);
      for (const [x, col] of [[-0.27, '#4a9be0'], [0, '#e0463e'], [0.27, '#4fae6a']] as [number, string][]) {
        dot(x, 0.13, 0.055, col, true);
        dot(x - 0.015, 0.145, 0.016, 'rgba(255,255,255,0.8)');
      }
      return true;
    }
    default:
      return false;
  }
}
function propArt(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  const s = Math.max(4, num(size, 100));
  const t = num(o.t, 0);
  const col = (o.color as string) ?? '';
  const out = '#1f1a29';
  const ow = Math.max(1, s * 0.02);
  ctx.save();
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (smallArt(ctx, kind, s, t, o)) {
    ctx.restore();
    return;
  }
  switch (String(kind).toLowerCase()) {
    case 'coffee':
    case 'cup':
    case 'mug':
      cup(ctx, 0, 0, s * 0.95, t, { color: isColor(col) ? col : undefined });
      break;
    case 'plainmug':
      rect(ctx, -s * 0.32, -s, s * 0.64, s, col || '#ffffff', s * 0.08, out, ow);
      ctx.beginPath();
      ctx.arc(s * 0.36, -s * 0.5, s * 0.18, -Math.PI / 2, Math.PI / 2);
      ctx.strokeStyle = out;
      ctx.lineWidth = s * 0.08;
      ctx.stroke();
      for (let i = 0; i < 2; i++) {
        ctx.globalAlpha = 0.35;
        const k = (t * 0.6 + i * 0.5) % 1;
        circle(ctx, -s * 0.1 + i * s * 0.2 + Math.sin(t * 3 + i) * s * 0.05, -s * (1.15 + k * 0.6), s * 0.1 * (1 - k), '#ffffff');
        ctx.globalAlpha = 1;
      }
      break;
    case 'flag': {
      const own = isColor(o.color) ? String(o.color) : '#ff7a2b';
      const f = FLAGS[String(o.kind ?? 'plain')] ?? (Array.isArray(o.kind) ? (o.kind as string[]) : [own]);
      const pole = o.pole !== false;
      if (pole) {
        line(ctx, 0, 0, 0, -s, '#c9b27a', s * 0.03);
        circle(ctx, 0, -s, s * 0.035, '#e6cf8f');
      }
      const fw = s * 0.48;
      const fh = s * 0.32;
      const top = -s * 0.96;
      ctx.save();
      ctx.beginPath();
      for (let i = 0; i <= 12; i++) {
        const k = i / 12;
        ctx.lineTo(k * fw, top + Math.sin(t * 4 + k * 5) * s * 0.02 * k);
      }
      for (let i = 12; i >= 0; i--) {
        const k = i / 12;
        ctx.lineTo(k * fw, top + fh + Math.sin(t * 4 + k * 5) * s * 0.02 * k);
      }
      ctx.closePath();
      ctx.clip();
      const key0 = String(o.kind ?? 'plain');
      if (f.length === 1) {
        const g = ctx.createLinearGradient(0, 0, fw, 0);
        for (let i = 0; i <= 4; i++) g.addColorStop(i / 4, shade(f[0], i % 2 ? 0.12 : -0.1));
        ctx.fillStyle = g;
        ctx.fillRect(0, top - s * 0.05, fw, fh + s * 0.1);
        if (typeof o.label === 'string') text(ctx, o.label, fw / 2, top + fh / 2, { size: fh * 0.34, font: 'display', weight: 800, color: '#ffffff', align: 'center', maxWidth: fw * 0.9 });
      } else if (key0 === 'eu') {
        rect(ctx, 0, top - s * 0.05, fw, fh + s * 0.1, f[0]);
        for (let i = 0; i < 12; i++) star(ctx, fw / 2 + Math.cos((i / 12) * TAU) * fh * 0.33, top + fh / 2 + Math.sin((i / 12) * TAU) * fh * 0.33, fh * 0.06, f[1]);
      } else if (key0 === 'us') {
        for (let i = 0; i < 7; i++) rect(ctx, 0, top - s * 0.05 + i * (fh + s * 0.1) / 7, fw, (fh + s * 0.1) / 14, f[0]);
        rect(ctx, 0, top - s * 0.05, fw * 0.42, fh * 0.55, f[2]);
      } else if (key0 === 'uk') {
        rect(ctx, 0, top - s * 0.05, fw, fh + s * 0.1, f[0]);
        line(ctx, 0, top, fw, top + fh, '#ffffff', fh * 0.2);
        line(ctx, fw, top, 0, top + fh, '#ffffff', fh * 0.2);
        rect(ctx, fw * 0.42, top - s * 0.05, fw * 0.16, fh + s * 0.1, '#ffffff');
        rect(ctx, 0, top + fh * 0.38, fw, fh * 0.24, '#ffffff');
        rect(ctx, fw * 0.46, top - s * 0.05, fw * 0.08, fh + s * 0.1, f[2]);
        rect(ctx, 0, top + fh * 0.43, fw, fh * 0.14, f[2]);
      } else if (key0 === 'jp') {
        rect(ctx, 0, top - s * 0.05, fw, fh + s * 0.1, f[0]);
        circle(ctx, fw / 2, top + fh / 2, fh * 0.28, f[1]);
      } else if (key0 === 'de') {
        f.forEach((c, i) => rect(ctx, 0, top - s * 0.05 + i * (fh + s * 0.1) / 3, fw, (fh + s * 0.1) / 3 + 1, c));
      } else {
        f.forEach((c, i) => rect(ctx, (i * fw) / f.length, top - s * 0.05, fw / f.length + 1, fh + s * 0.1, c));
      }
      ctx.restore();
      break;
    }
    case 'suitcase':
    case 'luggage':
    case 'bag':
      rect(ctx, -s * 0.45, -s * 0.8, s * 0.9, s * 0.8, col || '#7a4b2a', s * 0.08, out, ow);
      rect(ctx, -s * 0.16, -s * 0.95, s * 0.32, s * 0.16, 'rgba(0,0,0,0)', s * 0.05, out, s * 0.05);
      rect(ctx, -s * 0.45, -s * 0.5, s * 0.9, s * 0.06, shade(col || '#7a4b2a', -0.25));
      rect(ctx, -s * 0.2, -s * 0.62, s * 0.18, s * 0.1, '#f4f1ea', s * 0.02);
      break;
    case 'briefcase':
      rect(ctx, -s * 0.5, -s * 0.62, s, s * 0.62, col || '#2b2f3a', s * 0.06, out, ow);
      rect(ctx, -s * 0.16, -s * 0.74, s * 0.32, s * 0.14, 'rgba(0,0,0,0)', s * 0.04, out, s * 0.05);
      rect(ctx, -s * 0.06, -s * 0.42, s * 0.12, s * 0.1, '#e6cf8f', s * 0.02);
      break;
    case 'mask':
    case 'oxygen': {
      const sw = Math.sin(t * 3) * s * 0.06;
      line(ctx, 0, -s * 1.6, sw, -s * 0.5, '#e9e9ee', s * 0.04);
      ellipse(ctx, sw, -s * 0.3, s * 0.26, s * 0.3, col || '#ffd23f', 0, out, ow);
      ellipse(ctx, sw, -s * 0.3, s * 0.16, s * 0.18, shade(col || '#ffd23f', -0.15));
      line(ctx, sw - s * 0.26, -s * 0.36, sw + s * 0.26, -s * 0.36, '#e9e9ee', s * 0.03);
      break;
    }
    case 'vest':
    case 'lifevest':
      polygon(ctx, [[-s * 0.4, -s], [-s * 0.12, -s], [0, -s * 0.7], [s * 0.12, -s], [s * 0.4, -s], [s * 0.45, -s * 0.1], [0, 0], [-s * 0.45, -s * 0.1]], col || '#ffb000', out, ow);
      line(ctx, -s * 0.4, -s * 0.4, s * 0.4, -s * 0.4, '#e9e9ee', s * 0.05);
      break;
    case 'parachute': {
      const sway = Math.sin(t * 1.6) * 0.08;
      ctx.rotate(sway);
      const cw = s * 1.1;
      ctx.beginPath();
      ctx.moveTo(-cw, -s * 1.2);
      ctx.quadraticCurveTo(-cw, -s * 2.3, 0, -s * 2.3);
      ctx.quadraticCurveTo(cw, -s * 2.3, cw, -s * 1.2);
      for (let i = 4; i >= -4; i--) ctx.quadraticCurveTo(cw * ((i + 0.5) / 4), -s * 1.32, cw * (i / 4), -s * 1.2);
      ctx.closePath();
      ctx.fillStyle = col || '#ff5d3b';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let i = -3; i <= 3; i += 2) {
        ctx.beginPath();
        ctx.moveTo(cw * (i / 4), -s * 1.22);
        ctx.quadraticCurveTo(cw * (i / 4) * 0.7, -s * 2.1, 0, -s * 2.3);
        ctx.strokeStyle = 'rgba(255,255,255,0.5)';
        ctx.lineWidth = s * 0.05;
        ctx.stroke();
      }
      for (let i = -4; i <= 4; i += 2) line(ctx, cw * (i / 4), -s * 1.2, 0, -s * 0.02, 'rgba(40,40,50,0.7)', Math.max(1, s * 0.012));
      break;
    }
    case 'book':
      rect(ctx, -s * 0.38, -s, s * 0.76, s, col || '#c0392b', s * 0.04, out, ow);
      rect(ctx, -s * 0.38, -s, s * 0.1, s, shade(col || '#c0392b', -0.25));
      rect(ctx, -s * 0.15, -s * 0.8, s * 0.4, s * 0.08, 'rgba(255,255,255,0.6)', s * 0.02);
      break;
    case 'clipboard':
      rect(ctx, -s * 0.36, -s, s * 0.72, s, '#a0703f', s * 0.05, out, ow);
      rect(ctx, -s * 0.28, -s * 0.88, s * 0.56, s * 0.8, '#ffffff', s * 0.02);
      rect(ctx, -s * 0.14, -s * 1.04, s * 0.28, s * 0.12, '#9aa3ad', s * 0.03);
      for (let i = 0; i < 4; i++) rect(ctx, -s * 0.2, -s * (0.7 - i * 0.14), s * 0.4, s * 0.03, '#c3c9d2');
      break;
    case 'money':
    case 'cash':
      for (let i = 0; i < 5; i++) rect(ctx, -s * 0.45, -s * 0.12 * (i + 1), s * 0.9, s * 0.11, i === 4 ? '#43a047' : '#2e7d32', s * 0.02, out, ow * 0.6);
      text(ctx, '$', 0, -s * 0.54, { size: s * 0.12, color: '#c8f7c5', weight: 900, font: 'clean' });
      break;
    case 'trophy':
      rect(ctx, -s * 0.25, -s * 0.12, s * 0.5, s * 0.12, '#5a3a26', s * 0.02);
      rect(ctx, -s * 0.06, -s * 0.4, s * 0.12, s * 0.3, col || '#f5c242');
      ctx.beginPath();
      ctx.moveTo(-s * 0.32, -s);
      ctx.lineTo(s * 0.32, -s);
      ctx.quadraticCurveTo(s * 0.3, -s * 0.42, 0, -s * 0.4);
      ctx.quadraticCurveTo(-s * 0.3, -s * 0.42, -s * 0.32, -s);
      ctx.fillStyle = col || '#f5c242';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      break;
    case 'clock': {
      circle(ctx, 0, -s * 0.5, s * 0.48, '#ffffff', out, ow * 2);
      const hh = (t / 3600) * TAU + num(o.hour, 10) * (TAU / 12);
      const mm = (t / 60) * TAU * 6;
      line(ctx, 0, -s * 0.5, Math.sin(hh) * s * 0.22, -s * 0.5 - Math.cos(hh) * s * 0.22, out, s * 0.05);
      line(ctx, 0, -s * 0.5, Math.sin(mm) * s * 0.34, -s * 0.5 - Math.cos(mm) * s * 0.34, out, s * 0.03);
      break;
    }
    case 'sign': {
      line(ctx, 0, 0, 0, -s * 0.6, '#7a5a3a', s * 0.06);
      rect(ctx, -s * 0.55, -s, s * 1.1, s * 0.42, col || '#f6e7c1', s * 0.04, out, ow);
      if (o.text) text(ctx, String(o.text), 0, -s * 0.79, { size: s * 0.14, color: '#2b2118', weight: 800, font: 'condensed', maxWidth: s * 1 });
      break;
    }
    case 'bottle':
      rect(ctx, -s * 0.16, -s * 0.75, s * 0.32, s * 0.75, col || 'rgba(120,200,255,0.75)', s * 0.08, out, ow);
      rect(ctx, -s * 0.07, -s, s * 0.14, s * 0.28, col || 'rgba(120,200,255,0.75)', s * 0.03, out, ow);
      rect(ctx, -s * 0.16, -s * 0.5, s * 0.32, s * 0.2, '#ffffff');
      break;
    case 'trash':
    case 'bin':
      polygon(ctx, [[-s * 0.32, -s * 0.9], [s * 0.32, -s * 0.9], [s * 0.26, 0], [-s * 0.26, 0]], col || '#7d8a96', out, ow);
      rect(ctx, -s * 0.36, -s, s * 0.72, s * 0.12, shade(col || '#7d8a96', -0.2), s * 0.03, out, ow);
      break;
    case 'lamp':
      line(ctx, 0, 0, 0, -s * 0.8, '#2c2c2c', s * 0.04);
      polygon(ctx, [[-s * 0.22, -s * 0.72], [s * 0.22, -s * 0.72], [s * 0.13, -s], [-s * 0.13, -s]], col || '#f4d8a0', out, ow);
      break;
    case 'pizza':
      polygon(ctx, [[0, 0], [-s * 0.4, -s], [s * 0.4, -s]], '#f6c453', out, ow);
      rect(ctx, -s * 0.42, -s * 1.06, s * 0.84, s * 0.12, '#c8843a', s * 0.06);
      [[-0.12, -0.7], [0.1, -0.5], [0.0, -0.82]].forEach(([a, b]) => circle(ctx, s * a, s * b, s * 0.07, '#c0392b'));
      break;
    case 'extinguisher':
      rect(ctx, -s * 0.16, -s * 0.85, s * 0.32, s * 0.85, '#d32f2f', s * 0.12, out, ow);
      rect(ctx, -s * 0.06, -s, s * 0.12, s * 0.16, '#2b2b2b');
      line(ctx, s * 0.05, -s * 0.95, s * 0.3, -s * 0.6, '#2b2b2b', s * 0.05);
      break;
    case 'rock':
    case 'boulder': {
      const c = col || '#8a8f99';
      polygon(ctx, [[-s * 0.6, 0], [-s * 0.5, -s * 0.45], [-s * 0.15, -s * 0.75], [s * 0.3, -s * 0.65], [s * 0.6, -s * 0.25], [s * 0.55, 0]], c, out, ow);
      polygon(ctx, [[-s * 0.15, -s * 0.75], [s * 0.3, -s * 0.65], [s * 0.1, -s * 0.4], [-s * 0.3, -s * 0.45]], shade(c, 0.15));
      break;
    }
    case 'bush':
    case 'hedge': {
      const c = col || '#3f8f4a';
      for (const [dx, dy, r] of [[-0.35, -0.35, 0.38], [0.35, -0.35, 0.38], [0, -0.55, 0.45]]) circle(ctx, s * dx, s * dy, s * r, shade(c, dx * 0.2), out, ow);
      rect(ctx, -s * 0.6, -s * 0.35, s * 1.2, s * 0.35, shade(c, -0.05));
      break;
    }
    case 'flowers':
    case 'flower':
      for (let i = 0; i < 5; i++) {
        const fx2 = (i - 2) * s * 0.18;
        const fh = s * (0.6 + rand(i) * 0.4);
        line(ctx, fx2, 0, fx2 + Math.sin(t * 2 + i) * s * 0.03, -fh, '#3f8f4a', s * 0.03);
        for (let k = 0; k < 5; k++) circle(ctx, fx2 + Math.cos((k / 5) * TAU) * s * 0.06, -fh + Math.sin((k / 5) * TAU) * s * 0.06, s * 0.05, col || ['#ff6f91', '#ffd23f', '#c86dd7', '#ff8a5c', '#ffffff'][i]);
        circle(ctx, fx2, -fh, s * 0.04, '#ffb703');
      }
      break;
    case 'palm': {
      const sway = Math.sin(t * 1.2) * s * 0.02;
      ctx.beginPath();
      ctx.moveTo(-s * 0.04, 0);
      ctx.quadraticCurveTo(s * 0.12, -s * 0.5, s * 0.05 + sway, -s);
      ctx.lineTo(s * 0.11 + sway, -s);
      ctx.quadraticCurveTo(s * 0.2, -s * 0.5, s * 0.06, 0);
      ctx.closePath();
      ctx.fillStyle = '#9a6b3a';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let k = 0; k < 6; k++) {
        const a = -Math.PI / 2 + (k - 2.5) * 0.55 + Math.sin(t * 1.5 + k) * 0.05;
        ctx.save();
        ctx.translate(s * 0.08 + sway, -s);
        ctx.rotate(a);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.quadraticCurveTo(s * 0.25, -s * 0.12, s * 0.48, s * 0.06);
        ctx.quadraticCurveTo(s * 0.25, s * 0.02, 0, 0);
        ctx.fillStyle = k % 2 ? '#2f9e4a' : '#3fb55a';
        ctx.fill();
        ctx.strokeStyle = out;
        ctx.lineWidth = ow;
        ctx.stroke();
        ctx.restore();
      }
      for (let k = 0; k < 3; k++) circle(ctx, s * (0.04 + k * 0.04) + sway, -s * 0.96, s * 0.035, '#7a4a22');
      break;
    }
    case 'cactus': {
      const c = col || '#3f9a4a';
      const w = s * 0.18;
      rect(ctx, -w / 2, -s, w, s, c, w / 2, out, ow);
      rect(ctx, -w * 1.8, -s * 0.62, w * 0.7, s * 0.3, c, w * 0.35, out, ow);
      rect(ctx, -w * 1.8, -s * 0.42, w * 1.4, w * 0.6, c, w * 0.3, out, ow);
      rect(ctx, w * 1.1, -s * 0.78, w * 0.7, s * 0.32, c, w * 0.35, out, ow);
      rect(ctx, w * 0.4, -s * 0.52, w * 1.4, w * 0.6, c, w * 0.3, out, ow);
      for (let k = 0; k < 6; k++) line(ctx, -w * 0.15, -s * (0.15 + k * 0.14), w * 0.15, -s * (0.15 + k * 0.14), shade(c, -0.25), ow);
      break;
    }
    case 'mushroom':
      rect(ctx, -s * 0.12, -s * 0.5, s * 0.24, s * 0.5, '#f4ead8', s * 0.08, out, ow);
      ctx.beginPath();
      ctx.ellipse(0, -s * 0.5, s * 0.45, s * 0.38, 0, Math.PI, TAU);
      ctx.closePath();
      ctx.fillStyle = col || '#e53935';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (const [dx, dy] of [[-0.2, -0.65], [0.15, -0.72], [0.28, -0.56]]) circle(ctx, s * dx, s * dy, s * 0.06, '#ffffff');
      break;
    case 'fence':
      fenceRow(ctx, -s, s, 0, s * 0.6, col || '#f4f1ea');
      break;
    case 'mailbox':
      line(ctx, 0, 0, 0, -s * 0.6, '#7a5a3a', s * 0.07);
      rect(ctx, -s * 0.2, -s * 0.85, s * 0.4, s * 0.25, col || '#3e6fd8', s * 0.1, out, ow);
      rect(ctx, s * 0.12, -s * 0.98, s * 0.04, s * 0.15, '#e53935');
      break;
    case 'bench':
      rect(ctx, -s * 0.5, -s * 0.55, s, s * 0.08, '#8a5a3a', s * 0.02, out, ow);
      rect(ctx, -s * 0.5, -s * 0.32, s, s * 0.07, '#8a5a3a', s * 0.02, out, ow);
      line(ctx, -s * 0.42, -s * 0.25, -s * 0.42, 0, '#2b2f3a', s * 0.04);
      line(ctx, s * 0.42, -s * 0.25, s * 0.42, 0, '#2b2f3a', s * 0.04);
      break;
    case 'campfire':
    case 'fire': {
      for (const e of [-1, 1]) {
        ctx.save();
        ctx.translate(0, -s * 0.07);
        ctx.rotate(e * 0.24);
        rect(ctx, -s * 0.44, -s * 0.055, s * 0.88, s * 0.12, e < 0 ? '#6b4128' : '#855234', s * 0.06, '#3a2116', ow * 0.6);
        ellipse(ctx, e * s * 0.42, s * 0.005, s * 0.035, s * 0.055, '#d9a86a');
        ctx.restore();
      }
      flame(ctx, 0, -s * 0.1, s * 0.86, t);
      for (let k = 0; k < 7; k++) rect(ctx, -s * 0.5 + k * s * 0.15, -s * 0.05 + Math.abs(k - 3) * -s * 0.006, s * 0.13, s * 0.09, k % 2 ? '#8d8a99' : '#a5a1b0', s * 0.04);
      break;
    }
    case 'streetlight':
      line(ctx, 0, 0, 0, -s, '#2b2f3a', s * 0.04);
      line(ctx, 0, -s, s * 0.18, -s * 1.04, '#2b2f3a', s * 0.03);
      ellipse(ctx, s * 0.2, -s * 1.02, s * 0.07, s * 0.035, o.night ? '#fff2b0' : '#e8e3d0', 0, out, ow);
      break;
    case 'hydrant':
      rect(ctx, -s * 0.18, -s * 0.8, s * 0.36, s * 0.8, col || '#e53935', s * 0.1, out, ow);
      rect(ctx, -s * 0.3, -s * 0.55, s * 0.6, s * 0.12, col || '#e53935', s * 0.05, out, ow);
      break;
    case 'cone':
      polygon(ctx, [[-s * 0.3, 0], [-s * 0.08, -s], [s * 0.08, -s], [s * 0.3, 0]], col || '#ff7a1a', out, ow);
      rect(ctx, -s * 0.2, -s * 0.55, s * 0.4, s * 0.12, '#ffffff');
      break;
    case 'umbrella': {
      line(ctx, 0, 0, s * 0.05, -s, '#e8e3d8', s * 0.03);
      ctx.beginPath();
      ctx.moveTo(-s * 0.55, -s * 0.85);
      ctx.quadraticCurveTo(s * 0.05, -s * 1.35, s * 0.65, -s * 0.85);
      ctx.closePath();
      ctx.fillStyle = col || '#ff6f61';
      ctx.fill();
      ctx.strokeStyle = out;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let k = 0; k < 3; k++) polygon(ctx, [[-s * 0.55 + k * s * 0.4, -s * 0.85], [s * 0.05, -s * 1.1], [-s * 0.35 + k * s * 0.4, -s * 0.85]], '#ffffff');
      break;
    }
    case 'log':
      rect(ctx, -s * 0.6, -s * 0.3, s * 1.2, s * 0.3, '#8a5a3a', s * 0.15, out, ow);
      ellipse(ctx, s * 0.55, -s * 0.15, s * 0.1, s * 0.15, '#d9b07a', 0, out, ow);
      break;
    case 'snowman':
      circle(ctx, 0, -s * 0.25, s * 0.25, '#ffffff', out, ow);
      circle(ctx, 0, -s * 0.62, s * 0.18, '#ffffff', out, ow);
      circle(ctx, 0, -s * 0.9, s * 0.13, '#ffffff', out, ow);
      polygon(ctx, [[0, -s * 0.9], [s * 0.2, -s * 0.88], [0, -s * 0.86]], '#ff8a3d');
      circle(ctx, -s * 0.05, -s * 0.94, s * 0.02, out);
      circle(ctx, s * 0.05, -s * 0.94, s * 0.02, out);
      rect(ctx, -s * 0.1, -s * 1.12, s * 0.2, s * 0.12, '#1b1b1b');
      rect(ctx, -s * 0.15, -s * 1.02, s * 0.3, s * 0.03, '#1b1b1b');
      break;
    case 'chest':
    case 'treasure':
      rect(ctx, -s * 0.45, -s * 0.5, s * 0.9, s * 0.5, '#8a5a3a', s * 0.04, out, ow);
      ctx.beginPath();
      ctx.ellipse(0, -s * 0.5, s * 0.45, s * 0.22, 0, Math.PI, TAU);
      ctx.fillStyle = '#7a4a2a';
      ctx.fill();
      ctx.stroke();
      rect(ctx, -s * 0.06, -s * 0.56, s * 0.12, s * 0.14, '#f5c242', s * 0.02, out, ow);
      break;
    case 'gift':
    case 'present':
      rect(ctx, -s * 0.4, -s * 0.7, s * 0.8, s * 0.7, col || '#e63946', s * 0.03, out, ow);
      rect(ctx, -s * 0.06, -s * 0.7, s * 0.12, s * 0.7, '#ffd23f');
      rect(ctx, -s * 0.4, -s * 0.42, s * 0.8, s * 0.12, '#ffd23f');
      break;
    case 'ball':
      circle(ctx, 0, -s * 0.5, s * 0.5, col || '#ffffff', out, ow);
      polygon(ctx, Array.from({ length: 5 }, (_, i) => [Math.cos((i / 5) * TAU - Math.PI / 2) * s * 0.18, -s * 0.5 + Math.sin((i / 5) * TAU - Math.PI / 2) * s * 0.18]), '#1b1b1b');
      break;
    case 'guitar':
      ellipse(ctx, 0, -s * 0.25, s * 0.22, s * 0.25, col || '#c96f2a', 0, out, ow);
      ellipse(ctx, 0, -s * 0.5, s * 0.17, s * 0.18, col || '#c96f2a', 0, out, ow);
      circle(ctx, 0, -s * 0.38, s * 0.06, '#2b1d16');
      rect(ctx, -s * 0.03, -s, s * 0.06, s * 0.52, '#5a3a22');
      break;
    case 'phone':
      rect(ctx, -s * 0.25, -s, s * 0.5, s, '#1b1b22', s * 0.06, out, ow);
      rect(ctx, -s * 0.21, -s * 0.94, s * 0.42, s * 0.86, o.night ? '#3e6fd8' : '#8fd3ff', s * 0.03);
      break;
    case 'laptop':
      laptop(ctx, 0, 0, s, { screen: o.screen });
      break;
    default:
      kitNote(`prop("${kind}") does not exist. Props: coffee, flag, suitcase, briefcase, mask, vest, parachute, book, clipboard, money, trophy, clock, sign, bottle, trash, lamp, pizza, extinguisher, rock, bush, flowers, palm, cactus, mushroom, fence, mailbox, bench, campfire, streetlight, hydrant, cone, umbrella, log, snowman, chest, gift, ball, guitar, phone, laptop.`);
      icon(ctx, String(kind), 0, -s * 0.5, s, {});
  }
  ctx.restore();
}

function quad(ctx: C, pts: P[], fill: unknown, stroke?: string, lw = 1) {
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.fillStyle = fill as string;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
}

function shell(W: number, H: number, vxk: number, vyk: number, R: number, span = W, hk = 0.6, ck = 1): Shell {
  const vx = W * vxk;
  const vy = H * vyk;
  const Z = (z: number) => Math.max(0.4, 1 + clamp(z, -0.3, 1) * (R - 1));
  const roomH = (H - vy) + ck * vy;
  const spot = (u: number, z: number): Spot => {
    const zz = Z(z);
    const h = (roomH * hk) / zz;
    return { x: vx + (u * span) / 2 / zz, y: vy + (H - vy) / zz, s: 1 / zz, h, size: h, z } as Spot;
  };
  const wall = (side: number, z: number, v: number): P => {
    const zz = Z(z);
    return [vx + (side * span) / 2 / zz, lerp(vy + (H - vy) / zz, vy - (ck * vy) / zz, v)];
  };
  const back = (u: number, v: number): P => [vx + (u * span) / 2 / R, lerp(vy + (H - vy) / R, vy - (ck * vy) / R, v)];
  return { vx, vy, R, spot, wall, back, floorY: vy + (H - vy) / R };
}

const FLOOR_KINDS = ['wood', 'carpet', 'tiles', 'tile', 'concrete', 'stone', 'marble'];
function colorOr(ctx: C, v: unknown, def: string): string {
  if (typeof v !== 'string' || !v.trim()) return def;
  const prev = ctx.fillStyle;
  ctx.fillStyle = '#010203';
  ctx.fillStyle = v;
  const got = ctx.fillStyle;
  ctx.fillStyle = prev;
  return got === '#010203' && v.trim().toLowerCase() !== '#010203' ? def : String(got);
}

function roomShell(ctx: C, W: number, H: number, oIn: Opts, R0 = 3.2): Shell {
  const fk = typeof oIn.floor === 'string' && FLOOR_KINDS.includes(oIn.floor.toLowerCase()) ? oIn.floor.toLowerCase().replace('tile', 'tiles').replace('tiless', 'tiles') : oIn.floorKind;
  const o: Opts = { ...oIn, floorKind: fk === 'stone' || fk === 'marble' ? 'tiles' : fk ?? oIn.floorKind, wall: colorOr(ctx, oIn.wall, '#e9dfcf'), floor: colorOr(ctx, oIn.floor, fk === 'carpet' ? '#6b7a99' : fk === 'tiles' || fk === 'marble' ? '#d9d4cc' : fk === 'concrete' || fk === 'stone' ? '#9a9a9a' : '#a7744d'), ceiling: oIn.ceiling === undefined ? undefined : colorOr(ctx, oIn.ceiling, '#f4efe6'), rug: oIn.rug === true || oIn.rug === undefined || oIn.rug === false ? oIn.rug : colorOr(ctx, oIn.rug, '#7b3f5e') };
  void R0;
  const port = H > W * 1.05;
  const R = num(o.depth, port ? 1.9 : 2.2);
  const sh = shell(W, H, 0.5 + num(o.vx, 0), num(o.vy, port ? 0.5 : 0.45), R, W * R * (port ? 1 : 0.72), 0.62, port ? 1.6 : 1.5);
  const wallC = o.wall ?? '#e9dfcf';
  const floorC = o.floor ?? '#a7744d';
  const ceilC = o.ceiling ?? shade(wallC, 0.12);
  const bl = sh.back(-1, 0);
  const br = sh.back(1, 0);
  const tl = sh.back(-1, 1);
  const tr = sh.back(1, 1);
  quad(ctx, [[0, 0], [W, 0], tr, tl], ceilC);
  quad(ctx, [[0, 0], tl, bl, [0, H]], shade(wallC, -0.1));
  quad(ctx, [[W, 0], tr, br, [W, H]], shade(wallC, -0.06));
  quad(ctx, [tl, tr, br, bl], wallC);
  const fg = ctx.createLinearGradient(0, sh.floorY, 0, H);
  fg.addColorStop(0, shade(floorC, -0.15));
  fg.addColorStop(1, shade(floorC, 0.08));
  quad(ctx, [bl, br, [W, H], [0, H]], fg);
  const kind = String(o.floorKind ?? 'wood');
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(bl[0], bl[1]);
  ctx.lineTo(br[0], br[1]);
  ctx.lineTo(W, H);
  ctx.lineTo(0, H);
  ctx.closePath();
  ctx.clip();
  ctx.strokeStyle = shade(floorC, -0.28);
  ctx.lineWidth = Math.max(1, W * 0.0015);
  if (kind === 'wood' || kind === 'tiles') {
    for (let i = -8; i <= 8; i++) {
      const p0 = sh.spot(i / 8, 1);
      const p1 = sh.spot(i / 8, -0.15);
      ctx.beginPath();
      ctx.moveTo(p0.x, p0.y);
      ctx.lineTo(p1.x, p1.y);
      ctx.stroke();
    }
  }
  if (kind === 'tiles' || kind === 'carpet') {
    for (let k = 0; k < 14; k++) {
      const z = 1 - k / 13;
      const a = sh.spot(-1.4, z);
      const b = sh.spot(1.4, z);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
  }
  ctx.restore();
  const base = Math.max(2, H * 0.012);
  quad(ctx, [bl, br, [br[0], br[1] - base / sh.R * 2], [bl[0], bl[1] - base / sh.R * 2]], shade(wallC, -0.28));
  quad(ctx, [[0, H], bl, [bl[0], bl[1] - base / sh.R * 2], [0, H - base * 2]], shade(wallC, -0.3));
  quad(ctx, [[W, H], br, [br[0], br[1] - base / sh.R * 2], [W, H - base * 2]], shade(wallC, -0.3));
  if (o.rug) {
    const c = typeof o.rug === 'string' ? o.rug : '#7b3f5e';
    const a = sh.spot(-0.55, 0.75);
    const b = sh.spot(0.55, 0.75);
    const cc = sh.spot(0.65, 0.2);
    const d = sh.spot(-0.65, 0.2);
    quad(ctx, [[a.x, a.y], [b.x, b.y], [cc.x, cc.y], [d.x, d.y]], c);
    quad(ctx, [[a.x, a.y], [b.x, b.y], [cc.x, cc.y], [d.x, d.y]], 'rgba(0,0,0,0)', shade(c, 0.3), Math.max(2, W * 0.004));
  }
  if (o.lights !== false) {
    for (let k = 0; k < 3; k++) {
      const z = 0.25 + k * 0.3;
      const c1 = sh.wall(-0.3, z, 1);
      const c2 = sh.wall(0.3, z, 1);
      ellipse(ctx, (c1[0] + c2[0]) / 2 + (sh.vx - W / 2) * 0, c1[1] + 2, (c2[0] - c1[0]) * 0.25, Math.max(2, H * 0.006 / (1 + z * (sh.R - 1))), '#fffbe6');
    }
  }
  const gl = ctx.createRadialGradient(sh.vx, sh.vy, 0, sh.vx, sh.vy, Math.max(W, H) * 0.8);
  gl.addColorStop(0, 'rgba(255,240,210,0.10)');
  gl.addColorStop(1, 'rgba(0,0,0,0.18)');
  ctx.fillStyle = gl;
  ctx.fillRect(0, 0, W, H);
  return sh;
}

function wallWindow(ctx: C, sh: Shell, side: number, z0: number, z1: number, v0: number, v1: number, o: Opts = {}) {
  const pts: P[] = side === 0 ? [sh.back(z0, v1), sh.back(z1, v1), sh.back(z1, v0), sh.back(z0, v0)] : [sh.wall(side, z0, v1), sh.wall(side, z1, v1), sh.wall(side, z1, v0), sh.wall(side, z0, v0)];
  const night = !!o.night;
  const g = ctx.createLinearGradient(0, pts[0][1], 0, pts[3][1]);
  g.addColorStop(0, night ? '#0b1238' : o.storm ? '#3a3352' : '#7cc3ff');
  g.addColorStop(1, night ? '#2b2a6b' : o.storm ? '#5b5470' : '#d6efff');
  const frame = o.frame ?? '#ffffff';
  const fw = Math.max(3, Math.abs(pts[1][0] - pts[0][0]) * 0.06);
  quad(ctx, pts, frame);
  const inset = (p: P, c: P, k: number): P => [lerp(p[0], c[0], k), lerp(p[1], c[1], k)];
  const cx = (pts[0][0] + pts[2][0]) / 2;
  const cy = (pts[0][1] + pts[2][1]) / 2;
  const ip = pts.map((p) => inset(p, [cx, cy], 0.08)) as P[];
  quad(ctx, ip, g);
  ctx.save();
  ctx.beginPath();
  ip.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.clip();
  const w = Math.abs(ip[1][0] - ip[0][0]);
  const h = Math.abs(ip[3][1] - ip[0][1]);
  const t = num(o.t, 0);
  if (typeof o.view === 'function') asPaint(o.view)(ctx, Math.min(ip[0][0], ip[1][0]), Math.min(ip[0][1], ip[1][1]), w, h);
  else if (o.view === 'city' || o.city) {
    for (let i = 0; i < 9; i++) {
      const bw = w * (0.08 + rand(i * 3.3) * 0.1);
      const bh = h * (0.3 + rand(i * 7.1) * 0.5);
      const bx = Math.min(ip[0][0], ip[1][0]) + (i / 9) * w * 1.1;
      rect(ctx, bx, cy + h / 2 - bh, bw, bh, night ? '#1c2047' : '#9db4cf');
      for (let k = 0; k < 6; k++) if (rand(i * 11 + k) > 0.45) rect(ctx, bx + bw * 0.2, cy + h / 2 - bh + (k + 0.5) * bh / 7, bw * 0.6, bh / 20, night ? '#ffd76a' : 'rgba(255,255,255,0.6)');
    }
  } else if (night) {
    for (let i = 0; i < 14; i++) circle(ctx, Math.min(ip[0][0], ip[1][0]) + rand(i) * w, Math.min(ip[0][1], ip[1][1]) + rand(i * 3) * h * 0.6, Math.max(1, w * 0.008), '#ffffff');
  } else {
    cloud(ctx, Math.min(ip[0][0], ip[1][0]) + ((t * 18 + w * 0.3) % (w * 1.3)), cy - h * 0.1, w * 0.4, 'rgba(255,255,255,0.9)');
  }
  if (o.storm && Math.floor(t * 7) % 9 === 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.fillRect(cx - w, cy - h, w * 2, h * 2);
  }
  ctx.restore();
  if (o.mullion !== false) {
    const m0 = inset(pts[0], pts[1], 0.5);
    const m1 = inset(pts[3], pts[2], 0.5);
    line(ctx, m0[0], m0[1], m1[0], m1[1], frame, fw * 0.6);
  }
  ctx.save();
  ctx.globalAlpha *= 0.12;
  quad(ctx, [pts[0], [lerp(pts[0][0], pts[1][0], 0.35), pts[0][1]], [lerp(pts[3][0], pts[2][0], 0.1), pts[3][1]], pts[3]], '#ffffff');
  ctx.restore();
}

function frameArt(ctx: C, p: P[], color: string) {
  quad(ctx, p, '#3a2a1e');
  const cx = (p[0][0] + p[2][0]) / 2;
  const cy = (p[0][1] + p[2][1]) / 2;
  const ip = p.map((q) => [lerp(q[0], cx, 0.12), lerp(q[1], cy, 0.12)] as P);
  quad(ctx, ip, color);
  const sp = ip.map((q) => [lerp(q[0], cx, 0.45), lerp(q[1], cy + (ip[3][1] - ip[0][1]) * 0.1, 0.45)] as P);
  quad(ctx, [sp[3], [(sp[0][0] + sp[1][0]) / 2, sp[0][1]], sp[2]], shade(color, -0.3));
}

function boxIn(ctx: C, sh: Shell, u0: number, u1: number, z0: number, z1: number, hgt: number, top: string, front: string, sideC: string) {
  const s00 = sh.spot(u0, z0);
  const s10 = sh.spot(u1, z0);
  const s01 = sh.spot(u0, z1);
  const s11 = sh.spot(u1, z1);
  const up = (s: Spot): P => [s.x, s.y - hgt * s.s * sh.floorY * 0];
  void up;
  const lift = (s: Spot): P => [s.x, s.y - s.h * hgt];
  const t00 = lift(s00);
  const t10 = lift(s10);
  const t01 = lift(s01);
  const t11 = lift(s11);
  if (s00.x > sh.vx) quad(ctx, [t00, t01, [s01.x, s01.y], [s00.x, s00.y]], sideC);
  if (s10.x < sh.vx) quad(ctx, [t10, t11, [s11.x, s11.y], [s10.x, s10.y]], sideC);
  quad(ctx, [t01, t11, t10, t00], top);
  quad(ctx, [t00, t10, [s10.x, s10.y], [s00.x, s00.y]], front);
  return { top: (t00[1] + t10[1]) / 2, frontTop: t00[1], left: t00[0], right: t10[0] };
}

function setOffice(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#ece3d4', floor: '#6e4b33', floorKind: 'carpet', rug: false, ...o });
  wallWindow(ctx, sh, 0, -0.62, 0.15, 0.3, 0.86, { t, city: true, night: o.night });
  const sx0 = sh.back(0.35, 0.05);
  const sx1 = sh.back(0.85, 0.78);
  rect(ctx, sx0[0], sx1[1], sx1[0] - sx0[0], sx0[1] - sx1[1], '#5a3a26', 4);
  const shelves = 4;
  const books = ['#c0392b', '#2e86de', '#f6b93b', '#38ada9', '#8e44ad', '#e58e26', '#1e3799'];
  for (let i = 0; i < shelves; i++) {
    const y = lerp(sx1[1], sx0[1], (i + 1) / (shelves + 0.2));
    rect(ctx, sx0[0], y, sx1[0] - sx0[0], Math.max(2, H * 0.006), '#3b2618');
    let bx = sx0[0] + (sx1[0] - sx0[0]) * 0.05;
    const bh = (sx0[1] - sx1[1]) / (shelves + 0.6);
    for (let k = 0; k < 9 && bx < sx1[0] - (sx1[0] - sx0[0]) * 0.1; k++) {
      const bw = (sx1[0] - sx0[0]) * (0.05 + rand(i * 9 + k) * 0.05);
      const hh = bh * (0.6 + rand(k * 3 + i) * 0.3);
      rect(ctx, bx, y - hh, bw, hh, books[(i * 3 + k) % books.length], 2);
      bx += bw + (sx1[0] - sx0[0]) * 0.01;
    }
  }
  frameArt(ctx, [sh.wall(-1, 0.45, 0.78), sh.wall(-1, 0.75, 0.78), sh.wall(-1, 0.75, 0.48), sh.wall(-1, 0.45, 0.48)], '#4f9da6');
  const dz0 = num(o.deskZ, 0.42);
  const desk = boxIn(ctx, sh, -0.42, 0.42, dz0, dz0 + 0.16, 0.44, '#8a5a3a', '#6d4429', '#5a3622');
  const pl = sh.spot(0.8, 0.85);
  plant(ctx, pl.x, pl.y, pl.h * 0.7);
  const deskTop = desk.top;
  const front = () => {
    boxIn(ctx, sh, -0.42, 0.42, dz0, dz0 + 0.16, 0.44, '#8a5a3a', '#6d4429', '#5a3622');
    if (o.items !== false) {
      const lp = sh.spot(-0.2, dz0 + 0.1);
      laptop(ctx, lp.x, lp.y - lp.h * 0.44, lp.h * 0.3, { screen: o.screen });
      const mg = sh.spot(0.25, dz0 + 0.08);
      prop(ctx, 'coffee', mg.x, mg.y - mg.h * 0.44, mg.h * 0.07);
    }
  };
  return { ...sh, seat: sh.spot(0, dz0 + 0.24), deskTop, front, stand: (u: number, z = 0.3) => sh.spot(u, z) };
}

function setMeeting(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#ddd6c8', floor: '#2f3e66', floorKind: 'carpet', ...o }, 4.2);
  wallWindow(ctx, sh, -1, 0.15, 0.4, 0.3, 0.88, { t, night: o.night });
  wallWindow(ctx, sh, -1, 0.55, 0.8, 0.3, 0.88, { t, night: o.night });
  wallWindow(ctx, sh, 1, 0.15, 0.4, 0.3, 0.88, { t, night: o.night });
  wallWindow(ctx, sh, 1, 0.55, 0.8, 0.3, 0.88, { t, night: o.night });
  const scr = [sh.back(-0.45, 0.85), sh.back(0.45, 0.85), sh.back(0.45, 0.4), sh.back(-0.45, 0.4)] as P[];
  quad(ctx, scr, '#11131a');
  const sx = scr[0][0];
  const sy = scr[0][1];
  const sw = scr[1][0] - scr[0][0];
  const shh = scr[3][1] - scr[0][1];
  ctx.save();
  ctx.beginPath();
  ctx.rect(sx + sw * 0.03, sy + shh * 0.05, sw * 0.94, shh * 0.9);
  ctx.clip();
  if (typeof o.screen === 'function') asPaint(o.screen)(ctx, sx + sw * 0.03, sy + shh * 0.05, sw * 0.94, shh * 0.9);
  else {
    gradient(ctx, W, H, ['#16234d', '#0b1230']);
  }
  ctx.restore();
  const flags = Array.isArray(o.flags) ? o.flags : o.flags === false ? [] : ['eu'];
  flags.slice(0, 3).forEach((f: unknown, i: number) => {
    const fp = sh.back(-0.85 + i * 0.12, 0.05);
    prop(ctx, 'flag', fp[0], fp[1], (W / sh.R) * 0.14, { kind: f, t: t + i, pole: true });
  });
  const tz0 = 0.12;
  const tz1 = 0.92;
  const seats = 5;
  const chairs: Spot[][] = [[], []];
  for (let side = 0; side < 2; side++) for (let i = 0; i < seats; i++) chairs[side].push(sh.spot(side ? 0.46 : -0.46, tz0 + ((i + 0.5) / seats) * (tz1 - tz0)));
  const chair = (s: Spot) => {
    rect(ctx, s.x - s.h * 0.13, s.y - s.h * 0.75, s.h * 0.26, s.h * 0.42, '#1d1f26', s.h * 0.05);
  };
  for (let i = seats - 1; i >= 0; i--) {
    chair(chairs[0][i]);
    chair(chairs[1][i]);
  }
  const table = () => {
    const a = sh.spot(-0.32, tz1);
    const b = sh.spot(0.32, tz1);
    const c = sh.spot(0.32, tz0);
    const d = sh.spot(-0.32, tz0);
    const lift = (s: Spot | { x: number; y: number; h: number }) => [s.x, s.y - s.h * 0.43] as P;
    quad(ctx, [lift(a), lift(b), lift(c), lift(d)], '#7a4e2d');
    quad(ctx, [lift(d), lift(c), [c.x, lift(c)[1] + c.h * 0.05], [d.x, lift(d)[1] + d.h * 0.05]], '#5a3820');
    for (let i = 0; i < seats; i++) {
      const pz = tz0 + ((i + 0.5) / seats) * (tz1 - tz0);
      for (const u of [-0.24, 0.24]) {
        const ps = sh.spot(u, pz);
        const pp = lift(ps);
        rect(ctx, pp[0] - ps.h * 0.05, pp[1] - ps.h * 0.012, ps.h * 0.1, ps.h * 0.024, '#f4f1ea', ps.h * 0.004);
      }
    }
  };
  table();
  return { ...sh, seats: chairs, table, front: table, head: sh.spot(0, tz1 + 0.02), podium: sh.spot(0.7, 0.95) };
}

function setClassroom(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#f1e6c8', floor: '#b98b5e', floorKind: 'wood', ...o }, 3.6);
  const bb = [sh.back(-0.7, 0.85), sh.back(0.7, 0.85), sh.back(0.7, 0.35), sh.back(-0.7, 0.35)] as P[];
  quad(ctx, bb, '#7a5a3a');
  const ib = bb.map((p) => [lerp(p[0], (bb[0][0] + bb[2][0]) / 2, 0.04), lerp(p[1], (bb[0][1] + bb[2][1]) / 2, 0.08)] as P);
  quad(ctx, ib, '#2f4f3e');
  if (o.board) text(ctx, String(o.board), (ib[0][0] + ib[1][0]) / 2, (ib[0][1] + ib[3][1]) / 2, { size: (ib[1][0] - ib[0][0]) * 0.08, color: '#f4f4ea', font: 'hand', maxWidth: (ib[1][0] - ib[0][0]) * 0.9 });
  wallWindow(ctx, sh, -1, 0.1, 0.35, 0.35, 0.9, { t });
  wallWindow(ctx, sh, -1, 0.5, 0.75, 0.35, 0.9, { t });
  const desks: Spot[] = [];
  for (let row = 3; row >= 0; row--) for (const u of [-0.55, -0.05, 0.45]) {
    const s = sh.spot(u + 0.05, 0.15 + row * 0.2);
    desks.push(s);
    boxIn(ctx, sh, u - 0.14, u + 0.24, 0.12 + row * 0.2, 0.2 + row * 0.2, 0.42, '#c99a62', '#a87c4a', '#8a6237');
  }
  return { ...sh, desks, teacher: sh.spot(0.5, 0.92) };
}

function setLiving(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#d9e4dc', floor: '#9a6b47', floorKind: 'wood', rug: '#a3485a', ...o }, 3);
  wallWindow(ctx, sh, 1, 0.25, 0.7, 0.3, 0.85, { t, night: o.night });
  frameArt(ctx, [sh.back(-0.35, 0.82), sh.back(0.1, 0.82), sh.back(0.1, 0.55), sh.back(-0.35, 0.55)], '#f2a65a');
  const sofa = boxIn(ctx, sh, -0.75, 0.15, 0.82, 0.98, 0.26, '#4a6fa5', '#3d5e8f', '#33507a');
  const back0 = sh.back(-0.75, 0.42);
  const back1 = sh.back(0.15, 0.42);
  rect(ctx, back0[0], back0[1], back1[0] - back0[0], sh.back(0, 0.2)[1] - back0[1], '#4a6fa5', (back1[0] - back0[0]) * 0.04);
  const lp = sh.spot(0.5, 0.88);
  line(ctx, lp.x, lp.y, lp.x, lp.y - lp.h * 0.75, '#2c2c2c', Math.max(2, lp.h * 0.02));
  polygon(ctx, [[lp.x - lp.h * 0.1, lp.y - lp.h * 0.72], [lp.x + lp.h * 0.1, lp.y - lp.h * 0.72], [lp.x + lp.h * 0.06, lp.y - lp.h * 0.88], [lp.x - lp.h * 0.06, lp.y - lp.h * 0.88]], '#f4d8a0');
  const tv = sh.spot(-0.95, 0.35);
  const pl = sh.spot(0.85, 0.3);
  plant(ctx, pl.x, pl.y, pl.h * 0.75);
  return { ...sh, sofa: sh.spot(-0.3, 0.88), sofaTop: sofa.top, tv, stand: (u: number, z = 0.4) => sh.spot(u, z) };
}

function setBedroom(ctx: C, W: number, H: number, t: number, o: Opts) {
  const night = o.night !== false;
  const sh = roomShell(ctx, W, H, { wall: night ? '#3b4470' : '#e8d9f0', floor: '#7a5238', floorKind: 'wood', rug: '#5a3d7a', lights: false, ...o }, 3);
  wallWindow(ctx, sh, 0, 0.25, 0.8, 0.45, 0.88, { t, night });
  boxIn(ctx, sh, -0.85, -0.05, 0.55, 0.98, 0.3, '#f2f2f7', '#c9c9d6', '#b0b0c0');
  const pil = sh.spot(-0.45, 0.93);
  ellipse(ctx, pil.x, pil.y - pil.h * 0.3, pil.h * 0.2, pil.h * 0.07, '#ffffff');
  boxIn(ctx, sh, -0.85, -0.05, 0.55, 0.8, 0.31, '#6c8cd5', '#5a78c0', '#4a65a8');
  const ns = boxIn(ctx, sh, 0.05, 0.25, 0.85, 0.98, 0.34, '#8a5a3a', '#6d4429', '#5a3622');
  const lamp = sh.spot(0.15, 0.92);
  circle(ctx, lamp.x, ns.top - lamp.h * 0.08, lamp.h * 0.07, night ? '#ffe9a8' : '#f6e7c1');
  if (night) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(lamp.x, ns.top - lamp.h * 0.08, 0, lamp.x, ns.top - lamp.h * 0.08, lamp.h * 1.2);
    g.addColorStop(0, 'rgba(255,200,120,0.35)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  return { ...sh, bed: sh.spot(-0.45, 0.75), stand: (u: number, z = 0.3) => sh.spot(u, z) };
}

function setKitchen(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#f4efe6', floor: '#d9d4cc', floorKind: 'tiles', ...o }, 3.2);
  wallWindow(ctx, sh, 0, -0.2, 0.35, 0.55, 0.9, { t });
  for (let i = 0; i < 4; i++) {
    const u0 = -0.95 + i * 0.25;
    if (u0 > -0.25 && u0 < 0.35) continue;
    const a = sh.back(u0, 0.95);
    const b = sh.back(u0 + 0.22, 0.6);
    rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#7fa7a3', (b[0] - a[0]) * 0.05, shade('#7fa7a3', -0.3), 2);
  }
  boxIn(ctx, sh, -1, 1, 0.82, 1, 0.52, '#e7e2d8', '#7fa7a3', '#6d918d');
  const fr = sh.spot(-0.85, 0.6);
  rect(ctx, fr.x - fr.h * 0.2, fr.y - fr.h * 1.05, fr.h * 0.4, fr.h * 1.05, '#dfe4ea', fr.h * 0.04, '#9aa3ad', 2);
  line(ctx, fr.x + fr.h * 0.12, fr.y - fr.h * 0.85, fr.x + fr.h * 0.12, fr.y - fr.h * 0.6, '#9aa3ad', Math.max(2, fr.h * 0.02));
  const st = sh.spot(0.55, 0.9);
  ellipse(ctx, st.x - st.h * 0.08, st.y - st.h * 0.52, st.h * 0.06, st.h * 0.02, '#2b2b2b');
  ellipse(ctx, st.x + st.h * 0.08, st.y - st.h * 0.52, st.h * 0.06, st.h * 0.02, '#2b2b2b');
  return { ...sh, counter: sh.spot(0, 0.82), stand: (u: number, z = 0.4) => sh.spot(u, z) };
}

function setHospital(ctx: C, W: number, H: number, t: number, o: Opts) {
  const sh = roomShell(ctx, W, H, { wall: '#dfeef0', floor: '#c7d3d6', floorKind: 'tiles', ...o }, 3);
  wallWindow(ctx, sh, 1, 0.3, 0.7, 0.35, 0.85, { t });
  boxIn(ctx, sh, -0.6, 0.15, 0.45, 0.95, 0.34, '#ffffff', '#b8c6cc', '#a0b0b8');
  boxIn(ctx, sh, -0.6, 0.15, 0.45, 0.75, 0.345, '#8fc1d4', '#7aa9bb', '#6b97a8');
  const m = sh.back(-0.85, 0.7);
  const mw = (W / sh.R) * 0.18;
  rect(ctx, m[0], m[1], mw, mw * 0.7, '#14181c', mw * 0.06, '#5f6b75', 2);
  ctx.beginPath();
  for (let i = 0; i <= 40; i++) {
    const px = m[0] + mw * 0.08 + (i / 40) * mw * 0.84;
    const ph = ((i / 40) * 3 + t * 0.8) % 1;
    const spike = ph > 0.45 && ph < 0.55 ? Math.sin((ph - 0.45) * Math.PI * 10) * mw * 0.22 : 0;
    const py = m[1] + mw * 0.38 - spike;
    if (i) ctx.lineTo(px, py);
    else ctx.moveTo(px, py);
  }
  ctx.strokeStyle = '#38e07b';
  ctx.lineWidth = Math.max(1.5, mw * 0.025);
  ctx.stroke();
  const cur = sh.spot(0.6, 0.5);
  for (let i = 0; i < 6; i++) rect(ctx, cur.x + i * cur.h * 0.05, cur.y - cur.h * 1.3, cur.h * 0.05, cur.h * 1.3, i % 2 ? '#9fd3c7' : '#b7e0d6');
  return { ...sh, bed: sh.spot(-0.22, 0.7), stand: (u: number, z = 0.3) => sh.spot(u, z) };
}

const INK = '#1f1a29';
type Part = { p: Path2D; fill?: string; w?: number; c?: string };
const pEll = (x: number, y: number, rx: number, ry: number, rot = 0): Path2D => {
  const p = new Path2D();
  p.ellipse(x, y, Math.max(0.1, rx), Math.max(0.1, ry), rot, 0, TAU);
  return p;
};
const pLine = (pts: number[][], close = false): Path2D => {
  const p = new Path2D();
  pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
  if (close) p.closePath();
  return p;
};
const pCurve = (x1: number, y1: number, cx: number, cy: number, x2: number, y2: number): Path2D => {
  const p = new Path2D();
  p.moveTo(x1, y1);
  p.quadraticCurveTo(cx, cy, x2, y2);
  return p;
};
function hexOf(c: unknown): string {
  return typeof c === 'string' ? c : '#888888';
}
function sil(ctx: C, parts: Part[], ow: number, lit?: [number, number]) {
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const o2 = ow * 0.72;
  for (const q of parts) {
    ctx.strokeStyle = shade(hexOf(q.w ? q.c : q.fill), -0.5);
    ctx.lineWidth = (q.w ?? 0) + o2 * 2;
    ctx.stroke(q.p);
  }
  const tone = (c: string): string | CanvasGradient => {
    if (!lit) return c;
    const g = ctx.createLinearGradient(0, lit[0], 0, lit[1]);
    g.addColorStop(0, shade(c, 0.12));
    g.addColorStop(0.45, c);
    g.addColorStop(1, shade(c, -0.2));
    return g;
  };
  for (const q of parts) {
    if (q.w) {
      ctx.strokeStyle = tone(hexOf(q.c));
      ctx.lineWidth = q.w;
      ctx.stroke(q.p);
    } else {
      ctx.fillStyle = tone(hexOf(q.fill));
      ctx.fill(q.p);
    }
  }
}
function clipFill(ctx: C, clip: Path2D, fn: () => void) {
  ctx.save();
  ctx.clip(clip);
  fn();
  ctx.restore();
}

function animalEye(ctx: C, x: number, y: number, r: number, mood: string, t: number, seed: number) {
  const blink = (t * 0.31 + seed * 0.17) % 1 > 0.96;
  if (mood === 'sleep' || mood === 'sleepy' || blink) {
    ctx.beginPath();
    ctx.arc(x, y - r * 0.2, r * 0.8, Math.PI * 0.15, Math.PI * 0.85);
    ctx.strokeStyle = INK;
    ctx.lineWidth = r * 0.35;
    ctx.stroke();
    return;
  }
  if (mood === 'happy' || mood === 'laugh') {
    ctx.beginPath();
    ctx.arc(x, y + r * 0.3, r * 0.8, Math.PI * 1.15, Math.PI * 1.85);
    ctx.strokeStyle = INK;
    ctx.lineWidth = r * 0.35;
    ctx.stroke();
    return;
  }
  const big = mood === 'scared' || mood === 'surprised' || mood === 'shock' || mood === 'terrified';
  const R = r * (big ? 1.5 : 1.28);
  ellipse(ctx, x, y, R * 0.92, R, '#ffffff', 0, '#3a2a2a', r * 0.14);
  circle(ctx, x + R * 0.16, y + R * 0.05, R * (big ? 0.42 : 0.66), '#4a2c1a');
  circle(ctx, x + R * 0.18, y + R * 0.05, R * (big ? 0.28 : 0.46), '#120b0b');
  circle(ctx, x + R * 0.38, y - R * 0.26, R * 0.22, '#ffffff');
  circle(ctx, x + R * 0.02, y + R * 0.36, R * 0.1, 'rgba(255,255,255,0.7)');
  if (mood === 'angry') line(ctx, x - r * 1.1, y - r * 1.5, x + r * 1.1, y - r * 0.9, INK, r * 0.4);
  if (mood === 'sad' || mood === 'worried') line(ctx, x - r * 1.1, y - r * 1.0, x + r * 1.1, y - r * 1.5, INK, r * 0.4);
}

interface Beast {
  c: string; belly?: string; legC?: string; len: number; hgt: number; leg: number; legW: number; neck: number; head: number; snout: number;
  ear: string; earC?: string; tail: string; tailC?: string; nose?: string; spots?: string; stripes?: string; horns?: string; mane?: string;
  trunk?: boolean; hoof?: string; patch?: string; whiskers?: boolean; wool?: boolean; face?: string; hump?: boolean; tip?: string; ossicones?: boolean; antlers?: boolean;
}
const BEASTS: Record<string, Beast> = {
  dog: { c: '#c68642', belly: '#f1d3a8', len: 0.95, hgt: 0.36, leg: 0.32, legW: 0.1, neck: 0.12, head: 0.2, snout: 0.16, ear: 'floppy', earC: '#7a4a22', tail: 'thin', nose: '#2b1d16' },
  puppy: { c: '#e0b07a', belly: '#fbe8cc', len: 0.78, hgt: 0.38, leg: 0.24, legW: 0.1, neck: 0.08, head: 0.27, snout: 0.1, ear: 'floppy', earC: '#9a6a3a', tail: 'thin', nose: '#2b1d16' },
  dalmatian: { c: '#ffffff', len: 0.95, hgt: 0.36, leg: 0.34, legW: 0.09, neck: 0.12, head: 0.2, snout: 0.16, ear: 'floppy', earC: '#2b2b2b', tail: 'thin', nose: '#2b1d16', spots: '#222222' },
  husky: { c: '#8a94a6', belly: '#f4f6f8', len: 1.0, hgt: 0.38, leg: 0.33, legW: 0.1, neck: 0.12, head: 0.21, snout: 0.15, ear: 'pointy', tail: 'bushy', nose: '#1b1b1b' },
  cat: { c: '#f2a65a', belly: '#fbe3c4', len: 0.85, hgt: 0.3, leg: 0.28, legW: 0.075, neck: 0.1, head: 0.21, snout: 0.05, ear: 'pointy', tail: 'long', nose: '#e07a8a', whiskers: true, stripes: '#d9822b' },
  kitten: { c: '#b9b4ae', belly: '#f4f1ea', len: 0.7, hgt: 0.32, leg: 0.22, legW: 0.075, neck: 0.06, head: 0.27, snout: 0.04, ear: 'pointy', tail: 'long', nose: '#e07a8a', whiskers: true },
  blackcat: { c: '#2b2b33', len: 0.85, hgt: 0.3, leg: 0.28, legW: 0.075, neck: 0.1, head: 0.21, snout: 0.05, ear: 'pointy', tail: 'long', nose: '#e07a8a', whiskers: true },
  cow: { c: '#ffffff', belly: '#f4d0d6', len: 1.25, hgt: 0.5, leg: 0.32, legW: 0.11, neck: 0.1, head: 0.21, snout: 0.15, ear: 'side', tail: 'tuft', nose: '#f4a6b8', spots: '#2b2b2b', horns: '#f1e6c8', hoof: '#3a3a3a' },
  bull: { c: '#5a3a26', len: 1.25, hgt: 0.55, leg: 0.3, legW: 0.12, neck: 0.08, head: 0.22, snout: 0.14, ear: 'side', tail: 'tuft', nose: '#c98a7a', horns: '#f1e6c8', hoof: '#2b2b2b' },
  unicorn: { c: '#fbf7ff', len: 1.1, hgt: 0.4, leg: 0.46, legW: 0.09, neck: 0.29, head: 0.17, snout: 0.21, ear: 'pointy', tail: 'flow', mane: '#e58ad0', hoof: '#c9a6e8', nose: '#d9b8d8' },
  horse: { c: '#8b5a2b', len: 1.15, hgt: 0.4, leg: 0.5, legW: 0.09, neck: 0.3, head: 0.15, snout: 0.24, ear: 'pointy', tail: 'flow', mane: '#3b2414', hoof: '#2b2b2b', nose: '#5a3a22' },
  zebra: { c: '#ffffff', len: 1.1, hgt: 0.4, leg: 0.46, legW: 0.09, neck: 0.28, head: 0.15, snout: 0.22, ear: 'pointy', tail: 'tuft', mane: '#1b1b1b', hoof: '#1b1b1b', nose: '#2b2b2b', stripes: '#1b1b1b' },
  donkey: { c: '#8f8a86', belly: '#d9d4cf', len: 1.0, hgt: 0.4, leg: 0.4, legW: 0.09, neck: 0.22, head: 0.17, snout: 0.2, ear: 'long', tail: 'tuft', mane: '#4a4542', hoof: '#2b2b2b', nose: '#4a4542' },
  pig: { c: '#f7b5c0', len: 1.0, hgt: 0.48, leg: 0.18, legW: 0.1, neck: 0.04, head: 0.24, snout: 0.07, ear: 'pointy', tail: 'curly', nose: '#ee8fa0', hoof: '#c97a8a' },
  sheep: { c: '#f4f1ea', len: 1.0, hgt: 0.5, leg: 0.26, legW: 0.07, neck: 0.06, head: 0.17, snout: 0.1, ear: 'side', earC: '#2b2b2b', tail: 'stub', wool: true, face: '#2b2b2b', legC: '#2b2b2b', hoof: '#1b1b1b' },
  goat: { c: '#efe9df', len: 0.95, hgt: 0.38, leg: 0.34, legW: 0.08, neck: 0.16, head: 0.17, snout: 0.16, ear: 'side', tail: 'stub', horns: '#a89c86', hoof: '#3a3a3a', nose: '#c9b8a8' },
  rabbit: { c: '#d9cfc4', belly: '#ffffff', len: 0.7, hgt: 0.42, leg: 0.14, legW: 0.1, neck: 0.04, head: 0.24, snout: 0.04, ear: 'long', tail: 'stub', tailC: '#ffffff', nose: '#e07a8a', whiskers: true },
  bear: { c: '#6b4226', belly: '#a5754f', len: 1.15, hgt: 0.55, leg: 0.28, legW: 0.15, neck: 0.08, head: 0.25, snout: 0.12, ear: 'round', tail: 'stub', nose: '#1b1b1b' },
  polarbear: { c: '#f4f6f8', len: 1.2, hgt: 0.55, leg: 0.3, legW: 0.15, neck: 0.12, head: 0.23, snout: 0.15, ear: 'round', tail: 'stub', nose: '#1b1b1b' },
  panda: { c: '#ffffff', legC: '#1b1b1b', len: 1.05, hgt: 0.55, leg: 0.24, legW: 0.15, neck: 0.06, head: 0.27, snout: 0.08, ear: 'round', earC: '#1b1b1b', tail: 'stub', nose: '#1b1b1b', patch: '#1b1b1b' },
  lion: { c: '#d9a44a', belly: '#f1d39a', len: 1.15, hgt: 0.45, leg: 0.36, legW: 0.12, neck: 0.1, head: 0.21, snout: 0.12, ear: 'round', tail: 'tuft', tailC: '#7a4a1e', mane: '#a8571e', nose: '#5a3a22', whiskers: true },
  tiger: { c: '#f28c28', belly: '#fff4e6', len: 1.2, hgt: 0.42, leg: 0.36, legW: 0.12, neck: 0.1, head: 0.21, snout: 0.1, ear: 'round', tail: 'long', nose: '#e07a8a', stripes: '#1b1b1b', whiskers: true },
  fox: { c: '#e8702a', belly: '#ffffff', legC: '#3a2a22', len: 0.95, hgt: 0.32, leg: 0.3, legW: 0.075, neck: 0.12, head: 0.19, snout: 0.17, ear: 'pointy', tail: 'bushy', tip: '#ffffff', nose: '#1b1b1b' },
  wolf: { c: '#7d8590', belly: '#d9dde2', len: 1.1, hgt: 0.38, leg: 0.38, legW: 0.1, neck: 0.14, head: 0.2, snout: 0.18, ear: 'pointy', tail: 'bushy', nose: '#1b1b1b' },
  deer: { c: '#b07a45', belly: '#f1dcc0', len: 1.0, hgt: 0.36, leg: 0.48, legW: 0.07, neck: 0.26, head: 0.15, snout: 0.15, ear: 'side', tail: 'stub', tailC: '#ffffff', antlers: true, hoof: '#2b2b2b', nose: '#1b1b1b' },
  elephant: { c: '#9aa3ad', len: 1.35, hgt: 0.7, leg: 0.36, legW: 0.2, neck: 0.04, head: 0.3, snout: 0, ear: 'big', tail: 'tuft', trunk: true, hoof: '#d9dde2' },
  giraffe: { c: '#f2c14e', len: 0.95, hgt: 0.36, leg: 0.62, legW: 0.08, neck: 0.9, head: 0.12, snout: 0.16, ear: 'side', tail: 'tuft', spots: '#a8571e', ossicones: true, hoof: '#4a3a2a', nose: '#a8571e' },
  camel: { c: '#d6a867', len: 1.1, hgt: 0.42, leg: 0.52, legW: 0.08, neck: 0.32, head: 0.15, snout: 0.18, ear: 'small', tail: 'tuft', hump: true, hoof: '#8a6a4a', nose: '#8a6a4a' },
  mouse: { c: '#9aa0a8', belly: '#e8eaed', len: 0.75, hgt: 0.32, leg: 0.12, legW: 0.06, neck: 0.04, head: 0.24, snout: 0.12, ear: 'round', earC: '#f2a6b5', tail: 'long', tailC: '#f2a6b5', nose: '#e07a8a', whiskers: true },
  squirrel: { c: '#a8571e', belly: '#f1d39a', len: 0.6, hgt: 0.34, leg: 0.14, legW: 0.08, neck: 0.06, head: 0.22, snout: 0.08, ear: 'pointy', tail: 'squirrel', nose: '#1b1b1b', whiskers: true },
  raccoon: { c: '#8a8f99', belly: '#c9ccd2', legC: '#2b2b2b', len: 0.85, hgt: 0.38, leg: 0.2, legW: 0.09, neck: 0.06, head: 0.22, snout: 0.12, ear: 'pointy', tail: 'bushy', tip: '#2b2b2b', nose: '#1b1b1b', patch: '#2b2b2b', stripes: '#2b2b2b' },
  dinosaur: { c: '#5aa469', belly: '#c8e6a0', len: 1.3, hgt: 0.5, leg: 0.4, legW: 0.16, neck: 0.8, head: 0.13, snout: 0.1, ear: 'none', tail: 'dino', nose: '#2f6b3a' },
};
const BEAST_ALIAS: Record<string, string> = { babydragon: 'dragon', wyvern: 'dragon', yeti: 'monster', creature: 'monster', beast: 'monster', spirit: 'ghost', martian: 'alien', pegasus: 'unicorn', doggo: 'dog', pup: 'puppy', kitty: 'cat', cattle: 'cow', calf: 'cow', pony: 'horse', piglet: 'pig', lamb: 'sheep', bunny: 'rabbit', hare: 'rabbit', grizzly: 'bear', tigers: 'tiger', brachiosaurus: 'dinosaur', dino: 'dinosaur', rat: 'mouse', moose: 'deer', reindeer: 'deer', puma: 'lion', cheetah: 'tiger', leopard: 'tiger', coyote: 'wolf', ox: 'bull' };

let facing2: { head: P; r: number; mouth: P; name: string; paws: P[] } = { head: [0, 0], r: 0, mouth: [0, 0], name: 'animal', paws: [] };
function markFace(ctx: C, h: P, r: number, mouth: P, body: [number, number, number, number]) {
  facing2 = { ...facing2, head: h, r, mouth };
  if (PROBE.on) PROBE.items.push({ kind: 'face', fig: figNow, label: `the ${facing2.name}`, box: worldBox(ctx, h[0] - r, h[1] - r, h[0] + r * 1.15, h[1] + r), alpha: ctx.globalAlpha, body: worldBox(ctx, ...body) });
}
function brush(pts: number[][], w: number, peak = 0.62): Path2D {
  const at3 = (k: number): P => {
    const [a, b, c, d] = pts;
    const u = 1 - k;
    return [u * u * u * a[0] + 3 * u * u * k * b[0] + 3 * u * k * k * c[0] + k * k * k * d[0], u * u * u * a[1] + 3 * u * u * k * b[1] + 3 * u * k * k * c[1] + k * k * k * d[1]];
  };
  const l: P[] = [];
  const r: P[] = [];
  for (let i = 0; i <= 26; i++) {
    const k = i / 26;
    const p = at3(k);
    const q = at3(Math.min(1, k + 0.01));
    const v = at3(Math.max(0, k - 0.01));
    const len = Math.hypot(q[0] - v[0], q[1] - v[1]) || 1;
    const h = (w / 2) * (k < peak ? 0.24 + 0.76 * Math.sin((k / peak) * Math.PI * 0.5) : Math.cos(((k - peak) / (1 - peak)) * Math.PI * 0.5) ** 0.8);
    l.push([p[0] - ((q[1] - v[1]) / len) * h, p[1] + ((q[0] - v[0]) / len) * h]);
    r.unshift([p[0] + ((q[1] - v[1]) / len) * h, p[1] - ((q[0] - v[0]) / len) * h]);
  }
  return smoothPath([...l, ...r], true);
}
function quadruped(ctx: C, bIn: Beast, s: number, t: number, o: Opts) {
  const b: Beast = { ...bIn, len: bIn.len * (bIn.neck > 0.6 ? 0.92 : bIn.trunk ? 0.84 : bIn.hoof ? 0.82 : 0.77) };
  const spd = num(o.speed, 0);
  const pose = String(o.pose ?? (spd > 0.6 ? 'run' : spd > 0 ? 'walk' : 'stand'));
  const walk = pose === 'walk';
  const run = pose === 'run';
  const sit = pose === 'sit';
  const sleep = pose === 'sleep' || pose === 'lie';
  const eat = pose === 'eat';
  const jump = pose === 'jump';
  const mood = String(o.mood ?? (sleep ? 'sleep' : 'neutral'));
  const seed = num(o.seed, 0);
  const ow = Math.max(1, s * 0.013);
  const ph = t * (run ? 11 : 6.5) * num(o.pace, 1) + seed;
  const legH = b.leg * s;
  const rx = (b.len * s) / 2;
  const ry = (b.hgt * s) / 2;
  const bob = walk ? Math.abs(Math.sin(ph)) * s * 0.012 : run ? Math.abs(Math.sin(ph)) * s * 0.05 : 0;
  const lift = jump ? Math.max(0, Math.sin(t * 4.5)) * s * 0.45 : 0;
  const by = sleep ? -ry * 0.85 : sit ? -ry * 0.75 : -(legH + ry * 0.8) - bob - lift;
  const pivot: P = [-rx * 0.75, by + ry * 0.7];
  const ang = sit ? -0.5 : run ? Math.sin(ph * 2) * 0.03 : 0;
  const T = (x: number, y: number): P => {
    if (!ang) return [x, y];
    const dx = x - pivot[0];
    const dy = y - pivot[1];
    return [pivot[0] + dx * Math.cos(ang) - dy * Math.sin(ang), pivot[1] + dx * Math.sin(ang) + dy * Math.cos(ang)];
  };
  const head = b.head * s;
  const legC = b.legC ?? b.c;
  const far = shade(legC, -0.25);
  const amp = (walk ? 0.38 : run ? 0.8 : 0) * (b.leg > 0.4 ? 0.6 : 1);
  const hips: [number, number, number, boolean][] = [
    [rx * 0.55 + rx * 0.08, by + ry * 0.4, run ? 0.6 : Math.PI, true],
    [-rx * 0.55 + rx * 0.08, by + ry * 0.4, run ? Math.PI + 0.6 : 0, true],
    [rx * 0.55, by + ry * 0.45, 0, false],
    [-rx * 0.55, by + ry * 0.45, Math.PI, false],
  ];
  const ends: (P | null)[] = [];
  const paw = pose === 'paw' || pose === 'swipe' || pose === 'reach' || pose === 'wave' || pose === 'grab' || pose === 'push';
  const legPath = (hx: number, hy: number, off: number, front: boolean): Path2D => {
    const hp = T(hx, hy);
    ends.push(null);
    if (sleep) return pLine([hp, [hp[0] + (front ? rx * 0.25 : rx * 0.1), -legH * 0.08]]);
    if (sit && !front) return pLine([hp, [hp[0] + rx * 0.3, -b.legW * s * 0.5]]);
    if (jump) {
      const a = front ? -0.9 : 0.9;
      const l = (legH + ry * 0.3) * 0.75;
      return pLine([hp, [hp[0] + Math.sin(a) * l, hp[1] + Math.cos(a) * l]]);
    }
    if (paw && front && off === 0) {
      const reach2 = Math.max(legH * 1.15, s * 0.3);
      const k = 0.5 + 0.5 * Math.sin(t * (pose === 'wave' ? 8 : 5));
      const foot: P = [hp[0] + reach2 * (0.82 + 0.16 * k), hp[1] - reach2 * (0.05 + 0.3 * k)];
      ends[ends.length - 1] = foot;
      return pLine([hp, [hp[0] + reach2 * 0.4, hp[1] + reach2 * 0.12], foot]);
    }
    const a = Math.sin(ph + off) * amp;
    const l = -hp[1] - b.legW * s * 0.3;
    const knee: P = [hp[0] + Math.sin(a) * l * 0.5, hp[1] + Math.cos(a) * l * 0.5];
    const bend = (front ? 1 : -1) * Math.max(0, Math.sin(ph + off + 1.2)) * amp * 0.5;
    const foot: P = [knee[0] + Math.sin(a + bend) * l * 0.5, Math.min(-b.legW * s * 0.3, knee[1] + Math.cos(a + bend) * l * 0.5)];
    ends[ends.length - 1] = foot;
    return pLine([hp, knee, foot]);
  };
  const feet: [Path2D, boolean][] = [];
  const lw = b.legW * s;
  const farParts: Part[] = [];
  const nearParts: Part[] = [];
  hips.forEach(([hx, hy, off, isFar], i) => {
    const front = i % 2 === 0;
    const p = legPath(hx, hy, off, front);
    const to = isFar ? farParts : nearParts;
    const end = ends[i];
    to.push({ p, w: lw * 0.82, c: isFar ? far : legC });
    if (end) {
      const paw = b.hoof ?? legC;
      to.push({ p: pEll(end[0] + lw * (b.hoof ? 0.06 : 0.2), end[1] + lw * 0.08, lw * (b.hoof ? 0.5 : 0.66), lw * 0.36), fill: isFar ? shade(paw, -0.25) : paw });
    }
    if (!isFar && !sleep) {
      const hp = T(hx, hy);
      if (!b.legC && !b.wool) to.push({ p: pEll(hp[0] - (front ? 0 : lw * 0.1), hp[1] - ry * 0.1, Math.min(rx * 0.34, lw * (front ? 0.82 : 1.12)), Math.min(ry * 0.9, lw * (front ? 1.2 : 1.35)), front ? 0.1 : -0.25), fill: legC });
    }
    feet.push([p, isFar]);
  });
  facing2 = { ...facing2, paws: [ends[2] ?? [rx * 0.6, 0], ends[0] ?? [rx * 0.7, 0]] };
  const tailBase = T(-rx * 0.92, by - ry * 0.25);
  const tc = b.tailC ?? b.c;
  const wag = Math.sin(t * (b.tail === 'thin' ? 9 : 3)) * 0.25;
  const tailParts: Part[] = [];
  const tx = tailBase[0];
  const ty = tailBase[1];
  const lash = wag * s * 0.12;
  const plume = b.tail === 'squirrel' ? brush([[tx + s * 0.03, ty + s * 0.06], [tx - s * 0.36, ty + s * 0.02], [tx - s * 0.3 + lash, ty - s * 0.52], [tx - s * 0.02 + lash, ty - s * 0.5]], s * 0.27, 0.6) : brush([[tx + s * 0.05, ty + s * 0.02], [tx - s * 0.2, ty + s * 0.1], [tx - s * 0.3, ty - s * 0.02 + lash], [tx - s * 0.42, ty - s * 0.24 + lash]], s * 0.19, 0.6);
  if (b.tail === 'thin') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.12, ty - s * 0.1, tx - s * 0.16 + wag * s * 0.1, ty - s * 0.26), w: s * 0.035, c: tc });
  else if (b.tail === 'long') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.35, ty + s * 0.05, tx - s * 0.28 + wag * s * 0.1, ty - s * 0.32), w: s * 0.045, c: tc });
  else if (b.tail === 'bushy') tailParts.push({ p: plume, fill: tc });
  else if (b.tail === 'squirrel') tailParts.push({ p: plume, fill: tc });
  else if (b.tail === 'curly') {
    const p = new Path2D();
    p.moveTo(tx, ty);
    for (let k = 0; k <= 20; k++) {
      const a = (k / 20) * TAU * 1.4;
      p.lineTo(tx - s * 0.05 - Math.cos(a) * s * 0.04 * (1 - k / 30), ty - Math.sin(a) * s * 0.04 * (1 - k / 30) - (k / 20) * s * 0.02);
    }
    tailParts.push({ p, w: s * 0.025, c: tc });
  } else if (b.tail === 'tuft') {
    tailParts.push({ p: pCurve(tx, ty, tx - s * 0.08, ty + s * 0.05, tx - s * 0.1 + wag * s * 0.05, ty + s * 0.28), w: s * 0.025, c: b.c });
    tailParts.push({ p: pEll(tx - s * 0.1 + wag * s * 0.05, ty + s * 0.31, s * 0.035, s * 0.06), fill: b.tailC ?? b.mane ?? shade(b.c, -0.35) });
  } else if (b.tail === 'flow') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.2, ty + s * 0.05, tx - s * 0.16 + wag * s * 0.08, ty + s * 0.38), w: s * 0.07, c: b.mane ?? tc });
  else if (b.tail === 'stub') tailParts.push({ p: pEll(tx - s * 0.02, ty, s * 0.05, s * 0.05), fill: tc });
  else if (b.tail === 'dino') tailParts.push({ p: pCurve(tx, ty, tx - s * 0.5, ty + s * 0.05, tx - s * 0.75, ty + s * 0.25 + wag * s * 0.05), w: s * 0.09, c: b.c });
  const nb = T(rx * 0.72, by - ry * 0.35);
  let hc: P;
  if (sleep) hc = [rx * 1.0 + head * 0.7, -head * 0.95];
  else if (eat) hc = T(rx * 1.0 + head * 0.6, -head * 0.95 - by * 0.0);
  else hc = T(rx * 0.72 + b.neck * s * 0.45 + head * 0.3, by - ry * 0.45 - b.neck * s - head * 0.15);
  if (eat) hc = [rx * 1.05 + head * 0.6, -head * 0.95];
  if (sit) hc = [hc[0] - head * 0.2, hc[1]];
  const nod = mood === 'happy' ? Math.sin(t * 6) * head * 0.04 : 0;
  hc = [hc[0], hc[1] + nod];
  const neckW = b.neck > 0.25 ? head * 0.75 : head * 1.25;
  const slim = clamp((0.46 - b.hgt / b.len) / 0.12, 0, 1) * (b.ear === 'big' || b.wool ? 0 : 1);
  const bodyP = smoothPath(([[-1.02, 0.0], [-0.9, -0.66], [-0.46, -0.96], [0.12, -0.88 + slim * 0.05], [0.66, -1.0], [1.04, -0.58], [1.12, 0.14], [0.84, 0.88], [0.26, 0.98 - slim * 0.16], [-0.3, 0.9 - slim * 0.36], [-0.8, 0.86 - slim * 0.06]] as P[]).map(([a, c]) => T(a * rx, by + c * ry)), true);
  const headP = pEll(hc[0], hc[1], head, head * 0.95);
  const snoutC: P = [hc[0] + head * 0.62 + b.snout * s * 0.4, hc[1] + head * 0.3];
  const snRx = head * 0.3 + b.snout * s * 0.5;
  const snRy = head * 0.45;
  const main: Part[] = [...tailParts, { p: pLine([nb, hc]), w: neckW, c: b.c }];
  if (b.wool) {
    const p = new Path2D();
    for (let k = 0; k < 14; k++) {
      const a = (k / 14) * TAU;
      const q = T(Math.cos(a) * rx * 0.92, by + Math.sin(a) * ry * 0.9);
      p.moveTo(q[0] + s * 0.09, q[1]);
      p.arc(q[0], q[1], s * 0.09, 0, TAU);
    }
    main.push({ p, fill: b.c }, { p: bodyP, fill: b.c });
  } else main.push({ p: bodyP, fill: b.c });
  if (b.hump) main.push({ p: pEll(...T(-rx * 0.05, by - ry * 0.9), rx * 0.42, ry * 0.65), fill: b.c });
  if (b.mane && b.mane !== b.c && b.tail !== 'dino' && b.ear === 'round') {
    const fluff = new Path2D();
    for (let k = 0; k <= 18; k++) {
      const a = (k / 18) * TAU;
      const px = hc[0] - head * 0.14 + Math.cos(a) * head * 1.5;
      const py = hc[1] + head * 0.1 + Math.sin(a) * head * 1.5;
      const am = a - TAU / 36;
      if (k) fluff.quadraticCurveTo(hc[0] - head * 0.14 + Math.cos(am) * head * 1.98, hc[1] + head * 0.1 + Math.sin(am) * head * 1.96, px, py);
      else fluff.moveTo(px, py);
    }
    fluff.closePath();
    main.push({ p: fluff, fill: b.mane });
  }
  const earC = b.earC ?? b.c;
  const earBack: Part[] = [];
  if (b.ear === 'pointy') {
    const tw = Math.sin(t * 1.3 + seed) > 0.9 ? head * 0.08 : 0;
    for (const [e0, far2] of [[0.42, true], [0, false]] as [number, boolean][]) {
      const p = new Path2D();
      p.moveTo(hc[0] - head * (0.78 - e0 * 1.5), hc[1] - head * 0.38);
      p.quadraticCurveTo(hc[0] - head * (0.86 - e0 * 1.9), hc[1] - head * 1.2 - tw, hc[0] - head * (0.62 - e0 * 2.1), hc[1] - head * 1.62 - tw);
      p.quadraticCurveTo(hc[0] - head * (0.14 - e0 * 1.8), hc[1] - head * 1.3, hc[0] - head * (0.02 - e0 * 1.6), hc[1] - head * 0.72);
      p.closePath();
      earBack.push({ p, fill: far2 ? shade(earC, -0.2) : earC });
    }
  } else if (b.ear === 'round') earBack.push({ p: pEll(hc[0] - head * 0.45, hc[1] - head * 0.78, head * 0.36, head * 0.36), fill: earC });
  else if (b.ear === 'long') earBack.push({ p: pEll(hc[0] + head * 0.12, hc[1] - head * 1.4, head * 0.2, head * 0.72, 0.12 + Math.sin(t * 1.7 + 1) * 0.05), fill: shade(earC, -0.2) }, { p: pEll(hc[0] - head * 0.3, hc[1] - head * 1.45, head * 0.22, head * 0.75, -0.25 + Math.sin(t * 2) * 0.05), fill: earC });
  else if (b.ear === 'side') earBack.push({ p: pEll(hc[0] - head * 0.8, hc[1] - head * 0.35, head * 0.42, head * 0.17, 0.35), fill: earC });
  else if (b.ear === 'small') earBack.push({ p: pEll(hc[0] - head * 0.5, hc[1] - head * 0.75, head * 0.18, head * 0.22), fill: earC });
  const faceC = b.face ?? b.c;
  main.push(...earBack, { p: headP, fill: faceC });
  if (b.snout > 0) main.push({ p: pEll(snoutC[0], snoutC[1], snRx, snRy), fill: b.belly && !b.face ? b.belly : faceC });
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  const lit: [number, number] = [Math.min(by - ry, hc[1] - head), 0];
  markFace(ctx, hc, head * 1.05, [snoutC[0] + (b.snout > 0 ? snRx * 0.7 : -head * 0.1), snoutC[1] + snRy * 0.35], [-rx, by - ry, rx, 0]);
  sil(ctx, farParts, ow);
  feet.filter((f) => f[1]).forEach(() => undefined);
  sil(ctx, [...nearParts, ...main], ow, lit);
  if (b.belly && !b.wool) clipFill(ctx, bodyP, () => {
    const q = T(rx * 0.12, by + ry * 0.86);
    const g = ctx.createRadialGradient(q[0], q[1], 0, q[0], q[1], rx * 0.95);
    g.addColorStop(0, b.belly as string);
    g.addColorStop(0.55, alpha(b.belly as string, 0.92));
    g.addColorStop(1, alpha(b.belly as string, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(q[0], q[1], rx * 0.95, ry * 0.8, ang, 0, TAU);
    ctx.fill();
  });
  clipFill(ctx, bodyP, () => {
    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = ry * 0.24;
    ctx.lineCap = 'round';
    ctx.beginPath();
    const h0 = T(-rx * 0.62, by - ry * 0.58);
    const h1 = T(0, by - ry * 0.95);
    const h2 = T(rx * 0.6, by - ry * 0.6);
    ctx.moveTo(h0[0], h0[1]);
    ctx.quadraticCurveTo(h1[0], h1[1], h2[0], h2[1]);
    ctx.stroke();
  });
  if (b.spots || b.stripes) clipFill(ctx, bodyP, () => {
    for (let k = 0; k < 9; k++) {
      if (b.spots) {
        const q = T(-rx * 0.8 + rand(k * 3.3 + 1) * rx * 1.6, by - ry * 0.8 + rand(k * 7.1 + 2) * ry * 1.5);
        ctx.fillStyle = b.spots;
        ctx.beginPath();
        ctx.ellipse(q[0], q[1], rx * (0.1 + rand(k) * 0.1), ry * (0.16 + rand(k * 2) * 0.14), rand(k * 5) * 3, 0, TAU);
        ctx.fill();
      } else if (b.stripes) {
        const xk = -rx * 0.75 + (k / 8) * rx * 1.5;
        const a = T(xk, by - ry);
        const c2 = T(xk + rx * 0.08, by);
        const d = T(xk - rx * 0.02, by + ry * 0.4);
        ctx.strokeStyle = b.stripes;
        ctx.lineWidth = rx * 0.07;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.quadraticCurveTo(c2[0], c2[1], d[0], d[1]);
        ctx.stroke();
      }
    }
  });
  if (b.mane && b.ear !== 'round' && b.neck > 0.15) {
    ctx.strokeStyle = b.mane;
    ctx.lineWidth = head * 0.35;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(nb[0] - head * 0.2, nb[1] - head * 0.35);
    ctx.lineTo(hc[0] - head * 0.45, hc[1] - head * 0.55);
    ctx.stroke();
  }
  if (b.tail === 'bushy' || b.tail === 'squirrel') clipFill(ctx, plume, () => {
    if (b.tip) {
      ctx.fillStyle = b.tip;
      ctx.beginPath();
      const [ex, ey] = [tx - s * 0.42, ty - s * 0.24 + lash];
      ctx.moveTo(ex - s * 0.12, ey - s * 0.12);
      ctx.lineTo(ex + s * 0.2, ey - s * 0.06);
      for (let k = 0; k < 6; k++) ctx.lineTo(ex + s * (0.155 - k * 0.055 + (k % 2 ? 0.03 : 0)), ey + s * (0.045 + k * 0.028 + (k % 2 ? 0.035 : 0)));
      ctx.lineTo(ex - s * 0.2, ey + s * 0.1);
      ctx.closePath();
      ctx.fill();
    }
    if (b.tail === 'squirrel') {
      ctx.strokeStyle = alpha(shade(tc, 0.35), 0.5);
      ctx.lineWidth = s * 0.06;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(tx - s * 0.06, ty + s * 0.02);
      ctx.bezierCurveTo(tx - s * 0.3, ty, tx - s * 0.28 + lash, ty - s * 0.42, tx - s * 0.08 + lash, ty - s * 0.46);
      ctx.stroke();
    }
  });
  if (b.belly && !b.hoof && !b.wool && b.snout > 0.03 && !sleep && b.tail !== 'dino') {
    const a0: P = [hc[0] + head * 0.42, hc[1] + head * 0.7];
    const a1 = T(rx * 1.12, by - ry * 0.1);
    const a2 = T(rx * 0.72, by + ry * 0.42);
    const a3: P = [hc[0] - head * 0.18, hc[1] + head * 0.78];
    const bib = new Path2D();
    bib.moveTo(a0[0], a0[1]);
    bib.quadraticCurveTo(a1[0] + rx * 0.1, (a0[1] + a1[1]) / 2, a1[0], a1[1]);
    for (let k = 1; k <= 5; k++) bib.lineTo(lerp(a1[0], a2[0], k / 5) + (k % 2 ? 0 : -rx * 0.03), lerp(a1[1], a2[1], k / 5) + (k % 2 ? ry * 0.16 : -ry * 0.06));
    bib.quadraticCurveTo(a3[0] + head * 0.1, (a2[1] + a3[1]) / 2, a3[0], a3[1]);
    bib.closePath();
    const neckP = taper([nb, [lerp(nb[0], hc[0], 0.33), lerp(nb[1], hc[1], 0.33)], [lerp(nb[0], hc[0], 0.66), lerp(nb[1], hc[1], 0.66)], hc], neckW, neckW);
    ctx.save();
    ctx.globalCompositeOperation = 'source-atop';
    for (const zone of [bodyP, neckP]) clipFill(ctx, zone, () => {
      ctx.fillStyle = b.belly as string;
      ctx.fill(bib);
    });
    ctx.restore();
    if (b.snout > 0) {
      ctx.save();
      const redo = new Path2D();
      redo.ellipse(hc[0], hc[1], head, head * 0.95, 0, 0, TAU);
      clipFill(ctx, redo, () => {
        ctx.fillStyle = shade(faceC, -0.03);
        ctx.fill(redo);
        ellipse(ctx, hc[0] - head * 0.2, hc[1] - head * 0.7, head * 0.6, head * 0.26, 'rgba(255,255,255,0.16)');
      });
      ctx.fillStyle = b.belly && !b.face ? b.belly : faceC;
      ctx.beginPath();
      ctx.ellipse(snoutC[0], snoutC[1], snRx, snRy, 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
  }
  if (b.ear === 'floppy' || b.ear === 'big') {
    const big = b.ear === 'big';
    const ep = pEll(hc[0] - head * (big ? 0.4 : 0.45), hc[1] + head * (big ? 0.15 : 0.25), head * (big ? 0.7 : 0.26), head * (big ? 0.95 : 0.6), big ? 0.1 : 0.35 + Math.sin(t * 4) * 0.06);
    sil(ctx, [{ p: ep, fill: big ? shade(b.c, -0.08) : earC }], ow);
  }
  if (b.ear === 'long') ellipse(ctx, hc[0] - head * 0.31, hc[1] - head * 1.42, head * 0.1, head * 0.52, '#eeb0a8', -0.25 + Math.sin(t * 2) * 0.05);
  if (b.ear === 'pointy' && b.mane === undefined) {
    ctx.fillStyle = b.nose && /^#[ef]/i.test(b.nose) ? b.nose : '#e9a79a';
    ctx.beginPath();
    ctx.moveTo(hc[0] - head * 0.62, hc[1] - head * 0.72);
    ctx.quadraticCurveTo(hc[0] - head * 0.68, hc[1] - head * 1.14, hc[0] - head * 0.58, hc[1] - head * 1.36);
    ctx.quadraticCurveTo(hc[0] - head * 0.28, hc[1] - head * 1.12, hc[0] - head * 0.24, hc[1] - head * 0.86);
    ctx.closePath();
    ctx.fill();
  }
  if (b.patch) {
    ellipse(ctx, hc[0] + head * 0.25, hc[1] - head * 0.12, head * 0.28, head * 0.22, b.patch, -0.4);
  }
  if (b.trunk) {
    const sw = Math.sin(t * 2) * head * 0.25;
    sil(ctx, [{ p: pCurve(hc[0] + head * 0.75, hc[1] + head * 0.15, hc[0] + head * 1.45, hc[1] + head * 0.6, hc[0] + head * 1.15 + sw, hc[1] + head * 1.7), w: head * 0.38, c: b.c }], ow);
    line(ctx, hc[0] + head * 0.55, hc[1] + head * 0.55, hc[0] + head * 0.7, hc[1] + head * 0.8, '#fffdf2', head * 0.12);
  }
  if (b.horns) {
    ctx.lineCap = 'round';
    for (const dx of [-0.15, 0.2]) {
      const hx = hc[0] + head * dx;
      const hy = hc[1] - head * 0.8;
      ctx.strokeStyle = INK;
      ctx.lineWidth = head * 0.2 + ow * 2;
      ctx.beginPath();
      ctx.moveTo(hx, hy + head * 0.1);
      ctx.quadraticCurveTo(hx - head * 0.25, hy - head * 0.3, hx - head * 0.1, hy - head * 0.5);
      ctx.stroke();
      ctx.strokeStyle = b.horns;
      ctx.lineWidth = head * 0.2;
      ctx.stroke();
    }
  }
  if (b.antlers) {
    ctx.strokeStyle = '#8a6a4a';
    ctx.lineWidth = head * 0.12;
    ctx.lineCap = 'round';
    for (const dx of [-0.2, 0.15]) {
      const ax = hc[0] + head * dx;
      const ay = hc[1] - head * 0.8;
      ctx.beginPath();
      ctx.moveTo(ax, ay);
      ctx.lineTo(ax - head * 0.3, ay - head * 1.1);
      ctx.moveTo(ax - head * 0.12, ay - head * 0.45);
      ctx.lineTo(ax + head * 0.3, ay - head * 0.85);
      ctx.moveTo(ax - head * 0.22, ay - head * 0.8);
      ctx.lineTo(ax - head * 0.7, ay - head * 1.05);
      ctx.stroke();
    }
  }
  if (b.ossicones) for (const dx of [-0.2, 0.15]) {
    line(ctx, hc[0] + head * dx, hc[1] - head * 0.8, hc[0] + head * dx - head * 0.05, hc[1] - head * 1.3, '#a8571e', head * 0.14);
    circle(ctx, hc[0] + head * dx - head * 0.05, hc[1] - head * 1.35, head * 0.13, '#7a3f16');
  }
  if (b.hoof) for (const [p, isFar] of feet) {
    void p;
    void isFar;
  }
  if (mood !== 'angry') ellipse(ctx, hc[0] + head * 0.06, hc[1] + head * 0.24, head * 0.17, head * 0.1, 'rgba(240,90,80,0.18)');
  animalEye(ctx, hc[0] + head * 0.24, hc[1] - head * 0.16, head * 0.2, mood, t, seed);
  if (b.snout > 0 || b.nose) {
    const nx = b.snout > 0 ? snoutC[0] + snRx * 0.78 : hc[0] + head * 0.9;
    const ny = b.snout > 0 ? snoutC[1] - snRy * 0.35 : hc[1] + head * 0.1;
    if (b.nose) ellipse(ctx, nx, ny, head * 0.11, head * 0.08, b.nose);
    const mx = b.snout > 0 ? snoutC[0] + snRx * 0.35 : hc[0] + head * 0.6;
    const my = b.snout > 0 ? snoutC[1] + snRy * 0.45 : hc[1] + head * 0.45;
    if (o.talk || mood === 'angry' || mood === 'scared' || mood === 'surprised') {
      const open = o.talk ? Math.abs(Math.sin(t * 12)) * head * 0.18 : head * 0.15;
      ellipse(ctx, mx, my, head * 0.16, open + head * 0.03, '#5a1f2b', 0, INK, ow);
      if (mood === 'angry') for (let k = -1; k <= 1; k++) polygon(ctx, [[mx + k * head * 0.08 - head * 0.035, my - open], [mx + k * head * 0.08 + head * 0.035, my - open], [mx + k * head * 0.08, my - open + head * 0.08]], '#ffffff');
    } else {
      ctx.beginPath();
      ctx.arc(mx, my - head * 0.08, head * 0.14, Math.PI * 0.2, Math.PI * (mood === 'sad' ? 0.2 : 0.8), mood === 'sad');
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow * 1.2;
      ctx.stroke();
    }
    if (b.whiskers) for (let k = -1; k <= 1; k++) line(ctx, nx - head * 0.05, ny + head * 0.08, nx + head * 0.45, ny + head * 0.02 + k * head * 0.12, 'rgba(30,26,40,0.7)', Math.max(1, ow * 0.6));
  }
  if (mood === 'sleep' && pose === 'sleep') {
    const k = (t * 0.6) % 1;
    ctx.globalAlpha = 1 - k;
    text(ctx, 'z', hc[0] + head * 0.6 + k * head, hc[1] - head * 1.2 - k * head * 1.4, { size: head * (0.6 + k * 0.5), color: '#ffffff', weight: 900, font: 'clean', stroke: INK });
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

interface Avian { c: string; wing?: string; belly?: string; beak: string; beakL: number; up: number; legC: string; legL: number; crest?: string; tail?: string; neck?: number; eyeRing?: string; head?: number; bill?: string; web?: boolean; hood?: string; tip?: string; tailC?: string; dark?: boolean }
const BIRDS: Record<string, Avian> = {
  chicken: { c: '#fbf6ec', wing: '#ece2d0', beak: '#f4a52c', beakL: 0.085, up: 0.2, legC: '#f2a033', legL: 0.18, crest: 'comb', tail: 'fan', head: 1.08 },
  rooster: { c: '#c9552f', wing: '#8f3a22', belly: '#f0a93c', beak: '#f4b13c', beakL: 0.09, up: 0.35, legC: '#f2a72e', legL: 0.2, crest: 'comb', tail: 'rooster', hood: '#e8963a' },
  duck: { c: '#ffffff', wing: '#ecedf3', beak: '#ff9f2e', beakL: 0.15, up: 0.05, legC: '#ff9438', legL: 0.1, tail: 'short', bill: 'bill', web: true, head: 1.08 },
  duckling: { c: '#ffdc4a', wing: '#f6c52c', beak: '#ff9438', beakL: 0.11, up: 0.1, legC: '#ff9438', legL: 0.09, tail: 'short', bill: 'bill', web: true, head: 1.42 },
  chick: { c: '#ffe066', wing: '#fbcc3c', beak: '#ff9438', beakL: 0.06, up: 0.1, legC: '#ff9438', legL: 0.1, tail: 'short', head: 1.5 },
  swan: { c: '#ffffff', wing: '#eef0f6', beak: '#ff8a3a', beakL: 0.12, up: 0.05, legC: '#3a3a44', legL: 0.08, tail: 'short', bill: 'bill', web: true, neck: 0.34, head: 0.82 },
  owl: { c: '#8a6444', wing: '#6f4d33', belly: '#ecd8b6', beak: '#f2a72e', beakL: 0.06, up: 1, legC: '#f2a72e', legL: 0.05, eyeRing: '#ffc94a', head: 1.5 },
  penguin: { c: '#2f3a5c', wing: '#2f3a5c', belly: '#f7f8fc', beak: '#ff9b32', beakL: 0.1, up: 1, legC: '#ff9438', legL: 0.05 },
  parrot: { c: '#e6453c', wing: '#2f7fd6', belly: '#f8664a', beak: '#33313c', beakL: 0.1, up: 0.6, legC: '#7d818e', legL: 0.09, tail: 'long', tailC: '#d23a38', tip: '#ffd23f', bill: 'hook', eyeRing: '#ffffff', head: 1.12 },
  eagle: { c: '#6a4529', wing: '#573721', beak: '#ffbe3a', beakL: 0.13, up: 0.4, legC: '#ffbe3a', legL: 0.11, tail: 'wedge', tailC: '#f7f2e8', hood: '#fdf9f0', bill: 'hook', head: 1.05 },
  pigeon: { c: '#8d99b0', wing: '#a9b4c8', belly: '#a3aec2', beak: '#3d3f4c', beakL: 0.075, up: 0.15, legC: '#e8707a', legL: 0.09, tail: 'wedge', hood: '#5f7f92', tip: '#566075' },
  dove: { c: '#ffffff', wing: '#eef1f8', beak: '#e6a08a', beakL: 0.07, up: 0.15, legC: '#e88a86', legL: 0.08, tail: 'wedge' },
  seagull: { c: '#ffffff', wing: '#b3bfd2', beak: '#ffbe3a', beakL: 0.12, up: 0.1, legC: '#ffa844', legL: 0.13, tail: 'wedge', tailC: '#f0f3f9', web: true, tip: '#3a4256' },
  flamingo: { c: '#ff9bb8', wing: '#f4749d', beak: '#ffc2cf', beakL: 0.1, up: 0.1, legC: '#ee6f98', legL: 0.55, tail: 'short', bill: 'bent', web: true, neck: 0.5, head: 0.78 },
  crow: { c: '#33343f', wing: '#262732', beak: '#4a4b58', beakL: 0.13, up: 0.15, legC: '#4a4b58', legL: 0.11, tail: 'wedge', dark: true },
  robin: { c: '#8a6f56', wing: '#6f5843', belly: '#f0733a', beak: '#4a4036', beakL: 0.07, up: 0.2, legC: '#a5735a', legL: 0.12, tail: 'wedge', head: 1.25 },
  bluebird: { c: '#4a9be0', wing: '#2f79c4', belly: '#ffd9a8', beak: '#3a3a46', beakL: 0.065, up: 0.2, legC: '#6a6470', legL: 0.11, tail: 'wedge', head: 1.3 },
};

function luma(color: string): number {
  const c = parseColor(color);
  return c ? (c[0] * 0.3 + c[1] * 0.59 + c[2] * 0.11) / 255 : 0.5;
}
function toneOf(ctx: C, y0: number, y1: number, c: string, up = 0.18, down = -0.24): CanvasGradient {
  const g = ctx.createLinearGradient(0, y0, 0, y1);
  g.addColorStop(0, shade(c, up));
  g.addColorStop(0.45, c);
  g.addColorStop(1, shade(c, down));
  return g;
}
function inkPath(ctx: C, p: Path2D, c: string, y0: number, y1: number, ow: number, edge = true) {
  ctx.fillStyle = toneOf(ctx, y0, y1, c);
  ctx.fill(p);
  if (!edge) return;
  ctx.strokeStyle = shade(c, -0.45);
  ctx.lineWidth = ow;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke(p);
}
function plumes(ctx: C, len: number, h: number, c: string, ow: number, tip?: string) {
  const n = 5;
  const p = new Path2D();
  p.moveTo(h * 0.22, -h * 0.08);
  p.bezierCurveTo(h * 0.05, -h * 0.56, -len * 0.55, -h * 0.6, -len, h * 0.16);
  let q: P = [-len, h * 0.16];
  for (let i = 1; i <= n; i++) {
    const k = i / n;
    const r: P = [lerp(-len, h * 0.1, k), h * (0.16 + 0.36 * Math.sin(k * Math.PI * 0.72))];
    p.quadraticCurveTo(lerp(q[0], r[0], 0.4), Math.max(q[1], r[1]) + h * 0.2, r[0], r[1]);
    q = r;
  }
  p.quadraticCurveTo(h * 0.42, h * 0.28, h * 0.22, -h * 0.08);
  p.closePath();
  const g = ctx.createLinearGradient(0, -h * 0.5, -len * 0.35, h * 0.75);
  g.addColorStop(0, shade(c, 0.16));
  g.addColorStop(0.5, c);
  g.addColorStop(1, tip ?? shade(c, -0.26));
  ctx.fillStyle = g;
  ctx.fill(p);
  ctx.save();
  ctx.clip(p);
  ctx.strokeStyle = alpha(shade(c, -0.5), 0.5);
  ctx.lineWidth = ow * 0.8;
  for (let row = 0; row < 2; row++) for (let i = 0; i < 5 - row; i++) {
    ctx.beginPath();
    ctx.arc(lerp(-len * 0.68, h * 0.04, (i + row * 0.5) / 4), -h * 0.14 + row * h * 0.22, len * 0.1, 0.1, Math.PI - 0.1);
    ctx.stroke();
  }
  ctx.restore();
  ctx.strokeStyle = shade(c, -0.45);
  ctx.lineWidth = ow;
  ctx.lineJoin = 'round';
  ctx.stroke(p);
}
function birdFoot(ctx: C, x: number, y: number, w: number, c: string, ow: number, web: boolean) {
  const p = new Path2D();
  if (web) {
    p.moveTo(x - w * 0.25, y - w * 0.14);
    p.quadraticCurveTo(x + w * 0.3, y - w * 0.34, x + w * 0.85, y - w * 0.02);
    p.quadraticCurveTo(x + w * 0.66, y + w * 0.12, x + w * 0.5, y);
    p.quadraticCurveTo(x + w * 0.32, y + w * 0.14, x + w * 0.16, y + w * 0.02);
    p.quadraticCurveTo(x - w * 0.1, y + w * 0.12, x - w * 0.25, y - w * 0.14);
    p.closePath();
    inkPath(ctx, p, c, y - w * 0.3, y + w * 0.1, ow * 0.8);
    return;
  }
  p.moveTo(x - w * 0.4, y);
  p.lineTo(x, y - w * 0.1);
  p.lineTo(x + w * 0.7, y - w * 0.03);
  p.moveTo(x, y - w * 0.1);
  p.lineTo(x + w * 0.45, y + w * 0.12);
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = shade(c, -0.45);
  ctx.lineWidth = w * 0.2 + ow * 1.4;
  ctx.stroke(p);
  ctx.strokeStyle = c;
  ctx.lineWidth = w * 0.2;
  ctx.stroke(p);
}
function birdBill(ctx: C, kind: string, x: number, y: number, L: number, r: number, c: string, open: number, ow: number) {
  const low = new Path2D();
  low.moveTo(x - r * 0.12, y + r * 0.08);
  if (kind === 'bill') low.quadraticCurveTo(x + L * 0.5, y + r * 0.16 + open, x + L * 0.86, y + r * 0.14 + open);
  else low.quadraticCurveTo(x + L * 0.4, y + r * 0.12 + open, x + L * 0.66, y + r * 0.16 + open);
  low.quadraticCurveTo(x + L * 0.4, y + r * 0.4 + open * 0.8, x - r * 0.12, y + r * 0.32);
  low.closePath();
  inkPath(ctx, low, shade(c, -0.16), y, y + r * 0.4, ow * 0.8);
  const p = new Path2D();
  if (kind === 'hook') {
    p.moveTo(x - r * 0.18, y - r * 0.36);
    p.bezierCurveTo(x + L * 0.62, y - r * 0.5, x + L * 1.1, y - r * 0.05, x + L * 0.84, y + r * 0.56);
    p.quadraticCurveTo(x + L * 0.66, y + r * 0.16, x - r * 0.12, y + r * 0.18);
  } else if (kind === 'bill') {
    p.moveTo(x - r * 0.14, y - r * 0.26);
    p.bezierCurveTo(x + L * 0.3, y - r * 0.18, x + L * 0.6, y - r * 0.02, x + L, y - r * 0.08);
    p.quadraticCurveTo(x + L * 1.16, y + r * 0.08, x + L * 0.96, y + r * 0.18);
    p.quadraticCurveTo(x + L * 0.4, y + r * 0.22, x - r * 0.12, y + r * 0.2);
  } else if (kind === 'bent') {
    p.moveTo(x - r * 0.14, y - r * 0.34);
    p.bezierCurveTo(x + L * 0.6, y - r * 0.4, x + L * 1.0, y + r * 0.1, x + L * 0.8, y + r * 1.0);
    p.quadraticCurveTo(x + L * 0.5, y + r * 0.7, x + L * 0.4, y + r * 0.36);
    p.quadraticCurveTo(x + L * 0.2, y + r * 0.24, x - r * 0.12, y + r * 0.24);
  } else {
    p.moveTo(x - r * 0.14, y - r * 0.28);
    p.quadraticCurveTo(x + L * 0.55, y - r * 0.24, x + L, y + r * 0.1);
    p.quadraticCurveTo(x + L * 0.4, y + r * 0.16, x - r * 0.12, y + r * 0.16);
  }
  p.closePath();
  inkPath(ctx, p, c, y - r * 0.4, y + r * 0.35, ow * 0.8);
  if (kind === 'bent') clipFill(ctx, p, () => rect(ctx, x + L * 0.2, y + r * 0.42, L * 1.2, r, '#2a2730'));
  else ellipse(ctx, x + L * 0.26, y - r * 0.08, r * 0.05, r * 0.035, shade(c, -0.6));
}
function sideBird(ctx: C, b: Avian, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const fly = pose === 'fly';
  const swim = pose === 'swim';
  const run = pose === 'run';
  const walk = pose === 'walk' || run;
  const rest = pose === 'sit' || pose === 'sleep';
  const mood = pose === 'sleep' ? 'sleep' : String(o.mood ?? 'neutral');
  const happy = mood === 'happy' || mood === 'laugh' || mood === 'excited';
  const ow = Math.max(1, s * 0.0085);
  const legL = swim || fly || rest ? 0 : b.legL * s;
  const rx = s * 0.335;
  const ry = s * 0.235;
  const beat = t * (run ? 13 : 8);
  const hop = pose === 'jump' ? Math.abs(Math.sin(t * 5)) * s * 0.2 : walk ? Math.abs(Math.sin(beat)) * s * 0.025 : fly ? Math.sin(t * 6) * s * 0.04 : 0;
  const breathe = Math.sin(t * 2.2 + num(o.seed, 0)) * s * 0.004;
  const by = -legL - ry - hop + (swim ? ry * 0.45 : 0);
  const hr = s * 0.14 * (b.head ?? 1);
  const neck = (b.neck ?? 0) * s;
  const peck = pose === 'eat' ? 0.5 + 0.5 * Math.sin(t * 6) : 0;
  const long = neck > 0;
  const nod = walk ? Math.sin(beat) * s * 0.018 : 0;
  const hc: P = [rx * 0.78 + nod + peck * hr * 0.9, by - ry * 0.82 - neck - hr * 0.38 + breathe + peck * (ry * 1.5 + neck)];
  const wingC = b.wing ?? shade(b.c, -0.12);
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (fly) ctx.rotate(-0.06);
  if (legL > 0 || pose === 'jump') {
    [-0.2, 0.16].forEach((dx, i) => {
      const sw = walk ? Math.sin(beat + (i ? 0 : Math.PI)) * s * 0.07 : 0;
      const up = walk ? Math.max(0, Math.cos(beat + (i ? 0 : Math.PI))) * s * 0.04 : 0;
      const x0 = dx * rx;
      const c = i ? b.legC : shade(b.legC, -0.14);
      const fx2 = x0 + sw;
      const fy = -s * 0.008 - up - hop * (pose === 'jump' ? 1 : 0);
      const bent = long && i > 0 && !walk;
      const p = bent ? pLine([[x0, by + ry * 0.7], [x0 + s * 0.13, by + ry + legL * 0.5], [x0 - s * 0.03, by + ry + legL * 0.46]]) : pLine([[x0, by + ry * 0.7], [x0 + sw * 0.35 - s * 0.012, (by + ry + fy) / 2], [fx2, fy]]);
      const w = s * (long ? 0.024 : 0.032);
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.strokeStyle = shade(c, -0.45);
      ctx.lineWidth = w + ow * 1.5;
      ctx.stroke(p);
      ctx.strokeStyle = c;
      ctx.lineWidth = w;
      ctx.stroke(p);
      if (!bent) birdFoot(ctx, fx2, fy, s * 0.11, c, ow, !!b.web);
    });
  } else if (rest) for (const dx of [0.05, 0.3]) birdFoot(ctx, dx * rx, -s * 0.004, s * 0.11, b.legC, ow, !!b.web);
  const flapA = fly ? Math.sin(t * 13) : 0;
  if (fly) {
    ctx.save();
    ctx.translate(rx * 0.22, by - ry * 0.45);
    ctx.rotate(0.62 + flapA * 0.85 + 0.18);
    plumes(ctx, s * 0.58, s * 0.26, shade(wingC, -0.2), ow, b.tip);
    ctx.restore();
  }
  const tail = b.tail ?? 'short';
  const feather = (x: number, y: number, len: number, w: number, a: number, c: string) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(a);
    const p = new Path2D();
    p.moveTo(0, -w * 0.35);
    p.bezierCurveTo(-len * 0.4, -w * 0.75, -len * 0.95, -w * 0.6, -len, 0);
    p.bezierCurveTo(-len * 0.95, w * 0.6, -len * 0.4, w * 0.75, 0, w * 0.35);
    p.closePath();
    inkPath(ctx, p, c, -w * 0.6, w * 0.6, ow * 0.8);
    line(ctx, -len * 0.1, 0, -len * 0.85, 0, alpha(shade(c, -0.5), 0.45), ow * 0.6);
    ctx.restore();
  };
  const tx = -rx * 0.82;
  const ty = by - ry * 0.12;
  const tc = b.tailC ?? wingC;
  const wag = happy ? Math.sin(t * 11) * 0.12 : 0;
  if (tail === 'fan') for (let i = 0; i < 5; i++) feather(tx, ty, rx * (0.72 + 0.1 * Math.sin((i / 4) * Math.PI)), s * 0.07, 0.95 - i * 0.24 + wag, shade(tc, (i % 2 ? -0.08 : 0)));
  else if (tail === 'wedge') for (let i = 0; i < 4; i++) feather(tx, ty + ry * 0.05, rx * 0.8, s * 0.07, 0.12 - i * 0.16 + wag, shade(tc, i % 2 ? -0.08 : 0));
  else if (tail === 'long') for (let i = 0; i < 3; i++) feather(tx, ty + ry * 0.1, rx * (1.7 - i * 0.28), s * 0.06, -0.62 - i * 0.12 + wag, i === 1 ? shade(tc, 0.1) : tc);
  else if (tail === 'rooster') {
    const cs = ['#1f3f36', '#2c6b56', '#18302b', '#3a8a6a', '#22483d'];
    for (let i = 0; i < 5; i++) {
      const p = pCurve(tx, ty, tx - rx * (0.55 + i * 0.1), by - ry * (2.3 - i * 0.34), tx - rx * (0.95 + (i % 2) * 0.08), by - ry * (0.9 - i * 0.42));
      ctx.lineCap = 'round';
      ctx.strokeStyle = shade(cs[i], -0.45);
      ctx.lineWidth = s * 0.06 + ow * 1.5;
      ctx.stroke(p);
      ctx.strokeStyle = cs[i];
      ctx.lineWidth = s * 0.06;
      ctx.stroke(p);
    }
  } else for (let i = 0; i < 3; i++) feather(tx, ty, rx * 0.5, s * 0.075, 0.62 - i * 0.26 + wag, shade(tc, i % 2 ? -0.06 : 0));
  const body = new Path2D();
  if (long) {
    const nk = new Path2D();
    nk.moveTo(rx * 0.55, by - ry * 0.1);
    nk.bezierCurveTo(rx * 1.55, by - ry * 0.7 - neck * 0.1, rx * 0.35 + peck * rx, by - ry - neck * 0.62 + peck * neck, hc[0], hc[1]);
    ctx.lineCap = 'round';
    ctx.strokeStyle = shade(b.c, -0.45);
    ctx.lineWidth = s * 0.075 + ow * 2;
    ctx.stroke(nk);
    ctx.strokeStyle = b.c;
    ctx.lineWidth = s * 0.075;
    ctx.stroke(nk);
    body.ellipse(0, by, rx, ry, -0.12, 0, TAU);
    const hp = pEll(hc[0], hc[1], hr, hr * 0.92);
    inkPath(ctx, body, b.c, by - ry, by + ry, ow);
    inkPath(ctx, hp, b.c, hc[1] - hr, hc[1] + hr * 1.6, ow);
    ctx.strokeStyle = b.c;
    ctx.lineWidth = s * 0.06;
    ctx.beginPath();
    ctx.moveTo(rx * 0.5, by - ry * 0.05);
    ctx.lineTo(rx * 0.86, by - ry * 0.36);
    ctx.stroke();
  } else {
    body.arc(hc[0], hc[1], hr, -2.5, 0.95);
    body.bezierCurveTo(hc[0] + hr * 0.5, hc[1] + hr * 1.5, rx * 1.1, by - ry * 0.35, rx * 1.0, by + ry * 0.1);
    body.bezierCurveTo(rx * 0.9, by + ry * 0.8, rx * 0.35, by + ry, -rx * 0.08, by + ry);
    body.bezierCurveTo(-rx * 0.62, by + ry, -rx * 0.98, by + ry * 0.36, -rx * 1.03, by - ry * 0.2);
    body.bezierCurveTo(-rx * 0.6, by - ry * 0.62, hc[0] - hr * 1.7, by - ry * 0.62, hc[0] - hr * 0.8, hc[1] - hr * 0.6);
    body.closePath();
    inkPath(ctx, body, b.c, hc[1] - hr, by + ry, ow);
  }
  markFace(ctx, hc, hr * 1.05, [hc[0] + hr * 0.85 + b.beakL * s * 0.8, hc[1] + hr * 0.25], [-rx, by - ry, rx, 0]);
  clipFill(ctx, body, () => {
    if (b.belly) {
      const g = ctx.createRadialGradient(rx * 0.55, by + ry * 0.4, 0, rx * 0.55, by + ry * 0.4, rx * 0.95);
      g.addColorStop(0, b.belly);
      g.addColorStop(0.62, b.belly);
      g.addColorStop(1, alpha(b.belly, 0));
      ctx.fillStyle = g;
      ctx.fillRect(-rx * 0.6, by - ry * 1.4, rx * 2, ry * 2.6);
    }
    if (b.hood) {
      ctx.beginPath();
      ctx.moveTo(hc[0] - hr * 2.4, hc[1] - hr * 2);
      ctx.lineTo(hc[0] + hr * 2.4, hc[1] - hr * 2);
      const y1 = hc[1] + hr * 1.05;
      ctx.lineTo(hc[0] + hr * 2.4, y1);
      for (let i = 0; i < 8; i++) ctx.lineTo(hc[0] + hr * (2.1 - i * 0.6), y1 + (i % 2 ? -hr * 0.12 : hr * 0.24));
      ctx.closePath();
      ctx.fillStyle = b.hood;
      ctx.fill();
    }
    ellipse(ctx, -rx * 0.1, by + ry * 1.12, rx * 1.1, ry * 0.42, 'rgba(30,14,50,0.14)');
    if (!long) ellipse(ctx, hc[0] - hr * 0.3, hc[1] - hr * 0.55, hr * 0.42, hr * 0.2, 'rgba(255,255,255,0.24)', -0.5);
  });
  ctx.save();
  if (fly) {
    ctx.translate(rx * 0.12, by - ry * 0.38);
    ctx.rotate(0.62 + flapA * 0.95);
    plumes(ctx, s * 0.62, s * 0.28, wingC, ow, b.tip);
  } else {
    ctx.translate(rx * 0.34, by - ry * 0.18);
    ctx.rotate(-0.1 + (happy ? 0.16 + Math.sin(t * 12) * 0.14 : 0));
    plumes(ctx, rx * 1.18, ry * 1.12, wingC, ow, b.tip);
  }
  ctx.restore();
  const combC = '#e0463e';
  if (b.crest === 'comb') {
    const p = new Path2D();
    p.moveTo(hc[0] - hr * 0.62, hc[1] - hr * 0.7);
    for (let i = 0; i < 3; i++) p.bezierCurveTo(hc[0] + hr * (-0.95 + i * 0.5), hc[1] - hr * (1.55 + (i === 1 ? 0.25 : 0)), hc[0] + hr * (-0.2 + i * 0.5), hc[1] - hr * (1.6 + (i === 1 ? 0.25 : 0)), hc[0] + hr * (-0.2 + i * 0.4), hc[1] - hr * (1.0 - i * 0.02));
    p.quadraticCurveTo(hc[0], hc[1] - hr * 0.7, hc[0] - hr * 0.62, hc[1] - hr * 0.7);
    p.closePath();
    inkPath(ctx, p, combC, hc[1] - hr * 1.8, hc[1] - hr * 0.7, ow * 0.8);
    const w = pEll(hc[0] + hr * 0.78, hc[1] + hr * 0.82, hr * 0.17, hr * 0.32);
    inkPath(ctx, w, combC, hc[1] + hr * 0.5, hc[1] + hr * 1.2, ow * 0.8);
  }
  if (b.crest === 'tuft') for (let i = 0; i < 3; i++) {
    const p = new Path2D();
    p.moveTo(hc[0] + hr * (0.1 - i * 0.22), hc[1] - hr * 0.86);
    p.quadraticCurveTo(hc[0] - hr * (0.2 + i * 0.3), hc[1] - hr * (1.8 - i * 0.22), hc[0] - hr * (0.75 + i * 0.3), hc[1] - hr * (1.7 - i * 0.3));
    p.quadraticCurveTo(hc[0] - hr * (0.45 + i * 0.25), hc[1] - hr * 1.1, hc[0] - hr * (0.25 + i * 0.22), hc[1] - hr * 0.76);
    p.closePath();
    inkPath(ctx, p, i === 1 ? wingC : b.belly ?? wingC, hc[1] - hr * 1.8, hc[1] - hr * 0.8, ow * 0.8);
  }
  const ex = hc[0] + hr * 0.3;
  const ey = hc[1] - hr * 0.12;
  if (b.eyeRing) ellipse(ctx, ex + hr * 0.05, ey + hr * 0.04, hr * 0.46, hr * 0.42, b.eyeRing);
  animalEye(ctx, ex, ey, hr * 0.27, mood, t, num(o.seed, 0));
  if (mood !== 'angry' && !b.dark) ellipse(ctx, hc[0] + hr * 0.36, hc[1] + hr * 0.42, hr * 0.2, hr * 0.12, 'rgba(244,110,100,0.32)');
  if (mood === 'angry') line(ctx, ex - hr * 0.34, ey - hr * 0.56, ex + hr * 0.34, ey - hr * 0.32, shade(b.hood ?? b.c, -0.6), hr * 0.1);
  if (mood === 'sad' || mood === 'worried') line(ctx, ex - hr * 0.32, ey - hr * 0.38, ex + hr * 0.24, ey - hr * 0.58, shade(b.hood ?? b.c, -0.5), hr * 0.08);
  const L = b.beakL * s;
  const open = o.talk ? Math.abs(Math.sin(t * 11)) * hr * 0.5 : mood === 'scared' || mood === 'surprised' || mood === 'angry' ? hr * 0.32 : 0;
  birdBill(ctx, b.bill ?? 'point', hc[0] + hr * 0.84, hc[1] + hr * 0.08, L, hr, b.beak, open, ow);
  ctx.restore();
}
function owlArt(ctx: C, b: Avian, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const fly = pose === 'fly';
  const walk = pose === 'walk' || pose === 'run';
  const mood = pose === 'sleep' ? 'sleep' : String(o.mood ?? 'neutral');
  const happy = mood === 'happy' || mood === 'laugh' || mood === 'excited';
  const raise = pose === 'cheer' || pose === 'wave' || pose === 'jump';
  const ow = Math.max(1, s * 0.008);
  const c = b.c;
  const wingC = b.wing ?? shade(c, -0.18);
  const cream = b.belly ?? '#ecd9b8';
  const hop = pose === 'jump' ? Math.abs(Math.sin(t * 5)) * s * 0.16 : fly ? Math.sin(t * 5) * s * 0.03 : 0;
  const breathe = 1 + Math.sin(t * 2 + num(o.seed, 0)) * 0.008;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(0, -hop);
  if (walk) ctx.rotate(Math.sin(t * 8) * 0.07);
  ctx.scale(1, breathe);
  for (const e of [-1, 1]) {
    if (fly) {
      ctx.save();
      ctx.scale(e, 1);
      ctx.translate(-s * 0.2, -s * 0.52);
      ctx.rotate(0.3 + Math.sin(t * 10) * 0.7);
      plumes(ctx, s * 0.62, s * 0.34, wingC, ow);
      ctx.restore();
    }
    for (let i = -1; i <= 1; i++) {
      const p = pEll(e * s * 0.115 + i * s * 0.042, -s * 0.022, s * 0.026, s * 0.034, i * -0.25);
      inkPath(ctx, p, b.legC, -s * 0.05, s * 0.01, ow * 0.8);
    }
  }
  const body = new Path2D();
  body.moveTo(0, -s * 0.905);
  for (const e of [1, -1]) {
    if (e > 0) {
      body.bezierCurveTo(s * 0.1, -s * 0.92, s * 0.17, -s * 0.93, s * 0.27, -s);
      body.bezierCurveTo(s * 0.285, -s * 0.9, s * 0.31, -s * 0.82, s * 0.305, -s * 0.68);
      body.bezierCurveTo(s * 0.345, -s * 0.52, s * 0.365, -s * 0.34, s * 0.3, -s * 0.18);
      body.bezierCurveTo(s * 0.25, -s * 0.06, s * 0.12, -s * 0.03, 0, -s * 0.03);
    } else {
      body.bezierCurveTo(-s * 0.12, -s * 0.03, -s * 0.25, -s * 0.06, -s * 0.3, -s * 0.18);
      body.bezierCurveTo(-s * 0.365, -s * 0.34, -s * 0.345, -s * 0.52, -s * 0.305, -s * 0.68);
      body.bezierCurveTo(-s * 0.31, -s * 0.82, -s * 0.285, -s * 0.9, -s * 0.27, -s);
      body.bezierCurveTo(-s * 0.17, -s * 0.93, -s * 0.1, -s * 0.92, 0, -s * 0.905);
    }
  }
  body.closePath();
  inkPath(ctx, body, c, -s, 0, ow);
  markFace(ctx, [0, -s * 0.7], s * 0.24, [0, -s * 0.6], [-s * 0.34, -s * 0.5, s * 0.34, 0]);
  clipFill(ctx, body, () => {
    const g = ctx.createRadialGradient(0, -s * 0.27, 0, 0, -s * 0.27, s * 0.27);
    g.addColorStop(0, shade(cream, 0.1));
    g.addColorStop(0.8, cream);
    g.addColorStop(1, alpha(cream, 0));
    ctx.fillStyle = g;
    ellipse(ctx, 0, -s * 0.27, s * 0.24, s * 0.27, g as unknown as string);
    ctx.strokeStyle = alpha(shade(c, -0.12), 0.75);
    ctx.lineWidth = s * 0.012;
    ctx.lineCap = 'round';
    for (let r = 0; r < 4; r++) for (let i = 0; i < 5 - (r % 2); i++) {
      const fx2 = (i - (4 - (r % 2)) / 2) * s * 0.078;
      ctx.beginPath();
      ctx.arc(fx2, -s * (0.42 - r * 0.082), s * 0.022, 0.25, Math.PI - 0.25);
      ctx.stroke();
    }
    ellipse(ctx, 0, s * 0.01, s * 0.34, s * 0.09, 'rgba(30,14,50,0.18)');
  });
  const closed = happy || mood === 'sleep' || mood === 'sleepy';
  const disc = mix(cream, '#ffffff', 0.35);
  for (const e of [-1, 1]) ellipse(ctx, e * s * 0.122, -s * 0.69, s * 0.158, s * 0.162, shade(c, -0.22));
  for (const e of [-1, 1]) ellipse(ctx, e * s * 0.122, -s * 0.69, s * 0.146, s * 0.15, disc);
  for (const e of [-1, 1]) for (let i = 0; i < 9; i++) {
    const a = (i / 9) * TAU + 0.2;
    line(ctx, e * s * 0.122 + Math.cos(a) * s * 0.112, -s * 0.69 + Math.sin(a) * s * 0.115, e * s * 0.122 + Math.cos(a) * s * 0.134, -s * 0.69 + Math.sin(a) * s * 0.138, alpha(shade(c, 0.05), 0.5), s * 0.007);
  }
  for (const e of [-1, 1]) {
    if (!closed) circle(ctx, e * s * 0.118, -s * 0.69, s * 0.094, b.eyeRing ?? '#ffc94a', shade(b.eyeRing ?? '#ffc94a', -0.4), ow * 0.8);
    animalEye(ctx, e * s * 0.118, -s * 0.69, s * (closed ? 0.075 : 0.052), mood, t, num(o.seed, 0));
    if (closed) ellipse(ctx, e * s * 0.175, -s * 0.615, s * 0.035, s * 0.02, 'rgba(244,110,100,0.35)');
  }
  const brow = new Path2D();
  brow.moveTo(0, -s * 0.72);
  brow.quadraticCurveTo(s * 0.05, -s * 0.84, s * 0.262, -s * (mood === 'angry' ? 0.8 : 0.885));
  brow.quadraticCurveTo(s * 0.15, -s * 0.94, 0, -s * 0.895);
  brow.quadraticCurveTo(-s * 0.15, -s * 0.94, -s * 0.262, -s * (mood === 'angry' ? 0.8 : 0.885));
  brow.quadraticCurveTo(-s * 0.05, -s * 0.84, 0, -s * 0.72);
  ctx.fillStyle = shade(c, -0.1);
  ctx.fill(brow);
  const open = o.talk ? Math.abs(Math.sin(t * 11)) * s * 0.03 : mood === 'surprised' || mood === 'scared' ? s * 0.025 : 0;
  if (open) ellipse(ctx, 0, -s * 0.565 + open * 0.4, s * 0.022, open, '#7a2f2a');
  const bk = new Path2D();
  bk.moveTo(-s * 0.04, -s * 0.645);
  bk.quadraticCurveTo(0, -s * 0.7, s * 0.04, -s * 0.645);
  bk.quadraticCurveTo(s * 0.034, -s * 0.585, 0, -s * 0.555);
  bk.quadraticCurveTo(-s * 0.034, -s * 0.585, -s * 0.04, -s * 0.645);
  bk.closePath();
  inkPath(ctx, bk, b.beak, -s * 0.68, -s * 0.55, ow * 0.8);
  if (!fly) for (const e of [-1, 1]) {
    ctx.save();
    ctx.scale(e, 1);
    ctx.translate(-s * 0.285, -s * 0.52);
    ctx.rotate(-1.32 + (raise ? 1.7 + Math.sin(t * 9) * 0.25 : happy ? 0.2 + Math.sin(t * 9) * 0.08 : 0));
    ctx.scale(1, -1);
    plumes(ctx, s * 0.4, s * 0.17, wingC, ow);
    ctx.restore();
  }
  ctx.restore();
  facing2.paws = [[s * 0.34, -s * (raise ? 0.75 : 0.2)], [-s * 0.34, -s * (raise ? 0.75 : 0.2)]];
}
function penguinArt(ctx: C, b: Avian, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const walk = pose === 'walk' || pose === 'run';
  const swim = pose === 'swim' || pose === 'fly';
  const mood = pose === 'sleep' ? 'sleep' : String(o.mood ?? 'neutral');
  const happy = mood === 'happy' || mood === 'laugh' || mood === 'excited';
  const raise = pose === 'cheer' || pose === 'wave' || pose === 'jump';
  const ow = Math.max(1, s * 0.008);
  const c = b.c;
  const hop = pose === 'jump' ? Math.abs(Math.sin(t * 5)) * s * 0.18 : 0;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(0, -hop);
  if (swim) {
    ctx.translate(-s * 0.4, -s * 0.35 + Math.sin(t * 3) * s * 0.03);
    ctx.rotate(1.35);
  } else if (walk) ctx.rotate(Math.sin(t * 7) * 0.09);
  for (const e of [-1, 1]) {
    ctx.save();
    ctx.translate(e * s * 0.125, -s * 0.012 - (walk ? Math.max(0, Math.sin(t * 7) * e) * s * 0.035 : 0));
    ctx.scale(e, 1);
    birdFoot(ctx, 0, 0, s * 0.15, b.legC, ow, true);
    ctx.restore();
  }
  const flip = (e: number, dark: number) => {
    ctx.save();
    ctx.scale(e, 1);
    ctx.translate(s * 0.225, -s * 0.61);
    ctx.rotate(-(raise ? 2.0 + Math.sin(t * 9 + e) * 0.25 : swim ? 0.5 + Math.sin(t * 7) * 0.3 : walk ? 0.55 : happy ? 0.45 + Math.sin(t * 10) * 0.16 : 0.2));
    const p = new Path2D();
    p.moveTo(-s * 0.05, -s * 0.03);
    p.bezierCurveTo(s * 0.06, -s * 0.05, s * 0.1, s * 0.1, s * 0.062, s * 0.3);
    p.quadraticCurveTo(s * 0.03, s * 0.355, 0, s * 0.3);
    p.bezierCurveTo(-s * 0.03, s * 0.2, -s * 0.06, s * 0.1, -s * 0.05, -s * 0.03);
    p.closePath();
    inkPath(ctx, p, shade(c, dark), -s * 0.05, s * 0.34, ow);
    ctx.restore();
  };
  flip(-1, -0.1);
  const body = new Path2D();
  body.moveTo(0, -s);
  body.bezierCurveTo(s * 0.16, -s, s * 0.225, -s * 0.88, s * 0.215, -s * 0.74);
  body.bezierCurveTo(s * 0.21, -s * 0.66, s * 0.27, -s * 0.6, s * 0.3, -s * 0.42);
  body.bezierCurveTo(s * 0.335, -s * 0.2, s * 0.24, -s * 0.025, 0, -s * 0.025);
  body.bezierCurveTo(-s * 0.24, -s * 0.025, -s * 0.335, -s * 0.2, -s * 0.3, -s * 0.42);
  body.bezierCurveTo(-s * 0.27, -s * 0.6, -s * 0.21, -s * 0.66, -s * 0.215, -s * 0.74);
  body.bezierCurveTo(-s * 0.225, -s * 0.88, -s * 0.16, -s, 0, -s);
  body.closePath();
  inkPath(ctx, body, c, -s, 0, ow);
  markFace(ctx, [0, -s * 0.8], s * 0.2, [0, -s * 0.73], [-s * 0.3, -s * 0.6, s * 0.3, 0]);
  clipFill(ctx, body, () => {
    const g = ctx.createLinearGradient(0, -s * 0.9, 0, 0);
    g.addColorStop(0, '#ffffff');
    g.addColorStop(0.7, b.belly ?? '#ffffff');
    g.addColorStop(1, shade(b.belly ?? '#ffffff', -0.16));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(s * 0.02, -s * 0.32, s * 0.225, s * 0.32, 0, 0, TAU);
    ctx.fill();
    ctx.beginPath();
    ctx.ellipse(-s * 0.075, -s * 0.8, s * 0.095, s * 0.115, 0.15, 0, TAU);
    ctx.ellipse(s * 0.085, -s * 0.8, s * 0.1, s * 0.115, -0.15, 0, TAU);
    ctx.ellipse(s * 0.01, -s * 0.72, s * 0.14, s * 0.09, 0, 0, TAU);
    ctx.fill();
    for (const e of [-1, 1]) {
      const y = ctx.createRadialGradient(e * s * 0.17, -s * 0.66, 0, e * s * 0.17, -s * 0.66, s * 0.09);
      y.addColorStop(0, 'rgba(255,190,70,0.85)');
      y.addColorStop(1, 'rgba(255,190,70,0)');
      ctx.fillStyle = y;
      ctx.fillRect(e * s * 0.17 - s * 0.1, -s * 0.76, s * 0.2, s * 0.2);
    }
    ellipse(ctx, -s * 0.08, -s * 0.95, s * 0.07, s * 0.022, 'rgba(255,255,255,0.28)', -0.35);
    ellipse(ctx, 0, 0, s * 0.3, s * 0.07, 'rgba(30,14,50,0.18)');
  });
  for (const e of [-1, 1]) {
    animalEye(ctx, s * 0.01 + e * s * 0.085, -s * 0.805, s * 0.036, mood, t, num(o.seed, 0));
    if (mood !== 'angry') ellipse(ctx, s * 0.01 + e * s * 0.125, -s * 0.738, s * 0.03, s * 0.017, 'rgba(244,110,100,0.38)');
    if (mood === 'angry') line(ctx, s * 0.01 + e * s * 0.045, -s * 0.85, s * 0.01 + e * s * 0.125, -s * 0.885, shade(c, -0.2), s * 0.014);
    if (mood === 'sad' || mood === 'worried') line(ctx, s * 0.01 + e * s * 0.055, -s * 0.885, s * 0.01 + e * s * 0.125, -s * 0.86, shade(c, -0.2), s * 0.012);
  }
  const open = o.talk ? Math.abs(Math.sin(t * 11)) * s * 0.035 : mood === 'surprised' || mood === 'scared' ? s * 0.028 : 0;
  const lower = pEll(s * 0.012, -s * 0.722 + open, s * 0.036, s * 0.02);
  inkPath(ctx, lower, shade(b.beak, -0.16), -s * 0.74, -s * 0.68, ow * 0.8);
  const bk = new Path2D();
  bk.moveTo(-s * 0.045, -s * 0.745);
  bk.quadraticCurveTo(s * 0.01, -s * 0.8, s * 0.07, -s * 0.745);
  bk.quadraticCurveTo(s * 0.03, -s * 0.71, s * 0.012, -s * 0.7);
  bk.quadraticCurveTo(-s * 0.01, -s * 0.71, -s * 0.045, -s * 0.745);
  bk.closePath();
  inkPath(ctx, bk, b.beak, -s * 0.78, -s * 0.7, ow * 0.8);
  flip(1, 0.04);
  ctx.restore();
  facing2.paws = [[s * 0.36, -s * (raise ? 0.85 : 0.35)], [-s * 0.36, -s * (raise ? 0.85 : 0.35)]];
}

function seaCreature(ctx: C, kind: string, s: number, t: number, o: Opts) {
  const ow = Math.max(1, s * 0.012);
  const mood = String(o.mood ?? 'neutral');
  const sw = Math.sin(t * 5 + num(o.seed, 0)) * 0.12;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (kind === 'shark' || kind === 'dolphin' || kind === 'whale' || kind === 'orca') {
    const c = (o.color as string) ?? (kind === 'shark' ? '#7f93ab' : kind === 'dolphin' ? '#6fa8d6' : kind === 'orca' ? '#262a3a' : '#4478c0');
    const h = s * (kind === 'whale' ? 0.44 : kind === 'orca' ? 0.3 : 0.26);
    ctx.translate(0, o.pose === 'swim' || o.pose === 'jump' ? 0 : -h * 0.5);
    if (o.pose === 'jump') ctx.rotate(-0.45);
    swimmer(ctx, kind, s, t, c, mood, !!o.talk, ow, o.spout !== false);
  } else if (kind === 'octopus') {
    const c = (o.color as string) ?? '#b05cc4';
    const parts: Part[] = [];
    for (let k = 0; k < 8; k++) {
      const bx = -s * 0.28 + (k / 7) * s * 0.56;
      const w = Math.sin(t * 3 + k) * s * 0.08;
      parts.push({ p: pCurve(bx, -s * 0.35, bx + w + (bx * 0.5), -s * 0.15, bx * 1.4 - w, 0), w: s * 0.07, c });
    }
    parts.push({ p: pEll(0, -s * 0.6, s * 0.3, s * 0.34), fill: c });
    sil(ctx, parts, ow, [-s * 0.95, 0]);
    ellipse(ctx, -s * 0.12, -s * 0.8, s * 0.09, s * 0.05, 'rgba(255,255,255,0.3)', -0.5);
    animalEye(ctx, -s * 0.1, -s * 0.55, s * 0.065, mood, t, 2);
    animalEye(ctx, s * 0.1, -s * 0.55, s * 0.065, mood, t, 2);
    for (const e of [-1, 1]) ellipse(ctx, e * s * 0.19, -s * 0.46, s * 0.04, s * 0.024, 'rgba(255,120,140,0.5)');
    ctx.beginPath();
    ctx.arc(0, -s * 0.49, s * 0.045, Math.PI * 0.15, Math.PI * 0.85, mood === 'sad');
    ctx.strokeStyle = shade(c, -0.6);
    ctx.lineWidth = ow * 1.3;
    ctx.stroke();
  } else if (kind === 'turtle') {
    const c = (o.color as string) ?? '#4caf50';
    const pad = Math.sin(t * 4) * 0.4;
    const fl = (x: number, a: number) => ({ p: pEll(x, -s * 0.1, s * 0.12, s * 0.05, a), fill: '#8bc34a' });
    sil(ctx, [fl(-s * 0.25, 0.4 + pad), fl(s * 0.25, -0.4 - pad), { p: pEll(s * 0.42, -s * 0.22, s * 0.1, s * 0.09), fill: '#8bc34a' }, { p: pEll(0, -s * 0.22, s * 0.38, s * 0.22), fill: c }], ow);
    clipFill(ctx, pEll(0, -s * 0.22, s * 0.38, s * 0.22), () => {
      for (let k = -1; k <= 1; k++) polygon(ctx, Array.from({ length: 6 }, (_, i) => [k * s * 0.2 + Math.cos((i / 6) * TAU) * s * 0.09, -s * 0.3 + Math.sin((i / 6) * TAU) * s * 0.08]), shade(c, -0.2));
      rect(ctx, -s * 0.4, -s * 0.12, s * 0.8, s * 0.12, shade(c, 0.25));
    });
    animalEye(ctx, s * 0.45, -s * 0.24, s * 0.025, mood, t, 3);
  } else if (kind === 'crab') {
    const c = (o.color as string) ?? '#e53935';
    const snap = Math.abs(Math.sin(t * 5)) * 0.4;
    const parts: Part[] = [];
    for (let k = 0; k < 3; k++) for (const sd of [-1, 1]) parts.push({ p: pLine([[sd * s * 0.2, -s * 0.15], [sd * s * (0.38 + k * 0.05), -s * (0.2 - k * 0.05)], [sd * s * (0.42 + k * 0.06), 0]]), w: s * 0.04, c });
    for (const sd of [-1, 1]) {
      parts.push({ p: pLine([[sd * s * 0.2, -s * 0.25], [sd * s * 0.38, -s * 0.5]]), w: s * 0.06, c });
      parts.push({ p: pEll(sd * s * 0.42, -s * 0.6, s * 0.12, s * 0.09, sd * (0.4 + snap)), fill: c });
    }
    parts.push({ p: pEll(0, -s * 0.22, s * 0.3, s * 0.18), fill: c });
    sil(ctx, parts, ow, [-s * 0.7, 0]);
    ctx.beginPath();
    ctx.arc(0, -s * 0.24, s * 0.07, Math.PI * 0.15, Math.PI * 0.85, mood === 'sad');
    ctx.strokeStyle = shade(c, -0.6);
    ctx.lineWidth = ow * 1.4;
    ctx.lineCap = 'round';
    ctx.stroke();
    for (const sd of [-1, 1]) {
      line(ctx, sd * s * 0.08, -s * 0.36, sd * s * 0.1, -s * 0.48, INK, ow * 1.5);
      animalEye(ctx, sd * s * 0.1, -s * 0.5, s * 0.04, mood, t, 4);
    }
  } else if (kind === 'jellyfish') {
    const c = (o.color as string) ?? 'rgba(255,140,200,0.75)';
    const pulseK = 1 + Math.sin(t * 3) * 0.08;
    for (let k = 0; k < 6; k++) {
      ctx.beginPath();
      const bx = -s * 0.2 + (k / 5) * s * 0.4;
      ctx.moveTo(bx, -s * 0.55);
      for (let i = 1; i <= 10; i++) ctx.lineTo(bx + Math.sin(t * 3 + i * 0.8 + k) * s * 0.04, -s * 0.55 + (i / 10) * s * 0.5);
      ctx.strokeStyle = c;
      ctx.lineWidth = s * 0.02;
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.ellipse(0, -s * 0.6, s * 0.3 * pulseK, s * 0.25 / pulseK, 0, Math.PI, TAU);
    ctx.closePath();
    ctx.fillStyle = c;
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = ow;
    ctx.stroke();
  }
  ctx.restore();
}

function smallFace(ctx: C, x: number, y: number, r: number, mood: string, t: number, talk: boolean, c: string, ow: number) {
  for (const [dx, k] of [[-0.12, 0.27], [0.46, 0.25]]) animalEye(ctx, x + dx * r, y - r * 0.08, r * k, mood, t, 3);
  if (mood !== 'angry') for (const dx of [-0.42, 0.72]) ellipse(ctx, x + dx * r, y + r * 0.34, r * 0.16, r * 0.1, 'rgba(255,100,90,0.45)');
  const open = talk ? Math.abs(Math.sin(t * 11)) : mood === 'surprised' || mood === 'scared' || mood === 'laugh' || mood === 'excited' ? 0.75 : 0;
  if (open) ellipse(ctx, x + r * 0.18, y + r * 0.46, r * 0.14, r * 0.05 + r * 0.17 * open, '#7a2436');
  else {
    ctx.strokeStyle = shade(c, -0.68);
    ctx.lineWidth = ow * 1.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x - r * 0.04, y + r * 0.38);
    ctx.quadraticCurveTo(x + r * 0.18, y + r * (mood === 'sad' ? 0.24 : 0.6), x + r * 0.4, y + r * 0.38);
    ctx.stroke();
  }
}
function heroBee(ctx: C, s: number, t: number, c: string, mood: string, o: Opts, ow: number) {
  const dark = '#3a2b34';
  const still = o.pose === 'sit' || o.pose === 'sleep';
  const f = still ? 0.9 : Math.sin(t * 46);
  ctx.save();
  ctx.translate(0, still ? 0 : Math.sin(t * 4.2) * s * 0.03);
  ctx.rotate(-0.08 + Math.sin(t * 2.1) * 0.04);
  const wing = (x: number, rot: number, k: number) => {
    ctx.save();
    ctx.translate(x * s, -0.2 * s);
    ctx.rotate(rot + f * 0.3);
    const p = new Path2D();
    p.moveTo(0, 0);
    p.bezierCurveTo(-0.24 * k * s, -0.12 * k * s, -0.28 * k * s, -0.46 * k * s, -0.06 * k * s, -0.5 * k * s);
    p.bezierCurveTo(0.16 * k * s, -0.5 * k * s, 0.14 * k * s, -0.16 * k * s, 0, 0);
    p.closePath();
    const g = ctx.createLinearGradient(0, -0.5 * k * s, 0, 0);
    g.addColorStop(0, 'rgba(236,248,255,0.92)');
    g.addColorStop(1, 'rgba(176,214,240,0.72)');
    ctx.fillStyle = g;
    ctx.fill(p);
    ctx.strokeStyle = 'rgba(92,120,160,0.75)';
    ctx.lineWidth = ow * 0.9;
    ctx.stroke(p);
    ctx.lineWidth = ow * 0.6;
    ctx.beginPath();
    ctx.moveTo(0, -0.03 * s);
    ctx.quadraticCurveTo(-0.1 * k * s, -0.24 * k * s, -0.07 * k * s, -0.42 * k * s);
    ctx.stroke();
    ctx.restore();
  };
  wing(0.03, 0.42, 0.86);
  inkPath(ctx, hullPath(s, [[-0.36, -0.03], [-0.5, 0.03], [-0.35, 0.07]]), dark, -0.05 * s, 0.07 * s, ow);
  const body = hullPath(s, [[0.2, -0.17], [0.05, -0.25, -0.2, -0.24, -0.32, -0.1], [-0.4, 0.02, -0.38, 0.12, -0.28, 0.18], [-0.12, 0.26, 0.1, 0.24, 0.2, 0.16]]);
  inkPath(ctx, body, c, -0.25 * s, 0.24 * s, ow);
  clipFill(ctx, body, () => {
    for (const x of [-0.25, -0.1, 0.05]) {
      ctx.strokeStyle = dark;
      ctx.lineWidth = 0.072 * s;
      ctx.beginPath();
      ctx.moveTo((x + 0.02) * s, -0.3 * s);
      ctx.quadraticCurveTo((x - 0.05) * s, 0, (x + 0.02) * s, 0.3 * s);
      ctx.stroke();
    }
    ellipse(ctx, -0.08 * s, -0.17 * s, 0.17 * s, 0.03 * s, 'rgba(255,255,255,0.4)', -0.08);
    ellipse(ctx, -0.06 * s, 0.24 * s, 0.3 * s, 0.06 * s, 'rgba(60,20,60,0.2)');
  });
  for (let i = 0; i < 3; i++) {
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.022 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo((-0.14 + i * 0.11) * s, 0.2 * s);
    ctx.quadraticCurveTo((-0.17 + i * 0.11) * s, 0.27 * s, (-0.12 + i * 0.11 + Math.sin(t * 5 + i) * 0.008) * s, 0.3 * s);
    ctx.stroke();
  }
  if (o.pollen) for (const x of [-0.03, 0.09]) circle(ctx, x * s, 0.3 * s, 0.045 * s, '#ffb52e', '#b9741a', ow * 0.8);
  wing(-0.04, 0.02, 1);
  const hx = 0.26 * s;
  const hy = -0.04 * s;
  const r = 0.2 * s;
  for (const e of [-0.45, 0.35]) {
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.02 * s;
    ctx.beginPath();
    ctx.moveTo(hx + e * r, hy - r * 0.82);
    ctx.quadraticCurveTo(hx + e * r * 1.3, hy - r * 1.5, hx + (e + 0.35) * r + Math.sin(t * 6 + e) * s * 0.008, hy - r * 1.62);
    ctx.stroke();
    circle(ctx, hx + (e + 0.35) * r + Math.sin(t * 6 + e) * s * 0.008, hy - r * 1.64, 0.026 * s, dark);
  }
  inkPath(ctx, pEll(hx, hy, r, r * 0.97), c, hy - r, hy + r, ow);
  ellipse(ctx, hx - r * 0.2, hy - r * 0.62, r * 0.42, r * 0.14, 'rgba(255,255,255,0.4)', -0.2);
  smallFace(ctx, hx, hy, r, mood, t, !!o.talk, c, ow);
  ctx.restore();
  facing2 = { ...facing2, paws: [[0.12 * s, -0.2 * s], [0.02 * s, -0.2 * s]] };
  markFace(ctx, [hx, hy], r, [hx + r * 0.6, hy + r * 0.4], [-0.38 * s, -0.25 * s, 0.2 * s, 0.24 * s]);
}
function ladybug(ctx: C, s: number, t: number, c: string, mood: string, o: Opts, ow: number) {
  const walk = o.pose === 'walk' || o.pose === 'run';
  const dark = '#33283a';
  for (let i = 0; i < 3; i++) line(ctx, (-0.24 + i * 0.2) * s, -0.14 * s, (-0.27 + i * 0.2 + (walk ? Math.sin(t * 12 + i * 2) * 0.04 : 0)) * s, 0, dark, 0.045 * s);
  const hx = 0.36 * s;
  const hy = -0.32 * s;
  const r = 0.24 * s;
  for (const e of [-0.2, 0.45]) {
    ctx.strokeStyle = dark;
    ctx.lineWidth = 0.026 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(hx + e * r, hy - r * 0.8);
    ctx.quadraticCurveTo(hx + e * r, hy - r * 1.4, hx + (e + 0.4) * r, hy - r * 1.55);
    ctx.stroke();
    circle(ctx, hx + (e + 0.4) * r, hy - r * 1.56, 0.03 * s, dark);
  }
  inkPath(ctx, pEll(hx, hy, r, r * 0.96), '#ffdcb0', hy - r, hy + r, ow);
  const cap = hullPath(s, [[0.12, -0.36], [0.13, -0.56, 0.3, -0.6, 0.4, -0.56], [0.3, -0.5, 0.24, -0.42, 0.22, -0.26], [0.16, -0.26, 0.12, -0.3, 0.12, -0.36]]);
  ctx.fillStyle = dark;
  ctx.fill(cap);
  smallFace(ctx, hx + r * 0.16, hy + r * 0.06, r * 0.82, mood, t, !!o.talk, '#d98a5a', ow);
  const shell = hullPath(s, [[-0.44, -0.1], [-0.48, -0.5, -0.2, -0.72, 0.0, -0.68], [0.2, -0.64, 0.28, -0.4, 0.26, -0.1], [0.05, -0.05, -0.25, -0.05, -0.44, -0.1]]);
  inkPath(ctx, shell, c, -0.7 * s, -0.06 * s, ow);
  clipFill(ctx, shell, () => {
    line(ctx, 0.04 * s, -0.72 * s, -0.1 * s, 0, dark, 0.02 * s);
    for (const [x, y, q] of [[-0.28, -0.28, 0.07], [-0.2, -0.52, 0.06], [0.14, -0.28, 0.065], [0.13, -0.52, 0.045], [-0.05, -0.16, 0.05], [-0.42, -0.16, 0.05]]) ellipse(ctx, x * s, y * s, q * s, q * 0.9 * s, dark);
    ellipse(ctx, -0.14 * s, -0.62 * s, 0.13 * s, 0.035 * s, 'rgba(255,255,255,0.5)', -0.3);
  });
  markFace(ctx, [hx, hy], r, [hx + r * 0.5, hy + r * 0.4], [-0.45 * s, -0.68 * s, 0.26 * s, 0]);
}
function snailArt(ctx: C, s: number, t: number, c: string, mood: string, o: Opts, ow: number) {
  const slide = Math.sin(t * 3) * 0.02;
  const skin = isColor(o.belly) ? String(o.belly) : '#f0d2a0';
  const foot = hullPath(s, [[-0.62 - slide, -0.02], [-0.4, -0.14, -0.1, -0.2, 0.18, -0.2], [0.3, -0.24, 0.32, -0.4, 0.32, -0.52], [0.34, -0.68, 0.56, -0.7, 0.62, -0.54], [0.66, -0.38, 0.6, -0.16, 0.5, -0.04], [0.44 + slide, 0, 0.3, 0, 0.2, 0], [-0.5, 0], [-0.6, 0, -0.62 - slide, -0.02]]);
  for (const x of [0.42, 0.56]) {
    line(ctx, x * s, -0.62 * s, (x + 0.03 + Math.sin(t * 2 + x * 9) * 0.015) * s, -0.86 * s, shade(skin, -0.45), 0.05 * s);
    line(ctx, x * s, -0.62 * s, (x + 0.03 + Math.sin(t * 2 + x * 9) * 0.015) * s, -0.86 * s, skin, 0.034 * s);
    animalEye(ctx, (x + 0.03 + Math.sin(t * 2 + x * 9) * 0.015) * s, -0.88 * s, 0.05 * s, mood, t, 2);
  }
  inkPath(ctx, foot, skin, -0.68 * s, 0, ow);
  ellipse(ctx, 0.56 * s, -0.42 * s, 0.045 * s, 0.026 * s, 'rgba(255,100,90,0.45)');
  ctx.strokeStyle = shade(skin, -0.6);
  ctx.lineWidth = ow * 1.6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.arc(0.53 * s, -0.5 * s, 0.05 * s, 0.3, Math.PI - 0.6);
  ctx.stroke();
  const cx = -0.12 * s;
  const cy = -0.44 * s;
  const R = 0.34 * s;
  inkPath(ctx, pEll(cx, cy, R, R * 0.98), c, cy - R, cy + R, ow);
  clipFill(ctx, pEll(cx, cy, R, R * 0.98), () => {
    ctx.strokeStyle = shade(c, -0.38);
    ctx.lineWidth = 0.05 * s;
    ctx.beginPath();
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * TAU * 2.4;
      const q = R * (1 - i / 98);
      ctx.lineTo(cx + Math.cos(a + 0.8) * q, cy + Math.sin(a + 0.8) * q);
    }
    ctx.stroke();
    ellipse(ctx, cx - R * 0.35, cy - R * 0.62, R * 0.34, R * 0.12, 'rgba(255,255,255,0.4)', -0.5);
  });
  markFace(ctx, [0.52 * s, -0.66 * s], 0.18 * s, [0.6 * s, -0.46 * s], [-0.46 * s, -0.78 * s, 0.22 * s, 0]);
}
function critter(ctx: C, kind: string, s: number, t: number, o: Opts) {
  const ow = Math.max(1, s * 0.013);
  const mood = String(o.mood ?? 'neutral');
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (kind === 'snake') {
    const c = (o.color as string) ?? '#4caf50';
    const p = new Path2D();
    for (let i = 0; i <= 30; i++) {
      const k = i / 30;
      const x = -s * 0.6 + k * s * 1.0;
      const y = -s * 0.08 - Math.sin(k * 9 - t * 4) * s * 0.08 * (1 - k * 0.6);
      if (i) p.lineTo(x, y);
      else p.moveTo(x, y);
    }
    const hy = -s * 0.08 - Math.sin(9 - t * 4) * s * 0.03 - s * 0.06;
    sil(ctx, [{ p, w: s * 0.09, c }, { p: pEll(s * 0.45, hy, s * 0.11, s * 0.075), fill: c }], ow);
    if (Math.sin(t * 7) > 0.3) line(ctx, s * 0.55, hy + s * 0.02, s * 0.65, hy + s * 0.03, '#e53935', ow * 1.5);
    animalEye(ctx, s * 0.48, hy - s * 0.02, s * 0.022, mood, t, 5);
  } else if (kind === 'frog') {
    const c = (o.color as string) ?? '#5cb85c';
    const hop = o.pose === 'jump' ? Math.max(0, Math.sin(t * 5)) * s * 0.5 : 0;
    ctx.translate(0, -hop);
    sil(ctx, [{ p: pEll(-s * 0.22, -s * 0.12, s * 0.2, s * 0.12), fill: shade(c, -0.1) }, { p: pEll(0, -s * 0.25, s * 0.35, s * 0.25), fill: c }, { p: pEll(-s * 0.15, -s * 0.48, s * 0.11, s * 0.11), fill: c }, { p: pEll(s * 0.15, -s * 0.48, s * 0.11, s * 0.11), fill: c }], ow);
    ellipse(ctx, 0, -s * 0.18, s * 0.22, s * 0.12, '#d4f2b0');
    animalEye(ctx, -s * 0.15, -s * 0.49, s * 0.06, mood, t, 6);
    animalEye(ctx, s * 0.15, -s * 0.49, s * 0.06, mood, t, 6);
    ctx.beginPath();
    ctx.arc(0, -s * 0.36, s * 0.16, Math.PI * 0.15, Math.PI * 0.85);
    ctx.strokeStyle = INK;
    ctx.lineWidth = ow * 1.3;
    ctx.stroke();
  } else if (kind === 'bee') {
    ctx.translate(0, o.pose === 'sit' || o.pose === 'sleep' ? -s * 0.3 : -s * 0.5);
    heroBee(ctx, s, t, (o.color as string) ?? '#ffcf3f', mood, o, ow);
    facing2.head = [facing2.head[0], facing2.head[1] - s * 0.5];
    facing2.mouth = [facing2.mouth[0], facing2.mouth[1] - s * 0.5];
  } else if (kind === 'ladybug') ladybug(ctx, s, t, (o.color as string) ?? '#e2453c', mood, o, ow);
  else if (kind === 'snail') snailArt(ctx, s, t, (o.color as string) ?? '#d9824a', mood, o, ow);
  else if (kind === 'butterfly') {
    const c = (o.color as string) ?? '#ff7a3d';
    ctx.translate(0, -s * 0.5 + Math.sin(t * 3) * s * 0.05);
    prettyButterfly(ctx, s, t, c, ow);
  } else if (kind === 'trex') {
    const c = (o.color as string) ?? '#5aa469';
    const walkK = num(o.speed, 0) > 0 || o.pose === 'walk' || o.pose === 'run' ? 1 : 0;
    const ph = t * (o.pose === 'run' ? 10 : 6);
    const legs: Part[] = [];
    for (const sd of [0, Math.PI]) {
      const a = Math.sin(ph + sd) * 0.4 * walkK;
      legs.push({ p: pLine([[-s * 0.05, -s * 0.42], [-s * 0.05 + Math.sin(a) * s * 0.22, -s * 0.2], [-s * 0.05 + Math.sin(a) * s * 0.3, -s * 0.02]]), w: s * 0.11, c: sd ? shade(c, -0.2) : c });
    }
    sil(ctx, [legs[1]], ow);
    const roar = mood === 'angry' || o.talk ? Math.abs(Math.sin(t * 8)) * 0.5 + 0.3 : 0.05;
    const headP = pEll(s * 0.44, -s * 0.9, s * 0.26, s * 0.15, 0.1);
    const jaw = pEll(s * 0.44, -s * 0.78 + roar * s * 0.08, s * 0.22, s * 0.075, 0.1 + roar * 0.4);
    sil(ctx, [legs[0], { p: pCurve(-s * 0.15, -s * 0.55, -s * 0.5, -s * 0.5, -s * 0.75, -s * 0.35 + Math.sin(t * 3) * s * 0.03), w: s * 0.14, c }, { p: pEll(0, -s * 0.58, s * 0.26, s * 0.2, -0.5), fill: c }, { p: pLine([[s * 0.15, -s * 0.68], [s * 0.35, -s * 0.85]]), w: s * 0.16, c }, { p: jaw, fill: c }, { p: headP, fill: c }], ow);
    if (roar > 0.2) for (let k = 0; k < 4; k++) polygon(ctx, [[s * (0.36 + k * 0.06), -s * 0.83], [s * (0.39 + k * 0.06), -s * 0.78], [s * (0.42 + k * 0.06), -s * 0.83]], '#ffffff');
    line(ctx, s * 0.18, -s * 0.6, s * 0.27, -s * 0.55, c, s * 0.04);
    animalEye(ctx, s * 0.45, -s * 0.95, s * 0.03, mood, t, 8);
  }
  ctx.restore();
}

const SEA = ['shark', 'dolphin', 'whale', 'orca', 'octopus', 'turtle', 'crab', 'jellyfish'];
const CRITTERS = ['snake', 'frog', 'butterfly', 'bee', 'ladybug', 'snail', 'trex'];

const MAGIC = ['dragon', 'monster', 'ghost', 'alien'];
function taper(pts: number[][], w0: number, w1: number): Path2D {
  const at2 = (k: number): P => {
    const [a, b, c, d] = pts;
    const u = 1 - k;
    return [u * u * u * a[0] + 3 * u * u * k * b[0] + 3 * u * k * k * c[0] + k * k * k * d[0], u * u * u * a[1] + 3 * u * u * k * b[1] + 3 * u * k * k * c[1] + k * k * k * d[1]];
  };
  const left: P[] = [];
  const right: P[] = [];
  for (let i = 0; i <= 22; i++) {
    const k = i / 22;
    const p = at2(k);
    const q = at2(Math.min(1, k + 0.01));
    const r = at2(Math.max(0, k - 0.01));
    const len = Math.hypot(q[0] - r[0], q[1] - r[1]) || 1;
    const w = lerp(w0, w1, k) / 2;
    const nx = -(q[1] - r[1]) / len;
    const ny = (q[0] - r[0]) / len;
    left.push([p[0] + nx * w, p[1] + ny * w]);
    right.unshift([p[0] - nx * w, p[1] - ny * w]);
  }
  return pLine([...left, ...right], true);
}
function dragonArt(ctx: C, c: string, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const fly = pose === 'fly';
  const walk = pose === 'walk' || pose === 'run';
  const wave = pose === 'wave' || pose === 'cheer';
  const mood = pose === 'sleep' ? 'sleep' : String(o.mood ?? 'neutral');
  const happy = mood === 'happy' || mood === 'laugh' || mood === 'excited';
  const fire = o.fire === true || pose === 'fire' ? 1 : clamp(num(o.fire, 0), 0, 1);
  const ow = Math.max(1, s * 0.008);
  const belly = isColor(o.belly) ? String(o.belly) : mix(shade(c, 0.6), '#ffe9a8', 0.55);
  const spike = isColor(o.second) ? String(o.second) : mix(shade(c, -0.2), '#ff8a3a', 0.62);
  const hop = pose === 'jump' ? Math.abs(Math.sin(t * 5)) * s * 0.16 : fly ? Math.sin(t * 5) * s * 0.03 : walk ? Math.abs(Math.sin(t * 8)) * s * 0.02 : 0;
  const breathe = Math.sin(t * 2.1) * s * 0.004;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(0, -hop);
  const V = (pts: number[][]) => hullPath(s, pts);
  const ink = (p: Path2D, col: string, y0: number, y1: number, w = ow) => inkPath(ctx, p, col, y0 * s, y1 * s, w);
  const wing = (x: number, y: number, k: number, col: string, dark: number) => {
    ctx.save();
    ctx.translate(x * s, y * s);
    ctx.rotate(fly ? Math.sin(t * 9) * 0.55 - 0.1 : -0.08 + Math.sin(t * 1.8) * 0.05 - (happy ? 0.12 : 0));
    ctx.scale(k, k);
    const w = V([[0.02, 0.05], [-0.02, -0.12, -0.1, -0.26, -0.2, -0.34], [-0.34, -0.36, -0.46, -0.32, -0.56, -0.24], [-0.49, -0.22, -0.45, -0.17, -0.44, -0.08], [-0.37, -0.12, -0.31, -0.09, -0.28, 0.0], [-0.22, -0.05, -0.15, -0.02, -0.12, 0.08], [-0.07, 0.04, -0.02, 0.05, 0.02, 0.05]]);
    const g = ctx.createLinearGradient(-0.2 * s, -0.36 * s, -0.1 * s, 0.1 * s);
    g.addColorStop(0, shade(spike, 0.12 + dark));
    g.addColorStop(1, shade(spike, -0.2 + dark));
    ctx.fillStyle = g;
    ctx.fill(w);
    ctx.strokeStyle = shade(spike, -0.45);
    ctx.lineWidth = ow / k;
    ctx.lineJoin = 'round';
    ctx.stroke(w);
    ctx.lineCap = 'round';
    for (const [tx, ty] of [[-0.56, -0.24], [-0.44, -0.08], [-0.28, 0.0]]) {
      ctx.strokeStyle = shade(col, -0.12 + dark);
      ctx.lineWidth = s * 0.017;
      ctx.beginPath();
      ctx.moveTo(-0.2 * s, -0.34 * s);
      ctx.quadraticCurveTo((tx * 0.6 - 0.1) * s, (ty * 0.7 - 0.13) * s, tx * s, ty * s);
      ctx.stroke();
    }
    ink(taper([[0.02 * s, 0.05 * s], [-0.03 * s, -0.12 * s], [-0.12 * s, -0.26 * s], [-0.2 * s, -0.345 * s]], s * 0.055, s * 0.028), shade(col, dark), -0.36, 0.06, ow / k);
    ctx.restore();
  };
  const leg = (x: number, near: boolean) => {
    const sw = walk ? Math.sin(t * 8 + (near ? 0 : Math.PI)) * 0.06 : 0;
    const col = near ? c : shade(c, -0.16);
    if (near) ink(pEll((x - 0.02) * s, -0.15 * s, 0.125 * s, 0.13 * s, -0.2), col, -0.28, -0.02);
    ink(V([[x - 0.06 + sw * 0.4, -0.16], [x - 0.07 + sw, -0.02], [x - 0.07 + sw, 0.005, x - 0.03 + sw, 0.005], [x + 0.11 + sw, 0.005], [x + 0.16 + sw, 0, x + 0.13 + sw, -0.05], [x + 0.08 + sw, -0.07], [x + 0.07 + sw * 0.4, -0.15]]), col, -0.18, 0.01);
    for (let i = 0; i < 3; i++) ink(V([[x + 0.05 + sw + i * 0.036, 0.004], [x + 0.066 + sw + i * 0.036, -0.03, x + 0.085 + sw + i * 0.036, 0.004]]), '#fff3d8', -0.03, 0, ow * 0.7);
  };
  const arm = (x: number, y: number, near: boolean) => {
    const a = wave ? -1.1 + Math.sin(t * 9 + (near ? 0 : 1)) * 0.25 : 0.35 + Math.sin(t * 2 + (near ? 0 : 1)) * 0.06;
    const ex = x + Math.cos(a) * 0.15;
    const ey = y + Math.sin(a) * 0.15;
    const col = near ? shade(c, 0.04) : shade(c, -0.16);
    ink(taper([[x * s, y * s], [(x + 0.06) * s, (y + 0.03) * s], [(ex - 0.03) * s, ey * s], [ex * s, ey * s]], s * 0.085, s * 0.06), col, y - 0.05, y + 0.12);
    ink(pEll(ex * s, ey * s, 0.038 * s, 0.034 * s), col, ey - 0.04, ey + 0.04);
    for (let i = -1; i <= 1; i++) ink(pEll((ex + Math.cos(a + i * 0.6) * 0.045) * s, (ey + Math.sin(a + i * 0.6) * 0.045) * s, 0.015 * s, 0.011 * s, a + i * 0.6), '#fff3d8', ey - 0.05, ey + 0.05, ow * 0.6);
    return [ex, ey] as P;
  };
  const tw = Math.sin(t * (happy ? 5 : 2)) * 0.035;
  const tail = taper([[-0.1 * s, -0.12 * s], [-0.42 * s, 0.02 * s], [-0.62 * s, (-0.02 + tw) * s], [-0.66 * s, (-0.3 + tw) * s]], s * 0.2, s * 0.035);
  wing(-0.05, -0.52, 0.86, c, -0.2);
  const far = arm(0.12, -0.47, false);
  leg(0.08, false);
  ink(V([[-0.665, -0.28 + tw], [-0.76, -0.33 + tw, -0.74, -0.43 + tw], [-0.7, -0.42 + tw, -0.67, -0.48 + tw], [-0.63, -0.42 + tw, -0.58, -0.41 + tw], [-0.57, -0.32 + tw, -0.65, -0.28 + tw]]), spike, -0.5, -0.25);
  ink(tail, c, -0.32, 0.05);
  for (let i = 0; i < 5; i++) {
    const k = 0.18 + i * 0.17;
    const u = 1 - k;
    const px = u * u * u * -0.1 + 3 * u * u * k * -0.42 + 3 * u * k * k * -0.62 + k * k * k * -0.66;
    const py = u * u * u * -0.12 + 3 * u * u * k * 0.02 + 3 * u * k * k * (-0.02 + tw) + k * k * k * (-0.3 + tw);
    const w = lerp(0.1, 0.02, k);
    if (i < 3) ink(V([[px - 0.045, py - w + 0.015], [px - 0.01, py - w - 0.055], [px + 0.035, py - w + 0.012]]), spike, py - w - 0.06, py - w + 0.02);
  }
  for (const [x, y, r] of [[-0.262, -0.33, 0.055], [-0.215, -0.46, 0.055], [-0.165, -0.58, 0.05], [-0.15, -0.7, 0.045]]) ink(V([[x + 0.03, y + r], [x - r * 1.15, y - r * 0.15], [x + 0.04, y - r * 0.9]]), spike, y - r, y + r);
  const body = V([[0.07, -0.72], [0.12, -0.62, 0.23, -0.48, 0.23, -0.28], [0.23, -0.09, 0.11, -0.03, -0.03, -0.03], [-0.19, -0.03, -0.29, -0.11, -0.28, -0.28], [-0.27, -0.46, -0.15, -0.56, -0.14, -0.74]]);
  ink(body, c, -0.76, -0.02);
  clipFill(ctx, body, () => {
    const g = ctx.createLinearGradient(0, -0.7 * s, 0, -0.02 * s);
    g.addColorStop(0, shade(belly, 0.2));
    g.addColorStop(1, shade(belly, -0.16));
    ctx.fillStyle = g;
    ctx.fill(V([[0.04, -0.72], [-0.02, -0.5, -0.04, -0.3, 0.0, -0.02], [0.3, -0.02], [0.3, -0.6]]));
    for (let i = 0; i < 7; i++) {
      ctx.strokeStyle = alpha(shade(belly, -0.4), 0.5);
      ctx.lineWidth = ow;
      ctx.beginPath();
      ctx.moveTo((-0.02 - Math.sin((i / 6) * Math.PI) * 0.02) * s, (-0.1 - i * 0.085) * s);
      ctx.quadraticCurveTo(0.12 * s, (-0.07 - i * 0.085) * s, 0.26 * s, (-0.12 - i * 0.085) * s);
      ctx.stroke();
    }
    for (const [x, y, r] of [[-0.2, -0.3, 0.03], [-0.13, -0.42, 0.024], [-0.18, -0.17, 0.022], [-0.08, -0.26, 0.018]]) ellipse(ctx, x * s, y * s, r * s, r * 0.8 * s, alpha(shade(c, -0.24), 0.5));
  });
  leg(-0.09, true);
  wing(-0.13, -0.5, 1, c, 0);
  const near = arm(0.13, -0.45, true);
  ctx.save();
  ctx.translate(0, breathe);
  ctx.translate(-0.02 * s, -0.72 * s);
  ctx.rotate(Math.sin(t * 1.3) * 0.03 + (mood === 'sad' ? 0.16 : 0) - fire * 0.06);
  ctx.translate(0.02 * s, 0.72 * s);
  const open = Math.max(fire * 0.9, o.talk ? Math.abs(Math.sin(t * 10)) * 0.6 : 0, mood === 'laugh' || mood === 'angry' || mood === 'surprised' || mood === 'scared' ? 0.45 : 0);
  for (const e of [1, 0]) {
    const dx = e * 0.065;
    ink(V([[-0.075 + dx, -0.905], [-0.1 + dx, -0.98, -0.16 + dx, -1.03, -0.2 + dx, -1.03], [-0.16 + dx, -0.98, -0.15 + dx, -0.93, -0.125 + dx, -0.87]]), e ? '#e9d8b0' : '#fff1cf', -1.03, -0.87);
  }
  if (open > 0) {
    const d = open * 0.075;
    const jaw = V([[0.02, -0.7], [0.12, -0.7, 0.2, -0.71 + d * 0.6, 0.27, -0.715 + d], [0.29, -0.68 + d, 0.24, -0.655 + d, 0.18, -0.66 + d * 0.8], [0.08, -0.655 + d * 0.4, 0.0, -0.66, -0.04, -0.69]]);
    ctx.fillStyle = '#7a2436';
    ctx.fill(V([[0.05, -0.74], [0.29, -0.75], [0.27, -0.7 + d], [0.05, -0.68]]));
    ellipse(ctx, 0.17 * s, (-0.7 + d * 0.8) * s, 0.07 * s, 0.018 * s, '#ff7a8a', 0.15);
    ink(jaw, shade(c, -0.06), -0.74, -0.6);
  }
  const head = V([[-0.155, -0.79], [-0.16, -0.93, -0.03, -0.965, 0.05, -0.945], [0.12, -0.925, 0.13, -0.875, 0.19, -0.865], [0.27, -0.86, 0.325, -0.83, 0.32, -0.775], [0.315, -0.72, 0.24, -0.715, 0.17, -0.715], [0.08, -0.7, 0.03, -0.675, -0.04, -0.675], [-0.12, -0.68, -0.15, -0.72, -0.155, -0.79]]);
  ink(head, c, -0.96, -0.66);
  clipFill(ctx, head, () => {
    ellipse(ctx, 0.2 * s, -0.7 * s, 0.16 * s, 0.045 * s, alpha(belly, 0.85));
    ellipse(ctx, -0.02 * s, -0.925 * s, 0.08 * s, 0.022 * s, 'rgba(255,255,255,0.28)', -0.12);
  });
  for (const [x, y] of [[0.265, -0.825], [0.292, -0.812]]) ellipse(ctx, x * s, y * s, 0.009 * s, 0.013 * s, shade(c, -0.6), 0.4);
  ink(V([[-0.13, -0.78], [-0.22, -0.84], [-0.21, -0.76], [-0.25, -0.72], [-0.12, -0.72]]), spike, -0.84, -0.7);
  animalEye(ctx, 0.045 * s, -0.845 * s, 0.036 * s, mood, t, num(o.seed, 2));
  if (mood !== 'angry') ellipse(ctx, 0.06 * s, -0.768 * s, 0.032 * s, 0.018 * s, 'rgba(255,110,100,0.36)');
  else line(ctx, 0.0, -0.915 * s, 0.1 * s, -0.885 * s, shade(c, -0.6), 0.016 * s);
  if (mood === 'sad' || mood === 'worried') line(ctx, 0.0, -0.9 * s, 0.085 * s, -0.925 * s, shade(c, -0.6), 0.013 * s);
  if (!open) {
    ctx.strokeStyle = shade(c, -0.6);
    ctx.lineWidth = ow * 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0.3 * s, -0.752 * s);
    ctx.quadraticCurveTo(0.2 * s, (mood === 'sad' ? -0.77 : -0.725) * s, 0.115 * s, (mood === 'sad' ? -0.735 : -0.765) * s);
    ctx.stroke();
  }
  for (const x of [0.255, 0.2]) polygon(ctx, [[(x - 0.012) * s, -0.738 * s], [(x + 0.012) * s, -0.738 * s], [x * s, -0.712 * s]], '#ffffff');
  if (fire > 0) {
    const fx0 = 0.31 * s;
    const fy0 = -0.72 * s;
    halo(ctx, fx0 + s * 0.35 * fire, fy0, s * 0.6, '#ff9a3a', 0.55 * fire);
    for (const [len, w, col] of [[0.8, 0.2, '#ff5a2a'], [0.62, 0.14, '#ff9a2e'], [0.42, 0.085, '#ffe07a'], [0.22, 0.04, '#fffbe6']] as [number, number, string][]) {
      const L = len * s * fire * (0.92 + Math.sin(t * 23 + len * 9) * 0.08);
      ctx.beginPath();
      ctx.moveTo(fx0, fy0 - s * 0.012);
      const N = 30;
      const half = (k: number, e: number) => Math.sin(Math.pow(k, 0.8) * Math.PI * 0.94) * w * s * 0.62 * (1 + (noise(k * 5 - t * 6, e * 9 + len * 4) - 0.5) * 0.9 * k);
      for (let i = 1; i <= N; i++) ctx.lineTo(fx0 + (L * i) / N, fy0 - half(i / N, 1));
      for (let i = N; i >= 1; i--) ctx.lineTo(fx0 + (L * i) / N, fy0 + half(i / N, 2));
      ctx.lineTo(fx0, fy0 + s * 0.02);
      ctx.closePath();
      ctx.fillStyle = alpha(col, 0.88);
      ctx.fill();
    }
  }
  ctx.restore();
  markFace(ctx, [0.05 * s, -0.83 * s], 0.15 * s, [0.3 * s, -0.75 * s], [-0.28 * s, -0.7 * s, 0.25 * s, 0]);
  ctx.restore();
  facing2.paws = [[near[0] * s, near[1] * s - hop], [far[0] * s, far[1] * s - hop]];
}
function monsterArt(ctx: C, c: string, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const walk = pose === 'walk' || pose === 'run';
  const raise = pose === 'cheer' || pose === 'wave' || pose === 'jump';
  const mood = pose === 'sleep' ? 'sleep' : String(o.mood ?? 'happy');
  const ow = Math.max(1, s * 0.008);
  const hop = pose === 'jump' ? Math.abs(Math.sin(t * 5)) * s * 0.16 : walk ? Math.abs(Math.sin(t * 8)) * s * 0.02 : 0;
  const sq = 1 + Math.sin(t * 2.4) * 0.012;
  const horn = isColor(o.second) ? String(o.second) : '#ffe3a3';
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(0, -hop);
  if (walk) ctx.rotate(Math.sin(t * 8) * 0.05);
  for (const e of [-1, 1]) {
    const up = walk ? Math.max(0, Math.sin(t * 8) * e) * 0.04 : 0;
    inkPath(ctx, hullPath(s, [[e * 0.07, -0.16], [e * 0.07, -0.02 - up], [e * 0.07, 0.005 - up, e * 0.12, 0.005 - up], [e * 0.22, 0.005 - up], [e * 0.27, 0 - up, e * 0.24, -0.05 - up], [e * 0.2, -0.16]]), shade(c, -0.14), -0.16 * s, 0, ow);
    for (let i = 0; i < 3; i++) circle(ctx, e * (0.13 + i * 0.04) * s, (-0.008 - up) * s, 0.014 * s, '#fff3d8');
  }
  const arm = (e: number, dark: number): P => {
    const a = raise ? -0.95 + Math.sin(t * 9 + e) * 0.2 : 0.95 + Math.sin(t * 2 + e) * 0.08;
    const x1 = e * (0.29 + Math.cos(a) * 0.22);
    const y1 = -0.45 + Math.sin(a) * 0.24;
    inkPath(ctx, taper([[e * 0.26 * s, -0.47 * s], [e * 0.34 * s, -0.46 * s], [(x1 + e * 0.02) * s, (y1 - 0.06) * s], [x1 * s, y1 * s]], s * 0.13, s * 0.09), shade(c, dark), -0.6 * s, -0.1 * s, ow);
    inkPath(ctx, pEll(x1 * s, y1 * s, 0.058 * s, 0.054 * s), shade(c, dark), (y1 - 0.06) * s, (y1 + 0.06) * s, ow);
    return [x1, y1];
  };
  const l = arm(-1, -0.12);
  for (const e of [-1, 1]) inkPath(ctx, hullPath(s, [[e * 0.11, -0.86], [e * 0.13, -0.96, e * 0.24, -1.0, e * 0.29, -0.98], [e * 0.29, -0.9, e * 0.26, -0.83, e * 0.21, -0.78]]), horn, -s, -0.78 * s, ow);
  ctx.save();
  ctx.scale(sq, 2 - sq);
  const fur = new Path2D();
  const n = 44;
  for (let i = 0; i <= n; i++) {
    const a = (i / n) * TAU - Math.PI / 2;
    const rx = 0.32 + 0.025 * Math.sin(a);
    const y = -0.48 + Math.sin(a) * 0.4;
    const k = i % 2 ? 1.0 : 1.075;
    const px = Math.cos(a) * rx * k * s;
    const py = (y + (i % 2 ? 0 : Math.sin(a) * 0.022)) * s;
    if (i) fur.lineTo(px, py);
    else fur.moveTo(px, py);
  }
  fur.closePath();
  inkPath(ctx, fur, c, -0.9 * s, -0.06 * s, ow);
  clipFill(ctx, fur, () => {
    ellipse(ctx, 0.02 * s, -0.25 * s, 0.21 * s, 0.17 * s, alpha(shade(c, 0.5), 0.7));
    for (const [x, y, r] of [[-0.23, -0.62, 0.035], [0.25, -0.38, 0.03], [-0.25, -0.36, 0.024], [0.22, -0.68, 0.026]]) ellipse(ctx, x * s, y * s, r * s, r * 0.84 * s, alpha(shade(c, -0.3), 0.45));
    ctx.strokeStyle = alpha(shade(c, -0.35), 0.4);
    ctx.lineWidth = ow;
    for (let i = 0; i < 26; i++) {
      const x = (rand(i * 2.3) - 0.5) * 0.6;
      const y = -0.12 - rand(i * 4.1) * 0.3;
      ctx.beginPath();
      ctx.moveTo(x * s, y * s);
      ctx.quadraticCurveTo((x + 0.012) * s, (y + 0.03) * s, (x + 0.003) * s, (y + 0.045) * s);
      ctx.stroke();
    }
    ellipse(ctx, -0.1 * s, -0.8 * s, 0.12 * s, 0.035 * s, 'rgba(255,255,255,0.22)', -0.25);
  });
  const eyes = Math.max(1, Math.min(3, Math.round(num(o.eyes, 2))));
  const spots = eyes === 1 ? [[0.03, 0.115]] : eyes === 2 ? [[-0.085, 0.085], [0.135, 0.085]] : [[-0.15, 0.065], [0.03, 0.085], [0.2, 0.065]];
  const shut = mood === 'happy' || mood === 'laugh' || mood === 'sleep' || mood === 'sleepy';
  for (const [x, r] of spots) {
    if (!shut) circle(ctx, x * s, -0.66 * s, r * s, '#ffffff', shade(c, -0.5), ow);
    animalEye(ctx, x * s, -0.66 * s, r * (shut ? 0.75 : 0.56) * s, mood, t, 3);
    if (mood === 'angry') line(ctx, (x - r) * s, -(0.66 + r * (x < 0.03 ? 1.15 : 0.8)) * s, (x + r) * s, -(0.66 + r * (x < 0.03 ? 0.8 : 1.15)) * s, shade(c, -0.6), 0.02 * s);
  }
  const wide = o.talk ? 0.35 + Math.abs(Math.sin(t * 10)) * 0.65 : mood === 'sad' || mood === 'worried' || mood === 'sleep' ? 0 : mood === 'surprised' || mood === 'scared' ? 0.7 : 0.8;
  if (wide > 0) {
    const m = hullPath(s, [[-0.13, -0.49], [-0.04, -0.47, 0.1, -0.47, 0.19, -0.49], [0.17, -0.44 + wide * 0.16, -0.1, -0.44 + wide * 0.16, -0.13, -0.49]]);
    ctx.fillStyle = '#6a2038';
    ctx.fill(m);
    clipFill(ctx, m, () => {
      ellipse(ctx, 0.04 * s, (-0.42 + wide * 0.13) * s, 0.09 * s, 0.045 * s, '#ff7a8a');
      for (const x of [-0.075, 0.13]) polygon(ctx, [[(x - 0.024) * s, -0.49 * s], [(x + 0.024) * s, -0.49 * s], [x * s, -0.43 * s]], '#ffffff');
    });
    ctx.strokeStyle = shade(c, -0.55);
    ctx.lineWidth = ow;
    ctx.stroke(m);
  } else {
    ctx.strokeStyle = shade(c, -0.6);
    ctx.lineWidth = ow * 1.8;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.07 * s, -0.46 * s);
    ctx.quadraticCurveTo(0.03 * s, (mood === 'sad' || mood === 'worried' ? -0.52 : -0.44) * s, 0.13 * s, -0.46 * s);
    ctx.stroke();
  }
  for (const x of [-0.19, 0.25]) ellipse(ctx, x * s, -0.545 * s, 0.035 * s, 0.02 * s, 'rgba(255,110,110,0.4)');
  ctx.restore();
  const r = arm(1, 0.03);
  markFace(ctx, [0.03 * s, -0.64 * s], 0.22 * s, [0.03 * s, -0.46 * s], [-0.33 * s, -0.88 * s, 0.33 * s, 0]);
  ctx.restore();
  facing2.paws = [[r[0] * s, r[1] * s - hop], [l[0] * s, l[1] * s - hop]];
}
function ghostArt(ctx: C, c: string, s: number, t: number, o: Opts) {
  const mood = String(o.mood ?? 'happy');
  const ow = Math.max(1, s * 0.008);
  const y = -0.08 * s + Math.sin(t * 2.2) * 0.03 * s;
  const raise = o.pose === 'cheer' || o.pose === 'wave' || mood === 'excited';
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(Math.sin(t * 1.3) * 0.015 * s, y);
  halo(ctx, 0, -0.5 * s, 0.7 * s, shade(c, 0.2), 0.35);
  const p = new Path2D();
  p.moveTo(-0.29 * s, -0.5 * s);
  p.bezierCurveTo(-0.3 * s, -0.8 * s, -0.17 * s, -0.93 * s, 0.01 * s, -0.93 * s);
  p.bezierCurveTo(0.19 * s, -0.93 * s, 0.31 * s, -0.8 * s, 0.3 * s, -0.5 * s);
  p.bezierCurveTo(0.3 * s, -0.3 * s, 0.33 * s, -0.14 * s, 0.34 * s, -0.04 * s);
  const n = 4;
  for (let i = 0; i < n; i++) {
    const x0 = 0.34 - (i / n) * 0.68;
    const x1 = 0.34 - ((i + 1) / n) * 0.68;
    const d = Math.sin(t * 4 + i * 1.6) * 0.018;
    p.quadraticCurveTo((x0 * 0.6 + x1 * 0.4) * s, (0.09 + d) * s, ((x0 + x1) / 2) * s, (-0.015 + d) * s);
    p.quadraticCurveTo((x0 * 0.4 + x1 * 0.6) * s, (-0.09 + d) * s, x1 * s, (-0.03 + d) * s);
  }
  p.bezierCurveTo(-0.32 * s, -0.16 * s, -0.29 * s, -0.3 * s, -0.29 * s, -0.5 * s);
  p.closePath();
  const g = ctx.createLinearGradient(0, -0.93 * s, 0, 0.05 * s);
  g.addColorStop(0, shade(c, 0.35));
  g.addColorStop(0.55, c);
  g.addColorStop(1, alpha(shade(c, -0.08), 0.5));
  const arm = (e: number) => {
    const a = raise ? -0.9 + Math.sin(t * 8 + e) * 0.2 : 0.5 + Math.sin(t * 2.4 + e) * 0.12;
    const q = taper([[e * 0.24 * s, -0.46 * s], [e * 0.32 * s, -0.46 * s], [e * (0.3 + Math.cos(a) * 0.1) * s, (-0.46 + Math.sin(a) * 0.12) * s], [e * (0.29 + Math.cos(a) * 0.16) * s, (-0.46 + Math.sin(a) * 0.18) * s]], 0.13 * s, 0.075 * s);
    ctx.fillStyle = c;
    ctx.fill(q);
    ctx.strokeStyle = alpha(shade(c, -0.38), 0.8);
    ctx.lineWidth = ow;
    ctx.stroke(q);
  };
  arm(-1);
  ctx.fillStyle = g;
  ctx.fill(p);
  ctx.strokeStyle = alpha(shade(c, -0.38), 0.8);
  ctx.lineWidth = ow;
  ctx.stroke(p);
  clipFill(ctx, p, () => {
    ellipse(ctx, -0.12 * s, -0.79 * s, 0.09 * s, 0.05 * s, 'rgba(255,255,255,0.6)', -0.6);
    ellipse(ctx, 0.3 * s, -0.36 * s, 0.1 * s, 0.4 * s, alpha(shade(c, -0.3), 0.28), 0.05);
  });
  arm(1);
  for (const x of [-0.055, 0.125]) {
    animalEye(ctx, x * s, -0.64 * s, 0.05 * s, mood, t, 5);
    ellipse(ctx, (x + (x < 0 ? -0.05 : 0.05)) * s, -0.555 * s, 0.03 * s, 0.017 * s, 'rgba(255,120,140,0.45)');
  }
  const open = o.talk ? Math.abs(Math.sin(t * 10)) : mood === 'surprised' || mood === 'scared' || mood === 'laugh' || mood === 'excited' ? 0.8 : 0;
  if (open) ellipse(ctx, 0.035 * s, -0.53 * s, 0.032 * s, (0.012 + open * 0.035) * s, '#4a3560');
  else {
    ctx.strokeStyle = '#4a3560';
    ctx.lineWidth = ow * 1.7;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.005 * s, -0.55 * s);
    ctx.quadraticCurveTo(0.035 * s, (mood === 'sad' ? -0.58 : -0.515) * s, 0.075 * s, -0.55 * s);
    ctx.stroke();
  }
  markFace(ctx, [0.035 * s, y - 0.62 * s], 0.19 * s, [0.035 * s, y - 0.53 * s], [-0.3 * s, y - 0.8 * s, 0.32 * s, 0]);
  ctx.restore();
  facing2.paws = [[0.42 * s, (raise ? -0.62 : -0.42) * s], [-0.42 * s, (raise ? -0.62 : -0.42) * s]];
}
function alienArt(ctx: C, c: string, s: number, t: number, o: Opts) {
  const pose = String(o.pose ?? 'stand');
  const walk = pose === 'walk' || pose === 'run';
  const raise = pose === 'cheer' || pose === 'wave' || pose === 'jump';
  const mood = pose === 'sleep' ? 'sleep' : String(o.mood ?? 'happy');
  const ow = Math.max(1, s * 0.008);
  const suit = isColor(o.second) ? String(o.second) : '#6f6ad8';
  const hop = pose === 'jump' ? Math.abs(Math.sin(t * 5)) * s * 0.16 : walk ? Math.abs(Math.sin(t * 8)) * s * 0.02 : 0;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(0, -hop);
  for (const e of [-1, 1]) {
    const sw = walk ? Math.sin(t * 8 + (e > 0 ? 0 : Math.PI)) * 0.05 : 0;
    inkPath(ctx, taper([[e * 0.05 * s, -0.2 * s], [e * 0.06 * s, -0.12 * s], [(e * 0.07 + sw) * s, -0.08 * s], [(e * 0.07 + sw) * s, -0.03 * s]], 0.085 * s, 0.065 * s), shade(suit, -0.16), -0.2 * s, 0, ow);
    inkPath(ctx, pEll((e * 0.07 + sw + 0.022) * s, -0.024 * s, 0.062 * s, 0.028 * s), shade(suit, -0.34), -0.05 * s, 0, ow);
  }
  const arm = (e: number, dark: number): P => {
    const a = raise ? -1.0 + Math.sin(t * 9 + e) * 0.22 : 0.85 + Math.sin(t * 2 + e) * 0.08;
    const x1 = e * (0.12 + Math.cos(a) * 0.15);
    const y1 = -0.4 + Math.sin(a) * 0.17;
    inkPath(ctx, taper([[e * 0.1 * s, -0.4 * s], [e * 0.15 * s, -0.4 * s], [(x1 + e * 0.01) * s, (y1 - 0.04) * s], [x1 * s, y1 * s]], 0.07 * s, 0.05 * s), shade(suit, dark), -0.5 * s, -0.2 * s, ow);
    for (let i = -1; i <= 1; i++) inkPath(ctx, pEll((x1 + e * Math.cos(a + i * 0.55) * 0.034) * s, (y1 + Math.sin(a + i * 0.55) * 0.034) * s, 0.018 * s, 0.013 * s, a + i * 0.5), c, (y1 - 0.05) * s, (y1 + 0.05) * s, ow * 0.7);
    return [x1, y1];
  };
  const l = arm(-1, -0.14);
  inkPath(ctx, hullPath(s, [[-0.09, -0.46], [-0.15, -0.36, -0.16, -0.24, -0.12, -0.17], [-0.05, -0.13, 0.05, -0.13, 0.12, -0.17], [0.16, -0.24, 0.15, -0.36, 0.09, -0.46]]), suit, -0.46 * s, -0.14 * s, ow);
  circle(ctx, 0.0, -0.3 * s, 0.04 * s, '#ffe07a', shade(suit, -0.45), ow);
  star(ctx, 0, -0.3 * s, 0.024 * s, '#ff9a3a');
  for (const e of [-1, 1]) {
    const w = Math.sin(t * 3 + e) * 0.02;
    ctx.strokeStyle = shade(c, -0.25);
    ctx.lineWidth = 0.017 * s;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(e * 0.09 * s, -0.86 * s);
    ctx.quadraticCurveTo(e * 0.12 * s, -0.95 * s, (e * 0.17 + w) * s, -0.965 * s);
    ctx.stroke();
    halo(ctx, (e * 0.17 + w) * s, -0.965 * s, 0.1 * s, '#ffe07a', 0.7);
    circle(ctx, (e * 0.17 + w) * s, -0.965 * s, 0.028 * s, '#ffe07a', '#b98a2e', ow * 0.8);
  }
  const head = hullPath(s, [[0, -0.91], [0.2, -0.91, 0.29, -0.8, 0.28, -0.67], [0.27, -0.54, 0.12, -0.44, 0, -0.44], [-0.12, -0.44, -0.27, -0.54, -0.28, -0.67], [-0.29, -0.8, -0.2, -0.91, 0, -0.91]]);
  inkPath(ctx, head, c, -0.91 * s, -0.44 * s, ow);
  clipFill(ctx, head, () => {
    ellipse(ctx, -0.1 * s, -0.85 * s, 0.09 * s, 0.03 * s, 'rgba(255,255,255,0.35)', -0.3);
    for (const [x, y, r] of [[0.2, -0.83, 0.018], [0.235, -0.78, 0.012], [-0.22, -0.56, 0.015]]) circle(ctx, x * s, y * s, r * s, alpha(shade(c, -0.3), 0.5));
  });
  const shut = mood === 'happy' || mood === 'laugh' || mood === 'sleep' || mood === 'sleepy' || (t * 0.31) % 1 > 0.965;
  for (const e of [-1, 1]) {
    const x = (0.02 + e * 0.115) * s;
    if (shut) animalEye(ctx, x, -0.665 * s, 0.062 * s, mood === 'neutral' ? 'sleep' : mood, t, 1);
    else {
      ellipse(ctx, x, -0.665 * s, 0.07 * s, 0.094 * s, '#2a2348', e * 0.28);
      ellipse(ctx, x, -0.64 * s, 0.045 * s, 0.05 * s, '#5a4fa8', e * 0.28);
      circle(ctx, x - 0.018 * s, -0.705 * s, 0.024 * s, '#ffffff');
      circle(ctx, x + 0.022 * s, -0.63 * s, 0.011 * s, 'rgba(255,255,255,0.8)');
    }
    ellipse(ctx, (0.02 + e * 0.185) * s, -0.565 * s, 0.03 * s, 0.017 * s, 'rgba(255,110,130,0.4)');
    if (mood === 'angry') line(ctx, x - e * 0.07 * s, -0.765 * s, x + e * 0.07 * s, -0.8 * s, shade(c, -0.6), 0.016 * s);
  }
  const open = o.talk ? Math.abs(Math.sin(t * 10)) : mood === 'surprised' || mood === 'scared' || mood === 'laugh' || mood === 'excited' ? 0.8 : 0;
  if (open) ellipse(ctx, 0.02 * s, -0.515 * s, 0.03 * s, (0.01 + open * 0.024) * s, '#5a2440');
  else {
    ctx.strokeStyle = shade(c, -0.6);
    ctx.lineWidth = ow * 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-0.025 * s, -0.53 * s);
    ctx.quadraticCurveTo(0.02 * s, (mood === 'sad' ? -0.55 : -0.5) * s, 0.065 * s, -0.53 * s);
    ctx.stroke();
  }
  const r = arm(1, 0.04);
  markFace(ctx, [0.02 * s, -0.67 * s], 0.24 * s, [0.02 * s, -0.51 * s], [-0.2 * s, -0.46 * s, 0.2 * s, 0]);
  ctx.restore();
  facing2.paws = [[r[0] * s, r[1] * s - hop], [l[0] * s, l[1] * s - hop]];
}
function horseArt(ctx: C, kind: string, b: Beast, size: number, t: number, o: Opts) {
  const s = size * 0.97;
  const pose = String(o.pose ?? 'stand');
  const run = pose === 'run';
  const walk = pose === 'walk' || run;
  const jump = pose === 'jump';
  const mood = String(o.mood ?? 'neutral');
  const happy = mood === 'happy' || mood === 'laugh' || mood === 'excited';
  const ow = Math.max(1, s * 0.0075);
  const c = b.c;
  const mane = isColor(o.mane) ? String(o.mane) : b.mane ?? shade(c, -0.5);
  const hoof = b.hoof ?? '#3a3038';
  const zebra = kind === 'zebra';
  const horn = kind === 'unicorn';
  const beat = t * (run ? 11 : 6.5);
  const bob = run ? Math.sin(beat * 2) * 0.018 : walk ? Math.abs(Math.sin(beat)) * 0.012 : Math.sin(t * 1.8) * 0.003;
  const lift = jump ? 0.1 + Math.abs(Math.sin(t * 5)) * 0.1 : 0;
  const nod = walk ? Math.sin(beat * 2) * 0.018 : Math.sin(t * 1.2) * 0.012;
  ctx.save();
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  ctx.translate(0, -(bob + lift) * s);
  if (jump) ctx.rotate(-0.12);
  const seg2 = (x0: number, y0: number, x1: number, y1: number, w0: number, w1: number, col: string) => inkPath(ctx, taper([[x0 * s, y0 * s], [lerp(x0, x1, 0.33) * s, lerp(y0, y1, 0.33) * s], [lerp(x0, x1, 0.66) * s, lerp(y0, y1, 0.66) * s], [x1 * s, y1 * s]], w0 * s, w1 * s), col, y0 * s, y1 * s, ow);
  const leg = (x: number, ph: number, hind: boolean, near: boolean) => {
    const col = near ? c : shade(c, zebra || horn ? -0.16 : -0.24);
    const wide = run ? 0.75 : 0.4;
    const a1 = jump ? (hind ? -0.7 : 0.75) : walk ? Math.sin(beat + ph) * wide + (hind ? 0.06 : 0) : hind ? 0.1 : (near ? 0.0 : 0.05);
    const fold = jump ? (hind ? 0.3 : 1.5) : walk ? Math.max(0, Math.cos(beat + ph)) * (run ? 1.3 : 0.85) : hind ? 0.22 : 0.02;
    const a2 = a1 - fold;
    const y0 = -0.47;
    const x1 = x + Math.sin(a1) * 0.215;
    const y1 = y0 + Math.cos(a1) * 0.215;
    const x2 = x1 + Math.sin(a2) * 0.18;
    const y2 = y1 + Math.cos(a2) * 0.18;
    const a3 = a2 + 0.32 + (walk ? fold * 0.2 : 0);
    const x3 = x2 + Math.sin(a3) * 0.055;
    const y3 = y2 + Math.cos(a3) * 0.055;
    ctx.save();
    ctx.translate(x3 * s, y3 * s);
    ctx.rotate(-(a3 - 0.32) * 0.7);
    inkPath(ctx, hullPath(s, [[-0.03, -0.014], [0.028, -0.014], [0.052, 0.026], [-0.04, 0.026]]), hoof, -0.02 * s, 0.03 * s, ow);
    ctx.restore();
    seg2(x2, y2, x3, y3, 0.046, 0.05, col);
    seg2(x1, y1, x2, y2, 0.056, 0.044, col);
    if (!near) seg2(x, y0 - 0.03, x1, y1, hind ? 0.165 : 0.125, 0.06, col);
    else {
      const top = hind ? 0.19 : 0.135;
      const thigh = new Path2D();
      const dirX = Math.cos(a1);
      const dirY = -Math.sin(a1);
      thigh.moveTo((x - top * 0.5) * s, (y0 - 0.05) * s);
      thigh.bezierCurveTo((x - top * 0.52) * s, (y0 + 0.07) * s, (x1 - dirX * 0.05) * s, (y1 - dirY * 0.03 - 0.07) * s, (x1 - dirX * 0.031) * s, (y1 - dirY * 0.031) * s);
      thigh.lineTo((x1 + dirX * 0.031) * s, (y1 + dirY * 0.031) * s);
      thigh.bezierCurveTo((x1 + dirX * 0.05) * s, (y1 + dirY * 0.03 - 0.07) * s, (x + top * 0.52) * s, (y0 + 0.07) * s, (x + top * 0.5) * s, (y0 - 0.05) * s);
      thigh.bezierCurveTo((x + top * 0.4) * s, (y0 - 0.12) * s, (x - top * 0.4) * s, (y0 - 0.12) * s, (x - top * 0.5) * s, (y0 - 0.05) * s);
      const g = ctx.createLinearGradient(0, (y0 - 0.1) * s, 0, y1 * s);
      g.addColorStop(0, shade(c, -0.07));
      g.addColorStop(0.35, shade(c, -0.1));
      g.addColorStop(1, c);
      ctx.fillStyle = g;
      ctx.fill(thigh);
      ctx.save();
      ctx.beginPath();
      ctx.rect(-s, (y0 + 0.052) * s, s * 2, s);
      ctx.clip();
      ctx.strokeStyle = shade(c, -0.45);
      ctx.lineWidth = ow;
      ctx.stroke(thigh);
      ctx.restore();
      circle(ctx, x1 * s, y1 * s, 0.03 * s, c);
      ctx.strokeStyle = alpha(shade(c, -0.45), 0.35);
      ctx.lineWidth = ow;
      ctx.beginPath();
      if (hind) ctx.arc((x + 0.02) * s, (y0 - 0.0) * s, 0.12 * s, -0.5, 0.75);
      else ctx.arc((x - 0.06) * s, (y0 - 0.03) * s, 0.13 * s, -0.35, 0.6);
      ctx.stroke();
    }
    if (zebra) for (let i = 0; i < 4; i++) {
      const k = 0.25 + i * 0.22;
      line(ctx, (lerp(x1, x2, k) - 0.022) * s, lerp(y1, y2, k) * s, (lerp(x1, x2, k) + 0.022) * s, (lerp(y1, y2, k) + 0.006) * s, '#2a2733', s * 0.012);
    }
  };
  const lock = (x0: number, y0: number, x1: number, y1: number, w: number, k: number, col: string) => {
    const wv = Math.sin(t * (walk ? 7 : 2.2) + k) * (walk ? 0.03 : 0.012);
    const drag = run ? -0.08 : walk ? -0.03 : 0;
    const p = new Path2D();
    const mx = (x0 + x1) / 2 - 0.05 + drag * 0.5;
    const my = (y0 + y1) / 2 - 0.02;
    p.moveTo((x0 - w * 0.2) * s, (y0 - w * 0.4) * s);
    p.bezierCurveTo((mx - w * 0.8) * s, (my - w) * s, (x1 - w + drag + wv) * s, (y1 - w * 1.2) * s, (x1 + drag + wv) * s, y1 * s);
    p.bezierCurveTo((x1 + w * 0.2 + drag + wv * 0.5) * s, (y1 - w * 0.8) * s, (mx + w * 0.9) * s, (my + w * 0.6) * s, (x0 + w * 0.6) * s, (y0 + w * 0.5) * s);
    p.closePath();
    inkPath(ctx, p, col, y0 * s, y1 * s, ow * 0.8);
  };
  const colors = horn && !isColor(o.mane) ? ['#f08fc9', '#b48cf0', '#7fb8f5', '#f5a8d8', '#a7a0f2'] : [mane, shade(mane, 0.14), shade(mane, -0.1), shade(mane, 0.08), shade(mane, -0.05)];
  leg(-0.235, 0.6 + Math.PI, true, false);
  leg(0.235, 0.6, false, false);
  for (let i = 0; i < 4; i++) lock(-0.375 + i * 0.006, -0.6 + i * 0.012, -0.5 + i * 0.035, -0.17 - (i % 2) * 0.05, 0.045, i * 0.7, colors[(i + 1) % 5]);
  const neckEar = (dx: number, col: string) => {
    const e = hullPath(s, [[0.335 + dx, -0.925 + nod], [0.325 + dx, -0.99 + nod, 0.35 + dx, -1.03 + nod, 0.362 + dx, -1.035 + nod], [0.39 + dx, -1.0 + nod, 0.392 + dx, -0.96 + nod, 0.382 + dx, -0.93 + nod]]);
    inkPath(ctx, e, col, (-1.03 + nod) * s, -0.92 * s, ow);
  };
  neckEar(0.035, shade(c, -0.16));
  const n = nod;
  const body = hullPath(s, [[-0.4, -0.5], [-0.425, -0.6, -0.37, -0.675, -0.27, -0.67], [-0.17, -0.665, -0.07, -0.615, 0.04, -0.635], [0.14, -0.655, 0.2, -0.73, 0.25, -0.83 + n], [0.29, -0.91 + n, 0.33, -0.955 + n, 0.39, -0.95 + n], [0.45, -0.94 + n, 0.475, -0.885 + n, 0.505, -0.835 + n], [0.535, -0.785 + n, 0.582, -0.75 + n, 0.582, -0.705 + n], [0.58, -0.655 + n, 0.52, -0.645 + n, 0.482, -0.665 + n], [0.445, -0.69 + n, 0.42, -0.725 + n, 0.385, -0.735 + n], [0.37, -0.68, 0.345, -0.61, 0.31, -0.54], [0.28, -0.44, 0.2, -0.415, 0.1, -0.41], [-0.05, -0.385, -0.16, -0.395, -0.24, -0.4], [-0.34, -0.41, -0.39, -0.44, -0.4, -0.5]]);
  inkPath(ctx, body, c, -0.95 * s, -0.38 * s, ow);
  clipFill(ctx, body, () => {
    ellipse(ctx, 0.0, -0.385 * s, 0.32 * s, 0.05 * s, 'rgba(40,18,60,0.16)');
    ellipse(ctx, -0.2 * s, -0.645 * s, 0.14 * s, 0.026 * s, 'rgba(255,255,255,0.22)', 0.08);
    ellipse(ctx, 0.27 * s, -0.7 * s, 0.03 * s, 0.13 * s, 'rgba(255,255,255,0.14)', 0.45);
    ellipse(ctx, 0.555 * s, (-0.69 + n) * s, 0.055 * s, 0.05 * s, b.nose ? alpha(b.nose, 0.75) : 'rgba(0,0,0,0)', 0.5);
    if (kind === 'donkey' && b.belly) ellipse(ctx, 0.02 * s, -0.4 * s, 0.3 * s, 0.06 * s, alpha(b.belly, 0.8));
    if (kind === 'horse' && o.blaze !== false) ellipse(ctx, 0.485 * s, (-0.845 + n) * s, 0.018 * s, 0.075 * s, 'rgba(255,250,240,0.9)', -0.62);
    if (zebra) {
      ctx.strokeStyle = '#2a2733';
      ctx.lineCap = 'round';
      for (let i = 0; i < 10; i++) {
        ctx.lineWidth = (0.022 - Math.abs(i - 5) * 0.0012) * s;
        ctx.beginPath();
        ctx.moveTo((-0.36 + i * 0.062) * s, -0.7 * s);
        ctx.quadraticCurveTo((-0.385 + i * 0.066) * s, -0.56 * s, (-0.33 + i * 0.058) * s, (-0.44 - (i % 2) * 0.025) * s);
        ctx.stroke();
      }
      for (let i = 0; i < 6; i++) {
        ctx.lineWidth = 0.017 * s;
        ctx.beginPath();
        ctx.moveTo((0.18 + i * 0.026) * s, (-0.72 - i * 0.043 + n * 0.5) * s);
        ctx.quadraticCurveTo((0.27 + i * 0.017) * s, (-0.68 - i * 0.032 + n * 0.5) * s, (0.33 + i * 0.012) * s, (-0.61 - i * 0.027 + n * 0.5) * s);
        ctx.stroke();
      }
    }
  });
  leg(-0.295, 0, true, true);
  leg(0.185, Math.PI, false, true);
  const crest = [[0.115, -0.655], [0.165, -0.7], [0.205, -0.76], [0.24, -0.82], [0.275, -0.88], [0.315, -0.93]];
  if (zebra || kind === 'donkey') {
    ctx.lineCap = 'round';
    for (const pass of [0, 1]) for (let i = 0; i <= 15; i++) {
      const k = (i / 15) * (crest.length - 1);
      const j = Math.min(crest.length - 2, Math.floor(k));
      const x = lerp(crest[j][0], crest[j + 1][0], k - j) + 0.028;
      const y = lerp(crest[j][1], crest[j + 1][1], k - j) + n * (i / 15) + 0.008;
      const sway = Math.sin(t * 3 + i * 0.5) * 0.004;
      ctx.strokeStyle = pass ? (zebra && i % 4 < 2 ? '#ffffff' : colors[0]) : shade(colors[0], -0.35);
      ctx.lineWidth = (pass ? 0.026 : 0.034) * s;
      ctx.beginPath();
      ctx.moveTo(x * s, y * s);
      ctx.lineTo((x - 0.034 + sway) * s, (y - 0.042) * s);
      ctx.stroke();
    }
  }
  else crest.forEach(([x, y], i) => lock(x + 0.035, y + n * (i / 6), x - 0.03 + i * 0.004, y + 0.17 + (i % 2) * 0.025 + n * (i / 6), 0.042, i * 0.8, colors[i % 5]));
  neckEar(0, c);
  inkPath(ctx, hullPath(s, [[0.35, -0.945 + n], [0.352, -0.985 + n, 0.36, -1.005 + n, 0.363, -1.01 + n], [0.374, -0.985 + n, 0.375, -0.96 + n, 0.371, -0.94 + n]]), '#f0a9b4', -s, -0.94 * s, ow * 0.4);
  if (!zebra) lock(0.385, -0.945 + n, 0.468, -0.84 + n, 0.036, 2, colors[2]);
  if (horn) {
    ctx.save();
    ctx.translate(0.43 * s, (-0.925 + n) * s);
    ctx.rotate(0.62);
    halo(ctx, 0, -0.12 * s, 0.24 * s, '#ffe9a0', 0.6);
    const p = pLine([[-0.021 * s, 0.01 * s], [0, -0.24 * s], [0.021 * s, 0.01 * s]], true);
    inkPath(ctx, p, '#ffd36b', -0.24 * s, 0, ow);
    clipFill(ctx, p, () => {
      for (let i = 0; i < 6; i++) line(ctx, -0.03 * s, (-0.005 - i * 0.04) * s, 0.03 * s, (-0.022 - i * 0.04) * s, 'rgba(170,110,40,0.55)', 0.007 * s);
    });
    ctx.restore();
  }
  animalEye(ctx, 0.432 * s, (-0.848 + n) * s, 0.03 * s, mood, t, num(o.seed, 4));
  if (mood !== 'angry') ellipse(ctx, 0.428 * s, (-0.785 + n) * s, 0.024 * s, 0.013 * s, 'rgba(255,110,110,0.34)');
  else line(ctx, 0.4 * s, (-0.905 + n) * s, 0.468 * s, (-0.88 + n) * s, shade(c, -0.7), 0.011 * s);
  ellipse(ctx, 0.558 * s, (-0.71 + n) * s, 0.009 * s, 0.013 * s, shade(b.nose ?? c, -0.55), 0.5);
  const open = o.talk ? Math.abs(Math.sin(t * 10)) : mood === 'laugh' || mood === 'scared' ? 0.7 : 0;
  if (open) ellipse(ctx, 0.525 * s, (-0.667 + n) * s, 0.026 * s, 0.018 * open * s, '#7a2a3a', -0.2);
  else {
    ctx.strokeStyle = shade(b.nose ?? c, -0.6);
    ctx.lineWidth = ow * 1.4;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0.565 * s, (-0.678 + n) * s);
    ctx.quadraticCurveTo(0.53 * s, (mood === 'sad' ? -0.685 : -0.66 + (happy ? 0.006 : 0) + n) * s, 0.497 * s, ((mood === 'sad' ? -0.672 : -0.688) + n) * s);
    ctx.stroke();
  }
  markFace(ctx, [0.45 * s, (-0.84 + n) * s], 0.12 * s, [0.57 * s, (-0.69 + n) * s], [-0.4 * s, -0.66 * s, 0.32 * s, 0]);
  ctx.restore();
  facing2.paws = [[0.26 * s, 0], [0.2 * s, 0]];
}
function animal(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}): { head: [number, number, number]; mouth: P; hands: P[] } {
  if (typeof kind === 'number') {
    kitNote('animal() was called without the kind. Write the kind first: animal(ctx, "wolf", x, y, size, { t, pose }).');
    const rest = (typeof size === 'object' ? size : o) as Opts;
    return animal(ctx, String(rest?.kind ?? 'dog'), kind, x, typeof y === 'number' ? y : 300, rest ?? {});
  }
  const k0 = String(kind ?? 'dog').toLowerCase().replace(/[\s_-]+/g, '');
  const k = BEAST_ALIAS[k0] ?? k0;
  const s = Math.max(6, num(size, 200));
  const t = num(o.t, 0);
  ctx.save();
  if (Array.isArray(x)) x = num(key(t, x), 0);
  x = nudged(ctx, k, num(x, 0), s);
  facing2 = { head: [0, -s * 0.6], r: s * 0.2, mouth: [s * 0.4, -s * 0.4], name: k, paws: [[s * 0.3, 0], [s * 0.2, 0]] };
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  const shadowW = s * 0.4;
  if (o.shadow !== false && o.pose !== 'fly' && o.pose !== 'swim') ellipse(ctx, 0, 0, shadowW, shadowW * 0.12, 'rgba(0,0,0,0.18)');
  if (MAGIC.includes(k)) {
    const c = isColor(o.color) ? String(o.color) : { dragon: '#4fb286', monster: '#8a6fe0', ghost: '#eef2ff', alien: '#8fdc7a' }[k] ?? '#4fb286';
    if (k === 'dragon') dragonArt(ctx, c, s, t, o);
    else if (k === 'monster') monsterArt(ctx, c, s, t, o);
    else if (k === 'ghost') ghostArt(ctx, c, s, t, o);
    else alienArt(ctx, c, s, t, o);
  } else if (BEASTS[k]) {
    const b = o.color ? { ...BEASTS[k], c: o.color as string } : BEASTS[k];
    const hn = Math.max(b.leg + b.hgt * 0.9, b.leg + b.hgt * 0.625 + b.neck + b.head * 1.15);
    const calm = !['sit', 'sleep', 'lie', 'eat', 'paw', 'swim'].includes(String(o.pose ?? 'stand'));
    if (['horse', 'unicorn', 'zebra', 'donkey'].includes(k) && calm) horseArt(ctx, k, b, s, t, o);
    else quadruped(ctx, b, s / hn, t, o);
    if (k === 'unicorn' && !calm) {
      const [hx, hy] = facing2.head;
      const r = Math.max(s * 0.05, facing2.r * 0.85);
      ctx.save();
      if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
      ctx.translate(hx + r * 0.35, hy - r * 0.75);
      ctx.rotate(0.42);
      halo(ctx, 0, -r * 1.2, r * 2.4, '#ffe9a0', 0.55);
      const p = pLine([[-r * 0.24, r * 0.1], [0, -r * 2.5], [r * 0.24, r * 0.1]], true);
      inkPath(ctx, p, '#ffd36b', -r * 2.5, r * 0.1, Math.max(1, s * 0.006));
      clipFill(ctx, p, () => {
        for (let i = 0; i < 6; i++) line(ctx, -r * 0.4, -r * (0.05 + i * 0.42), r * 0.4, -r * (0.25 + i * 0.42), 'rgba(170,110,40,0.55)', r * 0.07);
      });
      ctx.restore();
    }
  } else if (BIRDS[k]) {
    const b = o.color ? { ...BIRDS[k], c: o.color as string } : BIRDS[k];
    const hn = b.legL + lerp(0.24, 0.36, b.up) * 1.75 + (b.neck ?? 0) + 0.14 * (b.head ?? 1) * 1.2;
    if (k === 'owl') owlArt(ctx, b, s, t, o);
    else if (k === 'penguin') penguinArt(ctx, b, s, t, o);
    else sideBird(ctx, b, s / hn, t, o);
  }
  else if (SEA.includes(k)) seaCreature(ctx, k, s, t, o);
  else if (CRITTERS.includes(k)) critter(ctx, k, s, t, o);
  else if (k === 'fish') fish(ctx, 0, -s * 0.3, s, t, (o.color as string) ?? '#ff9f1c', 1);
  else {
    kitNote(`animal("${kind}") does not exist, so a dog was drawn. Animals: ${[...Object.keys(BEASTS), ...Object.keys(BIRDS), ...SEA, ...CRITTERS, ...MAGIC, 'fish'].join(', ')}.`);
    quadruped(ctx, BEASTS.dog, s, t, o);
  }
  ctx.restore();
  const e = num(o.facing, 1) < 0 ? -1 : 1;
  return { head: [x + e * facing2.head[0], y + facing2.head[1], facing2.r], mouth: [x + e * facing2.mouth[0], y + facing2.mouth[1]], hands: facing2.paws.map((p) => [x + e * p[0], y + p[1]] as P) };
}

function wheel(ctx: C, x: number, y: number, r: number, spin: number, ow: number, hub = '#c9ced8') {
  circle(ctx, x, y, r, '#262630', INK, ow);
  circle(ctx, x, y, r * 0.55, hub, INK, ow * 0.6);
  for (let k = 0; k < 4; k++) {
    const a = spin + (k * Math.PI) / 2;
    line(ctx, x, y, x + Math.cos(a) * r * 0.5, y + Math.sin(a) * r * 0.5, shade(hub, -0.3), Math.max(1, r * 0.08));
  }
  circle(ctx, x, y, r * 0.14, shade(hub, -0.4));
}

function vehicle(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  if (PROBE.on && /car|van|bus|truck|taxi|police|jeep|ambulance|pickup|train/i.test(kind)) PROBE.items.push({ kind: 'ride', label: `vehicle "${kind}"`, box: worldBox(ctx, x - size / 2, y - size * 0.4, x + size / 2, y), alpha: ctx.globalAlpha });
  const long = /train/i.test(kind) ? Math.max(2.6, 0.6 + 1.05 * Math.max(0, num(o.cars, 2))) : 0;
  const ahead = o.night ? 1.25 : 0.8;
  const back = Math.max(long, ahead);
  const turned = num(o.facing, 1) < 0;
  litThing(ctx, [x - size * (turned ? ahead : back), y - size * (long ? 1.15 : 0.95), size * (ahead + back), size * (long ? 1.26 : 1.06)], o.light === 'right' ? -1 : 1, (g) => vehicleArt(g, kind, x, y, size, o));
}
function modernCar(ctx: C, s: number, c: string, fast: boolean, spin: number, o: Opts) {
  const night = !!o.night;
  const lx = leftLit(o) * (num(o.facing, 1) < 0 ? -1 : 1);
  const lw = Math.max(1, s * 0.0035);
  const run = (pts: number[][]) => {
    ctx.beginPath();
    ctx.moveTo(pts[0][0] * s, pts[0][1] * s);
    for (let i = 1; i < pts.length; i++) {
      const q = pts[i].map((v) => v * s);
      if (q.length === 2) ctx.lineTo(q[0], q[1]);
      else if (q.length === 4) ctx.quadraticCurveTo(q[0], q[1], q[2], q[3]);
      else ctx.bezierCurveTo(q[0], q[1], q[2], q[3], q[4], q[5]);
    }
    ctx.closePath();
  };
  const top = fast ? 0.315 : 0.41;
  const hull = fast
    ? [[-0.495, -0.12], [-0.505, -0.2, -0.485, -0.245, -0.42, -0.25], [-0.31, -0.255, -0.24, -0.31, -0.1, -0.318], [0.0, -0.322, 0.07, -0.29, 0.15, -0.232], [0.3, -0.222, 0.44, -0.195, 0.488, -0.15], [0.51, -0.12, 0.5, -0.075, 0.47, -0.07], [-0.47, -0.07], [-0.488, -0.08, -0.493, -0.1, -0.495, -0.12]]
    : [[-0.49, -0.12], [-0.505, -0.2, -0.485, -0.26, -0.41, -0.272], [-0.34, -0.28, -0.29, -0.3, -0.235, -0.36], [-0.18, -0.418, 0.02, -0.425, 0.09, -0.385], [0.15, -0.35, 0.19, -0.295, 0.235, -0.268], [0.36, -0.255, 0.45, -0.23, 0.485, -0.175], [0.505, -0.135, 0.5, -0.08, 0.47, -0.075], [-0.465, -0.075], [-0.482, -0.085, -0.488, -0.1, -0.49, -0.12]];
  if (fast) {
    line(ctx, -s * 0.43, -s * 0.24, -s * 0.44, -s * 0.31, shade(c, -0.35), s * 0.012);
    rect(ctx, -s * 0.5, -s * 0.33, s * 0.14, s * 0.024, shade(c, -0.12), s * 0.012);
  }
  run(hull);
  const g = ctx.createLinearGradient(0, -s * top, 0, -s * 0.07);
  g.addColorStop(0, shade(c, 0.22));
  g.addColorStop(0.42, c);
  g.addColorStop(1, shade(c, -0.3));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = 'rgba(255,255,255,0.2)';
  ctx.beginPath();
  ctx.moveTo(-s * 0.5, -s * (fast ? 0.232 : 0.25));
  ctx.quadraticCurveTo(s * 0.1, -s * (fast ? 0.226 : 0.262), s * 0.5, -s * (fast ? 0.176 : 0.2));
  ctx.lineTo(s * 0.5, -s * (fast ? 0.164 : 0.186));
  ctx.quadraticCurveTo(s * 0.1, -s * (fast ? 0.208 : 0.242), -s * 0.5, -s * (fast ? 0.214 : 0.23));
  ctx.fill();
  rect(ctx, -s * 0.52, -s * 0.1, s * 1.04, s * 0.05, shade(c, -0.55));
  ctx.restore();
  run(hull);
  ctx.strokeStyle = shade(c, -0.5);
  ctx.lineWidth = lw;
  ctx.lineJoin = 'round';
  ctx.stroke();
  const glass = (pts: number[][]) => {
    run(pts);
    const q = ctx.createLinearGradient(0, -s * top, 0, -s * 0.24);
    q.addColorStop(0, night ? '#ffdf9a' : '#26344f');
    q.addColorStop(1, night ? '#c98a4a' : '#7fb3d6');
    ctx.fillStyle = q;
    ctx.fill();
    ctx.save();
    ctx.clip();
    polygon(ctx, [[-s * 0.12, -s * 0.45], [-s * 0.06, -s * 0.45], [-s * 0.14, -s * 0.2], [-s * 0.2, -s * 0.2]], 'rgba(255,255,255,0.22)');
    polygon(ctx, [[s * 0.09, -s * 0.45], [s * 0.12, -s * 0.45], [s * 0.04, -s * 0.2], [s * 0.01, -s * 0.2]], 'rgba(255,255,255,0.22)');
    ctx.restore();
  };
  if (fast) {
    glass([[-0.275, -0.252], [-0.2, -0.29, -0.13, -0.302, -0.045, -0.302], [-0.045, -0.246]]);
    glass([[-0.028, -0.302], [0.03, -0.297, 0.07, -0.275, 0.115, -0.24], [-0.028, -0.246]]);
  } else {
    glass([[-0.265, -0.288], [-0.21, -0.345, -0.18, -0.385, -0.1, -0.39], [-0.075, -0.39], [-0.075, -0.284]]);
    glass([[-0.055, -0.39], [0.03, -0.392, 0.07, -0.375, 0.1, -0.345], [0.13, -0.315, 0.15, -0.295, 0.17, -0.276], [-0.055, -0.283]]);
  }
  ctx.strokeStyle = alpha(shade(c, -0.55), 0.7);
  ctx.lineWidth = lw;
  ctx.beginPath();
  const dx = fast ? -0.036 : -0.065;
  ctx.moveTo(s * dx, -s * (fast ? 0.246 : 0.284));
  ctx.quadraticCurveTo(s * (dx - 0.012), -s * 0.17, s * (dx - 0.002), -s * 0.1);
  ctx.moveTo(s * (fast ? 0.12 : 0.16), -s * (fast ? 0.236 : 0.274));
  ctx.quadraticCurveTo(s * 0.17, -s * 0.18, s * 0.15, -s * 0.1);
  ctx.stroke();
  for (const e of fast ? [0.0] : [-0.16, 0.03]) rect(ctx, s * (e - 0.045), -s * (fast ? 0.215 : 0.236), s * 0.055, s * 0.011, shade(c, -0.42), s * 0.005);
  run(fast ? [[0.4, -0.205], [0.45, -0.196, 0.478, -0.172], [0.44, -0.166, 0.395, -0.178]] : [[0.405, -0.243], [0.455, -0.228, 0.482, -0.19], [0.44, -0.184, 0.4, -0.2]]);
  ctx.fillStyle = '#fff6cf';
  ctx.fill();
  if (night) {
    halo(ctx, s * 0.47, -s * 0.19, s * 0.2, '#ffe9a8', 0.7);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const b = ctx.createLinearGradient(s * 0.48, 0, s * 1.15, 0);
    b.addColorStop(0, 'rgba(255,232,160,0.5)');
    b.addColorStop(1, 'rgba(255,232,160,0)');
    ctx.fillStyle = b;
    polygon(ctx, [[s * 0.48, -s * 0.2], [s * 1.15, -s * 0.3], [s * 1.15, s * 0.02], [s * 0.48, -s * 0.16]], undefined);
    ctx.beginPath();
    ctx.moveTo(s * 0.48, -s * 0.2);
    ctx.lineTo(s * 1.15, -s * 0.3);
    ctx.lineTo(s * 1.15, s * 0.02);
    ctx.lineTo(s * 0.48, -s * 0.16);
    ctx.fill();
    ctx.restore();
  }
  rect(ctx, -s * 0.497, -s * (fast ? 0.225 : 0.245), s * 0.026, s * 0.042, '#ff4a3d', s * 0.008);
  const r = s * (fast ? 0.088 : 0.092);
  for (const wx of [-0.305, 0.315]) {
    circle(ctx, wx * s, -r * 0.98, r * 1.2, shade(c, -0.68));
    circle(ctx, wx * s, -r, r, '#1d1c26', '#0c0b12', lw);
    circle(ctx, wx * s, -r, r * 0.68, '#5d6377');
    circle(ctx, wx * s, -r, r * 0.62, '#d3d8e2');
    ctx.save();
    ctx.translate(wx * s, -r);
    ctx.rotate(spin);
    for (let i = 0; i < 5; i++) {
      ctx.rotate(TAU / 5);
      polygon(ctx, [[-r * 0.1, -r * 0.14], [-r * 0.2, -r * 0.56], [r * 0.2, -r * 0.56], [r * 0.1, -r * 0.14]], '#3a3f50');
    }
    ctx.restore();
    circle(ctx, wx * s, -r, r * 0.15, '#aab1c0', '#5d6377', lw);
    ctx.beginPath();
    ctx.arc(wx * s, -r, r * 0.86, lx > 0 ? Math.PI * 1.1 : Math.PI * 1.55, lx > 0 ? Math.PI * 1.45 : Math.PI * 1.9);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = r * 0.12;
    ctx.stroke();
  }
}
function niceHouse(ctx: C, s: number, wc: string, rc: string, t: number, o: Opts) {
  const lx = leftLit(o);
  const lit = !!o.night || !!o.lit;
  const wood = isColor(o.door) ? String(o.door) : '#b5483a';
  ellipse(ctx, lx * s * 0.04, 0, s * 0.56, s * 0.04, 'rgba(16,10,34,0.28)');
  const cx2 = s * 0.2;
  slab(ctx, cx2, -s * 0.98, s * 0.09, s * 0.3, '#a65a45', 0, lx);
  slab(ctx, cx2 - s * 0.012, -s * 1.0, s * 0.114, s * 0.03, '#c9785e', s * 0.006, lx);
  if (o.smoke !== false) for (let i = 0; i < 4; i++) {
    const k = (t * 0.22 + i / 4) % 1;
    circle(ctx, cx2 + s * 0.045 + Math.sin(k * 5 + i) * s * 0.03 + k * s * 0.08, -s * (1.03 + k * 0.32), s * (0.022 + k * 0.05), `rgba(255,255,255,${0.5 * (1 - k)})`);
  }
  wallArt(ctx, -s * 0.42, -s * 0.5, s * 0.84, s * 0.5, { kind: 'plaster', color: wc, light: o.light });
  ctx.strokeStyle = shade(wc, -0.45);
  ctx.lineWidth = Math.max(1, s * 0.003);
  ctx.strokeRect(-s * 0.42, -s * 0.5, s * 0.84, s * 0.5);
  wallArt(ctx, -s * 0.42, -s * 0.065, s * 0.84, s * 0.065, { kind: 'stone', color: '#a39a94', unit: s * 0.03, light: o.light });
  const roof = () => {
    ctx.beginPath();
    ctx.moveTo(-s * 0.52, -s * 0.46);
    ctx.quadraticCurveTo(-s * 0.24, -s * 0.62, -s * 0.2, -s * 0.88);
    ctx.lineTo(s * 0.2, -s * 0.88);
    ctx.quadraticCurveTo(s * 0.24, -s * 0.62, s * 0.52, -s * 0.46);
    ctx.closePath();
  };
  roof();
  ctx.fillStyle = tinted(ctx, -s * 0.5, s * 0.5, -s * 0.88, -s * 0.46, rc, lx, 1.2);
  ctx.fill();
  ctx.save();
  ctx.clip();
  for (let r = 0; r < 9; r++) for (let q = -11; q < 12; q++) {
    const v = rand(r * 7.3 + q * 3.1);
    ctx.beginPath();
    ctx.arc(q * s * 0.05 + (r % 2 ? s * 0.025 : 0), -s * (0.88 - r * 0.052), s * 0.027, 0, Math.PI);
    ctx.strokeStyle = alpha(shade(rc, v > 0.5 ? 0.2 : -0.35), 0.55);
    ctx.lineWidth = Math.max(1, s * 0.0045);
    ctx.stroke();
  }
  ctx.restore();
  roof();
  ctx.strokeStyle = shade(rc, -0.5);
  ctx.lineWidth = Math.max(1, s * 0.004);
  ctx.stroke();
  ctx.fillStyle = 'rgba(24,8,34,0.22)';
  ctx.fillRect(-s * 0.42, -s * 0.462, s * 0.84, s * 0.03);
  slab(ctx, -s * 0.09, -s * 0.8, s * 0.18, s * 0.2, wc, 0, lx);
  ctx.beginPath();
  ctx.moveTo(-s * 0.125, -s * 0.79);
  ctx.lineTo(0, -s * 0.93);
  ctx.lineTo(s * 0.125, -s * 0.79);
  ctx.closePath();
  ctx.fillStyle = shade(rc, -0.1);
  ctx.fill();
  const w = { lit, time: 'day', frame: '#fffaf0', sill: false, glowAlpha: 0.3 };
  paneArt(ctx, -s * 0.052, -s * 0.755, s * 0.104, s * 0.115, w);
  for (const e of [-1, 1]) {
    paneArt(ctx, e * s * 0.265 - s * 0.075, -s * 0.37, s * 0.15, s * 0.17, w);
    for (const q of [-1, 1]) slab(ctx, e * s * 0.265 + q * s * 0.112 - s * 0.022, -s * 0.38, s * 0.044, s * 0.19, shade(wood, -0.05), s * 0.004, lx);
    slab(ctx, e * s * 0.265 - s * 0.09, -s * 0.18, s * 0.18, s * 0.032, '#8a5638', s * 0.006, lx);
    for (let i = 0; i < 6; i++) circle(ctx, e * s * 0.265 - s * 0.075 + i * s * 0.03, -s * (0.19 + (i % 2) * 0.01), s * 0.014, ['#ff7a9a', '#ffd34d', '#ffffff'][i % 3]);
  }
  doorPaint(ctx, 0, 0, s * 0.15, s * 0.3, { color: wood, lit, window: true, light: o.light });
  slab(ctx, -s * 0.12, -s * 0.36, s * 0.24, s * 0.03, shade(rc, 0.08), s * 0.006, lx);
  slab(ctx, -s * 0.13, -s * 0.02, s * 0.26, s * 0.025, '#cfc6ba', s * 0.006, lx);
}
function hullPath(s: number, pts: number[][]): Path2D {
  const p = new Path2D();
  p.moveTo(pts[0][0] * s, pts[0][1] * s);
  for (let i = 1; i < pts.length; i++) {
    const q = pts[i].map((v) => v * s);
    if (q.length === 2) p.lineTo(q[0], q[1]);
    else if (q.length === 4) p.quadraticCurveTo(q[0], q[1], q[2], q[3]);
    else p.bezierCurveTo(q[0], q[1], q[2], q[3], q[4], q[5]);
  }
  p.closePath();
  return p;
}
function tire(ctx: C, x: number, r: number, spin: number, lw: number, arch: string, hub = '#d3d8e2') {
  circle(ctx, x, -r * 0.98, r * 1.2, arch);
  circle(ctx, x, -r, r, '#1d1c26', '#0c0b12', lw);
  circle(ctx, x, -r, r * 0.68, shade(hub, -0.55));
  circle(ctx, x, -r, r * 0.61, hub);
  ctx.save();
  ctx.translate(x, -r);
  ctx.rotate(spin);
  for (let i = 0; i < 6; i++) {
    ctx.rotate(TAU / 6);
    circle(ctx, 0, -r * 0.4, r * 0.09, shade(hub, -0.6));
  }
  ctx.restore();
  circle(ctx, x, -r, r * 0.2, shade(hub, -0.18), shade(hub, -0.55), lw);
  ctx.beginPath();
  ctx.arc(x, -r, r * 0.86, Math.PI * 1.1, Math.PI * 1.45);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = r * 0.12;
  ctx.stroke();
}
function hullOf(ctx: C, s: number, p: Path2D, c: string, top: number, sill = 0.1) {
  const lw = Math.max(1, s * 0.0035);
  const g = ctx.createLinearGradient(0, -s * top, 0, -s * 0.07);
  g.addColorStop(0, shade(c, 0.24));
  g.addColorStop(0.16, shade(c, 0.06));
  g.addColorStop(0.5, c);
  g.addColorStop(1, shade(c, -0.3));
  ctx.fillStyle = g;
  ctx.fill(p);
  clipFill(ctx, p, () => {
    rect(ctx, -s * 0.55, -s * (top - 0.018), s * 1.1, s * 0.012, 'rgba(255,255,255,0.35)');
    rect(ctx, -s * 0.55, -s * sill, s * 1.1, s * 0.05, shade(c, -0.6));
  });
  ctx.strokeStyle = shade(c, -0.5);
  ctx.lineWidth = lw;
  ctx.lineJoin = 'round';
  ctx.stroke(p);
}
function glassOf(ctx: C, s: number, p: Path2D, top: number, bottom: number, night: boolean, inside?: () => void) {
  const q = ctx.createLinearGradient(0, -s * top, 0, -s * bottom);
  q.addColorStop(0, night ? '#ffdf9a' : '#2b3a58');
  q.addColorStop(1, night ? '#d19a52' : '#86b9da');
  ctx.fillStyle = q;
  ctx.fill(p);
  clipFill(ctx, p, () => {
    inside?.();
    for (let i = -3; i < 4; i++) polygon(ctx, [[s * (i * 0.21 + 0.06), -s * (top + 0.02)], [s * (i * 0.21 + 0.1), -s * (top + 0.02)], [s * (i * 0.21 + 0.03), -s * (bottom - 0.02)], [s * (i * 0.21 - 0.01), -s * (bottom - 0.02)]], 'rgba(255,255,255,0.16)');
  });
  ctx.strokeStyle = 'rgba(16,18,34,0.55)';
  ctx.lineWidth = Math.max(1, s * 0.004);
  ctx.stroke(p);
}
function lampsOf(ctx: C, s: number, front: P, back: P, night: boolean) {
  rect(ctx, s * back[0], -s * back[1], s * 0.022, s * 0.05, '#ff4a3d', s * 0.008);
  ellipse(ctx, s * front[0], -s * front[1], s * 0.018, s * 0.026, '#fff6cf', 0, 'rgba(40,30,20,0.5)', Math.max(1, s * 0.003));
  if (!night) return;
  halo(ctx, s * front[0], -s * front[1], s * 0.2, '#ffe9a8', 0.7);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const b = ctx.createLinearGradient(s * front[0], 0, s * (front[0] + 0.68), 0);
  b.addColorStop(0, 'rgba(255,232,160,0.5)');
  b.addColorStop(1, 'rgba(255,232,160,0)');
  ctx.fillStyle = b;
  ctx.fill(pLine([[s * front[0], -s * (front[1] + 0.02)], [s * (front[0] + 0.68), -s * (front[1] + 0.12)], [s * (front[0] + 0.68), s * 0.02], [s * front[0], -s * (front[1] - 0.02)]], true));
  ctx.restore();
}
function riderHead(ctx: C, x: number, y: number, r: number, i: number) {
  rect(ctx, x - r * 1.25, y + r * 0.75, r * 2.5, r * 2, ['#e0705a', '#4f8fc0', '#e8b84a', '#6aa86a', '#9a6fb8', '#e08a4a'][i % 6], r * 0.7);
  circle(ctx, x, y, r, SKINS[(i * 2 + 1) % SKINS.length]);
  ctx.beginPath();
  ctx.arc(x, y - r * 0.12, r * 1.06, Math.PI * 0.98, TAU * 1.01);
  ctx.fillStyle = HAIRS[i % HAIRS.length];
  ctx.fill();
}
function blueLight(ctx: C, s: number, x: number, y: number, t: number, both = false) {
  const on = Math.floor(t * 6) % 2 === 0;
  rect(ctx, s * (x - 0.055), -s * (y + 0.012), s * 0.11, s * 0.014, '#3a3d48', s * 0.004);
  rect(ctx, s * (x - 0.048), -s * (y + 0.04), s * 0.044, s * 0.03, both ? (on ? '#ff5148' : '#8a1f1c') : on ? '#6fb4ff' : '#2458c4', s * 0.01);
  rect(ctx, s * (x + 0.004), -s * (y + 0.04), s * 0.044, s * 0.03, on ? '#2458c4' : '#6fb4ff', s * 0.01);
  halo(ctx, s * (x + (on ? -0.026 : 0.026)), -s * (y + 0.028), s * 0.17, on && both ? '#ff6a5a' : '#6fb4ff', 0.6);
}
function modernBus(ctx: C, s: number, c: string, t: number, spin: number, o: Opts, school: boolean) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0035);
  rect(ctx, -s * 0.3, -s * 0.468, s * 0.24, s * 0.045, shade(c, -0.2), s * 0.014);
  rect(ctx, s * 0.08, -s * 0.46, s * 0.14, s * 0.035, shade(c, -0.2), s * 0.012);
  const p = hullPath(s, [[-0.49, -0.1], [-0.5, -0.38], [-0.498, -0.436, -0.455, -0.44], [0.4, -0.44], [0.462, -0.44, 0.474, -0.385], [0.496, -0.25], [0.502, -0.12], [0.5, -0.08, 0.47, -0.08], [-0.465, -0.08], [-0.488, -0.08, -0.49, -0.1]]);
  hullOf(ctx, s, p, c, 0.44);
  clipFill(ctx, p, () => {
    if (school) {
      for (const y of [0.235, 0.2, 0.155]) rect(ctx, -s * 0.52, -s * y, s * 1.04, s * 0.011, '#26242e');
    } else {
      rect(ctx, -s * 0.52, -s * 0.222, s * 1.04, s * 0.055, shade(c, -0.26));
      rect(ctx, -s * 0.52, -s * 0.232, s * 1.04, s * 0.01, 'rgba(255,255,255,0.75)');
    }
  });
  const win = new Path2D();
  win.roundRect(-s * 0.468, -s * 0.402, s * 0.79, s * 0.142, s * 0.018);
  glassOf(ctx, s, win, 0.402, 0.26, night, () => {
    if (o.passengers !== false) for (let i = 0; i < 6; i++) if (rand(i * 3.7) > 0.25) riderHead(ctx, s * (-0.4 + i * 0.131), -s * 0.318, s * 0.026, i);
    for (let i = 1; i < 6; i++) rect(ctx, s * (-0.468 + i * 0.1317) - s * 0.005, -s * 0.41, s * 0.01, s * 0.16, shade(c, -0.5));
  });
  const front = hullPath(s, [[0.45, -0.4], [0.468, -0.385], [0.49, -0.262], [0.45, -0.262]]);
  glassOf(ctx, s, front, 0.4, 0.262, night);
  for (const dx of [0.34, 0.39]) {
    const d = new Path2D();
    d.roundRect(s * dx, -s * 0.402, s * 0.046, s * 0.285, s * 0.008);
    glassOf(ctx, s, d, 0.402, 0.117, night);
  }
  const label = typeof o.label === 'string' ? o.label : school ? 'SCHOOL BUS' : '';
  if (label) text(ctx, label, -s * 0.08, -s * (school ? 0.178 : 0.195), { size: s * (school ? 0.028 : 0.04), color: school ? '#26242e' : '#ffffff', weight: 800, font: 'display', align: 'center', maxWidth: s * 0.5 });
  lampsOf(ctx, s, [0.482, 0.165], [-0.499, 0.2], night);
  for (const x of [-0.31, 0.235]) tire(ctx, x * s, s * 0.076, spin, lw, shade(c, -0.68));
  if (school) blueLight(ctx, s, 0.36, 0.44, t * 0.4, true);
}
function modernVan(ctx: C, s: number, c: string, t: number, spin: number, o: Opts, amb: boolean) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0035);
  const p = hullPath(s, [[-0.485, -0.1], [-0.495, -0.44], [-0.493, -0.502, -0.435, -0.506], [0.08, -0.506], [0.185, -0.503, 0.245, -0.43], [0.335, -0.312], [0.43, -0.288, 0.475, -0.25], [0.508, -0.21, 0.5, -0.12], [0.498, -0.082, 0.46, -0.082], [-0.455, -0.082], [-0.483, -0.082, -0.485, -0.1]]);
  hullOf(ctx, s, p, c, 0.506);
  clipFill(ctx, p, () => {
    if (amb) {
      rect(ctx, -s * 0.52, -s * 0.262, s * 1.04, s * 0.05, '#e0463e');
      for (let i = 0; i < 22; i++) if (i % 2) rect(ctx, s * (-0.52 + i * 0.048), -s * 0.262, s * 0.048, s * 0.025, '#ffd23f');
    }
    ctx.strokeStyle = alpha(shade(c, -0.5), 0.55);
    ctx.lineWidth = lw;
    for (const x of [0.035, -0.235]) {
      ctx.beginPath();
      ctx.moveTo(s * x, -s * 0.48);
      ctx.lineTo(s * x, -s * 0.1);
      ctx.stroke();
    }
    rect(ctx, -s * 0.23, -s * 0.275, s * 0.25, s * 0.008, alpha(shade(c, -0.5), 0.4));
  });
  const door = hullPath(s, [[0.055, -0.462], [0.115, -0.462], [0.172, -0.458, 0.208, -0.408], [0.282, -0.308], [0.055, -0.308]]);
  glassOf(ctx, s, door, 0.462, 0.308, night, () => riderHead(ctx, s * 0.13, -s * 0.36, s * 0.036, 2));
  if (amb) {
    circle(ctx, -s * 0.1, -s * 0.375, s * 0.062, '#ffffff', '#e0463e', s * 0.01);
    rect(ctx, -s * 0.113, -s * 0.415, s * 0.026, s * 0.08, '#e0463e', s * 0.004);
    rect(ctx, -s * 0.14, -s * 0.388, s * 0.08, s * 0.026, '#e0463e', s * 0.004);
    text(ctx, 'AMBULANCE', -s * 0.355, -s * 0.37, { size: s * 0.034, color: '#c5332c', weight: 800, font: 'display', align: 'center', maxWidth: s * 0.22 });
    blueLight(ctx, s, -0.02, 0.506, t);
  } else if (typeof o.label === 'string') text(ctx, o.label, -s * 0.23, -s * 0.36, { size: s * 0.075, color: luma(c) > 0.62 ? shade(c, -0.7) : '#ffffff', weight: 800, font: 'display', align: 'center', maxWidth: s * 0.46 });
  else {
    const w = new Path2D();
    w.roundRect(-s * 0.215, -s * 0.462, s * 0.23, s * 0.154, s * 0.014);
    glassOf(ctx, s, w, 0.462, 0.308, night);
  }
  rect(ctx, s * 0.062, -s * 0.272, s * 0.045, s * 0.012, shade(c, -0.5), s * 0.005);
  rect(ctx, s * 0.44, -s * 0.125, s * 0.07, s * 0.03, '#3a3d48', s * 0.01);
  lampsOf(ctx, s, [0.468, 0.21], [-0.496, 0.24], night);
  for (const x of [-0.305, 0.315]) tire(ctx, x * s, s * 0.09, spin, lw, shade(c, -0.68));
}
function modernTruck(ctx: C, s: number, c: string, t: number, spin: number, o: Opts, fire: boolean) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0035);
  rect(ctx, -s * 0.49, -s * 0.145, s * 0.9, s * 0.045, '#33343f', s * 0.008);
  const box = new Path2D();
  const top = fire ? 0.43 : 0.6;
  const boxC = fire ? c : isColor(o.cargo) ? String(o.cargo) : '#ece7dc';
  box.roundRect(-s * 0.5, -s * top, s * 0.675, s * (top - 0.135), s * 0.014);
  hullOf(ctx, s, box, boxC, top, 0.145);
  clipFill(ctx, box, () => {
    if (fire) {
      rect(ctx, -s * 0.52, -s * 0.2, s * 0.8, s * 0.03, '#ffffff');
      for (let i = 0; i < 3; i++) {
        rect(ctx, s * (-0.475 + i * 0.216), -s * 0.39, s * 0.195, s * 0.165, '#c9ced8', s * 0.008, 'rgba(40,10,10,0.5)', lw);
        for (let j = 0; j < 6; j++) rect(ctx, s * (-0.472 + i * 0.216), -s * (0.375 - j * 0.026), s * 0.189, s * 0.006, 'rgba(60,66,84,0.35)');
      }
    } else for (let i = 1; i < 9; i++) rect(ctx, s * (-0.5 + i * 0.075), -s * top, s * 0.005, s * top, 'rgba(40,40,60,0.1)');
  });
  if (!fire && typeof o.label === 'string') text(ctx, o.label, -s * 0.163, -s * 0.365, { size: s * 0.095, color: isColor(o.textColor) ? String(o.textColor) : c, weight: 800, font: 'display', align: 'center', maxWidth: s * 0.58 });
  if (fire) {
    for (let i = 0; i < 10; i++) rect(ctx, s * (-0.47 + i * 0.066), -s * 0.487, s * 0.009, s * 0.034, '#aeb5c4');
    rect(ctx, -s * 0.49, -s * 0.495, s * 0.68, s * 0.011, '#dfe4ec', s * 0.004);
    rect(ctx, -s * 0.49, -s * 0.46, s * 0.68, s * 0.011, '#dfe4ec', s * 0.004);
  }
  const cab = hullPath(s, [[0.195, -0.1], [0.195, -0.43], [0.195, -0.472, 0.235, -0.474], [0.335, -0.474], [0.385, -0.472, 0.402, -0.425], [0.442, -0.3], [0.492, -0.29, 0.5, -0.245], [0.506, -0.11], [0.5, -0.085, 0.485, -0.085], [0.21, -0.085], [0.195, -0.085, 0.195, -0.1]]);
  hullOf(ctx, s, cab, c, 0.474);
  if (fire) clipFill(ctx, cab, () => rect(ctx, 0, -s * 0.2, s * 0.6, s * 0.03, '#ffffff'));
  const g = hullPath(s, [[0.255, -0.436], [0.33, -0.436], [0.36, -0.434, 0.372, -0.402], [0.404, -0.304], [0.255, -0.304]]);
  glassOf(ctx, s, g, 0.436, 0.304, night, () => riderHead(ctx, s * 0.315, -s * 0.355, s * 0.034, fire ? 4 : 1));
  rect(ctx, s * 0.262, -s * 0.262, s * 0.042, s * 0.012, shade(c, -0.5), s * 0.005);
  line(ctx, s * 0.235, -s * 0.44, s * 0.235, -s * 0.11, alpha(shade(c, -0.5), 0.5), lw);
  rect(ctx, s * 0.44, -s * 0.13, s * 0.075, s * 0.035, '#3a3d48', s * 0.01);
  if (fire) blueLight(ctx, s, 0.29, 0.474, t);
  lampsOf(ctx, s, [0.486, 0.205], [-0.505, 0.2], night);
  for (const x of [-0.375, -0.185, 0.345]) tire(ctx, x * s, s * 0.084, spin, lw, '#24232d', fire ? '#e6e9ef' : '#d3d8e2');
}
function modernPickup(ctx: C, s: number, c: string, spin: number, o: Opts) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0035);
  const p = hullPath(s, [[-0.49, -0.13], [-0.498, -0.29], [-0.492, -0.302, -0.48, -0.302], [-0.135, -0.302], [-0.115, -0.44], [-0.108, -0.468, -0.075, -0.47], [0.085, -0.47], [0.125, -0.468, 0.15, -0.44], [0.24, -0.315], [0.4, -0.3, 0.465, -0.265], [0.5, -0.24, 0.5, -0.14], [0.498, -0.105, 0.465, -0.105], [-0.46, -0.105], [-0.487, -0.105, -0.49, -0.13]]);
  hullOf(ctx, s, p, c, 0.47, 0.13);
  rect(ctx, -s * 0.49, -s * 0.312, s * 0.35, s * 0.016, shade(c, -0.45), s * 0.006);
  const g = hullPath(s, [[-0.083, -0.434], [-0.07, -0.442], [0.08, -0.442], [0.108, -0.44, 0.124, -0.418], [0.195, -0.318], [-0.1, -0.318]]);
  glassOf(ctx, s, g, 0.442, 0.318, night, () => {
    riderHead(ctx, s * 0.075, -s * 0.362, s * 0.034, 3);
    rect(ctx, s * 0.0, -s * 0.46, s * 0.012, s * 0.16, shade(c, -0.4));
  });
  line(ctx, -s * 0.115, -s * 0.3, -s * 0.115, -s * 0.13, alpha(shade(c, -0.5), 0.55), lw);
  line(ctx, s * 0.19, -s * 0.31, s * 0.18, -s * 0.13, alpha(shade(c, -0.5), 0.55), lw);
  rect(ctx, -s * 0.09, -s * 0.262, s * 0.045, s * 0.012, shade(c, -0.5), s * 0.005);
  if (typeof o.label === 'string') text(ctx, o.label, -s * 0.31, -s * 0.24, { size: s * 0.05, color: '#ffffff', weight: 800, font: 'display', align: 'center', maxWidth: s * 0.3 });
  rect(ctx, s * 0.44, -s * 0.15, s * 0.07, s * 0.034, '#3a3d48', s * 0.01);
  lampsOf(ctx, s, [0.468, 0.225], [-0.5, 0.27], night);
  for (const x of [-0.3, 0.315]) tire(ctx, x * s, s * 0.102, spin, lw, shade(c, -0.68));
}
function steamTrain(ctx: C, s: number, c: string, t: number, spin: number, o: Opts) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0035);
  const cars = Math.max(0, Math.round(num(o.cars, 2)));
  const dark = '#2c2d3a';
  for (let i = cars; i >= 1; i--) {
    ctx.save();
    ctx.translate(-i * s * 1.05, 0);
    rect(ctx, s * 0.48, -s * 0.15, s * 0.1, s * 0.03, dark);
    rect(ctx, -s * 0.48, -s * 0.15, s * 0.96, s * 0.04, dark, s * 0.008);
    const p = new Path2D();
    p.roundRect(-s * 0.5, -s * 0.54, s, s * 0.4, s * 0.02);
    hullOf(ctx, s, p, c, 0.54, 0.16);
    const roof = hullPath(s, [[-0.52, -0.53], [-0.5, -0.585, -0.44, -0.59], [0.44, -0.59], [0.5, -0.585, 0.52, -0.53]]);
    hullOf(ctx, s, roof, dark, 0.59, 0);
    clipFill(ctx, p, () => {
      rect(ctx, -s * 0.52, -s * 0.285, s * 1.04, s * 0.012, '#ffd98a');
      rect(ctx, -s * 0.52, -s * 0.2, s * 1.04, s * 0.008, '#ffd98a');
    });
    for (let w = 0; w < 5; w++) {
      const g = new Path2D();
      g.roundRect(s * (-0.445 + w * 0.183), -s * 0.475, s * 0.142, s * 0.15, s * 0.02);
      glassOf(ctx, s, g, 0.475, 0.325, night, () => {
        if (rand(w * 5.1 + i) > 0.4) riderHead(ctx, s * (-0.374 + w * 0.183), -s * 0.385, s * 0.032, w + i);
      });
    }
    for (const x of [-0.36, -0.2, 0.2, 0.36]) tire(ctx, x * s, s * 0.066, spin, lw, '#1c1b25', '#b9604a');
    ctx.restore();
  }
  for (let i = 0; i < 6; i++) {
    const k = (t * 0.55 + i / 6) % 1;
    circle(ctx, s * 0.335 - k * s * 0.75 + Math.sin(i * 3 + k * 4) * s * 0.03, -s * (0.76 + k * 0.32), s * (0.04 + k * 0.11), 'rgba(250,250,255,' + (0.75 * (1 - k)).toFixed(3) + ')');
  }
  rect(ctx, -s * 0.5, -s * 0.17, s * 1.0, s * 0.05, dark, s * 0.01);
  const boiler = new Path2D();
  boiler.roundRect(-s * 0.16, -s * 0.47, s * 0.63, s * 0.27, s * 0.05);
  hullOf(ctx, s, boiler, dark, 0.47, 0);
  clipFill(ctx, boiler, () => {
    rect(ctx, -s * 0.2, -s * 0.445, s * 0.7, s * 0.028, 'rgba(255,255,255,0.22)');
    for (const x of [-0.02, 0.13, 0.28]) rect(ctx, s * x, -s * 0.48, s * 0.014, s * 0.3, '#d9a441');
  });
  const chim = hullPath(s, [[0.3, -0.45], [0.305, -0.62], [0.28, -0.7], [0.39, -0.7], [0.365, -0.62], [0.37, -0.45]]);
  hullOf(ctx, s, chim, dark, 0.7, 0);
  rect(ctx, s * 0.272, -s * 0.715, s * 0.126, s * 0.024, '#d9a441', s * 0.008);
  const dome = hullPath(s, [[0.05, -0.455], [0.05, -0.55, 0.11, -0.55], [0.17, -0.55, 0.17, -0.455]]);
  hullOf(ctx, s, dome, '#d9a441', 0.55, 0);
  const cab = new Path2D();
  cab.roundRect(-s * 0.48, -s * 0.64, s * 0.36, s * 0.49, s * 0.014);
  hullOf(ctx, s, cab, c, 0.64, 0.17);
  clipFill(ctx, cab, () => {
    rect(ctx, -s * 0.5, -s * 0.36, s * 0.4, s * 0.012, '#ffd98a');
    rect(ctx, -s * 0.5, -s * 0.22, s * 0.4, s * 0.008, '#ffd98a');
  });
  const roof = hullPath(s, [[-0.53, -0.63], [-0.5, -0.69, -0.44, -0.695], [-0.15, -0.695], [-0.1, -0.69, -0.075, -0.63]]);
  hullOf(ctx, s, roof, dark, 0.695, 0);
  const w = new Path2D();
  w.roundRect(-s * 0.42, -s * 0.585, s * 0.23, s * 0.18, s * 0.03);
  glassOf(ctx, s, w, 0.585, 0.405, night, () => riderHead(ctx, -s * 0.29, -s * 0.475, s * 0.045, 0));
  circle(ctx, s * 0.475, -s * 0.335, s * 0.085, '#3b3d4d', '#15141d', lw);
  circle(ctx, s * 0.49, -s * 0.335, s * 0.045, '#d9a441');
  const plow = hullPath(s, [[0.47, -0.16], [0.52, -0.15], [0.62, -0.012], [0.44, -0.012]]);
  hullOf(ctx, s, plow, '#b23a30', 0.16, 0);
  for (let i = 0; i < 4; i++) line(ctx, s * (0.485 + i * 0.01), -s * 0.15, s * (0.47 + i * 0.04), -s * 0.02, 'rgba(30,10,10,0.45)', lw * 1.4);
  lampsOf(ctx, s, [0.5, 0.505], [-0.5, 0.2], night);
  rect(ctx, s * 0.45, -s * 0.53, s * 0.05, s * 0.05, '#d9a441', s * 0.01);
  for (const x of [-0.35, -0.12, 0.11]) tire(ctx, x * s, s * 0.112, spin, lw, '#15141d', '#c8503c');
  tire(ctx, s * 0.34, s * 0.07, spin * 1.6, lw, '#15141d', '#c8503c');
  const rx = Math.cos(spin) * s * 0.05;
  const ry = Math.sin(spin) * s * 0.05;
  line(ctx, -s * 0.35 + rx, -s * 0.112 + ry, s * 0.11 + rx, -s * 0.112 + ry, '#dfe4ec', s * 0.024);
  line(ctx, s * 0.11 + rx, -s * 0.112 + ry, s * 0.36, -s * 0.15, '#c3cad6', s * 0.018);
  for (const x of [-0.35, -0.12, 0.11]) circle(ctx, x * s + rx, -s * 0.112 + ry, s * 0.017, '#8a92a4');
}
function modernMoto(ctx: C, s: number, c: string, spin: number, o: Opts) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0045);
  const steel = '#9aa3b4';
  line(ctx, -s * 0.3, -s * 0.16, -s * 0.03, -s * 0.24, '#4a4e5e', s * 0.035);
  for (const x of [-0.31, 0.33]) {
    circle(ctx, x * s, -s * 0.16, s * 0.16, '#1d1c26', '#0c0b12', lw);
    circle(ctx, x * s, -s * 0.16, s * 0.108, '#5d6377');
    circle(ctx, x * s, -s * 0.16, s * 0.1, '#e4e8ef');
    circle(ctx, x * s, -s * 0.16, s * 0.088, '#343746');
    for (let i = 0; i < 9; i++) line(ctx, x * s, -s * 0.16, x * s + Math.cos(spin + (i * TAU) / 9) * s * 0.092, -s * 0.16 + Math.sin(spin + (i * TAU) / 9) * s * 0.092, '#cfd5e0', lw);
    circle(ctx, x * s, -s * 0.16, s * 0.026, steel, '#4a4e5e', lw);
  }
  line(ctx, s * 0.33, -s * 0.16, s * 0.215, -s * 0.5, '#c3cad6', s * 0.028);
  line(ctx, -s * 0.34, -s * 0.1, s * 0.06, -s * 0.13, '#c3cad6', s * 0.032);
  const eng = new Path2D();
  eng.roundRect(-s * 0.12, -s * 0.31, s * 0.23, s * 0.17, s * 0.03);
  hullOf(ctx, s, eng, '#6b7284', 0.31, 0);
  for (let i = 0; i < 4; i++) rect(ctx, -s * 0.1, -s * (0.285 - i * 0.026), s * 0.12, s * 0.01, 'rgba(20,20,30,0.45)');
  circle(ctx, s * 0.055, -s * 0.215, s * 0.045, '#c3cad6', '#4a4e5e', lw);
  const seat = hullPath(s, [[-0.36, -0.44], [-0.33, -0.47, -0.2, -0.43], [-0.1, -0.39, -0.02, -0.41], [-0.03, -0.35], [-0.2, -0.33, -0.3, -0.37]]);
  hullOf(ctx, s, seat, '#2c2a36', 0.46, 0);
  const tank = hullPath(s, [[-0.06, -0.35], [-0.04, -0.47, 0.08, -0.485], [0.19, -0.49, 0.205, -0.42], [0.18, -0.34, 0.08, -0.32]]);
  hullOf(ctx, s, tank, c, 0.49, 0);
  clipFill(ctx, tank, () => ellipse(ctx, s * 0.07, -s * 0.455, s * 0.09, s * 0.016, 'rgba(255,255,255,0.45)', -0.08));
  const fender = hullPath(s, [[-0.46, -0.3], [-0.38, -0.4, -0.24, -0.36], [-0.17, -0.31], [-0.28, -0.35, -0.44, -0.27]]);
  hullOf(ctx, s, fender, c, 0.39, 0);
  line(ctx, s * 0.215, -s * 0.5, s * 0.13, -s * 0.565, '#2c2a36', s * 0.024);
  circle(ctx, s * 0.235, -s * 0.465, s * 0.042, '#3a3d48', '#15141d', lw);
  lampsOf(ctx, s, [0.268, 0.465], [-0.455, 0.34], night);
}
function sailBoat(ctx: C, s: number, t: number, c: string, sail: string) {
  const lw = Math.max(1, s * 0.006);
  line(ctx, 0, -s * 0.98, 0, -s * 0.16, '#5f4030', s * 0.024);
  line(ctx, 0, -s * 0.98, -s * 0.44, -s * 0.2, 'rgba(60,40,30,0.5)', lw);
  line(ctx, 0, -s * 0.98, s * 0.46, -s * 0.2, 'rgba(60,40,30,0.5)', lw);
  const puff = Math.sin(t * 1.4) * 0.03;
  const cloth = (p: Path2D, col: string, x0: number, x1: number) => {
    const g = ctx.createLinearGradient(x0 * s, 0, x1 * s, 0);
    g.addColorStop(0, shade(col, -0.16));
    g.addColorStop(0.5, shade(col, 0.1));
    g.addColorStop(1, shade(col, -0.08));
    ctx.fillStyle = g;
    ctx.fill(p);
    ctx.strokeStyle = shade(col, -0.42);
    ctx.lineWidth = lw;
    ctx.lineJoin = 'round';
    ctx.stroke(p);
  };
  const main = hullPath(s, [[0.022, -0.93], [0.34 + puff, -0.74, 0.44 + puff, -0.44, 0.38, -0.26], [0.2, -0.22, 0.022, -0.25]]);
  cloth(main, sail, 0, 0.42);
  clipFill(ctx, main, () => {
    for (let i = 1; i < 4; i++) line(ctx, 0, -s * (0.93 - i * 0.17), s * 0.5, -s * (0.88 - i * 0.17), 'rgba(60,50,80,0.14)', lw);
    rect(ctx, 0, -s * 0.44, s * 0.5, s * 0.055, c);
  });
  cloth(hullPath(s, [[-0.022, -0.88], [-0.13 - puff, -0.55, -0.34, -0.27], [-0.18, -0.25, -0.022, -0.29]]), shade(sail, -0.03), -0.34, 0);
  polygon(ctx, [[0, -s * 0.98], [s * 0.13, -s * (0.95 + puff)], [0, -s * 0.91]], c);
  const hull = hullPath(s, [[-0.46, -0.17], [-0.2, -0.13, 0.2, -0.13, 0.52, -0.2], [0.44, 0.0, 0.32, 0.06], [-0.32, 0.06], [-0.42, 0.0, -0.46, -0.17]]);
  const g = ctx.createLinearGradient(0, -s * 0.2, 0, s * 0.06);
  g.addColorStop(0, shade(c, 0.2));
  g.addColorStop(0.45, c);
  g.addColorStop(1, shade(c, -0.34));
  ctx.fillStyle = g;
  ctx.fill(hull);
  clipFill(ctx, hull, () => {
    ctx.strokeStyle = '#fff8ea';
    ctx.lineWidth = s * 0.03;
    ctx.beginPath();
    ctx.moveTo(-s * 0.48, -s * 0.13);
    ctx.quadraticCurveTo(0, -s * 0.075, s * 0.54, -s * 0.155);
    ctx.stroke();
    for (let i = 0; i < 2; i++) {
      ctx.strokeStyle = 'rgba(30,10,20,0.18)';
      ctx.lineWidth = lw;
      ctx.beginPath();
      ctx.moveTo(-s * 0.48, -s * (0.055 - i * 0.045));
      ctx.quadraticCurveTo(0, -s * (0.005 - i * 0.04), s * 0.54, -s * (0.08 - i * 0.045));
      ctx.stroke();
    }
  });
  ctx.strokeStyle = shade(c, -0.5);
  ctx.lineWidth = lw;
  ctx.stroke(hull);
  for (const x of [-0.22, 0, 0.22]) circle(ctx, x * s, -s * 0.045, s * 0.02, '#ffe2a0', shade(c, -0.5), lw);
  for (const e of [-1, 1]) {
    const k = 0.5 + 0.5 * Math.sin(t * 3 + e);
    ellipse(ctx, e * s * (0.36 + k * 0.05), s * 0.055, s * (0.13 + k * 0.03), s * 0.014, 'rgba(255,255,255,0.65)');
  }
  ellipse(ctx, 0, s * 0.07, s * 0.44, s * 0.016, 'rgba(255,255,255,0.35)');
}
function modernHeli(ctx: C, s: number, c: string, t: number, o: Opts) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0045);
  const steel = '#474b5c';
  ctx.translate(0, Math.sin(t * 2) * s * 0.02);
  for (const x of [-0.1, 0.12]) line(ctx, s * x, -s * 0.14, s * (x + 0.02), -s * 0.03, steel, s * 0.016);
  line(ctx, -s * 0.22, -s * 0.025, s * 0.26, -s * 0.025, steel, s * 0.022);
  line(ctx, s * 0.26, -s * 0.025, s * 0.3, -s * 0.055, steel, s * 0.022);
  const tail = hullPath(s, [[-0.1, -0.33], [-0.5, -0.315], [-0.57, -0.44], [-0.62, -0.44], [-0.585, -0.27], [-0.1, -0.2]]);
  hullOf(ctx, s, tail, c, 0.44, 0);
  const body = hullPath(s, [[-0.2, -0.25], [-0.2, -0.4, -0.02, -0.41], [0.1, -0.415], [0.27, -0.4, 0.33, -0.24], [0.335, -0.12, 0.17, -0.11], [-0.03, -0.105], [-0.18, -0.11, -0.2, -0.25]]);
  hullOf(ctx, s, body, c, 0.415, 0);
  clipFill(ctx, body, () => {
    rect(ctx, -s * 0.3, -s * 0.205, s * 0.8, s * 0.03, 'rgba(255,255,255,0.85)');
    rect(ctx, -s * 0.3, -s * 0.135, s * 0.8, s * 0.05, shade(c, -0.35));
  });
  glassOf(ctx, s, hullPath(s, [[0.095, -0.385], [0.24, -0.375, 0.295, -0.235], [0.095, -0.235]]), 0.385, 0.235, night, () => riderHead(ctx, s * 0.16, -s * 0.29, s * 0.036, 1));
  const w = new Path2D();
  w.roundRect(-s * 0.09, -s * 0.38, s * 0.15, s * 0.145, s * 0.03);
  glassOf(ctx, s, w, 0.38, 0.235, night);
  rect(ctx, -s * 0.075, -s * 0.45, s * 0.15, s * 0.045, shade(c, -0.25), s * 0.016);
  line(ctx, 0, -s * 0.44, 0, -s * 0.49, steel, s * 0.022);
  const bl = Math.cos(t * 40);
  ellipse(ctx, 0, -s * 0.495, s * 0.62, s * 0.026, 'rgba(70,76,98,0.22)');
  ellipse(ctx, 0, -s * 0.495, s * 0.57 * Math.abs(bl) + s * 0.06, s * 0.009, 'rgba(40,42,56,0.85)');
  circle(ctx, 0, -s * 0.495, s * 0.022, steel);
  circle(ctx, -s * 0.595, -s * 0.36, s * 0.085, 'rgba(70,76,98,0.22)');
  const a = t * 36;
  line(ctx, -s * 0.595 + Math.cos(a) * s * 0.08, -s * 0.36 + Math.sin(a) * s * 0.08, -s * 0.595 - Math.cos(a) * s * 0.08, -s * 0.36 - Math.sin(a) * s * 0.08, 'rgba(40,42,56,0.8)', s * 0.01);
  circle(ctx, -s * 0.595, -s * 0.36, s * 0.013, steel);
  if (night) halo(ctx, s * 0.31, -s * 0.16, s * 0.16, '#ffe9a8', 0.8);
  circle(ctx, s * 0.305, -s * 0.16, s * 0.016, '#fff6cf', 'rgba(40,30,20,0.5)', lw);
}
function modernTractor(ctx: C, s: number, c: string, t: number, spin: number, o: Opts) {
  const night = !!o.night;
  const lw = Math.max(1, s * 0.0045);
  const rim = '#f4c24a';
  rect(ctx, s * 0.262, -s * 0.61, s * 0.03, s * 0.2, '#474b5c', s * 0.008);
  rect(ctx, s * 0.252, -s * 0.63, s * 0.05, s * 0.025, '#33343f', s * 0.008);
  for (let i = 0; i < 4; i++) {
    const k = (t * 0.6 + i / 4) % 1;
    circle(ctx, s * (0.277 - k * 0.12), -s * (0.65 + k * 0.22), s * (0.02 + k * 0.05), 'rgba(150,154,166,' + (0.5 * (1 - k)).toFixed(3) + ')');
  }
  const hood = hullPath(s, [[-0.06, -0.2], [-0.06, -0.43], [0.36, -0.42], [0.47, -0.41, 0.48, -0.32], [0.49, -0.2], [0.47, -0.17, 0.44, -0.17], [-0.06, -0.17]]);
  hullOf(ctx, s, hood, c, 0.43, 0);
  clipFill(ctx, hood, () => {
    for (let i = 0; i < 6; i++) rect(ctx, s * (0.1 + i * 0.03), -s * 0.36, s * 0.014, s * 0.11, 'rgba(10,20,20,0.35)', s * 0.004);
    rect(ctx, -s * 0.1, -s * 0.225, s * 0.7, s * 0.02, rim);
  });
  glassOf(ctx, s, hullPath(s, [[-0.3, -0.74], [-0.04, -0.74], [0.0, -0.42], [-0.32, -0.42]]), 0.74, 0.42, night, () => riderHead(ctx, -s * 0.16, -s * 0.55, s * 0.058, 1));
  line(ctx, -s * 0.31, -s * 0.74, -s * 0.33, -s * 0.4, shade(c, -0.3), s * 0.022);
  line(ctx, -s * 0.035, -s * 0.74, s * 0.005, -s * 0.4, shade(c, -0.3), s * 0.022);
  const roof = hullPath(s, [[-0.37, -0.735], [-0.36, -0.79, -0.31, -0.795], [-0.02, -0.795], [0.03, -0.79, 0.04, -0.735]]);
  hullOf(ctx, s, roof, c, 0.795, 0);
  const arch = hullPath(s, [[-0.5, -0.3], [-0.47, -0.55, -0.22, -0.55], [0.02, -0.53, 0.04, -0.27], [-0.03, -0.27], [-0.06, -0.47, -0.23, -0.48], [-0.4, -0.47, -0.43, -0.3]]);
  hullOf(ctx, s, arch, c, 0.55, 0);
  lampsOf(ctx, s, [0.472, 0.33], [-0.5, 0.33], night);
  for (const [x, r] of [[-0.23, 0.225], [0.345, 0.125]]) {
    ctx.save();
    ctx.translate(x * s, -r * s);
    ctx.rotate(spin * (0.12 / r));
    for (let i = 0; i < 16; i++) {
      ctx.rotate(TAU / 16);
      rect(ctx, -s * 0.014, -r * s, s * 0.028, r * s * 0.2, '#15141d', s * 0.004);
    }
    ctx.restore();
    circle(ctx, x * s, -r * s, r * s * 0.94, '#24232d', '#0c0b12', lw);
    circle(ctx, x * s, -r * s, r * s * 0.58, shade(rim, -0.35));
    circle(ctx, x * s, -r * s, r * s * 0.52, rim);
    for (let i = 0; i < 6; i++) circle(ctx, x * s + Math.cos(spin * (0.12 / r) + (i * TAU) / 6) * r * s * 0.34, -r * s + Math.sin(spin * (0.12 / r) + (i * TAU) / 6) * r * s * 0.34, r * s * 0.055, shade(rim, -0.5));
    circle(ctx, x * s, -r * s, r * s * 0.16, shade(rim, 0.25), shade(rim, -0.5), lw);
  }
}
function prettyButterfly(ctx: C, s: number, t: number, c: string, ow: number) {
  const flap = 0.28 + 0.72 * Math.abs(Math.cos(t * 7));
  const tipC = shade(c, -0.55);
  for (const e of [-1, 1]) {
    ctx.save();
    ctx.scale(e * flap, 1);
    ctx.rotate(-0.08);
    const lower = new Path2D();
    lower.moveTo(s * 0.02, s * 0.02);
    lower.bezierCurveTo(s * 0.2, -s * 0.02, s * 0.38, s * 0.1, s * 0.32, s * 0.26);
    lower.bezierCurveTo(s * 0.28, s * 0.38, s * 0.1, s * 0.36, s * 0.02, s * 0.1);
    lower.closePath();
    const upper = new Path2D();
    upper.moveTo(s * 0.02, s * 0.02);
    upper.bezierCurveTo(s * 0.02, -s * 0.2, s * 0.22, -s * 0.46, s * 0.42, -s * 0.4);
    upper.bezierCurveTo(s * 0.52, -s * 0.34, s * 0.46, -s * 0.06, s * 0.3, s * 0.03);
    upper.bezierCurveTo(s * 0.2, s * 0.08, s * 0.08, s * 0.08, s * 0.02, s * 0.02);
    upper.closePath();
    for (const [p, cx, cy, r, col] of [[lower, 0.05, 0.08, 0.36, mix(c, '#ffd24a', 0.35)], [upper, 0.05, 0, 0.52, c]] as [Path2D, number, number, number, string][]) {
      const g = ctx.createRadialGradient(cx * s, cy * s, 0, cx * s, cy * s, r * s);
      g.addColorStop(0, shade(col, 0.35));
      g.addColorStop(0.62, col);
      g.addColorStop(0.82, shade(col, -0.18));
      g.addColorStop(0.9, tipC);
      g.addColorStop(1, tipC);
      ctx.fillStyle = g;
      ctx.fill(p);
      ctx.strokeStyle = tipC;
      ctx.lineWidth = ow * 1.6;
      ctx.lineJoin = 'round';
      ctx.stroke(p);
    }
    clipFill(ctx, upper, () => {
      for (const [x, y] of [[0.36, -0.3], [0.2, -0.12], [0.32, -0.04]]) line(ctx, s * 0.02, 0, s * x, s * y, alpha(tipC, 0.4), ow);
    });
    for (const [x, y, r] of [[0.41, -0.32, 0.026], [0.425, -0.24, 0.02], [0.4, -0.16, 0.016], [0.27, 0.26, 0.022], [0.2, 0.29, 0.016]]) circle(ctx, x * s, y * s, r * s, 'rgba(255,255,255,0.9)');
    ctx.restore();
  }
  for (const e of [-1, 1]) {
    ctx.strokeStyle = '#3a3040';
    ctx.lineWidth = ow * 1.2;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.16);
    ctx.quadraticCurveTo(e * s * 0.04, -s * 0.3, e * s * 0.11, -s * 0.33);
    ctx.stroke();
    circle(ctx, e * s * 0.11, -s * 0.33, s * 0.014, '#3a3040');
  }
  const b = pEll(0, s * 0.03, s * 0.032, s * 0.2);
  inkPath(ctx, b, '#4a3d50', -s * 0.18, s * 0.22, ow);
  circle(ctx, 0, -s * 0.17, s * 0.042, '#4a3d50');
}
function swimmer(ctx: C, kind: string, L: number, t: number, c: string, mood: string, talk: boolean, ow: number, spout: boolean) {
  const shark = kind === 'shark';
  const whale = kind === 'whale';
  const orca = kind === 'orca';
  const h = L * (whale ? 0.44 : orca ? 0.3 : 0.26);
  const sway = Math.sin(t * 4) * 0.16;
  const belly = orca ? '#ffffff' : shade(c, 0.78);
  ctx.save();
  ctx.translate(-L * 0.36, 0);
  ctx.rotate(sway * 0.6);
  const fluke = new Path2D();
  if (shark) {
    fluke.moveTo(L * 0.06, -h * 0.12);
    fluke.quadraticCurveTo(-L * 0.06, -h * 0.4, -L * 0.17, -h * 1.0);
    fluke.quadraticCurveTo(-L * 0.12, -h * 0.2, -L * 0.075, -h * 0.02);
    fluke.quadraticCurveTo(-L * 0.1, h * 0.2, -L * 0.13, h * 0.55);
    fluke.quadraticCurveTo(-L * 0.04, h * 0.3, L * 0.06, h * 0.1);
  } else {
    fluke.moveTo(L * 0.08, -h * 0.12);
    fluke.bezierCurveTo(-L * 0.02, -h * 0.16, -L * 0.1, -h * 0.5, -L * 0.2, -h * 0.62);
    fluke.bezierCurveTo(-L * 0.2, -h * 0.3, -L * 0.13, -h * 0.1, -L * 0.09, 0);
    fluke.bezierCurveTo(-L * 0.12, h * 0.1, -L * 0.17, h * 0.22, -L * 0.16, h * 0.44);
    fluke.bezierCurveTo(-L * 0.08, h * 0.4, 0, h * 0.18, L * 0.08, h * 0.12);
  }
  fluke.closePath();
  inkPath(ctx, fluke, c, -h, h * 0.6, ow);
  ctx.restore();
  const fin = new Path2D();
  if (!whale) {
    const k = shark ? 1 : orca ? 1.1 : 0.72;
    fin.moveTo(L * 0.1, -h * 0.4);
    fin.quadraticCurveTo(L * 0.0, -h * (0.7 + 0.4 * k), -L * 0.09, -h * (0.5 + 0.62 * k));
    fin.quadraticCurveTo(-L * 0.06, -h * 0.6, -L * 0.1, -h * 0.34);
    fin.closePath();
    inkPath(ctx, fin, c, -h * 1.2, -h * 0.3, ow);
  }
  const body = new Path2D();
  if (whale) {
    body.moveTo(L * 0.44, h * 0.02);
    body.bezierCurveTo(L * 0.46, -h * 0.48, L * 0.2, -h * 0.56, L * 0.04, -h * 0.52);
    body.bezierCurveTo(-L * 0.16, -h * 0.46, -L * 0.28, -h * 0.16, -L * 0.42, -h * 0.1);
    body.lineTo(-L * 0.42, h * 0.08);
    body.bezierCurveTo(-L * 0.2, h * 0.3, -L * 0.02, h * 0.52, L * 0.16, h * 0.5);
    body.bezierCurveTo(L * 0.34, h * 0.48, L * 0.44, h * 0.3, L * 0.44, h * 0.02);
  } else {
    const nose = shark ? 0.5 : orca ? 0.47 : 0.43;
    body.moveTo(L * nose, -h * 0.02);
    body.bezierCurveTo(L * (nose - 0.08), -h * 0.42, L * 0.2, -h * 0.55, L * 0.02, -h * 0.48);
    body.bezierCurveTo(-L * 0.16, -h * 0.4, -L * 0.28, -h * 0.16, -L * 0.4, -h * 0.1);
    body.lineTo(-L * 0.4, h * 0.08);
    body.bezierCurveTo(-L * 0.2, h * 0.24, -L * 0.04, h * 0.44, L * 0.14, h * 0.44);
    body.bezierCurveTo(L * 0.32, h * 0.44, L * (nose - 0.04), h * 0.28, L * nose, -h * 0.02);
  }
  body.closePath();
  if (kind === 'dolphin') {
    const beak = new Path2D();
    beak.moveTo(L * 0.36, -h * 0.14);
    beak.quadraticCurveTo(L * 0.48, -h * 0.02, L * 0.55, h * 0.04);
    beak.quadraticCurveTo(L * 0.56, h * 0.16, L * 0.5, h * 0.16);
    beak.quadraticCurveTo(L * 0.42, h * 0.2, L * 0.34, h * 0.24);
    beak.closePath();
    inkPath(ctx, beak, c, -h * 0.2, h * 0.26, ow);
  }
  inkPath(ctx, body, c, -h * 0.55, h * 0.5, ow);
  clipFill(ctx, body, () => {
    const g = ctx.createLinearGradient(0, h * 0.02, 0, h * 0.5);
    g.addColorStop(0, belly);
    g.addColorStop(1, shade(belly, -0.16));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(L * 0.6, h * (whale ? 0.02 : 0.06));
    ctx.quadraticCurveTo(L * 0.2, h * (whale ? 0.14 : 0.2), -L * 0.1, h * 0.12);
    ctx.quadraticCurveTo(-L * 0.3, h * 0.08, -L * 0.45, h * 0.12);
    ctx.lineTo(-L * 0.45, h);
    ctx.lineTo(L * 0.6, h);
    ctx.closePath();
    ctx.fill();
    if (whale) for (let i = 0; i < 5; i++) {
      ctx.strokeStyle = alpha(shade(c, -0.1), 0.45);
      ctx.lineWidth = ow * 1.2;
      ctx.beginPath();
      ctx.moveTo(L * 0.43, h * (0.12 + i * 0.075));
      ctx.quadraticCurveTo(L * 0.2, h * (0.24 + i * 0.075), L * (0.02 + i * 0.02), h * (0.2 + i * 0.07));
      ctx.stroke();
    }
    ellipse(ctx, L * 0.08, -h * 0.4, L * 0.2, h * 0.06, 'rgba(255,255,255,0.26)', 0.05);
  });
  if (orca) ellipse(ctx, L * 0.3, -h * 0.2, L * 0.055, h * 0.09, '#ffffff', -0.15);
  const flip = new Path2D();
  flip.moveTo(L * 0.17, h * 0.16);
  flip.quadraticCurveTo(L * 0.1, h * 0.56, -L * 0.05, h * (0.78 + sway * 0.5));
  flip.quadraticCurveTo(-L * 0.04, h * 0.42, L * 0.05, h * 0.18);
  flip.closePath();
  inkPath(ctx, flip, shade(c, -0.1), h * 0.1, h * 0.8, ow);
  const ex = L * (whale ? 0.31 : shark ? 0.35 : orca ? 0.36 : 0.325);
  const ey = -h * (whale ? 0.1 : 0.1);
  animalEye(ctx, ex, ey, h * (whale ? 0.075 : 0.1), mood, t, 1);
  if (mood !== 'angry') ellipse(ctx, ex - L * 0.015, ey + h * 0.2, L * 0.02, h * 0.045, 'rgba(244,110,100,0.35)');
  if (mood === 'angry') line(ctx, ex - h * 0.14, ey - h * 0.22, ex + h * 0.14, ey - h * 0.12, shade(c, -0.6), h * 0.045);
  if (shark) for (let k = 0; k < 3; k++) {
    ctx.strokeStyle = shade(c, -0.4);
    ctx.lineWidth = ow * 1.2;
    ctx.beginPath();
    ctx.arc(L * (0.25 - k * 0.028), h * 0.02, h * 0.13, -0.7, 0.7);
    ctx.stroke();
  }
  const open = talk || mood === 'angry' || mood === 'surprised' || mood === 'scared' ? 0.5 + 0.5 * Math.abs(Math.sin(t * 8)) : 0;
  const mx = L * (whale ? 0.4 : shark ? 0.42 : orca ? 0.42 : 0.46);
  const my = h * (whale ? 0.1 : shark ? 0.14 : 0.1);
  const mw = L * (whale ? 0.11 : 0.085);
  if (open > 0) {
    const m = new Path2D();
    m.moveTo(mx + mw * 0.4, my - h * 0.03);
    m.quadraticCurveTo(mx - mw * 0.4, my + h * 0.02, mx - mw, my - h * 0.01);
    m.quadraticCurveTo(mx - mw * 0.3, my + h * (0.12 + 0.2 * open), mx + mw * 0.4, my - h * 0.03);
    m.closePath();
    ctx.fillStyle = '#7a2a35';
    ctx.fill(m);
    if (shark) clipFill(ctx, m, () => {
      for (let k = 0; k < 7; k++) polygon(ctx, [[mx - mw + k * mw * 0.22, my - h * 0.06], [mx - mw + (k + 1) * mw * 0.22, my - h * 0.06], [mx - mw + (k + 0.5) * mw * 0.22, my + h * 0.08]], '#ffffff');
    });
  } else {
    ctx.strokeStyle = shade(c, -0.6);
    ctx.lineWidth = ow * 1.6;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(mx + mw * 0.45, my - h * 0.02);
    ctx.quadraticCurveTo(mx - mw * 0.3, my + h * (mood === 'sad' ? -0.03 : 0.11), mx - mw, my - h * (mood === 'sad' ? -0.06 : 0.04));
    ctx.stroke();
  }
  if (whale && spout) for (let i = 0; i < 14; i++) {
    const k = (t * 0.9 + i / 14) % 1;
    const e = (i % 7) / 3 - 1;
    circle(ctx, L * 0.1 + e * L * 0.1 * k, -h * 0.55 - Math.sin(k * Math.PI * 0.72) * L * 0.2 + k * k * L * 0.05, L * 0.013 * (1.3 - k * 0.6), 'rgba(224,244,255,' + (0.95 - k * 0.8).toFixed(3) + ')');
  }
}
function vehicleArt(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  const k = String(kind ?? 'car').toLowerCase().replace(/[\s_-]+/g, '');
  const s = Math.max(10, num(size, 400));
  const t = num(o.t, 0);
  const ow = Math.max(1, s * 0.006);
  const spin = t * num(o.speed, 1) * 9;
  const glassC = o.night ? '#2b3560' : '#a9dcf5';
  ctx.save();
  if (Array.isArray(x)) x = num(key(t, x), 0);
  const bounce = num(o.speed, 0) > 0 ? Math.abs(Math.sin(t * 14)) * s * 0.004 : 0;
  ctx.translate(x, y);
  if (num(o.facing, 1) < 0) ctx.scale(-1, 1);
  if (o.shadow !== false && k !== 'helicopter') ellipse(ctx, 0, 0, s * 0.52, s * 0.035, 'rgba(0,0,0,0.22)');
  const driver = (wx: number, wy: number, r: number) => {
    if (!o.driver) return;
    const d = typeof o.driver === 'object' ? (o.driver as Opts) : {};
    circle(ctx, wx, wy, r, d.skin ?? '#f2c6a0', INK, ow);
    ctx.beginPath();
    ctx.arc(wx, wy - r * 0.15, r * 1.02, Math.PI, TAU);
    ctx.fillStyle = d.hair ?? '#3b2a20';
    ctx.fill();
    circle(ctx, wx + r * 0.45, wy, r * 0.12, INK);
  };
  const car = (c: string, roof = 0.5, body = 0.3) => {
    if (roof > 0) {
      modernCar(ctx, s, c, body < 0.29 || k === 'sportscar', spin, o);
      driver(s * 0.03, -s * 0.31, s * 0.045);
      return;
    }
    const p = new Path2D();
    p.moveTo(-s * 0.5, -s * 0.12);
    p.lineTo(-s * 0.5, -s * body);
    p.quadraticCurveTo(-s * 0.48, -s * (body + 0.03), -s * 0.3, -s * (body + 0.02));
    p.lineTo(-s * 0.2, -s * roof);
    p.lineTo(s * 0.1, -s * roof);
    p.lineTo(s * 0.26, -s * (body + 0.02));
    p.quadraticCurveTo(s * 0.48, -s * (body + 0.0), s * 0.5, -s * (body - 0.06));
    p.lineTo(s * 0.5, -s * 0.12);
    p.closePath();
    sil(ctx, [{ p, fill: c }], ow);
    polygon(ctx, [[-s * 0.27, -s * (body + 0.02)], [-s * 0.18, -s * (roof - 0.025)], [-s * 0.06, -s * (roof - 0.025)], [-s * 0.06, -s * (body + 0.02)]], glassC, INK, ow);
    polygon(ctx, [[-s * 0.02, -s * (body + 0.02)], [-s * 0.02, -s * (roof - 0.025)], [s * 0.08, -s * (roof - 0.025)], [s * 0.21, -s * (body + 0.02)]], glassC, INK, ow);
    driver(s * 0.05, -s * (body + 0.08), s * 0.05);
    line(ctx, -s * 0.04, -s * (body + 0.02), -s * 0.04, -s * 0.14, shade(c, -0.3), ow);
    rect(ctx, -s * 0.15, -s * (body - 0.04), s * 0.05, s * 0.012, shade(c, -0.35), s * 0.005);
    rect(ctx, s * 0.06, -s * (body - 0.04), s * 0.05, s * 0.012, shade(c, -0.35), s * 0.005);
    ellipse(ctx, s * 0.48, -s * (body - 0.08), s * 0.022, s * 0.03, '#fff2a8', 0, INK, ow);
    rect(ctx, -s * 0.5, -s * (body - 0.03), s * 0.025, s * 0.05, '#e53935', s * 0.005);
    rect(ctx, -s * 0.52, -s * 0.16, s * 1.04, s * 0.04, '#3a3d48', s * 0.02);
    wheel(ctx, -s * 0.3, -s * 0.1, s * 0.1, spin, ow);
    wheel(ctx, s * 0.3, -s * 0.1, s * 0.1, spin, ow);
  };
  const box = (x0: number, x1: number, top: number, c: string, r = 0.02) => {
    const p = new Path2D();
    p.roundRect(s * x0, -s * top, s * (x1 - x0), s * (top - 0.1), s * r);
    sil(ctx, [{ p, fill: c }], ow);
  };
  const siren = (cx: number, cy: number) => {
    const on = Math.floor(t * 6) % 2 === 0;
    rect(ctx, cx - s * 0.06, cy - s * 0.03, s * 0.06, s * 0.03, on ? '#ff2d2d' : '#7a1010', s * 0.01, INK, ow);
    rect(ctx, cx, cy - s * 0.03, s * 0.06, s * 0.03, on ? '#1d3fbf' : '#3d7bff', s * 0.01, INK, ow);
    if (on) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(cx - s * 0.03, cy, 0, cx - s * 0.03, cy, s * 0.25);
      g.addColorStop(0, 'rgba(255,60,60,0.5)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(cx - s * 0.3, cy - s * 0.3, s * 0.6, s * 0.6);
      ctx.restore();
    }
  };
  ctx.translate(0, -bounce);
  switch (k) {
    case 'car': case 'sedan': default: {
      if (!['car', 'sedan'].includes(k) && !['taxi', 'police', 'van', 'ambulance', 'bus', 'schoolbus', 'truck', 'pickup', 'firetruck', 'tractor', 'bike', 'bicycle', 'motorbike', 'motorcycle', 'train', 'helicopter', 'sportscar', 'jeep'].includes(k)) kitNote(`vehicle("${kind}") does not exist. Vehicles: car, sportscar, jeep, taxi, police, van, ambulance, bus, schoolbus, truck, pickup, firetruck, tractor, bike, motorbike, train, helicopter (plane, boat and rocket have their own functions).`);
      car((o.color as string) ?? '#e63946');
      break;
    }
    case 'sportscar':
      car((o.color as string) ?? '#ff2d2d', 0.4, 0.24);
      break;
    case 'jeep':
      box(-0.5, 0.5, 0.4, (o.color as string) ?? '#5b7a3a', 0.03);
      rect(ctx, -s * 0.3, -s * 0.62, s * 0.55, s * 0.04, '#2b2b2b', s * 0.01);
      line(ctx, -s * 0.28, -s * 0.6, -s * 0.28, -s * 0.4, '#2b2b2b', ow * 2);
      line(ctx, s * 0.2, -s * 0.6, s * 0.28, -s * 0.4, '#2b2b2b', ow * 2);
      driver(s * 0.05, -s * 0.48, s * 0.06);
      wheel(ctx, -s * 0.3, -s * 0.12, s * 0.13, spin, ow);
      wheel(ctx, s * 0.3, -s * 0.12, s * 0.13, spin, ow);
      circle(ctx, -s * 0.53, -s * 0.28, s * 0.1, '#262630', INK, ow);
      break;
    case 'taxi':
      car((o.color as string) ?? '#ffcc00');
      rect(ctx, -s * 0.1, -s * 0.56, s * 0.14, s * 0.06, '#ffffff', s * 0.01, INK, ow);
      text(ctx, 'TAXI', -s * 0.03, -s * 0.53, { size: s * 0.035, color: '#1b1b1b', weight: 900, font: 'condensed' });
      for (let i = 0; i < 10; i++) rect(ctx, -s * 0.48 + i * s * 0.096, -s * 0.24, s * 0.048, s * 0.03, i % 2 ? '#1b1b1b' : '#ffffff');
      break;
    case 'police':
      car((o.color as string) ?? '#ffffff');
      rect(ctx, -s * 0.5, -s * 0.24, s, s * 0.06, '#1d3fbf');
      text(ctx, 'POLICE', -s * 0.02, -s * 0.21, { size: s * 0.04, color: '#ffffff', weight: 900, font: 'condensed' });
      siren(-s * 0.05, -s * 0.5);
      break;
    case 'van':
    case 'ambulance':
      modernVan(ctx, s, (o.color as string) ?? (k === 'ambulance' ? '#fbfbfd' : '#4a7bd0'), t, spin, o, k === 'ambulance');
      break;
    case 'bus':
    case 'schoolbus':
      modernBus(ctx, s, (o.color as string) ?? (k === 'schoolbus' ? '#ffc230' : '#2f9e7e'), t, spin, o, k === 'schoolbus');
      break;
    case 'truck':
    case 'firetruck':
      modernTruck(ctx, s, (o.color as string) ?? (k === 'firetruck' ? '#d8372f' : '#3e6fd8'), t, spin, o, k === 'firetruck');
      break;
    case 'pickup':
      modernPickup(ctx, s, (o.color as string) ?? '#c9483a', spin, o);
      break;
    case 'tractor':
      modernTractor(ctx, s, (o.color as string) ?? '#3f9d4a', t, spin, o);
      break;
    case 'bike':
    case 'bicycle': {
      const c = (o.color as string) ?? '#e63946';
      for (const wx of [-0.3, 0.3]) {
        circle(ctx, s * wx, -s * 0.2, s * 0.2, 'rgba(0,0,0,0)', '#262630', s * 0.035);
        for (let kk = 0; kk < 6; kk++) line(ctx, s * wx, -s * 0.2, s * wx + Math.cos(spin + kk) * s * 0.18, -s * 0.2 + Math.sin(spin + kk) * s * 0.18, '#9aa0a8', Math.max(1, ow * 0.6));
      }
      ctx.lineCap = 'round';
      for (const [a, b2] of [[[-0.3, -0.2], [-0.05, -0.2]], [[-0.05, -0.2], [0.22, -0.48]], [[-0.3, -0.2], [-0.12, -0.48]], [[-0.12, -0.48], [0.22, -0.48]], [[-0.05, -0.2], [-0.14, -0.52]], [[0.3, -0.2], [0.22, -0.56]]] as number[][][]) line(ctx, s * a[0], s * a[1], s * b2[0], s * b2[1], c, s * 0.025);
      rect(ctx, -s * 0.2, -s * 0.55, s * 0.13, s * 0.03, '#2b2b2b', s * 0.015);
      line(ctx, s * 0.18, -s * 0.58, s * 0.28, -s * 0.58, '#2b2b2b', s * 0.025);
      break;
    }
    case 'motorbike':
    case 'motorcycle':
      modernMoto(ctx, s, (o.color as string) ?? '#d8372f', spin, o);
      break;
    case 'train':
      steamTrain(ctx, s, (o.color as string) ?? '#b8392e', t, spin, o);
      break;
    case 'helicopter':
      modernHeli(ctx, s, (o.color as string) ?? '#e2453c', t, o);
      break;
  }
  if (num(o.speed, 0) > 1.2) {
    ctx.globalAlpha = 0.5;
    for (let i = 0; i < 4; i++) line(ctx, -s * (0.6 + rand(i + Math.floor(t * 10)) * 0.2), -s * (0.15 + i * 0.1), -s * (0.85 + rand(i * 3) * 0.3), -s * (0.15 + i * 0.1), '#ffffff', ow * 2);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

function building(ctx: C, kind: string, x: number, y: number, size: number, o: Opts = {}) {
  if (PROBE.on) PROBE.items.push({ kind: 'house', label: `building "${kind}"`, box: worldBox(ctx, x - size / 2, y - size, x + size / 2, y), alpha: ctx.globalAlpha });
  const tall = /skyscraper|tower|office/i.test(kind) ? clamp(num(o.height, 3), 1, 6) + 0.6 : /apartment/i.test(kind) ? clamp(num(o.floors, 5), 2, 16) * 0.24 + 0.5 : 1.75;
  if (/lighthouse|windmill/i.test(kind)) buildingArt(ctx, kind, x, y, size, o);
  else litThing(ctx, [x - size * 0.8, y - size * tall, size * 1.6, size * (tall + 0.1)], o.light === 'right' ? -1 : 1, (g) => buildingArt(g, kind, x, y, size, o));
}
type Site = { s: number; lx: number; lit: boolean; t: number; lw: number; light: unknown };
function brickwork(ctx: C, q: Site, x: number, y: number, w: number, h: number, kind: string, color: string, unit = 0.034) {
  const s = q.s;
  wallArt(ctx, x * s, (y - h) * s, w * s, h * s, { kind, color, unit: unit * s, light: q.light });
  ctx.strokeStyle = shade(color, -0.48);
  ctx.lineWidth = q.lw;
  ctx.strokeRect(x * s, (y - h) * s, w * s, h * s);
}
function roofOf(ctx: C, q: Site, pts: number[][], rc: string, step = 0.05) {
  const s = q.s;
  const p = hullPath(s, pts);
  const xs = pts.map((v) => v[v.length - 2]);
  const ys = pts.map((v) => v[v.length - 1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  ctx.fillStyle = tinted(ctx, x0 * s, x1 * s, y0 * s, y1 * s, rc, q.lx, 1.2);
  ctx.fill(p);
  clipFill(ctx, p, () => {
    ctx.lineWidth = Math.max(1, s * 0.004);
    const rows = Math.ceil((y1 - y0) / step);
    const cols = Math.ceil((x1 - x0) / step) + 2;
    for (let r = 0; r <= rows; r++) for (let i = 0; i < cols; i++) {
      ctx.beginPath();
      ctx.arc((x0 + i * step + (r % 2 ? step / 2 : 0)) * s, (y0 + r * step) * s, step * 0.54 * s, 0, Math.PI);
      ctx.strokeStyle = alpha(shade(rc, rand(r * 7.3 + i * 3.1) > 0.5 ? 0.2 : -0.35), 0.5);
      ctx.stroke();
    }
  });
  ctx.strokeStyle = shade(rc, -0.5);
  ctx.lineWidth = q.lw;
  ctx.lineJoin = 'round';
  ctx.stroke(p);
}
function towerRound(ctx: C, q: Site, x: number, w: number, h: number, c: string) {
  const s = q.s;
  const p = new Path2D();
  p.rect((x - w / 2) * s, -h * s, w * s, h * s);
  brickwork(ctx, q, x - w / 2, 0, w, h, 'stone', c, 0.04);
  const g = ctx.createLinearGradient((x - w / 2) * s, 0, (x + w / 2) * s, 0);
  g.addColorStop(0, q.lx > 0 ? 'rgba(255,255,255,0.2)' : 'rgba(26,12,50,0.36)');
  g.addColorStop(0.45, 'rgba(255,255,255,0)');
  g.addColorStop(1, q.lx > 0 ? 'rgba(26,12,50,0.36)' : 'rgba(255,255,255,0.2)');
  ctx.fillStyle = g;
  ctx.fill(p);
}
function battlement(ctx: C, q: Site, x: number, y: number, w: number, c: string, n: number, h = 0.05) {
  const s = q.s;
  slab(ctx, x * s, y * s - h * s * 0.5, w * s, h * s * 0.6, shade(c, 0.06), 0, q.lx);
  const u = w / (n * 2 - 1);
  for (let i = 0; i < n; i++) slab(ctx, (x + i * 2 * u) * s, (y - h * 1.4) * s, u * s, h * s, shade(c, 0.06), 0, q.lx);
}
function pennant(ctx: C, q: Site, x: number, y: number, h: number, c: string) {
  const s = q.s;
  line(ctx, x * s, y * s, x * s, (y - h) * s, '#6b5240', Math.max(1, s * 0.006));
  const p = new Path2D();
  p.moveTo(x * s, (y - h) * s);
  for (let i = 1; i <= 8; i++) p.lineTo((x + i * 0.02) * s, (y - h + i * 0.004 + Math.sin(q.t * 5 - i * 0.8) * 0.005 * i * 0.3) * s);
  for (let i = 8; i >= 0; i--) p.lineTo((x + i * 0.02) * s, (y - h + 0.075 - i * 0.004 + Math.sin(q.t * 5 - i * 0.8) * 0.005 * i * 0.3) * s);
  p.closePath();
  inkPath(ctx, p, c, (y - h) * s, (y - h + 0.08) * s, q.lw * 0.8);
}
function groundShade(ctx: C, q: Site, w = 0.56) {
  ellipse(ctx, q.lx * q.s * 0.04, 0, q.s * w, q.s * 0.035, 'rgba(16,10,34,0.28)');
}
function hedge(ctx: C, q: Site, x: number, w: number, h = 0.07) {
  bush(ctx, x * q.s, 0, w * q.s, q.t, { color: '#4f8f56', height: h * q.s });
}
function shopFront(ctx: C, q: Site, o: Opts, k: string, c: string, sign: string) {
  const s = q.s;
  groundShade(ctx, q);
  const wc = isColor(o.wall) ? String(o.wall) : ({ cafe: '#e9d9c0', bakery: '#f6dcc4', restaurant: '#b9604a' } as Record<string, string>)[k] ?? '#efe2cb';
  brickwork(ctx, q, -0.5, 0, 1, 0.84, k === 'restaurant' ? 'brick' : k === 'cafe' ? 'planks' : 'plaster', wc);
  slab(ctx, -s * 0.53, -s * 0.875, s * 1.06, s * 0.05, shade(c, -0.08), s * 0.008, q.lx);
  slab(ctx, -s * 0.51, -s * 0.825, s * 1.02, s * 0.018, shade(c, 0.12), 0, q.lx, false);
  signboardArt(ctx, 0, -s * 0.715, s * 0.76, s * 0.125, sign, { color: c, textColor: '#fff8ea', lit: q.lit, font: 'display' });
  const frame = '#fff8ec';
  paneArt(ctx, -s * 0.43, -s * 0.47, s * 0.54, s * 0.35, { lit: q.lit, time: 'day', frame, sill: false, cols: 3, rows: 1, glowAlpha: 0.35 });
  const goods = ['#e8a24a', '#e2606a', '#6fb07a', '#f3cf5c', '#7a8fd6', '#d98a5a', '#b06fb0'];
  slab(ctx, -s * 0.42, -s * 0.152, s * 0.52, s * 0.018, '#a8703f', s * 0.004, q.lx);
  for (let i = 0; i < 7; i++) {
    const gx = (-0.4 + i * 0.075) * s;
    const gh = (0.045 + rand(i * 3.3) * 0.045) * s;
    if (i % 3 === 1) circle(ctx, gx + s * 0.024, -s * 0.152 - s * 0.026, s * 0.026, goods[i], shade(goods[i], -0.4), q.lw * 0.7);
    else slab(ctx, gx, -s * 0.152 - gh, s * 0.046, gh, goods[i], s * 0.008, q.lx);
  }
  slab(ctx, -s * 0.45, -s * 0.115, s * 0.58, s * 0.115, shade(c, -0.12), s * 0.004, q.lx);
  for (let i = 0; i < 3; i++) slab(ctx, (-0.43 + i * 0.185) * s, -s * 0.095, s * 0.165, s * 0.07, shade(c, 0.04), s * 0.005, q.lx);
  doorPaint(ctx, s * 0.31, 0, s * 0.2, s * 0.42, { color: shade(c, -0.05), lit: q.lit, window: true, light: q.light });
  slab(ctx, s * 0.18, -s * 0.018, s * 0.26, s * 0.02, '#cfc6ba', s * 0.004, q.lx);
  awning(ctx, -s * 0.48, -s * 0.625, s * 0.96, s * 0.115, q.t, { color: c, second: '#fff4e2', count: 13 });
  for (const x of [-0.475, 0.475]) {
    slab(ctx, (x - 0.03) * s, -s * 0.06, s * 0.06, s * 0.06, '#c9785e', s * 0.008, q.lx);
    circle(ctx, x * s, -s * 0.11, s * 0.058, '#4f8f56', '#2c5a36', q.lw * 0.8);
    circle(ctx, (x + q.lx * -0.015) * s, -s * 0.125, s * 0.03, 'rgba(255,255,255,0.14)');
  }
}
function churchArt(ctx: C, q: Site, wc: string, rc: string) {
  const s = q.s;
  groundShade(ctx, q, 0.52);
  brickwork(ctx, q, -0.42, 0, 0.84, 0.46, 'plaster', wc);
  roofOf(ctx, q, [[-0.48, -0.44], [-0.3, -0.78], [0.3, -0.78], [0.48, -0.44]], rc);
  const pw = { lit: q.lit, time: 'sunset', frame: '#8a6a52', sill: false, shape: 'arch', cols: 2, rows: 3, glowAlpha: 0.3 };
  for (const x of [-0.36, -0.235, 0.145, 0.27]) paneArt(ctx, x * s, -s * 0.36, s * 0.085, s * 0.2, pw);
  brickwork(ctx, q, -0.135, 0, 0.27, 1.0, 'plaster', shade(wc, 0.06));
  for (const e of [-1, 1]) for (let i = 0; i < 12; i++) slab(ctx, (e < 0 ? -0.135 : 0.135 - (i % 2 ? 0.032 : 0.022)) * s, (-0.99 + i * 0.082) * s, (i % 2 ? 0.032 : 0.022) * s, s * 0.04, '#b9ab9c', 0, q.lx, false);
  slab(ctx, -s * 0.16, -s * 0.66, s * 0.32, s * 0.025, '#cbbdac', 0, q.lx);
  slab(ctx, -s * 0.165, -s * 1.02, s * 0.33, s * 0.035, '#cbbdac', 0, q.lx);
  roofOf(ctx, q, [[-0.17, -1.01], [-0.05, -1.14, 0, -1.45], [0.05, -1.14, 0.17, -1.01]], rc, 0.04);
  line(ctx, 0, -s * 1.44, 0, -s * 1.57, '#e9c25a', s * 0.014);
  line(ctx, -s * 0.038, -s * 1.525, s * 0.038, -s * 1.525, '#e9c25a', s * 0.014);
  const bell = hullPath(s, [[-0.06, -0.71], [-0.06, -0.86], [-0.06, -0.94, 0, -0.94], [0.06, -0.94, 0.06, -0.86], [0.06, -0.71]]);
  ctx.fillStyle = '#4a3850';
  ctx.fill(bell);
  ctx.save();
  ctx.translate(0, -s * 0.9);
  ctx.rotate(Math.sin(q.t * 2.4) * 0.2);
  inkPath(ctx, hullPath(s, [[-0.045, 0.13], [-0.03, 0.09, -0.028, 0.05], [-0.024, 0.02, 0, 0.02], [0.024, 0.02, 0.028, 0.05], [0.03, 0.09, 0.045, 0.13]]), '#e9b84a', 0, s * 0.13, q.lw * 0.8);
  circle(ctx, 0, s * 0.135, s * 0.014, '#b98a2e');
  ctx.restore();
  const rose = s * 0.062;
  circle(ctx, 0, -s * 0.53, rose * 1.2, '#cbbdac', shade('#cbbdac', -0.4), q.lw);
  circle(ctx, 0, -s * 0.53, rose, q.lit ? '#ffd98a' : '#7fb0d8');
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    circle(ctx, Math.cos(a) * rose * 0.62, -s * 0.53 + Math.sin(a) * rose * 0.62, rose * 0.2, ['#e2606a', '#f3cf5c', '#6fb07a', '#7a8fd6'][i % 4]);
  }
  const arch = (w: number, h: number, c: string) => {
    ctx.beginPath();
    ctx.moveTo(-w * s, 0);
    ctx.lineTo(-w * s, -h * s);
    ctx.quadraticCurveTo(-w * s, -(h + w * 0.9) * s, 0, -(h + w * 1.5) * s);
    ctx.quadraticCurveTo(w * s, -(h + w * 0.9) * s, w * s, -h * s);
    ctx.lineTo(w * s, 0);
    ctx.closePath();
    ctx.fillStyle = c;
    ctx.fill();
  };
  arch(0.095, 0.19, '#cbbdac');
  arch(0.073, 0.185, '#7a4a30');
  line(ctx, 0, 0, 0, -s * 0.29, 'rgba(30,14,20,0.55)', q.lw * 1.4);
  for (const e of [-1, 1]) for (const y of [0.07, 0.17]) line(ctx, e * s * 0.07, -y * s, e * s * 0.025, -y * s, '#3b2a28', s * 0.01);
  slab(ctx, -s * 0.13, -s * 0.022, s * 0.26, s * 0.024, '#cbbdac', 0, q.lx);
  for (const x of [-0.36, -0.22, 0.22, 0.36]) hedge(ctx, q, x, 0.13);
}
function castleArt(ctx: C, q: Site, c: string, rc: string, flag: string) {
  const s = q.s;
  groundShade(ctx, q, 0.62);
  const cone = (x: number, w: number, y: number, h: number) => roofOf(ctx, q, [[x - w / 2, -y], [x - w * 0.12, -(y + h * 0.42), x, -(y + h)], [x + w * 0.12, -(y + h * 0.42), x + w / 2, -y]], rc, 0.04);
  const slit = (x: number, y: number, w = 0.045, h = 0.1) => paneArt(ctx, (x - w / 2) * s, -y * s, w * s, h * s, { lit: q.lit, time: 'dusk', frame: shade(c, -0.35), sill: false, shape: 'arch', cols: 1, rows: 1, glowAlpha: 0.35 });
  for (const e of [-1, 1]) {
    towerRound(ctx, q, e * 0.24, 0.13, 0.82, shade(c, -0.14));
    cone(e * 0.24, 0.18, 0.81, 0.22);
    slit(e * 0.24, 0.74, 0.036, 0.08);
    pennant(ctx, q, e * 0.24, -1.02, 0.1, flag);
  }
  towerRound(ctx, q, 0, 0.27, 0.98, shade(c, -0.06));
  battlement(ctx, q, -0.16, -0.98, 0.32, c, 5, 0.045);
  cone(0, 0.26, 1.02, 0.34);
  pennant(ctx, q, 0, -1.35, 0.15, flag);
  slit(-0.06, 0.86, 0.05, 0.12);
  slit(0.06, 0.86, 0.05, 0.12);
  slit(0, 0.68, 0.06, 0.13);
  brickwork(ctx, q, -0.44, 0, 0.88, 0.45, 'stone', c, 0.045);
  battlement(ctx, q, -0.44, -0.45, 0.88, c, 11, 0.045);
  for (const x of [-0.27, 0.27]) slit(x, 0.33, 0.05, 0.12);
  for (const e of [-1, 1]) {
    towerRound(ctx, q, e * 0.46, 0.2, 0.68, shade(c, 0.05));
    battlement(ctx, q, e * 0.46 - 0.12, -0.68, 0.24, shade(c, 0.05), 4, 0.045);
    cone(e * 0.46, 0.2, 0.72, 0.28);
    slit(e * 0.46, 0.57);
    slit(e * 0.46, 0.33);
    pennant(ctx, q, e * 0.46, -0.99, 0.12, flag);
  }
  const arch = (w: number, h: number, fill: string) => {
    ctx.beginPath();
    ctx.moveTo(-w * s, 0);
    ctx.lineTo(-w * s, -h * s);
    ctx.arc(0, -h * s, w * s, Math.PI, TAU);
    ctx.lineTo(w * s, 0);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
  };
  arch(0.135, 0.17, shade(c, 0.16));
  for (let i = 0; i < 9; i++) {
    const a = Math.PI + (i / 8) * Math.PI;
    line(ctx, Math.cos(a) * 0.112 * s, (-0.17 + Math.sin(a) * 0.112) * s, Math.cos(a) * 0.135 * s, (-0.17 + Math.sin(a) * 0.135) * s, shade(c, -0.35), q.lw);
  }
  arch(0.11, 0.17, '#7a4c2e');
  ctx.save();
  ctx.beginPath();
  ctx.rect(-0.11 * s, -0.3 * s, 0.22 * s, 0.3 * s);
  ctx.clip();
  for (let i = -4; i <= 4; i++) line(ctx, i * 0.025 * s, 0, i * 0.025 * s, -(0.17 + Math.sqrt(Math.max(0, 0.0121 - (i * 0.025) ** 2))) * s, 'rgba(40,18,14,0.5)', q.lw);
  for (const y of [0.06, 0.16]) line(ctx, -0.108 * s, -y * s, 0.108 * s, -y * s, '#3b3544', s * 0.014);
  ctx.restore();
  for (const e of [-1, 1]) circle(ctx, e * s * 0.02, -s * 0.11, s * 0.011, '#e9c25a');
  for (const x of [-0.33, 0.33]) hedge(ctx, q, x, 0.18, 0.08);
}
function barnArt(ctx: C, q: Site, c: string, rc: string) {
  const s = q.s;
  groundShade(ctx, q, 0.62);
  const silo = new Path2D();
  silo.rect(0.49 * s, -0.72 * s, 0.19 * s, 0.72 * s);
  const g = ctx.createLinearGradient(0.49 * s, 0, 0.68 * s, 0);
  g.addColorStop(0, '#dfe5ee');
  g.addColorStop(0.45, '#c3ccd9');
  g.addColorStop(1, '#8792a6');
  ctx.fillStyle = g;
  ctx.fill(silo);
  for (let i = 1; i < 8; i++) line(ctx, 0.49 * s, -i * 0.09 * s, 0.68 * s, -i * 0.09 * s, 'rgba(50,60,90,0.28)', q.lw);
  inkPath(ctx, hullPath(s, [[0.475, -0.71], [0.485, -0.84, 0.585, -0.86], [0.685, -0.84, 0.695, -0.71]]), rc, -0.86 * s, -0.7 * s, q.lw);
  const front = [[-0.44, 0], [-0.44, -0.46], [-0.33, -0.7], [0, -0.88], [0.33, -0.7], [0.44, -0.46], [0.44, 0]];
  const p = hullPath(s, front);
  clipFill(ctx, p, () => wallArt(ctx, -0.45 * s, -0.9 * s, 0.9 * s, 0.9 * s, { kind: 'planks', color: c, unit: s * 0.05, light: q.light }));
  ctx.strokeStyle = shade(rc, -0.4);
  ctx.lineWidth = s * 0.06;
  ctx.lineJoin = 'round';
  const roof = pLine([[-0.5 * s, -0.42 * s], [-0.36 * s, -0.72 * s], [0, -0.92 * s], [0.36 * s, -0.72 * s], [0.5 * s, -0.42 * s]]);
  ctx.stroke(roof);
  ctx.strokeStyle = rc;
  ctx.lineWidth = s * 0.046;
  ctx.stroke(roof);
  ctx.strokeStyle = '#fff4e4';
  ctx.lineWidth = s * 0.018;
  ctx.stroke(pLine([[-0.44 * s, -0.45 * s], [-0.335 * s, -0.68 * s], [0, -0.86 * s], [0.335 * s, -0.68 * s], [0.44 * s, -0.45 * s]]));
  const cross = (x: number, y: number, w: number, h: number) => {
    slab(ctx, x * s, y * s, w * s, h * s, shade(c, -0.14), 0, q.lx, false);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x * s, y * s, w * s, h * s);
    ctx.clip();
    line(ctx, x * s, y * s, (x + w) * s, (y + h) * s, '#fff4e4', s * 0.018);
    line(ctx, (x + w) * s, y * s, x * s, (y + h) * s, '#fff4e4', s * 0.018);
    ctx.restore();
    ctx.strokeStyle = '#fff4e4';
    ctx.lineWidth = s * 0.02;
    ctx.strokeRect(x * s, y * s, w * s, h * s);
  };
  cross(-0.2, -0.37, 0.2, 0.37);
  cross(0, -0.37, 0.2, 0.37);
  slab(ctx, -0.085 * s, -0.69 * s, 0.17 * s, 0.17 * s, q.lit ? '#ffcf83' : '#4a2430', 0, q.lx, false);
  for (let i = 0; i < 26; i++) line(ctx, (-0.075 + rand(i) * 0.15) * s, -0.525 * s, (-0.085 + rand(i * 2.7) * 0.17) * s, (-0.555 - rand(i * 1.9) * 0.05) * s, i % 2 ? '#f0c65a' : '#d8a63c', s * 0.008);
  ctx.strokeStyle = '#fff4e4';
  ctx.lineWidth = s * 0.018;
  ctx.strokeRect(-0.085 * s, -0.69 * s, 0.17 * s, 0.17 * s);
  for (const x of [-0.375, 0.265]) paneArt(ctx, x * s, -0.33 * s, 0.11 * s, 0.12 * s, { lit: q.lit, time: 'day', frame: '#fff4e4', sill: false, glowAlpha: 0.3 });
  for (const [x, w] of [[-0.42, 0.16], [0.4, 0.14]]) {
    slab(ctx, (x - w / 2) * s, -0.09 * s, w * s, 0.09 * s, '#e6b94c', s * 0.012, q.lx);
    for (let i = 0; i < 7; i++) line(ctx, (x - w / 2 + 0.01 + rand(i + x) * (w - 0.03)) * s, -(0.015 + rand(i * 3 + x) * 0.06) * s, (x - w / 2 + 0.03 + rand(i + x) * (w - 0.04)) * s, -(0.012 + rand(i * 3 + x) * 0.06) * s, '#b98a2e', q.lw);
  }
}
function cabinArt(ctx: C, q: Site, c: string, rc: string, smoke: boolean) {
  const s = q.s;
  groundShade(ctx, q, 0.6);
  brickwork(ctx, q, -0.36, -0.5, 0.13, 0.42, 'stone', '#9a9490', 0.035);
  slab(ctx, -0.38 * s, -0.94 * s, 0.17 * s, 0.03 * s, '#b3aca6', s * 0.004, q.lx);
  if (smoke) for (let i = 0; i < 4; i++) {
    const k = (q.t * 0.22 + i / 4) % 1;
    circle(ctx, (-0.295 + Math.sin(k * 5 + i) * 0.03 + k * 0.08) * s, -(0.97 + k * 0.32) * s, (0.022 + k * 0.05) * s, 'rgba(255,255,255,' + (0.5 * (1 - k)).toFixed(3) + ')');
  }
  slab(ctx, -0.42 * s, -0.46 * s, 0.84 * s, 0.46 * s, shade(c, -0.4), 0, q.lx);
  for (let i = 0; i < 8; i++) {
    const y = -0.03 - i * 0.056;
    const g = ctx.createLinearGradient(0, (y - 0.028) * s, 0, (y + 0.028) * s);
    g.addColorStop(0, shade(c, 0.22));
    g.addColorStop(0.5, c);
    g.addColorStop(1, shade(c, -0.36));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect(-0.45 * s, (y - 0.027) * s, 0.9 * s, 0.054 * s, 0.027 * s);
    ctx.fill();
    for (const e of [-1, 1]) {
      circle(ctx, e * 0.452 * s, y * s, 0.027 * s, shade(c, 0.34), shade(c, -0.45), q.lw);
      circle(ctx, e * 0.452 * s, y * s, 0.013 * s, 'rgba(0,0,0,0)', shade(c, -0.2), q.lw * 0.8);
    }
  }
  const gable = hullPath(s, [[-0.42, -0.46], [0, -0.79], [0.42, -0.46]]);
  clipFill(ctx, gable, () => wallArt(ctx, -0.45 * s, -0.8 * s, 0.9 * s, 0.36 * s, { kind: 'planks', color: shade(c, -0.08), unit: s * 0.05, light: q.light }));
  ctx.lineJoin = 'round';
  const roof = pLine([[-0.57 * s, -0.37 * s], [0, -0.84 * s], [0.57 * s, -0.37 * s]]);
  ctx.strokeStyle = shade(rc, -0.45);
  ctx.lineWidth = s * 0.082;
  ctx.stroke(roof);
  ctx.strokeStyle = rc;
  ctx.lineWidth = s * 0.068;
  ctx.stroke(roof);
  ctx.strokeStyle = alpha(shade(rc, 0.4), 0.5);
  ctx.lineWidth = s * 0.012;
  ctx.stroke(pLine([[-0.57 * s, -0.4 * s], [0, -0.87 * s], [0.57 * s, -0.4 * s]]));
  const w = { lit: q.lit, time: 'day', frame: '#fff1dc', sill: false, glowAlpha: 0.35 };
  paneArt(ctx, -0.055 * s, -0.65 * s, 0.11 * s, 0.11 * s, w);
  for (const x of [-0.36, 0.2]) {
    paneArt(ctx, x * s, -0.35 * s, 0.16 * s, 0.16 * s, w);
    slab(ctx, (x - 0.015) * s, -0.18 * s, 0.19 * s, 0.03 * s, shade(c, -0.3), s * 0.005, q.lx);
    for (let i = 0; i < 6; i++) circle(ctx, (x + 0.005 + i * 0.03) * s, -(0.19 + (i % 2) * 0.01) * s, 0.014 * s, ['#ff7a9a', '#ffd34d', '#ffffff'][i % 3]);
  }
  doorPaint(ctx, 0, 0, 0.17 * s, 0.33 * s, { color: '#8a4a32', lit: q.lit, window: true, light: q.light });
  slab(ctx, -0.15 * s, -0.022 * s, 0.3 * s, 0.026 * s, shade(c, 0.1), s * 0.005, q.lx);
  hedge(ctx, q, -0.44, 0.14);
  hedge(ctx, q, 0.46, 0.14);
}
function villaArt(ctx: C, q: Site, c: string) {
  const s = q.s;
  groundShade(ctx, q, 0.6);
  const w = { lit: q.lit, time: 'day', view: 'trees', frame: '#3a3d48', sill: false, glowAlpha: 0.3 };
  brickwork(ctx, q, -0.52, 0, 0.62, 0.4, 'plaster', c);
  brickwork(ctx, q, 0.08, 0, 0.4, 0.4, 'planks', '#b07a4c', 0.03);
  brickwork(ctx, q, -0.24, -0.42, 0.72, 0.36, 'plaster', shade(c, 0.12));
  slab(ctx, -0.56 * s, -0.43 * s, 1.1 * s, 0.035 * s, '#3a3d48', 0, q.lx);
  slab(ctx, -0.29 * s, -0.81 * s, 0.82 * s, 0.035 * s, '#3a3d48', 0, q.lx);
  ctx.fillStyle = 'rgba(24,8,34,0.24)';
  ctx.fillRect(-0.52 * s, -0.395 * s, 1.0 * s, 0.03 * s);
  ctx.fillRect(-0.24 * s, -0.775 * s, 0.72 * s, 0.025 * s);
  paneArt(ctx, -0.17 * s, -0.72 * s, 0.36 * s, 0.25 * s, { ...w, cols: 3, rows: 1 });
  paneArt(ctx, 0.27 * s, -0.72 * s, 0.14 * s, 0.25 * s, { ...w, cols: 1, rows: 1 });
  paneArt(ctx, -0.46 * s, -0.33 * s, 0.34 * s, 0.31 * s, { ...w, cols: 3, rows: 1 });
  for (let i = 0; i < 9; i++) line(ctx, (-0.5 + i * 0.03) * s, -0.44 * s, (-0.5 + i * 0.03) * s, -0.53 * s, '#565b6c', q.lw * 1.2);
  line(ctx, -0.51 * s, -0.53 * s, -0.25 * s, -0.53 * s, '#565b6c', s * 0.01);
  doorPaint(ctx, -0.015 * s, 0, 0.14 * s, 0.3 * s, { color: '#d9824a', lit: q.lit, window: true, light: q.light });
  slab(ctx, 0.14 * s, -0.3 * s, 0.28 * s, 0.3 * s, '#e4e1dc', 0, q.lx);
  for (let i = 1; i < 6; i++) line(ctx, 0.14 * s, -i * 0.05 * s, 0.42 * s, -i * 0.05 * s, 'rgba(60,60,80,0.35)', q.lw);
  if (q.lit) for (const x of [-0.09, 0.1, 0.46]) halo(ctx, x * s, -0.33 * s, 0.13 * s, '#ffcf83', 0.6);
  hedge(ctx, q, -0.52, 0.16, 0.1);
  hedge(ctx, q, 0.5, 0.12, 0.08);
}
function mansionArt(ctx: C, q: Site, c: string, rc: string) {
  const s = q.s;
  groundShade(ctx, q, 0.62);
  for (const x of [-0.33, 0.29]) {
    brickwork(ctx, q, x, -0.72, 0.06, 0.18, 'brick', '#a65a45', 0.02);
    slab(ctx, (x - 0.008) * s, -0.915 * s, 0.076 * s, 0.02 * s, '#c9785e', 0, q.lx);
  }
  brickwork(ctx, q, -0.52, 0, 1.04, 0.6, 'plaster', c);
  roofOf(ctx, q, [[-0.57, -0.59], [-0.44, -0.83], [0.44, -0.83], [0.57, -0.59]], rc, 0.042);
  slab(ctx, -0.55 * s, -0.61 * s, 1.1 * s, 0.028 * s, '#fff6e8', 0, q.lx);
  slab(ctx, -0.52 * s, -0.32 * s, 1.04 * s, 0.014 * s, '#fff6e8', 0, q.lx, false);
  brickwork(ctx, q, -0.52, 0, 1.04, 0.05, 'stone', '#a8a09a', 0.03);
  const w = { lit: q.lit, time: 'day', frame: '#fffaf0', sill: false, glowAlpha: 0.3 };
  for (const x of [-0.46, -0.33, 0.24, 0.37]) {
    paneArt(ctx, x * s, -0.54 * s, 0.09 * s, 0.16 * s, w);
    paneArt(ctx, x * s, -0.265 * s, 0.09 * s, 0.17 * s, { ...w, shape: 'arch' });
    slab(ctx, (x - 0.01) * s, -0.375 * s, 0.11 * s, 0.014 * s, '#fff6e8', 0, q.lx);
  }
  for (const x of [-0.13, 0.04]) paneArt(ctx, x * s, -0.54 * s, 0.09 * s, 0.17 * s, w);
  doorPaint(ctx, 0, -0.03 * s, 0.14 * s, 0.24 * s, { color: '#7a4630', lit: q.lit, window: true, light: q.light });
  for (const x of [-0.17, -0.105, 0.085, 0.15]) {
    slab(ctx, x * s, -0.55 * s, 0.026 * s, 0.52 * s, '#fffaf0', 0, q.lx);
    slab(ctx, (x - 0.007) * s, -0.57 * s, 0.04 * s, 0.022 * s, '#fffaf0', 0, q.lx);
    slab(ctx, (x - 0.007) * s, -0.045 * s, 0.04 * s, 0.022 * s, '#fffaf0', 0, q.lx);
  }
  slab(ctx, -0.2 * s, -0.605 * s, 0.4 * s, 0.04 * s, '#fffaf0', 0, q.lx);
  const ped = hullPath(s, [[-0.215, -0.605], [0, -0.75], [0.215, -0.605]]);
  inkPath(ctx, ped, '#fffaf0', -0.75 * s, -0.6 * s, q.lw);
  circle(ctx, 0, -0.655 * s, 0.028 * s, q.lit ? '#ffd98a' : '#9cc4de', '#cbbdac', q.lw);
  slab(ctx, -0.2 * s, -0.03 * s, 0.4 * s, 0.016 * s, '#d9d0c4', 0, q.lx);
  slab(ctx, -0.23 * s, -0.016 * s, 0.46 * s, 0.018 * s, '#cbc1b4', 0, q.lx);
  for (const x of [-0.45, -0.31, 0.31, 0.45]) hedge(ctx, q, x, 0.13, 0.07);
}
function cityTower(ctx: C, q: Site, c: string, hgt: number) {
  const s = q.s;
  groundShade(ctx, q, 0.56);
  const body = (x: number, w: number, y0: number, y1: number, cols: number) => {
    const p = new Path2D();
    p.rect(x * s, -y1 * s, w * s, (y1 - y0) * s);
    const g = ctx.createLinearGradient(x * s, 0, (x + w) * s, 0);
    g.addColorStop(0, shade(c, q.lx > 0 ? 0.24 : -0.26));
    g.addColorStop(0.5, c);
    g.addColorStop(1, shade(c, q.lx > 0 ? -0.26 : 0.24));
    ctx.fillStyle = g;
    ctx.fill(p);
    const rows = Math.max(3, Math.round((y1 - y0) / 0.115));
    const cw = w / cols;
    const rh = (y1 - y0 - 0.06) / rows;
    for (let r = 0; r < rows; r++) for (let i = 0; i < cols; i++) {
      const v = rand(r * 5.7 + i * 2.3 + x * 9);
      const on = q.lit && v > 0.42;
      const wy = y1 - 0.04 - r * rh;
      rect(ctx, (x + i * cw + cw * 0.14) * s, -wy * s, cw * 0.72 * s, rh * 0.66 * s, on ? (v > 0.72 ? '#ffe2a0' : '#ffc766') : q.lit ? '#2c3a68' : mix('#bfe2f6', '#5f8fbe', clamp(r / rows + (v - 0.5) * 0.3, 0, 1)), cw * 0.05 * s);
    }
    ctx.strokeStyle = shade(c, -0.5);
    ctx.lineWidth = q.lw;
    ctx.stroke(p);
    slab(ctx, (x - 0.012) * s, -(y1 + 0.02) * s, (w + 0.024) * s, 0.03 * s, shade(c, -0.18), 0, q.lx);
  };
  body(-0.3, 0.6, hgt * 0.86, hgt, 5);
  body(-0.46, 0.92, 0.2, hgt * 0.86, 7);
  line(ctx, 0, -hgt * s, 0, -(hgt + 0.3) * s, '#6b7284', s * 0.016);
  if (q.lit) halo(ctx, 0, -(hgt + 0.3) * s, s * 0.1, '#ff5a4a', 0.4 + 0.5 * Math.max(0, Math.sin(q.t * 3)));
  circle(ctx, 0, -(hgt + 0.3) * s, s * 0.016, '#ff5a4a');
  slab(ctx, -0.5 * s, -0.22 * s, 1 * s, 0.22 * s, shade(c, -0.3), 0, q.lx);
  for (let i = 0; i < 6; i++) if (i < 2 || i > 3) paneArt(ctx, (-0.46 + i * 0.158) * s, -0.18 * s, 0.13 * s, 0.15 * s, { lit: q.lit, time: 'day', frame: '#3a3d48', sill: false, cols: 1, rows: 1, glowAlpha: 0.3 });
  doorPaint(ctx, 0, 0, 0.2 * s, 0.17 * s, { color: '#4a5064', lit: true, window: true, light: q.light });
  slab(ctx, -0.16 * s, -0.215 * s, 0.32 * s, 0.026 * s, '#e9c25a', s * 0.004, q.lx);
}
function flats(ctx: C, q: Site, c: string, floors: number) {
  const s = q.s;
  groundShade(ctx, q, 0.56);
  const h = 0.24 * floors + 0.08;
  slab(ctx, 0.2 * s, -(h + 0.17) * s, 0.16 * s, 0.17 * s, '#a8784e', s * 0.01, q.lx);
  inkPath(ctx, hullPath(s, [[0.18, -(h + 0.165)], [0.28, -(h + 0.26)], [0.38, -(h + 0.165)]]), '#6f4a34', -(h + 0.26) * s, -(h + 0.16) * s, q.lw);
  brickwork(ctx, q, -0.5, 0, 1, h, 'brick', c, 0.026);
  slab(ctx, -0.53 * s, -(h + 0.035) * s, 1.06 * s, 0.05 * s, shade(c, 0.34), 0, q.lx);
  for (let f = 0; f < floors; f++) for (let i = 0; i < 4; i++) {
    if (f === 0 && (i === 1 || i === 2)) continue;
    const on = q.lit && rand(f * 4.3 + i * 2.9) > 0.3;
    const x = -0.43 + i * 0.235;
    const y = 0.22 + f * 0.24;
    slab(ctx, (x - 0.012) * s, -(y + 0.018) * s, 0.174 * s, 0.022 * s, shade(c, 0.4), 0, q.lx);
    paneArt(ctx, x * s, -y * s, 0.15 * s, 0.155 * s, { lit: on, time: q.lit ? 'night' : 'day', frame: '#fffaf0', sill: false, glowAlpha: 0.25, curtains: rand(f * 2.1 + i * 7.7) > 0.5 ? ['#e2857a', '#f0c979', '#8fb6d6'][(f + i) % 3] : undefined });
    if (f > 0 && i % 2 === 0) {
      slab(ctx, (x - 0.025) * s, -(y - 0.155) * s, 0.2 * s, 0.018 * s, '#d9d0c4', 0, q.lx);
      for (let b = 0; b < 9; b++) line(ctx, (x - 0.02 + b * 0.0238) * s, -(y - 0.155) * s, (x - 0.02 + b * 0.0238) * s, -(y - 0.085) * s, '#3a3d48', q.lw);
      line(ctx, (x - 0.025) * s, -(y - 0.085) * s, (x + 0.175) * s, -(y - 0.085) * s, '#3a3d48', s * 0.008);
      if (rand(f + i * 3) > 0.4) circle(ctx, (x + 0.14) * s, -(y - 0.09) * s, 0.026 * s, '#5a9a5c');
    } else if (f > 0) slab(ctx, (x - 0.012) * s, -(y - 0.157) * s, 0.174 * s, 0.018 * s, '#d9d0c4', 0, q.lx);
  }
  doorPaint(ctx, 0, 0, 0.16 * s, 0.21 * s, { color: '#3f5f6e', lit: q.lit, window: true, light: q.light });
  slab(ctx, -0.13 * s, -0.255 * s, 0.26 * s, 0.026 * s, shade(c, -0.3), s * 0.004, q.lx);
  if (q.lit) halo(ctx, 0, -0.22 * s, 0.16 * s, '#ffcf83', 0.6);
  hedge(ctx, q, -0.3, 0.2, 0.08);
  hedge(ctx, q, 0.3, 0.2, 0.08);
}
function civic(ctx: C, q: Site, c: string, sign: string, hospital: boolean, flag: string) {
  const s = q.s;
  groundShade(ctx, q, 0.6);
  const w = { lit: q.lit, time: 'day', frame: '#fffaf0', sill: false, glowAlpha: 0.25 };
  brickwork(ctx, q, -0.54, 0, 1.08, 0.52, hospital ? 'plaster' : 'brick', c, 0.024);
  slab(ctx, -0.56 * s, -0.55 * s, 1.12 * s, 0.035 * s, hospital ? '#7fb6cc' : '#f3e6d2', 0, q.lx);
  for (let r = 0; r < 2; r++) for (const x of [-0.5, -0.38, -0.26, 0.175, 0.295, 0.415]) paneArt(ctx, x * s, -(0.47 - r * 0.24) * s, 0.09 * s, 0.14 * s, w);
  brickwork(ctx, q, -0.155, 0, 0.31, 0.76, hospital ? 'plaster' : 'brick', shade(c, hospital ? 0.3 : -0.06), 0.024);
  if (hospital) {
    slab(ctx, -0.17 * s, -0.79 * s, 0.34 * s, 0.035 * s, '#7fb6cc', 0, q.lx);
    circle(ctx, 0, -0.64 * s, 0.075 * s, '#ffffff', '#d9e2ea', q.lw);
    rect(ctx, -0.015 * s, -0.69 * s, 0.03 * s, 0.1 * s, '#e0463e', s * 0.004);
    rect(ctx, -0.05 * s, -0.655 * s, 0.1 * s, 0.03 * s, '#e0463e', s * 0.004);
  } else {
    roofOf(ctx, q, [[-0.19, -0.75], [0, -0.96], [0.19, -0.75]], '#5f4a56', 0.036);
    circle(ctx, 0, -0.65 * s, 0.066 * s, '#fffaf0', '#8a5638', s * 0.012);
    for (let i = 0; i < 12; i++) circle(ctx, Math.cos((i / 12) * TAU) * 0.05 * s, -0.65 * s + Math.sin((i / 12) * TAU) * 0.05 * s, 0.004 * s, '#4a3850');
    line(ctx, 0, -0.65 * s, 0.022 * s, -0.674 * s, '#4a3850', s * 0.008);
    line(ctx, 0, -0.65 * s, -0.012 * s, -0.692 * s, '#4a3850', s * 0.006);
    pennant(ctx, q, 0.46, -0.55, 0.24, flag);
  }
  signboardArt(ctx, 0, -0.5 * s, 0.29 * s, 0.075 * s, sign, { color: hospital ? '#ffffff' : '#fff3dc', textColor: hospital ? '#c5332c' : '#6b3527', font: 'display' });
  for (const e of [-1, 1]) doorPaint(ctx, e * 0.052 * s, 0, 0.1 * s, 0.25 * s, { color: hospital ? '#5fa3bd' : '#8a4a32', lit: q.lit, window: true, light: q.light });
  slab(ctx, -0.17 * s, -0.33 * s, 0.34 * s, 0.03 * s, hospital ? '#7fb6cc' : '#f3e6d2', s * 0.004, q.lx);
  slab(ctx, -0.16 * s, -0.022 * s, 0.32 * s, 0.024 * s, '#cfc6ba', 0, q.lx);
  for (const x of [-0.45, -0.3, 0.3, 0.45]) hedge(ctx, q, x, 0.14, 0.07);
}
function buildingArt(ctx: C, kindIn: string, x: number, y: number, size: number, oIn: Opts = {}) {
  const named = String(kindIn ?? 'house').toLowerCase().replace(/[\s_-]+/g, '');
  const styled: Record<string, string> = { cottage: 'cottage', home: 'suburban', cabin: 'cabin', hut: 'cabin', mansion: 'mansion', villa: 'modern', modern: 'modern' };
  const kind = styled[named] ? 'house' : named === 'palace' ? 'castle' : named;
  const o: Opts = { ...oIn, ...(styled[named] && !oIn.style ? { style: styled[named] } : {}), ...(oIn.lit ? { night: true } : {}) };
  const k = kind;
  const s = Math.max(10, num(size, 400));
  const t = num(o.t, 0);
  const ow = Math.max(1, s * 0.005);
  const night = !!o.night;
  const q: Site = { s, lx: leftLit(o), lit: night, t, lw: Math.max(1, s * 0.0035), light: o.light };
  const glass = (lit: boolean) => (lit ? '#ffd76a' : night ? '#2b3560' : '#a9d4f0');
  const win = (wx: number, wy: number, w: number, h: number, seed = 0) => {
    const lit = night && rand(seed * 7.3 + wx) > 0.35;
    rect(ctx, wx, wy, w, h, glass(lit), w * 0.06, INK, ow);
    line(ctx, wx + w / 2, wy, wx + w / 2, wy + h, '#ffffff', ow * 1.5);
    line(ctx, wx, wy + h / 2, wx + w, wy + h / 2, '#ffffff', ow * 1.5);
    rect(ctx, wx - w * 0.08, wy + h, w * 1.16, h * 0.08, '#ffffff', 0, INK, ow * 0.7);
  };
  const door = (dx: number, w: number, h: number, c: string) => {
    rect(ctx, dx - w / 2, -h, w, h, c, w * 0.08, INK, ow);
    circle(ctx, dx + w * 0.3, -h * 0.48, w * 0.06, '#e6cf8f');
  };
  const roofTri = (x0: number, x1: number, base: number, peak: number, c: string) => {
    sil(ctx, [{ p: pLine([[x0, base], [(x0 + x1) / 2, peak], [x1, base]], true), fill: c }], ow);
  };
  const walls = (x0: number, w: number, h: number, c: string, base = 0) => {
    const p = new Path2D();
    p.rect(x0, base - h, w, h);
    sil(ctx, [{ p, fill: c }], ow);
  };
  ctx.save();
  ctx.translate(x, y);
  switch (k) {
    case 'house': case 'suburban': default: {
      if (!BUILDINGS.includes(k)) kitNote(`building("${kind}") does not exist, so a house was drawn. Buildings: ${BUILDINGS.join(', ')}.`);
      const style = String(o.style ?? 'suburban');
      const wc = (o.color as string) ?? atTime(['#f2e8cf', '#cfe3f0', '#f6d6c8', '#e3efd6', '#f4e3b5'][Math.floor(rand(num(o.seed, 0) + 2) * 5)]);
      const rc = (o.roof as string) ?? ['#8a3b2e', '#4a5568', '#5a3a26', '#2f4858'][Math.floor(rand(num(o.seed, 0) + 5) * 4)];
      if (style === 'modern') villaArt(ctx, q, (o.color as string) ?? atTime('#f1ece4'));
      else if (style === 'cabin') cabinArt(ctx, q, (o.color as string) ?? atTime('#b0723f'), (o.roof as string) ?? '#5a4654', o.smoke !== false);
      else if (style === 'mansion') mansionArt(ctx, q, wc, rc);
      else niceHouse(ctx, s, wc, rc, t, o);
      break;
    }
    case 'apartment':
      flats(ctx, q, (o.color as string) ?? atTime('#c06a4e'), clamp(Math.round(num(o.floors, 5)), 2, 16));
      break;
    case 'shop': case 'store': case 'cafe': case 'bakery': case 'restaurant':
      shopFront(ctx, q, o, k, (o.color as string) ?? ({ cafe: '#5a7f62', bakery: '#d9734e', restaurant: '#3f5f6e' } as Record<string, string>)[k] ?? '#3f78c8', String(o.sign ?? o.label ?? (brandNow || k[0].toUpperCase() + k.slice(1))));
      break;
    case 'skyscraper': case 'tower': case 'office':
      cityTower(ctx, q, (o.color as string) ?? atTime('#6f93bd'), clamp(num(o.height, 3), 1, 6));
      break;
    case 'school': case 'hospital':
      civic(ctx, q, (o.color as string) ?? atTime(k === 'hospital' ? '#e9f0f4' : '#c4694e'), String(o.sign ?? o.label ?? (k === 'hospital' ? 'HOSPITAL' : 'SCHOOL')), k === 'hospital', isColor(o.flag) ? String(o.flag) : '#4a8fe0');
      break;
    case 'church':
      churchArt(ctx, q, (o.color as string) ?? atTime('#f2e8d8'), (o.roof as string) ?? '#5f6f9a');
      break;
    case 'castle':
      castleArt(ctx, q, (o.color as string) ?? atTime('#c2b8b4'), (o.roof as string) ?? '#4f6fc0', isColor(o.flag) ? String(o.flag) : '#e2504a');
      break;
    case 'barn':
      barnArt(ctx, q, (o.color as string) ?? atTime('#c4473a'), (o.roof as string) ?? '#5b6076');
      break;
    case 'lighthouse': {
      const p = pLine([[-s * 0.16, 0], [-s * 0.1, -s * 1.1], [s * 0.1, -s * 1.1], [s * 0.16, 0]], true);
      sil(ctx, [{ p, fill: '#ffffff' }], ow);
      clipFill(ctx, p, () => {
        for (let i = 0; i < 4; i++) rect(ctx, -s * 0.2, -s * (0.2 + i * 0.28), s * 0.4, s * 0.12, '#d32f2f');
      });
      rect(ctx, -s * 0.12, -s * 1.28, s * 0.24, s * 0.18, '#ffe9a8', 0, INK, ow);
      roofTri(-s * 0.15, s * 0.15, -s * 1.28, -s * 1.42, '#d32f2f');
      const a = t * 1.5;
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = 0.35 * Math.abs(Math.cos(a));
      polygon(ctx, [[0, -s * 1.19], [Math.sign(Math.cos(a)) * s * 2.5, -s * 1.4], [Math.sign(Math.cos(a)) * s * 2.5, -s * 0.95]], '#fff3b0');
      ctx.restore();
      door(0, s * 0.1, s * 0.18, '#5a3a22');
      break;
    }
    case 'windmill': {
      const p = pLine([[-s * 0.2, 0], [-s * 0.12, -s * 0.8], [s * 0.12, -s * 0.8], [s * 0.2, 0]], true);
      sil(ctx, [{ p, fill: (o.color as string) ?? '#e8dcc8' }], ow);
      roofTri(-s * 0.16, s * 0.16, -s * 0.78, -s * 1.0, '#8a4b3a');
      door(0, s * 0.1, s * 0.2, '#5a3a22');
      const a = t * 1.2;
      for (let i = 0; i < 4; i++) {
        const aa = a + (i * Math.PI) / 2;
        ctx.save();
        ctx.translate(0, -s * 0.85);
        ctx.rotate(aa);
        rect(ctx, -s * 0.03, -s * 0.6, s * 0.12, s * 0.5, 'rgba(240,232,215,0.95)', 0, INK, ow);
        line(ctx, 0, 0, 0, -s * 0.62, '#5a3a22', ow * 3);
        ctx.restore();
      }
      circle(ctx, 0, -s * 0.85, s * 0.04, '#5a3a22', INK, ow);
      break;
    }
    case 'tent': {
      const c = (o.color as string) ?? '#f28c28';
      sil(ctx, [{ p: pLine([[-s * 0.5, 0], [0, -s * 0.6], [s * 0.5, 0]], true), fill: c }], ow);
      polygon(ctx, [[-s * 0.12, 0], [0, -s * 0.42], [s * 0.12, 0]], shade(c, -0.4));
      break;
    }
    case 'igloo': {
      ctx.beginPath();
      ctx.arc(0, 0, s * 0.45, Math.PI, TAU);
      ctx.closePath();
      ctx.fillStyle = '#eef6fb';
      ctx.fill();
      ctx.strokeStyle = INK;
      ctx.lineWidth = ow;
      ctx.stroke();
      for (let r = 1; r < 4; r++) line(ctx, -Math.sqrt(1 - (r / 4) ** 2) * s * 0.45, -r * s * 0.11, Math.sqrt(1 - (r / 4) ** 2) * s * 0.45, -r * s * 0.11, '#b8d4e6', ow);
      ctx.beginPath();
      ctx.arc(s * 0.15, 0, s * 0.12, Math.PI, TAU);
      ctx.fillStyle = '#2b3446';
      ctx.fill();
      break;
    }
    case 'factory': {
      walls(-s * 0.5, s, s * 0.45, (o.color as string) ?? '#8a8f99');
      for (let i = 0; i < 4; i++) polygon(ctx, [[-s * 0.5 + i * s * 0.25, -s * 0.45], [-s * 0.5 + i * s * 0.25, -s * 0.62], [-s * 0.25 + i * s * 0.25, -s * 0.45]], '#6c7280', INK, ow);
      rect(ctx, s * 0.3, -s * 0.95, s * 0.1, s * 0.5, '#7a3f2e', 0, INK, ow);
      for (let i = 0; i < 4; i++) {
        const kk = (t * 0.4 + i / 4) % 1;
        ctx.globalAlpha = 0.6 * (1 - kk);
        circle(ctx, s * 0.35 + kk * s * 0.3, -s * 1.0 - kk * s * 0.4, s * (0.05 + kk * 0.1), '#9aa0a8');
        ctx.globalAlpha = 1;
      }
      for (let i = 0; i < 5; i++) win(-s * 0.44 + i * s * 0.18, -s * 0.34, s * 0.12, s * 0.12, i);
      break;
    }
    case 'garage': {
      walls(-s * 0.4, s * 0.8, s * 0.5, (o.color as string) ?? '#e3e0d8');
      roofTri(-s * 0.46, s * 0.46, -s * 0.5, -s * 0.7, '#4a5568');
      rect(ctx, -s * 0.3, -s * 0.38, s * 0.6, s * 0.38, '#d9d4cc', 0, INK, ow);
      for (let i = 1; i < 6; i++) line(ctx, -s * 0.3, -s * 0.38 + i * s * 0.064, s * 0.3, -s * 0.38 + i * s * 0.064, '#b8b2a6', ow);
      break;
    }
  }
  ctx.restore();
}
const BUILDINGS = ['house', 'apartment', 'shop', 'store', 'cafe', 'bakery', 'restaurant', 'skyscraper', 'tower', 'office', 'school', 'hospital', 'church', 'castle', 'barn', 'lighthouse', 'windmill', 'tent', 'igloo', 'factory', 'garage', 'cottage', 'home', 'cabin', 'mansion', 'modern', 'villa', 'palace', 'hut'];

const SKINS = ['#f2c6a0', '#e0ac85', '#c68d63', '#8d5a3b', '#5c3a24', '#f6d3b8'];
const HAIRS = ['#2a1d16', '#5a3a22', '#b5793a', '#e2c178', '#1b1b1b', '#8a8f99', '#7a2f1f'];
const TOPS = ['#3e6fd8', '#d84c3e', '#2f9e6a', '#f2b233', '#7b4fc9', '#e7e1d6', '#2b2f3a', '#e06b9a', '#3aa8c1', '#8a6a4a'];

function filler(i: number, o: Opts = {}): Opts {
  const r = (k: number) => rand(i * 13.7 + k * 3.1);
  const hairStyles = ['short', 'long', 'bob', 'bun', 'curly', 'bald', 'spiky', 'ponytail'];
  return {
    skin: SKINS[Math.floor(r(1) * SKINS.length)],
    hair: HAIRS[Math.floor(r(2) * HAIRS.length)],
    hairStyle: hairStyles[Math.floor(r(3) * hairStyles.length)],
    top: TOPS[Math.floor(r(4) * TOPS.length)],
    glasses: r(5) > 0.78 ? (r(6) > 0.5 ? 'round' : true) : undefined,
    body: r(7) > 0.8 ? 'round' : r(7) < 0.15 ? 'slim' : 'average',
    seed: i,
    ...o,
  };
}

function setCabin(ctx: C, W: number, H: number, t: number, o: Opts) {
  const R = 8;
  const span = Math.max(W * 1.12, H * 1.7);
  const sh = shell(W, H, 0.5 + num(o.vx, 0), num(o.vy, 0.27), R, span, 0.83);
  const night = !!o.night;
  const alarm = o.alarm || o.emergency ? 0.5 + 0.5 * Math.sin(t * 7) : 0;
  const wallC = night ? '#a9adb9' : '#eceef2';
  const binC = night ? '#9a9eaa' : '#dfe2e8';
  const ceilC = night ? '#8d919c' : '#f6f7f9';
  const carpet = colorOr(ctx, o.carpet, '#34457a');
  ctx.fillStyle = '#1b1c22';
  ctx.fillRect(0, 0, W, H);
  const zOf = (zz: number) => (zz - 1) / (R - 1);
  const B = (u: number, v: number) => sh.back(u, v);
  quad(ctx, [sh.wall(-0.62, -0.3, 1), sh.wall(0.62, -0.3, 1), B(0.62, 1), B(-0.62, 1)], ceilC);
  quad(ctx, [[0, 0], [W, 0], sh.wall(0.62, -0.3, 1), sh.wall(-0.62, -0.3, 1)], ceilC);
  for (const s of [-1, 1]) {
    quad(ctx, [s < 0 ? [0, H] : [W, H], sh.wall(s, -0.15, 0), B(s, 0), B(s, 0.62), sh.wall(s, -0.15, 0.62)], shade(wallC, s < 0 ? -0.08 : -0.04));
    quad(ctx, [sh.wall(s, -0.15, 0.62), B(s, 0.62), B(s * 0.82, 0.82), sh.wall(s * 0.82, -0.15, 0.82)], shade(binC, -0.12));
    quad(ctx, [sh.wall(s * 0.82, -0.15, 0.82), B(s * 0.82, 0.82), B(s * 0.62, 1), sh.wall(s * 0.62, -0.15, 1)], binC);
    for (let k = 0; k < 14; k++) {
      const p = sh.wall(s * 0.82, zOf(1.2 + k * 0.5), 0.82);
      const q = sh.wall(s * 0.62, zOf(1.2 + k * 0.5), 1);
      line(ctx, p[0], p[1], q[0], q[1], shade(binC, -0.2), Math.max(1, W * 0.0015));
    }
    const lightA = sh.wall(s * 0.62, -0.15, 0.995);
    const lightB = B(s * 0.62, 0.995);
    line(ctx, lightA[0], lightA[1], lightB[0], lightB[1], alarm ? `rgba(255,${80 + 80 * (1 - alarm)},70,0.9)` : night ? '#8fb6ff' : '#fffdf2', Math.max(2, H * 0.006));
  }
  const bw = B(-0.62, 1);
  const bw2 = B(0.62, 0);
  rect(ctx, bw[0], bw[1], bw2[0] - bw[0], bw2[1] - bw[1], night ? '#7b808c' : '#d4d8df');
  const door = [B(-0.16, 0.85), B(0.16, 0.85), B(0.16, 0), B(-0.16, 0)] as P[];
  quad(ctx, door, night ? '#5f6470' : '#bfc4cc');
  const cur = [B(-0.15, 0.84), B(0.15, 0.84), B(0.15, 0.02), B(-0.15, 0.02)] as P[];
  ctx.save();
  quad(ctx, cur, '#2c3f78');
  for (let i = 1; i < 6; i++) {
    const a = B(-0.15 + i * 0.05, 0.84);
    const b = B(-0.15 + i * 0.05, 0.02);
    line(ctx, a[0], a[1], b[0], b[1], 'rgba(0,0,0,0.18)', Math.max(1, W * 0.002));
  }
  ctx.restore();
  const sg = B(0, 0.93);
  rect(ctx, sg[0] - span * 0.02 / R, sg[1] - span * 0.008 / R, span * 0.04 / R, span * 0.016 / R, '#1aa35a', 2);
  const fl = [sh.wall(-1, -0.15, 0), sh.wall(1, -0.15, 0), B(1, 0), B(-1, 0)] as P[];
  quad(ctx, fl, night ? '#3a3d48' : '#5b5f6b');
  const aisle = [sh.spot(-0.15, -0.15), sh.spot(0.15, -0.15), sh.spot(0.15, 1), sh.spot(-0.15, 1)].map((s) => [s.x, s.y] as P);
  quad(ctx, aisle, carpet);
  ctx.save();
  ctx.beginPath();
  aisle.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.clip();
  for (let k = 0; k < 40; k++) {
    const a = sh.spot(-0.2, zOf(1 + k * 0.18));
    const b = sh.spot(0.2, zOf(1 + k * 0.18));
    line(ctx, a.x, a.y, b.x, b.y, shade(carpet, k % 2 ? 0.08 : -0.08), Math.max(1, H * 0.003 * a.s));
  }
  ctx.restore();
  const rows = Math.round(num(o.rows, 13));
  const rowZZ = (i: number) => (H > W ? 1.9 : 1.32) + i * 0.5;
  const seatU = [-0.79, -0.53, -0.27, 0.27, 0.53, 0.79];
  for (let i = rows - 1; i >= 0; i--) {
    for (const s of [-1, 1]) {
      const zz = rowZZ(i) + 0.18;
      const p = sh.wall(s, zOf(zz), 0.4);
      const q = sh.wall(s, zOf(zz), 0.53);
      const wv = (span / zz) * 0.035;
      const wx = p[0] - (s * wv) / 2;
      const wy = q[1];
      const wh = p[1] - q[1];
      const g = ctx.createLinearGradient(0, wy, 0, wy + wh);
      if (night) {
        g.addColorStop(0, '#050816');
        g.addColorStop(1, '#1a2350');
      } else if (o.storm) {
        g.addColorStop(0, '#2e2a3d');
        g.addColorStop(1, '#585068');
      } else if (o.fire) {
        g.addColorStop(0, '#ff9b3d');
        g.addColorStop(1, '#ffd36b');
      } else {
        g.addColorStop(0, '#5fa9ff');
        g.addColorStop(1, '#d9f0ff');
      }
      rect(ctx, wx - wv * 0.6, wy - wh * 0.12, wv * 1.2, wh * 1.24, shade(wallC, -0.12), wv * 0.5);
      rect(ctx, wx - wv / 2, wy, wv, wh, g as unknown as string, wv * 0.45);
      if (o.storm && Math.floor(t * 5 + i) % 11 === 0) rect(ctx, wx - wv / 2, wy, wv, wh, 'rgba(255,255,255,0.75)', wv * 0.45);
      const shadeK = rand(i * 5 + (s > 0 ? 1 : 0)) > 0.6 ? 0.55 : 0.08;
      rect(ctx, wx - wv / 2, wy, wv, wh * shadeK, shade(wallC, -0.05), wv * 0.45);
    }
  }
  const busy = o.passengers === false ? 0 : num(o.passengers, 0.85);
  const free = new Set<string>((Array.isArray(o.free) ? o.free : []).map((f: unknown) => (Array.isArray(f) ? `${f[0]},${f[1]}` : String(f))));
  const panic = o.panic === true ? 1 : num(o.panic, 0);
  const masks = num(o.masks, 0);
  const seatAt = (row: number, seat: number) => {
    const zz = rowZZ(row);
    const sp = sh.spot(seatU[clamp(Math.round(seat), 0, 5)], zOf(zz));
    return { x: sp.x, y: sp.y, size: sp.h, s: sp.s, z: sp.z };
  };
  const seatC = colorOr(ctx, o.seats, '#2a3b6e');
  const drawRow = (i: number) => {
    for (let k = 0; k < 6; k++) {
      const st = seatAt(i, k);
      const S = st.size;
      const w = S * 0.4;
      rect(ctx, st.x - w / 2, st.y - S * 0.86, w, S * 0.66, seatC, w * 0.22, shade(seatC, -0.35), Math.max(1, S * 0.006));
      rect(ctx, st.x - w * 0.36, st.y - S * 0.84, w * 0.72, S * 0.14, '#eef0f4', w * 0.12);
      rect(ctx, st.x - w * 0.5, st.y - S * 0.28, w, S * 0.08, shade(seatC, 0.08), w * 0.1);
      rect(ctx, st.x - w * 0.46, st.y - S * 0.22, w * 0.92, S * 0.22, shade(seatC, -0.2), w * 0.06);
      const taken = !free.has(`${i},${k}`) && (o.passengers === 'all' || i > 0) && rand(i * 31 + k * 7 + 0.5) < busy;
      if (taken) {
        const id = i * 6 + k;
        const scared = panic > 0 && rand(id * 1.9) < panic;
        const pose = scared ? (rand(id * 2.3) > 0.5 ? 'scared' : 'grab') : rand(id * 3.7) > 0.85 ? 'phone' : rand(id * 4.1) > 0.8 ? 'think' : 'stand';
        const mood = scared ? (rand(id * 5.3) > 0.5 ? 'terrified' : 'scared') : rand(id * 6.1) > 0.7 ? 'sleepy' : rand(id * 7.7) > 0.6 ? 'neutral' : 'smile';
        character(ctx, st.x, st.y, S, filler(id, { t: t + id * 0.37, seated: true, pose, mood, look: [rand(id) - 0.5, 0] }));
      }
      if (masks > 0) {
        const drop = easeOut(seg(masks, rand(i * 9 + k) * 0.3, 1));
        if (drop > 0) {
          const topY = sh.wall(0, zOf(rowZZ(i) - 0.1), 0.82)[1];
          const my = lerp(topY, st.y - S * 0.62, drop);
          const sw = Math.sin(t * 3 + i + k) * S * 0.03 * drop;
          line(ctx, st.x + sw * 0.3, topY, st.x + sw, my, '#d9dbe0', Math.max(1, S * 0.006));
          ellipse(ctx, st.x + sw, my + S * 0.035, S * 0.045, S * 0.05, '#ffd23f', 0, '#1f1a29', Math.max(1, S * 0.004));
        }
      }
    }
    for (const u of [-0.14, 0.14]) {
      const a = seatAt(i, u < 0 ? 2 : 3);
      rect(ctx, (u < 0 ? a.x + a.size * 0.2 : a.x - a.size * 0.26), a.y - a.size * 0.32, a.size * 0.06, a.size * 0.05, shade(seatC, -0.3), a.size * 0.02);
    }
  };
  for (let i = rows - 1; i >= 0; i--) drawRow(i);
  if (alarm) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = `rgba(255,${Math.round(120 + 80 * (1 - alarm))},${Math.round(110 + 80 * (1 - alarm))},1)`;
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  if (night && !alarm) {
    ctx.save();
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = 'rgba(150,160,210,1)';
    ctx.fillRect(0, 0, W, H);
    ctx.restore();
  }
  const aisleAt = (z = 0.1) => {
    const sp = sh.spot(0, z);
    return { x: sp.x, y: sp.y, size: sp.h, s: sp.s, z };
  };
  return {
    ...sh,
    seat: (row = 0, seat = 2) => seatAt(num(row, 0), num(seat, 2)),
    aisle: aisleAt,
    front: (row = 1) => {
      for (let i = Math.min(rows - 1, num(row, 1) - 1); i >= 0; i--) drawRow(i);
    },
    rows,
  };
}

function setStreet(ctx: C, W: number, H: number, t: number, o: Opts) {
  const night = !!o.night;
  const hy = H * (H > W ? 0.58 : 0.62);
  const sk = ctx.createLinearGradient(0, 0, 0, hy);
  sk.addColorStop(0, night ? '#0b1030' : o.sunset ? '#ff8a5c' : '#7ec3ff');
  sk.addColorStop(1, night ? '#2b2f66' : o.sunset ? '#ffd29a' : '#d9f0ff');
  ctx.fillStyle = sk;
  ctx.fillRect(0, 0, W, hy);
  if (!night) for (let i = 0; i < 3; i++) cloud(ctx, ((i * 0.37 + t * 0.01) % 1.3) * W * 1.1 - W * 0.1, H * (0.08 + i * 0.05), W * 0.16, 'rgba(255,255,255,0.85)');
  else for (let i = 0; i < 40; i++) circle(ctx, rand(i) * W, rand(i * 3) * hy * 0.6, Math.max(1, W * 0.0015), '#ffffff');
  city(ctx, W, H, hy - H * 0.12, t, 3, { night });
  const unit = Math.min(W, H) * 0.42;
  const pal = ['#c96b4a', '#e0b36a', '#7f9fb8', '#b48ead', '#8fb996', '#d98c6a', '#9c8a7a'];
  let x = -unit * 0.2;
  let i = 0;
  const base = hy;
  while (x < W) {
    const bw = unit * (0.75 + rand(i * 2.1) * 0.6);
    const bh = unit * (1.1 + rand(i * 3.7) * 0.9);
    const c = pal[i % pal.length];
    rect(ctx, x, base - bh, bw, bh, c);
    rect(ctx, x, base - bh, bw, bh * 0.05, shade(c, -0.2));
    const cols = Math.max(2, Math.round(bw / (unit * 0.22)));
    const rws = Math.max(2, Math.round((bh * 0.75) / (unit * 0.25)));
    for (let r = 0; r < rws; r++)
      for (let cc = 0; cc < cols; cc++) {
        const wx = x + bw * (0.1 + (cc / cols) * 0.85);
        const wy = base - bh + bh * 0.1 + r * unit * 0.25;
        if (wy > base - unit * 0.42) continue;
        const lit = night && rand(i * 17 + r * 5 + cc) > 0.45;
        rect(ctx, wx, wy, bw * 0.6 / cols, unit * 0.14, lit ? '#ffd76a' : night ? '#1d2140' : '#a9d4f0', unit * 0.012, shade(c, -0.35), Math.max(1, unit * 0.006));
      }
    rect(ctx, x + bw * 0.38, base - unit * 0.34, bw * 0.24, unit * 0.34, shade(c, -0.45), unit * 0.02);
    if (rand(i * 9.1) > 0.5) {
      polygon(ctx, [[x + bw * 0.05, base - unit * 0.42], [x + bw * 0.95, base - unit * 0.42], [x + bw * 0.9, base - unit * 0.34], [x + bw * 0.1, base - unit * 0.34]], i % 2 ? '#d84c3e' : '#2f9e6a');
    }
    x += bw;
    i++;
  }
  const walkH = H * 0.07;
  rect(ctx, 0, base, W, walkH, night ? '#5a5d68' : '#c9c4ba');
  for (let k = 0; k < 12; k++) line(ctx, (k / 12) * W, base, (k / 12) * W - W * 0.02, base + walkH, 'rgba(0,0,0,0.12)', Math.max(1, W * 0.0015));
  rect(ctx, 0, base + walkH, W, H * 0.012, '#8d8a84');
  const roadY = base + walkH + H * 0.012;
  rect(ctx, 0, roadY, W, H - roadY, night ? '#24262d' : '#3d4049');
  const dash = W * 0.08;
  const off = (t * num(o.traffic, 0) * W * 0.3) % (dash * 2);
  for (let k = -1; k < W / dash; k += 2) rect(ctx, k * dash - off, roadY + (H - roadY) * 0.45, dash * 0.8, H * 0.008, '#f2e6a0');
  for (let k = 0; k < 3; k++) {
    const lx = W * (0.18 + k * 0.33);
    line(ctx, lx, base + walkH * 0.4, lx, base - unit * 0.9, '#2b2f3a', Math.max(2, unit * 0.025));
    line(ctx, lx, base - unit * 0.9, lx + unit * 0.12, base - unit * 0.95, '#2b2f3a', Math.max(2, unit * 0.02));
    ellipse(ctx, lx + unit * 0.13, base - unit * 0.93, unit * 0.05, unit * 0.025, night ? '#fff2b0' : '#e8e3d0');
    if (night) {
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createRadialGradient(lx + unit * 0.13, base, 0, lx + unit * 0.13, base, unit * 0.6);
      g.addColorStop(0, 'rgba(255,220,140,0.25)');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
      ctx.restore();
    }
  }
  if (o.trees !== false) for (let k = 0; k < 2; k++) tree(ctx, W * (0.02 + k * 0.62), base + walkH * 0.3, unit * 0.9, t, {});
  return {
    floor: base + walkH * 0.6,
    road: roadY + (H - roadY) * 0.6,
    size: unit * 1.25,
    at: (u: number) => ({ x: u * W, y: base + walkH * 0.6, size: unit * 1.25 }),
    front: () => undefined,
  };
}

function setPark(ctx: C, W: number, H: number, t: number, o: Opts) {
  const night = !!o.night;
  const hy = H * (H > W ? 0.5 : 0.55);
  const sk = ctx.createLinearGradient(0, 0, 0, hy);
  sk.addColorStop(0, night ? '#0b1030' : o.sunset ? '#ff8a5c' : '#6fb8ff');
  sk.addColorStop(1, night ? '#2b2f66' : o.sunset ? '#ffd29a' : '#dff3ff');
  ctx.fillStyle = sk;
  ctx.fillRect(0, 0, W, hy + 2);
  if (!night) sun(ctx, W * 0.8, H * 0.12, Math.min(W, H) * 0.06, t);
  else moon(ctx, W * 0.8, H * 0.12, Math.min(W, H) * 0.05);
  city(ctx, W, H, hy, t, 5, { night });
  hills(ctx, W, H, hy + H * 0.02, night ? '#2c4a3a' : '#6fbf73', 2, 0.03);
  const gg = ctx.createLinearGradient(0, hy, 0, H);
  gg.addColorStop(0, night ? '#24432f' : '#5cb85f');
  gg.addColorStop(1, night ? '#1a3323' : '#3f9a48');
  ctx.fillStyle = gg;
  ctx.fillRect(0, hy + H * 0.04, W, H);
  ctx.beginPath();
  ctx.moveTo(W * 0.42, hy + H * 0.04);
  ctx.lineTo(W * 0.58, hy + H * 0.04);
  ctx.lineTo(W * 0.95, H);
  ctx.lineTo(W * 0.05, H);
  ctx.closePath();
  ctx.fillStyle = night ? '#6d6556' : '#d8c59a';
  ctx.fill();
  const unit = Math.min(W, H) * 0.42;
  for (let k = 0; k < 5; k++) tree(ctx, W * (0.05 + k * 0.23) + (k % 2 ? unit * 0.2 : 0), hy + H * 0.06 + (k % 2) * H * 0.02, unit * (0.7 + rand(k) * 0.3), t, {});
  for (let k = 0; k < 60; k++) {
    const gx = rand(k * 1.3) * W;
    const gy = hy + H * 0.06 + rand(k * 2.7) * (H - hy);
    if (Math.abs(gx - W / 2) < (gy - hy) * 0.5) continue;
    line(ctx, gx, gy, gx + Math.sin(t * 2 + k) * 2, gy - unit * 0.04, night ? '#2f5a3c' : '#3e8f45', Math.max(1, unit * 0.008));
  }
  const bx = W * 0.72;
  const by = hy + (H - hy) * 0.45;
  const bs = unit * 1.1;
  rect(ctx, bx - bs * 0.45, by - bs * 0.42, bs * 0.9, bs * 0.05, '#8a5a3a', bs * 0.01);
  rect(ctx, bx - bs * 0.45, by - bs * 0.34, bs * 0.9, bs * 0.05, '#8a5a3a', bs * 0.01);
  rect(ctx, bx - bs * 0.47, by - bs * 0.24, bs * 0.94, bs * 0.04, '#7a4b2a', bs * 0.01);
  for (const dx of [-0.4, 0.4]) rect(ctx, bx + dx * bs - bs * 0.02, by - bs * 0.24, bs * 0.04, bs * 0.24, '#2b2f3a');
  return {
    floor: hy + (H - hy) * 0.55,
    size: unit * 1.2,
    bench: { x: bx, y: by, size: bs },
    at: (u: number, depth = 0.5) => ({ x: u * W, y: hy + (H - hy) * (0.2 + depth * 0.7), size: unit * (0.8 + depth * 0.7) }),
    front: () => undefined,
  };
}

function timeOf(o: Opts): string {
  const v = String(o.time ?? (o.night ? 'night' : o.sunset ? 'sunset' : o.storm ? 'storm' : 'day')).toLowerCase();
  return ['day', 'sunset', 'night', 'dawn', 'storm', 'overcast'].includes(v) ? v : 'day';
}
function tone(c: string, time: string): string {
  if (time === 'night') return mix(c, '#141a44', 0.58);
  if (time === 'sunset') return mix(c, '#ff8a5c', 0.16);
  if (time === 'dawn') return mix(c, '#c9a6d8', 0.15);
  if (time === 'storm' || time === 'overcast') return mix(c, '#4a5060', 0.35);
  return c;
}

function world(W: number, H: number, o: Opts, hk?: number) {
  const hy = H * num(o.horizon, hk ?? (H > W ? 0.5 : 0.55));
  const gy = (d: number) => hy + (H * 0.97 - hy) / (1 + clamp(d, -0.1, 1) * 6);
  const sz = (d: number) => (gy(d) - hy) * 1.1;
  const at = (u = 0.5, d = 0.15) => ({ x: num(u, 0.5) * W, y: gy(num(d, 0.15)), size: sz(num(d, 0.15)), depth: num(d, 0.15) });
  return { hy, gy, sz, at };
}

function skyBox(ctx: C, W: number, H: number, hy: number, t: number, o: Opts) {
  const time = timeOf(o);
  const cols: Record<string, string[]> = {
    day: ['#4f9ff0', '#bfe3ff'], sunset: ['#2f3d84', '#ff8a5c', '#ffd29a'], night: ['#060a22', '#1b2457'], dawn: ['#6f7fd0', '#f7c6b8'], storm: ['#2e3344', '#5d6273'], overcast: ['#8f98a8', '#c9ced6'],
  };
  const g = ctx.createLinearGradient(0, 0, 0, hy);
  const list = cols[time];
  list.forEach((c, i) => g.addColorStop(i / (list.length - 1), c));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, hy + 2);
  const m = Math.min(W, H);
  if (time === 'night') {
    starfield(ctx, W, hy, t, 90, 3);
    if (o.moon !== false) moon(ctx, W * 0.78, hy * 0.25, m * 0.05);
  } else if (time === 'day' && o.sun !== false) sun(ctx, W * 0.8, hy * 0.22, m * 0.05, t);
  else if (time === 'sunset' || time === 'dawn') {
    ctx.save();
    ctx.shadowColor = '#ffb36b';
    ctx.shadowBlur = m * 0.08;
    circle(ctx, W * 0.3, hy - m * 0.02, m * 0.08, '#ffd27a');
    ctx.restore();
  }
  const n = time === 'storm' || time === 'overcast' ? 7 : num(o.clouds, 3);
  for (let i = 0; i < n; i++) {
    const cs = m * (0.22 + rand(i * 4.1) * 0.2);
    const cx = ((rand(i * 2.3) * 1.3 + t * 0.008 * (1 + i * 0.3)) % 1.4) * W - W * 0.2;
    cloud(ctx, cx, hy * (0.12 + rand(i * 7.7) * 0.5), cs, time === 'storm' ? '#525868' : time === 'night' ? 'rgba(90,100,150,0.5)' : time === 'sunset' ? 'rgba(255,214,190,0.9)' : 'rgba(255,255,255,0.92)');
  }
  return time;
}

function weatherFx(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = String(o.weather ?? (timeOf(o) === 'storm' ? 'storm' : ''));
  if (w === 'rain' || w === 'storm') rain(ctx, W, H, t, 220);
  if (w === 'snow') snow(ctx, W, H, t, 160);
  if (w === 'storm' && Math.floor(t * 3) % 7 === 0 && (t * 3) % 1 < 0.25) {
    ctx.fillStyle = 'rgba(255,255,255,0.45)';
    ctx.fillRect(0, 0, W, H);
  }
  if (w === 'fog') {
    const g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, 'rgba(230,235,240,0.75)');
    g.addColorStop(1, 'rgba(230,235,240,0.25)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
}

function groundFill(ctx: C, W: number, H: number, hy: number, near: string, far: string) {
  const g = ctx.createLinearGradient(0, hy, 0, H);
  g.addColorStop(0, far);
  g.addColorStop(1, near);
  ctx.fillStyle = g;
  ctx.fillRect(0, hy, W, H - hy);
}

function treeLine(ctx: C, W: number, y: number, h: number, color: string, seed: number, pine = false) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, y + 2);
  let x = -h * 0.3;
  let i = 0;
  while (x < W + h) {
    const r = h * (0.25 + rand(seed + i) * 0.2);
    if (pine) {
      ctx.lineTo(x, y - h * 0.2);
      ctx.lineTo(x + r * 0.5, y - h * (0.7 + rand(seed + i * 2) * 0.3));
      ctx.lineTo(x + r, y - h * 0.2);
    } else ctx.arc(x + r, y - h * 0.35, r, Math.PI, TAU);
    x += r * (pine ? 1 : 1.5);
    i++;
  }
  ctx.lineTo(W, y + 2);
  ctx.closePath();
  ctx.fill();
}

function fenceRow(ctx: C, x0: number, x1: number, y: number, h: number, color = '#f4f1ea') {
  const ow = Math.max(1, h * 0.04);
  const step = h * 0.45;
  rect(ctx, x0, y - h * 0.7, x1 - x0, h * 0.1, color, 0, INK, ow);
  rect(ctx, x0, y - h * 0.35, x1 - x0, h * 0.1, color, 0, INK, ow);
  for (let x = x0; x <= x1; x += step) polygon(ctx, [[x, y], [x, y - h * 0.9], [x + h * 0.08, y - h], [x + h * 0.16, y - h * 0.9], [x + h * 0.16, y]], color, INK, ow);
}

function setSuburb(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  const night = time === 'night';
  treeLine(ctx, W, w.hy + 2, H * 0.07, tone('#4f8f5a', time), 3);
  groundFill(ctx, W, H, w.hy, tone('#5cae5e', time), tone('#7cc47a', time));
  const dH = 0.62;
  const hs = w.sz(dH);
  const hw = hs * 4;
  const baseY = w.gy(dH);
  const n = Math.ceil(W / (hw * 1.25)) + 2;
  const startX = W / 2 - Math.floor(n / 2) * hw * 1.25;
  const doors: { x: number; y: number; size: number }[] = [];
  const styles = ['suburban', 'cottage', 'suburban', 'modern', 'suburban'];
  for (let i = 0; i < n; i++) {
    const hx = startX + i * hw * 1.25;
    building(ctx, 'house', hx, baseY, hw, { style: o.style ?? styles[i % styles.length], seed: i + num(o.seed, 0), night, t });
    if (i < n - 1) tree(ctx, hx + hw * 0.62, baseY + hs * 0.05, hs * 2.2, t, { leaves: tone('#3f8f4a', time) });
    prop(ctx, 'mailbox', hx - hw * 0.3, w.gy(0.42), w.sz(0.42) * 0.55, {});
    doors.push({ x: hx - hw * 0.08, y: w.gy(0.5), size: w.sz(0.5) });
  }
  const sw0 = w.gy(0.4);
  const sw1 = w.gy(0.3);
  rect(ctx, 0, sw0, W, sw1 - sw0, tone('#d4cfc4', time));
  for (let k = 0; k < 14; k++) line(ctx, (k / 14) * W, sw0, (k / 14) * W - W * 0.01, sw1, 'rgba(0,0,0,0.12)', Math.max(1, W * 0.0012));
  const curb = w.gy(0.28);
  rect(ctx, 0, sw1, W, curb - sw1, tone('#9a958a', time));
  if (o.road !== false) {
    rect(ctx, 0, curb, W, H - curb, tone('#454852', time));
    const dash = W * 0.07;
    const off = (t * num(o.traffic, 0) * W * 0.4) % (dash * 2);
    for (let k = -1; k < W / dash + 1; k += 2) rect(ctx, k * dash - off, curb + (H - curb) * 0.45, dash, H * 0.008, '#f2e6a0');
  }
  if (o.car !== false) vehicle(ctx, 'car', W * 0.15, w.gy(0.36), w.sz(0.36) * 2.4, { color: '#3e6fd8', t: 0, speed: 0, night });
  weatherFx(ctx, W, H, t, o);
  return { ...w, sidewalk: (sw0 + sw1) / 2, floor: (sw0 + sw1) / 2, size: w.sz(0.35), road: curb + (H - curb) * 0.5, doors, front: () => undefined };
}

function setFarm(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  hills(ctx, W, H, w.hy - H * 0.01, tone('#8cc97a', time), 4, 0.04);
  hills(ctx, W, H, w.hy + H * 0.01, tone('#6db35e', time), 7, 0.03);
  groundFill(ctx, W, H, w.hy + H * 0.015, tone('#5aa34f', time), tone('#7cbf6a', time));
  const fy0 = w.gy(0.95);
  const fy1 = w.gy(0.55);
  ctx.save();
  ctx.beginPath();
  ctx.rect(W * 0.45, fy0, W * 0.6, fy1 - fy0);
  ctx.clip();
  rect(ctx, W * 0.45, fy0, W * 0.6, fy1 - fy0, tone('#c9a25a', time));
  for (let k = 0; k < 16; k++) line(ctx, W * (0.5 + k * 0.04), fy0, W * (0.3 + k * 0.08), fy1, tone('#a8823e', time), Math.max(1, W * 0.003));
  ctx.restore();
  const bs = w.sz(0.85);
  building(ctx, 'barn', W * 0.22, w.gy(0.85), bs * 5, { t });
  fenceRow(ctx, 0, W, w.gy(0.4), w.sz(0.4) * 0.6, tone('#d8c3a0', time));
  for (let k = 0; k < 3; k++) tree(ctx, W * (0.1 + k * 0.4), w.gy(0.7), w.sz(0.7) * 2.6, t, { leaves: tone('#3f8f4a', time) });
  const herd = Array.isArray(o.animals) ? (o.animals as string[]) : o.animals === false ? [] : ['cow', 'sheep', 'chicken'];
  herd.slice(0, 6).forEach((a, i) => {
    const d = 0.5 + (i % 3) * 0.08;
    const big = ['cow', 'horse', 'bull', 'donkey'].includes(a) ? 0.9 : ['sheep', 'goat', 'pig'].includes(a) ? 0.6 : 0.35;
    animal(ctx, a, W * (0.62 + (i % 3) * 0.13), w.gy(d), w.sz(d) * big, { t: t + i, pose: i % 2 ? 'eat' : 'stand', facing: i % 2 ? -1 : 1, seed: i });
  });
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setForest(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, clouds: 1 });
  treeLine(ctx, W, w.hy + H * 0.02, H * 0.3, tone('#3d6b52', time), 1, true);
  treeLine(ctx, W, w.hy + H * 0.04, H * 0.24, tone('#2f5a43', time), 5, true);
  groundFill(ctx, W, H, w.hy + H * 0.03, tone('#3f7a3a', time), tone('#4e8a45', time));
  ctx.beginPath();
  ctx.moveTo(W * 0.47, w.hy + H * 0.04);
  ctx.quadraticCurveTo(W * 0.62, w.gy(0.3), W * 0.35, H);
  ctx.lineTo(W * 0.85, H);
  ctx.quadraticCurveTo(W * 0.72, w.gy(0.3), W * 0.53, w.hy + H * 0.04);
  ctx.closePath();
  ctx.fillStyle = tone('#a8855a', time);
  ctx.fill();
  const spots: [number, number][] = [];
  for (let i = 0; i < 14; i++) {
    const d = 0.95 - (i / 14) * 0.75;
    const side = i % 2 ? 1 : -1;
    spots.push([0.5 + side * (0.22 + rand(i * 3.3) * 0.3), d]);
  }
  spots.forEach(([u, d], i) => {
    const kind = rand(i * 5.1) > 0.4 ? 'pine' : 'round';
    tree(ctx, u * W, w.gy(d), w.sz(d) * (kind === 'pine' ? 3.4 : 2.6), t, { kind, leaves: tone(kind === 'pine' ? '#2f6b45' : '#3f8f4a', time), trunk: tone('#6b4423', time) });
    if (rand(i * 9.7) > 0.6) prop(ctx, rand(i) > 0.5 ? 'mushroom' : 'rock', u * W + w.sz(d) * 0.6, w.gy(d - 0.02), w.sz(d) * 0.2, {});
  });
  if (time === 'day') rays(ctx, W * 0.7, -H * 0.05, t, { length: H * 0.9, color: 'rgba(255,250,210,0.12)' });
  if (time === 'night') for (let i = 0; i < 20; i++) {
    const a = 0.5 + 0.5 * Math.sin(t * 3 + i);
    circle(ctx, rand(i * 2.2) * W + Math.sin(t + i) * W * 0.02, w.hy + rand(i * 3.1) * (H - w.hy) * 0.8, Math.max(2, W * 0.004), `rgba(230,255,120,${a})`);
  }
  weatherFx(ctx, W, H, t, o);
  return {
    ...w,
    floor: w.gy(0.15),
    size: w.sz(0.15),
    front: () => {
      tree(ctx, -W * 0.06, H * 1.02, H * 0.9, t, { kind: 'pine', leaves: tone('#244d36', time) });
      prop(ctx, 'bush', W * 1.02, H * 1.0, H * 0.18, { color: tone('#2f6b3a', time) });
    },
  };
}

function setBeach(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  const shore = w.gy(0.5);
  const sg = ctx.createLinearGradient(0, w.hy, 0, shore);
  sg.addColorStop(0, tone('#1f6fb5', time));
  sg.addColorStop(1, tone('#3fb7d9', time));
  ctx.fillStyle = sg;
  ctx.fillRect(0, w.hy, W, shore - w.hy);
  for (let k = 0; k < 6; k++) {
    const y = lerp(w.hy, shore, (k + 0.5) / 6);
    ctx.beginPath();
    for (let i = 0; i <= 40; i++) {
      const x = (i / 40) * W;
      const yy = y + Math.sin(i * 0.9 + t * 2 + k) * H * 0.003 * (k + 1);
      if (i) ctx.lineTo(x, yy);
      else ctx.moveTo(x, yy);
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = Math.max(1, H * 0.002 * (k + 1));
    ctx.stroke();
  }
  groundFill(ctx, W, H, shore, tone('#f2d9a0', time), tone('#e8c98a', time));
  const surf = shore + Math.sin(t * 1.2) * H * 0.008;
  ctx.beginPath();
  ctx.moveTo(0, shore - 1);
  for (let i = 0; i <= 40; i++) ctx.lineTo((i / 40) * W, surf + Math.sin(i * 1.3 + t * 2) * H * 0.006 + H * 0.01);
  ctx.lineTo(W, shore - 1);
  ctx.closePath();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.fill();
  rect(ctx, 0, surf + H * 0.016, W, H * 0.02, tone('#d9b97a', time));
  if (o.boat !== false) boat(ctx, W * 0.75, lerp(w.hy, shore, 0.3), w.sz(0.85) * 2, { t });
  prop(ctx, 'palm', W * 0.08, w.gy(0.3), w.sz(0.3) * 2.4, { t });
  prop(ctx, 'umbrella', W * 0.78, w.gy(0.25), w.sz(0.25) * 1.1, { t });
  rect(ctx, W * 0.66, w.gy(0.22) - w.sz(0.22) * 0.02, w.sz(0.22) * 0.9, w.sz(0.22) * 0.12, '#e63946', w.sz(0.22) * 0.02);
  for (let i = 0; i < 3; i++) animal(ctx, 'seagull', ((t * 0.04 + i * 0.3) % 1.2) * W - W * 0.1, w.hy * (0.3 + i * 0.12), H * 0.04, { pose: 'fly', t: t + i, shadow: false });
  weatherFx(ctx, W, H, t, o);
  return { ...w, shore, floor: w.gy(0.15), size: w.sz(0.15), water: (w.hy + shore) / 2, front: () => undefined };
}

function setMountains(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o, H > W ? 0.55 : 0.6);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  mountains(ctx, W, H, w.hy, tone('#8a9ac0', time), 2, true);
  mountains(ctx, W, H, w.hy + H * 0.02, tone('#64759c', time), 5, time !== 'night');
  treeLine(ctx, W, w.hy + H * 0.03, H * 0.08, tone('#2f5a43', time), 9, true);
  groundFill(ctx, W, H, w.hy + H * 0.03, tone('#5a9a4a', time), tone('#76b45f', time));
  if (o.lake !== false) {
    const ly = w.gy(0.6);
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(W * 0.6, ly, W * 0.4, (ly - w.hy) * 0.5, 0, 0, TAU);
    ctx.fillStyle = tone('#4fa3d1', time);
    ctx.fill();
    ctx.clip();
    for (let k = 0; k < 8; k++) line(ctx, W * (0.3 + rand(k) * 0.5), ly + (k - 4) * H * 0.006, W * (0.35 + rand(k) * 0.5), ly + (k - 4) * H * 0.006, 'rgba(255,255,255,0.35)', Math.max(1, H * 0.002));
    ctx.restore();
  }
  for (let i = 0; i < 4; i++) tree(ctx, W * (0.05 + i * 0.3), w.gy(0.45 + (i % 2) * 0.2), w.sz(0.45 + (i % 2) * 0.2) * 3, t, { kind: 'pine', leaves: tone('#2f6b45', time) });
  prop(ctx, 'rock', W * 0.85, w.gy(0.25), w.sz(0.25) * 0.4, {});
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setDesert(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, clouds: 0 });
  for (let i = 0; i < 3; i++) {
    const mx = W * (0.15 + i * 0.35);
    const mw = W * (0.14 + rand(i) * 0.1);
    const mh = H * (0.06 + rand(i * 3) * 0.05);
    polygon(ctx, [[mx - mw, w.hy + 2], [mx - mw * 0.7, w.hy - mh], [mx + mw * 0.7, w.hy - mh], [mx + mw, w.hy + 2]], tone('#c96f4a', time));
  }
  hills(ctx, W, H, w.hy + H * 0.02, tone('#e8b87a', time), 3, 0.03);
  groundFill(ctx, W, H, w.hy + H * 0.02, tone('#f0c88a', time), tone('#e9b979', time));
  hills(ctx, W, H, w.gy(0.4), tone('#e3ae6c', time), 8, 0.02);
  for (let i = 0; i < 4; i++) {
    const d = 0.25 + i * 0.18;
    prop(ctx, 'cactus', W * (0.12 + ((i * 0.37) % 1) * 0.8), w.gy(d), w.sz(d) * 1.4, { t });
  }
  const tw = ((t * 0.15) % 1.3) - 0.15;
  ctx.save();
  ctx.translate(tw * W, w.gy(0.2) - w.sz(0.2) * 0.12);
  ctx.rotate(t * 4);
  for (let k = 0; k < 8; k++) ellipse(ctx, 0, 0, w.sz(0.2) * 0.12, w.sz(0.2) * 0.05, 'rgba(0,0,0,0)', k * 0.4, tone('#8a6a3a', time), Math.max(1, W * 0.002));
  ctx.restore();
  prop(ctx, 'rock', W * 0.7, w.gy(0.12), w.sz(0.12) * 0.35, { color: '#b5835a' });
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setSnow(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, time: o.time ?? 'overcast' });
  mountains(ctx, W, H, w.hy, tone('#b8c6da', time), 4, true);
  groundFill(ctx, W, H, w.hy, '#f4f8fc', tone('#dfe8f2', time));
  hills(ctx, W, H, w.gy(0.5), '#ffffff', 6, 0.02);
  for (let i = 0; i < 6; i++) {
    const d = 0.3 + (i % 3) * 0.22;
    const x = W * (0.05 + i * 0.18);
    tree(ctx, x, w.gy(d), w.sz(d) * 3, t, { kind: 'pine', leaves: tone('#2f5a43', time) });
    const s = w.sz(d) * 3;
    polygon(ctx, [[x - s * 0.3, w.gy(d) - s * 0.5], [x, w.gy(d) - s * 0.82], [x + s * 0.3, w.gy(d) - s * 0.5], [x, w.gy(d) - s * 0.6]], '#ffffff');
  }
  if (o.cabin !== false) building(ctx, 'house', W * 0.72, w.gy(0.7), w.sz(0.7) * 4, { style: 'cabin', t, night: time === 'night' });
  if (o.snowman !== false) prop(ctx, 'snowman', W * 0.25, w.gy(0.2), w.sz(0.2) * 0.8, { t });
  snow(ctx, W, H, t, 140);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setUnderwater(ctx: C, W: number, H: number, t: number, o: Opts) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, o.deep ? '#0a2a52' : '#2b8fd0');
  g.addColorStop(1, o.deep ? '#03101f' : '#0b3d6e');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  rays(ctx, W * 0.5, -H * 0.1, t, { length: H * 1.1, color: 'rgba(200,240,255,0.10)', count: 7 });
  const floor = H * 0.82;
  hills(ctx, W, H, floor, '#d9c08a', 2, 0.02);
  for (let i = 0; i < 9; i++) {
    const kx = W * (0.04 + i * 0.12);
    const kh = H * (0.25 + rand(i) * 0.25);
    ctx.beginPath();
    ctx.moveTo(kx, floor + H * 0.02);
    for (let k = 1; k <= 12; k++) ctx.lineTo(kx + Math.sin(t * 1.5 + k * 0.6 + i) * W * 0.012 * (k / 12), floor - (k / 12) * kh);
    ctx.strokeStyle = i % 2 ? '#2e8b57' : '#3fa66a';
    ctx.lineWidth = Math.max(3, W * 0.012);
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  const coral = ['#ff6f61', '#ffb347', '#c86dd7', '#ff8fb1'];
  for (let i = 0; i < 6; i++) {
    const cx = W * (0.08 + i * 0.17);
    const cs = Math.min(W, H) * (0.08 + rand(i * 3) * 0.06);
    const col = coral[i % coral.length];
    if (i % 2) for (let k = 0; k < 5; k++) line(ctx, cx, floor, cx + (k - 2) * cs * 0.25, floor - cs * (0.6 + rand(k + i) * 0.5), col, cs * 0.12);
    else {
      circle(ctx, cx, floor - cs * 0.3, cs * 0.45, col, INK, Math.max(1, cs * 0.03));
      for (let k = 0; k < 6; k++) circle(ctx, cx + Math.cos(k) * cs * 0.25, floor - cs * 0.3 + Math.sin(k) * cs * 0.25, cs * 0.06, shade(col, -0.2));
    }
  }
  prop(ctx, 'rock', W * 0.85, floor + H * 0.02, Math.min(W, H) * 0.12, { color: '#6b7280' });
  if (o.fish !== false) for (let i = 0; i < 7; i++) fish(ctx, ((t * 0.05 * (1 + (i % 3) * 0.3) + i * 0.17) % 1.2) * W - W * 0.1, H * (0.2 + (i % 4) * 0.13), Math.min(W, H) * 0.06, t + i, ['#ffb703', '#fb8500', '#8ecae6', '#ff6f91'][i % 4], 1);
  for (let i = 0; i < 25; i++) {
    const k = (t * (0.08 + rand(i) * 0.08) + rand(i * 7)) % 1;
    circle(ctx, rand(i * 3) * W + Math.sin(t * 2 + i) * W * 0.01, H - k * H * 1.1, Math.max(2, W * (0.003 + rand(i) * 0.005)), 'rgba(255,255,255,0.45)');
  }
  return { floor: floor + H * 0.03, size: H * 0.3, at: (u = 0.5, d = 0) => ({ x: num(u, 0.5) * W, y: floor + H * 0.03 - num(d, 0) * H * 0.3, size: H * 0.3 }), front: () => undefined };
}

function setSpace(ctx: C, W: number, H: number, t: number, o: Opts) {
  gradient(ctx, W, H, ['#05030f', '#120a2e']);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 3; i++) {
    const g = ctx.createRadialGradient(W * (0.2 + i * 0.3), H * (0.3 + i * 0.2), 0, W * (0.2 + i * 0.3), H * (0.3 + i * 0.2), Math.max(W, H) * 0.4);
    g.addColorStop(0, ['rgba(140,60,200,0.25)', 'rgba(40,120,220,0.2)', 'rgba(220,60,120,0.18)'][i]);
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();
  starfield(ctx, W, H, t, 260, 7);
  const m = Math.min(W, H);
  if (o.earth !== false) {
    const ex = W * 0.5;
    const ey = H * 1.15;
    const er = Math.max(W, H) * 0.55;
    circle(ctx, ex, ey, er, '#2a6fd6');
    ctx.save();
    ctx.beginPath();
    ctx.arc(ex, ey, er, 0, TAU);
    ctx.clip();
    for (let i = 0; i < 6; i++) ellipse(ctx, ex + (rand(i) - 0.5) * er * 1.6, ey - er * (0.75 + rand(i * 3) * 0.2), er * 0.2, er * 0.06, '#3fa34d', rand(i) * 2);
    for (let i = 0; i < 6; i++) ellipse(ctx, ex + ((rand(i * 5) - 0.5 + t * 0.01) % 1) * er * 1.6, ey - er * (0.85 + rand(i * 9) * 0.12), er * 0.15, er * 0.03, 'rgba(255,255,255,0.75)');
    ctx.restore();
    ctx.save();
    ctx.shadowColor = '#8fd3ff';
    ctx.shadowBlur = m * 0.05;
    ctx.beginPath();
    ctx.arc(ex, ey, er, 0, TAU);
    ctx.strokeStyle = 'rgba(143,211,255,0.7)';
    ctx.lineWidth = m * 0.008;
    ctx.stroke();
    ctx.restore();
  }
  planet(ctx, W * 0.8, H * 0.18, m * 0.07, '#e0a45a', true);
  moon(ctx, W * 0.15, H * 0.12, m * 0.04);
  return { floor: H * 0.6, size: H * 0.3, center: { x: W / 2, y: H * 0.5 }, at: (u = 0.5, v = 0.5) => ({ x: num(u, 0.5) * W, y: num(v, 0.5) * H, size: H * 0.3 }), front: () => undefined };
}

function setSkyFall(ctx: C, W: number, H: number, t: number, o: Opts) {
  const time = timeOf(o);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, tone('#3d8ee8', time));
  g.addColorStop(1, tone('#bfe3ff', time));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  const fall = num(o.fall, 0);
  const fly = num(o.fly, fall ? 0 : 0.5);
  if (o.ground) {
    const gy = H * (0.95 - clamp(num(o.ground, 0.5), 0, 1) * 0.5);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, gy, W, H - gy);
    ctx.clip();
    const cols = ['#6db35e', '#8cc97a', '#c9a25a', '#5aa34f', '#a8c96a'];
    const cell = W * 0.12;
    for (let i = 0; i < 12; i++) for (let k = 0; k < 8; k++) rect(ctx, i * cell - cell, gy + k * cell * 0.4, cell * 0.98, cell * 0.38, tone(cols[(i * 3 + k) % cols.length], time));
    ctx.restore();
    ctx.fillStyle = 'rgba(190,225,255,0.45)';
    ctx.fillRect(0, gy, W, H - gy);
  }
  for (let i = 0; i < 12; i++) {
    const sp = 0.6 + rand(i) * 0.8;
    const cy = (((rand(i * 3) - t * fall * 0.25 * sp) % 1.3) + 1.3) % 1.3;
    const cx = (((rand(i * 5) - t * fly * 0.08 * sp) % 1.3) + 1.3) % 1.3;
    cloud(ctx, cx * W - W * 0.15, cy * H * 1.2 - H * 0.1, Math.min(W, H) * (0.2 + rand(i * 7) * 0.3) * sp, time === 'storm' ? 'rgba(90,96,110,0.9)' : 'rgba(255,255,255,0.9)');
  }
  if (fall) speedLines(ctx, W, H, t, { color: 'rgba(255,255,255,0.35)' });
  return { center: { x: W / 2, y: H / 2 }, size: H * 0.35, at: (u = 0.5, v = 0.6) => ({ x: num(u, 0.5) * W, y: num(v, 0.6) * H, size: H * 0.35 }), front: () => undefined };
}

function setJungle(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, { ...o, clouds: 1 });
  treeLine(ctx, W, w.hy + H * 0.05, H * 0.35, tone('#1f5a3a', time), 2);
  treeLine(ctx, W, w.hy + H * 0.08, H * 0.28, tone('#2a7044', time), 6);
  groundFill(ctx, W, H, w.hy + H * 0.07, tone('#3a6b2a', time), tone('#4f8a35', time));
  if (o.river !== false) {
    ctx.beginPath();
    ctx.moveTo(W * 0.45, w.hy + H * 0.08);
    ctx.quadraticCurveTo(W * 0.3, w.gy(0.4), W * 0.5, H);
    ctx.lineTo(W * 0.85, H);
    ctx.quadraticCurveTo(W * 0.5, w.gy(0.4), W * 0.55, w.hy + H * 0.08);
    ctx.closePath();
    ctx.fillStyle = tone('#3f9aa8', time);
    ctx.fill();
  }
  for (let i = 0; i < 6; i++) {
    const vx = W * (0.05 + i * 0.18);
    ctx.beginPath();
    ctx.moveTo(vx, 0);
    ctx.quadraticCurveTo(vx + Math.sin(t + i) * W * 0.02, H * 0.15, vx + W * 0.01, H * (0.18 + rand(i) * 0.2));
    ctx.strokeStyle = tone('#2f6b2a', time);
    ctx.lineWidth = Math.max(2, W * 0.005);
    ctx.stroke();
    circle(ctx, vx + W * 0.01, H * (0.18 + rand(i) * 0.2), W * 0.012, tone('#4caf50', time));
  }
  for (let i = 0; i < 5; i++) prop(ctx, 'palm', W * (0.05 + i * 0.24), w.gy(0.3 + (i % 2) * 0.3), w.sz(0.3 + (i % 2) * 0.3) * 2.6, { t });
  weatherFx(ctx, W, H, t, o);
  return {
    ...w,
    floor: w.gy(0.15),
    size: w.sz(0.15),
    front: () => {
      for (const sd of [0, 1]) for (let k = 0; k < 4; k++) {
        const lx = sd ? W * 1.02 : -W * 0.02;
        const ly = H * (0.55 + k * 0.12);
        ellipse(ctx, lx, ly, W * 0.16, H * 0.035, tone(k % 2 ? '#2f7a3a' : '#256b30', time), (sd ? 1 : -1) * (0.5 + k * 0.2) + Math.sin(t + k) * 0.05);
      }
    },
  };
}

function setField(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o, H > W ? 0.4 : 0.45);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  const standTop = w.hy - H * 0.12;
  rect(ctx, 0, standTop, W, w.hy - standTop + H * 0.02, tone('#3a3f52', time));
  crowd(ctx, W / 2, w.hy, W * 1.1, H * 0.045, 60, t, { cheer: o.cheer ?? true });
  for (const fx2 of [0.1, 0.9]) {
    line(ctx, W * fx2, standTop, W * fx2, standTop - H * 0.15, '#c9ced8', Math.max(2, W * 0.004));
    rect(ctx, W * fx2 - W * 0.04, standTop - H * 0.18, W * 0.08, H * 0.03, '#fffbe6', 3, INK, 1);
  }
  groundFill(ctx, W, H, w.hy + H * 0.02, tone('#3f9a48', time), tone('#5cb85f', time));
  for (let k = 0; k < 8; k++) if (k % 2) {
    const a = w.gy(1 - k / 8);
    const b = w.gy(1 - (k + 1) / 8);
    rect(ctx, 0, a, W, b - a, 'rgba(255,255,255,0.06)');
  }
  line(ctx, 0, w.gy(0.5), W, w.gy(0.5), '#ffffff', Math.max(2, H * 0.004));
  ctx.beginPath();
  ctx.ellipse(W / 2, w.gy(0.5), W * 0.18, (w.gy(0.45) - w.gy(0.55)) * 1.2, 0, 0, TAU);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(2, H * 0.004);
  ctx.stroke();
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), front: () => undefined };
}

function setRoad(ctx: C, W: number, H: number, t: number, o: Opts) {
  const w = world(W, H, o);
  const time = skyBox(ctx, W, H, w.hy, t, o);
  mountains(ctx, W, H, w.hy, tone('#7d8fb8', time), 6, false);
  groundFill(ctx, W, H, w.hy, tone('#5aa34f', time), tone('#7cbf6a', time));
  const vx = W / 2;
  ctx.beginPath();
  ctx.moveTo(vx - W * 0.01, w.hy);
  ctx.lineTo(vx + W * 0.01, w.hy);
  ctx.lineTo(W * 1.1, H);
  ctx.lineTo(-W * 0.1, H);
  ctx.closePath();
  ctx.fillStyle = tone('#3d4049', time);
  ctx.fill();
  const spd = num(o.speed, 1);
  for (let k = 0; k < 12; k++) {
    const z = (((k / 12 - t * spd * 0.4) % 1) + 1) % 1;
    const y0 = w.hy + (H - w.hy) * Math.pow(z, 2.2);
    const y1 = w.hy + (H - w.hy) * Math.pow(Math.min(1, z + 0.04), 2.2);
    const wd = (y: number) => ((y - w.hy) / (H - w.hy)) * W * 0.015;
    polygon(ctx, [[vx - wd(y0), y0], [vx + wd(y0), y0], [vx + wd(y1), y1], [vx - wd(y1), y1]], '#f2e6a0');
  }
  for (let k = 0; k < 8; k++) {
    const z = (((k / 8 - t * spd * 0.4) % 1) + 1) % 1;
    const y = w.hy + (H - w.hy) * Math.pow(z, 2.2);
    const off = ((y - w.hy) / (H - w.hy)) * W * 0.75;
    const sz = ((y - w.hy) / (H - w.hy)) * H * 0.5;
    if (sz < 4) continue;
    tree(ctx, vx - off - sz * 0.3, y, sz, t, { leaves: tone('#3f8f4a', time) });
    tree(ctx, vx + off + sz * 0.3, y, sz, t, { kind: 'pine', leaves: tone('#2f6b45', time) });
  }
  weatherFx(ctx, W, H, t, o);
  return { ...w, floor: w.gy(0.15), size: w.sz(0.15), lane: (side = 1) => ({ x: vx + num(side, 1) * W * 0.18, y: H * 0.9, size: H * 0.35 }), front: () => undefined };
}

const ITEM_W: Record<string, number> = { window: 0.34, door: 0.24, sofa: 0.5, armchair: 0.24, tv: 0.34, bed: 0.55, desk: 0.38, table: 0.42, shelf: 0.3, bookshelf: 0.3, plant: 0.14, lamp: 0.1, fridge: 0.2, counter: 0.5, stove: 0.22, sink: 0.24, painting: 0.24, clock: 0.12, wardrobe: 0.28, fireplace: 0.34, whiteboard: 0.44, poster: 0.18, cabinet: 0.24, storeshelf: 0.4, register: 0.3, piano: 0.36, bathtub: 0.45, toilet: 0.14 };

function setRoomBuilt(ctx: C, W: number, H: number, t: number, o: Opts) {
  const fk = String(o.floor ?? 'wood');
  const floorC = (o.floorColor as string) ?? (fk === 'tiles' ? '#d9d4cc' : fk === 'carpet' ? '#6b7a99' : fk === 'concrete' ? '#9a9a9a' : '#a7744d');
  const sh = roomShell(ctx, W, H, { wall: o.wall ?? '#e9dfcf', floor: floorC, floorKind: fk === 'concrete' ? 'none' : fk, rug: o.rug, lights: o.lights, night: o.night });
  const items: string[] = (Array.isArray(o.items) ? o.items : ['window', 'sofa', 'plant']).map((s: unknown) => String(s).toLowerCase().replace(/[\s_-]+/g, ''));
  const total = items.reduce((a, it) => a + (ITEM_W[it] ?? 0.24) + 0.06, -0.06);
  const span = Math.min(1.9, total);
  let u = -span / 2;
  const scale = total > 1.9 ? 1.9 / total : 1;
  const anchors: Record<string, Spot> = {};
  const later: (() => void)[] = [];
  const night = !!o.night;
  const wood = '#8a5a3a';
  for (const it of items) {
    const iw = (ITEM_W[it] ?? 0.24) * scale;
    const u0 = u;
    const u1 = u + iw;
    const mid = (u0 + u1) / 2;
    const bp = (uu: number, v: number) => sh.back(uu, v);
    const z = 0.9;
    const spot = sh.spot(mid, 0.72);
    anchors[it] = spot;
    switch (it) {
      case 'window':
        wallWindow(ctx, sh, 0, u0, u1, 0.32, 0.82, { t, night, view: o.view, city: o.view === 'city' });
        break;
      case 'door':
        quad(ctx, [bp(u0, 0.72), bp(u1, 0.72), bp(u1, 0), bp(u0, 0)], '#7a4a2a', INK, 2);
        circle(ctx, bp(u1 - iw * 0.18, 0.35)[0], bp(u1, 0.35)[1], Math.max(2, W * 0.004), '#e6cf8f');
        break;
      case 'painting':
      case 'poster':
        frameArt(ctx, [bp(u0, 0.78), bp(u1, 0.78), bp(u1, 0.5), bp(u0, 0.5)], ['#4f9da6', '#f2a65a', '#c86dd7'][Math.floor(rand(u0 * 10) * 3)]);
        break;
      case 'clock': {
        const c = bp(mid, 0.7);
        prop(ctx, 'clock', c[0], c[1] + (W / sh.R) * 0.03, (W / sh.R) * 0.07 * (W > H ? 1 : 1.6), { t });
        break;
      }
      case 'whiteboard': {
        quad(ctx, [bp(u0, 0.8), bp(u1, 0.8), bp(u1, 0.42), bp(u0, 0.42)], '#ffffff', '#9aa3ad', 3);
        if (o.board) {
          const a = bp(u0, 0.8);
          const b = bp(u1, 0.42);
          text(ctx, String(o.board), (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, { size: (b[0] - a[0]) * 0.09, color: '#1e3a8a', font: 'hand', maxWidth: (b[0] - a[0]) * 0.9 });
        }
        break;
      }
      case 'tv': {
        const a = bp(u0, 0.66);
        const b = bp(u1, 0.38);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#111318', (b[0] - a[0]) * 0.02, INK, 2);
        ctx.save();
        ctx.beginPath();
        ctx.rect(a[0] + 4, a[1] + 4, b[0] - a[0] - 8, b[1] - a[1] - 8);
        ctx.clip();
        if (typeof o.screen === 'function') asPaint(o.screen)(ctx, a[0] + 4, a[1] + 4, b[0] - a[0] - 8, b[1] - a[1] - 8);
        else gradient(ctx, W, H, ['#1d4ed8', '#9333ea']);
        ctx.restore();
        boxIn(ctx, sh, u0, u1, z, z + 0.08, 0.28, wood, shade(wood, -0.2), shade(wood, -0.35));
        break;
      }
      case 'shelf':
      case 'bookshelf': {
        const a = bp(u0, 0.85);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#5a3a26', 3, INK, 2);
        for (let r = 0; r < 4; r++) {
          const y = lerp(a[1], b[1], (r + 1) / 4.2);
          rect(ctx, a[0], y, b[0] - a[0], Math.max(2, H * 0.005), '#3b2618');
          let bx = a[0] + (b[0] - a[0]) * 0.06;
          for (let k = 0; k < 8 && bx < b[0] - (b[0] - a[0]) * 0.12; k++) {
            const bw = (b[0] - a[0]) * (0.06 + rand(r * 9 + k) * 0.05);
            const hh = (b[1] - a[1]) * (0.13 + rand(k * 3 + r) * 0.06);
            rect(ctx, bx, y - hh, bw, hh, ['#c0392b', '#2e86de', '#f6b93b', '#38ada9', '#8e44ad'][(r + k) % 5], 2);
            bx += bw + (b[0] - a[0]) * 0.015;
          }
        }
        break;
      }
      case 'storeshelf': {
        const a = bp(u0, 0.7);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#e8e8ec', 2, INK, 2);
        for (let r = 0; r < 4; r++) {
          const y = lerp(a[1], b[1], (r + 1) / 4.3);
          rect(ctx, a[0], y, b[0] - a[0], Math.max(2, H * 0.006), '#9aa3ad');
          for (let k = 0; k < 7; k++) {
            const bw = (b[0] - a[0]) / 8.5;
            rect(ctx, a[0] + (k + 0.4) * bw * 1.15, y - (b[1] - a[1]) * 0.15, bw * 0.85, (b[1] - a[1]) * 0.15, ['#e63946', '#f2b233', '#2a9d8f', '#3e6fd8', '#ff8fb1'][(r * 3 + k) % 5], 2);
          }
        }
        break;
      }
      case 'fridge': {
        const a = bp(u0, 0.78);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#dfe4ea', (b[0] - a[0]) * 0.08, INK, 2);
        line(ctx, a[0], lerp(a[1], b[1], 0.35), b[0], lerp(a[1], b[1], 0.35), '#9aa3ad', 2);
        line(ctx, b[0] - (b[0] - a[0]) * 0.15, lerp(a[1], b[1], 0.15), b[0] - (b[0] - a[0]) * 0.15, lerp(a[1], b[1], 0.28), '#9aa3ad', 3);
        break;
      }
      case 'wardrobe':
      case 'cabinet': {
        const a = bp(u0, it === 'wardrobe' ? 0.8 : 0.4);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#7a4e2d', 3, INK, 2);
        line(ctx, (a[0] + b[0]) / 2, a[1], (a[0] + b[0]) / 2, b[1], INK, 2);
        break;
      }
      case 'fireplace': {
        const a = bp(u0, 0.5);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#b5654a', 2, INK, 2);
        rect(ctx, a[0] - (b[0] - a[0]) * 0.05, a[1], (b[0] - a[0]) * 1.1, (b[1] - a[1]) * 0.1, '#7a3f2e', 2, INK, 2);
        const fx0 = a[0] + (b[0] - a[0]) * 0.2;
        const fw = (b[0] - a[0]) * 0.6;
        const fy = lerp(a[1], b[1], 0.35);
        rect(ctx, fx0, fy, fw, b[1] - fy, '#2b1d16');
        for (let k = 0; k < 3; k++) {
          const fl = 0.7 + 0.3 * Math.sin(t * 9 + k * 2);
          polygon(ctx, [[fx0 + fw * (0.2 + k * 0.25), b[1]], [fx0 + fw * (0.3 + k * 0.25), b[1] - (b[1] - fy) * 0.8 * fl], [fx0 + fw * (0.4 + k * 0.25), b[1]]], k === 1 ? '#ffd23f' : '#ff7a3d');
        }
        break;
      }
      case 'piano': {
        const a = bp(u0, 0.42);
        const b = bp(u1, 0);
        rect(ctx, a[0], a[1], b[0] - a[0], b[1] - a[1], '#1b1b22', 3, INK, 2);
        rect(ctx, a[0], lerp(a[1], b[1], 0.45), b[0] - a[0], (b[1] - a[1]) * 0.1, '#ffffff');
        for (let k = 0; k < 14; k++) if (k % 7 !== 2 && k % 7 !== 6) rect(ctx, a[0] + ((k + 0.7) / 14) * (b[0] - a[0]), lerp(a[1], b[1], 0.45), (b[0] - a[0]) * 0.03, (b[1] - a[1]) * 0.06, '#111111');
        break;
      }
      default:
        later.push(() => {
          if (it === 'sofa' || it === 'armchair') {
            const back0 = sh.spot(u0, 0.98);
            const back1 = sh.spot(u1, 0.98);
            rect(ctx, back0.x, back0.y - back0.h * 0.5, back1.x - back0.x, back0.h * 0.32, (o.sofa as string) ?? '#4a6fa5', (back1.x - back0.x) * 0.06, INK, 2);
            boxIn(ctx, sh, u0, u1, 0.82, 0.98, 0.26, (o.sofa as string) ?? '#4a6fa5', shade((o.sofa as string) ?? '#4a6fa5', -0.15), shade((o.sofa as string) ?? '#4a6fa5', -0.3));
            anchors[it] = sh.spot(mid, 0.86);
          } else if (it === 'bed') {
            boxIn(ctx, sh, u0, u1, 0.5, 0.98, 0.3, '#f2f2f7', '#c9c9d6', '#b0b0c0');
            boxIn(ctx, sh, u0, u1, 0.5, 0.78, 0.31, '#6c8cd5', '#5a78c0', '#4a65a8');
            const pil = sh.spot(mid, 0.92);
            ellipse(ctx, pil.x, pil.y - pil.h * 0.33, (sh.spot(u1, 0.92).x - sh.spot(u0, 0.92).x) * 0.3, pil.h * 0.05, '#ffffff', 0, INK, 1);
            anchors[it] = sh.spot(mid, 0.72);
          } else if (it === 'desk' || it === 'table' || it === 'counter' || it === 'register') {
            const h = it === 'counter' || it === 'register' ? 0.52 : 0.44;
            const c = it === 'counter' ? '#e7e2d8' : wood;
            boxIn(ctx, sh, u0, u1, 0.62, 0.8, h, c, shade(c, -0.2), shade(c, -0.35));
            if (it === 'register') {
              const r = sh.spot(mid, 0.72);
              rect(ctx, r.x - r.h * 0.08, r.y - r.h * 0.62, r.h * 0.16, r.h * 0.1, '#2b2f3a', 3, INK, 1);
            }
            anchors[it] = sh.spot(mid, 0.55);
          } else if (it === 'stove' || it === 'sink') {
            boxIn(ctx, sh, u0, u1, 0.82, 0.98, 0.52, it === 'stove' ? '#3a3d48' : '#e7e2d8', '#c9ced8', '#aeb4bd');
          } else if (it === 'plant') {
            const p = sh.spot(mid, 0.9);
            plant(ctx, p.x, p.y, p.h * 0.6);
          } else if (it === 'lamp') {
            const p = sh.spot(mid, 0.9);
            prop(ctx, 'lamp', p.x, p.y, p.h * 0.85, {});
          } else if (it === 'bathtub') {
            boxIn(ctx, sh, u0, u1, 0.72, 0.98, 0.3, '#ffffff', '#e8eef2', '#cfd8de');
          } else if (it === 'toilet') {
            const p = sh.spot(mid, 0.92);
            rect(ctx, p.x - p.h * 0.1, p.y - p.h * 0.5, p.h * 0.2, p.h * 0.22, '#ffffff', p.h * 0.03, INK, 1);
            ellipse(ctx, p.x, p.y - p.h * 0.22, p.h * 0.13, p.h * 0.06, '#ffffff', 0, INK, 1);
            rect(ctx, p.x - p.h * 0.07, p.y - p.h * 0.22, p.h * 0.14, p.h * 0.22, '#ffffff', 0, INK, 1);
          } else kitNote(`Room item "${it}" does not exist. Items: ${Object.keys(ITEM_W).join(', ')}.`);
        });
    }
    u = u1 + 0.06 * scale;
  }
  later.forEach((f) => f());
  return { ...sh, items: anchors, stand: (uu = 0, z = 0.4) => sh.spot(num(uu, 0), num(z, 0.4)), at: (uu = 0.5, z = 0.4) => sh.spot((num(uu, 0.5) - 0.5) * 2 * (W / (W * sh.R)) * sh.R * 0.95, num(z, 0.4)), floor: sh.spot(0, 0.4).y, size: sh.spot(0, 0.4).h, front: () => undefined };
}

const SETS: Record<string, (ctx: C, W: number, H: number, t: number, o: Opts) => Record<string, unknown>> = {
  room: setRoomBuilt, interior: setRoomBuilt, store: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#f4f1ea', items: ['storeshelf', 'storeshelf', 'register'], ...o }),
  shop: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#f4f1ea', items: ['storeshelf', 'storeshelf', 'register'], ...o }),
  cafe: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'wood', wall: '#e8d5bf', items: ['window', 'counter', 'painting', 'plant'], ...o }),
  restaurant: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#7a2f2a', items: ['painting', 'window', 'table', 'plant'], ...o }),
  bathroom: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'tiles', wall: '#cfe6ee', items: ['bathtub', 'sink', 'toilet'], ...o }),
  library: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'carpet', wall: '#e9dfcf', items: ['bookshelf', 'bookshelf', 'window', 'bookshelf'], ...o }),
  garage: (c, W, H, t, o) => setRoomBuilt(c, W, H, t, { floor: 'concrete', wall: '#c9c4ba', items: ['cabinet', 'shelf', 'door'], ...o }),
  suburb: setSuburb, neighborhood: setSuburb, houses: setSuburb, farm: setFarm, countryside: setFarm, village: setFarm,
  forest: setForest, woods: setForest, beach: setBeach, island: setBeach, mountains: setMountains, mountain: setMountains, lake: setMountains,
  desert: setDesert, snow: setSnow, winter: setSnow, underwater: setUnderwater, ocean: setUnderwater, sea: setUnderwater, space: setSpace,
  sky: setSkyFall, air: setSkyFall, clouds: setSkyFall, jungle: setJungle, rainforest: setJungle, field: setField, stadium: setField, road: setRoad, highway: setRoad,
  cabin: setCabin, plane: setCabin, airplane: setCabin,
  office: setOffice, meeting: setMeeting, boardroom: setMeeting, parliament: setMeeting, conference: setMeeting,
  classroom: setClassroom, school: setClassroom, living: setLiving, livingroom: setLiving, home: setLiving,
  bedroom: setBedroom, kitchen: setKitchen, hospital: setHospital, street: setStreet, city: setStreet, park: setPark,
};

let skyNow = '';
let outdoors = false;
let wallFoot = 0;
export function freshFrame(): void {
  shotNow = -1;
  figCount.clear();
  skyNow = '';
  outdoors = false;
  wallFoot = 0;
}
const DIM: Record<string, [string, number]> = { night: ['#1c3370', 0.52], dusk: ['#4a3f86', 0.36], sunset: ['#7a3c6a', 0.26], storm: ['#3b475b', 0.36], overcast: ['#8795a5', 0.16], golden: ['#e08a4a', 0.14], dawn: ['#d99a94', 0.14], space: ['#2a1c62', 0.25], underwater: ['#14649c', 0.45] };
const atTime = (c: string): string => {
  const d = DIM[skyNow];
  return d ? mix(c, d[0], d[1]) : c;
};
const kept = new Map<string, HTMLCanvasElement>();
function keep(ctx: C, key: string, box: [number, number, number, number], fn: (g: C) => void) {
  const m = ctx.getTransform();
  const z = Math.max(0.2, Math.hypot(m.a, m.b));
  const [bx, by, bw, bh] = box;
  if (!(bw > 0) || !(bh > 0)) return;
  const s = Math.min(Math.ceil(z * 4) / 4, 4096 / bw, 4096 / bh);
  const id = `${key}|${s.toFixed(3)}`;
  let c = kept.get(id);
  if (!c) {
    c = document.createElement('canvas');
    c.width = Math.max(1, Math.ceil(bw * s));
    c.height = Math.max(1, Math.ceil(bh * s));
    const g = c.getContext('2d') as C;
    g.setTransform(s, 0, 0, s, -bx * s, -by * s);
    fn(g);
    while (kept.size >= 40) kept.delete(kept.keys().next().value as string);
  } else kept.delete(id);
  kept.set(id, c);
  ctx.drawImage(c, bx, by, bw, bh);
}
const keyOf = (name: string, args: unknown[]): string | null => {
  let ok = true;
  const j = JSON.stringify(args, (k, v) => {
    if (typeof v === 'function') ok = false;
    return k === 't' ? undefined : v;
  });
  return ok ? `${name}${skyNow}${j}` : null;
};
const frac = (v: unknown, full: number, d: number): number => {
  const n = num(v, d);
  return Math.abs(n) <= 1.5 ? n * full : n;
};
const leftLit = (o: Opts): number => (o.light === 'right' ? -1 : 1);

function halo(ctx: C, x: number, y: number, r: number, color = '#ffd9a0', a = 0.6) {
  if (!(r > 0) || !(a > 0) || !Number.isFinite(x + y + r)) return;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, alpha(color, clamp(a, 0, 1)));
  g.addColorStop(0.35, alpha(color, clamp(a, 0, 1) * 0.42));
  g.addColorStop(0.7, alpha(color, clamp(a, 0, 1) * 0.1));
  g.addColorStop(1, alpha(color, 0));
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
  ctx.restore();
}

function beams(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const from = Array.isArray(o.from) ? o.from : [leftLit(o) > 0 ? 0.05 : 0.95, -0.05];
  const x = frac(from[0], W, 0);
  const y = frac(from[1], H, 0);
  const n = Math.round(num(o.count, 5));
  const color = String(o.color ?? '#fff0c4');
  const a = num(o.alpha, 0.16);
  const len = num(o.length, Math.hypot(W, H) * 1.1);
  const mid = num(o.angle, Math.atan2(H * 0.72 - y, W * 0.5 - x));
  const spread = num(o.spread, 0.8);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const an = mid + ((i + 0.5) / n - 0.5) * spread + Math.sin(t * 0.25 + i * 2.1) * 0.02;
    const w = (0.02 + rand(i * 3.7 + 1) * 0.045) * num(o.width, 1);
    const k = a * (0.55 + 0.45 * Math.sin(t * 0.6 + i * 1.7));
    const g = ctx.createRadialGradient(x, y, 0, x, y, len);
    g.addColorStop(0, alpha(color, k));
    g.addColorStop(0.5, alpha(color, k * 0.5));
    g.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + Math.cos(an - w) * len, y + Math.sin(an - w) * len);
    ctx.lineTo(x + Math.cos(an + w) * len, y + Math.sin(an + w) * len);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
}

function dust(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 40));
  const color = String(o.color ?? '#fff3cf');
  const u = Math.min(W, H) / 1080;
  const rise = num(o.speed, 1) * H * 0.012;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const z = 0.4 + rand(i * 5.3) * 1.2;
    const x = (rand(i * 3.1 + 2) * W * 1.1 + Math.sin(t * 0.5 + i) * W * 0.02 + t * 6 * z) % (W * 1.1) - W * 0.05;
    const y = ((rand(i * 7.7 + 5) * H - t * rise * z) % H + H) % H;
    const r = (2.2 + 3.4 * rand(i * 2.9)) * z * u * num(o.size, 1);
    const k = (0.25 + 0.4 * (0.5 + 0.5 * Math.sin(t * (0.8 + rand(i) * 1.6) + i * 2.3))) * num(o.alpha, 1);
    const g = ctx.createRadialGradient(x, y, 0, x, y, r * 2.2);
    g.addColorStop(0, alpha(color, k));
    g.addColorStop(0.4, alpha(color, k * 0.45));
    g.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = g;
    ctx.fillRect(x - r * 2.2, y - r * 2.2, r * 4.4, r * 4.4);
  }
  ctx.restore();
}

function steam(ctx: C, x: number, y: number, h: number, t: number, o: Opts = {}) {
  const color = String(o.color ?? '#ffffff');
  const n = Math.round(num(o.count, 3));
  const M = 22;
  ctx.save();
  for (let i = 0; i < n; i++) {
    const off = (i - (n - 1) / 2) * h * 0.2;
    const tall = h * (0.8 + 0.2 * Math.sin(t * 0.7 + i * 2.2));
    const k = clamp(num(o.alpha, 0.5) * (0.75 + 0.25 * Math.sin(t * 1.3 + i * 2)), 0, 1);
    const px = (q: number) => x + off * (1 + q * 0.6) + Math.sin(q * 5.2 - t * 2.1 + i * 1.8) * h * 0.1 * q;
    const g = ctx.createLinearGradient(0, y, 0, y - tall);
    g.addColorStop(0, alpha(color, 0));
    g.addColorStop(0.18, alpha(color, k * 0.85));
    g.addColorStop(0.55, alpha(color, k * 0.55));
    g.addColorStop(1, alpha(color, 0));
    ctx.fillStyle = g;
    for (const f of [1.9, 1]) {
      ctx.globalAlpha = f > 1 ? 0.35 : 0.8;
      ctx.beginPath();
      for (let s = 0; s <= M; s++) ctx.lineTo(px(s / M) - h * (0.018 + (s / M) * 0.05) * f, y - (s / M) * tall);
      for (let s = M; s >= 0; s--) ctx.lineTo(px(s / M) + h * (0.018 + (s / M) * 0.05) * f, y - (s / M) * tall);
      ctx.closePath();
      ctx.fill();
    }
  }
  ctx.restore();
}

function cumulus(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const top = String(o.color ?? '#ffffff');
  const low = String(o.low ?? mix(top, '#8fa6c9', 0.45));
  const seed = num(o.seed, 1);
  const lx = leftLit(o);
  const w = size;
  const puffs: [number, number, number][] = [];
  const n = 6;
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1);
    const hump = Math.sin(k * Math.PI);
    puffs.push([x + (k - 0.5) * w * 0.66, y - w * 0.02 - hump * w * 0.1 * (0.75 + rand(seed * 9 + i) * 0.7), w * (0.085 + hump * 0.1 * (0.75 + rand(seed * 5 + i) * 0.5))]);
  }
  ctx.save();
  ctx.globalAlpha *= num(o.alpha, 1);
  const shape = () => {
    ctx.beginPath();
    for (const [px, py, r] of puffs) {
      ctx.moveTo(px + r, py);
      ctx.arc(px, py, r, 0, TAU);
    }
    ctx.roundRect(x - w * 0.5, y - w * 0.045, w, w * 0.1, w * 0.05);
  };
  shape();
  const g = ctx.createLinearGradient(0, y - w * 0.3, 0, y + w * 0.06);
  g.addColorStop(0, top);
  g.addColorStop(0.55, mix(top, low, 0.3));
  g.addColorStop(1, low);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.clip();
  for (const [px, py, r] of puffs) {
    const q = ctx.createRadialGradient(px - lx * r * 0.35, py - r * 0.4, 0, px - lx * r * 0.2, py - r * 0.2, r);
    q.addColorStop(0, alpha(top, 0.95));
    q.addColorStop(0.6, alpha(top, 0.35));
    q.addColorStop(1, alpha(top, 0));
    ctx.fillStyle = q;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

interface Sky { stops: [number, string][]; light: string; cloud: string; low: string; haze: string; stars: number; orb: 'sun' | 'moon' | ''; clouds: number }
const SKIES: Record<string, Sky> = {
  dawn: { stops: [[0, '#5f74bd'], [0.42, '#eba7a8'], [0.78, '#ffd3a1'], [1, '#ffeccb']], light: '#ffd9a0', cloud: '#fff0e4', low: '#e2a0a6', haze: '#ffd9b8', stars: 0, orb: 'sun', clouds: 4 },
  morning: { stops: [[0, '#5fb0ec'], [0.55, '#bfe4f5'], [1, '#fff1d6']], light: '#fff0bd', cloud: '#ffffff', low: '#b9d3e8', haze: '#eef6f4', stars: 0, orb: 'sun', clouds: 4 },
  day: { stops: [[0, '#2f8fe4'], [0.55, '#86c9f5'], [1, '#dcf3fb']], light: '#fff6d0', cloud: '#ffffff', low: '#a9cbe8', haze: '#d8eefa', stars: 0, orb: 'sun', clouds: 5 },
  golden: { stops: [[0, '#ef8d52'], [0.45, '#ffbd74'], [1, '#fff0c4']], light: '#ffe2a0', cloud: '#fff3d8', low: '#f2a673', haze: '#ffe0b0', stars: 0, orb: 'sun', clouds: 4 },
  sunset: { stops: [[0, '#3b2b72'], [0.34, '#a5457f'], [0.64, '#f4745c'], [1, '#ffcb7c']], light: '#ffb667', cloud: '#ffb49a', low: '#7a3c7c', haze: '#f79a72', stars: 24, orb: 'sun', clouds: 5 },
  dusk: { stops: [[0, '#1d2760'], [0.48, '#5a4b99'], [0.82, '#d47f95'], [1, '#f7b790']], light: '#ffc39a', cloud: '#c79ac0', low: '#54468c', haze: '#c98aa6', stars: 60, orb: 'moon', clouds: 4 },
  night: { stops: [[0, '#10204f'], [0.5, '#25468a'], [1, '#5a86c2']], light: '#dfe9ff', cloud: '#6d8fca', low: '#2f4c8c', haze: '#6f95cc', stars: 110, orb: 'moon', clouds: 3 },
  storm: { stops: [[0, '#2f3a4d'], [0.6, '#5a6a80'], [1, '#94a2b0']], light: '#cfdcf0', cloud: '#7d8b9f', low: '#3b475b', haze: '#8593a5', stars: 0, orb: '', clouds: 9 },
  overcast: { stops: [[0, '#93a4b5'], [1, '#e2e8ea']], light: '#ffffff', cloud: '#eef2f4', low: '#a3b1be', haze: '#d6dee3', stars: 0, orb: '', clouds: 7 },
  space: { stops: [[0, '#0f0d38'], [0.5, '#231a60'], [1, '#45297f']], light: '#cfd8ff', cloud: '#6a4bb0', low: '#2a1c62', haze: '#5b3f9c', stars: 190, orb: '', clouds: 0 },
  underwater: { stops: [[0, '#8fe9ea'], [0.3, '#35add0'], [0.75, '#14649c'], [1, '#0f4478']], light: '#d8fff6', cloud: '#ffffff', low: '#8fdbe6', haze: '#2f93bd', stars: 0, orb: '', clouds: 0 },
};
const SKY_ALIAS: Record<string, string> = { noon: 'day', sunny: 'day', sunrise: 'dawn', evening: 'sunset', goldenhour: 'golden', afternoon: 'golden', twilight: 'dusk', midnight: 'night', rain: 'storm', rainy: 'storm', cloudy: 'overcast', fog: 'overcast', moon: 'space', galaxy: 'space', sea: 'underwater', ocean: 'underwater' };
const skyOf = (v: unknown): Sky => {
  const k = String(v ?? 'day').toLowerCase().replace(/[\s_-]+/g, '');
  return SKIES[k] ?? SKIES[SKY_ALIAS[k] ?? 'day'];
};

function backdrop(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  outdoors = false;
  wallFoot = 0;
  const s = skyOf(o.time);
  skyNow = Object.keys(SKIES).find((n) => SKIES[n] === s) ?? '';
  const hz = frac(o.horizon, H, 0.8);
  if (PROBE.on) PROBE.items.push({ kind: 'sky', label: 'sky', box: worldBox(ctx, 0, 0, W, hz), alpha: 1 });
  const u = Math.min(W, H) / 1080;
  const pal = Array.isArray(o.colors) ? (o.colors as string[]) : null;
  const g = ctx.createLinearGradient(0, 0, 0, hz);
  if (pal && pal.length > 1) pal.forEach((c, i) => g.addColorStop(i / (pal.length - 1), c));
  else for (const [k, c] of s.stops) g.addColorStop(k, c);
  ctx.fillStyle = g;
  ctx.fillRect(-W * 0.1, -H * 0.1, W * 1.2, H * 1.2);
  const kind = String(o.time ?? 'day').toLowerCase();
  const space = s === SKIES.space;
  if (space || o.nebula) {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const cs = Array.isArray(o.nebula) ? (o.nebula as string[]) : ['#7a3fd0', '#2f6fe0', '#d0468f', '#2fb0c0'];
    for (let i = 0; i < 7; i++) {
      const x = W * (0.1 + rand(i * 4.1 + 3) * 0.8);
      const y = hz * (0.08 + rand(i * 6.3 + 1) * 0.72);
      const r = Math.max(W, H) * (0.16 + rand(i * 2.2) * 0.2);
      const q = ctx.createRadialGradient(x, y, 0, x, y, r);
      const c = cs[i % cs.length];
      q.addColorStop(0, alpha(c, 0.26));
      q.addColorStop(0.5, alpha(c, 0.1));
      q.addColorStop(1, alpha(c, 0));
      ctx.fillStyle = q;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    ctx.restore();
  }
  const stars = Math.round(num(o.stars, s.stars) * (o.stars === undefined ? (W * hz) / (1080 * 1500) : 1));
  if (stars > 0) {
    ctx.save();
    for (let i = 0; i < stars; i++) {
      const x = rand(i * 3.7 + 11) * W;
      const y = Math.pow(rand(i * 5.9 + 7), 1.15) * hz * 0.94;
      const big = rand(i * 9.1 + 3);
      const r = (1.7 + big * big * 3.4) * u;
      const k = clamp((0.55 + 0.45 * Math.sin(t * (1 + rand(i) * 2.4) + i * 1.9)) * (1 - (y / hz) * 0.45), 0.12, 1);
      ctx.globalAlpha = k;
      ctx.fillStyle = i % 5 === 0 ? '#ffe3b8' : i % 7 === 0 ? '#bcd6ff' : '#ffffff';
      ctx.beginPath();
      ctx.arc(x, y, r, 0, TAU);
      ctx.fill();
      if (big > 0.9) {
        ctx.globalAlpha = k * 0.7;
        ctx.fillRect(x - r * 4, y - r * 0.22, r * 8, r * 0.44);
        ctx.fillRect(x - r * 0.22, y - r * 4, r * 0.44, r * 8);
      }
    }
    ctx.restore();
  }
  const spot = o.sun ?? o.moon;
  const orb = o.moon ? 'moon' : o.sun ? 'sun' : spot === false || o.sun === false ? '' : s.orb;
  if (orb) {
    const at2 = Array.isArray(spot) ? (spot as unknown[]) : [leftLit(o) > 0 ? 0.24 : 0.76, kind === 'golden' || kind === 'sunset' || kind === 'dawn' ? 0.42 : 0.16];
    const x = frac(at2[0], W, 0.24);
    const y = frac(at2[1], H, 0.16);
    const usual = Math.min(W, H) * (orb === 'moon' ? 0.085 : 0.1);
    const big = num(o.size, 0);
    const r = big > 0.35 && big <= 5 ? usual * Math.min(big, 3) : frac(big, W, 0) || usual;
    const top = pal ? parseColor(pal[0]) : null;
    const airy = top ? top[2] > top[0] + 20 && lumen(top[0], top[1], top[2]) > 0.2 : s === SKIES.morning || s === SKIES.day || s === SKIES.overcast;
    halo(ctx, x, y, r * (airy ? 5.5 : 8), s.light, orb === 'moon' ? 0.34 : airy ? 0.24 : 0.42);
    halo(ctx, x, y, r * 2.6, s.light, orb === 'moon' ? 0.4 : airy ? 0.34 : 0.55);
    const q = ctx.createRadialGradient(x - r * 0.3, y - r * 0.35, r * 0.1, x, y, r);
    q.addColorStop(0, '#ffffff');
    q.addColorStop(1, orb === 'moon' ? '#f2ecd2' : mix(s.light, '#fff6d8', 0.5));
    circle(ctx, x, y, r, '#fff8e2');
    ctx.fillStyle = q;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fill();
    if (orb === 'moon') for (const [a, b, c] of [[-0.32, -0.2, 0.2], [0.28, 0.24, 0.26], [0.18, -0.42, 0.13], [-0.2, 0.42, 0.15]]) circle(ctx, x + a * r, y + b * r, c * r, 'rgba(150,140,110,0.22)');
  }
  const cn = Math.round(num(o.clouds, s.clouds));
  for (let i = 0; i < cn; i++) {
    const depth = (i + 0.5) / cn;
    const size = Math.max(W, H * 0.55) * (0.2 + depth * 0.26) * (0.8 + rand(i * 7.1) * 0.5);
    const span = W + size * 1.2;
    const x = ((rand(i * 4.7 + 2) * span + t * (4 + depth * 12) * u) % span) - size * 0.6;
    const y = hz * (s === SKIES.storm || s === SKIES.overcast ? 0.04 + depth * 0.4 : 0.12 + rand(i * 8.3 + 4) * 0.5);
    const co = { color: o.cloudColor ?? s.cloud, low: s.low, seed: i + 3, light: o.light, alpha: 0.62 + depth * 0.3 };
    ctx.save();
    ctx.translate(x, y);
    keep(ctx, `cloud${Math.round(size)}${JSON.stringify(co)}`, [-size * 0.56, -size * 0.36, size * 1.12, size * 0.46], (g) => cumulus(g, 0, 0, size, co));
    ctx.restore();
  }
  if (s === SKIES.underwater) {
    beams(ctx, W, H, t, { from: [0.5, -0.12], count: 9, spread: 1.7, alpha: 0.2, color: '#e6fffa', angle: Math.PI / 2 });
    dust(ctx, W, H, t, { count: 36, color: '#d8fff6', speed: 2.4 });
  }
  const birds = Math.round(num(o.birds, 0));
  for (let i = 0; i < birds; i++) {
    const x = ((rand(i * 3 + 1) * W + t * 42 * u) % (W * 1.2)) - W * 0.1;
    const y = hz * (0.2 + rand(i * 5) * 0.25) + Math.sin(t * 1.4 + i) * 8;
    const w = (13 + rand(i) * 12) * u;
    const f = Math.sin(t * 7 + i * 2) * 0.5;
    ctx.beginPath();
    ctx.moveTo(x - w, y - w * f);
    ctx.quadraticCurveTo(x - w * 0.4, y - w * 0.35, x, y);
    ctx.quadraticCurveTo(x + w * 0.4, y - w * 0.35, x + w, y - w * f);
    ctx.strokeStyle = mix(s.low, '#1b2036', 0.55);
    ctx.lineWidth = 3.4 * u;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
}

function ridge(ctx: C, W: number, H: number, yIn: number, o: Opts = {}) {
  outdoors = true;
  const id = true ? keyOf('ridge', [W, H, yIn, o]) : null;
  if (id) keep(ctx, id, [-W * 0.06, -H * 0.05, W * 1.12, H * 1.08], (g) => ridgeArt(g, W, H, yIn, o));
  else ridgeArt(ctx, W, H, yIn, o);
}
function ridgeArt(ctx: C, W: number, H: number, yIn: number, o: Opts = {}) {
  const y = frac(yIn, H, 0.6);
  const kind = String(o.kind ?? 'hills');
  const h = frac(o.height, H, kind === 'mountains' ? 0.24 : kind === 'city' ? 0.22 : 0.12);
  const color = String(o.color ?? atTime(kind === 'city' ? '#5b6b94' : kind === 'dunes' ? '#e3b06b' : kind === 'mountains' ? '#7d8fb5' : kind === 'pines' ? '#4b7f78' : '#5f9a76'));
  const seed = num(o.seed, 1);
  const lx = leftLit(o);
  const haze = String(o.haze ?? mix(color, '#dfe8f2', 0.55));
  const t = num(o.t, 0);
  const x0 = -W * 0.06;
  const x1 = W * 1.06;
  const bottom = H * 1.02;
  const fill = (c: string) => {
    const g = ctx.createLinearGradient(0, y - h, 0, y + h * 0.35);
    g.addColorStop(0, shade(c, 0.06));
    g.addColorStop(1, mix(c, haze, num(o.mist, 0.4)));
    return g;
  };
  if (kind === 'mountains') {
    const n = Math.max(2, Math.round(num(o.count, W > H ? 6 : 4)));
    const peaks: [number, number, number][] = [];
    for (let i = 0; i < n; i++) peaks.push([lerp(x0, x1, (i + 0.15 + rand(seed * 11 + i * 3) * 0.7) / n), h * (0.55 + rand(seed * 7 + i * 5) * 0.45), ((x1 - x0) / n) * (0.85 + rand(seed + i) * 0.45)]);
    peaks.sort((a, b) => a[1] - b[1]);
    for (const [px, ph, pw] of peaks) {
      const top: P = [px, y - ph];
      const jag = (k: number, e: number): P => [px + e * pw * k, y - ph * (1 - k) - Math.sin(k * 9 + px) * ph * 0.03];
      const side2 = (e: number, c: string) => {
        ctx.beginPath();
        ctx.moveTo(...top);
        for (const k of [0.18, 0.36, 0.55, 0.78, 1]) ctx.lineTo(...jag(k, e));
        ctx.lineTo(px + e * pw, bottom);
        ctx.lineTo(px + pw * 0.1, bottom);
        ctx.lineTo(px + pw * 0.1, y);
        ctx.lineTo(px + pw * 0.05, y - ph * 0.5);
        ctx.lineTo(px - pw * 0.03, y - ph * 0.76);
        ctx.closePath();
        ctx.fillStyle = fill(c);
        ctx.fill();
      };
      side2(-lx, shade(color, 0.12));
      side2(lx, shade(color, -0.14));
      if (o.snow !== false) for (const e of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(...top);
        ctx.lineTo(...jag(0.18, e));
        ctx.lineTo(...jag(0.3, e));
        ctx.lineTo(px + e * pw * 0.2, y - ph * 0.76);
        ctx.lineTo(px + e * pw * 0.13, y - ph * 0.66);
        ctx.lineTo(px + e * pw * 0.06, y - ph * 0.78);
        ctx.lineTo(px - pw * 0.03, y - ph * 0.72);
        ctx.closePath();
        ctx.fillStyle = e === -lx ? '#ffffff' : mix('#ffffff', color, 0.35);
        ctx.fill();
      }
    }
  } else if (kind === 'city' || kind === 'skyline') {
    const night = !!o.windows;
    let x = x0;
    let i = 0;
    while (x < x1) {
      const bw = W * (W > H ? 0.045 : 0.085) * (0.75 + rand(seed * 3 + i * 7) * 0.8);
      const bh = h * (0.4 + rand(seed * 5 + i * 3) * 0.6);
      const c = mix(color, i % 2 ? '#ffffff' : '#1b2036', 0.05 + rand(i + seed) * 0.07);
      const top = y - bh;
      ctx.fillStyle = fill(c);
      ctx.beginPath();
      const roof = Math.floor(rand(i * 13 + seed) * 4);
      if (roof === 1) {
        ctx.moveTo(x, bottom);
        ctx.lineTo(x, top);
        ctx.lineTo(x + bw * 0.5, top - bw * 0.32);
        ctx.lineTo(x + bw, top);
        ctx.lineTo(x + bw, bottom);
      } else ctx.roundRect(x, top, bw, bottom - top, [bw * 0.06, bw * 0.06, 0, 0]);
      ctx.fill();
      if (roof === 2) ctx.fillRect(x + bw * 0.24, top - bw * 0.2, bw * 0.3, bw * 0.22);
      if (roof === 3) ctx.fillRect(x + bw * 0.48, top - bw * 0.55, bw * 0.05, bw * 0.56);
      ctx.fillStyle = 'rgba(16,14,44,0.13)';
      ctx.fillRect(lx > 0 ? x + bw * 0.68 : x, top, bw * 0.32, bottom - top);
      const cols = Math.max(2, Math.round(bw / (W * (W > H ? 0.012 : 0.022))));
      const rows = Math.floor(bh / (H * (W > H ? 0.026 : 0.016)));
      for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) {
        const v = rand(seed + i * 31 + r * 7.3 + q * 3.1);
        if (v < 0.42) continue;
        const lit = night && v > 0.62;
        ctx.fillStyle = lit ? alpha(typeof o.windows === 'string' ? o.windows : '#ffd27a', 0.55 + 0.45 * v) : night ? 'rgba(10,14,40,0.22)' : 'rgba(255,255,255,0.16)';
        ctx.fillRect(x + (bw * (q + 0.28)) / cols, top + (bh * (r + 0.4)) / rows, (bw * 0.44) / cols, (bh * 0.42) / rows);
      }
      x += bw * (1.02 + rand(i * 2.7) * 0.12);
      i++;
    }
  } else if (kind === 'forest' || kind === 'pines') {
    const pine = kind === 'pines' || o.trees === 'pine';
    const n = Math.round(num(o.count, W > H ? 26 : 15));
    for (let i = 0; i < n; i++) {
      const x = lerp(x0, x1, (i + rand(seed + i * 3) * 0.8) / n);
      const th = h * (0.62 + rand(seed * 3 + i * 5) * 0.38);
      const c = mix(shade(color, (rand(i * 9 + seed) - 0.5) * 0.16), haze, num(o.mist, 0.4) * 0.35);
      if (pine) {
        for (let k = 0; k < 4; k++) {
          const w = th * 0.23 * (1 - k * 0.2);
          const yy = y + h * 0.12 - th * (0.1 + k * 0.215);
          ctx.beginPath();
          ctx.moveTo(x - w, yy);
          ctx.quadraticCurveTo(x, yy + th * 0.05, x + w, yy);
          ctx.lineTo(x, yy - th * 0.36);
          ctx.closePath();
          ctx.fillStyle = k % 2 ? shade(c, 0.05) : c;
          ctx.fill();
        }
      } else {
        ctx.fillStyle = shade(c, -0.2);
        ctx.fillRect(x - th * 0.02, y - th * 0.4, th * 0.045, th * 0.7);
        circle(ctx, x, y - th * 0.55, th * 0.33, c);
        circle(ctx, x - lx * th * 0.1, y - th * 0.64, th * 0.22, shade(c, 0.08));
        circle(ctx, x + lx * th * 0.17, y - th * 0.38, th * 0.22, shade(c, -0.07));
      }
    }
    ctx.fillStyle = fill(color);
    ctx.fillRect(x0, y, x1 - x0, bottom - y);
  } else {
    const dunes = kind === 'dunes';
    const n = 40;
    const at2 = (k: number) => y - h * (0.5 + 0.5 * Math.sin(k * (dunes ? 5.2 : 6.6) + seed * 2.1)) * (0.6 + 0.4 * Math.sin(k * 2.7 + seed * 5.3)) - h * 0.12 * Math.sin(k * 13 + seed);
    ctx.beginPath();
    ctx.moveTo(x0, bottom);
    for (let i = 0; i <= n; i++) ctx.lineTo(lerp(x0, x1, i / n), at2(i / n));
    ctx.lineTo(x1, bottom);
    ctx.closePath();
    ctx.fillStyle = fill(color);
    ctx.fill();
    ctx.save();
    ctx.clip();
    for (let i = 0; i < (dunes ? 4 : 6); i++) {
      const cx = lerp(x0, x1, rand(seed * 4 + i * 2.3));
      const cy = at2((cx - x0) / (x1 - x0)) + h * 0.5;
      const q = ctx.createRadialGradient(cx, cy, 0, cx, cy, h * 1.1);
      q.addColorStop(0, alpha(shade(color, i % 2 ? 0.16 : -0.14), 0.5));
      q.addColorStop(1, alpha(shade(color, i % 2 ? 0.16 : -0.14), 0));
      ctx.fillStyle = q;
      ctx.fillRect(cx - h * 1.1, cy - h * 1.1, h * 2.2, h * 2.2);
    }
    ctx.restore();
    ctx.beginPath();
    for (let i = 0; i <= n; i++) ctx.lineTo(lerp(x0, x1, i / n), at2(i / n) + 2);
    ctx.strokeStyle = alpha(shade(color, 0.35), 0.5);
    ctx.lineWidth = Math.max(2, H * 0.0022);
    ctx.stroke();
  }
  const m = num(o.mist, 0.4);
  if (m > 0) {
    const g = ctx.createLinearGradient(0, y - h * 0.45, 0, y + h * 0.25);
    g.addColorStop(0, alpha(haze, 0));
    g.addColorStop(1, alpha(haze, clamp(m * 1.1, 0, 0.9)));
    ctx.fillStyle = g;
    ctx.fillRect(x0, y - h * 0.45, x1 - x0, h * 0.7);
  }
  void t;
}

function floor(ctx: C, W: number, H: number, yIn: number, o: Opts = {}) {
  if (wallFoot > H * 0.2 && !outdoors && frac(yIn, H, 0.7) > wallFoot) yIn = wallFoot;
  const id = !['grass', 'snow', 'water'].includes(String(o.kind)) && !o.wet && !num(o.speed, 0) ? keyOf('floor', [W, H, yIn, o]) : null;
  if (id) keep(ctx, id, [-W * 0.1, frac(yIn, H, 0.78) - H * 0.03, W * 1.2, H * 1.08 - frac(yIn, H, 0.78)], (g) => floorArt(g, W, H, yIn, o));
  else floorArt(ctx, W, H, yIn, o);
}
function floorArt(ctx: C, W: number, H: number, yIn: number, o: Opts = {}) {
  const y = frac(yIn, H, 0.78);
  const kind = String(o.kind ?? 'stone');
  const base: Record<string, string> = { stone: '#d9c2a4', tiles: '#e6ddd0', wood: '#b9794a', grass: '#6cab4f', snow: '#e4eefc', sand: '#efcf94', moon: '#a9aec6', water: '#2f86b8', asphalt: '#4a4f63', dirt: '#a5744a', carpet: '#8b5a6b', concrete: '#b3b4b8' };
  const color = String(o.color ?? atTime(base[kind] ?? '#c9b79c'));
  const t = num(o.t, 0);
  const lx = leftLit(o);
  const D = H * 1.04 - y;
  const u = Math.min(W, H) / 1080;
  const row = (k: number) => y + D * Math.pow(clamp(k, 0, 1), 1.75);
  const vx = frac(o.vanish, W, 0.5);
  const seed = num(o.seed, 1);
  ctx.save();
  ctx.beginPath();
  if (kind === 'snow' || kind === 'moon' || kind === 'grass' || kind === 'sand' || kind === 'dirt') {
    ctx.moveTo(-W * 0.1, H * 1.1);
    for (let i = 0; i <= 24; i++) ctx.lineTo(lerp(-W * 0.1, W * 1.1, i / 24), y + Math.sin(i * 0.9 + seed * 3) * D * 0.02 + Math.sin(i * 0.37 + seed) * D * 0.025);
    ctx.lineTo(W * 1.1, H * 1.1);
    ctx.closePath();
  } else ctx.rect(-W * 0.1, y, W * 1.2, D * 1.2);
  const g = ctx.createLinearGradient(0, y, 0, y + D);
  g.addColorStop(0, shade(color, kind === 'water' ? 0.22 : 0.1));
  g.addColorStop(0.35, color);
  g.addColorStop(1, shade(color, kind === 'snow' ? -0.12 : -0.24));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.clip();
  const toward = (x: number, k: number) => vx + (x - vx) * (0.32 + 0.68 * Math.pow(k, 1.0));
  if (kind === 'stone' || kind === 'tiles' || kind === 'concrete') {
    const rows = 8;
    const cols = W > H ? 14 : 9;
    for (let r = 0; r < rows; r++) {
      const k0 = r / rows;
      const k1 = (r + 1) / rows;
      const y0 = row(k0);
      const y1 = row(k1);
      const s0 = Math.pow(k0, 1.75);
      const s1 = Math.pow(k1, 1.75);
      const shift = kind === 'stone' ? (r % 2) * 0.5 : 0;
      for (let c = -4; c < cols + 4; c++) {
        const a0 = ((c + shift) / cols - vx / W) * W * 1.5;
        const a1 = ((c + 1 + shift) / cols - vx / W) * W * 1.5;
        const v = rand(seed + r * 17.3 + c * 5.7);
        ctx.beginPath();
        ctx.moveTo(vx + a0 * (0.45 + s0), y0);
        ctx.lineTo(vx + a1 * (0.45 + s0), y0);
        ctx.lineTo(vx + a1 * (0.45 + s1), y1);
        ctx.lineTo(vx + a0 * (0.45 + s1), y1);
        ctx.closePath();
        if (kind === 'tiles' && (r + c) % 2) {
          ctx.fillStyle = alpha(String(o.second ?? shade(color, -0.35)), 0.55);
          ctx.fill();
        } else {
          ctx.fillStyle = v > 0.5 ? `rgba(255,255,255,${(v - 0.5) * 0.2})` : `rgba(40,20,40,${(0.5 - v) * 0.13})`;
          ctx.fill();
        }
        ctx.strokeStyle = alpha(shade(color, -0.42), 0.38);
        ctx.lineWidth = (1.2 + s1 * 3) * u;
        ctx.stroke();
      }
    }
  } else if (kind === 'wood') {
    const n = W > H ? 18 : 12;
    for (let i = -n; i < n * 2; i++) {
      const a0 = (i / n - vx / W) * W * 1.5;
      const a1 = ((i + 1) / n - vx / W) * W * 1.5;
      const v = rand(seed + i * 7.7);
      ctx.beginPath();
      ctx.moveTo(vx + a0 * 0.5, y);
      ctx.lineTo(vx + a1 * 0.5, y);
      ctx.lineTo(vx + a1 * 1.45, y + D);
      ctx.lineTo(vx + a0 * 1.45, y + D);
      ctx.closePath();
      ctx.fillStyle = v > 0.5 ? `rgba(255,230,190,${(v - 0.5) * 0.26})` : `rgba(50,20,20,${(0.5 - v) * 0.24})`;
      ctx.fill();
      ctx.strokeStyle = alpha(shade(color, -0.5), 0.5);
      ctx.lineWidth = 2.4 * u;
      ctx.stroke();
      ctx.strokeStyle = alpha(shade(color, -0.4), 0.2);
      ctx.lineWidth = 1.5 * u;
      for (const q of [0.3, 0.62]) {
        const m = lerp(a0, a1, q + (v - 0.5) * 0.2);
        ctx.beginPath();
        ctx.moveTo(vx + m * 0.5, y);
        ctx.lineTo(vx + m * 1.45, y + D);
        ctx.stroke();
      }
      const cut = row(0.25 + rand(i * 3.3 + seed) * 0.6);
      const q = (cut - y) / D;
      line(ctx, vx + a0 * (0.5 + q * 0.95), cut, vx + a1 * (0.5 + q * 0.95), cut, alpha(shade(color, -0.5), 0.45), 2.2 * u);
    }
  } else if (kind === 'grass' || kind === 'dirt' || kind === 'sand' || kind === 'snow') {
    for (let i = 0; i < 9; i++) {
      const k = 0.1 + rand(seed * 3 + i * 4.1) * 0.85;
      const x = rand(seed + i * 7.9) * W;
      const w = W * (0.2 + rand(i * 2.3) * 0.3) * (0.4 + k * 0.7);
      ellipse(ctx, x, row(k), w, D * 0.05 * (0.4 + k), i % 2 ? `rgba(255,255,255,${kind === 'snow' ? 0.5 : 0.1})` : alpha(shade(color, kind === 'snow' ? -0.16 : -0.22), kind === 'snow' ? 0.3 : 0.24));
    }
    if (o.path) {
      const pc = typeof o.path === 'string' ? o.path : shade(color, kind === 'snow' ? -0.08 : 0.28);
      const bend = W * 0.06;
      ctx.beginPath();
      ctx.moveTo(vx - W * 0.035, y - 4);
      ctx.bezierCurveTo(vx + bend, row(0.45), vx - W * 0.3 - bend, row(0.7), vx - W * 0.36, y + D);
      ctx.lineTo(vx + W * 0.3, y + D);
      ctx.bezierCurveTo(vx + W * 0.16 - bend, row(0.7), vx + W * 0.16 + bend, row(0.45), vx + W * 0.035, y - 4);
      ctx.closePath();
      ctx.fillStyle = pc;
      ctx.fill();
      ctx.strokeStyle = alpha(shade(pc, -0.3), 0.35);
      ctx.lineWidth = 4 * u;
      ctx.stroke();
    }
    if (kind === 'sand') for (let i = 0; i < 16; i++) {
      const k = 0.05 + (i / 16) * 0.95;
      ctx.beginPath();
      const x = (rand(i * 3.7 + seed) - 0.1) * W;
      const w = W * (0.14 + rand(i) * 0.26);
      ctx.moveTo(x, row(k));
      ctx.quadraticCurveTo(x + w * 0.25, row(k) - 9 * u, x + w * 0.5, row(k));
      ctx.quadraticCurveTo(x + w * 0.75, row(k) + 9 * u, x + w, row(k));
      ctx.strokeStyle = alpha(shade(color, -0.24), 0.45);
      ctx.lineWidth = (2 + k * 3) * u;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    if (kind === 'dirt') for (let i = 0; i < 40; i++) {
      const k = rand(i * 5.1 + seed);
      ellipse(ctx, rand(i * 2.7) * W, row(k), (4 + k * 12) * u, (2 + k * 6) * u, alpha(shade(color, i % 2 ? 0.2 : -0.3), 0.6));
    }
    if (kind === 'snow') for (let i = 0; i < 46; i++) {
      const k = rand(i * 5.1 + seed);
      const tw = 0.5 + 0.5 * Math.sin(t * 2.4 + i * 1.7);
      circle(ctx, rand(i * 2.7) * W, row(k), (1.5 + k * 2.6) * u, `rgba(255,255,255,${0.3 + tw * 0.7})`);
    }
    if (kind === 'grass') {
      ctx.lineCap = 'round';
      for (let i = 0; i < 230; i++) {
        const k = Math.pow(rand(i * 3.1 + seed), 0.8);
        const x = rand(i * 7.3 + seed) * W * 1.04 - W * 0.02;
        const yy = row(k);
        const h = (9 + k * 34) * u;
        const sw = Math.sin(t * 1.9 + x * 0.01) * h * 0.18;
        ctx.strokeStyle = alpha(shade(color, i % 3 === 0 ? 0.24 : -0.2), 0.75);
        ctx.lineWidth = (2 + k * 3.4) * u;
        ctx.beginPath();
        ctx.moveTo(x, yy);
        ctx.quadraticCurveTo(x + sw * 0.3, yy - h * 0.6, x + sw + (i % 2 ? 1 : -1) * h * 0.2, yy - h);
        ctx.stroke();
      }
      const fl = Math.round(num(o.flowers === true ? 26 : o.flowers, 0));
      const fc = Array.isArray(o.flowerColors) ? (o.flowerColors as string[]) : ['#ffffff', '#ffd34d', '#ff7a9a', '#b48cff'];
      for (let i = 0; i < fl; i++) {
        const k = 0.08 + rand(i * 9.3 + seed * 2) * 0.86;
        const h = (16 + k * 46) * u;
        flower(ctx, rand(i * 5.7 + seed) * W, row(k), h, t, { color: fc[i % fc.length] });
      }
    }
  } else if (kind === 'moon') {
    for (let i = 0; i < 70; i++) {
      const k = rand(i * 5.1 + seed);
      ellipse(ctx, rand(i * 2.7 + 1) * W, row(k), (3 + k * 9) * u, (1.6 + k * 4) * u, alpha(shade(color, i % 2 ? 0.22 : -0.26), 0.55));
    }
    for (let i = 0; i < 12; i++) {
      const k = 0.06 + ((i * 0.618 + rand(seed * 3 + i) * 0.1) % 1) * 0.88;
      const x = ((i * 0.381 + rand(seed + i * 3) * 0.2) % 1) * W;
      const w = W * (0.035 + rand(i * 4.4 + seed) * 0.08) * (0.45 + k * 0.9);
      const hh = w * 0.3;
      const yy = row(k);
      ellipse(ctx, x, yy, w * 1.14, hh * 1.2, alpha(shade(color, 0.2), 0.9));
      ellipse(ctx, x - lx * w * 0.02, yy + hh * 0.05, w, hh, shade(color, -0.24));
      ellipse(ctx, x + lx * w * 0.16, yy + hh * 0.22, w * 0.8, hh * 0.72, shade(color, -0.1));
      ctx.beginPath();
      ctx.ellipse(x, yy, w * 1.1, hh * 1.14, 0, lx > 0 ? -0.6 : Math.PI - 1.0, lx > 0 ? 1.0 : Math.PI + 0.6);
      ctx.strokeStyle = 'rgba(255,255,255,0.6)';
      ctx.lineWidth = (2 + k * 3.4) * u;
      ctx.stroke();
    }
  } else if (kind === 'water') {
    const gx = frac(o.glint, W, 0.5);
    const gc = String(o.glintColor ?? '#fff3cf');
    halo(ctx, gx, y + D * 0.1, W * 0.5, gc, 0.35);
    ctx.lineCap = 'round';
    for (let i = 0; i < 90; i++) {
      const k = Math.pow(rand(i * 3.3 + seed), 0.85);
      const near2 = i % 3 === 0;
      const spread = W * (0.05 + k * 0.2);
      const x = near2 ? gx + (rand(i * 9.1) - 0.5) * 2 * spread : rand(i * 7.1) * W;
      const w = (18 + k * 100) * u * (0.6 + 0.4 * Math.sin(t * 1.5 + i));
      const yy = row(k) + Math.sin(t * 1.3 + i * 2.1) * 3 * u;
      ctx.strokeStyle = near2 ? alpha(gc, 0.4 + 0.4 * Math.sin(t * 2.2 + i * 3) ** 2) : i % 2 ? alpha(shade(color, 0.3), 0.4) : alpha(shade(color, -0.24), 0.4);
      ctx.lineWidth = (2 + k * 6) * u;
      ctx.beginPath();
      ctx.moveTo(x - w / 2, yy);
      ctx.quadraticCurveTo(x, yy - 5 * u * (0.4 + k), x + w / 2, yy);
      ctx.stroke();
    }
  } else if (kind === 'asphalt') {
    const cb = D * 0.1;
    if (o.curb !== false) {
      const sg = ctx.createLinearGradient(0, y, 0, y + cb);
      sg.addColorStop(0, '#c9c3bd');
      sg.addColorStop(1, '#a9a3a2');
      ctx.fillStyle = sg;
      ctx.fillRect(-W * 0.1, y, W * 1.2, cb);
      ctx.fillStyle = 'rgba(20,16,40,0.4)';
      ctx.fillRect(-W * 0.1, y + cb, W * 1.2, D * 0.022);
      for (let i = 0; i < 9; i++) line(ctx, (i / 8) * W, y, (i / 8) * W + (i / 8 - 0.5) * cb, y + cb, 'rgba(80,70,80,0.35)', 2 * u);
    }
    for (let i = 0; i < 120; i++) {
      const k = 0.2 + rand(i * 3.3 + seed) * 0.8;
      circle(ctx, rand(i * 7.7) * W, row(k), (1.4 + k * 2.2) * u, i % 2 ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.12)');
    }
    if (o.lane !== false) {
      const ly = y + D * 0.55;
      const move = num(o.speed, 0) * t * W;
      for (let i = -1; i < 7; i++) {
        const x = (((i * W * 0.24 - move) % (W * 1.68)) + W * 1.68) % (W * 1.68) - W * 0.24;
        polygon(ctx, [[x, ly], [x + W * 0.13, ly], [x + W * 0.125, ly + D * 0.045], [x - W * 0.01, ly + D * 0.045]], 'rgba(255,240,205,0.82)');
      }
    }
    if (o.wet) for (let i = 0; i < 9; i++) {
      const c = Array.isArray(o.wet) ? String((o.wet as string[])[i % (o.wet as string[]).length]) : ['#ffcf7a', '#7ac8ff', '#ff8fa8'][i % 3];
      const x = rand(i * 4.7 + seed) * W;
      const w = W * (0.05 + rand(i) * 0.07);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(x + Math.sin(t * 2 + i) * 2, y + cb);
      ctx.scale(1, (D * 0.8) / w);
      const q = ctx.createRadialGradient(0, 0, 0, 0, 0, w);
      q.addColorStop(0, alpha(c, 0.3));
      q.addColorStop(0.5, alpha(c, 0.1));
      q.addColorStop(1, alpha(c, 0));
      ctx.fillStyle = q;
      ctx.fillRect(-w, 0, w * 2, w);
      ctx.restore();
    }
  } else if (kind === 'carpet') {
    ctx.strokeStyle = alpha(shade(color, 0.2), 0.3);
    ctx.lineWidth = 3 * u;
    for (let i = 1; i < 9; i++) {
      ctx.beginPath();
      ctx.moveTo(-W * 0.1, row(i / 9));
      ctx.lineTo(W * 1.1, row(i / 9));
      ctx.stroke();
    }
  }
  void toward;
  const e = ctx.createLinearGradient(0, y, 0, y + D * 0.16);
  e.addColorStop(0, 'rgba(24,12,40,0.2)');
  e.addColorStop(1, 'rgba(24,12,40,0)');
  if (!['snow', 'grass', 'sand', 'moon', 'water', 'dirt'].includes(kind)) {
    ctx.fillStyle = e;
    ctx.fillRect(-W * 0.1, y, W * 1.2, D * 0.16);
  }
  ctx.restore();
}

function cutaway(ctx: C, W: number, H: number, yIn: number, list: unknown, o: Opts = {}): { edges: number[]; middle: (i: number) => number } {
  const y0 = frac(yIn, H, 0.4);
  const t = num(o.t, 0);
  const rows = (Array.isArray(list) ? list : []).map((v) => (Array.isArray(v) ? { label: typeof v[0] === 'string' && !isColor(v[0]) ? v[0] : '', color: String(v.find((q) => isColor(q)) ?? '#8d8a99'), part: num(v.find((q) => typeof q === 'number'), 1) } : typeof v === 'object' && v ? { label: String((v as Opts).label ?? ''), color: String((v as Opts).color ?? '#8d8a99'), part: num((v as Opts).h ?? (v as Opts).part, 1) } : { label: '', color: String(v), part: 1 }));
  if (!rows.length) rows.push({ label: '', color: '#7a5236', part: 1 }, { label: '', color: '#8d8a99', part: 1.4 });
  const total = rows.reduce((a, r) => a + r.part, 0);
  const edges = [y0];
  for (const r of rows) edges.push(edges[edges.length - 1] + ((H * 1.02 - y0) * r.part) / total);
  const u = Math.min(W, H);
  const wave = (i: number, x: number): number => (i === 0 ? 0 : (noise(x / (W * 0.16) + i * 7.1, i * 3.3) - 0.5) * Math.min(u * 0.07, (edges[i + 1] ?? H) - edges[i]));
  const hot = rows.map((r) => {
    const c = parseColor(r.color);
    return !!c && c[0] > 215 && c[1] > 60 && c[1] < 190 && c[2] < 110;
  });
  const art = (g: C) => {
    rows.forEach((r, i) => {
      const p = new Path2D();
      p.moveTo(-W * 0.05, edges[i] + wave(i, -W * 0.05));
      for (let k = 0; k <= 60; k++) p.lineTo(W * (-0.05 + (k / 60) * 1.1), edges[i] + wave(i, W * (-0.05 + (k / 60) * 1.1)));
      p.lineTo(W * 1.05, H * 1.05);
      p.lineTo(-W * 0.05, H * 1.05);
      p.closePath();
      const gr = g.createLinearGradient(0, edges[i], 0, edges[i + 1]);
      gr.addColorStop(0, shade(r.color, hot[i] ? 0.05 : 0.14));
      gr.addColorStop(1, shade(r.color, hot[i] ? 0.28 : -0.2));
      g.fillStyle = gr;
      g.fill(p);
      clipFill(g, p, () => {
        const h = edges[i + 1] - edges[i];
        const n = Math.round(clamp((W * h) / (u * u * 0.012), 12, 70));
        for (let k = 0; k < n; k++) {
          const a = rand(k * 3.1 + i * 17);
          const b = rand(k * 7.7 + i * 5);
          const c = rand(k * 1.9 + i * 11);
          const px = a * W;
          const py = edges[i] + (0.08 + b * 0.9) * h;
          const rr = u * (0.008 + c * c * 0.034);
          if (hot[i]) ellipse(g, px, py, rr * 3.4, rr * 0.8, alpha(shade(r.color, c > 0.5 ? 0.35 : -0.18), 0.35), (b - 0.5) * 0.5);
          else if (k % 3 === 0) {
            const pts: number[][] = [];
            for (let q = 0; q < 7; q++) pts.push([px + Math.cos((q / 7) * TAU) * rr * (0.8 + rand(k + q) * 0.5), py + Math.sin((q / 7) * TAU) * rr * (0.55 + rand(k * 2 + q) * 0.4)]);
            const st = pLine(pts, true);
            g.fillStyle = shade(r.color, c > 0.5 ? 0.16 : -0.22);
            g.fill(st);
            ellipse(g, px - rr * 0.25, py - rr * 0.3, rr * 0.4, rr * 0.16, 'rgba(255,255,255,0.16)', -0.3);
          } else if (k % 3 === 1) line(g, px, py, px + rr * 3.2, py + (b - 0.5) * rr, alpha(shade(r.color, -0.4), 0.35), Math.max(1.5, u * 0.0022));
          else circle(g, px, py, rr * 0.22, alpha(shade(r.color, 0.4), 0.5));
        }
      });
      if (i > 0) {
        g.strokeStyle = alpha(shade(r.color, -0.45), 0.5);
        g.lineWidth = Math.max(2, u * 0.005);
        g.beginPath();
        for (let k = 0; k <= 60; k++) g.lineTo(W * (-0.05 + (k / 60) * 1.1), edges[i] + wave(i, W * (-0.05 + (k / 60) * 1.1)));
        g.stroke();
      }
    });
    if (o.grass !== false && !hot[0]) {
      const gc = String(o.top ?? atTime('#74b84f'));
      rect(g, -W * 0.05, y0 - u * 0.012, W * 1.1, u * 0.03, gc, u * 0.01);
      if (luma(gc) < 0.82) for (let k = 0; k < 90; k++) polygon(g, [[(k / 90) * W, y0 - u * 0.008], [(k / 90) * W + u * 0.014, y0 - u * 0.008], [(k / 90) * W + u * (0.004 + rand(k) * 0.012), y0 - u * (0.02 + rand(k * 3) * 0.02)]], shade(gc, k % 2 ? 0.1 : -0.12));
    }
  };
  const id = keyOf('cutaway', [W, H, y0, rows, o.grass, o.top]);
  if (id) keep(ctx, id, [-W * 0.05, y0 - u * 0.05, W * 1.1, H * 1.05 - y0 + u * 0.05], art);
  else art(ctx);
  rows.forEach((r, i) => {
    const h = edges[i + 1] - edges[i];
    if (hot[i]) {
      halo(ctx, W * 0.5, edges[i] + h * 0.6, W * 0.6, r.color, 0.35 + 0.1 * Math.sin(t * 2.2));
      for (let k = 0; k < 9; k++) {
        const q = (t * 0.16 + rand(k * 5.3)) % 1;
        circle(ctx, W * rand(k * 2.7 + i) + Math.sin(t + k) * u * 0.01, edges[i + 1] - q * h * 0.92, u * (0.006 + rand(k) * 0.01), alpha(shade(r.color, 0.55), 0.8 * Math.sin(q * Math.PI)));
      }
    }
    if (r.label && o.labels !== false) {
      const size = Math.min(u * 0.042, h * 0.4);
      const k = clamp(num(o.k, 1) * rows.length - i, 0, 1);
      const left = o.side !== 'right';
      if (k > 0) {
        ctx.save();
        ctx.globalAlpha *= k;
        ctx.font = `800 ${size}px ${fontOf('display')}`;
        const w = ctx.measureText(r.label).width + size * 1.3;
        const x = left ? W * 0.04 : W * 0.96 - w;
        const cy = edges[i] + h * 0.52;
        rect(ctx, x, cy - size * 0.85, w, size * 1.7, 'rgba(255,252,244,0.94)', size * 0.5);
        text(ctx, r.label, x + w / 2, cy + size * 0.04, { size, font: 'display', weight: 800, color: '#2f2a3c', align: 'center' });
        ctx.restore();
      }
    }
  });
  return { edges, middle: (i: number) => (edges[i] + edges[i + 1]) / 2 };
}
function wall(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  if (outdoors && x <= ctx.canvas.width * 0.02 && y <= ctx.canvas.height * 0.02 && x + w >= ctx.canvas.width * 0.98 && h > ctx.canvas.height * 0.3) {
    kitNote('A wall() over the full width would hide the sky and the hills behind it, so it was left out. Outdoors no wall stands behind the scene.');
    return;
  }
  if (x <= ctx.canvas.width * 0.02 && x + w >= ctx.canvas.width * 0.98) wallFoot = y + h;
  const id = true ? keyOf('wall', [x, y, w, h, o]) : null;
  if (id) keep(ctx, id, [x, y, w, h], (g) => wallArt(g, x, y, w, h, o));
  else wallArt(ctx, x, y, w, h, o);
}
function wallArt(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const kind = String(o.kind ?? 'plaster');
  const base: Record<string, string> = { brick: '#c5583f', planks: '#9a6440', plaster: '#e9cfae', tiles: '#dfe9e6', stone: '#a39a94', wallpaper: '#d9b7a0', concrete: '#b7b6b8' };
  const color = String(o.color ?? base[kind] ?? '#e2c8a8');
  const lx = leftLit(o);
  const seed = num(o.seed, 1);
  const unit = num(o.unit, 0) || Math.max(Math.min(w, h) * 0.05, 14);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, num(o.radius, 0));
  ctx.clip();
  const g = ctx.createLinearGradient(lx > 0 ? x : x + w, y, lx > 0 ? x + w : x, y + h);
  g.addColorStop(0, shade(color, 0.1));
  g.addColorStop(0.45, color);
  g.addColorStop(1, shade(color, -0.2));
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  if (kind === 'brick' || kind === 'stone') {
    const bh = unit * (kind === 'stone' ? 1.5 : 1);
    const bw = bh * 2.3;
    for (let r = 0; r * bh < h + bh; r++) for (let c = -1; c * bw < w + bw; c++) {
      const v = rand(seed + r * 13.7 + c * 5.3);
      const bx = x + c * bw + (r % 2 ? bw / 2 : 0);
      const by = y + r * bh;
      ctx.beginPath();
      ctx.roundRect(bx + bh * 0.07, by + bh * 0.07, bw - bh * 0.14, bh - bh * 0.14, bh * (kind === 'stone' ? 0.3 : 0.12));
      ctx.fillStyle = v > 0.6 ? `rgba(255,220,190,${(v - 0.6) * 0.42})` : v < 0.3 ? `rgba(50,10,30,${(0.3 - v) * 0.5})` : 'rgba(255,255,255,0.03)';
      ctx.fill();
      ctx.strokeStyle = alpha(shade(color, -0.34), 0.34);
      ctx.lineWidth = Math.max(1, bh * 0.07);
      ctx.stroke();
    }
  } else if (kind === 'planks') {
    const pw = unit * 2.1;
    for (let c = 0; c * pw < w; c++) {
      const v = rand(seed + c * 5.3);
      ctx.fillStyle = v > 0.5 ? `rgba(255,225,185,${(v - 0.5) * 0.24})` : `rgba(40,10,20,${(0.5 - v) * 0.26})`;
      ctx.fillRect(x + c * pw, y, pw, h);
      ctx.fillStyle = alpha(shade(color, -0.5), 0.55);
      ctx.fillRect(x + c * pw, y, Math.max(2, pw * 0.035), h);
      ctx.strokeStyle = alpha(shade(color, -0.36), 0.28);
      ctx.lineWidth = Math.max(1, pw * 0.025);
      for (const q of [0.3, 0.68]) {
        ctx.beginPath();
        ctx.moveTo(x + (c + q) * pw, y);
        ctx.bezierCurveTo(x + (c + q + (v - 0.5) * 0.4) * pw, y + h * 0.3, x + (c + q - (v - 0.5) * 0.4) * pw, y + h * 0.7, x + (c + q) * pw, y + h);
        ctx.stroke();
      }
    }
  } else if (kind === 'tiles') {
    const s = unit * 1.6;
    for (let r = 0; r * s < h; r++) for (let c = 0; c * s < w; c++) {
      const v = rand(seed + r * 7.7 + c * 3.1);
      ctx.beginPath();
      ctx.roundRect(x + c * s + s * 0.04, y + r * s + s * 0.04, s * 0.92, s * 0.92, s * 0.08);
      ctx.fillStyle = `rgba(255,255,255,${0.08 + v * 0.2})`;
      ctx.fill();
      ctx.strokeStyle = alpha(shade(color, -0.3), 0.32);
      ctx.lineWidth = Math.max(1, s * 0.035);
      ctx.stroke();
    }
  } else if (kind === 'wallpaper') {
    const s = unit * 2.4;
    for (let c = 0; c * s < w; c++) if (c % 2) {
      ctx.fillStyle = alpha(String(o.second ?? shade(color, -0.12)), 0.5);
      ctx.fillRect(x + c * s, y, s, h);
    }
    for (let r = 0; r * s < h; r++) for (let c = 0; c * s < w; c++) {
      const px = x + (c + 0.5) * s;
      const py = y + (r + (c % 2 ? 0.5 : 0)) * s;
      for (let k = 0; k < 4; k++) ellipse(ctx, px + Math.cos((k * TAU) / 4) * s * 0.09, py + Math.sin((k * TAU) / 4) * s * 0.09, s * 0.07, s * 0.045, alpha(shade(color, 0.3), 0.5), (k * TAU) / 4);
    }
  } else {
    for (let i = 0; i < 16; i++) {
      const px = x + rand(seed + i * 3.1) * w;
      const py = y + rand(seed + i * 5.7) * h;
      const r = Math.min(w, h) * (0.1 + rand(i) * 0.25);
      const q = ctx.createRadialGradient(px, py, 0, px, py, r);
      const c = i % 2 ? '#ffffff' : shade(color, -0.4);
      q.addColorStop(0, alpha(c, 0.1));
      q.addColorStop(1, alpha(c, 0));
      ctx.fillStyle = q;
      ctx.fillRect(px - r, py - r, r * 2, r * 2);
    }
  }
  if (o.trim) {
    const c = typeof o.trim === 'string' ? o.trim : shade(color, 0.4);
    const th = Math.max(8, h * 0.035);
    ctx.fillStyle = c;
    ctx.fillRect(x, y + h - th, w, th);
    ctx.fillStyle = 'rgba(20,10,30,0.22)';
    ctx.fillRect(x, y + h - th - 3, w, 3);
  }
  ctx.restore();
}

function pane(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const id = !o.rain && !o.lit ? keyOf('pane', [x, y, w, h, o]) : null;
  if (id) keep(ctx, id, [x - Math.max(w, h) * 1.2, y - Math.max(w, h) * 1.2, w + Math.max(w, h) * 2.4, h + Math.max(w, h) * 2.4], (g) => paneArt(g, x, y, w, h, o));
  else paneArt(ctx, x, y, w, h, o);
}
function paneArt(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const outside = skyNow;
  const lit = !!o.lit;
  const frame = String(o.frame ?? '#7a4a34');
  const f = num(o.border, Math.min(w, h) * 0.06);
  const lx = leftLit(o);
  const t = num(o.t, 0);
  const shape = String(o.shape ?? 'square');
  const body = (g2: number) => {
    ctx.beginPath();
    if (shape === 'round') ctx.ellipse(x + w / 2, y + h / 2, w / 2 + g2, h / 2 + g2, 0, 0, TAU);
    else if (shape === 'arch') {
      ctx.moveTo(x - g2, y + h + g2);
      ctx.lineTo(x - g2, y + w * 0.42);
      ctx.bezierCurveTo(x - g2, y - w * 0.12 - g2, x + w + g2, y - w * 0.12 - g2, x + w + g2, y + w * 0.42);
      ctx.lineTo(x + w + g2, y + h + g2);
      ctx.closePath();
    } else ctx.roundRect(x - g2, y - g2, w + g2 * 2, h + g2 * 2, Math.min(w, h) * 0.05 + g2 * 0.6);
  };
  if (lit) halo(ctx, x + w / 2, y + h / 2, Math.max(w, h) * 1.15, String(o.glow ?? '#ffb75a'), num(o.glowAlpha, 0.38));
  ctx.save();
  ctx.fillStyle = 'rgba(24,10,34,0.24)';
  ctx.translate(lx * f * 0.35, f * 0.5);
  body(f);
  ctx.fill();
  ctx.restore();
  body(f);
  const fg = ctx.createLinearGradient(x, y, x + lx * w, y + h);
  fg.addColorStop(0, shade(frame, 0.16));
  fg.addColorStop(1, shade(frame, -0.18));
  ctx.fillStyle = fg;
  ctx.fill();
  ctx.save();
  body(0);
  ctx.clip();
  const g = ctx.createLinearGradient(0, y, 0, y + h);
  const cs = Array.isArray(o.colors) ? (o.colors as string[]) : lit ? ['#fff0b8', '#ffc561', '#f29a45'] : skyOf(o.time ?? 'day').stops.map((q) => q[1]);
  cs.forEach((c, i) => g.addColorStop(cs.length > 1 ? i / (cs.length - 1) : 0, c));
  ctx.fillStyle = g;
  ctx.fillRect(x, y, w, h);
  if (typeof o.view === 'function') {
    ctx.save();
    (o.view as (c: C, x: number, y: number, w: number, h: number) => void)(ctx, x, y, w, h);
    ctx.restore();
  } else if (o.view && !lit) {
    ctx.save();
    ctx.translate(x, y);
    const v = String(o.view);
    const s = skyOf(o.time ?? 'day');
    backdrop(ctx, w, h, t, { time: o.time ?? 'day', horizon: 0.95, clouds: 3, light: o.light });
    if (v === 'city') {
      ridge(ctx, w, h, 0.9, { kind: 'city', height: 0.6, color: mix(s.low, '#2b3a66', 0.3), windows: s.stars > 0, mist: 0.2, seed: 4 });
      ridge(ctx, w, h, 1.0, { kind: 'city', height: 0.42, color: mix(s.low, '#1b2448', 0.6), windows: s.stars > 0, mist: 0, seed: 9 });
    } else if (v === 'trees' || v === 'forest' || v === 'garden') {
      ridge(ctx, w, h, 0.86, { kind: 'hills', height: 0.2, color: '#7fae86' });
      ridge(ctx, w, h, 1.0, { kind: 'forest', height: 0.4, color: '#4b8a5c', mist: 0.1, count: 7 });
    } else if (v === 'mountains') ridge(ctx, w, h, 0.95, { kind: 'mountains', height: 0.5, color: '#6f86b0', count: 3 });
    ctx.restore();
  }
  if (o.rain) {
    ctx.strokeStyle = 'rgba(220,235,255,0.55)';
    ctx.lineCap = 'round';
    for (let i = 0; i < 26; i++) {
      const k = (rand(i * 3.3) + t * (0.12 + rand(i) * 0.4)) % 1;
      const px = x + rand(i * 7.7) * w;
      ctx.lineWidth = Math.max(2, w * 0.008);
      ctx.beginPath();
      ctx.moveTo(px, y + k * h);
      ctx.lineTo(px, y + k * h + h * 0.05);
      ctx.stroke();
      circle(ctx, px, y + k * h + h * 0.055, w * 0.008, 'rgba(235,245,255,0.8)');
    }
  }
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  for (const [a, b] of [[0.12, 0.16], [0.36, 0.06]]) {
    ctx.beginPath();
    ctx.moveTo(x + w * (a + 0.3), y);
    ctx.lineTo(x + w * (a + 0.3 + b), y);
    ctx.lineTo(x + w * (a + b - 0.1), y + h);
    ctx.lineTo(x + w * (a - 0.1), y + h);
    ctx.fill();
  }
  if (o.bars !== false) {
    ctx.fillStyle = frame;
    const b = f * 0.5;
    const cols = Math.round(num(o.cols, 2));
    const rows = Math.round(num(o.rows, 2));
    for (let i = 1; i < cols; i++) ctx.fillRect(x + (w * i) / cols - b / 2, y, b, h);
    for (let i = 1; i < rows; i++) ctx.fillRect(x, y + (h * i) / rows - b / 2, w, b);
  }
  const sh = ctx.createLinearGradient(0, y, 0, y + h * 0.2);
  sh.addColorStop(0, 'rgba(30,10,30,0.3)');
  sh.addColorStop(1, 'rgba(30,10,30,0)');
  ctx.fillStyle = sh;
  ctx.fillRect(x, y, w, h * 0.2);
  ctx.restore();
  if (o.curtains) {
    const c = typeof o.curtains === 'string' ? o.curtains : '#e8d5b8';
    for (const e of [-1, 1]) {
      const cx = e < 0 ? x - f * 1.4 : x + w + f * 1.4;
      const cw = w * 0.27;
      const sway = Math.sin(t * 1.1 + e) * w * 0.008;
      ctx.beginPath();
      ctx.moveTo(cx, y - f * 1.6);
      ctx.lineTo(cx - e * cw, y - f * 1.6);
      ctx.bezierCurveTo(cx - e * cw * 0.9, y + h * 0.4, cx - e * cw * 0.45 + sway, y + h * 0.7, cx - e * cw * 0.62 + sway, y + h + f * 2.4);
      ctx.lineTo(cx, y + h + f * 2.4);
      ctx.closePath();
      const cg = ctx.createLinearGradient(cx, 0, cx - e * cw, 0);
      for (let k = 0; k <= 6; k++) cg.addColorStop(k / 6, shade(c, k % 2 ? 0.07 : -0.13));
      ctx.fillStyle = cg;
      ctx.fill();
    }
    rect(ctx, x - f * 2.6, y - f * 2.1, w + f * 5.2, f * 0.7, shade(frame, -0.1), f * 0.35);
  }
  if (o.sill !== false && shape !== 'round') {
    rect(ctx, x - f * 1.7, y + h + f * 0.6, w + f * 3.4, f * 0.95, shade(frame, 0.12), f * 0.25);
    ctx.fillStyle = 'rgba(24,10,34,0.24)';
    ctx.fillRect(x - f * 1.4, y + h + f * 1.55, w + f * 2.8, f * 0.45);
  }
  skyNow = outside;
}

function awning(ctx: C, x: number, y: number, w: number, h: number, t: number, o: Opts = {}) {
  const a = String(o.color ?? '#e4572e');
  const b = String(o.second ?? '#fff1dc');
  const n = Math.round(num(o.count, 11));
  const sw = w / n;
  ctx.save();
  const sg = ctx.createLinearGradient(0, y + h, 0, y + h * 1.75);
  sg.addColorStop(0, 'rgba(24,8,30,0.4)');
  sg.addColorStop(1, 'rgba(24,8,30,0)');
  ctx.fillStyle = sg;
  ctx.fillRect(x + w * 0.02, y + h * 0.9, w * 0.96, h * 0.85);
  for (let i = 0; i < n; i++) {
    const c = i % 2 ? b : a;
    const x0 = x + w * 0.02 + (i * w * 0.96) / n;
    const x1 = x + w * 0.02 + ((i + 1) * w * 0.96) / n;
    const b0 = x + i * sw;
    const wave = Math.sin(t * 1.7 + i * 0.7) * h * 0.035;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x1, y);
    ctx.lineTo(b0 + sw, y + h * 0.8 + wave);
    ctx.arc(b0 + sw / 2, y + h * 0.8 + wave, sw / 2, 0, Math.PI);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, y, 0, y + h * 1.1);
    g.addColorStop(0, shade(c, 0.1));
    g.addColorStop(0.7, c);
    g.addColorStop(1, shade(c, -0.16));
    ctx.fillStyle = g;
    ctx.fill();
  }
  rect(ctx, x, y - h * 0.07, w, h * 0.12, shade(a, 0.18), h * 0.05);
  ctx.restore();
}

function signboard(ctx: C, x: number, y: number, w: number, h: number, str: unknown, o: Opts = {}) {
  if (PROBE.on) PROBE.items.push({ kind: 'sign', label: String(str ?? ''), box: worldBox(ctx, x - w / 2, y - h / 2, x + w / 2, y + h / 2), alpha: ctx.globalAlpha });
  if (settling && !brandNow && String(str ?? '').trim().length > 1) brandNow = String(str).trim();
  const id = !o.lit ? keyOf('signboard', [x, y, w, h, str, o]) : null;
  if (id) keep(ctx, id, [x - w * 0.6, y - h * 0.7, w * 1.2, h * 1.5], (g) => signboardArt(g, x, y, w, h, str, o));
  else signboardArt(ctx, x, y, w, h, str, o);
}
function signboardArt(ctx: C, x: number, y: number, w: number, h: number, str: unknown, o: Opts = {}) {
  const c = String(o.color ?? '#fff1dc');
  const ink = String(o.textColor ?? '#6b3527');
  ctx.save();
  if (o.lit) halo(ctx, x, y, w * 0.75, String(o.glow ?? '#ffc36b'), 0.42);
  rect(ctx, x - w / 2 + h * 0.05, y - h / 2 + h * 0.1, w, h, 'rgba(24,8,30,0.28)', h * 0.24);
  rect(ctx, x - w / 2, y - h / 2, w, h, c, h * 0.24);
  const g = ctx.createLinearGradient(0, y - h / 2, 0, y + h / 2);
  g.addColorStop(0, 'rgba(255,255,255,0.28)');
  g.addColorStop(1, 'rgba(60,20,30,0.14)');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, h * 0.24);
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(x - w / 2 + h * 0.09, y - h / 2 + h * 0.09, w - h * 0.18, h * 0.82, h * 0.17);
  ctx.strokeStyle = alpha(ink, 0.45);
  ctx.lineWidth = h * 0.028;
  ctx.stroke();
  let size = h * num(o.size, 0.56);
  const s = String(str ?? '');
  for (let i = 0; i < 12; i++) {
    ctx.font = `${num(o.weight, 700)} ${size}px ${fontOf(o.font ?? 'serif')}`;
    if (ctx.measureText(s).width < w - h * 0.7) break;
    size *= 0.92;
  }
  text(ctx, s, x, y + h * 0.02, { size, font: o.font ?? 'serif', weight: num(o.weight, 700), color: ink, align: 'center' });
  ctx.restore();
}

function flower(ctx: C, x: number, y: number, h: number, t: number, o: Opts = {}) {
  const color = String(o.color ?? '#ff6b8f');
  const kind = String(o.kind ?? 'daisy');
  const stem = String(o.stem ?? '#4b8f4a');
  const seed = num(o.seed, x * 0.013);
  const sw = Math.sin(t * 1.8 + seed) * h * 0.05;
  const grow = clamp(num(o.grow, 1), 0, 1);
  const H2 = h * grow;
  if (H2 < 1) return;
  const hx = x + sw;
  const hy = y - H2 * 0.82;
  if (o.glow) halo(ctx, hx, hy, h * 1.1, typeof o.glow === 'string' ? o.glow : color, 0.5 + 0.1 * Math.sin(t * 2.4));
  ctx.save();
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.quadraticCurveTo(x - h * 0.05, y - H2 * 0.45, hx, hy);
  ctx.strokeStyle = shade(stem, -0.12);
  ctx.lineWidth = h * 0.05;
  ctx.stroke();
  ctx.strokeStyle = shade(stem, 0.12);
  ctx.lineWidth = h * 0.02;
  ctx.stroke();
  for (const e of [-1, 1]) {
    const ly = y - H2 * (e < 0 ? 0.28 : 0.42);
    ctx.beginPath();
    ctx.moveTo(x - h * 0.02, ly);
    ctx.quadraticCurveTo(x + e * h * 0.12, ly - h * 0.16, x + e * h * 0.25, ly - h * 0.09);
    ctx.quadraticCurveTo(x + e * h * 0.14, ly + h * 0.03, x - h * 0.02, ly);
    ctx.fillStyle = e < 0 ? shade(stem, 0.1) : shade(stem, -0.06);
    ctx.fill();
  }
  const r = h * 0.2 * grow;
  if (kind === 'tulip') {
    for (const [dx, c] of [[-0.45, shade(color, -0.12)], [0.45, shade(color, -0.2)], [0, color]] as [number, string][]) {
      ctx.beginPath();
      ctx.moveTo(hx + dx * r * 0.3, hy + r * 0.7);
      ctx.bezierCurveTo(hx + dx * r - r * 0.9, hy + r * 0.3, hx + dx * r - r * 0.5, hy - r * 0.8, hx + dx * r * 1.3, hy - r * 1.15);
      ctx.bezierCurveTo(hx + dx * r + r * 0.5, hy - r * 0.8, hx + dx * r + r * 0.9, hy + r * 0.3, hx + dx * r * 0.3, hy + r * 0.7);
      ctx.fillStyle = c;
      ctx.fill();
    }
  } else {
    const n = kind === 'sunflower' ? 14 : kind === 'poppy' ? 5 : num(o.petals, 7);
    const len = kind === 'poppy' ? 0.8 : 1;
    for (const layer of [0, 1]) for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + layer * (Math.PI / n) + sw * 0.004;
      const pr = r * (layer ? 0.86 : 1.05) * len;
      ctx.save();
      ctx.translate(hx, hy);
      ctx.rotate(a);
      const g = ctx.createLinearGradient(0, 0, pr * 1.3, 0);
      g.addColorStop(0, shade(color, -0.2));
      g.addColorStop(1, layer ? shade(color, 0.16) : shade(color, -0.04));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(pr * 0.72, 0, pr * 0.62, pr * (kind === 'poppy' ? 0.62 : kind === 'sunflower' ? 0.2 : 0.32), 0, 0, TAU);
      ctx.fill();
      ctx.restore();
    }
    const c = String(o.center ?? (kind === 'sunflower' ? '#6b3f22' : kind === 'poppy' ? '#33222c' : '#ffd34d'));
    circle(ctx, hx, hy, r * (kind === 'sunflower' ? 0.55 : 0.34), c);
    circle(ctx, hx - r * 0.09, hy - r * 0.1, r * (kind === 'sunflower' ? 0.3 : 0.17), shade(c, 0.22));
  }
  ctx.restore();
}

function bush(ctx: C, x: number, y: number, w: number, t: number, o: Opts = {}) {
  const color = String(o.color ?? atTime('#4e8f58'));
  const lx = leftLit(o);
  const seed = num(o.seed, 1);
  const n = 7;
  const sw = Math.sin(t * 1.4 + seed) * w * 0.008;
  ellipse(ctx, x + lx * w * 0.05, y + w * 0.01, w * 0.56, w * 0.05, 'rgba(16,10,34,0.26)');
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - w, y - w * 1.2, w * 2, w * 1.215);
  ctx.clip();
  for (const [dx, dy, f, c] of [[0, 0, 1, shade(color, -0.2)], [-lx * 0.03, -0.035, 0.86, color], [-lx * 0.07, -0.09, 0.56, shade(color, 0.15)]] as [number, number, number, string][]) {
    ctx.beginPath();
    for (let i = 0; i < n; i++) {
      const k = i / (n - 1) - 0.5;
      const r = w * (0.15 + 0.1 * Math.cos(k * 3)) * f * (0.85 + rand(seed + i * 3) * 0.3);
      const px = x + (k * 0.8 * (f < 0.7 ? 0.8 : 1) + dx) * w + sw * (1 + f);
      const py = y - w * (0.12 + 0.14 * Math.cos(k * 3.1)) + dy * w;
      ctx.moveTo(px + r, py);
      ctx.arc(px, py, r, 0, TAU);
    }
    ctx.fillStyle = c;
    ctx.fill();
  }
  for (let i = 0; i < 22; i++) {
    const k = rand(seed * 3 + i * 5.3) - 0.5;
    const px = x + k * w * 0.86 + sw * 1.5;
    const py = y - w * (0.06 + rand(seed + i * 3.7) * 0.34 * Math.cos(k * 2.8));
    ellipse(ctx, px, py, w * 0.032, w * 0.016, alpha(shade(color, i % 2 ? 0.3 : -0.3), 0.75), rand(i) * 3);
  }
  if (o.flowers) for (let i = 0; i < 9; i++) {
    const k = rand(seed * 7 + i * 3.3) - 0.5;
    const px = x + k * w * 0.84 + sw * 1.5;
    const py = y - w * (0.08 + rand(seed * 5 + i * 2.7) * 0.28);
    const c = typeof o.flowers === 'string' ? o.flowers : ['#ff7a9a', '#ffd34d', '#ffffff'][i % 3];
    for (let q = 0; q < 5; q++) circle(ctx, px + Math.cos(q * 1.257) * w * 0.018, py + Math.sin(q * 1.257) * w * 0.018, w * 0.015, c);
    circle(ctx, px, py, w * 0.011, '#fff3c4');
  }
  ctx.restore();
}

function rock(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const id = true ? keyOf('rock', [x, y, w, o]) : null;
  if (id) keep(ctx, id, [x - w * 0.75, y - w * num(o.height, 0.62) * 1.35, w * 1.5, w * num(o.height, 0.62) * 1.35 + w * 0.1], (g) => rockArt(g, x, y, w, o));
  else rockArt(ctx, x, y, w, o);
}
function rockArt(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const color = String(o.color ?? atTime('#8d8a99'));
  const lx = leftLit(o);
  const seed = num(o.seed, 1);
  const h = w * num(o.height, 0.62);
  const j = (i: number) => 0.86 + rand(seed * 5 + i * 3.1) * 0.26;
  ellipse(ctx, x + lx * w * 0.1, y, w * 0.6, w * 0.075, 'rgba(16,10,34,0.3)');
  const pts: P[] = [[-0.5, 0], [-0.46 * j(1), -0.42 * j(2)], [-0.2, -0.86 * j(3)], [0.12, -1.0 * j(4)], [0.4 * j(5), -0.62 * j(6)], [0.52, 0]].map(([a, b]) => [x + a * w, y + b * h] as P);
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.lineWidth = w * 0.07;
  ctx.stroke();
  ctx.fill();
  ctx.save();
  ctx.clip();
  const lit = lx > 0 ? [pts[0], pts[1], pts[2], [x - w * 0.06, y - h * 0.42], [x - w * 0.16, y]] : [pts[5], pts[4], pts[3], [x + w * 0.14, y - h * 0.42], [x + w * 0.2, y]];
  polygon(ctx, lit as number[][], shade(color, 0.17));
  const dark = lx > 0 ? [pts[3], pts[4], pts[5], [x + w * 0.16, y], [x + w * 0.1, y - h * 0.5]] : [pts[2], pts[1], pts[0], [x - w * 0.2, y], [x - w * 0.12, y - h * 0.5]];
  polygon(ctx, dark as number[][], shade(color, -0.2));
  ctx.restore();
  if (o.snow || o.moss) {
    ctx.beginPath();
    ctx.moveTo(pts[1][0], pts[1][1] + h * 0.05);
    ctx.quadraticCurveTo(pts[2][0], pts[2][1] - h * 0.18, pts[3][0], pts[3][1] - h * 0.04);
    ctx.quadraticCurveTo(pts[4][0], pts[4][1] - h * 0.12, pts[4][0], pts[4][1] + h * 0.06);
    ctx.quadraticCurveTo(x, y - h * 0.6, pts[1][0], pts[1][1] + h * 0.05);
    ctx.fillStyle = o.snow ? '#ffffff' : '#6ea24f';
    ctx.fill();
  }
}

function foliage(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const side = String(o.side ?? 'left');
  const kind = String(o.kind ?? 'leaves');
  const color = String(o.color ?? '#1f4a3a');
  const size = Math.min(W, H) * num(o.size, 0.42);
  const spots: [number, number, number][] = [];
  if (side.includes('top')) spots.push([side.includes('right') ? W * 1.02 : side.includes('left') ? -W * 0.02 : W * 0.5, -H * 0.01, side.includes('right') ? 2.35 : side.includes('left') ? 0.8 : Math.PI / 2]);
  else if (side === 'both') spots.push([-W * 0.03, H * 1.01, -0.95], [W * 1.03, H * 1.01, -2.2]);
  else spots.push([side === 'right' ? W * 1.03 : -W * 0.03, H * 1.01, side === 'right' ? -2.2 : -0.95]);
  ctx.save();
  if (o.blur !== 0) ctx.filter = `blur(${num(o.blur, 2.5) * (Math.min(W, H) / 1080)}px)`;
  for (const [bx, by, dir] of spots) for (let i = 0; i < 8; i++) {
    const a = dir + (i / 7 - 0.5) * 1.75 + Math.sin(t * 0.9 + i * 1.3) * 0.035;
    const len = size * (0.62 + rand(i * 3.9 + bx) * 0.5);
    const c = shade(color, (i % 3) * 0.07 - 0.04);
    ctx.save();
    ctx.translate(bx, by);
    ctx.rotate(a);
    if (kind === 'fern' || kind === 'pine' || kind === 'palm') {
      ctx.strokeStyle = c;
      ctx.lineCap = 'round';
      ctx.lineWidth = size * 0.012;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(len * 0.5, -len * 0.08, len, len * 0.06);
      ctx.stroke();
      const n = 15;
      ctx.lineWidth = size * (kind === 'pine' ? 0.011 : 0.022);
      for (let k = 1; k < n; k++) for (const e of [-1, 1]) {
        const q = k / n;
        const px = len * q;
        const py = -len * 0.16 * q * (1 - q) * 1.6 + len * 0.06 * q * q;
        const l = len * (kind === 'palm' ? 0.34 : 0.22) * Math.sin(Math.min(1, q * 1.1 + 0.12) * Math.PI * 0.94);
        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.quadraticCurveTo(px + l * 0.5, py + e * l * 0.55, px + l * 0.75, py + e * l * 0.95);
        ctx.stroke();
      }
    } else {
      const lw = len * 0.2;
      const g = ctx.createLinearGradient(0, -lw, 0, lw);
      g.addColorStop(0, shade(c, 0.12));
      g.addColorStop(0.5, c);
      g.addColorStop(1, shade(c, -0.14));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.bezierCurveTo(len * 0.25, -lw * 1.25, len * 0.75, -lw * 1.05, len, 0);
      ctx.bezierCurveTo(len * 0.75, lw * 0.95, len * 0.25, lw * 1.05, 0, 0);
      ctx.fill();
      ctx.strokeStyle = shade(c, 0.22);
      ctx.lineWidth = size * 0.006;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.quadraticCurveTo(len * 0.5, -lw * 0.12, len * 0.95, 0);
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

function cup(ctx: C, x: number, y: number, w: number, t: number, o: Opts = {}) {
  const color = String(o.color ?? '#fff1dc');
  const lx = leftLit(o);
  const drink = String(o.drink ?? '#5a2f1c');
  const h = w * 0.86;
  const top = y - h;
  ctx.save();
  if (o.saucer !== false) {
    ellipse(ctx, x + lx * w * 0.1, y + w * 0.09, w * 0.98, w * 0.16, 'rgba(24,8,30,0.28)');
    ellipse(ctx, x, y + w * 0.02, w * 0.92, w * 0.15, shade(color, -0.12));
    ellipse(ctx, x, y - w * 0.005, w * 0.88, w * 0.13, shade(color, 0.05));
    ellipse(ctx, x, y - w * 0.005, w * 0.5, w * 0.07, shade(color, -0.12));
  } else ellipse(ctx, x + lx * w * 0.08, y, w * 0.56, w * 0.08, 'rgba(24,8,30,0.3)');
  const e = num(o.handle, 1) < 0 ? -1 : 1;
  ctx.beginPath();
  ctx.ellipse(x + e * w * 0.54, top + h * 0.42, w * 0.2, h * 0.25, 0, 0, TAU);
  ctx.strokeStyle = shade(color, -0.14);
  ctx.lineWidth = w * 0.095;
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(x - w * 0.52, top);
  ctx.bezierCurveTo(x - w * 0.52, top + h * 0.62, x - w * 0.36, y, x - w * 0.24, y);
  ctx.lineTo(x + w * 0.24, y);
  ctx.bezierCurveTo(x + w * 0.36, y, x + w * 0.52, top + h * 0.62, x + w * 0.52, top);
  ctx.closePath();
  const g = ctx.createLinearGradient(x - lx * w * 0.5, 0, x + lx * w * 0.5, 0);
  g.addColorStop(0, shade(color, 0.12));
  g.addColorStop(0.45, color);
  g.addColorStop(1, shade(color, -0.26));
  ctx.fillStyle = g;
  ctx.fill();
  ctx.save();
  ctx.clip();
  if (o.band) {
    ctx.fillStyle = String(o.band);
    ctx.fillRect(x - w, top + h * 0.5, w * 2, h * 0.16);
  }
  ctx.fillStyle = 'rgba(255,255,255,0.4)';
  ctx.beginPath();
  ctx.ellipse(x - lx * w * 0.36, top + h * 0.36, w * 0.045, h * 0.24, lx * -0.12, 0, TAU);
  ctx.fill();
  ctx.restore();
  ellipse(ctx, x, top, w * 0.52, w * 0.12, shade(color, 0.08));
  ellipse(ctx, x, top + w * 0.01, w * 0.46, w * 0.095, shade(drink, -0.15));
  ellipse(ctx, x, top + w * 0.025, w * 0.43, w * 0.078, drink);
  if (o.foam !== false) {
    ellipse(ctx, x, top + w * 0.022, w * 0.3, w * 0.05, mix(drink, '#ffe6bf', 0.75));
    heart(ctx, x, top + w * 0.02, w * 0.15, mix(drink, '#fff6e2', 0.95));
  }
  if (typeof o.logo === 'function') (o.logo as (c: C, x: number, y: number, s: number) => void)(ctx, x, top + h * 0.5, w * 0.42);
  else if (typeof o.logo === 'string') text(ctx, o.logo, x, top + h * 0.5, { size: w * 0.13, font: 'serif', weight: 700, color: String(o.logoColor ?? '#6b3527'), align: 'center', maxWidth: w * 0.72 });
  if (o.steam !== false) steam(ctx, x, top - w * 0.02, w * 0.9, t, { alpha: 0.42 });
  ctx.restore();
}

function lamp(ctx: C, x: number, y: number, h: number, t: number, o: Opts = {}) {
  const kind = String(o.kind ?? 'street');
  const color = String(o.color ?? '#2c2f45');
  const glow = String(o.glow ?? '#ffcf82');
  const on = o.on === false ? 0 : clamp(num(o.on === true ? 1 : o.on, 1), 0, 1) * (0.94 + 0.06 * Math.sin(t * 9 + x));
  ctx.save();
  ctx.lineCap = 'round';
  if (kind === 'hanging') {
    line(ctx, x, y, x, y + h * 0.62, color, h * 0.02);
    if (on) halo(ctx, x, y + h * 0.95, h * 1.7, glow, 0.5 * on);
    ctx.beginPath();
    ctx.moveTo(x - h * 0.08, y + h * 0.6);
    ctx.bezierCurveTo(x - h * 0.12, y + h * 0.72, x - h * 0.34, y + h * 0.78, x - h * 0.36, y + h * 0.94);
    ctx.lineTo(x + h * 0.36, y + h * 0.94);
    ctx.bezierCurveTo(x + h * 0.34, y + h * 0.78, x + h * 0.12, y + h * 0.72, x + h * 0.08, y + h * 0.6);
    ctx.closePath();
    const g = ctx.createLinearGradient(x - h * 0.36, 0, x + h * 0.36, 0);
    g.addColorStop(0, shade(color, 0.22));
    g.addColorStop(1, shade(color, -0.18));
    ctx.fillStyle = g;
    ctx.fill();
    ellipse(ctx, x, y + h * 0.94, h * 0.36, h * 0.05, on ? mix(color, glow, 0.8 * on) : shade(color, -0.3));
    circle(ctx, x, y + h * 0.96, h * 0.075, on ? '#fff6da' : '#b9b2a4');
  } else if (kind === 'table' || kind === 'floor') {
    const base = kind === 'table' ? 0.62 : 0.8;
    ellipse(ctx, x, y, h * 0.2, h * 0.035, shade(color, -0.1));
    line(ctx, x, y, x, y - h * base, color, h * 0.035);
    if (on) halo(ctx, x, y - h * (base + 0.1), h * 1.5, glow, 0.55 * on);
    ctx.beginPath();
    const s = kind === 'table' ? 1 : 0.62;
    ctx.moveTo(x - h * 0.17 * s, y - h);
    ctx.lineTo(x + h * 0.17 * s, y - h);
    ctx.lineTo(x + h * 0.32 * s, y - h * base);
    ctx.quadraticCurveTo(x, y - h * (base - 0.05), x - h * 0.32 * s, y - h * base);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, y - h, 0, y - h * base);
    const sh = String(o.shade ?? '#f0c98a');
    g.addColorStop(0, on ? mix(sh, glow, 0.5) : sh);
    g.addColorStop(1, on ? '#fff3cf' : shade(sh, -0.1));
    ctx.fillStyle = g;
    ctx.fill();
  } else {
    const e = num(o.side, 1) < 0 ? -1 : 1;
    ellipse(ctx, x, y, h * 0.045, h * 0.012, 'rgba(16,10,34,0.35)');
    ctx.fillStyle = shade(color, -0.08);
    ctx.beginPath();
    ctx.roundRect(x - h * 0.022, y - h * 0.09, h * 0.044, h * 0.09, h * 0.008);
    ctx.fill();
    line(ctx, x, y, x, y - h * 0.86, color, h * 0.016);
    ctx.beginPath();
    ctx.moveTo(x, y - h * 0.86);
    ctx.quadraticCurveTo(x, y - h * 0.97, x + e * h * 0.1, y - h * 0.965);
    ctx.strokeStyle = color;
    ctx.lineWidth = h * 0.014;
    ctx.stroke();
    const px = x + e * h * 0.12;
    const py = y - h * 0.95;
    if (on) {
      halo(ctx, px, py, h * 0.55, glow, 0.6 * on);
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      const g = ctx.createLinearGradient(0, py, 0, y);
      g.addColorStop(0, alpha(glow, 0.32 * on));
      g.addColorStop(1, alpha(glow, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(px - h * 0.03, py);
      ctx.lineTo(px + h * 0.03, py);
      ctx.lineTo(px + h * 0.26, y);
      ctx.lineTo(px - h * 0.26, y);
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.moveTo(px - h * 0.05, py);
    ctx.quadraticCurveTo(px, py - h * 0.06, px + h * 0.05, py);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ellipse(ctx, px, py + h * 0.004, h * 0.036, h * 0.014, on ? '#fff6da' : '#b9b2a4');
  }
  ctx.restore();
}

function crown2(ctx: C, blobs: [number, number, number][], color: string, lx: number, flecks: number, seed: number, size: number) {
  const layer = (dx: number, dy: number, f: number, c: string) => {
    ctx.beginPath();
    for (const [px, py, r] of blobs) {
      ctx.moveTo(px + dx * r + r * f, py + dy * r);
      ctx.arc(px + dx * r, py + dy * r, r * f, 0, TAU);
    }
    ctx.fillStyle = c;
    ctx.fill();
  };
  layer(0, 0, 1, shade(color, -0.18));
  layer(-lx * 0.1, -0.12, 0.86, color);
  layer(-lx * 0.26, -0.3, 0.52, shade(color, 0.13));
  for (let i = 0; i < flecks; i++) {
    const [bx, by, r] = blobs[i % blobs.length];
    const a = rand(seed + i * 3.7) * TAU;
    const d = Math.sqrt(rand(seed + i * 5.1)) * r * 0.9;
    const px = bx + Math.cos(a) * d;
    const py = by + Math.sin(a) * d;
    const up = (py - by) / r + ((px - bx) / r) * lx * 0.6;
    ellipse(ctx, px, py, size * 0.018, size * 0.009, alpha(shade(color, up < -0.1 ? 0.32 : -0.32), 0.7), a);
  }
}

function tree(ctx: C, x: number, y: number, size: number, t = 0, o: Opts = {}) {
  const kind = String(o.kind ?? 'oak');
  const lx = leftLit(o);
  const seed = num(o.seed, Math.abs(Math.round(x * 0.37)) % 97);
  const sw = Math.sin(t * 1.1 + seed) * size * 0.01;
  const palette: Record<string, string> = { pine: '#2f6b4f', palm: '#4c9a4f', cherry: '#f59bb4', autumn: '#e07b39', birch: '#8fb84f', oak: '#5a9a4c', round: '#5a9a4c', dead: '#6b5a50' };
  const color = String(o.color ?? o.leaves ?? atTime(palette[kind] ?? '#5a9a4c'));
  const bark = String(o.trunk ?? atTime(kind === 'birch' ? '#ece6dc' : kind === 'palm' ? '#a5794f' : '#7a4f38'));
  ctx.save();
  ellipse(ctx, x + lx * size * 0.06, y + size * 0.004, size * (kind === 'pine' ? 0.2 : 0.26), size * 0.03, 'rgba(16,10,34,0.24)');
  const trunk = (w0: number, w1: number, top: number, bend = 0) => {
    ctx.beginPath();
    ctx.moveTo(x - w0 * 1.5, y);
    ctx.quadraticCurveTo(x - w0 * 0.8, y - size * 0.06, x - w0 * 0.72 + bend * 0.4, y - top * 0.45);
    ctx.lineTo(x - w1 + bend + sw, y - top);
    ctx.lineTo(x + w1 + bend + sw, y - top);
    ctx.lineTo(x + w0 * 0.72 + bend * 0.4, y - top * 0.45);
    ctx.quadraticCurveTo(x + w0 * 0.8, y - size * 0.06, x + w0 * 1.5, y);
    ctx.closePath();
    const g = ctx.createLinearGradient(x - lx * w0, 0, x + lx * w0, 0);
    g.addColorStop(0, shade(bark, 0.14));
    g.addColorStop(0.5, bark);
    g.addColorStop(1, shade(bark, -0.26));
    ctx.fillStyle = g;
    ctx.fill();
  };
  if (kind === 'pine') {
    trunk(size * 0.03, size * 0.02, size * 0.3);
    const tiers = 5;
    for (let i = 0; i < tiers; i++) {
      const k = i / (tiers - 1);
      const w = size * lerp(0.27, 0.09, k);
      const yy = y - size * lerp(0.14, 0.72, k);
      const h = size * lerp(0.34, 0.26, k);
      const dx = sw * (1 + k * 2);
      const half = (e: number, c: string) => {
        ctx.beginPath();
        ctx.moveTo(x + dx * 1.3, yy - h);
        ctx.quadraticCurveTo(x + e * w * 0.35 + dx, yy - h * 0.35, x + e * w + dx, yy);
        ctx.quadraticCurveTo(x + e * w * 0.55 + dx, yy + h * 0.1, x + e * w * 0.4 + dx, yy - h * 0.02);
        ctx.quadraticCurveTo(x + e * w * 0.16 + dx, yy + h * 0.13, x + dx, yy + h * 0.03);
        ctx.closePath();
        ctx.fillStyle = c;
        ctx.fill();
      };
      half(-lx, shade(color, 0.08 + k * 0.05));
      half(lx, shade(color, -0.16 + k * 0.05));
      if (o.snow) {
        ctx.beginPath();
        ctx.moveTo(x + dx * 1.3, yy - h);
        ctx.quadraticCurveTo(x - lx * w * 0.35 + dx, yy - h * 0.35, x - lx * w + dx, yy);
        ctx.quadraticCurveTo(x - lx * w * 0.45 + dx, yy - h * 0.16, x - lx * w * 0.2 + dx, yy - h * 0.34);
        ctx.quadraticCurveTo(x + dx, yy - h * 0.5, x + lx * w * 0.22 + dx, yy - h * 0.52);
        ctx.closePath();
        ctx.fillStyle = '#f4f8ff';
        ctx.fill();
      }
    }
  } else if (kind === 'palm') {
    const bend = size * 0.12 * (num(o.lean, 1) < 0 ? -1 : 1);
    trunk(size * 0.03, size * 0.018, size * 0.72, bend);
    for (let i = 1; i < 9; i++) {
      const k = i / 9;
      const tx = x + bend * (k < 0.45 ? k * 0.89 : lerp(0.4, 1, (k - 0.45) / 0.55)) + sw * k;
      line(ctx, tx - size * 0.022, y - size * 0.72 * k, tx + size * 0.022, y - size * 0.72 * k - size * 0.008, alpha(shade(bark, -0.4), 0.5), size * 0.006);
    }
    const hx = x + bend + sw;
    const hy = y - size * 0.72;
    for (let i = 0; i < 9; i++) {
      const a = -Math.PI * 0.5 + (i / 8 - 0.5) * Math.PI * 1.5 + Math.sin(t * 1.3 + i) * 0.04;
      const l = size * (0.32 + 0.06 * Math.sin(i * 2.3));
      const ex = hx + Math.cos(a) * l;
      const ey = hy + Math.sin(a) * l * 0.62 + l * 0.38;
      const cx = hx + Math.cos(a) * l * 0.62;
      const cy = hy + Math.sin(a) * l * 0.75 - l * 0.16;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.quadraticCurveTo(cx, cy - l * 0.12, ex, ey);
      ctx.quadraticCurveTo(cx, cy + l * 0.16, hx, hy);
      ctx.fillStyle = shade(color, i % 2 ? 0.08 : -0.12);
      ctx.fill();
    }
    for (const dx of [-0.02, 0.022]) circle(ctx, hx + size * dx, hy + size * 0.022, size * 0.022, '#6b4226');
  } else if (kind === 'dead') {
    trunk(size * 0.04, size * 0.02, size * 0.5);
    ctx.strokeStyle = shade(bark, -0.1);
    ctx.lineCap = 'round';
    const br = (bx: number, by: number, a: number, l: number, d: number) => {
      const ex = bx + Math.cos(a) * l;
      const ey = by + Math.sin(a) * l;
      ctx.lineWidth = size * 0.011 * d;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.quadraticCurveTo(bx + Math.cos(a + 0.3) * l * 0.5, by + Math.sin(a + 0.3) * l * 0.5, ex, ey);
      ctx.stroke();
      if (d > 1) {
        br(ex, ey, a - 0.45, l * 0.64, d - 1);
        br(ex, ey, a + 0.5, l * 0.58, d - 1);
      }
    };
    for (const a of [-2.3, -1.6, -0.9]) br(x + sw, y - size * 0.48, a, size * 0.21, 3);
  } else {
    trunk(size * 0.042, size * 0.024, size * 0.52);
    if (kind === 'birch') for (let i = 0; i < 6; i++) line(ctx, x - size * 0.02 + rand(i) * size * 0.02, y - size * (0.08 + i * 0.065), x + rand(i + 4) * size * 0.03, y - size * (0.08 + i * 0.065), '#3b3536', size * 0.008);
    ctx.strokeStyle = shade(bark, -0.12);
    ctx.lineCap = 'round';
    ctx.lineWidth = size * 0.022;
    for (const e of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(x, y - size * 0.4);
      ctx.quadraticCurveTo(x + e * size * 0.06, y - size * 0.5, x + e * size * 0.14 + sw, y - size * 0.58);
      ctx.stroke();
    }
    const wide = kind === 'birch' ? 0.72 : 1;
    const b: [number, number, number][] = [[-0.2, -0.56, 0.155], [0.2, -0.56, 0.155], [-0.1, -0.7, 0.165], [0.12, -0.7, 0.17], [0, -0.84, 0.15], [0, -0.58, 0.16], [-0.26, -0.68, 0.1], [0.27, -0.69, 0.1]].map(([a, c, r]) => [x + a * size * wide + sw * (1.5 - c), y + c * size, r * size] as [number, number, number]);
    crown2(ctx, b, color, lx, 34, seed, size);
  }
  ctx.restore();
}

function shelf(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const id = true ? keyOf('shelf', [x, y, w, o]) : null;
  if (id) keep(ctx, id, [x - w * 0.02, y - num(o.height, w * 0.22) * 1.25, w * 1.04, num(o.height, w * 0.22) * 1.6], (g) => shelfArt(g, x, y, w, o));
  else shelfArt(ctx, x, y, w, o);
}
function shelfArt(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const wood = String(o.color ?? '#8a5638');
  const h = num(o.height, w * 0.22);
  const kind = o.items ?? 'books';
  const seed = num(o.seed, 1);
  const cs = Array.isArray(o.colors) ? (o.colors as string[]) : ['#c8553d', '#2f7f7a', '#e8b04a', '#5b6cb0', '#f1e2c8', '#8a4b6b', '#4e8f58'];
  ctx.save();
  if (typeof kind === 'function') (kind as (c: C, x: number, y: number, w: number, h: number) => void)(ctx, x, y, w, h);
  else {
    let px = x + w * 0.03;
    let i = 0;
    while (px < x + w * 0.95) {
      const v = rand(seed * 7 + i * 3.3);
      const c = cs[Math.floor(rand(seed + i * 5.9) * cs.length)];
      if (kind === 'jars' || kind === 'bottles') {
        const jw = h * (kind === 'jars' ? 0.42 : 0.24);
        const jh = h * (kind === 'jars' ? 0.55 : 0.78) * (0.85 + v * 0.2);
        if (px + jw > x + w * 0.97) break;
        rect(ctx, px, y - jh, jw, jh, alpha(mix(c, '#ffffff', 0.25), 0.95), jw * 0.2);
        rect(ctx, px, y - jh * 0.62, jw, jh * 0.62, c, jw * 0.18);
        rect(ctx, px + jw * (kind === 'jars' ? 0.08 : 0.32), y - jh - h * 0.09, jw * (kind === 'jars' ? 0.84 : 0.36), h * 0.12, kind === 'jars' ? '#d9a864' : shade(c, -0.2), h * 0.02);
        rect(ctx, px + jw * 0.14, y - jh * 0.86, jw * 0.12, jh * 0.7, 'rgba(255,255,255,0.4)', jw * 0.06);
        px += jw + h * (0.08 + v * 0.1);
      } else if (kind === 'plants') {
        const pw = h * 0.4;
        if (px + pw > x + w * 0.97) break;
        polygon(ctx, [[px + pw * 0.08, y - h * 0.3], [px + pw * 0.92, y - h * 0.3], [px + pw * 0.78, y], [px + pw * 0.22, y]], c);
        for (let k = 0; k < 7; k++) {
          const a = -Math.PI / 2 + (k / 6 - 0.5) * 2.2;
          ellipse(ctx, px + pw / 2 + Math.cos(a) * h * 0.2, y - h * 0.34 + Math.sin(a) * h * 0.24, h * 0.17, h * 0.05, shade('#4e8f58', (k % 3) * 0.12 - 0.12), a);
        }
        px += pw + h * 0.22;
      } else {
        const bw = h * (0.1 + v * 0.1);
        const bh = h * (0.62 + rand(i * 9 + seed) * 0.34);
        if (px + bw > x + w * 0.97) break;
        const lean = v > 0.9 ? 0.16 : 0;
        ctx.save();
        ctx.translate(px + bw / 2, y);
        ctx.rotate(lean);
        rect(ctx, -bw / 2, -bh, bw, bh, c, bw * 0.12);
        rect(ctx, -bw / 2, -bh, bw * 0.24, bh, 'rgba(255,255,255,0.18)', bw * 0.1);
        rect(ctx, -bw * 0.32, -bh * 0.82, bw * 0.64, bh * 0.07, alpha('#fff1dc', 0.7), 1);
        rect(ctx, -bw * 0.32, -bh * 0.2, bw * 0.64, bh * 0.04, alpha('#fff1dc', 0.5), 1);
        ctx.restore();
        px += bw * (lean ? 1.7 : 1.04) + (v > 0.82 ? h * 0.16 : 0);
      }
      i++;
    }
  }
  const th = Math.max(5, h * 0.12);
  ctx.fillStyle = 'rgba(24,8,30,0.26)';
  ctx.fillRect(x + w * 0.01, y + th, w * 0.98, th * 0.9);
  rect(ctx, x, y, w, th, shade(wood, 0.1), th * 0.25);
  rect(ctx, x, y + th * 0.6, w, th * 0.4, shade(wood, -0.18), th * 0.2);
  ctx.restore();
}

function table(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const id = true ? keyOf('table', [x, y, w, h, o]) : null;
  if (id) keep(ctx, id, [x - w * 0.62, y - h - w * 0.06, w * 1.24, h + w * 0.13], (g) => tableArt(g, x, y, w, h, o));
  else tableArt(ctx, x, y, w, h, o);
}
function tableArt(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const color = String(o.color ?? '#a86a42');
  const lx = leftLit(o);
  const th = Math.max(8, w * 0.045);
  ctx.save();
  ellipse(ctx, x + lx * w * 0.04, y, w * 0.56, w * 0.05, 'rgba(24,8,30,0.28)');
  for (const e of [-0.42, 0.42]) {
    const g = ctx.createLinearGradient(x + e * w - w * 0.03, 0, x + e * w + w * 0.03, 0);
    g.addColorStop(0, shade(color, 0.05));
    g.addColorStop(1, shade(color, -0.28));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x + e * w - w * 0.032, y - h);
    ctx.lineTo(x + e * w + w * 0.032, y - h);
    ctx.lineTo(x + e * w * 1.02 + w * 0.02, y);
    ctx.lineTo(x + e * w * 1.02 - w * 0.02, y);
    ctx.fill();
  }
  ctx.fillStyle = shade(color, -0.24);
  ctx.fillRect(x - w * 0.42, y - h + th * 0.6, w * 0.84, th * 1.3);
  if (o.cloth) {
    const c = typeof o.cloth === 'string' ? o.cloth : '#fff1dc';
    ctx.beginPath();
    ctx.moveTo(x - w * 0.5, y - h);
    ctx.lineTo(x + w * 0.5, y - h);
    for (let i = 8; i >= 0; i--) ctx.quadraticCurveTo(x - w * 0.5 + (w * (i + 0.5)) / 9, y - h + h * 0.42, x - w * 0.5 + (w * i) / 9, y - h + h * 0.32);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, y - h, 0, y - h * 0.6);
    g.addColorStop(0, c);
    g.addColorStop(1, shade(c, -0.2));
    ctx.fillStyle = g;
    ctx.fill();
  }
  const g = ctx.createLinearGradient(x - lx * w * 0.5, 0, x + lx * w * 0.5, 0);
  g.addColorStop(0, shade(color, 0.22));
  g.addColorStop(1, shade(color, -0.04));
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(x - w * 0.52, y - h - th * 0.5, w * 1.04, th, th * 0.35);
  ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.2)';
  ctx.fillRect(x - w * 0.5, y - h - th * 0.44, w, th * 0.16);
  ctx.restore();
}

function robot(ctx: C, xIn: unknown, y: number, size: number, o: Opts = {}): { head: [number, number, number]; hands: P[] } {
  const S = Math.max(8, num(size, 400));
  const t = num(o.t, 0);
  const moving = Array.isArray(xIn);
  const x = nudged(ctx, 'robot', moving ? num(key(t, xIn), 0) : num(xIn, 0), S);
  const vx = moving ? num(key(t + 0.05, xIn), x) - num(key(t - 0.05, xIn), x) : 0;
  const pose = String(scheduleAt(t, o.pose).cur ?? (Math.abs(vx) > S * 0.004 ? 'walk' : 'stand')).toLowerCase();
  const ms = scheduleAt(t, o.mood ?? o.face);
  const mood = resolveMood(ms.cur ?? 'smile');
  const pop = ms.since >= 0 ? 1 - easeOut(seg(t, ms.since, ms.since + 0.3)) : 0;
  const color = isColor(o.color) ? String(o.color) : '#e9eef4';
  const accent = isColor(o.accent) ? String(o.accent) : '#ff7a2b';
  const glow = isColor(o.eyes) ? String(o.eyes) : '#6fe3ff';
  const dir = num(o.facing, moving && vx < 0 ? -1 : moving && vx > 0 ? 1 : 0);
  const lx = leftLit(o);
  const sadly = ['sad', 'cry', 'worried', 'scared', 'sleepy'].includes(mood);
  const joy = ['happy', 'laugh', 'excited', 'grin', 'love', 'proud'].includes(mood);
  const walk = pose === 'walk' || pose === 'run';
  const bob = walk ? -Math.abs(Math.sin(t * 8)) * S * 0.02 : joy ? -Math.abs(Math.sin(t * 5)) * S * 0.022 : Math.sin(t * 2.1) * S * 0.005;
  const ow = Math.max(0.8, S * 0.006);
  const dark = shade(color, -0.42);
  const R = S * 0.25;
  const hy = -S * 0.66 + (sadly ? S * 0.035 : 0) + bob;
  const hx = dir * S * 0.02 + (walk ? Math.sin(t * 8) * S * 0.008 : 0);
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  if (o.shadow !== false) ellipse(ctx, lx * S * 0.03, 0, S * 0.25, S * 0.032, 'rgba(14,8,30,0.3)');
  const part = (fill: string, build: () => void, y0: number, y1: number) => {
    ctx.beginPath();
    build();
    ctx.closePath();
    const g = ctx.createLinearGradient(-lx * S * 0.26, y0, lx * S * 0.26, y1);
    g.addColorStop(0, shade(fill, 0.16));
    g.addColorStop(0.45, fill);
    g.addColorStop(1, shade(fill, -0.24));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.strokeStyle = shade(fill, -0.5);
    ctx.lineWidth = ow;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'butt';
    ctx.stroke();
  };
  for (const e of [-1, 1]) {
    const lift = walk ? Math.max(0, Math.sin(t * 8 + (e > 0 ? 0 : Math.PI))) * S * 0.05 : 0;
    const fx2 = e * S * 0.085 + (walk ? Math.cos(t * 8 + (e > 0 ? 0 : Math.PI)) * S * 0.04 * (dir || 1) : 0);
    tube(ctx, [[e * S * 0.08, -S * 0.17 + bob], [fx2, -S * 0.045 - lift]], S * 0.06, S * 0.05, dark, TINT, ow, lx);
    part(accent, () => ctx.roundRect(fx2 - S * 0.065 + dir * S * 0.014, -S * 0.062 - lift, S * 0.13, S * 0.062, [S * 0.045, S * 0.045, S * 0.012, S * 0.012]), -S * 0.06, 0);
  }
  const sy = -S * 0.36 + bob;
  const reach: Record<string, (e: number) => P> = {
    wave: (e) => (e > 0 ? [S * 0.31 + Math.sin(t * 9) * S * 0.035, -S * 0.6 + bob] : [-S * 0.24, -S * 0.17 + bob]),
    cheer: (e) => [e * S * 0.3, -S * 0.66 + bob + Math.sin(t * 9 + e) * S * 0.02],
    hold: (e) => [e * S * 0.1, -S * 0.25 + bob],
    present: (e) => (e > 0 ? [S * 0.34, -S * 0.36 + bob] : [-S * 0.22, -S * 0.18 + bob]),
    point: (e) => (e > 0 ? [S * 0.38 * (dir || 1), -S * 0.42 + bob] : [-S * 0.23, -S * 0.18 + bob]),
    think: (e) => (e > 0 ? [S * 0.13, hy + R * 0.95] : [-S * 0.12, -S * 0.24 + bob]),
    reach: (e) => [(dir || 1) * S * (e > 0 ? 0.36 : 0.3), -S * (e > 0 ? 0.36 : 0.3) + bob],
  };
  const want = reach[pose] ?? (sadly ? (e: number): P => [e * S * 0.2, -S * 0.115 + bob] : (e: number): P => [e * S * 0.25 + (walk ? Math.sin(t * 8 + e) * S * 0.03 : 0), -S * 0.17 + bob]);
  const hands: P[] = [];
  const arm = (e: number) => {
    const sh: P = [e * S * 0.155, sy];
    const h = want(e);
    const mid: P = [(sh[0] + h[0]) / 2 + e * S * 0.05, (sh[1] + h[1]) / 2 + S * 0.03];
    tube(ctx, [sh, mid, h], S * 0.052, S * 0.044, dark, TINT, ow, lx);
    circle(ctx, sh[0], sh[1], S * 0.036, shade(color, -0.12), shade(color, -0.5), ow);
    const a = Math.atan2(h[1] - mid[1], h[0] - mid[0]);
    ctx.save();
    ctx.translate(h[0], h[1]);
    ctx.rotate(a);
    part(accent, () => {
      ctx.arc(S * 0.012, 0, S * 0.044, 0.5, TAU - 0.5);
      ctx.lineTo(S * 0.022, 0);
    }, -S * 0.05, S * 0.05);
    ctx.restore();
    hands.push([x + h[0], y + h[1]]);
  };
  arm(-1);
  part(color, () => ctx.roundRect(-S * 0.155, -S * 0.42 + bob, S * 0.31, S * 0.27, [S * 0.07, S * 0.07, S * 0.1, S * 0.1]), -S * 0.42 + bob, -S * 0.15 + bob);
  rect(ctx, -S * 0.085, -S * 0.355 + bob, S * 0.17, S * 0.1, shade(color, -0.16), S * 0.022, shade(color, -0.45), ow * 0.8);
  if (typeof o.chest === 'function') (o.chest as (c: C, x: number, y: number, s: number) => void)(ctx, 0, -S * 0.305 + bob, S * 0.08);
  else {
    const beat = 0.5 + 0.5 * Math.sin(t * (joy ? 7 : sadly ? 1.6 : 3));
    halo(ctx, 0, -S * 0.305 + bob, S * 0.1, joy ? '#ff7a9a' : accent, 0.3 + beat * 0.35);
    heart(ctx, 0, -S * 0.305 + bob, S * (0.052 + beat * 0.008), sadly ? shade(accent, -0.25) : joy ? '#ff5a7a' : accent);
  }
  rect(ctx, -S * 0.05, hy + R * 0.72, S * 0.1, S * 0.06, dark, S * 0.012);
  ctx.save();
  ctx.translate(hx, hy);
  ctx.rotate((sadly ? 0.07 : Math.sin(t * 1.7) * 0.03) + num(o.tilt, 0) + dir * 0.02);
  ctx.scale(1 + pop * 0.09, 1 - pop * 0.06);
  const ant = sadly ? 0.55 + Math.sin(t * 1.4) * 0.04 : Math.sin(t * (joy ? 9 : 2.6)) * (joy ? 0.18 : 0.07);
  ctx.save();
  ctx.translate(0, -R * 0.8);
  ctx.rotate(ant);
  line(ctx, 0, 0, 0, -R * 0.52, dark, S * 0.016);
  halo(ctx, 0, -R * 0.6, R * 0.55, accent, joy ? 0.75 : 0.35);
  circle(ctx, 0, -R * 0.6, R * 0.13, accent, shade(accent, -0.45), ow);
  circle(ctx, -R * 0.04, -R * 0.645, R * 0.035, '#ffffff');
  ctx.restore();
  for (const e of [-1, 1]) part(shade(color, -0.1), () => ctx.roundRect(e * R * 1.06 - R * 0.1, -R * 0.24, R * 0.2, R * 0.48, R * 0.08), -R * 0.24, R * 0.24);
  part(color, () => ctx.roundRect(-R * 1.05, -R * 0.84, R * 2.1, R * 1.66, R * 0.62), -R * 0.84, R * 0.82);
  ctx.beginPath();
  ctx.roundRect(-R * 0.84 + dir * R * 0.08, -R * 0.58, R * 1.68, R * 1.14, R * 0.42);
  const sg = ctx.createLinearGradient(0, -R * 0.6, 0, R * 0.6);
  sg.addColorStop(0, '#1b2440');
  sg.addColorStop(1, '#2b3a63');
  ctx.fillStyle = sg;
  ctx.fill();
  ctx.strokeStyle = shade(color, -0.5);
  ctx.lineWidth = ow;
  ctx.stroke();
  const lk = Array.isArray(o.look) ? o.look : [Math.sin(t * 0.8) * 0.2, 0];
  const ex0 = dir * R * 0.16 + clamp(num(lk[0], 0), -1, 1) * R * 0.1;
  const ey0 = -R * 0.06 + clamp(num(lk[1], 0), -1, 1) * R * 0.1;
  const shut = (t * 0.33 + 0.4) % 1 > 0.955;
  ctx.lineCap = 'round';
  for (const e of [-1, 1]) {
    const ex = ex0 + e * R * 0.36;
    halo(ctx, ex, ey0, R * 0.5, glow, 0.45);
    ctx.strokeStyle = glow;
    ctx.fillStyle = glow;
    ctx.lineWidth = R * 0.11;
    ctx.beginPath();
    if (mood === 'love') heart(ctx, ex, ey0, R * 0.36, '#ff6b8f');
    else if (joy) {
      ctx.arc(ex, ey0 + R * 0.1, R * 0.16, Math.PI * 1.08, Math.PI * 1.92);
      ctx.stroke();
    } else if (shut || mood === 'sleepy') {
      ctx.moveTo(ex - R * 0.15, ey0);
      ctx.lineTo(ex + R * 0.15, ey0);
      ctx.stroke();
    } else {
      const big = mood === 'surprised' || mood === 'shock' || mood === 'scared' ? 1.3 : 1;
      ctx.save();
      ctx.ellipse(ex, ey0, R * 0.155 * big, R * 0.21 * big, 0, 0, TAU);
      ctx.clip();
      ctx.fillRect(ex - R, ey0 - R, R * 2, R * 2);
      circle(ctx, ex - R * 0.05, ey0 - R * 0.08, R * 0.055, '#ffffff');
      if (sadly || mood === 'angry') {
        const k = (mood === 'angry' ? 1 : -1) * e;
        polygon(ctx, [[ex - R * 0.3, ey0 - R * 0.4], [ex + R * 0.3, ey0 - R * 0.4], [ex + R * 0.3, ey0 - R * (0.1 + k * 0.12)], [ex - R * 0.3, ey0 - R * (0.1 - k * 0.12)]], '#1f294a');
      }
      ctx.restore();
    }
  }
  if (mood === 'cry' || mood === 'sad') {
    const k = (t * 0.6) % 1;
    ellipse(ctx, ex0 + R * 0.42, ey0 + R * (0.25 + k * 0.5), R * 0.05, R * 0.075, alpha('#a6e6ff', 1 - k));
  }
  ctx.strokeStyle = glow;
  ctx.fillStyle = glow;
  ctx.lineWidth = R * 0.075;
  ctx.beginPath();
  const my = ey0 + R * 0.38;
  if (o.talk) {
    ctx.ellipse(ex0, my, R * 0.12, R * (0.03 + 0.08 * Math.abs(Math.sin(t * 13))), 0, 0, TAU);
    ctx.fill();
  } else if (mood === 'surprised' || mood === 'shock' || mood === 'scared') {
    ctx.ellipse(ex0, my, R * 0.07, R * 0.09, 0, 0, TAU);
    ctx.fill();
  } else {
    const c = sadly || mood === 'angry' ? -1 : ['neutral', 'serious', 'dead', 'confused'].includes(mood) ? 0 : joy ? 1.5 : 1;
    ctx.moveTo(ex0 - R * 0.15, my - c * R * 0.03);
    ctx.quadraticCurveTo(ex0, my + c * R * 0.1, ex0 + R * 0.15, my - c * R * 0.03);
    ctx.stroke();
  }
  if (joy) for (const e of [-1, 1]) ellipse(ctx, ex0 + e * R * 0.62, ey0 + R * 0.26, R * 0.1, R * 0.06, 'rgba(255,120,150,0.55)');
  ellipse(ctx, -lx * R * 0.5, -R * 0.44, R * 0.24, R * 0.06, 'rgba(255,255,255,0.22)', -lx * 0.12);
  ctx.restore();
  if (PROBE.on) PROBE.items.push({ kind: 'face', fig: figNow, label: 'the robot', box: worldBox(ctx, hx - R, hy - R * 0.85, hx + R, hy + R * 0.85), alpha: ctx.globalAlpha, body: worldBox(ctx, -S * 0.2, -S * 0.95, S * 0.2, 0) });
  if (typeof o.hold === 'function' && pose === 'hold') (o.hold as (c: C, x: number, y: number, w: number, t: number) => void)(ctx, 0, -S * 0.3 + bob, num(o.holdSize, S * 0.26), t);
  arm(1);
  ctx.restore();
  return { head: [x + hx, y + hy, R], hands };
}

function tinted(ctx: C, x0: number, x1: number, y0: number, y1: number, color: string, lx: number, strength = 1): CanvasGradient {
  const g = ctx.createLinearGradient(lx > 0 ? x0 : x1, y0, lx > 0 ? x1 : x0, y1);
  g.addColorStop(0, shade(color, 0.14 * strength));
  g.addColorStop(0.5, color);
  g.addColorStop(1, shade(color, -0.2 * strength));
  return g;
}
function slab(ctx: C, x: number, y: number, w: number, h: number, color: string, r: number | number[], lx: number, edge = true) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fillStyle = tinted(ctx, x, x + w, y, y + h, color, lx);
  ctx.fill();
  if (edge) {
    ctx.strokeStyle = shade(color, -0.45);
    ctx.lineWidth = Math.max(1, Math.min(w, h) * 0.018);
    ctx.lineCap = 'butt';
    ctx.stroke();
  }
}

function door(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  doorPaint(ctx, x, y, w, h, o);
}
function doorPaint(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#a5563a';
  const lx = leftLit(o);
  const open = clamp(num(o.open === true ? 1 : o.open, 0), 0, 1);
  const f = w * 0.09;
  const top = y - h;
  slab(ctx, x - w / 2 - f, top - f, w + f * 2, h + f, isColor(o.frame) ? String(o.frame) : shade(c, -0.38), [w * 0.06, w * 0.06, 0, 0], lx);
  ctx.fillStyle = o.lit === false ? '#2a1c30' : '#ffcf83';
  ctx.fillRect(x - w / 2, top, w, h);
  if (open > 0 && o.lit !== false) halo(ctx, x, y - h * 0.5, h * 0.8, '#ffc36b', 0.4 * open);
  const dw = w * (1 - open * 0.72);
  ctx.save();
  ctx.beginPath();
  ctx.rect(x - w / 2, top, dw, h);
  ctx.clip();
  ctx.translate(x - w / 2, top);
  ctx.scale(dw / w, 1);
  wallArt(ctx, 0, 0, w, h, { kind: 'planks', color: c, unit: w * 0.09, light: o.light });
  for (const [py, ph] of [[0.08, 0.34], [0.54, 0.36]]) {
    if (o.window && py < 0.2) paneArt(ctx, w * 0.2, h * py, w * 0.6, h * ph, { lit: o.lit !== false, sill: false, frame: shade(c, -0.25) });
    else {
      ctx.strokeStyle = shade(c, -0.36);
      ctx.lineWidth = w * 0.022;
      ctx.beginPath();
      ctx.roundRect(w * 0.16, h * py, w * 0.68, h * ph, w * 0.03);
      ctx.stroke();
      ctx.strokeStyle = alpha(shade(c, 0.3), 0.5);
      ctx.lineWidth = w * 0.01;
      ctx.beginPath();
      ctx.roundRect(w * 0.18, h * py + w * 0.02, w * 0.64, h * ph - w * 0.04, w * 0.02);
      ctx.stroke();
    }
  }
  circle(ctx, w * 0.88, h * 0.52, w * 0.04, '#e8b04a', '#7a4a1e', w * 0.008);
  circle(ctx, w * 0.87, h * 0.513, w * 0.013, '#fff3cf');
  ctx.restore();
}

function sofa(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#c8553d';
  const lx = leftLit(o);
  const h = w * 0.42;
  ellipse(ctx, x + lx * w * 0.03, y, w * 0.55, w * 0.045, 'rgba(20,8,34,0.3)');
  for (const e of [-0.42, 0.42]) slab(ctx, x + e * w - w * 0.018, y - h * 0.13, w * 0.036, h * 0.13, '#5a3a2a', w * 0.008, lx);
  slab(ctx, x - w * 0.43, y - h, w * 0.86, h * 0.72, shade(c, -0.08), w * 0.06, lx);
  const n = 2;
  for (let i = 0; i < n; i++) slab(ctx, x - w * 0.39 + (i * w * 0.78) / n, y - h * 0.94, (w * 0.78) / n - w * 0.012, h * 0.5, c, w * 0.045, lx);
  for (let i = 0; i < n; i++) slab(ctx, x - w * 0.39 + (i * w * 0.78) / n, y - h * 0.5, (w * 0.78) / n - w * 0.008, h * 0.22, shade(c, 0.09), w * 0.03, lx);
  slab(ctx, x - w * 0.4, y - h * 0.3, w * 0.8, h * 0.19, shade(c, -0.12), w * 0.015, lx);
  for (const e of [-1, 1]) slab(ctx, x + e * w * 0.45 - w * 0.06, y - h * 0.68, w * 0.12, h * 0.57, shade(c, e * lx > 0 ? -0.1 : 0.05), w * 0.05, lx);
  if (o.cushions !== false) {
    const cs = Array.isArray(o.cushions) ? (o.cushions as string[]) : ['#ffd23c', '#2f9c95'];
    cs.slice(0, 3).forEach((q, i) => {
      ctx.save();
      ctx.translate(x + (i ? 0.29 : -0.29) * w, y - h * 0.62);
      ctx.rotate(i ? -0.16 : 0.18);
      slab(ctx, -w * 0.075, -w * 0.075, w * 0.15, w * 0.15, q, w * 0.035, lx);
      ctx.restore();
    });
  }
}

function bed(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#5b7fb8';
  const wood = isColor(o.wood) ? String(o.wood) : '#8a5638';
  const lx = leftLit(o);
  const h = w * 0.34;
  ellipse(ctx, x, y, w * 0.56, w * 0.04, 'rgba(20,8,34,0.3)');
  slab(ctx, x - w * 0.52, y - h * 1.35, w * 0.07, h * 1.35, wood, [w * 0.03, w * 0.03, 0, 0], lx);
  slab(ctx, x + w * 0.46, y - h * 0.72, w * 0.055, h * 0.72, wood, [w * 0.025, w * 0.025, 0, 0], lx);
  slab(ctx, x - w * 0.47, y - h * 0.36, w * 0.95, h * 0.2, shade(wood, -0.08), w * 0.01, lx);
  slab(ctx, x - w * 0.45, y - h * 0.66, w * 0.92, h * 0.34, '#fbf4e6', w * 0.03, lx);
  slab(ctx, x - w * 0.43, y - h * 0.94, w * 0.24, h * 0.34, '#ffffff', w * 0.045, lx);
  const br = Math.sin(num(o.t, 0) * 1.6) * h * 0.012;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.18, y - h * 0.68);
  ctx.bezierCurveTo(x - w * 0.12, y - h * (0.98 + (o.sleeper ? 0.3 : 0)) - br, x + w * 0.24, y - h * (0.94 + (o.sleeper ? 0.22 : 0)) - br, x + w * 0.47, y - h * 0.74);
  ctx.lineTo(x + w * 0.485, y - h * 0.24);
  for (let i = 6; i >= 0; i--) ctx.quadraticCurveTo(x - w * 0.16 + (w * 0.64 * (i + 0.5)) / 7, y - h * 0.16, x - w * 0.16 + (w * 0.64 * i) / 7, y - h * 0.24);
  ctx.closePath();
  ctx.fillStyle = tinted(ctx, x - w * 0.2, x + w * 0.5, y - h, y, c, lx);
  ctx.fill();
  ctx.strokeStyle = shade(c, -0.45);
  ctx.lineWidth = Math.max(1, w * 0.004);
  ctx.stroke();
  ctx.strokeStyle = alpha(shade(c, 0.4), 0.6);
  ctx.lineWidth = w * 0.014;
  ctx.beginPath();
  ctx.moveTo(x - w * 0.16, y - h * 0.62);
  ctx.quadraticCurveTo(x - w * 0.13, y - h * 0.44, x - w * 0.14, y - h * 0.27);
  ctx.stroke();
}

function chair(ctx: C, x: number, y: number, h: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#a86a42';
  const lx = leftLit(o);
  const e = num(o.facing, 1) < 0 ? -1 : 1;
  const w = h * 0.46;
  ellipse(ctx, x, y, w * 0.62, h * 0.03, 'rgba(20,8,34,0.28)');
  for (const k of [-0.42, 0.42]) slab(ctx, x + k * w - w * 0.045, y - h * 0.46, w * 0.09, h * 0.46, shade(c, -0.12), w * 0.03, lx);
  slab(ctx, x - e * w * 0.44 - w * 0.05, y - h, w * 0.1, h * 0.56, c, w * 0.04, lx);
  slab(ctx, x - w / 2, y - h * 0.5, w, h * 0.075, shade(c, 0.08), w * 0.05, lx);
  slab(ctx, x - w * 0.45, y - h * 0.545, w * 0.9, h * 0.055, isColor(o.cushion) ? String(o.cushion) : '#e8b04a', w * 0.06, lx);
}

function plant(ctx: C, x: number, y: number, size: number, o: Opts = {}) {
  const t = num(typeof o === 'number' ? o : o.t, 0);
  const lx = leftLit(o);
  const kind = String(o.kind ?? 'monstera');
  const green = isColor(o.color) ? String(o.color) : '#3f8f5c';
  const pot = isColor(o.pot) ? String(o.pot) : '#d9764a';
  const pw = size * 0.3;
  const ph = size * 0.27;
  ellipse(ctx, x + lx * size * 0.03, y, pw * 0.72, size * 0.03, 'rgba(20,8,34,0.3)');
  const root: P = [x, y - ph * 0.92];
  if (kind === 'cactus') {
    const body = (bx: number, by: number, w: number, h: number) => {
      slab(ctx, bx - w / 2, by - h, w, h, green, w / 2, lx);
      for (const k of [-0.2, 0.2]) line(ctx, bx + k * w, by - h * 0.9, bx + k * w, by - h * 0.05, alpha(shade(green, -0.3), 0.6), w * 0.04);
    };
    body(x + size * 0.13, y - ph - size * 0.18, size * 0.1, size * 0.22);
    body(x, y - ph * 0.85, size * 0.19, size * 0.62);
    circle(ctx, x, y - ph * 0.85 - size * 0.63, size * 0.035, '#ff7a9a');
  } else if (kind === 'snake') {
    for (let i = 0; i < 7; i++) {
      const a = (i / 6 - 0.5) * 0.75;
      const l = size * (0.52 + rand(i * 3.3) * 0.2);
      const ex = root[0] + Math.sin(a) * l + Math.sin(t * 1.2 + i) * size * 0.004;
      const ey = root[1] - Math.cos(a) * l;
      const bx = root[0] + a * size * 0.16;
      ctx.beginPath();
      ctx.moveTo(bx - size * 0.03, root[1]);
      ctx.quadraticCurveTo(lerp(bx, ex, 0.5) - size * 0.05, lerp(root[1], ey, 0.5), ex, ey);
      ctx.quadraticCurveTo(lerp(bx, ex, 0.5) + size * 0.05, lerp(root[1], ey, 0.5), bx + size * 0.03, root[1]);
      ctx.closePath();
      ctx.fillStyle = shade(green, (i % 3) * 0.1 - 0.1);
      ctx.fill();
      ctx.strokeStyle = alpha('#f2e38a', 0.7);
      ctx.lineWidth = size * 0.007;
      ctx.stroke();
    }
  } else {
    for (let i = 0; i < 9; i++) {
      const a = -Math.PI / 2 + ((i * 0.618) % 1 - 0.5) * 2.5 + Math.sin(t * 0.9 + i * 1.7) * 0.03;
      const l = size * (0.34 + rand(i * 5.1) * 0.24);
      const ex = root[0] + Math.cos(a) * l;
      const ey = root[1] + Math.sin(a) * l - size * 0.08;
      ctx.beginPath();
      ctx.moveTo(root[0], root[1]);
      ctx.quadraticCurveTo(lerp(root[0], ex, 0.35), ey + size * 0.08, ex, ey);
      ctx.strokeStyle = shade(green, -0.25);
      ctx.lineWidth = size * 0.012;
      ctx.lineCap = 'round';
      ctx.stroke();
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(a + (Math.cos(a) > 0 ? 0.5 : -0.5));
      const r = size * (0.12 + rand(i * 2.7) * 0.05);
      const c = shade(green, (i % 3) * 0.1 - 0.12);
      ctx.beginPath();
      ctx.moveTo(-r * 0.6, 0);
      ctx.bezierCurveTo(-r * 0.3, -r * 1.0, r * 0.9, -r * 0.8, r * 1.4, 0);
      ctx.bezierCurveTo(r * 0.9, r * 0.8, -r * 0.3, r * 1.0, -r * 0.6, 0);
      ctx.fillStyle = tinted(ctx, -r, r * 1.4, -r, r, c, 1);
      ctx.fill();
      ctx.strokeStyle = shade(c, 0.26);
      ctx.lineWidth = r * 0.06;
      ctx.beginPath();
      ctx.moveTo(-r * 0.5, 0);
      ctx.lineTo(r * 1.2, 0);
      for (const k of [0.1, 0.55]) for (const e of [-1, 1]) {
        ctx.moveTo(r * k, 0);
        ctx.lineTo(r * (k + 0.34), e * r * 0.44);
      }
      ctx.stroke();
      ctx.restore();
    }
  }
  ctx.beginPath();
  ctx.moveTo(x - pw / 2, y - ph);
  ctx.lineTo(x + pw / 2, y - ph);
  ctx.lineTo(x + pw * 0.36, y);
  ctx.quadraticCurveTo(x, y + size * 0.012, x - pw * 0.36, y);
  ctx.closePath();
  ctx.fillStyle = tinted(ctx, x - pw / 2, x + pw / 2, y - ph, y, pot, lx);
  ctx.fill();
  slab(ctx, x - pw * 0.55, y - ph * 1.1, pw * 1.1, ph * 0.24, shade(pot, 0.08), ph * 0.06, lx, false);
}

function painting(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const lx = leftLit(o);
  const f = Math.min(w, h) * 0.08;
  rect(ctx, x - w / 2 + lx * f * 0.4, y - h / 2 + f * 0.6, w, h, 'rgba(20,8,34,0.26)', f * 0.3);
  slab(ctx, x - w / 2, y - h / 2, w, h, isColor(o.frame) ? String(o.frame) : '#7a4a34', f * 0.3, lx);
  const ix = x - w / 2 + f;
  const iy = y - h / 2 + f;
  const iw = w - f * 2;
  const ih = h - f * 2;
  ctx.save();
  ctx.beginPath();
  ctx.rect(ix, iy, iw, ih);
  ctx.clip();
  if (typeof o.art === 'function') (o.art as (c: C, x: number, y: number, w: number, h: number) => void)(ctx, ix, iy, iw, ih);
  else if (o.art === 'abstract') {
    rect(ctx, ix, iy, iw, ih, '#f4ead6');
    circle(ctx, ix + iw * 0.36, iy + ih * 0.4, Math.min(iw, ih) * 0.28, '#e8694a');
    circle(ctx, ix + iw * 0.66, iy + ih * 0.62, Math.min(iw, ih) * 0.24, '#2f7f7a');
    rect(ctx, ix + iw * 0.12, iy + ih * 0.7, iw * 0.5, ih * 0.08, '#ffc83d');
  } else {
    ctx.translate(ix, iy);
    backdropArt2(ctx, iw, ih, String(o.art ?? 'sunset'));
  }
  ctx.restore();
}
function backdropArt2(ctx: C, w: number, h: number, time: string) {
  const outside = skyNow;
  const known = Object.keys(SKIES).includes(time) ? time : 'sunset';
  backdrop(ctx, w, h, 0, { time: known, horizon: 0.9, clouds: 1 });
  ridgeArt(ctx, w, h, 0.8, { kind: 'mountains', color: '#6f6aa8', height: 0.35, count: 2 });
  ridgeArt(ctx, w, h, 0.95, { kind: 'hills', color: '#4b7a6a', height: 0.2, mist: 0.1 });
  skyNow = outside;
}

function rug(ctx: C, x: number, y: number, w: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#c8553d';
  const s = isColor(o.second) ? String(o.second) : '#f4ead6';
  const h = w * num(o.flat, 0.2);
  ellipse(ctx, x, y + h * 0.06, w / 2, h / 2, 'rgba(20,8,34,0.2)');
  for (const [k, q] of [[1, c], [0.86, s], [0.78, c], [0.5, s], [0.42, shade(c, 0.12)]] as [number, string][]) ellipse(ctx, x, y, (w / 2) * k, (h / 2) * k, q);
}

function cabinet(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#7fa8a0';
  const lx = leftLit(o);
  const n = Math.max(1, Math.round(num(o.doors, w / (h * 0.75))));
  ellipse(ctx, x + w / 2 + lx * w * 0.02, y, w * 0.53, h * 0.05, 'rgba(20,8,34,0.26)');
  slab(ctx, x, y - h, w, h, c, h * 0.02, lx);
  ctx.fillStyle = shade(c, -0.42);
  ctx.fillRect(x + w * 0.01, y - h * 0.07, w * 0.98, h * 0.07);
  for (let i = 0; i < n; i++) {
    const dx = x + (i * w) / n;
    slab(ctx, dx + (w / n) * 0.06, y - h * 0.86, (w / n) * 0.88, h * 0.74, shade(c, 0.07), h * 0.03, lx);
    const e = i % 2 ? 0.16 : 0.84;
    rect(ctx, dx + (w / n) * e - h * 0.012, y - h * 0.62, h * 0.024, h * 0.16, '#e8b04a', h * 0.012);
  }
  if (o.top !== false) slab(ctx, x - w * 0.012, y - h * 1.06, w * 1.024, h * 0.1, isColor(o.top) ? String(o.top) : '#efe3cf', h * 0.02, lx);
}

const PRODUCTS = ['sneaker', 'can', 'bottle', 'burger', 'fries', 'pizza', 'icecream', 'cake', 'donut', 'perfume', 'headphones', 'watch', 'tshirt', 'bag', 'box', 'sunglasses', 'gamepad', 'book', 'cookie', 'sushi'];
const PRODUCT_ALIAS: Record<string, string> = { shoe: 'sneaker', shoes: 'sneaker', sneakers: 'sneaker', runningshoe: 'sneaker', trainers: 'sneaker', soda: 'can', energydrink: 'can', drink: 'bottle', juice: 'bottle', beer: 'bottle', water: 'bottle', hamburger: 'burger', cheeseburger: 'burger', chips: 'fries', icecreamcone: 'icecream', gelato: 'icecream', birthdaycake: 'cake', cupcake: 'cake', doughnut: 'donut', fragrance: 'perfume', cosmetics: 'perfume', headset: 'headphones', earphones: 'headphones', smartwatch: 'watch', shirt: 'tshirt', tee: 'tshirt', handbag: 'bag', shoppingbag: 'bag', package: 'box', parcel: 'box', packaging: 'box', glasses: 'sunglasses', controller: 'gamepad', magazine: 'book', cookies: 'cookie', biscuit: 'cookie' };

function product(ctx: C, kindIn: string, x: number, y: number, w: number, t = 0, o: Opts = {}): { top: number; center: P } {
  const k0 = String(kindIn ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  const kind = PRODUCTS.includes(k0) ? k0 : PRODUCT_ALIAS[k0] ?? '';
  const lx = leftLit(o);
  const base: Record<string, string> = { sneaker: '#ff7a2b', can: '#e8364a', bottle: '#ffb52e', burger: '#d98a3c', fries: '#e8364a', pizza: '#f2b84b', icecream: '#ff9fb4', cake: '#ffd9e2', donut: '#ff7fa6', perfume: '#f2c6a0', headphones: '#2b2a34', watch: '#2b2a34', tshirt: '#2f9c95', bag: '#c8553d', box: '#5b6cf0', sunglasses: '#1f1d26', gamepad: '#f1f2f7', book: '#2f7f7a', cookie: '#d99a52', sushi: '#ffffff' };
  const c = isColor(o.color) ? String(o.color) : base[kind] ?? '#ff7a2b';
  const second = isColor(o.second) ? String(o.second) : '#fffaf0';
  const label = typeof o.label === 'string' ? o.label : '';
  const ink = isColor(o.textColor) ? String(o.textColor) : '';
  const lineW = Math.max(1, w * 0.007);
  let h = w * 0.6;
  ctx.save();
  ctx.translate(x, y);
  if (o.angle) ctx.rotate(num(o.angle, 0));
  const S = w;
  const p = (pts: (number | string)[][]) => {
    ctx.beginPath();
    for (const q of pts) {
      const n = q.slice(1).map((v) => (v as number) * S);
      if (q[0] === 'M') ctx.moveTo(n[0], n[1]);
      else if (q[0] === 'L') ctx.lineTo(n[0], n[1]);
      else if (q[0] === 'Q') ctx.quadraticCurveTo(n[0], n[1], n[2], n[3]);
      else ctx.bezierCurveTo(n[0], n[1], n[2], n[3], n[4], n[5]);
    }
    ctx.closePath();
  };
  const fillIt = (color: string, x0 = -0.5, x1 = 0.5, y0 = -0.5, y1 = 0, edge = true, k = 1) => {
    ctx.fillStyle = tinted(ctx, x0 * S, x1 * S, y0 * S, y1 * S, color, lx, k);
    ctx.fill();
    if (edge) {
      ctx.strokeStyle = shade(color, -0.45);
      ctx.lineWidth = lineW;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'butt';
      ctx.stroke();
    }
  };
  const write = (s: string, tx: number, ty: number, size: number, max: number, color: string, font = 'display') => {
    if (!s) return;
    let z = size * S;
    ctx.font = `800 ${z}px ${fontOf(font)}`;
    const tw = ctx.measureText(s).width;
    if (tw > max * S) z *= (max * S) / tw;
    text(ctx, s, tx * S, ty * S, { size: z, font, weight: 800, color, align: 'center' });
  };
  const onIt = (color: string) => {
    if (ink) return ink;
    const q = parseColor(color);
    return q && (0.3 * q[0] + 0.6 * q[1] + 0.1 * q[2]) / 255 > 0.6 ? '#3a2230' : '#ffffff';
  };
  const floorShadow = (r: number, d = 0.06) => ellipse(ctx, lx * S * 0.03, 0, r * S, d * S, 'rgba(24,8,34,0.32)');
  if (o.shadow !== false && !o.angle) floorShadow(['sneaker', 'gamepad', 'sunglasses', 'cake', 'burger', 'donut', 'cookie', 'sushi', 'pizza'].includes(kind) ? 0.54 : 0.5, 0.055);
  if (kind === 'sneaker') {
    h = w * 0.54;
    const upper = [['M', -0.47, -0.13], ['C', -0.5, -0.26, -0.485, -0.36, -0.46, -0.46], ['C', -0.445, -0.52, -0.385, -0.52, -0.37, -0.47], ['C', -0.33, -0.385, -0.22, -0.37, -0.15, -0.42], ['L', -0.085, -0.51], ['C', -0.06, -0.545, 0.0, -0.53, 0.005, -0.48], ['C', 0.08, -0.36, 0.18, -0.305, 0.3, -0.275], ['C', 0.43, -0.245, 0.5, -0.2, 0.5, -0.12], ['L', 0.48, -0.08], ['L', -0.46, -0.08]];
    p([['M', -0.4, -0.45], ['Q', -0.27, -0.52, -0.1, -0.48], ['L', -0.14, -0.36], ['Q', -0.28, -0.32, -0.4, -0.4]]);
    ctx.fillStyle = shade(c, -0.55);
    ctx.fill();
    p([['M', -0.14, -0.42], ['C', -0.13, -0.5, -0.1, -0.58, -0.04, -0.57], ['C', 0.02, -0.56, 0.02, -0.5, 0.02, -0.44], ['L', -0.02, -0.36]]);
    fillIt(shade(c, -0.2), -0.15, 0.05, -0.58, -0.36);
    p(upper);
    fillIt(c, -0.5, 0.5, -0.52, -0.08);
    ctx.save();
    p(upper);
    ctx.clip();
    p([['M', 0.22, -0.06], ['C', 0.2, -0.2, 0.28, -0.26, 0.36, -0.28], ['L', 0.56, -0.3], ['L', 0.56, 0]]);
    ctx.fillStyle = alpha(shade(c, -0.3), 0.75);
    ctx.fill();
    p([['M', -0.52, -0.04], ['L', -0.52, -0.36], ['C', -0.42, -0.34, -0.33, -0.26, -0.3, -0.06]]);
    ctx.fillStyle = alpha(shade(c, -0.3), 0.75);
    ctx.fill();
    p([['M', -0.36, -0.14], ['C', -0.18, -0.16, 0.0, -0.22, 0.13, -0.33], ['L', 0.19, -0.3], ['C', 0.08, -0.16, -0.12, -0.07, -0.34, -0.06]]);
    ctx.fillStyle = second;
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = S * 0.016;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-S * 0.45, -S * 0.44);
    ctx.quadraticCurveTo(-S * 0.465, -S * 0.34, -S * 0.455, -S * 0.22);
    ctx.moveTo(S * 0.12, -S * 0.32);
    ctx.quadraticCurveTo(S * 0.26, -S * 0.265, S * 0.42, -S * 0.235);
    ctx.stroke();
    for (let i = 0; i < 22; i++) circle(ctx, S * (-0.12 + (i % 6) * 0.03 + Math.floor(i / 6) * 0.012), -S * (0.33 - Math.floor(i / 6) * 0.03), S * 0.0045, alpha(shade(c, -0.4), 0.5));
    ctx.restore();
    for (let i = 0; i < 5; i++) {
      const q = i / 4;
      const ax = lerp(-0.055, 0.2, q);
      const ay = lerp(-0.435, -0.29, q);
      ctx.strokeStyle = shade(second, -0.3);
      ctx.lineWidth = S * 0.026;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(ax * S, ay * S);
      ctx.lineTo((ax + 0.06) * S, (ay - 0.045) * S);
      ctx.stroke();
      ctx.strokeStyle = second;
      ctx.lineWidth = S * 0.02;
      ctx.stroke();
    }
    ctx.strokeStyle = second;
    ctx.lineWidth = S * 0.013;
    for (const e of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(-S * 0.02, -S * 0.49);
      ctx.bezierCurveTo(S * (-0.02 + e * 0.07), -S * 0.57, S * (-0.02 + e * 0.1), -S * 0.45, S * (-0.02 + e * 0.03), -S * 0.43);
      ctx.stroke();
    }
    const sole = [['M', -0.5, -0.15], ['C', -0.25, -0.125, 0.15, -0.1, 0.32, -0.125], ['C', 0.42, -0.14, 0.48, -0.16, 0.515, -0.17], ['C', 0.55, -0.12, 0.52, -0.035, 0.44, -0.015], ['C', 0.2, 0.005, -0.2, 0.005, -0.43, 0], ['C', -0.53, -0.005, -0.54, -0.08, -0.5, -0.15]];
    p(sole);
    fillIt(second, -0.52, 0.52, -0.16, 0);
    ctx.save();
    p(sole);
    ctx.clip();
    rect(ctx, -S * 0.56, -S * 0.028, S * 1.12, S * 0.05, shade(c, -0.25));
    for (let i = 0; i < 9; i++) ellipse(ctx, S * (-0.42 + i * 0.05), -S * 0.075, S * 0.013, S * 0.022, alpha(shade(second, -0.3), 0.55), 0.3);
    ctx.restore();
    if (label) write(label, 0.06, -0.064, 0.05, 0.3, shade(c, -0.35));
  } else if (kind === 'can') {
    h = w * 1.72;
    const r = 0.5;
    p([['M', -0.42, -1.66], ['L', 0.42, -1.66], ['C', 0.5, -1.6, 0.5, -1.56, 0.5, -1.5], ['L', 0.5, -0.14], ['C', 0.5, -0.06, 0.46, -0.03, 0.4, -0.01], ['Q', 0, 0.05, -0.4, -0.01], ['C', -0.46, -0.03, -0.5, -0.06, -0.5, -0.14], ['L', -0.5, -1.5], ['C', -0.5, -1.56, -0.5, -1.6, -0.42, -1.66]]);
    fillIt(c, -r, r, -1, -1, true, 1.7);
    ctx.save();
    ctx.clip();
    p([['M', -0.6, -0.72], ['C', -0.2, -0.95, 0.15, -0.4, 0.6, -0.78], ['L', 0.6, -0.5], ['C', 0.15, -0.14, -0.2, -0.68, -0.6, -0.44]]);
    ctx.fillStyle = alpha(second, 0.92);
    ctx.fill();
    rect(ctx, -lx * S * 0.36 - S * 0.04, -S * 1.6, S * 0.08, S * 1.6, 'rgba(255,255,255,0.38)', S * 0.04);
    rect(ctx, -lx * S * 0.24 - S * 0.015, -S * 1.6, S * 0.03, S * 1.6, 'rgba(255,255,255,0.25)', S * 0.015);
    if (o.cold !== false) for (let i = 0; i < 26; i++) {
      const dx = (rand(i * 9 + 2) - 0.5) * 0.92;
      const dy = -0.1 - rand(i * 4 + 1) * 1.42;
      const rr = 0.008 + rand(i) * 0.013;
      circle(ctx, dx * S, dy * S, rr * S, 'rgba(255,255,255,0.6)');
      circle(ctx, (dx + rr * 0.3) * S, (dy + rr * 0.4) * S, rr * 0.6 * S, alpha(shade(c, -0.3), 0.4));
    }
    ctx.restore();
    ellipse(ctx, 0, -S * 1.66, S * 0.42, S * 0.075, '#b9bec9', 0, '#7c8293', lineW);
    ellipse(ctx, 0, -S * 1.655, S * 0.36, S * 0.055, '#dfe3ea');
    ellipse(ctx, S * 0.04, -S * 1.655, S * 0.12, S * 0.022, '#8f95a5');
    rect(ctx, -S * 0.49, -S * 0.075, S * 0.98, S * 0.03, '#c9ced8', S * 0.015);
    write(label || '', 0, -1.13, 0.25, 0.82, onIt(c));
  } else if (kind === 'bottle') {
    h = w * 3.1;
    const body = [['M', -0.18, -2.9], ['L', -0.18, -2.45], ['C', -0.2, -2.1, -0.5, -2.1, -0.5, -1.7], ['L', -0.5, -0.12], ['Q', -0.5, 0, -0.38, 0], ['L', 0.38, 0], ['Q', 0.5, 0, 0.5, -0.12], ['L', 0.5, -1.7], ['C', 0.5, -2.1, 0.2, -2.1, 0.18, -2.45], ['L', 0.18, -2.9]];
    p(body);
    ctx.fillStyle = 'rgba(255,255,255,0.36)';
    ctx.fill();
    ctx.save();
    ctx.clip();
    const level = -2.55 * clamp(num(o.fill, 1), 0, 1);
    ctx.fillStyle = tinted(ctx, -S * 0.5, S * 0.5, -S, -S, c, lx, 1.6);
    ctx.beginPath();
    ctx.moveTo(-S, 0);
    for (let i = 0; i <= 16; i++) ctx.lineTo(S * (-1 + i / 8), S * (level + Math.sin(t * 5 + i * 0.9) * 0.012));
    ctx.lineTo(S, 0);
    ctx.fill();
    for (let i = 0; i < 16; i++) {
      const q = (rand(i * 3) + t * (0.12 + rand(i) * 0.2)) % 1;
      circle(ctx, (rand(i * 7) - 0.5) * 0.85 * S, lerp(0, level, q) * S, S * (0.012 + rand(i * 5) * 0.018), 'rgba(255,255,255,0.6)');
    }
    rect(ctx, -lx * S * 0.36 - S * 0.045, -S * 1.75, S * 0.09, S * 1.65, 'rgba(255,255,255,0.45)', S * 0.045);
    ctx.fillStyle = 'rgba(60,20,10,0.16)';
    ctx.fillRect(lx > 0 ? S * 0.32 : -S * 0.52, -S * 3, S * 0.2, S * 3);
    ctx.restore();
    p(body);
    ctx.strokeStyle = alpha(shade(c, -0.4), 0.7);
    ctx.lineWidth = lineW;
    ctx.stroke();
    rect(ctx, -S * 0.5, -S * 1.42, S, S * 0.86, second);
    rect(ctx, lx > 0 ? S * 0.26 : -S * 0.5, -S * 1.42, S * 0.24, S * 0.86, 'rgba(90,40,20,0.13)');
    write(label, 0, -0.99, 0.3, 0.86, ink || shade(c, -0.45), 'serif');
    slab(ctx, -S * 0.22, -S * 3.1, S * 0.44, S * 0.24, isColor(o.cap) ? String(o.cap) : shade(c, -0.4), S * 0.04, lx);
  } else if (kind === 'burger') {
    h = w * 0.86;
    p([['M', -0.45, -0.17], ['L', 0.45, -0.17], ['C', 0.47, -0.02, 0.36, 0, 0.28, 0], ['L', -0.28, 0], ['C', -0.36, 0, -0.47, -0.02, -0.45, -0.17]]);
    fillIt(c, -0.5, 0.5, -0.2, 0);
    slab(ctx, -S * 0.475, -S * 0.31, S * 0.95, S * 0.155, '#6b3a26', S * 0.07, lx);
    for (let i = 0; i < 12; i++) circle(ctx, S * (-0.42 + rand(i * 3) * 0.84), -S * (0.19 + rand(i * 5) * 0.09), S * 0.011, 'rgba(40,16,10,0.45)');
    p([['M', -0.48, -0.36], ['L', 0.48, -0.36], ['L', 0.4, -0.31], ['L', 0.3, -0.315], ['L', 0.2, -0.2], ['L', 0.09, -0.315], ['L', -0.16, -0.31], ['L', -0.27, -0.22], ['L', -0.36, -0.315]]);
    fillIt('#ffc233', -0.5, 0.5, -0.36, -0.2);
    for (const e of [-0.27, 0.02, 0.3]) slab(ctx, S * (e - 0.15), -S * 0.415, S * 0.3, S * 0.065, '#e8443a', S * 0.03, lx);
    ctx.beginPath();
    ctx.moveTo(-S * 0.5, -S * 0.42);
    for (let i = 0; i <= 10; i++) ctx.quadraticCurveTo(S * (-0.5 + (i - 0.5) * 0.1), -S * (i % 2 ? 0.35 : 0.44), S * (-0.5 + i * 0.1), -S * 0.41);
    ctx.lineTo(S * 0.46, -S * 0.5);
    ctx.lineTo(-S * 0.46, -S * 0.5);
    ctx.closePath();
    fillIt('#6fbf4a', -0.5, 0.5, -0.5, -0.36);
    p([['M', -0.47, -0.47], ['C', -0.5, -0.74, -0.27, -0.87, 0, -0.87], ['C', 0.27, -0.87, 0.5, -0.74, 0.47, -0.47], ['C', 0.3, -0.43, -0.3, -0.43, -0.47, -0.47]]);
    fillIt(shade(c, 0.05), -0.5, 0.5, -0.87, -0.45, true, 1.3);
    ellipse(ctx, -lx * S * 0.2, -S * 0.74, S * 0.15, S * 0.045, 'rgba(255,245,220,0.5)', -lx * 0.35);
    for (let i = 0; i < 17; i++) {
      const a = Math.PI * (1.12 + rand(i * 3.1) * 0.76);
      const d = 0.12 + rand(i * 5.3) * 0.27;
      ellipse(ctx, Math.cos(a) * d * S * 1.25, S * (-0.52 + Math.sin(a) * d * 0.95), S * 0.019, S * 0.011, '#fff1cf', a);
    }
    if (o.steam !== false) steam(ctx, 0, -h * 1.02, S * 0.4, t, { alpha: 0.35 });
  } else if (kind === 'fries') {
    h = w * 1.35;
    for (let i = 0; i < 15; i++) {
      const fx = -0.36 + (i % 8) * 0.103 + (i > 7 ? 0.05 : 0);
      const fh = 0.75 + rand(i * 3.7) * 0.5 - Math.abs(fx) * 0.5;
      ctx.save();
      ctx.translate(fx * S, -S * 0.45);
      ctx.rotate(fx * 0.35 + (rand(i) - 0.5) * 0.12);
      slab(ctx, -S * 0.045, -fh * S, S * 0.09, fh * S, i % 3 ? '#ffd257' : '#f7bf3c', S * 0.012, lx);
      ctx.restore();
    }
    p([['M', -0.46, -0.78], ['Q', 0, -0.5, 0.46, -0.78], ['L', 0.36, 0], ['L', -0.36, 0]]);
    fillIt(c, -0.46, 0.46, -0.78, 0, true, 1.3);
    write(label, 0, -0.3, 0.2, 0.62, onIt(c));
  } else if (kind === 'pizza') {
    h = w * 0.5;
    ellipse(ctx, 0, -S * 0.17, S * 0.5, S * 0.19, '#a8652f');
    ellipse(ctx, 0, -S * 0.21, S * 0.5, S * 0.19, '#e0a052', 0, '#7a4420', lineW);
    ellipse(ctx, 0, -S * 0.225, S * 0.43, S * 0.155, '#d8452f');
    ellipse(ctx, 0, -S * 0.23, S * 0.41, S * 0.145, c);
    for (let i = 0; i < 12; i++) {
      const a = i * 2.4;
      const d = 0.09 + (i % 4) * 0.085;
      ellipse(ctx, Math.cos(a) * d * S, S * (-0.23 + Math.sin(a) * d * 0.35), S * 0.052, S * 0.022, '#d23a2c', 0, '#8f2119', lineW * 0.6);
      ellipse(ctx, Math.cos(a + 0.8) * (d + 0.03) * S, S * (-0.232 + Math.sin(a + 0.8) * (d + 0.03) * 0.35), S * 0.026, S * 0.012, '#4f9a45', a);
    }
    for (let i = 0; i < 9; i++) ellipse(ctx, (rand(i * 3) - 0.5) * 0.7 * S, S * (-0.23 + (rand(i * 7) - 0.5) * 0.2), S * 0.04, S * 0.014, 'rgba(255,248,214,0.6)', rand(i) * 3);
    if (o.steam !== false) steam(ctx, 0, -S * 0.36, S * 0.35, t, { alpha: 0.38 });
  } else if (kind === 'icecream') {
    h = w * 2.1;
    p([['M', -0.34, -1.05], ['L', 0.34, -1.05], ['L', 0.03, -0.01], ['Q', 0, 0.02, -0.03, -0.01]]);
    fillIt('#e0a55c', -0.36, 0.36, -1.05, 0);
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = 'rgba(140,80,30,0.5)';
    ctx.lineWidth = S * 0.016;
    for (let i = -7; i < 8; i++) {
      ctx.beginPath();
      ctx.moveTo(S * i * 0.11, -S * 1.1);
      ctx.lineTo(S * (i * 0.11 + 0.45), 0);
      ctx.moveTo(S * i * 0.11, -S * 1.1);
      ctx.lineTo(S * (i * 0.11 - 0.45), 0);
      ctx.stroke();
    }
    ctx.restore();
    const flav = Array.isArray(o.colors) ? (o.colors as string[]) : [c, '#fff1cf', '#8a5638'];
    const spots: [number, number, number][] = [[-0.2, -1.22, 0.3], [0.2, -1.22, 0.3], [0, -1.6, 0.32]];
    spots.forEach(([a, b, r2], i) => {
      const f = flav[i % flav.length];
      ctx.beginPath();
      ctx.arc(a * S, b * S, r2 * S, Math.PI, TAU);
      for (let j = 0; j <= 6; j++) ctx.quadraticCurveTo(S * (a + r2 - (j - 0.5) * (r2 / 3)), S * (b + (j % 2 ? 0.2 : 0.13)), S * (a + r2 - j * (r2 / 3)), S * (b + 0.05));
      ctx.closePath();
      fillIt(f, a - r2, a + r2, b - r2, b + 0.15);
      ellipse(ctx, (a - lx * 0.11) * S, (b - 0.16) * S, S * 0.08, S * 0.04, 'rgba(255,255,255,0.5)', -lx * 0.6);
    });
    for (let i = 0; i < 16; i++) {
      const a = Math.PI * (1.08 + rand(i * 3) * 0.84);
      const d = 0.08 + rand(i * 7) * 0.2;
      ctx.save();
      ctx.translate(Math.cos(a) * d * S, S * (-1.62 + Math.sin(a) * d));
      ctx.rotate(rand(i) * 6);
      rect(ctx, -S * 0.022, -S * 0.007, S * 0.044, S * 0.014, CHART[i % CHART.length], S * 0.007);
      ctx.restore();
    }
    circle(ctx, S * 0.02, -S * 1.96, S * 0.075, '#e8364a', '#8f1f2c', lineW);
    circle(ctx, -S * 0.005, -S * 1.985, S * 0.02, 'rgba(255,255,255,0.8)');
  } else if (kind === 'cake') {
    h = w * 0.95;
    ellipse(ctx, 0, -S * 0.02, S * 0.56, S * 0.075, '#f4f1ea', 0, '#b9b2a4', lineW);
    const tier = (r: number, y0: number, y1: number, f: string) => {
      p([['M', -r, y1], ['L', -r, y0], ['Q', 0, y0 + 0.14, r, y0], ['L', r, y1], ['Q', 0, y1 + 0.14, -r, y1]]);
      fillIt(f, -r, r, y0, y1, true, 1.3);
      ellipse(ctx, 0, y0 * S, r * S, S * 0.07 * (r / 0.46), shade(f, 0.12), 0, shade(f, -0.35), lineW);
      ctx.beginPath();
      ctx.moveTo(-r * S, (y0 - 0.005) * S);
      ctx.quadraticCurveTo(0, (y0 + 0.14) * S, r * S, (y0 - 0.005) * S);
      for (let i = 0; i <= 8; i++) {
        const qx = r - ((i + 0.5) * r * 2) / 9;
        const yy = y0 + 0.07 * (1 - (qx / r) ** 2);
        ctx.quadraticCurveTo(S * (qx + r / 9), S * (yy + (i % 2 ? 0.2 : 0.12)), S * (qx - r / 9), S * (yy + 0.045));
      }
      ctx.closePath();
      ctx.fillStyle = second;
      ctx.fill();
    };
    tier(0.46, -0.36, -0.04, c);
    tier(0.31, -0.62, -0.38, shade(c, -0.06));
    for (let i = 0; i < 9; i++) circle(ctx, S * (-0.4 + i * 0.1), S * (-0.075 + 0.055 * (1 - ((i - 4) / 4) ** 2)), S * 0.022, i % 2 ? '#ff7a9a' : '#ffc83d');
    const candles = Math.max(0, Math.round(num(o.candles, 5)));
    for (let i = 0; i < candles; i++) {
      const cx2 = candles === 1 ? 0 : lerp(-0.2, 0.2, i / (candles - 1));
      const cy2 = -0.61 + (i % 2) * 0.03;
      slab(ctx, (cx2 - 0.012) * S, (cy2 - 0.19) * S, S * 0.024, S * 0.19, CHART[i % CHART.length], S * 0.008, lx);
      if (o.lit !== false) {
        halo(ctx, cx2 * S, (cy2 - 0.24) * S, S * 0.13, '#ffc36b', 0.6 + 0.12 * Math.sin(t * 13 + i));
        ellipse(ctx, cx2 * S + Math.sin(t * 9 + i) * S * 0.004, (cy2 - 0.235) * S, S * 0.015, S * 0.036, '#ffb02e');
        ellipse(ctx, cx2 * S, (cy2 - 0.222) * S, S * 0.008, S * 0.019, '#fff3c4');
      }
    }
  } else if (kind === 'donut') {
    h = w * 0.62;
    ellipse(ctx, 0, -S * 0.26, S * 0.5, S * 0.25, '#d99a52', 0, '#8a5524', lineW);
    ctx.beginPath();
    ctx.ellipse(0, -S * 0.32, S * 0.47, S * 0.225, 0, 0, TAU);
    fillIt(c, -0.5, 0.5, -0.55, -0.1);
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI;
      ellipse(ctx, Math.cos(a) * S * 0.41, S * (-0.3 + Math.sin(a) * 0.2), S * 0.055, S * (0.03 + (i % 3) * 0.013), shade(c, -0.05));
    }
    for (let i = 0; i < 34; i++) {
      const a = i * 2.4;
      const d = 0.5 + rand(i * 3) * 0.38;
      ctx.save();
      ctx.translate(Math.cos(a) * d * S * 0.46, S * (-0.335 + Math.sin(a) * d * 0.21));
      ctx.rotate(rand(i * 5) * 6);
      rect(ctx, -S * 0.019, -S * 0.006, S * 0.038, S * 0.012, ['#ffffff', '#ffd34d', '#5bd1c4', '#7a6bff', '#ff5a5a'][i % 5], S * 0.006);
      ctx.restore();
    }
    ellipse(ctx, 0, -S * 0.335, S * 0.155, S * 0.075, shade(c, -0.35));
    ellipse(ctx, 0, -S * 0.31, S * 0.135, S * 0.055, '#a8682f');
    ctx.beginPath();
    ctx.ellipse(0, -S * 0.34, S * 0.36, S * 0.165, 0, Math.PI * (lx > 0 ? 1.08 : 1.6), Math.PI * (lx > 0 ? 1.4 : 1.92));
    ctx.strokeStyle = 'rgba(255,255,255,0.6)';
    ctx.lineWidth = S * 0.025;
    ctx.lineCap = 'round';
    ctx.stroke();
  } else if (kind === 'perfume') {
    h = w * 1.65;
    halo(ctx, 0, -S * 0.6, S * 1.1, c, 0.35);
    slab(ctx, -S * 0.12, -S * 1.32, S * 0.24, S * 0.14, '#d9b36a', S * 0.02, lx);
    slab(ctx, -S * 0.2, -S * 1.65, S * 0.4, S * 0.36, isColor(o.cap) ? String(o.cap) : '#2b2430', S * 0.05, lx);
    rect(ctx, -lx * S * 0.12 - S * 0.02, -S * 1.61, S * 0.04, S * 0.28, 'rgba(255,255,255,0.3)', S * 0.02);
    ctx.beginPath();
    ctx.roundRect(-S * 0.5, -S * 1.2, S, S * 1.2, S * 0.12);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,90,70,0.6)';
    ctx.lineWidth = lineW;
    ctx.stroke();
    ctx.beginPath();
    ctx.roundRect(-S * 0.42, -S * 1.0, S * 0.84, S * 0.92, S * 0.07);
    fillIt(c, -0.42, 0.42, -1, -0.08, false, 1.5);
    for (const [a, b, e] of [[-0.46, 0.07, 0.75], [-0.35, 0.025, 0.5]]) rect(ctx, (lx > 0 ? a : -a - b) * S, -S * 1.12, b * S, S * 1.02, `rgba(255,255,255,${e * 0.7})`, S * 0.03);
    rect(ctx, -S * 0.27, -S * 0.72, S * 0.54, S * 0.32, alpha('#fffaf0', 0.92), S * 0.02);
    write(label, 0, -0.56, 0.15, 0.48, ink || '#4a3328', 'serif');
  } else if (kind === 'headphones') {
    h = w * 1.05;
    for (const [lw2, col] of [[0.115, shade(c, -0.35)], [0.095, c], [0.03, shade(c, 0.35)]] as [number, string][]) {
      ctx.beginPath();
      ctx.arc(0, -S * 0.52, S * 0.4, Math.PI * 1.02, Math.PI * 1.98);
      ctx.strokeStyle = col;
      ctx.lineWidth = S * lw2;
      ctx.lineCap = 'round';
      ctx.stroke();
    }
    for (const e of [-1, 1]) {
      slab(ctx, e * S * 0.4 - S * 0.035, -S * 0.56, S * 0.07, S * 0.24, '#b9bec9', S * 0.02, lx);
      ctx.save();
      ctx.translate(e * S * 0.38, -S * 0.27);
      ctx.rotate(e * -0.1);
      ellipse(ctx, -e * S * 0.05, 0, S * 0.1, S * 0.23, '#3a3743', 0, '#121118', lineW);
      ellipse(ctx, e * S * 0.03, 0, S * 0.115, S * 0.25, c, 0, shade(c, -0.5), lineW);
      ellipse(ctx, e * S * 0.05, 0, S * 0.075, S * 0.18, isColor(o.second) ? second : '#ff7a2b');
      ellipse(ctx, e * S * 0.05 - lx * S * 0.02, -S * 0.07, S * 0.025, S * 0.07, 'rgba(255,255,255,0.45)');
      ctx.restore();
    }
  } else if (kind === 'watch') {
    h = w * 2.1;
    p([['M', -0.27, -1.4], ['C', -0.27, -1.8, -0.2, -2.05, -0.17, -2.1], ['L', 0.17, -2.1], ['C', 0.2, -2.05, 0.27, -1.8, 0.27, -1.4]]);
    fillIt(isColor(o.second) ? second : '#7a4a34', -0.3, 0.3, -2.1, -1.4);
    p([['M', -0.27, -0.7], ['C', -0.27, -0.3, -0.2, -0.04, -0.17, 0], ['L', 0.17, 0], ['C', 0.2, -0.04, 0.27, -0.3, 0.27, -0.7]]);
    fillIt(isColor(o.second) ? second : '#7a4a34', -0.3, 0.3, -0.7, 0);
    slab(ctx, S * 0.46, -S * 1.11, S * 0.07, S * 0.12, '#b9bec9', S * 0.02, lx);
    circle(ctx, 0, -S * 1.05, S * 0.49, shade(c, -0.2));
    ctx.beginPath();
    ctx.arc(0, -S * 1.05, S * 0.47, 0, TAU);
    fillIt(c === base.watch ? '#c9ced8' : c, -0.5, 0.5, -1.5, -0.6, true, 1.6);
    circle(ctx, 0, -S * 1.05, S * 0.39, '#1a1b26');
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU;
      line(ctx, Math.sin(a) * S * 0.31, -S * 1.05 - Math.cos(a) * S * 0.31, Math.sin(a) * S * 0.36, -S * 1.05 - Math.cos(a) * S * 0.36, i % 3 ? '#8f95a5' : '#ffffff', S * (i % 3 ? 0.01 : 0.02));
    }
    for (const [a, l, lw2, col] of [[-1.05 + t * 0.01, 0.2, 0.034, '#ffffff'], [1.05 + t * 0.1, 0.29, 0.024, '#ffffff'], [t * 1.05, 0.32, 0.01, '#ff7a2b']] as [number, number, number, string][]) line(ctx, 0, -S * 1.05, Math.sin(a) * l * S, -S * 1.05 - Math.cos(a) * l * S, col, lw2 * S);
    circle(ctx, 0, -S * 1.05, S * 0.026, '#ff7a2b');
    write(label, 0, -0.92, 0.07, 0.4, '#d9dce6');
    ellipse(ctx, -lx * S * 0.16, -S * 1.22, S * 0.13, S * 0.045, 'rgba(255,255,255,0.2)', -lx * 0.6);
  } else if (kind === 'tshirt') {
    h = w * 1.02;
    p([['M', -0.17, -1.0], ['C', -0.1, -0.9, 0.1, -0.9, 0.17, -1.0], ['L', 0.3, -0.96], ['L', 0.5, -0.7], ['L', 0.36, -0.59], ['L', 0.29, -0.66], ['L', 0.3, 0], ['Q', 0, 0.03, -0.3, 0], ['L', -0.29, -0.66], ['L', -0.36, -0.59], ['L', -0.5, -0.7], ['L', -0.3, -0.96]]);
    fillIt(c, -0.5, 0.5, -1, 0);
    ctx.strokeStyle = shade(c, -0.24);
    ctx.lineWidth = S * 0.03;
    ctx.beginPath();
    ctx.moveTo(-S * 0.165, -S * 0.985);
    ctx.bezierCurveTo(-S * 0.1, -S * 0.885, S * 0.1, -S * 0.885, S * 0.165, -S * 0.985);
    ctx.stroke();
    ctx.lineWidth = S * 0.008;
    ctx.beginPath();
    ctx.moveTo(-S * 0.18, -S * 0.12);
    ctx.quadraticCurveTo(-S * 0.1, -S * 0.3, -S * 0.2, -S * 0.42);
    ctx.moveTo(S * 0.2, -S * 0.1);
    ctx.quadraticCurveTo(S * 0.13, -S * 0.24, S * 0.22, -S * 0.36);
    ctx.stroke();
    write(label, 0, -0.62, 0.15, 0.46, onIt(c));
  } else if (kind === 'bag') {
    h = w * 1.3;
    ctx.strokeStyle = shade(c, -0.4);
    ctx.lineWidth = S * 0.035;
    ctx.lineCap = 'round';
    for (const [d, col] of [[0.03, shade(c, -0.45)], [0, shade(c, -0.25)]] as [number, string][]) {
      ctx.beginPath();
      ctx.moveTo(-S * 0.2 + d * S, -S * 0.9);
      ctx.bezierCurveTo(-S * 0.2, -S * 1.42, S * 0.2, -S * 1.42, S * 0.2 + d * S, -S * 0.9);
      ctx.strokeStyle = col;
      ctx.stroke();
    }
    p([['M', -0.44, -0.98], ['L', 0.44, -0.98], ['L', 0.5, -0.02], ['Q', 0.5, 0, 0.47, 0], ['L', -0.47, 0], ['Q', -0.5, 0, -0.5, -0.02]]);
    fillIt(c, -0.5, 0.5, -1, 0, true, 1.2);
    rect(ctx, -S * 0.435, -S * 0.98, S * 0.87, S * 0.05, shade(c, -0.2));
    for (const e of [-0.2, 0.2]) circle(ctx, e * S, -S * 0.9, S * 0.022, '#e8c06a', '#8a6420', lineW);
    write(label, 0, -0.48, 0.2, 0.74, onIt(c), 'serif');
  } else if (kind === 'box') {
    h = w * 1.06;
    p([['M', -0.5, -0.78], ['L', -0.1, -0.68], ['L', -0.1, 0], ['L', -0.5, -0.12]]);
    fillIt(shade(c, lx > 0 ? 0.08 : -0.24), -0.5, -0.1, -0.8, 0);
    p([['M', -0.1, -0.68], ['L', 0.5, -0.8], ['L', 0.5, -0.12], ['L', -0.1, 0]]);
    fillIt(shade(c, lx > 0 ? -0.1 : 0.06), -0.1, 0.5, -0.8, 0);
    p([['M', -0.5, -0.78], ['L', 0.08, -0.9], ['L', 0.5, -0.8], ['L', -0.1, -0.68]]);
    fillIt(shade(c, 0.24), -0.5, 0.5, -0.9, -0.68);
    ctx.save();
    ctx.transform(1, -0.2, 0, 1, S * 0.2, -S * 0.36);
    write(label, 0, 0, 0.17, 0.5, onIt(c));
    ctx.restore();
  } else if (kind === 'sunglasses') {
    h = w * 0.36;
    for (const e of [-1, 1]) line(ctx, e * S * 0.45, -S * 0.3, e * S * 0.5, -S * 0.12, shade(c, -0.2), S * 0.03);
    for (const e of [-1, 1]) {
      const q = (v: number) => e * v;
      p([['M', q(0.05), -0.28], ['C', q(0.15), -0.33, q(0.38), -0.33, q(0.46), -0.29], ['C', q(0.47), -0.12, q(0.38), 0, q(0.25), 0], ['C', q(0.12), 0, q(0.05), -0.12, q(0.05), -0.28]]);
      ctx.fillStyle = c;
      ctx.fill();
      p([['M', q(0.08), -0.26], ['C', q(0.16), -0.3, q(0.36), -0.3, q(0.43), -0.265], ['C', q(0.43), -0.13, q(0.36), -0.03, q(0.25), -0.03], ['C', q(0.14), -0.03, q(0.08), -0.13, q(0.08), -0.26]]);
      const g = ctx.createLinearGradient(0, -S * 0.3, 0, 0);
      const l = isColor(o.second) ? second : '#ff8a3c';
      g.addColorStop(0, shade(l, -0.5));
      g.addColorStop(1, l);
      ctx.fillStyle = g;
      ctx.fill();
      polygon(ctx, [[q(0.17) * S, -S * 0.27], [q(0.22) * S, -S * 0.27], [q(0.15) * S, -S * 0.1], [q(0.12) * S, -S * 0.14]], 'rgba(255,255,255,0.45)');
    }
    ctx.beginPath();
    ctx.moveTo(-S * 0.07, -S * 0.25);
    ctx.quadraticCurveTo(0, -S * 0.31, S * 0.07, -S * 0.25);
    ctx.strokeStyle = c;
    ctx.lineWidth = S * 0.03;
    ctx.stroke();
  } else if (kind === 'gamepad') {
    h = w * 0.66;
    p([['M', -0.3, -0.6], ['C', -0.15, -0.64, 0.15, -0.64, 0.3, -0.6], ['C', 0.42, -0.57, 0.5, -0.24, 0.5, -0.1], ['C', 0.5, 0.02, 0.38, 0.03, 0.32, -0.06], ['L', 0.22, -0.2], ['L', -0.22, -0.2], ['L', -0.32, -0.06], ['C', -0.38, 0.03, -0.5, 0.02, -0.5, -0.1], ['C', -0.5, -0.24, -0.42, -0.57, -0.3, -0.6]]);
    fillIt(c, -0.5, 0.5, -0.64, 0);
    const d = shade(c, -0.55);
    rect(ctx, -S * 0.325, -S * 0.485, S * 0.05, S * 0.15, d, S * 0.012);
    rect(ctx, -S * 0.375, -S * 0.435, S * 0.15, S * 0.05, d, S * 0.012);
    [['#4fd06a', 0, 0.055], ['#ff5a5a', 0.055, 0], ['#45b6ff', -0.055, 0], ['#ffc83d', 0, -0.055]].forEach(([q, a, b]) => circle(ctx, S * (0.3 + (a as number)), S * (-0.41 + (b as number)), S * 0.028, String(q), shade(String(q), -0.4), lineW * 0.8));
    for (const e of [-0.13, 0.13]) {
      circle(ctx, e * S, -S * 0.29, S * 0.065, shade(c, -0.35));
      circle(ctx, e * S, -S * 0.3, S * 0.048, d);
    }
    circle(ctx, 0, -S * 0.45, S * 0.032, isColor(o.second) ? second : '#ff7a2b');
  } else if (kind === 'book') {
    h = w * 1.36;
    p([['M', 0.42, -1.3], ['L', 0.5, -1.24], ['L', 0.5, 0.03], ['L', 0.42, 0]]);
    fillIt('#efe6d2', 0.4, 0.5, -1.3, 0);
    slab(ctx, -S * 0.5, -S * 1.32, S * 0.93, S * 1.32, c, [S * 0.02, S * 0.04, S * 0.04, S * 0.02], lx);
    rect(ctx, -S * 0.5, -S * 1.32, S * 0.09, S * 1.32, 'rgba(20,8,34,0.22)');
    ctx.strokeStyle = alpha(second, 0.8);
    ctx.lineWidth = S * 0.012;
    ctx.strokeRect(-S * 0.35, -S * 1.24, S * 0.71, S * 1.16);
    if (typeof o.art === 'function') (o.art as (c: C, x: number, y: number, s: number) => void)(ctx, 0, -S * 0.42, S * 0.4);
    else star(ctx, S * 0.005, -S * 0.42, S * 0.13, second);
    const words = label.split(/\s+/).filter(Boolean);
    const rows = words.length > 2 ? [words.slice(0, Math.ceil(words.length / 2)).join(' '), words.slice(Math.ceil(words.length / 2)).join(' ')] : [label];
    rows.forEach((r2, i) => write(r2, 0.005, -0.98 + i * 0.15, 0.13, 0.62, onIt(c), 'serif'));
  } else if (kind === 'cookie') {
    h = w * 0.98;
    ctx.beginPath();
    for (let i = 0; i <= 90; i++) {
      const a = (i / 90) * TAU;
      const r2 = 0.475 + 0.009 * Math.sin(a * 7 + 1) + 0.007 * Math.sin(a * 11);
      ctx.lineTo(Math.cos(a) * r2 * S, S * (-0.49 + Math.sin(a) * r2));
    }
    ctx.closePath();
    fillIt(c, -0.5, 0.5, -1, 0);
    for (let i = 0; i < 14; i++) {
      const a = i * 2.4;
      const d2 = 0.08 + (i / 14) * 0.31;
      const cx2 = Math.cos(a) * d2;
      const cy2 = -0.49 + Math.sin(a) * d2;
      ellipse(ctx, cx2 * S, (cy2 + 0.01) * S, S * 0.05, S * 0.042, 'rgba(110,60,20,0.4)', a);
      ellipse(ctx, cx2 * S, cy2 * S, S * 0.046, S * 0.038, '#4a2a1c', a);
      ellipse(ctx, (cx2 - 0.012) * S, (cy2 - 0.012) * S, S * 0.014, S * 0.01, 'rgba(255,255,255,0.35)', a);
    }
  } else if (kind === 'sushi') {
    h = w * 0.42;
    slab(ctx, -S * 0.5, -S * 0.07, S, S * 0.07, '#8a5638', S * 0.02, lx);
    for (const [cx2, f] of [[-0.3, '#ff8a5c'], [0.02, '#ff6b6b'], [0.33, '#ffb45c']] as [number, string][]) {
      slab(ctx, (cx2 - 0.135) * S, -S * 0.22, S * 0.27, S * 0.15, '#fffdf6', S * 0.07, lx);
      p([['M', cx2 - 0.16, -0.19], ['C', cx2 - 0.15, -0.34, cx2 + 0.13, -0.36, cx2 + 0.16, -0.19], ['Q', cx2, -0.24, cx2 - 0.16, -0.19]]);
      fillIt(f, cx2 - 0.16, cx2 + 0.16, -0.36, -0.18);
      for (const q of [-0.06, 0.0, 0.06]) line(ctx, (cx2 + q) * S, -S * 0.3, (cx2 + q + 0.03) * S, -S * 0.22, 'rgba(255,255,255,0.65)', S * 0.012);
      rect(ctx, (cx2 - 0.03) * S, -S * 0.32, S * 0.06, S * 0.25, '#25382f', S * 0.01);
    }
  } else {
    kitNote(`product("${kindIn}") does not exist, so a box was drawn. Products: ${PRODUCTS.join(', ')}. For another product draw its true outline yourself with bezier curves.`);
    ctx.restore();
    return product(ctx, 'box', x, y, w, t, o);
  }
  ctx.restore();
  return { top: y - h, center: [x, y - h / 2] };
}

function flame(ctx: C, x: number, y: number, h: number, t: number, o: Opts = {}) {
  const c = isColor(o.color) ? String(o.color) : '#ff7a22';
  halo(ctx, x, y - h * 0.4, h * 1.35, mix(c, '#ffd27a', 0.3), 0.5 + 0.06 * Math.sin(t * 13));
  const tongue = (dx: number, w: number, hh: number, fill: string, ph: number) => {
    const sw = Math.sin(t * 7 + ph) * w * 0.35;
    const top = hh * (0.88 + 0.12 * Math.sin(t * 11 + ph * 2));
    const g = ctx.createLinearGradient(0, y, 0, y - top);
    g.addColorStop(0, shade(fill, 0.16));
    g.addColorStop(0.6, fill);
    g.addColorStop(1, alpha(fill, 0.75));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(x + dx - w * 0.5, y);
    ctx.bezierCurveTo(x + dx - w * 0.95, y - top * 0.38, x + dx - w * 0.1 + sw * 0.4, y - top * 0.5, x + dx + sw, y - top);
    ctx.bezierCurveTo(x + dx + w * 0.22 + sw * 0.5, y - top * 0.55, x + dx + w * 0.95, y - top * 0.36, x + dx + w * 0.5, y);
    ctx.quadraticCurveTo(x + dx, y + w * 0.16, x + dx - w * 0.5, y);
    ctx.fill();
  };
  for (const [dx, w, hh, ph] of [[-0.2, 0.2, 0.56, 0], [0.21, 0.19, 0.52, 2.1], [0, 0.34, 0.98, 1.1]]) tongue(dx * h, w * h, hh * h, shade(c, -0.12), ph);
  for (const [dx, w, hh, ph] of [[-0.12, 0.15, 0.42, 0.6], [0.13, 0.14, 0.4, 2.7], [0, 0.23, 0.7, 1.5]]) tongue(dx * h, w * h, hh * h, mix(c, '#ffc53c', 0.62), ph);
  tongue(0, h * 0.13, h * 0.4, '#fff3c0', 1.9);
}

function ember(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const n = Math.round(num(o.count, 40));
  const c = Array.isArray(o.colors) ? (o.colors as string[]) : ['#ffd27a', '#ff8a3a', '#ff5a2a'];
  const from = Array.isArray(o.from) ? o.from : [0.5, 1];
  const fx2 = frac(from[0], W, 0.5);
  const fy = frac(from[1], H, 1);
  const w = frac(o.width, W, 0.9);
  const u = Math.min(W, H) / 1080;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  for (let i = 0; i < n; i++) {
    const life = (rand(i * 3.3) + t * (0.12 + rand(i * 5.1) * 0.22)) % 1;
    const x = fx2 + (rand(i * 7.7) - 0.5) * w + Math.sin(t * 1.6 + i * 2 + life * 5) * W * 0.03;
    const y = fy - life * H * num(o.rise, 0.9);
    const r = (2.4 + rand(i) * 4) * u * (1 - life * 0.6);
    const k = Math.sin(life * Math.PI);
    halo(ctx, x, y, r * 5, c[i % c.length], 0.5 * k);
    circle(ctx, x, y, r * 0.7, alpha('#fff3d0', k));
  }
  ctx.restore();
}

function set(ctx: C, W: number, H: number, t: number, kind: string, o: Opts = {}): Record<string, unknown> {
  const k = String(kind ?? '').toLowerCase().replace(/[\s_-]+/g, '');
  const fn = SETS[k];
  if (!fn) {
    kitNote(`set("${kind}") does not exist, so an office was drawn. Sets: ${Object.keys(SETS).join(', ')}. For any other indoor place use set 'room' with items.`);
    return setOffice(ctx, W, H, t, o);
  }
  if (o.draw === false) {
    scratch = scratch ?? (document.createElement('canvas').getContext('2d') as C);
    scratch.save();
    const a = fn(scratch, W, H, t, { ...o, t, passengers: 0, masks: 0 });
    scratch.restore();
    return a;
  }
  ctx.save();
  const out = fn(ctx, W, H, t, { ...o, t });
  ctx.restore();
  return out;
}
let scratch: C | null = null;

interface Theme { bg: string; side: string; text: string; soft: string; field: string; edge: string; tint: string; dark: boolean; accent: string }
let uiNow: Opts | null = null;
const themeOf = (given: Opts): Theme => {
  const o: Opts = uiNow ? { ...given, colors: given.colors ?? uiNow.colors, accent: given.accent ?? uiNow.accent, light: given.light ?? uiNow.light, dark: given.dark ?? uiNow.dark } : given;
  const c = (o.colors && typeof o.colors === 'object' && !Array.isArray(o.colors) ? o.colors : {}) as Opts;
  const pick = (k: string, d: string) => (isColor(c[k]) ? String(c[k]) : d);
  const dark = o.light !== true && o.dark !== false;
  const accent = isColor(o.accent) ? String(o.accent) : pick('accent', '#ff6a14');
  return dark
    ? { bg: pick('bg', '#171614'), side: pick('side', '#110f0e'), text: pick('text', '#f5f2ed'), soft: pick('soft', '#a09a92'), field: pick('field', '#24211f'), edge: 'rgba(255,255,255,0.10)', tint: 'rgba(255,255,255,0.07)', dark, accent }
    : { bg: pick('bg', '#ffffff'), side: pick('side', '#f6f4f1'), text: pick('text', '#1b1917'), soft: pick('soft', '#7c756d'), field: pick('field', '#ffffff'), edge: 'rgba(20,16,12,0.12)', tint: 'rgba(20,16,12,0.05)', dark, accent };
};
const unitOf = (w: number, h: number): number => (w < h ? w * 0.98 : Math.min(h, w * 0.66)) / 100;
const inkOn = (c: string): string => {
  const p = parseColor(c);
  return p && lumen(p[0], p[1], p[2]) > 0.45 ? '#1b1917' : '#ffffff';
};
function uiText(ctx: C, str: unknown, x: number, y: number, size: number, color: string, weight = 500, align: CanvasTextAlign = 'left', most = 0): number {
  let s = String(str ?? '');
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.textAlign = align;
  ctx.textBaseline = 'middle';
  if (most > 0 && ctx.measureText(s).width > most) {
    while (s.length > 1 && ctx.measureText(`${s}…`).width > most) s = s.slice(0, -1);
    s = `${s.trimEnd()}…`;
  }
  ctx.fillStyle = color;
  PROBE.mute = (PROBE.mute ?? 0) + 1;
  ctx.fillText(s, x, y + size * 0.03);
  PROBE.mute--;
  return ctx.measureText(s).width;
}
function appTile(ctx: C, cx: number, cy: number, s: number, o: Opts, accent: string) {
  const g = ctx.createLinearGradient(cx - s / 2, cy - s / 2, cx + s / 2, cy + s / 2);
  g.addColorStop(0, shade(accent, 0.16));
  g.addColorStop(1, shade(accent, -0.1));
  ctx.beginPath();
  ctx.roundRect(cx - s / 2, cy - s / 2, s, s, s * 0.27);
  ctx.fillStyle = g;
  ctx.fill();
  const mark = String(o.logo ?? '').trim();
  if (typeof o.logo === 'function') inBox(ctx, cx - s / 2, cy - s / 2, s, s, s * 0.27, o.logo);
  else if (ICON[mark]) icon(ctx, mark, cx, cy, s * 0.58, { color: inkOn(accent), width: 2.3 });
  else uiText(ctx, (mark || String(o.name ?? 'A').trim().slice(0, 1)).slice(0, 3), cx, cy, s * (mark.length > 1 ? 0.44 : 0.56), inkOn(accent), 800, 'center');
}
function showroom(ctx: C, W: number, H: number, t: number, o: Opts = {}) {
  const light = o.light === true;
  const color = isColor(o.color) ? String(o.color) : '#ff6a14';
  const base = isColor(o.bg) ? String(o.bg) : light ? '#f7f4ef' : '#100e0d';
  ctx.fillStyle = base;
  ctx.fillRect(-W * 0.2, -H * 0.2, W * 1.4, H * 1.4);
  const k = clamp(num(o.k, 1), 0, 1);
  const R = Math.max(W, H);
  const spots: [number, number, number, number][] = [[0.5, 0.52, 0.66, light ? 0.32 : 0.6], [0.12, 0.08, 0.46, light ? 0.2 : 0.36], [0.9, 0.96, 0.5, light ? 0.22 : 0.4]];
  spots.forEach(([px, py, pr, a], i) => {
    const r = R * pr * (1 + Math.sin(t * 0.8 + i * 2) * 0.04);
    const g = ctx.createRadialGradient(W * px, H * py, 0, W * px, H * py, r);
    const c = i === 1 ? mix(color, '#ff3d7f', 0.35) : i === 2 ? mix(color, '#ffb03a', 0.45) : color;
    g.addColorStop(0, alpha(c, a * k));
    g.addColorStop(0.5, alpha(c, a * 0.36 * k));
    g.addColorStop(1, alpha(c, 0));
    ctx.fillStyle = g;
    ctx.fillRect(-W * 0.2, -H * 0.2, W * 1.4, H * 1.4);
  });
  const step = Math.min(W, H) * 0.045;
  ctx.fillStyle = light ? 'rgba(40,20,10,0.07)' : 'rgba(255,255,255,0.055)';
  for (let y = step / 2; y < H; y += step) for (let x = step / 2; x < W; x += step) ctx.fillRect(x, y, Math.max(1.5, step * 0.045), Math.max(1.5, step * 0.045));
}
type FrameBox = { x: number; y: number; w: number; h: number; u: number; nav: P[]; button: P; window: Area };
function appFrame(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}, content?: unknown): FrameBox {
  const th = themeOf(o);
  const u = unitOf(w, h);
  const r = u * 2.1;
  const bar = u * 5.4;
  const list = (Array.isArray(o.nav) ? o.nav : []) as unknown[];
  const sw = o.nav === undefined && !o.button && !o.name ? 0 : w < h ? 0 : w * num(o.sideWidth, 0.205);
  const box: FrameBox = { x: x + sw, y: y + bar, w: w - sw, h: h - bar, u, nav: [], button: [x + sw / 2, y + bar + u * 14], window: [x, y, x + w, y + h] };
  ctx.save();
  if (o.alpha !== undefined) ctx.globalAlpha *= clamp(num(o.alpha, 1), 0, 1);
  ctx.save();
  ctx.shadowColor = th.dark ? 'rgba(0,0,0,0.62)' : 'rgba(60,30,10,0.28)';
  ctx.shadowBlur = u * 9;
  ctx.shadowOffsetY = u * 3.4;
  rect(ctx, x, y, w, h, th.bg, r);
  ctx.restore();
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();
  if (sw) {
    ctx.fillStyle = th.side;
    ctx.fillRect(x, y, sw, h);
    ctx.fillStyle = th.edge;
    ctx.fillRect(x + sw, y, Math.max(1, u * 0.12), h);
  }
  ['#ff5f57', '#febc2e', '#28c840'].forEach((c, i) => circle(ctx, x + u * (3 + i * 2.3), y + bar * 0.52, u * 0.68, c));
  if (o.title) uiText(ctx, o.title, x + sw + (w - sw) / 2, y + bar * 0.54, u * 2.1, th.soft, 600, 'center', (w - sw) * 0.6);
  if (sw) {
    const pad = u * 2.4;
    let yy = y + bar + u * 3.4;
    if (o.name) {
      appTile(ctx, x + pad + u * 2, yy, u * 4.2, o, th.accent);
      uiText(ctx, o.name, x + pad + u * 5.3, yy, u * 3, th.text, 700, 'left', sw - pad * 2 - u * 5.3);
      yy += u * 6.6;
    }
    if (o.button) {
      rect(ctx, x + pad, yy - u * 2.3, sw - pad * 2, u * 4.6, alpha(th.accent, 0.12), u * 1.3, alpha(th.accent, 0.75), Math.max(1.2, u * 0.16));
      icon(ctx, 'plus', x + pad + u * 2.4, yy, u * 2.3, { color: th.accent, width: 2.4 });
      uiText(ctx, o.button, x + pad + u * 4.4, yy, u * 2.55, th.accent, 650, 'left', sw - pad * 2 - u * 5);
      box.button = [x + sw / 2, yy];
      yy += u * 6.4;
    }
    const on = Math.round(num(o.active, 0));
    list.forEach((n, i) => {
      const [ic, label] = Array.isArray(n) ? [String(n[0] ?? ''), n[1]] : ['', n];
      if (yy > y + h - u * 4) return;
      if (i === on) rect(ctx, x + pad * 0.6, yy - u * 2.45, sw - pad * 1.2, u * 4.9, th.tint, u * 1.2);
      const c = i === on ? th.text : th.soft;
      if (ICON[ic]) icon(ctx, ic, x + pad + u * 1.6, yy, u * 2.4, { color: i === on ? th.accent : c, width: 2.1 });
      uiText(ctx, label, x + pad + (ICON[ic] ? u * 4 : u * 0.6), yy, u * 2.55, c, i === on ? 600 : 500, 'left', sw - pad * 1.8 - (ICON[ic] ? u * 4 : 0));
      box.nav.push([x + sw / 2, yy]);
      yy += u * 5.4;
    });
    if (o.user) {
      const by = y + h - u * 4;
      circle(ctx, x + pad + u * 1.6, by, u * 1.7, mix(th.accent, th.bg, 0.35));
      uiText(ctx, String(o.user).slice(0, 1), x + pad + u * 1.6, by, u * 1.9, '#ffffff', 700, 'center');
      uiText(ctx, o.user, x + pad + u * 4.3, by, u * 2.5, th.text, 600, 'left', sw - pad * 2 - u * 4);
    }
  }
  const outer = uiNow;
  uiNow = { colors: o.colors, accent: o.accent, light: o.light, dark: o.dark };
  try {
    inBox(ctx, box.x, box.y, box.w, box.h, 0, content ?? o.content);
  } finally {
    uiNow = outer;
  }
  ctx.restore();
  rect(ctx, x, y, w, h, undefined, r, th.edge, Math.max(1, u * 0.15));
  ctx.restore();
  return box;
}
function field(ctx: C, x: number, y: number, w: number, h: number, str: unknown, k = 1, o: Opts = {}): { button: P; box: Area } {
  const th = themeOf(o);
  const full = String(str ?? '');
  const n = Math.floor(clamp(num(k, 1), 0, 1) * full.length + 1e-6);
  const focus = clamp(num(o.focus, n > 0 ? 1 : 0), 0, 1);
  const r = num(o.radius, h * 0.3);
  if (focus > 0) {
    ctx.save();
    ctx.shadowColor = alpha(th.accent, 0.5 * focus);
    ctx.shadowBlur = h * 0.45;
    rect(ctx, x, y, w, h, th.field, r);
    ctx.restore();
  }
  rect(ctx, x, y, w, h, th.field, r, th.edge, Math.max(1, h * 0.02));
  if (focus > 0) rect(ctx, x, y, w, h, undefined, r, alpha(th.accent, focus), Math.max(1.4, h * 0.032));
  const size = num(o.size, h * 0.33);
  let tx = x + h * 0.38;
  if (o.icon) {
    icon(ctx, String(o.icon), x + h * 0.55, y + h / 2, h * 0.4, { color: th.soft, width: 2.1 });
    tx = x + h * 0.95;
  }
  const send = o.send === true;
  const right = x + w - (send ? h * 1.05 : h * 0.35);
  ctx.save();
  ctx.beginPath();
  ctx.rect(tx - 2, y, right - tx + 4, h);
  ctx.clip();
  const shown = full.slice(0, n);
  ctx.font = `500 ${size}px ${FONT}`;
  const tw = ctx.measureText(shown).width;
  const off = Math.min(0, right - tx - tw - size * 0.3);
  uiText(ctx, shown || String(o.placeholder ?? ''), tx + off, y + h / 2, size, shown ? th.text : th.soft, 500);
  if (focus > 0.5 && (n > 0 && n < full.length || Math.floor(num(o.t, 0) * 2.1) % 2 === 0)) rect(ctx, tx + off + (shown ? tw : 0) + size * 0.08, y + h / 2 - size * 0.62, Math.max(2, size * 0.09), size * 1.24, th.accent, size * 0.04);
  ctx.restore();
  const b: P = [x + w - h * 0.55, y + h / 2];
  if (send) {
    const press = Math.sin(clamp(num(o.press, 0), 0, 1) * Math.PI);
    const hover = clamp(num(o.hover, 0), 0, 1);
    const live = n > 0 ? 1 : 0;
    const R = h * 0.33 * (1 + hover * 0.09 - press * 0.16);
    if (hover > 0 && live) halo(ctx, b[0], b[1], R * 2.6, th.accent, 0.45 * hover);
    circle(ctx, b[0], b[1], R, live ? shade(th.accent, hover * 0.12) : th.dark ? '#3a3633' : '#e4dfd8');
    icon(ctx, 'up', b[0], b[1], R * 1.15, { color: live ? inkOn(th.accent) : th.soft, width: 2.7 });
  }
  return { button: b, box: [x, y, x + w, y + h] };
}
function uiButton(ctx: C, cx: number, cy: number, w: number, h: number, label: unknown, o: Opts = {}): P {
  const th = themeOf(o);
  const c = isColor(o.color) ? String(o.color) : th.accent;
  const hover = clamp(num(o.hover, 0), 0, 1);
  const press = Math.sin(clamp(num(o.press, 0), 0, 1) * Math.PI);
  const z = 1 + hover * 0.035 - press * 0.06;
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(z, z);
  const r = num(o.radius, h / 2);
  if (o.outline) rect(ctx, -w / 2, -h / 2, w, h, hover > 0 ? alpha(c, 0.12 * hover) : undefined, r, c, Math.max(1.4, h * 0.035));
  else {
    ctx.save();
    ctx.shadowColor = alpha(c, 0.3 + hover * 0.35);
    ctx.shadowBlur = h * (0.35 + hover * 0.4);
    ctx.shadowOffsetY = h * 0.12;
    rect(ctx, -w / 2, -h / 2, w, h, shade(c, hover * 0.1), r);
    ctx.restore();
  }
  const ink = o.outline ? c : isColor(o.textColor) ? String(o.textColor) : inkOn(c);
  const size = num(o.size, h * 0.38);
  ctx.font = `650 ${size}px ${FONT}`;
  const tw = ctx.measureText(String(label ?? '')).width;
  const ic = o.icon && ICON[String(o.icon)] ? size * 1.7 : 0;
  if (ic) icon(ctx, String(o.icon), -(tw + ic) / 2 + size * 0.55, 0, size * 1.25, { color: ink, width: 2.4 });
  uiText(ctx, label, ic / 2, 0, size, ink, 650, 'center');
  ctx.restore();
  return [cx, cy];
}
function mouse(ctx: C, t: number, pathIn: unknown, o: Opts = {}): { x: number; y: number; press: number } {
  const path = (Array.isArray(pathIn) ? pathIn : []).filter((p) => Array.isArray(p) && p.length >= 3 && Number.isFinite(p[1]) && Number.isFinite(p[2])) as number[][];
  if (!path.length) return { x: 0, y: 0, press: 0 };
  let [, x, y] = path[0];
  for (let i = 1; i < path.length; i++) {
    const [t0, x0, y0] = path[i - 1];
    const [t1, x1, y1] = path[i];
    if (t < t0) break;
    const go = Math.max(t0, t1 - Math.max(0.35, Math.min(1.1, 0.35 + Math.hypot(x1 - x0, y1 - y0) / Math.max(ctx.canvas.width, ctx.canvas.height) * 1.2)));
    const e = ease(seg(t, go, t1));
    const bow = Math.sin(e * Math.PI) * 0.09 * (i % 2 ? 1 : -1);
    x = lerp(x0, x1, e) - (y1 - y0) * bow;
    y = lerp(y0, y1, e) + (x1 - x0) * bow;
  }
  const clicks = (Array.isArray(o.clicks) ? o.clicks : o.clicks !== undefined ? [o.clicks] : []).map((c: unknown) => num(c, -9));
  let press = 0;
  const m = ctx.getTransform();
  const size = num(o.size, (Math.min(ctx.canvas.width, ctx.canvas.height) * 0.05) / (Math.hypot(m.a, m.b) || 1));
  for (const c of clicks) {
    const k = seg(t, c, c + 0.45);
    if (t < c || k >= 1) continue;
    press = seg(t, c, c + 0.22);
    circle(ctx, x, y, size * (0.25 + 1.15 * easeOut(k)), undefined, alpha(isColor(o.ring) ? String(o.ring) : '#ff6a14', 1 - k), size * 0.1 * (1 - k * 0.6));
  }
  ctx.save();
  ctx.translate(x, y);
  const z = (size / 37) * (1 - 0.14 * Math.sin(press * Math.PI));
  ctx.scale(z, z);
  ctx.shadowColor = 'rgba(0,0,0,0.45)';
  ctx.shadowBlur = size * 0.2;
  ctx.shadowOffsetY = size * 0.07;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  for (const [px, py] of [[0, 30], [7.4, 23.4], [12.6, 35.4], [18, 33], [12.8, 21.4], [22.4, 21]]) ctx.lineTo(px, py);
  ctx.closePath();
  ctx.lineJoin = 'round';
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.shadowColor = 'transparent';
  ctx.strokeStyle = '#17120f';
  ctx.lineWidth = 2.3;
  ctx.stroke();
  ctx.restore();
  return { x, y, press };
}
function typing(str: unknown, t: number, from = 0, speed = 15): number {
  const s = String(str ?? '');
  if (!s.length) return 1;
  let at = num(from, 0);
  let n = 0;
  for (; n < s.length; n++) {
    at += (0.55 + rand(n * 7.3 + s.length) * 0.75 + (s[n - 1] === ' ' ? 0.35 : 0)) / Math.max(1, num(speed, 15));
    if (at > t) break;
  }
  return n >= s.length ? 1 : (n + 0.001) / s.length;
}
const CODE_INK = { tag: '#ff9a5a', attr: '#8ecbff', str: '#a5e08c', num: '#ffcf70', kw: '#ff8fb0', fn: '#c9a6ff', com: '#837c74' };
function codePanel(ctx: C, x: number, y: number, w: number, h: number, code: unknown, k = 1, o: Opts = {}) {
  const src = String(code ?? '').replace(/^\n+|\s+$/g, '');
  const th = themeOf(o);
  const size = num(o.size, Math.min(clamp(h / 17, Math.min(w, h) * 0.03, Math.min(w, h) * 0.075), w / 36));
  const head = size * 2.3;
  const r = size * 0.75;
  const bg = th.dark ? mix(th.bg, '#000000', 0.42) : '#fbfaf8';
  ctx.save();
  rect(ctx, x, y, w, h, bg, r, th.edge, Math.max(1, size * 0.07));
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.clip();
  ctx.fillStyle = th.dark ? mix(th.bg, '#ffffff', 0.045) : '#f1eeea';
  ctx.fillRect(x, y, w, head);
  icon(ctx, 'code', x + size * 1.5, y + head / 2, size * 1.25, { color: th.accent, width: 2.3 });
  uiText(ctx, o.file ?? 'index.html', x + size * 2.7, y + head / 2, size * 0.92, th.text, 600);
  const chars = Math.floor(clamp(num(k, 1), 0, 1) * src.length);
  const lines = src.slice(0, chars).split('\n');
  const lh = size * 1.5;
  const room = h - head - size * 1.2;
  const last = lines[lines.length - 1];
  const whole = src.split('\n')[lines.length - 1] ?? '';
  const part = whole.length ? last.length / whole.length : 1;
  const used = (lines.length - 1 + clamp(part * 3, 0, 1)) * lh;
  const up = Math.max(0, used - room);
  ctx.beginPath();
  ctx.rect(x, y + head, w, h - head);
  ctx.clip();
  const mono = `500 ${size}px Consolas, "Cascadia Mono", Menlo, "DejaVu Sans Mono", monospace`;
  const re = /(<!--.*?(?:-->|$)|\/\*.*?(?:\*\/|$)|\/\/.*|"[^"]*"?|'[^']*'?|`[^`]*`?|<\/?[a-zA-Z][\w-]*|\/?>|[\w-]+(?==)|[\w-]+(?=\s*:)|#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|fr)?|\b[A-Za-z_]\w*(?=\()|\b[A-Za-z_]\w*\b|\s+|.)/g;
  PROBE.mute = (PROBE.mute ?? 0) + 1;
  lines.forEach((ln, i) => {
    const ly = y + head + size * 1.1 + lh * i - up;
    if (ly < y + head - lh || ly > y + h + lh) return;
    ctx.font = mono;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'right';
    ctx.fillStyle = alpha(th.soft, 0.55);
    ctx.fillText(String(i + 1), x + size * 2.6, ly);
    ctx.textAlign = 'left';
    let cx = x + size * 3.7;
    for (const tok of ln.match(re) ?? []) {
      const next = ln.slice(ln.indexOf(tok) + tok.length);
      ctx.fillStyle = /^(<!--|\/\*|\/\/)/.test(tok) ? CODE_INK.com : /^["'`]/.test(tok) ? CODE_INK.str : /^(<|\/?>)/.test(tok) ? CODE_INK.tag : /^(#[0-9a-fA-F]{3,8}|\d)/.test(tok) ? CODE_INK.num : KEYWORDS.has(tok) ? CODE_INK.kw : /^[\w-]+$/.test(tok) && /^(=|\s*:)/.test(next) ? CODE_INK.attr : /^[A-Za-z_]\w*$/.test(tok) && next.startsWith('(') ? CODE_INK.fn : th.text;
      ctx.fillText(tok, cx, ly);
      cx += ctx.measureText(tok).width;
    }
    if (i === lines.length - 1 && chars < src.length) {
      ctx.save();
      ctx.shadowColor = th.accent;
      ctx.shadowBlur = size * 0.8;
      rect(ctx, cx + size * 0.1, ly - size * 0.55, size * 0.5, size * 1.1, th.accent, size * 0.08);
      ctx.restore();
    }
  });
  PROBE.mute--;
  ctx.restore();
}
type ChatBox = { send: P; box: Area; view: Area; window: Area };
function chatApp(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}): ChatBox {
  const th = themeOf(o);
  const out: ChatBox = { send: [0, 0], box: [0, 0, 0, 0], view: [0, 0, 0, 0], window: [x, y, x + w, y + h] };
  const chats = (Array.isArray(o.chats) ? o.chats : []) as unknown[];
  appFrame(ctx, x, y, w, h, { ...o, nav: chats, button: o.button ?? 'New chat' }, (g: C, cx: number, cy: number, cw: number, ch: number) => {
    const u = unitOf(w, h);
    const m = Math.max(u * 4, cw * 0.055);
    const bh = u * 10.5;
    const by = cy + ch - bh - u * 4;
    const said = String(o.typed ?? '');
    const k = clamp(num(o.k, 0), 0, 1);
    const sent = clamp(num(o.sent, 0), 0, 1);
    const e = easeOut(sent);
    if (o.greeting && sent < 1) {
      g.save();
      g.globalAlpha *= 1 - e;
      let size = u * 5.6;
      g.font = `650 ${size}px ${FONT}`;
      const tw = g.measureText(String(o.greeting)).width;
      if (tw > cw - m * 2) size *= (cw - m * 2) / tw;
      uiText(g, o.greeting, cx + cw / 2, cy + (by - cy) * 0.5 - e * u * 6, size, th.text, 650, 'center');
      g.restore();
    }
    const f = field(g, cx + m, by, cw - m * 2, bh, sent > 0 ? '' : said, sent > 0 ? 0 : k, { ...o, icon: undefined, send: true, focus: sent > 0 ? 1 - e : num(o.focus, k > 0 ? 1 : 0), placeholder: o.placeholder ?? 'Message' });
    out.send = f.button;
    out.box = f.box;
    let vy = cy + u * 3;
    if (sent > 0 && said) {
      const size = u * 2.9;
      g.font = `500 ${size}px ${FONT}`;
      const rows = wrapText(g, said, (cw - m * 2) * 0.72);
      const tw = Math.max(...rows.map((r2) => g.measureText(r2).width));
      const bw = tw + size * 2;
      const hh = rows.length * size * 1.35 + size * 1.1;
      const px = lerp(cx + m + bh * 0.2, cx + cw - m - bw, e);
      const py = lerp(by + (bh - hh) / 2, cy + u * 2.6, easeBack(sent));
      rect(g, px, py, bw, hh, mix(th.bg, th.accent, lerp(0, 0.3, e)), size * 0.95, alpha(th.accent, 0.35 * e), Math.max(1, u * 0.14));
      rows.forEach((r2, i) => uiText(g, r2, px + size, py + size * 0.55 + size * 1.35 * (i + 0.5), size, th.text, 500));
      vy = cy + u * 2.6 + hh + u * 3;
    }
    out.view = [cx + m, vy, cx + cw - m, by - u * 3];
    if (typeof o.answer === 'function' && sent >= 1) asPaint(o.answer)(g, cx + m, vy, cw - m * 2, by - u * 3 - vy);
  });
  return out;
}
const drawThing = (ctx: C, what: unknown, x: number, y: number, w: number, h: number, t: number, accent: string) => {
  if (typeof what === 'function') {
    inBox(ctx, x, y, w, h, 0, what);
    return;
  }
  const s = Array.isArray(what) ? String(what[0]) : String(what ?? '');
  const opt = (Array.isArray(what) && what[1] && typeof what[1] === 'object' ? what[1] : {}) as Opts;
  const n = s.toLowerCase().replace(/[\s_-]+/g, '');
  const m = Math.min(w, h);
  if (/^(cup|coffee|latte|espresso|cappuccino|tea|mocha)$/.test(n)) cup(ctx, x + w / 2, y + h / 2 + m * 0.3, m * (n === 'espresso' ? 0.42 : 0.58), t, { color: '#fffaf0', band: accent, steam: true, ...opt });
  else if (PRODUCTS.includes(n) || PRODUCT_ALIAS[n]) product(ctx, n, x + w / 2, y + h / 2 + m * 0.34, m * 0.72, t, opt);
  else if (ICON[n]) icon(ctx, n, x + w / 2, y + h / 2, m * 0.5, { color: accent, width: 1.8 });
  else if (n) prop(ctx, n, x + w / 2, y + h / 2 + m * 0.34, m * 0.66, { t, ...opt });
};
function webPage(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}): { button: P; cards: P[]; height: number } {
  const c = (o.colors && typeof o.colors === 'object' ? o.colors : {}) as Opts;
  const bg = isColor(c.bg) ? String(c.bg) : '#fbf3e7';
  const ink = isColor(c.ink) ? String(c.ink) : inkOn(bg) === '#ffffff' ? '#fbf6ef' : '#2b1a12';
  const accent = isColor(c.accent) ? String(c.accent) : isColor(o.accent) ? String(o.accent) : '#e8622c';
  const bar = isColor(c.bar) ? String(c.bar) : mix(bg, ink, 0.05);
  const barInk = inkOn(bar) === '#ffffff' ? '#fff8ef' : ink;
  const t = num(o.t, 0);
  const k = clamp(num(o.k, 1), 0, 1);
  const tall = w < h * 0.95;
  const u = (tall ? w * 1.15 : Math.min(w, h * 1.75)) / 100;
  const m = w * (tall ? 0.07 : 0.06);
  const top = u * 5.6;
  const out = { button: [x + w / 2, y + h / 2] as P, cards: [] as P[], height: h };
  const cards = (Array.isArray(o.cards) ? o.cards : []) as unknown[];
  const heroH = tall ? h * 0.56 : cards.length ? h * 0.66 : h - top;
  const ch = tall ? h * 0.3 : h * 0.42;
  out.height = top + heroH + (cards.length ? ch + u * 6 : 0);
  const sc = clamp(num(o.scroll, 0), 0, 1) * Math.max(0, out.height - h);
  const show = (i: number) => easeOut(seg(k, i * 0.11, i * 0.11 + 0.45));
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.fillStyle = bg;
  ctx.fillRect(x, y, w, h);
  ctx.translate(0, -sc);
  const hy = y + top;
  const half = tall ? w : w * 0.5;
  const ax = tall ? x : x + w * 0.5;
  const aw = tall ? w : w * 0.5;
  const s1 = show(2);
  const artAt = (ay: number, ah: number) => {
    if (o.art === undefined || s1 <= 0) return;
    ctx.save();
    ctx.globalAlpha *= s1;
    const R = Math.min(aw, ah) * 0.42 * (0.9 + 0.1 * s1);
    circle(ctx, ax + aw * 0.5 + R * 0.12, ay + ah * 0.52 + R * 0.06, R, mix(accent, bg, 0.62));
    circle(ctx, ax + aw * 0.5, ay + ah * 0.5, R, mix(accent, bg, 0.16));
    drawThing(ctx, o.art, ax + aw * 0.5 - R, ay + ah * 0.5 - R, R * 2, R * 2, t, accent);
    ctx.restore();
  };
  const fit = (str: string, max: number, start: number, rowsMax: number, weight: number): { size: number; rows: string[] } => {
    let size = start;
    let rows: string[] = [];
    for (let i = 0; i < 14; i++) {
      ctx.font = `${weight} ${size}px ${FONT}`;
      rows = wrapText(ctx, str, max);
      if (rows.length <= rowsMax && Math.max(...rows.map((r) => ctx.measureText(r).width)) <= max * 1.01) break;
      size *= 0.93;
    }
    return { size, rows };
  };
  const tw = half - m - (tall ? m : u * 2);
  let hd = fit(String(o.headline ?? ''), tw, u * (tall ? 9 : 6.6), 3, 800);
  const sub = fit(String(o.sub ?? ''), tw * 0.92, u * (tall ? 3.4 : 2.2), 3, 450);
  const bh = u * (tall ? 7.6 : 5.4);
  const under = (o.sub ? u * 2.2 + sub.rows.length * sub.size * 1.5 : 0) + (o.button ? u * 3 + bh : 0);
  const most = heroH * (tall ? 0.6 : 0.86) - under;
  for (let i = 0; i < 12 && hd.rows.length * hd.size * 1.1 > most; i++) hd = fit(String(o.headline ?? ''), tw, hd.size * 0.93, 3, 800);
  const textH = hd.rows.length * hd.size * 1.1 + under;
  if (tall) artAt(hy + u * 5 + textH, heroH - textH - u * 5);
  else artAt(hy, heroH);
  let ty = tall ? hy + u * 4 : hy + (heroH - textH) / 2;
  const s2 = show(0);
  ctx.save();
  ctx.globalAlpha *= s2;
  hd.rows.forEach((r, i) => uiText(ctx, r, x + m, ty + hd.size * 1.1 * (i + 0.5) + (1 - s2) * u * 3, hd.size, ink, 800));
  ctx.restore();
  ty += hd.rows.length * hd.size * 1.1;
  if (o.sub) {
    ty += u * 2.2;
    const s3 = show(1);
    ctx.save();
    ctx.globalAlpha *= s3;
    sub.rows.forEach((r, i) => uiText(ctx, r, x + m, ty + sub.size * 1.5 * (i + 0.5), sub.size, mix(ink, bg, 0.35), 450));
    ctx.restore();
    ty += sub.rows.length * sub.size * 1.5;
  }
  if (o.button) {
    ty += u * 3;
    const size = bh * 0.38;
    ctx.font = `650 ${size}px ${FONT}`;
    const bw = ctx.measureText(String(o.button)).width + bh * 1.3;
    const s4 = show(2);
    out.button = [x + m + bw / 2, ty + bh / 2 - sc];
    if (s4 > 0) {
      ctx.save();
      ctx.globalAlpha *= s4;
      uiButton(ctx, x + m + bw / 2, ty + bh / 2, bw, bh, o.button, { color: accent, hover: o.hover, press: o.press, light: true });
      ctx.restore();
    }
  }
  if (cards.length) {
    const n = Math.min(cards.length, 4);
    const gap = u * 2.4;
    const cw = (w - m * 2 - gap * (n - 1)) / n;
    const cy = y + top + heroH + u * 1.5;
    cards.slice(0, n).forEach((d, i) => {
      const [name, note, what] = (Array.isArray(d) ? d : [d]) as unknown[];
      const s5 = show(3 + i);
      const px = x + m + i * (cw + gap);
      out.cards.push([px + cw / 2, cy + ch / 2 - sc]);
      if (s5 <= 0) return;
      ctx.save();
      ctx.globalAlpha *= s5;
      ctx.translate(0, (1 - s5) * u * 4);
      ctx.save();
      ctx.shadowColor = alpha(ink, 0.18);
      ctx.shadowBlur = u * 2.4;
      ctx.shadowOffsetY = u * 0.8;
      rect(ctx, px, cy, cw, ch, inkOn(bg) === '#ffffff' ? mix(bg, '#ffffff', 0.08) : '#ffffff', u * 1.6);
      ctx.restore();
      const ih = ch * 0.62;
      inBox(ctx, px + u * 0.8, cy + u * 0.8, cw - u * 1.6, ih - u * 0.8, u * 1.1, (g: C, bx: number, byy: number, bw: number, bhh: number) => {
        g.fillStyle = mix(accent, bg, 0.72 - i * 0.05);
        g.fillRect(bx, byy, bw, bhh);
        drawThing(g, what ?? name, bx, byy, bw, bhh, t + i, accent);
      });
      const fs = Math.min(u * (tall ? 3.4 : 2.3), ch * 0.095);
      uiText(ctx, name, px + u * 1.8, cy + ih + (ch - ih) * 0.34, fs, ink, 700, 'left', cw - u * 3.4);
      if (note !== undefined) uiText(ctx, typeof note === 'number' ? note.toFixed(2) : note, px + u * 1.8, cy + ih + (ch - ih) * 0.68, fs * 0.86, accent, 650, 'left', cw - u * 7);
      circle(ctx, px + cw - u * 3, cy + ih + (ch - ih) * 0.55, u * 1.5, accent);
      icon(ctx, 'plus', px + cw - u * 3, cy + ih + (ch - ih) * 0.55, u * 1.8, { color: inkOn(accent), width: 2.6 });
      ctx.restore();
    });
  }
  ctx.translate(0, sc);
  ctx.fillStyle = bar;
  ctx.fillRect(x, y, w, top);
  ctx.fillStyle = alpha(ink, 0.1);
  ctx.fillRect(x, y + top, w, Math.max(1, u * 0.1));
  circle(ctx, x + m + u * 1.1, y + top / 2, u * 1.1, accent);
  uiText(ctx, o.name ?? '', x + m + u * 3, y + top / 2, u * (tall ? 2.9 : 2.2), barInk, 750);
  const menu = (Array.isArray(o.menu) ? o.menu : []) as unknown[];
  let mx = x + w - m;
  if (!tall) for (const it of [...menu].reverse()) mx -= uiText(ctx, it, mx, y + top / 2, u * 1.6, alpha(barInk, 0.85), 550, 'right') + u * 3;
  else for (let i = 0; i < 3; i++) rect(ctx, x + w - m - u * 4, y + top * (0.34 + i * 0.16), u * 4, u * 0.45, barInk, u * 0.2);
  ctx.restore();
  return out;
}
function statCard(ctx: C, x: number, y: number, w: number, h: number, o: Opts = {}) {
  const th = themeOf(o);
  const k = clamp(num(o.k, 1), 0, 1);
  if (k <= 0) return;
  const e = easeOut(k);
  ctx.save();
  ctx.globalAlpha *= Math.min(1, k * 2);
  ctx.translate(0, (1 - e) * h * 0.18);
  rect(ctx, x, y, w, h, th.dark ? mix(th.bg, '#ffffff', 0.045) : '#ffffff', h * 0.12, th.edge, Math.max(1, h * 0.008));
  const p = h * 0.14;
  const ic = o.icon && ICON[String(o.icon)];
  if (ic) {
    rect(ctx, x + w - p - h * 0.24, y + p, h * 0.24, h * 0.24, alpha(th.accent, 0.16), h * 0.07);
    icon(ctx, String(o.icon), x + w - p - h * 0.12, y + p + h * 0.12, h * 0.14, { color: th.accent, width: 2.3 });
  }
  uiText(ctx, o.label ?? '', x + p, y + p + h * 0.07, h * 0.115, th.soft, 550, 'left', w - p * 2 - (ic ? h * 0.3 : 0));
  const v = o.value;
  const shown = typeof v === 'number' ? `${o.prefix ?? ''}${fmtNum(v * e, Math.round(num(o.decimals, 0)))}${o.suffix ?? ''}` : String(v ?? '');
  uiText(ctx, shown, x + p, y + h * 0.45, h * 0.25, th.text, 750, 'left', w - p * 2);
  const line2 = (Array.isArray(o.spark) ? o.spark : []).map((q: unknown) => num(q, 0));
  if (line2.length > 1) {
    const lo = Math.min(...line2);
    const hi = Math.max(...line2);
    const pts = line2.map((q: number, i: number) => [x + p + ((w - p * 2) * i) / (line2.length - 1), y + h * 0.9 - ((q - lo) / Math.max(1e-6, hi - lo)) * h * 0.24]);
    ctx.save();
    ctx.beginPath();
    ctx.rect(x, y, p + (w - p * 2) * e + 2, h);
    ctx.clip();
    ctx.beginPath();
    pts.forEach((q: number[], i: number) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1])));
    ctx.strokeStyle = th.accent;
    ctx.lineWidth = h * 0.022;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.lineTo(x + w - p, y + h);
    ctx.lineTo(x + p, y + h);
    ctx.closePath();
    const g = ctx.createLinearGradient(0, y + h * 0.6, 0, y + h);
    g.addColorStop(0, alpha(th.accent, 0.3));
    g.addColorStop(1, alpha(th.accent, 0));
    ctx.fillStyle = g;
    ctx.fill();
    ctx.restore();
  } else if (o.note) uiText(ctx, o.note, x + p, y + h * 0.76, h * 0.105, th.accent, 600, 'left', w - p * 2);
  ctx.restore();
}
function listRows(ctx: C, x: number, y: number, w: number, rowH: number, rows: unknown, o: Opts = {}): P[] {
  const th = themeOf(o);
  const k = clamp(num(o.k, 1), 0, 1);
  const list = (Array.isArray(rows) ? rows : []) as unknown[];
  const out: P[] = [];
  list.forEach((q, i) => {
    const [name, note, done, ic] = (Array.isArray(q) ? q : [q]) as unknown[];
    const born = (i / Math.max(1, list.length)) * 0.6;
    const e = easeOut(seg(k, born, born + 0.4));
    const yy = y + i * rowH;
    const cy = yy + rowH * 0.44;
    const bx = x + rowH * 0.5;
    out.push([bx, cy]);
    if (e <= 0) return;
    ctx.save();
    ctx.globalAlpha *= e;
    ctx.translate((1 - e) * rowH * 0.5, 0);
    rect(ctx, x, yy, w, rowH * 0.88, th.dark ? mix(th.bg, '#ffffff', 0.045) : '#ffffff', rowH * 0.2, th.edge, Math.max(1, rowH * 0.014));
    const d = typeof done === 'boolean' ? (done ? 1 : 0) : clamp(num(done, -1), -1, 1);
    let tx = x + rowH * 0.36;
    if (d >= 0) {
      const R = rowH * 0.19;
      circle(ctx, bx, cy, R, d > 0 ? mix(th.bg, th.accent, clamp(d * 2, 0, 1)) : undefined, d > 0 ? th.accent : th.soft, rowH * 0.028);
      if (d > 0) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(bx - R, cy - R, R * 2 * clamp(d * 1.6 - 0.4, 0, 1), R * 2);
        ctx.clip();
        icon(ctx, 'check', bx, cy, R * 1.35, { color: inkOn(th.accent), width: 3.2 });
        ctx.restore();
      }
      tx = x + rowH * 0.92;
    } else if (ICON[String(ic ?? '')]) {
      icon(ctx, String(ic), bx, cy, rowH * 0.36, { color: th.accent, width: 2.1 });
      tx = x + rowH * 0.92;
    }
    const nw = note !== undefined && note !== null ? uiText(ctx, note, x + w - rowH * 0.34, cy, rowH * 0.235, th.soft, 550, 'right', w * 0.35) : 0;
    const size = rowH * 0.285;
    const c = d > 0 ? mix(th.text, th.soft, clamp(d, 0, 1)) : th.text;
    const lw = uiText(ctx, name, tx, cy, size, c, 600, 'left', x + w - rowH * 0.6 - nw - tx);
    if (d > 0) line(ctx, tx, cy, tx + lw * clamp(d * 1.4 - 0.4, 0, 1), cy, c, size * 0.08);
    ctx.restore();
  });
  return out;
}
function appLogo(ctx: C, cx: number, cy: number, size: number, o: Opts = {}) {
  const k = clamp(num(o.k, 1), 0, 1);
  if (k <= 0) return;
  const accent = isColor(o.color) ? String(o.color) : '#ff6a14';
  const name = String(o.name ?? '');
  const e = easeBack(seg(k, 0, 0.6));
  const s2 = easeOut(seg(k, 0.35, 1));
  ctx.save();
  ctx.font = `750 ${size * 0.62}px ${FONT}`;
  const tw = name ? ctx.measureText(name).width : 0;
  const gap = name ? size * 0.34 : 0;
  const under = o.stacked === true || (size + gap + tw) > ctx.canvas.width * 0.86;
  const x0 = under ? cx : cx - (gap + tw) / 2 * s2;
  halo(ctx, x0, cy, size * 2.6, accent, 0.42 * k);
  ctx.save();
  ctx.translate(x0, cy);
  ctx.scale(Math.max(0.01, e), Math.max(0.01, e));
  appTile(ctx, 0, 0, size, o, accent);
  ctx.restore();
  if (name && s2 > 0) {
    ctx.globalAlpha *= s2;
    const ink = isColor(o.textColor) ? String(o.textColor) : '#fbf7f1';
    if (under) uiText(ctx, name, cx, cy + size * 1.05, size * 0.5, ink, 750, 'center');
    else uiText(ctx, name, x0 + size / 2 + gap - (1 - s2) * size * 0.3, cy, size * 0.62, ink, 750);
  }
  ctx.restore();
}

export const KIT: Record<string, unknown> = {
  showroom, appFrame, chatApp, field, uiButton, mouse, typing, codePanel, webPage, statCard, listRows, appLogo, inside: inBox,
  shader,
  noise,
  ease, easeIn, easeOut, easeBack, bounce, elastic, lerp, clamp, seg, rand, pulse, scenes, fade, along, typewriter, fmtNum, compact, shade, mix, hsl,
  circle, ellipse, rect, line, arrow, polygon, star, heart, at, text: freeText, bubble,
  person, crowd, bird, fish,
  sky, ground, hills, mountains, sun, moon, cloud, tree, house, city, starfield, car, rocket, planet,
  burst, fireworks, confetti, rain, snow, sparkle, vignette,
  barChart, pieChart, lineChart, progressBar, PALETTE,
  key, camera, shots, character, toon, smoothPath, icon, badge, card, glass,
  title: line_, captions, counter, lowerThird, steps, callout, connector, split,
  appWindow, codeBlock, promptBox, cursor, notification, messages,
  laptop, phone, screen, podium, desk, plant, mic, plane, boat,
  stage, studio, room, gradient, blobs, water, spotlight, contact,
  grade, glow, rays, bokeh, particles, speedLines, shine, rgbaOf: alpha, fx,
  set, prop, animal, vehicle, building,
  product, robot, door, sofa, bed, chair, painting, rug, cabinet, flame, halo, beams, dust, steam, cumulus, backdrop, ridge, floor, cutaway, wall, pane, awning, signboard, flower, bush, rock, foliage, cup, lamp, shelf, table, ember,
};

const NAMED: [string[], (kind: string) => unknown][] = [
  [['flag', 'suitcase', 'briefcase', 'parachute', 'book', 'clipboard', 'money', 'trophy', 'clock', 'bottle', 'trash', 'pizza', 'mushroom', 'fence', 'mailbox', 'bench', 'campfire', 'hydrant', 'cone', 'umbrella', 'snowman', 'chest', 'gift', 'ball', 'guitar', 'cactus', 'palm', 'streetlight', 'coffee', 'flowers', 'sword', 'shield', 'wand', 'balloon', 'lantern', 'basket', 'crown'], (kind) => (ctx: C, x: number, y: number, size: number, o?: unknown) => prop(ctx, kind, x, y, size, typeof o === 'number' ? { t: o } : (o as Opts) ?? {})],
  [['sportscar', 'jeep', 'taxi', 'van', 'ambulance', 'bus', 'truck', 'pickup', 'firetruck', 'tractor', 'bike', 'motorbike', 'train', 'helicopter'], (kind) => (ctx: C, x: number, y: number, size: number, o?: unknown) => vehicle(ctx, kind, x, y, size, typeof o === 'number' ? { t: o } : (o as Opts) ?? {})],
  [[...Object.keys(BEASTS), ...Object.keys(BIRDS), ...SEA, ...CRITTERS, ...MAGIC], (kind) => (ctx: C, x: number, y: number, size: number, o?: unknown) => animal(ctx, kind, x, y, size, typeof o === 'number' ? { t: o } : (o as Opts) ?? {})],
  [['castle', 'lighthouse', 'windmill', 'barn', 'tent', 'igloo', 'skyscraper', 'church', 'school', 'hospital'], (kind) => (ctx: C, x: number, y: number, size: number, o?: unknown) => building(ctx, kind, x, y, size, typeof o === 'number' ? { t: o } : (o as Opts) ?? {})],
];
NAMED.push([PRODUCTS.filter((n) => !['bottle', 'pizza', 'book', 'box'].includes(n)), (kind) => (ctx: C, x: number, y: number, w: number, a?: unknown, b?: unknown) => product(ctx, kind, x, y, w, typeof a === 'number' ? a : num((a as Opts)?.t, 0), ((typeof a === 'object' ? a : b) as Opts) ?? {})]);
for (const [names, make] of NAMED) for (const n of names) if (!(n in KIT) && /^[a-z]+$/.test(n)) KIT[n] = make(n);

export const KIT_ICONS = Object.keys(ICON);
export const KIT_ANIMALS = [...Object.keys(BEASTS), ...Object.keys(BIRDS), ...SEA, ...CRITTERS, ...MAGIC, 'fish', 'kitten', 'puppy'];

export function wrapText(ctx: C, str: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of String(str ?? '').split('\n')) {
    let cur = '';
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = cur ? `${cur} ${w}` : w;
      if (cur && ctx.measureText(next).width > maxWidth) {
        out.push(cur);
        cur = w;
      } else cur = next;
    }
    out.push(cur);
  }
  return out;
}
