<script lang="ts">
  import X from '@lucide/svelte/icons/x';
  import type { MarketItem, MarketTarget } from '../../../shared/market-index.ts';
  import type { MarketClient } from './market';
  import { metadataRows } from '../../utils/format';

  let { item, source, installed, busy, onInstall, onDismiss }: {
    item: MarketItem;
    source: string;
    installed?: string;
    busy: boolean;
    onInstall: MarketClient['install'];
    onDismiss: () => void;
  } = $props();

  let version = $state('');
  let target = $derived(item.versions.find(candidate => candidate.version === version)
    ?? item.versions.find(candidate => candidate.apiVersion === 1));
  let trusted = $state(false);
  let installing = $state(false);
  let error = $state('');
  let alreadyInstalled = $derived(!!target && target.version === installed);

  function selectVersion(next: string) {
    version = next;
    trusted = false;
    error = '';
  }

  async function install(exact: MarketTarget | undefined, dialog: HTMLDialogElement | null) {
    if (!exact || exact.apiVersion !== 1 || !trusted || alreadyInstalled || installing || busy) return;
    installing = true;
    error = '';
    try {
      const { id, version, name, registry, apiVersion } = exact;
      await onInstall({ source, id, version, name, registry, apiVersion });
      dialog?.close();
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      installing = false;
    }
  }
</script>

<dialog class="dialog preset-filled-surface-100-900 animate-dialog [--dialog-width:min(31rem,calc(100vw-2rem))] max-h-[calc(100dvh-2rem)] overflow-auto wrap-anywhere" {@attach dialog => { dialog.showModal(); }} aria-labelledby="market-install-title" aria-describedby="market-install-warning" closedby="any"
  onclose={onDismiss} oncancel={event => { if (installing) event.preventDefault(); }}>
  <header class="flex items-center justify-between gap-3">
    <h2 id="market-install-title" class="h3">确认安装 · {item.title}</h2>
    <button class="icon-button" type="button" aria-label="关闭" title="关闭" disabled={installing}
      onclick={event => event.currentTarget.closest('dialog')?.close()}>
      <X class="size-4" aria-hidden="true" />
    </button>
  </header>
  <form onsubmit={event => { event.preventDefault(); void install(target, event.currentTarget.closest('dialog')); }}>
    <label for="market-install-version">安装版本</label>
    <select id="market-install-version" class="select" disabled={installing}
      bind:value={() => target?.version ?? '', selectVersion}>
      {#each item.versions as candidate (candidate.version)}
        <option value={candidate.version} disabled={candidate.apiVersion !== 1}>
          {candidate.version}{candidate.apiVersion !== 1 ? `（API ${candidate.apiVersion} 不兼容）` : ''}
        </option>
      {/each}
    </select>
    {#if target}
      <dl>
        {#each metadataRows(target.version, target.metadata) as row (row.label)}
          <div><dt>{row.label}</dt><dd>{row.value}</dd></div>
        {/each}
        <div><dt>npm 包</dt><dd>{target.name}@{target.version}</dd></div>
        <div><dt>npm 源</dt><dd>{target.registry}</dd></div>
        <div><dt>索引源</dt><dd>{source}</dd></div>
      </dl>
    {/if}
    <p id="market-install-warning" class="warning">插件会以当前用户的权限运行 Node.js 代码，可以访问该用户可访问的文件和系统资源。请仅安装你信任的插件。</p>
    <label class="trust"><input class="checkbox" type="checkbox" bind:checked={trusted} disabled={installing || alreadyInstalled} required />我信任此插件及其来源</label>
    {#if alreadyInstalled}<p role="status">已安装此版本。</p>{/if}
    {#if error}<p role="alert">{error}</p>{/if}
    <div class="actions">
      <button class="btn preset-tonal-surface" type="button" disabled={installing} onclick={event => event.currentTarget.closest('dialog')?.close()}>取消</button>
      <button class="btn preset-filled-primary" disabled={!target || !trusted || alreadyInstalled || installing || busy}>{installing ? '正在安装…' : '确认安装'}</button>
    </div>
  </form>
</dialog>

<style>
  form { display: grid; gap: .65rem; }
  dl { font-size: .9rem; }
  dl > div { padding-top: .45rem; margin-top: .45rem; align-items: baseline; }
  dt { flex: none; }
  dd { min-width: 0; text-align: end; }
  .warning { border-inline-start: .2rem solid var(--accent); padding: .65rem .8rem; margin-top: .3rem; color: var(--muted); background: light-dark(var(--color-surface-100), var(--color-surface-800)); }
  .trust, .actions { display: flex; align-items: center; gap: .55rem; }
  .trust .checkbox { flex: none; }
  .actions { justify-content: flex-end; flex-wrap: wrap; margin-top: .35rem; }
</style>
