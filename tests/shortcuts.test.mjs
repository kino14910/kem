import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootHost } from '../src/host/runtime.ts';
import { startGateway } from '../src/host/gateway.ts';
import { createGlobalShortcutRegistrar } from '../src/desktop/shortcuts.ts';
import { createSettingsFile } from '../src/desktop/settings-file.ts';
import { DEFAULT_PROXY_SETTINGS } from '../src/shared/proxy-settings.ts';
import {
  acceleratorFromKeyboardEvent,
  defaultShortcutSettings,
  formatAccelerator,
  normalizeAccelerator,
  normalizeShortcutSettings,
} from '../src/shared/shortcuts.ts';

async function profile() {
  const directory = await mkdtemp(join(tmpdir(), 'kem-shortcuts-'));
  return { directory, file: join(directory, 'profile.json') };
}

function musicPlugin(calls, defaultApp = 'Ctrl+Shift+P') {
  return {
    id: 'music',
    apiVersion: 1,
    author: 'test',
    version: '1.0.0',
    description: 'Music player',
    host: {
      inject: ['shortcuts'],
      apply(ctx) {
        ctx.shortcuts.register({
          id: 'play',
          title: '播放 / 暂停',
          defaultAccelerator: defaultApp,
          defaultGlobalAccelerator: 'Alt+Shift+P',
          onTrigger: () => calls.push('play'),
        });
        ctx.shortcuts.register({
          id: 'next',
          title: '下一首',
          description: '切换到下一首',
          defaultAccelerator: 'Ctrl+Shift+Right',
          defaultGlobalAccelerator: 'Alt+Shift+Right',
          onTrigger: () => calls.push('next'),
        });
        ctx.shortcuts.register({
          id: 'panel',
          title: '切换面板',
          defaultAccelerator: 'Ctrl+Alt+L',
          allowGlobal: false,
          onTrigger: () => calls.push('panel'),
        });
      },
    },
  };
}

function byKey(snapshot, key) {
  return snapshot.shortcuts.items.find((item) => item.key === key);
}

test('accelerators normalize, validate and format per platform', () => {
  assert.equal(normalizeAccelerator('ctrl + shift + p'), 'Ctrl+Shift+P');
  assert.equal(normalizeAccelerator('Shift+p'), undefined);
  assert.equal(normalizeAccelerator('Ctrl'), undefined);
  assert.equal(normalizeAccelerator('Ctrl+F24'), 'Ctrl+F24');
  assert.equal(normalizeAccelerator('Ctrl+ArrowUp'), 'Ctrl+Up');
  assert.equal(normalizeAccelerator('Ctrl+;'), 'Ctrl+;');
  assert.equal(normalizeAccelerator('Ctrl+Backspace'), 'Ctrl+Backspace');
  assert.equal(normalizeAccelerator('Alt+F4'), undefined);
  assert.equal(normalizeAccelerator('Ctrl+Alt+Delete'), undefined);
  assert.equal(normalizeAccelerator('Ctrl+MediaPlayPause'), undefined);
  assert.equal(normalizeAccelerator('Meta+Shift+S'), 'Shift+Meta+S');
  assert.equal(normalizeAccelerator('CommandOrControl+K', 'win32'), 'Ctrl+K');
  assert.equal(normalizeAccelerator('CommandOrControl+K', 'darwin'), 'Meta+K');

  assert.equal(formatAccelerator('Ctrl+Shift+P', 'win32'), 'Ctrl+Shift+P');
  assert.equal(formatAccelerator('Ctrl+Shift+P', 'darwin'), '⌃⇧P');
  assert.equal(formatAccelerator('Shift+Meta+S', 'darwin'), '⇧⌘S');
  assert.equal(formatAccelerator('Shift+Meta+S', 'win32'), 'Shift+Win+S');
  assert.equal(formatAccelerator('Ctrl+Up', 'win32'), 'Ctrl+Up');
  assert.equal(formatAccelerator('Ctrl+Up', 'darwin'), '⌃↑');
});

test('keyboard strokes use physical keys and reject modifier-only or typing combos', () => {
  assert.deepEqual(
    acceleratorFromKeyboardEvent({
      code: 'KeyP',
      key: 'p',
      ctrlKey: true,
      shiftKey: true,
    }),
    { type: 'complete', accelerator: 'Ctrl+Shift+P' },
  );
  assert.equal(
    acceleratorFromKeyboardEvent({
      code: 'Semicolon',
      key: ':',
      ctrlKey: true,
      shiftKey: true,
    }).accelerator,
    'Ctrl+Shift+;',
  );
  assert.equal(
    acceleratorFromKeyboardEvent({ code: 'F10', key: 'F10' }).accelerator,
    'F10',
  );
  assert.equal(
    acceleratorFromKeyboardEvent({
      code: 'ShiftLeft',
      key: 'Shift',
      shiftKey: true,
    }).type,
    'modifier',
  );
  assert.equal(
    acceleratorFromKeyboardEvent({ code: 'KeyA', key: 'a' }).reason,
    'missing-modifier',
  );
  assert.equal(
    acceleratorFromKeyboardEvent({
      code: 'MediaPlayPause',
      key: 'MediaPlayPause',
    }).reason,
    'media-key',
  );
  assert.equal(
    acceleratorFromKeyboardEvent({ code: 'KeyA', key: 'a', isComposing: true })
      .type,
    'ignore',
  );
});

test('stored settings normalize overrides and preserve explicit clearing', () => {
  assert.deepEqual(
    normalizeShortcutSettings(undefined),
    defaultShortcutSettings(),
  );
  const settings = normalizeShortcutSettings({
    version: 99,
    globalEnabled: true,
    mediaKeysEnabled: true,
    bindings: {
      'music/play': { app: 'ctrl+shift+p', global: '' },
      'music/next': { app: 'Shift+A', global: 'Ctrl+Alt+Delete' },
      '../bad': { app: 'Ctrl+K' },
      'music/panel': 'nope',
    },
  });
  assert.equal(settings.version, 1);
  assert.equal(settings.globalEnabled, true);
  assert.equal(settings.mediaKeysEnabled, true);
  assert.deepEqual(settings.bindings['music/play'], {
    app: 'Ctrl+Shift+P',
    global: '',
  });
  assert.equal(settings.bindings['music/next'], undefined);
  assert.equal(settings.bindings['../bad'], undefined);
});

test('settings.json round-trips the shortcuts object', async () => {
  const { directory } = await profile();
  const file = createSettingsFile(directory);
  await file.write(
    {
      shortcuts: {
        version: 1,
        globalEnabled: true,
        mediaKeysEnabled: false,
        bindings: { 'music/play': { app: 'Ctrl+Shift+P' } },
      },
    },
    DEFAULT_PROXY_SETTINGS,
  );
  const stored = await file.readShortcuts();
  assert.equal(stored.globalEnabled, true);
  assert.equal(stored.mediaKeysEnabled, false);
  assert.deepEqual(stored.bindings['music/play'], { app: 'Ctrl+Shift+P' });
});

test('plugin shortcuts register, trigger, persist overrides and release on unload', async (t) => {
  const { directory, file } = await profile();
  await writeFile(
    join(directory, 'settings.json'),
    JSON.stringify({
      shortcuts: {
        version: 1,
        globalEnabled: true,
        mediaKeysEnabled: false,
        bindings: { 'music/play': { app: 'Ctrl+Alt+M' } },
      },
    }),
  );
  const calls = [];
  const applied = [];
  const options = {
    async applyGlobalShortcuts(items) {
      applied.push(items.map((item) => item.accelerator).sort());
      return items.map((item) =>
        item.accelerator === 'Alt+Shift+Right'
          ? { ...item, ok: false, error: '系统拒绝注册' }
          : { ...item, ok: true },
      );
    },
  };
  const host = await bootHost(file, { music: musicPlugin(calls) }, options);
  t.after(() => host.dispose());

  let snapshot = host.snapshot();
  assert.equal(byKey(snapshot, 'kem/open-settings').appAccelerator, 'Ctrl+,');
  const play = byKey(snapshot, 'music/play');
  assert.equal(play.appAccelerator, 'Ctrl+Alt+M');
  assert.equal(play.defaultAppAccelerator, 'Ctrl+Shift+P');
  assert.equal(play.globalAccelerator, 'Alt+Shift+P');
  assert.equal(play.globalStatus, 'registered');
  const next = byKey(snapshot, 'music/next');
  assert.equal(next.globalStatus, 'failed');
  assert.equal(next.globalError, '系统拒绝注册');
  const panel = byKey(snapshot, 'music/panel');
  assert.equal(panel.allowGlobal, false);
  assert.equal(panel.globalAccelerator, '');
  assert.equal(panel.globalStatus, 'unavailable');

  assert.deepEqual(applied.at(-1), ['Alt+Shift+P', 'Alt+Shift+Right']);

  assert.deepEqual(await host.triggerShortcut('music/play', 'app'), {
    ok: true,
  });
  assert.deepEqual(calls, ['play']);
  assert.equal((await host.triggerShortcut('music/next', 'global')).ok, false);
  assert.deepEqual(await host.triggerShortcut('music/play', 'global'), {
    ok: true,
  });
  assert.deepEqual(calls, ['play', 'play']);

  await host.setEnabled('music', false);
  snapshot = host.snapshot();
  assert.equal(byKey(snapshot, 'music/play'), undefined);
  assert.deepEqual(applied.at(-1), []);
  assert.equal((await host.triggerShortcut('music/play', 'app')).ok, false);

  await host.setEnabled('music', true);
  snapshot = host.snapshot();
  assert.equal(byKey(snapshot, 'music/play').appAccelerator, 'Ctrl+Alt+M');
  assert.deepEqual(applied.at(-1), ['Alt+Shift+P', 'Alt+Shift+Right']);

  // Turning the app switch off unregisters every global shortcut.
  await writeFile(
    join(directory, 'settings.json'),
    JSON.stringify({
      shortcuts: {
        version: 1,
        globalEnabled: false,
        mediaKeysEnabled: false,
        bindings: { 'music/play': { app: 'Ctrl+Alt+M' } },
      },
    }),
  );
  snapshot = await host.refreshShortcutSettings();
  assert.equal(snapshot.shortcuts.globalEnabled, false);
  assert.deepEqual(applied.at(-1), []);
  assert.equal(byKey(snapshot, 'music/play').globalStatus, 'disabled');
  // Application shortcuts stay active while global registration is off.
  assert.deepEqual(await host.triggerShortcut('music/play', 'app'), {
    ok: true,
  });

  // Turning it back on re-registers from the current effective configuration.
  await writeFile(
    join(directory, 'settings.json'),
    JSON.stringify({
      shortcuts: {
        version: 1,
        globalEnabled: true,
        mediaKeysEnabled: false,
        bindings: { 'music/play': { app: 'Ctrl+Alt+M' } },
      },
    }),
  );
  snapshot = await host.refreshShortcutSettings();
  assert.equal(snapshot.shortcuts.globalEnabled, true);
  assert.deepEqual(applied.at(-1), ['Alt+Shift+P', 'Alt+Shift+Right']);
});

test('user overrides survive a plugin upgrade while defaults change', async () => {
  const { directory, file } = await profile();
  await writeFile(
    join(directory, 'settings.json'),
    JSON.stringify({
      shortcuts: {
        version: 1,
        globalEnabled: false,
        mediaKeysEnabled: false,
        bindings: { 'music/play': { app: 'Ctrl+Alt+M' } },
      },
    }),
  );
  const calls = [];
  const first = await bootHost(file, { music: musicPlugin(calls) });
  assert.equal(
    byKey(first.snapshot(), 'music/play').appAccelerator,
    'Ctrl+Alt+M',
  );
  await first.dispose();

  const upgraded = {
    ...musicPlugin(calls, 'Ctrl+Shift+Z'),
    version: '2.0.0',
  };
  const second = await bootHost(file, { music: upgraded });
  try {
    const play = byKey(second.snapshot(), 'music/play');
    assert.equal(play.appAccelerator, 'Ctrl+Alt+M');
    assert.equal(play.defaultAppAccelerator, 'Ctrl+Shift+Z');
  } finally {
    await second.dispose();
  }
});

test('duplicate accelerators report conflicts and do not dispatch', async () => {
  const calls = [];
  const host = await bootHost(undefined, {
    clash: {
      apiVersion: 1,
      author: 'test',
      version: '1.0.0',
      description: 'Clash',
      host: {
        inject: ['shortcuts'],
        apply(ctx) {
          ctx.shortcuts.register({
            id: 'first',
            title: 'First',
            defaultAccelerator: 'Ctrl+Shift+K',
            onTrigger: () => calls.push('first'),
          });
          ctx.shortcuts.register({
            id: 'second',
            title: 'Second',
            defaultAccelerator: 'Ctrl+Shift+K',
            onTrigger: () => calls.push('second'),
          });
        },
      },
    },
  });
  try {
    const first = byKey(host.snapshot(), 'clash/first');
    const second = byKey(host.snapshot(), 'clash/second');
    assert.deepEqual(first.conflict.app, ['clash/second']);
    assert.deepEqual(second.conflict.app, ['clash/first']);
    assert.equal((await host.triggerShortcut('clash/first', 'app')).ok, false);
    assert.deepEqual(calls, []);
  } finally {
    await host.dispose();
  }
});

test('different plugins may reuse the same shortcut id', async () => {
  const calls = [];
  const plugin = (id, accelerator) => ({
    apiVersion: 1,
    author: 'test',
    version: '1.0.0',
    description: id,
    host: {
      inject: ['shortcuts'],
      apply(ctx) {
        ctx.shortcuts.register({
          id: 'toggle',
          title: id,
          defaultAccelerator: accelerator,
          onTrigger: () => calls.push(id),
        });
      },
    },
  });
  const host = await bootHost(undefined, {
    alpha: plugin('alpha', 'Ctrl+Alt+1'),
    beta: plugin('beta', 'Ctrl+Alt+2'),
  });
  try {
    assert.ok(byKey(host.snapshot(), 'alpha/toggle'));
    assert.ok(byKey(host.snapshot(), 'beta/toggle'));
    assert.deepEqual(await host.triggerShortcut('alpha/toggle', 'app'), {
      ok: true,
    });
    assert.deepEqual(await host.triggerShortcut('beta/toggle', 'app'), {
      ok: true,
    });
    assert.deepEqual(calls, ['alpha', 'beta']);
  } finally {
    await host.dispose();
  }
});

test('gateway dispatches application shortcut triggers with the bearer token', async () => {
  const calls = [];
  const gateway = await startGateway('http://localhost:5173', undefined, {
    music: musicPlugin(calls),
  });
  try {
    const endpoint = gateway.connection.endpoint;
    const token = gateway.connection.token;
    const unauthorized = await fetch(
      `${endpoint}/api/shortcuts/trigger?key=music%2Fplay`,
      { method: 'POST' },
    );
    assert.equal(unauthorized.status, 401);

    const response = await fetch(
      `${endpoint}/api/shortcuts/trigger?key=music%2Fplay`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.deepEqual(calls, ['play']);

    const invalid = await fetch(
      `${endpoint}/api/shortcuts/trigger?key=not-a-shortcut`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      },
    );
    assert.equal(invalid.status, 400);
  } finally {
    await gateway.close();
  }
});

test('global registrar diffs desired state and reports conflicts', () => {
  const callbacks = new Map();
  const calls = [];
  const backend = {
    register(accelerator, callback) {
      if (accelerator === 'Ctrl+Alt+X') return false;
      callbacks.set(accelerator, callback);
      return true;
    },
    unregister(accelerator) {
      callbacks.delete(accelerator);
    },
  };
  const registrar = createGlobalShortcutRegistrar(
    backend,
    (key) => calls.push(key),
    'win32',
  );

  let results = registrar.apply([
    { key: 'music/play', accelerator: 'Ctrl+Alt+P' },
    { key: 'music/next', accelerator: 'Ctrl+Alt+P' },
    { key: 'music/fail', accelerator: 'Ctrl+Alt+X' },
  ]);
  assert.deepEqual(
    results.map(({ key, ok }) => [key, ok]),
    [
      ['music/play', true],
      ['music/next', false],
      ['music/fail', false],
    ],
  );
  assert.equal(results[1].error, '快捷键冲突');
  assert.equal(callbacks.size, 1);
  callbacks.get('Ctrl+Alt+P')();
  assert.deepEqual(calls, ['music/play']);

  results = registrar.apply([{ key: 'music/next', accelerator: 'Ctrl+Alt+N' }]);
  assert.deepEqual(results, [
    { key: 'music/next', accelerator: 'Ctrl+Alt+N', ok: true },
  ]);
  assert.equal(callbacks.has('Ctrl+Alt+P'), false);
  assert.equal(callbacks.has('Ctrl+Alt+N'), true);

  assert.throws(() =>
    registrar.apply([{ key: 'music/bad', accelerator: 'Ctrl+MediaPlayPause' }]),
  );
  registrar.release();
  assert.equal(callbacks.size, 0);
});
