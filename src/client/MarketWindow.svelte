<script lang="ts">
  import { connectMarketWindow } from './market-window';

  let { id, version, label, visible }: {
    id: string;
    version: string;
    label: string;
    visible: boolean;
  } = $props();
  let status = $state('正在加载插件页面…');

  function activate(frame: HTMLIFrameElement) {
    let active = true;
    let ticket: string | undefined;
    const desktop = window.kemDesktop;
    let revoke: (() => void) | undefined;
    function loaded() {
      revoke?.();
      if (frame.contentWindow) {
        revoke = connectMarketWindow(frame.contentWindow, desktop.contributions);
        status = '';
      }
    }
    void desktop.openMarketWindow(id, version).then(async (url) => {
      if (!active) {
        await desktop.closeMarketWindow(url);
        return;
      }
      ticket = url;
      frame.addEventListener('load', loaded);
      frame.src = url;
    }).catch((error: unknown) => {
      if (active) status = `无法加载插件页面 · ${String(error)}`;
    });
    return () => {
      active = false;
      if (ticket) void desktop.closeMarketWindow(ticket).catch(() => {});
      frame.removeEventListener('load', loaded);
      revoke?.();
    };
  }
</script>

<section hidden={!visible} class="market-window" aria-label={label}>
  {#if status}<p role="status">{status}</p>{/if}
  <iframe
    {@attach activate}
    hidden={!!status}
    title={label}
    sandbox="allow-scripts"
    referrerpolicy="no-referrer"
  ></iframe>
</section>

<style>
  .market-window:not([hidden]) {
    display: flex;
    flex-direction: column;
    height: 100%;
  }
  iframe {
    flex: 1;
    width: 100%;
    min-height: 0;
    border: 0;
  }
</style>
