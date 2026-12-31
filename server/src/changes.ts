import { ApiError } from './errors.ts';

export type Kind = 'category' | 'box' | 'item';

export interface Change {
  kind: Kind;
  uid: string;
  updatedAt: number;
  /** JSON text with the fields in a fixed order, so equal data is equal text. Null: deleted. */
  data: string | null;
  photo: string | null;
}

export const HASH = /^[0-9a-f]{64}$/;
const UID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const COLOR = /^#[0-9a-f]{6}$/i;
const CREATED_AT = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/;

type Check = (value: unknown) => boolean;

const isName = text(1, 1000);
const isDescription = text(0, 20_000);
const isUid: Check = (value) => typeof value === 'string' && UID.test(value);
const isPhoto: Check = (value) => value === null || isHash(value);

const FIELDS: Record<Kind, Record<string, Check>> = {
  category: {
    name: isName,
    color: (value) => typeof value === 'string' && COLOR.test(value),
    createdAt: isCreatedAt,
  },
  box: {
    name: isName,
    description: isDescription,
    category: (value) => value === null || isUid(value),
    photo: isPhoto,
    createdAt: isCreatedAt,
  },
  item: {
    box: isUid,
    name: isName,
    description: isDescription,
    photo: isPhoto,
    amount: (value) => Number.isSafeInteger(value) && Number(value) >= 1,
    createdAt: isCreatedAt,
  },
};

/** Checks a change from outside. Unknown fields are refused. */
export function readChange(value: unknown): Change {
  if (!isObject(value) || Object.keys(value).length !== 4) throw new ApiError('invalid');
  const { kind, uid, updatedAt, data } = value;
  if (kind !== 'category' && kind !== 'box' && kind !== 'item') throw new ApiError('invalid');
  if (typeof uid !== 'string' || !UID.test(uid)) throw new ApiError('invalid');
  if (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0) throw new ApiError('invalid');
  if (data === null) return { kind, uid, updatedAt, data, photo: null };

  const fields = Object.entries(FIELDS[kind]);
  if (!isObject(data) || Object.keys(data).length !== fields.length) throw new ApiError('invalid');
  if (!fields.every(([name, check]) => Object.hasOwn(data, name) && check(data[name]))) throw new ApiError('invalid');
  const ordered = Object.fromEntries(fields.map(([name]) => [name, data[name]]));
  const photo = typeof data.photo === 'string' ? data.photo : null;
  return { kind, uid, updatedAt, data: JSON.stringify(ordered), photo };
}

export function isHash(value: unknown): value is string {
  return typeof value === 'string' && HASH.test(value);
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(min: number, max: number): Check {
  return (value) => typeof value === 'string' && value.length >= min && value.length <= max;
}

/** `YYYY-MM-DD HH:MM:SS`, and a time that exists. */
function isCreatedAt(value: unknown): boolean {
  if (typeof value !== 'string' || !CREATED_AT.test(value)) return false;
  const iso = `${value.replace(' ', 'T')}.000Z`;
  const date = new Date(iso);
  return !Number.isNaN(date.getTime()) && date.toISOString() === iso;
}
