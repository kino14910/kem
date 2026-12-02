<script lang="ts">
  import type { RuntimeSnapshot } from '../../../shared/protocol';
  import type { ShortcutInfo, ShortcutScope } from '../../../shared/shortcuts';
  import ShortcutRecorder from './ShortcutRecorder.svelte';
  import WorkbenchSwitch from '../../components/ui/WorkbenchSwitch.svelte';

  let { snapshot = null }: { snapshot?: RuntimeSnapshot | null } = $props();

  const platform = window.kemDesktop.platform;
  let error = $state('');
  let pendingOption = $state<
    'globalEnabled' | 'mediaKeysEnabled' | undefined
  >();
  let optimistic = $state<{
    globalEnabled?: boolean;
    mediaKeysEnabled?: boolean;
  }>({});
  let pending = $state<string[]>([]);

  let shortcuts = $derived(snapshot?.shortcuts ?? null);
  let items = $derived(shortcuts?.items ?? []);
  let globalEnabled = $derived(
    optimistic.globalEnabled ?? shortcuts?.globalEnabled ?? false,
  );
  let mediaKeysEnabled = $derived(
    optimistic.mediaKeysEnabled ?? shortcuts?.mediaKeysEnabled ?? false,
  );
  let globalFailures = $derived(
    items.filter((item) => item.globalStatus === 'failed'),
  );

  $effect(() => {
    const current = snapshot?.shortcuts;
    void current?.globalEnabled;
    void current?.mediaKeysEnabled;
    optimistic = {};
  });

  let groups = $derived.by(() => {
    const map = new Map<string, ShortcutInfo[]>();
    for (const item of items) {
      const list = map.get(item.pluginId) ?? [];
      list.push(item);
      map.set(item.pluginId, list);
    }
    return [...map].map(([pluginId, groupItems]) => ({
      pluginId,
      label: pluginId === 'kem' ? 'KEM 内核' : pluginId,
      items: groupItems,
    }));
  });

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : String(cause);
  }

  function fieldId(item: ShortcutInfo, scope: ShortcutScope) {
    return `shortcut-${item.key}-${scope}`.replaceAll(/[^a-zA-Z0-9_-]/g, '-');
  }

  function bindingKey(item: ShortcutInfo, scope: ShortcutScope) {
    return `${item.key}:${scope}`;
  }

  function isPending(item: ShortcutInfo, scope: ShortcutScope) {
    return pending.includes(bindingKey(item, scope));
  }

  async function setOption(
    option: 'globalEnabled' | 'mediaKeysEnabled',
    value: boolean,
  ) {
    if (pendingOption) return;
    error = '';
    optimistic = { ...optimistic, [option]: value };
    pendingOption = option;
    try {
      await window.kemDesktop.setShortcutOption(option, value);
    } catch (cause) {
      optimistic = {};
      error = `无法保存快捷键设置 · ${message(cause)}`;
    } finally {
      pendingOption = undefined;
    }
  }

  async function save(
    item: ShortcutInfo,
    scope: ShortcutScope,
    accelerator: string | null,
  ) {
    error = '';
    if (accelerator) {
      const other = items.find(
        (candidate) =>
          candidate.key !== item.key &&
          (scope === 'app'
            ? candidate.appAccelerator
            : candidate.globalAccelerator) === accelerator,
      );
      if (other) {
        error = `「${item.title}」的${scope === 'app' ? '应用内' : '全局'}快捷键与「${other.title}」（${other.pluginId}）冲突，请先修改另一方`;
        return;
      }
    }
    const key = bindingKey(item, scope);
    pending = [...pending, key];
    try {
      await window.kemDesktop.setShortcutBinding(item.key, scope, accelerator);
    } catch (cause) {
      error = `「${item.title}」保存失败 · ${message(cause)}`;
    } finally {
      pending = pending.filter((entry) => entry !== key);
    }
  }

  function conflictText(item: ShortcutInfo, scope: ShortcutScope) {
    const keys = item.conflict?.[scope] ?? [];
    return keys
      .map((key) => {
        const other = items.find((candidate) => candidate.key === key);
        return other ? `「${other.title}」（${other.pluginId}）` : key;
      })
      .join('、');
  }

  function globalStatusText(item: ShortcutInfo) {
    switch (item.globalStatus) {
      case 'disabled':
        return '全局快捷键已关闭，暂不注册';
      case 'pending':
        return '正在注册…';
      case 'registered':
        return '已注册';
      case 'failed':
        return `注册失败：${item.globalError ?? '系统拒绝注册'}`;
      case 'conflict':
        return '全局快捷键冲突，未注册';
      default:
        return '';
    }
  }
</script>

<section class="panel preferences" aria-labelledby="shortcuts-title">
  <h2 id="shortcuts-title">快捷键</h2>
  <fieldset class="mt-4" disabled={!shortcuts}>
    <WorkbenchSwitch
      label="启用全局快捷键"
      showLabel
      checked={globalEnabled}
      disabled={!shortcuts || pendingOption === 'globalEnabled'}
      onCheckedChange={(checked) => void setOption('globalEnabled', checked)}
    />
    <small>
      启用后，即使 KEM 处于后台或窗口没有焦点，也可以响应已配置的全局快捷键。关闭后不影响应用内快捷键。
    </small>
    <WorkbenchSwitch
      label="使用系统媒体快捷键"
      showLabel
      checked={mediaKeysEnabled}
      disabled={!shortcuts || pendingOption === 'mediaKeysEnabled'}
      onCheckedChange={(checked) => void setOption('mediaKeysEnabled', checked)}
    />
    <small>
      启用后，使用键盘或系统提供的媒体控制按键控制当前播放器。该设置独立于普通快捷键。
    </small>
  </fieldset>

  {#if !shortcuts}
    <p role="status">正在读取快捷键设置…</p>
  {:else if !items.length}
    <p class="empty">当前没有可用的快捷键。插件声明快捷键后会显示在这里。</p>
  {:else}
    {#each groups as group (group.pluginId)}
      <div class="shortcut-group">
        <h3>{group.label}</h3>
        {#each group.items as item (item.key)}
          <div class="shortcut-row">
            <div class="shortcut-info">
              <b>{item.title}</b>
              {#if item.description}<small>{item.description}</small>{/if}
            </div>
            <div class="shortcut-field">
              <span id={fieldId(item, 'app')} class="shortcut-field-label">
                应用内
              </span>
              <ShortcutRecorder
                label={`${item.title}应用内`}
                accelerator={item.appAccelerator}
                defaultValue={item.defaultAppAccelerator}
                {platform}
                configurable={item.configurable}
                pending={isPending(item, 'app')}
                onCommit={(value) => void save(item, 'app', value)}
                onClear={() => void save(item, 'app', '')}
                onReset={() => void save(item, 'app', null)}
              />
            </div>
            <div class="shortcut-field">
              <span id={fieldId(item, 'global')} class="shortcut-field-label">
                全局
              </span>
              {#if item.allowGlobal}
                <ShortcutRecorder
                  label={`${item.title}全局`}
                  accelerator={item.globalAccelerator}
                  defaultValue={item.defaultGlobalAccelerator}
                  {platform}
                  configurable={item.configurable}
                  pending={isPending(item, 'global')}
                  onCommit={(value) => void save(item, 'global', value)}
                  onClear={() => void save(item, 'global', '')}
                  onReset={() => void save(item, 'global', null)}
                />
              {:else}
                <span class="shortcut-unsupported">不支持全局</span>
              {/if}
            </div>
          </div>
          {#if item.conflict?.app?.length}
            <p class="field-message error">
              应用内：与 {conflictText(item, 'app')} 冲突
            </p>
          {/if}
          {#if item.conflict?.global?.length}
            <p class="field-message error">
              全局：与 {conflictText(item, 'global')} 冲突
            </p>
          {/if}
          {#if item.allowGlobal && item.globalAccelerator}
            {@const status = globalStatusText(item)}
            {#if status}
              <p
                class="field-message"
                class:error={item.globalStatus === 'failed' ||
                  item.globalStatus === 'conflict'}
              >
                {status}
              </p>
            {/if}
          {/if}
        {/each}
      </div>
    {/each}
  {/if}

  {#if globalEnabled && globalFailures.length}
    <p role="alert">
      有 {globalFailures.length} 个全局快捷键注册失败，请检查下方的注册状态。
    </p>
  {/if}
  {#if error}<p role="alert">{error}</p>{/if}
</section>

<style>
  .shortcut-group {
    margin-top: 1.1rem;
  }
  .shortcut-group + .shortcut-group {
    padding-top: 1.1rem;
    border-top: 1px solid var(--line);
  }
  .shortcut-group h3 {
    font-size: 0.95rem;
    font-weight: 650;
    margin-bottom: 0.35rem;
  }
  .shortcut-row {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto auto;
    align-items: start;
    gap: 0.75rem;
    padding: 0.6rem 0;
    border-top: 1px solid var(--line);
  }
  .shortcut-info {
    display: flex;
    flex-direction: column;
    gap: 0.15rem;
    padding-top: 0.4rem;
  }
  .shortcut-info small,
  .shortcut-field-label,
  .shortcut-unsupported {
    color: var(--muted);
    font-size: 0.78rem;
  }
  .shortcut-field {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.3rem;
    min-width: 11rem;
  }
  .shortcut-unsupported {
    display: inline-grid;
    place-items: center;
    min-width: 9rem;
    padding: 0.35rem 0.65rem;
    border: 1px dashed var(--line);
    border-radius: 0.5rem;
  }
  .field-message {
    margin: 0 0 0.35rem;
    color: var(--muted);
    font-size: 0.75rem;
    text-align: right;
  }
  .field-message.error {
    color: light-dark(var(--color-error-700), var(--color-error-300));
  }
  .empty {
    margin-top: 1rem;
    color: var(--muted);
  }
  @media (max-width: 640px) {
    .shortcut-row {
      grid-template-columns: minmax(0, 1fr);
    }
    .shortcut-field {
      align-items: stretch;
    }
    .field-message {
      text-align: left;
    }
  }
</style>
