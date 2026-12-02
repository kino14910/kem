<script lang="ts">
  import { onMount } from 'svelte';
  import Check from '@lucide/svelte/icons/check';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Lock from '@lucide/svelte/icons/lock';
  import LockOpen from '@lucide/svelte/icons/lock-open';
  import Pause from '@lucide/svelte/icons/pause';
  import Play from '@lucide/svelte/icons/play';
  import Settings2 from '@lucide/svelte/icons/settings-2';
  import SkipBack from '@lucide/svelte/icons/skip-back';
  import SkipForward from '@lucide/svelte/icons/skip-forward';
  import X from '@lucide/svelte/icons/x';
  import type {
    CaptionAction,
    CaptionLayout,
    CaptionLine,
  } from '../../../../packages/client-api/index.ts';
  import type { CaptionValue } from '../../../shared/caption.ts';
  import { captionHeight } from '../../../shared/caption.ts';
  import {
    canControlTrayPlayer,
    type TrayPlayerCommand,
  } from '../../../shared/tray-player.ts';
  import { emptyTrayState, type TrayState } from '../../../shared/tray.ts';

  const bridge = window.kemCaption;
  const LAYOUT_OPTIONS: { value: CaptionLayout; label: string }[] = [
    { value: 'center', label: '居中对齐' },
    { value: 'left', label: '左对齐' },
    { value: 'right', label: '右对齐' },
    { value: 'split', label: '左右分离' },
  ];

  let content = $state<CaptionValue>('');
  let locked = $state(false);
  let playback = $state<TrayState>(emptyTrayState());
  let hovering = $state(false);
  let popover = $state(false);
  let alignMenu = $state(false);
  let dual = $state(false);
  let layout = $state<CaptionLayout>('center');
  let busy = $state(false);
  let dragging = $state(false);
  let popoverEl = $state<HTMLDivElement>();
  let settingsButton = $state<HTMLElement>();

  let lines: readonly CaptionLine[] = $derived(
    typeof content === 'string' ? [{ text: content }] : content.lines,
  );
  let renderLayout: CaptionLayout = $derived(
    typeof content === 'string' ? 'center' : (content.layout ?? 'center'),
  );
  let bodyHeight: number = $derived(captionHeight(content));
  let canControl = $derived(canControlTrayPlayer(playback));
  let playing = $derived(
    playback.playbackState === 'playing' ||
      playback.playbackState === 'loading',
  );
  let active = $derived(hovering || popover);
  // Single-line mode renders one centered row, so split falls back visually.
  let effectiveLayout: CaptionLayout = $derived(
    !dual && layout === 'split' ? 'center' : layout,
  );
  let alignOptions = $derived(
    dual
      ? LAYOUT_OPTIONS
      : LAYOUT_OPTIONS.filter((option) => option.value !== 'split'),
  );

  function applyContent(value: CaptionValue) {
    content = value;
    if (typeof value === 'string') {
      dual = false;
      layout = 'center';
      return;
    }
    dual = value.dual === true;
    layout = value.layout ?? 'center';
  }

  function setInteractive(value: boolean) {
    void bridge?.setInteractive(value).catch(() => {});
  }

  function closePopover() {
    if (!popover) return;
    popover = false;
    alignMenu = false;
    void bridge?.setExpanded(false).catch(() => {});
  }

  function onPointerMove() {
    if (hovering) return;
    hovering = true;
    setInteractive(true);
  }

  function onPointerLeave() {
    hovering = false;
    if (dragging) {
      dragging = false;
      bridge?.dragEnd();
    }
    closePopover();
    setInteractive(false);
  }

  function onBlur() {
    hovering = false;
    if (dragging) {
      dragging = false;
      bridge?.dragEnd();
    }
    closePopover();
    setInteractive(false);
  }

  function onDocumentPointerDown(event: PointerEvent) {
    if (!popover) return;
    const target = event.target as Node;
    if (popoverEl?.contains(target) || settingsButton?.contains(target)) return;
    closePopover();
  }

  function togglePopover() {
    if (popover) {
      closePopover();
      return;
    }
    popover = true;
    alignMenu = false;
    void bridge?.setExpanded(true).catch(() => {});
  }

  function toggleLock() {
    locked = !locked;
    if (locked) closePopover();
    void bridge?.setLocked(locked).catch(() => {});
  }

  function toggleDual() {
    dual = !dual;
    alignMenu = false;
    const action: CaptionAction = { type: 'line-mode', dual };
    void bridge?.action(action).catch(() => {});
  }

  function chooseLayout(value: CaptionLayout) {
    layout = value;
    alignMenu = false;
    const action: CaptionAction = { type: 'layout', layout: value };
    void bridge?.action(action).catch(() => {});
  }

  function requestClose() {
    closePopover();
    const action: CaptionAction = { type: 'close' };
    void bridge?.action(action).catch(() => {});
  }

  async function run(command: TrayPlayerCommand) {
    if (!bridge || busy || !canControl) return;
    busy = true;
    try {
      await bridge.command(command);
    } catch (error) {
      console.warn('桌面歌词播放控制失败', error);
    } finally {
      busy = false;
    }
  }

  function startDrag(event: PointerEvent) {
    if (locked || event.button !== 0) return;
    dragging = true;
    const target = event.currentTarget as HTMLElement;
    try {
      target.setPointerCapture(event.pointerId);
    } catch {
      // Pointer capture is best-effort; Main still clamps the drag.
    }
    bridge?.dragStart();
    event.preventDefault();
  }

  function moveDrag(event: PointerEvent) {
    if (!dragging) return;
    event.preventDefault();
    bridge?.dragMove();
  }

  function endDrag(event: PointerEvent) {
    if (!dragging) return;
    dragging = false;
    const target = event.currentTarget as HTMLElement;
    try {
      if (target.hasPointerCapture(event.pointerId))
        target.releasePointerCapture(event.pointerId);
    } catch {
      // The window may already be gone.
    }
    bridge?.dragEnd();
  }

  onMount(() => {
    if (!bridge) return;
    const stopContent = bridge.onContent(applyContent);
    const stopLocked = bridge.onLocked((value) => {
      locked = value;
      if (locked) closePopover();
    });
    const stopState = bridge.onState((value) => {
      playback = value;
    });
    void bridge
      .getInit()
      .then((init) => {
        applyContent(init.content);
        locked = init.locked;
        playback = init.playback;
      })
      .catch((error) => console.warn('无法读取桌面歌词状态', error));

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('mousemove', onPointerMove, { passive: true });
    document.documentElement.addEventListener('pointerleave', onPointerLeave);
    document.documentElement.addEventListener('mouseleave', onPointerLeave);
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    window.addEventListener('blur', onBlur);

    return () => {
      stopContent();
      stopLocked();
      stopState();
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('mousemove', onPointerMove);
      document.documentElement.removeEventListener(
        'pointerleave',
        onPointerLeave,
      );
      document.documentElement.removeEventListener('mouseleave', onPointerLeave);
      document.removeEventListener('pointerdown', onDocumentPointerDown, true);
      window.removeEventListener('blur', onBlur);
    };
  });
</script>

<main
  class="overlay"
  class:locked
  style:--caption-height={`${bodyHeight}px`}
>
  <div class="surface" class:active={active && !locked}>
    <div class="bar" class:visible={active}>
      {#if locked}
        <button
          type="button"
          class="ctl unlock"
          title="解锁桌面歌词"
          aria-label="解锁桌面歌词"
          onclick={toggleLock}
        >
          <LockOpen size={15} aria-hidden="true" />
          <span>解锁</span>
        </button>
      {:else}
        <button
          type="button"
          class="ctl"
          disabled={!canControl || busy}
          title="上一首"
          aria-label="上一首"
          onclick={() => void run('previous')}
        >
          <SkipBack size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          class="ctl primary"
          disabled={!canControl || busy}
          title={playing ? '暂停' : '播放'}
          aria-label={playing ? '暂停' : '播放'}
          onclick={() => void run('play-pause')}
        >
          {#if playing}
            <Pause size={17} aria-hidden="true" />
          {:else}
            <Play size={17} aria-hidden="true" />
          {/if}
        </button>
        <button
          type="button"
          class="ctl"
          disabled={!canControl || busy}
          title="下一首"
          aria-label="下一首"
          onclick={() => void run('next')}
        >
          <SkipForward size={17} aria-hidden="true" />
        </button>
        <span class="divider" aria-hidden="true"></span>
        <button
          type="button"
          class="ctl"
          title="锁定桌面歌词"
          aria-label="锁定桌面歌词"
          onclick={toggleLock}
        >
          <Lock size={16} aria-hidden="true" />
        </button>
        <span class="anchor" bind:this={settingsButton}>
          <button
            type="button"
            class="ctl"
            class:on={popover}
            title="歌词设置"
            aria-label="歌词设置"
            aria-expanded={popover}
            onclick={togglePopover}
          >
            <Settings2 size={16} aria-hidden="true" />
          </button>
          {#if popover}
            <div
              class="popover"
              bind:this={popoverEl}
              role="dialog"
              aria-label="歌词显示设置"
            >
              <button
                type="button"
                class="row"
                role="switch"
                aria-checked={dual}
                onclick={toggleDual}
              >
                <span>双行歌词</span>
                <span class="switch" class:on={dual}>
                  <span class="knob"></span>
                </span>
              </button>
              <button
                type="button"
                class="row"
                aria-expanded={alignMenu}
                onclick={() => (alignMenu = !alignMenu)}
              >
                <span>对齐方式</span>
                <span class="value">{effectiveLayout === 'split'
                    ? '左右分离'
                    : LAYOUT_OPTIONS.find(
                        (option) => option.value === effectiveLayout,
                      )?.label}</span>
                <span class="chevron" class:open={alignMenu}>
                  <ChevronRight size={14} aria-hidden="true" />
                </span>
              </button>
              {#if alignMenu}
                <div class="menu" role="menu" aria-label="对齐方式">
                  {#each alignOptions as option (option.value)}
                    <button
                      type="button"
                      class="menu-item"
                      role="menuitemradio"
                      aria-checked={effectiveLayout === option.value}
                      onclick={() => chooseLayout(option.value)}
                    >
                      <span>{option.label}</span>
                      {#if effectiveLayout === option.value}
                        <Check size={14} aria-hidden="true" />
                      {/if}
                    </button>
                  {/each}
                </div>
              {/if}
            </div>
          {/if}
        </span>
        <button
          type="button"
          class="ctl danger"
          title="关闭桌面歌词"
          aria-label="关闭桌面歌词"
          onclick={requestClose}
        >
          <X size={17} aria-hidden="true" />
        </button>
      {/if}
    </div>
    <div
      class="caption"
      class:draggable={!locked}
      class:grabbing={dragging}
      data-layout={renderLayout}
      role="group"
      aria-label="桌面歌词"
      onpointerdown={startDrag}
      onpointermove={moveDrag}
      onpointerup={endDrag}
      onpointercancel={endDrag}
    >
      {#each lines as line, index (index)}
        <div class="line" class:dim={line.dim} class:small={line.smaller}>
          {line.text}
        </div>
      {/each}
    </div>
  </div>
</main>

<style>
  .overlay {
    position: fixed;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: flex-end;
    color: #fff;
    font-family:
      system-ui,
      -apple-system,
      'Segoe UI',
      sans-serif;
  }
  .surface {
    position: relative;
    display: flex;
    flex-direction: column;
  }
  .surface::before {
    content: '';
    position: absolute;
    inset: 0;
    border-radius: 14px;
    background: rgb(0 0 0 / 0.46);
    opacity: 0;
    transition: opacity 0.16s ease;
    pointer-events: none;
  }
  .surface.active::before {
    opacity: 1;
  }
  .bar {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 44px;
    padding: 0 12px;
    box-sizing: border-box;
    opacity: 0;
    pointer-events: none;
    transition: opacity 0.16s ease;
  }
  .bar.visible {
    opacity: 1;
    pointer-events: auto;
  }
  .locked .bar {
    justify-content: flex-end;
    padding-right: 16px;
  }
  .ctl {
    display: grid;
    place-items: center;
    min-width: 30px;
    height: 30px;
    padding: 0;
    border: 0;
    border-radius: 9999px;
    background: transparent;
    color: rgb(255 255 255 / 0.82);
    cursor: pointer;
    transition:
      background-color 0.15s ease,
      color 0.15s ease;
  }
  .ctl:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.16);
    color: #fff;
  }
  .ctl:focus-visible {
    outline: 2px solid rgb(255 255 255 / 0.75);
    outline-offset: 2px;
  }
  .ctl:disabled {
    opacity: 0.35;
    cursor: default;
  }
  .ctl.primary {
    color: #fff;
  }
  .ctl.primary:hover:not(:disabled) {
    background: rgb(255 255 255 / 0.24);
  }
  .ctl.danger:hover:not(:disabled) {
    background: rgb(248 113 113 / 0.4);
  }
  .ctl.primary,
  .ctl.on {
    background: rgb(255 255 255 / 0.12);
  }
  .ctl.unlock {
    display: flex;
    align-items: center;
    gap: 6px;
    width: auto;
    padding: 0 12px;
    border-radius: 9999px;
    background: rgb(0 0 0 / 0.45);
    font-size: 12px;
  }
  .divider {
    width: 1px;
    height: 16px;
    margin: 0 4px;
    background: rgb(255 255 255 / 0.24);
  }
  .anchor {
    position: relative;
    display: flex;
  }
  .caption {
    display: flex;
    flex-direction: column;
    justify-content: center;
    align-items: center;
    box-sizing: border-box;
    width: 100%;
    height: var(--caption-height, 96px);
    padding: 0 28px;
    gap: 2px;
    text-align: center;
    font-size: 30px;
    font-weight: 700;
    text-shadow:
      0 1px 4px #000,
      -1px -1px 3px #000;
    touch-action: none;
  }
  .caption.draggable {
    cursor: grab;
  }
  .caption.draggable.grabbing {
    cursor: grabbing;
  }
  .caption[data-layout='left'] {
    align-items: flex-start;
    text-align: left;
  }
  .caption[data-layout='right'] {
    align-items: flex-end;
    text-align: right;
  }
  .caption[data-layout='split'] {
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
    gap: 36px;
    text-align: left;
  }
  .line {
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    line-height: 1.25;
  }
  .caption[data-layout='split'] .line {
    max-width: calc(50% - 18px);
  }
  .caption[data-layout='split'] .line:last-child {
    text-align: right;
  }
  .line.dim {
    opacity: 0.55;
  }
  .line.small {
    font-size: 0.72em;
  }
  .popover {
    position: absolute;
    right: -8px;
    bottom: calc(100% + 10px);
    width: 216px;
    padding: 6px;
    border-radius: 12px;
    background: rgb(18 18 18 / 0.94);
    border: 1px solid rgb(255 255 255 / 0.12);
    box-shadow: 0 16px 36px rgb(0 0 0 / 0.42);
    backdrop-filter: blur(8px);
    color: rgb(255 255 255 / 0.9);
    font-size: 13px;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    padding: 8px 10px;
    border: 0;
    border-radius: 8px;
    background: transparent;
    color: inherit;
    font-size: inherit;
    text-align: left;
    cursor: pointer;
  }
  .row:hover {
    background: rgb(255 255 255 / 0.08);
  }
  .row > span:first-child {
    flex: 1;
  }
  .value {
    color: rgb(255 255 255 / 0.5);
    font-size: 12px;
  }
  .chevron {
    display: inline-flex;
    color: rgb(255 255 255 / 0.4);
    transition: transform 0.15s ease;
  }
  .chevron.open {
    transform: rotate(90deg);
  }
  .switch {
    display: inline-flex;
    align-items: center;
    width: 32px;
    height: 18px;
    padding: 2px;
    border-radius: 9999px;
    background: rgb(255 255 255 / 0.2);
    box-sizing: border-box;
    transition: background-color 0.15s ease;
  }
  .switch.on {
    background: rgb(94 210 156 / 0.9);
  }
  .knob {
    width: 14px;
    height: 14px;
    border-radius: 50%;
    background: #fff;
    transition: transform 0.15s ease;
  }
  .switch.on .knob {
    transform: translateX(14px);
  }
  .menu {
    display: flex;
    flex-direction: column;
    padding: 4px;
    margin-top: 2px;
    border-radius: 8px;
    background: rgb(255 255 255 / 0.05);
  }
  .menu-item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 8px;
    border: 0;
    border-radius: 6px;
    background: transparent;
    color: inherit;
    font-size: 12px;
    text-align: left;
    cursor: pointer;
  }
  .menu-item:hover {
    background: rgb(255 255 255 / 0.1);
  }
  .menu-item[aria-checked='true'] {
    color: rgb(94 210 156 / 1);
  }
</style>
