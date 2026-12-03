import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bootHost, dumpComposition } from '../src/host/runtime.ts';

const require = createRequire(import.meta.url);
const tar = createRequire(require.resolve('npm/package.json'))('tar');

test('a fresh install is enabled even with a legacy disabled selection', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-install-enabled-'));
  const profile = join(directory, 'profile.json');
  const folder = join(directory, 'package');
  const id = 'legacy-disabled';
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(folder);
  await writeFile(profile, JSON.stringify({ [id]: false }));
  await writeFile(
    join(folder, 'package.json'),
    JSON.stringify({
      name: 'kem-legacy-disabled',
      version: '1.0.0',
      kem: { manifest: './manifest.json' },
    }),
  );
  await writeFile(
    join(folder, 'manifest.json'),
    JSON.stringify({ id, apiVersion: 1, host: './host.mjs' }),
  );
  await writeFile(join(folder, 'host.mjs'), 'export default () => {};');
  const archive = join(directory, 'plugin.tgz');
  await tar.c({ cwd: directory, gzip: true, file: archive }, ['package']);
  const buffer = await readFile(archive);

  const host = await bootHost(profile);
  try {
    const snapshot = await host.installLocal(buffer);
    const row = snapshot.plugins.find((plugin) => plugin.id === id);
    assert.equal(row.enabled, true);
    assert.equal(row.state, 'active');
  } finally {
    await host.dispose();
  }
  const reopened = await bootHost(profile);
  try {
    const row = reopened.snapshot().plugins.find((plugin) => plugin.id === id);
    assert.equal(row.enabled, true);
    assert.equal(row.state, 'active');
  } finally {
    await reopened.dispose();
  }
});

test('market entries receive resolved config and selection at hot install, startup, and upgrade', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-composition-install-'));
  const profile = join(directory, 'profile.json');
  const composition = join(directory, 'composition.json');
  const folder = join(directory, 'package');
  const id = 'configured';
  const config = {
    log: join(directory, 'applies.jsonl'),
    message: 'user config',
  };
  t.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(folder);
  await writeFile(
    join(directory, 'base.json'),
    JSON.stringify([{ id, disabled: true, config: { base: true } }]),
  );
  await writeFile(
    join(directory, 'desktop.json'),
    JSON.stringify([{ id, config: { desktop: true } }]),
  );
  await writeFile(
    composition,
    JSON.stringify({
      version: 1,
      layers: ['base.json', 'desktop.json'],
      patch: [
        { id, disabled: false },
        { id, config },
      ],
    }),
  );

  async function archive(version) {
    await writeFile(
      join(folder, 'package.json'),
      JSON.stringify({
        name: 'kem-configured',
        version,
        kem: { manifest: './manifest.json' },
      }),
    );
    await writeFile(
      join(folder, 'manifest.json'),
      JSON.stringify({ id, apiVersion: 1, host: './host.mjs' }),
    );
    await writeFile(
      join(folder, 'host.mjs'),
      `
      import { appendFileSync } from 'node:fs';
      export default (_ctx, config) => {
        appendFileSync(config.log, JSON.stringify({ version: ${JSON.stringify(version)}, config }) + '\\n');
      };
    `,
    );
    const file = join(directory, `plugin-${version}.tgz`);
    await tar.c({ cwd: directory, gzip: true, file }, ['package']);
    return readFile(file);
  }

  async function assertApplies(...versions) {
    const records = (await readFile(config.log, 'utf8'))
      .trim()
      .split('\n')
      .map((row) => JSON.parse(row));
    assert.deepEqual(
      records,
      versions.map((version) => ({ version, config })),
    );
  }

  function state(snapshot) {
    return snapshot.plugins.find((row) => row.id === id)?.state;
  }

  assert.deepEqual((await dumpComposition(profile)).pending, [
    { id, config, disabled: false },
  ]);
  let host = await bootHost(profile);
  try {
    assert.equal(
      state(await host.installLocal(await archive('1.0.0'))),
      'active',
    );
    await assertApplies('1.0.0');
    assert.deepEqual((await dumpComposition(profile)).pending, []);

    await host.dispose();
    host = await bootHost(profile);
    assert.equal(state(host.snapshot()), 'active');
    await assertApplies('1.0.0', '1.0.0');

    assert.equal(state(await host.setEnabled(id, false)), 'disabled');
    assert.equal(
      state(await host.installLocal(await archive('2.0.0'))),
      'disabled',
    );
    await assertApplies('1.0.0', '1.0.0');
    assert.equal(state(await host.setEnabled(id, true)), 'active');
    await assertApplies('1.0.0', '1.0.0', '2.0.0');

    assert.equal(
      state(await host.installLocal(await archive('3.0.0'))),
      'active',
    );
    await assertApplies('1.0.0', '1.0.0', '2.0.0', '3.0.0');
    assert.equal(state(await host.uninstallMarket(id, '3.0.0')), undefined);
    assert.deepEqual((await dumpComposition(profile)).pending, [
      { id, config, disabled: false },
    ]);
  } finally {
    await host.dispose();
  }
});
