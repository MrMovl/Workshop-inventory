import { useSyncExternalStore } from 'react';
import { useI18n } from './i18n';
import { ReloadButton } from './ReloadButton';
import { isStorageFailing, subscribeStorageFailing } from './storage';

/** Says that the data cannot be read right now. The page stays, since a form can hold typed text. */
export function StorageNotice() {
  const { t } = useI18n();
  if (!useSyncExternalStore(subscribeStorageFailing, isStorageFailing)) return null;
  return (
    <div className="banner" role="alert">
      <span>{t('storage.unreadable')}</span>
      <div className="button-row">
        <ReloadButton />
      </div>
    </div>
  );
}
