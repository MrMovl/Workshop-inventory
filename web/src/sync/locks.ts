export type Locks = Pick<LockManager, 'request'> | null | undefined;

/**
 * Runs `action` while no other tab holds the lock, or at once in a browser without Web Locks. Returns
 * false, without running it, if the lock did not get free within `patience` ms or `signal` was aborted.
 */
export async function withLock(locks: Locks, name: string, patience: number, signal: AbortSignal, action: () => Promise<void>): Promise<boolean> {
  if (!locks) return action().then(() => true);
  const waiting = new AbortController();
  const giveUp = () => waiting.abort();
  if (signal.aborted) giveUp();
  signal.addEventListener('abort', giveUp);
  const timer = setTimeout(giveUp, patience);
  let entered = false;
  try {
    await locks.request(name, { signal: waiting.signal }, () => {
      entered = true;
      clearTimeout(timer);
      return action();
    });
    return true;
  } catch (error) {
    if (entered || !waiting.signal.aborted) throw error;
    return false;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', giveUp);
  }
}
