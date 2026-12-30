import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBox, isStorageFailing, listBoxes, openAtStart, reconnect, type ShelfDb, subscribeStorageFailing } from '../src/storage';
import { readOnce, watch } from '../src/storage/recover';
import { newDb } from './helpers';

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.restoreAllMocks();
});

const dead = new WeakSet<IDBDatabase>();
// Dexie keeps the function of a connection when it opens it, so it is replaced before.
const { transaction } = IDBDatabase.prototype;
IDBDatabase.prototype.transaction = function (...args) {
  if (dead.has(this)) throw new DOMException('Connection to Indexed Database server lost. Refresh the page to try again', 'UnknownError');
  return transaction.apply(this, args);
};

/** What WebKit reports after the camera or the background: the connection is dead for good. */
const loseConnection = (db: ShelfDb) => dead.add(db.backendDB() as IDBDatabase);

/** Lets opening fail until it is restored. */
const breakOpen = () =>
  vi.spyOn(indexedDB, 'open').mockImplementation(() => {
    throw new DOMException('Internal error opening backing store', 'UnknownError');
  });

const names = async (db: ShelfDb) => (await listBoxes(db)).map((box) => box.name).join();

describe('a lost connection', () => {
  it('is opened again by a live read, which goes on noticing changes', async () => {
    const db = newDb();
    await createBox(db, { name: 'A' });
    loseConnection(db);
    const seen: string[] = [];
    stops.push(watch(db, () => names(db), (value) => seen.push(value)));
    await vi.waitFor(() => expect(seen).toEqual(['A']));
    await createBox(db, { name: 'B' });
    await vi.waitFor(() => expect(seen.at(-1)).toHaveLength(3));
    expect(isStorageFailing()).toBe(false);
  });

  it('keeps the last value when a later read fails, and reads again', async () => {
    const db = newDb();
    await createBox(db, { name: 'A' });
    const seen: string[] = [];
    let fail = false;
    const read = async () => {
      const value = await names(db);
      if (!fail) return value;
      fail = false;
      throw new DOMException('', 'AbortError');
    };
    stops.push(watch(db, read, (value) => seen.push(value)));
    await vi.waitFor(() => expect(seen).toEqual(['A']));
    fail = true;
    await createBox(db, { name: 'B' });
    await vi.waitFor(() => expect(seen).toHaveLength(2));
    expect(seen[1]).toHaveLength(3);
  });

  it('is opened again for the start of a form and for the next save', async () => {
    const db = newDb();
    await createBox(db, { name: 'A' });
    loseConnection(db);
    const seen: string[] = [];
    stops.push(readOnce(db, () => names(db), (value) => seen.push(value)));
    await vi.waitFor(() => expect(seen).toEqual(['A']));

    loseConnection(db);
    await expect(createBox(db, { name: 'B' })).rejects.toThrow();
    await reconnect(db);
    await createBox(db, { name: 'B' });
    expect(await db.boxes.count()).toBe(2);
  });

  it('does not close a connection that is newer than the failed one', async () => {
    const db = newDb();
    await db.open();
    const old = db.backendDB();
    await Promise.all([reconnect(db, old), reconnect(db, old)]);
    const fresh = db.backendDB();
    expect(fresh).not.toBe(old);
    await reconnect(db, old);
    expect(db.backendDB()).toBe(fresh);
  });
});

describe('a database that does not open', () => {
  it('is reported, and no longer once it opens', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const db = newDb();
    const open = breakOpen();
    const told = vi.fn();
    stops.push(subscribeStorageFailing(told));
    const seen: string[] = [];
    stops.push(openAtStart(db), watch(db, () => names(db), (value) => seen.push(value)));
    await vi.waitFor(() => expect(isStorageFailing()).toBe(true), 3000);
    expect(told).toHaveBeenCalled();
    expect(seen).toEqual([]);
    open.mockRestore();
    await vi.waitFor(() => expect(isStorageFailing()).toBe(false), 4000);
    await vi.waitFor(() => expect(seen).toEqual(['']));
  }, 10_000);
});
