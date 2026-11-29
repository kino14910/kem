import type { BundledPlugin } from '../sdk/manifest.ts';
import { startGateway } from './gateway.ts';
import { dumpComposition } from './runtime.ts';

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

if (process.argv.includes('--dump-config')) {
  try {
    const config = await dumpComposition(process.argv[3], bundled);
    if (process.send)
      process.send({ type: 'dump', config }, () => process.disconnect?.());
    else process.stdout.write(JSON.stringify(config, null, 2) + '\n');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (process.send)
      process.send({ type: 'dump-error', error: message }, () =>
        process.disconnect?.(),
      );
    else console.error(message);
    process.exitCode = 1;
  }
} else {
  const gateway = startGateway(
    process.argv[2] ?? 'null',
    process.argv[3],
    bundled,
    {
      persistPluginSetting(key, value) {
        if (process.connected)
          process.send?.({ type: 'plugin-setting', key, value });
      },
    },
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
    else if (
      typeof message === 'object' &&
      message !== null &&
      (message as { type?: unknown }).type === 'plugin-settings'
    )
      void gateway
        .then(({ refreshPluginSettings }) => refreshPluginSettings())
        .catch((error) => console.warn('无法刷新插件设置', error));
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
}
