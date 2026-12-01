import {
  isShortcutKey,
  normalizeAccelerator,
  type GlobalShortcutRequest,
  type GlobalShortcutResult,
  type ShortcutPlatform,
} from '../shared/shortcuts.ts';

/** Bound IPC keys while keeping locally configured plugin IDs compatible. */
export function isDesktopShortcutKey(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length <= 1024 && isShortcutKey(value)
  );
}

export interface GlobalShortcutBackend {
  register(accelerator: string, callback: () => void): boolean;
  unregister(accelerator: string): void;
}

/**
 * Main-process owner of Electron `globalShortcut` registrations.
 *
 * The Host sends a full desired state. This layer diff-checks it, registers
 * each accelerator once, and reports one result per requested shortcut. Media
 * keys are deliberately excluded: they are handled by the media session.
 */
export function createGlobalShortcutRegistrar(
  backend: GlobalShortcutBackend,
  send: (key: string) => void,
  platform: ShortcutPlatform,
) {
  const registered = new Map<string, { key: string }>();

  function release() {
    for (const accelerator of registered.keys()) unregister(accelerator);
  }

  function unregister(accelerator: string) {
    registered.delete(accelerator);
    backend.unregister(accelerator);
  }

  function apply(value: unknown): GlobalShortcutResult[] {
    const items = validateItems(value, platform);
    if (!items) throw new Error('无效的全局快捷键列表');
    const desired = new Map<string, string>();
    const accepted = new Set<number>();
    const results: (GlobalShortcutResult | undefined)[] = [];
    for (const [index, item] of items.entries()) {
      if (
        desired.has(item.accelerator) ||
        [...desired.values()].includes(item.key)
      ) {
        results[index] = { ...item, ok: false, error: '快捷键冲突' };
        continue;
      }
      desired.set(item.accelerator, item.key);
      accepted.add(index);
    }

    for (const accelerator of registered.keys())
      if (!desired.has(accelerator)) unregister(accelerator);

    for (const [index, item] of items.entries()) {
      if (!accepted.has(index)) continue;
      const existing = registered.get(item.accelerator);
      if (existing?.key === item.key) {
        results[index] = { ...item, ok: true };
        continue;
      }
      if (existing) unregister(item.accelerator);
      try {
        const registration = { key: item.key };
        const ok = backend.register(item.accelerator, () => {
          if (registered.get(item.accelerator) === registration) send(item.key);
        });
        if (ok) {
          registered.set(item.accelerator, registration);
          results[index] = { ...item, ok: true };
        } else {
          results[index] = {
            ...item,
            ok: false,
            error: '系统拒绝注册（可能已被其他应用占用）',
          };
        }
      } catch (error) {
        results[index] = {
          ...item,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }
    return items.map(
      (item, index) =>
        results[index] ?? {
          ...item,
          ok: false,
          error: '快捷键注册失败',
        },
    );
  }

  return { apply, release };
}

function validateItems(
  value: unknown,
  platform: ShortcutPlatform,
): GlobalShortcutRequest[] | undefined {
  if (!Array.isArray(value) || value.length > 256) return undefined;
  const items: GlobalShortcutRequest[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') return undefined;
    const { key, accelerator } = entry as Record<string, unknown>;
    if (!isDesktopShortcutKey(key) || typeof accelerator !== 'string')
      return undefined;
    const normalized = normalizeAccelerator(accelerator, platform);
    if (!normalized) return undefined;
    items.push({ key, accelerator: normalized });
  }
  return items;
}
