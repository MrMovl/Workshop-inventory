import type { ShelfDb } from '../storage/db';

const PERSIST_KEY = 'storagePersisted';

export type PersistResult = boolean | 'unsupported';

/**
 * Asks the browser to keep our data even under storage pressure (important on iOS, which
 * evicts site data). Asks once on first start and remembers the answer in the meta table.
 */
export async function ensurePersistentStorage(db: ShelfDb): Promise<PersistResult> {
  const known = await db.meta.get(PERSIST_KEY);
  if (known?.value === true) return true;
  const storage = typeof navigator === 'undefined' ? undefined : navigator.storage;
  let result: PersistResult;
  if (typeof storage?.persist !== 'function') {
    result = 'unsupported';
  } else {
    try {
      result = (await storage.persisted?.()) || (await storage.persist());
    } catch {
      result = false;
    }
  }
  await db.meta.put({ key: PERSIST_KEY, value: result });
  return result;
}

export async function getPersistResult(db: ShelfDb): Promise<PersistResult | undefined> {
  const v = (await db.meta.get(PERSIST_KEY))?.value;
  return v === true || v === false || v === 'unsupported' ? v : undefined;
}
