import { Context, Service, type Fiber } from '@deepseek-ai/cordis';
import type { RuntimeSnapshot } from '../../shared/protocol.ts';
import type { Component } from 'svelte';
import { get, writable } from 'svelte/store';

export interface RailItem {
  id: string;
  label: string;
  icon?: Component<{ size?: number }>;
  placement?: 'main' | 'footer';
  panelId?: string;
  view?: Component | Component<{ snapshot: RuntimeSnapshot | null }>;
}
interface RailState {
  items: RailItem[];
  active?: RailItem;
}

/** Contributions belong to the calling plugin's Fiber. */
export class NavRailService extends Service {
  private readonly state = writable<RailState>({ items: [] });
  readonly subscribe = this.state.subscribe;
  private readonly registrations = new Map<
    string,
    { owner: Fiber; dispose: () => Promise<void> }
  >();

  constructor(ctx: Context) {
    super(ctx, 'navRail');
  }

  add(item: RailItem) {
    if (!item.id.trim() || !item.label.trim())
      throw new Error('Navigation requires an id and label');
    if (this.registrations.has(item.id))
      throw new Error(`Duplicate navigation item: ${item.id}`);
    const owner = this.ctx.fiber;
    const dispose = this.ctx.effect(() => {
      return () => {
        this.registrations.delete(item.id);
        this.state.update((state) => {
          const items = state.items.filter((entry) => entry.id !== item.id);
          return {
            items,
            active: state.active?.id === item.id ? items[0] : state.active,
          };
        });
      };
    });
    this.registrations.set(item.id, { owner, dispose });
    this.state.update((state) => ({
      items: [...state.items, item],
      active: state.active ?? item,
    }));
    return dispose;
  }

  register(item: RailItem) {
    return this.add(item);
  }

  async remove(id: string) {
    const registration = this.registrations.get(id);
    if (registration?.owner === this.ctx.fiber) await registration.dispose();
  }

  select(id: string) {
    const { items } = get(this.state);
    const active = items.find((item) => item.id === id);
    if (active) this.state.set({ items, active });
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    navRail: NavRailService;
  }
}
