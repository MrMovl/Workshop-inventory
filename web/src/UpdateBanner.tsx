import { useI18n } from './i18n';
import { useAppUpdate } from './platform/useAppUpdate';

/**
 * Shows "new version available" when a new service worker waits, and "works offline" once.
 * Forms pass `hidden`: updating reloads the page, which would lose unsaved input.
 */
export function UpdateBanner({ hidden = false }: { hidden?: boolean }) {
  const { t } = useI18n();
  const { updateReady, offlineReady, applyUpdate, dismiss } = useAppUpdate();
  if (hidden || (!updateReady && !offlineReady)) return null;
  return (
    <div className="banner" role={updateReady ? 'alert' : 'status'}>
      <span>{t(updateReady ? 'update.available' : 'offline.ready')}</span>
      <div className="button-row">
        {updateReady && (
          <button type="button" className="btn btn-primary" onClick={applyUpdate}>
            {t('update.reload')}
          </button>
        )}
        <button type="button" className="btn" onClick={dismiss}>
          {t(updateReady ? 'common.later' : 'common.ok')}
        </button>
      </div>
    </div>
  );
}
