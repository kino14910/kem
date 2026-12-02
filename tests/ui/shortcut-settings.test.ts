import { fireEvent, render, screen } from '@testing-library/svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ShortcutSettings from '../../src/client/features/settings/ShortcutSettings.svelte';
import type { RuntimeSnapshot } from '../../src/shared/protocol';
import type { ShortcutInfo } from '../../src/shared/shortcuts';

const base: Omit<ShortcutInfo, 'key' | 'pluginId' | 'id' | 'title'> = {
  appAccelerator: '',
  defaultAppAccelerator: '',
  globalAccelerator: '',
  defaultGlobalAccelerator: '',
  allowGlobal: true,
  configurable: true,
  focusPolicy: 'ignore-editing',
  globalStatus: 'unavailable',
};

function snapshot(...items: ShortcutInfo[]): RuntimeSnapshot {
  return {
    bootId: 'test',
    revision: 1,
    clientGraph: { entries: [], blocked: [] },
    plugins: [],
    report: null,
    shortcuts: { globalEnabled: true, mediaKeysEnabled: false, items },
  };
}

function setup(items: ShortcutInfo[]) {
  const setShortcutOption = vi.fn(async () => {});
  const setShortcutBinding = vi.fn(async () => {});
  Object.defineProperty(window, 'kemDesktop', {
    configurable: true,
    value: { platform: 'win32', setShortcutOption, setShortcutBinding },
  });
  const result = render(ShortcutSettings, {
    props: { snapshot: snapshot(...items) },
  });
  return { ...result, setShortcutOption, setShortcutBinding };
}

afterEach(() => {
  Reflect.deleteProperty(window, 'kemDesktop');
});

describe('ShortcutSettings', () => {
  it('groups kernel and plugin shortcuts and shows registration state', () => {
    setup([
      {
        ...base,
        key: 'kem/open-settings',
        pluginId: 'kem',
        id: 'open-settings',
        title: '打开设置',
        appAccelerator: 'Ctrl+,',
        defaultAppAccelerator: 'Ctrl+,',
        allowGlobal: false,
        globalStatus: 'unavailable',
      },
      {
        ...base,
        key: 'music/play',
        pluginId: 'music',
        id: 'play',
        title: '播放 / 暂停',
        description: '切换播放状态',
        appAccelerator: 'Ctrl+Shift+P',
        defaultAppAccelerator: 'Ctrl+Shift+P',
        globalAccelerator: 'Alt+Shift+P',
        defaultGlobalAccelerator: 'Alt+Shift+P',
        globalStatus: 'registered',
      },
    ]);

    expect(screen.getByText('KEM 内核')).toBeTruthy();
    expect(screen.getByText('music')).toBeTruthy();
    expect(screen.getByText('打开设置')).toBeTruthy();
    expect(screen.getByText('切换播放状态')).toBeTruthy();
    expect(screen.getByText('已注册')).toBeTruthy();
    expect(screen.getByText('不支持全局')).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '播放 / 暂停应用内快捷键' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '播放 / 暂停全局快捷键' }),
    ).toBeTruthy();
  });

  it('records a global binding and rejects a conflicting combination locally', async () => {
    const { setShortcutBinding } = setup([
      {
        ...base,
        key: 'music/play',
        pluginId: 'music',
        id: 'play',
        title: '播放 / 暂停',
        appAccelerator: 'Ctrl+Shift+P',
        defaultAppAccelerator: 'Ctrl+Shift+P',
        globalAccelerator: 'Alt+Shift+P',
        defaultGlobalAccelerator: 'Alt+Shift+P',
        globalStatus: 'registered',
      },
      {
        ...base,
        key: 'music/next',
        pluginId: 'music',
        id: 'next',
        title: '下一首',
        appAccelerator: 'Ctrl+Shift+Right',
        defaultAppAccelerator: 'Ctrl+Shift+Right',
        globalAccelerator: 'Alt+Shift+Right',
        defaultGlobalAccelerator: 'Alt+Shift+Right',
        globalStatus: 'registered',
      },
    ]);

    await fireEvent.click(
      screen.getByRole('button', { name: '播放 / 暂停全局快捷键' }),
    );
    await fireEvent.keyDown(window, {
      code: 'KeyG',
      key: 'g',
      ctrlKey: true,
      altKey: true,
    });
    expect(setShortcutBinding).toHaveBeenCalledWith(
      'music/play',
      'global',
      'Ctrl+Alt+G',
    );

    setShortcutBinding.mockClear();
    await fireEvent.click(
      screen.getByRole('button', { name: '播放 / 暂停应用内快捷键' }),
    );
    await fireEvent.keyDown(window, {
      code: 'ArrowRight',
      key: 'ArrowRight',
      ctrlKey: true,
      shiftKey: true,
    });
    expect(setShortcutBinding).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('下一首');
  });

  it('saves the two global switches through the preload bridge', async () => {
    const { setShortcutOption } = setup([]);

    const switches = screen.getAllByRole('switch');
    expect(switches).toHaveLength(2);
    await fireEvent.click(switches[0]);
    expect(setShortcutOption).toHaveBeenCalledWith('globalEnabled', false);

    await fireEvent.click(switches[1]);
    expect(setShortcutOption).toHaveBeenCalledWith('mediaKeysEnabled', true);
  });
});
