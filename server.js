import http from 'node:http';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { CacheShield } from './cache-shield.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8080);
const ttlMs = Number(process.env.CACHE_TTL_MS || 5000);
const staleMs = Number(process.env.CACHE_STALE_MS || 25000);
const maxEntries = Number(process.env.CACHE_MAX_ENTRIES || 1000);
const upstreamBase = process.env.UPSTREAM_BASE_URL ? new URL(process.env.UPSTREAM_BASE_URL) : null;
const shield = new CacheShield({ ttlMs, staleMs, maxEntries });
let originCalls = 0;
let revision = 0;

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.json': 'application/json; charset=utf-8'
};

function send(res, status, body, contentType = 'application/json; charset=utf-8', headers = {}) {
  const data = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    'content-type': contentType,
    'content-length': data.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...headers
  });
  res.end(data);
}

function sendJson(res, status, value, headers = {}) {
  send(res, status, JSON.stringify(value, null, 2), 'application/json; charset=utf-8', headers);
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('Request body exceeds 64 KiB.');
    chunks.push(chunk);
  }
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {};
}

async function getDemoValue(key) {
  originCalls += 1;
  await new Promise(resolve => setTimeout(resolve, 210));
  revision += 1;
  return {
    item: key,
    title: key.split('/').at(-1)?.replaceAll('-', ' ') || 'demo item',
    stock: 24 + (revision % 9),
    price: 18.9 + (revision % 7) / 10,
    generatedAt: new Date().toISOString(),
    originRevision: revision,
    source: 'simulated demo origin'
  };
}

async function loadProxyValue(resource) {
  if (!upstreamBase) return getDemoValue(resource);
  const queryIndex = resource.indexOf('?');
  const resourcePath = queryIndex < 0 ? resource : resource.slice(0, queryIndex);
  const query = queryIndex < 0 ? '' : resource.slice(queryIndex);
  const safePath = resourcePath.split('/').filter(Boolean).map(encodeURIComponent).join('/');
  const target = new URL(safePath, upstreamBase.href.endsWith('/') ? upstreamBase : `${upstreamBase.href}/`);
  if (target.origin !== upstreamBase.origin) throw new Error('Proxy target must stay on the configured upstream origin.');
  target.search = query;
  const response = await fetch(target, { headers: { accept: 'application/json, text/plain;q=0.9, */*;q=0.1' }, signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  if (!response.ok) throw new Error(`Upstream responded with HTTP ${response.status}.`);
  try { return JSON.parse(text); } catch { return { body: text, contentType: response.headers.get('content-type') || 'text/plain' }; }
}

async function staticFile(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const fullPath = path.resolve(here, 'public', relative);
  if (!fullPath.startsWith(path.resolve(here, 'public') + path.sep)) {
    send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    return;
  }
  try {
    const data = await readFile(fullPath);
    send(res, 200, data, mimeTypes[path.extname(fullPath)] || 'application/octet-stream');
  } catch {
    send(res, 404, 'Not found', 'text/plain; charset=utf-8');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const rawPathname = url.pathname;
  const pathname = decodeURIComponent(url.pathname);

  try {
    if (req.method === 'GET' && pathname === '/healthz') {
      sendJson(res, 200, { ok: true, service: 'cache-storm-shield', uptimeSeconds: Math.round(process.uptime()) });
      return;
    }
    if (req.method === 'GET' && pathname === '/api/metrics') {
      sendJson(res, 200, { ...shield.getMetrics(), originCalls, config: { ttlMs, staleMs, maxEntries, upstreamConfigured: Boolean(upstreamBase) } });
      return;
    }
    if (req.method === 'GET' && pathname === '/api/cache') {
      sendJson(res, 200, { entries: shield.getEntries(), count: shield.getEntries().length });
      return;
    }
    if (req.method === 'GET' && pathname === '/api/config') {
      sendJson(res, 200, { ttlMs, staleMs, maxEntries, upstreamConfigured: Boolean(upstreamBase), demo: !upstreamBase });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/cache/clear') {
      const count = shield.clear();
      sendJson(res, 200, { ok: true, cleared: count });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/metrics/reset') {
      shield.resetMetrics();
      sendJson(res, 200, { ok: true });
      return;
    }
    if (req.method === 'POST' && pathname === '/api/demo/burst') {
      const body = await readJson(req);
      const calls = Math.min(100, Math.max(1, Number(body.calls) || 40));
      const key = String(body.key || 'products/sku-314').replace(/^\/+/, '').slice(0, 160);
      shield.clear(key);
      const before = originCalls;
      const started = Date.now();
      const results = await Promise.all(Array.from({ length: calls }, () => shield.get(key, loadProxyValue)));
      sendJson(res, 200, {
        ok: true,
        key,
        requested: calls,
        elapsedMs: Date.now() - started,
        originCalls: originCalls - before,
        states: results.reduce((acc, result) => (acc[result.state] = (acc[result.state] || 0) + 1, acc), {}),
        value: results[0]?.value
      });
      return;
    }
    if (req.method === 'GET' && pathname.startsWith('/demo/products/')) {
      const key = pathname.slice('/demo/'.length);
      const result = await shield.get(key, loadProxyValue);
      sendJson(res, 200, result.value, {
        'x-cache': result.state,
        'x-cache-age-ms': String(result.ageMs),
        'server-timing': `cache;dur=${result.elapsedMs}`
      });
      return;
    }
    if (req.method === 'GET' && pathname.startsWith('/proxy/')) {
      const resource = decodeURIComponent(rawPathname.slice('/proxy/'.length)) + url.search;
      const result = await shield.get(resource, loadProxyValue);
      sendJson(res, 200, result.value, {
        'x-cache': result.state,
        'x-cache-age-ms': String(result.ageMs),
        'server-timing': `cache;dur=${result.elapsedMs}`
      });
      return;
    }
    if (req.method === 'POST' && rawPathname.startsWith('/api/cache/') && rawPathname !== '/api/cache/clear') {
      const rawKey = rawPathname.slice('/api/cache/'.length);
      if (rawKey.endsWith('/refresh')) {
        const cacheKey = decodeURIComponent(rawKey.slice(0, -'/refresh'.length));
        shield.clear(cacheKey);
        const refreshed = await shield.get(cacheKey, loadProxyValue);
        sendJson(res, 200, { ok: true, state: refreshed.state });
        return;
      }
      const key = decodeURIComponent(rawKey);
      const deleted = shield.clear(key);
      sendJson(res, 200, { ok: true, deleted });
      return;
    }
    if (req.method === 'GET') {
      await staticFile(res, pathname);
      return;
    }
    sendJson(res, 405, { error: 'Method not allowed.' }, { allow: 'GET, POST' });
  } catch (error) {
    sendJson(res, 502, { error: error.message || 'Request failed.' });
  }
});

server.listen(port, host, () => {
  console.log(`Cache Storm Shield listening at http://${host}:${port}`);
  console.log(`Cache policy: fresh ${ttlMs}ms + stale ${staleMs}ms; max ${maxEntries} entries`);
  if (upstreamBase) console.log(`Proxy origin configured: ${upstreamBase.origin}`);
  else console.log('Demo origin enabled. Set UPSTREAM_BASE_URL to cache a real JSON API.');
});

function shutdown() {
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
