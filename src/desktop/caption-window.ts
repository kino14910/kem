import {
  BrowserWindow,
  screen,
  type WebContents,
  type WebFrameMain,
} from 'electron';
import {
  CAPTION_OVERLAY_CHANNELS,
  type CaptionInit,
} from '../shared/caption-overlay.ts';
import { captionWindowHeight, type CaptionValue } from '../shared/caption.ts';
import type { TrayState } from '../shared/tray.ts';

export interface CaptionWindowOptions {
  /** Renderer page built from caption.html. */
  page: string;
  preload: string;
  isPage(url: string): boolean;
  content: CaptionValue;
  playback: TrayState;
  locked: boolean;
  /** Bottom edge to restore, in screen coordinates; undefined centers it. */
  bottom?: number;
  /** Horizontal position to restore; undefined centers it. */
  left?: number;
  /** Owner window, used to pick the initial display. */
  owner: WebContents;
  /** Raised when the window disappears without an explicit destroy. */
  onClosed(): void;
}

export interface CaptionWindowHandle {
  /** Resolves once the page can receive content. */
  ready: Promise<void>;
  matches(sender: WebContents, frame: WebFrameMain): boolean;
  init(): CaptionInit;
  content(value: CaptionValue): void;
  playback(state: TrayState): void;
  locked(value: boolean): void;
  getLocked(): boolean;
  interactive(value: boolean): void;
  expanded(value: boolean): void;
  dragStart(): void;
  dragMove(): void;
  dragEnd(): void;
  /** Bottom edge of the overlay, used to restore the window on recreation. */
  getBottom(): number | undefined;
  getLeft(): number | undefined;
  destroy(): void;
}

const MAX_WIDTH = 900;
/** Transparent margin kept between the overlay and the work-area bottom edge. */
const CAPTION_BOTTOM_GAP = 34;
const LOAD_TIMEOUT_MS = 5_000;

function clamp(value: number, min: number, max: number) {
  if (max < min) return min;
  return Math.min(Math.max(value, min), max);
}

/**
 * Own one caption overlay window and its interactive chrome.
 *
 * The window stays click-through until the pointer enters, so the
 * always-on-top rectangle never steals clicks from the desktop. Playback state
 * is mirrored from the tray projection and commands go back through Main, which
 * keeps the player service as the single owner of playback.
 */
export function createCaptionWindow(
  options: CaptionWindowOptions,
): CaptionWindowHandle {
  let content = options.content;
  let playback = options.playback;
  let locked = options.locked;
  let expanded = false;
  let interactive = false;
  let ready = false;
  let destroyed = false;
  let closing = false;
  let dragging = false;
  let dragCursor = { x: 0, y: 0 };
  let dragBounds = { x: 0, y: 0 };

  const parent = BrowserWindow.fromWebContents(options.owner);
  const { workArea } = parent
    ? screen.getDisplayMatching(parent.getBounds())
    : screen.getPrimaryDisplay();
  const width = Math.min(workArea.width, MAX_WIDTH);
  const height = captionWindowHeight(content, expanded);
  const x = clamp(
    options.left ?? workArea.x + Math.floor((workArea.width - width) / 2),
    workArea.x,
    workArea.x + workArea.width - width,
  );
  const y = clamp(
    (options.bottom ?? workArea.y + workArea.height - CAPTION_BOTTOM_GAP) -
      height,
    workArea.y,
    workArea.y + workArea.height - height,
  );
  let left: number | undefined = x;
  let bottom: number | undefined = y + height;

  const win = new BrowserWindow({
    width,
    height,
    x,
    y,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    alwaysOnTop: true,
    focusable: false,
    resizable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      disableDialogs: true,
      preload: options.preload,
      additionalArguments: ['--kem-caption'],
    },
  });
  win.setIgnoreMouseEvents(true, { forward: true });

  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  const guardNavigation = (
    event: Electron.WebContentsWillFrameNavigateEventParams & Electron.Event,
  ) => {
    if (!event.isMainFrame || !options.isPage(event.url))
      event.preventDefault();
  };
  contents.on('will-frame-navigate', guardNavigation);
  contents.on('will-redirect', guardNavigation);
  contents.once('render-process-gone', () => {
    if (!win.isDestroyed()) win.destroy();
  });

  function send(channel: string, value: unknown) {
    if (!ready || destroyed || win.isDestroyed()) return;
    contents.send(channel, value);
  }

  function applyHeight() {
    if (destroyed || win.isDestroyed()) return;
    const bounds = win.getBounds();
    const next = captionWindowHeight(content, expanded);
    if (bounds.height === next) return;
    // Keep the lyrics' bottom edge fixed while the controls or popover appear.
    const edge = bounds.y + bounds.height;
    const { workArea } = screen.getDisplayMatching(bounds);
    const y = clamp(
      edge - next,
      workArea.y,
      workArea.y + workArea.height - next,
    );
    win.setBounds({ ...bounds, height: next, y });
    left = bounds.x;
    bottom = y + next;
  }

  const load = new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve();
    };
    const timer = setTimeout(
      () => finish(new Error('桌面浮窗加载超时')),
      LOAD_TIMEOUT_MS,
    );
    contents.once('did-finish-load', () => {
      if (win.isDestroyed()) {
        finish(closing ? undefined : new Error('桌面浮窗已关闭'));
        return;
      }
      ready = true;
      win.showInactive();
      finish();
    });
    contents.once('did-fail-load', (_event, code, description) => {
      finish(
        closing
          ? undefined
          : new Error(`桌面浮窗加载失败 (${code}) ${description}`),
      );
    });
    win.once('closed', () => {
      finish(closing ? undefined : new Error('桌面浮窗已关闭'));
    });
  }).catch((error: unknown) => {
    if (!win.isDestroyed()) win.destroy();
    throw error;
  });
  void load.catch(() => {});

  win.once('closed', () => {
    if (destroyed) return;
    destroyed = true;
    ready = false;
    dragging = false;
    options.onClosed();
  });

  void win.loadURL(options.page).catch((error) => {
    if (!win.isDestroyed()) win.destroy();
    console.warn('无法加载桌面浮窗', error);
  });

  return {
    ready: load,
    matches(sender, frame) {
      return (
        !win.isDestroyed() &&
        sender === contents &&
        frame === contents.mainFrame
      );
    },
    init() {
      return { content, locked, playback };
    },
    content(next) {
      content = next;
      applyHeight();
      send(CAPTION_OVERLAY_CHANNELS.content, next);
    },
    playback(state) {
      playback = state;
      send(CAPTION_OVERLAY_CHANNELS.state, state);
    },
    locked(value) {
      if (value === locked) return;
      locked = value;
      if (locked) dragging = false;
      send(CAPTION_OVERLAY_CHANNELS.locked, locked);
    },
    getLocked: () => locked,
    interactive(value) {
      if (value === interactive || destroyed || win.isDestroyed()) return;
      interactive = value;
      win.setIgnoreMouseEvents(!value, value ? undefined : { forward: true });
    },
    expanded(value) {
      if (value === expanded) return;
      expanded = value;
      applyHeight();
    },
    dragStart() {
      if (locked || destroyed || win.isDestroyed()) return;
      dragging = true;
      dragCursor = screen.getCursorScreenPoint();
      const bounds = win.getBounds();
      dragBounds = { x: bounds.x, y: bounds.y };
    },
    dragMove() {
      if (!dragging || locked || destroyed || win.isDestroyed()) return;
      const cursor = screen.getCursorScreenPoint();
      const bounds = win.getBounds();
      const { workArea } = screen.getDisplayNearestPoint(cursor);
      const nextX = clamp(
        dragBounds.x + cursor.x - dragCursor.x,
        workArea.x,
        workArea.x + workArea.width - bounds.width,
      );
      const nextY = clamp(
        dragBounds.y + cursor.y - dragCursor.y,
        workArea.y,
        workArea.y + workArea.height - bounds.height,
      );
      win.setPosition(nextX, nextY, false);
      left = nextX;
      bottom = nextY + bounds.height;
    },
    dragEnd() {
      dragging = false;
    },
    getBottom: () => bottom,
    getLeft: () => left,
    destroy() {
      if (destroyed) return;
      closing = true;
      destroyed = true;
      ready = false;
      dragging = false;
      if (!win.isDestroyed()) win.destroy();
    },
  };
}
