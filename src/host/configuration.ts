import { readFile } from 'node:fs/promises';
import { parse, type ParseError } from 'jsonc-parser';
import { isRecord } from '../shared/market-index.ts';
import {
  isPluginSettingKey,
  normalizePluginSettingValue,
  resolvePluginSettingValue,
  type PluginConfiguration,
  type PluginConfigurationChange,
  type PluginConfigurationService,
  type PluginSettingDefinition,
  type PluginSettingValue,
} from '../shared/plugin-settings.ts';

/** Read plugin-namespaced keys from settings.json. Unknown keys from removed
 * plugins are ignored; an unreadable file returns undefined so the runtime can
 * keep its last valid values. */
export async function readStoredPluginSettings(
  file: string | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (!file) return {};
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
    console.warn('无法读取插件设置', error);
    return undefined;
  }
  const errors: ParseError[] = [];
  const data = parse(source.replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true,
  });
  if (errors.length || !isRecord(data)) {
    console.warn('settings.json 无法解析，已保留当前插件设置');
    return undefined;
  }
  return Object.fromEntries(
    Object.entries(data).filter(([key]) => isPluginSettingKey(key)),
  );
}

export function createConfigurationStore(
  configurations: Map<string, PluginConfiguration>,
  stored: Record<string, unknown>,
  persist?: (key: string, value: PluginSettingValue) => void | Promise<void>,
) {
  const definitions = new Map<string, PluginSettingDefinition>();
  for (const configuration of configurations.values())
    for (const [key, definition] of Object.entries(configuration))
      definitions.set(key, definition);

  let values = resolve(stored);
  const listeners = new Set<(change: PluginConfigurationChange) => void>();

  function resolve(input: Record<string, unknown>) {
    const next = new Map<string, PluginSettingValue>();
    for (const [key, definition] of definitions)
      next.set(key, resolvePluginSettingValue(definition, input[key]));
    return next;
  }

  function notify(change: PluginConfigurationChange) {
    for (const listener of listeners) {
      try {
        listener(change);
      } catch (error) {
        console.error('Plugin configuration listener failed', error);
      }
    }
  }

  function assign(key: string, value: PluginSettingValue) {
    const previous = values.get(key);
    if (Object.is(previous, value)) return false;
    values.set(key, value);
    notify({ key, value });
    return true;
  }

  const service: PluginConfigurationService = {
    get: (key) => values.get(key),
    getAll: () => Object.fromEntries(values),
    async update(key, value) {
      const definition = definitions.get(key);
      if (!definition) throw new Error(`未声明的插件设置：${key}`);
      const normalized = normalizePluginSettingValue(definition, value);
      if (normalized === undefined) throw new Error(`插件设置值无效：${key}`);
      if (Object.is(values.get(key), normalized)) return;
      const previous = values.get(key)!;
      assign(key, normalized);
      try {
        await persist?.(key, normalized);
      } catch (error) {
        assign(key, previous);
        throw error;
      }
    },
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };

  return {
    service,
    valuesFor(id: string) {
      const configuration = configurations.get(id);
      if (!configuration) return undefined;
      return Object.fromEntries(
        Object.keys(configuration).map((key) => [key, values.get(key)!]),
      );
    },
    /** Apply a fresh settings.json read; returns true when any value changed. */
    replace(input: Record<string, unknown>) {
      const next = resolve(input);
      let changed = false;
      for (const [key, value] of next) changed = assign(key, value) || changed;
      return changed;
    },
    dispose() {
      listeners.clear();
    },
  };
}
