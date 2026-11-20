import { type Context } from '@deepseek-ai/cordis';
import type { Component } from 'svelte';
import { writable, readonly } from 'svelte/store';
import type { RuntimeSnapshot } from '../shared/protocol';

export type Panel = Component<{ snapshot: RuntimeSnapshot }>;
export function createSlots() {
  const entries = writable<ReadonlyMap<string, Panel>>(new Map());
  const panels = new Map<string, Panel>();
  return {
    entries: readonly(entries),
    register(id: string, panel: Panel) {
      if (panels.has(id)) throw new Error(`Duplicate panel ${id}`);
      panels.set(id, panel);
      entries.set(new Map(panels));
      return () => {
        panels.delete(id);
        entries.set(new Map(panels));
      };
    },
  };
}
declare module '@deepseek-ai/cordis' {
  interface Context {
    slots: ReturnType<typeof createSlots>;
  }
}
export function slotService(ctx: Context) {
  ctx.provide('slots', createSlots());
}
