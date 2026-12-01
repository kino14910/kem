import type { IncomingMessage } from 'node:http';

const bodyLimit = 16 * 1024;

export class RequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export async function readBytes(req: IncomingMessage, limit: number) {
  const tooLarge = () =>
    new RequestError(413, `Request body exceeds ${limit / 1024} KiB`);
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

export async function readBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const bytes = await readBytes(req, bodyLimit);
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new RequestError(400, 'Request body must be valid JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new RequestError(400, 'Request body must be a JSON object');
  return body as Record<string, unknown>;
}
