import { Menu, Tray, nativeImage } from 'electron';
import {
  emptyTrayState,
  trayItemCommand,
  type TrayMessage,
  type TrayState,
} from '../shared/tray';
import { buildTrayMenu, buildTrayTooltip } from './tray-menu';

export interface TrayControllerOptions {
  /** Bring the existing main window back, or create it after the app closed. */
  showWindow(): void;
  /** Show or hide the custom playback window owned by Main. */
  togglePlayerWindow(): void;
  /** Deliver a built-in or contributed item command to the Renderer. */
  sendCommand(command: TrayMessage): void;
  /** Mirror the validated state into the custom playback window. */
  onStateChange?(state: TrayState): void;
  /** Focus the main window and navigate it to the built-in settings page. */
  openSettings(): void;
  /** Use the existing app.quit() lifecycle, never process.exit(). */
  quit(): void;
  /** Test seam; defaults to the real platform. */
  platform?: NodeJS.Platform;
}

export interface TrayController {
  /** Create the single tray instance. Safe to call more than once. */
  initialize(): void;
  setState(state: TrayState): void;
  /** The latest validated state, used by the custom playback window. */
  getState(): TrayState;
  /** The owning document is gone; show the empty state until it reconnects. */
  reset(): void;
  destroy(): void;
}

/**
 * Owns the only Electron Tray in KEM.
 *
 * Plugins never reach this module: the Renderer reports serializable state and
 * receives stable command ids through the preload bridge. Menu rebuilding is
 * coalesced per task; Windows and Linux get an attached menu, while macOS pops
 * the same native menu on right-click so left-click can open the player window.
 */
export function createTrayController(
  options: TrayControllerOptions,
): TrayController {
  const platform = options.platform ?? process.platform;
  let tray: Tray | undefined;
  let menu: Menu | undefined;
  let state = emptyTrayState();
  let serialized = JSON.stringify(state);
  let menuRevision = 0;
  let scheduled = false;
  let destroyed = false;

  function rebuild() {
    if (!tray || destroyed) return;
    const revision = menuRevision;
    const send = (command: TrayMessage) => {
      if (!destroyed && revision === menuRevision) options.sendCommand(command);
    };
    menu = Menu.buildFromTemplate(
      buildTrayMenu(state, {
        showWindow: () => options.showWindow(),
        item: (id) => send(trayItemCommand(id)),
        settings: () => options.openSettings(),
        quit: () => options.quit(),
      }),
    );
    // macOS opens an attached menu on any click, which would block the player
    // window; right-click pops the same native menu explicitly instead.
    if (platform !== 'darwin') tray.setContextMenu(menu);
    tray.setToolTip(buildTrayTooltip(state));
  }

  function scheduleRebuild() {
    if (scheduled || destroyed) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      rebuild();
    });
  }

  function apply(next: TrayState) {
    const value = JSON.stringify(next);
    if (value === serialized) return;
    serialized = value;
    state = next;
    menuRevision++;
    options.onStateChange?.(state);
    scheduleRebuild();
  }

  return {
    initialize() {
      if (tray || destroyed) return;
      tray = new Tray(createTrayImage());
      rebuild();
      // Left click toggles the custom playback window. Linux may show the
      // attached context menu first, but the window still opens.
      tray.on('click', () => options.togglePlayerWindow());
      if (platform === 'darwin')
        tray.on('right-click', () => {
          if (menu) tray?.popUpContextMenu(menu);
        });
    },
    setState: apply,
    getState: () => state,
    reset() {
      apply(emptyTrayState());
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      tray?.destroy();
      tray = undefined;
      menu = undefined;
    },
  };
}

function createTrayImage() {
  const template = process.platform === 'darwin';
  const image = nativeImage.createFromBitmap(paintTrayBitmap(16, template), {
    width: 16,
    height: 16,
  });
  image.addRepresentation({
    scaleFactor: 2,
    width: 32,
    height: 32,
    buffer: paintTrayBitmap(32, template),
  });
  // Template images let macOS adapt the monochrome glyph to light and dark
  // menu bars; the solid tile is kept for Windows and Linux.
  if (template) image.setTemplateImage(true);
  return image;
}

/** A 16-unit K tile, scaled for the requested bitmap size. */
function paintTrayBitmap(size: number, template: boolean) {
  const bitmap = Buffer.alloc(size * size * 4);
  const scale = size / 16;
  if (!template) {
    for (let y = 1 * scale; y < 15 * scale; y++) {
      for (let x = 1 * scale; x < 15 * scale; x++)
        setPixel(bitmap, size, x, y, 0xff255544);
    }
  }
  const foreground = template ? 0xff000000 : 0xffffffff;
  const thickness = Math.max(1, Math.round(scale));
  const left = 4 * scale;
  const top = Math.round(2 * scale);
  const bottom = Math.round(14 * scale) - 1;
  const center = Math.round(size / 2);
  const right = Math.round(12 * scale);
  for (let x = left; x < left + thickness; x++)
    for (let y = top; y <= bottom; y++)
      setPixel(bitmap, size, x, y, foreground);
  drawLine(
    bitmap,
    size,
    left + thickness,
    center,
    right,
    top,
    thickness,
    foreground,
  );
  drawLine(
    bitmap,
    size,
    left + thickness,
    center,
    right,
    bottom,
    thickness,
    foreground,
  );
  return bitmap;
}

function drawLine(
  bitmap: Buffer,
  size: number,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  thickness: number,
  color: number,
) {
  const dx = Math.abs(x1 - x0);
  const dy = -Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let error = dx + dy;
  for (;;) {
    for (let oy = 0; oy < thickness; oy++)
      for (let ox = 0; ox < thickness; ox++)
        setPixel(bitmap, size, x0 + ox, y0 + oy, color);
    if (x0 === x1 && y0 === y1) break;
    const doubled = 2 * error;
    if (doubled >= dy) {
      error += dy;
      x0 += sx;
    }
    if (doubled <= dx) {
      error += dx;
      y0 += sy;
    }
  }
}

function setPixel(
  bitmap: Buffer,
  size: number,
  x: number,
  y: number,
  color: number,
) {
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  bitmap.writeUInt32LE(color, (y * size + x) * 4);
}
