import { useEffect } from 'react';
import { useI18n } from './i18n';
import { useAppUpdate } from './platform/useAppUpdate';
import { showToast } from './ui/toast';

/**
 * Shows "new version available" when a new service worker waits, and says once that the app works
 * offline. Forms pass `hidden`: updating reloads the page, which would lose unsaved input.
 */
export function UpdateBanner({ hidden = false }: { hidden?: boolean }) {
  const { t } = useI18n();
  const { updateReady, offlineReady, applyUpdate, dismiss } = useAppUpdate();
  useEffect(() => {
    if (!offlineReady) return;
    showToast(t('offline.ready'));
    dismiss();
  }, [offlineReady]);
  if (hidden || !updateReady) return null;
  return (
    <div className="banner" role="alert">
      <span>{t('update.available')}</span>
      <div className="button-row">
        <button type="button" className="btn btn-primary" onClick={applyUpdate}>
          {t('update.reload')}
        </button>
        <button type="button" className="btn" onClick={dismiss}>
          {t('common.later')}
        </button>
      </div>
    </div>
  );
}
