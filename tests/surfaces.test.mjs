import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { SurfaceService } from '../src/client/state/surfaces.ts';

const Footer = () => {};

function snapshot(service) {
  let value;
  service.subscribe((next) => (value = next))();
  return value;
}

// Cordis gates service access on `inject`, so every consumer declares it.
function consumer(body) {
  return { inject: ['surfaces'], apply: body };
}

test('surface contributions follow the owning fiber and only the owner may remove them', async () => {
  const ctx = new Context();
  await ctx.plugin(SurfaceService);
  assert.deepEqual(snapshot(ctx.surfaces), { footer: [], sidebar: [] });

  const owner = ctx.plugin(
    consumer((child) => {
      child.surfaces.register('footer', 'player', Footer);
      child.surfaces.register('sidebar', 'player', Footer);
    }),
  );
  await owner.await();
  assert.deepEqual(
    snapshot(ctx.surfaces).footer.map(({ id, component }) => [id, component]),
    [['player', Footer]],
  );
  assert.equal(snapshot(ctx.surfaces).sidebar.length, 1);

  // A sibling fiber cannot dispose another plugin's contribution.
  await ctx.surfaces.remove('footer', 'player');
  assert.equal(snapshot(ctx.surfaces).footer.length, 1);

  await owner.dispose();
  assert.deepEqual(snapshot(ctx.surfaces), { footer: [], sidebar: [] });
  await ctx.fiber.dispose();
});

test('a surface seat is unique across fibers until its owner is disposed', async () => {
  const ctx = new Context();
  await ctx.plugin(SurfaceService);
  const owner = ctx.plugin(
    consumer((child) => {
      child.surfaces.register('footer', 'player', Footer);
      assert.throws(
        () => child.surfaces.register('footer', 'player', Footer),
        /Duplicate surface contribution: footer:player/,
      );
      // The same id on another surface is a different contribution.
      child.surfaces.register('sidebar', 'player', Footer);
    }),
  );
  await owner.await();
  await assert.rejects(
    ctx
      .plugin(
        consumer((child) => {
          child.surfaces.register('footer', 'player', Footer);
        }),
      )
      .await(),
    /Duplicate surface contribution: footer:player/,
  );
  assert.equal(snapshot(ctx.surfaces).footer.length, 1);
  await owner.dispose();
  assert.deepEqual(snapshot(ctx.surfaces), { footer: [], sidebar: [] });
  const next = ctx.plugin(
    consumer((child) => {
      child.surfaces.register('footer', 'player', Footer);
    }),
  );
  await next.await();
  assert.equal(snapshot(ctx.surfaces).footer.length, 1);
  await ctx.fiber.dispose();
});

test('an empty contribution id is rejected', async () => {
  const ctx = new Context();
  await ctx.plugin(SurfaceService);
  assert.throws(
    () => ctx.surfaces.register('footer', '  ', Footer),
    /requires an id/,
  );
  await ctx.fiber.dispose();
});
