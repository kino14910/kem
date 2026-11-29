import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { describe, expect, it } from 'vitest';
import Harness from './PluginSearchHarness.svelte';

function queryText() {
  return screen.getByTestId('query').textContent;
}

async function openMenu() {
  await fireEvent.click(screen.getByLabelText('筛选插件'));
}

describe('PluginSearchInput', () => {
  it('inserts and removes a status filter while keeping free text', async () => {
    render(Harness);
    expect((screen.getByLabelText('搜索插件') as HTMLInputElement).value).toBe(
      'music',
    );

    await openMenu();
    await fireEvent.click(await screen.findByText('已安装'));
    expect(queryText()).toBe('music @installed');
    expect(
      screen.getByRole('button', { name: '移除筛选：已安装' }),
    ).toBeTruthy();

    await fireEvent.click(
      screen.getByRole('button', { name: '移除筛选：已安装' }),
    );
    expect(queryText()).toBe('music');
    expect(
      screen.queryByRole('button', { name: '移除筛选：已安装' }),
    ).toBeNull();
  });

  it('selects a category from the submenu and replaces it with another filter', async () => {
    render(Harness);
    await openMenu();
    const category = await screen.findByText('类别');
    await fireEvent.keyDown(category, { key: 'ArrowRight' });
    await fireEvent.click(await screen.findByText('媒体'));

    expect(queryText()).toBe('music @category:"media"');
    expect(
      screen.getByRole('button', { name: '移除筛选：类别：媒体' }),
    ).toBeTruthy();

    await openMenu();
    await fireEvent.click(await screen.findByText('已安装'));
    expect(queryText()).toBe('music @installed');
    expect(screen.queryByText('类别：媒体')).toBeNull();
  });

  it('reports invalid expressions without matching every plugin', async () => {
    render(Harness);
    const input = screen.getByLabelText('搜索插件');
    await fireEvent.input(input, {
      target: { value: '@category:"video"' },
    });

    expect(screen.getByRole('alert').textContent).toContain('未知插件分类');
    expect(queryText()).toBe('@category:"video"');
  });

  it('recognizes manually typed filters and clears the whole query', async () => {
    render(Harness);
    const input = screen.getByLabelText('搜索插件');
    await fireEvent.input(input, {
      target: { value: 'lyrics @enabled' },
    });

    expect(
      screen.getByRole('button', { name: '移除筛选：已启用' }),
    ).toBeTruthy();
    await openMenu();
    const enabled = await screen.findByRole('menuitem', { name: '已启用' });
    expect(enabled.getAttribute('data-active')).toBe('true');

    await fireEvent.click(screen.getByLabelText('清除搜索'));
    expect(queryText()).toBe('');
    expect(
      screen.queryByRole('button', { name: '移除筛选：已启用' }),
    ).toBeNull();
  });

  it('closes the menu with Escape without changing the query', async () => {
    render(Harness);
    await openMenu();
    const menu = await screen.findByRole('menu');
    await fireEvent.keyDown(menu, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
    expect(queryText()).toBe('music');
  });
});
