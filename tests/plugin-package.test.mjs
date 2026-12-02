import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadClientArtifact } from '../src/host/client-artifact.ts';
import { readPluginPackage } from '../src/host/plugin-package.ts';
import {
  parsePluginManifest,
  parsePluginReferences,
} from '../src/shared/plugin-manifest.ts';
import { writePluginPackage } from './helpers/plugin-package.mjs';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'kem-plugin-package-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const manifest = {
  id: 'sample',
  apiVersion: 1,
  host: './host.mjs',
  category: 'media',
  tags: ['Music', ' music ', 'playlist'],
  client: { root: './dist', entry: './client.js', label: 'Sample' },
};

test('reads npm fields from package.json and metadata from the referenced files', async (t) => {
  const directory = join(await fixture(t), 'plugin');
  const configuration = {
    'sample.volume': { type: 'number', default: 10 },
  };
  await writePluginPackage(directory, {
    name: '@test/sample',
    version: '2.0.0',
    author: 'Example team',
    manifest,
    configuration,
  });
  await mkdir(join(directory, 'dist'));
  await writeFile(join(directory, 'dist', 'client.js'), 'export default 1;');
  const pkg = await readPluginPackage(directory);
  assert.equal(pkg.name, '@test/sample');
  assert.equal(pkg.version, '2.0.0');
  assert.equal(pkg.author, 'Example team');
  assert.equal(pkg.manifest.id, 'sample');
  assert.equal(pkg.manifest.category, 'media');
  assert.deepEqual(pkg.manifest.tags, ['music', 'playlist']);
  assert.deepEqual(pkg.configuration, configuration);
  assert.deepEqual(pkg.privateFiles, [
    join(pkg.directory, 'package.json'),
    join(pkg.directory, 'manifest.json'),
    join(pkg.directory, 'config.json'),
    join(pkg.directory, 'host.mjs'),
  ]);
});

test('rejects malformed references and missing files before loading', async (t) => {
  const root = await fixture(t);
  const write = async (name, value) => {
    const directory = join(root, name);
    await mkdir(directory);
    await writeFile(join(directory, 'package.json'), JSON.stringify(value));
    return directory;
  };
  await assert.rejects(
    write('no-kem', { name: 'a', version: '1.0.0' }).then(readPluginPackage),
    /kem 必须是对象/,
  );
  await assert.rejects(
    write('no-manifest', {
      name: 'a',
      version: '1.0.0',
      kem: { manifest: './manifest.json' },
    }).then(readPluginPackage),
    /文件不存在或不可读/,
  );
  await assert.rejects(
    write('traversal', {
      name: 'a',
      version: '1.0.0',
      kem: { manifest: './../manifest.json' },
    }).then(readPluginPackage),
    /kem.manifest 包含无效的路径段/,
  );
  const noConfig = await write('no-config', {
    name: 'a',
    version: '1.0.0',
    kem: { manifest: './manifest.json', configuration: './config.json' },
  });
  await writeFile(
    join(noConfig, 'manifest.json'),
    JSON.stringify({ id: 'a', apiVersion: 1, host: './host.mjs' }),
  );
  await writeFile(join(noConfig, 'host.mjs'), 'export default 1;');
  await assert.rejects(readPluginPackage(noConfig), /文件不存在或不可读/);
});

test('validates manifest identity, host, client, and configuration schema', async (t) => {
  const root = await fixture(t);
  async function rejects(manifestValue, configuration, error) {
    const directory = join(root, 'case-' + Math.random().toString(16).slice(2));
    await writePluginPackage(directory, {
      name: 'a',
      manifest: manifestValue,
      ...(configuration !== undefined && { configuration }),
    });
    await assert.rejects(readPluginPackage(directory), error);
  }
  await rejects({ apiVersion: 1, host: './host.mjs' }, undefined, /identity/);
  await rejects(
    { id: 'Bad', apiVersion: 1, host: './host.mjs' },
    undefined,
    /identity/,
  );
  await rejects(
    { id: 'a', apiVersion: 2, host: './host.mjs' },
    undefined,
    /identity/,
  );
  await rejects(
    { id: 'a', apiVersion: 1, host: '../host.mjs' },
    undefined,
    /host 必须是以/,
  );
  await rejects(
    { id: 'a', apiVersion: 1, host: './host.mjs', client: { root: './dist' } },
    undefined,
    /Invalid market client manifest/,
  );
  await rejects(
    { id: 'a', apiVersion: 1, host: './host.mjs' },
    { 'other.key': { type: 'boolean', default: false } },
    /不能声明设置项/,
  );
  await rejects(
    { id: 'a', apiVersion: 1, host: './host.mjs', title: 'x'.repeat(121) },
    undefined,
    /title 必须是不超过 120 个字符/,
  );
});

test('parses references and defaults metadata without duplicating package.json', () => {
  assert.deepEqual(
    parsePluginReferences({
      manifest: './meta/manifest.json',
      configuration: './meta/config.json',
    }),
    { manifest: './meta/manifest.json', configuration: './meta/config.json' },
  );
  assert.deepEqual(parsePluginReferences({ manifest: './manifest.json' }), {
    manifest: './manifest.json',
  });
  assert.throws(
    () => parsePluginReferences({ id: 'legacy', host: './host.mjs' }),
    /kem 不支持字段 id/,
  );
  assert.throws(
    () =>
      parsePluginManifest({
        id: 'sample',
        apiVersion: 1,
        host: './host.mjs',
        configuration: {},
      }),
    /must not declare configuration/,
  );
  const parsed = parsePluginManifest({
    id: 'sample',
    apiVersion: 1,
    host: './host.mjs',
  });
  assert.deepEqual(parsed, {
    id: 'sample',
    apiVersion: 1,
    host: './host.mjs',
    category: 'other',
  });
});

test('keeps manifest and config files out of the client artifact root', async (t) => {
  const directory = join(await fixture(t), 'plugin');
  await writePluginPackage(directory, {
    name: 'a',
    manifest: {
      id: 'a',
      apiVersion: 1,
      host: './host.mjs',
      client: { root: './dist', entry: './client.js', label: 'A' },
    },
  });
  await mkdir(join(directory, 'dist'));
  await writeFile(join(directory, 'dist', 'client.js'), 'export default 1;');
  await writeFile(join(directory, 'dist', 'manifest.json'), '{}');
  const pkg = await readPluginPackage(directory);
  await assert.rejects(
    loadClientArtifact(pkg.directory, pkg.manifest.client, pkg.privateFiles),
    /Invalid or aliased market client path/,
  );
});
