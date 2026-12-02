<script lang="ts">
  import RotateCcw from '@lucide/svelte/icons/rotate-ccw';
  import X from '@lucide/svelte/icons/x';
  import {
    formatAccelerator,
    type ShortcutPlatform,
  } from '../../../shared/shortcuts';
  import {
    nextShortcutHintId,
    startShortcutRecording,
    type ShortcutRecording,
  } from './shortcut-recorder';

  interface Props {
    label: string;
    accelerator: string;
    defaultValue: string;
    platform: ShortcutPlatform;
    disabled?: boolean;
    configurable?: boolean;
    pending?: boolean;
    onCommit: (accelerator: string) => void;
    onClear: () => void;
    onReset: () => void;
  }

  let {
    label,
    accelerator,
    defaultValue,
    platform,
    disabled = false,
    configurable = true,
    pending = false,
    onCommit,
    onClear,
    onReset,
  }: Props = $props();

  const hintId = nextShortcutHintId();
  let recording = $state(false);
  let preview = $state('');
  let message = $state('');
  let controller: ShortcutRecording | undefined;

  let display = $derived(formatAccelerator(accelerator, platform) || '未设置');

  function start() {
    if (!configurable || disabled || pending || recording) return;
    message = '';
    preview = '';
    recording = true;
    controller = startShortcutRecording({
      platform,
      onPreview: (value) => {
        preview = value;
      },
      onCommit: (value) => {
        recording = false;
        controller = undefined;
        preview = '';
        message = '';
        onCommit(value);
      },
      onError: (value) => {
        message = value;
      },
      onCancel: () => {
        recording = false;
        controller = undefined;
        preview = '';
        message = '';
      },
    });
  }

  function cancel() {
    controller?.cancel();
  }

  $effect(() => {
    if ((disabled || pending) && recording) cancel();
  });

  $effect(() => () => controller?.cancel());
</script>

<div class="shortcut-recorder">
  {#if !configurable}
    <span class="shortcut-value readonly" aria-label={`${label}快捷键（只读）`}>
      {display}
    </span>
  {:else}
    <div class="shortcut-controls">
      <button
        type="button"
        class="shortcut-value"
        class:recording
        class:empty={!accelerator}
        {disabled}
        aria-label={`${label}快捷键`}
        aria-describedby={hintId}
        aria-pressed={recording}
        onclick={() => (recording ? cancel() : start())}
        onblur={() => {
          if (recording) cancel();
        }}
      >
        {#if recording}{preview || '按下快捷键…'}{:else}{display}{/if}
      </button>
      {#if !recording && accelerator}
        <button
          type="button"
          class="icon-button"
          aria-label={`清空${label}`}
          title="清空快捷键"
          disabled={disabled || pending}
          onclick={() => {
            cancel();
            onClear();
          }}
        >
          <X size={14} aria-hidden="true" />
        </button>
      {/if}
      {#if !recording && accelerator !== defaultValue}
        <button
          type="button"
          class="icon-button"
          aria-label={`恢复${label}默认值`}
          title="恢复默认值"
          disabled={disabled || pending}
          onclick={() => {
            cancel();
            onReset();
          }}
        >
          <RotateCcw size={14} aria-hidden="true" />
        </button>
      {/if}
    </div>
  {/if}
  <p id={hintId} class="hint" class:error={message} aria-live="polite">
    {#if recording}
      {message || '按下快捷键组合，Esc 取消'}
    {:else if pending}
      保存中…
    {/if}
  </p>
</div>

<style>
  .shortcut-recorder {
    display: flex;
    flex-direction: column;
    align-items: flex-end;
    gap: 0.2rem;
    min-width: 11rem;
  }
  .shortcut-controls {
    display: flex;
    align-items: center;
    gap: 0.35rem;
  }
  .shortcut-value {
    min-width: 9rem;
    padding: 0.35rem 0.65rem;
    border-radius: 0.5rem;
    border: 1px solid var(--line);
    background: var(--color-surface-50-950);
    color: var(--color-surface-950-50);
    font: 600 0.8rem/1.4 'IBM Plex Mono', monospace;
    text-align: center;
    cursor: pointer;
  }
  .shortcut-value.empty {
    color: var(--muted);
    font-weight: 500;
  }
  .shortcut-value.readonly {
    cursor: default;
  }
  .shortcut-value.recording {
    border-color: var(--accent);
    outline: 2px solid var(--accent);
    outline-offset: 1px;
    color: var(--accent);
  }
  .icon-button {
    display: grid;
    place-items: center;
    width: 1.7rem;
    height: 1.7rem;
    padding: 0;
    border-radius: 0.45rem;
    border: 1px solid var(--line);
    background: transparent;
    color: var(--muted);
    cursor: pointer;
  }
  .icon-button:hover:not(:disabled) {
    color: var(--accent);
    border-color: var(--accent);
  }
  .icon-button:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  .hint {
    min-height: 1rem;
    margin: 0;
    color: var(--muted);
    font-size: 0.72rem;
  }
  .hint.error {
    color: light-dark(var(--color-error-700), var(--color-error-300));
  }
</style>
