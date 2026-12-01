import type { ReleaseMetadata } from './market-index.ts';
import type { PluginMetadata } from './plugin-metadata.ts';
import type {
  PluginConfiguration,
  PluginSettingValue,
} from './plugin-settings.ts';
import type { ShortcutSnapshot } from './shortcuts.ts';

export const MAX_LOCAL_ARCHIVE_BYTES = 32 * 1024 * 1024;

export interface Connection {
  endpoint: string;
  token: string;
}

export interface ClientModuleEntry {
  id: string;
  kind: 'builtin' | 'market';
  version: string;
  revision: string;
  requires: string[];
}

export interface ClientGraph {
  /** Mount prerequisites precede consumers; blocked branches are excluded. */
  entries: ClientModuleEntry[];
  blocked: { id: string; error: string }[];
}

export interface ClientInfo {
  /** Entry path relative to the published artifact root. */
  entry: string;
  revision: string;
  requires?: string[];
  label: string;
  version: string;
}

export interface PluginInfo {
  id: string;
  entry: string;
  source: 'builtin' | 'profile' | 'local' | 'dev';
  description?: string;
  metadata?: ReleaseMetadata & PluginMetadata & { version: string };
  bundle?: string;
  patched?: boolean;
  managed?: true;
  client?: ClientInfo;
  clientError?: string;
  /** Local projection of a client waiting for an injected service. */
  clientPending?: true;
  /** Settings declared by the plugin; rendered by the Settings page. */
  configuration?: PluginConfiguration;
  /** Effective values for declared keys (stored value or declared default). */
  settings?: Record<string, PluginSettingValue>;
  enabled: boolean;
  state:
    | 'active'
    | 'pending'
    | 'loading'
    | 'failed'
    | 'disposed'
    | 'unloading'
    | 'disabled';
}

export interface RuntimeSnapshot {
  bootId: string;
  revision: number;
  clientGraph: ClientGraph;
  plugins: PluginInfo[];
  report: { platform: string; startedAt: string } | null;
  shortcuts: ShortcutSnapshot;
}

export const snapshotPath = '/api/runtime';
export const eventsPath = '/api/runtime/events';
export const clientEntryPath = '/api/client-entry';
export const clientResourcePrefix = '/api/client-resource/';
export const pluginSettingPath = '/api/settings/plugin';
export const shortcutTriggerPath = '/api/shortcuts/trigger';
export function entryPath(id: string, enabled: boolean) {
  return `${snapshotPath}/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`;
}
