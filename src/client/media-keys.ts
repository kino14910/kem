export type SystemMediaAction =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'previous'
  | 'next'
  | 'stop';

/** Renderer-side player capability used by the system media session. */
export interface MediaKeyTarget {
  available(): boolean;
  play?(): void | Promise<void>;
  pause?(): void | Promise<void>;
  toggle?(): void | Promise<void>;
  previous?(): void | Promise<void>;
  next?(): void | Promise<void>;
  stop?(): void | Promise<void>;
}

const actionHandlers: [SystemMediaAction, MediaSessionAction][] = [
  ['play', 'play'],
  ['pause', 'pause'],
  ['previous', 'previoustrack'],
  ['next', 'nexttrack'],
  ['stop', 'stop'],
];

/**
 * Register the OS media session only while the setting is on and a real
 * player is available. Media keys stay separate from Electron globalShortcut
 * so KEM does not steal them from other applications.
 */
export function createMediaKeys(options: { target: MediaKeyTarget }) {
  const session =
    typeof navigator === 'undefined' ? undefined : navigator.mediaSession;
  let enabled = false;
  let installed = false;

  function invoke(action: SystemMediaAction) {
    const target = options.target;
    if (!target.available()) return;
    const method = action === 'toggle' ? target.toggle : target[action];
    if (method) {
      try {
        void Promise.resolve(method.call(target)).catch((error) =>
          console.warn(`媒体操作失败：${action}`, error),
        );
      } catch (error) {
        console.warn(`媒体操作失败：${action}`, error);
      }
      return;
    }
    if (action === 'toggle' && (target.play || target.pause)) {
      void Promise.resolve(
        target.play ? target.play.call(target) : undefined,
      ).catch((error) => console.warn('媒体操作失败：toggle', error));
    }
  }

  function install() {
    if (!session || installed) return;
    installed = true;
    for (const [action, handler] of actionHandlers)
      session.setActionHandler(handler, () => invoke(action));
    // A session with handlers must advertise a state before Chromium exposes
    // it to the OS media controls (SMTC / Now Playing / MPRIS).
    session.playbackState = 'paused';
  }

  function uninstall() {
    if (!session) return;
    if (installed) {
      for (const [, handler] of actionHandlers)
        session.setActionHandler(handler, null);
      installed = false;
    }
    session.playbackState = 'none';
    session.metadata = null;
  }

  function update(value: boolean) {
    enabled = value;
    if (enabled && options.target.available()) install();
    else uninstall();
  }

  return {
    update,
    refresh() {
      update(enabled);
    },
    dispose() {
      enabled = false;
      uninstall();
    },
  };
}
