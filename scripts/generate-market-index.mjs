#!/usr/bin/env node
import {
  mkdir,
  mkdtemp,
  open,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { fetchMarketJson } from '../src/host/market-catalog.ts';
import {
  cleanMarketText,
  compareMarketVersions,
  DEFAULT_MARKET_REGISTRY,
  isMarketPackageName,
  isMarketVersion,
  isRecord,
  MARKET_DESCRIPTION_MAX_LENGTH,
  MARKET_INDEX_MAX_BYTES,
  MARKET_INDEX_MAX_ITEMS,
  MARKET_INDEX_MAX_VERSIONS,
  MARKET_TITLE_MAX_LENGTH,
  marketIconPath,
  normalizeMarketRegistry,
  parseMarketIndex,
  parseReleaseMetadata,
  readNpmAuthor,
} from '../src/shared/market-index.ts';
import {
  parsePluginManifest,
  parsePluginReferences,
} from '../src/shared/plugin-manifest.ts';

const PACKUMENT_MAX_BYTES = 16 * 1024 * 1024;
const TARBALL_MAX_BYTES = 64 * 1024 * 1024;
const TARBALL_OUTPUT_MAX_BYTES = 64 * 1024 * 1024;
const MANIFEST_MAX_BYTES = 1024 * 1024;
const RELEASE_CONCURRENCY = 4;
const ICON_MAX_BYTES = 256 * 1024;
const PNG_SIGNATURE = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const usage = `Usage: node scripts/generate-market-index.mjs [options] <package> [<package> ...]

Generate index.json from npm releases with a kem API v1 host manifest.

  --registry <url>  Credential-free HTTPS registry base (default: ${DEFAULT_MARKET_REGISTRY})
  --out-dir <path>  Output directory (default: current directory)
  --icons-dir <path>  Copy optional <plugin-id>.png files (up to 256 KiB each)
  --title <text>    Optional title for the index source
  --help            Show this help`;

async function fetchTarball(url) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Invalid npm tarball URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password)
    throw new Error('Invalid npm tarball URL');
  const response = await fetch(parsed.href, {
    headers: { Accept: 'application/octet-stream' },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Tarball request failed (HTTP ${response.status})`);
  }
  if (Number(response.headers.get('content-length')) > TARBALL_MAX_BYTES) {
    await response.body.cancel();
    throw new Error('Tarball exceeds the size limit');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > TARBALL_MAX_BYTES)
        throw new Error('Tarball exceeds the size limit');
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  }
  return Buffer.concat(chunks);
}

function tarEntry(tar, name, maxBytes) {
  let offset = 0;
  while (offset + 512 <= tar.length) {
    const header = tar.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const rawName = header
      .subarray(0, 100)
      .toString('utf8')
      .replace(/\0.*$/s, '');
    const prefix = header
      .subarray(345, 500)
      .toString('utf8')
      .replace(/\0.*$/s, '');
    const entryName = prefix ? `${prefix}/${rawName}` : rawName;
    const sizeField = header
      .subarray(124, 136)
      .toString('utf8')
      .replace(/\0.*$/s, '')
      .trim();
    const size = Number.parseInt(sizeField || '0', 8);
    if (!Number.isFinite(size) || size < 0)
      throw new Error('Invalid tarball entry size');
    offset += 512;
    if (entryName === name) {
      if (size > maxBytes) throw new Error('Plugin manifest is too large');
      const content = tar.subarray(offset, offset + size);
      if (content.length !== size)
        throw new Error('Truncated tarball entry: ' + name);
      return content;
    }
    offset += Math.ceil(size / 512) * 512;
  }
}

async function readReleaseManifest(release) {
  const references = parsePluginReferences(release.kem);
  const tarball = release.dist?.tarball;
  if (typeof tarball !== 'string') throw new Error('Missing npm tarball URL');
  const archive = await fetchTarball(tarball);
  let tar;
  try {
    tar = gunzipSync(archive, { maxOutputLength: TARBALL_OUTPUT_MAX_BYTES });
  } catch {
    throw new Error('Invalid npm tarball');
  }
  const entry = tarEntry(
    tar,
    'package/' + references.manifest.slice(2),
    MANIFEST_MAX_BYTES,
  );
  if (!entry) throw new Error('Missing ' + references.manifest);
  const source = new TextDecoder('utf-8', { fatal: true }).decode(entry);
  return parsePluginManifest(JSON.parse(source), tarball);
}

async function mapLimit(items, limit, fn) {
  const results = [];
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index], index);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, () => worker()),
  );
  return results;
}

function text(limit, ...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    const cleaned = cleanMarketText(candidate);
    if (cleaned)
      return cleaned.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, '');
  }
  return '';
}

async function buildItem(name, registry) {
  // npm registries expect the slash in a scoped package name to be encoded.
  const url = new URL(name.replace('/', '%2f'), registry);
  const metadata = await fetchMarketJson(url.href, PACKUMENT_MAX_BYTES);
  if (!isRecord(metadata) || metadata.name !== name)
    throw new Error('Invalid npm package metadata');
  if (metadata.private === true) return;
  if (!isRecord(metadata.versions))
    throw new Error('Invalid npm package versions');

  const published = Object.entries(metadata.versions);
  if (
    published.length &&
    published.every(
      ([, release]) => isRecord(release) && release.private === true,
    )
  )
    return;
  const releases = published
    .flatMap(([version, release]) => {
      if (
        !isMarketVersion(version) ||
        !isRecord(release) ||
        release.private === true ||
        release.name !== name ||
        release.version !== version
      )
        return [];
      try {
        parsePluginReferences(release.kem);
      } catch {
        return [];
      }
      return [{ version, release }];
    })
    .sort((a, b) => compareMarketVersions(b.version, a.version));

  const tags = metadata['dist-tags'];
  const latest =
    isRecord(tags) && typeof tags.latest === 'string' ? tags.latest : undefined;
  const tagged = releases.findIndex(({ version }) => version === latest);
  const latestRelease =
    latest === undefined ? undefined : metadata.versions[latest];
  const publicMetadata =
    isRecord(latestRelease) && latestRelease.private === true ? {} : metadata;
  if (tagged > 0) releases.unshift(...releases.splice(tagged, 1));
  const resolved = (
    await mapLimit(
      releases.slice(0, MARKET_INDEX_MAX_VERSIONS),
      RELEASE_CONCURRENCY,
      async (entry) => {
        try {
          return {
            ...entry,
            manifest: await readReleaseManifest(entry.release),
          };
        } catch {
          return undefined;
        }
      },
    )
  ).filter((entry) => entry !== undefined);
  const primary = resolved[0];
  if (!primary)
    throw new Error('No release has a valid kem API v1 host manifest');

  const { id } = primary.manifest;
  const plugin = {
    category: primary.manifest.category,
    ...(primary.manifest.tags && { tags: primary.manifest.tags }),
  };
  const time = isRecord(metadata.time) ? metadata.time : {};
  const versions = resolved
    .filter(({ manifest }) => manifest.id === id)
    .slice(0, MARKET_INDEX_MAX_VERSIONS)
    .map(({ version, release }) => {
      const details = parseReleaseMetadata({
        author:
          readNpmAuthor(release.author) ?? readNpmAuthor(publicMetadata.author),
        unpackedSize: isRecord(release.dist)
          ? release.dist.unpackedSize
          : undefined,
        publishedAt: time[version],
        updatedAt: time.modified,
      });
      return {
        id,
        name,
        version,
        registry,
        apiVersion: 1,
        ...(details && { metadata: details }),
      };
    });
  return {
    id,
    name,
    title: text(
      MARKET_TITLE_MAX_LENGTH,
      primary.manifest.title,
      primary.release.title,
      publicMetadata.title,
      name,
    ),
    description: text(
      MARKET_DESCRIPTION_MAX_LENGTH,
      primary.manifest.description,
      primary.release.description,
      publicMetadata.description,
    ),
    category: plugin.category,
    ...(plugin.tags ? { tags: plugin.tags } : {}),
    versions,
  };
}

async function readIcon(path, id) {
  let info;
  try {
    info = await stat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!info.isFile())
    throw new Error(`Invalid icon for ${id}: expected a PNG file`);
  if (info.size > ICON_MAX_BYTES)
    throw new Error(`Icon for ${id} exceeds 256 KiB`);
  const file = await open(path, 'r');
  const chunks = [];
  try {
    // Read at most one byte past the limit, even if the file grows after stat.
    for await (const chunk of file.createReadStream({
      end: ICON_MAX_BYTES,
      autoClose: false,
    })) {
      chunks.push(chunk);
    }
  } finally {
    await file.close();
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length > ICON_MAX_BYTES)
    throw new Error(`Icon for ${id} exceeds 256 KiB`);
  if (
    bytes.length <= PNG_SIGNATURE.length ||
    !bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
  )
    throw new Error(
      `Invalid icon for ${id}: expected a PNG signature and image data`,
    );
  return bytes;
}

async function publish(directory, title, items, iconsDirectory) {
  if (iconsDirectory !== undefined) {
    iconsDirectory = resolve(iconsDirectory);
    if (!(await stat(iconsDirectory)).isDirectory())
      throw new Error('--icons-dir must be a directory');
  }
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, '.market-'));
  if (dirname(staging) !== directory)
    throw new Error('Invalid staging directory');
  const icons = [];
  try {
    if (iconsDirectory !== undefined) {
      for (const item of items) {
        const filename = `${item.id}.png`;
        const bytes = await readIcon(join(iconsDirectory, filename), item.id);
        if (!bytes) continue;
        await writeFile(join(staging, filename), bytes, { flag: 'wx' });
        item.icon = marketIconPath(item.id);
        icons.push({ filename, relative: item.icon });
      }
    }
    const index = parseMarketIndex({ format: 1, title, items });
    const contents = JSON.stringify(index, null, 2) + '\n';
    if (Buffer.byteLength(contents) > MARKET_INDEX_MAX_BYTES)
      throw new Error('Generated index exceeds the market response size limit');

    await writeFile(join(staging, 'index.json'), contents, { flag: 'wx' });
    if (icons.length) {
      await mkdir(join(directory, 'icons'), { recursive: true });
      for (const { filename, relative } of icons) {
        await rename(join(staging, filename), join(directory, relative));
      }
    }
    const output = join(directory, 'index.json');
    await rename(join(staging, 'index.json'), output);
    console.log(
      `Wrote ${output} (${items.length} plugins, ${icons.length} icons)`,
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      registry: { type: 'string' },
      'out-dir': { type: 'string' },
      'icons-dir': { type: 'string' },
      title: { type: 'string' },
      help: { type: 'boolean' },
    },
  });
  if (values.help) {
    console.log(usage);
    return;
  }
  const names = [...new Set(positionals)];
  if (
    !names.length ||
    names.length > MARKET_INDEX_MAX_ITEMS ||
    !names.every(isMarketPackageName)
  )
    throw new Error(
      'Provide a list of valid npm package names without versions or tags. See --help.',
    );
  const registry = normalizeMarketRegistry(
    values.registry ?? DEFAULT_MARKET_REGISTRY,
  );
  const title =
    values.title === undefined ? undefined : cleanMarketText(values.title);
  if (title !== undefined && (!title || title.length > MARKET_TITLE_MAX_LENGTH))
    throw new Error('--title must contain 1 to 120 characters');
  const items = [];
  const ids = new Set();
  for (const name of names) {
    try {
      const item = await buildItem(name, registry);
      if (!item) continue;
      if (ids.has(item.id))
        throw new Error(`Duplicate market plugin ID: ${item.id}`);
      ids.add(item.id);
      items.push(item);
    } catch (error) {
      throw new Error(`${name}: ${error.message}`, { cause: error });
    }
  }
  await publish(
    resolve(values['out-dir'] ?? '.'),
    title,
    items,
    values['icons-dir'],
  );
}

main().catch((error) => {
  console.error(`Cannot generate market index: ${error.message}`);
  process.exitCode = 1;
});
