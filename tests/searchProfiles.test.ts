import { describe, expect, it } from 'vitest';
import {
  defaultSearchProfiles,
  moveSearchProfile,
  sanitizeSearchProfiles,
  sortedSearchProfiles,
} from '../src/core/searchProfiles';

describe('searchProfiles — pořadí a přesun', () => {
  it('výchozí profily existují a jsou seřazené podle order', () => {
    const ps = defaultSearchProfiles();
    expect(ps.length).toBeGreaterThan(0);
    const sorted = sortedSearchProfiles(ps);
    for (let i = 1; i < sorted.length; i++) {
      expect(sorted[i].order).toBeGreaterThanOrEqual(sorted[i - 1].order);
    }
  });

  it('moveSearchProfile prohodí sousedy a přečísluje order', () => {
    const ps = sortedSearchProfiles(defaultSearchProfiles());
    if (ps.length < 2) return;
    const first = ps[0].id;
    const moved = sortedSearchProfiles(moveSearchProfile(ps, first, 1));
    expect(moved[1].id).toBe(first);
    expect(moved.map((p) => p.order)).toEqual(moved.map((_, i) => i));
  });

  it('přesun mimo rozsah nechá pole beze změny', () => {
    const ps = sortedSearchProfiles(defaultSearchProfiles());
    expect(moveSearchProfile(ps, ps[0].id, -1)).toBe(ps); // první nahoru = beze změny
    expect(moveSearchProfile(ps, 'neexistuje', 1)).toBe(ps);
  });
});

describe('sanitizeSearchProfiles (import/sdílení)', () => {
  it('nepole → null; prázdné → null', () => {
    expect(sanitizeSearchProfiles('x')).toBeNull();
    expect(sanitizeSearchProfiles([])).toBeNull();
    expect(sanitizeSearchProfiles([{ neúplný: true }])).toBeNull();
  });

  it('validuje strategii na whitelist a ořízne texty', () => {
    const out = sanitizeSearchProfiles([
      { id: 'a', name: 'N'.repeat(200), description: 'D'.repeat(500), data: { strategy: 'hack' } },
      { id: 'b', name: 'B', data: { strategy: 'earliest' } },
    ])!;
    expect(out).toHaveLength(2);
    expect(out[0].name.length).toBeLessThanOrEqual(60);
    expect(out[0].description.length).toBeLessThanOrEqual(300);
    expect(out[0].data.strategy).toBeUndefined(); // 'hack' zahozeno
    expect(out[1].data.strategy).toBe('earliest');
  });

  it('filtruje id programů a modeIds na stringy, modeIds max 50', () => {
    const out = sanitizeSearchProfiles([
      {
        id: 'a', name: 'A',
        data: {
          programs: { customSortId: 5, customSearchId: 's1', customFilterIds: ['f1', 7, 'f2'] },
          enabledModeIds: [...Array.from({ length: 80 }, (_, i) => `m${i}`), 42],
        },
      },
    ])!;
    expect(out[0].data.programs!.customSortId).toBeNull(); // číslo → null
    expect(out[0].data.programs!.customSearchId).toBe('s1');
    expect(out[0].data.programs!.customFilterIds).toEqual(['f1', 'f2']);
    expect(out[0].data.enabledModeIds!.length).toBe(50);
    expect(out[0].data.enabledModeIds!.every((x) => typeof x === 'string')).toBe(true);
  });

  it('vnořené řazení v profilu se validuje na whitelist (nesmí projít neznámý klíč)', () => {
    const out = sanitizeSearchProfiles([
      { id: 'a', name: 'A', data: { sort: { key: 'hack', weights: { time: 9 } } } },
    ])!;
    expect(out[0].data.sort!.key).not.toBe('hack');
    expect(out[0].data.sort!.weights.time).toBeLessThanOrEqual(1);
  });
});

describe('vestavěné profily a jejich texty', () => {
  // Našlo se to až na živé stránce: v tlačítku svítila dlouhá pomlčka, kterou
  // jsem předtím ve zdroji opravil. Popisky vestavěných profilů se totiž
  // ukládají do localStorage a uložená kopie vyhrávala nad kódem navždy.
  const ulozeny = (over: Record<string, unknown>): unknown => ({
    id: 'sp-earliest',
    name: 'Nejrychleji tam',
    icon: 'gauge',
    color: '#e07b16',
    description: 'Dorazit co nejdřív — řadí podle času příjezdu.',
    order: 1,
    visible: true,
    builtIn: true,
    data: {},
    ...over,
  });

  it('neupravený vestavěný profil vezme text z kódu, ne z úložiště', () => {
    const out = sanitizeSearchProfiles([ulozeny({})])!;
    const vychozi = defaultSearchProfiles().find((p) => p.id === 'sp-earliest')!;
    expect(out[0].description).toBe(vychozi.description);
    expect(out[0].description).not.toMatch(/[—–]/);
  });

  it('úpravu od uživatele nepřepíše', () => {
    const out = sanitizeSearchProfiles([ulozeny({ description: 'Můj vlastní popis', customized: true })])!;
    expect(out[0].description).toBe('Můj vlastní popis');
  });

  it('vlastní (nevestavěný) profil zůstane, jak je', () => {
    const out = sanitizeSearchProfiles([ulozeny({ id: 'sp-moje', builtIn: false, description: 'Cokoli' })])!;
    expect(out[0].description).toBe('Cokoli');
  });

  it('uživatelské pořadí a viditelnost se srovnáním textů neztratí', () => {
    const out = sanitizeSearchProfiles([ulozeny({ order: 7, visible: false })])!;
    expect(out[0].order).toBe(7);
    expect(out[0].visible).toBe(false);
  });
});
