import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import PluginSettings from '../../src/client/features/settings/PluginSettings.svelte';
import type { BoundSetting } from '../../src/client/features/settings/state/setting-bindings';
import type { PluginInfo } from '../../src/shared/protocol';

function plugin(): PluginInfo {
  return {
    id: 'local-lyrics',
    entry: 'local-lyrics',
    source: 'market',
    enabled: true,
    state: 'active',
    description: '歌词',
    configuration: {
      'local-lyrics.desktopCaption': {
        type: 'boolean',
        default: true,
        clientControlled: true,
        title: '桌面歌词',
        description: '在桌面浮窗中显示当前歌词行',
      },
      'local-lyrics.offsetSeconds': {
        type: 'number',
        default: 0,
        title: '歌词偏移（秒）',
      },
    },
    settings: {
      'local-lyrics.desktopCaption': true,
      'local-lyrics.offsetSeconds': 0,
    },
  };
}

function binding(value: boolean, available = true) {
  const writes: boolean[] = [];
  const bound: BoundSetting = {
    key: 'local-lyrics.desktopCaption',
    value,
    available,
    binding: {
      key: 'local-lyrics.desktopCaption',
      get: () => value,
      set: async (next) => {
        writes.push(next === true);
      },
      subscribe: () => () => {},
      available: () => available,
    },
  };
  return { bound, writes };
}

describe('PluginSettings live bindings', () => {
  it('hides a client-controlled setting until a binding is available', () => {
    render(PluginSettings, {
      props: { writeSetting: vi.fn(), plugins: [plugin()] },
    });
    expect(screen.queryByText('桌面歌词')).toBeNull();
    expect(screen.getByText('歌词偏移（秒）')).toBeTruthy();
  });

  it('renders the bound value and writes through the binding', async () => {
    const { bound, writes } = binding(false);
    render(PluginSettings, {
      props: {
        writeSetting: vi.fn(),
        plugins: [plugin()],
        bindings: new Map([[bound.key, bound]]),
      },
    });
    const toggle = screen.getByRole('switch', { name: '桌面歌词' });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    await fireEvent.click(toggle);
    expect(writes).toEqual([true]);
  });

  it('hides an unavailable binding instead of showing a dead control', () => {
    const { bound } = binding(true, false);
    render(PluginSettings, {
      props: {
        writeSetting: vi.fn(),
        plugins: [plugin()],
        bindings: new Map([[bound.key, bound]]),
      },
    });
    expect(screen.queryByText('桌面歌词')).toBeNull();
  });

  it('writes declarative settings through the host setting command', async () => {
    const setPluginSetting = vi.fn(async () => {});

    const target = plugin();
    target.configuration = {
      'local-lyrics.simple': {
        type: 'boolean',
        default: true,
        title: '简单开关',
      },
    };
    target.settings = { 'local-lyrics.simple': true };
    render(PluginSettings, {
      props: { writeSetting: setPluginSetting, plugins: [target] },
    });
    await fireEvent.click(screen.getByRole('switch', { name: '简单开关' }));
    expect(setPluginSetting).toHaveBeenCalledWith('local-lyrics.simple', false);
  });
});
