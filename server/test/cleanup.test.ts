import assert from 'node:assert/strict';
import { existsSync, readdirSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanUp } from '../src/cleanup.ts';
import { sha256 } from '../src/secrets.ts';
import { DAY } from '../src/store.ts';
import { box, deleted, jpeg, startService, START, type Service } from './helper.ts';

const count = (service: Service, table: string) =>
  service.store.get<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)!.n;

/** Moves the clock day by day, with the daily clean-up. */
async function pass(service: Service, days: number): Promise<void> {
  for (let i = 0; i < days; i++) {
    service.clock.now += DAY;
    await cleanUp(service.store);
  }
}

test('old versions go after 30 days, deletions stay known', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const change = box();
  await active.push(change);
  await active.push(deleted(change));
  await pass(service, 30);
  assert.equal(count(service, 'history'), 1);
  await pass(service, 1);
  assert.equal(count(service, 'history'), 0);
  assert.equal((await active.read()).body.changes[0].data, null);
});

test('many old versions go in one clean-up', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const boxes = Array.from({ length: 200 }, () => box());
  for (let i = 0; i < 12; i++) {
    await active.push(...boxes.map((change) => ({ ...change, data: { ...change.data, name: `${i}` } })));
  }
  assert.equal(count(service, 'history'), 2200);
  service.clock.now += 31 * DAY;
  await cleanUp(service.store);
  assert.equal(count(service, 'history'), 0);
  const { data_bytes, size } = service.store.get<{ data_bytes: number; size: number }>(
    'SELECT data_bytes, (SELECT sum(size) FROM records) AS size FROM spaces',
  )!;
  assert.equal(data_bytes, size);
});

test('a photo stays while a record or old version names it, and 30 days more', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const photo = jpeg();
  const hash = sha256(photo);
  await active.put(photo);
  const change = box('A', START, undefined, hash);
  await active.push(change);
  await pass(service, 100);
  assert.equal((await active.photo(hash)).status, 200);

  await active.push(box('A', service.clock.now, change.uid));
  await pass(service, 60);
  assert.equal((await active.photo(hash)).status, 200);
  await pass(service, 3);
  assert.equal((await active.photo(hash)).status, 404);
  assert.deepEqual(readdirSync(service.store.photoDir), []);
  assert.equal(service.store.get<{ n: number }>('SELECT photo_bytes AS n FROM spaces')!.n, 0);
});

test('a photo never used goes after 30 days, unless it is asked for', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  await active.put(jpeg('unused'));
  await active.put(jpeg('asked'));
  await pass(service, 29);
  assert.deepEqual((await active.missing(sha256(jpeg('asked')))).body, { missing: [] });
  await pass(service, 2);
  assert.deepEqual(readdirSync(service.store.photoDir), [sha256(jpeg('asked'))]);
});

test('a photo named shortly before its 30 days end stays', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  await active.put(jpeg());
  service.clock.now += 40 * DAY;
  await active.push(box('A', START, undefined, sha256(jpeg())));
  await cleanUp(service.store);
  assert.equal((await active.photo(sha256(jpeg()))).status, 200);
});

test('a file goes only when no space has it', async (t) => {
  const service = await startService(t);
  const one = await service.space('One');
  const two = await service.space('Two');
  const hash = sha256(jpeg());
  await one.active.put(jpeg());
  await two.active.put(jpeg());
  await two.active.push(box('A', START, undefined, hash));
  await pass(service, 31);
  assert.equal((await one.active.photo(hash)).status, 404);
  assert.equal((await two.active.photo(hash)).status, 200);
});

test('files left by a crash go', async (t) => {
  const service = await startService(t);
  const { photoDir, tempDir } = service.store;
  const orphan = join(photoDir, sha256('orphan'));
  writeFileSync(orphan, 'x');
  writeFileSync(join(tempDir, 'old'), 'x');
  writeFileSync(join(tempDir, 'new'), 'x');
  utimesSync(join(tempDir, 'old'), new Date(0), new Date(0));
  await cleanUp(service.store);
  assert.equal(existsSync(orphan), false);
  assert.deepEqual(readdirSync(tempDir), ['new']);
});
