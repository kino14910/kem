import type { ReleaseMetadata } from './market-index.ts';

export const MAX_LOCAL_ARCHIVE_BYTES = 32 * 1024 * 1024;

export interface Connection {
  endpoint: string;
  token: string;
}

export interface ClientInfo {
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

export interface RuntimeChange {
  revision: number;
  ids: string[];
}

export interface RuntimeSnapshot {
  bootId: string;
  revision: number;
  plugins: PluginInfo[];
  report: { platform: string; startedAt: string } | null;
}

export const snapshotPath = '/api/runtime';
export const eventsPath = '/api/runtime/events';
export const clientBundlePath = '/api/client-bundle';
export function entryPath(id: string, enabled: boolean) {
  return `${snapshotPath}/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`;
}
