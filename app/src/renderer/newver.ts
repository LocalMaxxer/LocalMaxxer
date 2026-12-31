import { UpdateInfo } from './api.js';
import { h, icon } from './dom.js';
import { pixelCells } from './empty.js';
import { t } from './i18n.js';

interface Bit {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  bend: number;
  born: number;
  from: number;
  slot: number;
}

const FINE = 5;
const PER = 3;
const BLOCK = FINE * PER;
const GAP = 20;
const TIME = 0.75;
const HIT = 1.5;
const WAVE = 1.1;
const LATE = 1500;

type Rgb = [number, number, number];

const TILE: Rgb = [238, 106, 31];
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const glide = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;
const blend = (a: Rgb, b: Rgb, k: number): Rgb => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];
const paint = (c: Rgb, a: number) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a.toFixed(3)})`;

export function askUpdate(): Promise<UpdateInfo | null> {
  if (!navigator.onLine) return Promise.resolve(null);
  return window.lmx.updateCheck().then((u) => (u && !u.error && u.newer && u.latest ? u : null)).catch(() => null);
}

export function inTime<T>(ask: Promise<T | null>): Promise<T | null> {
  return new Promise((done) => {
    const end = (v: T | null) => {
      clearTimeout(timer);
      window.removeEventListener('pointerdown', busy, true);
      window.removeEventListener('keydown', busy, true);
      done(v);
    };
    const busy = () => end(null);
    const timer = setTimeout(busy, LATE);
    window.addEventListener('pointerdown', busy, true);
    window.addEventListener('keydown', busy, true);
    void ask.then(end);
  });
}

function stage(canvas: HTMLCanvasElement, text: string, spot: () => DOMRect, landed: () => void): () => void {
  const g = canvas.getContext('2d');
  if (!g || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    landed();
    if (!g) return () => undefined;
  }
  const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const { cells } = pixelCells(text);
  const sparks = Array.from({ length: 150 }, () => ({ way: Math.random() * Math.PI * 2, speed: 160 + 640 * Math.random() * Math.random(), size: 2 + Math.floor(Math.random() * 4), life: 0.4 + 0.5 * Math.random(), hot: Math.random() < 0.3, side: Math.random() - 0.5 }));
  let dust: Rgb = [141, 139, 133];
  let bits: Bit[] = [];
  let [w, hgt] = [0, 0];
  let on = true;
  let begun = 0;
  let hit = calm;

  const fit = () => {
    const r = window.devicePixelRatio || 1;
    [w, hgt] = [window.innerWidth, window.innerHeight];
    canvas.width = Math.round(w * r);
    canvas.height = Math.round(hgt * r);
    g!.setTransform(r, 0, 0, r, 0, 0);
    const n = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--muted').trim().replace('#', ''), 16);
    if (Number.isFinite(n)) dust = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const seed = () => {
    const place = (): [number, number] => [Math.round((Math.random() * w) / GAP) * GAP, Math.round((Math.random() * hgt) / GAP) * GAP];
    bits = cells.flatMap(([x, y]) => Array.from({ length: PER * PER }, (_, i): Bit => {
      const [sx, sy] = place();
      return { sx, sy, tx: x * BLOCK + (i % PER) * FINE, ty: y * BLOCK + Math.floor(i / PER) * FINE, bend: (Math.random() - 0.5) * 190, born: Math.random() * 0.25, from: 0.3 + 0.028 * x + 0.02 * y + 0.12 * Math.random(), slot: x + y };
    }));
  };

  const waves = (t: number, cx: number, cy: number) => {
    const far = Math.hypot(w, hgt) / 2;
    const first = clamp(t / WAVE);
    const rim = far * 1.25 * (1 - Math.pow(1 - first, 2.2));
    const fade = Math.pow(1 - first, 1.3);
    const soft = clamp((t - 0.7) / 1.2);
    for (let y = cy % GAP; y < hgt; y += GAP) {
      for (let x = cx % GAP; x < w; x += GAP) {
        const [dx, dy] = [x - cx, y - cy];
        const d = Math.hypot(dx, dy) || 1;
        let lit = calm ? 0 : Math.exp(-Math.pow((d - rim) / (34 + rim * 0.05), 2)) * fade;
        const u = ((t - 0.7) / 5.4) % 1;
        if (soft > 0) lit += 0.5 * soft * Math.exp(-Math.pow((d - 150 - far * u) / (36 + 50 * u), 2)) * Math.pow(1 - u, 1.3) * smooth(clamp(u / 0.12));
        if (lit < 0.03) continue;
        const size = 2 + 4 * lit;
        g!.fillStyle = paint(blend(TILE, [255, 214, 184], lit * lit), Math.min(1, lit));
        g!.fillRect(x + (dx / d) * 12 * lit - size / 2, y + (dy / d) * 12 * lit - size / 2, size, size);
      }
    }
  };

  const draw = (t: number) => {
    g!.clearRect(0, 0, w, hgt);
    const r = spot();
    const [cx, cy] = [r.left + r.width / 2, r.top + r.height / 2];
    const after = t - HIT;
    if (after > 0 || calm) waves(calm ? 2.6 : after, cx, cy);
    if (after > 0 && !calm) {
      const glow = 0.4 * Math.exp(-4 * after);
      if (glow > 0.01) {
        const halo = g!.createRadialGradient(cx, cy, 0, cx, cy, 340);
        halo.addColorStop(0, paint(TILE, glow));
        halo.addColorStop(1, paint(TILE, 0));
        g!.fillStyle = halo;
        g!.fillRect(cx - 340, cy - 340, 680, 680);
      }
      for (const s of sparks) {
        const age = after / s.life;
        if (age >= 1) continue;
        const d = 24 + (s.speed * (1 - Math.exp(-4 * after))) / 2.4;
        g!.fillStyle = paint(s.hot ? blend([255, 240, 226], TILE, age) : TILE, 1 - age * age);
        g!.fillRect(Math.round(cx + s.side * r.width + Math.cos(s.way) * d), Math.round(cy + Math.sin(s.way) * d + 70 * after * after), s.size, s.size);
      }
    }
    const kick = after > 0 && !calm ? 1 + 0.2 * Math.exp(-7 * after) * Math.sin(17 * after + 0.35) : 1;
    const heat = after > 0 && !calm ? 0.95 * Math.exp(-8 * after) : 0;
    const sweep = after > 0.9 ? -8 + 46 * (((after - 0.9) / 3.6) % 1) : -99;
    for (const b of bits) {
      const [gx, gy] = [cx + (b.tx - r.width / 2) * kick, cy + (b.ty - r.height / 2) * kick];
      const k = calm ? 1 : glide(clamp((t - b.from) / TIME));
      if (!calm && t < b.born) continue;
      const arc = Math.sin(Math.PI * k) * b.bend;
      const shine = 0.5 * Math.exp(-Math.pow((b.slot - sweep) / 2.2, 2));
      const goal = blend(blend(TILE, [255, 236, 220], shine), [255, 246, 238], heat);
      const gapless = smooth(clamp((t - b.from - TIME) / 0.2));
      const last = b.tx % BLOCK === BLOCK - FINE ? 2 : 0;
      const low = b.ty % BLOCK === BLOCK - FINE ? 2 : 0;
      const size = mix(3, FINE, k) * (k === 1 ? kick : 1);
      g!.fillStyle = paint(blend(dust, goal, smooth(clamp(k * 1.4))), (calm ? 1 : clamp((t - b.born) / 0.2)) * mix(0.45, 1, k));
      g!.fillRect(mix(b.sx, gx, k) + arc * 0.5, mix(b.sy, gy, k) - arc, size - last * gapless + (last ? 0 : 0.4 * gapless), size - low * gapless + (low ? 0 : 0.4 * gapless));
    }
  };

  const frame = (now: number) => {
    if (!on) return;
    begun ||= now;
    const t = (now - begun) / 1000;
    if (t >= HIT && !hit) {
      hit = true;
      landed();
    }
    if (!document.hidden) draw(t);
    requestAnimationFrame(frame);
  };
  const again = () => {
    fit();
    if (calm) draw(9);
  };
  fit();
  seed();
  window.addEventListener('resize', again);
  if (calm) draw(9);
  else requestAnimationFrame(frame);
  return () => {
    on = false;
    window.removeEventListener('resize', again);
  };
}

export function showNewVersion(u: UpdateInfo): Promise<boolean> {
  return new Promise((done) => {
    const text = u.latest ?? '';
    const size = pixelCells(text);
    const canvas = h('canvas', { class: 'nv-field', 'aria-hidden': 'true' }) as HTMLCanvasElement;
    const num = h('div', { class: 'nv-num' });
    num.style.width = `${size.width * BLOCK}px`;
    num.style.height = `${5 * BLOCK}px`;
    let stop: () => void = () => undefined;
    let shut = false;
    const close = (go: boolean) => {
      if (shut) return;
      shut = true;
      window.removeEventListener('keydown', keys, true);
      page.classList.add('off');
      setTimeout(() => {
        stop();
        page.remove();
      }, 320);
      done(go);
    };
    const keys = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close(false);
    };
    const page = h('div', { class: 'nv', role: 'dialog', tabindex: '-1', 'aria-modal': 'true', 'aria-label': t('New update available, version {version}', { version: text }) },
      canvas,
      h('div', { class: 'nv-in' },
        h('div', { class: 'nv-title' }, 'New update available'),
        num,
        h('div', { class: 'nv-from' }, t('You have {current}', { current: u.current })),
        h('div', { class: 'nv-btns' },
          h('button', { class: 'btn btn-primary btn-lg', type: 'button', onclick: () => close(true) }, icon('download', 16), 'Update'),
          h('button', { class: 'btn btn-ghost btn-lg', type: 'button', onclick: () => close(false) }, 'Continue'))));
    document.body.append(page);
    window.addEventListener('keydown', keys, true);
    page.focus({ preventScroll: true });
    stop = stage(canvas, text, () => num.getBoundingClientRect(), () => page.classList.add('hit'));
  });
}
