/**
 * Testy datové vrstvy: fallbacky geokódování a „circuit breaker" routování.
 * Síť je mockovaná — testy běží offline a deterministicky.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { geocode, offlineSearch, parseCoordinates } from '../src/data/geocode';
import {
  cachedRoute,
  eligibleProviders,
  prefetchRoute,
  resetRouting,
  routingHealth,
} from '../src/data/routing';

afterEach(() => {
  vi.unstubAllGlobals();
  resetRouting();
});

describe('parseCoordinates', () => {
  it('čte běžné zápisy souřadnic', () => {
    expect(parseCoordinates('50.08, 14.43')).toEqual({ lat: 50.08, lng: 14.43 });
    expect(parseCoordinates('50.08 14.43')).toEqual({ lat: 50.08, lng: 14.43 });
    expect(parseCoordinates('N50.08 E14.43')).toEqual({ lat: 50.08, lng: 14.43 });
  });

  it('odmítá text a souřadnice mimo rozsah', () => {
    expect(parseCoordinates('Václavské náměstí')).toBeNull();
    expect(parseCoordinates('95, 200')).toBeNull();
  });
});

describe('offlineSearch', () => {
  it('hledá bez ohledu na diakritiku a velikost písmen', () => {
    expect(offlineSearch('BRNO').some((h) => h.name === 'Brno')).toBe(true);
    expect(offlineSearch('plzen').some((h) => h.name === 'Plzeň')).toBe(true);
  });

  it('příliš krátký dotaz → nic', () => {
    expect(offlineSearch('b')).toEqual([]);
  });
});

describe('geocode — fallback řetězec', () => {
  it('souřadnice mají přednost a nevolají síť', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const res = await geocode('50.08, 14.43', { online: true });
    expect(res.hits[0].source).toBe('coords');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('výpadek online služby → offline výsledky s vysvětlením', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('síť nedostupná')));
    const res = await geocode('Brno', { online: true });
    expect(res.hits.length).toBeGreaterThan(0);
    expect(res.hits[0].source).toBe('offline');
    expect(res.notice).toMatch(/nedostupná/);
  });

  it('online vypnuto → offline výsledky s vysvětlením', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const res = await geocode('Ostrava', { online: false });
    expect(res.hits[0].source).toBe('offline');
    expect(res.notice).toMatch(/vypnuté/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('nic nenalezeno → prázdné výsledky s radou, žádný pád', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    const res = await geocode('Xyzzy Neexistuje', { online: true });
    expect(res.hits).toEqual([]);
    expect(res.notice).toBeTruthy();
  });
});

/** Kódování polyline (inverze k decodePolyline) — jen pro testovací data. */
function encodePolyline(points: Array<[number, number]>): string {
  let out = '';
  let prevLat = 0;
  let prevLng = 0;
  const enc = (v: number): string => {
    let n = v < 0 ? ~(v << 1) : v << 1;
    let s = '';
    while (n >= 0x20) {
      s += String.fromCharCode((0x20 | (n & 0x1f)) + 63);
      n >>= 5;
    }
    return s + String.fromCharCode(n + 63);
  };
  for (const [lat, lng] of points) {
    const ilat = Math.round(lat * 1e5);
    const ilng = Math.round(lng * 1e5);
    out += enc(ilat - prevLat) + enc(ilng - prevLng);
    prevLat = ilat;
    prevLng = ilng;
  }
  return out;
}

describe('routing — cache a circuit breaker', () => {
  const A = { lat: 50.08, lng: 14.43 };
  const B = { lat: 50.1, lng: 14.45 };

  beforeEach(() => resetRouting());

  it('úspěch: geometrie se uloží do cache, druhé volání už síť nevolá', async () => {
    const body = {
      code: 'Ok',
      routes: [{ distance: 3200, geometry: encodePolyline([[50.08, 14.43], [50.09, 14.44], [50.1, 14.45]]) }],
    };
    const fetchSpy = vi.fn().mockResolvedValue({ ok: true, json: async () => body });
    vi.stubGlobal('fetch', fetchSpy);

    expect(cachedRoute('foot', A, B)).toBeUndefined();
    expect(await prefetchRoute('foot', A, B, { online: true })).toBe(true);
    const hit = cachedRoute('foot', A, B);
    expect(hit).toBeDefined();
    expect(hit!.real).toBe(true);
    expect(hit!.distanceKm).toBeCloseTo(3.2, 3);
    expect(hit!.geometry.length).toBe(3);

    expect(await prefetchRoute('foot', A, B, { online: true })).toBe(false); // už v cache
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('dvě selhání → circuit breaker blokuje další dotazy a hlásí „degraded"', async () => {
    const fetchSpy = vi.fn().mockRejectedValue(new Error('timeout'));
    vi.stubGlobal('fetch', fetchSpy);

    expect(routingHealth({ online: true })).toBe('ok');
    await prefetchRoute('foot', A, B, { online: true });
    await prefetchRoute('car', A, B, { online: true });
    expect(routingHealth({ online: true })).toBe('degraded');

    // Třetí volání se na síť už ani nezeptá.
    await prefetchRoute('bike', A, B, { online: true });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('selhání nikdy nevyhodí výjimku ven', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 503 }));
    await expect(prefetchRoute('foot', A, B, { online: true })).resolves.toBe(false);
  });

  it('offline / vypnuté routování → žádný síťový dotaz', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    expect(routingHealth({ online: false })).toBe('offline');
    expect(await prefetchRoute('foot', A, B, { online: false })).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resetRouting obnoví zdravý stav', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('x')));
    await prefetchRoute('foot', A, B, { online: true });
    await prefetchRoute('car', A, B, { online: true });
    expect(routingHealth({ online: true })).toBe('degraded');
    resetRouting();
    expect(routingHealth({ online: true })).toBe('ok');
  });
});

describe('registr providerů (OSRM + OpenRouteService)', () => {
  const A = { lat: 50.08, lng: 14.43 };
  const B = { lat: 50.1, lng: 14.45 };

  it('bez klíče je k dispozici jen OSRM; s klíčem i ORS', () => {
    expect(eligibleProviders({ online: true }).map((p) => p.id)).toEqual(['osrm']);
    expect(
      eligibleProviders({ online: true, orsApiKey: 'klic-123456789012' }).map((p) => p.id),
    ).toEqual(['osrm', 'ors']);
  });

  it('explicitní volba nenakonfigurovaného provideru → žádný (viditelný stav, ne tichý fallback)', () => {
    expect(eligibleProviders({ online: true, provider: 'ors' })).toEqual([]);
    expect(routingHealth({ online: true, provider: 'ors' })).toBe('offline');
  });

  it('řetězení: když OSRM spadne, trasu dodá ORS (GeoJSON odpověď)', async () => {
    const orsBody = {
      features: [
        {
          properties: { summary: { distance: 2500, duration: 600 } },
          geometry: { coordinates: [[14.43, 50.08], [14.44, 50.09], [14.45, 50.1]] },
        },
      ],
    };
    const fetchSpy = vi.fn().mockImplementation((url: string) => {
      if (String(url).includes('openrouteservice')) {
        return Promise.resolve({ ok: true, json: async () => orsBody });
      }
      return Promise.reject(new Error('OSRM down'));
    });
    vi.stubGlobal('fetch', fetchSpy);

    const ok = await prefetchRoute('bike', A, B, { online: true, orsApiKey: 'klic-123456789012' });
    expect(ok).toBe(true);
    const hit = cachedRoute('bike', A, B);
    expect(hit).toBeDefined();
    expect(hit!.source).toBe('ors');
    expect(hit!.distanceKm).toBeCloseTo(2.5, 3);
    expect(hit!.durationMin).toBeCloseTo(10, 3);
    expect(hit!.geometry[0]).toEqual({ lat: 50.08, lng: 14.43 });
  });
});

/**
 * Předpočítané tvary kolejových linek. Dřív pokrývaly jen tramvaje a metro,
 * takže vlak se na mapě kreslil vzdušnou čarou přes město a v detailu měl
 * poctivé, ale nepěkné „odhad trasy".
 */
describe('network-shapes.json — kolejové linky', () => {
  it('obsahuje vlakové linky S i tramvaje a metro', async () => {
    const mod = (await import('../src/data/network-shapes.json')) as unknown as {
      default: { shapes: Record<string, Array<[number, number]>> };
    };
    const shapes = (mod.default ?? mod).shapes;
    const keys = Object.keys(shapes);
    expect(keys).toContain('A'); // metro
    expect(keys).toContain('9'); // tramvaj
    expect(keys.some((k) => /^S\d+$/.test(k)), 'chybí vlakové linky S').toBe(true);
    // Tvar musí být použitelný jako polyline.
    const s9 = shapes['S9'] ?? shapes[keys.find((k) => /^S\d+$/.test(k))!];
    expect(s9.length).toBeGreaterThan(5);
    for (const [lat, lng] of s9.slice(0, 20)) {
      expect(Number.isFinite(lat) && Math.abs(lat) <= 90).toBe(true);
      expect(Number.isFinite(lng) && Math.abs(lng) <= 180).toBe(true);
    }
  });
});
