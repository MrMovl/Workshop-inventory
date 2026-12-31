import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { discardBody, readBody, readJson } from './body.ts';
import { isHash, readChange } from './changes.ts';
import { ApiError, describeError, isDiskFull } from './errors.ts';
import { clientKey, RateLimiter, Slots } from './limits.ts';
import { checkWritable, missingPhotos, openPhoto, savePhoto } from './photos.ts';
import { readChanges, storeChanges, summary } from './records.ts';
import { hashBearer } from './secrets.ts';
import { activate, connect, findDevice, removeDevice, requireActive, type Device } from './spaces.ts';
import type { Store } from './store.ts';

const KB = 1024;
const SECOND = 1000;
const MINUTE = 60 * SECOND;

const MAX_CHANGES = 200;
const MAX_HASHES = 500;
const BODY = { small: KB, hashes: 64 * KB, changes: KB * KB, photo: 500 * KB };

interface Limits {
  connects: RateLimiter;
  requests: RateLimiter;
  bodies: Slots;
}

interface Context {
  store: Store;
  limits: Limits;
  req: IncomingMessage;
  res: ServerResponse;
  /** The part of the path in brackets. */
  param: string;
  query: URLSearchParams;
  /** Set once the token is found to be good. */
  device?: Device;
}

interface Route {
  method: string;
  path: RegExp;
  /** Shown in the log in place of the path. */
  name: string;
  run: (context: Context) => Promise<void> | void;
}

/** A route that needs a device token. */
function withDevice(run: (context: Context, device: Device) => Promise<void> | void): Route['run'] {
  return (context) => {
    const { store, limits, req } = context;
    const hash = hashBearer(req.headers.authorization);
    const device = hash && findDevice(store, hash);
    if (!device) throw new ApiError('unauthorized');
    context.device = device;
    const wait = limits.requests.take(device.id, store.now());
    if (wait) throw new ApiError('tooMany', wait);
    return run(context, device);
  };
}

const ROUTES: Route[] = [
  {
    method: 'GET',
    path: /^\/healthz$/,
    name: '/healthz',
    run: ({ store, res }) => {
      if (store.diskIsLow()) {
        console.error('GET /healthz 503 the disk is nearly full');
        return sendJson(res, 503, { ok: false });
      }
      try {
        store.get('SELECT id FROM spaces LIMIT 1');
        checkWritable(store);
      } catch (error) {
        console.error(`GET /healthz 503 ${describeError(error)}`);
        return sendJson(res, 503, { ok: false });
      }
      sendJson(res, 200, { ok: true });
    },
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/connect$/,
    name: '/api/v1/connect',
    run: async ({ store, limits, req, res }) => {
      // No limit for all together: anyone could use it up and lock everyone out. The codes are too long to guess.
      const wait = limits.connects.take(clientKey(req.headers['x-real-ip']), store.now());
      if (wait) throw new ApiError('tooMany', wait);
      const { code } = await readJson(req, BODY.small);
      if (typeof code !== 'string') throw new ApiError('invalid');
      const { token, spaceId } = connect(store, code);
      sendJson(res, 201, { token, summary: summary(store, spaceId) });
    },
  },
  {
    method: 'GET',
    path: /^\/api\/v1\/status$/,
    name: '/api/v1/status',
    run: withDevice(({ store, res }, { active, spaceId }) => {
      sendJson(res, 200, { active, summary: summary(store, spaceId) });
    }),
  },
  {
    method: 'GET',
    path: /^\/api\/v1\/changes$/,
    name: '/api/v1/changes',
    run: withDevice(({ store, res, query }, { spaceId }) => {
      const after = wholeNumber(query.get('after') ?? '0');
      const limit = wholeNumber(query.get('limit') ?? String(MAX_CHANGES));
      if (limit < 1) throw new ApiError('invalid');
      sendText(res, 200, readChanges(store, spaceId, after, Math.min(limit, MAX_CHANGES)));
    }),
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/changes$/,
    name: '/api/v1/changes',
    run: withDevice(async ({ store, limits, req, res }, device) => {
      const result = await withLargeBody(store, limits, device, async () => {
        const { changes } = await readJson(req, BODY.changes);
        if (!Array.isArray(changes)) throw new ApiError('invalid');
        if (changes.length > MAX_CHANGES) throw new ApiError('tooLarge');
        const checked = changes.map(readChange);
        return store.transaction(() => {
          requireActive(store, device);
          return storeChanges(store, device.spaceId, checked);
        });
      });
      sendJson(res, 200, result);
    }),
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/activate$/,
    name: '/api/v1/activate',
    run: withDevice(async ({ store, req, res }, device) => {
      const { seq } = await readJson(req, BODY.small);
      if (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0) throw new ApiError('invalid');
      activate(store, device, seq);
      sendJson(res, 200, { active: true });
    }),
  },
  {
    method: 'POST',
    path: /^\/api\/v1\/photos\/missing$/,
    name: '/api/v1/photos/missing',
    run: withDevice(async ({ store, req, res }, { spaceId }) => {
      const { hashes } = await readJson(req, BODY.hashes);
      if (!Array.isArray(hashes)) throw new ApiError('invalid');
      if (hashes.length > MAX_HASHES) throw new ApiError('tooLarge');
      if (!hashes.every(isHash)) throw new ApiError('invalid');
      sendJson(res, 200, { missing: missingPhotos(store, spaceId, hashes) });
    }),
  },
  {
    method: 'PUT',
    path: /^\/api\/v1\/photos\/([^/]+)$/,
    name: '/api/v1/photos/<hash>',
    run: withDevice(async ({ store, limits, req, res, param }, device) => {
      if (!isHash(param)) throw new ApiError('invalid');
      await withLargeBody(store, limits, device, async () => {
        await savePhoto(store, device, param, await readBody(req, BODY.photo));
      });
      sendEmpty(res);
    }),
  },
  {
    method: 'GET',
    path: /^\/api\/v1\/photos\/([^/]+)$/,
    name: '/api/v1/photos/<hash>',
    run: withDevice(async ({ store, res, param }, { spaceId }) => {
      const { file, mime, size } = await openPhoto(store, spaceId, param);
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': size,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      });
      await pipeline(file.createReadStream(), res);
    }),
  },
  {
    method: 'DELETE',
    path: /^\/api\/v1\/device$/,
    name: '/api/v1/device',
    run: withDevice(({ store, res }, { id }) => {
      removeDevice(store, id);
      sendEmpty(res);
    }),
  },
];

export interface App {
  server: Server;
  /** Finishes the running requests, those that take longer than `graceMs` are cut off. */
  stop: (graceMs: number) => Promise<void>;
}

export function createApp(store: Store): App {
  const limits: Limits = {
    connects: new RateLimiter(10, 15 * MINUTE),
    // A first sync asks for hundreds of photos in a row.
    requests: new RateLimiter(3000, 2 * MINUTE),
    // 24 bodies of up to 1 MB each.
    bodies: new Slots(24, 8),
  };
  const running = new Set<Promise<void>>();

  const server = createServer(
    {
      headersTimeout: 10 * SECOND,
      // Enough for a photo over a slow mobile connection.
      requestTimeout: 2 * MINUTE,
      connectionsCheckingInterval: 5 * SECOND,
      // Longer than the 2 minutes for which Caddy keeps idle connections, so it never uses one that is closing.
      keepAliveTimeout: 130 * SECOND,
    },
    (req, res) => {
      const request = handle(store, limits, req, res).finally(() => running.delete(request));
      running.add(request);
    },
  );
  // Without any progress in either direction.
  server.setTimeout(MINUTE);
  server.maxConnections = 500;

  return {
    server,
    stop: async (graceMs) => {
      const closed = new Promise<void>((resolve) => server.close(() => resolve()));
      // Connections that were busy at first are idle after their answer.
      const idle = setInterval(() => server.closeIdleConnections(), 100);
      const timer = setTimeout(() => server.closeAllConnections(), graceMs);
      await closed;
      clearInterval(idle);
      clearTimeout(timer);
      await Promise.allSettled(running);
    },
  };
}

/** Never rejects. */
async function handle(store: Store, limits: Limits, req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  const [path = '', query] = (req.url ?? '').split('?', 2);
  let name = 'unknown';
  const context: Context = { store, limits, req, res, param: '', query: new URLSearchParams(query) };
  // Whoever reads the body hears of it too. Without a listener it would end the process.
  req.on('error', () => undefined);
  try {
    const { route, param } = findRoute(req.method, path);
    name = route.name;
    context.param = param;
    await route.run(context);
  } catch (error) {
    // The client is gone.
    if (req.socket.destroyed) return;
    // A photo broke off half way.
    if (res.headersSent) {
      console.error(`${req.method} ${name} ${res.statusCode} ${describeError(error)}`);
      res.destroy();
      return;
    }
    const refusal = error instanceof ApiError ? error : isDiskFull(error) ? new ApiError('full') : undefined;
    if (!(error instanceof ApiError)) {
      console.error(`${req.method} ${name} ${refusal?.status ?? 500} ${describeError(error)}`);
    }
    // Strangers could otherwise use up all connections with bodies that never come.
    const patience = context.device ? 5 * SECOND : SECOND / 4;
    if (!(await discardBody(req, patience))) res.setHeader('Connection', 'close');
    if (refusal?.retryAfter) res.setHeader('Retry-After', refusal.retryAfter);
    sendJson(res, refusal?.status ?? 500, { error: refusal?.code ?? 'internal' });
  }
}

function findRoute(method: string | undefined, path: string): { route: Route; param: string } {
  for (const route of ROUTES) {
    const match = route.method === method && route.path.exec(path);
    if (match) return { route, param: match[1] ?? '' };
  }
  const version = /^\/api\/v(\d+)(\/|$)/.exec(path)?.[1];
  throw new ApiError(version !== undefined && version !== '1' ? 'outdated' : 'notFound');
}

/** Refuses what cannot succeed before the body is read, and limits how many bodies are in memory. */
async function withLargeBody<T>(store: Store, limits: Limits, device: Device, run: () => Promise<T>): Promise<T> {
  if (!device.active) throw new ApiError('inactive');
  if (store.diskIsLow()) throw new ApiError('full');
  const release = limits.bodies.take(device.id);
  if (!release) throw new ApiError('tooMany', 1);
  try {
    return await run();
  } finally {
    release();
  }
}

function wholeNumber(text: string): number {
  const value = Number(text);
  if (!/^\d+$/.test(text) || !Number.isSafeInteger(value)) throw new ApiError('invalid');
  return value;
}

function sendJson(res: ServerResponse, status: number, body: object): void {
  sendText(res, status, JSON.stringify(body));
}

function sendText(res: ServerResponse, status: number, json: string): void {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(json) }).end(json);
}

function sendEmpty(res: ServerResponse): void {
  res.writeHead(204).end();
}
