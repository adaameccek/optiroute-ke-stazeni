/**
 * Jízdní řád v paměti. Data vyrábí `data-pipeline/build.py` z GTFS PID;
 * tady se jen rozbalí do typovaných polí, nad kterými hledá `raptor.ts`.
 *
 * Všechny časy spojů jsou v sekundách od začátku provozního dne (GTFS:
 * „poledne minus 12 h“, takže po půlnoci pokračují přes 24:00).
 */
import { msFromPragueLocal } from './time';

export const TIMETABLE_FORMAT = 2;

/** Surový tvar souboru tt-<verze>.json. */
export interface TimetableJson {
  v: number;
  days: string[];
  stops: {
    id: string[];
    n: number[];
    lat: number[];
    lon: number[];
    pl: string[];
    z: string[];
    node: number[];
    wc: number[];
    ex: Record<string, number>;
    /** Východy z nástupišť metra: [lat·1e5, lon·1e5, sekundy z nástupiště]. */
    xt?: Record<string, number[][]>;
  };
  names: string[];
  routes: Array<[string, number, string, string, number]>;
  patterns: Array<{
    r: number;
    h: number;
    s: number[];
    p: number[][];
    t: number[];
    i: number[];
    c: number[];
    f?: number[];
    hx?: Record<string, number>;
    sn?: Record<string, string>;
    /** Nástupiště po zastávkách oddělená středníkem (vlaky je mění spoj od spoje). */
    pf?: Record<string, string>;
    /** Pořadová čísla zastavení z jízdního řádu (kvůli živým datům vlaků). */
    sq?: Record<string, string>;
    nw?: number[];
  }>;
  masks: number[];
  foot: Array<[number, number, number]>;
  fares: Array<[number, number | null]>;
}

export const FLAG_NO_BOARD = 1;
export const FLAG_NO_ALIGHT = 2;
export const FLAG_REQUEST = 4;
export const FLAG_PHONE = 8;

export type Vehicle = 'metro' | 'tram' | 'bus' | 'train' | 'ferry' | 'funicular' | 'trolleybus';

export interface Route {
  name: string;
  vehicle: Vehicle;
  color: string;
  textColor: string;
  night: boolean;
  regional: boolean;
  substitute: boolean;
}

export interface Stop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  platform: string;
  zone: string;
  node: number;
  /** 1 = bezbariérová, 2 = ne, 0 = neuvedeno. */
  wheelchair: number;
  /** Sekundy navíc z ulice na nástupiště (hluboké stanice metra). */
  depthSec: number;
  /** Východy na ulici (jen nástupiště metra). */
  exits?: Array<{ lat: number; lng: number; sec: number }>;
  /** Nástupiště metra (jiné spoje tu nestaví). */
  metro: boolean;
}

export interface Pattern {
  route: number;
  headsign: string;
  stops: Int32Array;
  /** Příznaky po zastávkách (FLAG_*), null = bez omezení. */
  flags: Uint8Array | null;
  /** Odjezd z první zastávky (s), neklesající. */
  starts: Int32Array;
  /** Index profilu jízdních dob pro každý spoj. */
  profileOf: Uint16Array;
  /** Index bitmasky dní pro každý spoj. */
  serviceOf: Uint16Array;
  /** Profil: [příjezd0, odjezd0, příjezd1, odjezd1…] vůči začátku spoje. */
  profiles: Int32Array[];
  headsignOf: Map<number, string> | null;
  trainNames: Map<number, string> | null;
  platformsOf: Map<number, string[]> | null;
  sequencesOf: Map<number, number[]> | null;
  /** Spoje bez bezbariérového vozu. */
  notAccessible: Set<number> | null;
}

export interface Timetable {
  days: string[];
  /** Začátek provozního dne v epoch sekundách. */
  dayBase: number[];
  stops: Stop[];
  routes: Route[];
  patterns: Pattern[];
  masks: number[];
  /** Vzory procházející zastávkou: [vzor, pozice, vzor, pozice, …]. */
  stopPatterns: Int32Array[];
  /** Pěší přestupy: [cílová zastávka, sekundy, …]. */
  footpaths: Int32Array[];
  fares: Array<[number, number | null]>;
}

export function vehicleOf(routeType: number): Vehicle {
  switch (routeType) {
    case 0:
      return 'tram';
    case 1:
      return 'metro';
    case 2:
      return 'train';
    case 4:
      return 'ferry';
    case 7:
      return 'funicular';
    case 11:
      return 'trolleybus';
    default:
      return 'bus';
  }
}

/** '20261226' → epoch sekundy „poledne minus 12 hodin“ v Praze. */
export function serviceDayBase(yyyymmdd: string): number {
  const y = Number(yyyymmdd.slice(0, 4));
  const m = Number(yyyymmdd.slice(4, 6));
  const d = Number(yyyymmdd.slice(6, 8));
  return Math.round(msFromPragueLocal(y, m, d, 12, 0) / 1000) - 12 * 3600;
}

export function decodeTimetable(json: TimetableJson): Timetable {
  if (json.v !== TIMETABLE_FORMAT) {
    throw new Error(`Jízdní řád má formát ${json.v}, appka umí ${TIMETABLE_FORMAT}.`);
  }
  const { stops: s, names } = json;
  const stops: Stop[] = new Array(s.id.length);
  let lat = 0;
  let lon = 0;
  for (let i = 0; i < s.id.length; i++) {
    lat += s.lat[i];
    lon += s.lon[i];
    stops[i] = {
      id: s.id[i],
      name: names[s.n[i]],
      lat: lat / 1e5,
      lng: lon / 1e5,
      platform: s.pl[i],
      zone: s.z[i],
      node: s.node[i],
      wheelchair: s.wc[i],
      depthSec: s.ex[i] ?? 0,
      exits: s.xt?.[i]?.map(([la, lo, sec]) => ({ lat: la / 1e5, lng: lo / 1e5, sec })),
      metro: false,
    };
  }

  const routes: Route[] = json.routes.map(([name, type, color, textColor, flags]) => ({
    name,
    vehicle: vehicleOf(type),
    color: color ? `#${color}` : '#607080',
    textColor: textColor ? `#${textColor}` : '#ffffff',
    night: (flags & 1) !== 0,
    regional: (flags & 2) !== 0,
    substitute: (flags & 4) !== 0,
  }));

  const patterns: Pattern[] = json.patterns.map((p) => {
    const starts = new Int32Array(p.t.length);
    let acc = 0;
    for (let i = 0; i < p.t.length; i++) {
      acc += p.t[i];
      starts[i] = acc;
    }
    const profiles = p.p.map((deltas) => {
      const out = new Int32Array(deltas.length);
      let t = 0;
      for (let i = 0; i < deltas.length; i++) {
        t += deltas[i];
        out[i] = t;
      }
      return out;
    });
    return {
      route: p.r,
      headsign: names[p.h],
      stops: Int32Array.from(p.s),
      flags: p.f ? Uint8Array.from(p.f) : null,
      starts,
      profileOf: Uint16Array.from(p.i),
      serviceOf: Uint16Array.from(p.c),
      profiles,
      headsignOf: p.hx ? new Map(Object.entries(p.hx).map(([k, v]) => [Number(k), names[v]])) : null,
      trainNames: p.sn ? new Map(Object.entries(p.sn).map(([k, v]) => [Number(k), v])) : null,
      platformsOf: p.pf ? new Map(Object.entries(p.pf).map(([k, v]) => [Number(k), v.split(';')])) : null,
      sequencesOf: p.sq ? new Map(Object.entries(p.sq).map(([k, v]) => [Number(k), v.split(',').map(Number)])) : null,
      notAccessible: p.nw ? new Set(p.nw) : null,
    };
  });

  const stopPatterns = indexStopPatterns(stops.length, patterns);
  stops.forEach((s, i) => {
    const at = stopPatterns[i];
    s.metro = at.length > 0 && at.every((pi, j) => j % 2 === 1 || routes[patterns[pi].route].vehicle === 'metro');
  });

  return {
    days: json.days,
    dayBase: json.days.map(serviceDayBase),
    stops,
    routes,
    patterns,
    masks: json.masks,
    stopPatterns,
    footpaths: indexFootpaths(stops.length, json.foot),
    fares: json.fares,
  };
}

function indexStopPatterns(n: number, patterns: Pattern[]): Int32Array[] {
  const lists: number[][] = Array.from({ length: n }, () => []);
  patterns.forEach((p, pi) => {
    for (let pos = 0; pos < p.stops.length; pos++) lists[p.stops[pos]].push(pi, pos);
  });
  return lists.map((l) => Int32Array.from(l));
}

function indexFootpaths(n: number, foot: Array<[number, number, number]>): Int32Array[] {
  const lists: number[][] = Array.from({ length: n }, () => []);
  for (const [a, b, sec] of foot) {
    lists[a].push(b, sec);
    lists[b].push(a, sec);
  }
  return lists.map((l) => Int32Array.from(l));
}

/** Příjezd spoje na pozici `pos` v provozním dni `day` (epoch s). */
export function arrivalAt(tt: Timetable, p: Pattern, trip: number, pos: number, day: number): number {
  return tt.dayBase[day] + p.starts[trip] + p.profiles[p.profileOf[trip]][2 * pos];
}

export function departureAt(tt: Timetable, p: Pattern, trip: number, pos: number, day: number): number {
  return tt.dayBase[day] + p.starts[trip] + p.profiles[p.profileOf[trip]][2 * pos + 1];
}

export function runsOn(tt: Timetable, p: Pattern, trip: number, day: number): boolean {
  return (tt.masks[p.serviceOf[trip]] & (1 << day)) !== 0;
}

/** Index provozního dne pro daný okamžik; -1 = mimo data. */
export function dayIndexOf(tt: Timetable, epochSec: number): number {
  for (let i = tt.days.length - 1; i >= 0; i--) {
    if (epochSec >= tt.dayBase[i]) return epochSec < tt.dayBase[i] + 36 * 3600 ? i : -1;
  }
  return -1;
}
