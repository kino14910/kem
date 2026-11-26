import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clientPlatform,
  evaluateClientBundle,
} from '../src/client/client-modules.ts';

test('client bundles evaluate against the shared host Svelte runtime', () => {
  const plugin = evaluateClientBundle(
    `const { writable } = KEM_PLATFORM.svelteStore;
     const count = writable(1);
     __KEM_CLIENT_PLUGIN__ = { default: { inject: ['navRail'], apply() {} }, count };`,
    'player',
  );
  assert.deepEqual(plugin.inject, ['navRail']);
  assert.equal(typeof plugin.apply, 'function');
});

test('a module object without default is accepted as the plugin itself', () => {
  const plugin = evaluateClientBundle(
    `__KEM_CLIENT_PLUGIN__ = function client() {};`,
    'bare',
  );
  assert.equal(typeof plugin, 'function');
});

test('invalid bundles are rejected before they can reach the plugin tree', () => {
  for (const code of ['', '   ', 'const x = 1;\0']) {
    assert.throws(
      () => evaluateClientBundle(code, 'broken'),
      /Invalid market client bundle/,
    );
  }
  assert.throws(
    () => evaluateClientBundle('export default 1;', 'esm'),
    /Market client esm is not a loadable bundle: unexpected syntax, expected a single self-executing script/,
  );
  assert.throws(
    () =>
      evaluateClientBundle('__KEM_CLIENT_PLUGIN__ = { value: 1 };', 'inert'),
    /does not export a Cordis plugin/,
  );
  assert.throws(
    () => evaluateClientBundle('__KEM_CLIENT_PLUGIN__ = null;', 'empty'),
    /does not export a Cordis plugin/,
  );
});

test('the platform exposes exactly one copy of each Svelte entry point', () => {
  assert.deepEqual(Object.keys(clientPlatform).sort(), [
    'discloseVersion',
    'svelte',
    'svelteInternalClient',
    'svelteReactivity',
    'svelteStore',
  ]);
  const { writable } = clientPlatform.svelteStore;
  const store = writable('value');
  let seen;
  store.subscribe((value) => (seen = value))();
  assert.equal(seen, 'value');
});
