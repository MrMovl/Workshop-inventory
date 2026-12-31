import { changed, deleted, recordChanges, touch } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import type { NewPhoto } from '../storage/photos';
import type { OutboxRow, RecordKind } from '../storage/types';
import type { ParsedBackup } from './parse';
import { setLastBackup } from './reminder';

/**
 * Replaces all data with the backup, in one transaction: if anything fails, everything stays as
 * it was. Other meta values (such as the storage permission) are kept. For sync the old records are
 * deleted and those of the file are new.
 */
export async function replaceAll(db: ShelfDb, backup: ParsedBackup, now = new Date()): Promise<void> {
  await db.transaction('rw', [db.categories, db.boxes, db.items, db.photos, db.meta, db.outbox], async () => {
    const marks: OutboxRow[] = [];
    // Row by row, not the whole tables: they are only needed for their uid.
    await db.items.each((row) => void marks.push(deleted('item', row)));
    await db.boxes.each((row) => void marks.push(deleted('box', row)));
    await db.categories.each((row) => void marks.push(deleted('category', row)));
    const fresh = <T extends object>(kind: RecordKind, row: T) => {
      const sync = touch();
      marks.push(changed(kind, sync));
      return { ...row, ...sync };
    };
    await Promise.all([db.categories.clear(), db.boxes.clear(), db.items.clear(), db.photos.clear()]);
    await db.categories.bulkAdd(backup.categories.map((row) => fresh('category', row)));
    // Photo ids go on counting, so an id never stands for a different picture than before.
    const withPhotoId = async <T extends { photo: NewPhoto | null }>(kind: RecordKind, rows: readonly T[]) => {
      const result: (Omit<T, 'photo'> & { photoId: number | null })[] = [];
      for (const { photo, ...row } of rows) result.push({ ...fresh(kind, row), photoId: photo ? await db.photos.add(photo) : null });
      return result;
    };
    await db.boxes.bulkAdd(await withPhotoId('box', backup.boxes));
    await db.items.bulkAdd(await withPhotoId('item', backup.items));
    // The imported file is a backup of exactly this data. Its date can lie ahead on a wrong clock.
    const at = new Date(Math.min(Date.parse(backup.summary.exportedAt), now.getTime())).toISOString();
    await setLastBackup(db, { at, revision: await recordChanges(db, marks) });
  });
}
