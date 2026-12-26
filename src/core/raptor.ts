/**
 * RAPTOR (Round-bAsed Public Transit Optimized Router, Delling a kol. 2012)
 * nad skutečným jízdním řádem. Kolo k = spojení s nejvýš k jízdami, takže
 * z jednoho hledání vypadnou nejlepší varianty pro 0, 1, 2… přestupy.
 *
 * Dvě hledání:
 *  - `rangeSearch` (rRAPTOR): všechny rozumné odjezdy v okně. Odjezdy se berou
 *    od nejpozdějšího, takže každý nalezený příjezd má nejpozdější možný odjezd.
 *    Tím se čekání samo mění za chůzi („dojdu na jinou zastávku a vyrazím později“),
 *  - `latestDepartures`: z každé zastávky nejpozdější odjezd, se kterým se ještě
 *    stihne být v cíli v daný čas (režim „příjezd do“ a „kam dojít na zastávku“).
 */
import type { Overlay } from './livetrips';
import {
  FLAG_NO_ALIGHT,
  FLAG_NO_BOARD,
  type Pattern,
  type Timetable,
  type Vehicle,
} from './timetable';

/** Chůze mezi bodem A/B a zastávkou. */
export interface Access {
  stop: number;
  sec: number;
  /** Metry, jen pro zobrazení. */
  meters: number;
  /** Kudy se do zastávky vchází, když to není ona sama (východ z metra). */
  entry?: { lat: number; lng: number; sec: number };
}

export interface RideLeg {
  kind: 'ride';
  pattern: number;
  trip: number;
  day: number;
  fromPos: number;
  toPos: number;
  fromStop: number;
  toStop: number;
  dep: number;
  arr: number;
  /** O kolik je spoj posunutý podle živých dat (s); chybí, když o něm nic nevím. */
  delay?: number;
}

export interface WalkLeg {
  kind: 'walk';
  /** -1 = bod A, resp. B. */
  fromStop: number;
  toStop: number;
  dep: number;
  arr: number;
  meters?: number;
}

export type Leg = RideLeg | WalkLeg;

export interface RawJourney {
  legs: Leg[];
  depart: number;
  arrive: number;
  rides: number;
}

export interface SearchOptions {
  /** Rezerva na přestup (s). */
  slackSec: number;
  maxRides: number;
  /** Zakázané druhy dopravy. */
  banned: ReadonlySet<Vehicle>;
  /** Jen bezbariérové spoje a zastávky. */
  wheelchair: boolean;
  /** Provozní dny, ve kterých se hledá. */
  days: number[];
  /** Živá zpoždění a zrušené spoje; časy spojů se o ně posunou. */
  live?: Overlay;
}

interface Label {
  time: number;
  /** Jízdy od začátku. */
  rides: number;
  leg: Leg;
  /** Předchozí štítek. */
  link: Label | null;
}

/** Odjezdy se sdružují po půlminutách, ať se hledá rozumný počet okamžiků. */
const BUCKET_SEC = 30;

/**
 * Spoje jedoucí daný den, jako seznam indexů pro každý vzor. Spočítá se jednou
 * za den a jízdní řád, takže hledání neprochází spoje, které ten den nejedou
 * (víkendové a sváteční varianty tvoří většinu).
 */
const dayCache = new WeakMap<Timetable, Array<Int32Array[] | undefined>>();

function activeOn(tt: Timetable, day: number): Int32Array[] {
  let cache = dayCache.get(tt);
  if (!cache) dayCache.set(tt, (cache = []));
  let lists = cache[day];
  if (!lists) {
    const bit = 1 << day;
    lists = tt.patterns.map((p) => {
      const out: number[] = [];
      for (let i = 0; i < p.starts.length; i++) if (tt.masks[p.serviceOf[i]] & bit) out.push(i);
      return Int32Array.from(out);
    });
    cache[day] = lists;
  }
  return lists;
}

/** Vše, co je pro jedno hledání stálé. */
interface Context {
  tt: Timetable;
  o: SearchOptions;
  dayBase: number[];
  trips: Int32Array[][];
  /** Odjezdy z výchozí po dnech a vzorech, už se zpožděním. */
  starts: Int32Array[][];
  /** 1 = vzor je povolený a v hledaných dnech aspoň jednou jede. */
  usable: Uint8Array;
}

function contextOf(tt: Timetable, o: SearchOptions): Context {
  const trips = o.days.map((day) => activeOn(tt, day).slice());
  const starts = o.days.map(() => tt.patterns.map((p) => p.starts));
  // Vzory se živými daty dostanou vlastní časy a znovu seřazené spoje.
  o.days.forEach((day, slot) => {
    for (const [pi, delays] of o.live?.get(day) ?? []) {
      const list = Array.from(trips[slot][pi]).filter((t) => delays.get(t) !== null);
      const shifted = tt.patterns[pi].starts.slice();
      for (const t of list) shifted[t] += delays.get(t) ?? 0;
      list.sort((a, b) => shifted[a] - shifted[b]);
      trips[slot][pi] = Int32Array.from(list);
      starts[slot][pi] = shifted;
    }
  });
  const usable = new Uint8Array(tt.patterns.length);
  for (let pi = 0; pi < tt.patterns.length; pi++) {
    if (o.banned.has(tt.routes[tt.patterns[pi].route].vehicle)) continue;
    if (trips.some((t) => t[pi].length > 0)) usable[pi] = 1;
  }
  return { tt, o, dayBase: o.days.map((d) => tt.dayBase[d]), trips, starts, usable };
}

function stopOk(c: Context, stop: number): boolean {
  return !c.o.wheelchair || c.tt.stops[stop].wheelchair !== 2;
}

/** Výsledek hledání spoje; drží se v jednom objektu, ať se nealokuje. */
const found = { trip: -1, slot: -1, time: 0 };

/** Nejbližší jedoucí spoj s odjezdem z pozice `pos` nejdřív v `ready` a před `before`. */
function earliestTrip(c: Context, p: Pattern, pi: number, pos: number, ready: number, before: number): boolean {
  const at = 2 * pos + 1;
  const { profiles, profileOf } = p;
  let best = before;
  let ok = false;
  for (let slot = 0; slot < c.trips.length; slot++) {
    const list = c.trips[slot][pi];
    const n = list.length;
    if (!n) continue;
    const starts = c.starts[slot][pi];
    // Celý den je pryč, nebo začíná až po tom, co už mám.
    const rel = ready - c.dayBase[slot];
    const last = list[n - 1];
    if (starts[last] + profiles[profileOf[last]][at] < rel) continue;
    const first = list[0];
    if (c.dayBase[slot] + starts[first] + profiles[profileOf[first]][at] >= best) continue;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const t = list[mid];
      if (starts[t] + profiles[profileOf[t]][at] < rel) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < n; i++) {
      const trip = list[i];
      const dep = c.dayBase[slot] + starts[trip] + profiles[profileOf[trip]][at];
      if (dep >= best) break;
      if (c.o.wheelchair && p.notAccessible?.has(trip)) continue;
      found.trip = trip;
      found.slot = slot;
      found.time = dep;
      best = dep;
      ok = true;
      break;
    }
  }
  return ok;
}

/** Poslední jedoucí spoj s příjezdem na pozici `pos` nejpozději v `deadline` a po `after`. */
function latestTrip(c: Context, p: Pattern, pi: number, pos: number, deadline: number, after: number): boolean {
  const at = 2 * pos;
  const { profiles, profileOf } = p;
  let best = after;
  let ok = false;
  for (let slot = 0; slot < c.trips.length; slot++) {
    const list = c.trips[slot][pi];
    const n = list.length;
    if (!n) continue;
    const starts = c.starts[slot][pi];
    const rel = deadline - c.dayBase[slot];
    const first = list[0];
    if (starts[first] + profiles[profileOf[first]][at] > rel) continue;
    const last = list[n - 1];
    if (c.dayBase[slot] + starts[last] + profiles[profileOf[last]][at] <= best) continue;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const t = list[mid];
      if (starts[t] + profiles[profileOf[t]][at] <= rel) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo - 1; i >= 0; i--) {
      const trip = list[i];
      const arr = c.dayBase[slot] + starts[trip] + profiles[profileOf[trip]][at];
      if (arr <= best) break;
      if (c.o.wheelchair && p.notAccessible?.has(trip)) continue;
      found.trip = trip;
      found.slot = slot;
      found.time = arr;
      best = arr;
      ok = true;
      break;
    }
  }
  return ok;
}

/** Odjezdové okamžiky z bodu A v okně, od nejpozdějšího. */
function departureEvents(c: Context, access: Access[], from: number, to: number): Array<[number, Access[]]> {
  const events = new Map<number, Access[]>();
  for (const a of access) {
    if (!stopOk(c, a.stop)) continue;
    const sp = c.tt.stopPatterns[a.stop];
    for (let j = 0; j < sp.length; j += 2) {
      const pi = sp[j];
      const pos = sp[j + 1];
      if (!c.usable[pi]) continue;
      const p = c.tt.patterns[pi];
      if (pos === p.stops.length - 1 || (p.flags && p.flags[pos] & FLAG_NO_BOARD)) continue;
      const at = 2 * pos + 1;
      for (let slot = 0; slot < c.trips.length; slot++) {
        const list = c.trips[slot][pi];
        const starts = c.starts[slot][pi];
        const rel = from + a.sec - c.dayBase[slot];
        let lo = 0;
        let hi = list.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          const t = list[mid];
          if (starts[t] + p.profiles[p.profileOf[t]][at] < rel) lo = mid + 1;
          else hi = mid;
        }
        for (let i = lo; i < list.length; i++) {
          const t = list[i];
          const leave = c.dayBase[slot] + starts[t] + p.profiles[p.profileOf[t]][at] - a.sec;
          if (leave > to) break;
          const key = Math.max(from, leave - (leave % BUCKET_SEC));
          let list2 = events.get(key);
          if (!list2) events.set(key, (list2 = []));
          if (list2[list2.length - 1] !== a) list2.push(a);
        }
      }
    }
  }
  return [...events].sort((x, y) => y[0] - x[0]);
}

/**
 * Stav jednoho intervalového hledání. Kroky jsou samostatné metody schválně:
 * jedna obří funkce s vnořenými smyčkami se v prohlížeči neustále deoptimalizuje
 * a hledání je pak o řád pomalejší.
 */
class RangeState {
  private readonly c: Context;
  private readonly rounds: number;
  /** best[k][zastávka] = nejdřívější příjezd s nejvýš k jízdami (napříč odjezdy). */
  private readonly best: Float64Array[];
  private readonly labels: Array<Array<Label | undefined>>;
  private readonly target: number[];
  private readonly exit: Array<Access | undefined>;
  /** Od které pozice projít vzor v tomto kole (-1 = neprocházet). */
  private readonly queue: Int32Array;
  private readonly queued: number[] = [];
  private readonly isMarked: Uint8Array;
  private marked: number[] = [];
  private readonly isNext: Uint8Array;
  private next: number[] = [];
  private readonly rideLabel: Array<Label | undefined>;
  private ridden: number[] = [];
  readonly results: RawJourney[] = [];

  constructor(c: Context, egress: Access[]) {
    const n = c.tt.stops.length;
    this.c = c;
    this.rounds = c.o.maxRides;
    this.best = Array.from({ length: this.rounds + 1 }, () => new Float64Array(n).fill(Infinity));
    this.labels = Array.from({ length: this.rounds + 1 }, () => new Array<Label | undefined>(n).fill(undefined));
    this.target = new Array<number>(this.rounds + 1).fill(Infinity);
    this.exit = new Array<Access | undefined>(n).fill(undefined);
    for (const e of egress) if (stopOk(c, e.stop)) this.exit[e.stop] = e;
    this.queue = new Int32Array(c.tt.patterns.length).fill(-1);
    this.isMarked = new Uint8Array(n);
    this.isNext = new Uint8Array(n);
    this.rideLabel = new Array<Label | undefined>(n).fill(undefined);
  }

  /** Jeden odjezdový okamžik: vyrazit v `leave` k zastávkám `starts`. */
  run(leave: number, starts: Access[]): void {
    for (const a of starts) {
      const time = leave + a.sec;
      if (time >= this.best[0][a.stop]) continue;
      this.improve(0, a.stop, {
        time,
        rides: 0,
        link: null,
        leg: { kind: 'walk', fromStop: -1, toStop: a.stop, dep: leave, arr: time, meters: a.meters },
      });
    }
    for (let k = 1; k <= this.rounds && this.next.length; k++) {
      this.startRound();
      for (let i = 0; i < this.queued.length; i++) this.scan(this.queued[i], k);
      this.queued.length = 0;
      this.walk(k);
      this.arrive(k);
    }
    for (const s of this.marked) this.isMarked[s] = 0;
    this.marked = [];
    for (const s of this.next) this.isNext[s] = 0;
    this.next = [];
  }

  private improve(k: number, stop: number, label: Label): void {
    for (let j = k; j <= this.rounds && label.time < this.best[j][stop]; j++) {
      this.best[j][stop] = label.time;
      this.labels[j][stop] = label;
    }
    if (!this.isNext[stop]) {
      this.isNext[stop] = 1;
      this.next.push(stop);
    }
  }

  /** Zlepšené zastávky z minulého kola a vzory, které jimi projíždějí. */
  private startRound(): void {
    const { queue, queued, isMarked, isNext } = this;
    const { usable, tt } = this.c;
    for (const s of this.marked) isMarked[s] = 0;
    this.marked = this.next;
    this.next = [];
    for (const stop of this.marked) {
      isMarked[stop] = 1;
      isNext[stop] = 0;
      const sp = tt.stopPatterns[stop];
      for (let j = 0; j < sp.length; j += 2) {
        const pi = sp[j];
        if (!usable[pi]) continue;
        if (queue[pi] < 0) {
          queue[pi] = sp[j + 1];
          queued.push(pi);
        } else if (sp[j + 1] < queue[pi]) {
          queue[pi] = sp[j + 1];
        }
      }
    }
  }

  private scan(pi: number, k: number): void {
    const c = this.c;
    const p = c.tt.patterns[pi];
    const stops = p.stops;
    const flags = p.flags;
    const reached = this.best[k];
    const before = this.labels[k - 1];
    const isMarked = this.isMarked;
    const limit = this.target[k];
    let trip = -1;
    let slot = 0;
    let base = 0;
    let profile: Int32Array = p.profiles[0];
    let boardPos = 0;
    let boardLabel: Label | null = null;
    for (let pos = this.queue[pi]; pos < stops.length; pos++) {
      const stop = stops[pos];
      const flag = flags === null ? 0 : flags[pos];
      if (trip >= 0 && (flag & FLAG_NO_ALIGHT) === 0) {
        const arr = base + profile[2 * pos];
        if (arr < reached[stop] && arr < limit && stopOk(c, stop)) {
          this.ride(k, stop, {
            time: arr,
            rides: k,
            link: boardLabel,
            leg: {
              kind: 'ride', pattern: pi, trip, day: c.o.days[slot], fromPos: boardPos, toPos: pos,
              fromStop: stops[boardPos], toStop: stop,
              dep: base + profile[2 * boardPos + 1], arr,
              delay: c.o.live?.get(c.o.days[slot])?.get(pi)?.get(trip) ?? undefined,
            },
          });
        }
      }
      // Nastoupit má smysl jen tam, kde se v minulém kole něco zlepšilo.
      if (isMarked[stop] === 0 || (flag & FLAG_NO_BOARD) !== 0) continue;
      const at = before[stop];
      if (at === undefined || !stopOk(c, stop)) continue;
      // Přestup metro → metro má chůzi změřenou a další vlak jede za chvíli:
      // rezerva by jen zahodila spoj, který se normálně stihá.
      const measured = at.leg.kind === 'walk' && at.leg.fromStop >= 0 && c.tt.stops[at.leg.fromStop].metro && c.tt.stops[stop].metro;
      const ready = at.time + (at.rides > 0 && !measured ? c.o.slackSec : 0);
      const current = trip < 0 ? Infinity : base + profile[2 * pos + 1];
      if (ready <= current && ready < limit && earliestTrip(c, p, pi, pos, ready, current)) {
        trip = found.trip;
        slot = found.slot;
        base = c.dayBase[slot] + c.starts[slot][pi][trip];
        profile = p.profiles[p.profileOf[trip]];
        boardPos = pos;
        boardLabel = at;
      }
    }
    this.queue[pi] = -1;
  }

  private ride(k: number, stop: number, label: Label): void {
    this.improve(k, stop, label);
    if (this.rideLabel[stop] === undefined) this.ridden.push(stop);
    this.rideLabel[stop] = label;
  }

  /** Pěší přestupy jen z toho, kam se v tomto kole dojelo (chůze se neřetězí). */
  private walk(k: number): void {
    const c = this.c;
    const reached = this.best[k];
    const limit = this.target[k];
    for (const stop of this.ridden) {
      const label = this.rideLabel[stop]!;
      this.rideLabel[stop] = undefined;
      const foot = c.tt.footpaths[stop];
      for (let j = 0; j < foot.length; j += 2) {
        const to = foot[j];
        const arr = label.time + foot[j + 1];
        if (arr < reached[to] && arr < limit && stopOk(c, to)) {
          this.improve(k, to, {
            time: arr,
            rides: k,
            link: label,
            leg: { kind: 'walk', fromStop: stop, toStop: to, dep: label.time, arr },
          });
        }
      }
    }
    this.ridden = [];
  }

  /** Zlepšil se v tomto kole příjezd do cíle? Pak si spojení ulož. */
  private arrive(k: number): void {
    const reached = this.best[k];
    let time = this.target[k];
    let via: Label | undefined;
    for (const stop of this.next) {
      const e = this.exit[stop];
      if (e === undefined) continue;
      const t = reached[stop] + e.sec;
      if (t < time) {
        time = t;
        via = this.labels[k][stop];
      }
    }
    if (via === undefined) return;
    for (let j = k; j <= this.rounds && time < this.target[j]; j++) this.target[j] = time;
    const last = via.leg.toStop;
    const e = this.exit[last]!;
    const legs: Leg[] = [];
    for (let l: Label | null = via; l; l = l.link) legs.push(l.leg);
    legs.reverse();
    legs.push({ kind: 'walk', fromStop: last, toStop: -1, dep: via.time, arr: time, meters: e.meters });
    this.results.push({ legs, depart: legs[0].dep, arrive: time, rides: via.rides });
  }
}

/**
 * Všechna potřebná spojení s odjezdem z A mezi `from` a `to`: žádné z nich
 * nejde nahradit jiným, které vyrazí později, dorazí nejpozději stejně a nemá
 * víc jízd.
 */
export function rangeSearch(
  tt: Timetable,
  from: number,
  to: number,
  access: Access[],
  egress: Access[],
  o: SearchOptions,
): RawJourney[] {
  const c = contextOf(tt, o);
  const state = new RangeState(c, egress);
  for (const [leave, starts] of departureEvents(c, access, from, to)) state.run(leave, starts);
  return state.results;
}

/**
 * Pro každou zastávku nejpozdější odjezd, se kterým se ještě stihne cíl v `arrive`.
 */
export function latestDepartures(
  tt: Timetable,
  arrive: number,
  egress: Access[],
  o: SearchOptions,
): Map<number, { dep: number; rides: number }> {
  const c = contextOf(tt, o);
  const n = tt.stops.length;
  const time = new Float64Array(n).fill(-Infinity);
  /** Stav po minulém kole, ze kterého se v tomto kole přestupuje. */
  const previous = new Float64Array(n).fill(-Infinity);
  const rides = new Int8Array(n);
  const queue = new Int32Array(tt.patterns.length).fill(-1);
  const queued: number[] = [];
  const isNext = new Uint8Array(n);
  let marked: number[] = [];
  let next: number[] = [];

  const set = (stop: number, t: number, k: number): void => {
    time[stop] = t;
    rides[stop] = k;
    if (!isNext[stop]) {
      isNext[stop] = 1;
      next.push(stop);
    }
  };

  for (const e of egress) {
    if (!stopOk(c, e.stop) || arrive - e.sec <= previous[e.stop]) continue;
    previous[e.stop] = time[e.stop] = arrive - e.sec;
    marked.push(e.stop);
  }

  for (let k = 1; k <= o.maxRides && marked.length; k++) {
    for (const stop of marked) {
      const sp = tt.stopPatterns[stop];
      for (let j = 0; j < sp.length; j += 2) {
        const pi = sp[j];
        if (!c.usable[pi]) continue;
        if (queue[pi] < 0) queued.push(pi);
        if (sp[j + 1] > queue[pi]) queue[pi] = sp[j + 1];
      }
    }
    const reached: number[] = [];
    for (const pi of queued) {
      const p = tt.patterns[pi];
      let trip = -1;
      let base = 0;
      let profile: Int32Array = p.profiles[0];
      for (let pos = queue[pi]; pos >= 0; pos--) {
        const stop = p.stops[pos];
        const flag = p.flags ? p.flags[pos] : 0;
        if (trip >= 0 && !(flag & FLAG_NO_BOARD) && stopOk(c, stop)) {
          const dep = base + profile[2 * pos + 1];
          if (dep > time[stop]) {
            set(stop, dep, k);
            reached.push(stop);
          }
        }
        if (previous[stop] > -Infinity && !(flag & FLAG_NO_ALIGHT) && stopOk(c, stop)) {
          const deadline = previous[stop] - (k > 1 ? o.slackSec : 0);
          const current = trip < 0 ? -Infinity : base + profile[2 * pos];
          if (deadline >= current && latestTrip(c, p, pi, pos, deadline, current)) {
            trip = found.trip;
            base = c.dayBase[found.slot] + c.starts[found.slot][pi][trip];
            profile = p.profiles[p.profileOf[trip]];
          }
        }
      }
      queue[pi] = -1;
    }
    queued.length = 0;

    for (const stop of reached) {
      const foot = tt.footpaths[stop];
      for (let j = 0; j < foot.length; j += 2) {
        const from = foot[j];
        const t = time[stop] - foot[j + 1];
        if (t > time[from] && stopOk(c, from)) set(from, t, rides[stop]);
      }
    }
    marked = next;
    next = [];
    for (const s of marked) {
      isNext[s] = 0;
      previous[s] = time[s];
    }
  }
  const out = new Map<number, { dep: number; rides: number }>();
  for (let i = 0; i < n; i++) {
    if (rides[i] > 0) out.set(i, { dep: time[i], rides: rides[i] });
  }
  return out;
}
