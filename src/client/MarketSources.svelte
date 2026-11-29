<script lang="ts">
  import { untrack } from 'svelte';
  import { resolveMarketAddress, type MarketClient } from './market';

  let { market, open, onchange }: {
    market: MarketClient;
    open: boolean;
    onchange?: (sources: string[]) => void;
  } = $props();

  let sources = $state.raw<string[]>();
  let address = $state('');
  let pending = $state<'load' | 'add' | 'remove'>();
  let error = $state('');

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function publish(next: string[]) {
    sources = next;
    onchange?.(next);
  }

  async function load() {
    if (pending) return;
    pending = 'load';
    error = '';
    try {
      publish((await market.sources()).sources);
    } catch (cause) {
      error = message(cause);
    } finally {
      pending = undefined;
    }
  }

  async function update(action: 'add' | 'remove', input: string) {
    if (pending || !input) return;
    pending = action;
    error = '';
    try {
      publish((await market[action](action === 'add' ? resolveMarketAddress(input) : input)).sources);
      if (action === 'add') address = '';
    } catch (cause) {
      error = message(cause);
    } finally {
      pending = undefined;
    }
  }

  $effect(() => {
    if (open) untrack(() => void load());
  });
</script>

{#if sources?.length}
  <ul class="sources">
    {#each sources as source (source)}
      <li>
        <span class="address">{source}</span>
        <button class="btn-xs preset-tonal-surface" type="button" aria-label={`移除 ${source}`} disabled={!!pending}
          onclick={() => void update('remove', source)}>移除</button>
      </li>
    {/each}
  </ul>
{:else if sources}
  <p class="muted" role="status">暂无索引源。</p>
{/if}
<form onsubmit={event => { event.preventDefault(); void update('add', address.trim()); }}>
  <label for="plugin-market-source">GitHub 仓库或 HTTPS 索引地址</label>
  <div class="row">
    <input id="plugin-market-source" class="input" type="text" placeholder="owner/kem-plugins" autocapitalize="none"
      spellcheck="false" bind:value={address} disabled={!!pending} required />
    <button class="btn preset-tonal-surface" disabled={!!pending || !address.trim()}>添加</button>
  </div>
</form>
{#if pending}<p class="muted" role="status">{pending === 'load' ? '正在读取索引源…' : '正在更新索引源…'}</p>{/if}
{#if error}<p role="alert">{error}</p>{/if}

<style>
  .sources { display: grid; gap: .5rem; margin-bottom: .85rem; }
  .sources li { display: flex; align-items: center; justify-content: space-between; gap: .6rem; }
  .address { min-width: 0; font: .82rem/1.45 monospace; overflow-wrap: anywhere; }
  form { display: grid; gap: .45rem; }
  .row { display: flex; align-items: center; gap: .5rem; }
  .row .input { flex: 1 1 10rem; width: auto; min-width: 0; }
  label, .muted { color: var(--muted); font-size: .85rem; }
</style>
