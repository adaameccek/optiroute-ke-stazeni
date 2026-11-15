import { describe, expect, it } from 'vitest';
import {
  boundsAround,
  decodePolyline,
  destinationPoint,
  estimatedArc,
  haversineKm,
  polylineLengthKm,
  shapeSubPath,
} from '../src/core/geo';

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

describe('destinationPoint', () => {
  it('inverzní k haversine', () => {
    const p = destinationPoint(PRAGUE, 45, 10);
    expect(haversineKm(PRAGUE, p)).toBeCloseTo(10, 3);
  });

  it('sever zvyšuje zeměpisnou šířku', () => {
    const p = destinationPoint(PRAGUE, 0, 5);
    expect(p.lat).toBeGreaterThan(PRAGUE.lat);
    expect(p.lng).toBeCloseTo(PRAGUE.lng, 5);
  });
});

describe('estimatedArc', () => {
  it('začíná v A a končí v B', () => {
    const arc = estimatedArc(PRAGUE, BRNO);
    expect(arc[0].lat).toBeCloseTo(PRAGUE.lat, 6);
    expect(arc[arc.length - 1].lng).toBeCloseTo(BRNO.lng, 6);
  });

  it('není delší než 1,2× vzdušné čáry', () => {
    const arc = estimatedArc(PRAGUE, BRNO);
    expect(polylineLengthKm(arc)).toBeLessThan(haversineKm(PRAGUE, BRNO) * 1.2);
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

describe('boundsAround', () => {
  it('obsahuje všechny body s paddingem', () => {
    const b = boundsAround([PRAGUE, BRNO], 1);
    expect(b.south).toBeLessThan(BRNO.lat);
    expect(b.north).toBeGreaterThan(PRAGUE.lat);
    expect(b.west).toBeLessThan(PRAGUE.lng);
    expect(b.east).toBeGreaterThan(BRNO.lng);
  });
});

describe('shapeSubPath', () => {
  // Tvar do „L": rovně na východ, pak na sever.
  const shape = [
    { lat: 50.0, lng: 14.0 },
    { lat: 50.0, lng: 14.01 },
    { lat: 50.0, lng: 14.02 },
    { lat: 50.01, lng: 14.02 },
    { lat: 50.02, lng: 14.02 },
  ];

  it('vrátí zakřivený úsek mezi zastávkami, koncové body přesně na zastávkách', () => {
    const from = { lat: 50.0, lng: 14.0002 };
    const to = { lat: 50.0198, lng: 14.02 };
    const sub = shapeSubPath(shape, from, to);
    expect(sub).not.toBeNull();
    expect(sub![0]).toEqual(from);
    expect(sub![sub!.length - 1]).toEqual(to);
    // Sleduje „L" → delší než vzdušná spojnice (roh).
    expect(polylineLengthKm(sub!)).toBeGreaterThan(haversineKm(from, to) * 1.1);
    expect(sub!.length).toBeGreaterThan(2);
  });

  it('obrácený směr (to před from na tvaru) se otočí správně', () => {
    const from = { lat: 50.0198, lng: 14.02 };
    const to = { lat: 50.0, lng: 14.0002 };
    const sub = shapeSubPath(shape, from, to)!;
    expect(sub[0]).toEqual(from);
    expect(sub[sub.length - 1]).toEqual(to);
  });

  it('vrátí null, když tvar úsek nepokrývá (zastávky daleko od tvaru)', () => {
    expect(shapeSubPath(shape, { lat: 51, lng: 15 }, { lat: 51, lng: 15.02 })).toBeNull();
  });
});
