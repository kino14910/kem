/** Serializable state the Renderer reports to the Main-process tray. */
export interface TrayTrack {
  id: string;
  title: string;
  artist?: string;
}

export type TrayPlaybackState = 'playing' | 'paused' | 'stopped' | 'loading';

/** One plugin-contributed menu item; functions never cross the IPC boundary. */
export interface TrayMenuItem {
  id: string;
  label: string;
  type: 'normal' | 'checkbox';
  checked: boolean;
  enabled: boolean;
  order: number;
}

export interface TrayState {
  currentTrack: TrayTrack | null;
  playbackState: TrayPlaybackState;
  hasPlayer: boolean;
  /** Plugin contributions, already visible and sorted by the Renderer. */
  items: TrayMenuItem[];
}

/** Built-in command ids; plugins contribute items through `ctx.tray`. */
export const TRAY_COMMANDS = [
  'previous',
  'play-pause',
  'next',
  'settings',
] as const;

export type TrayCommand = (typeof TRAY_COMMANDS)[number];

export const TRAY_ITEM_PREFIX = 'item:';
export type TrayItemCommand = `${typeof TRAY_ITEM_PREFIX}${string}`;
export type TrayMessage = TrayCommand | TrayItemCommand;

export const MAX_TRAY_TRACK_ID = 128;
export const MAX_TRAY_TEXT = 256;
export const MAX_MENU_TITLE = 60;
export const MAX_TRAY_ITEMS = 8;
export const MAX_TRAY_ITEM_ID = 64;

const TRAY_ITEM_ID = /^[a-z0-9][a-z0-9._:-]*$/i;

const PLAYBACK_STATES = new Set<TrayPlaybackState>([
  'playing',
  'paused',
  'stopped',
  'loading',
]);

export function emptyTrayState(): TrayState {
  return {
    currentTrack: null,
    playbackState: 'stopped',
    hasPlayer: false,
    items: [],
  };
}

export function truncateTrayText(text: string, max = MAX_MENU_TITLE): string {
  const characters = Array.from(text.trim());
  if (characters.length <= max) return characters.join('');
  return characters.slice(0, Math.max(0, max - 1)).join('') + '…';
}

/** Stable command for a contributed item; Main never sees plugin callbacks. */
export function trayItemCommand(id: string): TrayItemCommand {
  return `${TRAY_ITEM_PREFIX}${id}`;
}

/** Resolve a Main→Renderer command back to a contributed item id. */
export function parseTrayItemCommand(command: string): string | undefined {
  if (!command.startsWith(TRAY_ITEM_PREFIX)) return undefined;
  const id = command.slice(TRAY_ITEM_PREFIX.length);
  if (!id || id.length > MAX_TRAY_ITEM_ID || !TRAY_ITEM_ID.test(id))
    return undefined;
  return id;
}

export function isTrayMessage(value: unknown): value is TrayMessage {
  return (
    typeof value === 'string' &&
    (TRAY_COMMANDS.some((command) => command === value) ||
      parseTrayItemCommand(value) !== undefined)
  );
}

function plainTrayText(value: string) {
  return value
    .replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim();
}

/** Main validates every field before it reaches a native menu. */
export function validateTrayState(value: unknown): TrayState {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid tray state');
  const state = value as Partial<TrayState>;
  if (typeof state.hasPlayer !== 'boolean')
    throw new Error('Invalid tray state: hasPlayer');
  if (
    typeof state.playbackState !== 'string' ||
    !PLAYBACK_STATES.has(state.playbackState)
  )
    throw new Error('Invalid tray state: playbackState');
  return {
    hasPlayer: state.hasPlayer,
    playbackState: state.playbackState,
    currentTrack: validateTrack(state.currentTrack),
    items: validateItems(state.items),
  };
}

function validateItems(value: unknown): TrayMenuItem[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_TRAY_ITEMS)
    throw new Error('Invalid tray state: items');
  const seen = new Set<string>();
  const items = Array.from(value, (raw, index) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('Invalid tray item');
    const item = raw as Partial<TrayMenuItem>;
    if (
      typeof item.id !== 'string' ||
      !item.id ||
      item.id.length > MAX_TRAY_ITEM_ID ||
      !TRAY_ITEM_ID.test(item.id) ||
      seen.has(item.id)
    )
      throw new Error('Invalid tray item: id');
    seen.add(item.id);
    if (typeof item.label !== 'string' || item.label.length > MAX_TRAY_TEXT)
      throw new Error('Invalid tray item: label');
    const label = plainTrayText(item.label);
    if (!label) throw new Error('Invalid tray item: label');
    const type = item.type ?? 'normal';
    if (type !== 'normal' && type !== 'checkbox')
      throw new Error('Invalid tray item: type');
    const checked = item.checked ?? false;
    const enabled = item.enabled ?? true;
    const order = item.order ?? 0;
    if (typeof checked !== 'boolean')
      throw new Error('Invalid tray item: checked');
    if (typeof enabled !== 'boolean')
      throw new Error('Invalid tray item: enabled');
    if (typeof order !== 'number' || !Number.isFinite(order))
      throw new Error('Invalid tray item: order');
    return {
      id: item.id,
      label: truncateTrayText(label),
      type,
      checked: type === 'checkbox' && checked,
      enabled,
      order,
      index,
    };
  });
  items.sort(
    (left, right) => left.order - right.order || left.index - right.index,
  );
  return items.map(({ index: _index, ...item }) => item);
}

function validateTrack(value: unknown): TrayTrack | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'object' || Array.isArray(value))
    throw new Error('Invalid tray track');
  const track = value as Partial<TrayTrack>;
  if (
    typeof track.id !== 'string' ||
    !track.id ||
    track.id.length > MAX_TRAY_TRACK_ID
  )
    throw new Error('Invalid tray track: id');
  if (typeof track.title !== 'string' || track.title.length > MAX_TRAY_TEXT)
    throw new Error('Invalid tray track: title');
  if (
    track.artist !== undefined &&
    (typeof track.artist !== 'string' || track.artist.length > MAX_TRAY_TEXT)
  )
    throw new Error('Invalid tray track: artist');
  const title = plainTrayText(track.title);
  if (!title) throw new Error('Invalid tray track: title');
  const artist =
    track.artist === undefined ? undefined : plainTrayText(track.artist);
  return {
    id: track.id,
    title,
    ...(artist ? { artist } : {}),
  };
}
