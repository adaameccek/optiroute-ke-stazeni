import { describe, expect, it } from 'vitest';
import { matchLandmark, metroHint, surfaceExitHint, type MetroData, type PlatformLandmark } from '../src/core/boarding';

// Nástupiště míří na východ: vůz 1 je na západě, vůz 5 na východě.
const data: MetroData = {
  stations: [
    {
      station: 'Zkušební',
      stationId: 'U1S1',
      carCount: 5,
      tracks: [
        {
          platformId: 'U1Z101P',
          platformCode: '1',
          cars: [1, 2, 3, 4, 5],
          areas: [1, 2, 3, 4, 5].map((car) => ({ car, lat: 50.08, lng: 14.4 + car * 0.0002 })),
          exits: [
            { exit: 'E1', signpost: 'E1 Západ', car: 1, sec: 90, lat: 50.08, lng: 14.399 },
            { exit: 'E2', signpost: 'E2 Východ', car: 5, sec: 120, lat: 50.08, lng: 14.404, stepFree: { car: 3, sec: 200 } },
          ],
          transfers: [{ platformId: 'U1Z201P', car: 2, sec: 100 }],
        },
      ],
    },
  ],
};
const from = { lat: 50.08, lng: 14.39 };
const alight = { lat: 50.08, lng: 14.4006 };
const base = { alightId: 'U1Z101P', alight, from };

describe('metroHint', () => {
  it('vybere vůz u výstupu, který je nejblíž cíli', () => {
    const hint = metroHint(data, { ...base, target: { lat: 50.08, lng: 14.41 } })!;
    expect([hint.car, hint.carOf, hint.position, hint.exitLabel]).toEqual([5, 5, 'front', 'E2 Východ']);
    expect(metroHint(data, { ...base, target: { lat: 50.08, lng: 14.39 } })!.position).toBe('rear');
  });

  it('při přestupu míří k druhé lince', () => {
    const hint = metroHint(data, { ...base, target: from, transfer: { platformId: 'U1Z201P', line: 'C' } })!;
    expect([hint.car, hint.targetKind, hint.exitLabel]).toEqual([2, 'transfer', 'C']);
  });

  it('bezbariérově bere vůz u cesty bez schodů', () => {
    const hint = metroHint(data, { ...base, target: { lat: 50.08, lng: 14.41 }, stepFree: true })!;
    expect([hint.car, hint.stepFree]).toEqual([3, 'ano']);
  });

  it('o neznámém nástupišti neradí', () => {
    expect(metroHint(data, { ...base, alightId: 'U9Z9P', target: from })).toBeNull();
  });
});

describe('matchLandmark (ruční orientace na peronu)', () => {
  const records: PlatformLandmark[] = [
    { id: 'a', line: 'B', station: 'Hloubětín', stationId: 'U135Z102P', targetType: 'exit', carNumber: 2, landmarkRef: 'mezi 4. a 5. sloupem' },
    { id: 'b', line: 'B', station: 'Hloubětín', stationId: [50.106603, 14.53641], targetType: 'transfer', carNumber: 1, landmarkRef: 'u tabule' },
  ];
  const at = { lat: 50.106603, lng: 14.53641 };

  it('páruje přes stop_id nástupiště, vůz a druh cíle, nebo přes souřadnice', () => {
    expect(matchLandmark(records, 'U135Z102P', at, 2, 'exit')?.id).toBe('a');
    expect(matchLandmark(records, 'U135Z102P', at, 3, 'exit')).toBeNull();
    expect(matchLandmark(records, 'neznámá', at, 1, 'transfer')?.id).toBe('b');
    expect(matchLandmark(records, 'neznámá', { lat: 50.2, lng: 14.6 }, 1, 'transfer')).toBeNull();
  });
});

describe('surfaceExitHint (tramvaj a autobus)', () => {
  const stop = { lat: 50.08, lng: 14.42 };
  const before = { lat: 50.08, lng: 14.4 };

  it('pokračování ve směru jízdy = vepředu, zpátky = vzadu, kolmo = je to jedno', () => {
    expect(surfaceExitHint(before, stop, { lat: 50.08, lng: 14.44 })).toBe('front');
    expect(surfaceExitHint(before, stop, before)).toBe('rear');
    expect(surfaceExitHint(before, stop, { lat: 50.1, lng: 14.42 })).toBeNull();
  });
});
