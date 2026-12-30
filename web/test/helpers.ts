import { afterEach } from 'vitest';
import { ShelfDb } from '../src/storage';

const opened: ShelfDb[] = [];
let counter = 0;

/** A new empty database, deleted after the test. */
export function newDb(): ShelfDb {
  const db = new ShelfDb(`test-${++counter}`);
  opened.push(db);
  return db;
}

afterEach(async () => {
  for (const db of opened.splice(0)) await db.delete();
});

export const JPEG = [0xff, 0xd8, 0xff, 0xe0];
export const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const WEBP = [0x52, 0x49, 0x46, 0x46, 1, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];

/** A photo that is recognised by its first bytes; `rest` tells photos apart. */
export const photo = (rest: number[] = [], head = JPEG) => new Blob([new Uint8Array([...head, ...rest])]);

export async function bytes(blob: Blob | undefined): Promise<number[] | undefined> {
  return blob && [...new Uint8Array(await blob.arrayBuffer())];
}

/** Everything the user has, for comparing before and after. */
export async function dump(db: ShelfDb) {
  return {
    categories: await db.categories.toArray(),
    boxes: await db.boxes.toArray(),
    items: await db.items.toArray(),
    photos: (await db.photos.toArray()).map((p) => ({ ...p, data: [...new Uint8Array(p.data)] })),
    meta: await db.meta.toArray(),
  };
}
