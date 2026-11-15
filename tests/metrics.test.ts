import { describe, expect, it } from 'vitest';
import { assignBadges, defaultSortOptions, sanitizeSort, sortItineraries } from '../src/core/metrics';
import { ptReliability } from '../src/core/planner';
import type { Itinerary } from '../src/core/types';

function fakeIt(partial: Partial<Itinerary> & { id: string }): Itinerary {
  return {
    modeId: partial.id,
    name: partial.id,
    icon: '•',
    color: '#000',
    departureMs: 0,
    arrivalMs: 0,
    totalMin: 30,
    distanceKm: 5,
    waitMin: 0,
    transfers: 0,
    cost: 0,
    emissions: 0,
    comfort: 3,
    reliability: 0.9,
    uncertaintyMin: 3,
    segments: [],
    dataSource: 'estimate',
    badges: [],
    accessible: true,
    carFree: true,
    why: '',
    ...partial,
  };
}

const items = [
  fakeIt({ id: 'walk', totalMin: 50, cost: 0, emissions: 0, comfort: 3, waitMin: 0, distanceKm: 4 }),
  fakeIt({ id: 'car', totalMin: 15, cost: 60, emissions: 800, comfort: 5, waitMin: 0, distanceKm: 6, carFree: false }),
  fakeIt({ id: 'pt', totalMin: 25, cost: 30, emissions: 120, comfort: 3, waitMin: 8, transfers: 1, distanceKm: 5, accessible: false }),
];

describe('sortItineraries', () => {
  it('řadí podle času', () => {
    const out = sortItineraries(items, { ...defaultSortOptions(), key: 'time' });
    expect(out.map((i) => i.id)).toEqual(['car', 'pt', 'walk']);
  });

  it('řadí podle ceny', () => {
    const out = sortItineraries(items, { ...defaultSortOptions(), key: 'cost' });
    expect(out.map((i) => i.id)).toEqual(['walk', 'pt', 'car']);
  });

  it('řadí podle čekání', () => {
    const out = sortItineraries(items, { ...defaultSortOptions(), key: 'wait' });
    expect(out[out.length - 1].id).toBe('pt');
  });

  it('filtr „bez auta" odstraní auto', () => {
    const out = sortItineraries(items, { ...defaultSortOptions(), key: 'time', carFreeOnly: true });
    expect(out.map((i) => i.id)).toEqual(['pt', 'walk']);
  });

  it('filtr bezbariérovosti odstraní nepřístupné', () => {
    const out = sortItineraries(items, { ...defaultSortOptions(), key: 'time', accessibleOnly: true });
    expect(out.map((i) => i.id)).toEqual(['car', 'walk']);
  });

  it('nemodifikuje vstupní pole', () => {
    const before = items.map((i) => i.id);
    sortItineraries(items, { ...defaultSortOptions(), key: 'time' });
    expect(items.map((i) => i.id)).toEqual(before);
  });
});

describe('assignBadges', () => {
  it('přidělí superlativy správným trasám', () => {
    const copy = items.map((i) => ({ ...i, badges: [] as string[] }));
    assignBadges(copy, defaultSortOptions().weights);
    expect(copy.find((i) => i.id === 'car')!.badges).toContain('Nejrychlejší');
    expect(copy.find((i) => i.id === 'walk')!.badges).toContain('Nejlevnější');
    expect(copy.find((i) => i.id === 'walk')!.badges).toContain('Nejekologičtější');
    expect(copy.find((i) => i.id === 'car')!.badges).toContain('Nejpohodlnější');
  });

  it('právě jedna trasa dostane „Doporučujeme"', () => {
    const copy = items.map((i) => ({ ...i, badges: [] as string[] }));
    assignBadges(copy, defaultSortOptions().weights);
    expect(copy.filter((i) => i.badges.includes('Doporučujeme'))).toHaveLength(1);
  });

  it('při shodě všech hodnot se štítek nepřiděluje', () => {
    const same = [
      fakeIt({ id: 'a', totalMin: 10, cost: 5 }),
      fakeIt({ id: 'b', totalMin: 10, cost: 5 }),
    ];
    assignBadges(same, defaultSortOptions().weights);
    expect(same.flatMap((i) => i.badges)).not.toContain('Nejrychlejší');
    expect(same.flatMap((i) => i.badges)).not.toContain('Nejlevnější');
  });

  it('prázdný vstup nezpůsobí chybu', () => {
    expect(() => assignBadges([], defaultSortOptions().weights)).not.toThrow();
  });

  it('doporučená trasa dostane vysvětlení s vahami a silnými stránkami', () => {
    const copy = items.map((i) => ({ ...i, badges: [] as string[] }));
    assignBadges(copy, defaultSortOptions().weights);
    const rec = copy.find((i) => i.badges.includes('Doporučujeme'))!;
    expect(rec.recommendReason).toBeDefined();
    expect(rec.recommendReason).toMatch(/vah/i);
    // Ostatní trasy vysvětlení nemají.
    for (const it2 of copy.filter((i) => i !== rec)) {
      expect(it2.recommendReason).toBeUndefined();
    }
  });

  it('při jinak srovnatelných trasách vyhrává ta s méně čekáním (minimalizace prostojů)', () => {
    const two = [
      fakeIt({ id: 'less', totalMin: 30, cost: 30, comfort: 3, emissions: 100, waitMin: 2 }),
      fakeIt({ id: 'more', totalMin: 30, cost: 30, comfort: 3, emissions: 100, waitMin: 12 }),
    ];
    assignBadges(two, defaultSortOptions().weights);
    expect(two.find((i) => i.id === 'less')!.badges).toContain('Doporučujeme');
    expect(two.find((i) => i.id === 'more')!.badges).not.toContain('Doporučujeme');
  });

  it('váha čekání je laditelná: 0 = čekání nevadí, vysoká váha překlopí doporučení', () => {
    // A je o minutu rychlejší, ale 12 min prostojí; B jede plynule.
    const two = () => [
      fakeIt({ id: 'a-rychlejsi', totalMin: 29, cost: 30, comfort: 3, emissions: 100, waitMin: 12 }),
      fakeIt({ id: 'b-plynula', totalMin: 30, cost: 30, comfort: 3, emissions: 100, waitMin: 2 }),
    ];
    const noWait = two();
    assignBadges(noWait, { time: 0.5, cost: 0, comfort: 0, emissions: 0, wait: 0 });
    expect(noWait.find((i) => i.id === 'a-rychlejsi')!.badges).toContain('Doporučujeme');

    const hateWait = two();
    assignBadges(hateWait, { time: 0.5, cost: 0, comfort: 0, emissions: 0, wait: 1 });
    expect(hateWait.find((i) => i.id === 'b-plynula')!.badges).toContain('Doporučujeme');
  });

  it('vysvětlení jmenuje metriku, ve které doporučená trasa vede', () => {
    const copy = items.map((i) => ({ ...i, badges: [] as string[] }));
    // S vahou jen na čas vyhraje auto a vysvětlení zmíní čas.
    assignBadges(copy, { time: 1, cost: 0, comfort: 0, emissions: 0, wait: 0 });
    const rec = copy.find((i) => i.badges.includes('Doporučujeme'))!;
    expect(rec.id).toBe('car');
    expect(rec.recommendReason).toContain('čas');
  });
});

describe('sanitizeSort (whitelist klíče + clamp vah)', () => {
  it('neznámý klíč spadne na default, váhy se clampnou do [0,1]', () => {
    const out = sanitizeSort({ key: 'hack', carFreeOnly: 'x', weights: { time: 5, cost: -1, comfort: 0.4 } });
    expect(out.key).toBe(defaultSortOptions().key); // 'hack' není v whitelistu
    expect(out.carFreeOnly).toBe(false);
    expect(out.weights.time).toBe(1); // 5 → clamp 1
    expect(out.weights.cost).toBe(0); // -1 → clamp 0
    expect(out.weights.comfort).toBe(0.4);
  });

  it('platný klíč projde; nepole/nesmysl → default', () => {
    expect(sanitizeSort({ key: 'wait' }).key).toBe('wait');
    expect(sanitizeSort('nesmysl').key).toBe(defaultSortOptions().key);
    expect(sanitizeSort(null).key).toBe(defaultSortOptions().key);
  });
});

describe('ptReliability (jeden vzorec pro zóny i plánovač)', () => {
  it('klesá s přestupy, má dolní mez 0,4, access sráží', () => {
    expect(ptReliability(0, false)).toBeCloseTo(0.88, 5);
    expect(ptReliability(2, false)).toBeCloseTo(0.88 * 0.94 * 0.94, 5);
    expect(ptReliability(50, false)).toBe(0.4); // dolní mez
    expect(ptReliability(0, true)).toBeCloseTo(0.88 * 0.95, 5);
  });
});
