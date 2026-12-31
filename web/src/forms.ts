import { PhotoError } from './platform/image';
import type { MessageKey } from './i18n';
import { StorageError } from './storage';

/** Reads an amount as typed: a whole number from 1, or null. */
export function parseAmount(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const amount = Number(trimmed);
  return Number.isSafeInteger(amount) && amount >= 1 ? amount : null;
}

/** The next amount for the plus and minus buttons, also from an empty or wrong input. */
export function stepAmount(text: string, step: 1 | -1): string {
  const amount = parseAmount(text);
  if (amount === null) return '1';
  const next = amount + step;
  return Number.isSafeInteger(next) && next >= 1 ? String(next) : text;
}

/** Whether the user has changed anything in a form. */
export function isChanged<T extends object>(start: T, values: T): boolean {
  return (Object.keys(start) as (keyof T)[]).some((key) => values[key] !== start[key]);
}

/** The fields of `input` that the user has changed, so saving leaves alone what another tab changed meanwhile. */
export function changedFields<I extends object>(input: I, start: Record<keyof I, unknown>, values: Record<keyof I, unknown>): Partial<I> {
  const keys = Object.keys(input) as (keyof I)[];
  return Object.fromEntries(keys.filter((key) => values[key] !== start[key]).map((key) => [key, input[key]])) as Partial<I>;
}

/** The message for an error while saving. */
export function errorKey(error: unknown): MessageKey {
  if (isQuotaError(error)) return 'common.storageFull';
  if (error instanceof PhotoError) return error.reason === 'tooLarge' ? 'photo.tooLarge' : 'photo.failed';
  if (error instanceof StorageError && error.reason === 'notFound') return 'common.notFound';
  if (error instanceof StorageError && error.reason === 'photo') return 'photo.failed';
  return 'common.saveFailed';
}

/** Dexie may wrap the browser's error, also in an AbortError. */
export function isQuotaError(error: unknown, depth = 0): boolean {
  if (typeof error !== 'object' || error === null || depth > 3) return false;
  const { name, inner } = error as { name?: unknown; inner?: unknown };
  return name === 'QuotaExceededError' || isQuotaError(inner, depth + 1);
}

/** Sorts by name the way people count: "Box 2" before "Box 10". */
export function byName<T extends { name: string }>(rows: readonly T[], lang: string): T[] {
  const { compare } = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
  return [...rows].sort((a, b) => compare(a.name, b.name));
}
