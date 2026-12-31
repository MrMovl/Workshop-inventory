// The version 1 backup file of the Android app (../../../src/utils/backup.ts): one JSON object,
// photos as base64 in photoData. Both apps can read each other's files.
import type { Category } from '../storage/types';

export const BACKUP_VERSION = 1;

interface PhotoFields {
  /** The Android app names the photo file after the last part of this on import. */
  photoUri: string | null;
  photoData: string | null;
}

// The sync fields stay out: an import makes new records, also when a file is read twice.
export type CategoryRecord = Omit<Category, 'uid' | 'updatedAt'>;

export interface BoxRecord extends PhotoFields {
  id: number;
  name: string;
  description: string;
  categoryId: number | null;
  createdAt: string;
}

export interface ItemRecord extends PhotoFields {
  id: number;
  boxId: number;
  name: string;
  description: string;
  amount: number;
  createdAt: string;
}

/** Upper limits for a backup file. The bytes stay below the longest string V8 can hold. */
export const BACKUP_LIMITS = {
  fileBytes: 500_000_000,
  rowsPerTable: 100_000,
  /** The Android app's ids are far below; a huge id would exhaust the database's counter. */
  id: 2 ** 31 - 1,
} as const;

export type BackupErrorReason =
  /** Not JSON, or not a ShelfMate backup at all. */
  | 'notBackup'
  /** Made by a newer app version. */
  | 'version'
  /** A ShelfMate backup with wrong or missing values. */
  | 'damaged'
  /** Over BACKUP_LIMITS. */
  | 'tooLarge';

export class BackupError extends Error {
  constructor(
    readonly reason: BackupErrorReason,
    /** Where the problem is, for example `items[3].amount`. For bug reports, not translated. */
    readonly detail = '',
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'BackupError';
  }
}
