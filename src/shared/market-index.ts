export interface MarketTarget {
  id: string;
  name: string;
  version: string;
  registry: string;
  apiVersion: number;
}

export interface ReleaseMetadata {
  author?: string;
  unpackedSize?: number;
  publishedAt?: string;
  updatedAt?: string;
}

export interface MarketRelease extends MarketTarget {
  metadata?: ReleaseMetadata;
}

export interface MarketItem {
  id: string;
  title: string;
  description: string;
  name: string;
  icon?: string;
  versions: MarketRelease[];
}

export interface MarketIndex {
  format: 1;
  title?: string;
  items: MarketItem[];
}

export const MARKET_INDEX_MAX_BYTES = 4 * 1024 * 1024;
export const MARKET_INDEX_MAX_ITEMS = 1000;
export const MARKET_INDEX_MAX_VERSIONS = 100;
export const MARKET_TITLE_MAX_LENGTH = 120;
export const MARKET_DESCRIPTION_MAX_LENGTH = 1000;
export const DEFAULT_MARKET_REGISTRY = 'https://registry.npmjs.org/';

export function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export function isMarketId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value);
}

export function isMarketPackageName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 214 &&
    /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(value) &&
    value !== 'node_modules' &&
    value !== 'favicon.ico'
  );
}

const numericIdentifier = '(?:0|[1-9][0-9]*)';
const prereleaseIdentifier = `(?:${numericIdentifier}|[0-9]*[A-Za-z-][0-9A-Za-z-]*)`;
const versionPattern = new RegExp(
  `^${numericIdentifier}\\.${numericIdentifier}\\.${numericIdentifier}` +
    `(?:-${prereleaseIdentifier}(?:\\.${prereleaseIdentifier})*)?` +
    '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
);

export function isMarketVersion(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 128 &&
    versionPattern.test(value)
  );
}

function httpsUrl(value: unknown, label: string): URL {
  if (
    typeof value === 'string' &&
    value.length <= 2048 &&
    /^https:\/\/[^/]/i.test(value) &&
    !/[\s\p{Cc}\p{Bidi_Control}\\?#]/u.test(value) &&
    !value.slice('https://'.length).split('/', 1)[0].includes('@')
  ) {
    const url = URL.parse(value);
    if (
      url?.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      url.href.length <= 2048
    )
      return url;
  }
  throw new Error(
    `Invalid ${label}: expected a credential-free HTTPS URL without a query or fragment`,
  );
}

export function normalizeMarketSource(value: unknown): string {
  return httpsUrl(value, 'market source').href;
}

export function normalizeMarketRegistry(value: unknown): string {
  const url = httpsUrl(value, 'market registry');
  // Keep a registry base path unambiguous when appending package names.
  if (!/^\/(?:[A-Za-z0-9._~-]+\/)*[A-Za-z0-9._~-]*$/.test(url.pathname))
    throw new Error('Invalid market registry path');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  if (url.href.length > 2048)
    throw new Error('Market registry URL is too long');
  return url.href;
}

/** These fields are plain text and should be rendered as text by consumers. */
export function cleanMarketText(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Bidi_Control}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

export function readNpmAuthor(input: unknown): string | undefined {
  const name = isRecord(input) ? input.name : input;
  if (typeof name !== 'string') return;
  const cleaned = cleanMarketText(name)
    .replace(/\s*\(https?:\/\/[^()]*\)$/iu, '')
    .replace(/\s*<[^<>]*>$/u, '')
    .trim()
    .slice(0, MARKET_TITLE_MAX_LENGTH)
    .replace(/[\uD800-\uDBFF]$/u, '');
  return cleaned || undefined;
}

function releaseDate(input: unknown): string | undefined {
  if (
    typeof input !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(input)
  )
    return;
  const time = Date.parse(input);
  if (!Number.isFinite(time)) return;
  const normalized = new Date(time).toISOString();
  if (normalized.slice(0, 19) === input.slice(0, 19)) return normalized;
}

export function parseReleaseMetadata(
  input: unknown,
): ReleaseMetadata | undefined {
  if (!isRecord(input)) return;
  const metadata: ReleaseMetadata = {};
  const { author, unpackedSize } = input;
  if (typeof author === 'string' && author.length <= MARKET_TITLE_MAX_LENGTH) {
    const cleaned = cleanMarketText(author);
    if (cleaned) metadata.author = cleaned;
  }
  if (
    typeof unpackedSize === 'number' &&
    Number.isSafeInteger(unpackedSize) &&
    unpackedSize >= 0
  )
    metadata.unpackedSize = unpackedSize;
  const publishedAt = releaseDate(input.publishedAt);
  const updatedAt = releaseDate(input.updatedAt);
  if (publishedAt) metadata.publishedAt = publishedAt;
  if (updatedAt) metadata.updatedAt = updatedAt;
  return Object.keys(metadata).length ? metadata : undefined;
}

export function marketIconPath(id: string): string {
  return `icons/${id}.png`;
}

export function parseMarketIndex(input: unknown): MarketIndex {
  const index: unknown = typeof input === 'string' ? JSON.parse(input) : input;
  if (!isRecord(index) || index.format !== 1 || !Array.isArray(index.items))
    throw new Error(
      'Invalid market index: expected format 1 and an items array',
    );
  if (index.items.length > MARKET_INDEX_MAX_ITEMS)
    throw new Error('Too many items in market index');

  let sourceTitle: string | undefined;
  if (index.title !== undefined) {
    if (
      typeof index.title !== 'string' ||
      index.title.length > MARKET_TITLE_MAX_LENGTH
    )
      throw new Error('Invalid market source title');
    sourceTitle = cleanMarketText(index.title);
    if (!sourceTitle) throw new Error('Missing market source title');
  }

  const ids = new Set<string>();
  const items = index.items.map(
    (item: unknown, position: number): MarketItem => {
      if (
        !isRecord(item) ||
        !isMarketId(item.id) ||
        !isMarketPackageName(item.name)
      )
        throw new Error(`Invalid market item at position ${position}`);
      const { id, name } = item;
      if (ids.has(id)) throw new Error(`Duplicate market plugin ID: ${id}`);
      ids.add(id);
      if (
        typeof item.title !== 'string' ||
        item.title.length > MARKET_TITLE_MAX_LENGTH ||
        typeof item.description !== 'string' ||
        item.description.length > MARKET_DESCRIPTION_MAX_LENGTH
      )
        throw new Error(`Invalid market text for ${id}`);
      const title = cleanMarketText(item.title);
      if (!title) throw new Error(`Missing market title for ${id}`);
      const { icon } = item;
      if (icon !== undefined && icon !== marketIconPath(id))
        throw new Error(`Invalid market icon for ${id}`);
      if (
        !Array.isArray(item.versions) ||
        item.versions.length === 0 ||
        item.versions.length > MARKET_INDEX_MAX_VERSIONS
      )
        throw new Error(`Invalid market versions for ${id}`);

      const seen = new Set<string>();
      const versions = item.versions.map((entry: unknown): MarketRelease => {
        if (
          !isRecord(entry) ||
          entry.id !== id ||
          entry.name !== name ||
          !isMarketVersion(entry.version) ||
          typeof entry.apiVersion !== 'number' ||
          !Number.isSafeInteger(entry.apiVersion) ||
          entry.apiVersion < 1
        )
          throw new Error(`Invalid market target for ${id}`);
        const { version, apiVersion } = entry;
        if (seen.has(version))
          throw new Error(`Duplicate market version for ${id}: ${version}`);
        seen.add(version);
        const metadata = parseReleaseMetadata(entry.metadata);
        return {
          id,
          name,
          version,
          registry: normalizeMarketRegistry(entry.registry),
          apiVersion,
          ...(metadata && { metadata }),
        };
      });
      return {
        id,
        title,
        description: cleanMarketText(item.description),
        name,
        ...(icon === undefined ? {} : { icon }),
        versions,
      };
    },
  );
  return {
    format: 1,
    ...(sourceTitle === undefined ? {} : { title: sourceTitle }),
    items,
  };
}
