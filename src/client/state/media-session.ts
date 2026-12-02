import { Service, type Context } from '@deepseek-ai/cordis';
import type {
  DesktopMediaSession,
  DesktopMediaState,
} from '../../../packages/client-api/index.ts';
/** Transport actions the OS media session and tray can route to a player. */
export type SystemMediaAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'previous'
  | 'next'
  | 'stop';

export interface ActiveMediaSession {
  readonly id: string;
  readonly track: Readonly<NonNullable<DesktopMediaState['track']>> | null;
  readonly playback: DesktopMediaState['playback'];
}

interface PlayerRegistration {
  session: DesktopMediaSession;
  state: ActiveMediaSession;
  revision: number;
  playedAt: number;
  inFlight: Set<SystemMediaAction>;
  unsubscribe?: () => void;
  ready: boolean;
}

/** Fiber-owned player registry and shared transport router. */
export class MediaSessionService extends Service {
  private readonly players = new Map<string, PlayerRegistration>();
  private active: PlayerRegistration | undefined;
  private activeState: ActiveMediaSession | null = null;
  private observation = 0;
  private routeRevision = 0;
  private disposed = false;
  private readonly playerListeners = new Set<() => void>();
  private readonly activeListeners = new Set<
    (state: ActiveMediaSession | null) => void
  >();

  constructor(ctx: Context) {
    super(ctx, 'mediaSession');
    ctx.effect(() => () => this.destroy());
  }

  registerPlayer(session: DesktopMediaSession): () => void {
    const id = session?.id;
    if (typeof id !== 'string' || !id.trim())
      throw new Error('播放器能力缺少稳定 id');
    if (this.disposed) throw new Error('播放器能力服务已释放');
    if (this.players.has(id)) throw new Error(`播放器能力已由 ${id} 注册`);

    const caller = this.ctx;
    const player: PlayerRegistration = {
      session,
      state: { id, track: null, playback: 'stopped' },
      revision: 0,
      playedAt: 0,
      inFlight: new Set(),
      ready: false,
    };
    this.players.set(id, player);
    let dispose: () => void;
    try {
      player.unsubscribe = session.subscribe((state) => {
        if (this.isRegistered(player))
          this.applyState(player, state, ++this.observation);
      });
      dispose = caller.effect(() => () => this.removePlayer(player));
    } catch (error) {
      this.removePlayer(player);
      throw error;
    }
    player.ready = true;
    this.updateRoute();
    if (this.isRegistered(player)) void this.refresh(player);
    return () => {
      void dispose();
    };
  }

  get hasPlayer() {
    return this.active !== undefined;
  }

  /** Emit immediately, then only when player availability changes. */
  subscribePlayer(listener: () => void): () => void {
    return this.observe(this.playerListeners, listener, undefined);
  }

  /** Emit the routed player and its state, or null when no player is registered. */
  subscribeActive(
    listener: (state: ActiveMediaSession | null) => void,
  ): () => void {
    return this.observe(this.activeListeners, listener, this.activeState);
  }

  async handleMediaAction(action: SystemMediaAction): Promise<void> {
    const player = this.active;
    if (!player || player.inFlight.has(action)) return;
    const route = this.routeRevision;
    player.inFlight.add(action);
    try {
      await this.readState(player, route);
      if (!this.isRouted(player, route)) return;
      const { track, playback } = player.state;
      if (!track) return;

      const { session } = player;
      if (action === 'toggle') {
        if (playback === 'playing' || playback === 'loading')
          await session.pause();
        else await session.play();
      } else if (action === 'stop') {
        if (session.stop) await session.stop();
        else await session.pause();
      } else {
        await session[action]();
      }
      if (this.isRouted(player, route)) await this.refresh(player, route);
    } catch (error) {
      if (this.isRouted(player, route))
        console.error(`媒体操作失败：${action}`, error);
    } finally {
      player.inFlight.delete(action);
    }
  }

  private isRegistered(player: PlayerRegistration) {
    return this.players.get(player.state.id) === player;
  }

  private isRouted(player: PlayerRegistration, route: number) {
    return this.active === player && this.routeRevision === route;
  }

  private async readState(player: PlayerRegistration, route?: number) {
    // Give reads their order at invocation so a late response cannot outrank
    // a newer event or a more recent read that already completed.
    const revision = ++this.observation;
    const state = await player.session.getState();
    if (!this.isRegistered(player) || revision <= player.revision) return;
    if (route !== undefined && !this.isRouted(player, route)) return;
    this.applyState(player, state, revision);
  }

  private async refresh(player: PlayerRegistration, route?: number) {
    try {
      await this.readState(player, route);
    } catch (error) {
      if (
        this.isRegistered(player) &&
        (route === undefined || this.isRouted(player, route))
      )
        console.warn('无法读取播放器状态', error);
    }
  }

  private applyState(
    player: PlayerRegistration,
    state: DesktopMediaState,
    revision: number,
  ) {
    const next = normalizeState(player.state.id, state);
    player.revision = revision;
    if (next.playback === 'playing' && player.state.playback !== 'playing')
      player.playedAt = revision;
    player.state = next;
    if (player.ready) this.updateRoute();
  }

  private updateRoute() {
    let first: PlayerRegistration | undefined;
    let lastPlayed: PlayerRegistration | undefined;
    let playing: PlayerRegistration | undefined;
    for (const player of this.players.values()) {
      if (!player.ready) continue;
      first ??= player;
      if (player.playedAt > (lastPlayed?.playedAt ?? 0)) lastPlayed = player;
      if (
        player.state.playback === 'playing' &&
        player.playedAt > (playing?.playedAt ?? 0)
      )
        playing = player;
    }
    const active = playing ?? lastPlayed ?? first;
    const hadPlayer = this.hasPlayer;
    if (active !== this.active) {
      this.active = active;
      this.routeRevision += 1;
    }
    const state = active?.state ?? null;
    if (state === this.activeState) return;
    this.activeState = state;
    if (hadPlayer !== this.hasPlayer) {
      for (const listener of this.playerListeners)
        this.notify(listener, undefined);
    }
    for (const listener of this.activeListeners)
      this.notify(listener, this.activeState);
  }

  private observe<T>(
    listeners: Set<(value: T) => void>,
    listener: (value: T) => void,
    value: T,
  ) {
    if (this.disposed) return () => {};
    listeners.add(listener);
    this.notify(listener, value);
    return () => {
      listeners.delete(listener);
    };
  }

  private notify<T>(listener: (value: T) => void, value: T) {
    try {
      listener(value);
    } catch (error) {
      console.warn('播放器状态监听失败', error);
    }
  }

  private removePlayer(player: PlayerRegistration) {
    if (!this.isRegistered(player)) return;
    this.players.delete(player.state.id);
    this.updateRoute();
    this.releasePlayer(player);
  }

  private releasePlayer(player: PlayerRegistration) {
    try {
      player.unsubscribe?.();
    } catch (error) {
      console.warn('取消播放器状态监听失败', error);
    }
    try {
      player.session.dispose?.();
    } catch (error) {
      console.warn('释放播放器能力失败', error);
    }
  }

  private destroy() {
    if (this.disposed) return;
    this.disposed = true;
    const players = [...this.players.values()];
    this.players.clear();
    this.updateRoute();
    this.playerListeners.clear();
    this.activeListeners.clear();
    for (const player of players) this.releasePlayer(player);
  }
}

function normalizeState(
  id: string,
  state: DesktopMediaState,
): ActiveMediaSession {
  const { track, playback } = state ?? {};
  const trackId = typeof track?.id === 'string' ? track.id.trim() : '';
  const title = typeof track?.title === 'string' ? track.title.trim() : '';
  const artist = typeof track?.artist === 'string' ? track.artist.trim() : '';
  return {
    id,
    track:
      trackId && title
        ? { id: trackId, title, ...(artist ? { artist } : {}) }
        : null,
    playback:
      playback === 'playing' || playback === 'paused' || playback === 'loading'
        ? playback
        : 'stopped',
  };
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    mediaSession: MediaSessionService;
  }
}
