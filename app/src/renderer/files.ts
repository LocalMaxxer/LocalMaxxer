import { Attachment } from './api.js';
import { h, icon } from './dom.js';

export interface FileRef {
  id: string;
  name: string;
  path: string;
  kind: Attachment['kind'];
  size: number;
  truncated?: boolean;
  error?: string;
  thumb?: string;
}

export interface Picture {
  key: string;
  w: number;
  h: number;
}

export const PICTURE_MARK = '<|image_pad|>';
const TILE = 32;
const LEAST_TILES = 64;
const DETAIL = { full: 512, fast: 256 };
export type Detail = keyof typeof DETAIL;
let detail: Detail = 'full';

const cache = new Map<string, string>();
const pixels = new Map<string, Picture & { rgb: string }>();
const IMG_SIDE = 1344;
const THUMB_SIDE = 160;

function blobId(): string {
  return `f${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(null);
    img.src = src;
  });
}

function scaled(img: HTMLImageElement, side: number, quality: number): string {
  const k = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(1, Math.round(img.naturalWidth * k));
  const hh = Math.max(1, Math.round(img.naturalHeight * k));
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = hh;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, hh);
  g.drawImage(img, 0, 0, w, hh);
  return cv.toDataURL('image/jpeg', quality);
}

/** The size a picture is shown to the model in: whole 32 px tiles, one token each. */
export function fitTiles(w: number, h: number, most: number): { w: number; h: number } {
  const area = Math.max(1, w) * Math.max(1, h);
  const k = Math.sqrt(Math.min(Math.max(area, LEAST_TILES * TILE * TILE), most * TILE * TILE) / area);
  const side = (n: number) => Math.min(most, Math.max(1, Math.round((n * k) / TILE)));
  let [a, b] = [side(w), side(h)];
  while (a * b > most) {
    if (a >= b) a--;
    else b--;
  }
  return { w: a * TILE, h: b * TILE };
}

export const setDetail = (d: Detail): void => {
  if (d !== detail) pixels.clear();
  detail = d;
};

const unreadable = new Set<string>();
const seen = (r: FileRef) => r.kind === 'image' && !r.error;

async function readPixels(r: FileRef): Promise<void> {
  const src = cache.get(r.id);
  const at = detail;
  if (!src || pixels.has(r.id)) return;
  const img = await loadImage(src);
  if (!img) unreadable.add(r.id);
  if (!img || at !== detail) return;
  const { w, h: hh } = fitTiles(img.naturalWidth, img.naturalHeight, DETAIL[at]);
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = hh;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, w, hh);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, w, hh);
  const px = g.getImageData(0, 0, w, hh).data;
  const rgb = new Uint8Array(w * hh * 3);
  for (let i = 0, o = 0; i < px.length; i += 4) {
    rgb[o++] = px[i];
    rgb[o++] = px[i + 1];
    rgb[o++] = px[i + 2];
  }
  let text = '';
  for (let i = 0; i < rgb.length; i += 0x6000) text += String.fromCharCode(...rgb.subarray(i, i + 0x6000));
  pixels.set(r.id, { key: r.id, w, h: hh, rgb: btoa(text) });
}

/** Hands pictures to the engine, which starts on them right away and skips the ones it knows. */
export function show(model: string, keys: string[]): void {
  for (const k of new Set(keys)) {
    const p = pixels.get(k);
    if (p) void window.lmx.send({ type: 'picture', model, ...p });
  }
}

export async function ingest(list: Attachment[]): Promise<FileRef[]> {
  const out: FileRef[] = [];
  for (const a of list) {
    const ref: FileRef = { id: blobId(), name: a.name, path: a.path, kind: a.kind, size: a.size, truncated: a.truncated, error: a.error };
    let payload: string | null = null;
    if (a.kind === 'image' && a.data && !a.error) {
      const img = await loadImage(a.data);
      if (!img) {
        ref.error = 'This image could not be opened';
      } else {
        const big = Math.max(img.naturalWidth, img.naturalHeight) > IMG_SIDE || a.data.length > 600000;
        payload = big ? scaled(img, IMG_SIDE, 0.88) : a.data;
        ref.thumb = scaled(img, THUMB_SIDE, 0.8);
      }
    } else if ((a.kind === 'text' || a.kind === 'doc') && a.text) {
      payload = a.text;
    }
    if (payload !== null) {
      cache.set(ref.id, payload);
      if (!(await window.lmx.blobPut(ref.id, payload))) ref.error = ref.error ?? 'Could not save this file';
    }
    out.push(ref);
  }
  return out;
}

export async function fromDataUrl(name: string, data: string): Promise<FileRef[]> {
  return ingest([{ name, path: '', kind: 'image', size: Math.round((data.length * 3) / 4), data }]);
}

export async function prefetch(refs: FileRef[], vision = false): Promise<void> {
  await Promise.all(
    refs
      .filter((r) => !r.error && r.kind !== 'other' && !cache.has(r.id))
      .map(async (r) => cache.set(r.id, (await window.lmx.blobGet(r.id)) ?? '')),
  );
  if (!vision) return;
  for (const id of [...pixels.keys()]) if (!refs.some((r) => r.id === id)) pixels.delete(id);
  for (const r of refs.filter(seen)) await readPixels(r);
}

export function missing(refs: FileRef[], vision = false): boolean {
  return refs.some((r) => !r.error && r.kind !== 'other' && (!cache.has(r.id) || (vision && seen(r) && !!cache.get(r.id) && !pixels.has(r.id) && !unreadable.has(r.id))));
}

export function drop(refs: FileRef[]): void {
  const ids = refs.map((r) => r.id);
  for (const id of ids) {
    cache.delete(id);
    pixels.delete(id);
  }
  for (const r of refs) if (r.kind === 'image') void window.lmx.send({ type: 'picture_drop', key: r.id });
  if (ids.length) void window.lmx.blobDrop(ids);
}

export function sizeLabel(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function forModel(text: string, refs: FileRef[], vision: boolean, tools: boolean): { content: string; images: Picture[] } {
  if (!refs.length) return { content: text, images: [] };
  const parts: string[] = [];
  const images: Picture[] = [];
  for (const r of refs) {
    const where = r.path ? ` path="${r.path}"` : '';
    if (r.error) {
      parts.push(`<file name="${r.name}"${where}>\n(The file could not be read: ${r.error}.)\n</file>`);
    } else if (r.kind === 'image') {
      const p = vision ? pixels.get(r.id) : undefined;
      if (p) {
        images.push({ key: p.key, w: p.w, h: p.h });
        parts.push(`<image name="${r.name}"${where}>${PICTURE_MARK}</image>`);
      } else {
        parts.push(`<image name="${r.name}"${where}>\n(An image is attached, but this model cannot see images.)\n</image>`);
      }
    } else if (r.kind === 'other') {
      parts.push(`<file name="${r.name}"${where} size="${sizeLabel(r.size)}">\n(Binary file, contents not shown.${tools && r.path ? ' Use your tools on the path if needed.' : ''})\n</file>`);
    } else {
      const body = cache.get(r.id) ?? '';
      const more = r.truncated ? `\n… (only the start of this file is shown${tools && r.path ? '; read the rest with your tools' : ''})` : '';
      parts.push(`<file name="${r.name}"${where}>\n${body}${more}\n</file>`);
    }
  }
  return { content: `${parts.join('\n\n')}\n\n${text}`.trim(), images };
}

function kindIcon(r: FileRef): string {
  if (r.kind === 'image') return 'image';
  if (r.kind === 'doc') return 'doc';
  return 'file';
}

export function fileChip(r: FileRef, opts: { onRemove?: () => void; onOpen?: () => void; note?: string; sub?: string } = {}): HTMLElement {
  const tip = r.error ? `${r.name}: ${r.error}` : opts.note ? `${r.name} · ${opts.note}` : r.path || r.name;
  return h('div', { class: `fchip ${r.error || opts.note ? 'warn' : ''} ${r.thumb ? 'has-thumb' : ''}`, [opts.onRemove ? 'title' : 'data-tip']: tip },
    r.thumb ? h('img', { class: 'fchip-thumb', src: r.thumb, alt: '' }) : h('span', { class: 'fchip-ic' }, icon(kindIcon(r), 15)),
    h('span', { class: 'fchip-text', onclick: opts.onOpen ?? null },
      h('span', { class: 'fchip-name' }, r.name),
      h('span', { class: 'fchip-sub' }, r.error ? 'Could not read' : (opts.note && opts.sub) ?? opts.note ?? (r.kind === 'image' ? 'Image' : sizeLabel(r.size))),
    ),
    opts.onRemove ? h('button', { class: 'fchip-x', type: 'button', title: 'Remove', onclick: opts.onRemove }, icon('close', 12)) : null,
  );
}
