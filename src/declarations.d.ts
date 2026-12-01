/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
declare module '*.css';
// Svelte publishes these entry points without types; the client runtime only
// forwards the namespaces to plugin bundles as KEM_PLATFORM members.
declare module 'svelte/internal/client';
declare module 'svelte/internal/disclose-version';
interface Window {
  kemDesktop: import('./shared/desktop').DesktopBridge;
  kemTrayPlayer: import('./shared/tray-player').TrayPlayerBridge;
  kemCaption: import('./shared/caption-overlay').CaptionOverlayBridge;
}
