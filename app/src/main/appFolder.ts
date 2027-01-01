import * as fs from 'node:fs';
import * as path from 'node:path';

// Documents is often synced by OneDrive or guarded by Controlled Folder Access, so new folders go into the home folder. One that is already in Documents stays in use.
export function appFolder(home: string, documents: string, ...sub: string[]): string {
  const old = path.join(documents, 'LocalMaxxer', ...sub);
  return fs.existsSync(old) ? old : path.join(home, 'LocalMaxxer', ...sub);
}
