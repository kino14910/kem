import { Service, type Context } from '@deepseek-ai/cordis';
import { writable } from 'svelte/store';
import {
  isPluginSettingKey,
  type PluginSettingValue,
} from '../../../../shared/plugin-settings.ts';

import type { SettingBinding } from '../../../../../packages/client-api/index.ts';

export interface BoundSetting {
  readonly key: string;
  readonly value: PluginSettingValue;
  readonly available: boolean;
  readonly binding: SettingBinding;
}

interface Entry {
  binding: SettingBinding;
  value: PluginSettingValue;
  available: boolean;
  unsubscribe: () => void;
}

/** Live setting bindings, aggregated for the generic Settings page. */
export class SettingBindingsService extends Service {
  private readonly state = writable<ReadonlyMap<string, BoundSetting>>(
    new Map(),
  );
  readonly subscribe = this.state.subscribe;
  private readonly entries = new Map<string, Entry>();
  private disposed = false;

  constructor(ctx: Context) {
    super(ctx, 'settingBindings');
    ctx.effect(() => () => this.destroy());
  }

  bind(binding: SettingBinding): () => void {
    if (this.disposed) throw new Error('插件设置服务已卸载');
    if (!binding || typeof binding !== 'object')
      throw new Error('无效的插件设置绑定');
    const { key } = binding;
    if (!isPluginSettingKey(key))
      throw new Error(`无效的插件设置键：${String(key)}`);
    if (
      typeof binding.get !== 'function' ||
      typeof binding.set !== 'function' ||
      typeof binding.subscribe !== 'function'
    )
      throw new Error(`插件设置 ${key} 缺少 get/set/subscribe`);
    if (this.entries.has(key)) throw new Error(`插件设置 ${key} 已有绑定`);
    const entry: Entry = {
      binding,
      value: binding.get(),
      available: binding.available?.() ?? true,
      unsubscribe: () => {},
    };
    this.entries.set(key, entry);
    let active = true;
    const sync = () => {
      if (!active || this.entries.get(key) !== entry) return;
      entry.value = entry.binding.get();
      entry.available = entry.binding.available?.() ?? true;
      this.publish();
    };
    try {
      entry.unsubscribe = binding.subscribe(sync);
    } catch (error) {
      this.entries.delete(key);
      throw error;
    }
    const remove = () => {
      if (!active) return;
      active = false;
      entry.unsubscribe();
      if (this.entries.get(key) === entry) {
        this.entries.delete(key);
        this.publish();
      }
    };
    this.ctx.effect(() => remove);
    this.publish();
    return remove;
  }

  get(key: string): BoundSetting | undefined {
    return this.publishable().get(key);
  }

  async set(key: string, value: PluginSettingValue): Promise<void> {
    const entry = this.entries.get(key);
    if (!entry) throw new Error(`未绑定的插件设置：${key}`);
    await entry.binding.set(value);
    entry.value = entry.binding.get();
    entry.available = entry.binding.available?.() ?? true;
    this.publish();
  }

  private publishable(): ReadonlyMap<string, BoundSetting> {
    const settings = new Map<string, BoundSetting>();
    for (const [key, entry] of this.entries)
      settings.set(key, {
        key,
        value: entry.value,
        available: entry.available,
        binding: entry.binding,
      });
    return settings;
  }

  private publish() {
    if (this.disposed) return;
    this.state.set(this.publishable());
  }

  private destroy() {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.entries.values()) {
      try {
        entry.unsubscribe();
      } catch {
        // A binding may already have torn down its own source.
      }
    }
    this.entries.clear();
    this.state.set(new Map());
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    settingBindings: SettingBindingsService;
  }
}
