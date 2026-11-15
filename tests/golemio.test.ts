import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLiveDepartures } from '../src/data/golemio';

describe('fetchLiveDepartures — proxy vs vlastní klíč', () => {
  const calls: Array<{ url: string; headers: Record<string, string> }> = [];
  afterEach(() => {
    calls.length = 0;
    vi.restoreAllMocks();
  });
  function mockFetch(payload: unknown, ok = true): void {
    vi.stubGlobal('fetch', (url: unknown, opts: { headers?: Record<string, string> } = {}) => {
      calls.push({ url: String(url), headers: opts.headers ?? {} });
      return Promise.resolve({ ok, json: () => Promise.resolve(payload) } as Response);
    });
  }

  it('bez lokálního klíče jde přes serverovou proxy /api/golemio (klíč se z klienta neposílá)', async () => {
    mockFetch({ departures: [] });
    await fetchLiveDepartures(['U123Z1'], '');
    expect(calls[0].url).toContain('/api/golemio?');
    expect(calls[0].url).toContain('ids%5B%5D=U123Z1');
    expect(calls[0].headers['X-Access-Token']).toBeUndefined();
  });

  it('s vlastním klíčem volá Golemio napřímo s hlavičkou X-Access-Token', async () => {
    mockFetch({ departures: [] });
    await fetchLiveDepartures(['U123Z1'], 'MUJ-KLIC');
    expect(calls[0].url).toContain('api.golemio.cz');
    expect(calls[0].headers['X-Access-Token']).toBe('MUJ-KLIC');
  });

  it('parsuje odjezdy, headsign i zpoždění', async () => {
    mockFetch({
      departures: [
        {
          route: { short_name: '9' },
          trip: { headsign: 'Sídliště Řepy' },
          departure_timestamp: { scheduled: '2026-07-18T10:00:00+02:00', predicted: '2026-07-18T10:02:00+02:00' },
          delay: { minutes: 2, is_available: true },
        },
      ],
    });
    const out = await fetchLiveDepartures(['U123Z1'], '');
    expect(out).toHaveLength(1);
    expect(out[0].route).toBe('9');
    expect(out[0].headsign).toBe('Sídliště Řepy');
    expect(out[0].delayMin).toBe(2);
    expect(out[0].predictedMs).toBeGreaterThan(out[0].scheduledMs);
  });

  it('best-effort: chyba serveru i prázdný vstup → []', async () => {
    mockFetch({}, false);
    expect(await fetchLiveDepartures(['U1'], '')).toEqual([]);
    expect(await fetchLiveDepartures([], '')).toEqual([]);
  });
});
