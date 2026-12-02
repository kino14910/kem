import { parseClientRequires } from './client-graph.ts';
import {
  MARKET_DESCRIPTION_MAX_LENGTH,
  MARKET_TITLE_MAX_LENGTH,
  isMarketId,
  isRecord,
} from './market-index.ts';
import {
  parsePluginMetadata,
  type PluginCategory,
  type PluginMetadata,
} from './plugin-metadata.ts';

/** Published client entry. `root` and `entry` are package-relative with `./`. */
export interface PluginClientDeclaration {
  root: string;
  entry: string;
  label: string;
  requires?: string[];
}

/** Static metadata read from a plugin package's `manifest.json`. */
export interface PluginManifest {
  id: string;
  apiVersion: 1;
  host: string;
  category: PluginCategory;
  title?: string;
  description?: string;
  tags?: string[];
  client?: PluginClientDeclaration;
}

/** The only plugin fields kept in `package.json`: paths to the two documents. */
export interface PluginPackageReferences {
  manifest: string;
  configuration?: string;
}

// Windows aliases and characters that cannot appear in a package path.
const packageUnsafeComponent =
  /[. ]$|^(?:con|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:[. ]|$)|[\\:<>"|?*\p{Cc}\p{Cf}\p{Cs}]/iu;
const artifactUnsafeComponent =
  /[. ]$|^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])(?:[. ]|$)|[\\:<>"|?*%#\p{Cc}\p{Cf}\p{Cs}]/iu;

function invalid(message: string): never {
  throw new Error(`插件包格式无效：${message}`);
}

/** Reject traversal, alternate separators and platform-normalized names. */
export function parsePackageRelativePath(
  value: unknown,
  field: string,
): string {
  if (
    typeof value !== 'string' ||
    !value.startsWith('./') ||
    value.length > 512
  )
    invalid(`${field} 必须是以 "./" 开头的包内路径`);
  const parts = value.slice(2).split('/');
  if (
    parts.some(
      (part) =>
        !part ||
        /[\\:<>"|?*\p{Cc}]/u.test(part) ||
        packageUnsafeComponent.test(part),
    )
  )
    invalid(`${field} 包含无效的路径段`);
  return value;
}

export function parsePluginReferences(value: unknown): PluginPackageReferences {
  if (!isRecord(value)) invalid('package.json 的 kem 必须是对象');
  for (const key of Object.keys(value)) {
    if (key !== 'manifest' && key !== 'configuration')
      invalid(
        `kem 不支持字段 ${key}；元数据放入 manifest.json，设置放入 config.json`,
      );
  }
  const manifest = parsePackageRelativePath(value.manifest, 'kem.manifest');
  const configuration =
    value.configuration === undefined
      ? undefined
      : parsePackageRelativePath(value.configuration, 'kem.configuration');
  return { manifest, ...(configuration && { configuration }) };
}

/** Parse the optional published client declaration from a manifest. */
export function parseClientArtifact(
  value: unknown,
): PluginClientDeclaration | undefined {
  if (value === undefined) return;
  const { root, entry, label, requires } = isRecord(value) ? value : {};
  if (
    typeof root !== 'string' ||
    typeof entry !== 'string' ||
    typeof label !== 'string' ||
    !label.trim() ||
    label.length > 80 ||
    /[\p{Cc}\p{Cf}]/u.test(label)
  )
    throw new Error('Invalid market client manifest');
  if (
    !root.startsWith('./') ||
    !entry.startsWith('./') ||
    !isClientArtifactPath(root.slice(2)) ||
    !isClientArtifactPath(entry.slice(2)) ||
    !/\.m?js$/i.test(entry)
  )
    throw new Error('Invalid market client path');
  const dependencies = parseClientRequires(requires);
  return {
    root: root.slice(2),
    entry: entry.slice(2),
    label: label.trim(),
    ...(requires !== undefined && { requires: dependencies }),
  };
}

const privateComponent =
  /^(?:node_modules|package\.json|manifest\.json|config\.json)$/i;

export function isClientArtifactPath(path: string) {
  return (
    Buffer.byteLength(path) <= 240 &&
    path === path.normalize('NFC') &&
    path
      .split('/')
      .every(
        (part) =>
          part &&
          !artifactUnsafeComponent.test(part) &&
          !privateComponent.test(part),
      )
  );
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

/** Validate a `manifest.json`; shared by package loading and index generation. */
export function parsePluginManifest(
  value: unknown,
  label = 'plugin',
): PluginManifest {
  if (!isRecord(value)) throw new Error(`Invalid plugin manifest: ${label}`);
  if (value.configuration !== undefined)
    throw new Error(
      `Plugin manifest must not declare configuration; use config.json: ${label}`,
    );
  const { id, apiVersion, host } = value;
  if (!isMarketId(id) || apiVersion !== 1)
    throw new Error(`Invalid plugin manifest identity for ${label}`);
  parsePackageRelativePath(host, `${label}.host`);
  const title = optionalText(
    value.title,
    `${label}.title`,
    MARKET_TITLE_MAX_LENGTH,
  );
  const description = optionalText(
    value.description,
    `${label}.description`,
    MARKET_DESCRIPTION_MAX_LENGTH,
  );
  const metadata = parsePluginMetadata(
    { category: value.category, tags: value.tags },
    label,
  );
  return {
    id,
    apiVersion: 1,
    host: host as string,
    category: metadata.category,
    ...(title && { title }),
    ...(description && { description }),
    ...(metadata.tags && { tags: metadata.tags }),
    ...(value.client !== undefined && {
      client: parseClientArtifact(value.client),
    }),
  };
}

/** Project static manifest metadata onto the shared runtime metadata type. */
export function pluginManifestMetadata(
  manifest: PluginManifest,
): PluginMetadata {
  return {
    category: manifest.category,
    ...(manifest.tags && { tags: manifest.tags }),
  };
}
