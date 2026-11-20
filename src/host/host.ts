import type { BundledPlugin } from '../sdk/manifest';
import { startGateway } from './gateway.ts';

const modules = import.meta.glob<BundledPlugin>('../plugins/*/manifest.ts', {
  eager: true,
  import: 'default',
});
const bundled = Object.fromEntries(
  Object.entries(modules).map(([path, manifest]) => [
    path.split('/').at(-2)!,
    manifest,
  ]),
);
const gateway = startGateway(
  process.argv[2] ?? 'null',
  process.argv[3],
  bundled,
);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  try {
    await (await gateway).close();
  } finally {
    if (process.connected) process.disconnect?.();
  }
}
process.on('message', (message) => {
  if (message === 'shutdown') void shutdown();
});
process.on('disconnect', shutdown);
process.on('SIGTERM', shutdown);
gateway
  .then(({ connection }) => {
    if (!stopping && process.connected)
      process.send?.({ type: 'ready', connection });
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
    if (process.connected) process.disconnect?.();
  });
