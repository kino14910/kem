export interface TrayAction {
  id: string;
  label: string;
  enabled?: boolean;
}

/** All native resources in a scope have the same owning document and lifetime. */
export interface ContributionBridge {
  open(): Promise<string>;
  menu(scope: string, items: TrayAction[]): Promise<void>;
  caption(scope: string, text: string | null): Promise<void>;
  close(scope: string): Promise<void>;
  onAction(listener: (scope: string, id: string) => void): () => void;
}

export function validateMenu(value: unknown): TrayAction[] {
  if (!Array.isArray(value) || value.length > 32)
    throw new Error('Invalid tray menu');
  const ids = new Set<string>();
  return value.map((item) => {
    if (
      !item ||
      typeof item.id !== 'string' ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(item.id) ||
      ids.has(item.id) ||
      typeof item.label !== 'string' ||
      !item.label.trim() ||
      item.label.length > 100 ||
      (item.enabled !== undefined && typeof item.enabled !== 'boolean')
    )
      throw new Error('Invalid tray action');
    ids.add(item.id);
    return { id: item.id, label: item.label, enabled: item.enabled };
  });
}
