import type { Change } from './changes.ts';
import { ApiError } from './errors.ts';
import type { Store } from './store.ts';

/** Counted on top of the text of each version, for its row and indexes. */
const ROW_BYTES = 200;
/** A page of changes ends early at this size, so that long descriptions do not fill the memory. */
const PAGE_BYTES = 1024 * 1024;

interface RecordRow {
  uid: string;
  kind: string;
  seq: number;
  updated_at: number;
  stored_at: number;
  data: string | null;
  photo: string | null;
  size: number;
}

type Version = Pick<RecordRow, 'data' | 'photo'>;

export interface Summary {
  boxes: number;
  items: number;
  photos: number;
  seq: number;
  lastChangeAt: number | null;
}

/** Counts living records, and the photos they name that are here. */
export function summary(store: Store, spaceId: number): Summary {
  const count = (kind: string) =>
    store.get<{ n: number }>(
      'SELECT count(*) AS n FROM records WHERE space_id = ? AND kind = ? AND data IS NOT NULL',
      spaceId,
      kind,
    )!.n;
  const photos = store.get<{ n: number }>(
    `SELECT count(*) AS n FROM photos p WHERE space_id = ?
     AND EXISTS (SELECT 1 FROM records r WHERE r.space_id = p.space_id AND r.photo = p.hash)`,
    spaceId,
  )!.n;
  const space = store.get<{ seq: number; last_change_at: number | null }>(
    'SELECT seq, last_change_at FROM spaces WHERE id = ?',
    spaceId,
  )!;
  return { boxes: count('box'), items: count('item'), photos, seq: space.seq, lastChangeAt: space.last_change_at };
}

/**
 * The latest state of the records changed after `after`, as JSON text. A record that changes while a
 * device reads page by page moves to the end, so the device meets it there.
 */
export function readChanges(store: Store, spaceId: number, after: number, limit: number): string {
  const rows = store.all<{ seq: number; size: number }>(
    'SELECT seq, size FROM records WHERE space_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    spaceId,
    after,
    limit + 1,
  );
  let bytes = 0;
  let count = 0;
  while (count < Math.min(limit, rows.length) && (count === 0 || bytes + rows[count]!.size <= PAGE_BYTES)) {
    bytes += rows[count++]!.size;
  }
  const seq = rows[count - 1]?.seq ?? after;
  const changes = store
    .all<RecordRow>(
      `SELECT kind, uid, updated_at, data, seq FROM records
       WHERE space_id = ? AND seq > ? AND seq <= ? ORDER BY seq`,
      spaceId,
      after,
      seq,
    )
    .map(
      (row) =>
        `{"kind":"${row.kind}","uid":"${row.uid}","updatedAt":${row.updated_at},"data":${row.data},"seq":${row.seq}}`,
    );
  return `{"changes":[${changes.join(',')}],"seq":${seq},"more":${count < rows.length}}`;
}

/** Stores the changes in order. Must run in a transaction. */
export function storeChanges(store: Store, spaceId: number, changes: Change[]): { seq: number; ignored: string[] } {
  const now = store.now();
  const ignored: string[] = [];
  const writer = new Writer(store, spaceId);
  let grown = false;

  for (const change of changes) {
    const stored = writer.read(change.uid);
    if (stored && stored.kind !== change.kind) throw new ApiError('invalid');
    // A clock that is ahead must not win over every later change.
    const updatedAt = Math.min(change.updatedAt, Math.max(now, stored ? stored.updated_at + 1 : 0));
    if (stored && updatedAt < stored.updated_at) {
      ignored.push(change.uid);
    } else if (stored && stored.data === change.data) {
      if (updatedAt > stored.updated_at) writer.touch(change.uid, updatedAt);
    } else {
      writer.write(change.kind, change.uid, updatedAt, change, stored);
      // Deleting stays possible in a full space.
      if (change.data !== null || !stored) grown = true;
    }
  }

  writer.finish();
  if (grown && isOverQuota(store, spaceId)) throw new ApiError('full');
  return { seq: writer.seq, ignored };
}

/**
 * Brings every record back to its version of the given time, as new changes. What did not exist then
 * is deleted. Must run in a transaction. Returns the number of changed records.
 */
export function restoreRecords(store: Store, spaceId: number, time: number): number {
  const now = store.now();
  const writer = new Writer(store, spaceId);
  const uids = store.all<{ uid: string }>(
    `SELECT uid FROM records WHERE space_id = ?
     ORDER BY CASE kind WHEN 'category' THEN 0 WHEN 'box' THEN 1 ELSE 2 END, seq`,
    spaceId,
  );
  let count = 0;
  for (const { uid } of uids) {
    const stored = writer.read(uid)!;
    const then: Version =
      stored.stored_at <= time
        ? stored
        : (store.get<Version>(
            `SELECT data, photo FROM history WHERE space_id = ? AND uid = ? AND stored_at <= ? AND replaced_at > ?
             ORDER BY seq DESC LIMIT 1`,
            spaceId,
            uid,
            time,
            time,
          ) ?? { data: null, photo: null });
    if (then.data === stored.data) continue;
    writer.write(stored.kind, uid, Math.max(now, stored.updated_at + 1), then, stored);
    count++;
  }
  writer.finish();
  return count;
}

export function isOverQuota(store: Store, spaceId: number, added = 0): boolean {
  const { bytes } = store.get<{ bytes: number }>(
    'SELECT data_bytes + photo_bytes AS bytes FROM spaces WHERE id = ?',
    spaceId,
  )!;
  return bytes + added > store.quota;
}

/** Writes versions of records and keeps the space's counters. */
class Writer {
  seq: number;
  readonly #store: Store;
  readonly #spaceId: number;
  readonly #startSeq: number;
  /** Never before an earlier change, or the history would have versions that end before they begin. */
  readonly #storedAt: number;
  #bytes = 0;

  constructor(store: Store, spaceId: number) {
    this.#store = store;
    this.#spaceId = spaceId;
    const space = store.get<{ seq: number; last_change_at: number | null }>(
      'SELECT seq, last_change_at FROM spaces WHERE id = ?',
      spaceId,
    )!;
    this.seq = this.#startSeq = space.seq;
    this.#storedAt = Math.max(store.now(), space.last_change_at ?? 0);
  }

  read(uid: string): RecordRow | undefined {
    return this.#store.get<RecordRow>(
      `SELECT uid, kind, seq, updated_at, stored_at, data, photo, size FROM records WHERE space_id = ? AND uid = ?`,
      this.#spaceId,
      uid,
    );
  }

  /** The same content with a later time: a new place in the order, but no new version. */
  touch(uid: string, updatedAt: number): void {
    this.#store.run(
      'UPDATE records SET seq = ?, updated_at = ? WHERE space_id = ? AND uid = ?',
      ++this.seq,
      updatedAt,
      this.#spaceId,
      uid,
    );
  }

  write(kind: string, uid: string, updatedAt: number, version: Version, stored: RecordRow | undefined): void {
    const size = ROW_BYTES + (version.data === null ? 0 : Buffer.byteLength(version.data));
    if (stored) {
      this.#store.run(
        `INSERT INTO history (space_id, uid, seq, stored_at, replaced_at, data, photo, size)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        this.#spaceId,
        uid,
        stored.seq,
        stored.stored_at,
        this.#storedAt,
        stored.data,
        stored.photo,
        stored.size,
      );
    }
    this.#store.run(
      `INSERT INTO records (space_id, uid, kind, seq, updated_at, stored_at, data, photo, size)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (space_id, uid) DO UPDATE SET seq = excluded.seq, updated_at = excluded.updated_at,
         stored_at = excluded.stored_at, data = excluded.data, photo = excluded.photo, size = excluded.size`,
      this.#spaceId,
      uid,
      kind,
      ++this.seq,
      updatedAt,
      this.#storedAt,
      version.data,
      version.photo,
      size,
    );
    this.#bytes += size;
  }

  finish(): void {
    if (this.seq === this.#startSeq) return;
    this.#store.run(
      'UPDATE spaces SET seq = ?, last_change_at = ?, data_bytes = data_bytes + ? WHERE id = ?',
      this.seq,
      this.#storedAt,
      this.#bytes,
      this.#spaceId,
    );
  }
}
