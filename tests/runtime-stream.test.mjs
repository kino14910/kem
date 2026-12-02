import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { setImmediate, setTimeout } from 'node:timers/promises';
import { followRuntimeSnapshots } from '../src/client/runtime/runtime-stream.ts';
import { eventsPath } from '../src/shared/protocol.ts';

function snapshot(bootId, revision) {
  return {
    bootId,
    revision,
    plugins: [],
    clientGraph: { entries: [], blocked: [] },
    report: null,
  };
}

function frame(value) {
  return `event: snapshot\ndata: ${JSON.stringify(value)}\n\n`;
}

test(
  'follows snapshots in order and reconnects without fetching state separately',
  { timeout: 10_000 },
  async (t) => {
    const opening = snapshot('original-世', 8);
    const update = snapshot(opening.bootId, 9);
    const replacement = snapshot('restarted', 1);
    const requests = [];
    const peerClosed = Promise.withResolvers();
    const server = createServer(async (req, res) => {
      requests.push([req.url, req.headers.authorization, req.headers.accept]);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      if (requests.length === 1) {
        const encoded = Buffer.from(
          `: keepalive\r\n\r\nevent: snapshot\r\ndata: {\r\ndata: ${JSON.stringify(opening).slice(1)}\r\n\r\n`,
        );
        const split = encoded.indexOf('世') + 1;
        res.write(encoded.subarray(0, 14)); // Between the CR and LF of a blank line.
        await setTimeout(10);
        res.write(encoded.subarray(14, split)); // In the middle of a UTF-8 character.
        await setTimeout(10);
        res.write(encoded.subarray(split));
        res.end(
          'event: change\ndata: {"revision":9}\n\n' +
            'event: snapshot\ndata: {\n\n' +
            frame({ ...update, clientGraph: {} }) +
            frame({ ...update, revision: '9' }) +
            frame(update) +
            frame(snapshot(opening.bootId, 10)).slice(0, -1),
        );
        return;
      }
      res.on('close', peerClosed.resolve);
      res.write(frame(replacement));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const controller = new AbortController();
    const allowApply = Promise.withResolvers();
    t.after(() => {
      controller.abort();
      allowApply.resolve();
      server.close();
      server.closeAllConnections();
    });

    const received = [];
    const openingSeen = Promise.withResolvers();
    const replacementSeen = Promise.withResolvers();
    let connects = 0;
    const following = followRuntimeSnapshots(
      async () => ({
        endpoint: `http://127.0.0.1:${server.address().port}`,
        token: `token-${++connects}`,
      }),
      controller.signal,
      async (value) => {
        received.push(value);
        if (received.length === 1) {
          openingSeen.resolve();
          await allowApply.promise;
        }
        if (value.bootId === replacement.bootId) replacementSeen.resolve();
      },
    );
    await openingSeen.promise;
    await setImmediate();
    assert.deepEqual(received, [opening]);
    allowApply.resolve();
    await replacementSeen.promise;
    controller.abort();
    await following;
    await peerClosed.promise;
    assert.deepEqual(received, [opening, update, replacement]);
    assert.deepEqual(requests, [
      [eventsPath, 'Bearer token-1', 'text/event-stream'],
      [eventsPath, 'Bearer token-2', 'text/event-stream'],
    ]);
  },
);

test('aborting during reconnect backoff stops without waiting for a retry', async (t) => {
  const controller = new AbortController();
  let connects = 0;
  t.mock.method(globalThis, 'fetch', async () => new Response(''));
  const following = followRuntimeSnapshots(
    async () => ({ endpoint: 'http://localhost', token: String(++connects) }),
    controller.signal,
    async () => assert.fail('an empty stream must not apply anything'),
  );
  await setImmediate();
  controller.abort();
  const timeout = new AbortController();
  try {
    await Promise.race([
      following,
      setTimeout(500, undefined, { signal: timeout.signal }).then(() =>
        assert.fail('follower did not stop during backoff'),
      ),
    ]);
  } finally {
    timeout.abort();
  }
  assert.equal(connects, 1);
});
