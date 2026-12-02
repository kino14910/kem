import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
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
