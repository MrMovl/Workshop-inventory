import { useEffect, useState } from 'react';
import { useI18n } from '../i18n';
import { Link, paths } from '../router';
import { db } from '../storage';
import { getPendingSince, useSyncStatus } from '../sync';
import { noticeKey } from './syncText';

/** On the home page: only when automatic backup needs the user. */
export function SyncNotice() {
  const { t } = useI18n();
  const status = useSyncStatus();
  const { state, pending } = status;
  const [since, setSince] = useState<number | null>(null);
  const mayBeStuck = pending > 0 && (state === 'offline' || state === 'failed');
  useEffect(() => {
    if (!mayBeStuck) return;
    let closed = false;
    getPendingSince(db).then(
      (value) => closed || setSince(value),
      () => undefined,
    );
    return () => void (closed = true);
  }, [mayBeStuck, pending]);
  const key = noticeKey(status, mayBeStuck ? since : null);
  if (!key) return null;
  return (
    <div className="notice notice-row">
      <span>{t(key)}</span>
      <Link to={paths.settings} className="btn">
        {t('sync.notice.action')}
      </Link>
    </div>
  );
}
