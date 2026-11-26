import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, sep } from 'node:path';

import { parseClientRequires } from '../shared/client-graph.ts';
import { isRecord } from '../shared/market-index.ts';

export const MAX_CLIENT_FILE_BYTES = 4 * 1024 * 1024;
export const MAX_CLIENT_ARTIFACT_BYTES = 32 * 1024 * 1024;
export const MAX_CLIENT_ARTIFACT_ENTRIES = 1024;

const unsafeComponent =
  /[. ]$|^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:[. ]|$)|[\\:<>"|?*%#\p{Cc}\p{Cf}\p{Cs}]/iu;
const privateComponent = /^(?:node_modules|package\.json)$/i;

function artifactPath(path: string) {
  return (
    Buffer.byteLength(path) <= 240 &&
    path === path.normalize('NFC') &&
    path
      .split('/')
      .every(
        (part) =>
          part && !unsafeComponent.test(part) && !privateComponent.test(part),
      )
  );
}

export function parseClientArtifact(value: unknown) {
  if (value === undefined) return;
  const { root, entry, label, requires } = isRecord(value) ? value : {};
  if (
    typeof root !== 'string' ||
    typeof entry !== 'string' ||
    typeof label !== 'string' ||
    !label.trim() ||
    label.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(label)
  )
    throw new Error('Invalid market client manifest');
  if (
    !root.startsWith('./') ||
    !entry.startsWith('./') ||
    !artifactPath(root.slice(2)) ||
    !artifactPath(entry.slice(2)) ||
    !/\.m?js$/i.test(entry)
  )
    throw new Error('Invalid market client path');
  const dependencies = parseClientRequires(requires);
  return {
    root: root.slice(2),
    entry: entry.slice(2),
    label: label.trim(),
    ...(requires !== undefined && { requires: dependencies }),
  };
}

const mimeTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json'],
  ['.map', 'application/json'],
  ['.wasm', 'application/wasm'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.webp', 'image/webp'],
  ['.avif', 'image/avif'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
]);

function contains(parent: string, child: string) {
  const path = relative(parent, child);
  return path !== '..' && !path.startsWith('..' + sep) && !isAbsolute(path);
}

async function checkedStat(path: string) {
  const info = await lstat(path, { bigint: true });
  if (info.isSymbolicLink() || relative(path, await realpath(path)) !== '')
    throw new Error('Linked market client path: ' + path);
  return info;
}

function sameStat(a: BigIntStats, b: BigIntStats) {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.nlink === b.nlink &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

const readFlags =
  process.platform === 'win32'
    ? constants.O_RDONLY
    : constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

async function readFileBytes(path: string, info: BigIntStats) {
  if (!info.isFile() || info.nlink !== 1n || info.size > MAX_CLIENT_FILE_BYTES)
    throw new Error(
      'Invalid market client file (type, link count or size): ' + path,
    );
  const file = await open(path, readFlags);
  try {
    if (!sameStat(info, await file.stat({ bigint: true })))
      throw new Error('Market client file changed while opening: ' + path);
    const bytes = Buffer.alloc(Number(info.size) + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(
        bytes,
        offset,
        bytes.length - offset,
        offset,
      );
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (
      offset !== Number(info.size) ||
      !sameStat(info, await file.stat({ bigint: true })) ||
      !sameStat(info, await checkedStat(path))
    )
      throw new Error('Market client file changed while reading: ' + path);
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

export interface ClientArtifact {
  revision: string;
  read(
    assetPath: string,
  ): Promise<{ bytes: Buffer; contentType: string } | undefined>;
}

export async function loadClientArtifact(
  packageDir: string,
  client: { root: string; entry: string },
  privateFiles: readonly string[] = [],
): Promise<ClientArtifact> {
  if (
    !artifactPath(client.root) ||
    !artifactPath(client.entry) ||
    !/\.m?js$/i.test(client.entry)
  )
    throw new Error('Invalid market client path');
  const packageRoot = await realpath(packageDir);
  const root = join(packageRoot, client.root);
  if (
    !contains(packageRoot, root) ||
    root === packageRoot ||
    privateFiles.some((path) => contains(root, path))
  )
    throw new Error('Market client root must be dedicated to client assets');
  let current = packageRoot;
  for (const part of client.root.split('/')) {
    current = join(current, part);
    if (!(await checkedStat(current)).isDirectory())
      throw new Error('Invalid market client directory: ' + current);
  }

  const hash = createHash('sha256')
    .update('kem-client-artifact-v1\n')
    .update(JSON.stringify(['entry', client.entry]) + '\n');
  const files = new Map<string, { digest: string; size: number }>();
  let count = 0;
  let total = 0;

  async function scan(directory: string, prefix: string, dirInfo: BigIntStats) {
    const names: string[] = [];
    const aliases = new Set<string>();
    for await (const item of await opendir(directory)) {
      const path = prefix + item.name;
      if (++count > MAX_CLIENT_ARTIFACT_ENTRIES)
        throw new Error('Too many market client artifact entries');
      const alias = item.name.toLowerCase().normalize('NFC');
      if (!artifactPath(path) || aliases.has(alias))
        throw new Error('Invalid or aliased market client path: ' + path);
      aliases.add(alias);
      names.push(item.name);
    }
    for (const name of names.sort()) {
      const path = prefix + name;
      const absolute = join(directory, name);
      const info = await checkedStat(absolute);
      if (info.isDirectory()) {
        hash.update(JSON.stringify(['directory', path]) + '\n');
        await scan(absolute, path + '/', info);
      } else {
        total += Number(info.size);
        if (total > MAX_CLIENT_ARTIFACT_BYTES)
          throw new Error('Market client artifact is too large');
        const bytes = await readFileBytes(absolute, info);
        if (path === client.entry) {
          const source = new TextDecoder('utf-8', { fatal: true }).decode(
            bytes,
          );
          if (!source.trim() || source.includes('\0'))
            throw new Error('Invalid market client entry');
        }
        // The header frames the path and byte length; hash the exact file bytes.
        hash
          .update(JSON.stringify(['file', path, bytes.length]) + '\n')
          .update(bytes);
        files.set(path, { size: bytes.length, digest: sha256(bytes) });
      }
    }
    if (!sameStat(dirInfo, await checkedStat(directory)))
      throw new Error(
        'Market client directory changed while reading: ' + directory,
      );
  }

  await scan(root, '', await checkedStat(root));
  if (!files.has(client.entry))
    throw new Error('Missing market client entry: ' + client.entry);
  return {
    revision: hash.digest('hex'),
    async read(assetPath) {
      // Exact map lookup rejects aliases and unlisted paths before any filesystem access.
      const expected = files.get(assetPath);
      if (!expected) return;
      try {
        const path = join(root, assetPath);
        const info = await checkedStat(path);
        if (info.size !== BigInt(expected.size)) return;
        const bytes = await readFileBytes(path, info);
        if (sha256(bytes) !== expected.digest) return;
        return {
          bytes,
          contentType:
            mimeTypes.get(extname(assetPath).toLowerCase()) ??
            'application/octet-stream',
        };
      } catch {
        // Removed, unreadable or changed files are never served under the old revision.
        return;
      }
    },
  };
}

function sha256(bytes: Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}
