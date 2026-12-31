import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { box, category, deleted, item, startService, START } from './helper.ts';

const HOUR = 60 * 60 * 1000;

test('changes come back in order, as they were sent', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const sent = [category('Größe 📦'), box('Box "1"\n\u0000'), item()];
  const answer = await active.push(...sent);
  assert.deepEqual([answer.status, answer.body], [200, { seq: 3, ignored: [] }]);
  const read = await active.read();
  assert.deepEqual(read.body, { changes: sent.map((change, i) => ({ ...change, seq: i + 1 })), seq: 3, more: false });
  assert.deepEqual((await active.push()).body, { seq: 3, ignored: [] });
});

test('only the latest state of a record is read, deletions included', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const [a, b] = [box('A'), box('B')];
  await active.push(a, b);
  await active.push({ ...a, updatedAt: START, data: { ...a.data, name: 'A2' } }, deleted(b));
  const { changes } = (await active.read()).body;
  assert.deepEqual(
    changes.map((change: any) => [change.seq, change.uid, change.data?.name]),
    [
      [3, a.uid, 'A2'],
      [4, b.uid, undefined],
    ],
  );
  assert.equal(changes[1].data, null);
  assert.equal((await active.read('?after=3')).body.changes.length, 1);
});

test('the later change wins, the earlier is ignored', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const uid = randomUUID();
  await active.push(box('New', START - 10, uid));
  const late = await active.push(box('Old', START - 11, uid), box('Other'));
  assert.deepEqual(late.body, { seq: 2, ignored: [uid] });
  assert.deepEqual((await active.push(box('Same time', START - 10, uid))).body, { seq: 3, ignored: [] });
  assert.equal((await active.read('?after=2')).body.changes[0].data.name, 'Same time');
});

test('a clock that is ahead does not win for ever', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const uid = randomUUID();
  const updatedAt = async () => (await active.read()).body.changes[0].updatedAt;
  await active.push(box('1', START + HOUR, uid));
  assert.equal(await updatedAt(), START);
  // Lowered to the server's time, but above what is stored.
  await active.push(box('2', START + HOUR, uid));
  assert.equal(await updatedAt(), START + 1);
  // A value just ahead is not raised, so it can lose.
  await active.push(box('3', START + HOUR, uid));
  assert.equal(await updatedAt(), START + 2);
  assert.deepEqual((await active.push(box('4', START + 1, uid))).body.ignored, [uid]);
  service.clock.now += 10;
  await active.push(box('5', START + 5, uid));
  assert.equal(await updatedAt(), START + 5);
});

test('sending again makes no new history', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const history = () => service.store.get<{ n: number }>('SELECT count(*) AS n FROM history')!.n;
  const change = box();
  const ahead = box('Ahead', START + HOUR);
  await active.push(change, ahead);
  assert.deepEqual((await active.push(change)).body, { seq: 2, ignored: [] });
  service.clock.now += 1000;
  assert.deepEqual((await active.push(ahead)).body, { seq: 3, ignored: [] });
  assert.equal(history(), 0);
  // The same fields in another order are the same data.
  const reordered = { ...change, data: Object.fromEntries(Object.entries(change.data).reverse()) };
  assert.equal((await active.push(reordered)).body.seq, 3);
  await active.push(deleted(change));
  await active.push(deleted(change));
  assert.equal(history(), 1);
});

test('one bad change refuses all', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const good = item();
  const data = good.data;
  const bad: unknown[] = [
    null,
    [],
    { ...good, extra: 1 },
    { ...good, kind: 'shelf' },
    { ...good, uid: good.uid.toUpperCase() },
    { ...good, uid: 'x' },
    { ...good, updatedAt: 1.5 },
    { ...good, updatedAt: -1 },
    { ...good, updatedAt: '1' },
    { kind: good.kind, uid: good.uid, updatedAt: START },
    { ...good, data: { ...data, extra: 1 } },
    { ...good, data: { ...data, name: undefined } },
    { ...good, data: { ...data, name: '' } },
    { ...good, data: { ...data, name: 'x'.repeat(1001) } },
    { ...good, data: { ...data, description: 'x'.repeat(20_001) } },
    { ...good, data: { ...data, description: null } },
    { ...good, data: { ...data, amount: 0 } },
    { ...good, data: { ...data, amount: 1.5 } },
    { ...good, data: { ...data, box: null } },
    { ...good, data: { ...data, photo: 'x' } },
    { ...good, data: { ...data, createdAt: '2026-01-01T10:00:00' } },
    { ...good, data: { ...data, createdAt: '2026-02-30 10:00:00' } },
    { ...category(), data: { ...category().data, color: 'red' } },
    { ...box(), data: { ...box().data, category: 'x' } },
  ];
  for (const change of bad) {
    const answer = await active.push(box(), change);
    assert.deepEqual([answer.status, answer.body], [400, { error: 'invalid' }], JSON.stringify(change)?.slice(0, 200));
  }
  assert.equal((await active.send('POST', '/changes', { changes: {} })).status, 400);
  // Also when it shows only while storing: a uid keeps its kind.
  assert.equal((await active.push(good)).body.seq, 1);
  assert.equal((await active.push(box(), { ...box(), uid: good.uid })).status, 400);
  assert.equal((await active.status()).body.summary.seq, 1);
});

test('limits as documented', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  const many = Array.from({ length: 200 }, () => box());
  assert.equal((await active.push(...many)).status, 200);
  assert.equal((await active.push(...many, box())).status, 413);
  const longest = item('x'.repeat(1000));
  longest.data.description = '€'.repeat(20_000);
  assert.equal((await active.push(longest)).status, 200);
  assert.equal((await active.push(...Array.from({ length: 20 }, () => ({ ...longest, uid: randomUUID() })))).status, 413);
});

test('pages stay complete while records change', async (t) => {
  const service = await startService(t);
  const { active, code } = await service.space();
  const boxes = Array.from({ length: 10 }, (_, i) => box(`Box ${i}`));
  await active.push(...boxes);
  const reader = await service.device(code);

  const seen = new Map<string, string>();
  let after = 0;
  let more = true;
  for (let page = 0; more; page++) {
    const { body } = await reader.read(`?after=${after}&limit=4`);
    assert.ok(body.changes.length <= 4);
    for (const change of body.changes) seen.set(change.uid, change.data.name);
    ({ seq: after, more } = body);
    // One that was read, one that was not, and a new one.
    if (page === 0) {
      await active.push({ ...boxes[0], data: { ...boxes[0]!.data, name: 'New 0' } });
      await active.push({ ...boxes[9], data: { ...boxes[9]!.data, name: 'New 9' } }, box('Box 10'));
    }
  }
  assert.equal(after, 13);
  assert.deepEqual([...seen.values()].sort(), [
    ...['Box 1', 'Box 10', 'Box 2', 'Box 3', 'Box 4', 'Box 5', 'Box 6', 'Box 7', 'Box 8'],
    ...['New 0', 'New 9'],
  ]);
  assert.equal((await reader.activate(after)).status, 200);
});

test('a page ends early when the texts are long', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  for (let batch = 0; batch < 2; batch++) {
    const long = Array.from({ length: 30 }, () => box());
    for (const change of long) change.data.description = 'x'.repeat(20_000);
    assert.equal((await active.push(...long)).status, 200);
  }
  const first = await active.read();
  assert.equal(first.body.more, true);
  assert.ok(first.bytes.length < 1.1 * 1024 * 1024);
  const rest = await active.read(`?after=${first.body.seq}`);
  assert.equal(first.body.changes.length + rest.body.changes.length, 60);
  assert.equal(rest.body.more, false);
});

test('reading checks its parameters', async (t) => {
  const service = await startService(t);
  const { active } = await service.space();
  await active.push(box());
  const bad = ['?after=x', '?after=-1', '?after=', '?after=1e3', '?limit=0', '?limit=1.5', `?after=${'9'.repeat(30)}`];
  for (const query of bad) {
    assert.equal((await active.read(query)).status, 400, query);
  }
  assert.equal((await active.read('?limit=5000')).body.changes.length, 1);
  assert.deepEqual((await active.read('?after=9')).body, { changes: [], seq: 9, more: false });
});

test('a full space takes no more, but still deletes', async (t) => {
  const service = await startService(t, { quota: 1000 });
  const { active } = await service.space();
  const first = box();
  assert.equal((await active.push(first)).status, 200);
  const full = await active.push(...Array.from({ length: 5 }, () => box()));
  assert.deepEqual([full.status, full.body], [507, { error: 'full' }]);
  assert.equal((await active.status()).body.summary.seq, 1);
  for (let i = 1; i < 9; i++) await active.push({ ...first, updatedAt: START + i, data: { ...first.data, name: `${i}` } });
  const last = await active.push({ ...first, updatedAt: START + 50 });
  assert.equal(last.status, 507);
  const { status, body } = await active.push(deleted(first, START + 50));
  assert.deepEqual([status, body.ignored], [200, []]);
  assert.equal((await active.status()).body.summary.boxes, 0);
});

test('nothing is taken in when the disk is nearly full', async (t) => {
  const service = await startService(t, { minFree: Number.MAX_SAFE_INTEGER });
  const { active } = await service.space();
  assert.deepEqual((await active.push(box())).body, { error: 'full' });
  assert.equal((await active.read()).status, 200);
});
