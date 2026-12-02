import { Service, type Context } from '@deepseek-ai/cordis';
import { writable, readonly } from 'svelte/store';
import type { Component } from 'svelte';
import type { RuntimeSnapshot } from '../../shared/protocol.ts';

export type Panel = Component<{ snapshot: RuntimeSnapshot }>;
export class SlotService extends Service {
  private readonly panels = new Map<string, Panel>();
  private readonly state = writable<ReadonlyMap<string, Panel>>(new Map());
  readonly entries = readonly(this.state);

  constructor(ctx: Context) {
    super(ctx, 'slots');
  }

  register(id: string, panel: Panel) {
    if (!id.trim() || this.panels.has(id))
      throw new Error(`Invalid or duplicate panel ${id}`);
    return this.ctx.effect(() => {
      this.panels.set(id, panel);
      this.state.set(new Map(this.panels));
      return () => {
        this.panels.delete(id);
        this.state.set(new Map(this.panels));
      };
    });
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    slots: SlotService;
  }
}
