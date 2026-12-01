import type { ClientServices } from '../packages/client-api/index.ts';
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
import { MediaSessionService } from './client/media-session';
import { TrayService } from './client/tray';
import { createTrayProjection } from './client/tray-projection';
import { RuntimeSnapshotService } from './client/runtime-snapshot';
import { SettingBindingsService } from './client/setting-bindings';
import { createApplicationShortcuts } from './client/application-shortcuts';
import { createMediaKeys } from './client/media-keys';
import { DesktopService } from './sdk/desktop';
import { SlotService } from './client/slots';
import { importClientEntry } from './client/client-modules';
import {
  entryPath,
  shortcutTriggerPath,
  pluginSettingPath,
  snapshotPath,
  type RuntimeSnapshot,
} from './shared/protocol';

const ctx = new Context() satisfies ClientServices;
const target = document.getElementById('app')!;
const diagnostics = {
  inject: ['slots', 'navRail'],
  apply(ctx: Context) {
    ctx.slots.register('diagnostics', Diagnostics);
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
  await ctx.plugin(SlotService);
  await ctx.plugin(DesktopService, (key, value) =>
    request<void>(pluginSettingPath, 'POST', { key, value }),
  );
  await ctx.plugin(NavRailService);
  await ctx.plugin(SurfaceService);
  await ctx.plugin(TrayService);
  await ctx.plugin(MediaSessionService);
  await ctx.plugin(SettingBindingsService);
  await ctx.plugin(RuntimeSnapshotService);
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
  const reconcileClient = createClientPlugins(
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
  // Client plugins read the committed snapshot synchronously in `apply`.
  const reconcile = (snapshot: RuntimeSnapshot) => {
    ctx.runtimeSnapshot.set(snapshot);
    return reconcileClient(snapshot);
  };
  const signal = new AbortController();
  ctx.effect(() => () => signal.abort());
  const snapshots = writable<RuntimeSnapshot | null>(null);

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

  const appShortcuts = createApplicationShortcuts({
    platform: window.kemDesktop.platform,
    trigger(key) {
      void request(
        `${shortcutTriggerPath}?key=${encodeURIComponent(key)}`,
        'POST',
      ).catch((error) => console.warn('快捷键触发失败', key, error));
    },
    onKernel(key) {
      if (key === 'kem/open-settings') ctx.navRail.select('settings');
    },
  });
  ctx.effect(() => () => appShortcuts.dispose());

  const mediaKeys = createMediaKeys({
    target: {
      available: () => ctx.mediaSession.hasPlayer,
      play: () => ctx.mediaSession.handleMediaAction('play'),
      pause: () => ctx.mediaSession.handleMediaAction('pause'),
      toggle: () => ctx.mediaSession.handleMediaAction('toggle'),
      previous: () => ctx.mediaSession.handleMediaAction('previous'),
      next: () => ctx.mediaSession.handleMediaAction('next'),
      stop: () => ctx.mediaSession.handleMediaAction('stop'),
    },
  });
  const stopPlayerWatch = ctx.mediaSession.subscribePlayer(() =>
    mediaKeys.refresh(),
  );
  ctx.effect(() => () => {
    stopPlayerWatch();
    mediaKeys.dispose();
  });

  const applySnapshot = createSnapshotConsumer(reconcile, (snapshot) => {
    ctx.runtimeSnapshot.set(snapshot);
    snapshots.set(snapshot);
    appShortcuts.update(snapshot.shortcuts);
    mediaKeys.update(snapshot.shortcuts.mediaKeysEnabled);
  });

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
  ctx.effect(() =>
    createTrayProjection({
      bridge: window.kemDesktop.tray,
      tray: ctx.tray,
      media: ctx.mediaSession,
      openSettings: () => ctx.navRail.select('settings'),
    }),
  );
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
