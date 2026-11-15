/**
 * Cloudflare Pages Function: proxy pro GTFS feedy (/feeds/*).
 * Oficiální servery neposílají CORS hlavičky — server-side fetch je obejde.
 * Přeposílá validátory (If-None-Match / If-Modified-Since) oběma směry,
 * takže „Aktualizovat" stáhne data jen při změně souboru (304).
 */
// Cílové URL z jednoho sdíleného zdroje (viz feed-targets.json).
import TARGETS from '../../feed-targets.json';

export const onRequestHead = (ctx) => onRequestGet(ctx);

export async function onRequestGet({ params, request }) {
  const route = Array.isArray(params.route) ? params.route.join('/') : String(params.route ?? '');
  // Object.hasOwn, ne TARGETS[route] - jinak route='constructor'/'toString' najde
  // hodnotu po prototype chainu a spadne do fetch() s matoucím 502 místo 404.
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
    res = await fetch(target, { headers: fwd, cf: { cacheTtl: 1800, cacheEverything: false } });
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
  // Stejné pravidlo jako v api/feeds.js, ať se obě proxy nerozejdou.
  out.set('cache-control', 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400');
  return new Response(res.status === 304 ? null : res.body, { status: res.status, headers: out });
}
