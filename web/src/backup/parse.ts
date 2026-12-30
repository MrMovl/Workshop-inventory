import { COLOR } from '../storage/check';
import { type NewPhoto, sniffImage } from '../storage/photos';
import { parseCreatedAt, toCreatedAt } from '../storage/time';
import { type Box, type Category, type Item, LIMITS } from '../storage/types';
import { fromBase64 } from './base64';
import { BACKUP_LIMITS, BACKUP_VERSION, BackupError } from './format';

type WithPhoto<T> = Omit<T, 'photoId'> & { photo: NewPhoto | null };

/** A completely checked backup, ready for replaceAll. */
export interface ParsedBackup {
  summary: BackupSummary;
  categories: Category[];
  boxes: WithPhoto<Box>[];
  items: WithPhoto<Item>[];
}

export interface BackupSummary {
  /** ISO 8601 */
  exportedAt: string;
  categories: number;
  boxes: number;
  /** Without the skipped ones. */
  items: number;
  photos: number;
  /** Items left out because their box is not in the file (old Android backups have such items). */
  skippedItems: number;
}

/** Reads and checks a picked file without touching the data. Throws BackupError. */
export async function readBackupFile(file: Blob): Promise<ParsedBackup> {
  if (file.size > BACKUP_LIMITS.fileBytes) throw new BackupError('tooLarge');
  return checkBackup(await readJson(file));
}

/** A function of its own, so the text of a large file is free again before the photos are decoded. */
async function readJson(file: Blob): Promise<unknown> {
  let text: string;
  try {
    text = await file.text();
  } catch {
    throw new BackupError('notBackup', 'unreadable file');
  }
  return parseJson(text);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new BackupError('notBackup', 'not JSON');
  }
}

/** Checks the complete backup text. Throws BackupError on the first problem. */
export function parseBackup(text: string): ParsedBackup {
  return checkBackup(parseJson(text));
}

/** Empties photoData in `file` as it goes. */
function checkBackup(file: unknown): ParsedBackup {
  if (!isRecord(file) || typeof file.version !== 'number') throw new BackupError('notBackup', 'version');
  if (file.version > BACKUP_VERSION) throw new BackupError('version', String(file.version));
  if (file.version !== BACKUP_VERSION) throw new BackupError('notBackup', 'version');

  const exportedAt = new Date(string(file.exportedAt, 'exportedAt', 40));
  if (Number.isNaN(exportedAt.getTime())) throw new BackupError('damaged', 'exportedAt');

  const categories = rows(file.categories, 'categories').map(({ row, at, id }): Category => {
    const color = string(row.color, `${at}.color`, 7);
    if (!COLOR.test(color)) throw new BackupError('damaged', `${at}.color`);
    return { id, name: name(row, at), color, createdAt: createdAt(row, at) };
  });
  const categoryIds = new Set(categories.map((category) => category.id));

  const boxes = rows(file.boxes, 'boxes').map(({ row, at, id }) => {
    const categoryId = row.categoryId == null ? null : integer(row.categoryId, `${at}.categoryId`);
    return {
      id,
      name: name(row, at),
      description: description(row, at),
      categoryId: categoryId !== null && categoryIds.has(categoryId) ? categoryId : null,
      createdAt: createdAt(row, at),
      photo: photo(row, at),
    };
  });
  const boxIds = new Set(boxes.map((box) => box.id));

  const allItems = rows(file.items, 'items').map(({ row, at, id }) => {
    const amount = integer(row.amount, `${at}.amount`);
    if (amount < 1) throw new BackupError('damaged', `${at}.amount`);
    return {
      id,
      boxId: integer(row.boxId, `${at}.boxId`),
      name: name(row, at),
      description: description(row, at),
      amount,
      createdAt: createdAt(row, at),
      photo: photo(row, at),
    };
  });
  const items = allItems.filter((item) => boxIds.has(item.boxId));

  return {
    summary: {
      exportedAt: exportedAt.toISOString(),
      categories: categories.length,
      boxes: boxes.length,
      items: items.length,
      photos: [...boxes, ...items].filter((row) => row.photo).length,
      skippedItems: allItems.length - items.length,
    },
    categories,
    boxes,
    items,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The rows of a table, each an object with an id of its own. */
function rows(value: unknown, table: string): { row: Record<string, unknown>; at: string; id: number }[] {
  if (!Array.isArray(value)) throw new BackupError('damaged', table);
  if (value.length > BACKUP_LIMITS.rowsPerTable) throw new BackupError('tooLarge', table);
  const seen = new Set<number>();
  return value.map((row: unknown, i) => {
    const at = `${table}[${i}]`;
    if (!isRecord(row)) throw new BackupError('damaged', at);
    const id = integer(row.id, `${at}.id`);
    if (id < 1 || id > BACKUP_LIMITS.id || seen.has(id)) throw new BackupError('damaged', `${at}.id`);
    seen.add(id);
    return { row, at, id };
  });
}

function integer(value: unknown, at: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw new BackupError('damaged', at);
  return value;
}

function string(value: unknown, at: string, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new BackupError('damaged', at);
  return value;
}

function name(row: Record<string, unknown>, at: string): string {
  const text = string(row.name, `${at}.name`, LIMITS.name).trim();
  if (!text) throw new BackupError('damaged', `${at}.name`);
  return text;
}

function description(row: Record<string, unknown>, at: string): string {
  return row.description == null ? '' : string(row.description, `${at}.description`, LIMITS.description);
}

/** SQLite's `YYYY-MM-DD HH:MM:SS` or ISO 8601 in UTC; always returned in SQLite's form. */
function createdAt(row: Record<string, unknown>, at: string): string {
  const match = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d:\d\d)(\.\d+)?Z?$/.exec(string(row.createdAt, `${at}.createdAt`, 40));
  const text = match && `${match[1]} ${match[2]}`;
  const date = text && parseCreatedAt(text);
  // The second test catches dates like 31 February, which some browsers move to March.
  if (!date || Number.isNaN(date.getTime()) || toCreatedAt(date) !== text) throw new BackupError('damaged', `${at}.createdAt`);
  return text;
}

function photo(row: Record<string, unknown>, at: string): NewPhoto | null {
  if (row.photoData == null || row.photoData === '') return null;
  // Room for base64 (4 characters for 3 bytes) with line breaks.
  const base64 = string(row.photoData, `${at}.photoData`, Math.ceil(LIMITS.photoBytes * 1.4));
  let data: ArrayBuffer;
  try {
    data = fromBase64(base64);
  } catch {
    throw new BackupError('damaged', `${at}.photoData`);
  }
  // Text and bytes of all photos together can be too much for a phone.
  row.photoData = null;
  const mime = sniffImage(data);
  if (!mime || data.byteLength > LIMITS.photoBytes) throw new BackupError('damaged', `${at}.photoData`);
  return { data, mime };
}
