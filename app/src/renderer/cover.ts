let depth = 0;

export function overButtons(on: boolean): void {
  const was = depth > 0;
  depth = Math.max(0, depth + (on ? 1 : -1));
  if (was !== depth > 0) void window.lmx.coverButtons(depth > 0);
}
