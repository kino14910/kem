import type { TrayState } from './tray.ts';

/** Transport commands accepted from the custom tray player window. */
export const TRAY_PLAYER_COMMANDS = ['previous', 'play-pause', 'next'] as const;

export type TrayPlayerCommand = (typeof TRAY_PLAYER_COMMANDS)[number];

/** Shared channel names; only the tray player window and Main use them. */
export const TRAY_PLAYER_CHANNELS = {
  getState: 'kem:tray-player:get-state',
  command: 'kem:tray-player:command',
  state: 'kem:tray-player:state',
} as const;

export function isTrayPlayerCommand(
  value: unknown,
): value is TrayPlayerCommand {
  return (
    typeof value === 'string' &&
    (TRAY_PLAYER_COMMANDS as readonly string[]).includes(value)
  );
}

/** Mirrors the availability rule used by the native transport rows. */
export function canControlTrayPlayer(state: TrayState): boolean {
  return state.hasPlayer && state.currentTrack !== null;
}

/** Minimal preload surface exposed only to the tray player window. */
export interface TrayPlayerBridge {
  getState(): Promise<TrayState>;
  command(command: TrayPlayerCommand): Promise<void>;
  onState(listener: (state: TrayState) => void): () => void;
}
