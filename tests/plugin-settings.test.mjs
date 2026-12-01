import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootHost } from '../src/host/runtime.ts';
import { createProxyService } from '../src/desktop/proxy.ts';
import {
  isPluginSettingKey,
  parsePluginConfiguration,
  resolvePluginSettingValue,
} from '../src/shared/plugin-settings.ts';

const configuration = {
  'local-player.volume': {
    type: 'number',
    default: 80,
    minimum: 0,
    maximum: 100,
  },
  'local-player.fade': {
    type: 'boolean',
    default: true,
    description: '淡入淡出',
  },
  'local-player.theme': {
    type: 'string',
    enum: ['light', 'dark'],
    default: 'dark',
  },
};

function bundled(extra = {}) {
  return {
    'local-player': {
      apiVersion: 1,
      author: 'test',
      version: '1.0.0',
      description: 'Local player',
      configuration,
      ...extra,
    },
  };
}

async function profile() {
  const directory = await mkdtemp(join(tmpdir(), 'kem-settings-'));
  return { directory, file: join(directory, 'profile.json') };
}

const pluginOf = (snapshot) =>
  snapshot.plugins.find((plugin) => plugin.id === 'local-player');

test('configuration declarations validate keys, defaults and constraints', async () => {
  const parsed = parsePluginConfiguration(configuration, 'local-player');
  assert.deepEqual(Object.keys(parsed), Object.keys(configuration));
  assert.equal(
    resolvePluginSettingValue(parsed['local-player.volume'], 55),
    55,
  );
  assert.equal(
    resolvePluginSettingValue(parsed['local-player.volume'], 200),
    80,
  );
  assert.equal(
    resolvePluginSettingValue(parsed['local-player.theme'], 'neon'),
    'dark',
  );
  assert.equal(isPluginSettingKey('local-player.fade'), true);
  assert.equal(isPluginSettingKey('workbench.darkMode'), false);
  assert.equal(isPluginSettingKey('local-player'), false);
  for (const bad of [
    { 'other.fade': { type: 'boolean', default: true } },
    { 'local-player.fade': { type: 'boolean', default: 'yes' } },
    { 'local-player.volume': { type: 'number', default: 5, minimum: 10 } },
    {
      'local-player.theme': {
        type: 'string',
        default: 'neon',
        enum: ['light', 'dark'],
      },
    },
    { 'local-player.fade': { type: 'switch', default: true } },
  ])
    assert.throws(() => parsePluginConfiguration(bad, 'local-player'));
  await assert.rejects(
    bootHost(undefined, bundled({ configuration: { 'other.fade': {} } })),
  );
});

test('host resolves stored values, ignores leftovers, and survives plugin removal', async (t) => {
  const { directory, file } = await profile();
  const settings = join(directory, 'settings.json');
  await writeFile(
    settings,
    JSON.stringify({
      'local-player.volume': 55,
      'local-player.theme': 'neon',
      'uninstalled.fade': true,
      'workbench.darkMode': true,
    }),
  );
  let host = await bootHost(file, bundled());
  t.after(() => host.dispose());
  const plugin = pluginOf(host.snapshot());
  assert.deepEqual(plugin.settings, {
    'local-player.volume': 55,
    'local-player.fade': true,
    'local-player.theme': 'dark',
  });
  assert.equal(plugin.configuration['local-player.volume'].maximum, 100);

  // Reading never rewrites the file; keys from unknown or removed plugins stay.
  const stored = JSON.parse(await readFile(settings, 'utf8'));
  assert.equal(stored['local-player.volume'], 55);
  assert.equal(stored['uninstalled.fade'], true);
  assert.equal(stored['workbench.darkMode'], true);

  await host.dispose();
  host = await bootHost(file);
  assert.equal(pluginOf(host.snapshot()), undefined);
  assert.deepEqual(await readFile(settings, 'utf8'), JSON.stringify(stored));
});

test('ctx.configuration reads effective values and notifies declared changes', async (t) => {
  let service;
  const observed = [];
  const changes = [];
  const host = await bootHost(
    undefined,
    bundled({
      host: {
        inject: ['configuration'],
        apply(ctx) {
          service = ctx.configuration;
          observed.push(ctx.configuration.get('local-player.volume'));
          ctx.configuration.onChange((change) => changes.push(change));
        },
      },
    }),
  );
  t.after(() => host.dispose());
  assert.equal(observed[0], 80);
  assert.equal(service.getAll()['local-player.fade'], true);
  await service.update('local-player.volume', 60);
  assert.equal(service.get('local-player.volume'), 60);
  assert.equal(pluginOf(host.snapshot()).settings['local-player.volume'], 60);
  assert.deepEqual(changes.at(-1), {
    key: 'local-player.volume',
    value: 60,
  });
  await assert.rejects(
    service.update('local-player.volume', 200),
    /插件设置值无效/,
  );
  await assert.rejects(
    service.update('local-player.missing', true),
    /未声明的插件设置/,
  );
  assert.equal(changes.length, 1);
});

test('refresh reapplies settings.json writes and keeps the last valid state', async (t) => {
  const { directory, file } = await profile();
  const settings = join(directory, 'settings.json');
  await writeFile(settings, JSON.stringify({ 'local-player.fade': false }));
  const host = await bootHost(file, bundled());
  t.after(() => host.dispose());
  assert.equal(pluginOf(host.snapshot()).settings['local-player.fade'], false);

  await writeFile(
    settings,
    JSON.stringify({
      'local-player.fade': true,
      'local-player.volume': 33,
    }),
  );
  const next = await host.refreshPluginSettings();
  assert.equal(pluginOf(next).settings['local-player.fade'], true);
  assert.equal(pluginOf(next).settings['local-player.volume'], 33);

  await writeFile(settings, '{ broken');
  await host.refreshPluginSettings();
  assert.equal(pluginOf(host.snapshot()).settings['local-player.fade'], true);
  assert.equal(pluginOf(host.snapshot()).settings['local-player.volume'], 33);
});

test('main settings service owns writes, keeps leftovers, and rejects unsafe keys', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-settings-write-'));
  const file = join(directory, 'settings.json');
  await writeFile(
    file,
    JSON.stringify({ 'uninstalled.fade': true, 'proxy.mode': 'system' }),
  );
  const session = {
    setProxy: async () => {},
    resolveProxy: async () => 'DIRECT',
  };
  const service = createProxyService(session, directory);
  await service.initialize();
  await service.setPluginSetting('local-player.fade', false);
  let data = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(data['local-player.fade'], false);
  assert.equal(data['uninstalled.fade'], true);

  await service.setAppearance({
    'workbench.compactMode': false,
    'workbench.darkMode': true,
    'workbench.colorTheme': 'cerberus',
    'window.fontSize': 16,
    'window.fontFamily': '',
  });
  data = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(data['local-player.fade'], false);
  assert.equal(data['uninstalled.fade'], true);
  assert.equal(data['workbench.darkMode'], true);

  await assert.rejects(
    service.setPluginSetting('workbench.darkMode', false),
    /无效的插件设置项/,
  );
  await assert.rejects(
    service.setPluginSetting('local-player.volume', Number.NaN),
    /有限数字/,
  );
  await assert.rejects(
    service.setPluginSetting('local-player.fade', { on: true }),
    /字符串、数字或布尔值/,
  );
  const unchanged = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(unchanged['workbench.darkMode'], true);
});

test('Renderer setting requests validate the active manifest, wait for persistence and publish only committed values', async (t) => {
  const { startGateway } = await import('../src/host/gateway.ts');
  const { pluginSettingPath } = await import('../src/shared/protocol.ts');
  let fail = false;
  const writes = [];
  const gateway = await startGateway('null', undefined, bundled(), {
    persistPluginSetting(key, value) {
      if (fail) throw Error('write unavailable');
      writes.push([key, value]);
    },
  });
  t.after(() => gateway.close());
  const { endpoint, token } = gateway.connection;
  const headers = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const write = (key, value) =>
    fetch(endpoint + pluginSettingPath, {
      method: 'POST',
      headers,
      body: JSON.stringify({ key, value }),
    });
  assert.equal((await write('local-player.missing', true)).status, 400);
  assert.equal((await write('local-player.volume', 101)).status, 400);
  assert.deepEqual(writes, []);
  assert.equal((await write('local-player.volume', 91)).status, 200);
  fail = true;
  assert.equal((await write('local-player.volume', 89)).status, 500);
  const snapshot = await (
    await fetch(endpoint + '/api/runtime', { headers })
  ).json();
  assert.equal(
    snapshot.plugins.find((p) => p.id === 'local-player').settings[
      'local-player.volume'
    ],
    91,
  );
  assert.deepEqual(writes, [['local-player.volume', 91]]);
});
