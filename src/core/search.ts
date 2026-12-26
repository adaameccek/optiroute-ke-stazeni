/**
 * Z běhů RAPTORu sestaví „vyhledávač spojení“: několik po sobě jdoucích
 * variant, bez zbytečně horších, se štítky proč si kterou vybrat.
 */
import {
  latestDepartures,
  rangeSearch,
  type Access,
  type Leg,
  type RawJourney,
  type RideLeg,
  type SearchOptions,
} from './raptor';
import type { Overlay } from './livetrips';
import { dayIndexOf, type Timetable, type Vehicle } from './timetable';

export interface Journey extends RawJourney {
  /** Čekání na zastávkách (s), bez chůze. */
  waitSec: number;
  /** Chůze celkem (s). */
  walkSec: number;
  /** Stručný klíč pro porovnání a klíče v seznamu. */
  key: string;
  tags: string[];
}

export interface PlanInput {
  access: Access[];
  egress: Access[];
  /** Epoch sekundy. */
  time: number;
  /** 'dep' = vyrazit nejdřív v čase, 'arr' = být v cíli nejpozději v čase. */
  mode: 'dep' | 'arr';
  slackSec: number;
  banned?: Vehicle[];
  wheelchair?: boolean;
  /** Živá zpoždění a zrušené spoje. */
  live?: Overlay;
  /** Kolik různých spojení chceme. */
  count?: number;
}

export const MAX_RIDES = 5;
/** Delší chůze se do hledání „s málo chůze“ nepočítá (s). */
const SHORT_WALK_SEC = 360;
/**
 * Okna po sobě jdoucích odjezdů v minutách. Ve městě stačí první, v noci a na
 * venkově se hledá dál, dokud není dost spojení.
 */
const WINDOWS_MIN = [0, 40, 120, 300, 900];

export function daysFor(tt: Timetable, time: number): number[] {
  const today = dayIndexOf(tt, time);
  if (today < 0) return [];
  return [today - 1, today, today + 1].filter((d) => d >= 0 && d < tt.days.length);
}

export function optionsOf(tt: Timetable, input: PlanInput): SearchOptions {
  return {
    slackSec: input.slackSec,
    maxRides: MAX_RIDES,
    banned: new Set(input.banned ?? []),
    wheelchair: !!input.wheelchair,
    days: daysFor(tt, input.time),
    live: input.live,
  };
}

export function rideLegs(j: { legs: Leg[] }): RideLeg[] {
  return j.legs.filter((l): l is RideLeg => l.kind === 'ride');
}

/** Sloučí navazující chůzi a dopočítá čekání a chůzi. */
export function finishJourney(raw: RawJourney): Journey {
  const legs: Leg[] = [];
  for (const leg of raw.legs) {
    const last = legs[legs.length - 1];
    if (leg.kind === 'walk' && last?.kind === 'walk') {
      legs[legs.length - 1] = {
        kind: 'walk', fromStop: last.fromStop, toStop: leg.toStop,
        dep: last.dep, arr: last.arr + (leg.arr - leg.dep),
        meters: (last.meters ?? 0) + (leg.meters ?? 0) || undefined,
      };
      continue;
    }
    legs.push({ ...leg });
  }
  // Úvodní chůze patří těsně před první odjezd, ne na začátek hledání.
  const first = legs[0];
  const second = legs[1];
  if (first?.kind === 'walk' && second && second.kind === 'ride') {
    const dur = first.arr - first.dep;
    first.arr = second.dep;
    first.dep = second.dep - dur;
  }
  let waitSec = 0;
  let walkSec = 0;
  for (let i = 0; i < legs.length; i++) {
    const leg = legs[i];
    if (leg.kind === 'walk') walkSec += leg.arr - leg.dep;
    const prev = legs[i - 1];
    if (leg.kind === 'ride' && prev) waitSec += Math.max(0, leg.dep - prev.arr);
  }
  const depart = legs[0]?.dep ?? raw.depart;
  const arrive = legs[legs.length - 1]?.arr ?? raw.arrive;
  const rides = legs.filter((l) => l.kind === 'ride').length;
  const key = legs
    .filter((l): l is RideLeg => l.kind === 'ride')
    .map((l) => `${l.pattern}.${l.trip}.${l.day}.${l.fromPos}-${l.toPos}`)
    .join('|');
  return { legs, depart, arrive, rides, waitSec, walkSec, key, tags: [] };
}

/** Je `a` ve všem aspoň tak dobré jako `b`? */
export function dominates(a: Journey, b: Journey): boolean {
  if (a === b) return false;
  const noWorse =
    a.depart >= b.depart && a.arrive <= b.arrive && a.rides <= b.rides && a.walkSec <= b.walkSec + 120;
  if (noWorse) return true;
  // Jeden přestup navíc, ale stejně dobrý čas a o hodně méně chůze: dlouhý
  // pochod kvůli ušetřenému svezení o zastávku nikdo nechce.
  if (a.depart >= b.depart && a.arrive <= b.arrive && a.rides <= b.rides + 1 && a.walkSec + 420 <= b.walkSec) return true;
  // Kdo může zůstat doma o dost déle a s méně přestupy dorazit skoro stejně,
  // ten dřívější krkolomnou variantu nevyužije.
  if (a.depart >= b.depart + 420 && a.arrive <= b.arrive + 120 && a.rides < b.rides && a.walkSec <= b.walkSec + 120) return true;
  // Výrazně pomalejší varianta, která navíc nic nešetří, je jen šum.
  return (
    a.depart >= b.depart - 60 &&
    a.arrive + 420 <= b.arrive &&
    a.rides <= b.rides + 1 &&
    a.walkSec <= b.walkSec + 300
  );
}

export function filterJourneys(list: Journey[]): Journey[] {
  const unique = new Map<string, Journey>();
  for (const j of list) {
    const known = unique.get(j.key);
    if (!known || j.depart > known.depart || (j.depart === known.depart && j.walkSec < known.walkSec)) {
      unique.set(j.key, j);
    }
  }
  const all = [...unique.values()];
  const kept = all.filter((b, bi) => !all.some((a, ai) => dominates(a, b) && !(dominates(b, a) && ai > bi)));
  return kept.sort((a, b) => a.depart - b.depart || a.arrive - b.arrive);
}

function walkLimited(list: Access[]): Access[] {
  const near = list.filter((a) => a.sec <= SHORT_WALK_SEC);
  return near.length ? near : list;
}

/** Všechna spojení s odjezdem v okně, včetně pohodlnějších s krátkou chůzí. */
function windowJourneys(
  tt: Timetable,
  input: PlanInput,
  from: number,
  to: number,
  o: SearchOptions,
): Journey[] {
  let raw = rangeSearch(tt, from, to, input.access, input.egress, o);
  const access = walkLimited(input.access);
  const egress = walkLimited(input.egress);
  if (access.length < input.access.length || egress.length < input.egress.length) {
    raw = raw.concat(rangeSearch(tt, from, to, access, egress, o));
  }
  return raw.map(finishJourney);
}

/** Nejpozdější možný odjezd z A pro příjezd do `input.time`, nebo null. */
function latestStart(tt: Timetable, input: PlanInput, o: SearchOptions): number | null {
  const from = latestDepartures(tt, input.time, input.egress, o);
  let best: number | null = null;
  for (const a of input.access) {
    const hit = from.get(a.stop);
    if (hit && (best === null || hit.dep - a.sec > best)) best = hit.dep - a.sec;
  }
  return best;
}

export function plan(tt: Timetable, input: PlanInput): Journey[] {
  const o = optionsOf(tt, input);
  if (!o.days.length || !input.access.length || !input.egress.length) return [];
  const count = input.count ?? 5;
  const forwardInTime = input.mode === 'dep';
  let anchor = forwardInTime ? input.time : latestStart(tt, input, o);
  if (anchor === null) return [];
  // Zpětné hledání počítá rezervu i tam, kde ji dopředné nechce (metro → metro).
  if (!forwardInTime) anchor += input.slackSec;

  let all: Journey[] = [];
  let list: Journey[] = [];
  let searched = anchor;
  for (let i = 1; i < WINDOWS_MIN.length && list.length < count; i++) {
    const near = WINDOWS_MIN[i - 1] * 60;
    const far = WINDOWS_MIN[i] * 60;
    searched = anchor + far - 1;
    const batch = forwardInTime
      ? windowJourneys(tt, input, anchor + near, searched, o)
      : windowJourneys(tt, input, anchor - far + 1, anchor - near, o).filter((j) => j.arrive <= input.time);
    all = all.concat(batch);
    list = filterJourneys(all);
  }

  // Lepší spojení vyráží později než horší, ale dřív, než to horší dorazí.
  // Bez dohledání by na konci okna zůstala třeba dlouhá chůze místo čekání doma.
  for (let pass = 0; forwardInTime && pass < 3 && list.length; pass++) {
    const lastArrive = Math.max(...list.slice(0, count).map((j) => j.arrive));
    if (lastArrive <= searched) break;
    all = all.concat(windowJourneys(tt, input, searched + 1, lastArrive, o));
    searched = lastArrive;
    list = filterJourneys(all);
  }

  list = forwardInTime ? list.slice(0, count) : list.slice(-count);
  return tagJourneys(list);
}

type Taggable = Pick<Journey, 'depart' | 'arrive' | 'rides' | 'walkSec' | 'tags'>;

/** `deadline` = hledá se „Příjezd do“: důležité je, kdy nejpozději vyrazit. */
export function tagJourneys<T extends Taggable>(list: T[], deadline?: number): T[] {
  if (!list.length) return list;
  const duration = (j: T): number => j.arrive - j.depart;
  const minArr = Math.min(...list.map((j) => j.arrive));
  const minDur = Math.min(...list.map(duration));
  const minRides = Math.min(...list.map((j) => j.rides));
  const maxRides = Math.max(...list.map((j) => j.rides));
  const minWalk = Math.min(...list.map((j) => j.walkSec));
  const maxWalk = Math.max(...list.map((j) => j.walkSec));
  for (const j of list) j.tags = [];
  const onTime = deadline === undefined ? [] : list.filter((j) => j.arrive <= deadline);
  if (onTime.length) {
    const latest = Math.max(...onTime.map((j) => j.depart));
    onTime.find((j) => j.depart === latest)?.tags.push('vyrazíš nejpozději');
  } else {
    list.find((j) => j.arrive === minArr)?.tags.push('nejdřív v cíli');
  }
  const fastest = list.find((j) => duration(j) === minDur);
  if (fastest && !fastest.tags.length) fastest.tags.push('nejkratší cesta');
  if (maxRides > minRides) {
    const f = list.find((j) => j.rides === minRides);
    f?.tags.push(minRides === 1 ? 'bez přestupu' : 'nejméně přestupů');
  }
  if (maxWalk - minWalk >= 240) list.find((j) => j.walkSec === minWalk)?.tags.push('nejméně chůze');
  return list;
}
