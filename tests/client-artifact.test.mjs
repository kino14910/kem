import assert from 'node:assert/strict';
import {
  link,
  mkdir,
  mkdtemp,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import {
  loadClientArtifact,
  MAX_CLIENT_ARTIFACT_BYTES,
  MAX_CLIENT_ARTIFACT_ENTRIES,
  MAX_CLIENT_FILE_BYTES,
} from '../src/host/client-artifact.ts';
import { parseClientArtifact } from '../src/shared/plugin-manifest.ts';

const declaration = { root: './dist', entry: './client.js', label: 'Client' };
const client = parseClientArtifact(declaration);
const code = 'export default () => {};';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'kem-artifact-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function write(path, bytes) {
    const file = join(dir, path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, bytes);
    return file;
  }
  return { dir, write };
}

test('client declaration requires dedicated relative paths and an ESM entry', () => {
  assert.equal(parseClientArtifact(undefined), undefined);
  assert.deepEqual(
    parseClientArtifact({
      ...declaration,
      root: './web/dist',
      entry: './nested/client.mjs',
      label: ' Client ',
      requires: ['clock'],
    }),
    {
      root: 'web/dist',
      entry: 'nested/client.mjs',
      label: 'Client',
      requires: ['clock'],
    },
  );
  for (const root of [
    undefined,
    '.',
    './',
    './.',
    './..',
    './dist/..',
    './dist//nested',
    'dist',
    '/dist',
    './node_modules/a',
    './dist\\nested',
    './C:drive',
    './aux',
    './name.',
    './name ',
    './%2e%2e',
  ])
    assert.throws(
      () => parseClientArtifact({ ...declaration, root }),
      /Invalid market client/,
    );
  for (const entry of [
    './../client.js',
    './client.cjs',
    './client.js?x',
    './client.js#x',
    './con.js',
    './nested/./client.js',
  ])
    assert.throws(
      () => parseClientArtifact({ ...declaration, entry }),
      /Invalid market client path/,
    );
  assert.throws(
    () => parseClientArtifact({ ...declaration, requires: ['clock', 'clock'] }),
    /Invalid client module requires/,
  );
});

test('revisions hash exact bytes and paths independent of file creation order', async (t) => {
  const { dir, write } = await fixture(t);
  const wasm = Buffer.from([0, 97, 115, 109, 255]);
  const source = Buffer.from('\uFEFF' + code);
  await write('dist/client.js', source);
  await write('dist/assets/module.wasm', wasm);
  const first = await loadClientArtifact(dir, client);
  await write('web/assets/module.wasm', wasm);
  await write('web/client.js', source);
  const same = await loadClientArtifact(dir, { ...client, root: 'web' });
  assert.match(first.revision, /^[0-9a-f]{64}$/);
  assert.equal(same.revision, first.revision);
  assert.deepEqual(await first.read('client.js'), {
    bytes: source,
    contentType: 'text/javascript; charset=utf-8',
  });
  assert.deepEqual(await first.read('assets/module.wasm'), {
    bytes: wasm,
    contentType: 'application/wasm',
  });
  await write('dist/client.js', code); // Removing only the UTF-8 BOM changes the revision.
  assert.notEqual(
    (await loadClientArtifact(dir, client)).revision,
    first.revision,
  );
  await write('dist/client.js', source);
  await rename(
    join(dir, 'dist/assets/module.wasm'),
    join(dir, 'dist/assets/renamed.wasm'),
  );
  assert.notEqual(
    (await loadClientArtifact(dir, client)).revision,
    first.revision,
  );
  assert.equal(await first.read('assets/module.wasm'), undefined);
  assert.equal(await first.read('assets/renamed.wasm'), undefined);
});

test('entry selection is part of the revision even when the tree is identical', async (t) => {
  const { dir, write } = await fixture(t);
  await write('dist/client.js', code);
  await write('dist/nested/alternate.js', code);
  const first = await loadClientArtifact(dir, client);
  const alternate = await loadClientArtifact(dir, {
    ...client,
    entry: 'nested/alternate.js',
  });
  assert.notEqual(alternate.revision, first.revision);
});

test('only exact published paths with verified bytes are readable', async (t) => {
  const { dir, write } = await fixture(t);
  await write('dist/client.js', code);
  const chunk = Buffer.from([1, 2, 3]);
  await write('dist/assets/data.bin', chunk);
  await write('package.json', '{}');
  await write('host.js', 'private');
  const before = await loadClientArtifact(dir, client);
  for (const path of [
    'client.js/..',
    'assets/../client.js',
    './client.js',
    'Client.js',
    'assets\\data.bin',
    '../host.js',
    '../package.json',
    'dist/client.js',
    'host.js',
    'package.json',
    'assets',
    '',
  ])
    assert.equal(await before.read(path), undefined, path);
  (await before.read('assets/data.bin')).bytes.fill(0);
  assert.deepEqual(await before.read('assets/data.bin'), {
    bytes: chunk,
    contentType: 'application/octet-stream',
  });
  await write('dist/assets/data.bin', Buffer.from([3, 2, 1]));
  await write('dist/new.css', '');
  assert.equal(await before.read('assets/data.bin'), undefined);
  assert.equal(await before.read('new.css'), undefined);
  assert.deepEqual((await before.read('client.js')).bytes, Buffer.from(code));
  const after = await loadClientArtifact(dir, client);
  assert.notEqual(after.revision, before.revision);
  assert.deepEqual(await after.read('new.css'), {
    bytes: Buffer.alloc(0),
    contentType: 'text/css; charset=utf-8',
  });
});

test('refuses private files, aliases, missing entries and non-text entry data', async (t) => {
  const { dir, write } = await fixture(t);
  await assert.rejects(
    loadClientArtifact(dir, { ...client, root: '..' }),
    /Invalid market client path/,
  );
  await mkdir(join(dir, 'dist'));
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Missing market client entry/,
  );
  await write('dist/client.js', '\0');
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Invalid market client entry/,
  );
  const host = await write('dist/client.js', code);
  await assert.rejects(
    loadClientArtifact(dir, client, [host]),
    /dedicated to client assets/,
  );
  const manifest = await write('dist/package.json', '{}');
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Invalid or aliased market client path/,
  );
  await rm(manifest);
  const dependency = await write('dist/assets/node_modules/module.js', code);
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Invalid or aliased market client path/,
  );
  await rm(dirname(dependency), { recursive: true });
  if (process.platform === 'linux') {
    await write('dist/Client.js', code);
    await assert.rejects(
      loadClientArtifact(dir, client),
      /Invalid or aliased market client path/,
    );
  }
});

test('rejects linked roots, descendants, and hard-linked files', async (t) => {
  const { dir, write } = await fixture(t);
  await write('dist/client.js', code);
  await write('dist/assets/data.bin', 'same bytes');
  const outside = await write('outside/data.bin', 'same bytes');
  const kind = process.platform === 'win32' ? 'junction' : 'dir';
  await symlink(join(dir, 'dist'), join(dir, 'alias'), kind);
  await assert.rejects(
    loadClientArtifact(dir, { ...client, root: 'alias' }),
    /Linked market client path/,
  );
  const artifact = await loadClientArtifact(dir, client);
  const assets = join(dir, 'dist', 'assets');
  await rm(assets, { recursive: true });
  await symlink(join(dir, 'outside'), assets, kind);
  assert.equal(await artifact.read('assets/data.bin'), undefined);
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Linked market client path/,
  );
  await rm(assets);
  await link(outside, join(dir, 'dist', 'data.bin'));
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Invalid market client file.*link count/,
  );
});

test('enforces per-file, total-byte and entry-count limits', async (t) => {
  const { dir, write } = await fixture(t);
  const entry = await write('dist/client.js', code);
  const asset = await write('dist/big.bin', '');
  await truncate(asset, MAX_CLIENT_FILE_BYTES + 1);
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Invalid market client file.*size/,
  );
  await truncate(asset, MAX_CLIENT_FILE_BYTES);
  for (let i = 1; i < MAX_CLIENT_ARTIFACT_BYTES / MAX_CLIENT_FILE_BYTES; i++) {
    const path = await write(`dist/big${i}.bin`, '');
    await truncate(path, MAX_CLIENT_FILE_BYTES);
  }
  await assert.rejects(
    loadClientArtifact(dir, client),
    /artifact is too large/,
  );
  await rm(dirname(entry), { recursive: true });
  await write('dist/client.js', code);
  for (let start = 0; start < MAX_CLIENT_ARTIFACT_ENTRIES; start += 32) {
    await Promise.all(
      Array.from(
        { length: Math.min(32, MAX_CLIENT_ARTIFACT_ENTRIES - start) },
        (_, i) => mkdir(join(dir, 'dist', `empty${start + i}`)),
      ),
    );
  }
  await assert.rejects(
    loadClientArtifact(dir, client),
    /Too many market client artifact entries/,
  );
});
