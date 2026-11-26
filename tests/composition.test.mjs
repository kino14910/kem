import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { bootHost, dumpComposition } from '../src/host/runtime.ts';

const profile = (directory) => join(directory, 'profile.json');

test('legacy plugin list and enable map become one ordered patch', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'plugins.json'),
    JSON.stringify([
      { id: 'sample', name: './plugin.mjs', config: { x: 1 }, disabled: true },
    ]),
  );
  await writeFile(
    profile(directory),
    JSON.stringify({ sample: true, future: false }),
  );

  const dump = await dumpComposition(profile(directory));
  assert.equal(dump.source, 'legacy');
  assert.deepEqual(
    dump.rows.map(({ id, bundle, origin, disabled, patched }) => ({
      id,
      bundle,
      origin,
      disabled,
      ...(patched && { patched: true }),
    })),
    [
      { id: 'clock', bundle: 'kem', origin: 'builtin', disabled: false },
      {
        id: 'diagnostics',
        bundle: 'kem',
        origin: 'builtin',
        disabled: false,
      },
      {
        id: 'sample',
        bundle: 'profile',
        origin: 'profile',
        disabled: false,
        patched: true,
      },
    ],
  );
  assert.deepEqual(dump.pending, [{ id: 'future', disabled: true }]);
  assert.deepEqual(dump.diagnostics, []);
});

test('composition patch overrides builtins and inserts profile rows', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'composition.json'),
    JSON.stringify({
      version: 1,
      patch: [
        { id: 'clock', disabled: true },
        { id: 'sample', name: './plugin.mjs', config: { x: 1 } },
      ],
    }),
  );

  const dump = await dumpComposition(profile(directory));
  assert.equal(dump.source, 'composition');
  const clock = dump.rows.find(({ id }) => id === 'clock');
  assert.equal(clock.disabled, true);
  assert.equal(clock.patched, true);
  const sample = dump.rows.find(({ id }) => id === 'sample');
  assert.equal(sample.bundle, 'profile');
  assert.equal(sample.disabled, false);
  assert.deepEqual(dump.diagnostics, []);
});

test('composition file wins over legacy plugin files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'plugins.json'),
    JSON.stringify([{ id: 'legacy', name: './legacy.mjs' }]),
  );
  await writeFile(
    join(directory, 'composition.json'),
    JSON.stringify({ version: 1, patch: [{ id: 'clock', disabled: true }] }),
  );

  const dump = await dumpComposition(profile(directory));
  assert.equal(dump.source, 'composition');
  assert.equal(
    dump.rows.some(({ id }) => id === 'legacy'),
    false,
  );
  assert.equal(dump.rows.find(({ id }) => id === 'clock').disabled, true);
});

test('invalid patch rows are reported and block boot', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'composition.json'),
    JSON.stringify({
      version: 1,
      patch: [{ id: 'clock', name: 'evil.mjs' }],
    }),
  );

  const dump = await dumpComposition(profile(directory));
  assert.ok(
    dump.diagnostics.some(
      ({ level, message }) =>
        level === 'error' && message.includes('cannot change its module'),
    ),
  );
  await assert.rejects(
    bootHost(profile(directory)),
    /Invalid plugin composition/,
  );
});

test('toggling a profile insert keeps its row and config', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'plugin.mjs'),
    'export default { apply() {} };\n',
  );
  await writeFile(
    join(directory, 'composition.json'),
    JSON.stringify({
      version: 1,
      patch: [{ id: 'sample', name: './plugin.mjs', config: { x: 1 } }],
    }),
  );

  const host = await bootHost(profile(directory));
  t.after(() => host.dispose());
  await host.setEnabled('sample', false);
  let data = JSON.parse(
    await readFile(
      join(dirname(profile(directory)), 'composition.json'),
      'utf8',
    ),
  );
  assert.deepEqual(data.patch, [
    { id: 'sample', name: './plugin.mjs', config: { x: 1 }, disabled: true },
  ]);

  await host.setEnabled('sample', true);
  data = JSON.parse(
    await readFile(
      join(dirname(profile(directory)), 'composition.json'),
      'utf8',
    ),
  );
  assert.deepEqual(data.patch, [
    { id: 'sample', name: './plugin.mjs', config: { x: 1 } },
  ]);
});

test('boot persists a minimal patch and removes redundant overrides', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = profile(directory);
  const host = await bootHost(file);
  t.after(() => host.dispose());

  await host.setEnabled('clock', false);
  let data = JSON.parse(
    await readFile(join(dirname(file), 'composition.json'), 'utf8'),
  );
  assert.deepEqual(data.patch, [{ id: 'clock', disabled: true }]);

  await host.setEnabled('clock', true);
  data = JSON.parse(
    await readFile(join(dirname(file), 'composition.json'), 'utf8'),
  );
  assert.deepEqual(data.patch, []);
});
