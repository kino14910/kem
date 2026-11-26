import { Context, Service, type Fiber } from '@deepseek-ai/cordis';
import type { Component } from 'svelte';
import { writable } from 'svelte/store';
import type { RuntimeSnapshot } from '../shared/protocol';

export type SurfaceName = 'footer' | 'sidebar';
export type SurfaceComponent = Component<{ snapshot: RuntimeSnapshot | null }>;

export interface SurfaceContribution {
  id: string;
  component: SurfaceComponent;
  owner: Fiber;
  dispose: () => Promise<void>;
}

type SurfaceState = Record<SurfaceName, SurfaceContribution[]>;

const empty = (): SurfaceState => ({ footer: [], sidebar: [] });

/** Plugin-owned UI regions that render outside the active navigation page. */
export class SurfaceService extends Service {
  private readonly state = writable<SurfaceState>(empty());
  readonly subscribe = this.state.subscribe;
  private readonly registrations = new Map<string, SurfaceContribution>();

  constructor(ctx: Context) {
    super(ctx, 'surfaces');
  }

  register(name: SurfaceName, id: string, component: SurfaceComponent) {
    if (!id.trim()) throw new Error('Surface contribution requires an id');
    const key = `${name}:${id}`;
    if (this.registrations.has(key))
      throw new Error(`Duplicate surface contribution: ${key}`);
    const owner = this.ctx.fiber;
    const dispose = this.ctx.effect(() => () => {
      this.registrations.delete(key);
      this.state.update((state) => ({
        ...state,
        [name]: state[name].filter(
          (entry) => entry.owner !== owner || entry.id !== id,
        ),
      }));
    });
    this.registrations.set(key, { id, component, owner, dispose });
    this.state.update((state) => ({
      ...state,
      [name]: [...state[name], { id, component, owner, dispose }],
    }));
    return dispose;
  }

  async remove(name: SurfaceName, id: string) {
    const contribution = this.registrations.get(`${name}:${id}`);
    if (contribution?.owner === this.ctx.fiber) await contribution.dispose();
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    surfaces: SurfaceService;
  }
}
