import { describe, expect, it } from 'vitest';
import {
  createProgram,
  programJs,
  sanitizePrograms,
  visualToExpr,
  type CustomProgram,
} from '../src/core/programs';

describe('createProgram + visualToExpr + programJs (překlad skládačky)', () => {
  it('šablona každého druhu se přeloží do JS bez chyby', () => {
    for (const kind of ['filter', 'sort', 'search'] as const) {
      const p = createProgram(kind);
      const res = programJs(p);
      expect('js' in res, `${kind} se má přeložit`).toBe(true);
    }
  });

  it('vizuální filtr → výraz → kompilace', () => {
    const p = createProgram('filter');
    p.visual = { join: 'A', filter: [{ field: 'cas', op: '<', value: '45' }], sort: [], when: null };
    expect(visualToExpr(p)).toBe('cas < 45');
    expect('js' in programJs(p)).toBe(true);
  });

  it('vizuální hledání s podmínkou KDYZ se přeloží', () => {
    const p = createProgram('search');
    p.visual = {
      join: 'A',
      filter: [{ field: 'cas', op: '<', value: '90' }],
      sort: [{ field: 'komfort', desc: true }],
      when: { field: 'vikend', op: '=', value: 'true' },
    };
    const expr = visualToExpr(p);
    expect(expr).toContain('KDYZ');
    expect(expr).toContain('KONEC');
    expect('js' in programJs(p)).toBe(true);
  });

  it('prázdný JS režim → chyba; nesmyslný výraz → chyba', () => {
    const jsEmpty: CustomProgram = { ...createProgram('filter'), mode: 'js', js: '   ' };
    expect('error' in programJs(jsEmpty)).toBe(true);
    const badExpr: CustomProgram = { ...createProgram('filter'), mode: 'expr', expr: 'totalní @#$ nesmysl(' };
    expect('error' in programJs(badExpr)).toBe(true);
  });
});

describe('sanitizePrograms (bezpečnost importu/sdílení)', () => {
  const jsProg = {
    id: 'p1', name: 'Zlý', kind: 'filter', mode: 'js',
    js: 'return true; /* mohl by to být cokoli */', expr: '', visual: null,
  };

  it('NEdůvěryhodný zdroj zahodí JS režim (spustitelný kód)', () => {
    const out = sanitizePrograms([jsProg], false);
    // Buď se program zahodí, nebo se přepne z JS pryč — v žádném případě nesmí projít mode:'js'.
    expect(out.every((p) => p.mode !== 'js')).toBe(true);
  });

  it('důvěryhodný zdroj JS režim zachová', () => {
    const out = sanitizePrograms([jsProg], true);
    expect(out).toHaveLength(1);
    expect(out[0].mode).toBe('js');
    expect(out[0].js).toContain('return true');
  });

  it('zahodí položky bez id/jména a s neznámým druhem', () => {
    const out = sanitizePrograms(
      [{ name: 'bez id', kind: 'filter' }, { id: 'x', name: 'špatný druh', kind: 'hack' }, { id: 'ok', name: 'OK', kind: 'sort' }],
      true,
    );
    expect(out.map((p) => p.id)).toEqual(['ok']);
  });

  it('ořízne délky a spojku validuje na A/NEBO', () => {
    const out = sanitizePrograms(
      [{ id: 'a', name: 'N'.repeat(200), kind: 'filter', mode: 'expr', expr: 'x'.repeat(9000), visual: { join: 'HACK', filter: [], sort: [], when: null } }],
      true,
    );
    expect(out[0].name.length).toBeLessThanOrEqual(60);
    expect(out[0].expr.length).toBeLessThanOrEqual(4000);
    expect(out[0].visual.join).toBe('A');
  });

  it('nepole → prázdné pole; strop 50 programů', () => {
    expect(sanitizePrograms('nesmysl', true)).toEqual([]);
    const many = Array.from({ length: 80 }, (_, i) => ({ id: `p${i}`, name: `P${i}`, kind: 'filter' }));
    expect(sanitizePrograms(many, true).length).toBe(50);
  });

  it('vizuální skládačka: řádky s neplatným operátorem/typem se zahodí', () => {
    const out = sanitizePrograms([{
      id: 'a', name: 'A', kind: 'filter', mode: 'visual',
      visual: { join: 'A', filter: [
        { field: 'cas', op: '<', value: '60' }, // OK
        { field: 'cena', op: 'HACK', value: '10' }, // neplatný operátor → zahodit
        { field: 123, op: '<', value: '5' }, // neplatné pole → zahodit
      ], sort: [{ field: 'cas', desc: 'ano' }], when: null },
    }], true);
    expect(out[0].visual.filter).toHaveLength(1);
    expect(out[0].visual.filter[0].field).toBe('cas');
    expect(out[0].visual.sort[0].desc).toBe(false); // 'ano' → false (jen === true)
  });
});
