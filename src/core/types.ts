/**
 * Centrální datové typy výpočtového jádra.
 * Jádro je čistě výpočetní - žádná závislost na DOM ani na mapové knihovně.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export interface NamedPoint extends LatLng {
  /** Uživatelské pojmenování bodu (např. „Domov"). */
  name?: string;
  /** Adresa či popis z geokodéru. */
  address?: string;
  /**
   * Označení stanoviště / nástupiště v rámci uzlu (GTFS `platform_code`),
   * např. „C" na Černém Mostě nebo „2" u metra. Velké uzly mají desítky
   * sloupků se stejným názvem, takže bez tohohle se nedá poznat, kam jít.
   */
  platform?: string;
}

/** Kategorie dopravního režimu. */
export type ModeKind =
  | 'walk' // pěší režimy
  | 'bike' // cyklistické režimy
  | 'micro' // mikromobilita (koloběžky…)
  | 'skate' // brusle a obdobné
  | 'car' // individuální motorová doprava
  | 'pt' // veřejná doprava
  | 'combined' // kombinované varianty
  | 'custom'; // uživatelský režim

/** Profil OSRM routování, pokud má režim používat reálnou geometrii. */
export type RoutingProfile = 'foot' | 'bike' | 'car';

/** Parametry jednoho dopravního režimu. */
export interface ModeProfile {
  id: string;
  kind: ModeKind;
  name: string;
  /** Emoji ikona (jednoduché, bez závislostí). */
  icon: string;
  color: string;
  enabled: boolean;
  /** Průměrná cestovní rychlost v km/h. */
  speedKmh: number;
  /** Koeficient nepřímosti: reálná délka / vzdušná čára (≥ 1). */
  circuity: number;
  /** Fixní zdržení na začátku v minutách (odemknutí, hledání…). */
  setupMin: number;
  /** Fixní zdržení na konci v minutách (parkování, zamknutí…). */
  teardownMin: number;
  /** Průměrné čekání v minutách (např. na sdílenou koloběžku). */
  waitMin: number;
  /** Fixní cena v Kč. */
  costFixed: number;
  /** Cena za km v Kč. */
  costPerKm: number;
  /** Emise v g CO₂ na km. */
  emissionsPerKm: number;
  /** Komfort 1-5 (5 = nejpohodlnější). */
  comfort: number;
  /** Spolehlivost 0-1 (1 = velmi spolehlivý odhad). */
  reliability: number;
  /** Je režim bezbariérový? */
  accessible: boolean;
  /** Funguje bez vlastního auta? */
  carFree: boolean;
  /** Nad tuto vzdálenost (km vzdušně) režim nedává smysl. */
  maxDistanceKm?: number;
  /** Pod tuto vzdálenost (km vzdušně) režim nedává smysl. */
  minDistanceKm?: number;
  /** Fyzická náročnost 1-5 (5 = nejnáročnější); pro metriku zón. */
  effort?: number;
  /** OSRM profil pro reálnou geometrii; null = vždy odhad. */
  routingProfile: RoutingProfile | null;
  /** Přístupový režim pro kombinaci s MHD (id režimu), pokud jde o kombinovaný režim. */
  accessModeId?: string;
  /** Uživatelsky vytvořený režim (lze smazat). */
  userDefined?: boolean;
}

/** Zastávka veřejné dopravy. */
export interface TransitStop {
  id: string;
  name: string;
  lat: number;
  lng: number;
  /** Označení stanoviště v uzlu (GTFS `platform_code`), viz {@link NamedPoint.platform}. */
  platform?: string;
}

export type TransitVehicle = 'bus' | 'tram' | 'metro' | 'train' | 'ferry';

/** Linka veřejné dopravy s jízdním řádem (interval, nebo explicitní odjezdy). */
export interface TransitLine {
  id: string;
  name: string;
  /** GTFS route_short_name (před rozlišením směrů v názvu) - klíč pro předpočítané tvary linek. */
  shortName?: string;
  vehicle: TransitVehicle;
  color: string;
  /** Posloupnost id zastávek. */
  stopIds: string[];
  /** Interval mezi spoji v minutách (pokud nejsou explicitní odjezdy). */
  headwayMin?: number;
  /** Začátek provozu „HH:MM" (lokální čas Europe/Prague). */
  firstDep?: string;
  /** Konec provozu „HH:MM". */
  lastDep?: string;
  /** Explicitní odjezdy z výchozí zastávky „HH:MM" (mají přednost před intervalem). */
  departures?: string[];
  /**
   * Indexy do {@link stopIds}, kde spoj staví **na znamení** (GTFS pickup/drop_off
   * type 3). V PID je takových záznamů dvě třetiny - bez znamení rukou nebo bez
   * zmáčknutí STOP vůz nezastaví, takže je to pro cestujícího zásadní.
   * Ukládá se jako indexy, ne id, kvůli velikosti persistovaného stavu.
   */
  onRequestIdx?: number[];
  /** Indexy do {@link stopIds}, kde spoj jede jen po telefonické objednávce (typ 2). */
  onPhoneIdx?: number[];
  /** Cestovní rychlost mezi zastávkami v km/h. */
  speedKmh: number;
  /** Pobyt v zastávce v minutách. */
  dwellMin: number;
  /** Cena jedné jízdy v Kč (přestup v rámci sítě se nepřičítá). */
  costFlat: number;
  /** Emise g CO₂/os·km. */
  emissionsPerKm: number;
  comfort: number;
  accessible: boolean;
  /** Jezdí oběma směry. */
  bidirectional: boolean;
}

/** Síť veřejné dopravy (ručně zadaná, nebo demo model). */
export interface TransitNetwork {
  stops: TransitStop[];
  lines: TransitLine[];
  /** Maximální docházka na zastávku v km (vzdušně). */
  maxAccessKm: number;
  /** Čas na přestup v minutách (přesun + rezerva). */
  transferMin: number;
  /** Zdroj sítě - kvůli transparentnosti odhadu. */
  source: 'manual' | 'demo' | 'gtfs';
  /**
   * Časově odstupňovaný tarif z feedu (GTFS `fare_attributes.txt`), seřazený
   * od nejlevnějšího. PID má 39 Kč do 30 min, 50 Kč do 90 min, 60 Kč bez limitu.
   * Bez něj se použije výchozí jízdné z parametrů (dřív plochých 30 Kč pro vše).
   */
  fares?: TransitFare[];
}

/** Jedna jízdenka: cena a doba platnosti (null = bez časového omezení). */
export interface TransitFare {
  czk: number;
  maxMin: number | null;
}

export type SegmentKind = 'walk' | 'ride' | 'transit' | 'wait' | 'setup' | 'teardown';

/** Jeden úsek trasy. */
export interface Segment {
  kind: SegmentKind;
  /** Id režimu nebo linky. */
  refId: string;
  label: string;
  from: NamedPoint;
  to: NamedPoint;
  /** Minuty od t0. */
  startMin: number;
  endMin: number;
  distanceKm: number;
  geometry: LatLng[];
  /** true = geometrie z reálného routování, false = odhad. */
  realGeometry: boolean;
  cost: number;
  emissions: number;
  color: string;
  icon: string;
  /** Druh vozidla u úseku MHD - rozhoduje, jaká rada dává smysl (loď nemá „přední část vozu"). */
  vehicle?: TransitVehicle;
  /** Nástupní zastávka je na znamení / jen na objednávku - cestující musí něco udělat. */
  boardRequest?: 'signal' | 'phone';
  /** Totéž pro výstupní zastávku (zmáčknout STOP). */
  exitRequest?: 'signal' | 'phone';
  note?: string;
}

export type DataSource = 'real' | 'estimate' | 'mixed';

/** Jedna kandidátní trasa (varianta) k porovnání. */
export interface Itinerary {
  id: string;
  modeId: string;
  name: string;
  icon: string;
  color: string;
  /** Odjezd a příjezd v ms od epochy (UTC). */
  departureMs: number;
  arrivalMs: number;
  totalMin: number;
  distanceKm: number;
  waitMin: number;
  transfers: number;
  cost: number;
  emissions: number;
  comfort: number;
  reliability: number;
  /** Odhad nejistoty ± min. */
  uncertaintyMin: number;
  segments: Segment[];
  dataSource: DataSource;
  badges: string[];
  accessible: boolean;
  carFree: boolean;
  /** Stručné vysvětlení, proč/kdy se varianta hodí. */
  why: string;
  /** Vysvětlení štítku „Doporučujeme" - z čeho doporučení vychází. */
  recommendReason?: string;
  /** Vysvětlení porušení časového okna (jen u „nejbližších možných" tras). */
  windowNote?: string;
}

/** Nemožná varianta - zobrazíme s důvodem, nepadáme. */
export interface InfeasibleResult {
  modeId: string;
  name: string;
  icon: string;
  reason: string;
}

/** Doladění výpočtu z parametrů/profilu (vše volitelné s rozumnými výchozími). */
export interface PlanTuning {
  /** Násobič doby jízdy autem v čase odjezdu (model špičky), ≥ 1. */
  carTimeFactor?: number;
  /** Přebírat dobu jízdy z routovací služby u režimů s profilem „car". */
  useProviderDuration?: boolean;
  /** Jízdné pro linky bez vlastního tarifu (Kč) - např. GTFS import. */
  defaultFareCzk?: number;
  /** Max. počet přestupů MHD. */
  maxTransfers?: number;
}

/**
 * Časová okna hledání. Všechno je vždy interval [from, to]; null = bez
 * omezení na dané straně. Prázdná obě okna → odjezd „od teď" (departMs).
 */
export interface PlanWindows {
  depFromMs: number | null;
  depToMs: number | null;
  arrFromMs: number | null;
  arrToMs: number | null;
}

export interface PlanRequest {
  origin: NamedPoint;
  destination: NamedPoint;
  /** Referenční čas odjezdu v ms (výchozí spodek okna odjezdu). */
  departMs: number;
  /** Nejzazší čas příjezdu v ms (legacy filtr; nahrazují okna). */
  arriveByMs?: number;
  /** Časová okna odjezdu/příjezdu. */
  windows?: PlanWindows;
  /**
   * Strategie hledání: 'earliest' = co nejdřív dorazit (výchozí chování),
   * 'latest' = odjet co nejpozději při dodržení okna příjezdu.
   */
  strategy?: 'default' | 'earliest' | 'latest';
  modes: ModeProfile[];
  transit: TransitNetwork;
  tuning?: PlanTuning;
}

export interface PlanResult {
  itineraries: Itinerary[];
  infeasible: InfeasibleResult[];
  /**
   * Nejbližší možné trasy, když okna nesplní nikdo - každá s windowNote,
   * o kolik a proč okno míjí. Prázdné, pokud aspoň jedna trasa vyhovuje.
   */
  nearest: Itinerary[];
  /** Vzdušná vzdálenost A-B v km. */
  crowKm: number;
  warnings: string[];
}

export type SortKey =
  | 'time'
  | 'arrival'
  | 'departure'
  | 'cost'
  | 'wait'
  | 'emissions'
  | 'distance'
  | 'comfort'
  | 'transfers'
  | 'score';

export interface SortOptions {
  key: SortKey;
  /** Filtr: jen bez auta. */
  carFreeOnly: boolean;
  /** Filtr: jen bezbariérové. */
  accessibleOnly: boolean;
  /** Váhy pro skóre „doporučeno" (0-1). */
  weights: { time: number; cost: number; comfort: number; emissions: number; wait: number };
}

/** Metrika pro mapové zóny. */
export type ZoneMetric =
  | 'bestMode'
  | 'weighted'
  | 'time'
  | 'wait'
  | 'cost'
  | 'emissions'
  | 'effort'
  | 'comfort'
  | 'transfers'
  | 'uncertainty'
  | 'catchment';

export interface ZoneCell {
  lat: number;
  lng: number;
  /** Hodnota vybrané metriky (u bestMode index režimu, u catchment index zastávky). */
  value: number;
  /** Id nejlepšího režimu pro buňku. */
  bestModeId: string;
  /** Id nejvýhodnější nástupní zastávky (jen metrika catchment - spádové okruhy). */
  stopId?: string;
  /** Krytí 0-1 - plynulé vyblednutí u limitu vzdálenosti (žádná tvrdá hrana). */
  alpha?: number;
}

export interface ZoneGrid {
  cells: ZoneCell[];
  cols: number;
  rows: number;
  bounds: { south: number; west: number; north: number; east: number };
  metric: ZoneMetric;
  /** Min/max hodnoty pro škálu (u bestMode nevyužito). */
  min: number;
  max: number;
  /** Legenda: páry [barva, popisek]. */
  legend: { color: string; label: string }[];
}
