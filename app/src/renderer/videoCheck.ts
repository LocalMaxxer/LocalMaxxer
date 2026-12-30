import { KIT, PROBE } from './videoKit.js';

type Box = [number, number, number, number];

const area = (b: Box): number => Math.max(0, b[2] - b[0]) * Math.max(0, b[3] - b[1]);
const meet = (a: Box, b: Box): number => area([Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]);
const short = (s: string): string => (s.length > 40 ? `${s.slice(0, 38)}…` : s);

const lumOf = (r: number, g: number, b: number): number => {
  const f = (v: number) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
};

export class LayoutCheck {
  private rec: { label: string; box: Box; alpha: number; after: number; plain: number }[] | null = null;
  private readonly spot = document.createElement('canvas').getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  private behind(from: HTMLCanvasElement, box: Box, ink: string): number {
    const [x0, y0, x1, y1] = box;
    if (x1 - x0 < 8 || y1 - y0 < 6 || x0 < 0 || y0 < 0 || x1 > this.W || y1 > this.H || !ink.startsWith('#')) return 21;
    this.spot.canvas.width = 16;
    this.spot.canvas.height = 4;
    this.spot.drawImage(from, x0, y0, x1 - x0, y1 - y0, 0, 0, 16, 4);
    const d = this.spot.getImageData(0, 0, 16, 4).data;
    const own = lumOf(parseInt(ink.slice(1, 3), 16), parseInt(ink.slice(3, 5), 16), parseInt(ink.slice(5, 7), 16));
    let weak = 0;
    for (let i = 0; i < d.length; i += 4) {
      const l = lumOf(d[i], d[i + 1], d[i + 2]);
      if ((Math.max(l, own) + 0.05) / (Math.min(l, own) + 0.05) < 1.7) weak++;
    }
    return weak / (d.length / 4) > 0.55 ? 1 : 21;
  }
  private orig = CanvasRenderingContext2D.prototype.fillText;
  private found = new Map<string, { n: number; t: number; text: string }>();
  constructor(private W: number, private H: number) {
    const self = this;
    const orig = this.orig;
    CanvasRenderingContext2D.prototype.fillText = function (this: CanvasRenderingContext2D, s: string, x: number, y: number, mw?: number) {
      const rec = self.rec;
      if (rec && !PROBE.mute && this.canvas.width === self.W && this.canvas.height === self.H) {
        const label = String(s ?? '').trim();
        if (label.length >= 2 && this.globalAlpha > 0.15) {
          const m = this.measureText(String(s));
          const x0 = x - m.actualBoundingBoxLeft;
          const x1 = x + m.actualBoundingBoxRight;
          const y0 = y - m.actualBoundingBoxAscent;
          const y1 = y + m.actualBoundingBoxDescent;
          const tf = this.getTransform();
          const pts = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([px, py]) => [tf.a * px + tf.c * py + tf.e, tf.b * px + tf.d * py + tf.f]);
          const xs = pts.map((p) => p[0]);
          const ys = pts.map((p) => p[1]);
          const box: Box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
          rec.push({ label, box, alpha: this.globalAlpha, after: PROBE.items.length, plain: this.globalAlpha > 0.7 ? self.behind(this.canvas as HTMLCanvasElement, box, String(this.fillStyle)) : 21 });
        }
      }
      return mw === undefined ? orig.call(this, s, x, y) : orig.call(this, s, x, y, mw);
    };
  }

  frame(t: number, paint: () => void) {
    this.rec = [];
    PROBE.on = true;
    PROBE.items = [];
    try {
      paint();
    } finally {
      PROBE.on = false;
    }
    const texts = this.rec;
    this.rec = null;
    const faces = PROBE.items.map((f, n) => ({ ...f, n })).filter((f) => f.kind === 'face' && f.alpha > 0.3);
    const { W, H } = this;
    const note = (key: string, text: string) => {
      const cur = this.found.get(key);
      if (cur) cur.n += 1;
      else this.found.set(key, { n: 1, t, text });
    };
    const merged = new Map<string, { label: string; box: Box; alpha: number; after: number; plain: number }>();
    for (const r of texts) {
      const k = `${r.label}|${Math.round(r.box[0] / 8)}|${Math.round(r.box[1] / 8)}`;
      if (!merged.has(k)) merged.set(k, r);
    }
    const list = [...merged.values()].filter((r) => r.alpha > 0.3);
    for (const r of list) {
      const [x0, y0, x1, y1] = r.box;
      const visible = x1 > 0 && x0 < W && y1 > 0 && y0 < H;
      const mx = W * 0.015;
      const my = H * 0.015;
      if (visible && (x0 < -mx || x1 > W + mx || y0 < -my || y1 > H + my)) {
        const edge = x0 < -mx ? 'left' : x1 > W + mx ? 'right' : y0 < -my ? 'top' : 'bottom';
        note(`edge|${r.label}`, `The text "${short(r.label)}" runs off the ${edge} edge of the frame. Make it smaller, wrap it with maxWidth, or move it inside.`);
      }
      if (r.plain < 2 && y1 - y0 > H * 0.012) note(`faint|${Math.round(y0 / (H * 0.03))}`, `The text "${short(r.label)}" has almost the same color as what is behind it and is hard to read. Use a clearly darker or lighter color.`);
      for (const f of faces) {
        const ov = meet(r.box, f.box);
        if (r.after > f.n && (ov > area(f.box) * 0.18 || ov > area(r.box) * 0.4)) note(`face|${f.label}|${Math.round(r.box[1] / (H * 0.03))}`, `The text "${short(r.label)}" covers ${f.label === 'the character' ? "a character's face" : `${f.label}'s face`}. Move the text or the character so they do not overlap.`);
      }
    }
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i];
        const b = list[j];
        if (a.label === b.label) continue;
        const ov = meet(a.box, b.box);
        if (ov > Math.min(area(a.box), area(b.box)) * 0.3) note(`pair|${[a.label, b.label].sort().join('|')}`, `The texts "${short(a.label)}" and "${short(b.label)}" are drawn on top of each other. Give them separate places or times.`);
      }
    }
    for (let i = 0; i < faces.length; i++) {
      for (let j = i + 1; j < faces.length; j++) {
        const a = faces[i];
        const b = faces[j];
        if (!b.body || area(a.box) < W * H * 0.0012) continue;
        if (meet(a.box, b.body) > area(a.box) * 0.35) note(`stand|${a.label}|${b.label}`, `Two figures stand on top of each other: ${b.label === a.label ? 'one character' : b.label} covers the face of ${a.label === b.label ? 'the other one' : a.label}. Move them apart, at least 0.3 W between them in a vertical video and 0.2 W in a wide one, and let them face each other.`);
      }
    }
    const sky = PROBE.items.filter((f) => f.kind === 'sky').pop();
    const horizon = sky ? sky.box[3] : H * 0.6;
    const folk = PROBE.items.filter((f) => f.kind === 'face' && f.body && f.label === 'the character' && f.alpha > 0.3 && f.body[3] < H * 1.2);
    const tallest = folk.sort((a, b) => (b.body as Box)[3] - (b.body as Box)[1] - ((a.body as Box)[3] - (a.body as Box)[1]))[0];
    if (tallest) {
      const p = tallest.body as Box;
      const tall = p[3] - p[1];
      for (const b of PROBE.items) {
        if ((b.kind !== 'house' && b.kind !== 'ride') || b.alpha < 0.3 || b.box[2] < 0 || b.box[0] > W) continue;
        const near = (b.box[3] - horizon) / Math.max(H * 0.04, p[3] - horizon);
        if (near < 0.3) continue;
        const need = tall * Math.min(1, near) * (b.kind === 'house' ? 1.0 : 1.15);
        if (b.box[2] - b.box[0] < need) note(`tiny|${b.kind}`, `The ${b.label} looks like a toy next to the person. ${b.kind === 'house' ? 'A house is at least 2.5 times as wide as a person is tall' : 'A car is at least 2 times as long as a person is tall'}. Make it that big and let the edge of the frame cut it off, or build the front of the house from wall(), pane(), door() and awning(), or put it far away right at the horizon.`);
      }
    }
    for (const f of faces) {
      const cutX = Math.max(0, -f.box[0], f.box[2] - W);
      const fw = f.box[2] - f.box[0];
      const big = fw > W * 0.3 || f.box[3] - f.box[1] > H * 0.25;
      const cutY = Math.max(0, -f.box[1], f.box[3] - H);
      if (big && f.box[2] > 0 && f.box[0] < W && f.box[3] > 0 && f.box[1] < H && (cutX > fw * 0.22 || cutY > (f.box[3] - f.box[1]) * 0.22)) note(`close|${f.label}`, `The close-up cuts off the face of ${f.label}. Aim the camera at the head: for a person at the feet y minus 0.87 * size, for an animal at x + 0.45 * size (minus when it faces left) and the feet y minus 0.7 * size, and use less zoom.`);
    }
    for (const f of faces) {
      const fh = f.box[3] - f.box[1];
      if (fh < H * 0.4 && f.box[1] < -fh * 0.15 && f.box[3] > 0) note(`crop|${f.label}`, `${f.label === 'the character' ? "A character's" : `${f.label}'s`} head is cut off by the top edge. Make the character smaller or lower, or frame a deliberate close-up.`);
    }
  }

  stop() {
    CanvasRenderingContext2D.prototype.fillText = this.orig;
    PROBE.on = false;
  }

  report(): string[] {
    return [...this.found.values()]
      .filter((f) => f.n >= 2)
      .sort((a, b) => a.t - b.t)
      .slice(0, 4)
      .map((f) => `At ${f.t.toFixed(1)} s: ${f.text}`);
  }
}

const PIECES: Record<string, string> = {
  backdrop: 'backdrop(ctx, W, H, t, { time, horizon })', ridge: 'ridge(ctx, W, H, y, { kind, color })', floor: 'floor(ctx, W, H, y, { kind })', wall: 'wall(ctx, x, y, w, h, { kind })', pane: 'pane(ctx, x, y, w, h, { lit, view })',
  awning: 'awning(ctx, x, y, w, h, t, { color })', signboard: 'signboard(ctx, cx, cy, w, h, "Text")', shelf: 'shelf(ctx, x, y, w, { items })', table: 'table(ctx, cx, bottomY, w, h)', lamp: 'lamp(ctx, x, y, h, t, { kind })', cup: 'cup(ctx, cx, bottomY, w, t, { color })',
  tree: 'tree(ctx, x, y, size, t, { kind })', bush: 'bush(ctx, x, y, w, t)', flower: 'flower(ctx, x, y, h, t, { kind, color, glow })', rock: 'rock(ctx, x, y, w)', foliage: 'foliage(ctx, W, H, t, { side, kind })', halo: 'halo(ctx, x, y, r, color, alpha)', beams: 'beams(ctx, W, H, t, { from })',
  dust: 'dust(ctx, W, H, t, { color })', steam: 'steam(ctx, x, y, h, t)', ember: 'ember(ctx, W, H, t, { from })', rain: 'rain(ctx, W, H, t)', snow: 'snow(ctx, W, H, t)', sneaker: 'product(ctx, "sneaker", cx, bottomY, w, t, { color, label })', shoe: 'product(ctx, "sneaker", cx, bottomY, w, t, { color, label })', burger: 'product(ctx, "burger", cx, bottomY, w, t)', cake: 'product(ctx, "cake", cx, bottomY, w, t, { candles })', bottle: 'product(ctx, "bottle", cx, bottomY, w, t, { color, label })', can: 'product(ctx, "can", cx, bottomY, w, t, { color, label })', door: 'door(ctx, cx, bottomY, w, h, { color, window })', sofa: 'sofa(ctx, cx, bottomY, w, { color })', bed: 'bed(ctx, cx, bottomY, w, { color })', chair: 'chair(ctx, cx, bottomY, h, { color })', plant: 'plant(ctx, cx, bottomY, h, { t, kind })', rug: 'rug(ctx, cx, y, w, { color })', cabinet: 'cabinet(ctx, x, bottomY, w, h, { color })', flame: 'flame(ctx, x, bottomY, h, t)', robot: 'robot(ctx, x, y, size, { t, mood, pose, color })', character: 'character(ctx, x, y, size, { t, pose, mood })', animal: 'animal(ctx, kind, x, y, size, { t, pose })', vehicle: 'vehicle(ctx, kind, x, y, length, { t })', plane: 'plane(ctx, x, y, size, { t })', planet: 'planet(ctx, x, y, r, color)',
};
const PEOPLE = /^(draw)?(astronaut|person|man|woman|boy|girl|kid|child|human|barista|chef|farmer|robotgirl|hero|guy|lady|grandma|grandpa|king|queen|knight|wizard|pirate|runner|student|teacher)$/i;

const SCREEN = /^(draw|paint|render)?(app|chat|main|browser)?(window|sidebar|titlebar|interface|ui|website|webpage|landingpage|chatapp|appui|messagebox|promptbox|inputbox|composer|chatarea|bubble|pointer|mousepointer|sendbutton)$/i;

export function ownPieces(script: string): string[] {
  const names = [...script.matchAll(/^\s*(?:async\s+)?function\s+(\w+)\s*\(|^\s*(?:const|let|var)\s+(\w+)\s*=\s*(?:function\b|\([^)]*\)\s*=>)/gm)].map((m) => m[1] ?? m[2]);
  const own = [...new Set(names.filter((n) => n in PIECES))];
  const out: string[] = [];
  if (own.length) out.push(`You wrote your own ${own.map((n) => `${n}()`).join(', ')}, although the ready piece of the same name looks much better. Delete your version${own.length > 1 ? 's' : ''} and call the ready one: ${own.map((n) => PIECES[n]).join('; ')}.`);
  for (const p of ['sneaker', 'burger', 'fries', 'pizza', 'icecream', 'cake', 'donut', 'cookie', 'sushi', 'perfume', 'headphones', 'watch', 'tshirt', 'sunglasses', 'gamepad']) {
    if (new RegExp(`\\b${p}(?:X|Y|W|H|Cx|Cy|Size|Top|Bottom)\\b`).test(script) && !new RegExp(`["'\`]${p}["'\`]|\\b${p}\\s*\\(`).test(script)) out.push(`You built the ${p} from simple shapes. The ready one looks much better: product(ctx, "${p}", cx, bottomY, w, t, { color${p === 'cake' ? ', candles: 5' : ''} }). Use it instead of your rectangles.`);
  }
  const screen = names.filter((n) => SCREEN.test(n));
  if (screen.length && !/\b(?:chatApp|appFrame|webPage|appWindow)\s*\(/.test(script)) out.unshift(`You drew the interface yourself in ${screen.slice(0, 3).map((n) => `${n}()`).join(', ')}. The ready pieces look much better and return where their buttons are: showroom(), chatApp() or appFrame() for the window, codePanel() for code, webPage() for a website, mouse() for the pointer, appLogo() for the end. Write the script again with them.`);
  const folk = names.filter((n) => PEOPLE.test(n) && !(n in KIT));
  if (folk.length && !/\bcharacter\s*\(/.test(script)) out.push(`You drew a human yourself in ${folk[0]}(). Use character(ctx, x, y, size, { t, pose, mood, outfit, ... }) instead: it is drawn by professionals and can act.`);
  return out;
}

export class PictureCheck {
  private readonly probe: CanvasRenderingContext2D;
  private bare: [number, number][] = [];
  private dark: number[] = [];
  readonly flat: [number, number][] = [];
  private n = 0;
  constructor() {
    const c = document.createElement('canvas');
    c.width = 40;
    c.height = 40;
    this.probe = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
  }
  private read(canvas: HTMLCanvasElement): Uint8ClampedArray {
    this.probe.drawImage(canvas, 0, 0, 40, 40);
    return this.probe.getImageData(0, 0, 40, 40).data;
  }
  frame(t: number, canvas: HTMLCanvasElement, paint: (background: string) => void): void {
    paint('#000000');
    const a = this.read(canvas);
    paint('#ffffff');
    const b = this.read(canvas);
    let empty = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 240) empty++;
    this.n++;
    const share = empty / (a.length / 4);
    if (share > 0.08) this.bare.push([t, share]);
    let sum = 0;
    let black = 0;
    for (let i = 0; i < a.length; i += 4) {
      const l = 0.3 * a[i] + 0.6 * a[i + 1] + 0.1 * a[i + 2];
      sum += l;
      if (l < 26) black++;
    }
    let calm = 0;
    for (let y = 0; y < 39; y++) for (let x = 0; x < 39; x++) {
      const i = (y * 40 + x) * 4;
      const d = (j: number) => Math.abs(a[i] - a[j]) + Math.abs(a[i + 1] - a[j + 1]) + Math.abs(a[i + 2] - a[j + 2]);
      if (Math.max(d(i + 4), d(i + 160)) < 9) calm++;
    }
    this.flat.push([t, calm / 1521]);
    if (share < 0.25 && (sum / (a.length / 4) < 26 || black / (a.length / 4) > 0.58)) this.dark.push(t);
  }
  report(): string[] {
    const out: string[] = [];
    if (this.bare.length) {
      const [t, share] = this.bare.reduce((p, q) => (q[1] > p[1] ? q : p));
      out.push(`At ${t.toFixed(1)} s about ${Math.round(share * 100)}% of the picture is not painted at all, only the plain background color shows there. Put a backdrop(), a wall() and a floor() behind everything in that shot.`);
    }
    if (this.dark.length) out.push(`At ${this.dark[0].toFixed(1)} s most of the picture is almost black and nobody can see anything there on a phone. Use a brighter backdrop (night is blue, not black), a lit window, a lamp or halo().`);
    const calm = this.flat.filter(([t, share]) => share >= 0.29 && !this.bare.some((b) => b[0] === t));
    if (calm.length >= 2 && !this.dark.length) out.push(`At ${calm[0][0].toFixed(1)} s a large part of the picture is one empty surface. Fill it with ready pieces (a shelf, a painting, a lamp, plants, a bigger window, a garland, clouds) or make the main thing much bigger.`);
    return out;
  }
}
