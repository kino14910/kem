import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  DEFAULT_MARKET_REGISTRY,
  isMarketId,
  isMarketPackageName,
  isMarketVersion,
  isRecord,
  normalizeMarketRegistry,
  parseReleaseMetadata,
  readNpmAuthor,
  type MarketRelease,
  type MarketTarget,
} from '../shared/market-index.ts';

export interface MarketPackage extends MarketRelease {
  directory: string;
}

// Exclude Windows aliases and path components Windows silently normalizes.
const unsafeComponent =
  /[. ]$|^(?:con|prn|aux|nul|com[1-9鹿虏鲁]|lpt[1-9鹿虏鲁])(?:\.|$)/i;
const installDirectory =
  /^install-[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const run = promisify(execFile);
const require = createRequire(import.meta.url);

function record(value: unknown) {
  return isRecord(value) ? value : undefined;
}

// A local owner can never match a normalized HTTPS registry.
export const LOCAL_OWNER = 'local:';
const localSpec = 'file:plugin.tgz';

function validateTarget(input: unknown, local: boolean): MarketTarget {
  const { id, name, version, registry, apiVersion } = record(input) ?? {};
  if (
    !isMarketId(id) ||
    id !== id.trim() ||
    !isMarketPackageName(name) ||
    name !== name.trim() ||
    name.split('/').some((part) => unsafeComponent.test(part)) ||
    !isMarketVersion(version) ||
    version !== version.trim() ||
    apiVersion !== 1
  ) {
    throw new Error('Invalid market install target');
  }
  return {
    id,
    name,
    version,
    registry: local ? LOCAL_OWNER : normalizeMarketRegistry(registry),
    apiVersion,
  };
}

export function validateMarketTarget(input: unknown) {
  return validateTarget(input, false);
}

export function marketRoot(profileFile: string) {
  return join(dirname(profileFile), 'market-packages');
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

export async function readMarketInventory(
  root: string,
): Promise<MarketPackage[]> {
  let inventory: unknown;
  try {
    inventory = await readJson(join(root, 'inventory.json'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(inventory)) throw new Error('Invalid market inventory');
  const ids = new Set<string>();
  const names = new Set<string>();
  const directories = new Set<string>();
  return inventory.map((item: unknown) => {
    const target = validateTarget(item, record(item)?.registry === LOCAL_OWNER);
    const { directory, metadata: rawMetadata } = record(item) ?? {};
    if (
      typeof directory !== 'string' ||
      !installDirectory.test(directory) ||
      directory !== directory.trim() ||
      ids.has(target.id) ||
      names.has(target.name) ||
      directories.has(directory)
    ) {
      throw new Error('Invalid or duplicate market inventory entry');
    }
    ids.add(target.id);
    names.add(target.name);
    directories.add(directory);
    const metadata = parseReleaseMetadata(rawMetadata);
    return { ...target, directory, ...(metadata && { metadata }) };
  });
}

export async function commitMarketInventory(
  root: string,
  inventory: MarketPackage[],
) {
  const temporary = join(root, `.inventory-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx', 0o600);
  try {
    try {
      await file.writeFile(JSON.stringify(inventory, null, 2) + '\n');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, join(root, 'inventory.json'));
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

// Electron owns userData through its single-instance lock. This queue coordinates
// all host runtime instances in its child process, including symlink aliases.
const pendingInstalls = new Map<string, Promise<void>>();
export async function withMarketLock<T>(
  root: string,
  install: (root: string) => Promise<T>,
) {
  await mkdir(root, { recursive: true });
  const canonical = await realpath(root);
  const key =
    process.platform === 'win32' ? canonical.toLowerCase() : canonical;
  const result = (pendingInstalls.get(key) ?? Promise.resolve()).then(() =>
    install(canonical),
  );
  const pending = result.then(
    () => {},
    () => {},
  );
  pendingInstalls.set(key, pending);
  try {
    return await result;
  } finally {
    if (pendingInstalls.get(key) === pending) pendingInstalls.delete(key);
  }
}

function contained(parent: string, child: string) {
  const path = relative(parent, child);
  return (
    path !== '' &&
    path !== '..' &&
    !path.startsWith('..' + sep) &&
    !isAbsolute(path)
  );
}

async function checkedDirectory(parent: string, path: string) {
  const canonical = await realpath(path);
  if (
    !contained(parent, canonical) ||
    relative(path, canonical) !== '' ||
    !(await stat(canonical)).isDirectory()
  ) {
    throw new Error('Invalid market package directory: ' + path);
  }
  return canonical;
}

async function checkedFile(parent: string, path: string) {
  const canonical = await realpath(path);
  if (!contained(parent, canonical) || !(await stat(canonical)).isFile()) {
    throw new Error(
      'Market package file escapes its directory or is not a file: ' + path,
    );
  }
  return canonical;
}

async function verifyLockfile(
  directory: string,
  target: Pick<MarketTarget, 'name' | 'version' | 'registry'>,
) {
  const path = await checkedFile(
    directory,
    join(directory, 'package-lock.json'),
  );
  const lock = record(await readJson(path));
  const packages = record(lock?.packages);
  const locked = record(packages?.['node_modules/' + target.name]);
  const requested = record(record(packages?.[''])?.dependencies);
  const local = target.registry === LOCAL_OWNER;
  if (
    lock?.lockfileVersion !== 3 ||
    !packages ||
    requested?.[target.name] !== (local ? localSpec : target.version) ||
    locked?.version !== target.version ||
    locked.inBundle
  ) {
    throw new Error('Invalid npm lockfile for ' + target.name);
  }
  for (const [key, value] of Object.entries(packages)) {
    if (!key) continue;
    const pkg = record(value);
    if (pkg?.inBundle === true && !pkg.link && pkg.resolved === undefined)
      continue;
    if (
      local &&
      key === 'node_modules/' + target.name &&
      pkg?.resolved === localSpec &&
      !pkg.link &&
      typeof pkg.integrity === 'string' &&
      pkg.integrity.startsWith('sha512-')
    )
      continue;
    const url = typeof pkg?.resolved === 'string' && URL.parse(pkg.resolved);
    if (
      !url ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      pkg?.link ||
      typeof pkg?.integrity !== 'string' ||
      !pkg.integrity
    ) {
      throw new Error(
        `Invalid npm lockfile entry for ${key}: expected an HTTPS tarball with integrity`,
      );
    }
  }
}

interface ClientManifest {
  parts: string[];
  label: string;
}

export const MAX_MARKET_CLIENT_BYTES = 4 * 1024 * 1024;

function parseClient(value: unknown): ClientManifest | undefined {
  if (value === undefined) return;
  const { entry, label } = record(value) ?? {};
  if (
    typeof entry !== 'string' ||
    entry.length > 240 ||
    !entry.startsWith('./') ||
    !/\.m?js$/i.test(entry) ||
    typeof label !== 'string' ||
    !label.trim() ||
    label.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(label)
  )
    throw new Error('Invalid market client manifest');
  const parts = entry.slice(2).split('/');
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        unsafeComponent.test(part) ||
        /[\\:<>"|?*%#\p{Cc}]/u.test(part),
    )
  )
    throw new Error('Invalid market client path');
  return { parts, label: label.trim() };
}

async function readClientBundle(packageDir: string, { parts }: ClientManifest) {
  const path = join(packageDir, ...parts);
  const info = await lstat(path);
  if (!info.isFile() || info.size > MAX_MARKET_CLIENT_BYTES)
    throw new Error('Invalid market client file');
  const canonical = await checkedFile(packageDir, path);
  if (relative(path, canonical) !== '')
    throw new Error('Linked market client file');
  const file = await open(canonical, 'r');
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > MAX_MARKET_CLIENT_BYTES)
      throw new Error('Invalid market client file');
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        size,
        buffer.length - size,
        size,
      );
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== stat.size || !size)
      throw new Error('Invalid market client size');
    const code = new TextDecoder('utf-8', { fatal: true }).decode(
      buffer.subarray(0, size),
    );
    if (!code.trim() || code.includes('\0'))
      throw new Error('Invalid market client bundle');
    return code;
  } finally {
    await file.close();
  }
}

async function verifyPackage(directory: string, target: MarketTarget) {
  const packageKey = 'node_modules/' + target.name;
  const packageDir = await checkedDirectory(
    directory,
    join(directory, packageKey),
  );
  const manifest = record(
    await readJson(
      await checkedFile(packageDir, join(packageDir, 'package.json')),
    ),
  );
  const kem = record(manifest?.kem);
  if (
    manifest?.name !== target.name ||
    manifest.version !== target.version ||
    kem?.id !== target.id ||
    kem.apiVersion !== target.apiVersion ||
    typeof kem.host !== 'string' ||
    !kem.host.startsWith('./')
  ) {
    throw new Error('Invalid market package manifest for ' + target.id);
  }
  const parts = kem.host.slice(2).split('/');
  if (
    parts.some(
      (part) =>
        !part || /[\\:<>"|?*\p{Cc}]/u.test(part) || unsafeComponent.test(part),
    )
  ) {
    throw new Error('Invalid market package host path for ' + target.id);
  }
  const host = await checkedFile(packageDir, join(packageDir, ...parts));
  return {
    name: pathToFileURL(host).href,
    author: readNpmAuthor(manifest.author),
    packageDir,
    client: parseClient(kem.client),
  };
}

const installedSizes = new Map<string, number>();

// Symlinks are skipped: npm installs them only as bin links, which this app disables.
async function installedSize(directory: string) {
  const cached = installedSizes.get(directory);
  if (cached !== undefined) return cached;
  let total = 0;
  const pending = [directory];
  while (pending.length) {
    const current = pending.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) pending.push(path);
      else if (entry.isFile()) total += (await lstat(path)).size;
    }
  }
  installedSizes.set(directory, total);
  return total;
}

export async function marketEntry(
  root: string,
  pkg: MarketPackage,
  validateClient = false,
) {
  const canonical = await realpath(root);
  const directory = await checkedDirectory(
    canonical,
    join(canonical, pkg.directory),
  );
  await verifyLockfile(directory, pkg);
  const { name, author, packageDir, client } = await verifyPackage(
    directory,
    pkg,
  );
  if (client && validateClient) await readClientBundle(packageDir, client);
  const entry: EntryOptions = { id: pkg.id, name };
  return {
    entry,
    ...(client && {
      client: { label: client.label, version: pkg.version },
    }),
    metadata: {
      ...pkg.metadata,
      version: pkg.version,
      unpackedSize: await installedSize(directory),
      ...(author && { author }),
    },
  };
}

export async function readMarketClient(root: string, pkg: MarketPackage) {
  const canonical = await realpath(root);
  const directory = await checkedDirectory(
    canonical,
    join(canonical, pkg.directory),
  );
  const { packageDir, client } = await verifyPackage(directory, pkg);
  if (client) return readClientBundle(packageDir, client);
}

export async function removeMarketPackage(root: string, pkg: MarketPackage) {
  const directory = await checkedDirectory(root, join(root, pkg.directory));
  await rm(directory, { recursive: true, force: true });
  installedSizes.delete(directory);
}

function npmCli() {
  const bundledCli = process.env.KEM_NPM_CLI;
  if (bundledCli !== undefined) {
    if (!isAbsolute(bundledCli))
      throw new Error('KEM_NPM_CLI must be an absolute path');
    return bundledCli;
  }
  // npm exports its package.json, but does not export its bin/ subpath.
  return join(
    dirname(require.resolve('npm/package.json')),
    'bin',
    'npm-cli.js',
  );
}

// npm follows redirects; prevent HTTPS registries and tarballs from switching
// to plain HTTP in the CLI subprocess, including during lockfile resolution.
const httpsOnly =
  'data:text/javascript,' +
  encodeURIComponent(`
  import http from 'node:http';
  import { syncBuiltinESMExports } from 'node:module';
  http.request = http.get = () => { throw new Error('Market npm requests require HTTPS'); };
  syncBuiltinESMExports();
`);

function npmRunner(directory: string, root: string, registry: string) {
  // Disable inherited npm settings, including per-scope registry redirects.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(npm_config_|node_options$|node_path$|node_tls_reject_unauthorized$)/i.test(
          key,
        ),
    ),
  );
  const electron = !!process.versions.electron;
  if (electron) env.ELECTRON_RUN_AS_NODE = '1';
  // The packaged NodeOptions fuse filters NODE_EXTRA_CA_CERTS. Load OS trust
  // directly in Electron so HTTPS registries using a locally trusted CA work.
  const nodeOptions = electron ? ['--use-system-ca'] : [];
  const cli = npmCli();
  // Nonexistent absolute config paths override both of npm's default rc files.
  return (command: string, ...args: string[]) =>
    run(
      process.execPath,
      [
        ...nodeOptions,
        '--import',
        httpsOnly,
        cli,
        command,
        ...args,
        '--registry=' +
          (registry === LOCAL_OWNER ? DEFAULT_MARKET_REGISTRY : registry),
        ...(registry === LOCAL_OWNER ? ['--offline'] : []),
        '--prefix=' + directory,
        '--no-workspaces',
        '--userconfig=' + join(directory, '.no-user-npmrc'),
        '--globalconfig=' + join(directory, '.no-global-npmrc'),
        '--cache=' + join(root, '.npm-cache'),
        '--ignore-scripts',
        '--package-lock',
        '--lockfile-version=3',
        '--strict-ssl',
        '--fetch-retries=1',
        '--fetch-retry-mintimeout=1000',
        '--fetch-retry-maxtimeout=2000',
        '--replace-registry-host=never',
        '--omit=dev',
        '--no-bin-links',
        '--no-audit',
        '--no-fund',
        '--no-update-notifier',
        '--allow-git=none',
        '--allow-file=' + (registry === LOCAL_OWNER ? 'root' : 'none'),
        '--allow-directory=none',
        '--allow-remote=none',
      ],
      {
        cwd: directory,
        env,
        shell: false,
        windowsHide: true,
        timeout: 300_000,
      },
    );
}

// Resolve only the uploaded tarball as a direct file dependency. npm handles
// archive extraction. The existing lock checks still apply to every other entry.
export async function withLocalArchive<T>(
  root: string,
  archive: Buffer,
  install: (target: MarketTarget, stage: string) => Promise<T>,
) {
  const stage = await mkdtemp(join(root, '.local-'));
  try {
    await writeFile(join(stage, 'plugin.tgz'), archive);
    await writeFile(join(stage, 'package.json'), '{"private":true}');
    const npm = npmRunner(stage, root, LOCAL_OWNER);
    await npm('install', '--package-lock-only', './plugin.tgz');
    const dependencies = record(
      record(await readJson(join(stage, 'package.json')))?.dependencies,
    );
    const names = Object.keys(dependencies ?? {});
    const name = names[0];
    if (
      names.length !== 1 ||
      !isMarketPackageName(name) ||
      name.split('/').some((part) => unsafeComponent.test(part)) ||
      dependencies?.[name] !== localSpec
    )
      throw new Error('无效的本地 npm 插件包');
    const packages = record(
      record(await readJson(join(stage, 'package-lock.json')))?.packages,
    );
    const version = record(packages?.['node_modules/' + name])?.version;
    if (!isMarketVersion(version)) throw new Error('无效的本地插件版本');
    await verifyLockfile(stage, { name, version, registry: LOCAL_OWNER });
    await npm('ci');
    const directory = await checkedDirectory(
      stage,
      join(stage, 'node_modules', name),
    );
    const manifest = record(
      await readJson(
        await checkedFile(directory, join(directory, 'package.json')),
      ),
    );
    const kem = record(manifest?.kem);
    const target = validateTarget(
      { id: kem?.id, apiVersion: kem?.apiVersion, name, version },
      true,
    );
    await rm(join(stage, 'plugin.tgz'));
    return await install(target, stage);
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}

export async function withStagedMarketPackage<T>(
  root: string,
  target: MarketRelease,
  commit: (
    pkg: MarketPackage,
    installed: Awaited<ReturnType<typeof marketEntry>>,
  ) => Promise<T>,
  preparedStage?: string,
) {
  const stage = preparedStage ?? (await mkdtemp(join(root, '.stage-')));
  const directory = 'install-' + randomUUID();
  const destination = join(root, directory);
  let cleanup = stage;
  try {
    if (!preparedStage) {
      await writeFile(
        join(stage, 'package.json'),
        JSON.stringify({
          private: true,
          dependencies: { [target.name]: target.version },
        }),
        { flag: 'wx' },
      );
      const npm = npmRunner(stage, root, target.registry);
      await npm('install', '--package-lock-only');
      await verifyLockfile(stage, target);
      await npm('ci');
    }
    await verifyPackage(stage, target);
    // Keep this directory stable for Node module resolution and caching. Only
    // an inventory commit publishes it. Previously committed directories stay intact.
    await rename(stage, destination);
    cleanup = destination;
    const pkg = { ...target, directory };
    return await commit(pkg, await marketEntry(root, pkg, true));
  } catch (error) {
    if (contained(root, cleanup))
      await rm(cleanup, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}
