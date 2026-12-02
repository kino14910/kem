import { fireEvent, render, screen, waitFor } from '@testing-library/svelte';
import { afterEach, describe, expect, it } from 'vitest';
import TrayPlayer from '../../src/client/features/tray-player/TrayPlayer.svelte';
import type { TrayState } from '../../src/shared/tray';
import type { TrayPlayerCommand } from '../../src/shared/tray-player';

function playing(): TrayState {
  return {
    hasPlayer: true,
    playbackState: 'playing',
    currentTrack: { id: 't1', title: '夜航', artist: 'Kino' },
    items: [],
  };
}

function install(state: TrayState) {
  const commands: TrayPlayerCommand[] = [];
  let listener: ((next: TrayState) => void) | undefined;
  const bridge = {
    getState: async () => state,
    command: async (command: TrayPlayerCommand) => {
      commands.push(command);
    },
    onState(next: (value: TrayState) => void) {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  };
  window.kemTrayPlayer = bridge;
  return {
    commands,
    emit(next: TrayState) {
      listener?.(next);
    },
  };
}

afterEach(() => {
  // @ts-expect-error the preload bridge only exists in the tray window.
  delete window.kemTrayPlayer;
});

describe('tray player', () => {
  it('renders one transport row and forwards stable commands', async () => {
    const bridge = install(playing());
    render(TrayPlayer);

    const toggle = await screen.findByRole('button', { name: '暂停' });
    const previous = screen.getByRole('button', { name: '上一首' });
    const next = screen.getByRole('button', { name: '下一首' });
    expect((previous as HTMLButtonElement).disabled).toBe(false);
    expect((toggle as HTMLButtonElement).disabled).toBe(false);
    expect((next as HTMLButtonElement).disabled).toBe(false);

    await fireEvent.click(previous);
    await fireEvent.click(toggle);
    await fireEvent.click(next);
    expect(bridge.commands).toEqual(['previous', 'play-pause', 'next']);
  });

  it('follows pushed state and disables transport without a track', async () => {
    const bridge = install(playing());
    render(TrayPlayer);
    await screen.findByRole('button', { name: '暂停' });

    bridge.emit({
      hasPlayer: true,
      playbackState: 'paused',
      currentTrack: { id: 't1', title: '夜航' },
      items: [],
    });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '播放' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );

    bridge.emit({
      hasPlayer: true,
      playbackState: 'stopped',
      currentTrack: null,
      items: [],
    });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: '播放' }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
  });
});
