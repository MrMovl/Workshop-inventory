import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createBox, createCategory, createItem, deleteBox, deleteCategory, deleteItem, getBox, getItem, getPhoto,
  itemCounts, listBoxes, listCategories, listItemsOfBox, moveItem, recentItems, search, type ShelfDb,
  updateBox, updateCategory, updateItem,
} from '../src/storage';
import { bytes, JPEG, newDb, photo, PNG, WEBP } from './helpers';

afterEach(() => vi.useRealTimers());

/** Runs `fn` as if it were `time` (UTC). Only Date is faked: fake-indexeddb needs real timers. */
async function at<T>(time: string, fn: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(time) });
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

/** The sync fields every row has. */
const sync = { uid: expect.stringMatching(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/), updatedAt: expect.any(Number) };

const photoIdOfItem = async (db: ShelfDb, id: number) => (await getItem(db, id))?.photoId ?? null;

describe('boxes and items', () => {
  it('stores what was entered, trimmed, with a UTC time like the Android app', async () => {
    const db = newDb();
    const category = await createCategory(db, { name: ' Screws ', color: '#C8553D' });
    const box = await at('2026-03-01T10:20:30Z', () => createBox(db, { name: ' Green box ', description: ' left ', categoryId: category }));
    const item = await at('2026-03-01T10:21:00Z', () => createItem(db, { boxId: box, name: ' M4 ', amount: 20 }));
    expect(await listCategories(db)).toMatchObject([{ id: category, name: 'Screws', color: '#C8553D' }]);
    expect(await getBox(db, box)).toEqual({ id: box, name: 'Green box', description: 'left', categoryId: category, photoId: null, createdAt: '2026-03-01 10:20:30', ...sync });
    expect(await getItem(db, item)).toEqual({ id: item, boxId: box, name: 'M4', description: '', amount: 20, photoId: null, createdAt: '2026-03-01 10:21:00', ...sync });
  });

  it('changes only the given fields', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'A', description: 'keep', photo: photo() });
    const before = await getBox(db, box);
    await updateBox(db, box, { name: 'B' });
    expect(await getBox(db, box)).toEqual({ ...before, name: 'B', updatedAt: expect.any(Number) });
    const item = await createItem(db, { boxId: box, name: 'x', description: 'keep', amount: 3 });
    const itemBefore = await getItem(db, item);
    await updateItem(db, item, { amount: 4 });
    expect(await getItem(db, item)).toEqual({ ...itemBefore, amount: 4, updatedAt: expect.any(Number) });
  });

  it('leaves an entry alone that got the id of another one in an import', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    const item = await createItem(db, { boxId: box, name: 'x' });
    await expect(updateBox(db, box, { name: 'B' }, '2020-01-01 00:00:00')).rejects.toMatchObject({ reason: 'notFound' });
    await expect(updateItem(db, item, { name: 'y' }, '2020-01-01 00:00:00')).rejects.toMatchObject({ reason: 'notFound' });
    await deleteItem(db, item, '2020-01-01 00:00:00');
    await deleteBox(db, box, '2020-01-01 00:00:00');
    expect(await getBox(db, box)).toMatchObject({ name: 'A' });
    const stored = await getItem(db, item);
    expect(stored).toMatchObject({ name: 'x' });
    await updateItem(db, item, { name: 'y' }, stored?.createdAt);
    expect(await getItem(db, item)).toMatchObject({ name: 'y' });
  });

  it('refuses bad input and stores nothing', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    await expect(createBox(db, { name: '  ' })).rejects.toMatchObject({ reason: 'invalid' });
    await expect(createItem(db, { boxId: box, name: '' })).rejects.toMatchObject({ reason: 'invalid' });
    for (const amount of [0, -1, 1.5, Number.NaN]) {
      await expect(createItem(db, { boxId: box, name: 'x', amount })).rejects.toMatchObject({ reason: 'invalid' });
    }
    await expect(createCategory(db, { name: 'x', color: 'red' })).rejects.toMatchObject({ reason: 'invalid' });
    await expect(createItem(db, { boxId: box, name: 'x', photo: new Blob(['GIF89a']) })).rejects.toMatchObject({ reason: 'photo' });
    expect(await db.items.count()).toBe(0);
    expect(await db.boxes.count()).toBe(1);
  });

  it('keeps an item in an existing box', async () => {
    const db = newDb();
    await expect(createItem(db, { boxId: 99, name: 'x', photo: photo() })).rejects.toMatchObject({ reason: 'notFound' });
    expect(await db.photos.count()).toBe(0);
    const a = await createBox(db, { name: 'A' });
    const b = await createBox(db, { name: 'B' });
    const item = await createItem(db, { boxId: a, name: 'x' });
    await expect(moveItem(db, item, 99)).rejects.toMatchObject({ reason: 'notFound' });
    expect(await listItemsOfBox(db, a)).toHaveLength(1);
    await moveItem(db, item, b);
    expect(await listItemsOfBox(db, a)).toEqual([]);
    expect(await listItemsOfBox(db, b)).toMatchObject([{ id: item, boxId: b }]);
  });

  it('refuses an unknown category and keeps boxes when their category is deleted', async () => {
    const db = newDb();
    await expect(createBox(db, { name: 'A', categoryId: 9 })).rejects.toMatchObject({ reason: 'notFound' });
    const category = await createCategory(db, { name: 'c', color: '#000000' });
    const other = await createCategory(db, { name: 'd', color: '#000000' });
    const a = await createBox(db, { name: 'A', categoryId: category });
    const b = await createBox(db, { name: 'B', categoryId: other });
    await updateCategory(db, other, { name: 'e' });
    await deleteCategory(db, category);
    expect((await getBox(db, a))?.categoryId).toBeNull();
    expect((await getBox(db, b))?.categoryId).toBe(other);
    expect(await listCategories(db)).toMatchObject([{ name: 'e' }]);
  });
});

describe('photos', () => {
  it('recognises the type from the bytes', async () => {
    const db = newDb();
    for (const [head, type] of [[JPEG, 'image/jpeg'], [PNG, 'image/png'], [WEBP, 'image/webp']] as const) {
      const box = await createBox(db, { name: type, photo: photo([1], [...head]) });
      const stored = await getPhoto(db, (await getBox(db, box))!.photoId!);
      expect(stored?.type).toBe(type);
      expect(await bytes(stored)).toEqual([...head, 1]);
    }
  });

  it('leaves no orphans when a photo is replaced or removed', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'A', photo: photo([1]) });
    const item = await createItem(db, { boxId: box, name: 'x', photo: photo([2]) });
    await updateBox(db, box, { photo: photo([3]) });
    await updateItem(db, item, { photo: photo([4]) });
    expect(await db.photos.count()).toBe(2);
    expect(await bytes(await getPhoto(db, (await getBox(db, box))!.photoId!))).toEqual([...JPEG, 3]);
    expect(await bytes(await getPhoto(db, (await photoIdOfItem(db, item))!))).toEqual([...JPEG, 4]);
    await updateBox(db, box, { photo: null });
    expect((await getBox(db, box))?.photoId).toBeNull();
    await deleteItem(db, item);
    expect(await db.photos.count()).toBe(0);
  });

  it('deletes a box with its items and photos, and nothing else', async () => {
    const db = newDb();
    const gone = await createBox(db, { name: 'gone', photo: photo([1]) });
    const kept = await createBox(db, { name: 'kept', photo: photo([2]) });
    await createItem(db, { boxId: gone, name: 'a', photo: photo([3]) });
    await createItem(db, { boxId: gone, name: 'b' });
    const other = await createItem(db, { boxId: kept, name: 'c', photo: photo([4]) });
    await deleteBox(db, gone);
    expect(await listBoxes(db)).toMatchObject([{ id: kept }]);
    expect(await db.items.toArray()).toMatchObject([{ id: other }]);
    expect((await db.photos.toArray()).map((p) => p.id)).toEqual([(await getBox(db, kept))!.photoId, await photoIdOfItem(db, other)]);
  });
});

describe('lists and search', () => {
  async function filled() {
    const db = newDb();
    const green = await at('2026-01-01T00:00:00Z', () => createBox(db, { name: 'Grüne Box', description: 'Regal links' }));
    const cables = await at('2026-01-02T00:00:00Z', () => createBox(db, { name: 'Kabel', description: '' }));
    const screws = await at('2026-01-03T00:00:00Z', () => createItem(db, { boxId: green, name: 'Schrauben', description: 'für Übertöpfe' }));
    const usb = await at('2026-01-04T00:00:00Z', () => createItem(db, { boxId: cables, name: 'USB-Kabel', description: '100% ok' }));
    const nails = await at('2026-01-05T00:00:00Z', () => createItem(db, { boxId: green, name: 'Nägel', description: 'neben den Schrauben' }));
    return { db, green, cables, screws, usb, nails };
  }
  const ids = (rows: { type: string; id: number }[]) => rows.map((r) => `${r.type}${r.id}`);

  it('counts, sorts newest first and names the box', async () => {
    const { db, green, cables, screws, usb, nails } = await filled();
    const empty = await at('2026-01-06T00:00:00Z', () => createBox(db, { name: 'Leer' }));
    expect(await itemCounts(db)).toEqual(new Map([[green, 2], [cables, 1]]));
    expect((await listBoxes(db)).map((b) => b.id)).toEqual([empty, cables, green]);
    expect((await listItemsOfBox(db, green)).map((i) => i.id)).toEqual([nails, screws]);
    expect(await recentItems(db, 2)).toMatchObject([{ id: nails, boxName: 'Grüne Box' }, { id: usb, boxId: cables, boxName: 'Kabel' }]);
  });

  it('finds text in names and descriptions of items and boxes, ignoring case', async () => {
    const { db, green, cables, screws, usb, nails } = await filled();
    // The match in the name comes first, although the other item is newer.
    expect(await search(db, 'SCHRAUBEN')).toMatchObject([{ type: 'item', id: screws, boxId: green, boxName: 'Grüne Box' }, { type: 'item', id: nails }]);
    expect(ids(await search(db, ' kabel '))).toEqual([`item${usb}`, `box${cables}`]);
    expect(ids(await search(db, 'kabel', { includeBoxes: false }))).toEqual([`item${usb}`]);
    expect(ids(await search(db, 'REGAL'))).toEqual([`box${green}`]);
    expect(ids(await search(db, 'übert'))).toEqual([`item${screws}`]);
    expect(ids(await search(db, 'gru\u0308ne'))).toEqual([`box${green}`]);
  });

  it('takes wildcards literally and finds nothing for an empty query', async () => {
    const { db, usb } = await filled();
    expect(ids(await search(db, '%'))).toEqual([`item${usb}`]);
    expect(await search(db, '_')).toEqual([]);
    expect(await search(db, '  ')).toEqual([]);
  });
});
