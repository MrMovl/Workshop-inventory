import { bumpRevision } from './changes';
import { checkDescription, checkName, isOther } from './check';
import type { ShelfDb } from './db';
import { readPhoto } from './photos';
import { toCreatedAt } from './time';
import { type Box, StorageError } from './types';

export interface BoxInput {
  name: string;
  description?: string;
  categoryId?: number | null;
  /** On update: leave out to keep the photo, null to remove it, a Blob to replace it. */
  photo?: Blob | null;
}

/** All boxes, newest first. */
export function listBoxes(db: ShelfDb): Promise<Box[]> {
  return db.boxes.orderBy('createdAt').reverse().toArray();
}

export function countBoxes(db: ShelfDb): Promise<number> {
  return db.boxes.count();
}

/** Boxes for the picker: those that got an item most recently first, then the newest. */
export async function recentBoxes(db: ShelfDb, limit = 10): Promise<Box[]> {
  return db.transaction('r', db.boxes, db.items, async () => {
    const boxes = await listBoxes(db);
    const lastItem = new Map<number, string>();
    await db.items.each((item) => {
      if (item.createdAt > (lastItem.get(item.boxId) ?? '')) lastItem.set(item.boxId, item.createdAt);
    });
    const last = (box: Box) => lastItem.get(box.id) ?? '';
    // The sort is stable, so ties keep the newest box first.
    return boxes.sort((a, b) => (last(a) < last(b) ? 1 : last(a) > last(b) ? -1 : 0)).slice(0, limit);
  });
}

export function getBox(db: ShelfDb, id: number): Promise<Box | undefined> {
  return db.boxes.get(id);
}

export async function createBox(db: ShelfDb, input: BoxInput): Promise<number> {
  const name = checkName(input.name);
  const description = checkDescription(input.description ?? '');
  const categoryId = input.categoryId ?? null;
  const photo = input.photo ? await readPhoto(input.photo) : null;
  return db.transaction('rw', db.boxes, db.categories, db.photos, db.meta, async () => {
    await requireCategory(db, categoryId);
    const photoId = photo ? await db.photos.add(photo) : null;
    await bumpRevision(db);
    return db.boxes.add({ name, description, categoryId, photoId, createdAt: toCreatedAt(new Date()) });
  });
}

/**
 * Changes the given fields. An import in another tab can give the id to a different box: with
 * `createdAt`, that one counts as not found.
 */
export async function updateBox(db: ShelfDb, id: number, patch: Partial<BoxInput>, createdAt?: string): Promise<void> {
  const changes: Partial<Box> = {};
  if (patch.name !== undefined) changes.name = checkName(patch.name);
  if (patch.description !== undefined) changes.description = checkDescription(patch.description);
  if (patch.categoryId !== undefined) changes.categoryId = patch.categoryId;
  const photo = patch.photo ? await readPhoto(patch.photo) : patch.photo;
  await db.transaction('rw', db.boxes, db.categories, db.photos, db.meta, async () => {
    const box = await db.boxes.get(id);
    if (!box || isOther(box, createdAt)) throw new StorageError('notFound', `box ${id}`);
    await requireCategory(db, changes.categoryId ?? null);
    if (photo !== undefined) {
      if (box.photoId !== null) await db.photos.delete(box.photoId);
      changes.photoId = photo ? await db.photos.add(photo) : null;
    }
    await db.boxes.update(id, changes);
    await bumpRevision(db);
  });
}

/** Deletes a box with its items and all their photos. `createdAt` as in updateBox. */
export async function deleteBox(db: ShelfDb, id: number, createdAt?: string): Promise<void> {
  await db.transaction('rw', db.boxes, db.items, db.photos, db.meta, async () => {
    const box = await db.boxes.get(id);
    if (!box || isOther(box, createdAt)) return;
    const items = await db.items.where('boxId').equals(id).toArray();
    const photoIds = [box, ...items].flatMap((row) => row.photoId ?? []);
    await db.photos.bulkDelete(photoIds);
    await db.items.bulkDelete(items.map((item) => item.id));
    await db.boxes.delete(id);
    await bumpRevision(db);
  });
}

async function requireCategory(db: ShelfDb, id: number | null): Promise<void> {
  if (id !== null && !(await db.categories.get(id))) throw new StorageError('notFound', `category ${id}`);
}
