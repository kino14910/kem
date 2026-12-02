import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));
const key = 'ipc-settings.volume';

test(
  'Host waits for matching plugin-setting ACKs and reports IPC failures',
  { timeout: 30_000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), 'kem-settings-ipc-'));
    const children = [];
    t.after(async () => {
      for (const { child, exited } of children) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        await exited;
        child.stdout.destroy();
        child.stderr.destroy();
      }
      await rm(directory, { recursive: true, force: true });
    });
    const outDir = join(directory, 'build');
    await build({
      root,
      configFile: join(root, 'vite.host.config.mts'),
      build: { outDir },
      logLevel: 'silent',
    });
    const dev = join(directory, 'plugin');
    await mkdir(dev);
    await writeFile(
      join(dev, 'package.json'),
      JSON.stringify({
        name: 'kem-settings-ipc-fixture',
        version: '1.0.0',
        kem: {
          manifest: './manifest.json',
          configuration: './config.json',
        },
      }),
    );
    await writeFile(
      join(dev, 'manifest.json'),
      JSON.stringify({
        id: 'ipc-settings',
        apiVersion: 1,
        host: './host.mjs',
      }),
    );
    await writeFile(
      join(dev, 'config.json'),
      JSON.stringify({ [key]: { type: 'number', default: 0 } }),
    );
    await writeFile(
      join(dev, 'host.mjs'),
      `export default {
    inject: ['configuration'],
    async apply(ctx) {
      const service = ctx.configuration;
      const changes = [];
      service.onChange(({ value }) => changes.push(value));
      const results = [];
      for (const value of (process.send ? [1, 2, 3] : [1])) {
        try {
          await service.update('${key}', value);
          results.push({ value: service.get('${key}') });
        } catch (error) {
          results.push({ value: service.get('${key}'), error: error.message });
        }
      }
      console.log('SETTINGS_RESULT ' + JSON.stringify({ changes, results }));
    },
  };`,
    );
    const env = { ...process.env, KEM_DEV_PLUGIN: dev };
    const host = join(outDir, 'host.mjs');
    const args = ['null', join(directory, 'profile.json')];
    async function resultFrom(child) {
      children.push({ child, exited: once(child, 'exit') });
      const output = createInterface({ input: child.stdout });
      let errors = '';
      child.stderr.on('data', (chunk) => {
        errors += chunk;
      });
      for await (const line of output) {
        if (line.startsWith('SETTINGS_RESULT '))
          return JSON.parse(line.slice('SETTINGS_RESULT '.length));
      }
      throw new Error('No settings result from Host: ' + errors);
    }
    const connected = fork(host, args, { execArgv: [], env, silent: true });
    const received = [];
    connected.on('message', (message) => {
      if (message.type !== 'plugin-setting') return;
      received.push(message);
      const { requestId, value } = message;
      if (value === 1)
        connected.send({ type: 'plugin-setting:ack', requestId });
      if (value === 2)
        connected.send({
          type: 'plugin-setting:ack',
          requestId,
          error: 'disk denied',
        });
      if (value === 3) {
        connected.send({ type: 'shortcuts:ack', requestId });
        connected.send({
          type: 'plugin-setting:ack',
          requestId: requestId + 1,
        });
      }
    });
    const connectedResult = resultFrom(connected);
    const standalone = spawn(process.execPath, [host, ...args], { env });
    const interrupted = fork(host, args, { execArgv: [], env, silent: true });
    interrupted.on('message', (message) => {
      if (message.type === 'plugin-setting') interrupted.disconnect();
    });
    const [acked, withoutIpc, disconnected] = await Promise.all([
      connectedResult,
      resultFrom(standalone),
      resultFrom(interrupted),
    ]);
    assert.deepEqual(
      received.map((item) => item.key),
      [key, key, key],
    );
    assert.equal(new Set(received.map((item) => item.requestId)).size, 3);
    assert.deepEqual(acked, {
      changes: [1],
      results: [
        { value: 1 },
        { value: 1, error: 'disk denied' },
        { value: 1, error: '等待主进程响应超时' },
      ],
    });
    assert.deepEqual(withoutIpc, {
      changes: [],
      results: [{ value: 0, error: '主进程 IPC 不可用' }],
    });
    assert.deepEqual(disconnected, {
      changes: [],
      results: [
        { value: 0, error: '主进程 IPC 已断开' },
        { value: 0, error: '主进程 IPC 不可用' },
        { value: 0, error: '主进程 IPC 不可用' },
      ],
    });
  },
);
