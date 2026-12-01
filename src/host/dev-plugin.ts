import { watch } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, sep, delimiter } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ClientInfo } from '../shared/protocol.ts';
import { parsePluginMetadata } from '../shared/plugin-metadata.ts';
import type { PluginMetadata } from '../shared/plugin-metadata.ts';
import { parsePluginConfiguration } from '../shared/plugin-settings.ts';
import type { PluginConfiguration } from '../shared/plugin-settings.ts';
import {
  isMarketId,
  isMarketPackageName,
  isMarketVersion,
  isRecord,
} from '../shared/market-index.ts';
import {
  loadClientArtifact,
  parseClientArtifact,
  type ClientArtifact,
} from './client-artifact.ts';

export interface DevClientDeclaration {
  root: string;
  entry: string;
  label: string;
  requires?: string[];
}

export interface DevPlugin {
  id: string;
  name: string;
  version: string;
  directory: string;
  /** Host module as a file URL; resolves without npm installation. */
  entryName: string;
  plugin: PluginMetadata;
  configuration?: PluginConfiguration;
  clientDeclaration?: DevClientDeclaration;
  client?: { artifact: ClientArtifact; info: ClientInfo };
  privateFiles: string[];
}

// Exclude Windows aliases and characters that cannot appear in a package path.
const unsafeComponent =
  /[. ]$|^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:[. ]|$)|[\\:<>"|?*%#\p{Cc}\p{Cf}\p{Cs}]/iu;

function contained(parent: string, child: string) {
  const path = relative(parent, child);
  return (
    path !== '' &&
    path !== '..' &&
    !path.startsWith('..' + sep) &&
    !isAbsolute(path)
  );
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function checkedFile(parent: string, path: string) {
  const canonical = await realpath(path);
  if (!contained(parent, canonical) || !(await stat(canonical)).isFile())
    throw new Error(
      'Dev plugin file escapes its directory or is not a file: ' + path,
    );
  return canonical;
}

/** `KEM_DEV_PLUGIN` accepts one package directory or a `path.delimiter`-separated
 * list; newlines are accepted too for readability in shell profiles. */
export function parseDevPluginDirectories(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(delimiter)
    .flatMap((entry) => entry.split(/\r?\n/))
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Read an unpacked plugin package for `KEM_DEV_PLUGIN`, skipping the market
 * lockfile and install steps that `marketEntry` requires. */
export async function readDevPlugin(input: string): Promise<DevPlugin> {
  const directory = await realpath(input);
  if (!(await stat(directory)).isDirectory())
    throw new Error('KEM_DEV_PLUGIN must point to a plugin package directory');

  const manifestPath = await checkedFile(
    directory,
    join(directory, 'package.json'),
  );
  const manifest = await readJson(manifestPath);
  const fields = isRecord(manifest) ? manifest : {};
  const kem = isRecord(fields.kem) ? fields.kem : {};
  const { name, version } = fields;
  if (
    !isMarketPackageName(name) ||
    !isMarketVersion(version) ||
    !isMarketId(kem.id) ||
    kem.apiVersion !== 1 ||
    typeof kem.host !== 'string' ||
    !kem.host.startsWith('./')
  )
    throw new Error('Invalid dev plugin manifest: ' + manifestPath);

  const parts = kem.host.slice(2).split('/');
  if (
    parts.some(
      (part) =>
        !part || /[\\:<>"|?*\p{Cc}]/u.test(part) || unsafeComponent.test(part),
    )
  )
    throw new Error('Invalid dev plugin host path: ' + manifestPath);
  const hostFile = await checkedFile(directory, join(directory, ...parts));

  const clientDeclaration = parseClientArtifact(kem.client);
  const plugin = parsePluginMetadata(
    { category: kem.category, tags: kem.tags },
    kem.id,
  );
  const configuration =
    kem.configuration === undefined
      ? undefined
      : parsePluginConfiguration(kem.configuration, kem.id);
  const privateFiles = [manifestPath, hostFile];
  const artifact =
    clientDeclaration &&
    (await loadClientArtifact(directory, clientDeclaration, privateFiles));
  return {
    id: kem.id,
    name,
    version,
    directory,
    entryName: pathToFileURL(hostFile).href,
    plugin,
    ...(configuration && { configuration }),
    ...(clientDeclaration && { clientDeclaration }),
    ...(clientDeclaration &&
      artifact && {
        client: {
          artifact,
          info: {
            entry: clientDeclaration.entry,
            label: clientDeclaration.label,
            version,
            revision: artifact.revision,
            ...(clientDeclaration.requires !== undefined && {
              requires: clientDeclaration.requires,
            }),
          },
        },
      }),
    privateFiles,
  };
}

/** Read every directory and reject duplicate plugin ids before boot. */
export async function readDevPlugins(
  inputs: readonly string[],
): Promise<DevPlugin[]> {
  const plugins = new Map<string, DevPlugin>();
  for (const input of inputs) {
    const plugin = await readDevPlugin(input);
    if (plugins.has(plugin.id))
      throw new Error(`Duplicate dev plugin id: ${plugin.id}`);
    plugins.set(plugin.id, plugin);
  }
  return [...plugins.values()];
}

/** Re-hash the client root. Returns false while the build output is unchanged. */
export async function reloadDevClient(plugin: DevPlugin) {
  if (!plugin.client || !plugin.clientDeclaration) return false;
  const artifact = await loadClientArtifact(
    plugin.directory,
    plugin.clientDeclaration,
    plugin.privateFiles,
  );
  const previous = plugin.client;
  if (artifact.revision === previous.info.revision) return false;
  plugin.client = {
    artifact,
    info: { ...previous.info, revision: artifact.revision },
  };
  return true;
}

/** Watch the client root. Vite keeps the root directory while emptying it, so
 * a rebuild reports every rewritten file here. */
export function watchDevPlugin(plugin: DevPlugin, onChange: () => void) {
  if (!plugin.client || !plugin.clientDeclaration) return () => {};
  const root = join(plugin.directory, plugin.clientDeclaration.root);
  let timer: NodeJS.Timeout | undefined;
  let watcher: ReturnType<typeof watch> | undefined;
  try {
    watcher = watch(root, { recursive: true }, () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(onChange, 200);
      timer.unref();
    });
  } catch (error) {
    console.warn('Could not watch the dev plugin client directory', error);
    return () => {};
  }
  const stopWatching = () => {
    if (timer) clearTimeout(timer);
    watcher?.close();
  };
  watcher.on('error', (error) => {
    console.warn('Dev plugin client watcher failed', error);
    stopWatching();
  });
  return stopWatching;
}
