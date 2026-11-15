/**
 * Service worker pro offline studený start.
 * Strategie:
 *  - hashované soubory v /assets/ → cache-first (nemění se, hash = verze),
 *  - index.html a ostatní vlastní soubory → network-first s fallbackem do cache,
 *  - cizí originy (mapové dlaždice, Nominatim, OSRM) se necachují — aplikace
 *    pro ně má vlastní fallbacky a dlaždice mají vlastní podmínky použití.
 */
const CACHE = 'optiroute-v1';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // GTFS feedy (desítky MB, vlastní validátory) do SW cache nepatří.
  if (url.pathname.startsWith('/feeds/')) return;

  if (url.pathname.startsWith('/assets/')) {
    // Hashované soubory: cache-first.
    event.respondWith(
      caches.open(CACHE).then(async (cache) => {
        const hit = await cache.match(req);
        if (hit) return hit;
        const res = await fetch(req);
        if (res.ok) cache.put(req, res.clone());
        return res;
      }),
    );
    return;
  }

  // index.html a spol.: network-first, offline fallback z cache.
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(async () => {
        const hit = await caches.match(req);
        return hit || caches.match('/index.html');
      }),
  );
});
