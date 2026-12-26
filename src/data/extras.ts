/**
 * Data, která se stahují až ve chvíli, kdy jsou potřeba: stanice metra,
 * schémata nástupišť, ručně sbírané orientační body a tvary tratí.
 */
import type { MetroData, PlatformLandmark } from '../core/boarding';
import { decodePolyline, haversineKm } from '../core/geo';
import type { LatLng } from '../core/types';
import type { RideView } from '../core/view';
import type { StationSchemaTrack } from '../ui/stationDiagram';

const jsonCache = new Map<string, Promise<unknown>>();

function fetchOnce<T>(url: string): Promise<T | null> {
  let hit = jsonCache.get(url);
  if (!hit) {
    hit = fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<unknown>) : null))
      .catch(() => null);
    jsonCache.set(url, hit);
    void hit.then((v) => v === null && jsonCache.delete(url));
  }
  return hit as Promise<T | null>;
}

export function loadMetro(url: string): Promise<MetroData | null> {
  return fetchOnce<MetroData>(url);
}

interface SchemaData {
  stations: Array<{ stationId: string; tracks: StationSchemaTrack[] }>;
}

export async function loadStationSchema(stationId: string, platformId: string): Promise<StationSchemaTrack | null> {
  const { default: data } = await import('./exits/pid-metro-osm.json');
  const station = (data as unknown as SchemaData).stations.find((s) => s.stationId === stationId);
  return station?.tracks.find((t) => t.platformId === platformId) ?? null;
}

export async function loadLandmarks(): Promise<PlatformLandmark[]> {
  const { default: data } = await import('./exits/pid-metro-landmarks.json');
  return (data as unknown as { records: PlatformLandmark[] }).records ?? [];
}

type ShapeFile = Record<string, { g: string; i: number[] }>;

/** Tvar trati mezi nástupem a výstupem; bez dat spojnice zastávek. */
export async function rideGeometry(shapesUrl: string, ride: RideView): Promise<LatLng[]> {
  const file = await fetchOnce<ShapeFile>(`${shapesUrl}/${ride.routeIdx}.json`);
  const shape = file?.[String(ride.patternIdx)];
  if (shape) {
    const points = decodePolyline(shape.g).slice(shape.i[ride.fromPos], shape.i[ride.toPos] + 1);
    // U pár linek feedu tvar k zastávkám nesedí; radši spojnice než čára jinudy.
    const fits = (p: LatLng, s: LatLng): boolean => haversineKm(p, s) < 0.4;
    if (points.length > 1 && fits(points[0], ride.stops[0]) && fits(points[points.length - 1], ride.stops[ride.stops.length - 1])) {
      return points;
    }
  }
  return ride.stops.map((s) => ({ lat: s.lat, lng: s.lng }));
}
