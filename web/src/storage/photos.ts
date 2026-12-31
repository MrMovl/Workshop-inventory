import type { ShelfDb } from './db';
import { LIMITS, type Photo, type PhotoMime, StorageError } from './types';

export type NewPhoto = Omit<Photo, 'id'>;

/** Recognises JPEG, PNG and WebP by their first bytes. */
export function sniffImage(data: ArrayBuffer): PhotoMime | undefined {
  const b = new Uint8Array(data, 0, Math.min(12, data.byteLength));
  const starts = (...bytes: number[]) => bytes.every((v, i) => b[i] === v);
  if (starts(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  // RIFF....WEBP
  if (starts(0x52, 0x49, 0x46, 0x46) && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return undefined;
}

/** Reads and checks a photo. Do this before a transaction: reading a Blob inside would end it. */
export async function readPhoto(blob: Blob): Promise<NewPhoto> {
  if (blob.size > LIMITS.photoBytes) throw new StorageError('photo', 'too large');
  const data = await blob.arrayBuffer();
  const mime = sniffImage(data);
  if (!mime) throw new StorageError('photo', 'not a JPEG, PNG or WebP');
  return { data, mime };
}

/** Whether there is a photo, without reading its bytes. */
export const hasPhoto = async (db: ShelfDb, id: number): Promise<boolean> => (await db.photos.where(':id').equals(id).count()) > 0;

/**
 * A photo, undefined if it does not exist, or 'unreadable' if only its bytes are lost: Chromium keeps
 * large values in files of their own, and one can be missing or damaged. Throws if the database fails
 * as a whole. Can be used in a transaction with the photos table.
 */
export async function readStoredPhoto(db: ShelfDb, id: number): Promise<Photo | undefined | 'unreadable'> {
  try {
    return await db.photos.get(id);
  } catch {
    // In one transaction, so what works after the failure proves that the connection is fine.
    return db.transaction('r', db.photos, async () => {
      try {
        return await db.photos.get(id);
      } catch {
        return (await hasPhoto(db, id)) ? 'unreadable' : undefined;
      }
    });
  }
}

/** The photo as a Blob, or undefined if it does not exist. */
export async function getPhoto(db: ShelfDb, id: number): Promise<Blob | undefined> {
  const photo = await db.photos.get(id);
  return photo && new Blob([photo.data], { type: photo.mime });
}
