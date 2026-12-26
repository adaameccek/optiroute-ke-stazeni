/**
 * Vercel Edge proxy pro živé odjezdy PID z Golemio API.
 *
 * Klíč drží SERVER (env GOLEMIO_API_KEY, BEZ prefixu VITE_) - nikdy se nezapeče
 * do klientského bundlu (audit P3-6: VITE_ proměnné Vite inlinuje do JS a kdokoli
 * by klíč vytáhl a vyčerpal kvótu). Klient volá /api/golemio?ids[]=…&limit=…;
 * proxy dosadí X-Access-Token a přepošle na pevný endpoint departureboards.
 *
 * Best-effort: při jakékoli chybě (i chybějícím klíči) vrací 200 s prázdným
 * polem, takže se klient chová jako „bez živých dat" a nic nespadne.
 */
export const config = { runtime: 'edge' };

const EMPTY = () =>
  new Response(JSON.stringify({ departures: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export default async function handler(request) {
  const key = process.env.GOLEMIO_API_KEY;
  if (!key) return EMPTY(); // na serveru nenakonfigurováno → klient bere jako bez živých dat

  // Whitelist parametrů + PEVNÝ endpoint = žádná uživatelská URL (proti SSRF).
  const inParams = new URL(request.url).searchParams;

  // Poloha jednoho vozu: /api/golemio?trip=<gtfsTripId>
  const trip = inParams.get('trip');
  if (trip !== null) {
    if (!/^[0-9A-Za-z_-]{3,48}$/.test(trip)) return EMPTY();
    return forward(`https://api.golemio.cz/v2/vehiclepositions/${trip}`, key, 8);
  }

  const clampInt = (v, def, min, max) => {
    const n = parseInt(v ?? '', 10);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
  };
  const out = new URLSearchParams();
  out.set('limit', String(clampInt(inParams.get('limit'), 6, 1, 80)));
  out.set('minutesAfter', String(clampInt(inParams.get('minutesAfter'), 180, 1, 360)));
  out.set('order', inParams.get('order') === 'real' ? 'real' : 'timetable');
  const ids = inParams.getAll('ids[]').slice(0, 4);
  if (ids.length === 0) return EMPTY();
  for (const id of ids) out.append('ids[]', id);

  // Krátká CDN cache: chrání kvótu při opakovaném dotazu na tutéž zastávku,
  // ale odjezdy zůstanou dost čerstvé (zpoždění se nemění po sekundách).
  return forward(`https://api.golemio.cz/v2/pid/departureboards?${out.toString()}`, key, 15);
}

async function forward(target, key, maxAge) {
  try {
    const res = await fetch(target, { headers: { 'X-Access-Token': key, Accept: 'application/json' } });
    if (!res.ok) return EMPTY();
    return new Response(res.body, {
      status: 200,
      headers: {
        'content-type': 'application/json',
        'cache-control': `public, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 2}`,
      },
    });
  } catch {
    return EMPTY();
  }
}
