// Reading a space and writing it to the database.
import type { EntityTable } from 'dexie';
import { bumpRevision, changed, deleted, getRevision, stamp, touch } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import type { RecordKind, SyncStamp } from '../storage/types';
import { patiently, type SyncApi } from './api';
import { type Connection, getConnection, putConnection, requireCurrent } from './connection';
import { SyncError } from './errors';
import { isMarkingComplete, setMarkingComplete } from './outbox';
import { type Downloaded, downloadPhotos, PhotoLost, photoPlacer } from './photos';
import type { BoxData, Change, ItemData } from './wire';

export interface PullProgress {
  phase: 'records' | 'photos';
  done: number;
  /** For records about as many as there will be. */
  total: number;
}

/** What could not be taken over from the space. */
export interface Skipped {
  /** Items whose box is not in the space. */
  items: number;
  /** Records that make no sense to this version of the app. */
  unreadable: number;
  /** Photos the server does not have, or only damaged. Their boxes and items are there. */
  photos: number;
}

export interface SpaceContent {
  /** The latest state of each record by uid, deleted ones included. */
  records: Map<string, Change>;
  unreadable: number;
  seq: number;
}

/** As many as three tables of a backup may hold. */
const MAX_RECORDS = 300_000;

export async function readSpace(
  api: SyncApi, token: string, after: number, signal: AbortSignal, report: (done: number) => void = () => undefined,
): Promise<SpaceContent> {
  const content: SpaceContent = { records: new Map(), unreadable: 0, seq: after };
  for (let more = true; more; ) {
    const page = await patiently(signal, () => api.changes(token, content.seq, signal));
    // A record that changes while we read comes again, later.
    for (const change of page.changes) content.records.set(change.uid, change);
    content.unreadable += page.unreadable;
    content.seq = page.seq;
    more = page.more;
    if (content.records.size > MAX_RECORDS) throw new SyncError('unreachable');
    report(content.records.size);
  }
  return content;
}

/** The boxes and items that can be written: an item needs its box. */
export function countUsable({ records }: SpaceContent): { usable: number; homeless: number } {
  let usable = 0;
  let homeless = 0;
  for (const { kind, data } of records.values()) {
    if (!data || kind === 'category') continue;
    const box = 'box' in data ? records.get(data.box) : undefined;
    if ('box' in data && !(box?.kind === 'box' && box.data)) homeless++;
    else usable++;
  }
  return { usable, homeless };
}

export function photosOf(records: Iterable<Change>): Set<string> {
  const hashes = new Set<string>();
  for (const { data } of records) if (data && 'photo' in data && data.photo !== null) hashes.add(data.photo);
  return hashes;
}

/** Downloads the photos and writes with them. Goes round again if one of them was lost in between. */
async function withPhotos<T>(download: () => Promise<Downloaded>, write: (downloaded: Downloaded) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    const downloaded = await download();
    try {
      return await write(downloaded);
    } catch (error) {
      if (!(error instanceof PhotoLost) || attempt === 3) throw error;
    }
  }
}

const allTables = (db: ShelfDb) => [db.categories, db.boxes, db.items, db.photos, db.meta, db.outbox, db.synced, db.photoHashes];

export interface ReplaceOptions {
  connection: Connection;
  /** The revision at which the user agreed to lose the device's data. */
  revision: number;
  /** The token of the connection at that time. */
  previousToken: string | undefined;
  signal: AbortSignal;
  report: (progress: PullProgress) => void;
}

/**
 * Replaces everything on the device with the content of the space, and saves the connection, in one
 * transaction. If the data here has changed since the user was asked, nothing is written.
 */
export function replaceWithSpace(db: ShelfDb, api: SyncApi, content: SpaceContent, opts: ReplaceOptions): Promise<Skipped> {
  const { connection, signal, report } = opts;
  const hashes = photosOf(content.records.values());
  const download = async () => {
    const downloaded = await downloadPhotos(db, api, connection.token, hashes, signal, (done, total) => report({ phase: 'photos', done, total }));
    // Look before the long write already, and give no cancelled connection a chance.
    if (signal.aborted) throw new SyncError('cancelled');
    return downloaded;
  };
  return withPhotos(download, (downloaded) =>
    db.transaction('rw', allTables(db), async () => {
      if (signal.aborted) throw new SyncError('cancelled');
      if ((await getRevision(db)) !== opts.revision || (await getConnection(db))?.token !== opts.previousToken) throw new SyncError('deviceChanged');
      const { place, used } = photoPlacer(db, downloaded, true);
      const { categories, boxes, items } = sort(content.records.values());
      const skipped: Skipped = { items: 0, unreadable: content.unreadable, photos: downloaded.unavailable.size };
      const synced: { uid: string; kind: RecordKind }[] = [];

      // The ids go on counting, so an open page never shows another entry under its id.
      await Promise.all([db.categories.clear(), db.boxes.clear(), db.items.clear(), db.outbox.clear(), db.synced.clear()]);
      const categoryIds = new Map<string, number>();
      for (const { data, uid, updatedAt } of categories) {
        if (!data) continue;
        categoryIds.set(uid, await db.categories.add({ ...data, uid, updatedAt }));
        synced.push({ uid, kind: 'category' });
      }
      const boxIds = new Map<string, number>();
      for (const { data, uid, updatedAt } of boxes) {
        if (!data) continue;
        boxIds.set(uid, await db.boxes.add({ ...boxRow(data, categoryIds.get(data.category ?? '')), photoId: await place(data.photo), uid, updatedAt }));
        synced.push({ uid, kind: 'box' });
      }
      for (const { data, uid, updatedAt } of items) {
        if (!data) continue;
        const boxId = boxIds.get(data.box);
        if (boxId === undefined) {
          skipped.items++;
          continue;
        }
        await db.items.add({ ...itemRow(data, boxId), photoId: await place(data.photo), uid, updatedAt });
        synced.push({ uid, kind: 'item' });
      }
      const unused = (await db.photos.toCollection().primaryKeys()).filter((id) => !used.has(id));
      await db.photos.bulkDelete(unused);
      await db.photoHashes.bulkDelete(unused);
      await db.synced.bulkPut(synced);
      await bumpRevision(db);
      await setMarkingComplete(db);
      await putConnection(db, connection);
      return skipped;
    }),
  );
}

/**
 * Takes over what happened in the space since it was read. What was changed here meanwhile stays,
 * since the user has seen the space's data before changing it.
 */
export function applyNewer(db: ShelfDb, api: SyncApi, token: string, content: SpaceContent, signal: AbortSignal): Promise<void> {
  const hashes = photosOf(content.records.values());
  const download = () => downloadPhotos(db, api, token, hashes, signal, () => undefined);
  return withPhotos(download, (downloaded) =>
    db.transaction('rw', allTables(db), async () => {
      const connection = await requireCurrent(db, token);
      const complete = await isMarkingComplete(db);
      const { place } = photoPlacer(db, downloaded, false);
      const { categories, boxes, items } = sort(content.records.values());

      /** True if the record was changed here: then it wins, with a time after the server's. */
      const isOurs = async (change: Change): Promise<boolean> => {
        const mark = await db.outbox.get(change.uid);
        if (!mark) return false;
        if (mark.updatedAt <= change.updatedAt) {
          const updatedAt = stamp(change.updatedAt);
          await db.outbox.update(mark.uid, { updatedAt });
          if (!mark.gone) await db.table<SyncStamp>(TABLES[mark.kind]).where('uid').equals(mark.uid).modify({ updatedAt });
        }
        return true;
      };
      /** The photo for a row that may have one already. The old one goes if it is another. */
      const swapPhoto = async (hash: string | null, old: number | null): Promise<number | null> => {
        if (old === null) return place(hash);
        if (hash !== null && (await db.photoHashes.get(old))?.hash === hash) return old;
        const next = await place(hash);
        await dropPhoto(db, old);
        return next;
      };

      for (const change of categories) {
        const { data, uid, updatedAt } = change;
        if (await isOurs(change)) continue;
        const old = await byUid(db.categories, uid);
        if (data) {
          if (old) await db.categories.put({ ...data, id: old.id, uid, updatedAt });
          else await db.categories.add({ ...data, uid, updatedAt });
          await db.synced.put({ uid, kind: 'category' });
        } else {
          if (old) await db.boxes.where('categoryId').equals(old.id).modify({ categoryId: null });
          if (old) await db.categories.delete(old.id);
          await db.synced.delete(uid);
        }
      }
      for (const change of boxes) {
        const { data, uid, updatedAt } = change;
        if (!data || (await isOurs(change))) continue;
        const old = await byUid(db.boxes, uid);
        const category = data.category === null ? undefined : await byUid(db.categories, data.category);
        const row = { ...boxRow(data, category?.id), photoId: await swapPhoto(data.photo, old?.photoId ?? null), uid, updatedAt };
        if (old) await db.boxes.put({ ...row, id: old.id });
        else await db.boxes.add(row);
        await db.synced.put({ uid, kind: 'box' });
      }
      for (const change of items) {
        const { data, uid, updatedAt } = change;
        if (await isOurs(change)) continue;
        const old = await byUid(db.items, uid);
        const box = data && (await byUid(db.boxes, data.box));
        if (data && box) {
          const row = { ...itemRow(data, box.id), photoId: await swapPhoto(data.photo, old?.photoId ?? null), uid, updatedAt };
          if (old) await db.items.put({ ...row, id: old.id });
          else await db.items.add(row);
          await db.synced.put({ uid, kind: 'item' });
          continue;
        }
        if (data && old) {
          // Moved to a box that is not here. Better in its old box than gone.
          const sync = touch({ uid, updatedAt });
          await db.items.update(old.id, sync);
          await db.outbox.put(changed('item', sync));
        } else if (data) {
          // Its box was deleted here, and an item goes with its box.
          if ((await db.outbox.get(data.box))?.gone) await db.outbox.put(deleted('item', { uid, updatedAt }));
        } else {
          if (old) await db.items.delete(old.id);
          if (old) await dropPhoto(db, old.photoId);
          await db.synced.delete(uid);
        }
      }
      // Deleted boxes come last, when it is clear what is still in them.
      for (const change of boxes) {
        const { data, uid } = change;
        if (data || (await isOurs(change))) continue;
        const old = await byUid(db.boxes, uid);
        await db.synced.delete(uid);
        if (!old) continue;
        if (await db.items.where('boxId').equals(old.id).count()) {
          // Something was put in here meanwhile. The box stays, for the space too.
          const updatedAt = stamp(change.updatedAt);
          await db.boxes.update(old.id, { updatedAt });
          await db.outbox.put(changed('box', { uid, updatedAt }));
          continue;
        }
        await db.boxes.delete(old.id);
        await dropPhoto(db, old.photoId);
      }
      await bumpRevision(db);
      if (complete) await setMarkingComplete(db);
      await putConnection(db, { ...connection, seq: content.seq });
    }),
  );
}

function sort(records: Iterable<Change>) {
  const categories: (Change & { kind: 'category' })[] = [];
  const boxes: (Change & { kind: 'box' })[] = [];
  const items: (Change & { kind: 'item' })[] = [];
  for (const change of records) {
    if (change.kind === 'category') categories.push(change);
    else if (change.kind === 'box') boxes.push(change);
    else items.push(change);
  }
  return { categories, boxes, items };
}

const boxRow = ({ name, description, createdAt }: BoxData, categoryId: number | undefined) => ({ name, description, categoryId: categoryId ?? null, createdAt });
const itemRow = ({ name, description, amount, createdAt }: ItemData, boxId: number) => ({ name, description, boxId, amount, createdAt });

const TABLES: Record<RecordKind, string> = { category: 'categories', box: 'boxes', item: 'items' };

async function dropPhoto(db: ShelfDb, id: number | null): Promise<void> {
  if (id === null) return;
  await db.photos.delete(id);
  await db.photoHashes.delete(id);
}

const byUid = <T extends { id: number }>(table: EntityTable<T, 'id'>, uid: string): PromiseLike<T | undefined> =>
  table.where('uid').equals(uid).first();
