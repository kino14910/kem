import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { TrayService } from '../src/client/state/tray.ts';
import { createTrayProjection } from '../src/client/runtime/tray-projection.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function snapshot(service) {
  let value;
  service.subscribe((next) => (value = next))();
  return value;
}

function item(overrides = {}) {
  return {
    id: 'local-lyrics.desktop',
    label: '桌面歌词',
    type: 'checkbox',
    checked: false,
    enabled: true,
    order: 0,
    ...overrides,
  };
}

async function setup(t) {
  const ctx = new Context();
  await ctx.plugin(TrayService);
  t.after(() => ctx.fiber.dispose());
  return ctx;
}

function consumer(body) {
  return { inject: ['tray'], apply: body };
}

test('items are sorted, visibility-filtered and owned by their fiber', async (t) => {
  const ctx = await setup(t);
  assert.deepEqual(snapshot(ctx.tray), []);

  const owner = ctx.plugin(
    consumer((child) => {
      child.tray.registerItem(item({ id: 'b', order: 2 }));
      child.tray.registerItem(item({ id: 'a', order: 1, label: '副标题' }));
      child.tray.registerItem(item({ id: 'hidden', visible: false }));
    }),
  );
  await owner.await();
  assert.deepEqual(
    snapshot(ctx.tray).map(({ id }) => id),
    ['a', 'b'],
  );
  assert.equal(snapshot(ctx.tray)[0].label, '副标题');

  await assert.rejects(
    ctx
      .plugin(
        consumer((child) => {
          child.tray.registerItem(item({ id: 'a' }));
        }),
      )
      .await(),
    /Duplicate tray item: a/,
  );

  await owner.dispose();
  assert.deepEqual(snapshot(ctx.tray), []);
});

test('updates require the owning fiber and are reflected immediately', async (t) => {
  const ctx = await setup(t);
  let update;
  const owner = ctx.plugin(
    consumer((child) => {
      child.tray.registerItem(item());
      update = (patch) => child.tray.updateItem('local-lyrics.desktop', patch);
    }),
  );
  await owner.await();
  update({ checked: true, label: '桌面歌词（开）' });
  assert.deepEqual(snapshot(ctx.tray), [
    {
      id: 'local-lyrics.desktop',
      label: '桌面歌词（开）',
      type: 'checkbox',
      checked: true,
      enabled: true,
      order: 0,
    },
  ]);

  const sibling = ctx.plugin(
    consumer((child) => {
      child.tray.updateItem('local-lyrics.desktop', { checked: false });
    }),
  );
  await assert.rejects(sibling.await(), /belongs to another plugin/);
  await owner.dispose();
});

test('invoke runs the callback only while visible and enabled', async (t) => {
  const ctx = await setup(t);
  const calls = [];
  let update;
  const owner = ctx.plugin(
    consumer((child) => {
      child.tray.registerItem(item({ onSelect: () => calls.push('select') }));
      update = (patch) => child.tray.updateItem('local-lyrics.desktop', patch);
    }),
  );
  await owner.await();
  await ctx.tray.invoke('local-lyrics.desktop');
  update({ enabled: false });
  await ctx.tray.invoke('local-lyrics.desktop');
  update({ enabled: true, visible: false });
  await ctx.tray.invoke('local-lyrics.desktop');
  update({ visible: true });
  await ctx.tray.invoke('local-lyrics.desktop');
  assert.deepEqual(calls, ['select', 'select']);
  await owner.dispose();
});

test('tray projects and invokes contributed items without a media source', async (t) => {
  const states = [];
  const calls = [];
  const ctx = await setup(t);
  let command;
  ctx.effect(() =>
    createTrayProjection({
      tray: ctx.tray,
      openSettings: () => calls.push('settings'),
      bridge: {
        setState: async (state) => states.push(state),
        ready: async () => {},
        onCommand(listener) {
          command = listener;
          return () => {
            command = undefined;
          };
        },
      },
    }),
  );

  let update;
  const plugin = ctx.plugin({
    inject: ['tray'],
    apply(child) {
      child.tray.registerItem(
        item({ checked: true, onSelect: () => calls.push('item') }),
      );
      update = (patch) => child.tray.updateItem('local-lyrics.desktop', patch);
    },
  });
  await plugin.await();
  await tick();
  await tick();
  assert.equal(states.at(-1).hasPlayer, false);
  assert.deepEqual(states.at(-1).items, [
    {
      id: 'local-lyrics.desktop',
      label: '桌面歌词',
      type: 'checkbox',
      checked: true,
      enabled: true,
      order: 0,
    },
  ]);

  command('item:local-lyrics.desktop');
  command('settings');
  command('next');
  await tick();
  assert.deepEqual(calls, ['item', 'settings']);

  update({ checked: false });
  await tick();
  await tick();
  assert.equal(states.at(-1).items[0].checked, false);

  await plugin.dispose();
  await tick();
  await tick();
  assert.equal(states.at(-1).hasPlayer, false);
  assert.deepEqual(states.at(-1).items, []);
});
