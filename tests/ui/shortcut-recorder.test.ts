import { fireEvent, render, screen } from '@testing-library/svelte';
import { describe, expect, it, vi } from 'vitest';
import ShortcutRecorder from '../../src/client/features/settings/ShortcutRecorder.svelte';
import { isShortcutRecording } from '../../src/client/runtime/shortcut-recording';

function setup(overrides: Record<string, unknown> = {}) {
  const onCommit = vi.fn();
  const onClear = vi.fn();
  const onReset = vi.fn();
  const result = render(ShortcutRecorder, {
    props: {
      label: '播放',
      accelerator: '',
      defaultValue: 'Ctrl+Shift+P',
      platform: 'win32',
      onCommit,
      onClear,
      onReset,
      ...overrides,
    },
  });
  return { ...result, onCommit, onClear, onReset };
}

describe('ShortcutRecorder', () => {
  it('records a modifier combination and releases the guard', async () => {
    const { onCommit } = setup();
    await fireEvent.click(screen.getByRole('button', { name: '播放快捷键' }));
    expect(isShortcutRecording()).toBe(true);
    expect(
      screen
        .getByRole('button', { name: '播放快捷键' })
        .getAttribute('aria-pressed'),
    ).toBe('true');

    await fireEvent.keyDown(window, {
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    });

    expect(onCommit).toHaveBeenCalledWith('Ctrl+Shift+P');
    expect(isShortcutRecording()).toBe(false);
  });

  it('shows modifier-only previews without committing', async () => {
    const { onCommit } = setup();
    await fireEvent.click(screen.getByRole('button', { name: '播放快捷键' }));
    await fireEvent.keyDown(window, {
      code: 'ControlLeft',
      key: 'Control',
      ctrlKey: true,
    });
    expect(onCommit).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: '播放快捷键' }).textContent,
    ).toContain('Ctrl');
    expect(isShortcutRecording()).toBe(true);
  });

  it('cancels with Escape and on unmount', async () => {
    const first = setup();
    await fireEvent.click(screen.getByRole('button', { name: '播放快捷键' }));
    await fireEvent.keyDown(window, { code: 'Escape', key: 'Escape' });
    expect(first.onCommit).not.toHaveBeenCalled();
    expect(isShortcutRecording()).toBe(false);
    first.unmount();

    const second = setup();
    await fireEvent.click(screen.getByRole('button', { name: '播放快捷键' }));
    expect(isShortcutRecording()).toBe(true);
    second.unmount();
    expect(isShortcutRecording()).toBe(false);
  });

  it('offers clear and reset actions and renders read-only shortcuts', async () => {
    const first = setup({ accelerator: 'Ctrl+Alt+M' });
    await fireEvent.click(screen.getByRole('button', { name: '清空播放' }));
    expect(first.onClear).toHaveBeenCalledOnce();
    await fireEvent.click(
      screen.getByRole('button', { name: '恢复播放默认值' }),
    );
    expect(first.onReset).toHaveBeenCalledOnce();
    first.unmount();

    setup({ accelerator: 'Ctrl+Alt+M', configurable: false });
    expect(screen.queryByRole('button', { name: '播放快捷键' })).toBeNull();
    expect(screen.getByText('Ctrl+Alt+M')).toBeTruthy();
  });
});
