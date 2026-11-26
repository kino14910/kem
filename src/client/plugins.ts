import type { Context, Fiber, Plugin } from '@deepseek-ai/cordis';
import { assertClientGraph } from '../shared/client-graph.ts';
import type { ClientModuleEntry, RuntimeSnapshot } from '../shared/protocol.ts';

type Loader = () => Promise<Plugin>;

/** Apply the Host's ordered desired graph. Fibers and failures belong to this
 * window; neither a broken client nor a missing prerequisite changes Host state. */
export function createClientPlugins(
  ctx: Context,
  modules: Record<string, Loader>,
  loadClient?: (
    id: string,
    version: string,
    revision: string,
  ) => Promise<Plugin>,
) {
  const running = new Map<string, { fiber: Fiber; key: string }>();
  let previous: ClientModuleEntry[] = [];
  let boot: string | undefined;
  return async function reconcile(snapshot: RuntimeSnapshot) {
    const graph = snapshot.clientGraph;
    assertClientGraph(graph);
    const keys = new Map<string, string>();
    const keep = new Set<string>();
    for (const row of graph.entries) {
      const key = JSON.stringify([
        row.kind,
        row.version,
        row.revision,
        row.requires,
      ]);
      keys.set(row.id, key);
      if (
        boot === snapshot.bootId &&
        running.get(row.id)?.key === key &&
        row.requires.every((id) => keep.has(id))
      )
        keep.add(row.id);
    }
    for (const row of [...previous].reverse()) {
      if (keep.has(row.id)) continue;
      const active = running.get(row.id);
      if (active) await active.fiber.dispose();
      running.delete(row.id);
    }
    previous = graph.entries;
    boot = snapshot.bootId;
    const errors = new Map(graph.blocked.map(({ id, error }) => [id, error]));
    for (const row of graph.entries) {
      if (keep.has(row.id)) continue;
      let fiber: Fiber | undefined;
      try {
        const missing = row.requires.find((id) => !running.has(id));
        if (missing) throw new Error(`Client prerequisite failed: ${missing}`);
        let plugin: Plugin;
        if (row.kind === 'builtin' && Object.hasOwn(modules, row.id))
          plugin = await modules[row.id]();
        else if (row.kind === 'market' && loadClient)
          plugin = await loadClient(row.id, row.version, row.revision);
        else throw new Error(`No ${row.kind} client loader for ${row.id}`);
        fiber = ctx.plugin(plugin);
        await fiber.await();
        running.set(row.id, { fiber, key: keys.get(row.id)! });
      } catch (error) {
        await fiber?.dispose();
        errors.set(
          row.id,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
    return {
      ...snapshot,
      plugins: snapshot.plugins.map((plugin) =>
        errors.has(plugin.id)
          ? { ...plugin, clientError: errors.get(plugin.id) }
          : plugin,
      ),
    };
  };
}

/** Serialize HTTP and stream arrivals. A late response from a retired Host
 * cannot roll a window back across a restart; equal revisions can retry failures. */
export function createSnapshotConsumer(
  reconcile: (s: RuntimeSnapshot) => Promise<RuntimeSnapshot>,
  publish: (s: RuntimeSnapshot) => void,
) {
  let current: RuntimeSnapshot | undefined;
  const retired = new Set<string>();
  let queue = Promise.resolve();
  return (snapshot: RuntimeSnapshot) => {
    const result = queue.then(async () => {
      if (
        current &&
        (retired.has(snapshot.bootId) ||
          (current.bootId === snapshot.bootId &&
            current.revision > snapshot.revision))
      )
        return current;
      const next = await reconcile(snapshot);
      if (current && current.bootId !== next.bootId)
        retired.add(current.bootId);
      current = next;
      publish(next);
      return next;
    });
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  };
}
