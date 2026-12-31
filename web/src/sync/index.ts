import { db } from '../storage/db';
import { createSyncEngine } from './engine';

export { connectLink, formatCode, parseCode } from './code';
export type { ConnectResult, ConnectSession, DeviceSummary, FinishOptions, Situation } from './connect';
export type { SyncProblem, SyncState, SyncStatus } from './engine';
export { isSyncError, SyncError, type SyncErrorReason } from './errors';
export type { PullProgress, Skipped } from './pull';
export type { SpaceSummary } from './wire';

/** Sync of the app's database. Off, and without any request, until the user enters a code. */
export const sync = createSyncEngine({ db });
