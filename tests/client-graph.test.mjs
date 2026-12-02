import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { bootHost } from '../src/host/runtime.ts';
import { composeClientGraph } from '../src/shared/client-graph.ts';
import {
  createClientPlugins,
  createSnapshotConsumer,
} from '../src/client/runtime/plugins.ts';

const entry = (id, requires = [], revision = 'v1') => ({
  id,
  kind: 'market',
  version: '1.0.0',
  revision,
  requires,
});
const snapshot = (bootId, revision, rows) => ({
  bootId,
  revision,
  clientGraph: composeClientGraph(rows),
  report: null,
  plugins: rows.map(({ id }) => ({ id })),
});

test('Host declares only active client faces and computes the dependency closure', async (t) => {
  const bundled = {
    apiVersion: 1,
    author: 'test',
    version: '1.0.0',
    description: 'test',
  };
  const host = await bootHost(undefined, {
    viewer: { ...bundled, client: { requires: ['provider'] } },
    provider: { ...bundled, client: {} },
    headless: { ...bundled },
  });
  t.after(() => host.dispose());
  assert.deepEqual(
    host.snapshot().clientGraph.entries.map((row) => row.id),
    ['diagnostics', 'provider', 'viewer'],
  );
  const { clientGraph, plugins } = await host.setEnabled('provider', false);
  assert.equal(plugins.find((p) => p.id === 'viewer').state, 'active');
  assert.deepEqual(
    clientGraph.entries.map((x) => x.id),
    ['diagnostics'],
  );
  assert.match(clientGraph.blocked[0].error, /provider/);
  const cycle = composeClientGraph([
    entry('a', ['b']),
    entry('b', ['a']),
    entry('child', ['a']),
    entry('other'),
  ]);
  assert.deepEqual(
    cycle.entries.map((x) => x.id),
    ['other'],
  );
  assert.equal(cycle.blocked.length, 3);
  assert.ok(cycle.blocked.some((x) => /cycle/.test(x.error)));
});

test('same-version revision replaces just the affected dependency branch; bad graphs and stale generations do not dispose live fibers', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const log = [];
  const reconcile = createClientPlugins(
    ctx,
    {},
    async (id, _version, hash) => (child) => {
      log.push('+' + id + hash);
      child.effect(() => () => {
        log.push('-' + id + hash);
      });
    },
  );
  const sync = createSnapshotConsumer(reconcile, () => {});
  const rows = [entry('player', ['service']), entry('service'), entry('other')];
  await sync(snapshot('a', 1, rows));
  assert.deepEqual(log, ['+servicev1', '+playerv1', '+otherv1']);
  log.length = 0;
  const rebuilt = [rows[0], entry('service', [], 'v2'), rows[2]];
  await sync(snapshot('a', 2, rebuilt));
  assert.deepEqual(log, ['-playerv1', '-servicev1', '+servicev2', '+playerv1']);
  log.length = 0;
  const invalid = snapshot('a', 3, rows);
  invalid.clientGraph.entries.reverse();
  await assert.rejects(sync(invalid), /Invalid client graph/);
  await sync(snapshot('a', 1, []));
  assert.deepEqual(log, []);
  await sync(snapshot('b', 1, []));
  assert.equal((await sync(snapshot('a', 100, rows))).bootId, 'b');
  assert.deepEqual(log, ['-otherv1', '-playerv1', '-servicev2']);
});

test('one failed module blocks its consumers locally and retries without restarting healthy modules', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  let unavailable = true;
  const loaded = [];
  const reconcile = createClientPlugins(ctx, {}, async (id) => {
    loaded.push(id);
    if (id === 'base' && unavailable) throw new Error('missing artifact');
    return () => {};
  });
  const wire = snapshot('a', 1, [
    entry('consumer', ['base']),
    entry('base'),
    entry('other'),
  ]);
  const first = await reconcile(wire);
  assert.match(first.plugins[0].clientError, /prerequisite failed/);
  assert.equal(first.plugins[1].clientError, 'missing artifact');
  assert.ok(wire.plugins.every((row) => !row.clientError));
  unavailable = false;
  assert.ok((await reconcile(wire)).plugins.every((row) => !row.clientError));
  assert.deepEqual(loaded, ['base', 'other', 'base', 'consumer']);
});

test('an autonomous Cordis transition publishes a new committed client graph without a gateway mutation', async (t) => {
  let stop;
  const host = await bootHost(undefined, {
    player: {
      apiVersion: 1,
      version: '1.0.0',
      author: 'test',
      description: 'test',
      client: {},
      host: (ctx) => {
        stop = () => ctx.fiber.dispose();
      },
    },
  });
  t.after(() => host.dispose());
  assert.ok(
    host.snapshot().clientGraph.entries.some((row) => row.id === 'player'),
  );
  const frames = [];
  const unsubscribe = host.subscribe((frame) => frames.push(frame));
  t.after(unsubscribe);
  await stop();
  await host.stableSnapshot();
  assert.ok(frames.length > 0);
  assert.ok(
    !frames.at(-1).clientGraph.entries.some((row) => row.id === 'player'),
  );
  assert.equal(host.snapshot().revision, frames.at(-1).revision);
});

test('a service-only client waits across snapshots, rebinds to a different provider and releases its UI', async (t) => {
  const { SlotService } = await import('../src/client/state/slots.ts');
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(SlotService);
  const events = [];
  const panel = () => {};
  const load = async (id) =>
    id === 'consumer'
      ? {
          inject: ['sound', 'slots'],
          apply(ctx) {
            events.push(ctx.sound);
            ctx.slots.register('consumer', panel);
            ctx.effect(() => () => {
              events.push('release');
            });
          },
        }
      : (ctx) => {
          ctx.provide('sound', id);
        };
  const sync = createClientPlugins(root, {}, load);
  const consumer = entry('consumer');
  const pending = await sync(snapshot('host', 1, [consumer]));
  assert.equal(pending.plugins[0].clientPending, true);
  assert.deepEqual(events, []);
  const active = await sync(snapshot('host', 2, [consumer, entry('alpha')]));
  assert.equal(active.plugins[0].clientPending, undefined);
  let panels;
  const stop = root.slots.entries.subscribe((value) => (panels = value));
  t.after(stop);
  assert.equal(panels.get('consumer'), panel);
  await sync(snapshot('host', 3, [consumer, entry('beta')]));
  assert.deepEqual(events, ['alpha', 'release', 'beta']);
  assert.equal(panels.size, 1);
  await sync(snapshot('host', 4, []));
  assert.equal(panels.size, 0);
  assert.deepEqual(events, ['alpha', 'release', 'beta', 'release']);
});

test('explicit module edges follow an indirectly suspended Fiber and await its async reactivation', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  let starts = 0;
  let stops = 0;
  const sync = createClientPlugins(ctx, {}, async (id) => {
    if (id === 'provider')
      return (child) => {
        child.provide('backend', {});
      };
    if (id === 'facade')
      return {
        inject: ['backend'],
        async apply() {
          await new Promise((resolve) => setImmediate(resolve));
        },
      };
    return (child) => {
      starts++;
      child.effect(() => () => {
        stops++;
      });
    };
  });
  const rows = [entry('facade'), entry('panel', ['facade'])];
  for (const [revision, provider, expected] of [
    [1, true, [1, 0]],
    [2, false, [1, 1]],
    [3, true, [2, 1]],
  ]) {
    const state = await sync(
      snapshot(
        'host',
        revision,
        provider ? [...rows, entry('provider')] : rows,
      ),
    );
    assert.equal(Boolean(state.plugins[1].clientPending), !provider);
    assert.deepEqual([starts, stops], expected);
  }
});
