import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { clientResourcePrefix } from '../shared/protocol.ts';
import { isMarketId, isMarketVersion } from '../shared/market-index.ts';

/** Stateless read-only capability scoped to (this Host, package, version, tree digest).
 * The API Bearer never appears in a browser module URL, referer or stack trace. */
export function clientGrants() {
  const key = randomBytes(32);
  const sign = (id: string, version: string, revision: string) =>
    createHmac('sha256', key)
      .update(JSON.stringify([id, version, revision]))
      .digest('base64url');
  return {
    issue(id: string, version: string, revision: string, entry: string) {
      return (
        clientResourcePrefix +
        [
          id,
          version,
          revision,
          sign(id, version, revision),
          ...entry.split('/'),
        ]
          .map(encodeURIComponent)
          .join('/')
      );
    },
    parse(raw: string) {
      if (!raw.startsWith(clientResourcePrefix)) return;
      // Parse before URL normalization: encoded separators are never artifact segments.
      const parts = raw
        .split('?', 1)[0]
        .slice(clientResourcePrefix.length)
        .split('/');
      let decoded: string[];
      try {
        decoded = parts.map(decodeURIComponent);
      } catch {
        return;
      }
      const [id, version, revision, grant, ...segments] = decoded;
      if (
        !isMarketId(id) ||
        !isMarketVersion(version) ||
        !/^[a-f0-9]{64}$/.test(revision) ||
        !/^[A-Za-z0-9_-]{43}$/.test(grant) ||
        !segments.length ||
        segments.some(
          (x) => !x || x === '.' || x === '..' || /[\\/\p{Cc}]/u.test(x),
        )
      )
        return;
      if (
        !timingSafeEqual(
          Buffer.from(sign(id, version, revision)),
          Buffer.from(grant),
        )
      )
        return;
      return { id, version, revision, path: segments.join('/') };
    },
  };
}
