// Sending what is marked in the outbox.
import type { SyncContext } from './context';
import { isSyncError, SyncError } from './errors';
import { markKey, type Outcome, type Outgoing, raiseAbove, readBatch, settle } from './outbox';
import { type SentPhoto, uploadPhotos } from './photos';
import { readSpace, type SpaceContent } from './pull';

interface Round extends SyncContext {
  token: string;
  /** What stays marked in this round, because there is no room for its photo. */
  kept: Set<string>;
  /** There was no room for a photo. */
  full: boolean;
  /** What the server has. Only read when needed, see readServer. */
  server?: SpaceContent;
}

/** Sends until nothing is marked any more. Returns whether there was anything. */
export async function push(context: SyncContext, token: string): Promise<boolean> {
  const round: Round = { ...context, token, kept: new Set(), full: false };
  let sent = false;
  try {
    for (;;) {
      const batch = await readBatch(round.db, { skip: round.kept });
      if (!batch.length) break;
      sent = true;
      await sendBatch(round, batch);
    }
  } catch (error) {
    if (isSyncError(error, 'full')) await sendGoneWhenFull(round);
    throw error;
  }
  if (round.full) throw new SyncError('full');
  return sent;
}

/** A full space still takes the deletion of records it knows. */
async function sendGoneWhenFull(round: Round): Promise<void> {
  for (;;) {
    const batch = await readBatch(round.db, { whenFull: true });
    if (!batch.length) return;
    await deliver(round, batch);
  }
}

/** Uploads the photos of a batch and then sends its records. */
async function sendBatch(round: Round, batch: Outgoing[]): Promise<void> {
  const { db, api, token, shrink, signal } = round;
  const photoIds = batch.flatMap(({ photoId }) => photoId ?? []);
  const photos = photoIds.length ? await uploadPhotos(db, api, token, photoIds, shrink, round.full, signal) : new Map<number, SentPhoto>();
  const server = [...photos.values()].includes('unreadable') ? await readServer(round) : undefined;
  const ready: Outgoing[] = [];
  for (const outgoing of batch) {
    const photo = outgoing.photoId === null ? null : photos.get(outgoing.photoId);
    // The photo was replaced since the record was read. The next round reads it again.
    if (photo === 'gone') continue;
    ready.push(outgoing);
    const { data, uid } = outgoing.change;
    if (photo === 'full') {
      // Better the text without the photo than nothing. The mark stays for the next try.
      round.full = true;
      round.kept.add(markKey(outgoing.mark));
      outgoing.outcome = 'kept';
    } else if (photo === 'bad') outgoing.outcome = 'photo';
    else if (photo === 'unreadable') {
      outgoing.outcome = 'photo';
      // The photo the space has for this record may be the only good copy. It must go on naming it.
      const theirs = server?.records.get(uid)?.data;
      if (data && 'photo' in data && theirs && 'photo' in theirs) data.photo = theirs.photo;
    } else if (photo && data && 'photo' in data) data.photo = photo.hash;
  }
  await deliver(round, ready);
}

/** What the server has at this moment. The first time it reads everything, then only what is new. */
async function readServer(round: Round): Promise<SpaceContent> {
  const { records } = round.server ?? { records: new Map() };
  const next = await readSpace(round.api, round.token, round.server?.seq ?? 0, round.signal);
  for (const [uid, change] of next.records) records.set(uid, change);
  return (round.server = { ...next, records });
}

/** Sends the records in one call. If the server refuses it, halves it until the bad ones are found. */
async function deliver(round: Round, batch: Outgoing[], last = false): Promise<void> {
  if (!batch.length) return;
  const { db, api, token, signal } = round;
  let ignored: Set<string>;
  try {
    ignored = new Set(await api.send(token, batch.map(({ change }) => change), signal));
  } catch (error) {
    if (!isSyncError(error, 'invalid', 'tooLarge')) throw error;
    if (batch.length === 1) return finish(round, batch, 'refused');
    const half = Math.ceil(batch.length / 2);
    await deliver(round, batch.slice(0, half), last);
    return deliver(round, batch.slice(half), last);
  }
  await finish(round, batch.filter(({ change }) => !ignored.has(change.uid)));
  const rest = batch.filter(({ change }) => ignored.has(change.uid));
  if (!rest.length) return;
  if (last) return finish(round, rest, 'refused');
  // The server has a later time for these, from a clock that was ahead. This is the only device
  // that writes, so its state counts, unless another tab has sent a later one meanwhile. The record
  // gets a time just above the server's here too, so a later change is later on the server as well.
  const { records } = await readServer(round);
  const ours: Outgoing[] = [];
  const unknown: Outgoing[] = [];
  for (const outgoing of rest) {
    const theirs = records.get(outgoing.change.uid);
    if (!theirs) {
      unknown.push(outgoing);
      continue;
    }
    const mark = await raiseAbove(db, token, outgoing.mark, theirs.updatedAt);
    if (!mark) continue;
    if (outgoing.outcome === 'kept') round.kept.add(markKey(mark));
    ours.push({ ...outgoing, mark, change: { ...outgoing.change, updatedAt: mark.updatedAt } });
  }
  await finish(round, unknown, 'refused');
  return deliver(round, ours, true);
}

async function finish({ db, token, onSettled }: Round, batch: Outgoing[], outcome?: Outcome): Promise<void> {
  if (!batch.length) return;
  const results = batch.map((outgoing) => ({ mark: outgoing.mark, outcome: outcome ?? outgoing.outcome ?? 'sent' }));
  await settle(db, token, results);
  if (results.some((result) => result.outcome !== 'kept')) onSettled?.();
}
