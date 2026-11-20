<script lang="ts">
  import { onMount } from 'svelte';
  import { get } from 'svelte/store';
  import { SvelteMap } from 'svelte/reactivity';
  import Puzzle from '@lucide/svelte/icons/puzzle';
  import MarketWindow from './MarketWindow.svelte';
  import PluginBottomBar from './PluginBottomBar.svelte';
  import type { BottomBar } from './bottom-bar';
  import TitleBar from './TitleBar.svelte';
  import NavRail from './NavRail.svelte';
  import type { NavRailService } from './nav-rail';
  import PluginManager from './PluginManager.svelte';
  import { stateLabel, description } from './plugin-display';
  import WorkbenchSwitch from './WorkbenchSwitch.svelte';
  import type { createSlots } from './slots';
  import type { MarketClient, MarketInstall } from './market';
  import { MAX_LOCAL_ARCHIVE_BYTES } from '../shared/protocol';
  import type { RuntimeSnapshot } from '../shared/protocol';

  interface Props {
    rail: NavRailService;
    panels: ReturnType<typeof createSlots>['entries'];
    market: MarketClient;
    load: () => Promise<RuntimeSnapshot>;
    toggle: (id: string, enabled: boolean) => Promise<RuntimeSnapshot>;
  }
  let { rail, panels, market, load, toggle }: Props = $props();

  const windowId = (id: string) => `market:${id}`;
  let marketPage = $derived($rail.active?.marketWindow === true);
  let pluginsPage = $derived($rail.active?.id === 'plugins');
  let panelId = $derived($rail.active?.panelId);
  let Page = $derived($rail.active?.view);
  let SelectedPanel = $derived(panelId ? $panels.get(panelId) : undefined);

  let snapshot = $state.raw<RuntimeSnapshot | null>(null);
  let busy = $state(false);
  function activeWindows(next: RuntimeSnapshot | null) {
    return next?.marketWindows === 1 ? next.plugins.flatMap((plugin) =>
      plugin.managed && plugin.enabled && plugin.state === 'active' && plugin.marketWindow
        ? [{ id: plugin.id, ...plugin.marketWindow }]
        : []
    ) : [];
  }
  let windows = $derived(activeWindows(snapshot));
  const bars = new SvelteMap<string, BottomBar>();
  function onBottomBar(id: string, bar: BottomBar | null) {
    if (bar) bars.set(id, bar);
    else bars.delete(id);
  }
  const registered = new SvelteMap<string, { label: string; dispose: () => Promise<void> }>();

  function applySnapshot(next: RuntimeSnapshot | null) {
    snapshot = next;
    const desired = new Map(activeWindows(next).map(({ id, label }) => [windowId(id), label]));
    const selected = get(rail).active?.id;
    for (const [id, registration] of registered) {
      if (desired.get(id) === registration.label) continue;
      void registration.dispose();
      registered.delete(id);
    }
    for (const [id, label] of desired) {
      if (registered.has(id)) continue;
      registered.set(id, { label, dispose: rail.add({ id, label, marketWindow: true, icon: Puzzle }) });
    }
    if (selected && desired.has(selected)) rail.select(selected);
  }
  let error = $state('');
  async function refresh(operation: () => Promise<RuntimeSnapshot>) {
    if (busy) return;
    busy = true;
    error = '';
    try { applySnapshot(await operation()); }
    catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      try { applySnapshot(await load()); }
      catch { applySnapshot(null); }
    }
    finally { busy = false; }
  }
  async function installPlugin(target: MarketInstall) {
    if (busy) throw new Error('Host 正忙，请稍后重试');
    busy = true;
    error = '';
    try {
      const result = await market.install(target);
      try { applySnapshot(await load()); }
      catch (cause) {
        applySnapshot(null);
        error = `插件已安装，但刷新已安装列表失败 · ${cause instanceof Error ? cause.message : String(cause)}`;
      }
      return result;
    } catch (cause) {
      try { applySnapshot(await load()); }
      catch { applySnapshot(null); }
      throw cause;
    } finally { busy = false; }
  }
  async function toggleAll(enabled: boolean) {
    if (busy || !snapshot) return;
    const targets = snapshot.plugins.filter(plugin => plugin.enabled !== enabled).map(plugin => plugin.id);
    if (!targets.length) return;
    busy = true;
    error = '';
    try {
      let next: RuntimeSnapshot | null = null;
      for (const id of targets) next = await toggle(id, enabled);
      applySnapshot(next ?? (await load()));
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      try { applySnapshot(await load()); }
      catch { applySnapshot(null); }
    } finally {
      busy = false;
    }
  }
  onMount(() => {
    void refresh(load);
    return () => {
      for (const registration of registered.values()) void registration.dispose();
      registered.clear();
    };
  });
  function installLocal(file: File) {
    return refresh(async () => {
      if (file.size > MAX_LOCAL_ARCHIVE_BYTES) throw new Error('本地插件包不能超过 32 MiB');
      await market.installLocal(file);
      return load();
    });
  }
  function uninstall(id: string, version: string) {
    if (window.confirm(`卸载 ${id} ${version}？`))
      return refresh(async () => {
        await market.uninstall(id, version);
        return load();
      });
    return Promise.resolve();
  }
</script>
<svelte:window onfocus={() => void refresh(load)} />
<TitleBar />
<div class="workspace">
<NavRail {rail} />
<main>
  {#each windows as plugin (JSON.stringify([plugin.id, plugin.version]))}
    <MarketWindow {...plugin} {onBottomBar} visible={$rail.active?.id === windowId(plugin.id)} />
  {/each}
  {#if Page}<Page />{:else if !marketPage}
  {#if !pluginsPage}
  <div class="heading"><div><p class="eyebrow">CORDIS / HOST</p><h1>{panelId ? $rail.active?.label : '插件运行时'}</h1></div>
    <button class="btn preset-tonal-surface" disabled={busy} onclick={() => refresh(load)}>刷新</button></div>
  {/if}
  {#if error}<p role="alert">操作失败 · {error}</p>{/if}
  {#if snapshot && panelId}
    {#if SelectedPanel}<SelectedPanel {snapshot} />{/if}
  {:else if snapshot && pluginsPage}
    <PluginManager plugins={snapshot.plugins} supportsMarketWindows={snapshot.marketWindows === 1} {busy} {market} onInstall={installPlugin} onInstallLocal={installLocal} onUninstall={uninstall} onToggle={(id, enabled) => refresh(() => toggle(id, enabled))} onToggleAll={toggleAll} />
  {:else if snapshot}
    <section class="panel" aria-label="Host 插件"><div class="panel-title"><h2>Host 插件</h2><span>{snapshot.plugins.filter(p => p.state === 'active').length} / {snapshot.plugins.length} 运行中</span></div>
      {#each snapshot.plugins as plugin (plugin.id)}
        <div class="plugin"><div><b>{plugin.id}</b><p>{description(plugin)}</p></div>
          <span class="status" data-active={plugin.state === 'active' && !plugin.clientError}>{stateLabel(plugin)}</span>
          <WorkbenchSwitch
            label={'启用 ' + plugin.id}
            checked={plugin.enabled}
            disabled={busy}
            onCheckedChange={(enabled) => void refresh(() => toggle(plugin.id, enabled))}
          />
        </div>
      {/each}
    </section>
    {#each $panels as [id, Panel] (id)}<Panel {snapshot} />{/each}
  {:else if busy}<p role="status">正在连接 Host…</p>{/if}
  {/if}
</main>
</div>
{#if bars.size}
  <footer class="plugin-bars">
    {#each windows as plugin (plugin.id)}
      {@const bar = bars.get(plugin.id)}
      {#if bar}<PluginBottomBar label={plugin.label} {bar} />{/if}
    {/each}
  </footer>
{/if}
