/**
 * Chůze mezi bodem a zastávkami. Výchozí odhad je vzdušná čára krát klikatost
 * ulic, přes řeku přes nejbližší most; appka ho pak zpřesní skutečnými pěšími
 * trasami (OSRM), když je služba po ruce.
 */
import { haversineKm } from './geo';
import { pesiKm, type WaterData } from './water';
import type { Access } from './raptor';
import type { Timetable } from './timetable';
import type { LatLng } from './types';

export const DETOUR = 1.3;

export interface Place extends LatLng {
  name?: string;
  /** Když uživatel vybral zastávku: uzel PID, na jehož nástupištích už stojí. */
  node?: number;
}

export interface WalkSettings {
  /** m/s */
  speed: number;
  /** Nejdelší chůze na zastávku a ze zastávky v metrech. */
  maxMeters: number;
  wheelchair?: boolean;
}

const CELL = 0.01; // ~1 km
/** Nástupiště jinak pojmenované zastávky se k vybrané počítá jen do téhle vzdálenosti. */
const SAME_PLACE_KM = 0.15;
const grids = new WeakMap<Timetable, Map<string, number[]>>();

function gridOf(tt: Timetable): Map<string, number[]> {
  let g = grids.get(tt);
  if (!g) {
    g = new Map();
    tt.stops.forEach((s, i) => {
      const key = `${Math.floor(s.lat / CELL)}:${Math.floor(s.lng / CELL)}`;
      const list = g!.get(key);
      if (list) list.push(i);
      else g!.set(key, [i]);
    });
    grids.set(tt, g);
  }
  return g;
}

/** Zastávky do vzdálenosti `meters` vzdušnou čarou. */
export function stopsWithin(tt: Timetable, p: LatLng, meters: number): Array<{ stop: number; crow: number }> {
  const g = gridOf(tt);
  const span = Math.ceil(meters / 1000 / (CELL * 70)) + 1;
  const cy = Math.floor(p.lat / CELL);
  const cx = Math.floor(p.lng / CELL);
  const out: Array<{ stop: number; crow: number }> = [];
  for (let dy = -span; dy <= span; dy++) {
    for (let dx = -span; dx <= span; dx++) {
      for (const stop of g.get(`${cy + dy}:${cx + dx}`) ?? []) {
        const crow = haversineKm(p, tt.stops[stop]) * 1000;
        if (crow <= meters) out.push({ stop, crow });
      }
    }
  }
  return out;
}

/** Sekundy chůze po trase dlouhé `meters` (plus cesta z ulice na nástupiště). */
export function walkSeconds(meters: number, speed: number, depthSec = 0): number {
  return Math.round(meters / speed + depthSec);
}

/** Zastávky dosažitelné z místa pěšky, nejbližší první. */
export function accessStops(
  tt: Timetable,
  place: Place,
  cfg: WalkSettings,
  water: WaterData | null,
  limit = 70,
): Access[] {
  const own: Access[] = [];
  if (place.node) {
    tt.stops.forEach((s, i) => {
      if (s.node !== place.node || (cfg.wheelchair && s.wheelchair === 2)) return;
      // Jeden uzel PID může mít i zastávky jiného jména o několik set metrů dál
      // (Karlovo náměstí × Palackého náměstí): tam se poctivě dojde.
      if (s.name !== place.name && haversineKm(place, s) > SAME_PLACE_KM) return;
      // Kdo vybral zastávku, stojí na ní: k metru zbývá jen cesta dolů.
      own.push({ stop: i, sec: s.depthSec, meters: 0 });
    });
  }
  const taken = new Set(own.map((a) => a.stop));
  let radius = cfg.maxMeters;
  let found: Access[] = [];
  // Když v dosahu nic není (samota, okraj regionu), dosah se rozšíří.
  for (let attempt = 0; attempt < 3; attempt++) {
    found = [];
    for (const { stop } of stopsWithin(tt, place, radius)) {
      if (taken.has(stop)) continue;
      const s = tt.stops[stop];
      if (cfg.wheelchair && s.wheelchair === 2) continue;
      // Do metra se chodí východem: rozhoduje ten, přes který je to nejrychlejší.
      let best: Access | null = null;
      for (const way of s.exits ?? [{ lat: s.lat, lng: s.lng, sec: s.depthSec }]) {
        const meters = pesiKm(place, way, water) * 1000 * DETOUR;
        if (!Number.isFinite(meters) || meters > radius * DETOUR) continue;
        const sec = walkSeconds(meters, cfg.speed, way.sec);
        if (!best || sec < best.sec) best = { stop, meters: Math.round(meters), sec, entry: s.exits ? way : undefined };
      }
      if (best) found.push(best);
    }
    if (found.length + own.length >= 3) break;
    radius *= 2;
  }
  found.sort((a, b) => a.sec - b.sec);
  return [...own, ...found.slice(0, limit)];
}
