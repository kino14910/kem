import type { MarketTarget } from '../shared/market-index.ts';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { marketEntry, type MarketPackage } from './market-install.ts';

// The editable module list is separate from the UI's atomic enable/disable overrides.
export async function loadEntries(
  file: string | undefined,
  builtins: string[],
): Promise<EntryOptions[]> {
  const entries: EntryOptions[] = builtins.map((id) => ({
    id,
    name: `cordis:${id}`,
  }));
  if (!file) return entries;
  let extra: unknown;
  try {
    extra = JSON.parse(
      await readFile(join(dirname(file), 'plugins.json'), 'utf8'),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return entries;
    throw error;
  }
  if (!Array.isArray(extra))
    throw new Error('plugins.json must contain an array of Loader entries');
  const ids = new Set(builtins);
  for (const item of extra) {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !/^[a-z][a-z0-9-]*$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.name !== 'string' ||
      !item.name.trim() ||
      (item.disabled !== undefined && typeof item.disabled !== 'boolean')
    ) {
      throw new Error(
        `Invalid or duplicate plugins.json entry: ${JSON.stringify(item)}`,
      );
    }
    ids.add(item.id);
    entries.push({
      id: item.id,
      name: item.name,
      config: item.config,
      disabled: item.disabled,
    });
  }
  return entries;
}

// A managed ID and npm package name each belong to a single Loader entry.
export function assertMarketOwnership(
  target: MarketTarget,
  entries: EntryOptions[],
  inventory: MarketPackage[],
) {
  if (entries.some(({ id }) => id === target.id)) {
    throw new Error(
      `Market plugin ${target.id} conflicts with a built-in or plugins.json entry`,
    );
  }
  if (
    entries.some(({ name }) => {
      const specifier = name.trim().toLowerCase();
      return (
        specifier === target.name || specifier.startsWith(target.name + '/')
      );
    })
  ) {
    throw new Error(
      `Market package ${target.name} conflicts with a plugins.json entry`,
    );
  }
  const owned = inventory.find(({ id }) => id === target.id);
  if (
    owned &&
    (owned.name !== target.name || owned.registry !== target.registry)
  ) {
    throw new Error(
      `Market plugin ${target.id} is already owned by ${owned.name} at ${owned.registry}`,
    );
  }
  const other = inventory.find(
    ({ name, id }) => name === target.name && id !== target.id,
  );
  if (other)
    throw new Error(
      `Market package ${target.name} is already owned by ${other.id}`,
    );
}

export function loadMarketEntries(
  root: string,
  entries: EntryOptions[],
  inventory: MarketPackage[],
) {
  return Promise.all(
    inventory.map((pkg) => {
      assertMarketOwnership(pkg, entries, inventory);
      return marketEntry(root, pkg);
    }),
  );
}
