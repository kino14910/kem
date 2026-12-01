import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProxyService } from '../src/desktop/proxy.ts';

test('native proxy preserves other settings, validates input, and rolls back a failed save', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-proxy-'));
  const file = join(directory, 'settings.json');
  await writeFile(
    file,
    JSON.stringify({
      schemaVersion: 1,
      appearance: { mode: 'dark' },
      proxy: { mode: 'direct' },
    }),
  );
  const applied = [];
  const session = {
    setProxy: async (config) => applied.push(config),
    resolveProxy: async () => 'DIRECT',
  };
  const proxy = createProxyService(session, directory);
  await proxy.initialize();
  assert.deepEqual(applied.at(-1), { mode: 'direct' });
  const saved = await proxy.set({
    mode: 'manual',
    address: 'https://example.org',
    bypass: 'localhost,127.0.0.1',
  });
  assert.equal(saved.address, 'https://example.org:443');
  assert.equal(saved.resolved, 'DIRECT');
  const manual = applied.at(-1);
  assert.deepEqual(manual, {
    mode: 'fixed_servers',
    proxyRules: 'http=https://example.org:443;https=https://example.org:443',
    proxyBypassRules: 'localhost,127.0.0.1',
  });
  const data = JSON.parse(await readFile(file));
  assert.equal(data.appearance.mode, 'dark');
  assert.equal(data.proxy, undefined);
  assert.equal(data['proxy.address'], saved.address);
  await assert.rejects(
    proxy.set({ mode: 'manual', address: 'https://user:pass@example.org' }),
  );
  await mkdir(file + '.tmp');
  await assert.rejects(proxy.set({ mode: 'system' }));
  assert.deepEqual(applied.at(-1), manual);
  assert.deepEqual(await proxy.get(), saved);
});

test('dev plugin directories persist without touching proxy settings', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-dev-setting-'));
  const file = join(directory, 'settings.json');
  const session = {
    setProxy: async () => {},
    resolveProxy: async () => 'DIRECT',
  };
  const service = createProxyService(session, directory);
  await service.initialize();
  assert.deepEqual(await service.getDevPlugin(), { directories: [] });
  const directories = [
    'D:/projects/kem-local-player',
    'D:/projects/kem-local-player-lyrics',
  ];
  assert.deepEqual(await service.setDevPlugin(directories), { directories });
  const reopened = createProxyService(session, directory);
  await reopened.initialize();
  assert.deepEqual((await reopened.getDevPlugin()).directories, directories);
  assert.deepEqual(
    JSON.parse(await readFile(file, 'utf8'))['plugins.devDirectories'],
    directories,
  );
  await reopened.setDevPlugin([]);
  const cleared = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(cleared['plugins.devDirectories'], undefined);
  assert.equal(cleared['plugins.devDirectory'], undefined);
  assert.equal((await reopened.get()).mode, 'system');
});

test('legacy single dev plugin directory migrates on read', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-dev-legacy-'));
  await writeFile(
    join(directory, 'settings.json'),
    JSON.stringify({ 'plugins.devDirectory': 'D:/legacy-plugin' }),
  );
  const service = createProxyService(
    {
      setProxy: async () => {},
      resolveProxy: async () => 'DIRECT',
    },
    directory,
  );
  await service.initialize();
  assert.deepEqual((await service.getDevPlugin()).directories, [
    'D:/legacy-plugin',
  ]);
});

test('appearance writes survive restart and retain JSONC comments and language overrides', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'kem-appearance-'));
  const file = join(directory, 'settings.json');
  await writeFile(
    file,
    `{
    // Preferred CSS formatter
    "[css]": { "editor.defaultFormatter": "vscode.css-language-features", },
    "proxy.mode": "direct",
  }`,
  );
  const session = {
    setProxy: async () => {},
    resolveProxy: async () => 'DIRECT',
  };
  const service = createProxyService(session, directory);
  const preferences = {
    'workbench.compactMode': true,
    'workbench.darkMode': true,
    'workbench.colorTheme': 'rem',
    'window.fontSize': 19,
    'window.fontFamily': 'Georgia',
  };
  await Promise.all([
    service.setAppearance(preferences),
    service.set({ mode: 'system' }),
  ]);
  const reopened = createProxyService(session, directory);
  await reopened.initialize();
  assert.deepEqual(await reopened.getAppearance(), preferences);
  assert.equal((await reopened.get()).mode, 'system');
  const text = await readFile(file, 'utf8');
  assert.match(text, /Preferred CSS formatter/);
  assert.match(text, /vscode\.css-language-features/);
  await assert.rejects(
    service.setAppearance({ ...preferences, 'window.fontSize': 0 }),
  );
  assert.equal(await readFile(file, 'utf8'), text);
});
