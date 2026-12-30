import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { usePhotoUrl } from '../platform/photoUrl';
import { db } from '../storage';

/** A small photo in a list. Loaded only near the visible part, so long lists stay light. */
export function Thumb({ photoId }: { photoId: number | null }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (photoId === null || !ref.current) return;
    const observer = new IntersectionObserver(([entry]) => setNear(entry?.isIntersecting ?? false), { rootMargin: '300px' });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [photoId]);
  const url = usePhotoUrl(db, near ? photoId : null);
  if (photoId === null) return null;
  return (
    <span ref={ref} className="thumb">
      {url && <img src={url} alt="" decoding="async" />}
    </span>
  );
}

/** The photo at the top of a detail page. */
export function LargePhoto({ photoId, name }: { photoId: number | null; name: string }) {
  const { t } = useI18n();
  const url = usePhotoUrl(db, photoId);
  if (photoId === null) return null;
  return <div className="photo">{url && <img src={url} alt={t('photo.of', { name })} />}</div>;
}
