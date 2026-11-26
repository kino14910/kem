import type { ReleaseMetadata } from './market-index.ts';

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
  source: 'builtin' | 'profile' | 'local';
  description?: string;
  metadata?: ReleaseMetadata & { version: string };
  bundle?: string;
  patched?: boolean;
  managed?: true;
  client?: ClientInfo;
  clientError?: string;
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
}

export const snapshotPath = '/api/runtime';
export const eventsPath = '/api/runtime/events';
export const clientEntryPath = '/api/client-entry';
export const clientResourcePrefix = '/api/client-resource/';
export function entryPath(id: string, enabled: boolean) {
  return `${snapshotPath}/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`;
}
