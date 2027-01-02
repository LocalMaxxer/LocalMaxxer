// MaxxBot limits are opt-in and snapshot at the start of each execution.
export const RUN_MINUTES = [5, 15, 30, 60, 120] as const;
export const runMinutes = (value: unknown): number | undefined =>
  typeof value === 'number' && RUN_MINUTES.some((n) => n === value) ? value : undefined;

export class RunLimit {
  private deadline: number;
  private expired = false;
  readonly minutes: number | undefined;

  constructor(value: unknown, started: number) {
    this.minutes = runMinutes(value);
    this.deadline = this.minutes === undefined ? Infinity : started + this.minutes * 60_000;
  }

  get timedOut(): boolean { return this.expired; }

  check(now: number, stop: () => void): void {
    if (this.expired || now < this.deadline) return;
    this.expired = true;
    stop();
  }
}

// Evaluate all running bots independently. A pending engine cancellation may
// need to drain before another cancellation can be dispatched.
export function checkRunLimits<C extends object, S extends { s: { botRun: { chat: C } | null } }>(
  shifts: S[], limits: WeakMap<C, RunLimit>, now: number,
  canStop: () => boolean, stop: (shift: S, chat: C) => void,
): void {
  for (const shift of shifts) {
    if (!canStop()) return;
    const chat = shift.s.botRun?.chat;
    if (chat) limits.get(chat)?.check(now, () => stop(shift, chat));
  }
}
