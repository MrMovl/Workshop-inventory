// Against the real service in ../server. Skipped where that folder is missing or Node is too old for it.
import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createBox, createCategory, createItem, deleteBox, deleteCategory, updateBox } from '../src/storage';
import { formatCode, parseCode } from '../src/sync/code';
import { createSyncEngine } from '../src/sync/engine';
import { newDb, photo, PNG } from './helpers';
import { content, reaches } from './syncHelpers';

const folder = fileURLToPath(new URL('../../server/src/', import.meta.url));
const canRun = existsSync(join(folder, 'server.ts')) && Number(process.versions.node.split('.')[0]) >= 26;

describe.skipIf(!canRun)('with the real service', () => {
  let service: ChildProcess;
  let origin = '';
  let dataDir = '';
  const env = () => ({ ...process.env, NODE_OPTIONS: '', DATA_DIR: dataDir, PORT: '0', MIN_FREE_MB: '0' });

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'shelfmate-sync-'));
    service = spawn(process.execPath, [join(folder, 'server.ts')], { env: env(), stdio: ['ignore', 'pipe', 'inherit'] });
    origin = await new Promise<string>((resolve, reject) => {
      service.once('exit', () => reject(new Error('The service does not start')));
      service.stdout!.on('data', (text: Buffer) => {
        const port = /port (\d+)/.exec(String(text))?.[1];
        if (port) resolve(`http://127.0.0.1:${port}`);
      });
    });
  });

  afterAll(async () => {
    const ended = new Promise((resolve) => service.once('exit', resolve));
    service.kill();
    await ended;
    rmSync(dataDir, { recursive: true, force: true });
  });

  it('backs up one device, moves to another and back', async () => {
    const printed = execFileSync(process.execPath, [join(folder, 'cli.ts'), 'create-space', 'Test'], { env: env(), encoding: 'utf8' });
    const code = /\b(?:[0-9A-Z]{5}-){3}[0-9A-Z]{5}\b/.exec(printed)![0];
    expect(formatCode(parseCode(code)!)).toBe(code);
    const start = (db = newDb()) => {
      const engine = createSyncEngine({ db, fetch: (path, init) => fetch(`${origin}${String(path)}`, init), delays: { change: 5, retry: [50] } });
      engine.start();
      return { db, engine };
    };
    const a = start();
    const b = start();
    try {
      const category = await createCategory(a.db, { name: 'Screws', color: '#c8553d' });
      const box = await createBox(a.db, { name: 'Box ½ 🔩', description: 'a\nb', categoryId: category, photo: photo([1, 2]) });
      for (let i = 0; i < 230; i++) await createItem(a.db, { boxId: box, name: `item ${i}`, amount: i + 1, photo: i % 50 ? null : photo([i], PNG) });
      const gone = await createBox(a.db, { name: 'gone' });
      expect(await a.engine.connect(code).then((session) => session.finish())).toMatchObject({ source: 'device' });
      await reaches(a.engine, 'upToDate');
      await deleteBox(a.db, gone);
      await deleteCategory(a.db, category);
      await a.engine.syncNow();
      await reaches(a.engine, 'upToDate');

      const session = await b.engine.connect(code);
      expect(session).toMatchObject({ situation: 'deviceEmpty', space: { boxes: 1, items: 230, photos: 6 } });
      expect((await session.finish()).skipped).toEqual({ items: 0, unreadable: 0, photos: 0 });
      await reaches(b.engine, 'upToDate');
      expect(await content(b.db)).toEqual(await content(a.db));
      await updateBox(b.db, (await b.db.boxes.toArray())[0]!.id, { name: 'renamed', photo: photo([3]) });
      await b.engine.syncNow();

      await createBox(a.db, { name: 'too late' });
      await reaches(a.engine, 'takenOver');
      const back = await a.engine.connect(code);
      expect(back.situation).toBe('bothHaveData');
      await back.finish({ replaceDevice: true });
      await reaches(a.engine, 'upToDate');
      expect(await content(a.db)).toEqual(await content(b.db));
      expect(await a.engine.disconnect()).toBe(true);
    } finally {
      await Promise.all([a.engine.stop(), b.engine.stop()]);
    }
  }, 20_000);
});
