import type { BundledPlugin } from '../sdk/manifest.ts';
import { Context, type Plugin } from '@deepseek-ai/cordis';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { Loader } from '@deepseek-ai/cordis-plugin-loader';
import { randomUUID } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { assertMarketOwnership, loadMarketEntries } from './profile.ts';
import {
  isDisabledByPatch,
  readComposition,
  readProfileRows,
  resolveComposition,
  updateCompositionPatch,
  writeCompositionFile,
  type CompositionRow,
  type CompositionSource,
  type ResolvedComposition,
} from './composition.ts';
import {
  commitMarketInventory,
  LOCAL_OWNER,
  marketRoot,
  withLocalArchive,
  readMarketInventory,
  readMarketClient,
  removeMarketPackage,
  validateMarketTarget,
  withMarketLock,
  withStagedMarketPackage,
} from './market-install.ts';
import type {
  RuntimeChange,
  RuntimeSnapshot,
  PluginInfo,
} from '../shared/protocol.ts';
import {
  isMarketVersion,
  parseReleaseMetadata,
  type MarketRelease,
} from '../shared/market-index.ts';

declare module '@deepseek-ai/cordis' {
  interface Context {
    clock: { startedAt: string };
    report: NonNullable<RuntimeSnapshot['report']>;
  }
}

const core: Record<string, Plugin> = {
  clock(ctx) {
    ctx.provide('clock', { startedAt: new Date().toISOString() });
  },
  diagnostics: {
    inject: ['clock'],
    apply(ctx) {
      ctx.provide('report', {
        platform: process.platform,
        startedAt: ctx.clock.startedAt,
      });
    },
  },
};

// Indexed by Cordis 4.1's FiberState const enum (erased from its JS exports).
const states = [
  'pending',
  'loading',
  'active',
  'failed',
  'disposed',
  'unloading',
] as const;

interface BuiltinLayers {
  plugins: Record<string, Plugin>;
  rows: CompositionRow[];
}

function builtinLayers(bundled: Record<string, BundledPlugin>): BuiltinLayers {
  const plugins = Object.assign(
    Object.create(null) as Record<string, Plugin>,
    core,
  );
  const rows: CompositionRow[] = Object.keys(core).map((id) => ({
    id,
    name: `cordis:${id}`,
    bundle: 'kem',
    origin: 'builtin',
  }));
  for (const [id, manifest] of Object.entries(bundled)) {
    if (
      !/^[a-z][a-z0-9-]*$/.test(id) ||
      Object.hasOwn(plugins, id) ||
      manifest.apiVersion !== 1 ||
      !isMarketVersion(manifest.version) ||
      typeof manifest.author !== 'string' ||
      !manifest.author.trim()
    )
      throw new Error(`Invalid bundled plugin: ${id}`);
    if (
      manifest.bundle !== undefined &&
      !/^[a-z][a-z0-9-]*$/.test(manifest.bundle)
    )
      throw new Error(`Invalid bundled plugin bundle: ${id}`);
    plugins[id] = manifest.host ?? (() => {});
    rows.push({
      id,
      name: `cordis:${id}`,
      bundle: manifest.bundle ?? 'kem',
      origin: 'builtin',
      disabled: manifest.defaultEnabled === false,
    });
  }
  return { plugins, rows };
}

function marketRowsFrom(
  managed: Awaited<ReturnType<typeof loadMarketEntries>>,
  inventory: { id: string; version: string }[],
): CompositionRow[] {
  const versions = new Map(inventory.map((pkg) => [pkg.id, pkg.version]));
  return managed.map(({ entry }) => {
    const version = versions.get(entry.id);
    return {
      id: entry.id,
      name: entry.name,
      bundle: 'market',
      origin: 'market',
      ...(version !== undefined && { version }),
    };
  });
}

function assertComposition(
  composition: ResolvedComposition,
  file?: string,
): void {
  const errors = composition.diagnostics.filter(
    ({ level }) => level === 'error',
  );
  if (!errors.length) return;
  throw new Error(
    `Invalid plugin composition${file ? ` (${file})` : ''}: ${errors
      .map(({ message }) => message)
      .join('; ')}`,
  );
}

function entryOptions(rows: CompositionRow[]): EntryOptions[] {
  return rows.map(({ id, name, config, disabled }) => ({
    id,
    name,
    config,
    disabled,
  }));
}

export async function bootHost(
  profileFile?: string,
  bundled: Record<string, BundledPlugin> = {},
) {
  const bootId = randomUUID();
  let revision = 1;
  const listeners = new Set<(change: RuntimeChange) => void>();
  const { plugins: builtins, rows: builtinRows } = builtinLayers(bundled);
  const builtinIds = builtinRows.map(({ id }) => id);
  const root = profileFile && marketRoot(profileFile);
  let source: CompositionSource = await readComposition(
    profileFile,
    builtinIds,
  );
  let inventory = root ? await readMarketInventory(root) : [];
  const profileComposition = resolveComposition(builtinRows, [], source.patch);
  assertComposition(profileComposition, source.file);
  const managed = root
    ? await loadMarketEntries(root, profileComposition.rows, inventory)
    : [];
  let marketRows = marketRowsFrom(managed, inventory);
  let composition = resolveComposition(builtinRows, marketRows, source.patch);
  assertComposition(composition, source.file);

  const marketMetadata = new Map(
    managed.map(({ entry, metadata }) => [entry.id, metadata]),
  );
  const clients = new Map(
    managed.map(({ entry, client }) => [entry.id, client]),
  );
  const liveDirectories = new Map(
    inventory.map(({ id, directory }) => [id, directory]),
  );
  const ctx = new Context();
  try {
    await ctx.plugin(Loader, {
      baseUrl: profileFile && pathToFileURL(profileFile).href,
    });
    const loader = ctx.loader;
    Object.assign(loader.builtins, builtins);
    await loader.root.update(entryOptions(composition.rows));
    await loader.await();

    function snapshot(): RuntimeSnapshot {
      const rows = new Map(composition.rows.map((row) => [row.id, row]));
      const plugins = [...loader.entries()].map((entry): PluginInfo => {
        const { id } = entry;
        const row = rows.get(id);
        const manifest = Object.hasOwn(bundled, id) ? bundled[id] : undefined;
        const metadata = manifest
          ? { author: manifest.author, version: manifest.version }
          : marketMetadata.get(id);
        const client = clients.get(id);
        return {
          id,
          entry: entry.options.name,
          source: Object.hasOwn(builtins, id)
            ? 'builtin'
            : inventory.some(
                  (pkg) => pkg.id === id && pkg.registry === LOCAL_OWNER,
                )
              ? 'local'
              : 'profile',
          ...(manifest && { description: manifest.description }),
          ...(row && { bundle: row.bundle }),
          ...(row?.patched && { patched: true }),
          ...(liveDirectories.has(id) && { managed: true }),
          ...(client && { client }),
          ...(metadata && { metadata: { ...metadata } }),
          enabled: !entry.disabled,
          state: entry.disabled
            ? 'disabled'
            : entry.fiber
              ? states[entry.fiber.state]
              : 'failed',
        };
      });
      return { bootId, revision, plugins, report: ctx.get('report') ?? null };
    }

    function notify(ids: string[]) {
      revision += 1;
      const change = { revision, ids: [...new Set(ids)] };
      for (const listener of listeners) {
        try {
          listener(change);
        } catch (error) {
          console.error('Runtime listener failed', error);
        }
      }
    }

    function subscribe(listener: (change: RuntimeChange) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }

    // Apply profile changes and installs in the same order to the live Loader.
    let pending = Promise.resolve();
    function serialize<T>(task: () => Promise<T>) {
      const change = pending.then(task);
      pending = change.then(
        () => {},
        () => {},
      );
      return change;
    }

    function setEnabled(id: string, enabled: boolean) {
      return serialize(async () => {
        const entry = loader.resolve(id);
        const update = updateCompositionPatch(
          [...builtinRows, ...marketRows],
          composition.patch,
          id,
          enabled,
        );
        const changed = Boolean(entry.disabled) !== update.disabled;
        if (changed) {
          await loader.update(id, { disabled: update.disabled });
          await loader.await();
        }
        try {
          const active = loader.resolve(id);
          if (
            !update.disabled &&
            (!active.fiber || states[active.fiber.state] === 'failed')
          )
            throw new Error('Plugin activation failed: ' + id);
          const next = resolveComposition(
            builtinRows,
            marketRows,
            update.patch,
          );
          assertComposition(next, source.file);
          if (profileFile && update.changed) {
            await writeCompositionFile(profileFile, update.patch);
            source = {
              patch: update.patch,
              source: 'composition',
              file: source.file,
              exists: true,
            };
          } else {
            source = { ...source, patch: update.patch };
          }
          composition = next;
          if (changed || update.changed) notify([id]);
        } catch (error) {
          if (changed) {
            await loader.update(id, { disabled: !update.disabled });
            await loader.await();
          }
          throw error;
        }
        return snapshot();
      });
    }

    function marketInstalled(): Record<string, string> {
      return Object.fromEntries(
        inventory.map(({ id, version }) => [id, version]),
      );
    }

    async function installMarket(input: MarketRelease) {
      const selection = validateMarketTarget(input);
      const metadata = parseReleaseMetadata(input.metadata);
      return installPackage({ ...selection, ...(metadata && { metadata }) });
    }

    function replaceMarketRow(
      pkg: { id: string; version: string },
      entry: EntryOptions,
    ) {
      const next = [...marketRows];
      const index = next.findIndex(({ id }) => id === pkg.id);
      const row: CompositionRow = {
        id: pkg.id,
        name: entry.name,
        bundle: 'market',
        origin: 'market',
        version: pkg.version,
      };
      if (index >= 0) next[index] = row;
      else next.push(row);
      return next;
    }

    function installPackage(input: MarketRelease | Buffer) {
      if (!root)
        throw new Error(
          'Plugin installation requires a persistent plugin profile',
        );
      return serialize(() =>
        withMarketLock(root, (root) => {
          async function install(
            target: MarketRelease,
            preparedStage?: string,
          ) {
            const current = await readMarketInventory(root);
            async function checkOwnership() {
              const profileRows = await readProfileRows(
                profileFile,
                builtinRows,
              );
              assertMarketOwnership(target, profileRows, current);
            }
            await checkOwnership();
            const installed = current.find(({ id }) => id === target.id);
            if (installed?.directory !== liveDirectories.get(target.id)) {
              throw new Error(
                `Market plugin ${target.id} changed in another runtime. Restart the host.`,
              );
            }
            if (installed?.version === target.version) return snapshot();

            await withStagedMarketPackage(
              root,
              target,
              async (pkg, { entry, metadata, client }) => {
                await checkOwnership();
                const previous = installed && {
                  ...loader.resolve(target.id).options,
                };
                const nextInventory = [
                  ...current.filter(({ id }) => id !== target.id),
                  pkg,
                ];
                const enabled = !isDisabledByPatch(
                  composition.patch,
                  target.id,
                );
                const candidate: EntryOptions = {
                  ...entry,
                  disabled: !enabled,
                };
                let replacing = false;
                try {
                  if (previous) {
                    await loader.update(target.id, { disabled: true });
                    loader.remove(target.id);
                  }
                  replacing = true;
                  await loader.create(candidate);
                  await loader.await();
                  const active = loader.resolve(target.id);
                  if (
                    enabled &&
                    (active.disabled ||
                      !active.fiber ||
                      !['active', 'pending'].includes(
                        states[active.fiber.state],
                      ))
                  ) {
                    throw new Error('Plugin activation failed: ' + target.id);
                  }
                  const nextMarketRows = replaceMarketRow(pkg, entry);
                  const nextComposition = resolveComposition(
                    builtinRows,
                    nextMarketRows,
                    composition.patch,
                  );
                  assertComposition(nextComposition, source.file);
                  const profileRows = nextComposition.rows.filter(
                    ({ origin }) => origin !== 'market',
                  );
                  for (const item of nextInventory)
                    assertMarketOwnership(item, profileRows, nextInventory);
                  await checkOwnership();
                  await commitMarketInventory(root, nextInventory);
                  inventory = nextInventory;
                  marketRows = nextMarketRows;
                  composition = nextComposition;
                  marketMetadata.set(pkg.id, metadata);
                  clients.set(pkg.id, client);
                  liveDirectories.set(pkg.id, pkg.directory);
                  notify([target.id]);
                } catch (error) {
                  try {
                    if (replacing) {
                      await loader.update(target.id, { disabled: true });
                      loader.remove(target.id);
                      if (previous) await loader.create(previous);
                    } else if (previous) {
                      await loader.update(target.id, {
                        disabled: previous.disabled ?? false,
                      });
                    }
                    await loader.await();
                  } catch (rollbackError) {
                    throw new AggregateError(
                      [error, rollbackError],
                      `Could not restore plugin ${target.id}. Restart the host.`,
                    );
                  }
                  throw error;
                }
              },
              preparedStage,
            );
            return snapshot();
          }
          return Buffer.isBuffer(input)
            ? withLocalArchive(root, input, install)
            : install(input);
        }),
      );
    }

    function clientBundle(id: string, version: string) {
      return serialize(async () => {
        const pkg = inventory.find(
          (item) => item.id === id && item.version === version,
        );
        if (!root || !pkg || clients.get(id)?.version !== version) return;
        const entry = loader.resolve(id);
        if (
          entry.disabled ||
          !entry.fiber ||
          states[entry.fiber.state] !== 'active'
        )
          return;
        const committed = (await readMarketInventory(root)).find(
          (item) => item.id === id,
        );
        if (
          committed?.directory !== pkg.directory ||
          committed.version !== version ||
          committed.name !== pkg.name ||
          committed.registry !== pkg.registry
        )
          return;
        return readMarketClient(root, pkg);
      });
    }

    function uninstallMarket(id: string, version: string) {
      if (!root) return;
      return serialize(() =>
        withMarketLock(root, async (root) => {
          const current = await readMarketInventory(root);
          const pkg = current.find(
            (item) => item.id === id && item.version === version,
          );
          if (!pkg || liveDirectories.get(id) !== pkg.directory) return;
          const entry = loader.resolve(id);
          const wasDisabled = entry.disabled;
          const nextInventory = current.filter((item) => item.id !== id);
          const nextMarketRows = marketRows.filter((row) => row.id !== id);
          const nextComposition = resolveComposition(
            builtinRows,
            nextMarketRows,
            composition.patch,
          );
          assertComposition(nextComposition, source.file);
          try {
            await loader.update(id, { disabled: true });
            await loader.await();
            await commitMarketInventory(root, nextInventory);
          } catch (error) {
            await loader.update(id, { disabled: wasDisabled });
            await loader.await();
            throw error;
          }
          loader.remove(id);
          inventory = nextInventory;
          marketRows = nextMarketRows;
          composition = nextComposition;
          marketMetadata.delete(id);
          clients.delete(id);
          liveDirectories.delete(id);
          notify([id]);
          // The inventory commit is the uninstall even if the OS still holds a file open.
          await removeMarketPackage(root, pkg).catch((error) =>
            console.warn('Could not remove market package files', error),
          );
          return snapshot();
        }),
      );
    }

    return {
      snapshot,
      stableSnapshot: () => serialize(async () => snapshot()),
      subscribe,
      revision: () => revision,
      bootId: () => bootId,
      setEnabled,
      clientBundle,
      uninstallMarket,
      marketInstalled,
      installMarket,
      installLocal: (archive: Buffer) => installPackage(archive),
      async dispose() {
        await pending;
        listeners.clear();
        await ctx.fiber.dispose();
      },
    };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}

export async function dumpComposition(
  profileFile?: string,
  bundled: Record<string, BundledPlugin> = {},
) {
  const { rows: builtinRows } = builtinLayers(bundled);
  const source = await readComposition(
    profileFile,
    builtinRows.map(({ id }) => id),
  );
  const root = profileFile && marketRoot(profileFile);
  const inventory = root ? await readMarketInventory(root) : [];
  const profileComposition = resolveComposition(builtinRows, [], source.patch);
  const marketDiagnostics: typeof profileComposition.diagnostics = [];
  let managed: Awaited<ReturnType<typeof loadMarketEntries>> = [];
  if (root) {
    try {
      managed = await loadMarketEntries(
        root,
        profileComposition.rows,
        inventory,
      );
    } catch (error) {
      marketDiagnostics.push({
        level: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  const marketRows = marketRowsFrom(managed, inventory);
  const composition = resolveComposition(builtinRows, marketRows, source.patch);
  composition.diagnostics.push(...marketDiagnostics);
  return {
    profile: profileFile ?? null,
    composition: source.file ?? null,
    source: source.source,
    rows: composition.rows.map(
      ({ id, name, bundle, origin, disabled, patched, version }) => ({
        id,
        name,
        bundle,
        origin,
        disabled: Boolean(disabled),
        ...(patched && { patched: true }),
        ...(version && { version }),
      }),
    ),
    pending: composition.pending,
    diagnostics: composition.diagnostics,
  };
}
