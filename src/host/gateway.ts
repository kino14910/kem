import { readBody, RequestError } from './request-body.ts';
import {
  isPluginSettingKey,
  normalizePluginSettingValue,
} from '../shared/plugin-settings.ts';
import { clientGrants } from './client-grants.ts';
import type { BundledPlugin } from '../sdk/manifest.ts';
import { createServer, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  clientEntryPath,
  clientResourcePrefix,
  entryPath,
  eventsPath,
  shortcutTriggerPath,
  snapshotPath,
  pluginSettingPath,
  type RuntimeSnapshot,
} from '../shared/protocol.ts';
import { isShortcutKey, type ShortcutScope } from '../shared/shortcuts.ts';
import { createCatalog } from './market-catalog.ts';
import { createMarketRoutes } from './market-routes.ts';
import { bootHost, type HostOptions } from './runtime.ts';

interface Peer {
  send(frame: string): void;
  close(): void;
}

function snapshotFrame(snapshot: RuntimeSnapshot) {
  return `event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`;
}

function parseSince(value: string | null) {
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export async function startGateway(
  origin: string,
  profileFile?: string,
  bundled?: Record<string, BundledPlugin>,
  options?: HostOptions,
) {
  const catalog = createCatalog(profileFile);
  const runtime = await bootHost(profileFile, bundled, options);
  const grants = clientGrants();
  const market = createMarketRoutes(catalog, runtime, grants.issue);
  const token = randomBytes(32).toString('hex');
  const peers = new Set<Peer>();
  let committed: string;
  let unsubscribe: (() => void) | undefined;

  function streamRuntime(res: ServerResponse) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-KEM-Peer': randomUUID(),
      'Access-Control-Allow-Origin': origin,
    });

    let closed = false;
    let blocked = false;
    let pending: string | undefined;

    function cleanup() {
      if (closed) return;
      closed = true;
      pending = undefined;
      clearInterval(timer);
      res.off('drain', drain);
      peers.delete(peer);
    }

    function close() {
      cleanup();
      res.destroy();
    }

    function write(frame: string) {
      if (res.writableEnded || res.destroyed) return close();
      try {
        blocked = !res.write(frame);
      } catch {
        close();
      }
    }

    function drain() {
      blocked = false;
      if (pending === undefined) return;
      const frame = pending;
      pending = undefined;
      write(frame);
    }

    const peer: Peer = {
      send(frame) {
        // Full snapshots can replace unsent frames; never queue a history.
        if (blocked) pending = frame;
        else write(frame);
      },
      close,
    };
    const timer = setInterval(() => {
      if (!blocked) write(': keepalive\n\n');
    }, 20_000);
    timer.unref();
    peers.add(peer);
    res.on('drain', drain);
    res.once('close', cleanup);
    res.on('error', close);
    peer.send(committed);
  }

  const server = createServer(async (req, res) => {
    const send = (code: number, body?: unknown) => {
      if (res.headersSent) {
        res.end();
        return;
      }
      res.writeHead(code, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    // Electron's file renderer serializes fetch origins as "null", but its
    // native module loader can send "file://". Only accept that second form
    // on scoped read-only asset URLs, never on application/management routes.
    const resourceRequest =
      req.method === 'GET' && !!req.url?.startsWith(clientResourcePrefix);
    const requestOrigin = req.headers.origin;
    const fileModule =
      resourceRequest && origin === 'null' && requestOrigin === 'file://';
    if (requestOrigin !== undefined && requestOrigin !== origin && !fileModule)
      return send(403);
    res.setHeader(
      'Access-Control-Allow-Origin',
      fileModule ? 'file://' : origin,
    );
    res.setHeader('Vary', 'Origin');
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return send(204);
    if (resourceRequest && req.url) {
      // Module imports and their relative asset requests cannot carry our API Bearer.
      // The capability only grants reads from this immutable artifact generation.
      const grant = grants.parse(req.url);
      if (!grant) return send(404);
      try {
        const file = await runtime.clientResource(
          grant.id,
          grant.version,
          grant.revision,
          grant.path,
        );
        if (!file) return send(404);
        res.writeHead(200, {
          'Content-Type': file.contentType,
          'Content-Length': file.bytes.byteLength,
          'Cache-Control': 'no-store',
          'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff',
          'Content-Security-Policy':
            "default-src 'none'; frame-ancestors 'none'",
        });
        res.end(file.bytes);
      } catch {
        return send(404);
      }
      return;
    }
    if (req.headers.authorization !== `Bearer ${token}`) return send(401);
    if (req.url === clientEntryPath || req.url?.startsWith('/api/market/'))
      return market(req, res, send);
    const url = URL.parse(req.url ?? '/', 'http://127.0.0.1');
    if (!url || url.origin !== 'http://127.0.0.1')
      return send(400, { error: 'Invalid request target' });
    try {
      if (req.method === 'GET' && url.pathname === eventsPath)
        return streamRuntime(res);
      if (req.method === 'GET' && url.pathname === snapshotPath) {
        const since = parseSince(url.searchParams.get('since'));
        if (since === null)
          return send(400, { error: 'since must be a non-negative integer' });
        const boot = url.searchParams.get('boot');
        const snapshot = await runtime.stableSnapshot();
        if (
          since !== undefined &&
          since === snapshot.revision &&
          (boot === null || boot === snapshot.bootId)
        ) {
          res.writeHead(304, {
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': origin,
          });
          res.end();
          return;
        }
        return send(200, snapshot);
      }
      if (req.method === 'POST') {
        if (url.pathname === pluginSettingPath) {
          const { key, value } = await readBody(req);
          if (!isPluginSettingKey(key))
            return send(400, { error: 'Invalid setting key' });
          const schema = runtime
            .snapshot()
            .plugins.find((plugin) => plugin.id === key.split('.')[0])
            ?.configuration?.[key];
          const normalized =
            schema && normalizePluginSettingValue(schema, value);
          if (normalized === undefined)
            return send(400, { error: 'Unknown setting or invalid value' });
          await runtime.updatePluginSetting(key, normalized);
          return send(200, { ok: true });
        }
        if (url.pathname === shortcutTriggerPath) {
          const key = url.searchParams.get('key') ?? '';
          if (!isShortcutKey(key))
            return send(400, { error: 'Invalid shortcut key' });
          const result = await runtime.triggerShortcut(key, 'app');
          return send(result.ok ? 200 : 409, result);
        }
        for (const { id } of runtime.snapshot().plugins) {
          for (const enabled of [true, false]) {
            if (req.url === entryPath(id, enabled))
              return send(200, await runtime.setEnabled(id, enabled));
          }
        }
      }
      send(404);
    } catch (error) {
      if (error instanceof RequestError) {
        if (error.status === 413) res.setHeader('Connection', 'close');
        return send(error.status, { error: error.message });
      }
      console.error(error);
      send(500, { error: 'Plugin operation failed' });
    }
  });
  async function shutdown() {
    unsubscribe?.();
    for (const peer of peers) peer.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
    await runtime.dispose();
  }

  try {
    // Seed from the runtime's committed state, then use only its published snapshots.
    // A new peer never reads from the live Loader during a mutation.
    committed = snapshotFrame(runtime.snapshot());
    unsubscribe = runtime.subscribe((snapshot) => {
      committed = snapshotFrame(snapshot);
      for (const peer of peers) peer.send(committed);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing loopback port');
    let closing: Promise<void> | undefined;
    return {
      connection: { endpoint: `http://127.0.0.1:${address.port}`, token },
      refreshPluginSettings: () => runtime.refreshPluginSettings(),
      refreshShortcutSettings: () => runtime.refreshShortcutSettings(),
      triggerShortcut: (key: string, scope: ShortcutScope = 'global') =>
        runtime.triggerShortcut(key, scope),
      close: () => (closing ??= shutdown()),
    };
  } catch (error) {
    await shutdown();
    throw error;
  }
}
