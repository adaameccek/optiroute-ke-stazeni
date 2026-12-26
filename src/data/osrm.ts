/**
 * Skutečné pěší, cyklistické a silniční trasy z veřejných serverů OSRM
 * (routing.openstreetmap.de, data © OpenStreetMap). Všechno je jen zpřesnění:
 * když služba mlčí, appka počítá s vlastním odhadem.
 */
import { describeSteps, type Direction, type RawStep } from '../core/directions';
import { decodePolyline } from '../core/geo';
import type { LatLng } from '../core/types';

export type Profile = 'foot' | 'bike' | 'car';

const BASE = 'https://routing.openstreetmap.de';
const PATH: Record<Profile, string> = { foot: 'routed-foot/route/v1/foot', bike: 'routed-bike/route/v1/bike', car: 'routed-car/route/v1/driving' };

export interface Route {
  geometry: LatLng[];
  meters: number;
  /** Doba podle serveru (s). */
  seconds: number;
  /** Kudy jít slovy; jen u pěších tras. */
  directions?: Direction[];
}

/** Veřejný server dovoluje jeden dotaz za sekundu: dotazy jdou po sobě. */
const GAP_MS = 1100;
let lastStart = 0;
let line: Promise<void> = Promise.resolve();

function turn(): Promise<void> {
  line = line.then(async () => {
    const wait = lastStart + GAP_MS - Date.now();
    if (wait > 0) await new Promise((done) => setTimeout(done, wait));
    lastStart = Date.now();
  });
  return line;
}

const coord = (p: LatLng): string => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`;
const cache = new Map<string, Promise<Route | null>>();

export function route(profile: Profile, from: LatLng, to: LatLng): Promise<Route | null> {
  const key = `${profile}:${coord(from)};${coord(to)}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = (async () => {
      try {
        await turn();
        const res = await fetch(`${BASE}/${PATH[profile]}/${coord(from)};${coord(to)}?overview=full&geometries=polyline${profile === 'foot' ? '&steps=true' : ''}`, {
          signal: AbortSignal.timeout(6000),
        });
        if (!res.ok) return null;
        const data = (await res.json()) as {
          code?: string;
          routes?: Array<{ distance: number; duration: number; geometry: string; legs?: Array<{ steps?: RawStep[] }> }>;
        };
        const r = data.code === 'Ok' ? data.routes?.[0] : undefined;
        if (!r) return null;
        const steps = r.legs?.flatMap((l) => l.steps ?? []) ?? [];
        return { geometry: decodePolyline(r.geometry), meters: r.distance, seconds: r.duration, directions: steps.length ? describeSteps(steps) : undefined };
      } catch {
        return null;
      }
    })();
    cache.set(key, hit);
    // Neúspěch se nepamatuje, ať to jde zkusit znovu.
    void hit.then((r) => r ?? cache.delete(key));
  }
  return hit;
}

/** Tabulky vzdáleností server hlídá přísněji než trasy: po odmítnutí se jednou zopakují. */
const TABLE_RETRY_MS = 8000;

/** Pěší vzdálenosti z jednoho bodu k mnoha; null = služba neodpověděla. */
export async function walkDistances(from: LatLng, to: LatLng[], retry = true): Promise<Array<number | null> | null> {
  if (!to.length) return [];
  try {
    const coords = [from, ...to].map(coord).join(';');
    await turn();
    const res = await fetch(`${BASE}/routed-foot/table/v1/foot/${coords}?sources=0&annotations=distance`, {
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 429 && retry) {
      await new Promise((done) => setTimeout(done, TABLE_RETRY_MS));
      return walkDistances(from, to, false);
    }
    if (!res.ok) return null;
    const data = (await res.json()) as { code?: string; distances?: Array<Array<number | null>> };
    return data.code === 'Ok' && data.distances ? data.distances[0].slice(1) : null;
  } catch {
    return null;
  }
}
