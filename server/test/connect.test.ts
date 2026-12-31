import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import { test } from 'node:test';
import { hashCode, newCode, sha256 } from '../src/secrets.ts';
import { createSpace } from '../src/spaces.ts';
import { box, deleted, item, jpeg, startService, START } from './helper.ts';

test('codes have the documented form and are read leniently', () => {
  const code = newCode();
  assert.match(code, /^([0-9A-HJKMNP-TV-Z]{5}-){3}[0-9A-HJKMNP-TV-Z]{5}$/);
  assert.equal(hashCode('01234-56789-abcde-fghjk'), hashCode(' oL234 56789 \u2014 ABCDEFGHJK '));
  assert.equal(hashCode('i1234-56789-ABCDE-FGHJK'), hashCode('11234-56789-ABCDE-FGHJK'));
  assert.equal(hashCode('U1234-56789-ABCDE-FGHJK'), undefined);
  assert.equal(hashCode('1234'), undefined);
});

test('connect gives a token that reads but does not write', async (t) => {
  const service = await startService(t);
  const { code } = createSpace(service.store, 'Workshop');
  const answer = await service.connect(code.toLowerCase().replaceAll('-', ' '));
  assert.equal(answer.status, 201);
  assert.match(answer.body.token, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(Object.keys(answer.body), ['token', 'summary']);
  assert.deepEqual(answer.body.summary, { boxes: 0, items: 0, photos: 0, seq: 0, lastChangeAt: null });

  const device = service.client(answer.body.token);
  assert.deepEqual((await device.status()).body, { active: false, summary: answer.body.summary });
  const push = await device.push(box());
  assert.deepEqual([push.status, push.body], [409, { error: 'inactive' }]);
});

test('the database has neither the code nor the token', async (t) => {
  const service = await startService(t);
  const { code, active } = await service.space();
  const dump = JSON.stringify([service.store.all('SELECT * FROM spaces'), service.store.all('SELECT * FROM devices')]);
  assert.ok(!dump.includes(code) && !dump.includes(code.replaceAll('-', '')) && !dump.includes(active.token));
});

test('connect refuses wrong codes and malformed bodies', async (t) => {
  const service = await startService(t);
  for (const code of [newCode(), 'nonsense', '']) {
    const answer = await service.connect(code);
    assert.deepEqual([answer.status, answer.body], [403, { error: 'badCode' }]);
  }
  assert.equal((await service.connect(5)).status, 400);
  const headers = { 'X-Real-IP': '10.1.1.1' };
  for (const body of ['', '{', '[]', 'null', new Uint8Array([0x22, 0xff, 0x22])]) {
    const answer = await service.call('POST', '/api/v1/connect', { body, headers });
    assert.deepEqual([answer.status, answer.body], [400, { error: 'invalid' }]);
  }
  const long = await service.call('POST', '/api/v1/connect', { body: ' '.repeat(2000), headers });
  assert.deepEqual([long.status, long.body], [413, { error: 'tooLarge' }]);
});

test('every device call needs a known token', async (t) => {
  const service = await startService(t);
  const calls = [
    ['GET', '/status'],
    ['GET', '/changes'],
    ['POST', '/activate'],
    ['POST', '/changes'],
    ['POST', '/photos/missing'],
    ['PUT', `/photos/${'a'.repeat(64)}`],
    ['GET', `/photos/${'a'.repeat(64)}`],
    ['DELETE', '/device'],
  ] as const;
  for (const [method, path] of calls) {
    for (const headers of [{}, { Authorization: 'Bearer x' }, { Authorization: `Bearer ${'A'.repeat(43)}` }]) {
      const init = method === 'GET' ? { headers } : { headers, body: '{}' };
      const answer = await service.call(method, `/api/v1${path}`, init);
      assert.deepEqual([answer.status, answer.body], [401, { error: 'unauthorized' }], `${method} ${path}`);
    }
  }
});

test('a disconnected device is out, others stay', async (t) => {
  const service = await startService(t);
  const { code, active } = await service.space();
  const other = await service.device(code);
  const answer = await active.disconnect();
  assert.deepEqual([answer.status, answer.bytes.length], [204, 0]);
  assert.equal((await active.status()).status, 401);
  assert.equal((await other.status()).status, 200);
});

test('activate makes one device the only one that writes', async (t) => {
  const service = await startService(t);
  const { code, active: first } = await service.space();
  await first.push(box('A'), box('B'));
  const second = await service.device(code);

  const behind = await second.activate(1);
  assert.deepEqual([behind.status, behind.body], [409, { error: 'behind' }]);
  assert.equal((await first.status()).body.active, true);
  for (const seq of [3, -1, 1.5, '2', null]) assert.equal((await second.activate(seq)).status, 400);

  const done = await second.activate(2);
  assert.deepEqual([done.status, done.body], [200, { active: true }]);
  assert.equal((await second.activate(2)).status, 200);
  assert.equal((await first.status()).body.active, false);
  assert.equal((await first.push(box())).body.error, 'inactive');
  assert.equal((await first.put(jpeg())).body.error, 'inactive');
  assert.equal((await first.read()).status, 200);
  assert.equal((await second.push(box())).status, 200);
});

test('the summary counts living records and the photos they show', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const photo = jpeg();
  await active.put(photo);
  await active.put(jpeg('unused'));
  const gone = item();
  await active.push(box('A', START, undefined, sha256(photo)), item('B', START, undefined, sha256(photo)), gone);
  service.clock.now += 5000;
  await active.push(deleted(gone, service.clock.now));
  assert.deepEqual((await active.status()).body.summary, {
    boxes: 1,
    items: 1,
    photos: 1,
    seq: 4,
    lastChangeAt: START + 5000,
  });
});

test('old inactive devices make room, the active one stays', async (t) => {
  const service = await startService(t);
  const { code, active } = await service.space();
  const first = await service.device(code);
  for (let i = 0; i < 20; i++) await service.device(code);
  assert.equal((await first.status()).status, 401);
  assert.equal((await active.status()).status, 200);
});

test('spaces do not see each other', async (t) => {
  const service = await startService(t);
  const one = await service.space('One');
  const two = await service.space('Two');
  const shared = box('Mine');
  await one.active.push(shared);
  assert.deepEqual((await two.active.read()).body, { changes: [], seq: 0, more: false });
  assert.equal((await two.active.push({ ...shared, data: { ...shared.data, name: 'Other' } })).body.seq, 1);
  assert.equal((await one.active.read()).body.changes[0].data.name, 'Mine');
  // Activating in one space leaves the other alone.
  await (await service.device(two.code)).activate(1);
  assert.equal((await one.active.status()).body.active, true);
});

test('unknown paths and versions', async (t) => {
  const service = await startService(t);
  for (const path of ['/', '/api', '/api/v1', '/api/v1/', '/api/v1/connect/', '/api/v1/changes%00', '/healthz/x']) {
    const answer = await service.call('GET', path);
    assert.deepEqual([answer.status, answer.body], [404, { error: 'notFound' }], path);
  }
  assert.equal((await service.call('PATCH', '/api/v1/changes')).status, 404);
  for (const path of ['/api/v0/status', '/api/v2/connect', '/api/v17']) {
    const answer = await service.call('POST', path, { body: '{}' });
    assert.deepEqual([answer.status, answer.body], [410, { error: 'outdated' }], path);
  }
});

test('answers are neither cached nor sniffed', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  for (const answer of [await active.status(), await service.call('GET', '/x'), await active.disconnect()]) {
    assert.equal(answer.headers.get('cache-control'), 'no-store');
    assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('healthz tells whether data can be written', async (t) => {
  const service = await startService(t);
  const good = await service.call('GET', '/healthz');
  assert.deepEqual([good.status, good.body], [200, { ok: true }]);
  t.mock.method(console, 'error', () => undefined);
  rmSync(service.store.tempDir, { recursive: true });
  assert.equal((await service.call('GET', '/healthz')).status, 503);
});

test('healthz reports a disk that is too full for writes', async (t) => {
  t.mock.method(console, 'error', () => undefined);
  const service = await startService(t, { minFree: Number.MAX_SAFE_INTEGER });
  const answer = await service.call('GET', '/healthz');
  assert.deepEqual([answer.status, answer.body], [503, { ok: false }]);
});
