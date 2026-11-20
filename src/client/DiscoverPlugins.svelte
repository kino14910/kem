<script lang="ts">
  import { onMount } from 'svelte';
  import Puzzle from '@lucide/svelte/icons/puzzle';
  import type { MarketItem } from '../shared/market-index.ts';
  import { resolveMarketAddress, type MarketClient, type MarketResults } from './market';
  import MarketInstallDialog from './MarketInstallDialog.svelte';

  let { market, busy, onInstall }: {
    market: MarketClient;
    busy: boolean;
    onInstall: MarketClient['install'];
  } = $props();

  const pageSize = 20;
  let sources = $state.raw<string[]>();
  let managingSources = $state(false);
  let source = $state('');
  let draftSource = $state('');
  let draftQuery = $state('');
  let query = $state('');
  let page = $state(1);
  let results = $state.raw<MarketResults>();
  let pageCount = $derived(Math.max(1, Math.ceil((results?.total ?? 0) / pageSize)));
  let pending = $state<'sources' | 'search' | 'add' | 'remove'>();
  let sourceError = $state('');
  let searchError = $state('');
  let notice = $state('');
  let confirmation = $state.raw<MarketItem>();

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : String(cause);
  }

  async function loadSources() {
    if (pending) return;
    pending = 'sources';
    sourceError = '';
    try {
      ({ sources } = await market.sources());
      managingSources = sources.length === 0;
    } catch (cause) {
      sourceError = message(cause);
    } finally {
      pending = undefined;
    }
    if (sources?.length) await selectSource(sources[0]);
  }

  async function updateSources(action: 'add' | 'remove', address: string) {
    if (pending || !address) return;
    pending = action;
    sourceError = '';
    let nextSource = source;
    try {
      const canonical = action === 'add' ? resolveMarketAddress(address) : address;
      ({ sources } = await market[action](canonical));
      if (!sources.length) managingSources = true;
      if (action === 'add') {
        draftSource = '';
        nextSource = canonical;
      }
      if (!sources.includes(nextSource)) nextSource = sources[0] ?? '';
    } catch (cause) {
      sourceError = message(cause);
    } finally {
      pending = undefined;
    }
    if (source !== nextSource) await selectSource(nextSource);
  }

  async function selectSource(address: string) {
    if (pending) return;
    source = address;
    page = 1;
    query = draftQuery.trim();
    results = undefined;
    searchError = '';
    notice = '';
    if (source) await search(query, 1);
  }

  async function search(nextQuery: string, nextPage: number, refresh = false) {
    if (pending || !source) return;
    pending = 'search';
    searchError = '';
    try {
      let data = await market.search(source, nextQuery, nextPage, refresh);
      const lastPage = Math.max(1, Math.ceil(data.total / pageSize));
      if (nextPage > lastPage) {
        nextPage = lastPage;
        if (data.total) data = await market.search(source, nextQuery, nextPage, false);
      }
      results = data;
      page = nextPage;
      query = nextQuery;
    } catch (cause) {
      searchError = message(cause);
    } finally {
      pending = undefined;
    }
  }

  function installedVersion(id: string) {
    return results && Object.hasOwn(results.installed, id) ? results.installed[id] : undefined;
  }

  const install: MarketClient['install'] = async (target) => {
    const response = await onInstall(target);
    if (results) results = { ...results, installed: response.installed };
    notice = `已安装 ${target.name}@${target.version}`;
    return response;
  };

  onMount(() => { void loadSources(); });
</script>

<section class="panel market-controls" aria-labelledby="market-title">
  <h2 id="market-title">插件市场</h2>
  {#if sources}
    {#if sources.length}
      <label for="market-source">索引源</label>
      <select id="market-source" class="select" disabled={!!pending} value={source}
        onchange={event => selectSource(event.currentTarget.value)}>
        {#each sources as address (address)}<option value={address}>{address}</option>{/each}
      </select>
      <form class="market-search" onsubmit={event => { event.preventDefault(); void search(draftQuery.trim(), 1); }}>
        <input class="input" type="search" aria-label="搜索市场插件" placeholder="搜索插件名称、描述或 npm 包名" bind:value={draftQuery} disabled={!!pending} />
        <div class="actions">
          <button class="btn preset-filled-primary" disabled={!!pending}>搜索</button>
          <button class="btn preset-tonal-surface" type="button" disabled={!!pending} onclick={() => search(query, page, true)}>刷新索引</button>
        </div>
      </form>
    {:else}
      <p class="muted" role="status">暂无索引源。添加索引源后即可发现插件。</p>
    {/if}
    <details bind:open={managingSources}>
      <summary>管理索引源</summary>
      {#if sources.length}
        <ul class="source-list">
          {#each sources as address (address)}
            <li>
              <span>{address}</span>
              <button class="btn preset-tonal-surface" aria-label={`移除 ${address}`} disabled={!!pending} onclick={() => updateSources('remove', address)}>移除</button>
            </li>
          {/each}
        </ul>
      {/if}
      <form class="source-form" onsubmit={event => { event.preventDefault(); void updateSources('add', draftSource.trim()); }}>
        <label for="market-new-source">GitHub 仓库或 HTTPS 索引地址</label>
        <div class="source-input">
          <input id="market-new-source" class="input" type="text" placeholder="owner/kem-plugins" autocapitalize="none" spellcheck="false" bind:value={draftSource} disabled={!!pending} required />
          <button class="btn preset-tonal-surface" disabled={!!pending || !draftSource.trim()}>添加</button>
        </div>
      </form>
    </details>
  {/if}
  {#if pending === 'sources'}<p role="status">正在读取索引源…</p>{/if}
  {#if pending === 'add' || pending === 'remove'}<p role="status">正在更新索引源…</p>{/if}
  {#if sourceError}
    <p role="alert">{sourceError}</p>
    {#if !sources}<button class="btn preset-tonal-surface" onclick={loadSources}>重新读取</button>{/if}
  {/if}
</section>

{#if source}
  <section class="panel market-results" aria-labelledby="market-results">
    <div class="panel-title">
      <h2 id="market-results">搜索结果</h2>
      {#if results}<span>{results.total} 个插件</span>{/if}
    </div>
    {#if pending === 'search'}<p role="status">正在读取插件…</p>{/if}
    {#if searchError}<p role="alert">{searchError}</p>{/if}
    {#if notice}<p class="success" role="status">{notice}</p>{/if}
    {#if results}
      {#if results.items.length}
        <ul class="results-list">
          {#each results.items as item (item.id)}
            {@const installed = installedVersion(item.id)}
            {@const compatible = item.versions.some(target => target.apiVersion === 1)}
            {@const iconUrl = item.icon === `icons/${item.id}.png` ? URL.parse(item.icon, source)?.href : undefined}
            <li class="result">
              <span class="result-icon" aria-hidden="true">
                <Puzzle size={19} />
                {#key iconUrl}
                  {#if iconUrl}
                    <img src={iconUrl} alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer"
                      onerror={event => event.currentTarget.setAttribute('hidden', '')} />
                  {/if}
                {/key}
              </span>
              <div>
                <h3>{item.title}</h3>
                <p class="package">{item.name}</p>
                {#if item.description}<p class="muted">{item.description}</p>{/if}
                {#if installed}<p class="success">已安装 {installed}</p>{/if}
                {#if !compatible}<p class="muted">没有兼容 API 1 的版本</p>{/if}
              </div>
              <button class="btn preset-tonal-surface" aria-label={`选择版本 · ${item.title}`} disabled={!!pending || busy || !compatible} onclick={() => { notice = ''; confirmation = item; }}>选择版本</button>
            </li>
          {/each}
        </ul>
      {:else if !pending && !searchError}
        <p class="muted" role="status">{query ? '没有匹配的插件' : '此索引源暂无插件'}</p>
      {/if}
      {#if pageCount > 1}
        <nav class="pagination" aria-label="搜索结果分页">
          <button class="btn preset-tonal-surface" disabled={!!pending || page <= 1} onclick={() => search(query, page - 1)}>上一页</button>
          <span role="status">第 {page} / {pageCount} 页</span>
          <button class="btn preset-tonal-surface" disabled={!!pending || page >= pageCount} onclick={() => search(query, page + 1)}>下一页</button>
        </nav>
      {/if}
    {/if}
  </section>
{/if}

{#if confirmation}
  <MarketInstallDialog item={confirmation} {source} {busy} installed={installedVersion(confirmation.id)} onInstall={install} onDismiss={() => confirmation = undefined} />
{/if}

<style>
  .market-controls, .market-results { display: grid; gap: .85rem; margin-top: 0; }
  .market-search, .source-input, .actions, .pagination { display: flex; align-items: center; flex-wrap: wrap; gap: .55rem; }
  .market-search .input, .source-input .input { flex: 1 1 13rem; width: auto; min-width: 0; }
  .market-controls :is(label, summary), .pagination { color: var(--muted); font-size: .9rem; }
  details { border-top: 1px solid var(--line); padding-top: .75rem; }
  summary { cursor: pointer; width: fit-content; }
  .source-form { display: grid; gap: .4rem; margin-top: .75rem; }
  .source-list li, .result { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: .8rem; }
  .source-list li { padding-top: .55rem; }
  .source-list span, .result > div { min-width: 0; overflow-wrap: anywhere; }
  .source-list span, .package { font: .85rem/1.45 monospace; }
  .result { padding: .9rem 0; border-top: 1px solid var(--line); }
  .result > div { flex: 1 1 10rem; display: grid; gap: .2rem; }
  .result-icon { position: relative; display: grid; place-items: center; flex: none; width: 2.6rem; height: 2.6rem; border-radius: .55rem; overflow: hidden; color: var(--accent); background: light-dark(var(--color-primary-100), var(--color-primary-900)); }
  .result-icon img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: inherit; }
  .result h3 { font-weight: 650; }
  .pagination { justify-content: center; padding-top: .65rem; border-top: 1px solid var(--line); }
  .muted, .package { color: var(--muted); }
  .success { color: var(--accent); font-size: .9rem; }
  [role='alert'] { overflow-wrap: anywhere; }
</style>
