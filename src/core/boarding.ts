/**
 * Kterými dveřmi a vagónem v metru, případně kde u tramvaje a busu.
 *
 * Model stanic (`metro-<verze>.json`) vyrábí `data-pipeline/build.py` z PID GTFS
 * (pathways, vehicle_boardings, vehicle_couplings). Napojení je přes stop_id
 * nástupiště: protisměrné koleje jsou pár metrů od sebe a vozy číslují
 * zrcadlově, takže souřadnice by je spletly.
 */
import { haversineKm } from './geo';
import type { LatLng } from './types';

export interface BoardingStep {
  /** walkway | stairs | travelator | escalator | elevator | gate_in | gate_out */
  mode: string;
  sec: number;
  /** nahoru | dolů (u schodů, eskalátoru, výtahu) */
  dir?: string;
  /** Text z cedule ve směru chůze (např. „E1 - E5 ul. Poděbradská“). */
  sign?: string;
}

export interface MetroExit {
  exit: string;
  signpost: string;
  car: number;
  sec: number;
  lat?: number;
  lng?: number;
  steps?: BoardingStep[];
  /** Cesta od východu na nástupiště. */
  in?: { sec: number; steps: BoardingStep[] };
  /** Táž cesta ven bez schodů a eskalátorů; u většiny výstupů chybí, protože nejde. */
  stepFree?: { car: number; sec: number; steps?: BoardingStep[] };
}

export interface MetroTransfer {
  platformId: string;
  lat?: number;
  lng?: number;
  car: number;
  sec: number;
  steps?: BoardingStep[];
}

export interface MetroTrack {
  platformId: string;
  platformCode: string;
  lat?: number;
  lng?: number;
  cars: number[];
  areas: Array<{ car: number; lat: number; lng: number }>;
  exits: MetroExit[];
  transfers?: MetroTransfer[];
}

export interface MetroStation {
  station: string;
  stationId: string;
  carCount: number;
  tracks: MetroTrack[];
}

export interface MetroData {
  stations: MetroStation[];
}

export type CarPosition = 'front' | 'middle' | 'rear';

export interface MetroHint {
  station: string;
  stationId: string;
  platformId: string;
  /** Doporučený vůz (1…carOf). */
  car: number;
  carOf: number;
  /** Poloha vozu vůči směru jízdy; null = nedá se určit. */
  position: CarPosition | null;
  targetKind: 'exit' | 'transfer';
  /** Cedule nebo název cílového výstupu, resp. linka přestupu. */
  exitLabel: string;
  /** Odhad chůze uvnitř stanice (s). */
  walkSec: number;
  steps: BoardingStep[];
  /**
   * Jen při bezbariérové trase: 'ano' = rada vede výstupem bez schodů,
   * 'neni' = na téhle koleji žádný není a popisuje se běžná cesta.
   */
  stepFree: 'ano' | 'neni' | null;
  /** Poloha doporučeného vozu na výstupním nástupišti a cílového výstupu. */
  carAt?: LatLng;
  exitAt?: LatLng;
}

const STEP_MODE_LABEL: Record<string, string> = {
  walkway: 'chodbou',
  stairs: 'po schodech',
  travelator: 'pohyblivým chodníkem',
  escalator: 'eskalátorem',
  elevator: 'výtahem',
  gate_in: 'vstupní branou',
  gate_out: 'výstupní branou',
};

/** Lidský popis jednoho kroku uvnitř stanice, např. „eskalátorem nahoru («E5»)“. */
export function stepText(s: BoardingStep): string {
  let t = STEP_MODE_LABEL[s.mode] ?? 'chodbou';
  if (s.dir) t += ` ${s.dir}`;
  if (s.sign) t += ` («${s.sign}»)`;
  return t;
}

const POSITION_LABEL: Record<CarPosition, string> = {
  front: 'přední část soupravy',
  middle: 'střed soupravy',
  rear: 'zadní část soupravy',
};

export function positionLabel(p: CarPosition): string {
  return POSITION_LABEL[p];
}

export function findTrack(
  data: MetroData,
  platformId: string,
): { station: MetroStation; track: MetroTrack } | null {
  for (const station of data.stations) {
    const track = station.tracks.find((t) => t.platformId === platformId);
    if (track) return { station, track };
  }
  return null;
}

/** Metry mezi dvěma body v lokální rovině kolem `origin`. */
function toLocal(origin: LatLng, p: LatLng): [number, number] {
  const latR = (origin.lat * Math.PI) / 180;
  return [(p.lng - origin.lng) * 111320 * Math.cos(latR), (p.lat - origin.lat) * 110574];
}

export interface MetroHintInput {
  /** stop_id nástupiště, kde se vystupuje. */
  alightId: string;
  alight: LatLng;
  /** Bod před výstupem ve směru jízdy (předchozí zastávka). */
  from: LatLng;
  /** Kam se jde dál. */
  target: LatLng;
  /** Přestup na jiné nástupiště metra. */
  transfer?: { platformId: string; line: string };
  stepFree?: boolean;
}

/** Jak výstup pojmenovat: cedule, a kde v datech chybí nebo je jen pomlčka, jeho označení. */
export const exitName = (e: MetroExit): string => (/\p{L}/u.test(e.signpost) ? e.signpost : e.exit);

/** Doporučí vůz pro výstup z metra; null, když o nástupišti nic nevíme. */
export function metroHint(data: MetroData, input: MetroHintInput): MetroHint | null {
  const hit = findTrack(data, input.alightId);
  if (!hit || !hit.track.exits.length) return null;
  const { station, track } = hit;

  let car: number;
  let exitLabel: string;
  let steps: BoardingStep[] = [];
  let walkSec = 0;
  let targetKind: 'exit' | 'transfer';
  let exitAt: LatLng | undefined;
  let stepFree: MetroHint['stepFree'] = null;

  if (input.transfer) {
    targetKind = 'transfer';
    exitLabel = input.transfer.line;
    const tr = track.transfers?.find((t) => t.platformId === input.transfer!.platformId);
    if (tr) {
      car = tr.car;
      steps = tr.steps ?? [];
      walkSec = tr.sec;
      if (tr.lat !== undefined && tr.lng !== undefined) exitAt = { lat: tr.lat, lng: tr.lng };
    } else {
      // Bez předpočtené cesty: vůz, který staví nejblíž přestupnímu nástupišti.
      let best = Infinity;
      car = track.exits[0].car;
      for (const a of track.areas) {
        const km = haversineKm(input.target, a);
        if (km < best) {
          best = km;
          car = a.car;
        }
      }
    }
  } else {
    targetKind = 'exit';
    const free = input.stepFree ? track.exits.filter((e) => e.stepFree) : [];
    if (input.stepFree) stepFree = free.length ? 'ano' : 'neni';
    const list = free.length ? free : track.exits;
    let exit = list[0];
    let best = Infinity;
    for (const e of list) {
      if (e.lat === undefined || e.lng === undefined) continue;
      const km = haversineKm(input.target, { lat: e.lat, lng: e.lng });
      if (km < best) {
        best = km;
        exit = e;
      }
    }
    const variant = stepFree === 'ano' ? exit.stepFree : undefined;
    car = variant ? variant.car : exit.car;
    exitLabel = exitName(exit);
    steps = (variant ? variant.steps : exit.steps) ?? [];
    walkSec = variant ? variant.sec : exit.sec;
    if (exit.lat !== undefined && exit.lng !== undefined) exitAt = { lat: exit.lat, lng: exit.lng };
  }

  // Poloha vozu vůči směru jízdy: boarding areas promítnuté na směr příjezdu.
  // S jedinou areou se určit nedá.
  let position: CarPosition | null = null;
  if (track.areas.length > 1) {
    const dir = toLocal(input.from, input.alight);
    const len = Math.hypot(dir[0], dir[1]) || 1;
    const along = track.areas.map((a) => {
      const v = toLocal(input.alight, a);
      return { car: a.car, at: (v[0] * dir[0] + v[1] * dir[1]) / len };
    });
    const min = Math.min(...along.map((v) => v.at));
    const max = Math.max(...along.map((v) => v.at));
    const rec = along.find((v) => v.car === car);
    if (rec && max - min > 1e-6) {
      const t = (rec.at - min) / (max - min);
      position = t > 0.6 ? 'front' : t < 0.4 ? 'rear' : 'middle';
    }
  }

  const area = track.areas.find((a) => a.car === car);
  return {
    station: station.station,
    stationId: station.stationId,
    platformId: track.platformId,
    car,
    carOf: station.carCount,
    position,
    targetKind,
    exitLabel,
    walkSec,
    steps,
    stepFree,
    carAt: area ? { lat: area.lat, lng: area.lng } : undefined,
    exitAt,
  };
}

/** Vchod do stanice, kterým je to z `from` k nástupišti nejkratší (chůze po ulici plus cesta dolů). */
export function metroEntrance(data: MetroData, platformId: string, from: LatLng): MetroExit | null {
  let best: MetroExit | null = null;
  let bestSec = Infinity;
  for (const e of findTrack(data, platformId)?.track.exits ?? []) {
    if (e.lat === undefined || e.lng === undefined) continue;
    const sec = haversineKm(from, { lat: e.lat, lng: e.lng }) * 1000 + (e.in?.sec ?? e.sec);
    if (sec < bestSec) {
      bestSec = sec;
      best = e;
    }
  }
  return best;
}

/** Kde na nástupním nástupišti staví daný vůz (marker „nastupte zde“). */
export function carPoint(data: MetroData, boardId: string, car: number): LatLng | null {
  const area = findTrack(data, boardId)?.track.areas.find((a) => a.car === car);
  return area ? { lat: area.lat, lng: area.lng } : null;
}

export type SurfaceExit = 'front' | 'rear';

/**
 * Tramvaj a bus jsou jedno vozidlo: vystoupit spíš vepředu, nebo vzadu podle
 * toho, kam se po výstupu jde vůči směru jízdy. null = je to jedno.
 */
export function surfaceExitHint(from: LatLng, to: LatLng, target: LatLng): SurfaceExit | null {
  const travel = toLocal(from, to);
  const onward = toLocal(to, target);
  const tl = Math.hypot(travel[0], travel[1]);
  const ol = Math.hypot(onward[0], onward[1]);
  if (tl < 1 || ol < 15) return null;
  const cos = (travel[0] * onward[0] + travel[1] * onward[1]) / (tl * ol);
  if (cos > 0.3) return 'front';
  if (cos < -0.3) return 'rear';
  return null;
}

/* Ručně sbíraná orientace na peronu (sloupy, koše), viz docs/DATA-SBER-PERON.md. */

export interface PlatformLandmark {
  id: string;
  line: string;
  station: string;
  /** stop_id nástupiště; u vlaků nouzově [lat, lng]. */
  stationId: string | [number, number];
  targetType: 'exit' | 'transfer';
  carNumber: number;
  landmarkRef: string;
  note?: string;
  confidence?: 'verified' | 'single' | 'guess';
}

export function matchLandmark(
  records: PlatformLandmark[],
  platformId: string,
  alight: LatLng,
  car: number,
  targetKind: 'exit' | 'transfer',
): PlatformLandmark | null {
  for (const r of records) {
    if (r.targetType !== targetKind || r.carNumber !== car) continue;
    if (typeof r.stationId === 'string') {
      if (r.stationId === platformId) return r;
    } else if (Array.isArray(r.stationId) && r.stationId.length === 2) {
      if (haversineKm(alight, { lat: r.stationId[0], lng: r.stationId[1] }) < 0.06) return r;
    }
  }
  return null;
}
