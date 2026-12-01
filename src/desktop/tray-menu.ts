import type { MenuItemConstructorOptions } from 'electron';
import {
  trayItemCommand,
  truncateTrayText,
  type TrayState,
  type TrayTrack,
} from '../shared/tray.ts';

export interface TrayMenuActions {
  /** Bring the main window back; transport lives in the custom player window. */
  showWindow(): void;
  /** A contributed item id; Main sends it back as a stable `item:<id>` command. */
  item(id: string): void;
  settings(): void;
  quit(): void;
}

/** Build the only menu KEM shows from the tray; ids stay stable across updates. */
export function buildTrayMenu(
  state: TrayState,
  actions: TrayMenuActions,
  platform: NodeJS.Platform = process.platform,
): MenuItemConstructorOptions[] {
  const title = state.currentTrack
    ? truncateTrayText(state.currentTrack.title)
    : '未在播放';
  const contributed = state.items.map(
    (item): MenuItemConstructorOptions => ({
      id: trayItemCommand(item.id),
      label: item.label,
      type: item.type,
      ...(item.type === 'checkbox' && { checked: item.checked }),
      enabled: item.enabled,
      visible: true,
      click: () => actions.item(item.id),
    }),
  );
  return [
    trackItem(state.currentTrack, title, platform),
    { type: 'separator' },
    ...(contributed.length
      ? [...contributed, { type: 'separator' } as MenuItemConstructorOptions]
      : []),
    {
      id: 'show-window',
      label: '打开 KEM',
      click: () => actions.showWindow(),
    },
    {
      id: 'settings',
      label: '设置',
      click: () => actions.settings(),
    },
    {
      id: 'quit',
      label: '退出 KEM',
      click: () => actions.quit(),
    },
  ];
}

function trackItem(
  track: TrayTrack | null,
  title: string,
  platform: NodeJS.Platform,
): MenuItemConstructorOptions {
  const item: MenuItemConstructorOptions = {
    id: 'track-title',
    label: title,
    enabled: false,
  };
  // Native sublabels are macOS-only; elsewhere the artist stays in the tooltip.
  if (platform === 'darwin' && track?.artist)
    item.sublabel = truncateTrayText(track.artist);
  return item;
}

/** Tray hover text; the full title never belongs in the OS status bar. */
export function buildTrayTooltip(state: TrayState): string {
  const track = state.currentTrack;
  if (!track) return state.hasPlayer ? 'KEM · 未在播放' : 'KEM';
  return truncateTrayText(
    `KEM · ${track.title}${track.artist ? ` — ${track.artist}` : ''}`,
    120,
  );
}
