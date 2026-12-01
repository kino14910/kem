import { readFile } from 'node:fs/promises';
import { parse, type ParseError } from 'jsonc-parser';
import { isRecord } from '../shared/market-index.ts';
import {
  defaultShortcutSettings,
  normalizeShortcutSettings,
  shortcutPlatform,
  type ShortcutSettings,
} from '../shared/shortcuts.ts';

/** Read the app-owned `shortcuts` object; undefined keeps the last valid state. */
export async function readStoredShortcutSettings(
  file: string | undefined,
): Promise<ShortcutSettings | undefined> {
  if (!file) return defaultShortcutSettings();
  let source: string;
  try {
    source = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return defaultShortcutSettings();
    console.warn('无法读取快捷键设置', error);
    return undefined;
  }
  const errors: ParseError[] = [];
  const data = parse(source.replace(/^\uFEFF/, ''), errors, {
    allowTrailingComma: true,
  });
  if (errors.length || !isRecord(data)) {
    console.warn('settings.json 无法解析，已保留当前快捷键设置');
    return undefined;
  }
  return normalizeShortcutSettings(
    data.shortcuts,
    shortcutPlatform(process.platform),
  );
}
