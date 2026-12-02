<script lang="ts">
  import { DropdownMenu } from 'bits-ui';
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import ListFilter from '@lucide/svelte/icons/list-filter';
  import Search from '@lucide/svelte/icons/search';
  import X from '@lucide/svelte/icons/x';
  import {
    PLUGIN_CATEGORIES,
    type PluginCategory,
  } from '../../../shared/plugin-metadata';
  import {
    applyPluginSearchFilter,
    pluginCategoryFilter,
    PLUGIN_STATUS_FILTERS,
    removePluginSearchFilter,
    togglePluginSearchFilter,
    type PluginSearchFilter,
    type PluginSearchIssue,
  } from '../../../shared/plugin-search';
  import {
    categoryLabel,
    pluginFilterKey,
    pluginFilterLabel,
    statusFilterLabels,
  } from './plugin-display';

  interface Props {
    value?: string;
    activeFilters: PluginSearchFilter[];
    issues: PluginSearchIssue[];
    placeholder?: string;
    disabled?: boolean;
    /** Called when the menu opens, so real update state can be refreshed. */
    onRefresh?: () => void;
    /** Shown inside the menu instead of silently hiding update state. */
    updatesError?: string;
  }

  let {
    value = $bindable(''),
    activeFilters,
    issues,
    placeholder = '搜索插件',
    disabled = false,
    onRefresh,
    updatesError = '',
  }: Props = $props();

  let input = $state<HTMLInputElement>();
  let activeCategory = $derived(
    activeFilters.find((filter) => filter.id === 'category')?.category,
  );

  function isActive(filter: PluginSearchFilter) {
    return activeFilters.some(
      (active) =>
        active.id === filter.id && active.category === filter.category,
    );
  }

  function toggle(filter: PluginSearchFilter) {
    value = togglePluginSearchFilter(value, filter);
  }

  function toggleCategory(category: PluginCategory) {
    toggle(pluginCategoryFilter(category));
  }

  function remove(filter: PluginSearchFilter) {
    value = removePluginSearchFilter(value, filter);
  }

  function clear() {
    value = '';
    input?.focus();
  }

  function handleOpenChange(open: boolean) {
    if (open) onRefresh?.();
  }
</script>

<div class="plugin-search">
  <div class="search-field" data-disabled={disabled}>
  <Search class="search-leading" size={15} strokeWidth={1.6} aria-hidden="true" />
  <input
    bind:this={input}
    bind:value
    class="search-input"
    type="search"
    {placeholder}
    {disabled}
    autocomplete="off"
    spellcheck="false"
    aria-label="搜索插件"
  />
  {#if value}
    <button
      type="button"
      class="search-action"
      aria-label="清除搜索"
      title="清除搜索"
      onclick={clear}
    >
      <X size={14} strokeWidth={1.8} aria-hidden="true" />
    </button>
  {/if}
  <span class="search-divider" aria-hidden="true"></span>
  <DropdownMenu.Root onOpenChange={handleOpenChange}>
    <DropdownMenu.Trigger {disabled}>
      {#snippet child({ props })}
        <button
          {...props}
          class="search-action filter"
          data-active={activeFilters.length > 0}
          aria-label="筛选插件"
          title="筛选插件"
          {disabled}
        >
          <ListFilter size={15} strokeWidth={1.6} aria-hidden="true" />
          {#if activeFilters.length}
            <span class="filter-count">{activeFilters.length}</span>
          {/if}
        </button>
      {/snippet}
    </DropdownMenu.Trigger>
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        class="plugin-filter-menu"
        sideOffset={6}
        align="end"
      >
        <DropdownMenu.Sub>
          <DropdownMenu.SubTrigger
            class="plugin-filter-item"
            data-active={Boolean(activeCategory)}
          >
            <span class="plugin-filter-check" aria-hidden="true">
              {#if activeCategory}<span class="plugin-filter-dot"></span>{/if}
            </span>
            <span class="plugin-filter-text">类别</span>
            {#if activeCategory}
              <span class="plugin-filter-value">
                {categoryLabel(activeCategory)}
              </span>
            {/if}
            <ChevronRight size={14} strokeWidth={1.8} aria-hidden="true" />
          </DropdownMenu.SubTrigger>
          <DropdownMenu.SubContent
            class="plugin-filter-menu plugin-filter-submenu"
            sideOffset={6}
            alignOffset={-4}
          >
            {#each PLUGIN_CATEGORIES as category (category)}
              <DropdownMenu.Item
                class="plugin-filter-item"
                data-active={activeCategory === category}
                onSelect={() => toggleCategory(category)}
              >
                <span class="plugin-filter-check" aria-hidden="true">
                  {#if activeCategory === category}
                    <Check size={14} strokeWidth={2} />
                  {/if}
                </span>
                <span class="plugin-filter-text">
                  {categoryLabel(category)}
                </span>
              </DropdownMenu.Item>
            {/each}
          </DropdownMenu.SubContent>
        </DropdownMenu.Sub>
        <DropdownMenu.Separator class="plugin-filter-separator" />
        {#each PLUGIN_STATUS_FILTERS as filter (filter.id)}
          <DropdownMenu.Item
            class="plugin-filter-item"
            data-active={isActive(filter)}
            onSelect={() => toggle(filter)}
          >
            <span class="plugin-filter-check" aria-hidden="true">
              {#if isActive(filter)}
                <Check size={14} strokeWidth={2} />
              {/if}
            </span>
            <span class="plugin-filter-text">
              {statusFilterLabels[filter.id]}
            </span>
          </DropdownMenu.Item>
        {/each}
        {#if updatesError}
          <p class="plugin-filter-note" title={updatesError}>更新状态不可用</p>
        {/if}
        {#if activeFilters.length}
          <DropdownMenu.Separator class="plugin-filter-separator" />
          <DropdownMenu.Item
            class="plugin-filter-item"
            onSelect={() => (value = applyPluginSearchFilter(value))}
          >
            <span class="plugin-filter-check" aria-hidden="true">
              <X size={14} strokeWidth={2} />
            </span>
            <span class="plugin-filter-text">清除筛选</span>
          </DropdownMenu.Item>
        {/if}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  </DropdownMenu.Root>
  </div>

  {#if activeFilters.length}
    <ul class="search-chips" aria-label="已启用的筛选">
      {#each activeFilters as filter (pluginFilterKey(filter))}
        <li>
          <button
            type="button"
            class="search-chip"
            aria-label={`移除筛选：${pluginFilterLabel(filter)}`}
            onclick={() => remove(filter)}
          >
            <span>{pluginFilterLabel(filter)}</span>
            <X size={11} strokeWidth={2} aria-hidden="true" />
          </button>
        </li>
      {/each}
    </ul>
  {/if}

  {#if issues.length}
    <ul class="search-issues" role="alert">
      {#each issues as issue}
        <li>{issue.message}</li>
      {/each}
    </ul>
  {/if}
</div>

<style>
  .plugin-search {
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    min-width: 0;
  }
  .search-field {
    display: flex;
    align-items: center;
    gap: 0.35rem;
    min-height: 2.15rem;
    padding: 0 0.4rem 0 0.6rem;
    border: 1px solid var(--line);
    border-radius: 0.55rem;
    background: light-dark(var(--color-surface-50), var(--color-surface-900));
    transition: border-color 0.15s;
  }
  .search-field:focus-within {
    border-color: var(--accent);
  }
  .search-field[data-disabled='true'] {
    opacity: 0.55;
  }
  :global(.search-leading) {
    flex: none;
    color: var(--muted);
  }
  .search-input {
    flex: 1;
    min-width: 0;
    height: 2.1rem;
    border: 0;
    outline: 0;
    background: transparent;
    color: inherit;
    font-size: 0.8rem;
  }
  .search-input::placeholder {
    color: var(--muted);
  }
  .search-input::-webkit-search-cancel-button {
    display: none;
  }
  .search-action {
    display: grid;
    place-items: center;
    flex: none;
    width: 1.55rem;
    height: 1.55rem;
    border-radius: 0.4rem;
    color: var(--muted);
    cursor: pointer;
  }
  .search-action:hover {
    color: var(--accent);
    background: light-dark(var(--color-surface-200), var(--color-surface-800));
  }
  .search-action[data-active='true'] {
    color: var(--accent);
  }
  .search-action.filter {
    display: flex;
    gap: 0.25rem;
    width: auto;
    padding-inline: 0.35rem;
  }
  .filter-count {
    min-width: 1rem;
    height: 1rem;
    padding-inline: 0.25rem;
    border-radius: 999px;
    background: var(--accent);
    color: light-dark(var(--color-surface-50), var(--color-surface-950));
    font-size: 0.62rem;
    line-height: 1rem;
    text-align: center;
  }
  .search-divider {
    width: 1px;
    align-self: stretch;
    margin-block: 0.4rem;
    background: var(--line);
  }
  .search-chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.3rem;
    margin: 0;
    padding: 0;
    list-style: none;
  }
  .search-chip {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0.16rem 0.42rem;
    border: 1px solid var(--line);
    border-radius: 0.4rem;
    background: light-dark(var(--color-primary-100), var(--color-primary-950));
    color: var(--accent);
    font-size: 0.7rem;
    cursor: pointer;
  }
  .search-chip:hover {
    border-color: var(--accent);
  }
  .search-issues {
    margin: 0;
    padding-left: 1rem;
    color: light-dark(var(--color-error-700), var(--color-error-300));
    font-size: 0.72rem;
  }
  :global(.plugin-filter-menu) {
    z-index: 40;
    min-width: 12.5rem;
    padding: 0.3rem;
    border: 1px solid var(--line);
    border-radius: 0.6rem;
    background: var(--panel-bg);
    box-shadow: 0 14px 32px rgb(0 0 0 / 0.22);
  }
  :global(.plugin-filter-menu .plugin-filter-item) {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    min-height: 1.9rem;
    padding: 0.38rem 0.5rem;
    border-radius: 0.4rem;
    outline: none;
    font-size: 0.8rem;
    cursor: pointer;
  }
  :global(.plugin-filter-menu .plugin-filter-item[data-highlighted]) {
    color: var(--accent);
    background: light-dark(var(--color-surface-200), var(--color-surface-800));
  }
  :global(.plugin-filter-menu .plugin-filter-item[data-active='true']) {
    color: var(--accent);
  }
  :global(.plugin-filter-check) {
    display: grid;
    place-items: center;
    flex: none;
    width: 0.9rem;
    color: var(--accent);
  }
  :global(.plugin-filter-dot) {
    width: 0.4rem;
    height: 0.4rem;
    border-radius: 999px;
    background: var(--accent);
  }
  :global(.plugin-filter-text) {
    flex: 1;
    min-width: 0;
  }
  :global(.plugin-filter-value) {
    color: var(--muted);
    font-size: 0.7rem;
  }
  :global(.plugin-filter-note) {
    margin: 0.3rem 0.5rem;
    color: var(--muted);
    font-size: 0.68rem;
  }
  :global(.plugin-filter-separator) {
    height: 1px;
    margin: 0.3rem 0;
    background: var(--line);
  }
</style>
