// What users type, paste and scan, and how it becomes a code.
import { formatCode, parseCode } from './code';

export const CODE_LENGTH = 20;
/** A few more fit into the field, so that correcting a character pushes none out at the end. */
const MAX_INPUT = 25;
/** Longer texts hold no code. */
const MAX_TEXT = 300;
const PASTED = /(?<![0-9A-Z])(?:[0-9A-Z]{5}[\s\p{Pd}]){3}[0-9A-Z]{5}(?![0-9A-Z])/iu;

const clean = (text: string): string => text.toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1').replace(/[^0-9A-HJKMNP-TV-Z]/g, '');

export interface CodeInput {
  text: string;
  /** Where the cursor belongs. */
  caret: number;
}

/** Brings the text of the code field into the form `ABCDE-FGHJK-…`, with the cursor behind the same character as before. */
export function formatCodeInput(text: string, caret: number = text.length): CodeInput {
  const pasted = findWithin(text);
  if (pasted) return { text: pasted, caret: pasted.length };
  const before = Math.min(clean(text.slice(0, caret)).length, MAX_INPUT);
  return { text: formatCode(clean(text).slice(0, MAX_INPUT)), caret: before + Math.floor(Math.max(before - 1, 0) / 5) };
}

/** How many characters of a code are there. */
export const countCodeChars = (text: string): number => clean(text).length;

/** The code within a longer pasted text, such as a link or a message. */
function findWithin(text: string): string | null {
  const found = PASTED.exec(text)?.[0] ?? '';
  const code = found.length < text.trim().length ? parseCode(found) : null;
  return code && formatCode(code);
}

/** Reads what a QR code holds: a link of this very app with a code, or only a code. Anything else is null. */
export function readScanned(text: string, origin = window.location.origin): string | null {
  if (text.length > MAX_TEXT) return null;
  const code = parseCode(text);
  if (code) return code;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.origin !== origin || url.username || url.password || url.pathname !== '/' || url.search) return null;
  return parseCode(/^#\/connect\/([^/]+)$/.exec(url.hash)?.[1] ?? '');
}
