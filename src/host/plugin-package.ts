import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep } from 'node:path';

import {
  isMarketPackageName,
  isMarketVersion,
  isRecord,
  readNpmAuthor,
} from '../shared/market-index.ts';
import {
  parsePluginManifest,
  parsePluginReferences,
  type PluginManifest,
} from '../shared/plugin-manifest.ts';
import {
  parsePluginConfiguration,
  type PluginConfiguration,
} from '../shared/plugin-settings.ts';

/** A validated, unpacked plugin package: npm fields + two separate documents. */
export interface PluginPackage {
  directory: string;
  name: string;
  version: string;
  author?: string;
  manifest: PluginManifest;
  configuration?: PluginConfiguration;
  hostFile: string;
  /** Static files that must never be served as client assets. */
  privateFiles: string[];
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

async function checkedFile(parent: string, path: string) {
  let canonical: string;
  try {
    canonical = await realpath(path);
  } catch (error) {
    throw new Error(`插件包文件不存在或不可读：${path}`, { cause: error });
  }
  if (!contained(parent, canonical) || !(await stat(canonical)).isFile())
    throw new Error('Plugin package file escapes its directory: ' + path);
  return canonical;
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    throw new Error(`无法解析插件文件 ${path}：${String(error)}`);
  }
}

function resolveFile(directory: string, reference: string) {
  return join(directory, ...reference.slice(2).split('/'));
}

/**
 * Read and validate a plugin package directory. Every referenced file must
 * exist inside the package; a malformed manifest or configuration never
 * reaches the loader.
 */
export async function readPluginPackage(input: string): Promise<PluginPackage> {
  let directory: string;
  try {
    directory = await realpath(input);
  } catch (error) {
    throw new Error(`插件包目录不存在：${input}`, { cause: error });
  }
  if (!(await stat(directory)).isDirectory())
    throw new Error('Plugin package path must be a directory: ' + input);

  const packageFile = await checkedFile(
    directory,
    join(directory, 'package.json'),
  );
  const data = await readJson(packageFile);
  const fields = isRecord(data) ? data : undefined;
  if (
    !fields ||
    !isMarketPackageName(fields.name) ||
    !isMarketVersion(fields.version)
  )
    throw new Error('Invalid plugin package: ' + packageFile);
  const references = parsePluginReferences(fields.kem);

  const manifestFile = await checkedFile(
    directory,
    resolveFile(directory, references.manifest),
  );
  const manifest = parsePluginManifest(
    await readJson(manifestFile),
    manifestFile,
  );

  const configurationFile = references.configuration
    ? await checkedFile(
        directory,
        resolveFile(directory, references.configuration),
      )
    : undefined;
  const configuration = configurationFile
    ? parsePluginConfiguration(await readJson(configurationFile), manifest.id)
    : undefined;

  const hostFile = await checkedFile(
    directory,
    resolveFile(directory, manifest.host),
  );
  const author = readNpmAuthor(fields.author);
  return {
    directory,
    name: fields.name,
    version: fields.version,
    ...(author && { author }),
    manifest,
    ...(configuration && { configuration }),
    hostFile,
    privateFiles: [
      packageFile,
      manifestFile,
      ...(configurationFile ? [configurationFile] : []),
      hostFile,
    ],
  };
}
