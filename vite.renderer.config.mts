import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import tailwindcss from '@tailwindcss/vite';

const root = fileURLToPath(new URL('.', import.meta.url));

const shared = [
  'svelte',
  'svelte/internal/client',
  'svelte/internal/disclose-version',
  'svelte/store',
  'svelte/reactivity',
];
const prefix = 'virtual:kem-platform/';
const devUrl = (name: string) => '/@id/' + prefix + name;

/** Emit ESM facades in the SAME renderer build: native market imports and
 * bundled components reference identical Svelte state, effects and contexts. */
function platformImportMap(): Plugin {
  let dev: boolean;
  return {
    name: 'kem-platform-import-map',
    configResolved(config) {
      dev = config.command === 'serve';
    },
    resolveId(id) {
      if (id.startsWith(prefix) && shared.includes(id.slice(prefix.length)))
        return id;
    },
    load(id) {
      if (id.startsWith(prefix))
        return `export * from ${JSON.stringify(id.slice(prefix.length))};`;
    },
    buildStart() {
      if (!dev)
        for (const name of shared)
          this.emitFile({
            type: 'chunk',
            id: prefix + name,
            name: 'platform-' + name.replaceAll('/', '-'),
            preserveSignature: 'strict',
          });
    },
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        const imports = Object.fromEntries(
          shared.map((name) => {
            if (dev) return [name, devUrl(name)];
            const output = Object.values(ctx.bundle ?? {}).find(
              (file) =>
                file.type === 'chunk' && file.facadeModuleId === prefix + name,
            );
            if (!output)
              throw new Error('Missing KEM platform facade: ' + name);
            return [name, './' + output.fileName];
          }),
        );
        return [
          {
            tag: 'script',
            attrs: { type: 'importmap' },
            children: JSON.stringify({ imports }),
            injectTo: 'head-prepend',
          },
        ];
      },
    },
  };
}
export default defineConfig({
  base: './',
  optimizeDeps: { include: shared },
  plugins: [svelte(), tailwindcss(), platformImportMap()],
  resolve: { dedupe: ['svelte', '@deepseek-ai/cordis'] },
  build: {
    rollupOptions: {
      input: {
        index: resolve(root, 'index.html'),
        'tray-player': resolve(root, 'tray-player.html'),
        caption: resolve(root, 'caption.html'),
      },
    },
  },
});
