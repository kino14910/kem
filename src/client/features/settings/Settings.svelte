<script module lang="ts">
  // A new settings page must wait for writes queued by the previous one.
  let appearanceWrites = Promise.resolve();
</script>

<script lang="ts">
  import { getContext, onMount } from 'svelte';
  import { readable } from 'svelte/store';
  import type { Context } from '@deepseek-ai/cordis';
  import Moon from '@lucide/svelte/icons/moon';
  import Sun from '@lucide/svelte/icons/sun';
  import {
    appearanceDefaults,
    minFontSize,
    maxFontSize,
    type Appearance,
  } from '../../../shared/appearance';
  import type { RuntimeSnapshot } from '../../../shared/protocol';
  import { applyAppearance, resolveTheme, themes } from './appearance';
  import { windowContext } from '../../../sdk/window';
  import type { BoundSetting, SettingBindingsService } from './state/setting-bindings';
  import DevPluginSettings from './DevPluginSettings.svelte';
  import PluginSettings from './PluginSettings.svelte';
  import ProxySettings from './ProxySettings.svelte';
  import ShortcutSettings from './ShortcutSettings.svelte';
  import WorkbenchSelect from '../../components/ui/WorkbenchSelect.svelte';
  import WorkbenchSwitch from '../../components/ui/WorkbenchSwitch.svelte';

  let { snapshot = null }: { snapshot?: RuntimeSnapshot | null } = $props();

  const windowHost = getContext<Context | undefined>(windowContext);
  const settingBindings = windowHost?.get?.(
    'settingBindings',
    false,
  ) as SettingBindingsService | undefined;
  const boundSettings = settingBindings ?? readable<ReadonlyMap<string, BoundSetting>>(new Map());


  const maxFontFamilyLength = 200;
  const themeItems = themes.map((name) => ({ value: name, label: name }));
  let appearance = $state.raw<Appearance>();
  let fontFamily = $state('');
  let appearanceError = $state('');
  let disposed = false;

  async function loadAppearance() {
    appearanceError = '';
    try {
      await appearanceWrites;
      const settings = await window.kemDesktop.getAppearance();
      if (disposed) return;
      const next = {
        ...settings,
        'workbench.colorTheme': resolveTheme(settings['workbench.colorTheme']),
      };
      applyAppearance(next);
      appearance = next;
      fontFamily = next['window.fontFamily'];
    } catch (cause) {
      if (!disposed) {
        appearanceError = cause instanceof Error ? cause.message : String(cause);
      }
    }
  }

  function saveAppearance(next: Appearance) {
    appearanceError = '';
    appearanceWrites = appearanceWrites
      .then(async () => {
        // A newer snapshot includes these edits, so skip superseded queued writes.
        if (appearance === next) await window.kemDesktop.setAppearance(next);
      })
      .catch((cause: unknown) => {
        if (!disposed && appearance === next) {
          appearanceError = cause instanceof Error ? cause.message : String(cause);
        }
      });
  }

  function updateAppearance<K extends keyof Appearance>(
    key: K,
    value: Appearance[K],
  ) {
    if (!appearance || appearance[key] === value) return;
    const next = { ...appearance, [key]: value };
    appearance = next;
    applyAppearance(next);
    saveAppearance(next);
  }

  function retryAppearance() {
    if (appearance) saveAppearance(appearance);
    else void loadAppearance();
  }

  onMount(() => {
    void loadAppearance();
    return () => {
      disposed = true;
    };
  });
</script>

<div class="heading"><h1>设置</h1></div>
<section class="panel preferences" aria-labelledby="appearance-title">
  <h2 id="appearance-title">界面外观</h2>
  <fieldset class="mt-4" disabled={!appearance}>
    <div class="field-row">
      <span id="ui-theme-label">主题</span>
      <WorkbenchSelect
        labelId="ui-theme-label"
        items={themeItems}
        value={appearance?.['workbench.colorTheme'] ??
          appearanceDefaults['workbench.colorTheme']}
        disabled={!appearance}
        onValueChange={(theme) => updateAppearance('workbench.colorTheme', theme)}
      />
    </div>
    <WorkbenchSwitch
      label="深色模式"
      showLabel
      checked={appearance?.['workbench.darkMode'] ??
        appearanceDefaults['workbench.darkMode']}
      disabled={!appearance}
      onCheckedChange={(checked) => updateAppearance('workbench.darkMode', checked)}
    >
      {#snippet thumb(checked)}
        {#if checked}
          <Moon size={14} fill="none" aria-hidden="true" />
        {:else}
          <Sun size={14} fill="none" aria-hidden="true" />
        {/if}
      {/snippet}
    </WorkbenchSwitch>
    <WorkbenchSwitch
      label="紧凑模式"
      showLabel
      checked={appearance?.['workbench.compactMode'] ??
        appearanceDefaults['workbench.compactMode']}
      disabled={!appearance}
      onCheckedChange={(checked) => updateAppearance('workbench.compactMode', checked)}
    />
    <small>收窄导航栏，仅显示图标。</small>
    <span id="ui-font-size-label">界面字号（px）</span>
    <input
      id="ui-font-size"
      class="input"
      aria-labelledby="ui-font-size-label"
      type="number"
      min={minFontSize}
      max={maxFontSize}
      step="1"
      required
      value={appearance?.['window.fontSize'] ??
        appearanceDefaults['window.fontSize']}
      oninput={({ currentTarget }) => {
        const size = currentTarget.valueAsNumber;
        if (Number.isInteger(size) && size >= minFontSize && size <= maxFontSize) {
          updateAppearance('window.fontSize', size);
        }
      }}
    />
    <span id="ui-font-family-label">界面字体</span>
    <input
      id="ui-font-family"
      class="input"
      aria-labelledby="ui-font-family-label"
      placeholder="应用默认字体"
      maxlength={maxFontFamilyLength}
      value={fontFamily}
      oninput={({ currentTarget }) => {
        fontFamily = currentTarget.value;
        if (fontFamily.length <= maxFontFamilyLength) {
          updateAppearance('window.fontFamily', fontFamily.trim());
        }
      }}
    />
    <small>输入已安装的字体名称，留空可恢复默认字体。</small>
  </fieldset>
  {#if appearanceError}
    <p role="alert">
      {appearance ? '无法保存外观设置' : '无法读取外观设置'} · {appearanceError}
    </p>
    <button type="button" class="btn preset-tonal-surface" onclick={retryAppearance}>重试</button>
  {/if}
</section>
<ProxySettings />
<ShortcutSettings {snapshot} />
<PluginSettings writeSetting={(key, value) => windowHost!.desktop.setSetting(key, value)} plugins={snapshot?.plugins ?? []} bindings={$boundSettings} />
<DevPluginSettings />
