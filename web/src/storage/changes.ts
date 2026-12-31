import type { ShelfDb } from './db';
import type { OutboxRow, RecordKind, SyncStamp } from './types';
import { newUid } from './uid';

const REVISION = 'revision';
/** Meta key of the connection to a sync space (../sync/connection.ts). Missing: sync is off. */
export const CONNECTION = 'sync';
/**
 * Meta key of the revision up to which every change has its mark in the outbox. It stays behind
 * when an open tab with version 0.1 changes something, since that one makes no marks.
 */
export const MARKED_REVISION = 'syncRevision';

/** Counts the changes to the data. The backup reminder compares it with the last backup's. */
export async function getRevision(db: ShelfDb): Promise<number> {
  const value = (await db.meta.get(REVISION))?.value;
  return typeof value === 'number' ? value : 0;
}

/** Only for changes that sync must not send. All others call recordChanges. */
export async function bumpRevision(db: ShelfDb): Promise<number> {
  const next = (await getRevision(db)) + 1;
  await db.meta.put({ key: REVISION, value: next });
  return next;
}

/** The time of a change: now, but always later than the previous one, also when the clock was set back. */
export const stamp = (previous = 0): number => Math.max(Date.now(), previous + 1);

/** The sync fields for a new row, or for one that changes now. Rows of version 0.1 may have none. */
export const touch = (row?: Partial<SyncStamp>): SyncStamp => ({ uid: row?.uid ?? newUid(), updatedAt: stamp(row?.updatedAt) });

/** The mark for a row that is written with the given fields from `touch`. */
export const changed = (kind: RecordKind, { uid, updatedAt }: SyncStamp): OutboxRow => ({ kind, uid, updatedAt });

/** The mark for a row that is deleted. */
export const deleted = (kind: RecordKind, row: Partial<SyncStamp>): OutboxRow => ({ kind, ...touch(row), gone: true });

/**
 * Call inside the transaction of every change to categories, boxes, items or photos; it needs
 * `meta` and `outbox`. Counts the change and, only while connected, marks the records for sending.
 */
export async function recordChanges(db: ShelfDb, marks: readonly OutboxRow[]): Promise<number> {
  const before = await getRevision(db);
  const revision = await bumpRevision(db);
  if (await db.meta.get(CONNECTION)) {
    await db.outbox.bulkPut(marks);
    // If something unmarked happened before, the gap must stay visible.
    if ((await db.meta.get(MARKED_REVISION))?.value === before) await db.meta.put({ key: MARKED_REVISION, value: revision });
  }
  return revision;
}
