import { describe, expect, it } from 'vitest';
// @ts-expect-error Edge funkce je prostý JavaScript bez typů.
import { parseFeed } from '../api/provoz.js';
import { segments, sharedAxis } from '../src/core/ribbon';
import type { JourneyView, RideView } from '../src/core/view';
import { alertsFor, type Alert } from '../src/data/alerts';
import { liveOf, mergeLive, parseDepartures, parseVehicle, riskyTransfers, type LiveDeparture } from '../src/data/live';

const MIN = 60;
const ride = (line: string, dep: number, arr: number, stop = line): RideView =>
  ({ kind: 'ride', line, dep, arr, stops: [{ id: stop }, { id: `${stop}-cil` }] }) as unknown as RideView;
const walk = (dep: number, arr: number) => ({ kind: 'walk', dep, arr });
const journey = (legs: unknown[]): JourneyView => {
  const list = legs as Array<{ dep: number; arr: number }>;
  return { depart: list[0].dep, arrive: list[list.length - 1].arr, legs } as unknown as JourneyView;
};
const departure = (stopId: string, scheduled: number, delaySec: number | null, extra: Partial<LiveDeparture> = {}): LiveDeparture =>
  ({ stopId, line: stopId, scheduled, delaySec, canceled: false, ...extra });

// chůze 0–5, linka 9 5–15, přestup 15–17, linka 22 18–30
const trip = journey([walk(0, 5 * MIN), ride('9', 5 * MIN, 15 * MIN), walk(15 * MIN, 17 * MIN), ride('22', 18 * MIN, 30 * MIN)]);

describe('živý stav spojení', () => {
  it('zpoždění první jízdy ohrozí přestup', () => {
    expect([...riskyTransfers(trip, [departure('9', 5 * MIN, 3 * MIN)])]).toEqual([3]);
  });

  it('když čeká i navazující linka, přestup vychází', () => {
    expect(riskyTransfers(trip, [departure('9', 5 * MIN, 3 * MIN), departure('22', 18 * MIN, 4 * MIN)]).size).toBe(0);
  });

  it('bez zpoždění nevaruje, i když je přestup natěsno', () => {
    expect(riskyTransfers(trip, [departure('9', 5 * MIN, 20)]).size).toBe(0);
    expect(riskyTransfers(trip, []).size).toBe(0);
  });

  it('zrušený spoj a číslo vozu projdou z tabule', () => {
    const [d] = parseDepartures({
      departures: [
        {
          stop: { id: '9' },
          route: { short_name: '9' },
          trip: { id: '9_1_261226', is_canceled: true },
          departure_timestamp: { scheduled: '2026-12-28T08:00:00+01:00' },
          delay: { is_available: false },
        },
      ],
    });
    expect(d).toMatchObject({ canceled: true, delaySec: null, tripId: '9_1_261226' });
    expect(liveOf([d], ride('9', d.scheduled, d.scheduled + 600))).toBe(d);
  });

  it('po odjezdu si pamatuje poslední stav a staré záznamy zahodí', () => {
    const now = 100_000;
    const kept = mergeLive([departure('a', now - 120, 60), departure('b', now - 4 * 3600, 0)], [departure('c', now + 60, 0)], now);
    expect(kept.map((d) => d.stopId)).toEqual(['a', 'c']);
  });

  it('poloha vozu jen se souřadnicemi a časem', () => {
    const data = { geometry: { coordinates: [14.4, 50.07] }, properties: { last_position: { origin_timestamp: '2026-12-28T08:00:00+01:00' } } };
    expect(parseVehicle(data)).toMatchObject({ lat: 50.07, lng: 14.4 });
    expect(parseVehicle({ departures: [] })).toBeNull();
    expect(parseVehicle(null)).toBeNull();
  });
});

describe('mimořádnosti', () => {
  const alert = (extra: Partial<Alert>): Alert => ({ id: 'x', kind: 'incident', title: 't', url: 'https://pid.cz/', from: 0, to: null, lines: ['9'], ...extra });

  it('vybere jen ty na použitých linkách a v čase cesty', () => {
    const hits = alertsFor(
      [alert({ id: 'ano' }), alert({ id: 'jinde', lines: ['17'] }), alert({ id: 'pozdeji', from: 3600 }), alert({ id: 'skoncila', from: -7200, to: -60 })],
      trip,
    );
    expect(hits.map((a) => [a.id, a.hit, a.urgent])).toEqual([['ano', ['9'], true]]);
  });

  it('stará mimořádnost a plánovaná výluka neupozorňují v seznamu', () => {
    const hits = alertsFor([alert({ id: 'stara', from: -5 * 86400 }), alert({ id: 'vyluka', kind: 'planned' })], trip);
    expect(hits.map((a) => a.urgent)).toEqual([false, false]);
  });

  it('přečte RSS PID a cizí odkaz nepustí', () => {
    const xml = `<rss><channel><title>PID</title>
      <item><title>Anděl &amp; Smíchov - Omezení provozu</title><link>https://pid.cz/zmena/x/</link>
        <dateFrom>100</dateFrom><dateTo></dateTo><lines> <line>9</line> <line>B</line> </lines><guid>1</guid></item>
      <item><title><![CDATA[Bez linek]]></title><link>https://pid.cz/</link><lines></lines></item>
      <item><title>Podvrh</title><link>javascript:alert(1)</link><lines><line>9</line></lines></item>
    </channel></rss>`;
    expect(parseFeed(xml, 'incident')).toEqual([
      { id: '1', kind: 'incident', title: 'Anděl & Smíchov - Omezení provozu', url: 'https://pid.cz/zmena/x/', from: 100, to: null, lines: ['9', 'B'] },
      { id: 'javascript:alert(1)', kind: 'incident', title: 'Podvrh', url: 'https://pid.cz/', from: 0, to: null, lines: ['9'] },
    ]);
  });
});

describe('proužek cesty', () => {
  it('rozloží spojení na chůzi, jízdy a čekání', () => {
    expect(segments(trip).map((s) => [s.kind, s.sec / MIN])).toEqual([['walk', 5], ['ride', 10], ['walk', 2], ['wait', 1], ['ride', 12]]);
  });

  it('spojení sdílejí jednu časovou osu', () => {
    const later = journey([ride('9', 10 * MIN, 40 * MIN)]);
    const place = sharedAxis([trip, later]);
    expect(place(trip)).toEqual({ left: 0, width: 75 });
    expect(place(later)).toEqual({ left: 25, width: 75 });
  });

  it('u řídkých spojů se osa nesdílí', () => {
    const next = journey([ride('9', 180 * MIN, 210 * MIN)]);
    expect(sharedAxis([trip, next])(next)).toEqual({ left: 0, width: 100 });
  });
});
