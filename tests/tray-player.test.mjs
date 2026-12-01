import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  TRAY_PLAYER_CHANNELS,
  canControlTrayPlayer,
  isTrayPlayerCommand,
} from '../src/shared/tray-player.ts';
import { emptyTrayState } from '../src/shared/tray.ts';

test('the player window only accepts transport commands', () => {
  for (const command of ['previous', 'play-pause', 'next'])
    assert.equal(isTrayPlayerCommand(command), true);
  for (const command of ['settings', 'quit', 'item:lyrics', '', null, 3])
    assert.equal(isTrayPlayerCommand(command), false);
});

test('controls follow the same availability rule as the media session', () => {
  assert.equal(canControlTrayPlayer(emptyTrayState()), false);
  assert.equal(
    canControlTrayPlayer({ ...emptyTrayState(), hasPlayer: true }),
    false,
  );
  assert.equal(
    canControlTrayPlayer({
      ...emptyTrayState(),
      hasPlayer: true,
      currentTrack: { id: 't1', title: '夜航' },
    }),
    true,
  );
});

test('player window channels stay stable', () => {
  assert.deepEqual(TRAY_PLAYER_CHANNELS, {
    getState: 'kem:tray-player:get-state',
    command: 'kem:tray-player:command',
    state: 'kem:tray-player:state',
  });
});
