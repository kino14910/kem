import { watch } from 'node:fs';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import type { ClientInfo } from '../shared/protocol.ts';
import type { PluginConfiguration } from '../shared/plugin-settings.ts';
import type { PluginMetadata } from '../shared/plugin-metadata.ts';
import type { PluginClientDeclaration } from '../shared/plugin-manifest.ts';
import { loadClientArtifact, type ClientArtifact } from './client-artifact.ts';
import { pluginManifestMetadata } from '../shared/plugin-manifest.ts';
import { readPluginPackage } from './plugin-package.ts';

export type DevClientDeclaration = PluginClientDeclaration;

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
  const pkg = await readPluginPackage(input);
  const manifest = pkg.manifest;
  const clientDeclaration = manifest.client;
  const artifact =
    clientDeclaration &&
    (await loadClientArtifact(
      pkg.directory,
      clientDeclaration,
      pkg.privateFiles,
    ));
  return {
    id: manifest.id,
    name: pkg.name,
    version: pkg.version,
    directory: pkg.directory,
    entryName: pathToFileURL(pkg.hostFile).href,
    plugin: pluginManifestMetadata(manifest),
    ...(pkg.configuration && { configuration: pkg.configuration }),
    ...(clientDeclaration && { clientDeclaration }),
    ...(clientDeclaration &&
      artifact && {
        client: {
          artifact,
          info: {
            entry: clientDeclaration.entry,
            label: clientDeclaration.label,
            version: pkg.version,
            revision: artifact.revision,
            ...(clientDeclaration.requires !== undefined && {
              requires: clientDeclaration.requires,
            }),
          },
        },
      }),
    privateFiles: pkg.privateFiles,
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
