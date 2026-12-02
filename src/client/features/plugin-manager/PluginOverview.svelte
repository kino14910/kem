<script lang="ts">
  import type { PluginInfo } from '../../../shared/protocol';
  import { description, stateLabel } from './plugin-display';
  import WorkbenchSwitch from '../../components/ui/WorkbenchSwitch.svelte';

  interface Props {
    plugins: PluginInfo[];
    busy: boolean;
    onToggle: (id: string, enabled: boolean) => void;
  }
  let { plugins, busy, onToggle }: Props = $props();
</script>

<section class="panel" aria-label="Host 插件">
  <div class="panel-title">
    <h2>Host 插件</h2>
    <span>{plugins.filter((plugin) => plugin.state === 'active').length} / {plugins.length} 运行中</span>
  </div>
  {#each plugins as plugin (plugin.id)}
    <div class="plugin">
      <div><b>{plugin.id}</b><p>{description(plugin)}</p></div>
      <span class="status" data-active={plugin.state === 'active' && !plugin.clientError && !plugin.clientPending}>{stateLabel(plugin)}</span>
      <WorkbenchSwitch
        label={'启用 ' + plugin.id}
        checked={plugin.enabled}
        disabled={busy}
        onCheckedChange={(enabled) => onToggle(plugin.id, enabled)}
      />
    </div>
  {/each}
</section>

<style>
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
