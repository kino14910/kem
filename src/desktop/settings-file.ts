import { readFile, writeFile, rename, copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse, modify, applyEdits, type ParseError } from 'jsonc-parser';
import {
  appearanceDefaults,
  validateAppearance,
} from '../shared/appearance.ts';
import {
  isPluginSettingKey,
  MAX_PLUGIN_SETTING_TEXT,
  type PluginSettingValue,
} from '../shared/plugin-settings.ts';
import {
  normalizeProxySettings,
  DEFAULT_PROXY_SETTINGS,
  type ProxySettings,
} from '../shared/proxy-settings.ts';
import {
  normalizeShortcutSettings,
  shortcutPlatform,
  type ShortcutSettings,
} from '../shared/shortcuts.ts';

async function readOptional(file: string) {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export function proxyKeys(settings: ProxySettings) {
  return {
    'proxy.mode': settings.mode,
    'proxy.address': settings.address,
    'proxy.bypass': settings.bypass,
  };
}

/** Validate one plugin setting into a flat settings.json patch. */
export function pluginSettingPatch(
  key: unknown,
  value: unknown,
): Record<string, PluginSettingValue> {
  if (!isPluginSettingKey(key)) throw new Error('无效的插件设置项');
  if (
    typeof value !== 'string' &&
    typeof value !== 'number' &&
    typeof value !== 'boolean'
  )
    throw new Error('插件设置只支持字符串、数字或布尔值');
  if (typeof value === 'number' && !Number.isFinite(value))
    throw new Error('插件设置数值必须是有限数字');
  if (typeof value === 'string' && value.length > MAX_PLUGIN_SETTING_TEXT)
    throw new Error(`插件设置文本不能超过 ${MAX_PLUGIN_SETTING_TEXT} 个字符`);
  return { [key]: value };
}

export function createSettingsFile(directory: string) {
  const file = join(directory, 'settings.json');
  async function read() {
    const source = await readOptional(file);
    const text = source?.replace(/^\uFEFF/, '') ?? '{}';
    const errors: ParseError[] = [];
    const data = parse(text, errors, { allowTrailingComma: true });
    if (
      errors.length ||
      !data ||
      typeof data !== 'object' ||
      Array.isArray(data)
    ) {
      throw new SyntaxError('settings.json 格式无效');
    }
    return { text, data, exists: source !== undefined };
  }

  async function readProxy() {
    const { data, exists } = await read();
    if (Object.hasOwn(data, 'proxy.mode'))
      return normalizeProxySettings({
        mode: data['proxy.mode'],
        address: data['proxy.address'],
        bypass: data['proxy.bypass'],
      });
    if (data.schemaVersion === 1 && data.proxy)
      return normalizeProxySettings(data.proxy);
    if (!exists) {
      const legacy = await readOptional(join(directory, 'proxy-settings.json'));
      if (legacy !== undefined) {
        const parsed = JSON.parse(legacy);
        if (parsed?.version === 1) return normalizeProxySettings(parsed.proxy);
      }
    }
    return DEFAULT_PROXY_SETTINGS;
  }

  async function write(
    patch: Record<string, unknown>,
    activeProxy: ProxySettings,
  ) {
    let document;
    try {
      document = await read();
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      await copyFile(file, `${file}.${Date.now()}.bak`);
      document = { text: '{}', data: {}, exists: false };
    }
    const { data } = document;
    let { text } = document;
    // Convert legacy settings on the first save. Preserve unknown keys and language overrides.
    const updates: Record<string, unknown> = {};
    if (!Object.hasOwn(data, 'proxy.mode')) {
      Object.assign(updates, proxyKeys(activeProxy));
    }
    if (data.schemaVersion === 1) {
      updates.proxy = undefined;
      updates.schemaVersion = undefined;
    }
    Object.assign(updates, patch);
    for (const [key, value] of Object.entries(updates)) {
      if (data[key] === value) continue;
      text = applyEdits(
        text,
        modify(text, [key], value, {
          formattingOptions: { insertSpaces: true, tabSize: 2 },
        }),
      );
    }
    await writeFile(file + '.tmp', text.trimEnd() + '\n');
    await rename(file + '.tmp', file);
  }
  async function readAppearance() {
    const { data } = await read();
    return validateAppearance({ ...appearanceDefaults, ...data });
  }
  async function readDevPlugins() {
    const { data } = await read();
    const stored = data['plugins.devDirectories'];
    if (Array.isArray(stored))
      return stored
        .filter((value): value is string => typeof value === 'string')
        .map((value) => value.trim())
        .filter(Boolean);
    // Migrate the single-directory key written by earlier versions.
    const legacy = data['plugins.devDirectory'];
    return typeof legacy === 'string' && legacy.trim() ? [legacy.trim()] : [];
  }
  async function readShortcuts(): Promise<ShortcutSettings> {
    const { data } = await read();
    return normalizeShortcutSettings(
      data.shortcuts,
      shortcutPlatform(process.platform),
    );
  }
  return { readAppearance, readProxy, readDevPlugins, readShortcuts, write };
}
