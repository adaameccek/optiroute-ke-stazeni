import { describe, expect, it } from 'vitest';
import {
  compileExpression,
  validateExpression,
  EXPR_IDENTIFIERS,
  LANG_DOC,
} from '../src/core/programLang';

// ---------------------------------------------------------------------------
// Pomocné: vzorové trasy, kontext a sestavení zkompilované funkce
// ---------------------------------------------------------------------------

type Trasa = Record<string, unknown>;

interface Ctx {
  hour: number;
  day: number;
  weekend: boolean;
}

function trasa(p: Trasa = {}): Trasa {
  return {
    totalMin: 30,
    cost: 20,
    waitMin: 5,
    emissions: 100,
    distanceKm: 5,
    comfort: 3,
    transfers: 1,
    reliability: 0.9,
    uncertaintyMin: 2,
    carFree: true,
    accessible: true,
    segments: [{ kind: 'walk' }],
    modeId: 'walk',
    name: 'Pěšky',
    dataSource: 'live',
    ...p,
  };
}

const ctx: Ctx = { hour: 8, day: 2, weekend: false };
const vikendCtx: Ctx = { hour: 10, day: 6, weekend: true };

type FiltrFn = (t: Trasa, ctx: Ctx) => boolean;
type PorovnejFn = (a: Trasa, b: Trasa, ctx: Ctx) => number;
type HledejFn = (trasy: Trasa[], ctx: Ctx) => Trasa[];

/** Vygenerovaný kód musí být samostatně spustitelný — přesně takto ho použije aplikace. */
function sestav<T>(jsSource: string): T {
  return new Function('return ' + jsSource)() as T;
}

function filtr(src: string): FiltrFn {
  return sestav<FiltrFn>(compileExpression(src, 'filter').jsSource);
}

function porovnej(src: string): PorovnejFn {
  return sestav<PorovnejFn>(compileExpression(src, 'sort').jsSource);
}

function hledej(src: string): HledejFn {
  return sestav<HledejFn>(compileExpression(src, 'search').jsSource);
}

// ---------------------------------------------------------------------------
// Výrazy
// ---------------------------------------------------------------------------

describe('výrazy', () => {
  it('parsuje desetinná čísla s čárkou i tečkou', () => {
    const { jsSource } = compileExpression('cas < 45,5', 'filter');
    expect(jsSource).toContain('45.5');
    const f = sestav<FiltrFn>(jsSource);
    expect(f(trasa({ totalMin: 45 }), ctx)).toBe(true);
    expect(f(trasa({ totalMin: 46 }), ctx)).toBe(false);
    expect(filtr('cas < 45.5')(trasa({ totalMin: 45 }), ctx)).toBe(true);
  });

  it('respektuje prioritu operátorů', () => {
    expect(filtr('2 + 3 * 4 = 14')(trasa(), ctx)).toBe(true);
    expect(filtr('(2 + 3) * 4 = 20')(trasa(), ctx)).toBe(true);
    expect(filtr('10 - 2 - 3 = 5')(trasa(), ctx)).toBe(true); // levá asociativita
    expect(filtr('cas < 10 NEBO cena < 30 A cekani < 10')(trasa(), ctx)).toBe(true); // A váže silněji
  });

  it('ternár KDYZ/PAK/JINAK přepíná podle podmínky', () => {
    const f = filtr('KDYZ vikend PAK cas < 60 JINAK cas < 40');
    const t = trasa({ totalMin: 50 });
    expect(f(t, vikendCtx)).toBe(true);
    expect(f(t, ctx)).toBe(false);
  });

  it('funkce min, max, abs a zaokrouhli', () => {
    const t = trasa({ totalMin: 45, cost: 20 });
    expect(filtr('min(cas, 30) = 30 A max(cas, 60) = 60')(t, ctx)).toBe(true);
    expect(filtr('abs(0 - cena) = cena')(t, ctx)).toBe(true);
    const { jsSource } = compileExpression('zaokrouhli(2,4) = 2', 'filter');
    expect(jsSource).toContain('Math.round(2.4)');
    expect(sestav<FiltrFn>(jsSource)(t, ctx)).toBe(true);
  });

  it('aliasy A/AND/&& a NE/NOT/! dávají stejný kód, NEBO/OR/|| funguje', () => {
    const varianty = ['bezAuta A NE odhad', 'bezAuta AND NOT odhad', 'bezAuta && !odhad'];
    const zdroje = varianty.map((v) => compileExpression(v, 'filter').jsSource);
    expect(zdroje[1]).toBe(zdroje[0]);
    expect(zdroje[2]).toBe(zdroje[0]);
    expect(filtr('1 = 2 NEBO cas < 100')(trasa(), ctx)).toBe(true);
    expect(filtr('1 = 2 OR 3 = 4')(trasa(), ctx)).toBe(false);
    expect(filtr('1 = 2 || cas < 100')(trasa(), ctx)).toBe(true);
  });

  it('diakritika v identifikátorech i klíčových slovech je volitelná', () => {
    const { jsSource } = compileExpression('čekání < 10', 'filter');
    expect(jsSource).toContain('t.waitMin');
    expect(sestav<FiltrFn>(jsSource)(trasa({ waitMin: 5 }), ctx)).toBe(true);
    expect(filtr('(KDYŽ víkend PAK 1 JINAK 2) = 2')(trasa(), ctx)).toBe(true);
    expect(filtr('PŘESTUPY <= 1')(trasa(), ctx)).toBe(true); // velikost písmen nehraje roli
  });

  it('řetězcové porovnání rezim = "pt"', () => {
    const f = filtr('rezim = "pt"');
    expect(f(trasa({ modeId: 'pt' }), ctx)).toBe(true);
    expect(f(trasa({ modeId: 'walk' }), ctx)).toBe(false);
    expect(filtr('rezim != "pt"')(trasa({ modeId: 'walk' }), ctx)).toBe(true);
  });

  it('booleovské identifikátory generují přesné JS přístupy', () => {
    const mhd = compileExpression('jeMHD', 'filter').jsSource;
    expect(mhd).toContain("t.segments.some((s) => s.kind === 'transit')");
    const f = sestav<FiltrFn>(mhd);
    expect(f(trasa({ segments: [{ kind: 'transit' }] }), ctx)).toBe(true);
    expect(f(trasa(), ctx)).toBe(false);

    const odhad = compileExpression('NE odhad', 'filter').jsSource;
    expect(odhad).toContain("!(t.dataSource === 'estimate')");
    expect(sestav<FiltrFn>(odhad)(trasa({ dataSource: 'estimate' }), ctx)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// FILTR
// ---------------------------------------------------------------------------

describe('FILTR', () => {
  it('zkompiluje složený filtr do čitelného JS a spustí ho', () => {
    const { kind, jsSource } = compileExpression('cas < 45 A cena <= 60 A NE odhad', 'filter');
    expect(kind).toBe('filter');
    expect(jsSource).toBe(
      'function filtr(t, ctx) {\n'
      + "  return (t.totalMin < 45 && t.cost <= 60 && !(t.dataSource === 'estimate'));\n"
      + '}',
    );
    const f = sestav<FiltrFn>(jsSource);
    expect(f(trasa({ totalMin: 30, cost: 50 }), ctx)).toBe(true);
    expect(f(trasa({ totalMin: 50 }), ctx)).toBe(false);
    expect(f(trasa({ dataSource: 'estimate' }), ctx)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// RAZENI
// ---------------------------------------------------------------------------

describe('RAZENI', () => {
  it('jednoklíčové řazení má přesný čitelný tvar', () => {
    expect(compileExpression('PODLE cas', 'sort').jsSource).toBe(
      'function porovnej(a, b, ctx) {\n'
      + '  let d;\n'
      + '  d = (a.totalMin) - (b.totalMin); if (d !== 0) return d;\n'
      + '  return 0;\n'
      + '}',
    );
  });

  it('víceklíčové řazení včetně SESTUPNE', () => {
    const cmp = porovnej('PODLE cas + cekani*2, cena SESTUPNE');
    const x = trasa({ name: 'x', totalMin: 30, waitMin: 5, cost: 10 }); // klíč 40
    const y = trasa({ name: 'y', totalMin: 20, waitMin: 10, cost: 50 }); // klíč 40
    const z = trasa({ name: 'z', totalMin: 10, waitMin: 5, cost: 0 }); // klíč 20
    const serazene = [x, y, z].sort((a, b) => cmp(a, b, ctx)).map((t) => t.name);
    expect(serazene).toEqual(['z', 'y', 'x']); // shoda 40: dražší (50) napřed
  });

  it('řetězcový klíč se porovnává přes localeCompare', () => {
    const { jsSource } = compileExpression('PODLE nazev', 'sort');
    expect(jsSource).toContain('localeCompare');
    const cmp = sestav<PorovnejFn>(jsSource);
    const jmena = [trasa({ name: 'Kolo' }), trasa({ name: 'Auto' }), trasa({ name: 'Bus' })]
      .sort((a, b) => cmp(a, b, ctx))
      .map((t) => t.name);
    expect(jmena).toEqual(['Auto', 'Bus', 'Kolo']);
  });
});

// ---------------------------------------------------------------------------
// HLEDANI
// ---------------------------------------------------------------------------

describe('HLEDANI', () => {
  const program = [
    'KDYZ vikend: FILTR cena <= 30; RAZENI PODLE cena KONEC',
    'FILTR cas < 45',
    'RAZENI PODLE cas',
  ].join('\n');

  const data = () => [
    trasa({ name: 'r1', totalMin: 30, cost: 50 }),
    trasa({ name: 'r2', totalMin: 50, cost: 20 }),
    trasa({ name: 'r3', totalMin: 40, cost: 10 }),
  ];

  it('větev KDYZ podle ctx.vikend vyhrává o víkendu', () => {
    const h = hledej(program);
    expect(h(data(), vikendCtx).map((t) => t.name)).toEqual(['r3', 'r2']);
  });

  it('mimo víkend platí nepodmíněné bloky', () => {
    const h = hledej(program);
    expect(h(data(), ctx).map((t) => t.name)).toEqual(['r1', 'r3']);
  });

  it('generuje čitelný JS s if větví a filter/sort řetězcem', () => {
    const { jsSource } = compileExpression(program, 'search');
    expect(jsSource).toContain('function hledej(trasy, ctx) {');
    expect(jsSource).toContain('if (ctx.weekend) {');
    expect(jsSource).toContain('trasy = trasy.filter((t) => t.totalMin < 45);');
    expect(jsSource).toContain('trasy = [...trasy].sort((a, b) => {');
  });

  it('program jen s filtrem funguje', () => {
    const h = hledej('FILTR jeMHD');
    const mhd = trasa({ name: 'bus', segments: [{ kind: 'transit' }] });
    expect(h([trasa({ name: 'walk' }), mhd], ctx).map((t) => t.name)).toEqual(['bus']);
  });

  it('v podmínce KDYZ jsou povoleny jen kontextové proměnné', () => {
    const r = validateExpression('KDYZ cas > 10: FILTR cena < 5 KONEC', 'search');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('kontextové');
      expect(r.error).toContain('cas');
    }
  });
});

// ---------------------------------------------------------------------------
// Chyby a validace
// ---------------------------------------------------------------------------

describe('chyby a validace', () => {
  it('neznámá proměnná s návrhem dle Levenshteina', () => {
    const r = validateExpression('cenna < 5', 'filter');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error).toContain('Neznámá proměnná');
      expect(r.error).toContain('měli jste na mysli');
      expect(r.error).toContain('cena');
      expect(r.pos).toBe(0);
    }
  });

  it('syntaktická chyba nese pozici ve zdroji', () => {
    const r = validateExpression('cas + * 2', 'filter');
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.pos).toBe(6); // index hvězdičky
    }
  });

  it('prázdný vstup je chyba ve všech režimech', () => {
    for (const kind of ['filter', 'sort', 'search'] as const) {
      const r = validateExpression('   \n ', kind);
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.error).toContain('Prázdn');
    }
  });

  it('řazení musí začínat klíčovým slovem PODLE', () => {
    const r = validateExpression('cas, cena', 'sort');
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('PODLE');
  });

  it('compileExpression při chybě vyhazuje výjimku s českou hláškou', () => {
    expect(() => compileExpression('cas <', 'filter')).toThrowError(/konec výrazu/);
  });

  it('validateExpression vrací ok pro platné programy všech druhů', () => {
    expect(validateExpression('cas < 45 A NE odhad', 'filter')).toEqual({ ok: true });
    expect(validateExpression('PODLE cena SESTUPNE, cas', 'sort')).toEqual({ ok: true });
    expect(validateExpression('FILTR bezAuta; RAZENI PODLE emise', 'search')).toEqual({ ok: true });
  });
});

// ---------------------------------------------------------------------------
// Dokumentace a tabulka identifikátorů
// ---------------------------------------------------------------------------

describe('dokumentace', () => {
  it('EXPR_IDENTIFIERS obsahuje mapování všech proměnných', () => {
    expect(EXPR_IDENTIFIERS).toHaveLength(18);
    const cas = EXPR_IDENTIFIERS.find((i) => i.name === 'cas');
    expect(cas).toMatchObject({ js: 't.totalMin', type: 'number' });
    expect(cas?.ctx).toBeUndefined();
    const vikend = EXPR_IDENTIFIERS.find((i) => i.name === 'vikend');
    expect(vikend).toMatchObject({ js: 'ctx.weekend', type: 'boolean', ctx: true });
  });

  it('LANG_DOC popisuje proměnné, operátory i příklady', () => {
    for (const kus of ['cas', 'vikend', 'PODLE', 'FILTR', 'KDYZ', 'NEBO', 'zaokrouhli']) {
      expect(LANG_DOC).toContain(kus);
    }
  });
});
