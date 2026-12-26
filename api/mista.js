/**
 * Volná místa ve vlaku RegioJetu. Ptá se jejich veřejného rozhraní, a to jen
 * na vyžádání u konkrétního vlaku; prohlížeč na něj sám nesmí. Ostatní
 * dopravci obsazenost takhle nezveřejňují.
 */
export const config = { runtime: 'edge' };

const BASE = 'https://brn-ybus-pubapi.sa.cz/restapi';
const HEADERS = { 'User-Agent': 'OptiRoute/2 (+https://github.com/adaameccek/optiroute-ke-stazeni)', 'X-Lang': 'cs', 'X-Currency': 'CZK' };
/** O kolik se smí lišit odjezd od toho, co zná jízdní řád (s). */
const SLACK = 6 * 60;

let cities = null;

async function json(url) {
  const res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(String(res.status));
  return res.json();
}

async function cityList() {
  cities ??= json(`${BASE}/consts/locations`).then((countries) => countries.flatMap((c) => c.cities ?? []));
  try {
    return await cities;
  } catch (e) {
    cities = null;
    throw e;
  }
}

/** Město, jehož jménem stanice začíná („Praha hlavní nádraží“ -> Praha). */
export function cityOf(list, station) {
  let best = null;
  for (const city of list) {
    const name = city.name;
    const fits = station === name || station.startsWith(`${name} `) || station.startsWith(`${name}-`);
    if (fits && (!best || name.length > best.name.length)) best = city;
  }
  return best;
}

/** Spoj vlakem, který odjíždí nejblíž času `at` (epoch s). */
export function pickRoute(routes, at) {
  let best = null;
  let off = SLACK + 1;
  for (const r of routes) {
    if (!r.vehicleTypes?.includes('TRAIN')) continue;
    const diff = Math.abs(Date.parse(r.departureTime) / 1000 - at);
    if (diff < off) {
      off = diff;
      best = r;
    }
  }
  return best;
}

const answer = (body, status, seconds) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': seconds ? `public, max-age=0, s-maxage=${seconds}` : 'no-store' },
  });

export default async function handler(request) {
  const params = new URL(request.url).searchParams;
  const from = (params.get('from') ?? '').slice(0, 60);
  const to = (params.get('to') ?? '').slice(0, 60);
  const at = Number(params.get('at'));
  const ahead = at - Date.now() / 1000;
  if (!from || !to || !(ahead > -86_400 && ahead < 90 * 86_400)) return answer({ error: 'neplatný dotaz' }, 400);
  try {
    const list = await cityList();
    const a = cityOf(list, from);
    const b = cityOf(list, to);
    if (!a || !b || a.id === b.id) return answer({ found: false }, 200, 3600);
    const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Prague' }).format(new Date(at * 1000));
    const query = new URLSearchParams({
      tariffs: 'REGULAR',
      fromLocationType: 'CITY',
      fromLocationId: String(a.id),
      toLocationType: 'CITY',
      toLocationId: String(b.id),
      departureDate: date,
    });
    const hit = pickRoute((await json(`${BASE}/routes/search/simple?${query}`)).routes ?? [], at);
    if (!hit) return answer({ found: false }, 200, 120);
    return answer(
      { found: true, free: hit.freeSeatsCount, priceFrom: hit.priceFrom, priceTo: hit.priceTo, bookable: !!hit.bookable },
      200,
      60,
    );
  } catch {
    return answer({ error: 'zdroj neodpovídá' }, 502);
  }
}
