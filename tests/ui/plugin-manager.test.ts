import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import PluginManager from '../../src/client/features/plugin-manager/PluginManager.svelte';
import type { MarketClient } from '../../src/client/features/marketplace/market.ts';
import type { PluginInfo } from '../../src/shared/protocol.ts';

const plugins: PluginInfo[] = [
  {
    id: 'music',
    entry: 'music',
    source: 'market',
    managed: true,
    enabled: true,
    state: 'active',
    description: 'Plays lyrics',
    metadata: {
      category: 'media',
      tags: ['lyrics'],
      version: '1.0.0',
    },
  },
  {
    id: 'clock',
    entry: 'clock',
    source: 'builtin',
    enabled: true,
    state: 'active',
  },
  {
    id: 'theme',
    entry: 'theme',
    source: 'builtin',
    enabled: false,
    state: 'disabled',
    metadata: { category: 'customization', version: '1.0.0' },
  },
];

const market = {
  updates: async () => ({ updates: { music: '2.0.0' } }),
} as unknown as MarketClient;

function renderManager() {
  return render(PluginManager, {
    props: {
      plugins,
      busy: false,
      market,
      onInstall: async () => ({ installed: {} }),
      onInstallLocal: async () => {},
      onToggle: async () => {},
      onToggleAll: async () => {},
      onUninstall: async () => {},
    },
  });
}

function cards(container: HTMLElement) {
  return [...container.querySelectorAll('.plugin-card')].map(
    (card) => card.textContent ?? '',
  );
}

async function search(value: string) {
  await fireEvent.input(screen.getByLabelText('搜索插件'), {
    target: { value },
  });
}

describe('PluginManager search integration', () => {
  it('shows categories, searches tags and applies real plugin state filters', async () => {
    const { container } = renderManager();
    expect(cards(container)).toHaveLength(3);
    expect(cards(container)[0]).toContain('媒体');
    expect(cards(container)[2]).toContain('主题与外观');

    await search('lyrics');
    expect(cards(container)).toHaveLength(1);
    expect(cards(container)[0]).toContain('music');

    await search('@updates');
    await waitFor(() => expect(cards(container)).toHaveLength(1));
    expect(cards(container)[0]).toContain('music');

    await search('@builtin');
    expect(cards(container)).toHaveLength(2);

    await search('@disabled');
    expect(cards(container)).toHaveLength(1);
    expect(cards(container)[0]).toContain('theme');

    await search('@category:"customization"');
    expect(cards(container)).toHaveLength(1);
    expect(cards(container)[0]).toContain('theme');

    await search('nothing-matches');
    expect(cards(container)).toHaveLength(0);
    expect(screen.getByText('没有匹配的插件。')).toBeTruthy();
  });

  it('header refresh reloads local and market plugins without switching tabs', async () => {
    const onRefresh = vi.fn(async () => {});
    const updates = vi.fn(async () => ({ updates: {} }));
    const search = vi.fn(async () => ({ items: [], total: 0, installed: {} }));
    const refreshMarket = {
      ...market,
      updates,
      sources: async () => ({ sources: ['https://example.com/index.json'] }),
      search,
    } as unknown as MarketClient;
    render(PluginManager, {
      props: {
        plugins,
        busy: false,
        market: refreshMarket,
        onRefresh,
        onInstall: async () => ({ installed: {} }),
        onInstallLocal: async () => {},
        onToggle: async () => {},
        onToggleAll: async () => {},
        onUninstall: async () => {},
      },
    });

    await waitFor(() => expect(updates).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 0));
    updates.mockClear();

    await fireEvent.click(screen.getByRole('button', { name: '刷新' }));
    await waitFor(() => {
      expect(onRefresh).toHaveBeenCalledTimes(1);
      expect(updates).toHaveBeenCalledTimes(1);
    });
    expect(search).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Disable plugin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '选择版本安装' })).toBeNull();
  });

  it('shows client dependencies in the installed detail meta', () => {
    const dependent: PluginInfo = {
      ...plugins[0],
      id: 'lyrics',
      client: {
        entry: './client.js',
        label: 'Lyrics',
        version: '1.0.0',
        revision: 'a'.repeat(64),
        requires: ['local-player', 'clock'],
      },
    };
    const { container } = render(PluginManager, {
      props: {
        plugins: [dependent],
        busy: false,
        market,
        onInstall: async () => ({ installed: {} }),
        onInstallLocal: async () => {},
        onToggle: async () => {},
        onToggleAll: async () => {},
        onUninstall: async () => {},
      },
    });
    const meta = container.querySelector('.detail-meta');
    expect(meta?.textContent).toContain('依赖');
    expect(meta?.textContent).toContain('local-player、clock');
  });

  it('surfaces conflicting filters and keeps the query in the input', async () => {
    const { container } = renderManager();
    await search('@enabled @disabled');

    expect(cards(container)).toHaveLength(0);
    expect(screen.getByRole('alert').textContent).toContain('筛选条件冲突');
    expect((screen.getByLabelText('搜索插件') as HTMLInputElement).value).toBe(
      '@enabled @disabled',
    );
  });
});
