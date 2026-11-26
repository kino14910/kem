import type { ClientGraph, ClientModuleEntry } from './protocol.ts';

const idPattern = /^[a-z][a-z0-9-]*$/;

export function parseClientRequires(value: unknown): string[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.length > 64 ||
    value.some((id) => typeof id !== 'string' || !idPattern.test(id)) ||
    new Set(value).size !== value.length
  )
    throw new Error('Invalid client module requires');
  return [...value];
}

/** Order desired entries once, on the Host. An unsatisfied branch must not
 * prevent independent UI (or its owning Host plugin) from operating. */
export function composeClientGraph(
  candidates: ClientModuleEntry[],
): ClientGraph {
  const byId = new Map(candidates.map((row) => [row.id, row]));
  if (byId.size !== candidates.length)
    throw new Error('Duplicate client module id');
  const resolved = new Set<string>();
  const visiting = new Set<string>();
  const blocked = new Map<string, string>();
  const entries: ClientModuleEntry[] = [];
  function visit(row: ClientModuleEntry): boolean {
    if (resolved.has(row.id)) return true;
    if (blocked.has(row.id)) return false;
    if (visiting.has(row.id)) {
      blocked.set(
        row.id,
        `Client dependency cycle: ${[...visiting, row.id].join(' -> ')}`,
      );
      return false;
    }
    visiting.add(row.id);
    for (const id of row.requires) {
      const dep = byId.get(id);
      if (!dep || !visit(dep)) {
        if (!blocked.has(row.id))
          blocked.set(row.id, `Client prerequisite unavailable: ${id}`);
        visiting.delete(row.id);
        return false;
      }
    }
    visiting.delete(row.id);
    resolved.add(row.id);
    entries.push(row);
    return true;
  }
  for (const row of candidates) visit(row);
  return {
    entries,
    blocked: Array.from(blocked, ([id, error]) => ({ id, error })),
  };
}

/** Reject a malformed graph before tearing down any local Fiber. */
export function assertClientGraph(graph: ClientGraph): void {
  if (!graph || !Array.isArray(graph.entries) || !Array.isArray(graph.blocked))
    throw new Error('Invalid client graph');
  const seen = new Set<string>();
  for (const row of graph.entries) {
    if (
      !row ||
      typeof row.id !== 'string' ||
      !idPattern.test(row.id) ||
      seen.has(row.id) ||
      (row.kind !== 'builtin' && row.kind !== 'market') ||
      typeof row.version !== 'string' ||
      !row.version ||
      typeof row.revision !== 'string' ||
      !row.revision ||
      !Array.isArray(row.requires) ||
      parseClientRequires(row.requires).some((id) => !seen.has(id))
    )
      throw new Error('Invalid client graph entry');
    seen.add(row.id);
  }
  for (const row of graph.blocked) {
    if (
      !row ||
      typeof row.id !== 'string' ||
      !idPattern.test(row.id) ||
      seen.has(row.id) ||
      typeof row.error !== 'string' ||
      !row.error
    )
      throw new Error('Invalid blocked client entry');
    seen.add(row.id);
  }
}
