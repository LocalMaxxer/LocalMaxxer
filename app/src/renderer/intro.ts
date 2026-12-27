interface Dot {
  sx: number;
  sy: number;
  tx: number;
  ty: number;
  bend: number;
  born: number;
  from: number;
  time: number;
  slot: number;
  mark: boolean;
  dark: boolean;
}

const CELLS = 32;
const CELL = 5;
const MARK = CELLS * CELL;
const GRAIN = 2;
const NAME = 'LocalMaxxer';
const JOIN = 2.35;
const LEAVE = 3.9;
const HIT = 4.42;
const END = 5.3;

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const glide = (x: number) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2);
const mix = (a: number, b: number, k: number) => a + (b - a) * k;

function rgb(color: string): [number, number, number] {
  const n = parseInt(color.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function dice(seed: number): () => number {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function sheet(w: number, hgt: number): CanvasRenderingContext2D | null {
  const c = document.createElement('canvas');
  c.width = Math.ceil(w);
  c.height = Math.ceil(hgt);
  return c.getContext('2d', { willReadFrequently: true });
}

function picture(src: string): Promise<HTMLImageElement | null> {
  return new Promise((done) => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });
}

export async function playIntro(home: () => DOMRect | null): Promise<void> {
  if (document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const css = getComputedStyle(document.documentElement);
  const color = (name: string) => css.getPropertyValue(name).trim();
  const canvas = document.createElement('canvas');
  canvas.className = 'intro';
  canvas.setAttribute('aria-hidden', 'true');
  const page = document.documentElement.classList;
  page.add('intro-on');
  document.body.append(canvas);
  const g = canvas.getContext('2d');
  const img = await picture('logo.svg');
  const probe = sheet(MARK, MARK);
  if (!g || !img || !probe) {
    page.remove('intro-on');
    canvas.remove();
    return;
  }

  const back = rgb(color('--bg'));
  const text = rgb(color('--text'));
  const dust = rgb(color('--muted'));
  const ink: [number, number, number] = [20, 20, 19];
  const tile: [number, number, number] = [238, 106, 31];
  const font = `600 38px ${color('--font')}`;
  let [w, hgt] = [0, 0];
  const fit = () => {
    const r = window.devicePixelRatio || 1;
    [w, hgt] = [window.innerWidth, window.innerHeight];
    canvas.width = Math.round(w * r);
    canvas.height = Math.round(hgt * r);
    g.setTransform(r, 0, 0, r, 0, 0);
  };
  fit();

  probe.drawImage(img, 0, 0, MARK, MARK);
  const seen = probe.getImageData(0, 0, MARK, MARK).data;
  g.font = font;
  const wide = Math.ceil(g.measureText(NAME).width);
  const line = sheet(wide, 56);
  const letters: [number, number][] = [];
  if (line) {
    line.font = font;
    line.textBaseline = 'middle';
    line.fillText(NAME, 0, 28);
    const px = line.getImageData(0, 0, wide, 56).data;
    for (let y = 0; y < 56; y += GRAIN) for (let x = 0; x < wide; x += GRAIN) if (px[(y * wide + x) * 4 + 3] > 110) letters.push([x, y]);
  }

  const roll = dice(41);
  const gap = 26;
  const spot = (): [number, number] => [Math.round((roll() * w) / gap) * gap, Math.round((roll() * hgt) / gap) * gap];
  const dots: Dot[] = [];
  for (let y = 0; y < CELLS; y++) {
    for (let x = 0; x < CELLS; x++) {
      const at = (Math.floor((y + 0.5) * CELL) * MARK + Math.floor((x + 0.5) * CELL)) * 4;
      if (seen[at + 3] < 128) continue;
      const [sx, sy] = spot();
      dots.push({ sx, sy, tx: x * CELL, ty: y * CELL, bend: (roll() - 0.5) * 150, born: roll() * 0.35, from: 0.6 + 0.65 * ((x + y) / (2 * CELLS)) + 0.15 * roll(), time: 0.85, slot: x + y, mark: true, dark: seen[at] < 120 });
    }
  }
  for (const [x, y] of letters) {
    const [sx, sy] = spot();
    dots.push({ sx, sy, tx: x, ty: y, bend: (roll() - 0.5) * 150, born: roll() * 0.35, from: 1.25 + 0.65 * ((x + y) / (wide + 56)) + 0.15 * roll(), time: 0.85, slot: 0, mark: false, dark: false });
  }

  const paint = (c: [number, number, number], a: number) => `rgba(${Math.round(c[0])},${Math.round(c[1])},${Math.round(c[2])},${a.toFixed(3)})`;
  const blend = (a: [number, number, number], b: [number, number, number], k: number): [number, number, number] => [mix(a[0], b[0], k), mix(a[1], b[1], k), mix(a[2], b[2], k)];

  const blocks = (body: string, letters: string): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = c.height = MARK;
    const p = c.getContext('2d');
    if (p) for (const d of dots) {
      if (!d.mark) continue;
      p.fillStyle = d.dark ? letters : body;
      p.fillRect(d.tx, d.ty, CELL, CELL);
    }
    return c;
  };
  const pixels = blocks(paint(tile, 1), paint(ink, 1));
  const white = blocks('#fff6ee', '#fff6ee');
  const stamp = (what: CanvasImageSource, x: number, y: number, size: number, alpha: number) => {
    g.globalAlpha = alpha;
    g.imageSmoothingEnabled = size < MARK;
    g.imageSmoothingQuality = 'high';
    g.drawImage(what, x, y, size, size);
    g.globalAlpha = 1;
  };
  const sparks = Array.from({ length: 130 }, () => ({ way: roll() * Math.PI * 2, speed: 130 + 620 * roll() * roll(), size: 2 + Math.floor(roll() * 4), life: 0.35 + 0.45 * roll(), hot: roll() < 0.3 }));
  const place = (): { x: number; y: number; size: number } => {
    const r = home();
    return r ? { x: r.left, y: r.top, size: r.width } : { x: (w - 48) / 2, y: hgt / 2 - 80, size: 48 };
  };

  const gather = (t: number, left: number, top: number, nameX: number, nameY: number) => {
    const solid = smooth(clamp((t - JOIN) / 0.35));
    const named = smooth(clamp((t - 3.3) / 0.3));
    const sweep = -14 + 92 * clamp((t - 2.75) / 0.85);
    const reach = Math.hypot(w, hgt) / 2.2;
    for (const d of dots) {
      if (t < d.born || (!d.mark && named >= 1)) continue;
      const k = glide(clamp((t - d.from) / d.time));
      const arc = Math.sin(Math.PI * k) * d.bend;
      const [ox, oy] = d.mark ? [left, top] : [nameX, nameY];
      const x = mix(d.sx, ox + d.tx, k) + arc * 0.5;
      const y = mix(d.sy, oy + d.ty, k) - arc;
      const ring = k < 1 ? (1 - k) * Math.exp(-Math.pow((Math.hypot(d.sx - w / 2, d.sy - hgt / 2) - t * reach) / 90, 2)) : 0;
      const size = mix(2.5 + 1.5 * ring, d.mark ? CELL - 1 + solid : GRAIN, k);
      const shine = d.mark && t > 2.75 ? 0.45 * Math.exp(-Math.pow((d.slot - sweep) / 5, 2)) : 0;
      const goal = d.mark ? (d.dark ? ink : blend(tile, [255, 236, 220], shine)) : text;
      const alpha = clamp((t - d.born) / 0.25) * clamp(mix(0.5, 1, k) + ring) * (d.mark ? 1 : 1 - named);
      g.fillStyle = paint(blend(blend(dust, tile, clamp(ring * 1.3)), goal, smooth(clamp(k * 1.4))), alpha);
      g.fillRect(x, y, size, size);
    }
    if (named > 0) {
      g.font = font;
      g.textBaseline = 'middle';
      g.fillStyle = paint(text, named);
      g.fillText(NAME, nameX, nameY + 28);
    }
  };

  const dive = (t: number, left: number, top: number, nameX: number, nameY: number) => {
    const to = place();
    const [cx, cy] = [to.x + to.size / 2, to.y + to.size / 2];
    const lift = smooth(clamp((t - LEAVE) / 0.26));
    const at = (k: number) => {
      const e = k * k * k;
      const size = mix(MARK * (1 + 0.14 * lift), to.size, e);
      return { x: mix(left + MARK / 2, cx, e) - size / 2, y: mix(top + MARK / 2 - 12 * lift, cy, e) - size / 2, size };
    };
    const k = clamp((t - LEAVE - 0.26) / (HIT - LEAVE - 0.26));
    for (const [x, y] of letters) {
      const p = clamp((t - LEAVE - 0.14 * (1 - x / wide)) / (HIT - LEAVE - 0.14));
      const e = p * p * p;
      const swirl = Math.sin(Math.PI * p) * (y - 28) * 1.6;
      g.fillStyle = paint(blend(text, tile, p), 1 - 0.5 * p);
      g.fillRect(mix(nameX + x, cx, e) + swirl, mix(nameY + y, cy, e), GRAIN, GRAIN);
    }
    [0.16, 0.08, 0].forEach((late, i) => {
      if (late > 0 && k <= 0) return;
      const s = at(clamp(k - late));
      stamp(pixels, s.x, s.y, s.size, [0.1, 0.22, 1][i]);
    });
  };

  const strike = (u: number) => {
    const to = place();
    const [cx, cy] = [to.x + to.size / 2, to.y + to.size / 2];
    const span = END - HIT;
    const far = Math.hypot(w, hgt) * 0.62;
    const rim = far * (1 - Math.pow(1 - clamp(u / span), 2.2));
    const fade = Math.pow(1 - clamp(u / span), 1.3);
    const glow = 0.42 * Math.exp(-5 * u);
    if (glow > 0.01) {
      const halo = g.createRadialGradient(cx, cy, 0, cx, cy, 300);
      halo.addColorStop(0, paint(tile, glow));
      halo.addColorStop(1, paint(tile, 0));
      g.fillStyle = halo;
      g.fillRect(cx - 300, cy - 300, 600, 600);
    }
    const step = 20;
    for (let y = cy % step; y < hgt; y += step) {
      for (let x = cx % step; x < w; x += step) {
        const [dx, dy] = [x - cx, y - cy];
        const d = Math.hypot(dx, dy) || 1;
        const lit = Math.exp(-Math.pow((d - rim) / (34 + rim * 0.05), 2)) * fade;
        if (lit < 0.04) continue;
        const size = 2 + 4 * lit;
        g.fillStyle = paint(blend(tile, [255, 214, 184], lit * lit), lit);
        g.fillRect(x + (dx / d) * 12 * lit - size / 2, y + (dy / d) * 12 * lit - size / 2, size, size);
      }
    }
    for (const s of sparks) {
      const age = u / s.life;
      if (age >= 1) continue;
      const d = to.size * 0.4 + (s.speed * (1 - Math.exp(-4 * u))) / 2.4;
      g.fillStyle = paint(s.hot ? blend([255, 240, 226], tile, age) : tile, 1 - age * age);
      g.fillRect(Math.round(cx + Math.cos(s.way) * d), Math.round(cy + Math.sin(s.way) * d + 60 * u * u), s.size, s.size);
    }
    const size = to.size * (1 + 0.42 * Math.exp(-7 * u) * Math.sin(17 * u + 0.35));
    const stay = home() ? 1 : 1 - smooth(clamp(u / 0.55));
    const [x, y] = [cx - size / 2, cy - size / 2];
    const calm = home() ? smooth(clamp((u - (END - HIT - 0.25)) / 0.25)) : 0;
    stamp(pixels, x, y, size, stay * (1 - calm));
    if (calm > 0) stamp(img, x, y, size, calm);
    const heat = 0.9 * Math.exp(-9 * u) * stay;
    if (heat > 0.01) stamp(white, x, y, size, heat);
  };

  const draw = (t: number) => {
    const [left, top] = [Math.round((w - MARK) / 2), Math.round((hgt - MARK) / 2 - 44)];
    const [nameX, nameY] = [Math.round((w - wide) / 2), top + MARK + 22];
    g.clearRect(0, 0, w, hgt);
    const cover = 1 - smooth(clamp((t - LEAVE - 0.12) / (HIT - LEAVE - 0.12)));
    if (cover > 0) {
      g.fillStyle = paint(back, cover);
      g.fillRect(0, 0, w, hgt);
    }
    if (t < LEAVE) gather(t, left, top, nameX, nameY);
    else if (t < HIT) dive(t, left, top, nameX, nameY);
    else strike(t - HIT);
  };

  await new Promise<void>((done) => {
    let begun = 0;
    let skipped = 0;
    let last = 0;
    const skip = () => {
      if (!skipped) skipped = last;
    };
    const finish = () => {
      window.removeEventListener('resize', fit);
      window.removeEventListener('keydown', skip, true);
      page.remove('intro-on', 'intro-hit');
      canvas.remove();
      done();
    };
    const frame = (now: number) => {
      begun ||= now;
      const t = (now - begun) / 1000;
      if (document.hidden || t >= END || (skipped && t - skipped >= 0.22)) return finish();
      last = t;
      if (t >= HIT && !skipped) page.add('intro-hit');
      if (skipped) page.remove('intro-on');
      draw(skipped ? skipped : t);
      if (skipped) canvas.style.opacity = String(1 - clamp((t - skipped) / 0.22));
      requestAnimationFrame(frame);
    };
    window.addEventListener('resize', fit);
    window.addEventListener('keydown', skip, true);
    canvas.addEventListener('pointerdown', skip);
    requestAnimationFrame(frame);
  });
}
