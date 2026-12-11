// Read-only fixtures simulate prior production deployments and clean CI builds.
// Run: node --test scripts/test-retain-static-assets.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { archiveStaticAssets, isRetainablePath } from './retain-static-assets.mjs';

const ORIGIN = 'https://dewatermarknow.com';
const HISTORY = '__shipsite/asset-history.json';
const HISTORY_URL = '/' + HISTORY;
const CSS_OLD = '_next/static/chunks/3bykm6cqng5uo.css';
const CSS_NEW = '_next/static/chunks/166ou3_m5wjyc.css';
const JS_OLD = '_next/static/chunks/0ldasset1234.js';
const JS_NEW = '_next/static/chunks/0newasset123.js';
const FONT_OLD = '_next/static/media/abc123456789abcd.woff2';
const CSS_EXPIRED = '_next/static/chunks/123456789abcd.css';
const CSS_RECIPE = '__shipsite/static/recipe.1234567890abcdef.css';
const TODAY = '2026-12-11';
const OBSOLETE = '2026-10-01';

function record(path, body, lastSeen = TODAY) {
  const data = Buffer.from(body);
  return { path, sha256: createHash('sha256').update(data).digest('hex'), bytes: data.length, lastSeen };
}

function manifest(assets) {
  return { version: 1, assets };
}

async function put(root, path, body) {
  const target = join(root, path);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, body);
}

async function getManifest(root, path = HISTORY) {
  const data = JSON.parse(await readFile(join(root, path), 'utf8'));
  assert.equal(data.version, 1);
  assert.ok(Array.isArray(data.assets));
  return new Map(data.assets.map(asset => [asset.path, asset]));
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'retain-static-assets-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const distDir = join(root, 'dist');
  const seedDir = join(root, 'seed');
  await mkdir(distDir);
  await mkdir(seedDir);
  return {
    root,
    distDir,
    seedDir,
    options: {
      distDir, seedDir, productionOrigin: ORIGIN, retentionDays: 45,
      now: new Date(TODAY + 'T12:00:00Z'),
    },
  };
}

function mimeFor(path) {
  if (path.endsWith('.css')) return 'text/css';
  if (path.endsWith('.js')) return 'text/javascript';
  if (path.endsWith('.woff2')) return 'font/woff2';
  if (path.endsWith('.json')) return 'application/json';
  return 'text/html; charset=utf-8';
}

function fakeFetch(routes) {
  const calls = [];
  const fetchImpl = async (input) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, ORIGIN, 'Only the configured production origin may be fetched');
    const key = url.pathname + url.search;
    calls.push(key);
    const route = Object.hasOwn(routes, key) ? routes[key] : { body: 'Not found', status: 404 };
    const { body = '', status = 200, type = mimeFor(url.pathname) } =
      typeof route === 'string' || Buffer.isBuffer(route) ? { body: route } : route;
    const response = new Response(body, { status, headers: { 'Content-Type': type } });
    // Real fetch responses expose the final URL; mimic this without hitting the network.
    Object.defineProperty(response, 'url', { value: url.href });
    return response;
  };
  return { fetchImpl, calls };
}

test('only content-hashed immutable static paths are accepted', () => {
  for (const path of [CSS_OLD, CSS_NEW, JS_OLD, FONT_OLD, CSS_RECIPE]) {
    assert.equal(isRetainablePath(path), true, path);
  }
  for (const path of [
    '/_next/static/chunks/3bykm6cqng5uo.css',
    '../_next/static/chunks/3bykm6cqng5uo.css',
    '_next/static/chunks/../../../../outside.css',
    '_next/static/chunks/..\\..\\private.js',
    '_next/static/chunks/3bykm6cqng5uo.css?x=1',
    '_next/static/chunks/3bykm6cqng5uo.css#section',
    '_next/static/chunks/%2e%2e/private.js',
    'https://another.example/_next/static/chunks/3bykm6cqng5uo.css',
    'api/private.js', '__shipsite/asset-history.json', 'index.html',
    '_next/static/chunks/secret.html',
  ]) {
    assert.equal(isRetainablePath(path), false, path);
  }
});

test('offline clean build keeps unexpired seed assets, drops expired and refreshes current entries', async (t) => {
  const { distDir, seedDir, options } = await fixture(t);
  const old = record(CSS_OLD, '.old{color:blue}', '2026-12-01');
  const reused = record(JS_OLD, 'console.log("same")', '2026-11-15');
  const expired = record(CSS_EXPIRED, '.expired{}', OBSOLETE);
  await put(seedDir, 'index.json', JSON.stringify(manifest([old, reused, expired])));
  await put(seedDir, 'files/' + old.path, '.old{color:blue}');
  await put(seedDir, 'files/' + reused.path, 'console.log("same")');
  await put(seedDir, 'files/' + expired.path, '.expired{}');
  await put(distDir, CSS_NEW, '.new{color:green}');
  await put(distDir, JS_OLD, 'console.log("same")');
  await put(distDir, 'index.html', '<h1>Current homepage</h1>');

  await archiveStaticAssets({
    ...options, offline: true,
    fetchImpl: () => assert.fail('Offline mode must not fetch remote assets'),
  });

  assert.equal(await readFile(join(distDir, CSS_OLD), 'utf8'), '.old{color:blue}');
  assert.equal(await readFile(join(distDir, CSS_NEW), 'utf8'), '.new{color:green}');
  assert.equal(await readFile(join(distDir, JS_OLD), 'utf8'), 'console.log("same")');
  await assert.rejects(readFile(join(distDir, CSS_EXPIRED)), { code: 'ENOENT' });
  assert.equal(await readFile(join(distDir, 'index.html'), 'utf8'), '<h1>Current homepage</h1>');
  const history = await getManifest(distDir);
  assert.deepEqual(history.get(CSS_OLD), old);
  assert.deepEqual(history.get(CSS_NEW), record(CSS_NEW, '.new{color:green}'));
  assert.deepEqual(history.get(JS_OLD), { ...reused, lastSeen: TODAY });
  assert.equal(history.has(CSS_EXPIRED), false);
  assert.equal(history.has('index.html'), false);
});

test('same path with different historical bytes fails rather than overwriting current build', async (t) => {
  const { distDir, seedDir, options } = await fixture(t);
  const old = record(CSS_NEW, '.old{}', '2026-12-01');
  await put(seedDir, 'index.json', JSON.stringify(manifest([old])));
  await put(seedDir, 'files/' + old.path, '.old{}');
  await put(distDir, CSS_NEW, '.current{}');
  await assert.rejects(archiveStaticAssets({ ...options, offline: true }));
  assert.equal(await readFile(join(distDir, CSS_NEW), 'utf8'), '.current{}');
});

test('cold start verifies production HTML references against archived seed and current assets', async (t) => {
  const { distDir, seedDir, options } = await fixture(t);
  const bodyByPath = {
    [CSS_OLD]: '.old{color:red}',
    [JS_OLD]: 'console.log("previous")',
    [FONT_OLD]: Buffer.from('fixture-font-data'),
  };
  await put(seedDir, 'index.json', JSON.stringify(manifest(
    Object.entries(bodyByPath).map(([path, body]) => record(path, body, '2026-12-01')),
  )));
  for (const [path, body] of Object.entries(bodyByPath)) {
    await put(seedDir, 'files/' + path, body);
  }
  await put(distDir, CSS_NEW, '.current{}');
  const { fetchImpl, calls } = fakeFetch({
    [HISTORY_URL]: { status: 404, body: 'Not found' },
    '/': `<!doctype html><html><head>
      <link rel="stylesheet" href="/${CSS_OLD}">
      <link rel="stylesheet" href="/${CSS_NEW}">
      <link rel="preload" as="font" href="/${FONT_OLD}" crossorigin>
      <script src="/${JS_OLD}" defer></script>
      <link rel="stylesheet" href="https://fonts.googleapis.com/css?family=DM+Sans">
      </head><body><a href="/pricing/">Pricing</a></body></html>`,
    ['/' + CSS_OLD]: '.old{color:red}',
    ['/' + CSS_NEW]: '.current{}',
    ['/' + JS_OLD]: 'console.log("previous")',
    ['/' + FONT_OLD]: Buffer.from('fixture-font-data'),
  });
  await archiveStaticAssets({ ...options, fetchImpl, bootstrapPaths: ['/'] });
  for (const path of [CSS_OLD, JS_OLD, FONT_OLD, CSS_NEW]) {
    const history = await getManifest(distDir);
    assert.ok(history.has(path), `${path} must be retained and listed`);
  }
  assert.equal(await readFile(join(distDir, CSS_OLD), 'utf8'), '.old{color:red}');
  assert.equal(await readFile(join(distDir, JS_OLD), 'utf8'), 'console.log("previous")');
  assert.deepEqual(await readFile(join(distDir, FONT_OLD)), Buffer.from('fixture-font-data'));
  assert.ok(calls.includes(HISTORY_URL));
  assert.ok(calls.includes('/'));
  assert.ok(!calls.includes('/pricing/'), 'The bootstrap must not follow unrelated page links');
});

test('cold start rejects unknown live assets rather than silently publishing a partial archive', async (t) => {
  const { distDir, options } = await fixture(t);
  await put(distDir, CSS_NEW, '.current{}');
  const { fetchImpl } = fakeFetch({
    [HISTORY_URL]: { status: 404, body: 'Not found' },
    '/': `<!doctype html><html><head><link rel="stylesheet" href="/${CSS_OLD}"></head></html>`,
    ['/' + CSS_OLD]: '.not-archived{}',
  });
  await assert.rejects(archiveStaticAssets({ ...options, fetchImpl, bootstrapPaths: ['/'] }));
  assert.equal(await readFile(join(distDir, CSS_NEW), 'utf8'), '.current{}');
});

test('a second fresh build carries forward served history with correct original bytes and expiration', async (t) => {
  const { root, distDir, options } = await fixture(t);
  const expired = record(CSS_EXPIRED, '.obsolete{}', OBSOLETE);
  const prior = record(CSS_OLD, '.v1{}', '2026-12-03');
  const priorJS = record(JS_OLD, 'console.log("v1")', '2026-12-03');
  await put(distDir, CSS_NEW, '.v2{}');
  const first = fakeFetch({
    [HISTORY_URL]: JSON.stringify(manifest([prior, priorJS, expired])),
    ['/' + CSS_OLD]: '.v1{}',
    ['/' + JS_OLD]: 'console.log("v1")',
  });
  await archiveStaticAssets({ ...options, fetchImpl: first.fetchImpl });
  assert.ok(!first.calls.includes('/' + CSS_EXPIRED), 'Expired entries must not be downloaded');

  // Simulate a separate runner: no local build artifacts or seed files carried over.
  const distNext = join(root, 'dist-next');
  const seedNext = join(root, 'seed-next');
  await mkdir(distNext);
  await mkdir(seedNext);
  await put(distNext, JS_NEW, 'console.log("v3")');
  const historyBody = await readFile(join(distDir, HISTORY), 'utf8');
  const second = fakeFetch({
    [HISTORY_URL]: historyBody,
    ['/' + CSS_OLD]: await readFile(join(distDir, CSS_OLD)),
    ['/' + JS_OLD]: await readFile(join(distDir, JS_OLD)),
    ['/' + CSS_NEW]: await readFile(join(distDir, CSS_NEW)),
  });

  await archiveStaticAssets({
    ...options, distDir: distNext, seedDir: seedNext, fetchImpl: second.fetchImpl,
    now: new Date('2026-12-12T12:00:00Z'),
  });
  const carried = await getManifest(distNext);
  assert.deepEqual([...carried.keys()].sort(), [CSS_NEW, CSS_OLD, JS_NEW, JS_OLD].sort());
  assert.deepEqual(carried.get(CSS_OLD), prior, 'Retained entry must not have its age reset on every deploy');
  assert.deepEqual(carried.get(CSS_NEW), record(CSS_NEW, '.v2{}', '2026-12-12'));
  assert.deepEqual(carried.get(JS_NEW), record(JS_NEW, 'console.log("v3")', '2026-12-12'));
  assert.equal(await readFile(join(distNext, CSS_OLD), 'utf8'), '.v1{}');
  assert.equal(await readFile(join(distNext, CSS_NEW), 'utf8'), '.v2{}');
  assert.equal(await readFile(join(distNext, JS_NEW), 'utf8'), 'console.log("v3")');
});

test('remote manifest integrity violations and missing retained bytes fail closed', async (t) => {
  for (const [name, routes] of [
    ['hash mismatch', {
      [HISTORY_URL]: JSON.stringify(manifest([record(CSS_OLD, '.a{}')])),
      ['/' + CSS_OLD]: '.b{}', // Same byte size, distinct SHA-256
    }],
    ['missing retained asset', {
      [HISTORY_URL]: JSON.stringify(manifest([record(CSS_OLD, '.a{}')])),
      ['/' + CSS_OLD]: { status: 404, body: 'Not found' },
    }],
    ['malformed manifest', {
      [HISTORY_URL]: '{not json',
    }],
    ['invalid archive path', {
      [HISTORY_URL]: JSON.stringify(manifest([record('_next/static/chunks/../../outside.css', '.a{}')])),
    }],
    ['manifest unavailable', {
      [HISTORY_URL]: { status: 503, body: 'Try again later' },
    }],
  ]) {
    await t.test(name, async (subtest) => {
      const { distDir, options } = await fixture(subtest);
      await put(distDir, CSS_NEW, '.current{}');
      const { fetchImpl } = fakeFetch(routes);
      await assert.rejects(archiveStaticAssets({ ...options, fetchImpl }));
      assert.equal(await readFile(join(distDir, CSS_NEW), 'utf8'), '.current{}');
    });
  }
});

test('prior live currentPaths stay eligible even after a long deployment interval', async (t) => {
  const { distDir, options } = await fixture(t);
  const stillLive = record(CSS_OLD, '.longlived{}', OBSOLETE);
  const noLongerLive = record(JS_OLD, 'console.log("expired")', OBSOLETE);
  const { fetchImpl, calls } = fakeFetch({
    [HISTORY_URL]: JSON.stringify({
      ...manifest([stillLive, noLongerLive]),
      currentPaths: [CSS_OLD],
    }),
    ['/' + CSS_OLD]: '.longlived{}',
  });
  await put(distDir, CSS_NEW, '.next{}');
  await archiveStaticAssets({ ...options, fetchImpl });
  const history = await getManifest(distDir);
  assert.deepEqual(history.get(CSS_OLD), { ...stillLive, lastSeen: TODAY },
    'An asset of the live version was being used until this release, regardless of its original age');
  assert.equal(history.has(JS_OLD), false);
  assert.ok(!calls.includes('/' + JS_OLD));
  const data = JSON.parse(await readFile(join(distDir, HISTORY), 'utf8'));
  assert.deepEqual(data.currentPaths, [CSS_NEW],
    'Only assets emitted by the current build belong to its active paths, not retained history');
});

test('offline seed files must agree with the archive index', async (t) => {
  for (const badBody of ['.tampered{}', null]) {
    await t.test(badBody === null ? 'missing seed' : 'tampered seed', async (subtest) => {
      const { distDir, seedDir, options } = await fixture(subtest);
      const expected = record(CSS_OLD, '.original{}');
      await put(seedDir, 'index.json', JSON.stringify(manifest([expected])));
      if (badBody !== null) await put(seedDir, 'files/' + CSS_OLD, badBody);
      await put(distDir, CSS_NEW, '.current{}');
      await assert.rejects(archiveStaticAssets({ ...options, offline: true }));
      assert.equal(await readFile(join(distDir, CSS_NEW), 'utf8'), '.current{}');
    });
  }
});

test('failed mixed restore never leaves partial old assets in the new dist', async (t) => {
  const { distDir, options } = await fixture(t);
  await put(distDir, CSS_NEW, '.current{}');
  const { fetchImpl } = fakeFetch({
    [HISTORY_URL]: JSON.stringify(manifest([
      record(CSS_OLD, '.good{}'), record(JS_OLD, 'console.log("missing")'),
    ])),
    ['/' + CSS_OLD]: '.good{}',
    ['/' + JS_OLD]: { status: 404, body: 'Not found' },
  });
  await assert.rejects(archiveStaticAssets({ ...options, fetchImpl }));
  await assert.rejects(readFile(join(distDir, CSS_OLD)), { code: 'ENOENT' });
  await assert.rejects(readFile(join(distDir, HISTORY)), { code: 'ENOENT' });
  assert.equal(await readFile(join(distDir, CSS_NEW), 'utf8'), '.current{}');
});

test('rerunning postbuild on the same dist never renews historical paths as current', async (t) => {
  const { distDir, seedDir, options } = await fixture(t);
  const old = record(CSS_OLD, '.old{}', '2026-12-01');
  await put(seedDir, 'index.json', JSON.stringify(manifest([old])));
  await put(seedDir, 'files/' + old.path, '.old{}');
  await put(distDir, CSS_NEW, '.new{}');
  await archiveStaticAssets({ ...options, offline: true });
  await archiveStaticAssets({ ...options, offline: true, now: new Date('2026-12-12T12:00:00Z') });
  const history = JSON.parse(await readFile(join(distDir, HISTORY), 'utf8'));
  assert.deepEqual(history.currentPaths, [CSS_NEW]);
  assert.deepEqual(history.assets.find(asset => asset.path === CSS_OLD), old);
});

test('bootstrap rejects a known live path when its served bytes have changed', async (t) => {
  const { distDir, options } = await fixture(t);
  await put(distDir, CSS_NEW, '.current{}');
  const { fetchImpl } = fakeFetch({
    [HISTORY_URL]: { status: 404, body: 'Not found' },
    '/': '<link rel="stylesheet" href="/' + CSS_NEW + '">',
    ['/' + CSS_NEW]: '.different{}',
  });
  await assert.rejects(archiveStaticAssets({ ...options, fetchImpl }));
});
