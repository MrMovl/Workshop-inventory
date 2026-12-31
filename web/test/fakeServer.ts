// A small server in memory that follows docs/sync.md, as a stand-in for fetch.
import { createHash, randomBytes } from 'node:crypto';
import type { Change } from '../src/sync/wire';

export const CODE = 'ABCDEFGHJKMNPQRSTVWX';

interface Call {
  method: string;
  path: string;
  /** The body as sent, if it is JSON. */
  body: any;
}

export class FakeServer {
  /** The latest state of each record. */
  records = new Map<string, Change & { seq: number }>();
  photos = new Map<string, Uint8Array>();
  /** token to active */
  devices = new Map<string, boolean>();
  seq = 0;
  /** How many changes were stored in total, the replaced ones included. */
  stored = 0;
  calls: Call[] = [];
  urls: string[] = [];
  /** Names the server refuses. */
  refuse = new Set<string>();
  refusePhoto = new Set<string>();
  /** Bytes for photos, and records other than deletions of known ones that can be stored. */
  room = { photos: Infinity, changes: Infinity };
  largestBody = 0;
  /** Before a call is handled. Throw to lose the request, return a Response to answer in its place. */
  before: (call: Call) => unknown = () => undefined;
  /** After it is handled. Throw to lose the answer. */
  after: (call: Call) => unknown = () => undefined;

  fetch: typeof fetch = async (input, init = {}) => {
    const url = String(input);
    this.urls.push(url);
    const method = init.method ?? 'GET';
    const path = url.replace('/api/v1', '');
    const text = typeof init.body === 'string' ? init.body : '';
    const call: Call = { method, path, body: text ? JSON.parse(text) : undefined };
    this.calls.push(call);
    const early = await this.before(call);
    if (early instanceof Response) return early;
    if (init.signal?.aborted) throw new DOMException('', 'AbortError');
    this.largestBody = Math.max(this.largestBody, Buffer.byteLength(text));
    const answer = this.handle(call, new Headers(init.headers), init.body);
    await this.after(call);
    if (init.signal?.aborted) throw new DOMException('', 'AbortError');
    return answer;
  };

  count = (method: string, path: string): number => this.calls.filter((call) => call.method === method && call.path.startsWith(path)).length;

  living = () => [...this.records.values()].filter((record) => record.data);

  /** Stores changes as another device would. */
  put(...changes: Change[]): string[] {
    const ignored: string[] = [];
    for (const change of changes) {
      const old = this.records.get(change.uid);
      const updatedAt = Math.min(change.updatedAt, Math.max(Date.now(), (old?.updatedAt ?? 0) + 1));
      if (old && updatedAt < old.updatedAt) {
        ignored.push(change.uid);
        continue;
      }
      if (old && updatedAt === old.updatedAt && JSON.stringify(old.data) === JSON.stringify(change.data)) continue;
      this.records.set(change.uid, { ...change, updatedAt, seq: ++this.seq });
      this.stored++;
    }
    return ignored;
  }

  takeOver(): void {
    for (const token of this.devices.keys()) this.devices.set(token, false);
  }

  private summary() {
    const living = this.living();
    const photos = new Set(living.flatMap(({ data }) => (data && 'photo' in data && data.photo) || []));
    const times = [...this.records.values()].map((record) => record.updatedAt);
    return {
      boxes: living.filter((record) => record.kind === 'box').length,
      items: living.filter((record) => record.kind === 'item').length,
      photos: photos.size,
      seq: this.seq,
      lastChangeAt: times.length ? Math.max(...times) : null,
    };
  }

  private handle({ method, path, body }: Call, headers: Headers, raw: unknown): Response {
    if (path === '/connect') {
      if (body.code !== CODE) return json(403, { error: 'badCode' });
      const token = randomBytes(32).toString('base64url');
      this.devices.set(token, false);
      return json(201, { token, summary: this.summary() });
    }
    const token = headers.get('Authorization')?.replace('Bearer ', '') ?? '';
    const active = this.devices.get(token);
    if (active === undefined) return json(401, { error: 'unauthorized' });
    const [, name, hash = ''] = path.split(/[/?]/);
    if (name === 'status') return json(200, { active, summary: this.summary() });
    if (name === 'device') {
      this.devices.delete(token);
      return new Response(null, { status: 204 });
    }
    if (name === 'changes' && method === 'GET') {
      const query = new URLSearchParams(path.split('?')[1]);
      const after = Number(query.get('after'));
      const all = [...this.records.values()].filter((record) => record.seq > after).sort((a, b) => a.seq - b.seq);
      const changes = all.slice(0, Number(query.get('limit')));
      return json(200, { changes, seq: changes.at(-1)?.seq ?? after, more: all.length > changes.length });
    }
    if (name === 'activate') {
      if (body.seq > this.seq) return json(400, { error: 'invalid' });
      if (body.seq < this.seq) return json(409, { error: 'behind' });
      this.takeOver();
      this.devices.set(token, true);
      return json(200, { active: true });
    }
    if (hash === 'missing') return json(200, { missing: body.hashes.filter((one: string) => !this.photos.has(one)) });
    if (method === 'GET') {
      const photo = this.photos.get(hash);
      return photo ? new Response(photo as BodyInit, { headers: { 'Content-Type': 'image/jpeg' } }) : json(404, { error: 'notFound' });
    }
    if (!active) return json(409, { error: 'inactive' });
    if (name === 'photos') {
      const bytes = new Uint8Array(raw as ArrayBuffer);
      if (bytes.length > 500_000) return json(413, { error: 'tooLarge' });
      if (createHash('sha256').update(bytes).digest('hex') !== hash || this.refusePhoto.has(hash)) return json(400, { error: 'invalid' });
      if (bytes.length > this.room.photos) return json(507, { error: 'full' });
      this.photos.set(hash, bytes);
      return new Response(null, { status: 204 });
    }
    const changes = body.changes as Change[];
    if (changes.length > 200 || JSON.stringify(body).length > 1_000_000) return json(413, { error: 'tooLarge' });
    if (changes.some((change) => change.data && this.refuse.has(change.data.name))) return json(400, { error: 'invalid' });
    const added = changes.filter((change) => change.data || !this.records.has(change.uid)).length;
    if (changes.some((change) => (this.records.get(change.uid)?.kind ?? change.kind) !== change.kind)) return json(400, { error: 'invalid' });
    if (added > this.room.changes) return json(507, { error: 'full' });
    return json(200, { ignored: this.put(...changes), seq: this.seq });
  }
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

export const html = (status = 200) => new Response('<!doctype html><p>ShelfMate', { status, headers: { 'Content-Type': 'text/html' } });
