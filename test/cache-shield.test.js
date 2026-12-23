import test from 'node:test';
import assert from 'node:assert/strict';
import { CacheShield } from '../cache-shield.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

 test('coalesces concurrent cold requests into one loader call', async () => {
  const cache = new CacheShield({ ttlMs: 1000, staleMs: 1000 });
  let calls = 0;
  const loader = async key => { calls += 1; await wait(35); return { key, value: 'loaded' }; };
  const results = await Promise.all(Array.from({ length: 32 }, () => cache.get('catalog/item-7', loader)));
  assert.equal(calls, 1);
  assert.equal(results.filter(result => result.state === 'MISS').length, 1);
  assert.equal(results.filter(result => result.state === 'COALESCED').length, 31);
  assert.equal(cache.getMetrics().singleflightJoins, 31);
  assert.ok(results.every(result => result.value.value === 'loaded'));
});

test('fresh values are served without calling the loader again', async () => {
  const cache = new CacheShield({ ttlMs: 1000 });
  let calls = 0;
  const loader = async () => ({ sequence: ++calls });
  const first = await cache.get('feature-flags', loader);
  const second = await cache.get('feature-flags', loader);
  assert.equal(first.state, 'MISS');
  assert.equal(second.state, 'HIT');
  assert.equal(second.value.sequence, 1);
  assert.equal(calls, 1);
  assert.equal(cache.getMetrics().hits, 1);
});

test('stale values return immediately while one background refresh updates the entry', async () => {
  const cache = new CacheShield({ ttlMs: 25, staleMs: 600 });
  let calls = 0;
  const loader = async () => { calls += 1; await wait(70); return { revision: calls }; };
  const first = await cache.get('pricing', loader);
  await wait(38);
  const start = performance.now();
  const stale = await cache.get('pricing', loader);
  const responseMs = performance.now() - start;
  assert.equal(first.value.revision, 1);
  assert.equal(stale.state, 'STALE');
  assert.equal(stale.value.revision, 1);
  assert.ok(responseMs < 45, `stale response took ${responseMs.toFixed(1)} ms`);
  for (let i = 0; i < 30 && cache.inflight.size; i += 1) await wait(10);
  const next = await cache.get('pricing', loader);
  assert.equal(next.state, 'HIT');
  assert.equal(next.value.revision, 2);
  assert.equal(calls, 2);
  assert.equal(cache.getMetrics().revalidations, 1);
});

test('a synchronously throwing loader releases its singleflight slot', async () => {
  const cache = new CacheShield();
  await assert.rejects(cache.get('bad', () => { throw new Error('origin down'); }), /origin down/);
  assert.equal(cache.getMetrics().inflight, 0);
  const recovered = await cache.get('bad', async () => 'recovered');
  assert.equal(recovered.value, 'recovered');
  assert.equal(cache.getMetrics().originErrors, 1);
});

test('evicts the least-recently-used entry after reaching maxEntries', async () => {
  const cache = new CacheShield({ ttlMs: 1000, maxEntries: 2 });
  const loader = async key => key;
  await cache.get('a', loader);
  await cache.get('b', loader);
  await cache.get('a', loader); // refresh recency for a
  await cache.get('c', loader);
  assert.deepEqual(cache.getEntries().map(entry => entry.key), ['c', 'a']);
  assert.equal(cache.getMetrics().evictions, 1);
});
