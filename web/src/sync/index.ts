import { useSyncExternalStore } from 'react';
import { db } from '../storage/db';
import { createSyncEngine, type SyncStatus } from './engine';

export { connectLink, formatCode, parseCode } from './code';
export { CODE_LENGTH, type CodeInput, countCodeChars, formatCodeInput, readScanned } from './codeText';
export type { ConnectResult, ConnectSession, DeviceSummary, FinishOptions, Situation } from './connect';
export type { SyncProblem, SyncState, SyncStatus } from './engine';
export { isSyncError, SyncError, type SyncErrorReason } from './errors';
export { getPendingSince } from './outbox';
export type { PullProgress, Skipped } from './pull';
export type { SpaceSummary } from './wire';

/** Sync of the app's database. Off, and without any request, until the user enters a code. */
export const sync = createSyncEngine({ db });

export const useSyncStatus = (): SyncStatus => useSyncExternalStore(sync.subscribe, sync.getStatus);
