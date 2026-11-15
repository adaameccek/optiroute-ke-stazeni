/**
 * Testy registru parametrů, profilů a modelu dopravní špičky.
 */
import { describe, expect, it } from 'vitest';
import {
  buildCategoryTree,
  PARAM_DEFS,
  PARAM_IDS,
  resolveParams,
  sanitizeOverrides,
  sanitizeParamValue,
  type ParamDef,
} from '../src/core/params';
import {
  createProfile,
  defaultProfiles,
  duplicateProfile,
  moveProfile,
  removeProfile,
  sanitizeProfiles,
  sortedProfiles,
} from '../src/core/profiles';
import { msFromPragueLocal } from '../src/core/time';
import { trafficFactorAt, TIME_PRESETS } from '../src/core/traffic';

// Testovací fixtura špičky. Appka ji nepoužívá (peak staví z parametrů v app.ts),
// takže jako vstup pro test trafficFactorAt patří sem, ne mezi exporty traffic.ts.
const DEFAULT_PEAK = {
  enabled: true,
  morningFromH: 7,
  morningToH: 9,
  morningFactor: 1.35,
  afternoonFromH: 15.5,
  afternoonToH: 18,
  afternoonFactor: 1.4,
};

describe('registr parametrů', () => {
  it('každý parametr má výchozí hodnotu odpovídající typu', () => {
    for (const id of PARAM_IDS) {
      const def = PARAM_DEFS[id] as ParamDef;
      if (def.type === 'boolean') expect(typeof def.default).toBe('boolean');
      else if (def.type === 'number') expect(Number.isFinite(def.default)).toBe(true);
      else expect(typeof def.default).toBe('string');
      expect(def.label.length).toBeGreaterThan(0);
      expect(def.category.length).toBeGreaterThan(0);
    }
  });

  it('sanitizace: čísla se ořezávají na min/max, špatné typy se zahazují', () => {
    expect(sanitizeParamValue('transit.fareCzk', 9999)).toBe(500);
    expect(sanitizeParamValue('transit.fareCzk', -5)).toBe(0);
    expect(sanitizeParamValue('transit.fareCzk', 'třicet')).toBeUndefined();
    expect(sanitizeParamValue('routing.provider', 'hack')).toBeUndefined();
    expect(sanitizeParamValue('routing.provider', 'ors')).toBe('ors');
    expect(sanitizeParamValue('car.peakEnabled', 1)).toBeUndefined();
  });

  it('sanitizeOverrides zahodí neznámé klíče', () => {
    const out = sanitizeOverrides({ 'transit.fareCzk': 26, hack: true, 'weights.time': 0.7 });
    expect(out).toEqual({ 'transit.fareCzk': 26, 'weights.time': 0.7 });
  });

  it('živé odjezdy jsou defaultně zapnuté (opt-in = vyplnění klíče)', () => {
    // Default false byl past: uživatel vyplnil Golemio klíč a nic se nedělo,
    // dokud ručně nezapnul i přepínač. Bez klíče se stejně nic nenačítá.
    expect(resolveParams({}, null).get('transit.liveEnabled')).toBe(true);
  });

  it('resolveParams: výchozí < globální < profil', () => {
    const global = { 'transit.fareCzk': 26 } as const;
    const profile = { overrides: { 'transit.fareCzk': 18 }, inheritGlobal: true };
    expect(resolveParams({}, null).get('transit.fareCzk')).toBe(30);
    expect(resolveParams(global, null).get('transit.fareCzk')).toBe(26);
    expect(resolveParams(global, profile).get('transit.fareCzk')).toBe(18);
    expect(resolveParams(global, profile).sourceOf('transit.fareCzk')).toBe('profile');
  });

  it('profil bez dědění přeskakuje globální vrstvu', () => {
    const global = { 'weights.cost': 0.9 } as const;
    const noInherit = { overrides: {}, inheritGlobal: false };
    expect(resolveParams(global, noInherit).get('weights.cost')).toBe(0.5); // výchozí
    const inherit = { overrides: {}, inheritGlobal: true };
    expect(resolveParams(global, inherit).get('weights.cost')).toBe(0.9);
  });

  it('citlivé parametry profil nikdy nedodá', () => {
    const evil = { overrides: { 'routing.orsApiKey': 'X'.repeat(20) }, inheritGlobal: true };
    expect(resolveParams({}, evil).get('routing.orsApiKey')).toBe('');
  });

  it('strom kategorií: základní úroveň je menší než vývojářská a podkategorie existují', () => {
    const basic = buildCategoryTree('basic');
    const dev = buildCategoryTree('dev');
    const count = (nodes: ReturnType<typeof buildCategoryTree>): number =>
      nodes.reduce((s, n) => s + n.params.length + count(n.children), 0);
    expect(count(basic)).toBeGreaterThan(0);
    expect(count(dev)).toBeGreaterThan(count(basic));
    const data = dev.find((n) => n.name === 'Datové zdroje');
    expect(data).toBeDefined();
    expect(data!.children.length).toBeGreaterThan(0); // rekurzivní podkategorie
  });
});

describe('profily', () => {
  it('výchozí profily jsou viditelné a seřazené', () => {
    const ps = defaultProfiles();
    expect(ps.length).toBeGreaterThanOrEqual(3);
    expect(sortedProfiles(ps)[0].id).toBe('p-default');
  });

  it('createProfile řadí na konec, duplicate kopíruje přepisy', () => {
    const ps = defaultProfiles();
    const fresh = createProfile(ps);
    expect(fresh.order).toBe(ps.length);
    const dup = duplicateProfile(ps, ps[1]);
    expect(dup.overrides).toEqual(ps[1].overrides);
    expect(dup.id).not.toBe(ps[1].id);
    expect(dup.name).toContain('kopie');
  });

  it('moveProfile prohazuje pořadí, removeProfile nechá vždy alespoň jeden', () => {
    const ps = defaultProfiles();
    const moved = moveProfile(ps, 'p-fast', -1);
    expect(sortedProfiles(moved)[0].id).toBe('p-fast');
    let rest = ps;
    for (const p of [...ps]) rest = removeProfile(rest, p.id);
    expect(rest.length).toBe(1);
  });

  it('sanitizeProfiles: zahodí nevalidní položky a ořeže přepisy', () => {
    const out = sanitizeProfiles([
      null,
      { id: 'x' }, // chybí name
      { id: 'ok', name: 'OK', overrides: { 'weights.time': 0.4, hack: 1 } },
    ]);
    expect(out).toHaveLength(1);
    expect(out![0].overrides).toEqual({ 'weights.time': 0.4 });
    expect(sanitizeProfiles('nesmysl')).toBeNull();
  });
});

describe('model dopravní špičky', () => {
  const at = (h: number, m: number): number => msFromPragueLocal(2026, 6, 11, h, m);

  it('mimo špičku faktor 1, ve špičce plný faktor', () => {
    expect(trafficFactorAt(at(11, 0), DEFAULT_PEAK)).toBe(1);
    expect(trafficFactorAt(at(8, 0), DEFAULT_PEAK)).toBeCloseTo(1.35, 5);
    expect(trafficFactorAt(at(16, 30), DEFAULT_PEAK)).toBeCloseTo(1.4, 5);
  });

  it('náběh: 14:11 a 15:15 dávají různé výsledky (15:00–15:30 je rampa)', () => {
    const before = trafficFactorAt(at(14, 11), DEFAULT_PEAK);
    const ramp = trafficFactorAt(at(15, 15), DEFAULT_PEAK);
    expect(before).toBe(1);
    expect(ramp).toBeGreaterThan(1);
    expect(ramp).toBeLessThan(1.4);
  });

  it('vypnutý model → vždy 1', () => {
    expect(trafficFactorAt(at(8, 0), { ...DEFAULT_PEAK, enabled: false })).toBe(1);
  });

  it('presety času pokrývají požadované návraty', () => {
    const ids = TIME_PRESETS.map((p) => p.id);
    expect(ids).toEqual(['now', 'morning', 'noon', 'afternoon', 'evening']);
    expect(TIME_PRESETS[0].minutes).toBeNull();
  });
});
