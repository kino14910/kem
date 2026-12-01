import type { BundledPlugin } from '../sdk/manifest.ts';
import { startGateway } from './gateway.ts';
import { dumpComposition } from './runtime.ts';
import type {
  GlobalShortcutRequest,
  GlobalShortcutResult,
  ShortcutScope,
} from '../shared/shortcuts.ts';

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
  let nextRequestId = 0;
  const replies = new Map<
    number,
    {
      type: string;
      resolve: (message: Record<string, unknown>) => void;
      reject: (error: Error) => void;
    }
  >();

  function requestToMain(
    payload: Record<string, unknown>,
    replyType: string,
  ): Promise<Record<string, unknown>> {
    const send = process.send;
    if (!process.connected || !send)
      return Promise.reject(new Error('主进程 IPC 不可用'));
    const requestId = ++nextRequestId;
    return new Promise((resolve, reject) => {
      function finish() {
        clearTimeout(timer);
        return replies.delete(requestId);
      }
      function fail(error: Error) {
        if (finish()) reject(error);
      }
      const timer = setTimeout(() => {
        fail(new Error('等待主进程响应超时'));
      }, 5000);
      replies.set(requestId, {
        type: replyType,
        resolve(message) {
          if (finish()) resolve(message);
        },
        reject: fail,
      });
      try {
        send.call(process, { ...payload, requestId }, (error) => {
          if (error) fail(error);
        });
      } catch (error) {
        fail(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  function failedResults(
    items: GlobalShortcutRequest[],
    error: string,
  ): GlobalShortcutResult[] {
    return items.map((item) => ({ ...item, ok: false, error }));
  }

  const gateway = startGateway(
    process.argv[2] ?? 'null',
    process.argv[3],
    bundled,
    {
      async persistPluginSetting(key, value) {
        const message = await requestToMain(
          { type: 'plugin-setting', key, value },
          'plugin-setting:ack',
        );
        if ('error' in message)
          throw new Error(
            typeof message.error === 'string' && message.error
              ? message.error
              : '无法保存插件设置',
          );
      },
      async applyGlobalShortcuts(items) {
        const message = await requestToMain(
          { type: 'shortcuts:apply', items },
          'shortcuts:status',
        ).catch(() => undefined);
        if (!message) return failedResults(items, '主进程未响应全局快捷键请求');
        const stored = new Map<string, GlobalShortcutResult>();
        const results = message.results;
        if (Array.isArray(results)) {
          for (const value of results) {
            if (!value || typeof value !== 'object') continue;
            const item = value as Partial<GlobalShortcutResult>;
            if (
              typeof item.key === 'string' &&
              typeof item.accelerator === 'string' &&
              typeof item.ok === 'boolean'
            ) {
              stored.set(item.key, {
                key: item.key,
                accelerator: item.accelerator,
                ok: item.ok,
                ...(typeof item.error === 'string' && { error: item.error }),
              });
            }
          }
        }
        return items.map((item) => {
          const result = stored.get(item.key);
          if (!result || result.accelerator !== item.accelerator)
            return {
              ...item,
              ok: false,
              error: '主进程未返回注册结果',
            };
          return result;
        });
      },
      async persistShortcutBinding(
        key: string,
        scope: ShortcutScope,
        accelerator: string | null,
      ) {
        const message = await requestToMain(
          { type: 'shortcuts:persist', key, scope, accelerator },
          'shortcuts:ack',
        ).catch(() => undefined);
        if (!message) throw new Error('主进程未响应快捷键设置请求');
        if (typeof message.error === 'string' && message.error)
          throw new Error(message.error);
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
    if (message === 'shutdown') {
      void shutdown();
      return;
    }
    if (typeof message !== 'object' || message === null) return;
    const value = message as {
      type?: unknown;
      requestId?: unknown;
      key?: unknown;
    };
    const reply =
      typeof value.requestId === 'number' && replies.get(value.requestId);
    if (reply && value.type === reply.type)
      reply.resolve(message as Record<string, unknown>);
    else if (value.type === 'plugin-settings')
      void gateway
        .then(({ refreshPluginSettings }) => refreshPluginSettings())
        .catch((error) => console.warn('无法刷新插件设置', error));
    else if (
      value.type === 'shortcuts:trigger' &&
      typeof value.key === 'string'
    )
      void gateway
        .then(({ triggerShortcut }) => triggerShortcut(value.key as string))
        .catch((error) => console.warn('无法执行全局快捷键', error));
    else if (value.type === 'shortcuts')
      void gateway
        .then(({ refreshShortcutSettings }) => refreshShortcutSettings())
        .catch((error) => console.warn('无法刷新快捷键设置', error));
  });
  process.on('disconnect', () => {
    for (const reply of replies.values())
      reply.reject(new Error('主进程 IPC 已断开'));
    void shutdown();
  });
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
