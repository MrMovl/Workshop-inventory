import { useEffect, useState } from 'react';
import type { ShelfDb } from '../storage/db';
import { getPhoto } from '../storage/photos';
import { reconnect } from '../storage/recover';

/**
 * Makes an object URL for the blob once it is loaded and hands it to `show`. The returned
 * function revokes it, and stops a load that is still running from making one.
 */
export function openPhotoUrl(load: () => Promise<Blob | undefined>, show: (url: string | undefined) => void): () => void {
  let closed = false;
  let url: string | undefined;
  load().then(
    (blob) => {
      if (closed || !blob) return;
      url = URL.createObjectURL(blob);
      show(url);
    },
    () => undefined, // An unreadable photo shows as no photo.
  );
  return () => {
    closed = true;
    if (url !== undefined) URL.revokeObjectURL(url);
    show(undefined);
  };
}

/** The URL of a stored photo for `<img src>`. Undefined while loading and when there is none. */
export function usePhotoUrl(db: ShelfDb, photoId: number | null | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (photoId == null) return;
    const load = () => getPhoto(db, photoId);
    return openPhotoUrl(() => load().catch(() => reconnect(db).then(load)), setUrl);
  }, [db, photoId]);
  return url;
}

/** The URL of a photo that is not saved yet, for the preview in a form. */
export function useBlobUrl(blob: Blob | null | undefined): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => (blob ? openPhotoUrl(() => Promise.resolve(blob), setUrl) : undefined), [blob]);
  return url;
}
