import type { Context, Fiber, Plugin } from '@deepseek-ai/cordis';
import { assertClientGraph } from '../../shared/client-graph.ts';
import type {
  ClientModuleEntry,
  RuntimeSnapshot,
} from '../../shared/protocol.ts';

// FiberState is a const enum erased from Cordis' ESM exports.
const PENDING = 0;
const ACTIVE = 2;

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
      const active = running.get(row.id);
      if (
        boot === snapshot.bootId &&
        active?.key === key &&
        (active.fiber.state === ACTIVE || active.fiber.state === PENDING) &&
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
    const waiting = new Set<string>();
    // Disposal of an unrelated provider can suspend a kept dependency by DI.
    // Retire its explicit descendants before deciding which artifacts to start.
    for (const row of graph.entries) {
      if (!keep.has(row.id)) continue;
      if (
        row.requires.every(
          (id) => keep.has(id) && running.get(id)?.fiber.state === ACTIVE,
        )
      )
        continue;
      keep.delete(row.id);
    }
    for (const row of [...graph.entries].reverse()) {
      if (keep.has(row.id)) continue;
      const registration = running.get(row.id);
      if (registration) await registration.fiber.dispose();
      running.delete(row.id);
    }
    let work = graph.entries.filter((row) => !keep.has(row.id));
    while (work.length) {
      const deferred: ClientModuleEntry[] = [];
      for (const row of work) {
        // A provider can occur later in the artifact graph. Let Cordis resolve
        // service injection before mounting explicit module dependants.
        if (
          !row.requires.some((id) => errors.has(id)) &&
          row.requires.some((id) => running.get(id)?.fiber.state !== ACTIVE)
        ) {
          deferred.push(row);
          continue;
        }
        let fiber: Fiber | undefined;
        try {
          const missing = row.requires.find(
            (id) => errors.has(id) || !running.has(id),
          );
          if (missing)
            throw new Error(`Client prerequisite failed: ${missing}`);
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
      // A newly provided service may have started an async consumer indirectly.
      // Observe its settled state before the next pass over explicit edges.
      for (const id of new Set(deferred.flatMap((row) => row.requires))) {
        const dependency = running.get(id);
        if (dependency) {
          try {
            await dependency.fiber.await();
          } catch (error) {
            errors.set(
              id,
              error instanceof Error ? error.message : String(error),
            );
          }
        }
      }
      if (
        work.length === deferred.length &&
        !deferred.some((row) =>
          row.requires.every(
            (id) => errors.has(id) || running.get(id)?.fiber.state === ACTIVE,
          ),
        )
      ) {
        for (const row of deferred) waiting.add(row.id);
        break;
      }
      work = deferred;
    }
    // A pending Fiber is still installed: Cordis activates it when a provider arrives.
    for (const [id, { fiber }] of running) {
      try {
        await fiber.await();
        if (fiber.state === PENDING) waiting.add(id);
      } catch (error) {
        errors.set(id, error instanceof Error ? error.message : String(error));
      }
    }
    return {
      ...snapshot,
      plugins: snapshot.plugins.map((plugin) =>
        errors.has(plugin.id)
          ? { ...plugin, clientError: errors.get(plugin.id) }
          : waiting.has(plugin.id)
            ? { ...plugin, clientPending: true as const }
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
