import { defineConfig } from 'vite';
import { builtinModules } from 'node:module';
export default defineConfig({
  build: {
    target: 'node24',
    outDir: '.vite/build',
    emptyOutDir: false,
    lib: {
      entry: 'src/host/host.ts',
      formats: ['es'],
      fileName: () => 'host.mjs',
    },
    rollupOptions: {
      external: [...builtinModules, /^node:/, 'node-addon-require-builtin'],
    },
  },
});
