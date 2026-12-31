import type { ShelfDb } from '../storage/db';
import type { SyncApi } from './api';
import type { Locks } from './locks';
import type { Shrink } from './photos';

/** What the steps of sync work with. */
export interface SyncContext {
  db: ShelfDb;
  api: SyncApi;
  shrink: Shrink;
  /** Aborted when the engine stops or the connection ends. */
  signal: AbortSignal;
  /** Missing: the browser has none. */
  locks?: Locks;
  /** Called when something is done and will not be sent again. */
  onSettled?: () => void;
}
