import type { CaptionAction } from '../../packages/client-api/index.ts';
import type { CaptionValue } from './caption.ts';
import type { TrayState } from './tray.ts';
import type { TrayPlayerCommand } from './tray-player.ts';

/** Channels shared by Main, the preload and the caption overlay page. */
export const CAPTION_OVERLAY_CHANNELS = {
  getInit: 'kem:caption:get-init',
  content: 'kem:caption:content',
  locked: 'kem:caption:locked',
  state: 'kem:caption:state',
  command: 'kem:caption:command',
  action: 'kem:caption:action',
  setLocked: 'kem:caption:set-locked',
  setInteractive: 'kem:caption:set-interactive',
  setExpanded: 'kem:caption:set-expanded',
  dragStart: 'kem:caption:drag-start',
  dragMove: 'kem:caption:drag-move',
  dragEnd: 'kem:caption:drag-end',
} as const;

export interface CaptionInit {
  content: CaptionValue;
  locked: boolean;
  playback: TrayState;
}

/** Minimal preload surface exposed only to the caption overlay window. */
export interface CaptionOverlayBridge {
  getInit(): Promise<CaptionInit>;
  onContent(listener: (content: CaptionValue) => void): () => void;
  onLocked(listener: (locked: boolean) => void): () => void;
  onState(listener: (state: TrayState) => void): () => void;
  command(command: TrayPlayerCommand): Promise<void>;
  action(action: CaptionAction): Promise<void>;
  setLocked(locked: boolean): Promise<void>;
  setInteractive(interactive: boolean): Promise<void>;
  setExpanded(expanded: boolean): Promise<void>;
  dragStart(): void;
  dragMove(): void;
  dragEnd(): void;
}
