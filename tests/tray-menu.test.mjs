import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildTrayMenu, buildTrayTooltip } from '../src/desktop/tray-menu.ts';
import {
  emptyTrayState,
  parseTrayItemCommand,
  trayItemCommand,
  truncateTrayText,
  validateTrayState,
} from '../src/shared/tray.ts';

const commands = [];
const actions = {
  showWindow: () => commands.push('show-window'),
  item: (id) => commands.push(trayItemCommand(id)),
  settings: () => commands.push('settings'),
  quit: () => commands.push('quit'),
};

function state(overrides = {}) {
  return {
    ...emptyTrayState(),
    ...overrides,
  };
}

function lyricsItem(overrides = {}) {
  return {
    id: 'local-lyrics.desktop',
    label: '桌面歌词',
    type: 'checkbox',
    checked: false,
    enabled: true,
    order: 0,
    ...overrides,
  };
}

function item(menu, id) {
  return menu.find((entry) => entry.id === id);
}

test('empty state keeps the native actions without transport rows', () => {
  const menu = buildTrayMenu(state(), actions, 'win32');
  assert.equal(item(menu, 'track-title').label, '未在播放');
  assert.equal(item(menu, 'track-title').enabled, false);
  assert.equal(item(menu, 'previous'), undefined);
  assert.equal(item(menu, 'play-pause'), undefined);
  assert.equal(item(menu, 'next'), undefined);
  assert.equal(item(menu, 'show-window').enabled ?? true, true);
  assert.equal(item(menu, 'settings').enabled ?? true, true);
  assert.equal(item(menu, 'quit').enabled ?? true, true);
  assert.deepEqual(
    menu.filter((entry) => entry.id).map((entry) => entry.id),
    ['track-title', 'show-window', 'settings', 'quit'],
  );
});

test('contributed items stay between the track and native actions', () => {
  const menu = buildTrayMenu(
    state({
      hasPlayer: true,
      playbackState: 'playing',
      currentTrack: { id: 't1', title: '夜航', artist: 'Kino' },
      items: [lyricsItem({ checked: true })],
    }),
    actions,
    'win32',
  );
  assert.equal(item(menu, 'track-title').label, '夜航');
  const lyrics = item(menu, 'item:local-lyrics.desktop');
  assert.equal(lyrics.type, 'checkbox');
  assert.equal(lyrics.checked, true);
  assert.equal(lyrics.enabled, true);
  assert.equal(lyrics.label, '桌面歌词');
  assert.deepEqual(
    menu.filter((entry) => entry.id).map((entry) => entry.id),
    [
      'track-title',
      'item:local-lyrics.desktop',
      'show-window',
      'settings',
      'quit',
    ],
  );
  // Native sublabels are limited to macOS.
  assert.equal(item(menu, 'track-title').sublabel, undefined);
});

test('macOS places the artist in the native sublabel', () => {
  const menu = buildTrayMenu(
    state({
      hasPlayer: true,
      playbackState: 'playing',
      currentTrack: { id: 't1', title: '夜航', artist: 'Kino' },
    }),
    actions,
    'darwin',
  );
  assert.equal(item(menu, 'track-title').sublabel, 'Kino');
});

test('long titles are truncated without splitting characters', () => {
  const long = '夜'.repeat(100);
  const menu = buildTrayMenu(
    state({
      hasPlayer: true,
      playbackState: 'playing',
      currentTrack: { id: 't1', title: long },
    }),
    actions,
  );
  const label = item(menu, 'track-title').label;
  assert.ok(Array.from(label).length <= 60);
  assert.ok(label.endsWith('…'));
  assert.equal(truncateTrayText('短标题'), '短标题');
});

test('tooltips carry the artist but never build menu rows from the full title', () => {
  const tooltip = buildTrayTooltip(
    state({
      hasPlayer: true,
      currentTrack: { id: 't1', title: '夜航', artist: 'Kino' },
    }),
  );
  assert.equal(tooltip, 'KEM · 夜航 — Kino');
  assert.equal(buildTrayTooltip(emptyTrayState()), 'KEM');
  assert.equal(buildTrayTooltip(state({ hasPlayer: true })), 'KEM · 未在播放');
});

test('menu clicks dispatch stable action ids', () => {
  commands.length = 0;
  const menu = buildTrayMenu(
    state({
      hasPlayer: true,
      playbackState: 'playing',
      currentTrack: { id: 't1', title: '夜航' },
      items: [lyricsItem({ checked: true })],
    }),
    actions,
  );
  for (const id of [
    'item:local-lyrics.desktop',
    'show-window',
    'settings',
    'quit',
  ])
    item(menu, id).click();
  assert.deepEqual(commands, [
    'item:local-lyrics.desktop',
    'show-window',
    'settings',
    'quit',
  ]);
});

test('state validation rejects malformed input and normalizes items', () => {
  assert.deepEqual(validateTrayState(emptyTrayState()), emptyTrayState());
  const normalized = validateTrayState({
    hasPlayer: true,
    playbackState: 'playing',
    currentTrack: { id: 't1', title: '  夜航  ', artist: '  ' },
    items: [
      lyricsItem({ checked: true, order: 2 }),
      lyricsItem({ id: 'other.item', order: 1, type: 'normal', checked: true }),
    ],
  });
  assert.deepEqual(normalized.currentTrack, { id: 't1', title: '夜航' });
  assert.deepEqual(
    normalized.items.map(({ id, order, checked }) => ({ id, order, checked })),
    [
      { id: 'other.item', order: 1, checked: false },
      { id: 'local-lyrics.desktop', order: 2, checked: true },
    ],
  );

  for (const invalid of [
    null,
    { ...emptyTrayState(), hasPlayer: 'yes' },
    { ...emptyTrayState(), playbackState: 'buffering' },
    { ...emptyTrayState(), items: [lyricsItem({ id: '' })] },
    { ...emptyTrayState(), items: [lyricsItem({ type: 'radio' })] },
    { ...emptyTrayState(), items: [lyricsItem({ label: '' })] },
    {
      ...emptyTrayState(),
      items: [lyricsItem(), lyricsItem()],
    },
    { ...emptyTrayState(), currentTrack: { id: '', title: 'x' } },
    { ...emptyTrayState(), currentTrack: { id: 't', title: '' } },
    { ...emptyTrayState(), currentTrack: { id: 't', title: 'x', artist: 3 } },
  ])
    assert.throws(() => validateTrayState(invalid));
});

test('item commands round-trip through a stable prefix', () => {
  assert.equal(
    trayItemCommand('local-lyrics.desktop'),
    'item:local-lyrics.desktop',
  );
  assert.equal(
    parseTrayItemCommand('item:local-lyrics.desktop'),
    'local-lyrics.desktop',
  );
  assert.equal(parseTrayItemCommand('settings'), undefined);
  assert.equal(parseTrayItemCommand('item:'), undefined);
  assert.equal(parseTrayItemCommand('item:bad id'), undefined);
});
