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
    setAppearance: (value: unknown) =>
      enqueue(async () => {
        const next = validateAppearance(value);
        await file.write(next, current);
        return next;
      }),
    get: () => enqueue(snapshot),
    getDevPlugin: () =>
      enqueue(async () => ({ directory: await file.readDevPlugin() })),
    setDevPlugin: (directory: string) =>
      enqueue(async () => {
        await file.write(
          { 'plugins.devDirectory': directory || undefined },
          current,
        );
        return { directory };
      }),
    /** Persist one plugin setting; leftover keys from removed plugins are kept. */
    setPluginSetting: (key: unknown, value: unknown) =>
      enqueue(() => file.write(pluginSettingPatch(key, value), current)),
    set: (value: unknown) =>
      enqueue(async () => {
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
