import { liveQuery } from 'dexie';
import { type DependencyList, useEffect, useState } from 'react';

/**
 * Runs a read from storage and runs it again whenever its data changes. Undefined until the
 * first result; after `deps` change the old result stays until the new one is there.
 * For a single row use `getBox(db, id).then((box) => box ?? null)`: null is then "does not exist".
 * Errors reach the nearest error boundary.
 */
export function useLive<T>(read: () => Promise<T>, deps: DependencyList): T | undefined {
  const [state, setState] = useState<{ value?: T; error?: unknown }>({});
  useEffect(() => {
    const subscription = liveQuery(read).subscribe({
      next: (value) => setState({ value }),
      error: (error: unknown) => setState({ error }),
    });
    return () => subscription.unsubscribe();
    // `read` is a new function on every render; `deps` says when it really differs.
  }, deps);
  if (state.error !== undefined) throw state.error;
  return state.value;
}
