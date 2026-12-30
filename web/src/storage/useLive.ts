import { type DependencyList, useEffect, useState } from 'react';
import { db } from './db';
import { readOnce, watch } from './recover';

/**
 * Runs a read from storage and runs it again whenever its data changes. Undefined until the
 * first result; after `deps` change the old result stays until the new one is there.
 * For a single row use `getBox(db, id).then((box) => box ?? null)`: null is then "does not exist".
 * A failed read is tried again and the old result stays. StorageNotice tells when that does not help.
 */
export function useLive<T>(read: () => Promise<T>, deps: DependencyList): T | undefined {
  const [state, setState] = useState<{ value?: T }>({});
  // `read` is a new function on every render; `deps` says when it really differs.
  useEffect(() => watch(db, read, (value) => setState({ value })), deps);
  return state.value;
}

/** Reads once, for the starting values of a form. Null stands for "does not exist". Undefined while loading. */
export function useOnce<T>(read: () => Promise<T | undefined>): T | null | undefined {
  const [state, setState] = useState<{ value?: T | null }>({});
  useEffect(() => readOnce(db, read, (value) => setState({ value: value ?? null })), []);
  return state.value;
}
