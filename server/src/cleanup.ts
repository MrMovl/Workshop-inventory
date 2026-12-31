import { sweepFiles } from './photos.ts';
import { KEEP, type Store } from './store.ts';

const BATCH = 1000;

/** Removes versions and photos whose 30 days are over. In small steps, so that requests get their turn. */
export async function cleanUp(store: Store, signal?: AbortSignal): Promise<void> {
  const before = store.now() - KEEP;
  markUsedPhotos(store);

  let count: number;
  do {
    count = store.run(
      'DELETE FROM history WHERE id IN (SELECT id FROM history WHERE replaced_at < ? LIMIT ?)',
      before,
      BATCH,
    );
    await new Promise((resolve) => setImmediate(resolve));
    if (signal?.aborted) return;
  } while (count === BATCH);

  // The 30 days of a photo begin when the last version that names it is gone.
  store.transaction(() => {
    markUsedPhotos(store);
    store.run('DELETE FROM photos WHERE unused_since < ?', before);
    store.run(
      `UPDATE spaces SET
         data_bytes = (SELECT coalesce(sum(size), 0) FROM records WHERE space_id = spaces.id)
                    + (SELECT coalesce(sum(size), 0) FROM history WHERE space_id = spaces.id),
         photo_bytes = (SELECT coalesce(sum(size), 0) FROM photos WHERE space_id = spaces.id)`,
    );
  });
  await sweepFiles(store, signal);
}

/** Brings `unused_since` up to date: empty while a record or an old version names the photo. */
function markUsedPhotos(store: Store): void {
  store.run(
    `UPDATE photos SET unused_since = CASE WHEN unused_since IS NULL THEN ? END
     WHERE (unused_since IS NOT NULL) = (
       EXISTS (SELECT 1 FROM records r WHERE r.space_id = photos.space_id AND r.photo = photos.hash)
       OR EXISTS (SELECT 1 FROM history h WHERE h.space_id = photos.space_id AND h.photo = photos.hash))`,
    store.now(),
  );
}
