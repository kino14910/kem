import { isRecord } from './market-index.ts';

/** Scalar values that can live under one flat settings.json key. */
export type PluginSettingValue = string | number | boolean;

export interface PluginSettingDefinition {
  type: 'string' | 'number' | 'boolean';
  default: PluginSettingValue;
  title?: string;
  description?: string;
  enum?: string[];
  minimum?: number;
  maximum?: number;
  step?: number;
  /**
   * The setting needs a live client binding (`ctx.settingBindings`) to be
   * meaningful; the generic settings page hides it when no binding is active.
   */
  clientControlled?: boolean;
}

/** Declared by a plugin under its own `<plugin-id>.` namespace. */
export type PluginConfiguration = Record<string, PluginSettingDefinition>;

export interface PluginConfigurationChange {
  key: string;
  value: PluginSettingValue;
}

/** Host service exposed as `ctx.configuration`; declare `inject: ['configuration']`. */
export interface PluginConfigurationService {
  get(key: string): PluginSettingValue | undefined;
  getAll(): Record<string, PluginSettingValue>;
  update(key: string, value: PluginSettingValue): Promise<void>;
  onChange(listener: (change: PluginConfigurationChange) => void): () => void;
}

export const MAX_PLUGIN_SETTING_TEXT = 4096;
const MAX_CONFIGURATION_KEYS = 100;
const MAX_TITLE_LENGTH = 120;
const MAX_DESCRIPTION_LENGTH = 1000;
const MAX_ENUM_ITEMS = 100;

// App-owned top-level namespaces in settings.json; plugins cannot claim them.
const reservedNamespaces = new Set([
  'appearance',
  'plugins',
  'proxy',
  'schemaVersion',
  'window',
  'workbench',
]);

const settingKeyPattern = /^[a-z][a-z0-9-]{0,63}\.[A-Za-z][A-Za-z0-9_-]{0,63}$/;

/** True for a stored plugin setting key, excluding app-owned namespaces. */
export function isPluginSettingKey(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    settingKeyPattern.test(value) &&
    !reservedNamespaces.has(value.slice(0, value.indexOf('.')))
  );
}

function invalid(message: string): never {
  throw new Error(`插件配置格式无效：${message}`);
}

function optionalText(
  value: unknown,
  field: string,
  max: number,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !value.trim() || value.length > max)
    invalid(`${field} 必须是不超过 ${max} 个字符的非空字符串`);
  return value;
}

function parseEnum(value: unknown, key: string, type: string) {
  if (value === undefined) return undefined;
  if (type !== 'string') invalid(`${key}.enum 只能用于 string 类型`);
  if (!Array.isArray(value) || !value.length || value.length > MAX_ENUM_ITEMS)
    invalid(`${key}.enum 必须是 1 到 ${MAX_ENUM_ITEMS} 个字符串的数组`);
  const items = value.map((item) => {
    if (
      typeof item !== 'string' ||
      !item.length ||
      item.length > MAX_PLUGIN_SETTING_TEXT
    )
      invalid(`${key}.enum 的选项必须是非空字符串`);
    return item;
  });
  if (new Set(items).size !== items.length)
    invalid(`${key}.enum 的选项不能重复`);
  return items;
}

function parseDefinition(key: string, value: unknown): PluginSettingDefinition {
  if (!isRecord(value)) invalid(`${key} 必须是对象`);
  const type = value.type;
  if (type !== 'string' && type !== 'number' && type !== 'boolean')
    invalid(`${key}.type 必须是 "string"、"number" 或 "boolean"`);

  const title = optionalText(value.title, `${key}.title`, MAX_TITLE_LENGTH);
  const description = optionalText(
    value.description,
    `${key}.description`,
    MAX_DESCRIPTION_LENGTH,
  );
  if (
    value.clientControlled !== undefined &&
    typeof value.clientControlled !== 'boolean'
  )
    invalid(`${key}.clientControlled 必须是布尔值`);
  const clientControlled = value.clientControlled === true;
  const enumItems = parseEnum(value.enum, key, type);
  const fallback = value.default;

  if (type === 'boolean') {
    if (typeof fallback !== 'boolean') invalid(`${key}.default 必须是布尔值`);
    return {
      type,
      default: fallback,
      ...(title && { title }),
      ...(description && { description }),
      ...(clientControlled && { clientControlled }),
    };
  }

  if (type === 'number') {
    if (typeof fallback !== 'number' || !Number.isFinite(fallback))
      invalid(`${key}.default 必须是有限数字`);
    const minimum = value.minimum;
    const maximum = value.maximum;
    const step = value.step;
    if (
      minimum !== undefined &&
      (typeof minimum !== 'number' || !Number.isFinite(minimum))
    )
      invalid(`${key}.minimum 必须是有限数字`);
    if (
      maximum !== undefined &&
      (typeof maximum !== 'number' || !Number.isFinite(maximum))
    )
      invalid(`${key}.maximum 必须是有限数字`);
    if (
      typeof minimum === 'number' &&
      typeof maximum === 'number' &&
      minimum > maximum
    )
      invalid(`${key}.minimum 不能大于 maximum`);
    if (step !== undefined && (typeof step !== 'number' || !(step > 0)))
      invalid(`${key}.step 必须是正数`);
    if (typeof minimum === 'number' && fallback < minimum)
      invalid(`${key}.default 不能小于 minimum`);
    if (typeof maximum === 'number' && fallback > maximum)
      invalid(`${key}.default 不能大于 maximum`);
    return {
      type,
      default: fallback,
      ...(title && { title }),
      ...(description && { description }),
      ...(typeof minimum === 'number' && { minimum }),
      ...(typeof maximum === 'number' && { maximum }),
      ...(typeof step === 'number' && { step }),
      ...(clientControlled && { clientControlled }),
    };
  }

  if (typeof fallback !== 'string' || fallback.length > MAX_PLUGIN_SETTING_TEXT)
    invalid(
      `${key}.default 必须是长度不超过 ${MAX_PLUGIN_SETTING_TEXT} 的字符串`,
    );
  if (enumItems && !enumItems.includes(fallback))
    invalid(`${key}.default 必须是 enum 中的选项`);
  return {
    type,
    default: fallback,
    ...(title && { title }),
    ...(description && { description }),
    ...(enumItems && { enum: enumItems }),
    ...(clientControlled && { clientControlled }),
  };
}

/** Validate a package manifest configuration; throws on malformed declarations. */
export function parsePluginConfiguration(
  value: unknown,
  pluginId: string,
): PluginConfiguration {
  if (!isRecord(value)) invalid(`插件 ${pluginId} 的 configuration 必须是对象`);
  const entries = Object.entries(value);
  if (entries.length > MAX_CONFIGURATION_KEYS)
    invalid(`插件 ${pluginId} 最多声明 ${MAX_CONFIGURATION_KEYS} 个设置项`);
  const configuration: PluginConfiguration = {};
  for (const [key, definition] of entries) {
    if (!isPluginSettingKey(key) || !key.startsWith(pluginId + '.'))
      invalid(
        `插件 ${pluginId} 不能声明设置项 ${key}，键必须以 "${pluginId}." 开头且命名空间未被应用占用`,
      );
    configuration[key] = parseDefinition(key, definition);
  }
  return configuration;
}

/** Validate a stored value; invalid values fall back to the declared default. */
export function normalizePluginSettingValue(
  definition: PluginSettingDefinition,
  value: unknown,
): PluginSettingValue | undefined {
  if (definition.type === 'boolean')
    return typeof value === 'boolean' ? value : undefined;
  if (definition.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
    if (definition.minimum !== undefined && value < definition.minimum)
      return undefined;
    if (definition.maximum !== undefined && value > definition.maximum)
      return undefined;
    return value;
  }
  if (typeof value !== 'string' || value.length > MAX_PLUGIN_SETTING_TEXT)
    return undefined;
  if (definition.enum && !definition.enum.includes(value)) return undefined;
  return value;
}

export function resolvePluginSettingValue(
  definition: PluginSettingDefinition,
  stored: unknown,
): PluginSettingValue {
  return normalizePluginSettingValue(definition, stored) ?? definition.default;
}
