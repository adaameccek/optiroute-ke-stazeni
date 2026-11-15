/**
 * Testy importu GTFS. Fixture se staví v paměti přes fflate zipSync —
 * žádné soubory na disku, žádná síť, plně deterministické.
 *
 * Malý feed: 4 zastávky, 2 routes (tram + bus), 3 tripy,
 * calendar.txt s všední (WK) a víkendovou (WE) službou.
 * 2026-06-10 = středa, 2026-06-13 = sobota.
 */
import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import { parseGtfsZip } from '../src/data/gtfs';

const WEEKDAY = '2026-06-10'; // středa
const WEEKEND = '2026-06-13'; // sobota

/** Základní soubory feedu; stops.txt má BOM, stop_times.txt CRLF, název s čárkou v uvozovkách. */
const BASE_FILES: Record<string, string> = {
  'stops.txt':
    '﻿' +
    [
      'stop_id,stop_name,stop_lat,stop_lon,location_type',
      'S1,"Náměstí, střed",50.08,14.42,0',
      'S2,Nádraží,50.09,14.44,',
      'S3,Sídliště,50.10,14.46,0',
      'S4,Vozovna,50.07,14.40,0',
    ].join('\n'),
  'routes.txt': [
    'route_id,route_short_name,route_long_name,route_type,route_color',
    'R1,9,Tramvaj devítka,0,CC0000',
    'R2,X1,Expresní bus,3,',
  ].join('\n'),
  'trips.txt': [
    'route_id,service_id,trip_id,direction_id,wheelchair_accessible',
    'R1,WK,T1,0,',
    'R1,WE,T2,0,',
    'R2,WK,T3,0,',
  ].join('\n'),
  // CRLF konce řádků — parser je musí zvládnout.
  'stop_times.txt': [
    'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
    'T1,08:00:00,08:00:00,S1,1',
    'T1,08:05:00,08:05:00,S2,2',
    'T1,08:12:00,08:12:00,S3,3',
    'T2,09:00:00,09:00:00,S1,1',
    'T2,09:05:00,09:05:00,S2,2',
    'T2,09:12:00,09:12:00,S3,3',
    'T3,25:10:00,25:10:00,S4,1',
    'T3,25:18:00,25:18:00,S2,2',
    'T3,25:25:00,25:25:00,S1,3',
  ].join('\r\n'),
  'calendar.txt': [
    'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
    'WK,1,1,1,1,1,0,0,20260101,20261231',
    'WE,0,0,0,0,0,1,1,20260101,20261231',
  ].join('\n'),
  'feed_info.txt': [
    'feed_publisher_name,feed_publisher_url,feed_lang',
    'Dopravní podnik Testov,https://example.org,cs',
  ].join('\n'),
};

/** Sestaví GTFS zip z textových souborů (override umožní variantní fixture). */
function makeZip(overrides: Record<string, string | null> = {}): Uint8Array {
  const entries: Record<string, Uint8Array> = {};
  for (const [name, text] of Object.entries(BASE_FILES)) {
    if (overrides[name] === null) continue; // null = soubor vynechat
    entries[name] = strToU8(overrides[name] ?? text);
  }
  for (const [name, text] of Object.entries(overrides)) {
    if (text !== null && !(name in BASE_FILES)) entries[name] = strToU8(text);
  }
  return zipSync(entries);
}

describe('parseGtfsZip — úspěšný import', () => {
  it('naimportuje zastávky, linky, odjezdy z první zastávky a metadata', () => {
    const res = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });

    expect(res.stats).toEqual({ stops: 4, lines: 2, trips: 2 });
    expect(res.feedName).toBe('Dopravní podnik Testov');

    // Síť: importovaná = 'gtfs' (reálný jízdní řád), rozumné výchozí parametry.
    expect(res.network.source).toBe('gtfs');
    expect(res.network.maxAccessKm).toBeCloseTo(1.2);
    expect(res.network.transferMin).toBe(3);

    // Zastávky: čárka v uvozovkách v názvu se parsuje správně.
    const s1 = res.network.stops.find((s) => s.id === 'S1');
    expect(s1).toMatchObject({ name: 'Náměstí, střed', lat: 50.08, lng: 14.42 });
    expect(res.network.stops.map((s) => s.id).sort()).toEqual(['S1', 'S2', 'S3', 'S4']);

    // Tramvaj 9: posloupnost zastávek z reprezentativního tripu, odjezdy z PRVNÍ zastávky.
    const tram = res.network.lines.find((l) => l.name === '9')!;
    expect(tram.vehicle).toBe('tram');
    expect(tram.stopIds).toEqual(['S1', 'S2', 'S3']);
    expect(tram.departures).toEqual(['08:00']); // T2 je víkendový — ve všední den nejede
    expect(tram.bidirectional).toBe(false);
    expect(tram.dwellMin).toBeCloseTo(0.3);
    expect(tram.costFlat).toBe(0);
    expect(tram.emissionsPerKm).toBe(35);
    expect(tram.accessible).toBe(true); // route nemá wheelchair info → true

    // Rychlost z jízdních dob (haversina / čas) — žádný 20km/h fallback.
    expect(tram.speedKmh).toBeGreaterThan(10);
    expect(tram.speedKmh).toBeLessThan(40);
    expect(res.warnings.some((w) => w.includes('20 km/h'))).toBe(false);

    // Bus X1: mapování route_type 3 → bus.
    const bus = res.network.lines.find((l) => l.name === 'X1')!;
    expect(bus.vehicle).toBe('bus');
    expect(bus.emissionsPerKm).toBe(80);
    expect(bus.stopIds).toEqual(['S4', 'S2', 'S1']);
  });

  it('barvy: platná route_color se převezme, jinak deterministická paleta', () => {
    const res = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    const tram = res.network.lines.find((l) => l.name === '9')!;
    const bus = res.network.lines.find((l) => l.name === 'X1')!;
    expect(tram.color).toBe('#CC0000');
    expect(bus.color).toMatch(/^#[0-9a-fA-F]{6}$/); // fallback z palety
    expect(bus.color).not.toBe('#CC0000');
    // Determinismus: opakovaný import dá stejnou barvu.
    const again = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    expect(again.network.lines.find((l) => l.name === 'X1')!.color).toBe(bus.color);
  });
});

describe('parseGtfsZip — výběr služby podle serviceDate', () => {
  it('všední vs víkendové datum dává jiné linky a odjezdy', () => {
    const wk = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    const we = parseGtfsZip(makeZip(), { serviceDate: WEEKEND });

    // Všední den: jede tram (T1) i bus (T3).
    expect(wk.network.lines).toHaveLength(2);
    expect(wk.network.lines.find((l) => l.name === '9')!.departures).toEqual(['08:00']);

    // Víkend: jen tram (T2), bus vůbec nejede.
    expect(we.network.lines).toHaveLength(1);
    expect(we.network.lines[0].name).toBe('9');
    expect(we.network.lines[0].departures).toEqual(['09:00']);
    expect(we.stats.trips).toBe(1);
  });
});

describe('parseGtfsZip — chybové stavy a okraje', () => {
  it('chybějící povinný soubor → Error s českou zprávou', () => {
    const zip = makeZip({ 'stop_times.txt': null });
    expect(() => parseGtfsZip(zip, { serviceDate: WEEKDAY })).toThrowError(/chybí/);
    expect(() => parseGtfsZip(zip, { serviceDate: WEEKDAY })).toThrowError(/stop_times\.txt/);
  });

  it('GTFS čas přes půlnoc „25:10:00" se normalizuje na „01:10"', () => {
    const res = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    const bus = res.network.lines.find((l) => l.name === 'X1')!;
    expect(bus.departures).toEqual(['01:10']);
  });

  it('nevalidní souřadnice zastávky → warning a vynechání z linky i sítě', () => {
    const zip = makeZip({
      'stops.txt': [
        'stop_id,stop_name,stop_lat,stop_lon,location_type',
        'S1,"Náměstí, střed",50.08,14.42,0',
        'S2,Nádraží,50.09,14.44,',
        'S3,Sídliště,abc,14.46,0', // nečíselná zeměpisná šířka
        'S4,Vozovna,50.07,14.40,0',
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });

    expect(res.warnings.some((w) => /souřadnice/.test(w) && w.includes('Sídliště'))).toBe(true);
    expect(res.network.stops.map((s) => s.id)).not.toContain('S3');
    // Tramvaj přišla o konečnou, ale se 2 platnými zastávkami zůstává.
    const tram = res.network.lines.find((l) => l.name === '9')!;
    expect(tram.stopIds).toEqual(['S1', 'S2']);
    expect(res.stats.stops).toBe(3);
  });

  it('nevalidní zip → Error s českou zprávou', () => {
    expect(() => parseGtfsZip(new Uint8Array([1, 2, 3]), { serviceDate: WEEKDAY })).toThrowError(
      /rozbalit/,
    );
  });
});

/**
 * Cíl „appka funguje na celou PID": stanoviště v uzlu, korektní druh vozidla
 * i u rozšířených route_type, a ořez linek, který nesmí smést menšinové druhy.
 */
describe('parseGtfsZip — pokrytí celé sítě', () => {
  it('načte platform_code jako označení stanoviště', () => {
    const zip = makeZip({
      'stops.txt': [
        'stop_id,stop_name,stop_lat,stop_lon,location_type,platform_code',
        'S1,Černý Most,50.08,14.42,0,C',
        'S2,Nádraží,50.09,14.44,,4',
        'S3,Sídliště,50.10,14.46,0,',
        'S4,Vozovna,50.07,14.40,0,A',
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    const byId = new Map(res.network.stops.map((s) => [s.id, s]));
    expect(byId.get('S1')!.platform).toBe('C');
    expect(byId.get('S2')!.platform).toBe('4');
    // Prázdná hodnota se neuloží jako prázdný řetězec, ale jako undefined.
    expect(byId.get('S3')!.platform).toBeUndefined();
  });

  it('feed bez platform_code projde a stanoviště zůstane prázdné', () => {
    const res = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    expect(res.network.stops.every((s) => s.platform === undefined)).toBe(true);
  });

  it('rozšířené route_type se mapují správně, ne tiše na autobus', () => {
    const zip = makeZip({
      'routes.txt': [
        'route_id,route_short_name,route_long_name,route_type,route_color',
        'R1,9,Vlak,100,', // rozšířený kód pro železnici
        'R2,X1,Trolejbus,800,',
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    expect(res.network.lines.find((l) => l.name === '9')!.vehicle).toBe('train');
    expect(res.network.lines.find((l) => l.name === 'X1')!.vehicle).toBe('bus');
    expect(res.warnings.some((w) => /route_type/.test(w))).toBe(false);
  });

  it('neznámý route_type varuje místo tichého pádu na autobus', () => {
    const zip = makeZip({
      'routes.txt': [
        'route_id,route_short_name,route_long_name,route_type,route_color',
        'R1,9,Něco nového,4242,',
        'R2,X1,Expresní bus,3,',
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    expect(res.network.lines.find((l) => l.name === '9')!.vehicle).toBe('bus');
    expect(res.warnings.some((w) => w.includes('4242'))).toBe(true);
  });

  it('ořez linek nesmí vyhodit tramvaj kvůli frekventovanějším busům', () => {
    // Tramvaj R1 má 1 spoj, bus R2 má 2 spoje. Strop 1 linka.
    const zip = makeZip({
      'trips.txt': [
        'route_id,service_id,trip_id,direction_id,wheelchair_accessible',
        'R1,WK,T1,0,',
        'R2,WK,T3,0,',
        'R2,WK,T4,0,',
      ].join('\n'),
      'stop_times.txt': [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        'T1,08:00:00,08:00:00,S1,1',
        'T1,08:05:00,08:05:00,S2,2',
        'T3,09:00:00,09:00:00,S4,1',
        'T3,09:08:00,09:08:00,S2,2',
        'T4,10:00:00,10:00:00,S4,1',
        'T4,10:08:00,10:08:00,S2,2',
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY, maxLines: 1 });
    expect(res.network.lines.map((l) => l.vehicle)).toEqual(['tram']);
    expect(res.warnings.some((w) => /vynecháno/.test(w))).toBe(true);
  });
});

describe('parseGtfsZip — zastávky na znamení', () => {
  it('pickup/drop_off type 3 se uloží jako index do stopIds', () => {
    const zip = makeZip({
      'stop_times.txt': [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type',
        'T1,08:00:00,08:00:00,S1,1,0,0',
        'T1,08:05:00,08:05:00,S2,2,3,3', // na znamení
        'T1,08:12:00,08:12:00,S3,3,0,0',
        'T3,25:10:00,25:10:00,S4,1,2,2', // jen na objednávku
        'T3,25:18:00,25:18:00,S2,2,0,0',
        'T3,25:25:00,25:25:00,S1,3,0,0',
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    const tram = res.network.lines.find((l) => l.name === '9')!;
    expect(tram.stopIds).toEqual(['S1', 'S2', 'S3']);
    expect(tram.onRequestIdx).toEqual([1]); // S2
    expect(tram.onPhoneIdx).toBeUndefined();

    const bus = res.network.lines.find((l) => l.name === 'X1')!;
    expect(bus.onPhoneIdx).toEqual([0]); // S4 je první zastávka busu
  });

  it('bez sloupců pickup_type se nic nepřidá', () => {
    const res = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    expect(res.network.lines.every((l) => l.onRequestIdx === undefined)).toBe(true);
  });

  it('index přežije vynechání nevalidní zastávky před ním', () => {
    const zip = makeZip({
      'stops.txt': [
        'stop_id,stop_name,stop_lat,stop_lon,location_type',
        'S1,Náměstí,abc,14.42,0', // nevalidní → vypadne
        'S2,Nádraží,50.09,14.44,0',
        'S3,Sídliště,50.10,14.46,0',
        'S4,Vozovna,50.07,14.40,0',
      ].join('\n'),
      'stop_times.txt': [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type',
        'T1,08:00:00,08:00:00,S1,1,0,0',
        'T1,08:05:00,08:05:00,S2,2,0,0',
        'T1,08:12:00,08:12:00,S3,3,3,3', // na znamení, původní index 2
      ].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    const tram = res.network.lines.find((l) => l.name === '9')!;
    expect(tram.stopIds).toEqual(['S2', 'S3']);
    expect(tram.onRequestIdx).toEqual([1]); // posunuto z 2 na 1, pořád ukazuje na S3
  });
});

describe('parseGtfsZip — tarif z feedu', () => {
  const FARES = [
    'fare_id,price,currency_type,payment_method,transfers,agency_id,transfer_duration',
    'T30,39,CZK,1,,99,1800',
    'T90,50,CZK,1,,99,5400',
    'TLD,60,CZK,1,0,99,',
    'TAE,200,CZK,0,0,99,', // jen pro Airport Express
    'T0,0,CZK,0,0,99,', // linky zdarma
  ].join('\n');

  it('načte ceny a doby platnosti, seřazené od nejlevnější', () => {
    const zip = makeZip({
      'fare_attributes.txt': FARES,
      'fare_rules.txt': ['fare_id,contains_id,route_id', 'T30,P,', 'T90,P,', 'TLD,P,', 'TAE,,R2', 'T0,,R2'].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    expect(res.network.fares).toEqual([
      { czk: 39, maxMin: 30 },
      { czk: 50, maxMin: 90 },
      { czk: 60, maxMin: null },
    ]);
  });

  it('jízdenka vázaná na jednu linku se do tarifu sítě nedostane', () => {
    const zip = makeZip({
      'fare_attributes.txt': FARES,
      'fare_rules.txt': ['fare_id,contains_id,route_id', 'TAE,,R2'].join('\n'),
    });
    const res = parseGtfsZip(zip, { serviceDate: WEEKDAY });
    expect(res.network.fares?.some((f) => f.czk === 200), 'Airport Express nesmí být tarif celé sítě').toBe(false);
    // Nulová cena taky ne - jinak by byla každá trasa zdarma.
    expect(res.network.fares?.some((f) => f.czk === 0)).toBe(false);
  });

  it('feed bez tarifu nechá fares nevyplněné', () => {
    const res = parseGtfsZip(makeZip(), { serviceDate: WEEKDAY });
    expect(res.network.fares).toBeUndefined();
  });
});

describe('parseGtfsZip — strop velikosti stop_times', () => {
  it('výchozí strop pustí malý feed', () => {
    expect(() => parseGtfsZip(makeZip(), { serviceDate: WEEKDAY })).not.toThrow();
  });

  it('překročení stropu skončí chybou, která neradí už splněný krok', () => {
    try {
      parseGtfsZip(makeZip(), { serviceDate: WEEKDAY, maxStopTimesBytes: 10 });
      throw new Error('mělo to spadnout');
    } catch (e) {
      const msg = (e as Error).message;
      expect(msg).toMatch(/moc velká/);
      expect(msg).toMatch(/strop/);
      // Dřív tu stálo „Zadejte start a cíl" i ve chvíli, kdy je uživatel zadal.
      expect(msg).not.toMatch(/Zadejte start a cíl/);
    }
  });

  it('interní volající si strop může zvednout', () => {
    expect(() =>
      parseGtfsZip(makeZip(), { serviceDate: WEEKDAY, maxStopTimesBytes: 90 * 1024 * 1024 }),
    ).not.toThrow();
  });
});

describe('parseGtfsZip — hlášení průběhu', () => {
  it('ohlásí fáze v pořadí, jak jdou (bez toho vypadá import na telefonu zaseknutě)', () => {
    const zpravy: string[] = [];
    parseGtfsZip(makeZip(), { serviceDate: WEEKDAY, onProgress: (t) => zpravy.push(t) });

    expect(zpravy.length).toBeGreaterThanOrEqual(3);
    expect(zpravy[0]).toMatch(/rozbaluji/i);
    expect(zpravy.some((z) => /zastávky, linky a spoje/i.test(z))).toBe(true);
    expect(zpravy.some((z) => /jízdní řády spojů/i.test(z))).toBe(true);
    expect(zpravy[zpravy.length - 1]).toMatch(/sestavuji linky/i);
  });

  it('bez callbacku se nic nerozbije', () => {
    expect(() => parseGtfsZip(makeZip(), { serviceDate: WEEKDAY })).not.toThrow();
  });
});

describe('parseGtfsZip — varování', () => {
  // Varování o vynechané lince vzniká per skupina linka+směr, takže se u
  // obousměrné linky objevilo dvakrát. UI ukazuje jen první čtyři, a duplicity
  // z nich vytlačí varování, která uživatel ještě neviděl (na ostrém PID feedu
  // se přesně tohle stalo lince XS2).
  it('stejné varování se neopakuje, i když vznikne ve dvou směrech', () => {
    const res = parseGtfsZip(
      makeZip({
        'routes.txt': [
          'route_id,route_short_name,route_long_name,route_type,route_color',
          'R1,9,Tramvaj devítka,0,CC0000',
          'R3,XS,Krátká,3,',
        ].join('\n'),
        'trips.txt': [
          'route_id,service_id,trip_id,direction_id,wheelchair_accessible',
          'R1,WK,T1,0,',
          'R3,WK,T4,0,',
          'R3,WK,T5,1,',
        ].join('\n'),
        'stop_times.txt': [
          'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
          'T1,08:00:00,08:00:00,S1,1',
          'T1,08:05:00,08:05:00,S2,2',
          // Oba směry linky XS mají jen jednu zastávku → varování v obou.
          'T4,10:00:00,10:00:00,S3,1',
          'T5,11:00:00,11:00:00,S3,1',
        ].join('\n'),
      }),
      { serviceDate: WEEKDAY },
    );

    const oXS = res.warnings.filter((w) => w.includes('XS'));
    expect(oXS).toHaveLength(1);
    expect(oXS[0]).toMatch(/alespoň dvě zastávky/);
    expect(new Set(res.warnings).size).toBe(res.warnings.length);
  });
});
