import { mount, unmount } from 'svelte';
import CaptionOverlay from './client/features/caption/CaptionOverlay.svelte';
import './caption.css';

const target = document.getElementById('caption');
if (target) {
  const app = mount(CaptionOverlay, { target });
  window.addEventListener('pagehide', () => unmount(app), { once: true });
  if (import.meta.hot) import.meta.hot.dispose(() => unmount(app));
}
