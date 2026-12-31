import { changed, getRevision, MARKED_REVISION, stamp, touch } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import type { Box, Category, Item, OutboxRow, RecordKind } from '../storage/types';
import { BATCH } from './api';
import { requireCurrent } from './connection';
import type { Change } from './wire';

/** Photos are uploaded before their records, so with fewer of them the progress is kept more often. */
const PHOTOS_PER_BATCH = 24;
/** Stands for a hash when counting bytes. */
const ANY_HASH = '0'.repeat(64);

/** A record read for sending. */
export interface Outgoing {
  mark: OutboxRow;
  /** Without the photo, which comes from photoId. */
  change: Change;
  photoId: number | null;
  /** Missing: 'sent'. */
  outcome?: Outcome;
}

const tables = (db: ShelfDb) => [db.categories, db.boxes, db.items] as const;
const kinds: readonly RecordKind[] = ['category', 'box', 'item'];

export async function isMarkingComplete(db: ShelfDb): Promise<boolean> {
  return (await db.meta.get(MARKED_REVISION))?.value === (await getRevision(db));
}

/** When the oldest change that is not completely on the server was made, or null if there is none. */
export async function getPendingSince(db: ShelfDb): Promise<number | null> {
  let since: number | null = null;
  await db.outbox.each(({ updatedAt }) => void (since = Math.min(since ?? updatedAt, updatedAt)));
  return since;
}

/** Call inside a transaction, when every record that differs from the server has its mark. */
export async function setMarkingComplete(db: ShelfDb): Promise<void> {
  await db.meta.put({ key: MARKED_REVISION, value: await getRevision(db) });
}

/**
 * Marks every record, and as deleted what the server has beyond them. Call inside a transaction.
 * `newerThan` tells which updatedAt a record must exceed on the server.
 */
export async function markEverything(db: ShelfDb, newerThan: (uid: string) => number = () => 0): Promise<void> {
  const marks: OutboxRow[] = [];
  const here = new Set<string>();
  for (const [i, table] of tables(db).entries()) {
    const rows: { id: number; uid?: string; updatedAt?: number }[] = await table.toArray();
    for (const row of rows) {
      const next = touch(row);
      next.updatedAt = Math.max(next.updatedAt, newerThan(next.uid) + 1);
      await table.update(row.id, next);
      here.add(next.uid);
      marks.push(changed(kinds[i]!, next));
    }
  }
  const before = new Map((await db.outbox.toArray()).map((mark) => [mark.uid, mark]));
  for (const { uid, kind } of [...(await db.synced.toArray()), ...before.values()]) {
    if (here.has(uid)) continue;
    here.add(uid);
    marks.push({ kind, uid, updatedAt: Math.max(stamp(before.get(uid)?.updatedAt), newerThan(uid) + 1), gone: true });
  }
  await db.outbox.clear();
  await db.outbox.bulkPut(marks);
  await setMarkingComplete(db);
}

/**
 * An open tab with version 0.1 leaves no marks. Its changes show in the revision, but not which
 * records they were, so then everything is sent again.
 */
export async function findUnmarkedChanges(db: ShelfDb, token: string): Promise<void> {
  await db.transaction('rw', [...tables(db), db.meta, db.outbox, db.synced], async () => {
    await requireCurrent(db, token);
    if (!(await isMarkingComplete(db))) await markEverything(db);
  });
}

export interface Selection {
  /** Changed records, or deleted ones. */
  gone: boolean;
  /** Marks to leave out, see markKey. */
  skip: ReadonlySet<string>;
}

/** A mark for exactly this change of a record. */
export const markKey = ({ uid, updatedAt }: OutboxRow): string => `${uid} ${updatedAt}`;

const ORDER: Record<RecordKind, number> = { category: 0, box: 1, item: 2 };
const encoder = new TextEncoder();

/**
 * The next records to send, as many as fit in one call. Categories come before boxes and boxes
 * before items, and the other way round for deleted ones, so the space is never without a box that
 * its items need.
 */
export function readBatch(db: ShelfDb, { gone, skip }: Selection): Promise<Outgoing[]> {
  return db.transaction('r', [...tables(db), db.outbox, db.photos], async () => {
    const marks = (await db.outbox.toArray())
      .filter((mark) => !mark.problem && Boolean(mark.gone) === gone && !skip.has(markKey(mark)))
      .sort((a, b) => (ORDER[a.kind] - ORDER[b.kind]) * (gone ? -1 : 1));
    const batch: Outgoing[] = [];
    let bytes = 100;
    let photos = 0;
    for (const mark of marks) {
      const outgoing = await readRecord(db, mark);
      bytes += encoder.encode(JSON.stringify(outgoing.change)).length + 1;
      if (outgoing.photoId !== null) {
        photos++;
        bytes += ANY_HASH.length;
      }
      if (batch.length && (bytes > BATCH.bytes || photos > PHOTOS_PER_BATCH)) break;
      batch.push(outgoing);
      if (batch.length === BATCH.changes) break;
    }
    return batch;
  });
}

async function readRecord(db: ShelfDb, mark: OutboxRow): Promise<Outgoing> {
  const { kind, uid, updatedAt } = mark;
  const nothing: Outgoing = { mark, change: { kind, uid, updatedAt, data: null }, photoId: null };
  if (mark.gone) return nothing;
  // Every deletion marks its record, so a missing row is one that was deleted without a mark.
  if (kind === 'category') {
    const row: Category | undefined = await db.categories.where('uid').equals(uid).first();
    return row ? { ...nothing, change: { kind, uid, updatedAt, data: { name: row.name, color: row.color, createdAt: row.createdAt } } } : nothing;
  }
  if (kind === 'box') {
    const row: Box | undefined = await db.boxes.where('uid').equals(uid).first();
    if (!row) return nothing;
    const category = row.categoryId === null ? undefined : await db.categories.get(row.categoryId);
    const { name, description, createdAt } = row;
    return {
      mark,
      change: { kind, uid, updatedAt, data: { name, description, category: category?.uid ?? null, photo: null, createdAt } },
      photoId: await existingPhoto(db, row.photoId),
    };
  }
  const row: Item | undefined = await db.items.where('uid').equals(uid).first();
  if (!row) return nothing;
  const { name, description, amount, createdAt } = row;
  // Without a box the server refuses it, and the status shows it. Storage does not let this happen.
  const box = (await db.boxes.get(row.boxId))?.uid ?? '';
  return {
    mark,
    change: { kind, uid, updatedAt, data: { box, name, description, photo: null, amount, createdAt } },
    photoId: await existingPhoto(db, row.photoId),
  };
}

async function existingPhoto(db: ShelfDb, id: number | null): Promise<number | null> {
  return id !== null && (await hasPhoto(db, id)) ? id : null;
}

/** Without reading its bytes. */
export const hasPhoto = async (db: ShelfDb, id: number): Promise<boolean> => (await db.photos.where(':id').equals(id).count()) > 0;

/** What became of a sent change: 'sent' is done, 'kept' has to be sent again later. */
export type Outcome = 'sent' | 'kept' | 'refused' | 'photo';

/** Clears the marks of what was sent, except for records that have changed since they were read. */
export function settle(db: ShelfDb, token: string, results: readonly { mark: OutboxRow; outcome: Outcome }[]): Promise<void> {
  return db.transaction('rw', db.meta, db.outbox, db.synced, async () => {
    await requireCurrent(db, token);
    for (const { mark, outcome } of results) {
      if (outcome !== 'refused') {
        if (mark.gone) await db.synced.delete(mark.uid);
        else await db.synced.put({ uid: mark.uid, kind: mark.kind });
      }
      if (outcome === 'kept' || !(await isUnchanged(db, mark))) continue;
      if (outcome === 'sent') await db.outbox.delete(mark.uid);
      else await db.outbox.update(mark.uid, { problem: outcome });
    }
  });
}

export async function isUnchanged(db: ShelfDb, mark: OutboxRow): Promise<boolean> {
  const now = await db.outbox.get(mark.uid);
  return now?.updatedAt === mark.updatedAt && now.gone === mark.gone;
}
