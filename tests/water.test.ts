/**
 * Voda v cestě pěšímu.
 *
 * Kromě jednotkových testů nad umělou řekou tu jsou i testy nad SKUTEČNÝMI
 * daty (`src/data/water.json`). Očekávané hodnoty nejsou vycucané: skutečné
 * pěší vzdálenosti jsou naměřené přes OSRM (routing.openstreetmap.de,
 * profil pěší) 18. 8. 2026 a jsou v komentářích u každého případu.
 */
import { describe, expect, it } from 'vitest';
import { haversineKm } from '../src/core/geo';
import { jeVodaVCeste, pesiKm, prusecikT, vodniUsekKm, water, type WaterData } from '../src/core/water';
import syrovaVoda from '../src/data/water.json';

/** Umělá řeka: dva svislé břehy na 14.400 a 14.402, jediný most na severu. */
const REKA: WaterData = {
  hladina: [
    [{ lat: 50.0, lng: 14.4 }, { lat: 50.1, lng: 14.4 }],
    [{ lat: 50.0, lng: 14.402 }, { lat: 50.1, lng: 14.402 }],
  ],
  prechody: [{ a: { lat: 50.09, lng: 14.399 }, b: { lat: 50.09, lng: 14.403 } }],
};

const zapad = { lat: 50.05, lng: 14.39 };
const vychod = { lat: 50.05, lng: 14.41 };
const zapad2 = { lat: 50.06, lng: 14.38 };

describe('prusecikT', () => {
  it('vrátí parametr průsečíku, jinak null', () => {
    const t = prusecikT({ lat: 0, lng: 0 }, { lat: 0, lng: 2 }, { lat: -1, lng: 1 }, { lat: 1, lng: 1 });
    expect(t).toBeCloseTo(0.5, 6);
    expect(prusecikT({ lat: 0, lng: 0 }, { lat: 1, lng: 1 }, { lat: 5, lng: 5 }, { lat: 6, lng: 6 })).toBeNull();
  });

  it('dotyk koncem se za průsečík nepovažuje', () => {
    // Zastávka přesně na břehu by jinak blokovala sama sebe.
    expect(prusecikT({ lat: 0, lng: 0 }, { lat: 0, lng: 2 }, { lat: 0, lng: 1 }, { lat: 2, lng: 1 })).toBeNull();
  });
});

describe('rozpoznání vody v cestě', () => {
  it('cesta přes obě břehové čáry je přes vodu', () => {
    expect(jeVodaVCeste(zapad, vychod, REKA)).toBe(true);
    expect(vodniUsekKm(zapad, vychod, REKA)).toBeGreaterThan(0.1);
  });

  it('cesta po jednom břehu vodu nepotká', () => {
    expect(jeVodaVCeste(zapad, zapad2, REKA)).toBe(false);
  });

  it('lichý počet průsečíků = jeden konec je ve vodě, tedy přechod', () => {
    // Břehová čára je uzavřený obrys, takže kdo ji přejde lichě-krát, skončil
    // na druhé straně. V PID takové zastávky existují: „Jiráskovo náměstí" na
    // Rašínově nábřeží leží v OSM 25 m uvnitř polygonu Vltavy. Dokud tenhle
    // případ platil za olíznutí břehu, chodilo se z ní přes řeku po vodě.
    const jenJeden: WaterData = { ...REKA, hladina: [REKA.hladina[0]] };
    expect(jeVodaVCeste(zapad, vychod, jenJeden)).toBe(true);
    expect(pesiKm(zapad, vychod, jenJeden)).toBeGreaterThan(haversineKm(zapad, vychod));
  });

  it('krátké olíznutí zákrutu (sudý počet) přechod není', () => {
    // Zastávka na náplavce nesmí obcházet přes most kvůli pár metrům.
    const zakrut: WaterData = {
      hladina: [[
        { lat: 50.0499, lng: 14.395 },
        { lat: 50.0501, lng: 14.4001 },
        { lat: 50.0499, lng: 14.405 },
      ]],
      prechody: REKA.prechody,
    };
    const a = { lat: 50.05, lng: 14.3995 };
    const b = { lat: 50.05, lng: 14.4008 };
    expect(vodniUsekKm(a, b, zakrut)).toBeLessThan(0.03);
    expect(jeVodaVCeste(a, b, zakrut)).toBe(false);
  });

  it('bez dat o vodě se nic neblokuje (appka bez souboru jede jako dřív)', () => {
    expect(jeVodaVCeste(zapad, vychod, null)).toBe(false);
    expect(pesiKm(zapad, vychod, null)).toBeCloseTo(haversineKm(zapad, vychod), 6);
  });
});

describe('pesiKm', () => {
  it('na tomtéž břehu vrací vzdušnou čáru', () => {
    expect(pesiKm(zapad, zapad2, REKA)).toBeCloseTo(haversineKm(zapad, zapad2), 6);
  });

  it('přes vodu vede po mostě, a to přes OBA jeho konce', () => {
    const m = REKA.prechody[0];
    const cekano = haversineKm(zapad, m.a) + haversineKm(m.a, m.b) + haversineKm(m.b, vychod);
    expect(pesiKm(zapad, vychod, REKA)).toBeCloseTo(cekano, 6);
    expect(pesiKm(zapad, vychod, REKA)).toBeGreaterThan(haversineKm(zapad, vychod));
  });

  it('na směru mostu nezáleží, bere se výhodnější konec', () => {
    const otoceny: WaterData = {
      ...REKA,
      prechody: [{ a: REKA.prechody[0].b, b: REKA.prechody[0].a }],
    };
    expect(pesiKm(zapad, vychod, otoceny)).toBeCloseTo(pesiKm(zapad, vychod, REKA), 6);
  });

  it('bez jediného přechodu je cesta nekonečná, ne jen delší', () => {
    expect(pesiKm(zapad, vychod, { ...REKA, prechody: [] })).toBe(Infinity);
  });
});

describe('skutečná Vltava (src/data/water.json)', () => {
  const voda = water(syrovaVoda as never);

  it('data drží pohromadě: břehy i pěší přechody', () => {
    expect(voda.hladina.length).toBeGreaterThan(10);
    expect(voda.hladina.reduce((s, r) => s + r.length, 0)).toBeGreaterThan(3000);
    // 21 fyzických přechodů přes Vltavu v Praze, 2 jsou čistě železniční
    // (Negrelliho viadukt, Holešovický most) a pěšky se po nich nesmí.
    expect(voda.prechody.length).toBeGreaterThanOrEqual(18);
    for (const p of voda.prechody) {
      expect(Number.isFinite(p.a.lat) && Number.isFinite(p.a.lng)).toBe(true);
      expect(Number.isFinite(p.b.lat) && Number.isFinite(p.b.lng)).toBe(true);
    }
  });

  // Přesně ty případy, kde appka dnes nabídne „pár minut chůze" na zastávku
  // za řekou. Skutečné hodnoty naměřené přes OSRM (pěší profil).
  const naproti: Array<[string, { lat: number; lng: number }, { lat: number; lng: number }, number]> = [
    ['Podbaba', { lat: 50.122, lng: 14.392 }, { lat: 50.122, lng: 14.4 }, 4127],
    ['Zlíchov', { lat: 50.044, lng: 14.406 }, { lat: 50.044, lng: 14.413 }, 1965],
    ['Podolí', { lat: 50.053, lng: 14.418 }, { lat: 50.053, lng: 14.412 }, 1231],
    ['Císařská louka', { lat: 50.064, lng: 14.416 }, { lat: 50.064, lng: 14.408 }, 1224],
  ];

  it.each(naproti)('%s: naproti přes vodu se pozná a odhad sedne řádově', (_jmeno, a, b, skutecneM) => {
    expect(jeVodaVCeste(a, b, voda)).toBe(true);
    const vzduchM = haversineKm(a, b) * 1000;
    const modelM = pesiKm(a, b, voda) * 1000;
    // Vzdušná čára podceňuje 2,9x až 7,2x; model se drží do 1,5x.
    expect(skutecneM / vzduchM).toBeGreaterThan(2);
    expect(skutecneM / modelM).toBeLessThan(1.5);
    expect(modelM).toBeGreaterThan(vzduchM * 1.5);
  });

  const poBrehu: Array<[string, { lat: number; lng: number }, { lat: number; lng: number }]> = [
    ['náplavka podél řeky', { lat: 50.074, lng: 14.4155 }, { lat: 50.07, lng: 14.417 }],
    ['Smíchov podél nábřeží', { lat: 50.07, lng: 14.408 }, { lat: 50.065, lng: 14.407 }],
    ['Malá Strana na Hradčany', { lat: 50.088, lng: 14.405 }, { lat: 50.09, lng: 14.399 }],
    ['Holešovice ve vnitrozemí', { lat: 50.101, lng: 14.44 }, { lat: 50.105, lng: 14.445 }],
  ];

  it.each(poBrehu)('%s: po jednom břehu se nic neobchází', (_jmeno, a, b) => {
    expect(jeVodaVCeste(a, b, voda)).toBe(false);
    expect(pesiKm(a, b, voda)).toBeCloseTo(haversineKm(a, b), 9);
  });
});

describe('bariéra a přechody musí pokrývat tutéž vodu', () => {
  const voda = water(syrovaVoda as never);

  // Dotaz na okolí osy Vltavy přitáhl do bariéry i celou Berounku, ale mosty
  // se hledaly jen nad Vltavou. Berounka tak byla bariéra bez jediného
  // přechodu a model posílal chodce na nejbližší vltavský most.
  const berounka: Array<[string, { lat: number; lng: number }, { lat: number; lng: number }, number]> = [
    ['Černošice -> Hr Kazín', { lat: 49.959621, lng: 14.323433 }, { lat: 49.951534, lng: 14.329123 }, 1053],
    ['Na Viničkách -> Radotínská lávka', { lat: 49.980045, lng: 14.352182 }, { lat: 49.979572, lng: 14.364195 }, 1332],
    ['Ametystová -> Radotínská lávka', { lat: 49.9882, lng: 14.3622169 }, { lat: 49.979572, lng: 14.364195 }, 1313],
  ];

  it.each(berounka)('%s: přes Berounku se chodí po jejích mostech, ne přes půl Prahy', (_j, a, b, skutecneM) => {
    const modelM = pesiKm(a, b, voda) * 1000;
    // Dřív to vycházelo na 5,4 až 11,1 km, tedy 4x až 10x delší než skutečnost.
    expect(modelM).toBeLessThan(skutecneM * 1.6);
    expect(modelM).toBeGreaterThan(haversineKm(a, b) * 1000 * 0.9);
  });

  it('žádný kus bariéry není dál než 6 km od pěšího přechodu', () => {
    // Tohle je kontrola, kterou má i generátor (scripts/build-water.mjs).
    // Kus vody bez přechodu v dosahu znamená, že model nemá kudy přejít.
    const konce = voda.prechody.flatMap((p) => [p.a, p.b]);
    let nejhorsi = 0;
    for (const kus of voda.hladina) {
      for (const bod of kus) {
        let nej = Infinity;
        for (const k of konce) {
          const d = haversineKm(bod, k);
          if (d < nej) nej = d;
        }
        if (nej > nejhorsi) nejhorsi = nej;
      }
    }
    expect(nejhorsi).toBeLessThan(6);
  });

  it('přechody pokrývají obě řeky, ne jen Vltavu', () => {
    // Berounka teče pod 49.995; bez jejích mostů by tu nebyl ani jeden.
    const naBerounce = voda.prechody.filter((p) => p.a.lat < 49.995 && p.a.lng < 14.4);
    expect(naBerounce.length).toBeGreaterThanOrEqual(3);
  });
});
