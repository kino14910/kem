import type { Context, Fiber, Plugin } from '@deepseek-ai/cordis';
import type { RuntimeSnapshot } from '../shared/protocol.ts';

/** Reconcile the window's fibers with completed Host snapshots. A failed client
 * is retried on refresh and cannot stop unrelated contributions from mounting. */
export function createClientPlugins(
  ctx: Context,
  modules: Record<string, () => Promise<Plugin>>,
) {
  const running = new Map<string, Fiber>();
  return async function reconcile(snapshot: RuntimeSnapshot) {
    const desired = snapshot.plugins.filter(
      (p) =>
        p.source === 'builtin' &&
        p.state === 'active' &&
        Object.hasOwn(modules, p.id),
    );
    for (const [id, fiber] of running) {
      if (!desired.some((p) => p.id === id)) {
        await fiber.dispose();
        running.delete(id);
      }
    }
    for (const plugin of desired) {
      if (running.has(plugin.id)) continue;
      let fiber: Fiber | undefined;
      try {
        fiber = ctx.plugin(await modules[plugin.id]());
        await fiber.await();
        running.set(plugin.id, fiber);
      } catch (error) {
        await fiber?.dispose();
        plugin.clientError =
          error instanceof Error ? error.message : String(error);
      }
    }
    return snapshot;
  };
}
