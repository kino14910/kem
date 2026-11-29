<script lang="ts">
  import { Select } from 'bits-ui';
  import Check from '@lucide/svelte/icons/check';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';

  interface Props {
    labelId: string;
    value: string;
    items: { value: string; label: string }[];
    disabled?: boolean;
    onValueChange: (value: string) => void;
  }

  let {
    labelId,
    value,
    items,
    disabled = false,
    onValueChange,
  }: Props = $props();
</script>

<Select.Root
  type="single"
  {items}
  {value}
  {disabled}
  onValueChange={(next) => onValueChange(next)}
>
  <Select.Trigger class="workbench-select" aria-labelledby={labelId}>
    <Select.Value />
    <ChevronDown size={15} aria-hidden="true" />
  </Select.Trigger>
  <Select.Portal>
    <Select.Content class="workbench-select-content">
      <Select.Viewport>
        {#each items as item (item.value)}
          <Select.Item
            class="workbench-select-item"
            value={item.value}
            label={item.label}
          >
            {#snippet children({ selected })}
              <span>{item.label}</span>
              {#if selected}<Check size={14} aria-hidden="true" />{/if}
            {/snippet}
          </Select.Item>
        {/each}
      </Select.Viewport>
    </Select.Content>
  </Select.Portal>
</Select.Root>

<style>
  :global(.workbench-select) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    width: 100%;
    padding: calc((var(--text-base) - 0.125rem) / 2) 0.75rem;
    border-radius: var(--radius-base);
    background: var(--color-surface-50-950);
    color: var(--color-surface-950-50);
    box-shadow: inset 0 0 0 1px var(--color-surface-300-700);
    font-size: var(--text-base);
    line-height: var(--text-base);
    text-align: left;
    cursor: pointer;
  }
  :global(.workbench-select[data-disabled]) {
    opacity: 0.5;
    cursor: not-allowed;
  }
  :global(.workbench-select span) {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  :global(.workbench-select-content) {
    z-index: 30;
    min-width: var(--bits-select-anchor-width);
    max-width: var(--bits-select-content-available-width);
    padding: 0.3rem;
    border: 1px solid var(--line);
    border-radius: 0.6rem;
    background: var(--panel-bg);
    box-shadow: 0 14px 32px rgb(0 0 0 / 0.22);
    overflow: hidden;
  }
  :global(.workbench-select-content [data-select-viewport]) {
    overflow-y: auto;
    max-height: var(--bits-select-content-available-height);
  }
  :global(.workbench-select-item) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
    padding: 0.45rem 0.55rem;
    border-radius: 0.4rem;
    font-size: 0.82rem;
    user-select: none;
    cursor: pointer;
  }
  :global(.workbench-select-item[data-highlighted]) {
    color: var(--accent);
    background: light-dark(var(--color-surface-200), var(--color-surface-800));
  }
  :global(.workbench-select-item[data-disabled]) {
    opacity: 0.45;
    cursor: not-allowed;
  }
</style>
