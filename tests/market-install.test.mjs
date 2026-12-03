import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:https';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startGateway } from '../src/host/gateway.ts';
import { bootHost } from '../src/host/runtime.ts';
import { writePluginPackage } from './helpers/plugin-package.mjs';

const require = createRequire(import.meta.url);
const npmManifest = require.resolve('npm/package.json');
const npmRequire = createRequire(npmManifest);
const tar = npmRequire('tar');
const pem = fileURLToPath(
  new URL('./market-install-fixture.pem', import.meta.url),
);
const name = '@kem-install/sample';
const id = 'sample';
const dep = '@kem-install/dependency';
const hostFile = 'entry #%.mjs';
const json = async (path) => JSON.parse(await readFile(path, 'utf8'));

function setEnv(t, values) {
  for (const [key, value] of Object.entries(values)) {
    const old = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
    t.after(() => {
      if (old === undefined) delete process.env[key];
      else process.env[key] = old;
    });
  }
}

async function fixture(t, { explicitCli = false, pluginId = id } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'kem market # '));
  const file = join(dir, 'profile.json');
  const market = join(dir, 'market-packages');
  const inventory = join(market, 'inventory.json');
  const manual = join(dir, 'plugins.json');
  const events = join(dir, 'events.txt');
  const lifecycle = join(dir, 'lifecycle.txt');
  const metadata = new Map();
  const archives = new Map();
  const requests = [];
  // Loopback-only certificate and intentionally public test key.
  const certAndKey = await readFile(pem);
  const server = createServer(
    { cert: certAndKey, key: certAndKey },
    (req, res) => {
      const route = decodeURIComponent(
        new URL(req.url, 'https://localhost').pathname,
      );
      requests.push(route);
      const packument = metadata.get(route.slice(1));
      const archive = archives.get(route);
      if (packument) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(packument));
      } else if (typeof archive === 'string') {
        res.writeHead(302, { location: archive }).end();
      } else if (archive) {
        res.end(archive);
      } else {
        res.writeHead(404).end();
      }
    },
  );
  let insecureRequests = 0;
  const insecure = createHttpServer((_, res) => {
    insecureRequests++;
    res.writeHead(500).end();
  });
  async function listen(server) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    t.after(() => new Promise((resolve) => server.close(resolve)));
    return `127.0.0.1:${server.address().port}`;
  }
  const registry = `https://${await listen(server)}/`;
  const insecureTarball = `http://${await listen(insecure)}/insecure.tgz`;
  t.after(() => rm(dir, { recursive: true, force: true }));
  const npmrc = join(dir, 'redirect.npmrc');
  await writeFile(
    npmrc,
    '@kem-install:registry=https://127.0.0.1:1/\nignore-scripts=false\n',
  );
  let npmCli = explicitCli
    ? join(dirname(npmManifest), 'bin', 'npm-cli.js')
    : undefined;
  if (process.versions.electron) {
    // Trust this test CA inside the child without changing the OS trust store.
    // Packaged Electron filters NODE_EXTRA_CA_CERTS via its fuses.
    const pinned = join(dirname(npmManifest), 'bin', 'npm-cli.js');
    npmCli = join(dir, 'npm-fixture.cjs');
    const cert =
      certAndKey.toString().split('-----END CERTIFICATE-----')[0] +
      '-----END CERTIFICATE-----';
    await writeFile(
      npmCli,
      `
      const tls = require('node:tls');
      tls.setDefaultCACertificates([...tls.getCACertificates('default'), ${JSON.stringify(cert)}]);
      process.argv[1] = ${JSON.stringify(pinned)};
      require(process.argv[1]);
    `,
    );
  }
  setEnv(t, {
    KEM_NPM_CLI: npmCli,
    NODE_EXTRA_CA_CERTS: pem,
    NPM_CONFIG_USERCONFIG: npmrc,
    NPM_CONFIG_GLOBALCONFIG: npmrc,
    NPM_CONFIG_REGISTRY: 'https://127.0.0.1:1/',
  });

  let index = 0;
  async function publish(manifest, files, { plaintext, redirect } = {}) {
    const scratch = join(dir, `fixture-${++index}`);
    const folder = join(scratch, 'package');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
    for (const [file, source] of Object.entries(files)) {
      const path = join(folder, file);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, source);
    }
    const archive = join(scratch, 'package.tgz');
    await tar.c({ cwd: scratch, file: archive, gzip: true }, ['package']);
    const bytes = await readFile(archive);
    const route = `/tarball/${index}.tgz`;
    archives.set(route, redirect ? insecureTarball : bytes);
    const packument = metadata.get(manifest.name) ?? {
      name: manifest.name,
      'dist-tags': {},
      versions: {},
    };
    packument.versions[manifest.version] = {
      ...manifest,
      dist: {
        integrity:
          'sha512-' + createHash('sha512').update(bytes).digest('base64'),
        tarball: plaintext ? insecureTarball : new URL(route, registry).href,
      },
    };
    packument['dist-tags'].latest = manifest.version;
    metadata.set(manifest.name, packument);
  }

  await publish(
    { name: dep, version: '1.0.0', type: 'module', exports: './index.js' },
    { 'index.js': 'export default "dependency";' },
  );
  async function plugin(version, config = {}) {
    const log = JSON.stringify(events);
    const normal = `
      import dep from ${JSON.stringify(dep)};
      import { appendFileSync } from 'node:fs';
      export default { inject: ['clock'], apply(ctx) {
        ctx.effect(() => {
          appendFileSync(${log}, 'start ${version} ' + dep + '\\n');
          return () => appendFileSync(${log}, 'stop ${version}\\n');
        });
      } };
    `;
    const manifest = {
      id: pluginId,
      apiVersion: 1,
      host: './' + hostFile,
      ...config.kem,
    };
    await publish(
      {
        name,
        version,
        type: 'module',
        scripts: {
          preinstall: 'node lifecycle.cjs',
          postinstall: 'node lifecycle.cjs',
        },
        dependencies: { [dep]: '1.0.0' },
        kem: {
          manifest: './manifest.json',
          ...(config.configuration !== undefined && {
            configuration: './config.json',
          }),
        },
      },
      {
        'manifest.json': JSON.stringify(manifest),
        ...(config.configuration !== undefined && {
          'config.json': JSON.stringify(config.configuration),
        }),
        [hostFile]: config.source ?? normal,
        ...config.files,
        'lifecycle.cjs': `require('node:fs').writeFileSync(${JSON.stringify(lifecycle)}, 'ran');`,
      },
      config,
    );
    return { id: pluginId, name, version, registry, apiVersion: 1 };
  }
  return {
    file,
    market,
    inventory,
    manual,
    events,
    lifecycle,
    requests,
    plugin,
    insecureRequests: () => insecureRequests,
  };
}

function entry(runtime) {
  return runtime.snapshot().plugins.find((p) => p.id === id);
}

test('serializes market installs and upgrades, retains old files, and activates on reboot', async (t) => {
  const f = await fixture(t);
  const client = { root: './dist', entry: './client.js', label: 'Player' };
  const entryCode = 'export { default } from "./chunks/player.js";';
  const firstCode = 'export default "v1";';
  const nextCode = 'export default "v2";';
  const image = Buffer.from([0, 128, 255, 10]);
  const files = (chunk) => ({
    'dist/client.js': entryCode,
    'dist/chunks/player.js': chunk,
    'dist/assets/player.png': image,
  });
  const first = await f.plugin('1.0.0', {
    kem: { client },
    files: files(firstCode),
  });
  const next = await f.plugin('2.0.0', {
    kem: { client: { ...client, requires: ['diagnostics'] } },
    files: files(nextCode),
  });
  let firstRevision, nextRevision;
  const manual = '[{"id":"manual","name":"./manual.mjs","disabled":true}]';
  await writeFile(f.manual, manual);
  const runtime = await bootHost(f.file);
  try {
    assert.deepEqual(runtime.marketInstalled(), {});
    assert.deepEqual(f.requests, []);
    const [result] = await Promise.all([
      runtime.installMarket(first),
      runtime.installMarket(first),
    ]);
    assert.equal(result.plugins.find((p) => p.id === id).state, 'active');
    firstRevision = entry(runtime).client.revision;
    assert.match(firstRevision, /^[a-f0-9]{64}$/);
    assert.deepEqual(entry(runtime).client, {
      entry: 'client.js',
      label: 'Player',
      version: '1.0.0',
      revision: firstRevision,
    });
    assert.deepEqual(
      await runtime.clientResource(id, '1.0.0', firstRevision, 'client.js'),
      {
        bytes: Buffer.from(entryCode),
        contentType: 'text/javascript; charset=utf-8',
      },
    );
    assert.deepEqual(
      await runtime.clientResource(
        id,
        '1.0.0',
        firstRevision,
        'chunks/player.js',
      ),
      {
        bytes: Buffer.from(firstCode),
        contentType: 'text/javascript; charset=utf-8',
      },
    );
    assert.equal(
      await runtime.clientResource(id, '1.0.0', '0'.repeat(64), 'client.js'),
      undefined,
    );
    assert.equal(
      await runtime.clientResource(id, '2.0.0', firstRevision, 'client.js'),
      undefined,
    );
    assert.deepEqual(runtime.marketInstalled(), { [id]: '1.0.0' });
    assert.equal(await readFile(f.events, 'utf8'), 'start 1.0.0 dependency\n');
    assert.match(
      entry(runtime).entry,
      /kem%20market%20%23.*entry%20%23%25\.mjs$/,
    );
    const [prior] = await json(f.inventory);
    const original = join(f.market, prior.directory);
    const oldLock = await readFile(join(original, 'package-lock.json'), 'utf8');
    assert.deepEqual(JSON.parse(oldLock).packages[''].dependencies, {
      [name]: '1.0.0',
    });
    await assert.rejects(readFile(f.lifecycle), { code: 'ENOENT' });

    await runtime.setEnabled(id, false);
    assert.equal(
      await runtime.clientResource(id, '1.0.0', firstRevision, 'client.js'),
      undefined,
    );
    const upgrade = runtime.installMarket(next);
    const enable = runtime.setEnabled(id, true);
    assert.equal(
      (await upgrade).plugins.find((p) => p.id === id).state,
      'disabled',
    );
    assert.equal(
      (await enable).plugins.find((p) => p.id === id).state,
      'active',
    );
    nextRevision = entry(runtime).client.revision;
    // The entry bytes never changed; the nested module changed the revision.
    assert.notEqual(nextRevision, firstRevision);
    const [updated] = await json(f.inventory);
    assert.notEqual(updated.directory, prior.directory);
    assert.equal(
      await readFile(join(original, 'package-lock.json'), 'utf8'),
      oldLock,
    );
    assert.equal(await readFile(f.manual, 'utf8'), manual);
    assert.equal(
      await readFile(f.events, 'utf8'),
      'start 1.0.0 dependency\nstop 1.0.0\nstart 2.0.0 dependency\n',
    );
    assert.deepEqual(runtime.marketInstalled(), { [id]: '2.0.0' });
    assert.equal(
      (await readdir(f.market)).filter((file) => file.startsWith('install-'))
        .length,
      2,
    );
  } finally {
    await runtime.dispose();
  }
  const requests = f.requests.length;
  const reopened = await bootHost(f.file);
  try {
    assert.deepEqual(reopened.marketInstalled(), { [id]: '2.0.0' });
    assert.equal(entry(reopened).state, 'active');
    assert.equal(
      reopened.snapshot().plugins.find((p) => p.id === 'manual').state,
      'disabled',
    );
    assert.equal(f.requests.length, requests);
    assert.deepEqual(entry(reopened).client, {
      entry: 'client.js',
      label: 'Player',
      version: '2.0.0',
      revision: nextRevision,
      requires: ['diagnostics'],
    });
    assert.deepEqual(
      reopened.snapshot().clientGraph.entries.find((row) => row.id === id),
      {
        id,
        kind: 'market',
        version: '2.0.0',
        revision: nextRevision,
        requires: ['diagnostics'],
      },
    );
    assert.equal(
      await reopened.clientResource(id, '1.0.0', firstRevision, 'client.js'),
      undefined,
    );
    assert.deepEqual(
      await reopened.clientResource(
        id,
        '2.0.0',
        nextRevision,
        'assets/player.png',
      ),
      { bytes: image, contentType: 'image/png' },
    );
    for (const path of [
      '../package.json',
      'package.json',
      hostFile,
      'dist/client.js',
    ])
      assert.equal(
        await reopened.clientResource(id, '2.0.0', nextRevision, path),
        undefined,
      );

    const [installed] = await json(f.inventory);
    const pkg = join(f.market, installed.directory, 'node_modules', name);
    const chunk = join(pkg, 'dist', 'chunks', 'player.js');
    // A same-size disk edit is refused until a reload publishes the new tree.
    await writeFile(chunk, firstCode);
    assert.equal(
      await reopened.clientResource(
        id,
        '2.0.0',
        nextRevision,
        'chunks/player.js',
      ),
      undefined,
    );
    const reloaded = await bootHost(f.file);
    try {
      const revision = entry(reloaded).client.revision;
      assert.equal(revision, firstRevision);
      assert.equal(
        await reloaded.clientResource(id, '2.0.0', nextRevision, 'client.js'),
        undefined,
      );
      assert.deepEqual(
        (
          await reloaded.clientResource(
            id,
            '2.0.0',
            revision,
            'chunks/player.js',
          )
        ).bytes,
        Buffer.from(firstCode),
      );
    } finally {
      await reloaded.dispose();
      await writeFile(chunk, nextCode);
    }

    const gateway = await startGateway('http://localhost:5173', f.file);
    try {
      const { endpoint, token } = gateway.connection;
      function request(overrides = {}, headers = {}) {
        return fetch(endpoint + '/api/client-entry', {
          method: 'POST',
          body: JSON.stringify({
            id,
            version: '2.0.0',
            revision: nextRevision,
            ...overrides,
          }),
          headers: {
            origin: 'http://localhost:5173',
            authorization: `Bearer ${token}`,
            ...headers,
          },
        });
      }
      assert.equal((await request({}, { authorization: '' })).status, 401);
      assert.equal((await request({}, { origin: 'null' })).status, 403);
      assert.equal(
        (await request({ version: '1.0.0', revision: firstRevision })).status,
        404,
      );
      assert.equal((await request({ revision: firstRevision })).status, 404);
      const handoff = await request();
      assert.equal(handoff.status, 200);
      const { path } = await handoff.json();
      assert.match(
        path,
        new RegExp(
          `^/api/client-resource/${id}/2\\.0\\.0/${nextRevision}/[^/]+/client\\.js$`,
        ),
      );
      const url = new URL(path, endpoint);
      const response = await fetch(url); // Native imports cannot send the API bearer.
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type'), /javascript/);
      assert.equal(await response.text(), entryCode);
      const nested = new URL('./chunks/player.js', url);
      const moduleResponse = await fetch(nested);
      assert.equal(moduleResponse.status, 200);
      assert.equal(await moduleResponse.text(), nextCode);
      const asset = await fetch(new URL('./assets/player.png', url));
      assert.equal(asset.status, 200);
      assert.equal(asset.headers.get('content-type'), 'image/png');
      assert.deepEqual(Buffer.from(await asset.arrayBuffer()), image);
      assert.equal((await fetch(new URL('./package.json', url))).status, 404);
      assert.equal(
        (
          await fetch(
            new URL(
              path.replace(/[^/]+\/client\.js$/, 'invalid-grant/client.js'),
              endpoint,
            ),
          )
        ).status,
        404,
      );
      await writeFile(chunk, firstCode);
      try {
        assert.equal((await fetch(nested)).status, 404);
        assert.equal((await fetch(url)).status, 200);
      } finally {
        await writeFile(chunk, nextCode);
      }
    } finally {
      await gateway.close();
    }
    await reopened.uninstallMarket(id);
    assert.equal(
      await reopened.clientResource(id, '2.0.0', nextRevision, 'client.js'),
      undefined,
    );
    assert.deepEqual(reopened.marketInstalled(), {});
    assert.deepEqual(await json(f.inventory), []);
  } finally {
    await reopened.dispose();
  }
});

test('the migrated local-player respects both legacy profile intents on first market install and offline restart', async (t) => {
  const pluginId = 'local-player';
  for (const enabled of [false, true]) {
    await t.test(String(enabled), async (t) => {
      const f = await fixture(t, { pluginId });
      const code = 'export default function player() {};';
      const target = await f.plugin('1.0.0', {
        kem: {
          client: {
            root: './dist',
            entry: './client.js',
            label: 'Local player',
          },
        },
        files: { 'dist/client.js': code },
      });
      await writeFile(f.file, JSON.stringify({ [pluginId]: enabled }));
      const runtime = await bootHost(f.file);
      const state = (runtime) =>
        runtime.snapshot().plugins.find((p) => p.id === pluginId);
      try {
        assert.equal(state(runtime), undefined);
        await runtime.installMarket(target);
        assert.equal(state(runtime).enabled, true);
        assert.equal(state(runtime).state, 'active');
      } finally {
        await runtime.dispose();
      }
      const requests = f.requests.length;
      const reopened = await bootHost(f.file);
      try {
        assert.equal(state(reopened).enabled, true);
        assert.equal(
          (
            await reopened.clientResource(
              pluginId,
              '1.0.0',
              state(reopened).client.revision,
              'client.js',
            )
          )?.bytes.toString(),
          code,
        );
        assert.deepEqual(await json(f.file), { [pluginId]: enabled });
        assert.equal(f.requests.length, requests);
      } finally {
        await reopened.dispose();
      }
    });
  }
});

test('rejects conflicting ownership, invalid packages, and HTTPS downgrades while preserving an installed release', async (t) => {
  const f = await fixture(t);
  const client = { root: './dist', entry: './client.js', label: 'Player' };
  const oldCode = 'export default "previous";';
  const first = await f.plugin('1.0.0', {
    kem: { client },
    files: { 'dist/client.js': oldCode },
  });
  const invalid = await f.plugin('1.1.0', {
    kem: { id: 'other' },
    source: `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(f.lifecycle)}, 'imported');`,
  });
  const badPath = await f.plugin('1.2.0', {
    kem: { host: './other/../' + hostFile },
  });
  const badActivation = await f.plugin('1.3.0', {
    source:
      'export default () => { throw new Error("fixture activation failure"); };',
  });
  const plaintext = await f.plugin('1.4.0', { plaintext: true });
  const redirect = await f.plugin('1.5.0', { redirect: true });
  const goodUpgrade = await f.plugin('1.6.0', {
    kem: { client },
    files: { 'dist/client.js': 'export default "candidate";' },
  });
  const unsafeRoot = await f.plugin('1.7.0', {
    kem: { client, host: './dist/client.js' },
    files: { 'dist/client.js': 'export default () => {};' },
  });
  await writeFile(
    f.manual,
    JSON.stringify([
      { id: 'manual', name: './manual.mjs', disabled: true },
      { id: 'manual-pkg', name: '@kem-install/occupied/host', disabled: true },
    ]),
  );
  const runtime = await bootHost(f.file);
  try {
    for (const [changes, error] of [
      [{ id: 'clock' }, /conflicts with a built-in/],
      [{ id: 'manual' }, /conflicts with.*profile entry/],
      [{ name: '@kem-install/occupied' }, /conflicts with.*profile entry/],
      [{ name: '@kem-install/con.txt' }, /Invalid market install target/],
      [{ name: 'git+https://server/plugin' }, /Invalid market install target/],
      [{ version: '^1.0.0' }, /Invalid market install target/],
      [{ apiVersion: 2 }, /Invalid market install target/],
      [{ registry: 'http://example.org/' }, /HTTPS URL/],
    ]) {
      await assert.rejects(
        runtime.installMarket({ ...first, ...changes }),
        error,
      );
    }
    assert.deepEqual(f.requests, []);
    await runtime.installMarket(first);
    await assert.rejects(
      runtime.installMarket({ ...first, name: 'different' }),
      /already owned/,
    );
    await assert.rejects(
      runtime.installMarket({ ...first, id: 'alias' }),
      /already owned/,
    );
    await assert.rejects(
      runtime.installMarket({ ...first, registry: 'https://elsewhere.test/' }),
      /already owned/,
    );
    const inventory = await readFile(f.inventory, 'utf8');
    const installedEntry = entry(runtime).entry;
    const installedClient = entry(runtime).client;
    for (const [target, error] of [
      [invalid, /Invalid market package manifest/],
      [badPath, /host 包含无效的路径段/],
      [badActivation, /Plugin activation failed/],
      [plaintext, /HTTPS tarball/],
      [redirect, /Market npm requests require HTTPS/i],
      [unsafeRoot, /root must be dedicated to client assets/],
    ]) {
      await assert.rejects(runtime.installMarket(target), error);
      assert.deepEqual(runtime.marketInstalled(), { [id]: '1.0.0' });
      assert.equal(entry(runtime).entry, installedEntry);
      assert.equal(entry(runtime).state, 'active');
      assert.equal(await readFile(f.inventory, 'utf8'), inventory);
    }
    // Fail publication after activation and check that the live entry and disk
    // inventory both still refer to the previous release.
    const fs = require('node:fs/promises');
    const rename = fs.rename;
    const mock = t.mock.method(fs, 'rename', (from, to) => {
      // The host resolves the market root, so compare the publication target by
      // name instead of by the possibly short 8.3 path of the temp directory.
      if (to.endsWith('inventory.json'))
        throw new Error('fixture inventory rename failure');
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        runtime.installMarket(goodUpgrade),
        /fixture inventory rename failure/,
      );
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.deepEqual(runtime.marketInstalled(), { [id]: '1.0.0' });
    assert.equal(entry(runtime).entry, installedEntry);
    assert.equal(entry(runtime).state, 'active');
    assert.equal(await readFile(f.inventory, 'utf8'), inventory);
    assert.deepEqual(entry(runtime).client, installedClient);
    assert.equal(
      (
        await runtime.clientResource(
          id,
          '1.0.0',
          installedClient.revision,
          'client.js',
        )
      )?.bytes.toString(),
      oldCode,
    );
    assert.equal(f.insecureRequests(), 0);
    await assert.rejects(readFile(f.lifecycle), { code: 'ENOENT' });
    assert.equal(
      (await readdir(f.market)).filter(
        (file) => !['.npm-cache', 'inventory.json'].includes(file),
      ).length,
      1,
    );
  } finally {
    await runtime.dispose();
  }
});

test('installing an older release keeps the higher installed version', async (t) => {
  const f = await fixture(t);
  const runtime = await bootHost(f.file);
  try {
    const newer = await f.plugin('2.0.0');
    const older = await f.plugin('1.0.0');
    await runtime.installMarket(newer);
    assert.deepEqual(runtime.marketInstalled(), { [id]: '2.0.0' });
    const before = (await json(f.inventory))[0].directory;
    await runtime.installMarket(older);
    assert.deepEqual(runtime.marketInstalled(), { [id]: '2.0.0' });
    assert.equal((await json(f.inventory))[0].directory, before);
    assert.equal(entry(runtime).metadata.version, '2.0.0');
  } finally {
    await runtime.dispose();
  }
});

test('install under a dev directory updates the packaged release without replacing the dev plugin', async (t) => {
  const f = await fixture(t);
  const devDirectory = join(dirname(f.file), 'dev-plugin');
  await writePluginPackage(devDirectory, {
    name: 'kem-dev-sample',
    version: '2.0.0',
    manifest: { id, apiVersion: 1, host: './host.mjs' },
  });
  setEnv(t, { KEM_DEV_PLUGIN: devDirectory });

  const runtime = await bootHost(f.file);
  try {
    await runtime.installMarket(await f.plugin('1.0.0'));
    assert.deepEqual((await json(f.inventory))[0].version, '1.0.0');
    assert.equal(entry(runtime).metadata.version, '2.0.0');
    assert.deepEqual(runtime.marketInstalled(), {});

    await runtime.installMarket(await f.plugin('1.1.0'));
    assert.equal((await json(f.inventory))[0].version, '1.1.0');
    assert.equal(entry(runtime).metadata.version, '2.0.0');
    assert.deepEqual(runtime.marketInstalled(), {});
  } finally {
    await runtime.dispose();
  }
});

test('uninstall clears a packaged release overridden by a dev directory', async (t) => {
  const f = await fixture(t);
  {
    const installer = await bootHost(f.file);
    try {
      await installer.installMarket(await f.plugin('1.0.0'));
    } finally {
      await installer.dispose();
    }
  }
  assert.deepEqual((await json(f.inventory)).map(({ id }) => id), [id]);

  const devDirectory = join(dirname(f.file), 'dev-plugin');
  await writePluginPackage(devDirectory, {
    name: 'kem-dev-sample',
    version: '2.0.0',
    manifest: { id, apiVersion: 1, host: './host.mjs' },
  });
  setEnv(t, { KEM_DEV_PLUGIN: devDirectory });

  const runtime = await bootHost(f.file);
  try {
    const before = entry(runtime);
    assert.equal(before.metadata.version, '2.0.0');
    assert.deepEqual(runtime.marketInstalled(), {});
    assert.ok(await runtime.uninstallMarket(id));
    assert.equal(entry(runtime).metadata.version, '2.0.0');
    assert.deepEqual(await json(f.inventory), []);
  } finally {
    await runtime.dispose();
  }
});

test('revalidates the managed package real path before boot imports it', async (t) => {
  const f = await fixture(t, { explicitCli: true });
  const runtime = await bootHost(f.file);
  try {
    await runtime.installMarket(await f.plugin('1.0.0'));
  } finally {
    await runtime.dispose();
  }
  const [installed] = await json(f.inventory);
  const pkg = join(f.market, installed.directory, 'node_modules', name);
  const manifest = join(pkg, 'manifest.json');
  const other = join(f.market, 'outside');
  await mkdir(other);
  await writeFile(
    join(other, 'escaped.mjs'),
    `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(f.lifecycle)}, 'escaped');`,
  );
  await symlink(
    other,
    join(pkg, 'outside'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const value = await json(manifest);
  value.host = './outside/escaped.mjs';
  await writeFile(manifest, JSON.stringify(value));
  await assert.rejects(bootHost(f.file), /escapes its directory/);
  await assert.rejects(readFile(f.lifecycle), { code: 'ENOENT' });
});
