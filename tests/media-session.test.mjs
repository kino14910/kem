import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Context } from '@deepseek-ai/cordis';
import { MediaSessionService } from '../src/client/state/media-session.ts';
import { createTrayProjection } from '../src/client/runtime/tray-projection.ts';
import { TrayService } from '../src/client/state/tray.ts';
import { emptyTrayState, validateTrayState } from '../src/shared/tray.ts';

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const flush = async () => {
  await tick();
  await tick();
};

function fakeTray() {
  const states = [];
  let command;
  return {
    states,
    bridge: {
      setState: async (state) => states.push(state),
      ready: async () => {},
      onCommand(listener) {
        command = listener;
        return () => {
          command = undefined;
        };
      },
    },
    last: () => states.at(-1),
    async command(message) {
      command?.(message);
      await flush();
    },
  };
}

function fakePlayer(id = 'fake-player') {
  let state = { track: null, playback: 'stopped' };
  const listeners = new Set();
  const calls = [];
  let disposed = 0;
  return {
    calls,
    get disposed() {
      return disposed;
    },
    set(next) {
      state = next;
      for (const listener of listeners) listener(state);
    },
    session: {
      id,
      async getState() {
        return state;
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      play: async () => calls.push('play'),
      pause: async () => calls.push('pause'),
      stop: async () => calls.push('stop'),
      previous: async () => calls.push('previous'),
      next: async () => calls.push('next'),
      dispose() {
        disposed += 1;
      },
    },
  };
}

async function setup(t, { project = true } = {}) {
  const root = new Context();
  t.after(() => root.fiber.dispose());
  await root.plugin(MediaSessionService);
  const tray = fakeTray();
  const settings = [];
  if (project) {
    await root.plugin(TrayService);
    root.effect(() =>
      createTrayProjection({
        bridge: tray.bridge,
        tray: root.tray,
        media: root.mediaSession,
        openSettings: () => settings.push('settings'),
      }),
    );
    await flush();
  }
  return { root, tray, settings };
}

function register(root, body) {
  return root.plugin({ inject: ['mediaSession'], apply: body });
}

test('publishes the empty state and follows a dynamically registered player', async (t) => {
  const { root, tray } = await setup(t);
  assert.deepEqual(tray.last(), emptyTrayState());
  assert.equal(root.mediaSession.hasPlayer, false);
  const presence = [];
  root.mediaSession.subscribePlayer(() =>
    presence.push(root.mediaSession.hasPlayer),
  );

  const player = fakePlayer();
  const plugin = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(player.session),
  );
  await plugin.await();
  await flush();
  assert.equal(root.mediaSession.hasPlayer, true);
  assert.deepEqual(presence, [false, true]);
  assert.deepEqual(tray.last(), {
    ...emptyTrayState(),
    hasPlayer: true,
  });

  player.set({
    track: { id: 't1', title: '夜航', artist: 'Kino' },
    playback: 'playing',
  });
  await flush();
  assert.deepEqual(tray.last(), {
    currentTrack: { id: 't1', title: '夜航', artist: 'Kino' },
    playbackState: 'playing',
    hasPlayer: true,
    items: [],
  });

  await plugin.dispose();
  await flush();
  assert.deepEqual(tray.last(), emptyTrayState());
  assert.equal(root.mediaSession.hasPlayer, false);
  assert.deepEqual(presence, [false, true, false]);
  assert.equal(player.disposed, 1);
  assert.equal(player.session.id, 'fake-player');
});

test('routes transport commands and republishes the real player state', async (t) => {
  const { root, tray, settings } = await setup(t);
  const player = fakePlayer();
  const plugin = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(player.session),
  );
  await plugin.await();
  player.set({
    track: { id: 't1', title: '夜航' },
    playback: 'paused',
  });
  await flush();

  await tray.command('play-pause');
  assert.deepEqual(player.calls, ['play']);

  player.set({ track: { id: 't1', title: '夜航' }, playback: 'playing' });
  await flush();
  await tray.command('play-pause');
  assert.deepEqual(player.calls, ['play', 'pause']);

  await tray.command('previous');
  await tray.command('next');
  assert.deepEqual(player.calls, ['play', 'pause', 'previous', 'next']);

  await tray.command('settings');
  assert.deepEqual(settings, ['settings']);

  // Commands do not invent a new state: without an event or a new snapshot the
  // menu still reflects what the player reports.
  assert.equal(tray.last().playbackState, 'playing');

  player.set({ track: null, playback: 'stopped' });
  await flush();
  await tray.command('next');
  assert.deepEqual(player.calls, ['play', 'pause', 'previous', 'next']);
  await plugin.dispose();
});

test('media keys use the same player path as tray commands', async (t) => {
  const { root, tray } = await setup(t);
  const player = fakePlayer();
  const plugin = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(player.session),
  );
  await plugin.await();
  player.set({ track: { id: 't1', title: '夜航' }, playback: 'paused' });
  await flush();

  await root.mediaSession.handleMediaAction('play');
  await root.mediaSession.handleMediaAction('pause');
  await root.mediaSession.handleMediaAction('stop');
  await tray.command('next');
  assert.deepEqual(player.calls, ['play', 'pause', 'stop', 'next']);

  // No selected track means every transport action is meaningless.
  player.set({ track: null, playback: 'stopped' });
  await flush();
  const before = player.calls.length;
  await root.mediaSession.handleMediaAction('play');
  await root.mediaSession.handleMediaAction('toggle');
  await tray.command('previous');
  assert.equal(player.calls.length, before);
  await plugin.dispose();
});

test('ignores a repeated command while the first one is still running', async (t) => {
  const { root } = await setup(t);
  const { promise: pending, resolve: release } = Promise.withResolvers();
  const { promise: started, resolve: markStarted } = Promise.withResolvers();
  let nextCalls = 0;
  const player = fakePlayer();
  player.session.next = () => {
    nextCalls += 1;
    markStarted();
    return pending;
  };
  const plugin = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(player.session),
  );
  await plugin.await();
  player.set({ track: { id: 't1', title: '夜航' }, playback: 'playing' });
  await flush();

  const first = root.mediaSession.handleMediaAction('next');
  await started;
  await root.mediaSession.handleMediaAction('next');
  release();
  await first;
  assert.equal(nextCalls, 1);
  await plugin.dispose();
});

test('rejects a duplicate live id', async (t) => {
  const { root } = await setup(t);
  const first = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(fakePlayer().session),
  );
  await first.await();
  await assert.rejects(
    register(root, (ctx) =>
      ctx.mediaSession.registerPlayer(fakePlayer().session),
    ).await(),
    /播放器能力已由 fake-player 注册/,
  );
  await first.dispose();
});

test('a late initial snapshot cannot revive an unregistered player', async (t) => {
  const { root, tray } = await setup(t);
  let resolveInitial;
  const player = fakePlayer();
  player.session.getState = () =>
    new Promise((resolve) => {
      resolveInitial = resolve;
    });
  const plugin = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(player.session),
  );
  await plugin.await();
  await plugin.dispose();
  await flush();
  resolveInitial({ track: { id: 'late', title: '迟到' }, playback: 'playing' });
  await flush();
  assert.deepEqual(tray.last(), emptyTrayState());
});

const trackState = (id, playback = 'playing') => ({
  track: { id, title: id },
  playback,
});

async function addPlayer(root, player) {
  const fiber = register(root, (ctx) =>
    ctx.mediaSession.registerPlayer(player.session),
  );
  await fiber.await();
  return fiber;
}

test('projects and controls the same deterministic target across player changes', async (t) => {
  const { root, tray } = await setup(t);
  const { mediaSession } = root;
  const a = fakePlayer('a');
  const b = fakePlayer('b');
  const c = fakePlayer('c');
  const presence = [];
  mediaSession.subscribePlayer(() => presence.push(mediaSession.hasPlayer));
  let active;
  mediaSession.subscribeActive((state) => {
    active = state;
  });
  const aFiber = await addPlayer(root, a);
  const bFiber = await addPlayer(root, b);
  const cFiber = await addPlayer(root, c);
  assert.equal(active.id, 'a');

  a.set(trackState('a-1'));
  b.set(trackState('b-1'));
  a.set(trackState('a-2')); // Changing track while already playing does not steal focus.
  assert.equal(active.id, 'b');
  await tray.command('next');
  await mediaSession.handleMediaAction('previous');
  assert.deepEqual(b.calls, ['next', 'previous']);
  assert.deepEqual(a.calls, []);
  assert.equal(tray.last().currentTrack.id, 'b-1');

  b.set(trackState('b-1', 'paused'));
  assert.equal(active.id, 'a'); // A is still playing.
  a.set(trackState('a-2', 'paused'));
  assert.equal(active.id, 'b'); // B was the latest to start playing.
  await bFiber.dispose();
  assert.equal(active.id, 'a');
  await aFiber.dispose();
  assert.equal(active.id, 'c');
  await cFiber.dispose();
  assert.equal(active, null);
  assert.deepEqual(presence, [false, true, false]);
  assert.deepEqual([a.disposed, b.disposed, c.disposed], [1, 1, 1]);
});

test('a delayed initial read cannot supersede a newer subscription event', async (t) => {
  const { root } = await setup(t, { project: false });
  const player = fakePlayer();
  const initial = Promise.withResolvers();
  player.session.getState = () => initial.promise;
  await addPlayer(root, player);
  let active;
  root.mediaSession.subscribeActive((state) => {
    active = state;
  });
  player.set(trackState('new', 'paused'));
  initial.resolve(trackState('old'));
  await flush();
  assert.equal(active.track.id, 'new');
  assert.equal(active.playback, 'paused');
});

test('asynchronous initial playback ranks by observation order, independent of completion order', async (t) => {
  const { root } = await setup(t, { project: false });
  const a = fakePlayer('a');
  const b = fakePlayer('b');
  const initialA = Promise.withResolvers();
  const initialB = Promise.withResolvers();
  a.session.getState = () => initialA.promise;
  b.session.getState = () => initialB.promise;
  await addPlayer(root, a);
  await addPlayer(root, b);
  let active;
  root.mediaSession.subscribeActive((state) => {
    active = state;
  });
  initialB.resolve(trackState('b-track'));
  await flush();
  assert.equal(active.id, 'b');
  initialA.resolve(trackState('a-track'));
  await flush();
  assert.equal(active.id, 'b');
});

test('an old command waiting for state is invalid even after routing back to its player', async (t) => {
  const { root } = await setup(t, { project: false });
  const a = fakePlayer('a');
  const b = fakePlayer('b');
  const current = root.mediaSession;
  await addPlayer(root, a);
  const bFiber = await addPlayer(root, b);
  a.set(trackState('a-track'));
  const delayed = Promise.withResolvers();
  a.session.getState = () => delayed.promise;
  const oldCommand = current.handleMediaAction('toggle');
  b.set(trackState('b-track'));
  await current.handleMediaAction('toggle');
  await bFiber.dispose();
  delayed.resolve(trackState('late-a', 'paused'));
  await oldCommand;
  assert.deepEqual(a.calls, []);
  assert.deepEqual(b.calls, ['pause']);
  let active;
  current.subscribeActive((state) => {
    active = state;
  });
  assert.equal(active.track.id, 'a-track');
});

test('replacement with the same id isolates old callbacks and in-flight commands', async (t) => {
  const { root } = await setup(t, { project: false });
  const oldPlayer = fakePlayer('shared-id');
  const replacement = fakePlayer('shared-id');
  const current = root.mediaSession;
  let emitLate;
  let unsubscribed = 0;
  oldPlayer.session.subscribe = (listener) => {
    emitLate = listener;
    return () => {
      unsubscribed += 1;
    };
  };
  oldPlayer.session.getState = () => trackState('old-track');
  const ended = Promise.withResolvers();
  const started = Promise.withResolvers();
  oldPlayer.session.next = () => {
    started.resolve();
    return ended.promise;
  };
  let unregister;
  const fiber = register(root, (ctx) => {
    unregister = ctx.mediaSession.registerPlayer(oldPlayer.session);
  });
  await fiber.await();
  const command = current.handleMediaAction('next');
  await started.promise;

  unregister();
  await addPlayer(root, replacement);
  replacement.set(trackState('new-track', 'paused'));
  await current.handleMediaAction('next');
  assert.deepEqual(replacement.calls, ['next']);
  emitLate(trackState('old-event'));
  oldPlayer.session.getState = () =>
    assert.fail('removed player was refreshed');
  ended.resolve();
  await command;
  await fiber.dispose();
  assert.equal(oldPlayer.disposed, 1);
  assert.equal(unsubscribed, 1);
  let active;
  current.subscribeActive((state) => {
    active = state;
  });
  assert.equal(active.track.id, 'new-track');
});

test('an old command refresh cannot overwrite newer state or switch the route', async (t) => {
  const { root } = await setup(t, { project: false });
  const a = fakePlayer('a');
  const b = fakePlayer('b');
  await addPlayer(root, a);
  await addPlayer(root, b);
  a.set(trackState('a-track'));
  const refresh = Promise.withResolvers();
  const started = Promise.withResolvers();
  a.session.getState = () => trackState('a-track');
  a.session.next = async () => {
    a.session.getState = () => {
      started.resolve();
      return refresh.promise;
    };
  };
  const current = root.mediaSession;
  const command = current.handleMediaAction('next');
  await started.promise;
  a.set(trackState('new-a', 'paused'));
  b.set(trackState('b-track'));
  refresh.resolve(trackState('old-a'));
  await command;
  let active;
  current.subscribeActive((state) => {
    active = state;
  });
  assert.equal(active.id, 'b');
  b.set(trackState('b-track', 'paused'));
  assert.equal(active.id, 'b');
  a.set(trackState('new-playing-a'));
  assert.equal(active.track.id, 'new-playing-a');
});

test('tray sends wire-safe metadata and queues its final reset behind a slow send', async (t) => {
  const { root } = await setup(t, { project: false });
  await root.plugin(TrayService);
  const player = fakePlayer();
  const track = '🎶'.repeat(300);
  player.set({
    track: { id: track, title: track, artist: track },
    playback: 'playing',
  });
  await addPlayer(root, player);
  const states = [];
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  const stop = createTrayProjection({
    tray: root.tray,
    media: root.mediaSession,
    openSettings() {},
    bridge: {
      async setState(state) {
        states.push(state);
        if (states.length === 1) {
          sent.resolve();
          await release.promise;
        }
      },
      onCommand: () => () => {},
      ready: async () => {},
    },
  });
  await sent.promise;
  assert.doesNotThrow(() => validateTrayState(states[0]));
  assert.equal(states[0].currentTrack.id, '🎶'.repeat(64));
  assert.equal(states[0].currentTrack.title, '🎶'.repeat(127) + '…');
  player.set(trackState('pending'));
  const finished = stop();
  player.set(trackState('ignored'));
  assert.equal(states.length, 1);
  release.resolve();
  await finished;
  assert.equal(states.length, 2);
  assert.deepEqual(states[1], emptyTrayState());
});
