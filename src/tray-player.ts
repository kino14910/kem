import { mount, unmount } from 'svelte';
import TrayPlayer from './client/TrayPlayer.svelte';
import './tray-player.css';

const target = document.getElementById('tray-player');
if (target) {
  const app = mount(TrayPlayer, { target });
  window.addEventListener('pagehide', () => unmount(app), { once: true });
  if (import.meta.hot) import.meta.hot.dispose(() => unmount(app));
}
