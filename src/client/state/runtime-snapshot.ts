import { Service, type Context } from '@deepseek-ai/cordis';
import { get, writable } from 'svelte/store';
import type { RuntimeSnapshot } from '../../shared/protocol.ts';

/**
 * The latest committed Host snapshot for client plugins.
 *
 * Contribution props remain the UI path; this service exists so non-UI plugin
 * logic (registrations, initial state) can read the same snapshot without
 * mounting a component. `createClientPlugins` installs the snapshot before it
 * activates modules, so `get()` is populated during a plugin's `apply`.
 */
export class RuntimeSnapshotService extends Service {
  private readonly state = writable<RuntimeSnapshot | null>(null);
  readonly subscribe = this.state.subscribe;

  constructor(ctx: Context) {
    super(ctx, 'runtimeSnapshot');
  }

  get(): RuntimeSnapshot | null {
    return get(this.state);
  }

  set(snapshot: RuntimeSnapshot | null): void {
    this.state.set(snapshot);
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    runtimeSnapshot: RuntimeSnapshotService;
  }
}
