import type { Session } from 'electron';
import {
  createSettingsFile,
  pluginSettingPatch,
  proxyKeys,
} from './settings-file.ts';
import { validateAppearance } from '../shared/appearance.ts';
import {
  DEFAULT_PROXY_SETTINGS,
  normalizeProxySettings,
  toProxyConfig,
  type ProxySettingsDto,
} from '../shared/proxy-settings.ts';
import { isDesktopShortcutKey } from './shortcuts.ts';
import {
  normalizeAccelerator,
  shortcutPlatform,
  type ShortcutScope,
  type ShortcutSettings,
} from '../shared/shortcuts.ts';

function checkWriteAccess(authorize?: () => boolean) {
  if (authorize && !authorize()) throw new Error('设置写入来源已失效');
}

/** Serialize writes to the shared settings file and Electron session changes. */
export function createProxyService(
  session: Pick<Session, 'setProxy' | 'resolveProxy'>,
  directory: string,
) {
  const file = createSettingsFile(directory);
  let current = DEFAULT_PROXY_SETTINGS;
  let pending = Promise.resolve();
  function enqueue<T>(op: () => Promise<T>) {
    const result = pending.then(op);
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  async function snapshot(): Promise<ProxySettingsDto> {
    const resolved = await session
      .resolveProxy('https://api.github.com/')
      .catch(() => '');
    return {
      ...current,
      ...(resolved.trim() && { resolved: resolved.trim() }),
    };
  }
  return {
    initialize: () =>
      enqueue(async () => {
        try {
          current = await file.readProxy();
        } catch (error) {
          console.warn('Could not read settings', error);
        }
        await session.setProxy(toProxyConfig(current));
      }),
    getAppearance: () => enqueue(file.readAppearance),
    setAppearance: (value: unknown, authorize?: () => boolean) =>
      enqueue(async () => {
        checkWriteAccess(authorize);
        const next = validateAppearance(value);
        await file.write(next, current);
        return next;
      }),
    get: () => enqueue(snapshot),
    getDevPlugin: () =>
      enqueue(async () => ({ directories: await file.readDevPlugins() })),
    setDevPlugin: (directories: string[], authorize?: () => boolean) =>
      enqueue(async () => {
        checkWriteAccess(authorize);
        await file.write(
          {
            'plugins.devDirectories': directories.length
              ? directories
              : undefined,
            'plugins.devDirectory': undefined,
          },
          current,
        );
        return { directories };
      }),
    /** Persist one plugin setting; leftover keys from removed plugins are kept. */
    setPluginSetting: (
      key: unknown,
      value: unknown,
      authorize?: () => boolean,
    ) =>
      enqueue(() => {
        checkWriteAccess(authorize);
        return file.write(pluginSettingPatch(key, value), current);
      }),
    getShortcuts: () => enqueue(file.readShortcuts),
    setShortcutOption: (
      option: unknown,
      value: unknown,
      authorize?: () => boolean,
    ) =>
      enqueue(async () => {
        if (option !== 'globalEnabled' && option !== 'mediaKeysEnabled')
          throw new Error('无效的快捷键选项');
        if (typeof value !== 'boolean')
          throw new Error('快捷键选项必须是布尔值');
        const settings = await file.readShortcuts();
        const next: ShortcutSettings = { ...settings, [option]: value };
        checkWriteAccess(authorize);
        await file.write({ shortcuts: next }, current);
        return next;
      }),
    /** Persist one user override; null restores the plugin default. */
    setShortcutBinding: (
      key: unknown,
      scope: unknown,
      accelerator: unknown,
      authorize?: () => boolean,
    ) =>
      enqueue(async () => {
        if (!isDesktopShortcutKey(key)) throw new Error('无效的快捷键标识');
        if (scope !== 'app' && scope !== 'global')
          throw new Error('无效的快捷键作用域');
        let value: string | undefined;
        if (accelerator === null) value = undefined;
        else if (accelerator === '') value = '';
        else if (typeof accelerator === 'string') {
          value = normalizeAccelerator(
            accelerator,
            shortcutPlatform(process.platform),
          );
          if (value === undefined) throw new Error('无效的快捷键组合');
        } else throw new Error('无效的快捷键值');

        const settings = await file.readShortcuts();
        const bindings = { ...settings.bindings };
        const override = { ...bindings[key] };
        if (value === undefined) delete override[scope as ShortcutScope];
        else override[scope as ShortcutScope] = value;
        if (Object.keys(override).length) bindings[key] = override;
        else delete bindings[key];
        const next: ShortcutSettings = { ...settings, bindings };
        checkWriteAccess(authorize);
        await file.write({ shortcuts: next }, current);
        return next;
      }),
    set: (value: unknown, authorize?: () => boolean) =>
      enqueue(async () => {
        checkWriteAccess(authorize);
        const next = normalizeProxySettings(value);

        await session.setProxy(toProxyConfig(next));
        try {
          await file.write(proxyKeys(next), current);
        } catch (error) {
          await session.setProxy(toProxyConfig(current));
          throw error;
        }

        current = next;

        return snapshot();
      }),
  };
}
