<script lang="ts">
  import { onMount } from 'svelte';
  import { Button } from 'bits-ui';
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import SkipBack from '@lucide/svelte/icons/skip-back';
  import SkipForward from '@lucide/svelte/icons/skip-forward';
  import { emptyTrayState, type TrayState } from '../../../shared/tray';
  import {
    canControlTrayPlayer,
    type TrayPlayerCommand,
  } from '../../../shared/tray-player';

  let trayState = $state<TrayState>(emptyTrayState());
  let busy = $state(false);
  let canControl = $derived(canControlTrayPlayer(trayState));
  let isPlaying = $derived(
    trayState.playbackState === 'playing' ||
      trayState.playbackState === 'loading',
  );

  onMount(() => {
    const bridge = window.kemTrayPlayer;
    if (!bridge) return;
    let active = true;
    const stop = bridge.onState((next) => {
      if (active) trayState = next;
    });
    void bridge
      .getState()
      .then((next) => {
        if (active) trayState = next;
      })
      .catch((error) => console.warn('无法读取托盘播放状态', error));
    return () => {
      active = false;
      stop();
    };
  });

  async function run(command: TrayPlayerCommand) {
    if (busy || !canControl) return;
    busy = true;
    try {
      await window.kemTrayPlayer.command(command);
    } catch (error) {
      console.error('托盘播放控制失败', error);
    } finally {
      busy = false;
    }
  }
</script>

<main class="tray-player">
  <div class="surface" role="group" aria-label="播放控制">
    <Button.Root
      type="button"
      class="control"
      disabled={!canControl || busy}
      aria-label="上一首"
      title="上一首"
      onclick={() => void run('previous')}
    >
      <SkipBack class="size-4" aria-hidden="true" />
    </Button.Root>
    <Button.Root
      type="button"
      class="control primary"
      disabled={!canControl || busy}
      aria-label={isPlaying ? '暂停' : '播放'}
      title={isPlaying ? '暂停' : '播放'}
      onclick={() => void run('play-pause')}
    >
      {#if isPlaying}
        <Pause class="size-4" aria-hidden="true" />
      {:else}
        <Play class="size-4" aria-hidden="true" />
      {/if}
    </Button.Root>
    <Button.Root
      type="button"
      class="control"
      disabled={!canControl || busy}
      aria-label="下一首"
      title="下一首"
      onclick={() => void run('next')}
    >
      <SkipForward class="size-4" aria-hidden="true" />
    </Button.Root>
  </div>
</main>

<style>
  .tray-player {
    display: grid;
    place-items: center;
    height: 100dvh;
    padding: 8px;
    box-sizing: border-box;
  }
  .surface {
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px;
    border-radius: 9999px;
    border: 1px solid light-dark(var(--color-surface-200), var(--color-surface-700));
    background: light-dark(var(--color-surface-50), var(--color-surface-900));
    box-shadow: 0 8px 24px rgb(15 23 42 / 0.18);
    -webkit-app-region: no-drag;
  }
  .surface :global(.control) {
    display: grid;
    place-items: center;
    width: 2.5rem;
    height: 2.5rem;
    padding: 0;
    border: 0;
    border-radius: 9999px;
    background: transparent;
    color: light-dark(var(--color-surface-700), var(--color-surface-200));
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      color 0.15s ease;
  }
  .surface :global(.control:hover:not(:disabled)) {
    background: light-dark(var(--color-surface-200), var(--color-surface-800));
  }
  .surface :global(.control:focus-visible) {
    outline: 2px solid var(--color-primary-500);
    outline-offset: 2px;
  }
  .surface :global(.control:disabled) {
    opacity: 0.4;
    cursor: default;
  }
  .surface :global(.control.primary) {
    color: light-dark(var(--color-primary-700), var(--color-primary-300));
  }
  .surface :global(.control.primary:hover:not(:disabled)) {
    background: light-dark(var(--color-primary-100), var(--color-primary-900));
  }
</style>
