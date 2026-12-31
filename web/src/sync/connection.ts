import { CONNECTION } from '../storage/changes';
import type { ShelfDb } from '../storage/db';
import { SyncError } from './errors';

/** Kept in the meta table. Never put it, or a part of it, into a log, an error or a backup file. */
export interface Connection {
  code: string;
  token: string;
  /**
   * activating: the space's data is on this device, but the server has not confirmed yet that this
   * device may write. inactive: another device took over. revoked: disconnected by the operator.
   */
  state: 'activating' | 'active' | 'inactive' | 'revoked';
  /** Up to where the space was read. */
  seq: number;
  /** When everything was last known to be on the server, ms since 1970. */
  lastSuccessAt: number | null;
}

export async function getConnection(db: ShelfDb): Promise<Connection | undefined> {
  return (await db.meta.get(CONNECTION))?.value as Connection | undefined;
}

export async function putConnection(db: ShelfDb, connection: Connection): Promise<void> {
  await db.meta.put({ key: CONNECTION, value: connection });
}

/**
 * For use inside a transaction that writes what an answer of the server means. Meanwhile another
 * tab can have disconnected, or connected anew: then the answer means nothing any more.
 */
export async function requireCurrent(db: ShelfDb, token: string): Promise<Connection> {
  const connection = await getConnection(db);
  if (connection?.token !== token) throw new SyncError('cancelled');
  return connection;
}

export function updateConnection(db: ShelfDb, token: string, patch: Partial<Connection>): Promise<void> {
  return db.transaction('rw', db.meta, async () => putConnection(db, { ...(await requireCurrent(db, token)), ...patch }));
}

/** Forgets the connection and what was to be sent. The data stays, and so do the hashes of its photos. */
export async function forgetConnection(db: ShelfDb): Promise<void> {
  await db.transaction('rw', [db.meta, db.outbox, db.synced], async () => {
    await db.meta.delete(CONNECTION);
    await Promise.all([db.outbox.clear(), db.synced.clear()]);
  });
}
