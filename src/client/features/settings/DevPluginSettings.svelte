<script lang="ts">
  import { onMount } from 'svelte';
  import type { DevPluginSettings } from '../../../shared/desktop';

  let settings = $state.raw<DevPluginSettings>();
  let directories = $state('');
  let saving = $state(false);
  let notice = $state('');
  let error = $state('');

  function message(cause: unknown) {
    return cause instanceof Error ? cause.message : String(cause);
  }

  async function load() {
    error = '';
    try {
      const current = await window.kemDesktop.getDevPlugin();
      settings = current;
      directories = current.directories.join('\n');
    } catch (cause) {
      error = message(cause);
    }
  }

  async function save() {
    saving = true;
    error = '';
    notice = '';
    try {
      const list = directories
        .split(/\r?\n/)
        .map((entry) => entry.trim())
        .filter(Boolean);
      const current = await window.kemDesktop.setDevPlugin(list);
      settings = current;
      directories = current.directories.join('\n');
      notice = current.effective?.length ? '已保存，重载 Host 后生效' : '已保存';
    } catch (cause) {
      error = message(cause);
    } finally {
      saving = false;
    }
  }

  async function reload() {
    if (!window.confirm('重载 Host 会重启全部插件并清空内存状态，确定继续？'))
      return;
    error = '';
    try {
      await window.kemDesktop.reloadHost();
    } catch (cause) {
      error = message(cause);
    }
  }

  onMount(() => {
    void load();
  });
</script>

<section class="panel preferences" aria-labelledby="dev-plugin-title">
  <h2 id="dev-plugin-title">插件开发</h2>
  <fieldset class="mt-4" disabled={!settings}>
    <span id="dev-plugin-directory-label">开发插件目录</span>
    <textarea
      id="dev-plugin-directory"
      class="input"
      aria-labelledby="dev-plugin-directory-label"
      placeholder="D:\projects\my-plugin&#10;D:\projects\my-extension"
      maxlength="4096"
      rows="3"
      value={directories}
      oninput={(event) => {
        directories = event.currentTarget.value;
        notice = '';
      }}
    ></textarea>
    <small>
      一行一个目录，可同时直连多个已构建的插件包；不打包、不安装，需先产出 dist。留空时使用启动 KEM 时的 KEM_DEV_PLUGIN 环境变量（多个目录用 ; 分隔）。
    </small>
    <div class="flex items-center gap-2">
      <button
        class="btn preset-tonal-surface"
        type="button"
        disabled={saving || !settings}
        onclick={save}>{saving ? '保存中…' : '保存'}</button>
      {#if settings?.effective}
        <button class="link" type="button" onclick={reload}>重载 Host</button>
      {/if}
    </div>
    <small>
      当前生效：
      {#if settings?.effective?.length}
        {settings.effective.join('、')}{#if !settings.directories.length}（来自环境变量）{/if}
      {:else}
        未启用
      {/if}
    </small>
  </fieldset>
  {#if notice}<p role="status">{notice}</p>{/if}
  {#if error}
    <p role="alert">{error}</p>
    {#if !settings}
      <button class="btn preset-tonal-surface" type="button" onclick={load}>重新读取</button>
    {/if}
  {/if}
</section>
