import type { Context, Fiber, Plugin } from '@deepseek-ai/cordis';
import type { RuntimeSnapshot } from '../shared/protocol.ts';

type Loader = () => Promise<Plugin>;

/** Reconcile client plugin fibers with Host snapshots. A failed client is retried on
 * refresh and cannot stop unrelated contributions from mounting. */
export function createClientPlugins(
  ctx: Context,
  modules: Record<string, Loader>,
  loadClient?: (id: string, version: string) => Promise<Plugin>,
) {
  const running = new Map<string, { fiber: Fiber; revision: string }>();
  return async function reconcile(snapshot: RuntimeSnapshot) {
    const desired = snapshot.plugins.flatMap((plugin) => {
      if (plugin.state !== 'active') return [];
      if (plugin.source === 'builtin' && Object.hasOwn(modules, plugin.id))
        return [{ plugin, revision: 'builtin', load: modules[plugin.id] }];
      if (plugin.managed && plugin.client && loadClient)
        return [
          {
            plugin,
            revision: plugin.client.version,
            load: () => loadClient(plugin.id, plugin.client!.version),
          },
        ];
      return [];
    });
    for (const [id, active] of running) {
      const wanted = desired.find((entry) => entry.plugin.id === id);
      if (wanted?.revision === active.revision) continue;
      await active.fiber.dispose();
      running.delete(id);
    }
    for (const entry of desired) {
      if (running.has(entry.plugin.id)) continue;
      let fiber: Fiber | undefined;
      try {
        fiber = ctx.plugin(await entry.load());
        await fiber.await();
        running.set(entry.plugin.id, { fiber, revision: entry.revision });
      } catch (error) {
        await fiber?.dispose();
        entry.plugin.clientError =
          error instanceof Error ? error.message : String(error);
      }
    }
    return snapshot;
  };
}
