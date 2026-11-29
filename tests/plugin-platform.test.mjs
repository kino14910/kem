import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { bootHost } from '../src/host/runtime.ts';
import { createClientPlugins } from '../src/client/plugins.ts';
import { validateMenu } from '../src/shared/contributions.ts';

const active = (id) => ({ id, source: 'builtin', state: 'active' });
const snapshot = (...plugins) => ({
  bootId: 'test',
  revision: 1,
  plugins,
  report: null,
  clientGraph: {
    entries: plugins
      .filter((p) => p.state === 'active')
      .map(({ id }) => ({
        id,
        kind: 'builtin',
        version: '1',
        revision: '1',
        requires: [],
      })),
    blocked: [],
  },
});

test('bundled plugin obeys defaults, dependency state, and host API version', async (t) => {
  const host = await bootHost(undefined, {
    music: {
      apiVersion: 1,
      author: 'Example',
      version: '1.2.3',
      description: 'Music',
      category: 'media',
      tags: [' Music ', 'music-player'],
      defaultEnabled: false,
      host: { inject: ['clock'], apply() {} },
    },
  });
  t.after(() => host.dispose());
  const music = (state) => state.plugins.find((p) => p.id === 'music');
  assert.equal(music(host.snapshot()).state, 'disabled');
  assert.deepEqual(music(host.snapshot()).metadata, {
    author: 'Example',
    version: '1.2.3',
    category: 'media',
    tags: ['music', 'music-player'],
  });
  assert.equal(music(await host.setEnabled('music', true)).state, 'active');
  assert.equal(music(await host.setEnabled('clock', false)).state, 'pending');
  await assert.rejects(
    bootHost(undefined, { music: { apiVersion: 2 } }),
    /Invalid bundled/,
  );
  await assert.rejects(
    bootHost(undefined, {
      music: {
        apiVersion: 1,
        author: 'Example',
        version: '1.0.0',
        description: 'Music',
        category: 'video',
      },
    }),
    /Invalid plugin category/,
  );
});

test('client errors leave other plugins available; suspend and reactivate release resources once', async (t) => {
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  const events = [];
  const sync = createClientPlugins(ctx, {
    broken: async () => {
      throw Error('missing client');
    },
    music: async () => ({
      apply(ctx) {
        events.push('start');
        ctx.effect(() => () => {
          events.push('stop');
        });
      },
    }),
  });
  const state = await sync(snapshot(active('broken'), active('music')));
  assert.equal(state.plugins[0].clientError, 'missing client');
  await sync(snapshot(active('music')));
  await sync(snapshot({ id: 'music', state: 'pending' }));
  await sync(snapshot(active('music')));
  await sync(snapshot());
  assert.deepEqual(events, ['start', 'stop', 'start', 'stop']);
});

test('menu accepts scoped action data only, rejects duplicate IDs and malformed labels', () => {
  assert.deepEqual(
    validateMenu([{ id: 'play', label: 'Play', enabled: false, role: 'quit' }]),
    [{ id: 'play', label: 'Play', enabled: false }],
  );
  for (const menu of [
    null,
    [{ id: 'x', label: '' }],
    [
      { id: 'x', label: 'A' },
      { id: 'x', label: 'B' },
    ],
    [{ id: 'x', label: 'A', enabled: 'yes' }],
  ])
    assert.throws(() => validateMenu(menu));
});

test('desktop action delivery is scoped and a late open is closed on disposal', async (t) => {
  const { useDesktop } = await import('../src/sdk/desktop.ts');
  const listeners = new Set(),
    closed = [],
    actions = [];
  let counter = 0,
    finish;
  const bridge = {
    open: async () => `scope-${++counter}`,
    close: async (key) => {
      closed.push(key);
    },
    onAction: (callback) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
  };
  const prev = globalThis.window;
  globalThis.window = { kemDesktop: { contributions: bridge } };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
  const ctx = new Context();
  const a = ctx.plugin((c) => {
    void useDesktop(c, (id) => actions.push('a:' + id));
  });
  const b = ctx.plugin((c) => {
    void useDesktop(c, (id) => actions.push('b:' + id));
  });
  await Promise.all([a.await(), b.await()]);
  for (const notify of listeners) notify('scope-2', 'next');
  assert.deepEqual(actions, ['b:next']);
  await a.dispose();
  assert.equal(listeners.size, 1);
  bridge.open = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  let opening;
  const c = ctx.plugin((child) => {
    opening = useDesktop(child, () => {});
  });
  await c.await();
  const stopped = c.dispose();
  finish('late');
  await assert.rejects(opening, /unloaded/);
  await stopped;
  await ctx.fiber.dispose();
  assert.deepEqual(closed, ['scope-1', 'late', 'scope-2']);
  assert.equal(listeners.size, 0);
});
