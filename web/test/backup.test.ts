import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createBackup, isBackupReminderDue, lastBackupAt, parseBackup, readBackupFile, recordBackupSaved, replaceAll } from '../src/backup';
import { createBox, createCategory, createItem, deleteBox, getBox, getItem, getPhoto, listItemsOfBox, type ShelfDb } from '../src/storage';
import { type Connection, putConnection } from '../src/sync/connection';
import { getPendingSince } from '../src/sync/outbox';
import { bytes, dump, JPEG, newDb, photo, PNG } from './helpers';

const androidText = readFileSync(new URL('./fixtures/android-v1.json', import.meta.url), 'utf8');

const android = (): any => JSON.parse(androidText);

async function fill(db: ShelfDb) {
  const category = await createCategory(db, { name: 'Screws', color: '#C8553D' });
  const deleted = await createBox(db, { name: 'deleted' });
  const box = await createBox(db, { name: 'Box “1”', description: 'line 1\nline 2', categoryId: category, photo: photo([1, 2, 255, 0]) });
  await createBox(db, { name: 'empty' });
  await deleteBox(db, deleted);
  const item = await createItem(db, { boxId: box, name: 'Größe ½ 🔩', amount: 7, photo: photo([9], PNG) });
  await createItem(db, { boxId: box, name: 'plain' });
  return { category, box, item };
}

describe('export and import', () => {
  it('gives back the same data and photos on another device', async () => {
    const from = newDb();
    const { box, item } = await fill(from);
    const backup = await createBackup(from);
    expect(backup.filename).toMatch(/^shelfmate-backup-[\w-]+\.json$/);

    const to = newDb();
    await createBox(to, { name: 'replaced', photo: photo() });
    const parsed = await readBackupFile(backup.blob);
    expect(parsed.summary).toEqual({ exportedAt: backup.exportedAt, categories: 1, boxes: 2, items: 2, photos: 2, skippedItems: 0 });
    await replaceAll(to, parsed);

    const content = async (db: ShelfDb) => {
      const { categories, boxes, items } = await dump(db);
      // Imported records are new ones for sync.
      const plain = (row: object) => ({ ...row, photoId: undefined, uid: undefined, updatedAt: undefined });
      return { categories: categories.map(plain), boxes: boxes.map(plain), items: items.map(plain) };
    };
    expect(await content(to)).toEqual(await content(from));
    const boxPhoto = await getPhoto(to, (await getBox(to, box))!.photoId!);
    expect(await bytes(boxPhoto)).toEqual([...JPEG, 1, 2, 255, 0]);
    const itemPhoto = await getPhoto(to, (await getItem(to, item))!.photoId!);
    expect(itemPhoto?.type).toBe('image/png');
    expect(await bytes(itemPhoto)).toEqual([...PNG, 9]);
    expect(await to.photos.count()).toBe(2);
    // New entries get free ids.
    await createItem(to, { boxId: box, name: 'later' });
    expect(await listItemsOfBox(to, box)).toHaveLength(3);
  });

  it('writes what the Android app reads', async () => {
    const db = newDb();
    const { category, box, item } = await fill(db);
    const file = JSON.parse(await (await createBackup(db)).blob.text());
    expect(file).toMatchObject({ version: 1, exportedAt: expect.any(String) });
    expect(Object.keys(file.categories[0]).sort()).toEqual(Object.keys(android().categories[0]).sort());
    expect(Object.keys(file.boxes[0]).sort()).toEqual(Object.keys(android().boxes[0]).sort());
    expect(Object.keys(file.items[0]).sort()).toEqual(Object.keys(android().items[0]).sort());
    expect(file.boxes[0]).toMatchObject({ id: box, categoryId: category, photoUri: `photo_box_${box}.jpg`, photoData: '/9j/4AEC/wA=' });
    expect(file.items[0]).toMatchObject({ id: item, boxId: box, amount: 7, photoUri: `photo_item_${item}.png` });
    expect(file.items[1]).toMatchObject({ photoUri: null, photoData: null });
    expect(file.items[0].createdAt).toMatch(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  });

  it('writes an empty backup that can be read', async () => {
    const parsed = await readBackupFile((await createBackup(newDb())).blob);
    expect(parsed.summary).toMatchObject({ categories: 0, boxes: 0, items: 0, photos: 0 });
  });

  it('handles photos larger than one encoding slice', async () => {
    const db = newDb();
    const large = Array.from({ length: 100_001 }, (_, i) => (i * 7) % 256);
    const box = await createBox(db, { name: 'A', photo: photo(large) });
    await replaceAll(db, await readBackupFile((await createBackup(db)).blob));
    expect(await bytes(await getPhoto(db, (await getBox(db, box))!.photoId!))).toEqual([...JPEG, ...large]);
  });
});

describe('Android backup', () => {
  it('imports it, skipping items whose box is gone', async () => {
    const db = newDb();
    const parsed = parseBackup(androidText);
    expect(parsed.summary).toEqual({ exportedAt: '2026-05-02T08:15:30.123Z', categories: 2, boxes: 2, items: 2, photos: 2, skippedItems: 2 });
    await replaceAll(db, parsed);
    expect(await getBox(db, 3)).toMatchObject({ name: 'Grüne Box', categoryId: 2, createdAt: '2026-04-01 09:10:00' });
    // Its category does not exist.
    expect(await getBox(db, 7)).toMatchObject({ name: 'Kabelkiste', categoryId: null });
    expect((await db.items.toArray()).map((i) => [i.id, i.amount])).toEqual([[1, 200], [9, 3]]);
    expect(await db.photos.count()).toBe(2);
    expect((await getPhoto(db, (await getItem(db, 1))!.photoId!))?.type).toBe('image/jpeg');
  });

  it('accepts line breaks in base64 and ISO times', () => {
    const file = android();
    file.boxes[0].photoData = file.boxes[0].photoData.replace(/(.{76})/g, '$1\n');
    file.boxes[0].createdAt = '2026-04-01T09:10:00.500Z';
    expect(parseBackup(JSON.stringify(file)).boxes[0]).toMatchObject({ createdAt: '2026-04-01 09:10:00', photo: { mime: 'image/jpeg' } });
  });
});

describe('bad files', () => {

  const damage: [string, string, (file: any) => void][] = [
    ['a newer version', 'version', (f) => (f.version = 2)],
    ['no version', 'notBackup', (f) => delete f.version],
    ['a missing table', 'damaged', (f) => delete f.items],
    ['a table that is no list', 'damaged', (f) => (f.boxes = {})],
    ['a bad export date', 'damaged', (f) => (f.exportedAt = 'yesterday')],
    ['a duplicate id', 'damaged', (f) => (f.boxes[1].id = 3)],
    ['a duplicate id among skipped items', 'damaged', (f) => (f.items[1].id = 10)],
    ['an id as text', 'damaged', (f) => (f.items[0].id = '1')],
    ['a huge id', 'damaged', (f) => (f.items[0].id = 2 ** 53 - 1)],
    ['an id of zero', 'damaged', (f) => (f.categories[0].id = 0)],
    ['a row that is no object', 'damaged', (f) => (f.items[2] = null)],
    ['a name of the wrong type', 'damaged', (f) => (f.items[0].name = { a: 1 })],
    ['a blank name', 'damaged', (f) => (f.boxes[0].name = ' ')],
    ['an endless name', 'damaged', (f) => (f.items[0].name = 'x'.repeat(100_000))],
    ['a negative amount', 'damaged', (f) => (f.items[0].amount = -1)],
    ['a fraction as amount', 'damaged', (f) => (f.items[0].amount = 1.5)],
    ['a date that does not exist', 'damaged', (f) => (f.items[0].createdAt = '2026-02-31 10:00:00')],
    ['a colour that is no colour', 'damaged', (f) => (f.categories[0].color = 'url(x)')],
    ['a photo that is no base64', 'damaged', (f) => (f.items[0].photoData = '!!!')],
    ['a photo that is no image', 'damaged', (f) => (f.items[0].photoData = btoa('<svg onload=alert(1)>'))],
  ];

  it.each(damage)('refuses %s', (_name, reason, change) => {
    const file = android();
    change(file);
    expect(() => parseBackup(JSON.stringify(file))).toThrow(expect.objectContaining({ name: 'BackupError', reason }));
  });

  it.each(['', '[]', 'null', '"text"', '{}', androidText.slice(0, -40)])('refuses text that is no backup: %.20s', (text) => {
    expect(() => parseBackup(text)).toThrow(expect.objectContaining({ reason: 'notBackup' }));
  });

  it('leaves the data unchanged when the last row is damaged', async () => {
    const db = newDb();
    await fill(db);
    const before = await dump(db);
    const file = android();
    file.items.at(-1).amount = 'many';
    await expect(readBackupFile(new Blob([JSON.stringify(file)])).then((parsed) => replaceAll(db, parsed))).rejects.toMatchObject({
      reason: 'damaged',
      detail: 'items[3].amount',
    });
    expect(await dump(db)).toEqual(before);
  });

  it('leaves the data unchanged when writing fails in the middle', async () => {
    const db = newDb();
    await fill(db);
    const before = await dump(db);
    let written = 0;
    db.items.hook('creating', () => {
      // By now the old data is cleared and the new boxes and photos are in.
      if (++written === 2) throw new Error('disk full');
    });
    await expect(replaceAll(db, parseBackup(androidText))).rejects.toThrow();
    expect(written).toBe(2);
    expect(await dump(db)).toEqual(before);
  });
});

describe('backup reminder', () => {
  const day = 24 * 60 * 60 * 1000;
  const later = (days: number) => new Date(Date.now() + days * day);

  it('is not due without data', async () => {
    const db = newDb();
    expect(await isBackupReminderDue(db, later(100))).toBe(false);
    const box = await createBox(db, { name: 'A' });
    await deleteBox(db, box);
    expect(await isBackupReminderDue(db, later(100))).toBe(false);
  });

  it('is due 14 days after the first entry if there never was a backup', async () => {
    const db = newDb();
    await createBox(db, { name: 'A' });
    expect(await lastBackupAt(db)).toBeUndefined();
    expect(await isBackupReminderDue(db, later(13.9))).toBe(false);
    expect(await isBackupReminderDue(db, later(14.1))).toBe(true);
  });

  it('is due 14 days after the last backup, but only if something changed since', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    const backup = await createBackup(db, later(20));
    // Made but not saved, for example because the share sheet was closed.
    expect(await isBackupReminderDue(db, later(20))).toBe(true);
    await recordBackupSaved(db, backup);
    expect(await lastBackupAt(db)).toEqual(new Date(backup.exportedAt));
    expect(await isBackupReminderDue(db, later(90))).toBe(false);
    await createItem(db, { boxId: box, name: 'x' });
    expect(await isBackupReminderDue(db, later(33))).toBe(false);
    expect(await isBackupReminderDue(db, later(35))).toBe(true);
  });

  it('notices a change made between creating and saving the file', async () => {
    const db = newDb();
    const box = await createBox(db, { name: 'A' });
    const backup = await createBackup(db);
    await createItem(db, { boxId: box, name: 'not in the file' });
    await recordBackupSaved(db, backup);
    expect(await isBackupReminderDue(db, later(15))).toBe(true);
  });

  it('counts an import as a backup until something changes', async () => {
    const db = newDb();
    await replaceAll(db, parseBackup(androidText), new Date('2026-05-03T00:00:00Z'));
    expect(await lastBackupAt(db)).toEqual(new Date('2026-05-02T08:15:30.123Z'));
    expect(await isBackupReminderDue(db, new Date('2027-01-01T00:00:00Z'))).toBe(false);
    await deleteBox(db, 7);
    expect(await isBackupReminderDue(db, new Date('2026-05-10T00:00:00Z'))).toBe(false);
    expect(await isBackupReminderDue(db, new Date('2026-05-17T00:00:00Z'))).toBe(true);
  });

  describe('with automatic backup', () => {
    const now = later(40).getTime();
    const connect = (db: ShelfDb, daysSinceSuccess: number | null, state: Connection['state'] = 'active') =>
      putConnection(db, { code: 'c', token: 't', state, seq: 1, lastSuccessAt: daysSinceSuccess === null ? null : now - daysSinceSuccess * day });
    const wait = async (db: ShelfDb, days: number, problem?: 'refused') =>
      db.outbox.put({ kind: 'box', uid: `waiting ${days}`, updatedAt: now - days * day, ...(problem && { problem }) });
    const due = (db: ShelfDb) => isBackupReminderDue(db, new Date(now));

    it('is not due while it succeeded lately and nothing waits for long', async () => {
      const db = newDb();
      await createBox(db, { name: 'A' });
      expect(await due(db)).toBe(true);
      await connect(db, 13);
      expect(await due(db)).toBe(false);
      await wait(db, 13);
      expect(await due(db)).toBe(false);
      await wait(db, 15, 'refused');
      expect(await getPendingSince(db)).toBe(now - 15 * day);
      expect(await due(db)).toBe(true);
    });

    it.each([
      ['it never succeeded', null, 'active'],
      ['the last success is long ago', 15, 'active'],
      ['another device has taken over', 1, 'inactive'],
      ['the access was ended', 1, 'revoked'],
    ] as const)('is due when %s', async (_, days, state) => {
      const db = newDb();
      await createBox(db, { name: 'A' });
      await connect(db, days, state);
      expect(await getPendingSince(db)).toBeNull();
      expect(await due(db)).toBe(true);
    });
  });
});
