import { readBottomBar, type BottomBar } from './bottom-bar';
import {
  validateMenu,
  type ContributionBridge,
  type TrayAction,
} from '../shared/contributions';

/** Keep the port and desktop scope private to one loaded document. */
export function connectMarketWindow(
  child: Window,
  bridge: ContributionBridge,
  setBottomBar: (bar: BottomBar | null) => void,
) {
  const { port1, port2 } = new MessageChannel();
  let alive = true;
  let opening: Promise<string> | undefined;
  let key: string | undefined;
  let items: TrayAction[] = [];
  let nextMenu: TrayAction[] | undefined;
  let nextCaption: string | null | undefined;
  let flushing = false;

  const unsubscribe = bridge.onAction((scope, id) => {
    if (
      alive &&
      scope === key &&
      items.some((item) => item.id === id && item.enabled !== false)
    ) {
      port1.postMessage({ type: 'action', id });
    }
  });

  async function flush() {
    if (flushing) return;
    flushing = true;
    try {
      opening ??= bridge.open();
      key = await opening;
      // Coalesce rapid updates and bound pending native calls per document.
      while (alive && (nextMenu !== undefined || nextCaption !== undefined)) {
        const menu = nextMenu;
        const caption = nextCaption;
        nextMenu = undefined;
        nextCaption = undefined;
        if (menu !== undefined) {
          items = menu;
          await bridge.menu(key, menu);
        }
        if (alive && caption !== undefined) await bridge.caption(key, caption);
      }
    } catch (error) {
      if (alive)
        console.warn('Market window desktop contribution failed', error);
    } finally {
      flushing = false;
    }
  }

  port1.onmessage = ({ data }) => {
    if (!alive || !data || typeof data !== 'object') return;
    if (data.type === 'bottom-bar') {
      if (data.bar === null) setBottomBar(null);
      else {
        try {
          const bar = readBottomBar(data.bar);
          setBottomBar({
            ...bar,
            activate(id, value) {
              if (alive)
                port1.postMessage({ type: 'bottom-bar-action', id, value });
            },
          });
        } catch {
          /* Ignore malformed contributions from the sandbox. */
        }
      }
      return;
    }
    if (data.type === 'menu') {
      try {
        nextMenu = validateMenu(data.items);
      } catch {
        return;
      }
    } else if (
      data.type === 'caption' &&
      (data.text === null ||
        (typeof data.text === 'string' && data.text.length <= 2048))
    ) {
      nextCaption = data.text;
    } else return;
    void flush();
  };

  function close() {
    alive = false;
    setBottomBar(null);
    port1.close();
    unsubscribe();
    void opening?.then((scope) => bridge.close(scope)).catch(() => {});
  }
  try {
    // A sandboxed document has an opaque origin, so the destination must be *.
    child.postMessage(
      { type: 'kem:init', capabilities: { bottomBar: 1 } },
      '*',
      [port2],
    );
  } catch (error) {
    port2.close();
    close();
    throw error;
  }
  return close;
}
