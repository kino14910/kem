import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { bootHost } from '../src/host/runtime.ts';
import { startGateway } from '../src/host/gateway.ts';
import { entryPath, snapshotPath } from '../src/shared/protocol.ts';

test('Loader suspends dependents, persists intent, and reapplies on service return', async (t) => {
  const file = join(
    await mkdtemp(join(tmpdir(), 'kem-profile-')),
    'profile.json',
  );
  const first = await bootHost(file);
  assert.ok(first.snapshot().report);
  const clock = first
    .snapshot()
    .plugins.find((plugin) => plugin.id === 'clock');
  assert.equal(clock.entry, 'cordis:clock');
  assert.equal(clock.source, 'builtin');
  const stopped = await first.setEnabled('clock', false);
  assert.equal(
    stopped.plugins.find((p) => p.id === 'diagnostics').state,
    'pending',
  );
  assert.equal(stopped.report, null);
  await first.dispose();
  const next = await bootHost(file);
  t.after(() => next.dispose());
  assert.equal(next.snapshot().report, null);
  assert.ok((await next.setEnabled('clock', true)).report);
  await Promise.all([
    next.setEnabled('clock', false),
    next.setEnabled('clock', true),
  ]);
  assert.ok(next.snapshot().report);
  const composition = JSON.parse(
    await readFile(join(dirname(file), 'composition.json'), 'utf8'),
  );
  assert.equal(
    composition.patch.some((row) => row.id === 'clock'),
    false,
  );
});

test('profile module config reaches apply and its effect is cleaned on disable', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'kem-module-'));
  const log = join(dir, 'events');
  await writeFile(
    join(dir, 'plugin.mjs'),
    `import {appendFileSync} from 'node:fs';
    export default {inject: ['clock'], apply(ctx, config) {
      ctx.effect(() => { appendFileSync(config.log, 'start\\n'); return () => appendFileSync(config.log, 'stop\\n'); });
    }};`,
  );
  await writeFile(
    join(dir, 'plugins.json'),
    JSON.stringify([{ id: 'sample', name: './plugin.mjs', config: { log } }]),
  );
  const host = await bootHost(join(dir, 'profile.json'));
  t.after(() => host.dispose());
  assert.deepEqual(
    host.snapshot().plugins.find((p) => p.id === 'sample'),
    {
      id: 'sample',
      entry: './plugin.mjs',
      source: 'profile',
      bundle: 'profile',
      patched: true,
      enabled: true,
      state: 'active',
    },
  );
  await host.setEnabled('sample', false);
  assert.equal(await readFile(log, 'utf8'), 'start\nstop\n');
});

test('gateway serves an authenticated snapshot and closes its listener', async () => {
  const origin = 'http://localhost:5173';
  const gateway = await startGateway(origin);
  const { endpoint, token } = gateway.connection;
  const headers = { authorization: `Bearer ${token}`, origin };
  try {
    assert.equal(
      (await (await fetch(endpoint + snapshotPath, { headers })).json()).plugins
        .length,
      2,
    );
    assert.equal(
      (
        await fetch(endpoint + entryPath('unknown', false), {
          method: 'POST',
          headers,
        })
      ).status,
      404,
    );
    assert.equal(
      (
        await (
          await fetch(endpoint + entryPath('clock', false), {
            method: 'POST',
            headers,
          })
        ).json()
      ).report,
      null,
    );
  } finally {
    await gateway.close();
  }
  await assert.rejects(fetch(endpoint + snapshotPath));
});

test('an invalid external module remains manageable without taking down other entries', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'kem-broken-'));
  await writeFile(
    join(dir, 'plugins.json'),
    JSON.stringify([{ id: 'broken', name: './absent.mjs' }]),
  );
  const host = await bootHost(join(dir, 'profile.json'));
  t.after(() => host.dispose());
  assert.ok(host.snapshot().report);
  assert.equal(
    host.snapshot().plugins.find((p) => p.id === 'broken').state,
    'failed',
  );
  assert.equal(
    (await host.setEnabled('broken', false)).plugins.find(
      (p) => p.id === 'broken',
    ).state,
    'disabled',
  );
});
