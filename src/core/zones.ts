/**
 * Zóny výhodnosti: mřížka buněk nad mapou, pro každou buňku se spočítá
 * vybraná metrika cesty buňka → cíl B napříč zapnutými režimy.
 *
 * Hromadný výpočet používá výhradně odhadový model (vzdušná čára ×
 * nepřímost; u MHD předpočtené očekávané časy z každé zastávky), takže
 * je rychlý i pro tisíce buněk a nezávislý na externích službách.
 */
import { haversineKm, type Bounds } from './geo';
import { accessParams, estimateUncertainty, pickFare, ptReliability } from './planner';
import {
  buildExpectedField,
  expectedPtMinutes,
  type ExpectedPtField,
} from './transit';
import type {
  LatLng,
  ModeProfile,
  TransitNetwork,
  ZoneGrid,
  ZoneMetric,
} from './types';

export const ZONE_METRIC_LABELS: Record<ZoneMetric, string> = {
  bestMode: 'Nejlepší režim (čas)',
  weighted: 'Vážená kombinace',
  time: 'Celkový čas',
  wait: 'Čekání',
  cost: 'Cena',
  emissions: 'Emise CO₂',
  effort: 'Fyzická náročnost',
  comfort: 'Komfort',
  transfers: 'Přestupy',
  uncertainty: 'Nejistota odhadu',
  catchment: 'Spádová zastávka MHD',
};

/**
 * Vrstvy, které se nabízejí v rozhraní.
 *
 * Chybí `wait`, `effort`, `comfort` a `transfers`: **změřeno na ostré PID síti**
 * (4 596 zastávek, výchozí režimy), že mají po celé mřížce jedinou hodnotu -
 * čekání a přestupy všude 0, komfort všude 5, náročnost všude 1. Důvod je
 * systémový: metrika ukazuje hodnotu VÍTĚZNÉHO režimu buňky a tím je skoro
 * všude auto nebo kolo, které nečekají a nepřestupují. Legenda pak pětkrát
 * opakuje tutéž hodnotu a vrstva nenese žádnou informaci.
 *
 * Kód metrik zůstává - počítají se dál a dají se vrátit, jakmile bude výpočet
 * dávat smysl (např. vrstva jen pro MHD).
 */
export const ZONE_METRICS_UI: ZoneMetric[] = [
  'bestMode',
  'weighted',
  'time',
  'cost',
  'emissions',
  'uncertainty',
  'catchment',
];

export const ZONE_METRIC_UNITS: Record<ZoneMetric, string> = {
  bestMode: '',
  weighted: 'skóre',
  time: 'min',
  wait: 'min',
  cost: 'Kč',
  emissions: 'g CO₂',
  effort: '/5',
  comfort: '/5',
  transfers: '×',
  uncertainty: '± min',
  catchment: '',
};

/** Krátké vysvětlení metriky pro legendu/nápovědu. */
export const ZONE_METRIC_HELP: Record<ZoneMetric, string> = {
  bestMode: 'Barva místa = režim, který je odsud do cíle nejrychlejší.',
  weighted: 'Barva místa = režim s nejlepším poměrem času, ceny, komfortu a emisí podle vašich vah.',
  time: 'Jak dlouho trvá cesta do cíle nejrychlejším režimem.',
  wait: 'Kolik se odsud čeká (na spoj, sdílené vozidlo…).',
  cost: 'Kolik cesta do cíle stojí nejrychlejším režimem.',
  emissions: 'Emise CO₂ cesty do cíle.',
  effort: 'Jak fyzicky náročná je cesta (1 = bez námahy, 5 = velká námaha).',
  comfort: 'Pohodlí cesty (vyšší = lepší).',
  transfers: 'Počet přestupů cestou do cíle.',
  uncertainty: 'Jak moc se může skutečný čas lišit od odhadu.',
  catchment:
    'Barva místa = nejvýhodnější nástupní zastávka MHD, na kterou se odsud vyplatí dojít pěšky. ' +
    'Stejná barva = spádový okruh jedné zastávky (odkud všude se na ni chodí). Vyžaduje nahranou síť MHD.',
};

interface CellModeMetrics {
  time: number;
  wait: number;
  cost: number;
  emissions: number;
  effort: number;
  comfort: number;
  transfers: number;
  uncertainty: number;
  /** Krytí 0-1: u limitu vzdálenosti režim plynule bledne (žádná tvrdá hrana). */
  edge: number;
}

/** Plynulé vyblednutí u limitu: 1 do 80 % limitu, pak hladce k 0 na limitu. */
function edgeFade(crowKm: number, maxKm: number | undefined): number {
  if (maxKm === undefined || maxKm <= 0) return 1;
  const t = crowKm / maxKm;
  if (t <= 0.8) return 1;
  if (t >= 1) return 0;
  const x = (1 - t) / 0.2; // 1 → 0 na posledních 20 % limitu
  return x * x * (3 - 2 * x); // smoothstep
}

/**
 * Poctivost tvrzení „tady je nejlepší X": když i nejlepší varianta trvá
 * absurdně dlouho (např. jediná dostupná je 3h chůze, protože data MHD
 * danou oblast nepokrývají), barva slábne - silná barva = silné tvrzení.
 * 1 do 60 min, plynule k 0,25 na 180+ min.
 */
function sanityFade(timeMin: number): number {
  if (timeMin <= 60) return 1;
  if (timeMin >= 180) return 0.25;
  const x = 1 - (timeMin - 60) / 120;
  return 0.25 + 0.75 * (x * x * (3 - 2 * x));
}

/** Výchozí fyzická náročnost podle druhu režimu (1-5). */
export function defaultEffort(kind: ModeProfile['kind']): number {
  switch (kind) {
    case 'walk':
      return 3.5;
    case 'bike':
      return 3;
    case 'skate':
      return 4.5;
    case 'micro':
      return 2;
    case 'car':
      return 1;
    case 'pt':
      return 1.5;
    case 'combined':
      return 2.5;
    default:
      return 3;
  }
}

export interface ZoneWeights {
  time: number;
  cost: number;
  comfort: number;
  emissions: number;
  /** Penalizace prostojů (čekání na spoj) - stejná váha jako v doporučení tras. */
  wait: number;
}

/**
 * Vážené skóre buňky pro metriku „weighted" (nižší = lepší).
 * Normalizace pevnými škálami (60 min, 100 Kč, 1000 g CO₂), aby šlo
 * skóre porovnávat mezi buňkami bez globálního průchodu navíc.
 */
function weightedScore(m: CellModeMetrics, w: ZoneWeights): number {
  const wSum = w.time + w.cost + w.comfort + w.emissions + w.wait || 1;
  const tN = Math.min(2, m.time / 60);
  const cN = Math.min(2, m.cost / 100);
  const pN = (5 - m.comfort) / 4;
  const eN = Math.min(2, m.emissions / 1000);
  const wN = Math.min(2, m.wait / 30);
  return (w.time * tN + w.cost * cN + w.comfort * pN + w.emissions * eN + w.wait * wN) / wSum;
}

/** Metriky režimu z bodu p do cíle - odhadový model (bez externích dat). */
function evalMode(
  p: LatLng,
  mode: ModeProfile,
  crowKm: number,
  ptField: ExpectedPtField | null,
  net: TransitNetwork,
  walk: { speedKmh: number; circuity: number; comfort: number },
  calib?: Record<string, number>,
  /** Globální tarif (Kč) pro linky s costFlat 0 (GTFS) - parita s plánovačem. */
  defaultFareCzk?: number,
  /** Emise dojezdu na zastávku (g/km) u kombinovaných režimů - P+R autem není zadarmo. */
  accessEmisPerKm = 0,
  /**
   * Návazný režim prvního úseku u kombinovaných (kolo, auto). Kombinovaný
   * režim sám má speedKmh 0 a jen odkazuje `accessModeId`, takže se počítat
   * musí z něj - dřív to zóny obcházely podlahou 12 km/h.
   */
  accessMode: ModeProfile | null = null,
): CellModeMetrics | null {
  if (mode.kind === 'pt' || mode.kind === 'combined') {
    if (!ptField) return null;
    // Táž funkce jako v plánovači (accessParams), ať mapa netvrdí něco jiného
    // než seznam tras: dřív zóny braly vždy pěší nepřímost, rychlost
    // podlahovaly na 12 km/h a autu dovolily jen 5 km na zastávku místo 15.
    const { speedKmh: accessSpeed, circuity: accessCirc, maxAccessKm: maxAccess } = accessParams(
      mode.kind === 'combined' ? accessMode : null,
      walk,
      net.maxAccessKm,
    );
    const r = expectedPtMinutes(p, ptField, accessSpeed, accessCirc, maxAccess);
    if (!Number.isFinite(r.minutes) || r.stopIndex < 0) return null;
    // Vlastnosti CELÉ cesty z VÍTĚZNÉ nástupní zastávky (r.stopIndex). Čistě
    // pěší optimum (žádný nástup) = zdarma, bez emisí, komfort chůze - dřívější
    // defaulty účtovaly chůzi u cíle 30 Kč a obracely gradient ceny/emisí.
    // Linky s costFlat 0 (GTFS) dostanou globální tarif, stejně jako plánovač.
    const si = r.stopIndex;
    const rode = ptField.boardings[si] > 0;
    const transfers = Math.max(0, ptField.boardings[si] - 1);
    const reliability = ptReliability(transfers, false); // walk access = bez přístupového režimu (parita s plánovačem)
    // Cena musí vycházet ze stejného tarifu jako seznam tras, jinak vrstva
    // „Cena" tvrdí 30 Kč tam, kde plánovač účtuje 39. Doba pro výběr jízdenky
    // = od nástupu do cíle, tedy bez čekání na první spoj (to se needěje
    // s označenou jízdenkou). Zbývá v ní výstupní chůze, kterou zónový model
    // od jízdy neodděluje - drobné nadhodnocení u cest těsně pod hranicí.
    const ticketMin = Math.max(0, ptField.minutesFromStop[si] - ptField.boardWait[si]);
    const fare = !rode
      ? 0
      : ptField.pathCost[si] > 0
        ? ptField.pathCost[si]
        : (pickFare(net.fares, ticketMin) ?? defaultFareCzk ?? 0);
    return {
      time: r.minutes,
      wait: r.wait,
      cost: fare,
      emissions: ptField.pathEmis[si] + accessEmisPerKm * r.accessKm,
      effort: (mode.effort ?? defaultEffort(mode.kind)) + transfers * 0.3,
      comfort: rode ? ptField.pathComfort[si] : walk.comfort,
      transfers,
      uncertainty: estimateUncertainty(r.minutes, reliability, false),
      edge: edgeFade(r.accessKm, maxAccess),
    };
  }

  // Přímé režimy.
  if (mode.maxDistanceKm !== undefined && crowKm > mode.maxDistanceKm) return null;
  if (mode.minDistanceKm !== undefined && crowKm < mode.minDistanceKm) return null;
  if (mode.speedKmh <= 0) return null;
  // Kalibrace reálnou trasou: poměr skutečné a odhadnuté délky A→B.
  const km = crowKm * mode.circuity * (calib?.[mode.id] ?? 1);
  const time = mode.setupMin + mode.waitMin + (km / mode.speedKmh) * 60 + mode.teardownMin;
  return {
    time,
    wait: mode.waitMin,
    cost: mode.costFixed + mode.costPerKm * km,
    emissions: mode.emissionsPerKm * km,
    effort: mode.effort ?? defaultEffort(mode.kind),
    comfort: mode.comfort,
    transfers: 0,
    uncertainty: estimateUncertainty(time, mode.reliability, false),
    edge: edgeFade(crowKm, mode.maxDistanceKm),
  };
}

export interface ZoneParams {
  bounds: Bounds;
  destination: LatLng;
  modes: ModeProfile[];
  transit: TransitNetwork;
  metric: ZoneMetric;
  /** Počet sloupců mřížky (řádky dle poměru stran), výchozí 56. */
  cols?: number;
  /** Jen tyto režimy (id) vstupují do výpočtu; undefined = všechny zapnuté. */
  modeIds?: string[] | null;
  /** Čas odjezdu (ms) - čekání na spoje dle jízdního řádu v tomto čase. */
  departMs?: number;
  /** Váhy pro metriku „weighted". */
  weights?: ZoneWeights;
  /** Globální tarif (Kč) pro linky s costFlat 0 (GTFS import) - parita s plánovačem. */
  defaultFareCzk?: number;
  /**
   * Lokální kalibrace nepřímosti z REÁLNÝCH tras (modeId → násobič).
   * Plánovač zná skutečnou délku trasy A→B; poměr k odhadu (vzdušná ×
   * nepřímost) zachycuje terén (řeky, rybníky, zástavba) a zóny ho
   * převezmou - odhad buněk pak sedí na to, co uživatel vidí ve výsledcích.
   */
  circuityCalibration?: Record<string, number>;
}

/**
 * Spočítá mřížku zón. Pro každou buňku vybere NEJVÝHODNĚJŠÍ režim podle
 * zvolené metriky (čas → nejrychlejší, cena → nejlevnější, komfort →
 * nejpohodlnější, weighted → nejlepší vážené skóre…) a vrátí hodnotu
 * této metriky (u bestMode/weighted se barví barvou vítězného režimu).
 *
 * Složitost: O(buňky × režimy) + jeden předpočet MHD pole (Bellman-Ford
 * nad zastávkami). Pro 56×N buněk jde o tisíce levných vyhodnocení - bez
 * síťových volání, vhodné i pro přepočet při posunu časového posuvníku.
 */
export function computeZoneGrid(params: ZoneParams): ZoneGrid {
  const { bounds, destination, transit, metric } = params;
  const wanted = params.modeIds;
  const modes = params.modes.filter(
    (m) => m.enabled && (!wanted || wanted.length === 0 || wanted.includes(m.id)),
  );
  const cols = params.cols ?? 56;
  const weights = params.weights ?? { time: 1, cost: 0.5, comfort: 0.3, emissions: 0.3, wait: 0.3 };
  const latSpan = bounds.north - bounds.south;
  const lngSpan = bounds.east - bounds.west;
  // Poměr stran v metrech, ať jsou buňky zhruba čtvercové.
  const midLat = (bounds.north + bounds.south) / 2;
  const aspect =
    (latSpan * 110.574) / Math.max(1e-9, lngSpan * 111.32 * Math.cos((midLat * Math.PI) / 180));
  const rows = Math.max(8, Math.min(90, Math.round(cols * aspect)));

  const walkMode = params.modes.find((m) => m.id === 'walk');
  const walk = walkMode
    ? { speedKmh: walkMode.speedKmh, circuity: walkMode.circuity, comfort: walkMode.comfort }
    : { speedKmh: 4.8, circuity: 1.25, comfort: 3 };

  // Emise dojezdu na zastávku u kombinovaných režimů (P+R autem ~150 g/km) -
  // plánovač je účtuje (access úsek), zóny musí taky, jinak P+R vychází
  // nerealisticky zeleně a vyhrává nad poctivě počítanými přímými režimy.
  const accessModes = new Map<string, ModeProfile>();
  for (const m of modes) {
    if (m.kind !== 'combined' || !m.accessModeId) continue;
    const am = params.modes.find((x) => x.id === m.accessModeId);
    if (am) accessModes.set(m.id, am);
  }

  // Catchment (spádové okruhy zastávek) potřebuje MHD pole vždy, i když
  // uživatel nemá zapnutý žádný MHD režim v čipech.
  const needsPt = metric === 'catchment' || modes.some((m) => m.kind === 'pt' || m.kind === 'combined');
  const ptField = needsPt
    ? buildExpectedField(destination, transit, walk.speedKmh, walk.circuity, params.departMs)
    : null;

  const cells: ZoneGrid['cells'] = [];
  let min = Infinity;
  let max = -Infinity;

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const lat = bounds.south + ((r + 0.5) / rows) * latSpan;
      const lng = bounds.west + ((c + 0.5) / cols) * lngSpan;
      const p = { lat, lng };
      const crowKm = haversineKm(p, destination);

      // Spádová zastávka (catchment): buňku obarvíme podle nástupní zastávky,
      // na kterou se odsud vyplatí dojít pěšky (min. docházka + očekávaný čas
      // té zastávky do cíle). Buňky se stejnou zastávkou = její spádový okruh.
      if (metric === 'catchment') {
        let stopId: string | undefined;
        let value = NaN;
        let alpha = 0;
        if (ptField) {
          const pt = expectedPtMinutes(p, ptField, walk.speedKmh, walk.circuity, transit.maxAccessKm);
          if (pt.stopIndex >= 0 && Number.isFinite(pt.minutes)) {
            stopId = ptField.stops[pt.stopIndex].id;
            value = pt.stopIndex;
            alpha = edgeFade(pt.accessKm, transit.maxAccessKm) * sanityFade(pt.minutes);
          }
        }
        cells.push({ lat, lng, value, bestModeId: '', stopId, alpha });
        continue;
      }

      // Nejvýhodnější režim PODLE ZVOLENÉ METRIKY (ne vždy podle času).
      let bestModeId = '';
      let bestScore = Infinity;
      let bestMetrics: CellModeMetrics | null = null;
      for (const mode of modes) {
        const am = accessModes.get(mode.id) ?? null;
        const m = evalMode(
          p, mode, crowKm, ptField, transit, walk, params.circuityCalibration,
          params.defaultFareCzk, am?.emissionsPerKm ?? 0, am,
        );
        if (!m) continue;
        const s = selectionScore(m, metric, weights);
        if (s < bestScore) {
          bestScore = s;
          bestModeId = mode.id;
          bestMetrics = m;
        }
      }

      let value = NaN;
      if (bestMetrics) {
        value =
          metric === 'bestMode'
            ? modes.findIndex((m) => m.id === bestModeId)
            : metric === 'weighted'
              ? weightedScore(bestMetrics, weights)
              : bestMetrics[metric];
        if (metric !== 'bestMode' && Number.isFinite(value)) {
          min = Math.min(min, value);
          max = Math.max(max, value);
        }
      }
      cells.push({
        lat,
        lng,
        value,
        bestModeId,
        // Krytí: blednutí u limitů vzdálenosti × poctivost u absurdních časů.
        alpha: bestMetrics ? bestMetrics.edge * sanityFade(bestMetrics.time) : 1,
      });
    }
  }

  if (!Number.isFinite(min)) {
    min = 0;
    max = 1;
  }

  return {
    cells,
    cols,
    rows,
    bounds,
    metric,
    min,
    max,
    legend:
      metric === 'catchment'
        ? buildCatchmentLegend(cells, ptField)
        : buildLegend(metric, min, max, modes),
  };
}

/**
 * Hodnota, podle které se vybírá vítězný režim buňky (nižší = lepší).
 * bestMode drží historické chování (čas); komfort se obrací.
 */
function selectionScore(m: CellModeMetrics, metric: ZoneMetric, w: ZoneWeights): number {
  switch (metric) {
    case 'bestMode':
    case 'time':
      return m.time;
    case 'weighted':
      return weightedScore(m, w);
    case 'comfort':
      return -m.comfort;
    case 'wait':
      return m.wait;
    case 'cost':
      return m.cost;
    case 'emissions':
      return m.emissions;
    case 'effort':
      return m.effort;
    case 'transfers':
      return m.transfers;
    case 'uncertainty':
      return m.uncertainty;
    case 'catchment':
      // Catchment se řeší samostatnou větví v computeZoneGrid; pro úplnost
      // vracíme čas (kdyby se sem přes tuto metriku někdo dostal).
      return m.time;
  }
}

/* ------------------------------------------------------------------ */
/* Barvy a legenda                                                     */
/* ------------------------------------------------------------------ */

/** Plynulý gradient (modrá → tyrkys → žlutá → oranžová) pro číselné metriky. */
const GRADIENT: Array<[number, [number, number, number]]> = [
  [0, [38, 100, 235]],
  [0.35, [22, 178, 172]],
  [0.65, [241, 196, 15]],
  [1, [235, 87, 35]],
];

export function gradientColor(t: number): [number, number, number] {
  const x = Math.max(0, Math.min(1, t));
  for (let i = 1; i < GRADIENT.length; i++) {
    const [t1, c1] = GRADIENT[i - 1];
    const [t2, c2] = GRADIENT[i];
    if (x <= t2) {
      const f = (x - t1) / (t2 - t1);
      return [
        Math.round(c1[0] + (c2[0] - c1[0]) * f),
        Math.round(c1[1] + (c2[1] - c1[1]) * f),
        Math.round(c1[2] + (c2[2] - c1[2]) * f),
      ];
    }
  }
  return GRADIENT[GRADIENT.length - 1][1];
}

export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [120, 120, 120];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const rgbToHex = (c: [number, number, number]): string =>
  `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;

/** Barva buňky: u bestMode/weighted barva vítězného režimu, jinak gradient min→max. */
export function cellColor(
  grid: ZoneGrid,
  value: number,
  bestModeId: string,
  modes: ModeProfile[],
  stopId?: string,
): [number, number, number] | null {
  if (grid.metric === 'catchment') {
    return stopId ? stopColor(stopId) : null;
  }
  if (grid.metric === 'bestMode' || grid.metric === 'weighted') {
    const mode = modes.find((m) => m.id === bestModeId);
    if (!mode || !bestModeId) return null;
    return hexToRgb(mode.color);
  }
  if (!Number.isFinite(value)) return null;
  const span = grid.max - grid.min;
  const t = span < 1e-9 ? 0 : (value - grid.min) / span;
  // U komfortu je vyšší lepší - otočíme škálu, ať „lepší" je vždy modré.
  return gradientColor(grid.metric === 'comfort' ? 1 - t : t);
}

function buildLegend(
  metric: ZoneMetric,
  min: number,
  max: number,
  modes: ModeProfile[],
): ZoneGrid['legend'] {
  if (metric === 'bestMode' || metric === 'weighted') {
    return modes.filter((m) => m.enabled).map((m) => ({ color: m.color, label: m.name }));
  }
  const unit = ZONE_METRIC_UNITS[metric];
  const stops = [0, 0.25, 0.5, 0.75, 1];
  return stops.map((t) => {
    const v = min + (max - min) * t;
    const shown = metric === 'comfort' ? 1 - t : t;
    return {
      color: rgbToHex(gradientColor(shown)),
      label: `${formatLegendValue(v, metric)} ${unit}`.trim(),
    };
  });
}

function formatLegendValue(v: number, metric: ZoneMetric): string {
  if (metric === 'cost' || metric === 'emissions') return String(Math.round(v));
  if (metric === 'transfers') return String(Math.round(v));
  if (metric === 'weighted') return (Math.round(v * 100) / 100).toString();
  return (Math.round(v * 10) / 10).toString();
}

/* ------------------------------------------------------------------ */
/* Spádové okruhy zastávek (metrika catchment)                         */
/* ------------------------------------------------------------------ */

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

/**
 * Stabilní, dobře rozlišitelná barva zastávky z jejího id - pro spádové
 * okruhy (buňky patřící téže nástupní zastávce dostanou stejnou barvu).
 */
export function stopColor(id: string): [number, number, number] {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0;
  // Avalanche (murmur3 finalizer): i sousední id (s1, s2, s3…) tak dají
  // výrazně odlišné odstíny, aby spádové okruhy nesplývaly.
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  h ^= h >>> 16;
  const hue = h % 360;
  const sat = 0.6 + ((h >>> 9) % 22) / 100; // 0,60-0,82
  const light = 0.5 + ((h >>> 17) % 14) / 100; // 0,50-0,64
  return hslToRgb(hue, sat, light);
}

/** Legenda catchment: nejčastější nástupní zastávky (jméno + jejich barva). */
function buildCatchmentLegend(
  cells: ZoneGrid['cells'],
  ptField: ExpectedPtField | null,
): ZoneGrid['legend'] {
  if (!ptField) return [];
  const nameById = new Map(ptField.stops.map((s) => [s.id, s.name]));
  const counts = new Map<string, number>();
  for (const c of cells) {
    if (!c.stopId) continue;
    counts.set(c.stopId, (counts.get(c.stopId) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([id]) => ({ color: rgbToHex(stopColor(id)), label: nameById.get(id) ?? id }));
}
