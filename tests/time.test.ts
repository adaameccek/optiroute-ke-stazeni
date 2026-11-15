import { describe, expect, it } from 'vitest';
import {
  dayOffsetSuffix,
  expectedWaitAtMin,
  expectedWaitMin,
  formatDuration,
  formatHHMM,
  lineDepartureMinutes,
  msFromPragueLocal,
  nextDeparture,
  parseHHMM,
  pragueDayDiff,
  pragueMinutesOfDay,
  pragueParts,
} from '../src/core/time';

describe('msFromPragueLocal ↔ pragueParts', () => {
  it('zimní čas (UTC+1)', () => {
    const ms = msFromPragueLocal(2026, 1, 15, 12, 0);
    expect(new Date(ms).toISOString()).toBe('2026-01-15T11:00:00.000Z');
    const p = pragueParts(ms);
    expect([p.hour, p.minute]).toEqual([12, 0]);
  });

  it('letní čas (UTC+2)', () => {
    const ms = msFromPragueLocal(2026, 7, 1, 12, 0);
    expect(new Date(ms).toISOString()).toBe('2026-07-01T10:00:00.000Z');
  });

  it('jarní změna času 2026: 29. 3. ve 2:30 neexistuje → posun na platný čas', () => {
    const ms = msFromPragueLocal(2026, 3, 29, 2, 30);
    const p = pragueParts(ms);
    // 02:30 SEČ neexistuje; akceptujeme zobrazení 3:30 SELČ
    expect(p.hour).toBe(3);
    expect(p.minute).toBe(30);
  });

  it('podzimní změna času 2026: 25. 10. 2:30 existuje', () => {
    const ms = msFromPragueLocal(2026, 10, 25, 2, 30);
    const p = pragueParts(ms);
    expect(p.hour).toBe(2);
    expect(p.minute).toBe(30);
  });

  it('přetečení dne: 32. 1. = 1. 2.', () => {
    const ms = msFromPragueLocal(2026, 1, 32, 8, 0);
    const p = pragueParts(ms);
    expect([p.month, p.day]).toEqual([2, 1]);
  });
});

describe('pragueMinutesOfDay', () => {
  it('poledne = 720 min', () => {
    expect(pragueMinutesOfDay(msFromPragueLocal(2026, 6, 11, 12, 0))).toBeCloseTo(720, 1);
  });

  it('půlnoc = 0 min', () => {
    expect(pragueMinutesOfDay(msFromPragueLocal(2026, 6, 11, 0, 0))).toBeCloseTo(0, 1);
  });
});

describe('parseHHMM / formatHHMM', () => {
  it('parsuje platné časy', () => {
    expect(parseHHMM('05:30')).toBe(330);
    expect(parseHHMM('23:59')).toBe(1439);
    expect(parseHHMM('0:05')).toBe(5);
  });

  it('odmítá neplatné', () => {
    expect(parseHHMM('24:00')).toBeNull();
    expect(parseHHMM('12:60')).toBeNull();
    expect(parseHHMM('abc')).toBeNull();
  });

  it('formátuje včetně přetečení', () => {
    expect(formatHHMM(330)).toBe('05:30');
    expect(formatHHMM(1500)).toBe('01:00'); // 25:00 → 01:00
  });
});

describe('nextDeparture', () => {
  const day = (h: number, m: number): number => msFromPragueLocal(2026, 6, 11, h, m);

  it('najde nejbližší odjezd po příchodu', () => {
    const dep = nextDeparture(day(7, 12), [400, 440, 480]); // 6:40, 7:20, 8:00
    expect(dep).not.toBeNull();
    const p = pragueParts(dep!);
    expect([p.hour, p.minute]).toEqual([7, 20]);
  });

  it('odjezd přesně v čase příchodu se stíhá', () => {
    const dep = nextDeparture(day(7, 20), [440]);
    const p = pragueParts(dep!);
    expect([p.hour, p.minute]).toEqual([7, 20]);
  });

  it('po posledním spoji → první spoj dalšího dne (překročení půlnoci)', () => {
    const dep = nextDeparture(day(23, 50), [300, 1380]); // 5:00, 23:00
    const p = pragueParts(dep!);
    expect([p.day, p.hour, p.minute]).toEqual([12, 5, 0]);
  });

  it('prázdný jízdní řád → null', () => {
    expect(nextDeparture(day(10, 0), [])).toBeNull();
  });

  it('assumeSorted dává stejný výsledek jako neseřazený vstup', () => {
    const deps = [480, 300, 1380, 90];
    const sorted = [...deps].sort((a, b) => a - b);
    for (const t of [day(2, 0), day(7, 30), day(23, 30)]) {
      expect(nextDeparture(t, sorted, true)).toBe(nextDeparture(t, deps));
    }
  });

  it('funguje i přes jarní změnu času', () => {
    // 29. 3. 2026 v 1:50 SEČ; spoj v 03:05 SELČ (2:00–3:00 neexistuje).
    const arrival = msFromPragueLocal(2026, 3, 29, 1, 50);
    const dep = nextDeparture(arrival, [185]); // 03:05
    expect(dep).not.toBeNull();
    expect(dep!).toBeGreaterThan(arrival);
    const p = pragueParts(dep!);
    expect([p.hour, p.minute]).toEqual([3, 5]);
    // Reálné čekání je jen 15 minut (hodina 2:00–3:00 neexistuje).
    expect((dep! - arrival) / 60_000).toBeCloseTo(15, 0);
  });
});

describe('lineDepartureMinutes', () => {
  it('explicitní odjezdy mají přednost', () => {
    expect(lineDepartureMinutes({ departures: ['08:00', '07:00'], headwayMin: 5 })).toEqual([420, 480]);
  });

  it('generuje z intervalu v okně', () => {
    const deps = lineDepartureMinutes({ headwayMin: 30, firstDep: '06:00', lastDep: '08:00' });
    expect(deps).toEqual([360, 390, 420, 450, 480]);
  });

  it('okno přes půlnoc se normalizuje', () => {
    const deps = lineDepartureMinutes({ headwayMin: 60, firstDep: '23:00', lastDep: '01:00' });
    expect(deps).toContain(1380); // 23:00
    expect(deps).toContain(0); // 00:00
    expect(deps).toContain(60); // 01:00
  });
});

describe('expectedWaitMin', () => {
  it('polovina intervalu', () => {
    expect(expectedWaitMin({ headwayMin: 10 })).toBe(5);
  });

  it('z explicitních odjezdů průměrný rozestup / 2', () => {
    expect(expectedWaitMin({ departures: ['08:00', '08:20', '08:40'] })).toBe(10);
  });
});

describe('expectedWaitAtMin (časově závislé čekání pro zóny)', () => {
  it('intervalová linka: v provozu polovina intervalu, mimo provoz čekání na první spoj', () => {
    const line = { headwayMin: 10, firstDep: '05:00', lastDep: '23:00' };
    expect(expectedWaitAtMin(line, 12 * 60)).toBe(5); // poledne
    expect(expectedWaitAtMin(line, 2 * 60)).toBe(180); // 02:00 → čekání do 05:00
    expect(expectedWaitAtMin(line, 23 * 60 + 30)).toBe(5 * 60 + 30); // 23:30 → do 05:00 ráno
  });

  it('explicitní odjezdy: čekání na nejbližší spoj, přes půlnoc na ranní', () => {
    const line = { departures: ['08:00', '14:30'] };
    expect(expectedWaitAtMin(line, 14 * 60 + 11)).toBe(19); // 14:11 → 14:30
    expect(expectedWaitAtMin(line, 15 * 60)).toBe(17 * 60); // 15:00 → zítra 08:00
  });

  it('14:11 a 14:30 dávají různé čekání (požadavek časové simulace)', () => {
    const line = { departures: ['14:30', '15:00'] };
    expect(expectedWaitAtMin(line, 14 * 60 + 11)).not.toBe(expectedWaitAtMin(line, 14 * 60 + 30));
  });
});

describe('formatDuration', () => {
  it('lidské formáty', () => {
    expect(formatDuration(0.4)).toBe('< 1 min');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(60)).toBe('1 h');
    expect(formatDuration(85)).toBe('1 h 25 min');
  });
});

describe('pragueDayDiff / dayOffsetSuffix', () => {
  it('týž den → 0, prázdná přípona', () => {
    const a = msFromPragueLocal(2026, 6, 11, 9, 0);
    const b = msFromPragueLocal(2026, 6, 11, 23, 59);
    expect(pragueDayDiff(a, b)).toBe(0);
    expect(dayOffsetSuffix(a, b)).toBe('');
  });

  it('přes půlnoc → +1 den i při krátkém intervalu', () => {
    const a = msFromPragueLocal(2026, 6, 11, 23, 55);
    const b = msFromPragueLocal(2026, 6, 12, 0, 10);
    expect(pragueDayDiff(a, b)).toBe(1);
    expect(dayOffsetSuffix(a, b)).toBe(' (+1 den)');
  });

  it('vícedenní cesta → správné skloňování', () => {
    const a = msFromPragueLocal(2026, 6, 11, 9, 0);
    expect(dayOffsetSuffix(a, msFromPragueLocal(2026, 6, 13, 9, 0))).toBe(' (+2 dny)');
    expect(dayOffsetSuffix(a, msFromPragueLocal(2026, 6, 16, 9, 0))).toBe(' (+5 dní)');
  });

  it('počítá lokální pražské datum, ne 24h okna (přes přelom roku)', () => {
    const a = msFromPragueLocal(2026, 12, 31, 23, 50);
    const b = msFromPragueLocal(2027, 1, 1, 0, 20);
    expect(pragueDayDiff(a, b)).toBe(1);
  });
});
