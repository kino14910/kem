import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveMarketAddress } from '../src/client/features/marketplace/market.ts';

test('repository shorthand and repository homepages resolve to the same Pages index', () => {
  for (const input of [
    ' Team-42/Kem-Plugins ',
    'https://github.com/Team-42/Kem-Plugins/',
  ]) {
    assert.equal(
      resolveMarketAddress(input),
      'https://team-42.github.io/Kem-Plugins/index.json',
    );
  }
  assert.equal(
    resolveMarketAddress('Team-42/team-42.github.io'),
    'https://team-42.github.io/index.json',
  );
});

test('explicit market URLs retain their path and still require credential-free HTTPS', () => {
  const url = 'https://plugins.example.com/custom/v1.json';
  assert.equal(resolveMarketAddress(url), url);
  for (const input of [
    'owner/../',
    'owner/repo#tag',
    'owner/repo/subdir',
    'http://github.com/owner/repo',
    'https://user@github.com/owner/repo',
  ]) {
    assert.throws(() => resolveMarketAddress(input), /Invalid market source/);
  }
});
