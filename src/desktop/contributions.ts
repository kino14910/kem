import {
  BrowserWindow,
  Menu,
  Tray,
  nativeImage,
  screen,
  type WebContents,
} from 'electron';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { validateMenu, type TrayAction } from '../shared/contributions';

interface Scope {
  owner: WebContents;
  items: TrayAction[];
  overlay?: BrowserWindow;
  caption?: string;
}

function trayIcon() {
  // 16px high-contrast K on a solid tile (Electron takes BGRA pixels).
  const bitmap = Buffer.alloc(16 * 16 * 4);
  for (let y = 1; y < 15; y++) {
    for (let x = 1; x < 15; x++) {
      const stroke =
        x === 4 || (x >= 5 && x <= 11 && Math.abs(y - 8) === x - 5);
      bitmap.writeUInt32LE(stroke ? 0xffffffff : 0xff255544, (y * 16 + x) * 4);
    }
  }
  return nativeImage.createFromBitmap(bitmap, { width: 16, height: 16 });
}

const captionPage =
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><style>body{margin:0;display:grid;height:100vh;place-items:center;font: bold 30px system-ui;color:white;text-align:center;text-shadow:0 1px 4px black,-1px -1px 3px black;overflow:hidden}</style><body></body>`,
  );

export function createContributions() {
  const scopes = new Map<string, Scope>();
  let tray: Tray | undefined;
  function rebuild() {
    const template = [...scopes].flatMap(([key, scope]) =>
      scope.items.map(({ id, label, enabled }) => ({
        label,
        enabled,
        click() {
          if (scopes.get(key) === scope && !scope.owner.isDestroyed())
            scope.owner.send('kem:action', key, id);
        },
      })),
    );
    if (!template.length) {
      tray?.destroy();
      tray = undefined;
      return;
    }
    tray ??= new Tray(trayIcon());
    tray.setToolTip('KEM');
    tray.setContextMenu(Menu.buildFromTemplate(template));
  }
  function get(owner: WebContents, key: string) {
    const scope = scopes.get(key);
    if (!scope || scope.owner !== owner)
      throw new Error('Inactive desktop scope');
    return scope;
  }
  function remove(key: string, scope: Scope) {
    scopes.delete(key);
    scope.overlay?.destroy();
  }
  return {
    open(owner: WebContents) {
      const key = randomUUID();
      scopes.set(key, { owner, items: [] });
      return key;
    },
    menu(owner: WebContents, key: string, items: unknown) {
      get(owner, key).items = validateMenu(items);
      rebuild();
    },
    caption(owner: WebContents, key: string, text: unknown) {
      const scope = get(owner, key);
      if (text === null) {
        scope.overlay?.destroy();
        return;
      }
      if (typeof text !== 'string' || text.length > 2048)
        throw new Error('Invalid caption');
      scope.caption = text;
      if (scope.overlay) {
        scope.overlay.webContents.send('kem:caption', text);
        return;
      }
      const parent = BrowserWindow.fromWebContents(owner);
      const { workArea } = parent
        ? screen.getDisplayMatching(parent.getBounds())
        : screen.getPrimaryDisplay();
      const width = Math.min(workArea.width, 900);
      const win = (scope.overlay = new BrowserWindow({
        width,
        height: 96,
        x: workArea.x + Math.floor((workArea.width - width) / 2),
        y: workArea.y + workArea.height - 130,
        transparent: true,
        frame: false,
        alwaysOnTop: true,
        focusable: false,
        skipTaskbar: true,
        show: false,
        webPreferences: {
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          preload: path.join(__dirname, 'preload.cjs'),
          additionalArguments: ['--kem-caption'],
        },
      }));
      win.setIgnoreMouseEvents(true);
      win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      win.webContents.on('will-navigate', (event) => event.preventDefault());
      win.once('closed', () => {
        if (scope.overlay === win) scope.overlay = undefined;
      });
      win.webContents.once('did-finish-load', () => {
        win.webContents.send('kem:caption', scope.caption);
        win.showInactive();
      });
      void win.loadURL(captionPage).catch((error) => {
        if (!win.isDestroyed()) {
          win.destroy();
          console.error(error);
        }
      });
    },
    close(owner: WebContents, key: string) {
      remove(key, get(owner, key));
      rebuild();
    },
    release(owner: WebContents) {
      for (const [key, scope] of scopes)
        if (scope.owner === owner) remove(key, scope);
      rebuild();
    },
  };
}
