import { fireEvent } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApplicationShortcuts } from '../../src/client/runtime/application-shortcuts';
import { beginShortcutRecording } from '../../src/client/runtime/shortcut-recording';
import type {
  ShortcutInfo,
  ShortcutSnapshot,
} from '../../src/shared/shortcuts';

function shortcut(overrides: Partial<ShortcutInfo> = {}): ShortcutInfo {
  return {
    key: 'music/play',
    pluginId: 'music',
    id: 'play',
    title: '播放 / 暂停',
    appAccelerator: 'Ctrl+Shift+P',
    defaultAppAccelerator: 'Ctrl+Shift+P',
    globalAccelerator: '',
    defaultGlobalAccelerator: '',
    allowGlobal: false,
    configurable: true,
    focusPolicy: 'ignore-editing',
    globalStatus: 'unavailable',
    ...overrides,
  };
}

function snapshot(...items: ShortcutInfo[]): ShortcutSnapshot {
  return { globalEnabled: false, mediaKeysEnabled: false, items };
}

let dispose: (() => void) | undefined;
afterEach(() => dispose?.());

describe('application shortcut dispatcher', () => {
  it('dispatches a plugin shortcut and a kernel shortcut', async () => {
    const trigger = vi.fn();
    const onKernel = vi.fn();
    const shortcuts = createApplicationShortcuts({
      platform: 'win32',
      trigger,
      onKernel,
    });
    dispose = shortcuts.dispose;
    shortcuts.update(
      snapshot(
        shortcut(),
        shortcut({
          key: 'kem/open-settings',
          pluginId: 'kem',
          id: 'open-settings',
          appAccelerator: 'Ctrl+,',
          defaultAppAccelerator: 'Ctrl+,',
        }),
      ),
    );

    await fireEvent.keyDown(window, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).toHaveBeenCalledWith('music/play');

    await fireEvent.keyDown(window, {
      code: 'Comma',
      key: ',',
      ctrlKey: true,
    });
    expect(onKernel).toHaveBeenCalledWith('kem/open-settings');
  });

  it('leaves editing and overlay targets alone unless the policy allows it', async () => {
    const trigger = vi.fn();
    const shortcuts = createApplicationShortcuts({
      platform: 'win32',
      trigger,
    });
    dispose = shortcuts.dispose;
    shortcuts.update(snapshot(shortcut()));

    const input = document.createElement('input');
    document.body.append(input);
    await fireEvent.keyDown(input, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).not.toHaveBeenCalled();

    const dialog = document.createElement('div');
    dialog.setAttribute('role', 'dialog');
    document.body.append(dialog);
    await fireEvent.keyDown(dialog, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).not.toHaveBeenCalled();

    shortcuts.update(snapshot(shortcut({ focusPolicy: 'allow-editing' })));
    await fireEvent.keyDown(input, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).toHaveBeenCalledWith('music/play');
    input.remove();
    dialog.remove();
  });

  it('skips conflicts and recording, and stops after disposal', async () => {
    const trigger = vi.fn();
    const shortcuts = createApplicationShortcuts({
      platform: 'win32',
      trigger,
    });
    dispose = shortcuts.dispose;
    shortcuts.update(
      snapshot(shortcut({ conflict: { app: ['music/other'] } })),
    );
    await fireEvent.keyDown(window, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).not.toHaveBeenCalled();

    shortcuts.update(snapshot(shortcut()));
    const release = beginShortcutRecording();
    await fireEvent.keyDown(window, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).not.toHaveBeenCalled();
    release();

    shortcuts.dispose();
    await fireEvent.keyDown(window, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(trigger).not.toHaveBeenCalled();
  });
});
