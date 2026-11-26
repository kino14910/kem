import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { encodeGatewayBody } from '../src/client/gateway-body.ts';
import { createMarketClient } from '../src/client/market.ts';
import { startGateway } from '../src/host/gateway.ts';

const require = createRequire(import.meta.url);
const tar = createRequire(require.resolve('npm/package.json'))('tar');

test('imports a local archive offline, restores its client bundle and rejects invalid replacements', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-local-import-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const folder = join(root, 'package');
  await mkdir(folder);
  const manifest = {
    name: 'kem-local-sample',
    version: '1.0.0',
    kem: {
      id: 'local-sample',
      apiVersion: 1,
      host: './host.mjs',
      client: { entry: './client.js', label: 'Local sample' },
    },
  };
  await writeFile(join(folder, 'host.mjs'), 'export default function() {}');
  await writeFile(join(folder, 'client.js'), 'export default "sample";');
  async function archive() {
    await writeFile(join(folder, 'package.json'), JSON.stringify(manifest));
    const file = join(root, 'plugin.tgz');
    await tar.c({ cwd: root, gzip: true, file }, ['package']);
    return readFile(file);
  }
  const start = () => startGateway('null', join(root, 'profile.json'));
  let gateway = await start();
  try {
    const request = (path, method, body) => {
      const { endpoint, token } = gateway.connection;
      const encoded = encodeGatewayBody(body);
      const headers = new Headers(encoded.headers);
      headers.set('Authorization', `Bearer ${token}`);
      return fetch(endpoint + path, { method, headers, body: encoded.body });
    };
    const post = (action, body) =>
      request(`/api/market/${action}`, 'POST', body);
    const market = createMarketClient(async (path, method = 'GET', body) => {
      const response = await request(path, method, body);
      assert.equal(
        response.status,
        200,
        'Expected the local upload to succeed',
      );
      return response.json();
    });
    const installed = await market.installLocal(
      new File([await archive()], 'plugin.tgz'),
    );
    const plugin = installed.plugins.find((p) => p.id === manifest.kem.id);
    assert.ok(plugin, 'Expected the uploaded plugin in the runtime snapshot');
    assert.equal(plugin.state, 'active');
    assert.equal(plugin.source, 'local');
    assert.deepEqual(plugin.client, {
      label: 'Local sample',
      version: manifest.version,
    });
    const selected = { id: plugin.id, version: manifest.version };
    manifest.version = '2.0.0';
    manifest.kem.client.entry = './missing.js';
    assert.equal(
      (await post('local', new Blob([await archive()]))).status,
      400,
    );
    assert.equal((await post('local', new Blob(['invalid']))).status, 400);
    await gateway.close();
    gateway = await start();
    assert.deepEqual(
      await (await request('/api/client-bundle', 'POST', selected)).json(),
      { code: 'export default "sample";' },
    );
    const removed = await post('uninstall', selected);
    assert.equal(
      (await removed.json()).plugins.some((p) => p.id === plugin.id),
      false,
    );
  } finally {
    await gateway.close();
  }
});
