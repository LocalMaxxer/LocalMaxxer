import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';

/*
 * API key store for the provider server (app/src/main/providerServer.ts).
 *
 * Keys are bearer tokens clients send as `Authorization: Bearer <key>`.
 * Only SHA-256 hashes are ever stored on disk; the plaintext is returned
 * exactly once, at creation. The on-disk file is userData-local and
 * written 0600 where the platform supports it.
 */

export interface ApiKeyRecord {
  id: string;
  label: string;
  /** Display prefix (first chars of the key, e.g. `lmx_ab12cd34`). */
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
}

interface StoredKey extends ApiKeyRecord {
  hash: string;
}

interface KeyFile {
  v: 1;
  keys: StoredKey[];
}

export interface CreatedKey {
  record: ApiKeyRecord;
  /** Plaintext key — returned once, at creation only. Never persisted. */
  key: string;
}

const KEY_PREFIX = 'lmx_';
const DISPLAY_PREFIX_LEN = 12;

function hashOf(key: string): string {
  return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

function writeAtomic(file: string, data: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, file);
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    // Windows: POSIX mode bits do not apply; userData ACLs are the boundary.
  }
}

export class ApiKeyStore {
  private keys: StoredKey[] | null = null;

  constructor(private readonly file: () => string) {}

  private load(): StoredKey[] {
    if (this.keys) return this.keys;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file(), 'utf8')) as KeyFile;
      this.keys =
        parsed && parsed.v === 1 && Array.isArray(parsed.keys)
          ? parsed.keys.filter((k) => k && typeof k.id === 'string' && typeof k.hash === 'string')
          : [];
    } catch {
      this.keys = [];
    }
    return this.keys;
  }

  private save(): void {
    writeAtomic(this.file(), JSON.stringify({ v: 1, keys: this.load() } satisfies KeyFile, null, 2));
  }

  /** Create a key, store only its hash, return the plaintext once. */
  create(label: string): CreatedKey {
    const key = KEY_PREFIX + crypto.randomBytes(32).toString('base64url');
    const record: StoredKey = {
      id: crypto.randomBytes(9).toString('hex'),
      label: (label || '').trim().slice(0, 80) || 'Unnamed key',
      prefix: key.slice(0, DISPLAY_PREFIX_LEN),
      hash: hashOf(key),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
    };
    const keys = this.load();
    keys.push(record);
    this.save();
    const { hash: _hash, ...pub } = record;
    return { record: pub, key };
  }

  /** List keys without hashes (safe to send to the renderer). */
  list(): ApiKeyRecord[] {
    return this.load().map(({ hash: _hash, ...pub }) => pub);
  }

  /** Verify a presented plaintext key by hash; stamps last-used on match. */
  verify(presented: string | null | undefined): ApiKeyRecord | null {
    if (!presented) return null;
    const key = presented.trim();
    if (!key.startsWith(KEY_PREFIX)) return null;
    const hash = Buffer.from(hashOf(key), 'utf8');
    const hit = this.load().find((k) => {
      const stored = Buffer.from(k.hash, 'utf8');
      return stored.length === hash.length && crypto.timingSafeEqual(stored, hash);
    });
    if (!hit) return null;
    hit.lastUsedAt = new Date().toISOString();
    this.save();
    const { hash: _hash, ...pub } = hit;
    return pub;
  }

  /** Revoke by id. Returns true when a key was removed. */
  revoke(id: string): boolean {
    const keys = this.load();
    const i = keys.findIndex((k) => k.id === id);
    if (i < 0) return false;
    keys.splice(i, 1);
    this.save();
    return true;
  }
}
