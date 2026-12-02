import assert from 'node:assert/strict';
import { execFile, fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const fixtures = new URL('./fixtures/smoke-market/', import.meta.url);
const preload = new URL('trust-loopback.mjs', fixtures).href;
const generator = fileURLToPath(
  new URL('./generate-market-index.mjs', import.meta.url),
);
const id = 'market-smoke';
const name = 'kem-market-smoke-fixture';
const good = '1.0.0';
const bad = '2.0.0';
const origin = 'null';
const market = '/api/market';

async function pack(directory, exe, npmCli, env, log, version) {
  const cwd = join(directory, version);
  await mkdir(cwd);
  const manifest = {
    name,
    version,
    type: 'module',
    kem: { manifest: './manifest.json' },
  };
  await writeFile(join(cwd, 'package.json'), JSON.stringify(manifest));
  await writeFile(
    join(cwd, 'manifest.json'),
    JSON.stringify({
      id,
      title: 'Market Smoke Fixture',
      apiVersion: 1,
      host: './host.mjs',
    }),
  );
  await writeFile(
    join(cwd, 'host.mjs'),
    `
import { appendFileSync } from 'node:fs';
export default function () {
  appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(version + '\n')});
  ${version === bad ? "throw new Error('Intentional smoke upgrade failure');" : ''}
}
`,
  );
  const { stdout } = await run(
    exe,
    [
      npmCli,
      'pack',
      '--json',
      '--offline',
      '--ignore-scripts',
      '--userconfig=' + join(directory, '.no-user-npmrc'),
      '--globalconfig=' + join(directory, '.no-global-npmrc'),
      '--cache=' + join(directory, 'pack-cache'),
    ],
    { cwd, env, windowsHide: true, timeout: 30_000 },
  );
  const [{ filename }] = JSON.parse(stdout);
  const tarball = await readFile(join(cwd, filename));
  return { manifest, filename, tarball };
}

async function startRegistry(releases) {
  const [cert, key] = await Promise.all(
    ['loopback-cert.pem', 'loopback-key.pem'].map((file) =>
      readFile(new URL(file, fixtures)),
    ),
  );
  const fetched = new Set();
  let index;
  let registry;
  const server = createServer({ cert, key }, (req, res) => {
    const json = (value) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(value));
    };
    if (req.method === 'GET') {
      if (req.url === '/index.json' && index) return json(index);
      if (req.url === `/npm/${name}`) {
        return json({
          name,
          'dist-tags': { latest: good },
          versions: Object.fromEntries(
            releases.map(({ manifest, filename, tarball }) => [
              manifest.version,
              {
                ...manifest,
                dist: {
                  tarball: `${registry}${name}/-/${filename}`,
                  integrity:
                    'sha512-' +
                    createHash('sha512').update(tarball).digest('base64'),
                  shasum: createHash('sha1').update(tarball).digest('hex'),
                },
              },
            ]),
          ),
        });
      }
      for (const release of releases) {
        if (req.url === `/npm/${name}/-/${release.filename}`) {
          fetched.add(release.manifest.version);
          res.setHeader('Content-Type', 'application/octet-stream');
          return res.end(release.tarball);
        }
      }
    }
    res.statusCode = 404;
    json({ error: 'Unknown market fixture endpoint' });
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  const base = `https://127.0.0.1:${server.address().port}`;
  registry = base + '/npm/';
  return {
    source: base + '/index.json',
    registry,
    fetched,
    setIndex: (value) => {
      index = value;
    },
    close: () =>
      new Promise((done) => {
        server.close(done);
        server.closeAllConnections();
      }),
  };
}

async function deadline(promise, ms, message) {
  const controller = new AbortController();
  try {
    return await Promise.race([
      promise,
      delay(ms, undefined, { signal: controller.signal }).then(() => {
        throw new Error(message);
      }),
    ]);
  } finally {
    controller.abort();
  }
}

async function withHost({ exe, host, profile, cwd, env }, use) {
  const child = fork(host, [origin, profile], {
    execPath: exe,
    execArgv: ['--import', preload],
    cwd,
    env,
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
  });
  const closed = new Promise((done) =>
    child.once('close', (code, signal) => done({ code, signal })),
  );
  try {
    const ready = new Promise((done, fail) => {
      child.once('error', fail);
      child.on('message', (message) => {
        if (message?.type === 'ready') done(message.connection);
      });
      void closed.then(({ code, signal }) =>
        fail(new Error(`Host exited before ready (${code ?? signal})`)),
      );
    });
    const { endpoint, token } = await deadline(
      ready,
      15_000,
      'Packaged Host startup timed out',
    );
    assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(token, 'Host provided a gateway token');
    await use(async (path, body, status = 200) => {
      const response = await fetch(endpoint + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Origin: origin,
          ...(body && { 'Content-Type': 'application/json' }),
        },
        body: body && JSON.stringify(body),
        signal: AbortSignal.timeout(45_000),
      });
      const text = await response.text();
      assert.equal(response.status, status, `${path}: ${text}`);
      return JSON.parse(text);
    });
    assert.ok(child.connected, 'Host is alive at shutdown');
    await new Promise((done, fail) =>
      child.send('shutdown', (error) => (error ? fail(error) : done())),
    );
    assert.deepEqual(
      await deadline(closed, 10_000, 'Packaged Host shutdown timed out'),
      { code: 0, signal: null },
    );
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await deadline(closed, 10_000, 'Could not stop packaged Host');
    }
  }
}

function search(request, source) {
  return request(`${market}/search`, {
    source,
    query: 'market smoke',
    page: 1,
    refresh: true,
  });
}

async function plugin(request) {
  return (await request('/api/runtime')).plugins.find(
    (entry) => entry.id === id,
  );
}

async function smoke(options, { source, registry, fetched }, log) {
  await withHost(options, async (request) => {
    assert.deepEqual(await request(`${market}/sources`), { sources: [] });
    assert.deepEqual(await request(`${market}/sources/add`, { source }), {
      sources: [source],
    });
    const results = await search(request, source);
    assert.equal(results.total, 1);
    assert.deepEqual(results.installed, {});
    assert.deepEqual(
      results.items[0].versions,
      [good, bad].map((version) => ({
        id,
        name,
        version,
        registry,
        apiVersion: 1,
      })),
    );
    const installed = await request(`${market}/install`, {
      source,
      ...results.items[0].versions[0],
    });
    assert.deepEqual(installed, { installed: { [id]: good } });
    assert.ok(fetched.has(good), 'npm downloaded the v1 tarball from loopback');
    assert.equal((await plugin(request)).state, 'active');
    assert.equal(await readFile(log, 'utf8'), good + '\n');
    await request(`/api/runtime/${id}/disable`, {});
    assert.equal((await plugin(request)).state, 'disabled');
    console.log('Empty sources, add, discover, and install passed');
  });
  await withHost(options, async (request) => {
    assert.deepEqual(await request(`${market}/sources`), { sources: [source] });
    assert.equal((await plugin(request)).state, 'disabled');
    await request(`/api/runtime/${id}/enable`, {});
    const before = await plugin(request);
    assert.equal(before.state, 'active');
    assert.equal(await readFile(log, 'utf8'), (good + '\n').repeat(2));
    const results = await search(request, source);
    assert.deepEqual(results.installed, { [id]: good });
    const upgrade = results.items[0].versions.find(
      ({ version }) => version === bad,
    );
    assert.ok(upgrade);
    await request(`${market}/install`, { source, ...upgrade }, 500);
    assert.ok(fetched.has(bad), 'npm downloaded the v2 tarball from loopback');
    assert.ok(
      (await readFile(log, 'utf8')).split('\n').includes(bad),
      'v2 reached activation',
    );
    assert.deepEqual(await plugin(request), before);
    assert.deepEqual((await search(request, source)).installed, { [id]: good });
    assert.deepEqual(await request(`${market}/sources/remove`, { source }), {
      sources: [],
    });
    assert.deepEqual(await plugin(request), before);
    console.log(
      'Restart, enable, failed upgrade rollback, and source removal passed',
    );
  });
  const activations = await readFile(log, 'utf8');
  await withHost(options, async (request) => {
    assert.deepEqual(await request(`${market}/sources`), { sources: [] });
    assert.equal((await plugin(request)).state, 'active');
    assert.equal(await readFile(log, 'utf8'), activations + good + '\n');
  });
  console.log('Packaged Host market smoke passed');
}

async function main() {
  const usage =
    'Usage: node scripts/smoke-market.mjs [path-to-packaged-kem.exe]';
  const [argument, ...extra] = process.argv.slice(2);
  if (argument === '--help') return console.log(usage);
  assert.equal(extra.length, 0, usage);
  assert.equal(
    process.platform,
    'win32',
    'This smoke requires a Windows KEM package',
  );
  const exe = resolve(argument ?? 'out/kem-win32-x64/kem.exe');
  const resources = join(dirname(exe), 'resources');
  const asar = join(resources, 'app.asar');
  const host = join(asar, '.vite', 'build', 'host.mjs');
  const npmCli = join(resources, 'npm', 'bin', 'npm-cli.js');
  for (const file of [exe, asar, npmCli]) {
    assert.ok(
      await stat(file).then(
        (info) => info.isFile(),
        () => false,
      ),
      `Package file missing: ${file}. Run pnpm package first.`,
    );
  }
  const temp = await realpath(tmpdir());
  const cwd = await mkdtemp(join(temp, 'kem-market-smoke-'));
  try {
    const cleanEnv = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(?:NODE_|NPM_|KEM_NPM_CLI$|ELECTRON_|.*_PROXY$)/i.test(key),
      ),
    );
    const env = { ...cleanEnv, ELECTRON_RUN_AS_NODE: '1', KEM_NPM_CLI: npmCli };
    const log = join(cwd, 'activations.log');
    const releases = [];
    for (const version of [good, bad])
      releases.push(await pack(cwd, exe, npmCli, env, log, version));
    const fixture = await startRegistry(releases);
    try {
      await run(
        process.execPath,
        [
          '--import',
          preload,
          generator,
          '--registry',
          fixture.registry,
          '--out-dir',
          cwd,
          name,
        ],
        { cwd, env: cleanEnv, timeout: 30_000, windowsHide: true },
      );
      fixture.setIndex(
        JSON.parse(await readFile(join(cwd, 'index.json'), 'utf8')),
      );
      const profile = join(cwd, 'profile', 'profile.json');
      await smoke({ exe, host, profile, cwd, env }, fixture, log);
    } finally {
      await fixture.close();
    }
  } finally {
    const verified = await realpath(cwd);
    assert.equal(
      verified,
      cwd,
      'Smoke temp directory still resolves to its original path',
    );
    assert.equal(
      dirname(verified),
      temp,
      'Smoke temp directory is inside the OS temp folder',
    );
    await rm(verified, { recursive: true, force: true, maxRetries: 3 });
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
