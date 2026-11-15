/**
 * Testy filtrovaného (streamovaného) GTFS importu pro velké feedy.
 * (Golemio živé odjezdy: tests/golemio.test.ts.)
 */
import { strToU8, zipSync } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchGtfsZip } from '../src/data/feeds';
import { bboxAround, parseGtfsZipFiltered } from '../src/data/gtfsLarge';

afterEach(() => vi.unstubAllGlobals());

/** Malý feed: 2 zastávky v Praze (v boxu), 2 v Brně (mimo box). */
function fixtureZip(): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'stops.txt': strToU8(
      'stop_id,stop_name,stop_lat,stop_lon\n' +
        'P1,"Praha, Můstek",50.083,14.423\n' +
        'P2,Praha Anděl,50.071,14.404\n' +
        'B1,Brno hl.n.,49.191,16.613\n' +
        'B2,Brno Mendlovo nám.,49.191,16.594\n',
    ),
    'routes.txt': strToU8(
      'route_id,route_short_name,route_long_name,route_type\nRP,9,Pražská tram,0\nRB,1,Brněnská tram,0\n',
    ),
    'trips.txt': strToU8(
      'route_id,service_id,trip_id,direction_id\nRP,S1,TP1,0\nRB,S1,TB1,0\n',
    ),
    'stop_times.txt': strToU8(
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' +
        'TP1,08:00:00,08:00:00,P1,1\n' +
        'TP1,08:05:00,08:05:00,P2,2\n' +
        'TB1,09:00:00,09:00:00,B1,1\n' +
        'TB1,09:04:00,09:04:00,B2,2\n',
    ),
    'calendar.txt': strToU8(
      'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
        'S1,1,1,1,1,1,1,1,20250101,20271231\n',
    ),
  };
  return zipSync(files);
}

describe('bboxAround', () => {
  it('obklopí body s paddingem v km', () => {
    const b = bboxAround([{ lat: 50.0, lng: 14.4 }], 10);
    expect(b.north - 50.0).toBeCloseTo(10 / 110.574, 3);
    expect(b.north).toBeGreaterThan(b.south);
    expect(b.east).toBeGreaterThan(b.west);
  });
});

describe('parseGtfsZipFiltered (ořez velkého feedu na oblast)', () => {
  const pragueBox = bboxAround([{ lat: 50.08, lng: 14.42 }], 15);

  it('naimportuje jen linky a zastávky v boxu + přidá warning o ořezu', async () => {
    const res = await parseGtfsZipFiltered(fixtureZip(), {
      bbox: pragueBox,
      serviceDate: '2026-06-10',
    });
    const stopIds = res.network.stops.map((s) => s.id).sort();
    expect(stopIds).toEqual(['P1', 'P2']);
    expect(res.network.lines).toHaveLength(1);
    expect(res.network.lines[0].name).toBe('9');
    expect(res.network.source).toBe('gtfs');
    expect(res.warnings.some((w) => /ořezána/i.test(w))).toBe(true);
    // Odjezdy pražského spoje z první zastávky zůstaly.
    expect(res.network.lines[0].departures).toContain('08:00');
  });

  // Import velkého feedu trvá na telefonu minuty. Stahování průběh hlásilo,
  // zpracování ne - jedna statická věta a nic. Tenhle test hlídá celý řetěz
  // hlášení včetně předání do parseru, protože právě ten spoj se snadno ztratí.
  it('hlásí průběh z ořezu i z parseru, kterému data předává', async () => {
    const zpravy: string[] = [];
    await parseGtfsZipFiltered(fixtureZip(), {
      bbox: pragueBox,
      serviceDate: '2026-06-10',
      onProgress: (t) => zpravy.push(t),
    });

    // Fáze vlastního ořezu.
    expect(zpravy.some((z) => /rozbaluji/i.test(z))).toBe(true);
    expect(zpravy.some((z) => /okolí trasy/i.test(z))).toBe(true);
    expect(zpravy.some((z) => /jízdní časy/i.test(z))).toBe(true);
    // Fáze, které hlásí až parser v gtfs.ts - důkaz, že se onProgress opravdu
    // předává dál, a ne že ořez hlásí a pak zase nastane ticho.
    expect(zpravy.some((z) => /sestavuji linky/i.test(z))).toBe(true);
    expect(zpravy.length).toBeGreaterThanOrEqual(4);
  });

  it('oblast bez zastávek → srozumitelná česká chyba', async () => {
    const sea = bboxAround([{ lat: 0, lng: 0 }], 5);
    await expect(parseGtfsZipFiltered(fixtureZip(), { bbox: sea, serviceDate: '2026-06-10' })).rejects.toThrow(
      /žádné zastávky/i,
    );
  });

  it('chybějící stops.txt → česká chyba', async () => {
    const broken = zipSync({ 'routes.txt': strToU8('route_id\nR1\n') });
    await expect(parseGtfsZipFiltered(broken, { bbox: pragueBox })).rejects.toThrow(/stops\.txt/);
  });
});

describe('fetchGtfsZip — stáhnout jednou / aktualizovat při změně', () => {
  const zipBytes = (): Uint8Array => zipSync({ 'x.txt': strToU8('data') });

  it('podmíněný požadavek posílá validátory a 304 → notModified (nic se nestahuje)', async () => {
    const spy = vi.fn().mockResolvedValue({ status: 304, ok: false, headers: new Headers() });
    vi.stubGlobal('fetch', spy);
    const res = await fetchGtfsZip('/feeds/pid.zip', undefined, { etag: '"abc"', lastModified: 'Wed, 10 Jun 2026 04:00:00 GMT' });
    expect(res.notModified).toBe(true);
    const headers = spy.mock.calls[0][1].headers as Record<string, string>;
    expect(headers['If-None-Match']).toBe('"abc"');
    expect(headers['If-Modified-Since']).toContain('2026');
  });

  it('200 → vrátí bajty a nové validátory z hlaviček', async () => {
    const body = zipBytes();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: new Headers({ ETag: '"v2"', 'Last-Modified': 'Thu, 11 Jun 2026 04:00:00 GMT' }),
      body: null,
      arrayBuffer: async () => body.buffer.slice(0),
    }));
    const res = await fetchGtfsZip('/feeds/pid.zip');
    expect(res.notModified).toBe(false);
    if (!res.notModified) {
      expect(res.validators.etag).toBe('"v2"');
      expect(res.bytes[0]).toBe(0x50); // 'P' ze zip magie
    }
  });

  it('ne-zip odpověď (HTML místo proxy) → srozumitelná chyba', async () => {
    const html = new TextEncoder().encode('<!doctype html><html>…</html>');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      status: 200,
      ok: true,
      headers: new Headers(),
      body: null,
      arrayBuffer: async () => html.buffer.slice(0),
    }));
    await expect(fetchGtfsZip('/feeds/pid.zip')).rejects.toThrow(/zip/i);
  });
});

// Golemio živé odjezdy: testy jsou v tests/golemio.test.ts (proxy vs vlastní klíč,
// parsing, best-effort) - přesunuto tam po zavedení serverové proxy /api/golemio.

/**
 * Regrese z verifikační vlny 28. 7. 2026: strop na velikost stop_times platil
 * i na mini-zip, který si appka postavila SAMA po ořezu. U PID zbylo po ořezu
 * 74 MB, takže pražský import vždycky skončil hláškou „zadejte start a cíl",
 * kterou uživatel právě splnil. Navíc se do mini-zipu nedostaly tarifní soubory,
 * takže reálný tarif z feedu byl u velkých feedů mrtvý kód.
 */
describe('velký feed - co se dostane do parseru', () => {
  /** Feed s tarifem a se spoji, které v testovaný den nejedou. */
  function fixtureSTarifem(): Uint8Array {
    return zipSync({
      'stops.txt': strToU8(
        'stop_id,stop_name,stop_lat,stop_lon,platform_code\n' +
          'P1,"Praha, Můstek",50.083,14.423,C\n' +
          'P2,Praha Anděl,50.071,14.404,4\n',
      ),
      'routes.txt': strToU8('route_id,route_short_name,route_long_name,route_type\nRP,9,Tram,0\n'),
      'trips.txt': strToU8(
        'route_id,service_id,trip_id,direction_id\nRP,VSEDNI,TP1,0\nRP,VIKEND,TP2,0\n',
      ),
      'stop_times.txt': strToU8(
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n' +
          'TP1,08:00:00,08:00:00,P1,1,0,0\n' +
          'TP1,08:05:00,08:05:00,P2,2,3,3\n' +
          'TP2,09:00:00,09:00:00,P1,1,0,0\n' +
          'TP2,09:05:00,09:05:00,P2,2,0,0\n',
      ),
      'calendar.txt': strToU8(
        'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n' +
          'VSEDNI,1,1,1,1,1,0,0,20250101,20271231\n' +
          'VIKEND,0,0,0,0,0,1,1,20250101,20271231\n',
      ),
      'fare_attributes.txt': strToU8(
        'fare_id,price,currency_type,payment_method,transfers,transfer_duration\nT30,39,CZK,1,,1800\n',
      ),
      'fare_rules.txt': strToU8('fare_id,contains_id,route_id\nT30,P,\n'),
    });
  }

  const BOX = { south: 50.0, north: 50.2, west: 14.3, east: 14.6 };

  it('tarif z feedu dorazí i přes ořez na trasu', async () => {
    const res = await parseGtfsZipFiltered(fixtureSTarifem(), { bbox: BOX, serviceDate: '2026-07-28' });
    expect(res.network.fares, 'fare_attributes se musí dostat do mini-zipu').toEqual([
      { czk: 39, maxMin: 30 },
    ]);
  });

  it('stanoviště a zastávky na znamení projdou ořezem', async () => {
    const res = await parseGtfsZipFiltered(fixtureSTarifem(), { bbox: BOX, serviceDate: '2026-07-28' });
    expect(res.network.stops.find((s) => s.id === 'P1')?.platform).toBe('C');
    expect(res.network.lines[0].onRequestIdx).toEqual([1]);
  });

  it('spoje, které daný den nejedou, se do parseru vůbec nedostanou', async () => {
    // 2026-07-28 je úterý → jede jen VSEDNI (TP1), víkendový TP2 ne.
    const res = await parseGtfsZipFiltered(fixtureSTarifem(), { bbox: BOX, serviceDate: '2026-07-28' });
    expect(res.stats.trips).toBe(1);
    // V sobotu naopak jen víkendový, a ten zastávku na znamení nemá.
    const so = await parseGtfsZipFiltered(fixtureSTarifem(), { bbox: BOX, serviceDate: '2026-08-01' });
    expect(so.stats.trips).toBe(1);
    expect(so.network.lines[0].onRequestIdx).toBeUndefined();
  });
});

describe('ořez posílá parseru jen sloupce, které čte', () => {
  it('zbytečné sloupce se zahodí, ale data zůstanou', async () => {
    const zip = zipSync({
      'stops.txt': strToU8(
        'stop_id,stop_name,stop_lat,stop_lon,platform_code\nP1,"Praha, Můstek",50.083,14.423,C\nP2,Anděl,50.071,14.404,4\n',
      ),
      'routes.txt': strToU8('route_id,route_short_name,route_long_name,route_type\nRP,9,Tram,0\n'),
      'trips.txt': strToU8('route_id,service_id,trip_id,direction_id\nRP,S1,T1,0\n'),
      // Pořadí sloupců jako v PID: mezi potřebnými jsou i nepotřebné.
      'stop_times.txt': strToU8(
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign,pickup_type,drop_off_type,shape_dist_traveled,stop_icons\n' +
          'T1,08:00:00,08:00:00,P1,1,"Smyčka, horní",0,0,0,ikona\n' +
          'T1,08:05:00,08:05:00,P2,2,"Jiná, cedule",3,3,1200,ikona\n',
      ),
      'calendar.txt': strToU8(
        'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nS1,1,1,1,1,1,1,1,20250101,20271231\n',
      ),
    });
    const res = await parseGtfsZipFiltered(zip, {
      bbox: { south: 50.0, north: 50.2, west: 14.3, east: 14.6 },
      serviceDate: '2026-07-30',
    });
    const line = res.network.lines[0];
    // Čárka v zahozeném sloupci nesmí rozhodit rozpad řádku na sloupce.
    expect(line.stopIds).toEqual(['P1', 'P2']);
    expect(line.departures).toEqual(['08:00']);
    expect(line.onRequestIdx).toEqual([1]); // P2 je na znamení
    expect(res.network.stops.find((s) => s.id === 'P1')?.platform).toBe('C');
  });
});
