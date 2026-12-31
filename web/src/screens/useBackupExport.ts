import { useState } from 'react';
import { BackupError, type CreatedBackup, createBackup, recordBackupSaved } from '../backup';
import type { MessageKey } from '../i18n';
import { saveJsonFile } from '../platform/files';
import { db, reconnect } from '../storage';

export type BackupStatus = {
  busy?: MessageKey;
  info?: MessageKey;
  error?: MessageKey;
  /** How many photos are not in the saved file, because this device can't read them any more. */
  missingPhotos?: number;
  /** Where the problem in a file is, for bug reports. */
  detail?: string;
};

/** Making and saving a backup file. */
export function useBackupExport() {
  const [status, setStatus] = useState<BackupStatus>({});
  /** Made, but the browser wants another tap before it shares. */
  const [ready, setReady] = useState<CreatedBackup | null>(null);

  const save = async (backup: CreatedBackup, again: boolean) => {
    const result = await saveJsonFile(backup.filename, backup.blob, again);
    if (result === 'blocked') {
      setReady(backup);
      return setStatus({ info: 'backup.ready' });
    }
    setReady(null);
    const { missingPhotos } = backup;
    if (result === 'cancelled') return setStatus({ info: 'backup.cancelled' });
    try {
      await recordBackupSaved(db, backup);
      setStatus({ info: 'backup.saved', missingPhotos });
    } catch {
      // The file is safe, only its date is not stored.
      setStatus({ info: 'backup.savedNoDate', missingPhotos });
    }
  };

  const exportNow = async () => {
    // Sharing must start right in the tap, so the finished backup is used without any waiting.
    const made = ready;
    setStatus({ busy: 'backup.exporting' });
    try {
      await save(made ?? (await createBackup(db)), made !== null);
    } catch (e) {
      void reconnect(db);
      setReady(null);
      setStatus({ error: e instanceof BackupError && e.reason === 'tooLarge' ? 'backup.error.tooLarge' : 'backup.exportFailed' });
    }
  };

  return { status, setStatus, isReady: ready !== null, forget: () => setReady(null), exportNow };
}
