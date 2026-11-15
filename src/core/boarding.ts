/**
 * Featura #2 - kterými dveřmi / vagónem u metra.
 *
 * Runtime lookup nad předpočteným modelem `src/data/exits/pid-metro.json`
 * (generuje `scripts/build-metro-exits.mjs` z PID GTFS: pathways.txt +
 * vehicle_boardings.txt + vehicle_couplings.txt). Pro výstupní úsek metra
 * vybere výstup nejblíž cíli a doporučí VŮZ, ve kterém jet, aby cestující
 * vystoupil co nejblíž svému výstupu / přestupu.
 *
 * Napojení je přes SOUŘADNICE (segment nese jen coords, ne stop_id) - stejně
 * jako appka dohledává živé odjezdy. Data existují jen pro metro; pro tramvaj
 * a bus je vozidlo jedno, takže se hint nepočítá.
 */
import { haversineKm } from './geo';
import type { LatLng, Segment } from './types';
import { getMetroExits, getMetroOsm, getLandmarks } from '../data/transitData';

export interface BoardingStep {
  /** walkway | stairs | travelator | escalator | elevator | gate_in | gate_out */
  mode: string;
  sec: number;
  /** nahoru | dolů (u schodů/eskalátoru/výtahu) */
  dir?: string;
  /** text z cedule ve směru chůze (např. „E1 - E5 ul. Poděbradská“) */
  sign?: string;
}

interface RawExit {
  exit: string;
  signpost: string;
  car: number;
  sec: number;
  lat?: number;
  lng?: number;
  steps?: BoardingStep[];
  /**
   * Táž cesta ven, ale bez schodů a eskalátorů. Chybí u 73 % výstupů,
   * protože schody jsou tam jediná možnost - a to je informace sama o sobě.
   */
  stepFree?: { car: number; sec: number; steps?: BoardingStep[] };
}
interface RawArea { car: number; lat: number; lng: number }
interface RawTransfer { platformId: string; lat?: number; lng?: number; car: number; sec: number; steps?: BoardingStep[] }
interface RawTrack {
  platformId: string;
  platformCode: string;
  lat?: number;
  lng?: number;
  cars: number[];
  areas: RawArea[];
  exits: RawExit[];
  /** Předpočítané cesty chodbami k ostatním nástupištím stanice (přestupy). */
  transfers?: RawTransfer[];
}
interface RawStation { station: string; stationId: string; carCount: number; tracks: RawTrack[] }
interface RawData { network: string; carCount: number; stations: RawStation[] }

export type CarPosition = 'front' | 'middle' | 'rear';

/** Schéma nástupiště z OpenStreetMap (pozice vozů, výstupů, eskalátorů, výtahů, košů). */
export interface StationSchemaTrack {
  platformId: string;
  platformCode: string;
  lengthM: number;
  cars: Array<{ car: number; t: number }>;
  marks: Array<{ kind: string; label: string; t: number }>;
}
interface RawOsmStation { station: string; stationId: string; tracks: StationSchemaTrack[] }

/** Vrátí OSM schéma dané koleje stanice, nebo null (data ještě nenačtená / stanice nemá OSM). */
export function getStationSchema(stationId: string, platformId: string): StationSchemaTrack | null {
  const osm = getMetroOsm() as { stations: RawOsmStation[] } | null;
  if (!osm) return null;
  const st = osm.stations.find((s) => s.stationId === stationId);
  if (!st) return null;
  return st.tracks.find((t) => t.platformId === platformId) ?? null;
}

export interface MetroBoardingHint {
  station: string;
  /** GTFS id stanice a koleje (pro dohledání OSM schématu). */
  stationId: string;
  platformId: string;
  /** Doporučený vůz (1…carOf). */
  car: number;
  carOf: number;
  /** Poloha vozu vůči směru jízdy; null = nelze určit (kolej s jedinou boarding areou). */
  position: CarPosition | null;
  /** Cílový výstup (cedule nebo název). */
  exitLabel: string;
  /** Odhad chůze uvnitř stanice k výstupu (s). */
  walkSec: number;
  /** Kroky uvnitř stanice k výstupu (chodba/eskalátor/schody/výtah/brána). */
  steps: BoardingStep[];
  /** Zda se míří k výstupu ze stanice, nebo k přestupu na jinou linku. */
  targetKind: 'exit' | 'transfer';
  /**
   * Jen když si uživatel vyžádal bezbariérovou trasu:
   *  'ano'  = tenhle výstup jde bez schodů a rada k němu vede,
   *  'neni' = na téhle koleji bezbariérový výstup není a rada popisuje
   *           běžnou cestu se schody. Mlčet by bylo horší než to přiznat.
   * null = uživatel bezbariérovou trasu nechtěl, nic se neřeší.
   */
  stepFree: 'ano' | 'neni' | null;
  /** Souřadnice boarding arey doporučeného vozu na výstupní koleji (pro mapu). */
  carAt?: LatLng;
  /** Souřadnice cílového výstupu / přestupního nástupiště (pro mapu). */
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

/** Lidský popis jednoho kroku uvnitř stanice, např. „eskalátorem nahoru (E5)". */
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

export type SurfaceExit = 'front' | 'rear';

/**
 * Bod ~150 m před koncem dráhy - skutečný směr PŘÍJEZDU na výstupní zastávku.
 * Přímá spojnice nástup→výstup se u tras s obloukem >90° otáčí (tram 2,
 * metro C Háje→Střížkov…) a rady vepředu/vzadu by pak lhaly.
 */
export function arrivalOrigin(geometry: LatLng[] | undefined, fallback: LatLng): LatLng {
  if (!geometry || geometry.length < 2) return fallback;
  let accKm = 0;
  for (let i = geometry.length - 2; i >= 0; i--) {
    accKm += haversineKm(geometry[i], geometry[i + 1]);
    if (accKm >= 0.15) return geometry[i];
  }
  return geometry[0];
}

/**
 * Tramvaj/bus (jedno vozidlo): jestli vystoupit spíš vepředu, nebo vzadu - podle
 * toho, kam cestující pokračuje po výstupu vůči SMĚRU JÍZDY. Žádná data netřeba,
 * jen geometrie. Vrací null, když je to jedno (cíl je kolmo / hned u zastávky).
 * `from` má být bod PŘÍJEZDU (arrivalOrigin geometrie), ne nástupní zastávka.
 */
export function surfaceExitHint(from: LatLng, to: LatLng, target: LatLng): SurfaceExit | null {
  const travel = toLocal(from, to); // směr jízdy
  const onward = toLocal(to, target); // kam jdu po výstupu
  const tl = Math.hypot(travel[0], travel[1]);
  const ol = Math.hypot(onward[0], onward[1]);
  if (tl < 1 || ol < 15) return null; // moc krátké úseky → nemá smysl radit
  const cos = (travel[0] * onward[0] + travel[1] * onward[1]) / (tl * ol);
  if (cos > 0.3) return 'front';
  if (cos < -0.3) return 'rear';
  return null;
}

/* ------------------------------------------------------------------ */
/* Ručně sbíraná orientace na peronu (sloupy/koše) - docs/DATA-SBER-PERON.md */
/* ------------------------------------------------------------------ */

/** Záznam ručního sběru (pid-metro-landmarks.json, schema platform-landmarks/v1). */
export interface PlatformLandmark {
  id: string;
  line: string;
  station: string;
  /**
   * GTFS stop_id nástupiště (např. „U306Z101P") - u metra VŽDY stop_id:
   * protisměrné koleje jsou ~4 m od sebe a číslování vozů zrcadlové, takže
   * souřadnicová varianta [lat, lng] směr nerozliší (nouzovka pro vlaky).
   */
  stationId: string | [number, number];
  targetType: 'exit' | 'transfer';
  carNumber: number;
  landmarkRef: string;
  note?: string;
  confidence?: 'verified' | 'single' | 'guess';
}

/**
 * Najde landmark záznam pro danou kolej + vůz + druh cíle. Čistá funkce
 * (testovatelná bez dat); `stationId` jako string se páruje na platformId,
 * jako souřadnice na polohu výstupní zastávky (do ~60 m).
 */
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

/** Wrapper nad lazy daty: landmark pro daný hint, nebo null (žádná data / záznam). */
export function landmarkFor(
  platformId: string,
  alight: LatLng,
  car: number,
  targetKind: 'exit' | 'transfer',
): PlatformLandmark | null {
  const data = getLandmarks() as { records?: PlatformLandmark[] } | null;
  if (!data || !Array.isArray(data.records) || data.records.length === 0) return null;
  return matchLandmark(data.records, platformId, alight, car, targetKind);
}

/** Metry mezi dvěma body v lokální rovině (equirectangular kolem `origin`). */
function toLocal(origin: LatLng, p: LatLng): [number, number] {
  const latR = (origin.lat * Math.PI) / 180;
  return [(p.lng - origin.lng) * 111320 * Math.cos(latR), (p.lat - origin.lat) * 110574];
}

/**
 * Doporučí vůz pro výstupní úsek metra.
 * @param alight souřadnice výstupní zastávky (Segment.to)
 * @param from   bod před výstupem ve směru jízdy (arrivalOrigin geometrie; nástupní
 *               zastávka jen jako fallback) - určuje směr PŘÍJEZDU na nástupiště
 * @param target kam jde cestující dál (finální cíl B nebo přestupní zastávka)
 * @returns hint, nebo null, když výstup není u známé stanice metra
 */
export function metroBoardingHint(
  alight: LatLng,
  from: LatLng,
  target: LatLng,
  /** Když jde o přestup na jinou metro linku, její název (např. „A") - pak se cílí na přestup, ne výstup. */
  transferToLine?: string,
  /** bezSchodu: uživatel má zapnuté nastavení Jen bezbariérové trasy. */
  opts?: { bezSchodu?: boolean },
): MetroBoardingHint | null {
  const DATA = getMetroExits() as RawData | null;
  if (!DATA) return null; // data ještě nenačtená (lazy-load) - hint se dorenderuje později
  // 1) Nejbližší kolej (nástupiště) k výstupní zastávce - musí sednout přesně.
  let track: RawTrack | null = null;
  let station: RawStation | null = null;
  let bestKm = 0.08; // 80 m
  for (const st of DATA.stations) {
    for (const t of st.tracks) {
      if (t.lat === undefined || t.lng === undefined || t.exits.length === 0) continue;
      const km = haversineKm(alight, { lat: t.lat, lng: t.lng });
      if (km < bestKm) {
        bestKm = km;
        track = t;
        station = st;
      }
    }
  }
  if (!track || !station) return null;

  // 2) Cíl: buď PŘESTUP na jinou linku (target = nástupiště druhé linky), nebo
  //    VÝSTUP nejblíž cíli B. Podle toho se vybere doporučený vůz.
  let recCar: number;
  let exitLabel: string;
  let steps: BoardingStep[];
  let walkSec: number;
  let targetKind: 'exit' | 'transfer';
  let exitAt: LatLng | undefined;
  let stepFree: 'ano' | 'neni' | null = null;

  if (transferToLine) {
    targetKind = 'transfer';
    exitLabel = transferToLine;
    // Předpočítaná cesta chodbami k nástupišti druhé linky (build:exits) -
    // target je nástupiště dalšího úseku, jeho GTFS souřadnice jsou přesné,
    // takže nejbližší záznam do 50 m je ten správný (protisměrné koleje jsou
    // ~17 m od sebe, ale target sedí na svou na ~0 m).
    let tr: RawTransfer | null = null;
    let trKm = 0.05;
    for (const t of track.transfers ?? []) {
      if (t.lat === undefined || t.lng === undefined) continue;
      const km = haversineKm(target, { lat: t.lat, lng: t.lng });
      if (km < trKm) {
        trKm = km;
        tr = t;
      }
    }
    if (tr) {
      recCar = tr.car;
      steps = tr.steps ?? [];
      walkSec = tr.sec;
      if (tr.lat !== undefined && tr.lng !== undefined) exitAt = { lat: tr.lat, lng: tr.lng };
    } else {
      // Fallback bez předpočtu: vůz (boarding area) nejblíž přestupní zastávce.
      steps = [];
      walkSec = 0;
      recCar = track.exits[0].car;
      let bestKm = Infinity;
      for (const a of track.areas) {
        const km = haversineKm(target, { lat: a.lat, lng: a.lng });
        if (km < bestKm) {
          bestKm = km;
          recCar = a.car;
        }
      }
    }
  } else {
    targetKind = 'exit';
    // Když uživatel chce bezbariérově, vybírá se jen z výstupů, které to umí,
    // i za cenu delší cesty (medián 25 s). Když takový na koleji není, vrátí
    // se běžná rada a označí se, aby to UI mohlo říct nahlas.
    const bezSchodu = opts?.bezSchodu === true;
    const kandidati = bezSchodu ? track.exits.filter((e) => e.stepFree) : track.exits;
    if (bezSchodu) stepFree = kandidati.length > 0 ? 'ano' : 'neni';
    const seznam = kandidati.length > 0 ? kandidati : track.exits;
    let exit = seznam[0];
    let exitKm = Infinity;
    for (const e of seznam) {
      if (e.lat === undefined || e.lng === undefined) continue;
      const km = haversineKm(target, { lat: e.lat, lng: e.lng });
      if (km < exitKm) {
        exitKm = km;
        exit = e;
      }
    }
    const varianta = stepFree === 'ano' ? exit.stepFree : undefined;
    recCar = varianta ? varianta.car : exit.car;
    exitLabel = exit.signpost || exit.exit;
    steps = (varianta ? varianta.steps : exit.steps) ?? [];
    walkSec = varianta ? varianta.sec : exit.sec;
    if (exit.lat !== undefined && exit.lng !== undefined) exitAt = { lat: exit.lat, lng: exit.lng };
  }

  // 3) Poloha doporučeného vozu vůči SMĚRU JÍZDY. Boarding areas promítneme na
  //    vektor příjezdu (from → výstup) a doporučený vůz normalizujeme v rámci
  //    jejich rozsahu: ~1 = nejdál po směru = čelo, ~0 = konec soupravy.
  //    S jedinou areou polohu určit nelze (null) - dřívější default „střed"
  //    si protiřečil s doporučením 1./5. vozu na ~43 % kolejí.
  let position: CarPosition | null = null;
  if (track.areas.length > 1) {
    const dir = toLocal(from, alight);
    const dl = Math.hypot(dir[0], dir[1]) || 1;
    const along = (a: RawArea): number => {
      const v = toLocal(alight, { lat: a.lat, lng: a.lng });
      return (v[0] * dir[0] + v[1] * dir[1]) / dl;
    };
    const vals = track.areas.map((a) => ({ car: a.car, along: along(a) }));
    const mn = Math.min(...vals.map((v) => v.along));
    const mx = Math.max(...vals.map((v) => v.along));
    const rec = vals.find((v) => v.car === recCar);
    if (rec && mx - mn > 1e-6) {
      const t = (rec.along - mn) / (mx - mn);
      position = t > 0.6 ? 'front' : t < 0.4 ? 'rear' : 'middle';
    }
  }

  const recArea = track.areas.find((a) => a.car === recCar);
  return {
    station: station.station,
    stationId: station.stationId,
    platformId: track.platformId,
    car: recCar,
    carOf: station.carCount,
    position,
    exitLabel,
    walkSec,
    steps,
    targetKind,
    stepFree,
    carAt: recArea ? { lat: recArea.lat, lng: recArea.lng } : undefined,
    exitAt,
  };
}

/**
 * Kde na nástupišti staví daný vůz - pro marker „nastupte zde" u NÁSTUPNÍ
 * stanice. Kolej se dohledá souřadnicemi (do 80 m); vrací null mimo metro
 * nebo když kolej danou boarding areu nemá.
 */
export function boardingCarPoint(stop: LatLng, car: number): LatLng | null {
  const DATA = getMetroExits() as RawData | null;
  if (!DATA) return null;
  // Nejbližší a druhá nejbližší kolej: protisměrná nástupiště jsou jen ~4 m od
  // sebe a číslují vozy zrcadlově, takže při nejednoznačnosti marker raději
  // nevykreslíme (jinak by „2. vůz" ukázal tam, kde staví vůz 4).
  let best: RawTrack | null = null;
  let bestKm = Infinity;
  let secondKm = Infinity; // vzdálenost REÁLNÉ druhé koleje (Infinity = žádná)
  for (const st of DATA.stations) {
    for (const t of st.tracks) {
      if (t.lat === undefined || t.lng === undefined) continue;
      const km = haversineKm(stop, { lat: t.lat, lng: t.lng });
      if (km < bestKm) {
        secondKm = bestKm;
        bestKm = km;
        best = t;
      } else if (km < secondKm) {
        secondKm = km;
      }
    }
  }
  if (!best || bestKm > 0.08) return null; // vítěz musí být do 80 m (dřív bylo prahem bestKm)
  // Nejednoznačné jen když je REÁLNÝ soused srovnatelně blízko (protisměrné nástupiště
  // ~4 m). Osamocená kolej (secondKm = Infinity) projde - dřív se secondKm zaselo prahem
  // 80 m a osamocená kolej ve 40-80 m se tiše potlačila.
  if (bestKm > 0.002 && Number.isFinite(secondKm) && bestKm > 0.5 * secondKm) return null;
  const area = best.areas.find((a) => a.car === car);
  return area ? { lat: area.lat, lng: area.lng } : null;
}

/** Bod featury #2 pro mapu: kde nastoupit / kde je výstup či přestup. */
export interface BoardingMapPoint {
  at: LatLng;
  kind: 'board' | 'exit' | 'transfer';
  /** Krátký text u markeru (permanentní štítek). */
  label: string;
  /** Delší vysvětlení (popup po kliknutí). */
  title: string;
}

/**
 * Markery featury #2 pro vybranou trasu: u nástupní stanice metra místo,
 * kde staví doporučený vůz, a u výstupní stanice zvolený výstup / přestupní
 * nástupiště. Stejná logika výběru cíle jako v detailu trasy (renderDetail).
 */
export function collectBoardingMapPoints(
  segments: Segment[],
  metroLineIds: Set<string>,
  metroLineName: (id: string) => string | undefined,
): BoardingMapPoint[] {
  const out: BoardingMapPoint[] = [];
  const finalDest = segments.length ? segments[segments.length - 1].to : null;
  if (!finalDest) return out;
  segments.forEach((seg, i) => {
    if (seg.kind !== 'transit' || !metroLineIds.has(seg.refId)) return;
    const nextTransit = segments.slice(i + 1).find((s) => s.kind === 'transit');
    const target = nextTransit ? nextTransit.from : finalDest;
    const isMetroTransfer = !!(nextTransit && metroLineIds.has(nextTransit.refId));
    const transferLine = isMetroTransfer
      ? (nextTransit && metroLineName(nextTransit.refId)) || 'jinou linku'
      : undefined;
    const hint = metroBoardingHint(seg.to, arrivalOrigin(seg.geometry, seg.from), target, transferLine);
    if (!hint) return;
    const board = boardingCarPoint(seg.from, hint.car);
    if (board) {
      out.push({
        at: board,
        kind: 'board',
        label: `${hint.car}. vůz`,
        title: `Nastupte zde do ${hint.car}. vozu z ${hint.carOf}${hint.position ? ` (${positionLabel(hint.position)})` : ''} - vystoupíte nejblíž cíli.`,
      });
    }
    if (hint.exitAt) {
      out.push(
        hint.targetKind === 'transfer'
          ? {
              at: hint.exitAt,
              kind: 'transfer',
              label: `přestup ${hint.exitLabel}`,
              title: `Přestup na linku ${hint.exitLabel} - ${hint.car}. vůz staví nejblíž přestupní chodbě.`,
            }
          : {
              at: hint.exitAt,
              kind: 'exit',
              label: 'výstup',
              title: `Výstup „${hint.exitLabel}" - nejblíž od ${hint.car}. vozu.`,
            },
      );
    }
  });
  return out;
}
