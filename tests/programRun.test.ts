import { describe, expect, it } from 'vitest';
import { ctxOf, runProgram } from '../src/core/programRun';
import { dispatchProgram, type LiteItinerary, type RunCtx } from '../src/core/programDispatch';
import { createProgram } from '../src/core/programs';
import { msFromPragueLocal } from '../src/core/time';
import type { Itinerary } from '../src/core/types';

describe('ctxOf — kontext pro DSL (hodina/den/víkend)', () => {
  it('den v týdnu se bere z pražského času, ne z UTC (i po půlnoci)', () => {
    // 2026-07-11 je sobota; 00:30 CEST = 2026-07-10 22:30 UTC (pátek).
    // Stará chyba (getUTCDay) hlásila pátek → ne-víkend.
    const satNight = ctxOf(msFromPragueLocal(2026, 7, 11, 0, 30));
    expect(satNight.day).toBe(6);
    expect(satNight.weekend).toBe(true);
    expect(satNight.hour).toBe(0);

    // 2026-07-13 je pondělí; 00:30 stará chyba hlásila neděli → víkend.
    const monNight = ctxOf(msFromPragueLocal(2026, 7, 13, 0, 30));
    expect(monNight.day).toBe(1);
    expect(monNight.weekend).toBe(false);
  });

  it('den i víkend jsou konzistentní přes celý pražský den (00:30 == 12:00)', () => {
    const early = ctxOf(msFromPragueLocal(2026, 7, 11, 0, 30));
    const noon = ctxOf(msFromPragueLocal(2026, 7, 11, 12, 0));
    expect(early.day).toBe(noon.day);
    expect(early.weekend).toBe(noon.weekend);
  });

  it('hodina odpovídá pražskému času', () => {
    expect(ctxOf(msFromPragueLocal(2026, 7, 13, 8, 15)).hour).toBe(8);
    expect(ctxOf(msFromPragueLocal(2026, 1, 5, 23, 45)).hour).toBe(23); // zimní čas
  });
});

describe('dispatchProgram — sdílený běh worker/fallback', () => {
  const ctx: RunCtx = { hour: 8, day: 1, weekend: false };
  const items: LiteItinerary[] = [
    { id: 'a', totalMin: 10 },
    { id: 'b', totalMin: 30 },
    { id: 'c', totalMin: 20 },
  ];

  it('filter vrací id vyhovujících tras', () => {
    const ids = dispatchProgram((t) => (t as { totalMin: number }).totalMin < 25, 'filter', items, ctx);
    expect(ids).toEqual(['a', 'c']);
  });

  it('sort seřadí podle komparátoru', () => {
    const ids = dispatchProgram((a, b) => (a as { totalMin: number }).totalMin - (b as { totalMin: number }).totalMin, 'sort', items, ctx);
    expect(ids).toEqual(['a', 'c', 'b']);
  });

  it('search HÁŽE chybu na ne-pole (dřív fallback tiše vracel [])', () => {
    expect(() => dispatchProgram(() => 42 as unknown, 'search', items, ctx)).toThrow(/pole tras/);
  });

  it('search filtruje id na string', () => {
    const ids = dispatchProgram(() => [{ id: 'a' }, { id: 5 }, { id: 'b' }] as unknown[], 'search', items, ctx);
    expect(ids).toEqual(['a', 'b']);
  });
});

describe('runProgram end-to-end (fallback bez Workeru)', () => {
  const fakeIt = (id: string, totalMin: number): Itinerary =>
    ({ id, modeId: id, name: id, totalMin, cost: 0, waitMin: 0, emissions: 0, distanceKm: 1, comfort: 3,
       transfers: 0, reliability: 0.9, uncertaintyMin: 0, carFree: true, accessible: true, dataSource: 'estimate',
       departureMs: 0, arrivalMs: 0, segments: [] } as unknown as Itinerary);
  const itins = [fakeIt('a', 10), fakeIt('b', 30), fakeIt('c', 20)];
  const dep = msFromPragueLocal(2026, 7, 13, 8, 0);

  it('šablona každého druhu programu se spustí bez chyby', async () => {
    for (const kind of ['filter', 'sort', 'search'] as const) {
      const res = await runProgram(createProgram(kind), itins, dep);
      expect(res.error, `${kind}: ${res.error}`).toBeNull();
      expect(Array.isArray(res.ids)).toBe(true);
    }
  });
});
