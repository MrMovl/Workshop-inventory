import { bumpRevision } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import type { NewPhoto } from '../storage/photos';
import type { ParsedBackup } from './parse';
import { setLastBackup } from './reminder';

/**
 * Replaces all data with the backup, in one transaction: if anything fails, everything stays as
 * it was. Other meta values (such as the storage permission) are kept.
 */
export async function replaceAll(db: ShelfDb, backup: ParsedBackup, now = new Date()): Promise<void> {
  await db.transaction('rw', [db.categories, db.boxes, db.items, db.photos, db.meta], async () => {
    await Promise.all([db.categories.clear(), db.boxes.clear(), db.items.clear(), db.photos.clear()]);
    await db.categories.bulkAdd(backup.categories);
    // Photo ids go on counting, so an id never stands for a different picture than before.
    const withPhotoId = async <T extends { photo: NewPhoto | null }>(rows: readonly T[]) => {
      const result: (Omit<T, 'photo'> & { photoId: number | null })[] = [];
      for (const { photo, ...row } of rows) result.push({ ...row, photoId: photo ? await db.photos.add(photo) : null });
      return result;
    };
    await db.boxes.bulkAdd(await withPhotoId(backup.boxes));
    await db.items.bulkAdd(await withPhotoId(backup.items));
    // The imported file is a backup of exactly this data. Its date can lie ahead on a wrong clock.
    const at = new Date(Math.min(Date.parse(backup.summary.exportedAt), now.getTime())).toISOString();
    await setLastBackup(db, { at, revision: await bumpRevision(db) });
  });
}
