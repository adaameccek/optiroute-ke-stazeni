import { describe, expect, it } from 'vitest';
import { boundsAround } from '../src/core/geo';
import { defaultModes } from '../src/core/modes';
import { msFromPragueLocal } from '../src/core/time';
import { computeZoneGrid, cellColor, gradientColor, ZONE_METRICS_UI, ZONE_METRIC_LABELS, ZONE_METRIC_HELP } from '../src/core/zones';
import { buildExpectedField } from '../src/core/transit';
import { accessParams } from '../src/core/planner';
import type { ModeProfile, TransitLine, TransitNetwork } from '../src/core/types';

const B = { lat: 50.0, lng: 14.44 };
const EMPTY_NET: TransitNetwork = { stops: [], lines: [], maxAccessKm: 1.2, transferMin: 3, source: 'manual' };

function modesOnly(...ids: string[]): ModeProfile[] {
  return defaultModes().map((m) => ({ ...m, enabled: ids.includes(m.id) }));
}

describe('computeZoneGrid', () => {
  const bounds = boundsAround([{ lat: 50.0, lng: 14.36 }, B], 2);

  it('vytvoří mřížku s legendou', () => {
    const grid = computeZoneGrid({
      bounds,
      destination: B,
      modes: modesOnly('walk', 'car'),
      transit: EMPTY_NET,
      metric: 'bestMode',
      cols: 24,
    });
    expect(grid.cells.length).toBe(grid.cols * grid.rows);
    expect(grid.legend.length).toBeGreaterThan(0);
  });

  it('blízko cíle vyhrává chůze, daleko auto (časová metrika)', () => {
    // Jemnější mřížka, ať má nejbližší buňka střed < 300 m od cíle.
    const wideBounds = boundsAround([B], 6);
    const grid = computeZoneGrid({
      bounds: wideBounds,
      destination: B,
      modes: modesOnly('walk', 'car'),
      transit: EMPTY_NET,
      metric: 'bestMode',
      cols: 40,
    });
    // Buňka nejblíž cíli:
    let nearest = grid.cells[0];
    let farthest = grid.cells[0];
    const d = (c: { lat: number; lng: number }): number => Math.hypot(c.lat - B.lat, c.lng - B.lng);
    for (const c of grid.cells) {
      if (d(c) < d(nearest)) nearest = c;
      if (d(c) > d(farthest)) farthest = c;
    }
    expect(nearest.bestModeId).toBe('walk');
    expect(farthest.bestModeId).toBe('car');
  });

  it('metrika času roste se vzdáleností od cíle', () => {
    const grid = computeZoneGrid({
      bounds,
      destination: B,
      modes: modesOnly('car'),
      transit: EMPTY_NET,
      metric: 'time',
      cols: 24,
    });
    let nearest = grid.cells[0];
    let farthest = grid.cells[0];
    const d = (c: { lat: number; lng: number }): number => Math.hypot(c.lat - B.lat, c.lng - B.lng);
    for (const c of grid.cells) {
      if (Number.isFinite(c.value) && d(c) < d(nearest)) nearest = c;
      if (Number.isFinite(c.value) && d(c) > d(farthest)) farthest = c;
    }
    expect(nearest.value).toBeLessThan(farthest.value);
    expect(grid.min).toBeLessThan(grid.max);
  });

  it('žádný použitelný režim → buňky bez hodnoty, ale výpočet nespadne', () => {
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 100),
      destination: B,
      modes: modesOnly('walk'), // limit 12 km — vzdálené buňky nemají režim
      transit: EMPTY_NET,
      metric: 'time',
      cols: 16,
    });
    expect(grid.cells.some((c) => !Number.isFinite(c.value) || c.bestModeId === '')).toBe(true);
  });

  it('MHD ovlivní zóny podél linky', () => {
    const net: TransitNetwork = {
      stops: [
        { id: 's1', name: 'S1', lat: 50.0, lng: 14.36 },
        { id: 's2', name: 'S2', lat: 50.0, lng: 14.44 },
      ],
      lines: [
        {
          id: 'l1',
          name: 'X',
          vehicle: 'metro',
          color: '#f00',
          stopIds: ['s1', 's2'],
          headwayMin: 4,
          firstDep: '05:00',
          lastDep: '23:00',
          speedKmh: 60,
          dwellMin: 0.3,
          costFlat: 30,
          emissionsPerKm: 30,
          comfort: 4,
          accessible: true,
          bidirectional: true,
        },
      ],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };
    const grid = computeZoneGrid({
      bounds,
      destination: B,
      modes: modesOnly('walk', 'pt'),
      transit: net,
      metric: 'bestMode',
      cols: 32,
    });
    // U vzdálené zastávky s1 musí vyhrát MHD nad chůzí.
    const nearS1 = grid.cells.reduce((best, c) =>
      Math.hypot(c.lat - 50.0, c.lng - 14.36) < Math.hypot(best.lat - 50.0, best.lng - 14.36) ? c : best,
    );
    expect(nearS1.bestModeId).toBe('pt');
  });

  it('catchment: buňky se obarví podle nejvýhodnější nástupní zastávky', () => {
    const net: TransitNetwork = {
      stops: [
        { id: 's1', name: 'S1', lat: 50.0, lng: 14.36 },
        { id: 's2', name: 'S2', lat: 50.0, lng: 14.44 },
      ],
      lines: [
        {
          id: 'l1', name: 'X', vehicle: 'metro', color: '#f00', stopIds: ['s1', 's2'],
          headwayMin: 4, firstDep: '05:00', lastDep: '23:00', speedKmh: 60, dwellMin: 0.3,
          costFlat: 30, emissionsPerKm: 30, comfort: 4, accessible: true, bidirectional: true,
        },
      ],
      maxAccessKm: 1.2, transferMin: 3, source: 'manual',
    };
    const grid = computeZoneGrid({
      bounds,
      destination: B,
      modes: modesOnly('walk'), // catchment si MHD pole vynutí i bez zapnutého pt režimu
      transit: net,
      metric: 'catchment',
      cols: 32,
    });
    const nearestTo = (lat: number, lng: number) =>
      grid.cells.reduce((best, c) =>
        Math.hypot(c.lat - lat, c.lng - lng) < Math.hypot(best.lat - lat, best.lng - lng) ? c : best,
      );
    // Buňka u S1 spadá k s1, buňka u S2 k s2 (druhá zastávka je mimo dosah chůze).
    expect(nearestTo(50.0, 14.36).stopId).toBe('s1');
    expect(nearestTo(50.0, 14.44).stopId).toBe('s2');
    // Legenda vypisuje jména spádových zastávek.
    expect(grid.legend.map((l) => l.label)).toEqual(expect.arrayContaining(['S1', 'S2']));
    // Barva buňky u S1 se liší od buňky u S2 (různé okruhy).
    const rgb = (c: { value: number; bestModeId: string; stopId?: string }) =>
      cellColor(grid, c.value, c.bestModeId, [], c.stopId);
    expect(rgb(nearestTo(50.0, 14.36))).not.toEqual(rgb(nearestTo(50.0, 14.44)));
  });

  it('výběr módů (modeIds) omezí, co vstupuje do výpočtu', () => {
    const grid = computeZoneGrid({
      bounds,
      destination: B,
      modes: modesOnly('walk', 'car'),
      transit: EMPTY_NET,
      metric: 'bestMode',
      cols: 16,
      modeIds: ['walk'],
    });
    expect(grid.cells.every((c) => c.bestModeId === 'walk' || c.bestModeId === '')).toBe(true);
  });

  it('metrika ceny vybírá nejlevnější režim (chůze zdarma poráží auto)', () => {
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 3),
      destination: B,
      modes: modesOnly('walk', 'car'),
      transit: EMPTY_NET,
      metric: 'cost',
      cols: 16,
    });
    // Kdekoli je chůze možná (≤ 12 km), je nejlevnější.
    const withWalk = grid.cells.filter((c) => c.bestModeId !== '');
    expect(withWalk.length).toBeGreaterThan(0);
    expect(withWalk.every((c) => c.bestModeId === 'walk')).toBe(true);
  });

  it('metrika fyzické náročnosti preferuje auto před chůzí', () => {
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 3),
      destination: B,
      modes: modesOnly('walk', 'car'),
      transit: EMPTY_NET,
      metric: 'effort',
      cols: 16,
    });
    const valued = grid.cells.filter((c) => c.bestModeId !== '');
    expect(valued.every((c) => c.bestModeId === 'car')).toBe(true);
  });

  it('absurdně dlouhý „vítěz" bledne (poctivost tvrzení)', () => {
    // Chůze bez limitu: 20 km od cíle trvá ~5 h → alpha musí být nízká,
    // u cíle plná. (Případ „pěšky vyhrává jen proto, že tam nejsou data MHD".)
    const noLimitWalk = modesOnly('walk').map((m) =>
      m.id === 'walk' ? { ...m, maxDistanceKm: undefined } : m,
    );
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 22),
      destination: B,
      modes: noLimitWalk,
      transit: EMPTY_NET,
      metric: 'bestMode',
      cols: 30,
    });
    const d = (c: { lat: number; lng: number }): number => Math.hypot(c.lat - B.lat, c.lng - B.lng);
    const cells = grid.cells.filter((c) => c.bestModeId === 'walk');
    const near = cells.reduce((a, c) => (d(c) < d(a) ? c : a));
    const far = cells.reduce((a, c) => (d(c) > d(a) ? c : a));
    expect(near.alpha ?? 1).toBeGreaterThan(0.9);
    expect(far.alpha ?? 1).toBeLessThanOrEqual(0.3);
  });

  it('okraj limitu plynule bledne (alpha), žádná tvrdá hrana', () => {
    // Chůze: limit 12 km. Buňky u limitu mají alpha mezi 0 a 1.
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 14),
      destination: B,
      modes: modesOnly('walk'),
      transit: EMPTY_NET,
      metric: 'bestMode',
      cols: 40,
    });
    const withMode = grid.cells.filter((c) => c.bestModeId === 'walk');
    expect(withMode.some((c) => (c.alpha ?? 1) === 1)).toBe(true); // jádro plné
    const faded = withMode.filter((c) => (c.alpha ?? 1) > 0 && (c.alpha ?? 1) < 0.95);
    expect(faded.length).toBeGreaterThan(0); // přechodový prstenec existuje
  });

  it('vážená kombinace reaguje na váhy (cena 1 → vyhrává chůze)', () => {
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 2),
      destination: B,
      modes: modesOnly('walk', 'car'),
      transit: EMPTY_NET,
      metric: 'weighted',
      cols: 12,
      weights: { time: 0, cost: 1, comfort: 0, emissions: 0, wait: 0 },
    });
    const valued = grid.cells.filter((c) => c.bestModeId !== '');
    expect(valued.every((c) => c.bestModeId === 'walk')).toBe(true);
  });

  it('kalibrace reálnou trasou: terén s vysokou nepřímostí překlopí buňku na MHD (scénář uživatele)', () => {
    // Vzdušně ~1,2 km, ale reálná pěší trasa je 2× delší (rybníky).
    // Bez kalibrace by „idealizovaná" chůze (18–19 min) porazila MHD (~24 min)
    // — a staré pravidlo „pod 2 km MHD potlač" by MHD rovnou vyřadilo.
    const DEST = { lat: 50.0, lng: 14.44 };
    const CELL_AREA = { lat: 50.0, lng: 14.4232 }; // ~1,2 km západně
    const net: TransitNetwork = {
      stops: [
        { id: 's1', name: 'S1', lat: 50.0, lng: 14.424 },
        { id: 's2', name: 'S2', lat: 50.0, lng: 14.439 },
      ],
      lines: [
        {
          id: 'l1', name: 'B', vehicle: 'bus', color: '#00f', stopIds: ['s1', 's2'],
          headwayMin: 30, firstDep: '05:00', lastDep: '23:00', speedKmh: 12, dwellMin: 0.3,
          costFlat: 30, emissionsPerKm: 80, comfort: 3, accessible: true, bidirectional: true,
        },
      ],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };
    const common = {
      bounds: boundsAround([CELL_AREA, DEST], 2),
      destination: DEST,
      modes: modesOnly('walk', 'pt'),
      transit: net,
      metric: 'bestMode' as const,
      cols: 32,
    };
    const cellOf = (g: ReturnType<typeof computeZoneGrid>) =>
      g.cells.reduce((best, c) =>
        Math.hypot(c.lat - CELL_AREA.lat, c.lng - CELL_AREA.lng) < Math.hypot(best.lat - CELL_AREA.lat, best.lng - CELL_AREA.lng) ? c : best,
      );
    // Bez kalibrace vyhrává idealizovaná chůze.
    expect(cellOf(computeZoneGrid(common)).bestModeId).toBe('walk');
    // Reálná trasa ukázala nepřímost 2× → zóny ji převezmou → vyhrává MHD.
    const calibrated = computeZoneGrid({ ...common, circuityCalibration: { walk: 2.0 } });
    expect(cellOf(calibrated).bestModeId).toBe('pt');
  });

  it('čekání v zónách respektuje posun řádu k nástupní zastávce (oprava „pěšky vyhrává nad MHD")', () => {
    // Linka s JEDINÝM explicitním odjezdem 08:00 z s1; jízda s1→s2 trvá ~30 min.
    // Buňka u s2 v 08:20: spoj k s2 dorazí ~08:30 → čekání ~10 min, MHD vyhrává.
    // Před opravou se čekání bralo z výchozí zastávky (další odjezd až zítra).
    const net: TransitNetwork = {
      stops: [
        { id: 's1', name: 'S1', lat: 50.0, lng: 14.3 },
        { id: 's2', name: 'S2', lat: 50.0, lng: 14.44 },
        { id: 's3', name: 'S3', lat: 50.0, lng: 14.58 },
      ],
      lines: [
        {
          id: 'l1', name: 'X', vehicle: 'metro', color: '#f00', stopIds: ['s1', 's2', 's3'],
          departures: ['08:00'], speedKmh: 22, dwellMin: 0.3,
          costFlat: 30, emissionsPerKm: 30, comfort: 4, accessible: true, bidirectional: false,
        },
      ],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };
    const DEST = { lat: 50.0, lng: 14.58 }; // u s3
    const departMs = msFromPragueLocal(2026, 6, 11, 8, 20);
    const grid = computeZoneGrid({
      bounds: boundsAround([{ lat: 50.0, lng: 14.42 }, DEST], 3),
      destination: DEST,
      modes: modesOnly('walk', 'pt'),
      transit: net,
      metric: 'bestMode',
      cols: 32,
      departMs,
    });
    const nearS2 = grid.cells.reduce((best, c) =>
      Math.hypot(c.lat - 50.0, c.lng - 14.44) < Math.hypot(best.lat - 50.0, best.lng - 14.44) ? c : best,
    );
    expect(nearS2.bestModeId).toBe('pt');
  });

  it('časově závislé zóny: v noci mimo provoz linky MHD nevyhrává', () => {
    const net: TransitNetwork = {
      stops: [
        { id: 's1', name: 'S1', lat: 50.0, lng: 14.36 },
        { id: 's2', name: 'S2', lat: 50.0, lng: 14.44 },
      ],
      lines: [
        {
          id: 'l1', name: 'X', vehicle: 'metro', color: '#f00', stopIds: ['s1', 's2'],
          headwayMin: 4, firstDep: '05:00', lastDep: '23:00', speedKmh: 60, dwellMin: 0.3,
          costFlat: 30, emissionsPerKm: 30, comfort: 4, accessible: true, bidirectional: true,
        },
      ],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };
    const at = (h: number): number => msFromPragueLocal(2026, 6, 11, h, 0);
    const common = { bounds, destination: B, modes: modesOnly('walk', 'pt'), transit: net, metric: 'bestMode' as const, cols: 32 };
    const day = computeZoneGrid({ ...common, departMs: at(10) });
    const night = computeZoneGrid({ ...common, departMs: at(2) });
    const nearS1 = (g: typeof day): string =>
      g.cells.reduce((best, c) =>
        Math.hypot(c.lat - 50.0, c.lng - 14.36) < Math.hypot(best.lat - 50.0, best.lng - 14.36) ? c : best,
      ).bestModeId;
    expect(nearS1(day)).toBe('pt');
    // Ve 2:00 se čeká ~3 h na první spoj — u zastávky vyhraje chůze.
    expect(nearS1(night)).toBe('walk');
  });
});

describe('barvy', () => {
  it('gradient je spojitý a v rozsahu RGB', () => {
    for (const t of [0, 0.25, 0.5, 0.75, 1]) {
      const c = gradientColor(t);
      for (const ch of c) {
        expect(ch).toBeGreaterThanOrEqual(0);
        expect(ch).toBeLessThanOrEqual(255);
      }
    }
  });

  it('cellColor u bestMode vrací barvu režimu', () => {
    const modes = modesOnly('walk');
    const grid = computeZoneGrid({
      bounds: boundsAround([B], 2),
      destination: B,
      modes,
      transit: EMPTY_NET,
      metric: 'bestMode',
      cols: 8,
    });
    const walkColor = modes.find((m) => m.id === 'walk')!.color;
    const c = cellColor(grid, 0, 'walk', modes);
    expect(c).not.toBeNull();
    const hex = `#${c!.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
    expect(hex.toLowerCase()).toBe(walkColor.toLowerCase());
  });
});

describe('buildExpectedField — strop přestupů a celkové čekání (parita s plánovačem)', () => {
  // Řetěz 6 zastávek (~850 m od sebe, mimo pěší přestup), každá dvojice vlastní
  // linkou → cesta přes celý řetěz by bez stropu potřebovala 5 nástupů.
  const stops = Array.from({ length: 6 }, (_, i) => ({ id: `s${i}`, name: `S${i}`, lat: 50.0, lng: 14.4 + i * 0.012 }));
  const lines: TransitLine[] = Array.from({ length: 5 }, (_, i) => ({
    id: `l${i}`, name: `${i}`, vehicle: 'bus', color: '#000',
    stopIds: [`s${i}`, `s${i + 1}`], headwayMin: 6, firstDep: '05:00', lastDep: '23:00',
    speedKmh: 25, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 40, comfort: 3, accessible: true, bidirectional: true,
  }));
  const net: TransitNetwork = { stops, lines, maxAccessKm: 1.2, transferMin: 3, source: 'manual' };
  const dest = { lat: 50.0, lng: 14.4 + 5 * 0.012 }; // u s5

  it('žádná zastávka nepřekročí strop nástupů (3 = 2 přestupy jako plánovač)', () => {
    const field = buildExpectedField(dest, net, 4.8, 1.25)!;
    expect(field).not.toBeNull();
    expect(Math.max(...Array.from(field.boardings))).toBeLessThanOrEqual(3);
  });

  it('čekání je celkové přes všechny nástupy (2+ nástupy → víc než jeden interval)', () => {
    const field = buildExpectedField(dest, net, 4.8, 1.25)!;
    let checked = false;
    for (let i = 0; i < stops.length; i++) {
      if (field.boardings[i] >= 2) {
        // Headway 6 min → jeden nástup ~3 min čekání; dva nástupy > 3,1 min.
        expect(field.boardWait[i]).toBeGreaterThan(3.1);
        checked = true;
      }
    }
    expect(checked).toBe(true);
  });
});

describe('buildExpectedField — komfort je vzdáleností vážený průměr (parita s plánovačem)', () => {
  it('cesta pohodlnou (5) dlouhou linkou + nepohodlnou (2) krátkou → komfort blízko 5, ne min 2', () => {
    // S0 --A(komfort 5, ~2,2 km)--> S1 --B(komfort 2, ~0,45 km)--> S2 (cíl). Z S0 jediná
    // cesta k cíli je oběma linkami; vážený průměr ≈ (5·2,2 + 2·0,45)/2,65 ≈ 4,5, minimum by dalo 2.
    const stops = [
      { id: 'S0', name: 'S0', lat: 50.0, lng: 14.4 },
      { id: 'S1', name: 'S1', lat: 50.0, lng: 14.43 },
      { id: 'S2', name: 'S2', lat: 50.0, lng: 14.436 },
    ];
    const lines: TransitLine[] = [
      { id: 'A', name: 'A', vehicle: 'metro', color: '#000', stopIds: ['S0', 'S1'], headwayMin: 4, firstDep: '05:00', lastDep: '23:00', speedKmh: 40, dwellMin: 0.2, costFlat: 30, emissionsPerKm: 30, comfort: 5, accessible: true, bidirectional: true },
      { id: 'B', name: 'B', vehicle: 'bus', color: '#000', stopIds: ['S1', 'S2'], headwayMin: 4, firstDep: '05:00', lastDep: '23:00', speedKmh: 20, dwellMin: 0.2, costFlat: 30, emissionsPerKm: 60, comfort: 2, accessible: true, bidirectional: true },
    ];
    const net: TransitNetwork = { stops, lines, maxAccessKm: 1.2, transferMin: 3, source: 'manual' };
    const field = buildExpectedField({ lat: 50.0, lng: 14.436 }, net, 4.8, 1.25)!;
    const iS0 = 0;
    expect(field.boardings[iS0]).toBe(2); // jede oběma linkami
    expect(field.pathComfort[iS0]).toBeGreaterThan(3.5); // vážený průměr, ne min(2)
    expect(field.pathComfort[iS0]).toBeLessThanOrEqual(5);
  });
});

/**
 * Zjednodušení rozhraní: nabízí se jen vrstvy, které něco ukazují.
 * Čtyři vypuštěné byly změřené jako ploché na ostré PID síti - metrika
 * ukazuje hodnotu vítězného režimu buňky a tím je skoro všude auto,
 * které nečeká a nepřestupuje.
 */
describe('nabídka zónových vrstev', () => {
  it('vypuštěné jsou právě ty změřené jako ploché', () => {
    for (const m of ['wait', 'effort', 'comfort', 'transfers'] as const) {
      expect(ZONE_METRICS_UI, `${m} byla změřena jako plochá`).not.toContain(m);
    }
  });

  it('emise a nejistota zůstávají - ploché nejsou', () => {
    expect(ZONE_METRICS_UI).toContain('emissions');
    expect(ZONE_METRICS_UI).toContain('uncertainty');
  });

  it('všechny nabízené vrstvy mají popisek i nápovědu', () => {
    for (const m of ZONE_METRICS_UI) {
      expect(ZONE_METRIC_LABELS[m], m).toBeTruthy();
      expect(ZONE_METRIC_HELP[m], m).toBeTruthy();
    }
  });
});

describe('buildExpectedField - přes vodu se pěšky nechodí (parita s plánovačem)', () => {
  // Přívoz existuje právě proto, že tam most není. Plánovač to respektoval
  // (prepareNet vyhazuje pěší hrany mezi přívozními zastávkami), pole pro zóny
  // ne, takže obě obrazovky tvrdily pro tentýž bod něco jiného: zóny „přejdi
  // 250 m pěšky", plánovač „počkej na loď".
  const stops = [
    { id: 'FA', name: 'Přívoz břeh A', lat: 50.05, lng: 14.4 },
    { id: 'FB', name: 'Přívoz břeh B', lat: 50.05, lng: 14.4035 }, // ~250 m, pod prahem pěšího přestupu
    { id: 'B1', name: 'Konečná', lat: 50.05, lng: 14.45 },
  ];
  const privoz: TransitLine = {
    id: 'f', name: 'P1', vehicle: 'ferry', color: '#06c',
    stopIds: ['FA', 'FB'], headwayMin: 30, firstDep: '05:00', lastDep: '23:00',
    speedKmh: 15, dwellMin: 0.5, costFlat: 30, emissionsPerKm: 20, comfort: 4, accessible: true, bidirectional: true,
  };
  const autobus: TransitLine = {
    id: 'b', name: '100', vehicle: 'bus', color: '#000',
    stopIds: ['FB', 'B1'], headwayMin: 5, firstDep: '05:00', lastDep: '23:00',
    speedKmh: 25, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 40, comfort: 3, accessible: true, bidirectional: true,
  };
  const net: TransitNetwork = {
    stops, lines: [privoz, autobus], maxAccessKm: 1.2, transferMin: 3, source: 'manual',
  };
  const cil = { lat: 50.05, lng: 14.4502 }; // u B1, tedy na druhém břehu

  it('z břehu A se jede lodí, ne že se dojde na druhý břeh a naskočí do autobusu', () => {
    const field = buildExpectedField(cil, net, 4.8, 1.25)!;
    const iFA = stops.findIndex((s) => s.id === 'FA');

    // Dva nástupy = přívoz + autobus. Kdyby šla appka pěšky přes vodu, byl by
    // nástup jediný (autobus) - a přesně to zóny dřív dělaly.
    expect(field.boardings[iFA]).toBeGreaterThanOrEqual(2);

    // A musí se to projevit i v čase: samotné čekání na loď s intervalem 30 min
    // je víc než celá pěší varianta přes vodu (250 m + přestupní přirážka ~7 min).
    expect(field.minutesFromStop[iFA]).toBeGreaterThan(24);
  });

  it('kdyby to nebyl přívoz, ale autobus, přejít pěšky se smí', () => {
    // Kontrolní vzorek: filtr se vztahuje jen na vodu, ne na každou blízkou dvojici.
    const suchozemsky: TransitNetwork = {
      ...net,
      lines: [{ ...privoz, vehicle: 'bus' }, autobus],
    };
    const field = buildExpectedField(cil, suchozemsky, 4.8, 1.25)!;
    const iFA = stops.findIndex((s) => s.id === 'FA');
    expect(field.minutesFromStop[iFA]).toBeLessThan(24);
  });
});

describe('accessParams - jeden zdroj pro plánovač i mapu zón', () => {
  const walk = { speedKmh: 4.8, circuity: 1.25 };
  const rezim = (id: string, speedKmh: number, circuity: number): ModeProfile =>
    ({ ...defaultModes().find((m) => m.id === 'walk')!, id, speedKmh, circuity });

  it('bez návazného režimu se jde pěšky a platí limit sítě', () => {
    expect(accessParams(null, walk, 1.2)).toEqual({ speedKmh: 4.8, circuity: 1.25, maxAccessKm: 1.2 });
  });

  it('autem se na zastávku smí 15 km, na kole 5', () => {
    expect(accessParams(rezim('car', 40, 1.35), walk, 1.2).maxAccessKm).toBe(15);
    expect(accessParams(rezim('bike', 16, 1.2), walk, 1.2).maxAccessKm).toBe(5);
  });

  it('bere rychlost i nepřímost návazného režimu, ne pěší', () => {
    const a = accessParams(rezim('bike', 16, 1.2), walk, 1.2);
    expect(a.speedKmh).toBe(16);
    expect(a.circuity).toBe(1.2);
  });

  it('limit sítě se nikdy nesnižuje', () => {
    expect(accessParams(rezim('bike', 16, 1.2), walk, 8).maxAccessKm).toBe(8);
  });
});

describe('kombinované režimy v zónách (P+R)', () => {
  // Kombinovaný režim má speedKmh 0 a jen odkazuje accessModeId. Kdyby ho zóny
  // braly jako přístupový režim samy o sobě, dělily by nulou a P+R by v mapě
  // vyšlo jako nekonečno - tenhle test to chytí.
  const stops = [{ id: 'S', name: 'Nádraží', lat: 50.0, lng: 14.4 }];
  const linka: TransitLine = {
    id: 'l', name: 'R', vehicle: 'train', color: '#000',
    stopIds: ['S', 'S2'], headwayMin: 30, firstDep: '05:00', lastDep: '23:00',
    speedKmh: 60, dwellMin: 0.5, costFlat: 40, emissionsPerKm: 40, comfort: 4, accessible: true, bidirectional: true,
  };
  const net: TransitNetwork = {
    stops: [...stops, { id: 'S2', name: 'Cíl', lat: 50.0, lng: 14.44 }],
    lines: [linka],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };

  it('P+R dává konečné časy, ne nekonečno', () => {
    // ZAPNUTÉ JE JEN P+R. Kdyby tu bylo i obyčejné auto, zamaskovalo by
    // rozbité P+R vlastními buňkami a test by prošel i s dělením nulou.
    const grid = computeZoneGrid({
      bounds: boundsAround([{ lat: 50.0, lng: 14.36 }, B], 3),
      destination: B,
      modes: defaultModes().map((m) => ({ ...m, enabled: m.id === 'car-pt' })),
      transit: net,
      metric: 'time',
      cols: 20,
    });
    const platne = grid.cells.filter((c) => c && Number.isFinite(c.value));
    expect(platne.length).toBeGreaterThan(0);
    expect(platne.every((c) => c.bestModeId === 'car-pt')).toBe(true);
  });

  it('autem se na zastávku dojede dál než 5 km, stejně jako v plánovači', () => {
    // Buňka 9 km od jediné zastávky: pěšky ani na kole nedosažitelná,
    // autem ano. Zóny dřív u kombinovaných končily na 5 km a mapa tvrdila
    // „sem se P+R nedostaneš" tam, kde plánovač cestu nabídl.
    const daleko = { lat: 50.0, lng: 14.4 - 9 / 71.5 };
    const grid = computeZoneGrid({
      bounds: boundsAround([daleko, { lat: 50.0, lng: 14.4 }], 1),
      destination: B,
      modes: defaultModes().map((m) => ({ ...m, enabled: m.id === 'car-pt' })),
      transit: net,
      metric: 'time',
      cols: 12,
    });
    expect(grid.cells.some((c) => c && Number.isFinite(c.value))).toBe(true);
  });
});
