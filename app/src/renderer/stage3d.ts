export type V3 = [number, number, number];
export type M4 = Float32Array;

export const clamp = (v: number, a = 0, b = 1): number => Math.min(b, Math.max(a, v));
export const mix = (a: number, b: number, t: number): number => a + (b - a) * t;
export const span = (t: number, a: number, b: number): number => clamp((t - a) / (b - a));
export const smooth = (t: number): number => t * t * (3 - 2 * t);
export const outCubic = (t: number): number => 1 - (1 - t) ** 3;
export const outBack = (t: number): number => 1 + 2.7 * (t - 1) ** 3 + 1.7 * (t - 1) ** 2;

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const unit = (a: V3): V3 => {
  const l = Math.hypot(...a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};

function mul(a: M4, b: M4): M4 {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
export const at = (...list: M4[]): M4 => list.reduce(mul);
export const move = (x: number, y: number, z: number): M4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
export const size = (x: number, y = x, z = x): M4 => new Float32Array([x, 0, 0, 0, 0, y, 0, 0, 0, 0, z, 0, 0, 0, 0, 1]);
export const slant = (k: number): M4 => new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, k, 1, 0, 0, 0, 0, 1]);
export function turn(axis: 'x' | 'y' | 'z', r: number): M4 {
  const [c, s] = [Math.cos(r), Math.sin(r)];
  if (axis === 'x') return new Float32Array([1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1]);
  if (axis === 'y') return new Float32Array([c, 0, -s, 0, 0, 1, 0, 0, s, 0, c, 0, 0, 0, 0, 1]);
  return new Float32Array([c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
}
export function limb(a: V3, b: V3, r: number): M4 {
  const d = sub(b, a);
  const y = unit(d);
  const x = unit(cross(y, Math.abs(y[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
  const z = cross(x, y);
  return new Float32Array([x[0] * r, x[1] * r, x[2] * r, 0, d[0], d[1], d[2], 0, z[0] * r, z[1] * r, z[2] * r, 0, a[0], a[1], a[2], 1]);
}
export const spot = (m: M4, p: V3): V3 => [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];

function lens(fov: number, aspect: number, near: number, far: number): M4 {
  const f = 1 / Math.tan(fov / 2);
  return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0]);
}
const flat = (r: number, near: number, far: number): M4 => new Float32Array([1 / r, 0, 0, 0, 0, 1 / r, 0, 0, 0, 0, -2 / (far - near), 0, 0, 0, -(far + near) / (far - near), 1]);
function look(eye: V3, to: V3, up: V3 = [0, 1, 0]): M4 {
  const z = unit(sub(eye, to));
  const x = unit(cross(up, z));
  const y = cross(z, x);
  return new Float32Array([x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1]);
}

interface Shape {
  pos: number[];
  nor: number[];
  uv: number[];
  idx: number[];
}
export interface Mesh {
  vao: WebGLVertexArrayObject;
  count: number;
}

export function round(points: [number, number, number?][], steps = 7): [number, number][] {
  const out: [number, number][] = [];
  points.forEach(([x, y, r = 0], i) => {
    const [a, b] = [points[i - 1], points[i + 1]];
    if (!r || !a || !b) {
      out.push([x, y]);
      return;
    }
    const pull = (p: [number, number, number?]): [number, number] => {
      const l = Math.hypot(p[0] - x, p[1] - y) || 1;
      const k = Math.min(r, l / 2) / l;
      return [x + (p[0] - x) * k, y + (p[1] - y) * k];
    };
    const [p, q] = [pull(a), pull(b)];
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      out.push([(1 - t) ** 2 * p[0] + 2 * t * (1 - t) * x + t * t * q[0], (1 - t) ** 2 * p[1] + 2 * t * (1 - t) * y + t * t * q[1]]);
    }
  });
  return out;
}

export function lathe(line: [number, number][], seg = 72): Shape {
  const s: Shape = { pos: [], nor: [], uv: [], idx: [] };
  const norm = line.slice(1).map(([x, y], i): [number, number] => {
    const [dx, dy] = [x - line[i][0], y - line[i][1]];
    const l = Math.hypot(dx, dy) || 1;
    return [dy / l, -dx / l];
  });
  const blend = (a: [number, number] | undefined, own: [number, number]): [number, number] => {
    if (!a || a[0] * own[0] + a[1] * own[1] < 0.8) return own;
    const l = Math.hypot(a[0] + own[0], a[1] + own[1]) || 1;
    return [(a[0] + own[0]) / l, (a[1] + own[1]) / l];
  };
  norm.forEach((n, i) => {
    const first = s.pos.length / 3;
    [[line[i], blend(norm[i - 1], n)], [line[i + 1], blend(norm[i + 1], n)]].forEach(([p, m], k) => {
      for (let j = 0; j <= seg; j++) {
        const a = (j / seg) * Math.PI * 2;
        s.pos.push(p[0] * Math.cos(a), p[1], p[0] * Math.sin(a));
        s.nor.push(m[0] * Math.cos(a), m[1], m[0] * Math.sin(a));
        s.uv.push(j / seg, (i + k) / norm.length);
      }
    });
    for (let j = 0; j < seg; j++) {
      const [a, b] = [first + j, first + seg + 1 + j];
      s.idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  });
  return s;
}

export const ball = (seg = 48): Shape => lathe(Array.from({ length: 33 }, (_, i): [number, number] => {
  const a = -Math.PI / 2 + (i / 32) * Math.PI;
  return [Math.max(0, Math.cos(a)), Math.sin(a)];
}), seg);

export function pillow(r: number, h: number, e: number): [number, number][] {
  return Array.from({ length: 40 }, (_, i) => {
    const a = (i / 39) * (Math.PI / 2);
    return [r * Math.max(0, Math.cos(a)) ** e, h * Math.sin(a) ** e];
  });
}

export function ring(r: number, tube: number, seg = 96): Shape {
  return lathe(Array.from({ length: 21 }, (_, i): [number, number] => {
    const a = -Math.PI + (i / 20) * Math.PI * 2;
    return [r + tube * Math.cos(a), tube * Math.sin(a)];
  }), seg);
}

export function block(w: number, hh: number, d: number, r: number): Shape {
  const s: Shape = { pos: [], nor: [], uv: [], idx: [] };
  const half: V3 = [w / 2, hh / 2, d / 2];
  const cuts = (h: number) => [0, 0.25, 0.5, 0.75, 1].map((k) => -h + r * k).concat([0, 0.25, 0.5, 0.75, 1].map((k) => h - r + r * k));
  for (const [n, u, v, sign] of [[0, 1, 2, 1], [0, 2, 1, -1], [1, 2, 0, 1], [1, 0, 2, -1], [2, 0, 1, 1], [2, 1, 0, -1]]) {
    const first = s.pos.length / 3;
    const [us, vs] = [cuts(half[u]), cuts(half[v])];
    for (const b of vs) for (const a of us) {
      const p: V3 = [0, 0, 0];
      p[n] = half[n] * sign;
      p[u] = a;
      p[v] = b;
      const core = p.map((x, i) => clamp(x, -(half[i] - r), half[i] - r)) as V3;
      const m = unit(sub(p, core));
      s.pos.push(core[0] + m[0] * r, core[1] + m[1] * r, core[2] + m[2] * r);
      s.nor.push(...m);
      s.uv.push(a / w + 0.5, b / hh + 0.5);
    }
    for (let j = 0; j < vs.length - 1; j++) for (let i = 0; i < us.length - 1; i++) {
      const k = first + j * us.length + i;
      s.idx.push(k, k + 1, k + us.length, k + 1, k + us.length + 1, k + us.length);
    }
  }
  return s;
}

export function tile(w: number, corner: number, d: number, bevel: number, steps = 14): Shape {
  const s: Shape = { pos: [], nor: [], uv: [], idx: [] };
  const h = w / 2 - corner;
  const rim = [[1, 1], [-1, 1], [-1, -1], [1, -1]].flatMap(([x, y], k) => Array.from({ length: steps + 1 }, (_, i) => {
    const a = (k + i / steps) * (Math.PI / 2);
    return [x * h, y * h, Math.cos(a), Math.sin(a)];
  }));
  const n = rim.length;
  const row = (inset: number, z: number, out1: number, up: number) => rim.forEach(([x, y, c, q]) => {
    s.pos.push(x + c * (corner - inset), y + q * (corner - inset), z);
    s.nor.push(c * out1, q * out1, up);
    s.uv.push(0.5, 0.5);
  });
  const cuts = Array.from({ length: 8 }, (_, i) => (1 - i / 7) * (Math.PI / 2));
  for (const a of cuts) row(bevel * (1 - Math.cos(a)), d / 2 - bevel + bevel * Math.sin(a), Math.cos(a), Math.sin(a));
  for (const a of [...cuts].reverse()) row(bevel * (1 - Math.cos(a)), -(d / 2 - bevel + bevel * Math.sin(a)), Math.cos(a), -Math.sin(a));
  for (let r = 0; r < 15; r++) for (let i = 0; i < n; i++) {
    const [a, b] = [r * n + i, r * n + ((i + 1) % n)];
    s.idx.push(a, a + n, b, b, a + n, b + n);
  }
  for (const [z, up] of [[d / 2, 1], [-d / 2, -1]]) {
    const first = s.pos.length / 3;
    s.pos.push(0, 0, z);
    s.nor.push(0, 0, up);
    s.uv.push(0.5, 0.5);
    rim.forEach(([x, y, c, q]) => {
      s.pos.push(x + c * (corner - bevel), y + q * (corner - bevel), z);
      s.nor.push(0, 0, up);
      s.uv.push(0.5, 0.5);
    });
    for (let i = 0; i < n; i++) s.idx.push(first, first + 1 + i, first + 1 + ((i + 1) % n));
  }
  return s;
}

export function tube(path: (u: number) => V3, n: number, r: number, seg = 20): Shape {
  const s: Shape = { pos: [], nor: [], uv: [], idx: [] };
  let side: V3 = [0, 0, 1];
  for (let i = 0; i <= n; i++) {
    const u = i / n;
    const [p, dir] = [path(u), unit(sub(path(u + 0.0005), path(u - 0.0005)))];
    side = unit(sub(side, dir.map((x) => x * dot(side, dir)) as V3));
    const other = cross(dir, side);
    for (let j = 0; j <= seg; j++) {
      const a = (j / seg) * Math.PI * 2;
      const m = [0, 1, 2].map((k) => side[k] * Math.cos(a) + other[k] * Math.sin(a)) as V3;
      s.pos.push(p[0] + m[0] * r, p[1] + m[1] * r, p[2] + m[2] * r);
      s.nor.push(...m);
      s.uv.push(u, j / seg);
    }
    if (i < n) for (let j = 0; j < seg; j++) {
      const k = i * (seg + 1) + j;
      s.idx.push(k, k + 1, k + seg + 1, k + 1, k + seg + 2, k + seg + 1);
    }
  }
  return s;
}

export function coil(n = 420, seg = 12): Shape {
  const s: Shape = { pos: [], nor: [], uv: [], idx: [] };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= seg; j++) {
    const a = (j / seg) * Math.PI * 2;
    s.pos.push(Math.cos(a), Math.sin(a), 0);
    s.nor.push(Math.cos(a), Math.sin(a), 0);
    s.uv.push(i / n, j / seg);
    if (i < n && j < seg) {
      const k = i * (seg + 1) + j;
      s.idx.push(k, k + 1, k + seg + 1, k + 1, k + seg + 2, k + seg + 1);
    }
  }
  return s;
}

export const sheet = (): Shape => ({ pos: [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], nor: [0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1], uv: [0, 0, 1, 0, 1, 1, 0, 1], idx: [0, 1, 2, 0, 2, 3] });

const VERT = `#version 300 es
in vec3 aP; in vec3 aN; in vec2 aT;
uniform mat4 uM, uVP, uSM; uniform mat3 uN; uniform vec3 uCoil; uniform vec4 uArc;
out vec3 vP, vN, vL, vK, vS; out vec2 vT;
void main() {
  vec3 p = aP, n = aN;
  if (uArc.z > 0.0) {
    float a = mix(uArc.x, uArc.y, aT.x);
    vec3 out1 = normalize(vec3(sin(a) / uArc.z, cos(a) / uArc.w, 0.0));
    n = normalize(out1 * aN.x + vec3(0.0, 0.0, aN.y));
    p = vec3(uArc.z * sin(a), uArc.w * cos(a), 0.0) + n * uCoil.z;
  } else if (uCoil.x > 0.0) {
    float a = aT.x * uCoil.x * 6.2831853;
    vec3 out1 = vec3(cos(a), 0.0, sin(a));
    float r = mix(0.3, uCoil.y, pow(aT.x, 0.9));
    n = normalize(out1 * aN.x + vec3(0.0, aN.y, 0.0));
    p = out1 * r + n * uCoil.z;
  }
  vec4 w = uM * vec4(p, 1.0);
  vP = w.xyz; vN = uN * n; vL = p; vK = n; vT = aT;
  vS = (uSM * vec4(w.xyz + normalize(vN) * 0.02, 1.0)).xyz * 0.5 + 0.5;
  gl_Position = uVP * w;
}`;

const FRAG = `#version 300 es
precision highp float; precision highp sampler2DShadow;
in vec3 vP, vN, vL, vK, vS; in vec2 vT;
uniform vec3 uEye, uColor, uSun, uRun; uniform vec4 uMat, uBox; uniform float uFade, uDay, uCut; uniform int uKind, uSide;
uniform sampler2D uTex; uniform sampler2DShadow uShade;
out vec4 o;
float slab(vec2 p, vec2 b, float s) { vec2 d = smoothstep(b + s, b - s, abs(p)); return d.x * d.y; }
vec3 room(vec3 d, float r) {
  float k = mix(0.03, 0.8, r);
  vec3 c = mix(mix(vec3(0.03, 0.028, 0.026), vec3(0.22, 0.21, 0.2), smoothstep(-0.5, 1.0, d.y)), mix(vec3(0.16), vec3(0.42), smoothstep(-0.6, 0.6, d.y)), uDay * 0.75);
  float dim = mix(1.0, 0.4, r);
  if (d.y > 0.02) c += vec3(1.0, 0.98, 0.95) * 7.0 * dim * slab(d.xz / d.y - vec2(-0.25, 0.35), vec2(0.85, 0.42), k) * smoothstep(0.02, 0.3, d.y);
  if (d.x < -0.04) c += vec3(3.4) * dim * slab(d.zy / -d.x - vec2(0.35, 0.55), vec2(0.2, 1.0), k) * smoothstep(0.04, 0.3, -d.x);
  if (d.x > 0.04) c += vec3(1.0, 0.36, 0.07) * 3.2 * dim * slab(d.zy / d.x - vec2(-0.2, 0.4), vec2(0.22, 0.9), k) * smoothstep(0.04, 0.3, d.x);
  return c;
}
float lit() {
  if (any(lessThan(vS, vec3(0.0))) || any(greaterThan(vS, vec3(1.0)))) return 1.0;
  float s = 0.0;
  for (int y = -2; y <= 2; y++) for (int x = -2; x <= 2; x++) s += texture(uShade, vec3(vS.xy + vec2(x, y) * 0.0016, vS.z - 0.0012));
  return s / 25.0;
}
void main() {
  if (vT.x > uCut) discard;
  if (uKind == 1) {
    float far = smoothstep(uBox.z, uBox.z * 0.2, length((vP.xz - uBox.xy) * vec2(1.0, uBox.w)));
    float dark = (1.0 - lit()) * mix(0.62, 0.3, uDay) * far;
    float pool = (1.0 - uDay) * 0.06 * far * far * (1.0 - dark) * uRun.x;
    o = vec4(vec3(pool), max(dark, pool)) * uFade;
    return;
  }
  if (uKind == 2) {
    float r = length(vT * 2.0 - 1.0);
    vec3 tint = pow(uColor, vec3(1.0 / 2.2));
    if (uBox.y > 0.0) {
      float s = smoothstep(1.0, 0.1, r);
      o = vec4(tint * mix(mix(0.62, 0.9, uDay), 1.0, smoothstep(0.1, 0.8, vT.y)) * s, s) * uFade;
      return;
    }
    float a = uBox.x > 0.0 ? smoothstep(uBox.x, 0.0, abs(r - 0.86)) : pow(clamp(1.0 - r, 0.0, 1.0), 2.2);
    o = vec4(tint * a, a * uDay) * uFade;
    return;
  }
  vec3 n = normalize(vN), v = normalize(uEye - vP);
  if (dot(n, v) < 0.0 && uKind == 3) n = -n;
  vec3 base = uColor;
  if (uSide > 0) {
    vec2 q = uSide == 1 ? vec2(vL.x, -vL.z) : vL.xy;
    float face = uSide == 1 ? vK.y : vK.z;
    vec2 t = (q - uBox.xy) / uBox.zw * 0.5 + 0.5;
    if (face > 0.25 && all(greaterThan(t, vec2(0.0))) && all(lessThan(t, vec2(1.0)))) { vec4 c = texture(uTex, t); base = mix(base, c.rgb / max(c.a, 0.001), c.a); }
  }
  vec3 bend = fwidth(normalize(vN));
  float curve = dot(bend, bend);
  float metal = uMat.x, rough = min(1.0, sqrt(uMat.y * uMat.y + min(curve * 0.9, 0.5))), coat = uMat.z * (1.0 - smoothstep(0.04, 0.5, curve));
  float nv = clamp(dot(n, v), 0.001, 1.0), sh = lit();
  vec3 l = normalize(uSun), hv = normalize(l + v), rf = reflect(-v, n);
  float nl = max(dot(n, l), 0.0), nh = max(dot(n, hv), 0.0), a2 = pow(rough, 4.0) + 0.0004;
  float d = a2 / (3.14159 * pow(nh * nh * (a2 - 1.0) + 1.0, 2.0));
  vec3 f0 = mix(vec3(0.045), base, metal), fr = f0 + (max(vec3(1.0 - rough), f0) - f0) * pow(1.0 - nv, 5.0);
  vec3 sky = mix(mix(vec3(0.16, 0.13, 0.11), vec3(0.62, 0.6, 0.58), n.y * 0.5 + 0.5), mix(vec3(0.8), vec3(1.5), n.y * 0.5 + 0.5), uDay);
  vec3 c = base * (1.0 - metal) * (sky * mix(0.75, 1.0, sh) + nl * sh * vec3(1.28, 1.24, 1.18));
  c += fr * room(rf, rough) * mix(0.55, 1.0, sh) + fr * min(d, 8.0) * nl * sh * 0.5;
  float fc = (0.045 + 0.955 * pow(1.0 - nv, 5.0)) * coat;
  c = c * (1.0 - fc) + room(rf, 0.03 + min(curve, 0.5)) * fc;
  float wave = pow(max(0.0, 0.5 + 0.5 * cos((vT.x * uRun.y - uRun.z) * 6.2831853)), 34.0) * uRun.x;
  c += base * uMat.w + mix(base, vec3(1.0, 0.85, 0.65), 0.6) * wave * 2.4;
  c = 1.0 - exp(-c * 1.18);
  c = pow(c, vec3(1.0 / 2.2));
  o = vec4(c, 1.0) * uFade;
}`;

const DEEP = `#version 300 es
precision highp float; in vec2 vT; uniform float uCut; out vec4 o; void main() { if (vT.x > uCut) discard; o = vec4(1.0); }`;

export interface Skin {
  color: V3;
  metal?: number;
  rough?: number;
  coat?: number;
  glow?: number;
  fade?: number;
  tex?: WebGLTexture;
  side?: 1 | 2;
  box?: [number, number, number, number];
  run?: V3;
  cut?: number;
  coil?: V3;
  arc?: [number, number, number, number];
  kind?: 0 | 1 | 2 | 3;
  still?: boolean;
}
interface Job {
  mesh: Mesh;
  m: M4;
  skin: Skin;
}
export interface Shot {
  eye: V3;
  to: V3;
  fov: number;
  reach?: number;
  roll?: number;
}

export const paint = (hex: string): V3 => [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2) as V3;

const SHADE = 1536;
const SUN: V3 = [-0.42, 1, 0.62];

export class Stage3D {
  readonly gl: WebGL2RenderingContext;
  day = false;
  view: [number, number, number, number] | null = null;
  private jobs: Job[] = [];
  private main: WebGLProgram;
  private deep: WebGLProgram;
  private spots = new Map<string, WebGLUniformLocation | null>();
  private shade: WebGLTexture;
  private pit: WebGLFramebuffer;
  private shot: Shot = { eye: [0, 1, 5], to: [0, 0, 0], fov: 0.6 };
  private vp: M4 = move(0, 0, 0);
  readonly sheet: Mesh;

  static start(canvas: HTMLCanvasElement, shade = SHADE): Stage3D | null {
    try {
      const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, premultipliedAlpha: true, powerPreference: 'low-power' });
      return gl ? new Stage3D(canvas, gl, shade) : null;
    } catch {
      return null;
    }
  }

  private constructor(readonly canvas: HTMLCanvasElement, gl: WebGL2RenderingContext, private readonly dim: number) {
    this.gl = gl;
    this.main = this.link(VERT, FRAG);
    this.deep = this.link(VERT, DEEP);
    this.shade = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, this.shade);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, dim, dim);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE], [gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE], [gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    this.pit = gl.createFramebuffer()!;
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pit);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shade, 0);
    gl.drawBuffers([gl.NONE]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.sheet = this.mesh(sheet());
  }

  private link(vert: string, frag: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, text] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, text);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      gl.attachShader(p, s);
    }
    ['aP', 'aN', 'aT'].forEach((n, i) => gl.bindAttribLocation(p, i, n));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'program');
    return p;
  }

  mesh(s: Shape): Mesh {
    const gl = this.gl;
    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    [[s.pos, 3], [s.nor, 3], [s.uv, 2]].forEach(([list, n], i) => {
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(list as number[]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, n as number, gl.FLOAT, false, 0, 0);
    });
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(s.idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, count: s.idx.length };
  }

  label(w: number, h: number, draw: (c: CanvasRenderingContext2D) => void): WebGLTexture {
    const gl = this.gl;
    const pic = document.createElement('canvas');
    [pic.width, pic.height] = [w, h];
    draw(pic.getContext('2d')!);
    const t = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.SRGB8_ALPHA8, gl.RGBA, gl.UNSIGNED_BYTE, pic);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const sharp = gl.getExtension('EXT_texture_filter_anisotropic');
    if (sharp) gl.texParameterf(gl.TEXTURE_2D, sharp.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    return t;
  }

  fit(w: number, h: number, dpr: number): void {
    const [a, b] = [Math.max(2, Math.round(w * dpr)), Math.max(2, Math.round(h * dpr))];
    if (this.canvas.width !== a || this.canvas.height !== b) [this.canvas.width, this.canvas.height] = [a, b];
  }

  aim(shot: Shot): void {
    this.jobs = [];
    this.shot = shot;
    const up: V3 = [Math.sin(shot.roll ?? 0), Math.cos(shot.roll ?? 0), 0];
    this.vp = mul(lens(shot.fov, this.view ? this.view[2] / this.view[3] : this.canvas.width / this.canvas.height, 0.1, 120), look(shot.eye, shot.to, up));
  }

  add(mesh: Mesh, m: M4, skin: Skin): void {
    this.jobs.push({ mesh, m, skin });
  }

  floor(x: number, z: number, r: number, squash: number, y = 0, pool = 1): void {
    this.add(this.sheet, at(move(x, y, z), turn('x', -Math.PI / 2), size(r * 1.4)), { color: [0, 0, 0], kind: 1, box: [x, z, r, squash], run: [pool, 1, 0], still: true });
  }

  shine(p: V3, r: number, color: V3, fade: number, edge = 0, cloud = 0): void {
    const z = unit(sub(this.shot.eye, p));
    const x = unit(cross([0, 1, 0], z));
    const y = cross(z, x);
    this.add(this.sheet, new Float32Array([x[0] * r, x[1] * r, x[2] * r, 0, y[0] * r, y[1] * r, y[2] * r, 0, z[0], z[1], z[2], 0, p[0], p[1], p[2], 1]), { color, kind: 2, fade, box: [edge, cloud, 1, 1], still: true });
  }

  seen(p: V3): [number, number] {
    const m = this.vp;
    const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
    return [((m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12]) / w) * 0.5 + 0.5, 0.5 - ((m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13]) / w) * 0.5];
  }

  private where(p: WebGLProgram, n: string): WebGLUniformLocation | null {
    const key = (p === this.main ? 'm' : 'd') + n;
    if (!this.spots.has(key)) this.spots.set(key, this.gl.getUniformLocation(p, n));
    return this.spots.get(key) ?? null;
  }

  private send(p: WebGLProgram, j: Job): void {
    const gl = this.gl;
    const { m, skin } = j;
    const [a, b, c]: V3[] = [[m[0], m[1], m[2]], [m[4], m[5], m[6]], [m[8], m[9], m[10]]];
    gl.uniformMatrix4fv(this.where(p, 'uM'), false, m);
    gl.uniformMatrix3fv(this.where(p, 'uN'), false, new Float32Array([...cross(b, c), ...cross(c, a), ...cross(a, b)]));
    gl.uniform3fv(this.where(p, 'uCoil'), skin.coil ?? [0, 0, 0]);
    gl.uniform4fv(this.where(p, 'uArc'), skin.arc ?? [0, 0, 0, 0]);
    gl.uniform1f(this.where(p, 'uCut'), skin.cut ?? 2);
    if (p === this.main) {
      gl.uniform3fv(this.where(p, 'uColor'), skin.color);
      gl.uniform4f(this.where(p, 'uMat'), skin.metal ?? 0, skin.rough ?? 0.5, skin.coat ?? 0, skin.glow ?? 0);
      gl.uniform4fv(this.where(p, 'uBox'), skin.box ?? [0, 0, 1, 1]);
      gl.uniform3fv(this.where(p, 'uRun'), skin.run ?? [0, 1, 0]);
      gl.uniform1f(this.where(p, 'uFade'), skin.fade ?? 1);
      gl.uniform1i(this.where(p, 'uKind'), skin.kind ?? 0);
      gl.uniform1i(this.where(p, 'uSide'), skin.tex ? skin.side ?? 1 : 0);
      if (skin.tex) {
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, skin.tex);
      }
    }
    gl.bindVertexArray(j.mesh.vao);
    gl.drawElements(gl.TRIANGLES, j.mesh.count, gl.UNSIGNED_INT, 0);
  }

  render(): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const { to, reach = 4 } = this.shot;
    const sun = unit(SUN);
    const cast = mul(flat(reach, 0.1, 40), look([to[0] + sun[0] * 18, to[1] + sun[1] * 18, to[2] + sun[2] * 18], to));
    gl.enable(gl.DEPTH_TEST);
    gl.depthMask(true);
    gl.disable(gl.BLEND);
    gl.useProgram(this.deep);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pit);
    gl.viewport(0, 0, this.dim, this.dim);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL);
    gl.polygonOffset(1.5, 3);
    gl.uniformMatrix4fv(this.where(this.deep, 'uVP'), false, cast);
    for (const j of this.jobs) if (!j.skin.still && (j.skin.fade ?? 1) > 0.5) this.send(this.deep, j);
    gl.disable(gl.POLYGON_OFFSET_FILL);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const box = this.view ?? [0, 0, this.canvas.width, this.canvas.height];
    gl.viewport(box[0], box[1], box[2], box[3]);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(box[0], box[1], box[2], box[3]);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    const p = this.main;
    gl.useProgram(p);
    gl.uniform1i(this.where(p, 'uTex'), 0);
    gl.uniform1i(this.where(p, 'uShade'), 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.shade);
    gl.uniformMatrix4fv(this.where(p, 'uVP'), false, this.vp);
    gl.uniformMatrix4fv(this.where(p, 'uSM'), false, cast);
    gl.uniform3fv(this.where(p, 'uEye'), this.shot.eye);
    gl.uniform3fv(this.where(p, 'uSun'), sun);
    gl.uniform1f(this.where(p, 'uDay'), this.day ? 1 : 0);
    const clear = (j: Job) => (j.skin.kind ?? 0) === 0 && (j.skin.fade ?? 1) >= 1;
    for (const j of this.jobs) if (clear(j)) this.send(p, j);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.depthMask(false);
    for (const j of this.jobs) if (!clear(j)) this.send(p, j);
    gl.depthMask(true);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
  }

  end(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext();
  }
}
