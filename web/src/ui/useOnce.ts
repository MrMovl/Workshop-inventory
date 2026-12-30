import { useEffect, useState } from 'react';

/** Reads once, for the starting values of a form. Null stands for "does not exist". Undefined while loading. */
export function useOnce<T>(read: () => Promise<T | undefined>): T | null | undefined {
  const [state, setState] = useState<{ value?: T | null; error?: unknown }>({});
  useEffect(() => {
    let closed = false;
    read().then(
      (value) => closed || setState({ value: value ?? null }),
      (error: unknown) => closed || setState({ error }),
    );
    return () => void (closed = true);
  }, []);
  if (state.error !== undefined) throw state.error;
  return state.value;
}
