export type RunStatus = 'unfinished' | 'done' | 'error' | 'stopped' | 'ask';

export interface RunHistory {
  id: string;
  name: string;
  started: number;
  ended?: number;
  status: RunStatus;
  result?: string;
}

export interface HistoryOwner {
  name: string;
  history?: RunHistory[];
  historyId?: string;
  lastRun?: number;
  lastEnd?: number;
  lastStatus?: Exclude<RunStatus, 'unfinished'>;
  last?: string;
}

const KEEP = 100;
const RESULT_LIMIT = 4000;

export function historyOf(owner: HistoryOwner): RunHistory[] {
  if (owner.history) return owner.history;
  const { lastRun, lastEnd, lastStatus } = owner;
  return lastRun !== undefined && lastEnd !== undefined && lastEnd >= lastRun && lastStatus
    ? [{ id: 'previous', name: owner.name, started: lastRun, ended: lastEnd, status: lastStatus,
      result: lastStatus === 'done' ? owner.last?.slice(0, RESULT_LIMIT) : undefined }]
    : [];
}

export function beginHistory(owner: HistoryOwner, id: string, now: number): void {
  owner.history = [{ id, name: owner.name, started: now, status: 'unfinished' as const }, ...historyOf(owner)].slice(0, KEEP);
  owner.historyId = id;
}

export function finishHistory(owner: HistoryOwner, status: Exclude<RunStatus, 'unfinished'>, now: number, result?: string, id = owner.historyId): void {
  const history = owner.history;
  if (!history) return;
  const entry = history.find((r) => r.id === id);
  if (!entry) return;
  entry.status = status;
  entry.ended = now;
  entry.result = result?.trim().slice(0, RESULT_LIMIT) || undefined;
}

export const RUN_LABELS: Record<RunStatus, string> = {
  unfinished: 'No completion recorded', done: 'Done', error: 'Failed', stopped: 'Stopped', ask: 'Needs an answer',
};

export function filterHistory(owners: HistoryOwner[], text = '', status = '', from = '', to = ''): RunHistory[] {
  const q = text.trim().toLowerCase();
  const date = (t: number) => {
    const d = new Date(t);
    return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  };
  return owners.flatMap(historyOf).filter((r) => {
    const day = date(r.started);
    return (!status || r.status === status) && (!from || day >= from) && (!to || day <= to)
      && (!q || [r.name, r.result ?? '', RUN_LABELS[r.status]].some((v) => v.toLowerCase().includes(q)));
  }).sort((a, b) => b.started - a.started);
}

export function elapsed(r: RunHistory): string {
  if (r.ended === undefined || r.ended < r.started) return '—';
  const seconds = Math.floor((r.ended - r.started) / 1000);
  return seconds < 60 ? `${seconds}s` : seconds < 3600 ? `${Math.floor(seconds / 60)}m ${seconds % 60}s` : `${Math.floor(seconds / 3600)}h ${Math.floor(seconds % 3600 / 60)}m`;
}
