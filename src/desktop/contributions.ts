import type { WebContents, WebFrameMain } from 'electron';
import { randomUUID } from 'node:crypto';
import type { CaptionAction } from '../../packages/client-api/index.ts';
import {
  createCaptionWindow,
  type CaptionWindowHandle,
} from './caption-window.ts';
import type { CaptionInit } from '../shared/caption-overlay.ts';
import { normalizeCaption, normalizeCaptionAction } from '../shared/caption.ts';
import { emptyTrayState, type TrayState } from '../shared/tray.ts';

interface Scope {
  owner: WebContents;
  overlay?: CaptionWindowHandle;
  locked: boolean;
  left?: number;
  bottom?: number;
}

/** IPC surface of one live caption overlay window. */
export interface CaptionTarget {
  init(): CaptionInit;
  action(value: unknown): void;
  locked(value: unknown): void;
  interactive(value: unknown): void;
  expanded(value: unknown): void;
  dragStart(): void;
  dragMove(): void;
  dragEnd(): void;
}

export interface ContributionsOptions {
  /** Renderer page built from caption.html. */
  page: string;
  preload: string;
  isPage(url: string): boolean;
  /** Deliver a preference or close request back to the owning document. */
  sendAction(owner: WebContents, key: string, action: CaptionAction): void;
}

const MAX_SCOPES_PER_OWNER = 32;

/** Own caption overlays and their handles for an active desktop document. */
export function createContributions(options: ContributionsOptions) {
  const scopes = new Map<string, Scope>();
  let playback = emptyTrayState();

  function get(owner: WebContents, key: unknown) {
    if (typeof key !== 'string' || key.length !== 36)
      throw new Error('Invalid desktop scope');
    const scope = scopes.get(key);
    if (!scope || scope.owner !== owner)
      throw new Error('Inactive desktop scope');
    return { key, scope };
  }

  function remember(scope: Scope) {
    const overlay = scope.overlay;
    if (!overlay) return;
    scope.left = overlay.getLeft() ?? scope.left;
    scope.bottom = overlay.getBottom() ?? scope.bottom;
  }

  function remove(key: string, scope: Scope) {
    scopes.delete(key);
    remember(scope);
    const overlay = scope.overlay;
    scope.overlay = undefined;
    overlay?.destroy();
  }

  function open(owner: WebContents) {
    let count = 0;
    for (const scope of scopes.values()) if (scope.owner === owner) count++;
    if (count >= MAX_SCOPES_PER_OWNER)
      throw new Error('Too many desktop scopes');
    const key = randomUUID();
    scopes.set(key, { owner, locked: false });
    return key;
  }

  function caption(owner: WebContents, key: unknown, value: unknown) {
    const { scope } = get(owner, key);
    const content = normalizeCaption(value);
    if (content === null) {
      remember(scope);
      const overlay = scope.overlay;
      scope.overlay = undefined;
      overlay?.destroy();
      return;
    }
    if (scope.overlay) {
      scope.overlay.content(content);
      return scope.overlay.ready;
    }
    const handle = createCaptionWindow({
      page: options.page,
      preload: options.preload,
      isPage: options.isPage,
      content,
      playback,
      locked: scope.locked,
      owner,
      onClosed() {
        if (scope.overlay === handle) {
          remember(scope);
          scope.overlay = undefined;
        }
      },
    });
    scope.overlay = handle;
    return handle.ready;
  }

  return {
    open,
    caption,
    close(owner: WebContents, value: unknown) {
      const { key, scope } = get(owner, value);
      remove(key, scope);
    },
    release(owner: WebContents) {
      for (const [key, scope] of scopes)
        if (scope.owner === owner) remove(key, scope);
    },
    /** Mirror the same validated tray state the native menu consumes. */
    setPlayback(state: TrayState) {
      playback = state;
      for (const scope of scopes.values()) scope.overlay?.playback(state);
    },
    /** Resolve the overlay that owns one authenticated IPC sender. */
    target(
      sender: WebContents,
      frame: WebFrameMain,
    ): CaptionTarget | undefined {
      for (const [key, scope] of scopes) {
        const overlay = scope.overlay;
        if (!overlay?.matches(sender, frame)) continue;
        const current = () => (scope.overlay === overlay ? overlay : undefined);
        return {
          init: () => overlay.init(),
          action(value) {
            if (!current()) throw new Error('Inactive desktop scope');
            options.sendAction(scope.owner, key, normalizeCaptionAction(value));
          },
          locked(value) {
            if (!current()) throw new Error('Inactive desktop scope');
            if (typeof value !== 'boolean')
              throw new Error('Invalid lock state');
            scope.locked = value;
            overlay.locked(value);
          },
          interactive(value) {
            if (!current()) throw new Error('Inactive desktop scope');
            if (typeof value !== 'boolean')
              throw new Error('Invalid interactive state');
            overlay.interactive(value);
          },
          expanded(value) {
            if (!current()) throw new Error('Inactive desktop scope');
            if (typeof value !== 'boolean')
              throw new Error('Invalid expanded state');
            overlay.expanded(value);
          },
          dragStart() {
            if (!current()) return;
            overlay.dragStart();
          },
          dragMove() {
            if (!current()) return;
            overlay.dragMove();
          },
          dragEnd() {
            if (!current()) return;
            overlay.dragEnd();
          },
        };
      }
      return undefined;
    },
  };
}
