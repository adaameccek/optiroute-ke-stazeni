/**
 * Model veřejné dopravy: síť zastávek a linek, vyhledání spojení
 * s čekáním a přestupy (časově závislé, dle jízdního řádu) a rychlý
 * očekávaný model pro hromadné zónové výpočty.
 */
import { destinationPoint, bearingDeg, haversineKm, lerpPoint } from './geo';
import { pesiKmVSiti } from './water';
import {
  expectedWaitAtMin,
  expectedWaitMin,
  lineDepartureMinutes,
  msFromPragueLocalCached,
  nextDeparture,
  pragueDateCached,
  pragueMinutesOfDay,
} from './time';
import type { LatLng, TransitLine, TransitNetwork, TransitStop } from './types';

/** Názvy ikon (viz src/ui/icons.ts) pro typy vozidel. */
export const VEHICLE_ICON: Record<string, string> = {
  bus: 'bus',
  tram: 'tram',
  metro: 'train',
  train: 'train',
  ferry: 'ferry',
};

/* ------------------------------------------------------------------ */
/* Demo síť                                                            */
/* ------------------------------------------------------------------ */

const STOP_NAMES = [
  'Nádraží', 'Náměstí', 'U Parku', 'Škola', 'Stadion', 'Nemocnice', 'U Mostu',
  'Sídliště', 'Vodárna', 'Divadlo', 'Knihovna', 'U Lípy', 'Tržnice', 'Zahrady',
  'Pivovar', 'Kostel', 'U Rybníka', 'Výhledy', 'Brána', 'Dvůr', 'Mlýn', 'Lom',
  'Polní', 'Vyhlídka', 'Přístav', 'Kasárna', 'Obora', 'Souhvězdí', 'Lužiny', 'Habrová',
];

/** Deterministický pseudonáhodný generátor (mulberry32) - stabilní demo síť pro dané A/B. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Vytvoří věrohodnou demo síť MHD kolem koridoru A-B.
 * Je deterministická (stejná A/B → stejná síť) a transparentně označená
 * jako odhad. Slouží jako fallback, když uživatel nezadá vlastní linky.
 */
export function buildDemoNetwork(a: LatLng, b: LatLng): TransitNetwork {
  const dist = haversineKm(a, b);
  const empty: TransitNetwork = {
    stops: [],
    lines: [],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'demo',
  };
  if (dist < 0.4 || dist > 400) return empty; // moc krátké / extrémní - MHD nedává smysl

  const seed = Math.round((a.lat * 7919 + a.lng * 104729 + b.lat * 1299709 + b.lng * 15485863) * 1000);
  const rand = rng(seed);
  const nameAt = (i: number): string =>
    STOP_NAMES[i % STOP_NAMES.length] + (i >= STOP_NAMES.length ? ` ${Math.floor(i / STOP_NAMES.length) + 1}` : '');

  const stops: TransitStop[] = [];
  const lines: TransitLine[] = [];
  let stopSeq = 0;
  let nameSeq = Math.floor(rand() * STOP_NAMES.length);

  const addStop = (p: LatLng): TransitStop => {
    const s: TransitStop = {
      id: `demo-s${stopSeq++}`,
      name: nameAt(nameSeq++),
      lat: p.lat,
      lng: p.lng,
    };
    stops.push(s);
    return s;
  };

  const brg = bearingDeg(a, b);
  const perp = (brg + 90) % 360;

  // Dálkový scénář: jedna „vlaková" linka s řidšími zastávkami.
  const longHaul = dist > 25;
  const trunkSpacing = longHaul ? Math.max(6, dist / 7) : Math.max(0.55, Math.min(1.0, dist / 7));
  const trunkSpeed = longHaul ? 80 : dist > 6 ? 32 : 20;
  const vehicle = longHaul ? 'train' : dist > 6 ? 'metro' : 'tram';

  // Páteřní linka podél koridoru, mírně zvlněná, přesahuje A i B.
  const trunkIds: string[] = [];
  const over = trunkSpacing * 0.8;
  const total = dist + 2 * over;
  const nTrunk = Math.min(24, Math.max(3, Math.round(total / trunkSpacing) + 1));
  const start = destinationPoint(a, (brg + 180) % 360, over);
  for (let i = 0; i < nTrunk; i++) {
    const along = (total * i) / (nTrunk - 1);
    const base = destinationPoint(start, brg, along);
    const wobble = Math.sin(i * 1.7 + rand() * 3) * Math.min(0.35, dist * 0.03);
    const p = wobble !== 0 ? destinationPoint(base, perp, wobble) : base;
    trunkIds.push(addStop(p).id);
  }
  lines.push({
    id: 'demo-trunk',
    name: longHaul ? 'R1' : dist > 6 ? 'M1' : 'T1',
    vehicle,
    color: '#d6293a',
    stopIds: trunkIds,
    headwayMin: longHaul ? 30 : dist > 6 ? 5 : 8,
    firstDep: '04:50',
    lastDep: longHaul ? '22:30' : '23:40',
    speedKmh: trunkSpeed,
    dwellMin: longHaul ? 1.5 : 0.5,
    costFlat: longHaul ? Math.round(40 + dist * 1.6) : 30,
    emissionsPerKm: longHaul ? 30 : 35,
    comfort: longHaul ? 4 : 3,
    accessible: true,
    bidirectional: true,
  });

  // Příčné napaječe (jen pro městská měřítka) - kříží koridor ve ⅓ a ⅔.
  if (!longHaul && dist >= 1.2) {
    const feeders: Array<{ t: number; name: string; color: string }> = [
      { t: 0.3, name: '12', color: '#1d7ff0' },
      { t: 0.68, name: '23', color: '#0b8f4d' },
    ];
    for (const f of feeders) {
      const center = lerpPoint(a, b, f.t);
      const ids: string[] = [];
      const half = Math.min(4, Math.max(2, Math.round(dist / 2)));
      const spacing = Math.max(0.45, Math.min(0.8, dist / 8));
      for (let i = -half; i <= half; i++) {
        if (i === 0) {
          // Sdílená přestupní zastávka s páteří, pokud je poblíž.
          let nearest: TransitStop | null = null;
          let best = Infinity;
          for (const sid of trunkIds) {
            const s = stops.find((x) => x.id === sid)!;
            const d = haversineKm(s, center);
            if (d < best) {
              best = d;
              nearest = s;
            }
          }
          if (nearest && best < spacing * 0.7) {
            ids.push(nearest.id);
            continue;
          }
        }
        const angle = i < 0 ? (perp + 180) % 360 : perp;
        const p = destinationPoint(center, angle, Math.abs(i) * spacing);
        ids.push(addStop(p).id);
      }
      lines.push({
        id: `demo-feeder-${f.name}`,
        name: f.name,
        vehicle: 'bus',
        color: f.color,
        stopIds: ids,
        headwayMin: 10 + Math.round(rand() * 5),
        firstDep: '05:10',
        lastDep: '23:00',
        speedKmh: 21,
        dwellMin: 0.4,
        costFlat: 30,
        emissionsPerKm: 60,
        comfort: 3,
        accessible: rand() > 0.3,
        bidirectional: true,
      });
    }
  }

  return {
    stops,
    lines,
    maxAccessKm: longHaul ? 8 : 1.2,
    transferMin: 3,
    source: 'demo',
  };
}

/* ------------------------------------------------------------------ */
/* Pomocné struktury nad sítí                                          */
/* ------------------------------------------------------------------ */

export interface LineRun {
  line: TransitLine;
  /** Zastávky v pořadí jízdy tohoto směru. */
  stops: TransitStop[];
  /** Kumulativní čas od výchozí zastávky směru (min). */
  offsetsMin: number[];
  /** Kumulativní vzdálenost (km). */
  offsetsKm: number[];
  dir: 1 | -1;
}

/** Rozvine linky na jednosměrné „runy" s kumulativními časy. */
export function buildRuns(net: TransitNetwork): LineRun[] {
  const byId = new Map(net.stops.map((s) => [s.id, s]));
  const runs: LineRun[] = [];
  for (const line of net.lines) {
    const seq = line.stopIds.map((id) => byId.get(id)).filter((s): s is TransitStop => !!s);
    if (seq.length < 2) continue;
    const dirs: Array<[TransitStop[], 1 | -1]> = [[seq, 1]];
    if (line.bidirectional) dirs.push([[...seq].reverse(), -1]);
    for (const [stopsDir, dir] of dirs) {
      const offsetsMin = [0];
      const offsetsKm = [0];
      for (let i = 1; i < stopsDir.length; i++) {
        const d = haversineKm(stopsDir[i - 1], stopsDir[i]) * 1.15; // mírná nepřímost kolejí/ulic
        offsetsKm.push(offsetsKm[i - 1] + d);
        offsetsMin.push(offsetsMin[i - 1] + (d / line.speedKmh) * 60 + line.dwellMin);
      }
      runs.push({ line, stops: stopsDir, offsetsMin, offsetsKm, dir });
    }
  }
  return runs;
}

/* ------------------------------------------------------------------ */
/* Přesné vyhledání spojení (časově závislé)                            */
/* ------------------------------------------------------------------ */

export interface PtLeg {
  kind: 'access' | 'wait' | 'ride' | 'transfer' | 'egress';
  line?: TransitLine;
  fromStop?: TransitStop;
  toStop?: TransitStop;
  /** Zastávky projeté na úseku (pro geometrii). */
  viaStops?: TransitStop[];
  startMs: number;
  endMs: number;
  distanceKm: number;
}

export interface PtJourney {
  legs: PtLeg[];
  departMs: number;
  arriveMs: number;
  waitMin: number;
  rideKm: number;
  accessKm: number;
  egressKm: number;
  transfers: number;
  /** Linky použité na trase. */
  linesUsed: TransitLine[];
  accessible: boolean;
}

type LabelVia =
  | { type: 'access'; km: number }
  | { type: 'walk'; fromIdx: number; km: number }
  | {
      type: 'ride';
      run: LineRun;
      boardIdx: number; // index v run.stops
      alightIdx: number;
      depMs: number;
      waitBefore: number;
    }
  | null;

interface Label {
  stopIdx: number;
  boardings: number;
  timeMs: number;
  waitMin: number;
  prev: Label | null;
  via: LabelVia;
}

/** Minimální řetěz uzlů, který potřebuje reconstruct (společný pro Label i MLabel). */
interface PathNode {
  stopIdx: number;
  timeMs: number;
  prev: PathNode | null;
  via: LabelVia;
}

const MAX_BOARDINGS = 3;
const WALK_TRANSFER_KM = 0.35;

/* ------------------------------------------------------------------ */
/* Prostorový index zastávek (mřížkové koše)                            */
/*                                                                      */
/* U reálných sítí (PID ~3 400 zastávek) by O(n²) párování zastávek     */
/* bylo ~11M výpočtů na každý přepočet. Koše ~2 km srazí hledání        */
/* sousedů na O(n × konstanta).                                         */
/* ------------------------------------------------------------------ */

const BUCKET_DEG = 0.02; // ~2,2 km

type StopIndex = Map<string, number[]>;

function buildStopIndex(stops: TransitStop[]): StopIndex {
  const index: StopIndex = new Map();
  for (let i = 0; i < stops.length; i++) {
    const key = `${Math.floor(stops[i].lat / BUCKET_DEG)}:${Math.floor(stops[i].lng / BUCKET_DEG)}`;
    const arr = index.get(key);
    if (arr) arr.push(i);
    else index.set(key, [i]);
  }
  return index;
}

/** Indexy zastávek do vzdálenosti radiusKm od bodu (přes okolní koše). */
function nearbyStops(p: LatLng, stops: TransitStop[], index: StopIndex, radiusKm: number): number[] {
  // Dělíme nejmenším km/° (zeměpisná délka na severu ČR ~70 km/°), aby koš pokryl
  // celý kruh i na ose V-Z. Dřív /95 → span byl v ose V-Z ~25 % malý a vzdálené
  // zastávky se tiše nevracely (zóny catchment > 2 km, kombinované režimy).
  const degRadius = radiusKm / 70;
  const span = Math.max(1, Math.ceil(degRadius / BUCKET_DEG));
  const cLat = Math.floor(p.lat / BUCKET_DEG);
  const cLng = Math.floor(p.lng / BUCKET_DEG);
  const out: number[] = [];
  for (let dy = -span; dy <= span; dy++) {
    for (let dx = -span; dx <= span; dx++) {
      const arr = index.get(`${cLat + dy}:${cLng + dx}`);
      if (arr) out.push(...arr);
    }
  }
  return out;
}

/**
 * Najde nejrychlejší spojení MHD z origin do destination po čase departMs.
 * Přístup na zastávku jede rychlostí accessSpeed (pěšky / kolo / auto u P+R),
 * výstup vždy chůzí (walkSpeed). Vrací null, pokud spojení neexistuje.
 *
 * Algoritmus: časově závislá Dijkstra nad stavy (zastávka, počet nástupů)
 * s nástupem na nejbližší odjezd dle jízdního řádu - efektivní pro stovky
 * zastávek a připravená na více linek a přestupů.
 */
/**
 * Předpočítané struktury sítě pro vyhledávání - staví se JEDNOU per síť
 * (WeakMap dle identity zastávkového pole) a sdílí napříč přepočty.
 * U PID (~5 000 zastávek) šetří stovky ms na každém plánování.
 */
interface NetPrep {
  runs: LineRun[];
  idxOf: Map<string, number>;
  runsAtStop: Array<Array<{ run: LineRun; pos: number }>>;
  walkEdges: Array<Array<{ to: number; km: number }>>;
  spatial: StopIndex;
  /** Sdílené cache jízdních řádů (přežívají mezi přepočty). */
  lineDeps: Map<string, number[]>;
  depsAtPos: Map<string, number[]>;
  runKeys: Map<LineRun, string>;
}

const netPrepCache = new WeakMap<object, NetPrep>();

/**
 * Dvojice zastávek, mezi kterými se NEDÁ přejít pěšky, i když jsou blízko:
 * sousední zastávky přívozu. Přívoz existuje právě proto, že tam most není -
 * v PID jsou všechny přívozní dvojice 103 až 337 m od sebe, tedy pod prahem
 * pěšího přestupu. Bez tohohle appka „přejde Vltavu" za 2 minuty a loď
 * s intervalem 20-30 minut pak nikdy nevybere.
 *
 * Sdílené schválně: plánovač tenhle filtr měl, pole pro zóny ne, takže zóny
 * Vltavu pěšky přecházely a obě obrazovky si pro tentýž bod odporovaly.
 */
export function neprechodneDvojice(runs: LineRun[], idxOf: Map<string, number>): Set<string> {
  const out = new Set<string>();
  for (const run of runs) {
    if (run.line.vehicle !== 'ferry') continue;
    for (let p = 1; p < run.stops.length; p++) {
      const a = idxOf.get(run.stops[p - 1].id);
      const b = idxOf.get(run.stops[p].id);
      if (a === undefined || b === undefined) continue;
      out.add(a < b ? `${a}|${b}` : `${b}|${a}`);
    }
  }
  return out;
}


function prepareNet(net: TransitNetwork): NetPrep | null {
  const cached = netPrepCache.get(net.stops);
  if (cached) return cached;
  const runs = buildRuns(net);
  if (runs.length === 0) return null;
  const stops = net.stops;
  const idxOf = new Map(stops.map((s, i) => [s.id, i]));

  // Runy obsluhující zastávku (kromě poslední zastávky směru).
  const runsAtStop: Array<Array<{ run: LineRun; pos: number }>> = stops.map(() => []);
  for (const run of runs) {
    run.stops.forEach((s, pos) => {
      if (pos < run.stops.length - 1) {
        const i = idxOf.get(s.id);
        if (i !== undefined) runsAtStop[i].push({ run, pos });
      }
    });
  }

  const unwalkable = neprechodneDvojice(runs, idxOf);

  // Pěší přestupové hrany mezi blízkými zastávkami (přes prostorový index).
  const spatial = buildStopIndex(stops);
  const walkEdges: Array<Array<{ to: number; km: number }>> = stops.map(() => []);
  for (let i = 0; i < stops.length; i++) {
    for (const j of nearbyStops(stops[i], stops, spatial, WALK_TRANSFER_KM)) {
      if (j <= i) continue;
      if (unwalkable.has(`${i}|${j}`)) continue;
      // Voda: dvě zastávky přes řeku jsou vzdušně blízko, pěšky ale ne.
      // Filtr `unwalkable` výš řeší jen přívozy, tedy i sítě bez dat o vodě
      // (Brno); tenhle krok navíc chytí každou dvojici přes Vltavu.
      const km = pesiKmVSiti(stops[i], stops[j], WALK_TRANSFER_KM);
      if (km > 0 && km <= WALK_TRANSFER_KM) {
        walkEdges[i].push({ to: j, km });
        walkEdges[j].push({ to: i, km });
      }
    }
  }

  const runKeys = new Map<LineRun, string>();
  runs.forEach((r, i) => runKeys.set(r, `${i}`));
  const prep: NetPrep = {
    runs,
    idxOf,
    runsAtStop,
    walkEdges,
    spatial,
    lineDeps: new Map(),
    depsAtPos: new Map(),
    runKeys,
  };
  netPrepCache.set(net.stops, prep);
  return prep;
}

/** Rotace seřazených odjezdů o offset (mod 1440) bez dalšího řazení - O(n). */
function rotateDeps(sortedBase: number[], offset: number): number[] {
  const off = ((offset % 1440) + 1440) % 1440;
  if (off === 0) return sortedBase;
  const split = 1440 - off; // hodnoty ≥ split se přetočí na začátek dne
  let lo = 0;
  let hi = sortedBase.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedBase[mid] < split) lo = mid + 1;
    else hi = mid;
  }
  const out = new Array<number>(sortedBase.length);
  let k = 0;
  for (let i = lo; i < sortedBase.length; i++) out[k++] = sortedBase[i] + off - 1440;
  for (let i = 0; i < lo; i++) out[k++] = sortedBase[i] + off;
  return out;
}

type DayInfo = Map<number, { startMs: number; simple: boolean; y: number; m: number; d: number }>;

/**
 * Nejbližší odjezd (ms) ≥ readyMs ze seřazených minut dne. U dnů BEZ změny
 * času (99 % roku) stačí binární hledání; DST dny jdou pomalou přesnou cestou.
 * `dayInfo` memoizuje převod dne (per hledání).
 */
function fastNextDeparture(readyMs: number, sortedDeps: number[], dayInfo: DayInfo): number | null {
  if (sortedDeps.length === 0) return null;
  const p = pragueDateCached(readyMs);
  const dayKey = (p.year * 13 + p.month) * 32 + p.day;
  let info = dayInfo.get(dayKey);
  if (!info) {
    const startMs = msFromPragueLocalCached(p.year, p.month, p.day, 0, 0);
    const nextStartMs = msFromPragueLocalCached(p.year, p.month, p.day + 1, 0, 0);
    info = { startMs, simple: nextStartMs - startMs === 86_400_000, y: p.year, m: p.month, d: p.day };
    dayInfo.set(dayKey, info);
  }
  if (!info.simple) return nextDeparture(readyMs, sortedDeps, true);
  const minutes = (readyMs - info.startMs) / 60_000 - 0.5; // tolerance ~30 s jako přesná cesta
  let lo = 0;
  let hi = sortedDeps.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sortedDeps[mid] < minutes) lo = mid + 1;
    else hi = mid;
  }
  if (lo < sortedDeps.length) return info.startMs + sortedDeps[lo] * 60_000;
  const dep0 = sortedDeps[0];
  return msFromPragueLocalCached(info.y, info.m, info.d + 1, Math.floor(dep0 / 60), dep0 % 60);
}

/** Seřazené odjezdy z pozice `pos` daného runu (přes sdílené cache v NetPrep). */
function depsForRunPos(prep: NetPrep, run: LineRun, pos: number): number[] {
  let depsAtFirst = prep.lineDeps.get(run.line.id);
  if (!depsAtFirst) {
    depsAtFirst = lineDepartureMinutes(run.line);
    prep.lineDeps.set(run.line.id, depsAtFirst);
  }
  if (depsAtFirst.length === 0) return depsAtFirst;
  const cacheKey = `${prep.runKeys.get(run)}:${pos}`;
  let depsHere = prep.depsAtPos.get(cacheKey);
  if (!depsHere) {
    depsHere = rotateDeps(depsAtFirst, Math.round(run.offsetsMin[pos]));
    prep.depsAtPos.set(cacheKey, depsHere);
  }
  return depsHere;
}

export function findJourney(
  origin: LatLng,
  destination: LatLng,
  departMs: number,
  net: TransitNetwork,
  opts: {
    accessSpeedKmh: number;
    accessCircuity: number;
    walkSpeedKmh: number;
    walkCircuity: number;
    /** Omezit přístup k zastávce (km vzdušně); výchozí dle sítě. */
    maxAccessKm?: number;
    maxTransfers?: number;
  },
): PtJourney | null {
  if (net.stops.length === 0 || net.lines.length === 0) return null;
  const prep = prepareNet(net);
  if (!prep) return null;
  const { idxOf, runsAtStop, walkEdges } = prep;

  const stops = net.stops;
  const maxBoard = Math.min(MAX_BOARDINGS, (opts.maxTransfers ?? 2) + 1);
  const maxAccess = opts.maxAccessKm ?? net.maxAccessKm;

  const accessMinPerKm = (60 / opts.accessSpeedKmh) * opts.accessCircuity;
  const walkMinPerKm = (60 / opts.walkSpeedKmh) * opts.walkCircuity;

  // Nejbližší odjezd + rotace odjezdů řeší sdílené modulové pomocníky
  // (depsForRunPos/fastNextDeparture) nad cache v NetPrep; dayInfo je per hledání.
  const dayInfo: DayInfo = new Map();

  // best[stop][boardings] = nejlepší čas; otevřené uzly v binární haldě.
  const best: number[][] = stops.map(() => new Array(maxBoard + 1).fill(Infinity));
  const open: Label[] = [];
  const heapUp = (i: number): void => {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (open[parent].timeMs <= open[i].timeMs) break;
      [open[parent], open[i]] = [open[i], open[parent]];
      i = parent;
    }
  };
  const heapDown = (i: number): void => {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < open.length && open[l].timeMs < open[m].timeMs) m = l;
      if (r < open.length && open[r].timeMs < open[m].timeMs) m = r;
      if (m === i) break;
      [open[m], open[i]] = [open[i], open[m]];
      i = m;
    }
  };
  const popMin = (): Label => {
    const top = open[0];
    const last = open.pop()!;
    if (open.length > 0) {
      open[0] = last;
      heapDown(0);
    }
    return top;
  };
  const push = (l: Label): void => {
    if (l.timeMs >= best[l.stopIdx][l.boardings]) return;
    best[l.stopIdx][l.boardings] = l.timeMs;
    open.push(l);
    heapUp(open.length - 1);
  };

  // Počáteční přístupy na zastávky. Limit `maxAccess` je zároveň předfiltr:
  // voda vzdálenost jen prodlužuje, takže zastávku, která je mimo dosah už
  // vzdušnou čarou, není proč počítat přes řeku.
  for (let i = 0; i < stops.length; i++) {
    const km = pesiKmVSiti(origin, stops[i], maxAccess);
    if (km <= maxAccess) {
      push({
        stopIdx: i,
        boardings: 0,
        timeMs: departMs + km * accessMinPerKm * 60_000,
        waitMin: 0,
        prev: null,
        via: { type: 'access', km },
      });
    }
  }
  if (open.length === 0) return null;

  let bestFinal: { label: Label; egressKm: number; arriveMs: number } | null = null;

  while (open.length > 0) {
    const cur = popMin();
    if (cur.timeMs > best[cur.stopIdx][cur.boardings]) continue;
    if (bestFinal && cur.timeMs >= bestFinal.arriveMs) continue;

    const curStop = stops[cur.stopIdx];

    // Výstup: chůze do cíle - jen pokud jsme už jeli (jinak je to čistá chůze, ne MHD).
    if (cur.boardings > 0) {
      // Nad 5 km je výstupní chůze stejně přes hodinu a nikdy nevyhraje,
      // takže se tam objížďka přes most nepočítá (drží to cenu dotazu dole).
      const egKm = pesiKmVSiti(curStop, destination, 5);
      const arr = cur.timeMs + egKm * walkMinPerKm * 60_000;
      if (!bestFinal || arr < bestFinal.arriveMs) {
        bestFinal = { label: cur, egressKm: egKm, arriveMs: arr };
      }
    }

    // Nástup na linky.
    if (cur.boardings < maxBoard) {
      const transferPenaltyMs = cur.boardings > 0 ? net.transferMin * 60_000 : 0;
      const readyMs = cur.timeMs + transferPenaltyMs;
      for (const { run, pos } of runsAtStop[cur.stopIdx]) {
        const depsHere = depsForRunPos(prep, run, pos);
        if (depsHere.length === 0) continue;
        const depMs = fastNextDeparture(readyMs, depsHere, dayInfo);
        if (depMs === null) continue;
        const waitBefore = (depMs - cur.timeMs) / 60_000;
        for (let k = pos + 1; k < run.stops.length; k++) {
          const arrMs = depMs + (run.offsetsMin[k] - run.offsetsMin[pos]) * 60_000;
          const toIdx = idxOf.get(run.stops[k].id);
          if (toIdx === undefined) continue;
          push({
            stopIdx: toIdx,
            boardings: cur.boardings + 1,
            timeMs: arrMs,
            waitMin: cur.waitMin + waitBefore,
            prev: cur,
            via: { type: 'ride', run, boardIdx: pos, alightIdx: k, depMs, waitBefore },
          });
        }
      }
    }

    // Pěší přesun mezi blízkými zastávkami (přestup pěšky).
    for (const e of walkEdges[cur.stopIdx]) {
      push({
        stopIdx: e.to,
        boardings: cur.boardings,
        timeMs: cur.timeMs + e.km * walkMinPerKm * 60_000,
        waitMin: cur.waitMin,
        prev: cur,
        via: { type: 'walk', fromIdx: cur.stopIdx, km: e.km },
      });
    }
  }

  if (!bestFinal) return null;
  return reconstruct(bestFinal.label, bestFinal.egressKm, origin, destination, departMs, stops, opts);
}

function reconstruct(
  label: PathNode,
  egressKm: number,
  origin: LatLng,
  destination: LatLng,
  departMs: number,
  stops: TransitStop[],
  opts: { walkSpeedKmh: number; walkCircuity: number },
): PtJourney {
  const chain: PathNode[] = [];
  for (let l: PathNode | null = label; l; l = l.prev) chain.unshift(l);

  const legs: PtLeg[] = [];
  let waitMin = 0;
  let rideKm = 0;
  let accessKm = 0;
  const linesUsed: TransitLine[] = [];

  for (const l of chain) {
    if (!l.via) continue;
    if (l.via.type === 'access') {
      accessKm = l.via.km;
      legs.push({
        kind: 'access',
        toStop: stops[l.stopIdx],
        startMs: departMs,
        endMs: l.timeMs,
        distanceKm: l.via.km,
      });
    } else if (l.via.type === 'walk') {
      legs.push({
        kind: 'transfer',
        fromStop: stops[l.via.fromIdx],
        toStop: stops[l.stopIdx],
        startMs: l.prev!.timeMs,
        endMs: l.timeMs,
        distanceKm: l.via.km,
      });
    } else {
      const v = l.via;
      const board = v.run.stops[v.boardIdx];
      const alight = v.run.stops[v.alightIdx];
      if (v.waitBefore > 0.01) {
        waitMin += v.waitBefore;
        legs.push({
          kind: 'wait',
          fromStop: board,
          toStop: board,
          line: v.run.line,
          startMs: v.depMs - v.waitBefore * 60_000,
          endMs: v.depMs,
          distanceKm: 0,
        });
      }
      const km = v.run.offsetsKm[v.alightIdx] - v.run.offsetsKm[v.boardIdx];
      rideKm += km;
      if (!linesUsed.some((x) => x.id === v.run.line.id)) linesUsed.push(v.run.line);
      legs.push({
        kind: 'ride',
        line: v.run.line,
        fromStop: board,
        toStop: alight,
        viaStops: v.run.stops.slice(v.boardIdx, v.alightIdx + 1),
        startMs: v.depMs,
        endMs: l.timeMs,
        distanceKm: km,
      });
    }
  }

  const lastStop = stops[label.stopIdx];
  const walkMinPerKm = (60 / opts.walkSpeedKmh) * opts.walkCircuity;
  const arriveMs = label.timeMs + egressKm * walkMinPerKm * 60_000;
  legs.push({
    kind: 'egress',
    fromStop: lastStop,
    startMs: label.timeMs,
    endMs: arriveMs,
    distanceKm: egressKm,
  });

  const rides = legs.filter((l) => l.kind === 'ride');
  return {
    legs,
    departMs,
    arriveMs,
    waitMin,
    rideKm,
    accessKm,
    egressKm,
    transfers: Math.max(0, rides.length - 1),
    linesUsed,
    accessible: linesUsed.every((l) => l.accessible),
  };
}

/* ------------------------------------------------------------------ */
/* Vícekriteriální hledání (featura #1): pareto na (příjezd, chůze, čekání) */
/*                                                                      */
/* findJourney vrací JEDNU nejrychlejší trasu. Aby appka mohla nabídnout */
/* „vyměň čekání za chůzi" (dojdi na zastávku, kde spoj jede hned, místo */
/* stání), potřebujeme i trasy, které NEjsou nejrychlejší, ale míň se    */
/* čeká / míň chodí. Label-correcting Dijkstra s pareto sadou labelů per */
/* (zastávka, počet nástupů) na kritériích (čas, čekání, chůze); prořez  */
/* na fastestArrival+slack a strop velikosti sady drží složitost.        */
/* ------------------------------------------------------------------ */

interface MLabel {
  stopIdx: number;
  boardings: number;
  timeMs: number;
  /** Naakumulované čekání (ms) na cestě sem. */
  waitMs: number;
  /** Naakumulovaná chůze (ms) na cestě sem (přístup + přestupy; výstup se přičte na konci). */
  walkMs: number;
  prev: MLabel | null;
  via: LabelVia;
  /** Vyřazený z pareto sady (dominovaný / vytlačený stropem) - přeskočit při popu. */
  dead: boolean;
}

/** Kritéria jedné dokončené trasy pro výběr reprezentantů. */
interface JourneyCand {
  j: PtJourney;
  arriveMs: number;
  waitMs: number;
  walkMs: number;
}

/**
 * Najde až 3 pareto-optimální trasy MHD lišící se kompromisem čas ↔ čekání ↔
 * chůze: nejrychlejší, s nejmenším čekáním a s nejmenší chůzí (deduplikované).
 * Jen pro čistě pěší přístup (pt režim) - u kombinací (kolo/auto na zastávku)
 * je „chůze" jiné kritérium, tam zůstává jednokriteriální findJourney.
 */
export function findJourneys(
  origin: LatLng,
  destination: LatLng,
  departMs: number,
  net: TransitNetwork,
  opts: {
    accessSpeedKmh: number;
    accessCircuity: number;
    walkSpeedKmh: number;
    walkCircuity: number;
    maxAccessKm?: number;
    maxTransfers?: number;
  },
  alt?: { slackMin?: number; bagCap?: number },
): PtJourney[] {
  if (net.stops.length === 0 || net.lines.length === 0) return [];
  const prep = prepareNet(net);
  if (!prep) return [];
  const { idxOf, runsAtStop, walkEdges } = prep;
  const stops = net.stops;
  const maxBoard = Math.min(MAX_BOARDINGS, (opts.maxTransfers ?? 2) + 1);
  const maxAccess = opts.maxAccessKm ?? net.maxAccessKm;
  const accessMinPerKm = (60 / opts.accessSpeedKmh) * opts.accessCircuity;
  const walkMinPerKm = (60 / opts.walkSpeedKmh) * opts.walkCircuity;
  const slackMs = (alt?.slackMin ?? 15) * 60_000;
  const bagCap = alt?.bagCap ?? 6;
  const dayInfo: DayInfo = new Map();

  const bags: MLabel[][][] = stops.map(() =>
    Array.from({ length: maxBoard + 1 }, () => [] as MLabel[]),
  );
  const open: MLabel[] = [];
  const heapUp = (i: number): void => {
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (open[parent].timeMs <= open[i].timeMs) break;
      [open[parent], open[i]] = [open[i], open[parent]];
      i = parent;
    }
  };
  const heapDown = (i: number): void => {
    for (;;) {
      const l = 2 * i + 1;
      const r = l + 1;
      let m = i;
      if (l < open.length && open[l].timeMs < open[m].timeMs) m = l;
      if (r < open.length && open[r].timeMs < open[m].timeMs) m = r;
      if (m === i) break;
      [open[m], open[i]] = [open[i], open[m]];
      i = m;
    }
  };
  const popMin = (): MLabel => {
    const top = open[0];
    const last = open.pop()!;
    if (open.length > 0) {
      open[0] = last;
      heapDown(0);
    }
    return top;
  };

  let fastestArrival = Infinity;
  const scalar = (l: MLabel): number => l.timeMs + 0.5 * l.waitMs + 0.5 * l.walkMs;
  // a je alespoň tak dobrý jako b ve všech třech a někde lepší.
  const dominates = (a: MLabel, b: MLabel): boolean =>
    a.timeMs <= b.timeMs &&
    a.waitMs <= b.waitMs &&
    a.walkMs <= b.walkMs &&
    (a.timeMs < b.timeMs || a.waitMs < b.waitMs || a.walkMs < b.walkMs);

  const tryPush = (l: MLabel): void => {
    if (fastestArrival !== Infinity && l.timeMs > fastestArrival + slackMs) return;
    const bag = bags[l.stopIdx][l.boardings];
    for (const e of bag) if (!e.dead && dominates(e, l)) return; // l je dominovaný
    for (const e of bag) if (!e.dead && dominates(l, e)) e.dead = true; // l dominuje staré
    let alive = bag.filter((e) => !e.dead);
    alive.push(l);
    if (alive.length > bagCap) {
      let mi = 0;
      for (let i = 1; i < alive.length; i++) if (scalar(alive[i]) > scalar(alive[mi])) mi = i;
      if (alive[mi] === l) return; // sám bych byl nejhorší → nepřidávej
      alive[mi].dead = true;
      alive = alive.filter((e) => !e.dead);
    }
    bags[l.stopIdx][l.boardings] = alive;
    open.push(l);
    heapUp(open.length - 1);
  };

  const finals: Array<{ label: MLabel; egressKm: number; arriveMs: number; waitMs: number; walkMs: number }> = [];
  const addFinal = (label: MLabel, egressKm: number): void => {
    const egMs = egressKm * walkMinPerKm * 60_000;
    const arriveMs = label.timeMs + egMs;
    if (fastestArrival !== Infinity && arriveMs > fastestArrival + slackMs) return;
    const cand = { label, egressKm, arriveMs, waitMs: label.waitMs, walkMs: label.walkMs + egMs };
    const dom = (a: typeof cand, b: typeof cand): boolean =>
      a.arriveMs <= b.arriveMs &&
      a.waitMs <= b.waitMs &&
      a.walkMs <= b.walkMs &&
      (a.arriveMs < b.arriveMs || a.waitMs < b.waitMs || a.walkMs < b.walkMs);
    for (const f of finals) if (dom(f, cand)) return;
    for (let i = finals.length - 1; i >= 0; i--) if (dom(cand, finals[i])) finals.splice(i, 1);
    finals.push(cand);
    if (arriveMs < fastestArrival) fastestArrival = arriveMs;
  };

  // Počáteční přístupy pěšky na zastávky (viz findJourney: limit je i předfiltr).
  for (let i = 0; i < stops.length; i++) {
    const km = pesiKmVSiti(origin, stops[i], maxAccess);
    if (km <= maxAccess) {
      const wMs = km * accessMinPerKm * 60_000;
      tryPush({ stopIdx: i, boardings: 0, timeMs: departMs + wMs, waitMs: 0, walkMs: wMs, prev: null, via: { type: 'access', km }, dead: false });
    }
  }
  if (open.length === 0) return [];

  while (open.length > 0) {
    const cur = popMin();
    if (cur.dead) continue;
    if (fastestArrival !== Infinity && cur.timeMs > fastestArrival + slackMs) break; // halda je časově řazená

    const curStop = stops[cur.stopIdx];
    if (cur.boardings > 0) addFinal(cur, pesiKmVSiti(curStop, destination, 5));

    if (cur.boardings < maxBoard) {
      const transferPenaltyMs = cur.boardings > 0 ? net.transferMin * 60_000 : 0;
      const readyMs = cur.timeMs + transferPenaltyMs;
      for (const { run, pos } of runsAtStop[cur.stopIdx]) {
        const depsHere = depsForRunPos(prep, run, pos);
        if (depsHere.length === 0) continue;
        const depMs = fastNextDeparture(readyMs, depsHere, dayInfo);
        if (depMs === null) continue;
        const waitBefore = (depMs - cur.timeMs) / 60_000;
        const waitBeforeMs = depMs - cur.timeMs;
        for (let k = pos + 1; k < run.stops.length; k++) {
          const arrMs = depMs + (run.offsetsMin[k] - run.offsetsMin[pos]) * 60_000;
          const toIdx = idxOf.get(run.stops[k].id);
          if (toIdx === undefined) continue;
          tryPush({
            stopIdx: toIdx,
            boardings: cur.boardings + 1,
            timeMs: arrMs,
            waitMs: cur.waitMs + waitBeforeMs,
            walkMs: cur.walkMs,
            prev: cur,
            via: { type: 'ride', run, boardIdx: pos, alightIdx: k, depMs, waitBefore },
            dead: false,
          });
        }
      }
    }

    for (const e of walkEdges[cur.stopIdx]) {
      const wMs = e.km * walkMinPerKm * 60_000;
      tryPush({
        stopIdx: e.to,
        boardings: cur.boardings,
        timeMs: cur.timeMs + wMs,
        waitMs: cur.waitMs,
        walkMs: cur.walkMs + wMs,
        prev: cur,
        via: { type: 'walk', fromIdx: cur.stopIdx, km: e.km },
        dead: false,
      });
    }
  }

  if (finals.length === 0) return [];

  const cands: JourneyCand[] = finals.map((f) => ({
    j: reconstruct(f.label, f.egressKm, origin, destination, departMs, stops, opts),
    arriveMs: f.arriveMs,
    waitMs: f.waitMs,
    walkMs: f.walkMs,
  }));
  const pick = (key: (c: JourneyCand) => number): JourneyCand =>
    cands.reduce((b, c) => (key(c) < key(b) - 1 || (key(c) <= key(b) && c.arriveMs < b.arriveMs) ? c : b));
  const fastest = pick((c) => c.arriveMs);
  const leastWait = pick((c) => c.waitMs);
  const leastWalk = pick((c) => c.walkMs);

  const sig = (j: PtJourney): string =>
    j.legs
      .filter((l) => l.kind === 'ride')
      .map((l) => `${l.line?.id}:${l.fromStop?.id}>${l.toStop?.id}`)
      .join('|');
  const out: PtJourney[] = [];
  const seen = new Set<string>();
  for (const c of [fastest, leastWait, leastWalk]) {
    const s = sig(c.j);
    if (seen.has(s)) continue;
    seen.add(s);
    out.push(c.j);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Očekávaný model pro zóny (časově nezávislý, hromadné výpočty)        */
/* ------------------------------------------------------------------ */

export interface ExpectedPtField {
  /** Očekávaný čas (min) ze zastávky i do cíle vč. výstupní chůze. */
  minutesFromStop: Float64Array;
  stops: TransitStop[];
  /** Celkové očekávané čekání (min) na cestě ze zastávky i do cíle (vč. přestupů). */
  boardWait: Float64Array;
  /** Počet nástupů na cestě ze zastávky i do cíle (přestupy = nástupy − 1; strop = MAX_BOARDINGS). */
  boardings: Float64Array;
  /** Emise (g CO₂) jízdních úseků cesty ze zastávky i do cíle (0 = čistě pěšky). */
  pathEmis: Float64Array;
  /** Vzdáleností vážený průměr komfortu linek na cestě (parita s plánovačem; 0 = pěšky). */
  pathComfort: Float64Array;
  /** Tarif cesty = max costFlat použitých linek, jako v plánovači (0 = pěšky / linky zdarma). */
  pathCost: Float64Array;
  /** Prostorový index zastávek pro rychlé dotazy z buněk mřížky. */
  index: StopIndex;
}

/**
 * Předpočet: očekávaný čas z každé zastávky do cíle D (jízda + přestupy
 * + očekávaná čekání = polovina intervalu). Jeden výpočet, pak lze
 * vyhodnotit tisíce buněk mřížky jako walk(buňka→zastávka) + pole[zastávka].
 */
export function buildExpectedField(
  destination: LatLng,
  net: TransitNetwork,
  walkSpeedKmh: number,
  walkCircuity: number,
  /** Čas odjezdu (ms) - čekání dle jízdního řádu v daném čase; undefined = časově nezávislý průměr. */
  departMs?: number,
): ExpectedPtField | null {
  if (net.stops.length === 0 || net.lines.length === 0) return null;
  const runs = buildRuns(net);
  if (runs.length === 0) return null;
  const stops = net.stops;
  const idxOf = new Map(stops.map((s, i) => [s.id, i]));
  const walkMinPerKm = (60 / walkSpeedKmh) * walkCircuity;

  // Rezervně-omezená nejkratší cesta pozpátku k cíli: stav = (zastávka i, počet
  // nástupů b), time[i*S+b] = očekávané minuty z i do D s NEJVÝŠE b nástupy.
  // Skalární Bellman-Ford (jeden label na zastávku) tuto úlohu řešit nemůže:
  // strop nástupů pak závisí na POŘADÍ linek v poli a některé zastávky „nedojedou"
  // (natvrdo se zahodí kvůli momentálnímu boardings[toIdx]). Proto držíme label
  // pro každý počet nástupů 0..MAX_BOARDINGS - výsledek je pak řádově-nezávislý.
  const S = MAX_BOARDINGS + 1;
  const N = stops.length;
  const time = new Float64Array(N * S);
  const boardWaitDp = new Float64Array(N * S);
  const emisDp = new Float64Array(N * S);
  // Komfort jako vzdáleností VÁŽENÝ průměr (parita s plánovačem), ne minimum linek:
  // numerátor Σ(komfort × rideKm) a jmenovatel Σ rideKm, na výstupu se podělí.
  const comfortNumDp = new Float64Array(N * S);
  const rideKmDp = new Float64Array(N * S);
  const costDp = new Float64Array(N * S);
  const nbDp = new Float64Array(N * S); // skutečně použité nástupy (≤ b)
  // Základ: každý slot smí „jen dojít" k cíli (0 nástupů). Inicializace VŠECH
  // slotů pěší chůzí zaručí monotonii time[i][b] ≤ time[i][b−1] zadarmo, takže
  // slot s plným rozpočtem (S−1) je rovnou minimem přes všechna b.
  for (let i = 0; i < N; i++) {
    // Do 3 km se počítá objížďka přes most; dál je čistá chůze stejně přes
    // 40 minut a v poli ji přebije jakýkoli spoj, takže se nevyplatí platit
    // za dlouhé dotazy na bariéru.
    const walkMin = pesiKmVSiti(stops[i], destination, 3) * walkMinPerKm;
    for (let b = 0; b < S; b++) time[i * S + b] = walkMin;
  }

  // Bellman-Ford styl: relaxujeme jízdní úseky s očekávaným čekáním při
  // nástupu + přestupní chůzi. Přestupní hrany se předpočítají JEDNOU přes
  // prostorový index (u PID by O(n²) v každé iteraci znamenalo desítky
  // milionů výpočtů) - pak je každá iterace lineární vůči počtu hran.
  const minOfDay = departMs !== undefined ? pragueMinutesOfDay(departMs) : null;
  const expWaitConst = new Map<string, number>(net.lines.map((l) => [l.id, expectedWaitMin(l)]));
  // Čekání závisí na NÁSTUPNÍ zastávce: odjezd ze zastávky s offsetem o je
  // (odjezd z výchozí) + o, takže čekání v čase t = čekání(t − o) na výchozí.
  // Bez korekce by linky s explicitními odjezdy (PID!) vycházely v zónách
  // absurdně dlouhé a „vyhrávala" by pěší chůze.
  const waitCache = new Map<string, number>();
  const waitAt = (line: TransitLine, offsetMin: number): number => {
    if (minOfDay === null) return expWaitConst.get(line.id) ?? 7;
    const off = Math.round(offsetMin);
    const key = `${line.id}:${off}`;
    let w = waitCache.get(key);
    if (w === undefined) {
      w = expectedWaitAtMin(line, minOfDay - off);
      waitCache.set(key, w);
    }
    return w;
  };

  const spatial = buildStopIndex(stops);
  // Stejný filtr jako v plánovači (prepareNet): přes vodu mezi přívozními
  // zastávkami se pěšky nechodí. Bez něj zóny tvrdily, že se Vltava přejde,
  // a odporovaly plánovači, který na tomtéž místě loď nabídl.
  const unwalkable = neprechodneDvojice(runs, idxOf);
  const transferEdges: Array<Array<{ to: number; km: number }>> = stops.map(() => []);
  for (let i = 0; i < stops.length; i++) {
    for (const j of nearbyStops(stops[i], stops, spatial, WALK_TRANSFER_KM)) {
      if (j === i) continue;
      if (unwalkable.has(i < j ? `${i}|${j}` : `${j}|${i}`)) continue;
      const km = pesiKmVSiti(stops[i], stops[j], WALK_TRANSFER_KM);
      if (km <= WALK_TRANSFER_KM) transferEdges[i].push({ to: j, km });
    }
  }

  for (let iter = 0; iter < N + 2; iter++) {
    let changed = false;
    // Jízdní úseky: nástup (o 1 nástup víc) → zbytek cesty z toIdx s b−1 nástupy.
    // Strop nástupů je implicitní: pro b > MAX_BOARDINGS neexistuje slot.
    for (const run of runs) {
      for (let i = 0; i < run.stops.length - 1; i++) {
        const fromIdx = idxOf.get(run.stops[i].id);
        if (fromIdx === undefined) continue;
        const w = waitAt(run.line, run.offsetsMin[i]);
        for (let k = i + 1; k < run.stops.length; k++) {
          const toIdx = idxOf.get(run.stops[k].id);
          if (toIdx === undefined) continue;
          const ride = run.offsetsMin[k] - run.offsetsMin[i];
          const rideKm = run.offsetsKm[k] - run.offsetsKm[i];
          for (let b = 1; b < S; b++) {
            const src = toIdx * S + (b - 1);
            // Přestupní přirážka patří k NÁSTUPU, ne k chůzi: plánovač ji
            // účtuje při každém nástupu kromě prvního (transit.ts:619, 921).
            // Zóny ji dřív lepily jen na pěší hranu, takže přestup na téže
            // zastávce (v PID ten nejběžnější) vycházel zadarmo a mapa byla
            // o ty tři minuty optimističtější než seznam tras.
            const prestup = nbDp[src] >= 1 ? net.transferMin : 0;
            const cand = w + ride + prestup + time[src];
            const dst = fromIdx * S + b;
            if (cand < time[dst] - 1e-9) {
              time[dst] = cand;
              boardWaitDp[dst] = w + boardWaitDp[src]; // celkové čekání vč. přestupů
              emisDp[dst] = run.line.emissionsPerKm * rideKm + emisDp[src];
              comfortNumDp[dst] = run.line.comfort * rideKm + comfortNumDp[src];
              rideKmDp[dst] = rideKm + rideKmDp[src];
              costDp[dst] = Math.max(run.line.costFlat, costDp[src]);
              nbDp[dst] = nbDp[src] + 1;
              changed = true;
            }
          }
        }
      }
    }
    // Přestupní pěší hrany (předpočítané, řídké) - chůze nepřidává nástup → stejné b.
    for (let i = 0; i < N; i++) {
      for (const e of transferEdges[i]) {
        const add = e.km * walkMinPerKm; // přirážka se účtuje až při nástupu
        for (let b = 0; b < S; b++) {
          const src = e.to * S + b;
          const cand = add + time[src];
          const dst = i * S + b;
          if (cand < time[dst] - 1e-9) {
            time[dst] = cand;
            boardWaitDp[dst] = boardWaitDp[src];
            emisDp[dst] = emisDp[src];
            comfortNumDp[dst] = comfortNumDp[src];
            rideKmDp[dst] = rideKmDp[src];
            costDp[dst] = costDp[src];
            nbDp[dst] = nbDp[src];
            changed = true;
          }
        }
      }
    }
    if (!changed) break;
  }

  // Výstup = slot s plným rozpočtem nástupů (díky monotonii = minimum přes b).
  const dist = new Float64Array(N);
  const boardWait = new Float64Array(N);
  const boardings = new Float64Array(N);
  const pathEmis = new Float64Array(N);
  const pathComfort = new Float64Array(N);
  const pathCost = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const s = i * S + (S - 1);
    dist[i] = time[s];
    boardWait[i] = boardWaitDp[s];
    boardings[i] = nbDp[s];
    pathEmis[i] = emisDp[s];
    pathComfort[i] = rideKmDp[s] > 0 ? comfortNumDp[s] / rideKmDp[s] : 0; // vážený průměr (0 = pěšky)
    pathCost[i] = costDp[s];
  }

  return { minutesFromStop: dist, stops, boardWait, boardings, pathEmis, pathComfort, pathCost, index: spatial };
}

/**
 * Očekávaný čas z libovolného bodu P do cíle přes MHD (min),
 * včetně docházky na zastávku. Vrací Infinity, když MHD nedává smysl.
 */
export function expectedPtMinutes(
  p: LatLng,
  field: ExpectedPtField,
  accessSpeedKmh: number,
  accessCircuity: number,
  maxAccessKm: number,
): { minutes: number; wait: number; accessKm: number; stopIndex: number } {
  const accessMinPerKm = (60 / accessSpeedKmh) * accessCircuity;
  let bestMin = Infinity;
  let bestWait = 0;
  let bestAccessKm = Infinity;
  let bestStop = -1;
  // Jen zastávky v dosahu (prostorový index) - klíčové pro tisíce buněk × tisíce zastávek.
  for (const i of nearbyStops(p, field.stops, field.index, maxAccessKm)) {
    const km = pesiKmVSiti(p, field.stops[i], maxAccessKm);
    if (km > maxAccessKm) continue;
    const t = km * accessMinPerKm + field.minutesFromStop[i];
    if (t < bestMin) {
      bestMin = t;
      bestWait = field.boardWait[i];
      bestAccessKm = km;
      bestStop = i;
    }
  }
  return { minutes: bestMin, wait: bestWait, accessKm: bestAccessKm, stopIndex: bestStop };
}

/** Pomůcka pro ruční editor: nová prázdná linka. */
export function createManualLine(stopIds: string[] = []): TransitLine {
  return {
    id: `line-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e4)}`,
    name: 'Nová linka',
    vehicle: 'bus',
    color: '#1d7ff0',
    stopIds,
    headwayMin: 10,
    firstDep: '05:00',
    lastDep: '23:00',
    speedKmh: 22,
    dwellMin: 0.5,
    costFlat: 30,
    emissionsPerKm: 60,
    comfort: 3,
    accessible: true,
    bidirectional: true,
  };
}

/** Hrubá interpolovaná geometrie jízdního úseku přes zastávky. */
export function rideGeometry(viaStops: TransitStop[]): LatLng[] {
  return viaStops.map((s) => ({ lat: s.lat, lng: s.lng }));
}
