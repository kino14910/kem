import type { RuntimeSnapshot } from '../shared/protocol.ts';
import type { PluginSearchIssue } from '../shared/plugin-search.ts';
import {
  normalizeMarketSource,
  type MarketItem,
  type MarketTarget,
} from '../shared/market-index.ts';

/** Resolve repository input at the UI boundary; the gateway stores exact index URLs. */
export function resolveMarketAddress(input: string): string {
  const address = input.trim();
  const repository =
    /^(?:https:\/\/github\.com\/)?([a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?)\/([a-z0-9._-]{1,100})\/?$/i.exec(
      address,
    );
  if (repository) {
    const owner = repository[1].toLowerCase();
    const name = repository[2];
    if (name !== '.' && name !== '..') {
      const path =
        name.toLowerCase() === `${owner}.github.io` ? '' : `${name}/`;
      return `https://${owner}.github.io/${path}index.json`;
    }
  }
  return normalizeMarketSource(address);
}

type Sources = { sources: string[] };
export type MarketInstall = MarketTarget & { source: string };
export type MarketInstallation = { installed: Record<string, string> };
export type MarketUpdates = { updates: Record<string, string> };
export type MarketResults = MarketInstallation & {
  items: MarketItem[];
  total: number;
  issues?: PluginSearchIssue[];
};

type GatewayRequest = <T>(
  path: string,
  method?: string,
  body?: object,
) => Promise<T>;

export function createMarketClient(request: GatewayRequest) {
  return {
    sources: () => request<Sources>('/api/market/sources'),
    add: (source: string) =>
      request<Sources>('/api/market/sources/add', 'POST', { source }),
    remove: (source: string) =>
      request<Sources>('/api/market/sources/remove', 'POST', { source }),
    search: (source: string, query: string, page: number, refresh: boolean) =>
      request<MarketResults>('/api/market/search', 'POST', {
        source,
        query,
        page,
        refresh,
      }),
    updates: () => request<MarketUpdates>('/api/market/updates', 'POST', {}),
    installLocal: (file: File) =>
      request<RuntimeSnapshot>('/api/market/local', 'POST', file),
    uninstall: (id: string, version: string) =>
      request<RuntimeSnapshot>('/api/market/uninstall', 'POST', {
        id,
        version,
      }),
    install: (target: MarketInstall) =>
      request<MarketInstallation>('/api/market/install', 'POST', target),
  };
}

export type MarketClient = ReturnType<typeof createMarketClient>;
