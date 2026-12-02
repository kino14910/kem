import type { Plugin } from '@deepseek-ai/cordis';
import {
  clientEntryPath,
  clientResourcePrefix,
  type Connection,
} from '../../shared/protocol.ts';

/** Import through Chromium's module loader, not eval/blob. Siblings resolve
 * against the immutable artifact directory and shared bare imports via import map. */
export async function importClientEntry(
  connection: Connection,
  id: string,
  version: string,
  revision: string,
  signal: AbortSignal,
): Promise<Plugin> {
  const result = await fetch(connection.endpoint + clientEntryPath, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${connection.token}`,
    },
    body: JSON.stringify({ id, version, revision }),
  });
  if (!result.ok)
    throw new Error(`Client entry ${id} unavailable (HTTP ${result.status})`);
  const { path } = await result.json();
  const prefix =
    clientResourcePrefix +
    [id, version, revision].map(encodeURIComponent).join('/') +
    '/';
  if (typeof path !== 'string' || !path.startsWith(prefix))
    throw new Error(`Invalid entry URL: ${id}`);
  const url = new URL(path, connection.endpoint);
  if (
    url.origin !== new URL(connection.endpoint).origin ||
    !url.pathname.startsWith(prefix)
  )
    throw new Error(`Invalid entry URL: ${id}`);
  const module = await import(/* @vite-ignore */ url.href);
  signal.throwIfAborted();
  const plugin = module.default;
  if (
    !plugin ||
    (typeof plugin !== 'function' && typeof plugin.apply !== 'function')
  )
    throw new Error(`Client entry ${id} must default-export a Cordis plugin`);
  return plugin;
}
