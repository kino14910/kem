import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  readComposition,
  resolveComposition,
} from '../src/host/composition.ts';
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
  assert.deepEqual(sample.config, { x: 1 });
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

test('ordered layers replace supplied fields and keep unknown overrides pending', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(
    join(directory, 'base.json'),
    JSON.stringify([
      { id: 'later', config: { x: 1 }, disabled: true },
      { id: 'future', config: { x: 1 }, disabled: true },
    ]),
  );
  await writeFile(
    join(directory, 'desktop.json'),
    JSON.stringify([
      { id: 'later', config: { y: 2 } },
      { id: 'future', config: null },
    ]),
  );
  await writeFile(
    join(directory, 'composition.json'),
    JSON.stringify({
      version: 1,
      layers: ['base.json', 'desktop.json'],
      patch: [
        { id: 'later', name: './plugin.mjs' },
        { id: 'future', disabled: false },
      ],
    }),
  );

  assert.deepEqual((await dumpComposition(profile(directory))).layers, [
    'base.json',
    'desktop.json',
  ]);
  const source = await readComposition(profile(directory), []);
  const resolved = resolveComposition([], [], source);
  assert.deepEqual(resolved.rows, [
    {
      id: 'later',
      name: './plugin.mjs',
      config: { y: 2 },
      disabled: true,
      bundle: 'profile',
      origin: 'profile',
      patched: true,
    },
  ]);
  assert.deepEqual(resolved.pending, [
    { id: 'future', config: null, disabled: false },
  ]);
  assert.deepEqual(resolved.diagnostics, []);
  assert.deepEqual(
    (await dumpComposition(profile(directory))).pending,
    resolved.pending,
  );
});

test('toggling overrides and restores layer defaults without writing layer files', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, 'composition.json');
  const layers = ['layers/base.json', 'composition.json.tmp'];
  const originalLayers = [
    '[{"id":"clock","disabled":false},{"id":"sample","disabled":true}]\n',
    '[{"id":"clock","disabled":true}]\n',
  ];
  await mkdir(join(directory, 'layers'));
  for (const [index, layer] of layers.entries())
    await writeFile(join(directory, layer), originalLayers[index]);
  await writeFile(join(directory, 'plugin.mjs'), 'export default () => {};');
  const initial = {
    $schema: './composition-schema.json',
    version: 1,
    layers,
    patch: [{ id: 'sample', name: './plugin.mjs', config: { x: 1 } }],
  };
  const readUserLayer = async () => JSON.parse(await readFile(file, 'utf8'));
  await writeFile(file, JSON.stringify(initial));

  const host = await bootHost(profile(directory));
  try {
    const state = (id) =>
      host.snapshot().plugins.find((row) => row.id === id).state;
    assert.equal(state('clock'), 'disabled');
    assert.equal(state('sample'), 'disabled');
    await host.setEnabled('clock', true);
    await host.setEnabled('sample', true);
    assert.equal(state('clock'), 'active');
    assert.equal(state('sample'), 'active');
    assert.deepEqual(await readUserLayer(), {
      ...initial,
      patch: [
        { ...initial.patch[0], disabled: false },
        { id: 'clock', disabled: false },
      ],
    });
    await host.setEnabled('clock', false);
    await host.setEnabled('sample', false);
    assert.deepEqual(await readUserLayer(), initial);
  } finally {
    await host.dispose();
  }
  for (const [index, layer] of layers.entries())
    assert.equal(
      await readFile(join(directory, layer), 'utf8'),
      originalLayers[index],
    );
  const reopened = await bootHost(profile(directory));
  t.after(() => reopened.dispose());
  assert.equal(
    reopened.snapshot().plugins.find((row) => row.id === 'sample').state,
    'disabled',
  );
});

test('invalid layer paths, missing files, and non-patch files block boot', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'objects.json'), '{"patch":[]}');
  await writeFile(
    join(directory, 'invalid-row.json'),
    '[{"id":"clock","disabled":null}]',
  );
  for (const [layers, error] of [
    ['objects.json', /Invalid composition file/],
    [[null], /non-empty relative paths/],
    [['../defaults.json'], /stay inside the profile/],
    [[join(directory, 'objects.json')], /stay inside the profile/],
    [['missing.json'], /Invalid composition layer \(missing\.json\)/],
    [['objects.json'], /expected a JSON array/],
    [['invalid-row.json'], /disabled must be a boolean/],
  ]) {
    await writeFile(
      join(directory, 'composition.json'),
      JSON.stringify({ version: 1, layers }),
    );
    await assert.rejects(bootHost(profile(directory)), error);
  }
});
