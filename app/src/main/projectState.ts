import * as fs from 'node:fs/promises';
import * as path from 'node:path';

const STATE_DIR = '.localmaxxer';
const MAX_EXPLICIT_PLAN_BYTES = 48_000;
const MAX_NOTE_BYTES = 8_000;
const MAX_WORKSPACE_ENTRIES = 80;

export interface WorkspaceBriefEntry {
  name: string;
  kind: 'file' | 'dir';
  bytes?: number;
}

export interface WorkspaceBrief {
  folder: string;
  entries: WorkspaceBriefEntry[];
  notes: { file: string; text: string; truncated?: boolean }[];
  existingProgress?: string;
}

function safeChatFileId(chatId: string): string {
  const cleaned = String(chatId || 'default').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80);
  return cleaned || 'default';
}

async function resolveWorkspaceRoot(folder: string): Promise<string | null> {
  if (!folder || !path.isAbsolute(folder)) return null;
  try {
    const root = await fs.realpath(folder);
    const stat = await fs.stat(root);
    return stat.isDirectory() ? root : null;
  } catch {
    return null;
  }
}

function isContainedPath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return Boolean(relative) && !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep);
}

function isSafeRelativeMarkdown(name: string): boolean {
  const normalized = name.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.length > 240 || !/\.md$/i.test(normalized)) return false;
  return normalized.split('/').every((part) => part && part !== '.' && part !== '..' && /^[\w .+-]+$/.test(part));
}

async function readBoundedUtf8(filePath: string, limit: number): Promise<{ text: string; truncated: boolean } | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return null;
    const handle = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(limit + 1);
      const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
      return {
        text: buf.subarray(0, Math.min(limit, bytesRead)).toString('utf8'),
        truncated: bytesRead > limit,
      };
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

export async function inspectWorkspaceBrief(folder: string, namedPlan?: string): Promise<WorkspaceBrief | null> {
  const root = await resolveWorkspaceRoot(folder);
  if (!root) return null;
  const dirents = await fs.readdir(root, { withFileTypes: true }).catch(() => []);
  const entries: WorkspaceBriefEntry[] = [];
  for (const entry of dirents) {
    if (entries.length >= MAX_WORKSPACE_ENTRIES) break;
    if (entry.name === '.git' || entry.name === 'node_modules') continue;
    const full = path.join(root, entry.name);
    if (entry.isDirectory()) {
      entries.push({ name: entry.name, kind: 'dir' });
    } else if (entry.isFile()) {
      const stat = await fs.stat(full).catch(() => null);
      entries.push({ name: entry.name, kind: 'file', bytes: stat?.size });
    }
  }
  entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'dir' ? -1 : 1));

  const defaults = ['plan.md', 'roadmap.md', 'todo.md', 'progress.md', 'analysis.md', 'readme.md'];
  const defaultMatches = defaults.flatMap((name) =>
    dirents.filter((entry) => entry.isFile() && entry.name.toLowerCase() === name).map((entry) => entry.name),
  );
  const explicit = namedPlan?.replace(/\\/g, '/').replace(/^\.\//, '');
  const names = explicit && isSafeRelativeMarkdown(explicit)
    ? [explicit, ...defaultMatches.filter((name) => name.toLowerCase() !== explicit.toLowerCase())]
    : defaultMatches;

  const notes: { file: string; text: string; truncated?: boolean }[] = [];
  for (const name of names) {
    try {
      const target = await fs.realpath(path.resolve(root, name));
      if (!isContainedPath(root, target)) continue;
      const limit = explicit && name.toLowerCase() === explicit.toLowerCase() ? MAX_EXPLICIT_PLAN_BYTES : MAX_NOTE_BYTES;
      const read = await readBoundedUtf8(target, limit);
      if (read) notes.push({ file: name, text: read.text, truncated: read.truncated });
    } catch {
      // Ignore unreadable or missing optional plan files.
    }
  }

  let existingProgress: string | undefined;
  const progressPath = path.join(root, STATE_DIR, 'PROGRESS.md');
  const progressRead = await readBoundedUtf8(progressPath, MAX_NOTE_BYTES);
  if (progressRead?.text.trim()) existingProgress = progressRead.text;

  return { folder: root, entries, notes, existingProgress };
}

export async function loadProjectState(folder: string, chatId: string): Promise<{ state: unknown | null; progressPath: string } | null> {
  const root = await resolveWorkspaceRoot(folder);
  if (!root) return null;
  const dir = path.join(root, STATE_DIR);
  const statePath = path.join(dir, `project-${safeChatFileId(chatId)}.json`);
  const progressPath = path.join(dir, 'PROGRESS.md');
  try {
    const raw = await fs.readFile(statePath, 'utf8');
    return { state: JSON.parse(raw) as unknown, progressPath };
  } catch {
    return { state: null, progressPath };
  }
}

export async function saveProjectState(
  folder: string,
  chatId: string,
  state: unknown,
  progressMarkdown: string,
): Promise<{ ok: boolean; statePath?: string; progressPath?: string; error?: string }> {
  const root = await resolveWorkspaceRoot(folder);
  if (!root) return { ok: false, error: 'Invalid workspace folder.' };
  const dir = path.join(root, STATE_DIR);
  const statePath = path.join(dir, `project-${safeChatFileId(chatId)}.json`);
  const progressPath = path.join(dir, 'PROGRESS.md');
  try {
    await fs.mkdir(dir, { recursive: true });
    const realDir = await fs.realpath(dir);
    if (!isContainedPath(root, realDir)) return { ok: false, error: 'State directory escapes workspace.' };
    const tmpState = `${statePath}.${process.pid}.${Date.now()}.tmp`;
    await fs.writeFile(tmpState, JSON.stringify(state, null, 2), 'utf8');
    await fs.rename(tmpState, statePath);
    if (progressMarkdown.trim()) {
      const tmpProg = `${progressPath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpProg, progressMarkdown, 'utf8');
      await fs.rename(tmpProg, progressPath);
    }
    return { ok: true, statePath, progressPath };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}
