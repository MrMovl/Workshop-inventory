import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect as openSocket, type Socket } from 'node:net';
import { test } from 'node:test';
import { readConfig } from '../src/config.ts';
import { describeError } from '../src/errors.ts';
import { clientKey, RateLimiter, Slots } from '../src/limits.ts';
import { sha256 } from '../src/secrets.ts';
import { jpeg, startService, type Service } from './helper.ts';

const MINUTE = 60_000;

test('the limiter refills evenly and forgets the oldest', () => {
  const limiter = new RateLimiter(2, 60_000);
  assert.deepEqual([limiter.take('a', 0), limiter.take('a', 0), limiter.take('a', 0)], [0, 0, 30]);
  assert.equal(limiter.take('b', 0), 0);
  assert.equal(limiter.take('a', 15_000), 15);
  assert.equal(limiter.take('a', 30_000), 0);
  assert.equal(limiter.take('a', 0), 30);
  for (let i = 0; i < 20_000; i++) limiter.take(i, 0);
  assert.equal(limiter.size, 10_000);
});

test('slots are limited in all and per device', () => {
  const slots = new Slots(3, 2);
  const free = slots.take(1);
  assert.ok(free && slots.take(1));
  assert.equal(slots.take(1), undefined);
  assert.ok(slots.take(2));
  assert.equal(slots.take(3), undefined);
  free();
  assert.ok(slots.take(3));
});

test('an address is one IPv4 address or one IPv6 network', () => {
  assert.equal(clientKey('192.0.2.1'), '192.0.2.1');
  assert.equal(clientKey('::ffff:192.0.2.1'), '192.0.2.1');
  assert.equal(clientKey('2001:db8:0:1::5'), clientKey('2001:DB8:0:1:a:b:c:d'));
  assert.equal(clientKey('2001:db8::1'), '2001:db8:0:0');
  assert.notEqual(clientKey('2001:db8:0:1::5'), clientKey('2001:db8:0:2::5'));
  for (const bad of [undefined, '', 'x', '192.0.2.1, 192.0.2.2']) assert.equal(clientKey(bad), 'unknown');
});

test('connect is limited per address, good codes included', async (t) => {
  const service = await startService(t);
  const { code } = await service.space();
  for (let i = 0; i < 10; i++) await service.connect('wrong', '192.0.2.1');
  const refused = await service.connect(code, '192.0.2.1');
  assert.deepEqual([refused.status, refused.body], [429, { error: 'tooMany' }]);
  assert.equal(refused.headers.get('retry-after'), '90');
  assert.equal((await service.connect(code, '192.0.2.2')).status, 201);
  // Only X-Real-IP counts, others can be made up by the client.
  const headers = { 'X-Real-IP': '192.0.2.1', 'X-Forwarded-For': '192.0.2.3' };
  assert.equal((await service.call('POST', '/api/v1/connect', { headers, body: '{}' })).status, 429);
  service.clock.now += 2 * MINUTE;
  assert.equal((await service.connect(code, '192.0.2.1')).status, 201);
});

test('connect is limited for all together', async (t) => {
  const service = await startService(t);
  const answers = [];
  for (let i = 0; i < 201; i++) answers.push((await service.connect('wrong', `198.51.100.${i}`)).status);
  assert.deepEqual([answers[199], answers[200]], [403, 429]);
});

test('requests are limited per device', async (t) => {
  const service = await startService(t);
  const { active, code } = await service.space();
  const other = await service.device(code);
  const answers: number[] = [];
  // One was used to activate.
  for (let i = 0; i < 30; i++) {
    answers.push(...(await Promise.all(Array.from({ length: 100 }, () => active.missing()))).map(({ status }) => status));
  }
  assert.equal(answers.filter((status) => status === 200).length, 2999);
  const refused = await active.status();
  assert.deepEqual([refused.status, refused.headers.get('retry-after')], [429, '1']);
  assert.equal((await other.status()).status, 200);
});

test('a body without a length is cut off at the limit', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const socket = await photoRequest(service, active.token, 'Transfer-Encoding: chunked');
  const chunk = Buffer.concat([Buffer.from('10000\r\n'), Buffer.alloc(0x10000), Buffer.from('\r\n')]);
  for (let i = 0; i < 10; i++) socket.write(chunk);
  socket.write('0\r\n\r\n');
  assert.match(await firstLine(socket), /^HTTP\/1.1 413 /);
});

test('a body that never ends is not read for ever', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const socket = await photoRequest(service, active.token, 'Transfer-Encoding: chunked');
  const chunk = Buffer.concat([Buffer.from('10000\r\n'), Buffer.alloc(0x10000), Buffer.from('\r\n')]);
  const closed = once(socket, 'close');
  const answer = firstLine(socket);
  const timer = setInterval(() => socket.write(chunk), 1);
  t.after(() => clearInterval(timer));
  socket.on('error', () => undefined);
  assert.match(await answer, /^HTTP\/1.1 413 /);
  await closed;
});

test('a huge length is refused at once', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const socket = await photoRequest(service, active.token, 'Content-Length: 900000000');
  assert.match(await firstLine(socket), /^HTTP\/1.1 413 /);
});

test('only so many bodies at a time, and a broken upload frees its place', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const open = [];
  for (let i = 0; i < 8; i++) {
    const arrived = once(service.app.server, 'request');
    open.push(await photoRequest(service, active.token, 'Content-Length: 1000'));
    await arrived;
  }
  const refused = await active.put(jpeg());
  assert.deepEqual([refused.body, refused.headers.get('retry-after')], [{ error: 'tooMany' }, '1']);
  for (const socket of open) socket.destroy();
  await until(async () => (await active.put(jpeg())).status === 204);
});

test('a device replaced during an upload does not get it in', async (t) => {
  const service = await startService(t);
  const { active, code } = await service.space();
  const other = await service.device(code);
  const photo = jpeg('slow', 1000);
  const socket = await photoRequest(service, active.token, 'Content-Length: 1000', sha256(photo));
  socket.write(photo.subarray(0, 500));
  await other.activate(0);
  socket.write(photo.subarray(500));
  assert.match(await firstLine(socket), /^HTTP\/1.1 409 /);
  assert.equal((await other.photo(sha256(photo))).status, 404);
});

test('unexpected errors are logged without user data', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const log = t.mock.method(console, 'error', () => undefined);
  const photo = jpeg();
  t.mock.method(service.store, 'transaction', () => {
    throw Object.assign(new TypeError(`secret ${sha256(photo)}`), { code: 'EACCES' });
  });
  const answer = await active.put(photo);
  assert.deepEqual([answer.status, answer.body], [500, { error: 'internal' }]);
  assert.equal(log.mock.callCount(), 1);
  assert.match(
    String(log.mock.calls[0]!.arguments[0]),
    /^PUT \/api\/v1\/photos\/<hash> 500 TypeError EACCES at photos\.ts:\d+$/,
  );

  t.mock.method(service.store, 'transaction', () => {
    throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
  });
  assert.equal((await active.put(photo)).status, 507);
  assert.equal(describeError('secret'), 'unknown error');
});

test('configuration has defaults and refuses nonsense', () => {
  const GB = 1024 ** 3;
  assert.deepEqual(readConfig({}), { port: 3000, dataDir: '/data', quota: GB, minFree: GB });
  assert.equal(readConfig({ QUOTA_MB: '5' }).quota, 5 * 1024 * 1024);
  for (const env of [{ PORT: 'x' }, { PORT: '70000' }, { QUOTA_MB: '0' }, { MIN_FREE_MB: '-1' }]) {
    assert.throws(() => readConfig(env), /must be a whole number/);
  }
});

/** Sends only the head of an upload. */
async function photoRequest(service: Service, token: string, length: string, hash = 'a'.repeat(64)): Promise<Socket> {
  const socket = openSocket(service.port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(
    `PUT /api/v1/photos/${hash} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer ${token}\r\n${length}\r\n\r\n`,
  );
  return socket;
}

async function firstLine(socket: Socket): Promise<string> {
  const [data] = await once(socket, 'data');
  return String(data).split('\r\n')[0]!;
}

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i++) if (await check()) return;
  assert.fail('It never happened');
}
