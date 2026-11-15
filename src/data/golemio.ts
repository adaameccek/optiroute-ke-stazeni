/**
 * Živé odjezdy PID přes Golemio API (https://api.golemio.cz).
 *
 * Dvě cesty ke klíči (X-Access-Token):
 *  1) SERVEROVÁ proxy `/api/golemio` - klíč drží nasazení (Vercel env
 *     GOLEMIO_API_KEY, bez VITE_), takže se NEzapeče do bundlu a živá data
 *     fungují všem návštěvníkům. Výchozí cesta, když uživatel nemá vlastní klíč.
 *  2) VLASTNÍ klíč z expertního nastavení (jen v prohlížeči) → voláme Golemio
 *     napřímo. Klíč se nikam neposílá kromě Golemia.
 *
 * Vrstva je best-effort: chyby nikdy nepropagujeme jako pád, jen jako
 * prázdný výsledek - detail trasy pak živé odjezdy prostě neukáže.
 */

export interface LiveDeparture {
  /** Označení linky (např. „9", „S4"). */
  route: string;
  /** Cílová stanice spoje. */
  headsign: string;
  /** Plánovaný odjezd (ms epoch). */
  scheduledMs: number;
  /** Predikovaný odjezd (ms epoch). */
  predictedMs: number;
  /** Zpoždění v minutách (predikce − plán). */
  delayMin: number;
}

/**
 * Živé odjezdy ze zastávky podle GTFS stop id (PID). Nikdy nevyhazuje.
 * `localKey` = vlastní klíč z expertního nastavení (napřímo na Golemio);
 * když je prázdný, jde se přes serverovou proxy `/api/golemio`.
 */
export async function fetchLiveDepartures(
  stopIds: string[],
  localKey = '',
  timeoutMs = 6000,
): Promise<LiveDeparture[]> {
  if (stopIds.length === 0) return [];
  const params = new URLSearchParams({ limit: '6', minutesAfter: '180', order: 'real' });
  for (const id of stopIds.slice(0, 4)) params.append('ids[]', id);
  const url = localKey
    ? `https://api.golemio.cz/v2/pid/departureboards?${params.toString()}`
    : `/api/golemio?${params.toString()}`;
  const headers: Record<string, string> = localKey
    ? { 'X-Access-Token': localKey, Accept: 'application/json' }
    : { Accept: 'application/json' };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers });
    if (!res.ok) return [];
    const data = (await res.json()) as {
      departures?: Array<{
        route?: { short_name?: string };
        trip?: { headsign?: string };
        departure_timestamp?: { scheduled?: string; predicted?: string };
        delay?: { minutes?: number; is_available?: boolean };
      }>;
    };
    const out: LiveDeparture[] = [];
    for (const d of data.departures ?? []) {
      const sched = Date.parse(d.departure_timestamp?.scheduled ?? '');
      const pred = Date.parse(d.departure_timestamp?.predicted ?? d.departure_timestamp?.scheduled ?? '');
      if (!Number.isFinite(sched)) continue;
      out.push({
        route: d.route?.short_name ?? '?',
        headsign: d.trip?.headsign ?? '',
        scheduledMs: sched,
        predictedMs: Number.isFinite(pred) ? pred : sched,
        delayMin: d.delay?.is_available && Number.isFinite(d.delay?.minutes) ? (d.delay!.minutes as number) : Math.round(((pred || sched) - sched) / 60_000),
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}
