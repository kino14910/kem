<script lang="ts">
  import { onMount } from 'svelte';
  import { normalizeProxySettings, type ProxyModeDto, type ProxySettings } from '../../../shared/proxy-settings';
  import WorkbenchSelect from '../../components/ui/WorkbenchSelect.svelte';

  const modeItems: { value: ProxyModeDto; label: string }[] = [
    { value: 'system', label: '跟随系统' },
    { value: 'direct', label: '直接连接' },
    { value: 'manual', label: '手动代理' },
  ];

  let mode = $state<ProxyModeDto>('system');
  let address = $state('');
  let bypass = $state('');
  let resolved = $state('');
  let ready = $state(false);
  let error = $state('');
  let revision = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: ProxySettings | undefined;

  async function load() {
    error = '';
    try {
      const current = await window.kemDesktop.getProxy();
      mode = current.mode;
      address = current.address ?? '';
      bypass = current.bypass ?? '';
      resolved = current.resolved ?? '';
      ready = true;
    } catch (cause) { error = String(cause); }
  }

  function flush() {
    clearTimeout(timer);
    const next = pending;
    if (!next) return;
    pending = undefined;
    const submitted = revision;
    // Main applies requests in submission order. Only the latest draft owns the feedback.
    void window.kemDesktop.setProxy(next).then(current => {
      if (submitted === revision) resolved = current.resolved ?? '';
    }).catch(cause => {
      if (submitted === revision) error = String(cause);
    });
  }

  function changed(typing = false) {
    revision++;
    clearTimeout(timer);
    pending = undefined;
    error = '';
    if (mode === 'manual' && !address.trim()) {
      error = '请输入代理地址以启用手动代理';
      return;
    }
    try {
      pending = normalizeProxySettings({ mode, address, bypass });
    } catch (cause) {
      error = cause instanceof Error ? cause.message : String(cause);
      return;
    }
    if (typing) timer = setTimeout(flush, 300);
    else flush();
  }

  onMount(() => {
    void load();
    return flush;
  });
</script>

<svelte:window onpagehide={flush} />
<section class="panel preferences" aria-labelledby="proxy-title">
  <h2 id="proxy-title">网络代理</h2>
  <fieldset class="mt-4" disabled={!ready}>
    <div class="field-row">
      <span id="proxy-mode-label">代理模式</span>
      <WorkbenchSelect
        labelId="proxy-mode-label"
        items={modeItems}
        value={mode}
        disabled={!ready}
        onValueChange={(next) => {
          mode = next as ProxyModeDto;
          changed();
        }}
      />
    </div>
    {#if mode === 'manual'}
      <span id="proxy-address-label">代理地址</span>
      <input id="proxy-address" class="input" aria-labelledby="proxy-address-label" value={address} placeholder="http://127.0.0.1:7890" maxlength="512"
        oninput={event => { address = event.currentTarget.value; changed(true); }} onblur={flush} />
      <small>支持 host:port、HTTP 和 HTTPS。省略端口时使用 80 或 443。</small>
      <span id="proxy-bypass-label">绕过代理的地址（可选）</span>
      <input id="proxy-bypass" class="input" aria-labelledby="proxy-bypass-label" value={bypass} placeholder="localhost,127.0.0.1" maxlength="512"
        oninput={event => { bypass = event.currentTarget.value; changed(true); }} onblur={flush} />
    {/if}
  </fieldset>
  {#if error}<p role="alert">{error}</p>{#if !ready}<button class="btn preset-tonal-surface" onclick={load}>重新读取</button>{/if}{/if}
</section>
