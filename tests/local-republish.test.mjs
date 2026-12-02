import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { bootHost } from '../src/host/runtime.ts';
const require = createRequire(import.meta.url);
const tar = createRequire(require.resolve('npm/package.json'))('tar');

test('explicit local republish updates the artifact without a Host restart or a semver bump', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'kem-republish-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'package');
  await mkdir(dir);
  const id = 'rebuild';
  const version = '1.0.0';
  await writeFile(
    join(dir, 'package.json'),
    JSON.stringify({
      name: 'kem-rebuild',
      version,
      kem: { manifest: './manifest.json' },
    }),
  );
  await writeFile(
    join(dir, 'manifest.json'),
    JSON.stringify({
      apiVersion: 1,
      id,
      host: './host.js',
      client: { root: './dist', entry: './client.mjs', label: id },
    }),
  );
  await writeFile(join(dir, 'host.js'), 'module.exports = () => {};');
  await mkdir(join(dir, 'dist'));
  const entryCode = "export { default } from './feature.js';";
  await writeFile(join(dir, 'dist', 'client.mjs'), entryCode);
  const pack = async (code) => {
    await writeFile(join(dir, 'dist', 'feature.js'), code);
    const file = join(root, 'sample.tgz');
    await tar.c({ cwd: root, gzip: true, file }, ['package']);
    return readFile(file);
  };
  const host = await bootHost(join(root, 'profile.json'));
  t.after(() => host.dispose());
  const initial = await pack('export default () => {};');
  const first = await host.installLocal(initial);
  const before = first.clientGraph.entries.find((x) => x.id === id);
  assert.equal((await host.installLocal(initial)).revision, first.revision);
  const code = 'export default function rebuilt() {};';
  const second = await host.installLocal(await pack(code));
  const after = second.clientGraph.entries.find((x) => x.id === id);
  assert.equal(first.bootId, second.bootId);
  assert.equal(before.version, after.version);
  assert.notEqual(before.revision, after.revision);
  assert.equal(
    await host.clientResource(id, version, before.revision, 'client.mjs'),
    undefined,
  );
  assert.equal(
    (
      await host.clientResource(id, version, after.revision, 'feature.js')
    ).bytes.toString(),
    code,
  );
});
