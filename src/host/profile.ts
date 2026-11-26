import type { MarketTarget } from '../shared/market-index.ts';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { marketEntry, type MarketPackage } from './market-install.ts';

// Read the pre-composition module list. A composition.json supersedes it.
export async function readLegacyEntries(
  file: string | undefined,
  builtinIds: string[],
): Promise<EntryOptions[]> {
  if (!file) return [];
  let extra: unknown;
  try {
    extra = JSON.parse(
      await readFile(join(dirname(file), 'plugins.json'), 'utf8'),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  if (!Array.isArray(extra))
    throw new Error('plugins.json must contain an array of Loader entries');
  const entries: EntryOptions[] = [];
  const ids = new Set(builtinIds);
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

// Read the pre-composition enable map. A composition.json supersedes it.
export async function readLegacyProfile(
  file: string | undefined,
): Promise<Record<string, boolean>> {
  if (!file) return {};
  try {
    const value = JSON.parse(await readFile(file, 'utf8'));
    if (
      !value ||
      typeof value !== 'object' ||
      Array.isArray(value) ||
      Object.values(value).some((enabled) => typeof enabled !== 'boolean')
    ) {
      throw new Error('Invalid plugin profile');
    }
    return value;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw error;
  }
}

// A managed ID and npm package name each belong to a single Loader entry.
export function assertMarketOwnership(
  target: MarketTarget,
  entries: EntryOptions[],
  inventory: MarketPackage[],
) {
  if (entries.some(({ id }) => id === target.id)) {
    throw new Error(
      `Market plugin ${target.id} conflicts with a built-in or profile entry`,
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
      `Market package ${target.name} conflicts with a profile entry`,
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
