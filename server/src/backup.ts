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
  statSync,
} from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { HASH } from './changes.ts';
import { syncDir } from './photos.ts';
import { DB_FILE, type Store } from './store.ts';

/** A photo that a record or an old version names. */
const NAMED = `SELECT 1 FROM photos p WHERE hash = ? AND (
  EXISTS (SELECT 1 FROM records r WHERE r.space_id = p.space_id AND r.photo = p.hash)
  OR EXISTS (SELECT 1 FROM history h WHERE h.space_id = p.space_id AND h.photo = p.hash))`;

export interface BackupResult {
  /** Photos that are now in the target, undamaged. */
  photos: number;
  copied: number;
  /** Photos that are needed, but missing or damaged in the source. */
  lost: number;
}

/**
 * Writes a snapshot of the database and all its photos to `target`, also while the server runs.
 * Photos already there are checked and kept. If it is interrupted, the backup before it stays complete.
 */
export async function backUp(
  store: Store,
  dataDir: string,
  target: string,
  allowEmpty = false,
): Promise<BackupResult> {
  const path = relative(resolve(dataDir), resolve(target));
  if (path === '' || /^(photos|tmp)(\/|$)/.test(path)) throw new Error('The backup needs a folder of its own');

  const photoDir = join(target, 'photos');
  for (const dir of [target, photoDir]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
  }
  const unlock = lock(join(target, 'backup.lock'));
  try {
    const snapshot = join(target, `${DB_FILE}.new`);
    // Including what an interrupted backup left.
    for (const end of ['', '-journal']) rmSync(snapshot + end, { force: true });
    store.db.prepare('VACUUM INTO ?').run(snapshot);
    chmodSync(snapshot, 0o600);
    syncFile(snapshot);
    if (!allowEmpty && !hasSpaces(snapshot) && mayHaveSpaces(join(target, DB_FILE))) {
      rmSync(snapshot);
      throw new Error('DATA_DIR has no spaces, but the backup may have some. Use --allow-empty to replace it anyway.');
    }

    const hashes = photoHashes(snapshot);
    const result: BackupResult = { photos: 0, copied: 0, lost: 0 };
    for (const hash of hashes) {
      const kept = await isIntact(join(photoDir, hash), hash);
      const bring = async () => {
        if (kept) return isAsLong(join(store.photoDir, hash), join(photoDir, hash));
        if (!(await copyPhoto(store.photoDir, photoDir, hash))) return false;
        result.copied++;
        return true;
      };
      const isNeeded = () => store.get(NAMED, hash) !== undefined;
      // Clean-up may have removed it since the snapshot. If it is needed, look again, as it may just have been sent.
      const found = (await bring()) || (isNeeded() && (await bring()));
      if (found || kept) result.photos++;
      if (!found && isNeeded()) result.lost++;
    }
    syncDir(photoDir);

    renameSync(snapshot, join(target, DB_FILE));
    syncDir(target);
    // After a loss the old photos stay, they may be all that is left.
    if (result.lost === 0) {
      for (const name of readdirSync(photoDir)) {
        if (!hashes.has(name)) rmSync(join(photoDir, name), { force: true });
      }
    }
    return result;
  } finally {
    unlock();
  }
}

/**
 * Fills an empty data folder from a backup. Every device has to connect again: what they sent after
 * the backup is missing here, and they would never send it again. Devices revoked since stay out.
 */
export async function restoreBackup(source: string, dataDir: string): Promise<BackupResult> {
  if (!existsSync(join(source, DB_FILE))) throw new Error('There is no backup in this folder');
  if (existsSync(dataDir) && readdirSync(dataDir).length > 0) throw new Error('The data folder is not empty');

  const photoDir = join(dataDir, 'photos');
  mkdirSync(photoDir, { recursive: true, mode: 0o700 });
  const temp = join(dataDir, `${DB_FILE}.new`);
  copyFileSync(join(source, DB_FILE), temp);
  chmodSync(temp, 0o600);

  const result: BackupResult = { photos: 0, copied: 0, lost: 0 };
  const db = new DatabaseSync(temp);
  try {
    const check = db.prepare('PRAGMA integrity_check').get()?.integrity_check;
    if (check !== 'ok') throw new Error('The database in the backup is damaged');
    db.exec('PRAGMA secure_delete = ON; DELETE FROM devices');
    const named = db.prepare(NAMED);
    for (const hash of photoHashes(temp)) {
      if (await copyPhoto(join(source, 'photos'), photoDir, hash)) result.photos = ++result.copied;
      else if (named.get(hash)) result.lost++;
    }
  } finally {
    db.close();
  }
  syncDir(photoDir);
  // Last, so that a folder with a database is a complete one.
  syncFile(temp);
  renameSync(temp, join(dataDir, DB_FILE));
  syncDir(dataDir);
  return result;
}

/**
 * Holds off other backups into the same folder. SQLite locks the file through the system, which lets
 * go when the process ends in whatever way. So the file may stay, and no lock is ever left behind.
 */
function lock(path: string): () => void {
  const db = new DatabaseSync(path, { timeout: 0 });
  try {
    chmodSync(path, 0o600);
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if ((error as { errcode?: number }).errcode === 5) throw new Error('Another backup into this folder is running');
    throw error;
  }
  return () => db.close();
}

function photoHashes(file: string): Set<string> {
  const rows = readDb<{ hash: string }>(file, 'SELECT DISTINCT hash FROM photos');
  return new Set(rows.map((row) => row.hash).filter((hash) => HASH.test(hash)));
}

function hasSpaces(file: string): boolean {
  return readDb(file, 'SELECT 1 FROM spaces LIMIT 1').length > 0;
}

/** Also true if the file cannot be read: then a person should look at it. */
function mayHaveSpaces(file: string): boolean {
  if (!existsSync(file)) return false;
  try {
    return hasSpaces(file);
  } catch {
    return true;
  }
}

function readDb<Row>(file: string, sql: string): Row[] {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all() as Row[];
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
    if (isUnreadable(error)) return false;
    throw error;
  }
  if (!(await isIntact(temp, hash))) {
    rmSync(temp);
    return false;
  }
  chmodSync(temp, 0o600);
  syncFile(temp);
  renameSync(temp, join(to, hash));
  return true;
}

async function isIntact(path: string, hash: string): Promise<boolean> {
  const digest = createHash('sha256');
  try {
    for await (const chunk of createReadStream(path)) digest.update(chunk as Buffer);
  } catch (error) {
    if (isUnreadable(error)) return false;
    throw error;
  }
  return digest.digest('hex') === hash;
}

/** The file is gone, or its place on the disk is broken. Neither may keep the other photos from being saved. */
function isUnreadable(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' || code === 'EIO';
}

function isAsLong(path: string, other: string): boolean {
  return statSync(path, { throwIfNoEntry: false })?.size === statSync(other).size;
}

function syncFile(path: string): void {
  const file = openSync(path, 'r+');
  try {
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}
