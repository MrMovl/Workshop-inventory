import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** Crockford base32: no I, L, O and U. */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const CODE = new RegExp(`^[${ALPHABET}]{20}$`);
const TOKEN = /^Bearer ([A-Za-z0-9_-]{43})$/i;

/** 100 random bits, as `ABCDE-FGHJK-MNPQR-STVWX`. */
export function newCode(): string {
  const chars = Array.from(randomBytes(20), (byte) => ALPHABET.charAt(byte & 31)).join('');
  return chars.replace(/.{5}(?=.)/g, '$&-');
}

/** The hash of a code as people type it. Undefined if it cannot be one. */
export function hashCode(typed: string): string | undefined {
  const code = typed
    .replace(/[\s\p{Pd}]/gu, '')
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  return CODE.test(code) ? sha256(code) : undefined;
}

export function newToken(): string {
  return randomBytes(32).toString('base64url');
}

/** The hash of the token in an Authorization header. */
export function hashBearer(header: string | undefined): string | undefined {
  const token = TOKEN.exec(header ?? '')?.[1];
  return token && sha256(token);
}

export function sha256(data: string | Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

export function sameHash(a: string, b: string): boolean {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}
