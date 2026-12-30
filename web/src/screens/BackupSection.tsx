import { type ChangeEvent, useRef, useState } from 'react';
import { BackupError, type CreatedBackup, createBackup, lastBackupAt, type ParsedBackup, readBackupFile, recordBackupSaved, replaceAll } from '../backup';
import { errorKey } from '../forms';
import { type MessageKey, useI18n } from '../i18n';
import { saveJsonFile } from '../platform/files';
import { countBoxes, countItems, db, reconnect, useLive } from '../storage';
import { ConfirmDialog } from '../ui/Dialog';
import { ErrorText } from '../ui/Field';

type Status = {
  busy?: MessageKey;
  info?: MessageKey;
  error?: MessageKey;
  /** Where the problem in a file is, for bug reports. */
  detail?: string;
};

export function BackupSection() {
  const { t, count, dateTime } = useI18n();
  const last = useLive(async () => (await lastBackupAt(db)) ?? null, []);
  const [status, setStatus] = useState<Status>({});
  /** Made, but the browser wants another tap before it shares. */
  const [ready, setReady] = useState<CreatedBackup | null>(null);
  const [picked, setPicked] = useState<ParsedBackup | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const busy = status.busy !== undefined;

  const save = async (backup: CreatedBackup, again: boolean) => {
    const result = await saveJsonFile(backup.filename, backup.blob, again);
    if (result === 'blocked') {
      setReady(backup);
      return setStatus({ info: 'backup.ready' });
    }
    setReady(null);
    if (result === 'cancelled') return setStatus({ info: 'backup.cancelled' });
    try {
      await recordBackupSaved(db, backup);
      setStatus({ info: 'backup.saved' });
    } catch {
      // The file is safe, only its date is not stored.
      setStatus({ info: 'backup.savedNoDate' });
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

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setReady(null);
    setStatus({ busy: 'backup.importing' });
    try {
      setPicked(await readBackupFile(file));
      setStatus({});
    } catch (e) {
      setStatus(e instanceof BackupError ? { error: `backup.error.${e.reason}`, detail: e.detail } : { error: 'backup.importFailed' });
    }
  };

  const restore = async (backup: ParsedBackup) => {
    if (busy) return;
    setStatus({ busy: 'backup.restoring' });
    try {
      await replaceAll(db, backup);
      setStatus({ info: 'backup.imported' });
    } catch (e) {
      void reconnect(db);
      setStatus({ error: errorKey(e) === 'common.storageFull' ? 'backup.importFull' : 'backup.importFailed' });
    }
    setPicked(null);
  };

  return (
    <section className="card">
      <h2>{t('backup.title')}</h2>
      <p>{t('backup.why')}</p>
      <p>
        <strong>{last === undefined ? ' ' : last ? t('backup.last', { date: dateTime(last) }) : t('backup.never')}</strong>
      </p>
      <p role="status">{(status.busy ?? status.info) && t(status.busy ?? status.info ?? 'app.loading')}</p>
      <ErrorText>{status.error && t(status.error)}</ErrorText>
      {status.detail && <p className="hint">{t('backup.errorDetail', { detail: status.detail })}</p>}
      <div className="stack">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void exportNow()}>
          {t(ready ? 'backup.share' : 'backup.export')}
        </button>
        <button type="button" className="btn" disabled={busy} onClick={() => input.current?.click()}>
          {t('backup.import')}
        </button>
      </div>
      <input ref={input} type="file" hidden onChange={(event) => void pick(event)} />
      {picked && (
        <ConfirmDialog
          title={t('backup.confirmTitle')}
          confirm={t(busy ? 'backup.restoring' : 'backup.confirm')}
          busy={busy}
          onConfirm={() => void restore(picked)}
          onCancel={() => setPicked(null)}
        >
          <p>
            {t('backup.summary', {
              date: dateTime(new Date(picked.summary.exportedAt)),
              boxes: count('count.boxes', picked.summary.boxes),
              items: count('count.items', picked.summary.items),
              photos: count('count.photos', picked.summary.photos),
            })}
          </p>
          {picked.summary.skippedItems > 0 && <p>{t('backup.skipped', { count: picked.summary.skippedItems })}</p>}
          <ReplaceWarning />
        </ConfirmDialog>
      )}
    </section>
  );
}

/** Says what the restored backup replaces, unless the app is still empty. */
function ReplaceWarning() {
  const { t, count } = useI18n();
  const now = useLive(async () => ({ boxes: await countBoxes(db), items: await countItems(db) }), []);
  if (!now || now.boxes === 0) return null;
  return (
    <p>
      <strong>{t('backup.confirmReplace', { boxes: count('count.boxes', now.boxes), items: count('count.items', now.items) })}</strong>
    </p>
  );
}
