<script lang="ts">
  import { untrack } from 'svelte';
  import { Dialog } from 'bits-ui';
  import { Menu, Portal, Tabs } from '@skeletonlabs/skeleton-svelte';
  import Database from '@lucide/svelte/icons/database';
  import Ellipsis from '@lucide/svelte/icons/ellipsis';
  import Power from '@lucide/svelte/icons/power';
  import PowerOff from '@lucide/svelte/icons/power-off';
  import Puzzle from '@lucide/svelte/icons/puzzle';
  import RefreshCw from '@lucide/svelte/icons/refresh-cw';
  import X from '@lucide/svelte/icons/x';
  import MarketInstallDialog from '../marketplace/MarketInstallDialog.svelte';
  import MarketSources from '../marketplace/MarketSources.svelte';
  import PluginSearchInput from './PluginSearchInput.svelte';
  import { MarketBrowser } from '../marketplace/market-browser.svelte';
  import type { MarketClient } from '../marketplace/market';
  import type { MarketItem } from '../../../shared/market-index';
  import type { PluginInfo } from '../../../shared/protocol';
  import {
    createPluginMatcher,
    parsePluginQuery,
    pluginSearchDocument,
  } from '../../../shared/plugin-search';
  import {
    categoryLabel,
    description,
    stateLabel,
  } from './plugin-display';
  import { metadataRows } from '../../utils/format';

  let { plugins, busy, market, onRefresh, onInstall, onInstallLocal, onToggle, onToggleAll, onUninstall }: {
    plugins: PluginInfo[];
    busy: boolean;
    onRefresh: () => Promise<void>;
    onUninstall: (id: string) => Promise<void>;
    market: MarketClient;
    onInstall: MarketClient['install'];
    onInstallLocal: (file: File) => Promise<void>;
    onToggle: (id: string, enabled: boolean) => Promise<void>;
    onToggleAll: (enabled: boolean) => Promise<void>;
  } = $props();

  function sourceLabel(plugin: PluginInfo) {
    if (plugin.source === 'dev') return '开发目录';
    if (plugin.source === 'local') return '本地插件包';
    return plugin.managed ? 'Marketplace' : plugin.source === 'builtin' ? 'KEM built-in' : 'composition.json';
  }

  let tab = $state('installed');
  let query = $state('');
  let selectedId = $state<string>();
  let parsedQuery = $derived(parsePluginQuery(query));
  let hasQuery = $derived(query.trim().length > 0);

  const browser = new MarketBrowser(() => market);
  let results = $derived.by(() => {
    const matches = createPluginMatcher(parsedQuery.query);
    return plugins.filter((plugin) =>
      (parsedQuery.query.builtin === true || plugin.source !== 'builtin') &&
      matches(
        pluginSearchDocument(plugin, {
          updates: browser.updateAvailable(plugin.id),
        }),
      ),
    );
  });
  let selected = $derived(results.find(plugin => plugin.id === selectedId) ?? results[0]);
  let enabledCount = $derived(plugins.filter(plugin => plugin.enabled).length);
  let sourcesOpen = $state(false);

  let marketSelectedId = $state<string>();
  let selectedMarket = $derived(browser.results?.items.find(item => item.id === marketSelectedId) ?? browser.results?.items[0]);
  let confirmation = $state.raw<MarketItem>();

  let installedStamp = $derived(
    plugins
      .filter((plugin) => plugin.managed && plugin.metadata)
      .map((plugin) => `${plugin.id}@${plugin.metadata?.version ?? ''}`)
      .sort()
      .join('|'),
  );

  $effect(() => {
    if (!installedStamp) return;
    untrack(() => void browser.loadUpdates());
  });

  $effect(() => {
    if (tab === 'discover' && !browser.sources && !browser.pending && !browser.sourceError) {
      untrack(() => void browser.load());
    }
  });

  $effect(() => {
    if (tab !== 'discover') return;
    const value = query.trim();
    if (!browser.results || browser.pending || value === browser.query) return;
    const timer = setTimeout(() => untrack(() => void browser.search(value, 1)), 300);
    return () => clearTimeout(timer);
  });

  async function refreshAll() {
    await Promise.allSettled([
      onRefresh(),
      browser.loadUpdates(),
      (async () => {
        if (!browser.sources || browser.sourceError || !browser.source)
          await browser.load();
        else
          await browser.search(browser.query, browser.page, true);
      })(),
    ]);
  }

  const installFromMarket: MarketClient['install'] = async (target) => {
    const response = await onInstall(target);
    browser.applyInstalled(response.installed);
    browser.notice = `已安装 ${target.name}@${target.version}`;
    return response;
  };

  let localFile = $state<File>();
  function chooseFile(input: HTMLInputElement) {
    localFile = input.files?.[0];
    input.value = '';
  }
  async function importFile() {
    if (!localFile || busy) return;
    const file = localFile;
    localFile = undefined;
    tab = 'installed';
    query = '';
    await onInstallLocal(file);
  }

  function selectMenuItem(value: string) {
    if (value === 'sources') sourcesOpen = true;
    else void onToggleAll(value === 'enable');
  }
</script>

<Tabs value={tab} onValueChange={({ value }) => tab = value}>
  <div class="shell">
    <aside class="catalog" aria-label="插件列表">
      <header class="catalog-header">
        <h2>Plugins</h2>
        <div class="header-actions">
          <label class="link import-link">
            导入本地插件
            <input class="sr-only" type="file" accept=".tgz" disabled={busy} onchange={(event) => chooseFile(event.currentTarget)} />
          </label>
          <button class="icon-button" type="button" aria-label="刷新" title="刷新" onclick={() => void refreshAll()}>
            <RefreshCw size={16} strokeWidth={1.5} aria-hidden="true" />
          </button>
          <Menu positioning={{ placement: 'bottom-end' }} onSelect={({ value }) => selectMenuItem(value)}>
            <Menu.Trigger>
              {#snippet element(attributes)}
                <button {...attributes} class="icon-button" type="button" aria-label="更多" title="更多">
                  <Ellipsis size={16} strokeWidth={1.5} aria-hidden="true" />
                </button>
              {/snippet}
            </Menu.Trigger>
            <Portal>
              <Menu.Positioner>
                <Menu.Content class="plugin-menu">
                  <Menu.Item value="enable" disabled={busy || !plugins.length || enabledCount === plugins.length}>
                    <Power size={14} strokeWidth={1.6} aria-hidden="true" />
                    <Menu.ItemText>启用所有扩展</Menu.ItemText>
                  </Menu.Item>
                  <Menu.Item value="disable" disabled={busy || !enabledCount}>
                    <PowerOff size={14} strokeWidth={1.6} aria-hidden="true" />
                    <Menu.ItemText>禁用所有已安装的扩展</Menu.ItemText>
                  </Menu.Item>
                  <Menu.Separator />
                  <Menu.Item value="sources">
                    <Database size={14} strokeWidth={1.6} aria-hidden="true" />
                    <Menu.ItemText>管理索引源</Menu.ItemText>
                  </Menu.Item>
                </Menu.Content>
              </Menu.Positioner>
            </Portal>
          </Menu>
        </div>
      </header>
      <Dialog.Root open={!!localFile} onOpenChange={(open) => { if (!open) localFile = undefined; }}>
        <Dialog.Portal>
          <Dialog.Overlay class="fixed inset-0 z-50 bg-black/50 transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
          <Dialog.Content class="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(28rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-auto rounded-xl border border-[var(--line)] bg-[var(--panel-bg)] p-5 shadow-2xl transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
            <div class="flex items-center justify-between gap-3">
              <Dialog.Title class="text-base font-semibold">安装本地插件</Dialog.Title>
              <Dialog.Close class="grid size-7 place-items-center rounded-lg text-[var(--muted)] hover:bg-[light-dark(var(--color-surface-200),var(--color-surface-800))] hover:text-[var(--accent)]" aria-label="关闭" title="关闭">
                <X size={16} strokeWidth={1.5} aria-hidden="true" />
              </Dialog.Close>
            </div>
            <Dialog.Description class="flex flex-col gap-2 text-sm">
              <p>安装 <strong>{localFile?.name}</strong>？插件将在本机运行代码，请确认你信任其来源。</p>
              <p class="text-[var(--muted)]">插件会以当前用户的权限运行 Node.js 代码，可以访问该用户可访问的文件和系统资源。</p>
            </Dialog.Description>
            <div class="flex flex-wrap justify-end gap-2">
              <Dialog.Close class="inline-flex items-center justify-center rounded-lg border border-[var(--line)] px-3 py-1.5 text-sm hover:bg-[light-dark(var(--color-surface-200),var(--color-surface-800))]">取消</Dialog.Close>
              <button class="inline-flex items-center justify-center rounded-lg bg-[var(--accent)] px-3 py-1.5 text-sm font-medium text-[light-dark(var(--color-surface-50),var(--color-surface-950))] hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45" type="button" disabled={busy} onclick={importFile}>确认安装</button>
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <PluginSearchInput
        bind:value={query}
        activeFilters={parsedQuery.filters}
        issues={parsedQuery.issues}
        updatesError={browser.updatesError}
        onRefresh={() => void browser.loadUpdates()}
      />
      <Tabs.List class="grid grid-cols-2" aria-label="插件管理">
        <Tabs.Trigger class="btn-xs gap-1 px-1.5 data-selected:preset-tonal-brand" value="installed">
          INSTALLED <span>{results.length}</span>
        </Tabs.Trigger>
        <Tabs.Trigger class="btn-xs gap-1 px-1.5 data-selected:preset-tonal-brand" value="discover">
          MARKETPLACE
          {#if browser.results}<span>{browser.results.total}</span>{:else}<RefreshCw size={12} aria-hidden="true" />{/if}
        </Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="installed">
        <div class="flex min-w-0 flex-col gap-2.5">
          <div class="cards">
            {#each results as plugin (plugin.id)}
              <button class="plugin-card" aria-current={selected?.id === plugin.id ? 'true' : undefined} onclick={() => selectedId = plugin.id}>
                <span class="card-title">
                  <strong>{plugin.id}</strong>
                  <span class="badge" data-active={plugin.state === 'active' && !plugin.clientError && !plugin.clientPending}>{stateLabel(plugin)}</span>
                </span>
                <span class="card-source">{sourceLabel(plugin)} · {categoryLabel(plugin.metadata?.category ?? 'other')}</span>
                <span class="card-desc">{description(plugin)}</span>
              </button>
            {/each}
          </div>
          {#if !results.length}
            <p class="empty" role="status">{plugins.length ? '没有匹配的插件。' : '没有已安装的插件。'}</p>
            <button class="link" type="button" onclick={() => tab = 'discover'}>从插件市场安装…</button>
            {#if hasQuery}<button class="link" type="button" onclick={() => query = ''}>清除搜索</button>{/if}
          {/if}
        </div>
      </Tabs.Content>
      <Tabs.Content value="discover">
        {#if tab === 'discover'}
          <div class="flex min-w-0 flex-col gap-2.5">
            {#if browser.sources?.length}
              <div class="market-toolbar">
                <select class="select market-source" aria-label="索引源" disabled={!!browser.pending} value={browser.source}
                  onchange={event => void browser.selectSource(event.currentTarget.value)}>
                  {#each browser.sources as address (address)}<option value={address}>{address}</option>{/each}
                </select>
                <button class="icon-button" type="button" aria-label="刷新索引" title="刷新索引" disabled={!!browser.pending}
                  onclick={() => void browser.search(browser.query, browser.page, true)}>
                  <RefreshCw size={14} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </div>
            {/if}
            {#if browser.pending === 'sources'}<p class="empty" role="status">正在读取索引源…</p>{/if}
            {#if browser.sourceError}
              <p class="alert" role="alert">{browser.sourceError}</p>
              <button class="link" type="button" onclick={() => void browser.load()}>重新读取</button>
            {/if}
            {#if browser.sources && !browser.sources.length}
              <p class="empty" role="status">暂无索引源。添加索引源后即可发现插件。</p>
              <button class="link" type="button" onclick={() => sourcesOpen = true}>添加索引源</button>
            {/if}
            {#if browser.pending === 'search'}<p class="empty" role="status">正在读取插件…</p>{/if}
            {#if browser.searchError}<p class="alert" role="alert">{browser.searchError}</p>{/if}
            <div class="cards">
              {#each browser.results?.items ?? [] as item (item.id)}
                {@const installed = browser.installedVersion(item.id)}
                {@const compatible = item.versions.some(target => target.apiVersion === 1)}
                <button class="plugin-card" type="button" aria-current={selectedMarket?.id === item.id ? 'true' : undefined} onclick={() => marketSelectedId = item.id}>
                  <span class="card-title">
                    <strong>{item.title}</strong>
                    <span class="badge" data-active={!!installed}>{installed ? `已安装 ${installed}` : compatible ? '未安装' : '不兼容'}</span>
                  </span>
                  <span class="card-source">{categoryLabel(item.category)} · {item.name}</span>
                  <span class="card-desc">{item.description || '暂无描述'}</span>
                </button>
              {/each}
            </div>
            {#if browser.results && !browser.results.items.length && !browser.pending && !browser.searchError}
              <p class="empty" role="status">{browser.query ? '没有匹配的插件' : '此索引源暂无插件'}</p>
            {/if}
            {#if browser.pageCount > 1}
              <nav class="pagination" aria-label="搜索结果分页">
                <button class="link" type="button" disabled={!!browser.pending || browser.page <= 1} onclick={() => void browser.search(browser.query, browser.page - 1)}>上一页</button>
                <span role="status">{browser.page} / {browser.pageCount}</span>
                <button class="link" type="button" disabled={!!browser.pending || browser.page >= browser.pageCount} onclick={() => void browser.search(browser.query, browser.page + 1)}>下一页</button>
              </nav>
            {/if}
          </div>
        {/if}
      </Tabs.Content>
    </aside>

    <section class="detail-pane" aria-label="插件详情">
      {#if tab === 'installed'}
        {#if selected}
          {@const plugin = selected}
          <article class="detail-card">
            <header class="detail-header">
              <div class="detail-title">
                <h3>{plugin.id}</h3>
                <span class="badge" data-active={plugin.state === 'active' && !plugin.clientError && !plugin.clientPending}>{stateLabel(plugin)}</span>
              </div>
              <code class="id-chip">{plugin.id}</code>
            </header>
            <p class="detail-desc">{description(plugin)}</p>
            <dl class="detail-meta">
              {#each metadataRows(plugin.metadata?.version, plugin.metadata) as row (row.label)}
                <dt>{row.label}</dt><dd>{row.value}</dd>
              {/each}
              {#if plugin.client?.requires?.length}
                <dt>依赖</dt><dd>{plugin.client.requires.join('、')}</dd>
              {/if}
            </dl>
            <section class="detail-section">
              <h4>分类</h4>
              <ul class="chips"><li class="chip">{categoryLabel(plugin.metadata?.category ?? 'other')}</li></ul>
              {#if plugin.metadata?.tags?.length}
                <h4 class="detail-subtitle">标签</h4>
                <ul class="chips">
                  {#each plugin.metadata.tags as tag (tag)}<li class="chip">{tag}</li>{/each}
                </ul>
              {/if}
            </section>
            <footer class="detail-actions">
              <button
                type="button"
                class="btn preset-tonal-surface"
                disabled={busy}
                onclick={() => void onToggle(plugin.id, !plugin.enabled)}
              >{plugin.enabled ? 'Disable plugin' : 'Enable plugin'}</button>
              {#if plugin.managed && plugin.metadata}
                <button type="button" class="link" disabled={busy} onclick={() => void onUninstall(plugin.id)}>卸载</button>
              {/if}
            </footer>
          </article>
        {:else}
          <article class="detail-card empty-detail">Select a plugin to view details.</article>
        {/if}
      {:else if selectedMarket}
        {@const item = selectedMarket}
        {@const installed = browser.installedVersion(item.id)}
        {@const compatible = item.versions.some(target => target.apiVersion === 1)}
        {@const release = item.versions.find(target => target.apiVersion === 1) ?? item.versions[0]}
        {@const iconUrl = item.icon === `icons/${item.id}.png` ? URL.parse(item.icon, browser.source)?.href : undefined}
        <article class="detail-card">
          <header class="detail-header">
            <div class="detail-title">
              <span class="detail-icon" aria-hidden="true">
                <Puzzle size={18} />
                {#key iconUrl}
                  {#if iconUrl}
                    <img src={iconUrl} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"
                      onerror={event => event.currentTarget.setAttribute('hidden', '')} />
                  {/if}
                {/key}
              </span>
              <h3>{item.title}</h3>
              <span class="badge" data-active={!!installed}>{installed ? `已安装 ${installed}` : '未安装'}</span>
            </div>
            <code class="id-chip">{item.name}</code>
          </header>
          <p class="detail-desc">{item.description || '暂无描述'}</p>
          <dl class="detail-meta">
            {#each metadataRows(release.version, release.metadata) as row (row.label)}
              <dt>{row.label}</dt><dd>{row.value}</dd>
            {/each}
            <dt>npm 包</dt><dd>{release.name}@{release.version}</dd>
            <dt>API 版本</dt><dd>{release.apiVersion}</dd>
            <dt>索引源</dt><dd>{browser.source}</dd>
          </dl>
          <section class="detail-section">
            <h4>分类</h4>
            <ul class="chips"><li class="chip">{categoryLabel(item.category)}</li></ul>
            {#if item.tags?.length}
              <h4 class="detail-subtitle">标签</h4>
              <ul class="chips">
                {#each item.tags as tag (tag)}<li class="chip">{tag}</li>{/each}
              </ul>
            {/if}
          </section>
          {#if !compatible}<p class="empty">没有兼容 API 1 的版本</p>{/if}
          {#if browser.notice}<p class="success" role="status">{browser.notice}</p>{/if}
          <footer class="detail-actions">
            <button type="button" class="btn preset-tonal-surface" disabled={busy || !!browser.pending || !compatible}
              onclick={() => { browser.notice = ''; confirmation = item; }}>选择版本安装</button>
          </footer>
        </article>
      {:else}
        <article class="detail-card empty-detail">
          {#if browser.pending === 'sources'}正在读取索引源…
          {:else if browser.sourceError}索引源读取失败。
          {:else if browser.sources && !browser.sources.length}添加索引源后即可发现插件。
          {:else if browser.pending === 'search'}正在读取插件…
          {:else if browser.searchError}插件读取失败。
          {:else}Select a plugin to view details.{/if}
        </article>
      {/if}
    </section>
  </div>
</Tabs>

{#if confirmation}
  <MarketInstallDialog item={confirmation} source={browser.source} {busy} installed={browser.installedVersion(confirmation.id)} onInstall={installFromMarket} onDismiss={() => confirmation = undefined} />
{/if}

<Dialog.Root bind:open={sourcesOpen}>
  <Dialog.Portal>
    <Dialog.Overlay class="fixed inset-0 z-50 bg-black/50 transition-opacity duration-150 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
    <Dialog.Content class="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(32rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-auto rounded-xl border border-[var(--line)] bg-[var(--panel-bg)] p-5 shadow-2xl transition-[opacity,transform] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
      <div class="flex items-center justify-between gap-3">
        <Dialog.Title class="text-base font-semibold">管理索引源</Dialog.Title>
        <Dialog.Close class="grid size-7 place-items-center rounded-lg text-[var(--muted)] hover:bg-[light-dark(var(--color-surface-200),var(--color-surface-800))] hover:text-[var(--accent)]" aria-label="关闭" title="关闭">
          <X size={16} strokeWidth={1.5} aria-hidden="true" />
        </Dialog.Close>
      </div>
      <Dialog.Description class="sr-only">管理插件市场索引源</Dialog.Description>
      <MarketSources {market} open={sourcesOpen} onchange={sources => browser.adoptSources(sources)} />
      <div class="flex justify-end">
        <Dialog.Close class="inline-flex items-center justify-center rounded-lg border border-[var(--line)] px-3 py-1.5 text-sm hover:bg-[light-dark(var(--color-surface-200),var(--color-surface-800))]">关闭</Dialog.Close>
      </div>
    </Dialog.Content>
  </Dialog.Portal>
</Dialog.Root>

<style>
  .shell { display: grid; grid-template-columns: minmax(14rem, 18rem) minmax(0, 1fr); gap: 1rem; align-items: start; }
  .catalog { display: flex; flex-direction: column; gap: .75rem; min-width: 0; }
  .catalog-header { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
  .catalog-header h2 { font-size: 1rem; font-weight: 650; }
  .import-link:focus-within { outline: 2px solid currentColor; }
  .import-link { align-self: center; }
  .header-actions { display: flex; gap: .35rem; }
  :global(.plugin-menu) { z-index: 30; min-width: 12.5rem; padding: .3rem; border: 1px solid var(--line); border-radius: .6rem; background: var(--panel-bg); box-shadow: 0 14px 32px rgb(0 0 0 / .22); }
  :global(.plugin-menu [role='menuitem']) { display: flex; align-items: center; gap: .45rem; padding: .45rem .55rem; border-radius: .4rem; font-size: .82rem; cursor: pointer; }
  :global(.plugin-menu [role='menuitem'][data-highlighted]) { color: var(--accent); background: light-dark(var(--color-surface-200), var(--color-surface-800)); }
  :global(.plugin-menu [role='menuitem'][data-disabled]) { opacity: .45; cursor: not-allowed; }
  :global(.plugin-menu [role='separator']) { height: 1px; margin: .3rem 0; border: 0; background: var(--line); }
  .icon-button { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; border-radius: .5rem; color: var(--muted); cursor: pointer; }
  .icon-button:hover { background: light-dark(var(--color-surface-200), var(--color-surface-800)); color: var(--accent); }
  .detail-subtitle { margin-top: .85rem; }
  .market-toolbar { display: flex; align-items: center; gap: .4rem; }
  .market-source { flex: 1; min-width: 0; width: auto; font-size: .78rem; }
  .cards { display: flex; flex-direction: column; gap: .5rem; }
  .plugin-card { display: flex; flex-direction: column; gap: .25rem; width: 100%; padding: .7rem .75rem; border: 1px solid var(--line); border-radius: .55rem; background: light-dark(var(--color-surface-50), var(--color-surface-900)); text-align: start; cursor: pointer; }
  .plugin-card:hover { border-color: var(--accent); }
  .plugin-card[aria-current='true'] { border-color: var(--accent); background: light-dark(var(--color-primary-100), var(--color-primary-950)); }
  .card-title { display: flex; align-items: center; justify-content: space-between; gap: .5rem; }
  .card-title strong { min-width: 0; font-size: .88rem; font-weight: 650; overflow-wrap: anywhere; }
  .card-source { font-size: .7rem; color: var(--muted); overflow-wrap: anywhere; }
  .card-desc { display: -webkit-box; overflow: hidden; font-size: .78rem; line-height: 1.35; color: var(--muted); line-clamp: 2; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .badge { flex-shrink: 0; padding: .15rem .5rem; border-radius: 1rem; background: light-dark(var(--color-surface-200), var(--color-surface-800)); color: var(--muted); font-size: .7rem; white-space: nowrap; }
  .badge[data-active='true'] { color: var(--accent); }
  .empty { font-size: .78rem; color: var(--muted); }
  .alert { font-size: .78rem; overflow-wrap: anywhere; }
  .success { color: var(--accent); font-size: .85rem; }
  .link { color: var(--accent); font-size: .78rem; text-decoration: underline; cursor: pointer; }
  .link:disabled { opacity: .45; cursor: not-allowed; }
  .pagination { display: flex; align-items: center; justify-content: space-between; gap: .5rem; padding-top: .5rem; border-top: 1px solid var(--line); color: var(--muted); font-size: .75rem; }
  .detail-pane { min-width: 0; }
  .detail-card { display: flex; flex-direction: column; gap: .9rem; padding: 1.1rem; border: 1px solid var(--line); border-radius: .85rem; background: var(--panel-bg); }
  .empty-detail { color: var(--muted); font-size: .85rem; }
  .detail-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; }
  .detail-title { display: flex; flex-wrap: wrap; align-items: center; gap: .5rem; min-width: 0; }
  .detail-title h3 { min-width: 0; font-size: 1.05rem; font-weight: 650; overflow-wrap: anywhere; }
  .detail-icon { position: relative; display: grid; place-items: center; flex: none; width: 2.4rem; height: 2.4rem; border-radius: .55rem; overflow: hidden; color: var(--accent); background: light-dark(var(--color-primary-100), var(--color-primary-900)); }
  .detail-icon img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: inherit; }
  .id-chip { align-self: flex-start; padding: .2rem .45rem; border-radius: .35rem; background: light-dark(var(--color-surface-200), var(--color-surface-800)); color: var(--muted); font-size: .72rem; overflow-wrap: anywhere; }
  .detail-desc { font-size: .9rem; line-height: 1.5; }
  .detail-meta { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: .35rem .75rem; font-size: .78rem; }
  .detail-meta dt { color: var(--muted); }
  .detail-meta dd { min-width: 0; overflow-wrap: anywhere; }
  .detail-section h4 { margin-bottom: .5rem; color: var(--muted); font-size: .7rem; font-weight: 650; letter-spacing: .09em; }
  .chips { display: flex; flex-wrap: wrap; gap: .35rem; }
  .chip { padding: .2rem .55rem; border-radius: .4rem; background: light-dark(var(--color-surface-200), var(--color-surface-800)); color: var(--muted); font-size: .72rem; }
  .detail-actions { display: flex; align-items: center; gap: .65rem; padding-top: .9rem; border-top: 1px solid var(--line); font-size: .8rem; }
  @media (max-width: 760px) { .shell { grid-template-columns: 1fr; } }
</style>