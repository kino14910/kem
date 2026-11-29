import { contextBridge, ipcRenderer } from 'electron';
import type { DesktopBridge } from './shared/desktop';
const bridge: DesktopBridge = {
  contributions: {
    open: () => ipcRenderer.invoke('kem:scope:open'),
    menu: (key, items) => ipcRenderer.invoke('kem:scope:menu', key, items),
    caption: (key, text) => ipcRenderer.invoke('kem:scope:caption', key, text),
    close: (key) => ipcRenderer.invoke('kem:scope:close', key),
    onAction(listener) {
      const receive = (
        _event: Electron.IpcRendererEvent,
        key: string,
        id: string,
      ) => listener(key, id);
      ipcRenderer.on('kem:action', receive);
      return () => {
        ipcRenderer.off('kem:action', receive);
      };
    },
  },
  connect: () => ipcRenderer.invoke('kem:connection'),
  reloadHost: () => ipcRenderer.invoke('kem:host:reload'),
  getAppearance: () => ipcRenderer.invoke('kem:appearance:get'),
  setAppearance: (settings) =>
    ipcRenderer.invoke('kem:appearance:set', settings),
  getProxy: () => ipcRenderer.invoke('kem:proxy:get'),
  setProxy: (settings) => ipcRenderer.invoke('kem:proxy:set', settings),
  getDevPlugin: () => ipcRenderer.invoke('kem:dev-plugin:get'),
  setDevPlugin: (directory) =>
    ipcRenderer.invoke('kem:dev-plugin:set', directory),
  setPluginSetting: (key, value) =>
    ipcRenderer.invoke('kem:plugin-setting:set', key, value),
};
if (process.argv.includes('--kem-caption')) {
  ipcRenderer.on('kem:caption', (_event, text: string) => {
    if (document.body) document.body.textContent = text;
  });
} else if (process.isMainFrame)
  contextBridge.exposeInMainWorld('kemDesktop', bridge);
