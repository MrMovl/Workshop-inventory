import { getRevision } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import { readStoredPhoto } from '../storage/photos';
import { toBase64 } from './base64';
import { BACKUP_LIMITS, BACKUP_VERSION, BackupError, type BoxRecord, type CategoryRecord, type ItemRecord } from './format';
import { setLastBackup } from './reminder';

export interface CreatedBackup {
  /** `shelfmate-backup-….json` */
  filename: string;
  blob: Blob;
  exportedAt: string;
  /** The state of the data the file holds; recordBackupSaved needs it. */
  revision: number;
  /** Photos that the browser can't read any more. Their boxes and items are in the file, without them. */
  missingPhotos: number;
}

/**
 * Makes the backup file. Nothing is recorded yet: save the file with saveJsonFile, and when that
 * says shared or downloaded, call recordBackupSaved.
 */
export async function createBackup(db: ShelfDb, now = new Date()): Promise<CreatedBackup> {
  const exportedAt = now.toISOString();
  // Joined by the Blob, so the whole file never has to fit in one string here.
  const parts: BlobPart[] = [];
  /** A row with a photo becomes a Blob at once: the browser can keep that outside the page's memory. */
  const addRow = (row: CategoryRecord | BoxRecord | ItemRecord, i: number) => {
    const text = `${i ? ',' : ''}${JSON.stringify(row)}`;
    parts.push('photoData' in row && row.photoData ? new Blob([text]) : text);
  };

  let missingPhotos = 0;
  const revision = await db.transaction('r', [db.categories, db.boxes, db.items, db.photos, db.meta], async () => {
    const photoFields = async (kind: 'box' | 'item', id: number, photoId: number | null) => {
      const photo = photoId === null ? undefined : await readStoredPhoto(db, photoId);
      if (photo === 'unreadable') missingPhotos++;
      if (!photo || photo === 'unreadable') return { photoUri: null, photoData: null };
      const extension = photo.mime === 'image/jpeg' ? 'jpg' : photo.mime.slice('image/'.length);
      return { photoUri: `photo_${kind}_${id}.${extension}`, photoData: toBase64(photo.data) };
    };

    parts.push(`{"version":${BACKUP_VERSION},"exportedAt":${JSON.stringify(exportedAt)}`);
    parts.push(',"categories":[');
    for (const [i, { uid, updatedAt, ...category }] of (await db.categories.toArray()).entries()) addRow(category, i);
    parts.push('],"boxes":[');
    for (const [i, { photoId, uid, updatedAt, ...box }] of (await db.boxes.toArray()).entries()) {
      addRow({ ...box, ...(await photoFields('box', box.id, photoId)) }, i);
    }
    parts.push('],"items":[');
    for (const [i, { photoId, uid, updatedAt, ...item }] of (await db.items.toArray()).entries()) {
      addRow({ ...item, ...(await photoFields('item', item.id, photoId)) }, i);
    }
    parts.push(']}');
    return getRevision(db);
  });

  const blob = new Blob(parts, { type: 'application/json' });
  // Better no file than one that cannot be read back.
  if (blob.size > BACKUP_LIMITS.fileBytes) throw new BackupError('tooLarge');
  return { filename: `shelfmate-backup-${exportedAt.replace(/[:.]/g, '-')}.json`, blob, exportedAt, revision, missingPhotos };
}

/** Records that the file really left the app (shared or downloaded, not cancelled). */
export function recordBackupSaved(db: ShelfDb, backup: Pick<CreatedBackup, 'exportedAt' | 'revision'>): Promise<void> {
  return setLastBackup(db, { at: backup.exportedAt, revision: backup.revision });
}
