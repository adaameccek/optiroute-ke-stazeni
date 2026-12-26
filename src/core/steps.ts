/**
 * Režim „víc kroků“: kam až se dá dojít pěšky (dopředu po cestě) a odkud pak
 * jet, aby člověk byl v cíli nejpozději v daný čas.
 *
 * Zpětné hledání řekne pro každou zastávku, kdy z ní nejpozději odjet. Stačí
 * pak vybrat nejvzdálenější zastávku, na kterou se do té doby pěšky dojde.
 * Aby šlo dojít i z konce cesty, opakuje se to pro cílové zastávky, od kterých
 * je to do cíle aspoň daný kus.
 */
import { haversineKm } from './geo';
import { latestDepartures, rangeSearch, type Access, type Leg, type SearchOptions } from './raptor';
import { finishJourney, rideLegs, type Journey } from './search';
import type { Timetable } from './timetable';
import type { LatLng } from './types';
import type { JourneyView } from './view';
import { DETOUR } from './walking';

/** Délka kroku v metrech, na přepočet vzdálenosti na kroky. */
export const STEP_M = 0.75;
/** Nejdál, kam se v tomhle režimu chodí z výchozího místa a do cíle (m). */
export const STEPS_MAX_WALK_M = 4000;
/** Jízda musí k cíli přiblížit aspoň o tolik (km), jinak je to jen sbírání kroků. */
const MIN_PROGRESS_KM = 0.3;
/** Kvůli menší chůzi navíc nemá smysl nic navrhovat (m). */
export const WORTH_M = 350;
const EGRESS_MIN_M = [0, 500, 1000, 1600, 2400, 3200];

/**
 * Nachozené metry. Přestupy mezi zastávkami metry nemají a jejich čas zahrnuje
 * i jízdu na eskalátoru, proto se měří vzdáleností zastávek.
 */
export function walkMeters(tt: Timetable, j: { legs: Leg[] }): number {
  return j.legs.reduce((sum, l) => {
    if (l.kind !== 'walk') return sum;
    if (l.meters !== undefined) return sum + l.meters;
    return l.fromStop < 0 || l.toStop < 0 ? sum : sum + haversineKm(tt.stops[l.fromStop], tt.stops[l.toStop]) * 1000 * DETOUR;
  }, 0);
}

/** Totéž pro spojení přeložené pro obrazovku. */
export function viewWalkMeters(j: JourneyView): number {
  return j.legs.reduce((sum, l) => (l.kind === 'walk' ? sum + (l.meters ?? haversineKm(l.from, l.to) * 1000 * DETOUR) : sum), 0);
}

/** Počet kroků zaokrouhlený na stovky; přesněji ho odhadnout nejde. */
export const stepsOf = (meters: number): number => Math.round(meters / STEP_M / 100) * 100;

/**
 * Jen zastávky, ke kterým se jde směrem k protějšímu konci cesty (krátká chůze
 * kamkoli). Jinak by „nejvíc kroků“ posílalo člověka na opačnou stranu.
 */
export function forwardOnly(tt: Timetable, list: Access[], from: LatLng, towards: LatLng): Access[] {
  const whole = haversineKm(from, towards);
  return list.filter((a) => {
    if (a.meters <= 400) return true;
    const stop = tt.stops[a.stop];
    return haversineKm(stop, towards) <= whole - 0.5 * haversineKm(from, stop);
  });
}

export interface StepsInput {
  /** Kandidáti s velkým dosahem chůze. */
  access: Access[];
  egress: Access[];
  origin: LatLng;
  dest: LatLng;
  /** Nejdřív vyrazit (epoch s). */
  earliest: number;
  /** Nejpozději být v cíli (epoch s). */
  deadline: number;
  /** Co nabízí běžné hledání: o kolik kroků víc a za jak dlouho. */
  baseline: { meters: number; arrive: number; rides: number };
}

/**
 * Nejvýš dvě spojení: s nejvíc kroky v povoleném čase a (pokud se liší)
 * s nejvíc kroky bez zdržení proti běžnému spojení.
 */
export function stepJourneys(tt: Timetable, input: StepsInput, o: SearchOptions): Journey[] {
  const access = forwardOnly(tt, input.access, input.origin, input.dest);
  const egress = forwardOnly(tt, input.egress, input.dest, input.origin);
  const { earliest, deadline, baseline } = input;
  if (!access.length || !egress.length || deadline <= earliest) return [];
  const found = new Map<string, Journey>();

  for (const min of EGRESS_MIN_M) {
    const far = egress.filter((e) => e.meters >= min);
    if (!far.length) break;
    const latest = latestDepartures(tt, deadline, far, o);
    const feasible = access
      .filter((a) => {
        const hit = latest.get(a.stop);
        return !!hit && earliest + a.sec <= hit.dep;
      })
      .sort((a, b) => b.meters - a.meters);
    const tried = new Set<string>();
    for (const a of feasible) {
      const name = tt.stops[a.stop].name;
      if (tried.has(name)) continue;
      tried.add(name);
      const last = latest.get(a.stop)!.dep - a.sec;
      for (const raw of rangeSearch(tt, earliest, last, [a], far, o)) {
        const j = finishJourney(raw);
        if (!j.rides || j.rides > baseline.rides + 1 || j.arrive > deadline || j.depart < earliest) continue;
        // Dopředu pěšky a kus zpátky tramvají nikdo nechce.
        const ride = rideLegs(j);
        const gain = haversineKm(tt.stops[ride[0].fromStop], input.dest) - haversineKm(tt.stops[ride[ride.length - 1].toStop], input.dest);
        if (gain < MIN_PROGRESS_KM) continue;
        const known = found.get(j.key);
        if (!known || walkMeters(tt, j) > walkMeters(tt, known)) found.set(j.key, j);
      }
      if (tried.size >= 2) break;
    }
  }

  const worthy = [...found.values()]
    .filter((j) => walkMeters(tt, j) >= baseline.meters + WORTH_M)
    .sort((a, b) => walkMeters(tt, b) - walkMeters(tt, a) || a.arrive - b.arrive || a.rides - b.rides);
  const best = worthy[0];
  if (!best) return [];
  if (best.arrive <= baseline.arrive) return [best];
  const onTime = worthy.find((j) => j.arrive <= baseline.arrive);
  return onTime ? [best, onTime] : [best];
}

export interface Backup {
  /** Index linky v `tt.routes`. */
  route: number;
  dep: number;
  arrive: number;
}

/** Když navržený první spoj ujede: co jede z téže zastávky potom. */
export function backupFrom(tt: Timetable, journey: Journey, egress: Access[], o: SearchOptions): Backup | null {
  const first = rideLegs(journey)[0];
  if (!first) return null;
  const node = tt.stops[first.fromStop].node;
  const platforms: Access[] = [{ stop: first.fromStop, sec: 0, meters: 0 }];
  tt.stops.forEach((s, i) => {
    if (i !== first.fromStop && s.node === node && s.name === tt.stops[first.fromStop].name) {
      platforms.push({ stop: i, sec: 60, meters: 0 });
    }
  });
  const from = first.dep + 60;
  let best: Backup | null = null;
  for (const raw of rangeSearch(tt, from, from + 3600, platforms, egress, o)) {
    const j = finishJourney(raw);
    const ride = rideLegs(j)[0];
    if (!ride || (best && j.arrive >= best.arrive)) continue;
    best = { route: tt.patterns[ride.pattern].route, dep: ride.dep, arrive: j.arrive };
  }
  return best;
}
