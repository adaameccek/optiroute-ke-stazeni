/**
 * Import VELKÝCH GTFS feedů (např. celé PID ~70 MB zip, stop_times ~stovky MB).
 *
 * Trik: stop_times.txt se nikdy nedekomprimuje celý do paměti -
 *  1. unzipSync s filtrem vybalí jen malé soubory (stops, routes, trips, calendar…),
 *  2. zastávky se ořežou na bounding box kolem trasy uživatele,
 *  3. stop_times.txt se STREAMUJE (fflate Unzip) po řádcích a nechávají se
 *     jen řádky zastávek v boxu,
 *  4. malé soubory + ořezaný stop_times se předají parseru rovnou (parseGtfsFiles),
 *     bez balení do zipu a rozbalování zpět - žádná duplicitní logika ani kopie dat.
 *
 * Paměť: O(zip + malé soubory + ořezané řádky); čas O(bajty feedu).
 */
import { strFromU8, unzipSync, Unzip, UnzipInflate } from 'fflate';
import type { LatLng } from '../core/types';
import {
  csvColumn,
  parseGtfsFiles,
  readCsvFrom,
  STOP_TIMES_COLUMNS,
  resolveActiveServices,
  todayPrague,
  type GtfsImportResult,
  type GtfsProgress,
} from './gtfs';

export interface GtfsBbox {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Bounding box kolem bodů s paddingem v km (hrubý převod na stupně). */
export function bboxAround(points: LatLng[], padKm: number): GtfsBbox {
  const lats = points.map((p) => p.lat);
  const lngs = points.map((p) => p.lng);
  const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const dLat = padKm / 110.574;
  const dLng = padKm / (111.32 * Math.max(0.2, Math.cos((midLat * Math.PI) / 180)));
  return {
    south: Math.min(...lats) - dLat,
    north: Math.max(...lats) + dLat,
    west: Math.min(...lngs) - dLng,
    east: Math.max(...lngs) + dLng,
  };
}

/**
 * Buňku skládáme zpátky do CSV, takže když obsahuje čárku nebo uvozovku, musí
 * se zase uzávorkovat - jinak by se řádek při parsování rozpadl na víc sloupců.
 */
function escapeCsvCell(v: string): string {
  return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
}

// fare_* musí být v seznamu, jinak se do parseru nedostane tarif z feedu
// a cena se počítá výchozí hodnotou z nastavení (39/50 Kč vs plochých 30).
const SMALL_FILES =
  /(^|\/)(stops|routes|trips|calendar|calendar_dates|feed_info|agency|fare_attributes|fare_rules)\.txt$/;

/**
 * Naparsuje GTFS zip s ořezem na bounding box. Vhodné pro velké feedy;
 * malé zvládne taky (jen je ořeže). Vrací výsledek stejně jako parseGtfsZip,
 * s warningem o ořezu.
 */
export async function parseGtfsZipFiltered(
  bytes: Uint8Array,
  opts: { bbox: GtfsBbox; serviceDate?: string; maxLines?: number; onProgress?: GtfsProgress },
): Promise<GtfsImportResult> {
  const progress = opts.onProgress;
  // 1) Malé soubory (bez stop_times) - synchronní unzip s filtrem.
  progress?.('Rozbaluji archiv…');
  const small = unzipSync(bytes, { filter: (f) => SMALL_FILES.test(f.name) });
  const findFile = (base: string): Uint8Array | undefined => {
    const key = Object.keys(small).find((k) => k === base || k.endsWith(`/${base}`));
    return key ? small[key] : undefined;
  };
  const stopsRaw = findFile('stops.txt');
  if (!stopsRaw) {
    throw new Error('GTFS archiv není úplný - chybí povinný soubor stops.txt.');
  }

  // 2) Zastávky v boxu → množina stop_id.
  progress?.('Vybírám zastávky v okolí trasy…');
  const inBox = new Set<string>();
  {
    const text = strFromU8(stopsRaw);
    const lines = text.split(/\r?\n/);
    const header = splitCsvLine(lines[0]?.replace(/^﻿/, '') ?? '');
    const iId = header.indexOf('stop_id');
    const iLat = header.indexOf('stop_lat');
    const iLng = header.indexOf('stop_lon');
    if (iId < 0 || iLat < 0 || iLng < 0) {
      throw new Error('GTFS soubor stops.txt nemá očekávané sloupce (stop_id, stop_lat, stop_lon).');
    }
    const b = opts.bbox;
    for (let i = 1; i < lines.length; i++) {
      if (!lines[i]) continue;
      const row = splitCsvLine(lines[i]);
      const lat = Number(row[iLat]);
      const lng = Number(row[iLng]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
      if (lat >= b.south && lat <= b.north && lng >= b.west && lng <= b.east) {
        inBox.add(row[iId]);
      }
    }
  }
  if (inBox.size === 0) {
    throw new Error('Ve zvolené oblasti (okolí vaší trasy) nejsou v tomto feedu žádné zastávky.');
  }

  // 2b) Spoje, které v daný den vůbec jedou. Bez tohohle filtru si necháme
  // i jízdní řády ostatních dnů: u PID je to 1,19 M řádků / 74 MB místo
  // 682 tis. / 42 MB, tedy skoro dvojnásobek paměti úplně zbytečně.
  // Rozhodnutí „které služby jedou" musí být TOTÉŽ jako v parseru, jinak by
  // ořez zahodil právě ty řádky, které parser potom hledá - proto sdílená
  // funkce resolveActiveServices.
  const serviceDate = opts.serviceDate ?? todayPrague();
  const activeTripIds = ((): Set<string> | null => {
    const tripsCsv = readCsvFrom(small, 'trips.txt');
    if (!tripsCsv) return null;
    const tripId = csvColumn(tripsCsv, 'trip_id');
    const serviceId = csvColumn(tripsCsv, 'service_id');
    const tripsPerService = new Map<string, number>();
    for (const row of tripsCsv.rows) {
      const sid = serviceId(row);
      tripsPerService.set(sid, (tripsPerService.get(sid) ?? 0) + 1);
    }
    const active = resolveActiveServices(
      readCsvFrom(small, 'calendar.txt'),
      readCsvFrom(small, 'calendar_dates.txt'),
      tripsPerService,
      serviceDate,
    );
    if (active === null) return null; // feed bez kalendáře → neřežeme
    const ids = new Set<string>();
    for (const row of tripsCsv.rows) {
      if (active.has(serviceId(row))) ids.add(tripId(row));
    }
    return ids.size ? ids : null; // pojistka: raději nic neřezat než všechno
  })();

  // 3) Streamovaný průchod stop_times.txt - necháme jen řádky zastávek v boxu,
  //    a jen spojů, které v daný den jedou.
  // Nejpomalejší část importu: dekomprese stovek MB jízdních časů. Bez
  // průběžného hlášení tady telefon mlčí klidně minutu a vypadá zaseknutě.
  progress?.('Procházím jízdní časy…');
  let seen = 0;
  const keptLines: string[] = [];
  let header = '';
  let stopIdIdx = -1;
  let tripIdIdx = -1;
  /** Indexy sloupců, které parser potřebuje; zbytek do paměti vůbec nepustíme. */
  let keepIdx: number[] = [];
  await streamZipEntry(bytes, /(^|\/)stop_times\.txt$/, (line, isFirst) => {
    if (++seen % 200_000 === 0) {
      progress?.(`Procházím jízdní časy… ${Math.round(seen / 1000)} tis. řádků, ${Math.round(keptLines.length / 1000)} tis. v okolí trasy`);
    }
    if (isFirst) {
      const cols = splitCsvLine(line.replace(/^﻿/, ''));
      stopIdIdx = cols.indexOf('stop_id');
      tripIdIdx = cols.indexOf('trip_id');
      keepIdx = STOP_TIMES_COLUMNS.map((n) => cols.indexOf(n));
      header = STOP_TIMES_COLUMNS.join(',');
      return;
    }
    if (stopIdIdx < 0 || !line) return;
    // Rychlá cesta bez uvozovek; s uvozovkami plný rozklad.
    const cols = line.includes('"') ? splitCsvLine(line) : line.split(',');
    if (!inBox.has(cols[stopIdIdx])) return;
    if (activeTripIds && tripIdIdx >= 0 && !activeTripIds.has(cols[tripIdIdx])) return;
    // Jen potřebné sloupce. U PID to ubere 26 % objemu textu, který by se jinak
    // táhl přes join, převod i parser.
    keptLines.push(keepIdx.map((i) => (i < 0 ? '' : escapeCsvCell(cols[i] ?? ''))).join(','));
  });
  if (!header) {
    throw new Error('GTFS archiv není úplný - chybí povinný soubor stop_times.txt.');
  }

  // 4) Rozbalené soubory rovnou parseru. Zabalit je do zipu jen proto, aby je
  //    parser hned rozbalil zpátky, stálo u PID ~140 MB paměti na kopie téhož.
  const filtered: Record<string, Uint8Array | string> = {};
  for (const [name, data] of Object.entries(small)) {
    const base = name.split('/').pop()!;
    filtered[base] = data;
  }
  filtered['stop_times.txt'] = header + '\n' + keptLines.join('\n') + '\n';
  // Pole řádků už nikdo nepotřebuje - držet ho přes celý parse je zbytečných
  // 662 tis. řetězců navíc.
  keptLines.length = 0;

  // Po ořezu na oblast je linek přirozeně méně - vyšší strop, ať nevypadnou
  // příměstské (méně frekventované) linky a model netvrdí „tady MHD není".
  const result = parseGtfsFiles(filtered, {
    serviceDate,
    maxLines: opts.maxLines ?? 500,
    // Obsah jsme si postavili sami a je už ořezaný na okolí trasy i na dnešní
    // jízdní den; strop pro cizí zip by tady jen vyhodil chybu s radou, kterou
    // uživatel právě splnil. Držíme pojistku o kus výš.
    maxStopTimesBytes: 90 * 1024 * 1024,
    onProgress: progress,
  });
  result.warnings.unshift(
    `Síť ořezána na okolí vaší trasy (${inBox.size} zastávek v oblasti) - linky mimo oblast se neimportují.`,
  );
  return result;
}

/**
 * Streamuje jeden soubor ze zipu po řádcích (TextDecoder se stream=true),
 * zip se krmí po 1MB kusech s průběžným uvolňováním event loopu.
 */
async function streamZipEntry(
  bytes: Uint8Array,
  namePattern: RegExp,
  onLine: (line: string, isFirst: boolean) => void,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const unzip = new Unzip();
    unzip.register(UnzipInflate);
    let found = false;
    let done = false;

    unzip.onfile = (file) => {
      if (!namePattern.test(file.name) || found) return;
      found = true;
      const decoder = new TextDecoder();
      let carry = '';
      let first = true;
      file.ondata = (err, data, final) => {
        if (err) {
          done = true;
          reject(new Error('GTFS soubor se nepodařilo rozbalit (poškozený zip?).'));
          return;
        }
        carry += decoder.decode(data, { stream: !final });
        let nl = carry.indexOf('\n');
        while (nl >= 0) {
          const line = carry.slice(0, nl).replace(/\r$/, '');
          carry = carry.slice(nl + 1);
          onLine(line, first);
          first = false;
          nl = carry.indexOf('\n');
        }
        if (final) {
          if (carry.trim()) onLine(carry.replace(/\r$/, ''), first);
          done = true;
          resolve();
        }
      };
      file.start();
    };

    // Krmení po kusech, mezi kusy pustíme event loop (UI nezamrzá).
    const CHUNK = 1 << 20;
    let offset = 0;
    const pump = (): void => {
      if (done) return;
      const end = Math.min(bytes.length, offset + CHUNK);
      const final = end >= bytes.length;
      try {
        unzip.push(bytes.subarray(offset, end), final);
      } catch {
        if (!done) {
          done = true;
          reject(new Error('GTFS zip se nepodařilo přečíst.'));
        }
        return;
      }
      offset = end;
      if (final) {
        // Soubor nebyl v zipu vůbec.
        if (!found && !done) {
          done = true;
          resolve();
        }
        return;
      }
      setTimeout(pump, 0);
    };
    pump();
  });
}

/** Lehký CSV rozklad jednoho řádku (uvozovky, zdvojené uvozovky). */
export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
