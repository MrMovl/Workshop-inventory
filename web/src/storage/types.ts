// Same fields as the Expo app (../../../src/types/index.ts), with photoId in place of photoUri.

export type PhotoMime = 'image/jpeg' | 'image/png' | 'image/webp';

export interface Category {
  id: number;
  name: string;
  /** `#RRGGBB` */
  color: string;
  /** UTC, `YYYY-MM-DD HH:MM:SS`, as in the Android app's SQLite. See parseCreatedAt. */
  createdAt: string;
}

export interface Box {
  id: number;
  name: string;
  description: string;
  photoId: number | null;
  categoryId: number | null;
  createdAt: string;
}

export interface Item {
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
