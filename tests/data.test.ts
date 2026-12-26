import { describe, expect, it } from 'vitest';
import type { RideView } from '../src/core/view';
import { applyDistances } from '../src/data/access';
import { distinctHits, hitFromFeature, parseCoordinates } from '../src/data/geocode';
import { delayOf, parseDepartures } from '../src/data/live';
import { loadPrefs, remember, savePrefs, togglePinned } from '../src/state/prefs';

describe('adresy', () => {
  it('pozná souřadnice napsané textem', () => {
    expect(parseCoordinates('50.0831, 14.4353')).toEqual({ lat: 50.0831, lng: 14.4353 });
    expect(parseCoordinates('Vinohradská 12')).toBeNull();
    expect(parseCoordinates('200, 14')).toBeNull();
  });

  it('adresa bez jména se jmenuje po ulici s číslem', () => {
    const hit = hitFromFeature({
      properties: { street: 'Vinohradská', housenumber: '12', district: 'Vinohrady', city: 'Praha' },
      geometry: { coordinates: [14.44, 50.075] },
    })!;
    expect(hit).toEqual({ name: 'Vinohradská 12', detail: 'Vinohrady, Praha', lat: 50.075, lng: 14.44 });
  });

  it('stejné jméno o kus dál se v nabídce neopakuje', () => {
    const hit = (name: string, lat: number) => ({ name, detail: '', lat, lng: 14.43 });
    const list = distinctHits(
      [hit('Hlavní nádraží', 50.0831), hit('Hlavní nádraží, metro C', 50.083), hit('Hlavni nadrazi', 50.0832), hit('Hlavní nádraží', 49.2)],
      [{ name: 'Hlavní nádraží', lat: 50.083, lng: 14.43 }],
    );
    expect(list.map((h) => [h.name, h.lat])).toEqual([['Hlavní nádraží, metro C', 50.083], ['Hlavní nádraží', 49.2]]);
  });
});

describe('živá zpoždění', () => {
  const live = parseDepartures({
    departures: [
      {
        stop: { id: 'U1Z1P' },
        route: { short_name: '9' },
        departure_timestamp: { scheduled: '2026-12-28T08:00:00+01:00', predicted: '2026-12-28T08:03:00+01:00' },
        delay: { is_available: true, seconds: 175 },
      },
      { stop: { id: 'U1Z1P' }, route: { short_name: '22' }, departure_timestamp: { scheduled: '2026-12-28T08:01:00+01:00' }, delay: { is_available: false } },
    ],
  });
  const ride = (line: string, dep: number): RideView =>
    ({ line, dep, stops: [{ id: 'U1Z1P' }] }) as unknown as RideView;

  it('páruje zpoždění na jízdu; bez známé polohy nic netvrdí', () => {
    expect(live).toHaveLength(2);
    const scheduled = Date.parse('2026-12-28T08:00:00+01:00') / 1000;
    expect(delayOf(live, ride('9', scheduled))).toBe(180);
    expect(delayOf(live, ride('9', scheduled + 600))).toBeNull();
    expect(delayOf(live, ride('22', scheduled))).toBeNull();
  });
});

describe('pěší vzdálenosti', () => {
  const list = [
    { stop: 1, sec: 100, meters: 130, lat: 0, lng: 0, depthSec: 0 },
    { stop: 2, sec: 200, meters: 260, lat: 0, lng: 0, depthSec: 0 },
    { stop: 3, sec: 300, meters: 390, lat: 0, lng: 0, depthSec: 0 },
  ];

  it('skutečná vzdálenost nahradí odhad a přeskupí pořadí', () => {
    const out = applyDistances(list, [500, null, 100], 1, 1000);
    expect(out.map((a) => [a.stop, a.sec])).toEqual([[2, 200], [3, 300], [1, 500]]);
  });
});

describe('nastavení', () => {
  const store = () => {
    const data = new Map<string, string>();
    return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  };

  it('přežije uložení a poškozený obsah', () => {
    const s = store();
    const prefs = loadPrefs(s);
    prefs.speed = 1.6;
    savePrefs(prefs, s);
    expect(loadPrefs(s).speed).toBe(1.6);
    s.setItem('optiroute-v2', '{rozbité');
    expect(loadPrefs(s).speed).toBe(1.3);
  });

  it('nedávná místa se neopakují a oblíbené do nich nepatří', () => {
    const prefs = loadPrefs(store());
    const a = { name: 'A', lat: 50, lng: 14 };
    remember(prefs, a);
    remember(prefs, a);
    expect(prefs.recents).toHaveLength(1);
    expect(togglePinned(prefs, a)).toBe(true);
    expect(prefs.recents).toHaveLength(0);
    remember(prefs, a);
    expect(prefs.recents).toHaveLength(0);
    expect(togglePinned(prefs, a)).toBe(false);
  });
});
