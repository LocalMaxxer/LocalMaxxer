export interface Part {
  key: string;
  sig: string;
  make: () => HTMLElement;
  patch?: (el: HTMLElement) => boolean;
}

const sigs = new WeakMap<Element, string>();

export function settle(el: HTMLElement, want: Part[]): void {
  const old = new Map<string, HTMLElement>();
  for (const c of Array.from(el.children) as HTMLElement[]) if (c.dataset.key) old.set(c.dataset.key, c);
  const parts = want.map((w) => {
    const prev = old.get(w.key);
    if (prev && sigs.get(prev) === w.sig) return prev;
    if (prev && w.patch?.(prev)) {
      sigs.set(prev, w.sig);
      return prev;
    }
    const n = w.make();
    n.dataset.key = w.key;
    sigs.set(n, w.sig);
    return n;
  });
  const keep = new Set<Element>(parts);
  for (const c of Array.from(el.children)) if (!keep.has(c)) c.remove();
  parts.forEach((p, i) => {
    if (el.children[i] !== p) el.insertBefore(p, el.children[i] ?? null);
  });
}
