import { Service, type Context, type Fiber } from '@deepseek-ai/cordis';
import { isDeepStrictEqual } from 'node:util';
import {
  normalizeAccelerator,
  shortcutConfigKey,
  shortcutPlatform,
  shortcutSettingsVersion,
  type GlobalShortcutRequest,
  type GlobalShortcutResult,
  type ShortcutFocusPolicy,
  type ShortcutInfo,
  type ShortcutPlatform,
  type ShortcutScope,
  type ShortcutSettings,
  type ShortcutSnapshot,
  defaultShortcutSettings,
} from '../shared/shortcuts.ts';

export interface ShortcutContribution {
  /** Unique inside the declaring plugin; persisted as `<plugin-id>/<id>`. */
  id: string;
  title: string;
  description?: string;
  /** Application-scope default; empty means unassigned. */
  defaultAccelerator?: string;
  /** Global-scope default; empty means unassigned. */
  defaultGlobalAccelerator?: string;
  /** Defaults to true. Global registration still requires the app switch. */
  allowGlobal?: boolean;
  /** Defaults to true. Non-configurable shortcuts render read-only. */
  configurable?: boolean;
  focusPolicy?: ShortcutFocusPolicy;
  onTrigger?: () => void | Promise<void>;
}

export interface ShortcutTriggerEvent {
  key: string;
  pluginId: string;
  id: string;
  scope: ShortcutScope;
}

export interface ShortcutDispatchResult {
  ok: boolean;
  error?: string;
}

export interface ShortcutBridge {
  applyGlobal(items: GlobalShortcutRequest[]): Promise<GlobalShortcutResult[]>;
  persistBinding(
    key: string,
    scope: ShortcutScope,
    accelerator: string | null,
  ): Promise<void>;
}

export interface ShortcutServiceOptions {
  settings?: ShortcutSettings;
  bridge?: ShortcutBridge;
  onChange?: () => void;
}

interface Declaration {
  key: string;
  pluginId: string;
  id: string;
  title: string;
  description?: string;
  defaultApp: string;
  defaultGlobal: string;
  allowGlobal: boolean;
  configurable: boolean;
  focusPolicy: ShortcutFocusPolicy;
  handler?: () => void | Promise<void>;
}

interface ResolvedEntry {
  declaration: Declaration;
  info: ShortcutInfo;
}

const identifierPattern = /^[a-z][a-z0-9-]{0,63}$/;
const pluginPattern = /^[a-z][a-z0-9-]*$/;
const maxTitle = 120;
const maxDescription = 1000;
const maxDeclarations = 256;

function platform(): ShortcutPlatform {
  return shortcutPlatform(process.platform);
}

function text(value: unknown, field: string, max: number, required = true) {
  if (value === undefined && !required) return undefined;
  if (typeof value !== 'string' || (required && !value.trim()))
    throw new Error(`${field} 必须是非空字符串`);
  if (value.length > max) throw new Error(`${field} 不能超过 ${max} 个字符`);
  return value;
}

/** Normalize one declared default; reject malformed settings early. */
function declarationAccelerator(value: unknown, field: string) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string') throw new Error(`${field} 必须是快捷键字符串`);
  const accelerator = normalizeAccelerator(value, platform());
  if (!accelerator) throw new Error(`${field} 不是有效的快捷键：${value}`);
  return accelerator;
}

/**
 * Kernel-owned shortcut registry.
 *
 * Declarations belong to the calling plugin Fiber: `ctx.effect` removes them
 * when that plugin unloads, and callbacks only run while the declaration is
 * present. The service owns conflict detection, user overrides, global
 * registration synchronization, and snapshot projection.
 */
export class ShortcutService extends Service {
  private readonly root: Context;
  private readonly options: ShortcutServiceOptions;
  private readonly declarations = new Map<string, Declaration>();
  private settings: ShortcutSettings;
  private entries: ResolvedEntry[] = [];
  private registration = new Map<string, GlobalShortcutResult>();
  private syncPromise: Promise<void> | undefined;
  private syncDirty = false;
  private scheduled = false;
  private disposed = false;

  constructor(ctx: Context, options: ShortcutServiceOptions = {}) {
    super(ctx, 'shortcuts');
    this.root = ctx;
    this.options = options;
    this.settings = options.settings ?? defaultShortcutSettings();
    this.recompute();
    this.scheduleSync();
  }

  /** Register one shortcut contribution owned by the calling plugin. */
  register(contribution: ShortcutContribution): () => void {
    const caller = this.ctx;
    const owner = this.ownerOf(caller.fiber);
    if (!owner)
      throw new Error('快捷键必须在插件上下文中注册（找不到所属插件）');
    const key = this.add(contribution, owner);
    let off: () => Promise<void>;
    try {
      off = caller.effect(
        () => () => this.remove(key),
        `ctx.shortcuts.register(${JSON.stringify(key)})`,
      );
    } catch (error) {
      this.remove(key);
      throw error;
    }
    return () => {
      void Promise.resolve(off()).catch((error) =>
        console.warn('无法注销快捷键', key, error),
      );
    };
  }

  /** Kernel contributions are not tied to a plugin Fiber. */
  registerKernel(contribution: ShortcutContribution): () => void {
    const key = this.add(contribution, 'kem');
    return () => this.remove(key);
  }

  unregister(id: string): void {
    const owner = this.ownerOf(this.ctx.fiber);
    if (!owner) throw new Error('快捷键必须在插件上下文中注销');
    const key = shortcutConfigKey(owner, id);
    if (!this.declarations.has(key))
      throw new Error(`未注册的快捷键：${owner}/${id}`);
    this.remove(key);
  }

  /** Effective configuration for one shortcut declared by the caller. */
  get(id: string): ShortcutInfo | undefined {
    const owner = this.ownerOf(this.ctx.fiber);
    if (!owner) return undefined;
    return this.entries.find(
      ({ info }) => info.key === shortcutConfigKey(owner, id),
    )?.info;
  }

  list(): ShortcutInfo[] {
    return this.entries.map(({ info }) => info);
  }

  conflicts(): ShortcutInfo[] {
    return this.entries
      .filter(({ info }) => info.conflict)
      .map(({ info }) => info);
  }

  /**
   * Update a user override for one shortcut declared by the caller.
   * `null` restores the declared default; `''` clears the binding.
   */
  async update(
    id: string,
    patch: { app?: string | null; global?: string | null },
  ): Promise<ShortcutInfo | undefined> {
    const owner = this.ownerOf(this.ctx.fiber);
    if (!owner) throw new Error('快捷键必须在插件上下文中更新');
    const key = shortcutConfigKey(owner, id);
    const declaration = this.declarations.get(key);
    if (!declaration) throw new Error(`未注册的快捷键：${key}`);
    if (!declaration.configurable) throw new Error('该快捷键不允许修改');
    const bridge = this.options.bridge;
    if (!bridge) throw new Error('快捷键设置服务不可用');

    const bindings = { ...this.settings.bindings };
    const override = { ...bindings[key] };
    const persisted: { scope: ShortcutScope; accelerator: string | null }[] =
      [];
    for (const scope of ['app', 'global'] as const) {
      if (!Object.hasOwn(patch, scope)) continue;
      const value = patch[scope];
      if (value === null) {
        delete override[scope];
        persisted.push({ scope, accelerator: null });
        continue;
      }
      if (typeof value !== 'string')
        throw new Error('快捷键必须是字符串或 null');
      if (value === '') {
        override[scope] = '';
        persisted.push({ scope, accelerator: '' });
        continue;
      }
      const accelerator = normalizeAccelerator(value, platform());
      if (!accelerator) throw new Error(`无效的快捷键：${value}`);
      override[scope] = accelerator;
      persisted.push({ scope, accelerator });
    }
    if (Object.keys(override).length) bindings[key] = override;
    else delete bindings[key];

    const previous = this.settings;
    this.settings = { ...this.settings, bindings };
    this.recompute();
    this.scheduleSync();
    this.options.onChange?.();
    try {
      for (const item of persisted)
        await bridge.persistBinding(key, item.scope, item.accelerator);
    } catch (error) {
      this.settings = previous;
      this.recompute();
      this.scheduleSync();
      this.options.onChange?.();
      throw error;
    }
    return this.entries.find(({ info }) => info.key === key)?.info;
  }

  /** Apply the stored settings after Main rewrites settings.json. */
  applySettings(next: ShortcutSettings): boolean {
    if (isDeepStrictEqual(this.settings, next)) return false;
    this.settings = next;
    this.recompute();
    this.scheduleSync();
    this.options.onChange?.();
    return true;
  }

  getSettings(): ShortcutSettings {
    return {
      ...this.settings,
      version: shortcutSettingsVersion,
      bindings: { ...this.settings.bindings },
    };
  }

  /** Project the current declarations for the RuntimeSnapshot. */
  snapshot(): ShortcutSnapshot {
    return {
      globalEnabled: this.settings.globalEnabled,
      mediaKeysEnabled: this.settings.mediaKeysEnabled,
      items: this.entries.map(({ info }) => ({
        ...info,
        ...(info.conflict && {
          conflict: {
            ...(info.conflict.app && { app: [...info.conflict.app] }),
            ...(info.conflict.global && { global: [...info.conflict.global] }),
          },
        }),
      })),
    };
  }

  /** Run one shortcut action after the Renderer or Main delivered a trigger. */
  async dispatch(
    key: string,
    scope: ShortcutScope,
  ): Promise<ShortcutDispatchResult> {
    const entry = this.entries.find(({ info }) => info.key === key);
    if (!entry) return { ok: false, error: '快捷键未注册' };
    const { info, declaration } = entry;
    if (scope === 'app') {
      if (!info.appAccelerator) return { ok: false, error: '快捷键未设置' };
      if (info.conflict?.app?.length)
        return { ok: false, error: '快捷键与同作用域的其他快捷键冲突' };
    } else {
      if (!this.settings.globalEnabled)
        return { ok: false, error: '全局快捷键未启用' };
      if (!info.globalAccelerator)
        return { ok: false, error: '全局快捷键未设置' };
      if (info.conflict?.global?.length)
        return { ok: false, error: '全局快捷键与其他快捷键冲突' };
      const registered = this.registration.get(key);
      if (!registered?.ok)
        return { ok: false, error: registered?.error ?? '全局快捷键未注册' };
    }

    try {
      await declaration.handler?.();
    } catch (error) {
      console.error(`快捷键 ${key} 执行失败`, error);
      return { ok: false, error: '快捷键操作失败' };
    }
    try {
      this.root.emit('shortcut/trigger', {
        key,
        pluginId: declaration.pluginId,
        id: declaration.id,
        scope,
      });
    } catch (error) {
      console.error('快捷键事件监听器失败', error);
    }
    return { ok: true };
  }

  /** Wait for the initial global registration pass (used before the first snapshot). */
  async ready(): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await this.syncPromise;
  }

  /** Release native registrations; Main also clears them when the Host exits. */
  async close(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    this.declarations.clear();
    await this.syncPromise?.catch(() => {});
    try {
      await this.options.bridge?.applyGlobal([]);
    } catch (error) {
      console.warn('无法注销全局快捷键', error);
    }
    this.entries = [];
    this.options.onChange?.();
  }

  private add(contribution: ShortcutContribution, pluginId: string): string {
    if (this.disposed) throw new Error('快捷键服务已关闭');
    if (!contribution || typeof contribution !== 'object')
      throw new Error('快捷键声明无效');
    if (!pluginPattern.test(pluginId))
      throw new Error(`插件 ID 无效：${pluginId}`);
    if (!identifierPattern.test(contribution.id))
      throw new Error(`快捷键 ID 无效：${String(contribution.id)}`);
    const key = shortcutConfigKey(pluginId, contribution.id);
    if (this.declarations.has(key)) throw new Error(`快捷键 ID 重复：${key}`);
    if (this.declarations.size >= maxDeclarations)
      throw new Error(`最多只能声明 ${maxDeclarations} 个快捷键`);

    const title = text(contribution.title, '快捷键标题', maxTitle)!;
    const description = text(
      contribution.description,
      '快捷键描述',
      maxDescription,
      false,
    );
    const defaultApp = declarationAccelerator(
      contribution.defaultAccelerator,
      `快捷键 ${key} 的默认应用内快捷键`,
    );
    const allowGlobal = contribution.allowGlobal !== false;
    // A default global value is inert when global registration is disallowed.
    const defaultGlobal = allowGlobal
      ? declarationAccelerator(
          contribution.defaultGlobalAccelerator,
          `快捷键 ${key} 的默认全局快捷键`,
        )
      : '';
    const configurable = contribution.configurable !== false;
    const focusPolicy = contribution.focusPolicy ?? 'ignore-editing';
    if (focusPolicy !== 'ignore-editing' && focusPolicy !== 'allow-editing')
      throw new Error(`快捷键 ${key} 的焦点策略无效`);
    if (
      contribution.onTrigger !== undefined &&
      typeof contribution.onTrigger !== 'function'
    )
      throw new Error(`快捷键 ${key} 的 onTrigger 必须是函数`);

    this.declarations.set(key, {
      key,
      pluginId,
      id: contribution.id,
      title,
      ...(description && { description }),
      defaultApp,
      defaultGlobal,
      allowGlobal,
      configurable,
      focusPolicy,
      handler: contribution.onTrigger,
    });
    this.recompute();
    this.scheduleSync();
    this.options.onChange?.();
    return key;
  }

  private remove(key: string) {
    if (!this.declarations.delete(key)) return;
    this.recompute();
    this.scheduleSync();
    this.options.onChange?.();
  }

  private ownerOf(fiber: Fiber | undefined): string | undefined {
    if (!fiber) return undefined;
    const loader = this.root.get('loader', false) as
      | { locate(fiber: Fiber): string | undefined }
      | undefined;
    const located = loader?.locate?.(fiber);
    if (!located) return undefined;
    if (pluginPattern.test(located)) return located;
    const last = located.split('/').at(-1);
    return last && pluginPattern.test(last) ? last : undefined;
  }

  private recompute() {
    const infos = new Map<string, ShortcutInfo>();
    for (const declaration of this.declarations.values()) {
      const { key } = declaration;
      const override = this.settings.bindings[key];
      const app =
        override && Object.hasOwn(override, 'app')
          ? override.app!
          : declaration.defaultApp;
      const global = declaration.allowGlobal
        ? override && Object.hasOwn(override, 'global')
          ? override.global!
          : declaration.defaultGlobal
        : '';
      infos.set(key, {
        key,
        pluginId: declaration.pluginId,
        id: declaration.id,
        title: declaration.title,
        ...(declaration.description && {
          description: declaration.description,
        }),
        appAccelerator: app,
        defaultAppAccelerator: declaration.defaultApp,
        globalAccelerator: global,
        defaultGlobalAccelerator: declaration.defaultGlobal,
        allowGlobal: declaration.allowGlobal,
        configurable: declaration.configurable,
        focusPolicy: declaration.focusPolicy,
        globalStatus: 'unavailable',
      });
    }

    const appGroups = new Map<string, string[]>();
    const globalGroups = new Map<string, string[]>();
    for (const info of infos.values()) {
      if (info.appAccelerator)
        appGroups.set(info.appAccelerator, [
          ...(appGroups.get(info.appAccelerator) ?? []),
          info.key,
        ]);
      if (info.globalAccelerator)
        globalGroups.set(info.globalAccelerator, [
          ...(globalGroups.get(info.globalAccelerator) ?? []),
          info.key,
        ]);
    }
    const conflicting = (
      groups: Map<string, string[]>,
      accelerator: string,
      key: string,
    ) => {
      if (!accelerator) return undefined;
      const keys = groups.get(accelerator);
      if (!keys || keys.length < 2) return undefined;
      return keys.filter((item) => item !== key);
    };

    for (const info of infos.values()) {
      const app = conflicting(appGroups, info.appAccelerator, info.key);
      const global = conflicting(
        globalGroups,
        info.globalAccelerator,
        info.key,
      );
      if (app?.length || global?.length) {
        info.conflict = {
          ...(app?.length && { app }),
          ...(global?.length && { global }),
        };
      }
      if (!this.settings.globalEnabled) info.globalStatus = 'disabled';
      else if (!info.allowGlobal || !info.globalAccelerator)
        info.globalStatus = 'unavailable';
      else if (info.conflict?.global?.length) info.globalStatus = 'conflict';
      else {
        const result = this.registration.get(info.key);
        if (!result) info.globalStatus = 'pending';
        else if (result.ok) info.globalStatus = 'registered';
        else {
          info.globalStatus = 'failed';
          info.globalError = result.error ?? '注册失败';
        }
      }
    }

    this.entries = [...infos].map(([key, info]) => ({
      declaration: this.declarations.get(key)!,
      info,
    }));
  }

  private desiredGlobals(): GlobalShortcutRequest[] {
    if (!this.settings.globalEnabled) return [];
    const items: GlobalShortcutRequest[] = [];
    const seen = new Set<string>();
    for (const { info } of this.entries) {
      if (!info.allowGlobal || !info.globalAccelerator) continue;
      if (info.conflict?.global?.length) continue;
      if (seen.has(info.globalAccelerator)) continue;
      seen.add(info.globalAccelerator);
      items.push({ key: info.key, accelerator: info.globalAccelerator });
    }
    return items;
  }

  private scheduleSync() {
    if (this.disposed || this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => {
      this.scheduled = false;
      if (!this.disposed) void this.syncGlobals();
    }, 0);
  }

  private async syncGlobals(): Promise<void> {
    if (this.syncPromise) {
      this.syncDirty = true;
      return this.syncPromise;
    }
    this.syncPromise = (async () => {
      do {
        this.syncDirty = false;
        const desired = this.desiredGlobals();
        this.registration = new Map();
        this.recompute();
        this.options.onChange?.();
        let results: GlobalShortcutResult[];
        if (!this.options.bridge) {
          results = desired.map((item) => ({
            ...item,
            ok: false,
            error: '全局快捷键服务不可用',
          }));
        } else {
          try {
            results = await this.options.bridge.applyGlobal(desired);
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error);
            results = desired.map((item) => ({
              ...item,
              ok: false,
              error: message,
            }));
          }
        }
        this.registration = new Map(
          results.map((result) => [result.key, result]),
        );
        this.recompute();
        this.options.onChange?.();
      } while (this.syncDirty);
    })().finally(() => {
      this.syncPromise = undefined;
    });
    return this.syncPromise;
  }
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'shortcut/trigger'(shortcut: ShortcutTriggerEvent): void;
  }
  interface Context {
    shortcuts: ShortcutService;
  }
}
