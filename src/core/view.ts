/**
 * Spojení přeložené do tvaru, který umí obrazovka: jména, časy, zastávky.
 * Hledání běží ve workeru, takže jen tohle putuje do hlavního vlákna.
 */
import { tripKey } from './livetrips';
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
  /** Očekávané časy: jízdní řád plus zpoždění známé při hledání. */
  dep: number;
  arr: number;
  /** Zpoždění započtené do časů (s); chybí, když o spoji nic nevím. */
  delay?: number;
  /** Klíč spoje pro živá data. */
  trip: string;
  /** Zastávky před nástupní, ať jde říct, jak daleko vůz je. */
  approach: Array<{ id: string; name: string }>;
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

/** Doplnění spojení z režimu „víc kroků“. */
export interface StepInfo {
  /** O kolik kroků víc než běžné spojení. */
  extraSteps: number;
  /** O kolik později v cíli (s); záporné = dřív. */
  extraSec: number;
  /** Kdyby první spoj ujel. */
  backup: { line: string; dep: number; arrive: number } | null;
}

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
  step?: StepInfo;
  /** Mezizastávka: kde je, jak dlouho se tam zdržím a za kterými úseky následuje. */
  via?: { name: string; staySec: number; after: number };
}

/** Celá část cesty pěšky (když je to k mezizastávce nebo od ní rychlejší než spoj). */
export function walkView(from: PlaceRef, to: PlaceRef, dep: number, sec: number, meters: number): JourneyView {
  const end = (p: PlaceRef): WalkEnd => ({ lat: p.lat, lng: p.lng, name: p.name });
  return {
    depart: dep,
    arrive: dep + sec,
    rides: 0,
    waitSec: 0,
    walkSec: sec,
    key: `walk:${Math.round(dep)}:${Math.round(meters)}`,
    tags: [],
    legs: [{ kind: 'walk', dep, arr: dep + sec, meters, from: end(from), to: end(to) }],
    fare: null,
  };
}

/** Spojí cestu na mezizastávku s cestou z ní. */
export function joinViews(a: JourneyView, b: JourneyView, via: PlaceRef, staySec: number, fares: Array<[number, number | null]>): JourneyView {
  const legs = [...a.legs, ...b.legs];
  return {
    depart: a.depart,
    arrive: b.arrive,
    rides: a.rides + b.rides,
    waitSec: a.waitSec + b.waitSec,
    walkSec: a.walkSec + b.walkSec,
    key: `${a.key}+${b.key}`,
    tags: [],
    legs,
    fare: fareText(fares, legs),
    via: { name: via.name, staySec, after: a.legs.length },
  };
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
        platform: p.platformsOf?.get(leg.trip)?.[pos] || s.platform,
        zone: s.zone,
        arr: arrivalAt(tt, p, leg.trip, pos, leg.day) + (leg.delay ?? 0),
        dep: departureAt(tt, p, leg.trip, pos, leg.day) + (leg.delay ?? 0),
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
      delay: leg.delay,
      trip: tripKey(leg.pattern, leg.trip, leg.day),
      approach: Array.from(p.stops.subarray(Math.max(0, leg.fromPos - 25), leg.fromPos), (i) => ({ id: tt.stops[i].id, name: tt.stops[i].name })),
      stops,
    };
  });
  const { depart, arrive, rides, waitSec, walkSec, key, tags } = j;
  return { depart, arrive, rides, waitSec, walkSec, key, tags, legs, fare: fareText(tt.fares, legs) };
}
