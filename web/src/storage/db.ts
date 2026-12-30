import Dexie, { type EntityTable, type Table } from 'dexie';
import type { Box, Category, Item, MetaRow, Photo } from './types';

export class ShelfDb extends Dexie {
  categories!: EntityTable<Category, 'id'>;
  boxes!: EntityTable<Box, 'id'>;
  items!: EntityTable<Item, 'id'>;
  photos!: EntityTable<Photo, 'id'>;
  meta!: Table<MetaRow, string>;

  constructor(name = 'shelfmate') {
    super(name);
    // Installed phones hold this version. Never edit it: add version(2) and only add to it (README).
    this.version(1).stores({
      categories: '++id',
      boxes: '++id, categoryId, createdAt',
      items: '++id, boxId, createdAt',
      photos: '++id',
      meta: 'key',
    });
  }
}

/** The app's database. The storage functions take it as an argument so tests can use their own. */
export const db = new ShelfDb();
