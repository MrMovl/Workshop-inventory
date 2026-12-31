import { useI18n } from '../i18n';
import type { BackupStatus } from './useBackupExport';
import { ErrorText } from '../ui/Field';

/** How making, saving or restoring a backup goes. */
export function BackupMessage({ status: { busy, info, error, missingPhotos = 0 } }: { status: BackupStatus }) {
  const { t, count } = useI18n();
  const text = busy ?? info;
  return (
    <>
      <div className="dialog-text" role="status">
        {text && <p>{t(text)}</p>}
        {missingPhotos > 0 && (
          <p>
            <strong>{t('backup.missingPhotos', { photos: count('count.photos', missingPhotos) })}</strong>
          </p>
        )}
      </div>
      <ErrorText>{error && t(error)}</ErrorText>
    </>
  );
}
