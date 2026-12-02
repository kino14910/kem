import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { startGateway } from '../src/host/gateway.ts';
import { entryPath, eventsPath, snapshotPath } from '../src/shared/protocol.ts';

async function profile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'kem-sync-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'profile.json');
}

function parseFrame(frame) {
  let name = 'message';
  let data = '';
  for (const line of frame.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) name = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  return data ? { name, data: JSON.parse(data) } : undefined;
}

async function openEvents(
  endpoint,
  token,
  { signal = AbortSignal.timeout(5_000), headers } = {},
) {
  const response = await fetch(endpoint + eventsPath, {
    signal,
    headers: { authorization: `Bearer ${token}`, ...headers },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function next() {
    while (true) {
      const index = buffer.indexOf('\n\n');
      if (index >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const event = parseFrame(frame);
        if (event) return event;
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('Event stream ended');
      buffer += decoder.decode(value, { stream: true });
    }
  }
  return { next, reader, peer: response.headers.get('x-kem-peer') };
}

test('snapshot revision advances and since returns 304', async (t) => {
  const gateway = await startGateway('null', await profile(t));
  t.after(() => gateway.close());
  const { endpoint, token } = gateway.connection;
  const headers = { authorization: `Bearer ${token}` };

  const firstResponse = await fetch(endpoint + snapshotPath, { headers });
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json();
  assert.equal(typeof first.bootId, 'string');
  assert.equal(first.revision, 1);

  const unchanged = await fetch(
    endpoint + snapshotPath + `?since=${first.revision}`,
    { headers },
  );
  assert.equal(unchanged.status, 304);
  await unchanged.arrayBuffer();

  const sameBoot = await fetch(
    endpoint + snapshotPath + `?since=${first.revision}&boot=${first.bootId}`,
    { headers },
  );
  assert.equal(sameBoot.status, 304);
  await sameBoot.arrayBuffer();

  const otherBoot = await fetch(
    endpoint + snapshotPath + `?since=${first.revision}&boot=other`,
    { headers },
  );
  assert.equal(otherBoot.status, 200);
  await otherBoot.arrayBuffer();

  const toggledResponse = await fetch(endpoint + entryPath('clock', false), {
    method: 'POST',
    headers,
  });
  assert.equal(toggledResponse.status, 200);
  const toggled = await toggledResponse.json();
  assert.ok(toggled.revision > first.revision);

  const changed = await (
    await fetch(endpoint + snapshotPath + `?since=${first.revision}`, {
      headers,
    })
  ).json();
  assert.equal(changed.bootId, first.bootId);
  assert.equal(changed.revision, toggled.revision);
  assert.equal(changed.report, null);

  assert.equal(
    (
      await fetch(endpoint + snapshotPath + '?since=invalid', {
        headers,
      })
    ).status,
    400,
  );
  assert.equal((await fetch(endpoint + eventsPath)).status, 401);
});

async function toggle({ endpoint, token }, id, enabled) {
  const response = await fetch(endpoint + entryPath(id, enabled), {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  return response.json();
}

test('opening, update, and reconnect frames contain complete committed snapshots', async (t) => {
  const gateway = await startGateway('null', await profile(t));
  try {
    const { endpoint, token } = gateway.connection;
    const headers = { authorization: `Bearer ${token}` };
    const first = await (
      await fetch(endpoint + snapshotPath, { headers })
    ).json();

    const a = await openEvents(endpoint, token);
    const b = await openEvents(endpoint, token);
    assert.notEqual(a.peer, b.peer);
    assert.deepEqual(await a.next(), { name: 'snapshot', data: first });
    assert.deepEqual(await b.next(), { name: 'snapshot', data: first });
    assert.ok(first.clientGraph.entries.some(({ id }) => id === 'diagnostics'));
    await b.reader.cancel();

    const stopped = await toggle(gateway.connection, 'clock', false);
    assert.deepEqual(await a.next(), { name: 'snapshot', data: stopped });
    assert.equal(stopped.report, null);
    assert.deepEqual(stopped.clientGraph, { entries: [], blocked: [] });

    const reconnected = await openEvents(endpoint, token);
    assert.deepEqual(await reconnected.next(), {
      name: 'snapshot',
      data: stopped,
    });
    const started = await toggle(gateway.connection, 'clock', true);
    assert.deepEqual(await a.next(), { name: 'snapshot', data: started });
    assert.deepEqual(await reconnected.next(), {
      name: 'snapshot',
      data: started,
    });
    await reconnected.reader.cancel();
    const ended = a.reader.read().then(
      ({ done }) => done,
      () => true,
    );
    await gateway.close();
    assert.ok(await ended);
  } finally {
    await gateway.close();
  }
});

async function snapshotsDuringChange(
  gateway,
  entered,
  release,
  mutate,
  timeout = 10_000,
) {
  const { endpoint, token } = gateway.connection;
  const signal = AbortSignal.timeout(timeout);
  const a = await openEvents(endpoint, token, { signal });
  const before = await a.next();
  assert.equal(before.name, 'snapshot');
  const result = mutate();
  let b;
  try {
    await Promise.race([
      entered,
      result.then(() =>
        assert.fail('operation finished before entering the gate'),
      ),
    ]);
    b = await openEvents(endpoint, token, { signal });
    assert.deepEqual(await b.next(), before);
  } finally {
    release();
  }
  const after = await result;
  assert.equal(after.revision, before.data.revision + 1);
  assert.deepEqual(await a.next(), { name: 'snapshot', data: after });
  assert.deepEqual(await b.next(), { name: 'snapshot', data: after });
  await Promise.all([a.reader.cancel(), b.reader.cancel()]);
  return { before: before.data, after };
}

test(
  'opening a peer during awaited startup or shutdown sees the previous commit',
  { timeout: 10_000 },
  async (t) => {
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const stopping = Promise.withResolvers();
    const releaseStop = Promise.withResolvers();
    const gateway = await startGateway('null', await profile(t), {
      delayed: {
        apiVersion: 1,
        author: 'test',
        version: '1.0.0',
        description: 'Gated activation',
        defaultEnabled: false,
        client: {},
        async host(ctx) {
          entered.resolve();
          await release.promise;
          ctx.effect(() => async () => {
            stopping.resolve();
            await releaseStop.promise;
          });
        },
      },
    });
    t.after(async () => {
      release.resolve();
      releaseStop.resolve();
      await gateway.close();
    });
    const { before, after } = await snapshotsDuringChange(
      gateway,
      entered.promise,
      release.resolve,
      () => toggle(gateway.connection, 'delayed', true),
    );
    assert.equal(
      before.plugins.find(({ id }) => id === 'delayed').state,
      'disabled',
    );
    assert.equal(
      after.plugins.find(({ id }) => id === 'delayed').state,
      'active',
    );
    assert.ok(after.clientGraph.entries.some(({ id }) => id === 'delayed'));

    const stopped = await snapshotsDuringChange(
      gateway,
      stopping.promise,
      releaseStop.resolve,
      () => toggle(gateway.connection, 'delayed', false),
    );
    assert.deepEqual(stopped.before, after);
    assert.equal(
      stopped.after.plugins.find(({ id }) => id === 'delayed').state,
      'disabled',
    );
    assert.ok(
      !stopped.after.clientGraph.entries.some(({ id }) => id === 'delayed'),
    );
  },
);

test(
  'opening a peer during an awaited local installation sees the previous commit',
  { timeout: 60_000 },
  async (t) => {
    const file = await profile(t);
    const root = dirname(file);
    const folder = join(root, 'package');
    const archive = join(root, 'plugin.tgz');
    const require = createRequire(import.meta.url);
    const tar = createRequire(require.resolve('npm/package.json'))('tar');
    const entered = Promise.withResolvers();
    const release = Promise.withResolvers();
    const gate = Symbol.for('kem.test.local-install-gate');
    globalThis[gate] = { entered: entered.resolve, wait: release.promise };
    t.after(() => {
      delete globalThis[gate];
    });
    await mkdir(folder);
    await writeFile(
      join(folder, 'package.json'),
      JSON.stringify({
        name: 'kem-sync-install',
        version: '1.0.0',
        kem: { manifest: './manifest.json' },
      }),
    );
    await writeFile(
      join(folder, 'manifest.json'),
      JSON.stringify({
        id: 'sync-install',
        apiVersion: 1,
        host: './host.mjs',
        client: {
          root: './dist',
          entry: './client.js',
          label: 'Sync install',
        },
      }),
    );
    await writeFile(
      join(folder, 'host.mjs'),
      `export default async () => {
    const gate = globalThis[Symbol.for('kem.test.local-install-gate')];
    gate.entered();
    await gate.wait;
  };`,
    );
    await mkdir(join(folder, 'dist'));
    await writeFile(
      join(folder, 'dist', 'client.js'),
      'export default function () {}',
    );
    await tar.c({ cwd: root, gzip: true, file: archive }, ['package']);
    const body = await readFile(archive);
    const gateway = await startGateway('null', file);
    t.after(async () => {
      release.resolve();
      await gateway.close();
    });
    const { endpoint, token } = gateway.connection;
    const { before, after } = await snapshotsDuringChange(
      gateway,
      entered.promise,
      release.resolve,
      async () => {
        const response = await fetch(endpoint + '/api/market/local', {
          method: 'POST',
          headers: { authorization: `Bearer ${token}` },
          body,
        });
        assert.equal(response.status, 200);
        return response.json();
      },
      60_000,
    );
    assert.ok(!before.plugins.some(({ id }) => id === 'sync-install'));
    assert.ok(
      after.plugins.some(
        ({ id, state }) => id === 'sync-install' && state === 'active',
      ),
    );
    assert.ok(
      after.clientGraph.entries.some(({ id }) => id === 'sync-install'),
    );
  },
);

test('a backpressured peer retains only the latest unsent snapshot', async (t) => {
  const gateway = await startGateway('null', await profile(t));
  t.after(() => gateway.close());
  const { endpoint, token } = gateway.connection;
  const write = ServerResponse.prototype.write;
  let blocked;
  let writes = 0;
  t.mock.method(ServerResponse.prototype, 'write', function (...args) {
    const result = write.apply(this, args);
    if (!this.req.headers['x-test-slow']) return result;
    if (++writes > 1) return result;
    blocked = this;
    return false;
  });

  const slow = await openEvents(endpoint, token, {
    headers: { 'x-test-slow': '1' },
  });
  const fast = await openEvents(endpoint, token);
  const opening = await slow.next();
  assert.deepEqual(await fast.next(), opening);
  let latest;
  for (const enabled of [false, true, false]) {
    latest = await toggle(gateway.connection, 'clock', enabled);
    assert.deepEqual(await fast.next(), { name: 'snapshot', data: latest });
  }
  assert.equal(writes, 1);
  blocked.emit('drain');
  assert.deepEqual(await slow.next(), { name: 'snapshot', data: latest });
  assert.equal(writes, 2);
});
