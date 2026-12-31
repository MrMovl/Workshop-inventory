import { describe, expect, it } from 'vitest';
import { drawQr, readQr } from '../src/platform/qr';
import { connectLink, formatCodeInput, readScanned } from '../src/sync';

const CODE = 'ABCDEFGHJKMNPQRSTVWX';
const TEXT = 'ABCDE-FGHJK-MNPQR-STVWX';
const ORIGIN = 'https://shelfmate.example.org';
const link = connectLink(CODE, ORIGIN);

/** The pixels of the SVG path as a browser would draw it. */
function render(text: string, scale: number) {
  const { size, path } = drawQr(text);
  const width = size * scale;
  const data = new Uint8ClampedArray(width * width * 4).fill(255);
  for (const [, x, y, w] of path.matchAll(/M(\d+) (\d+)h(\d+)v1H\d+z/g)) {
    for (let row = Number(y) * scale; row < (Number(y) + 1) * scale; row++) {
      for (let col = Number(x) * scale; col < (Number(x) + Number(w)) * scale; col++) data.fill(0, (row * width + col) * 4, (row * width + col) * 4 + 3);
    }
  }
  return { data, width, height: width, size, path };
}

describe('QR code', () => {
  it.each([3, 8])('is read back as it was drawn, %i pixels for a module', (scale) => {
    const text = readQr(render(link, scale));
    expect(text).toBe(link);
    expect(readScanned(text!, ORIGIN)).toBe(CODE);
  });

  it('has a quiet zone of 4 modules', () => {
    const { path, size } = render(link, 1);
    const runs = [...path.matchAll(/M(\d+) (\d+)h(\d+)/g)].map(([, x, y, w]) => ({ from: Number(x), to: Number(x) + Number(w), y: Number(y) }));
    expect(Math.min(...runs.map((run) => run.from))).toBe(4);
    expect(Math.max(...runs.map((run) => run.to))).toBe(size - 4);
    expect(Math.min(...runs.map((run) => run.y))).toBe(4);
    expect(Math.max(...runs.map((run) => run.y))).toBe(size - 5);
  });

  it('is null for a picture without one', () => {
    expect(readQr({ data: new Uint8ClampedArray(100 * 100 * 4).fill(255), width: 100, height: 100 }, true)).toBeNull();
  });
});

describe('scanned text', () => {
  it.each([link, `${ORIGIN}/#/connect/${CODE}`, `${ORIGIN}/#/connect/${TEXT.toLowerCase()}`, TEXT, CODE, ` ${TEXT.toLowerCase()} `])('takes %s', (text) => {
    expect(readScanned(text, ORIGIN)).toBe(CODE);
  });

  it.each([
    `https://evil.example/#/connect/${TEXT}`,
    `http://shelfmate.example.org/#/connect/${TEXT}`,
    `https://shelfmate.example.org:8443/#/connect/${TEXT}`,
    `https://shelfmate.example.org.evil.example/#/connect/${TEXT}`,
    `https://user@shelfmate.example.org/#/connect/${TEXT}`,
    `${ORIGIN}/other#/connect/${TEXT}`,
    `${ORIGIN}/?a=1#/connect/${TEXT}`,
    `${ORIGIN}/#/connect/${TEXT}/more`,
    `${ORIGIN}/#/connect/ABCDE`,
    `${ORIGIN}/#/box/1`,
    `javascript:alert(1)#/connect/${TEXT}`,
    `Code: ${TEXT}`,
    'https://example.com',
    'ABCDE-FGHJK',
    '',
    `${CODE}${' '.repeat(400)}`,
  ])('does not take %s', (text) => {
    expect(readScanned(text, ORIGIN)).toBeNull();
  });
});

describe('typed code', () => {
  /** `|` is the cursor. */
  const type = (text: string) => {
    const { text: result, caret } = formatCodeInput(text.replace('|', ''), text.indexOf('|'));
    return `${result.slice(0, caret)}|${result.slice(caret)}`;
  };

  it.each([
    ['a|', 'A|'],
    ['ABCDE|', 'ABCDE|'],
    ['ABCDEf|', 'ABCDE-F|'],
    ['ABCDE-|', 'ABCDE|'],
    // In the middle, and deleting a dash: the next step back deletes the character before it.
    ['ABxCDE-FG|', 'ABXCD-EFG|'],
    ['ABx|CDE-FG', 'ABX|CD-EFG'],
    ['ABCDE|FGHJK', 'ABCDE|-FGHJK'],
    ['|ABCDE-F', '|ABCDE-F'],
    ['oil|', '011|'],
    // What no code has is left out.
    ['AB!|CD', 'AB|CD'],
    ['ABU|', 'AB|'],
    // Correcting a character of a complete code: nothing falls out at its end.
    ['ABCDEX|-FGHJK-MNPQR-STVWX', 'ABCDE-X|FGHJ-KMNPQ-RSTVW-X'],
    ['ABCDE-X|GHJK-MNPQR-STVWX', 'ABCDE-X|GHJK-MNPQR-STVWX'],
  ])('%s becomes %s', (typed, expected) => {
    expect(type(typed)).toBe(expected);
  });

  it.each([link, `Dein Code: ${TEXT}`, `Dein Code\n${TEXT.toLowerCase()}. Bis dann`, 'abcde fghjk mnpqr stvwx', CODE])('reads the pasted text %s', (text) => {
    expect(formatCodeInput(text)).toEqual({ text: TEXT, caret: TEXT.length });
  });
});
