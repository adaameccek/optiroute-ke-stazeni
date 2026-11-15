/**
 * Zapojení vody do plánovače a do pole pro zóny.
 *
 * Testuje se nad SKUTEČNOU Vltavou (`src/data/water.json`) a na skutečných
 * pražských souřadnicích u Podolí, kde je protější břeh vzdušnou čarou 428 m,
 * ale pěšky 1231 m (naměřeno přes OSRM). Přesně tohle appka dřív nabízela
 * jako „pár minut chůze na zastávku".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { buildExpectedField, expectedPtMinutes, findJourney, findJourneys } from '../src/core/transit';
import { msFromPragueLocal } from '../src/core/time';
import { nastavVodu, water } from '../src/core/water';
import type { TransitLine, TransitNetwork } from '../src/core/types';
import syrovaVoda from '../src/data/water.json';

/** Stojím na náplavce v Podolí, na východním břehu. */
const JA = { lat: 50.053, lng: 14.418 };
/** Zastávka PŘÍMO NAPROTI přes Vltavu: 428 m vzdušně, 1231 m pěšky. */
const NAPROTI = { lat: 50.053, lng: 14.412 };
/** Konečná dál na západ, ať je kam jet. */
const KONECNA = { lat: 50.05, lng: 14.4 };

const linka: TransitLine = {
  id: 'l1', name: '3', vehicle: 'tram', color: '#c00',
  stopIds: ['NAPROTI', 'KONECNA'], headwayMin: 5, firstDep: '05:00', lastDep: '23:00',
  speedKmh: 20, dwellMin: 0.3, costFlat: 30, emissionsPerKm: 30, comfort: 3, accessible: true, bidirectional: true,
};

const sit: TransitNetwork = {
  stops: [
    { id: 'NAPROTI', name: 'Za řekou', ...NAPROTI },
    { id: 'KONECNA', name: 'Konečná', ...KONECNA },
  ],
  lines: [linka],
  // 600 m: protější břeh je vzdušně v dosahu (428 m), přes most ne (1062 m).
  maxAccessKm: 0.6,
  transferMin: 3,
  source: 'manual',
};

const parametry = { accessSpeedKmh: 4.8, accessCircuity: 1.25, walkSpeedKmh: 4.8, walkCircuity: 1.25 };
const kdy = msFromPragueLocal(2026, 8, 18, 9, 0);

afterEach(() => nastavVodu(null));

describe('přístupová chůze přes Vltavu', () => {
  it('bez dat o vodě appka pošle člověka přes řeku (stav, který se opravuje)', () => {
    nastavVodu(null);
    const cesta = findJourney(JA, KONECNA, kdy, sit, parametry);
    expect(cesta).not.toBeNull();
    // Nástup na protějším břehu, došlo se tam „428 m".
    expect(cesta!.legs.some((l) => l.kind === 'access')).toBe(true);
  });

  it('s daty o vodě přestane být zastávka za řekou v dosahu', () => {
    nastavVodu(water(syrovaVoda as never));
    // 1062 m přes Dvorecký most je nad limitem 600 m, takže nástup není kde.
    expect(findJourney(JA, KONECNA, kdy, sit, parametry)).toBeNull();
  });

  it('zastávka na TÉMŽE břehu zůstane v dosahu i s vodou', () => {
    nastavVodu(water(syrovaVoda as never));
    const naMemBrehu: TransitNetwork = {
      ...sit,
      stops: [
        { id: 'NAPROTI', name: 'U mě na břehu', lat: 50.0495, lng: 14.4185 }, // ~390 m po břehu
        { id: 'KONECNA', name: 'Konečná', ...KONECNA },
      ],
    };
    expect(findJourney(JA, KONECNA, kdy, naMemBrehu, parametry)).not.toBeNull();
  });
});

describe('pěší přestup přes Vltavu (plánovač i zóny)', () => {
  // Dvě zastávky 300 m od sebe, ale každá na jiném břehu. Vzdušně je to pod
  // prahem pěšího přestupu, pěšky přes most ne.
  const A = { lat: 50.053, lng: 14.4165 };
  const B = { lat: 50.053, lng: 14.4123 };
  const dvaBrehy: TransitNetwork = {
    stops: [
      { id: 'A', name: 'Východní břeh', ...A },
      { id: 'B', name: 'Západní břeh', ...B },
      { id: 'C', name: 'Cíl na západě', ...KONECNA },
    ],
    lines: [
      { ...linka, id: 'lz', name: 'Z', stopIds: ['B', 'C'] },
      { ...linka, id: 'lv', name: 'V', stopIds: ['A', 'A'] },
    ],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };

  it('zóny: z východního břehu se nedá přestoupit pěšky na západní', () => {
    const bezVody = buildExpectedField(KONECNA, dvaBrehy, 4.8, 1.25)!;
    const iA = 0;
    const bezMinut = bezVody.minutesFromStop[iA];

    nastavVodu(water(syrovaVoda as never));
    const sVodou = buildExpectedField(KONECNA, dvaBrehy, 4.8, 1.25)!;
    // Přes vodu je to nutně delší; kdyby se filtr nezapojil, vyšlo by totéž.
    expect(sVodou.minutesFromStop[iA]).toBeGreaterThan(bezMinut);
  });
});

describe('výstupní chůze a základ pole', () => {
  // Jedu tramvají po západním břehu, ale cíl mám na východním.
  const NASTUP = { lat: 50.05, lng: 14.404 };
  const VYSTUP = { lat: 50.053, lng: 14.412 }; // západní břeh
  const CIL_ZA_REKOU = { lat: 50.053, lng: 14.418 }; // východní břeh, 428 m vzdušně

  const sitZapad: TransitNetwork = {
    stops: [
      { id: 'N', name: 'Nástup', ...NASTUP },
      { id: 'V', name: 'Výstup', ...VYSTUP },
    ],
    lines: [{ ...linka, id: 'lw', name: 'W', stopIds: ['N', 'V'] }],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };

  it('výstupní chůze přes řeku se prodlouží, ne že se přejde po vodě', () => {
    nastavVodu(null);
    const bez = findJourney(NASTUP, CIL_ZA_REKOU, kdy, sitZapad, parametry);
    expect(bez).not.toBeNull();

    nastavVodu(water(syrovaVoda as never));
    const s = findJourney(NASTUP, CIL_ZA_REKOU, kdy, sitZapad, parametry);
    expect(s).not.toBeNull();
    // Objížďka přes Dvorecký most: z 428 m na ~1062 m, tedy o víc než 5 minut.
    expect(s!.arriveMs - s!.departMs).toBeGreaterThan(bez!.arriveMs - bez!.departMs + 5 * 60_000);
  });

  it('základ pole zón: dojít pěšky k cíli za řekou je dražší než vzdušně', () => {
    // Jediná zastávka, a linka z ní vede pryč od cíle - hodnota pole je tedy
    // dána čistou chůzí ze zastávky do cíle, tedy základním členem.
    const jednaZastavka: TransitNetwork = {
      stops: [
        { id: 'Z', name: 'Za řekou', ...VYSTUP },
        { id: 'D', name: 'Daleko', lat: 50.02, lng: 14.36 },
      ],
      lines: [{ ...linka, id: 'ld', name: 'D', stopIds: ['Z', 'D'] }],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };

    nastavVodu(null);
    const bez = buildExpectedField(CIL_ZA_REKOU, jednaZastavka, 4.8, 1.25)!;
    nastavVodu(water(syrovaVoda as never));
    const s = buildExpectedField(CIL_ZA_REKOU, jednaZastavka, 4.8, 1.25)!;
    expect(s.minutesFromStop[0]).toBeGreaterThan(bez.minutesFromStop[0] + 5);
  });
});

describe('alternativy a buňky mapy zón', () => {
  const NASTUP = { lat: 50.05, lng: 14.404 };
  const VYSTUP = { lat: 50.053, lng: 14.412 };
  const CIL_ZA_REKOU = { lat: 50.053, lng: 14.418 };

  const sitZapad: TransitNetwork = {
    stops: [
      { id: 'N', name: 'Nástup', ...NASTUP },
      { id: 'V', name: 'Výstup', ...VYSTUP },
    ],
    lines: [{ ...linka, id: 'lw2', name: 'W', stopIds: ['N', 'V'] }],
    maxAccessKm: 1.2,
    transferMin: 3,
    source: 'manual',
  };

  it('findJourneys (varianty „míň chůze" a spol.) počítá s vodou taky', () => {
    nastavVodu(null);
    const bez = findJourneys(NASTUP, CIL_ZA_REKOU, kdy, sitZapad, parametry);
    expect(bez.length).toBeGreaterThan(0);
    const bezNej = Math.min(...bez.map((j) => j.arriveMs - j.departMs));

    nastavVodu(water(syrovaVoda as never));
    const s = findJourneys(NASTUP, CIL_ZA_REKOU, kdy, sitZapad, parametry);
    expect(s.length).toBeGreaterThan(0);
    const sNej = Math.min(...s.map((j) => j.arriveMs - j.departMs));
    // Kdyby alternativy vodu ignorovaly, nabídly by rychlejší cestu než hlavní
    // hledání - a uživatel by si vybral tu, která ho pošle přes řeku.
    expect(sNej).toBeGreaterThan(bezNej + 5 * 60_000);
  });

  it('buňka mapy zón za řekou nemá zastávku v dosahu', () => {
    nastavVodu(null);
    const pole = buildExpectedField(NASTUP, sitZapad, 4.8, 1.25)!;
    // Buňka na východním břehu, 428 m vzdušně od zastávky V na břehu západním.
    const bez = expectedPtMinutes(CIL_ZA_REKOU, pole, 4.8, 1.25, 0.6);
    expect(bez.stopIndex).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(bez.minutes)).toBe(true);

    nastavVodu(water(syrovaVoda as never));
    const poleSVodou = buildExpectedField(NASTUP, sitZapad, 4.8, 1.25)!;
    const s = expectedPtMinutes(CIL_ZA_REKOU, poleSVodou, 4.8, 1.25, 0.6);
    // Přes most je to 1062 m, tedy nad limitem 600 m: žádná spádová zastávka.
    expect(s.stopIndex).toBe(-1);
  });
});

describe('přístup u alternativ', () => {
  it('findJourneys nesmí nabídnout nástup za řekou, když ho hlavní hledání zamítlo', () => {
    // Jinak by se v seznamu objevila varianta „míň chůze", která posílá přes
    // vodu, a uživatel by si ji logicky vybral jako nejrychlejší.
    nastavVodu(null);
    expect(findJourneys(JA, KONECNA, kdy, sit, parametry).length).toBeGreaterThan(0);
    nastavVodu(water(syrovaVoda as never));
    expect(findJourneys(JA, KONECNA, kdy, sit, parametry)).toEqual([]);
  });
});
