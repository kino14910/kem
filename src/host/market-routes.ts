import type { IncomingMessage, ServerResponse } from 'node:http';
import {
  isMarketId,
  isMarketVersion,
  normalizeMarketSource,
} from '../shared/market-index.ts';
import { MAX_LOCAL_ARCHIVE_BYTES } from '../shared/protocol.ts';
import type { createCatalog } from './market-catalog.ts';
import type { bootHost } from './runtime.ts';

const bodyLimit = 16 * 1024;

class MarketRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function readBytes(req: IncomingMessage, limit: number) {
  const tooLarge = () =>
    new MarketRequestError(413, `Request body exceeds ${limit / 1024} KiB`);
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  // Leave the socket open long enough to send 413 when a chunk crosses the limit.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) throw tooLarge();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function readBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const bytes = await readBytes(req, bodyLimit);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new MarketRequestError(400, 'Request body must be valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new MarketRequestError(400, 'Request body must be a JSON object');
  return body as Record<string, unknown>;
}

function requiredString(body: Record<string, unknown>, field: string) {
  const value = body[field];
  if (typeof value !== 'string' || !value.trim())
    throw new MarketRequestError(400, `${field} must be a non-empty string`);
  return value;
}

function sourceField(body: Record<string, unknown>) {
  try {
    return normalizeMarketSource(body.source);
  } catch {
    throw new MarketRequestError(
      400,
      'source must be an HTTPS market index URL without credentials, a query, or a fragment',
    );
  }
}

export function createMarketRoutes(
  catalog: Awaited<ReturnType<typeof createCatalog>>,
  runtime: Awaited<ReturnType<typeof bootHost>>,
  issuePath: (
    id: string,
    version: string,
    revision: string,
    entry: string,
  ) => string,
) {
  return async (
    req: IncomingMessage,
    res: ServerResponse,
    send: (code: number, body?: unknown) => void,
  ) => {
    let failure = 'Could not load market sources';
    let failureStatus = 500;
    try {
      switch (`${req.method} ${req.url}`) {
        case 'GET /api/market/sources':
          return send(200, { sources: await catalog.sources() });
        case 'POST /api/market/sources/add':
        case 'POST /api/market/sources/remove': {
          const source = sourceField(await readBody(req));
          if (req.url === '/api/market/sources/add') {
            failure = 'Could not add market source';
            await catalog.add(source);
          } else {
            failure = 'Could not remove market source';
            await catalog.remove(source);
          }
          return send(200, { sources: await catalog.sources() });
        }
        case 'POST /api/market/search': {
          const body = await readBody(req);
          const source = sourceField(body);
          const { query, page, refresh } = body;
          if (typeof query !== 'string' || query.length > 256)
            throw new MarketRequestError(
              400,
              'query must be a string of at most 256 characters',
            );
          if (
            typeof page !== 'number' ||
            !Number.isSafeInteger(page) ||
            page < 1
          )
            throw new MarketRequestError(
              400,
              'page must be a positive integer',
            );
          if (typeof refresh !== 'boolean')
            throw new MarketRequestError(400, 'refresh must be a boolean');

          failure = 'Could not search market source';
          failureStatus = 502;
          const installed = runtime.marketInstalled();
          const snapshot = await runtime.stableSnapshot();
          const enabled = new Map(
            snapshot.plugins.map((plugin) => [plugin.id, plugin.enabled]),
          );
          const result = await catalog.search(
            source,
            query,
            page,
            refresh,
            { installed, enabled: (id) => enabled.get(id) },
          );
          return send(200, { ...result, installed });
        }
        case 'POST /api/market/updates': {
          await readBody(req);
          failure = 'Could not check market updates';
          failureStatus = 502;
          return send(200, await catalog.updates(runtime.marketInstalled()));
        }
        case 'POST /api/client-entry':
        case 'POST /api/market/uninstall': {
          const { id, version, revision } = await readBody(req);
          if (
            !isMarketId(id) ||
            !isMarketVersion(version) ||
            id !== id.trim() ||
            version !== version.trim()
          )
            throw new MarketRequestError(
              400,
              'An exact market plugin ID and version are required',
            );
          if (req.url === '/api/client-entry') {
            if (
              typeof revision !== 'string' ||
              !/^[0-9a-f]{64}$/.test(revision)
            )
              throw new MarketRequestError(
                400,
                'revision must be a lowercase SHA-256 hex digest',
              );
            failure = 'Could not locate client entry';
            const plugin = (await runtime.stableSnapshot()).plugins.find(
              (row) => row.id === id,
            );
            const client = plugin?.client;
            if (
              plugin?.state !== 'active' ||
              !client ||
              client.version !== version ||
              client.revision !== revision
            )
              return send(404, { error: 'Client artifact unavailable' });
            return send(200, {
              path: issuePath(id, version, revision, client.entry),
            });
          }
          failure = 'Could not uninstall the market plugin';
          const snapshot = await runtime.uninstallMarket(id, version);
          return snapshot
            ? send(200, snapshot)
            : send(409, {
                error:
                  'Installed market version changed. Refresh and try again.',
              });
        }
        case 'POST /api/market/local': {
          const archive = await readBytes(req, MAX_LOCAL_ARCHIVE_BYTES);
          if (archive[0] !== 0x1f || archive[1] !== 0x8b)
            throw new MarketRequestError(400, '请选择有效的 .tgz 插件包');
          try {
            return send(200, await runtime.installLocal(archive));
          } catch (error) {
            if (error instanceof Error && !('cmd' in error))
              throw new MarketRequestError(400, error.message);
            throw new MarketRequestError(
              400,
              '无法离线安装，请检查插件包及其运行时依赖',
            );
          }
        }
        case 'POST /api/market/install': {
          const body = await readBody(req);
          const source = sourceField(body);
          const { id, version, apiVersion } = body;
          if (!isMarketId(id))
            throw new MarketRequestError(
              400,
              'id must be a valid market plugin ID',
            );
          if (!isMarketVersion(version))
            throw new MarketRequestError(
              400,
              'version must be an exact semantic version',
            );

          const name = requiredString(body, 'name');
          const registry = requiredString(body, 'registry');

          if (
            typeof apiVersion !== 'number' ||
            !Number.isSafeInteger(apiVersion) ||
            apiVersion < 1
          )
            throw new MarketRequestError(
              400,
              'apiVersion must be a positive integer',
            );

          failure = 'Could not resolve the market plugin';
          failureStatus = 502;
          const target = await catalog.resolve(source, id, version);
          if (
            target.id !== id ||
            target.version !== version ||
            target.name !== name ||
            target.registry !== registry ||
            target.apiVersion !== apiVersion
          ) {
            throw new MarketRequestError(
              409,
              'Market plugin confirmation does not match the catalog. Refresh and confirm again.',
            );
          }
          if (target.apiVersion !== 1)
            throw new MarketRequestError(
              400,
              'Market plugin requires an unsupported API version',
            );

          failure = 'Could not install the market plugin';
          failureStatus = 500;
          await runtime.installMarket(target);
          return send(200, { installed: await runtime.marketInstalled() });
        }
        default:
          return send(404);
      }
    } catch (error) {
      if (error instanceof MarketRequestError) {
        if (error.status === 413) res.setHeader('Connection', 'close');
        return send(error.status, { error: error.message });
      }
      return send(failureStatus, { error: failure });
    }
  };
}
