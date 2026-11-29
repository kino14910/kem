import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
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
import type { DevPluginSettings } from './shared/desktop';
import { readDevPlugin } from './host/dev-plugin';
import { createContributions } from './desktop/contributions';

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
let restarting = false;
let reloading: Promise<void> | undefined;
let settingsService: ReturnType<typeof createProxyService> | undefined;
const dumpConfig = process.argv.includes('--dump-config');

function devPluginState(directory: string): DevPluginSettings {
  const environment = process.env.KEM_DEV_PLUGIN?.trim() || undefined;
  const effective = directory || environment;
  return {
    directory,
    ...(environment && { environment }),
    ...(effective && { effective }),
  };
}

/** Main is the only settings.json writer; tell the running Host to re-read. */
async function savePluginSetting(key: unknown, value: unknown) {
  if (!settingsService) throw new Error('设置服务不可用');
  await settingsService.setPluginSetting(key, value);
  if (child?.connected) child.send({ type: 'plugin-settings' });
}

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
    if (!event.isMainFrame) event.preventDefault();
  });
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') {
      event.preventDefault();
      if (!input.isAutoRepeat) win.webContents.toggleDevTools();
    }
  });
  await win.loadURL(page);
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
  let devDirectory = process.env.KEM_DEV_PLUGIN?.trim();
  try {
    const saved = await settingsService?.getDevPlugin();
    devDirectory = saved?.directory || devDirectory;
  } catch (error) {
    console.warn('Could not read the dev plugin setting', error);
  }
  if (devDirectory) env.KEM_DEV_PLUGIN = devDirectory;
  else delete env.KEM_DEV_PLUGIN;
  return env;
}

async function spawnHost(extra: string[] = []) {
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
      env: await hostEnv(),
    },
  );
}

async function startHost() {
  const proc = (child = await spawnHost());
  proc.on('message', (message) => {
    if (
      typeof message !== 'object' ||
      message === null ||
      (message as { type?: unknown }).type !== 'plugin-setting'
    )
      return;
    const { key, value } = message as { key?: unknown; value?: unknown };
    void savePluginSetting(key, value).catch((error) =>
      console.warn('无法保存插件设置', error),
    );
  });
  return new Promise<Connection>((resolve, reject) => {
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
      if (child === proc) child = undefined;
      if (connection && !quitting && !restarting) {
        dialog.showErrorBox('KEM Host', `Host 已退出 (${code})`);
        app.quit();
      }
      connection = undefined;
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
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      resolve();
    };
    proc.once('exit', finish);
    if (proc.exitCode !== null || proc.signalCode !== null) {
      finish();
      return;
    }
    try {
      if (proc.connected)
        proc.send('shutdown', (error) => {
          if (error) killHost(proc);
        });
      else killHost(proc);
    } catch {
      killHost(proc);
    }
    timer = setTimeout(() => {
      if (settled) return;
      killHost(proc);
      killTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error('Host shutdown timed out'));
      }, 2000);
    }, 3000);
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
      if (quitting) throw new Error('Application is quitting');
      const next = await startHost();
      if (quitting) {
        const started = child;
        child = undefined;
        connection = undefined;
        if (started) await stopHost(started).catch(() => {});
        return;
      }
      connection = next;
      if (mainWindow && !mainWindow.isDestroyed()) {
        setImmediate(() => {
          if (mainWindow && !mainWindow.isDestroyed())
            mainWindow.webContents.reload();
        });
      }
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
    let timeout: NodeJS.Timeout | undefined;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      callback();
    };
    timeout = setTimeout(() => {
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
      settingsService = proxy;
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
      ipcMain.handle(
        'kem:plugin-setting:set',
        (event, key: unknown, value: unknown) => {
          checkSender(event);
          return savePluginSetting(key, value);
        },
      );
      ipcMain.handle('kem:dev-plugin:get', async (event) => {
        checkSender(event);
        return devPluginState((await proxy.getDevPlugin()).directory);
      });
      ipcMain.handle('kem:dev-plugin:set', async (event, value: unknown) => {
        checkSender(event);
        if (typeof value !== 'string' || value.length > 1024)
          throw new Error('无效的插件目录');
        const directory = value.trim();
        if (directory) {
          try {
            await readDevPlugin(directory);
          } catch (error) {
            throw new Error(
              '无法读取插件目录：' +
                (error instanceof Error ? error.message : String(error)),
            );
          }
        }
        const saved = await proxy.setDevPlugin(directory);
        return devPluginState(saved.directory);
      });
      connection = await startHost();
      if (!quitting) await createWindow();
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
    const proc = child;
    if (!proc) return;
    child = undefined;
    event.preventDefault();
    void stopHost(proc).finally(() => app.quit());
  });
}
