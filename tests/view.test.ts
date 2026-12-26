import { describe, expect, it } from 'vitest';
import { plan } from '../src/core/search';
import { fareText, toView, type LegView, type RideView } from '../src/core/view';
import { accessStops } from '../src/core/walking';
import { at, mini, PLACES } from './helpers';

const FARES: Array<[number, number | null]> = [[39, 30], [50, 90]];

const ride = (minutes: number, zone: string, line = '1'): RideView =>
  ({ kind: 'ride', line, dep: 0, arr: minutes * 60, stops: [{ zone }, { zone }] }) as unknown as RideView;

describe('jízdné', () => {
  it('po Praze podle doby jízdy', () => {
    expect(fareText(FARES, [ride(20, 'P')])).toBe('39 Kč (30 min)');
    expect(fareText(FARES, [ride(45, 'P,0')])).toBe('50 Kč (90 min)');
    expect(fareText(FARES, [ride(120, 'B')])).toBe('celodenní jízdenka');
  });

  it('za Prahu podle pásem a letištní expres zvlášť', () => {
    expect(fareText(FARES, [ride(50, 'P'), ride(10, '2')])).toBe('podle pásem (až 2.)');
    expect(fareText(FARES, [ride(30, 'P', 'AE')])).toBe('AE má vlastní jízdné');
    expect(fareText(FARES, [] as LegView[])).toBeNull();
  });
});

describe('toView', () => {
  it('přeloží spojení do jmen, časů a zastávek', () => {
    const tt = mini();
    const walk = { speed: 1.3, maxMeters: 400 };
    const [j] = plan(tt, {
      access: accessStops(tt, PLACES.alfa, walk, null),
      egress: accessStops(tt, PLACES.delta, walk, null),
      time: at(3, 27, 7, 58),
      mode: 'dep',
      slackSec: 60,
    });
    const view = toView(tt, j, { ...PLACES.alfa, name: 'Doma' }, { ...PLACES.delta, name: 'Práce' });
    const leg = view.legs.find((l): l is RideView => l.kind === 'ride')!;
    expect(leg.line).toBe('1');
    expect(leg.headsign).toBe('Delta');
    expect(leg.stops.map((s) => s.name)).toEqual(['Alfa', 'Beta', 'Gama', 'Delta']);
    expect(leg.stops[1].request).toBe(true);
    expect(view.legs[0].kind === 'walk' && view.legs[0].from.name).toBe('Doma');
    expect(view.fare).toBe('39 Kč (30 min)');
  });
});
