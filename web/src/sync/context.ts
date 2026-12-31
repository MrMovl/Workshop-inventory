import type { ShelfDb } from '../storage/db';
import type { SyncApi } from './api';
import type { Shrink } from './photos';

/** What the steps of sync work with. */
export interface SyncContext {
  db: ShelfDb;
  api: SyncApi;
  shrink: Shrink;
  /** Aborted when the engine stops. */
  signal: AbortSignal;
}
