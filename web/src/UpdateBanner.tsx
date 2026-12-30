import { useI18n } from './i18n';
import { useAppUpdate } from './platform/useAppUpdate';

/** Shows "new version available" when a new service worker waits, and "works offline" once. */
export function UpdateBanner() {
  const { t } = useI18n();
  const { updateReady, offlineReady, applyUpdate, dismiss } = useAppUpdate();
  if (!updateReady && !offlineReady) return null;
  return (
    <div className="banner" role={updateReady ? 'alert' : 'status'}>
      <span>{t(updateReady ? 'update.available' : 'offline.ready')}</span>
      <div className="banner-actions">
        {updateReady && (
          <button type="button" className="btn btn-primary" onClick={applyUpdate}>
            {t('update.reload')}
          </button>
        )}
        <button type="button" className="btn" onClick={dismiss}>
          {t(updateReady ? 'update.later' : 'common.ok')}
        </button>
      </div>
    </div>
  );
}
