import type { BundledPlugin } from '../sdk/manifest.ts';
import { Context, type Plugin } from '@deepseek-ai/cordis';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { Loader } from '@deepseek-ai/cordis-plugin-loader';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import {
  assertMarketOwnership,
  loadEntries,
  loadMarketEntries,
} from './profile.ts';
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
import { dirname } from 'node:path';
import type { RuntimeSnapshot, PluginInfo } from '../shared/protocol.ts';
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

async function readProfile(file?: string): Promise<Record<string, boolean>> {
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

export async function bootHost(
  profileFile?: string,
  bundled: Record<string, BundledPlugin> = {},
) {
  const builtins = Object.assign(
    Object.create(null) as Record<string, Plugin>,
    core,
  );
  for (const [id, manifest] of Object.entries(bundled)) {
    if (
      !/^[a-z][a-z0-9-]*$/.test(id) ||
      Object.hasOwn(builtins, id) ||
      manifest.apiVersion !== 1 ||
      !isMarketVersion(manifest.version) ||
      typeof manifest.author !== 'string' ||
      !manifest.author.trim()
    )
      throw new Error(`Invalid bundled plugin: ${id}`);
    builtins[id] = manifest.host ?? (() => {});
  }
  const profile = await readProfile(profileFile);
  const builtinIds = Object.keys(builtins);
  const entries = await loadEntries(profileFile, builtinIds);
  const root = profileFile && marketRoot(profileFile);
  let inventory = root ? await readMarketInventory(root) : [];
  const managed = root ? await loadMarketEntries(root, entries, inventory) : [];
  const marketMetadata = new Map(
    managed.map(({ entry, metadata }) => [entry.id, metadata]),
  );
  const marketWindows = new Map(
    managed.map(({ entry, marketWindow }) => [entry.id, marketWindow]),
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
    await loader.root.update(
      [...entries, ...managed.map(({ entry }) => entry)].map(
        (entry: EntryOptions) => ({
          ...entry,
          disabled: Object.hasOwn(profile, entry.id)
            ? !profile[entry.id]
            : (entry.disabled ??
              (Object.hasOwn(bundled, entry.id) &&
                bundled[entry.id].defaultEnabled === false)),
        }),
      ),
    );
    await loader.await();

    function snapshot(): RuntimeSnapshot {
      const plugins = [...loader.entries()].map((entry): PluginInfo => {
        const { id } = entry;
        const manifest = Object.hasOwn(bundled, id) ? bundled[id] : undefined;
        const metadata = manifest
          ? { author: manifest.author, version: manifest.version }
          : marketMetadata.get(id);
        const marketWindow = marketWindows.get(id);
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
          ...(liveDirectories.has(id) && { managed: true }),
          ...(marketWindow && { marketWindow }),
          ...(metadata && { metadata: { ...metadata } }),
          enabled: !entry.disabled,
          state: entry.disabled
            ? 'disabled'
            : entry.fiber
              ? states[entry.fiber.state]
              : 'failed',
        };
      });
      return { plugins, report: ctx.get('report') ?? null, marketWindows: 1 };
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
        const changed = entry.disabled !== !enabled;
        if (!changed && Object.hasOwn(profile, id) && profile[id] === enabled)
          return snapshot();
        if (changed) {
          await loader.update(id, { disabled: !enabled });
          await loader.await();
        }
        try {
          if (
            !entry.disabled &&
            (!entry.fiber || states[entry.fiber.state] === 'failed')
          )
            throw new Error('Plugin activation failed: ' + id);
          if (profileFile) {
            await mkdir(dirname(profileFile), { recursive: true });
            await writeFile(
              profileFile + '.tmp',
              JSON.stringify({ ...profile, [id]: enabled }, null, 2),
            );
            await rename(profileFile + '.tmp', profileFile);
          }
          profile[id] = enabled;
        } catch (error) {
          if (changed) {
            await loader.update(id, { disabled: enabled });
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
              assertMarketOwnership(
                target,
                [...entries, ...(await loadEntries(profileFile, builtinIds))],
                current,
              );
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
              async (pkg, { entry, metadata, marketWindow }) => {
                await checkOwnership();
                const previous = installed && {
                  ...loader.resolve(target.id).options,
                };
                const next = [
                  ...current.filter(({ id }) => id !== target.id),
                  pkg,
                ];
                const enabled = profile[target.id] !== false;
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
                  await checkOwnership();
                  await commitMarketInventory(root, next);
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
                inventory = next;
                marketMetadata.set(pkg.id, metadata);
                marketWindows.set(pkg.id, marketWindow);
                liveDirectories.set(pkg.id, pkg.directory);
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

    function marketClient(id: string, version: string) {
      return serialize(async () => {
        const pkg = inventory.find(
          (item) => item.id === id && item.version === version,
        );
        if (!root || !pkg || marketWindows.get(id)?.version !== version) return;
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
          const next = current.filter((item) => item.id !== id);
          try {
            await loader.update(id, { disabled: true });
            await loader.await();
            await commitMarketInventory(root, next);
          } catch (error) {
            await loader.update(id, { disabled: wasDisabled });
            await loader.await();
            throw error;
          }
          loader.remove(id);
          inventory = next;
          marketMetadata.delete(id);
          marketWindows.delete(id);
          liveDirectories.delete(id);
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
      setEnabled,
      marketClient,
      uninstallMarket,
      marketInstalled,
      installMarket,
      installLocal: (archive: Buffer) => installPackage(archive),
      async dispose() {
        await pending;
        await ctx.fiber.dispose();
      },
    };
  } catch (error) {
    await ctx.fiber.dispose();
    throw error;
  }
}
