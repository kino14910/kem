import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  createCatalog,
  fetchMarketJson,
  MARKET_PAGE_SIZE,
} from '../src/host/market-catalog.ts';
import { parseMarketIndex } from '../src/shared/market-index.ts';

const source = 'https://catalog.example/index.json';
const registry = 'https://packages.example/npm/';
const release = (id, version, extra = {}) => ({
  id,
  name: `@test/${id}`,
  version,
  registry,
  apiVersion: 1,
  ...extra,
});
const plugin = (id, extra = {}) => ({
  id,
  name: `@test/${id}`,
  title: `Plugin ${id}`,
  description: '',
  category: 'other',
  versions: [release(id, '1.0.0')],
  ...extra,
});
const index = (...items) => ({ format: 1, items });

async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'kem-market-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('format 1 parser normalizes display text and retains the exact version registry', () => {
  const input = index(
    plugin('audio', {
      title: ' Audio\t\nplayer\u202E ',
      description: '\0 Play your library. ',
      versions: [
        release('audio', '2.0.0-rc.1+build', {
          registry: 'https://PACKAGES.EXAMPLE:443/npm',
          apiVersion: 2,
          tarball: 'https://untrusted.example/file',
        }),
        release('audio', '1.0.0', { registry: 'https://mirror.example/' }),
      ],
      install: 'ignored',
    }),
  );
  assert.deepEqual(
    parseMarketIndex(JSON.stringify(input)),
    index(
      plugin('audio', {
        title: 'Audio player',
        description: 'Play your library.',
        versions: [
          release('audio', '2.0.0-rc.1+build', { apiVersion: 2 }),
          release('audio', '1.0.0', { registry: 'https://mirror.example/' }),
        ],
      }),
    ),
  );
});

test('parser rejects malformed identities, ambiguous releases and unsafe registries', () => {
  assert.throws(() => parseMarketIndex({ format: 2, items: [] }), /format 1/);
  assert.throws(
    () => parseMarketIndex(index(plugin('audio'), plugin('audio'))),
    /Duplicate market plugin ID/,
  );
  for (const properties of [
    { id: '__proto__' },
    { name: 'file:package' },
    { title: '\u202E\0' },
    { description: 'x'.repeat(1001) },
    { versions: [] },
  ])
    assert.throws(() => parseMarketIndex(index(plugin('audio', properties))));

  for (const properties of [
    { id: 'other' },
    { name: '@test/other' },
    { apiVersion: '1' },
    { apiVersion: 0 },
    { apiVersion: 1.5 },
    ...['latest', '^1.0.0', 'v1.0.0', '1.0.0-01', '1.0.0\n'].map((version) => ({
      version,
    })),
    ...[
      undefined,
      'http://packages.example/',
      'https://@packages.example/',
      'https://user:pass@packages.example/',
      'https://packages.example/?query',
      'https://packages.example/?',
      'https://packages.example/#',
      'https://packages.example/npm%2fother',
      'https://packages.example\\npm',
    ].map((registry) => ({ registry })),
  ]) {
    assert.throws(() =>
      parseMarketIndex(
        index(
          plugin('audio', {
            versions: [release('audio', '1.0.0', properties)],
          }),
        ),
      ),
    );
  }
  assert.throws(
    () =>
      parseMarketIndex(
        index(
          plugin('audio', {
            versions: [
              release('audio', '1.0.0'),
              release('audio', '1.0.0', { registry: 'https://other.example/' }),
            ],
          }),
        ),
      ),
    /Duplicate market version/,
  );
});

test('source settings persist per profile, canonicalize URLs and preserve concurrent updates', async (t) => {
  const directory = await tempDirectory(t);
  const profile = join(directory, 'profile.json');
  const profileText = '{"player":false}';
  await writeFile(profile, profileText);
  const catalog = createCatalog(profile);
  const mirror = 'https://mirror.example/market.json';
  assert.deepEqual(await catalog.sources(), []);
  await Promise.all([
    catalog.add('HTTPS://CATALOG.EXAMPLE:443/index.json'),
    createCatalog(profile).add(mirror),
    catalog.add(source),
  ]);
  const restarted = createCatalog(profile);
  assert.deepEqual(await restarted.sources(), [source, mirror]);
  await assert.rejects(
    restarted.add('https://catalog.example/?token=secret'),
    /Invalid market source/,
  );
  await assert.rejects(
    restarted.add('file:///index.json'),
    /Invalid market source/,
  );
  await restarted.remove('HTTPS://CATALOG.EXAMPLE:443/index.json');
  assert.deepEqual(await catalog.sources(), [mirror]);
  assert.deepEqual(
    await createCatalog(join(directory, 'other.json')).sources(),
    [],
  );
  assert.equal(await readFile(profile, 'utf8'), profileText);
});

test('search paginates matching entries and resolve yields isolated copies of exact targets', async (t) => {
  let format = index(
    ...Array.from({ length: MARKET_PAGE_SIZE + 2 }, (_, i) =>
      plugin(`player-${i}`, { description: 'Music library' }),
    ),
    plugin('download'),
  );
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(format),
  );
  const catalog = createCatalog();
  await assert.rejects(catalog.search(source), /not configured/);
  assert.equal(fetch.mock.callCount(), 0);
  await catalog.add(source);

  const [first, second] = await Promise.all([
    catalog.search(source, 'ＭＵＳＩＣ PLAYER', 1, false),
    catalog.search(source, 'music player', 2, false),
  ]);
  assert.equal(first.total, MARKET_PAGE_SIZE + 2);
  assert.equal(first.items.length, MARKET_PAGE_SIZE);
  assert.deepEqual(
    second.items.map(({ id }) => id),
    [`player-${MARKET_PAGE_SIZE}`, `player-${MARKET_PAGE_SIZE + 1}`],
  );
  assert.equal(second.total, first.total);
  assert.deepEqual(await catalog.search(source, 'player music', 3, false), {
    items: [],
    total: first.total,
  });
  assert.deepEqual(await catalog.search(source, '@test/download'), {
    items: [plugin('download')],
    total: 1,
  });
  assert.equal(fetch.mock.callCount(), 1);
  const [[url, options]] = fetch.mock.calls.map(({ arguments: args }) => args);
  assert.equal(url, source);
  assert.equal(options.redirect, 'error');
  assert.equal(options.credentials, 'omit');
  assert.ok(options.signal instanceof AbortSignal);

  const initial = release('player-0', '1.0.0');
  first.items[0].versions[0].registry = 'https://changed-by-caller.example/';
  const target = await catalog.resolve(source, 'player-0', '1.0.0');
  assert.deepEqual(target, initial);
  target.registry = 'https://changed-by-caller.example/';
  assert.deepEqual(await catalog.resolve(source, 'player-0', '1.0.0'), initial);
  await assert.rejects(
    catalog.resolve(source, 'player-0', '1.0.1'),
    /not found/,
  );
  await assert.rejects(
    catalog.resolve(source, 'player-0', 'latest'),
    /Invalid market target/,
  );
  await assert.rejects(catalog.search(source, '', 0), /Invalid market search/);

  const replacement = release('player-0', '1.0.0', {
    registry: 'https://replacement.example/',
  });
  format = index(plugin('player-0', { versions: [replacement] }));
  assert.deepEqual(await catalog.resolve(source, 'player-0', '1.0.0'), initial);
  assert.equal((await catalog.search(source, '', 1, true)).total, 1);
  assert.deepEqual(
    await catalog.resolve(source, 'player-0', '1.0.0'),
    replacement,
  );
  assert.equal(fetch.mock.callCount(), 2);
});

test('market search uses the shared query engine with category, tags and real state', async (t) => {
  const music = plugin('music', {
    category: 'media',
    tags: ['lyrics', 'audio'],
    versions: [release('music', '1.0.0'), release('music', '2.0.0')],
  });
  const theme = plugin('theme', {
    category: 'customization',
    tags: ['dark'],
  });
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json(index(music, theme)),
  );
  const catalog = createCatalog();
  await catalog.add(source);
  const ids = (result) => result.items.map(({ id }) => id);

  assert.deepEqual(ids(await catalog.search(source, 'lyrics')), ['music']);
  assert.deepEqual(
    ids(await catalog.search(source, '@category:"media"')),
    ['music'],
  );
  assert.deepEqual(
    ids(await catalog.search(source, '@category:"customization" dark')),
    ['theme'],
  );

  const context = {
    installed: { music: '1.0.0' },
    enabled: (id) => id === 'music',
  };
  assert.deepEqual(
    ids(await catalog.search(source, '@installed', 1, false, context)),
    ['music'],
  );
  assert.deepEqual(
    ids(await catalog.search(source, '@updates', 1, false, context)),
    ['music'],
  );
  assert.deepEqual(
    ids(await catalog.search(source, '@enabled', 1, false, context)),
    ['music'],
  );
  assert.deepEqual(
    ids(await catalog.search(source, '@disabled', 1, false, context)),
    [],
  );
  assert.deepEqual(
    ids(await catalog.search(source, '@builtin', 1, false, context)),
    [],
  );

  const invalid = await catalog.search(source, '@category:"video"');
  assert.equal(invalid.total, 2);
  assert.equal(invalid.issues[0].code, 'unknown-category');
  assert.equal((await catalog.search(source, '@installed @updates')).total, 0);
});

test('update checks combine every configured source and skip incompatible releases', async (t) => {
  const mirror = 'https://mirror.example/index.json';
  const primary = plugin('music', {
    category: 'media',
    versions: [release('music', '1.0.0'), release('music', '2.0.0')],
  });
  const secondary = plugin('music', {
    category: 'media',
    versions: [
      release('music', '1.5.0'),
      release('music', '3.0.0', { apiVersion: 2 }),
    ],
  });
  const theme = plugin('theme', { versions: [release('theme', '1.0.0')] });
  const fetch = t.mock.method(globalThis, 'fetch', async (url) =>
    Response.json(url === source ? index(primary) : index(secondary, theme)),
  );
  const catalog = createCatalog();
  await catalog.add(source);
  await catalog.add(mirror);

  assert.deepEqual(
    await catalog.updates({
      music: '1.0.0',
      theme: '1.0.0',
      missing: '1.0.0',
    }),
    { updates: { music: '2.0.0' } },
  );
  assert.deepEqual(await catalog.updates({ music: '2.0.0' }), {
    updates: {},
  });
  assert.deepEqual(await catalog.updates({}), { updates: {} });
  assert.equal(fetch.mock.callCount(), 2);
});

test('failed refresh leaves the valid cache intact until it expires', async (t) => {  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  let body = index(plugin('audio'));
  const fetch = t.mock.method(globalThis, 'fetch', async () =>
    Response.json(body),
  );
  const catalog = createCatalog();
  await catalog.add(source);
  assert.equal((await catalog.search(source)).total, 1);
  body = { format: 2, items: [] };
  await assert.rejects(catalog.search(source, '', 1, true), /format 1/);
  assert.equal((await catalog.search(source)).total, 1);
  time += 5 * 60 * 1000;
  await assert.rejects(catalog.search(source), /format 1/);
  body = index();
  assert.equal((await catalog.search(source)).total, 0);
  assert.equal(fetch.mock.callCount(), 4);
});

test('removing and re-adding a source does not reuse its in-flight fetch', async (t) => {
  const { promise: started, resolve: start } = Promise.withResolvers();
  const { promise: response, resolve: respond } = Promise.withResolvers();
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    start();
    return response;
  });
  const catalog = createCatalog();
  await catalog.add(source);
  const first = assert.rejects(catalog.search(source), /source was removed/);
  await started;
  await catalog.remove(source);
  await catalog.add(source);
  respond(Response.json(index(plugin('audio'))));
  await first;
  fetch.mock.mockImplementation(async () => Response.json(index()));
  assert.equal((await catalog.search(source)).total, 0);
  assert.equal(fetch.mock.callCount(), 2);
});

test('HTTPS reads are bounded by declared length and streamed bytes and reject invalid responses', async (t) => {
  const fetch = t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('{}', { headers: { 'Content-Length': '200' } }),
  );
  await assert.rejects(fetchMarketJson(source, 5), /size limit/);

  let canceled = false;
  fetch.mock.mockImplementation(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array(6));
          },
          cancel() {
            canceled = true;
          },
        }),
      ),
  );
  await assert.rejects(fetchMarketJson(source, 5), /size limit/);
  assert.equal(canceled, true);
  fetch.mock.mockImplementation(
    async () => new Response(new Uint8Array([0xc0])),
  );
  await assert.rejects(fetchMarketJson(source, 5), /utf-8/i);
  fetch.mock.mockImplementation(
    async () => new Response('failed', { status: 503 }),
  );
  await assert.rejects(fetchMarketJson(source, 5), /HTTP 503/);
  await assert.rejects(
    fetchMarketJson('http://catalog.example/', 5),
    /Invalid market source/,
  );
  assert.equal(fetch.mock.callCount(), 4);
});

test('format 1 accepts only the canonical icon path and resolves it against the source URL', async (t) => {
  const item = plugin('audio', { icon: 'icons/audio.png' });
  assert.throws(
    () => parseMarketIndex({ ...index(item), title: '\x00' }),
    /Missing market source title/,
  );
  for (const icon of [
    null,
    '../icons/audio.png',
    'icons/other.png',
    'icons/audio.svg',
    'icons/audio.png?x',
    'icons/audio.png#x',
    'icons/%61udio.png',
    '//example.com/icons/audio.png',
    'https://example.com/icons/audio.png',
  ]) {
    assert.throws(
      () => parseMarketIndex(index({ ...item, icon })),
      /Invalid market icon/,
    );
  }
  t.mock.method(globalThis, 'fetch', async () => Response.json(index(item)));
  const catalog = createCatalog();
  const nested = 'https://catalog.example/v1/index.json';
  await catalog.add(nested);
  const result = (await catalog.search(nested)).items[0];
  assert.deepEqual(result, item);
  assert.equal(
    new URL(result.icon, nested).href,
    'https://catalog.example/v1/icons/audio.png',
  );
});

test('the HTTPS deadline applies while the response body is still streaming', async (t) => {
  const deadline = new AbortController();
  const { promise: started, resolve: start } = Promise.withResolvers();
  const timeout = t.mock.method(AbortSignal, 'timeout', () => deadline.signal);
  t.mock.method(
    globalThis,
    'fetch',
    async (_, { signal }) =>
      new Response(
        new ReadableStream({
          start(controller) {
            signal.addEventListener(
              'abort',
              () => controller.error(signal.reason),
              { once: true },
            );
            controller.enqueue(new TextEncoder().encode('{"format":'));
            start();
          },
        }),
      ),
  );
  const result = assert.rejects(fetchMarketJson(source, 100), {
    name: 'TimeoutError',
  });
  await started;
  assert.deepEqual(timeout.mock.calls[0].arguments, [10_000]);
  deadline.abort(new DOMException('Market deadline expired', 'TimeoutError'));
  await result;
});
