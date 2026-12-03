import { clientRegistry } from './client-graph.ts';
import {
  parseDevPluginDirectories,
  readDevPlugins,
  reloadDevClient,
  watchDevPlugin,
} from './dev-plugin.ts';
import type { BundledPlugin } from '../sdk/manifest.ts';
import { Context, type Plugin } from '@deepseek-ai/cordis';
import type { EntryOptions } from '@deepseek-ai/cordis-plugin-loader';
import { Loader } from '@deepseek-ai/cordis-plugin-loader';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { assertMarketOwnership, loadMarketEntries } from './profile.ts';
import {
  ConfigurationService,
  createConfigurationStore,
  readStoredPluginSettings,
} from './configuration.ts';
import {
  parsePluginConfiguration,
  type PluginConfiguration,
  type PluginConfigurationService,
  type PluginSettingValue,
} from '../shared/plugin-settings.ts';
import {
  compositionPath,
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
  sameLocalArchive,
  removeMarketPackage,
  validateMarketTarget,
  withMarketLock,
  withStagedMarketPackage,
} from './market-install.ts';
import type { RuntimeSnapshot, PluginInfo } from '../shared/protocol.ts';
import {
  compareMarketVersions,
  isMarketVersion,
  parseReleaseMetadata,
  type MarketRelease,
} from '../shared/market-index.ts';
import {
  parsePluginMetadata,
  type PluginMetadata,
} from '../shared/plugin-metadata.ts';
import { ShortcutService, type ShortcutBridge } from './shortcuts.ts';
import { readStoredShortcutSettings } from './shortcut-store.ts';
import {
  defaultShortcutSettings,
  type GlobalShortcutRequest,
  type GlobalShortcutResult,
  type ShortcutScope,
} from '../shared/shortcuts.ts';

declare module '@deepseek-ai/cordis' {
  interface Context {
    clock: { startedAt: string };
    report: NonNullable<RuntimeSnapshot['report']>;
    configuration: PluginConfigurationService;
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
  metadata: Map<string, PluginMetadata>;
}

function builtinLayers(bundled: Record<string, BundledPlugin>): BuiltinLayers {
  const plugins = Object.assign(
    Object.create(null) as Record<string, Plugin>,
    core,
  );
  const metadata = new Map<string, PluginMetadata>();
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
    metadata.set(
      id,
      parsePluginMetadata(
        { category: manifest.category, tags: manifest.tags },
        `bundled plugin ${id}`,
      ),
    );
    plugins[id] = manifest.host ?? (() => {});
    rows.push({
      id,
      name: `cordis:${id}`,
      bundle: manifest.bundle ?? 'kem',
      origin: 'builtin',
      disabled: manifest.defaultEnabled === false,
    });
  }
  return { plugins, rows, metadata };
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

function entryOptions({
  id,
  name,
  config,
  disabled,
}: CompositionRow): EntryOptions {
  return { id, name, config, disabled };
}

export interface HostOptions {
  /** Persist a plugin-initiated update. Electron forwards it to the main
   * process, which owns serialized settings.json writes. */
  persistPluginSetting?: (
    key: string,
    value: PluginSettingValue,
  ) => void | Promise<void>;
  /** Ask Main to update the Electron globalShortcut registrations. */
  applyGlobalShortcuts?: (
    items: GlobalShortcutRequest[],
  ) => Promise<GlobalShortcutResult[]>;
  /** Ask Main to persist one user shortcut override. */
  persistShortcutBinding?: (
    key: string,
    scope: ShortcutScope,
    accelerator: string | null,
  ) => Promise<void>;
}

export async function bootHost(
  profileFile?: string,
  bundled: Record<string, BundledPlugin> = {},
  options: HostOptions = {},
) {
  const clientGraph = clientRegistry(bundled);
  const bootId = randomUUID();
  let revision = 1;
  const listeners = new Set<(snapshot: RuntimeSnapshot) => void>();
  const {
    plugins: builtins,
    rows: builtinRows,
    metadata: builtinMetadata,
  } = builtinLayers(bundled);
  const configurations = new Map<string, PluginConfiguration>();
  for (const [id, manifest] of Object.entries(bundled)) {
    if (manifest.configuration === undefined) continue;
    configurations.set(
      id,
      parsePluginConfiguration(manifest.configuration, id),
    );
  }
  const builtinIds = builtinRows.map(({ id }) => id);
  const root = profileFile && marketRoot(profileFile);
  const devs = new Map(
    (
      await readDevPlugins(
        parseDevPluginDirectories(process.env.KEM_DEV_PLUGIN),
      )
    ).map((dev) => [dev.id, dev] as const),
  );
  for (const dev of devs.values())
    if (Object.hasOwn(builtins, dev.id))
      throw new Error(`Dev plugin ${dev.id} conflicts with a builtin plugin`);
  let source: CompositionSource = await readComposition(
    profileFile,
    builtinIds,
  );
  let inventory = root ? await readMarketInventory(root) : [];
  // A dev directory replaces an installed package with the same ID until the
  // environment variable is removed.
  if (devs.size) inventory = inventory.filter(({ id }) => !devs.has(id));
  const profileComposition = resolveComposition(builtinRows, [], source);
  assertComposition(profileComposition, source.file);
  const managed = root
    ? await loadMarketEntries(root, profileComposition.rows, inventory)
    : [];
  for (const { entry, configuration } of managed)
    if (configuration) configurations.set(entry.id, configuration);
  let marketRows = marketRowsFrom(managed, inventory);
  for (const dev of devs.values())
    marketRows.push({
      id: dev.id,
      name: dev.entryName,
      bundle: 'dev',
      origin: 'market',
      version: dev.version,
    });
  let composition = resolveComposition(builtinRows, marketRows, source);
  assertComposition(composition, source.file);

  const marketMetadata = new Map<string, NonNullable<PluginInfo['metadata']>>();
  for (const { entry, metadata } of managed)
    marketMetadata.set(entry.id, metadata);
  for (const dev of devs.values())
    marketMetadata.set(dev.id, { ...dev.plugin, version: dev.version });
  const clients = new Map(
    managed.map(({ entry, client }) => [entry.id, client]),
  );
  const liveDirectories = new Map(
    inventory.map(({ id, directory }) => [id, directory]),
  );
  for (const dev of devs.values()) {
    if (dev.client) clients.set(dev.id, dev.client);
    if (dev.configuration) configurations.set(dev.id, dev.configuration);
    liveDirectories.set(dev.id, dev.directory);
  }
  const settingsFile = profileFile
    ? join(dirname(profileFile), 'settings.json')
    : undefined;
  const configuration = createConfigurationStore(
    configurations,
    (await readStoredPluginSettings(settingsFile)) ?? {},
    options.persistPluginSetting,
  );
  const shortcutSettings =
    (await readStoredShortcutSettings(settingsFile)) ??
    defaultShortcutSettings();
  const ctx = new Context();
  try {
    // Plugin-initiated updates must reach committed snapshots too; the hook is
    // installed once the first snapshot exists.
    let serviceChangesReady = false;
    new ConfigurationService(ctx, configuration, publishServiceChange);
    const shortcutBridge: ShortcutBridge = {
      applyGlobal:
        options.applyGlobalShortcuts ??
        (async (items) =>
          items.map((item) => ({
            ...item,
            ok: false,
            error: '全局快捷键服务不可用',
          }))),
      persistBinding:
        options.persistShortcutBinding ??
        (async () => {
          throw new Error('快捷键设置服务不可用');
        }),
    };
    await ctx.plugin(ShortcutService, {
      settings: shortcutSettings,
      bridge: shortcutBridge,
      onChange: publishServiceChange,
    });
    const shortcuts = ctx.shortcuts;
    shortcuts.registerKernel({
      id: 'open-settings',
      title: '打开设置',
      description: '切换到 KEM 设置页',
      defaultAccelerator: 'Ctrl+,',
      allowGlobal: false,
      configurable: true,
    });
    await ctx.plugin(Loader, {
      baseUrl: profileFile && pathToFileURL(profileFile).href,
    });
    const loader = ctx.loader;
    Object.assign(loader.builtins, builtins);
    await loader.root.update(composition.rows.map(entryOptions));
    await loader.await();
    await shortcuts.ready();

    function capture(): RuntimeSnapshot {
      const rows = new Map(composition.rows.map((row) => [row.id, row]));
      const plugins = [...loader.entries()].map((entry): PluginInfo => {
        const { id } = entry;
        const row = rows.get(id);
        const manifest = Object.hasOwn(bundled, id) ? bundled[id] : undefined;
        const pluginMetadata = builtinMetadata.get(id);
        const metadata =
          manifest && pluginMetadata
            ? {
                author: manifest.author,
                version: manifest.version,
                ...pluginMetadata,
              }
            : marketMetadata.get(id);
        const client = clients.get(id)?.info;
        const configurationSchema = configuration.schemaFor(id);
        const settings = configurationSchema && configuration.valuesFor(id);
        return {
          id,
          entry: entry.options.name,
          source: devs.has(id)
            ? 'dev'
            : Object.hasOwn(builtins, id)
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
          ...(configurationSchema && { configuration: configurationSchema }),
          ...(settings ? { settings } : {}),
          enabled: !entry.disabled,
          state: entry.disabled
            ? 'disabled'
            : entry.fiber
              ? states[entry.fiber.state]
              : 'failed',
        };
      });
      return {
        bootId,
        revision,
        plugins,
        clientGraph: clientGraph(plugins),
        report: ctx.get('report') ?? null,
        shortcuts: shortcuts.snapshot(),
      };
    }

    let committed = capture();
    const snapshot = () => committed;
    function publish(next = capture()) {
      committed = { ...next, revision: ++revision };
      for (const listener of listeners) {
        try {
          listener(committed);
        } catch (error) {
          console.error('Runtime listener failed', error);
        }
      }
    }

    function subscribe(listener: (snapshot: RuntimeSnapshot) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    }

    // Apply profile changes and installs in the same order to the live Loader.
    let pending = Promise.resolve();
    let mutating = false;
    let closing = false;
    let dirty = false;
    function serialize<T>(task: () => Promise<T>) {
      const change = pending.then(async () => {
        mutating = true;
        try {
          return await task();
        } finally {
          mutating = false;
        }
      });
      pending = change.then(
        () => {},
        () => {},
      );
      return change;
    }

    /** Re-read the shared settings file after the main process writes it. */
    function refreshPluginSettings() {
      return serialize(async () => {
        if (
          settingsFile &&
          (await configuration.refresh(() =>
            readStoredPluginSettings(settingsFile),
          ))
        )
          publish();
        return snapshot();
      });
    }

    function refreshShortcutSettings() {
      return serialize(async () => {
        if (!settingsFile) return snapshot();
        const stored = await readStoredShortcutSettings(settingsFile);
        if (stored) shortcuts.applySettings(stored);
        await shortcuts.ready();
        const next = capture();
        if (!isDeepStrictEqual(committed, next)) publish(next);
        return snapshot();
      });
    }

    function triggerShortcut(key: string, scope: ShortcutScope) {
      return shortcuts.dispatch(key, scope);
    }

    function setEnabled(id: string, enabled: boolean) {
      return serialize(async () => {
        const entry = loader.resolve(id);
        const update = updateCompositionPatch(
          builtinRows,
          marketRows,
          source,
          id,
          enabled,
        );
        const nextSource = { ...source, patch: update.patch };
        const next = resolveComposition(builtinRows, marketRows, nextSource);
        assertComposition(next, source.file);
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
          if (profileFile && update.changed) {
            await writeCompositionFile(profileFile, nextSource);
            nextSource.source = 'composition';
            nextSource.file = compositionPath(profileFile);
            nextSource.exists = true;
          }
          source = nextSource;
          composition = next;
          if (changed || update.changed) publish();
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
            const installed = current.find(({ id }) => id === target.id);
            // Keep a higher installed release when an older one is requested.
            if (
              installed &&
              compareMarketVersions(installed.version, target.version) > 0
            )
              return snapshot();
            async function checkOwnership() {
              const profileRows = await readProfileRows(
                profileFile,
                builtinRows,
              );
              assertMarketOwnership(target, profileRows, current);
            }
            await checkOwnership();
            if (devs.has(target.id)) {
              // A dev directory owns the live plugin. Update only the on-disk
              // inventory so the packaged release is ready when the dev
              // directory is removed; never replace the running dev plugin.
              if (
                installed?.version === target.version &&
                (!preparedStage ||
                  (await sameLocalArchive(root, installed, preparedStage)))
              )
                return snapshot();
              await withStagedMarketPackage(
                root,
                target,
                async (pkg) => {
                  await checkOwnership();
                  await commitMarketInventory(root, [
                    ...current.filter(({ id }) => id !== target.id),
                    pkg,
                  ]);
                },
                preparedStage,
              );
              return snapshot();
            }
            if (installed?.directory !== liveDirectories.get(target.id)) {
              throw new Error(
                `Market plugin ${target.id} changed in another runtime. Restart the host.`,
              );
            }
            if (
              installed?.version === target.version &&
              (!preparedStage ||
                (await sameLocalArchive(root, installed, preparedStage)))
            )
              return snapshot();

            await withStagedMarketPackage(
              root,
              target,
              async (
                pkg,
                { entry, metadata, client, configuration: schema },
              ) => {
                await checkOwnership();
                const previous = installed && {
                  ...loader.resolve(target.id).options,
                };
                const nextInventory = [
                  ...current.filter(({ id }) => id !== target.id),
                  pkg,
                ];
                const nextMarketRows = replaceMarketRow(pkg, entry);
                // A fresh install is enabled even if the ID was disabled before.
                // Upgrades keep the user's existing enable/disable selection.
                const enable = installed
                  ? { patch: source.patch, changed: false }
                  : updateCompositionPatch(
                      builtinRows,
                      nextMarketRows,
                      source,
                      target.id,
                      true,
                    );
                const nextSource = { ...source, patch: enable.patch };
                const nextComposition = resolveComposition(
                  builtinRows,
                  nextMarketRows,
                  nextSource,
                );
                assertComposition(nextComposition, nextSource.file);
                const profileRows = nextComposition.rows.filter(
                  ({ origin }) => origin !== 'market',
                );
                for (const item of nextInventory)
                  assertMarketOwnership(item, profileRows, nextInventory);
                const resolved = nextComposition.rows.find(
                  ({ id }) => id === pkg.id,
                );
                if (!resolved || resolved.origin !== 'market')
                  throw new Error(`Missing resolved market plugin: ${pkg.id}`);
                let replacing = false;
                let schemaChange:
                  | Awaited<ReturnType<typeof configuration.stageSchema>>
                  | undefined;
                try {
                  if (previous) {
                    await loader.update(target.id, { disabled: true });
                    loader.remove(target.id);
                  }
                  replacing = true;
                  schemaChange = await configuration.stageSchema(
                    pkg.id,
                    schema,
                  );
                  await loader.create(entryOptions(resolved));
                  await loader.await();
                  const active = loader.resolve(target.id);
                  if (
                    !resolved.disabled &&
                    (active.disabled ||
                      !active.fiber ||
                      !['active', 'pending'].includes(
                        states[active.fiber.state],
                      ))
                  ) {
                    throw new Error('Plugin activation failed: ' + target.id);
                  }
                  await checkOwnership();
                  await commitMarketInventory(root, nextInventory);
                  if (profileFile && enable.changed) {
                    await writeCompositionFile(profileFile, nextSource);
                    nextSource.source = 'composition';
                    nextSource.file = compositionPath(profileFile);
                    nextSource.exists = true;
                  }
                  source = nextSource;
                  inventory = nextInventory;
                  marketRows = nextMarketRows;
                  composition = nextComposition;
                  marketMetadata.set(pkg.id, metadata);
                  clients.set(pkg.id, client);
                  liveDirectories.set(pkg.id, pkg.directory);
                } catch (error) {
                  try {
                    if (replacing) {
                      try {
                        if (
                          [...loader.entries()].some(({ id }) => id === pkg.id)
                        ) {
                          await loader.update(pkg.id, { disabled: true });
                          loader.remove(pkg.id);
                        }
                      } finally {
                        schemaChange?.rollback();
                      }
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
                      { cause: rollbackError },
                    );
                  }
                  throw error;
                }
                schemaChange.commit();
                publish();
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

    function clientResource(
      id: string,
      version: string,
      revision: string,
      assetPath: string,
    ) {
      const dev = devs.get(id);
      if (dev) {
        return serialize(async () => {
          const client = clients.get(id);
          if (
            !client ||
            client.info.version !== version ||
            client.info.revision !== revision
          )
            return;
          const entry = loader.resolve(id);
          if (
            entry.disabled ||
            !entry.fiber ||
            states[entry.fiber.state] !== 'active'
          )
            return;
          return client.artifact.read(assetPath);
        });
      }
      return serialize(async () => {
        const pkg = inventory.find(
          (item) => item.id === id && item.version === version,
        );
        const client = clients.get(id);
        if (!root || !pkg || client?.artifact.revision !== revision) return;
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
        return client.artifact.read(assetPath);
      });
    }

    function uninstallMarket(id: string) {
      if (!root) return;
      return serialize(() =>
        withMarketLock(root, async (root) => {
          const current = await readMarketInventory(root);
          const pkg = current.find((item) => item.id === id);
          if (devs.has(id)) {
            // A dev directory overrides the packaged release. Remove only the
            // installed package; the dev plugin keeps running from its directory.
            if (pkg) {
              await commitMarketInventory(
                root,
                current.filter((item) => item.id !== id),
              );
              await removeMarketPackage(root, pkg).catch((error) =>
                console.warn('Could not remove market package files', error),
              );
            }
            return snapshot();
          }
          if (!pkg || liveDirectories.get(id) !== pkg.directory) return;
          const entry = loader.resolve(id);
          const wasDisabled = entry.disabled;
          const nextInventory = current.filter((item) => item.id !== id);
          const nextMarketRows = marketRows.filter((row) => row.id !== id);
          const nextComposition = resolveComposition(
            builtinRows,
            nextMarketRows,
            source,
          );
          assertComposition(nextComposition, source.file);
          let schemaChange:
            | Awaited<ReturnType<typeof configuration.stageSchema>>
            | undefined;
          try {
            await loader.update(id, { disabled: true });
            await loader.await();
            schemaChange = await configuration.stageSchema(id, undefined);
            await commitMarketInventory(root, nextInventory);
          } catch (error) {
            schemaChange?.rollback();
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
          schemaChange.commit();
          publish();
          // The inventory commit is the uninstall even if the OS still holds a file open.
          await removeMarketPackage(root, pkg).catch((error) =>
            console.warn('Could not remove market package files', error),
          );
          return snapshot();
        }),
      );
    }

    function reconcile() {
      if (dirty || closing) return;
      dirty = true;
      void serialize(async () => {
        try {
          if (closing) return;
          await loader.await();
          const next = capture();
          if (!isDeepStrictEqual(committed, next)) publish(next);
        } finally {
          dirty = false;
        }
      }).catch((error) =>
        console.warn('Could not reconcile Host status', error),
      );
    }

    // Queue invalidation behind Loader mutations to keep staged scopes private.
    ctx.on('internal/status', reconcile, { global: true });
    serviceChangesReady = true;
    function publishServiceChange() {
      if (!serviceChangesReady || closing) return;
      if (mutating) reconcile();
      else publish();
    }

    const stopWatching = [...devs.values()].map((dev) =>
      watchDevPlugin(dev, () => {
        void serialize(async () => {
          if (closing) return;
          try {
            let changed = false;
            for (let attempt = 0; attempt < 3 && !changed; attempt++) {
              try {
                changed = await reloadDevClient(dev);
              } catch (error) {
                // A rebuild can be observed mid-write; retry the hash scan.
                if (attempt === 2) throw error;
                await new Promise((resolve) => setTimeout(resolve, 200));
              }
            }
            if (!changed || !dev.client) return;
            clients.set(dev.id, dev.client);
            publish();
          } catch (error) {
            console.warn(
              `Could not reload the dev plugin client ${dev.id}`,
              error,
            );
          }
        });
      }),
    );

    return {
      snapshot,
      stableSnapshot: () => serialize(async () => snapshot()),
      subscribe,
      setEnabled,
      clientResource,
      uninstallMarket,
      marketInstalled,
      installMarket,
      installLocal: (archive: Buffer) => installPackage(archive),
      updatePluginSetting: (key: string, value: PluginSettingValue) =>
        ctx.configuration.update(key, value),
      refreshPluginSettings,
      refreshShortcutSettings,
      triggerShortcut,
      async dispose() {
        closing = true;
        for (const stop of stopWatching) stop();
        await pending;
        listeners.clear();
        await shortcuts.close();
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
  const profileComposition = resolveComposition(builtinRows, [], source);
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
  const composition = resolveComposition(builtinRows, marketRows, source);
  composition.diagnostics.push(...marketDiagnostics);
  return {
    profile: profileFile ?? null,
    composition: source.file ?? null,
    source: source.source,
    layers: source.layers?.map(({ path }) => path) ?? [],
    rows: composition.rows.map(
      ({ id, name, bundle, origin, disabled, patched, version, config }) => ({
        id,
        name,
        ...(config !== undefined && { config }),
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
