<script lang="ts">
  import PluginSearchInput from '../../src/client/features/plugin-manager/PluginSearchInput.svelte';
  import { parsePluginQuery } from '../../src/shared/plugin-search.ts';

  let value = $state('music');
  let parsed = $derived(parsePluginQuery(value));
</script>

<PluginSearchInput
  bind:value
  activeFilters={parsed.filters}
  issues={parsed.issues}
/>
<output data-testid="query">{value}</output>
