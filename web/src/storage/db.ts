import Dexie, { type EntityTable, type Table } from 'dexie';
import { touch } from './changes';
import type { Box, Category, Item, MetaRow, OutboxRow, Photo, PhotoHashRow, SyncedRow, SyncStamp } from './types';

export class ShelfDb extends Dexie {
  categories!: EntityTable<Category, 'id'>;
  boxes!: EntityTable<Box, 'id'>;
  items!: EntityTable<Item, 'id'>;
  photos!: EntityTable<Photo, 'id'>;
  meta!: Table<MetaRow, string>;
  outbox!: Table<OutboxRow, string>;
  synced!: Table<SyncedRow, string>;
  photoHashes!: Table<PhotoHashRow, number>;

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
    // For sync. uid is no unique index: a double one must never make a write fail.
    this.version(2)
      .stores({
        categories: '++id, uid',
        boxes: '++id, categoryId, createdAt, uid',
        items: '++id, boxId, createdAt, uid',
        outbox: 'uid, problem',
        synced: 'uid',
        photoHashes: 'photoId, hash, staged',
      })
      .upgrade(async (tx) => {
        for (const name of ['categories', 'boxes', 'items']) {
          await tx.table<Partial<SyncStamp>>(name).toCollection().modify((row) => void Object.assign(row, touch(row)));
        }
      });
  }
}

/** The app's database. The storage functions take it as an argument so tests can use their own. */
export const db = new ShelfDb();
