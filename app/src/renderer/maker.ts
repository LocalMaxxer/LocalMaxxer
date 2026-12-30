import { h, icon } from './dom.js';

const SIDE = 72;
const made = new Map<string, Promise<string | null>>();

function shapeOf(img: HTMLImageElement): string | null {
  const c = document.createElement('canvas');
  c.width = SIDE;
  c.height = SIDE;
  const g = c.getContext('2d', { willReadFrequently: true });
  if (!g) return null;
  g.drawImage(img, 0, 0, SIDE, SIDE);
  const d = g.getImageData(0, 0, SIDE, SIDE);
  const p = d.data;
  const at = (x: number, y: number) => (y * SIDE + x) * 4;
  const edge = [at(5, 5), at(SIDE - 6, 5), at(5, SIDE - 6), at(SIDE - 6, SIDE - 6), at(SIDE >> 1, 3), at(3, SIDE >> 1), at(SIDE - 4, SIDE >> 1), at(SIDE >> 1, SIDE - 4)];
  const clear = edge.filter((i) => p[i + 3] < 40).length >= 4;
  const far = new Float32Array(SIDE * SIDE);
  let most = 0;
  let [solid, pale] = [0, 0];
  const white = (o: number) => Math.min(p[o], p[o + 1], p[o + 2]) > 225;
  for (let o = 0; o < p.length; o += 4) {
    if (p[o + 3] < 128) continue;
    solid += 1;
    if (white(o)) pale += 1;
  }
  const disc = clear && pale > solid * 0.15 && pale < solid * 0.85;
  for (let i = 0; i < far.length; i++) {
    const o = i * 4;
    const a = p[o + 3] / 255;
    if (disc) far[i] = a * (765 - p[o] - p[o + 1] - p[o + 2]);
    else if (clear) far[i] = a;
    else {
      const x = (i % SIDE) / (SIDE - 1);
      const y = Math.floor(i / SIDE) / (SIDE - 1);
      let sum = 0;
      for (let k = 0; k < 3; k++) {
        const back = (p[edge[0] + k] * (1 - x) + p[edge[1] + k] * x) * (1 - y) + (p[edge[2] + k] * (1 - x) + p[edge[3] + k] * x) * y;
        sum += Math.abs(p[o + k] - back);
      }
      far[i] = a * sum;
    }
    most = Math.max(most, far[i]);
  }
  if (most <= 0) return null;
  let full = 0;
  for (let i = 0; i < far.length; i++) {
    const v = Math.min(1, Math.max(0, far[i] / most - 0.14) / 0.42);
    full += v;
    p[i * 4] = 255;
    p[i * 4 + 1] = 106;
    p[i * 4 + 2] = 20;
    p[i * 4 + 3] = Math.round(255 * v);
  }
  const share = full / far.length;
  if (share < 0.02 || share > 0.92) return null;
  let [l, t, r, b] = [SIDE, SIDE, 0, 0];
  for (let i = 0; i < far.length; i++) {
    if (p[i * 4 + 3] < 60) continue;
    const x = i % SIDE;
    const y = Math.floor(i / SIDE);
    l = Math.min(l, x);
    r = Math.max(r, x);
    t = Math.min(t, y);
    b = Math.max(b, y);
  }
  g.putImageData(d, 0, 0);
  const side = Math.max(r - l, b - t) + 1;
  const out = document.createElement('canvas');
  out.width = SIDE;
  out.height = SIDE;
  out.getContext('2d')?.drawImage(c, (l + r + 1 - side) / 2, (t + b + 1 - side) / 2, side, side, 2, 2, SIDE - 4, SIDE - 4);
  return out.toDataURL('image/png');
}

function load(maker: string): Promise<string | null> {
  return window.lmx.face(maker).then((url) => {
    if (!url) return null;
    return new Promise<string | null>((done) => {
      const img = new Image();
      img.onload = () => {
        try {
          done(shapeOf(img));
        } catch {
          done(null);
        }
      };
      img.onerror = () => done(null);
      img.src = url;
    });
  }).catch(() => null);
}

export function makerMark(maker: string, size = 20): HTMLElement {
  const el = h('span', { class: 'lg', 'aria-hidden': 'true', style: { width: `${size}px`, height: `${size}px` } }, icon('box', Math.round(size * 0.8)));
  if (!maker) return el;
  let p = made.get(maker);
  if (!p) {
    p = load(maker);
    made.set(maker, p);
  }
  void p.then((url) => {
    if (!url) return;
    const img = h('img', { alt: '' }) as HTMLImageElement;
    img.src = url;
    el.replaceChildren(img);
  });
  return el;
}
