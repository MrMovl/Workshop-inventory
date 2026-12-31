import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync } from 'node:fs';
import { connect as openSocket } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { createSpace } from '../src/spaces.ts';
import { Store } from '../src/store.ts';
import { SCHEMA_VERSION } from '../src/db.ts';
import { box, startService, tempDir } from './helper.ts';

const SERVER = join(import.meta.dirname, '../src/server.ts');

async function startProcess(t: TestContext, dataDir: string) {
  const env = { ...process.env, PORT: '0', DATA_DIR: dataDir, MIN_FREE_MB: '0' };
  const child = spawn(process.execPath, [SERVER], { env });
  t.after(() => child.kill('SIGKILL'));
  let output = '';
  child.stderr.on('data', (data) => (output += data));
  child.stdout.on('data', (data) => (output += data));
  while (!output.includes('\n')) await once(child.stdout, 'data');
  const port = Number(/^Listening on port (\d+)$/m.exec(output)![1]);
  return { child, port, output: () => output };
}

test('SIGTERM lets running requests finish and closes the database', async (t) => {
  const dataDir = tempDir(t);
  const store = new Store({ dataDir, quota: 1e9, minFree: 0 });
  const { code } = createSpace(store, 'Test');
  store.close();

  const { child, port, output } = await startProcess(t, dataDir);
  const body = JSON.stringify({ code });
  // An idle connection must not hold it up.
  await (await fetch(`http://127.0.0.1:${port}/healthz`)).text();
  const socket = openSocket(port, '127.0.0.1');
  socket.write(`POST /api/v1/connect HTTP/1.1\r\nHost: x\r\nContent-Length: ${body.length}\r\n\r\n${body.slice(0, 5)}`);
  await new Promise((resolve) => setTimeout(resolve, 100));

  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  await new Promise((resolve) => setTimeout(resolve, 100));
  await assert.rejects(fetch(`http://127.0.0.1:${port}/healthz`));
  assert.equal(child.exitCode, null);
  socket.write(body.slice(5));
  const [answer] = await once(socket, 'data');
  assert.match(String(answer), /^HTTP\/1.1 201 /);

  assert.deepEqual(await exited, [0, null]);
  assert.deepEqual(readdirSync(dataDir).sort(), ['photos', 'shelfmate.db', 'tmp']);
  // Nothing about the requests in the log.
  assert.equal(output(), `Listening on port ${port}\nStopped\n`);
});

test('wrong configuration stops it with a reason', async () => {
  const child = spawn(process.execPath, [SERVER], { env: { ...process.env, PORT: 'x' } });
  const exited = once(child, 'exit');
  const [message] = await once(child.stderr, 'data');
  assert.equal(String(message), 'PORT must be a whole number from 0 to 65535\n');
  assert.deepEqual(await exited, [1, null]);
});

test('a newer schema is left as it is and still works', async (t) => {
  const dataDir = tempDir(t);
  new Store({ dataDir, quota: 1e9, minFree: 0 }).close();
  const db = new DatabaseSync(join(dataDir, 'shelfmate.db'));
  for (const table of ['spaces', 'devices', 'records', 'history', 'photos']) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN later TEXT NOT NULL DEFAULT ''`);
  }
  db.exec(`CREATE TABLE later (id INTEGER); PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
  db.close();

  const service = await startService(t, { dataDir });
  const { active } = await service.space();
  assert.equal((await active.push(box())).status, 200);
  const version = service.store.get<{ user_version: number }>('PRAGMA user_version')!.user_version;
  assert.equal(version, SCHEMA_VERSION + 1);
});
