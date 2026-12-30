import { nativeImage } from 'electron';
import * as crypto from 'crypto';
import * as fs from 'fs/promises';
import * as path from 'path';

const CELL = 32;
const MOST = 1500;
const LEAST = 64;
const KEPT = 60;

export interface Framed {
  images?: (string | { file: string; w: number; h: number })[];
}

function fit(w: number, h: number): [number, number] {
  const area = w * h;
  let s = Math.min(1, Math.sqrt((MOST * CELL * CELL) / area));
  if (area * s * s < LEAST * CELL * CELL) s = Math.sqrt((LEAST * CELL * CELL) / area);
  const side = (v: number) => Math.max(1, Math.round((v * s) / CELL)) * CELL;
  let [a, b] = [side(w), side(h)];
  while (a * b > MOST * CELL * CELL * 1.04) if (a > b) a -= CELL; else b -= CELL;
  return [Math.max(CELL, a), Math.max(CELL, b)];
}

async function ready(url: string, dir: string): Promise<{ file: string; w: number; h: number } | null> {
  const key = crypto.createHash('sha256').update(url).digest('hex').slice(0, 24);
  const old = (await fs.readdir(dir).catch(() => [] as string[])).find((f) => f.startsWith(key));
  const known = old && /-(\d+)x(\d+)\.rgb$/.exec(old);
  if (old && known) {
    const now = new Date();
    await fs.utimes(path.join(dir, old), now, now).catch(() => undefined);
    return { file: path.join(dir, old), w: Number(known[1]), h: Number(known[2]) };
  }
  const img = nativeImage.createFromDataURL(url);
  if (img.isEmpty()) return null;
  const size = img.getSize();
  const [w, h] = fit(size.width, size.height);
  const px = img.resize({ width: w, height: h, quality: 'best' }).toBitmap();
  if (px.length !== w * h * 4) return null;
  const out = Buffer.alloc(w * h * 3);
  for (let i = 0, o = 0; i < px.length; i += 4, o += 3) {
    const lift = 255 - px[i + 3];
    out[o] = Math.min(255, px[i + 2] + lift);
    out[o + 1] = Math.min(255, px[i + 1] + lift);
    out[o + 2] = Math.min(255, px[i] + lift);
  }
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, `${key}-${w}x${h}.rgb`);
  await fs.writeFile(file, out);
  return { file, w, h };
}

export async function framed(msg: { messages?: Framed[] }, dir: string): Promise<void> {
  let any = false;
  for (const m of msg.messages ?? []) {
    if (!m.images?.length) continue;
    any = true;
    const done = await Promise.all(m.images.map((i) => (typeof i === 'string' ? ready(i, dir) : i)));
    m.images = done.filter((d): d is { file: string; w: number; h: number } => !!d);
  }
  if (!any) return;
  const all = await Promise.all((await fs.readdir(dir)).filter((f) => f.endsWith('.rgb')).map(async (f) => ({ f: path.join(dir, f), at: (await fs.stat(path.join(dir, f))).mtimeMs })));
  for (const x of all.sort((a, b) => b.at - a.at).slice(KEPT)) await fs.rm(x.f, { force: true });
}
