import type { TrayBridge } from '../../shared/desktop.ts';
import {
  emptyTrayState,
  MAX_TRAY_TEXT,
  MAX_TRAY_TRACK_ID,
  parseTrayItemCommand,
  type TrayMenuItem,
  type TrayState,
} from '../../shared/tray.ts';
import type {
  ActiveMediaSession,
  MediaSessionService,
} from '../state/media-session.ts';
import type { TrayService } from '../state/tray.ts';

interface TrayProjectionOptions {
  bridge: TrayBridge;
  tray: Pick<TrayService, 'subscribe' | 'invoke'>;
  media?: Pick<MediaSessionService, 'subscribeActive' | 'handleMediaAction'>;
  openSettings(): void;
}

/** Project independent renderer sources onto the existing native tray protocol. */
export function createTrayProjection({
  bridge,
  tray,
  media,
  openSettings,
}: TrayProjectionOptions) {
  let items: readonly TrayMenuItem[] = [];
  let active: ActiveMediaSession | null = null;
  let serialized = '';
  let pending: TrayState | undefined;
  let sending: Promise<void> | undefined;
  let closing: Promise<void> | undefined;
  let disposed = false;

  async function send(state: TrayState) {
    try {
      await bridge.setState(state);
    } catch (error) {
      if (!disposed) console.warn('无法更新系统托盘', error);
    }
  }

  function flush() {
    if (sending) return;
    sending = Promise.resolve()
      .then(async () => {
        while (pending) {
          const state = pending;
          pending = undefined;
          await send(state);
        }
      })
      .finally(() => {
        sending = undefined;
        if (pending) flush();
      });
  }

  function publish() {
    if (disposed) return;
    const state: TrayState = {
      currentTrack: projectTrack(active?.track),
      playbackState: active?.playback ?? 'stopped',
      hasPlayer: active !== null,
      items: [...items],
    };
    const next = JSON.stringify(state);
    if (next === serialized) return;
    serialized = next;
    pending = state;
    flush();
  }

  const stopItems = tray.subscribe((value) => {
    items = value;
    publish();
  });
  const stopMedia = media?.subscribeActive((value) => {
    active = value;
    publish();
  });
  const stopCommands = bridge.onCommand((command) => {
    if (disposed) return;
    if (command === 'settings') {
      openSettings();
      return;
    }
    const item = parseTrayItemCommand(command);
    if (item) void tray.invoke(item);
    else if (command === 'play-pause') void media?.handleMediaAction('toggle');
    else if (command === 'previous' || command === 'next')
      void media?.handleMediaAction(command);
  });
  void bridge.ready().catch((error) => {
    if (!disposed) console.warn('无法通知托盘渲染进程已就绪', error);
  });

  return () => {
    if (closing) return closing;
    disposed = true;
    pending = undefined;
    // The reset must follow the last in-flight write, even if it was slow.
    closing = Promise.resolve(sending).then(() => send(emptyTrayState()));
    stopCommands();
    stopMedia?.();
    stopItems();
    return closing;
  };
}

function projectTrack(track: ActiveMediaSession['track'] | undefined) {
  if (!track) return null;
  const id = truncateUnits(track.id, MAX_TRAY_TRACK_ID);
  const title = trayText(track.title);
  const artist = track.artist && trayText(track.artist);
  return { id, title, ...(artist ? { artist } : {}) };
}

function trayText(text: string) {
  if (text.length <= MAX_TRAY_TEXT) return text;
  return truncateUnits(text, MAX_TRAY_TEXT - 1) + '…';
}

function truncateUnits(text: string, max: number) {
  return text.slice(0, max).replace(/[\uD800-\uDBFF]$/u, '');
}
