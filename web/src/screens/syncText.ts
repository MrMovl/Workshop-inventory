// What automatic backup says in words, apart from the pages so that it can be tested.
import type { MessageKey } from '../i18n';
import { CODE_LENGTH, countCodeChars, isSyncError, parseCode, type SyncErrorReason, type SyncState, type SyncStatus } from '../sync';

const DAY = 24 * 60 * 60 * 1000;
/** So long changes may wait before the home page says so. */
export const STUCK_DAYS = 3;

/** Set up, even if it does not send any more. Undefined while that is not known yet. */
export const isSetUp = ({ state }: Pick<SyncStatus, 'state'>): boolean | undefined => (state === 'loading' ? undefined : state !== 'off');

/** Another device has taken over, or the access has ended: only connecting again helps. */
export const hasEnded = (state: SyncState): boolean => state === 'takenOver' || state === 'disconnected';

export function stateKey({ state, problems }: Pick<SyncStatus, 'state' | 'problems'>): MessageKey {
  return state === 'upToDate' && problems.length ? 'sync.state.exceptProblems' : `sync.state.${state}`;
}

/**
 * What the home page has to say: only what the user can or must do something about. Null for all
 * that passes by itself, such as a short time offline.
 */
export function noticeKey({ state, problems }: Pick<SyncStatus, 'state' | 'problems'>, pendingSince: number | null, now = Date.now()): MessageKey | null {
  if (state === 'takenOver' || state === 'disconnected' || state === 'full' || state === 'outdated') return `sync.notice.${state}`;
  // While it is sending, old changes are just about to go.
  if ((state === 'offline' || state === 'failed') && pendingSince !== null && now - pendingSince >= STUCK_DAYS * DAY) return 'sync.notice.stuck';
  return state !== 'off' && state !== 'loading' && problems.length ? 'sync.notice.problems' : null;
}

export interface Message {
  key: MessageKey;
  params?: Record<string, string | number>;
}

/** What is wrong with a code as typed, before the server is asked. */
export function codeProblem(text: string): Message | null {
  if (parseCode(text)) return null;
  const count = countCodeChars(text);
  return count ? { key: 'connect.error.length', params: { count, length: CODE_LENGTH } } : { key: 'connect.error.empty' };
}

const CONNECT_ERRORS: Partial<Record<SyncErrorReason, MessageKey>> = {
  badCode: 'connect.error.badCode',
  unreachable: 'connect.error.unreachable',
  behind: 'connect.error.busy',
  outdated: 'connect.error.outdated',
  unauthorized: 'connect.error.ended',
  inactive: 'connect.error.ended',
  unreadable: 'connect.error.unreadable',
  unsupported: 'connect.error.unsupported',
  connected: 'connect.error.connected',
};

/** Why connecting did not work. In every case the data on this device is as it was. */
export function connectError(error: unknown, isStorageFull: (error: unknown) => boolean): Message {
  if (isSyncError(error, 'tooMany')) {
    return error.retryAfter ? { key: 'connect.error.tooMany', params: { minutes: Math.ceil(error.retryAfter / 60_000) } } : { key: 'connect.error.tooManyLater' };
  }
  if (isStorageFull(error)) return { key: 'connect.error.storageFull' };
  return { key: (isSyncError(error) && CONNECT_ERRORS[error.reason]) || 'connect.error.failed' };
}
