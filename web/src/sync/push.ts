// Sending what is marked in the outbox.
import type { SyncContext } from './context';
import { isSyncError, SyncError } from './errors';
import { isUnchanged, markKey, type Outcome, type Outgoing, readBatch, settle } from './outbox';
import { type SentPhoto, uploadPhotos } from './photos';

/** Later than any clock. The server lowers it to its own time, but not below what it has. */
const LATEST = 10 * 365 * 24 * 60 * 60 * 1000;

/** Sends until nothing is marked any more. Returns whether there was anything. */
export async function push(context: SyncContext, token: string): Promise<boolean> {
  const { db } = context;
  // What stays marked in this round, because there is no room for its photo.
  const kept = new Set<string>();
  let sent = false;
  let full = false;
  const sendAll = async (gone: boolean) => {
    for (;;) {
      const batch = await readBatch(db, { gone, skip: kept });
      if (!batch.length) return;
      sent = true;
      full = (await sendBatch(context, token, batch, full, kept)) || full;
    }
  };
  try {
    await sendAll(false);
    await sendAll(true);
  } catch (error) {
    if (isSyncError(error, 'full')) await sendGoneWhenFull(context, token);
    throw error;
  }
  if (full) throw new SyncError('full');
  return sent;
}

/** A full space still takes the deletion of records it knows. */
async function sendGoneWhenFull(context: SyncContext, token: string): Promise<void> {
  const { db } = context;
  const marks = await db.outbox.toArray();
  const known = new Set(await db.synced.toCollection().primaryKeys());
  // An item moved out of a deleted box may still be waiting. Without its old box the space would lose it.
  const keepBoxes = marks.some((mark) => !mark.gone && mark.kind === 'item' && known.has(mark.uid));
  const skip = new Set(marks.filter((mark) => mark.gone && (!known.has(mark.uid) || (keepBoxes && mark.kind === 'box'))).map(markKey));
  for (;;) {
    const batch = await readBatch(db, { gone: true, skip });
    if (!batch.length) return;
    await deliver(context, token, batch);
  }
}

/** Uploads the photos of a batch and then sends its records. Returns whether there was no room for a photo. */
async function sendBatch({ db, api, shrink, signal }: SyncContext, token: string, batch: Outgoing[], isFull: boolean, kept: Set<string>): Promise<boolean> {
  const photoIds = batch.flatMap(({ photoId }) => photoId ?? []);
  const photos = photoIds.length ? await uploadPhotos(db, api, token, photoIds, shrink, isFull, signal) : new Map<number, SentPhoto>();
  const ready: Outgoing[] = [];
  let full = false;
  for (const outgoing of batch) {
    const photo = outgoing.photoId === null ? null : photos.get(outgoing.photoId);
    // The photo was replaced since the record was read. The next round reads it again.
    if (photo === 'gone') continue;
    ready.push(outgoing);
    if (photo === 'full') {
      // Better the text without the photo than nothing. The mark stays for the next try.
      full = true;
      kept.add(markKey(outgoing.mark));
      outgoing.outcome = 'kept';
    } else if (photo === 'bad') outgoing.outcome = 'photo';
    else if (photo && outgoing.change.data && 'photo' in outgoing.change.data) outgoing.change.data.photo = photo.hash;
  }
  await deliver({ db, api, shrink, signal }, token, ready);
  return full;
}

/** Sends the records in one call. If the server refuses it, halves it until the bad ones are found. */
async function deliver(context: SyncContext, token: string, batch: Outgoing[], last = false): Promise<void> {
  if (!batch.length) return;
  const { db, api, signal } = context;
  let ignored: Set<string>;
  try {
    ignored = new Set(await api.send(token, batch.map(({ change }) => change), signal));
  } catch (error) {
    if (!isSyncError(error, 'invalid', 'tooLarge')) throw error;
    if (batch.length === 1) return finish(context, token, batch, 'refused');
    const half = Math.ceil(batch.length / 2);
    await deliver(context, token, batch.slice(0, half), last);
    return deliver(context, token, batch.slice(half), last);
  }
  await finish(context, token, batch.filter(({ change }) => !ignored.has(change.uid)));
  const rest = batch.filter(({ change }) => ignored.has(change.uid));
  if (!rest.length) return;
  if (last) return finish(context, token, rest, 'refused');
  // The server has a later time for these, from a clock that was ahead. This is the only device
  // that writes, so its state counts, unless another tab has sent a later one meanwhile.
  const ours: Outgoing[] = [];
  for (const outgoing of rest) {
    if (await isUnchanged(db, outgoing.mark)) ours.push({ ...outgoing, change: { ...outgoing.change, updatedAt: Date.now() + LATEST } });
  }
  return deliver(context, token, ours, true);
}

const finish = ({ db }: SyncContext, token: string, batch: Outgoing[], outcome?: Outcome) =>
  settle(db, token, batch.map((outgoing) => ({ mark: outgoing.mark, outcome: outcome ?? outgoing.outcome ?? 'sent' })));
