import { LIMITS, StorageError } from './types';

/** `#RRGGBB` */
export const COLOR = /^#[0-9a-f]{6}$/i;

export function checkName(name: string): string {
  const trimmed = name.trim();
  if (!trimmed || trimmed.length > LIMITS.name) throw new StorageError('invalid', 'name');
  return trimmed;
}

export function checkDescription(description: string): string {
  const trimmed = description.trim();
  if (trimmed.length > LIMITS.description) throw new StorageError('invalid', 'description');
  return trimmed;
}

export function checkAmount(amount: number): number {
  if (!Number.isSafeInteger(amount) || amount < 1) throw new StorageError('invalid', 'amount');
  return amount;
}

export function checkColor(color: string): string {
  if (!COLOR.test(color)) throw new StorageError('invalid', 'color');
  return color;
}

/** Whether the row is another one than the one created at `createdAt`, if that is given. */
export function isOther(row: { createdAt: string }, createdAt: string | undefined): boolean {
  return createdAt !== undefined && row.createdAt !== createdAt;
}
