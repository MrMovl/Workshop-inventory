import { type ChangeEvent, useEffect, useRef, useState } from 'react';
import { errorKey } from '../forms';
import { type MessageKey, useI18n } from '../i18n';
import { preparePhoto } from '../platform/image';
import { useBlobUrl, usePhotoUrl } from '../platform/photoUrl';
import { db } from '../storage';
import { ErrorText } from './Field';
import { Icon } from './Icon';

/** Undefined: unchanged. Null: removed. As the storage functions take it. */
export type PhotoChange = Blob | null | undefined;

// Chrome on newer Android versions offers only the gallery for images. An extra unknown type
// brings back the chooser with the camera. iOS asks anyway.
export const ACCEPT_PHOTO = /Android/i.test(navigator.userAgent) ? 'image/*,android/allow-camera' : 'image/*';

interface Props {
  storedId: number | null;
  value: PhotoChange;
  onChange: (value: PhotoChange) => void;
  /** True while a photo is being prepared; the form must wait with saving. */
  busy: boolean;
  onBusy: (busy: boolean) => void;
}

export function PhotoField({ storedId, value, onChange, busy, onBusy }: Props) {
  const { t } = useI18n();
  const input = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  const [error, setError] = useState<MessageKey | null>(null);
  const newUrl = useBlobUrl(value);
  const storedUrl = usePhotoUrl(db, value === undefined ? storedId : null);
  const url = newUrl ?? storedUrl;
  const hasPhoto = value === undefined ? storedId !== null : value !== null;

  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);

  const pick = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    // Lets the same file be picked again.
    event.target.value = '';
    if (!file) return;
    setError(null);
    onBusy(true);
    try {
      const photo = await preparePhoto(file);
      if (mounted.current) onChange(photo);
    } catch (e) {
      if (mounted.current) setError(errorKey(e));
    }
    if (mounted.current) onBusy(false);
  };

  return (
    <div className="field" role="group" aria-label={t('photo.label')}>
      <span className="field-label" aria-hidden="true">{t('photo.label')}</span>
      {hasPhoto && <div className="photo photo-preview">{url && <img src={url} alt={t('photo.label')} />}</div>}
      <div className="button-row">
        <button type="button" className="btn" disabled={busy} onClick={() => input.current?.click()}>
          <Icon name="camera" />
          {t(busy ? 'photo.preparing' : hasPhoto ? 'photo.change' : 'photo.add')}
        </button>
        {hasPhoto && !busy && (
          <button type="button" className="btn btn-quiet" onClick={() => onChange(storedId === null ? undefined : null)}>
            {t('photo.remove')}
          </button>
        )}
      </div>
      <span className="sr-only" role="status">{busy && t('photo.preparing')}</span>
      <ErrorText>{error && t(error)}</ErrorText>
      <input ref={input} type="file" accept={ACCEPT_PHOTO} hidden onChange={(event) => void pick(event)} />
    </div>
  );
}
