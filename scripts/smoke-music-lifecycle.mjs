import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import Module, { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(import.meta.url);
const repo = resolve(dirname(script), '..');
const require = createRequire(import.meta.url);
const run = promisify(execFile);
const marker = '--kem-music-smoke-child';
const prefix = 'kem-music-smoke-';
const registry = 'https://registry.npmjs.org/';
const player = 'local-player';
const lyrics = 'local-lyrics';
const trackName = 'kem-smoke-silence';
const lyricLine = 'KEM smoke LRC line';
const footer = 'footer[aria-label="插件底栏"]';
const playerNav = '[role="navigation"] button[aria-label="本地播放器"]';
const lyricsNav = '[role="navigation"] button[aria-label="歌词"]';
const usage = `Usage (Windows, from KEM):
  pnpm package
  node scripts/smoke-music-lifecycle.mjs <player.tgz> <lyrics.tgz> [app.asar or Forge build root]
Build both tarballs with pnpm pack in their respective repositories.
Defaults to out/kem-win32-${process.arch}/resources/app.asar.
The smoke checks package/package.json in each archive and warms npm's isolated cache only for archives with runtime dependencies.`;

function deadline(promise, ms, description) {
  const timer = new AbortController();
  return Promise.race([
    promise,
    delay(ms, undefined, { signal: timer.signal }).then(() => {
      throw new Error(`Timed out: ${description}`);
    }),
  ]).finally(() => timer.abort());
}

async function tempParent(root) {
  const canonical = await realpath(root);
  assert.equal(dirname(canonical), await realpath(tmpdir()));
  assert.ok(basename(canonical).startsWith(prefix));
  return canonical;
}

async function hasRuntimeDependencies(archive, env) {
  try {
    const { stdout } = await run(
      'tar.exe',
      ['-xOf', archive, 'package/package.json'],
      { env, windowsHide: true, timeout: 10_000, maxBuffer: 1024 * 1024 },
    );
    const manifest = JSON.parse(stdout);
    return ['dependencies', 'optionalDependencies', 'peerDependencies'].some(
      (field) => Object.keys(manifest[field] ?? {}).length > 0,
    );
  } catch (error) {
    throw new Error(`Could not read package/package.json from ${archive}`, {
      cause: error,
    });
  }
}

async function warmCache(root, archives, npmCli, env) {
  const stage = join(root, 'npm-warmup');
  await mkdir(stage);
  await writeFile(join(stage, 'package.json'), '{"private":true}');
  const args = [
    '--registry=' + registry,
    '--cache=' + join(root, 'profile', 'market-packages', '.npm-cache'),
    '--userconfig=' + join(stage, '.no-user-npmrc'),
    '--globalconfig=' + join(stage, '.no-global-npmrc'),
    '--ignore-scripts',
    '--omit=dev',
    '--no-audit',
    '--no-fund',
    '--no-bin-links',
    '--no-workspaces',
    '--fetch-retries=1',
  ];
  const options = { cwd: stage, env, windowsHide: true, timeout: 120_000 };
  try {
    // npm ci fills the tarball cache as well as the packuments cached by install.
    await run(
      process.execPath,
      [
        '--use-system-ca',
        npmCli,
        'install',
        '--package-lock-only',
        ...args,
        ...archives,
      ],
      options,
    );
    await run(
      process.execPath,
      ['--use-system-ca', npmCli, 'ci', ...args],
      options,
    );
  } catch (error) {
    throw new Error(
      `Could not warm the isolated npm cache: ${error.stderr || error.message}`,
      { cause: error },
    );
  }
}

async function launch(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  assert.equal(process.platform, 'win32', 'This smoke targets Windows');
  assert.ok(args.length === 2 || args.length === 3, usage);
  const archives = args.slice(0, 2).map((path) => resolve(path));
  const artifact = resolve(
    args[2] ??
      join(repo, 'out', `kem-win32-${process.arch}`, 'resources', 'app.asar'),
  );
  const isAsar = artifact.toLowerCase().endsWith('.asar');
  const npmCli = isAsar
    ? join(dirname(artifact), 'npm', 'bin', 'npm-cli.js')
    : join(dirname(require.resolve('npm/package.json')), 'bin', 'npm-cli.js');
  const required = isAsar
    ? [artifact]
    : [
        join(artifact, '.vite', 'build', 'main.cjs'),
        join(artifact, '.vite', 'build', 'preload.cjs'),
        join(artifact, '.vite', 'build', 'host.mjs'),
        join(artifact, '.vite', 'renderer', 'main_window', 'index.html'),
      ];
  for (const file of [...archives, npmCli, ...required]) {
    assert.ok(
      await stat(file).then(
        (entry) => entry.isFile(),
        () => false,
      ),
      `Missing ${file}\n${usage}`,
    );
  }

  const root = await tempParent(
    await mkdtemp(join(await realpath(tmpdir()), prefix)),
  );
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !/^(ELECTRON_RUN_AS_NODE|NODE_OPTIONS|NODE_PATH|KEM_.*|npm_config_.*)$/i.test(
          key,
        ),
    ),
  );
  try {
    console.log(
      `KEM build: ${artifact}\nPlayer: ${archives[0]}\nLyrics: ${archives[1]}`,
    );
    await mkdir(join(root, 'profile'));
    const archiveDependencies = await Promise.all(
      archives.map((archive) => hasRuntimeDependencies(archive, env)),
    );
    const needsWarmup = archives.filter(
      (_, index) => archiveDependencies[index],
    );
    if (needsWarmup.length) {
      console.log(
        `Warming npm cache for ${needsWarmup.map((archive) => basename(archive)).join(', ')}`,
      );
      await warmCache(root, needsWarmup, npmCli, env);
    } else {
      console.log(
        'Skipping npm cache warmup: both archives have no runtime dependencies',
      );
    }
    const child = spawn(
      require('electron'),
      [
        `--user-data-dir=${join(root, 'profile')}`,
        script,
        marker,
        root,
        artifact,
        npmCli,
        ...archives,
      ],
      { cwd: root, env, windowsHide: true, stdio: 'inherit' },
    );
    const closed = once(child, 'close');
    const killTree = async () => {
      if (child.pid && child.exitCode === null && child.signalCode === null) {
        await run('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'], {
          windowsHide: true,
        }).catch(() => child.kill());
      }
    };
    const stop = () => void killTree();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const [code, signal] = await deadline(
        closed,
        180_000,
        'Electron music lifecycle',
      );
      assert.equal(code, 0, `Electron smoke failed (${signal ?? code})`);
      const resultPath = join(root, 'result.json');
      const report = await readFile(resultPath, 'utf8').catch(() => undefined);
      if (!report) throw new Error('Electron exited without a smoke result');
      const failures = JSON.parse(report);
      if (failures.length) {
        console.warn(`FAIL music lifecycle (${failures.length} failed checks)`);
        process.exitCode = 1;
      } else {
        console.log('PASS music lifecycle');
      }
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      await killTree();
      await closed.catch(() => {});
    }
  } finally {
    await rm(await tempParent(root), {
      recursive: true,
      force: true,
      maxRetries: 12,
      retryDelay: 150,
    });
    console.log('Removed temporary profile');
  }
}

function silentWav() {
  const length = 8_000 * 2 * 60;
  const wav = Buffer.alloc(44 + length);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(length + 36, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(length, 40);
  return wav;
}

// Installed before any music plugin mounts. Call through to the actual Chromium
// APIs and observe resources that may never be attached to the DOM.
function observeMedia() {
  const media = [];
  const contexts = [];
  const urls = new Set();
  const created = document.createElement;
  document.createElement = function (...args) {
    const node = Reflect.apply(created, this, args);
    if (node instanceof HTMLAudioElement) media.push(node);
    return node;
  };
  window.Audio = new Proxy(window.Audio, {
    construct(target, args, newTarget) {
      const node = Reflect.construct(target, args, newTarget);
      media.push(node);
      return node;
    },
  });
  window.AudioContext = new Proxy(window.AudioContext, {
    construct(target, args, newTarget) {
      const context = Reflect.construct(target, args, newTarget);
      contexts.push(context);
      return context;
    },
  });
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (blob) => {
    const url = createObjectURL(blob);
    urls.add(url);
    return url;
  };
  URL.revokeObjectURL = (url) => {
    revokeObjectURL(url);
    urls.delete(url);
  };
  window.__kemSmokeMedia = () => ({
    urls: [...urls],
    contexts: contexts.map((context) => context.state),
    elements: media.map((node) => ({
      src: node.getAttribute('src'),
      paused: node.paused,
      time: node.currentTime,
    })),
  });
}

function instrumentDesktop(electron, mainFile, npmCli) {
  const { app, BrowserWindow, dialog, ipcMain } = electron;
  const state = {
    errors: [],
    failures: [],
    hostChildren: [],
    scopes: new Set(),
    overlays: [],
    main: undefined,
    tray: undefined,
    menu: undefined,
  };
  const error = (message) => {
    state.errors.push(String(message));
    mainConsoleError(`[desktop] ${message}`);
  };
  const mainConsoleError = console.error.bind(console);
  console.error = (...args) => {
    state.errors.push(args.map(String).join(' '));
    mainConsoleError(...args);
  };
  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (event) => {
      if (event.level === 'error') error(event.message);
    });
    contents.on('preload-error', (_event, path, cause) =>
      error(`${path}: ${cause}`),
    );
    contents.on('render-process-gone', (_event, { reason }) =>
      error(`Renderer exited: ${reason}`),
    );
  });
  dialog.showErrorBox = (title, body) => error(`${title}: ${body}`);

  const hiddenWindow = new Proxy(BrowserWindow, {
    construct(target, [options]) {
      const isCaption =
        options.webPreferences.additionalArguments?.includes('--kem-caption');
      const win = new target({
        ...options,
        show: false,
        webPreferences: {
          ...options.webPreferences,
          backgroundThrottling: false,
        },
      });
      win.show = () => {};
      win.showInactive = () => {};
      win.focus = () => {};
      win.on('show', () => {
        win.hide();
        error('A test window became visible');
      });
      win.webContents.setAudioMuted(true);
      if (isCaption) {
        state.overlays.push(win);
      } else {
        assert.equal(state.main, undefined, 'Unexpected second main window');
        state.main = win;
        const load = win.loadURL.bind(win);
        win.loadURL = async (...args) => {
          await load(...args);
          state.loaded = true;
        };
      }
      return win;
    },
  });

  class HiddenTray extends EventEmitter {
    setContextMenu(menu) {
      state.menu = menu;
    }
    setToolTip() {}
    destroy() {
      state.menu = undefined;
    }
  }
  const handle = ipcMain.handle.bind(ipcMain);
  ipcMain.handle = (channel, listener) => {
    if (
      !['kem:scope:open', 'kem:scope:close', 'kem:tray:state'].includes(channel)
    ) {
      return handle(channel, listener);
    }
    return handle(channel, async (event, ...args) => {
      const result = await listener(event, ...args);
      if (channel === 'kem:scope:open') state.scopes.add(result);
      if (channel === 'kem:scope:close') state.scopes.delete(args[0]);
      if (channel === 'kem:tray:state') state.tray = args[0];
      return result;
    });
  };

  // Instrument the production CJS bundle at load time; preload and Host run
  // separately with their original code. The unpacked harness supplies npm's
  // same bundled CLI because app.isPackaged is false for this runner entry.
  const loadModule = Module._load;
  Module._load = function (id, parent, ...args) {
    const value = Reflect.apply(loadModule, this, [id, parent, ...args]);
    if (parent?.filename !== mainFile) return value;
    if (id === 'electron')
      return { ...value, BrowserWindow: hiddenWindow, Tray: HiddenTray };
    if (id === 'node:child_process')
      return {
        ...value,
        fork(file, args, options) {
          const child = value.fork(file, args, {
            ...options,
            windowsHide: true,
            env: { ...options.env, KEM_NPM_CLI: npmCli },
          });
          state.hostChildren.push(child);
          return child;
        },
      };
    return value;
  };
  try {
    require(mainFile);
  } finally {
    Module._load = loadModule;
  }
  return state;
}

async function playFixture(evalPage, until, cdp, folder) {
  await evalPage(
    (selector) => document.querySelector(selector).click(),
    playerNav,
  );
  await until('music directory button', () =>
    evalPage(() =>
      [...document.querySelectorAll('main button')].some(
        (el) => el.textContent.trim() === '管理音乐目录',
      ),
    ),
  );
  await evalPage(() =>
    [...document.querySelectorAll('main button')]
      .find((el) => el.textContent.trim() === '管理音乐目录')
      .click(),
  );
  await until('folder file input', () =>
    evalPage(
      () => !!document.querySelector('input[type=file][webkitdirectory]'),
    ),
  );
  const { root } = await cdp.sendCommand('DOM.getDocument');
  const { nodeId } = await cdp.sendCommand('DOM.querySelector', {
    nodeId: root.nodeId,
    selector: 'input[type=file][webkitdirectory]',
  });
  await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [folder] });
  await until('imported music', () =>
    evalPage(() => document.body.textContent.includes('1 首')),
  );
  await evalPage(() =>
    document.querySelector('[role=dialog] button[aria-label="关闭"]').click(),
  );
  const findTrack = (title, play) => {
    const row = [
      ...document.querySelectorAll('[data-testid="playlist-table"] tbody tr'),
    ].find((entry) => entry.textContent.includes(title));
    if (play) row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    return !!row;
  };
  await until('imported playlist row', () =>
    evalPage(findTrack, trackName, false),
  );
  await evalPage(findTrack, trackName, true);
}

async function exercise(state, profile, archives, folder) {
  const { errors, failures, scopes, overlays, hostChildren } = state;
  let stage = 'empty host';
  const until = async (description, test, ms = 15_000) => {
    const end = Date.now() + ms;
    do {
      assert.deepEqual(errors, [], `Console or process errors during ${stage}`);
      const result = await deadline(
        Promise.resolve().then(test),
        Math.max(250, end - Date.now()),
        `${stage}: ${description}`,
      );
      if (result) return result;
      await delay(75);
    } while (Date.now() < end);
    throw new Error(`${stage}: timed out waiting for ${description}`);
  };
  const pass = (detail) => console.log(`PASS ${stage}: ${detail}`);
  const checkCleanup = (condition, detail) => {
    if (condition) return;
    failures.push(detail);
    console.warn(`FAIL ${stage}: ${detail}`);
  };
  const win = await until(
    'real KEM renderer load',
    () => state.loaded && state.main,
    25_000,
  );
  const contents = win.webContents;
  const evalPage = (fn, ...args) =>
    contents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`, true);
  console.log(`Renderer loaded ${contents.getURL()}`);
  await until('desktop navigation', () =>
    evalPage(() => !!document.querySelector('[role=navigation]')),
  );
  await evalPage(observeMedia);
  const { endpoint, token } = await evalPage(() => window.kemDesktop.connect());
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(hostChildren.length, 1, 'Main did not spawn the built Host');
  assert.equal(win.isVisible(), false);

  const request = async (path, data, expected = 200) => {
    const headers = { Authorization: `Bearer ${token}` };
    let body;
    if (data !== undefined) {
      headers['Content-Type'] = Buffer.isBuffer(data)
        ? 'application/octet-stream'
        : 'application/json';
      body = Buffer.isBuffer(data) ? data : JSON.stringify(data);
    }
    const res = await fetch(endpoint + path, {
      method: body ? 'POST' : 'GET',
      headers,
      body,
      signal: AbortSignal.timeout(30_000),
    });
    const text = await res.text();
    assert.equal(res.status, expected, `${path}: ${text}`);
    return JSON.parse(text);
  };
  const snapshot = () => request('/api/runtime');
  const checkRow = (result, id, expected) => {
    const row = result.plugins.find((entry) => entry.id === id);
    assert.equal(
      row?.state,
      expected,
      `${id} Host state: ${JSON.stringify(row)}`,
    );
    assert.equal(row?.clientError, undefined, `${id} clientError`);
    assert.ok(
      !result.clientGraph.blocked.some((entry) => entry.id === id),
      `${id} blocked in client graph`,
    );
    if (row && expected === 'active') {
      assert.equal(row.source, 'local');
      assert.ok(result.clientGraph.entries.some((entry) => entry.id === id));
    }
    return row;
  };
  const install = async (archive, id) =>
    checkRow(
      await request('/api/market/local', await readFile(archive)),
      id,
      'active',
    );
  const toggle = async (id, enabled) =>
    checkRow(
      await request(`/api/runtime/${id}/${enabled ? 'enable' : 'disable'}`, {}),
      id,
      enabled ? 'active' : 'disabled',
    );
  const uninstall = async (id, version) =>
    checkRow(
      await request('/api/market/uninstall', { id, version }),
      id,
      undefined,
    );
  const has = (selector) =>
    evalPage((sel) => !!document.querySelector(sel), selector);
  const textInFooter = () =>
    evalPage(
      (sel, line) => document.querySelector(sel)?.textContent.includes(line),
      footer,
      lyricLine,
    );
  const captionItem = () =>
    state.menu?.getMenuItemById('item:local-lyrics.desktop');
  const media = () => evalPage(() => window.__kemSmokeMedia());
  const liveOverlays = () => overlays.filter((win) => !win.isDestroyed());
  const marketDir = join(profile, 'market-packages');
  const localInstall = async (id) => {
    const inventory = JSON.parse(
      await readFile(join(marketDir, 'inventory.json'), 'utf8'),
    );
    const row = inventory.find((row) => row.id === id);
    assert.match(row?.directory ?? '', /^install-[a-f0-9-]+$/);
    return join(marketDir, row.directory);
  };

  const empty = await snapshot();
  for (const id of [player, lyrics]) checkRow(empty, id, undefined);
  await until(
    'empty tray',
    () => state.menu?.getMenuItemById('play-pause')?.enabled === false,
  );
  assert.ok(!(await has(playerNav)) && !(await has(lyricsNav)));
  assert.deepEqual(await media(), { urls: [], contexts: [], elements: [] });
  assert.equal(scopes.size, 0);
  pass('no music plugins, media, or caption scopes');

  stage = 'lyrics first';
  const lyricsRow = await install(archives[1], lyrics);
  await until('lyrics client explicitly waiting for dependencies', () =>
    evalPage(() =>
      [
        ...document.querySelectorAll('section[aria-label="Host 插件"] .plugin'),
      ].some(
        (row) =>
          row.querySelector('b')?.textContent === 'local-lyrics' &&
          row.textContent.includes('界面等待依赖'),
      ),
    ),
  );
  assert.ok(!(await has(playerNav)));
  assert.ok(!(await has(lyricsNav)));
  assert.equal(scopes.size, 0);
  assert.ok(!captionItem());
  pass('Host active, client waiting for player services');

  stage = 'install player and play';
  const playerRow = await install(archives[0], player);
  const version = playerRow.client.version;
  const installedDir = await localInstall(player);
  const dbFile = join(profile, 'local-player', 'library.sqlite3');
  assert.equal(
    readFileSync(dbFile).subarray(0, 15).toString(),
    'SQLite format 3',
  );
  await until(
    'both plugin views and lyrics tray contribution',
    async () =>
      (await has(playerNav)) &&
      (await has(lyricsNav)) &&
      captionItem()?.checked,
  );
  if (!contents.debugger.isAttached()) contents.debugger.attach();
  await playFixture(evalPage, until, contents.debugger, folder);
  const playing = await until('advancing audio with LRC', async () => {
    const current = await media();
    const index = current.elements.findIndex(
      (node) =>
        !node.paused && node.time > 0.15 && node.src?.startsWith('blob:'),
    );
    return (
      index >= 0 &&
      (await textInFooter()) && { ...current.elements[index], index }
    );
  });
  const caption = await until(
    'hidden real caption window displaying LRC',
    async () => {
      const [win] = liveOverlays();
      return (
        win &&
        !win.isVisible() &&
        (await win.webContents.executeJavaScript(
          'document.body.textContent',
        )) === lyricLine &&
        win
      );
    },
  );
  assert.equal(scopes.size, 1);
  assert.equal(state.tray.playbackState, 'playing');
  pass(
    `SQLite Host, Chromium playback (${playing.time.toFixed(2)} s), LRC footer and caption, tray contribution`,
  );

  stage = 'disable lyrics while playing';
  const before = (await media()).elements[playing.index].time;
  await toggle(lyrics, false);
  await until(
    'lyrics footer, nav, tray item, caption and native scope released',
    async () =>
      !(await has(lyricsNav)) &&
      !(await textInFooter()) &&
      !captionItem() &&
      caption.isDestroyed() &&
      scopes.size === 0,
  );
  const continued = await until('same audio still advancing', async () => {
    const current = (await media()).elements[playing.index];
    return (
      !current.paused &&
      current.src === playing.src &&
      current.time > before + 0.2 &&
      current
    );
  });
  assert.equal(state.tray.playbackState, 'playing');
  assert.ok(await has(playerNav));
  pass(
    `same audio advanced from ${before.toFixed(2)} s to ${continued.time.toFixed(2)} s`,
  );

  stage = 'uninstall player';
  await uninstall(player, version);
  await until('player view, media, object URLs and tray released', async () => {
    const current = await media();
    return (
      !(await has(playerNav)) &&
      !(await has(`${footer} button[aria-label="下一首"]`)) &&
      !(await has('style[data-plugin="kem-local-player"]')) &&
      current.elements[playing.index]?.paused &&
      current.elements.every((node) => !node.src) &&
      current.contexts.length > 0 &&
      current.contexts.every((context) => context === 'closed') &&
      current.urls.length === 0 &&
      state.tray?.hasPlayer === false &&
      state.tray.currentTrack === null
    );
  });
  checkCleanup(
    !existsSync(installedDir),
    `Uninstalled player package directory still exists: ${installedDir}`,
  );
  assert.ok(
    !existsSync(`${dbFile}-wal`) && !existsSync(`${dbFile}-shm`),
    'Host SQLite still has a live WAL',
  );
  await request(
    '/api/client-entry',
    { id: player, version, revision: playerRow.client.revision },
    404,
  );
  checkRow(await snapshot(), lyrics, 'disabled');
  pass(
    'client route removed, SQLite WAL closed, media/context/blob URLs released',
  );

  stage = 'reinstall player and re-enable lyrics';
  const reinstalled = await install(archives[0], player);
  assert.equal(reinstalled.client.revision, playerRow.client.revision);
  assert.notEqual(await localInstall(player), installedDir);
  await until('reinstalled playback controls', () =>
    has(`${footer} button[aria-label="下一首"]`),
  );
  assert.ok(!(await has(lyricsNav)) && !captionItem() && scopes.size === 0);
  await toggle(lyrics, true);
  await until(
    'lyrics reattached to replacement player',
    async () => (await has(lyricsNav)) && captionItem()?.checked,
  );
  if (!contents.debugger.isAttached()) contents.debugger.attach();
  await playFixture(evalPage, until, contents.debugger, folder);
  await until('fresh media element playing with LRC', async () => {
    const current = await media();
    return (
      current.elements.some(
        (node, i) => i !== playing.index && !node.paused && node.time > 0.15,
      ) &&
      (await textInFooter()) &&
      liveOverlays().length === 1 &&
      scopes.size === 1
    );
  });
  pass(
    'same tarball re-mounted in the same window, new playback and caption resources',
  );

  stage = 'final cleanup';
  await uninstall(player, version);
  await until(
    'lyrics returns to waiting when its player disappears',
    async () =>
      !(await has(playerNav)) &&
      !(await has(lyricsNav)) &&
      !captionItem() &&
      scopes.size === 0 &&
      liveOverlays().length === 0,
  );
  await uninstall(lyrics, lyricsRow.client.version);
  await until('all media closed and tray idle', async () => {
    const current = await media();
    return (
      current.elements.every((node) => node.paused && !node.src) &&
      current.urls.length === 0 &&
      current.contexts.every((context) => context === 'closed') &&
      state.tray?.hasPlayer === false
    );
  });
  const retainedPackages = (await readdir(marketDir)).filter((entry) =>
    entry.startsWith('install-'),
  );
  checkCleanup(
    retainedPackages.length === 0,
    `Package directories remain before Host shutdown: ${retainedPackages.join(', ')}`,
  );
  assert.equal(contents.isDestroyed(), false);
  assert.deepEqual(errors, []);
  pass(
    'both plugins unregistered, no live audio or caption resources, zero renderer/preload errors during the lifecycle',
  );
}

async function electronMain(root, artifact, npmCli, ...archives) {
  const electron = require('electron');
  const { app } = electron;
  const profile = join(await tempParent(root), 'profile');
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), profile);
  app.setPath('userData', profile);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  const folder = join(root, 'smoke-music');
  await mkdir(folder);
  await Promise.all([
    writeFile(join(folder, `${trackName}.wav`), silentWav()),
    writeFile(join(folder, `${trackName}.lrc`), `[00:00.00]${lyricLine}\n`),
    writeFile(
      join(profile, 'settings.json'),
      JSON.stringify({
        'local-player.fade': false,
        'local-lyrics.desktopCaption': true,
      }),
    ),
  ]);
  const mainFile = require.resolve(
    join(artifact, '.vite', 'build', 'main.cjs'),
  );
  console.log(
    `Electron ${process.versions.electron}; production Main, Preload, Host and Renderer`,
  );
  const state = instrumentDesktop(electron, mainFile, npmCli);
  try {
    await exercise(state, profile, archives, folder);
  } catch (error) {
    state.failures.push(String(error));
    console.warn(error);
    if (state.loaded && !state.main.isDestroyed()) {
      const body = await deadline(
        state.main.webContents.executeJavaScript(
          'document.body.innerText.slice(0, 1200)',
        ),
        3000,
        'renderer diagnostic',
      ).catch(String);
      console.warn(`Renderer body: ${body}`);
    }
  } finally {
    app.on('quit', () => {
      const hostExited =
        state.hostChildren.length === 1 && state.hostChildren[0].exitCode === 0;
      if (hostExited) console.log('PASS shutdown: real Host exited cleanly');
      else {
        const codes = state.hostChildren
          .map((child) => `${child.exitCode}/${child.signalCode}`)
          .join(', ');
        state.failures.push(`Host exit codes ${codes || 'unavailable'}`);
        console.warn(`FAIL shutdown: ${state.failures.at(-1)}`);
      }
      if (state.errors.length)
        console.warn(
          `FAIL desktop: ${state.errors.length} console or process errors`,
        );
      writeFileSync(
        join(root, 'result.json'),
        JSON.stringify([...state.failures, ...state.errors]),
      );
    });
    // app.quit() drives KEM's own before-quit Host shutdown IPC.
    app.quit();
  }
}

if (process.versions.electron) {
  const index = process.argv.indexOf(marker);
  assert.ok(index >= 0 && process.argv.length === index + 6, usage);
  // Electron's ready event must not wait for a top-level await in an ESM entry.
  void electronMain(...process.argv.slice(index + 1)).catch((error) => {
    console.error(error);
    require('electron').app.exit(1);
  });
} else {
  try {
    await launch(process.argv.slice(2));
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
