import assert from 'node:assert/strict';
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { sha256 } from '../src/secrets.ts';
import { jpeg, startService } from './helper.ts';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('png')]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

test('photos come back byte for byte with their real type', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  for (const [bytes, type] of [
    [jpeg(), 'image/jpeg'],
    [PNG, 'image/png'],
    [WEBP, 'image/webp'],
  ] as const) {
    assert.equal((await active.put(bytes)).status, 204);
    assert.equal((await active.put(bytes)).status, 204);
    const answer = await active.photo(sha256(bytes));
    assert.equal(answer.status, 200);
    assert.deepEqual(answer.bytes, bytes);
    assert.equal(answer.headers.get('content-type'), type);
    assert.equal(answer.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(answer.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(answer.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal(statSync(join(service.store.photoDir, sha256(bytes))).mode & 0o777, 0o600);
  }
  assert.deepEqual(readdirSync(service.store.tempDir), []);
});

test('only what is a photo and has the right name is stored', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const refused = [
    await active.put(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    await active.put(Buffer.from('GIF89a......')),
    await active.put(Buffer.alloc(0)),
    await active.put(jpeg('a'), sha256(jpeg('b'))),
    await active.put(jpeg(), sha256(jpeg()).toUpperCase()),
    await active.put(jpeg(), '..%2f..%2fx'),
  ];
  for (const answer of refused) assert.deepEqual([answer.status, answer.body], [400, { error: 'invalid' }]);
  assert.equal((await active.put(jpeg('max', 500 * 1024))).status, 204);
  const large = await active.put(jpeg('large', 500 * 1024 + 1));
  assert.deepEqual([large.status, large.body], [413, { error: 'tooLarge' }]);
  assert.equal(readdirSync(service.store.photoDir).length, 1);
});

test('missing lists what this space lacks', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const [here, lost, never] = [jpeg('here'), jpeg('lost'), sha256('never')];
  await active.put(here);
  await active.put(lost);
  // A file that got lost is asked for again.
  rmSync(join(service.store.photoDir, sha256(lost)));
  const answer = await active.missing(sha256(here), sha256(lost), never, never);
  assert.deepEqual([answer.status, answer.body], [200, { missing: [sha256(lost), never] }]);
  assert.equal((await active.photo(sha256(lost))).status, 404);
  await active.put(lost);
  assert.deepEqual((await active.missing(sha256(lost))).body, { missing: [] });

  assert.equal((await active.missing('x')).status, 400);
  assert.equal((await active.missing(5)).status, 400);
  assert.equal((await active.send('POST', '/photos/missing', {})).status, 400);
  const many = Array.from({ length: 501 }, (_, i) => sha256(String(i)));
  assert.equal((await active.missing(...many.slice(1))).body.missing.length, 500);
  assert.equal((await active.missing(...many)).status, 413);
});

test('a space cannot find out about photos of another', async (t) => {
  const service = await startService(t);
  const one = await service.space('One');
  const two = await service.space('Two');
  const photo = jpeg('secret');
  const hash = sha256(photo);
  await one.active.put(photo);
  const answer = await two.active.photo(hash);
  const unknown = await two.active.photo(sha256('unknown'));
  assert.deepEqual([answer.status, answer.body], [404, { error: 'notFound' }]);
  assert.deepEqual([unknown.status, unknown.body], [404, { error: 'notFound' }]);
  assert.deepEqual((await two.active.missing(hash)).body, { missing: [hash] });
  // The name alone does not give access: the bytes have to be sent and right.
  assert.equal((await two.active.put(jpeg('guess'), hash)).status, 400);
  assert.equal((await two.active.photo(hash)).status, 404);
  assert.equal((await two.active.put(photo)).status, 204);
  assert.deepEqual((await two.active.photo(hash)).bytes, photo);
  assert.equal(service.store.all('SELECT * FROM photos').length, 2);
});

test('sending a photo again repairs a damaged file', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const photo = jpeg();
  await active.put(photo);
  const path = join(service.store.photoDir, sha256(photo));
  writeFileSync(path, 'broken');
  await active.put(photo);
  assert.deepEqual(readFileSync(path), photo);
});

test('photos count towards the quota once per space', async (t) => {
  const service = await startService(t, { quota: 10_000 });
  const one = await service.space('One');
  const two = await service.space('Two');
  assert.equal((await one.active.put(jpeg('a', 6000))).status, 204);
  assert.equal((await one.active.put(jpeg('a', 6000))).status, 204);
  const full = await one.active.put(jpeg('b', 6000));
  assert.deepEqual([full.status, full.body], [507, { error: 'full' }]);
  assert.equal((await one.active.photo(sha256(jpeg('b', 6000)))).status, 404);
  assert.equal((await two.active.put(jpeg('b', 6000))).status, 204);
});

test('photos are refused when the disk is nearly full', async (t) => {
  const service = await startService(t, { minFree: Number.MAX_SAFE_INTEGER });
  const { active } = await service.space();
  assert.equal((await active.put(jpeg())).status, 507);
});

test('photos need the device to be active, reading does not', async (t) => {
  const service = await startService(t);
  const { active, code } = await service.space();
  await active.put(jpeg());
  const other = await service.device(code);
  assert.deepEqual((await other.put(jpeg('new'))).body, { error: 'inactive' });
  assert.equal((await other.photo(sha256(jpeg()))).status, 200);
  assert.equal((await other.missing(sha256(jpeg()))).status, 200);
});
