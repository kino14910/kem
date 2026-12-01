import {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  session,
  shell,
  type IpcMainInvokeEvent,
  type WebContents,
  type WebFrameMain,
} from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { lstat } from 'node:fs/promises';
import type { DesktopFileActionResult } from '../packages/client-api/index.ts';
import { pathToFileURL } from 'node:url';
import { createProxyService } from './desktop/proxy';
import started from 'electron-squirrel-startup';
import type { Connection } from './shared/protocol';
import type { TrayMessage } from './shared/tray';
import { validateTrayState } from './shared/tray';
import {
  TRAY_PLAYER_CHANNELS,
  isTrayPlayerCommand,
} from './shared/tray-player';
import type { DevPluginSettings } from './shared/desktop';
import { parseDevPluginDirectories, readDevPlugin } from './host/dev-plugin';
import { createContributions } from './desktop/contributions';
import { CAPTION_OVERLAY_CHANNELS } from './shared/caption-overlay';
import { createTrayController } from './desktop/tray';
import { createTrayPlayerWindow } from './desktop/tray-window';
import { createGlobalShortcutRegistrar } from './desktop/shortcuts';
import { shortcutPlatform } from './shared/shortcuts';
import {
  isDesktopPage,
  validateConnection,
  validateDevDirectories,
  validateFilePath,
  validateFilePaths,
} from './desktop/boundary';

// Wayland sessions route global shortcuts through the XDG portal.
if (process.platform === 'linux')
  app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal');

const page =
  MAIN_WINDOW_VITE_DEV_SERVER_URL ||
  pathToFileURL(
    path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
  ).href;
const trayPlayerPage = MAIN_WINDOW_VITE_DEV_SERVER_URL
  ? new URL('tray-player.html', MAIN_WINDOW_VITE_DEV_SERVER_URL + '/').href
  : pathToFileURL(
      path.join(
        __dirname,
        `../renderer/${MAIN_WINDOW_VITE_NAME}/tray-player.html`,
      ),
    ).href;
const captionPage = MAIN_WINDOW_VITE_DEV_SERVER_URL
  ? new URL('caption.html', MAIN_WINDOW_VITE_DEV_SERVER_URL + '/').href
  : pathToFileURL(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/caption.html`),
    ).href;
const contributions = createContributions({
  page: captionPage,
  preload: path.join(__dirname, 'preload.cjs'),
  isPage: (url) => isDesktopPage(captionPage, url),
  sendAction(owner, key, action) {
    if (quitting) return;
    const document = desktopDocument;
    if (!document || document.owner !== owner || !isCurrentDocument(document))
      return;
    document.frame.send('kem:caption:action', key, action);
  },
});
const trayPlayerWindow = createTrayPlayerWindow({
  page: trayPlayerPage,
  preload: path.join(__dirname, 'preload.cjs'),
  isPage: (url) => isDesktopPage(trayPlayerPage, url),
});
const tray = createTrayController({
  showWindow: () => {
    void showMainWindow().catch((error) =>
      console.warn('无法显示主窗口', error),
    );
  },
  togglePlayerWindow: () => trayPlayerWindow.toggle(),
  onStateChange: (state) => {
    trayPlayerWindow.setState(state);
    contributions.setPlayback(state);
  },
  sendCommand: (command) => {
    sendTrayCommand(command);
  },
  openSettings: openSettingsFromTray,
  quit: () => app.quit(),
});
let mainWindow: BrowserWindow | undefined;
interface DesktopDocument {
  frame: WebFrameMain;
  owner: WebContents;
  trayReady: boolean;
  pendingSettings: boolean;
}
let desktopDocument: DesktopDocument | undefined;
let openingWindow: Promise<void> | undefined;

let child: ChildProcess | undefined;
let stoppingHost: ChildProcess | undefined;
let connection: Connection | undefined;
let quitting = false;
let restarting = false;
let reloading: Promise<void> | undefined;
let settingsService: ReturnType<typeof createProxyService> | undefined;
let globalShortcuts:
  | ReturnType<typeof createGlobalShortcutRegistrar>
  | undefined;
const dumpConfig = process.argv.includes('--dump-config');

function devPluginState(directories: string[]): DevPluginSettings {
  const environment = parseDevPluginDirectories(process.env.KEM_DEV_PLUGIN);
  const effective = directories.length ? directories : environment;
  return {
    directories,
    ...(environment.length ? { environment } : {}),
    ...(effective.length ? { effective } : {}),
  };
}

/** Persist a setting validated by the active Host. */
function savePluginSetting(proc: ChildProcess, key: unknown, value: unknown) {
  if (!settingsService) throw new Error('设置服务不可用');
  return settingsService.setPluginSetting(key, value, () => isActiveHost(proc));
}

function isActiveHost(proc: ChildProcess | undefined): proc is ChildProcess {
  return !!proc && proc === child && proc.connected;
}

function sendHostMessage(proc: ChildProcess, message: object) {
  try {
    proc.send(message, (error) => {
      if (error) console.warn('无法发送 Host 消息', error);
    });
  } catch (error) {
    console.warn('无法发送 Host 消息', error);
  }
}

function sendToHost(proc: ChildProcess | undefined, message: object) {
  if (isActiveHost(proc)) sendHostMessage(proc, message);
}

function notifyHostShortcuts() {
  sendToHost(child, { type: 'shortcuts' });
}

function sendGlobalShortcut(key: string) {
  if (quitting || stoppingHost) return;
  sendToHost(child, { type: 'shortcuts:trigger', key });
}

/** Main owns window focus; the Renderer only chooses which page to show. */
async function showMainWindow() {
  if (quitting) return;
  if (openingWindow) await openingWindow;
  if (quitting) return;
  if (!mainWindow || mainWindow.isDestroyed()) {
    if (!connection) return;
    await createWindow();
  }
  const win = mainWindow;
  if (quitting || !win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function isCurrentDocument(document: DesktopDocument) {
  return (
    desktopDocument === document &&
    !document.owner.isDestroyed() &&
    mainWindow?.webContents === document.owner &&
    document.frame === document.owner.mainFrame &&
    !document.frame.detached &&
    isDesktopPage(page, document.frame.url)
  );
}

function sendTrayCommand(command: TrayMessage) {
  const document = desktopDocument;
  if (quitting || !document || !isCurrentDocument(document)) return;
  if (!document.trayReady) {
    // Settings is the only command worth replaying after a cold window.
    if (command === 'settings') document.pendingSettings = true;
    return;
  }
  document.frame.send('kem:tray:command', command);
}

function releaseDocument(owner: WebContents) {
  contributions.release(owner);
  if (desktopDocument?.owner === owner) {
    desktopDocument = undefined;
    tray.reset();
    trayPlayerWindow.hide();
  }
}

function openSettingsFromTray() {
  void showMainWindow()
    .then(() => sendTrayCommand('settings'))
    .catch((error) => console.warn('无法打开设置页面', error));
}

function createWindow() {
  if (openingWindow) return openingWindow;
  openingWindow = loadWindow().finally(() => {
    openingWindow = undefined;
  });
  return openingWindow;
}

async function loadWindow() {
  const win = new BrowserWindow({
    width: 1040,
    height: 740,
    minWidth: 540,
    minHeight: 480,
    titleBarStyle: 'hidden',
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? { trafficLightPosition: { x: 14, y: 11 } }
      : {
          titleBarOverlay: {
            height: 36,
            color: '#203b32',
            symbolColor: '#f8faf6',
          },
        }),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      safeDialogs: true,
    },
  });
  mainWindow = win;
  const owner = win.webContents;
  const release = () => releaseDocument(owner);
  owner.on('did-navigate', (_event, url) => {
    // A cancelled navigation leaves the previous document and its resources live.
    release();
    if (mainWindow === win && !quitting && isDesktopPage(page, url)) {
      desktopDocument = {
        frame: owner.mainFrame,
        owner,
        trayReady: false,
        pendingSettings: false,
      };
    }
  });
  owner.on('render-process-gone', release);
  owner.once('destroyed', release);
  win.once('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
    // The popup is secondary to the main window and must not keep the app alive.
    trayPlayerWindow.destroy();
  });
  owner.setWindowOpenHandler(() => ({ action: 'deny' }));
  const guardNavigation = (
    event: Electron.WebContentsWillFrameNavigateEventParams & Electron.Event,
  ) => {
    if (!event.isMainFrame || !isDesktopPage(page, event.url))
      event.preventDefault();
  };
  owner.on('will-frame-navigate', guardNavigation);
  owner.on('will-redirect', guardNavigation);
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      event.preventDefault();
      if (!input.isAutoRepeat) win.webContents.toggleDevTools();
    }
  });
  try {
    await win.loadURL(page);
  } catch (error) {
    if (win.isDestroyed()) return;
    win.destroy();
    throw error;
  }
}

async function hostEnv(): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
  if (app.isPackaged) {
    env.KEM_NPM_CLI = path.join(
      process.resourcesPath,
      'npm',
      'bin',
      'npm-cli.js',
    );
  } else {
    delete env.KEM_NPM_CLI;
  }
  let devDirectories = parseDevPluginDirectories(process.env.KEM_DEV_PLUGIN);
  try {
    const saved = await settingsService?.getDevPlugin();
    if (saved?.directories.length) devDirectories = saved.directories;
  } catch (error) {
    console.warn('Could not read the dev plugin setting', error);
  }
  if (devDirectories.length)
    env.KEM_DEV_PLUGIN = devDirectories.join(path.delimiter);
  else delete env.KEM_DEV_PLUGIN;
  return env;
}

async function spawnHost(extra: string[] = []) {
  const env = await hostEnv();
  if (quitting) throw new Error('Application is quitting');
  return fork(
    path.join(__dirname, 'host.mjs'),
    [
      new URL(page).origin,
      path.join(app.getPath('userData'), 'profile.json'),
      ...extra,
    ],
    {
      execPath: process.execPath,
      execArgv: [],
      env,
    },
  );
}

function isRequestId(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function errorMessage(error: unknown) {
  return (error instanceof Error ? error.message : String(error)) || '操作失败';
}

async function startHost() {
  const proc = (child = await spawnHost());
  proc.on('message', (message) => {
    if (typeof message !== 'object' || message === null) return;
    const value = message as {
      type?: unknown;
      key?: unknown;
      value?: unknown;
      requestId?: unknown;
      scope?: unknown;
      accelerator?: unknown;
      items?: unknown;
    };
    if (proc === stoppingHost && value.type === 'shortcuts:apply') {
      // The Host awaits this reply in ShortcutService.close(). Main already
      // released the registrations and must not create new ones during stop.
      if (proc.connected && isRequestId(value.requestId))
        sendHostMessage(proc, {
          type: 'shortcuts:status',
          requestId: value.requestId,
          results: [],
        });
      return;
    }
    if (!isActiveHost(proc)) return;
    if (value.type === 'plugin-setting') {
      const requestId = value.requestId;
      if (!isRequestId(requestId)) return;
      void (async () => {
        try {
          await savePluginSetting(proc, value.key, value.value);
          sendToHost(proc, { type: 'plugin-setting:ack', requestId });
        } catch (error) {
          sendToHost(proc, {
            type: 'plugin-setting:ack',
            requestId,
            error: errorMessage(error),
          });
        }
      })();
      return;
    }
    if (value.type === 'shortcuts:apply') {
      const requestId = value.requestId;
      if (!isRequestId(requestId)) return;
      let results: unknown[] = [];
      try {
        results = globalShortcuts?.apply(value.items) ?? [];
      } catch (error) {
        console.warn('无法更新全局快捷键', error);
      }
      sendToHost(proc, { type: 'shortcuts:status', requestId, results });
      return;
    }
    if (value.type === 'shortcuts:persist') {
      const requestId = value.requestId;
      if (!isRequestId(requestId)) return;
      void (async () => {
        try {
          if (!settingsService) throw new Error('设置服务不可用');
          await settingsService.setShortcutBinding(
            value.key,
            value.scope,
            value.accelerator,
            () => isActiveHost(proc),
          );
          if (isActiveHost(proc)) notifyHostShortcuts();
          sendToHost(proc, { type: 'shortcuts:ack', requestId });
        } catch (error) {
          sendToHost(proc, {
            type: 'shortcuts:ack',
            requestId,
            error: errorMessage(error),
          });
        }
      })();
    }
  });
  return new Promise<Connection>((resolve, reject) => {
    // The Host may send other messages (e.g. the shortcut handshake) before
    // `ready`, so keep listening until the ready frame arrives.
    const awaitReady = (message: unknown) => {
      if (
        isActiveHost(proc) &&
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'ready' &&
        'connection' in message
      ) {
        clearTimeout(timeout);
        proc.off('message', awaitReady);
        try {
          resolve(validateConnection(message.connection));
        } catch (error) {
          reject(error);
          killHost(proc);
        }
      }
    };
    const timeout = setTimeout(() => {
      proc.off('message', awaitReady);
      reject(new Error('Host startup timed out'));
      killHost(proc);
    }, 15000);
    proc.on('message', awaitReady);
    proc.once('error', (error) => {
      clearTimeout(timeout);
      proc.off('message', awaitReady);
      reject(error);
    });
    proc.once('exit', (code) => {
      clearTimeout(timeout);
      proc.off('message', awaitReady);
      if (child === proc) {
        child = undefined;
        globalShortcuts?.release();
        const wasConnected = !!connection;
        connection = undefined;
        if (wasConnected && !quitting && !restarting) {
          dialog.showErrorBox('KEM Host', `Host 已退出 (${code})`);
          app.quit();
        }
      }
      reject(new Error(`Host exited (${code})`));
    });
  });
}

function killHost(proc: ChildProcess) {
  try {
    proc.kill();
  } catch {
    // The process may already be gone.
  }
}

function stopHost(proc: ChildProcess) {
  stoppingHost = proc;
  globalShortcuts?.release();
  return new Promise<void>((resolve, reject) => {
    let failure: Error | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const cleanup = () => {
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      proc.off('exit', onExit);
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
      cleanup();
      const status = signal ?? code;
      if (failure)
        reject(
          new Error(`${failure.message} (Host exit: ${status})`, {
            cause: failure,
          }),
        );
      else if (code !== 0 || signal)
        reject(new Error(`Host shutdown failed (exit: ${status})`));
      else resolve();
    };
    const forceStop = (error: Error) => {
      if (failure) return;
      failure = error;
      killTimer = setTimeout(() => {
        cleanup();
        reject(error);
      }, 2000);
      killHost(proc);
    };
    const timer = setTimeout(() => {
      forceStop(new Error('Host shutdown timed out'));
    }, 3000);
    proc.once('exit', onExit);
    if (proc.exitCode !== null || proc.signalCode !== null) {
      onExit(proc.exitCode, proc.signalCode);
    } else if (proc.connected) {
      const sendFailed = (error: unknown) => {
        if (proc.exitCode === null && proc.signalCode === null)
          forceStop(
            new Error('Could not request Host shutdown', { cause: error }),
          );
      };
      try {
        proc.send('shutdown', (error) => {
          if (error) sendFailed(error);
        });
      } catch (error) {
        sendFailed(error);
      }
    }
  }).finally(() => {
    if (stoppingHost === proc) stoppingHost = undefined;
  });
}

function reloadHost() {
  if (quitting) return Promise.reject(new Error('Application is quitting'));
  if (reloading) return reloading;
  reloading = (async () => {
    restarting = true;
    try {
      const proc = child;
      child = undefined;
      connection = undefined;
      if (proc) {
        try {
          await stopHost(proc);
        } catch (error) {
          if (proc.exitCode === null && proc.signalCode === null) child = proc;
          throw error;
        }
      }
      if (quitting) return;
      const next = await startHost();
      if (quitting) return;
      connection = next;
      const win = mainWindow;
      if (win)
        setImmediate(() => {
          if (!quitting && mainWindow === win && !win.isDestroyed())
            win.webContents.reload();
        });
    } finally {
      restarting = false;
      reloading = undefined;
    }
  })();
  return reloading;
}

async function dumpHost() {
  const proc = await spawnHost(['--dump-config']);
  return new Promise<unknown>((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      callback();
    };
    const timeout = setTimeout(() => {
      finish(() => {
        proc.kill();
        reject(new Error('Host dump timed out'));
      });
    }, 60000);
    proc.once('error', (error) => finish(() => reject(error)));
    proc.once('message', (message) => {
      if (typeof message !== 'object' || message === null) return;
      const value = message as {
        type?: unknown;
        config?: unknown;
        error?: unknown;
      };
      if (value.type === 'dump') finish(() => resolve(value.config));
      else if (value.type === 'dump-error')
        finish(() => reject(new Error(String(value.error))));
    });
    proc.once('exit', (code) => {
      finish(() => reject(new Error(`Host dump exited (${code})`)));
    });
  });
}

const userData = app.commandLine.getSwitchValue('user-data-dir');
if (userData && !started) {
  const directory = path.resolve(userData);
  mkdirSync(directory, { recursive: true });
  app.setPath('userData', directory);
}

if (started || (!dumpConfig && !app.requestSingleInstanceLock())) app.quit();
else {
  function checkSender(event: IpcMainInvokeEvent) {
    const document = desktopDocument;
    if (
      !document ||
      event.sender !== document.owner ||
      event.senderFrame !== document.frame ||
      !isCurrentDocument(document)
    )
      throw new Error('Connection unavailable');
    return document;
  }
  function checkTrayPlayerSender(event: IpcMainInvokeEvent) {
    const win = trayPlayerWindow.getWindow();
    if (
      !win ||
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame
    )
      throw new Error('Connection unavailable');
  }

  function checkCaptionSender(event: {
    sender: WebContents;
    senderFrame: WebFrameMain | null;
  }) {
    if (!event.senderFrame) throw new Error('Connection unavailable');
    const target = contributions.target(event.sender, event.senderFrame);
    if (!target) throw new Error('Connection unavailable');
    return target;
  }

  function fileFailure(
    target: string,
    error: unknown,
  ): DesktopFileActionResult {
    const code =
      typeof error === 'object' && error && 'code' in error
        ? String(error.code)
        : '';
    const message =
      error instanceof Error ? error.message : String(error || '');
    if (code === 'ENOENT')
      return {
        path: target,
        ok: false,
        code: 'NOT_FOUND',
        message,
        missing: true,
      };
    if (code === 'EACCES' || code === 'EPERM')
      return { path: target, ok: false, code: 'PERMISSION_DENIED', message };
    return { path: target, ok: false, code: 'FAILED', message };
  }

  async function regularFile(
    target: string,
  ): Promise<DesktopFileActionResult | null> {
    try {
      const info = await lstat(target);
      if (info.isSymbolicLink() || !info.isFile())
        return {
          path: target,
          ok: false,
          code: 'INVALID_PATH',
          message: 'Not a regular file',
        };
      return null;
    } catch (error) {
      return fileFailure(target, error);
    }
  }

  async function revealFile(target: string): Promise<DesktopFileActionResult> {
    const invalid = await regularFile(target);
    if (invalid) return invalid;
    shell.showItemInFolder(target);
    return { path: target, ok: true };
  }

  async function trashFile(target: string): Promise<DesktopFileActionResult> {
    const invalid = await regularFile(target);
    if (invalid) return invalid;
    try {
      await shell.trashItem(target);
      return { path: target, ok: true };
    } catch (error) {
      return fileFailure(target, error);
    }
  }

  ipcMain.handle('kem:files:reveal', async (event, value: unknown) => {
    checkSender(event);
    return revealFile(validateFilePath(value));
  });
  ipcMain.handle('kem:files:trash', async (event, value: unknown) => {
    checkSender(event);
    const results: DesktopFileActionResult[] = [];
    for (const target of validateFilePaths(value))
      results.push(await trashFile(target));
    return results;
  });
  ipcMain.handle('kem:scope:open', (event) => {
    checkSender(event);
    return contributions.open(event.sender);
  });
  ipcMain.handle('kem:scope:caption', (event, key, text) => {
    checkSender(event);
    return contributions.caption(event.sender, key, text);
  });
  ipcMain.handle('kem:scope:close', (event, key) => {
    checkSender(event);
    contributions.close(event.sender, key);
  });
  ipcMain.handle('kem:tray:state', (event, value) => {
    checkSender(event);
    tray.setState(validateTrayState(value));
  });
  ipcMain.handle('kem:tray:ready', (event) => {
    const document = checkSender(event);
    document.trayReady = true;
    if (!document.pendingSettings) return;
    document.pendingSettings = false;
    sendTrayCommand('settings');
  });
  ipcMain.handle(TRAY_PLAYER_CHANNELS.getState, (event) => {
    checkTrayPlayerSender(event);
    return tray.getState();
  });
  ipcMain.handle(TRAY_PLAYER_CHANNELS.command, (event, command) => {
    checkTrayPlayerSender(event);
    if (!isTrayPlayerCommand(command))
      throw new Error('Invalid tray player command');
    sendTrayCommand(command);
  });
  ipcMain.handle(CAPTION_OVERLAY_CHANNELS.getInit, (event) =>
    checkCaptionSender(event).init(),
  );
  ipcMain.handle(CAPTION_OVERLAY_CHANNELS.command, (event, command) => {
    checkCaptionSender(event);
    if (!isTrayPlayerCommand(command))
      throw new Error('Invalid tray player command');
    sendTrayCommand(command);
  });
  ipcMain.handle(CAPTION_OVERLAY_CHANNELS.action, (event, value) => {
    checkCaptionSender(event).action(value);
  });
  ipcMain.handle(CAPTION_OVERLAY_CHANNELS.setLocked, (event, value) => {
    checkCaptionSender(event).locked(value);
  });
  ipcMain.handle(CAPTION_OVERLAY_CHANNELS.setInteractive, (event, value) => {
    checkCaptionSender(event).interactive(value);
  });
  ipcMain.handle(CAPTION_OVERLAY_CHANNELS.setExpanded, (event, value) => {
    checkCaptionSender(event).expanded(value);
  });
  const onDrag = (
    channel: string,
    run: (target: ReturnType<typeof checkCaptionSender>) => void,
  ) => {
    ipcMain.on(channel, (event) => {
      try {
        run(checkCaptionSender(event));
      } catch {
        // The overlay may be destroyed between the drag event and its handling.
      }
    });
  };
  onDrag(CAPTION_OVERLAY_CHANNELS.dragStart, (target) => target.dragStart());
  onDrag(CAPTION_OVERLAY_CHANNELS.dragMove, (target) => target.dragMove());
  onDrag(CAPTION_OVERLAY_CHANNELS.dragEnd, (target) => target.dragEnd());
  ipcMain.handle('kem:connection', (event) => {
    checkSender(event);
    if (!connection) throw new Error('Host unavailable');
    return connection;
  });
  ipcMain.handle('kem:host:reload', async (event) => {
    checkSender(event);
    await reloadHost();
  });
  app
    .whenReady()
    .then(async () => {
      if (dumpConfig) {
        const config = await dumpHost();
        process.stdout.write(JSON.stringify(config, null, 2) + '\n');
        app.quit();
        return;
      }
      const desktopSession = session.defaultSession;
      // Using navigator.mediaSession does not require capture permission.
      desktopSession.setPermissionCheckHandler(() => false);
      desktopSession.setPermissionRequestHandler((_owner, _permission, done) =>
        done(false),
      );
      desktopSession.setDisplayMediaRequestHandler((_request, done) =>
        done(null),
      );
      const proxy = createProxyService(
        session.defaultSession,
        app.getPath('userData'),
      );
      settingsService = proxy;
      await proxy.initialize();
      ipcMain.handle('kem:proxy:get', (event) => {
        checkSender(event);
        return proxy.get();
      });
      ipcMain.handle('kem:proxy:set', (event, value: unknown) => {
        const document = checkSender(event);
        return proxy.set(value, () => isCurrentDocument(document));
      });
      ipcMain.handle('kem:appearance:get', (event) => {
        checkSender(event);
        return proxy.getAppearance();
      });
      ipcMain.handle('kem:appearance:set', (event, value: unknown) => {
        const document = checkSender(event);
        return proxy.setAppearance(value, () => isCurrentDocument(document));
      });
      ipcMain.handle(
        'kem:shortcuts:option',
        (event, option: unknown, value: unknown) => {
          const document = checkSender(event);
          return proxy
            .setShortcutOption(option, value, () => isCurrentDocument(document))
            .then((settings) => {
              notifyHostShortcuts();
              return settings;
            });
        },
      );
      ipcMain.handle(
        'kem:shortcuts:binding',
        (event, key: unknown, scope: unknown, accelerator: unknown) => {
          const document = checkSender(event);
          return proxy
            .setShortcutBinding(key, scope, accelerator, () =>
              isCurrentDocument(document),
            )
            .then((settings) => {
              notifyHostShortcuts();
              return settings;
            });
        },
      );
      ipcMain.handle('kem:dev-plugin:get', async (event) => {
        checkSender(event);
        return devPluginState((await proxy.getDevPlugin()).directories);
      });
      ipcMain.handle('kem:dev-plugin:set', async (event, value: unknown) => {
        const document = checkSender(event);
        const directories = await validateDevDirectories(
          value,
          path.delimiter,
          readDevPlugin,
        );
        const saved = await proxy.setDevPlugin(directories, () =>
          isCurrentDocument(document),
        );
        return devPluginState(saved.directories);
      });
      globalShortcuts = createGlobalShortcutRegistrar(
        {
          register: (accelerator, callback) =>
            globalShortcut.register(accelerator, callback),
          unregister: (accelerator) => globalShortcut.unregister(accelerator),
        },
        sendGlobalShortcut,
        shortcutPlatform(process.platform),
      );
      const ready = await startHost();
      if (quitting) return;
      connection = ready;
      tray.initialize();
      await createWindow();
    })
    .catch((error) => {
      if (dumpConfig) {
        console.error(error);
        app.exit(1);
        return;
      }
      if (!quitting) dialog.showErrorBox('KEM', String(error));
      app.quit();
    });
  app.on('activate', () => {
    if (connection)
      void showMainWindow().catch((error) =>
        console.warn('无法显示主窗口', error),
      );
  });
  app.on('second-instance', () => {
    void showMainWindow().catch((error) =>
      console.warn('无法显示主窗口', error),
    );
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', () => {
    // Window cleanup still needs its authenticated desktop and Host IPC.
    quitting = true;
    // The popup refuses ordinary closes; release it before Electron exits.
    trayPlayerWindow.destroy();
  });
  let quitHost: 'idle' | 'stopping' | 'stopped' = 'idle';
  app.on('will-quit', (event) => {
    if (
      quitHost === 'stopped' ||
      (quitHost === 'idle' && !child && !reloading)
    ) {
      globalShortcuts?.release();
      trayPlayerWindow.destroy();
      tray.destroy();
      return;
    }
    event.preventDefault();
    if (quitHost === 'stopping') return;
    quitHost = 'stopping';
    void (async () => {
      // Electron has closed the windows. A reload in progress may still own a Host.
      await reloading?.catch((error) =>
        console.error('退出期间重载 Host 失败', error),
      );
      if (child) await stopHost(child);
    })()
      .catch((error) => console.error('无法停止 Host', error))
      .finally(() => {
        quitHost = 'stopped';
        app.quit();
      });
  });
}
