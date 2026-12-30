import { useRef, useState } from 'react';
import { errorKey } from '../forms';
import type { MessageKey } from '../i18n';
import { db, reconnect } from '../storage';

/**
 * Runs one saving action at a time, so a double tap does nothing twice, and keeps the message of
 * its error. An action that leaves the screen returns 'left' and stays locked until it is gone.
 */
export function useAction() {
  const running = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);

  const run = async (action: () => Promise<'left' | void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    let left = false;
    try {
      left = (await action()) === 'left';
    } catch (e) {
      const key = errorKey(e);
      setError(key);
      // Perhaps the connection was lost. Not tried again here: the change could be stored twice.
      if (key === 'common.saveFailed') void reconnect(db);
    }
    if (left) return;
    running.current = false;
    setBusy(false);
  };

  return { busy, error, setError, run };
}
