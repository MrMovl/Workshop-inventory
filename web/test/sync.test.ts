import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createBackup, parseBackup, readBackupFile, replaceAll } from '../src/backup';
import {
  createBox, createCategory, createItem, deleteBox, deleteCategory, deleteItem, getBox, moveItem, type ShelfDb, updateBox, updateCategory, updateItem,
} from '../src/storage';
import { getConnection } from '../src/sync/connection';
import type { Change } from '../src/sync/wire';
import { CODE, FakeServer, html, json } from './fakeServer';
import { dump, JPEG, newDb, photo, PNG } from './helpers';
import { connected, content, device, expectSame, fakeLocks, reaches } from './syncHelpers';

const androidText = readFileSync(new URL('./fixtures/android-v1.json', import.meta.url), 'utf8');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function fill(db: ShelfDb) {
  const category = await createCategory(db, { name: 'Screws', color: '#C8553D' });
  const box = await createBox(db, { name: 'Box “1”', description: 'line 1\nline 2', categoryId: category, photo: photo([1, 2, 255, 0]) });
  const other = await createBox(db, { name: 'other', photo: photo([5]) });
  const item = await createItem(db, { boxId: box, name: 'Größe ½ 🔩', amount: 7, photo: photo([9], PNG) });
  // The same picture as the other box.
  const twin = await createItem(db, { boxId: other, name: 'twin', photo: photo([5]) });
  return { category, box, other, item, twin };
}

const names = (server: FakeServer) => server.living().map(({ data }) => data!.name).sort();
const uidOf = async (db: ShelfDb, box: number) => (await getBox(db, box))!.uid!;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Holds a call until it is released. */
function gate(server: FakeServer, when: 'before' | 'after', method: string, path: string) {
  let release = () => undefined as void;
  let arrived = () => undefined as void;
  const here = new Promise<void>((resolve) => (arrived = resolve));
  const open = new Promise<void>((resolve) => (release = resolve));
  let used = false;
  server[when] = async (call) => {
    if (used || call.method !== method || !call.path.startsWith(path)) return;
    used = true;
    arrived();
    await open;
  };
  return { here, release };
}

/** Fails one call: before the server sees it, or after it was carried out. */
function failOnce(server: FakeServer, when: 'before' | 'after', method: string, path: string) {
  let failed = false;
  server[when] = (call) => {
    if (failed || call.method !== method || !call.path.startsWith(path)) return;
    failed = true;
    throw new TypeError('network');
  };
}

describe('from one device to another', () => {
  it('gives the same data and photos', async () => {
    const server = new FakeServer();
    const a = newDb();
    await fill(a);
    const engineA = await connected(a, server);
    await fill(a);
    await engineA.syncNow();
    await reaches(engineA, 'upToDate');
    expect(server.photos.size).toBe(3);

    const b = newDb();
    const engineB = device(b, server);
    const session = await engineB.connect(` ${CODE.toLowerCase().slice(0, 7)}-${CODE.slice(7)} `);
    expect(session).toMatchObject({ situation: 'deviceEmpty', space: { boxes: 4, items: 4, photos: 3 }, device: { boxes: 0, items: 0 } });
    const progress = vi.fn();
    expect(await session.finish({ onProgress: progress })).toEqual({ source: 'space', skipped: { items: 0, unreadable: 0, photos: 0 } });
    expect(progress).toHaveBeenLastCalledWith({ phase: 'photos', done: 3, total: 3 });
    await reaches(engineB, 'upToDate');
    expect(await content(b)).toEqual(await content(a));
    // Every record has a photo row of its own.
    expect(await b.photos.count()).toBe(8);

    await updateBox(b, (await b.boxes.toArray())[0]!.id, { name: 'renamed on B' });
    await vi.waitFor(() => expect(names(server)).toContain('renamed on B'));
    // The first device learns it with its next change, and keeps its data.
    const before = await content(a);
    await createBox(a, { name: 'too late' });
    await reaches(engineA, 'takenOver');
    expect(engineA.getStatus().pending).toBe(1);
    expect(names(server)).not.toContain('too late');
    expect((await content(a)).items).toEqual(before.items);
    const calls = server.calls.length;
    await createBox(a, { name: 'later still' });
    await engineA.syncNow();
    expect(server.calls.length).toBe(calls);
  });

  it('sends every kind of change', async () => {
    const server = new FakeServer();
    const db = newDb();
    const engine = await connected(db, server);
    const { category, box, other, item, twin } = await fill(db);
    const check = async () => {
      await engine.syncNow();
      await reaches(engine, 'upToDate');
      await expectSame(db, server);
      const copy = newDb();
      // A second reader that does not take over.
      const reader = device(copy, server, { fetch: async (input, init) => (String(input).endsWith('/activate') ? json(200, { active: true }) : server.fetch(input, init)) });
      await (await reader.connect(CODE)).finish();
      expect(await content(copy)).toEqual(await content(db));
      await reader.stop();
    };
    await check();
    await updateCategory(db, category, { name: 'Bolts' });
    await updateBox(db, box, { photo: photo([77]) });
    await updateItem(db, item, { photo: null, amount: 8 });
    await check();
    await moveItem(db, twin, box);
    await deleteBox(db, other);
    await check();
    expect(names(server)).toContain('twin');
    await deleteCategory(db, category);
    await check();
    await deleteItem(db, item);
    await check();
    await deleteBox(db, box);
    await check();
    expect(server.living()).toEqual([]);
    expect(await db.outbox.count()).toBe(0);
  });

  it('sends a large inventory in parts the server takes', async () => {
    const server = new FakeServer();
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    await db.items.bulkAdd(Array.from({ length: 450 }, (_, i) => ({ boxId: box, name: `item ${i}`, description: i % 3 ? '' : '螺'.repeat(20_000), amount: 1, photoId: null, createdAt: '2026-04-01 09:00:00' })));
    await connected(db, server);
    expect(server.living()).toHaveLength(451);
    expect(server.largestBody).toBeLessThanOrEqual(1_000_000);
    const other = newDb();
    await connected(other, server);
    expect(await content(other)).toEqual(await content(db));
  });

  it('takes an import as deleting everything and adding what is new, and makes files as before', async () => {
    const server = new FakeServer();
    const db = newDb();
    await fill(db);
    const engine = await connected(db, server);
    const backup = await createBackup(db);
    const text = await backup.blob.text();
    const { token, code } = (await getConnection(db))!;
    for (const secret of [token, code, 'uid', 'updatedAt']) expect(text).not.toContain(secret);
    const uids = new Set(server.living().map(({ uid }) => uid));
    await replaceAll(db, parseBackup(androidText));
    await engine.syncNow();
    await reaches(engine, 'upToDate');
    await expectSame(db, server);
    expect(server.living().some(({ uid }) => uids.has(uid))).toBe(false);
    await replaceAll(db, await readBackupFile(backup.blob));
    await engine.syncNow();
    await expectSame(db, server);
    expect(names(server)).toContain('Größe ½ 🔩');
  });
});

describe('connecting', () => {
  async function filledSpace() {
    const server = new FakeServer();
    const a = newDb();
    await fill(a);
    const engine = await connected(a, server);
    await engine.stop();
    return { server, a };
  }

  it('asks before it replaces, and changes nothing when cancelled', async () => {
    const { server } = await filledSpace();
    const db = newDb();
    await createBox(db, { name: 'mine', photo: photo([3]) });
    const before = await dump(db);
    const engine = device(db, server);
    const session = await engine.connect(CODE);
    expect(session.situation).toBe('bothHaveData');
    expect(session.device).toEqual({ categories: 0, boxes: 1, items: 0, photos: 1 });
    await expect(session.finish()).rejects.toMatchObject({ reason: 'askFirst' });
    expect(server.devices.size).toBe(2);
    expect(await session.cancel()).toBe(true);
    expect(server.devices.size).toBe(1);
    expect(await dump(db)).toEqual(before);
    await expect(session.finish({ replaceDevice: true })).rejects.toMatchObject({ reason: 'cancelled' });
    expect(engine.getStatus().state).toBe('off');
  });

  it('asks when the device has only categories', async () => {
    const { server } = await filledSpace();
    const db = newDb();
    await createCategory(db, { name: 'mine', color: '#000000' });
    expect((await device(db, server).connect(CODE)).situation).toBe('bothHaveData');
  });

  it('can be cancelled while it downloads', async () => {
    const { server } = await filledSpace();
    const db = newDb();
    await createBox(db, { name: 'mine', photo: photo([3]) });
    const before = await dump(db);
    const session = await device(db, server).connect(CODE);
    const { here, release } = gate(server, 'before', 'GET', '/photos/');
    const finishing = session.finish({ replaceDevice: true });
    finishing.catch(() => undefined);
    await here;
    const cancelling = session.cancel();
    release();
    expect(await cancelling).toBe(true);
    await expect(finishing).rejects.toMatchObject({ reason: 'cancelled' });
    expect(await dump(db)).toEqual(before);
    expect(await db.photoHashes.count()).toBe(0);
  });

  it('replaces nothing when the device changes during the download, and asks again', async () => {
    const { server, a } = await filledSpace();
    const db = newDb();
    const session = await device(db, server).connect(CODE);
    expect(session.situation).toBe('deviceEmpty');
    const { here, release } = gate(server, 'before', 'GET', '/photos/');
    const finishing = session.finish();
    finishing.catch(() => undefined);
    await here;
    await createBox(db, { name: 'written meanwhile' });
    release();
    await expect(finishing).rejects.toMatchObject({ reason: 'deviceChanged' });
    expect((await db.boxes.toArray()).map((box) => box.name)).toEqual(['written meanwhile']);
    expect(session.situation).toBe('bothHaveData');
    await expect(session.finish()).rejects.toMatchObject({ reason: 'askFirst' });
    const downloads = server.count('GET', '/photos/');
    await session.finish({ replaceDevice: true });
    // The photos were here already.
    expect(server.count('GET', '/photos/')).toBe(downloads);
    expect(await content(db)).toEqual(await content(a));
    expect(await db.photos.count()).toBe(4);
  });

  it('leaves everything as it was when writing fails in the middle', async () => {
    const { server, a } = await filledSpace();
    const db = newDb();
    await createBox(db, { name: 'mine', photo: photo([3]) });
    const before = await content(db);
    const session = await device(db, server).connect(CODE);
    let broken = true;
    db.items.hook('creating', () => {
      if (broken) throw new Error('disk full');
    });
    await expect(session.finish({ replaceDevice: true })).rejects.toThrow();
    expect(await content(db)).toEqual(before);
    expect(await getConnection(db)).toBeUndefined();
    broken = false;
    await session.finish({ replaceDevice: true });
    expect(await content(db)).toEqual(await content(a));
  });

  it('reads the rest when the other device sends in between', async () => {
    const { server } = await filledSpace();
    const [box, item] = [server.living().find(({ kind }) => kind === 'box')!, server.living().find(({ kind }) => kind === 'item')!];
    const now = Date.now() + 5;
    let moved = false;
    server.before = ({ path }) => {
      if (path !== '/activate' || moved) return;
      moved = true;
      server.put(
        { ...box, updatedAt: now, data: { ...box.data, name: 'late box' } } as Change,
        { kind: 'item', uid: item.uid, updatedAt: now, data: null },
        { kind: 'item', uid: '11111111-2222-4333-8444-555555555555', updatedAt: now, data: { box: box.uid, name: 'late item', description: '', photo: null, amount: 2, createdAt: '2026-04-01 09:00:00' } },
      );
    };
    const db = newDb();
    await connected(db, server);
    expect(names(server)).toEqual(expect.arrayContaining(['late box', 'late item']));
    await expectSame(db, server);
    expect(await db.photos.count()).toBe((await db.boxes.filter((row) => row.photoId !== null).count()) + (await db.items.filter((row) => row.photoId !== null).count()));
  });

  it('keeps what the user changes before the other device has stopped', async () => {
    const { server } = await filledSpace();
    const box = server.living().find(({ data }) => data!.name === 'other')!;
    const db = newDb();
    const engine = device(db, server);
    const { here, release } = gate(server, 'before', 'POST', '/activate');
    await (await engine.connect(CODE)).finish();
    await here;
    expect(engine.getStatus().state).toBe('connecting');
    const row = (await db.boxes.where('uid').equals(box.uid).first())!;
    await updateBox(db, row.id, { name: 'ours' });
    await createItem(db, { boxId: row.id, name: 'put in' });
    server.put({ kind: 'box', uid: box.uid, updatedAt: Date.now() + 1000, data: null });
    for (const { uid, data } of server.living()) if (data && 'box' in data && data.box === box.uid) server.put({ kind: 'item', uid, updatedAt: Date.now(), data: null });
    release();
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(expect.arrayContaining(['ours', 'put in']));
    expect(names(server)).not.toContain('twin');
    await expectSame(db, server);
  });

  it('keeps an unchanged box that the other device deletes while something is put in here', async () => {
    const { server } = await filledSpace();
    const box = server.living().find(({ data }) => data!.name === 'other')!;
    const db = newDb();
    const engine = device(db, server);
    const { here, release } = gate(server, 'before', 'POST', '/activate');
    await (await engine.connect(CODE)).finish();
    await here;
    const row = (await db.boxes.where('uid').equals(box.uid).first())!;
    await createItem(db, { boxId: row.id, name: 'put in' });
    server.put({ kind: 'box', uid: box.uid, updatedAt: Date.now() + 1000, data: null });
    release();
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(expect.arrayContaining(['other', 'put in']));
    await expectSame(db, server);
  });

  it('goes on after a crash between replacing and activating', async () => {
    const { server, a } = await filledSpace();
    server.before = ({ path }) => {
      if (path === '/activate') throw new TypeError('network');
    };
    const db = newDb();
    const engine = device(db, server);
    await (await engine.connect(CODE)).finish();
    await reaches(engine, 'offline');
    await engine.stop();
    await createBox(db, { name: 'written while closed' });
    server.before = () => undefined;
    const restarted = device(db, server);
    await reaches(restarted, 'upToDate');
    expect(names(server)).toContain('written while closed');
    await expectSame(db, server);
    expect((await content(db)).items).toEqual((await content(a)).items);
  });

  it('sends all when the space only knows deleted records of this device', async () => {
    const { server, a } = await filledSpace();
    // Another device took over, deleted everything, and its clock was ahead.
    server.takeOver();
    for (const { kind, uid } of server.living().filter(({ kind }) => kind !== 'category')) {
      server.put({ kind, uid, updatedAt: 0, data: null });
      const record = server.records.get(uid)!;
      server.records.set(uid, { ...record, data: null, updatedAt: Date.now() + 100_000 } as typeof record);
    }
    server.put({ kind: 'category', uid: '11111111-2222-4333-8444-555555555555', updatedAt: 1, data: { name: 'left over', color: '#000000', createdAt: '2026-04-01 09:00:00' } });
    const engine = device(a, server);
    await createBox(a, { name: 'x' });
    await reaches(engine, 'takenOver');
    const session = await engine.connect(CODE);
    expect(session.situation).toBe('spaceEmpty');
    expect(await session.finish()).toMatchObject({ source: 'device' });
    await reaches(engine, 'upToDate');
    // This device does not know it, so it stays.
    expect(names(server)).toContain('left over');
    server.records.delete('11111111-2222-4333-8444-555555555555');
    await expectSame(a, server);
  });

  it('asks again when the empty space is filled meanwhile', async () => {
    const server = new FakeServer();
    const db = newDb();
    await createBox(db, { name: 'mine' });
    const session = await device(db, server).connect(CODE);
    expect(session.situation).toBe('spaceEmpty');
    const box = { kind: 'box', uid: '11111111-2222-4333-8444-555555555555', updatedAt: 1, data: { name: 'theirs', description: '', category: null, photo: null, createdAt: '2026-04-01 09:00:00' } } as const;
    server.before = ({ path }) => {
      if (path === '/activate') server.put(box);
    };
    await expect(session.finish()).rejects.toMatchObject({ reason: 'spaceChanged' });
    expect(session.situation).toBe('bothHaveData');
    expect(await getConnection(db)).toBeUndefined();
  });

  it('takes what it can from a damaged space and says what is missing', async () => {
    const { server } = await filledSpace();
    const change = (uid: number, kind: string, data: object) => {
      const id = `11111111-2222-4333-8444-${String(uid).padStart(12, '0')}`;
      server.records.set(id, { kind, uid: id, updatedAt: 1, seq: ++server.seq, data } as never);
      return id;
    };
    const createdAt = '2026-04-01 09:00:00';
    const good = change(1, 'box', { name: 'good', description: '', category: '99999999-2222-4333-8444-555555555555', photo: 'a'.repeat(64), createdAt });
    change(2, 'item', { box: '99999999-2222-4333-8444-555555555555', name: 'lost', description: '', photo: null, amount: 1, createdAt });
    change(3, 'item', { box: good, name: 'x', description: '', photo: null, amount: -1, createdAt });
    change(4, 'box', { name: 'bad', description: '', category: null, photo: '../../etc', createdAt });
    change(5, 'category', { name: 'bad', color: 'url(x)', createdAt });
    change(6, 'box', { name: 'bad', description: '', category: null, photo: null, createdAt: '2026-02-31 09:00:00' });
    const [hash] = server.photos.keys();
    server.photos.set(hash!, new Uint8Array([...JPEG, 66]));
    const db = newDb();
    const session = await device(db, server).connect(CODE);
    expect((await session.finish()).skipped).toEqual({ items: 1, unreadable: 4, photos: 2 });
    expect((await db.boxes.toArray()).find((box) => box.name === 'good')).toMatchObject({ categoryId: null, photoId: null });
  });

  it('stops when the space was restored to an older state', async () => {
    const { server } = await filledSpace();
    const db = newDb();
    const engine = device(db, server);
    server.before = ({ path }) => {
      if (path === '/activate') server.seq = 1;
    };
    await (await engine.connect(CODE)).finish();
    await reaches(engine, 'takenOver');
    expect(await db.items.count()).toBe(2);
  });

  it('waits when the server wants a pause while photos are loaded', async () => {
    const { server, a } = await filledSpace();
    const db = newDb();
    let refused = false;
    server.before = ({ method, path }) => {
      if (refused || method !== 'GET' || !path.startsWith('/photos/')) return;
      refused = true;
      return json(429, { error: 'tooMany' }, { 'Retry-After': '1' });
    };
    await connected(db, server);
    expect(refused).toBe(true);
    expect(await content(db)).toEqual(await content(a));
  });

  it('goes on after it was broken off, without loading photos twice', async () => {
    const { server, a } = await filledSpace();
    const db = newDb();
    const session = await device(db, server).connect(CODE);
    let photos = 0;
    server.before = ({ path, method }) => {
      if (method === 'GET' && path.startsWith('/photos/') && ++photos === 3) throw new TypeError('network');
    };
    await expect(session.finish()).rejects.toMatchObject({ reason: 'unreachable' });
    expect(await db.boxes.count()).toBe(0);
    await session.finish();
    expect(photos).toBe(4);
    expect(await content(db)).toEqual(await content(a));
  });
});

describe('sending', () => {
  async function setUp(opts = {}) {
    const server = new FakeServer();
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    const engine = await connected(db, server, opts);
    return { server, db, box, engine };
  }

  it('sends an edit made while the record is on its way', async () => {
    const { server, db, box, engine } = await setUp();
    const { here, release } = gate(server, 'after', 'POST', '/changes');
    await updateBox(db, box, { name: 'B' });
    await here;
    await updateBox(db, box, { name: 'C', photo: photo([1]) });
    release();
    await vi.waitFor(() => expect(names(server)).toEqual(['C']));
    await reaches(engine, 'upToDate');
    expect(server.photos.size).toBe(1);
  });

  it('sends a deletion made while the record or its photo is on its way', async () => {
    const { server, db, engine } = await setUp();
    const { here, release } = gate(server, 'before', 'PUT', '/photos');
    const box = await createBox(db, { name: 'B', photo: photo([1]) });
    await here;
    await deleteBox(db, box);
    release();
    await vi.waitFor(async () => expect(await db.outbox.count()).toBe(0));
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(['A']);
  });

  it('sends again when the answer was lost, without storing twice', async () => {
    const { server, db, box, engine } = await setUp();
    failOnce(server, 'after', 'POST', '/changes');
    const { stored } = server;
    await updateBox(db, box, { name: 'B' });
    await vi.waitFor(() => expect(server.count('POST', '/changes')).toBe(3));
    await reaches(engine, 'upToDate');
    expect(server.stored).toBe(stored + 1);
  });

  it('has nothing lost when the app is closed at any point', async () => {
    for (const [when, method, path] of [
      ['before', 'POST', '/photos/missing'], ['before', 'PUT', '/photos'], ['after', 'PUT', '/photos'], ['before', 'POST', '/changes'], ['after', 'POST', '/changes'],
    ] as const) {
      const { server, db, engine } = await setUp();
      const { here, release } = gate(server, when, method, path);
      await createBox(db, { name: 'B', photo: photo([1]) });
      await here;
      const stopping = engine.stop();
      release();
      await stopping;
      expect(await db.outbox.count()).toBe(1);
      await reaches(device(db, server), 'upToDate');
      await vi.waitFor(() => expect(names(server)).toEqual(['A', 'B']));
      expect(server.photos.size).toBe(1);
    }
  });

  it('notices a takeover during sending and keeps the data and the marks', async () => {
    const { server, db, box, engine } = await setUp();
    const { here, release } = gate(server, 'before', 'POST', '/changes');
    await updateBox(db, box, { name: 'B' });
    await here;
    server.takeOver();
    release();
    await reaches(engine, 'takenOver');
    expect(engine.getStatus().pending).toBe(1);
    expect((await getBox(db, box))?.name).toBe('B');
  });

  it('has the outcome in the status as soon as syncNow is done', async () => {
    const { server, db, box, engine } = await setUp();
    await updateBox(db, box, { name: 'B' });
    await engine.syncNow();
    expect(engine.getStatus()).toMatchObject({ state: 'upToDate', pending: 0 });
    server.devices.clear();
    await engine.syncNow();
    expect(engine.getStatus().state).toBe('disconnected');
  });

  it('notices a takeover and a revoked access at the start', async () => {
    const { server, db, engine } = await setUp();
    await engine.stop();
    server.takeOver();
    const second = device(db, server);
    await reaches(second, 'takenOver');
    expect(await second.disconnect()).toBe(true);

    const other = await setUp();
    await other.engine.stop();
    other.server.devices.clear();
    const third = device(other.db, other.server);
    await reaches(third, 'disconnected');
    expect(await other.db.boxes.count()).toBe(1);
    // Connecting again is possible right away.
    const session = await third.connect(CODE);
    expect(session.situation).toBe('bothHaveData');
    await session.finish({ replaceDevice: true });
    await reaches(third, 'upToDate');
  });

  it.each([true, false])('sends from two tabs, with Web Locks: %s', async (withLocks) => {
    const server = new FakeServer();
    const a = newDb();
    const opts = { locks: withLocks ? fakeLocks() : null };
    const box = await createBox(a, { name: 'A' });
    const first = await connected(a, server, opts);
    const b = new (a.constructor as new (name: string) => ShelfDb)(a.name);
    const second = device(b, server, opts);
    await reaches(second, 'upToDate');
    let open = 0;
    let most = 0;
    server.before = async () => {
      most = Math.max(most, ++open);
      await pause(3);
    };
    server.after = () => void open--;
    for (let i = 0; i < 12; i++) {
      const db = i % 2 ? a : b;
      await updateBox(db, box, { name: `v${i}` });
      await createItem(db, { boxId: box, name: `item ${i}` });
      await pause(4);
    }
    await vi.waitFor(async () => expect(await a.outbox.count()).toBe(0));
    await reaches(first, 'upToDate');
    await reaches(second, 'upToDate');
    await expectSame(a, server);
    if (withLocks) expect(most).toBe(1);
    await second.stop();
    b.close();
  });

  it('does not wait forever for another tab', async () => {
    const { server, db, box, engine } = await setUp();
    await engine.stop();
    const locks = fakeLocks();
    // As the real ones do, a request that is given up fails.
    const asleep: typeof locks = {
      request: ((_name: string, { signal }: LockOptions) => new Promise((_, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)))) as LockManager['request'],
    };
    let current = asleep;
    const second = device(db, server, { locks: { request: ((...args: Parameters<LockManager['request']>) => current.request(...args)) as LockManager['request'] }, delays: { lock: 20 } });
    await updateBox(db, box, { name: 'B' });
    await pause(40);
    expect(names(server)).toEqual(['A']);
    current = locks;
    await reaches(second, 'upToDate');
    expect(names(server)).toEqual(['B']);
  });

  it('ends for all tabs when one disconnects, and ignores answers that come later', async () => {
    const { server, db, box, engine } = await setUp();
    const { here, release } = gate(server, 'after', 'POST', '/changes');
    await updateBox(db, box, { name: 'B' });
    await here;
    expect(await engine.disconnect()).toBe(true);
    release();
    await reaches(engine, 'off');
    await pause(30);
    expect(await getConnection(db)).toBeUndefined();
    expect(await db.outbox.count()).toBe(0);
    expect(await db.synced.count()).toBe(0);
    expect(server.devices.size).toBe(0);
    const calls = server.calls.length;
    await updateBox(db, box, { name: 'C' });
    await pause(30);
    expect(server.calls.length).toBe(calls);
  });

  it('waits when the service is not there, and goes on by itself', async () => {
    const { server, db, box, engine } = await setUp();
    const answers = [() => html(), () => html(404), () => json(404, { error: 'notFound' }), () => html(502), () => json(500, { error: 'internal' }), () => html(401), () => json(200, { ok: 1 })];
    for (const answer of answers) {
      let count = 0;
      server.before = () => (++count, answer());
      await updateBox(db, box, { description: String(answer) });
      await reaches(engine, 'offline');
      await vi.waitFor(() => expect(count).toBeGreaterThan(1));
      server.before = () => undefined;
      await reaches(engine, 'upToDate');
      await expectSame(db, server);
    }
  });

  it('gives up on a request that hangs', async () => {
    const { server, db, box, engine } = await setUp({ timeouts: { json: 30, data: 30 } });
    let hung = false;
    const { fetch } = server;
    server.fetch = fetch;
    server.before = () => {
      if (hung) return;
      hung = true;
      return pause(60);
    };
    await updateBox(db, box, { name: 'B' });
    await reaches(engine, 'offline');
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(['B']);
  });

  it('waits as long as the server says', async () => {
    const { server, db, box, engine } = await setUp({ delays: { retry: [5] } });
    let refused = 0;
    let at = 0;
    server.before = ({ path }) => {
      if (path !== '/changes') return;
      if (refused++) return void (at = Date.now());
      at = Date.now();
      return json(429, { error: 'tooMany' }, { 'Retry-After': '0.2' });
    };
    const started = Date.now();
    await updateBox(db, box, { name: 'B' });
    await reaches(engine, 'offline');
    await updateBox(db, box, { name: 'C' });
    await reaches(engine, 'upToDate');
    expect(at - started).toBeGreaterThanOrEqual(200);
    expect(refused).toBe(2);
  });

  it('sends when the connection returns and when the app comes to the front', async () => {
    const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const windowTarget = new EventTarget();
    vi.stubGlobal('document', page);
    vi.stubGlobal('window', windowTarget);
    const { server, db, box, engine } = await setUp({ delays: { retry: [60_000], check: 0 } });
    for (const [target, type] of [[windowTarget, 'online'], [page, 'visibilitychange']] as const) {
      server.before = () => {
        throw new TypeError('network');
      };
      await updateBox(db, box, { name: type });
      await reaches(engine, 'offline');
      server.before = () => undefined;
      target.dispatchEvent(new Event(type));
      await reaches(engine, 'upToDate');
      expect(names(server)).toEqual([type]);
    }
    const calls = server.count('GET', '/status');
    page.dispatchEvent(new Event('visibilitychange'));
    await vi.waitFor(() => expect(server.count('GET', '/status')).toBe(calls + 1));
  });

  it('is not stopped by a record the server refuses, and shows it until it is changed', async () => {
    const { server, db, box, engine } = await setUp();
    server.refuse.add('bad');
    const ids: number[] = [];
    for (let i = 0; i < 9; i++) ids.push(await createItem(db, { boxId: box, name: i === 4 ? 'bad' : `item ${i}` }));
    await vi.waitFor(() => expect(engine.getStatus().problems).toMatchObject([{ kind: 'item', id: ids[4], name: 'bad', reason: 'refused' }]));
    await reaches(engine, 'upToDate');
    expect(server.living()).toHaveLength(9);
    const calls = server.count('POST', '/changes');
    await engine.stop();
    const second = device(db, server);
    await reaches(second, 'upToDate');
    expect(second.getStatus().problems).toHaveLength(1);
    expect(server.count('POST', '/changes')).toBe(calls);
    await updateItem(db, ids[4]!, { name: 'good' });
    await vi.waitFor(() => expect(names(server)).toContain('good'));
    await vi.waitFor(() => expect(second.getStatus().problems).toEqual([]));
  });

  it('makes large photos smaller for sending and keeps its own', async () => {
    const shrink = vi.fn(async (blob: Blob) => blob.slice(0, 1000));
    const { server, db, engine } = await setUp({ shrink });
    const large = photo(Array.from({ length: 600_000 }, (_, i) => i % 251));
    const box = await createBox(db, { name: 'large', photo: large });
    await vi.waitFor(() => expect(names(server)).toContain('large'));
    await reaches(engine, 'upToDate');
    expect([...server.photos.values()].map((bytes) => bytes.length)).toEqual([1000]);
    expect((await db.photos.toArray())[0]!.data.byteLength).toBe(600_004);
    await updateBox(db, box, { name: 'again' });
    await vi.waitFor(() => expect(names(server)).toContain('again'));
    expect(shrink).toHaveBeenCalledTimes(1);
    const other = newDb();
    await connected(other, server);
    expect((await other.photos.toArray())[0]!.data.byteLength).toBe(1000);
  });

  it('sends a record without its photo if that can not be sent, and shows it', async () => {
    const { server, db, engine } = await setUp({ shrink: async () => Promise.reject(new Error('no image')) });
    await createBox(db, { name: 'huge', photo: photo(Array.from({ length: 600_000 }, () => 1)) });
    await createBox(db, { name: 'fine', photo: photo([1]) });
    await vi.waitFor(() => expect(engine.getStatus().problems).toMatchObject([{ kind: 'box', name: 'huge', reason: 'photo' }]));
    await reaches(engine, 'upToDate');
    expect(names(server)).toEqual(['A', 'fine', 'huge']);
    expect(server.photos.size).toBe(1);
    server.photos.clear();
    server.refusePhoto.add((await db.photoHashes.toArray())[0]!.hash);
    await updateBox(db, 3, { name: 'refused' });
    await vi.waitFor(() => expect(engine.getStatus().problems).toHaveLength(2));
    expect(names(server)).toContain('refused');
  });

  it('says when the server is full, still sends text and deletions, and goes on when there is room', async () => {
    const { server, db, box, engine } = await setUp({ delays: { retry: [10_000] } });
    server.room.photos = 0;
    const withPhoto = await createBox(db, { name: 'photo', photo: photo([1]) });
    await createItem(db, { boxId: withPhoto, name: 'text' });
    await reaches(engine, 'full');
    expect(names(server)).toEqual(['A', 'photo', 'text']);
    expect(engine.getStatus().pending).toBe(1);
    server.room.changes = 0;
    const item = (await db.items.toArray())[0]!.id;
    await createItem(db, { boxId: box, name: 'no room' });
    await deleteItem(db, item);
    await vi.waitFor(() => expect(names(server)).toEqual(['A', 'photo']));
    // A deletion of something the server never had does not hold up the others.
    await deleteItem(db, (await db.items.toArray())[0]!.id);
    const second = await createBox(db, { name: 'also no room' });
    await deleteBox(db, second);
    await deleteBox(db, withPhoto);
    await vi.waitFor(() => expect(names(server)).toEqual(['A']));
    expect(engine.getStatus().state).toBe('full');
    server.room = { photos: Infinity, changes: Infinity };
    await updateBox(db, box, { name: 'A2' });
    await reaches(engine, 'upToDate');
    await expectSame(db, server);
  });

  it('sends the photo later when there is room again, and keeps a box until its moved item is safe', async () => {
    const { server, db, box, engine } = await setUp({ delays: { retry: [10_000] } });
    const from = await createBox(db, { name: 'from' });
    const item = await createItem(db, { boxId: from, name: 'moved' });
    await vi.waitFor(() => expect(names(server)).toEqual(['A', 'from', 'moved']));
    await reaches(engine, 'upToDate');
    server.room = { photos: 0, changes: Infinity };
    await createBox(db, { name: 'photo', photo: photo([1]) });
    await reaches(engine, 'full');
    server.room = { photos: 0, changes: 0 };
    await moveItem(db, item, box);
    await deleteBox(db, from);
    const calls = server.count('POST', '/changes');
    await vi.waitFor(() => expect(server.count('POST', '/changes')).toBeGreaterThan(calls));
    await reaches(engine, 'full');
    expect(names(server)).toContain('from');
    server.room = { photos: Infinity, changes: Infinity };
    await engine.syncNow();
    await reaches(engine, 'upToDate');
    await expectSame(db, server);
    expect(server.living().find(({ data }) => data!.name === 'photo')!.data).toMatchObject({ photo: expect.any(String) });
  });

  it('wins over a time from a clock that was ahead, and a clock set back loses nothing', async () => {
    const { server, db, box, engine } = await setUp();
    const uid = await uidOf(db, box);
    const record = server.records.get(uid)!;
    server.records.set(uid, { ...record, updatedAt: Date.now() + 1_000_000 });
    await updateBox(db, box, { name: 'B' });
    await vi.waitFor(() => expect(names(server)).toEqual(['B']));
    await reaches(engine, 'upToDate');
    const { updatedAt } = (await getBox(db, box))!;
    vi.useFakeTimers({ toFake: ['Date'], now: updatedAt! - 5_000_000 });
    await updateBox(db, box, { name: 'C' });
    expect((await getBox(db, box))!.updatedAt).toBe(updatedAt! + 1);
    vi.useRealTimers();
  });

  it('tells about a version the server no longer speaks', async () => {
    const { server, db, box, engine } = await setUp({ delays: { retry: [10_000] } });
    server.before = () => json(410, { error: 'outdated' });
    await updateBox(db, box, { name: 'B' });
    await reaches(engine, 'outdated');
  });

  it('keeps code and token out of addresses, logs and errors', async () => {
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const { server, db, box, engine } = await setUp();
    const { token, code } = (await getConnection(db))!;
    expect(await engine.getCode()).toBe(CODE);
    const errors: unknown[] = [];
    await engine.connect(code).catch((error: unknown) => errors.push(error));
    server.before = () => {
      throw new TypeError(`failed ${token} ${code}`);
    };
    await updateBox(db, box, { name: 'B' });
    await reaches(engine, 'offline');
    server.before = () => undefined;
    await reaches(engine, 'upToDate');
    const broken = vi.spyOn(db.outbox, 'toArray').mockRejectedValue(new Error(token));
    await updateBox(db, box, { name: 'C' });
    await reaches(engine, 'failed');
    broken.mockRestore();
    await reaches(engine, 'upToDate');
    expect(logs.some((log) => log.mock.calls.length)).toBe(true);
    const text = JSON.stringify([server.urls, errors.map(String), engine.getStatus(), logs.map((log) => log.mock.calls.map(String))]);
    expect(text).not.toContain(token);
    expect(text).not.toContain(code);
    for (const url of server.urls) expect(url).toMatch(/^\/api\/v1\//);
    expect(errors).toMatchObject([{ reason: 'connected' }]);
  });
});
