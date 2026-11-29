import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve as resolvePath } from 'node:path';
import {
  compareMarketVersions,
  isMarketId,
  isMarketVersion,
  isRecord,
  latestCompatibleRelease,
  MARKET_INDEX_MAX_BYTES,
  normalizeMarketSource,
  parseMarketIndex,
  type MarketIndex,
  type MarketItem,
  type MarketRelease,
} from '../shared/market-index.ts';
import {
  createPluginMatcher,
  marketSearchDocument,
  parsePluginQuery,
} from '../shared/plugin-search.ts';
import type { PluginSearchIssue } from '../shared/plugin-search.ts';

export type { MarketItem, MarketTarget } from '../shared/market-index.ts';

export interface MarketSearchContext {
  /** Installed plugin ID to version, from the runtime inventory. */
  installed?: Readonly<Record<string, string>>;
  /** Real enabled state for installed plugins; unknown IDs stay undefined. */
  enabled?: (id: string) => boolean | undefined;
}

export const MARKET_PAGE_SIZE = 20;
const TTL_MS = 5 * 60 * 1000;
const MAX_SOURCES = 32;

/** Fetch bounded UTF-8 JSON from the exact requested HTTPS URL. */
export async function fetchMarketJson(
  url: string,
  maxBytes: number,
): Promise<unknown> {
  const response = await fetch(normalizeMarketSource(url), {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new Error(`Market request failed (HTTP ${response.status})`);
  }
  if (Number(response.headers.get('content-length')) > maxBytes) {
    await response.body.cancel();
    throw new Error('Market response exceeds the size limit');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes)
        throw new Error('Market response exceeds the size limit');
      text += decoder.decode(value, { stream: true });
    }
    return JSON.parse(text + decoder.decode());
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

interface CachedIndex {
  index?: MarketIndex;
  expiresAt: number;
  pending?: Promise<MarketIndex>;
}

// Serialize writes even if the host recreates a catalog for the same profile.
const sourceWrites = new Map<string | symbol, Promise<void>>();

export function createCatalog(profileFile?: string) {
  const file = profileFile
    ? `${resolvePath(profileFile)}.market-sources.json`
    : undefined;
  const writeKey = file ?? Symbol();
  const cache = new Map<string, CachedIndex>();
  let inMemorySources: string[] = [];

  async function sources(): Promise<string[]> {
    if (!file) return [...inMemorySources];
    let text: string;
    try {
      text = await readFile(file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const settings: unknown = JSON.parse(text);
    if (
      !isRecord(settings) ||
      settings.format !== 1 ||
      !Array.isArray(settings.sources) ||
      settings.sources.length > MAX_SOURCES
    )
      throw new Error('Invalid market source settings');
    return [...new Set(settings.sources.map(normalizeMarketSource))];
  }

  async function updateSources(update: (current: string[]) => string[]) {
    const previous = sourceWrites.get(writeKey) ?? Promise.resolve();
    const write = previous.then(async () => {
      const current = await sources();
      const next = update(current);
      if (next === current) return;
      if (next.length > MAX_SOURCES) throw new Error('Too many market sources');
      if (!file) {
        inMemorySources = next;
        return;
      }
      await mkdir(dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      try {
        await writeFile(
          temp,
          JSON.stringify({ format: 1, sources: next }, null, 2) + '\n',
          { flag: 'wx' },
        );
        await rename(temp, file);
      } finally {
        await rm(temp, { force: true });
      }
    });
    const settled = write.catch(() => {});
    sourceWrites.set(writeKey, settled);
    try {
      await write;
    } finally {
      if (sourceWrites.get(writeKey) === settled) sourceWrites.delete(writeKey);
    }
  }

  async function add(source: string): Promise<void> {
    const url = normalizeMarketSource(source);
    await updateSources((current) =>
      current.includes(url) ? current : [...current, url],
    );
  }

  async function remove(source: string): Promise<void> {
    const url = normalizeMarketSource(source);
    await updateSources((current) =>
      current.includes(url)
        ? current.filter((value) => value !== url)
        : current,
    );
    cache.delete(url);
  }

  async function load(source: string, refresh: boolean): Promise<MarketIndex> {
    const url = normalizeMarketSource(source);
    const configured = new Set(await sources());
    for (const cached of cache.keys()) {
      if (!configured.has(cached)) cache.delete(cached);
    }
    if (!configured.has(url))
      throw new Error('Market source is not configured');

    let slot = cache.get(url);
    if (!slot) {
      slot = { expiresAt: 0 };
      cache.set(url, slot);
    }
    const entry = slot;
    if (
      !entry.pending &&
      (refresh || !entry.index || entry.expiresAt <= Date.now())
    ) {
      entry.pending = fetchMarketJson(url, MARKET_INDEX_MAX_BYTES)
        .then(parseMarketIndex)
        .then((index) => {
          entry.index = index;
          entry.expiresAt = Date.now() + TTL_MS;
          return index;
        })
        .finally(() => {
          entry.pending = undefined;
        });
    }
    const index = entry.pending ? await entry.pending : entry.index!;
    if (cache.get(url) !== entry) throw new Error('Market source was removed');
    return index;
  }

  async function search(
    source: string,
    query = '',
    page = 1,
    refresh = false,
    context: MarketSearchContext = {},
  ): Promise<{
    items: MarketItem[];
    total: number;
    issues?: PluginSearchIssue[];
  }> {
    if (
      typeof query !== 'string' ||
      query.length > 256 ||
      !Number.isSafeInteger(page) ||
      page < 1 ||
      typeof refresh !== 'boolean'
    )
      throw new Error('Invalid market search parameters');
    const { items } = await load(source, refresh);
    const { query: parsed, issues } = parsePluginQuery(query);
    const matches = createPluginMatcher(parsed);
    const matched = items.filter((item) =>
      matches(
        marketSearchDocument(
          item,
          context.installed?.[item.id],
          context.enabled?.(item.id),
        ),
      ),
    );
    const start = (page - 1) * MARKET_PAGE_SIZE;
    return {
      items: structuredClone(matched.slice(start, start + MARKET_PAGE_SIZE)),
      total: matched.length,
      ...(issues.length ? { issues } : {}),
    };
  }

  /** Best-effort real update check across every configured source. */
  async function updates(installed: Readonly<Record<string, string>> = {}) {
    const ids = new Set(Object.keys(installed));
    const latest = new Map<string, string>();
    if (ids.size) {
      const configured = await sources();
      const indexes = await Promise.allSettled(
        configured.map((source) => load(source, false)),
      );
      for (const result of indexes) {
        if (result.status !== 'fulfilled') continue;
        for (const item of result.value.items) {
          if (!ids.has(item.id)) continue;
          const release = latestCompatibleRelease(item);
          if (!release) continue;
          const current = latest.get(item.id);
          if (!current || compareMarketVersions(release.version, current) > 0)
            latest.set(item.id, release.version);
        }
      }
    }
    const available: Record<string, string> = {};
    for (const [id, version] of latest) {
      const installedVersion = installed[id];
      if (
        isMarketVersion(installedVersion) &&
        compareMarketVersions(version, installedVersion) > 0
      )
        available[id] = version;
    }
    return { updates: available };
  }

  async function resolve(
    source: string,
    id: string,
    version: string,
  ): Promise<MarketRelease> {
    if (!isMarketId(id) || !isMarketVersion(version))
      throw new Error('Invalid market target selection');
    const { items } = await load(source, false);
    const target = items
      .find((item) => item.id === id)
      ?.versions.find((entry) => entry.version === version);
    if (!target) throw new Error(`Market version not found: ${id}@${version}`);
    // The caller should use this exact target both for consent and for installation.
    return structuredClone(target);
  }

  return { sources, add, remove, search, updates, resolve };
}
