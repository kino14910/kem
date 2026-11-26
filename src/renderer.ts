import { windowContext } from './sdk/window';
import { followRuntimeSnapshots } from './client/runtime-stream';
import { createClientPlugins, createSnapshotConsumer } from './client/plugins';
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
import { importClientEntry } from './client/client-modules';
import {
  entryPath,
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
    async (id, version, revision) => {
      return importClientEntry(
        await window.kemDesktop.connect(),
        id,
        version,
        revision,
        signal.signal,
      );
    },
  );
  const signal = new AbortController();
  ctx.effect(() => () => signal.abort());
  const snapshots = writable<RuntimeSnapshot | null>(null);
  const applySnapshot = createSnapshotConsumer(reconcile, snapshots.set);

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

  async function runtimeRequest(path: string, method?: string) {
    const snapshot = await request<RuntimeSnapshot>(path, method);
    return applySnapshot(snapshot);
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
  void followRuntimeSnapshots(
    window.kemDesktop.connect,
    signal.signal,
    applySnapshot,
  );
}
void start().catch((error) => {
  target.textContent = String(error);
  void ctx.fiber.dispose();
});
window.addEventListener('pagehide', () => void ctx.fiber.dispose(), {
  once: true,
});
if (import.meta.hot) import.meta.hot.dispose(() => ctx.fiber.dispose());
