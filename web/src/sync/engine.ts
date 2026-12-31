import type { ShelfDb } from '../storage/db';
import { getRevision } from '../storage/changes';
import { reconnect, watch } from '../storage/recover';
import type { RecordKind } from '../storage/types';
import { createApi, type Timeouts } from './api';
import { activate, ConnectSession } from './connect';
import { type Connection, forgetConnection, getConnection, updateConnection } from './connection';
import type { SyncContext } from './context';
import { isSyncError, SyncError } from './errors';
import { type Locks, withLock } from './locks';
import { findUnmarkedChanges, isMarkingComplete } from './outbox';
import { dropOldHashes, dropStagedPhotos, type Shrink, shrinkPhoto } from './photos';
import { push } from './push';

export type SyncState =
  /** The database was not read yet. */
  | 'loading'
  /** Never set up, or disconnected here. */
  | 'off'
  /** The space's data is here; the server has yet to accept this device as the one that writes. */
  | 'connecting'
  | 'upToDate'
  /** There are changes that will be sent soon. */
  | 'waiting'
  | 'sending'
  /** No connection, or the service does not answer. Tried again by itself. */
  | 'offline'
  /** Another device has taken over, or the operator has restored the space. Nothing is sent any more. */
  | 'takenOver'
  /** The operator ended the access. Nothing is sent any more. */
  | 'disconnected'
  /** No room on the server. Tried again after changes and from time to time. */
  | 'full'
  /** The server needs a newer version of the app. */
  | 'outdated'
  /** Something went wrong on this device. Tried again by itself. */
  | 'failed';

/** A record that is not completely on the server, although everything else is. */
export interface SyncProblem {
  kind: RecordKind;
  uid: string;
  /** For a link to it. Null if it is deleted here. */
  id: number | null;
  name: string;
  /**
   * refused: the server does not take it. photo: it is there, but without its photo, or with an earlier
   * one, since the photo is lost on this device or the server does not take it.
   */
  reason: 'refused' | 'photo';
}

export interface SyncStatus {
  state: SyncState;
  /** Changed records not on the server yet, without `problems`. */
  pending: number;
  /** When everything was last known to be on the server, ms since 1970. */
  lastSuccessAt: number | null;
  problems: SyncProblem[];
}

export interface EngineOptions {
  db: ShelfDb;
  fetch?: typeof fetch;
  shrink?: Shrink;
  /** Null: the browser has none. */
  locks?: Locks;
  timeouts?: Timeouts;
  delays?: Partial<Delays>;
}

interface Delays {
  /** From a change to sending it, so a few quick ones go together. */
  change: number;
  /** The pauses after failures; the last one repeats. */
  retry: readonly number[];
  /** Coming to the front asks the server only if it was not asked for so long. */
  check: number;
  /** How long to wait for another tab that is sending. */
  lock: number;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DELAYS: Delays = {
  change: 2 * SECOND,
  retry: [5 * SECOND, 20 * SECOND, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE],
  check: 10 * MINUTE,
  lock: 2 * MINUTE,
};

type Failure = 'offline' | 'full' | 'outdated' | 'failed';

interface Snapshot {
  connection: Connection | undefined;
  revision: number;
  pending: number;
  problems: SyncProblem[];
}

export type SyncEngine = ReturnType<typeof createSyncEngine>;

/**
 * Sync for one database: one per tab. Without a connection it only watches the database, and makes
 * no request at all.
 */
export function createSyncEngine(options: EngineOptions) {
  const { db } = options;
  const delays = { ...DELAYS, ...options.delays };
  const locks = options.locks === undefined ? globalThis.navigator?.locks : options.locks;
  const listeners = new Set<() => void>();

  let status: SyncStatus = { state: 'loading', pending: 0, lastSuccessAt: null, problems: [] };
  let snapshot: Snapshot | undefined;
  let failure: Failure | null = null;
  let failures = 0;
  /** Until then only the user can start a try. */
  let pausedUntil = 0;
  let mayAskAgainAt = 0;
  let lastContactAt = 0;
  let timer: { at: number; id: ReturnType<typeof setTimeout> } | undefined;
  let running: Promise<void> | undefined;
  let runAgain = false;
  let control: AbortController | undefined;
  /** Of the run at work, to break it off without stopping the engine. */
  let current: { token: string; control: AbortController } | undefined;
  let stopWatching: (() => void)[] = [];

  const api = createApi(options.fetch, options.timeouts, () => {
    lastContactAt = Date.now();
    if (failure !== 'offline') return;
    failure = null;
    publish();
  });
  const context = (signal: AbortSignal): SyncContext => ({ db, api, shrink: options.shrink ?? shrinkPhoto, signal, locks });

  function publish(): void {
    const next = snapshot ? { ...toStatus(snapshot), state: stateOf(snapshot) } : status;
    if (JSON.stringify(next) === JSON.stringify(status)) return;
    status = next;
    for (const listener of listeners) listener();
  }

  function stateOf({ connection, pending }: Snapshot): SyncState {
    if (!connection) return 'off';
    if (connection.state === 'inactive') return 'takenOver';
    if (connection.state === 'revoked') return 'disconnected';
    if (failure) return failure;
    if (connection.state === 'activating') return 'connecting';
    if (!pending) return 'upToDate';
    return running ? 'sending' : 'waiting';
  }

  function wake(delay: number, opts: { evenWhenPaused?: boolean } = {}): void {
    if (!control) return;
    const at = Math.max(Date.now() + delay, opts.evenWhenPaused ? mayAskAgainAt : pausedUntil);
    if (timer && timer.at <= at) return;
    clearTimeout(timer?.id);
    timer = { at, id: setTimeout(() => {
      timer = undefined;
      if (Date.now() < mayAskAgainAt) wake(0);
      else void run();
    }, at - Date.now()) };
  }

  /** Never rejects. One run at a time; a call during a run makes another one follow. */
  function run(): Promise<void> {
    if (running) {
      runAgain = true;
      return running;
    }
    running = attempt().finally(() => {
      running = current = undefined;
      publish();
      if (runAgain) wake(0);
      runAgain = false;
    });
    return running;
  }

  async function attempt(): Promise<void> {
    if (!control) return;
    const mine = new AbortController();
    const { signal } = mine;
    const used = db.backendDB();
    let token = '';
    try {
      const connection = await getConnection(db);
      if (!isLive(connection)) return;
      token = connection.token;
      if (!control || control.signal.aborted) return;
      current = { token, control: mine };
      publish();
      await exclusively(signal, () => work(token, signal));
      failure = null;
      failures = pausedUntil = mayAskAgainAt = 0;
    } catch (error) {
      if (signal.aborted || isSyncError(error, 'cancelled')) return;
      if (isSyncError(error, 'inactive', 'unauthorized')) {
        const state = error.reason === 'inactive' ? 'inactive' : 'revoked';
        // If this fails, the next try gets the same answer.
        await updateConnection(db, token, { state }).catch(() => undefined);
        return;
      }
      if (!(error instanceof SyncError)) {
        // Only the name: the message could hold data. Perhaps the connection to the database was lost.
        console.error('Sync failed:', error instanceof Error ? error.name : typeof error);
        await reconnect(db, used);
      }
      failure = failureOf(error);
      const pause = failure === 'outdated' ? Infinity : failures++;
      const wait = delays.retry[Math.min(pause, delays.retry.length - 1)] ?? MINUTE;
      if (isSyncError(error) && error.retryAfter) mayAskAgainAt = Date.now() + Math.max(error.retryAfter, wait);
      pausedUntil = Math.max(Date.now() + wait, mayAskAgainAt);
      wake(0);
    }
  }

  /** The rest stays marked. Aborted between two steps, nothing is lost. */
  const breakOff = () => current?.control.abort();

  /**
   * One tab sends at a time. Without Web Locks two may do so: that is wasteful but does no harm, since
   * the server keeps the later state of a record and a mark goes only when its very change was sent.
   */
  async function exclusively(signal: AbortSignal, action: () => Promise<void>): Promise<void> {
    if (await withLock(locks, `sync-${db.name}`, delays.lock, signal, action)) return;
    // The other tab sends our changes too. In case it is asleep, get in line again soon: that costs no request.
    if (!signal.aborted) wake(delays.retry[0] ?? MINUTE);
    throw new SyncError('cancelled');
  }

  async function work(token: string, signal: AbortSignal): Promise<void> {
    // Another tab can have changed this while we waited for it.
    const connection = await getConnection(db);
    if (connection?.token !== token || !isLive(connection)) return;
    // What gets through shows that the way is free, so the next failure starts with a short pause again.
    const steps: SyncContext = { ...context(signal), onSettled: () => void (failures = 0) };
    await findUnmarkedChanges(db, token);
    if (connection.state === 'activating') {
      await activate(steps, connection);
      await updateConnection(db, token, { state: 'active' });
    }
    const sent = await push(steps, token);
    if (!sent && Date.now() - lastContactAt >= delays.check && !(await api.status(token, signal)).active) throw new SyncError('inactive');
    await updateConnection(db, token, { lastSuccessAt: lastContactAt });
  }

  function onSnapshot(next: Snapshot): void {
    const before = snapshot;
    snapshot = next;
    if (next.connection?.token !== before?.connection?.token) {
      failure = null;
      failures = pausedUntil = mayAskAgainAt = lastContactAt = 0;
      // Disconnected, perhaps in another tab: what is on its way is of no use any more.
      if (current && current.token !== next.connection?.token) breakOff();
    }
    publish();
    if (!isLive(next.connection)) return;
    if (next.connection.token !== before?.connection?.token) wake(0);
    // Our own writing leaves the revision as it is.
    else if (next.revision !== before?.revision) wake(delays.change, { evenWhenPaused: failure === 'full' });
  }

  const onFront = () => {
    if (document.visibilityState !== 'visible' || !isLive(snapshot?.connection)) return;
    if (failure || status.pending || Date.now() - lastContactAt >= delays.check) wake(0, { evenWhenPaused: true });
  };
  const onOnline = () => {
    if (isLive(snapshot?.connection)) wake(0, { evenWhenPaused: true });
  };

  /** The browser is about to stop this page for some time. Another tab must not wait for its lock. */
  const onFreeze = () => {
    if (!current) return;
    runAgain = true;
    breakOff();
  };

  return {
    /** Starts watching for changes and sending them. Call once at the start of the app. */
    start(): void {
      if (stopWatching.length) return;
      control = new AbortController();
      stopWatching = [watch(db, () => readSnapshot(db), onSnapshot)];
      listen(globalThis.document, 'visibilitychange', onFront);
      listen(globalThis.document, 'freeze', onFreeze);
      listen(globalThis.window, 'online', onOnline);
      void dropStagedPhotos(db, 'old').then(() => dropOldHashes(db)).catch(() => undefined);
    },

    /** Stops everything. A request on its way is given up. For tests. */
    async stop(): Promise<void> {
      for (const stop of stopWatching.splice(0)) stop();
      clearTimeout(timer?.id);
      timer = undefined;
      control?.abort();
      breakOff();
      await running;
      control = undefined;
    },

    /** The same object until something changes, as useSyncExternalStore needs it. */
    getStatus: (): SyncStatus => status,

    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /**
     * Opens a space with the code as typed. Changes nothing on this device until `finish` of the
     * session. Throws SyncError: badCode, tooMany, unreachable, outdated, connected, unsupported.
     */
    connect: (code: string): Promise<ConnectSession> => ConnectSession.start(context(new AbortController().signal), code),

    /** Sends now, also what the server refused before. Never rejects; the status says how it went. */
    async syncNow(): Promise<void> {
      await db.outbox.where('problem').above('').modify((mark) => void delete mark.problem).catch(() => undefined);
      pausedUntil = 0;
      lastContactAt = 0;
      await run();
      // Watching the database reports what the run wrote a moment later, too late for whoever reads the status now.
      if (control) await readSnapshot(db).then(onSnapshot, () => undefined);
    },

    /**
     * Ends sync on this device. The data stays, here and in the space. Returns false if the server could
     * not be told; it then still lists this device.
     */
    async disconnect(): Promise<boolean> {
      const connection = await getConnection(db);
      if (!connection) return true;
      await forgetConnection(db);
      if (current?.token === connection.token) breakOff();
      if (connection.state === 'revoked') return true;
      return api.removeDevice(connection.token).catch((error: unknown) => isSyncError(error, 'unauthorized'));
    },

    /** The code of the space, to show it for another device. Null when sync is off. */
    getCode: async (): Promise<string | null> => (await getConnection(db))?.code ?? null,
  };

  function listen(target: EventTarget | undefined, type: string, listener: () => void): void {
    if (typeof target?.addEventListener !== 'function') return;
    target.addEventListener(type, listener);
    stopWatching.push(() => target.removeEventListener(type, listener));
  }
}

const isLive = (connection: Connection | undefined): connection is Connection => connection?.state === 'active' || connection?.state === 'activating';

function failureOf(error: unknown): Failure {
  if (isSyncError(error, 'full', 'outdated')) return error.reason as Failure;
  // behind: the other device goes on sending while this one takes over. That ends by itself.
  return isSyncError(error, 'unreachable', 'tooMany', 'behind') ? 'offline' : 'failed';
}

const toStatus = ({ connection, pending, problems }: Snapshot): Omit<SyncStatus, 'state'> => ({
  pending: connection ? pending : 0,
  lastSuccessAt: connection?.lastSuccessAt ?? null,
  problems: connection ? problems : [],
});

function readSnapshot(db: ShelfDb): Promise<Snapshot> {
  return db.transaction('r', [db.meta, db.outbox, db.categories, db.boxes, db.items], async () => {
    const connection = await getConnection(db);
    if (!connection) return { connection, revision: 0, pending: 0, problems: [] };
    const problems: SyncProblem[] = [];
    for (const { kind, uid, problem } of await db.outbox.where('problem').above('').toArray()) {
      const table = kind === 'category' ? db.categories : kind === 'box' ? db.boxes : db.items;
      const row = await db.table<{ id: number; name: string }>(table.name).where('uid').equals(uid).first();
      if (problem) problems.push({ kind, uid, id: row?.id ?? null, name: row?.name ?? '', reason: problem });
    }
    const unmarked = (await isMarkingComplete(db)) ? 0 : 1;
    return { connection, revision: await getRevision(db), pending: (await db.outbox.count()) - problems.length + unmarked, problems };
  });
}
