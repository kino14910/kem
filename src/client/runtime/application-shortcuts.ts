import {
  acceleratorFromKeyboardEvent,
  type ShortcutInfo,
  type ShortcutPlatform,
  type ShortcutSnapshot,
} from '../../shared/shortcuts';
import { isShortcutRecording } from './shortcut-recording';

const editableSelector = [
  'input',
  'textarea',
  'select',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="spinbutton"]',
  '[role="slider"]',
].join(',');

const overlaySelector = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="combobox"]',
  '[data-popover-content]',
  '[data-menu-content]',
  '[data-select-content]',
  '[data-dialog-content]',
  '[data-dismissable-layer]',
  '[data-kem-shortcut-ignore]',
].join(',');

/** Editing contexts and open overlays own their keyboard input by default. */
export function isShortcutEditingTarget(target: EventTarget | null) {
  const element = target instanceof Element ? target : null;
  if (!element) return false;
  return Boolean(
    element.closest(editableSelector) || element.closest(overlaySelector),
  );
}

export interface ApplicationShortcutOptions {
  platform: ShortcutPlatform;
  /** Route a plugin shortcut id to the Host. */
  trigger(key: string): void;
  /** Kernel shortcuts are handled in the window, before any Host request. */
  onKernel?(key: string): void;
}

/**
 * Single window-level dispatcher for application shortcuts. It never prevents
 * typing: modifier-less combos are rejected by the parser and editing targets
 * are skipped unless the declaration opts into `allow-editing`.
 */
export function createApplicationShortcuts(
  options: ApplicationShortcutOptions,
) {
  let items: ShortcutInfo[] = [];

  function handle(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing || event.repeat) return;
    if (isShortcutRecording()) return;

    const result = acceleratorFromKeyboardEvent(event, options.platform);
    if (result.type !== 'complete') return;
    const candidates = items.filter(
      (item) =>
        item.appAccelerator === result.accelerator &&
        !item.conflict?.app?.length,
    );
    if (!candidates.length) return;

    const editing = isShortcutEditingTarget(event.target);
    const item = candidates.find(
      (candidate) => !editing || candidate.focusPolicy === 'allow-editing',
    );
    if (!item) return;

    event.preventDefault();
    event.stopPropagation();
    if (item.pluginId === 'kem') options.onKernel?.(item.key);
    else options.trigger(item.key);
  }

  window.addEventListener('keydown', handle);
  return {
    update(snapshot: ShortcutSnapshot) {
      items = snapshot.items;
    },
    dispose() {
      window.removeEventListener('keydown', handle);
      items = [];
    },
  };
}
