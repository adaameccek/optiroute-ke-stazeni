// @vitest-environment jsdom
/**
 * Smoke testy render vrstvy (dosud netestované UI): seznam výsledků a detail
 * trasy vč. napojení featury #2 (doporučení vozu metra). Běží v jsdom.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { renderResults } from '../src/ui/results';
import { renderDetail } from '../src/ui/detail';
import { ensureTransitData } from '../src/data/transitData';
import type { Itinerary, Segment } from '../src/core/types';

function seg(p: Partial<Segment> & { kind: Segment['kind'] }): Segment {
  return {
    refId: 'x',
    label: 'Úsek',
    from: { lat: 50, lng: 14 },
    to: { lat: 50, lng: 14.01 },
    startMin: 0,
    endMin: 5,
    distanceKm: 1,
    geometry: [],
    realGeometry: false,
    cost: 0,
    emissions: 0,
    color: '#000',
    icon: 'bus',
    ...p,
  };
}

function fakeIt(p: Partial<Itinerary> & { id: string }): Itinerary {
  return {
    modeId: p.id,
    name: p.id,
    icon: 'bus',
    color: '#000',
    departureMs: 0,
    arrivalMs: 1_800_000,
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
    why: 'Proč doporučujeme.',
    ...p,
  };
}

describe('renderResults (UI)', () => {
  it('vykreslí jeden řádek na každou trasu a volá onSelect při kliknutí', () => {
    const c = document.createElement('div');
    const onSelect = vi.fn();
    renderResults(c, [fakeIt({ id: 'a' }), fakeIt({ id: 'b' })], [], null, onSelect);
    expect(c.querySelectorAll('[role="listitem"]').length).toBe(2);
    (c.querySelector('.result-row') as HTMLElement).click();
    expect(onSelect).toHaveBeenCalledOnce();
  });

  it('nemožné varianty ukážou důvod', () => {
    const c = document.createElement('div');
    renderResults(c, [], [{ modeId: 'pt', name: 'MHD', icon: 'bus', reason: 'Nic tu nejede.' }], null, () => {});
    expect(c.textContent).toContain('Nic tu nejede.');
  });

  it('vybraná trasa má aria-pressed=true', () => {
    const c = document.createElement('div');
    renderResults(c, [fakeIt({ id: 'a' })], [], 'a', () => {});
    expect(c.querySelector('.result-row')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('prázdný vstup nic nevykreslí a nespadne', () => {
    const c = document.createElement('div');
    expect(() => renderResults(c, [], [], null, () => {})).not.toThrow();
    expect(c.children.length).toBe(0);
  });
});

describe('renderDetail (UI)', () => {
  beforeAll(async () => {
    await ensureTransitData();
  });
  const cb = { onClose: () => {}, onSoloToggle: () => {}, onFocusMap: () => {} };

  it('vykreslí časovou osu a náklady', () => {
    const c = document.createElement('div');
    const it = fakeIt({
      id: 'pt',
      name: 'Veřejná doprava',
      cost: 30,
      segments: [seg({ kind: 'transit', refId: 'l1', label: 'Linka 1', cost: 30 })],
    });
    renderDetail(c, it, false, cb);
    expect(c.textContent).toContain('Časová osa');
    expect(c.textContent).toContain('Náklady');
    expect(c.textContent).toContain('Proč doporučujeme.');
  });

  it('u metra ukáže doporučení vozu (featura #2)', () => {
    const c = document.createElement('div');
    // Úsek metra končící na Hloubětíně (kolej 2), pak pěšky k výstupu E5.
    const it = fakeIt({
      id: 'pt',
      name: 'Metro',
      segments: [
        seg({ kind: 'transit', refId: 'mB', label: 'Metro B', from: { lat: 50.106, lng: 14.5 }, to: { lat: 50.106603, lng: 14.53641 } }),
        seg({ kind: 'walk', refId: 'walk', label: 'Pěšky do cíle', from: { lat: 50.106603, lng: 14.53641 }, to: { lat: 50.10669, lng: 14.53767 } }),
      ],
    });
    renderDetail(c, it, false, cb, null, new Set(['mB']), () => 'B');
    expect(c.textContent).toMatch(/Nastupte do \d+\. vozu/);
    expect(c.textContent).toContain('Kudy ven');
  });

  // Cíl „funguje na celou PID": u povrchové dopravy je nejcennější informace
  // označení stanoviště (Černý Most má 20 sloupků), a rada o „přední části vozu"
  // musí platit jen tam, kde vůz nějakou přední část má.
  const surfaceIt = (vehicle: Segment['vehicle'], platform?: { from?: string; to?: string }) =>
    fakeIt({
      id: 'pt',
      name: 'MHD',
      segments: [
        seg({
          kind: 'walk',
          refId: 'walk',
          label: 'Pěšky na zastávku',
          from: { lat: 50, lng: 14 },
          to: { lat: 50.01, lng: 14.01, platform: platform?.from },
        }),
        seg({
          kind: 'transit',
          refId: 'l1',
          label: 'Linka 1',
          vehicle,
          from: { lat: 50.01, lng: 14.01, platform: platform?.from },
          to: { lat: 50.05, lng: 14.05, platform: platform?.to },
        }),
        // Dojití do cíle ve směru jízdy - bez pokračování se rada vepředu/vzadu
        // vůbec nepočítá (surfaceExitHint chce aspoň 15 m dál).
        seg({
          kind: 'walk',
          refId: 'walk',
          label: 'Pěšky do cíle',
          from: { lat: 50.05, lng: 14.05 },
          to: { lat: 50.06, lng: 14.06 },
        }),
      ],
    });

  it('stanoviště se ukáže u nástupu i výstupu (platform_code)', () => {
    const c = document.createElement('div');
    renderDetail(c, surfaceIt('bus', { from: 'C', to: '4' }), false, cb);
    expect(c.textContent).toContain('nástup stanoviště C');
    expect(c.textContent).toContain('výstup stanoviště 4');
    // Chůze na zastávku říká, kam dojít.
    expect(c.textContent).toContain('Jděte na stanoviště C.');
  });

  it('u vlaku se říká nástupiště, ne stanoviště', () => {
    const c = document.createElement('div');
    renderDetail(c, surfaceIt('train', { from: '2' }), false, cb);
    expect(c.textContent).toContain('nástup nástupiště 2');
  });

  it('bez platform_code se řádek o stanovišti vůbec neukáže', () => {
    const c = document.createElement('div');
    renderDetail(c, surfaceIt('bus'), false, cb);
    expect(c.textContent).not.toContain('stanoviště');
  });

  it('rada „přední část vozu" platí pro bus a tramvaj', () => {
    for (const v of ['bus', 'tram'] as const) {
      const c = document.createElement('div');
      renderDetail(c, surfaceIt(v), false, cb);
      expect(c.textContent, v).toMatch(/(přední|zadní) části vozu/);
    }
  });

  it('vlak ani přívoz radu o části vozu nedostanou (byla by nepravdivá)', () => {
    for (const v of ['train', 'ferry'] as const) {
      const c = document.createElement('div');
      renderDetail(c, surfaceIt(v), false, cb);
      expect(c.textContent, v).not.toMatch(/části vozu/);
    }
  });

  it('null trasa → panel skrytý', () => {
    const c = document.createElement('div');
    renderDetail(c, null, false, cb);
    expect(c.style.display).toBe('none');
  });
});

/**
 * Regrese z verifikační vlny 30. 7. 2026: rada „dej řidiči znamení rukou"
 * a „zmáčkni tlačítko STOP" u vlaku nedává smysl.
 */
describe('zastávka na znamení podle druhu vozidla', () => {
  const cb = { onClose: () => {}, onSoloToggle: () => {}, onFocusMap: () => {} };
  const naZnameni = (vehicle: Segment['vehicle']) =>
    fakeIt({
      id: 'pt',
      name: 'MHD',
      segments: [
        seg({
          kind: 'transit', refId: 'l1', label: 'Linka', vehicle,
          boardRequest: 'signal', exitRequest: 'signal',
          from: { lat: 50, lng: 14 }, to: { lat: 50.05, lng: 14.05 },
        }),
      ],
    });

  it('u autobusu se poradí znamení rukou i tlačítko STOP', () => {
    const c = document.createElement('div');
    renderDetail(c, naZnameni('bus'), false, cb);
    expect(c.textContent).toContain('znamení rukou');
    expect(c.textContent).toContain('tlačítko STOP');
  });

  it('u vlaku se řekne jen holý fakt, bez návodu pro řidiče', () => {
    const c = document.createElement('div');
    renderDetail(c, naZnameni('train'), false, cb);
    expect(c.textContent).toContain('na znamení');
    expect(c.textContent).not.toContain('znamení rukou');
    expect(c.textContent).not.toContain('tlačítko STOP');
  });
});

/**
 * Zeštíhlení řádku výsledku (návrh A, 30. 7. 2026). Řádek nese čas, cenu,
 * jednu druhou skutečnost a nejvýš jeden štítek. Zbytek je v detailu.
 */
describe('řádek výsledku po zeštíhlení', () => {
  const trasa = (p: Partial<Itinerary> = {}) =>
    fakeIt({
      id: 'pt',
      name: 'Veřejná doprava',
      cost: 39,
      emissions: 108,
      comfort: 3,
      distanceKm: 2.1,
      totalMin: 13,
      uncertaintyMin: 1,
      dataSource: 'mixed',
      badges: ['Nejrychlejší', 'Bez přestupů'],
      ...p,
    });

  it('ukáže čas, cenu a nejvýš jeden štítek', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    expect(c.textContent).toContain('13 min');
    expect(c.textContent).toContain('39 Kč');
    expect(c.querySelectorAll('.result-row .badge').length, 'nejvýš jeden štítek').toBe(1);
  });

  it('emise, komfort ani hvězdičky už v seznamu nejsou', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    expect(c.textContent).not.toContain('108');
    expect(c.textContent).not.toContain('★');
    expect(c.textContent).not.toContain('%');
  });

  it('tolerance času zůstává vždy', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    expect(c.textContent).toMatch(/±\s*1 min/);
  });

  it('u odhadu se přizná odhad, u reálných dat se nelže mlčením', () => {
    const odhad = document.createElement('div');
    renderResults(odhad, [trasa({ dataSource: 'estimate' })], [], null, () => {});
    expect(odhad.textContent).toContain('odhad');

    const real = document.createElement('div');
    renderResults(real, [trasa({ dataSource: 'real' })], [], null, () => {});
    expect(real.textContent).not.toContain('odhad');
    expect(real.textContent, 'tolerance platí i u reálných dat').toMatch(/±\s*1 min/);
  });

  it('varování o okně má přednost před doporučením', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa({ windowNote: 'Příjezd 20 min po konci okna.', badges: ['Doporučujeme'] })], [], null, () => {});
    expect(c.textContent).toContain('mimo okno');
    expect(c.textContent).not.toContain('Doporučujeme');
  });
});

/**
 * Zjednodušení rozhraní (červenec 2026): řádek výsledku nese jen to, podle
 * čeho se člověk rozhoduje. Tenhle test hlídá, aby se metriky nevrátily
 * zpátky do seznamu - tam je nikdo neporovnával a dělaly z každé varianty
 * odstavec.
 */
describe('řádek výsledku zůstává hubený', () => {
  const trasa = () =>
    fakeIt({
      id: 'pt',
      name: 'Veřejná doprava',
      cost: 39,
      emissions: 108,
      comfort: 3,
      reliability: 0.88,
      uncertaintyMin: 1,
      transfers: 1,
      badges: ['Nejrychlejší', 'Bez přestupů'],
      dataSource: 'mixed',
      segments: [seg({ kind: 'transit', refId: 'l1', label: 'Linka 197', vehicle: 'bus' })],
    });

  it('ukáže čas, cenu a druhou skutečnost', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    const txt = c.textContent ?? '';
    expect(txt).toContain('39 Kč');
    expect(txt).toContain('1× přestup');
  });

  it('emise, komfort ani spolehlivost v procentech v řádku nejsou', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    const txt = c.textContent ?? '';
    expect(txt, 'emise patří do detailu').not.toContain('108 g');
    expect(txt, 'komfort patří do detailu').not.toMatch(/★|☆/);
    expect(txt, 'spolehlivost v procentech patří do detailu').not.toContain('88 %');
  });

  it('štítek je nejvýš jeden, i když jich trasa má víc', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    expect(c.querySelectorAll('.badge').length).toBe(1);
  });

  it('tolerance času zůstává vždycky - to je poctivost, ne ozdoba', () => {
    const c = document.createElement('div');
    renderResults(c, [trasa()], [], null, () => {});
    expect(c.textContent).toContain('± 1 min');
  });

  it('slovo „odhad" se ukáže u odhadu a mlčí u reálných dat', () => {
    const odhad = document.createElement('div');
    renderResults(odhad, [trasa()], [], null, () => {});
    expect(odhad.textContent).toContain('odhad');

    const realna = document.createElement('div');
    renderResults(realna, [{ ...trasa(), dataSource: 'real' as const }], [], null, () => {});
    expect(realna.textContent, 'u reálných dat mlčení není lež').not.toContain('odhad');
  });
});

/**
 * Zeštíhlení seznamu slibovalo, že se metriky přesunou „do detailu".
 * U komfortu to nebyla pravda - v souhrnu detailu nikdy nebyl, takže by
 * z appky zmizel úplně. Tenhle test hlídá, že detail nese všechno, co
 * z řádku odešlo.
 */
describe('detail nese metriky, které zmizely ze seznamu', () => {
  const cb = { onClose: () => {}, onSoloToggle: () => {}, onFocusMap: () => {} };

  it('souhrn má cenu, emise, komfort i spolehlivost', () => {
    const c = document.createElement('div');
    renderDetail(
      c,
      fakeIt({
        id: 'car',
        name: 'Auto',
        cost: 117,
        emissions: 2300,
        comfort: 5,
        reliability: 0.8,
        uncertaintyMin: 5,
        segments: [seg({ kind: 'ride', refId: 'car', label: 'Auto' })],
      }),
      false,
      cb,
    );
    const txt = c.textContent ?? '';
    expect(txt).toContain('Cena');
    expect(txt).toContain('Emise');
    expect(txt, 'komfort se ze seznamu přesunul sem').toContain('Komfort');
    expect(txt).toContain('Spolehlivost');
  });
});

describe('bezbariérovost v detailu trasy', () => {
  const cb = { onSelect: () => {}, onSolo: () => {} } as never;

  /** Českomoravská, kolej 1 - žádný ze tří výstupů nevede bez schodů. */
  const bezVytahu = () =>
    fakeIt({
      id: 'pt',
      name: 'Metro',
      segments: [
        seg({ kind: 'transit', refId: 'mB', label: 'Metro B', from: { lat: 50.1, lng: 14.49 }, to: { lat: 50.106219, lng: 14.491707 } }),
        seg({ kind: 'walk', refId: 'walk', label: 'Pěšky do cíle', from: { lat: 50.106219, lng: 14.491707 }, to: { lat: 50.10658, lng: 14.49296 } }),
      ],
    });

  it('bez zapnutého filtru se o bezbariérovosti nemluví', () => {
    const c = document.createElement('div');
    renderDetail(c, bezVytahu(), false, cb, null, new Set(['mB']), () => 'B');
    expect(c.textContent).toMatch(/Nastupte do \d+\. vozu/);
    expect(c.textContent).not.toContain('Bezbariérová cesta ven');
  });

  it('se zapnutým filtrem přizná, že bezbariérová cesta ven není', () => {
    // Tiše poradit eskalátor člověku, který si vyžádal trasy bez schodů,
    // je horší než přiznat, že to nejde.
    const c = document.createElement('div');
    renderDetail(c, bezVytahu(), false, cb, null, new Set(['mB']), () => 'B', true);
    expect(c.textContent).toContain('Bezbariérová cesta ven tu podle dat není');
    // Rada se nezamlčí, jen se označí.
    expect(c.textContent).toContain('Kudy ven');
  });

  it('kde bezbariérová cesta je, označí ji jako bez schodů', () => {
    // Anděl, kolej 1: výstup E6 vede výtahem a chodbami.
    const c = document.createElement('div');
    const it = fakeIt({
      id: 'pt',
      name: 'Metro',
      segments: [
        seg({ kind: 'transit', refId: 'mB', label: 'Metro B', from: { lat: 50.06, lng: 14.4 }, to: { lat: 50.070026, lng: 14.40367 } }),
        seg({ kind: 'walk', refId: 'walk', label: 'Pěšky do cíle', from: { lat: 50.070026, lng: 14.40367 }, to: { lat: 50.06875, lng: 14.40336 } }),
      ],
    });
    renderDetail(c, it, false, cb, null, new Set(['mB']), () => 'B', true);
    expect(c.textContent).toContain('bez schodů');
  });
});
