import { BrowserWindow, screen } from 'electron';
import { emptyTrayState, type TrayState } from '../shared/tray.ts';
import { TRAY_PLAYER_CHANNELS } from '../shared/tray-player.ts';

export interface TrayPlayerWindowOptions {
  /** Renderer page built from tray-player.html. */
  page: string;
  /** Shared preload; the tray player variant is selected by its argument. */
  preload: string;
  isPage(url: string): boolean;
  width?: number;
  height?: number;
}

export interface TrayPlayerWindowController {
  /** Show the player window, or hide it when already visible. */
  toggle(): void;
  /** Hide without destroying; the next toggle reuses the same document. */
  hide(): void;
  /** Push the same projected state the native tray menu consumes. */
  setState(state: TrayState): void;
  /** Main uses this to authenticate IPC senders. */
  getWindow(): BrowserWindow | undefined;
  destroy(): void;
}

const DEFAULT_WIDTH = 176;
const DEFAULT_HEIGHT = 72;
const GAP = 8;
/** Give the tray click a chance to win over the blur it causes first. */
const HIDE_DELAY = 120;

/**
 * Own the floating playback window triggered from the native tray icon.
 *
 * State only flows Main -> here, and commands are forwarded by Main through the
 * existing tray command channel, so the player service stays the single owner
 * of playback. The window is created lazily and hidden rather than closed so
 * repeated tray clicks stay cheap.
 */
export function createTrayPlayerWindow(
  options: TrayPlayerWindowOptions,
): TrayPlayerWindowController {
  let win: BrowserWindow | undefined;
  let state = emptyTrayState();
  let hideTimer: NodeJS.Timeout | undefined;
  let pendingShow = false;
  let destroyed = false;

  function clearHideTimer() {
    if (hideTimer) {
      clearTimeout(hideTimer);
      hideTimer = undefined;
    }
  }

  function hide() {
    clearHideTimer();
    pendingShow = false;
    if (win && !win.isDestroyed() && win.isVisible()) win.hide();
  }

  function scheduleHide() {
    if (!win || win.isDestroyed()) return;
    clearHideTimer();
    hideTimer = setTimeout(() => {
      hideTimer = undefined;
      hide();
    }, HIDE_DELAY);
  }

  function place(target: BrowserWindow) {
    const cursor = screen.getCursorScreenPoint();
    const { workArea } = screen.getDisplayNearestPoint(cursor);
    const [width, height] = target.getSize();
    const below = cursor.y < workArea.y + workArea.height / 2;
    const x = Math.min(
      Math.max(Math.round(cursor.x - width / 2), workArea.x + GAP),
      workArea.x + workArea.width - width - GAP,
    );
    const y = Math.min(
      Math.max(
        below ? cursor.y + GAP : cursor.y - height - GAP,
        workArea.y + GAP,
      ),
      workArea.y + workArea.height - height - GAP,
    );
    target.setPosition(x, y, false);
  }

  function create() {
    const width = options.width ?? DEFAULT_WIDTH;
    const height = options.height ?? DEFAULT_HEIGHT;
    const target = new BrowserWindow({
      width,
      height,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: true,
      webPreferences: {
        preload: options.preload,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        nodeIntegrationInSubFrames: false,
        webviewTag: false,
        additionalArguments: ['--kem-tray-player'],
      },
    });
    win = target;
    target.setAlwaysOnTop(true, 'pop-up-menu');
    target.setMenuBarVisibility(false);

    const contents = target.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const guardNavigation = (
      event: Electron.WebContentsWillFrameNavigateEventParams & Electron.Event,
    ) => {
      if (!event.isMainFrame || !options.isPage(event.url))
        event.preventDefault();
    };
    contents.on('will-frame-navigate', guardNavigation);
    contents.on('will-redirect', guardNavigation);
    contents.on('render-process-gone', () => {
      if (!target.isDestroyed()) target.destroy();
    });
    contents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') {
        event.preventDefault();
        hide();
      }
    });
    contents.on('did-finish-load', () => {
      if (target.isDestroyed()) return;
      contents.send(TRAY_PLAYER_CHANNELS.state, state);
      if (!pendingShow) return;
      pendingShow = false;
      target.show();
      target.focus();
    });

    target.on('blur', scheduleHide);
    target.on('focus', clearHideTimer);
    target.on('hide', clearHideTimer);
    target.on('close', (event) => {
      if (destroyed) return;
      event.preventDefault();
      hide();
    });
    target.once('closed', () => {
      clearHideTimer();
      if (win === target) win = undefined;
      pendingShow = false;
    });

    void target.loadURL(options.page).catch((error) => {
      if (target.isDestroyed()) return;
      console.warn('无法加载托盘播放窗口', error);
      target.destroy();
    });
    return target;
  }

  function show() {
    if (destroyed) return;
    const target = win && !win.isDestroyed() ? win : create();
    clearHideTimer();
    place(target);
    pendingShow = true;
    if (target.webContents.isLoadingMainFrame()) return;
    pendingShow = false;
    target.show();
    target.focus();
  }

  return {
    toggle() {
      if (destroyed) return;
      if (pendingShow) {
        hide();
        return;
      }
      if (win && !win.isDestroyed() && win.isVisible()) hide();
      else show();
    },
    hide,
    setState(next) {
      state = next;
      if (win && !win.isDestroyed())
        win.webContents.send(TRAY_PLAYER_CHANNELS.state, next);
    },
    getWindow() {
      return win && !win.isDestroyed() ? win : undefined;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      clearHideTimer();
      pendingShow = false;
      const target = win;
      win = undefined;
      if (target && !target.isDestroyed()) target.destroy();
    },
  };
}
