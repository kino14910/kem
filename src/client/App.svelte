<script lang="ts">
  import { onMount } from 'svelte';
  import { get, type Readable } from 'svelte/store';
  import TitleBar from './TitleBar.svelte';
  import NavRail from './NavRail.svelte';
  import type { NavRailService } from './nav-rail';
  import type { SurfaceService } from './surfaces';
  import PluginManager from './PluginManager.svelte';
  import { stateLabel, description } from './plugin-display';
  import WorkbenchSwitch from './WorkbenchSwitch.svelte';
  import type { createSlots } from './slots';
  import type { MarketClient, MarketInstall } from './market';
  import { MAX_LOCAL_ARCHIVE_BYTES } from '../shared/protocol';
  import type { RuntimeSnapshot } from '../shared/protocol';

  interface Props {
    rail: NavRailService;
    surfaces: SurfaceService;
    panels: ReturnType<typeof createSlots>['entries'];
    market: MarketClient;
    live: Readable<RuntimeSnapshot | null>;
    load: () => Promise<RuntimeSnapshot>;
    toggle: (id: string, enabled: boolean) => Promise<RuntimeSnapshot>;
  }
  let { rail, surfaces, panels, market, live, load, toggle }: Props = $props();

  let pluginsPage = $derived($rail.active?.id === 'plugins');
  let panelId = $derived($rail.active?.panelId);
  let Page = $derived($rail.active?.view);
  let SelectedPanel = $derived(panelId ? $panels.get(panelId) : undefined);
  let footer = $derived($surfaces.footer);

  let snapshot = $state.raw<RuntimeSnapshot | null>(null);
  let busy = $state(false);
  let reloading = $state(false);
  function applySnapshot(next: RuntimeSnapshot | null) {
    snapshot = next;
    const selected = get(rail).active?.id;
    if (selected && next?.plugins.some((plugin) => plugin.id === selected))
      rail.select(selected);
  }
  let liveSnapshot: RuntimeSnapshot | null = null;
  $effect(() => live.subscribe((next) => {
    if (!next || next === liveSnapshot) return;
    liveSnapshot = next;
    snapshot = next;
  }));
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
  async function reloadHost() {
    if (reloading || busy) return;
    if (!window.confirm('重载 Host 会重启全部插件并清空内存状态，确定继续？'))
      return;
    reloading = true;
    error = '';
    try {
      await window.kemDesktop.reloadHost();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      reloading = false;
    }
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
<div class="workspace in-data-[compact=true]:[--rail-width:3rem]">
<NavRail {rail} />
<main>
  {#if Page}<Page {snapshot} />{:else}
  {#if !pluginsPage}
  <div class="heading"><div><p class="eyebrow">CORDIS / HOST</p><h1>{panelId ? $rail.active?.label : '插件运行时'}</h1></div>
    <div class="flex items-center gap-2">
      <button class="btn preset-tonal-surface" disabled={busy || reloading} onclick={() => refresh(load)}>刷新</button>
      <button class="btn preset-tonal-surface" disabled={busy || reloading} onclick={reloadHost}>{reloading ? '重载中…' : '重载 Host'}</button>
    </div></div>
  {/if}
  {#if error}<p role="alert">操作失败 · {error}</p>{/if}
  {#if snapshot && panelId}
    {#if SelectedPanel}<SelectedPanel {snapshot} />{/if}
  {:else if snapshot && pluginsPage}
    <PluginManager plugins={snapshot.plugins} {busy} {market} onInstall={installPlugin} onInstallLocal={installLocal} onUninstall={uninstall} onToggle={(id, enabled) => refresh(() => toggle(id, enabled))} onToggleAll={toggleAll} />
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
{#if footer.length}
  <footer class="plugin-surfaces" aria-label="插件底栏">
    {#each footer as surface (surface.id)}
      {@const Contribution = surface.component}
      <Contribution {snapshot} />
    {/each}
  </footer>
{/if}
</div>

<style>
  main {
    width: 100%;
    margin: 0;
    padding: 1rem 1.25rem;
  }
  .workspace {
    display: grid;
    grid-template-columns: var(--rail-width, 5.2rem) minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) auto;
  }
  .workspace main {
    overflow: auto;
  }
  .plugin-surfaces {
    grid-column: 1 / -1;
    min-height: 0;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.75rem;
    padding: 0.5rem 1rem;
    border-top: 1px solid var(--line);
    background: var(--panel-bg);
  }
  .eyebrow {
    font: 600 0.72rem/2 monospace;
    letter-spacing: 0.13em;
    color: var(--accent);
  }
  .panel-title,
  .plugin {
    display: flex;
    align-items: center;
    gap: 1rem;
  }
  .panel-title {
    justify-content: space-between;
  }
  .panel-title span,
  .plugin p {
    color: var(--muted);
    font-size: 0.85rem;
  }
  .plugin {
    padding-top: 1rem;
    margin-top: 1rem;
    border-top: 1px solid var(--line);
  }
  .plugin > div {
    flex: 1;
  }
  .plugin b {
    font-family: 'IBM Plex Mono', monospace;
  }
  .status {
    color: var(--muted);
    font-size: 0.8rem;
  }
  .status[data-active='true'] {
    color: var(--accent);
  }
</style>
