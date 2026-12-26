/**
 * Živá data PID přes `/api/golemio` (klíč drží server): zpoždění, zrušené spoje
 * a poloha vozu. Když služba mlčí, spojení se ukážou jen podle jízdního řádu.
 */
import type { JourneyView, RideView } from '../core/view';
import type { LatLng } from '../core/types';

export interface LiveDeparture {
  stopId: string;
  line: string;
  /** Odjezd podle jízdního řádu (epoch s). */
  scheduled: number;
  /** Null, když vůz polohu neposílá. */
  delaySec: number | null;
  canceled: boolean;
  tripId?: string;
}

interface BoardResponse {
  departures?: Array<{
    stop?: { id?: string };
    route?: { short_name?: string };
    trip?: { id?: string; is_canceled?: boolean };
    departure_timestamp?: { scheduled?: string; predicted?: string };
    delay?: { seconds?: number; is_available?: boolean };
  }>;
}

export function parseDepartures(data: BoardResponse): LiveDeparture[] {
  const out: LiveDeparture[] = [];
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
      tripId: d.trip?.id,
    });
  }
  return out;
}

/** Živý záznam o konkrétní jízdě v místě nástupu, nebo null. */
export function liveOf(live: LiveDeparture[], ride: RideView): LiveDeparture | null {
  const stopId = ride.stops[0].id;
  return live.find((d) => d.stopId === stopId && d.line === ride.line && Math.abs(d.scheduled - ride.dep) <= 90) ?? null;
}

export function delayOf(live: LiveDeparture[], ride: RideView): number | null {
  return liveOf(live, ride)?.delaySec ?? null;
}

/**
 * Indexy úseků (jízd), na které se kvůli zpoždění předchozí jízdy nejspíš
 * nestihne přestoupit. Hlásí se jen při skutečném zpoždění aspoň minutu.
 */
export function riskyTransfers(journey: JourneyView, live: LiveDeparture[]): Set<number> {
  const out = new Set<number>();
  let previous: RideView | null = null;
  let walk = 0;
  journey.legs.forEach((leg, i) => {
    if (leg.kind === 'walk') {
      walk += leg.arr - leg.dep;
      return;
    }
    if (previous) {
      const late = delayOf(live, previous) ?? 0;
      const departs = leg.dep + (delayOf(live, leg) ?? 0);
      if (late >= 60 && previous.arr + late + walk > departs) out.add(i);
    }
    previous = leg;
    walk = 0;
  });
  return out;
}

/** Nové záznamy přepíšou staré; o jízdách, které už z tabule zmizely, zůstane poslední stav. */
export function mergeLive(old: LiveDeparture[], fresh: LiveDeparture[], now: number): LiveDeparture[] {
  const key = (d: LiveDeparture): string => `${d.stopId}|${d.line}|${d.scheduled}`;
  const merged = new Map(old.filter((d) => d.scheduled > now - 3 * 3600).map((d) => [key(d), d]));
  for (const d of fresh) merged.set(key(d), d);
  return [...merged.values()];
}

/** Nástupní zastávky nadcházejících jízd, nejdřív ty nejbližší. */
export function boardingStops(journeys: JourneyView[], now: number, limit = 8): string[] {
  const rides = journeys
    .flatMap((j) => j.legs.filter((l): l is RideView => l.kind === 'ride'))
    .filter((r) => r.dep > now - 600 && r.dep < now + 3 * 3600)
    .sort((a, b) => a.dep - b.dep);
  return [...new Set(rides.map((r) => r.stops[0].id))].slice(0, limit);
}

export async function fetchDelays(stopIds: string[]): Promise<LiveDeparture[]> {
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

export interface VehiclePosition extends LatLng {
  /** Kdy vůz polohu poslal (epoch s). */
  at: number;
}

export function parseVehicle(data: unknown): VehiclePosition | null {
  const d = data as {
    geometry?: { coordinates?: unknown[] };
    properties?: { last_position?: { origin_timestamp?: string; state_position?: string } };
  } | null;
  const [lng, lat] = d?.geometry?.coordinates ?? [];
  const at = Date.parse(d?.properties?.last_position?.origin_timestamp ?? '') / 1000;
  if (typeof lat !== 'number' || typeof lng !== 'number' || !Number.isFinite(at)) return null;
  return { lat, lng, at };
}

export async function fetchVehicle(tripId: string): Promise<VehiclePosition | null> {
  try {
    const res = await fetch(`/api/golemio?${new URLSearchParams({ trip: tripId })}`, { signal: AbortSignal.timeout(6000) });
    return res.ok ? parseVehicle(await res.json()) : null;
  } catch {
    return null;
  }
}
