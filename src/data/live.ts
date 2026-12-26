/**
 * Živá data PID přes `/api/golemio` (klíč drží server): polohy všech vozů se
 * zpožděním a odjezdové tabule (ty navíc hlásí zrušené spoje). Když služba
 * mlčí, spojení se ukážou jen podle jízdního řádu.
 */
import { appliedDelay, type BoardRow, type LiveTrip, type TrainRow, type VehicleRow } from '../core/livetrips';
import type { JourneyView, RideView } from '../core/view';
import type { LatLng } from '../core/types';

interface BoardResponse {
  departures?: Array<{
    stop?: { id?: string };
    route?: { short_name?: string };
    trip?: { is_canceled?: boolean };
    departure_timestamp?: { scheduled?: string; predicted?: string };
    delay?: { seconds?: number; is_available?: boolean };
  }>;
}

export function parseDepartures(data: BoardResponse): BoardRow[] {
  const out: BoardRow[] = [];
  for (const d of data.departures ?? []) {
    const scheduled = Date.parse(d.departure_timestamp?.scheduled ?? '') / 1000;
    if (!Number.isFinite(scheduled) || !d.stop?.id || !d.route?.short_name) continue;
    const predicted = Date.parse(d.departure_timestamp?.predicted ?? '') / 1000;
    const known = !!d.delay?.is_available;
    out.push({
      stopId: d.stop.id,
      line: d.route.short_name,
      scheduled,
      delaySec: !known ? null : Number.isFinite(predicted) ? Math.round(predicted - scheduled) : (d.delay!.seconds ?? 0),
      canceled: !!d.trip?.is_canceled,
    });
  }
  return out;
}

export type Live = ReadonlyMap<string, LiveTrip>;

/** Stav jízdy: čerstvá data, jinak to, s čím se počítalo při hledání. */
export function statusOf(live: Live, ride: RideView): { canceled: boolean; delaySec: number | null } {
  const now = live.get(ride.trip);
  return { canceled: !!now?.canceled, delaySec: now?.delay ?? ride.delay ?? null };
}

/** Očekávaný odjezd a příjezd jízdy podle nejčerstvějších dat. */
export function expected(live: Live, ride: RideView): { dep: number; arr: number } {
  const delay = live.get(ride.trip)?.delay;
  const shift = delay === null || delay === undefined ? 0 : appliedDelay(delay) - (ride.delay ?? 0);
  return { dep: ride.dep + shift, arr: ride.arr + shift };
}

/**
 * Indexy úseků (jízd), na které se kvůli zpoždění předchozí jízdy nejspíš
 * nestihne přestoupit. Hlásí se jen při skutečném zpoždění aspoň minutu.
 */
export function riskyTransfers(journey: JourneyView, live: Live): Set<number> {
  const out = new Set<number>();
  let previous: RideView | null = null;
  let walk = 0;
  journey.legs.forEach((leg, i) => {
    if (leg.kind === 'walk') {
      walk += leg.arr - leg.dep;
      return;
    }
    if (previous && (statusOf(live, previous).delaySec ?? 0) >= 60) {
      if (expected(live, previous).arr + walk > expected(live, leg).dep) out.add(i);
    }
    previous = leg;
    walk = 0;
  });
  return out;
}

/** Změnilo se od hledání něco tak, že stojí za to hledat znovu? */
export function outdated(journeys: JourneyView[], live: Live, limitSec: number): boolean {
  return journeys.some((j) =>
    j.legs.some((leg) => {
      if (leg.kind !== 'ride') return false;
      const now = live.get(leg.trip);
      if (!now) return false;
      return now.canceled || Math.abs(expected(live, leg).dep - leg.dep) >= limitSec;
    }),
  );
}

/** Nástupní zastávky nadcházejících jízd, nejdřív ty nejbližší. */
export function boardingStops(journeys: JourneyView[], now: number, limit = 8): string[] {
  const rides = journeys
    .flatMap((j) => j.legs.filter((l): l is RideView => l.kind === 'ride'))
    .filter((r) => r.dep > now - 600 && r.dep < now + 3 * 3600)
    .sort((a, b) => a.dep - b.dep);
  // Tabule má jen pražská integrovaná doprava; přilité sítě mají u zastávek předponu („vl:“).
  return [...new Set(rides.map((r) => r.stops[0].id).filter((id) => !id.includes(':')))].slice(0, limit);
}

export async function fetchBoards(stopIds: string[]): Promise<BoardRow[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < stopIds.length; i += 4) chunks.push(stopIds.slice(i, i + 4));
  const results = await Promise.all(
    chunks.map(async (ids) => {
      const params = new URLSearchParams({ limit: '80', minutesAfter: '180', order: 'real' });
      for (const id of ids) params.append('ids[]', id);
      try {
        const res = await fetch(`/api/golemio?${params}`, { signal: AbortSignal.timeout(6000) });
        return res.ok ? parseDepartures((await res.json()) as BoardResponse) : [];
      } catch {
        return [];
      }
    }),
  );
  return results.flat();
}

/** Všechny vozy v provozu; null = nepodařilo se. */
export async function fetchVehicles(): Promise<VehicleRow[] | null> {
  try {
    const res = await fetch('/api/golemio?vehicles=1', { signal: AbortSignal.timeout(6000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { v?: VehicleRow[] };
    return Array.isArray(data.v) ? data.v : null;
  } catch {
    return null;
  }
}

/** Zpoždění a polohy vlaků po celé republice; null = služba neodpověděla. */
export async function fetchTrains(): Promise<TrainRow[] | null> {
  try {
    const res = await fetch('/api/vlaky', { signal: AbortSignal.timeout(9000) });
    if (!res.ok) return null;
    const data = (await res.json()) as { v?: TrainRow[] };
    return Array.isArray(data.v) ? data.v : null;
  } catch {
    return null;
  }
}

export interface Seats {
  found: boolean;
  free?: number;
  priceFrom?: number;
  priceTo?: number;
  bookable?: boolean;
}

/** Volná místa ve vlaku RegioJetu; null = služba neodpověděla. */
export async function fetchSeats(from: string, to: string, at: number): Promise<Seats | null> {
  try {
    const res = await fetch(`/api/mista?${new URLSearchParams({ from, to, at: String(at) })}`, { signal: AbortSignal.timeout(12_000) });
    return res.ok ? ((await res.json()) as Seats) : null;
  } catch {
    return null;
  }
}

/** Starší poloha už neřekne ani přibližně, kde vůz je (s). */
const LAST_SEEN_SEC = 15 * 60;

export interface VehiclePosition extends LatLng {
  /** Kdy vůz polohu poslal (epoch s). */
  at: number;
}

/** Poloha vozu, který pojede tuhle jízdu, pokud ji hlásí a není stará. */
export function positionOf(live: Live, ride: RideView, now: number): VehiclePosition | null {
  const v = live.get(ride.trip);
  if (v?.lat === undefined || v.lng === undefined || !v.at || now - v.at > LAST_SEEN_SEC) return null;
  return { lat: v.lat, lng: v.lng, at: v.at };
}

/** Kde vůz je vzhledem k nástupní zastávce: kolik zastávek mu k ní zbývá. */
export function approachOf(live: Live, ride: RideView): { stop: string; away: number } | null {
  const last = live.get(ride.trip)?.lastStopId;
  if (!last) return null;
  const i = ride.approach.findIndex((s) => s.id === last);
  return i < 0 ? null : { stop: ride.approach[i].name, away: ride.approach.length - i };
}
