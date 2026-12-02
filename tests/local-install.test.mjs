import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { startGateway } from '../src/host/gateway.ts';
import { clientEntryPath, entryPath } from '../src/shared/protocol.ts';
const require = createRequire(import.meta.url);
const tar = createRequire(require.resolve('npm/package.json'))('tar');

test('local tarball publishes an authenticated entry and a scoped module directory, not package or API access', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-local-modules-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'package');
  const dist = join(folder, 'dist');
  await mkdir(join(dist, 'sub'), { recursive: true });
  const id = 'sample';
  const version = '1.0.0';
  const manifest = {
    name: 'kem-test-sample',
    version,
    kem: { manifest: './manifest.json' },
  };
  const pluginManifest = {
    id,
    apiVersion: 1,
    host: './host.mjs',
    client: { root: './dist', entry: './sub/main.js', label: 'Sample' },
  };
  await writeFile(join(folder, 'host.mjs'), 'export default () => {};');
  const source = "export { default } from '../feature.mjs';";
  const binary = Buffer.from([0, 0x80, 0xff, 10, 13]);
  await writeFile(join(dist, 'sub', 'main.js'), source);
  await writeFile(join(dist, 'feature.mjs'), 'export default () => {};');
  await writeFile(join(dist, 'cover.png'), binary);
  async function pack() {
    await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
    await writeFile(
      join(folder, 'manifest.json'),
      JSON.stringify(pluginManifest),
    );
    const file = join(root, 'p.tgz');
    await tar.c({ cwd: root, gzip: true, file }, ['package']);
    return readFile(file);
  }
  const profile = join(root, 'profile.json');
  let gateway = await startGateway('null', profile);
  t.after(() => gateway.close());
  const post = (path, body) =>
    fetch(gateway.connection.endpoint + path, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + gateway.connection.token },
      body: Buffer.isBuffer(body) ? body : JSON.stringify(body),
    });
  const installed = await post('/api/market/local', await pack());
  assert.equal(installed.status, 200);
  const snapshot = await installed.json();
  const { client } = snapshot.plugins.find((p) => p.id === id);
  assert.equal(client.entry, 'sub/main.js');
  assert.match(client.revision, /^[0-9a-f]{64}$/);
  const target = { id, version, revision: client.revision };
  const getEntry = async () => {
    const r = await post(clientEntryPath, target);
    assert.equal(r.status, 200);
    return gateway.connection.endpoint + (await r.json()).path;
  };
  const entry = await getEntry();
  assert.ok(!entry.includes(gateway.connection.token));
  const module = await fetch(entry, { headers: { origin: 'null' } });
  assert.equal(module.status, 200);
  assert.match(module.headers.get('Content-Type'), /javascript/);
  assert.equal(module.headers.get('Access-Control-Allow-Origin'), 'null');
  assert.equal(await module.text(), source);
  const fileModule = await fetch(entry, { headers: { origin: 'file://' } });
  assert.equal(fileModule.status, 200);
  assert.equal(
    fileModule.headers.get('Access-Control-Allow-Origin'),
    'file://',
  );
  assert.equal(
    (
      await fetch(gateway.connection.endpoint + '/api/runtime', {
        headers: {
          origin: 'file://',
          Authorization: 'Bearer ' + gateway.connection.token,
        },
      })
    ).status,
    403,
  );
  const asset = new URL('../cover.png', entry);
  const image = await fetch(asset);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), binary);
  assert.equal((await fetch(new URL('../host.mjs', entry))).status, 404);
  assert.equal(
    (await fetch(entry, { headers: { origin: 'https://other.test' } })).status,
    403,
  );
  assert.equal(
    (
      await fetch(gateway.connection.endpoint + clientEntryPath, {
        method: 'POST',
        body: JSON.stringify(target),
      })
    ).status,
    401,
  );
  assert.equal(
    (await post(clientEntryPath, { ...target, revision: 'a'.repeat(64) }))
      .status,
    404,
  );
  assert.equal((await post(entryPath(id, false))).status, 200);
  assert.equal((await fetch(asset)).status, 404);
  assert.equal((await post(clientEntryPath, target)).status, 404);
  assert.equal((await post(entryPath(id, true))).status, 200);
  manifest.version = '2.0.0';
  pluginManifest.client.entry = './missing.mjs';
  assert.equal((await post('/api/market/local', await pack())).status, 400);
  assert.equal((await fetch(asset)).status, 200);
  await gateway.close();
  gateway = await startGateway('null', profile);
  const next = await getEntry();
  assert.notEqual(new URL(next).pathname, new URL(entry).pathname);
  assert.equal(
    (await post('/api/market/uninstall', { id, version })).status,
    200,
  );
  assert.equal((await fetch(next)).status, 404);
});
