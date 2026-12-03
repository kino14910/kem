import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { test } from 'node:test';
import { startGateway } from '../src/host/gateway.ts';
import { clientEntryPath, snapshotPath } from '../src/shared/protocol.ts';
import { writePluginPackage } from './helpers/plugin-package.mjs';

async function writeDevPackage(
  directory,
  { id, version = '1.0.0', requires, clientSource },
) {
  await writePluginPackage(directory, {
    name: `kem-${id}`,
    version,
    manifest: {
      id,
      apiVersion: 1,
      host: './host.mjs',
      category: 'development',
      tags: ['Dev'],
      client: {
        root: './dist',
        entry: './client.js',
        label: `Dev ${id}`,
        ...(requires && { requires }),
      },
    },
  });
  await mkdir(join(directory, 'dist'), { recursive: true });
  await writeFile(join(directory, 'dist', 'client.js'), clientSource);
}

async function withDevEnvironment(t, directories) {
  const previous = process.env.KEM_DEV_PLUGIN;
  process.env.KEM_DEV_PLUGIN = directories.join(delimiter);
  t.after(() => {
    if (previous === undefined) delete process.env.KEM_DEV_PLUGIN;
    else process.env.KEM_DEV_PLUGIN = previous;
  });
}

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
  await writePluginPackage(directory, {
    name: 'kem-dev-sample',
    version,
    manifest: {
      id,
      apiVersion: 1,
      host: './host.mjs',
      category: 'development',
      tags: ['Dev', 'client'],
      client: { root: './dist', entry: './client.js', label: 'Dev sample' },
    },
  });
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

test('KEM_DEV_PLUGIN loads multiple directories and reloads each client independently', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-dev-multi-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const player = join(root, 'player');
  const lyrics = join(root, 'lyrics');
  await writeDevPackage(player, {
    id: 'dev-player',
    clientSource: 'export default () => {};',
  });
  await writeDevPackage(lyrics, {
    id: 'dev-lyrics',
    version: '0.1.0',
    requires: ['dev-player'],
    clientSource: 'export default () => 1;',
  });
  await withDevEnvironment(t, [player, lyrics]);

  const gateway = await startGateway('null', join(root, 'profile.json'));
  t.after(() => gateway.close());
  const headers = { Authorization: 'Bearer ' + gateway.connection.token };
  const get = (path) => fetch(gateway.connection.endpoint + path, { headers });
  const runtime = async () => (await get(snapshotPath)).json();

  const snapshot = await runtime();
  assert.deepEqual(
    snapshot.plugins
      .filter((row) => row.source === 'dev')
      .map((row) => row.id)
      .sort(),
    ['dev-lyrics', 'dev-player'],
  );
  const order = snapshot.clientGraph.entries.map((row) => row.id);
  assert.ok(order.indexOf('dev-player') >= 0);
  assert.ok(order.indexOf('dev-player') < order.indexOf('dev-lyrics'));

  const playerRevision = snapshot.plugins.find((row) => row.id === 'dev-player')
    .client.revision;
  const lyricsRevision = snapshot.plugins.find((row) => row.id === 'dev-lyrics')
    .client.revision;

  await writeFile(join(player, 'dist', 'client.js'), 'export default () => 2;');
  const afterPlayer = await waitForRevision(
    runtime,
    'dev-player',
    playerRevision,
  );
  assert.equal(
    afterPlayer.plugins.find((row) => row.id === 'dev-lyrics').client.revision,
    lyricsRevision,
  );

  await writeFile(join(lyrics, 'dist', 'client.js'), 'export default () => 3;');
  const afterLyrics = await waitForRevision(
    runtime,
    'dev-lyrics',
    lyricsRevision,
  );
  assert.notEqual(
    afterLyrics.plugins.find((row) => row.id === 'dev-lyrics').client.revision,
    lyricsRevision,
  );
});

test('an unbuilt dev client does not block boot and loads once built', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-dev-unbuilt-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, 'plugin');
  const id = 'dev-unbuilt';
  await writePluginPackage(directory, {
    name: `kem-${id}`,
    manifest: {
      id,
      apiVersion: 1,
      host: './host.mjs',
      category: 'development',
      tags: ['Dev'],
      client: { root: './dist', entry: './client.js', label: 'Dev unbuilt' },
    },
  });
  await withDevEnvironment(t, [directory]);

  const gateway = await startGateway('null', join(root, 'profile.json'));
  t.after(() => gateway.close());
  const headers = { Authorization: 'Bearer ' + gateway.connection.token };
  const runtime = async () => {
    const response = await fetch(gateway.connection.endpoint + snapshotPath, {
      headers,
    });
    return response.json();
  };

  const initial = await runtime();
  const booting = initial.plugins.find((row) => row.id === id);
  assert.equal(booting?.source, 'dev');
  assert.equal(booting?.state, 'active');
  assert.equal(booting?.client, undefined);

  await mkdir(join(directory, 'dist'), { recursive: true });
  await writeFile(
    join(directory, 'dist', 'client.js'),
    'export default () => 1;',
  );
  const next = await waitForRevision(runtime, id, undefined);
  const loaded = next.plugins.find((row) => row.id === id);
  assert.equal(typeof loaded.client.revision, 'string');
  assert.equal(
    next.clientGraph.entries.find((row) => row.id === id).kind,
    'market',
  );
});

test('duplicate dev plugin ids are rejected before boot', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-dev-duplicate-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const first = join(root, 'first');
  const second = join(root, 'second');
  await writeDevPackage(first, {
    id: 'dev-duplicate',
    clientSource: 'export default () => {};',
  });
  await writeDevPackage(second, {
    id: 'dev-duplicate',
    clientSource: 'export default () => {};',
  });
  await withDevEnvironment(t, [first, second]);

  await assert.rejects(
    startGateway('null', join(root, 'profile.json')),
    /Duplicate dev plugin id: dev-duplicate/,
  );
});
