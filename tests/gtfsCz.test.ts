/**
 * Testy celostátního importu ČR: streamovaný gunzip, ořez na bbox,
 * filtr spojů podle calendar_dates.
 */
import { gzipSync, strToU8 } from 'fflate';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { importCzMerged } from '../src/data/gtfsCz';
import { bboxAround } from '../src/data/gtfsLarge';

afterEach(() => vi.unstubAllGlobals());

const FILES: Record<string, Uint8Array> = {
  'stops.txt': strToU8(
    'stop_id,stop_name,stop_lat,stop_lon\n' +
      'P1,Praha A,50.08,14.42\nP2,Praha B,50.09,14.45\nB1,Brno,49.19,16.61\n',
  ),
  'stop_times.txt.gz': gzipSync(
    strToU8(
      'trip_id,arrival_time,departure_time,stop_id,stop_sequence\n' +
        'T1,08:00:00,08:00:00,P1,1\nT1,08:07:00,08:07:00,P2,2\n' +
        'T2,09:00:00,09:00:00,B1,1\n' +
        'T3,10:00:00,10:00:00,P1,1\nT3,10:07:00,10:07:00,P2,2\n',
    ),
  ),
  'trips.txt': strToU8('route_id,service_id,trip_id\nR1,S_WED,T1\nR2,S_WED,T2\nR1,S_SAT,T3\n'),
  'routes.txt': strToU8('route_id,route_short_name,route_long_name,route_type\nR1,9,Tram,0\nR2,1,BrnoTram,0\n'),
  'calendar_dates.txt': strToU8(
    'service_id,date,exception_type\nS_WED,20260610,1\nS_SAT,20260613,1\n',
  ),
};

function stubFetch(): void {
  vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => {
    const name = String(url).split('/').pop()!;
    const body = FILES[name];
    if (!body) return Promise.resolve({ ok: false, status: 404, body: null });
    return Promise.resolve({
      ok: true,
      status: 200,
      headers: new Headers({ ETag: '"cz-v1"' }),
      body: null, // fallback větev arrayBuffer
      arrayBuffer: async () => body.buffer.slice(0),
    });
  }));
}

describe('importCzMerged', () => {
  const pragueBox = bboxAround([{ lat: 50.085, lng: 14.43 }], 15);

  it('ořeže celostátní data na oblast a vyfiltruje den dle calendar_dates', async () => {
    stubFetch();
    const res = await importCzMerged({ bbox: pragueBox, serviceDate: '2026-06-10' });
    expect(res.network.stops.map((s) => s.id).sort()).toEqual(['P1', 'P2']);
    expect(res.network.lines).toHaveLength(1);
    expect(res.network.lines[0].name).toBe('9');
    // Středa: jen spoj T1 (08:00); sobotní T3 je odfiltrovaný.
    expect(res.network.lines[0].departures).toEqual(['08:00']);
    expect(res.warnings.some((w) => /CC BY 4.0/.test(w))).toBe(true);
  });

  it('jiný den → jiné odjezdy (sobota = 10:00)', async () => {
    stubFetch();
    const res = await importCzMerged({ bbox: pragueBox, serviceDate: '2026-06-13' });
    expect(res.network.lines[0].departures).toEqual(['10:00']);
  });

  it('oblast bez zastávek → srozumitelná chyba', async () => {
    stubFetch();
    await expect(
      importCzMerged({ bbox: bboxAround([{ lat: 0, lng: 0 }], 5), serviceDate: '2026-06-10' }),
    ).rejects.toThrow(/žádné zastávky/i);
  });
});
