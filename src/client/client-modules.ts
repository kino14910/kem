import * as svelte from 'svelte';
import * as svelteInternalClient from 'svelte/internal/client';
import * as svelteStore from 'svelte/store';
import * as svelteReactivity from 'svelte/reactivity';
import * as discloseVersion from 'svelte/internal/disclose-version';
import type { Plugin } from '@deepseek-ai/cordis';

export interface ClientPlatform {
  svelte: typeof svelte;
  svelteInternalClient: typeof svelteInternalClient;
  svelteStore: typeof svelteStore;
  svelteReactivity: typeof svelteReactivity;
  discloseVersion: typeof discloseVersion;
}

export const clientPlatform: ClientPlatform = {
  svelte,
  svelteInternalClient,
  svelteStore,
  svelteReactivity,
  discloseVersion,
};

interface BundleModule {
  default?: Plugin;
  [key: string]: unknown;
}

function reason(error: unknown) {
  if (error instanceof SyntaxError)
    return 'unexpected syntax, expected a single self-executing script';
  return error instanceof Error ? error.message : String(error);
}

export function evaluateClientBundle(code: string, id: string): Plugin {
  if (typeof code !== 'string' || !code.trim() || code.includes('\0'))
    throw new Error('Invalid market client bundle');
  let exported: BundleModule | undefined;
  try {
    // Bundles must be a single self-executing script; ESM syntax lands here.
    const evaluate = new Function(
      'KEM_PLATFORM',
      `${code}\nreturn typeof __KEM_CLIENT_PLUGIN__ === 'undefined' ? undefined : __KEM_CLIENT_PLUGIN__;`,
    );
    exported = evaluate(clientPlatform) as BundleModule | undefined;
  } catch (error) {
    throw new Error(
      `Market client ${id} is not a loadable bundle: ${reason(error)}`,
    );
  }
  const plugin = exported?.default ?? exported;
  if (
    !plugin ||
    (typeof plugin !== 'function' && typeof plugin.apply !== 'function')
  )
    throw new Error(`Market client ${id} does not export a Cordis plugin`);
  return plugin as Plugin;
}
