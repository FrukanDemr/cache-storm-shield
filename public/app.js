const $ = selector => document.querySelector(selector);
const els = {
  hitRate: $('#hit-rate'), hitProgress: $('#hit-progress'), hits: $('#hits'), misses: $('#misses'),
  singleflight: $('#singleflight'), saved: $('#saved-requests'), stale: $('#stale-count'),
  revalidations: $('#revalidations'), p95: $('#p95'), p50: $('#p50'),
  chart: $('#latency-chart'), chartLine: $('#chart-line'), chartFill: $('#chart-fill'),
  chartPoints: $('#chart-points'), chartEmpty: $('#chart-empty'), sampleCount: $('#sample-count'),
  keysBody: $('#keys-body'), keyCount: $('#key-count'), sidebarKeyCount: $('#sidebar-key-count'),
  cacheSummary: $('#cache-summary'), ttl: $('#ttl-setting'), staleWindow: $('#stale-setting'),
  max: $('#max-setting'), originMode: $('#origin-mode'), health: $('#health-label'),
  burstButton: $('#burst-button'), burstResult: $('#burst-result'), burstDetail: $('#burst-detail'),
  lastBurst: $('#last-burst'), toast: $('#toast')
};
let toastTimer;
let lastOriginCalls = 0;

function formatMs(value) {
  const n = Number(value) || 0;
  return n < 10 ? `${n.toFixed(2)} ms` : `${n.toFixed(1)} ms`;
}
function formatAge(ms) {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60000)} dk`;
}
function formatBytes(bytes) {
  return bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`;
}
function formatCount(value) {
  return new Intl.NumberFormat('tr-TR').format(Number(value) || 0);
}
function showToast(message) {
  els.toast.textContent = message;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2500);
}
async function api(path, options) {
  const response = await fetch(path, { cache: 'no-store', ...options });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  return result;
}
function drawChart(samples, p95) {
  const values = samples.slice(-64).map(Number).filter(Number.isFinite);
  els.sampleCount.textContent = formatCount(samples.length);
  els.chartEmpty.style.display = values.length ? 'none' : 'grid';
  els.chartLine.setAttribute('d', '');
  els.chartFill.setAttribute('d', '');
  els.chartPoints.replaceChildren();
  const oldThreshold = $('#chart-p95-line');
  if (oldThreshold) oldThreshold.remove();
  if (!values.length) return;
  const width = 760;
  const height = 184;
  const floor = Math.max(5, Math.min(...values) * .65);
  const ceiling = Math.max(floor + 4, ...values) * 1.12;
  const point = (value, i) => {
    const x = values.length === 1 ? width / 2 : i * width / (values.length - 1);
    const y = height - 8 - ((value - floor) / (ceiling - floor)) * (height - 20);
    return [x, Math.max(4, Math.min(height - 8, y))];
  };
  const points = values.map(point);
  const line = points.map(([x,y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  els.chartLine.setAttribute('d', line);
  els.chartFill.setAttribute('d', `${line} L${points.at(-1)[0].toFixed(1)},${height} L${points[0][0].toFixed(1)},${height} Z`);
  const y95 = height - 8 - ((Number(p95) - floor) / (ceiling - floor)) * (height - 20);
  const threshold = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  threshold.id = 'chart-p95-line';
  threshold.setAttribute('d', `M0,${Math.max(4, Math.min(height - 8, y95)).toFixed(1)} L${width},${Math.max(4, Math.min(height - 8, y95)).toFixed(1)}`);
  threshold.setAttribute('stroke', '#efb95d');
  threshold.setAttribute('stroke-width', '1');
  threshold.setAttribute('stroke-dasharray', '4 5');
  threshold.setAttribute('opacity', '.65');
  threshold.setAttribute('vector-effect', 'non-scaling-stroke');
  els.chart.insertBefore(threshold, els.chartLine);
  const latest = points.at(-1);
  const circle = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  circle.setAttribute('cx', latest[0]); circle.setAttribute('cy', latest[1]); circle.setAttribute('r', '3.5');
  circle.setAttribute('fill', '#c9ffff'); circle.setAttribute('stroke', '#4bced5'); circle.setAttribute('stroke-width', '2');
  els.chartPoints.append(circle);
}
function renderKeys(entries, maxEntries) {
  const count = entries.length;
  els.keyCount.textContent = count;
  els.sidebarKeyCount.textContent = count;
  els.cacheSummary.textContent = `${formatCount(count)} / ${formatCount(maxEntries)} kayıt`;
  if (!count) {
    els.keysBody.innerHTML = '<tr class="empty-row"><td colspan="5"><span class="empty-icon">◫</span>Henüz cache anahtarı yok. Bir test isteği göndererek başla.</td></tr>';
    return;
  }
  els.keysBody.innerHTML = entries.slice(0, 6).map(entry => {
    const state = entry.state.toLowerCase();
    const label = entry.state === 'FRESH' ? 'FRESH' : entry.state === 'STALE' ? 'STALE' : 'EXPIRED';
    const key = entry.key.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
    return `<tr><td class="key-name">${key}</td><td><span class="state-badge state-${state}">${label}</span></td><td class="key-age">${formatAge(entry.ageMs)}</td><td class="key-size">${formatBytes(entry.bytes)}</td><td><button class="row-action" data-remove="${encodeURIComponent(entry.key)}" title="Anahtarı sil" aria-label="${key} anahtarını sil">×</button></td></tr>`;
  }).join('');
}
async function refresh() {
  const [metrics, cache, config] = await Promise.all([api('/api/metrics'), api('/api/cache'), api('/api/config')]);
  els.hitRate.textContent = Number(metrics.hitRate).toFixed(1);
  els.hitProgress.style.width = `${Math.min(100, Number(metrics.hitRate))}%`;
  els.hits.textContent = formatCount(metrics.hits);
  els.misses.textContent = formatCount(metrics.misses);
  els.singleflight.textContent = formatCount(metrics.singleflightJoins);
  els.saved.textContent = `${formatCount(metrics.singleflightJoins)} birleştirildi`;
  els.stale.textContent = formatCount(metrics.stale);
  els.revalidations.textContent = formatCount(metrics.revalidations);
  els.p95.textContent = Number(metrics.latency.p95).toFixed(2);
  els.p50.textContent = formatMs(metrics.latency.p50);
  drawChart(metrics.latency.history || [], metrics.latency.p95);
  renderKeys(cache.entries, config.maxEntries);
  els.ttl.textContent = `${(config.ttlMs / 1000).toFixed(config.ttlMs % 1000 ? 1 : 0)} s`;
  els.staleWindow.textContent = `${(config.staleMs / 1000).toFixed(config.staleMs % 1000 ? 1 : 0)} s`;
  els.max.textContent = formatCount(config.maxEntries);
  els.originMode.textContent = config.demo ? 'Demo kaynağı hazır' : 'Yukarı akış bağlı';
  if (metrics.originCalls > lastOriginCalls) {
    lastOriginCalls = metrics.originCalls;
  }
}
async function checkHealth() {
  try {
    await api('/healthz');
    els.health.textContent = 'Çalışıyor · 127.0.0.1';
  } catch {
    els.health.textContent = 'Bağlantı kurulamadı';
  }
}

$('#refresh-button').addEventListener('click', () => refresh().then(() => showToast('Metrikler güncellendi.')).catch(error => showToast(error.message)));
$('#reset-metrics').addEventListener('click', async () => {
  try { await api('/api/metrics/reset', { method: 'POST' }); await refresh(); showToast('Metrikler sıfırlandı.'); }
  catch (error) { showToast(error.message); }
});
$('#clear-cache').addEventListener('click', async () => {
  try { const result = await api('/api/cache/clear', { method: 'POST' }); await refresh(); showToast(`${formatCount(result.cleared)} cache kaydı temizlendi.`); }
  catch (error) { showToast(error.message); }
});
els.keysBody.addEventListener('click', async event => {
  const button = event.target.closest('[data-remove]');
  if (!button) return;
  try { await api(`/api/cache/${button.dataset.remove}`, { method: 'POST' }); await refresh(); showToast('Cache anahtarı silindi.'); }
  catch (error) { showToast(error.message); }
});
els.burstButton.addEventListener('click', async () => {
  els.burstButton.disabled = true;
  els.burstButton.innerHTML = '<span>◌</span> İstekler çalışıyor… <i>· · ·</i>';
  els.burstResult.textContent = 'Eşzamanlı istekler gönderiliyor';
  try {
    const result = await api('/api/demo/burst', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ calls: 40, key: 'products/sku-314' }) });
    const joined = result.states.COALESCED || 0;
    els.burstResult.textContent = `${result.requested} istek → ${result.originCalls} kaynak çağrısı`;
    els.burstDetail.textContent = `${joined} istek tek yüklemeye katıldı · ${result.elapsedMs} ms`;
    els.lastBurst.textContent = `Son test ${new Date().toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`;
    showToast(result.originCalls <= 1 ? 'Stampede tek bir kaynak yüklemesine indirgendi.' : 'Test tamamlandı.');
    await refresh();
  } catch (error) {
    els.burstResult.textContent = 'Test başarısız';
    els.burstDetail.textContent = error.message;
    showToast(error.message);
  } finally {
    els.burstButton.disabled = false;
    els.burstButton.innerHTML = '<span>ϟ</span> 40 istekle test et <i>→</i>';
  }
});

await checkHealth();
try {
  await api('/demo/products/sku-314');
  lastOriginCalls = 1;
} catch { /* Dashboard remains usable if the demo origin is unavailable. */ }
await refresh().catch(error => showToast(error.message));
setInterval(() => refresh().catch(() => {}), 2200);
