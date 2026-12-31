// The code of a space: 20 characters of Crockford base32 (docs/sync.md).

/** The code as the server takes it, or null if the text is none. Ignores case, spaces and dashes. */
export function parseCode(text: string): string | null {
  const code = text.replace(/[\s\p{Pd}]/gu, '').toUpperCase().replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{20}$/.test(code) ? code : null;
}

/** `ABCDE-FGHJK-MNPQR-STVWX` */
export const formatCode = (code: string): string => code.match(/.{1,5}/g)?.join('-') ?? '';

/** What the QR code holds. The part after # does not reach any server. */
export const connectLink = (code: string, origin = window.location.origin): string => `${origin}/#/connect/${formatCode(code)}`;
