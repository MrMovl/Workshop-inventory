import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, renameSync, rmSync, unlinkSync } from 'node:fs';
import { open, readdir, stat, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { HASH } from './changes.ts';
import { ApiError } from './errors.ts';
import { isOverQuota } from './records.ts';
import { sha256 } from './secrets.ts';
import { requireActive, type Device } from './spaces.ts';
import { DAY, type Store } from './store.ts';

const HOUR = 60 * 60 * 1000;

/** The type by content. Undefined for anything but JPEG, PNG and WebP. */
export function photoType(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  return undefined;
}

/**
 * Stores a photo for the device's space. The file is written even if another space already has it:
 * neither the answer nor the time it takes may tell. It also repairs a damaged file.
 */
export async function savePhoto(store: Store, device: Device, hash: string, bytes: Buffer): Promise<void> {
  const mime = photoType(bytes);
  if (!mime || sha256(bytes) !== hash) throw new ApiError('invalid');
  requireRoom(store, device, hash, bytes.length);

  const temp = join(store.tempDir, randomUUID());
  try {
    const file = await open(temp, 'wx', 0o600);
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
    // The write lock keeps clean-up, also from another process, away from the file until its row is there.
    store.transaction(() => {
      requireActive(store, device);
      requireRoom(store, device, hash, bytes.length);
      renameSync(temp, join(store.photoDir, hash));
      syncDir(store.photoDir);
      const now = store.now();
      if (hasRow(store, device.spaceId, hash)) {
        markWanted(store, device.spaceId, hash, now);
        return;
      }
      store.run(
        'INSERT INTO photos (space_id, hash, mime, size, unused_since) VALUES (?, ?, ?, ?, ?)',
        device.spaceId,
        hash,
        mime,
        bytes.length,
        now,
      );
      store.run('UPDATE spaces SET photo_bytes = photo_bytes + ? WHERE id = ?', bytes.length, device.spaceId);
    });
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

/** Which of these the space does not have. Those it has get another 30 days, as they are about to be named. */
export function missingPhotos(store: Store, spaceId: number, hashes: string[]): string[] {
  const now = store.now();
  return store.transaction(() =>
    [...new Set(hashes)].filter((hash) => {
      if (!hasRow(store, spaceId, hash) || !existsSync(join(store.photoDir, hash))) return true;
      markWanted(store, spaceId, hash, now - DAY);
      return false;
    }),
  );
}

/** Opens a photo of the space. The caller closes the file. */
export async function openPhoto(
  store: Store,
  spaceId: number,
  hash: string,
): Promise<{ file: FileHandle; mime: string; size: number }> {
  const row = store.get<{ mime: string; size: number }>(
    'SELECT mime, size FROM photos WHERE space_id = ? AND hash = ?',
    spaceId,
    hash,
  );
  if (!row) throw new ApiError('notFound');
  try {
    return { file: await open(join(store.photoDir, hash)), ...row };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new ApiError('notFound');
    throw error;
  }
}

/** Removes photo files that no space has, and temporary files left by a crash. */
export async function sweepFiles(store: Store, signal?: AbortSignal): Promise<void> {
  for (const name of await readdir(store.photoDir)) {
    if (signal?.aborted) return;
    if (!HASH.test(name) || isKnown(store, name)) continue;
    store.transaction(() => {
      if (!isKnown(store, name)) rmSync(join(store.photoDir, name), { force: true });
    });
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (const name of await readdir(store.tempDir)) {
    const path = join(store.tempDir, name);
    const info = await stat(path).catch(() => undefined);
    // By the real clock, as the file's time is. Younger ones may still be in use.
    if (info && Date.now() - info.mtimeMs > HOUR) rmSync(path, { force: true });
  }
}

/** Throws unless files can be made here. */
export function checkWritable(store: Store): void {
  const path = join(store.tempDir, randomUUID());
  closeSync(openSync(path, 'wx', 0o600));
  unlinkSync(path);
}

export function syncDir(path: string): void {
  const dir = openSync(path, 'r');
  try {
    fsyncSync(dir);
  } finally {
    closeSync(dir);
  }
}

function requireRoom(store: Store, device: Device, hash: string, size: number): void {
  if (!hasRow(store, device.spaceId, hash) && isOverQuota(store, device.spaceId, size)) throw new ApiError('full');
}

function hasRow(store: Store, spaceId: number, hash: string): boolean {
  return store.get('SELECT 1 FROM photos WHERE space_id = ? AND hash = ?', spaceId, hash) !== undefined;
}

function isKnown(store: Store, hash: string): boolean {
  return store.get('SELECT 1 FROM photos WHERE hash = ?', hash) !== undefined;
}

/** Starts the 30 days of an unused photo again, if they began before `before`. */
function markWanted(store: Store, spaceId: number, hash: string, before: number): void {
  store.run(
    'UPDATE photos SET unused_since = ? WHERE space_id = ? AND hash = ? AND unused_since < ?',
    store.now(),
    spaceId,
    hash,
    before,
  );
}
