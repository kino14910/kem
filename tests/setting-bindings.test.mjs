import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { SettingBindingsService } from '../src/client/features/settings/state/setting-bindings.ts';

function snapshot(service) {
  let value;
  service.subscribe((next) => (value = next))();
  return value;
}

function fakeBinding(initial = true) {
  let value = initial;
  let available = true;
  const listeners = new Set();
  const writes = [];
  return {
    writes,
    setAvailable(next) {
      available = next;
      for (const listener of listeners) listener(value);
    },
    binding: {
      key: 'local-lyrics.desktopCaption',
      get: () => value,
      async set(next) {
        writes.push(next);
        if (next === 'fail') throw new Error('磁盘不可写');
        value = next;
        for (const listener of listeners) listener(value);
      },
      available: () => available,
      subscribe(listener) {
        listeners.add(listener);
        listener(value);
        return () => listeners.delete(listener);
      },
    },
  };
}

async function setup(t) {
  const ctx = new Context();
  await ctx.plugin(SettingBindingsService);
  t.after(() => ctx.fiber.dispose());
  return ctx;
}

test('bindings publish live values and disappear with their fiber', async (t) => {
  const ctx = await setup(t);
  assert.equal(snapshot(ctx.settingBindings).size, 0);

  const fake = fakeBinding(false);
  const owner = ctx.plugin({
    inject: ['settingBindings'],
    apply(child) {
      child.settingBindings.bind(fake.binding);
    },
  });
  await owner.await();
  const bound = snapshot(ctx.settingBindings).get(
    'local-lyrics.desktopCaption',
  );
  assert.equal(bound.value, false);
  assert.equal(bound.available, true);

  fake.setAvailable(false);
  assert.equal(
    snapshot(ctx.settingBindings).get('local-lyrics.desktopCaption').available,
    false,
  );

  await owner.dispose();
  assert.equal(snapshot(ctx.settingBindings).size, 0);
});

test('service set writes through the binding and re-reads the real value', async (t) => {
  const ctx = await setup(t);
  const fake = fakeBinding(true);
  const owner = ctx.plugin({
    inject: ['settingBindings'],
    apply(child) {
      child.settingBindings.bind(fake.binding);
    },
  });
  await owner.await();

  await ctx.settingBindings.set('local-lyrics.desktopCaption', false);
  assert.deepEqual(fake.writes, [false]);
  assert.equal(
    snapshot(ctx.settingBindings).get('local-lyrics.desktopCaption').value,
    false,
  );

  await assert.rejects(
    ctx.settingBindings.set('local-lyrics.desktopCaption', 'fail'),
    /磁盘不可写/,
  );
  assert.equal(
    snapshot(ctx.settingBindings).get('local-lyrics.desktopCaption').value,
    false,
  );
  await assert.rejects(
    ctx.settingBindings.set('other.missing', true),
    /未绑定的插件设置/,
  );
  await owner.dispose();
});

test('duplicate keys are rejected across fibers', async (t) => {
  const ctx = await setup(t);
  const owner = ctx.plugin({
    inject: ['settingBindings'],
    apply(child) {
      child.settingBindings.bind(fakeBinding().binding);
    },
  });
  await owner.await();
  await assert.rejects(
    ctx
      .plugin({
        inject: ['settingBindings'],
        apply(child) {
          child.settingBindings.bind(fakeBinding().binding);
        },
      })
      .await(),
    /已有绑定/,
  );
  await owner.dispose();
  assert.equal(snapshot(ctx.settingBindings).size, 0);
});

test('invalid keys and incomplete bindings are rejected', async (t) => {
  const ctx = await setup(t);
  assert.throws(
    () =>
      ctx.settingBindings.bind({
        key: 'workbench.darkMode',
        get: () => true,
        set: () => {},
        subscribe: () => () => {},
      }),
    /无效的插件设置键/,
  );
  assert.throws(
    () =>
      ctx.settingBindings.bind({
        key: 'local-lyrics.desktopCaption',
        get: () => true,
      }),
    /缺少 get\/set\/subscribe/,
  );
});
