export interface Shift<S> {
  s: S;
}

export function createCrew<S>(get: () => S, set: (s: S) => void, empty: () => S, busy: (s: S) => boolean, settle: () => void) {
  let front: Shift<S> = { s: empty() };
  let now = front;
  let side: Shift<S>[] = [];
  const after = new Set<() => void>();
  let depth = 0;

  const solid = <T>(fn: () => T): T => {
    depth += 1;
    try {
      return fn();
    } finally {
      depth -= 1;
      if (!depth && now === front) settle();
    }
  };

  const put = (x: Shift<S>) => {
    now.s = get();
    now = x;
    set(x.s);
  };

  const all = (): Shift<S>[] => {
    now.s = get();
    return [front, ...side];
  };

  const within = <T>(x: Shift<S>, fn: () => T): T => solid(() => {
    if (x === now) return fn();
    if (x !== front && !side.includes(x)) side.push(x);
    const was = now;
    put(x);
    try {
      return fn();
    } finally {
      put(was);
      side = side.filter((y) => y === now || busy(y.s));
      if (now === front) {
        const list = [...after];
        after.clear();
        for (const f of list) f();
      }
    }
  });

  const lead = (x: Shift<S>) => {
    if (now !== front || depth || x === front) return;
    now.s = get();
    side = side.filter((y) => y !== x);
    if (busy(front.s)) side.push(front);
    front = now = x;
    set(x.s);
  };

  return {
    all,
    solid,
    within,
    held: () => depth > 0,
    lead,
    free: () => lead({ s: empty() }),
    aside: () => now !== front,
    later: (fn: () => void): boolean => {
      if (now === front) return false;
      after.add(fn);
      return true;
    },
    find: (test: (s: S) => boolean): Shift<S> | undefined => all().find((x) => test(x.s)),
    fresh: <T>(fn: () => T): T => within({ s: empty() }, fn),
    mine: <A extends unknown[]>(fn: (...a: A) => void): ((...a: A) => void) => {
      const x = now;
      return (...a: A) => within(x, () => fn(...a));
    },
  };
}
