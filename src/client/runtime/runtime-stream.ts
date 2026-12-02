import {
  eventsPath,
  type Connection,
  type RuntimeSnapshot,
} from '../../shared/protocol.ts';

const initialDelay = 1_000;
const maxDelay = 30_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSnapshot(value: unknown): value is RuntimeSnapshot {
  return (
    isRecord(value) &&
    typeof value.bootId === 'string' &&
    value.bootId.length > 0 &&
    typeof value.revision === 'number' &&
    Number.isSafeInteger(value.revision) &&
    value.revision >= 0 &&
    Array.isArray(value.plugins) &&
    isRecord(value.clientGraph) &&
    Array.isArray(value.clientGraph.entries) &&
    Array.isArray(value.clientGraph.blocked)
  );
}

function parseSnapshot(data: string) {
  try {
    const snapshot: unknown = JSON.parse(data);
    if (isSnapshot(snapshot)) return snapshot;
  } catch {
    // Ignore malformed frames without handing them to the runtime.
  }
}

async function* readSnapshots(
  body: ReadableStream<Uint8Array>,
  signal: AbortSignal,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const lineEnd = /\r\n?|\n/g;
  let fragment = '';
  let skipLF = false;
  let event = '';
  let data: string[] = [];
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = decoder.decode(value, { stream: true });
      if (!text) continue;
      const chunk: string =
        fragment + (skipLF && text.startsWith('\n') ? text.slice(1) : text);
      // A CR at the end of one chunk can be followed by an LF in the next.
      skipLF = chunk.endsWith('\r');
      let start = 0;
      let match: RegExpExecArray | null;
      while (!signal.aborted && (match = lineEnd.exec(chunk))) {
        const line = chunk.slice(start, match.index);
        start = lineEnd.lastIndex;
        if (line === '') {
          const snapshot =
            event === 'snapshot' && data.length
              ? parseSnapshot(data.join('\n'))
              : undefined;
          event = '';
          data = [];
          if (snapshot) yield snapshot;
          continue;
        }
        const colon = line.indexOf(':');
        const field = colon < 0 ? line : line.slice(0, colon);
        let value = colon < 0 ? '' : line.slice(colon + 1);
        if (value.startsWith(' ')) value = value.slice(1);
        if (field === 'event') event = value;
        else if (field === 'data') data.push(value);
      }
      fragment = chunk.slice(start);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function retryAfter(delay: number, signal: AbortSignal) {
  if (signal.aborted) return;
  return new Promise<void>((resolve) => {
    const timer = setTimeout(finish, delay);
    signal.addEventListener('abort', finish, { once: true });
    function finish() {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    }
  });
}

/** Follow complete snapshots without replaying a cursor or fetching after a frame. */
export async function followRuntimeSnapshots(
  connect: () => Promise<Connection>,
  signal: AbortSignal,
  apply: (snapshot: RuntimeSnapshot) => Promise<unknown>,
): Promise<void> {
  let delay = initialDelay;
  while (!signal.aborted) {
    try {
      const { endpoint, token } = await connect();
      signal.throwIfAborted();
      const response = await fetch(endpoint + eventsPath, {
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        },
      });
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => {});
        throw new Error(`Host event stream HTTP ${response.status}`);
      }
      for await (const snapshot of readSnapshots(response.body, signal)) {
        if (signal.aborted) break;
        await apply(snapshot);
        delay = initialDelay;
      }
    } catch (error) {
      if (signal.aborted) return;
      console.warn('Runtime event stream disconnected', error);
    }
    await retryAfter(delay, signal);
    delay = Math.min(delay * 2, maxDelay);
  }
}
