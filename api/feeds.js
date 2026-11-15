/**
 * Vercel Edge Function: proxy pro GTFS feedy (obchází CORS).
 * Ekvivalent Cloudflare Pages Function functions/feeds/[[route]].js.
 *
 * Běží jako Edge (ne Node serverless), protože PID zip má ~50 MB a Node
 * serverless funkce má limit 4,5 MB na tělo odpovědi — Edge runtime streamuje.
 *
 * Dostupné na /api/feeds?route=pid.zip; hezkou cestu /feeds/:route zajišťuje
 * přepis ve vercel.json. Přeposílá validátory (If-None-Match / If-Modified-Since)
 * oběma směry, takže „Aktualizovat" stáhne data jen při změně souboru (304).
 */
export const config = { runtime: 'edge' };

// Cílové URL z jednoho sdíleného zdroje (i vite.config.ts a klient je čtou).
import TARGETS from '../feed-targets.json';

export default async function handler(request) {
  const route = new URL(request.url).searchParams.get('route') || '';
  // Object.hasOwn — lookup literálu jinak projde prototype chain a
  // route=constructor/toString by místo 404 skončil matoucí 502.
  const target = Object.hasOwn(TARGETS, route) ? TARGETS[route] : undefined;
  if (!target) {
    return new Response('Neznámý feed. Dostupné: ' + Object.keys(TARGETS).join(', '), { status: 404 });
  }

  const fwd = new Headers({ Accept: 'application/zip' });
  for (const h of ['if-none-match', 'if-modified-since']) {
    const v = request.headers.get(h);
    if (v) fwd.set(h, v);
  }

  let res;
  try {
    res = await fetch(target, { headers: fwd });
  } catch (e) {
    return new Response('Zdrojový server feedu je nedostupný: ' + (e && e.message ? e.message : ''), { status: 502 });
  }

  const out = new Headers();
  for (const h of ['etag', 'last-modified', 'content-length', 'content-type']) {
    const v = res.headers.get(h);
    if (v) out.set(h, v);
  }
  if (!out.has('content-type')) out.set('content-type', 'application/zip');
  out.set('access-control-allow-origin', '*');
  // Feed se mění jednou denně, ale stahoval se pokaždé znovu až z data.pid.cz
  // (naměřeno 100 s na 48 MB, X-Vercel-Cache: MISS při každém požadavku).
  // s-maxage pustí SDÍLENOU cache Vercelu, max-age=0 nechá prohlížeč vždycky
  // revalidovat, takže tlačítko „Aktualizovat" pořád funguje přes ETag a
  // uživatel nikdy nedostane starý zip z vlastní cache.
  out.set('cache-control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');

  return new Response(res.status === 304 ? null : res.body, { status: res.status, headers: out });
}
