// Reads that go on after a failure. WebKit can lose the connection to the database while the phone
// shows the camera or another app ("Connection to Indexed Database server lost"); a new
// connection usually works. Until then the screens keep what they show.
import { liveQuery } from 'dexie';
import type { ShelfDb } from './db';

/** The waiting time before each new try; the last one repeats. */
const DELAYS = [0, 300, 1000, 3000];
/** From this failure on the user is told. */
const TELL_AFTER = 3;
/** The user is also told when nothing happens for so long: in WebKit, opening can hang. */
const PATIENCE = 8000;

const failing = new Set<object>();
const listeners = new Set<() => void>();

/** True while some data cannot be read, although it was tried several times. */
export const isStorageFailing = (): boolean => failing.size > 0;

export function subscribeStorageFailing(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

function setFailing(source: object, value: boolean): void {
  if (failing.has(source) === value) return;
  if (value) failing.add(source);
  else failing.delete(source);
  for (const listener of listeners) listener();
}

const reopening = new WeakMap<ShelfDb, Promise<unknown>>();

/**
 * Opens the database again after an error. `used` is the connection that failed: when there is a
 * newer one already, it is kept. Never rejects; the next access fails if this did not help.
 */
export function reconnect(db: ShelfDb, used = db.backendDB()): Promise<unknown> {
  let running = reopening.get(db);
  if (!running) {
    if (db.isOpen() && db.backendDB() === used) db.close({ disableAutoOpen: false });
    running = Promise.resolve(db.open())
      .catch(() => undefined)
      .finally(() => reopening.delete(db));
    reopening.set(db, running);
  }
  return running;
}

interface Attempt {
  worked: () => void;
  failed: (error: unknown) => void;
}

/**
 * Runs `start` again, each time on a new connection, until it says that it worked, and also when it
 * fails later. `start` returns how to stop it. Returns how to stop everything.
 */
function keepTrying(db: ShelfDb, start: (attempt: Attempt) => () => void): () => void {
  const source = {};
  let failures = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stop: () => void = () => undefined;
  let patience: ReturnType<typeof setTimeout> | undefined;

  const run = () => {
    if (stopped) return;
    const used = db.backendDB();
    stop = start({
      worked: () => {
        failures = 0;
        clearTimeout(patience);
        patience = undefined;
        if (!stopped) setFailing(source, false);
      },
      failed: (error) => {
        if (stopped) return;
        stop();
        failures++;
        patience ??= setTimeout(() => setFailing(source, true), PATIENCE);
        if (failures === TELL_AFTER) console.error('Storage cannot be read', error);
        if (failures >= TELL_AFTER) setFailing(source, true);
        timer = setTimeout(() => void reconnect(db, used).then(run), DELAYS[Math.min(failures, DELAYS.length) - 1]);
      },
    });
  };
  patience = setTimeout(() => setFailing(source, true), PATIENCE);
  run();
  return () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(patience);
    stop();
    setFailing(source, false);
  };
}

/** Runs `read` now and whenever its data changes. */
export function watch<T>(db: ShelfDb, read: () => Promise<T>, next: (value: T) => void): () => void {
  return keepTrying(db, ({ worked, failed }) => {
    // Errors are passed on as values, since liveQuery keeps some of them to itself (DatabaseClosedError).
    const subscription = liveQuery(async () => {
      try {
        return { value: await read() };
      } catch (error) {
        return { error };
      }
    }).subscribe((result) => {
      if ('error' in result) return failed(result.error);
      worked();
      next(result.value);
    });
    return () => subscription.unsubscribe();
  });
}

/** Runs `read` once. */
export function readOnce<T>(db: ShelfDb, read: () => Promise<T>, next: (value: T) => void): () => void {
  return keepTrying(db, ({ worked, failed }) => {
    let closed = false;
    read().then(
      (value) => {
        if (closed) return;
        worked();
        next(value);
      },
      (error: unknown) => closed || failed(error),
    );
    return () => void (closed = true);
  });
}

/** Opens the database at the start, so a failure shows on every page, also one that reads nothing. */
export function openAtStart(db: ShelfDb): () => void {
  return readOnce(db, async () => void (await db.open()), () => undefined);
}
