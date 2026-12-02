import assert from 'node:assert/strict';
import { execFile, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const require = createRequire(import.meta.url);
const script = fileURLToPath(import.meta.url);
const repo = resolve(dirname(script), '..');
const renderer = join(repo, 'dist', 'index.html');
const host = join(repo, '.vite', 'build', 'host.mjs');
const npmCli = () =>
  join(dirname(require.resolve('npm/package.json')), 'bin', 'npm-cli.js');
const usage =
  'Usage: node scripts/smoke-esm-plugins.mjs <local-player.tgz> <template.tgz> (after pnpm build)';
const nav = 'nav[aria-label="工作区导航"]';
const footer = 'footer[aria-label="插件底栏"]';
const plugins = [
  {
    id: 'local-player',
    label: '本地播放器',
    heading: '本地播放器',
    surface: `${footer} audio`,
  },
  { heading: '示例计数器', surface: `${footer} .label` },
];
const navItem = ({ label }) => `${nav} button[aria-label="${label}"]`;

async function waitFor(description, test, timeout = 15_000) {
  const end = Date.now() + timeout;
  do {
    const value = await test();
    if (value) return value;
    await delay(60);
  } while (Date.now() < end);
  throw new Error(`Timed out waiting for ${description}`);
}

function deadline(promise, ms, message) {
  const timer = new AbortController();
  return Promise.race([
    promise,
    delay(ms, undefined, { signal: timer.signal }).then(() => {
      throw new Error(message);
    }),
  ]).finally(() => timer.abort());
}

async function launch(args) {
  if (args.length === 1 && ['--help', '-h'].includes(args[0])) {
    console.log(usage);
    return;
  }
  assert.equal(args.length, 2, usage);
  const archives = args.map((path) => resolve(path));
  for (const file of [renderer, host, ...archives]) {
    assert.ok(
      await stat(file).then(
        (entry) => entry.isFile(),
        () => false,
      ),
      `Missing ${file}. ${usage}`,
    );
  }

  const temp = await realpath(tmpdir());
  const root = await realpath(await mkdtemp(join(temp, 'kem-esm-smoke-')));
  assert.equal(dirname(root), temp);
  assert.ok(basename(root).startsWith('kem-esm-smoke-'));
  try {
    const userData = join(root, 'electron');
    await mkdir(userData);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    delete env.NODE_OPTIONS;
    const child = spawn(
      require('electron'),
      [
        `--user-data-dir=${userData}`,
        script,
        '--electron-smoke',
        root,
        ...archives,
      ],
      { env, cwd: root, windowsHide: true, stdio: 'inherit' },
    );
    const closed = once(child, 'close');
    const stop = () => child.kill();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    try {
      const [code, signal] = await deadline(
        closed,
        180_000,
        'Electron smoke timed out',
      );
      assert.equal(code, 0, `Electron smoke failed (${signal ?? code})`);
    } finally {
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      if (child.exitCode === null && child.signalCode === null) child.kill();
      await closed.catch(() => {});
    }
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 150,
    });
  }
}

function startHost(profileDir) {
  const child = fork(host, ['null', join(profileDir, 'profile.json')], {
    // These are the same built Host bytes and Electron-as-Node runtime as desktop.
    execPath: process.execPath,
    execArgv: [],
    cwd: profileDir,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      KEM_NPM_CLI: npmCli(),
    },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    windowsHide: true,
  });
  const closed = once(child, 'close');
  // The Host may push shortcut updates before it reports readiness, so wait for
  // the ready message instead of assuming it is the first one.
  const ready = new Promise((resolve, reject) => {
    child.on('message', (message) => {
      if (message?.type === 'ready') resolve(message.connection);
      else
        assert.equal(
          message?.type,
          'shortcuts:apply',
          'Unexpected Host IPC before readiness',
        );
    });
    closed.then(([code]) =>
      reject(new Error(`Host exited before readiness (${code})`)),
    );
  });
  const connection = deadline(ready, 15_000, 'Built Host did not start');
  return {
    connection,
    async close() {
      if (child.connected) child.send('shutdown', () => {});
      try {
        await deadline(closed, 5_000, 'Host did not shut down');
      } catch (error) {
        // Never mask the assertion that triggered this cleanup.
        console.error(`Warning: ${error.message}`);
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await closed.catch(() => {});
      }
    },
  };
}

// Only the native desktop bridge is substituted. No fake gateway, module loader,
// import map, plugins, Svelte runtime, or renderer markup are involved.
const preload = `
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('kemDesktop', {
  connect: () => ipcRenderer.invoke('smoke:connect'),
  getAppearance: async () => ({
    'workbench.compactMode': false, 'workbench.darkMode': false,
    'workbench.colorTheme': 'cerberus', 'window.fontSize': 16, 'window.fontFamily': '',
  }),
  contributions: {
    open: () => ipcRenderer.invoke('smoke:scope', 'open'),
    close: key => ipcRenderer.invoke('smoke:scope', 'close', key),
    menu: key => ipcRenderer.invoke('smoke:scope', 'menu', key),
    caption: key => ipcRenderer.invoke('smoke:scope', 'caption', key),
    onAction: () => () => {},
  },
});
`;

function silentWav() {
  const size = 32_000; // 2 seconds of mono, 8 kHz, 16-bit PCM silence.
  const wav = Buffer.alloc(44 + size);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(size, 40);
  return wav;
}

// Neither supplied tarball contains an image, so pack a tiny private fixture
// offline to exercise URL resolution and image decoding over the same route.
async function packAssetProbe(root) {
  const id = 'kem-smoke-asset';
  const dir = join(root, id);
  const assets = join(dir, 'dist', 'assets');
  await mkdir(assets, { recursive: true });
  const name = 'smoke-asset.svg';
  await Promise.all([
    writeFile(
      join(dir, 'package.json'),
      JSON.stringify({
        name: id,
        version: '1.0.0',
        type: 'module',
        private: true,
        kem: { manifest: './manifest.json' },
      }),
    ),
    writeFile(
      join(dir, 'manifest.json'),
      JSON.stringify({
        id,
        apiVersion: 1,
        title: id,
        host: './host.mjs',
        client: { root: './dist', entry: './client.js', label: id },
      }),
    ),
    writeFile(join(dir, 'host.mjs'), 'export default function () {}'),
    writeFile(
      join(dir, 'dist', 'client.js'),
      `
export default function (ctx) {
  ctx.effect(() => {
    const image = new Image();
    image.id = ${JSON.stringify(id)};
    image.src = new URL('./assets/${name}', import.meta.url).href;
    document.body.append(image);
    return () => image.remove();
  });
}
`,
    ),
    writeFile(
      join(assets, name),
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="green"/></svg>',
    ),
  ]);
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      npmCli(),
      'pack',
      '--offline',
      '--ignore-scripts',
      '--json',
      '--userconfig=' + join(root, 'unused-user-npmrc'),
      '--globalconfig=' + join(root, 'unused-global-npmrc'),
      '--cache=' + join(root, 'pack-cache'),
      '--pack-destination=' + root,
    ],
    {
      cwd: dir,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        ...(process.env.SystemRoot && { SystemRoot: process.env.SystemRoot }),
      },
      windowsHide: true,
      timeout: 20_000,
    },
  );
  return { id, file: join(root, JSON.parse(stdout)[0].filename), name };
}

async function runInElectron(root, archives) {
  const { app, BrowserWindow, ipcMain, session } = require('electron');
  // Refuse manual/internal invocation with an existing profile or arbitrary root.
  assert.equal(realpathSync(dirname(root)), realpathSync(tmpdir()));
  assert.ok(basename(root).startsWith('kem-esm-smoke-'));
  const userData = join(root, 'electron');
  assert.equal(app.commandLine.getSwitchValue('user-data-dir'), userData);
  app.setPath('userData', userData);
  app.commandLine.appendSwitch('disable-background-networking');
  app.commandLine.appendSwitch('no-proxy-server');
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.on('window-all-closed', () => {}); // Wait for Host cleanup before app.exit().
  await app.whenReady();

  const profile = join(root, 'host');
  const preloadFile = join(root, 'preload.cjs');
  const audioFile = join(root, 'smoke-silence.wav');
  await Promise.all([
    mkdir(profile),
    writeFile(preloadFile, preload),
    writeFile(audioFile, silentWav()),
  ]);
  const assetProbe = await packAssetProbe(root);
  const proc = startHost(profile);
  let win;
  try {
    const connection = await proc.connection;
    assert.match(connection.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
    const desktop = session.defaultSession;
    const blocked = [];
    desktop.webRequest.onBeforeRequest(
      { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      ({ url }, done) => {
        const allowed = new URL(url).origin === connection.endpoint;
        if (!allowed) blocked.push(new URL(url).origin);
        done({ cancel: !allowed });
      },
    );
    desktop.setPermissionRequestHandler((_sender, _permission, done) =>
      done(false),
    );
    win = new BrowserWindow({
      show: false,
      width: 1040,
      height: 740,
      webPreferences: {
        preload: preloadFile,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
      },
    });
    const contents = win.webContents;
    contents.setAudioMuted(true);
    const scopes = new Set();
    let nextScope = 0;
    function verifySender(event) {
      assert.equal(event.sender, contents);
      assert.equal(event.senderFrame, contents.mainFrame);
    }
    ipcMain.handle('smoke:connect', (event) => {
      verifySender(event);
      return connection;
    });
    ipcMain.handle('smoke:scope', (event, op, key) => {
      verifySender(event);
      if (op === 'open') {
        const scope = String(++nextScope);
        scopes.add(scope);
        return scope;
      }
      assert.ok(scopes.has(key), `Unknown desktop scope for ${op}`);
      if (op === 'close') scopes.delete(key);
    });
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    await exercise(win, connection, archives, audioFile, assetProbe);
    assert.deepEqual(
      blocked,
      [],
      'Renderer attempted non-Host network requests',
    );
    assert.equal(
      scopes.size,
      0,
      'Native bridge scopes leaked after plugin uninstall',
    );
  } finally {
    if (win && !win.isDestroyed()) win.destroy();
    await proc.close();
  }
}

async function exercise(
  win,
  { endpoint, token },
  archives,
  audioFile,
  assetProbe,
) {
  const { webContents: contents } = win;
  const errors = [];
  const modules = new Set();
  const resources = new Map();
  const requests = new Map();
  const broken = [];
  const statuses = [];
  const origins = new Map();
  contents.on('console-message', ({ level, message }) => {
    if (level === 'error') errors.push(message);
  });
  contents.on('render-process-gone', (_event, { reason }) =>
    errors.push(`Renderer exited: ${reason}`),
  );
  await deadline(
    win.loadFile(renderer),
    15_000,
    'Loading built Renderer timed out',
  );
  const cdp = contents.debugger;
  cdp.attach();
  cdp.on('message', (_event, method, data) => {
    if (method === 'Debugger.scriptParsed' && data.isModule)
      modules.add(data.url);
    if (method === 'Network.responseReceived')
      resources.set(data.response.url, data);
    if (method === 'Network.requestWillBeSent')
      requests.set(data.requestId, data.request.url);
    if (method === 'Network.requestWillBeSentExtraInfo')
      origins.set(
        data.requestId,
        Object.entries(data.headers).find(
          ([key]) => key.toLowerCase() === 'origin',
        )?.[1],
      );
    if (method === 'Network.responseReceivedExtraInfo') {
      const url = requests.get(data.requestId);
      if (url?.startsWith(endpoint + '/api/client-resource/'))
        statuses.push({
          url,
          origin: origins.get(data.requestId),
          status: data.statusCode,
          type: Object.entries(data.headers).find(
            ([key]) => key.toLowerCase() === 'content-type',
          )?.[1],
        });
    }
    if (method === 'Network.loadingFailed') {
      const url = requests.get(data.requestId);
      if (url?.startsWith(endpoint))
        broken.push({
          url,
          error: data.errorText,
          cors: data.corsErrorStatus,
          reason: data.blockedReason,
        });
    }
  });
  await deadline(
    cdp.sendCommand('Debugger.enable'),
    10_000,
    'Chromium Debugger.enable timed out',
  );
  await deadline(
    cdp.sendCommand('Network.enable'),
    10_000,
    'Chromium Network.enable timed out',
  );

  const evaluate = (fn, ...args) =>
    contents.executeJavaScript(`(${fn})(...${JSON.stringify(args)})`);
  async function check(label, fn, ...args) {
    try {
      return await waitFor(label, () => {
        assert.deepEqual(errors, [], 'Renderer errors');
        return evaluate(fn, ...args);
      });
    } catch (error) {
      const page = await evaluate(() =>
        document.body.innerText.slice(-1800),
      ).catch(() => '(unavailable)');
      throw new Error(
        `${label}\n${page}\nRenderer diagnostics: ${JSON.stringify({ errors, broken, statuses })}`,
        { cause: error },
      );
    }
  }
  async function click(selector, text) {
    await check(
      `click ${text ?? selector}`,
      (selector, text) => {
        const button = [...document.querySelectorAll(selector)].find(
          (el) => !el.disabled && (!text || el.textContent.trim() === text),
        );
        if (!button) return false;
        button.click();
        return true;
      },
      selector,
      text,
    );
  }
  async function fileInput(selector, file) {
    await check(
      `file input ${selector}`,
      (selector) => document.querySelector(selector)?.disabled === false,
      selector,
    );
    const { root } = await cdp.sendCommand('DOM.getDocument');
    const { nodeId } = await cdp.sendCommand('DOM.querySelector', {
      nodeId: root.nodeId,
      selector,
    });
    assert.ok(nodeId, `Cannot find ${selector}`);
    await cdp.sendCommand('DOM.setFileInputFiles', { nodeId, files: [file] });
  }
  async function gateway(path, method = 'GET', body) {
    const response = await fetch(endpoint + path, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body && { 'Content-Type': 'application/json' }),
      },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    assert.ok(
      response.ok,
      `${method} ${path}: HTTP ${response.status} ${response.ok ? '' : await response.text()}`,
    );
    return response.json();
  }
  async function hostState(plugin, state) {
    const snapshot = await gateway('/api/runtime');
    const row = snapshot.plugins.find(({ id }) => id === plugin.id);
    const graph = snapshot.clientGraph.entries.find(
      ({ id }) => id === plugin.id,
    );
    if (state) {
      assert.equal(row?.state, state, `Host state of ${plugin.id}`);
      assert.equal(row.source, 'local');
      assert.equal(row.managed, true);
      assert.ok(!row.clientError, `${plugin.id}: ${row.clientError}`);
    } else assert.equal(row, undefined, `${plugin.id} survived uninstall`);
    if (state === 'active') {
      assert.equal(
        graph?.kind,
        'market',
        `${plugin.id} is not a real market client`,
      );
      assert.ok(graph.version && graph.revision);
    } else
      assert.equal(
        graph,
        undefined,
        `${plugin.id} is in inactive client graph`,
      );
    return graph;
  }
  async function manager(plugin, expected) {
    await click(`${nav} button[aria-label="插件"]`);
    await check(
      `${plugin.id} renderer status: ${expected}`,
      (id, expected) => {
        const cards = [...document.querySelectorAll('.plugin-card')];
        const card = cards.find(
          (el) => el.querySelector('strong')?.textContent.trim() === id,
        );
        const failure = cards.find(
          (el) => el.querySelector('.badge')?.textContent.trim() === '界面失败',
        );
        if (failure) throw new Error(`clientError: ${failure.innerText}`);
        return expected
          ? card?.querySelector('.badge')?.textContent.trim() === expected
          : !card;
      },
      plugin.id,
      expected,
    );
  }
  async function shown(plugin) {
    await click(navItem(plugin));
    await check(
      `${plugin.id} mounted page and footer`,
      (heading, surface) =>
        document.querySelector('main h1')?.textContent.trim() === heading &&
        !!document.querySelector(surface),
      plugin.heading,
      plugin.surface,
    );
  }
  async function gone(plugin) {
    await check(
      `${plugin.id} removed active view, navigation and footer`,
      (heading, button, surface) =>
        document.querySelector('main h1')?.textContent.trim() !== heading &&
        !document.querySelector(button) &&
        !document.querySelector(surface),
      plugin.heading,
      navItem(plugin),
      plugin.surface,
    );
  }
  async function playerOnMount() {
    await fileInput('main input[type="file"][accept*="audio/"]', audioFile);
    await check(
      'player onMount attached real audio and shared the selected track with the footer',
      (footer, name) => {
        const region = document.querySelector(footer);
        const audio = region?.querySelector('audio');
        return (
          audio?.currentSrc.startsWith('blob:') &&
          audio.readyState >= 1 &&
          region.textContent.includes(name)
        );
      },
      footer,
      basename(audioFile),
    );
  }
  async function counterInteraction() {
    const previous = Number(
      await evaluate(
        () => document.querySelector('main [aria-live="polite"]')?.textContent,
      ),
    );
    assert.ok(Number.isInteger(previous), 'Counter page has no numeric state');
    await click(`${footer} button`, '加一');
    await check(
      'counter footer click updated live page and footer through the shared store',
      (footer, expected) =>
        document
          .querySelector('main [aria-live="polite"]')
          ?.textContent.trim() === expected &&
        document.querySelector(`${footer} .label b`)?.textContent.trim() ===
          expected,
      footer,
      String(previous + 1),
    );
  }
  function nativeModules(plugin, graph) {
    const prefix = `${endpoint}/api/client-resource/${[plugin.id, graph.version, graph.revision].map(encodeURIComponent).join('/')}/`;
    const loaded = [...modules].filter((url) => url.startsWith(prefix));
    const entry = loaded.find((url) =>
      new URL(url).pathname.endsWith('/client.js'),
    );
    assert.ok(
      entry,
      `${plugin.id} entry was not parsed as a native ESM module from the real Host`,
    );
    for (const url of loaded) {
      const data = resources.get(url);
      assert.equal(
        data?.response.status,
        200,
        `${plugin.id} did not load ${new URL(url).pathname}`,
      );
      assert.match(
        data.response.mimeType,
        /(?:java|ecma)script/,
        `${plugin.id} module MIME`,
      );
    }
    const chunks = loaded.filter((url) => url !== entry);
    return { entry, chunks };
  }

  async function install(file) {
    console.log(`Importing ${basename(file)} through built Renderer`);
    await click(`${nav} button[aria-label="插件"]`);
    await fileInput('input[type="file"][accept=".tgz"]', file);
    await check(
      'confirmation contains the selected tarball name',
      (name) =>
        document.querySelector('.import-confirm strong')?.textContent === name,
      basename(file),
    );
    await click('.import-confirm button', '确认安装');
  }

  // Import both before mutation, so their market modules and Svelte surfaces coexist.
  for (const [i, plugin] of plugins.entries()) {
    await install(archives[i]);
    if (i === 1) {
      // A scaffolded copy carries its own ID and rail label in the manifest.
      const row = await waitFor('template installed in the Host', async () => {
        const snapshot = await gateway('/api/runtime');
        return snapshot.plugins.find(
          (row) => row.source === 'local' && row.id !== plugins[0].id,
        );
      });
      assert.ok(row.client?.label, 'Template client has no rail label');
      Object.assign(plugin, { id: row.id, label: row.client.label });
    }
    await manager(plugin, '运行中');
    const graph = await hostState(plugin, 'active');
    await shown(plugin);
    await (i === 0 ? playerOnMount() : counterInteraction());
    const { chunks } = nativeModules(plugin, graph);
    assert.ok(
      chunks.length,
      `${plugin.id} did not load a relative ESM chunk from the Host`,
    );
    console.log(
      `${plugin.id}: native ESM entry and ${chunks.length} relative module(s)`,
    );
  }

  for (const [i, plugin] of plugins.entries()) {
    const other = plugins[1 - i];
    await shown(plugin);
    // Mutate out of band with the plugin's page active: removal must reach the
    // Renderer over the live snapshot stream, not via a manual page reload.
    await gateway(`/api/runtime/${plugin.id}/disable`, 'POST');
    await gone(plugin);
    if (i === 0) await shown(other);
    await manager(plugin, '已停用');
    await hostState(plugin, 'disabled');

    await gateway(`/api/runtime/${plugin.id}/enable`, 'POST');
    await manager(plugin, '运行中');
    const graph = await hostState(plugin, 'active');
    await shown(plugin);
    await (i === 0 ? playerOnMount() : counterInteraction());

    await gateway('/api/market/uninstall', 'POST', {
      id: plugin.id,
      version: graph.version,
    });
    await gone(plugin);
    if (i === 0) await shown(other);
    await manager(plugin, null);
    await hostState(plugin);
    console.log(
      `${plugin.id}: disable, re-enable and uninstall reconciled in Chromium`,
    );
  }
  await install(assetProbe.file);
  await manager(assetProbe, '运行中');
  const graph = await hostState(assetProbe, 'active');
  const { entry } = nativeModules(assetProbe, graph);
  const image = new URL('./assets/' + assetProbe.name, entry).href;
  await check(
    'relative SVG asset loaded and decoded in Chromium',
    (id, url) => {
      const img = document.getElementById(id);
      return img?.src === url && img.naturalWidth === 16;
    },
    assetProbe.id,
    image,
  );
  const response = resources.get(image)?.response;
  assert.equal(response?.status, 200);
  assert.equal(response.mimeType, 'image/svg+xml');
  await gateway('/api/market/uninstall', 'POST', {
    id: assetProbe.id,
    version: graph.version,
  });
  await check(
    'fixture removed its image on uninstall',
    (id) => !document.getElementById(id),
    assetProbe.id,
  );
  await manager(assetProbe, null);
  await hostState(assetProbe);
  assert.deepEqual(errors, [], 'Renderer errors');
  console.log('Asset fixture: relative SVG resolved and decoded from the Host');
  console.log(
    'PASS: both packed market clients mounted and disposed without clientError',
  );
}

if (process.versions.electron) {
  const { app } = require('electron');
  const marker = process.argv.indexOf('--electron-smoke');
  assert.ok(
    marker >= 0 && process.argv.length === marker + 4,
    'Run the smoke with Node.js',
  );
  // Do not top-level await app.whenReady(): Electron emits ready after the
  // ESM entry module finishes evaluating.
  void runInElectron(
    process.argv[marker + 1],
    process.argv.slice(marker + 2),
  ).then(
    () => app.exit(0),
    (error) => {
      console.error(error);
      app.exit(1);
    },
  );
} else {
  try {
    await launch(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
