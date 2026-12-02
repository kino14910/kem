import { Context } from '@deepseek-ai/cordis';
import { MediaSessionService } from '../../src/client/state/media-session';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMediaKeys } from '../../src/client/runtime/media-keys';

type Handler = (() => void) | null;

function mediaSession() {
  const handlers = new Map<string, Handler>();
  const session = {
    playbackState: 'none' as MediaSessionPlaybackState,
    metadata: null as MediaMetadata | null,
    setActionHandler(action: string, handler: Handler) {
      handlers.set(action, handler);
    },
  };
  return { session, handlers };
}

function install(session: object) {
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: session,
  });
}

describe('system media keys', () => {
  beforeEach(() => {
    install(mediaSession().session);
  });

  it('installs handlers only while enabled and a player exists', () => {
    const { session, handlers } = mediaSession();
    install(session);
    let available = true;
    const play = vi.fn();
    const media = createMediaKeys({
      target: {
        available: () => available,
        play,
        pause: vi.fn(),
        toggle: vi.fn(),
        previous: vi.fn(),
        next: vi.fn(),
        stop: vi.fn(),
      },
    });

    media.update(true);
    expect(session.playbackState).toBe('paused');
    for (const action of [
      'play',
      'pause',
      'previoustrack',
      'nexttrack',
      'stop',
    ])
      expect(handlers.get(action)).toBeTypeOf('function');

    handlers.get('play')?.();
    expect(play).toHaveBeenCalledOnce();

    media.update(false);
    expect(session.playbackState).toBe('none');
    for (const action of [
      'play',
      'pause',
      'previoustrack',
      'nexttrack',
      'stop',
    ])
      expect(handlers.get(action)).toBeNull();

    available = false;
    media.update(true);
    expect(handlers.get('play') ?? null).toBeNull();
    media.dispose();
  });

  it('routes stop and ignores missing targets', () => {
    const { session, handlers } = mediaSession();
    install(session);
    const stop = vi.fn();
    let available = true;
    const media = createMediaKeys({
      target: {
        available: () => available,
        play: vi.fn(),
        pause: vi.fn(),
        toggle: vi.fn(),
        previous: vi.fn(),
        next: vi.fn(),
        stop,
      },
    });
    media.update(true);
    handlers.get('stop')?.();
    expect(stop).toHaveBeenCalledOnce();

    available = false;
    handlers.get('stop')?.();
    expect(stop).toHaveBeenCalledOnce();
    media.dispose();
  });
  it('routes real Cordis players and uninstalls handlers when the last fiber unloads', async () => {
    const { session, handlers } = mediaSession();
    install(session);
    const root = new Context();
    await root.plugin(MediaSessionService);
    const router = root.mediaSession;
    const media = createMediaKeys({
      target: {
        available: () => router.hasPlayer,
        next: () => router.handleMediaAction('next'),
      },
    });
    const unwatch = router.subscribePlayer(media.refresh);
    media.update(true);
    const register = (id: string, playback: 'paused' | 'playing') => {
      const next = vi.fn(async () => {});
      const fiber = root.plugin({
        inject: ['mediaSession'],
        apply(ctx: Context) {
          ctx.mediaSession.registerPlayer({
            id,
            getState: () => ({ track: { id, title: id }, playback }),
            subscribe: () => () => {},
            play: async () => {},
            pause: async () => {},
            previous: async () => {},
            next,
          });
        },
      });
      return { fiber, next };
    };
    try {
      expect(handlers.get('nexttrack') ?? null).toBeNull();
      const a = register('a', 'paused');
      const b = register('b', 'playing');
      await a.fiber.await();
      await b.fiber.await();

      handlers.get('nexttrack')?.();
      await vi.waitFor(() => expect(b.next).toHaveBeenCalledOnce());
      expect(a.next).not.toHaveBeenCalled();

      await b.fiber.dispose();
      handlers.get('nexttrack')?.();
      await vi.waitFor(() => expect(a.next).toHaveBeenCalledOnce());
      expect(b.next).toHaveBeenCalledOnce();

      await a.fiber.dispose();
      expect(handlers.get('nexttrack')).toBeNull();
      expect(session.playbackState).toBe('none');
    } finally {
      unwatch();
      media.dispose();
      await root.fiber.dispose();
    }
  });
});
