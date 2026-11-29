/** Stable, code-defined plugin categories. Display names belong to the UI. */
export const PluginCategory = {
  Media: 'media',
  Productivity: 'productivity',
  Development: 'development',
  System: 'system',
  Network: 'network',
  Customization: 'customization',
  Integration: 'integration',
  Game: 'game',
  Other: 'other',
} as const;

export type PluginCategory =
  (typeof PluginCategory)[keyof typeof PluginCategory];

export const PLUGIN_CATEGORIES: readonly PluginCategory[] = Object.freeze(
  Object.values(PluginCategory),
);

const categories = new Set<string>(PLUGIN_CATEGORIES);

export function isPluginCategory(value: unknown): value is PluginCategory {
  return typeof value === 'string' && categories.has(value);
}

/** A tag is a single lowercase kebab-case word: `lyrics`, `music-player`. */
export const PLUGIN_TAG_MAX_LENGTH = 32;
export const PLUGIN_TAGS_MAX = 20;

const tagPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Tolerant normalization for search and display. Invalid entries are dropped. */
export function normalizePluginTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const value of input) {
    if (typeof value !== 'string') continue;
    const tag = value.normalize('NFKC').trim().toLowerCase();
    if (
      !tag ||
      tag.length > PLUGIN_TAG_MAX_LENGTH ||
      !tagPattern.test(tag) ||
      seen.has(tag)
    )
      continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length === PLUGIN_TAGS_MAX) break;
  }
  return tags;
}

export interface PluginMetadata {
  category: PluginCategory;
  tags?: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Parse author-supplied plugin metadata. A missing category is migrated to
 * `other`; an unknown category or non-array `tags` is an authoring error.
 * Tags themselves are normalized: trimmed, lowercased, deduped, capped, and
 * invalid entries are dropped.
 */
export function parsePluginMetadata(
  input: unknown,
  label = 'plugin',
): PluginMetadata {
  if (input === undefined || input === null) {
    return { category: PluginCategory.Other };
  }
  if (!isRecord(input)) throw new Error(`Invalid plugin metadata for ${label}`);
  const { category, tags } = input;
  if (category !== undefined && !isPluginCategory(category))
    throw new Error(
      `Invalid plugin category for ${label}: ${String(category)}`,
    );
  if (tags !== undefined && !Array.isArray(tags))
    throw new Error(`Invalid plugin tags for ${label}`);
  const normalized = normalizePluginTags(tags);
  return {
    category: category ?? PluginCategory.Other,
    ...(normalized.length ? { tags: normalized } : {}),
  };
}
