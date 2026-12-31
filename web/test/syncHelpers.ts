import { afterEach, expect, vi } from 'vitest';
import type { ShelfDb } from '../src/storage';
import { createSyncEngine, type EngineOptions, type SyncEngine } from '../src/sync/engine';
import { CODE, type FakeServer } from './fakeServer';

const engines: SyncEngine[] = [];
afterEach(async () => {
  for (const engine of engines.splice(0)) await engine.stop();
});

const QUICK = { change: 5, retry: [20], check: 60_000, lock: 500 };

/** A device: a started engine with short pauses. */
export function device(db: ShelfDb, server: FakeServer, opts: Partial<EngineOptions> = {}): SyncEngine {
  const engine = createSyncEngine({ db, fetch: server.fetch, ...opts, delays: { ...QUICK, ...opts.delays } });
  engines.push(engine);
  engine.start();
  return engine;
}

/** Web Locks for the tabs of a test. Node has them only since version 24. */
export function fakeLocks(): NonNullable<EngineOptions['locks']> {
  let last: Promise<unknown> = Promise.resolve();
  const request = (_name: string, _opts: LockOptions, action: () => Promise<unknown>) => {
    const mine = last.then(action);
    last = mine.catch(() => undefined);
    return mine;
  };
  return { request: request as LockManager['request'] };
}

export const reaches = (engine: SyncEngine, state: string) => vi.waitFor(() => expect(engine.getStatus().state).toBe(state), { timeout: 3000, interval: 5 });

/** Connects a device and waits until both sides are the same. */
export async function connected(db: ShelfDb, server: FakeServer, opts: Partial<EngineOptions> = {}): Promise<SyncEngine> {
  const engine = device(db, server, opts);
  await (await engine.connect(CODE)).finish();
  await reaches(engine, 'upToDate');
  return engine;
}

/** Everything the user has by uid, without the ids, which differ between devices. */
export async function content(db: ShelfDb) {
  const [categories, boxes, items] = await Promise.all([db.categories.toArray(), db.boxes.toArray(), db.items.toArray()]);
  const photos = new Map((await db.photos.toArray()).map((photo) => [photo.id, `${photo.mime} ${[...new Uint8Array(photo.data)].join()}`]));
  const uidOf = (rows: { id: number; uid?: string }[], id: number | null) => rows.find((row) => row.id === id)?.uid ?? null;
  const byUid = <T extends { uid?: string }>(rows: T[]) => rows.sort((a, b) => (a.uid! < b.uid! ? -1 : 1));
  return {
    categories: byUid(categories.map(({ id: _, ...row }) => row)),
    boxes: byUid(boxes.map(({ id: _, categoryId, photoId, ...row }) => ({ ...row, category: uidOf(categories, categoryId), photo: photos.get(photoId ?? 0) ?? null }))),
    items: byUid(items.map(({ id: _, boxId, photoId, ...row }) => ({ ...row, box: uidOf(boxes, boxId), photo: photos.get(photoId ?? 0) ?? null }))),
  };
}

/** What the server has and the device has, by uid, name and time. They must be the same when all is sent. */
export async function expectSame(db: ShelfDb, server: FakeServer): Promise<void> {
  const rows = [...(await db.categories.toArray()), ...(await db.boxes.toArray()), ...(await db.items.toArray())];
  const line = (uid: string | undefined, name: string) => `${uid} ${name}`;
  expect(server.living().map(({ uid, data }) => line(uid, data!.name)).sort()).toEqual(rows.map(({ uid, name }) => line(uid, name)).sort());
}
