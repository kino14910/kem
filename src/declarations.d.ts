/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />
declare module '*.css';
interface Window {
  kemDesktop: import('./shared/desktop').DesktopBridge;
}
