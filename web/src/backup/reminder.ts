import { getRevision } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import { parseCreatedAt } from '../storage/time';

const LAST_BACKUP = 'lastBackup';
export const REMINDER_DAYS = 14;

interface LastBackup {
  /** ISO 8601 */
  at: string;
  /** The state of the data in that backup, see storage/changes.ts. */
  revision: number;
}

export async function setLastBackup(db: ShelfDb, value: LastBackup): Promise<void> {
  await db.meta.put({ key: LAST_BACKUP, value });
}

async function getLastBackup(db: ShelfDb): Promise<LastBackup | undefined> {
  return (await db.meta.get(LAST_BACKUP))?.value as LastBackup | undefined;
}

/** When the last saved (or imported) backup was made, or undefined if there is none. */
export async function lastBackupAt(db: ShelfDb): Promise<Date | undefined> {
  const last = await getLastBackup(db);
  return last && new Date(last.at);
}

/**
 * True when there is data, something changed since the last backup, and that backup (or, without
 * one, the oldest entry) is at least 14 days old.
 */
export function isBackupReminderDue(db: ShelfDb, now = new Date()): Promise<boolean> {
  return db.transaction('r', db.boxes, db.items, db.meta, async () => {
    const oldest = [await db.boxes.orderBy('createdAt').first(), await db.items.orderBy('createdAt').first()]
      .flatMap((row) => row?.createdAt ?? [])
      .sort()[0];
    if (oldest === undefined) return false;
    const last = await getLastBackup(db);
    if (last && last.revision === (await getRevision(db))) return false;
    const since = last ? new Date(last.at) : parseCreatedAt(oldest);
    return now.getTime() - since.getTime() >= REMINDER_DAYS * 24 * 60 * 60 * 1000;
  });
}
