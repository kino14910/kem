<script lang="ts">
  import type { NavRailService, RailItem } from './nav-rail';
  let { rail }: { rail: NavRailService } = $props();
</script>

{#snippet entry(item: RailItem)}
  <button type="button" class="rail-item" title={item.label} aria-label={item.label}
    aria-current={$rail.active?.id === item.id ? 'page' : undefined}
    onclick={() => rail.select(item.id)}>
    <span class="rail-icon" aria-hidden="true">
      {#if item.icon}<item.icon />{/if}
    </span>
    <span class="rail-label">{item.label}</span>
  </button>
{/snippet}
<nav class="nav-rail" aria-label="工作区导航">
  <div class="rail-items">
    {#each $rail.items.filter(item => item.placement !== 'footer') as item (item.id)}
      {@render entry(item)}
    {/each}
  </div>
  <div class="rail-items rail-footer">
    {#each $rail.items.filter(item => item.placement === 'footer') as item (item.id)}
      {@render entry(item)}
    {/each}
  </div>
</nav>

