import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  categoryLabels,
  pluginFilterChips,
  pluginFilterKey,
  pluginFilterLabel,
  statusFilterLabels,
} from '../src/client/features/plugin-manager/plugin-display.ts';
import {
  isPluginCategory,
  normalizePluginTags,
  parsePluginMetadata,
  PLUGIN_CATEGORIES,
  PLUGIN_TAG_MAX_LENGTH,
  PLUGIN_TAGS_MAX,
} from '../src/shared/plugin-metadata.ts';
import {
  PLUGIN_STATUS_FILTERS,
  pluginCategoryFilter,
  pluginStatusFilter,
} from '../src/shared/plugin-search.ts';

test('categories come from one enum and have a display label', () => {
  assert.deepEqual(PLUGIN_CATEGORIES, [
    'media',
    'productivity',
    'development',
    'system',
    'network',
    'customization',
    'integration',
    'game',
    'other',
  ]);
  assert.equal(Object.isFrozen(PLUGIN_CATEGORIES), true);
  for (const category of PLUGIN_CATEGORIES) {
    assert.equal(isPluginCategory(category), true);
    assert.ok(categoryLabels[category]);
  }
  assert.deepEqual(
    Object.keys(categoryLabels).sort(),
    [...PLUGIN_CATEGORIES].sort(),
  );
  assert.equal(isPluginCategory('video'), false);
  assert.equal(isPluginCategory('MEDIA'), false);
  assert.equal(isPluginCategory(undefined), false);
});

test('free tags are trimmed, lowercased, deduped, capped and validated', () => {
  assert.deepEqual(
    normalizePluginTags([
      '  Music  ',
      'MUSIC',
      'music-player',
      '',
      '   ',
      'Music Player',
      'a'.repeat(PLUGIN_TAG_MAX_LENGTH + 1),
      'lyrics',
      3,
      null,
    ]),
    ['music', 'music-player', 'lyrics'],
  );
  assert.deepEqual(normalizePluginTags('music'), []);
  assert.deepEqual(normalizePluginTags(['ＭＵＳＩＣ']), ['music']);

  const many = Array.from(
    { length: PLUGIN_TAGS_MAX + 5 },
    (_, index) => `tag-${index}`,
  );
  assert.deepEqual(normalizePluginTags(many), many.slice(0, PLUGIN_TAGS_MAX));
});

test('metadata parsing migrates a missing category and rejects invalid input', () => {
  assert.deepEqual(parsePluginMetadata(undefined), { category: 'other' });
  assert.deepEqual(parsePluginMetadata({}), { category: 'other' });
  assert.deepEqual(
    parsePluginMetadata({ category: 'media', tags: [' Music ', 'music'] }),
    { category: 'media', tags: ['music'] },
  );
  assert.deepEqual(
    parsePluginMetadata({ category: 'customization', tags: ['', '  '] }),
    { category: 'customization' },
  );

  assert.throws(
    () => parsePluginMetadata({ category: 'video' }, 'sample'),
    /Invalid plugin category for sample: video/,
  );
  assert.throws(
    () => parsePluginMetadata({ category: 'media', tags: 'music' }, 'sample'),
    /Invalid plugin tags for sample/,
  );
  assert.throws(
    () => parsePluginMetadata('media', 'sample'),
    /Invalid plugin metadata for sample/,
  );
});

test('filter chips and labels are derived from the query string', () => {
  assert.deepEqual(
    pluginFilterChips('music @category:"media" @installed').map(
      ({ filter, label }) => [filter.id, label],
    ),
    [
      ['category', '类别：媒体'],
      ['installed', '已安装'],
    ],
  );
  assert.equal(
    pluginFilterLabel(pluginCategoryFilter('customization')),
    '类别：主题与外观',
  );
  assert.equal(
    pluginFilterKey(pluginCategoryFilter('media')),
    'category:media',
  );
  assert.equal(pluginFilterKey(pluginStatusFilter('updates')), 'updates');
  assert.deepEqual(pluginFilterChips(''), []);

  for (const filter of PLUGIN_STATUS_FILTERS) {
    assert.ok(statusFilterLabels[filter.id]);
    assert.equal(pluginFilterLabel(filter), statusFilterLabels[filter.id]);
  }
});
