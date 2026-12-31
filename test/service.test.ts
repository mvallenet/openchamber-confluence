import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { simulator, guide, original, replacement, rich } from './fixtures/confluence.ts';
import { operations } from '../service/operations.ts';

const ctx = { sessionId: 'session', directory: '/project' };
const bearer = 'Bearer local-test-host';
const target = { kind: 'selection', text: 'Restore the previous release.', block: 3 };

async function setup(t: TestContext, context?: string) {
  const sim = await simulator(context);
  const settings = { site: sim.site, pat: sim.token, 'reset-consent': 'false' };
  const dir = mkdtempSync(join(tmpdir(), 'confluence-test-'));
  const callback = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    assert.equal(req.url, '/service/call');
    assert.equal(req.headers.authorization, bearer);
    assert.deepEqual(JSON.parse(data), { method: 'settings.read', input: {} });
    res.end(JSON.stringify({ result: { settings } }));
  });
  callback.listen(0, '127.0.0.1');
  await once(callback, 'listening');
  const callbackUrl = `http://127.0.0.1:${(callback.address() as AddressInfo).port}`;
  let base = '';
  let logs = '';
  let stop = async () => {};
  async function restart() {
    await stop();
    const portServer = createServer().listen(0, '127.0.0.1');
    await once(portServer, 'listening');
    const { port } = portServer.address() as AddressInfo;
    portServer.close();
    base = `http://127.0.0.1:${port}`;
    const child = spawn(process.execPath, ['service/main.js'], { env: {
      HOME: dir, OPENCHAMBER_SERVICE_DATA_DIR: dir, OPENCHAMBER_SERVICE_PORT: String(port),
      OPENCHAMBER_SERVICE_TOKEN: bearer.slice(7), OPENCHAMBER_HOST_CALLBACK_URL: callbackUrl,
    } });
    child.stderr.on('data', chunk => { logs += chunk; });
    child.stdout.on('data', chunk => { logs += chunk; });
    stop = async () => {
      if (child.exitCode !== null) return;
      child.kill();
      await once(child, 'exit');
    };
    for (let i = 0; i < 100; i++) {
      const res = await fetch(base + '/health', { headers: { authorization: bearer } }).catch(() => null);
      if (res?.ok) return;
      if (child.exitCode !== null) break;
      await delay(25);
    }
    assert.fail(`Service did not start: ${logs}`);
  }
  t.after(async () => {
    await stop();
    callback.close();
    await sim.close();
    rmSync(dir, { recursive: true, force: true });
    assert(!logs.includes(sim.token));
  });
  await restart();
  assert.equal((await fetch(base + '/health')).status, 401);
  let connection = '';
  async function call(path: string, input: object = {}, status = 200) {
    const body = JSON.stringify({ connection, ...input });
    const result = await fetch(base + '/' + path, { method: 'POST', headers: { authorization: bearer },
      body: body.length > 64_000 ? Buffer.from(body) : body });
    const raw = await result.text();
    assert(!raw.includes(sim.token));
    assert.equal(result.status, status, `${path}: ${raw.slice(0, 180)}`);
    const data = JSON.parse(raw);
    if (path === 'connect' && data.id) connection = data.id;
    return data;
  }
  const connect = (status = 200) => call('connect', { site: settings.site }, status);
  assert.equal((await connect()).account, sim.faults.account);
  assert(!readFileSync(join(dir, 'connection.json'), 'utf8').includes(sim.token));
  async function request(child = false) {
    const page = await call('page', { id: '10' });
    assert(!page.html.includes('KEEP-HIDDEN'));
    const { requestId } = await call('edit', { ...ctx, snapshot: page.snapshot, target: child ? { kind: 'child' } : target });
    return { ...ctx, messageId: 'msg', proposal: child ? { requestId, storage: rich, title: 'Release checklist' } : { requestId, storage: replacement } };
  }
  async function review(child = false) {
    const reply = await request(child);
    const result = await call('review', reply);
    return { reply, result, approval: { ...ctx, reviewId: result.reviewId } };
  }
  return { sim, settings, call, restart, connect, review, request };
}

test('Deployment guide: discard, publish once, reject replay and refuse a stale proposal', async t => {
  const { sim, call, review } = await setup(t);
  const page = sim.pages.get('10')!;
  const a = await review();
  assert.equal(a.result.before, original);
  assert.equal(a.result.after, replacement);
  assert.match(a.result.preview, /<strong>last stable release<\/strong>/);
  assert.match(a.result.preview, /Unsupported macro: team-calendar/);
  await call('discard', a.approval);
  await call('publish', a.approval, 400);
  assert.equal(page.version, 12);
  assert.equal(sim.writes().length, 0);
  const b = await review();
  await call('publish', { ...b.approval, storage: '<p>Injected</p>' }, 400);
  const answer = await call('publish', b.approval);
  assert.equal(answer.page.version, 13);
  assert.equal(page.storage, guide.replace(original, replacement));
  assert.equal(sim.writes().length, 1);
  await call('review', b.reply, 400);
  await call('publish', b.approval, 400);
  assert.equal(sim.writes().length, 1);
  sim.reset();
  const c = await review();
  sim.pages.get('10')!.version++;
  await call('publish', c.approval, 409);
  assert.equal(sim.writes().length, 0);
});

test('root deployment, spaces, roots, children, ancestors, title lookup and escaped paginated search', async t => {
  const { call, sim } = await setup(t, '');
  const spaces = await call('spaces');
  assert.equal(spaces.items[0].key, 'OPS');
  assert.equal((await call('spaces', { start: spaces.next })).items[0].key, 'LAB');
  const first = await call('roots', { space: 'OPS' });
  assert.equal(first.items[0].title, 'Deployment guide');
  assert.equal((await call('roots', { space: 'OPS', start: first.next })).items[0].title, 'Service guide');
  assert.equal((await call('children', { parent: '10' })).items[0].id, '12');
  assert.equal((await call('children', { parent: '12' })).items[0].id, '13');
  const page = await call('page', { space: 'OPS', title: 'Health checks' });
  assert.equal(page.url, sim.site + '/pages/viewpage.action?pageId=13');
  assert.deepEqual(page.ancestors.map((a: { id: string }) => a.id), ['10', '12']);
  const found = await call('search', { term: 'guide' });
  assert.equal((await call('search', { term: 'guide', start: found.next })).items[0].id, '11');
  assert.equal((await call('search', { term: 'guide', space: 'LAB' })).items[0].id, '16');
  await call('search', { term: 'a\\" OR type = blogpost "' });
  assert.equal(sim.requests.at(-1)?.query.cql, 'type = page AND text ~ "a\\\\\\" OR type = blogpost \\""');
  await call('page', { id: '../user/current' }, 400);
  await call('roots', { space: '..' }, 400);
  await call('search', { term: 'terms', start: -1 }, 400);
  await call('proxy', { url: sim.site }, 404);
  assert.equal(sim.writes().length, 0);
});

test('space search matches names and keys beyond the first batch and preserves pagination', async t => {
  const { call, sim } = await setup(t);
  const ops = { key: 'OPS', name: 'Operations' };
  const lab = { key: 'LAB', name: 'Lab' };
  assert.deepEqual((await call('spaces', { term: 'laB' })).items, [lab]);
  assert.deepEqual((await call('spaces', { term: 'ops' })).items, [ops]);
  const first = await call('spaces', { term: 'Oper' });
  assert.deepEqual(first, { items: [ops], next: 1 });
  assert.deepEqual(await call('spaces', { term: 'Oper', start: first.next }),
    { items: [{ key: 'EU', name: 'Operations Europe' }], next: null });
  assert.deepEqual((await call('spaces', { term: 'a" OR type = page "' })).items, []);
  await call('spaces', { term: 'x'.repeat(301) }, 400);
  assert.equal(sim.writes().length, 0);
});

test('favorites survive reopening, stay local and belong to one site and account', async t => {
  const { call, connect, restart, sim, settings } = await setup(t);
  const space = { key: 'OPS', name: 'Operations' };
  const page = { id: '10', title: 'Deployment guide' };
  const save = (item: object, saved = true, status = 200) => call('favorite', { item, saved }, status);
  await save(space);
  await save(page);
  await save(page);
  sim.faults.next = 403;
  await save(space, false, 403);
  await save({ ...page, html: 'Private page' }, true, 400);
  await save({ id: '../other', title: 'Bad' }, true, 400);
  await save({ key: '..', name: 'Bad' }, true, 400);
  await restart();
  assert.deepEqual(Object.values((await connect()).favorites), [space, page]);
  const account = sim.faults.account;
  sim.faults.account = 'Sam';
  await save(page, false, 400);
  assert.deepEqual((await connect()).favorites, {});
  sim.faults.account = account;
  const other = await simulator('');
  t.after(() => other.close());
  settings.site = other.site;
  settings.pat = other.token;
  assert.deepEqual((await connect()).favorites, {});
  settings.site = sim.site;
  settings.pat = sim.token;
  assert.deepEqual(Object.values((await connect()).favorites), [space, page]);
  await save(space, false);
  await restart();
  assert.deepEqual(Object.values((await connect()).favorites), [page]);
  sim.pages.delete('10');
  await call('page', { id: page.id }, 404);
  await save(page, false);
  assert.deepEqual((await connect()).favorites, {});
  assert.equal(sim.writes().length, 0);
});

test('authorized image bytes are fetched only by reference, with size, MIME, magic and permission checks', async t => {
  const { call, sim } = await setup(t);
  const { snapshot } = await call('page', { id: '10' });
  const input = { snapshot, key: 0 };
  assert.equal((await call('image', input)).type, 'image/png');
  assert.equal(sim.requests.at(-1)?.path, '/download/attachments/10/pipeline.png');
  await call('image', { ...input, key: -1, url: 'https://other.invalid' }, 400);
  sim.faults.image = 403;
  await call('image', input, 403);
  sim.faults.image = 0;
  sim.faults.imageType = 'image/svg+xml';
  await call('image', input, 400);
  sim.faults.imageType = 'image/png';
  sim.faults.imageBytes = Buffer.from('not a PNG');
  await call('image', input, 400);
  sim.faults.imageBytes = Buffer.alloc(4_000_001);
  await call('image', input, 413);
});

test('connection survives restart, snapshots do not; consent reset and site pin persist', async t => {
  const { call, sim, settings, restart, request, connect } = await setup(t);
  assert.equal((await call('consent')).ask, true);
  await call('consent', { remember: true });
  const reply = await request();
  await restart();
  assert.equal((await connect()).recent[0].id, '10');
  assert.equal((await call('consent')).ask, false);
  assert.match((await call('review', reply, 400)).error, /expired/);
  settings['reset-consent'] = 'true';
  assert.equal((await call('consent')).ask, true);
  settings['reset-consent'] = 'false';
  assert.equal((await call('consent')).ask, true);
  await call('consent', { remember: true });
  const count = sim.requests.length;
  settings.site = sim.site.replace('/confluence', '/other');
  await restart();
  assert.match((await connect(400)).error, /pinned/);
  assert.equal(sim.requests.length, count);
  settings.site = sim.site;
  assert.deepEqual((await connect()).recent, []);
  assert.equal((await call('consent')).ask, true);
});

test('invalid PAT, permission, missing page, rate limit, network error and cross-site redirect are distinct and redacted', async t => {
  const { call, sim, connect, settings } = await setup(t);
  settings.pat = sim.token.slice(0, -1) + (sim.token.endsWith('1') ? '2' : '1');
  assert.match((await connect(401)).error, /Token/);
  settings.pat = sim.token;
  await connect();
  for (const code of [403, 404, 429, 500]) {
    sim.faults.next = code;
    await call('page', { id: '10' }, code);
  }
  const other = await simulator();
  t.after(() => other.close());
  sim.faults.redirect = other.site + '/rest/api/user/current';
  assert.match((await connect(302)).error, /redirected/);
  assert.equal(other.requests.length, 0);
  await sim.close();
  assert.match((await connect(503)).error, /network/);
});

test('refuse wrong session, project, operation, unsupported storage, changed identity and previous approvals', async t => {
  const { call, sim, request } = await setup(t);
  const reply = await request();
  for (const bad of [{ sessionId: 'other' }, { directory: '/elsewhere' }, { messageId: '' }])
    await call('review', { ...reply, ...bad }, 400);
  for (const bad of [{ title: 'Elsewhere' }, { id: '11' }, { parent: '14' }, { storage: '<script>danger</script>' }])
    await call('review', { ...reply, proposal: { ...reply.proposal, ...bad } }, 400);
  const first = await call('review', reply);
  assert.equal((await call('review', reply)).reviewId, first.reviewId);
  const second = await call('review', { ...reply, messageId: 'second' });
  await call('publish', { ...ctx, reviewId: first.reviewId }, 400);
  const approval = { ...ctx, reviewId: second.reviewId };
  await call('publish', { ...approval, sessionId: 'other' }, 400);
  const { requestId } = await call('revise', approval);
  assert.notEqual(requestId, reply.proposal.requestId);
  await call('publish', approval, 400);
  await call('review', reply, 400);
  const fresh = await call('review', { ...reply, proposal: { requestId, storage: '<p>' + 'a'.repeat(70_000) + '</p>' } });
  assert.equal(fresh.after.length, 70_007);
  sim.faults.account = 'Different user';
  await call('publish', { ...ctx, reviewId: fresh.reviewId }, 400);
  assert.equal(sim.writes().length, 0);
});

test('creation validates parent, publishes a rich child and blocks duplicate titles', async t => {
  const { sim, call, review } = await setup(t);
  const edit = await review(true);
  assert.equal(edit.result.create, true);
  assert.equal(edit.result.title, 'Release checklist');
  assert.match(edit.result.preview, /Checklist/);
  assert.equal(sim.writes().length, 0);
  const result = await call('publish', edit.approval);
  assert.equal(result.page.ancestors[0].id, '10');
  assert.equal(sim.pages.get(result.page.id)?.storage, rich);
  assert.equal(sim.writes()[0].method, 'POST');
  await call('publish', (await review(true)).approval, 409);
  assert.equal(sim.writes().length, 1);
  sim.reset();
  const changed = await review(true);
  sim.pages.get('10')!.space = 'LAB';
  await call('publish', changed.approval, 409);
  assert.equal(sim.writes().length, 0);
});

test('unversioned body change, changed destination and concurrent clicks cannot overwrite an unrelated revision', async t => {
  const { sim, call, review } = await setup(t);
  for (const bad of [{ storage: 'changed' }, { parent: '11' }, { title: 'Moved' }]) {
    const r = await review();
    Object.assign(sim.pages.get('10')!, bad);
    await call('publish', r.approval, 409);
    assert.equal(sim.writes().length, 0);
    sim.reset();
  }
  const { approval } = await review();
  const attempts = await Promise.allSettled([call('publish', approval), call('publish', approval)]);
  assert.equal(attempts.filter(a => a.status === 'fulfilled').length, 1);
  assert.equal(sim.writes().length, 1);
});

test('a failed write consumes approval, never retries, and reconciles ambiguous update or create', async t => {
  const { sim, call, review } = await setup(t);
  for (const status of [401, 403, 404, 409, 429, 500]) {
    const { approval } = await review();
    sim.faults.write = status;
    await call('publish', approval, status === 500 ? 502 : status);
    await call('publish', approval, 400);
    assert.equal(sim.writes().length, 1);
    assert.equal(sim.pages.get('10')!.version, 12);
    sim.reset();
  }
  sim.faults.write = 0;
  sim.faults.drop = true;
  const uncertain = await review();
  assert.match((await call('publish', uncertain.approval, 502)).error, /not be confirmed/);
  assert.equal(sim.writes().length, 1);
  sim.faults.drop = false;
  sim.faults.dropAfter = true;
  for (const create of [false, true]) {
    sim.reset();
    const { approval } = await review(create);
    assert.equal((await call('publish', approval)).reconciled, true);
    assert.equal(sim.writes().length, 1);
  }
  sim.reset();
  sim.faults.dropAfter = false;
  sim.faults.malformed = true;
  assert.equal((await call('publish', (await review()).approval)).reconciled, true);
  assert.equal(sim.writes().length, 1);
});

test('a request expires even when the service stays alive', async t => {
  const sim = await simulator();
  const dir = mkdtempSync(join(tmpdir(), 'confluence-expiry-'));
  t.after(async () => { await sim.close(); rmSync(dir, { recursive: true, force: true }); });
  const invoke = operations(dir, async () => ({ site: sim.site, pat: sim.token }));
  const auth = await invoke('/connect', { site: sim.site }) as { id: string };
  const connection = auth.id;
  const page = await invoke('/page', { connection, id: '10' }) as { snapshot: string };
  const request = await invoke('/edit', { connection, ...ctx, snapshot: page.snapshot, target }) as { requestId: string };
  const later = Date.now() + 31 * 60_000;
  t.mock.method(Date, 'now', () => later);
  await assert.rejects(invoke('/review', { ...ctx, connection, messageId: 'message',
    proposal: { requestId: request.requestId, storage: replacement } }), /expired/);
  assert.equal(sim.writes().length, 0);
});
