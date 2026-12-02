import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { get } from 'svelte/store';
import { NavRailService } from '../src/client/state/nav-rail.ts';

test('plugins own their entries and disposal falls back to a live page', async (t) => {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(NavRailService);
  const rail = root.navRail;
  rail.add({ id: 'home', label: 'Home' });
  let owner;
  const plugin = root.plugin({
    inject: ['navRail'],
    apply(ctx) {
      owner = ctx;
      ctx.navRail.add({ id: 'sample', label: 'Sample' });
    },
  });
  await plugin;
  rail.select('sample');
  await rail.remove('sample');
  assert.equal(get(rail).active.id, 'sample');
  await owner.navRail.remove('sample');
  assert.equal(get(rail).active.id, 'home');
  const dispose = owner.navRail.add({
    id: 'sample',
    label: 'Sample',
    placement: 'footer',
  });
  assert.throws(() => rail.add({ id: 'sample', label: 'Duplicate' }));
  await plugin.dispose();
  rail.add({ id: 'sample', label: 'Reused' });
  await dispose();
  assert.deepEqual(
    get(rail).items.map((item) => item.label),
    ['Home', 'Reused'],
  );
});
