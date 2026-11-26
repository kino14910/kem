import type { BundledPlugin } from '../sdk/manifest.ts';
import { createServer, type ServerResponse } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  clientBundlePath,
  entryPath,
  eventsPath,
  snapshotPath,
} from '../shared/protocol.ts';
import { createCatalog } from './market-catalog.ts';
import { createMarketRoutes } from './market-routes.ts';
import { bootHost } from './runtime.ts';

interface Peer {
  id: string;
  res: ServerResponse;
  timer: NodeJS.Timeout;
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
) {
  const catalog = createCatalog(profileFile);
  const runtime = await bootHost(profileFile, bundled);
  const market = createMarketRoutes(catalog, runtime);
  const token = randomBytes(32).toString('hex');
  const peers = new Set<Peer>();
  const unsubscribe = runtime.subscribe((change) => {
    for (const peer of peers) writeEvent(peer, 'change', change);
  });

  function writeEvent(peer: Peer, name: string, data: unknown) {
    if (peer.res.writableEnded || peer.res.destroyed) return;
    try {
      peer.res.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      // The response close handler removes the peer.
    }
  }

  function streamRuntime(res: ServerResponse) {
    const id = randomUUID();
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-KEM-Peer': id,
      'Access-Control-Allow-Origin': origin,
    });
    res.flushHeaders();
    res.on('error', () => {});
    const timer = setInterval(() => {
      if (res.writableEnded || res.destroyed) return;
      try {
        res.write(': keepalive\n\n');
      } catch {
        // The response close handler removes the peer.
      }
    }, 20_000);
    timer.unref();
    const peer = { id, res, timer };
    peers.add(peer);
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(timer);
      peers.delete(peer);
    };
    res.once('close', cleanup);
    res.once('error', cleanup);
    writeEvent(peer, 'ready', {
      peer: id,
      bootId: runtime.bootId(),
      revision: runtime.revision(),
    });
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
    if (req.headers.origin !== undefined && req.headers.origin !== origin)
      return send(403);
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader(
      'Access-Control-Allow-Headers',
      'Authorization, Content-Type',
    );
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') return send(204);
    if (req.headers.authorization !== `Bearer ${token}`) return send(401);
    if (req.url === clientBundlePath || req.url?.startsWith('/api/market/'))
      return market(req, res, send);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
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
        for (const { id } of runtime.snapshot().plugins) {
          for (const enabled of [true, false]) {
            if (req.url === entryPath(id, enabled))
              return send(200, await runtime.setEnabled(id, enabled));
          }
        }
      }
      send(404);
    } catch (error) {
      console.error(error);
      send(500, { error: 'Plugin operation failed' });
    }
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('Missing loopback port');
    return {
      connection: { endpoint: `http://127.0.0.1:${address.port}`, token },
      async close() {
        unsubscribe();
        for (const peer of peers) {
          clearInterval(peer.timer);
          if (!peer.res.writableEnded) peer.res.end();
        }
        peers.clear();
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        await runtime.dispose();
      },
    };
  } catch (error) {
    unsubscribe();
    await runtime.dispose();
    throw error;
  }
}
