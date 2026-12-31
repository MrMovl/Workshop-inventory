import { getRevision } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import { parseCreatedAt } from '../storage/time';
import { getConnection } from '../sync/connection';
import { getPendingSince } from '../sync/outbox';

const LAST_BACKUP = 'lastBackup';
export const REMINDER_DAYS = 14;
const REMINDER_MS = REMINDER_DAYS * 24 * 60 * 60 * 1000;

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
 * one, the oldest entry) is at least 14 days old. Never while automatic backup does the job.
 */
export function isBackupReminderDue(db: ShelfDb, now = new Date()): Promise<boolean> {
  return db.transaction('r', db.boxes, db.items, db.meta, db.outbox, async () => {
    const oldest = [await db.boxes.orderBy('createdAt').first(), await db.items.orderBy('createdAt').first()]
      .flatMap((row) => row?.createdAt ?? [])
      .sort()[0];
    if (oldest === undefined) return false;
    if (await isBackedUpBySync(db, now.getTime())) return false;
    const last = await getLastBackup(db);
    if (last && last.revision === (await getRevision(db))) return false;
    const since = last ? new Date(last.at) : parseCreatedAt(oldest);
    return now.getTime() - since.getTime() >= REMINDER_MS;
  });
}

/** On, succeeded within the last 14 days, and no change has waited for longer than that. */
async function isBackedUpBySync(db: ShelfDb, now: number): Promise<boolean> {
  const connection = await getConnection(db);
  if (connection?.state !== 'active' && connection?.state !== 'activating') return false;
  const isRecent = (time: number) => now - time < REMINDER_MS;
  const pendingSince = await getPendingSince(db);
  return connection.lastSuccessAt !== null && isRecent(connection.lastSuccessAt) && (pendingSince === null || isRecent(pendingSince));
}
