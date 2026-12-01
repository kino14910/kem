import { Service, type Context } from '@deepseek-ai/cordis';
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
  type PluginSettingValue,
} from '../shared/plugin-settings.ts';

/** Keep raw settings for uninstalled plugins so reinstalling can reuse them.
 * An unreadable file returns undefined to retain the last valid settings. */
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
  const schemas = new Map(configurations);
  const values = new Map<string, PluginSettingValue>();
  const changing = new Set<string>();
  const listeners = new Set<(change: PluginConfigurationChange) => void>();
  let pending = Promise.resolve();

  function enqueue<T>(operation: () => Promise<T>) {
    const result = pending.then(operation);
    pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  function resolve(schema: PluginConfiguration | undefined) {
    return Object.fromEntries(
      Object.entries(schema ?? {}).map(([key, definition]) => [
        key,
        resolvePluginSettingValue(definition, stored[key]),
      ]),
    );
  }

  function setValues(next: Record<string, PluginSettingValue>) {
    for (const [key, value] of Object.entries(next)) values.set(key, value);
  }

  for (const schema of schemas.values()) setValues(resolve(schema));

  function notify(change: PluginConfigurationChange) {
    // A subscription added during delivery starts with the next change.
    for (const listener of Array.from(listeners)) {
      if (!listeners.has(listener)) continue;
      try {
        listener(change);
      } catch (error) {
        console.error('Plugin configuration listener failed', error);
      }
    }
  }

  function notifyChanged(
    previous: Record<string, PluginSettingValue>,
    next: Record<string, PluginSettingValue>,
  ) {
    let changed = false;
    // The public event carries a value. Removed keys simply disappear from reads.
    for (const [key, value] of Object.entries(next)) {
      if (Object.is(previous[key], value)) continue;
      changed = true;
      notify({ key, value });
    }
    return changed;
  }

  function setSchema(id: string, schema: PluginConfiguration | undefined) {
    for (const key of Object.keys(schemas.get(id) ?? {})) values.delete(key);
    if (schema) schemas.set(id, schema);
    else schemas.delete(id);
    setValues(resolve(schema));
  }

  return {
    get: (key: string) => values.get(key),
    getAll: () => Object.fromEntries(values),
    schemaFor: (id: string) => schemas.get(id),
    valuesFor(id: string) {
      const schema = schemas.get(id);
      if (!schema) return undefined;
      return Object.fromEntries(
        Object.keys(schema).map((key) => [key, values.get(key)!]),
      );
    },
    async update(key: string, value: PluginSettingValue) {
      const id = key.split('.', 1)[0];
      // A durable write cannot be rolled back with the candidate plugin.
      if (changing.has(id)) throw new Error(`插件设置正在变更：${key}`);
      return enqueue(async () => {
        const schema = schemas.get(id);
        if (!schema || !Object.hasOwn(schema, key))
          throw new Error(`未声明的插件设置：${key}`);
        const definition = schema[key];
        const normalized = normalizePluginSettingValue(definition, value);
        if (normalized === undefined) throw new Error(`插件设置值无效：${key}`);
        if (Object.is(values.get(key), normalized)) return false;
        await persist?.(key, normalized);
        stored[key] = normalized;
        values.set(key, normalized);
        notify({ key, value: normalized });
        return true;
      });
    },
    subscribe(listener: (change: PluginConfigurationChange) => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** Make the candidate schema available to startup without emitting changes. */
    async stageSchema(id: string, schema: PluginConfiguration | undefined) {
      changing.add(id);
      await pending;
      const previous = schemas.get(id);
      const previousValues = resolve(previous);
      setSchema(id, schema);
      return {
        commit() {
          changing.delete(id);
          notifyChanged(previousValues, resolve(schema));
        },
        rollback() {
          setSchema(id, previous);
          changing.delete(id);
        },
      };
    },
    /** Read in the same queue as writes so refresh cannot reapply a stale read. */
    refresh(read: () => Promise<Record<string, unknown> | undefined>) {
      return enqueue(async () => {
        const input = await read();
        if (!input) return false;
        const previous = Object.fromEntries(values);
        stored = input;
        for (const schema of schemas.values()) setValues(resolve(schema));
        return notifyChanged(previous, Object.fromEntries(values));
      });
    },
  };
}

export class ConfigurationService
  extends Service
  implements PluginConfigurationService
{
  private readonly store: ReturnType<typeof createConfigurationStore>;
  private readonly onUpdate: () => void;

  constructor(
    ctx: Context,
    store: ReturnType<typeof createConfigurationStore>,
    onUpdate: () => void,
  ) {
    super(ctx, 'configuration');
    this.store = store;
    this.onUpdate = onUpdate;
  }

  get(key: string) {
    return this.store.get(key);
  }

  getAll() {
    return this.store.getAll();
  }

  async update(key: string, value: PluginSettingValue) {
    if (await this.store.update(key, value)) this.onUpdate();
  }

  onChange(listener: (change: PluginConfigurationChange) => void) {
    // Cordis traces Service.ctx to the calling plugin, even across async work.
    const off = this.ctx.effect(
      () => this.store.subscribe((change) => listener(change)),
      'ctx.configuration.onChange()',
    );
    return () => {
      void off();
    };
  }
}
