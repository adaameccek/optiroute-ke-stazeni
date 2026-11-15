import { beforeAll, describe, expect, it } from 'vitest';
import { arrivalOrigin, boardingCarPoint, collectBoardingMapPoints, matchLandmark, metroBoardingHint, positionLabel, stepText, surfaceExitHint, type PlatformLandmark } from '../src/core/boarding';
import { haversineKm } from '../src/core/geo';
import type { Segment } from '../src/core/types';

describe('matchLandmark (ruční orientace na peronu)', () => {
  const records: PlatformLandmark[] = [
    { id: 'a', line: 'B', station: 'Hloubětín', stationId: 'U135Z102P', targetType: 'exit', carNumber: 2, landmarkRef: 'mezi 4. a 5. sloupem', note: 'Postav se ke koši.' },
    { id: 'b', line: 'B', station: 'Hloubětín', stationId: [50.106603, 14.53641], targetType: 'transfer', carNumber: 1, landmarkRef: 'u tabule' },
  ];
  const alight = { lat: 50.106603, lng: 14.53641 };

  it('páruje přes GTFS stop_id (platformId) + vůz + druh cíle', () => {
    expect(matchLandmark(records, 'U135Z102P', alight, 2, 'exit')?.id).toBe('a');
    expect(matchLandmark(records, 'U135Z102P', alight, 3, 'exit')).toBeNull(); // jiný vůz
    expect(matchLandmark(records, 'U135Z101P', alight, 2, 'exit')).toBeNull(); // jiná kolej
  });

  it('páruje i přes souřadnice (do ~60 m)', () => {
    expect(matchLandmark(records, 'neznámá', alight, 1, 'transfer')?.id).toBe('b');
    expect(matchLandmark(records, 'neznámá', { lat: 50.2, lng: 14.6 }, 1, 'transfer')).toBeNull();
  });
});
import { ensureTransitData } from '../src/data/transitData';

// Data se načítají líně (dynamický import) — v testech je musíme dopředu natáhnout.
beforeAll(async () => {
  await ensureTransitData();
});

describe('surfaceExitHint (tram/bus vepředu-vzadu)', () => {
  const from = { lat: 50.08, lng: 14.4 };
  const to = { lat: 50.08, lng: 14.42 }; // jízda na východ
  it('pokračování ve směru jízdy → vepředu', () => {
    expect(surfaceExitHint(from, to, { lat: 50.08, lng: 14.44 })).toBe('front');
  });
  it('pokračování proti směru jízdy → vzadu', () => {
    expect(surfaceExitHint(from, to, { lat: 50.08, lng: 14.4 })).toBe('rear');
  });
  it('cíl kolmo → je to jedno (null)', () => {
    expect(surfaceExitHint(from, to, { lat: 50.1, lng: 14.42 })).toBeNull();
  });
});

describe('arrivalOrigin (směr příjezdu z geometrie)', () => {
  const fallback = { lat: 50, lng: 14 };
  // Vlásenka: jede se na východ a po oblouku zpět na západ — spojnice
  // nástup→výstup pak míří OPAČNĚ než skutečný směr příjezdu.
  const hairpin = [
    { lat: 50.1, lng: 14.4 },
    { lat: 50.1, lng: 14.45 },
    { lat: 50.102, lng: 14.45 },
    { lat: 50.102, lng: 14.41 },
  ];

  it('vrací bod ~150 m před koncem dráhy', () => {
    expect(arrivalOrigin(hairpin, fallback)).toEqual(hairpin[2]);
  });

  it('chybějící/krátká geometrie → fallback', () => {
    expect(arrivalOrigin(undefined, fallback)).toBe(fallback);
    expect(arrivalOrigin([{ lat: 50.1, lng: 14.4 }], fallback)).toBe(fallback);
  });

  it('u oblouku >90° rozhoduje směr příjezdu, ne spojnice nástup–výstup', () => {
    const to = hairpin[hairpin.length - 1];
    const target = { lat: 50.102, lng: 14.405 }; // pokračuje na západ = ve směru příjezdu
    expect(surfaceExitHint(arrivalOrigin(hairpin, hairpin[0]), to, target)).toBe('front');
    expect(surfaceExitHint(hairpin[0], to, target)).toBe('rear'); // chord by lhal
  });
});

// Napojení nad reálnými daty src/data/exits/pid-metro.json (generuje build:exits).
describe('metroBoardingHint (featura #2)', () => {
  // Hloubětín, kolej 2 (U135Z102P) — ověřeno ručně: všechny výstupy u vozu 2 z 5.
  const hloubetinTrack2 = { lat: 50.106603, lng: 14.53641 };
  const westOfIt = { lat: 50.106, lng: 14.5 }; // směr jízdy (nástup západně)
  const nearExitE5 = { lat: 50.10669, lng: 14.53767 };

  it('u výstupní zastávky metra doporučí vůz a výstup', () => {
    const hint = metroBoardingHint(hloubetinTrack2, westOfIt, nearExitE5);
    expect(hint).not.toBeNull();
    expect(hint!.station).toBe('Hloubětín');
    expect(hint!.car).toBe(2);
    expect(hint!.carOf).toBe(5);
    expect(['front', 'middle', 'rear']).toContain(hint!.position);
    expect(hint!.exitLabel.length).toBeGreaterThan(0);
    // Kroky uvnitř stanice (kudy ven) — musí obsahovat eskalátor a končit u výstupu.
    expect(hint!.steps.length).toBeGreaterThan(0);
    expect(hint!.steps.some((s) => s.mode === 'escalator')).toBe(true);
    expect(stepText(hint!.steps[1])).toMatch(/eskalátorem/);
  });

  it('přestup metro↔metro cílí na přestup, ne na výstup', () => {
    // Target ~22 m od protisměrné koleje U135Z101P → matchne se její
    // předpočítaná přestupní cesta (vůz 2, 30 s chodbou).
    const hint = metroBoardingHint(
      hloubetinTrack2,
      westOfIt,
      { lat: 50.106617, lng: 14.536671 },
      'A', // přestup na linku A
    );
    expect(hint).not.toBeNull();
    expect(hint!.targetKind).toBe('transfer');
    expect(hint!.exitLabel).toBe('A');
    expect(hint!.car).toBe(2);
    expect(hint!.walkSec).toBe(30);
    expect(hint!.steps.map((s) => s.mode)).toEqual(['walkway']);
  });

  it('reálný přestup Florenc C→B: kroky chodbami s cedulemi «Přestup B»', () => {
    // Kolej C = U689Z121P (trips 993_*), cíl = nástupiště B U689Z101P (992_*).
    const hint = metroBoardingHint(
      { lat: 50.090023, lng: 14.43927 }, // Florenc, kolej C
      { lat: 50.096, lng: 14.44 }, // směr jízdy (od Vltavské)
      { lat: 50.09056, lng: 14.43762 }, // nástupiště B
      'B',
    );
    expect(hint).not.toBeNull();
    expect(hint!.station).toBe('Florenc');
    expect(hint!.targetKind).toBe('transfer');
    expect(hint!.car).toBe(2);
    expect(hint!.walkSec).toBeGreaterThan(120); // ~230 s chodbami a eskalátory
    expect(hint!.steps.length).toBeGreaterThanOrEqual(5);
    expect(hint!.steps.some((s) => s.mode === 'escalator')).toBe(true);
    expect(hint!.steps.some((s) => (s.sign ?? '').includes('Přestup B'))).toBe(true);
  });

  it('kolej s jedinou boarding areou → poloha null (dřív lhala „střed soupravy")', () => {
    // Chodov U52Z101P má jedinou areu; výstupy vedou k 1./5. vozu — bez druhé
    // arey nelze polohu vůči směru jízdy určit, tak se v textu vynechá.
    const chodovTrack1 = { lat: 50.031696, lng: 14.49109 };
    const hint = metroBoardingHint(chodovTrack1, { lat: 50.04, lng: 14.46 }, { lat: 50.0313, lng: 14.4925 });
    expect(hint).not.toBeNull();
    expect(hint!.station).toBe('Chodov');
    expect(hint!.position).toBeNull();
  });

  it('mimo stanici metra vrátí null (tramvaj/bus/pěšky se neřeší)', () => {
    const middleOfNowhere = { lat: 49.5, lng: 15.5 };
    expect(metroBoardingHint(middleOfNowhere, { lat: 49.4, lng: 15.4 }, { lat: 49.6, lng: 15.6 })).toBeNull();
  });

  it('positionLabel vrací čitelný text', () => {
    expect(positionLabel('front')).toMatch(/přední/);
    expect(positionLabel('rear')).toMatch(/zadní/);
  });
});

describe('markery na mapě (featura #2 v2)', () => {
  // Vysočanská, kolej U474Z102P [50.110049,14.501324] — vozy 1–4 (bez 5).
  const vysocanska = { lat: 50.110049, lng: 14.501324 };
  const hloubetin = { lat: 50.106603, lng: 14.53641 }; // kolej U135Z102P
  const exitE5 = { lat: 50.10669, lng: 14.53767 };

  it('boardingCarPoint najde místo vozu na nástupní koleji', () => {
    const p = boardingCarPoint(vysocanska, 2);
    expect(p).not.toBeNull();
    expect(haversineKm(p!, vysocanska)).toBeLessThan(0.15);
  });

  it('boardingCarPoint: chybějící vůz / mimo metro → null', () => {
    expect(boardingCarPoint(vysocanska, 5)).toBeNull(); // kolej má jen vozy 1–4
    expect(boardingCarPoint({ lat: 49.5, lng: 15.5 }, 2)).toBeNull();
  });

  it('boardingCarPoint: nejednoznačná poloha mezi protisměrnými kolejemi → null', () => {
    // Bod ~uprostřed mezi U474Z101P a U474Z102P (jen ~17 m od sebe) — směr nelze
    // spolehlivě určit (zrcadlové číslování), tak se marker raději nevykreslí.
    const mid = { lat: (50.110177 + 50.110049) / 2, lng: (14.501213 + 14.501324) / 2 };
    expect(boardingCarPoint(mid, 2)).toBeNull();
  });

  it('collectBoardingMapPoints: marker nástupu u startu a výstupu u cíle', () => {
    const base = {
      startMin: 0, endMin: 4, distanceKm: 2.5, realGeometry: false,
      cost: 0, emissions: 0, color: '#f8c300', icon: 'metro',
    };
    const ride: Segment = {
      ...base, kind: 'transit', refId: 'mB', label: 'Metro B',
      from: { ...vysocanska, name: 'Vysočanská' },
      to: { ...hloubetin, name: 'Hloubětín' },
      geometry: [vysocanska, hloubetin],
    };
    const walk: Segment = {
      ...base, kind: 'walk', refId: 'walk', label: 'Pěšky',
      from: { ...hloubetin }, to: { ...exitE5 }, geometry: [hloubetin, exitE5],
    };
    const pts = collectBoardingMapPoints([ride, walk], new Set(['mB']), () => 'B');
    expect(pts.map((p) => p.kind)).toEqual(['board', 'exit']);
    expect(pts[0].label).toBe('2. vůz'); // cíl u E5 → vůz 2
    expect(haversineKm(pts[0].at, vysocanska)).toBeLessThan(0.15);
    expect(haversineKm(pts[1].at, exitE5)).toBeLessThan(0.02);
  });

  it('collectBoardingMapPoints: bez metra prázdné', () => {
    expect(collectBoardingMapPoints([], new Set(['mB']), () => 'B')).toEqual([]);
  });
});

describe('bezbariérový výstup z metra', () => {
  // Appka nabízí filtr „jen bezbariérové trasy", ale u výstupu radila eskalátor.
  // Data teď nesou i variantu bez schodů; existuje jen u 27 % výstupů (192 ze 724),
  // takže druhá polovina featury je umět říct, že to nejde.
  const andelKolej = { lat: 50.070026, lng: 14.40367 };
  const prijezdOd = { lat: 50.06, lng: 14.40 };
  /** Výstup E1 (se schody) je blíž než jediný bezbariérový E6. */
  const uSchodoveho = { lat: 50.06875, lng: 14.40336 };

  it('bez zapnutého filtru se nic nemění a stepFree je null', () => {
    const h = metroBoardingHint(andelKolej, prijezdOd, uSchodoveho)!;
    expect(h).not.toBeNull();
    expect(h.stepFree).toBeNull();
  });

  it('se zapnutým filtrem vybere bezbariérový výstup, i když je dál', () => {
    const bez = metroBoardingHint(andelKolej, prijezdOd, uSchodoveho, undefined, { bezSchodu: true })!;
    const beznou = metroBoardingHint(andelKolej, prijezdOd, uSchodoveho)!;
    expect(bez.stepFree).toBe('ano');
    expect(bez.exitLabel).not.toBe(beznou.exitLabel);
    // A hlavně: v popsané cestě nesmí být schod ani eskalátor.
    expect(bez.steps.some((s) => s.mode === 'stairs' || s.mode === 'escalator')).toBe(false);
    expect(beznou.steps.some((s) => s.mode === 'stairs' || s.mode === 'escalator')).toBe(true);
  });

  it('kde bezbariérový výstup není, přizná to místo mlčení', () => {
    // Českomoravská, kolej 1: žádný ze 3 výstupů nemá cestu bez schodů.
    const kolej = { lat: 50.106219, lng: 14.491707 };
    const h = metroBoardingHint(kolej, { lat: 50.1, lng: 14.49 }, { lat: 50.10658, lng: 14.49296 }, undefined, {
      bezSchodu: true,
    })!;
    expect(h).not.toBeNull();
    expect(h.stepFree).toBe('neni');
    // Rada se nezamlčí - pořád popisuje běžnou cestu, jen je označená.
    expect(h.steps.length).toBeGreaterThan(0);
  });
});
