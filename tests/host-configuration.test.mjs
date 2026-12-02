import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  rmdir,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { bootHost } from '../src/host/runtime.ts';

const require = createRequire(import.meta.url);
const tar = createRequire(require.resolve('npm/package.json'))('tar');
const id = 'settings-fixture';
const volume = id + '.volume';
const legacy = id + '.legacy';
const mode = id + '.mode';
const bundledKey = 'observer.active';
const originalSchema = {
  [volume]: { type: 'number', default: 10 },
  [legacy]: { type: 'boolean', default: true },
};
const updatedSchema = {
  [volume]: { type: 'number', default: 20, maximum: 50 },
  [mode]: { type: 'string', default: 'normal' },
};

async function setup(t, options, observe) {
  const directory = await mkdtemp(join(tmpdir(), 'kem-host-settings-'));
  let host;
  t.after(async () => {
    await host?.dispose();
    await rm(directory, { recursive: true, force: true });
  });
  const settingsFile = join(directory, 'settings.json');
  const profileFile = join(directory, 'profile.json');
  const inventoryFile = join(directory, 'market-packages', 'inventory.json');
  await writeFile(settingsFile, JSON.stringify({ [volume]: 70 }));
  const folder = join(directory, 'package');
  await mkdir(folder);
  const log = join(directory, 'starts.jsonl');
  const starts = async () =>
    (await readFile(log, 'utf8')).trim().split('\n').map(JSON.parse);
  async function archive(version, configuration, init = '', dispose = '') {
    await writeFile(
      join(folder, 'package.json'),
      JSON.stringify({
        name: 'kem-settings-fixture',
        version,
        kem: {
          manifest: './manifest.json',
          ...(configuration !== undefined && {
            configuration: './config.json',
          }),
        },
      }),
    );
    await writeFile(
      join(folder, 'manifest.json'),
      JSON.stringify({ id, apiVersion: 1, host: './host.mjs' }),
    );
    if (configuration !== undefined)
      await writeFile(
        join(folder, 'config.json'),
        JSON.stringify(configuration),
      );
    await writeFile(
      join(folder, 'host.mjs'),
      `import { appendFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
export default {
  inject: ['configuration'],
  apply(ctx) {
    appendFileSync(${JSON.stringify(log)}, JSON.stringify({
      version: ${JSON.stringify(version)},
      values: Object.fromEntries(Object.entries(ctx.configuration.getAll())
        .filter(([key]) => key.startsWith('${id}.'))),
    }) + '\\n');
    ${init}
    return () => { ${dispose} };
  },
};`,
    );
    const packaged = join(directory, 'package.tgz');
    await tar.c({ cwd: directory, gzip: true, file: packaged }, ['package']);
    return readFile(packaged);
  }
  let service;
  host = await bootHost(
    profileFile,
    {
      observer: {
        apiVersion: 1,
        author: 'test',
        version: '1.0.0',
        description: 'Observer',
        configuration: { [bundledKey]: { type: 'boolean', default: false } },
        host: {
          inject: ['configuration'],
          apply(ctx) {
            service = ctx.configuration;
            observe?.(service);
          },
        },
      },
    },
    options,
  );
  return { host, archive, starts, service, settingsFile, inventoryFile };
}

const plugin = (snapshot) => snapshot.plugins.find((entry) => entry.id === id);

test('hot install, upgrade, schema removal and reinstall resolve the declared keys', async (t) => {
  const { host, archive, starts, service, settingsFile } = await setup(t);
  const installed = plugin(
    await host.installLocal(await archive('1.0.0', originalSchema)),
  );
  assert.deepEqual(installed.configuration, originalSchema);
  assert.deepEqual(installed.settings, { [volume]: 70, [legacy]: true });
  const upgraded = plugin(
    await host.installLocal(await archive('2.0.0', updatedSchema)),
  );
  assert.deepEqual(upgraded.configuration, updatedSchema);
  assert.deepEqual(upgraded.settings, { [volume]: 20, [mode]: 'normal' });
  assert.equal(service.get(legacy), undefined);
  await assert.rejects(service.update(legacy, false), /未声明/);
  assert.deepEqual(
    (await starts()).map(({ values }) => values),
    [installed.settings, upgraded.settings],
  );

  const noSchema = plugin(await host.installLocal(await archive('3.0.0')));
  assert.equal(noSchema.configuration, undefined);
  assert.equal(noSchema.settings, undefined);
  assert.equal(service.get(volume), undefined);
  assert.equal(plugin(await host.uninstallMarket(id, '3.0.0')), undefined);
  assert.deepEqual(JSON.parse(await readFile(settingsFile, 'utf8')), {
    [volume]: 70,
  });
  assert.deepEqual(
    plugin(await host.installLocal(await archive('1.0.0', originalSchema)))
      .settings,
    installed.settings,
  );
  assert.equal(plugin(await host.uninstallMarket(id, '1.0.0')), undefined);
  assert.equal(service.get(volume), undefined);
  assert.equal(service.get(legacy), undefined);
});

test('failed activation and failed inventory commits restore schema and effective values', async (t) => {
  const changes = [];
  const { host, archive, starts, service, inventoryFile } = await setup(
    t,
    {},
    (ctx) => {
      ctx.onChange((change) => changes.push(change));
    },
  );
  const oldFile = inventoryFile + '.saved';
  const obstructCommit = `renameSync(${JSON.stringify(inventoryFile)}, ${JSON.stringify(oldFile)});
    mkdirSync(${JSON.stringify(inventoryFile)});`;
  const restoreInventory = async () => {
    await rmdir(inventoryFile);
    await rename(oldFile, inventoryFile);
  };
  const failActivation = 'throw new Error("fixture activation failed");';
  await assert.rejects(
    host.installLocal(await archive('2.0.0', updatedSchema, failActivation)),
    /activation failed/i,
  );
  assert.equal(service.get(volume), undefined);
  assert.deepEqual(changes, []);

  const initial = plugin(
    await host.installLocal(await archive('1.0.0', originalSchema)),
  );
  changes.length = 0;
  const published = [];
  host.subscribe((snapshot) => published.push(plugin(snapshot)));
  await assert.rejects(
    host.installLocal(await archive('2.0.0', updatedSchema, failActivation)),
    /activation failed/i,
  );
  await assert.rejects(
    host.installLocal(await archive('2.1.0', updatedSchema, obstructCommit)),
    /inventory\.json/,
  );
  await restoreInventory();
  assert.deepEqual(plugin(await host.stableSnapshot()), initial);
  assert.equal(service.get(mode), undefined);
  assert.deepEqual(changes, []);
  assert.ok(published.every((entry) => entry?.metadata.version === '1.0.0'));
  assert.deepEqual(
    (await starts()).slice(-2).map(({ values }) => values),
    [{ [volume]: 20, [mode]: 'normal' }, initial.settings],
  );

  // This version obstructs the inventory rename only on its first teardown.
  const marker = inventoryFile + '.uninstall-attempt';
  const dispose = `try {
    writeFileSync(${JSON.stringify(marker)}, '', { flag: 'wx' });
  } catch (error) {
    if (error.code === 'EEXIST') return;
    throw error;
  }
  ${obstructCommit}`;
  const current = plugin(
    await host.installLocal(
      await archive('1.1.0', originalSchema, '', dispose),
    ),
  );
  await assert.rejects(host.uninstallMarket(id, '1.1.0'), /inventory\.json/);
  await restoreInventory();
  assert.deepEqual(plugin(await host.stableSnapshot()), current);
  assert.deepEqual((await starts()).at(-1).values, current.settings);
  assert.equal(plugin(await host.uninstallMarket(id, '1.1.0')), undefined);
});

test('onChange follows the registering Fiber and manual removal is idempotent', async (t) => {
  const seen = [];
  let manuallyRemovedCalls = 0;
  let cancel;
  let oldService;
  const { host } = await setup(t, {}, (service) => {
    oldService = service;
    const generation = seen.length;
    service.onChange(({ value }) => seen.push([generation, value]));
    cancel = service.onChange(() => manuallyRemovedCalls++);
  });
  cancel();
  cancel();
  await oldService.update(bundledKey, true);
  await host.setEnabled('observer', false);
  await oldService.update(bundledKey, false);
  assert.deepEqual(seen, [[0, true]]);
  await host.setEnabled('observer', true);
  cancel();
  await oldService.update(bundledKey, true);
  assert.deepEqual(seen, [
    [0, true],
    [1, true],
  ]);
  assert.equal(manuallyRemovedCalls, 0);
});

test('rejected writes neither notify plugins nor overwrite a newer queued value', async (t) => {
  const started = Promise.withResolvers();
  const failed = Promise.withResolvers();
  const changes = [];
  const { host, service } = await setup(
    t,
    {
      async persistPluginSetting(_key, value) {
        if (value === true) {
          started.resolve();
          await failed.promise;
        }
      },
    },
    (service) => service.onChange((change) => changes.push(change)),
  );
  const rejected = assert.rejects(
    service.update(bundledKey, true),
    /write failed/,
  );
  await started.promise;
  assert.equal(service.get(bundledKey), false);
  const sameValue = service.update(bundledKey, false);
  failed.reject(new Error('write failed'));
  await rejected;
  await sameValue;
  assert.equal(service.get(bundledKey), false);
  assert.equal(
    host.snapshot().plugins.find((entry) => entry.id === 'observer').settings[
      bundledKey
    ],
    false,
  );
  assert.deepEqual(changes, []);
});
