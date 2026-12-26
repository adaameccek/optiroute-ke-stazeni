/**
 * Spojení přeložené do tvaru, který umí obrazovka: jména, časy, zastávky.
 * Hledání běží ve workeru, takže jen tohle putuje do hlavního vlákna.
 */
import type { Journey } from './search';
import { FLAG_PHONE, FLAG_REQUEST, arrivalAt, departureAt, type Timetable, type Vehicle } from './timetable';
import type { LatLng } from './types';

export interface PlaceRef extends LatLng {
  name: string;
  /** Uzel PID, když je místem přímo zastávka. */
  node?: number;
}

export interface StopView extends LatLng {
  id: string;
  name: string;
  platform: string;
  zone: string;
  arr: number;
  dep: number;
  /** Zastávka na znamení. */
  request?: boolean;
}

export interface RideView {
  kind: 'ride';
  line: string;
  vehicle: Vehicle;
  color: string;
  textColor: string;
  substitute: boolean;
  headsign: string;
  trainName?: string;
  /** Pro načtení geometrie trasy. */
  routeIdx: number;
  patternIdx: number;
  fromPos: number;
  toPos: number;
  dep: number;
  arr: number;
  /** Všechny zastávky od nástupu po výstup. */
  stops: StopView[];
}

export interface WalkEnd extends LatLng {
  name: string;
  platform?: string;
  stopId?: string;
}

export interface WalkView {
  kind: 'walk';
  dep: number;
  arr: number;
  meters?: number;
  from: WalkEnd;
  to: WalkEnd;
}

export type LegView = RideView | WalkView;

export interface JourneyView {
  depart: number;
  arrive: number;
  rides: number;
  waitSec: number;
  walkSec: number;
  key: string;
  tags: string[];
  legs: LegView[];
  /** Jízdné slovy, null u čistě pěší cesty. */
  fare: string | null;
}

const PRAGUE_ZONES = new Set(['P', '0', 'B']);
/** Zvláštní jízdné mimo PID: letištní expres z Hlavního nádraží. */
const SPECIAL_FARE_LINES = new Set(['AE']);

/**
 * Jízdné PID po Praze podle doby jízdy (ceny z jízdního řádu). Mimo Prahu
 * se platí podle pásem, které appka jen vyjmenuje.
 */
export function fareText(fares: Array<[number, number | null]>, legs: LegView[]): string | null {
  const rides = legs.filter((l): l is RideView => l.kind === 'ride');
  const pid = rides.filter((r) => !SPECIAL_FARE_LINES.has(r.line));
  const special = rides.length > pid.length ? 'AE má vlastní jízdné' : '';
  if (!pid.length) return special || null;
  const zones = new Set(pid.flatMap((r) => r.stops.flatMap((st) => st.zone.split(','))));
  let text: string;
  if ([...zones].every((z) => PRAGUE_ZONES.has(z))) {
    const minutes = (pid[pid.length - 1].arr - pid[0].dep) / 60;
    const ticket = fares.find(([, limit]) => limit !== null && minutes <= limit);
    text = ticket ? `${ticket[0]} Kč (${ticket[1]} min)` : 'celodenní jízdenka';
  } else {
    const outer = [...zones]
      .filter((z) => /^\d+$/.test(z) && z !== '0')
      .map(Number)
      .sort((a, b) => a - b);
    text = outer.length ? `podle pásem (až ${outer[outer.length - 1]}.)` : 'podle tarifu dopravce';
  }
  return special ? `${text} + ${special}` : text;
}

function stopEnd(tt: Timetable, stop: number): WalkEnd {
  const s = tt.stops[stop];
  return { lat: s.lat, lng: s.lng, name: s.name, platform: s.platform || undefined, stopId: s.id };
}

export function toView(tt: Timetable, j: Journey, from: PlaceRef, to: PlaceRef): JourneyView {
  const legs: LegView[] = j.legs.map((leg): LegView => {
    if (leg.kind === 'walk') {
      return {
        kind: 'walk',
        dep: leg.dep,
        arr: leg.arr,
        meters: leg.meters,
        from: leg.fromStop < 0 ? { lat: from.lat, lng: from.lng, name: from.name } : stopEnd(tt, leg.fromStop),
        to: leg.toStop < 0 ? { lat: to.lat, lng: to.lng, name: to.name } : stopEnd(tt, leg.toStop),
      };
    }
    const p = tt.patterns[leg.pattern];
    const r = tt.routes[p.route];
    const stops: StopView[] = [];
    for (let pos = leg.fromPos; pos <= leg.toPos; pos++) {
      const s = tt.stops[p.stops[pos]];
      const flag = p.flags ? p.flags[pos] : 0;
      stops.push({
        id: s.id,
        name: s.name,
        lat: s.lat,
        lng: s.lng,
        platform: s.platform,
        zone: s.zone,
        arr: arrivalAt(tt, p, leg.trip, pos, leg.day),
        dep: departureAt(tt, p, leg.trip, pos, leg.day),
        request: flag & (FLAG_REQUEST | FLAG_PHONE) ? true : undefined,
      });
    }
    return {
      kind: 'ride',
      line: r.name,
      vehicle: r.vehicle,
      color: r.color,
      textColor: r.textColor,
      substitute: r.substitute,
      headsign: p.headsignOf?.get(leg.trip) ?? p.headsign,
      trainName: p.trainNames?.get(leg.trip),
      routeIdx: p.route,
      patternIdx: leg.pattern,
      fromPos: leg.fromPos,
      toPos: leg.toPos,
      dep: leg.dep,
      arr: leg.arr,
      stops,
    };
  });
  const { depart, arrive, rides, waitSec, walkSec, key, tags } = j;
  return { depart, arrive, rides, waitSec, walkSec, key, tags, legs, fare: fareText(tt.fares, legs) };
}
