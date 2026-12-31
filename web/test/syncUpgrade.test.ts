import Dexie from 'dexie';
import { describe, expect, it, vi } from 'vitest';
import { createBox, deleteBox, getBox, getPhoto, listBoxes, ShelfDb, updateItem } from '../src/storage';
import { watch } from '../src/storage/recover';
import { newUid } from '../src/storage/uid';
import { CODE, FakeServer } from './fakeServer';
import { bytes, JPEG, newDb } from './helpers';
import { connected, device, expectSame, reaches } from './syncHelpers';

/** The database as version 0.1 of the app opens it. */
function oldDb(name: string): Dexie {
  const db = new Dexie(name);
  db.version(1).stores({ categories: '++id', boxes: '++id, categoryId, createdAt', items: '++id, boxId, createdAt', photos: '++id', meta: 'key' });
  return db;
}

const createdAt = '2026-04-01 09:00:00';

async function fillOld(old: Dexie): Promise<void> {
  await old.table('categories').add({ name: 'Screws', color: '#C8553D', createdAt });
  await old.table('photos').bulkAdd([1, 2].map((n) => ({ data: new Uint8Array([...JPEG, n]).buffer, mime: 'image/jpeg' })));
  await old.table('boxes').bulkAdd([
    { name: 'A', description: 'left', categoryId: 1, photoId: 1, createdAt },
    { name: 'B', description: '', categoryId: null, photoId: null, createdAt },
  ]);
  await old.table('items').add({ boxId: 1, name: 'x', description: '', amount: 7, photoId: 2, createdAt });
  await old.table('meta').bulkAdd([{ key: 'revision', value: 12 }, { key: 'storagePersisted', value: true }]);
}

const everything = async (db: Dexie) =>
  Object.fromEntries(await Promise.all(['categories', 'boxes', 'items', 'photos', 'meta'].map(async (name) => [name, await db.table(name).toArray()])));

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('the update from version 0.1', () => {
  it('keeps all data and photos and gives every record a uid and a time', async () => {
    const db = newDb();
    const old = oldDb(db.name);
    await fillOld(old);
    const before = await everything(old);
    old.close();

    const after = await everything(db);
    expect(db.verno).toBe(2);
    const uids = new Set<string>();
    for (const name of ['categories', 'boxes', 'items']) {
      for (const row of after[name]) {
        expect(row.uid).toMatch(UUID);
        expect(row.updatedAt).toBeGreaterThan(1e12);
        uids.add(row.uid);
        delete row.uid;
        delete row.updatedAt;
      }
    }
    expect(uids.size).toBe(4);
    expect(after).toEqual(before);
    expect(await bytes(await getPhoto(db, 1))).toEqual([...JPEG, 1]);
    expect(await db.outbox.count()).toBe(0);
    db.close();
    const again = new ShelfDb(db.name);
    expect(new Set((await again.boxes.toArray()).map((row) => row.uid)).isSubsetOf(uids)).toBe(true);
    again.close();
  });

  it('works while a tab with the old version is open, which goes on reading and writing', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = newDb();
    const old = oldDb(db.name);
    await fillOld(old);
    const seen: number[] = [];
    const stop = watch(old as unknown as ShelfDb, () => old.table('boxes').count(), (count) => seen.push(count));
    await vi.waitFor(() => expect(seen).toEqual([2]));

    // Opening the new version closes the old connection; recover.ts opens it again.
    expect(await listBoxes(db)).toHaveLength(2);
    await createBox(db, { name: 'C' });
    await vi.waitFor(() => expect(seen.at(-1)).toBe(3), 3000);
    await old.table('boxes').add({ name: 'from the old tab', description: '', categoryId: null, photoId: null, createdAt });
    expect(await db.boxes.count()).toBe(4);
    stop();
    old.close();
    vi.restoreAllMocks();
  });

  it('sends what an old tab changes, adds and deletes, although that leaves no marks', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = newDb();
    const old = oldDb(db.name);
    await fillOld(old);
    old.close();
    const server = new FakeServer();
    const engine = await connected(db, server);
    expect(server.living()).toHaveLength(4);

    const tab = oldDb(db.name);
    const inTab = (change: () => Promise<unknown>) =>
      tab.transaction('rw', tab.tables, async () => {
        await change();
        const { value } = await tab.table('meta').get('revision');
        await tab.table('meta').put({ key: 'revision', value: value + 1 });
      });
    await inTab(() => tab.table('boxes').update(1, { name: 'A2' }));
    await inTab(() => tab.table('boxes').delete(2));
    await inTab(() => tab.table('boxes').add({ name: 'new', description: '', categoryId: null, photoId: null, createdAt }));
    // The new version works on such a row too.
    await updateItem(db, 1, { boxId: 3, name: 'moved' });
    await engine.syncNow();
    await reaches(engine, 'upToDate');
    expect(server.living().map(({ data }) => data!.name).sort()).toEqual(['A2', 'Screws', 'moved', 'new']);
    await expectSame(db, server);
    expect((await getBox(db, 3))?.uid).toMatch(UUID);
    await deleteBox(db, 3);
    await reaches(engine, 'upToDate');
    await engine.syncNow();
    await expectSame(db, server);
    tab.close();
    vi.restoreAllMocks();
  });

  it('makes uids without randomUUID', () => {
    const spy = vi.spyOn(crypto, 'randomUUID' as never);
    Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true, writable: true });
    try {
      const uids = Array.from({ length: 50 }, newUid);
      for (const uid of uids) expect(uid).toMatch(UUID);
      expect(new Set(uids).size).toBe(50);
    } finally {
      delete (crypto as { randomUUID?: unknown }).randomUUID;
      spy.mockRestore();
    }
    expect(newUid()).toMatch(UUID);
  });

  it('makes no request without a code', async () => {
    const db = newDb();
    const server = new FakeServer();
    const engine = device(db, server);
    await reaches(engine, 'off');
    await createBox(db, { name: 'A' });
    await engine.syncNow();
    expect(await engine.disconnect()).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(server.calls).toEqual([]);
    expect(await db.outbox.count()).toBe(0);
    await expect(engine.connect('not a code')).rejects.toMatchObject({ reason: 'badCode' });
    expect(server.calls).toEqual([]);
    await expect(engine.connect(CODE.replace('A', 'Z'))).rejects.toMatchObject({ reason: 'badCode' });
    expect(server.calls).toHaveLength(1);
  });
});
