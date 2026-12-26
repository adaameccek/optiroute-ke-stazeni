import { describe, expect, it } from 'vitest';
import { decodePolyline, haversineKm } from '../src/core/geo';

const PRAGUE = { lat: 50.0875, lng: 14.4213 };
const BRNO = { lat: 49.1951, lng: 16.6068 };

describe('haversineKm', () => {
  it('nulová vzdálenost pro stejný bod', () => {
    expect(haversineKm(PRAGUE, PRAGUE)).toBe(0);
  });

  it('Praha–Brno cca 186 km vzdušnou čarou', () => {
    const d = haversineKm(PRAGUE, BRNO);
    expect(d).toBeGreaterThan(180);
    expect(d).toBeLessThan(192);
  });

  it('je symetrická', () => {
    expect(haversineKm(PRAGUE, BRNO)).toBeCloseTo(haversineKm(BRNO, PRAGUE), 10);
  });

  it('krátké vzdálenosti: ~1 km na poledníku', () => {
    // Stupeň šířky má ~110,57–111,70 km podle zeměpisné šířky; tolerance ±1 %.
    const b = { lat: PRAGUE.lat + 1 / 111.2, lng: PRAGUE.lng };
    expect(haversineKm(PRAGUE, b)).toBeCloseTo(1, 1);
  });
});

describe('decodePolyline', () => {
  it('dekóduje referenční příklad', () => {
    // Známý referenční vstup z dokumentace formátu.
    const pts = decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@');
    expect(pts).toHaveLength(3);
    expect(pts[0].lat).toBeCloseTo(38.5, 3);
    expect(pts[0].lng).toBeCloseTo(-120.2, 3);
    expect(pts[2].lat).toBeCloseTo(43.252, 3);
  });
});
