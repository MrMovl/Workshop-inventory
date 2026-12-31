// The calls of docs/sync.md. Always the app's own origin, the token only in the header.
import { isSyncError, SyncError, type SyncErrorReason } from './errors';
import { type Change, type ChangesPage, isRecord, isToken, readPage, readStrings, readSummary, type SpaceSummary } from './wire';

/** Below the server's limits, however it counts a MB. */
export const BATCH = { changes: 200, bytes: 900_000 } as const;
export const MAX_SENT_PHOTO = 500_000;
/** Bytes accepted for a photo, whichever way the server counts its 500 KB. */
const MAX_RECEIVED_PHOTO = 512_000;
const PAGE = 200;
const LONGEST_PAUSE = 60 * 60 * 1000;

/** The errors of the service. Any other answer comes from something else, for example the host without the service. */
const ERRORS: Record<number, SyncErrorReason[]> = {
  400: ['invalid'],
  401: ['unauthorized'],
  403: ['badCode'],
  404: ['notFound'],
  409: ['inactive', 'behind'],
  410: ['outdated'],
  429: ['tooMany'],
  507: ['full'],
};

export interface Timeouts {
  json: number;
  /** For photos and for sending records. */
  data: number;
}

export type SyncApi = ReturnType<typeof createApi>;

interface Call {
  token?: string;
  json?: unknown;
  bytes?: { data: ArrayBuffer; type: string };
  signal?: AbortSignal | undefined;
  long?: boolean;
  /** The thing asked for may be missing. Otherwise a 404 means that the service is not there. */
  mayMiss?: boolean;
}

export function createApi(
  fetchFn: typeof fetch = (...args) => fetch(...args),
  { json, data }: Timeouts = { json: 20_000, data: 90_000 },
  /** Called for every answer of the service. */
  onAnswer: () => void = () => undefined,
) {
  /** Reads the answer with `read`, which returns null if it is not what the service sends. */
  async function call<T>(method: string, path: string, status: number, read: (response: Response) => Promise<T | null>, opts: Call = {}): Promise<T> {
    const control = new AbortController();
    const abort = () => control.abort();
    if (opts.signal?.aborted) throw new SyncError('cancelled');
    opts.signal?.addEventListener('abort', abort);
    const timer = setTimeout(abort, opts.long ? data : json);
    try {
      const headers: Record<string, string> = {};
      if (opts.token) headers.Authorization = `Bearer ${opts.token}`;
      if (opts.json !== undefined) headers['Content-Type'] = 'application/json';
      if (opts.bytes) headers['Content-Type'] = opts.bytes.type;
      const init: RequestInit = { method, headers, signal: control.signal, cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' };
      if (opts.json !== undefined) init.body = JSON.stringify(opts.json);
      if (opts.bytes) init.body = opts.bytes.data;
      const response = await fetchFn(`/api/v1${path}`, init);
      if (!response.ok) throw await failure(response, opts.mayMiss);
      const result = response.status === status ? await read(response) : null;
      if (result === null) throw new SyncError('unreachable');
      onAnswer();
      return result;
    } catch (error) {
      if (opts.signal?.aborted) throw new SyncError('cancelled');
      // Not passed on: what the browser says about a failed request is of no use here.
      throw error instanceof SyncError ? error : new SyncError('unreachable');
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', abort);
    }
  }

  const readJson = <T>(read: (body: unknown) => T | null) => async (response: Response): Promise<T | null> =>
    isJson(response) ? read(await response.json()) : null;
  const nothing = async () => true;

  return {
    connect: (code: string, signal?: AbortSignal): Promise<{ token: string; summary: SpaceSummary }> =>
      call('POST', '/connect', 201, readJson((body) => {
        const summary = isRecord(body) && readSummary(body.summary);
        return summary && isRecord(body) && isToken(body.token) ? { token: body.token, summary } : null;
      }), { json: { code }, signal }),

    status: (token: string, signal?: AbortSignal): Promise<{ active: boolean; summary: SpaceSummary }> =>
      call('GET', '/status', 200, readJson((body) => {
        const summary = isRecord(body) && readSummary(body.summary);
        return summary && isRecord(body) && typeof body.active === 'boolean' ? { active: body.active, summary } : null;
      }), { token, signal }),

    changes: (token: string, after: number, signal?: AbortSignal): Promise<ChangesPage> =>
      call('GET', `/changes?after=${after}&limit=${PAGE}`, 200, readJson((body) => readPage(body, after)), { token, signal, long: true }),

    activate: (token: string, seq: number, signal?: AbortSignal): Promise<boolean> =>
      call('POST', '/activate', 200, readJson((body) => (isRecord(body) && body.active === true ? true : null)), { token, json: { seq }, signal }),

    /** Returns the uids of the changes the server ignored, since it has newer ones. */
    send: (token: string, changes: Change[], signal?: AbortSignal): Promise<string[]> =>
      call('POST', '/changes', 200, readJson((body) => (isRecord(body) ? readStrings(body.ignored, 'uid') : null)), { token, json: { changes }, signal, long: true }),

    missingPhotos: (token: string, hashes: string[], signal?: AbortSignal): Promise<string[]> =>
      call('POST', '/photos/missing', 200, readJson((body) => (isRecord(body) ? readStrings(body.missing, 'hash') : null)), { token, json: { hashes }, signal }),

    putPhoto: (token: string, hash: string, photo: { data: ArrayBuffer; type: string }, signal?: AbortSignal): Promise<boolean> =>
      call('PUT', `/photos/${hash}`, 204, nothing, { token, bytes: photo, signal, long: true }),

    getPhoto: (token: string, hash: string, signal?: AbortSignal): Promise<ArrayBuffer> =>
      call('GET', `/photos/${hash}`, 200, async (response) => {
        if (!response.headers.get('Content-Type')?.startsWith('image/')) return null;
        const bytes = await response.arrayBuffer();
        return bytes.byteLength <= MAX_RECEIVED_PHOTO ? bytes : null;
      }, { token, signal, long: true, mayMiss: true }),

    removeDevice: (token: string): Promise<boolean> => call('DELETE', '/device', 204, nothing, { token }),
  };
}

const isJson = (response: Response) => /^application\/json\b/i.test(response.headers.get('Content-Type') ?? '');

async function failure(response: Response, mayMiss = false): Promise<SyncError> {
  // Also from a proxy in front of the service, which answers with HTML.
  if (response.status === 413) return new SyncError('tooLarge');
  const body: unknown = isJson(response) ? await response.json() : null;
  const reason = isRecord(body) ? ERRORS[response.status]?.find((known) => known === body.error) : undefined;
  const seconds = Number(response.headers.get('Retry-After'));
  const known = reason === undefined || (reason === 'notFound' && !mayMiss) ? 'unreachable' : reason;
  return new SyncError(known, seconds > 0 ? Math.min(seconds * 1000, LONGEST_PAUSE) : 0);
}

/**
 * Waits and goes on when the server wants a pause. For the many calls while connecting, where the
 * user would otherwise have to start again; sending has the pauses of the engine.
 */
export async function patiently<T>(signal: AbortSignal, call: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await call();
    } catch (error) {
      if (!isSyncError(error, 'tooMany') || attempt === 5) throw error;
      await sleep(Math.max(error.retryAfter, 1000), signal);
    }
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(new SyncError('cancelled'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });
}
