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

  // Všechny vozy v provozu najednou, zhuštěně: /api/golemio?vehicles=1
  // Z toho appka bere zpoždění do hledání, zrušené spoje i polohu na mapě.
  if (inParams.get('vehicles') !== null) return vehicles(key);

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

const round5 = (n) => Math.round(n * 1e5) / 1e5;
const epoch = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? Math.round(t / 1000) : null;
};

/**
 * Jeden vůz = [linka, odjezd spoje z výchozí (epoch s), zpoždění (s), zrušený,
 * lat, lng, čas polohy, poslední zastávka, stav, cílový nápis].
 */
export function compactVehicles(data) {
  const out = [];
  for (const f of data?.features ?? []) {
    const trip = f?.properties?.trip;
    const pos = f?.properties?.last_position;
    const line = trip?.gtfs?.route_short_name;
    const start = epoch(trip?.start_timestamp);
    const [lng, lat] = f?.geometry?.coordinates ?? [];
    if (!line || start === null || typeof lat !== 'number' || typeof lng !== 'number') continue;
    const delay = pos?.delay?.actual;
    out.push([
      line,
      start,
      typeof delay === 'number' ? Math.round(delay) : null,
      pos?.is_canceled || pos?.state_position === 'canceled' ? 1 : 0,
      round5(lat),
      round5(lng),
      epoch(pos?.origin_timestamp),
      pos?.last_stop?.id ?? null,
      pos?.state_position ?? null,
      trip.gtfs.trip_headsign ?? null,
    ]);
  }
  return out;
}

async function vehicles(key) {
  try {
    const res = await fetch('https://api.golemio.cz/v2/vehiclepositions?limit=10000', {
      headers: { 'X-Access-Token': key, Accept: 'application/json' },
    });
    if (!res.ok) return EMPTY();
    const v = compactVehicles(await res.json());
    return new Response(JSON.stringify({ at: Math.round(Date.now() / 1000), v }), {
      status: 200,
      headers: { 'content-type': 'application/json', 'cache-control': 'public, s-maxage=15, stale-while-revalidate=20' },
    });
  } catch {
    return EMPTY();
  }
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
