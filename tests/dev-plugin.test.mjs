import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startGateway } from '../src/host/gateway.ts';
import { clientEntryPath, snapshotPath } from '../src/shared/protocol.ts';

async function waitForRevision(read, id, previous, timeout = 5000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    const snapshot = await read();
    const row = snapshot.plugins.find(
      (plugin) => plugin.id === id && plugin.client?.revision !== previous,
    );
    if (row) return snapshot;
  }
  throw new Error('Timed out waiting for the dev client revision');
}

test('KEM_DEV_PLUGIN serves a built client directory and reloads it on change', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-dev-plugin-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'plugin');
  const dist = join(directory, 'dist');
  await mkdir(dist, { recursive: true });
  const id = 'dev-sample';
  const version = '1.0.0';
  await writeFile(
    join(directory, 'package.json'),
    JSON.stringify({
      name: 'kem-dev-sample',
      version,
      author: 'tester',
      kem: {
        id,
        apiVersion: 1,
        host: './host.mjs',
        category: 'development',
        tags: ['Dev', 'client'],
        client: { root: './dist', entry: './client.js', label: 'Dev sample' },
      },
    }),
  );
  await writeFile(
    join(directory, 'host.mjs'),
    'export default { apply() {} };',
  );
  const firstSource = 'export default () => {};';
  const secondSource = 'export default () => 1;';
  await writeFile(join(dist, 'client.js'), firstSource);

  const previousEnv = process.env.KEM_DEV_PLUGIN;
  process.env.KEM_DEV_PLUGIN = directory;
  t.after(() => {
    if (previousEnv === undefined) delete process.env.KEM_DEV_PLUGIN;
    else process.env.KEM_DEV_PLUGIN = previousEnv;
  });
  const gateway = await startGateway('null', join(root, 'profile.json'));
  t.after(() => gateway.close());
  const headers = { Authorization: 'Bearer ' + gateway.connection.token };
  const get = (path) => fetch(gateway.connection.endpoint + path, { headers });
  const post = (path, body) =>
    fetch(gateway.connection.endpoint + path, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
  const runtime = async () => (await get(snapshotPath)).json();

  const snapshot = await runtime();
  const plugin = snapshot.plugins.find((row) => row.id === id);
  assert.equal(plugin.source, 'dev');
  assert.equal(plugin.state, 'active');
  assert.equal(plugin.managed, true);
  assert.deepEqual(plugin.metadata, {
    category: 'development',
    tags: ['dev', 'client'],
    version,
  });
  assert.equal(plugin.client.entry, 'client.js');
  assert.equal(
    snapshot.clientGraph.entries.find((row) => row.id === id).kind,
    'market',
  );

  const target = { id, version, revision: plugin.client.revision };
  const response = await post(clientEntryPath, target);
  assert.equal(response.status, 200);
  const url = gateway.connection.endpoint + (await response.json()).path;
  assert.equal(await (await fetch(url)).text(), firstSource);
  assert.equal((await fetch(url.replace('client.js', 'host.mjs'))).status, 404);

  await writeFile(join(dist, 'client.js'), secondSource);
  const next = await waitForRevision(runtime, id, plugin.client.revision);
  const updated = next.plugins.find((row) => row.id === id);
  assert.notEqual(updated.client.revision, plugin.client.revision);
  const changed = await post(clientEntryPath, {
    id,
    version,
    revision: updated.client.revision,
  });
  assert.equal(changed.status, 200);
  const changedUrl = gateway.connection.endpoint + (await changed.json()).path;
  assert.equal(await (await fetch(changedUrl)).text(), secondSource);
  assert.equal((await fetch(url)).status, 404);
});
