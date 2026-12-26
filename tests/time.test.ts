import { describe, expect, it } from 'vitest';
import { formatDuration, msFromPragueLocal, pragueDayDiff, pragueParts } from '../src/core/time';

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

describe('formatDuration', () => {
  it('lidské formáty', () => {
    expect(formatDuration(0.4)).toBe('< 1 min');
    expect(formatDuration(45)).toBe('45 min');
    expect(formatDuration(60)).toBe('1 h');
    expect(formatDuration(85)).toBe('1 h 25 min');
  });
});

describe('pragueDayDiff', () => {
  it('týž den → 0', () => {
    const a = msFromPragueLocal(2026, 6, 11, 9, 0);
    const b = msFromPragueLocal(2026, 6, 11, 23, 59);
    expect(pragueDayDiff(a, b)).toBe(0);
  });

  it('přes půlnoc → +1 i při krátkém intervalu', () => {
    const a = msFromPragueLocal(2026, 6, 11, 23, 55);
    const b = msFromPragueLocal(2026, 6, 12, 0, 10);
    expect(pragueDayDiff(a, b)).toBe(1);
  });


  it('počítá lokální pražské datum, ne 24h okna (přes přelom roku)', () => {
    const a = msFromPragueLocal(2026, 12, 31, 23, 50);
    const b = msFromPragueLocal(2027, 1, 1, 0, 20);
    expect(pragueDayDiff(a, b)).toBe(1);
  });
});
