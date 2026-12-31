// Cases in which the only copy of something could be lost, on the device or in the space.
import Dexie from 'dexie';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackup, readBackupFile } from '../src/backup';
import { createBox, createItem, deleteBox, getBox, moveItem, ShelfDb, updateBox } from '../src/storage';
import { createApi } from '../src/sync/api';
import { getConnection } from '../src/sync/connection';
import { push } from '../src/sync/push';
import type { Change } from '../src/sync/wire';
import { CODE, FakeServer, json } from './fakeServer';
import { newDb, photo } from './helpers';
import { connected, content, device, expectSame, fakeLocks, reaches } from './syncHelpers';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const createdAt = '2026-04-01 09:00:00';
const uid = (n: number) => `11111111-2222-4333-8444-${String(n).padStart(12, '0')}`;
const boxChange = (n: number, name: string, more = {}) =>
  ({ kind: 'box', uid: uid(n), updatedAt: 1, data: { name, description: '', category: null, photo: null, createdAt, ...more } }) as Change;
const itemChange = (n: number, box: number) =>
  ({ kind: 'item', uid: uid(n), updatedAt: 1, data: { box: uid(box), name: `item ${n}`, description: '', photo: null, amount: 1, createdAt } }) as Change;
const categoryChange = (n: number, name: string) => ({ kind: 'category', uid: uid(n), updatedAt: 1, data: { name, color: '#000000', createdAt } }) as Change;
/** Makes a record one that this version can't read. */
const spoil = (server: FakeServer, n: number) => void ((server.records.get(uid(n))!.data as { createdAt: string }).createdAt = 'x');

const names = (server: FakeServer) => server.living().map(({ data }) => data!.name).sort();
const boxNames = async (db: ShelfDb) => (await db.boxes.toArray()).map(({ name }) => name).sort();
const serverPhoto = (server: FakeServer, name: string) => {
  const data = server.living().find((record) => record.data!.name === name)?.data;
  return data && 'photo' in data ? data.photo : undefined;
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** As Chromium does when the file with the bytes of a large value is gone. */
function breakPhotos(db: ShelfDb, isBroken: (id: number) => boolean) {
  const get = db.photos.get.bind(db.photos) as (id: number) => unknown;
  return vi.spyOn(db.photos, 'get').mockImplementation(((id: number) => {
    if (!isBroken(id)) return get(id);
    // Handling the error does not help: Chromium still ends the transaction it happened in.
    Dexie.currentTransaction?.abort();
    return Promise.reject(new DOMException('Data lost due to missing file', 'NotReadableError'));
  }) as never);
}

describe('a space that has only categories', () => {
  it('gives them to an empty device and keeps them', async () => {
    const server = new FakeServer();
    server.put(categoryChange(1, 'Screws'), categoryChange(2, 'Tools'));
    const db = newDb();
    const engine = device(db, server);
    expect(await (await engine.connect(CODE)).finish()).toMatchObject({ source: 'space' });
    await reaches(engine, 'upToDate');
    expect((await db.categories.toArray()).map(({ name }) => name).sort()).toEqual(['Screws', 'Tools']);
    expect(names(server)).toEqual(['Screws', 'Tools']);
  });

  it('keeps those a device with data does not know, also when that one sends everything again', async () => {
    const server = new FakeServer();
    server.put(categoryChange(1, 'Screws'), categoryChange(2, 'odd'));
    spoil(server, 2);
    const db = newDb();
    await createBox(db, { name: 'mine' });
    const engine = await connected(db, server);
    // As after a change by an open tab with version 0.1.
    await db.meta.delete('syncRevision');
    await createBox(db, { name: 'more' });
    await vi.waitFor(() => expect(names(server)).toContain('more'));
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(['Screws', 'mine', 'more', 'odd']);
  });
});

describe('a space that can not be read', () => {
  it('is not taken over by an empty device', async () => {
    for (const change of [boxChange(1, 'a'), categoryChange(1, 'a')]) {
      const server = new FakeServer();
      server.put(change);
      spoil(server, 1);
      const db = newDb();
      const session = await device(db, server).connect(CODE);
      await expect(session.finish()).rejects.toMatchObject({ reason: 'unreadable' });
      expect(session.space.unusable).toBe(1);
      expect(server.count('POST', '/activate')).toBe(0);
      expect(await getConnection(db)).toBeUndefined();
      expect(server.living()).toHaveLength(1);
    }
  });

  it('never replaces the data of a device', async () => {
    const server = new FakeServer();
    server.put(boxChange(1, 'a'), itemChange(2, 1));
    spoil(server, 1);
    spoil(server, 2);
    const db = newDb();
    await createBox(db, { name: 'mine' });
    const session = await device(db, server).connect(CODE);
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'spaceChanged' });
    expect(session).toMatchObject({ situation: 'bothHaveData', space: { boxes: 1, items: 1, unusable: 2 } });
    // The user knows it now, but it still makes no sense.
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'unreadable' });
    expect(await boxNames(db)).toEqual(['mine']);
    expect(server.count('POST', '/activate')).toBe(0);
  });
});

describe('replacing the data of a device', () => {
  async function setUp(changes: Change[]) {
    const server = new FakeServer();
    server.put(...changes);
    const db = newDb();
    await createBox(db, { name: 'mine' });
    const engine = device(db, server);
    return { server, db, engine, session: await engine.connect(CODE) };
  }

  it('asks again when the space was emptied meanwhile, and then sends', async () => {
    const { server, db, engine, session } = await setUp([boxChange(1, 'theirs')]);
    server.put({ kind: 'box', uid: uid(1), updatedAt: Date.now() + 5, data: null });
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'spaceChanged' });
    expect(await boxNames(db)).toEqual(['mine']);
    expect(session.situation).toBe('spaceEmpty');
    expect(await session.finish()).toMatchObject({ source: 'device' });
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(['mine']);
  });

  it('asks again when clearly fewer came than announced, but not for a single one of many', async () => {
    const boxes = Array.from({ length: 20 }, (_, i) => boxChange(i, `box ${i}`));
    const { server, db, session } = await setUp(boxes);
    for (let i = 0; i < 12; i++) server.put({ kind: 'box', uid: uid(i), updatedAt: Date.now() + 5, data: null });
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'spaceChanged' });
    expect(await boxNames(db)).toEqual(['mine']);
    expect(session).toMatchObject({ situation: 'bothHaveData', space: { boxes: 8, unusable: 0 } });
    await session.finish({ replaceDevice: true });
    expect(await db.boxes.count()).toBe(8);

    const other = await setUp(boxes);
    other.server.put({ kind: 'box', uid: uid(3), updatedAt: Date.now() + 5, data: null });
    await other.session.finish({ replaceDevice: true });
    expect(await other.db.boxes.count()).toBe(19);
  });

  it('tells how much can not be taken over before it replaces, and once more when that grows', async () => {
    const { server, db, session } = await setUp([boxChange(1, 'good'), boxChange(2, 'bad'), boxChange(3, 'later'), itemChange(4, 9)]);
    spoil(server, 2);
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'spaceChanged' });
    expect(session.space).toMatchObject({ boxes: 3, items: 1, unusable: 2 });
    spoil(server, 3);
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'spaceChanged' });
    expect(session.space.unusable).toBe(3);
    expect(await boxNames(db)).toEqual(['mine']);
    expect((await session.finish({ replaceDevice: true })).skipped).toEqual({ items: 1, unreadable: 2, photos: 0 });
    expect(await boxNames(db)).toEqual(['good']);
  });
});

describe('a photo that the browser can not read any more', () => {
  it('does not stop the others, and shows', async () => {
    const server = new FakeServer();
    const db = newDb();
    const engine = await connected(db, server);
    breakPhotos(db, (id) => id === 1);
    const broken = await createBox(db, { name: 'broken', photo: photo([1]) });
    for (let i = 0; i < 3; i++) await createItem(db, { boxId: broken, name: `item ${i}`, photo: photo([2, i]) });
    await vi.waitFor(() => expect(engine.getStatus()).toMatchObject({ state: 'upToDate', problems: [{ kind: 'box', id: broken, reason: 'photo' }] }));
    expect(names(server)).toEqual(['broken', 'item 0', 'item 1', 'item 2']);
    expect(server.photos.size).toBe(3);
    expect(serverPhoto(server, 'broken')).toBeNull();
  });

  it('leaves the record the photo it has in the space', async () => {
    const server = new FakeServer();
    const db = newDb();
    const a = await createBox(db, { name: 'a', photo: photo([1]) });
    const b = await createBox(db, { name: 'b', photo: photo([2]) });
    const c = await createBox(db, { name: 'c', photo: photo([3]) });
    const engine = await connected(db, server);
    const [ofA, ofB] = [serverPhoto(server, 'a'), serverPhoto(server, 'b')];
    expect(ofA).toEqual(expect.any(String));
    // The hash of a is no longer known here, and the new picture of b never reached the server.
    await db.photoHashes.delete((await getBox(db, a))!.photoId!);
    const { photoId } = (await getBox(db, c))!;
    breakPhotos(db, (id) => id !== photoId);
    await updateBox(db, a, { name: 'a2' });
    await updateBox(db, b, { name: 'b2', photo: photo([4]) });
    await updateBox(db, c, { name: 'c2', photo: null });
    await vi.waitFor(() => expect(engine.getStatus().problems).toHaveLength(2));
    await vi.waitFor(() => expect(names(server)).toEqual(['a2', 'b2', 'c2']));
    expect([serverPhoto(server, 'a2'), serverPhoto(server, 'b2'), serverPhoto(server, 'c2')]).toEqual([ofA, ofB, null]);
  });

  it('is not assumed while the whole database fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const server = new FakeServer();
    const db = newDb();
    const engine = await connected(db, server);
    const get = breakPhotos(db, () => true);
    const count = vi.spyOn(db.photos, 'where').mockImplementation(() => {
      throw new DOMException('Connection to Indexed Database server lost', 'UnknownError');
    });
    await createBox(db, { name: 'fine', photo: photo([1]) });
    await reaches(engine, 'failed');
    expect(names(server)).toEqual([]);
    get.mockRestore();
    count.mockRestore();
    await reaches(engine, 'upToDate');
    expect(engine.getStatus().problems).toEqual([]);
    expect(serverPhoto(server, 'fine')).toEqual(expect.any(String));
  });

  it('is left out of a backup file, which says so', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'broken', photo: photo([1]) });
    await createItem(db, { boxId: box, name: 'fine', photo: photo([2]) });
    expect((await createBackup(db)).missingPhotos).toBe(0);
    breakPhotos(db, (id) => id === 1);
    const backup = await createBackup(db);
    expect(backup.missingPhotos).toBe(1);
    const file = JSON.parse(await backup.blob.text());
    expect(file.boxes).toMatchObject([{ name: 'broken', photoUri: null, photoData: null }]);
    expect(file.items).toMatchObject([{ name: 'fine', photoData: expect.any(String) }]);
    await expect(readBackupFile(backup.blob)).resolves.toBeDefined();
  });

  it('makes the backup file fail when the whole database does', async () => {
    const db = newDb();
    await createBox(db, { name: 'a', photo: photo([1]) });
    breakPhotos(db, () => true);
    vi.spyOn(db.photos, 'where').mockImplementation(() => {
      throw new DOMException('lost', 'UnknownError');
    });
    await expect(createBackup(db)).rejects.toThrow();
  });

  it('is downloaded again when the device connects anew', async () => {
    const server = new FakeServer();
    const db = newDb();
    await createBox(db, { name: 'a', photo: photo([1]) });
    await createBox(db, { name: 'b', photo: photo([2]) });
    const engine = await connected(db, server);
    const before = await content(db);
    await engine.disconnect();
    await reaches(engine, 'off');
    const broken = (await db.boxes.toArray())[0]!.photoId!;
    breakPhotos(db, (id) => id === broken);
    await (await engine.connect(CODE)).finish({ replaceDevice: true });
    expect(server.count('GET', '/photos/')).toBe(1);
    expect((await db.boxes.toArray()).map(({ photoId }) => photoId)).not.toContain(broken);
    expect(await db.photos.count()).toBe(2);
    expect((await content(db)).boxes.map((box) => box.photo)).toEqual(before.boxes.map((box) => box.photo));
  });
});

describe('the order of sending', () => {
  async function moveWhile(server: FakeServer, db: ShelfDb, when: (mode: unknown, reads: number) => boolean) {
    const from = await createBox(db, { name: 'from' });
    const to = await createBox(db, { name: 'to' });
    const drill = await createItem(db, { boxId: from, name: 'drill' });
    await (await connected(db, server)).stop();
    await createBox(db, { name: 'x' });
    const real = db.transaction.bind(db) as (...args: unknown[]) => unknown;
    let reads = 0;
    let done = false;
    vi.spyOn(db, 'transaction').mockImplementation((async (...args: unknown[]) => {
      if (args[0] === 'r' && !done && when(args[0], ++reads)) {
        done = true;
        await moveItem(db, drill, to);
        await deleteBox(db, from);
      }
      return real(...args);
    }) as never);
    return { drill, token: (await getConnection(db))!.token, wasDone: () => done };
  }
  const contextOf = (db: ShelfDb, server: FakeServer) => ({ db, api: createApi(server.fetch), shrink: async (blob: Blob) => blob, signal: new AbortController().signal });
  /** At every moment each living item has its living box. */
  function watchBoxes(server: FakeServer) {
    server.after = ({ method, path }) => {
      if (method !== 'POST' || path !== '/changes') return;
      for (const { data } of server.living()) if (data && 'box' in data) expect(server.records.get(data.box)?.data).toBeTruthy();
    };
  }

  it('never deletes a box before the item that was moved out of it is safe', async () => {
    for (const read of [1, 2, 3]) {
      const server = new FakeServer();
      const db = newDb();
      const { token, wasDone } = await moveWhile(server, db, (_mode, reads) => reads === read);
      watchBoxes(server);
      await push(contextOf(db, server), token);
      if (!wasDone()) expect(read).toBe(3);
      await push(contextOf(db, server), token);
      if (wasDone()) expect(names(server)).toEqual(['drill', 'to', 'x']);
      vi.restoreAllMocks();
    }
  });

  it('does not do so in a full space either', async () => {
    const server = new FakeServer();
    const db = newDb();
    const { token, wasDone } = await moveWhile(server, db, (_mode, reads) => reads === 2);
    server.room.changes = 0;
    await expect(push(contextOf(db, server), token)).rejects.toMatchObject({ reason: 'full' });
    expect(wasDone()).toBe(true);
    expect(names(server)).toEqual(['drill', 'from', 'to']);
  });

  it('sends deletions although a change is refused and another has no room for its photo', async () => {
    const server = new FakeServer();
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    const engine = await connected(db, server, { delays: { retry: [10_000] } });
    server.refuse.add('bad');
    server.room.photos = 0;
    await createBox(db, { name: 'bad' });
    await createBox(db, { name: 'photo', photo: photo([1]) });
    await deleteBox(db, box);
    await reaches(engine, 'full');
    expect(names(server)).toEqual(['photo']);
    expect(server.count('POST', '/changes')).toBeLessThan(10);
  });
});

describe('the pauses after failures', () => {
  it('start again from the shortest when something was sent in between', async () => {
    const server = new FakeServer();
    const db = newDb();
    for (let i = 0; i < 120; i++) await createBox(db, { name: `box ${i}`, photo: photo([i]) });
    const engine = device(db, server, { delays: { retry: [5, 60_000] } });
    let sent = 0;
    // One batch gets through, the next does not.
    server.before = ({ method, path }) => {
      if (method === 'POST' && path === '/changes' && ++sent % 2 === 0) throw new TypeError('network');
    };
    await (await engine.connect(CODE)).finish();
    await reaches(engine, 'upToDate');
    expect(server.living()).toHaveLength(120);
  });

  it('go on growing when only a photo without room is sent again', async () => {
    const server = new FakeServer();
    const db = newDb();
    const engine = await connected(db, server, { delays: { retry: [5, 5, 60_000] } });
    server.room.photos = 0;
    await createBox(db, { name: 'photo', photo: photo([1]) });
    await reaches(engine, 'full');
    await pause(100);
    expect(server.count('POST', '/changes')).toBeLessThanOrEqual(3);
  });
});

describe('several tabs', () => {
  const second = (db: ShelfDb) => new ShelfDb(db.name);

  it('stop sending when one of them disconnects', async () => {
    for (const other of [false, true]) {
      const server = new FakeServer();
      const db = newDb();
      const engine = await connected(db, server);
      const db2 = second(db);
      const engine2 = device(db2, server, { locks: null });
      await reaches(engine2, 'upToDate');
      await engine2.stop();
      // The server can't be told, so only the device itself can end it.
      server.before = async ({ path }) => {
        if (path === '/device') return json(500, { error: 'internal' });
        if (path.startsWith('/photos/')) await pause(20);
        return undefined;
      };
      for (let i = 0; i < 20; i++) await createBox(db, { name: `box ${i}`, photo: photo([i]) });
      await vi.waitFor(() => expect(server.count('PUT', '/photos')).toBeGreaterThan(0));
      const calls = server.count('PUT', '/photos');
      expect(await (other ? engine2 : engine).disconnect()).toBe(false);
      await reaches(engine, 'off');
      await pause(100);
      expect(server.count('PUT', '/photos')).toBeLessThanOrEqual(calls + 6);
      expect(server.living()).toEqual([]);
      db2.close();
    }
  });

  it.each([true, false])('connect to an empty space only once, one after the other, with Web Locks: %s', async (withLocks) => {
    const server = new FakeServer();
    const db = newDb();
    await createBox(db, { name: 'A' });
    const db2 = second(db);
    const locks = withLocks ? fakeLocks() : null;
    const engine = device(db, server, { locks });
    const [one, two] = [await engine.connect(CODE), await device(db2, server, { locks }).connect(CODE)];
    await one.finish();
    await expect(two.finish()).rejects.toMatchObject({ reason: 'connected' });
    expect(await two.cancel()).toBe(true);
    await createBox(db, { name: 'B' });
    await vi.waitFor(() => expect(names(server)).toEqual(['A', 'B']));
    await reaches(engine, 'upToDate');
    db2.close();
  });

  it('connect to an empty space only once, both at the same time', async () => {
    const server = new FakeServer();
    const db = newDb();
    await createBox(db, { name: 'A' });
    const db2 = second(db);
    const locks = fakeLocks();
    const engine = device(db, server, { locks });
    const sessions = [await engine.connect(CODE), await device(db2, server, { locks }).connect(CODE)];
    const results = await Promise.allSettled(sessions.map((session) => session.finish()));
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(server.count('POST', '/activate')).toBe(1);
    await createBox(db, { name: 'B' });
    await vi.waitFor(() => expect(names(server)).toEqual(['A', 'B']));
    await reaches(engine, 'upToDate');
    db2.close();
  });

  it('do not overwrite a newer state when the clock of the server is ahead', async () => {
    const server = new FakeServer();
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    const engine = await connected(db, server, { locks: null });
    const db2 = second(db);
    const id = (await getBox(db, box))!.uid!;
    const ahead = Date.now() + 1_000_000;
    server.records.set(id, { ...server.records.get(id)!, updatedAt: ahead });
    let held = false;
    const times: number[] = [];
    server.before = async ({ method, path, body }) => {
      if (method !== 'POST' || path !== '/changes') return;
      times.push(body.changes[0].updatedAt);
      if (held || body.changes[0].updatedAt < ahead) return;
      held = true;
      await updateBox(db2, box, { name: 'newest' });
      device(db2, server, { locks: null });
      await vi.waitFor(async () => expect(await db.outbox.count()).toBe(0));
    };
    await updateBox(db, box, { name: 'old' });
    await vi.waitFor(() => expect(held).toBe(true));
    await reaches(engine, 'upToDate');
    await pause(50);
    expect(names(server)).toEqual(['newest']);
    await expectSame(db, server);
    expect(Math.max(...times)).toBeLessThan(ahead + 10);
    db2.close();
  });

  it('look again soon for one that is asleep while it sends', async () => {
    const server = new FakeServer();
    const db = newDb();
    await (await connected(db, server)).stop();
    const locks = fakeLocks();
    const asleep = ((_name: string, { signal }: LockOptions) =>
      new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))) as LockManager['request'];
    let request = asleep;
    const engine = device(db, server, { locks: { request: ((...args: Parameters<typeof asleep>) => request(...args)) as typeof asleep }, delays: { lock: 20, retry: [20, 60_000] } });
    await createBox(db, { name: 'B' });
    await pause(60);
    expect(names(server)).toEqual([]);
    request = locks.request;
    await reaches(engine, 'upToDate');
    await vi.waitFor(() => expect(names(server)).toEqual(['B']));
  });

  it('give the lock back when the browser puts them to sleep, and go on afterwards', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    vi.stubGlobal('document', page);
    const server = new FakeServer();
    const db = newDb();
    const locks = fakeLocks();
    let hang = false;
    let arrived = false;
    // As the real one, which ends an aborted request at once.
    const slow: typeof fetch = async (input, init) => {
      if (!hang || !String(input).endsWith('/changes')) return server.fetch(input, init);
      hang = false;
      arrived = true;
      return new Promise((_, reject) => init!.signal!.addEventListener('abort', () => reject(new DOMException('', 'AbortError'))));
    };
    const engine = await connected(db, server, { locks, fetch: slow });
    hang = true;
    await createBox(db, { name: 'B' });
    await vi.waitFor(() => expect(arrived).toBe(true));
    page.dispatchEvent(new Event('freeze'));
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(['B']);
  });
});
