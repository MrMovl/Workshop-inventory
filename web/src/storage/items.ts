import { changed, deleted, recordChanges, touch } from './changes';
import { checkAmount, checkDescription, checkName, isOther } from './check';
import type { ShelfDb } from './db';
import { readPhoto } from './photos';
import { toCreatedAt } from './time';
import { type Item, StorageError } from './types';

export interface ItemInput {
  boxId: number;
  name: string;
  description?: string;
  /** A whole number from 1. Default 1. */
  amount?: number;
  /** On update: leave out to keep the photo, null to remove it, a Blob to replace it. */
  photo?: Blob | null;
}

export type ItemWithBox = Item & { boxName: string };

export function countItems(db: ShelfDb): Promise<number> {
  return db.items.count();
}

/** How many items each box holds (entries, not amounts). Empty boxes are missing from the map. */
export async function itemCounts(db: ShelfDb): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  for (const boxId of (await db.items.orderBy('boxId').keys()) as number[]) counts.set(boxId, (counts.get(boxId) ?? 0) + 1);
  return counts;
}

/** All items, newest first. */
export function listItems(db: ShelfDb): Promise<Item[]> {
  return db.items.orderBy('createdAt').reverse().toArray();
}

/** The items of a box, newest first. */
export async function listItemsOfBox(db: ShelfDb, boxId: number): Promise<Item[]> {
  return (await db.items.where('boxId').equals(boxId).sortBy('createdAt')).reverse();
}

/** The newest items, each with its box name. */
export async function recentItems(db: ShelfDb, limit = 10): Promise<ItemWithBox[]> {
  return db.transaction('r', db.items, db.boxes, async () => {
    const items = await db.items.orderBy('createdAt').reverse().limit(limit).toArray();
    const boxes = await db.boxes.bulkGet(items.map((item) => item.boxId));
    return items.map((item, i) => ({ ...item, boxName: boxes[i]?.name ?? '' }));
  });
}

export function getItem(db: ShelfDb, id: number): Promise<Item | undefined> {
  return db.items.get(id);
}

export async function createItem(db: ShelfDb, input: ItemInput): Promise<number> {
  const { boxId } = input;
  const name = checkName(input.name);
  const description = checkDescription(input.description ?? '');
  const amount = checkAmount(input.amount ?? 1);
  const photo = input.photo ? await readPhoto(input.photo) : null;
  return db.transaction('rw', db.items, db.boxes, db.photos, db.meta, db.outbox, async () => {
    await requireBox(db, boxId);
    const photoId = photo ? await db.photos.add(photo) : null;
    const sync = touch();
    await recordChanges(db, [changed('item', sync)]);
    return db.items.add({ boxId, name, description, amount, photoId, createdAt: toCreatedAt(new Date()), ...sync });
  });
}

/**
 * Changes the given fields. An import in another tab can give the id to a different item: with
 * `createdAt`, that one counts as not found.
 */
export async function updateItem(db: ShelfDb, id: number, patch: Partial<ItemInput>, createdAt?: string): Promise<void> {
  const changes: Partial<Item> = {};
  if (patch.boxId !== undefined) changes.boxId = patch.boxId;
  if (patch.name !== undefined) changes.name = checkName(patch.name);
  if (patch.description !== undefined) changes.description = checkDescription(patch.description);
  if (patch.amount !== undefined) changes.amount = checkAmount(patch.amount);
  const photo = patch.photo ? await readPhoto(patch.photo) : patch.photo;
  await db.transaction('rw', db.items, db.boxes, db.photos, db.meta, db.outbox, async () => {
    const item = await db.items.get(id);
    if (!item || isOther(item, createdAt)) throw new StorageError('notFound', `item ${id}`);
    if (changes.boxId !== undefined) await requireBox(db, changes.boxId);
    if (photo !== undefined) {
      if (item.photoId !== null) await db.photos.delete(item.photoId);
      changes.photoId = photo ? await db.photos.add(photo) : null;
    }
    const sync = touch(item);
    await db.items.update(id, { ...changes, ...sync });
    await recordChanges(db, [changed('item', sync)]);
  });
}

export function moveItem(db: ShelfDb, id: number, boxId: number): Promise<void> {
  return updateItem(db, id, { boxId });
}

/** Deletes an item and its photo. `createdAt` as in updateItem. */
export async function deleteItem(db: ShelfDb, id: number, createdAt?: string): Promise<void> {
  await db.transaction('rw', db.items, db.photos, db.meta, db.outbox, async () => {
    const item = await db.items.get(id);
    if (!item || isOther(item, createdAt)) return;
    if (item.photoId !== null) await db.photos.delete(item.photoId);
    await db.items.delete(id);
    await recordChanges(db, [deleted('item', item)]);
  });
}

async function requireBox(db: ShelfDb, id: number): Promise<void> {
  if (!(await db.boxes.get(id))) throw new StorageError('notFound', `box ${id}`);
}
