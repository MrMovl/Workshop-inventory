import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  copyFileSync,
  createReadStream,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HASH } from './changes.ts';
import { syncDir } from './photos.ts';
import type { Store } from './store.ts';

const DB_FILE = 'shelfmate.db';

export interface BackupResult {
  photos: number;
  copied: number;
  /** Photos the database names, but whose files are gone or damaged. */
  lost: number;
}

/**
 * Writes a snapshot of the database and all its photos to `target`, also while the server runs.
 * Photos already there are kept, and removed once no snapshot needs them. If it is interrupted,
 * the backup before it stays complete.
 */
export async function backUp(store: Store, dataDir: string, target: string): Promise<BackupResult> {
  const path = relative(resolve(dataDir), resolve(target));
  if (path === '' || /^(photos|tmp)(\/|$)/.test(path)) throw new Error('The backup needs a folder of its own');

  const photoDir = join(target, 'photos');
  for (const dir of [target, photoDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }

  const snapshot = join(target, `${DB_FILE}.new`);
  rmSync(snapshot, { force: true });
  store.db.prepare('VACUUM INTO ?').run(snapshot);
  chmodSync(snapshot, 0o600);
  syncFile(snapshot);

  const hashes = photoHashes(snapshot);
  const result: BackupResult = { photos: hashes.size, copied: 0, lost: 0 };
  for (const hash of hashes) {
    if (existsSync(join(photoDir, hash))) continue;
    if (await copyPhoto(store.photoDir, photoDir, hash)) result.copied++;
    // Clean-up may have removed it since the snapshot. Then nothing needs it any more.
    else if (store.get('SELECT 1 FROM photos WHERE hash = ?', hash)) result.lost++;
  }
  syncDir(photoDir);

  renameSync(snapshot, join(target, DB_FILE));
  syncDir(target);
  for (const name of readdirSync(photoDir)) {
    if (!hashes.has(name)) rmSync(join(photoDir, name), { force: true });
  }
  return result;
}

/**
 * Fills an empty data folder from a backup. Every device has to connect again: what they sent after
 * the backup is missing here, and they would never send it again.
 */
export async function restoreBackup(source: string, dataDir: string): Promise<BackupResult> {
  if (!existsSync(join(source, DB_FILE))) throw new Error('There is no backup in this folder');
  if (existsSync(dataDir) && readdirSync(dataDir).length > 0) throw new Error('The data folder is not empty');

  const photoDir = join(dataDir, 'photos');
  mkdirSync(photoDir, { recursive: true, mode: 0o700 });
  const temp = join(dataDir, `${DB_FILE}.new`);
  copyFileSync(join(source, DB_FILE), temp);
  chmodSync(temp, 0o600);

  const db = new DatabaseSync(temp);
  try {
    const check = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (check !== 'ok') throw new Error('The database in the backup is damaged');
    db.exec('UPDATE devices SET active = 0');
  } finally {
    db.close();
  }

  const hashes = photoHashes(temp);
  const result: BackupResult = { photos: hashes.size, copied: 0, lost: 0 };
  for (const hash of hashes) {
    if (await copyPhoto(join(source, 'photos'), photoDir, hash)) result.copied++;
    else result.lost++;
  }
  syncDir(photoDir);
  // Last, so that a folder with a database is a complete one.
  syncFile(temp);
  renameSync(temp, join(dataDir, DB_FILE));
  syncDir(dataDir);
  return result;
}

function photoHashes(file: string): Set<string> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare('SELECT DISTINCT hash FROM photos').all() as { hash: string }[];
    return new Set(rows.map((row) => row.hash).filter((hash) => HASH.test(hash)));
  } finally {
    db.close();
  }
}

/** Returns false if the photo is not there or damaged. */
async function copyPhoto(from: string, to: string, hash: string): Promise<boolean> {
  const temp = join(to, `${hash}.new`);
  try {
    copyFileSync(join(from, hash), temp);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(temp)) digest.update(chunk as Buffer);
  if (digest.digest('hex') !== hash) {
    rmSync(temp);
    return false;
  }
  chmodSync(temp, 0o600);
  syncFile(temp);
  renameSync(temp, join(to, hash));
  return true;
}

function syncFile(path: string): void {
  const file = openSync(path, 'r+');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}
