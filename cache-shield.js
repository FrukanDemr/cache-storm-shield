import { performance } from 'node:perf_hooks';

/**
 * In-memory cache with per-key singleflight and stale-while-revalidate.
 * `loader(key)` may return any JSON-serializable value.
 */
export class CacheShield {
  constructor({ ttlMs = 5000, staleMs = 25000, maxEntries = 1000, sampleLimit = 500 } = {}) {
    this.ttlMs = Math.max(1, Number(ttlMs) || 5000);
    this.staleMs = Math.max(0, Number(staleMs) || 0);
    this.maxEntries = Math.max(1, Number(maxEntries) || 1000);
    this.sampleLimit = Math.max(10, Number(sampleLimit) || 500);
    this.entries = new Map();
    this.inflight = new Map();
    this.latencySamples = [];
    this.originSamples = [];
    this.counters = {
      requests: 0,
      hits: 0,
      misses: 0,
      stale: 0,
      revalidations: 0,
      singleflightJoins: 0,
      originErrors: 0,
      evictions: 0
    };
  }

  async get(key, loader, options = {}) {
    const normalizedKey = String(key);
    const started = performance.now();
    this.counters.requests += 1;
    const now = Date.now();
    const entry = this.entries.get(normalizedKey);
    const ttlMs = Math.max(1, Number(options.ttlMs ?? this.ttlMs) || this.ttlMs);
    const staleMs = Math.max(0, Number(options.staleMs ?? this.staleMs) || 0);

    if (entry && now < entry.freshUntil) {
      this.entries.delete(normalizedKey);
      this.entries.set(normalizedKey, entry);
      this.counters.hits += 1;
      return this.#result(entry.value, 'HIT', entry, started);
    }

    if (entry && now < entry.staleUntil) {
      this.entries.delete(normalizedKey);
      this.entries.set(normalizedKey, entry);
      this.counters.stale += 1;
      if (!this.inflight.has(normalizedKey)) {
        this.counters.revalidations += 1;
        this.#refresh(normalizedKey, loader, ttlMs, staleMs).catch(() => {});
      }
      return this.#result(entry.value, 'STALE', entry, started);
    }

    if (entry) this.entries.delete(normalizedKey);
    this.counters.misses += 1;
    let promise = this.inflight.get(normalizedKey);
    let state = 'MISS';
    if (promise) {
      this.counters.singleflightJoins += 1;
      state = 'COALESCED';
    } else {
      promise = this.#loadAndStore(normalizedKey, loader, ttlMs, staleMs);
    }

    try {
      const loaded = await promise;
      return this.#result(loaded.value, state, loaded, started);
    } catch (error) {
      this.#recordLatency(started);
      throw error;
    }
  }

  async #refresh(key, loader, ttlMs, staleMs) {
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const promise = this.#loadAndStore(key, loader, ttlMs, staleMs);
    return promise;
  }

  async #loadAndStore(key, loader, ttlMs, staleMs) {
    const started = performance.now();
    const promise = (async () => {
      try {
        const value = await Promise.resolve().then(() => loader(key));
        const now = Date.now();
        const entry = {
          value,
          storedAt: now,
          freshUntil: now + ttlMs,
          staleUntil: now + ttlMs + staleMs
        };
        this.entries.set(key, entry);
        this.#evictIfNeeded();
        this.#recordOrigin(performance.now() - started);
        return entry;
      } catch (error) {
        this.counters.originErrors += 1;
        this.#recordOrigin(performance.now() - started);
        throw error;
      } finally {
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, promise);
    return promise;
  }

  #evictIfNeeded() {
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      this.entries.delete(oldestKey);
      this.counters.evictions += 1;
    }
  }

  #recordLatency(started) {
    this.latencySamples.push(performance.now() - started);
    if (this.latencySamples.length > this.sampleLimit) this.latencySamples.shift();
  }

  #recordOrigin(value) {
    this.originSamples.push(value);
    if (this.originSamples.length > this.sampleLimit) this.originSamples.shift();
  }

  #result(value, state, entry, started) {
    const elapsedMs = performance.now() - started;
    this.#recordLatency(started);
    return {
      value,
      state,
      ageMs: Math.max(0, Date.now() - entry.storedAt),
      elapsedMs: Number(elapsedMs.toFixed(2)),
      storedAt: entry.storedAt
    };
  }

  getMetrics() {
    const latencies = [...this.latencySamples].sort((a, b) => a - b);
    const originLatencies = [...this.originSamples].sort((a, b) => a - b);
    const percentile = (samples, p) => samples.length
      ? Number(samples[Math.min(samples.length - 1, Math.ceil(samples.length * p) - 1)].toFixed(2))
      : 0;
    const c = this.counters;
    return {
      ...c,
      entries: this.entries.size,
      inflight: this.inflight.size,
      hitRate: c.requests ? Number((c.hits / c.requests * 100).toFixed(1)) : 0,
      staleRate: c.requests ? Number((c.stale / c.requests * 100).toFixed(1)) : 0,
      latency: {
        p50: percentile(latencies, 0.50),
        p95: percentile(latencies, 0.95),
        p99: percentile(latencies, 0.99),
        latest: latencies.length ? Number(this.latencySamples.at(-1).toFixed(2)) : 0,
        history: this.latencySamples.map(value => Number(value.toFixed(2)))
      },
      originLatency: {
        p50: percentile(originLatencies, 0.50),
        p95: percentile(originLatencies, 0.95)
      },
      capturedSamples: latencies.length
    };
  }

  getEntries() {
    const now = Date.now();
    return [...this.entries.entries()].reverse().map(([key, entry]) => ({
      key,
      ageMs: Math.max(0, now - entry.storedAt),
      freshForMs: Math.max(0, entry.freshUntil - now),
      staleForMs: Math.max(0, entry.staleUntil - now),
      state: now < entry.freshUntil ? 'FRESH' : now < entry.staleUntil ? 'STALE' : 'EXPIRED',
      bytes: Buffer.byteLength(JSON.stringify(entry.value ?? null))
    }));
  }

  clear(key) {
    if (key === undefined) {
      const count = this.entries.size;
      this.entries.clear();
      return count;
    }
    return this.entries.delete(String(key)) ? 1 : 0;
  }

  resetMetrics() {
    for (const key of Object.keys(this.counters)) this.counters[key] = 0;
    this.latencySamples.length = 0;
    this.originSamples.length = 0;
  }
}
