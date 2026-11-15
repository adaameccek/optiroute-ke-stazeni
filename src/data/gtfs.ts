/**
 * Import reálných jízdních řádů ve formátu GTFS (zip) do interní sítě TransitNetwork.
 *
 * Zásady:
 *  - žádná síťová volání, žádné side-effecty - čistá transformace bajtů na data,
 *  - vlastní robustní CSV parser: uvozovky, čárky v uvozovkách, CRLF, BOM,
 *    sloupce mapované podle názvů v hlavičce (ne podle pozic),
 *  - výkon: stop_times.txt se čte JEDNÍM průchodem se skupinováním podle trip_id;
 *    časová i paměťová složitost je O(počet řádků) - žádné vnořené průchody.
 *    (Setřídění zastávek uvnitř tripu je O(k log k) pro k zastávek tripu,
 *    v souhrnu tedy prakticky lineární vůči velikosti souboru.)
 */
import { strFromU8, unzipSync } from 'fflate';
import { haversineKm } from '../core/geo';
import { clipText } from '../core/validate';
import type {
  TransitFare,
  TransitLine,
  TransitNetwork,
  TransitStop,
  TransitVehicle,
} from '../core/types';

export interface GtfsImportResult {
  network: TransitNetwork;
  stats: { stops: number; lines: number; trips: number };
  warnings: string[];
  feedName?: string;
}

/**
 * Hlášení průběhu zpracování. Parsování běží ve workeru a na telefonu trvá
 * desítky sekund; bez průběžných zpráv drží UI jednu statickou větu a vypadá
 * to zaseknutě. Zprávy zároveň slouží jako důkaz, že worker žije - hlavní
 * vlákno podle nich pozná rozdíl mezi „pracuje se" a „prohlížeč nás zabil".
 */
export type GtfsProgress = (text: string) => void;

// ---------------------------------------------------------------------------
// CSV parser
// ---------------------------------------------------------------------------

export interface CsvTable {
  /** Index sloupce podle názvu z hlavičky (trim + lowercase). */
  cols: Map<string, number>;
  rows: string[][];
}

/**
 * Robustní CSV parser podle RFC 4180: uvozovkované hodnoty, zdvojené uvozovky,
 * čárky i nové řádky uvnitř uvozovek, CRLF/LF/CR konce řádků, BOM na začátku.
 */
function parseCsvStream(text: string, onRow: (row: string[]) => void): void {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // BOM
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  // Prázdné řádky (typicky poslední) vynecháme.
  const emit = (r: string[]): void => {
    if (r.length > 1 || (r.length === 1 && r[0].trim() !== '')) onRow(r);
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'; // zdvojená uvozovka = literál
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      field = '';
      emit(row);
      row = [];
      if (ch === '\r' && text[i + 1] === '\n') i++; // CRLF
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    emit(row);
  }
}

function parseCsv(text: string): CsvTable {
  const rows: string[][] = [];
  let header: string[] | null = null;
  parseCsvStream(text, (row) => {
    if (header === null) header = row;
    else rows.push(row);
  });
  const cols = new Map<string, number>();
  (header ?? []).forEach((h: string, idx: number) => cols.set(h.trim().toLowerCase(), idx));
  return { cols, rows };
}

/**
 * Projde CSV po řádcích a **nedrží celou tabulku v paměti**. Pro `stop_times.txt`
 * je to zásadní: u ořezaného PID feedu má 662 tis. řádků a jako `string[][]`
 * si vezme ~350 MB haldy, což v prohlížeči stačí na zatuhnutí celé záložky.
 * Volajícího zajímá jen pár sloupců, takže si řádek hned převede a zahodí.
 */
function forEachCsvRow(
  text: string,
  onRow: (row: string[], cols: Map<string, number>) => void,
): void {
  const cols = new Map<string, number>();
  let isHeader = true;
  parseCsvStream(text, (row) => {
    if (isHeader) {
      isHeader = false;
      row.forEach((h, idx) => cols.set(h.trim().toLowerCase(), idx));
      return;
    }
    onRow(row, cols);
  });
}

/** Přístup k hodnotě sloupce podle názvu; chybějící sloupec → vždy ''. */
function getter(table: CsvTable, name: string): (row: string[]) => string {
  const idx = table.cols.get(name);
  if (idx === undefined) return () => '';
  return (row) => (row[idx] ?? '').trim();
}

// ---------------------------------------------------------------------------
// Pomocné funkce
// ---------------------------------------------------------------------------

/** GTFS čas „HH:MM:SS" (smí být > 24:00) → minuty od půlnoci; null pro neplatný vstup. */
function parseGtfsTimeMin(s: string): number | null {
  const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m) return null;
  const min = Number(m[2]);
  const sec = m[3] ? Number(m[3]) : 0;
  if (min > 59 || sec > 59) return null;
  return Number(m[1]) * 60 + min + sec / 60;
}

/** Minuty od půlnoci → „HH:MM"; časy > 24 h normalizuje modulo 24 h. */
function toHHMM(min: number): string {
  const m = ((Math.floor(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60);
  const mm = m % 60;
  return `${String(h).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

/** Dnešní datum v Europe/Prague jako 'YYYY-MM-DD' (en-CA dává ISO formát). */
function todayPrague(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Prague' }).format(new Date());
}

const WEEKDAY_COLS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

/** Název sloupce calendar.txt pro den v týdnu daného data. */
function weekdayCol(dateIso: string): string {
  const [y, mo, d] = dateIso.split('-').map(Number);
  return WEEKDAY_COLS[new Date(Date.UTC(y, mo - 1, d)).getUTCDay()];
}

/**
 * Mapování GTFS route_type na interní druh vozidla.
 *
 * Kryje i **rozšířené kódy** (Google/GTFS extended, stovkové řady) - bez nich by
 * se po přechodu feedu na tuhle sadu tiše všechno stalo autobusem. Neznámý kód
 * se zapíše do `unknown`, aby import mohl uživatele varovat místo mlčení.
 */
function vehicleFromRouteType(routeType: string, unknown?: Set<string>): TransitVehicle {
  const n = Number(routeType);
  switch (n) {
    case 0:
      return 'tram';
    case 1:
      return 'metro';
    case 2:
      return 'train';
    case 3:
      return 'bus';
    case 4:
      return 'ferry';
    case 5: // kabelová tramvaj
    case 6: // visutá lanovka
    case 7: // pozemní lanovka
    case 12: // monorail - kolejová doprava, chová se jako tram
      return 'tram';
    case 11: // trolejbus - provozně autobus
      return 'bus';
    default:
      break;
  }
  // Rozšířené kódy (GTFS extended route types).
  if (Number.isFinite(n)) {
    if (n >= 100 && n <= 199) return 'train'; // železnice
    if (n >= 200 && n <= 299) return 'bus'; // dálkové autobusy
    if (n >= 400 && n <= 405) return 'metro'; // městská kolejová / metro
    if (n >= 700 && n <= 799) return 'bus';
    if (n === 800) return 'bus'; // trolejbus
    if (n >= 900 && n <= 999) return 'tram';
    if (n >= 1000 && n <= 1099) return 'ferry'; // vodní doprava
    if (n >= 1200 && n <= 1299) return 'ferry';
    if (n >= 1400 && n <= 1499) return 'tram'; // pozemní lanovka
  }
  if (unknown && routeType !== '') unknown.add(routeType);
  return 'bus';
}

/** Emise g CO₂/os·km podle druhu vozidla. */
const EMISSIONS: Record<TransitVehicle, number> = {
  bus: 80,
  tram: 35,
  metro: 30,
  train: 35,
  ferry: 250,
};

/** Komfort 1-5 podle druhu vozidla. */
const COMFORT: Record<TransitVehicle, number> = {
  bus: 3,
  tram: 3.5,
  metro: 4,
  train: 4,
  ferry: 4,
};

/** Deterministická paleta pro linky bez platné route_color. */
const PALETTE = [
  '#d32f2f',
  '#1976d2',
  '#388e3c',
  '#f57c00',
  '#7b1fa2',
  '#0097a7',
  '#c2185b',
  '#5d4037',
  '#455a64',
  '#afb42b',
  '#e64a19',
  '#303f9f',
] as const;

/** Medián hodnot; null pro prázdný vstup. */
function median(xs: number[]): number | null {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Najde soubor v archivu - přesný název, nebo v podadresáři (některé feedy balí složku). */
function findFile<T extends Uint8Array | string>(
  files: Record<string, T>,
  name: string,
): T | undefined {
  if (files[name]) return files[name];
  const suffix = '/' + name;
  for (const key of Object.keys(files)) {
    if (key.endsWith(suffix)) return files[key];
  }
  return undefined;
}

/**
 * Množina service_id aktivních pro dané datum podle calendar.txt + calendar_dates.txt.
 * Vrací null, pokud feed kalendář vůbec nemá (pak bereme všechny tripy).
 */
function activeServiceIds(
  calendar: CsvTable | null,
  calendarDates: CsvTable | null,
  dateIso: string,
): Set<string> | null {
  if (!calendar && !calendarDates) return null;
  const ymd = dateIso.replace(/-/g, '');
  const active = new Set<string>();
  if (calendar) {
    const sid = getter(calendar, 'service_id');
    const start = getter(calendar, 'start_date');
    const end = getter(calendar, 'end_date');
    const day = getter(calendar, weekdayCol(dateIso));
    for (const row of calendar.rows) {
      // Lexikografické porovnání funguje - YYYYMMDD má pevnou délku.
      if (day(row) === '1' && start(row) <= ymd && ymd <= end(row)) active.add(sid(row));
    }
  }
  if (calendarDates) {
    const sid = getter(calendarDates, 'service_id');
    const date = getter(calendarDates, 'date');
    const ex = getter(calendarDates, 'exception_type');
    for (const row of calendarDates.rows) {
      if (date(row) !== ymd) continue;
      if (ex(row) === '1') active.add(sid(row));
      else if (ex(row) === '2') active.delete(sid(row));
    }
  }
  return active;
}

// ---------------------------------------------------------------------------
// Hlavní import
// ---------------------------------------------------------------------------

interface RawStop {
  name: string;
  lat: number;
  lng: number;
  valid: boolean;
  /** GTFS platform_code = označení stanoviště v uzlu (PID ho má u ~95 % zastávek). */
  platform?: string;
}

interface RawRoute {
  name: string;
  vehicle: TransitVehicle;
  /** '#rrggbb' z route_color, nebo null → paleta. */
  color: string | null;
}

interface RawTrip {
  tripId: string;
  routeId: string;
  serviceId: string;
  dir: '0' | '1';
  wheelchair: string;
}

/**
 * Které služby (`service_id`) pro dané datum jedou - včetně pravidla, co dělat,
 * když nejede nic. **Jediné místo, kde se tohle rozhoduje**: používá ho plný
 * parser i streamovaný ořez velkých feedů (`gtfsLarge`). Kdyby se rozešly,
 * ořez by zahodil právě ty řádky, které parser potom hledá.
 */
export function resolveActiveServices(
  calendar: CsvTable | null,
  calendarDates: CsvTable | null,
  tripsPerService: Map<string, number>,
  dateIso: string,
  warnings?: string[],
): Set<string> | null {
  const active = activeServiceIds(calendar, calendarDates, dateIso);
  if (active === null) return null;
  const anyTrips = [...tripsPerService.keys()].some((sid) => active.has(sid));
  if (anyTrips || tripsPerService.size === 0) return active;

  // Pro dané datum nic nejede - vezmeme službu s nejvíce spoji, ať je co ukázat.
  let best = '';
  let bestCount = -1;
  for (const [sid, count] of tripsPerService) {
    if (count > bestCount) {
      best = sid;
      bestCount = count;
    }
  }
  warnings?.push(
    `Pro datum ${dateIso} podle kalendáře nejede žádný spoj - ` +
      `použita služba s nejvíce spoji („${best}“, ${bestCount} spojů).`,
  );
  return new Set([best]);
}

/**
 * Sloupce `stop_times.txt`, které parser skutečně čte. **Jediný zdroj pravdy**:
 * streamovaný ořez velkých feedů podle něj zahazuje zbytek (PID jich posílá 13,
 * z toho 6 nepotřebných = 26 % objemu textu navíc). Kdyby se seznam rozešel
 * s parserem, ořez by tiše vyhodil sloupec, který parser potom hledá.
 */
/**
 * Verze parseru. **Zvyš ji, kdykoli se z feedu začne tahat něco nového**
 * (nové pole na zastávce, lince nebo síti). Podle ní appka pozná, že už
 * jednou naimportovaná síť je zastaralá, a stáhne feed znovu i tehdy, když
 * server hlásí „nezměněno" - jinak by uživatel novinku nikdy nedostal.
 *
 * 1 = původní; 2 = stanoviště (platform_code), zastávky na znamení, tarif z feedu.
 */
export const GTFS_PARSER_VERSION = 2;

export const STOP_TIMES_COLUMNS = [
  'trip_id',
  'arrival_time',
  'departure_time',
  'stop_id',
  'stop_sequence',
  'pickup_type',
  'drop_off_type',
] as const;

/** Parsování CSV z archivu - sdílené se streamovaným ořezem velkých feedů. */
export function readCsvFrom(files: Record<string, Uint8Array>, name: string): CsvTable | null {
  const f = findFile(files, name);
  return f ? parseCsv(strFromU8(f)) : null;
}

export { getter as csvColumn, todayPrague };

/**
 * Vytáhne z feedu síťový tarif: ceny jízdenek a jejich dobu platnosti.
 *
 * Vynechává jízdenky vázané na konkrétní linku (`fare_rules.route_id`) - ty
 * platí jen pro ni (v PID je to Airport Express za 200 Kč) a jako tarif celé
 * sítě by byly hrubě zavádějící. Vynechává i nulové ceny (linky zdarma),
 * aby se z nich nestal „nejlevnější tarif" pro každou trasu.
 */
function readFares(
  readCsv: (name: string) => CsvTable | null,
  warnings: string[],
): TransitFare[] {
  const attrs = readCsv('fare_attributes.txt');
  if (!attrs || !attrs.rows.length) return [];

  const routeBound = new Set<string>();
  const rules = readCsv('fare_rules.txt');
  if (rules) {
    const fid = getter(rules, 'fare_id');
    const rid = getter(rules, 'route_id');
    for (const row of rules.rows) if (rid(row)) routeBound.add(fid(row));
  }

  const id = getter(attrs, 'fare_id');
  const price = getter(attrs, 'price');
  const dur = getter(attrs, 'transfer_duration');
  const byKey = new Map<string, TransitFare>();
  for (const row of attrs.rows) {
    const fid = id(row);
    if (!fid || routeBound.has(fid)) continue;
    const czk = Number(price(row).replace(',', '.'));
    if (!Number.isFinite(czk) || czk <= 0) continue;
    const sec = Number(dur(row));
    const maxMin = Number.isFinite(sec) && sec > 0 ? Math.round(sec / 60) : null;
    byKey.set(`${czk}|${maxMin}`, { czk, maxMin });
  }

  // Od nejlevnější; jízdenky bez časového limitu až na konec.
  const out = [...byKey.values()].sort((a, b) => a.czk - b.czk);
  if (out.length) {
    const popis = out.map((f) => (f.maxMin ? `${f.czk} Kč do ${f.maxMin} min` : `${f.czk} Kč bez limitu`));
    warnings.push(`Tarif z feedu: ${popis.join(', ')}. Nahrazuje výchozí cenu jízdenky z nastavení.`);
  }
  return out;
}

/**
 * Přepočte indexy zastávek „na znamení" na pořadí po vynechání nevalidních
 * zastávek. Vrací prázdný objekt, když nezbylo nic - aby se do sítě (a tím
 * do localStorage) neukládala prázdná pole u každé linky.
 */
function remapIdx(
  key: 'onRequestIdx' | 'onPhoneIdx',
  idx: number[] | undefined,
  map: Map<number, number>,
): Record<string, number[]> {
  if (!idx?.length) return {};
  const out = idx.map((i) => map.get(i)).filter((i): i is number => i !== undefined);
  return out.length ? { [key]: out } : {};
}

interface StRow {
  seq: number;
  stopId: string;
  arr: number | null;
  dep: number | null;
  /** GTFS pickup/drop_off type: 3 = na znamení, 2 = na telefonickou objednávku, jinak 0. */
  req: 0 | 2 | 3;
}

/**
 * Naparsuje GTFS zip do interní sítě veřejné dopravy.
 *
 * @param bytes obsah .zip souboru
 * @param opts.serviceDate datum provozu 'YYYY-MM-DD' (výchozí: dnes v Europe/Prague)
 * @param opts.maxLines maximum importovaných linek (výchozí 300, nejfrekventovanější)
 */
export function parseGtfsZip(
  bytes: Uint8Array,
  opts?: {
    serviceDate?: string;
    maxLines?: number;
    /**
     * Strop na velikost `stop_times.txt` v bajtech. Chrání před OOM u zipu,
     * který nahrál uživatel. Interní volající (`gtfsLarge`, `gtfsCz`) si obsah
     * archivu staví sami a už ho ořezali, takže si strop zvedají - jinak by
     * ořezaná pražská síť (~42 MB) skončila hláškou „zadejte start a cíl",
     * kterou uživatel právě splnil.
     */
    maxStopTimesBytes?: number;
    onProgress?: GtfsProgress;
  },
): GtfsImportResult {
  let files: Record<string, Uint8Array>;
  opts?.onProgress?.('Rozbaluji archiv…');
  try {
    // Strop na součet rozbalených velikostí (fflate filter běží PŘED dekompresí
    // souboru) - malý archiv s obřím poměrem komprese (zip bomba) jinak OOMne tab
    // ještě před uplatněním maxLines. 500 MB pokryje i celostátní feed s rezervou.
    let uncompressed = 0;
    files = unzipSync(bytes, {
      filter: (file) => {
        uncompressed += file.originalSize;
        if (uncompressed > 500 * 1024 * 1024) throw new RangeError('ZIP_TOO_BIG');
        return true;
      },
    });
  } catch (e) {
    if (e instanceof RangeError && e.message === 'ZIP_TOO_BIG') {
      throw new Error('GTFS archiv je po rozbalení příliš velký (přes 500 MB) - je nejspíš poškozený nebo je to zip bomba.');
    }
    throw new Error('Soubor se nepodařilo rozbalit - vyberte platný GTFS archiv (.zip).');
  }
  return parseGtfsFiles(files, opts);
}

/**
 * Zpracuje UŽ ROZBALENÉ soubory feedu. Interní volající (streamovaný ořez
 * velkých feedů) si obsah staví sám, takže by bylo plýtvání data zabalit do
 * zipu jen proto, aby je parser hned rozbalil zpátky - u PID to znamenalo
 * ~140 MB paměti navíc na kopie téhož.
 *
 * Hodnota smí být i řetězec: ušetří další převod tam a zpět.
 */
export function parseGtfsFiles(
  files: Record<string, Uint8Array | string>,
  opts?: { serviceDate?: string; maxLines?: number; maxStopTimesBytes?: number; onProgress?: GtfsProgress },
): GtfsImportResult {
  const warnings: string[] = [];
  const progress = opts?.onProgress;
  const maxLines = opts?.maxLines ?? 300;
  const serviceDate = opts?.serviceDate ?? todayPrague();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(serviceDate)) {
    throw new Error(`Neplatné datum „${serviceDate}“ - očekávám formát YYYY-MM-DD.`);
  }

  const REQUIRED = ['stops.txt', 'routes.txt', 'trips.txt', 'stop_times.txt'];
  const missing = REQUIRED.filter((n) => !findFile(files, n));
  if (missing.length > 0) {
    throw new Error(
      `GTFS archiv není úplný - chybí povinné soubory: ${missing.join(', ')}. ` +
        'Vyberte kompletní GTFS export (zip se soubory stops.txt, routes.txt, trips.txt a stop_times.txt).',
    );
  }

  // Plný parser (bez ořezu na trasu) staví celý stop_times do paměti jako rows[][].
  // 15MB zip se ~10:1 kompresí = klidně >100 MB rozbaleného stop_times → na mobilu
  // OOM. Nad práh vynutíme zadání A/B, čímž se použije streamovaný ořez (gtfsLarge).
  const stopTimesBytes = findFile(files, 'stop_times.txt')!.length; // string i Uint8Array mají .length
  const maxStopTimes = opts?.maxStopTimesBytes ?? 30 * 1024 * 1024;
  if (stopTimesBytes > maxStopTimes) {
    throw new Error(
      `Síť je moc velká na zpracování celá najednou (stop_times ${Math.round(stopTimesBytes / 1024 / 1024)} MB, ` +
        `strop ${Math.round(maxStopTimes / 1024 / 1024)} MB). ` +
        'Zvolte bližší start a cíl, nebo menší feed - síť se ořezává na okolí trasy.',
    );
  }

  const asText = (v: Uint8Array | string): string => (typeof v === 'string' ? v : strFromU8(v));
  const readCsv = (name: string): CsvTable | null => {
    const f = findFile(files, name);
    return f ? parseCsv(asText(f)) : null;
  };

  // --- stops.txt: jen nástupní místa (location_type 0 nebo prázdné) -------
  progress?.('Čtu zastávky, linky a spoje…');
  const stopsRaw = new Map<string, RawStop>();
  {
    const t = readCsv('stops.txt')!;
    const id = getter(t, 'stop_id');
    const name = getter(t, 'stop_name');
    const lat = getter(t, 'stop_lat');
    const lon = getter(t, 'stop_lon');
    const locType = getter(t, 'location_type');
    const platform = getter(t, 'platform_code');
    for (const row of t.rows) {
      const lt = locType(row);
      if (lt !== '' && lt !== '0') continue; // stanice/vchody/uzly ignorujeme
      const sid = id(row);
      if (!sid) continue;
      const la = Number(lat(row));
      const ln = Number(lon(row));
      const valid =
        lat(row) !== '' &&
        lon(row) !== '' &&
        Number.isFinite(la) &&
        Number.isFinite(ln) &&
        Math.abs(la) <= 90 &&
        Math.abs(ln) <= 180;
      const pc = clipText(platform(row), 12).trim();
      stopsRaw.set(sid, { name: name(row) || sid, lat: la, lng: ln, valid, platform: pc || undefined });
    }
  }

  // --- routes.txt ----------------------------------------------------------
  const routesRaw = new Map<string, RawRoute>();
  {
    const t = readCsv('routes.txt')!;
    const id = getter(t, 'route_id');
    const shortName = getter(t, 'route_short_name');
    const longName = getter(t, 'route_long_name');
    const routeType = getter(t, 'route_type');
    const color = getter(t, 'route_color');
    const unknownTypes = new Set<string>();
    for (const row of t.rows) {
      const rid = id(row);
      if (!rid) continue;
      const c = color(row);
      routesRaw.set(rid, {
        name: shortName(row) || longName(row) || rid,
        vehicle: vehicleFromRouteType(routeType(row), unknownTypes),
        color: /^[0-9a-fA-F]{6}$/.test(c) ? '#' + c : null,
      });
    }
    if (unknownTypes.size) {
      warnings.push(
        `Feed používá neznámé route_type (${[...unknownTypes].slice(0, 5).join(', ')}) - ` +
          `tyto linky se počítají jako autobus (rychlost, emise, komfort).`,
      );
    }
  }

  // --- trips.txt -----------------------------------------------------------
  const trips: RawTrip[] = [];
  const tripsPerService = new Map<string, number>();
  {
    const t = readCsv('trips.txt')!;
    const route = getter(t, 'route_id');
    const service = getter(t, 'service_id');
    const trip = getter(t, 'trip_id');
    const dir = getter(t, 'direction_id');
    const wheelchair = getter(t, 'wheelchair_accessible');
    for (const row of t.rows) {
      const tripId = trip(row);
      if (!tripId) continue;
      const serviceId = service(row);
      trips.push({
        tripId,
        routeId: route(row),
        serviceId,
        dir: dir(row) === '1' ? '1' : '0',
        wheelchair: wheelchair(row),
      });
      tripsPerService.set(serviceId, (tripsPerService.get(serviceId) ?? 0) + 1);
    }
  }

  // --- kalendář: výběr aktivních service_id pro serviceDate ----------------
  const active = resolveActiveServices(
    readCsv('calendar.txt'),
    readCsv('calendar_dates.txt'),
    tripsPerService,
    serviceDate,
    warnings,
  );
  const activeTrips = active === null ? trips : trips.filter((t) => active.has(t.serviceId));

  // --- stop_times.txt: JEDEN průchod, skupinování podle trip_id -------------
  // Složitost O(řádky) v čase i paměti - ukládáme jen řádky aktivních tripů.
  const stByTrip = new Map<string, StRow[]>();
  {
    const activeTripIds = new Set(activeTrips.map((t) => t.tripId));
    const rawSt = findFile(files, 'stop_times.txt');
    if (!rawSt) throw new Error('GTFS archiv není úplný - chybí povinný soubor stop_times.txt.');
    // Nejdelší část celého importu (u PID stovky tisíc řádků). Hlásíme každých
    // 200 tis. řádků, ať je na telefonu vidět, že se pořád něco děje.
    progress?.('Skládám jízdní řády spojů…');
    let seen = 0;
    // Proudově, ať se 662 tis. řádků nikdy nesejde v paměti jako pole polí.
    let idx: { trip: number; arr: number; dep: number; stop: number; seq: number; pickup: number; drop: number } | null = null;
    forEachCsvRow(asText(rawSt), (row, cols) => {
      seen++;
      if (seen % 200_000 === 0) progress?.(`Skládám jízdní řády spojů… ${Math.round(seen / 1000)} tis. řádků`);
      if (!idx) {
        const at = (name: string): number => cols.get(name) ?? -1;
        idx = {
          trip: at('trip_id'),
          arr: at('arrival_time'),
          dep: at('departure_time'),
          stop: at('stop_id'),
          seq: at('stop_sequence'),
          pickup: at('pickup_type'),
          drop: at('drop_off_type'),
        };
      }
      const cell = (i: number): string => (i < 0 ? '' : (row[i] ?? '').trim());
      const tripId = cell(idx.trip);
      if (!activeTripIds.has(tripId)) return;
      let list = stByTrip.get(tripId);
      if (!list) {
        list = [];
        stByTrip.set(tripId, list);
      }
      const seqNum = Number(cell(idx.seq));
      // Stačí, když je „na znamení" jeden ze dvou směrů obsluhy - cestující tak
      // jako tak musí něco udělat (znamení rukou při nástupu, STOP při výstupu).
      const p = cell(idx.pickup);
      const d = cell(idx.drop);
      const req: 0 | 2 | 3 = p === '3' || d === '3' ? 3 : p === '2' || d === '2' ? 2 : 0;
      list.push({
        seq: Number.isFinite(seqNum) ? seqNum : list.length, // rozbitá sekvence → pořadí v souboru
        stopId: cell(idx.stop),
        arr: parseGtfsTimeMin(cell(idx.arr)),
        dep: parseGtfsTimeMin(cell(idx.dep)),
        req,
      });
    });
    for (const list of stByTrip.values()) list.sort((a, b) => a.seq - b.seq);
  }

  // --- skupiny route+direction → kandidáti na linky -------------------------
  progress?.('Sestavuji linky a trasy…');
  interface Group {
    routeId: string;
    dir: '0' | '1';
    order: number;
    tripIds: string[];
    wheelchair: string[];
  }
  const groups = new Map<string, Group>();
  for (const t of activeTrips) {
    // Oddělovač „-" nemůže kolidovat: směr je vždy jeden znak na konci, takže
    // shoda klíčů vynutí i shodu route_id. NUL bajt tu byl kvůli témuž, jenže
    // dělal ze souboru pro git binárku a diffy parseru se pak nedaly číst.
    const key = `${t.routeId}-${t.dir}`;
    let g = groups.get(key);
    if (!g) {
      g = { routeId: t.routeId, dir: t.dir, order: groups.size, tripIds: [], wheelchair: [] };
      groups.set(key, g);
    }
    g.tripIds.push(t.tripId);
    g.wheelchair.push(t.wheelchair);
  }

  interface Candidate {
    group: Group;
    route: RawRoute;
    stopIds: string[];
    /** Indexy do stopIds (ještě před vynecháním nevalidních zastávek). */
    onRequestIdx: number[];
    onPhoneIdx: number[];
    departures: string[];
    speedKmh: number;
    speedFallback: boolean;
    accessible: boolean;
    tripCount: number;
  }
  const candidates: Candidate[] = [];
  for (const g of groups.values()) {
    const route = routesRaw.get(g.routeId);
    if (!route) {
      warnings.push(`Spoje odkazují na neznámou route_id „${g.routeId}“ - vynecháno.`);
      continue;
    }
    // Použitelné tripy: alespoň 2 zastávky v stop_times.
    const usable = g.tripIds.filter((id) => (stByTrip.get(id)?.length ?? 0) >= 2);
    if (usable.length === 0) {
      warnings.push(`Linka „${route.name}“: žádný spoj nemá alespoň dvě zastávky - vynechána.`);
      continue;
    }

    // Reprezentativní trip = nejvyšší počet stop_times (nejčastější/nejúplnější varianta trasy).
    let rep: StRow[] = stByTrip.get(usable[0])!;
    for (const id of usable) {
      const rows = stByTrip.get(id)!;
      if (rows.length > rep.length) rep = rows;
    }

    // Odjezdy z PRVNÍ zastávky všech tripů skupiny - dedup, řazení, HH:MM (mod 24 h).
    const depSet = new Set<string>();
    for (const id of usable) {
      const first = stByTrip.get(id)![0];
      const m = first.dep ?? first.arr;
      if (m !== null) depSet.add(toHHMM(m));
    }
    const departures = [...depSet].sort();
    if (departures.length === 0) {
      warnings.push(`Linka „${route.name}“: žádný spoj nemá čitelný čas odjezdu - vynechána.`);
      continue;
    }

    // Rychlost: medián (haversine délka po zastávkách / doba jízdy) přes spoje.
    const speeds: number[] = [];
    for (const id of usable) {
      const rows = stByTrip.get(id)!;
      const first = rows[0];
      const last = rows[rows.length - 1];
      const t0 = first.dep ?? first.arr;
      const t1 = last.arr ?? last.dep;
      if (t0 === null || t1 === null || t1 <= t0) continue;
      const coords = rows
        .map((r) => stopsRaw.get(r.stopId))
        .filter((s): s is RawStop => !!s && s.valid);
      let dist = 0;
      for (let i = 1; i < coords.length; i++) dist += haversineKm(coords[i - 1], coords[i]);
      if (dist > 0) speeds.push(dist / ((t1 - t0) / 60));
    }
    const med = median(speeds);

    // Bezbariérovost: bez informace → true; jinak podle převahy hodnot 1/2.
    let ones = 0;
    let twos = 0;
    for (const w of g.wheelchair) {
      if (w === '1') ones++;
      else if (w === '2') twos++;
    }

    const idxWhere = (kind: 2 | 3) =>
      rep.reduce<number[]>((acc, r, i) => (r.req === kind ? (acc.push(i), acc) : acc), []);
    candidates.push({
      group: g,
      route,
      stopIds: rep.map((r) => r.stopId),
      onRequestIdx: idxWhere(3),
      onPhoneIdx: idxWhere(2),
      departures,
      speedKmh: med ?? 20,
      speedFallback: med === null,
      accessible: ones + twos === 0 ? true : ones >= twos,
      tripCount: usable.length,
    });
  }

  // --- limit počtu linek: nejfrekventovanější mají přednost -----------------
  //
  // Menšinové druhy dopravy (metro, tram, vlak, přívoz) mají přednost VŽDY.
  // Čistě frekvenční ořez je totiž smete: v PID je ~700 autobusových skupin
  // s vyšším počtem spojů než kterýkoli vlak, takže by uživatel dostal
  // „tudy to nejede" u relace, kam vlak jezdí.
  let selected = candidates;
  if (candidates.length > maxLines) {
    const byFrequency = [...candidates].sort(
      (a, b) => b.tripCount - a.tripCount || a.group.order - b.group.order,
    );
    const minority = byFrequency.filter((c) => c.route.vehicle !== 'bus');
    const keep = new Set(minority.slice(0, maxLines));
    for (const c of byFrequency) {
      if (keep.size >= maxLines) break;
      keep.add(c);
    }
    const droppedMinority = minority.length - Math.min(minority.length, maxLines);
    warnings.push(
      `Feed obsahuje ${candidates.length} linek - importováno ${maxLines}, ` +
        `vynecháno ${candidates.length - maxLines}. ` +
        (droppedMinority > 0
          ? `Nevešly se ani všechny menšinové druhy (${droppedMinority} vynecháno).`
          : `Metro, tramvaje, vlaky a přívozy jsou celé, vynechané jsou jen autobusy.`),
    );
    selected = candidates.filter((c) => keep.has(c)); // zachovej původní pořadí feedu
  }

  // --- sestavení zastávek a linek -------------------------------------------
  const usedStops = new Map<string, TransitStop>();
  const warnedStops = new Set<string>();
  const lines: TransitLine[] = [];
  const linesByRoute = new Map<string, TransitLine[]>();
  let tripsUsed = 0;

  for (const c of selected) {
    const stopIds: string[] = [];
    // Nevalidní zastávky se vynechávají, takže indexy „na znamení" je nutné
    // přemapovat - jinak by rada sedla na jinou zastávku, než na kterou patří.
    const newIdxOfOld = new Map<number, number>();
    for (const [oldIdx, sid] of c.stopIds.entries()) {
      const s = stopsRaw.get(sid);
      if (!s || !s.valid) {
        if (!warnedStops.has(sid)) {
          warnedStops.add(sid);
          warnings.push(
            s
              ? `Zastávka „${s.name}“ (${sid}) má nevalidní souřadnice - vynechána.`
              : `Zastávka „${sid}“ ze stop_times chybí v stops.txt - vynechána.`,
          );
        }
        continue;
      }
      newIdxOfOld.set(oldIdx, stopIds.length);
      stopIds.push(sid);
      if (!usedStops.has(sid)) {
        usedStops.set(sid, { id: sid, name: s.name, lat: s.lat, lng: s.lng, platform: s.platform });
      }
    }
    if (stopIds.length < 2) {
      warnings.push(
        `Linka „${c.route.name}“: po vynechání nevalidních zastávek zbývají méně než 2 zastávky - vynechána.`,
      );
      continue;
    }
    if (c.speedFallback) {
      warnings.push(
        `Linka „${c.route.name}“: rychlost nelze odvodit z jízdních dob - použito 20 km/h.`,
      );
    }
    const line: TransitLine = {
      id: `gtfs-${c.group.routeId}-${c.group.dir}`,
      name: c.route.name,
      // Původní route_short_name - název se u obousměrných rout přejmenuje
      // („A → Depo Hostivař"), ale tvary linek se klíčují podle short name.
      shortName: c.route.name,
      vehicle: c.route.vehicle,
      // Platná route_color, jinak deterministická paleta podle indexu linky.
      color: c.route.color ?? PALETTE[lines.length % PALETTE.length],
      stopIds,
      ...remapIdx('onRequestIdx', c.onRequestIdx, newIdxOfOld),
      ...remapIdx('onPhoneIdx', c.onPhoneIdx, newIdxOfOld),
      departures: c.departures,
      speedKmh: c.speedKmh,
      dwellMin: 0.3,
      costFlat: 0, // cena se doplní v UI globálním tarifem
      emissionsPerKm: EMISSIONS[c.route.vehicle],
      comfort: COMFORT[c.route.vehicle],
      accessible: c.accessible,
      bidirectional: false, // každý směr GTFS je samostatná linka
    };
    lines.push(line);
    tripsUsed += c.tripCount;
    const list = linesByRoute.get(c.group.routeId) ?? [];
    list.push(line);
    linesByRoute.set(c.group.routeId, list);
  }

  // Route s oběma směry a shodným názvem → rozliš příponou konečné zastávky.
  for (const routeLines of linesByRoute.values()) {
    if (routeLines.length === 2 && routeLines[0].name === routeLines[1].name) {
      for (const l of routeLines) {
        const dest = usedStops.get(l.stopIds[l.stopIds.length - 1]);
        if (dest) l.name = `${l.name} → ${dest.name}`;
      }
      if (routeLines[0].name === routeLines[1].name) {
        // Okružní linky se stejnou konečnou - rozliš aspoň směrem.
        routeLines[0].name += ' (tam)';
        routeLines[1].name += ' (zpět)';
      }
    }
  }

  // --- fare_attributes.txt + fare_rules.txt (volitelné) ---------------------
  //
  // PID publikuje reálný tarif (39 Kč do 30 min, 50 Kč do 90 min, 60 Kč bez
  // limitu), zatímco appka dosud počítala plochých 30 Kč pro cokoli. Bereme jen
  // jízdenky, které NEJSOU vázané na konkrétní linku - jinak by se Airport
  // Express za 200 Kč stal tarifem pro celou síť.
  const fares = readFares(readCsv, warnings);

  // --- feed_info.txt (volitelné) --------------------------------------------
  let feedName: string | undefined;
  const feedInfo = readCsv('feed_info.txt');
  if (feedInfo && feedInfo.rows.length > 0) {
    const publisher = getter(feedInfo, 'feed_publisher_name')(feedInfo.rows[0]);
    if (publisher) feedName = publisher;
  }

  const network: TransitNetwork = {
    stops: [...usedStops.values()],
    lines,
    maxAccessKm: 1.2,
    transferMin: 3,
    ...(fares.length ? { fares } : {}),
    source: 'gtfs', // importovaný reálný jízdní řád
  };
  return {
    network,
    stats: { stops: network.stops.length, lines: lines.length, trips: tripsUsed },
    // Některá varování vznikají per skupina linka+směr, takže se stejná věta
    // objeví dvakrát za sebou. UI ukazuje jen první čtyři - duplicity by z nich
    // vytlačily varování, která uživatel ještě neviděl.
    warnings: [...new Set(warnings)],
    feedName,
  };
}
