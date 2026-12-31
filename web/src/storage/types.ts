// Same fields as the Expo app (../../../src/types/index.ts), with photoId in place of photoUri.

export type PhotoMime = 'image/jpeg' | 'image/png' | 'image/webp';

/**
 * What sync needs of a record. Rows have both since version 2 of the database, except those written
 * later by an open tab with the old version.
 */
export interface SyncStamp {
  /** Lower case UUID, the same on every device. */
  uid: string;
  /** Time of the last change in ms since 1970; grows with every change. */
  updatedAt: number;
}

export interface Category extends Partial<SyncStamp> {
  id: number;
  name: string;
  /** `#RRGGBB` */
  color: string;
  /** UTC, `YYYY-MM-DD HH:MM:SS`, as in the Android app's SQLite. See parseCreatedAt. */
  createdAt: string;
}

export interface Box extends Partial<SyncStamp> {
  id: number;
  name: string;
  description: string;
  photoId: number | null;
  categoryId: number | null;
  createdAt: string;
}

export interface Item extends Partial<SyncStamp> {
  id: number;
  boxId: number;
  name: string;
  description: string;
  photoId: number | null;
  amount: number;
  createdAt: string;
}

/** The bytes are kept as an ArrayBuffer: Blobs in IndexedDB are unreliable in older WebKit. */
export interface Photo {
  id: number;
  data: ArrayBuffer;
  mime: PhotoMime;
}

export interface MetaRow {
  key: string;
  value: unknown;
}

export type RecordKind = 'category' | 'box' | 'item';

/** A record that has to be sent. Only its latest change counts, so there is one row per record. */
export interface OutboxRow extends SyncStamp {
  kind: RecordKind;
  /** Deleted here. */
  gone?: true;
  /**
   * Not sent again until the record changes or the user asks: the server refuses it, or it was sent
   * without its photo, which can't be made small enough or is refused.
   */
  problem?: 'refused' | 'photo';
}

/** A record the server has. Shows what an old tab deleted without a mark. */
export interface SyncedRow {
  uid: string;
  kind: RecordKind;
}

/** The hash a photo has on the server. A large photo is sent smaller, so it need not be that of its own bytes. */
export interface PhotoHashRow {
  photoId: number;
  hash: string;
  /** Downloaded at this time (ms), but not used by any box or item yet. */
  staged?: number;
}

/** What storage accepts. The backup reader uses the same limits, so every export can be imported. */
export const LIMITS = {
  name: 1000,
  description: 20_000,
  photoBytes: 20_000_000,
} as const;

export type StorageErrorReason =
  /** The box, item or category does not exist (any more). */
  | 'notFound'
  /** Empty name, amount below 1, bad colour, or text over LIMITS. */
  | 'invalid'
  /** The photo is no JPEG, PNG or WebP, or too large. */
  | 'photo';

export class StorageError extends Error {
  constructor(
    readonly reason: StorageErrorReason,
    detail: string,
  ) {
    super(`${reason}: ${detail}`);
    this.name = 'StorageError';
  }
}
