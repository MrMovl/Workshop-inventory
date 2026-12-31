// Random use of two devices with two tabs each, on a line that loses requests and answers. The seeds
// make the choices repeatable, the timing varies. For a longer run: FUZZ_SEEDS=200 FUZZ_FROM=1 npx vitest run test/syncFuzz.test.ts
import { createHash } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { createBackup, readBackupFile, replaceAll } from '../src/backup';
import {
  createBox, createCategory, createItem, deleteBox, deleteCategory, deleteItem, moveItem, ShelfDb, StorageError, updateBox, updateItem,
} from '../src/storage';
import { getConnection } from '../src/sync/connection';
import type { SyncEngine } from '../src/sync/engine';
import { isSyncError } from '../src/sync/errors';
import { CODE, FakeServer } from './fakeServer';
import { newDb, photo } from './helpers';
import { content, device, fakeLocks } from './syncHelpers';

const FROM = Number(process.env.FUZZ_FROM ?? 1);
const SEEDS = Number(process.env.FUZZ_SEEDS ?? 4);
const ROUNDS = 5;
const createdAt = '2026-04-01 09:00:00';

afterEach(() => void vi.restoreAllMocks());

/** mulberry32 */
function randomFrom(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Line {
  uid: string;
  name: string;
  amount?: number;
  /** Category of a box, box of an item. */
  parent?: string | null;
  photo?: string | null;
}
const sorted = (lines: Line[]) => lines.sort((a, b) => (a.uid < b.uid ? -1 : 1));

async function onDevice(db: ShelfDb): Promise<Line[]> {
  const { categories, boxes, items } = await content(db);
  const hash = (text: string | null) => text && createHash('sha256').update(Buffer.from(text.split(' ')[1]!.split(',').map(Number))).digest('hex');
  return sorted([
    ...categories.map((row) => ({ uid: row.uid!, name: row.name })),
    ...boxes.map((row) => ({ uid: row.uid!, name: row.name, parent: row.category, photo: hash(row.photo) })),
    ...items.map((row) => ({ uid: row.uid!, name: row.name, amount: row.amount, parent: row.box, photo: hash(row.photo) })),
  ]);
}

/** Without the categories in `leftAlone`, which the device does not know. */
function inSpace(server: FakeServer, leftAlone: ReadonlySet<string>): Line[] {
  const isKnown = (uid: string | null) => uid !== null && !leftAlone.has(uid) && Boolean(server.records.get(uid)?.data);
  return sorted(server.living().filter(({ uid }) => !leftAlone.has(uid)).map(({ uid, data }) => {
    if ('box' in data!) return { uid, name: data.name, amount: data.amount, parent: data.box, photo: data.photo };
    if ('category' in data!) return { uid, name: data.name, parent: isKnown(data.category) ? data.category : null, photo: data.photo };
    return { uid, name: data!.name };
  }));
}

interface Device {
  dbs: [ShelfDb, ShelfDb];
  engines: SyncEngine[];
  locks: ReturnType<typeof fakeLocks> | null;
}

for (let seed = FROM; seed < FROM + SEEDS; seed++) {
  it(`loses nothing with seed ${seed}`, { timeout: 40_000 }, async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const random = randomFrom(seed);
    const below = (n: number) => Math.floor(random() * n);
    const pick = <T,>(all: readonly T[]): T => all[below(all.length)]!;
    const chance = (p: number) => random() < p;

    const server = new FakeServer();
    let lossy = 0;
    server.before = async () => {
      if (chance(0.3)) await pause(below(4));
      if (chance(lossy)) throw new TypeError('network');
    };
    server.after = () => {
      if (chance(lossy)) throw new TypeError('network');
    };

    const startTab = (db: ShelfDb, locks: Device['locks']) => device(db, server, { locks, delays: { retry: [8] } });
    const newDevice = (): Device => {
      const db = newDb();
      const dbs: Device['dbs'] = [db, new ShelfDb(db.name)];
      const locks = seed % 3 ? fakeLocks() : null;
      return { dbs, locks, engines: dbs.map((one) => startTab(one, locks)) };
    };
    const devices = [newDevice(), newDevice()];
    let counter = 0;

    async function change({ dbs }: Device): Promise<void> {
      const db = pick(dbs);
      const [categories, boxes, items] = [await db.categories.toArray(), await db.boxes.toArray(), await db.items.toArray()];
      const name = `n${++counter}`;
      const picture = () => (chance(0.4) ? photo([below(6)]) : null);
      const maybePicture = () => (chance(0.5) ? { photo: picture() } : {});
      const categoryId = categories.length ? pick(categories).id : null;
      const what = below(13);
      if (what === 0) await createCategory(db, { name, color: '#000000' });
      else if (what <= 2) await createBox(db, { name, categoryId, photo: picture() });
      else if (what <= 5 && boxes.length) await createItem(db, { boxId: pick(boxes).id, name, photo: picture() });
      else if (what === 6 && boxes.length) await updateBox(db, pick(boxes).id, { name, categoryId, ...maybePicture() });
      else if (what === 7 && items.length) await updateItem(db, pick(items).id, { name, ...maybePicture() });
      else if (what === 8 && items.length) await moveItem(db, pick(items).id, pick(boxes).id);
      else if (what === 9 && items.length) await deleteItem(db, pick(items).id);
      else if (what === 10) {
        if (chance(0.4) && boxes.length) await deleteBox(db, pick(boxes).id);
        else if (chance(0.5) && categories.length) await deleteCategory(db, pick(categories).id);
        else if (chance(0.2)) await replaceAll(db, await readBackupFile((await createBackup(db)).blob));
      } else if (what > 10) {
        // An open tab with version 0.1, which makes no marks.
        await db.transaction('rw', db.boxes, db.items, db.meta, async () => {
          const revision = ((await db.meta.get('revision'))?.value as number | undefined) ?? 0;
          await db.meta.put({ key: 'revision', value: revision + 1 });
          if (chance(0.5)) await db.boxes.add({ name, description: '', categoryId: null, photoId: null, createdAt });
          else if (items.length) await db.items.delete(pick(items).id);
          else if (boxes.length) await db.boxes.update(pick(boxes).id, { name });
        });
      }
    }
    /** What a tab chose can be gone by then, through the other one. */
    const tryChange = (one: Device) => change(one).catch((error: unknown) => {
      if (!(error instanceof StorageError)) throw error;
    });

    /** Connects and returns the categories of the space that the device left alone. */
    async function connect(one: Device): Promise<Set<string>> {
      const [db] = one.dbs;
      for (;;) {
        try {
          const session = await pick(one.engines).connect(CODE);
          for (;;) {
            try {
              const { source } = await session.finish({ replaceDevice: true });
              if (source === 'space') return new Set();
              const known = new Set([...(await onDevice(db)).map(({ uid }) => uid), ...(await db.outbox.toCollection().primaryKeys())]);
              return new Set(server.living().filter(({ kind, uid }) => kind === 'category' && !known.has(uid)).map(({ uid }) => uid));
            } catch (error) {
              if (!isSyncError(error, 'unreachable', 'deviceChanged', 'spaceChanged')) throw error;
            }
          }
        } catch (error) {
          if (!isSyncError(error, 'unreachable')) throw error;
        }
      }
    }

    for (let i = 0; i < 6; i++) await tryChange(devices[0]!);
    for (let round = 0; round < ROUNDS; round++) {
      const one = devices[round % 2]!;
      const before = devices[(round + 1) % 2]!;
      const [db] = one.dbs;
      // Half of the time the other device goes on while this one takes over.
      const isQuiet = chance(0.5);
      const others = !isQuiet && round ? (async () => {
        for (let i = 0; i < 4; i++) {
          await tryChange(before);
          await pause(below(6));
        }
      })() : undefined;
      const state = (await getConnection(db))?.state;
      if (state === 'active' || state === 'activating') await one.engines[0]!.disconnect();
      const leftAlone = await connect(one);
      if (isQuiet && round && !leftAlone.size && server.living().some(({ kind }) => kind !== 'category')) {
        expect((await onDevice(db)).map(({ uid }) => uid)).toEqual((await onDevice(before.dbs[0])).map(({ uid }) => uid));
      }

      lossy = chance(0.6) ? 0.15 : 0;
      for (let i = 0; i < 14; i++) {
        await tryChange(one);
        if (chance(0.6)) await pause(below(9));
        if (chance(0.06)) {
          const tab = below(2);
          await one.engines[tab]!.stop();
          one.engines[tab] = startTab(one.dbs[tab]!, one.locks);
        }
      }
      await others;

      lossy = 0;
      await vi.waitFor(async () => {
        for (const engine of one.engines) expect(engine.getStatus()).toMatchObject({ state: 'upToDate', pending: 0, problems: [] });
        expect(inSpace(server, leftAlone)).toEqual(await onDevice(db));
      }, { timeout: 3000, interval: 15 });
      for (const uid of leftAlone) expect(server.records.get(uid)?.data).toBeTruthy();
      // Every record has a photo row of its own.
      const used = [...(await db.boxes.toArray()), ...(await db.items.toArray())].flatMap(({ photoId }) => photoId ?? []);
      expect(new Set(used).size).toBe(used.length);
      expect((await db.photos.toCollection().primaryKeys())).toEqual(expect.arrayContaining(used));
    }
    for (const { dbs, engines } of devices) {
      for (const engine of engines) await engine.stop();
      dbs[1].close();
    }
  });
}
