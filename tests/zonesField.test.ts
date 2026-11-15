/**
 * Očekávané pole pro zóny (buildExpectedField) je rezervně-omezená nejkratší
 * cesta k cíli: minimalizuj očekávaný čas při NEJVÝŠE MAX_BOARDINGS nástupech.
 * Tyto testy hlídají dvě vlastnosti, které skalární Bellman-Ford (jeden label
 * na zastávku) porušoval a tiše prošel:
 *   1) ŘÁDOVÁ NEZÁVISLOST - permutace pořadí linek v síti nesmí změnit pole
 *      (jinak import GTFS obarví stejnou síť pokaždé jinak).
 *   2) SHODA S ORAKLEM - pole se musí rovnat nezávislému 2D DP (stav = zastávka
 *      × počet nástupů). Skalární verze některé zastávky „nedojela" a spadla na
 *      čistě pěší odhad (např. 51 min pěšky místo 29 min přes přípoj + metro).
 */
import { describe, expect, it } from 'vitest';
import { buildExpectedField, buildRuns } from '../src/core/transit';
import { haversineKm } from '../src/core/geo';
import type { LatLng, TransitLine, TransitNetwork, TransitStop } from '../src/core/types';

const LAT = 50.08;
const CAP = 3; // = MAX_BOARDINGS
const WALK_TRANSFER_KM = 0.35;

function stop(id: string, lngMilli: number, latMilli = 0): TransitStop {
  return { id, name: id, lat: LAT + latMilli / 1000, lng: lngMilli / 1000 };
}
function line(id: string, stopIds: string[], over: Partial<TransitLine> = {}): TransitLine {
  return {
    id, name: id, shortName: id, vehicle: 'bus', color: '#000', stopIds,
    headwayMin: 10, firstDep: '00:00', lastDep: '23:59', speedKmh: 20, dwellMin: 0.2,
    costFlat: 30, emissionsPerKm: 60, comfort: 3, accessible: true, bidirectional: true, ...over,
  };
}

/**
 * Nezávislý orakl. Schválně jinou konstrukcí než implementace, ať to není
 * opsané: implementace veze počet nástupů v DP a přirážku přičítá při
 * relaxaci, orakl místo toho rozdělí stavy na „už jen pěšky" (W) a „ještě
 * někde nasednu" (T) a přirážku dá tam, kde na sebe dva nástupy navazují.
 *
 * Pravidlo je stejné jako v plánovači: přestupní přirážka se platí za každý
 * nástup kromě prvního, ať se mezi nimi šlo pěšky, nebo ne.
 */
function oracleField(net: TransitNetwork, dest: LatLng, cap: number): number[] {
  const runs = buildRuns(net);
  const stops = net.stops;
  const idxOf = new Map(stops.map((s, i) => [s.id, i]));
  const N = stops.length;
  const walkMinPerKm = (60 / 4.8) * 1.25;
  const expWait = (l: TransitLine): number => Math.max(1, l.headwayMin ?? 15) / 2;

  // Nejkratší PĚŠÍ čas mezi zastávkami (chůze nástup nepřidává).
  const chuze: number[][] = stops.map((_, i) => stops.map((_, j) => (i === j ? 0 : Infinity)));
  for (let i = 0; i < N; i++) {
    for (let j = 0; j < N; j++) {
      if (i === j) continue;
      const km = haversineKm(stops[i], stops[j]);
      if (km <= WALK_TRANSFER_KM) chuze[i][j] = km * walkMinPerKm;
    }
  }
  for (let k = 0; k < N; k++) {
    for (let i = 0; i < N; i++) {
      for (let j = 0; j < N; j++) {
        if (chuze[i][k] + chuze[k][j] < chuze[i][j]) chuze[i][j] = chuze[i][k] + chuze[k][j];
      }
    }
  }

  // W[i] = dojít k cíli bez jediného nástupu.
  const W = stops.map((_, i) => {
    let nej = Infinity;
    for (let j = 0; j < N; j++) {
      nej = Math.min(nej, chuze[i][j] + haversineKm(stops[j], dest) * walkMinPerKm);
    }
    return nej;
  });

  // T[i][b] = ze zastávky i ještě aspoň jednou nasednu, celkem nejvýš b nástupů.
  const T: number[][] = stops.map(() => new Array(cap + 1).fill(Infinity));
  for (let b = 1; b <= cap; b++) {
    // Nasednutí PŘÍMO na zastávce j.
    const zJ = new Array(N).fill(Infinity);
    for (const run of runs) {
      for (let i = 0; i < run.stops.length - 1; i++) {
        const fi = idxOf.get(run.stops[i].id);
        if (fi === undefined) continue;
        const w = expWait(run.line);
        for (let k = i + 1; k < run.stops.length; k++) {
          const ti = idxOf.get(run.stops[k].id);
          if (ti === undefined) continue;
          const ride = run.offsetsMin[k] - run.offsetsMin[i];
          // Po vystoupení buď dojdu, nebo znovu nasednu - a to je přestup.
          const dal = Math.min(W[ti], b >= 2 ? T[ti][b - 1] + net.transferMin : Infinity);
          zJ[fi] = Math.min(zJ[fi], w + ride + dal);
        }
      }
    }
    // K nástupní zastávce se smí dojít pěšky (bez přirážky, ta je u nástupu).
    for (let i = 0; i < N; i++) {
      let nej = Infinity;
      for (let j = 0; j < N; j++) nej = Math.min(nej, chuze[i][j] + zJ[j]);
      T[i][b] = nej;
    }
  }
  return stops.map((_, i) => Math.min(W[i], T[i][cap]));
}
/** Síť, kde zastávka Y dojede k cíli jen přes přípoj + řetěz metra (3 nástupy). */
function chainNet(lines?: TransitLine[]): { net: TransitNetwork; dest: LatLng } {
  const stops: TransitStop[] = [stop('S0', 0), stop('S15', 15), stop('S30', 30), stop('S45', 45), stop('Y', 45, 6)];
  const dest: LatLng = { lat: LAT, lng: 0 }; // u S0
  const ls: TransitLine[] = lines ?? [
    line('mA', ['S0', 'S15'], { speedKmh: 60, headwayMin: 4, dwellMin: 0.1 }),
    line('mB', ['S15', 'S30'], { speedKmh: 60, headwayMin: 4, dwellMin: 0.1 }),
    line('mC', ['S30', 'S45'], { speedKmh: 60, headwayMin: 4, dwellMin: 0.1 }),
    line('slow', ['S45', 'S0'], { speedKmh: 12, headwayMin: 30, dwellMin: 0.1 }),
    line('feed', ['Y', 'S45'], { speedKmh: 30, headwayMin: 8, dwellMin: 0.1 }),
  ];
  return { net: { stops, lines: ls, maxAccessKm: 3, transferMin: 3, source: 'manual' }, dest };
}

describe('buildExpectedField — rezervně-omezená cesta (zóny)', () => {
  it('shoduje se s nezávislým 2D orakem (žádné pře-prořezání stropem nástupů)', () => {
    const { net, dest } = chainNet();
    const field = buildExpectedField(dest, net, 4.8, 1.25)!;
    const oracle = oracleField(net, dest, CAP);
    for (let i = 0; i < net.stops.length; i++) {
      expect(Math.abs(field.minutesFromStop[i] - oracle[i])).toBeLessThan(1e-4);
    }
    // Konkrétně: Y MUSÍ najít MHD trasu, ne spadnout na čistě pěší odhad.
    // Práh se neváže na konkrétní minutu (ta se mění s modelem přestupů),
    // ale na to, o co je MHD lepší než chůze - to je smysl toho testu.
    const iY = net.stops.findIndex((s) => s.id === 'Y');
    const pesky = haversineKm(net.stops[iY], dest) * (60 / 4.8) * 1.25;
    expect(field.minutesFromStop[iY]).toBeLessThan(pesky - 10);
    expect(field.boardings[iY]).toBeGreaterThan(0);
  });

  it('permutace pořadí linek NEZMĚNÍ pole (řádová nezávislost)', () => {
    const base = chainNet().net.lines;
    const orderings: TransitLine[][] = [
      base,
      [...base].reverse(),
      [base[4], base[3], base[2], base[1], base[0]],
      [base[3], base[4], base[0], base[1], base[2]],
      [base[4], base[0], base[3], base[1], base[2]],
    ];
    const fields = orderings.map((ls) => {
      const { net, dest } = chainNet(ls);
      return buildExpectedField(dest, net, 4.8, 1.25)!.minutesFromStop;
    });
    // Zastávky se v poli indexují stejně (stops se nepermutují), takže porovnáme po indexech.
    for (let i = 0; i < fields[0].length; i++) {
      const vals = fields.map((f) => f[i]);
      const spread = Math.max(...vals) - Math.min(...vals);
      expect(spread).toBeLessThan(1e-6);
    }
  });

  it('žádná zastávka nepřekročí strop nástupů (≤ MAX_BOARDINGS)', () => {
    const { net, dest } = chainNet();
    const field = buildExpectedField(dest, net, 4.8, 1.25)!;
    expect(Math.max(...Array.from(field.boardings))).toBeLessThanOrEqual(CAP);
  });
});

describe('buildExpectedField - přestupní přirážka (parita s plánovačem)', () => {
  // Plánovač účtuje přirážku při každém nástupu kromě prvního, ať se mezi nimi
  // šlo pěšky, nebo ne. Pole pro zóny ji dřív lepilo jen na pěší hranu, takže
  // přestup na téže zastávce - v PID ten nejběžnější - vycházel zadarmo.
  const D = { lat: LAT, lng: 14.45 };
  const rychlik = (id: string, stopIds: string[]): TransitLine =>
    line(id, stopIds, { speedKmh: 25, dwellMin: 0.2, headwayMin: 10 });

  const minutyZX = (posunKm: number): number => {
    const dLat = posunKm / 111.32;
    const stops: TransitStop[] = [
      { id: 'X', name: 'X', lat: LAT, lng: 14.4 },
      { id: 'Y', name: 'Y', lat: LAT, lng: 14.42 },
      ...(posunKm > 0 ? [{ id: 'Y2', name: 'Y2', lat: LAT + dLat, lng: 14.42 }] : []),
      { id: 'D', name: 'D', lat: LAT, lng: 14.4495 },
    ];
    const net: TransitNetwork = {
      stops,
      lines: [rychlik('L1', ['X', 'Y']), rychlik('L2', [posunKm > 0 ? 'Y2' : 'Y', 'D'])],
      maxAccessKm: 1.2,
      transferMin: 3,
      source: 'manual',
    };
    return buildExpectedField(D, net, 4.8, 1.25)!.minutesFromStop[0];
  };

  it('přestup na téže zastávce není zadarmo', () => {
    const stejna = minutyZX(0);
    const sChuzi = minutyZX(0.1);
    // Obě varianty platí tutéž přirážku, takže je mezi nimi jen ta stovka metrů
    // chůze (~1,6 min). Dokud přirážku platila jen chůze, byl rozdíl ~4,6 min.
    expect(sChuzi - stejna).toBeGreaterThan(0.5);
    expect(sChuzi - stejna).toBeLessThan(2.5);
  });

  it('cesta bez přestupu přirážku neplatí', () => {
    const stops: TransitStop[] = [
      { id: 'X', name: 'X', lat: LAT, lng: 14.4 },
      { id: 'D', name: 'D', lat: LAT, lng: 14.4495 },
    ];
    const net: TransitNetwork = {
      stops, lines: [rychlik('L1', ['X', 'D'])], maxAccessKm: 1.2, transferMin: 3, source: 'manual',
    };
    const field = buildExpectedField(D, net, 4.8, 1.25)!;
    // Jen čekání + jízda + došlápnutí k cíli; kdyby se přirážka účtovala i za
    // první nástup, bylo by to o tři minuty víc.
    const jizdaKm = haversineKm(stops[0], stops[1]) * 1.15;
    const cekano = 10 / 2 + (jizdaKm / 25) * 60 + 0.2;
    expect(field.minutesFromStop[0]).toBeLessThan(cekano + 1.5);
  });
});
