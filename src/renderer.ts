import { windowContext } from './sdk/window';
import { createClientPlugins } from './client/plugins';
import { encodeGatewayBody } from './client/gateway-body';
import { createMarketClient } from './client/market';
import './index.css';
import { applyAppearance } from './client/appearance';
import { Context, type Plugin } from '@deepseek-ai/cordis';
import Activity from '@lucide/svelte/icons/activity';
import Cpu from '@lucide/svelte/icons/cpu';
import Block from '@lucide/svelte/icons/blocks';
import SettingsIcon from '@lucide/svelte/icons/settings';
import { mount, unmount } from 'svelte';
import { writable } from 'svelte/store';
import App from './client/App.svelte';
import Diagnostics from './client/Diagnostics.svelte';
import Settings from './client/Settings.svelte';
import { NavRailService } from './client/nav-rail';
import { SurfaceService } from './client/surfaces';
import { slotService } from './client/slots';
import { evaluateClientBundle } from './client/client-modules';
import {
  entryPath,
  eventsPath,
  snapshotPath,
  type RuntimeSnapshot,
} from './shared/protocol';

const ctx = new Context();
const target = document.getElementById('app')!;
const diagnostics = {
  inject: ['slots', 'navRail'],
  apply(ctx: Context) {
    ctx.effect(() => ctx.slots.register('diagnostics', Diagnostics));
    ctx.navRail.add({
      id: 'diagnostics',
      label: '主机诊断',
      panelId: 'diagnostics',
      icon: Activity,
    });
  },
};
async function start() {
  try {
    applyAppearance(await window.kemDesktop.getAppearance());
  } catch (error) {
    console.warn('Could not load appearance settings', error);
  }
  await ctx.plugin(slotService);
  await ctx.plugin(NavRailService);
  await ctx.plugin(SurfaceService);
  await ctx.plugin({
    inject: ['navRail'],
    apply(ctx: Context) {
      ctx.navRail.add({ id: 'runtime', label: '运行时', icon: Cpu });
      ctx.navRail.add({ id: 'plugins', label: '插件', icon: Block });
      ctx.navRail.add({
        id: 'settings',
        label: '设置',
        icon: SettingsIcon,
        placement: 'footer',
        view: Settings,
      });
    },
  });
  const modules = import.meta.glob<Plugin>('./plugins/*/client.ts', {
    import: 'default',
  });
  const market = createMarketClient(request);
  const reconcile = createClientPlugins(
    ctx,
    {
      ...Object.fromEntries(
        Object.entries(modules).map(([path, load]) => [
          path.split('/').at(-2)!,
          load,
        ]),
      ),
      diagnostics: async () => diagnostics,
    },
    async (id, version) => {
      const { code } = await market.client(id, version);
      return evaluateClientBundle(code, id);
    },
  );
  const signal = new AbortController();
  ctx.effect(() => () => signal.abort());
  const snapshots = writable<RuntimeSnapshot | null>(null);
  let liveBoot = '';
  let liveRevision = -1;
  let currentSnapshot: RuntimeSnapshot | null = null;
  let applying = Promise.resolve();

  function adopt(snapshot: RuntimeSnapshot) {
    liveBoot = snapshot.bootId;
    liveRevision = snapshot.revision;
    currentSnapshot = snapshot;
    snapshots.set(snapshot);
    return snapshot;
  }

  function applySnapshot(snapshot: RuntimeSnapshot) {
    const next = applying.then(async () => {
      if (
        currentSnapshot &&
        snapshot.bootId === liveBoot &&
        snapshot.revision < liveRevision
      )
        return currentSnapshot;
      const reconciled = await reconcile(snapshot);
      if (
        currentSnapshot &&
        snapshot.bootId === liveBoot &&
        snapshot.revision < liveRevision
      )
        return currentSnapshot;
      return adopt(reconciled);
    });
    applying = next.then(
      () => {},
      () => {},
    );
    return next;
  }

  async function request<T>(
    path: string,
    method = 'GET',
    body?: object,
  ): Promise<T> {
    const { endpoint, token } = await window.kemDesktop.connect();
    const encoded = encodeGatewayBody(body);
    const res = await fetch(endpoint + path, {
      method,
      signal: signal.signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...encoded.headers,
      },
      body: encoded.body,
    });
    if (!res.ok) {
      const failure = await res.json().catch(() => null);
      throw new Error(
        typeof failure?.error === 'string'
          ? failure.error
          : `Host HTTP ${res.status}`,
      );
    }
    const data: T = await res.json();
    signal.signal.throwIfAborted();
    return data;
  }

  async function snapshotRequest(since?: number, bootId?: string) {
    const { endpoint, token } = await window.kemDesktop.connect();
    const query =
      since === undefined
        ? ''
        : `?since=${since}${bootId ? `&boot=${encodeURIComponent(bootId)}` : ''}`;
    const res = await fetch(endpoint + snapshotPath + query, {
      signal: signal.signal,
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 304) return currentSnapshot ?? undefined;
    if (!res.ok) {
      const failure = await res.json().catch(() => null);
      throw new Error(
        typeof failure?.error === 'string'
          ? failure.error
          : `Host HTTP ${res.status}`,
      );
    }
    const data: RuntimeSnapshot = await res.json();
    signal.signal.throwIfAborted();
    return applySnapshot(data);
  }

  async function runtimeRequest(path: string, method?: string) {
    const snapshot = await request<RuntimeSnapshot>(path, method);
    return applySnapshot(snapshot);
  }

  function eventFrame(frame: string) {
    let name = 'message';
    let data = '';
    for (const line of frame.split('\n')) {
      if (line.startsWith(':')) continue;
      if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data += line.slice(5).trim();
    }
    if (!data) return;
    try {
      return { name, data: JSON.parse(data) as Record<string, unknown> };
    } catch {
      return;
    }
  }

  async function connectRuntimeEvents() {
    let delay = 1000;
    while (!signal.signal.aborted) {
      try {
        const { endpoint, token } = await window.kemDesktop.connect();
        const res = await fetch(endpoint + eventsPath, {
          signal: signal.signal,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'text/event-stream',
          },
        });
        if (!res.ok || !res.body)
          throw new Error(`Host event stream HTTP ${res.status}`);
        delay = 1000;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!signal.signal.aborted) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let index: number;
          while ((index = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, index);
            buffer = buffer.slice(index + 2);
            const event = eventFrame(frame);
            if (!event || (event.name !== 'ready' && event.name !== 'change'))
              continue;
            const revision = Number(event.data.revision);
            if (!Number.isSafeInteger(revision)) continue;
            if (event.name === 'ready') {
              const bootId =
                typeof event.data.bootId === 'string' ? event.data.bootId : '';
              if (revision === liveRevision && bootId === liveBoot) continue;
              await snapshotRequest(
                bootId === liveBoot && liveRevision >= 0
                  ? liveRevision
                  : undefined,
                liveBoot,
              );
            } else {
              if (revision === liveRevision) continue;
              await snapshotRequest(
                liveRevision >= 0 ? liveRevision : undefined,
                liveBoot,
              );
            }
          }
        }
      } catch (error) {
        if (signal.signal.aborted) return;
        console.warn('Runtime event stream disconnected', error);
      }
      if (signal.signal.aborted) return;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 30_000);
    }
  }

  ctx.effect(() => {
    const app = mount(App, {
      target,
      context: new Map([[windowContext, ctx]]),
      props: {
        panels: ctx.slots.entries,
        rail: ctx.navRail,
        surfaces: ctx.surfaces,
        market,
        live: snapshots,
        load: () => runtimeRequest(snapshotPath),
        toggle: (id: string, enabled: boolean) =>
          runtimeRequest(entryPath(id, enabled), 'POST'),
      },
    });
    return () => unmount(app);
  });
  void connectRuntimeEvents();
}
void start().catch((error) => {
  target.textContent = String(error);
  void ctx.fiber.dispose();
});
window.addEventListener('pagehide', () => void ctx.fiber.dispose(), {
  once: true,
});
if (import.meta.hot) import.meta.hot.dispose(() => ctx.fiber.dispose());
