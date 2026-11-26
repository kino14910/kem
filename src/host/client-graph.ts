import {
  composeClientGraph,
  parseClientRequires,
} from '../shared/client-graph.ts';
import type { ClientModuleEntry, PluginInfo } from '../shared/protocol.ts';
import type { BundledPlugin } from '../sdk/manifest.ts';

/** Renderer loaders resolve these declarations; their presence must never be
 * used by a window to decide which modules belong to this Host generation. */
export function clientRegistry(bundled: Record<string, BundledPlugin>) {
  const builtins = new Map<string, ClientModuleEntry>([
    [
      'diagnostics',
      {
        id: 'diagnostics',
        kind: 'builtin',
        version: '1',
        revision: '1',
        requires: [],
      },
    ],
  ]);
  for (const [id, manifest] of Object.entries(bundled)) {
    if (manifest.client === undefined) continue;
    if (
      !manifest.client ||
      typeof manifest.client !== 'object' ||
      Array.isArray(manifest.client)
    )
      throw new Error(`Invalid builtin client declaration: ${id}`);
    builtins.set(id, {
      id,
      kind: 'builtin',
      version: manifest.version,
      revision: manifest.version,
      requires: parseClientRequires(manifest.client.requires),
    });
  }
  return (plugins: PluginInfo[]) => {
    const rows: ClientModuleEntry[] = [];
    for (const plugin of plugins) {
      if (plugin.state !== 'active') continue;
      const builtin = builtins.get(plugin.id);
      if (builtin) rows.push(builtin);
      else if (plugin.managed && plugin.client) {
        const { version, revision, requires = [] } = plugin.client;
        rows.push({
          id: plugin.id,
          kind: 'market',
          version,
          revision,
          requires,
        });
      }
    }
    return composeClientGraph(rows);
  };
}
