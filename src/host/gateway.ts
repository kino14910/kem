import type { BundledPlugin } from '../sdk/manifest.ts';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { entryPath, snapshotPath } from '../shared/protocol.ts';
import { createCatalog } from './market-catalog.ts';
import { createMarketRoutes } from './market-routes.ts';
import { bootHost } from './runtime.ts';

export async function startGateway(
  origin: string,
  profileFile?: string,
  bundled?: Record<string, BundledPlugin>,
) {
  const catalog = createCatalog(profileFile);
  const runtime = await bootHost(profileFile, bundled);
  const market = createMarketRoutes(catalog, runtime);
  const token = randomBytes(32).toString('hex');
  const server = createServer(async (req, res) => {
    const send = (code: number, body?: unknown) => {
      res.writeHead(code, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
      });
      res.end(JSON.stringify(body));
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
    if (req.url?.startsWith('/api/market/')) return market(req, res, send);
    try {
      if (req.method === 'GET' && req.url === snapshotPath)
        return send(200, await runtime.stableSnapshot());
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
        await new Promise<void>((resolve) => {
          server.close(() => resolve());
          server.closeAllConnections();
        });
        await runtime.dispose();
      },
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
