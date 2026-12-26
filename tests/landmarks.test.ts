import { describe, expect, it } from 'vitest';
// @ts-expect-error - .mjs skript bez typů, validátor je čistá funkce
import { validateRecord } from '../scripts/landmarks.mjs';

const valid = {
  id: 'a-smer-mustek-v1',
  line: 'A',
  station: 'Můstek',
  stationId: 'U306Z101P',
  targetType: 'exit',
  carNumber: 1,
  landmarkRef: '4.-5. sloup od čela',
  note: 'Stůj u 4. sloupu',
  confidence: 'single',
};

describe('validateRecord (sběr landmarků)', () => {
  it('platný záznam → žádná chyba', () => {
    expect(validateRecord(valid, 0)).toEqual([]);
  });

  it('souřadnicová varianta stationId [lat,lng] projde', () => {
    expect(validateRecord({ ...valid, stationId: [50.08, 14.43] }, 0)).toEqual([]);
  });

  it('nedoplněná šablona „DOPLŇ:" se odchytí', () => {
    const errs = validateRecord({ ...valid, landmarkRef: 'DOPLŇ: např. 4.-5. sloup' }, 0);
    expect(errs.length).toBeGreaterThan(0);
    expect(errs.join(' ')).toMatch(/DOPLŇ|šablona/);
  });

  it('chybějící/špatná pole se odchytí', () => {
    const bad = { id: '', line: 'A', station: 'X', stationId: 'U1', targetType: 'jine', carNumber: 0, landmarkRef: '' };
    const errs = validateRecord(bad, 0);
    expect(errs.length).toBeGreaterThanOrEqual(4); // id, targetType, carNumber, landmarkRef
    expect(errs.join(' ')).toMatch(/targetType/);
    expect(errs.join(' ')).toMatch(/carNumber/);
  });

  it('neobjekt / neplatná confidence', () => {
    expect(validateRecord(null, 0).length).toBe(1);
    expect(validateRecord({ ...valid, confidence: 'jistě' }, 0).join(' ')).toMatch(/confidence/);
  });

  it('chybějící stationId úplně', () => {
    const { stationId, ...noStop } = valid;
    expect(validateRecord(noStop, 0).join(' ')).toMatch(/stationId/);
  });
});
