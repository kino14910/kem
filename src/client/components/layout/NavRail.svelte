<script lang="ts">
  import { Navigation } from '@skeletonlabs/skeleton-svelte';
  import type { NavRailService, RailItem } from '../../state/nav-rail';
  let { rail }: { rail: NavRailService } = $props();
</script>

{#snippet entry(item: RailItem)}
  {@const active = $rail.active?.id === item.id}
  <Navigation.Trigger
    type='button'
    class='py-2 {active ? 'preset-tonal-primary hover:preset-tonal-primary font-semibold' : ''}'
    title={item.label}
    aria-label={item.label}
    aria-current={active ? 'page' : undefined}
    onclick={() => rail.select(item.id)}
  >
    <span
      class="rail-icon"
      aria-hidden="true"
    >
      {#if item.icon}<item.icon />{/if}
    </span>
    <Navigation.TriggerText
      class="rail-label max-w-full truncate in-data-[compact=true]:hidden"
    >
      {item.label}
    </Navigation.TriggerText>
  </Navigation.Trigger>
{/snippet}

<Navigation
  layout="rail"
  class="h-full min-h-0 w-full border-r border-(--line) bg-(--panel-bg) px-1"
  role="navigation"
  aria-label="工作区导航"
>
  <Navigation.Content>
    <Navigation.Menu
      class="rail-items justify-start gap-1 overflow-y-auto"
    >
      {#each $rail.items.filter((item) => item.placement !== 'footer') as item (item.id)}
        {@render entry(item)}
      {/each}
    </Navigation.Menu>
  </Navigation.Content>
  <Navigation.Footer>
    {#each $rail.items.filter((item) => item.placement === 'footer') as item (item.id)}
      {@render entry(item)}
    {/each}
  </Navigation.Footer>
</Navigation>
