import type { MarketClient, MarketResults } from './market';

export const MARKET_PAGE_SIZE = 20;

function message(cause: unknown) {
  return cause instanceof Error ? cause.message : String(cause);
}

export class MarketBrowser {
  sources = $state.raw<string[]>();
  source = $state('');
  results = $state.raw<MarketResults>();
  page = $state(1);
  query = $state('');
  pending = $state<'sources' | 'search'>();
  updates = $state.raw<Record<string, string>>({});
  updatesPending = $state(false);
  updatesError = $state('');
  sourceError = $state('');
  searchError = $state('');
  notice = $state('');
  pageCount = $derived(
    Math.max(1, Math.ceil((this.results?.total ?? 0) / MARKET_PAGE_SIZE)),
  );

  #market: () => MarketClient;

  constructor(market: () => MarketClient) {
    this.#market = market;
  }

  async load() {
    if (this.pending) return;
    this.pending = 'sources';
    this.sourceError = '';
    let next = this.source;
    try {
      const { sources } = await this.#market().sources();
      this.sources = sources;
      if (!sources.includes(next)) next = sources[0] ?? '';
    } catch (cause) {
      this.sourceError = message(cause);
    } finally {
      this.pending = undefined;
    }
    if (next !== this.source || (next && !this.results))
      await this.selectSource(next);
  }

  adoptSources(next: string[]) {
    this.sources = next;
    this.sourceError = '';
    void this.loadUpdates();
    if (!next.includes(this.source)) void this.selectSource(next[0] ?? '');
  }

  async loadUpdates() {
    if (this.updatesPending) return;
    this.updatesPending = true;
    this.updatesError = '';
    try {
      this.updates = (await this.#market().updates()).updates;
    } catch (cause) {
      this.updatesError = message(cause);
    } finally {
      this.updatesPending = false;
    }
  }

  updateAvailable(id: string) {
    return Object.hasOwn(this.updates, id);
  }

  async selectSource(address: string) {
    if (this.pending) return;
    this.source = address;
    this.page = 1;
    this.results = undefined;
    this.searchError = '';
    this.notice = '';
    if (address) await this.search(this.query, 1);
  }

  async search(nextQuery: string, nextPage: number, refresh = false) {
    if (this.pending || !this.source) return;
    this.pending = 'search';
    this.searchError = '';
    try {
      let data = await this.#market().search(
        this.source,
        nextQuery,
        nextPage,
        refresh,
      );
      const lastPage = Math.max(1, Math.ceil(data.total / MARKET_PAGE_SIZE));
      if (nextPage > lastPage) {
        nextPage = lastPage;
        if (data.total)
          data = await this.#market().search(
            this.source,
            nextQuery,
            nextPage,
            false,
          );
      }
      this.results = data;
      this.page = nextPage;
      this.query = nextQuery;
    } catch (cause) {
      this.searchError = message(cause);
    } finally {
      this.pending = undefined;
    }
  }

  installedVersion(id: string) {
    return this.results && Object.hasOwn(this.results.installed, id)
      ? this.results.installed[id]
      : undefined;
  }

  applyInstalled(installed: Record<string, string>) {
    if (this.results) this.results = { ...this.results, installed };
  }
}
