export type ErrorCode =
  | 'badCode'
  | 'behind'
  | 'full'
  | 'inactive'
  | 'invalid'
  | 'notFound'
  | 'outdated'
  | 'tooLarge'
  | 'tooMany'
  | 'unauthorized';

const STATUS: Record<ErrorCode, number> = {
  invalid: 400,
  unauthorized: 401,
  badCode: 403,
  notFound: 404,
  behind: 409,
  inactive: 409,
  outdated: 410,
  tooLarge: 413,
  tooMany: 429,
  full: 507,
};

/** An expected refusal, answered as `{ "error": code }`. */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  /** Seconds, for `tooMany`. */
  readonly retryAfter: number | undefined;

  constructor(code: ErrorCode, retryAfter?: number) {
    super(code);
    this.code = code;
    this.status = STATUS[code];
    this.retryAfter = retryAfter;
  }
}

/** The disk or the database file cannot grow any more. */
export function isDiskFull(error: unknown): boolean {
  const { code, errcode } = Object(error) as { code?: unknown; errcode?: unknown };
  return code === 'ENOSPC' || code === 'EDQUOT' || (code === 'ERR_SQLITE_ERROR' && errcode === 13);
}

/**
 * What the log may show of an unexpected error: class, codes and the place in our code. Never the
 * message, as those of the file system and JSON.parse contain hashes or user data.
 */
export function describeError(error: unknown): string {
  if (!(error instanceof Error)) return 'unknown error';
  const { code, errcode } = error as { code?: unknown; errcode?: unknown };
  const place = /\/src\/([a-z]+\.ts:\d+)/.exec(error.stack?.split('\n    at ').slice(1).join('\n') ?? '')?.[1];
  return [error.name, code, errcode, place && `at ${place}`].filter((part) => part !== undefined).join(' ');
}
