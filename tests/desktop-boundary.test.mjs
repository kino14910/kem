import assert from 'node:assert/strict';
import { EventEmitter, once } from 'node:events';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { validateDevDirectories } from '../src/desktop/boundary.ts';
import { createGlobalShortcutRegistrar } from '../src/desktop/shortcuts.ts';
import {
  emptyTrayState,
  isTrayMessage,
  validateTrayState,
} from '../src/shared/tray.ts';

const state = {
  currentTrack: { id: 'track', title: 'Track' },
  playbackState: 'playing',
  hasPlayer: true,
  items: [
    {
      id: 'lyrics',
      label: 'Lyrics',
      type: 'checkbox',
      checked: true,
      enabled: true,
      order: 0,
    },
  ],
};

test('tray validates dense lists, native text and command ids', () => {
  assert.throws(
    () => validateTrayState({ ...state, items: Array(1) }),
    /Invalid tray item/,
  );
  const cleaned = validateTrayState({
    ...state,
    items: [{ id: 'lyrics', label: 'Line\nTwo' }],
    currentTrack: { id: 'track', title: 'Track\0Title' },
  });
  assert.equal(cleaned.items[0].label, 'Line Two');
  assert.equal(cleaned.currentTrack.title, 'Track Title');
  assert.ok(isTrayMessage('item:lyrics'));
  assert.ok(isTrayMessage('settings'));
  assert.equal(isTrayMessage('quit'), false);
  assert.equal(isTrayMessage('item:'), false);
});

test('development directories round-trip the Host list format', async () => {
  const read = async (input) => ({
    id: 'local-plugin',
    directory: 'C:/canonical/' + input,
  });
  assert.deepEqual(await validateDevDirectories([' project '], ';', read), [
    'C:/canonical/project',
  ]);
  for (const input of [['x;y'], ['x\ny'], Array(1)]) {
    await assert.rejects(
      validateDevDirectories(input, ';', read),
      /无效的插件目录/,
    );
  }
  await assert.rejects(
    validateDevDirectories(['x', 'y'], ';', read),
    /ID 重复/,
  );
  await assert.rejects(
    validateDevDirectories(['x'], ';', async () => ({
      id: 'p',
      directory: 'C:/a;b',
    })),
    /无效的插件目录/,
  );
});

test('global shortcut callbacks are invalidated across release and reuse', () => {
  const callbacks = [];
  const received = [];
  const shortcuts = createGlobalShortcutRegistrar(
    {
      register(_key, cb) {
        callbacks.push(cb);
        return true;
      },
      unregister() {},
    },
    (key) => received.push(key),
    'win32',
  );
  const desired = [{ key: 'demo/play', accelerator: 'Ctrl+Shift+P' }];
  shortcuts.apply(desired);
  callbacks[0]();
  shortcuts.release();
  shortcuts.apply(desired);
  callbacks[0]();
  callbacks[1]();
  assert.deepEqual(received, ['demo/play', 'demo/play']);
  assert.throws(
    () => shortcuts.apply([{ ...desired[0], key: 'x'.repeat(1025) + '/play' }]),
    /无效/,
  );
});

test('Main gates document and Host activity, and acknowledges committed plugin settings', async (t) => {
  const profile = await mkdtemp(join(tmpdir(), 'kem-desktop-test-'));
  t.after(async () => {
    for (const file of await readdir(profile))
      await unlink(join(profile, file));
    await rmdir(profile);
  });
  const progress = new EventEmitter();
  const handlers = new Map();
  const events = new Map();
  const permissions = {};
  const children = [];
  const windows = [];
  let menu;
  const token = 'a'.repeat(64);
  const page = 'http://127.0.0.1:4000/';
  const app = Object.assign(new EventEmitter(), {
    commandLine: {
      appendSwitch() {},
      getSwitchValue() {
        return '';
      },
    },
    requestSingleInstanceLock: () => true,
    whenReady: async () => {},
    getPath: () => profile,
    quit: () => progress.emit('quit'),
  });
  class BrowserWindow extends EventEmitter {
    static fromWebContents(owner) {
      return windows.find((win) => win.webContents === owner);
    }
    constructor(options) {
      super();
      this.options = options;
      this.messages = [];
      this.dead = false;
      this.bounds = {
        x: options?.x ?? 0,
        y: options?.y ?? 0,
        width: options?.width ?? 1000,
        height: options?.height ?? 800,
      };
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => this.dead,
        setWindowOpenHandler() {},
        send: (...args) => this.messages.push(args),
        reload: () => this.commit(page),
      });
      windows.push(this);
    }
    commit(url) {
      this.webContents.mainFrame = {
        url,
        detached: false,
        send: (...args) => this.messages.push(args),
      };
      this.webContents.emit('did-navigate', {}, url);
    }
    async loadURL(url) {
      this.commit(url);
      if (this === windows[0]) progress.emit('window', this);
    }
    getBounds() {
      return this.bounds;
    }
    setBounds(next) {
      this.bounds = { ...this.bounds, ...next };
    }
    setPosition(x, y) {
      this.bounds = { ...this.bounds, x, y };
    }
    isDestroyed() {
      return this.dead;
    }
    setIgnoreMouseEvents(ignore, options) {
      this.ignoreMouse = { ignore, options };
    }
    showInactive() {}
    isMinimized() {
      return false;
    }
    show() {}
    focus() {}
    destroy() {
      this.dead = true;
      this.webContents.emit('destroyed');
      this.emit('closed');
    }
  }
  class Tray extends EventEmitter {
    destroy() {}
    setContextMenu(value) {
      menu = value;
    }
    setToolTip() {}
  }
  const electron = {
    app,
    BrowserWindow,
    Tray,
    Menu: { buildFromTemplate: (items) => items },
    nativeImage: {
      createFromBitmap: () => ({
        addRepresentation() {},
        setTemplateImage() {},
      }),
    },
    screen: {
      cursor: { x: 0, y: 0 },
      getCursorScreenPoint() {
        return this.cursor;
      },
      getDisplayMatching: () => ({
        workArea: { x: 0, y: 0, width: 1000, height: 800 },
      }),
      getDisplayNearestPoint: () => ({
        workArea: { x: 0, y: 0, width: 1000, height: 800 },
      }),
      getPrimaryDisplay: () => ({
        workArea: { x: 0, y: 0, width: 1000, height: 800 },
      }),
    },
    dialog: {
      showErrorBox: (_title, error) =>
        progress.emit('failure', new Error(error)),
    },
    globalShortcut: { register: () => true, unregister() {} },
    shell: {
      revealed: [],
      trashed: [],
      showItemInFolder(target) {
        this.revealed.push(target);
      },
      async trashItem(target) {
        this.trashed.push(target);
      },
    },
    ipcMain: {
      handle: (channel, cb) => handlers.set(channel, cb),
      on: (channel, cb) => events.set(channel, cb),
    },
    session: {
      defaultSession: {
        async setProxy() {},
        async resolveProxy() {
          return 'DIRECT';
        },
        setPermissionCheckHandler(cb) {
          permissions.check = cb;
        },
        setPermissionRequestHandler(cb) {
          permissions.request = cb;
        },
        setDisplayMediaRequestHandler(cb) {
          permissions.display = cb;
        },
      },
    },
  };
  function fork() {
    const proc = Object.assign(new EventEmitter(), {
      connected: true,
      exitCode: null,
      signalCode: null,
      sent: [],
      send(message, cb) {
        this.sent.push(message);
        cb?.(null);
        if (message === 'shutdown') {
          setImmediate(() => {
            if (this.shutdownSignal) {
              this.exit(null, this.shutdownSignal);
              return;
            }
            this.emit('message', {
              type: 'shortcuts:apply',
              requestId: 99,
              items: [],
            });
          });
        } else if (
          message.type === 'shortcuts:status' &&
          message.requestId === 99
        ) {
          setImmediate(() => this.exit(0, null));
        }
      },
      kill() {
        this.exit(null, 'SIGTERM');
      },
      exit(code, signal) {
        this.connected = false;
        this.exitCode = code;
        this.signalCode = signal;
        this.emit('exit', code, signal);
      },
    });
    children.push(proc);
    setImmediate(() =>
      proc.emit('message', {
        type: 'ready',
        connection: { endpoint: 'http://127.0.0.1:4100', token },
      }),
    );
    return proc;
  }
  const mainUrl = new URL('../src/main.ts', import.meta.url).href;
  globalThis.__kemDesktopTest = { electron, fork };
  globalThis.MAIN_WINDOW_VITE_DEV_SERVER_URL = page;
  globalThis.__dirname = profile;
  const mocks = registerHooks({
    resolve(specifier, context, next) {
      if (specifier === 'electron') {
        const keys = Object.keys(electron).join(', ');
        return {
          url:
            'data:text/javascript,' +
            encodeURIComponent(
              'export const { ' +
                keys +
                ' } = globalThis.__kemDesktopTest.electron;',
            ),
          shortCircuit: true,
        };
      }
      if (specifier === 'electron-squirrel-startup')
        return {
          url: 'data:text/javascript,export default false',
          shortCircuit: true,
        };
      if (specifier === 'node:child_process' && context.parentURL === mainUrl)
        return {
          url: 'data:text/javascript,export const fork = globalThis.__kemDesktopTest.fork',
          shortCircuit: true,
        };
      if (
        context.parentURL?.startsWith(
          new URL('../src/', import.meta.url).href,
        ) &&
        specifier.startsWith('.') &&
        !specifier.endsWith('.ts')
      )
        return next(specifier + '.ts', context);
      return next(specifier, context);
    },
  });
  t.after(() => {
    mocks.deregister();
    delete globalThis.__kemDesktopTest;
    delete globalThis.MAIN_WINDOW_VITE_DEV_SERVER_URL;
    delete globalThis.__dirname;
  });
  const opened = Promise.race([
    once(progress, 'window'),
    once(progress, 'failure').then(([error]) => {
      throw error;
    }),
  ]);
  await import(mainUrl);
  const [win] = await opened;
  const owner = win.webContents;
  const invoke = (channel, frame, ...args) =>
    handlers.get('kem:' + channel)(
      { sender: owner, senderFrame: frame },
      ...args,
    );
  const frame = owner.mainFrame;
  assert.equal(invoke('connection', frame).token, token);
  assert.throws(() => invoke('connection', { url: page }), /unavailable/);
  assert.equal(
    permissions.check(owner, 'media', page, { isMainFrame: true }),
    false,
  );
  permissions.request(owner, 'media', (allowed) =>
    assert.equal(allowed, false),
  );
  permissions.display({}, (streams) => assert.equal(streams, null));
  for (const channel of ['will-frame-navigate', 'will-redirect']) {
    let cancelled = false;
    owner.emit(channel, {
      isMainFrame: true,
      url: page + 'elsewhere',
      preventDefault() {
        cancelled = true;
      },
    });
    assert.ok(cancelled);
  }
  const scopes = Array.from({ length: 32 }, () => invoke('scope:open', frame));
  assert.throws(() => invoke('scope:open', frame), /Too many/);
  const initialCaption = invoke('scope:caption', frame, scopes[0], 'first');
  const latestCaption = invoke('scope:caption', frame, scopes[0], 'latest');
  windows[1].webContents.emit('did-finish-load');
  await Promise.all([initialCaption, latestCaption]);
  const captionFrame = windows[1].webContents.mainFrame;
  const captionSender = {
    sender: windows[1].webContents,
    senderFrame: captionFrame,
  };
  const invokeCaption = (channel, ...args) =>
    handlers.get('kem:' + channel)(captionSender, ...args);
  const sendCaption = (channel, ...args) =>
    events.get('kem:' + channel)(captionSender, ...args);
  assert.deepEqual(windows[1].messages, []);
  assert.equal(windows[1].bounds.height, 96 + 44);
  const initial = invokeCaption('caption:get-init');
  assert.equal(initial.content, 'latest');
  assert.equal(initial.locked, false);
  assert.equal(initial.playback.hasPlayer, false);
  const dual = {
    layout: 'center',
    lines: [{ text: 'current' }, { text: 'next', dim: true, smaller: true }],
  };
  await invoke('scope:caption', frame, scopes[0], dual);
  assert.deepEqual(invokeCaption('caption:get-init').content, dual);
  assert.equal(windows[1].bounds.height, 132 + 44);
  assert.equal(windows[1].bounds.y + windows[1].bounds.height, 800 - 34);
  await invoke('scope:caption', frame, scopes[0], 'latest');
  assert.equal(windows[1].bounds.height, 96 + 44);
  assert.equal(windows[1].bounds.y + windows[1].bounds.height, 800 - 34);
  for (const value of [
    { lines: [] },
    { lines: [{ text: 'a' }, { text: 'b' }, { text: 'c' }] },
    { layout: 'top', lines: [{ text: 'a' }] },
    { lines: [{ text: 1 }] },
    { dual: 'yes', lines: [{ text: 'a' }] },
  ])
    assert.throws(
      () => invoke('scope:caption', frame, scopes[0], value),
      /Invalid caption/,
    );

  // The overlay stays click-through until the pointer enters.
  assert.deepEqual(windows[1].ignoreMouse, {
    ignore: true,
    options: { forward: true },
  });
  invokeCaption('caption:set-interactive', true);
  assert.equal(windows[1].ignoreMouse.ignore, false);
  invokeCaption('caption:set-interactive', false);
  assert.deepEqual(windows[1].ignoreMouse.options, { forward: true });

  // The settings popover grows the window upward without moving the lyrics.
  invokeCaption('caption:set-expanded', true);
  assert.equal(windows[1].bounds.height, 96 + 44 + 232);
  assert.equal(windows[1].bounds.y + windows[1].bounds.height, 800 - 34);
  invokeCaption('caption:set-expanded', false);
  assert.equal(windows[1].bounds.height, 96 + 44);
  assert.equal(windows[1].bounds.y + windows[1].bounds.height, 800 - 34);

  // Locking blocks dragging even if a stale drag start arrives.
  invokeCaption('caption:set-locked', true);
  assert.equal(invokeCaption('caption:get-init').locked, true);
  const lockedBounds = { ...windows[1].bounds };
  electron.screen.cursor = { x: lockedBounds.x + 40, y: lockedBounds.y + 20 };
  sendCaption('caption:drag-start');
  electron.screen.cursor = { x: lockedBounds.x + 140, y: lockedBounds.y + 80 };
  sendCaption('caption:drag-move');
  assert.deepEqual(windows[1].bounds, lockedBounds);

  invokeCaption('caption:set-locked', false);
  electron.screen.cursor = { x: lockedBounds.x + 40, y: lockedBounds.y + 20 };
  sendCaption('caption:drag-start');
  electron.screen.cursor = { x: lockedBounds.x + 10, y: lockedBounds.y };
  sendCaption('caption:drag-move');
  sendCaption('caption:drag-end');
  assert.equal(windows[1].bounds.x, lockedBounds.x - 30);
  assert.equal(windows[1].bounds.y, lockedBounds.y - 20);

  invokeCaption('caption:action', { type: 'line-mode', dual: true });
  assert.deepEqual(win.messages.at(-1), [
    'kem:caption:action',
    scopes[0],
    { type: 'line-mode', dual: true },
  ]);
  invokeCaption('caption:action', { type: 'layout', layout: 'left' });
  assert.deepEqual(win.messages.at(-1), [
    'kem:caption:action',
    scopes[0],
    { type: 'layout', layout: 'left' },
  ]);
  assert.throws(
    () => invokeCaption('caption:action', { type: 'layout', layout: 'top' }),
    /Invalid caption action/,
  );
  assert.throws(
    () =>
      handlers.get('kem:caption:get-init')({
        sender: win.webContents,
        senderFrame: frame,
      }),
    /Connection unavailable/,
  );
  invoke('tray:state', frame, state);
  assert.equal(invokeCaption('caption:get-init').playback.hasPlayer, true);
  await tick();
  const stale = menu.find((item) => item.id === 'item:lyrics');
  const beforeStale = win.messages.length;
  stale.click();
  assert.equal(win.messages.length, beforeStale);
  menu.find((item) => item.id === 'settings').click();
  await tick();
  assert.equal(win.messages.length, beforeStale);
  invoke('tray:ready', frame);
  stale.click();
  assert.deepEqual(win.messages.slice(beforeStale), [
    ['kem:tray:command', 'settings'],
    ['kem:tray:command', 'item:lyrics'],
  ]);
  invokeCaption('caption:command', 'play-pause');
  assert.deepEqual(win.messages.at(-1), ['kem:tray:command', 'play-pause']);
  assert.throws(
    () => invokeCaption('caption:command', 'settings'),
    /Invalid tray player command/,
  );
  const beforeReload = win.messages.length;
  const trackFile = join(profile, 'track.mp3');
  await writeFile(trackFile, 'audio');
  const missingFile = join(profile, 'missing.mp3');
  assert.deepEqual(await invoke('files:reveal', frame, trackFile), {
    path: trackFile,
    ok: true,
  });
  assert.deepEqual(electron.shell.revealed, [trackFile]);
  const [trashed, missingResult] = await invoke('files:trash', frame, [
    trackFile,
    missingFile,
  ]);
  assert.deepEqual(trashed, { path: trackFile, ok: true });
  assert.equal(missingResult.path, missingFile);
  assert.equal(missingResult.ok, false);
  assert.equal(missingResult.code, 'NOT_FOUND');
  assert.equal(missingResult.missing, true);
  assert.deepEqual(electron.shell.trashed, [trackFile]);
  await assert.rejects(
    invoke('files:trash', frame, ['relative.mp3']),
    /Invalid file path/,
  );
  owner.reload();
  assert.equal(windows[1].dead, true);
  const current = owner.mainFrame;
  assert.throws(() => invoke('scope:close', current, scopes[0]), /Inactive/);
  assert.throws(() => invoke('connection', frame), /unavailable/);
  invoke('tray:ready', current);
  stale.click();
  assert.equal(win.messages.length, beforeReload);
  const old = children[0];
  const setting = (proc, requestId, key, value) =>
    proc.emit('message', { type: 'plugin-setting', requestId, key, value });
  setting(old, 1, 'demo.enabled', true);
  const waitFor = async (condition) => {
    for (let tries = 0; tries < 100; tries++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    assert.fail('Timed out waiting for Main');
  };
  await waitFor(() => old.sent.length === 1);
  assert.deepEqual(old.sent, [{ type: 'plugin-setting:ack', requestId: 1 }]);
  assert.equal(
    JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))[
      'demo.enabled'
    ],
    true,
  );
  setting(old, 2, 'invalid', {});
  await waitFor(() => old.sent.length === 2);
  assert.deepEqual(
    { ...old.sent[1], error: typeof old.sent[1].error },
    { type: 'plugin-setting:ack', requestId: 2, error: 'string' },
  );
  const tempFile = join(profile, 'settings.json.tmp');
  await mkdir(tempFile);
  try {
    setting(old, 3, 'demo.enabled', false);
    await waitFor(() => old.sent.length === 3);
    assert.equal(old.sent[2].type, 'plugin-setting:ack');
    assert.equal(old.sent[2].requestId, 3);
    assert.equal(typeof old.sent[2].error, 'string');
  } finally {
    await rmdir(tempFile);
  }
  setting(old, 4, 'demo.enabled', false);
  await invoke('host:reload', current);
  setting(old, 5, 'demo.enabled', false);
  await tick();
  assert.deepEqual(
    old.sent.map((msg) => msg.requestId ?? msg),
    [1, 2, 3, 'shutdown', 99],
  );
  assert.equal(
    JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))[
      'demo.enabled'
    ],
    true,
  );
  const next = children[1];
  setting(next, 1, 'demo.enabled', false);
  await waitFor(() => next.sent.length === 1);
  assert.deepEqual(next.sent, [{ type: 'plugin-setting:ack', requestId: 1 }]);
  assert.equal(
    JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))[
      'demo.enabled'
    ],
    false,
  );
  next.shutdownSignal = 'SIGTERM';
  await assert.rejects(
    invoke('host:reload', owner.mainFrame),
    /Host shutdown failed.*SIGTERM/,
  );
  await invoke('host:reload', owner.mainFrame);
  await tick();
  const last = children[2];
  const quitFrame = owner.mainFrame;
  app.emit('before-quit');
  // Real renderers may still fetch their connection and reset their tray during close.
  assert.equal(invoke('connection', quitFrame).token, token);
  invoke('tray:state', quitFrame, emptyTrayState());
  assert.deepEqual(last.sent, []);
  win.destroy();
  assert.throws(
    () => invoke('connection', quitFrame),
    /Connection unavailable/,
  );

  const quit = once(progress, 'quit');
  let deferred = 0;
  const event = {
    preventDefault() {
      deferred++;
    },
  };
  app.emit('will-quit', event);
  app.emit('will-quit', event);
  assert.equal(deferred, 2);
  await quit;
  assert.deepEqual(last.sent, [
    'shutdown',
    { type: 'shortcuts:status', requestId: 99, results: [] },
  ]);
  assert.equal(last.exitCode, 0);
  assert.equal(last.signalCode, null);
  app.emit('will-quit', event);
  assert.equal(deferred, 2);
});
