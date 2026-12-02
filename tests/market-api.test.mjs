import assert from 'node:assert/strict';
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { startGateway } from '../src/host/gateway.ts';

const origin = 'http://localhost:5173';
const source = 'https://catalog.example.test/index.json';
const target = {
  id: 'sample',
  name: '@example/sample',
  version: '1.0.0',
  registry: 'https://registry.example.test/',
  apiVersion: 1,
};

async function withGateway(run, profileFile) {
  const gateway = await startGateway(origin, profileFile);
  const { endpoint, token } = gateway.connection;
  const headers = { authorization: `Bearer ${token}`, origin };
  const request = (route, options) =>
    fetch(`${endpoint}/api/market/${route}`, { headers, ...options });
  const post = (route, body) =>
    request(route, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  try {
    await run({ endpoint, headers, request, post });
  } finally {
    await gateway.close();
  }
}

async function expectJson(response, body) {
  const json = await response.json();
  assert.equal(response.status, 200, json.error);
  assert.deepEqual(json, body);
}

async function expectError(response, status, message) {
  assert.equal(response.status, status);
  assert.match((await response.json()).error, message);
}

test('market endpoints require the gateway token and allowed origin', async () => {
  await withGateway(async ({ headers, request }) => {
    assert.equal(
      (await request('sources', { headers: { origin } })).status,
      401,
    );
    const write = {
      method: 'POST',
      body: JSON.stringify({ source }),
    };
    assert.equal(
      (await request('sources/add', { ...write, headers: { origin } })).status,
      401,
    );
    const wrongOrigin = { ...headers, origin: 'https://other.example.test' };
    assert.equal(
      (await request('sources/add', { ...write, headers: wrongOrigin })).status,
      403,
    );
    const preflight = await request('sources/add', {
      method: 'OPTIONS',
      headers: {
        origin,
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'authorization,content-type',
      },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.match(
      preflight.headers.get('access-control-allow-headers'),
      /\bauthorization\b/i,
    );
    assert.match(
      preflight.headers.get('access-control-allow-headers'),
      /\bcontent-type\b/i,
    );
    await expectJson(await request('sources'), { sources: [] });
  });
});

async function installedBytes(directory) {
  let total = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) total += await installedBytes(path);
    else if (entry.isFile()) total += (await stat(path)).size;
  }
  return total;
}

async function installedDirectory(profileFile) {
  const packages = join(dirname(profileFile), 'market-packages');
  const [directory] = (await readdir(packages)).filter((name) =>
    name.startsWith('install-'),
  );
  return join(packages, directory);
}

async function testProfile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'kem-market-api-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, profileFile: join(directory, 'profile.json') };
}

test('market source additions and removals persist across gateway restarts', async (t) => {
  const { profileFile } = await testProfile(t);
  await withGateway(async ({ request, post }) => {
    await expectJson(await request('sources'), { sources: [] });
    await expectJson(await post('sources/add', { source }), {
      sources: [source],
    });
  }, profileFile);
  await withGateway(async ({ request, post }) => {
    await expectJson(await request('sources'), { sources: [source] });
    await expectJson(await post('sources/remove', { source }), { sources: [] });
  }, profileFile);
  await withGateway(async ({ request }) => {
    await expectJson(await request('sources'), { sources: [] });
  }, profileFile);
});

test('market endpoints reject malformed and oversized JSON', async () => {
  await withGateway(async ({ endpoint, headers, request, post }) => {
    await expectError(
      await request('sources/add', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: '{',
      }),
      400,
      /valid JSON/,
    );
    await expectError(await post('sources/remove', []), 400, /JSON object/);
    await expectError(await post('sources/add', { source: 4 }), 400, /source/);
    await expectError(
      await post('sources/add', { source: 'http://catalog.example.test' }),
      400,
      /HTTPS/,
    );
    for (const page of [0, 1.5, '1']) {
      await expectError(
        await post('search', { source, query: '', page, refresh: false }),
        400,
        /page/,
      );
    }
    await expectError(
      await post('search', { source, query: '', page: 1, refresh: 'false' }),
      400,
      /refresh/,
    );
    await expectError(
      await post('install', { source, ...target, apiVersion: '1' }),
      400,
      /apiVersion/,
    );
    await expectError(
      await post('install', { source, ...target, version: 'latest' }),
      400,
      /version/,
    );
    await expectError(
      await post('sources/add', { source: 'x'.repeat(32 * 1024) }),
      413,
      /exceeds/,
    );

    const chunked = await new Promise((resolve, reject) => {
      const req = httpRequest(
        `${endpoint}/api/market/sources/add`,
        {
          method: 'POST',
          headers: { ...headers, 'transfer-encoding': 'chunked' },
        },
        (res) => {
          res.on('error', reject);
          res.resume();
          res.on('end', () => resolve(res.statusCode));
        },
      );
      req.on('error', reject);
      req.write('{"source":"');
      req.end('x'.repeat(32 * 1024) + '"}');
    });
    assert.equal(chunked, 413);
    await expectJson(await request('sources'), { sources: [] });
  });
});

async function mockNpm(t, directory, pluginMetadata = {}) {
  const cli = join(directory, 'fixture-npm.mjs');
  const callsFile = join(directory, 'fixture-npm-calls');
  const dependencyUrlFile = join(directory, 'fixture-dependency-url');
  await writeFile(
    cli,
    String.raw`
    import assert from 'node:assert/strict';
    import { createHash } from 'node:crypto';
    import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';

    const { id, name, version, registry, apiVersion } = ${JSON.stringify(target)};
    const pluginMetadata = ${JSON.stringify(pluginMetadata)};
    const [command, ...flags] = process.argv.slice(2);
    await appendFile(${JSON.stringify(callsFile)}, command + '\n');
    assert.ok(flags.includes('--registry=' + registry));
    assert.ok(flags.includes('--lockfile-version=3'));
    const { dependencies } = JSON.parse(await readFile('package.json', 'utf8'));
    assert.deepEqual(dependencies, { [name]: version });

    const packageDir = 'node_modules/' + name;
    const dependencyName = 'fixture-dependency';
    const dependencyDir = 'node_modules/' + dependencyName;
    const dependencyVersion = '1.0.0';
    const packageDependencies = { [dependencyName]: dependencyVersion };
    const integrity = (value) => 'sha512-' + createHash('sha512').update(value).digest('base64');
    const lock = {
      lockfileVersion: 3,
      requires: true,
      packages: {
        '': { dependencies },
        [packageDir]: {
          version,
          resolved: registry + 'fixture.tgz',
          integrity: integrity(name),
          dependencies: packageDependencies,
        },
        [dependencyDir]: {
          version: dependencyVersion,
          resolved: await readFile(${JSON.stringify(dependencyUrlFile)}, 'utf8'),
          integrity: integrity(dependencyName),
        },
      },
    };

    if (command === 'install') {
      assert.ok(flags.includes('--package-lock-only'));
      await writeFile('package-lock.json', JSON.stringify(lock), { flag: 'wx' });
    } else {
      assert.equal(command, 'ci');
      assert.ok(!flags.includes('--package-lock-only'));
      assert.deepEqual(JSON.parse(await readFile('package-lock.json', 'utf8')), lock);
      await mkdir(packageDir, { recursive: true });
      await writeFile(packageDir + '/package.json', JSON.stringify({
        name, version, author: { name: 'Package author' }, dependencies: packageDependencies,
        kem: { manifest: './manifest.json' },
      }));
      await writeFile(packageDir + '/manifest.json', JSON.stringify({
        id, apiVersion, host: './host.mjs', ...pluginMetadata,
      }));
      await writeFile(packageDir + '/host.mjs', 'export default function () {}');
      await mkdir(dependencyDir, { recursive: true });
      await writeFile(dependencyDir + '/package.json', JSON.stringify({
        name: dependencyName, version: dependencyVersion,
      }));
    }
  `,
  );
  const previous = process.env.KEM_NPM_CLI;
  process.env.KEM_NPM_CLI = cli;
  t.after(() => {
    if (previous === undefined) delete process.env.KEM_NPM_CLI;
    else process.env.KEM_NPM_CLI = previous;
  });
  return {
    setDependencyUrl: (url) => writeFile(dependencyUrlFile, url),
    async calls() {
      return (await readFile(callsFile, 'utf8')).trim().split('\n');
    },
  };
}

test('market search and installation use the catalog confirmation and supported API version', async (t) => {
  const { directory, profileFile } = await testProfile(t);
  const npm = await mockNpm(t, directory, {
    category: 'media',
    tags: ['sample', 'music'],
  });
  const incompatible = { ...target, version: '2.0.0', apiVersion: 2 };
  const item = {
    id: target.id,
    name: target.name,
    title: 'Sample Plugin',
    description: 'Search fixture',
    category: 'media',
    tags: ['sample', 'music'],
    versions: [
      {
        ...target,
        metadata: {
          author: 'Catalog author',
          unpackedSize: 4096,
          publishedAt: '2026-05-04T05:06:07.000Z',
          updatedAt: '2026-06-01T02:03:04.000Z',
        },
      },
      { ...target, version: '1.1.0' },
      incompatible,
    ],
  };
  const originalFetch = globalThis.fetch;
  let catalogFetches = 0;
  let upstreamFailure = false;
  t.mock.method(globalThis, 'fetch', (url, options) => {
    if (url === source) {
      catalogFetches++;
      if (upstreamFailure) throw new Error('private upstream diagnostics');
      return Promise.resolve(Response.json({ format: 1, items: [item] }));
    }
    if (String(url).startsWith('http://127.0.0.1:'))
      return originalFetch(url, options);
    assert.fail(`Unexpected outbound request: ${url}`);
  });

  const { unpackedSize: _, ...catalogMetadata } = item.versions[0].metadata;

  const checkMetadata = async ({ endpoint, headers }) => {
    const response = await fetch(endpoint + '/api/runtime', { headers });
    assert.equal(response.status, 200);
    const { plugins } = await response.json();
    assert.deepEqual(plugins.find(({ id }) => id === target.id).metadata, {
      ...catalogMetadata,
      category: 'media',
      tags: ['sample', 'music'],
      author: 'Package author',
      version: target.version,
      unpackedSize: await installedBytes(await installedDirectory(profileFile)),
    });
  };

  await withGateway(async ({ post, endpoint, headers }) => {
    await expectJson(await post('sources/add', { source }), {
      sources: [source],
    });
    const search = { source, query: 'Sample', page: 1, refresh: false };
    const results = { items: [item], total: 1, installed: {} };
    await expectJson(await post('search', search), results);
    await expectJson(
      await post('search', { ...search, query: '@category:"media" Sample' }),
      results,
    );
    await expectJson(
      await post('search', { ...search, query: '@category:"development"' }),
      { items: [], total: 0, installed: {} },
    );
    await expectJson(await post('updates', {}), { updates: {} });
    await expectJson(await post('search', { ...search, page: 2 }), {
      ...results,
      items: [],
    });
    assert.equal(catalogFetches, 1);
    await expectJson(
      await post('search', { ...search, refresh: true }),
      results,
    );
    assert.equal(catalogFetches, 2);

    for (const changed of [
      { name: '@example/other' },
      { registry: 'https://other.example.test/' },
      { apiVersion: 2 },
    ]) {
      await expectError(
        await post('install', { source, ...target, ...changed }),
        409,
        /confirmation/,
      );
    }
    await expectError(
      await post('install', { source, ...incompatible }),
      400,
      /unsupported API version/,
    );
    await expectJson(await post('search', search), results);

    await npm.setDependencyUrl(
      'http://registry.example.test/fixture-dependency.tgz',
    );
    const rejected = await post('install', { source, ...target });
    assert.equal(rejected.status, 500);
    assert.deepEqual(await rejected.json(), {
      error: 'Could not install the market plugin',
    });
    assert.deepEqual(await npm.calls(), ['install']);
    await expectJson(await post('search', search), results);

    await npm.setDependencyUrl(
      'https://registry.example.test/fixture-dependency.tgz',
    );
    const installed = { [target.id]: target.version };
    await expectJson(
      await post('install', {
        source,
        ...target,
        metadata: { unpackedSize: 1 },
      }),
      {
        installed,
      },
    );
    assert.deepEqual(await npm.calls(), ['install', 'install', 'ci']);
    await expectJson(await post('search', search), { ...results, installed });
    await expectJson(await post('updates', {}), {
      updates: { [target.id]: '1.1.0' },
    });
    await expectJson(await post('search', { ...search, query: '@updates' }), {
      ...results,
      installed,
    });
    await expectJson(
      await post('search', { ...search, query: '@installed Sample' }),
      { ...results, installed },
    );

    await checkMetadata({ endpoint, headers });

    upstreamFailure = true;
    const failed = await post('search', { ...search, refresh: true });
    assert.equal(failed.status, 502);
    assert.deepEqual(await failed.json(), {
      error: 'Could not search market source',
    });
  }, profileFile);
  await withGateway(checkMetadata, profileFile);
});
