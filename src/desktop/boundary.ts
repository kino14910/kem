import { isAbsolute } from 'node:path';
import type { Connection } from '../shared/protocol';

const MAX_FILE_PATH = 4096;
const MAX_FILE_ACTION_PATHS = 200;

/** Absolute, printable paths only; the file itself is checked before acting. */
export function validateFilePath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > MAX_FILE_PATH ||
    /[\0\r\n]/.test(value) ||
    !isAbsolute(value)
  )
    throw new Error('Invalid file path');
  return value;
}

export function validateFilePaths(value: unknown): string[] {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_FILE_ACTION_PATHS
  )
    throw new Error('Invalid file paths');
  return [...new Set(value.map(validateFilePath))];
}

/** Match the full configured page, including file path and query, ignoring anchors. */
export function isDesktopPage(page: string, candidate: string) {
  try {
    const expected = new URL(page);
    const actual = new URL(candidate);
    expected.hash = '';
    actual.hash = '';
    return actual.href === expected.href;
  } catch {
    return false;
  }
}

export function validateConnection(value: unknown): Connection {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid Host connection');
  const { endpoint, token } = value as Partial<Connection>;
  if (
    typeof endpoint !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(endpoint) ||
    Number(endpoint.slice(endpoint.lastIndexOf(':') + 1)) > 65535 ||
    typeof token !== 'string' ||
    !/^[0-9a-f]{64}$/.test(token)
  )
    throw new Error('Invalid Host connection');
  return { endpoint, token };
}

interface DevDirectory {
  id: string;
  directory: string;
}

export async function validateDevDirectories(
  value: unknown,
  delimiter: string,
  readPlugin: (path: string) => Promise<DevDirectory>,
) {
  function validatePath(input: unknown): string {
    if (
      typeof input !== 'string' ||
      input.length > 1024 ||
      /[\r\n\0]/.test(input) ||
      input.includes(delimiter)
    )
      throw new Error('无效的插件目录');
    return input.trim();
  }
  if (!Array.isArray(value) || value.length > 8)
    throw new Error('无效的插件目录');
  const input = Array.from(value, validatePath).filter(Boolean);
  const directories: string[] = [];
  const ids = new Set<string>();
  for (const directory of input) {
    let plugin: DevDirectory;
    try {
      plugin = await readPlugin(directory);
    } catch (error) {
      throw new Error(
        '无法读取插件目录：' +
          (error instanceof Error ? error.message : String(error)),
        { cause: error },
      );
    }
    if (ids.has(plugin.id)) throw new Error(`开发插件 ID 重复：${plugin.id}`);
    if (
      validatePath(plugin.directory) !== plugin.directory ||
      !plugin.directory
    )
      throw new Error('无效的插件目录');
    ids.add(plugin.id);
    directories.push(plugin.directory);
  }
  return directories;
}
