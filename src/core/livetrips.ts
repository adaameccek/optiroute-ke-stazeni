/**
 * Živá data napojená na jízdní řád: ke každému vozu a záznamu z odjezdové
 * tabule se najde konkrétní spoj. Z toho vzniká vrstva zpoždění, se kterou
 * počítá přímo hledání.
 */
import { arrivalAt, departureAt, type Timetable } from './timetable';

/**
 * Vůz z `/api/golemio?vehicles=1`: linka, odjezd spoje z výchozí, zpoždění (s),
 * zrušený, lat, lng, čas polohy, poslední zastávka, stav, cílový nápis.
 */
export type VehicleRow = [
  string, number, number | null, number, number, number, number | null, string | null, string | null, string | null,
];

/** Záznam z odjezdové tabule zastávky. */
export interface BoardRow {
  stopId: string;
  line: string;
  /** Odjezd podle řádu (epoch s). */
  scheduled: number;
  delaySec: number | null;
  canceled: boolean;
}

/** Očekávané zastavení vlaku: pořadí, kód stanice (nebo ''), příjezd a odjezd (epoch s, 0 = nic). */
export type TrainStop = [number, string, number, number];

/** Vlak z `/api/vlaky`: číslo, nejbližší zastavení a případně poloha [lat, lng, čas]. */
export interface TrainRow {
  number: string;
  stops: TrainStop[];
  position?: [number, number, number];
}

export interface LiveTrip {
  /** Zpoždění v sekundách (záporné = náskok), null = vůz ho neposílá. */
  delay: number | null;
  canceled: boolean;
  /** Poloha, jen u vozů, které ji hlásí. */
  lat?: number;
  lng?: number;
  at?: number;
  lastStopId?: string;
}

/** Klíč spoje: vzor.spoj.den (den = index do jízdního řádu). */
export const tripKey = (pattern: number, trip: number, day: number): string => `${pattern}.${trip}.${day}`;

/** O kolik se v hledání posune spoj; `null` = nejede. Den → vzor → spoj. */
export type Overlay = Map<number, Map<number, Map<number, number | null>>>;

const MAX_LATE = 3600;
const MAX_EARLY = 180;

/** Drobné odchylky hledání ignoruje; náskok jen do tří minut, vozy na zastávkách čekají. */
export function appliedDelay(delay: number): number {
  if (delay >= 20) return Math.min(delay, MAX_LATE);
  if (delay <= -60) return Math.max(delay, -MAX_EARLY);
  return 0;
}

interface Found {
  pattern: number;
  trip: number;
  day: number;
}

const byLine = new WeakMap<Timetable, Map<string, number[]>>();

function patternsOf(tt: Timetable, line: string): number[] {
  let index = byLine.get(tt);
  if (!index) {
    index = new Map();
    for (let pi = 0; pi < tt.patterns.length; pi++) {
      const name = tt.routes[tt.patterns[pi].route].name;
      const list = index.get(name);
      if (list) list.push(pi);
      else index.set(name, [pi]);
    }
    byLine.set(tt, index);
  }
  return index.get(line) ?? [];
}

/** První spoj s `starts >= from`. */
function lowerBound(starts: Int32Array, from: number): number {
  let lo = 0;
  let hi = starts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (starts[mid] < from) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * Spoj jedoucí linkou `line`, který má na pozici `pos(pattern)` odjezd v čase
 * `when` (± půl minuty). `score` rozhoduje mezi směry; -1 kandidáta zahodí.
 */
function findTrip(
  tt: Timetable,
  line: string,
  when: number,
  positions: (pattern: number) => number[],
  score: (pattern: number, trip: number) => number,
): Found | null {
  let best: Found | null = null;
  let bestScore = -1;
  for (const pi of patternsOf(tt, line)) {
    const p = tt.patterns[pi];
    for (const pos of positions(pi)) {
      for (let day = 0; day < tt.days.length; day++) {
        const rel = when - tt.dayBase[day];
        if (rel < 0 || rel > 32 * 3600) continue;
        // Odjezd z výchozí je nejvýš pár hodin před odjezdem z kterékoli pozice.
        for (let t = lowerBound(p.starts, rel - (pos === 0 ? 30 : 6 * 3600)); t < p.starts.length && p.starts[t] <= rel + 30; t++) {
          const dep = p.starts[t] + p.profiles[p.profileOf[t]][2 * pos + 1];
          const off = Math.abs(dep - rel);
          if (off > 30 || !(tt.masks[p.serviceOf[t]] & (1 << day))) continue;
          const s = score(pi, t);
          if (s < 0) continue;
          const total = s * 100 - off;
          if (total > bestScore) {
            bestScore = total;
            best = { pattern: pi, trip: t, day };
          }
        }
      }
    }
  }
  return best;
}

export function matchVehicle(tt: Timetable, row: VehicleRow): Found | null {
  const [line, start, , , , , , lastStop, , headsign] = row;
  return findTrip(
    tt,
    line,
    start,
    () => [0],
    (pi, trip) => {
      const p = tt.patterns[pi];
      // Vůz, který projel zastávkou mimo tenhle vzor, jede jinou variantu.
      if (lastStop && !p.stops.some((s) => tt.stops[s].id === lastStop)) return -1;
      return (p.headsignOf?.get(trip) ?? p.headsign) === headsign ? 2 : 1;
    },
  );
}

export function matchBoard(tt: Timetable, row: BoardRow): Found | null {
  return findTrip(
    tt,
    row.line,
    row.scheduled,
    (pi) => {
      const out: number[] = [];
      tt.patterns[pi].stops.forEach((s, pos) => {
        if (tt.stops[s].id === row.stopId) out.push(pos);
      });
      return out;
    },
    () => 1,
  );
}

const byNumber = new WeakMap<Timetable, Map<string, Array<[number, number]>>>();

/** Číslo vlaku ze jména spoje: „rj 1009, RegioJet“ → „1009“. */
export function trainNumber(name: string): string {
  return name.split(',')[0].match(/\d+/g)?.pop() ?? '';
}

function tripsByNumber(tt: Timetable): Map<string, Array<[number, number]>> {
  let index = byNumber.get(tt);
  if (!index) {
    index = new Map();
    for (let pi = 0; pi < tt.patterns.length; pi++) {
      const p = tt.patterns[pi];
      if (tt.routes[p.route].vehicle !== 'train' || !p.trainNames) continue;
      for (const [trip, name] of p.trainNames) {
        const n = trainNumber(name);
        const list = index.get(n);
        if (list) list.push([pi, trip]);
        else if (n) index.set(n, [[pi, trip]]);
      }
    }
    byNumber.set(tt, index);
  }
  return index;
}

/** Spoj a zpoždění vlaku: porovnává očekávaný čas s řádem na téže zastávce. */
export function matchTrain(tt: Timetable, row: TrainRow): (Found & { delay: number | null; stop: string | null }) | null {
  let best: (Found & { delay: number | null; stop: string | null }) | null = null;
  let bestOff = 3 * 3600;
  for (const [pi, trip] of tripsByNumber(tt).get(row.number) ?? []) {
    const p = tt.patterns[pi];
    const sequences = p.sequencesOf?.get(trip);
    for (const [seq, code, arr, dep] of row.stops) {
      let pos = code ? p.stops.findIndex((s) => tt.stops[s].id.endsWith(`:${code}`)) : -1;
      if (pos < 0) pos = sequences ? sequences.indexOf(seq) : seq - 1;
      if (pos < 0 || pos >= p.stops.length) continue;
      const expected = arr || dep;
      if (!expected) continue;
      for (let day = 0; day < tt.days.length; day++) {
        if (!(tt.masks[p.serviceOf[trip]] & (1 << day))) continue;
        const planned = arr ? arrivalAt(tt, p, trip, pos, day) : departureAt(tt, p, trip, pos, day);
        const off = Math.abs(expected - planned);
        if (off >= bestOff) continue;
        bestOff = off;
        best = { pattern: pi, trip, day, delay: expected - planned, stop: tt.stops[p.stops[Math.max(0, pos - 1)]].id };
      }
      break;
    }
  }
  return best;
}

export interface LiveIndex {
  /** Podle `tripKey`. */
  trips: Map<string, LiveTrip>;
  overlay: Overlay;
}

/** Spojí tabule a polohy vozů; poloha vozu je přesnější, tak má přednost. */
export function buildLive(tt: Timetable, vehicles: VehicleRow[], boards: BoardRow[], trains: TrainRow[] = [], now = Date.now() / 1000): LiveIndex {
  const trips = new Map<string, LiveTrip>();
  const found = new Map<string, Found>();
  const put = (f: Found, live: LiveTrip): void => {
    const key = tripKey(f.pattern, f.trip, f.day);
    const known = trips.get(key);
    found.set(key, f);
    trips.set(key, {
      ...known,
      ...live,
      delay: live.delay ?? known?.delay ?? null,
      canceled: live.canceled || !!known?.canceled,
    });
  };
  // Celorepubliková data vlaků jsou základ; pražské polohy z Golemio je níž přebijí.
  for (const row of trains) {
    const f = matchTrain(tt, row);
    if (!f) continue;
    const [lat, lng, at] = row.position ?? [];
    put(f, { delay: f.delay, canceled: false, lat, lng, at: at ?? (lat === undefined ? undefined : now), lastStopId: f.stop ?? undefined });
  }
  for (const row of boards) {
    const f = matchBoard(tt, row);
    if (f) put(f, { delay: row.delaySec, canceled: row.canceled });
  }
  for (const row of vehicles) {
    const f = matchVehicle(tt, row);
    if (!f) continue;
    const [, , delay, canceled, lat, lng, at, lastStop] = row;
    put(f, { delay, canceled: !!canceled, lat, lng, at: at ?? undefined, lastStopId: lastStop ?? undefined });
  }
  const overlay: Overlay = new Map();
  for (const [key, f] of found) {
    const live = trips.get(key)!;
    if (!live.canceled && live.delay === null) continue;
    let day = overlay.get(f.day);
    if (!day) overlay.set(f.day, (day = new Map()));
    let pattern = day.get(f.pattern);
    if (!pattern) day.set(f.pattern, (pattern = new Map()));
    pattern.set(f.trip, live.canceled ? null : appliedDelay(live.delay!));
  }
  return { trips, overlay };
}
