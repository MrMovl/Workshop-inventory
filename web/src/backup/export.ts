import { getRevision } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import { toBase64 } from './base64';
import { BACKUP_LIMITS, BACKUP_VERSION, BackupError, type BoxRecord, type ItemRecord } from './format';
import { setLastBackup } from './reminder';

export interface CreatedBackup {
  /** `shelfmate-backup-….json` */
  filename: string;
  blob: Blob;
  exportedAt: string;
  /** The state of the data the file holds; recordBackupSaved needs it. */
  revision: number;
}

/**
 * Makes the backup file. Nothing is recorded yet: save the file with saveJsonFile, and when that
 * says shared or downloaded, call recordBackupSaved.
 */
export async function createBackup(db: ShelfDb, now = new Date()): Promise<CreatedBackup> {
  const exportedAt = now.toISOString();
  // One text per row, joined by the Blob, so the whole file never has to fit in one string here.
  const parts: string[] = [];
  const list = (name: string, rows: string[]) => {
    parts.push(`,${JSON.stringify(name)}:[`);
    rows.forEach((row, i) => parts.push(i ? `,${row}` : row));
    parts.push(']');
  };

  const revision = await db.transaction('r', [db.categories, db.boxes, db.items, db.photos, db.meta], async () => {
    const photoFields = async (kind: 'box' | 'item', id: number, photoId: number | null) => {
      const photo = photoId === null ? undefined : await db.photos.get(photoId);
      if (!photo) return { photoUri: null, photoData: null };
      const extension = photo.mime === 'image/jpeg' ? 'jpg' : photo.mime.slice('image/'.length);
      return { photoUri: `photo_${kind}_${id}.${extension}`, photoData: toBase64(photo.data) };
    };

    parts.push(`{"version":${BACKUP_VERSION},"exportedAt":${JSON.stringify(exportedAt)}`);
    list('categories', (await db.categories.toArray()).map((category) => JSON.stringify(category)));
    const boxes: string[] = [];
    for (const { photoId, ...box } of await db.boxes.toArray()) {
      boxes.push(JSON.stringify({ ...box, ...(await photoFields('box', box.id, photoId)) } satisfies BoxRecord));
    }
    list('boxes', boxes);
    const items: string[] = [];
    for (const { photoId, ...item } of await db.items.toArray()) {
      items.push(JSON.stringify({ ...item, ...(await photoFields('item', item.id, photoId)) } satisfies ItemRecord));
    }
    list('items', items);
    parts.push('}');
    return getRevision(db);
  });

  const blob = new Blob(parts, { type: 'application/json' });
  // Better no file than one that cannot be read back.
  if (blob.size > BACKUP_LIMITS.fileBytes) throw new BackupError('tooLarge');
  return { filename: `shelfmate-backup-${exportedAt.replace(/[:.]/g, '-')}.json`, blob, exportedAt, revision };
}

/** Records that the file really left the app (shared or downloaded, not cancelled). */
export function recordBackupSaved(db: ShelfDb, backup: Pick<CreatedBackup, 'exportedAt' | 'revision'>): Promise<void> {
  return setLastBackup(db, { at: backup.exportedAt, revision: backup.revision });
}
