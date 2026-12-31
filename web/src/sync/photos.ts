import { preparePhoto } from '../platform/image';
import type { ShelfDb } from '../storage/db';
import { hasPhoto, type NewPhoto, readStoredPhoto, sniffImage } from '../storage/photos';
import { MAX_SENT_PHOTO, patiently, type SyncApi } from './api';
import { isSyncError, SyncError } from './errors';

/** Uploads and downloads at a time. */
const PARALLEL = 3;
/** Downloads of a connection that never came about are dropped after this time. */
const STAGED_FOR = 24 * 60 * 60 * 1000;

/** Makes a large photo smaller. Replaced in tests, which have no canvas. */
export type Shrink = (photo: Blob) => Promise<Blob>;
export const shrinkPhoto: Shrink = (photo) => preparePhoto(photo);

export async function sha256(data: ArrayBuffer): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Runs `work` for all, a few at a time. After an error no new ones are started. */
export async function inParallel<T>(all: readonly T[], work: (one: T) => Promise<void>): Promise<void> {
  const rest = [...all];
  const worker = async () => {
    try {
      for (let next = rest.shift(); next !== undefined; next = rest.shift()) await work(next);
    } catch (error) {
      rest.length = 0;
      throw error;
    }
  };
  const results = await Promise.allSettled(Array.from({ length: PARALLEL }, worker));
  for (const result of results) if (result.status === 'rejected') throw result.reason;
}

/** The bytes to send for a photo. The device keeps its own. Null if it can't be made small enough. */
async function forSending(photo: NewPhoto, shrink: Shrink): Promise<{ data: ArrayBuffer; type: string } | null> {
  if (photo.data.byteLength <= MAX_SENT_PHOTO) return { data: photo.data, type: photo.mime };
  try {
    const data = await (await shrink(new Blob([photo.data], { type: photo.mime }))).arrayBuffer();
    const type = sniffImage(data);
    return type && data.byteLength <= MAX_SENT_PHOTO ? { data, type } : null;
  } catch {
    return null;
  }
}

/**
 * A hash for the record, or why there is none. bad: the server does not take it. unreadable: its bytes
 * are lost on this device, and the server does not have it either. gone: the record has changed meanwhile.
 */
export type SentPhoto = { hash: string } | 'bad' | 'unreadable' | 'full' | 'gone';

/** Brings the photos to the server that it does not have. Once it is full, no more are tried. */
export async function uploadPhotos(
  db: ShelfDb, api: SyncApi, token: string, photoIds: readonly number[], shrink: Shrink, isFull: boolean, signal: AbortSignal,
): Promise<Map<number, SentPhoto>> {
  const result = new Map<number, SentPhoto>();
  let full = isFull;

  /** Photos made smaller, which takes a while. The others are read again when they are sent. */
  const smaller = new Map<number, { data: ArrayBuffer; type: string; hash: string }>();

  /** Notes the hash. Returns null and notes why if there are no bytes to send. */
  const prepare = async (photoId: number) => {
    const ready = smaller.get(photoId);
    if (ready) return ready;
    const photo = await readStoredPhoto(db, photoId);
    if (photo === 'unreadable') {
      result.set(photoId, photo);
      return null;
    }
    const bytes = photo && (await forSending(photo, shrink));
    if (!bytes) {
      result.set(photoId, photo ? 'bad' : 'gone');
      return null;
    }
    const sent = { ...bytes, hash: await sha256(bytes.data) };
    if (bytes.data !== photo.data) smaller.set(photoId, sent);
    // The bytes behind an id never change, so the hash is worth keeping.
    await db.photoHashes.put({ photoId, hash: sent.hash });
    result.set(photoId, { hash: sent.hash });
    return sent;
  };

  for (const photoId of photoIds) {
    if (signal.aborted) break;
    const known = await db.photoHashes.get(photoId);
    if (known) result.set(photoId, { hash: known.hash });
    else await prepare(photoId);
  }
  const hashOf = (photoId: number) => {
    const sent = result.get(photoId);
    return typeof sent === 'object' ? sent.hash : undefined;
  };
  const hashes = new Set(photoIds.flatMap((id) => hashOf(id) ?? []));
  if (!hashes.size) return result;
  const missing = new Set(await api.missingPhotos(token, [...hashes], signal));

  await inParallel(photoIds, async (photoId) => {
    const hash = hashOf(photoId);
    if (hash === undefined || !missing.has(hash)) return;
    if (full) return void result.set(photoId, 'full');
    const photo = await prepare(photoId);
    if (!photo) return;
    try {
      await api.putPhoto(token, photo.hash, photo, signal);
    } catch (error) {
      if (isSyncError(error, 'full')) {
        full = true;
        result.set(photoId, 'full');
      } else if (isSyncError(error, 'invalid', 'tooLarge')) result.set(photoId, 'bad');
      else throw error;
    }
  });
  return result;
}

export interface Downloaded {
  /** Hashes the server can't deliver. */
  unavailable: ReadonlySet<string>;
  /** Photos on this device that can't be read any more, and must not be used for a hash. */
  unreadable: ReadonlySet<number>;
}

/**
 * Downloads the photos this device does not have yet and stages them: they are in the photos table,
 * but no box or item uses them. What is there stays there when the connection breaks, so the next
 * try goes on from here.
 */
export async function downloadPhotos(
  db: ShelfDb, api: SyncApi, token: string, hashes: ReadonlySet<string>, signal: AbortSignal, report: (done: number, total: number) => void,
): Promise<Downloaded> {
  const unavailable = new Set<string>();
  const wanted: string[] = [];
  const unreadable = new Set<number>();
  const here = new Set<string>();
  for (const { photoId, hash } of await db.photoHashes.toArray()) {
    if (signal.aborted) throw new SyncError('cancelled');
    if (!hashes.has(hash)) continue;
    // Read, not only looked for: what is taken from here must be good.
    const photo = await readStoredPhoto(db, photoId);
    if (photo === 'unreadable') unreadable.add(photoId);
    else if (photo) here.add(hash);
  }
  for (const hash of hashes) if (!here.has(hash)) wanted.push(hash);
  let done = hashes.size - wanted.length;
  report(done, hashes.size);
  await inParallel(wanted, async (hash) => {
    const photo = await download(api, token, hash, signal);
    if (photo) {
      await db.transaction('rw', db.photos, db.photoHashes, async () => {
        await db.photoHashes.put({ photoId: await db.photos.add(photo), hash, staged: Date.now() });
      });
    } else unavailable.add(hash);
    report(++done, hashes.size);
  });
  return { unavailable, unreadable };
}

async function download(api: SyncApi, token: string, hash: string, signal: AbortSignal): Promise<NewPhoto | null> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const data = await patiently(signal, () => api.getPhoto(token, hash, signal));
      const mime = sniffImage(data);
      if (mime && (await sha256(data)) === hash) return { data, mime };
    } catch (error) {
      if (!isSyncError(error, 'notFound')) throw error;
      return null;
    }
  }
  return null;
}

/** Removes the hashes of photos that are gone. */
export async function dropOldHashes(db: ShelfDb): Promise<void> {
  await db.transaction('rw', db.photos, db.photoHashes, async () => {
    const photoIds = new Set(await db.photos.toCollection().primaryKeys());
    await db.photoHashes.bulkDelete((await db.photoHashes.toCollection().primaryKeys()).filter((id) => !photoIds.has(id)));
  });
}

/** Removes downloads that no box or item uses: all, or only old ones, which no other tab still needs. */
export async function dropStagedPhotos(db: ShelfDb, which: 'all' | 'old'): Promise<void> {
  const until = which === 'all' ? Infinity : Date.now() - STAGED_FOR;
  if (!(await db.photoHashes.where('staged').below(until).count())) return;
  await db.transaction('rw', db.photos, db.photoHashes, async () => {
    const ids = await db.photoHashes.where('staged').below(until).primaryKeys();
    await db.photos.bulkDelete(ids);
    await db.photoHashes.bulkDelete(ids);
  });
}

/** A photo that should have been downloaded is not there any more, for example after an import in another tab. */
export class PhotoLost extends Error {}

/**
 * For use inside a transaction: finds the photo for each record. Every record has a photo row of its
 * own, since deleting the record deletes it; so the second user of a picture gets a copy.
 * With `replacing`, photos of the old data can be used again too.
 */
export function photoPlacer(db: ShelfDb, { unavailable, unreadable }: Downloaded, replacing: boolean) {
  const used = new Set<number>();
  const place = async (hash: string | null): Promise<number | null> => {
    if (hash === null || unavailable.has(hash)) return null;
    let source: number | undefined;
    for (const { photoId, staged } of await db.photoHashes.where('hash').equals(hash).toArray()) {
      if (unreadable.has(photoId) || !(await hasPhoto(db, photoId))) continue;
      source = photoId;
      if (used.has(photoId) || !(replacing || staged !== undefined)) continue;
      used.add(photoId);
      if (staged !== undefined) await db.photoHashes.put({ photoId, hash });
      return photoId;
    }
    // If it can't be read, the transaction is lost too. The next round finds out why.
    const photo = source === undefined ? undefined : await db.photos.get(source).catch(() => undefined);
    if (!photo) throw new PhotoLost();
    const copy = await db.photos.add({ data: photo.data, mime: photo.mime });
    await db.photoHashes.put({ photoId: copy, hash });
    used.add(copy);
    return copy;
  };
  return { place, used };
}
