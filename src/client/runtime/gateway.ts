import type { Connection } from '../../shared/protocol.ts';

/** A single Host gateway call, bound to one connection and abort scope. */
export type GatewayRequest = <T>(
  path: string,
  method?: string,
  body?: object,
) => Promise<T>;

/** Encode a gateway payload; a Blob body passes through untouched. */
export function encodeGatewayBody(body?: object) {
  if (body === undefined) return {};
  if (body instanceof Blob) {
    return { headers: { 'Content-Type': 'application/octet-stream' }, body };
  }
  return {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
}

/** Authenticated gateway transport. Every window owns one connection scope, so
 * the bootstrap and the feature API clients share a single implementation. */
export function createGatewayRequest(
  connect: () => Promise<Connection>,
  signal: AbortSignal,
): GatewayRequest {
  return async function request<T>(
    path: string,
    method = 'GET',
    body?: object,
  ): Promise<T> {
    const { endpoint, token } = await connect();
    const encoded = encodeGatewayBody(body);
    const response = await fetch(endpoint + path, {
      method,
      signal,
      headers: {
        Authorization: `Bearer ${token}`,
        ...encoded.headers,
      },
      body: encoded.body,
    });
    if (!response.ok) {
      const failure = await response.json().catch(() => null);
      throw new Error(
        typeof failure?.error === 'string'
          ? failure.error
          : `Host HTTP ${response.status}`,
      );
    }
    const data: T = await response.json();
    signal.throwIfAborted();
    return data;
  };
}
