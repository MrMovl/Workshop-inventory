import { describe, expect, it } from 'vitest';
import { byName, changedFields, errorKey, isChanged, parseAmount, stepAmount } from '../src/forms';
import { PhotoError } from '../src/platform/image';
import { filterByText, StorageError } from '../src/storage';

describe('amount', () => {
  it('takes whole numbers from 1', () => {
    expect(parseAmount(' 200 ')).toBe(200);
    for (const wrong of ['', '0', '-1', '1.5', '1,5', '1e3', 'x', '99999999999999999999']) expect(parseAmount(wrong)).toBeNull();
  });

  it('steps up and down, never below 1', () => {
    expect(stepAmount('1', 1)).toBe('2');
    expect(stepAmount('1', -1)).toBe('1');
    expect(stepAmount('', 1)).toBe('1');
  });
});

describe('changed fields', () => {
  it('saves only what differs from the start', () => {
    const start = { name: 'a', amount: '1', photo: undefined as Blob | null | undefined };
    expect(isChanged(start, { ...start })).toBe(false);
    expect(changedFields({ name: 'a', amount: 1 }, start, start)).toEqual({});
    const values = { ...start, amount: '2', photo: null };
    expect(isChanged(start, values)).toBe(true);
    expect(changedFields({ name: 'a', amount: 2, photo: null }, start, values)).toEqual({ amount: 2, photo: null });
  });
});

describe('error messages', () => {
  it('names full storage, also when wrapped', () => {
    const quota = Object.assign(new Error(), { name: 'QuotaExceededError' });
    expect(errorKey(quota)).toBe('common.storageFull');
    expect(errorKey(Object.assign(new Error(), { name: 'AbortError', inner: quota }))).toBe('common.storageFull');
  });

  it('tells the other errors apart', () => {
    expect(errorKey(new StorageError('notFound', 'box 1'))).toBe('common.notFound');
    expect(errorKey(new PhotoError('decode'))).toBe('photo.failed');
    expect(errorKey(new PhotoError('tooLarge'))).toBe('photo.tooLarge');
    expect(errorKey(new Error())).toBe('common.saveFailed');
    expect(errorKey(undefined)).toBe('common.saveFailed');
  });
});

describe('lists', () => {
  const rows = ['Box 10', 'box 2', 'Ähren', 'Zangen'].map((name) => ({ name, description: name === 'Zangen' ? 'in Box 2' : '' }));

  it('sorts numbers by value and umlauts next to their letter', () => {
    expect(byName(rows, 'de').map((row) => row.name)).toEqual(['Ähren', 'box 2', 'Box 10', 'Zangen']);
  });

  it('filters by name and description', () => {
    expect(filterByText(rows, ' BOX 2').map((row) => row.name)).toEqual(['box 2', 'Zangen']);
    expect(filterByText(rows, '')).toHaveLength(4);
  });

  it('keeps matches in the name first and each group alphabetical', () => {
    const boxes = [
      { name: 'Zangen', description: 'in der Kiste' },
      { name: 'Kiste 10', description: '' },
      { name: 'Bohrer', description: 'neben der Kiste' },
      { name: 'Kiste 2', description: '' },
    ];
    expect(filterByText(byName(boxes, 'de'), 'kiste').map((box) => box.name)).toEqual(['Kiste 2', 'Kiste 10', 'Bohrer', 'Zangen']);
  });
});
