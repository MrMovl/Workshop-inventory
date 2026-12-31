export type SyncErrorReason =
  /** The text is no code, or the server does not know it. */
  | 'badCode'
  /** Too many calls; see retryAfter. */
  | 'tooMany'
  /** No connection, timeout, an error in the service, or something else answers. */
  | 'unreachable'
  /** The server no longer speaks to this version of the app. */
  | 'outdated'
  /** The token was revoked. */
  | 'unauthorized'
  /** Another device has taken over, or the operator restored the space. */
  | 'inactive'
  /** The space has moved on since it was read. */
  | 'behind'
  /** The server refuses the content. */
  | 'invalid'
  | 'tooLarge'
  /** No room left in the space or on the server. */
  | 'full'
  | 'notFound'
  /** Cancelled here. */
  | 'cancelled'
  /** This browser can't do it (no crypto.subtle, for example without https). */
  | 'unsupported'
  /** This device is connected already: disconnect first. */
  | 'connected'
  /** Both sides have data, and finish was called without `replaceDevice`. */
  | 'askFirst'
  /** The data on this device changed since the user was asked. Nothing was replaced. Ask again. */
  | 'deviceChanged'
  /** The space changed since the user was asked. Ask again. */
  | 'spaceChanged'
  /** The space has data, but nothing of it can be used by this version of the app. Nothing was changed. */
  | 'unreadable';

/** The message is only the reason: codes, tokens and answers of the server stay out of logs. */
export class SyncError extends Error {
  constructor(
    readonly reason: SyncErrorReason,
    /** How long the server wants to be left alone, in ms. */
    readonly retryAfter = 0,
  ) {
    super(reason);
    this.name = 'SyncError';
  }
}

export const isSyncError = (error: unknown, ...reasons: SyncErrorReason[]): error is SyncError =>
  error instanceof SyncError && (!reasons.length || reasons.includes(error.reason));
