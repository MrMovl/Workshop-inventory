import { listBoxes } from './boxes';
import type { ShelfDb } from './db';
import { type ItemWithBox, listItems } from './items';
import type { Box } from './types';

export type SearchResult = ({ type: 'item' } & ItemWithBox) | ({ type: 'box' } & Box);

/**
 * Finds items and boxes whose name or description contains the text, ignoring case. Items come
 * before boxes; in each group matches in the name come first, then the newest. An empty query
 * finds nothing.
 */
export async function search(db: ShelfDb, query: string, opts: { includeBoxes?: boolean } = {}): Promise<SearchResult[]> {
  const needle = fold(query.trim());
  if (!needle) return [];
  const [boxes, items] = await db.transaction('r', db.boxes, db.items, () => Promise.all([listBoxes(db), listItems(db)]));
  const boxNames = new Map(boxes.map((box) => [box.id, box.name]));
  const results: SearchResult[] = matches(items, needle).map((item) => ({ type: 'item', ...item, boxName: boxNames.get(item.boxId) ?? '' }));
  if (opts.includeBoxes ?? true) results.push(...matches(boxes, needle).map((box) => ({ type: 'box' as const, ...box })));
  return results;
}

/** The rows whose name or description contains the text, matches in the name first. All rows without a text. */
export function filterByText<T extends { name: string; description: string }>(rows: readonly T[], query: string): T[] {
  const needle = fold(query.trim());
  return needle ? matches(rows, needle) : [...rows];
}

/** Composed form, so an "ü" typed on one device finds an "u" plus dots from another. */
const fold = (text: string) => text.normalize('NFC').toLowerCase();

function matches<T extends { name: string; description: string }>(rows: readonly T[], needle: string): T[] {
  const inName: T[] = [];
  const inDescription: T[] = [];
  for (const row of rows) {
    if (fold(row.name).includes(needle)) inName.push(row);
    else if (fold(row.description).includes(needle)) inDescription.push(row);
  }
  return [...inName, ...inDescription];
}
