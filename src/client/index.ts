/**
 * Public surface of the KEM client (renderer) layer.
 *
 * Layering, outermost first — an import may only point downwards:
 *   components/layout  →  features/*, components/ui, state
 *   features/*         →  components/ui, runtime, state, utils, shared
 *   runtime            →  state, utils, shared   (no Svelte, console entry only)
 *   state              →  shared
 *   utils              →  shared
 *
 * `shared/` stays importable from every layer and from the Host.
 */

// Layout shell
export { default as App } from './components/layout/App.svelte';

// Console features (nav panels)
export { default as Diagnostics } from './features/diagnostics/Diagnostics.svelte';
export { default as Settings } from './features/settings/Settings.svelte';
export { createMarketClient } from './features/marketplace/market';
export type {
  MarketClient,
  MarketInstall,
} from './features/marketplace/market';
export { applyAppearance } from './features/settings/appearance';
export { SettingBindingsService } from './features/settings/state/setting-bindings';

// Client runtime
export { createGatewayRequest } from './runtime/gateway';
export type { GatewayRequest } from './runtime/gateway';
export { followRuntimeSnapshots } from './runtime/runtime-stream';
export { createClientPlugins, createSnapshotConsumer } from './runtime/plugins';
export { importClientEntry } from './runtime/client-modules';
export { createApplicationShortcuts } from './runtime/application-shortcuts';
export { createMediaKeys } from './runtime/media-keys';
export { createTrayProjection } from './runtime/tray-projection';

// Shared client state
export { NavRailService } from './state/nav-rail';
export { SurfaceService } from './state/surfaces';
export { SlotService } from './state/slots';
export { TrayService } from './state/tray';
export { MediaSessionService } from './state/media-session';
export { RuntimeSnapshotService } from './state/runtime-snapshot';
