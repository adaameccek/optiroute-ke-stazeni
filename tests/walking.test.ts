import { describe, expect, it } from 'vitest';
import { accessStops, stopsWithin } from '../src/core/walking';
import { mini, PLACES } from './helpers';

const tt = mini();

describe('chůze k zastávkám', () => {
  it('nejbližší zastávka je první a čas odpovídá rychlosti', () => {
    const list = accessStops(tt, PLACES.alfa, { speed: 1.3, maxMeters: 800 }, null);
    expect(tt.stops[list[0].stop].name).toBe('Alfa');
    expect(list.every((a, i) => i === 0 || list[i - 1].sec <= a.sec)).toBe(true);
    expect(list[list.length - 1].sec).toBeGreaterThan(list[0].sec);
  });

  it('vybraná zastávka nabízí všechna svá nástupiště bez chůze', () => {
    const gama = tt.stops.find((s) => s.name === 'Gama')!;
    const place = { name: 'Gama', lat: gama.lat, lng: gama.lng, node: gama.node };
    const list = accessStops(tt, place, { speed: 1.3, maxMeters: 500 }, null);
    expect(list.filter((a) => a.meters === 0).map((a) => tt.stops[a.stop].platform).sort()).toEqual(['A', 'B']);
  });

  it('vzdálená zastávka jiného jména ve stejném uzlu není zadarmo', () => {
    const net = mini();
    const gama = net.stops.find((s) => s.name === 'Gama')!;
    const far = net.stops.findIndex((s) => s.name === 'Epsilon');
    net.stops[far].node = gama.node;
    const place = { name: 'Gama', lat: gama.lat, lng: gama.lng, node: gama.node };
    const hit = accessStops(net, place, { speed: 1.3, maxMeters: 2000 }, null).find((a) => a.stop === far)!;
    expect(hit.sec).toBeGreaterThan(600);
  });

  it('na samotě se dosah rozšíří, aby bylo z čeho vybírat', () => {
    const list = accessStops(tt, { lat: 50.08, lng: 14.39 }, { speed: 1.3, maxMeters: 300 }, null);
    expect(list.length).toBeGreaterThan(0);
  });

  it('stopsWithin bere vzdušnou čáru', () => {
    expect(stopsWithin(tt, PLACES.alfa, 100)).toHaveLength(1);
  });
});
