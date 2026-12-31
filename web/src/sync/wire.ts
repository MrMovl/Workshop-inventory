// The records and answers of docs/sync.md. What the server says is checked like a file from a stranger.
import { COLOR } from '../storage/check';
import { parseCreatedAt, toCreatedAt } from '../storage/time';
import { LIMITS, type RecordKind } from '../storage/types';

export interface CategoryData {
  name: string;
  color: string;
  createdAt: string;
}

export interface BoxData {
  name: string;
  description: string;
  /** uid */
  category: string | null;
  photo: string | null;
  createdAt: string;
}

export interface ItemData {
  /** uid */
  box: string;
  name: string;
  description: string;
  photo: string | null;
  amount: number;
  createdAt: string;
}

interface Of<K extends RecordKind, D> {
  kind: K;
  uid: string;
  updatedAt: number;
  /** Null: deleted. */
  data: D | null;
}
export type Change = Of<'category', CategoryData> | Of<'box', BoxData> | Of<'item', ItemData>;

export interface SpaceSummary {
  boxes: number;
  items: number;
  photos: number;
  seq: number;
  /** ms since 1970 */
  lastChangeAt: number | null;
  /**
   * Records that would not come to this device: unreadable for this version of the app, or items whose
   * box is not there. Not from the server; known only after `finish` has read the space and failed.
   */
  unusable?: number;
}

export interface ChangesPage {
  changes: Change[];
  /** Records that can't be used. */
  unreadable: number;
  seq: number;
  more: boolean;
}

const UID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
/** The largest time a Date can hold. Far below the numbers where + 1 is lost. */
const MAX_TIME = 8.64e15;

type Fields = Record<string, unknown>;
export const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isUid = (value: unknown): value is string => typeof value === 'string' && UID.test(value);
export const isHash = (value: unknown): value is string => typeof value === 'string' && HASH.test(value);
const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isTime = (value: unknown): value is number => isCount(value) && value <= MAX_TIME;
const isName = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && value.length <= LIMITS.name;
const isDescription = (value: unknown): value is string => typeof value === 'string' && value.length <= LIMITS.description;

function isCreatedAt(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)) return false;
  const date = parseCreatedAt(value);
  // The second test catches dates like 31 February.
  return !Number.isNaN(date.getTime()) && toCreatedAt(date) === value;
}

/** Only the known fields are taken over. */
function readChange(value: unknown): Change | null {
  if (!isRecord(value)) return null;
  const { kind, uid, updatedAt, data } = value;
  if (!isUid(uid) || !isTime(updatedAt)) return null;
  if (kind !== 'category' && kind !== 'box' && kind !== 'item') return null;
  if (data === null) return { kind, uid, updatedAt, data };
  if (!isRecord(data)) return null;
  const { name, createdAt } = data;
  if (!isName(name) || !isCreatedAt(createdAt)) return null;
  if (kind === 'category') {
    const { color } = data;
    return typeof color === 'string' && COLOR.test(color) ? { kind, uid, updatedAt, data: { name, color, createdAt } } : null;
  }
  const { description, photo } = data;
  if (!isDescription(description) || !(photo === null || isHash(photo))) return null;
  if (kind === 'box') {
    const { category } = data;
    if (category !== null && !isUid(category)) return null;
    return { kind, uid, updatedAt, data: { name, description, category, photo, createdAt } };
  }
  const { box, amount } = data;
  if (!isUid(box) || !isCount(amount) || amount < 1) return null;
  return { kind, uid, updatedAt, data: { box, name, description, photo, amount, createdAt } };
}

// Each of these returns null when the answer is not what the service sends.

export function readSummary(value: unknown): SpaceSummary | null {
  if (!isRecord(value)) return null;
  const { boxes, items, photos, seq, lastChangeAt } = value;
  if (!isCount(boxes) || !isCount(items) || !isCount(photos) || !isCount(seq)) return null;
  if (lastChangeAt !== null && !isTime(lastChangeAt)) return null;
  return { boxes, items, photos, seq, lastChangeAt };
}

/** A record that can't be used is counted and left out, so that one does not lock up all others. */
export function readPage(value: unknown, after: number): ChangesPage | null {
  if (!isRecord(value) || !Array.isArray(value.changes) || !isCount(value.seq) || typeof value.more !== 'boolean') return null;
  const { seq, more } = value;
  let last = after;
  let unreadable = 0;
  const changes: Change[] = [];
  for (const row of value.changes as unknown[]) {
    // Paging depends on the order, so here nothing can be left out.
    if (!isRecord(row) || !isCount(row.seq) || row.seq <= last || row.seq > seq) return null;
    last = row.seq;
    const change = readChange(row);
    if (change) changes.push(change);
    else unreadable++;
  }
  // Without progress this would go on forever.
  if (seq < after || (more && seq === after)) return null;
  return { changes, unreadable, seq, more };
}

/** A list of uids or hashes. */
export const readStrings = (value: unknown, valid: 'uid' | 'hash'): string[] | null =>
  Array.isArray(value) && value.every(valid === 'uid' ? isUid : isHash) ? (value as string[]) : null;

export const isToken = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{43}$/.test(value);
