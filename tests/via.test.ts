import { describe, expect, it } from 'vitest';
import { joinViews, walkView } from '../src/core/view';

const a = { lat: 50.07, lng: 14.4, name: 'Odkud' };
const v = { lat: 50.072, lng: 14.41, name: 'Přes' };
const b = { lat: 50.075, lng: 14.43, name: 'Kam' };

describe('mezizastávka', () => {
  it('spojí obě části, čas zdržení nechá mezi nimi', () => {
    const first = walkView(a, v, 1000, 300, 390);
    const second = walkView(v, b, 1000 + 300 + 600, 900, 1170);
    const j = joinViews(first, second, v, 600, []);
    expect([j.depart, j.arrive]).toEqual([1000, 2800]);
    expect(j.legs).toHaveLength(2);
    expect(j.via).toEqual({ name: 'Přes', staySec: 600, after: 1 });
    expect(j.walkSec).toBe(1200);
    expect(j.fare).toBeNull();
  });
});
