import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const workspace = await realpath(fileURLToPath(new URL('..', import.meta.url)));
const [player] = process.argv.slice(2);
const cache = join(workspace, 'node_modules', '.cache');
await mkdir(cache, { recursive: true });
assert.equal(await realpath(cache), cache);
const profile = await mkdtemp(join(cache, 'market-window-smoke-'));
const root = join(profile, 'market-packages');
const directory = 'install-' + randomUUID();
const install = join(root, directory);
const version = '1.0.0';
const id = player ? 'local-player' : 'window-smoke';
const name = player ? 'kem-local-player' : 'kem-window-smoke';
const entry = player ? 'player.html' : 'smoke.html';
const packageDir = join(install, 'node_modules', name);
const registry = 'https://registry.example.test/';
await mkdir(packageDir, { recursive: true });
async function json(path, value) {
  await writeFile(path, JSON.stringify(value, null, 2));
}
await json(join(profile, 'profile.json'), { [id]: true });
await json(join(root, 'inventory.json'), [
  { id, name, version, registry, apiVersion: 1, directory },
]);
await json(join(install, 'package-lock.json'), {
  lockfileVersion: 3,
  packages: {
    '': { dependencies: { [name]: version } },
    ['node_modules/' + name]: {
      version,
      resolved: registry + name + '.tgz',
      integrity: 'sha512-fixture',
    },
  },
});
await json(join(packageDir, 'package.json'), {
  name,
  version,
  kem: {
    id,
    apiVersion: 1,
    host: './host.mjs',
    client: {
      entry: './' + entry,
      label: player ? '本地播放器' : 'Market window smoke',
    },
  },
});
await writeFile(join(packageDir, 'host.mjs'), 'export default () => {};');
const fixture = `<!doctype html><h1>Market window smoke</h1>
<p id="state">Waiting for channel</p><p id="count"></p><p id="action"></p>
<button id="show">Show desktop caption</button><button id="hide">Hide desktop caption</button>
<script>
  const state = document.querySelector('#state');
  const count = document.querySelector('#count');
  const action = document.querySelector('#action');
  let ticks = 0;
  setInterval(() => count.textContent = String(++ticks), 100);
  addEventListener('message', (event) => {
    if (event.source !== parent || event.data?.type !== 'kem:init' || !event.ports[0]) return;
    const port = event.ports[0];
    state.textContent = 'Channel ready';
    port.onmessage = ({data}) => {
      if (data?.type === 'action') action.textContent = data.id;
    };
    port.postMessage({type:'menu', items:[{id:'ping',label:'Market smoke ping'}]});
    document.querySelector('#show').onclick = () => port.postMessage({type:'caption', text:'Market window caption'});
    document.querySelector('#hide').onclick = () => port.postMessage({type:'caption', text:null});
  });
</script>`;
await writeFile(
  join(packageDir, entry),
  player ? await readFile(player) : fixture,
);
console.log(`pnpm start -- --user-data-dir="${profile}"`);
