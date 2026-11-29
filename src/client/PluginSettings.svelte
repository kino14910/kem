<script lang="ts">
  import type { PluginInfo } from '../shared/protocol';
  import type {
    PluginSettingDefinition,
    PluginSettingValue,
  } from '../shared/plugin-settings';
  import WorkbenchSelect from './WorkbenchSelect.svelte';
  import WorkbenchSwitch from './WorkbenchSwitch.svelte';

  let { plugins }: { plugins: PluginInfo[] } = $props();

  let error = $state('');
  let pending = $state<string[]>([]);

  const configured = $derived(
    plugins.filter(
      (plugin) =>
        plugin.configuration && Object.keys(plugin.configuration).length > 0,
    ),
  );

  function entries(plugin: PluginInfo) {
    return Object.entries(plugin.configuration ?? {});
  }

  function settingName(key: string) {
    return key.slice(key.indexOf('.') + 1);
  }

  function labelId(key: string) {
    return 'plugin-setting-' + key.replaceAll('.', '-');
  }

  function valueOf(
    plugin: PluginInfo,
    key: string,
    definition: PluginSettingDefinition,
  ): PluginSettingValue {
    return plugin.settings?.[key] ?? definition.default;
  }

  async function save(key: string, value: PluginSettingValue) {
    error = '';
    pending = [...pending, key];
    try {
      await window.kemDesktop.setPluginSetting(key, value);
    } catch (cause) {
      error = `${key} 保存失败 · ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally {
      pending = pending.filter((item) => item !== key);
    }
  }

  function saveNumber(
    key: string,
    definition: PluginSettingDefinition,
    event: Event,
  ) {
    const value = (event.currentTarget as HTMLInputElement).valueAsNumber;
    if (!Number.isFinite(value)) return;
    if (definition.minimum !== undefined && value < definition.minimum) return;
    if (definition.maximum !== undefined && value > definition.maximum) return;
    void save(key, value);
  }
</script>

{#if configured.length}
  <section class="panel preferences" aria-labelledby="plugin-settings-title">
    <h2 id="plugin-settings-title">插件设置</h2>
    {#each configured as plugin (plugin.id)}
      <div class="plugin-config">
        <h3>{plugin.id}</h3>
        {#if plugin.description}<small>{plugin.description}</small>{/if}
        <fieldset class="mt-4">
          {#each entries(plugin) as [key, definition] (key)}
            {@const label = definition.title ?? settingName(key)}
            {@const value = valueOf(plugin, key, definition)}
            {#if definition.type === 'boolean'}
              <WorkbenchSwitch
                label={label}
                showLabel
                checked={value === true}
                disabled={pending.includes(key)}
                onCheckedChange={(checked) => void save(key, checked)}
              />
            {:else}
              <div class="field-row">
                <span id={labelId(key)}>{label}</span>
                {#if definition.type === 'number'}
                  <input
                    class="input setting-input"
                    type="number"
                    aria-labelledby={labelId(key)}
                    value={value}
                    min={definition.minimum}
                    max={definition.maximum}
                    step={definition.step ?? 'any'}
                    disabled={pending.includes(key)}
                    onchange={(event) => saveNumber(key, definition, event)}
                  />
                {:else if definition.enum}
                  <WorkbenchSelect
                    labelId={labelId(key)}
                    items={definition.enum.map((item) => ({
                      value: item,
                      label: item,
                    }))}
                    value={String(value)}
                    disabled={pending.includes(key)}
                    onValueChange={(next) => void save(key, next)}
                  />
                {:else}
                  <input
                    class="input setting-input"
                    aria-labelledby={labelId(key)}
                    value={value}
                    maxlength={4096}
                    disabled={pending.includes(key)}
                    onchange={(event) =>
                      void save(key, event.currentTarget.value)}
                  />
                {/if}
              </div>
            {/if}
            {#if definition.description}
              <small>{definition.description}</small>
            {/if}
          {/each}
        </fieldset>
      </div>
    {/each}
    {#if error}<p role="alert">{error}</p>{/if}
  </section>
{/if}

<style>
  .plugin-config + .plugin-config {
    margin-top: 1.25rem;
    padding-top: 1.25rem;
    border-top: 1px solid var(--line);
  }
  h3 {
    font-size: 0.95rem;
    font-weight: 650;
  }
</style>
