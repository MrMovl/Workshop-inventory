import { changed, deleted, recordChanges, touch } from './changes';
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
  const sync = touch();
  const row = { name: checkName(input.name), color: checkColor(input.color), createdAt: toCreatedAt(new Date()), ...sync };
  return db.transaction('rw', db.categories, db.meta, db.outbox, async () => {
    await recordChanges(db, [changed('category', sync)]);
    return db.categories.add(row);
  });
}

export async function updateCategory(db: ShelfDb, id: number, patch: Partial<CategoryInput>): Promise<void> {
  const changes: Partial<Category> = {};
  if (patch.name !== undefined) changes.name = checkName(patch.name);
  if (patch.color !== undefined) changes.color = checkColor(patch.color);
  await db.transaction('rw', db.categories, db.meta, db.outbox, async () => {
    const category = await db.categories.get(id);
    if (!category) throw new StorageError('notFound', `category ${id}`);
    const sync = touch(category);
    await db.categories.update(id, { ...changes, ...sync });
    await recordChanges(db, [changed('category', sync)]);
  });
}

/** Deletes a category. Its boxes stay, without a category. */
export async function deleteCategory(db: ShelfDb, id: number): Promise<void> {
  await db.transaction('rw', db.categories, db.boxes, db.meta, db.outbox, async () => {
    const category = await db.categories.get(id);
    if (!category) return;
    const marks = [deleted('category', category)];
    for (const box of await db.boxes.where('categoryId').equals(id).toArray()) {
      const sync = touch(box);
      await db.boxes.update(box.id, { categoryId: null, ...sync });
      marks.push(changed('box', sync));
    }
    await db.categories.delete(id);
    await recordChanges(db, marks);
  });
}
