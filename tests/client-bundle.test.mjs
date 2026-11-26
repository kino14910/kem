import assert from 'node:assert/strict';
import test from 'node:test';
import { clientGrants } from '../src/host/client-grants.ts';

const rev = 'f'.repeat(64);
test('native relative imports resolve siblings inside one per-Host revision grant', () => {
  const grants = clientGrants();
  const path = grants.issue('player', '1.0.0', rev, 'sub/entry.mjs');
  const sibling = new URL(
    '../assets/封 面.svg?cache=1',
    'http://localhost' + path,
  );
  assert.deepEqual(grants.parse(sibling.pathname + sibling.search), {
    id: 'player',
    version: '1.0.0',
    revision: rev,
    path: 'assets/封 面.svg',
  });
  assert.equal(clientGrants().parse(path), undefined);
  for (const changed of [
    path.replace('player', 'other'),
    path.replace(rev, 'e'.repeat(64)),
    path.replace('1.0.0', '2.0.0'),
    path.replace('entry.mjs', '%2fprivate.js'),
    path.replace('entry.mjs', '..'),
    path.replace('entry.mjs', '%'),
  ])
    assert.equal(grants.parse(changed), undefined);
});
