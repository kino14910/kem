import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  compareMarketVersions,
  hasMarketUpdate,
  latestCompatibleRelease,
} from '../src/shared/market-index.ts';
import {
  activePluginSearchFilters,
  applyPluginSearchFilter,
  matchesPluginQuery,
  marketSearchDocument,
  parsePluginQuery,
  pluginCategoryFilter,
  pluginSearchDocument,
  pluginStatusFilter,
  PLUGIN_STATUS_FILTERS,
  removePluginSearchFilter,
  togglePluginSearchFilter,
} from '../src/shared/plugin-search.ts';

const matches = (document, input) =>
  matchesPluginQuery(document, parsePluginQuery(input).query);

const release = (version, apiVersion = 1) => ({
  id: 'music',
  name: '@rem2/music-player',
  version,
  registry: 'https://registry.example/',
  apiVersion,
});

const marketItem = (overrides = {}) => ({
  id: 'music',
  name: '@rem2/music-player',
  title: 'Music Player',
  description: 'Play lyrics offline',
  category: 'media',
  tags: ['lyrics', 'audio'],
  versions: [release('2.0.0'), release('3.0.0', 2)],
  ...overrides,
});

test('query parser separates free text from filter expressions', () => {
  assert.deepEqual(parsePluginQuery('').query, { text: [] });
  assert.deepEqual(parsePluginQuery('music').query, { text: ['music'] });
  assert.deepEqual(parsePluginQuery('ＭＵＳＩＣ Player').query, {
    text: ['music', 'player'],
  });
  assert.deepEqual(parsePluginQuery('"music player"').query, {
    text: ['music player'],
  });
  assert.deepEqual(parsePluginQuery('@category:"media"').query, {
    text: [],
    category: 'media',
  });
  assert.deepEqual(parsePluginQuery('@category:Media').query, {
    text: [],
    category: 'media',
  });

  const mixed = parsePluginQuery('music @category:"media" @installed');
  assert.deepEqual(mixed.query, {
    text: ['music'],
    category: 'media',
    installed: true,
  });
  assert.deepEqual(mixed.filters, [
    { id: 'category', category: 'media', token: '@category:"media"' },
    { id: 'installed', token: '@installed' },
  ]);
  assert.deepEqual(parsePluginQuery('@installed music').query, {
    text: ['music'],
    installed: true,
  });
});

test('all status expressions are recognized case-insensitively', () => {
  for (const filter of PLUGIN_STATUS_FILTERS) {
    const parsed = parsePluginQuery(filter.token);
    assert.equal(parsed.query[filter.id], true);
    assert.equal(parsed.issues.length, 0);
    assert.equal(parsed.query.conflict, undefined);
    assert.equal(
      parsePluginQuery(filter.token.toUpperCase()).query[filter.id],
      true,
    );
  }
});

test('invalid expressions are reported and never become filters', () => {
  for (const [input, code] of [
    ['@category', 'missing-category-value'],
    ['@category:', 'missing-category-value'],
    ['@category:"video"', 'unknown-category'],
    ['@category:"media"x', 'invalid-expression'],
    ['@installed:true', 'invalid-expression'],
    ['"unterminated', 'invalid-expression'],
  ]) {
    const parsed = parsePluginQuery(input);
    assert.equal(parsed.issues.length, 1);
    assert.equal(parsed.issues[0].code, code);
    assert.equal(parsed.query.category, undefined);
    assert.deepEqual(parsed.query.text, []);
    assert.deepEqual(parsed.filters, []);
  }

  assert.deepEqual(parsePluginQuery('@test/download'), {
    query: { text: ['@test/download'] },
    issues: [],
    filters: [],
  });
  assert.deepEqual(parsePluginQuery('@categoryx:"media"').query.text, [
    '@categoryx:"media"',
  ]);
});

test('contradictory filters fail closed while duplicates stay idempotent', () => {
  const states = parsePluginQuery('@enabled @disabled');
  assert.equal(states.query.conflict, true);
  assert.equal(states.query.enabled, true);
  assert.equal(states.query.disabled, true);
  assert.equal(states.issues[0].code, 'conflicting-filters');

  const updates = parsePluginQuery('@installed @updates');
  assert.equal(updates.query.conflict, true);
  assert.equal(updates.issues[0].code, 'conflicting-filters');

  const categories = parsePluginQuery(
    '@category:"media" @category:"development"',
  );
  assert.equal(categories.query.conflict, true);
  assert.equal(categories.query.category, 'media');
  assert.equal(categories.filters.length, 2);

  const duplicate = parsePluginQuery('@installed @installed');
  assert.equal(duplicate.query.conflict, undefined);
  assert.equal(duplicate.filters.length, 1);
});

test('matcher covers names, descriptions, categories, tags and real state', () => {
  assert.equal(matches({ name: '@rem2/music-player' }, 'music'), true);
  assert.equal(
    matches({ name: 'x', displayName: 'Music Player' }, 'player'),
    true,
  );
  assert.equal(
    matches({ name: 'x', description: 'Play lyrics offline' }, 'lyrics'),
    true,
  );
  assert.equal(
    matches({ name: 'x', category: 'media' }, '@category:"media"'),
    true,
  );
  assert.equal(matches({ name: 'x', category: 'media' }, 'media'), true);
  assert.equal(
    matches({ name: 'x', tags: ['lyrics', 'audio'] }, 'lyrics'),
    true,
  );
  assert.equal(matches({ name: 'x' }, '@category:"other"'), true);

  assert.equal(
    matches({ name: 'music', tags: ['audio'] }, 'music lyrics'),
    false,
  );
  assert.equal(
    matches({ name: 'music', tags: ['lyrics'] }, 'music lyrics'),
    true,
  );

  assert.equal(matches({ name: 'x', installed: true }, '@installed'), true);
  assert.equal(matches({ name: 'x' }, '@installed'), false);
  assert.equal(matches({ name: 'x', updates: true }, '@updates'), true);
  assert.equal(matches({ name: 'x', builtin: true }, '@builtin'), true);
  assert.equal(matches({ name: 'x', enabled: true }, '@enabled'), true);
  assert.equal(matches({ name: 'x', enabled: false }, '@disabled'), true);
  assert.equal(matches({ name: 'x' }, '@disabled'), false);
  assert.equal(matches({ name: 'x' }, '@enabled'), false);

  const plugin = {
    name: 'music',
    category: 'media',
    tags: ['lyrics'],
    installed: true,
    enabled: true,
  };
  assert.equal(
    matches(plugin, 'lyrics @category:"media" @installed @enabled'),
    true,
  );
  assert.equal(
    matches({ ...plugin, category: 'development' }, 'lyrics @category:"media"'),
    false,
  );
  assert.equal(
    matches(
      { name: 'x', installed: true, updates: true },
      '@installed @updates',
    ),
    false,
  );
});

test('runtime and market adapters expose the documented state sources', () => {
  const plugin = {
    id: 'clock',
    entry: 'clock',
    source: 'builtin',
    enabled: true,
    state: 'active',
    metadata: { category: 'system', version: '1' },
  };
  const document = pluginSearchDocument(plugin);
  assert.equal(document.name, 'clock');
  assert.equal(document.category, 'system');
  assert.equal(document.installed, true);
  assert.equal(document.builtin, true);
  assert.equal(document.enabled, true);
  assert.equal(
    matchesPluginQuery(document, parsePluginQuery('@builtin clock').query),
    true,
  );
  assert.equal(pluginSearchDocument(plugin, { updates: true }).updates, true);

  const item = marketItem();
  const market = marketSearchDocument(item, '1.0.0', true);
  assert.equal(market.name, 'music');
  assert.deepEqual(market.aliases, ['@rem2/music-player']);
  assert.equal(market.displayName, 'Music Player');
  assert.equal(market.category, 'media');
  assert.equal(market.installed, true);
  assert.equal(market.updates, true);
  assert.equal(market.enabled, true);

  const uninstalled = marketSearchDocument(item);
  assert.equal(uninstalled.installed, false);
  assert.equal(uninstalled.updates, false);
  assert.equal(uninstalled.enabled, undefined);
});

test('update detection uses compatible semver releases only', () => {
  const item = marketItem();
  assert.equal(latestCompatibleRelease(item)?.version, '2.0.0');
  assert.equal(hasMarketUpdate('1.0.0', item), true);
  assert.equal(hasMarketUpdate('2.0.0', item), false);
  assert.equal(hasMarketUpdate(undefined, item), false);
  assert.equal(
    hasMarketUpdate('1.0.0', marketItem({ versions: [release('3.0.0', 2)] })),
    false,
  );

  assert.equal(compareMarketVersions('1.0.0', '1.0.1'), -1);
  assert.ok(compareMarketVersions('1.0.0-rc.2', '1.0.0-rc.10') < 0);
  assert.ok(compareMarketVersions('1.0.0-rc.10', '1.0.0') < 0);
  assert.equal(compareMarketVersions('1.0.0+build.1', '1.0.0+build.2'), 0);
});

test('filter helpers replace menu filters while preserving free text', () => {
  const installed = pluginStatusFilter('installed');
  const media = pluginCategoryFilter('media');

  assert.equal(
    applyPluginSearchFilter('music @category:"media"', installed),
    'music @installed',
  );
  assert.equal(
    applyPluginSearchFilter('music @installed', media),
    'music @category:"media"',
  );
  assert.equal(applyPluginSearchFilter('music @installed'), 'music');
  assert.equal(
    applyPluginSearchFilter('"music player" @installed', media),
    '"music player" @category:"media"',
  );
  assert.equal(applyPluginSearchFilter('', media), '@category:"media"');
  assert.equal(
    applyPluginSearchFilter('@category:"video" music', installed),
    'music @installed',
  );
  assert.equal(
    applyPluginSearchFilter('@test/download', installed),
    '@test/download @installed',
  );

  assert.equal(
    removePluginSearchFilter('music @category:"media" @installed', installed),
    'music @category:"media"',
  );
  assert.equal(
    removePluginSearchFilter('music @category:"media" @installed', media),
    'music @installed',
  );

  assert.equal(
    togglePluginSearchFilter('music @installed', installed),
    'music',
  );
  assert.equal(
    togglePluginSearchFilter('music', installed),
    'music @installed',
  );

  assert.deepEqual(
    activePluginSearchFilters('@category:Media @INSTALLED @test/download'),
    [media, installed],
  );
});
