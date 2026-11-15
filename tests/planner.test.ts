import { describe, expect, it } from 'vitest';
import { alternativeReason, pickFare, plan, type GeometryProvider } from '../src/core/planner';
import { defaultModes } from '../src/core/modes';
import { msFromPragueLocal, pragueParts } from '../src/core/time';
import { findJourney, findJourneys, buildDemoNetwork } from '../src/core/transit';
import type { ModeProfile, TransitNetwork } from '../src/core/types';

/* Testovací souřadnice: rovnoběžka 50° — 0,02° lng ≈ 1,43 km. */
const A = { lat: 50.0, lng: 14.4, name: 'Start' };
const B = { lat: 50.0, lng: 14.44, name: 'Cíl' };
const T0 = msFromPragueLocal(2026, 6, 11, 8, 3); // čtvrtek 08:03

/** Kontrolovaná síť: linka 1 západ→východ se 3 zastávkami. */
function testNetwork(): TransitNetwork {
  return {
    stops: [
      { id: 's1', name: 'Západní', lat: 50.0, lng: 14.4 },
      { id: 's2', name: 'Střed', lat: 50.0, lng: 14.42 },
      { id: 's3', name: 'Východní', lat: 50.0, lng: 14.44 },
      { id: 't1', name: 'Severní', lat: 50.013, lng: 14.42 },
      { id: 't2', name: 'Jižní', lat: 49.987, lng: 14.42 },
    ],
    lines: [
      {
        id: 'l1',
        name: '1',
        vehicle: 'tram',
        color: '#d6293a',
        stopIds: ['s1', 's2', 's3'],
        headwayMin: 10,
        firstDep: '05:00',
        lastDep: '23:00',
        speedKmh: 30,
        dwellMin: 0.5,
        costFlat: 30,
        emissionsPerKm: 40,
        comfort: 3,
        accessible: true,
        bidirectional: true,
      },
      {
        id: 'l2',
        name: '2',
        vehicle: 'bus',
        color: '#1d7ff0',
        stopIds: ['t1', 's2', 't2'],
        headwayMin: 12,
        firstDep: '05:00',
        lastDep: '23:00',
        speedKmh: 25,
        dwellMin: 0.5,
        costFlat: 25,
        emissionsPerKm: 60,
        comfort: 3,
        accessible: false,
        bidirectional: true,
      },
    ],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };
}

function modesOnly(...ids: string[]): ModeProfile[] {
  return defaultModes().map((m) => ({ ...m, enabled: ids.includes(m.id) }));
}

describe('plánovač — přímé režimy', () => {
  it('pěší trasa: čas = vzdálenost × nepřímost / rychlost', () => {
    const res = plan({
      origin: A,
      destination: B,
      departMs: T0,
      modes: modesOnly('walk'),
      transit: testNetwork(),
    });
    expect(res.itineraries).toHaveLength(1);
    const it = res.itineraries[0];
    // vzdušně ~2,86 km, ×1,25 = ~3,58 km, 4,8 km/h → ~44,7 min
    expect(it.distanceKm).toBeCloseTo(res.crowKm * 1.25, 2);
    expect(it.totalMin).toBeCloseTo((it.distanceKm / 4.8) * 60, 1);
    expect(it.cost).toBe(0);
    expect(it.emissions).toBe(0);
    expect(it.dataSource).toBe('estimate');
    expect(it.arrivalMs - it.departureMs).toBeCloseTo(it.totalMin * 60_000, 0);
  });

  it('auto: zdržení na startu a v cíli se počítá do času', () => {
    const res = plan({
      origin: A,
      destination: B,
      departMs: T0,
      modes: modesOnly('car'),
      transit: testNetwork(),
    });
    const it = res.itineraries[0];
    const car = defaultModes().find((m) => m.id === 'car')!;
    const rideMin = (res.crowKm * car.circuity / car.speedKmh) * 60;
    expect(it.totalMin).toBeCloseTo(car.setupMin + car.teardownMin + rideMin, 1);
    expect(it.cost).toBeCloseTo(res.crowKm * car.circuity * car.costPerKm, 1);
    expect(it.segments.some((s) => s.kind === 'setup')).toBe(true);
    expect(it.segments.some((s) => s.kind === 'teardown')).toBe(true);
  });

  it('reálná geometrie z provideru má přednost a označí zdroj', () => {
    const geo: GeometryProvider = (profile) =>
      profile === 'foot'
        ? { geometry: [A, { lat: 50.01, lng: 14.42 }, B], distanceKm: 4.2, real: true }
        : undefined;
    const res = plan(
      { origin: A, destination: B, departMs: T0, modes: modesOnly('walk'), transit: testNetwork() },
      geo,
    );
    const it = res.itineraries[0];
    expect(it.distanceKm).toBe(4.2);
    expect(it.dataSource).toBe('mixed');
    expect(it.segments.find((s) => s.kind === 'ride')!.realGeometry).toBe(true);
  });

  it('režim nad limitem vzdálenosti spadne do nemožných s důvodem', () => {
    const FAR = { lat: 51.0, lng: 16.0 }; // > 100 km
    const res = plan({
      origin: A,
      destination: FAR,
      departMs: T0,
      modes: modesOnly('walk', 'car'),
      transit: { stops: [], lines: [], maxAccessKm: 1.2, transferMin: 3, source: 'manual' },
    });
    expect(res.itineraries.map((i) => i.modeId)).toEqual(['car']);
    expect(res.infeasible.some((i) => i.modeId === 'walk' && /limit/.test(i.reason))).toBe(true);
  });

  it('tuning: model špičky prodlouží jízdu autem, pěší trasy nechá být', () => {
    const base = { origin: A, destination: B, departMs: T0, modes: modesOnly('walk', 'car'), transit: testNetwork() };
    const offPeak = plan(base);
    const peak = plan({ ...base, tuning: { carTimeFactor: 1.4 } });
    const car = (r: ReturnType<typeof plan>) => r.itineraries.find((i) => i.modeId === 'car')!;
    const walk = (r: ReturnType<typeof plan>) => r.itineraries.find((i) => i.modeId === 'walk')!;
    expect(car(peak).totalMin).toBeGreaterThan(car(offPeak).totalMin);
    expect(walk(peak).totalMin).toBeCloseTo(walk(offPeak).totalMin, 6);
  });

  it('tuning: doba jízdy autem se přebírá z routovací služby (durationMin)', () => {
    const geo: GeometryProvider = (profile) =>
      profile === 'car'
        ? { geometry: [A, B], distanceKm: 6, real: true, durationMin: 13 }
        : undefined;
    const res = plan(
      { origin: A, destination: B, departMs: T0, modes: modesOnly('car'), transit: testNetwork(), tuning: { useProviderDuration: true } },
      geo,
    );
    const it = res.itineraries[0];
    const car = defaultModes().find((m) => m.id === 'car')!;
    expect(it.totalMin).toBeCloseTo(car.setupMin + car.teardownMin + 13, 3);
    expect(it.dataSource).toBe('real'); // geometrie i čas ze služby
    // S vypnutým přebíráním platí modelová rychlost.
    const res2 = plan(
      { origin: A, destination: B, departMs: T0, modes: modesOnly('car'), transit: testNetwork(), tuning: { useProviderDuration: false } },
      geo,
    );
    expect(res2.itineraries[0].totalMin).toBeCloseTo(car.setupMin + car.teardownMin + (6 / car.speedKmh) * 60, 3);
    expect(res2.itineraries[0].dataSource).toBe('mixed');
  });

  it('okna: příjezdové okno posune odjezd (přijede na začátek okna)', () => {
    const res = plan({
      origin: A, destination: B, departMs: T0, modes: modesOnly('car'), transit: testNetwork(),
      windows: { depFromMs: null, depToMs: null, arrFromMs: T0 + 3 * 3_600_000, arrToMs: T0 + 4 * 3_600_000 },
    });
    expect(res.itineraries).toHaveLength(1);
    const it = res.itineraries[0];
    expect(it.arrivalMs).toBeGreaterThanOrEqual(T0 + 3 * 3_600_000 - 1000);
    expect(it.departureMs).toBeGreaterThan(T0);
  });

  it('okna: nesplnitelné okno → explicitní varování + nejbližší možné s vysvětlením', () => {
    // Příjezd do 1 minuty od startu autem nestihne nikdo.
    const res = plan({
      origin: A, destination: B, departMs: T0, modes: modesOnly('car', 'walk'), transit: testNetwork(),
      windows: { depFromMs: T0, depToMs: null, arrFromMs: null, arrToMs: T0 + 60_000 },
    });
    expect(res.itineraries).toHaveLength(0);
    expect(res.nearest.length).toBeGreaterThan(0);
    expect(res.nearest[0].windowNote).toMatch(/po konci okna/);
    expect(res.warnings.some((w) => /nesplňuje zadaná časová okna/.test(w))).toBe(true);
    // Nejbližší možné je seřazené podle velikosti porušení.
    expect(res.nearest[0].totalMin).toBeLessThanOrEqual(res.nearest[res.nearest.length - 1].totalMin);
  });

  it('okna: jen horní mez odjezdu (od nevyplněno) funguje bez omezení zdola', () => {
    const res = plan({
      origin: A, destination: B, departMs: T0, modes: modesOnly('walk'), transit: testNetwork(),
      windows: { depFromMs: null, depToMs: T0 + 3_600_000, arrFromMs: null, arrToMs: null },
    });
    expect(res.itineraries).toHaveLength(1);
    expect(res.itineraries[0].departureMs).toBe(T0);
  });

  it('strategie latest: přímý režim odjíždí co nejpozději (příjezd na strop okna)', () => {
    const arrTo = T0 + 5 * 3_600_000;
    const res = plan({
      origin: A, destination: B, departMs: T0, modes: modesOnly('walk', 'car'), transit: testNetwork(),
      strategy: 'latest',
      windows: { depFromMs: T0, depToMs: null, arrFromMs: null, arrToMs: arrTo },
    });
    expect(res.itineraries.length).toBeGreaterThan(0);
    for (const it of res.itineraries) {
      expect(it.arrivalMs).toBeLessThanOrEqual(arrTo + 1000);
      expect(it.arrivalMs).toBeGreaterThan(arrTo - 5 * 60_000); // těsně před stropem
      expect(it.departureMs).toBeGreaterThan(T0);
    }
  });

  it('strategie latest: MHD odjede později než při běžném hledání a stihne strop', () => {
    const arrTo = T0 + 4 * 3_600_000;
    const base = { origin: A, destination: B, departMs: T0, modes: modesOnly('pt'), transit: testNetwork() };
    const normal = plan({ ...base, windows: { depFromMs: T0, depToMs: null, arrFromMs: null, arrToMs: arrTo } });
    const latest = plan({ ...base, strategy: 'latest', windows: { depFromMs: T0, depToMs: null, arrFromMs: null, arrToMs: arrTo } });
    expect(latest.itineraries).toHaveLength(1);
    expect(latest.itineraries[0].arrivalMs).toBeLessThanOrEqual(arrTo);
    expect(latest.itineraries[0].departureMs).toBeGreaterThan(normal.itineraries[0].departureMs + 30 * 60_000);
  });

  it('strategie latest bez okna příjezdu → varování a běžné hledání', () => {
    const res = plan({ origin: A, destination: B, departMs: T0, modes: modesOnly('walk'), transit: testNetwork(), strategy: 'latest' });
    expect(res.warnings.some((w) => /nejpozdější odjezd/i.test(w))).toBe(true);
    expect(res.itineraries).toHaveLength(1);
  });

  it('tuning: linky bez tarifu dostanou výchozí jízdné z parametrů', () => {
    const net = testNetwork();
    for (const l of net.lines) l.costFlat = 0; // jako GTFS import
    const res = plan({ origin: A, destination: B, departMs: T0, modes: modesOnly('pt'), transit: net, tuning: { defaultFareCzk: 26 } });
    expect(res.itineraries[0].cost).toBe(26);
  });
});

describe('plánovač — okrajové případy', () => {
  it('stejný bod A a B → varování, žádné trasy', () => {
    const res = plan({
      origin: A,
      destination: { ...A },
      departMs: T0,
      modes: modesOnly('walk', 'car'),
      transit: testNetwork(),
    });
    expect(res.itineraries).toHaveLength(0);
    expect(res.warnings.join(' ')).toMatch(/totožné/);
  });

  it('prázdný výběr režimů → srozumitelné varování', () => {
    const res = plan({
      origin: A,
      destination: B,
      departMs: T0,
      modes: modesOnly(),
      transit: testNetwork(),
    });
    expect(res.itineraries).toHaveLength(0);
    expect(res.warnings.join(' ')).toMatch(/režim/i);
  });

  it('extrémně dlouhá trasa nepoloží výpočet', () => {
    const res = plan({
      origin: { lat: 50.08, lng: 14.42 },
      destination: { lat: 41.9, lng: 12.5 }, // Řím, ~920 km
      departMs: T0,
      modes: modesOnly('car', 'walk', 'bike'),
      transit: { stops: [], lines: [], maxAccessKm: 1.2, transferMin: 3, source: 'manual' },
    });
    expect(res.itineraries.length).toBeGreaterThan(0);
    expect(res.infeasible.length).toBeGreaterThan(0); // walk i bike mají limit
  });

  it('nejzazší příjezd vyřadí pomalé varianty s vysvětlením', () => {
    const res = plan({
      origin: A,
      destination: B,
      departMs: T0,
      arriveByMs: T0 + 20 * 60_000, // za 20 minut — autem ano (~16 min), pěšky ne (~45 min)
      modes: modesOnly('walk', 'car'),
      transit: testNetwork(),
    });
    expect(res.itineraries.map((i) => i.modeId)).toEqual(['car']);
    expect(res.infeasible.some((i) => i.modeId === 'walk' && /po požadovaném limitu/.test(i.reason))).toBe(true);
  });
});

describe('veřejná doprava — jízdní řád, čekání, přestupy', () => {
  it('najde spojení s čekáním podle intervalu', () => {
    const j = findJourney(A, B, T0, testNetwork(), {
      accessSpeedKmh: 4.8,
      accessCircuity: 1.25,
      walkSpeedKmh: 4.8,
      walkCircuity: 1.25,
    });
    expect(j).not.toBeNull();
    // A je přímo na zastávce s1: odjezdy 8:00, 8:10 → příchod 8:03 čeká na 8:10.
    expect(j!.waitMin).toBeCloseTo(7, 0);
    expect(j!.transfers).toBe(0);
    expect(j!.arriveMs).toBeGreaterThan(T0);
    const p = pragueParts(j!.arriveMs);
    expect(p.hour).toBe(8);
    expect(p.minute).toBeGreaterThanOrEqual(17);
    expect(p.minute).toBeLessThanOrEqual(20);
  });

  it('segmenty jdou chronologicky za sebou', () => {
    const j = findJourney(A, B, T0, testNetwork(), {
      accessSpeedKmh: 4.8,
      accessCircuity: 1.25,
      walkSpeedKmh: 4.8,
      walkCircuity: 1.25,
    })!;
    for (let i = 1; i < j.legs.length; i++) {
      expect(j.legs[i].startMs).toBeGreaterThanOrEqual(j.legs[i - 1].endMs - 1000);
    }
  });

  it('trasa vyžadující přestup ho najde a započítá', () => {
    const NORTH = { lat: 50.013, lng: 14.421 }; // u zastávky t1
    const j = findJourney(A, NORTH, T0, testNetwork(), {
      accessSpeedKmh: 4.8,
      accessCircuity: 1.25,
      walkSpeedKmh: 4.8,
      walkCircuity: 1.25,
    });
    expect(j).not.toBeNull();
    expect(j!.transfers).toBe(1);
    expect(j!.linesUsed.map((l) => l.id).sort()).toEqual(['l1', 'l2']);
    // Bezbariérovost: linka l2 není bezbariérová → celá trasa není.
    expect(j!.accessible).toBe(false);
  });

  it('po posledním spoji čeká na první ranní (překročení půlnoci)', () => {
    const lateMs = msFromPragueLocal(2026, 6, 11, 23, 30);
    const j = findJourney(A, B, lateMs, testNetwork(), {
      accessSpeedKmh: 4.8,
      accessCircuity: 1.25,
      walkSpeedKmh: 4.8,
      walkCircuity: 1.25,
    });
    expect(j).not.toBeNull();
    const p = pragueParts(j!.arriveMs);
    expect(p.day).toBe(12); // dorazí až další den
    expect(j!.waitMin).toBeGreaterThan(300); // čekání přes noc
  });

  it('síť bez linek → null a plánovač hlásí nemožnost', () => {
    const empty: TransitNetwork = { stops: [], lines: [], maxAccessKm: 1.2, transferMin: 3, source: 'manual' };
    expect(
      findJourney(A, B, T0, empty, {
        accessSpeedKmh: 4.8,
        accessCircuity: 1.25,
        walkSpeedKmh: 4.8,
        walkCircuity: 1.25,
      }),
    ).toBeNull();
    expect(
      findJourneys(A, B, T0, empty, { accessSpeedKmh: 4.8, accessCircuity: 1.25, walkSpeedKmh: 4.8, walkCircuity: 1.25 }),
    ).toEqual([]);

    const res = plan({ origin: A, destination: B, departMs: T0, modes: modesOnly('pt'), transit: empty });
    expect(res.itineraries).toHaveLength(0);
    expect(res.infeasible[0].reason).toMatch(/linka/i);
  });

  it('MHD itinerář: jedna jízdenka, emise a metriky', () => {
    const res = plan({
      origin: A,
      destination: B,
      departMs: T0,
      modes: modesOnly('pt'),
      transit: testNetwork(),
    });
    expect(res.itineraries).toHaveLength(1);
    const it = res.itineraries[0];
    expect(it.cost).toBe(30); // jízdné linky 1
    expect(it.emissions).toBeGreaterThan(0);
    expect(it.waitMin).toBeGreaterThan(0);
    expect(it.segments.some((s) => s.kind === 'wait')).toBe(true);
    expect(it.segments.some((s) => s.kind === 'transit')).toBe(true);
    // Ruční jízdní řád = reálná data (mixed); jen demo síť je čistý odhad.
    expect(it.dataSource).toBe('mixed');
  });

  it('kombinace kolo + MHD existuje a nechává kolo u zastávky', () => {
    const FAR_A = { lat: 50.0, lng: 14.37 }; // ~2 km západně od s1
    const res = plan({
      origin: FAR_A,
      destination: B,
      departMs: T0,
      modes: modesOnly('bike-pt', 'bike'),
      transit: testNetwork(),
    });
    const combo = res.itineraries.find((i) => i.modeId === 'bike-pt');
    expect(combo).toBeDefined();
    const rideToStop = combo!.segments.find((s) => s.kind === 'ride');
    expect(rideToStop?.refId).toBe('bike');
    expect(combo!.segments.some((s) => s.kind === 'transit')).toBe(true);
  });
});

describe('demo síť', () => {
  it('pro běžnou městskou vzdálenost vznikne použitelná síť', () => {
    const net = buildDemoNetwork({ lat: 50.08, lng: 14.42 }, { lat: 50.1, lng: 14.5 });
    expect(net.stops.length).toBeGreaterThan(4);
    expect(net.lines.length).toBeGreaterThanOrEqual(1);
    expect(net.source).toBe('demo');
  });

  it('je deterministická pro stejné body', () => {
    const a = buildDemoNetwork({ lat: 50.08, lng: 14.42 }, { lat: 50.1, lng: 14.5 });
    const b = buildDemoNetwork({ lat: 50.08, lng: 14.42 }, { lat: 50.1, lng: 14.5 });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it('extrémně krátká trasa → prázdná síť (MHD nedává smysl)', () => {
    const net = buildDemoNetwork({ lat: 50.08, lng: 14.42 }, { lat: 50.0801, lng: 14.4202 });
    expect(net.stops).toHaveLength(0);
  });

  it('dálková trasa → vlaková linka', () => {
    const net = buildDemoNetwork({ lat: 50.08, lng: 14.42 }, { lat: 49.2, lng: 16.6 });
    expect(net.lines[0].vehicle).toBe('train');
  });
});

describe('findJourneys — pareto alternativy (featura #1: vyměň čekání za chůzi)', () => {
  const O = { lat: 50.0, lng: 14.4 };
  const D = { lat: 50.0, lng: 14.44 };
  // sa: ~21 m od O (málo chůze); sb: ~429 m od O (víc chůze); sd: ~21 m od D.
  const net: TransitNetwork = {
    stops: [
      { id: 'sa', name: 'Blízká', lat: 50.0, lng: 14.4003 },
      { id: 'sb', name: 'Dál', lat: 50.0, lng: 14.406 },
      { id: 'sd', name: 'U cíle', lat: 50.0, lng: 14.4397 },
    ],
    lines: [
      // Linka A: od blízké zastávky, ale jede až v 08:18 → dlouhé čekání.
      { id: 'la', name: 'A', vehicle: 'tram', color: '#000', stopIds: ['sa', 'sd'], departures: ['08:18'], speedKmh: 30, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 40, comfort: 3, accessible: true, bidirectional: true },
      // Linka B: od vzdálenější zastávky, ale jede hned po příchodu → skoro bez čekání.
      { id: 'lb', name: 'B', vehicle: 'bus', color: '#000', stopIds: ['sb', 'sd'], departures: ['08:10', '08:22'], speedKmh: 25, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 40, comfort: 3, accessible: true, bidirectional: true },
    ],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };
  const opts = { accessSpeedKmh: 4.8, accessCircuity: 1.25, walkSpeedKmh: 4.8, walkCircuity: 1.25, maxAccessKm: 1.2, maxTransfers: 2 };
  const t = msFromPragueLocal(2026, 6, 11, 8, 3); // čtvrtek 08:03

  const walkKm = (j: { accessKm: number; egressKm: number }): number => j.accessKm + j.egressKm;

  it('vrátí ≥2 alternativy s kompromisem čekání ↔ chůze', () => {
    const js = findJourneys(O, D, t, net, opts);
    expect(js.length).toBeGreaterThanOrEqual(2);
    const lessWait = [...js].sort((a, b) => a.waitMin - b.waitMin)[0];
    const lessWalk = [...js].sort((a, b) => walkKm(a) - walkKm(b))[0];
    expect(lessWait).not.toBe(lessWalk);
    // Míň čekání = víc chůze; míň chůze = víc čekání.
    expect(walkKm(lessWait)).toBeGreaterThan(walkKm(lessWalk));
    expect(lessWait.waitMin).toBeLessThan(lessWalk.waitMin);
  });

  it('nejrychlejší z findJourneys má stejný příjezd jako findJourney', () => {
    const fastest = findJourneys(O, D, t, net, opts)[0];
    const single = findJourney(O, D, t, net, opts);
    expect(single).not.toBeNull();
    expect(fastest.arriveMs).toBe(single!.arriveMs);
  });

  it('triviální trasa (jedna rozumná volba) → jedna alternativa', () => {
    const js = findJourneys(A, B, T0, testNetwork(), opts);
    expect(js.length).toBe(1);
  });

  it('plánovač nabídne vedle nejrychlejší i variantu „míň čekání / míň chůze"', () => {
    const res = plan({ origin: O, destination: D, departMs: t, modes: modesOnly('pt'), transit: net });
    const pt = res.itineraries.filter((i) => i.modeId === 'pt');
    expect(pt.length).toBeGreaterThanOrEqual(2);
    expect(pt.some((i) => /míň čekání|míň chůze/.test(i.name))).toBe(true);
    // Id jsou unikátní (výběr trasy klíčuje podle id).
    expect(new Set(pt.map((i) => i.id)).size).toBe(pt.length);
  });
});

describe('alternativeReason — poctivost odůvodnění (why-text nesmí lhát)', () => {
  const fast = { waitMin: 3, walkKm: 0.7 };

  it('„míň čekání" s KRATŠÍ chůzí netvrdí delší chůzi (jádro nálezu)', () => {
    // Bližší, ale pomalejší+častější linka: míň čekání I míň chůze.
    const r = alternativeReason({ waitMin: 1, walkKm: 0.15 }, fast)!;
    expect(r.label).toBe('míň čekání');
    expect(r.why).not.toContain('delší chůzi');
    expect(r.why).toContain('kratší docházku');
  });

  it('„míň čekání" se skutečně delší chůzí ji přizná', () => {
    const r = alternativeReason({ waitMin: 1, walkKm: 1.1 }, fast)!;
    expect(r.why).toContain('delší chůzi');
  });

  it('„míň čekání" při podobné chůzi netvrdí ani delší, ani kratší', () => {
    const r = alternativeReason({ waitMin: 1, walkKm: 0.71 }, fast)!;
    expect(r.why).toContain('podobné docházce');
  });

  it('„míň chůze" při stejném čekání (obě ~0) netvrdí delší čekání', () => {
    const r = alternativeReason({ waitMin: 0, walkKm: 0.2 }, { waitMin: 0, walkKm: 0.6 })!;
    expect(r.label).toBe('míň chůze');
    expect(r.why).not.toContain('delšího čekání');
    expect(r.why).toContain('podobném čekání');
  });

  it('„míň chůze" se skutečně delším čekáním ho přizná', () => {
    const r = alternativeReason({ waitMin: 6, walkKm: 0.2 }, { waitMin: 1, walkKm: 0.6 })!;
    expect(r.why).toContain('delšího čekání');
  });

  it('žádné znatelné zlepšení → null (nevydává se)', () => {
    expect(alternativeReason({ waitMin: 3, walkKm: 0.7 }, fast)).toBeNull();
  });

  it('hlavní věta „míň čekání" neukáže shodná čísla (kolize zaokrouhlení)', () => {
    // Reprodukce z verifikace: 1.63 vs 2.45 dřív dávalo „čekání 2 min místo 2".
    const r = alternativeReason({ waitMin: 1.6286, walkKm: 0.5 }, { waitMin: 2.4461, walkKm: 0.3 })!;
    expect(r.label).toBe('míň čekání');
    expect(r.why).not.toMatch(/(\d+) min místo \1\b/); // žádné „N min místo N"
    // Trigger garantuje rozdíl > 0,5 min → vždy kladné celé „o N min kratší čekání".
    expect(r.why).toMatch(/o [1-9]\d* min kratší čekání/);
  });

  it('invariant nad demo sítí: „delší chůzi" jen když je chůze fakt delší', () => {
    // Projede reálné plánování a ověří, že žádná vydaná věta neprotiřečí metrikám.
    for (let i = 0; i < 12; i++) {
      const oA = { lat: 50.05 + i * 0.004, lng: 14.38 + i * 0.003 };
      const oB = { lat: 50.1 + i * 0.003, lng: 14.46 - i * 0.002 };
      const dnet = buildDemoNetwork(oA, oB);
      if (dnet.stops.length === 0) continue;
      const res = plan({ origin: oA, destination: oB, departMs: T0, modes: modesOnly('pt'), transit: dnet });
      const pt = res.itineraries.filter((it) => it.modeId === 'pt');
      const primary = pt.find((it) => it.id === 'it-pt');
      if (!primary) continue;
      const pWalk = primary.segments.filter((s) => s.kind === 'walk').reduce((sum, s) => sum + s.distanceKm, 0);
      for (const alt of pt.filter((it) => it.id.startsWith('it-pt-alt'))) {
        const aWalk = alt.segments.filter((s) => s.kind === 'walk').reduce((sum, s) => sum + s.distanceKm, 0);
        if (alt.why.includes('delší chůzi')) expect(aWalk).toBeGreaterThan(pWalk);
        if (alt.why.includes('delšího čekání')) expect(alt.waitMin).toBeGreaterThan(primary.waitMin);
      }
    }
  });
});

describe('transitAlternatives — strop příjezdu (nevydávat nesmyslně pozdní varianty)', () => {
  it('nevydá alternativu, co dorazí o hodiny později než nejrychlejší', () => {
    // Dřív demo síť 50.06,14.40 → 50.10,14.50 nabízela „míň čekání" s příjezdem
    // o ~2 h později a chůzí o ~9 km delší - technicky pareto, prakticky k ničemu.
    const oA = { lat: 50.06, lng: 14.4 };
    const oB = { lat: 50.1, lng: 14.5 };
    const dnet = buildDemoNetwork(oA, oB);
    const dep = msFromPragueLocal(2026, 6, 11, 9, 5);
    const res = plan({ origin: oA, destination: oB, departMs: dep, modes: modesOnly('pt'), transit: dnet });
    const pt = res.itineraries.filter((it) => it.modeId === 'pt');
    const primary = pt.find((it) => it.id === 'it-pt');
    if (!primary) return;
    for (const alt of pt.filter((it) => it.id.startsWith('it-pt-alt'))) {
      // Žádná vydaná alternativa nedorazí o víc než 30 min později než primární.
      expect((alt.arrivalMs - primary.arrivalMs) / 60000).toBeLessThan(30);
    }
  });

  it('legitimní alternativu s podobným příjezdem zachová', () => {
    // Ruční síť z pareto testů výše: varianty dorazí pár minut od sebe → zůstanou.
    const O = { lat: 50.0, lng: 14.4 };
    const D = { lat: 50.0, lng: 14.44 };
    const net: TransitNetwork = {
      stops: [
        { id: 'sa', name: 'Blízká', lat: 50.0, lng: 14.4003 },
        { id: 'sb', name: 'Dál', lat: 50.0, lng: 14.406 },
        { id: 'sd', name: 'U cíle', lat: 50.0, lng: 14.4397 },
      ],
      lines: [
        { id: 'la', name: 'A', vehicle: 'tram', color: '#000', stopIds: ['sa', 'sd'], departures: ['08:18'], speedKmh: 30, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 40, comfort: 3, accessible: true, bidirectional: true },
        { id: 'lb', name: 'B', vehicle: 'bus', color: '#000', stopIds: ['sb', 'sd'], departures: ['08:10', '08:22'], speedKmh: 25, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 40, comfort: 3, accessible: true, bidirectional: true },
      ],
      maxAccessKm: 1.2, transferMin: 3, source: 'manual',
    };
    const res = plan({ origin: O, destination: D, departMs: msFromPragueLocal(2026, 6, 11, 8, 3), modes: modesOnly('pt'), transit: net });
    const pt = res.itineraries.filter((it) => it.modeId === 'pt');
    expect(pt.length).toBeGreaterThanOrEqual(2); // strop nesmí zabít legitimní alternativu
  });
});

/**
 * Přívoz existuje právě proto, že se přes řeku nedá přejít. Všechny přívozní
 * dvojice v PID jsou 103 až 337 m od sebe, tedy pod prahem pěšího přestupu
 * (350 m) - bez zvláštního pravidla by appka „přešla Vltavu" za dvě minuty
 * a loď s intervalem 20 až 30 minut by nikdy nenabídla.
 *
 * POZOR na hranici opravy: blokuje se PĚŠÍ PŘESTUP mezi zastávkami přívozu.
 * Přístupová chůze (z bodu A rovnou na zastávku za řekou) pořád vodu ignoruje -
 * appka nemá žádná data o tom, kudy řeka teče. Proto je start v testu schválně
 * mimo dosah druhého břehu, ať test měří jen to, co je opravené.
 */
describe('přívoz — přes řeku se nedá přejít pěšky', () => {
  /** Břeh A (z1) a břeh B (z2) jsou 150 m od sebe; spojuje je jen přívoz. */
  function riverNetwork(vehicle: 'ferry' | 'bus'): TransitNetwork {
    return {
      stops: [
        { id: 'w1', name: 'Do přístavu', lat: 50.0, lng: 14.38 },
        { id: 'z1', name: 'Levý břeh', lat: 50.0, lng: 14.41 },
        { id: 'z2', name: 'Pravý břeh', lat: 50.0, lng: 14.4121 }, // ~150 m
        { id: 'w2', name: 'Od přístavu', lat: 50.0, lng: 14.46 },
      ],
      lines: [
        {
          id: 'pribraz', name: 'Přívoz P1', vehicle, color: '#0b8f4d',
          stopIds: ['z1', 'z2'], headwayMin: 30, firstDep: '05:00', lastDep: '22:00',
          speedKmh: 10, dwellMin: 1, costFlat: 30, emissionsPerKm: 250, comfort: 4,
          accessible: true, bidirectional: true,
        },
        {
          id: 'lA', name: 'A', vehicle: 'bus', color: '#1d7ff0',
          stopIds: ['w1', 'z1'], headwayMin: 6, firstDep: '05:00', lastDep: '23:00',
          speedKmh: 25, dwellMin: 0.5, costFlat: 30, emissionsPerKm: 60, comfort: 3,
          accessible: true, bidirectional: true,
        },
        {
          id: 'lB', name: 'B', vehicle: 'bus', color: '#d6293a',
          stopIds: ['z2', 'w2'], headwayMin: 6, firstDep: '05:00', lastDep: '23:00',
          speedKmh: 25, dwellMin: 0.5, costFlat: 30, emissionsPerKm: 60, comfort: 3,
          accessible: true, bidirectional: true,
        },
      ],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'gtfs',
    };
  }

  const opts = { accessSpeedKmh: 4.8, accessCircuity: 1.25, walkSpeedKmh: 4.8, walkCircuity: 1.25 };
  const START = { lat: 50.0, lng: 14.38 };
  const CIL = { lat: 50.0, lng: 14.46 };

  it('mezi sousedními zastávkami přívozu se nepřestupuje pěšky', () => {
    const j = findJourney(START, CIL, T0, riverNetwork('ferry'), opts);
    expect(j).not.toBeNull();
    const walkedAcross = j!.legs.some(
      (l) => l.kind === 'transfer' && l.fromStop?.id === 'z1' && l.toStop?.id === 'z2',
    );
    expect(walkedAcross, 'appka přešla řeku pěšky').toBe(false);
    // Řeku musí překonat lodí.
    expect(j!.legs.some((l) => l.kind === 'ride' && l.line?.id === 'pribraz')).toBe(true);
  });

  it('u nepřívozní linky zůstává pěší přestup povolený (pravidlo je cílené)', () => {
    const j = findJourney(START, CIL, T0, riverNetwork('bus'), opts);
    expect(j).not.toBeNull();
    // Se stejnou geometrií, ale bez lodi, je pěší přestup 150 m v pořádku.
    expect(
      j!.legs.some((l) => l.kind === 'transfer' && l.fromStop?.id === 'z1' && l.toStop?.id === 'z2'),
    ).toBe(true);
  });
});

describe('pickFare — jízdenka podle délky cesty', () => {
  const PID = [
    { czk: 39, maxMin: 30 },
    { czk: 50, maxMin: 90 },
    { czk: 60, maxMin: null },
  ];

  it('krátká cesta = nejlevnější jízdenka', () => {
    expect(pickFare(PID, 12)).toBe(39);
    expect(pickFare(PID, 30)).toBe(39); // přesně na hraně ještě platí
  });

  it('delší cesta přeskočí na dražší jízdenku', () => {
    expect(pickFare(PID, 31)).toBe(50);
    expect(pickFare(PID, 95)).toBe(60);
  });

  it('bez tarifu vrací undefined (volající sáhne po nastavení)', () => {
    expect(pickFare(undefined, 20)).toBeUndefined();
    expect(pickFare([], 20)).toBeUndefined();
  });

  it('cesta delší než všechny limity platí nejdražší', () => {
    expect(pickFare([{ czk: 39, maxMin: 30 }, { czk: 50, maxMin: 90 }], 200)).toBe(50);
  });
});

/**
 * Regrese z verifikační vlny 30. 7. 2026: cena se počítala z času „ode dveří
 * ke dveřím", takže krátká jízda s dlouhým docházením přeskočila na dražší
 * jízdenku. Časová jízdenka přitom platí od nástupu do vozu.
 */
describe('cena jízdenky se počítá z doby jízdy, ne z celé cesty', () => {
  function sitSTarifem(): TransitNetwork {
    const n = testNetwork();
    n.source = 'gtfs';
    n.fares = [
      { czk: 39, maxMin: 30 },
      { czk: 50, maxMin: 90 },
    ];
    for (const l of n.lines) l.costFlat = 0; // GTFS linky nemají vlastní tarif
    return n;
  }

  it('krátká jízda s dlouhou chůzí zůstane na levnější jízdence', () => {
    // Start 1 km před první zastávkou a cíl 1 km za poslední (obojí v limitu
    // docházky 1,2 km): dohromady přes půl hodiny chůze, ale jízda jen pár minut.
    const START = { lat: 50.0, lng: 14.386, name: 'Start' };
    const CIL = { lat: 50.0, lng: 14.454, name: 'Cíl' };
    const res = plan({
      origin: START,
      destination: CIL,
      departMs: T0,
      modes: modesOnly('pt'),
      transit: sitSTarifem(),
    });
    const it = res.itineraries.find((i) => i.modeId === 'pt');
    expect(it, 'trasa MHD musí existovat').toBeTruthy();
    expect(it!.totalMin, 'celá cesta je delší než 30 min').toBeGreaterThan(30);
    expect(it!.cost, 'jízda sama je krátká → levnější jízdenka').toBe(39);
  });

  it('bez tarifu ve feedu platí dál cena z nastavení', () => {
    const n = testNetwork();
    for (const l of n.lines) l.costFlat = 0;
    const res = plan({
      origin: A, destination: B, departMs: T0, modes: modesOnly('pt'),
      transit: n, tuning: { defaultFareCzk: 30 },
    });
    expect(res.itineraries.find((i) => i.modeId === 'pt')?.cost).toBe(30);
  });
});

describe('přestupní chůze v zobrazené vzdálenosti', () => {
  // Dvě linky, jejichž zastávky jsou 200 m od sebe -> přestup se musí dojít.
  const linka = (id: string, stopIds: string[]): TransitNetwork['lines'][number] => ({
    id, name: id, vehicle: 'bus', color: '#000', stopIds,
    headwayMin: 6, firstDep: '05:00', lastDep: '23:00', speedKmh: 25, dwellMin: 0.3,
    costFlat: 30, emissionsPerKm: 60, comfort: 3, accessible: true, bidirectional: true,
  });
  const P1 = { lat: 50.0, lng: 14.402 };
  const P2 = { lat: 50.0, lng: 14.42 };
  const P3 = { lat: 50.0018, lng: 14.42 }; // ~200 m od P2, jiná zastávka
  const P4 = { lat: 50.0018, lng: 14.438 };
  const net: TransitNetwork = {
    stops: [
      { id: 'p1', name: 'P1', ...P1 },
      { id: 'p2', name: 'P2', ...P2 },
      { id: 'p3', name: 'P3', ...P3 },
      { id: 'p4', name: 'P4', ...P4 },
    ],
    lines: [linka('a', ['p1', 'p2']), linka('b', ['p3', 'p4'])],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };

  it('přestup pěšky se do vzdálenosti započítá s nepřímostí, jako přístup a výstup', () => {
    const res = plan({
      origin: { lat: 50.0, lng: 14.4015 },
      destination: { lat: 50.0018, lng: 14.4385 },
      departMs: T0,
      modes: modesOnly('pt'),
      transit: net,
    });
    const trasa = res.itineraries.find((i) => i.segments.some((s) => s.label.startsWith('Přestup pěšky')));
    expect(trasa, 'trasa s pěším přestupem').toBeTruthy();
    const useky = trasa!.segments.filter((s) => s.label.startsWith('Přestup pěšky'));
    expect(useky).toHaveLength(1);
    // Vzdušně ~200 m; s nepřímostí 1,25 tedy ~250 m. Bez násobení by tu bylo 200.
    const vzdusne = 0.2;
    expect(useky[0].distanceKm).toBeGreaterThan(vzdusne * 1.2);
    expect(useky[0].distanceKm).toBeLessThan(vzdusne * 1.35);
  });
});
