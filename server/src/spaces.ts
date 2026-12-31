import { ApiError } from './errors.ts';
import { restoreRecords } from './records.ts';
import { hashCode, newCode, newToken, sameHash, sha256 } from './secrets.ts';
import { KEEP, type Store } from './store.ts';

/** With more devices than this in a space, the inactive ones not seen for longest go. */
const MAX_DEVICES = 20;
const HOUR = 60 * 60 * 1000;

export interface Device {
  id: number;
  spaceId: number;
  active: boolean;
}

/** Returns the code, which is not kept anywhere. */
export function createSpace(store: Store, name: string): { id: number; code: string } {
  const code = newCode();
  const { id } = store.get<{ id: number }>(
    'INSERT INTO spaces (name, code_hash, created_at) VALUES (?, ?, ?) RETURNING id',
    name,
    hashCode(code)!,
    store.now(),
  )!;
  return { id, code };
}

/** The old code stops working. Connected devices stay. Undefined if there is no such space. */
export function changeCode(store: Store, spaceId: number): string | undefined {
  const code = newCode();
  return store.run('UPDATE spaces SET code_hash = ? WHERE id = ?', hashCode(code)!, spaceId) ? code : undefined;
}

/** Adds a device that may read. It writes only after `activate`. */
export function connect(store: Store, code: string): { token: string; spaceId: number } {
  const hash = hashCode(code);
  if (!hash) throw new ApiError('badCode');
  return store.transaction(() => {
    const space = store.get<{ id: number; code_hash: string }>(
      'SELECT id, code_hash FROM spaces WHERE code_hash = ?',
      hash,
    );
    if (!space || !sameHash(space.code_hash, hash)) throw new ApiError('badCode');
    const token = newToken();
    const now = store.now();
    store.run(
      `DELETE FROM devices WHERE id IN (
         SELECT id FROM devices WHERE space_id = ? AND active = 0
         ORDER BY last_seen_at DESC, id DESC LIMIT -1 OFFSET ?)`,
      space.id,
      MAX_DEVICES - 1,
    );
    store.run(
      'INSERT INTO devices (space_id, token_hash, created_at, last_seen_at) VALUES (?, ?, ?, ?)',
      space.id,
      sha256(token),
      now,
      now,
    );
    return { token, spaceId: space.id };
  });
}

export function findDevice(store: Store, tokenHash: string): Device | undefined {
  const row = store.get<{ id: number; space_id: number; token_hash: string; active: number; last_seen_at: number }>(
    'SELECT id, space_id, token_hash, active, last_seen_at FROM devices WHERE token_hash = ?',
    tokenHash,
  );
  if (!row || !sameHash(row.token_hash, tokenHash)) return undefined;
  const now = store.now();
  if (now - row.last_seen_at > HOUR) store.run('UPDATE devices SET last_seen_at = ? WHERE id = ?', now, row.id);
  return { id: row.id, spaceId: row.space_id, active: row.active === 1 };
}

/** Checks again inside a transaction: while a body arrived, the device may have been replaced or revoked. */
export function requireActive(store: Store, device: Device): void {
  const row = store.get<{ active: number }>('SELECT active FROM devices WHERE id = ?', device.id);
  if (!row) throw new ApiError('unauthorized');
  if (row.active !== 1) throw new ApiError('inactive');
}

/** Makes this the only device that may write, if it has read everything up to now. */
export function activate(store: Store, device: Device, seq: number): void {
  store.transaction(() => {
    const row = store.get<{ seq: number }>(
      'SELECT s.seq FROM devices d JOIN spaces s ON s.id = d.space_id WHERE d.id = ?',
      device.id,
    );
    if (!row) throw new ApiError('unauthorized');
    if (row.seq > seq) throw new ApiError('behind');
    if (row.seq < seq) throw new ApiError('invalid');
    store.run('UPDATE devices SET active = (id = ?) WHERE space_id = ?', device.id, device.spaceId);
  });
}

export function removeDevice(store: Store, deviceId: number): boolean {
  return store.run('DELETE FROM devices WHERE id = ?', deviceId) > 0;
}

/** Its photo files go with the next sweep. */
export function deleteSpace(store: Store, spaceId: number): boolean {
  return store.run('DELETE FROM spaces WHERE id = ?', spaceId) > 0;
}

/** Puts a space back to an earlier time, as new changes. Every device has to connect again. */
export function restoreSpace(store: Store, spaceId: number, time: number): number {
  return store.transaction(() => {
    const space = store.get<{ created_at: number }>('SELECT created_at FROM spaces WHERE id = ?', spaceId);
    if (!space) throw new Error('No such space');
    const now = store.now();
    if (time > now) throw new Error('The time is in the future');
    if (time < now - KEEP) throw new Error('The history goes back 30 days only');
    if (time < space.created_at) throw new Error('The space did not exist yet at that time');
    const count = restoreRecords(store, spaceId, time);
    store.run('UPDATE devices SET active = 0 WHERE space_id = ?', spaceId);
    return count;
  });
}
