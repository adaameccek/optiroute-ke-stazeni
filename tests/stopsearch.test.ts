import { describe, expect, it } from 'vitest';
import { buildStopPlaces, normalizeName, searchStops } from '../src/core/stopsearch';
import { mini } from './helpers';

const places = buildStopPlaces(mini());

describe('hledání zastávek', () => {
  it('nástupiště jednoho uzlu jsou jedna položka', () => {
    expect(places.filter((p) => p.name === 'Gama')).toHaveLength(1);
  });

  it('nevadí diakritika ani velká písmena', () => {
    expect(normalizeName('Náměstí Míru, A')).toBe('namesti miru a');
    expect(searchStops(places, 'NADRAZI').map((p) => p.name)).toEqual(['Zeta, nádraží']);
  });

  it('jedno písmeno nehledá', () => {
    expect(searchStops(places, 'a')).toEqual([]);
  });
});
