<script lang="ts">
  import type { PluginInfo } from '../../../shared/protocol';
  import type {
    PluginSettingDefinition,
    PluginSettingValue,
  } from '../../../shared/plugin-settings';
  import type { BoundSetting } from './state/setting-bindings';
  import WorkbenchSelect from '../../components/ui/WorkbenchSelect.svelte';
  import WorkbenchSwitch from '../../components/ui/WorkbenchSwitch.svelte';

  let {
    plugins,
    writeSetting,
    bindings = new Map<string, BoundSetting>(),
  }: {
    plugins: PluginInfo[];
    writeSetting: (key: string, value: PluginSettingValue) => Promise<void>;
    bindings?: ReadonlyMap<string, BoundSetting>;
  } = $props();

  interface SettingRow {
    key: string;
    definition: PluginSettingDefinition;
    binding?: BoundSetting;
  }

  let error = $state('');
  let pending = $state<string[]>([]);

  function rows(plugin: PluginInfo): SettingRow[] {
    return Object.entries(plugin.configuration ?? {}).flatMap(
      ([key, definition]): SettingRow[] => {
        const binding = bindings.get(key);
        // A live binding owns the value and visibility; a client-controlled
        // declaration is hidden entirely while no binding is available.
        if (binding) return binding.available ? [{ key, definition, binding }] : [];
        if (definition.clientControlled) return [];
        return [{ key, definition }];
      },
    );
  }

  const configured = $derived(
    plugins
      .map((plugin) => ({ plugin, rows: rows(plugin) }))
      .filter(({ rows: entries }) => entries.length > 0),
  );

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

  function valueOfRow(
    plugin: PluginInfo,
    row: SettingRow,
  ): PluginSettingValue {
    return row.binding
      ? row.binding.value
      : valueOf(plugin, row.key, row.definition);
  }

  async function save(row: SettingRow, value: PluginSettingValue) {
    error = '';
    pending = [...pending, row.key];
    try {
      if (row.binding) await row.binding.binding.set(value);
      else await writeSetting(row.key, value);
    } catch (cause) {
      error = `${row.key} 保存失败 · ${cause instanceof Error ? cause.message : String(cause)}`;
    } finally {
      pending = pending.filter((item) => item !== row.key);
    }
  }

  function saveNumber(row: SettingRow, event: Event) {
    const value = (event.currentTarget as HTMLInputElement).valueAsNumber;
    if (!Number.isFinite(value)) return;
    if (row.definition.minimum !== undefined && value < row.definition.minimum)
      return;
    if (row.definition.maximum !== undefined && value > row.definition.maximum)
      return;
    void save(row, value);
  }
</script>

{#if configured.length}
  <section class="panel preferences" aria-labelledby="plugin-settings-title">
    <h2 id="plugin-settings-title">插件设置</h2>
    {#each configured as plugin (plugin.plugin.id)}
      <div class="plugin-config">
        <h3>{plugin.plugin.id}</h3>
        {#if plugin.plugin.description}<small>{plugin.plugin.description}</small>{/if}
        <fieldset class="mt-4">
          {#each plugin.rows as row (row.key)}
            {@const label = row.definition.title ?? settingName(row.key)}
            {@const value = valueOfRow(plugin.plugin, row)}
            {#if row.definition.type === 'boolean'}
              <WorkbenchSwitch
                label={label}
                showLabel
                checked={value === true}
                disabled={pending.includes(row.key)}
                onCheckedChange={(checked) => void save(row, checked)}
              />
            {:else}
              <div class="field-row">
                <span id={labelId(row.key)}>{label}</span>
                {#if row.definition.type === 'number'}
                  <input
                    class="input setting-input"
                    type="number"
                    aria-labelledby={labelId(row.key)}
                    value={value}
                    min={row.definition.minimum}
                    max={row.definition.maximum}
                    step={row.definition.step ?? 'any'}
                    disabled={pending.includes(row.key)}
                    onchange={(event) => saveNumber(row, event)}
                  />
                {:else if row.definition.enum}
                  <WorkbenchSelect
                    labelId={labelId(row.key)}
                    items={row.definition.enum.map((item) => ({
                      value: item,
                      label: item,
                    }))}
                    value={String(value)}
                    disabled={pending.includes(row.key)}
                    onValueChange={(next) => void save(row, next)}
                  />
                {:else}
                  <input
                    class="input setting-input"
                    aria-labelledby={labelId(row.key)}
                    value={value}
                    maxlength={4096}
                    disabled={pending.includes(row.key)}
                    onchange={(event) => void save(row, event.currentTarget.value)}
                  />
                {/if}
              </div>
            {/if}
            {#if row.definition.description}
              <small>{row.definition.description}</small>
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
