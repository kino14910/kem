import { Service, type Context, type Fiber } from '@deepseek-ai/cordis';
import { writable } from 'svelte/store';
import {
  MAX_MENU_TITLE,
  MAX_TRAY_ITEMS,
  MAX_TRAY_ITEM_ID,
  truncateTrayText,
  type TrayMenuItem,
} from '../../shared/tray.ts';

import type { TrayItem } from '../../../packages/client-api/index.ts';

interface Registration {
  item: TrayItem;
  owner: Fiber;
  sequence: number;
}

const TRAY_ITEM_ID = /^[a-z0-9][a-z0-9._:-]*$/i;

/**
 * Renderer-side registry for tray menu items.
 *
 * Plugins register serializable items here; KEM aggregates them with player
 * state and Main rebuilds the native menu. Callbacks never cross IPC: a click
 * comes back as `item:<id>` and is routed to {@link invoke}.
 */
export class TrayService extends Service {
  private readonly state = writable<readonly TrayMenuItem[]>([]);
  readonly subscribe = this.state.subscribe;
  private readonly registrations = new Map<string, Registration>();
  private sequence = 0;
  private serialized = '[]';

  constructor(ctx: Context) {
    super(ctx, 'tray');
    ctx.effect(() => () => {
      this.registrations.clear();
      this.state.set([]);
    });
  }

  registerItem(item: TrayItem): () => void {
    validateItem(item);
    if (this.registrations.size >= MAX_TRAY_ITEMS)
      throw new Error(`最多只能贡献 ${MAX_TRAY_ITEMS} 个托盘菜单项`);
    if (this.registrations.has(item.id))
      throw new Error(`Duplicate tray item: ${item.id}`);
    const owner = this.ctx.fiber;
    const registration: Registration = {
      item: { ...item },
      owner,
      sequence: ++this.sequence,
    };
    this.registrations.set(item.id, registration);
    const dispose = this.ctx.effect(() => () => {
      if (this.registrations.get(item.id) === registration) {
        this.registrations.delete(item.id);
        this.publish();
      }
    });
    this.publish();
    return dispose;
  }

  updateItem(id: string, patch: Partial<Omit<TrayItem, 'id'>>): void {
    const registration = this.registrations.get(id);
    if (!registration) throw new Error(`Unknown tray item: ${id}`);
    if (registration.owner !== this.ctx.fiber)
      throw new Error(`Tray item ${id} belongs to another plugin`);
    const next = { ...registration.item, ...patch };
    validateItem(next);
    registration.item = next;
    this.publish();
  }

  removeItem(id: string): void {
    const registration = this.registrations.get(id);
    if (!registration || registration.owner !== this.ctx.fiber) return;
    this.registrations.delete(id);
    this.publish();
  }

  /** Route a contributed item click back to the plugin that registered it. */
  async invoke(id: string): Promise<void> {
    const registration = this.registrations.get(id);
    if (!registration || registration.item.visible === false) return;
    if (registration.item.enabled === false) return;
    try {
      await registration.item.onSelect?.();
    } catch (error) {
      console.error(`托盘菜单项执行失败：${id}`, error);
    }
  }

  /** Serializable menu items for the tray state; sorted and visibility-filtered. */
  snapshot(): TrayMenuItem[] {
    return [...this.registrations.values()]
      .filter(({ item }) => item.visible !== false)
      .sort((left, right) => {
        const delta = (left.item.order ?? 0) - (right.item.order ?? 0);
        return delta || left.sequence - right.sequence;
      })
      .map(({ item }) => ({
        id: item.id,
        label: truncateTrayText(item.label),
        type: item.type ?? 'normal',
        checked: item.type === 'checkbox' && item.checked === true,
        enabled: item.enabled !== false,
        order: item.order ?? 0,
      }));
  }

  private publish() {
    const items = this.snapshot();
    const serialized = JSON.stringify(items);
    if (serialized === this.serialized) return;
    this.serialized = serialized;
    this.state.set(items);
  }
}

function validateItem(item: TrayItem) {
  if (!item || typeof item !== 'object') throw new Error('无效的托盘菜单项');
  if (
    typeof item.id !== 'string' ||
    !item.id ||
    item.id.length > MAX_TRAY_ITEM_ID ||
    !TRAY_ITEM_ID.test(item.id)
  )
    throw new Error(`无效的托盘菜单项 ID：${String(item.id)}`);
  if (
    typeof item.label !== 'string' ||
    !item.label.trim() ||
    Array.from(item.label.trim()).length > MAX_MENU_TITLE
  )
    throw new Error(
      `托盘菜单项 ${item.id} 需要不超过 ${MAX_MENU_TITLE} 个字符的标题`,
    );
  if (
    item.type !== undefined &&
    item.type !== 'normal' &&
    item.type !== 'checkbox'
  )
    throw new Error(`托盘菜单项 ${item.id} 的类型无效`);
  for (const key of ['checked', 'enabled', 'visible'] as const)
    if (item[key] !== undefined && typeof item[key] !== 'boolean')
      throw new Error(`托盘菜单项 ${item.id} 的 ${key} 必须是布尔值`);
  if (item.order !== undefined && !Number.isFinite(item.order))
    throw new Error(`托盘菜单项 ${item.id} 的排序值无效`);
  if (item.onSelect !== undefined && typeof item.onSelect !== 'function')
    throw new Error(`托盘菜单项 ${item.id} 缺少可调用的 onSelect`);
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    tray: TrayService;
  }
}
