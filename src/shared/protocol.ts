import type { ReleaseMetadata } from './market-index.ts';

export const MAX_LOCAL_ARCHIVE_BYTES = 32 * 1024 * 1024;

export interface Connection {
  endpoint: string;
  token: string;
}

export interface MarketWindowInfo {
  label: string;
  version: string;
}

export interface PluginInfo {
  id: string;
  entry: string;
  source: 'builtin' | 'profile' | 'local';
  description?: string;
  metadata?: ReleaseMetadata & { version: string };
  managed?: true;
  marketWindow?: MarketWindowInfo;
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
  plugins: PluginInfo[];
  report: { platform: string; startedAt: string } | null;
  marketWindows?: 1;
}

export const snapshotPath = '/api/runtime';
export function entryPath(id: string, enabled: boolean) {
  return `${snapshotPath}/${encodeURIComponent(id)}/${enabled ? 'enable' : 'disable'}`;
}
