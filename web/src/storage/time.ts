/** A time as the Android app's SQLite writes it: UTC, `YYYY-MM-DD HH:MM:SS`. Sorts as text. */
export function toCreatedAt(date: Date): string {
  return date.toISOString().slice(0, 19).replace('T', ' ');
}

/** Reads createdAt. `new Date(createdAt)` would take it as local time, or fail in Safari. */
export function parseCreatedAt(createdAt: string): Date {
  return new Date(`${createdAt.replace(' ', 'T')}Z`);
}
