import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createApp } from '../src/app.ts';
import { sha256 } from '../src/secrets.ts';
import { createSpace } from '../src/spaces.ts';
import { Store, type StoreOptions } from '../src/store.ts';

export const START = Date.UTC(2026, 0, 1);
export const MB = 1024 * 1024;

export function tempDir(t: TestContext): string {
  const dir = mkdtempSync(join(tmpdir(), 'shelfmate-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

export interface Answer {
  status: number;
  headers: Headers;
  /** Parsed JSON. Tests look into it directly. */
  body: any;
  bytes: Buffer;
}

/** A running service on a free port with a clock that only moves by hand. */
export async function startService(t: TestContext, options: Partial<StoreOptions> = {}) {
  const clock = { now: START };
  const dataDir = options.dataDir ?? tempDir(t);
  const store = new Store({ quota: 1024 * MB, minFree: 0, now: () => clock.now, ...options, dataDir });
  const app = createApp(store);
  await new Promise<void>((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await app.stop(0);
    store.close();
  });
  const { port } = app.server.address() as AddressInfo;

  async function call(method: string, path: string, init: RequestInit = {}): Promise<Answer> {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, ...init });
    const bytes = Buffer.from(await res.arrayBuffer());
    const isJson = res.headers.get('content-type') === 'application/json';
    return { status: res.status, headers: res.headers, bytes, body: isJson ? JSON.parse(bytes.toString()) : undefined };
  }

  /** Every device comes from an address of its own, unless the limits are what is tested. */
  let address = 0;
  function connect(code: unknown, ip = `10.0.${address >> 8}.${address++ & 255}`): Promise<Answer> {
    return call('POST', '/api/v1/connect', { body: JSON.stringify({ code }), headers: { 'X-Real-IP': ip } });
  }

  async function device(code: string) {
    const { body } = await connect(code);
    return client(body.token);
  }

  function client(token: string) {
    const headers = { Authorization: `Bearer ${token}` };
    const send = (method: string, path: string, body?: unknown) =>
      call(method, `/api/v1${path}`, { headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return {
      token,
      status: () => send('GET', '/status'),
      read: (query = '') => send('GET', `/changes${query}`),
      push: (...changes: unknown[]) => send('POST', '/changes', { changes }),
      activate: (seq: unknown) => send('POST', '/activate', { seq }),
      missing: (...hashes: unknown[]) => send('POST', '/photos/missing', { hashes }),
      put: (bytes: Buffer, hash = sha256(bytes)) =>
        call('PUT', `/api/v1/photos/${hash}`, { headers, body: new Uint8Array(bytes) }),
      photo: (hash: string) => send('GET', `/photos/${hash}`),
      disconnect: () => send('DELETE', '/device'),
      send,
    };
  }

  /** A new space with one active device. */
  async function space(name = 'Test') {
    const { id, code } = createSpace(store, name);
    const active = await device(code);
    await active.activate(0);
    return { id, code, active };
  }

  return { store, app, clock, dataDir, port, call, connect, device, client, space };
}

export type Service = Awaited<ReturnType<typeof startService>>;

export function category(name = 'Tools', updatedAt = START, uid: string = randomUUID()) {
  const data = { name, color: '#A1b2C3', createdAt: '2026-01-01 10:00:00' };
  return { kind: 'category', uid, updatedAt, data };
}

export function box(name = 'Box', updatedAt = START, uid: string = randomUUID(), photo: string | null = null) {
  const data = { name, description: '', category: null as string | null, photo, createdAt: '2026-01-01 10:00:00' };
  return { kind: 'box', uid, updatedAt, data };
}

export function item(name = 'Item', updatedAt = START, uid: string = randomUUID(), photo: string | null = null) {
  const data = { box: randomUUID(), name, description: '', photo, amount: 1, createdAt: '2026-01-01 10:00:00' };
  return { kind: 'item', uid, updatedAt, data };
}

export function deleted(change: { kind: string; uid: string }, updatedAt = START) {
  return { kind: change.kind, uid: change.uid, updatedAt, data: null };
}

/** Bytes that begin like a JPEG and differ by `text`. */
export function jpeg(text = 'photo', size = 0): Buffer {
  const head = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(text)]);
  return Buffer.concat([head, Buffer.alloc(Math.max(0, size - head.length))]);
}
