import {
  acceleratorFromKeyboardEvent,
  isModifierStroke,
  shortcutErrorText,
  type ShortcutPlatform,
} from '../../../shared/shortcuts';
import { beginShortcutRecording } from '../../runtime/shortcut-recording';

let hintCounter = 0;

export function nextShortcutHintId(): string {
  return `shortcut-hint-${++hintCounter}`;
}

export interface ShortcutRecordingOptions {
  platform: ShortcutPlatform;
  onPreview(preview: string): void;
  onCommit(accelerator: string): void;
  onError(message: string): void;
  onCancel(): void;
}

export interface ShortcutRecording {
  stop(): void;
  cancel(): void;
}

/**
 * Capture-phase keyboard listener used only while a recorder is active.
 * It stops propagation so the app dispatcher and UI components never see the
 * recorded stroke, and releases the guard when finished, cancelled, or blurred.
 */
export function startShortcutRecording(
  options: ShortcutRecordingOptions,
): ShortcutRecording {
  const release = beginShortcutRecording();
  let finished = false;

  function finish(cancel: boolean) {
    if (finished) return;
    finished = true;
    release();
    window.removeEventListener('keydown', keydown, true);
    window.removeEventListener('keyup', keyup, true);
    window.removeEventListener('blur', blur);
    if (cancel) options.onCancel();
  }

  function consume(event: KeyboardEvent) {
    event.preventDefault();
    event.stopPropagation();
  }

  function keydown(event: KeyboardEvent) {
    consume(event);
    if (event.isComposing || event.key === 'Process') return;

    if (
      event.key === 'Escape' &&
      !event.ctrlKey &&
      !event.altKey &&
      !event.metaKey
    ) {
      finish(true);
      return;
    }

    const result = acceleratorFromKeyboardEvent(event, options.platform);
    if (result.type === 'ignore') return;
    if (result.type === 'modifier') {
      options.onPreview(result.preview);
      return;
    }
    if (result.type === 'error') {
      options.onError(shortcutErrorText(result.reason));
      return;
    }
    finish(false);
    options.onCommit(result.accelerator);
  }

  function keyup(event: KeyboardEvent) {
    consume(event);
    if (isModifierStroke(event)) options.onPreview('');
  }

  function blur() {
    finish(true);
  }

  window.addEventListener('keydown', keydown, true);
  window.addEventListener('keyup', keyup, true);
  window.addEventListener('blur', blur);

  return {
    stop: () => finish(false),
    cancel: () => finish(true),
  };
}
