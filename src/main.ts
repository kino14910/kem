import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  protocol,
  session,
  type IpcMainInvokeEvent,
} from 'electron';
import { fork, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createProxyService } from './desktop/proxy';
import started from 'electron-squirrel-startup';
import type { Connection } from './shared/protocol';
import { createContributions } from './desktop/contributions';
import {
  createMarketDocuments,
  marketWindowScheme,
} from './desktop/market-documents';
import { isMarketId, isMarketVersion } from './shared/market-index';

protocol.registerSchemesAsPrivileged([
  { scheme: marketWindowScheme, privileges: { standard: true, secure: true } },
]);
const marketDocuments = createMarketDocuments();
const documentLifetimes = new WeakMap<Electron.WebContents, AbortController>();

const contributions = createContributions();
let mainWindow: BrowserWindow | undefined;

const page =
  MAIN_WINDOW_VITE_DEV_SERVER_URL ||
  pathToFileURL(
    path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
  ).href;
let child: ChildProcess | undefined;
let connection: Connection | undefined;
let quitting = false;

async function createWindow() {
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
    },
  });
  mainWindow = win;
  const owner = win.webContents;
  const release = () => {
    documentLifetimes.get(owner)?.abort();
    documentLifetimes.delete(owner);
    marketDocuments.release(owner);
    contributions.release(owner);
  };
  owner.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) release();
  });
  owner.on('render-process-gone', release);
  owner.once('destroyed', release);
  win.once('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  owner.on('will-frame-navigate', (event) => {
    if (
      !event.isMainFrame &&
      event.initiator === owner.mainFrame &&
      marketDocuments.owns(owner, event.url)
    )
      return;
    event.preventDefault();
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      event.preventDefault();
      if (!input.isAutoRepeat) win.webContents.toggleDevTools();
    }
  });
  await win.loadURL(page);
}

function startHost() {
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
  return new Promise<Connection>((resolve, reject) => {
    const proc = (child = fork(
      path.join(__dirname, 'host.mjs'),
      [
        new URL(page).origin,
        path.join(app.getPath('userData'), 'profile.json'),
      ],
      {
        execPath: process.execPath,
        execArgv: [],
        env,
      },
    ));
    const timeout = setTimeout(() => {
      reject(new Error('Host startup timed out'));
      proc.kill();
    }, 15000);
    proc.once('error', (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    proc.once('message', (message) => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'ready' &&
        'connection' in message
      ) {
        clearTimeout(timeout);
        resolve(message.connection as Connection);
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timeout);
      child = undefined;
      if (connection && !quitting) {
        dialog.showErrorBox('KEM Host', `Host 已退出 (${code})`);
        app.quit();
      }
      connection = undefined;
      reject(new Error(`Host exited (${code})`));
    });
  });
}

const userData = app.commandLine.getSwitchValue('user-data-dir');
if (userData && !started) {
  const directory = path.resolve(userData);
  mkdirSync(directory, { recursive: true });
  app.setPath('userData', directory);
}

if (started || !app.requestSingleInstanceLock()) app.quit();
else {
  function checkSender(event: IpcMainInvokeEvent) {
    const frame = event.senderFrame;
    if (
      event.sender !== mainWindow?.webContents ||
      !frame ||
      frame !== event.sender.mainFrame ||
      new URL(frame.url).href !== new URL(page).href
    )
      throw new Error('Connection unavailable');
  }
  ipcMain.handle('kem:scope:open', (event) => {
    checkSender(event);
    return contributions.open(event.sender);
  });
  ipcMain.handle('kem:scope:menu', (event, key, items) => {
    checkSender(event);
    contributions.menu(event.sender, key, items);
  });
  ipcMain.handle('kem:scope:caption', (event, key, text) => {
    checkSender(event);
    contributions.caption(event.sender, key, text);
  });
  ipcMain.handle('kem:scope:close', (event, key) => {
    checkSender(event);
    contributions.close(event.sender, key);
  });
  ipcMain.handle('kem:market-window:open', async (event, id, version) => {
    checkSender(event);
    if (!connection || !isMarketId(id) || !isMarketVersion(version))
      throw new Error('Market window unavailable');
    const owner = event.sender;
    let lifetime = documentLifetimes.get(owner);
    if (!lifetime)
      documentLifetimes.set(owner, (lifetime = new AbortController()));
    const { endpoint, token } = connection;
    const response = await fetch(`${endpoint}/api/market/client`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ id, version }),
      signal: lifetime.signal,
      redirect: 'error',
    });
    if (!response.ok)
      throw new Error(
        `Market window unavailable (Host HTTP ${response.status})`,
      );
    const { html } = await response.json();
    lifetime.signal.throwIfAborted();
    if (typeof html !== 'string')
      throw new Error('Invalid market window response');
    return marketDocuments.add(owner, html);
  });
  ipcMain.handle('kem:market-window:close', (event, url: string) => {
    checkSender(event);
    marketDocuments.close(event.sender, url);
  });
  ipcMain.handle('kem:connection', (event) => {
    checkSender(event);
    if (!connection) throw new Error('Host unavailable');
    return connection;
  });
  app
    .whenReady()
    .then(async () => {
      const desktopSession = session.defaultSession;
      marketDocuments.register(desktopSession.protocol);
      desktopSession.webRequest.onBeforeRequest((details, callback) => {
        const owner = mainWindow?.webContents;
        const subframe =
          owner &&
          details.webContentsId === owner.id &&
          (details.resourceType === 'subFrame' || !!details.frame?.parent);
        const url = details.url;
        // Protocol handlers get no frame ID. Restrict the one-use URL here,
        // including requests from unrelated WebContents in the same session.
        if (url.startsWith(`${marketWindowScheme}:`)) {
          callback({
            cancel:
              !owner ||
              details.webContentsId !== owner.id ||
              details.resourceType !== 'subFrame' ||
              !marketDocuments.owns(owner, url),
          });
          return;
        }
        callback({
          cancel:
            !!subframe && !url.startsWith('blob:') && !url.startsWith('data:'),
        });
      });
      desktopSession.setPermissionCheckHandler(
        (owner, _permission, _origin, details) =>
          owner === mainWindow?.webContents && details.isMainFrame,
      );
      desktopSession.setPermissionRequestHandler(
        (owner, _permission, callback, details) =>
          callback(owner === mainWindow?.webContents && details.isMainFrame),
      );
      const proxy = createProxyService(
        session.defaultSession,
        app.getPath('userData'),
      );
      await proxy.initialize();
      ipcMain.handle('kem:proxy:get', (event) => {
        checkSender(event);
        return proxy.get();
      });
      ipcMain.handle('kem:proxy:set', (event, value: unknown) => {
        checkSender(event);
        return proxy.set(value);
      });
      ipcMain.handle('kem:appearance:get', (event) => {
        checkSender(event);
        return proxy.getAppearance();
      });
      ipcMain.handle('kem:appearance:set', (event, value: unknown) => {
        checkSender(event);
        return proxy.setAppearance(value);
      });
      connection = await startHost();
      if (!quitting) await createWindow();
    })
    .catch((error) => {
      if (!quitting) dialog.showErrorBox('KEM', String(error));
      app.quit();
    });
  app.on('activate', () => {
    if (connection && !mainWindow) void createWindow();
  });
  app.on('second-instance', () => {
    const win = mainWindow;
    win?.restore();
    win?.focus();
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
  app.on('before-quit', (event) => {
    quitting = true;
    if (!child) return;
    event.preventDefault();
    const proc = child;
    if (proc.connected) proc.send('shutdown');
    const timer = setTimeout(() => proc.kill(), 3000);
    proc.once('exit', () => {
      clearTimeout(timer);
      app.quit();
    });
  });
}
