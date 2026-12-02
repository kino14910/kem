import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { bootHost } from '../src/host/runtime.ts';
import { createClientPlugins } from '../src/client/runtime/plugins.ts';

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

test('desktop caption scopes bind to the plugin fiber and close once', async (t) => {
  const { DesktopService } = await import('../src/sdk/desktop.ts');
  const calls = [];
  let counter = 0;
  const bridge = {
    open: async () => `scope-${++counter}`,
    caption: async (key, text) => calls.push(['caption', key, text]),
    close: async (key) => calls.push(['close', key]),
  };
  const prev = globalThis.window;
  globalThis.window = { kemDesktop: { contributions: bridge } };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(DesktopService);
  const plugin = ctx.plugin({
    inject: ['desktop'],
    async apply(child) {
      const caption = await child.desktop.openCaption();
      await caption.set('当前曲目');
      await caption.set({
        layout: 'split',
        lines: [{ text: '当前' }, { text: '下一句', dim: true, smaller: true }],
      });
    },
  });
  await plugin.await();
  await plugin.dispose();
  assert.deepEqual(calls, [
    ['caption', 'scope-1', '当前曲目'],
    [
      'caption',
      'scope-1',
      {
        layout: 'split',
        lines: [{ text: '当前' }, { text: '下一句', dim: true, smaller: true }],
      },
    ],
    ['close', 'scope-1'],
  ]);
});

test('caption actions are scoped, validated and released with the handle', async (t) => {
  const { DesktopService } = await import('../src/sdk/desktop.ts');
  let emit;
  let unsubscribed = 0;
  const bridge = {
    open: async () => 'scope-1',
    caption: async () => {},
    close: async () => {},
    onAction(listener) {
      emit = listener;
      return () => {
        emit = undefined;
        unsubscribed++;
      };
    },
  };
  const prev = globalThis.window;
  globalThis.window = { kemDesktop: { contributions: bridge } };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  await ctx.plugin(DesktopService);
  const actions = [];
  const plugin = ctx.plugin({
    inject: ['desktop'],
    async apply(child) {
      const caption = await child.desktop.openCaption();
      const stop = caption.onAction((action) => actions.push(action));
      emit('other-scope', { type: 'close' });
      emit('scope-1', { type: 'line-mode', dual: true });
      assert.equal(typeof stop, 'function');
    },
  });
  await plugin.await();
  assert.deepEqual(actions, [{ type: 'line-mode', dual: true }]);
  await plugin.dispose();
  assert.equal(emit, undefined);
  assert.equal(unsubscribed, 1);
});

test('a late desktop open is closed when the plugin unloads first', async (t) => {
  const { DesktopService } = await import('../src/sdk/desktop.ts');
  const closed = [];
  let finish;
  const bridge = {
    open: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    caption: async () => {},
    close: async (key) => {
      closed.push(key);
    },
  };
  const prev = globalThis.window;
  globalThis.window = { kemDesktop: { contributions: bridge } };
  t.after(() => {
    if (prev === undefined) delete globalThis.window;
    else globalThis.window = prev;
  });
  const ctx = new Context();
  t.after(() => ctx.fiber.dispose());
  let opening;
  await ctx.plugin(DesktopService);
  const plugin = ctx.plugin({
    inject: ['desktop'],
    apply(child) {
      opening = child.desktop.openCaption();
    },
  });
  await plugin.await();
  const stopped = plugin.dispose();
  finish('late');
  await assert.rejects(opening, /closed/);
  await stopped;
  assert.deepEqual(closed, ['late']);
});
