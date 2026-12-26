import { describe, expect, it } from 'vitest';
import { latestDepartures } from '../src/core/raptor';
import { daysFor, dominates, plan, rideLegs, tagJourneys, type PlanInput } from '../src/core/search';
import { accessStops } from '../src/core/walking';
import { clock } from '../src/ui/format';
import { at, mini, PLACES } from './helpers';

const tt = mini();
const walk = { speed: 1.3, maxMeters: 400 };
const access = (p: { lat: number; lng: number }) => accessStops(tt, p, walk, null);

function search(from: keyof typeof PLACES, to: keyof typeof PLACES, input: Partial<PlanInput> & { time: number }) {
  return plan(tt, {
    access: access(PLACES[from]),
    egress: access(PLACES[to]),
    mode: 'dep',
    slackSec: 60,
    ...input,
  });
}

const lines = (j: ReturnType<typeof search>[number]): string[] =>
  rideLegs(j).map((l) => tt.routes[tt.patterns[l.pattern].route].name);

describe('jízdní řád', () => {
  it('čas spoje je pražský nástěnný čas, i v den změny času', () => {
    for (const [month, day] of [[3, 27], [3, 29], [3, 30]]) {
      const [j] = search('alfa', 'delta', { time: at(month, day, 5, 50) });
      expect(clock(rideLegs(j)[0].dep)).toBe('06:00');
    }
  });

  it('mimo rozsah dat nic nevrací', () => {
    expect(daysFor(tt, at(6, 1, 12))).toEqual([]);
    expect(search('alfa', 'delta', { time: at(6, 1, 12) })).toEqual([]);
  });
});

describe('plan', () => {
  it('vrací nejbližší spoj a počítá příjezd podle řádu', () => {
    const [first] = search('alfa', 'delta', { time: at(3, 27, 7, 58) });
    expect(lines(first)).toEqual(['1']);
    expect(clock(rideLegs(first)[0].dep)).toBe('08:00');
    expect(clock(rideLegs(first)[0].arr)).toBe('08:09');
    expect(first.tags).toContain('nejdřív v cíli');
  });

  it('seznam jde po odjezdech a žádné spojení není zbytečné', () => {
    const list = search('alfa', 'delta', { time: at(3, 27, 7, 58) });
    expect(list).toHaveLength(5);
    expect(list.map((j) => clock(rideLegs(j)[0].dep))).toEqual(['08:00', '08:10', '08:20', '08:30', '08:40']);
  });

  it('přestup mezi nástupišti stejné zastávky porazí pomalý přímý autobus', () => {
    const [first] = search('alfa', 'zeta', { time: at(3, 27, 7, 58) });
    expect(lines(first)).toEqual(['1', '2']);
    expect(clock(first.arrive - 0)).toBe('08:23');
  });

  it('rezerva na přestup se dodržuje', () => {
    const [first] = search('alfa', 'zeta', { time: at(3, 27, 7, 58), slackSec: 600 });
    const rides = rideLegs(first);
    if (rides.length > 1) expect(rides[1].dep - rides[0].arr).toBeGreaterThanOrEqual(600);
  });

  it('mezi nástupišti metra se rezerva na přestup nepřidává', () => {
    const net = mini();
    const input = {
      access: accessStops(net, PLACES.alfa, walk, null),
      egress: accessStops(net, PLACES.zeta, walk, null),
      time: at(3, 27, 7, 58),
      mode: 'dep' as const,
      slackSec: 600,
    };
    const strict = plan(net, input)[0];
    for (const s of net.stops) if (s.name === 'Gama') s.metro = true;
    expect(plan(net, input)[0].arrive).toBeLessThan(strict.arrive);
  });

  it('o víkendu a o Velkém pátku jede tramvaj po 20 minutách', () => {
    for (const day of [at(3, 28, 7, 58), at(4, 3, 7, 58)]) {
      const list = search('alfa', 'delta', { time: day });
      expect(list.slice(0, 3).map((j) => clock(rideLegs(j)[0].dep))).toEqual(['08:00', '08:20', '08:40']);
    }
  });

  it('po půlnoci najde noční spoj z předchozího provozního dne', () => {
    const [first] = search('alfa', 'delta', { time: at(3, 28, 0, 5) });
    expect(lines(first)).toEqual(['91']);
    expect(clock(rideLegs(first)[0].dep)).toBe('00:30');
  });

  it('příjezd do: poslední spojení, které to ještě stihne, je na konci', () => {
    const list = search('alfa', 'delta', { time: at(3, 27, 8, 30), mode: 'arr' });
    expect(list.every((j) => j.arrive <= at(3, 27, 8, 30))).toBe(true);
    expect(clock(rideLegs(list[list.length - 1])[0].dep)).toBe('08:20');
  });

  it('zakázaný druh dopravy se nepoužije', () => {
    const [first] = search('alfa', 'zeta', { time: at(3, 27, 7, 58), banned: ['tram'] });
    expect(lines(first)).toEqual(['100']);
  });
});

describe('latestDepartures (kam ještě jde dojít)', () => {
  it('pro každou zastávku vrátí poslední stihnutelný odjezd', () => {
    const arrive = at(3, 27, 8, 30);
    const found = latestDepartures(tt, arrive, access(PLACES.delta), {
      slackSec: 60,
      maxRides: 5,
      banned: new Set(),
      wheelchair: false,
      days: daysFor(tt, arrive),
    });
    const beta = tt.stops.findIndex((s) => s.name === 'Beta');
    expect(clock(found.get(beta)!.dep)).toBe('08:23');
    expect(found.get(beta)!.rides).toBe(1);
  });
});

describe('štítek u „Příjezd do“', () => {
  const j = (depart: number, arrive: number) => ({ depart, arrive, rides: 1, walkSec: 0, tags: [] as string[] });

  it('dostane ho nejpozdější odchod, který to ještě stihne', () => {
    const list = tagJourneys([j(300, 700), j(200, 500), j(100, 400)], 600);
    expect(list.map((x) => x.tags.includes('vyrazíš nejpozději'))).toEqual([false, true, false]);
    expect(list.some((x) => x.tags.includes('nejdřív v cíli'))).toBe(false);
  });
});

describe('šum ve výsledcích', () => {
  const j = (depart: number, arrive: number, rides: number) =>
    ({ depart, arrive, rides, walkSec: 300, waitSec: 0, key: '', legs: [], tags: [] });

  it('pozdější odchod s méně přestupy vytlačí krkolomný spoj, i když dorazí o minutu později', () => {
    expect(dominates(j(1100, 3660, 2), j(440, 3600, 3))).toBe(true);
    expect(dominates(j(1100, 3660, 3), j(440, 3600, 3))).toBe(false);
    expect(dominates(j(700, 3660, 2), j(440, 3600, 3))).toBe(false);
  });
});
