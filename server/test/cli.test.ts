import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { runCommand } from '../src/cli.ts';
import { sha256 } from '../src/secrets.ts';
import { DAY } from '../src/store.ts';
import { box, deleted, item, jpeg, MB, startService, START, tempDir } from './helper.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');

/** The tool with its own connection to the data of a running service. */
function tool(dataDir: string, now: () => number = Date.now) {
  return async (...args: string[]): Promise<string> => {
    const lines: string[] = [];
    await runCommand(args, { dataDir, quota: 1024 * MB, minFree: 0, now }, (line) => lines.push(line));
    return lines.join('\n');
  };
}

async function setUp(t: TestContext) {
  const service = await startService(t);
  return { service, run: tool(service.dataDir, () => service.clock.now) };
}

const codeIn = (output: string) => /^Code: ([0-9A-Z-]{23})$/m.exec(output)![1]!;

test('create-space, list, new-code, devices and revoke-device', async (t) => {
  const { service, run } = await setUp(t);
  const created = await run('create-space', 'Garage');
  const code = codeIn(created);
  assert.match(created, /^Space 1: Garage$/m);
  const device = await service.device(code);
  await device.activate(0);
  await device.push(box(), item());

  const list = await run('list');
  assert.equal(list, '1  Garage  1 boxes, 1 items, 0 photos, 0.0 MB, last change 2026-01-01T00:00:00Z');

  const next = codeIn(await run('new-code', '1'));
  assert.notEqual(next, code);
  assert.equal((await service.connect(code)).status, 403);
  assert.equal((await service.connect(next)).status, 201);
  assert.equal((await device.push(box())).status, 200);

  const devices = await run('devices', '1');
  assert.match(devices, /^1  active, connected 2026-01-01T00:00:00Z, last seen 2026-01-01T00:00:00Z\n2  inactive, /);
  await run('revoke-device', '1');
  assert.equal((await device.status()).status, 401);
  await assert.rejects(run('revoke-device', '1'), /No such device/);
});

test('mistakes are explained', async (t) => {
  const { run } = await setUp(t);
  for (const args of [[], ['help'], ['list', 'x'], ['create-space'], ['toString']]) {
    await assert.rejects(run(...args), /^Error: Usage/);
  }
  await assert.rejects(run('create-space', ' '), /empty/);
  for (const command of ['new-code', 'devices']) await assert.rejects(run(command, '7'), /No such space/);
  await assert.rejects(run('devices', 'x'), /Not a number/);
  await assert.rejects(run('delete-space', '7', '--yes'), /No such space/);
  await assert.rejects(run('list', '--force'), /Unknown option/);
});

test('delete-space asks first and leaves other spaces alone', async (t) => {
  const { service, run } = await setUp(t);
  const one = await service.space('One');
  const two = await service.space('Two');
  await one.active.put(jpeg('own'));
  await one.active.put(jpeg('shared'));
  await two.active.put(jpeg('shared'));
  await one.active.push(box());
  await assert.rejects(run('delete-space', String(one.id)), /--yes/);
  assert.equal((await one.active.status()).status, 200);
  await run('delete-space', String(one.id), '--yes');
  assert.equal((await one.active.status()).status, 401);
  assert.equal((await service.connect(one.code)).status, 403);
  assert.deepEqual(readdirSync(service.store.photoDir), [sha256(jpeg('shared'))]);
  assert.equal(service.store.all('SELECT * FROM records').length, 0);
  assert.equal((await two.active.photo(sha256(jpeg('shared')))).status, 200);
});

test('restore-space goes back to a time, as new changes', async (t) => {
  const { service, run } = await setUp(t);
  const { active, code, id } = await service.space();
  const { clock } = service;
  const [kept, edited, removed, revived] = [box('Kept'), box('Before'), item('Removed'), item('Revived')];
  await active.push(kept, edited, removed, revived);
  clock.now += DAY;
  await active.push(deleted(revived, clock.now));
  clock.now += DAY;
  const then = new Date(clock.now).toISOString();
  clock.now += DAY;
  const later = box('Later', clock.now);
  await active.push(
    { ...edited, updatedAt: clock.now, data: { ...edited.data, name: 'After' } },
    deleted(removed, clock.now),
    { ...revived, updatedAt: clock.now },
    later,
  );
  await active.push(box('After 2', clock.now, edited.uid));
  clock.now += DAY;

  await assert.rejects(run('restore-space', String(id), then), /--yes/);
  assert.equal(await run('restore-space', String(id), then, '--yes'), 'Changed 4 records. All devices must connect again.');
  assert.equal((await active.push(box())).body.error, 'inactive');

  const reader = await service.device(code);
  const { changes, seq } = (await reader.read()).body;
  const names = Object.fromEntries(changes.map((change: any) => [change.uid, change.data?.name ?? null]));
  assert.deepEqual(names, {
    [kept.uid]: 'Kept',
    [edited.uid]: 'Before',
    [removed.uid]: 'Removed',
    [revived.uid]: null,
    [later.uid]: null,
  });
  assert.equal(seq, 14);
  assert.ok(changes.slice(1).every((change: any) => change.seq > 10 && change.updatedAt === clock.now));

  // The restore can itself be taken back.
  await run('restore-space', String(id), new Date(clock.now - 1).toISOString(), '--yes');
  const again = (await reader.read()).body.changes.map((change: any) => change.data?.name ?? null);
  assert.deepEqual(again.sort(), ['After 2', 'Kept', 'Later', 'Revived', null]);
});

test('restore-space refuses times it cannot reach', async (t) => {
  const { service, run } = await setUp(t);
  const { id } = await service.space();
  const at = (ms: number) => run('restore-space', String(id), new Date(ms).toISOString(), '--yes');
  await assert.rejects(at(START - 1), /did not exist/);
  await assert.rejects(at(START + 1), /future/);
  service.clock.now += 31 * DAY;
  await assert.rejects(at(START), /30 days/);
  await assert.rejects(run('restore-space', String(id), '2026-01-20 10:00', '--yes'), /with its zone/);
  await assert.rejects(run('restore-space', '9', '2026-01-20T10:00Z', '--yes'), /No such space/);
});

test('backup and restore bring everything back', async (t) => {
  const { service, run } = await setUp(t);
  const { active, code } = await service.space();
  const photo = jpeg('one');
  await active.put(photo);
  await active.push(box('Before', START, undefined, sha256(photo)));
  const target = join(tempDir(t), 'backup');
  assert.equal(await run('backup', target), 'Backup done: 1 photos, 1 of them new.');
  assert.deepEqual(readdirSync(target).sort(), ['photos', 'shelfmate.db']);
  assert.equal(statSync(target).mode & 0o777, 0o700);
  for (const file of ['shelfmate.db', `photos/${sha256(photo)}`]) {
    assert.equal(statSync(join(target, file)).mode & 0o777, 0o600);
  }

  await active.put(jpeg('two'));
  assert.equal(await run('backup', target), 'Backup done: 2 photos, 1 of them new.');
  await active.push(box('After the backup'));

  await assert.rejects(run('restore-backup', target), /not empty/);
  const dataDir = join(tempDir(t), 'data');
  await tool(dataDir)('restore-backup', target);
  const restored = await startService(t, { dataDir });
  const old = restored.client(active.token);
  // It must not go on writing as if nothing were missing.
  assert.equal((await old.status()).body.active, false);
  const device = await restored.device(code);
  const { changes } = (await device.read()).body;
  assert.deepEqual(changes.map((change: any) => change.data.name), ['Before']);
  assert.deepEqual((await device.photo(sha256(photo))).bytes, photo);
  assert.equal((await device.activate(1)).status, 200);
  assert.equal((await device.push(box())).body.seq, 2);
});

test('backup copes with photos that vanish, and tells of lost ones', async (t) => {
  const { service, run } = await setUp(t);
  const { active } = await service.space();
  await active.put(jpeg('gone'));
  await active.put(jpeg('damaged'));
  await active.put(jpeg('here'));
  const target = tempDir(t);
  await run('backup', target);

  rmSync(join(service.store.photoDir, sha256(jpeg('gone'))));
  writeFileSync(join(service.store.photoDir, sha256(jpeg('damaged'))), 'x');
  const fresh = tempDir(t);
  assert.match(await run('backup', fresh), /^Backup done: 1 photos, 1 of them new\.\nWarning: 2 photos/);
  assert.deepEqual(readdirSync(join(fresh, 'photos')), [sha256(jpeg('here'))]);

  // What no snapshot needs any more leaves the backup too.
  service.store.run('DELETE FROM photos WHERE hash <> ?', sha256(jpeg('here')));
  assert.equal(await run('backup', target), 'Backup done: 1 photos, 0 of them new.');
  assert.deepEqual(readdirSync(join(target, 'photos')), [sha256(jpeg('here'))]);
});

test('backup and restore refuse the wrong folders', async (t) => {
  const { service, run } = await setUp(t);
  for (const dir of ['', 'photos', 'tmp/x']) await assert.rejects(run('backup', join(service.dataDir, dir)), /of its own/);
  const empty = join(tempDir(t), 'empty');
  mkdirSync(empty);
  await assert.rejects(tool(empty)('restore-backup', tempDir(t)), /no backup/);
  assert.deepEqual(readdirSync(empty), []);
  const damaged = tempDir(t);
  writeFileSync(join(damaged, 'shelfmate.db'), 'not a database');
  await assert.rejects(tool(empty)('restore-backup', damaged));
  assert.equal(existsSync(join(empty, 'shelfmate.db')), false);
});

test('works as a command', (t) => {
  const env = { ...process.env, DATA_DIR: join(tempDir(t), 'data') };
  const output = execFileSync(process.execPath, [CLI, 'create-space', 'Büro'], { env, encoding: 'utf8' });
  assert.match(output, /^Space 1: Büro\nCode: /);
  assert.equal(statSync(join(env.DATA_DIR, 'shelfmate.db')).mode & 0o777, 0o600);
  const wrong = spawnSync(process.execPath, [CLI, 'delete-space', '1'], { env, encoding: 'utf8' });
  assert.deepEqual([wrong.status, wrong.stdout], [1, '']);
  assert.match(wrong.stderr, /^This deletes space 1 .* Add --yes to go ahead\.\n$/);
});
