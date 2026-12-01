import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { DesktopBridge } from './shared/desktop';
import {
  CAPTION_OVERLAY_CHANNELS,
  type CaptionInit,
  type CaptionOverlayBridge,
} from './shared/caption-overlay';
import { normalizeCaption, normalizeCaptionAction } from './shared/caption';
import {
  emptyTrayState,
  isTrayMessage,
  validateTrayState,
} from './shared/tray';
import {
  TRAY_PLAYER_CHANNELS,
  type TrayPlayerBridge,
} from './shared/tray-player';
const bridge: DesktopBridge = {
  platform:
    process.platform === 'darwin'
      ? 'darwin'
      : process.platform === 'linux'
        ? 'linux'
        : 'win32',
  contributions: {
    open: () => ipcRenderer.invoke('kem:scope:open'),
    caption: (key, content) =>
      ipcRenderer.invoke('kem:scope:caption', key, content),
    close: (key) => ipcRenderer.invoke('kem:scope:close', key),
    onAction(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        scope: unknown,
        action: unknown,
      ) => {
        if (typeof scope !== 'string') return;
        try {
          listener(scope, normalizeCaptionAction(action));
        } catch {
          // Main only forwards validated actions; ignore anything malformed.
        }
      };
      ipcRenderer.on('kem:caption:action', receive);
      return () => {
        ipcRenderer.off('kem:caption:action', receive);
      };
    },
  },
  tray: {
    setState: (state) => ipcRenderer.invoke('kem:tray:state', state),
    ready: () => ipcRenderer.invoke('kem:tray:ready'),
    onCommand(listener) {
      const receive = (_event: Electron.IpcRendererEvent, command: unknown) => {
        if (isTrayMessage(command)) listener(command);
      };
      ipcRenderer.on('kem:tray:command', receive);
      return () => {
        ipcRenderer.off('kem:tray:command', receive);
      };
    },
  },
  files: {
    // The File object is the user's grant; synthetic files have no path.
    pathFor: (file) => {
      try {
        return webUtils.getPathForFile(file);
      } catch {
        return '';
      }
    },
    reveal: (path) => ipcRenderer.invoke('kem:files:reveal', path),
    trash: (paths) => ipcRenderer.invoke('kem:files:trash', paths),
  },
  connect: () => ipcRenderer.invoke('kem:connection'),
  reloadHost: () => ipcRenderer.invoke('kem:host:reload'),
  getAppearance: () => ipcRenderer.invoke('kem:appearance:get'),
  setAppearance: (settings) =>
    ipcRenderer.invoke('kem:appearance:set', settings),
  getProxy: () => ipcRenderer.invoke('kem:proxy:get'),
  setProxy: (settings) => ipcRenderer.invoke('kem:proxy:set', settings),
  getDevPlugin: () => ipcRenderer.invoke('kem:dev-plugin:get'),
  setDevPlugin: (directories) =>
    ipcRenderer.invoke('kem:dev-plugin:set', directories),
  setShortcutOption: (option, value) =>
    ipcRenderer.invoke('kem:shortcuts:option', option, value),
  setShortcutBinding: (key, scope, accelerator) =>
    ipcRenderer.invoke('kem:shortcuts:binding', key, scope, accelerator),
};
if (process.isMainFrame && process.argv.includes('--kem-caption')) {
  const overlay: CaptionOverlayBridge = {
    async getInit() {
      const value = (await ipcRenderer.invoke(
        CAPTION_OVERLAY_CHANNELS.getInit,
      )) as CaptionInit;
      return {
        content: normalizeCaption(value?.content) ?? '',
        locked: value?.locked === true,
        playback: trayStateOrEmpty(value?.playback),
      };
    },
    onContent(listener) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        const content = normalizeCaption(value);
        if (content !== null) listener(content);
      };
      ipcRenderer.on(CAPTION_OVERLAY_CHANNELS.content, receive);
      return () => {
        ipcRenderer.off(CAPTION_OVERLAY_CHANNELS.content, receive);
      };
    },
    onLocked(listener) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        if (typeof value === 'boolean') listener(value);
      };
      ipcRenderer.on(CAPTION_OVERLAY_CHANNELS.locked, receive);
      return () => {
        ipcRenderer.off(CAPTION_OVERLAY_CHANNELS.locked, receive);
      };
    },
    onState(listener) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        try {
          listener(validateTrayState(value));
        } catch {
          // Main only sends validated state; ignore anything malformed.
        }
      };
      ipcRenderer.on(CAPTION_OVERLAY_CHANNELS.state, receive);
      return () => {
        ipcRenderer.off(CAPTION_OVERLAY_CHANNELS.state, receive);
      };
    },
    command: (command) =>
      ipcRenderer.invoke(CAPTION_OVERLAY_CHANNELS.command, command),
    action: (action) =>
      ipcRenderer.invoke(CAPTION_OVERLAY_CHANNELS.action, action),
    setLocked: (locked) =>
      ipcRenderer.invoke(CAPTION_OVERLAY_CHANNELS.setLocked, locked),
    setInteractive: (interactive) =>
      ipcRenderer.invoke(CAPTION_OVERLAY_CHANNELS.setInteractive, interactive),
    setExpanded: (expanded) =>
      ipcRenderer.invoke(CAPTION_OVERLAY_CHANNELS.setExpanded, expanded),
    dragStart: () => ipcRenderer.send(CAPTION_OVERLAY_CHANNELS.dragStart),
    dragMove: () => ipcRenderer.send(CAPTION_OVERLAY_CHANNELS.dragMove),
    dragEnd: () => ipcRenderer.send(CAPTION_OVERLAY_CHANNELS.dragEnd),
  };
  contextBridge.exposeInMainWorld('kemCaption', overlay);
} else if (process.isMainFrame && process.argv.includes('--kem-tray-player')) {
  const player: TrayPlayerBridge = {
    getState: () => ipcRenderer.invoke(TRAY_PLAYER_CHANNELS.getState),
    command: (command) =>
      ipcRenderer.invoke(TRAY_PLAYER_CHANNELS.command, command),
    onState(listener) {
      const receive = (_event: Electron.IpcRendererEvent, value: unknown) => {
        try {
          listener(validateTrayState(value));
        } catch {
          // Main only sends validated state; ignore anything malformed.
        }
      };
      ipcRenderer.on(TRAY_PLAYER_CHANNELS.state, receive);
      return () => {
        ipcRenderer.off(TRAY_PLAYER_CHANNELS.state, receive);
      };
    },
  };
  contextBridge.exposeInMainWorld('kemTrayPlayer', player);
} else if (process.isMainFrame)
  contextBridge.exposeInMainWorld('kemDesktop', bridge);

function trayStateOrEmpty(value: unknown) {
  try {
    return validateTrayState(value);
  } catch {
    return emptyTrayState();
  }
}
