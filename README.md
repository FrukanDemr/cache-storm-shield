# Cache Storm Shield

**Ani trafik artışlarında aynı verinin tekrar tekrar yüklenmesini azaltan akıllı cache katmanı.**

Cache Storm Shield, Node.js uygulamalarına eklenebilen bir SDK, sabit upstream kullanan bir HTTP cache proxy ve canlı bir gözlem paneli sunar. Aynı anahtara eşzamanlı gelen istekleri **singleflight** ile tek yüklemede birleştirir; **stale-while-revalidate (SWR)** sayesinde süresi dolan fakat stale penceresindeki veriyi bekletmeden döndürür ve arka planda yeniler.

> Bu sürüm bellekte ve tek Node.js süreci içinde çalışır. Birden fazla sunucu/replica arasında dağıtık kilitleme veya paylaşımlı cache sağlamaz.

## Ekran görüntüleri

### Genel bakış

![Cache Storm Shield genel bakış panelinde hit oranı, singleflight sayısı, gecikme grafiği ve yük testi görülüyor](docs/screenshots/dashboard-overview.png)

Dashboard; cache hit/miss sayıları, birleşen istekler, stale yanıtlar, p50/p95 gecikmesi ve cache anahtarlarını tek ekranda gösterir. Görüntüdeki değerler yerel demo çalıştırılarak oluşturulmuştur.

### Eşzamanlı istek testi

![Stampede simülatöründe 40 eşzamanlı isteğin tek kaynak çağrısında birleştiği ve 39 isteğin katıldığı gösteriliyor](docs/screenshots/burst-test.png)

**40 istekle test et** düğmesi, kontrollü demo anahtarına eşzamanlı istekler gönderir. Görselde 40 istek için 1 kaynak çağrısı yapılmış ve 39 istek aynı yüklemeye katılmıştır. Bunlar yerel demo ölçümleridir; gerçek performans uygulama ve kaynağa göre değişir.

## Neler yapıyor?

- **Singleflight:** Cache miss sırasında aynı anahtar için başlayan eşzamanlı okumalar tek loader çağrısını paylaşır.
- **Stale-while-revalidate:** Fresh süresi biten veri, stale penceresinde hemen sunulur; bir yenileme arka planda çalışır.
- **Canlı metrikler:** Hit, miss, stale, arka plan yenileme ve birleşen istek sayıları; örneklem tabanlı p50/p95/p99 süreleri.
- **LRU tahliyesi:** Anahtar sayısı sınıra ulaştığında en az yakın zamanda kullanılan giriş çıkarılır.
- **Sabit upstream proxy:** Belirlenen JSON API kaynak adresine göre cache'li GET istekleri.
- **Yerel dashboard:** Cache anahtarları, TTL/stale pencereleri ve tek tıkla kontrollü yük testi.
- **Bağımlılıksız kurulum:** Node.js 18+ dışında npm paketi gerektirmez.

## Nasıl çalışır?

```text
İstemci / uygulama
       │
       ├── SDK: cache.get(key, loader)
       │        veya
       └── Proxy: GET /proxy/<kaynak-yolu>
                         │
                         ▼
                  Cache Storm Shield
                  ├─ FRESH → cache yanıtı
                  ├─ STALE → mevcut yanıt + arka planda yenileme
                  └─ MISS  → aynı anahtardaki istekleri birleştir
                                       │
                                       ▼
                               Loader / upstream API
```

- **Fresh:** TTL bitene kadar veri doğrudan cache'ten döner.
- **Stale:** TTL biter ama stale penceresi sürerken eski veri hemen döner; yenileme arka planda başlatılır.
- **Miss / süresi dolmuş:** İlk istek loader'ı çalıştırır; aynı anahtar için bekleyenler aynı sonuca katılır.
- **Loader hatası:** Soğuk veya tamamen süresi dolmuş istek reddedilir. Stale penceresi içindeki veri, arka plan denemesi sırasında sunulmaya devam eder.

## Hızlı başlangıç

Node.js 18 veya daha yeni bir sürüm gereklidir. Proje klasöründe:

```bash
npm start
```

Tarayıcıda [http://127.0.0.1:8080](http://127.0.0.1:8080) adresini aç. İlk kurulumda paket indirmek gerekmez. Varsayılan demo kaynağı yerel olarak simüle edilir ve her kaynak çağrısında yaklaşık 210 ms bekler.

1. Panelde **40 istekle test et** düğmesine bas.
2. İstek sayısını, birleşen istekleri ve kaynak çağrılarını görüntüle.
3. Cache anahtarlarının durumunu incele; istersen kayıtları veya metrikleri temizle.

Testleri çalıştırmak için:

```bash
npm test
```

## SDK ile kullanma

`CacheShield` sınıfını Node.js uygulamana alıp kendi veritabanı veya API loader'ını bağlayabilirsin:

```js
import { CacheShield } from './cache-shield.js';

const cache = new CacheShield({
  ttlMs: 5_000,       // 5 saniye fresh
  staleMs: 25_000,    // sonrasında 25 saniye stale penceresi
  maxEntries: 1_000   // LRU giriş sınırı
});

const result = await cache.get('products/sku-314', async key => {
  // Burayı kendi veri kaynağına bağla.
  return database.products.findBySku(key.split('/').at(-1));
});

console.log(result.state); // MISS, COALESCED, HIT veya STALE
console.log(result.value);
```

Loader örneğindeki `database`, uygulamanın kendi veritabanı bağlantısını temsil eder. Gerçek bağlantı projeye dahil değildir.

## HTTP proxy ile kullanma

Güvendiğin JSON API'yi sabit upstream olarak ayarla:

```bash
UPSTREAM_BASE_URL=https://api.example.test/v1/ npm start
```

Windows PowerShell:

```powershell
$env:UPSTREAM_BASE_URL = 'https://api.example.test/v1/'
npm start
```

Ardından proxy üzerinden göreli yolu çağır:

```text
GET http://127.0.0.1:8080/proxy/products/sku-314?locale=tr
```

Yol ve query parametreleri yapılandırılmış kaynak adresine eklenir. Yanıtlarda `X-Cache: MISS | COALESCED | HIT | STALE`, `X-Cache-Age-Ms` ve `Server-Timing` başlıkları bulunur. Upstream ayarlanmamışsa proxy yerel demo kaynağını kullanır. Proxy GET istekleri içindir; genel amaçlı kimlik doğrulamalı veya bütün HTTP davranışlarını aynen aktaran bir ters proxy değildir.

## API uçları

| Yöntem ve yol | Açıklama |
|---|---|
| `GET /` | Yerel dashboard |
| `GET /healthz` | Servis sağlık kontrolü |
| `GET /api/metrics` | Sayaçlar, son örnekler ve latency yüzdelikleri |
| `GET /api/cache` | Cache anahtarları, yaşları, durumları ve boyutları |
| `POST /api/cache/clear` | Bellekteki tüm kayıtları temizle |
| `POST /api/cache/:key` | Bir anahtarı temizle |
| `POST /api/cache/:key/refresh` | Bir anahtarı kaynaktan yeniden yükle |
| `POST /api/metrics/reset` | Sayaçları ve gecikme örneklerini sıfırla |
| `POST /api/demo/burst` | Tek anahtara eşzamanlı okuma testi |
| `GET /demo/products/:sku` | Demo veri ve cache başlıkları |
| `GET /proxy/:path` | Yapılandırılmış upstream'e cache'li GET |

## Yapılandırma

Ortam değişkenleri süreç başlatılmadan önce ayarlanır; `.env.example` bir örnektir ve Node.js tarafından otomatik okunmaz.

| Değişken | Varsayılan | Açıklama |
|---|---:|---|
| `HOST` | `127.0.0.1` | Dinleme adresi |
| `PORT` | `8080` | Dashboard, API ve proxy portu |
| `CACHE_TTL_MS` | `5000` | Fresh pencere süresi (ms) |
| `CACHE_STALE_MS` | `25000` | Fresh süresine eklenen stale penceresi (ms) |
| `CACHE_MAX_ENTRIES` | `1000` | Bellekte tutulacak azami anahtar sayısı |
| `UPSTREAM_BASE_URL` | ayarlı değil | Proxy için sabit kaynak adresi |

## Testler ve kapsam

`npm test`; eşzamanlı miss birleştirmeyi, fresh hit'i, arka planda SWR yenilemesini, loader hatasından toparlanmayı ve LRU tahliyesini test eder. Gecikme yüzdelikleri bu süreçte tutulan sınırlı sayıdaki son örnek üzerinden hesaplanır; dağıtık sistem genelini temsil etmez.

Veriler yalnızca bellekte tutulur ve süreç kapanınca silinir. Dashboard ile API varsayılan olarak yalnızca `127.0.0.1` üzerinde dinler; yerleşik kimlik doğrulama veya TLS yoktur. Başka cihazlara açılacaksa güvenilir özel ağ ve kimlik doğrulamalı TLS proxy kullan.

## Proje yapısı

```text
cache-shield.js             Singleflight, SWR, LRU ve metrik SDK'sı
server.js                   Yerel HTTP sunucusu, API ve proxy
public/                     Çalışan dashboard
  index.html
  styles.css
  app.js
docs/screenshots/           Gerçek dashboard'dan yerel demo görüntüleri
test/                       Node.js testleri
.env.example                Örnek ortam değişkenleri
```

Proje kökündeki `index.html`, `styles.css` ve `app.js` önceki statik arayüz prototipidir. Gerçek cache ve güncel panel için `npm start` ile `server.js` ve `public/` kullanılır.
