import { useEffect, useSyncExternalStore } from 'react';

let current: { text: string } | null = null;
const listeners = new Set<() => void>();

function show(next: typeof current) {
  current = next;
  for (const listener of listeners) listener();
}

/** Shows a short message that also stays while the page changes. */
export const showToast = (text: string) => show({ text });

/** Place once in the app. */
export function Toast() {
  const toast = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => current,
  );
  useEffect(() => {
    if (!toast) return;
    const timer = setTimeout(() => show(null), 4000);
    return () => clearTimeout(timer);
  }, [toast]);
  return (
    <div className="toast-area" role="status">
      {toast && <div className="toast">{toast.text}</div>}
    </div>
  );
}
