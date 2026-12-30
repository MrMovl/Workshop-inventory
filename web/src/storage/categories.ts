import { bumpRevision } from './changes';
import { checkColor, checkName } from './check';
import type { ShelfDb } from './db';
import { toCreatedAt } from './time';
import { type Category, StorageError } from './types';

export interface CategoryInput {
  name: string;
  color: string;
}

/** All categories by name. */
export async function listCategories(db: ShelfDb): Promise<Category[]> {
  return (await db.categories.toArray()).sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id);
}

export function getCategory(db: ShelfDb, id: number): Promise<Category | undefined> {
  return db.categories.get(id);
}

export async function createCategory(db: ShelfDb, input: CategoryInput): Promise<number> {
  const row = { name: checkName(input.name), color: checkColor(input.color), createdAt: toCreatedAt(new Date()) };
  return db.transaction('rw', db.categories, db.meta, async () => {
    await bumpRevision(db);
    return db.categories.add(row);
  });
}

export async function updateCategory(db: ShelfDb, id: number, patch: Partial<CategoryInput>): Promise<void> {
  const changes: Partial<Category> = {};
  if (patch.name !== undefined) changes.name = checkName(patch.name);
  if (patch.color !== undefined) changes.color = checkColor(patch.color);
  await db.transaction('rw', db.categories, db.meta, async () => {
    if (!(await db.categories.get(id))) throw new StorageError('notFound', `category ${id}`);
    await db.categories.update(id, changes);
    await bumpRevision(db);
  });
}

/** Deletes a category. Its boxes stay, without a category. */
export async function deleteCategory(db: ShelfDb, id: number): Promise<void> {
  await db.transaction('rw', db.categories, db.boxes, db.meta, async () => {
    if (!(await db.categories.get(id))) return;
    await db.boxes.where('categoryId').equals(id).modify({ categoryId: null });
    await db.categories.delete(id);
    await bumpRevision(db);
  });
}
