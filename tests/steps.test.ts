import { describe, expect, it } from 'vitest';
// @ts-expect-error Edge funkce je prostý JavaScript bez typů.
import { compactVehicles } from '../api/golemio.js';
import { haversineKm } from '../src/core/geo';
import { appliedDelay, buildLive, type BoardRow, type VehicleRow } from '../src/core/livetrips';
import { plan, rideLegs, type Journey, type PlanInput } from '../src/core/search';
import { backupFrom, forwardOnly, stepJourneys, stepsOf, walkMeters, type StepsInput } from '../src/core/steps';
import { accessStops } from '../src/core/walking';
import { clock } from '../src/ui/format';
import { at, mini, PLACES } from './helpers';

const tt = mini();
const near = (p: { lat: number; lng: number }) => accessStops(tt, p, { speed: 1.3, maxMeters: 400 }, null);
const wide = (p: { lat: number; lng: number }) => accessStops(tt, p, { speed: 1.3, maxMeters: 4000 }, null, 600);
const stopName = (i: number): string => tt.stops[i].name;
const options = { slackSec: 60, maxRides: 5, banned: new Set<never>(), wheelchair: false, days: [] as number[] };

function search(input: Partial<PlanInput> & { time: number }): Journey[] {
  return plan(tt, { access: near(PLACES.alfa), egress: near(PLACES.delta), mode: 'dep', slackSec: 60, ...input });
}

describe('víc kroků', () => {
  const fastest = search({ time: at(3, 27, 7, 45) })[0];
  const input: StepsInput = {
    access: wide(PLACES.alfa),
    egress: wide(PLACES.delta),
    origin: PLACES.alfa,
    dest: PLACES.delta,
    earliest: at(3, 27, 7, 45),
    // Deset minut navíc za kroky: v 7:45 vyrazit a být v cíli nejpozději 8:09.
    deadline: fastest.arrive + 600,
    baseline: { meters: walkMeters(tt, fastest), arrive: fastest.arrive, rides: fastest.rides },
  };
  const day = { ...options, days: [tt.days.indexOf('20260327')] };

  it('pošle dál pěšky na zastávku, kde se ten samý spoj ještě chytne', () => {
    // U cíle tentokrát nic na dojití není, takže zbývá jen začátek cesty.
    const [j] = stepJourneys(tt, { ...input, egress: near(PLACES.delta).filter((e) => e.meters < 100) }, day);
    expect(stopName(rideLegs(j)[0].fromStop)).toBe('Beta');
    expect(j.arrive).toBe(input.deadline);
    expect(walkMeters(tt, j)).toBeGreaterThan(800);
    expect(j.depart).toBeGreaterThanOrEqual(input.earliest);
    expect(stepsOf(walkMeters(tt, j))).toBeGreaterThan(1000);
  });

  it('umí i vystoupit dřív a zbytek dojít', () => {
    const [j] = stepJourneys(tt, { ...input, access: near(PLACES.alfa) }, day);
    const rides = rideLegs(j);
    expect(stopName(rides[rides.length - 1].toStop)).toBe('Gama');
    expect(j.arrive).toBeLessThanOrEqual(input.deadline);
  });

  it('ani s velkou rezervou neposílá jízdou pryč od cíle', () => {
    for (const j of stepJourneys(tt, { ...input, deadline: fastest.arrive + 2400 }, day)) {
      const ride = rideLegs(j);
      const km = (stop: number): number => haversineKm(tt.stops[stop], PLACES.delta);
      expect(km(ride[ride.length - 1].toStop)).toBeLessThan(km(ride[0].fromStop));
    }
  });

  it('když dřív vyrazit nejde, nic nenavrhuje', () => {
    expect(stepJourneys(tt, { ...input, earliest: fastest.depart, deadline: fastest.arrive }, day)).toEqual([]);
  });

  it('neposílá na zastávku v opačném směru', () => {
    const gama = tt.stops[tt.stops.findIndex((s) => s.name === 'Gama')];
    const kept = forwardOnly(tt, wide(gama), gama, PLACES.delta).map((a) => stopName(a.stop));
    expect(kept).toContain('Delta');
    expect(kept).not.toContain('Alfa');
    expect(kept).not.toContain('Beta');
  });

  it('řekne, co jede, když navržený spoj ujede', () => {
    const [j] = stepJourneys(tt, input, day);
    const backup = backupFrom(tt, j, near(PLACES.delta), day)!;
    expect(backup.dep).toBeGreaterThan(rideLegs(j)[0].dep);
    expect(backup.arrive).toBeGreaterThan(j.arrive);
  });
});

describe('živá zpoždění v hledání', () => {
  const start = at(3, 27, 8, 0);
  const vehicle = (delay: number | null, canceled = 0): VehicleRow =>
    ['1', start, delay, canceled, 50.08, 14.41, start + 60, 'U2Z1P', 'on_track', 'Delta'];

  it('spoj se posune o zpoždění, které vůz hlásí', () => {
    const { overlay, trips } = buildLive(tt, [vehicle(300)], []);
    expect([...trips.values()]).toMatchObject([{ delay: 300, lat: 50.08 }]);
    const [first] = search({ time: at(3, 27, 7, 58), live: overlay });
    expect(clock(rideLegs(first)[0].dep)).toBe('08:05');
    expect(rideLegs(first)[0].delay).toBe(300);
  });

  it('díky zpoždění jde stihnout i spoj, který by podle řádu ujel', () => {
    const { overlay } = buildLive(tt, [vehicle(300)], []);
    const [first] = search({ time: at(3, 27, 8, 2), live: overlay });
    expect(clock(rideLegs(first)[0].dep)).toBe('08:05');
    expect(clock(rideLegs(search({ time: at(3, 27, 8, 2) })[0])[0].dep)).toBe('08:10');
  });

  it('zrušený spoj se vůbec nenabídne', () => {
    const board: BoardRow = { stopId: 'U1Z1P', line: '1', scheduled: start, delaySec: null, canceled: true };
    const { overlay } = buildLive(tt, [], [board]);
    expect(clock(rideLegs(search({ time: at(3, 27, 7, 58), live: overlay })[0])[0].dep)).toBe('08:10');
  });

  it('vůz na trase mimo tuhle variantu se nepřiřadí', () => {
    const other: VehicleRow = ['1', start, 300, 0, 50.1, 14.42, start, 'U6Z1P', 'on_track', 'Delta'];
    expect(buildLive(tt, [other], []).trips.size).toBe(0);
  });

  it('drobné odchylky hledání ignoruje, velký náskok ořízne', () => {
    expect([appliedDelay(10), appliedDelay(-40), appliedDelay(90), appliedDelay(-600)]).toEqual([0, 0, 90, -180]);
  });

  it('zhustí odpověď Golemia na to, co appka potřebuje', () => {
    const feature = {
      geometry: { coordinates: [14.407831234, 50.07244] },
      properties: {
        trip: { start_timestamp: '2026-03-27T08:00:00+01:00', gtfs: { route_short_name: '1', trip_headsign: 'Delta' } },
        last_position: { delay: { actual: 35 }, origin_timestamp: '2026-03-27T08:01:00+01:00', last_stop: { id: 'U2Z1P' }, state_position: 'at_stop' },
      },
    };
    expect(compactVehicles({ features: [feature, { geometry: null, properties: {} }] })).toEqual([
      ['1', start, 35, 0, 50.07244, 14.40783, start + 60, 'U2Z1P', 'at_stop', 'Delta'],
    ]);
  });
});
