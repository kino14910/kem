import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gzipSync } from 'node:zlib';
import { parseMarketIndex } from '../src/shared/market-index.ts';

const cli = fileURLToPath(
  new URL('../scripts/generate-market-index.mjs', import.meta.url),
);
const run = promisify(execFile);

function tarArchive(files) {
  const blocks = [];
  for (const [name, content] of Object.entries(files)) {
    const data = Buffer.from(content);
    const header = Buffer.alloc(512);
    header.write(name, 0, 100, 'utf8');
    header.write('0000644\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    header.write('00000000000\0', 136);
    header.fill(' ', 148, 156);
    header.write('0', 156);
    header.write('ustar\0', 257);
    header.write('00', 263);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}

function tarball(manifest) {
  return {
    __tarball: tarArchive({
      'package/manifest.json': JSON.stringify(manifest),
    }).toString('base64'),
  };
}

function generate(registryResponses, ...args) {
  const preload = Buffer.from(`
    const responses = ${JSON.stringify(registryResponses)};
    globalThis.fetch = async (url, options) => {
      if (options.redirect !== 'error' || options.credentials !== 'omit')
        throw new Error('Unsafe request options');
      if (!Object.hasOwn(responses, url)) throw new Error('Unexpected URL: ' + url);
      const value = responses[url];
      if (value && typeof value === 'object' && '__tarball' in value)
        return new Response(Buffer.from(value.__tarball, 'base64'));
      return Response.json(value);
    };
  `).toString('base64');
  return run(process.execPath, [
    '--import',
    `data:application/javascript;base64,${preload}`,
    cli,
    ...args,
  ]);
}

async function tempDirectory(t) {
  const directory = await mkdtemp(join(tmpdir(), 'kem-market-generator-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('CLI reads scoped package metadata from the selected registry and publishes format 1', async (t) => {
  const directory = await tempDirectory(t);
  const name = '@test/music';
  const registry = 'https://registry.example/private/npm/';
  const manifest = {
    id: 'music',
    apiVersion: 1,
    host: './dist/host.js',
    category: 'media',
    tags: ['Music', ' music ', 'playlist'],
  };
  const tarballs = {};
  const version = (version, overrides = {}, extra = {}) => {
    const tarballUrl = `https://cdn.example/music/${version}.tgz`;
    tarballs[tarballUrl] = tarball({ ...manifest, ...overrides });
    const { dist, ...rest } = extra;
    return {
      name,
      version,
      kem: { manifest: './manifest.json' },
      dist: { tarball: tarballUrl, ...dist },
      ...rest,
    };
  };
  const versions = {
    '1.0.0': version('1.0.0', {}, { dist: { unpackedSize: -1 } }),
    '2.0.0': version(
      '2.0.0',
      {
        title: '  Music\nplayer ',
        description: ' Listen\t offline. ',
      },
      {
        registry: 'https://other.example/',
        author:
          '  Music	Team <music@example.test> (https://author.example.test)',
        dist: { unpackedSize: 8192 },
      },
    ),
    '3.0.0-rc.2': version('3.0.0-rc.2'),
    '3.0.0-rc.10': version('3.0.0-rc.10'),
    '0.5.0': version('0.5.0', { id: 'old-music' }),
    '4.0.0': version('4.0.0', { apiVersion: 2 }),
    '5.0.0': version('5.0.0', { host: './../outside.js' }),
    '6.0.0': version('6.0.0', { host: 'https://outside.example/code.js' }),
    '7.0.0': version('7.0.0', {}, { name: 'different' }),
  };
  const responses = {
    ...tarballs,
    [registry + '@test%2fmusic']: {
      name,
      'dist-tags': { latest: '2.0.0' },
      description: 'Package-level description',
      author: { name: 'Test team', email: 'author@example.test' },
      time: {
        '2.0.0': '2026-05-04T05:06:07.000Z',
        '1.0.0': '2025-02-30T00:00:00.000Z',
        modified: '2026-06-01T02:03:04.000Z',
      },
      versions,
    },
  };
  await generate(
    responses,
    '--registry',
    registry.slice(0, -1),
    '--out-dir',
    directory,
    name,
    name,
  );
  const contents = await readFile(join(directory, 'index.json'), 'utf8');
  const expected = {
    format: 1,
    items: [
      {
        id: 'music',
        name,
        title: 'Music player',
        description: 'Listen offline.',
        category: 'media',
        tags: ['music', 'playlist'],
        versions: ['2.0.0', '3.0.0-rc.10', '3.0.0-rc.2', '1.0.0'].map(
          (version) => ({
            id: 'music',
            name,
            version,
            registry,
            apiVersion: 1,
            metadata: {
              author: version === '2.0.0' ? 'Music Team' : 'Test team',
              updatedAt: '2026-06-01T02:03:04.000Z',
              ...(version === '2.0.0' && {
                unpackedSize: 8192,
                publishedAt: '2026-05-04T05:06:07.000Z',
              }),
            },
          }),
        ),
      },
    ],
  };
  assert.deepEqual(JSON.parse(contents), expected);
  assert.deepEqual(await readdir(directory), ['index.json']);
});

test('CLI defaults to npm and preserves existing output when a package has no compatible release', async (t) => {
  const directory = await tempDirectory(t);
  const registry = 'https://registry.npmjs.org/';
  const compatibleTarball = 'https://cdn.example/audio/1.0.0.tgz';
  const compatible = {
    name: 'audio',
    description: 'A music plugin',
    versions: {
      '1.0.0': {
        name: 'audio',
        version: '1.0.0',
        kem: { manifest: './manifest.json' },
        dist: { tarball: compatibleTarball },
      },
    },
  };
  const responses = {
    [registry + 'audio']: compatible,
    [registry + 'incompatible']: { name: 'incompatible', versions: {} },
    [compatibleTarball]: tarball({
      id: 'audio',
      apiVersion: 1,
      host: './host.js',
    }),
  };
  await generate(responses, '--out-dir', directory, 'audio');
  const filename = join(directory, 'index.json');
  const original = await readFile(filename, 'utf8');
  assert.deepEqual(parseMarketIndex(original).items[0], {
    id: 'audio',
    name: 'audio',
    title: 'audio',
    description: 'A music plugin',
    category: 'other',
    versions: [
      { id: 'audio', name: 'audio', version: '1.0.0', registry, apiVersion: 1 },
    ],
  });
  await assert.rejects(
    generate(responses, '--out-dir', directory, 'audio', 'incompatible'),
    /incompatible: No release/,
  );
  await assert.rejects(
    generate(responses, '--registry', 'http://registry.example/', 'audio'),
    /Invalid market registry/,
  );
  await assert.rejects(
    generate(responses, 'audio@latest'),
    /valid npm package names/,
  );
  assert.equal(await readFile(filename, 'utf8'), original);
  assert.deepEqual(await readdir(directory), ['index.json']);
});

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aVh8AAAAASUVORK5CYII=',
  'base64',
);
const npmUrl = 'https://registry.npmjs.org/';
const releaseTarballs = {};

function npmRelease(name, version = '1.0.0', fields = {}) {
  const tarballUrl = `https://cdn.example/${encodeURIComponent(name)}/${version}.tgz`;
  releaseTarballs[tarballUrl] = tarball({
    id: name,
    apiVersion: 1,
    host: './host.js',
  });
  return {
    name,
    version,
    kem: { manifest: './manifest.json' },
    dist: { tarball: tarballUrl },
    ...fields,
  };
}

test('CLI publishes local PNGs and metadata for public packages only', async (t) => {
  const directory = await tempDirectory(t);
  const assets = join(directory, 'assets');
  const output = join(directory, 'public');
  await mkdir(assets);
  await writeFile(join(assets, 'audio.png'), png);
  // Files for omitted items and assets outside the convention are never read.
  await writeFile(join(assets, 'private-catalog.png'), 'ignored');
  await writeFile(join(assets, 'internal.png'), 'ignored');
  await writeFile(join(assets, 'unused.png'), 'ignored');

  await generate(
    {
      [npmUrl + 'audio']: {
        name: 'audio',
        title: 'Registry audio title',
        versions: { '1.0.0': npmRelease('audio') },
      },
      [npmUrl + 'private-catalog']: { name: 'private-catalog', private: true },
      [npmUrl + 'internal']: {
        name: 'internal',
        versions: {
          '1.0.0': npmRelease('internal', '1.0.0', { private: true }),
        },
      },
      [npmUrl + 'timer']: {
        name: 'timer',
        title: 'Private latest title',
        description: 'Private latest description',
        'dist-tags': { latest: '2.0.0' },
        versions: {
          '1.0.0': npmRelease('timer'),
          '2.0.0': npmRelease('timer', '2.0.0', { private: true }),
        },
      },
      ...releaseTarballs,
    },
    '--icons-dir',
    assets,
    '--out-dir',
    output,
    '--title',
    ' Team\t plugins ',
    'audio',
    'private-catalog',
    'internal',
    'timer',
  );
  const result = parseMarketIndex(
    await readFile(join(output, 'index.json'), 'utf8'),
  );
  assert.equal(result.title, 'Team plugins');
  assert.deepEqual(
    result.items.map(({ id, title, description, icon, versions }) => ({
      id,
      title,
      description,
      icon,
      versions: versions.map(({ version }) => version),
    })),
    [
      {
        id: 'audio',
        title: 'Registry audio title',
        description: '',
        icon: 'icons/audio.png',
        versions: ['1.0.0'],
      },
      {
        id: 'timer',
        title: 'timer',
        description: '',
        icon: undefined,
        versions: ['1.0.0'],
      },
    ],
  );
  assert.deepEqual(await readdir(output), ['icons', 'index.json']);
  assert.deepEqual(await readdir(join(output, 'icons')), ['audio.png']);
  assert.deepEqual(await readFile(join(output, 'icons', 'audio.png')), png);
});

test('CLI rejects oversized and non-PNG icons before publishing', async (t) => {
  const directory = await tempDirectory(t);
  const output = join(directory, 'public');
  const responses = {
    [npmUrl + 'audio']: {
      name: 'audio',
      versions: { '1.0.0': npmRelease('audio') },
    },
    ...releaseTarballs,
  };
  const path = join(directory, 'audio.png');
  const args = ['--icons-dir', directory, '--out-dir', output, 'audio'];
  await writeFile(path, png);
  await generate(responses, ...args);
  const previous = await readFile(join(output, 'index.json'), 'utf8');
  await writeFile(path, Buffer.alloc(256 * 1024 + 1));
  await assert.rejects(generate(responses, ...args), /exceeds 256 KiB/);
  await writeFile(path, '<svg></svg>');
  await assert.rejects(
    generate(responses, ...args),
    /expected a PNG signature/,
  );
  assert.equal(await readFile(join(output, 'index.json'), 'utf8'), previous);
  assert.deepEqual(await readFile(join(output, 'icons', 'audio.png')), png);
  assert.deepEqual(await readdir(output), ['icons', 'index.json']);
});
