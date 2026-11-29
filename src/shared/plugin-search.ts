import { hasMarketUpdate } from './market-index.ts';
import type { MarketItem } from './market-index.ts';
import { isPluginCategory, PluginCategory } from './plugin-metadata.ts';
import type { PluginInfo } from './protocol.ts';

export type PluginStatusFilterId =
  | 'installed'
  | 'updates'
  | 'builtin'
  | 'enabled'
  | 'disabled';

export type PluginSearchFilterId = 'category' | PluginStatusFilterId;

export interface PluginSearchFilter {
  id: PluginSearchFilterId;
  category?: PluginCategory;
  /** Canonical expression inserted into the search input. */
  token: string;
}

export interface PluginStatusFilter extends PluginSearchFilter {
  id: PluginStatusFilterId;
}

const statusTokens: Record<PluginStatusFilterId, string> = {
  installed: '@installed',
  updates: '@updates',
  builtin: '@builtin',
  enabled: '@enabled',
  disabled: '@disabled',
};

export const PLUGIN_STATUS_FILTERS: readonly PluginStatusFilter[] =
  Object.freeze(
    (Object.keys(statusTokens) as PluginStatusFilterId[]).map((id) => ({
      id,
      token: statusTokens[id],
    })),
  );

export function pluginStatusFilter(
  id: PluginStatusFilterId,
): PluginStatusFilter {
  return { id, token: statusTokens[id] };
}

export function pluginCategoryFilter(
  category: PluginCategory,
): PluginSearchFilter {
  return {
    id: 'category',
    category,
    token: `@category:"${category}"`,
  };
}

export type PluginSearchIssueCode =
  | 'missing-category-value'
  | 'unknown-category'
  | 'invalid-expression'
  | 'conflicting-filters';

export interface PluginSearchIssue {
  code: PluginSearchIssueCode;
  /** The source expression that produced the issue. */
  token: string;
  message: string;
}

export interface PluginSearchQuery {
  text: string[];
  category?: PluginCategory;
  installed?: boolean;
  updates?: boolean;
  builtin?: boolean;
  enabled?: boolean;
  disabled?: boolean;
  /** Contradictory filters reject every plugin instead of guessing. */
  conflict?: boolean;
}

export interface PluginSearchParseResult {
  query: PluginSearchQuery;
  issues: PluginSearchIssue[];
  /** Recognized filter expressions in input order, for menu state and chips. */
  filters: PluginSearchFilter[];
}

interface QueryToken {
  raw: string;
  /** False when a quote was opened but never closed. */
  closed: boolean;
}

function tokenize(input: string): QueryToken[] {
  const tokens: QueryToken[] = [];
  let raw = '';
  let quote = '';
  let escaped = false;
  for (const char of input) {
    if (quote) {
      raw += char;
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === quote) quote = '';
    } else if (char === '"' || char === "'") {
      raw += char;
      quote = char;
    } else if (/\s/u.test(char)) {
      if (raw) {
        tokens.push({ raw, closed: true });
        raw = '';
      }
    } else {
      raw += char;
    }
  }
  if (raw) tokens.push({ raw, closed: !quote });
  return tokens;
}

function decodeQuoted(value: string): string | undefined {
  const quote = value[0];
  let decoded = '';
  let escaped = false;
  for (let index = 1; index < value.length; index++) {
    const char = value[index];
    if (escaped) {
      decoded += char;
      escaped = false;
    } else if (char === '\\') {
      escaped = true;
    } else if (char === quote) {
      return index === value.length - 1 ? decoded : undefined;
    } else {
      decoded += char;
    }
  }
  return undefined;
}

function decodeText(raw: string): string | undefined {
  return raw.startsWith('"') || raw.startsWith("'") ? decodeQuoted(raw) : raw;
}

function decodeCategoryValue(value: string): string | undefined {
  if (value.startsWith('"') || value.startsWith("'"))
    return decodeQuoted(value);
  return /["']/u.test(value) ? undefined : value;
}

type TokenAnalysis =
  | { kind: 'text'; value: string }
  | { kind: 'filter'; filter: PluginSearchFilter }
  | { kind: 'invalid'; issue: PluginSearchIssue };

function invalid(
  token: string,
  code: PluginSearchIssueCode,
  message: string,
): TokenAnalysis {
  return { kind: 'invalid', issue: { code, token, message } };
}

function analyzeToken(token: QueryToken): TokenAnalysis {
  if (!token.closed)
    return invalid(
      token.raw,
      'invalid-expression',
      `无效的筛选表达式：${token.raw}`,
    );

  if (/^@category(?=$|:)/iu.test(token.raw)) {
    const rawValue = /^@category(?::([\s\S]*))?$/iu.exec(token.raw)?.[1];
    if (rawValue === undefined || !rawValue.trim())
      return invalid(
        token.raw,
        'missing-category-value',
        `筛选表达式缺少分类：${token.raw}`,
      );
    const decoded = decodeCategoryValue(rawValue);
    if (decoded === undefined)
      return invalid(
        token.raw,
        'invalid-expression',
        `无效的筛选表达式：${token.raw}`,
      );
    const category = decoded.normalize('NFKC').trim().toLowerCase();
    if (!isPluginCategory(category))
      return invalid(token.raw, 'unknown-category', `未知插件分类：${decoded}`);
    return { kind: 'filter', filter: pluginCategoryFilter(category) };
  }

  const status = /^@([a-z][a-z0-9-]*)([\s\S]*)$/iu.exec(token.raw);
  if (status && Object.hasOwn(statusTokens, status[1].toLowerCase())) {
    const id = status[1].toLowerCase() as PluginStatusFilterId;
    if (!status[2]) return { kind: 'filter', filter: pluginStatusFilter(id) };
    return invalid(
      token.raw,
      'invalid-expression',
      `无效的筛选表达式：${token.raw}`,
    );
  }

  const text = decodeText(token.raw);
  return text === undefined
    ? invalid(token.raw, 'invalid-expression', `无效的筛选表达式：${token.raw}`)
    : { kind: 'text', value: text };
}

function normalizeText(value: string) {
  return value.normalize('NFKC').trim().toLowerCase();
}

/** Parse a single query string. Parsing is independent from plugin matching. */
export function parsePluginQuery(input: string): PluginSearchParseResult {
  const query: PluginSearchQuery = { text: [] };
  const issues: PluginSearchIssue[] = [];
  const filters: PluginSearchFilter[] = [];
  const seen = new Set<string>();

  for (const token of tokenize(input)) {
    const analysis = analyzeToken(token);
    if (analysis.kind === 'invalid') {
      issues.push(analysis.issue);
      continue;
    }
    if (analysis.kind === 'text') {
      const text = normalizeText(analysis.value);
      if (text) query.text.push(text);
      continue;
    }

    const { filter } = analysis;
    if (filter.id === 'category') {
      const category = filter.category!;
      if (query.category === undefined) query.category = category;
      else if (query.category !== category) {
        query.conflict = true;
        issues.push({
          code: 'conflicting-filters',
          token: filter.token,
          message: `筛选条件冲突：@category:"${query.category}" 与 @category:"${category}"`,
        });
      }
    } else {
      switch (filter.id) {
        case 'installed':
          query.installed = true;
          break;
        case 'updates':
          query.updates = true;
          break;
        case 'builtin':
          query.builtin = true;
          break;
        case 'enabled':
          query.enabled = true;
          break;
        case 'disabled':
          query.disabled = true;
          break;
      }
    }

    const key =
      filter.id === 'category' ? `category:${filter.category}` : filter.id;
    if (!seen.has(key)) {
      seen.add(key);
      filters.push(filter);
    }
  }

  if (query.enabled && query.disabled) {
    query.conflict = true;
    issues.push({
      code: 'conflicting-filters',
      token: statusTokens.enabled,
      message: '筛选条件冲突：@enabled 与 @disabled 不能同时使用',
    });
  }
  if (query.installed && query.updates) {
    query.conflict = true;
    issues.push({
      code: 'conflicting-filters',
      token: statusTokens.installed,
      message: '筛选条件冲突：@installed 与 @updates 不能同时使用',
    });
  }

  return { query, issues, filters };
}

export interface PluginSearchDocument {
  /** Stable plugin ID or package name; always searched. */
  name: string;
  /** Additional identifiers such as the npm package name. */
  aliases?: readonly string[];
  displayName?: string;
  description?: string;
  category?: PluginCategory;
  tags?: readonly string[];
  installed?: boolean;
  updates?: boolean;
  builtin?: boolean;
  enabled?: boolean;
}

function searchableText(document: PluginSearchDocument) {
  const values = [
    document.name,
    ...(document.aliases ?? []),
    document.displayName,
    document.description,
    document.category ?? PluginCategory.Other,
    ...(document.tags ?? []),
  ];
  return values
    .filter((value): value is string => !!value)
    .join('\n')
    .normalize('NFKC')
    .toLowerCase();
}

/** Compile a query once, then reuse it for a list of documents. */
export function createPluginMatcher(
  query: PluginSearchQuery,
): (document: PluginSearchDocument) => boolean {
  const terms = query.text.map(normalizeText).filter(Boolean);
  return (document) => {
    if (query.conflict) return false;
    if (
      query.category !== undefined &&
      (document.category ?? PluginCategory.Other) !== query.category
    )
      return false;
    if (query.installed && document.installed !== true) return false;
    if (query.updates && document.updates !== true) return false;
    if (query.builtin && document.builtin !== true) return false;
    if (query.enabled && document.enabled !== true) return false;
    if (query.disabled && document.enabled !== false) return false;
    if (!terms.length) return true;
    const text = searchableText(document);
    return terms.every((term) => text.includes(term));
  };
}

export function matchesPluginQuery(
  document: PluginSearchDocument,
  query: PluginSearchQuery,
): boolean {
  return createPluginMatcher(query)(document);
}

export function filterPluginSearch<T>(
  items: readonly T[],
  query: PluginSearchQuery,
  toDocument: (item: T) => PluginSearchDocument,
): T[] {
  const matches = createPluginMatcher(query);
  return items.filter((item) => matches(toDocument(item)));
}

/** Runtime snapshot rows are installed by definition. */
export function pluginSearchDocument(
  plugin: PluginInfo,
  options: { updates?: boolean } = {},
): PluginSearchDocument {
  return {
    name: plugin.id,
    description: plugin.description,
    category: plugin.metadata?.category ?? PluginCategory.Other,
    tags: plugin.metadata?.tags,
    installed: true,
    builtin: plugin.source === 'builtin',
    enabled: plugin.enabled,
    ...(options.updates === undefined ? {} : { updates: options.updates }),
  };
}

/** Market entries are matched by title, package name and plugin ID. */
export function marketSearchDocument(
  item: MarketItem,
  installedVersion?: string,
  enabled?: boolean,
): PluginSearchDocument {
  return {
    name: item.id,
    aliases: [item.name],
    displayName: item.title,
    description: item.description,
    category: item.category,
    tags: item.tags,
    installed: installedVersion !== undefined,
    updates:
      installedVersion !== undefined && hasMarketUpdate(installedVersion, item),
    builtin: false,
    ...(installedVersion !== undefined && enabled !== undefined
      ? { enabled }
      : {}),
  };
}

function isSameFilter(a: PluginSearchFilter, b: PluginSearchFilter) {
  return a.id === b.id && a.category === b.category;
}

/** All currently recognized filters, including manually typed expressions. */
export function activePluginSearchFilters(input: string): PluginSearchFilter[] {
  const filters: PluginSearchFilter[] = [];
  const seen = new Set<string>();
  for (const token of tokenize(input)) {
    const analysis = analyzeToken(token);
    if (analysis.kind !== 'filter') continue;
    const key =
      analysis.filter.id === 'category'
        ? `category:${analysis.filter.category}`
        : analysis.filter.id;
    if (seen.has(key)) continue;
    seen.add(key);
    filters.push(analysis.filter);
  }
  return filters;
}

export function isPluginSearchFilterActive(
  input: string,
  filter: PluginSearchFilter,
) {
  return activePluginSearchFilters(input).some((active) =>
    isSameFilter(active, filter),
  );
}

/**
 * Menu selection replaces every filter expression while keeping free text.
 * Passing no filter clears all filter expressions.
 */
export function applyPluginSearchFilter(
  input: string,
  filter?: PluginSearchFilter,
): string {
  const kept = tokenize(input).flatMap((token) => {
    const analysis = analyzeToken(token);
    return analysis.kind === 'text' && analysis.value.trim() ? [token.raw] : [];
  });
  if (filter) kept.push(filter.token);
  return kept.join(' ');
}

/** Chip deletion removes only the matching expression. */
export function removePluginSearchFilter(
  input: string,
  filter: PluginSearchFilter,
): string {
  return tokenize(input)
    .filter((token) => {
      const analysis = analyzeToken(token);
      return !(
        analysis.kind === 'filter' && isSameFilter(analysis.filter, filter)
      );
    })
    .map((token) => token.raw)
    .join(' ');
}

export function togglePluginSearchFilter(
  input: string,
  filter: PluginSearchFilter,
): string {
  return isPluginSearchFilterActive(input, filter)
    ? removePluginSearchFilter(input, filter)
    : applyPluginSearchFilter(input, filter);
}
