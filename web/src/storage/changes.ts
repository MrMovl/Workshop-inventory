import type { ShelfDb } from './db';

const REVISION = 'revision';

/** Counts the changes to the data. The backup reminder compares it with the last backup's. */
export async function getRevision(db: ShelfDb): Promise<number> {
  const value = (await db.meta.get(REVISION))?.value;
  return typeof value === 'number' ? value : 0;
}

/** Call inside the transaction of every change to categories, boxes, items or photos. */
export async function bumpRevision(db: ShelfDb): Promise<number> {
  const next = (await getRevision(db)) + 1;
  await db.meta.put({ key: REVISION, value: next });
  return next;
}
