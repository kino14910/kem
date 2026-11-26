import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startGateway } from '../src/host/gateway.ts';
import { entryPath, eventsPath, snapshotPath } from '../src/shared/protocol.ts';

async function profile(t) {
  const directory = await mkdtemp(join(tmpdir(), 'kem-sync-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return join(directory, 'profile.json');
}

function parseFrame(frame) {
  let name = 'message';
  let data = '';
  for (const line of frame.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) name = line.slice(6).trim();
    else if (line.startsWith('data:')) data += line.slice(5).trim();
  }
  return data ? { name, data: JSON.parse(data) } : undefined;
}

async function openEvents(endpoint, token, signal) {
  const response = await fetch(endpoint + eventsPath, {
    signal,
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  async function next() {
    while (true) {
      const index = buffer.indexOf('\n\n');
      if (index >= 0) {
        const frame = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const event = parseFrame(frame);
        if (event) return event;
        continue;
      }
      const { value, done } = await reader.read();
      if (done) throw new Error('Event stream ended');
      buffer += decoder.decode(value, { stream: true });
    }
  }
  return { next, reader };
}

test('snapshot revision advances and since returns 304', async (t) => {
  const gateway = await startGateway('null', await profile(t));
  t.after(() => gateway.close());
  const { endpoint, token } = gateway.connection;
  const headers = { authorization: `Bearer ${token}` };

  const firstResponse = await fetch(endpoint + snapshotPath, { headers });
  assert.equal(firstResponse.status, 200);
  const first = await firstResponse.json();
  assert.equal(typeof first.bootId, 'string');
  assert.equal(first.revision, 1);

  const unchanged = await fetch(
    endpoint + snapshotPath + `?since=${first.revision}`,
    { headers },
  );
  assert.equal(unchanged.status, 304);
  await unchanged.arrayBuffer();

  const sameBoot = await fetch(
    endpoint + snapshotPath + `?since=${first.revision}&boot=${first.bootId}`,
    { headers },
  );
  assert.equal(sameBoot.status, 304);
  await sameBoot.arrayBuffer();

  const otherBoot = await fetch(
    endpoint + snapshotPath + `?since=${first.revision}&boot=other`,
    { headers },
  );
  assert.equal(otherBoot.status, 200);
  await otherBoot.arrayBuffer();

  const toggledResponse = await fetch(endpoint + entryPath('clock', false), {
    method: 'POST',
    headers,
  });
  assert.equal(toggledResponse.status, 200);
  const toggled = await toggledResponse.json();
  assert.ok(toggled.revision > first.revision);

  const changed = await (
    await fetch(endpoint + snapshotPath + `?since=${first.revision}`, {
      headers,
    })
  ).json();
  assert.equal(changed.bootId, first.bootId);
  assert.equal(changed.revision, toggled.revision);
  assert.equal(changed.report, null);

  assert.equal(
    (
      await fetch(endpoint + snapshotPath + '?since=invalid', {
        headers,
      })
    ).status,
    400,
  );
  assert.equal((await fetch(endpoint + eventsPath)).status, 401);
});

test('each event peer receives changes until it disconnects', async (t) => {
  const gateway = await startGateway('null', await profile(t));
  t.after(() => gateway.close());
  const { endpoint, token } = gateway.connection;
  const headers = { authorization: `Bearer ${token}` };
  const first = await (
    await fetch(endpoint + snapshotPath, { headers })
  ).json();

  const controllerA = new AbortController();
  const controllerB = new AbortController();
  t.after(() => {
    controllerA.abort();
    controllerB.abort();
  });
  const a = await openEvents(endpoint, token, controllerA.signal);
  const b = await openEvents(endpoint, token, controllerB.signal);
  const readyA = await a.next();
  const readyB = await b.next();
  assert.equal(readyA.name, 'ready');
  assert.equal(readyB.name, 'ready');
  assert.equal(readyA.data.bootId, first.bootId);
  assert.equal(readyB.data.bootId, first.bootId);
  assert.equal(readyA.data.revision, first.revision);
  assert.equal(readyB.data.revision, first.revision);
  assert.notEqual(readyA.data.peer, readyB.data.peer);

  controllerB.abort();
  await new Promise((resolve) => setTimeout(resolve, 50));

  const response = await fetch(endpoint + entryPath('clock', false), {
    method: 'POST',
    headers,
  });
  assert.equal(response.status, 200);
  const toggled = await response.json();
  const changeA = await a.next();
  assert.equal(changeA.name, 'change');
  assert.equal(changeA.data.revision, toggled.revision);
  assert.deepEqual(changeA.data.ids, ['clock']);
});
