/**
 * Service worker: appka se otevře i bez signálu a jízdní řád se nestahuje
 * pokaždé znovu.
 *  - /assets/ a verzované soubory v /data/ se nemění → napřed cache,
 *  - stránka a /data/meta.json → napřed síť, cache jako záloha,
 *  - živá data (/api/) a cizí servery (dlaždice, OSRM, Photon) se necachují.
 */
const CACHE = 'optiroute-v3';
const DATA_CACHE = 'optiroute-data';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== DATA_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Verze jízdního řádu je v názvu souboru; starší verze se po stažení nové smažou. */
const versionOf = (path) => (/\/data\/(?:tt|metro|shapes)-([0-9a-f]+)/.exec(path) || [])[1];

async function cacheFirst(request, name) {
  const cache = await caches.open(name);
  const hit = await cache.match(request);
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok) {
    await cache.put(request, res.clone());
    const version = versionOf(new URL(request.url).pathname);
    if (version && request.url.includes('/tt-')) {
      for (const old of await cache.keys()) {
        const v = versionOf(new URL(old.url).pathname);
        if (v && v !== version) await cache.delete(old);
      }
    }
  }
  return res;
}

async function networkFirst(request, name) {
  const cache = await caches.open(name);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put(request, res.clone());
    return res;
  } catch (error) {
    const hit = (await cache.match(request)) || (request.mode === 'navigate' && (await cache.match('/')));
    if (hit) return hit;
    throw error;
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;

  if (url.pathname.startsWith('/data/')) {
    event.respondWith(
      url.pathname.endsWith('/meta.json') ? networkFirst(request, DATA_CACHE) : cacheFirst(request, DATA_CACHE),
    );
  } else if (url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(request, CACHE));
  } else {
    event.respondWith(networkFirst(request, CACHE));
  }
});
